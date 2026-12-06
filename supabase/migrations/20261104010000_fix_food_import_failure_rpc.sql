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
