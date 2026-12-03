-- Slice L2.R follow-up (owner, 3 Dec 2026): Lira names the workers a run pays who never signed in
-- to the worker app (docs/LIRA.md "What L2.R built", follow-up).
--
-- public.lira_run_never_signed_in(p_organisation_id, p_run_id, p_limit) returns, for one regular
-- run of the company, the exact count of workers it pays more than 0 (reversal rows aside) with
-- no worker-app sign-in on record (no login, or a login never used), and the first `p_limit` of
-- them (1 to 50, default 15) by first name, last name and staff ID (the order Lira lists names
-- in): first name, last name and staff ID only. No worker id, date, contact or personal number.
--
-- Same rules as public.lira_run_sign_in_counts (20261204110000): worker sign-ins
-- (public.worker_credentials) are readable by owner, admin and hr only, so the body is a definer
-- function that checks the caller first: owner, hr and finance only
-- (private.require_payroll_reader, 42501 otherwise), and a run that isn't this company's regular
-- run is refused with 22023. Those roles already see these workers' names on the payroll screens.
-- Nothing is written, so nothing is audited. No new table, so no new isolation entry.

create function private.lira_run_never_signed_in(
  p_organisation_id uuid,
  p_run_id uuid,
  p_limit integer default 15
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 15), 1), 50);
  v_count integer;
  v_people jsonb;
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

  with paid as (
    select distinct p.worker_id
    from public.payslips p
    where p.organisation_id = p_organisation_id
      and p.run_id = p_run_id
      and p.sign = 1
      and p.net_kobo > 0
  ),
  unsigned as (
    select w.first_name, w.last_name, w.staff_id
    from paid
    join public.workers w
      on w.organisation_id = p_organisation_id
     and w.id = paid.worker_id
    left join public.worker_credentials c
      on c.organisation_id = p_organisation_id
     and c.worker_id = paid.worker_id
    where c.last_sign_in_at is null
  )
  select
    (select count(*)::integer from unsigned),
    coalesce(
      (select jsonb_agg(
                jsonb_build_object(
                  'first_name', n.first_name,
                  'last_name', n.last_name,
                  'staff_id', n.staff_id
                )
                order by n.first_name, n.last_name, n.staff_id
              )
       from (
         select * from unsigned
         order by first_name, last_name, staff_id
         limit v_limit
       ) n),
      '[]'::jsonb
    )
  into v_count, v_people;

  return jsonb_build_object('never_signed_in', v_count, 'people', v_people);
end;
$$;

comment on function private.lira_run_never_signed_in(uuid, uuid, integer) is
  'Slice L2.R follow-up: the workers a regular run pays more than 0 with no worker-app sign-in on record: the exact count and the first p_limit (1 to 50) by name, with first name, last name and staff ID only. Owner, hr and finance (require_payroll_reader).';

revoke all on function private.lira_run_never_signed_in(uuid, uuid, integer) from public, anon;
grant execute on function private.lira_run_never_signed_in(uuid, uuid, integer) to authenticated;

create function public.lira_run_never_signed_in(
  p_organisation_id uuid,
  p_run_id uuid,
  p_limit integer default 15
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.lira_run_never_signed_in(p_organisation_id, p_run_id, p_limit)
$$;

revoke all on function public.lira_run_never_signed_in(uuid, uuid, integer) from public, anon;
grant execute on function public.lira_run_never_signed_in(uuid, uuid, integer) to authenticated;
