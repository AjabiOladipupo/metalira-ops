-- Slice 14.5: phone alerts for team chat, quiet hours and "Urgent" (docs/PHASE_14.md "What 14.5 built").
--
-- 1. private.phone_alert_devices: a phone or computer a person turned alerts on for. Tied to the
--    person, the company and the sign-in it was made in. Its address and keys are secrets: nobody
--    signed in and no API key reads the table, and it is in no export (the exports read public
--    tables only). It leaves the database only through the claims below, for the server that sends.
-- 2. private.phone_alert_settings: whether names show, and a manager's own hours.
-- 3. private.chat_alerts: up to which message a person was alerted in a chat. One alert a chat until
--    it is read. private.phone_alert_days: one plain alert of a kind a person a day (slice ML.1's).
-- 4. private.chat_urgent: which messages a manager sent as urgent. Its own table, so chat_send and
--    chat_messages_page stay as they are.
-- 5. Who is alerted is decided when the alert is claimed, a moment before it is sent: still in the
--    chat, chat on for the company and for them, company not held, sign-in still there, not read yet,
--    not muted (14.3's chat_mutes), within their hours. Who is in a chat now is one rule,
--    private.chat_recipients: 14.3's live signal (private.chat_signal) is restated to use it too. Never what was true when the message was written.
-- 6. A sign-in that ended: no foreign key to auth.sessions (that schema is Supabase's). The claim
--    looks for the session each time, and the daily tidy deletes the rest.
--
-- An alert held back by hours is never sent later: the unread number is there when they open the app.
--
-- Refusals: MLAL0 through Lira; MLAL1 a browser this app can't send to; MLAL2 hours or days that
-- aren't right; MLAL3 only managers send urgent messages; MLAL4 too many urgent messages; MLAL5 too
-- many changes this hour.

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

-- The company's working hours, for people on the phone app who have no rota (alerts only: nothing
-- about pay or attendance reads them).
alter table public.organisations
  add column alert_work_from time not null default '08:00',
  add column alert_work_to time not null default '17:00',
  add constraint organisations_alert_work_hours check (alert_work_from <> alert_work_to);

comment on column public.organisations.alert_work_from is
  'Slice 14.5: when alerts may begin for people on the phone app with no rota. Changed only through set_alert_work_hours.';
comment on column public.organisations.alert_work_to is
  'Slice 14.5: when alerts stop for people on the phone app with no rota. Before alert_work_from means the next morning.';

revoke update (alert_work_from, alert_work_to) on table public.organisations from anon, authenticated;

-- An address given by the browser that this app may send to: https, no port or sign-in in it, and
-- one of the four push services by exact host. src/server/alerts/push-hosts.ts holds the same rule
-- and is asked again before every send.
create function private.push_endpoint_ok(p_endpoint text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    char_length(p_endpoint) <= 1000
    and p_endpoint ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]{1,63}\.notify\.windows\.com)/[!-~]+$'
    and p_endpoint !~ '[\\#]',
    false)
$$;

revoke all on function private.push_endpoint_ok(text) from public, anon, authenticated;

create table private.phone_alert_devices (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  user_id uuid not null,
  -- The sign-in it was made in. No foreign key: see 6 above.
  session_id uuid not null,
  -- The worker app or the manager app.
  app text not null constraint phone_alert_devices_app check (app in ('m', 'app')),
  endpoint text not null constraint phone_alert_devices_endpoint check (private.push_endpoint_ok(endpoint)),
  endpoint_hash bytea not null constraint phone_alert_devices_hash check (octet_length(endpoint_hash) = 32),
  p256dh text not null constraint phone_alert_devices_p256dh check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth text not null constraint phone_alert_devices_auth check (auth ~ '^[A-Za-z0-9_-]{22}$'),
  -- Random. The phone keeps the same mark and shows an alert only when they match, so an alert for
  -- the last person never shows to the next.
  owner_mark uuid not null,
  -- Which server key it was made with: another key can't send to it.
  key_id text not null constraint phone_alert_devices_key check (key_id ~ '^[A-Za-z0-9_-]{16}$'),
  created_at timestamptz not null default clock_timestamp(),
  seen_at timestamptz not null default clock_timestamp(),
  constraint phone_alert_devices_once unique (endpoint_hash, organisation_id)
);

create index phone_alert_devices_person_idx on private.phone_alert_devices (organisation_id, user_id);

comment on table private.phone_alert_devices is
  'Slice 14.5: where a person''s phone alerts go. The address is a secret: never logged, exported or returned to anyone signed in.';

create table private.phone_alert_settings (
  organisation_id uuid not null references public.organisations (id),
  user_id uuid not null,
  show_names boolean not null default true,
  -- Managers only. The same time twice is the whole day; an end before the start is the next day.
  hours_from time not null default '07:00',
  hours_to time not null default '20:00',
  -- ISO days, 1 Monday to 7 Sunday: the day the hours begin.
  days smallint[] not null default '{1,2,3,4,5,6,7}' constraint phone_alert_settings_days check (
    days <@ '{1,2,3,4,5,6,7}'::smallint[] and cardinality(days) between 1 and 7
  ),
  updated_at timestamptz not null default clock_timestamp(),
  -- Changes in the hour that began at changes_since, for the limit.
  changes integer not null default 0,
  changes_since timestamptz not null default clock_timestamp(),
  constraint phone_alert_settings_pkey primary key (organisation_id, user_id)
);

comment on table private.phone_alert_settings is
  'Slice 14.5: what a person chose for their phone alerts in one company. No row: names show, and a manager''s hours are 07:00 to 20:00 every day.';

create table private.chat_alerts (
  organisation_id uuid not null references public.organisations (id),
  conversation_id uuid not null,
  user_id uuid not null,
  alerted_seq bigint not null,
  alerted_at timestamptz not null default clock_timestamp(),
  constraint chat_alerts_pkey primary key (conversation_id, user_id),
  constraint chat_alerts_conversation_fkey foreign key (organisation_id, conversation_id)
    references public.chat_conversations (organisation_id, id)
);

