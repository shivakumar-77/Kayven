create table if not exists public.health_data_consents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  purpose text not null check (purpose in (
    'report_storage',
    'ai_health_intelligence',
    'clinician_review',
    'coaching',
    'provider_sharing',
    'communications'
  )),
  policy_version text not null check (length(policy_version) between 1 and 100),
  consented_at timestamptz not null default now(),
  revoked_at timestamptz,
  check (revoked_at is null or revoked_at >= consented_at)
);

create index if not exists idx_health_data_consents_user_purpose
  on public.health_data_consents(user_id, purpose, consented_at desc);

create table if not exists public.blood_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  storage_path text not null unique,
  original_file_name text not null check (length(original_file_name) between 1 and 180),
  mime_type text not null check (mime_type = 'application/pdf'),
  size_bytes bigint not null check (size_bytes between 1 and 20971520),
  extraction_status text not null default 'not_started'
    check (extraction_status in ('not_started', 'pending', 'completed', 'failed')),
  uploaded_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (id, user_id),
  check (storage_path like (user_id::text || '/%'))
);

create index if not exists idx_blood_reports_user_uploaded
  on public.blood_reports(user_id, uploaded_at desc)
  where deleted_at is null;

create table if not exists public.biomarkers (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (length(code) between 1 and 80),
  name text not null check (length(name) between 1 and 120),
  category text not null check (length(category) between 1 and 100),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

insert into public.biomarkers (code, name, category) values
  ('hemoglobin', 'Hemoglobin', 'Blood count'),
  ('fasting_glucose', 'Fasting glucose', 'Metabolic'),
  ('hba1c', 'HbA1c', 'Metabolic'),
  ('total_cholesterol', 'Total cholesterol', 'Lipids'),
  ('hdl_cholesterol', 'HDL cholesterol', 'Lipids'),
  ('ldl_cholesterol', 'LDL cholesterol', 'Lipids'),
  ('triglycerides', 'Triglycerides', 'Lipids'),
  ('creatinine', 'Creatinine', 'Kidney'),
  ('alt', 'ALT', 'Liver'),
  ('ast', 'AST', 'Liver'),
  ('tsh', 'TSH', 'Thyroid'),
  ('vitamin_d', '25-hydroxy vitamin D', 'Vitamins'),
  ('vitamin_b12', 'Vitamin B12', 'Vitamins')
on conflict (code) do update set
  name = excluded.name,
  category = excluded.category,
  active = true;

create table if not exists public.biomarker_results (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  report_id uuid not null,
  biomarker_id uuid not null references public.biomarkers(id),
  measured_at date,
  value numeric(18, 6),
  value_text text check (value_text is null or length(value_text) <= 500),
  unit text not null check (length(unit) between 1 and 80),
  reference_low numeric(18, 6),
  reference_high numeric(18, 6),
  reference_range_text text check (reference_range_text is null or length(reference_range_text) <= 500),
  source text not null check (source in ('member_entered', 'ocr', 'laboratory')),
  source_page integer check (source_page is null or source_page > 0),
  extraction_provider text check (extraction_provider is null or length(extraction_provider) <= 120),
  extraction_version text check (extraction_version is null or length(extraction_version) <= 120),
  extraction_confidence numeric(4, 3) check (
    extraction_confidence is null or extraction_confidence between 0 and 1
  ),
  confirmation_status text not null check (confirmation_status in (
    'member_confirmed',
    'needs_member_confirmation',
    'source_confirmed',
    'clinician_verified'
  )),
  created_at timestamptz not null default now(),
  foreign key (report_id, user_id) references public.blood_reports(id, user_id) on delete cascade,
  check ((value is not null) <> (value_text is not null)),
  check (reference_low is null or reference_high is null or reference_low <= reference_high),
  check (
    source <> 'member_entered'
    or (confirmation_status = 'member_confirmed' and extraction_confidence is null)
  )
);

create index if not exists idx_biomarker_results_user_biomarker_date
  on public.biomarker_results(user_id, biomarker_id, measured_at desc nulls last);
create index if not exists idx_biomarker_results_report
  on public.biomarker_results(report_id, user_id);

create table if not exists public.blood_audit_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  actor_user_id uuid references public.profiles(id) on delete set null,
  entity_type text not null check (entity_type in ('consent', 'report', 'biomarker_result')),
  entity_id uuid not null,
  action text not null check (length(action) between 1 and 80),
  occurred_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object')
);

