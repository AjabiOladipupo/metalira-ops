-- Slice 4.4b (docs/PHASE_12_WAVE_4.md "4.4b Reports: money and pay"): a saved layout may now be a money
-- report, so a role showing only Costs, Invoices or Payroll may keep and see layouts too. Layouts only:
-- no figure is stored, and each person's rows still come from their own row-level security. No new
-- table, column or grant. The new kinds join the saved_reports_source_known check; no new filter.

set local lock_timeout = '5s';

alter table public.saved_reports
  drop constraint if exists saved_reports_source_text,
  drop constraint if exists saved_reports_source_known,
  add constraint saved_reports_source_known check (
    source in ('people', 'days', 'leave', 'balances', 'claims', 'costs', 'invoices', 'pay'));

update private.area_tables
set read_areas = '{people,timesheets,leave,costs,invoices,payroll}',
    write_areas = '{people,timesheets,leave,costs,invoices,payroll}'
where table_name = 'saved_reports';

drop policy saved_reports_area on public.saved_reports;
create policy saved_reports_area on public.saved_reports as restrictive for select to authenticated
  using (organisation_id not in (
    select private.hidden_all_area_org_ids(
      array['people', 'timesheets', 'leave', 'costs', 'invoices', 'payroll'])));

update private.audit_rules
set areas = '{people,timesheets,leave,costs,invoices,payroll}'
where scope = 'part' and name = 'saved_reports';
