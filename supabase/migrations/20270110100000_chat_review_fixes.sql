-- Slice 14.7: the whole-phase security review's fixes (docs/PHASE_14.md "14.7 review fixes").
--
-- 1. Live signals. Each is a row Supabase keeps for 3 days in the database every customer shares (500 MB on
--    the free plan, which then stops writing; about 410 bytes each). private.chat_may_tell counts them:
--    10,000 a login a day, 15,000 a company, 30,000 for every customer together: 37 MB
--    at most, and inside the 2 million Realtime messages a month even when every one is received. Past that nothing is
--    lost but speed: an open screen reads by itself every 2 minutes. A reaction, an edit or a removal
--    tells a chat at most once in 10 seconds a person. 300 reaction changes a person a day.
-- 2. Someone blocked can't reach the other through a small group: neither makes one with the other in it, nor
--    adds them to one.
-- 3. The morning brief's switch: 20 changes an hour.
-- 4. Files opened: 300 MB a login a day.
-- 5. A report keeps the file of the message reported as long as itself; the files around it 30 days after it is
--    closed, or 90 days when it stays open, and at most 100 MB a company, apart from its own room.
-- 6. Every company in its trial together: 100 MB of chat files.
-- 7. What leavers leave: their empty one-to-one chats, blocks and readings of the notice.
-- 8. What messages take of the database: 1 MB a login and 10 MB a company a day, every version counted.
--
-- Restated with the lines marked "14.7": private.chat_limits, chat_react (from 20270109110000), chat_signal (from
-- 20270107100000), chat_add_members (from 20270103100000), chat_files_open, chat_file_bytes, chat_file_start,
-- set_chat_file_limits, chat_files_health (from 20270108140000), set_my_morning_brief (from 20270108120000),
-- chat_signal_people, chat_send_urgent (from 20270109110000), chat_create_group, chat_file_held, chat_report_open, chat_expired_guard, chat_tidy_step and
-- chat_tidy (from 20270109120000). Patched, a line or two each: chat_send, chat_edit_message, chat_remove_message,
-- chat_settle_stays, set_company_chat.
--
-- Refusals: MLFIB opened too much today; MLMB2 the brief switched too often; MLCHV reactions, today's most; MLCHW words, today's
-- most; MLCHX chat switched too often today.

create or replace function private.chat_limits()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'message_chars', 4000,
    'messages_a_minute', 20,
    'messages_a_day', 1000,
    'new_chats_an_hour', 20,
    'people_added_an_hour', 500,
    'group_people', 100,
    'group_name_chars', 80,
    'edit_minutes', 15,
    -- 14.4a
    'file_bytes', 10485760,
    'small_photo_bytes', 65536,
    'voice_seconds', 300,
    'files_a_day', 100,
    'file_bytes_a_day', 52428800,
    'files_unfinished', 10,
    'company_files_unfinished', 20,
    'trial_files_unfinished', 5,
    'all_files_unfinished', 40,
    'company_files_a_day', 1000,
    'removed_file_days', 7,
    -- 14.4b
    'mentions_a_message', 20,
    'worker_mentions_a_message', 5,
    'everyone_a_day', 5,
    'reactions_a_minute', 30,
    'reaction_signal_people', 25,
    -- 14.7
    'reactions_a_day', 300,
    'signal_pause_seconds', 10,
    'file_bytes_opened_a_day', 314572800,
    'word_bytes_a_day', 1048576,
    'company_word_bytes_a_day', 10485760,
    'message_row_bytes', 500,
    'chat_switches_a_day', 20
  )
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. Signals
-- ---------------------------------------------------------------------------------------------

-- How many a login caused today in a company. The app's own job is the login of zeros. No foreign key, for
-- that one; chat_tidy deletes old rows.
create table private.chat_signal_days (
  organisation_id uuid not null references public.organisations (id),
  user_id uuid not null,
  day date not null,
  sent integer not null,
  constraint chat_signal_days_pkey primary key (user_id, organisation_id)
);
create index chat_signal_days_day_idx on private.chat_signal_days (day);
comment on table private.chat_signal_days is
  'Slice 14.7: live chat signals a login caused on its latest day. Counts only: never to whom or in which chat.';

-- When a person's reaction or edit last told a chat, and when a removal did: a message taken back never waits
-- for the edit before it.
create table private.chat_signal_pauses (
  organisation_id uuid not null references public.organisations (id),
  conversation_id uuid not null,
  user_id uuid not null,
  removal boolean not null,
  told_at timestamptz not null,
  constraint chat_signal_pauses_pkey primary key (conversation_id, user_id, removal),
  constraint chat_signal_pauses_chat_fkey foreign key (organisation_id, conversation_id)
    references public.chat_conversations (organisation_id, id) on delete cascade
);

create table private.chat_file_opens (
  user_id uuid primary key,
  day date not null,
  bytes bigint not null
);
comment on table private.chat_file_opens is
  'Slice 14.7: bytes of chat files a login was given addresses for on its latest day. Never which files.';

create table private.chat_word_days (
  organisation_id uuid not null references public.organisations (id),
  user_id uuid not null,
  day date not null,
  bytes bigint not null,
  constraint chat_word_days_pkey primary key (user_id, organisation_id)
);
create index chat_word_days_day_idx on private.chat_word_days (day);
comment on table private.chat_word_days is
  'Slice 14.7: bytes of messages, every version, a login stored on its latest day in a company. Never which words.';

alter table private.chat_word_days enable row level security;
alter table private.chat_signal_days enable row level security;
alter table private.chat_signal_pauses enable row level security;
alter table private.chat_file_opens enable row level security;
revoke all on table private.chat_signal_days, private.chat_signal_pauses, private.chat_file_opens,
  private.chat_word_days from public, anon, authenticated, service_role;

create function private.chat_signal_most(p_name text)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.value::integer from private.settings s where s.key = 'chat_signals_' || p_name),
    case p_name when 'person' then 10000 when 'company' then 15000 when 'everyone' then 30000
      when 'database_mb' then 500 end)
$$;

revoke all on function private.chat_signal_most(text) from public, anon, authenticated;

-- One line in the SQL editor, the day the plan has more room (docs/OPERATIONS.md).
create function private.set_chat_signal_limits(p_person integer, p_company integer, p_everyone integer, p_database_mb integer default null)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_person is null or p_company is null or p_everyone is null or least(p_person, p_company) < 0
    or greatest(p_person, p_company) > p_everyone or p_database_mb < 1 then
    raise exception 'Give three numbers of signals a day: one login, one company, and everyone together (the largest), then if you want the plan''s database size in MB.'
      using errcode = '22023';
  end if;
  insert into private.settings (key, value)
  values ('chat_signals_person', p_person::text), ('chat_signals_company', p_company::text),
    ('chat_signals_everyone', p_everyone::text)
  on conflict (key) do update set value = excluded.value;
  if p_database_mb is not null then
    insert into private.settings (key, value) values ('chat_signals_database_mb', p_database_mb::text)
    on conflict (key) do update set value = excluded.value;
  end if;
