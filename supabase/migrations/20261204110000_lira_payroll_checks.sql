-- Slice L2.4: Lira's payroll checks (docs/LIRA.md stage 2 decisions 14, 15, 16 and 23).
--
-- The four reads (payroll.readiness, payroll.minimum_wage_check, payroll.integrity_checks,
-- payroll.run_variance; src/server/payroll/checks.ts) run with the signed-in member's own client
-- and read tables owner, hr and finance already read under RLS (payroll_inputs, payroll_runs,
-- payslips, payroll_anomalies, payroll_adjustments, tax_rule_sets, workers). One count needs this
-- migration: "never signed in to the worker app" (decision 16). Worker sign-ins
-- (public.worker_credentials) are readable by owner, admin and hr only, so finance, a payroll
-- reader, would see no rows and every paid worker would look as if they had never signed in.
--
-- public.lira_run_sign_in_counts(p_organisation_id, p_run_id) returns two counts for one regular
-- run of the company: the workers it pays more than ₦0 (reversal rows aside) and how many of them
-- have no worker-app sign-in on record (no login, or a login never used). Counts only: no worker
-- id, name or date. Owner, hr and finance only (private.require_payroll_reader, 42501 otherwise);
-- a run that isn't this company's regular run is refused with 22023. Nothing is written, so
-- nothing is audited. No new table, so no new isolation entry.
--
-- A count of 1 in a very small run can point to a person; that is the same line L2.1 drew for
-- payroll.inputs (docs/LIRA.md "What L2.1 built"): only roles that open the payroll screens see it.

create function private.lira_run_sign_in_counts(p_organisation_id uuid, p_run_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_workers integer;
  v_never integer;
begin
  perform private.require_payroll_reader(p_organisation_id);
  if p_run_id is null or not exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id
      and r.id = p_run_id
      and r.kind = 'regular'
  ) then
    raise exception 'That payroll run wasn''t found.' using errcode = '22023';
  end if;

  select count(*)::integer,
         count(*) filter (where c.last_sign_in_at is null)::integer
  into v_workers, v_never
  from (
    select distinct p.worker_id
    from public.payslips p
    where p.organisation_id = p_organisation_id
      and p.run_id = p_run_id
      and p.sign = 1
      and p.net_kobo > 0
  ) paid
  left join public.worker_credentials c
    on c.organisation_id = p_organisation_id
   and c.worker_id = paid.worker_id;

  return jsonb_build_object('workers', v_workers, 'never_signed_in', v_never);
end;
$$;

comment on function private.lira_run_sign_in_counts(uuid, uuid) is
  'Slice L2.4 (decision 16): of the workers a regular run pays more than 0, how many have no worker-app sign-in on record. Counts only. Owner, hr and finance (require_payroll_reader).';

revoke all on function private.lira_run_sign_in_counts(uuid, uuid) from public, anon;
grant execute on function private.lira_run_sign_in_counts(uuid, uuid) to authenticated;

create function public.lira_run_sign_in_counts(p_organisation_id uuid, p_run_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.lira_run_sign_in_counts(p_organisation_id, p_run_id)
$$;

revoke all on function public.lira_run_sign_in_counts(uuid, uuid) from public, anon;
grant execute on function public.lira_run_sign_in_counts(uuid, uuid) to authenticated;
