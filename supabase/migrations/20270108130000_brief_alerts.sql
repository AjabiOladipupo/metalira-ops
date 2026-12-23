-- Slice ML.2: a phone alert when a person's morning brief is ready (docs/PHASE_14.md "What ML.2 built").
-- It joins ML.1 (whose brief is ready) and 14.5 (whose phone may be told, and when).
--
-- 1. private.briefs_ready_on: ML.1's rule for whose brief is ready on a day, taken out of
--    morning_briefs_ready so it can be asked for a few people of one company. morning_briefs_ready is
--    restated to ask it; what it answers is the same.
-- 2. phone_alert_settings.brief_alerts: a person's own tick, on until they take it off.
-- 3. phone_alert_claim_briefs: the next people to alert, across companies, one from each in turn. It
--    takes the place of 14.5's phone_alert_claim, which nothing used yet.
-- 4. The job's name for the system health page: every 30 minutes, brief-alerts.
--
-- One alert a person a company a day, at the later of the brief's time and 30 minutes before their
-- shift (or the start of a manager's own hours). Asked every 30 minutes; whoever isn't inside their
-- hours yet is found again next time. It says that the brief is ready, never what is in it.

create or replace function private.platform_job_names()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'import-uploads', 'contract-documents', 'punch-photos', 'timesheets', 'leave-year',
    'company-closures', 'query-reminders', 'subscriptions', 'bank-detail-changes', 'billing',
    'brief-alerts' -- ML.2
  ]
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. Whose brief is ready on a day
-- ---------------------------------------------------------------------------------------------

-- Of this company's people, or of p_user_ids: those who have a brief, work that day, and haven't
-- stopped it or seen that day's. The hour is the caller's to check.
create function private.briefs_ready_on(p_organisation_id uuid, p_day date, p_user_ids uuid[] default null)
returns table (user_id uuid, is_manager boolean)
language sql
stable
security definer
set search_path = ''
as $$
  with people as materialized (
    select p.* from private.brief_people(p_organisation_id, p_user_ids) p
  ),
  -- Everyone's working day at once.
  working as materialized (
    select w.worker_id
    from private.brief_working_days(
      p_organisation_id, array(select distinct x.worker_id from people x), p_day, p_day) w
  )
  select x.user_id, x.is_manager
  from people x
  join working w on w.worker_id is not distinct from x.worker_id
  left join private.morning_brief_people b
    on b.organisation_id = p_organisation_id and b.user_id = x.user_id
  where not coalesce(b.stopped, false) and (b.seen_on is null or b.seen_on < p_day)
$$;

revoke all on function private.briefs_ready_on(uuid, date, uuid[]) from public, anon, authenticated;

create or replace function private.morning_briefs_ready(p_from timestamptz, p_to timestamptz)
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
  )
  -- ML.2: the rule itself is private.briefs_ready_on.
  select t.org, r.user_id, r.is_manager, t.day, t.at
  from due t cross join lateral private.briefs_ready_on(t.org, t.day) r
  order by t.at, t.org, r.user_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. A person's own tick
-- ---------------------------------------------------------------------------------------------

alter table private.phone_alert_settings add column brief_alerts boolean not null default true;
comment on column private.phone_alert_settings.brief_alerts is
  'Slice ML.2: an alert when their morning brief is ready, while their phone alerts are on.';