end;
$$;

revoke all on function private.set_chat_signal_limits(integer, integer, integer, integer)
  from public, anon, authenticated, service_role;

-- Whether this many more signals may go today, and counts them. False: the screens read by themselves.
-- p_always: for someone whose access ended, so their open screens close: counted, never held back.
create function private.chat_may_tell(p_organisation_id uuid, p_rows bigint, p_always boolean default false)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_nobody constant uuid := '00000000-0000-0000-0000-000000000000';
  v_uid uuid := coalesce(private.session_uid(), v_nobody);
  v_day date := (clock_timestamp() at time zone 'UTC')::date;
  v_own bigint;
  v_company bigint;
  v_all bigint;
begin
  if p_rows < 1 then
    return false;
  end if;
  -- Adds up the few who wrote today: no row every company would wait for. Two at once can pass a limit by
  -- what each of them sends, no more.
  if not p_always then
    select coalesce(sum(d.sent) filter (where d.user_id = v_uid), 0),
      coalesce(sum(d.sent) filter (where d.organisation_id = p_organisation_id), 0), coalesce(sum(d.sent), 0)
    into v_own, v_company, v_all
    from private.chat_signal_days d where d.day = v_day;
    if (v_uid <> v_nobody and v_own + p_rows > private.chat_signal_most('person'))
      or v_company + p_rows > private.chat_signal_most('company')
      or v_all + p_rows > private.chat_signal_most('everyone') then
      return false;
    end if;
  end if;
  -- Never waits: two at once of one login (or of the app's job) could each hold what the other needs. The
  -- second isn't counted. Sends of one login come one at a time anyway.
  if pg_try_advisory_xact_lock(hashtextextended('chat_signals:' || v_uid::text || p_organisation_id::text, 0)) then
    insert into private.chat_signal_days as d (organisation_id, user_id, day, sent)
    values (p_organisation_id, v_uid, v_day, p_rows)
    on conflict (user_id, organisation_id) do update
    set day = excluded.day, sent = case when d.day = excluded.day then d.sent else 0 end + excluded.sent;
  end if;
  return true;
end;
$$;

revoke all on function private.chat_may_tell(uuid, bigint, boolean) from public, anon, authenticated;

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
  v_people uuid[]; -- 14.7
begin
  v_people := array(
    -- 14.3: private.chat_recipients decides.
    select r as user_id from private.chat_recipients(p_organisation_id, p_conversation_id) r
    union
    select a.user_id from private.chat_people(p_organisation_id, p_also) a
  );
  if not private.chat_may_tell(p_organisation_id, cardinality(v_people)) then
    -- Someone just taken out is told all the same.
    v_people := array(select a.user_id from private.chat_people(p_organisation_id, p_also) a);
    perform private.chat_may_tell(p_organisation_id, cardinality(v_people), true);
  end if;
  perform realtime.send(
    jsonb_build_object('conversation_id', p_conversation_id), 'chat', 'chat:' || u::text, true)
  from unnest(v_people) u;
end;
$$;

-- For a change with no new message: a reaction, an edit, a removal. At most once in 10 seconds a person in
-- each chat, a removal apart from the others; what comes in between shows at the screens' next read, 2 minutes later at most.
create function private.chat_may_tell_change(p_organisation_id uuid, p_conversation_id uuid, p_removal boolean)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  insert into private.chat_signal_pauses as p (organisation_id, conversation_id, user_id, removal, told_at)
  values (p_organisation_id, p_conversation_id, private.session_uid(), p_removal, clock_timestamp())
  on conflict (conversation_id, user_id, removal) do update set told_at = excluded.told_at
  where p.told_at < clock_timestamp() - make_interval(secs => private.chat_limit('signal_pause_seconds'));
  return found;
end;
$$;

revoke all on function private.chat_may_tell_change(uuid, uuid, boolean) from public, anon, authenticated;

create function private.chat_signal_change(p_organisation_id uuid, p_conversation_id uuid, p_removal boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if private.chat_may_tell_change(p_organisation_id, p_conversation_id, p_removal) then
    perform private.chat_signal(p_organisation_id, p_conversation_id);
  end if;
end;
$$;

revoke all on function private.chat_signal_change(uuid, uuid, boolean) from public, anon, authenticated;

create or replace function private.chat_signal_people(p_organisation_id uuid, p_user_ids uuid[])
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_people uuid[]; -- 14.7
begin
  v_people := array(select u from unnest(p_user_ids) u
  -- Only those who have ever been in a chat here have a screen that shows one.
  where exists (
    select 1 from public.chat_members s where s.organisation_id = p_organisation_id and s.user_id = u));
  perform private.chat_may_tell(p_organisation_id, cardinality(v_people), true);
  perform realtime.send(jsonb_build_object('conversation_id', null), 'chat', 'chat:' || u::text, true)
  from unnest(v_people) u;
end;
$$;

-- What a message, or a new version of one, takes: its words and about 500 bytes for its row and indexes. Kept
-- 12 months in the database every customer shares, so a login and a company have a day's end.
create function private.chat_count_words(p_organisation_id uuid, p_uid uuid, p_body text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_day date := (clock_timestamp() at time zone 'UTC')::date;
  v_bytes bigint := coalesce(octet_length(p_body), 0) + private.chat_limit('message_row_bytes');
  v_own bigint;
  v_company bigint;
begin
  select coalesce(sum(d.bytes) filter (where d.user_id = p_uid), 0),
    coalesce(sum(d.bytes) filter (where d.organisation_id = p_organisation_id), 0)
  into v_own, v_company
  from private.chat_word_days d
  where d.day = v_day and (d.user_id = p_uid or d.organisation_id = p_organisation_id);
  if v_own + v_bytes > private.chat_limit('word_bytes_a_day')
    or v_company + v_bytes > private.chat_limit('company_word_bytes_a_day') then
    raise exception 'Team chat has taken all the words it can today.' using errcode = 'MLCHW';
  end if;
  -- The sender's lock is held, so their own count is right.
  insert into private.chat_word_days as d (organisation_id, user_id, day, bytes)
  values (p_organisation_id, p_uid, v_day, v_bytes)
  on conflict (user_id, organisation_id) do update
  set day = excluded.day, bytes = case when d.day = excluded.day then d.bytes else 0 end + excluded.bytes;
end;
$$;

revoke all on function private.chat_count_words(uuid, uuid, text) from public, anon, authenticated;

-- A line or two in one place each, so the rest of these stays as its own slice wrote it.
do $$
declare
  v_patch record;
  v_def text;
begin
  for v_patch in select * from (values
    ('private.chat_edit_message(uuid, uuid, text, uuid[], boolean)',
      'private.chat_signal(p_organisation_id, v_msg.conversation_id);',
      'private.chat_signal_change(p_organisation_id, v_msg.conversation_id, false); -- 14.7'),
    ('private.chat_remove_message(uuid, uuid)',
      'private.chat_signal(p_organisation_id, v_msg.conversation_id);',
      'private.chat_signal_change(p_organisation_id, v_msg.conversation_id, true); -- 14.7'),
    ('private.chat_settle_stays(uuid, private.chat_place[], uuid)',
      E'jsonb_build_array(x.conversation_id, x.user_id)) into v_changed\n  from (select * from ended union all select * from started) x;',
      E'jsonb_build_array(x.conversation_id, x.user_id, x.gone)) into v_changed -- 14.7: whether they left\n'
        || '  from (select *, true as gone from ended union all select *, false from started) x;'),
    ('private.chat_settle_stays(uuid, private.chat_place[], uuid)',
      'where (x ->> 1)::uuid in (select p.user_id from private.chat_people(p_organisation_id) p);',
      E'where (x ->> 1)::uuid in (select p.user_id from private.chat_people(p_organisation_id) p)\n'
        || E'    -- 14.7: whoever left is told whatever the day''s count.\n'
        || E'    and case when (x ->> 2)::boolean then (select private.chat_may_tell(p_organisation_id, (\n'
        || E'        select count(*) from jsonb_array_elements(v_changed) y where (y ->> 2)::boolean), true))\n'
        || E'      else (select private.chat_may_tell(p_organisation_id, (\n'
        || E'        select count(*) from jsonb_array_elements(v_changed) y where not (y ->> 2)::boolean))) end;'),
    ('private.chat_send(uuid, uuid, uuid, text, boolean, bigint, uuid[], boolean)',
      'perform private.chat_check_pace(v_uid);',
      E'perform private.chat_check_pace(v_uid);\n  perform private.chat_count_words(p_organisation_id, v_uid, v_body); -- 14.7'),
    ('private.chat_edit_message(uuid, uuid, text, uuid[], boolean)',
      'perform private.chat_check_pace(v_uid);',
      E'perform private.chat_check_pace(v_uid);\n  perform private.chat_count_words(p_organisation_id, v_uid, v_body); -- 14.7'),
    -- Each change tells everyone it shuts out, so it has a day's end of its own.
    ('private.set_company_chat(uuid, text)',
      'v_before := array(select p.user_id from private.chat_people(p_organisation_id) p); -- 14.6',
      E'if (select count(*) from public.audit_log a where a.organisation_id = p_organisation_id\n'
        || E'      and a.action = ''company.chat_changed'' and a.at > clock_timestamp() - interval ''1 day'')\n'
        || E'    >= private.chat_limit(''chat_switches_a_day'') then -- 14.7\n'
        || E'    raise exception ''Team chat was switched many times today.'' using errcode = ''MLCHX'';\n  end if;\n'
        || '  v_before := array(select p.user_id from private.chat_people(p_organisation_id) p); -- 14.6')
  ) p (fn, was, now) loop
    v_def := pg_get_functiondef(v_patch.fn::regprocedure);
    if (length(v_def) - length(replace(v_def, v_patch.was, ''))) / length(v_patch.was) <> 1 then
      raise exception '% is not the definition expected', v_patch.fn;
    end if;
    execute replace(v_def, v_patch.was, v_patch.now);
  end loop;
end;
$$;

create or replace function private.chat_send_urgent(
  p_organisation_id uuid, p_conversation_id uuid, p_client_key uuid, p_body text, p_with_file boolean,
  p_reply_to bigint, p_mentions uuid[], p_everyone boolean -- 14.4b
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
  -- 14.7: before anything is stored or sent, holding the sender's lock so the count is right. One sent already
  -- is only told of again.
  perform private.chat_lock_sender(v_uid);
  if not exists (select 1 from public.chat_messages m where m.sender_user_id = v_uid and m.client_key = p_client_key)
    and ((select count(*) from private.chat_urgent u where u.sender_user_id = v_uid
      and u.created_at > clock_timestamp() - interval '1 hour') >= private.phone_alert_limit('urgent_an_hour')
    or (select count(*) from private.chat_urgent u where u.sender_user_id = v_uid
      and u.created_at > clock_timestamp() - interval '1 day') >= private.phone_alert_limit('urgent_a_day')) then
    raise exception 'You''ve sent many urgent messages. Send it without Urgent.' using errcode = 'MLAL4';
  end if;
  v_sent := private.chat_send(p_organisation_id, p_conversation_id, p_client_key, p_body, p_with_file, p_reply_to,
    p_mentions, p_everyone); -- 14.4b
  if (v_sent ->> 'repeated')::boolean then
    return v_sent;
  end if;
  insert into private.chat_urgent (message_id, organisation_id, conversation_id, seq, sender_user_id)
  values ((v_sent ->> 'id')::uuid, p_organisation_id, p_conversation_id, (v_sent ->> 'seq')::bigint, v_uid);
  perform private.chat_audit(p_organisation_id, 'chat.urgent_sent', jsonb_build_object('people', (
    select count(*) from private.chat_recipients(p_organisation_id, p_conversation_id) r where r <> v_uid
  )));
  return v_sent;
end;
$$;

alter table private.chat_reactions drop column signalled_at;
alter table private.chat_reaction_pace
  add column day date not null default (clock_timestamp() at time zone 'UTC')::date,
  add column day_changes integer not null default 1;

create or replace function private.chat_react(p_organisation_id uuid, p_message_id uuid, p_kind text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, true);
  v_msg public.chat_messages;
  v_chat public.chat_conversations;
  v_had private.chat_reactions;
  v_changes integer;
  v_day integer; -- 14.7
  v_people uuid[];
begin
  if p_kind is not null and p_kind not in ('ok', 'done', 'thanks', 'funny', 'sorry') then
    raise exception 'That isn''t a reaction.' using errcode = '22023';
  end if;
  perform private.chat_lock_sender(v_uid);
  select m.* into v_msg from public.chat_messages m
  where m.organisation_id = p_organisation_id and m.id = p_message_id;
  if v_msg.id is null
    or v_msg.seq < (private.chat_stay(p_organisation_id, v_msg.conversation_id, v_uid)).from_seq then
    raise exception 'That message isn''t there for you.' using errcode = 'MLCH4';
  end if;
  if v_msg.removed_at is not null then
    raise exception 'That message was removed, so nobody can react to it.' using errcode = 'MLCHT';
  end if;
  select c.* into v_chat from public.chat_conversations c where c.id = v_msg.conversation_id;
  if v_chat.source_id is null then
    perform private.chat_assert_open(v_chat);
  end if;
  select r.* into v_had from private.chat_reactions r where r.message_id = v_msg.id and r.user_id = v_uid;
  if v_had.kind is not distinct from p_kind then
    return false;
  end if;

  insert into private.chat_reaction_pace as p (organisation_id, user_id)
  values (p_organisation_id, v_uid)
  on conflict (organisation_id, user_id) do update
  set changes = case when p.begun_at > clock_timestamp() - interval '1 minute' then p.changes + 1 else 1 end,
    begun_at = case when p.begun_at > clock_timestamp() - interval '1 minute' then p.begun_at else clock_timestamp() end,
    day = excluded.day, day_changes = case when p.day = excluded.day then p.day_changes + 1 else 1 end -- 14.7
  returning p.changes, p.day_changes into v_changes, v_day;
  if v_changes > private.chat_limit('reactions_a_minute') then
    raise exception 'You''re changing reactions very fast. Wait a minute.' using errcode = 'MLCHS';
  end if;
  if v_day > private.chat_limit('reactions_a_day') then -- 14.7
    raise exception 'You''ve changed 300 reactions today.' using errcode = 'MLCHV';
  end if;

  insert into private.chat_reactions as r (organisation_id, message_id, user_id, kind)
  values (p_organisation_id, v_msg.id, v_uid, p_kind)
  on conflict (message_id, user_id) do update set kind = excluded.kind, changed_at = excluded.changed_at;
  -- 14.7: once in 10 seconds in each chat, whichever messages.
  if private.chat_may_tell_change(p_organisation_id, v_msg.conversation_id, false) then
    v_people := array(select private.chat_recipients(p_organisation_id, v_msg.conversation_id));
    -- In a large chat only the writer is told: 300 people answering a notice would send 90,000 signals.
    if cardinality(v_people) > private.chat_limit('reaction_signal_people') then
      v_people := array(select u from unnest(v_people) u where u = v_msg.sender_user_id);
    end if;
    v_people := array_remove(v_people, v_uid);
    if private.chat_may_tell(p_organisation_id, cardinality(v_people)) then
      perform realtime.send(
        jsonb_build_object('conversation_id', v_msg.conversation_id), 'chat', 'chat:' || u::text, true)
      from unnest(v_people) u;
    end if;
  end if;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. A block holds in small groups too
-- ---------------------------------------------------------------------------------------------

-- Whether one of these and the person asking have blocked each other. The refusal is the one for someone
-- they can't message, so it doesn't say that there is a block, or whose.
create function private.chat_assert_no_block(p_organisation_id uuid, p_uid uuid, p_user_ids uuid[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from unnest(p_user_ids) u where private.chat_blocked(p_organisation_id, p_uid, u)) then
    raise exception 'You can''t message this person.' using errcode = 'MLCH3';
  end if;
end;
$$;

revoke all on function private.chat_assert_no_block(uuid, uuid, uuid[]) from public, anon, authenticated;

create or replace function private.chat_create_group(p_organisation_id uuid, p_title text, p_user_ids uuid[])
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, true);
  v_title text := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'));
  v_users uuid[] := array(select distinct u from unnest(p_user_ids) u where u is not null and u <> v_uid);
  v_id uuid;
begin
  if not (select p.is_manager from private.chat_people(p_organisation_id, array[v_uid]) p) then
    raise exception 'Only managers make groups, and change who is in them.' using errcode = 'MLCHB';
  end if;
  if v_title = '' or char_length(v_title) > private.chat_limit('group_name_chars')
    or not private.chat_name_ok(v_title) -- 14.6
    or private.has_personal_number(v_title) then
    raise exception 'A group''s name is 1 to 80 plain characters, with no personal numbers.'
      using errcode = 'MLCHC';
  end if;
  if cardinality(v_users) < 1 or cardinality(v_users) + 1 > private.chat_limit('group_people') then
    raise exception 'A group has 2 to 100 people.' using errcode = 'MLCH9';
  end if;
  if (select count(*) from private.chat_reach(p_organisation_id, v_uid, v_users)) <> cardinality(v_users) then
    raise exception 'You can''t message this person.' using errcode = 'MLCH3';
  end if;
  perform private.chat_assert_no_block(p_organisation_id, v_uid, v_users); -- 14.7
  perform private.chat_lock_sender(v_uid);
  perform private.chat_check_new(v_uid, true, cardinality(v_users));
  insert into public.chat_conversations (organisation_id, kind, title, created_by)
  values (p_organisation_id, 'group', v_title, v_uid)
  returning id into v_id;
  insert into public.chat_members (organisation_id, conversation_id, user_id, from_seq, added_by)
  select p_organisation_id, v_id, u, 1, case when u <> v_uid then v_uid end
  from unnest(v_users || v_uid) u;
  perform private.chat_audit(p_organisation_id, 'chat.group_created',
    jsonb_build_object('people', cardinality(v_users) + 1));
  perform private.chat_signal(p_organisation_id, v_id);
  return v_id;
end;
$$;

create or replace function private.chat_add_members(p_organisation_id uuid, p_conversation_id uuid, p_user_ids uuid[])
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, true);
  v_chat public.chat_conversations;
  v_users uuid[];
  v_now integer;
begin
  perform private.chat_lock_sender(v_uid);
  v_chat := private.chat_group_for_change(p_organisation_id, p_conversation_id, v_uid);
  v_users := array(
    select distinct u from unnest(p_user_ids) u
    where u is not null and not exists (
      select 1 from public.chat_members c
      where c.conversation_id = p_conversation_id and c.user_id = u and c.left_at is null
    )
  );
  if cardinality(v_users) = 0 then
    return 0;
  end if;
  select count(*) into v_now from public.chat_members c
  where c.conversation_id = p_conversation_id and c.left_at is null;
  if v_now + cardinality(v_users) > private.chat_limit('group_people') then
    raise exception 'A group has 2 to 100 people.' using errcode = 'MLCH9';
  end if;
  if (select count(*) from private.chat_reach(p_organisation_id, v_uid, v_users)) <> cardinality(v_users) then
    raise exception 'You can''t message this person.' using errcode = 'MLCH3';
  end if;
  perform private.chat_assert_no_block(p_organisation_id, v_uid, v_users); -- 14.7
  perform private.chat_check_new(v_uid, false, cardinality(v_users));
  insert into public.chat_members (organisation_id, conversation_id, user_id, from_seq, added_by)
  select p_organisation_id, p_conversation_id, u, v_chat.last_seq + 1, v_uid from unnest(v_users) u;
  perform private.chat_audit(p_organisation_id, 'chat.people_added',
    jsonb_build_object('people', cardinality(v_users)));
  perform private.chat_signal(p_organisation_id, p_conversation_id);
  return cardinality(v_users);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. The morning brief's switch
-- ---------------------------------------------------------------------------------------------

alter table private.morning_brief_people
  add column changes integer not null default 0,
  add column changes_since timestamptz not null default clock_timestamp();

create or replace function private.set_my_morning_brief(p_organisation_id uuid, p_on boolean)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_was boolean;
  v_changes integer; -- 14.7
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
    -- 14.7: 20 changes an hour. A press that changes nothing isn't one.
    update private.morning_brief_people b set stopped = not p_on,
      changes = case when b.changes_since < clock_timestamp() - interval '1 hour' then 1 else b.changes + 1 end,
      changes_since = case when b.changes_since < clock_timestamp() - interval '1 hour'
        then clock_timestamp() else b.changes_since end
    where b.organisation_id = p_organisation_id and b.user_id = v_uid
    returning b.changes into v_changes;
    if v_changes > 20 then
      raise exception 'You''ve changed this many times this hour. Try again later.' using errcode = 'MLMB2';
    end if;
    -- Written here: private.log_audit_impl takes managers only, and a worker stops theirs too.
    insert into public.audit_log (organisation_id, actor_id, action, entity, after)
    values (p_organisation_id, v_uid,
      case when p_on then 'morning_brief.started' else 'morning_brief.stopped' end,
      'morning_brief_people', jsonb_build_object('on', p_on));
  end if;
  return p_on;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Files opened
-- ---------------------------------------------------------------------------------------------

drop function public.chat_files_open(uuid, uuid[]);
drop function private.chat_files_open(uuid, uuid[]);

create function private.chat_files_open(p_organisation_id uuid, p_file_ids uuid[], p_small boolean)
returns table (id uuid, key uuid, small_key uuid)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
  v_found private.chat_files[]; -- 14.7
  v_bytes bigint;
begin
  v_found := array(
    select f
    from public.chat_messages m
    -- The stays that are theirs now, as 14.3 reads them: a group the app made, only while they belong.
    join private.chat_stays_now(p_organisation_id, v_uid) c
      on c.conversation_id = m.conversation_id and c.from_seq <= m.seq
    join private.chat_files f on f.id = m.file_id
    where m.organisation_id = p_organisation_id and m.file_id = any (p_file_ids[1:50])
      and m.removed_at is null and f.removed_at is null and f.file_deleted_at is null);
  -- 14.7: what each address will take of the month's transfer, which every customer shares.
  select coalesce(sum(case when p_small then f.small_bytes else f.size_bytes end), 0) into v_bytes
  from unnest(v_found) f;
  if v_bytes > 0 then
    insert into private.chat_file_opens as o (user_id, day, bytes)
    values (v_uid, (clock_timestamp() at time zone 'UTC')::date, v_bytes)
    on conflict (user_id) do update
    set day = excluded.day, bytes = case when o.day = excluded.day then o.bytes else 0 end + excluded.bytes
    where case when o.day = excluded.day then o.bytes else 0 end + excluded.bytes
      <= private.chat_limit('file_bytes_opened_a_day');
    if not found then
      raise exception 'You''ve opened 300 MB of files today.' using errcode = 'MLFIB';
    end if;
  end if;
  return query select f.id, f.storage_key, f.small_key from unnest(v_found) f;
end;
$$;

create function public.chat_files_open(p_organisation_id uuid, p_file_ids uuid[], p_small boolean default false)
returns table (id uuid, key uuid, small_key uuid)
language sql volatile security invoker set search_path = ''
as $$ select * from private.chat_files_open(p_organisation_id, p_file_ids, coalesce(p_small, false)) $$;

revoke all on function private.chat_files_open(uuid, uuid[], boolean) from public, anon, service_role;
revoke all on function public.chat_files_open(uuid, uuid[], boolean) from public, anon, service_role;
grant execute on function private.chat_files_open(uuid, uuid[], boolean) to authenticated;
grant execute on function public.chat_files_open(uuid, uuid[], boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. Files a report keeps, and how much a company and all trials keep
-- ---------------------------------------------------------------------------------------------

-- The removed files reports keep in a company. The reported message's own, as long as the report. One
-- around it 30 days after the report is closed, or 90 days when it stays open, and only while they and the
-- reported ones are at most 100 MB together: the newest reports' first.
create function private.chat_files_held(p_organisation_id uuid)
returns table (file_id uuid, bytes bigint)
language sql
stable
security definer
set search_path = ''
as $$
  with kept as (
    select f.id, f.size_bytes::bigint + f.small_bytes as bytes, bool_or(c.reported) as reported,
      max(r.created_at) as at
    from private.chat_report_copies c
    join private.chat_reports r on r.id = c.report_id
    join private.chat_files f on f.id = c.file_id
    where c.organisation_id = p_organisation_id and not c.file_gone
      and f.removed_at is not null and f.file_deleted_at is null
      and (c.reported or case when r.closed_at is null then r.created_at > clock_timestamp() - interval '90 days'
        else r.closed_at > clock_timestamp() - interval '30 days' end)
    group by f.id
  )
  select x.id, x.bytes
  from (select k.*, sum(k.bytes) over (order by k.reported desc, k.at desc, k.id) as so_far from kept k) x
  where x.reported or x.so_far <= private.chat_file_mb('held', 100)
$$;

revoke all on function private.chat_files_held(uuid) from public, anon, authenticated;

create or replace function private.chat_file_held(p_file_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  -- 14.7
  select exists (
    select 1 from private.chat_files f
    cross join lateral private.chat_files_held(f.organisation_id) h
    where f.id = p_file_id and h.file_id = f.id
      and exists (select 1 from private.chat_report_copies c where c.file_id = p_file_id and not c.file_gone))
$$;

create or replace function private.chat_file_bytes(p_organisation_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select
    coalesce((select sum(f.size_bytes::bigint + f.small_bytes) from private.chat_files f
      where f.ready_at is not null and f.file_deleted_at is null
        and (p_organisation_id is null or f.organisation_id = p_organisation_id)), 0)::bigint
    -- 14.7: what reports keep has its own room, and takes none of the company's.
    -- Past that room they count again, and in a trial they always do.
    - case when p_organisation_id is null or (select c.trial from private.chat_file_ceilings(p_organisation_id) c) then 0
      else least(coalesce((select sum(h.bytes) from private.chat_files_held(p_organisation_id) h), 0),
        private.chat_file_mb('held', 100)) end::bigint
    + coalesce((select sum(case when f.ready_at is not null or f.expired_at is not null then coalesce((o.metadata ->> 'size')::bigint, 0)
          when p_organisation_id is null then private.chat_limit('file_bytes')
          else greatest(f.declared_bytes, coalesce((o.metadata ->> 'size')::bigint, 0)) end)
      from private.chat_files f
      cross join lateral private.chat_file_names(f.organisation_id, f.storage_key, f.small_key) n
      left join storage.objects o on o.bucket_id = 'chat-files' and o.name = n.holding
      where f.holding_cleared_at is null and f.file_deleted_at is null
        and (p_organisation_id is null or f.organisation_id = p_organisation_id)), 0)::bigint
$$;

-- What every company in its trial keeps together.
create function private.chat_trials_bytes()
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(private.chat_file_bytes(c.organisation_id)), 0)::bigint
  from public.company_subscriptions c
  where c.status = 'trialing'
    and exists (select 1 from private.chat_files f where f.organisation_id = c.organisation_id and f.file_deleted_at is null)
$$;

revoke all on function private.chat_trials_bytes() from public, anon, authenticated;

create or replace function private.chat_file_start(
  p_organisation_id uuid, p_conversation_id uuid, p_file_id uuid, p_kind text, p_ext text,
  p_name text, p_bytes integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, true);
  v_chat public.chat_conversations;
  v_file private.chat_files;
  v_day_files bigint;
  v_day_bytes bigint;
  v_going bigint;
  v_most record;
  v_again boolean := false;
begin
  if p_file_id is null then
    raise exception 'Choose the file again.' using errcode = 'MLFI6';
  end if;
  perform private.chat_stay(p_organisation_id, p_conversation_id, v_uid);
  select c.* into v_chat from public.chat_conversations c where c.id = p_conversation_id;
  perform private.chat_assert_open(v_chat);
  perform private.chat_lock_sender(v_uid);

  select f.* into v_file from private.chat_files f where f.id = p_file_id for update;
  if found then
    -- The same words whoever's it is.
    if v_file.uploader_user_id <> v_uid or v_file.organisation_id <> p_organisation_id
      or v_file.conversation_id <> p_conversation_id or v_file.kind is distinct from p_kind
      or v_file.file_ext is distinct from p_ext
      or v_file.file_deleted_at is not null or v_file.removed_at is not null then
      raise exception 'Choose the file again.' using errcode = 'MLFI6';
    end if;
    -- One let go after 3 hours is begun again below, where there must be room for it.
    v_again := v_file.expired_at is not null;
    if not v_again then
      if v_file.sent_at is null then
        update private.chat_files f set touched_at = clock_timestamp() where f.id = v_file.id;
      end if;
      return jsonb_build_object('state', case when v_file.ready_at is null then 'started' else 'ready' end,
        'key', v_file.storage_key);
    end if;
  end if;

  if private.chat_file_mime(p_kind, p_ext) is null
    or (p_kind = 'document') <> (p_name is not null) then
    raise exception 'That kind of file can''t be sent in a chat.' using errcode = 'MLFI1';
  end if;
  if p_bytes is null or p_bytes < 1 or p_bytes > private.chat_limit('file_bytes') then
    raise exception 'A file can be up to 10 MB.' using errcode = 'MLFI2';
  end if;
  select count(*), coalesce(sum(coalesce(f.size_bytes, f.declared_bytes)), 0),
    count(*) filter (where f.ready_at is null and f.file_deleted_at is null and f.expired_at is null)
  into v_day_files, v_day_bytes, v_going
  from private.chat_files f
  where f.uploader_user_id = v_uid and f.created_at > clock_timestamp() - interval '1 day';
  if v_going >= private.chat_limit('files_unfinished') then
    raise exception 'Wait for the files on their way to finish.' using errcode = 'MLFI8';
  end if;
  if not v_again and (v_day_files >= private.chat_limit('files_a_day')
    or v_day_bytes + p_bytes > private.chat_limit('file_bytes_a_day')) then
    raise exception 'You''ve reached today''s limit of files.' using errcode = 'MLFI3';
  end if;
  if not v_again and (select count(*) from private.chat_files f
      where f.organisation_id = p_organisation_id and f.created_at > clock_timestamp() - interval '1 day')
    >= private.chat_limit('company_files_a_day') then
    raise exception 'Your company has reached today''s limit of files.' using errcode = 'MLFI9';
  end if;

  -- One at a time for everyone from here, so two can't both take the last of the space.
  perform pg_advisory_xact_lock(hashtextextended('chat_files', 0));
  select * into v_most from private.chat_file_ceilings(p_organisation_id);
  if private.chat_files_going(p_organisation_id) >= private.chat_limit(
      case when v_most.trial then 'trial_files_unfinished' else 'company_files_unfinished' end)
    -- What an earlier try left is still being deleted.
    or (v_again and v_file.small_key is not null)
    or private.chat_files_going(null) >= private.chat_limit('all_files_unfinished') then
    raise exception 'Many files are on their way just now. Try again in a minute.' using errcode = 'MLFIA';
  end if;
  if private.chat_file_bytes(p_organisation_id) + p_bytes > v_most.company_bytes then
    raise exception 'Your company''s chat files are full.' using errcode = 'MLFI4';
  end if;
  -- 14.7: signing up many times makes no more room.
  if v_most.trial and private.chat_trials_bytes() + p_bytes > private.chat_file_mb('trials', 100) then
    raise exception 'Files can''t be sent just now. Messages still work.' using errcode = 'MLFI5';
  end if;
  -- This one too as the 10 MB its address takes.
  if private.chat_file_bytes(null) + private.chat_limit('file_bytes') > v_most.platform_bytes
    or private.all_file_bytes() + (private.chat_files_going(null) + 1) * private.chat_limit('file_bytes')
      > v_most.all_files_bytes then
    raise exception 'Files can''t be sent just now. Messages still work.' using errcode = 'MLFI5';
  end if;
  if v_again then
    update private.chat_files f set expired_at = null, holding_cleared_at = null,
      touched_at = clock_timestamp(), begun_at = clock_timestamp()
    where f.id = v_file.id;
    return jsonb_build_object('state', 'started', 'key', v_file.storage_key);
  end if;
  begin
    insert into private.chat_files (
      id, organisation_id, conversation_id, uploader_user_id, kind, file_ext, file_name, declared_bytes)
    values (p_file_id, p_organisation_id, p_conversation_id, v_uid, p_kind, p_ext, p_name, p_bytes)
    returning * into v_file;
  exception
    -- The refusal never repeats the name.
    when check_violation then
      raise exception 'That file''s name can''t be used.' using errcode = 'MLFI1';
    when unique_violation then
      raise exception 'Choose the file again.' using errcode = 'MLFI6';
  end;
  return jsonb_build_object('state', 'started', 'key', v_file.storage_key);
end;
$$;

drop function private.set_chat_file_limits(integer, integer, integer, integer);

create function private.set_chat_file_limits(
  p_platform_mb integer, p_company_mb integer, p_all_files_stop_mb integer, p_trial_company_mb integer,
  p_all_trials_mb integer default null, p_company_reports_mb integer default null -- 14.7: null leaves it
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_platform_mb is null or p_company_mb is null or p_all_files_stop_mb is null or p_trial_company_mb is null
    -- least() passes over the two that may be null.
    or least(p_platform_mb, p_company_mb, p_all_files_stop_mb, p_trial_company_mb, p_all_trials_mb, p_company_reports_mb) < 0
    or p_trial_company_mb > p_company_mb
    or p_company_mb > p_platform_mb or p_platform_mb > p_all_files_stop_mb then
    raise exception 'Give the sizes in MB: all chat files, one company''s, all files of the app (the largest), one company''s in its trial (the smallest), then if you want all trials together, and what one company''s reports keep.'
      using errcode = '22023';
  end if;
  insert into private.settings (key, value)
  values ('chat_files_platform_mb', p_platform_mb::text), ('chat_files_company_mb', p_company_mb::text),
    ('chat_files_all_stop_mb', p_all_files_stop_mb::text), ('chat_files_trial_mb', p_trial_company_mb::text)
  on conflict (key) do update set value = excluded.value;
  insert into private.settings (key, value)
  select v.key, v.mb::text
  from (values ('chat_files_trials_mb', p_all_trials_mb), ('chat_files_held_mb', p_company_reports_mb)) v (key, mb)
  where v.mb is not null
  on conflict (key) do update set value = excluded.value;
end;
$$;

revoke all on function private.set_chat_file_limits(integer, integer, integer, integer, integer, integer)
  from public, anon, authenticated, service_role;

create or replace function private.chat_files_health()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'files', (select count(*) from private.chat_files f where f.ready_at is not null and f.file_deleted_at is null),
    'bytes', private.chat_file_bytes(null),
    'removed_bytes', (select coalesce(sum(f.size_bytes::bigint + f.small_bytes), 0) from private.chat_files f
      where f.removed_at is not null and f.file_deleted_at is null),
    'most_bytes', c.platform_bytes,
    'company_most_bytes', c.company_bytes,
    'trial_most_bytes', c.trial_bytes,
    -- 14.7
    'signals_today', (select coalesce(sum(d.sent), 0) from private.chat_signal_days d
      where d.day = (clock_timestamp() at time zone 'UTC')::date),
    'signals_company_today', (select coalesce(max(x.sent), 0) from (
      select sum(d.sent) as sent from private.chat_signal_days d
      where d.day = (clock_timestamp() at time zone 'UTC')::date group by d.organisation_id) x),
    'signals_most', private.chat_signal_most('everyone'), 'signals_company_most', private.chat_signal_most('company'),
    'database_bytes', pg_database_size(current_database()),
    'database_most_bytes', private.chat_signal_most('database_mb')::bigint * 1048576,
    'trials_bytes', private.chat_trials_bytes(), 'trials_most_bytes', private.chat_file_mb('trials', 100),
    'going', private.chat_files_going(null),
    'all_bytes', private.all_file_bytes(),
    'all_stop_bytes', c.all_files_bytes,
    'companies_near', (
      select count(*) from (select distinct f.organisation_id from private.chat_files f where f.file_deleted_at is null) o
      cross join lateral private.chat_file_ceilings(o.organisation_id) t
      where private.chat_file_bytes(o.organisation_id) * 10 >= t.company_bytes * 8)
  )
  from private.chat_file_ceilings() c
$$;

create or replace function private.chat_report_open(p_organisation_id uuid, p_report_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_report_reader(p_organisation_id);
  v_report private.chat_reports := private.chat_report_for(p_organisation_id, p_report_id, v_uid);
  v_names jsonb;
begin
  perform private.chat_report_opened(v_report, v_uid);
  select jsonb_object_agg(n.user_id, n.name) into v_names
  from private.chat_names(p_organisation_id, array[v_report.about_user_id, v_report.reporter_user_id]
    || array(select c.sender_user_id from private.chat_report_copies c where c.report_id = p_report_id)
    || array(select e.actor_user_id from private.chat_report_events e where e.report_id = p_report_id)) n;
  return jsonb_build_object(
    'id', v_report.id, 'about_name', v_names ->> v_report.about_user_id::text,
    'reporter_name', v_names ->> v_report.reporter_user_id::text,
    'reason', v_report.reason, 'note', v_report.note, 'chat_kind', v_report.chat_kind,
    'created_at', v_report.created_at, 'closed_at', v_report.closed_at,
    'can_close', v_report.closed_at is null and private.chat_may_close(v_report, v_uid),
    'messages', (
      select jsonb_agg(jsonb_build_object(
        'seq', c.seq, 'sender_name', v_names ->> c.sender_user_id::text, 'sent_at', c.sent_at,
        'body', c.body, 'versions', c.versions, 'removed_at', c.removed_at, 'reported', c.reported,
        'file', private.chat_file_json(f) || jsonb_build_object('name', c.file_name),
        'file_gone', c.file_gone or coalesce(f.file_deleted_at is not null, false), -- 14.7
         'id', c.message_id,
        -- One at a time, while it is still in the chat, and never by the person who reported it.
        'can_remove', v_report.closed_at is null and c.reported and m.id is not null and m.removed_at is null
          and not private.chat_report_is(v_report, v_uid, 'reporter')) order by c.seq)
      from private.chat_report_copies c
      left join public.chat_messages m on m.id = c.message_id
      left join private.chat_files f on f.id = c.file_id
      where c.report_id = p_report_id),
    'events', (
      select jsonb_agg(jsonb_build_object(
        'actor_name', v_names ->> e.actor_user_id::text, 'action', e.action, 'note', e.note, 'at', e.at) order by e.id)
      from private.chat_report_events e where e.report_id = p_report_id)
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. What leavers leave
-- ---------------------------------------------------------------------------------------------

-- A chat of two nobody can open any more: both left the company, nothing is left in it, and nobody has
-- written for 12 months.
create function private.chat_left_empty(p_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.chat_conversations c
    where c.id = p_conversation_id and c.kind = 'direct'
      and c.active_at < clock_timestamp() - make_interval(months => private.chat_keep_months('messages'))
      and not exists (select 1 from public.chat_messages m where m.conversation_id = c.id)
      and not exists (select 1 from public.memberships m
        where m.organisation_id = c.organisation_id and m.user_id in (c.user_low, c.user_high)))
$$;

revoke all on function private.chat_left_empty(uuid) from public, anon, authenticated;

create or replace function private.chat_expired_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cut timestamptz := clock_timestamp() - make_interval(months => private.chat_keep_months('messages'));
begin
  if tg_table_name = 'chat_messages' then
    if old.created_at < v_cut then
      return old;
    end if;
  elsif tg_table_name = 'chat_message_history' then
    if exists (select 1 from public.chat_messages m where m.id = old.message_id and m.created_at < v_cut) then
      return old;
    end if;
  elsif tg_table_name = 'chat_urgent' then
    if exists (select 1 from public.chat_messages m where m.id = old.message_id and m.created_at < v_cut) then
      return old;
    end if;
  elsif tg_table_name = 'chat_members' then
    if old.left_at < v_cut or private.chat_left_empty(old.conversation_id) then -- 14.7
      return old;
    end if;
  elsif tg_table_name = 'chat_reads' then
    if not exists (
      select 1 from public.chat_members s
      where s.conversation_id = old.conversation_id and s.user_id = old.user_id
    ) then
      return old;
    end if;
  elsif tg_table_name = 'chat_conversations' then
    -- Nobody is or was lately in it, and nothing is left in it.
    if not exists (select 1 from public.chat_members s where s.conversation_id = old.id)
      and not exists (select 1 from public.chat_messages m where m.conversation_id = old.id) then
      return old;
    end if;
  end if;
  raise exception 'Messages, and who was in a chat, are kept as they were.' using errcode = 'MLCHD';
end;
$$;

create function private.chat_long_gone(p_organisation_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (select 1 from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = p_user_id)
    -- A stay that ended is kept 12 months; a chat of two has none, so when they last read one.
    and not exists (select 1 from public.chat_members s
      where s.organisation_id = p_organisation_id and s.user_id = p_user_id and s.left_at is not null)
    and not exists (select 1 from public.chat_reads r
      where r.organisation_id = p_organisation_id and r.user_id = p_user_id
        and r.read_at > clock_timestamp() - make_interval(months => private.chat_keep_months('messages')))
$$;

revoke all on function private.chat_long_gone(uuid, uuid) from public, anon, authenticated;

create or replace function private.chat_tidy_step(p_what text, p_limit integer)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_cut timestamptz := clock_timestamp() - make_interval(months => private.chat_keep_months('messages'));
  v_ids uuid[];
  v_done integer;
begin
  if p_what = 'messages' then
    v_ids := array(
      select m.id from public.chat_messages m
      where m.created_at < v_cut and m.organisation_id in (select private.chat_tidy_companies())
      order by m.created_at limit p_limit
      for update of m skip locked);
    delete from private.chat_urgent u where u.message_id = any (v_ids); -- 14.5's
    -- 14.4a's hourly job deletes these files at its next run, as it does 7 days after a removal: dated
    -- back, they don't get another 7. One in a report stays until the report goes.
    update private.chat_files f
    set removed_at = clock_timestamp() - make_interval(days => private.chat_limit('removed_file_days')),
      file_name = null
    where f.removed_at is null and f.id in (
      select m.file_id from public.chat_messages m where m.id = any (v_ids) and m.file_id is not null);
    -- What goes no longer counts as unread for those who never opened it.
    insert into public.chat_reads as r (organisation_id, conversation_id, user_id, read_seq)
    select s.organisation_id, s.conversation_id, s.user_id, x.seq
    from (
      select m.conversation_id, max(m.seq) as seq from public.chat_messages m
      where m.id = any (v_ids) group by m.conversation_id
    ) x
    join public.chat_members s on s.conversation_id = x.conversation_id and s.left_at is null
    on conflict (conversation_id, user_id) do update
    set read_seq = excluded.read_seq, read_at = excluded.read_at
    where r.read_seq < excluded.read_seq;
    delete from private.chat_message_history h where h.message_id = any (v_ids);
    delete from public.chat_messages m where m.id = any (v_ids);
  elsif p_what = 'files' then
    delete from private.chat_files f where f.id in (
      select x.id from private.chat_files x
      where x.created_at < v_cut and private.chat_file_done(x)
        and x.organisation_id in (select private.chat_tidy_companies())
      limit p_limit);
  elsif p_what = 'stays' then
    delete from public.chat_members s where s.id in (
      select x.id from public.chat_members x
      where x.left_at < v_cut and x.organisation_id in (select private.chat_tidy_companies())
      limit p_limit);
  elsif p_what = 'pairs' then -- 14.7: the chat itself goes with the next steps
    delete from public.chat_members s where s.id in (
      select s2.id from public.chat_conversations c join public.chat_members s2 on s2.conversation_id = c.id
      where c.kind = 'direct' and c.active_at < v_cut and private.chat_left_empty(c.id)
        and c.organisation_id in (select private.chat_tidy_companies())
      limit p_limit);
  elsif p_what = 'leavers' then -- 14.7
    -- Not in the company, and in no chat for 12 months.
    delete from private.chat_blocks b
    where b.created_at < v_cut and b.organisation_id in (select private.chat_tidy_companies())
      and (private.chat_long_gone(b.organisation_id, b.blocker_user_id)
        or private.chat_long_gone(b.organisation_id, b.blocked_user_id));
    delete from private.chat_notice_readings n
    where n.read_at < v_cut and n.organisation_id in (select private.chat_tidy_companies())
      and private.chat_long_gone(n.organisation_id, n.user_id);
    delete from private.chat_signal_days d where d.day < current_date - 7;
    delete from private.chat_file_opens o where o.day < current_date - 7;
    delete from private.chat_word_days w where w.day < current_date - 7;
    delete from private.chat_signal_pauses p where p.told_at < clock_timestamp() - interval '1 day';
    return 0;
  elsif p_what = 'reads' then
    delete from public.chat_reads r where (r.conversation_id, r.user_id) in (
      select x.conversation_id, x.user_id from public.chat_reads x
      where x.organisation_id in (select private.chat_tidy_companies())
        and not exists (
          select 1 from public.chat_members s
          where s.conversation_id = x.conversation_id and s.user_id = x.user_id)
      limit p_limit);
  elsif p_what = 'chats' then
    v_ids := array(
      select c.id from public.chat_conversations c
      where c.source_id is null and c.organisation_id in (select private.chat_tidy_companies())
        and not exists (select 1 from public.chat_members s where s.conversation_id = c.id)
        and not exists (select 1 from public.chat_messages m where m.conversation_id = c.id)
        and not exists (select 1 from private.chat_files f where f.conversation_id = c.id)
      limit p_limit);
    delete from public.chat_mutes q where q.conversation_id = any (v_ids);
    delete from private.chat_alerts a where a.conversation_id = any (v_ids); -- 14.5's
    delete from public.chat_reads r where r.conversation_id = any (v_ids);
    delete from public.chat_conversations c where c.id = any (v_ids);
  elsif p_what = 'reports' then
    v_ids := array(
      select r.id from private.chat_reports r
      where r.closed_at < clock_timestamp() - make_interval(months => private.chat_keep_months('closed_reports'))
        and r.organisation_id in (select private.chat_tidy_companies())
      limit p_limit);
    delete from private.chat_report_copies c where c.report_id = any (v_ids);
    delete from private.chat_report_events e where e.report_id = any (v_ids);
    delete from private.chat_report_people p where p.report_id = any (v_ids);
    delete from private.chat_reports r where r.id = any (v_ids);
  else
    raise exception 'Unknown step.' using errcode = '22023';
  end if;
  get diagnostics v_done = row_count;
  return v_done;
end;
$$;

create or replace procedure private.chat_tidy(p_rows integer default 2000)
language plpgsql
as $$
declare
  v_what text;
  v_done integer;
  v_begun timestamptz := pg_catalog.clock_timestamp();
begin
  foreach v_what in array array['messages', 'reports', 'files', 'stays', 'pairs', 'reads', 'chats', 'leavers'] loop
    loop
      exit when pg_catalog.clock_timestamp() - v_begun > interval '5 minutes';
      perform pg_catalog.set_config('lock_timeout', '2s', true);
      perform pg_catalog.set_config('transaction_timeout', '60s', true);
      begin
        v_done := private.chat_tidy_step(v_what, p_rows);
      -- Someone holds what it needs: the rest of this kind waits for tomorrow.
      exception when lock_not_available or deadlock_detected then
        v_done := 0;
      end;
      commit;
      exit when v_done = 0;
    end loop;
  end loop;
end;
$$;
