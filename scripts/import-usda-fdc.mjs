#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import {
  canSelectFoodId,
  findUsdaCsvDirectory,
  foodIdBelongsToShard,
  getFoodDataCentralBasis,
  normalizeFoodDataCentralType,
  validateArchiveListing,
} from './food-import-utils.mjs'
import { createClient } from '@supabase/supabase-js'
import { readCsv } from './usda-csv.mjs'

const execFileAsync = promisify(execFile)
const SOURCE_NAME = 'usda'
const DATASET_NAME = 'FoodData Central'
const MAX_ARCHIVE_BYTES = 8 * 1024 ** 3
const MAX_EXTRACTED_BYTES = 32 * 1024 ** 3
const MAX_ARCHIVE_ENTRIES = 100_000
const MAX_SELECTED_FOODS = 500_000
const MACRO_CODES = new Map([
  ['208', { field: 'cal', units: new Set(['kcal', 'kilocalorie', 'kilocalories']) }],
  ['203', { field: 'protein', units: new Set(['g', 'gram', 'grams']) }],
  ['205', { field: 'carb', units: new Set(['g', 'gram', 'grams']) }],
  ['204', { field: 'fat', units: new Set(['g', 'gram', 'grams']) }],
  ['291', { field: 'fiber', units: new Set(['g', 'gram', 'grams']) }],
  ['307', { field: 'sodium', units: new Set(['mg', 'milligram', 'milligrams']) }],
  ['269', { field: 'sugar', units: new Set(['g', 'gram', 'grams']) }],
])
const DEFAULT_BATCH_SIZE = 250

function parseArgs(argv) {
  const options = new Map()
  for (let index = 0; index < argv.length; index += 1) {
    const [key, inlineValue] = argv[index].split('=', 2)
    if (!key.startsWith('--')) throw new Error(`Unexpected argument: ${key}`)
    if (inlineValue !== undefined) options.set(key.slice(2), inlineValue)
    else if (argv[index + 1] && !argv[index + 1].startsWith('--')) options.set(key.slice(2), argv[++index])
    else options.set(key.slice(2), true)
  }

  return options
}

function getMacroValue(macros, key) {
  return macros?.[key]?.amount ?? null
}

function rejectionMetadata(foodId, details = {}) {
  return foodId ? { ...details, food_id: foodId } : { ...details, job_blocker: true }
}

function loadLocalEnv() {
  const envFile = resolve('.env.local')
  if (!existsSync(envFile)) return
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
    if (!match || process.env[match[1]] !== undefined) continue
    process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2')
  }
}

