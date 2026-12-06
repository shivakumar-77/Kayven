do $$
declare
  required_column text;
begin
  if to_regclass('public.foods') is null or to_regclass('public.food_logs') is null then
    raise exception 'Food catalogue migration requires existing public.foods and public.food_logs tables';
  end if;

  foreach required_column in array array[
    'id', 'name', 'category', 'cal', 'protein', 'carb', 'fat', 'fiber', 'sodium',
    'sugar', 'serving_size', 'serving_unit', 'barcode', 'brand', 'is_indian', 'source', 'verified'
  ] loop
    if not exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'foods' and column_name = required_column
    ) then
      raise exception 'Incompatible public.foods table: missing required column %', required_column;
    end if;
  end loop;

  foreach required_column in array array[
    'id', 'user_id', 'logged_at', 'name', 'qty', 'unit', 'cal', 'protein',
    'carb', 'fat', 'fiber', 'meal_type', 'created_at'
  ] loop
    if not exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'food_logs' and column_name = required_column
    ) then
      raise exception 'Incompatible public.food_logs table: missing required column %', required_column;
    end if;
  end loop;
end
$$;

create schema if not exists extensions;
do $$
declare
  extension_schema text;
begin
  select namespace.nspname into extension_schema
  from pg_extension extension
  join pg_namespace namespace on namespace.oid = extension.extnamespace
  where extension.extname = 'pg_trgm';
  if extension_schema is not null and extension_schema <> 'extensions' then
    alter extension pg_trgm set schema extensions;
  end if;
end
$$;
create extension if not exists pg_trgm with schema extensions;
grant usage on schema extensions to anon, authenticated;

create table if not exists public.foods (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  name_local text,
  category text not null,
  subcategory text,
  cal numeric(8,2),
  protein numeric(8,2),
  carb numeric(8,2),
  fat numeric(8,2),
  fiber numeric(8,2),
  sodium numeric(8,2),
  sugar numeric(8,2),
  serving_size numeric(8,2) default 100,
  serving_unit text default 'g',
  barcode text,
  brand text,
  is_indian boolean default false,
  source text default 'manual',
  verified boolean not null default false,
  review_status text not null default 'pending',
  created_at timestamptz default now()
);

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'foods' and column_name = 'review_status'
  ) then
    alter table public.foods
      add column review_status text not null default 'approved';
  end if;
end
$$;

