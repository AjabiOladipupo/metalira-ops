-- Slice MC.2: a linked manager's own self-service in the manager app (owner, 5 Dec 2026: "a Pay
-- page under "Me" for linked managers, and ways for them to do some of this themselves").
--
-- MC.1 (20261206110000_manager_clock_in.sql) lets a manager login be linked to its holder's own
-- employee record (an accepted `manager_clock_links` row) and clock in from My time. MC.2 gives that
-- login the worker app's other self-service for the same record, from the manager app's "Me" group:
-- their own payslips and "Pay so far this cycle", their own days with "This is wrong", leave
-- requests and withdrawing one, and withdrawing a location, selfie or incident photo notice.
--
-- Most of it needs no database change, because the worker app's reads and the dispute already take
-- the record from any membership holding it (`private.my_worker_ids()`): `my_payslips`,
-- `open_payslip_document` (with `assert_payslip_area`'s own-payslip pass), `my_pay_estimate_inputs`
-- (and its estimate-mode scope check), `my_timesheet_days` and `dispute_timesheet_line`. The
-- functions below took the record only from a `worker` login; each now also takes it from a manager
-- login with an accepted link for exactly that membership, record and user
-- (`private.membership_may_clock`, as MC.1's clock-in paths do). Nothing else changes in them:
--
--   * `private.my_worker_in` (request_leave and my_leave_calendar);
--   * `private.withdraw_worker_consent`;
--   * `private.leave_balances`: a linked login reads its own balance when it asks for exactly its
--     own record; asked for anything else it keeps its role's answer (HR all, a line manager their
--     reportees, others refused);
--   * `private.refresh_timesheet_lines`: a linked login whose role reads no timesheets refreshes
--     its own record (35 days at most, as a worker);
--   * `private.cancel_leave_request` (patched in place, its `v_own` line only): a linked login
--     withdraws its own request while it waits for a decision, as a worker does. Approved leave
--     stays HR's to cancel (MLLQ4), and the refusal of one's own leave as a decider (MLLQ6) is kept.
--
-- What stays refused (tests/rls/manager-self-service.test.ts): deciding, approving or correcting
-- one's own day or leave (MLTA1, MLTS1, MLLQ6), one's own pay (MC.1's MLPOW and MLPOA), and anything
-- for a manager login whose link waits, was cancelled or was unlinked (reads use the current link
-- only, MC.1 review M2). No new table.
--
-- Production check after deploy: `private.my_worker_in`, `private.withdraw_worker_consent`,
-- `private.leave_balances`, `private.refresh_timesheet_lines` and `private.cancel_leave_request`
-- each hold `private.membership_may_clock(` once, and `cancel_leave_request` still holds
-- `private.my_identity_worker_ids()` once.

-- ---------------------------------------------------------------------------------------------
-- 1. The caller's own record for the worker app's self-service
-- ---------------------------------------------------------------------------------------------

-- As 20261120111000_worker_consents_inbox.sql, with a linked manager login taken too (the same
-- test as private.my_clock_worker_in). Callers: private.request_leave, private.my_leave_calendar.
create or replace function private.my_worker_in(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_status public.worker_status;
begin
  select m.worker_id, w.status into v_worker, v_status
  from public.memberships m
  join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  where m.organisation_id = p_organisation_id
    and m.user_id = (select private.session_uid())
    and m.worker_id is not null
    and private.membership_may_clock(m.id, m.role = 'worker');
  if v_worker is null then
    raise exception 'Only the employee can do this, signed in to their own login.'
      using errcode = 'MLCN1';
  end if;
  if v_status = 'ended' then
    raise exception 'You have left this company.' using errcode = 'MLCN2';
  end if;
  return v_worker;
end;
$$;

revoke all on function private.my_worker_in(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Withdrawing a notice
-- ---------------------------------------------------------------------------------------------

-- As 20261205211700_incidents.sql, with a linked manager login taken too (MC.1's Claude default 5
-- reversed: a linked manager withdraws a notice from the manager app, as a worker does).
create or replace function private.withdraw_worker_consent(p_organisation_id uuid, p_kind text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_count integer;
begin
  if p_kind is null or p_kind not in ('location', 'selfie', 'incident_photo') then
    raise exception 'Unknown consent.' using errcode = 'MLCN3';
  end if;
  -- A worker who has left may still withdraw: withdrawing only ever narrows what is collected.
  select m.worker_id into v_worker
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = (select private.session_uid())
    and m.worker_id is not null
    and private.membership_may_clock(m.id, m.role = 'worker');
  if v_worker is null then
    raise exception 'Only the employee can do this, signed in to their own login.'
      using errcode = 'MLCN1';
  end if;
  perform set_config('metalira.audit_channel', 'worker_app', true);
  perform pg_advisory_xact_lock(hashtextextended('worker_consents:' || v_worker::text, 0));

  update public.worker_consents c
  set withdrawn_at = greatest(now(), c.accepted_at)
  where c.worker_id = v_worker and c.kind = p_kind and c.withdrawn_at is null;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

revoke all on function private.withdraw_worker_consent(uuid, text) from public, anon;
grant execute on function private.withdraw_worker_consent(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Leave balances: one's own, from a linked login
-- ---------------------------------------------------------------------------------------------

-- As 20261201300000_line_manager_any_role.sql, with one change: the caller's own record is taken
-- from a linked manager login too, and is the answer only when the call asks for exactly that
-- record (a worker login always gets its own). A linked HR user asking for everyone still gets
-- everyone; a linked Finance user asking for everyone is still refused.
create or replace function private.leave_balances(
  p_organisation_id uuid,
  p_year integer,
  p_worker_ids uuid[] default null
)
returns table (
  worker_id uuid,
  leave_type_id uuid,
  granted integer,
  carried integer,
  adjusted integer,
  taken integer,
  pending integer,
  balance integer,
  available integer
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_workers uuid[];
  v_own uuid;
  v_own_is_worker boolean := false;
  v_may_ensure_past boolean := false;
begin
  if private.session_uid() is null or p_organisation_id is null then
    raise exception 'Sign in to see leave balances.' using errcode = '42501';
  end if;
  if p_year is null or p_year not between 2000 and 2100 then
    raise exception 'Choose a year between 2000 and 2100.' using errcode = '22023';
  end if;

  -- Slice MC.2: a worker login, or a manager login with an accepted clock-in link.
  select m.worker_id, m.role = 'worker' into v_own, v_own_is_worker
  from public.memberships m
  where m.organisation_id = p_organisation_id and m.user_id = private.session_uid()
    and m.worker_id is not null
    and private.membership_may_clock(m.id, m.role = 'worker');

  if v_own is not null and (v_own_is_worker or p_worker_ids = array[v_own]) then
    v_workers := array[v_own];
  elsif private.has_role(p_organisation_id, array['owner', 'admin', 'hr']) then
    v_may_ensure_past := true;
    select array_agg(w.id) into v_workers
    from public.workers w
    where w.organisation_id = p_organisation_id
      and (
        (p_worker_ids is null and w.status = 'active')
        or w.id = any (coalesce(p_worker_ids, '{}'::uuid[]))
      );
  elsif private.is_line_manager_in(p_organisation_id) then
    select array_agg(r.id) into v_workers
    from private.my_reportee_ids() r(id)
    join public.workers w on w.id = r.id and w.organisation_id = p_organisation_id
    where (p_worker_ids is null and w.status = 'active')
      or w.id = any (coalesce(p_worker_ids, '{}'::uuid[]));
  else
    raise exception 'Your role can''t see leave balances.' using errcode = '42501';
  end if;

  if v_workers is null or cardinality(v_workers) = 0 then
    return;
  end if;
  -- Workers and line managers ensure only the current year; past years are read-only to them
  -- (owner, admin, hr and the cron may ensure a past year).
  if v_may_ensure_past or p_year = extract(year from private.org_today(p_organisation_id))::integer then
    perform private.leave_ensure_year_core(p_organisation_id, p_year, v_workers);
  end if;

  return query
  select w.id, t.id,
    coalesce(sum(l.days) filter (where l.kind = 'grant'), 0)::integer,
    coalesce(sum(l.days) filter (where l.kind = 'carry_over'), 0)::integer,
    coalesce(sum(l.days) filter (where l.kind = 'adjustment'), 0)::integer,
    (-coalesce(sum(l.days) filter (where l.kind in ('taken', 'returned')), 0))::integer,
    private.leave_pending_days(p_organisation_id, w.id, t.id, p_year, null),
    coalesce(sum(l.days), 0)::integer,
    (coalesce(sum(l.days), 0) - private.leave_pending_days(p_organisation_id, w.id, t.id, p_year, null))::integer
  from public.workers w
  join public.leave_types t on t.organisation_id = w.organisation_id and t.status = 'active'
  left join public.leave_ledger l
    on l.organisation_id = w.organisation_id and l.worker_id = w.id and l.leave_type_id = t.id
   and l.leave_year = p_year
  where w.organisation_id = p_organisation_id and w.id = any (v_workers)
  group by w.id, t.id, t.name
  order by w.id, t.name;
end;
$$;

revoke all on function private.leave_balances(uuid, integer, uuid[]) from public, anon;
grant execute on function private.leave_balances(uuid, integer, uuid[]) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Refreshing one's own timesheet days, from a linked login
-- ---------------------------------------------------------------------------------------------

-- As 20261201300000_line_manager_any_role.sql, with one change in the last branch (a login whose
-- role reads no timesheets): a manager login with an accepted clock-in link refreshes its own
-- record there, as a worker login does (35 days at most). Owners, admins, HR, ops managers and
-- line managers keep their branches; the server asks for the linked record alone.
create or replace function private.refresh_timesheet_lines(
  p_organisation_id uuid,
  p_from date,
  p_to date,
  p_worker_ids uuid[] default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_workers uuid[];
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then
    raise exception 'Choose a range of 62 days or fewer.' using errcode = '22023';
  end if;
  if p_worker_ids is not null and cardinality(p_worker_ids) > 5000 then
    raise exception 'At most 5,000 employees at a time.' using errcode = '22023';
  end if;
  if coalesce(auth.role(), '') = 'service_role' then
    v_workers := p_worker_ids;
  elsif v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to see timesheets.' using errcode = '42501';
  elsif private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']) then
    v_workers := p_worker_ids;
  elsif private.is_line_manager_in(p_organisation_id) then
    select coalesce(array_agg(w.id), '{}'::uuid[]) into v_workers
    from public.workers w
    where w.organisation_id = p_organisation_id
      and (
        w.id in (select private.my_reportee_ids())
        or w.id in (select private.my_worker_ids())
      )
      and (p_worker_ids is null or w.id = any (p_worker_ids));
  else
    -- A worker login, or (slice MC.2) a manager login with an accepted clock-in link.
    if not exists (
      select 1 from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = v_uid
        and (m.role = 'worker' or private.membership_clock_linked(m.id))
    ) then
      raise exception 'Your role can''t see timesheets.' using errcode = '42501';
    end if;
    -- A worker refreshes at most 35 days (security review L3).
    if p_to - p_from > 35 then
      raise exception 'Choose a range of 35 days or fewer.' using errcode = '22023';
    end if;
    select coalesce(array_agg(w.id), '{}'::uuid[]) into v_workers
    from public.workers w
    where w.organisation_id = p_organisation_id
      and (
        w.id in (
          select m.worker_id from public.memberships m
          where m.organisation_id = p_organisation_id and m.user_id = v_uid
            and m.worker_id is not null
            and private.membership_may_clock(m.id, m.role = 'worker')
        )
        -- The crew only while Shifts is on, as for the decisions (security review L3).
        or (
          private.org_shifts_enabled(p_organisation_id)
          and w.id in (select private.my_supervised_crew_ids())
        )
      )
      and (p_worker_ids is null or w.id = any (p_worker_ids));
    -- Never the company-wide lock for a worker login (private.timesheet_lock takes it past 200).
    if cardinality(v_workers) > 200 then
      raise exception 'At most 200 people at a time.' using errcode = '22023';
    end if;
  end if;
  return private.timesheet_refresh(p_organisation_id, p_from, p_to, v_workers);
end;
$$;

revoke all on function private.refresh_timesheet_lines(uuid, date, date, uuid[]) from public, anon;
grant execute on function private.refresh_timesheet_lines(uuid, date, date, uuid[])
  to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 5. Withdrawing one's own leave request, from a linked login
-- ---------------------------------------------------------------------------------------------

-- private.cancel_leave_request was last restated by 20261122200000_payroll_arrears_settlement.sql
-- and patched by MC.1 (its MLLQ6 refusal reads private.my_identity_worker_ids()). Only the line
-- that finds the caller's own record changes, patched into the live body so MC.1's change stays:
-- a manager login with an accepted link counts as the worker for its own request (withdraw while
-- it waits; approved leave is HR's, MLLQ4). The exact pre-image must be there once, and the MC.1
-- refusal must still be there once, or the migration stops.
do $mc2_cancel$
declare
  v_def text;
  v_old constant text :=
    E'    and m.role = ''worker'' and m.worker_id is not null;\n\n  -- The worker''s leave lock first';
  v_new constant text :=
    E'    and m.worker_id is not null\n    and private.membership_may_clock(m.id, m.role = ''worker'');\n\n  -- The worker''s leave lock first';
begin
  v_def := pg_get_functiondef('private.cancel_leave_request(uuid, uuid, text)'::regprocedure);
  if array_length(string_to_array(v_def, v_old), 1) <> 2 then
    raise exception 'MC.2: cancel_leave_request no longer reads the worker''s own record as expected';
  end if;
  if array_length(string_to_array(v_def, 'private.my_identity_worker_ids()'), 1) <> 2 then
    raise exception 'MC.2: cancel_leave_request no longer holds MC.1''s own-leave refusal';
  end if;
  execute replace(v_def, v_old, v_new);
end;
$mc2_cancel$;