create index chat_alerts_person_idx on private.chat_alerts (organisation_id, user_id);

comment on table private.chat_alerts is
  'Slice 14.5: the newest message a person was alerted about in a chat. No other alert for that chat until they read it, unless one is urgent.';

create table private.phone_alert_days (
  organisation_id uuid not null references public.organisations (id),
  user_id uuid not null,
  kind text not null constraint phone_alert_days_kind check (kind in ('morning_brief', 'urgent_outside')),
  day date not null,
  times integer not null default 1 constraint phone_alert_days_times check (times between 1 and 100),
  constraint phone_alert_days_pkey primary key (organisation_id, user_id, kind, day)
);

comment on table private.phone_alert_days is
  'Slice 14.5: how often a person had an alert of a kind today. A plain alert ("Your morning brief is ready") goes once; urgent messages ring outside their hours at most 3 times, from everyone together. Kept 7 days.';

create table private.chat_urgent (
  message_id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  conversation_id uuid not null,
  seq bigint not null,
  sender_user_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint chat_urgent_message_fkey foreign key (organisation_id, message_id)
    references public.chat_messages (organisation_id, id)
);

create index chat_urgent_chat_idx on private.chat_urgent (conversation_id, seq);
create index chat_urgent_sender_idx on private.chat_urgent (sender_user_id, created_at);

comment on table private.chat_urgent is
  'Slice 14.5: messages a manager sent as urgent. Kept as written.';

create function private.chat_urgent_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Messages, and who was in a chat, are kept as they were.' using errcode = 'MLCHD';
end;
$$;

revoke all on function private.chat_urgent_guard() from public, anon, authenticated;

create trigger chat_urgent_guard_update before update on private.chat_urgent
  for each row execute function private.chat_urgent_guard();
create trigger chat_urgent_guard_delete before delete on private.chat_urgent
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.chat_urgent_guard();
create trigger chat_urgent_no_truncate before truncate on private.chat_urgent
  for each statement execute function private.append_only_no_truncate();
alter table private.chat_urgent enable always trigger chat_urgent_guard_update;
alter table private.chat_urgent enable always trigger chat_urgent_guard_delete;
alter table private.chat_urgent enable always trigger chat_urgent_no_truncate;

-- No policy: the functions below are the only way in, each for the person's own rows.
alter table private.phone_alert_devices enable row level security;
alter table private.phone_alert_settings enable row level security;
alter table private.chat_alerts enable row level security;
alter table private.phone_alert_days enable row level security;
alter table private.chat_urgent enable row level security;
revoke all on table private.phone_alert_devices, private.phone_alert_settings, private.chat_alerts,
  private.phone_alert_days, private.chat_urgent from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. Who may have alerts, and when
-- ---------------------------------------------------------------------------------------------

create function private.phone_alert_limits()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('devices', 5, 'urgent_an_hour', 3, 'urgent_a_day', 10,
    'urgent_outside_a_day', 3, 'margin_minutes', 30, 'changes_an_hour', 20)
$$;

revoke all on function private.phone_alert_limits() from public, anon, authenticated;

