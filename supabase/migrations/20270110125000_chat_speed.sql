-- Slice 14.7: what the load test found slow (docs/PHASE_14.md "14.7 load test"). No rule changes: every function
-- answers as before, for the same people, with the same rights.
--
-- 1. private.chat_company_state, chat_people, chat_names and chat_group_places are asked several times in every
--    chat request. As SQL functions they were planned again each time, which took longer than running them.
--    In PL/pgSQL a connection keeps their plans. chat_people and chat_group_places have one plan for named
--    people and one for the whole company, made from one text here so that they can't differ.
-- 2. private.brief_shift_days read a site's whole published rota again for every shift on it. It now reads each
--    rota once. The morning brief's alerts ask it for a whole company at a time.
-- 3. private.phone_alert_claim_briefs looked for each person's devices by themselves, about 2 ms for each of
--    everyone who could be told, in every round of 100. It now asks once a company. Restated from ML.2; the
--    lines marked "14.7" are the change.

do $$
declare
  v_fn regprocedure;
  v_head text;
  v_body text;
  v_some text;
  v_all text;
begin
  -- Asked with no list or one person: 'p_user_ids is null' and 'p_user_id is null' are settled first.
  foreach v_fn in array array[
    'private.chat_people(uuid, uuid[])'::regprocedure,
    'private.chat_group_places(uuid, uuid, text, uuid, boolean)'::regprocedure
  ] loop
    select p.prosrc into v_body from pg_proc p where p.oid = v_fn;
    v_all := regexp_replace(regexp_replace(v_body, 'p_user_ids? is null', 'true', 'g'), 'p_user_ids? is not null', 'false', 'g');
    v_some := regexp_replace(regexp_replace(v_body, 'p_user_ids? is null', 'false', 'g'), 'p_user_ids? is not null', 'true', 'g');
    if v_all = v_body or v_all ~ 'p_user_ids? is' or v_some ~ 'p_user_ids? is' then
      raise exception 'Expected the question about whom in %', v_fn;
    end if;
    v_head := pg_get_functiondef(v_fn);
    v_head := left(v_head, strpos(v_head, 'AS $function$') - 1);
    execute replace(v_head, 'LANGUAGE sql', 'LANGUAGE plpgsql') || format(
      E'AS $function$\n#variable_conflict use_column\nbegin\n  if %s is null then\n    return query%s;\n  else\n    return query%s;\n  end if;\nend;\n$function$',
      case when v_fn = 'private.chat_people(uuid, uuid[])'::regprocedure then 'p_user_ids' else 'p_user_id' end,
      rtrim(v_all, E' \n'), rtrim(v_some, E' \n'));
  end loop;
  -- Asked one way only.
  v_fn := 'private.chat_names(uuid, uuid[])'::regprocedure;
  select p.prosrc into v_body from pg_proc p where p.oid = v_fn;
  v_head := pg_get_functiondef(v_fn);
  execute replace(left(v_head, strpos(v_head, 'AS $function$') - 1), 'LANGUAGE sql', 'LANGUAGE plpgsql')
    || format(E'AS $function$\n#variable_conflict use_column\nbegin\n  return query%s;\nend;\n$function$', rtrim(v_body, E' \n'));
  v_fn := 'private.chat_company_state(uuid)'::regprocedure;
  select p.prosrc into v_body from pg_proc p where p.oid = v_fn;
  v_head := pg_get_functiondef(v_fn);
  execute replace(left(v_head, strpos(v_head, 'AS $function$') - 1), 'LANGUAGE sql', 'LANGUAGE plpgsql')
    || format(E'AS $function$\nbegin\n  return (%s);\nend;\n$function$', rtrim(v_body, E' \n'));
end;
$$;

create or replace function private.brief_shift_days(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_to date
)
returns table (worker_id uuid, day date)
language sql
stable
security definer
set search_path = ''
as $$
  with given as materialized (
    select a.id, a.worker_id, a.shift_date, a.site_id,
      a.shift_date - (extract(isodow from a.shift_date)::integer - 1) as week_start
    from public.shift_assignments a
    join public.shifts s on s.organisation_id = a.organisation_id and s.id = a.shift_id
    where a.organisation_id = p_organisation_id and a.worker_id = any (p_worker_ids)
      and a.shift_date between p_from and p_to
      and a.status = 'assigned' and s.status = 'open'
      and private.org_shifts_enabled(p_organisation_id)
  ),
  -- The newest published rota of each site and week, read once.
  published as materialized (
    select w.site_id, w.week_start, x ->> 'a' as assignment_id
    from (select distinct g.site_id, g.week_start from given g) w
    cross join lateral (
      select rp.snapshot
      from public.roster_publications rp
      where rp.organisation_id = p_organisation_id and rp.site_id = w.site_id and rp.week_start = w.week_start
      order by rp.version desc
      limit 1
    ) latest
    cross join lateral jsonb_array_elements(latest.snapshot) x
  )
  select distinct g.worker_id, g.shift_date
  from given g
  where (g.site_id, g.week_start, g.id::text) in (
    select p.site_id, p.week_start, p.assignment_id from published p)
