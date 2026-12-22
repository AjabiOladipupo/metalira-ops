-- Slice 13.1 review (money M1; docs/PHASE_13.md "13.1 Review fixes"): can the people left still take
-- ONE saved run to release? The screens ask before anyone is refused. Advisory only: it writes
-- nothing, and no approval, release, submit or role rule calls it or changes.
--
-- 1. private.payroll_run_finisher_left: the test inside private.runs_without_approver, moved here
--    line for line so both read one rule (private.payroll_run_touchers, confirmed access with
--    Payroll shown, and who made or could make the bank file).
-- 2. private.runs_without_approver: the same answer as its last definition
--    (20261205100000_custom_role_areas.sql), now through 1. Its callers (the MLCU5 guards) and its
--    grants (none) stand.
-- 3. public.payroll_run_finishable(company, run): 'yes', 'no_approver' or 'no_releaser'; null for a
--    run with nothing left to decide (released, reversed, discarded) and for a reversal, which has
--    its own rule. Payroll readers of the company with Payroll shown only (42501). It never says
--    who touched what.

create function private.payroll_run_finisher_left(p_organisation_id uuid, p_run_id uuid,
  p_releases boolean)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    where m.organisation_id = p_organisation_id
      and private.payroll_approver_confirmed(p_organisation_id, m.user_id)
      and not (m.user_id = any (private.payroll_run_touchers(p_organisation_id, p_run_id)))
      and (
        not p_releases
        or exists (
          select 1
          from public.payout_batches b
          where b.organisation_id = p_organisation_id
            and b.run_id = p_run_id
            and b.status = 'active'
            and b.made_by is distinct from m.user_id
        )
        or (
          not exists (
            select 1
            from public.payout_batches b
            where b.organisation_id = p_organisation_id
              and b.run_id = p_run_id
              and b.status = 'active'
          )
          and exists (
            select 1
            from public.memberships y
            where y.organisation_id = p_organisation_id
              and y.user_id <> m.user_id
              and y.packs && array['owner', 'finance']::public.membership_role[]
              and not private.member_area_hidden(p_organisation_id, y.user_id, 'payroll')
          )
        )
      )
  )
$$;

revoke all on function private.payroll_run_finisher_left(uuid, uuid, boolean)
  from public, anon, authenticated;

create or replace function private.runs_without_approver(p_organisation_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(r.id order by r.id), '{}')
  from public.payroll_runs r
  where r.organisation_id = p_organisation_id
    and r.status in ('review', 'approved')
    and not private.payroll_run_finisher_left(p_organisation_id, r.id, r.status = 'approved')
$$;

create function private.payroll_run_finishable(p_organisation_id uuid, p_run_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_run public.payroll_runs%rowtype;
begin
  -- A signed-in payroll reader of this company, never the secret key on its own.
  if p_organisation_id is null
    or p_organisation_id not in (select private.user_org_ids()) then
    raise exception 'That run wasn''t found.' using errcode = '42501';
  end if;
  perform private.require_payroll_reader(p_organisation_id);
  select * into v_run
  from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.id = p_run_id;
  if not found then
    raise exception 'That run wasn''t found.' using errcode = '42501';
  end if;
  if v_run.kind = 'reversal' or v_run.discarded_at is not null
    or v_run.status not in ('draft', 'review', 'approved') then
    return null;
  end if;
  if not private.payroll_run_finisher_left(p_organisation_id, p_run_id, false) then
    return 'no_approver';
  end if;
  if not private.payroll_run_finisher_left(p_organisation_id, p_run_id, true) then
    return 'no_releaser';
  end if;
  return 'yes';
end;
$$;

revoke all on function private.payroll_run_finishable(uuid, uuid) from public, anon;
grant execute on function private.payroll_run_finishable(uuid, uuid) to authenticated;

create function public.payroll_run_finishable(p_organisation_id uuid, p_run_id uuid)
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select private.payroll_run_finishable(p_organisation_id, p_run_id)
$$;

revoke all on function public.payroll_run_finishable(uuid, uuid) from public, anon;
grant execute on function public.payroll_run_finishable(uuid, uuid) to authenticated;
