-- Slice ML.1: a morning brief from Lira (owner, 23 Dec 2026: "Also add a feature that Lira sends a
-- morning brief to people in the morning"; docs/PHASE_14.md "What ML.1 built").
--
-- No AI model and no job. The app writes the brief from facts it already counts, under the
-- person's own access, when they open it. What is here decides only whose brief is on, whether it is
-- ready today, and whether they have opened or dismissed it.
--
-- 1. organisations.brief_mode and brief_time: the owner's switch (off for everyone) and the time.
-- 2. private.morning_brief_people: one row a person, whether they stopped theirs and the LAST day
--    they opened or dismissed one. Never a history: it can't become a record of when people look.
--    In the private schema, so no signed-in person, export or secret key reads it.
-- 3. Who gets one, and which days are their working days, in one place each.
-- 4. What the app asks and changes.
-- 5. leave_request_list: a role with Leave hidden reads its own reportees' leave only (review M2).
-- 6. morning_briefs_ready: whose brief became ready between two moments, for phone alerts (14.5).
--
-- Refusals: MLMB0 through Lira; MLMB1 no brief for this person now. MLFK1 while paused (AP.4).

-- ---------------------------------------------------------------------------------------------
-- 1. The switch
-- ---------------------------------------------------------------------------------------------

alter table public.organisations
  add column brief_mode text not null default 'off'
    constraint organisations_brief_mode check (brief_mode in ('off', 'managers', 'everyone')),
  add column brief_time time not null default '07:00'
    constraint organisations_brief_time check (
      brief_time between '05:00' and '11:00'
      and extract(minute from brief_time) in (0, 30) and extract(second from brief_time) = 0
    );

comment on column public.organisations.brief_mode is
  'Slice ML.1: Lira''s morning brief is off, on for managers, or on for everyone. Changed only through set_company_brief.';
comment on column public.organisations.brief_time is
  'Slice ML.1: when the brief is ready, in the company''s time zone. Changed only through set_company_brief.';

revoke insert (brief_mode, brief_time), update (brief_mode, brief_time)
  on table public.organisations from anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. A person's own choice and last day
-- ---------------------------------------------------------------------------------------------

create table private.morning_brief_people (
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  stopped boolean not null default false,
  seen_on date,
  primary key (organisation_id, user_id)
);

create index morning_brief_people_user_idx on private.morning_brief_people (user_id);

comment on table private.morning_brief_people is
  'Slice ML.1: whether a person stopped their morning brief, and the last day they opened or dismissed one. The day is replaced, never added to.';

revoke all on table private.morning_brief_people from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. Who, and on which days
-- ---------------------------------------------------------------------------------------------

-- on, or why nobody in this company has a brief: off, paused (AP.4's Lira switch), held. For a
-- worker, worker Lira's pause counts too. The company's own Lira switch doesn't: no AI is used.
create function private.brief_company_state(p_organisation_id uuid, p_worker boolean)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when o.brief_mode = 'off' or (p_worker and o.brief_mode <> 'everyone') then 'off'
    when private.feature_killed(o.id, 'lira')
      or (p_worker and private.feature_killed(o.id, 'worker_lira')) then 'paused'
    when private.company_hold(o.id) is not null then 'held'
    else 'on'
  end
  from public.organisations o
  where o.id = p_organisation_id
$$;

revoke all on function private.brief_company_state(uuid, boolean) from public, anon, authenticated;

-- Everyone who has a brief in this company now, or those of p_user_ids who do: manager logins, and
-- worker-app logins whose employment has started and is active. worker_id is the person's own
-- employee record: a manager login's only through an accepted clock-in link.
create function private.brief_people(p_organisation_id uuid, p_user_ids uuid[] default null)
returns table (user_id uuid, is_manager boolean, worker_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select m.user_id, m.role <> 'worker',
    case when private.membership_may_clock(m.id, m.role = 'worker') then m.worker_id end
  from public.memberships m
  left join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  where m.organisation_id = p_organisation_id
    and (p_user_ids is null or m.user_id = any (p_user_ids))
    and case when m.role = 'worker'
      then (select private.brief_company_state(p_organisation_id, true)) = 'on'
        and w.status = 'active'
        and w.start_date <= (select private.org_today(p_organisation_id))
        and (w.end_date is null or w.end_date >= (select private.org_today(p_organisation_id)))
      else (select private.brief_company_state(p_organisation_id, false)) = 'on'
        and m.packs && private.manager_packs() end
$$;

revoke all on function private.brief_people(uuid, uuid[]) from public, anon, authenticated;

-- The days these people have a published shift, by the day it starts: a shift that ends this
-- morning is yesterday's. The rule of private.my_published_shifts.
create function private.brief_shift_days(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_to date
)
returns table (worker_id uuid, day date)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct a.worker_id, a.shift_date
  from public.shift_assignments a
  join public.shifts s on s.organisation_id = a.organisation_id and s.id = a.shift_id
  cross join lateral (
    select rp.snapshot
    from public.roster_publications rp
    where rp.organisation_id = a.organisation_id and rp.site_id = a.site_id
      and rp.week_start = a.shift_date - (extract(isodow from a.shift_date)::integer - 1)
    order by rp.version desc
    limit 1
  ) latest
  where a.organisation_id = p_organisation_id and a.worker_id = any (p_worker_ids)
    and a.shift_date between p_from and p_to
    and a.status = 'assigned' and s.status = 'open'
    and private.org_shifts_enabled(p_organisation_id)
    and exists (
      select 1 from jsonb_array_elements(latest.snapshot) x where x ->> 'a' = a.id::text
    )
$$;

revoke all on function private.brief_shift_days(uuid, uuid[], date, date)
  from public, anon, authenticated;

-- The working days between two dates. A null worker is a manager login with no employee record.
--   * never a day of approved leave (private.timesheet_on_leave, whatever the rota says);
--   * a day with a published shift;
--   * someone who clocks in (12.9) and has shifts published within 14 days of it either side works by
--     the rota, so a day without one is a day off;
--   * anyone else: their usual days, or the company's week, not a public holiday.
create function private.brief_working_days(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_to date
)
returns table (worker_id uuid, day date)
language sql
stable
security definer
set search_path = ''
as $$
  with days as (
    select g::date as day from generate_series(p_from::timestamp, p_to::timestamp, '1 day') g
  ),
  people as (
    select distinct p.id as worker_id, coalesce(w.usual_work_days, o.default_work_days) as week
    from unnest(p_worker_ids) as p(id)
    cross join public.organisations o
    left join public.workers w on w.organisation_id = o.id and w.id = p.id
    where o.id = p_organisation_id and (p.id is null or w.id is not null)
  ),
  shifts as materialized (
    select s.* from private.brief_shift_days(
      p_organisation_id, p_worker_ids, p_from - 14, p_to + 14
    ) s
  ),
  off as materialized (
    select a.worker_id, a.day
    from private.attendance_answers(
      p_organisation_id, array(select x from unnest(p_worker_ids) x where x is not null),
      array(select d.day from days d)
    ) a
    where a.off and private.attendance_in_use(p_organisation_id)
  )
  select p.worker_id, d.day
  from people p
  cross join days d
  where (p.worker_id is null
      or not private.timesheet_on_leave(p_organisation_id, p.worker_id, d.day))
    and case
      when exists (select 1 from shifts s where s.worker_id = p.worker_id and s.day = d.day) then true
      when exists (
        select 1 from shifts s
        where s.worker_id = p.worker_id and s.day between d.day - 14 and d.day + 14
      ) and not exists (
        select 1 from off f where f.worker_id = p.worker_id and f.day = d.day
      ) then false
      else extract(isodow from d.day)::integer = any (p.week)
        and not exists (
          select 1 from public.public_holidays h
          where h.organisation_id = p_organisation_id and h.holiday_date = d.day
            and h.removed_at is null
        )
    end
$$;

revoke all on function private.brief_working_days(uuid, uuid[], date, date)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. What the app asks and changes
-- ---------------------------------------------------------------------------------------------

-- One person's brief at a moment. `since` is when their last one was ready (their working day before
-- this one), for "decided since your last brief"; `next_on` their next working day in 14.
create function private.brief_state_at(p_organisation_id uuid, p_user_id uuid, p_at timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org record;
  v_person record;
  v_own record;
  v_worker boolean;
  v_today date;
  v_days date[];
  v_working boolean;
  v_past boolean;
  v_before date;
  v_ready boolean;
begin
  select o.timezone, o.brief_time into v_org
  from public.organisations o where o.id = p_organisation_id;
  select m.role = 'worker' into v_worker
  from public.memberships m
  where m.organisation_id = p_organisation_id and m.user_id = p_user_id;
  if v_org is null or v_worker is null then
    return jsonb_build_object('state', 'off');
  end if;
  select p.* into v_person from private.brief_people(p_organisation_id, array[p_user_id]) p;
  if not found then
    return jsonb_build_object('state', case private.brief_company_state(p_organisation_id, v_worker)
      when 'paused' then 'paused' when 'held' then 'held' else 'off' end);
  end if;
  select b.stopped, b.seen_on into v_own from private.morning_brief_people b
  where b.organisation_id = p_organisation_id and b.user_id = p_user_id;

  v_today := (p_at at time zone v_org.timezone)::date;
  v_past := (p_at at time zone v_org.timezone)::time >= v_org.brief_time;
  v_days := array(
    select d.day from private.brief_working_days(
      p_organisation_id, array[v_person.worker_id], v_today - 14, v_today + 14
    ) d
  );
  v_working := v_today = any (v_days);
  v_ready := v_working and v_past;
  select coalesce(max(d), v_today - 1) into v_before from unnest(v_days) d where d < v_today;
  return jsonb_build_object(
    'state', 'on',
    'manager', v_person.is_manager,
    'today', v_today,
    'time', to_char(v_org.brief_time, 'HH24:MI'),
    'time_zone', v_org.timezone,
    'working', v_working,
    'ready', v_ready,
    'morning', (p_at at time zone v_org.timezone)::time < '12:00',
    'stopped', coalesce(v_own.stopped, false),
    'seen', coalesce(v_own.seen_on >= v_today, false),
    'since', (v_before + v_org.brief_time) at time zone v_org.timezone,
    'next_on', (select min(d) from unnest(v_days) d where d > v_today or (d = v_today and not v_past)),
    'next_day', (select min(d) from unnest(v_days) d where d > v_today)
  );
end;
$$;

revoke all on function private.brief_state_at(uuid, uuid, timestamptz)
  from public, anon, authenticated;

-- The caller's own. Never raises: someone with no brief reads as off.
create function private.morning_brief_state(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    return jsonb_build_object('state', 'off');
  end if;
  return private.brief_state_at(p_organisation_id, v_uid, now());
end;
$$;

create function private.assert_brief_on_screen()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'The morning brief is switched on screen, not by asking Lira.'
      using errcode = 'MLMB0';
  end if;
end;
$$;

revoke all on function private.assert_brief_on_screen() from public, anon, authenticated;

create function private.set_company_brief(p_organisation_id uuid, p_mode text, p_time text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_old record;
  v_time time;
begin
  perform private.assert_brief_on_screen();
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner can switch the morning brief.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_mode is null or p_mode not in ('off', 'managers', 'everyone') then
    raise exception 'Choose off, managers only or everyone.' using errcode = '22023';
  end if;
  if p_time is null or p_time !~ '^(0[5-9]|10):(00|30)$' and p_time <> '11:00' then
    raise exception 'Choose a time between 05:00 and 11:00.' using errcode = '22023';
  end if;
  v_time := p_time::time;
  if p_mode <> 'off' then
    perform private.feature_kill_refuse(p_organisation_id, 'lira');
  end if;
  select o.brief_mode, o.brief_time into v_old
  from public.organisations o where o.id = p_organisation_id for update;
  if v_old.brief_mode = p_mode and v_old.brief_time = v_time then
    return jsonb_build_object('mode', p_mode, 'time', p_time, 'changed', false);
  end if;
  update public.organisations o set brief_mode = p_mode, brief_time = v_time
  where o.id = p_organisation_id;
  perform private.log_audit_impl(
    p_organisation_id, 'company.brief_changed', 'organisations', p_organisation_id,
    jsonb_build_object('brief_mode', v_old.brief_mode, 'brief_time', to_char(v_old.brief_time, 'HH24:MI')),
    jsonb_build_object('brief_mode', p_mode, 'brief_time', p_time), null);
  return jsonb_build_object('mode', p_mode, 'time', p_time, 'changed', true);
end;
$$;

-- A person stops or starts their own. Only while they would have one.
create function private.set_my_morning_brief(p_organisation_id uuid, p_on boolean)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_was boolean;
begin
  perform private.assert_brief_on_screen();
  if v_uid is null or not exists (
    select 1 from private.brief_people(p_organisation_id, array[v_uid])
  ) then
    raise exception 'The morning brief is off for you.' using errcode = 'MLMB1';
  end if;
  if p_on is null then
    raise exception 'Choose on or off.' using errcode = '22023';
  end if;
  insert into private.morning_brief_people (organisation_id, user_id)
  values (p_organisation_id, v_uid) on conflict do nothing;
  select b.stopped into v_was from private.morning_brief_people b
  where b.organisation_id = p_organisation_id and b.user_id = v_uid for update;
  if v_was = p_on then
    update private.morning_brief_people b set stopped = not p_on
    where b.organisation_id = p_organisation_id and b.user_id = v_uid;
    -- Written here: private.log_audit_impl takes managers only, and a worker stops theirs too.
    insert into public.audit_log (organisation_id, actor_id, action, entity, after)
    values (p_organisation_id, v_uid,
      case when p_on then 'morning_brief.started' else 'morning_brief.stopped' end,
      'morning_brief_people', jsonb_build_object('on', p_on));
  end if;
  return p_on;
end;
$$;

-- Today's brief was opened or dismissed. Another day's says nothing. Not in the audit log: like a
-- read mark in a chat, an entry would tell an owner who looked and when.
create function private.mark_morning_brief_seen(p_organisation_id uuid, p_on date)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_state jsonb;
begin
  perform private.assert_brief_on_screen();
  v_state := private.morning_brief_state(p_organisation_id);
  if v_state ->> 'state' <> 'on' or not (v_state ->> 'ready')::boolean
    or p_on is distinct from (v_state ->> 'today')::date then
    return false;
  end if;
  insert into private.morning_brief_people as b (organisation_id, user_id, seen_on)
  values (p_organisation_id, v_uid, p_on)
  on conflict (organisation_id, user_id) do update set seen_on = excluded.seen_on
  where b.seen_on is null or b.seen_on < excluded.seen_on;
  return true;
end;
$$;

-- A worker's next pay day when it is at most 3 days off, or null: the date on that cycle's own
-- regular run, else the company's pay day. Null for someone paid outside Metalira in that cycle
-- (12.4), with no pay rate, or not employed in it. No amount, and nothing about the run.
create function private.my_brief_pay_day(p_organisation_id uuid)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select p.worker_id, private.org_today(p_organisation_id) as today
    from private.brief_people(p_organisation_id, array[private.session_uid()]) p
    where p.worker_id is not null
  ),
  this as (
    select me.*, c.period_start as s, c.period_end as e
    from me cross join lateral private.payroll_period_for(p_organisation_id, me.today) c
  ),
  cycles as (
    select t.worker_id, t.today, p.*
    from this t
    cross join lateral (values (t.s - 1), (t.s), (t.e + 1)) as d(day)
    cross join lateral private.payroll_period_for(p_organisation_id, d.day) p
  )
  select min(x.pay_on)
  from (
    select c.today, coalesce((
      select r.pay_date from public.payroll_runs r
      where r.organisation_id = p_organisation_id and r.kind = 'regular'
        and r.period_start = c.period_start and r.discarded_at is null and r.status <> 'reversed'
      limit 1
    ), c.pay_date) as pay_on
    from cycles c
    join public.workers w on w.organisation_id = p_organisation_id and w.id = c.worker_id
    join public.organisations o on o.id = p_organisation_id and o.payroll_enabled
    where w.start_date <= c.period_end
      and not private.pay_excluded(p_organisation_id, c.worker_id, c.period_start)
      and exists (
        select 1 from public.pay_rates pr
        where pr.organisation_id = p_organisation_id and pr.worker_id = c.worker_id
          and pr.effective_from <= c.period_end
          and (pr.effective_to is null or pr.effective_to >= c.period_start)
      )
  ) x
  where x.pay_on between x.today and x.today + 3
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Whose leave a role with Leave hidden reads
-- ---------------------------------------------------------------------------------------------

-- From 20261201300000_line_manager_any_role.sql, its latest, with the lines marked ML.1 only.
create or replace function private.leave_request_list(
  p_organisation_id uuid,
  p_statuses text[] default null,
  p_from date default null,
  p_to date default null,
  p_request_id uuid default null
)
returns table (
  id uuid,
  worker_id uuid,
  worker_name text,
  staff_id text,
  department_name text,
  leave_type_id uuid,
  leave_type_name text,
  counting text,
  needs_certificate boolean,
  start_date date,
  end_date date,
  leave_year integer,
  days integer,
  reason text,
  status text,
  certificate_seen boolean,
  pay_percent integer,
  pay_below_service boolean,
  created_at timestamptz,
  decided_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  line_manager_name text,
  has_line_manager boolean,
  lm_decision text,
  lm_note text,
  lm_decided_at timestamptz,
  lm_actor_name text,
  hr_decision text,
  hr_note text,
  hr_decided_at timestamptz,
  hr_actor_name text,
  can_decide_step1 boolean,
  can_decide_step2 boolean,
  can_cancel boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_full boolean;
  v_ops boolean;
  v_lm boolean;
  v_wide boolean; -- ML.1
begin
  if private.session_uid() is null or p_organisation_id is null then
    raise exception 'Sign in to see leave requests.' using errcode = '42501';
  end if;
  v_full := private.has_role(p_organisation_id, array['owner', 'admin', 'hr']);
  v_ops := private.has_role(p_organisation_id, array['ops_manager']);
  v_lm := private.is_line_manager_in(p_organisation_id);
  if not (v_full or v_ops or v_lm) then
    raise exception 'Your role can''t see leave requests.' using errcode = '42501';
  end if;
  -- ML.1: My team, Home and the brief ask here too, so a role whose Leave is hidden reads what a line
  -- manager does.
  v_wide := (v_full or v_ops)
    and not private.member_area_hidden(p_organisation_id, private.session_uid(), 'leave');

  return query
  with base as (
    select r.*, private.leave_can_decide_step1(r.organisation_id, r.worker_id) as step1_ok,
      r.worker_id in (select private.my_reportee_ids()) as mine
    from public.leave_requests r
    where r.organisation_id = p_organisation_id
      and (p_statuses is null or r.status = any (p_statuses))
      and (p_from is null or r.end_date >= p_from)
      and (p_to is null or r.start_date <= p_to)
      and (p_request_id is null or r.id = p_request_id)
      and (
        v_wide -- ML.1
        or r.worker_id in (select private.my_reportee_ids())
      )
  )
  select
    b.id,
    b.worker_id,
    btrim(w.first_name || ' ' || w.last_name),
    w.staff_id,
    d.name,
    b.leave_type_id,
    t.name,
    t.counting,
    t.needs_certificate,
    b.start_date,
    b.end_date,
    b.leave_year,
    b.days,
    case when v_full or b.mine or b.step1_ok then b.reason end,
    b.status,
    b.certificate_seen,
    case when v_full then coalesce(
      pay.pay_percent,
      case when t.paid then coalesce(ver.pay_percent, 0) else 0 end
    ) end,
    case when v_full then coalesce(
      pay.pay_below_service,
      coalesce(
        ver.pay_min_service_months is not null
          and private.leave_service_months(w.start_date, b.start_date) < ver.pay_min_service_months,
        false
      )
    ) end,
    b.created_at,
    b.decided_at,
    b.cancelled_at,
    case when v_full or b.mine or b.step1_ok then b.cancel_reason end,
    coalesce(
      nullif(btrim(lmw.first_name || ' ' || lmw.last_name), ''),
      nullif(btrim(lmp.full_name), '')
    ),
    private.leave_has_line_manager(b.organisation_id, b.worker_id),
    lmd.decision,
    case when v_full or b.mine or b.step1_ok then lmd.note end,
    lmd.created_at,
    nullif(btrim(lmdp.full_name), ''),
    hrd.decision,
    case when v_full or b.mine or b.step1_ok then hrd.note end,
    hrd.created_at,
    nullif(btrim(hrdp.full_name), ''),
    b.status = 'pending_line_manager' and b.step1_ok,
    b.status = 'pending_hr' and private.leave_can_decide_step2(b.organisation_id, b.worker_id),
    b.status in ('pending_line_manager', 'pending_hr', 'approved') and v_full
      and b.worker_id not in (select private.my_worker_ids())
  from base b
  join public.workers w on w.organisation_id = b.organisation_id and w.id = b.worker_id
  join public.leave_types t on t.organisation_id = b.organisation_id and t.id = b.leave_type_id
  left join public.departments d on d.organisation_id = w.organisation_id and d.id = w.department_id
  left join public.workers lmw
    on lmw.organisation_id = w.organisation_id and lmw.id = w.line_manager_worker_id
  left join public.memberships lmm
    on lmm.organisation_id = w.organisation_id and lmm.id = w.line_manager_membership_id
  left join public.profiles lmp on lmp.user_id = lmm.user_id
  left join public.leave_decisions lmd on lmd.request_id = b.id and lmd.step = 'line_manager'
  left join public.profiles lmdp on lmdp.user_id = lmd.actor
  left join public.leave_decisions hrd on hrd.request_id = b.id and hrd.step = 'hr'
  left join public.profiles hrdp on hrdp.user_id = hrd.actor
  left join public.leave_request_pay pay on v_full and pay.request_id = b.id
  left join lateral (
    select e.pay_percent, e.pay_min_service_months
    from public.leave_entitlements e
    where v_full and e.leave_type_id = b.leave_type_id and e.effective_from <= b.start_date
      and (e.effective_to is null or e.effective_to >= b.start_date)
    limit 1
  ) ver on true
  order by b.start_date, w.last_name, w.first_name, b.id
  limit 500;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Whose brief became ready (for phone alerts, slice 14.5)
-- ---------------------------------------------------------------------------------------------

-- One row for each person whose brief became ready after p_from and up to p_to, and who hasn't
-- stopped it, opened it or dismissed it. Ask with the end of the last ask as p_from and nobody is
-- missed or told twice. For the server's own jobs only (secret key). It holds no facts and no names:
-- an alert says that the brief is ready, never what is in it. A person's own quiet hours and alert
-- choice are the alert's to check.
create function private.morning_briefs_ready(p_from timestamptz, p_to timestamptz)
returns table (
  organisation_id uuid, user_id uuid, is_manager boolean, brief_on date, ready_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > interval '1 day' then
    raise exception 'Ask for a day or less at a time.' using errcode = '22023';
  end if;
  return query
  with due as materialized (
    select o.id as org, d::date as day, (d::date + o.brief_time) at time zone o.timezone as at
    from public.organisations o
    cross join lateral generate_series(
      (p_from at time zone o.timezone)::date::timestamp,
      (p_to at time zone o.timezone)::date::timestamp, '1 day'
    ) d
    where o.brief_mode <> 'off'
      and (d::date + o.brief_time) at time zone o.timezone > p_from
      and (d::date + o.brief_time) at time zone o.timezone <= p_to
  ),
  people as materialized (
    select t.org, t.day, t.at, p.*
    from due t cross join lateral private.brief_people(t.org) p
  ),
  -- Everyone's working day at once for each company.
  working as materialized (
    select c.org, c.day, w.worker_id
    from (select x.org, x.day, array_agg(distinct x.worker_id) as ids from people x group by 1, 2) c
    cross join lateral private.brief_working_days(c.org, c.ids, c.day, c.day) w
  )
  select x.org, x.user_id, x.is_manager, x.day, x.at
  from people x
  join working w on w.org = x.org and w.day = x.day and w.worker_id is not distinct from x.worker_id
  left join private.morning_brief_people b on b.organisation_id = x.org and b.user_id = x.user_id
  where not coalesce(b.stopped, false) and (b.seen_on is null or b.seen_on < x.day)
  order by x.at, x.org, x.user_id;
end;
$$;

revoke all on function private.morning_briefs_ready(timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function private.morning_briefs_ready(timestamptz, timestamptz) to service_role;

create function public.morning_briefs_ready(p_from timestamptz, p_to timestamptz)
returns table (
  organisation_id uuid, user_id uuid, is_manager boolean, brief_on date, ready_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.morning_briefs_ready(p_from, p_to)
$$;

revoke all on function public.morning_briefs_ready(timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.morning_briefs_ready(timestamptz, timestamptz) to service_role;

comment on function public.morning_briefs_ready(timestamptz, timestamptz) is
  'Slice ML.1, for slice 14.5''s phone alerts: whose morning brief became ready after p_from and up to p_to and isn''t stopped or seen. Secret key only. No facts.';

-- ---------------------------------------------------------------------------------------------
-- 7. The callers' wrappers
-- ---------------------------------------------------------------------------------------------

create function public.morning_brief_state(p_organisation_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.morning_brief_state(p_organisation_id) $$;

create function public.set_company_brief(p_organisation_id uuid, p_mode text, p_time text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.set_company_brief(p_organisation_id, p_mode, p_time) $$;

create function public.set_my_morning_brief(p_organisation_id uuid, p_on boolean)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.set_my_morning_brief(p_organisation_id, p_on) $$;

create function public.mark_morning_brief_seen(p_organisation_id uuid, p_on date)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.mark_morning_brief_seen(p_organisation_id, p_on) $$;

create function public.my_brief_pay_day(p_organisation_id uuid)
returns date language sql stable security invoker set search_path = ''
as $$ select private.my_brief_pay_day(p_organisation_id) $$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'morning_brief_state(uuid)', 'set_company_brief(uuid, text, text)',
    'set_my_morning_brief(uuid, boolean)', 'mark_morning_brief_seen(uuid, date)',
    'my_brief_pay_day(uuid)'
  ] loop
    execute format('revoke all on function private.%s from public, anon, service_role', v_fn);
    execute format('revoke all on function public.%s from public, anon, service_role', v_fn);
    execute format('grant execute on function private.%s to authenticated', v_fn);
    execute format('grant execute on function public.%s to authenticated', v_fn);
  end loop;
end;
$$;
