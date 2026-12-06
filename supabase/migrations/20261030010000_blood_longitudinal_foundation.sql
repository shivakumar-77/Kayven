alter table public.blood_audit_events
  drop constraint if exists blood_audit_events_entity_type_check;
alter table public.blood_audit_events
  add constraint blood_audit_events_entity_type_check
  check (entity_type in ('consent', 'report', 'biomarker_result', 'retest_schedule'));

insert into public.biomarkers (code, name, category) values
  ('hemoglobin', 'Hemoglobin', 'Blood health'),
  ('rbc', 'RBC count', 'Blood health'),
  ('wbc', 'WBC count', 'Blood health'),
  ('platelets', 'Platelet count', 'Blood health'),
  ('hematocrit', 'Hematocrit', 'Blood health'),
  ('mcv', 'MCV', 'Blood health'),
  ('mch', 'MCH', 'Blood health'),
  ('mchc', 'MCHC', 'Blood health'),
  ('fasting_glucose', 'Fasting glucose', 'Metabolic health'),
  ('hba1c', 'HbA1c', 'Metabolic health'),
  ('fasting_insulin', 'Fasting insulin', 'Metabolic health'),
  ('total_cholesterol', 'Total cholesterol', 'Heart health'),
  ('hdl_cholesterol', 'HDL cholesterol', 'Heart health'),
  ('ldl_cholesterol', 'LDL cholesterol', 'Heart health'),
  ('triglycerides', 'Triglycerides', 'Heart health'),
  ('tsh', 'TSH', 'Hormonal health'),
  ('free_t3', 'Free T3', 'Hormonal health'),
  ('free_t4', 'Free T4', 'Hormonal health'),
  ('alt', 'ALT / SGPT', 'Liver health'),
  ('ast', 'AST / SGOT', 'Liver health'),
  ('bilirubin_total', 'Total bilirubin', 'Liver health'),
  ('albumin', 'Albumin', 'Liver health'),
  ('creatinine', 'Creatinine', 'Kidney health'),
  ('urea', 'Urea', 'Kidney health'),
  ('egfr', 'eGFR', 'Kidney health'),
  ('vitamin_d', '25-hydroxy vitamin D', 'Nutritional markers'),
  ('vitamin_b12', 'Vitamin B12', 'Nutritional markers'),
  ('ferritin', 'Ferritin', 'Nutritional markers'),
  ('iron', 'Iron', 'Nutritional markers'),
  ('other', 'Other (enter as printed)', 'Other')
on conflict (code) do update set
  name = excluded.name,
  category = excluded.category,
  active = true;

alter table public.biomarker_results
  add column if not exists biomarker_name_as_reported text
    check (biomarker_name_as_reported is null or length(biomarker_name_as_reported) between 1 and 120);

create table if not exists public.retest_schedules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  biomarker_id uuid references public.biomarkers(id),
  report_id uuid,
  due_on date not null,
  interval_months integer check (interval_months in (3, 6)),
  note text check (note is null or length(note) <= 500),
  source text not null default 'member_selected' check (source = 'member_selected'),
  status text not null default 'scheduled' check (status in ('scheduled', 'completed', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (report_id, user_id) references public.blood_reports(id, user_id) on delete set null (report_id)
);

create index if not exists idx_retest_schedules_user_due
  on public.retest_schedules(user_id, due_on)
  where status = 'scheduled';

create table if not exists public.blood_storage_cleanup_queue (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  storage_path text not null unique,
  reason text not null check (reason in ('report_delete', 'account_delete')),
  attempts integer not null default 0 check (attempts >= 0),
  last_error_code text check (last_error_code is null or length(last_error_code) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists idx_blood_storage_cleanup_pending
  on public.blood_storage_cleanup_queue(created_at)
  where completed_at is null;

create or replace function public.audit_blood_retest_schedule()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_action text;
begin
  v_action := case
    when tg_op = 'INSERT' then 'scheduled'
    when old.status = 'scheduled' and new.status = 'completed' then 'completed'
    when old.status = 'scheduled' and new.status = 'cancelled' then 'cancelled'
    else 'updated'
  end;
  insert into public.blood_audit_events(user_id, actor_user_id, entity_type, entity_id, action)
  values (new.user_id, coalesce(auth.uid(), new.user_id), 'retest_schedule', new.id, v_action);
  return new;
end;
$$;

drop trigger if exists audit_blood_retest_schedule on public.retest_schedules;
create trigger audit_blood_retest_schedule
  after insert or update on public.retest_schedules
  for each row execute function public.audit_blood_retest_schedule();

create or replace function public.queue_blood_report_storage_cleanup()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.blood_storage_cleanup_queue(user_id, storage_path, reason)
  values (old.user_id, old.storage_path, 'account_delete')
  on conflict (storage_path) do nothing;
  return old;
end;
$$;

drop trigger if exists queue_blood_report_storage_cleanup on public.blood_reports;
create trigger queue_blood_report_storage_cleanup
  after delete on public.blood_reports
  for each row execute function public.queue_blood_report_storage_cleanup();

alter table public.retest_schedules enable row level security;
alter table public.blood_storage_cleanup_queue enable row level security;

drop policy if exists "Members manage their blood retest schedules" on public.retest_schedules;
create policy "Members manage their blood retest schedules"
  on public.retest_schedules for all to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and (report_id is null or exists (
      select 1 from public.blood_reports report
      where report.id = report_id
        and report.user_id = auth.uid()
        and report.deleted_at is null
    ))
  );

drop policy if exists "Members upload own blood report objects with consent" on storage.objects;

revoke all on public.retest_schedules, public.blood_storage_cleanup_queue from anon, authenticated;
grant select, insert, update on public.retest_schedules to authenticated;
grant all on public.retest_schedules, public.blood_storage_cleanup_queue to service_role;
revoke all on function public.audit_blood_retest_schedule() from public, anon, authenticated;
revoke all on function public.queue_blood_report_storage_cleanup() from public, anon, authenticated;
