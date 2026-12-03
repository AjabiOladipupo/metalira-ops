-- Slice L2.21 (S.1): Lira for supervisors in the worker app (docs/LIRA.md "What L2.21 built").
--
-- Owner decisions (3 Dec 2026, all approved as suggested): a worker-supervisor (a `worker` login
-- whose worker record is the line manager of a crew, as private.my_supervised_crew_ids has it)
-- may ask Lira about their crew on the phone, behind the server-only deploy flag
-- LIRA_SUPERVISORS=1 and the company's own Lira switch. A line_manager login stays on the manager
-- app's Lira. Caps: 10 questions an hour and 30 a day per supervisor, inside the company's 300 a
-- day. Clock-in from a card counts only "inside" the geofence, with a fix of 100 m or better, and
-- a site with no geofence is refused (use Crew clock-in).
--
-- 1. `lira_usage.audience` and `private.lira_cards.audience`: 'manager' (the default, every row
--    so far) or 'supervisor'. Usage rows and cards of one audience never serve the other.
-- 2. private.lira_is_supervisor(org, user): the same rule as private.my_supervised_crew_ids()
--    (migration 20261121210000), for a named user: a worker login in the company, its worker
--    record employed (active, no end date passed), and the line manager of at least one other
--    worker. Called only from the definers below.
-- 3. public.lira_begin_supervisor_question: as lira_begin_question for managers (a trusted
--    session, Lira on (MLLI1), the same advisory locks, user first, then company), for a
--    supervisor only, with the supervisor caps (MLLI2 10 an hour, MLLI3 30 a day), the
--    supervisors' own share of the company's day (at most 150 supervisor questions, MLLI4, so
--    the crew can never use up the office's Lira) and the company's 300 a day across both
--    audiences (MLLI4). lira_finish_question is unchanged: it
--    finishes the caller's own row whatever its audience.
-- 4. lira_supervisor_card_issue / lira_supervisor_card_take: as lira_card_issue / lira_card_take,
--    secret key only, for a supervisor's cards (audience 'supervisor'). lira_card_take is
--    replaced with the same signature and now takes only 'manager' cards; each take refuses a
--    card of the other audience with MLLC1, the answer for every mismatch. lira_card_finish and
--    the `lira` channel (private.lira_card_armed) are unchanged and serve both.
-- 5. public.crew_today(org): what the supervisor's Lira reads about the crew today. Worker logins
--    only, narrowed to private.my_supervised_crew_ids(): for each crew member the name, staff ID,
--    today's shift (site with its client, post, hours), off or on leave, the last punch and
--    whether they are late and not in; the supervisor's own shift now and their location
--    consent. Never pay, bank, tax, phone or location. Ids are for the server's card checks;
--    the app never gives them to the model.
--    public.crew_day_clients(org): the client of each crew timesheet day in the last 35 days, by
--    line id, so Lira names the client with the site (two pilot sites share a name), and
--    whether the day is in a posted pay period (bulk approve leaves those for My team). Worker
--    logins only, the same crew.
-- 6. public.record_crew_punch_on_site: a definer that only narrows private.record_crew_punch, for
--    Lira's crew clock-in card. In order: the company and a worker login whose crew holds every
--    worker (MLCR1); a point with an accuracy of 100 m or better (MLPU5); the supervisor's own
--    location consent (MLPU6); the site's geofence says 'inside' (no geofence MLCR5, near or
--    outside MLCR4 with the rounded distance); then record_crew_punch(..., 'in', ..., no photo),
--    whose own checks (on shift at the site MLCR2, each worker on a shift there MLCR3, limits,
--    idempotency) all still apply. Nothing is written when any step refuses.
--
-- No new tables, so no new policies or isolation entries.

-- ---------------------------------------------------------------------------
-- 1. Audience
-- ---------------------------------------------------------------------------

alter table public.lira_usage
  add column audience text not null default 'manager'
    constraint lira_usage_audience_value check (audience in ('manager', 'supervisor'));

