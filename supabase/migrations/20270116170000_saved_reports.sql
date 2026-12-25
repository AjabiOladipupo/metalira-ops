-- Slice 4.4a (docs/PHASE_12_WAVE_4.md "4.4a Reports: people and time"): saved report layouts.
--
-- A saved report is a layout only: which kind of report, which columns, which filters, and whether rows
-- are added up. No figure and no row is ever stored. Whoever opens it gets the rows their own row-level
-- security lets them read, so sharing a layout shares nothing else (owner answer 7).
--
-- Every report builder of the company sees every layout; only the person who saved one, an owner or a
-- super admin changes or deletes it. A new kind of report or a new filter (4.4b) is added to the
-- saved_reports_source_known check and the guard's list of filter keys by a later migration.
--
-- Error codes: MLSV0 never through Lira; MLSV1 the name or layout; MLSV2 200 saved reports a company.

set local lock_timeout = '5s';

create table public.saved_reports (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null
    constraint saved_reports_name_text check (
      name = btrim(name) and char_length(name) between 1 and 60
      and name !~ '[\x01-\x1f\x7f-\x9f<>]' and not private.has_personal_number(name)
    ),
  source text not null
    constraint saved_reports_source_known check (source in ('people', 'days', 'leave', 'balances')),
  columns text[] not null constraint saved_reports_columns_count check (
    cardinality(columns) between 1 and 40 and array_position(columns, null) is null
  ),
  filters jsonb not null default '{}'::jsonb constraint saved_reports_filters_object check (
    jsonb_typeof(filters) = 'object' and pg_column_size(filters) <= 4000
  ),
  add_up boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index saved_reports_name_key on public.saved_reports (organisation_id, lower(name));
comment on table public.saved_reports is
  'Slice 4.4a: a report layout (kind, columns, filters). Never figures or rows.';

create function private.saved_reports_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Reports are saved on screen, not through Lira.' using errcode = 'MLSV0';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.created_at := now();
    perform pg_advisory_xact_lock(hashtextextended('saved_reports:' || new.organisation_id::text, 0));
    if (select count(*) from public.saved_reports r where r.organisation_id = new.organisation_id) >= 200 then
      raise exception 'A company keeps at most 200 saved reports.' using errcode = 'MLSV2';
    end if;
  elsif new.organisation_id <> old.organisation_id or new.id <> old.id then
    raise exception 'A saved report stays in its company.' using errcode = 'MLSV1';
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  -- Only the app's own column and filter names. A value that isn't an id or a date (a job title,
  -- a word) is never a number that looks like an ID, phone or account number.
  if exists (select 1 from unnest(new.columns) c where c !~ '^[a-z_]{1,40}$')
    or exists (
      select 1 from jsonb_each(new.filters) f
      where f.key not in ('period', 'from', 'to', 'year', 'site', 'dept', 'title', 'category',
          'group', 'people', 'status')
        or jsonb_typeof(f.value) <> 'string'
        or char_length(f.value #>> '{}') > 120
        or ((f.value #>> '{}') !~* '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|20[0-9]{2}-[0-9]{2}-[0-9]{2})$'
          and private.has_personal_number(f.value #>> '{}'))
    ) then
    raise exception 'This report layout can''t be saved.' using errcode = 'MLSV1';
  end if;
  return new;
end;
$$;

create trigger saved_reports_guard before insert or update on public.saved_reports
  for each row execute function private.saved_reports_guard();
create trigger saved_reports_guard_delete before delete on public.saved_reports
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.saved_reports_guard();
create trigger saved_reports_audit after insert or update on public.saved_reports
  for each row execute function private.audit_row_change();
create trigger saved_reports_audit_delete after delete on public.saved_reports
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.audit_row_change();

-- Areas (CR.4): a role showing any part a report comes from.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('saved_reports', '{people,timesheets,leave}', '{people,timesheets,leave}', null, false);
create trigger saved_reports_area_ins after insert on public.saved_reports referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger saved_reports_area_upd after update on public.saved_reports
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger saved_reports_area_del after delete on public.saved_reports referencing old table as old_rows
  for each statement when (not private.deleting_company()) execute function private.area_write_guard();
alter table public.saved_reports enable always trigger saved_reports_area_ins;
alter table public.saved_reports enable always trigger saved_reports_area_upd;
alter table public.saved_reports enable always trigger saved_reports_area_del;

alter table public.saved_reports enable row level security;
revoke all on table public.saved_reports from anon, authenticated, service_role;
grant select on table public.saved_reports to authenticated, service_role;
grant delete on table public.saved_reports to authenticated;
grant insert (organisation_id, name, source, columns, filters, add_up)
  on table public.saved_reports to authenticated;
grant update (name, source, columns, filters, add_up) on table public.saved_reports to authenticated;

create policy saved_reports_area on public.saved_reports as restrictive for select to authenticated
  using (organisation_id not in (
    select private.hidden_all_area_org_ids(array['people', 'timesheets', 'leave'])));
create policy saved_reports_select on public.saved_reports for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'finance', 'ops_manager'])));
create policy saved_reports_insert on public.saved_reports for insert to authenticated
  with check (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'finance', 'ops_manager'])));
create policy saved_reports_update on public.saved_reports for update to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'super_admin']))
    or (created_by = (select auth.uid()) and organisation_id in (
      select private.role_org_ids(array['owner', 'admin', 'hr', 'finance', 'ops_manager'])))
  )
  with check (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'finance', 'ops_manager'])));
create policy saved_reports_delete on public.saved_reports for delete to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'super_admin']))
    or (created_by = (select auth.uid()) and organisation_id in (
      select private.role_org_ids(array['owner', 'admin', 'hr', 'finance', 'ops_manager'])))
  );

insert into private.audit_rules (scope, name, areas, admin_reads, kind, background)
values ('part', 'saved_reports', '{people,timesheets,leave}', true, 'company', false);

revoke all on function private.saved_reports_guard() from public, anon;
