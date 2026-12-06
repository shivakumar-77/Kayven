import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createGunzip, gzipSync } from 'node:zlib'
import { PGlite } from '@electric-sql/pglite'
import { readCsv, readCsvStream } from './usda-csv.mjs'
import {
  calculatePerServing,
  canSelectFoodId,
  foodIdBelongsToShard,
  findUsdaCsvDirectory,
  getFoodDataCentralBasis,
  normalizeFoodDataCentralType,
  validateArchiveListing,
} from './food-import-utils.mjs'

const migrationPath = new URL('../supabase/migrations/20261104000000_food_catalog_foundation.sql', import.meta.url)
const failureRpcMigrationPath = new URL('../supabase/migrations/20261104010000_fix_food_import_failure_rpc.sql', import.meta.url)
const imageMigrationPath = new URL('../supabase/migrations/20261105000000_food_images.sql', import.meta.url)

async function testCsvParser() {
  const directory = await mkdtemp(join(tmpdir(), 'kayven-food-csv-test-'))
  const path = join(directory, 'fixture.csv')
  try {
    await writeFile(path, [
      'id,name,note',
      '',
      '1,"name, with comma","a ""quoted"" value"',
      '2,"two lines',
      'continues here",ok',
      '3,"bad"tail,invalid',
      '4,valid,after malformed record',
      '5,too,few,columns',
      '6,last,valid',
      '',
    ].join('\r\n'))
    const records = []
    for await (const record of readCsv(path)) records.push(record)

    assert.equal(records.length, 6)
    assert.deepEqual(records[0].row, { id: '1', name: 'name, with comma', note: 'a "quoted" value' })
    assert.deepEqual(records[1].row, { id: '2', name: 'two lines\ncontinues here', note: 'ok' })
    assert.match(records[2].error, /closing quote/)
    assert.deepEqual(records[3].row, { id: '4', name: 'valid', note: 'after malformed record' })
    assert.match(records[4].error, /Expected 3 columns but found 4/)
    assert.deepEqual(records[5].row, { id: '6', name: 'last', note: 'valid' })
    const tsvPath = join(directory, 'fixture.tsv')
    await writeFile(tsvPath, 'code\tname\n123\t"product\tname"\n')
    const tsvRecords = []
    for await (const record of readCsv(tsvPath, { delimiter: '\t' })) tsvRecords.push(record)
    assert.deepEqual(tsvRecords[0].row, { code: '123', name: 'product\tname' })
    const gzipPath = join(directory, 'fixture.tsv.gz')
    await writeFile(gzipPath, gzipSync('code\timage_front_url\n123\thttps://images.openfoodfacts.org/images/products/123/front.jpg\n'))
    const compressedRecords = []
    for await (const record of readCsvStream(createReadStream(gzipPath).pipe(createGunzip()), 'fixture.tsv.gz', '\t')) {
      compressedRecords.push(record)
    }
    assert.equal(compressedRecords[0].row.code, '123')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function testServingBasisAndArchiveValidation() {
  const basis = getFoodDataCentralBasis({ servingSize: 30, servingUnit: 'g' }, true)
  assert.equal(normalizeFoodDataCentralType('branded_food'), 'branded')
  assert.equal(normalizeFoodDataCentralType('foundation_food'), 'foundation')
  assert.equal(normalizeFoodDataCentralType('sr_legacy_food'), 'sr legacy')
  assert.equal(normalizeFoodDataCentralType('survey_fndds_food'), 'survey (fndds)')
  const selectedIds = new Set(['1', '2'])
  assert.equal(canSelectFoodId(selectedIds, '2', 2, false), true)
  assert.equal(canSelectFoodId(selectedIds, '3', 2, true), false)
  assert.throws(() => canSelectFoodId(selectedIds, '3', 2, false), /exceeds the safe 2-food in-memory limit/)
  for (let id = 1; id <= 256; id += 1) {
    const memberships = Array.from({ length: 8 }, (_, index) => foodIdBelongsToShard(String(id), 8, index))
    assert.equal(memberships.filter(Boolean).length, 1)
  }
  assert.equal(foodIdBelongsToShard('not-an-id', 8, 0), false)
  assert.equal(basis.amount, 100)
  assert.equal(basis.unit, 'g')
  assert.deepEqual(basis.labelServing, { amount: 30, unit: 'g', grams: 30, millilitres: null })
  assert.equal(calculatePerServing(250, basis.labelServing.amount), 75)
  assert.equal(calculatePerServing(10, basis.labelServing.amount), 3)

  const mlBasis = getFoodDataCentralBasis({ servingSize: 200, servingUnit: 'ml' }, true)
  assert.deepEqual(mlBasis, {
    amount: 100,
    unit: 'ml',
    labelServing: { amount: 200, unit: 'ml', grams: null, millilitres: 200 },
  })
  assert.throws(() => getFoodDataCentralBasis({ servingSize: 30, servingUnit: 'oz' }, true), /grams or millilitres/)
  assert.deepEqual(validateArchiveListing(
    '-rw-r--r--  3.0 unx        7 tx        7 stor 26-Nov-04 00:43 data/food.csv'
  ), { entries: 1, totalBytes: 7 })
  assert.throws(() => validateArchiveListing(
    'lrwxrwxrwx  3.0 unx        8 tx        8 stor 26-Nov-04 00:43 data/link'
  ), /symlink/)
  assert.throws(() => validateArchiveListing(
    '-rw-r--r--  3.0 unx        7 tx        7 stor 26-Nov-04 00:43 ../../escape.csv'
  ), /Unsafe path/)
  assert.throws(() => validateArchiveListing(
    '-rw-r--r--  3.0 unx       20 tx       20 stor 26-Nov-04 00:43 data/food.csv',
    { maxExtractedBytes: 10 }
  ), /extraction limits/)
}

async function testNestedUsdaArchiveLayout() {
  const directory = await mkdtemp(join(tmpdir(), 'kayven-food-layout-test-'))
  try {
    const nested = join(directory, 'FoodData_Central_csv_release')
    await mkdir(nested)
    for (const file of ['food.csv', 'food_nutrient.csv', 'nutrient.csv']) {
      await writeFile(join(nested, file), 'id\n')
    }
    assert.equal(await findUsdaCsvDirectory(directory), nested)
    const duplicate = join(directory, 'another-release')
    await mkdir(duplicate)
    for (const file of ['food.csv', 'food_nutrient.csv', 'nutrient.csv']) {
      await writeFile(join(duplicate, file), 'id\n')
    }
    await assert.rejects(findUsdaCsvDirectory(directory), /multiple directories/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function testMigrationAndApproval() {
  const database = new PGlite()
  try {
    await database.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      create schema extensions;
      create function extensions.similarity(text, text) returns real
        language sql immutable as $$ select 0::real $$;
      create function extensions.match(text, text) returns boolean
        language sql immutable as $$ select false $$;
      create operator extensions.% (leftarg = text, rightarg = text, function = extensions.match);
      create table public.foods (
        id uuid primary key default gen_random_uuid(),
        name text not null,
        name_local text,
        category text not null,
        subcategory text,
        cal numeric(8,2) default 0,
        protein numeric(8,2) default 0,
        carb numeric(8,2) default 0,
        fat numeric(8,2) default 0,
        fiber numeric(8,2) default 0,
        sodium numeric(8,2) default 0,
        sugar numeric(8,2) default 0,
        serving_size numeric(8,2) default 100,
        serving_unit text default 'g',
        barcode text,
        brand text,
        is_indian boolean default false,
        source text default 'manual',
        verified boolean default true,
        created_at timestamptz default now()
      );
      create table public.food_logs (
        id uuid primary key default gen_random_uuid(),
        user_id uuid,
        logged_at date,
        name text not null,
        qty numeric(8,2),
        unit text,
        cal numeric(8,2),
        protein numeric(8,2),
        carb numeric(8,2),
        fat numeric(8,2),
        fiber numeric(8,2),
        meal_type text,
        created_at timestamptz default now()
      );
      insert into public.food_logs (name, qty, cal, protein, carb, fat, fiber)
        values ('Historic meal', 100, 321, 12, 45, 8, 3);
      alter table public.foods enable row level security;
      create policy "legacy public food access" on public.foods for all using (true) with check (true);
      grant all on public.foods to public, anon, authenticated;
      grant usage on schema public, extensions to anon, authenticated, service_role;
    `)

    let migration = await readFile(migrationPath, 'utf8')
    migration = migration
      .replace('create extension if not exists pg_trgm with schema extensions;', '')
      .replace(/create index if not exists \w+_trgm_idx[\s\S]*?;\n/g, '')
    await database.exec(migration)
    await database.exec(migration)
    const failureRpcMigration = await readFile(failureRpcMigrationPath, 'utf8')
    await database.exec(failureRpcMigration)
    await database.exec(failureRpcMigration)
    const imageMigration = await readFile(imageMigrationPath, 'utf8')
    await database.exec(imageMigration)
    await database.exec(imageMigration)
    console.log('  ok   food migration executes twice')

    const defaults = await database.query(`
      insert into public.foods (name, category) values ('Unreviewed', 'Test')
      returning verified, review_status
    `)
    assert.deepEqual(defaults.rows[0], { verified: false, review_status: 'pending' })
    console.log('  ok   imported food defaults remain pending')

    const job1 = '10000000-0000-4000-8000-000000000001'
    const job2 = '10000000-0000-4000-8000-000000000002'
    const job3 = '10000000-0000-4000-8000-000000000003'
    const job4 = '10000000-0000-4000-8000-000000000004'
    await database.query(`
      insert into public.food_import_jobs (id, source_name, dataset_name, dataset_version, status)
      values ($1, 'usda', 'FoodData Central', 'fixture-v1', 'completed_with_errors'),
             ($2, 'usda', 'FoodData Central', 'fixture-v2', 'running')
    `, [job1, job2])
    await database.query(`
      select public.record_food_import_failure($1, 'failure-helper-fixture', 'fixture.csv', 88,
        'fixture_failure', jsonb_build_object('food_id', 'failure-helper-fixture'))
    `, [job2])
    assert.equal((await database.query(`
      select count(*)::int as count from public.food_import_rejections
      where job_id = $1 and source_file = 'fixture.csv' and row_number = 88
    `, [job2])).rows[0].count, 1)

    const addFood = async ({ id, fdcId, name, version, jobId, barcode, rejected = false }) => {
      const sourceId = `20000000-0000-4000-8000-${fdcId.padStart(12, '0')}`
      await database.query(`
        insert into public.foods (
          id, name, category, cal, protein, carb, fat, serving_size, serving_unit,
          canonical_key, source, verified, review_status
        ) values ($1, $2, 'Grains', 250, 10, 40, 5, 100, 'g', $3, 'usda', false, 'pending')
      `, [id, name, `usda:fdc:${fdcId}`])
      await database.query(`
        insert into public.food_source_records (
          id, food_id, source_name, external_id, dataset_name, dataset_version,
          source_url, license, attribution, raw_payload_hash, verification_status, import_job_id
        ) values ($1, $2, 'usda', $3, 'FoodData Central', $4, 'https://fdc.nal.usda.gov/',
          'USDA public domain', 'USDA FoodData Central', repeat('a', 64), 'pending', $5)
      `, [sourceId, id, fdcId, version, jobId])
      await database.query(`
        insert into public.food_names (food_id, name, locale, name_type, source_record_id)
        values ($1, $2, 'en', 'primary', $3)
      `, [id, name, sourceId])
      for (const [code, amount, unit] of [
        ['208', 250, 'kcal'],
        ['203', 10, 'g'],
        ['205', 40, 'g'],
        ['204', 5, 'g'],
      ]) {
        await database.query(`
          insert into public.food_nutrients (
            food_id, source_record_id, source_nutrient_id, nutrient_code,
            nutrient_name, amount, unit, basis_amount, basis_unit
          ) values ($1, $2, $3, $3, $3, $4, $5, 100, 'g')
        `, [id, sourceId, code, amount, unit])
      }
      if (barcode) {
        await database.query(`
          insert into public.food_barcodes (food_id, source_record_id, barcode)
          values ($1, $2, $3)
        `, [id, sourceId, barcode])
      }
      if (rejected) {
        await database.query(`
          insert into public.food_import_rejections (job_id, source_file, row_number, external_id, reason, details)
          values ($1, 'food.csv', 2, $2::text, 'fixture_rejection', jsonb_build_object('food_id', $2::text))
        `, [jobId, fdcId])
      }
      return sourceId
    }

    const food1 = '30000000-0000-4000-8000-000000000001'
    const food2 = '30000000-0000-4000-8000-000000000002'
    const food3 = '30000000-0000-4000-8000-000000000003'
    const food4 = '30000000-0000-4000-8000-000000000004'
    const source1 = await addFood({
      id: food1, fdcId: '1001', name: 'Oats', version: 'fixture-v1', jobId: job1, barcode: '8901234567890',
    })
    const source2 = await addFood({
      id: food2, fdcId: '1002', name: 'Rejected oats', version: 'fixture-v1', jobId: job1,
      barcode: '8901234567891', rejected: true,
    })
    await database.query(`
      insert into public.food_import_foods (job_id, external_id, food_id, status, failure_reason, food_created)
      values ($1, '1001', $2, 'complete', null, true),
             ($1, '1002', $3, 'failed', 'fixture_required_macro_failure', false)
    `, [job1, food1, food2])
    await database.query(`
      update public.food_import_jobs
      set total_records = 2, processed_records = 2, inserted_records = 1, failed_records = 1
      where id = $1
    `, [job1])
    console.log('  ok   fixture provenance and nutrient rows inserted')

    await assert.rejects(
      database.query(`
        insert into public.food_nutrients (
          food_id, source_record_id, source_nutrient_id, nutrient_code, nutrient_name, amount, unit
        ) values ($1, $2, 'mismatch', '203', 'Protein', 1, 'g')
      `, [food1, source2]),
      /foreign key/i
    )

    await database.exec('set role anon')
    assert.equal((await database.query(`select * from public.search_food_catalog('oats', null, 20, 0)`)).rows.length, 0)
    assert.equal((await database.query(`select * from public.search_food_barcode('8901234567890')`)).rows.length, 0)
    await assert.rejects(
      database.query(`insert into public.foods (name, category) values ('No write', 'Test')`),
      /permission denied/i
    )
    await assert.rejects(database.query('select metadata from public.food_source_records'), /permission denied/i)
    await database.exec('reset role')

    await database.exec('set role service_role')
    await assert.rejects(
      database.query('select * from public.approve_food_import_job($1)', [job1]),
      /incompatible, incomplete, or not successfully completed/
    )
    await database.exec('reset role')
    console.log('  ok   incomplete job and required-macro failure block all approval')

    const makeBundle = ({ id, fdcId, name, version, jobId, barcode, requiredMacroCount = 4 }) => {
      const sourceId = `40000000-0000-4000-8000-${fdcId.padStart(12, '0')}`
      const requiredNutrients = [
        ['208', 'Energy', 250, 'kcal'],
        ['203', 'Protein', 10, 'g'],
        ['205', 'Carbohydrate', 40, 'g'],
        ['204', 'Total lipid (fat)', 5, 'g'],
      ].slice(0, requiredMacroCount).map(([code, nutrientName, amount, unit]) => ({
        source_nutrient_id: `${fdcId}-${code}`,
        nutrient_code: code,
        nutrient_name: nutrientName,
        amount,
        unit,
        basis_amount: 100,
        basis_unit: 'g',
      }))
      return {
        sourceId,
        payload: {
          food: {
            id, canonical_key: `usda:fdc:${fdcId}`, name, category: 'Grains',
            cal: 250, protein: 10, carb: 40, fat: 5, fiber: null, sodium: null, sugar: null,
            serving_size: 100, serving_unit: 'g', brand: null, barcode: barcode || null,
            is_indian: false, source: 'usda', verified: false, review_status: 'pending', food_type: 'ingredient',
          },
          source_record: {
            id: sourceId, food_id: id, source_name: 'usda', external_id: fdcId,
            dataset_name: 'FoodData Central', dataset_version: version,
            source_url: 'https://fdc.nal.usda.gov/', license: 'USDA public domain',
            attribution: 'USDA FoodData Central', raw_payload_hash: 'a'.repeat(64),
            verification_status: 'pending', import_job_id: jobId, metadata: { data_type: 'Foundation' },
          },
          required_nutrients: requiredNutrients,
          label_serving: null,
          barcode: barcode ? { barcode, barcode_format: 'EAN-13' } : null,
          row_number: 1,
        },
      }
    }

    const validBundle = makeBundle({
      id: food3, fdcId: '1003', name: 'Oats cereal', version: 'fixture-v2', jobId: job2,
      barcode: '8901234567890',
    })
    const insertBundleBatch = async (jobId, items) => database.query(
      'select * from public.import_food_catalog_batch($1, $2::jsonb)',
      [jobId, JSON.stringify(items)]
    )
    const firstBundleResult = await insertBundleBatch(job2, [validBundle.payload])
    assert.equal(firstBundleResult.rows[0].status, 'complete', firstBundleResult.rows[0].error_message)
    const beforeResume = await database.query('select * from public.food_import_job_summary($1)', [job2])
    await insertBundleBatch(job2, [validBundle.payload])
    const afterResume = await database.query('select * from public.food_import_job_summary($1)', [job2])
    assert.deepEqual(afterResume.rows[0], beforeResume.rows[0])
    assert.equal(Number(afterResume.rows[0].inserted_food_rows), 1, JSON.stringify(afterResume.rows[0]))
    await database.query(`
      insert into public.food_import_rejections (job_id, source_file, row_number, external_id, reason, details)
      values ($1, 'food_nutrient.csv', 9, '1003:optional', 'optional_nutrient_invalid_value',
        jsonb_build_object('food_id', '1003'))
    `, [job2])
    await database.query(`
      update public.food_import_jobs
      set status = 'completed', total_records = 1, processed_records = 1, inserted_records = 1
      where id = $1
    `, [job2])
    await database.exec('set role service_role')
    const secondApproval = await database.query('select * from public.approve_food_import_job($1)', [job2])
    await database.exec('reset role')
    assert.equal(Number(secondApproval.rows[0].approved_foods), 1, JSON.stringify(secondApproval.rows[0]))
    assert.equal(Number(secondApproval.rows[0].verified_barcodes), 1)

    await database.exec('set role anon')
    const visibleFoods = await database.query(`select id, name, source_record_id from public.search_food_catalog('oats', null, 20, 0)`)
    const visibleBarcode = await database.query(`select id, source_record_id from public.search_food_barcode('8901234567890')`)
    const allCategory = await database.query(`select id from public.search_food_catalog('', 'All', 20, 0)`)
    await database.exec('reset role')
    assert.deepEqual(visibleFoods.rows.map(row => row.id), [food3])
    assert.equal(visibleFoods.rows[0].source_record_id, validBundle.sourceId)
    assert.deepEqual(visibleBarcode.rows.map(row => row.id), [food3])
    assert.deepEqual(allCategory.rows.map(row => row.id), [food3])
    await database.exec('set role service_role')
    const imageImport = await database.query(
      'select * from public.import_openfoodfacts_food_images($1::jsonb)',
      [JSON.stringify([{
        product_code: '8901234567890',
        image_url: 'https://images.openfoodfacts.org/images/products/890/123/456/7890/front_en.400.jpg',
        source_url: 'https://world.openfoodfacts.org/product/8901234567890',
        license: 'CC BY-SA 3.0',
        attribution: 'Open Food Facts contributors',
      }])]
    )
    await database.exec('reset role')
    assert.deepEqual(imageImport.rows[0], { imported_count: 1, skipped_count: 0 })
    await database.exec('set role anon')
    const publicImage = await database.query('select image_url, license from public.food_images')
    await database.exec('reset role')
    assert.deepEqual(publicImage.rows, [{
      image_url: 'https://images.openfoodfacts.org/images/products/890/123/456/7890/front_en.400.jpg',
      license: 'CC BY-SA 3.0',
    }])
    assert.equal((await database.query(`
      select amount, unit, grams, millilitres, is_default
      from public.food_servings where source_record_id = $1
    `, [validBundle.sourceId])).rows.length, 0)
    console.log('  ok   optional nutrient rejection does not block valid-food approval')

    const brandedBundle = makeBundle({
      id: '30000000-0000-4000-8000-000000000005',
      fdcId: '1005',
      name: 'Branded oats',
      version: 'fixture-v3',
      jobId: job3,
    })
    const brandedBasis = getFoodDataCentralBasis({ servingSize: 30, servingUnit: 'g' }, true)
    brandedBundle.payload.food.serving_size = brandedBasis.amount
    brandedBundle.payload.food.serving_unit = brandedBasis.unit
    brandedBundle.payload.label_serving = {
      ...brandedBasis.labelServing,
      description: '30 g',
    }
    brandedBundle.payload.required_nutrients = brandedBundle.payload.required_nutrients.map(nutrient => ({
      ...nutrient,
      basis_amount: brandedBasis.amount,
      basis_unit: brandedBasis.unit,
    }))
    await database.query(`
      insert into public.food_import_jobs (id, source_name, dataset_name, dataset_version, status)
      values ($1, 'usda', 'FoodData Central', 'fixture-v3', 'running')
    `, [job3])
    await insertBundleBatch(job3, [brandedBundle.payload])
    const brandedFacts = await database.query(`
      select food.serving_size, food.serving_unit, food.cal, nutrient.amount, nutrient.basis_amount, nutrient.basis_unit
      from public.foods food
      join public.food_nutrients nutrient on nutrient.food_id = food.id
      where food.id = $1 and nutrient.nutrient_code = '208'
    `, [brandedBundle.payload.food.id])
    assert.deepEqual(brandedFacts.rows[0], {
      serving_size: '100.00', serving_unit: 'g', cal: '250.00',
      amount: '250', basis_amount: '100', basis_unit: 'g',
    })
    assert.equal(calculatePerServing(Number(brandedFacts.rows[0].cal), 30), 75)
    assert.deepEqual((await database.query(`
      select amount, unit, grams, millilitres, is_default
      from public.food_servings where source_record_id = $1
    `, [brandedBundle.sourceId])).rows[0], {
      amount: '30', unit: 'g', grams: '30', millilitres: null, is_default: true,
    })
    console.log('  ok   branded nutrients stay per 100 g and label serving is stored separately')

    const collisionBundle = makeBundle({
      id: '30000000-0000-4000-8000-000000000006',
      fdcId: '1006',
      name: 'Conflicting barcode oats',
      version: 'fixture-v4',
      jobId: job4,
      barcode: '8901234567890',
    })
    await database.query(`
      insert into public.food_import_jobs (id, source_name, dataset_name, dataset_version, status)
      values ($1, 'usda', 'FoodData Central', 'fixture-v4', 'running')
    `, [job4])
    await insertBundleBatch(job4, [collisionBundle.payload])
    await database.query(`
      update public.food_import_jobs
      set status = 'completed', total_records = 1, processed_records = 1, inserted_records = 1
      where id = $1
    `, [job4])
    await database.exec('set role service_role')
    const duplicateApproval = await database.query('select * from public.approve_food_import_job($1)', [job4])
    await database.exec('reset role')
    assert.equal(Number(duplicateApproval.rows[0].approved_foods), 1)
    assert.equal(Number(duplicateApproval.rows[0].verified_barcodes), 0)
    const rejectedBarcode = await database.query(
      'select verification_status from public.food_barcodes where source_record_id = $1',
      [collisionBundle.sourceId]
    )
    assert.equal(rejectedBarcode.rows[0].verification_status, 'rejected')
    console.log('  ok   conflicting verified barcodes are rejected deterministically')

    const partialJob = '10000000-0000-4000-8000-000000000007'
    const partialGood = makeBundle({
      id: '30000000-0000-4000-8000-000000000007',
      fdcId: '1007',
      name: 'Atomic good food',
      version: 'fixture-v5',
      jobId: partialJob,
    })
    const partialBad = makeBundle({
      id: '30000000-0000-4000-8000-000000000008',
      fdcId: '1008',
      name: 'Atomic bad food',
      version: 'fixture-v5',
      jobId: partialJob,
      requiredMacroCount: 3,
    })
    const nameConflict = makeBundle({
      id: '30000000-0000-4000-8000-000000000009',
      fdcId: '1009',
      name: 'Preexisting conflicting name',
      version: 'fixture-v5',
      jobId: partialJob,
    })
    await database.query(`
      insert into public.food_import_jobs (id, source_name, dataset_name, dataset_version, status)
      values ($1, 'usda', 'FoodData Central', 'fixture-v5', 'running')
    `, [partialJob])
    await database.query(`
      insert into public.foods (id, name, category, canonical_key, source, verified, review_status)
      values ($1, 'Preexisting conflicting name', 'Grains', $2, 'usda', false, 'pending')
    `, [nameConflict.payload.food.id, nameConflict.payload.food.canonical_key])
    await database.query(`
      insert into public.food_names (food_id, name, locale, name_type)
      values ($1, 'Preexisting conflicting name', 'en', 'primary')
    `, [nameConflict.payload.food.id])
    const atomicResult = await insertBundleBatch(partialJob, [
      partialGood.payload,
      partialBad.payload,
      nameConflict.payload,
    ])
    assert.deepEqual(atomicResult.rows.map(result => result.status), ['complete', 'failed', 'failed'])
    assert.equal((await database.query(
      'select count(*)::int as count from public.food_source_records where import_job_id = $1 and external_id = any($2::text[])',
      [partialJob, ['1008', '1009']]
    )).rows[0].count, 0)
    assert.equal((await database.query(
      'select count(*)::int as count from public.food_nutrients where food_id in ($1, $2)',
      [partialBad.payload.food.id, nameConflict.payload.food.id]
    )).rows[0].count, 0)
    const partialBeforeResume = await database.query('select * from public.food_import_job_summary($1)', [partialJob])
    await insertBundleBatch(partialJob, [partialGood.payload, partialBad.payload, nameConflict.payload])
    const partialAfterResume = await database.query('select * from public.food_import_job_summary($1)', [partialJob])
    assert.deepEqual(partialAfterResume.rows[0], partialBeforeResume.rows[0])
    assert.equal(Number(partialAfterResume.rows[0].complete_foods), 1)
    assert.equal(Number(partialAfterResume.rows[0].failed_foods), 2)
    await database.query(`
      update public.food_import_jobs
      set status = 'completed_with_errors', total_records = 3, processed_records = 3,
        inserted_records = 1, failed_records = 2
      where id = $1
    `, [partialJob])
    await database.exec('set role service_role')
    await assert.rejects(
      database.query('select * from public.approve_food_import_job($1)', [partialJob]),
      /incompatible, incomplete, or not successfully completed/
    )
    await database.exec('reset role')
    console.log('  ok   atomic bundle failures leave no partial writes and resume counts do not drift')

    assert.equal((await database.query('select count(*)::int as count from public.food_logs')).rows[0].count, 1)
    assert.equal(Number((await database.query(`select name, cal, protein, carb, fat, fiber from public.food_logs`)).rows[0].cal), 321)
    assert.equal(await database.query(`select has_table_privilege('anon', 'public.foods', 'insert') as allowed`).then(result => result.rows[0].allowed), false)
    assert.equal(await database.query(`select has_function_privilege('anon', 'public.approve_food_import_job(uuid)', 'execute') as allowed`).then(result => result.rows[0].allowed), false)
    await database.query(`
      insert into public.food_logs (name, qty, cal, food_id, food_source_record_id)
      values ('Catalogue-linked meal', 100, 250, $1, $2)
    `, [food1, source1])
    await database.query('delete from public.food_source_records where id = $1', [source1])
    const linkedLog = await database.query(`
      select food_id, food_source_record_id, cal
      from public.food_logs
      where name = 'Catalogue-linked meal'
    `)
    assert.equal(linkedLog.rows[0].food_id, food1)
    assert.equal(linkedLog.rows[0].food_source_record_id, null)
    assert.equal(Number(linkedLog.rows[0].cal), 250)
  } finally {
    await database.close()
  }
}

await testCsvParser()
await testServingBasisAndArchiveValidation()
await testNestedUsdaArchiveLayout()
console.log('  ok   CSV, nested archive layout, USDA serving basis, and archive safety')
await testMigrationAndApproval()
console.log('  ok   food migration repeatability, RLS, approval, barcodes, provenance and log preservation')
console.log('2/2 food catalogue test groups passed')
