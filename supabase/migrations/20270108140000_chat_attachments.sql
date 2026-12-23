-- Slice 14.4a: photos, documents and voice notes in team chat (docs/PHASE_14.md "What 14.4a built").
-- Owner, 23 Dec 2026: "we should be able to send voice notes, files, documents, photos capped at 10mb".
--
-- 1. private.chat_files: one file and the message it goes with. Its id is that message's client key.
--    No signed-in person, and no policy, reads the table or the bucket `chat-files`: only the
--    functions below, each of which asks private.chat_caller first (the switch, the plan, a hold, the
--    AP.4 off-switch, Lira) and then whether the person is in the chat.
-- 2. The way in: chat_file_start records the upload and counts the limits; the server signs a one-use
--    address for a holding name; the server reads the bytes, checks and cleans them, writes what it
--    checked under another name (chat_file_ready, server key only), and chat_send takes only that.
-- 3. chat_messages.file_id. A message holds words, a file, or both. Removing it closes the file to
--    everyone at once; the bytes stay 7 days where nobody signed in can open them, as 14.0 keeps the
--    words, so a report made soon after (14.6) still has them.
-- 4. Limits by person, company and for all customers together, raised with one line:
--    select private.set_chat_file_limits(platform_mb, company_mb, all_files_stop_mb, trial_company_mb);
--
-- Restated with the lines marked "14.4a": private.chat_limits, chat_messages_guard, chat_send,
-- chat_messages_page (from 20270103100000), chat_list (from 20270107100000), chat_send_urgent (from
-- 20270108100000), and private.platform_admin_system_health
-- (patched, one key added).
--
-- Refusals: MLFI1 the kind of file or its name; MLFI2 its size; MLFI3 a person's day; MLFI4 the
-- company's space; MLFI5 all customers' space; MLFI6 not there, or too old: choose it again; MLFI7
-- kept as written; MLFI8 too many on their way; MLFI9 the company's
-- day; MLFIA too many on their way in the company, or everywhere.

-- ---------------------------------------------------------------------------------------------
-- 1. Limits
-- ---------------------------------------------------------------------------------------------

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
    'removed_file_days', 7
  )
$$;

-- The ceilings, in bytes. Today every customer shares 1 GB of file storage (Supabase's free plan): chat
-- keeps at most 300 MB of it, one company 100 MB (25 MB in its trial, so nobody fills it by signing up),
-- and chat takes nothing more once every file of the app together passes 750 MB, so chat stops first and
-- nothing else is starved.
create function private.chat_file_mb(p_name text, p_default bigint)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.value::bigint from private.settings s where s.key = 'chat_files_' || p_name || '_mb'),
    p_default) * 1048576
$$;

