-- Slice 14.4b: quoted replies, reactions and mentions in team chat (docs/PHASE_14.md "What 14.4b built").
--
-- 1. chat_messages.reply_to_seq: the number, in the same chat, of the message it answers. Never its words:
--    they are read from it each time, so an edit or a removal shows, and someone who joined later
--    learns only that there was one. A number and not an id, so it can't point into another chat; no
--    foreign key, because an old message is deleted (14.6) while its answer stays.
-- 2. private.chat_mentions: whom a message names, chosen from a list. The words hold "@Musa Ibrahim" as
--    anyone could type it: only a row here makes it a mention, and only while the name is in the words
--    and the person in the chat.
-- 3. private.chat_reactions: one a person for each message, of five kinds. Never an alert.
--
-- Nobody signed in reads or writes the tables: only the functions here.
--
-- Restated with the lines marked "14.4b": private.chat_limits, chat_send, chat_send_urgent,
-- chat_messages_page (from 20270108140000), chat_edit_message (from 20270103100000) and
-- phone_alert_claim_chat (from 20270108100000).
--
-- Refusals: MLCHP a message that can't be answered; MLCHQ only managers name everyone; MLCHR everyone
-- named too often; MLCHS reactions changed too fast; MLCHT a reaction to a removed message.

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
    'reaction_signal_people', 25
  )
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

alter table public.chat_messages
  add column reply_to_seq bigint,
  add constraint chat_messages_reply check (reply_to_seq >= 1 and reply_to_seq < seq);
comment on column public.chat_messages.reply_to_seq is
  'Slice 14.4b: the number in this chat of the message it answers. The words are read from that message each time.';

create table private.chat_mentions (
  organisation_id uuid not null references public.organisations (id),
  message_id uuid not null,
  -- Null: everyone in the chat.
  user_id uuid,
  made_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint chat_mentions_key unique nulls not distinct (message_id, user_id),
  constraint chat_mentions_message_fkey foreign key (organisation_id, message_id)
    references public.chat_messages (organisation_id, id) on delete cascade
);
create index chat_mentions_everyone_idx on private.chat_mentions (made_by, created_at) where user_id is null;
comment on table private.chat_mentions is
  'Slice 14.4b: whom a chat message names. Shown only while the name is still in its words and the person in the chat.';

create table private.chat_reactions (
  organisation_id uuid not null references public.organisations (id),
  message_id uuid not null,
  user_id uuid not null,
  -- Null once taken back: the row stays, so putting one on and off doesn't tell the others each time.
  kind text constraint chat_reactions_kind check (kind in ('ok', 'done', 'thanks', 'funny', 'sorry')),
  changed_at timestamptz not null default clock_timestamp(),
  signalled_at timestamptz,
  constraint chat_reactions_pkey primary key (message_id, user_id),
  constraint chat_reactions_message_fkey foreign key (organisation_id, message_id)
    references public.chat_messages (organisation_id, id) on delete cascade
);
comment on table private.chat_reactions is
  'Slice 14.4b: what a person answered a chat message with, one each. Shown with their names; never an alert.';

-- How many changes in the minute that began then.
create table private.chat_reaction_pace (
  organisation_id uuid not null references public.organisations (id),
  user_id uuid not null,
  begun_at timestamptz not null default clock_timestamp(),
  changes integer not null default 1,
  constraint chat_reaction_pace_pkey primary key (organisation_id, user_id)
);

alter table private.chat_mentions enable row level security;
alter table private.chat_reactions enable row level security;
alter table private.chat_reaction_pace enable row level security;
revoke all on table private.chat_mentions, private.chat_reactions, private.chat_reaction_pace
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. What a message says beside its words
-- ---------------------------------------------------------------------------------------------