function stableUuid(value) {
  const bytes = createHash('sha1').update(`kayven-food-catalog:${value}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function numberOrNull(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null
  const result = Number(value)
  return Number.isFinite(result) ? result : null
}

function classifyDataType(value) {
  const type = normalizeFoodDataCentralType(value)
  if (type === 'foundation' || type === 'sr legacy') return 'ingredient'
  if (type === 'survey (fndds)') return 'prepared'
  if (type === 'branded') return 'packaged'
  return null
}

function nutrientCategory(name) {
  const value = name.toLowerCase()
  if (/vitamin|retinol|thiamin|riboflavin|niacin|folate|choline|biotin/.test(value)) return 'vitamin'
  if (/calcium|iron|magnesium|phosphorus|potassium|sodium|zinc|copper|manganese|selenium|iodine/.test(value)) return 'mineral'
  if (/amino acid|leucine|lysine|valine|isoleucine|threonine|tryptophan|methionine|phenylalanine|histidine/.test(value)) return 'amino_acid'
  if (/fatty acid|omega|linoleic|linolenic|arachidonic/.test(value)) return 'fatty_acid'
  if (/energy|protein|carbohydrate|lipid|fat|fiber|sugar|water|ash/.test(value)) return 'macronutrient'
  return 'other'
}

function sleep(ms) {
  return new Promise(resolvePromise => setTimeout(resolvePromise, ms))
}

async function withRetry(operation, label) {
  let lastError
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const result = await operation()
      if (!result.error) return result
      lastError = Object.assign(new Error(result.error.message), {
        status: result.error.status,
        code: result.error.code,
      })
    } catch (error) {
      lastError = error
    }
    const statementTimeout = lastError?.code === '57014'
      || /canceling statement due to statement timeout/i.test(lastError?.message || '')
    const status = Number(lastError?.status)
    const transient = !Number.isFinite(status) || status === 0 || status === 408 || status === 429 || status >= 500
    if (statementTimeout || !transient || attempt === 4) break
    await sleep(500 * (2 ** attempt) + Math.floor(Math.random() * 250))
  }
  const error = new Error(`${label} failed after retries: ${lastError instanceof Error ? lastError.message : 'unknown error'}`)
  error.cause = lastError
  error.code = lastError?.code
  throw error
}

function validateBarcode(value) {
  const barcode = String(value || '').trim()
  return /^[0-9]{8,14}$/.test(barcode) ? barcode : null
}

async function loadLookup(path, key, value) {
  const values = new Map()
  if (!existsSync(path)) return values
  for await (const record of readCsv(path)) {
    if (record.error) throw new Error(`Malformed lookup CSV ${path} row ${record.rowNumber}: ${record.error}`)
    const { row } = record
    const mapKey = String(row[key] || '').trim()
    if (mapKey) values.set(mapKey, String(row[value] || '').trim())
  }
  return values
}

async function loadSelectedFoodIds(foodPath, allowedTypes, shard, maxFoods = MAX_SELECTED_FOODS, truncateAtLimit = false) {
  const ids = new Set()
  const dataTypes = new Map()
  const duplicateIds = new Set()
  const malformedIds = new Set()
  let hasBrandedRecords = false
  for await (const record of readCsv(foodPath)) {
    if (record.error) {
      if (!/^\d+$/.test(record.firstField || '')) {
        throw new Error(`Malformed food.csv row ${record.rowNumber} has no safely identifiable FDC id.`)
      }
      const id = record.firstField.trim()
      if (shard && !foodIdBelongsToShard(id, shard.count, shard.index)) continue
      if (!canSelectFoodId(ids, id, maxFoods, truncateAtLimit)) continue
      if (ids.has(id)) duplicateIds.add(id)
      ids.add(id)
      malformedIds.add(id)
      continue
    }
    const { row } = record
    if (!row) continue
    const id = String(row.fdc_id || '').trim()
    const dataType = normalizeFoodDataCentralType(row.data_type)
    if (!id || !dataType || !classifyDataType(dataType) || !allowedTypes.has(dataType)) continue
    if (shard && !foodIdBelongsToShard(id, shard.count, shard.index)) continue
    if (!canSelectFoodId(ids, id, maxFoods, truncateAtLimit)) continue
    if (ids.has(id)) duplicateIds.add(id)
    ids.add(id)
    dataTypes.set(id, dataType)
    if (dataType === 'branded') hasBrandedRecords = true
  }
  return {
    ids,
    dataTypes,
    duplicateIds,
    malformedIds,
    selectedRows: ids.size,
    hasBrandedRecords,
  }
}

async function loadBrandedDetails(path, selectedIds) {
  const details = new Map()
  if (!existsSync(path)) return details
  for await (const { row, error, firstField, rowNumber } of readCsv(path)) {
    if (error) {
      if (firstField && selectedIds.has(firstField)) {
        details.set(firstField, { error: `Malformed branded_food.csv row ${rowNumber}: ${error}` })
      }
      continue
    }
    const id = String(row.fdc_id || '').trim()
    if (!selectedIds.has(id)) continue
    details.set(id, {
      brand: String(row.brand_owner || row.brand_name || '').trim() || null,
      barcode: validateBarcode(row.gtin_upc),
      servingSize: numberOrNull(row.serving_size),
      servingUnit: String(row.serving_size_unit || '').trim(),
    })
  }
  return details
}

async function loadMacroValues(path, selectedIds, nutrientInfo) {
  const values = new Map()
  for await (const record of readCsv(path)) {
    if (record.error) continue
    const { row } = record
    if (!row) continue
    const fdcId = String(row.fdc_id || '').trim()
    if (!selectedIds.has(fdcId)) continue
    const nutrient = nutrientInfo.get(String(row.nutrient_id || '').trim())
    const nutrientCode = nutrient?.code
    const macro = MACRO_CODES.get(nutrientCode)
    const amount = numberOrNull(row.amount)
    const unit = String(nutrient?.unit || '').trim().toLowerCase()
    if (!macro || amount === null || amount < 0 || !macro.units.has(unit)) continue
    let macros = values.get(fdcId)
    if (!macros) {
      macros = {}
      values.set(fdcId, macros)
    }
    const candidate = {
      amount,
      sourceNutrientId: String(row.id || '').trim(),
      code: nutrient.code,
      name: nutrient.name,
      unit: nutrient.unit,
    }
    const current = macros[macro.field]
    if (!current || candidate.sourceNutrientId.localeCompare(current.sourceNutrientId, undefined, { numeric: true }) < 0) {
      macros[macro.field] = candidate
    }
  }
  return values
}

function runUnzip(archivePath, extractDir) {
  return new Promise((resolvePromise, reject) => {
    const unzip = spawn('unzip', ['-q', archivePath, '-d', extractDir], { stdio: 'ignore' })
    unzip.once('error', reject)
    unzip.once('close', code => code === 0 ? resolvePromise() : reject(new Error(`USDA archive extraction failed with exit code ${code}`)))
  })
}

function isUsdaHost(hostname) {
  const host = hostname.toLowerCase()
  return host === 'usda.gov' || host.endsWith('.usda.gov')
}

async function validateArchiveEntries(archivePath) {
  const { stdout } = await execFileAsync('zipinfo', ['-l', archivePath], { maxBuffer: 32 * 1024 * 1024 })
  return validateArchiveListing(stdout, {
    maxEntries: MAX_ARCHIVE_ENTRIES,
    maxExtractedBytes: MAX_EXTRACTED_BYTES,
  })
}

async function downloadUsdaArchive(downloadUrl) {
  let parsedUrl = new URL(downloadUrl)
  if (parsedUrl.protocol !== 'https:' || !isUsdaHost(parsedUrl.hostname) || parsedUrl.username || parsedUrl.password) {
    throw new Error('The dataset download URL must use HTTPS and a USDA-owned hostname.')
  }
  const tempDirectory = await mkdtemp(join(tmpdir(), 'kayven-usda-import-'))
  try {
    let response
    for (let redirectCount = 0; redirectCount <= 5; redirectCount += 1) {
      response = await fetch(parsedUrl, {
        redirect: 'manual',
        signal: AbortSignal.timeout(30 * 60 * 1000),
      })
      if (![301, 302, 303, 307, 308].includes(response.status)) break
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location || redirectCount === 5) throw new Error('USDA archive download exceeded the redirect limit.')
      parsedUrl = new URL(location, parsedUrl)
      if (parsedUrl.protocol !== 'https:' || !isUsdaHost(parsedUrl.hostname) || parsedUrl.username || parsedUrl.password) {
        throw new Error('USDA archive redirects must remain on HTTPS USDA-owned hosts.')
      }
    }
    if (!response.ok || !response.body) throw new Error(`USDA dataset download failed with status ${response.status || 'unknown'}.`)
    const contentLength = Number(response.headers.get('content-length'))
    if (Number.isFinite(contentLength) && contentLength > MAX_ARCHIVE_BYTES) throw new Error('USDA archive exceeds the download size limit.')

    const archivePath = join(tempDirectory, 'food-data-central.zip')
    const inputDir = join(tempDirectory, 'csv')
    await mkdir(inputDir)
    let downloadedBytes = 0
    const enforceArchiveSize = new Transform({
      transform(chunk, encoding, callback) {
        downloadedBytes += chunk.length
        callback(downloadedBytes > MAX_ARCHIVE_BYTES
          ? new Error('USDA archive exceeded the download size limit.')
          : null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(response.body), enforceArchiveSize, createWriteStream(archivePath, { flags: 'wx' }))
    await validateArchiveEntries(archivePath)
    await runUnzip(archivePath, inputDir)
    return { inputDir, tempDirectory }
  } catch (error) {
    await rm(tempDirectory, { recursive: true, force: true })
    throw error
  }
}

async function recordRejection(client, jobId, sourceFile, rowNumber, externalId, reason, details = {}) {
  const { error } = await client.from('food_import_rejections').upsert({
    job_id: jobId,
    source_file: sourceFile,
    row_number: rowNumber,
    external_id: externalId || null,
    reason,
    details,
  }, {
    onConflict: 'job_id,source_file,row_number',
    ignoreDuplicates: false,
  })
  if (error) throw new Error(`Could not record an import rejection: ${error.message}`)
}

async function insertRecords(client, table, records, onConflict, jobId, sourceFile, batchSize) {
  if (!records.length) return
  const write = async chunk => {
    return withRetry(
      () => client.from(table).upsert(chunk.map(item => item.data), {
        onConflict,
        ignoreDuplicates: true,
      }).select('id'),
      `Writing ${table}`
    )
  }

  const persist = async chunk => {
    try {
      await write(chunk)
      return
    } catch (error) {
      if (chunk.length > 1) {
        const midpoint = Math.floor(chunk.length / 2)
        await persist(chunk.slice(0, midpoint))
        await persist(chunk.slice(midpoint))
        return
      }
      const item = chunk[0]
      await recordRejection(
        client,
        jobId,
        item.sourceFile || sourceFile,
        item.rowNumber,
        item.externalId,
        table === 'food_nutrients'
          ? 'optional_nutrient_database_write_failed'
          : 'database_write_failed',
        rejectionMetadata(item.foodId || (sourceFile === 'food.csv' ? item.externalId : null), {
          message: error instanceof Error ? error.message.slice(0, 300) : 'Unknown database error',
        })
      )
    }
  }

  for (let index = 0; index < records.length; index += batchSize) {
    await persist(records.slice(index, index + batchSize))
  }
}

async function saveProgress(client, jobId, checkpoint) {
  await withRetry(
    () => client.from('food_import_jobs').update({
      status: 'running',
      checkpoint,
    }).eq('id', jobId),
    'Saving import checkpoint'
  )
}

async function markFoodFailure(client, jobId, sourceFile, rowNumber, externalId, reason, details = {}) {
  const { error } = await withRetry(
    () => client.rpc('record_food_import_failure', {
      import_job: jobId,
      food_external_id: externalId || null,
      source_file: sourceFile,
      source_row: rowNumber,
      rejection_reason: reason,
      rejection_details: rejectionMetadata(externalId, details),
    }),
    'Recording an incomplete USDA food'
  )
  if (error) throw new Error(`Could not mark incomplete food ${externalId || '(unknown id)'}: ${error.message}`)
}

async function importFoods(client, options, context) {
  const { foodPath, categories, macros, brandDetails, jobId, checkpoint } = context
  const records = []
  let rowNumber = 0
  for await (const record of readCsv(foodPath)) {
    const { row, rowNumber: currentRow } = record
    rowNumber = currentRow
    if (record.error) {
      const externalId = record.firstField?.trim()
      if (rowNumber <= (checkpoint.food_rows || 0) && !context.failedFoodIds.has(externalId)) continue
      await markFoodFailure(
        client, jobId, 'food.csv', rowNumber,
        context.selectedIds.has(externalId) ? externalId : null,
        'malformed_food_row',
        { message: record.error }
      )
      if (externalId) context.invalidFoodIds.add(externalId)
      checkpoint.food_rows = rowNumber
      continue
    }

    const fdcId = String(row.fdc_id || '').trim()
    if (rowNumber <= (checkpoint.food_rows || 0) && !context.failedFoodIds.has(fdcId)) continue
    const name = String(row.description || '').trim()
    const rawDataType = String(row.data_type || '').trim()
    const foodType = classifyDataType(rawDataType)
    if (!foodType || !context.selectedIds.has(fdcId)) continue
    if (context.duplicateIds.has(fdcId)) {
      context.invalidFoodIds.add(fdcId)
      await markFoodFailure(client, jobId, 'food.csv', rowNumber, fdcId, 'duplicate_source_food_id')
      checkpoint.food_rows = rowNumber
      continue
    }
    if (!fdcId || !name) {
      if (fdcId) context.invalidFoodIds.add(fdcId)
      await markFoodFailure(client, jobId, 'food.csv', rowNumber, fdcId || null, 'missing_name')
      checkpoint.food_rows = rowNumber
      continue
    }

    const macro = macros.get(fdcId) || {}
    const product = brandDetails.get(fdcId) || {}
    const isBranded = normalizeFoodDataCentralType(row.data_type) === 'branded'
    let foodBasis
    try {
      if (product?.error) throw new Error(product.error)
      foodBasis = getFoodDataCentralBasis(product, isBranded)
    } catch (error) {
      context.invalidFoodIds.add(fdcId)
      await markFoodFailure(
        client, jobId, 'food.csv', rowNumber, fdcId, 'invalid_fooddata_central_basis',
        { message: error instanceof Error ? error.message : 'Invalid serving basis' }
      )
      checkpoint.food_rows = rowNumber
      continue
    }

    const nutrientValues = {
      cal: getMacroValue(macro, 'cal'),
      protein: getMacroValue(macro, 'protein'),
      carb: getMacroValue(macro, 'carb'),
      fat: getMacroValue(macro, 'fat'),
      fiber: getMacroValue(macro, 'fiber'),
      sodium: getMacroValue(macro, 'sodium'),
      sugar: getMacroValue(macro, 'sugar'),
    }
    if (['cal', 'protein', 'carb', 'fat'].some(field => nutrientValues[field] === null)) {
      context.invalidFoodIds.add(fdcId)
      await markFoodFailure(
        client, jobId, 'food.csv', rowNumber, fdcId, 'missing_required_macro',
        { missing: ['cal', 'protein', 'carb', 'fat'].filter(field => nutrientValues[field] === null) }
      )
      checkpoint.food_rows = rowNumber
      continue
    }
    const macroSum = nutrientValues.protein + nutrientValues.carb + nutrientValues.fat
    if (
      Object.values(nutrientValues).some(value => value !== null && (!Number.isFinite(value) || value < 0))
      || macroSum > 120
      || nutrientValues.cal > 1000
    ) {
      context.invalidFoodIds.add(fdcId)
      await markFoodFailure(client, jobId, 'food.csv', rowNumber, fdcId, 'suspicious_macro_values', nutrientValues)
      checkpoint.food_rows = rowNumber
      continue
    }
    const requiredNutrients = ['cal', 'protein', 'fat', 'carb'].map(field => {
      const fact = macro[field]
      return {
        source_nutrient_id: fact.sourceNutrientId,
        nutrient_code: fact.code,
        nutrient_name: fact.name,
        amount: fact.amount,
        unit: fact.unit,
        basis_amount: foodBasis.amount,
        basis_unit: foodBasis.unit,
      }
    })
    if (requiredNutrients.some(nutrient => !nutrient.source_nutrient_id)) {
      context.invalidFoodIds.add(fdcId)
      await markFoodFailure(client, jobId, 'food.csv', rowNumber, fdcId, 'missing_required_macro_source_id')
      checkpoint.food_rows = rowNumber
      continue
    }

    const foodId = stableUuid(`usda:fdc:${fdcId}`)
    const sourceRecordId = stableUuid(`usda:${DATASET_NAME}:${options.get('dataset-version')}:${fdcId}`)
    const sourceRowHash = createHash('sha256').update(JSON.stringify(row)).digest('hex')
    records.push({
      food: {
        id: foodId,
        canonical_key: `usda:fdc:${fdcId}`,
        name,
        name_local: null,
        category: categories.get(String(row.food_category_id || '').trim()) || rawDataType || 'USDA',
        subcategory: null,
        food_type: foodType,
        country_code: null,
        region: null,
        preparation_state: null,
        brand: product.brand,
        barcode: product.barcode,
        ...nutrientValues,
        serving_size: foodBasis.amount,
        serving_unit: foodBasis.unit,
        is_indian: false,
        source: SOURCE_NAME,
        verified: false,
        review_status: 'pending',
      },
      sourceRecord: {
        id: sourceRecordId,
        food_id: foodId,
        source_name: SOURCE_NAME,
        external_id: fdcId,
        dataset_name: DATASET_NAME,
        dataset_version: options.get('dataset-version'),
        source_url: 'https://fdc.nal.usda.gov/',
        license: 'USDA public domain',
        attribution: 'USDA FoodData Central',
        raw_payload_hash: sourceRowHash,
        verification_status: 'pending',
        import_job_id: jobId,
        metadata: { data_type: row.data_type || null },
      },
      label_serving: foodBasis.labelServing
        ? { ...foodBasis.labelServing, description: `${foodBasis.labelServing.amount} ${foodBasis.labelServing.unit}` }
        : null,
      required_nutrients: requiredNutrients,
      barcode: product.barcode ? {
        barcode: product.barcode,
        barcode_format: product.barcode.length === 13 ? 'EAN-13' : null,
      } : null,
      rowNumber,
    })

    if (records.length >= context.batchSize) {
      await commitFoodBatch(client, records.splice(0), context)
      checkpoint.food_rows = rowNumber
      await saveProgress(client, jobId, checkpoint)
    }
  }

  if (records.length) {
    await commitFoodBatch(client, records, context)
  }
  checkpoint.food_rows = rowNumber
  await saveProgress(client, jobId, checkpoint)
}

async function commitFoodBatch(client, records, context) {
  const payload = records.map(record => ({
    food: record.food,
    source_record: record.sourceRecord,
    label_serving: record.label_serving,
    required_nutrients: record.required_nutrients,
    barcode: record.barcode,
    row_number: record.rowNumber,
  }))
  let data
  try {
    const result = await withRetry(
      () => client.rpc('import_food_catalog_batch', {
        import_job: context.jobId,
        food_batch: payload,
      }),
      'Writing atomic USDA food bundles'
    )
    if (result.error) throw new Error(`Atomic USDA food bundle write failed: ${result.error.message}`)
    data = result.data
  } catch (error) {
    const cause = error?.cause || error
    const timedOut = cause?.code === '57014'
      || /canceling statement due to statement timeout/i.test(cause?.message || '')
    if (!timedOut || records.length <= 1) throw error

    const midpoint = Math.floor(records.length / 2)
    console.warn(`[Food Catalog Import] Database statement timeout for ${records.length} food bundles; retrying as ${midpoint} and ${records.length - midpoint}.`)
    await commitFoodBatch(client, records.slice(0, midpoint), context)
    await commitFoodBatch(client, records.slice(midpoint), context)
    return
  }
  if (!Array.isArray(data) || data.length !== records.length) {
    throw new Error(`Atomic USDA food bundle RPC returned ${data?.length ?? 0} results for ${records.length} requested foods.`)
  }
  for (const result of data || []) {
    if (result.status !== 'complete' && result.external_id) {
      context.invalidFoodIds.add(result.external_id)
      context.failedFoodIds.add(result.external_id)
    }
  }
}

async function importNutrients(client, context) {
  const { nutrientPath, nutrientInfo, selectedIds, dataTypes, brandDetails, invalidFoodIds, jobId, checkpoint } = context
  const records = []
  let rowNumber = 0
  for await (const record of readCsv(nutrientPath)) {
    const { row, rowNumber: currentRow } = record
    rowNumber = currentRow
    if (record.error) {
      const externalId = record.firstField?.trim()
      if (rowNumber <= (checkpoint.nutrient_rows || 0) && !context.failedFoodIds.has(externalId)) continue
      if (selectedIds.has(externalId)) {
        await markFoodFailure(
          client, jobId, 'food_nutrient.csv', rowNumber, externalId,
          'malformed_nutrient_row',
          { message: record.error }
        )
        invalidFoodIds.add(externalId)
        context.failedFoodIds.add(externalId)
      } else {
        await recordRejection(
          client, jobId, 'food_nutrient.csv', rowNumber, null, 'malformed_optional_nutrient_row',
          rejectionMetadata(null, { message: record.error })
        )
      }
      checkpoint.nutrient_rows = rowNumber
      continue
    }

    const fdcId = String(row.fdc_id || '').trim()
    if (rowNumber <= (checkpoint.nutrient_rows || 0) && !context.failedFoodIds.has(fdcId)) continue
    const nutrientId = String(row.id || '').trim()
    if (!selectedIds.has(fdcId) || invalidFoodIds.has(fdcId)) continue
    const nutrient = nutrientInfo.get(String(row.nutrient_id || '').trim())
    if (nutrient && MACRO_CODES.has(nutrient.code)) continue
    if (!nutrientId) {
      await recordRejection(
        client, jobId, 'food_nutrient.csv', rowNumber, `${fdcId}:${rowNumber}`, 'optional_nutrient_missing_source_id',
        rejectionMetadata(fdcId)
      )
      checkpoint.nutrient_rows = rowNumber
      continue
    }
    if (!nutrient) {
      await recordRejection(
        client, jobId, 'food_nutrient.csv', rowNumber, `${fdcId}:${nutrientId}`,
        'optional_nutrient_unknown_definition',
        rejectionMetadata(fdcId, { nutrient_id: row.nutrient_id || null })
      )
      checkpoint.nutrient_rows = rowNumber
      continue
    }
    const amount = numberOrNull(row.amount)
    const unit = String(nutrient.unit || '').trim()
    const macro = MACRO_CODES.get(nutrient.code)
    if (
      amount === null
      || amount < 0
      || amount > 1e9
      || !unit
      || (macro && !macro.units.has(unit.toLowerCase()))
    ) {
      await recordRejection(
        client, jobId, 'food_nutrient.csv', rowNumber, `${fdcId}:${nutrientId}`,
        amount === null ? 'optional_nutrient_missing_amount' : 'optional_nutrient_invalid_value_or_unit',
        rejectionMetadata(fdcId, { nutrient_code: nutrient.code, amount, unit })
      )
      checkpoint.nutrient_rows = rowNumber
      continue
    }
    const isBranded = dataTypes.get(fdcId) === 'branded'
    const sourceProduct = brandDetails.get(fdcId)
    let foodBasis
    try {
      foodBasis = getFoodDataCentralBasis(sourceProduct, isBranded)
    } catch (error) {
      await recordRejection(
        client, jobId, 'food_nutrient.csv', rowNumber, `${fdcId}:${nutrientId}`,
        'optional_nutrient_invalid_basis',
        rejectionMetadata(fdcId, { message: error instanceof Error ? error.message : 'Invalid basis' })
      )
      checkpoint.nutrient_rows = rowNumber
      continue
    }
    records.push({
      data: {
        id: stableUuid(`usda-nutrient:${context.datasetVersion}:${fdcId}:${nutrientId}`),
        food_id: stableUuid(`usda:fdc:${fdcId}`),
        source_record_id: stableUuid(`usda:${DATASET_NAME}:${context.datasetVersion}:${fdcId}`),
        source_nutrient_id: nutrientId,
        nutrient_code: nutrient.code || `usda:${row.nutrient_id}`,
        nutrient_name: nutrient.name,
        amount,
        unit,
        basis_amount: foodBasis.amount,
        basis_unit: foodBasis.unit,
        nutrient_category: nutrientCategory(nutrient.name),
      },
      sourceFile: 'food_nutrient.csv',
      rowNumber,
      externalId: `${fdcId}:${nutrientId}`,
      foodId: fdcId,
    })
    if (records.length >= context.batchSize) {
      await insertRecords(client, 'food_nutrients', records.splice(0), 'source_record_id,source_nutrient_id', jobId, 'food_nutrient.csv', context.batchSize)
      checkpoint.nutrient_rows = rowNumber
      await saveProgress(client, jobId, checkpoint)
    }
  }
  if (records.length) {
    await insertRecords(client, 'food_nutrients', records, 'source_record_id,source_nutrient_id', jobId, 'food_nutrient.csv', context.batchSize)
  }
  checkpoint.nutrient_rows = rowNumber
  await saveProgress(client, jobId, checkpoint)
}

async function importServings(client, context) {
  const { portionPath, measureUnits, selectedIds, invalidFoodIds, jobId, checkpoint } = context
  if (!existsSync(portionPath)) return
  const records = []
  let rowNumber = 0
  for await (const record of readCsv(portionPath)) {
    const { row, rowNumber: currentRow } = record
    rowNumber = currentRow
    if (record.error) {
      const externalId = record.firstField?.trim()
      if (rowNumber <= (checkpoint.portion_rows || 0) && !context.failedFoodIds.has(externalId)) continue
      if (selectedIds.has(externalId)) {
        await markFoodFailure(
          client, jobId, 'food_portion.csv', rowNumber, externalId,
          'malformed_serving_row', { message: record.error }
        )
        invalidFoodIds.add(externalId)
        context.failedFoodIds.add(externalId)
      } else {
        await recordRejection(
          client, jobId, 'food_portion.csv', rowNumber, null, 'malformed_optional_serving_row',
          rejectionMetadata(null, { message: record.error })
        )
      }
      checkpoint.portion_rows = rowNumber
      continue
    }
    const fdcId = String(row.fdc_id || '').trim()
    if (rowNumber <= (checkpoint.portion_rows || 0) && !context.failedFoodIds.has(fdcId)) continue
    if (!selectedIds.has(fdcId) || invalidFoodIds.has(fdcId)) continue
    const amount = numberOrNull(row.amount)
    const grams = numberOrNull(row.gram_weight)
    if (!amount || amount <= 0 || !grams || grams <= 0) {
      await recordRejection(
        client, jobId, 'food_portion.csv', rowNumber, `${fdcId}:${row.id || ''}`,
        'invalid_serving_measure',
        rejectionMetadata(fdcId, { amount, grams })
      )
      checkpoint.portion_rows = rowNumber
      continue
    }
    const portionId = String(row.id || '').trim()
    if (!portionId) {
      await recordRejection(
        client, jobId, 'food_portion.csv', rowNumber, fdcId, 'missing_source_serving_id',
        rejectionMetadata(fdcId)
      )
      checkpoint.portion_rows = rowNumber
      continue
    }
    const unitName = measureUnits.get(String(row.measure_unit_id || '').trim())
    if (!unitName) {
      await recordRejection(
        client, jobId, 'food_portion.csv', rowNumber, `${fdcId}:${portionId}`,
        'unknown_serving_unit',
        rejectionMetadata(fdcId, { measure_unit_id: row.measure_unit_id || null })
      )
      checkpoint.portion_rows = rowNumber
      continue
    }
    records.push({
      data: {
        food_id: stableUuid(`usda:fdc:${fdcId}`),
        source_record_id: stableUuid(`usda:${DATASET_NAME}:${context.datasetVersion}:${fdcId}`),
        source_serving_id: portionId,
        description: String(row.portion_description || row.modifier || `${amount} ${unitName}`).trim(),
        amount,
        unit: unitName,
        grams,
        millilitres: null,
        is_default: false,
      },
      sourceFile: 'food_portion.csv',
      rowNumber,
      externalId: `${fdcId}:${portionId}`,
      foodId: fdcId,
    })
    if (records.length >= context.batchSize) {
      await insertRecords(client, 'food_servings', records.splice(0), 'source_record_id,source_serving_id', jobId, 'food_portion.csv', context.batchSize)
      checkpoint.portion_rows = rowNumber
      await saveProgress(client, jobId, checkpoint)
    }
  }
  if (records.length) {
    await insertRecords(client, 'food_servings', records, 'source_record_id,source_serving_id', jobId, 'food_portion.csv', context.batchSize)
  }
  checkpoint.portion_rows = rowNumber
  await saveProgress(client, jobId, checkpoint)
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.has('help')) {
    console.log('Usage: node scripts/import-usda-fdc.mjs (--input-dir <extracted-csv-dir> | --download-url <official-usda-zip-url>) --dataset-version <version> --project-ref <ref> --backup-confirmed --license-confirmed [--batch-size <1-1000>] [--shard-count <2-32> --shard-index <0-based-index>] [--max-foods <1-500000>] [--approve] [--resume <job-uuid>]')
    return
  }
  loadLocalEnv()

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !serviceRoleKey) throw new Error('Supabase URL and server-only service role key are required.')
  const configuredProjectRef = new URL(supabaseUrl).hostname.split('.')[0]
  if (options.get('project-ref') !== configuredProjectRef) throw new Error('The explicit project reference does not match the configured Supabase project.')
  if (options.get('backup-confirmed') !== true) throw new Error('A verified recovery point is required before importing.')
  if (options.get('license-confirmed') !== true) throw new Error('Confirm that the dataset license and attribution have been reviewed before importing.')

  const datasetVersion = String(options.get('dataset-version') || '').trim()
  if (!datasetVersion) throw new Error('An explicit dataset version is required.')
  const shardCountOption = options.get('shard-count')
  const shardIndexOption = options.get('shard-index')
  if ((shardCountOption === undefined) !== (shardIndexOption === undefined)) {
    throw new Error('Provide both --shard-count and --shard-index, or neither.')
  }
  const shard = shardCountOption === undefined
    ? null
    : { count: Number(shardCountOption), index: Number(shardIndexOption) }
  if (shard && (
    !Number.isInteger(shard.count) || shard.count < 2 || shard.count > 32
    || !Number.isInteger(shard.index) || shard.index < 0 || shard.index >= shard.count
  )) throw new Error('Shard count must be 2–32 and shard index must be within that count.')
  const maxFoods = options.has('max-foods') ? Number(options.get('max-foods')) : MAX_SELECTED_FOODS
  if (!Number.isInteger(maxFoods) || maxFoods < 1 || maxFoods > MAX_SELECTED_FOODS) {
    throw new Error(`--max-foods must be an integer from 1 to ${MAX_SELECTED_FOODS}.`)
  }
  if (Boolean(options.get('input-dir')) === Boolean(options.get('download-url'))) {
    throw new Error('Provide exactly one of --input-dir or --download-url.')
  }
  let downloadedArchive = null
  let inputDir
  if (options.get('download-url')) {
    downloadedArchive = await downloadUsdaArchive(String(options.get('download-url')))
    inputDir = downloadedArchive.inputDir
  } else {
    inputDir = resolve(String(options.get('input-dir')))
  }

  try {
  const csvDirectory = await findUsdaCsvDirectory(inputDir)
  const foodPath = join(csvDirectory, 'food.csv')
  const nutrientPath = join(csvDirectory, 'food_nutrient.csv')
  const nutrientDefinitionPath = join(csvDirectory, 'nutrient.csv')
  if (![foodPath, nutrientPath, nutrientDefinitionPath].every(existsSync)) {
    throw new Error('Expected food.csv, food_nutrient.csv, and nutrient.csv in the input directory.')
  }

  const batchSize = Number(options.get('batch-size') || DEFAULT_BATCH_SIZE)
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) throw new Error('Batch size must be an integer from 1 to 1000.')
  const allowedTypes = new Set(String(options.get('data-types') || 'foundation,sr legacy,survey (fndds),branded')
    .split(',').map(normalizeFoodDataCentralType).filter(Boolean))
  const approved = options.get('approve') === true
  const supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } })
  const nutrientInfo = new Map()
  for await (const record of readCsv(nutrientDefinitionPath)) {
    if (record.error) throw new Error(`Malformed nutrient definitions at row ${record.rowNumber}: ${record.error}`)
    const { row } = record
    const id = String(row.id || '').trim()
    const code = String(row.nutrient_nbr || '').trim()
    const name = String(row.name || '').trim()
    const unit = String(row.unit_name || '').trim()
    if (id && code && name && unit) {
      nutrientInfo.set(id, { code, name, unit })
      if (nutrientInfo.size > 100_000) throw new Error('USDA nutrient definitions exceed the safe 100,000-entry lookup limit.')
    }
  }
  const categoryPath = join(csvDirectory, 'food_category.csv')
  const categories = await loadLookup(categoryPath, 'id', 'description')
  const {
    ids: selectedIds,
    dataTypes,
    duplicateIds,
    malformedIds,
    selectedRows,
    hasBrandedRecords,
  } = await loadSelectedFoodIds(foodPath, allowedTypes, shard, maxFoods, options.has('max-foods'))
  if (!selectedRows) throw new Error('No supported food records were found for the selected USDA data types.')
  const brandedFoodPath = join(csvDirectory, 'branded_food.csv')
  if (hasBrandedRecords && !existsSync(brandedFoodPath)) {
    throw new Error('The selected USDA data includes branded foods but branded_food.csv is missing.')
  }
  const brandDetails = await loadBrandedDetails(brandedFoodPath, selectedIds)
  const macros = await loadMacroValues(nutrientPath, selectedIds, nutrientInfo)
  const measureUnits = await loadLookup(join(csvDirectory, 'measure_unit.csv'), 'id', 'name')
  const shardCheckpoint = shard
    ? { shard_count: shard.count, shard_index: shard.index }
    : { shard_count: null, shard_index: null }
  const selectionCheckpoint = { max_foods: options.has('max-foods') ? maxFoods : null }
  const { data: existingJob, error: resumeError } = options.get('resume')
    ? await supabase.from('food_import_jobs').select('id,status,source_name,dataset_name,dataset_version,checkpoint').eq('id', String(options.get('resume'))).maybeSingle()
    : { data: null, error: null }
  if (resumeError) throw new Error(`Could not load the requested import job: ${resumeError.message}`)
  if (options.get('resume') && (!existingJob || !['failed', 'running', 'completed_with_errors'].includes(existingJob.status))) {
    throw new Error('The requested resumable job is missing or already successfully completed.')
  }
  if (existingJob && (
    existingJob.source_name !== SOURCE_NAME
    || existingJob.dataset_name !== DATASET_NAME
    || existingJob.dataset_version !== datasetVersion
    || existingJob.checkpoint?.approved !== approved
    || (existingJob.checkpoint?.shard_count ?? null) !== shardCheckpoint.shard_count
    || (existingJob.checkpoint?.shard_index ?? null) !== shardCheckpoint.shard_index
    || (existingJob.checkpoint?.max_foods ?? null) !== selectionCheckpoint.max_foods
  )) throw new Error('The resumable job does not match the source, dataset version, or approval mode.')
  if (!existingJob) {
    const { data: priorJob, error: priorJobError } = await supabase
      .from('food_import_jobs')
      .select('id,status,checkpoint')
      .eq('source_name', SOURCE_NAME)
      .eq('dataset_name', DATASET_NAME)
      .eq('dataset_version', datasetVersion)
      .order('created_at', { ascending: false })
      .limit(1000)
    if (priorJobError) throw new Error(`Could not check for a previous import of this dataset: ${priorJobError.message}`)
    if (priorJob?.length === 1000) throw new Error('Too many matching import jobs to safely identify a resumable shard.')
    const priorMatchingJob = (priorJob || []).find(candidate =>
      (candidate.checkpoint?.shard_count ?? null) === shardCheckpoint.shard_count
      && (candidate.checkpoint?.shard_index ?? null) === shardCheckpoint.shard_index
      && (candidate.checkpoint?.max_foods ?? null) === selectionCheckpoint.max_foods
    )
    if (priorMatchingJob) {
      throw new Error(`Dataset version shard already has import job ${priorMatchingJob.id} (${priorMatchingJob.status}); use --resume only for a failed or interrupted job.`)
    }
  }

  const { data: job, error: jobError } = existingJob
    ? await supabase.from('food_import_jobs').update({
      status: 'running',
      completed_at: null,
    }).eq('id', existingJob.id)
      .select('id,status,checkpoint')
      .single()
    : await supabase.from('food_import_jobs').insert({
      source_name: SOURCE_NAME,
      dataset_name: DATASET_NAME,
      dataset_version: datasetVersion,
      status: 'running',
      total_records: selectedRows,
      checkpoint: { approved, selected_foods: selectedRows, ...shardCheckpoint, ...selectionCheckpoint },
      started_at: new Date().toISOString(),
    }).select('id,status,checkpoint').single()
  if (jobError || !job) throw new Error(`Could not create the import job: ${jobError?.message || 'No job row returned'}`)

  const checkpoint = { ...(job.checkpoint || {}) }
  const { data: previousFoodStates, error: previousFoodStatesError } = await supabase
    .from('food_import_foods')
    .select('external_id')
    .eq('job_id', job.id)
    .eq('status', 'failed')
  if (previousFoodStatesError) throw new Error(`Could not load incomplete food states: ${previousFoodStatesError.message}`)
  const failedFoodIds = new Set((previousFoodStates || []).map(item => item.external_id))
  const invalidFoodIds = new Set([...malformedIds, ...duplicateIds, ...failedFoodIds])
  const context = {
    foodPath,
    nutrientPath,
    portionPath: join(csvDirectory, 'food_portion.csv'),
    nutrientInfo,
    categories,
    macros,
    brandDetails,
    measureUnits,
    selectedIds,
    dataTypes,
    duplicateIds,
    invalidFoodIds,
    failedFoodIds,
    jobId: job.id,
    datasetVersion,
    checkpoint,
    batchSize,
  }

  try {
    await importFoods(supabase, options, context)
    await importNutrients(supabase, context)
    await importServings(supabase, context)
    const { data: jobSummaryRows, error: jobSummaryError } = await supabase
      .rpc('food_import_job_summary', { import_job: job.id })
    if (jobSummaryError) throw new Error(`Could not reconcile import counts: ${jobSummaryError.message}`)
    const jobSummary = jobSummaryRows?.[0]
    if (!jobSummary) throw new Error('Food import reconciliation returned no summary.')
    const completeFoods = Number(jobSummary.complete_foods || 0)
    const failedFoods = Number(jobSummary.failed_foods || 0)
    const uniqueFoods = Number(jobSummary.unique_foods || 0)
    const blockers = Number(jobSummary.blocking_rejections || 0)
    const untrackedFoods = Math.max(0, selectedRows - uniqueFoods)
    const failedFoodCount = failedFoods + blockers + untrackedFoods
    const status = failedFoodCount ? 'completed_with_errors' : 'completed'
    const { error: completionError } = await supabase.from('food_import_jobs').update({
      status,
      total_records: selectedRows,
      processed_records: uniqueFoods,
      inserted_records: Number(jobSummary.inserted_food_rows || 0),
      updated_records: 0,
      skipped_records: 0,
      failed_records: failedFoodCount,
      checkpoint: { ...checkpoint, data_type_rows: selectedRows, selected_foods: selectedRows },
      completed_at: new Date().toISOString(),
    }).eq('id', job.id)
    if (completionError) throw new Error(`Could not finalize the import job: ${completionError.message}`)

    let approvalSummary = null
    if (approved) {
      if (status !== 'completed') {
        throw new Error('Approval was withheld because one or more food bundles are incomplete or untracked.')
      }
      const { data: approvalResult, error: approvalError } = await supabase
        .rpc('approve_food_import_job', { import_job: job.id })
      if (approvalError) throw new Error(`Food approval validation failed: ${approvalError.message}`)
      approvalSummary = approvalResult?.[0] || null
      if (!approvalSummary) throw new Error('Food approval RPC returned no validation summary.')
    }
    console.log(JSON.stringify({
      jobId: job.id,
      status,
      source: SOURCE_NAME,
      dataset: DATASET_NAME,
      datasetVersion,
      uniqueFoods: jobSummary.unique_foods,
      completeFoods: jobSummary.complete_foods,
      failedFoods: jobSummary.failed_foods,
      newFoodRows: jobSummary.inserted_food_rows,
      sourceRecords: jobSummary.source_records,
      nutrientRows: jobSummary.nutrient_rows,
      servingRows: jobSummary.serving_rows,
      barcodeRows: jobSummary.barcode_rows,
      optionalNutrientRejections: jobSummary.optional_rejections,
      blockingRejections: jobSummary.blocking_rejections,
      approvedForSearch: approvalSummary?.approved_foods || 0,
      pendingApproval: approvalSummary?.pending_foods ?? completeFoods,
      verifiedBarcodes: approvalSummary?.verified_barcodes || 0,
    }, null, 2))
  } catch (error) {
    const { error: failureUpdateError } = await supabase.from('food_import_jobs').update({
      status: 'failed',
      checkpoint,
      error_summary: [{ message: error instanceof Error ? error.message.slice(0, 300) : 'Unknown import error' }],
    }).eq('id', job.id)
    if (failureUpdateError) {
      console.error(`[Food Catalog Import] Could not mark job ${job.id} failed: ${failureUpdateError.message}`)
    }
    throw error
  }
  } finally {
    if (downloadedArchive) await rm(downloadedArchive.tempDirectory, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(`[Food Catalog Import] ${error instanceof Error ? error.message : 'Import failed'}`)
  process.exitCode = 1
})