create function private.phone_alert_limit(p_name text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select (private.phone_alert_limits() ->> p_name)::integer
$$;

revoke all on function private.phone_alert_limit(text) from public, anon, authenticated;

-- People of a company who may have alerts at all, chat aside: a manager login, or a worker-app login
-- whose employment has started and is active today. Nobody in a company Metalira holds.
create function private.phone_alert_people(p_organisation_id uuid, p_user_ids uuid[])
returns table (user_id uuid, is_manager boolean, worker_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select m.user_id, m.role <> 'worker', m.worker_id
  from public.memberships m
  left join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  where m.organisation_id = p_organisation_id
    and m.user_id = any (p_user_ids)
    and private.company_hold(p_organisation_id) is null
    and case when m.role = 'worker'
      then w.status = 'active'
        and w.start_date <= private.org_today(p_organisation_id)
        and (w.end_date is null or w.end_date >= private.org_today(p_organisation_id))
      else m.packs && private.manager_packs() end
$$;

revoke all on function private.phone_alert_people(uuid, uuid[]) from public, anon, authenticated;

-- Whether p_at falls in hours that begin on one of p_days. Local time.
create function private.in_alert_hours(p_at timestamp, p_from time, p_to time, p_days smallint[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_from = p_to then extract(isodow from p_at)::smallint = any (p_days)
    when p_from < p_to then extract(isodow from p_at)::smallint = any (p_days)
      and p_at::time >= p_from and p_at::time < p_to
    else (extract(isodow from p_at)::smallint = any (p_days) and p_at::time >= p_from)
      or (extract(isodow from p_at - interval '1 day')::smallint = any (p_days) and p_at::time < p_to)
  end
$$;

revoke all on function private.in_alert_hours(timestamp, time, time, smallint[]) from public, anon, authenticated;

-- Of these people, those who may be alerted at p_at (decision 7).
--   A manager: the hours and days they chose.
--   A worker: on a shift, 30 minutes either side, or up to 2 hours after it while still clocked in;
--   or clocked in for at most 16 hours with no shift. A clock-out that was forgotten so ends by
--   itself. With no shift from 7 days ago to 14 days ahead, the company's working hours on their usual days, 30 minutes either side, not
--   on a public holiday. Not on approved leave, unless they are clocked in.
create function private.phone_alert_awake(
  p_organisation_id uuid, p_user_ids uuid[], p_at timestamptz default clock_timestamp()
)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with o as (
    select g.id, g.alert_work_from, g.alert_work_to, g.default_work_days,
      p_at at time zone coalesce(g.timezone, 'Africa/Lagos') as here,
      make_interval(mins => private.phone_alert_limit('margin_minutes')) as margin
    from public.organisations g where g.id = p_organisation_id
  )
  select p.user_id
  from o
  cross join private.phone_alert_people(p_organisation_id, p_user_ids) p
  left join private.phone_alert_settings s
    on s.organisation_id = p_organisation_id and s.user_id = p.user_id
  left join public.workers w on w.organisation_id = p_organisation_id and w.id = p.worker_id
  where case when p.is_manager then
    private.in_alert_hours(o.here, coalesce(s.hours_from, '07:00'), coalesce(s.hours_to, '20:00'),
      coalesce(s.days, '{1,2,3,4,5,6,7}'))
  else
    exists (
      select 1
      from (
        select x.kind, x.recorded_at, x.shift_assignment_id from public.punches x
        where x.organisation_id = p_organisation_id and x.worker_id = w.id
          and x.kind in ('in', 'out')
          and x.recorded_at between p_at - interval '16 hours' and p_at
        order by x.recorded_at desc limit 1
      ) l
      where l.kind = 'in' and not exists (
        -- The shift they clocked in for ended 2 hours ago.
        select 1 from public.shift_assignments a
        where a.worker_id = w.id and a.status = 'assigned'
          and (a.id = l.shift_assignment_id
            or (l.recorded_at >= a.starts_at - interval '2 hours' and l.recorded_at < a.ends_at))
          and p_at >= a.ends_at + interval '2 hours'
      )
    )
    or (
      not private.timesheet_on_leave(p_organisation_id, w.id, o.here::date)
      and case when exists (
        select 1 from public.shift_assignments a
        where a.worker_id = w.id and a.status = 'assigned'
          and a.shift_date between o.here::date - 7 and o.here::date + 14
      ) then exists (
        select 1 from public.shift_assignments a
        where a.worker_id = w.id and a.status = 'assigned'
          and a.shift_date between o.here::date - 2 and o.here::date + 1
          and p_at >= a.starts_at - o.margin and p_at < a.ends_at + o.margin
      ) else exists (
        -- Today's hours, or yesterday's when they run past midnight.
        select 1
        from unnest(array[o.here::date, o.here::date - 1]) d
        where extract(isodow from d)::smallint = any (coalesce(w.usual_work_days, o.default_work_days))
          and not exists (
            select 1 from public.public_holidays h
            where h.organisation_id = p_organisation_id and h.holiday_date = d and h.removed_at is null
          )
          and o.here >= d + o.alert_work_from - o.margin
          and o.here < d + o.alert_work_to + o.margin
            + case when o.alert_work_to < o.alert_work_from then interval '1 day' else interval '0' end
      ) end
    )
  end
$$;

revoke all on function private.phone_alert_awake(uuid, uuid[], timestamptz) from public, anon, authenticated;

-- A device that may be sent to now: made with this server key, in the app its person uses, in a
-- sign-in that is still there (as private.session_live), for a login nobody banned.
create function private.phone_alert_devices_of(p_organisation_id uuid, p_user_ids uuid[], p_key_id text)
returns setof private.phone_alert_devices
language sql
stable
security definer
set search_path = ''
as $$
  select d.*
  from private.phone_alert_people(p_organisation_id, p_user_ids) p
  join private.phone_alert_devices d on d.organisation_id = p_organisation_id and d.user_id = p.user_id
  where d.key_id = p_key_id
    and (d.app = 'app') = p.is_manager
    and not private.login_banned(d.user_id)
    and exists (
      select 1 from auth.sessions s
      where s.id = d.session_id and s.user_id = d.user_id
        and (s.not_after is null or s.not_after > clock_timestamp())
    )
$$;

revoke all on function private.phone_alert_devices_of(uuid, uuid[], text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. A person's own alerts
-- ---------------------------------------------------------------------------------------------

create function private.phone_alert_not_lira()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Phone alerts are set on screen, not through Lira.' using errcode = 'MLAL0';
  end if;
end;
$$;

revoke all on function private.phone_alert_not_lira() from public, anon, authenticated;

-- The caller, when they may have alerts in this company. Never through a Lira card.
create function private.phone_alert_caller(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  perform private.phone_alert_not_lira();
  if v_uid is null or not exists (
    select 1 from private.phone_alert_people(p_organisation_id, array[v_uid])
  ) then
    raise exception 'Sign in to set your phone alerts.' using errcode = '42501';
  end if;
  return v_uid;
end;
$$;

revoke all on function private.phone_alert_caller(uuid) from public, anon, authenticated;

create function private.phone_alert_audit(p_organisation_id uuid, p_action text, p_after jsonb default null)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.audit_log (organisation_id, actor_id, action, entity, after)
  values (p_organisation_id, (select private.session_uid()), p_action, 'phone_alerts', p_after)
$$;

revoke all on function private.phone_alert_audit(uuid, text, jsonb) from public, anon, authenticated;

create function private.phone_alert_hash(p_endpoint text)
returns bytea
language sql
stable
set search_path = ''
as $$
  select sha256(convert_to(p_endpoint, 'UTF8'))
$$;

revoke all on function private.phone_alert_hash(text) from public, anon, authenticated;

-- One more change by this person: at most 20 an hour, because each is a row in the activity log.
create function private.phone_alert_count_change(p_organisation_id uuid, p_uid uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_changes integer;
begin
  insert into private.phone_alert_settings as s (organisation_id, user_id, changes)
  values (p_organisation_id, p_uid, 1)
  on conflict (organisation_id, user_id) do update set
    changes = case when s.changes_since < clock_timestamp() - interval '1 hour' then 1 else s.changes + 1 end,
    changes_since = case when s.changes_since < clock_timestamp() - interval '1 hour'
      then clock_timestamp() else s.changes_since end
  returning s.changes into v_changes;
  if v_changes > private.phone_alert_limit('changes_an_hour') then
    raise exception 'You''ve changed your alerts many times this hour. Try again later.' using errcode = 'MLAL5';
  end if;
end;
$$;

revoke all on function private.phone_alert_count_change(uuid, uuid) from public, anon, authenticated;

-- What the caller chose, on how many devices, and whether this one is one of them. Looking marks
-- this one as used.
create function private.phone_alert_state(p_organisation_id uuid, p_key_id text, p_endpoint text)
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
      'days', to_jsonb(coalesce(s.days, '{1,2,3,4,5,6,7}')))
    from private.phone_alert_people(p_organisation_id, array[v_uid]) p
    left join private.phone_alert_settings s
      on s.organisation_id = p_organisation_id and s.user_id = p.user_id
  );
end;
$$;

-- Turns alerts on for this phone or computer, for the caller. Whoever had it before has it no more,
-- in any company. Returns the mark the phone keeps.
create function private.phone_alert_save(
  p_organisation_id uuid, p_app text, p_endpoint text, p_p256dh text, p_auth text, p_key_id text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.phone_alert_caller(p_organisation_id);
  v_hash bytea := private.phone_alert_hash(p_endpoint);
  v_mark uuid;
  v_new boolean;
begin
  if not private.push_endpoint_ok(p_endpoint) or p_app is null
    or coalesce(p_p256dh, '') !~ '^[A-Za-z0-9_-]{87}$' or coalesce(p_auth, '') !~ '^[A-Za-z0-9_-]{22}$'
    or coalesce(p_key_id, '') !~ '^[A-Za-z0-9_-]{16}$'
    or (p_app = 'app') is distinct from (
      select p.is_manager from private.phone_alert_people(p_organisation_id, array[v_uid]) p
    ) then
    raise exception 'This browser can''t show alerts from Metalira Ops.' using errcode = 'MLAL1';
  end if;
  -- One at a time for a person, so the limit is counted right, and for a phone.
  perform pg_advisory_xact_lock(hashtextextended('phone_alerts:' || v_uid::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('phone_alerts:' || encode(v_hash, 'hex'), 0));
  delete from private.phone_alert_devices d where d.endpoint_hash = v_hash and d.user_id <> v_uid;
  -- The same mark in each of their companies: it says whose phone this is.
  select d.owner_mark into v_mark from private.phone_alert_devices d where d.endpoint_hash = v_hash limit 1;
  v_mark := coalesce(v_mark, gen_random_uuid());
  v_new := not exists (
    select 1 from private.phone_alert_devices d
    where d.endpoint_hash = v_hash and d.organisation_id = p_organisation_id
  );
  if v_new then
    perform private.phone_alert_count_change(p_organisation_id, v_uid);
  end if;
  insert into private.phone_alert_devices as d
    (organisation_id, user_id, session_id, app, endpoint, endpoint_hash, p256dh, auth, owner_mark, key_id)
  values (p_organisation_id, v_uid, (auth.jwt() ->> 'session_id')::uuid, p_app, p_endpoint, v_hash,
    p_p256dh, p_auth, v_mark, p_key_id)
  on conflict (endpoint_hash, organisation_id) do update set
    session_id = excluded.session_id, app = excluded.app, p256dh = excluded.p256dh, auth = excluded.auth,
    key_id = excluded.key_id, seen_at = clock_timestamp();
  -- The ones used longest ago make room.
  delete from private.phone_alert_devices d where d.id in (
    select x.id from private.phone_alert_devices x
    where x.organisation_id = p_organisation_id and x.user_id = v_uid
    order by x.seen_at desc, x.id
    offset private.phone_alert_limit('devices')
  );
  if v_new then
    perform private.phone_alert_audit(p_organisation_id, 'phone_alerts.on');
  end if;
  return v_mark;
end;
$$;

-- Turns alerts off for one phone or computer, whoever they were for: only that browser knows its
-- address. With p_endpoint null, for the caller's own on every device in this company.
create function private.phone_alert_forget(p_organisation_id uuid, p_endpoint text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_mine integer;
  v_all integer;
begin
  perform private.phone_alert_not_lira();
  if v_uid is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
  ) then
    raise exception 'Sign in to set your phone alerts.' using errcode = '42501';
  end if;
  with gone as (
    delete from private.phone_alert_devices d
    where case when p_endpoint is null
      then d.organisation_id = p_organisation_id and d.user_id = v_uid
      else d.endpoint_hash = private.phone_alert_hash(p_endpoint) end
    returning d.user_id, d.organisation_id
  )
  select count(*) filter (where g.user_id = v_uid and g.organisation_id = p_organisation_id), count(*)
  into v_mine, v_all from gone g;
  if v_mine > 0 then
    perform private.phone_alert_audit(p_organisation_id, 'phone_alerts.off',
      jsonb_build_object('devices', v_mine));
  end if;
  return v_all;
end;
$$;

-- Names on the alert, and a manager's hours. A worker's hours follow the rota, so theirs aren't asked.
create function private.phone_alert_choose(
  p_organisation_id uuid, p_show_names boolean, p_from time, p_to time, p_days smallint[]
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
  if coalesce(v_now.show_names, true) = p_show_names and (not v_manager or (
    coalesce(v_now.hours_from, '07:00') = p_from and coalesce(v_now.hours_to, '20:00') = p_to
    and coalesce(v_now.days, '{1,2,3,4,5,6,7}') = v_days
  )) then
    return;
  end if;
  -- Makes the row when there is none.
  perform private.phone_alert_count_change(p_organisation_id, v_uid);
  update private.phone_alert_settings s set show_names = p_show_names, updated_at = clock_timestamp(),
    hours_from = case when v_manager then p_from else s.hours_from end,
    hours_to = case when v_manager then p_to else s.hours_to end,
    days = case when v_manager then v_days else s.days end
  where s.organisation_id = p_organisation_id and s.user_id = v_uid;
  perform private.phone_alert_audit(p_organisation_id, 'phone_alerts.changed');
end;
$$;

-- An owner sets the working hours used for people with no rota.
create function private.set_alert_work_hours(p_organisation_id uuid, p_from time, p_to time)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_from text;
  v_to text;
begin
  perform private.phone_alert_not_lira();
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner can change these hours.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_from is null or p_to is null or p_from = p_to then
    raise exception 'Choose at least 1 day, and the hours alerts may come.' using errcode = 'MLAL2';
  end if;
  select to_char(o.alert_work_from, 'HH24:MI'), to_char(o.alert_work_to, 'HH24:MI') into v_from, v_to
  from public.organisations o where o.id = p_organisation_id for update;
  if v_from = to_char(p_from, 'HH24:MI') and v_to = to_char(p_to, 'HH24:MI') then
    return;
  end if;
  update public.organisations o set alert_work_from = p_from, alert_work_to = p_to
  where o.id = p_organisation_id;
  perform private.log_audit_impl(
    p_organisation_id, 'company.alert_hours_changed', 'organisations', p_organisation_id,
    jsonb_build_object('from', v_from, 'to', v_to),
    jsonb_build_object('from', to_char(p_from, 'HH24:MI'), 'to', to_char(p_to, 'HH24:MI')), null);
end;
$$;

-- Losing a login or a job takes the phones off at once. A role that changes from the phone app to
-- the manager app, or back, starts again.
-- Everything kept about a person's alerts in a company.
create function private.phone_alert_drop_person(p_organisation_id uuid, p_uid uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  delete from private.phone_alert_devices d where d.organisation_id = p_organisation_id and d.user_id = p_uid;
  delete from private.phone_alert_settings s where s.organisation_id = p_organisation_id and s.user_id = p_uid;
  delete from private.phone_alert_days x where x.organisation_id = p_organisation_id and x.user_id = p_uid;
  delete from private.chat_alerts a where a.organisation_id = p_organisation_id and a.user_id = p_uid;
$$;

revoke all on function private.phone_alert_drop_person(uuid, uuid) from public, anon, authenticated;

create function private.memberships_end_phone_alerts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.phone_alert_drop_person(old.organisation_id, old.user_id);
  return null;
end;
$$;

create function private.workers_end_phone_alerts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.phone_alert_drop_person(m.organisation_id, m.user_id)
  from public.memberships m
  where m.organisation_id = new.organisation_id and m.worker_id = new.id and m.role = 'worker'
    and (new.status <> 'active' or new.end_date < private.org_today(new.organisation_id));
  return null;
end;
$$;

revoke all on function private.memberships_end_phone_alerts() from public, anon, authenticated;
revoke all on function private.workers_end_phone_alerts() from public, anon, authenticated;

create trigger memberships_end_phone_alerts_delete after delete on public.memberships
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.memberships_end_phone_alerts();
create trigger memberships_end_phone_alerts_update after update on public.memberships
  for each row when (
    (old.role = 'worker') is distinct from (new.role = 'worker')
    or old.user_id is distinct from new.user_id
  )
  execute function private.memberships_end_phone_alerts();
create trigger workers_end_phone_alerts after update on public.workers
  for each row when (
    old.status is distinct from new.status or old.start_date is distinct from new.start_date
    or old.end_date is distinct from new.end_date
  )
  execute function private.workers_end_phone_alerts();
alter table public.memberships enable always trigger memberships_end_phone_alerts_delete;
alter table public.memberships enable always trigger memberships_end_phone_alerts_update;
alter table public.workers enable always trigger workers_end_phone_alerts;

-- ---------------------------------------------------------------------------------------------
-- 3b. Who is in a chat now
-- ---------------------------------------------------------------------------------------------

-- The people a message in this chat reaches at this moment: an open stay, chat open to them, and in a
-- group the app made (14.3) a place in it by the records as they are, before any job has run. The
-- one rule for the live signal, for alerts and for how many people an urgent message was sent to.
create function private.chat_recipients(p_chat public.chat_conversations)
returns setof public.chat_members
language sql
stable
security definer
set search_path = ''
as $$
  select s.*
  from public.chat_members s
  join private.chat_people(p_chat.organisation_id, array(
    select x.user_id from public.chat_members x
    where x.conversation_id = p_chat.id and x.left_at is null
  )) p on p.user_id = s.user_id
  where s.conversation_id = p_chat.id and s.left_at is null
    and (p_chat.source_id is null or s.user_id in (
      select g.user_id
      from private.chat_group_places(p_chat.organisation_id, null, p_chat.kind, p_chat.source_id) g
    ))
$$;

revoke all on function private.chat_recipients(public.chat_conversations) from public, anon, authenticated;

-- 14.3's, with its rule moved into chat_recipients.
create or replace function private.chat_signal(
  p_organisation_id uuid, p_conversation_id uuid, p_also uuid[] default '{}'
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_chat public.chat_conversations;
begin
  select v.* into v_chat from public.chat_conversations v where v.id = p_conversation_id;
  perform realtime.send(
    jsonb_build_object('conversation_id', p_conversation_id), 'chat', 'chat:' || u.user_id::text, true)
  from (
    select r.user_id from private.chat_recipients(v_chat) r
    union
    select p.user_id from private.chat_people(p_organisation_id, p_also) p
  ) u;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Urgent
-- ---------------------------------------------------------------------------------------------

-- chat_send, for a manager who marks it urgent: it alerts people outside their hours, and again when
-- they were alerted already. Limited, and the log says how many people, never who or which chat.
create function private.chat_send_urgent(
  p_organisation_id uuid, p_conversation_id uuid, p_client_key uuid, p_body text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, true);
  v_sent jsonb;
begin
  if not (select p.is_manager from private.chat_people(p_organisation_id, array[v_uid]) p) then
    raise exception 'Only managers send urgent messages.' using errcode = 'MLAL3';
  end if;
  -- Holds the sender's lock from here on, so the counts below are right.
  -- By its public name, so a parameter another slice adds keeps its default.
  v_sent := public.chat_send(p_organisation_id, p_conversation_id, p_client_key, p_body);
  if (v_sent ->> 'repeated')::boolean then
    return v_sent;
  end if;
  if (select count(*) from private.chat_urgent u where u.sender_user_id = v_uid
      and u.created_at > clock_timestamp() - interval '1 hour') >= private.phone_alert_limit('urgent_an_hour')
    or (select count(*) from private.chat_urgent u where u.sender_user_id = v_uid
      and u.created_at > clock_timestamp() - interval '1 day') >= private.phone_alert_limit('urgent_a_day') then
    raise exception 'You''ve sent many urgent messages. Send it without Urgent.' using errcode = 'MLAL4';
  end if;
  insert into private.chat_urgent (message_id, organisation_id, conversation_id, seq, sender_user_id)
  values ((v_sent ->> 'id')::uuid, p_organisation_id, p_conversation_id, (v_sent ->> 'seq')::bigint, v_uid);
  perform private.chat_audit(p_organisation_id, 'chat.urgent_sent', jsonb_build_object('people', (
    select count(*) from private.chat_recipients(
      (select c from public.chat_conversations c where c.id = p_conversation_id)) r
    where r.user_id <> v_uid
  )));
  return v_sent;
end;
$$;

-- The numbers of the urgent messages the caller may read in a chat, newest first.
create function private.chat_urgent_seqs(
  p_organisation_id uuid, p_conversation_id uuid, p_before_seq bigint, p_after_seq bigint
)
returns setof bigint
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
  v_stay public.chat_members := private.chat_stay(p_organisation_id, p_conversation_id, v_uid);
begin
  return query
    select u.seq from private.chat_urgent u
    where u.conversation_id = p_conversation_id and u.seq >= v_stay.from_seq
      and u.seq < coalesce(p_before_seq, 9223372036854775807) and u.seq > coalesce(p_after_seq, 0)
    order by u.seq desc limit 100;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Claiming alerts, for the server that sends them
-- ---------------------------------------------------------------------------------------------

-- The next people to alert about a message, at most p_people of them, with their devices. Claimed in
-- the same statement: another run gets nobody twice. Called until it returns nothing.
create function private.phone_alert_claim_chat(p_message_id uuid, p_key_id text, p_people integer)
returns table (
  device_id uuid, user_id uuid, endpoint text, p256dh text, auth text, owner_mark uuid, app text,
  show_names boolean, conversation_id uuid, direct boolean, chat_title text, sender_name text,
  urgent boolean, company_name text
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_msg public.chat_messages;
  v_chat public.chat_conversations;
  v_urgent boolean;
  v_users uuid[];
  v_awake uuid[];
  v_rung uuid[] := '{}';
  v_day date;
begin
  select m.* into v_msg from public.chat_messages m where m.id = p_message_id;
  -- Old by now: whoever hasn't read it has the unread number.
  if v_msg.id is null or v_msg.removed_at is not null
    or v_msg.created_at < clock_timestamp() - interval '5 minutes'
    or private.chat_company_state(v_msg.organisation_id) is distinct from 'on' then
    return;
  end if;
  select c.* into v_chat from public.chat_conversations c where c.id = v_msg.conversation_id;
  if v_chat.kind = 'direct'
    and not private.chat_pair_open(v_chat.organisation_id, v_chat.user_low, v_chat.user_high) then
    return;
  end if;
  v_urgent := exists (select 1 from private.chat_urgent u where u.message_id = v_msg.id);

  -- In the chat now, hasn't read it, and wasn't alerted since they last read.
  v_users := array(
    select s.user_id
    from private.chat_recipients(v_chat) s
    left join public.chat_reads r on r.conversation_id = s.conversation_id and r.user_id = s.user_id
    left join private.chat_alerts a on a.conversation_id = s.conversation_id and a.user_id = s.user_id
    where s.user_id <> v_msg.sender_user_id
      and s.from_seq <= v_msg.seq
      and coalesce(r.read_seq, 0) < v_msg.seq
      and coalesce(a.alerted_seq, 0) < v_msg.seq
      -- Urgent comes through a mute and an earlier alert; an ordinary message through neither.
      and (v_urgent or (
        coalesce(a.alerted_seq, 0) <= greatest(coalesce(r.read_seq, 0), s.from_seq - 1)
        and not exists (
          select 1 from public.chat_mutes q
          where q.conversation_id = s.conversation_id and q.user_id = s.user_id
        )
      ))
  );
  v_awake := array(select private.phone_alert_awake(v_msg.organisation_id, v_users));
  v_day := private.org_today(v_msg.organisation_id);
  v_users := array(
    select distinct d.user_id
    from private.phone_alert_devices_of(v_msg.organisation_id, v_users, p_key_id) d
    where d.user_id = any (v_awake)
      -- Outside their hours, 3 urgent ones a day from everyone together. The rest wait in Chat.
      or (v_urgent and not exists (
        select 1 from private.phone_alert_days x
        where x.organisation_id = v_msg.organisation_id and x.user_id = d.user_id
          and x.kind = 'urgent_outside' and x.day = v_day
          and x.times >= private.phone_alert_limit('urgent_outside_a_day')
      ))
    order by d.user_id
    limit least(greatest(coalesce(p_people, 25), 1), 100)
  );
  if v_urgent then
    with rung as (
      insert into private.phone_alert_days as x (organisation_id, user_id, kind, day)
      select v_msg.organisation_id, u, 'urgent_outside', v_day
      from unnest(v_users) u where not u = any (v_awake)
      on conflict (organisation_id, user_id, kind, day) do update set times = x.times + 1
        where x.times < private.phone_alert_limit('urgent_outside_a_day')
      returning x.user_id
    )
    select coalesce(array_agg(g.user_id), '{}') into v_rung from rung g;
    v_users := array(select u from unnest(v_users) u where u = any (v_awake) or u = any (v_rung) order by u);
  end if;

  with claimed as (
    insert into private.chat_alerts as a (organisation_id, conversation_id, user_id, alerted_seq)
    select v_msg.organisation_id, v_msg.conversation_id, u, v_msg.seq from unnest(v_users) u
    on conflict (conversation_id, user_id) do update
      set alerted_seq = excluded.alerted_seq, alerted_at = excluded.alerted_at
      -- Asked again of the row as it is by now: a second run that waited for this one stops here.
      where a.alerted_seq < excluded.alerted_seq
        and (v_urgent or a.alerted_seq <= (
          select greatest(coalesce(max(r.read_seq), 0), max(s.from_seq) - 1)
          from public.chat_members s
          left join public.chat_reads r
            on r.conversation_id = s.conversation_id and r.user_id = s.user_id
          where s.conversation_id = a.conversation_id and s.user_id = a.user_id and s.left_at is null
        ))
    returning a.user_id
  )
  select coalesce(array_agg(c.user_id), '{}') into v_users from claimed c;

  -- A new statement, after any wait for another run: who left the chat or read it meanwhile is seen.
  return query
    select d.id, d.user_id, d.endpoint, d.p256dh, d.auth, d.owner_mark, d.app,
      coalesce(t.show_names, true), v_msg.conversation_id, v_chat.kind = 'direct',
      -- 14.3's groups take their name from the team, site, department or project.
      coalesce(v_chat.title,
        private.chat_group_title(v_msg.organisation_id, v_chat.kind, v_chat.source_id)),
      (select n.name from private.chat_names(v_msg.organisation_id, array[v_msg.sender_user_id]) n),
      v_urgent, private.phone_alert_company(v_msg.organisation_id, d.user_id)
    from private.phone_alert_devices_of(v_msg.organisation_id, v_users, p_key_id) d
    left join private.phone_alert_settings t
      on t.organisation_id = v_msg.organisation_id and t.user_id = d.user_id
    where d.user_id in (select r.user_id from private.chat_recipients(v_chat) r)
      and not exists (
        select 1 from public.chat_reads r
        where r.conversation_id = v_msg.conversation_id and r.user_id = d.user_id and r.read_seq >= v_msg.seq
      );
end;
$$;

-- Which company an alert is from, only for someone who works in more than one.
create function private.phone_alert_company(p_organisation_id uuid, p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select o.name from public.organisations o
  where o.id = p_organisation_id
    and (select count(*) from public.memberships m where m.user_id = p_user_id) > 1
$$;

revoke all on function private.phone_alert_company(uuid, uuid) from public, anon, authenticated;

-- The same for one plain alert a day of a fixed kind, chat or no chat (slice ML.1). People outside
-- their hours aren't claimed, so a later call the same day reaches them once their hours begin.
create function private.phone_alert_claim(
  p_organisation_id uuid, p_user_ids uuid[], p_kind text, p_key_id text, p_people integer
)
returns table (
  device_id uuid, user_id uuid, endpoint text, p256dh text, auth text, owner_mark uuid, app text,
  company_name text
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_day date := private.org_today(p_organisation_id);
  v_users uuid[];
begin
  v_users := array(
    select distinct d.user_id
    from private.phone_alert_devices_of(p_organisation_id, p_user_ids, p_key_id) d
    where d.user_id in (select private.phone_alert_awake(p_organisation_id, p_user_ids))
      and not exists (
        select 1 from private.phone_alert_days x
        where x.organisation_id = p_organisation_id and x.user_id = d.user_id and x.kind = p_kind
          and x.day = v_day
      )
    order by d.user_id
    limit least(greatest(coalesce(p_people, 25), 1), 100)
  );
  return query
    with claimed as (
      insert into private.phone_alert_days as x (organisation_id, user_id, kind, day)
      select p_organisation_id, u, p_kind, v_day from unnest(v_users) u
      on conflict do nothing
      returning x.user_id
    )
    select d.id, d.user_id, d.endpoint, d.p256dh, d.auth, d.owner_mark, d.app,
      private.phone_alert_company(p_organisation_id, d.user_id)
    from claimed c
    cross join lateral private.phone_alert_devices_of(p_organisation_id, array[c.user_id], p_key_id) d;
end;
$$;

-- What came of it: devices the push service no longer knows go, and someone whose every device
-- failed may be alerted at the next message, or at the next call for a plain alert. Once, at the end
-- of a run: earlier, and the same run would find them again.
create function private.phone_alert_result(
  p_gone uuid[], p_failed uuid[], p_message_id uuid, p_organisation_id uuid, p_kind text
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
  where x.organisation_id = p_organisation_id and x.kind = p_kind and x.user_id = any (p_failed)
    and x.day = private.org_today(p_organisation_id) and x.kind <> 'urgent_outside';
end;
$$;

-- Daily: devices whose sign-in ended, whose person may have none now, or that nobody opened the app
-- on for 90 days; the choices of people who left; and what was noted about alerts long past. Nothing
-- goes while Metalira holds the company: that may be lifted.
create function private.phone_alert_tidy()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_gone integer;
begin
  delete from private.phone_alert_devices d
  where d.seen_at < clock_timestamp() - interval '90 days'
    or not exists (
      select 1 from auth.sessions s
      where s.id = d.session_id and s.user_id = d.user_id
        and (s.not_after is null or s.not_after > clock_timestamp())
    )
    or (private.company_hold(d.organisation_id) is null and not exists (
      select 1 from private.phone_alert_people(d.organisation_id, array[d.user_id]) p
      where p.is_manager = (d.app = 'app')
    ));
  get diagnostics v_gone = row_count;
  delete from private.phone_alert_settings s
  where private.company_hold(s.organisation_id) is null
    and not exists (select 1 from private.phone_alert_people(s.organisation_id, array[s.user_id]));
  delete from private.chat_alerts a where a.alerted_at < clock_timestamp() - interval '90 days';
  delete from private.phone_alert_days x where x.day < (clock_timestamp() - interval '7 days')::date;
  return v_gone;
end;
$$;

-- A person's own copy of their data (9.2) says whether they had alerts on, as a summary: the address
-- and keys are secrets of the device, not something to read. Only in a copy begun for this person.
create function private.data_export_worker_alerts(p_export_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_export public.data_exports := private.data_export_mine(p_export_id, 'worker');
begin
  return (
    select jsonb_build_object('devices', count(*), 'first_on', min(d.created_at), 'last_used', max(d.seen_at),
      'show_names', (
        select coalesce(bool_and(s.show_names), true) from private.phone_alert_settings s
        where s.organisation_id = v_export.organisation_id and s.user_id in (
          select m.user_id from public.memberships m
          where m.organisation_id = v_export.organisation_id and m.worker_id = v_export.worker_id)))
    from private.phone_alert_devices d
    where d.organisation_id = v_export.organisation_id and d.user_id in (
      select m.user_id from public.memberships m
      where m.organisation_id = v_export.organisation_id and m.worker_id = v_export.worker_id)
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Public wrappers
-- ---------------------------------------------------------------------------------------------

create function public.phone_alert_state(
  p_organisation_id uuid, p_key_id text, p_endpoint text default null
)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.phone_alert_state(p_organisation_id, p_key_id, p_endpoint) $$;

create function public.phone_alert_save(
  p_organisation_id uuid, p_app text, p_endpoint text, p_p256dh text, p_auth text, p_key_id text
)
returns uuid language sql volatile security invoker set search_path = ''
as $$ select private.phone_alert_save(p_organisation_id, p_app, p_endpoint, p_p256dh, p_auth, p_key_id) $$;

create function public.phone_alert_forget(p_organisation_id uuid, p_endpoint text default null)
returns integer language sql volatile security invoker set search_path = ''
as $$ select private.phone_alert_forget(p_organisation_id, p_endpoint) $$;

create function public.phone_alert_choose(
  p_organisation_id uuid, p_show_names boolean, p_from time default null, p_to time default null,
  p_days smallint[] default null
)
returns void language sql volatile security invoker set search_path = ''
as $$ select private.phone_alert_choose(p_organisation_id, p_show_names, p_from, p_to, p_days) $$;

create function public.set_alert_work_hours(p_organisation_id uuid, p_from time, p_to time)
returns void language sql volatile security invoker set search_path = ''
as $$ select private.set_alert_work_hours(p_organisation_id, p_from, p_to) $$;

create function public.chat_send_urgent(
  p_organisation_id uuid, p_conversation_id uuid, p_client_key uuid, p_body text
)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.chat_send_urgent(p_organisation_id, p_conversation_id, p_client_key, p_body) $$;

create function public.chat_urgent_seqs(
  p_organisation_id uuid, p_conversation_id uuid, p_before_seq bigint default null,
  p_after_seq bigint default null
)
returns setof bigint language sql stable security invoker set search_path = ''
as $$ select private.chat_urgent_seqs(p_organisation_id, p_conversation_id, p_before_seq, p_after_seq) $$;

create function public.phone_alert_claim_chat(p_message_id uuid, p_key_id text, p_people integer default 25)
returns table (
  device_id uuid, user_id uuid, endpoint text, p256dh text, auth text, owner_mark uuid, app text,
  show_names boolean, conversation_id uuid, direct boolean, chat_title text, sender_name text,
  urgent boolean, company_name text
)
language sql volatile security invoker set search_path = ''
as $$ select * from private.phone_alert_claim_chat(p_message_id, p_key_id, p_people) $$;

create function public.phone_alert_claim(
  p_organisation_id uuid, p_user_ids uuid[], p_kind text, p_key_id text, p_people integer default 25
)
returns table (
  device_id uuid, user_id uuid, endpoint text, p256dh text, auth text, owner_mark uuid, app text,
  company_name text
)
language sql volatile security invoker set search_path = ''
as $$ select * from private.phone_alert_claim(p_organisation_id, p_user_ids, p_kind, p_key_id, p_people) $$;

create function public.phone_alert_result(
  p_gone uuid[], p_failed uuid[], p_message_id uuid default null, p_organisation_id uuid default null,
  p_kind text default null
)
returns void language sql volatile security invoker set search_path = ''
as $$ select private.phone_alert_result(p_gone, p_failed, p_message_id, p_organisation_id, p_kind) $$;

create function public.data_export_worker_alerts(p_export_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.data_export_worker_alerts(p_export_id) $$;

create function public.phone_alert_tidy()
returns integer language sql volatile security invoker set search_path = ''
as $$ select private.phone_alert_tidy() $$;

do $$
declare
  v_fn record;
begin
  for v_fn in
    select p.oid::regprocedure as sig, p.proname in (
      'phone_alert_claim_chat', 'phone_alert_claim', 'phone_alert_result', 'phone_alert_tidy') as server
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.proname in (
      'phone_alert_state', 'phone_alert_save', 'phone_alert_forget', 'phone_alert_choose',
      'set_alert_work_hours', 'chat_send_urgent', 'chat_urgent_seqs', 'data_export_worker_alerts',
      'phone_alert_claim_chat', 'phone_alert_claim', 'phone_alert_result', 'phone_alert_tidy')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn.sig);
    execute format('grant execute on function %s to %I', v_fn.sig,
      case when v_fn.server then 'service_role' else 'authenticated' end);
  end loop;
end;
$$;