create function private.chat_file_ceilings(p_organisation_id uuid default null)
returns table (
  platform_bytes bigint, company_bytes bigint, all_files_bytes bigint, trial_bytes bigint, trial boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select private.chat_file_mb('platform', 300),
    case when t.trial then least(private.chat_file_mb('trial', 25), private.chat_file_mb('company', 100))
      else private.chat_file_mb('company', 100) end,
    private.chat_file_mb('all_stop', 750),
    private.chat_file_mb('trial', 25),
    t.trial
  from (select exists (
    select 1 from public.company_subscriptions c
    where c.organisation_id = p_organisation_id and c.status = 'trialing'
  ) as trial) t
$$;

-- Raises or lowers them, in MB. The database owner only (no grants), in the SQL editor.
create function private.set_chat_file_limits(
  p_platform_mb integer, p_company_mb integer, p_all_files_stop_mb integer, p_trial_company_mb integer
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_platform_mb is null or p_company_mb is null or p_all_files_stop_mb is null or p_trial_company_mb is null
    or least(p_platform_mb, p_company_mb, p_all_files_stop_mb, p_trial_company_mb) < 0
    or p_trial_company_mb > p_company_mb
    or p_company_mb > p_platform_mb or p_platform_mb > p_all_files_stop_mb then
    raise exception 'Give four sizes in MB: all chat files, one company''s, all files of the app (the largest), and one company''s in its trial (the smallest).'
      using errcode = '22023';
  end if;
  insert into private.settings (key, value)
  values ('chat_files_platform_mb', p_platform_mb::text), ('chat_files_company_mb', p_company_mb::text),
    ('chat_files_all_stop_mb', p_all_files_stop_mb::text), ('chat_files_trial_mb', p_trial_company_mb::text)
  on conflict (key) do update set value = excluded.value;
end;
$$;

revoke all on function private.chat_file_mb(text, bigint) from public, anon, authenticated, service_role;
revoke all on function private.chat_file_ceilings(uuid) from public, anon, authenticated, service_role;
revoke all on function private.set_chat_file_limits(integer, integer, integer, integer)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. The bucket and the table
-- ---------------------------------------------------------------------------------------------

-- What a file may be, and how it is served. Anything else is refused.
create function private.chat_file_mime(p_kind text, p_ext text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_kind
    when 'photo' then case p_ext
      when 'jpg' then 'image/jpeg' when 'png' then 'image/png' when 'webp' then 'image/webp' end
    when 'voice' then case p_ext when 'm4a' then 'audio/mp4' when 'webm' then 'audio/webm' end
    when 'document' then case p_ext
      when 'pdf' then 'application/pdf'
      when 'docx' then 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      when 'xlsx' then 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      when 'pptx' then 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
      when 'csv' then 'text/csv'
      when 'txt' then 'text/plain' end
  end
$$;

revoke all on function private.chat_file_mime(text, text) from public, anon, authenticated;

-- Private, 10 MB, these types only: Storage itself refuses the rest, whoever holds an upload address.
-- No storage.objects policy names it, so no signed-in person can open, list, write or delete in it.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-files', 'chat-files', false, 10485760, array[
  'image/jpeg', 'image/png', 'image/webp', 'audio/mp4', 'audio/webm', 'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/csv', 'text/plain'
])
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create table private.chat_files (
  -- The client key of the message it goes with, made on the sender's device.
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  conversation_id uuid not null,
  uploader_user_id uuid not null,
  kind text not null,
  file_ext text not null,
  -- A document's, as its sender named it. Other people's text: shown and downloaded, never logged.
  -- Gone once the message is removed (then it is with the words, in chat_message_history).
  file_name text constraint chat_files_name check (
    char_length(file_name) between 1 and 120
    and file_name !~ '[\x01-\x1f\x7f-\x9f<>/\\:*?"|\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]'
    and file_name !~ '^[. ]'
    and right(file_name, char_length(file_ext) + 1) = '.' || file_ext
  ),
  -- What the sender's device said, then what the server read.
  declared_bytes integer not null constraint chat_files_declared check (declared_bytes between 1 and 10485760),
  size_bytes integer constraint chat_files_size check (size_bytes between 1 and 10485760),
  small_bytes integer not null default 0 constraint chat_files_small check (small_bytes between 0 and 65536),
  width integer constraint chat_files_width check (width between 1 and 20000),
  height integer constraint chat_files_height check (height between 1 and 20000),
  duration_ms integer constraint chat_files_duration check (duration_ms between 1 and 305000),
  -- The random part of its names in the bucket. Never the id, which its sender's device chose.
  storage_key uuid not null default gen_random_uuid() constraint chat_files_storage_key unique,
  -- A photo's small one has a name of its own for each try at storing it.
  small_key uuid,
  created_at timestamptz not null default clock_timestamp(),
  -- When its sender last began, or went on with, sending it.
  touched_at timestamptz not null default clock_timestamp(),
  -- When it took its place among those on their way. It ends 3 hours later, however often it is touched.
  begun_at timestamptz not null default clock_timestamp(),
  -- The server has read, cleaned and stored it.
  ready_at timestamptz,
  -- A message holds it.
  sent_at timestamptz,
  -- That message was removed: nobody opens it any more.
  removed_at timestamptz,
  -- Its bytes are gone (or were never accepted).
  file_deleted_at timestamptz,
  -- Never sent, and its bytes let go 3 hours after its sender last touched it. Begun again, it goes on.
  expired_at timestamptz,
  -- The holding object, kept empty while an upload address could still be used, is gone.
  holding_cleared_at timestamptz,
  constraint chat_files_type check (private.chat_file_mime(kind, file_ext) is not null),
  constraint chat_files_document_name check (kind = 'document' or file_name is null),
  constraint chat_files_ready check ((ready_at is null) = (size_bytes is null)),
  constraint chat_files_sent check (sent_at is null or ready_at is not null),
  -- The name stays until its bytes are gone.
  constraint chat_files_small_key check (small_bytes = 0 or small_key is not null),
  constraint chat_files_expired check (expired_at is null or (sent_at is null and ready_at is null)),
  constraint chat_files_removed check (removed_at is null or (sent_at is not null and file_name is null)),
  constraint chat_files_in_chat_key unique (organisation_id, conversation_id, id),
  constraint chat_files_conversation_fkey foreign key (organisation_id, conversation_id)
    references public.chat_conversations (organisation_id, id)
);

create index chat_files_uploader_idx on private.chat_files (uploader_user_id, created_at);
create index chat_files_company_day_idx on private.chat_files (organisation_id, created_at);
create index chat_files_kept_idx on private.chat_files (organisation_id)
  include (size_bytes, small_bytes) where file_deleted_at is null and ready_at is not null;
create index chat_files_unsent_idx on private.chat_files (begun_at) where sent_at is null;
create index chat_files_removed_idx on private.chat_files (removed_at)
  where removed_at is not null and file_deleted_at is null;
create index chat_files_holding_idx on private.chat_files (organisation_id, touched_at)
  where holding_cleared_at is null;

comment on table private.chat_files is
  'Slice 14.4a: one photo, document or voice note in team chat. Read and written only by the chat functions; its name never goes into the audit log, logs, exports or Lira.';

alter table private.chat_files enable row level security;
revoke all on table private.chat_files from public, anon, authenticated, service_role;

-- Each thing about a file happens once and in order. Only one never sent is forgotten, after a day.
create function private.chat_files_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_moves text[] := array['touched_at', 'ready_at', 'size_bytes', 'small_bytes', 'width', 'height',
    'duration_ms', 'sent_at', 'removed_at', 'file_name', 'file_deleted_at', 'holding_cleared_at',
    'small_key', 'expired_at', 'begun_at'];
  v_read text[] := array['ready_at', 'size_bytes', 'small_bytes', 'small_key', 'width', 'height', 'duration_ms'];
begin
  if tg_op = 'DELETE' then
    if old.sent_at is null and old.touched_at < clock_timestamp() - interval '1 day' then
      return old;
    end if;
  elsif (to_jsonb(new) - v_moves) = (to_jsonb(old) - v_moves)
    and new.touched_at >= old.touched_at
    and (new.begun_at = old.begun_at or (old.expired_at is not null and new.expired_at is null))
    -- Let go and begun again only while it was never sent and not given up.
    and (new.expired_at is not distinct from old.expired_at
      or (old.sent_at is null and old.file_deleted_at is null))
    -- What the server read is written once, forgotten only when its bytes are let go, and never written
    -- for one whose bytes are gone.
    and ((old.ready_at is null and old.file_deleted_at is null)
      or (old.expired_at is null and new.expired_at is not null)
      or (new.small_key is null and old.expired_at is not null)
      or not exists (
      select 1 from unnest(v_read) c where to_jsonb(new) -> c is distinct from to_jsonb(old) -> c))
    and (new.sent_at is not distinct from old.sent_at
      or (old.sent_at is null and old.file_deleted_at is null))
    and (old.removed_at is null or new.removed_at is not distinct from old.removed_at)
    and (new.file_name is not distinct from old.file_name
      or (new.file_name is null and new.removed_at is not null))
    and (old.file_deleted_at is null or new.file_deleted_at is not distinct from old.file_deleted_at)
    and (old.holding_cleared_at is null or new.holding_cleared_at is not distinct from old.holding_cleared_at
      or (old.expired_at is not null and new.expired_at is null))
  then
    return new;
  end if;
  raise exception 'A file in a chat is kept as it was.' using errcode = 'MLFI7';
end;
$$;

revoke all on function private.chat_files_guard() from public, anon, authenticated;

create trigger chat_files_guard_update before update on private.chat_files
  for each row execute function private.chat_files_guard();
create trigger chat_files_guard_delete before delete on private.chat_files
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.chat_files_guard();
create trigger chat_files_no_truncate before truncate on private.chat_files
  for each statement execute function private.append_only_no_truncate();
alter table private.chat_files enable always trigger chat_files_guard_update;
alter table private.chat_files enable always trigger chat_files_guard_delete;
alter table private.chat_files enable always trigger chat_files_no_truncate;

-- ---------------------------------------------------------------------------------------------
-- 3. Messages hold a file
-- ---------------------------------------------------------------------------------------------

alter table public.chat_messages
  add column file_id uuid,
  add constraint chat_messages_file_fkey foreign key (organisation_id, conversation_id, file_id)
    references private.chat_files (organisation_id, conversation_id, id),
  drop constraint chat_messages_removed,
  add constraint chat_messages_removed check (
    case when removed_at is null then body is not null or file_id is not null else body is null end
  );
create unique index chat_messages_file_key on public.chat_messages (file_id) where file_id is not null;

comment on column public.chat_messages.file_id is
  'Slice 14.4a: the file it holds (private.chat_files). Stays after a removal; the file then opens for nobody.';

alter table private.chat_message_history add column file_name text;
comment on column private.chat_message_history.file_name is
  'Slice 14.4a: the name of the document in a removed message. The words are empty when it had none.';

create or replace function private.chat_messages_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_file_name text; -- 14.4a
begin
  if tg_op <> 'UPDATE'
    or (to_jsonb(new) - array['body', 'edited_at', 'removed_at'])
      <> (to_jsonb(old) - array['body', 'edited_at', 'removed_at']) then
    raise exception 'Messages, and who was in a chat, are kept as they were.' using errcode = 'MLCHD';
  end if;
  if old.removed_at is not null then
    raise exception 'That message was removed.' using errcode = 'MLCHA';
  end if;
  if new.removed_at is null
    and old.created_at < clock_timestamp() - make_interval(mins => private.chat_limit('edit_minutes')) then
    raise exception 'A message can be edited for 15 minutes after it is sent.' using errcode = 'MLCHA';
  end if;
  if new.removed_at is null and (new.edited_at is null or new.body is not distinct from old.body) then
    raise exception 'Messages, and who was in a chat, are kept as they were.' using errcode = 'MLCHD';
  end if;
  -- 14.4a: a removed message closes its file at once, in the same statement.
  if new.removed_at is not null and old.file_id is not null then
    select f.file_name into v_file_name from private.chat_files f where f.id = old.file_id;
    update private.chat_files f set removed_at = new.removed_at, file_name = null where f.id = old.file_id;
  end if;
  insert into private.chat_message_history (organisation_id, message_id, body, change, changed_by, file_name)
  values (old.organisation_id, old.id, coalesce(old.body, ''), -- 14.4a: a file with no words
    case when new.removed_at is null then 'edited' else 'removed' end, old.sender_user_id, v_file_name);
  return new;
end;
$$;

-- What the screens are told about a file.
create function private.chat_file_json(p_file private.chat_files)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case when p_file.id is not null then jsonb_build_object(
    'id', p_file.id, 'kind', p_file.kind, 'ext', p_file.file_ext, 'name', p_file.file_name,
    'bytes', p_file.size_bytes, 'small_bytes', p_file.small_bytes, 'width', p_file.width,
    'height', p_file.height, 'duration_ms', p_file.duration_ms) end
$$;

revoke all on function private.chat_file_json(private.chat_files) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Space
-- ---------------------------------------------------------------------------------------------

-- Its names in the bucket: where the sender uploads, then the file as the server wrote it, and a
-- photo's small one. src/server/chat/files.ts makes the same.
create function private.chat_file_names(p_organisation_id uuid, p_storage_key uuid, p_small_key uuid)
returns table (holding text, file text, small text)
language sql
immutable
set search_path = ''
as $$
  select p_organisation_id::text || '/in/' || p_storage_key::text,
    p_organisation_id::text || '/' || p_storage_key::text,
    p_organisation_id::text || '/' || p_storage_key::text || '-' || p_small_key::text
$$;

revoke all on function private.chat_file_names(uuid, uuid, uuid) from public, anon, authenticated;

-- Bytes kept, for one company or for all: files on show, removed ones in their 7 days, and what is left
-- where they were uploaded until the job clears it (an address works for 2 hours, so also after one was
-- let go). One on its way in counts, for its company, as what
-- its sender said or what is really there, whichever is more; for all customers as the 10 MB its address
-- would take, because nothing holds a browser to what it said.
create function private.chat_file_bytes(p_organisation_id uuid)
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
    + coalesce((select sum(case when f.ready_at is not null or f.expired_at is not null then coalesce((o.metadata ->> 'size')::bigint, 0)
          when p_organisation_id is null then private.chat_limit('file_bytes')
          else greatest(f.declared_bytes, coalesce((o.metadata ->> 'size')::bigint, 0)) end)
      from private.chat_files f
      cross join lateral private.chat_file_names(f.organisation_id, f.storage_key, f.small_key) n
      left join storage.objects o on o.bucket_id = 'chat-files' and o.name = n.holding
      where f.holding_cleared_at is null and f.file_deleted_at is null
        and (p_organisation_id is null or f.organisation_id = p_organisation_id)), 0)::bigint
$$;

-- Files begun and not yet checked, for one company or for all.
create function private.chat_files_going(p_organisation_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select count(*) from private.chat_files f
  where f.sent_at is null and f.ready_at is null and f.file_deleted_at is null and f.expired_at is null
    and (p_organisation_id is null or f.organisation_id = p_organisation_id)
$$;

revoke all on function private.chat_files_going(uuid) from public, anon, authenticated;

-- Every file of the app, chat's included.
create function private.all_file_bytes()
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum((o.metadata ->> 'size')::bigint), 0)::bigint from storage.objects o
$$;

revoke all on function private.chat_file_bytes(uuid) from public, anon, authenticated;
revoke all on function private.all_file_bytes() from public, anon, authenticated;

-- What one company keeps and may keep, for its managers (Settings, and the menu that adds a file).
create function private.chat_file_space(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card() or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = private.session_uid()
      and m.packs && private.manager_packs()
  ) then
    raise exception 'Only a manager sees this.' using errcode = '42501';
  end if;
  return jsonb_build_object('kept_bytes', private.chat_file_bytes(p_organisation_id),
    'most_bytes', (select c.company_bytes from private.chat_file_ceilings(p_organisation_id) c));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Sending one
-- ---------------------------------------------------------------------------------------------

-- A person begins, or goes on with, sending a file to a chat they are in and may send to. Asked again
-- with the same id it is the same file, so a bad network never counts it twice. Returns 'started'
-- (upload it, then have the server check it) or 'ready' (checked before: send the message).
create function private.chat_file_start(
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

-- One's own file as the server needs it to read and store it. Asks again that the person may send.
create function private.chat_file_mine(p_organisation_id uuid, p_file_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, true);
  v_file private.chat_files;
begin
  select f.* into v_file from private.chat_files f
  where f.id = p_file_id and f.organisation_id = p_organisation_id and f.uploader_user_id = v_uid
    and f.file_deleted_at is null and f.removed_at is null and f.expired_at is null;
  if not found then
    raise exception 'Choose the file again.' using errcode = 'MLFI6';
  end if;
  perform private.chat_stay(p_organisation_id, v_file.conversation_id, v_uid);
  return jsonb_build_object('kind', v_file.kind, 'ext', v_file.file_ext, 'key', v_file.storage_key,
    'bytes', v_file.declared_bytes, 'small_key', v_file.small_key,
    'state', case when v_file.sent_at is not null then 'sent' when v_file.ready_at is not null then 'ready'
      else 'started' end);
end;
$$;

-- The server has stored what it checked. Its key only, for the person it verified. False when another try
-- was first: what this one stored of its own (the small photo) is then the server's to delete.
create function private.chat_file_ready(
  p_actor uuid, p_organisation_id uuid, p_file_id uuid, p_bytes integer, p_small_bytes integer,
  p_small_key uuid, p_width integer, p_height integer, p_duration_ms integer
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_file private.chat_files;
  v_name text;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server does this.' using errcode = '42501';
  end if;
  select f.* into v_file from private.chat_files f
  where f.id = p_file_id and f.organisation_id = p_organisation_id and f.uploader_user_id = p_actor
    and f.file_deleted_at is null and f.expired_at is null
  for update;
  if not found then
    raise exception 'Choose the file again.' using errcode = 'MLFI6';
  end if;
  if v_file.ready_at is not null then
    return false;
  end if;
  select n.file into v_name from private.chat_file_names(p_organisation_id, v_file.storage_key, null) n;
  -- It is there, as it was said to be.
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'chat-files' and o.name = v_name
      and (o.metadata ->> 'size')::bigint = p_bytes
      and o.metadata ->> 'mimetype' = private.chat_file_mime(v_file.kind, v_file.file_ext)
  ) then
    raise exception 'Choose the file again.' using errcode = 'MLFI6';
  end if;
  if (v_file.kind = 'photo') <> (p_width is not null and p_height is not null)
    or (v_file.kind = 'voice') <> (p_duration_ms is not null)
    or (v_file.kind <> 'photo' and coalesce(p_small_bytes, 0) <> 0) then
    raise exception 'A file''s details don''t fit its kind.' using errcode = '22023';
  end if;
  update private.chat_files f
  set ready_at = clock_timestamp(), size_bytes = p_bytes, small_bytes = coalesce(p_small_bytes, 0),
    small_key = p_small_key, width = p_width, height = p_height, duration_ms = p_duration_ms
  where f.id = v_file.id;
  return true;
end;
$$;

-- The server refused the file, or its sender gave it up. Said before its bytes are deleted, and only when
-- true are they: one a message took a moment before keeps them. The server's key only.
create function private.chat_file_dropped(p_actor uuid, p_organisation_id uuid, p_file_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server does this.' using errcode = '42501';
  end if;
  update private.chat_files f set file_deleted_at = clock_timestamp()
  where f.id = p_file_id and f.organisation_id = p_organisation_id and f.uploader_user_id = p_actor
    and f.sent_at is null and f.file_deleted_at is null;
  return found;
end;
$$;

drop function public.chat_send(uuid, uuid, uuid, text);
drop function private.chat_send(uuid, uuid, uuid, text);

-- 14.4a: p_with_file, for a message whose file was started and checked under the same key.
create function private.chat_send(
  p_organisation_id uuid, p_conversation_id uuid, p_client_key uuid, p_body text, p_with_file boolean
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
  perform private.chat_stay(p_organisation_id, p_conversation_id, v_uid);

  select m.* into v_msg from public.chat_messages m
  where m.sender_user_id = v_uid and m.client_key = p_client_key;
  if found then
    if v_msg.conversation_id <> p_conversation_id then
      raise exception 'That message was already sent in another chat.' using errcode = 'MLCHE';
    end if;
    -- 14.4a: a removed one's file is told to nobody.
    select f.* into v_file from private.chat_files f where f.id = v_msg.file_id and f.removed_at is null;
    return jsonb_build_object('id', v_msg.id, 'seq', v_msg.seq, 'created_at', v_msg.created_at,
      'repeated', true, 'file', private.chat_file_json(v_file));
  end if;

  perform private.chat_assert_open(v_chat);
  perform private.chat_check_pace(v_uid);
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
    (organisation_id, conversation_id, seq, sender_user_id, client_key, body, file_id)
  values (p_organisation_id, p_conversation_id, v_chat.last_seq + 1, v_uid, p_client_key, v_body, v_file.id)
  returning * into v_msg;
  update public.chat_conversations c
  set last_seq = v_msg.seq, active_at = greatest(c.active_at, v_msg.created_at)
  where c.id = p_conversation_id;
  insert into public.chat_reads (organisation_id, conversation_id, user_id, read_seq)
  values (p_organisation_id, p_conversation_id, v_uid, v_msg.seq)
  on conflict (conversation_id, user_id)
  do update set read_seq = excluded.read_seq, read_at = excluded.read_at;
  perform private.chat_signal(p_organisation_id, p_conversation_id);
  return jsonb_build_object('id', v_msg.id, 'seq', v_msg.seq, 'created_at', v_msg.created_at,
    'repeated', false, 'file', private.chat_file_json(v_file));
end;
$$;

-- 14.5's, for a message with a file too.
drop function public.chat_send_urgent(uuid, uuid, uuid, text);
drop function private.chat_send_urgent(uuid, uuid, uuid, text);

-- chat_send, for a manager who marks it urgent: it alerts people outside their hours, and again when
-- they were alerted already. Limited, and the log says how many people, never who or which chat.
create function private.chat_send_urgent(
  p_organisation_id uuid, p_conversation_id uuid, p_client_key uuid, p_body text, p_with_file boolean -- 14.4a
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
  v_sent := private.chat_send(p_organisation_id, p_conversation_id, p_client_key, p_body, p_with_file); -- 14.4a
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

-- ---------------------------------------------------------------------------------------------
-- 6. Reading
-- ---------------------------------------------------------------------------------------------

-- Of these files, those the caller may open now: in a message they may read, in a chat they are in
-- now, not removed. Asked every time; the rest are left out without a word.
create function private.chat_files_open(p_organisation_id uuid, p_file_ids uuid[])
returns table (id uuid, key uuid, small_key uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
begin
  return query
    select f.id, f.storage_key, f.small_key
    from public.chat_messages m
    -- The stays that are theirs now, as 14.3 reads them: a group the app made, only while they belong.
    join private.chat_stays_now(p_organisation_id, v_uid) c
      on c.conversation_id = m.conversation_id and c.from_seq <= m.seq
    join private.chat_files f on f.id = m.file_id
    where m.organisation_id = p_organisation_id and m.file_id = any (p_file_ids[1:50])
      and m.removed_at is null and f.removed_at is null and f.file_deleted_at is null;
end;
$$;

drop function public.chat_list(uuid, timestamptz, uuid, integer);
drop function private.chat_list(uuid, timestamptz, uuid, integer);

create function private.chat_list(
  p_organisation_id uuid, p_before_at timestamptz, p_before_id uuid, p_limit integer
)
returns table (
  conversation_id uuid, kind text, title text, other_user_id uuid, active_at timestamptz,
  last_seq bigint, unread bigint, last_sender_id uuid, last_sender_name text, last_body text,
  last_removed boolean, muted boolean, last_file jsonb -- 14.4a
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
  v_manager boolean; -- 14.3
begin
  perform private.chat_settle_mine(p_organisation_id, v_uid); -- 14.3
  select p.is_manager into v_manager from private.chat_people(p_organisation_id, array[v_uid]) p; -- 14.3
  return query
    with page as materialized (
      select c.id, c.kind, c.title, c.source_id, c.active_at, c.last_seq, s.from_seq,
        case when c.kind = 'direct' then case when c.user_low = v_uid then c.user_high else c.user_low end end
          as other_id
      from private.chat_stays_now(p_organisation_id, v_uid) s -- 14.3
      join public.chat_conversations c on c.id = s.conversation_id
      where (c.kind <> 'direct' or c.last_seq > 0 or c.created_by = v_uid)
        and (p_before_id is null or (c.active_at, c.id) < (p_before_at, p_before_id))
      order by c.active_at desc, c.id desc
      limit least(greatest(coalesce(p_limit, 30), 1), 100)
    ),
    shown as materialized (
      select g.*, m.sender_user_id, left(m.body, 140) as body, m.removed_at,
        case when m.removed_at is null then private.chat_file_json(f) end as file, -- 14.4a
        greatest(0, g.last_seq - greatest(coalesce(r.read_seq, 0), g.from_seq - 1)) as unread
      from page g
      left join public.chat_messages m
        on m.conversation_id = g.id and m.seq = g.last_seq and g.last_seq >= g.from_seq
      left join private.chat_files f on f.id = m.file_id -- 14.4a
      left join public.chat_reads r on r.conversation_id = g.id and r.user_id = v_uid
    ),
    names as materialized (
      select n.user_id, n.name from private.chat_names(p_organisation_id, array(
        select x.other_id from shown x union select x.sender_user_id from shown x)) n
    )
    select x.id, x.kind, coalesce(x.title, o.name, private.chat_group_title(p_organisation_id, x.kind, x.source_id, v_manager)), x.other_id, x.active_at, x.last_seq, x.unread,
      x.sender_user_id, w.name, x.body, x.removed_at is not null,
      exists (select 1 from public.chat_mutes q where q.conversation_id = x.id and q.user_id = v_uid), -- 14.3
      x.file -- 14.4a
    from shown x
    left join names o on o.user_id = x.other_id
    left join names w on w.user_id = x.sender_user_id
    order by x.active_at desc, x.id desc;
end;
$$;

drop function public.chat_messages_page(uuid, uuid, bigint, bigint, integer);
drop function private.chat_messages_page(uuid, uuid, bigint, bigint, integer);

create function private.chat_messages_page(
  p_organisation_id uuid, p_conversation_id uuid, p_before_seq bigint, p_after_seq bigint, p_limit integer
)
returns table (
  id uuid, seq bigint, sender_user_id uuid, sender_name text, mine boolean, body text,
  created_at timestamptz, edited_at timestamptz, removed_at timestamptz, file jsonb -- 14.4a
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
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
begin
  return query
    with page as materialized (
      (select m.* from public.chat_messages m
       where p_after_seq is not null and m.conversation_id = p_conversation_id
         and m.seq >= v_stay.from_seq and m.seq > p_after_seq
       order by m.seq limit v_limit)
      union all
      (select m.* from public.chat_messages m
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
      case when g.removed_at is null then private.chat_file_json(f) end -- 14.4a
    from page g
    left join names n on n.user_id = g.sender_user_id
    left join private.chat_files f on f.id = g.file_id -- 14.4a
    order by g.seq;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. Clearing up (an hourly job of its own, the server's key only)
-- ---------------------------------------------------------------------------------------------

-- Whether a removed file is kept past its 7 days: 14.6 restates it, for a reported message.
create function private.chat_file_held(p_file_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$ select false $$;

revoke all on function private.chat_file_held(uuid) from public, anon, authenticated;

-- What the hourly job deletes, with the names of the objects.
-- 'expire': never sent, 3 hours after it was begun, whatever has touched it since. Let go here, first, so
--   nothing sends it while its bytes are being deleted; begun again, it is uploaded again.
-- 'forget': the same, a day on: it no longer counts for its sender's day, and its record goes too.
-- 'delete': its message was removed 7 days ago. 'holding': what is left where a file was uploaded, once
--   no address for it works any more: for one let go, whatever was still put there afterwards.
create function private.chat_files_to_sweep(p_limit integer)
returns table (file_id uuid, what text, names text[])
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server does this.' using errcode = '42501';
  end if;
  return query
    with old as materialized (
      select f.id, f.organisation_id, f.storage_key, f.small_key from private.chat_files f
      where f.sent_at is null and f.file_deleted_at is null and f.expired_at is null
        and f.begun_at < clock_timestamp() - interval '3 hours'
      limit 100
      for update skip locked
    ),
    let_go as (
      update private.chat_files f
      set expired_at = clock_timestamp(), ready_at = null, size_bytes = null, small_bytes = 0,
        width = null, height = null, duration_ms = null
      from old where f.id = old.id
      returning f.id
    )
    select old.id, 'expire'::text, array_remove(array[n.holding, n.file, n.small], null)
    from old join let_go on let_go.id = old.id
    cross join lateral private.chat_file_names(old.organisation_id, old.storage_key, old.small_key) n;
  return query
    with due as (
      (select f.id, f.organisation_id, f.storage_key, f.small_key, 'forget' as what from private.chat_files f
       where f.sent_at is null and f.touched_at < clock_timestamp() - interval '25 hours'
         and (f.expired_at is not null or f.file_deleted_at is not null)
       limit 300)
      union all
      -- One let go whose small photo couldn't be deleted at the time.
      (select f.id, f.organisation_id, f.storage_key, f.small_key, 'expire' from private.chat_files f
       where f.expired_at < clock_timestamp() - interval '10 minutes' and f.small_key is not null
         and f.sent_at is null
       limit 300)
      union all
      (select f.id, f.organisation_id, f.storage_key, f.small_key, 'delete' from private.chat_files f
       where f.removed_at < clock_timestamp() - make_interval(days => private.chat_limit('removed_file_days'))
         and f.file_deleted_at is null and not private.chat_file_held(f.id)
       limit 300)
      union all
      (select f.id, f.organisation_id, f.storage_key, f.small_key, 'holding' from private.chat_files f
       where f.holding_cleared_at is null and f.touched_at < clock_timestamp() - interval '3 hours'
         and (f.sent_at is not null or f.expired_at < clock_timestamp() - interval '2 hours')
       limit 300)
    )
    select d.id, d.what, array_remove(
      case d.what when 'forget' then array[n.holding, n.file, n.small]
        when 'holding' then array[n.holding] else array[n.file, n.small] end, null)
    from due d cross join lateral private.chat_file_names(d.organisation_id, d.storage_key, d.small_key) n
    limit least(greatest(coalesce(p_limit, 300), 1), 300);
end;
$$;

-- The server deleted those objects. Each is looked at again: one still there isn't marked.
create function private.chat_files_swept(p_file_ids uuid[], p_what text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_done integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server does this.' using errcode = '42501';
  end if;
  if p_what = 'forget' then
    delete from private.chat_files f
    where f.id = any (p_file_ids) and f.sent_at is null
      and f.touched_at < clock_timestamp() - interval '25 hours'
      and not exists (
        select 1 from private.chat_file_names(f.organisation_id, f.storage_key, f.small_key) n
        join storage.objects o on o.bucket_id = 'chat-files' and o.name in (n.holding, n.file, n.small));
  elsif p_what = 'expire' then
    -- The small photo's name goes once it is gone; the rest is a name of its own again when begun again.
    update private.chat_files f set small_key = null
    where f.id = any (p_file_ids) and f.expired_at is not null and f.small_key is not null
      and not exists (
        select 1 from private.chat_file_names(f.organisation_id, f.storage_key, f.small_key) n
        join storage.objects o on o.bucket_id = 'chat-files' and o.name = n.small);
  elsif p_what = 'delete' then
    update private.chat_files f set file_deleted_at = clock_timestamp()
    where f.id = any (p_file_ids) and f.removed_at is not null and f.file_deleted_at is null
      and not exists (
        select 1 from private.chat_file_names(f.organisation_id, f.storage_key, f.small_key) n
        join storage.objects o on o.bucket_id = 'chat-files' and o.name in (n.file, n.small));
  elsif p_what = 'holding' then
    update private.chat_files f set holding_cleared_at = clock_timestamp()
    where f.id = any (p_file_ids) and f.holding_cleared_at is null
      and (f.sent_at is not null or f.expired_at is not null)
      and not exists (
        select 1 from private.chat_file_names(f.organisation_id, f.storage_key, f.small_key) n
        join storage.objects o on o.bucket_id = 'chat-files' and o.name = n.holding);
  else
    raise exception 'Unknown step.' using errcode = '22023';
  end if;
  get diagnostics v_done = row_count;
  return v_done;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 8. Public wrappers
-- ---------------------------------------------------------------------------------------------

create function public.chat_send(
  p_organisation_id uuid, p_conversation_id uuid, p_client_key uuid, p_body text,
  p_with_file boolean default false
)
returns jsonb language sql volatile security invoker set search_path = ''
as $$
  select private.chat_send(p_organisation_id, p_conversation_id, p_client_key, p_body, coalesce(p_with_file, false))
$$;

create function public.chat_send_urgent(
  p_organisation_id uuid, p_conversation_id uuid, p_client_key uuid, p_body text,
  p_with_file boolean default false
)
returns jsonb language sql volatile security invoker set search_path = ''
as $$
  select private.chat_send_urgent(p_organisation_id, p_conversation_id, p_client_key, p_body, coalesce(p_with_file, false))
$$;

create function public.chat_list(
  p_organisation_id uuid, p_before_at timestamptz default null, p_before_id uuid default null,
  p_limit integer default 30
)
returns table (
  conversation_id uuid, kind text, title text, other_user_id uuid, active_at timestamptz,
  last_seq bigint, unread bigint, last_sender_id uuid, last_sender_name text, last_body text,
  last_removed boolean, muted boolean, last_file jsonb
)
language sql volatile security invoker set search_path = ''
as $$ select * from private.chat_list(p_organisation_id, p_before_at, p_before_id, p_limit) $$;

create function public.chat_messages_page(
  p_organisation_id uuid, p_conversation_id uuid, p_before_seq bigint default null,
  p_after_seq bigint default null, p_limit integer default 50
)
returns table (
  id uuid, seq bigint, sender_user_id uuid, sender_name text, mine boolean, body text,
  created_at timestamptz, edited_at timestamptz, removed_at timestamptz, file jsonb
)
language sql stable security invoker set search_path = ''
as $$
  select * from private.chat_messages_page(
    p_organisation_id, p_conversation_id, p_before_seq, p_after_seq, p_limit)
$$;

create function public.chat_file_start(
  p_organisation_id uuid, p_conversation_id uuid, p_file_id uuid, p_kind text, p_ext text,
  p_bytes integer, p_name text default null
)
returns jsonb language sql volatile security invoker set search_path = ''
as $$
  select private.chat_file_start(
    p_organisation_id, p_conversation_id, p_file_id, p_kind, p_ext, p_name, p_bytes)
$$;

create function public.chat_file_mine(p_organisation_id uuid, p_file_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.chat_file_mine(p_organisation_id, p_file_id) $$;

create function public.chat_files_open(p_organisation_id uuid, p_file_ids uuid[])
returns table (id uuid, key uuid, small_key uuid)
language sql stable security invoker set search_path = ''
as $$ select * from private.chat_files_open(p_organisation_id, p_file_ids) $$;

create function public.chat_file_space(p_organisation_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.chat_file_space(p_organisation_id) $$;

create function public.chat_file_ready(
  p_actor uuid, p_organisation_id uuid, p_file_id uuid, p_bytes integer, p_small_bytes integer default 0,
  p_small_key uuid default null, p_width integer default null, p_height integer default null,
  p_duration_ms integer default null
)
returns boolean language sql volatile security invoker set search_path = ''
as $$
  select private.chat_file_ready(p_actor, p_organisation_id, p_file_id, p_bytes, p_small_bytes,
    p_small_key, p_width, p_height, p_duration_ms)
$$;

create function public.chat_file_dropped(p_actor uuid, p_organisation_id uuid, p_file_id uuid)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.chat_file_dropped(p_actor, p_organisation_id, p_file_id) $$;

create function public.chat_files_to_sweep(p_limit integer default 300)
returns table (file_id uuid, what text, names text[])
language sql volatile security invoker set search_path = ''
as $$ select * from private.chat_files_to_sweep(p_limit) $$;

create function public.chat_files_swept(p_file_ids uuid[], p_what text)
returns integer language sql volatile security invoker set search_path = ''
as $$ select private.chat_files_swept(p_file_ids, p_what) $$;

do $$
declare
  v_fn record;
begin
  for v_fn in
    select p.oid::regprocedure as f,
      p.proname in ('chat_file_ready', 'chat_file_dropped', 'chat_files_to_sweep', 'chat_files_swept') as server
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.proname in (
      'chat_send', 'chat_send_urgent', 'chat_list', 'chat_messages_page', 'chat_file_start', 'chat_file_mine',
      'chat_files_open', 'chat_file_space', 'chat_file_ready', 'chat_file_dropped',
      'chat_files_to_sweep', 'chat_files_swept')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn.f);
    execute format('grant execute on function %s to %I', v_fn.f,
      case when v_fn.server then 'service_role' else 'authenticated' end);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 9. The admin portal's system health: how full, in counts and bytes only
-- ---------------------------------------------------------------------------------------------

create function private.chat_files_health()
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

revoke all on function private.chat_files_health() from public, anon, authenticated;

do $$
declare
  v_def text := pg_get_functiondef('private.platform_admin_system_health()'::regprocedure);
  v_old text := '''closures'', v_closures,';
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'private.platform_admin_system_health is not the definition expected';
  end if;
  execute replace(v_def, v_old, v_old || E'\n    ''chat_files'', private.chat_files_health(), -- 14.4a');
end;
$$;

-- The same alone, for the line at the top of the admin portal once chat is 80% full.
create function private.platform_admin_chat_files()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('read');
  return private.chat_files_health();
end;
$$;

create function public.platform_admin_chat_files()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.platform_admin_chat_files() $$;

revoke all on function private.platform_admin_chat_files() from public, anon, service_role;
revoke all on function public.platform_admin_chat_files() from public, anon, service_role;
grant execute on function private.platform_admin_chat_files() to authenticated;
grant execute on function public.platform_admin_chat_files() to authenticated;

-- The hourly job, for its record on the System page (AP.4). The list is patched, so a sibling's stays.
do $$
declare
  v_def text := pg_get_functiondef('private.platform_job_names()'::regprocedure);
  v_old text := '''subscriptions''';
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'private.platform_job_names is not the definition expected';
  end if;
  execute replace(v_def, v_old, v_old || ', ''chat-files''');
end;
$$;
