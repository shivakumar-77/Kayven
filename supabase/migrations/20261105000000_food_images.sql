create table if not exists public.food_images (
  id uuid primary key default gen_random_uuid(),
  food_id uuid not null references public.foods(id) on delete cascade,
  source_name text not null default 'openfoodfacts'
    check (source_name = 'openfoodfacts'),
  source_product_code text not null check (source_product_code ~ '^[0-9]{8,14}$'),
  image_url text not null check (
    image_url ~ '^https://images[.]openfoodfacts[.]org/images/products/'
  ),
  source_url text not null,
  license text not null check (license = 'CC BY-SA 3.0'),
  attribution text not null,
  verification_status text not null default 'verified'
    check (verification_status in ('pending', 'verified', 'rejected')),
  imported_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (food_id, source_name)
);

create index if not exists food_images_food_status_idx
  on public.food_images (food_id, verification_status);
create index if not exists food_images_product_code_idx
  on public.food_images (source_product_code);

alter table public.food_images enable row level security;
revoke all on public.food_images from public, anon, authenticated;
grant select on public.food_images to anon, authenticated;
grant all on public.food_images to service_role;

drop policy if exists "public read approved food images" on public.food_images;
create policy "public read approved food images" on public.food_images
  for select to anon, authenticated
  using (
    verification_status = 'verified'
    and public.food_catalog_is_public(food_id)
  );

create or replace function public.import_openfoodfacts_food_images(image_batch jsonb)
returns table (imported_count integer, skipped_count integer)
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  image_record jsonb;
  product_code text;
  image_url text;
  source_url text;
  matched_food_id uuid;
  matching_food_count bigint;
  affected_rows integer;
  imported_total integer := 0;
  skipped_total integer := 0;
begin
  if image_batch is null
    or jsonb_typeof(image_batch) <> 'array'
    or jsonb_array_length(image_batch) > 500
  then
    raise exception 'Image batch must be a JSON array containing no more than 500 items';
  end if;

  for image_record in select value from jsonb_array_elements(image_batch)
  loop
    product_code := btrim(image_record ->> 'product_code');
    image_url := btrim(image_record ->> 'image_url');
    source_url := btrim(image_record ->> 'source_url');

    if product_code is null
      or product_code !~ '^[0-9]{8,14}$'
      or image_url is null
      or image_url !~ '^https://images[.]openfoodfacts[.]org/images/products/'
      or source_url is null
      or source_url <> 'https://world.openfoodfacts.org/product/' || product_code
      or coalesce(image_record ->> 'license', '') <> 'CC BY-SA 3.0'
      or coalesce(image_record ->> 'attribution', '') <> 'Open Food Facts contributors'
    then
      raise exception 'Image record has invalid source, URL, license, or attribution';
    end if;

    select count(distinct barcode.food_id), (array_agg(distinct barcode.food_id))[1]
    into matching_food_count, matched_food_id
    from public.food_barcodes barcode
    join public.food_source_records source_record
      on source_record.id = barcode.source_record_id
      and source_record.food_id = barcode.food_id
    where barcode.barcode = product_code
      and barcode.verification_status = 'verified'
      and source_record.verification_status = 'verified';

    if matching_food_count <> 1 then
      skipped_total := skipped_total + 1;
      continue;
    end if;

    insert into public.food_images (
      food_id, source_name, source_product_code, image_url, source_url,
      license, attribution, verification_status, updated_at
    )
    values (
      matched_food_id, 'openfoodfacts', product_code, image_url, source_url,
      'CC BY-SA 3.0', 'Open Food Facts contributors', 'verified', now()
    )
    on conflict (food_id, source_name) do update
      set source_product_code = excluded.source_product_code,
          image_url = excluded.image_url,
          source_url = excluded.source_url,
          license = excluded.license,
          attribution = excluded.attribution,
          verification_status = excluded.verification_status,
          updated_at = excluded.updated_at
      where food_images.source_product_code is distinct from excluded.source_product_code
        or food_images.image_url is distinct from excluded.image_url
        or food_images.source_url is distinct from excluded.source_url
        or food_images.verification_status is distinct from excluded.verification_status;

    get diagnostics affected_rows = row_count;
    if affected_rows > 0 then
      imported_total := imported_total + 1;
    else
      skipped_total := skipped_total + 1;
    end if;
  end loop;

  return query select imported_total, skipped_total;
end
$function$;

revoke all on function public.import_openfoodfacts_food_images(jsonb) from public, anon, authenticated;
grant execute on function public.import_openfoodfacts_food_images(jsonb) to service_role;