create index if not exists idx_blood_audit_events_user_time
  on public.blood_audit_events(user_id, occurred_at desc);

create or replace function public.audit_blood_health_record()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_record jsonb;
  v_user_id uuid;
  v_entity_id uuid;
  v_action text;
begin
  v_record := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_user_id := (v_record ->> 'user_id')::uuid;
  v_entity_id := (v_record ->> 'id')::uuid;
  v_action := lower(tg_op);

  if tg_table_name = 'health_data_consents' then
    if tg_op = 'INSERT' then
      v_action := 'granted';
    elsif tg_op = 'UPDATE' and old.revoked_at is null and new.revoked_at is not null then
      v_action := 'revoked';
    end if;
  elsif tg_table_name = 'blood_reports' then
    if tg_op = 'UPDATE' and old.deleted_at is null and new.deleted_at is not null then
      v_action := 'deleted';
    elsif tg_op = 'INSERT' then
      v_action := 'uploaded';
    end if;
  end if;

  insert into public.blood_audit_events (user_id, actor_user_id, entity_type, entity_id, action)
  values (
    v_user_id,
    coalesce(auth.uid(), v_user_id),
    case tg_table_name
      when 'health_data_consents' then 'consent'
      when 'blood_reports' then 'report'
      else 'biomarker_result'
    end,
    v_entity_id,
    v_action
  );
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create trigger audit_health_data_consents
  after insert or update on public.health_data_consents
  for each row execute function public.audit_blood_health_record();
create trigger audit_blood_reports
  after insert or update on public.blood_reports
  for each row execute function public.audit_blood_health_record();
create trigger audit_biomarker_results
  after insert or update on public.biomarker_results
  for each row execute function public.audit_blood_health_record();