alter table public.foods
  alter column cal drop default,
  alter column protein drop default,
  alter column carb drop default,
  alter column fat drop default,
  alter column fiber drop default,
  alter column sodium drop default,
  alter column sugar drop default,
  alter column verified set default false,
  alter column review_status set default 'pending',
  add column if not exists canonical_key text,
  add column if not exists food_type text not null default 'generic',
  add column if not exists country_code text,
  add column if not exists region text,
  add column if not exists preparation_state text,
  add column if not exists parent_food_id uuid references public.foods(id) on delete set null,
  add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.foods'::regclass and conname = 'foods_food_type_check'
  ) then
    alter table public.foods add constraint foods_food_type_check
      check (food_type in ('generic', 'ingredient', 'prepared', 'packaged', 'recipe'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.foods'::regclass and conname = 'foods_preparation_state_check'
  ) then
    alter table public.foods add constraint foods_preparation_state_check
      check (preparation_state is null or preparation_state in ('raw', 'cooked', 'dried', 'frozen', 'prepared', 'other'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.foods'::regclass and conname = 'foods_review_status_check'
  ) then
    alter table public.foods add constraint foods_review_status_check
      check (review_status in ('pending', 'approved', 'rejected'));
  end if;
end
$$;

create table if not exists public.food_source_records (
  id uuid primary key default gen_random_uuid(),
  food_id uuid not null references public.foods(id) on delete cascade,
  source_name text not null,
  external_id text not null,
  dataset_name text not null,
  dataset_version text not null default 'unknown',
  source_url text,
  license text,
  attribution text,
  retrieved_at timestamptz,
  imported_at timestamptz not null default now(),
  raw_payload_hash text,
  verification_status text not null default 'pending'
    check (verification_status in ('pending', 'verified', 'rejected')),
  metadata jsonb not null default '{}'::jsonb,
  unique (source_name, dataset_name, dataset_version, external_id)
);

create table if not exists public.food_nutrients (
  id uuid primary key default gen_random_uuid(),
  food_id uuid not null references public.foods(id) on delete cascade,
  source_record_id uuid not null references public.food_source_records(id) on delete cascade,
  source_nutrient_id text not null,
  nutrient_code text not null,
  nutrient_name text not null,
  amount numeric check (amount is null or (amount >= 0 and amount::text not in ('NaN', 'Infinity', '-Infinity'))),
  unit text not null check (btrim(unit) <> ''),
  basis_amount numeric not null default 100 check (basis_amount > 0),
  basis_unit text not null default 'g',
  nutrient_category text,
  unique (source_record_id, source_nutrient_id)
);

create table if not exists public.food_names (
  id uuid primary key default gen_random_uuid(),
  food_id uuid not null references public.foods(id) on delete cascade,
  name text not null,
  normalized_name text generated always as (lower(btrim(name))) stored,
  locale text not null default 'en',
  name_type text not null default 'alias'
    check (name_type in ('primary', 'local', 'common', 'alias', 'transliteration', 'spelling_variant')),
  source_record_id uuid references public.food_source_records(id) on delete set null,
  unique (food_id, locale, normalized_name)
);

create table if not exists public.food_servings (
  id uuid primary key default gen_random_uuid(),
  food_id uuid not null references public.foods(id) on delete cascade,
  source_record_id uuid references public.food_source_records(id) on delete set null,
  source_serving_id text,
  description text not null,
  amount numeric not null check (amount > 0),
  unit text not null,
  grams numeric check (grams is null or grams > 0),
  millilitres numeric check (millilitres is null or millilitres > 0),
  is_default boolean not null default false,
  unique (source_record_id, source_serving_id)
);

create table if not exists public.food_barcodes (
  id uuid primary key default gen_random_uuid(),
  food_id uuid not null references public.foods(id) on delete cascade,
  source_record_id uuid not null references public.food_source_records(id) on delete cascade,
  barcode text not null check (barcode ~ '^[0-9]{8,14}$'),
  barcode_format text,
  verification_status text not null default 'pending'
    check (verification_status in ('pending', 'verified', 'rejected')),
  unique (barcode, source_record_id)
);

create table if not exists public.food_import_jobs (
  id uuid primary key default gen_random_uuid(),
  source_name text not null,
  dataset_name text not null,
  dataset_version text not null,
  status text not null default 'pending'
    check (status in ('pending', 'running', 'completed', 'completed_with_errors', 'failed')),
  total_records bigint not null default 0 check (total_records >= 0),
  processed_records bigint not null default 0 check (processed_records >= 0),
  inserted_records bigint not null default 0 check (inserted_records >= 0),
  updated_records bigint not null default 0 check (updated_records >= 0),
  skipped_records bigint not null default 0 check (skipped_records >= 0),
  failed_records bigint not null default 0 check (failed_records >= 0),
  checkpoint jsonb not null default '{}'::jsonb,
  error_summary jsonb not null default '[]'::jsonb,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.food_source_records
  add column if not exists import_job_id uuid references public.food_import_jobs(id) on delete set null;

create table if not exists public.food_import_rejections (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.food_import_jobs(id) on delete cascade,
  source_file text not null,
  row_number bigint not null check (row_number > 0),
  external_id text,
  reason text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (job_id, source_file, row_number)
);

create table if not exists public.food_import_foods (
  job_id uuid not null references public.food_import_jobs(id) on delete cascade,
  external_id text not null,
  food_id uuid references public.foods(id) on delete set null,
  status text not null check (status in ('complete', 'failed')),
  failure_reason text,
  food_created boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (job_id, external_id),
  check ((status = 'complete' and failure_reason is null) or status = 'failed')
);
alter table public.food_import_foods alter column food_id drop not null;
alter table public.food_import_foods add column if not exists food_created boolean not null default false;

do $$
declare
  table_to_check text;
  required_column text;
  columns_to_check text[];
begin
  for table_to_check, columns_to_check in
    select * from (values
      ('food_source_records', array['id','food_id','source_name','external_id','dataset_name','dataset_version','source_url','license','attribution','retrieved_at','imported_at','raw_payload_hash','verification_status','metadata','import_job_id']),
      ('food_nutrients', array['id','food_id','source_record_id','source_nutrient_id','nutrient_code','nutrient_name','amount','unit','basis_amount','basis_unit','nutrient_category']),
      ('food_names', array['id','food_id','name','normalized_name','locale','name_type','source_record_id']),
      ('food_servings', array['id','food_id','source_record_id','source_serving_id','description','amount','unit','grams','millilitres','is_default']),
      ('food_barcodes', array['id','food_id','source_record_id','barcode','barcode_format','verification_status']),
      ('food_import_jobs', array['id','source_name','dataset_name','dataset_version','status','total_records','processed_records','inserted_records','updated_records','skipped_records','failed_records','checkpoint','error_summary','started_at','completed_at','created_at']),
      ('food_import_rejections', array['id','job_id','source_file','row_number','external_id','reason','details','created_at']),
      ('food_import_foods', array['job_id','external_id','food_id','status','failure_reason','food_created','updated_at'])
    ) as required(required_table, required_columns)
  loop
      if to_regclass('public.' || table_to_check) is null then
        raise exception 'Food catalogue migration failed to create public.%', table_to_check;
    end if;
      foreach required_column in array columns_to_check loop
      if not exists (
        select 1 from information_schema.columns
        where table_schema = 'public'
            and information_schema.columns.table_name = table_to_check
          and information_schema.columns.column_name = required_column
      ) then
          raise exception 'Incompatible pre-existing public.% table: missing required column %', table_to_check, required_column;
      end if;
    end loop;
  end loop;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'foods'
      and column_name in ('id', 'name', 'category', 'cal', 'protein', 'carb', 'fat')
      and data_type not in ('uuid', 'text', 'numeric')
  ) then
    raise exception 'Incompatible pre-existing public.foods column types';
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'food_logs'
      and column_name in ('id', 'name', 'cal', 'protein', 'carb', 'fat')
      and data_type not in ('uuid', 'text', 'numeric')
  ) then
    raise exception 'Incompatible pre-existing public.food_logs column types';
  end if;
end
$$;

alter table public.food_logs
  add column if not exists food_id uuid references public.foods(id) on delete set null,
  add column if not exists food_source_record_id uuid references public.food_source_records(id) on delete set null,
  add column if not exists food_source text,
  add column if not exists source_food_id text;

create index if not exists foods_canonical_key_idx
  on public.foods (canonical_key) where canonical_key is not null;
create index if not exists foods_name_fts_idx
  on public.foods using gin (to_tsvector('simple', name));
create index if not exists foods_parent_food_idx
  on public.foods (parent_food_id) where parent_food_id is not null;
do $$
begin
  if not exists (
    select 1
    from pg_indexes
    where schemaname = 'public'
      and tablename = 'foods'
      and indexdef ilike '% using btree (category%'
  ) then
    create index foods_category_locale_idx
      on public.foods (category, country_code, region);
  end if;
end
$$;
create index if not exists foods_brand_trgm_idx
  on public.foods using gin (brand extensions.gin_trgm_ops) where brand is not null;
create index if not exists foods_name_trgm_idx
  on public.foods using gin (name extensions.gin_trgm_ops);
create index if not exists food_names_normalized_trgm_idx
  on public.food_names using gin (normalized_name extensions.gin_trgm_ops);
create index if not exists food_names_fts_idx
  on public.food_names using gin (to_tsvector('simple', name));
create index if not exists food_source_records_lookup_idx
  on public.food_source_records (food_id, verification_status, source_name, imported_at desc);
create index if not exists food_nutrients_food_source_code_idx
  on public.food_nutrients (food_id, source_record_id, nutrient_code);
create index if not exists food_servings_food_idx
  on public.food_servings (food_id, is_default desc);
do $$
declare
  conflicting_barcode text;
begin
  select barcode into conflicting_barcode
  from public.food_barcodes
  where verification_status = 'verified'
  group by barcode
  having count(*) > 1
  order by barcode
  limit 1;
  if conflicting_barcode is not null then
    raise exception 'Cannot create verified barcode uniqueness index: barcode % already has multiple verified mappings', conflicting_barcode;
  end if;
end
$$;
create unique index if not exists food_barcodes_verified_barcode_uidx
  on public.food_barcodes (barcode) where verification_status = 'verified';
create index if not exists food_import_jobs_source_status_idx
  on public.food_import_jobs (source_name, dataset_name, status, created_at desc);
create index if not exists food_import_rejections_job_idx
  on public.food_import_rejections (job_id, source_file, row_number);
create index if not exists food_import_rejections_food_idx
  on public.food_import_rejections (job_id, source_file, (details ->> 'food_id'));
create index if not exists food_logs_food_id_idx
  on public.food_logs (food_id) where food_id is not null;
create index if not exists food_logs_source_record_idx
  on public.food_logs (food_source_record_id) where food_source_record_id is not null;

alter table public.foods enable row level security;
alter table public.food_source_records enable row level security;
alter table public.food_nutrients enable row level security;
alter table public.food_names enable row level security;
alter table public.food_servings enable row level security;
alter table public.food_barcodes enable row level security;
alter table public.food_import_jobs enable row level security;
alter table public.food_import_rejections enable row level security;
alter table public.food_import_foods enable row level security;

do $$
declare
  existing_policy record;
begin
  for existing_policy in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in (
        'foods', 'food_source_records', 'food_nutrients', 'food_names',
        'food_servings', 'food_barcodes', 'food_import_jobs', 'food_import_rejections',
        'food_import_foods'
      )
  loop
    execute format(
      'drop policy if exists %I on %I.%I',
      existing_policy.policyname,
      existing_policy.schemaname,
      existing_policy.tablename
    );
  end loop;
end
$$;

create or replace function public.food_catalog_is_public(p_food_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
  select exists (
    select 1
    from public.foods food
    where food.id = p_food_id
      and food.verified is true
      and food.review_status = 'approved'
      and (
        food.canonical_key is null
        or exists (
          select 1
          from public.food_source_records source_record
          where source_record.food_id = food.id
            and source_record.source_name = food.source
            and source_record.verification_status = 'verified'
        )
      )
  );
$function$;
revoke all on function public.food_catalog_is_public(uuid) from public;
grant execute on function public.food_catalog_is_public(uuid) to anon, authenticated;

create policy "public read approved foods" on public.foods
  for select to anon, authenticated
  using (public.food_catalog_is_public(id));

create policy "public read approved food source records" on public.food_source_records
  for select to anon, authenticated
  using (
    verification_status = 'verified'
    and public.food_catalog_is_public(food_id)
  );
create policy "public read approved food nutrients" on public.food_nutrients
  for select to anon, authenticated
  using (
    exists (
      select 1 from public.food_source_records fsr
      where fsr.id = source_record_id and fsr.verification_status = 'verified'
    )
    and public.food_catalog_is_public(food_id)
  );
create policy "public read approved food names" on public.food_names
  for select to anon, authenticated
  using (
    (
      source_record_id is null
      or exists (
        select 1 from public.food_source_records fsr
        where fsr.id = source_record_id and fsr.verification_status = 'verified'
      )
    )
    and public.food_catalog_is_public(food_id)
  );
create policy "public read approved food servings" on public.food_servings
  for select to anon, authenticated
  using (
    (
      source_record_id is null
      or exists (
        select 1 from public.food_source_records fsr
        where fsr.id = source_record_id and fsr.verification_status = 'verified'
      )
    )
    and public.food_catalog_is_public(food_id)
  );
create policy "public read approved food barcodes" on public.food_barcodes
  for select to anon, authenticated
  using (
    verification_status = 'verified'
    and public.food_catalog_is_public(food_id)
    and exists (
      select 1 from public.food_source_records fsr
      where fsr.id = source_record_id and fsr.verification_status = 'verified'
    )
  );

revoke all on public.foods, public.food_source_records, public.food_nutrients,
  public.food_names, public.food_servings, public.food_barcodes, public.food_import_jobs,
  public.food_import_rejections, public.food_import_foods
  from public, anon, authenticated;
grant select on public.foods, public.food_nutrients, public.food_names,
  public.food_servings, public.food_barcodes to anon, authenticated;
grant select (id, food_id, source_name, external_id, imported_at, verification_status)
  on public.food_source_records to anon, authenticated;
grant all on public.foods, public.food_source_records, public.food_nutrients,
  public.food_names, public.food_servings, public.food_barcodes, public.food_import_jobs,
  public.food_import_rejections, public.food_import_foods
  to service_role;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.food_source_records'::regclass
      and conname = 'food_source_records_food_id_id_key'
  ) then
    alter table public.food_source_records
      add constraint food_source_records_food_id_id_key unique (food_id, id);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.food_nutrients'::regclass
      and conname = 'food_nutrients_food_source_fk'
  ) then
    alter table public.food_nutrients
      add constraint food_nutrients_food_source_fk
      foreign key (food_id, source_record_id)
      references public.food_source_records (food_id, id) on delete cascade;
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.food_names'::regclass
      and conname = 'food_names_food_source_fk'
  ) then
    alter table public.food_names
      add constraint food_names_food_source_fk
      foreign key (food_id, source_record_id)
      references public.food_source_records (food_id, id)
      on delete set null (source_record_id);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.food_servings'::regclass
      and conname = 'food_servings_food_source_fk'
  ) then
    alter table public.food_servings
      add constraint food_servings_food_source_fk
      foreign key (food_id, source_record_id)
      references public.food_source_records (food_id, id)
      on delete set null (source_record_id);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.food_barcodes'::regclass
      and conname = 'food_barcodes_food_source_fk'
  ) then
    alter table public.food_barcodes
      add constraint food_barcodes_food_source_fk
      foreign key (food_id, source_record_id)
      references public.food_source_records (food_id, id) on delete cascade;
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.food_logs'::regclass
      and conname = 'food_logs_food_source_fk'
  ) then
    alter table public.food_logs
      add constraint food_logs_food_source_fk
      foreign key (food_id, food_source_record_id)
      references public.food_source_records (food_id, id)
      on delete set null (food_source_record_id);
  end if;