$$;

create or replace function private.phone_alert_claim_briefs(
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
    -- 14.7: the devices of a whole company at once, not of one person at a time.
    select w.org, w.day, r.user_id
    from waiting w
    cross join lateral (
      select b.user_id
      from private.briefs_ready_on(w.org, w.day, array(
        select a from private.phone_alert_awake(w.org, w.users, p_at) a
      )) b
      join private.phone_alert_devices_of(w.org, w.users, p_key_id) d on d.user_id = b.user_id
      group by b.user_id
    ) r
  ),
  chosen as (
    select m.org, m.day, m.user_id
    from (
      select y.*, row_number() over (partition by y.org order by y.user_id) + (
        select count(*) from private.phone_alert_days x
        where x.organisation_id = y.org and x.kind = 'morning_brief' and x.day = y.day) as turn
      from may y
    ) m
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
  from (select x.organisation_id, array_agg(x.user_id) as users from claimed x group by 1) c -- 14.7
  cross join lateral private.phone_alert_devices_of(c.organisation_id, c.users, p_key_id) d
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Live signals only to people who have chat open
-- ---------------------------------------------------------------------------------------------

-- An open screen reads its chat list when it opens, when it comes back in sight and every 2 minutes. Whoever
-- hasn't for 10 minutes has none: a signal to them is read by nobody, and uses up the day's (14.7's caps).
-- Shown to nobody, and gone after a day.
create table private.chat_people_here (
  organisation_id uuid not null references public.organisations (id),
  user_id uuid not null,
  seen_at timestamptz not null default clock_timestamp(),
  constraint chat_people_here_pkey primary key (organisation_id, user_id)
);
create index chat_people_here_seen_idx on private.chat_people_here (seen_at);
comment on table private.chat_people_here is
  'Slice 14.7: when each login last read its chat list, to the nearest 5 minutes. Only for whom to send a live signal; shown to nobody, kept a day.';
revoke all on table private.chat_people_here from public, anon, authenticated, service_role;
alter table private.chat_people_here enable row level security;

create function private.chat_note_here(p_organisation_id uuid, p_uid uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into private.chat_people_here as h (organisation_id, user_id)
  values (p_organisation_id, p_uid)
  on conflict (organisation_id, user_id) do update set seen_at = excluded.seen_at
    where h.seen_at < excluded.seen_at - interval '5 minutes'
$$;
revoke all on function private.chat_note_here(uuid, uuid) from public, anon, authenticated;

-- Of these people, those with chat open, and p_always whoever has. Who may read what is
-- private.chat_recipients', as before.
create function private.chat_here(p_organisation_id uuid, p_user_ids uuid[], p_always uuid[] default '{}')
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select array(
    select h.user_id from private.chat_people_here h
    where h.organisation_id = p_organisation_id and h.user_id = any (p_user_ids)
      and h.seen_at > clock_timestamp() - interval '10 minutes'
    union
    select u from unnest(p_user_ids) u where u = any (p_always))
$$;
revoke all on function private.chat_here(uuid, uuid[], uuid[]) from public, anon, authenticated;

-- One line each in 14.4a's list and in 14.7's signals and reactions. Refused if its place isn't there once.
do $$
declare
  v_change record;
  v_body text;
begin
  -- Each line goes before its place, but for chat_signal's, which follows it.
  for v_change in select * from (values
    ('private.chat_list(uuid, timestamptz, uuid, integer)'::regprocedure,
     E'  perform private.chat_settle_mine(p_organisation_id, v_uid);',
     E'  perform private.chat_note_here(p_organisation_id, v_uid); -- 14.7\n'),
    ('private.chat_signal(uuid, uuid, uuid[])'::regprocedure,
     E'    select a.user_id from private.chat_people(p_organisation_id, p_also) a\n  );\n',
     -- Someone just taken out (p_also) is always told: their screen has to close.
     E'  v_people := private.chat_here(p_organisation_id, v_people, p_also); -- 14.7: whose app is open\n'),
    ('private.chat_react(uuid, uuid, text)'::regprocedure,
     E'    -- In a large chat only the writer is told',
     E'    v_people := private.chat_here(p_organisation_id, v_people); -- 14.7: whose app is open\n')
  ) t (fn, before, line) loop
    v_body := pg_get_functiondef(v_change.fn);
    if length(v_body) - length(replace(v_body, v_change.before, '')) <> length(v_change.before) then
      raise exception 'Expected one place to change in %', v_change.fn;
    end if;
    execute replace(v_body, v_change.before,
      case when v_change.fn = 'private.chat_signal(uuid, uuid, uuid[])'::regprocedure
        then v_change.before || v_change.line else v_change.line || v_change.before end);
  end loop;
end;
$$;

select cron.schedule('chat-people-here', '50 1 * * *',
  $$delete from private.chat_people_here where seen_at < now() - interval '1 day'$$);