-- 14.5's, with the tick (`brief`) and whether they have a brief at all (`has_brief`).
create or replace function private.phone_alert_state(p_organisation_id uuid, p_key_id text, p_endpoint text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.phone_alert_caller(p_organisation_id);
  v_here uuid;
begin
  if p_endpoint is not null then
    update private.phone_alert_devices d set seen_at = clock_timestamp()
    where d.endpoint_hash = private.phone_alert_hash(p_endpoint)
      and d.id in (
        select x.id from private.phone_alert_devices_of(p_organisation_id, array[v_uid], p_key_id) x)
    returning d.owner_mark into v_here;
  end if;
  return (
    select jsonb_build_object(
      'manager', p.is_manager,
      'here', v_here is not null,
      'devices', (select count(*)
        from private.phone_alert_devices_of(p_organisation_id, array[v_uid], p_key_id)),
      'show_names', coalesce(s.show_names, true),
      'from', to_char(coalesce(s.hours_from, '07:00'), 'HH24:MI'),
      'to', to_char(coalesce(s.hours_to, '20:00'), 'HH24:MI'),
      'days', to_jsonb(coalesce(s.days, '{1,2,3,4,5,6,7}')),
      -- ML.2
      'brief', coalesce(s.brief_alerts, true),
      'has_brief', exists (select 1 from private.brief_people(p_organisation_id, array[v_uid]))
        and not exists (
          select 1 from private.morning_brief_people b
          where b.organisation_id = p_organisation_id and b.user_id = v_uid and b.stopped))
    from private.phone_alert_people(p_organisation_id, array[v_uid]) p
    left join private.phone_alert_settings s
      on s.organisation_id = p_organisation_id and s.user_id = p.user_id
  );
end;
$$;

-- 14.5's, with p_brief; null leaves the tick as it is.
drop function public.phone_alert_choose(uuid, boolean, time, time, smallint[]);
drop function private.phone_alert_choose(uuid, boolean, time, time, smallint[]);

create function private.phone_alert_choose(
  p_organisation_id uuid, p_show_names boolean, p_from time, p_to time, p_days smallint[], p_brief boolean
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.phone_alert_caller(p_organisation_id);
  v_manager boolean := (
    select p.is_manager from private.phone_alert_people(p_organisation_id, array[v_uid]) p
  );
  v_days smallint[] := array(select distinct x from unnest(p_days) x order by x);
  v_now private.phone_alert_settings;
begin
  if p_show_names is null or (v_manager and (
    p_from is null or p_to is null or cardinality(v_days) = 0
    or not v_days <@ '{1,2,3,4,5,6,7}'::smallint[]
  )) then
    raise exception 'Choose at least 1 day, and the hours alerts may come.' using errcode = 'MLAL2';
  end if;
  select s.* into v_now from private.phone_alert_settings s
  where s.organisation_id = p_organisation_id and s.user_id = v_uid;
  -- Saved as it already was: nothing to keep or log.
  if coalesce(v_now.show_names, true) = p_show_names
    and (p_brief is null or coalesce(v_now.brief_alerts, true) = p_brief) -- ML.2
    and (not v_manager or (
      coalesce(v_now.hours_from, '07:00') = p_from and coalesce(v_now.hours_to, '20:00') = p_to
      and coalesce(v_now.days, '{1,2,3,4,5,6,7}') = v_days
    )) then
    return;
  end if;
  -- Makes the row when there is none.
  perform private.phone_alert_count_change(p_organisation_id, v_uid);
  update private.phone_alert_settings s set show_names = p_show_names, updated_at = clock_timestamp(),
    brief_alerts = coalesce(p_brief, s.brief_alerts), -- ML.2
    hours_from = case when v_manager then p_from else s.hours_from end,
    hours_to = case when v_manager then p_to else s.hours_to end,
    days = case when v_manager then v_days else s.days end
  where s.organisation_id = p_organisation_id and s.user_id = v_uid;
  perform private.phone_alert_audit(p_organisation_id, 'phone_alerts.changed');
end;
$$;

create function public.phone_alert_choose(
  p_organisation_id uuid, p_show_names boolean, p_from time default null, p_to time default null,
  p_days smallint[] default null, p_brief boolean default null
)
returns void language sql volatile security invoker set search_path = ''
as $$ select private.phone_alert_choose(p_organisation_id, p_show_names, p_from, p_to, p_days, p_brief) $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Claiming them, for the job that sends
-- ---------------------------------------------------------------------------------------------

drop function public.phone_alert_claim(uuid, uuid[], text, text, integer);
drop function private.phone_alert_claim(uuid, uuid[], text, text, integer);

-- The next people whose brief is ready and who may be alerted now, with their devices: one from each
-- company, then a second from each, so a big company never keeps the others waiting. Claimed in the
-- same statement as 14.5's: another run gets nobody twice. Called until it returns nothing.
create function private.phone_alert_claim_briefs(
  p_key_id text, p_people integer, p_at timestamptz default clock_timestamp()
)
returns table (
  device_id uuid, organisation_id uuid, user_id uuid, endpoint text, p256dh text, auth text,
  owner_mark uuid, app text, company_name text
)
language sql
volatile
security definer
set search_path = ''
as $$
  -- Companies whose hour has passed today, and their people with a device who haven't been told.
  with waiting as materialized (
    select o.id as org, (p_at at time zone o.timezone)::date as day, array_agg(distinct d.user_id) as users
    from public.organisations o
    join private.phone_alert_devices d on d.organisation_id = o.id and d.key_id = p_key_id
    left join private.phone_alert_settings s on s.organisation_id = o.id and s.user_id = d.user_id
    where o.brief_mode <> 'off'
      and (p_at at time zone o.timezone)::time >= o.brief_time
      and coalesce(s.brief_alerts, true)
      and not exists (
        select 1 from private.phone_alert_days x
        where x.organisation_id = o.id and x.user_id = d.user_id and x.kind = 'morning_brief'
          and x.day = (p_at at time zone o.timezone)::date
      )
    group by o.id, o.timezone
  ),
  -- Inside their hours, with a device that may be sent to now, and a brief that is ready and unseen.
  may as materialized (
    select w.org, w.day, r.user_id
    from waiting w
    cross join lateral private.briefs_ready_on(w.org, w.day, array(
      select a from private.phone_alert_awake(w.org, w.users, p_at) a
    )) r
    where exists (select 1 from private.phone_alert_devices_of(w.org, array[r.user_id], p_key_id))
  ),
  chosen as (
    select m.org, m.day, m.user_id
    from (select y.*, row_number() over (partition by y.org order by y.user_id) as turn from may y) m
    order by m.turn, m.org
    limit least(greatest(coalesce(p_people, 25), 1), 100)
  ),
  claimed as (
    insert into private.phone_alert_days as x (organisation_id, user_id, kind, day)
    select c.org, c.user_id, 'morning_brief', c.day from chosen c
    on conflict do nothing
    returning x.organisation_id, x.user_id
  )
  select d.id, d.organisation_id, d.user_id, d.endpoint, d.p256dh, d.auth, d.owner_mark, d.app,
    private.phone_alert_company(d.organisation_id, d.user_id)
  from claimed c
  cross join lateral private.phone_alert_devices_of(c.organisation_id, array[c.user_id], p_key_id) d
$$;

create function public.phone_alert_claim_briefs(p_key_id text, p_people integer default 25)
returns table (
  device_id uuid, organisation_id uuid, user_id uuid, endpoint text, p256dh text, auth text,
  owner_mark uuid, app text, company_name text
)
language sql volatile security invoker set search_path = ''
as $$ select * from private.phone_alert_claim_briefs(p_key_id, p_people) $$;

-- 14.5's, for either kind of run. p_failed are the people nothing reached: for a message in that chat;
-- for briefs in the company at the same place in p_failed_in, asked for again at the next run.
drop function public.phone_alert_result(uuid[], uuid[], uuid, uuid, text);
drop function private.phone_alert_result(uuid[], uuid[], uuid, uuid, text);

create function private.phone_alert_result(
  p_gone uuid[], p_failed uuid[], p_message_id uuid, p_failed_in uuid[]
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  delete from private.phone_alert_devices d where d.id = any (p_gone);
  update private.chat_alerts a set alerted_seq = 0
  from public.chat_messages m
  where m.id = p_message_id and a.conversation_id = m.conversation_id and a.alerted_seq = m.seq
    and a.user_id = any (p_failed);
  delete from private.phone_alert_days x
  using unnest(p_failed, p_failed_in) f (user_id, organisation_id)
  where x.organisation_id = f.organisation_id and x.user_id = f.user_id and x.kind = 'morning_brief'
    and x.day = private.org_today(f.organisation_id);
end;
$$;

create function public.phone_alert_result(
  p_gone uuid[], p_failed uuid[], p_message_id uuid default null, p_failed_in uuid[] default null
)
returns void language sql volatile security invoker set search_path = ''
as $$ select private.phone_alert_result(p_gone, p_failed, p_message_id, p_failed_in) $$;

do $$
declare
  v_fn record;
begin
  for v_fn in
    select p.oid::regprocedure as sig, p.proname <> 'phone_alert_choose' as server
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.proname in (
      'phone_alert_choose', 'phone_alert_claim_briefs', 'phone_alert_result')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn.sig);
    execute format('grant execute on function %s to %I', v_fn.sig,
      case when v_fn.server then 'service_role' else 'authenticated' end);
  end loop;
end;
$$;