create or replace function public.create_blood_report_record(
  p_user_id uuid,
  p_storage_path text,
  p_original_file_name text,
  p_size_bytes bigint
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_report_id uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Service role required';
  end if;
  if p_user_id is null or p_storage_path not like p_user_id::text || '/%'
    or p_size_bytes not between 1 and 20971520
    or length(p_original_file_name) not between 1 and 180 then
    raise exception 'Invalid blood report metadata';
  end if;
  if not exists (
    select 1
    from public.health_data_consents
    where user_id = p_user_id
      and purpose = 'report_storage'
      and policy_version = 'india-blood-report-storage-v1'
      and revoked_at is null
  ) then
    raise exception 'Active report storage consent required';
  end if;

  insert into public.blood_reports (user_id, storage_path, original_file_name, mime_type, size_bytes)
  values (p_user_id, p_storage_path, p_original_file_name, 'application/pdf', p_size_bytes)
  returning id into v_report_id;
  return v_report_id;
end;
$$;

create or replace function public.revoke_blood_report_consent()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_count integer;
begin
  if auth.role() is distinct from 'authenticated' or v_user_id is null then
    raise exception 'Authenticated user required';
  end if;
  update public.health_data_consents
  set revoked_at = now()
  where user_id = v_user_id
    and purpose = 'report_storage'
    and policy_version = 'india-blood-report-storage-v1'
    and revoked_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.soft_delete_blood_report(
  p_report_id uuid,
  p_user_id uuid
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_storage_path text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Service role required';
  end if;
  update public.blood_reports
  set deleted_at = now()
  where id = p_report_id
    and user_id = p_user_id
    and deleted_at is null
  returning storage_path into v_storage_path;
  return v_storage_path;
end;
$$;

alter table public.health_data_consents enable row level security;
alter table public.blood_reports enable row level security;
alter table public.biomarkers enable row level security;
alter table public.biomarker_results enable row level security;
alter table public.blood_audit_events enable row level security;

drop policy if exists "Members read their blood health consents" on public.health_data_consents;
create policy "Members read their blood health consents"
  on public.health_data_consents for select to authenticated
  using (auth.uid() = user_id);
drop policy if exists "Members grant their own health data consent" on public.health_data_consents;
create policy "Members grant their own health data consent"
  on public.health_data_consents for insert to authenticated
  with check (
    auth.uid() = user_id
    and purpose = 'report_storage'
    and policy_version = 'india-blood-report-storage-v1'
    and revoked_at is null
  );

drop policy if exists "Members read their active blood reports" on public.blood_reports;
create policy "Members read their active blood reports"
  on public.blood_reports for select to authenticated
  using (auth.uid() = user_id and deleted_at is null);

drop policy if exists "Members read biomarker catalog" on public.biomarkers;
create policy "Members read biomarker catalog"
  on public.biomarkers for select to authenticated using (active);

drop policy if exists "Members read their biomarker results" on public.biomarker_results;
create policy "Members read their biomarker results"
  on public.biomarker_results for select to authenticated
  using (
    auth.uid() = user_id
    and exists (
      select 1 from public.blood_reports report
      where report.id = report_id
        and report.user_id = auth.uid()
        and report.deleted_at is null
    )
  );
drop policy if exists "Members record confirmed values from their reports" on public.biomarker_results;
create policy "Members record confirmed values from their reports"
  on public.biomarker_results for insert to authenticated
  with check (
    auth.uid() = user_id
    and source = 'member_entered'
    and confirmation_status = 'member_confirmed'
    and extraction_confidence is null
    and exists (
      select 1 from public.blood_reports report
      where report.id = report_id
        and report.user_id = auth.uid()
        and report.deleted_at is null
    )
    and exists (
      select 1 from public.health_data_consents consent
      where consent.user_id = auth.uid()
        and consent.purpose = 'report_storage'
        and consent.policy_version = 'india-blood-report-storage-v1'
        and consent.revoked_at is null
    )
  );

revoke all on public.health_data_consents, public.blood_reports, public.biomarkers,
  public.biomarker_results, public.blood_audit_events from anon, authenticated;
grant select, insert on public.health_data_consents to authenticated;
grant select on public.blood_reports, public.biomarkers, public.biomarker_results to authenticated;
grant insert on public.biomarker_results to authenticated;
grant all on public.health_data_consents, public.blood_reports, public.biomarkers,
  public.biomarker_results, public.blood_audit_events to service_role;
revoke all on function public.create_blood_report_record(uuid, text, text, bigint) from public, anon, authenticated;
grant execute on function public.create_blood_report_record(uuid, text, text, bigint) to service_role;
revoke all on function public.revoke_blood_report_consent() from public, anon;
grant execute on function public.revoke_blood_report_consent() to authenticated;
revoke all on function public.soft_delete_blood_report(uuid, uuid) from public, anon, authenticated;
grant execute on function public.soft_delete_blood_report(uuid, uuid) to service_role;
revoke all on function public.audit_blood_health_record() from public, anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('blood-reports-private', 'blood-reports-private', false, 20971520, array['application/pdf'])
on conflict (id) do update set
  name = excluded.name,
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Members read own blood report objects" on storage.objects;
create policy "Members read own blood report objects"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'blood-reports-private'
    and (storage.foldername(name))[1] = auth.uid()::text
    and exists (
      select 1 from public.blood_reports report
      where report.storage_path = name
        and report.user_id = auth.uid()
        and report.deleted_at is null
    )
  );

drop policy if exists "Members upload own blood report objects with consent" on storage.objects;
create policy "Members upload own blood report objects with consent"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'blood-reports-private'
    and (storage.foldername(name))[1] = auth.uid()::text
    and exists (
      select 1 from public.health_data_consents consent
      where consent.user_id = auth.uid()
        and consent.purpose = 'report_storage'
        and consent.policy_version = 'india-blood-report-storage-v1'
        and consent.revoked_at is null
    )
  );