end
$$;

create or replace function public.record_food_import_failure(
  import_job uuid,
  food_external_id text,
  source_file text,
  source_row bigint,
  rejection_reason text,
  rejection_details jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  job_food_id uuid;
begin
  if not exists (
    select 1 from public.food_import_jobs job_row
    where job_row.id = import_job and job_row.source_name = 'usda'
      and job_row.dataset_name = 'FoodData Central' and job_row.status = 'running'
  ) then
    raise exception 'Food import job is missing, incompatible, or not running';
  end if;

  if food_external_id is not null then
    select food.id into job_food_id
    from public.foods food
    where food.canonical_key = 'usda:fdc:' || food_external_id
    limit 1;
    if job_food_id is not null then
      insert into public.food_import_foods (job_id, external_id, food_id, status, failure_reason)
      values (import_job, food_external_id, job_food_id, 'failed', rejection_reason)
      on conflict on constraint food_import_foods_pkey do update
      set status = 'failed', failure_reason = excluded.failure_reason,
          food_created = false, updated_at = now();
    end if;
  end if;

  insert into public.food_import_rejections (
    job_id, source_file, row_number, external_id, reason, details
  ) values (
    import_job, source_file, greatest(coalesce(source_row, 1), 1),
    food_external_id, rejection_reason,
    coalesce(rejection_details, '{}'::jsonb)
      || case when food_external_id is null then '{"job_blocker":true}'::jsonb else '{}'::jsonb end
  )
  on conflict on constraint food_import_rejections_job_id_source_file_row_number_key do update
  set details = public.food_import_rejections.details || excluded.details;
end
$function$;

revoke all on function public.record_food_import_failure(uuid, text, text, bigint, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_food_import_failure(uuid, text, text, bigint, text, jsonb)
  to service_role;

create or replace function public.import_food_catalog_batch(import_job uuid, food_batch jsonb)
returns table (external_id text, status text, error_message text)
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  item jsonb;
  food_data public.foods%rowtype;
  source_data public.food_source_records%rowtype;
  nutrient_data jsonb;
  external_food_id text;
  row_number_value bigint;
  required_count integer;
  actual_food_id uuid;
  actual_source_id uuid;
  food_was_inserted boolean;
begin
  if not exists (
    select 1 from public.food_import_jobs job_row
    where job_row.id = import_job and job_row.source_name = 'usda'
      and job_row.dataset_name = 'FoodData Central' and job_row.status = 'running'
  ) then
    raise exception 'Food import job is missing, incompatible, or not running';
  end if;
  if jsonb_typeof(food_batch) <> 'array' or jsonb_array_length(food_batch) > 1000 then
    raise exception 'Food import batch must be a JSON array of at most 1000 records';
  end if;

  for item in select value from jsonb_array_elements(food_batch)
  loop
    external_food_id := nullif(item #>> '{source_record,external_id}', '');
    row_number_value := coalesce(nullif(item->>'row_number', '')::bigint, 1);
    begin
      if external_food_id is null then
        raise exception 'Food bundle is missing its USDA external id';
      end if;
      food_data := jsonb_populate_record(null::public.foods, item->'food');
      source_data := jsonb_populate_record(null::public.food_source_records, item->'source_record');
      if food_data.id is null
        or food_data.canonical_key <> 'usda:fdc:' || external_food_id
        or source_data.food_id <> food_data.id
        or source_data.external_id <> external_food_id
        or source_data.source_name <> 'usda'
        or source_data.dataset_name <> 'FoodData Central'
        or source_data.import_job_id <> import_job
        or food_data.serving_size <> 100
        or food_data.serving_unit not in ('g', 'ml')
        or food_data.cal is null or food_data.cal < 0
        or food_data.protein is null or food_data.protein < 0
        or food_data.carb is null or food_data.carb < 0
        or food_data.fat is null or food_data.fat < 0
        or jsonb_typeof(item->'required_nutrients') <> 'array'
        or jsonb_array_length(item->'required_nutrients') <> 4 then
        raise exception 'Food bundle is incomplete or has an invalid USDA nutrient basis';
      end if;

      insert into public.foods (
        id, canonical_key, name, name_local, category, subcategory, cal, protein, carb,
        fat, fiber, sodium, sugar, serving_size, serving_unit, barcode, brand, is_indian,
        source, verified, review_status, food_type
      ) values (
        food_data.id, food_data.canonical_key, food_data.name, food_data.name_local,
        food_data.category, food_data.subcategory, food_data.cal, food_data.protein,
        food_data.carb, food_data.fat, food_data.fiber, food_data.sodium, food_data.sugar,
        food_data.serving_size, food_data.serving_unit, food_data.barcode, food_data.brand,
        food_data.is_indian, food_data.source, false, 'pending', food_data.food_type
      ) on conflict (id) do nothing
      returning id into actual_food_id;
      food_was_inserted := actual_food_id is not null;
      if actual_food_id is null then
        select food.id into actual_food_id
        from public.foods food
        where food.id = food_data.id
          and food.canonical_key = food_data.canonical_key;
      end if;
      if actual_food_id is null then
        raise exception 'Food id is already occupied by an incompatible catalogue record';
      end if;

      insert into public.food_source_records (
        id, food_id, source_name, external_id, dataset_name, dataset_version, source_url,
        license, attribution, raw_payload_hash, verification_status, import_job_id, metadata
      ) values (
        source_data.id, source_data.food_id, source_data.source_name, source_data.external_id,
        source_data.dataset_name, source_data.dataset_version, source_data.source_url,
        source_data.license, source_data.attribution, source_data.raw_payload_hash,
        'pending', import_job, source_data.metadata
      ) on conflict do nothing;

      select source_record.id into actual_source_id
      from public.food_source_records source_record
      where source_record.source_name = 'usda'
        and source_record.dataset_name = 'FoodData Central'
        and source_record.dataset_version = source_data.dataset_version
        and source_record.external_id = external_food_id
        and source_record.food_id = actual_food_id
        and source_record.import_job_id = import_job;
      if actual_source_id is null or actual_source_id <> source_data.id then
        raise exception 'Source record already exists outside this resumable import job';
      end if;

      insert into public.food_names (food_id, name, locale, name_type, source_record_id)
      values (actual_food_id, food_data.name, 'en', 'primary', actual_source_id)
      on conflict (food_id, locale, normalized_name) do nothing;
      if not exists (
        select 1 from public.food_names food_name
        where food_name.food_id = actual_food_id
          and food_name.source_record_id = actual_source_id
          and food_name.name_type = 'primary'
          and food_name.normalized_name = lower(btrim(food_data.name))
      ) then
        raise exception 'Primary food name could not be linked to the USDA source record';
      end if;

      required_count := 0;
      for nutrient_data in select value from jsonb_array_elements(item->'required_nutrients')
      loop
        if (nutrient_data->>'nutrient_code') not in ('208', '203', '204', '205')
          or nullif(nutrient_data->>'source_nutrient_id', '') is null
          or nullif(nutrient_data->>'nutrient_name', '') is null
          or nullif(nutrient_data->>'amount', '') is null
          or (nutrient_data->>'amount')::numeric < 0
          or (nutrient_data->>'basis_amount')::numeric <> 100
          or nutrient_data->>'basis_unit' is distinct from food_data.serving_unit
          or not (
            ((nutrient_data->>'nutrient_code') = '208'
              and lower(nutrient_data->>'unit') in ('kcal', 'kilocalorie', 'kilocalories'))
            or ((nutrient_data->>'nutrient_code') in ('203', '204', '205')
              and lower(nutrient_data->>'unit') in ('g', 'gram', 'grams'))
          ) then
          raise exception 'Required USDA macro has an invalid code, unit, value, or basis';
        end if;
        if (
          ((nutrient_data->>'nutrient_code') = '208' and (nutrient_data->>'amount')::numeric <> food_data.cal)
          or ((nutrient_data->>'nutrient_code') = '203' and (nutrient_data->>'amount')::numeric <> food_data.protein)
          or ((nutrient_data->>'nutrient_code') = '204' and (nutrient_data->>'amount')::numeric <> food_data.fat)
          or ((nutrient_data->>'nutrient_code') = '205' and (nutrient_data->>'amount')::numeric <> food_data.carb)
        ) then
          raise exception 'Required USDA macro does not match the legacy food summary value';
        end if;
        insert into public.food_nutrients (
          food_id, source_record_id, source_nutrient_id, nutrient_code, nutrient_name,
          amount, unit, basis_amount, basis_unit, nutrient_category
        ) values (
          actual_food_id, actual_source_id, nutrient_data->>'source_nutrient_id',
          nutrient_data->>'nutrient_code', nutrient_data->>'nutrient_name',
          (nutrient_data->>'amount')::numeric, nutrient_data->>'unit',
          100, food_data.serving_unit, 'macronutrient'
        ) on conflict (source_record_id, source_nutrient_id) do nothing;
        required_count := required_count + 1;
      end loop;
      if required_count <> 4 or (
        select count(distinct required_macro->>'nutrient_code')
        from jsonb_array_elements(item->'required_nutrients') required_macro
      ) <> 4 then
        raise exception 'Food bundle does not contain all four required USDA macros';
      end if;

      if jsonb_typeof(item->'label_serving') = 'object' then
        insert into public.food_servings (
          food_id, source_record_id, source_serving_id, description, amount, unit,
          grams, millilitres, is_default
        ) values (
          actual_food_id, actual_source_id, 'label-serving',
          item->'label_serving'->>'description',
          (item->'label_serving'->>'amount')::numeric,
          item->'label_serving'->>'unit',
          nullif(item->'label_serving'->>'grams', '')::numeric,
          nullif(item->'label_serving'->>'millilitres', '')::numeric,
          true
        ) on conflict (source_record_id, source_serving_id) do nothing;
      end if;

      if jsonb_typeof(item->'barcode') = 'object' then
        insert into public.food_barcodes (
          food_id, source_record_id, barcode, barcode_format, verification_status
        ) values (
          actual_food_id, actual_source_id, item->'barcode'->>'barcode',
          item->'barcode'->>'barcode_format', 'pending'
        ) on conflict (barcode, source_record_id) do nothing;
      end if;

      insert into public.food_import_foods (job_id, external_id, food_id, status, failure_reason, food_created)
      values (import_job, external_food_id, actual_food_id, 'complete', null, food_was_inserted)
      on conflict on constraint food_import_foods_pkey do update
      set food_id = excluded.food_id, status = 'complete',
          failure_reason = null,
          food_created = public.food_import_foods.food_created or excluded.food_created,
          updated_at = now();
      external_id := external_food_id;
      status := 'complete';
      error_message := null;
      return next;
    exception when others then
      insert into public.food_import_foods (job_id, external_id, food_id, status, failure_reason, food_created)
      values (import_job, coalesce(external_food_id, 'row:' || row_number_value), null, 'failed', sqlerrm, false)
      on conflict on constraint food_import_foods_pkey do update
      set status = 'failed', failure_reason = excluded.failure_reason, food_created = false, updated_at = now();
      insert into public.food_import_rejections (
        job_id, source_file, row_number, external_id, reason, details
      ) values (
        import_job, 'food.csv', greatest(coalesce(row_number_value, 1), 1),
        external_food_id, 'food_bundle_write_failed',
        jsonb_build_object('food_id', external_food_id, 'message', left(sqlerrm, 300))
      )
      on conflict (job_id, source_file, row_number) do update
      set details = public.food_import_rejections.details || excluded.details;
      external_id := external_food_id;
      status := 'failed';
      error_message := left(sqlerrm, 300);
      return next;
    end;
  end loop;
end
$function$;

revoke all on function public.import_food_catalog_batch(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.import_food_catalog_batch(uuid, jsonb) to service_role;

create or replace function public.food_import_job_summary(import_job uuid)
returns table (
  unique_foods bigint,
  complete_foods bigint,
  failed_foods bigint,
  inserted_food_rows bigint,
  source_records bigint,
  nutrient_rows bigint,
  serving_rows bigint,
  barcode_rows bigint,
  optional_rejections bigint,
  blocking_rejections bigint
)
language sql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
  select
    count(distinct imported_food.external_id),
    count(distinct imported_food.external_id) filter (where imported_food.status = 'complete'),
    count(distinct imported_food.external_id) filter (where imported_food.status = 'failed'),
    count(distinct imported_food.external_id) filter (where imported_food.status = 'complete' and imported_food.food_created),
    (select count(*) from public.food_source_records source_record where source_record.import_job_id = import_job),
    (select count(*) from public.food_nutrients nutrient
      join public.food_source_records source_record on source_record.id = nutrient.source_record_id
      where source_record.import_job_id = import_job),
    (select count(*) from public.food_servings serving
      join public.food_source_records source_record on source_record.id = serving.source_record_id
      where source_record.import_job_id = import_job),
    (select count(*) from public.food_barcodes barcode
      join public.food_source_records source_record on source_record.id = barcode.source_record_id
      where source_record.import_job_id = import_job),
    (select count(*) from public.food_import_rejections rejection
      where rejection.job_id = import_job
        and rejection.reason like 'optional_nutrient_%'),
    (select count(*) from public.food_import_rejections rejection
      where rejection.job_id = import_job
        and rejection.details ->> 'job_blocker' = 'true')
  from public.food_import_foods imported_food
  where imported_food.job_id = import_job;
$function$;

revoke all on function public.food_import_job_summary(uuid) from public, anon, authenticated;
grant execute on function public.food_import_job_summary(uuid) to service_role;

create or replace function public.search_food_catalog(
  search_query text,
  category_filter text default null,
  requested_limit integer default 20,
  requested_offset integer default 0
)
returns table (
  id uuid,
  name text,
  name_local text,
  category text,
  subcategory text,
  cal numeric,
  protein numeric,
  carb numeric,
  fat numeric,
  fiber numeric,
  sodium numeric,
  sugar numeric,
  serving_size numeric,
  serving_unit text,
  barcode text,
  brand text,
  is_indian boolean,
  source text,
  verified boolean,
  source_food_id text,
  source_record_id uuid
)
language sql
stable
security invoker
set search_path = public, extensions, pg_temp
as $function$
  with term as (
    select nullif(btrim(search_query), '') as value
  ),
  matches as (
    select distinct on (f.id)
      f.id,
      f.name,
      f.name_local,
      f.category,
      f.subcategory,
      f.cal,
      f.protein,
      f.carb,
      f.fat,
      f.fiber,
      f.sodium,
      f.sugar,
      f.serving_size,
      f.serving_unit,
      f.barcode,
      f.brand,
      f.is_indian,
      f.source,
      f.verified,
      source_record.external_id as source_food_id,
      source_record.id as source_record_id,
      case
        when lower(f.name) = lower(term.value) then 0
        when lower(f.name) like lower(term.value) || '%' then 1
        else 2
      end as match_rank,
      greatest(
        extensions.similarity(f.name, term.value),
        coalesce(max(extensions.similarity(food_name.normalized_name, lower(term.value))), 0)
      ) as match_score
    from public.foods f
    cross join term
    left join public.food_names food_name on food_name.food_id = f.id
    left join lateral (
      select fsr.id, fsr.external_id
      from public.food_source_records fsr
      where fsr.food_id = f.id
        and fsr.source_name = f.source
        and fsr.verification_status = 'verified'
      order by fsr.imported_at desc, fsr.id
      limit 1
    ) source_record on true
    where f.verified is true
      and f.review_status = 'approved'
      and (
        category_filter is null
        or btrim(category_filter) = ''
        or lower(btrim(category_filter)) = 'all'
        or lower(f.category) = lower(btrim(category_filter))
      )
      and (
        term.value is null
        or lower(f.name) = lower(term.value)
        or f.name ilike '%' || term.value || '%'
        or f.name % term.value
        or to_tsvector('simple', f.name) @@ plainto_tsquery('simple', term.value)
        or f.brand ilike '%' || term.value || '%'
        or f.brand % term.value
        or food_name.normalized_name ilike '%' || lower(term.value) || '%'
        or food_name.normalized_name % lower(term.value)
      )
    group by
      f.id, f.name, f.name_local, f.category, f.subcategory, f.cal, f.protein,
      f.carb, f.fat, f.fiber, f.sodium, f.sugar, f.serving_size, f.serving_unit,
      f.barcode, f.brand, f.is_indian, f.source, f.verified, term.value,
      source_record.external_id, source_record.id
    order by f.id, match_rank, match_score desc
  )
  select
    matches.id,
    matches.name,
    matches.name_local,
    matches.category,
    matches.subcategory,
    matches.cal,
    matches.protein,
    matches.carb,
    matches.fat,
    matches.fiber,
    matches.sodium,
    matches.sugar,
    matches.serving_size,
    matches.serving_unit,
    matches.barcode,
    matches.brand,
    matches.is_indian,
    matches.source,
    matches.verified,
    matches.source_food_id,
    matches.source_record_id
  from matches
  order by matches.match_rank, matches.match_score desc, matches.name, matches.id
  limit least(greatest(coalesce(requested_limit, 20), 1), 50)
  offset least(greatest(coalesce(requested_offset, 0), 0), 1000000);
$function$;

revoke all on function public.search_food_catalog(text, text, integer, integer) from public;
grant execute on function public.search_food_catalog(text, text, integer, integer) to anon, authenticated;

create or replace function public.search_food_barcode(search_barcode text)
returns table (
  id uuid,
  name text,
  name_local text,
  category text,
  subcategory text,
  cal numeric,
  protein numeric,
  carb numeric,
  fat numeric,
  fiber numeric,
  sodium numeric,
  sugar numeric,
  serving_size numeric,
  serving_unit text,
  barcode text,
  brand text,
  is_indian boolean,
  source text,
  verified boolean,
  source_food_id text,
  source_record_id uuid
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $function$
  select
    f.id,
    f.name,
    f.name_local,
    f.category,
    f.subcategory,
    f.cal,
    f.protein,
    f.carb,
    f.fat,
    f.fiber,
    f.sodium,
    f.sugar,
    f.serving_size,
    f.serving_unit,
    b.barcode,
    f.brand,
    f.is_indian,
    f.source,
    f.verified,
    source_record.external_id,
    source_record.id
  from public.food_barcodes b
  join public.foods f on f.id = b.food_id
  join public.food_source_records source_record
    on source_record.id = b.source_record_id
    and source_record.food_id = f.id
  where b.barcode = btrim(search_barcode)
    and b.verification_status = 'verified'
    and source_record.verification_status = 'verified'
    and f.verified is true
    and f.review_status = 'approved'
    and not exists (
      select 1
      from public.food_barcodes conflicting_barcode
      join public.foods conflicting_food on conflicting_food.id = conflicting_barcode.food_id
      where conflicting_barcode.barcode = b.barcode
        and conflicting_barcode.verification_status = 'verified'
        and conflicting_food.verified is true
        and conflicting_food.review_status = 'approved'
        and conflicting_food.id <> f.id
    )
  order by f.updated_at desc, f.id, b.id
  limit 1;
$function$;

revoke all on function public.search_food_barcode(text) from public;
grant execute on function public.search_food_barcode(text) to anon, authenticated;

create or replace function public.approve_food_import_job(import_job uuid)
returns table (approved_foods bigint, pending_foods bigint, verified_barcodes bigint)
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  job public.food_import_jobs%rowtype;
begin
  select job_row.* into job from public.food_import_jobs job_row where job_row.id = import_job;
  if not found then
    raise exception 'Food import job not found';
  end if;
  if job.source_name <> 'usda' or job.dataset_name <> 'FoodData Central'
    or job.status <> 'completed' or job.total_records <= 0
    or job.processed_records <> job.total_records or job.failed_records <> 0 then
    raise exception 'Food import job is incompatible, incomplete, or not successfully completed';
  end if;
  if (
    select count(*) from public.food_import_foods imported_food
    where imported_food.job_id = import_job
  ) <> job.total_records or exists (
    select 1 from public.food_import_foods imported_food
    where imported_food.job_id = import_job and imported_food.status <> 'complete'
  ) then
    raise exception 'Food import job contains incomplete food bundles';
  end if;

  update public.food_source_records source_record
  set verification_status = 'verified'
  from public.foods food
  where source_record.import_job_id = import_job
    and source_record.source_name = 'usda'
    and source_record.dataset_name = 'FoodData Central'
    and source_record.verification_status = 'pending'
    and exists (
      select 1 from public.food_import_foods imported_food
      where imported_food.job_id = import_job
        and imported_food.external_id = source_record.external_id
        and imported_food.food_id = source_record.food_id
        and imported_food.status = 'complete'
    )
    and source_record.dataset_version <> ''
    and source_record.source_url like 'https://%'
    and source_record.license is not null
    and btrim(source_record.license) <> ''
    and source_record.attribution is not null
    and btrim(source_record.attribution) <> ''
    and source_record.raw_payload_hash ~ '^[0-9a-f]{64}$'
    and food.id = source_record.food_id
    and food.canonical_key = 'usda:fdc:' || source_record.external_id
    and food.review_status = 'pending'
    and food.verified is false
    and btrim(food.name) <> ''
    and btrim(food.category) <> ''
    and food.cal is not null and food.cal >= 0 and food.cal <= 10000
    and food.protein is not null and food.protein >= 0
    and food.carb is not null and food.carb >= 0
    and food.fat is not null and food.fat >= 0
    and food.protein + food.carb + food.fat <= greatest(120, coalesce(food.serving_size, 100) * 1.2)
    and exists (
      select 1
      from public.food_names food_name
      where food_name.food_id = food.id
        and food_name.source_record_id = source_record.id
        and food_name.name_type = 'primary'
        and btrim(food_name.name) <> ''
    )
    and not exists (
      select 1
      from public.food_import_rejections rejection
      where rejection.job_id = import_job
        and rejection.source_file in ('food.csv', 'food_nutrient.csv')
        and rejection.reason not like 'optional_nutrient_%'
        and (
          rejection.details ->> 'food_id' = source_record.external_id
          or rejection.external_id = source_record.external_id
          or rejection.details ->> 'job_blocker' = 'true'
        )
    )
    and (
      select count(distinct nutrient.nutrient_code)
      from public.food_nutrients nutrient
      where nutrient.food_id = food.id
        and nutrient.source_record_id = source_record.id
        and nutrient.basis_amount = 100
        and nutrient.basis_unit = food.serving_unit
        and nutrient.amount is not null
        and nutrient.amount >= 0
        and nutrient.amount::text not in ('NaN', 'Infinity', '-Infinity')
        and (
          (nutrient.nutrient_code = '208' and lower(nutrient.unit) in ('kcal', 'kilocalorie', 'kilocalories'))
          or (nutrient.nutrient_code in ('203', '204', '205') and lower(nutrient.unit) in ('g', 'gram', 'grams'))
        )
    ) >= 4;

  update public.foods food
  set verified = true,
      review_status = 'approved',
      updated_at = now()
  where food.review_status = 'pending'
    and food.verified is false
    and exists (
      select 1
      from public.food_source_records source_record
      where source_record.food_id = food.id
        and source_record.import_job_id = import_job
        and source_record.verification_status = 'verified'
    );

  update public.food_barcodes barcode
  set verification_status = 'verified'
  where barcode.verification_status = 'pending'
    and exists (
      select 1
      from public.food_source_records source_record
      join public.foods food on food.id = source_record.food_id
      where source_record.id = barcode.source_record_id
        and source_record.import_job_id = import_job
        and source_record.verification_status = 'verified'
        and food.verified is true
        and food.review_status = 'approved'
    )
    and barcode.id = (
      select candidate.id
      from public.food_barcodes candidate
      join public.food_source_records candidate_source on candidate_source.id = candidate.source_record_id
      join public.foods candidate_food on candidate_food.id = candidate.food_id
      where candidate.barcode = barcode.barcode
        and candidate.verification_status in ('pending', 'verified')
        and candidate_source.verification_status = 'verified'
        and candidate_food.verified is true
        and candidate_food.review_status = 'approved'
      order by candidate_source.imported_at desc, candidate.id
      limit 1
    )
    and (
      select count(distinct candidate.food_id)
      from public.food_barcodes candidate
      join public.food_source_records candidate_source on candidate_source.id = candidate.source_record_id
      join public.foods candidate_food on candidate_food.id = candidate.food_id
      where candidate.barcode = barcode.barcode
        and candidate.verification_status in ('pending', 'verified')
        and candidate_source.verification_status = 'verified'
        and candidate_food.verified is true
        and candidate_food.review_status = 'approved'
    ) = 1;

  update public.food_barcodes barcode
  set verification_status = 'rejected'
  where barcode.verification_status = 'pending'
    and exists (
      select 1
      from public.food_source_records source_record
      join public.foods food on food.id = source_record.food_id
      where source_record.id = barcode.source_record_id
        and source_record.import_job_id = import_job
        and source_record.verification_status = 'verified'
        and food.verified is true
        and food.review_status = 'approved'
    )
    and exists (
      select 1
      from public.food_barcodes conflicting_barcode
      join public.food_source_records conflicting_source on conflicting_source.id = conflicting_barcode.source_record_id
      join public.foods conflicting_food on conflicting_food.id = conflicting_barcode.food_id
      where conflicting_barcode.barcode = barcode.barcode
        and conflicting_barcode.id <> barcode.id
        and conflicting_barcode.verification_status in ('pending', 'verified')
        and conflicting_source.verification_status = 'verified'
        and conflicting_food.verified is true
        and conflicting_food.review_status = 'approved'
        and conflicting_food.id <> barcode.food_id
    );

  return query
  select
    count(distinct food.id) filter (where food.verified is true and food.review_status = 'approved'),
    count(distinct food.id) filter (where food.verified is false or food.review_status <> 'approved'),
    (
      select count(distinct barcode.barcode)
      from public.food_barcodes barcode
      join public.food_source_records source_record on source_record.id = barcode.source_record_id
      where source_record.import_job_id = import_job
        and barcode.verification_status = 'verified'
    )
  from public.food_source_records source_record
  join public.foods food on food.id = source_record.food_id
  where source_record.import_job_id = import_job;
end
$function$;

revoke all on function public.approve_food_import_job(uuid) from public, anon, authenticated;
grant execute on function public.approve_food_import_job(uuid) to service_role;