comment on column public.lira_usage.audience is
  'Who asked: a manager in the manager app, or a crew supervisor in the worker app (slice L2.21).';

alter table private.lira_cards
  add column audience text not null default 'manager'
    constraint lira_cards_audience_value check (audience in ('manager', 'supervisor'));

-- ---------------------------------------------------------------------------
-- 2. Who is a supervisor
-- ---------------------------------------------------------------------------

create function private.lira_is_supervisor(p_organisation_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_organisation_id is not null
    and p_user_id is not null
    and exists (
      select 1
      from public.memberships m
      join public.workers sup
        on sup.organisation_id = m.organisation_id and sup.id = m.worker_id
      join public.workers w
        on w.organisation_id = m.organisation_id and w.line_manager_worker_id = m.worker_id
      where m.organisation_id = p_organisation_id
        and m.user_id = p_user_id
        and m.role = 'worker'
        and m.worker_id is not null
        and w.id <> m.worker_id
        and sup.status = 'active'
        and (sup.end_date is null or sup.end_date >= private.org_today(m.organisation_id))
    )
$$;

revoke all on function private.lira_is_supervisor(uuid, uuid) from public, anon, authenticated;
grant execute on function private.lira_is_supervisor(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Begin a supervisor's question (caps)
-- ---------------------------------------------------------------------------

create function private.lira_begin_supervisor_question(
  p_organisation_id uuid,
  p_model text,
  p_finish_hash text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_enabled boolean;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null
    or not private.lira_is_supervisor(p_organisation_id, v_uid) then
    raise exception 'Only a crew supervisor of this company can ask Lira here.' using errcode = '42501';
  end if;
  if p_model is null or p_model !~ '^[A-Za-z0-9._:/@+-]{1,120}$' then
    raise exception 'Check the model name.' using errcode = '22023';
  end if;
  if p_finish_hash is null or p_finish_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the finish token.' using errcode = '22023';
  end if;

  -- The same locks as a manager's question, user first, then company: parallel questions can't
  -- pass a cap together, and a supervisor's and a manager's question never deadlock.
  perform pg_advisory_xact_lock(hashtextextended('lira_user:' || v_uid::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('lira_usage:' || p_organisation_id::text, 0));

  select o.lira_enabled into v_enabled from public.organisations o where o.id = p_organisation_id;
  if not coalesce(v_enabled, false) then
    raise exception 'Lira is off for your company.' using errcode = 'MLLI1';
  end if;

  if (
    select count(*) from public.lira_usage u
    where u.user_id = v_uid and u.audience = 'supervisor'
      and u.created_at > now() - interval '1 hour'
  ) >= 10 then
    raise exception 'You''ve asked 10 questions in the last hour.' using errcode = 'MLLI2';
  end if;
  if (
    select count(*) from public.lira_usage u
    where u.user_id = v_uid and u.audience = 'supervisor'
      and u.created_at > now() - interval '1 day'
  ) >= 30 then
    raise exception 'You''ve asked 30 questions today.' using errcode = 'MLLI3';
  end if;
  -- The supervisors' share: at most 150 of the company's 300 a day (security review L4).
  if (
    select count(*) from public.lira_usage u
    where u.organisation_id = p_organisation_id and u.audience = 'supervisor'
      and u.created_at > now() - interval '1 day'
  ) >= 150 then
    raise exception 'Your company''s supervisors have asked 150 questions today.' using errcode = 'MLLI4';
  end if;
  -- The company's cap counts every audience.
  if (
    select count(*) from public.lira_usage u
    where u.organisation_id = p_organisation_id and u.created_at > now() - interval '1 day'
  ) >= 300 then
    raise exception 'Your company has asked 300 questions today.' using errcode = 'MLLI4';
  end if;

  insert into public.lira_usage (organisation_id, user_id, model, finish_hash, audience)
  values (p_organisation_id, v_uid, p_model, p_finish_hash, 'supervisor')
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.lira_begin_supervisor_question(uuid, text, text) from public, anon;
grant execute on function private.lira_begin_supervisor_question(uuid, text, text) to authenticated;

create function public.lira_begin_supervisor_question(
  p_organisation_id uuid,
  p_model text,
  p_finish_hash text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.lira_begin_supervisor_question(p_organisation_id, p_model, p_finish_hash)
$$;

revoke all on function public.lira_begin_supervisor_question(uuid, text, text) from public, anon;
grant execute on function public.lira_begin_supervisor_question(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. A supervisor's cards (secret key only), and manager cards stay manager cards
-- ---------------------------------------------------------------------------

create function private.lira_supervisor_card_issue(
  p_organisation_id uuid,
  p_user_id uuid,
  p_capability text,
  p_input jsonb,
  p_input_sha256 text,
  p_token_sha256 text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_enabled boolean;
  v_id uuid;
begin
  if p_organisation_id is null or p_user_id is null then
    raise exception 'Check the card.' using errcode = '22023';
  end if;
  if p_capability is null or p_capability !~ '^[a-z_]{1,40}(\.[a-z_]{1,40}){1,3}$' then
    raise exception 'Check the capability.' using errcode = '22023';
  end if;
  if p_input is null or jsonb_typeof(p_input) <> 'object' or octet_length(p_input::text) > 16000 then
    raise exception 'Check the card input.' using errcode = '22023';
  end if;
  if p_input_sha256 is null or p_input_sha256 !~ '^[0-9a-f]{64}$'
    or p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the card hashes.' using errcode = '22023';
  end if;
  if not private.lira_is_supervisor(p_organisation_id, p_user_id) then
    raise exception 'Only a crew supervisor of this company can use Lira here.' using errcode = '42501';
  end if;
  select o.lira_enabled into v_enabled from public.organisations o where o.id = p_organisation_id;
  if not coalesce(v_enabled, false) then
    raise exception 'Lira is off for your company.' using errcode = 'MLLC4';
  end if;

  delete from private.lira_cards c
  where c.organisation_id = p_organisation_id and c.created_at < now() - interval '1 day';

  insert into private.lira_cards (
    organisation_id, user_id, capability, input, input_sha256, token_sha256, expires_at, audience
  )
  values (
    p_organisation_id, p_user_id, p_capability, p_input, p_input_sha256, p_token_sha256,
    now() + interval '10 minutes', 'supervisor'
  )
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.lira_supervisor_card_issue(uuid, uuid, text, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function private.lira_supervisor_card_issue(uuid, uuid, text, jsonb, text, text)
  to service_role;

create function public.lira_supervisor_card_issue(
  p_organisation_id uuid,
  p_user_id uuid,
  p_capability text,
  p_input jsonb,
  p_input_sha256 text,
  p_token_sha256 text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.lira_supervisor_card_issue(
    p_organisation_id, p_user_id, p_capability, p_input, p_input_sha256, p_token_sha256
  )
$$;

revoke all on function public.lira_supervisor_card_issue(uuid, uuid, text, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function public.lira_supervisor_card_issue(uuid, uuid, text, jsonb, text, text)
  to service_role;

create function private.lira_supervisor_card_take(
  p_card_id uuid,
  p_organisation_id uuid,
  p_user_id uuid,
  p_token_sha256 text,
  p_arm_sha256 text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_card private.lira_cards%rowtype;
  v_enabled boolean;
begin
  if p_card_id is null or p_organisation_id is null or p_user_id is null
    or p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$'
    or p_arm_sha256 is null or p_arm_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the card.' using errcode = '22023';
  end if;

  select * into v_card from private.lira_cards c where c.id = p_card_id for update;
  -- One answer for every mismatch, a manager's card included.
  if not found
    or v_card.audience <> 'supervisor'
    or v_card.organisation_id <> p_organisation_id
    or v_card.user_id <> p_user_id
    or v_card.token_sha256 <> p_token_sha256 then
    raise exception 'That card wasn''t found.' using errcode = 'MLLC1';
  end if;
  if v_card.confirmed_at is not null then
    raise exception 'That card was already used.' using errcode = 'MLLC3';
  end if;
  if v_card.expires_at <= now() then
    raise exception 'That card has expired.' using errcode = 'MLLC2';
  end if;
  if not private.lira_is_supervisor(p_organisation_id, p_user_id) then
    raise exception 'Only a crew supervisor of this company can use Lira here.' using errcode = '42501';
  end if;
  select o.lira_enabled into v_enabled from public.organisations o where o.id = p_organisation_id;
  if not coalesce(v_enabled, false) then
    raise exception 'Lira is off for your company.' using errcode = 'MLLC4';
  end if;

  update private.lira_cards c
  set confirmed_at = now(),
      arm_sha256 = p_arm_sha256,
      armed_until = now() + interval '5 minutes'
  where c.id = p_card_id;

  return jsonb_build_object(
    'capability', v_card.capability,
    'input', v_card.input,
    'input_sha256', v_card.input_sha256
  );
end;
$$;

revoke all on function private.lira_supervisor_card_take(uuid, uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function private.lira_supervisor_card_take(uuid, uuid, uuid, text, text)
  to service_role;

create function public.lira_supervisor_card_take(
  p_card_id uuid,
  p_organisation_id uuid,
  p_user_id uuid,
  p_token_sha256 text,
  p_arm_sha256 text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.lira_supervisor_card_take(
    p_card_id, p_organisation_id, p_user_id, p_token_sha256, p_arm_sha256
  )
$$;

revoke all on function public.lira_supervisor_card_take(uuid, uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.lira_supervisor_card_take(uuid, uuid, uuid, text, text)
  to service_role;

-- As in 20261202120000_lira_cards.sql, plus the audience: a manager's take never takes a
-- supervisor's card (MLLC1, the answer for every mismatch).
create or replace function private.lira_card_take(
  p_card_id uuid,
  p_organisation_id uuid,
  p_user_id uuid,
  p_token_sha256 text,
  p_arm_sha256 text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_card private.lira_cards%rowtype;
  v_enabled boolean;
begin
  if p_card_id is null or p_organisation_id is null or p_user_id is null
    or p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$'
    or p_arm_sha256 is null or p_arm_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the card.' using errcode = '22023';
  end if;

  select * into v_card from private.lira_cards c where c.id = p_card_id for update;
  -- One answer for every mismatch, so a probe learns nothing about other people's cards.
  if not found
    or v_card.audience <> 'manager'
    or v_card.organisation_id <> p_organisation_id
    or v_card.user_id <> p_user_id
    or v_card.token_sha256 <> p_token_sha256 then
    raise exception 'That card wasn''t found.' using errcode = 'MLLC1';
  end if;
  if v_card.confirmed_at is not null then
    raise exception 'That card was already used.' using errcode = 'MLLC3';
  end if;
  if v_card.expires_at <= now() then
    raise exception 'That card has expired.' using errcode = 'MLLC2';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_user_id
      and m.role::text = any (array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager'])
  ) then
    raise exception 'Only a manager of this company can use Lira.' using errcode = '42501';
  end if;
  select o.lira_enabled into v_enabled from public.organisations o where o.id = p_organisation_id;
  if not coalesce(v_enabled, false) then
    raise exception 'Lira is off for your company.' using errcode = 'MLLC4';
  end if;

  update private.lira_cards c
  set confirmed_at = now(),
      arm_sha256 = p_arm_sha256,
      armed_until = now() + interval '5 minutes'
  where c.id = p_card_id;

  return jsonb_build_object(
    'capability', v_card.capability,
    'input', v_card.input,
    'input_sha256', v_card.input_sha256
  );
end;
$$;

revoke all on function private.lira_card_take(uuid, uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function private.lira_card_take(uuid, uuid, uuid, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 5. The crew today
-- ---------------------------------------------------------------------------

create function private.crew_today(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_sup uuid;
  v_today date;
  v_shifts boolean;
  v_grace integer;
  v_crew uuid[];
begin
  select m.worker_id into v_sup
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = v_uid
    and m.role = 'worker'
    and m.worker_id is not null;
  if v_uid is null or v_sup is null
    or not private.lira_is_supervisor(p_organisation_id, v_uid) then
    raise exception 'Only a crew supervisor can read the crew.' using errcode = 'MLCR1';
  end if;

  v_today := private.org_today(p_organisation_id);
  v_shifts := private.org_shifts_enabled(p_organisation_id);
  select o.late_grace_minutes into v_grace from public.organisations o where o.id = p_organisation_id;

  select coalesce(array_agg(w.id), '{}') into v_crew
  from public.workers w
  where w.organisation_id = p_organisation_id
    and w.status <> 'ended'
    and w.id in (select private.my_supervised_crew_ids());

  return (
    with asg as (
      select distinct on (a.worker_id)
        a.id, a.worker_id, a.site_id, a.starts_at, a.ends_at,
        p.name as post_name, s.name as site_name, c.name as client_name,
        s.geofence is not null as has_geofence
      from public.shift_assignments a
      join public.shifts sh on sh.organisation_id = a.organisation_id and sh.id = a.shift_id
      join public.posts p on p.organisation_id = sh.organisation_id and p.id = sh.post_id
      join public.sites s on s.organisation_id = a.organisation_id and s.id = a.site_id
      join public.clients c on c.organisation_id = s.organisation_id and c.id = s.client_id
      where v_shifts
        and a.organisation_id = p_organisation_id
        and a.status = 'assigned'
        and (a.worker_id = any (v_crew) or a.worker_id = v_sup)
        and (
          a.shift_date = v_today
          or (now() >= a.starts_at - interval '2 hours' and now() <= a.ends_at + interval '4 hours')
        )
      order by a.worker_id,
        (now() >= a.starts_at - interval '2 hours' and now() <= a.ends_at + interval '4 hours') desc,
        abs(extract(epoch from (now() - a.starts_at))), a.starts_at, a.id
    ),
    last_punch as (
      select distinct on (p.worker_id) p.worker_id, p.id, p.kind, p.recorded_at, p.source
      from public.punches p
      where v_shifts
        and p.organisation_id = p_organisation_id
        and p.worker_id = any (v_crew)
        and p.recorded_at > now() - interval '20 hours'
        and p.kind in ('in', 'out')
      order by p.worker_id, p.recorded_at desc, p.created_at desc
    ),
    on_leave as (
      select distinct on (r.worker_id) r.worker_id, t.name as leave_type
      from public.leave_requests r
      join public.leave_types t on t.organisation_id = r.organisation_id and t.id = r.leave_type_id
      where r.organisation_id = p_organisation_id
        and r.worker_id = any (v_crew)
        and r.status = 'approved'
        and v_today between r.start_date and r.end_date
      order by r.worker_id, r.start_date
    ),
    own as (
      select a.* from asg a
      where a.worker_id = v_sup
        and now() >= a.starts_at - interval '2 hours'
        and now() <= a.ends_at + interval '4 hours'
    )
    select jsonb_build_object(
      'today', v_today,
      'shifts_enabled', v_shifts,
      'location_consent', private.worker_has_consent(p_organisation_id, v_sup, 'location'),
      'crew_size', cardinality(v_crew),
      'my_shift', (
        select jsonb_build_object(
          'site_id', o.site_id, 'site_name', o.site_name, 'client_name', o.client_name,
          'post_name', o.post_name, 'starts_at', o.starts_at, 'ends_at', o.ends_at,
          'has_geofence', o.has_geofence
        )
        from own o
      ),
      'crew', coalesce((
        select jsonb_agg(jsonb_build_object(
          'worker_id', w.id,
          'first_name', w.first_name,
          'last_name', w.last_name,
          'staff_id', w.staff_id,
          'on_leave', l.worker_id is not null,
          'leave_type', l.leave_type,
          'shift', case when a.id is null then null else jsonb_build_object(
            'assignment_id', a.id, 'site_id', a.site_id, 'site_name', a.site_name,
            'client_name', a.client_name, 'post_name', a.post_name,
            'starts_at', a.starts_at, 'ends_at', a.ends_at,
            'now', now() >= a.starts_at - interval '2 hours' and now() <= a.ends_at + interval '4 hours'
          ) end,
          'last_punch', case when lp.id is null then null else jsonb_build_object(
            'id', lp.id, 'kind', lp.kind, 'at', lp.recorded_at,
            'by_supervisor', lp.source = 'supervisor'
          ) end,
          'late_not_in', a.id is not null
            and now() > a.starts_at + make_interval(mins => coalesce(v_grace, 0))
            and now() < a.ends_at
            and not (lp.kind is not distinct from 'in' and lp.recorded_at >= a.starts_at - interval '2 hours')
        ) order by w.first_name, w.last_name, w.id)
        from public.workers w
        left join asg a on a.worker_id = w.id
        left join last_punch lp on lp.worker_id = w.id
        left join on_leave l on l.worker_id = w.id
        where w.organisation_id = p_organisation_id and w.id = any (v_crew)
      ), '[]'::jsonb)
    )
  );
end;
$$;

revoke all on function private.crew_today(uuid) from public, anon;
grant execute on function private.crew_today(uuid) to authenticated;

create function public.crew_today(p_organisation_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.crew_today(p_organisation_id)
$$;

revoke all on function public.crew_today(uuid) from public, anon;
grant execute on function public.crew_today(uuid) to authenticated;

-- The client of each of the crew's timesheet days in the last 35 days (crew_timesheet_days's
-- window), by line id, and whether the day is in a posted pay period (an approved or released
-- run: private.timesheet_period_posted), which Lira's bulk approve leaves for My team (money
-- review M2). Every crew day has a row; the client is null for a day with no site. Worker
-- logins only, their supervised crew only, never their own days.
create function private.crew_day_clients(p_organisation_id uuid)
returns table (line_id uuid, client_name text, posted boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = private.session_uid()
      and m.role = 'worker'
      and m.worker_id is not null
  ) or not private.lira_is_supervisor(p_organisation_id, private.session_uid()) then
    raise exception 'Only a crew supervisor can read the crew.' using errcode = 'MLCR1';
  end if;
  return query
    with lines as (
      select l.id, l.site_id, l.work_date
      from public.timesheet_lines l
      where l.organisation_id = p_organisation_id
        and l.work_date >= private.org_today(p_organisation_id) - 35
        and l.worker_id in (select private.my_supervised_crew_ids())
      limit 2000
    ), dates as (
      select d.work_date, private.timesheet_period_posted(p_organisation_id, d.work_date) as posted
      from (select distinct work_date from lines) d
    )
    select l.id, c.name, coalesce(d.posted, false)
    from lines l
    join dates d on d.work_date = l.work_date
    left join public.sites s on s.organisation_id = p_organisation_id and s.id = l.site_id
    left join public.clients c on c.organisation_id = s.organisation_id and c.id = s.client_id;
end;
$$;

revoke all on function private.crew_day_clients(uuid) from public, anon;
grant execute on function private.crew_day_clients(uuid) to authenticated;

create function public.crew_day_clients(p_organisation_id uuid)
returns table (line_id uuid, client_name text, posted boolean)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.crew_day_clients(p_organisation_id)
$$;

revoke all on function public.crew_day_clients(uuid) from public, anon;
grant execute on function public.crew_day_clients(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Clock in a crew from Lira's card: inside the geofence only
-- ---------------------------------------------------------------------------

create function private.record_crew_punch_on_site(
  p_organisation_id uuid,
  p_client_batch_id uuid,
  p_site_id uuid,
  p_device_time timestamptz,
  p_worker_ids uuid[],
  p_client_event_ids uuid[],
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_m double precision
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_sup uuid;
  v_n integer := coalesce(cardinality(p_worker_ids), 0);
  v_point extensions.geography;
  v_result text;
  v_distance integer;
begin
  -- 1. The company and a worker login whose own crew holds every worker.
  select m.worker_id into v_sup
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = v_uid
    and m.role = 'worker'
    and m.worker_id is not null;
  if v_uid is null or v_sup is null then
    raise exception 'Only a crew supervisor can clock in a crew.' using errcode = 'MLCR1';
  end if;
  if v_n < 1 or v_n > 30
    or array_position(p_worker_ids, null) is not null
    or v_sup = any (p_worker_ids)
    or (
      select count(distinct w.id) from public.workers w
      where w.organisation_id = p_organisation_id
        and w.id = any (p_worker_ids)
        and w.id in (select private.my_supervised_crew_ids())
    ) <> v_n then
    raise exception 'You can only clock in people in your crew.' using errcode = 'MLCR1';
  end if;

  -- 2. A point, with an accuracy of 100 m or better.
  if p_latitude is null or p_longitude is null or p_accuracy_m is null
    or p_latitude = 'NaN'::double precision or p_longitude = 'NaN'::double precision
    or p_accuracy_m = 'NaN'::double precision
    or p_latitude not between -90 and 90 or p_longitude not between -180 and 180
    or p_accuracy_m < 0 or p_accuracy_m > 100 then
    raise exception 'Your location wasn''t accurate enough. Move into the open and try again.'
      using errcode = 'MLPU5';
  end if;

  -- 3. The supervisor's own location consent (rule 9).
  if not private.worker_has_consent(p_organisation_id, v_sup, 'location') then
    raise exception 'Agree to share your location first.' using errcode = 'MLPU6';
  end if;

  -- 4. Inside the site's geofence, nothing less.
  if not exists (
    select 1 from public.sites s where s.organisation_id = p_organisation_id and s.id = p_site_id
  ) then
    raise exception 'That site isn''t one of your company''s.' using errcode = 'MLPU7';
  end if;
  v_point := extensions.st_setsrid(
    extensions.st_makepoint(p_longitude, p_latitude), 4326
  )::extensions.geography;
  v_result := private.site_geofence_check(
    p_organisation_id, p_site_id, v_point, round(p_accuracy_m)::integer
  );
  if v_result is null then
    raise exception 'This site has no geofence. Use Crew clock-in.' using errcode = 'MLCR5';
  end if;
  if v_result <> 'inside' then
    select greatest(round(extensions.st_distance(s.geofence, v_point))::integer, 1)
    into v_distance
    from public.sites s
    where s.organisation_id = p_organisation_id and s.id = p_site_id;
    raise exception 'You are % m outside the site. Clock in from inside it.', coalesce(v_distance, 1)
      using errcode = 'MLCR4';
  end if;

  -- 5. The crew punch itself, with every one of its own checks.
  return private.record_crew_punch(
    p_organisation_id, v_sup, p_client_batch_id, 'in', p_site_id,
    p_device_time, p_device_time, null, p_worker_ids, p_client_event_ids,
    p_latitude, p_longitude, p_accuracy_m, false
  );
end;
$$;

revoke all on function private.record_crew_punch_on_site(
  uuid, uuid, uuid, timestamptz, uuid[], uuid[], double precision, double precision, double precision
) from public, anon;
grant execute on function private.record_crew_punch_on_site(
  uuid, uuid, uuid, timestamptz, uuid[], uuid[], double precision, double precision, double precision
) to authenticated;

create function public.record_crew_punch_on_site(
  p_organisation_id uuid,
  p_client_batch_id uuid,
  p_site_id uuid,
  p_device_time timestamptz,
  p_worker_ids uuid[],
  p_client_event_ids uuid[],
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_m double precision
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_crew_punch_on_site(
    p_organisation_id, p_client_batch_id, p_site_id, p_device_time, p_worker_ids,
    p_client_event_ids, p_latitude, p_longitude, p_accuracy_m
  )
$$;

revoke all on function public.record_crew_punch_on_site(
  uuid, uuid, uuid, timestamptz, uuid[], uuid[], double precision, double precision, double precision
) from public, anon;
grant execute on function public.record_crew_punch_on_site(
  uuid, uuid, uuid, timestamptz, uuid[], uuid[], double precision, double precision, double precision
) to authenticated;