-- Whether this person sees who reacted. In a group too big to list its people (14.3), managers do;
-- anyone else sees how many.
create function private.chat_names_shown(p_organisation_id uuid, p_conversation_id uuid, p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (
      select 1 from public.chat_conversations c
      where c.id = p_conversation_id and c.source_id is not null
        and (select count(*) from public.chat_members s
          where s.conversation_id = c.id and s.left_at is null) > private.chat_limit('group_people')
    ) or coalesce((select p.is_manager from private.chat_people(p_organisation_id, array[p_uid]) p), false)
$$;

revoke all on function private.chat_names_shown(uuid, uuid, uuid) from public, anon, authenticated;

-- What it answers, whom it names and what people answered it with, as the reader may see it. Null when
-- there is none of it. p_stay is the reader's own place in the chat.
create function private.chat_message_extras(p_msg public.chat_messages, p_stay public.chat_members, p_names boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_reply jsonb;
  v_mentions jsonb;
  v_everyone boolean := false;
  v_reactions jsonb;
begin
  if p_msg.removed_at is not null then
    return null;
  end if;
  if p_msg.reply_to_seq is not null then
    select case when m.removed_at is not null then jsonb_build_object('state', 'removed', 'seq', m.seq)
      else jsonb_build_object('state', 'shown', 'seq', m.seq, 'mine', m.sender_user_id = p_stay.user_id,
        'name', (select n.name from private.chat_names(m.organisation_id, array[m.sender_user_id]) n),
        'body', left(m.body, 200), 'file', private.chat_file_json(f)) end
    into v_reply
    from public.chat_messages m
    left join private.chat_files f on f.id = m.file_id and f.removed_at is null
    where m.conversation_id = p_msg.conversation_id and m.seq = p_msg.reply_to_seq
      and m.seq >= p_stay.from_seq;
    -- From before the reader joined, or deleted since: nothing more is said of it.
    v_reply := coalesce(v_reply, jsonb_build_object('state', 'earlier'));
  end if;
  if position('@' in p_msg.body) > 0 then
    select jsonb_agg(jsonb_build_object('user_id', n.user_id, 'name', n.name) order by n.name, n.user_id)
    into v_mentions
    from private.chat_names(p_msg.organisation_id, array(
      select x.user_id from private.chat_mentions x
      join public.chat_members s on s.conversation_id = p_msg.conversation_id and s.user_id = x.user_id
        and s.left_at is null
      where x.message_id = p_msg.id)) n
    where position('@' || n.name in p_msg.body) > 0;
    v_everyone := position('@everyone' in p_msg.body) > 0 and exists (
      select 1 from private.chat_mentions x where x.message_id = p_msg.id and x.user_id is null);
  end if;
  select jsonb_agg(jsonb_build_object('kind', k.kind, 'count', k.count, 'mine', k.mine, 'names', k.names)
    order by k.first_at)
  into v_reactions
  from (
    select r.kind, count(*) as count, bool_or(r.user_id = p_stay.user_id) as mine, min(r.changed_at) as first_at,
      -- Oneself is "You" on the screen. A long list ends with how many more there are.
      case when p_names then (
        select jsonb_agg(n.name order by n.name) from private.chat_names(p_msg.organisation_id, array(
          select o.user_id from private.chat_reactions o
          where o.message_id = p_msg.id and o.kind = r.kind and o.user_id <> p_stay.user_id
          order by o.changed_at limit 30)) n
      ) end as names
    from private.chat_reactions r
    where r.message_id = p_msg.id and r.kind is not null
    group by r.kind
  ) k;
  if v_reply is null and v_mentions is null and not v_everyone and v_reactions is null then
    return null;
  end if;
  return jsonb_build_object('reply', v_reply, 'mentions', coalesce(v_mentions, '[]'::jsonb),
    'everyone', v_everyone, 'reactions', coalesce(v_reactions, '[]'::jsonb));
end;
$$;

revoke all on function private.chat_message_extras(public.chat_messages, public.chat_members, boolean)
  from public, anon, authenticated;

-- Whom a message just sent or edited names. Someone not in the chat now, or whose name isn't in the
-- words, isn't one: a name can change while a message waits for a network, and it still goes.
create function private.chat_put_mentions(
  p_msg public.chat_messages, p_chat public.chat_conversations, p_user_ids uuid[], p_everyone boolean
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_manager boolean;
begin
  if p_chat.kind = 'direct' or p_msg.body is null then
    return;
  end if;
  v_manager := coalesce((select p.is_manager
    from private.chat_people(p_msg.organisation_id, array[p_msg.sender_user_id]) p), false);
  if coalesce(p_everyone, false) and position('@everyone' in p_msg.body) > 0 and not exists (
    select 1 from private.chat_mentions x where x.message_id = p_msg.id and x.user_id is null
  ) then
    if not v_manager then
      raise exception 'Only managers can name everyone.' using errcode = 'MLCHQ';
    end if;
    -- The sender's lock is held, so the count is right. In every group together.
    if (select count(*) from private.chat_mentions x where x.made_by = p_msg.sender_user_id and x.user_id is null
        and x.created_at > clock_timestamp() - interval '1 day') >= private.chat_limit('everyone_a_day') then
      raise exception 'You''ve named everyone many times today.' using errcode = 'MLCHR';
    end if;
    insert into private.chat_mentions (organisation_id, message_id, user_id, made_by)
    values (p_msg.organisation_id, p_msg.id, null, p_msg.sender_user_id);
  end if;
  -- An edit took these out of the words: they no longer count to the most a message names.
  delete from private.chat_mentions x
  using private.chat_names(p_msg.organisation_id, array(
    select o.user_id from private.chat_mentions o where o.message_id = p_msg.id and o.user_id is not null)) n
  where x.message_id = p_msg.id and x.user_id = n.user_id and position('@' || n.name in p_msg.body) = 0;
  if cardinality(p_user_ids) > 0 then
    insert into private.chat_mentions (organisation_id, message_id, user_id, made_by)
    select p_msg.organisation_id, p_msg.id, n.user_id, p_msg.sender_user_id
    from private.chat_names(p_msg.organisation_id, array(
      select r from private.chat_recipients(p_msg.organisation_id, p_msg.conversation_id) r
      where r = any (p_user_ids) and r <> p_msg.sender_user_id
        and not exists (select 1 from private.chat_mentions o where o.message_id = p_msg.id and o.user_id = r))) n
    where position('@' || n.name in p_msg.body) > 0
    order by n.user_id
    -- The screen stops at the same number, so nobody is left out unseen.
    limit greatest(0, private.chat_limit(case when v_manager then 'mentions_a_message'
        else 'worker_mentions_a_message' end)
      - (select count(*) from private.chat_mentions o where o.message_id = p_msg.id and o.user_id is not null))
    on conflict do nothing;
  end if;
end;
$$;

revoke all on function private.chat_put_mentions(public.chat_messages, public.chat_conversations, uuid[], boolean)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Sending, editing and reading
-- ---------------------------------------------------------------------------------------------

drop function public.chat_send(uuid, uuid, uuid, text, boolean);
drop function private.chat_send(uuid, uuid, uuid, text, boolean);
drop function public.chat_send_urgent(uuid, uuid, uuid, text, boolean);
drop function private.chat_send_urgent(uuid, uuid, uuid, text, boolean);
drop function public.chat_edit_message(uuid, uuid, text);
drop function private.chat_edit_message(uuid, uuid, text);
drop function public.chat_messages_page(uuid, uuid, bigint, bigint, integer);
drop function private.chat_messages_page(uuid, uuid, bigint, bigint, integer);

create function private.chat_send(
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
  -- 14.4a: beside a file, the words may be left out.
  v_body text := case when p_with_file and coalesce(btrim(p_body, E' \t\r\n'), '') = '' then null
    else private.chat_clean_body(p_body) end;
  v_chat public.chat_conversations;
  v_msg public.chat_messages;
  v_file private.chat_files; -- 14.4a
  v_stay public.chat_members; -- 14.4b
begin
  if p_client_key is null then
    raise exception 'A message needs its key.' using errcode = '22023';
  end if;
  perform private.chat_lock_sender(v_uid);
  -- The conversation, locked: its messages are numbered one at a time, and someone being removed
  -- at this moment is either still in it or not. "No key": a first read mark, whose foreign key
  -- looks at this row, never waits for a send.
  select c.* into v_chat from public.chat_conversations c
  where c.organisation_id = p_organisation_id and c.id = p_conversation_id
  for no key update;
  v_stay := private.chat_stay(p_organisation_id, p_conversation_id, v_uid); -- 14.4b

  select m.* into v_msg from public.chat_messages m
  where m.sender_user_id = v_uid and m.client_key = p_client_key;
  if found then
    if v_msg.conversation_id <> p_conversation_id then
      raise exception 'That message was already sent in another chat.' using errcode = 'MLCHE';
    end if;
    -- 14.4a: a removed one's file is told to nobody.
    select f.* into v_file from private.chat_files f where f.id = v_msg.file_id and f.removed_at is null;
    return jsonb_build_object('id', v_msg.id, 'seq', v_msg.seq, 'created_at', v_msg.created_at,
      'repeated', true, 'file', private.chat_file_json(v_file),
      'extras', private.chat_message_extras(v_msg, v_stay,
        private.chat_names_shown(p_organisation_id, p_conversation_id, v_uid))); -- 14.4b
  end if;

  perform private.chat_assert_open(v_chat);
  perform private.chat_check_pace(v_uid);
  -- 14.4b: the original is in this chat, from the message the sender joined at.
  if p_reply_to is not null and (p_reply_to < v_stay.from_seq or p_reply_to > v_chat.last_seq) then
    raise exception 'You can''t answer that message any more.' using errcode = 'MLCHP';
  end if;
  -- 14.4a: only a file the server checked, begun lately by this person for this chat, and once.
  if p_with_file then
    select f.* into v_file from private.chat_files f
    where f.id = p_client_key and f.organisation_id = p_organisation_id
      and f.conversation_id = p_conversation_id and f.uploader_user_id = v_uid
      and f.ready_at is not null and f.sent_at is null and f.file_deleted_at is null
      and f.begun_at > clock_timestamp() - interval '3 hours'
    for update;
    if not found then
      raise exception 'Choose the file again.' using errcode = 'MLFI6';
    end if;
    update private.chat_files f set sent_at = clock_timestamp() where f.id = v_file.id;
  end if;
  insert into public.chat_messages
    (organisation_id, conversation_id, seq, sender_user_id, client_key, body, file_id, reply_to_seq)
  values (p_organisation_id, p_conversation_id, v_chat.last_seq + 1, v_uid, p_client_key, v_body, v_file.id, p_reply_to)
  returning * into v_msg;
  perform private.chat_put_mentions(v_msg, v_chat, p_mentions, p_everyone); -- 14.4b
  update public.chat_conversations c
  set last_seq = v_msg.seq, active_at = greatest(c.active_at, v_msg.created_at)
  where c.id = p_conversation_id;
  insert into public.chat_reads (organisation_id, conversation_id, user_id, read_seq)
  values (p_organisation_id, p_conversation_id, v_uid, v_msg.seq)
  on conflict (conversation_id, user_id)
  do update set read_seq = excluded.read_seq, read_at = excluded.read_at;
  perform private.chat_signal(p_organisation_id, p_conversation_id);
  return jsonb_build_object('id', v_msg.id, 'seq', v_msg.seq, 'created_at', v_msg.created_at,
    'repeated', false, 'file', private.chat_file_json(v_file),
    'extras', private.chat_message_extras(v_msg, v_stay, true)); -- 14.4b
end;
$$;

create function private.chat_send_urgent(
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
  -- Holds the sender's lock from here on, so the counts below are right.
  v_sent := private.chat_send(p_organisation_id, p_conversation_id, p_client_key, p_body, p_with_file, p_reply_to,
    p_mentions, p_everyone); -- 14.4b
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
    select count(*) from private.chat_recipients(p_organisation_id, p_conversation_id) r where r <> v_uid
  )));
  return v_sent;
end;
$$;

create function private.chat_edit_message(p_organisation_id uuid, p_message_id uuid, p_body text,
  p_mentions uuid[], p_everyone boolean -- 14.4b
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, true);
  v_body text := private.chat_clean_body(p_body);
  v_msg public.chat_messages;
  v_chat public.chat_conversations;
begin
  perform private.chat_lock_sender(v_uid);
  v_msg := private.chat_own_message(p_organisation_id, p_message_id, v_uid);
  if v_msg.body = v_body then
    return false;
  end if;
  select c.* into v_chat from public.chat_conversations c where c.id = v_msg.conversation_id;
  -- An edit reaches the other person as a message does.
  perform private.chat_assert_open(v_chat);
  perform private.chat_check_pace(v_uid);
  update public.chat_messages m set body = v_body, edited_at = clock_timestamp() where m.id = v_msg.id;
  v_msg.body := v_body;
  perform private.chat_put_mentions(v_msg, v_chat, p_mentions, p_everyone); -- 14.4b
  perform private.chat_audit(p_organisation_id, 'chat.message_edited');
  perform private.chat_signal(p_organisation_id, v_msg.conversation_id);
  return true;
end;
$$;

create function private.chat_messages_page(
  p_organisation_id uuid, p_conversation_id uuid, p_before_seq bigint, p_after_seq bigint, p_limit integer
)
returns table (
  id uuid, seq bigint, sender_user_id uuid, sender_name text, mine boolean, body text,
  created_at timestamptz, edited_at timestamptz, removed_at timestamptz, file jsonb, extras jsonb -- 14.4b
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
  v_stay public.chat_members := private.chat_stay(p_organisation_id, p_conversation_id, v_uid);
  v_names boolean := private.chat_names_shown(p_organisation_id, p_conversation_id, v_uid); -- 14.4b
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
begin
  return query
    with page as materialized (
      (select m.*, m as msg from public.chat_messages m
       where p_after_seq is not null and m.conversation_id = p_conversation_id
         and m.seq >= v_stay.from_seq and m.seq > p_after_seq
       order by m.seq limit v_limit)
      union all
      (select m.*, m as msg from public.chat_messages m
       where p_after_seq is null and m.conversation_id = p_conversation_id
         and m.seq >= v_stay.from_seq and m.seq < coalesce(p_before_seq, 9223372036854775807)
       order by m.seq desc limit v_limit)
    ),
    names as materialized (
      select n.user_id, n.name from private.chat_names(
        p_organisation_id, array(select distinct g.sender_user_id from page g)) n
    )
    select g.id, g.seq, g.sender_user_id, n.name, g.sender_user_id = v_uid, g.body, g.created_at,
      g.edited_at, g.removed_at,
      case when g.removed_at is null then private.chat_file_json(f) end, -- 14.4a
      private.chat_message_extras(g.msg, v_stay, v_names) -- 14.4b
    from page g
    left join names n on n.user_id = g.sender_user_id
    left join private.chat_files f on f.id = g.file_id -- 14.4a
    order by g.seq;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Reactions
-- ---------------------------------------------------------------------------------------------

-- One's own, on a message one can read; null takes it back. Also where only managers write: it is how
-- the others answer there. True when it changed.
create function private.chat_react(p_organisation_id uuid, p_message_id uuid, p_kind text)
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
  v_tell boolean;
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
    begun_at = case when p.begun_at > clock_timestamp() - interval '1 minute' then p.begun_at else clock_timestamp() end
  returning p.changes into v_changes;
  if v_changes > private.chat_limit('reactions_a_minute') then
    raise exception 'You''re changing reactions very fast. Wait a minute.' using errcode = 'MLCHS';
  end if;

  -- One put on and taken back at once is told once. The others see how it ended at their next read,
  -- at most 2 minutes later.
  v_tell := v_had.signalled_at is null or v_had.signalled_at < clock_timestamp() - interval '30 seconds';
  insert into private.chat_reactions as r (organisation_id, message_id, user_id, kind, signalled_at)
  values (p_organisation_id, v_msg.id, v_uid, p_kind, case when v_tell then clock_timestamp() end)
  on conflict (message_id, user_id) do update
  set kind = excluded.kind, changed_at = excluded.changed_at,
    signalled_at = coalesce(excluded.signalled_at, r.signalled_at);
  if v_tell then
    v_people := array(select private.chat_recipients(p_organisation_id, v_msg.conversation_id));
    -- In a large chat only the writer is told: 300 people answering a notice would send 90,000 signals.
    if cardinality(v_people) > private.chat_limit('reaction_signal_people') then
      v_people := array(select u from unnest(v_people) u where u = v_msg.sender_user_id);
    end if;
    perform realtime.send(
      jsonb_build_object('conversation_id', v_msg.conversation_id), 'chat', 'chat:' || u::text, true)
    from unnest(v_people) u where u <> v_uid;
  end if;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Phone alerts: a mention or an answer
-- ---------------------------------------------------------------------------------------------

drop function public.phone_alert_claim_chat(uuid, text, integer);
drop function private.phone_alert_claim_chat(uuid, text, integer);

create function private.phone_alert_claim_chat(p_message_id uuid, p_key_id text, p_people integer)
returns table (
  device_id uuid, user_id uuid, endpoint text, p256dh text, auth text, owner_mark uuid, app text,
  show_names boolean, conversation_id uuid, direct boolean, chat_title text, sender_name text,
  urgent boolean, company_name text, about text -- 14.4b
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
  v_named uuid[]; -- 14.4b
  v_quoted uuid;
  v_everyone boolean;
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

  -- 14.4b: whom it names or answers, in a group. That comes through a mute, and through nothing else:
  -- a chat between two people that is muted stays quiet.
  if v_chat.kind <> 'direct' then
    -- While the name is in the words: an edit may have taken it out before this.
    v_named := array(select n.user_id from private.chat_names(v_msg.organisation_id, array(
        select x.user_id from private.chat_mentions x where x.message_id = v_msg.id)) n
      where position('@' || n.name in v_msg.body) > 0);
    v_everyone := position('@everyone' in v_msg.body) > 0 and exists (select 1 from private.chat_mentions n where n.message_id = v_msg.id and n.user_id is null);
    select q.sender_user_id into v_quoted from public.chat_messages q
    where q.conversation_id = v_msg.conversation_id and q.seq = v_msg.reply_to_seq;
  end if;

  -- In the chat now, hasn't read it, and wasn't alerted since they last read.
  v_users := array(
    select s.user_id
    from public.chat_members s
    left join public.chat_reads r on r.conversation_id = s.conversation_id and r.user_id = s.user_id
    left join private.chat_alerts a on a.conversation_id = s.conversation_id and a.user_id = s.user_id
    where s.conversation_id = v_msg.conversation_id and s.left_at is null
      and s.user_id in (select private.chat_recipients(v_msg.organisation_id, v_msg.conversation_id))
      and s.user_id <> v_msg.sender_user_id
      and s.from_seq <= v_msg.seq
      and coalesce(r.read_seq, 0) < v_msg.seq
      and coalesce(a.alerted_seq, 0) < v_msg.seq
      -- Urgent comes through a mute and an earlier alert; an ordinary message through neither.
      and (v_urgent or (
        coalesce(a.alerted_seq, 0) <= greatest(coalesce(r.read_seq, 0), s.from_seq - 1)
        and (v_everyone or s.user_id = v_quoted or s.user_id = any (v_named) or not exists ( -- 14.4b
          select 1 from public.chat_mutes q
          where q.conversation_id = s.conversation_id and q.user_id = s.user_id
        ))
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
      v_urgent, private.phone_alert_company(v_msg.organisation_id, d.user_id),
      case when d.user_id = any (v_named) then 'mention' when d.user_id = v_quoted then 'reply'
        when v_everyone then 'everyone' end -- 14.4b
    from private.phone_alert_devices_of(v_msg.organisation_id, v_users, p_key_id) d
    left join private.phone_alert_settings t
      on t.organisation_id = v_msg.organisation_id and t.user_id = d.user_id
    where d.user_id in (select private.chat_recipients(v_msg.organisation_id, v_msg.conversation_id))
      and not exists (
        select 1 from public.chat_reads r
        where r.conversation_id = v_msg.conversation_id and r.user_id = d.user_id and r.read_seq >= v_msg.seq
      );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Public wrappers
-- ---------------------------------------------------------------------------------------------

create function public.chat_send(
  p_organisation_id uuid, p_conversation_id uuid, p_client_key uuid, p_body text,
  p_with_file boolean default false, p_reply_to bigint default null, p_mentions uuid[] default '{}',
  p_everyone boolean default false
)
returns jsonb language sql volatile security invoker set search_path = ''
as $$
  select private.chat_send(p_organisation_id, p_conversation_id, p_client_key, p_body, coalesce(p_with_file, false),
    p_reply_to, p_mentions, p_everyone)
$$;

create function public.chat_send_urgent(
  p_organisation_id uuid, p_conversation_id uuid, p_client_key uuid, p_body text,
  p_with_file boolean default false, p_reply_to bigint default null, p_mentions uuid[] default '{}',
  p_everyone boolean default false
)
returns jsonb language sql volatile security invoker set search_path = ''
as $$
  select private.chat_send_urgent(p_organisation_id, p_conversation_id, p_client_key, p_body,
    coalesce(p_with_file, false), p_reply_to, p_mentions, p_everyone)
$$;

create function public.chat_edit_message(
  p_organisation_id uuid, p_message_id uuid, p_body text, p_mentions uuid[] default '{}',
  p_everyone boolean default false
)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.chat_edit_message(p_organisation_id, p_message_id, p_body, p_mentions, p_everyone) $$;

create function public.chat_messages_page(
  p_organisation_id uuid, p_conversation_id uuid, p_before_seq bigint default null,
  p_after_seq bigint default null, p_limit integer default 50
)
returns table (
  id uuid, seq bigint, sender_user_id uuid, sender_name text, mine boolean, body text,
  created_at timestamptz, edited_at timestamptz, removed_at timestamptz, file jsonb, extras jsonb
)
language sql stable security invoker set search_path = ''
as $$
  select * from private.chat_messages_page(p_organisation_id, p_conversation_id, p_before_seq, p_after_seq, p_limit)
$$;

create function public.chat_react(p_organisation_id uuid, p_message_id uuid, p_kind text default null)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.chat_react(p_organisation_id, p_message_id, p_kind) $$;

create function public.phone_alert_claim_chat(p_message_id uuid, p_key_id text, p_people integer default 25)
returns table (
  device_id uuid, user_id uuid, endpoint text, p256dh text, auth text, owner_mark uuid, app text,
  show_names boolean, conversation_id uuid, direct boolean, chat_title text, sender_name text,
  urgent boolean, company_name text, about text
)
language sql volatile security invoker set search_path = ''
as $$ select * from private.phone_alert_claim_chat(p_message_id, p_key_id, p_people) $$;

do $$
declare
  v_fn record;
begin
  for v_fn in
    select p.oid::regprocedure as sig, p.proname = 'phone_alert_claim_chat' as server
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.proname in (
      'chat_send', 'chat_send_urgent', 'chat_edit_message', 'chat_messages_page', 'chat_react',
      'phone_alert_claim_chat')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn.sig);
    execute format('grant execute on function %s to %I', v_fn.sig,
      case when v_fn.server then 'service_role' else 'authenticated' end);
  end loop;
end;
$$;
