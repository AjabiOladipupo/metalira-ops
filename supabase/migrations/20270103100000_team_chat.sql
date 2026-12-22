-- Slice 14.0: team chat foundations (docs/PHASE_14.md "14.0 design").
--
-- 1. organisations.chat_mode: 'off' (every company), 'managers' or 'everyone'. Changed only through
--    set_company_chat: an owner, on screen, never through Lira, not on the Services plan. AP.4's
--    off-switch gains the feature 'chat'.
-- 2. public.chat_conversations, chat_members, chat_messages, chat_reads and
--    private.chat_message_history (the words before an edit or a removal, for 14.6's reports).
--    Members of a company write none of them directly; the functions below do.
-- 3. private.chat_people(company, users): who can use chat now (a manager login, or a worker-app
--    login whose employment is active). private.chat_reach(company, from, to): who that person may
--    message. The one place that decides; it reads the records as they are, so a change counts at
--    once.
-- 4. Nobody reads a chat they aren't in: no policy or function has an owner, HR or admin branch.
--    Message text goes into no audit row, no error message and no signal. The company export leaves
--    the chat tables out (14.6 completes a person's own copy).
-- 5. Live signals: realtime.send on one private channel a person ('chat:<user id>'), in the
--    transaction that saves the message, holding the conversation id only. realtime.messages gets
--    one policy: receive on one's own channel. None to send.
--
-- Restated with the lines marked "14.0" only: private.platform_feature_names,
-- private.feature_kill_refuse, private.data_export_tables.
--
-- No private.area_tables row for the chat tables: a chat belongs to the people in it, not to a part
-- of the app a custom role shows or hides, and no area may open one. No private.section_tables row:
-- chat isn't part of Clients and billing or Projects.
--
-- Refusals: MLCH0 through Lira; MLCH1 chat is off for the company or the person; MLCH2 the Services
-- plan; MLCH3 can't message this person; MLCH4 no such chat or message for you; MLCH5 empty or too
-- long; MLCH6 too many this minute; MLCH7 too many today; MLCH8 too many new chats or people added
-- this hour; MLCH9 a group's size; MLCHA too late to change; MLCHB only managers in the group;
-- MLCHC the group's name; MLCHD kept as written; MLCHE the key was used in another chat; MLCHF read,
-- not send; MLCHG can't leave this kind of chat. MLFK1 paused by Metalira support and MLSU1 read-only or suspended, as elsewhere.

-- ---------------------------------------------------------------------------------------------
-- 1. The switch
-- ---------------------------------------------------------------------------------------------

alter table public.organisations
  add column chat_mode text not null default 'off'
    constraint organisations_chat_mode_value check (chat_mode in ('off', 'managers', 'everyone'));

comment on column public.organisations.chat_mode is
  'Slice 14.0: team chat is off, on for managers, or on for everyone. Changed only through set_company_chat.';

revoke update (chat_mode) on table public.organisations from anon, authenticated;

create or replace function private.platform_feature_names()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['lira', 'worker_lira', 'client_emails', 'payment_reminders', 'imports', 'self_onboarding',
    'chat'] -- 14.0
$$;

alter table private.platform_feature_kills drop constraint platform_feature_kills_feature;
alter table private.platform_feature_kills add constraint platform_feature_kills_feature check (
  feature in ('lira', 'worker_lira', 'client_emails', 'payment_reminders', 'imports', 'self_onboarding',
    'chat')
);

create or replace function private.feature_kill_refuse(p_organisation_id uuid, p_feature text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_organisation_id is not null and private.feature_killed(p_organisation_id, p_feature) then
    raise exception '% paused by Metalira support. Contact Metalira support for more.',
      case p_feature
        when 'lira' then 'Lira is'
        when 'worker_lira' then 'Lira in the worker app is'
        when 'client_emails' then 'Emails to clients are'
        when 'payment_reminders' then 'Payment reminders are'
        when 'imports' then 'Employee file imports are'
        when 'self_onboarding' then 'Self-onboarding is'
        when 'chat' then 'Team chat is' -- 14.0
        else 'This is'
      end
      using errcode = 'MLFK1';
  end if;
end;
$$;

-- The numbers, in one place. src/lib/chat.ts holds the same (tests/rls/team-chat.test.ts compares).
create function private.chat_limits()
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
    'edit_minutes', 15
  )
$$;

revoke all on function private.chat_limits() from public, anon, authenticated;

create function private.chat_limit(p_name text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select (private.chat_limits() ->> p_name)::integer
$$;

revoke all on function private.chat_limit(text) from public, anon, authenticated;

-- on, read_only (read, not send), or why there is no chat at all: off, paused, held, plan.
create function private.chat_company_state(p_organisation_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when o.chat_mode = 'off' then 'off'
    when private.feature_killed(o.id, 'chat') then 'paused'
    when private.company_hold(o.id) is not null then 'held'
    when s.status = 'trialing' and s.chosen_plan_code = 'services' then 'plan'
    when s.status <> 'trialing' and s.plan_code = 'services'
      and coalesce(s.chosen_plan_code, 'services') = 'services' then 'plan'
    when s.status = 'read_only' then 'read_only'
    else 'on'
  end
  from public.organisations o
  left join public.company_subscriptions s on s.organisation_id = o.id
  where o.id = p_organisation_id
$$;

revoke all on function private.chat_company_state(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

create table public.chat_conversations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  -- team, site, department and project are the groups 14.3 fills by itself, from source_id.
  kind text not null constraint chat_conversations_kind check (
    kind in ('direct', 'group', 'team', 'site', 'department', 'project')
  ),
  title text constraint chat_conversations_title check (
    title = btrim(title) and char_length(title) between 1 and 80
    and title !~ '[\x01-\x1f\x7f-\x9f<>]'
  ),
  -- The pair of a direct chat, in order, so a pair has one. Logins: no foreign key, because the
  -- chat stays for the other person when a login goes.
  user_low uuid,
  user_high uuid,
  source_id uuid,
  created_by uuid,
  created_at timestamptz not null default clock_timestamp(),
  -- The number of the newest message, and when the list last moved.
  last_seq bigint not null default 0 constraint chat_conversations_last_seq check (last_seq >= 0),
  active_at timestamptz not null default clock_timestamp(),
  constraint chat_conversations_organisation_id_id_key unique (organisation_id, id),
  constraint chat_conversations_pair check (
    case when kind = 'direct'
      then user_low is not null and user_high is not null and user_low < user_high and title is null
      else user_low is null and user_high is null end
  ),
  constraint chat_conversations_group check (kind <> 'group' or (title is not null and source_id is null)),
  constraint chat_conversations_source check (
    kind in ('direct', 'group') or (source_id is not null and created_by is null)
  )
);

create unique index chat_conversations_pair_key
  on public.chat_conversations (organisation_id, user_low, user_high) where kind = 'direct';
create unique index chat_conversations_source_key
  on public.chat_conversations (organisation_id, kind, source_id) where source_id is not null;
create index chat_conversations_made_idx
  on public.chat_conversations (created_by, created_at) where created_by is not null;

comment on table public.chat_conversations is
  'Slice 14.0: one chat. Read only by the people in it. Written only by the chat functions.';

create table public.chat_members (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  conversation_id uuid not null,
  user_id uuid not null,
  -- The first message they may read: 1 from the start, else the next one when they were added.
  from_seq bigint not null constraint chat_members_from_seq check (from_seq >= 1),
  joined_at timestamptz not null default clock_timestamp(),
  added_by uuid,
  left_at timestamptz,
  removed_by uuid,
  constraint chat_members_left check (left_at >= joined_at and (removed_by is null or left_at is not null)),
  constraint chat_members_conversation_fkey foreign key (organisation_id, conversation_id)
    references public.chat_conversations (organisation_id, id)
);

create unique index chat_members_now_key
  on public.chat_members (conversation_id, user_id) where left_at is null;
create index chat_members_user_idx
  on public.chat_members (user_id, organisation_id) include (conversation_id, from_seq) where left_at is null;
-- For the policies: a person's chats, one probe each.
create index chat_members_open_idx
  on public.chat_members (user_id, conversation_id) where left_at is null;
create index chat_members_added_idx
  on public.chat_members (added_by, joined_at) where added_by is not null;

comment on table public.chat_members is
  'Slice 14.0: one stay in a chat. left_at is set once and ends reading at once; coming back is a new row that reads from then on.';

create table public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  conversation_id uuid not null,
  seq bigint not null constraint chat_messages_seq check (seq >= 1),
  sender_user_id uuid not null,
  -- Made by the sender's app before the first try, so a resend is the same message.
  client_key uuid not null,
  -- The words now; null once removed. The words before go to private.chat_message_history.
  body text constraint chat_messages_body check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default clock_timestamp(),
  edited_at timestamptz,
  removed_at timestamptz,
  constraint chat_messages_removed check ((removed_at is null) = (body is not null)),
  constraint chat_messages_organisation_id_id_key unique (organisation_id, id),
  constraint chat_messages_seq_key unique (conversation_id, seq),
  constraint chat_messages_client_key unique (sender_user_id, client_key),
  constraint chat_messages_conversation_fkey foreign key (organisation_id, conversation_id)
    references public.chat_conversations (organisation_id, id)
);

create index chat_messages_sender_idx on public.chat_messages (sender_user_id, created_at);

comment on table public.chat_messages is
  'Slice 14.0: one message. Its text never goes into the audit log, logs, exports or Lira. Changes only by an edit within 15 minutes or a removal; the words before are kept in private.chat_message_history.';

create table public.chat_reads (
  organisation_id uuid not null references public.organisations (id),
  conversation_id uuid not null,
  user_id uuid not null,
  read_seq bigint not null constraint chat_reads_seq check (read_seq >= 0),
  read_at timestamptz not null default clock_timestamp(),
  constraint chat_reads_pkey primary key (conversation_id, user_id),
  constraint chat_reads_conversation_fkey foreign key (organisation_id, conversation_id)
    references public.chat_conversations (organisation_id, id)
);

comment on table public.chat_reads is
  'Slice 14.0: how far a person has read in a chat. Only goes forward.';

create table private.chat_message_history (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id),
  message_id uuid not null,
  body text not null,
  change text not null constraint chat_message_history_change check (change in ('edited', 'removed')),
  changed_by uuid not null,
  changed_at timestamptz not null default clock_timestamp(),
  constraint chat_message_history_message_fkey foreign key (organisation_id, message_id)
    references public.chat_messages (organisation_id, id)
);

create index chat_message_history_message_idx on private.chat_message_history (message_id, id);
create index chat_message_history_by_idx on private.chat_message_history (changed_by, changed_at);

comment on table private.chat_message_history is
  'Slice 14.0: a message''s words before each edit or removal, kept for a reported message (14.6). No signed-in person and no server key reads it.';

revoke all on table private.chat_message_history from public, anon, authenticated, service_role;

-- Guards: what may change, whoever writes.

create function private.chat_conversations_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and new.last_seq >= old.last_seq
    and new.active_at >= old.active_at
    and (to_jsonb(new) - array['last_seq', 'active_at']) = (to_jsonb(old) - array['last_seq', 'active_at']) then
    return new;
  end if;
  raise exception 'Messages, and who was in a chat, are kept as they were.' using errcode = 'MLCHD';
end;
$$;

create function private.chat_members_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and old.left_at is null and new.left_at is not null
    and (to_jsonb(new) - array['left_at', 'removed_by']) = (to_jsonb(old) - array['left_at', 'removed_by']) then
    return new;
  end if;
  raise exception 'Messages, and who was in a chat, are kept as they were.' using errcode = 'MLCHD';
end;
$$;

-- An edit within 15 minutes, or a removal. The words before are kept in the same statement, so no
-- route changes a message without them.
create function private.chat_messages_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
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
  insert into private.chat_message_history (organisation_id, message_id, body, change, changed_by)
  values (old.organisation_id, old.id, old.body,
    case when new.removed_at is null then 'edited' else 'removed' end, old.sender_user_id);
  return new;
end;
$$;

create function private.chat_reads_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and new.read_seq >= old.read_seq
    and (to_jsonb(new) - array['read_seq', 'read_at']) = (to_jsonb(old) - array['read_seq', 'read_at']) then
    return new;
  end if;
  raise exception 'Messages, and who was in a chat, are kept as they were.' using errcode = 'MLCHD';
end;
$$;

create function private.chat_message_history_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Messages, and who was in a chat, are kept as they were.' using errcode = 'MLCHD';
end;
$$;

revoke all on function private.chat_conversations_guard() from public, anon, authenticated;
revoke all on function private.chat_members_guard() from public, anon, authenticated;
revoke all on function private.chat_messages_guard() from public, anon, authenticated;
revoke all on function private.chat_reads_guard() from public, anon, authenticated;
revoke all on function private.chat_message_history_guard() from public, anon, authenticated;

create trigger chat_conversations_guard_update before update on public.chat_conversations
  for each row execute function private.chat_conversations_guard();
create trigger chat_conversations_guard_delete before delete on public.chat_conversations
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.chat_conversations_guard();
create trigger chat_conversations_no_truncate before truncate on public.chat_conversations
  for each statement execute function private.append_only_no_truncate();
create trigger chat_members_guard_update before update on public.chat_members
  for each row execute function private.chat_members_guard();
create trigger chat_members_guard_delete before delete on public.chat_members
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.chat_members_guard();
create trigger chat_members_no_truncate before truncate on public.chat_members
  for each statement execute function private.append_only_no_truncate();
create trigger chat_messages_guard_update before update on public.chat_messages
  for each row execute function private.chat_messages_guard();
create trigger chat_messages_guard_delete before delete on public.chat_messages
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.chat_messages_guard();
create trigger chat_messages_no_truncate before truncate on public.chat_messages
  for each statement execute function private.append_only_no_truncate();
create trigger chat_reads_guard_update before update on public.chat_reads
  for each row execute function private.chat_reads_guard();
create trigger chat_reads_guard_delete before delete on public.chat_reads
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.chat_reads_guard();
create trigger chat_reads_no_truncate before truncate on public.chat_reads
  for each statement execute function private.append_only_no_truncate();
create trigger chat_message_history_guard_update before update on private.chat_message_history
  for each row execute function private.chat_message_history_guard();
create trigger chat_message_history_guard_delete before delete on private.chat_message_history
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.chat_message_history_guard();
create trigger chat_message_history_no_truncate before truncate on private.chat_message_history
  for each statement execute function private.append_only_no_truncate();

alter table public.chat_conversations enable always trigger chat_conversations_guard_update;
alter table public.chat_conversations enable always trigger chat_conversations_guard_delete;
alter table public.chat_conversations enable always trigger chat_conversations_no_truncate;
alter table public.chat_members enable always trigger chat_members_guard_update;
alter table public.chat_members enable always trigger chat_members_guard_delete;
alter table public.chat_members enable always trigger chat_members_no_truncate;
alter table public.chat_messages enable always trigger chat_messages_guard_update;
alter table public.chat_messages enable always trigger chat_messages_guard_delete;
alter table public.chat_messages enable always trigger chat_messages_no_truncate;
alter table public.chat_reads enable always trigger chat_reads_guard_update;
alter table public.chat_reads enable always trigger chat_reads_guard_delete;
alter table public.chat_reads enable always trigger chat_reads_no_truncate;
alter table private.chat_message_history enable always trigger chat_message_history_guard_update;
alter table private.chat_message_history enable always trigger chat_message_history_guard_delete;
alter table private.chat_message_history enable always trigger chat_message_history_no_truncate;

-- ---------------------------------------------------------------------------------------------
-- 3. Who is in chat, and who can message whom
-- ---------------------------------------------------------------------------------------------

-- Everyone who can use chat in this company now, or those of p_user_ids who can. A manager login
-- (any manager pack), or a worker-app login whose employment has started and is active today when chat is on for
-- everyone. No name shown is ever an email or a phone number.
create function private.chat_people(p_organisation_id uuid, p_user_ids uuid[] default null)
returns table (
  user_id uuid, membership_id uuid, is_manager boolean, is_hr boolean, worker_id uuid,
  line_manager_worker_id uuid, line_manager_membership_id uuid, department_id uuid,
  name text, job_title text
)
language sql
stable
security definer
set search_path = ''
as $$
  select m.user_id, m.id, m.role <> 'worker',
    -- A super admin holds the HR pack but isn't the HR person a worker writes to.
    'hr' = any (m.packs) and not ('super_admin' = any (m.packs)),
    m.worker_id, w.line_manager_worker_id, w.line_manager_membership_id, w.department_id,
    case when m.role = 'worker' then w.first_name || ' ' || w.last_name
      else coalesce(nullif(btrim(p.full_name), ''), w.first_name || ' ' || w.last_name, 'A manager') end,
    case when m.role = 'worker' then w.job_title end
  from public.organisations o
  join public.memberships m on m.organisation_id = o.id
  left join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  left join public.profiles p on p.user_id = m.user_id
  where o.id = p_organisation_id
    and (p_user_ids is null or m.user_id = any (p_user_ids))
    and (select private.chat_company_state(p_organisation_id)) in ('on', 'read_only')
    and case when m.role = 'worker'
      then o.chat_mode = 'everyone' and w.status = 'active'
        and w.start_date <= (select private.org_today(p_organisation_id))
        and (w.end_date is null or w.end_date >= (select private.org_today(p_organisation_id)))
      else m.packs && private.manager_packs() end
$$;

revoke all on function private.chat_people(uuid, uuid[]) from public, anon, authenticated;

-- The names of people who are or were in a chat, whether or not they can use it now.
create function private.chat_names(p_organisation_id uuid, p_user_ids uuid[])
returns table (user_id uuid, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select u.id,
    case when m.id is null then 'Someone who left'
      when m.role = 'worker' then coalesce(w.first_name || ' ' || w.last_name, 'Someone who left')
      else coalesce(nullif(btrim(p.full_name), ''), w.first_name || ' ' || w.last_name, 'A manager') end
  from (select distinct x as id from unnest(p_user_ids) x where x is not null) u
  left join public.memberships m on m.organisation_id = p_organisation_id and m.user_id = u.id
  left join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  left join public.profiles p on p.user_id = m.user_id
$$;

revoke all on function private.chat_names(uuid, uuid[]) from public, anon, authenticated;

-- Who p_from may message: the one decision (docs/PHASE_14.md "Who can message whom"). p_to narrows
-- it to those people; null is everyone.
--   A manager: everyone in chat.
--   A worker: HR; their line manager; their crew supervisor, and a supervisor their crew; and their
--   team: the same crew supervisor, the same site or office today, or the same department when
--   neither is mapped to a client's site today.
create function private.chat_reach(p_organisation_id uuid, p_from uuid, p_to uuid[] default null)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with people as materialized (
    select * from private.chat_people(
      p_organisation_id, case when p_to is null then null else p_to || p_from end)
  ),
  me as materialized (
    select p.*,
      -- A crew is people under one worker. People who share a manager aren't a crew.
      p.line_manager_worker_id is not null and not exists (
        select 1 from public.memberships m
        where m.organisation_id = p_organisation_id and m.worker_id = p.line_manager_worker_id
          and m.role <> 'worker'
      ) as has_crew
    from people p where p.user_id = p_from
  ),
  places as materialized (
    select a.worker_id, a.site_id, s.kind is distinct from 'office' as client_site
    from public.worker_assignments a
    join public.sites s on s.organisation_id = a.organisation_id and s.id = a.site_id
    where a.organisation_id = p_organisation_id
      and not (select me.is_manager from me)
      and a.effective_from <= (select private.org_today(p_organisation_id))
      and (a.effective_to is null or a.effective_to >= (select private.org_today(p_organisation_id)))
  ),
  site_mates as materialized (
    select b.worker_id
    from me join places a on a.worker_id = me.worker_id join places b on b.site_id = a.site_id
  )
  select t.user_id
  from people t
  cross join me
  where t.user_id <> me.user_id
    and (
      me.is_manager
      or t.is_hr
      or (t.is_manager and (
        t.membership_id = me.line_manager_membership_id or t.worker_id = me.line_manager_worker_id))
      or (not t.is_manager and (
        t.worker_id = me.line_manager_worker_id
        or t.line_manager_worker_id = me.worker_id
        or (me.has_crew and t.line_manager_worker_id = me.line_manager_worker_id)
        or t.worker_id in (select x.worker_id from site_mates x)
        or (t.department_id = me.department_id
          and t.worker_id not in (select x.worker_id from places x where x.client_site)
          and me.worker_id not in (select x.worker_id from places x where x.client_site))
      ))
    )
$$;

revoke all on function private.chat_reach(uuid, uuid, uuid[]) from public, anon, authenticated;

-- A direct chat is open for both while either may message the other.
create function private.chat_pair_open(p_organisation_id uuid, p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.chat_reach(p_organisation_id, p_a, array[p_b]))
    or exists (select 1 from private.chat_reach(p_organisation_id, p_b, array[p_a]))
$$;

revoke all on function private.chat_pair_open(uuid, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Row-level security: the people in the chat, nobody else
-- ---------------------------------------------------------------------------------------------

create function private.my_chat_org_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.organisation_id
  from public.memberships m
  cross join lateral private.chat_people(m.organisation_id, array[m.user_id]) p
  where m.user_id = (select private.session_uid())
    and not private.from_lira_card()
$$;

-- The chats the caller is in now, in companies where they can use chat now.
create function private.my_chat_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c.conversation_id
  from public.chat_members c
  where c.user_id = (select private.session_uid())
    and c.left_at is null
    and c.organisation_id in (select private.my_chat_org_ids())
$$;

-- Those the caller reads from the first message. Nearly every chat is one, and the messages policy
-- then has nothing to look up row by row.
create function private.my_chat_ids_whole()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c.conversation_id
  from public.chat_members c
  where c.user_id = (select private.session_uid())
    and c.left_at is null
    and c.from_seq = 1
    and c.organisation_id in (select private.my_chat_org_ids())
$$;

revoke all on function private.my_chat_org_ids() from public, anon;
revoke all on function private.my_chat_ids() from public, anon;
revoke all on function private.my_chat_ids_whole() from public, anon;
grant execute on function private.my_chat_ids_whole() to authenticated;
grant execute on function private.my_chat_org_ids() to authenticated;
grant execute on function private.my_chat_ids() to authenticated;

alter table public.chat_conversations enable row level security;
alter table public.chat_members enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_reads enable row level security;

create policy chat_conversations_select on public.chat_conversations for select to authenticated
  using (id in (select private.my_chat_ids()));
create policy chat_members_select on public.chat_members for select to authenticated
  using (conversation_id in (select private.my_chat_ids()));
create policy chat_reads_select on public.chat_reads for select to authenticated
  using (conversation_id in (select private.my_chat_ids()));
create policy chat_messages_select on public.chat_messages for select to authenticated
  using (
    conversation_id in (select private.my_chat_ids_whole())
    or (
      conversation_id in (select private.my_chat_ids())
      and exists (
        select 1 from public.chat_members c
        where c.conversation_id = chat_messages.conversation_id
          and c.user_id = (select private.session_uid())
          and c.left_at is null
          and c.from_seq <= chat_messages.seq
      )
    )
  );

revoke all on table public.chat_conversations, public.chat_members, public.chat_messages, public.chat_reads
  from anon, authenticated, service_role;
grant select on table public.chat_conversations, public.chat_members, public.chat_messages, public.chat_reads
  to authenticated;
-- The server key reads who is in a chat, never the words.
grant select on table public.chat_conversations, public.chat_members, public.chat_reads to service_role;

-- ---------------------------------------------------------------------------------------------
-- 4b. Losing the right to chat ends every group stay
-- ---------------------------------------------------------------------------------------------

-- Whether this login may chat, the company's switch and plan aside. While chat is off nobody writes,
-- so nothing is missed and no stay ends. Under "managers only" a worker login may not.
create function private.chat_login_ok(
  p_organisation_id uuid, p_role public.membership_role, p_packs public.membership_role[], p_worker_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_role = 'worker'
    then exists (
      select 1 from public.organisations o
      join public.workers w on w.organisation_id = o.id and w.id = p_worker_id
      where o.id = p_organisation_id and o.chat_mode <> 'managers' and w.status = 'active'
        and w.start_date <= private.org_today(p_organisation_id)
        and (w.end_date is null or w.end_date >= private.org_today(p_organisation_id))
    )
    else coalesce(p_packs && private.manager_packs(), false) end
$$;

revoke all on function private.chat_login_ok(uuid, public.membership_role, public.membership_role[], uuid)
  from public, anon, authenticated;

-- Direct chats are left alone: nobody else writes in one, and its two people see all of it.
create function private.chat_end_stays(p_organisation_id uuid, p_user_ids uuid[])
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.chat_members s
  set left_at = greatest(clock_timestamp(), s.joined_at)
  from public.chat_conversations c
  where s.organisation_id = p_organisation_id and s.user_id = any (p_user_ids) and s.left_at is null
    and c.id = s.conversation_id and c.kind <> 'direct'
$$;

revoke all on function private.chat_end_stays(uuid, uuid[]) from public, anon, authenticated;

-- Fires when the right to chat is lost, and again when it comes back: an end date that passed by
-- itself, or someone added to a group at the very moment they were removed, is caught on return.
create function private.memberships_end_chat_stays()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform private.chat_end_stays(old.organisation_id, array[old.user_id]);
  elsif tg_op = 'INSERT' then
    perform private.chat_end_stays(new.organisation_id, array[new.user_id]);
  elsif not private.chat_login_ok(old.organisation_id, old.role, old.packs, old.worker_id)
    or not private.chat_login_ok(new.organisation_id, new.role, new.packs, new.worker_id) then
    perform private.chat_end_stays(new.organisation_id, array[new.user_id]);
  end if;
  return null;
end;
$$;

create function private.workers_end_chat_stays()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := private.org_today(new.organisation_id);
begin
  if old.status = 'active' and new.status = 'active'
    and old.start_date <= v_today and new.start_date <= v_today
    and coalesce(old.end_date, v_today) >= v_today and coalesce(new.end_date, v_today) >= v_today then
    return null;
  end if;
  -- A manager's own record isn't what lets them chat.
  perform private.chat_end_stays(new.organisation_id, array(
    select m.user_id from public.memberships m
    where m.organisation_id = new.organisation_id and m.worker_id = new.id and m.role = 'worker'
  ));
  return null;
end;
$$;

revoke all on function private.memberships_end_chat_stays() from public, anon, authenticated;
revoke all on function private.workers_end_chat_stays() from public, anon, authenticated;

create trigger memberships_end_chat_stays_insert after insert on public.memberships
  for each row execute function private.memberships_end_chat_stays();
create trigger memberships_end_chat_stays_update after update on public.memberships
  for each row when (
    old.role is distinct from new.role or old.packs is distinct from new.packs
    or old.worker_id is distinct from new.worker_id
  )
  execute function private.memberships_end_chat_stays();
create trigger memberships_end_chat_stays_delete after delete on public.memberships
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.memberships_end_chat_stays();
create trigger workers_end_chat_stays after update on public.workers
  for each row when (
    old.status is distinct from new.status or old.start_date is distinct from new.start_date
    or old.end_date is distinct from new.end_date
  )
  execute function private.workers_end_chat_stays();

alter table public.memberships enable always trigger memberships_end_chat_stays_insert;
alter table public.memberships enable always trigger memberships_end_chat_stays_update;
alter table public.memberships enable always trigger memberships_end_chat_stays_delete;
alter table public.workers enable always trigger workers_end_chat_stays;

-- ---------------------------------------------------------------------------------------------
-- 5. Live signals
-- ---------------------------------------------------------------------------------------------

-- Receive on one's own channel. No policy to send (insert), so no client can broadcast on a private
-- channel or show presence there.
create policy chat_receive_own_signals on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and realtime.messages.topic = 'chat:' || (select private.session_uid())::text
    and (select realtime.topic()) = 'chat:' || (select private.session_uid())::text
  );

-- "Something changed in this chat", to each person in it who can use chat now, and to p_also (the
-- person just removed, so their open screen lets go). No text, no name.
create function private.chat_signal(
  p_organisation_id uuid, p_conversation_id uuid, p_also uuid[] default '{}'
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform realtime.send(
    jsonb_build_object('conversation_id', p_conversation_id), 'chat', 'chat:' || p.user_id::text, true)
  from private.chat_people(p_organisation_id, p_also || array(
    select c.user_id from public.chat_members c
    where c.conversation_id = p_conversation_id and c.left_at is null
  )) p;
end;
$$;

revoke all on function private.chat_signal(uuid, uuid, uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. Shared checks
-- ---------------------------------------------------------------------------------------------

-- The caller, when they can use chat in this company now (and send, with p_send). Never through a
-- Lira card.
create function private.chat_caller(p_organisation_id uuid, p_send boolean)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_state text;
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Lira doesn''t use team chat.' using errcode = 'MLCH0';
  end if;
  if v_uid is null then
    raise exception 'Sign in to use team chat.' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
  ) then
    v_state := private.chat_company_state(p_organisation_id);
  end if;
  if v_state = 'paused' then
    perform private.feature_kill_refuse(p_organisation_id, 'chat');
  elsif v_state = 'held' then
    raise exception 'Paused by Metalira support. The company''s owner has been emailed.'
      using errcode = 'MLSU1';
  elsif v_state = 'plan' then
    raise exception 'Team chat isn''t on the Services plan.' using errcode = 'MLCH2';
  elsif v_state in ('on', 'read_only')
    and exists (select 1 from private.chat_people(p_organisation_id, array[v_uid])) then
    if p_send and v_state = 'read_only' then
      raise exception 'You can read your chats. Sending is paused until the subscription is paid.'
        using errcode = 'MLSU1';
    end if;
    return v_uid;
  end if;
  raise exception 'Team chat is off for you.' using errcode = 'MLCH1';
end;
$$;

revoke all on function private.chat_caller(uuid, boolean) from public, anon, authenticated;

-- The caller's stay in this chat, or the same refusal whether the chat is someone else's or not
-- there at all.
create function private.chat_stay(p_organisation_id uuid, p_conversation_id uuid, p_uid uuid)
returns public.chat_members
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_stay public.chat_members;
begin
  select c.* into v_stay from public.chat_members c
  where c.organisation_id = p_organisation_id and c.conversation_id = p_conversation_id
    and c.user_id = p_uid and c.left_at is null;
  if not found then
    raise exception 'That chat isn''t there for you.' using errcode = 'MLCH4';
  end if;
  return v_stay;
end;
$$;

revoke all on function private.chat_stay(uuid, uuid, uuid) from public, anon, authenticated;

-- What happened, who and when, for the company's log: never the words, a group's name or who else
-- was in it, and never which chat. Two rows naming one chat would say who is in it together.
create function private.chat_audit(p_organisation_id uuid, p_action text, p_after jsonb default null)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.audit_log (organisation_id, actor_id, action, entity, after)
  values (p_organisation_id, (select private.session_uid()), p_action, 'chat_conversations', p_after)
$$;

revoke all on function private.chat_audit(uuid, text, jsonb) from public, anon, authenticated;

-- The text as it is saved, or a refusal. The refusal never quotes it.
create function private.chat_clean_body(p_body text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_body text := btrim(p_body, E' \t\r\n');
begin
  if v_body is null or v_body = '' or char_length(v_body) > private.chat_limit('message_chars') then
    raise exception 'A message is between 1 and 4,000 characters.' using errcode = 'MLCH5';
  end if;
  return v_body;
end;
$$;

revoke all on function private.chat_clean_body(text) from public, anon, authenticated;

-- Messages and edits a person made, across their companies. Call it holding the sender's lock.
create function private.chat_check_pace(p_uid uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_minute integer;
  v_day integer;
begin
  select
    (select count(*) from public.chat_messages m
     where m.sender_user_id = p_uid and m.created_at > clock_timestamp() - interval '1 minute')
    + (select count(*) from private.chat_message_history h
       where h.changed_by = p_uid and h.changed_at > clock_timestamp() - interval '1 minute'),
    (select count(*) from public.chat_messages m
     where m.sender_user_id = p_uid and m.created_at > clock_timestamp() - interval '1 day')
    + (select count(*) from private.chat_message_history h
       where h.changed_by = p_uid and h.changed_at > clock_timestamp() - interval '1 day')
  into v_minute, v_day;
  if v_minute >= private.chat_limit('messages_a_minute') then
    raise exception 'You''re sending very fast. Wait a minute.' using errcode = 'MLCH6';
  end if;
  if v_day >= private.chat_limit('messages_a_day') then
    raise exception 'You''ve reached today''s limit of messages.' using errcode = 'MLCH7';
  end if;
end;
$$;

revoke all on function private.chat_check_pace(uuid) from public, anon, authenticated;

-- One person's sends, edits and new chats, one at a time: limits and resends are counted right.
create function private.chat_lock_sender(p_uid uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('chat_sender:' || p_uid::text, 0))
$$;

revoke all on function private.chat_lock_sender(uuid) from public, anon, authenticated;

-- New chats, and people added to groups, this hour. p_adding: how many more now.
create function private.chat_check_new(p_uid uuid, p_new_chat boolean, p_adding integer)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (p_new_chat and (
      select count(*) from public.chat_conversations c
      where c.created_by = p_uid and c.created_at > clock_timestamp() - interval '1 hour'
    ) >= private.chat_limit('new_chats_an_hour'))
    or (
      select count(*) from public.chat_members c
      where c.added_by = p_uid and c.joined_at > clock_timestamp() - interval '1 hour'
    ) + p_adding > private.chat_limit('people_added_an_hour') then
    raise exception 'You''ve started many chats this hour. Try again later.' using errcode = 'MLCH8';
  end if;
end;
$$;

revoke all on function private.chat_check_new(uuid, boolean, integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. The switch and what a person can do
-- ---------------------------------------------------------------------------------------------

-- Worker-app logins now in groups, and in how many.
create function private.chat_worker_stays(p_organisation_id uuid)
returns table (user_id uuid, stays bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select s.user_id, count(*)
  from public.chat_members s
  join public.chat_conversations c on c.id = s.conversation_id and c.kind <> 'direct'
  join public.memberships m on m.organisation_id = s.organisation_id and m.user_id = s.user_id
  where s.organisation_id = p_organisation_id and s.left_at is null and m.role = 'worker'
  group by s.user_id
$$;

revoke all on function private.chat_worker_stays(uuid) from public, anon, authenticated;

create function private.set_company_chat(p_organisation_id uuid, p_mode text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_old text;
  v_out uuid[] := '{}';
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Team chat is switched in Settings, not through Lira.' using errcode = 'MLCH0';
  end if;
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner can switch team chat.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_mode is null or p_mode not in ('off', 'managers', 'everyone') then
    raise exception 'Choose off, managers only or everyone.' using errcode = '22023';
  end if;
  select o.chat_mode into v_old from public.organisations o where o.id = p_organisation_id for update;
  if v_old = p_mode then
    return jsonb_build_object('mode', p_mode, 'changed', false);
  end if;
  update public.organisations o set chat_mode = p_mode where o.id = p_organisation_id;
  if p_mode <> 'off' then
    -- Checked on the row as it now is: a refusal undoes the change.
    perform private.feature_kill_refuse(p_organisation_id, 'chat');
    if private.chat_company_state(p_organisation_id) = 'plan' then
      raise exception 'Team chat isn''t on the Services plan.' using errcode = 'MLCH2';
    end if;
  end if;
  -- Managers write on without them, so a worker's group stays end. On the way out too, for one added
  -- at the moment of the switch. Off ends none.
  if 'managers' in (v_old, p_mode) then
    v_out := array(select s.user_id from private.chat_worker_stays(p_organisation_id) s);
    perform private.chat_end_stays(p_organisation_id, v_out);
  end if;
  perform private.log_audit_impl(
    p_organisation_id, 'company.chat_changed', 'organisations', p_organisation_id,
    jsonb_build_object('chat_mode', v_old), jsonb_build_object('chat_mode', p_mode), null);
  return jsonb_build_object('mode', p_mode, 'changed', true, 'people_out', cardinality(v_out));
end;
$$;

-- What "managers only" would do now, for the owner before they choose it: how many people on the
-- phone app are in groups, and in how many. No names.
create function private.chat_switch_preview(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card() or private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner can switch team chat.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  return (
    select jsonb_build_object('people', count(*), 'stays', coalesce(sum(s.stays), 0))
    from private.chat_worker_stays(p_organisation_id) s
  );
end;
$$;

-- What the caller can do now, for any member of the company: never raises for a switch.
create function private.chat_state(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_state text;
  v_me record;
begin
  if v_uid is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
  ) then
    return jsonb_build_object('can_read', false, 'can_send', false, 'can_make_groups', false, 'state', 'off');
  end if;
  v_state := private.chat_company_state(p_organisation_id);
  select p.is_manager into v_me from private.chat_people(p_organisation_id, array[v_uid]) p;
  if not found then
    return jsonb_build_object('can_read', false, 'can_send', false, 'can_make_groups', false,
      'state', case when v_state in ('on', 'read_only') then 'off' else v_state end);
  end if;
  return jsonb_build_object('can_read', true, 'can_send', v_state = 'on',
    'can_make_groups', v_state = 'on' and v_me.is_manager, 'state', v_state);
end;
$$;

-- People the caller may message, by name. Pages by (name, user).
create function private.chat_contacts(
  p_organisation_id uuid, p_search text, p_after_name text, p_after_user uuid, p_limit integer
)
returns table (user_id uuid, name text, job_title text, is_manager boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
  v_search text := nullif(btrim(p_search), '');
begin
  return query
    select p.user_id, p.name, p.job_title, p.is_manager
    from private.chat_people(p_organisation_id) p
    where p.user_id in (select private.chat_reach(p_organisation_id, v_uid))
      and (v_search is null or strpos(lower(p.name), lower(v_search)) > 0)
      and (p_after_user is null or (p.name, p.user_id) > (p_after_name, p_after_user))
    order by p.name, p.user_id
    limit least(greatest(coalesce(p_limit, 50), 1), 100);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 8. Starting chats, and who is in a group
-- ---------------------------------------------------------------------------------------------

create function private.chat_start_direct(p_organisation_id uuid, p_user_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, true);
  v_low uuid := least(v_uid, p_user_id);
  v_high uuid := greatest(v_uid, p_user_id);
  v_id uuid;
begin
  -- The same words for someone who isn't there, is in another company or is out of reach.
  if p_user_id is null or not private.chat_pair_open(p_organisation_id, v_uid, p_user_id) then
    raise exception 'You can''t message this person.' using errcode = 'MLCH3';
  end if;
  select c.id into v_id from public.chat_conversations c
  where c.organisation_id = p_organisation_id and c.kind = 'direct'
    and c.user_low = v_low and c.user_high = v_high;
  if v_id is not null then
    return v_id;
  end if;
  -- Starting one takes one's own reach; the other person's lets one answer, not begin.
  if not exists (select 1 from private.chat_reach(p_organisation_id, v_uid, array[p_user_id])) then
    raise exception 'You can''t message this person.' using errcode = 'MLCH3';
  end if;
  perform private.chat_lock_sender(v_uid);
  perform private.chat_check_new(v_uid, true, 0);
  insert into public.chat_conversations (organisation_id, kind, user_low, user_high, created_by)
  values (p_organisation_id, 'direct', v_low, v_high, v_uid)
  on conflict (organisation_id, user_low, user_high) where kind = 'direct' do nothing
  returning id into v_id;
  if v_id is null then
    -- The other person started it at the same moment.
    select c.id into v_id from public.chat_conversations c
    where c.organisation_id = p_organisation_id and c.kind = 'direct'
      and c.user_low = v_low and c.user_high = v_high;
    return v_id;
  end if;
  insert into public.chat_members (organisation_id, conversation_id, user_id, from_seq, added_by)
  values (p_organisation_id, v_id, v_low, 1, null), (p_organisation_id, v_id, v_high, 1, null);
  perform private.chat_audit(p_organisation_id, 'chat.direct_started');
  return v_id;
end;
$$;

create function private.chat_create_group(p_organisation_id uuid, p_title text, p_user_ids uuid[])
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
    or v_title ~ '[\x01-\x1f\x7f-\x9f<>]' or private.has_personal_number(v_title) then
    raise exception 'A group''s name is 1 to 80 plain characters, with no personal numbers.'
      using errcode = 'MLCHC';
  end if;
  if cardinality(v_users) < 1 or cardinality(v_users) + 1 > private.chat_limit('group_people') then
    raise exception 'A group has 2 to 100 people.' using errcode = 'MLCH9';
  end if;
  if (select count(*) from private.chat_reach(p_organisation_id, v_uid, v_users)) <> cardinality(v_users) then
    raise exception 'You can''t message this person.' using errcode = 'MLCH3';
  end if;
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

-- The group, locked, for a manager who is in it. Anything else is refused.
create function private.chat_group_for_change(p_organisation_id uuid, p_conversation_id uuid, p_uid uuid)
returns public.chat_conversations
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_chat public.chat_conversations;
begin
  select c.* into v_chat from public.chat_conversations c
  where c.organisation_id = p_organisation_id and c.id = p_conversation_id
  for no key update;
  -- A new statement after the lock: a removal that was being made is seen.
  perform private.chat_stay(p_organisation_id, p_conversation_id, p_uid);
  if v_chat.kind <> 'group'
    or not (select p.is_manager from private.chat_people(p_organisation_id, array[p_uid]) p) then
    raise exception 'Only managers make groups, and change who is in them.' using errcode = 'MLCHB';
  end if;
  return v_chat;
end;
$$;

revoke all on function private.chat_group_for_change(uuid, uuid, uuid) from public, anon, authenticated;

-- Returns how many joined. They read from now on, never what was said before.
create function private.chat_add_members(p_organisation_id uuid, p_conversation_id uuid, p_user_ids uuid[])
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
  perform private.chat_check_new(v_uid, false, cardinality(v_users));
  insert into public.chat_members (organisation_id, conversation_id, user_id, from_seq, added_by)
  select p_organisation_id, p_conversation_id, u, v_chat.last_seq + 1, v_uid from unnest(v_users) u;
  perform private.chat_audit(p_organisation_id, 'chat.people_added',
    jsonb_build_object('people', cardinality(v_users)));
  perform private.chat_signal(p_organisation_id, p_conversation_id);
  return cardinality(v_users);
end;
$$;

-- Managers in this chat who can use chat now. Any of them runs the group.
create function private.chat_group_managers(p_organisation_id uuid, p_conversation_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select count(*) from private.chat_people(p_organisation_id, array(
    select c.user_id from public.chat_members c
    where c.conversation_id = p_conversation_id and c.left_at is null
  )) p where p.is_manager
$$;

revoke all on function private.chat_group_managers(uuid, uuid) from public, anon, authenticated;

-- A group's last manager may not leave the others without one. Alone in it, they may.
create function private.chat_last_manager(p_organisation_id uuid, p_conversation_id uuid, p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(bool_or(p.is_manager) filter (where p.user_id = p_uid), false)
    and coalesce(not bool_or(p.is_manager) filter (where p.user_id <> p_uid), false)
  from private.chat_people(p_organisation_id, array(
    select c.user_id from public.chat_members c
    where c.conversation_id = p_conversation_id and c.left_at is null
  )) p
$$;

revoke all on function private.chat_last_manager(uuid, uuid, uuid) from public, anon, authenticated;

-- Takes someone out of a group (a manager in it), or leaves it (oneself: anyone, even when the
-- company is read-only). Reading ends at once.
create function private.chat_remove_member(p_organisation_id uuid, p_conversation_id uuid, p_user_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
  v_self boolean := p_user_id = v_uid;
  v_kind text;
begin
  if v_self then
    select c.kind into v_kind from public.chat_conversations c
    where c.organisation_id = p_organisation_id and c.id = p_conversation_id
    for no key update;
    perform private.chat_stay(p_organisation_id, p_conversation_id, v_uid);
    if v_kind <> 'group' then
      raise exception 'You can leave a group someone made, not this chat.' using errcode = 'MLCHG';
    end if;
    if private.chat_last_manager(p_organisation_id, p_conversation_id, v_uid) then
      raise exception 'Add another manager to run this group first.' using errcode = 'MLCHH';
    end if;
  else
    perform private.chat_group_for_change(p_organisation_id, p_conversation_id, v_uid);
  end if;
  update public.chat_members c
  set left_at = greatest(clock_timestamp(), c.joined_at), removed_by = case when not v_self then v_uid end
  where c.conversation_id = p_conversation_id and c.user_id = p_user_id and c.left_at is null;
  if not found then
    return false;
  end if;
  perform private.chat_audit(p_organisation_id,
    case when v_self then 'chat.left' else 'chat.person_removed' end);
  perform private.chat_signal(p_organisation_id, p_conversation_id, array[p_user_id]);
  return true;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 9. Messages
-- ---------------------------------------------------------------------------------------------

-- Raises MLCHF when the pair of a direct chat may no longer message each other, and MLCHI when a
-- group has nobody left to run it.
create function private.chat_assert_open(p_chat public.chat_conversations)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_chat.kind = 'direct'
    and not private.chat_pair_open(p_chat.organisation_id, p_chat.user_low, p_chat.user_high) then
    raise exception 'You can read this chat, not send in it.' using errcode = 'MLCHF';
  end if;
  if p_chat.kind = 'group' and private.chat_group_managers(p_chat.organisation_id, p_chat.id) = 0 then
    raise exception 'This group has no manager now, so it can only be read.' using errcode = 'MLCHI';
  end if;
end;
$$;

revoke all on function private.chat_assert_open(public.chat_conversations) from public, anon, authenticated;

create function private.chat_send(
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
  v_body text := private.chat_clean_body(p_body);
  v_chat public.chat_conversations;
  v_msg public.chat_messages;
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
    return jsonb_build_object('id', v_msg.id, 'seq', v_msg.seq, 'created_at', v_msg.created_at,
      'repeated', true);
  end if;

  perform private.chat_assert_open(v_chat);
  perform private.chat_check_pace(v_uid);
  insert into public.chat_messages (organisation_id, conversation_id, seq, sender_user_id, client_key, body)
  values (p_organisation_id, p_conversation_id, v_chat.last_seq + 1, v_uid, p_client_key, v_body)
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
    'repeated', false);
end;
$$;

-- The caller's own message in a chat they are in, locked; the same refusal otherwise.
create function private.chat_own_message(p_organisation_id uuid, p_message_id uuid, p_uid uuid)
returns public.chat_messages
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_msg public.chat_messages;
begin
  select m.* into v_msg from public.chat_messages m
  where m.organisation_id = p_organisation_id and m.id = p_message_id and m.sender_user_id = p_uid
    and exists (
      select 1 from public.chat_members c
      where c.conversation_id = m.conversation_id and c.user_id = p_uid and c.left_at is null
        and c.from_seq <= m.seq
    )
  for update;
  if not found then
    raise exception 'That message isn''t there for you to change.' using errcode = 'MLCH4';
  end if;
  return v_msg;
end;
$$;

revoke all on function private.chat_own_message(uuid, uuid, uuid) from public, anon, authenticated;

create function private.chat_edit_message(p_organisation_id uuid, p_message_id uuid, p_body text)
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
  perform private.chat_audit(p_organisation_id, 'chat.message_edited');
  perform private.chat_signal(p_organisation_id, v_msg.conversation_id);
  return true;
end;
$$;

create function private.chat_remove_message(p_organisation_id uuid, p_message_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
  v_msg public.chat_messages;
begin
  perform private.chat_lock_sender(v_uid);
  v_msg := private.chat_own_message(p_organisation_id, p_message_id, v_uid);
  if v_msg.removed_at is not null then
    return false;
  end if;
  update public.chat_messages m set body = null, removed_at = clock_timestamp() where m.id = v_msg.id;
  perform private.chat_audit(p_organisation_id, 'chat.message_removed');
  perform private.chat_signal(p_organisation_id, v_msg.conversation_id);
  return true;
end;
$$;

-- Read up to here. Only forward, never past the newest message. Returns the mark.
create function private.chat_mark_read(p_organisation_id uuid, p_conversation_id uuid, p_seq bigint)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
  v_seq bigint;
begin
  perform private.chat_stay(p_organisation_id, p_conversation_id, v_uid);
  select least(greatest(coalesce(p_seq, 0), 0), c.last_seq) into v_seq
  from public.chat_conversations c where c.id = p_conversation_id;
  insert into public.chat_reads as r (organisation_id, conversation_id, user_id, read_seq)
  values (p_organisation_id, p_conversation_id, v_uid, v_seq)
  on conflict (conversation_id, user_id)
  do update set read_seq = excluded.read_seq, read_at = excluded.read_at
  where r.read_seq < excluded.read_seq;
  return (select r.read_seq from public.chat_reads r
    where r.conversation_id = p_conversation_id and r.user_id = v_uid);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 10. Reads
-- ---------------------------------------------------------------------------------------------

-- The caller's chats, newest first. Pages by (active_at, conversation). A direct chat nobody has
-- written in shows only to the person who opened it.
create function private.chat_list(
  p_organisation_id uuid, p_before_at timestamptz, p_before_id uuid, p_limit integer
)
returns table (
  conversation_id uuid, kind text, title text, other_user_id uuid, active_at timestamptz,
  last_seq bigint, unread bigint, last_sender_id uuid, last_sender_name text, last_body text,
  last_removed boolean
)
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
    with page as materialized (
      select c.id, c.kind, c.title, c.active_at, c.last_seq, s.from_seq,
        case when c.kind = 'direct' then case when c.user_low = v_uid then c.user_high else c.user_low end end
          as other_id
      from public.chat_members s
      join public.chat_conversations c on c.id = s.conversation_id
      where s.user_id = v_uid and s.left_at is null and s.organisation_id = p_organisation_id
        and (c.kind <> 'direct' or c.last_seq > 0 or c.created_by = v_uid)
        and (p_before_id is null or (c.active_at, c.id) < (p_before_at, p_before_id))
      order by c.active_at desc, c.id desc
      limit least(greatest(coalesce(p_limit, 30), 1), 100)
    ),
    shown as materialized (
      select g.*, m.sender_user_id, left(m.body, 140) as body, m.removed_at,
        greatest(0, g.last_seq - greatest(coalesce(r.read_seq, 0), g.from_seq - 1)) as unread
      from page g
      left join public.chat_messages m
        on m.conversation_id = g.id and m.seq = g.last_seq and g.last_seq >= g.from_seq
      left join public.chat_reads r on r.conversation_id = g.id and r.user_id = v_uid
    ),
    names as materialized (
      select n.user_id, n.name from private.chat_names(p_organisation_id, array(
        select x.other_id from shown x union select x.sender_user_id from shown x)) n
    )
    select x.id, x.kind, coalesce(x.title, o.name), x.other_id, x.active_at, x.last_seq, x.unread,
      x.sender_user_id, w.name, x.body, x.removed_at is not null
    from shown x
    left join names o on o.user_id = x.other_id
    left join names w on w.user_id = x.sender_user_id
    order by x.active_at desc, x.id desc;
end;
$$;

-- A page of messages, oldest first: the newest ones, those before p_before_seq, or those after
-- p_after_seq (what a signal fetches).
create function private.chat_messages_page(
  p_organisation_id uuid, p_conversation_id uuid, p_before_seq bigint, p_after_seq bigint, p_limit integer
)
returns table (
  id uuid, seq bigint, sender_user_id uuid, sender_name text, mine boolean, body text,
  created_at timestamptz, edited_at timestamptz, removed_at timestamptz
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
      g.edited_at, g.removed_at
    from page g left join names n on n.user_id = g.sender_user_id
    order by g.seq;
end;
$$;

-- One chat: its people by name, how far each has read, and what the caller can do in it.
create function private.chat_conversation(p_organisation_id uuid, p_conversation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
  v_stay public.chat_members := private.chat_stay(p_organisation_id, p_conversation_id, v_uid);
  v_chat public.chat_conversations;
  v_users uuid[];
  v_on boolean := private.chat_company_state(p_organisation_id) = 'on';
  v_manager boolean;
  v_closed text;
begin
  select c.* into v_chat from public.chat_conversations c where c.id = p_conversation_id;
  v_users := array(select m.user_id from public.chat_members m
    where m.conversation_id = p_conversation_id and m.left_at is null);
  select p.is_manager into v_manager from private.chat_people(p_organisation_id, array[v_uid]) p;
  v_closed := case
    when v_chat.kind = 'direct'
      and not private.chat_pair_open(p_organisation_id, v_chat.user_low, v_chat.user_high) then 'pair'
    when v_chat.kind = 'group'
      and private.chat_group_managers(p_organisation_id, p_conversation_id) = 0 then 'no_manager' end;
  return jsonb_build_object(
    'id', v_chat.id, 'kind', v_chat.kind, 'title', v_chat.title, 'last_seq', v_chat.last_seq,
    'from_seq', v_stay.from_seq,
    'can_send', v_on and v_closed is null,
    -- Why nobody can send in this chat, the company's switch aside: pair or no_manager.
    'closed', v_closed,
    'last_manager', v_chat.kind = 'group'
      and private.chat_last_manager(p_organisation_id, p_conversation_id, v_uid),
    'can_manage', v_on and v_manager and v_chat.kind = 'group',
    'people', (
      select jsonb_agg(jsonb_build_object(
        'user_id', n.user_id, 'name', n.name, 'job_title', p.job_title,
        'is_manager', coalesce(p.is_manager, false), 'active', p.user_id is not null,
        'read_seq', coalesce(r.read_seq, 0)) order by n.name, n.user_id)
      from private.chat_names(p_organisation_id, v_users) n
      left join private.chat_people(p_organisation_id, v_users) p on p.user_id = n.user_id
      left join public.chat_reads r on r.conversation_id = v_chat.id and r.user_id = n.user_id
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 11. Public wrappers
-- ---------------------------------------------------------------------------------------------

create function public.set_company_chat(p_organisation_id uuid, p_mode text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.set_company_chat(p_organisation_id, p_mode) $$;

create function public.chat_switch_preview(p_organisation_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.chat_switch_preview(p_organisation_id) $$;

create function public.chat_state(p_organisation_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.chat_state(p_organisation_id) $$;

create function public.chat_contacts(
  p_organisation_id uuid, p_search text default null, p_after_name text default null,
  p_after_user uuid default null, p_limit integer default 50
)
returns table (user_id uuid, name text, job_title text, is_manager boolean)
language sql stable security invoker set search_path = ''
as $$ select * from private.chat_contacts(p_organisation_id, p_search, p_after_name, p_after_user, p_limit) $$;

create function public.chat_start_direct(p_organisation_id uuid, p_user_id uuid)
returns uuid language sql volatile security invoker set search_path = ''
as $$ select private.chat_start_direct(p_organisation_id, p_user_id) $$;

create function public.chat_create_group(p_organisation_id uuid, p_title text, p_user_ids uuid[])
returns uuid language sql volatile security invoker set search_path = ''
as $$ select private.chat_create_group(p_organisation_id, p_title, p_user_ids) $$;

create function public.chat_add_members(p_organisation_id uuid, p_conversation_id uuid, p_user_ids uuid[])
returns integer language sql volatile security invoker set search_path = ''
as $$ select private.chat_add_members(p_organisation_id, p_conversation_id, p_user_ids) $$;

create function public.chat_remove_member(p_organisation_id uuid, p_conversation_id uuid, p_user_id uuid)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.chat_remove_member(p_organisation_id, p_conversation_id, p_user_id) $$;

create function public.chat_send(
  p_organisation_id uuid, p_conversation_id uuid, p_client_key uuid, p_body text
)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.chat_send(p_organisation_id, p_conversation_id, p_client_key, p_body) $$;

create function public.chat_edit_message(p_organisation_id uuid, p_message_id uuid, p_body text)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.chat_edit_message(p_organisation_id, p_message_id, p_body) $$;

create function public.chat_remove_message(p_organisation_id uuid, p_message_id uuid)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.chat_remove_message(p_organisation_id, p_message_id) $$;

create function public.chat_mark_read(p_organisation_id uuid, p_conversation_id uuid, p_seq bigint)
returns bigint language sql volatile security invoker set search_path = ''
as $$ select private.chat_mark_read(p_organisation_id, p_conversation_id, p_seq) $$;

create function public.chat_list(
  p_organisation_id uuid, p_before_at timestamptz default null, p_before_id uuid default null,
  p_limit integer default 30
)
returns table (
  conversation_id uuid, kind text, title text, other_user_id uuid, active_at timestamptz,
  last_seq bigint, unread bigint, last_sender_id uuid, last_sender_name text, last_body text,
  last_removed boolean
)
language sql stable security invoker set search_path = ''
as $$ select * from private.chat_list(p_organisation_id, p_before_at, p_before_id, p_limit) $$;

create function public.chat_messages_page(
  p_organisation_id uuid, p_conversation_id uuid, p_before_seq bigint default null,
  p_after_seq bigint default null, p_limit integer default 50
)
returns table (
  id uuid, seq bigint, sender_user_id uuid, sender_name text, mine boolean, body text,
  created_at timestamptz, edited_at timestamptz, removed_at timestamptz
)
language sql stable security invoker set search_path = ''
as $$
  select * from private.chat_messages_page(
    p_organisation_id, p_conversation_id, p_before_seq, p_after_seq, p_limit)
$$;

create function public.chat_conversation(p_organisation_id uuid, p_conversation_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.chat_conversation(p_organisation_id, p_conversation_id) $$;

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.proname in (
      'set_company_chat', 'chat_switch_preview', 'chat_state', 'chat_contacts', 'chat_start_direct', 'chat_create_group',
      'chat_add_members', 'chat_remove_member', 'chat_send', 'chat_edit_message', 'chat_remove_message',
      'chat_mark_read', 'chat_list', 'chat_messages_page', 'chat_conversation')
  loop
    execute format('revoke all on function %s from public, anon, service_role', v_fn);
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 12. The company export leaves chats out
-- ---------------------------------------------------------------------------------------------

create or replace function private.data_export_tables()
returns table (
  table_name text,
  area text,
  columns jsonb,
  key_columns text[],
  worker_columns text[]
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    c.relname::text,
    coalesce(
      (select a.read_areas[1] from private.area_tables a where a.table_name = c.relname::text),
      'company'
    ),
    (
      select jsonb_agg(jsonb_build_object('name', att.attname, 'type', format_type(att.atttypid, att.atttypmod))
             order by att.attnum)
      from pg_attribute att
      where att.attrelid = c.oid
        and att.attnum > 0
        and not att.attisdropped
        and has_column_privilege('authenticated', c.oid, att.attnum, 'select')
        and att.attname !~ '(_hash|token|secret|password)'
        and format_type(att.atttypid, att.atttypmod) not like 'geography%'
        and format_type(att.atttypid, att.atttypmod) not like 'geometry%'
    ),
    coalesce((
      select array_agg(att.attname::text order by array_position(con.conkey, att.attnum))
      from pg_constraint con
      join pg_attribute att on att.attrelid = con.conrelid and att.attnum = any (con.conkey)
      where con.conrelid = c.oid and con.contype = 'p'
    ), '{}'),
    coalesce((
      select array_agg(distinct att.attname::text)
      from pg_constraint con
      join pg_attribute att on att.attrelid = con.conrelid and att.attnum = any (con.conkey)
      where con.conrelid = c.oid
        and con.contype = 'f'
        and con.confrelid = 'public.workers'::regclass
        and att.attname <> 'organisation_id'
    ), '{}')
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and c.relname not in ('worker_credentials', 'import_rows')
    -- 14.0: a chat is private to the people in it, and an export would copy out the exporter's own.
    -- A person's own messages in their copy: 14.6.
    and c.relname !~ '^chat_'
    and exists (
      select 1 from pg_attribute o
      where o.attrelid = c.oid and o.attname = 'organisation_id' and not o.attisdropped
    )
  order by c.relname
$$;
