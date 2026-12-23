-- Slice 14.6: team chat's safety and records (docs/PHASE_14.md "14.6 design").
--
-- 1. Reports: private.chat_reports, chat_report_copies, chat_report_events. Someone who could read a
--    message reports it; the report takes its own copy of the words and every version before, so nothing
--    that happens to the message later changes it. Owners, super admins and HR see them, never the person
--    one is about, whatever their role or login. Opening one, and everything done with it, is an
--    event nobody edits. The company's activity log never says that one was made: someone reported on
--    could see who did it.
-- 2. Blocks: private.chat_blocks, one to one only. Never HR, never someone you report to or who reports to you.
-- 3. private.chat_notice_readings: who read which version of the notice, and when. A record of reading,
--    never consent.
-- 4. Messages, the versions before, ended stays and read marks go after 12 months, a report 12 months
--    after it is closed (private.chat_tidy, daily, in small transactions).
-- 5. Losing chat, and the company's switch, tell the open screens at once. Group names take no hidden
--    characters.
--
-- All its tables are private: only the functions here read and write them.
--
-- Restated with the lines marked "14.6": private.chat_pair_open, chat_start_direct, chat_create_group, chat_end_stays,
-- chat_state, set_company_chat (from 14.3), chat_conversation (from 14.3).
--
-- Refusals: MLCHK can't block this person; MLCHL reported already, or too many today; MLCHM that report
-- isn't there for you; MLCHN someone else closes your own report, and removes its messages; MLCHU only an
-- owner changes an employee's address to or from an owner's, super admin's or HR's.

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

create table private.chat_reports (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  -- The chat and message it came from. No foreign keys: they go before the report does.
  conversation_id uuid not null,
  message_id uuid,
  chat_kind text not null,
  -- Whose words these are. They never see it.
  about_user_id uuid not null,
  reporter_user_id uuid not null,
  reason text not null constraint chat_reports_reason check (
    reason in ('bullying', 'threat', 'sexual', 'private_details', 'other')
  ),
  note text constraint chat_reports_note check (char_length(note) between 1 and 1000),
  created_at timestamptz not null default clock_timestamp(),
  -- When someone was emailed about it; by the daily one for those nobody was told of, or its own.
  notified_at timestamptz,
  caught_up boolean not null default false,
  closed_at timestamptz,
  closed_by uuid,
  constraint chat_reports_closed check ((closed_at is null) = (closed_by is null)),
  constraint chat_reports_organisation_id_id_key unique (organisation_id, id)
);
create index chat_reports_open_idx on private.chat_reports (organisation_id, created_at) where closed_at is null;
create index chat_reports_closed_idx on private.chat_reports (closed_at) where closed_at is not null;
create index chat_reports_reporter_idx on private.chat_reports (reporter_user_id, created_at);
create unique index chat_reports_once_key on private.chat_reports (message_id, reporter_user_id)
  where message_id is not null;

comment on table private.chat_reports is
  'Slice 14.6: a chat message someone reported. Seen by owners, super admins and HR, never by the person it is about.';

create table private.chat_report_copies (
  organisation_id uuid not null references public.organisations (id),
  report_id uuid not null,
  seq bigint not null,
  message_id uuid not null,
  -- Null, with no words, for someone else's message the reporter chose not to add: only that one was there.
  sender_user_id uuid,
  sent_at timestamptz not null,
  -- The words as they were when it was reported, also of a message already removed.
  body text,
  -- Each version before: {"body", "at"}, oldest first.
  versions jsonb not null default '[]',
  removed_at timestamptz,
  -- Its file (14.4a), kept as long as the report is. Gone when it was deleted before anyone reported it.
  file_id uuid,
  file_name text,
  file_gone boolean not null default false,
  -- False for a message around it, which the reporter chose to add.
  reported boolean not null,
  constraint chat_report_copies_withheld check (
    sender_user_id is not null or (body is null and versions = '[]'::jsonb and file_id is null and not reported)
  ),
  constraint chat_report_copies_pkey primary key (report_id, seq),
  constraint chat_report_copies_report_fkey foreign key (organisation_id, report_id)
    references private.chat_reports (organisation_id, id)
);

create table private.chat_report_events (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id),
  report_id uuid not null,
  actor_user_id uuid not null,
  action text not null constraint chat_report_events_action check (
    action in ('opened', 'note', 'message_removed', 'closed')
  ),
  note text constraint chat_report_events_note check (char_length(note) between 1 and 1000),
  at timestamptz not null default clock_timestamp(),
  constraint chat_report_events_report_fkey foreign key (organisation_id, report_id)
    references private.chat_reports (organisation_id, id)
);
create index chat_report_copies_file_idx on private.chat_report_copies (file_id) where file_id is not null;
create index chat_report_events_report_idx on private.chat_report_events (report_id, id);

-- Which logins are the person reported, and which the one who reported, decided once, when it is made: an
-- employee's address can be changed later, and must not open a report or hide it.
create table private.chat_report_people (
  organisation_id uuid not null references public.organisations (id),
  report_id uuid not null,
  side text not null constraint chat_report_people_side check (side in ('about', 'reporter')),
  user_id uuid not null,
  constraint chat_report_people_pkey primary key (report_id, side, user_id),
  constraint chat_report_people_report_fkey foreign key (organisation_id, report_id)
    references private.chat_reports (organisation_id, id)
);

-- Which rows of the company's activity log are about a report on whom, so that person doesn't read them
-- there: a "report opened" that matches none they can see would tell them it is about them.
create table private.chat_report_log (
  audit_id uuid not null,
  organisation_id uuid not null references public.organisations (id),
  -- Each login that counted as the person it was about when the row was written.
  user_id uuid not null,
  constraint chat_report_log_pkey primary key (audit_id, user_id)
);
create index chat_report_log_user_idx on private.chat_report_log (user_id, audit_id);
comment on table private.chat_report_log is
  'Slice 14.6: activity log rows, and the logins each is hidden from (audit_log_select). Kept as long as the log.';

create table private.chat_blocks (
  organisation_id uuid not null references public.organisations (id),
  blocker_user_id uuid not null,
  blocked_user_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint chat_blocks_pkey primary key (organisation_id, blocker_user_id, blocked_user_id),
  constraint chat_blocks_two check (blocker_user_id <> blocked_user_id)
);
comment on table private.chat_blocks is
  'Slice 14.6: who doesn''t want one-to-one messages from whom. The person blocked is never told.';

create table private.chat_notice_readings (
  organisation_id uuid not null references public.organisations (id),
  user_id uuid not null,
  notice_version text not null,
  read_at timestamptz not null default clock_timestamp(),
  constraint chat_notice_readings_pkey primary key (organisation_id, user_id, notice_version)
);
comment on table private.chat_notice_readings is
  'Slice 14.6: when someone read the team chat notice, and which version. A record of reading, not consent.';

revoke all on table private.chat_reports, private.chat_report_copies, private.chat_report_events,
  private.chat_report_people, private.chat_report_log, private.chat_blocks, private.chat_notice_readings from public, anon, authenticated, service_role;
alter table private.chat_reports enable row level security;
alter table private.chat_report_copies enable row level security;
alter table private.chat_report_events enable row level security;
alter table private.chat_report_people enable row level security;
alter table private.chat_report_log enable row level security;
alter table private.chat_blocks enable row level security;
alter table private.chat_notice_readings enable row level security;

-- How long each thing is kept, in months. For the lawyer to confirm.
create function private.chat_keep_months(p_what text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_what when 'messages' then 12 when 'closed_reports' then 12 end
$$;

revoke all on function private.chat_keep_months(text) from public, anon, authenticated;

-- A report is written once. Only its email and its closing are added, once each; it goes a year after.
create function private.chat_reports_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and (to_jsonb(new) - array['notified_at', 'caught_up', 'closed_at', 'closed_by'])
      = (to_jsonb(old) - array['notified_at', 'caught_up', 'closed_at', 'closed_by'])
    and (old.notified_at is null or (new.notified_at, new.caught_up) is not distinct from (old.notified_at, old.caught_up))
    and (old.closed_at is null
      or (new.closed_at is not distinct from old.closed_at and new.closed_by is not distinct from old.closed_by)) then
    return new;
  end if;
  if tg_op = 'DELETE' and old.closed_at < clock_timestamp()
    - make_interval(months => private.chat_keep_months('closed_reports')) then
    return old;
  end if;
  raise exception 'Chat reports are kept as they were made.' using errcode = 'MLCHD';
end;
$$;

-- Its copies and events: never changed, and gone only with a report whose time is up.
create function private.chat_report_parts_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and exists (
    select 1 from private.chat_reports r
    where r.id = old.report_id and r.closed_at < clock_timestamp()
      - make_interval(months => private.chat_keep_months('closed_reports'))
  ) then
    return old;
  end if;
  raise exception 'Chat reports are kept as they were made.' using errcode = 'MLCHD';
end;
$$;

revoke all on function private.chat_reports_guard() from public, anon, authenticated;
revoke all on function private.chat_report_parts_guard() from public, anon, authenticated;

do $$
declare
  v_table text;
begin
  foreach v_table in array array['chat_reports', 'chat_report_copies', 'chat_report_events', 'chat_report_people'] loop
    execute format(
      'create trigger %1$s_guard_update before update on private.%1$I for each row execute function private.%2$I()',
      v_table, case v_table when 'chat_reports' then 'chat_reports_guard' else 'chat_report_parts_guard' end);
    execute format(
      'create trigger %1$s_guard_delete before delete on private.%1$I for each row
         when (not private.deleting_company_row(old.organisation_id)) execute function private.%2$I()',
      v_table, case v_table when 'chat_reports' then 'chat_reports_guard' else 'chat_report_parts_guard' end);
    execute format('alter table private.%1$I enable always trigger %1$s_guard_update', v_table);
    execute format('alter table private.%1$I enable always trigger %1$s_guard_delete', v_table);
  end loop;
  foreach v_table in array array['chat_reports', 'chat_report_copies', 'chat_report_events',
    'chat_report_people', 'chat_report_log', 'chat_blocks', 'chat_notice_readings'] loop
    execute format(
      'create trigger %1$s_no_truncate before truncate on private.%1$I
         for each statement execute function private.append_only_no_truncate()', v_table);
    execute format('alter table private.%1$I enable always trigger %1$s_no_truncate', v_table);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Who handles a report
-- ---------------------------------------------------------------------------------------------

-- The addresses that are certainly someone's: their login's, confirmed, and their employee record's.
-- Plain ASCII only, as private.manager_clock_candidate, so no look-alike letters match.
create function private.chat_person_emails(p_uid uuid)
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select lower(btrim(x.email)) from (
    select u.email::text from auth.users u where u.id = p_uid and u.email_confirmed_at is not null
    union all
    select w.email from public.workers w where w.id in (select private.identity_worker_ids_for(p_uid))
  ) x where btrim(x.email) ~ '^[!-~]+$'
$$;

revoke all on function private.chat_person_emails(uuid) from public, anon, authenticated;

-- The same login, or two that hold or held one employee record. True at any time, whoever edits what.
create function private.chat_same_record(p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_a = p_b or exists (
    select 1 from private.identity_worker_ids_for(p_a) a
    where a in (select private.identity_worker_ids_for(p_b))
  )
$$;

revoke all on function private.chat_same_record(uuid, uuid) from public, anon, authenticated;

-- That, or an address they share now, as a phone login whose record has the address of a manager login by
-- invite. Only for deciding who a new report is about: a made one has private.chat_report_people. Two
-- logins with nothing in common aren't matched.
create function private.chat_same_person(p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.chat_same_record(p_a, p_b) or exists (
    select 1 from private.chat_person_emails(p_a) a
    where a in (select private.chat_person_emails(p_b))
  )
$$;

revoke all on function private.chat_same_person(uuid, uuid) from public, anon, authenticated;

-- Every login of the company that is this person by the same rule, all at once, and the login itself.
-- p_owners: whether an owner's login counts by an address alone. Not for whom a report is about: HR can put
-- an owner's address on a record, and must not hide a report from the owner that way.
create function private.chat_logins_of(p_organisation_id uuid, p_uid uuid, p_owners boolean)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with ids as materialized (
    select private.identity_worker_ids_for(p_uid) as id
  ),
  mails as materialized (
    select private.chat_person_emails(p_uid) as mail
  ),
  records as (
    select m.user_id, m.worker_id from public.memberships m
    where m.organisation_id = p_organisation_id and m.worker_id is not null
    union
    select m.user_id, l.worker_id from public.memberships m
    join public.manager_clock_links l on l.manager_user_id = m.user_id and l.status in ('accepted', 'unlinked')
    where m.organisation_id = p_organisation_id
  ),
  by_address as (
    select r.user_id from records r join public.workers w on w.id = r.worker_id
    where lower(btrim(w.email)) in (select x.mail from mails x)
    union
    select m.user_id from public.memberships m join auth.users u on u.id = m.user_id
    where m.organisation_id = p_organisation_id and u.email_confirmed_at is not null
      and lower(btrim(u.email::text)) in (select x.mail from mails x)
  )
  select p_uid
  union
  select r.user_id from records r where r.worker_id in (select i.id from ids i)
  union
  select a.user_id from by_address a
  where p_owners or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = a.user_id and 'owner' = any (m.packs))
$$;

revoke all on function private.chat_logins_of(uuid, uuid, boolean) from public, anon, authenticated;

-- Whether this login is the person a report is about ('about') or who made it ('reporter'): as saved when
-- it was made, or by the same login or employee record now. Never by an address, which someone can edit.
create function private.chat_report_is(p_report private.chat_reports, p_uid uuid, p_side text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.chat_report_people x
    where x.report_id = p_report.id and x.side = p_side and x.user_id = p_uid
  ) or private.chat_same_record(p_uid,
    case p_side when 'about' then p_report.about_user_id else p_report.reporter_user_id end)
$$;

revoke all on function private.chat_report_is(private.chat_reports, uuid, text) from public, anon, authenticated;

-- An employee's address says which logins are theirs, so changing it could show someone a report about
-- themselves or hide one from HR. Once a login holds the record, a phone login or a manager's by a clock-in
-- link, only an owner changes it to or from the confirmed address of an owner, super admin or HR login of the
-- company. Any other change is as before, and so is a record no login holds, which a new link (MC.1) needs.
create function private.workers_login_address()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if lower(btrim(new.email)) is not distinct from lower(btrim(old.email))
    -- The server's own path, with nobody signed in.
    or auth.uid() is null
    or private.has_role(old.organisation_id, array['owner']) then
    return new;
  end if;
  if (
    exists (
      select 1 from public.memberships m
      where m.organisation_id = old.organisation_id and m.worker_id = old.id)
    or exists (
      select 1 from public.worker_credentials c
      where c.organisation_id = old.organisation_id and c.worker_id = old.id)
  ) and exists (
    select 1 from public.memberships m join auth.users u on u.id = m.user_id
    where m.organisation_id = old.organisation_id
      and m.packs && array['owner', 'super_admin', 'hr']::public.membership_role[]
      and u.email_confirmed_at is not null
      and lower(btrim(u.email::text)) in (lower(btrim(old.email)), lower(btrim(new.email)))
  ) then
    raise exception 'Only an owner changes this email address.' using errcode = 'MLCHU';
  end if;
  return new;
end;
$$;

revoke all on function private.workers_login_address() from public, anon, authenticated;
create trigger workers_login_address before update of email on public.workers
  for each row execute function private.workers_login_address();
alter table public.workers enable always trigger workers_login_address;

-- Owners, super admins and HR of the company, but for the person a new report would be about.
create function private.chat_report_handlers(p_organisation_id uuid, p_about uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.user_id from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.packs && array['owner', 'super_admin', 'hr']::public.membership_role[]
    -- As chat_report_reader: a role that hides People doesn't see them.
    and not private.member_area_hidden(p_organisation_id, m.user_id, 'people')
    -- As chat_new_report saves it: an owner isn't left out for an address alone.
    and not case when 'owner' = any (m.packs) then private.chat_same_record(m.user_id, p_about)
      else private.chat_same_person(m.user_id, p_about) end
$$;

revoke all on function private.chat_report_handlers(uuid, uuid) from public, anon, authenticated;

-- Those who may handle a report that was made, but for the one who made it.
create function private.chat_report_others(p_report private.chat_reports)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.user_id from public.memberships m
  where m.organisation_id = p_report.organisation_id
    and m.packs && array['owner', 'super_admin', 'hr']::public.membership_role[]
    and not private.member_area_hidden(m.organisation_id, m.user_id, 'people')
    and not private.chat_report_is(p_report, m.user_id, 'about')
    and not private.chat_report_is(p_report, m.user_id, 'reporter')
$$;

revoke all on function private.chat_report_others(private.chat_reports) from public, anon, authenticated;

-- The caller, when they may handle reports here at all. Team chat needn't be on: a report outlives it.
create function private.chat_report_reader(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Lira doesn''t use team chat.' using errcode = 'MLCH0';
  end if;
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'hr']) then
    raise exception 'Only owners and HR see chat reports.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'people');
  return v_uid;
end;
$$;

revoke all on function private.chat_report_reader(uuid) from public, anon, authenticated;

-- The report, for someone who may handle it. The same refusal when it is about them, somebody else's
-- company's, or not there.
create function private.chat_report_for(p_organisation_id uuid, p_report_id uuid, p_uid uuid)
returns private.chat_reports
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_report private.chat_reports;
begin
  select r.* into v_report from private.chat_reports r
  where r.organisation_id = p_organisation_id and r.id = p_report_id
  for update;
  if not found or private.chat_report_is(v_report, p_uid, 'about') then
    raise exception 'That report isn''t there for you.' using errcode = 'MLCHM';
  end if;
  return v_report;
end;
$$;

revoke all on function private.chat_report_for(uuid, uuid, uuid) from public, anon, authenticated;

create function private.chat_reports_waiting(p_organisation_id uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_report_reader(p_organisation_id);
begin
  return (
    select count(*) from private.chat_reports r
    where r.organisation_id = p_organisation_id and r.closed_at is null
      and not private.chat_report_is(r, v_uid, 'about')
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. Reporting
-- ---------------------------------------------------------------------------------------------

-- When this person lost team chat because an owner switched it off, or to managers only, in the last 7 days.
-- Null for anyone else: those who have chat, and those who no longer work here.
create function private.chat_lost_at(p_organisation_id uuid, p_uid uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select max(a.at)
  from public.memberships m
  join public.organisations o on o.id = m.organisation_id
  left join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  join public.audit_log a on a.organisation_id = m.organisation_id and a.action = 'company.chat_changed'
    and a.at > clock_timestamp() - interval '7 days'
    and case when m.role = 'worker'
      then a.before ->> 'chat_mode' = 'everyone' and a.after ->> 'chat_mode' <> 'everyone'
      else a.before ->> 'chat_mode' <> 'off' and a.after ->> 'chat_mode' = 'off' end
  where m.organisation_id = p_organisation_id and m.user_id = p_uid
    and private.chat_company_state(p_organisation_id) in ('off', 'on', 'read_only')
    and case when m.role = 'worker'
      then o.chat_mode <> 'everyone' and w.status = 'active'
        and w.start_date <= (select private.org_today(p_organisation_id))
        and (w.end_date is null or w.end_date >= (select private.org_today(p_organisation_id)))
      else o.chat_mode = 'off' and m.packs && private.manager_packs() end
$$;

revoke all on function private.chat_lost_at(uuid, uuid) from public, anon, authenticated;

-- The caller, when they may report: someone with team chat, or who lost it to the switch lately.
create function private.chat_report_caller(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is not null and not private.from_lira_card()
    and coalesce(current_setting('metalira.audit_channel', true), '') <> 'lira'
    and private.chat_lost_at(p_organisation_id, v_uid) is not null then
    return v_uid;
  end if;
  return private.chat_caller(p_organisation_id, false);
end;
$$;

revoke all on function private.chat_report_caller(uuid) from public, anon, authenticated;

-- What someone may report from: the chats they are in, and each stay that ended in the last 7 days, whether
-- or not they are in that chat again. Taking someone out, or adding them back, hides nothing. Where chat
-- was switched off, the chats they were in until then. A group the app made that they no longer belong
-- in, and whose stay hasn't ended yet, is in neither.
create function private.chat_report_stays(p_organisation_id uuid, p_uid uuid)
returns table (conversation_id uuid, from_seq bigint, until_at timestamptz, past boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_lost timestamptz := private.chat_lost_at(p_organisation_id, p_uid);
begin
  return query
    select s.conversation_id, s.from_seq, s.left_at, true from public.chat_members s
    where s.organisation_id = p_organisation_id and s.user_id = p_uid
      and s.left_at > clock_timestamp() - interval '7 days';
  if v_lost is null then
    return query select s.conversation_id, s.from_seq, 'infinity'::timestamptz, false
      from private.chat_stays_now(p_organisation_id, p_uid) s;
  else
    return query select s.conversation_id, s.from_seq, v_lost, true from public.chat_members s
      where s.organisation_id = p_organisation_id and s.user_id = p_uid and s.left_at is null;
  end if;
end;
$$;

revoke all on function private.chat_report_stays(uuid, uuid) from public, anon, authenticated;

-- One message as a report keeps it: the words now, or those it was removed with, and each version before.
-- One around it, which its writer wasn't reported for: only what anyone in the chat sees of it now.
create function private.chat_copy_message(p_organisation_id uuid, p_report_id uuid, p_message_ids uuid[], p_reported uuid[])
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into private.chat_report_copies
    (organisation_id, report_id, seq, message_id, sender_user_id, sent_at, body, versions, removed_at, reported,
     file_id, file_name, file_gone)
  select p_organisation_id, p_report_id, m.seq, m.id, m.sender_user_id, m.created_at,
    coalesce(m.body, (
      select h.body from private.chat_message_history h
      where m.id = any (p_reported) and h.message_id = m.id and h.change = 'removed' order by h.id desc limit 1)),
    coalesce((
      select jsonb_agg(jsonb_build_object('body', h.body, 'at', h.changed_at) order by h.id)
      from private.chat_message_history h
      where m.id = any (p_reported) and h.message_id = m.id and h.change = 'edited'), '[]'::jsonb),
    m.removed_at, m.id = any (p_reported),
    case when m.id = any (p_reported) or m.removed_at is null then m.file_id end,
    coalesce(f.file_name, (
      select h.file_name from private.chat_message_history h
      where m.id = any (p_reported) and h.message_id = m.id and h.change = 'removed' order by h.id desc limit 1)),
    -- From 7 days after a removal the hourly job may be deleting it at this moment.
    m.file_id is not null and m.id = any (p_reported) and (f.file_deleted_at is not null
      or coalesce(f.removed_at < clock_timestamp()
        - make_interval(days => private.chat_limit('removed_file_days')), false))
  from public.chat_messages m
  left join private.chat_files f on f.id = m.file_id
  where m.organisation_id = p_organisation_id and m.id = any (p_message_ids)
$$;

revoke all on function private.chat_copy_message(uuid, uuid, uuid[], uuid[]) from public, anon, authenticated;

create function private.chat_new_report(
  p_organisation_id uuid, p_uid uuid, p_conversation_id uuid, p_message_id uuid, p_about uuid,
  p_reason text, p_note text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_note text := nullif(btrim(p_note, E' \t\r\n'), '');
  v_id uuid;
begin
  if p_reason is null or p_reason not in ('bullying', 'threat', 'sexual', 'private_details', 'other') then
    raise exception 'Choose what is wrong with it.' using errcode = '22023';
  end if;
  if char_length(v_note) > 1000 then
    raise exception 'Write up to 1,000 characters.' using errcode = '22023';
  end if;
  perform private.chat_lock_sender(p_uid);
  if (
    select count(*) from private.chat_reports r
    where r.reporter_user_id = p_uid and r.created_at > clock_timestamp() - interval '1 day'
  ) >= 10 then
    raise exception 'You''ve reported this already, or reported 10 messages today.' using errcode = 'MLCHL';
  end if;
  insert into private.chat_reports
    (organisation_id, conversation_id, message_id, chat_kind, about_user_id, reporter_user_id, reason, note)
  select p_organisation_id, c.id, p_message_id, c.kind, p_about, p_uid, p_reason, v_note
  from public.chat_conversations c
  where c.organisation_id = p_organisation_id and c.id = p_conversation_id
  on conflict (message_id, reporter_user_id) where message_id is not null do nothing
  returning id into v_id;
  if v_id is null then
    raise exception 'You''ve reported this already, or reported 10 messages today.' using errcode = 'MLCHL';
  end if;
  insert into private.chat_report_people (organisation_id, report_id, side, user_id)
  select p_organisation_id, v_id, 'about', u from private.chat_logins_of(p_organisation_id, p_about, false) u
  union all
  -- An owner too, here: reporting from a second login must not let them remove the message alone.
  select p_organisation_id, v_id, 'reporter', u from private.chat_logins_of(p_organisation_id, p_uid, true) u;
  return v_id;
end;
$$;

revoke all on function private.chat_new_report(uuid, uuid, uuid, uuid, uuid, text, text) from public, anon, authenticated;

-- Another person's message the caller may read, or could until lately, removed or not.
create function private.chat_reportable(p_organisation_id uuid, p_message_id uuid, p_uid uuid)
returns public.chat_messages
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_msg public.chat_messages;
begin
  select m.* into v_msg from public.chat_messages m
  where m.organisation_id = p_organisation_id and m.id = p_message_id and m.sender_user_id <> p_uid;
  if not found or not exists (
    select 1 from private.chat_report_stays(p_organisation_id, p_uid) s
    where s.conversation_id = v_msg.conversation_id and v_msg.seq >= s.from_seq and v_msg.created_at < s.until_at
  ) then
    raise exception 'That chat isn''t there for you.' using errcode = 'MLCH4';
  end if;
  return v_msg;
end;
$$;

revoke all on function private.chat_reportable(uuid, uuid, uuid) from public, anon, authenticated;

-- Whether anyone in the company could look at a report of this message, for the reporter to know first.
-- Never who, and never why not.
create function private.chat_report_check(p_organisation_id uuid, p_message_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_report_caller(p_organisation_id);
  v_msg public.chat_messages := private.chat_reportable(p_organisation_id, p_message_id, v_uid);
begin
  return exists (select 1 from private.chat_report_handlers(p_organisation_id, v_msg.sender_user_id));
end;
$$;

-- p_around: up to 5 messages either side that the reporter can read, copied too.
create function private.chat_report(
  p_organisation_id uuid, p_message_id uuid, p_reason text, p_note text, p_around boolean
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_report_caller(p_organisation_id);
  v_msg public.chat_messages := private.chat_reportable(p_organisation_id, p_message_id, v_uid);
  v_id uuid;
begin
  v_id := private.chat_new_report(
    p_organisation_id, v_uid, v_msg.conversation_id, v_msg.id, v_msg.sender_user_id, p_reason, p_note);
  perform private.chat_copy_message(p_organisation_id, v_id, array(
    select m.id from public.chat_messages m
    where m.conversation_id = v_msg.conversation_id
      and m.seq between v_msg.seq - case when p_around then 5 else 0 end
        and v_msg.seq + case when p_around then 5 else 0 end
      and exists (
        select 1 from private.chat_report_stays(p_organisation_id, v_uid) s
        where s.conversation_id = m.conversation_id and m.seq >= s.from_seq and m.created_at < s.until_at)
  ), array[v_msg.id]);
  return v_id;
end;
$$;

-- Groups the caller was taken out of, or left, in the last 7 days, in them again or not, and every chat of
-- theirs when chat was switched off since: with who wrote among the last 20 messages they could read in
-- each stay. They are never shown the words again.
create function private.chat_left_groups(p_organisation_id uuid)
returns table (conversation_id uuid, title text, left_at timestamptz, writers jsonb)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.chat_report_caller(p_organisation_id);
begin
  return query
    with stays as materialized (
      select s.* from private.chat_report_stays(p_organisation_id, v_uid) s where s.past
    ),
    chats as (
      select c.id, c.kind, c.title, c.source_id, max(s.until_at) as left_at
      from stays s join public.chat_conversations c on c.id = s.conversation_id
      group by c.id
    )
    select t.id,
      -- Null for one to one: the person is the title.
      case when t.kind <> 'direct' then
        coalesce(t.title, private.chat_group_title(p_organisation_id, t.kind, t.source_id), 'A group') end,
      t.left_at, w.writers
    from chats t
    cross join lateral (
      select jsonb_agg(jsonb_build_object('user_id', n.user_id, 'name', n.name,
        -- Whether anyone in the company could look at it. Never who, and never why not.
        'someone', exists (select 1 from private.chat_report_handlers(p_organisation_id, n.user_id)))
        order by n.name) as writers
      from private.chat_names(p_organisation_id, array(
        select m.sender_user_id from stays s
        cross join lateral private.chat_last_seen(s.conversation_id, s.from_seq, s.until_at) m
        where s.conversation_id = t.id and m.sender_user_id <> v_uid)) n
    ) w
    where w.writers is not null
    order by t.left_at desc
    limit 20;
end;
$$;

-- The last 20 messages someone could read in a stay that ended.
create function private.chat_last_seen(p_conversation_id uuid, p_from_seq bigint, p_left_at timestamptz)
returns setof public.chat_messages
language sql
stable
security definer
set search_path = ''
as $$
  select m.* from public.chat_messages m
  where m.conversation_id = p_conversation_id and m.seq >= p_from_seq
    and m.created_at < p_left_at
  order by m.seq desc limit 20
$$;

revoke all on function private.chat_last_seen(uuid, bigint, timestamptz) from public, anon, authenticated;

-- Reports someone in a group the caller was taken out of, or left, in the last 7 days. Copies the last 20
-- messages they could read: the words of the person reported, and the others' only with p_around. Without
-- it theirs are there as "another person wrote here".
create function private.chat_report_left(
  p_organisation_id uuid, p_conversation_id uuid, p_about uuid, p_reason text, p_note text, p_around boolean
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_report_caller(p_organisation_id);
  v_ids uuid[];
  v_theirs uuid[];
  v_id uuid;
begin
  perform private.chat_lock_sender(v_uid);
  if not exists (
    select 1 from private.chat_left_groups(p_organisation_id) g,
      jsonb_array_elements(g.writers) w
    where g.conversation_id = p_conversation_id and (w ->> 'user_id')::uuid = p_about
  ) then
    raise exception 'That chat isn''t there for you.' using errcode = 'MLCH4';
  end if;
  -- Once a person since they were last taken out.
  if exists (
    select 1 from private.chat_reports r
    where r.reporter_user_id = v_uid and r.conversation_id = p_conversation_id and r.about_user_id = p_about
      and r.message_id is null and r.created_at >= (
        select max(s.until_at) from private.chat_report_stays(p_organisation_id, v_uid) s
        where s.past and s.conversation_id = p_conversation_id)
  ) then
    raise exception 'You''ve reported this already, or reported 10 messages today.' using errcode = 'MLCHL';
  end if;
  select array_agg(m.id), array_agg(m.id) filter (where m.sender_user_id = p_about) into v_ids, v_theirs
  from (
    select distinct x.id, x.sender_user_id from private.chat_report_stays(p_organisation_id, v_uid) s
    cross join lateral private.chat_last_seen(s.conversation_id, s.from_seq, s.until_at) x
    where s.past and s.conversation_id = p_conversation_id
  ) m;
  v_id := private.chat_new_report(p_organisation_id, v_uid, p_conversation_id, null, p_about, p_reason, p_note);
  if p_around then
    perform private.chat_copy_message(p_organisation_id, v_id, v_ids, v_theirs);
  else
    perform private.chat_copy_message(p_organisation_id, v_id, v_theirs, v_theirs);
    insert into private.chat_report_copies (organisation_id, report_id, seq, message_id, sent_at, reported)
    select p_organisation_id, v_id, m.seq, m.id, m.created_at, false
    from public.chat_messages m where m.id = any (v_ids) and m.id <> all (v_theirs);
  end if;
  return v_id;
end;
$$;

-- Who to email about a new report, once each, at most 5 reports a company a day and 2 from one person. One
-- nobody could be told of stays untold, for the daily email below. The server's key only.
create function private.claim_chat_report_email(p_report_id uuid)
returns table (organisation_id uuid, user_id uuid)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_report private.chat_reports;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server does this.' using errcode = '42501';
  end if;
  select r.* into v_report from private.chat_reports r where r.id = p_report_id for update;
  if not found or v_report.notified_at is not null then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('metalira:chat_report_email:' || v_report.organisation_id::text, 0));
  if (
    select count(*) from private.chat_reports r
    where r.organisation_id = v_report.organisation_id and not r.caught_up
      and r.notified_at > clock_timestamp() - interval '1 day'
  ) >= 5 or (
    select count(*) from private.chat_reports r
    where r.reporter_user_id = v_report.reporter_user_id and not r.caught_up
      and r.notified_at > clock_timestamp() - interval '1 day'
  ) >= 2 or not exists (select 1 from private.chat_report_others(v_report)) then
    return;
  end if;
  update private.chat_reports r set notified_at = clock_timestamp() where r.id = p_report_id;
  return query
    select v_report.organisation_id, h from private.chat_report_others(v_report) h limit 10;
end;
$$;

-- One email a company a day for the waiting reports nobody was told of: over the limits above, or made
-- when nobody could look. Each person is told only when one of them isn't about them. The server only.
create function private.claim_chat_report_catch_up()
returns table (organisation_id uuid, user_id uuid)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_org uuid;
  v_ids uuid[];
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server does this.' using errcode = '42501';
  end if;
  for v_org in
    select r.organisation_id from private.chat_reports r
    where r.closed_at is null and r.notified_at is null and r.created_at < clock_timestamp() - interval '1 hour'
      and r.organisation_id in (select private.chat_tidy_companies())
      and not exists (
        select 1 from private.chat_reports x where x.organisation_id = r.organisation_id and x.caught_up
          and x.notified_at > clock_timestamp() - interval '23 hours')
      -- One nobody can look at yet takes no other company's turn.
      and exists (select 1 from private.chat_report_others(r))
    group by r.organisation_id
    order by min(r.created_at)
    limit 50
  loop
    perform pg_advisory_xact_lock(hashtextextended('metalira:chat_report_email:' || v_org::text, 0));
    v_ids := array(
      select r.id from private.chat_reports r
      where r.organisation_id = v_org and r.closed_at is null and r.notified_at is null
        and r.created_at < clock_timestamp() - interval '1 hour'
        and exists (select 1 from private.chat_report_others(r))
      for update);
    update private.chat_reports r set notified_at = clock_timestamp(), caught_up = true where r.id = any (v_ids);
    return query
      select distinct v_org, h
      from private.chat_reports r
      cross join lateral private.chat_report_others(r) h
      where r.id = any (v_ids)
      limit 10;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Handling a report
-- ---------------------------------------------------------------------------------------------

-- Before one is opened: who and why, never the words.
create function private.chat_reports_list(p_organisation_id uuid, p_closed boolean, p_limit integer)
returns table (
  id uuid, about_name text, reason text, chat_kind text, created_at timestamptz, closed_at timestamptz,
  opened boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.chat_report_reader(p_organisation_id);
begin
  return query
    with page as materialized (
      select r.* from private.chat_reports r
      where r.organisation_id = p_organisation_id and (r.closed_at is not null) = coalesce(p_closed, false)
        and not private.chat_report_is(r, v_uid, 'about')
      order by coalesce(r.closed_at, r.created_at) desc
      limit least(greatest(coalesce(p_limit, 100), 1), 200)
    )
    select g.id, n.name, g.reason, g.chat_kind, g.created_at, g.closed_at,
      exists (select 1 from private.chat_report_events e where e.report_id = g.id and e.action = 'opened')
    from page g
    left join private.chat_names(p_organisation_id, array(select x.about_user_id from page x)) n
      on n.user_id = g.about_user_id
    order by coalesce(g.closed_at, g.created_at) desc;
end;
$$;

create function private.chat_report_event(
  p_report private.chat_reports, p_uid uuid, p_action text, p_note text default null
)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into private.chat_report_events (organisation_id, report_id, actor_user_id, action, note)
  values (p_report.organisation_id, p_report.id, p_uid, p_action, p_note);
  -- Who did it and what, never which report or about whom. The person it is about doesn't see the row.
  with logged as (
    insert into public.audit_log (organisation_id, actor_id, action, entity)
    values (p_report.organisation_id, p_uid, 'chat.report_' || p_action, 'chat_reports')
    returning id
  )
  insert into private.chat_report_log (audit_id, organisation_id, user_id)
  select l.id, p_report.organisation_id, x.user_id from logged l
  cross join (
    select p.user_id from private.chat_report_people p where p.report_id = p_report.id and p.side = 'about'
    union
    select m.user_id from public.memberships m
    where m.organisation_id = p_report.organisation_id
      and private.chat_same_record(m.user_id, p_report.about_user_id)
  ) x
$$;

revoke all on function private.chat_report_event(private.chat_reports, uuid, text, text) from public, anon, authenticated;

-- The activity log rows about a report on the caller. For audit_log_select, which every read of the log
-- follows, the company's export too: read once a statement, never once a row (20261120110000).
create function private.my_chat_report_log_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select l.audit_id from private.chat_report_log l
  where l.user_id = (select coalesce(private.session_uid(), auth.uid()))
$$;

revoke all on function private.my_chat_report_log_ids() from public, anon;
grant execute on function private.my_chat_report_log_ids() to authenticated;

-- The policy as it is, and one thing more.
do $$
declare
  v_was text;
begin
  select pg_get_expr(p.polqual, p.polrelid) into v_was from pg_policy p
  where p.polrelid = 'public.audit_log'::regclass and p.polname = 'audit_log_select';
  if v_was is null or v_was like '%my_chat_report_log_ids%' then
    raise exception 'Expected the policy audit_log_select';
  end if;
  execute format($policy$
    alter policy audit_log_select on public.audit_log using (
      (%s) and not (entity = 'chat_reports' and id in (select private.my_chat_report_log_ids())))
  $policy$, v_was);
end;
$$;

-- Read again within 10 minutes, as after each thing they do with it, is the same opening.
create function private.chat_report_opened(p_report private.chat_reports, p_uid uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from private.chat_report_events e
    where e.report_id = p_report.id and e.actor_user_id = p_uid
      and e.at > clock_timestamp() - interval '10 minutes'
  ) then
    perform private.chat_report_event(p_report, p_uid, 'opened');
  end if;
end;
$$;

revoke all on function private.chat_report_opened(private.chat_reports, uuid) from public, anon, authenticated;

-- Where the files in a report are, for someone who may read it: also of a message removed since. As
-- chat_files_open, the server makes the address, which works for a minute.
create function private.chat_report_files(p_organisation_id uuid, p_report_id uuid, p_file_ids uuid[])
returns table (id uuid, key uuid, small_key uuid)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.chat_report_reader(p_organisation_id);
  v_report private.chat_reports := private.chat_report_for(p_organisation_id, p_report_id, v_uid);
begin
  perform private.chat_report_opened(v_report, v_uid);
  return query
    select f.id, f.storage_key, f.small_key
    from private.chat_report_copies c
    join private.chat_files f on f.id = c.file_id
    where c.report_id = p_report_id and not c.file_gone and f.file_deleted_at is null
      and c.file_id = any (p_file_ids[1:50]);
end;
$$;

-- The whole report. An opening is recorded, so this is never called to draw a list.
create function private.chat_report_open(p_organisation_id uuid, p_report_id uuid)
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
        'file_gone', c.file_gone, 'id', c.message_id,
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

-- Nobody closes a report they made while someone else could.
create function private.chat_may_close(p_report private.chat_reports, p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not private.chat_report_is(p_report, p_uid, 'reporter')
    or not exists (select 1 from private.chat_report_others(p_report))
$$;

revoke all on function private.chat_may_close(private.chat_reports, uuid) from public, anon, authenticated;

-- note: writes one. remove: takes one reported message out for everyone, never the reporter's own doing, even
-- when nobody else could: reporting must not be a way to take away what someone wrote. close: with a note.
create function private.chat_report_act(
  p_organisation_id uuid, p_report_id uuid, p_action text, p_note text, p_message_id uuid
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_report_reader(p_organisation_id);
  v_report private.chat_reports := private.chat_report_for(p_organisation_id, p_report_id, v_uid);
  v_note text := nullif(btrim(p_note, E' \t\r\n'), '');
  v_done integer;
begin
  if char_length(v_note) > 1000 or (v_note is null and p_action in ('note', 'close')) then
    raise exception 'Write a note of up to 1,000 characters.' using errcode = '22023';
  end if;
  if v_report.closed_at is not null then
    raise exception 'That report isn''t there for you.' using errcode = 'MLCHM';
  end if;
  if p_action = 'note' then
    perform private.chat_report_event(v_report, v_uid, 'note', v_note);
  elsif p_action = 'remove' then
    if private.chat_report_is(v_report, v_uid, 'reporter') then
      raise exception 'Someone else removes a message you reported.' using errcode = 'MLCHN';
    end if;
    -- Who removed it, for chat_messages_guard: not the person who wrote it, nor on their count of messages.
    perform set_config('metalira.chat_remover', v_uid::text, true);
    update public.chat_messages m set body = null, removed_at = clock_timestamp()
    where m.organisation_id = p_organisation_id and m.removed_at is null and m.id = p_message_id and exists (
      select 1 from private.chat_report_copies c
      where c.report_id = p_report_id and c.reported and c.message_id = m.id);
    get diagnostics v_done = row_count;
    perform set_config('metalira.chat_remover', '', true);
    if v_done = 0 then
      return false;
    end if;
    perform private.chat_report_event(v_report, v_uid, 'message_removed', v_note);
    perform private.chat_signal(p_organisation_id, v_report.conversation_id);
  elsif p_action = 'close' then
    if not private.chat_may_close(v_report, v_uid) then
      raise exception 'Someone else closes a report you made.' using errcode = 'MLCHN';
    end if;
    update private.chat_reports r set closed_at = clock_timestamp(), closed_by = v_uid where r.id = p_report_id;
    perform private.chat_report_event(v_report, v_uid, 'closed', v_note);
    -- The reporter's open chat says that someone has looked at it.
    perform private.chat_signal_people(p_organisation_id, array[v_report.reporter_user_id]);
  else
    raise exception 'Choose what to do.' using errcode = '22023';
  end if;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Blocks
-- ---------------------------------------------------------------------------------------------

-- HR blocks nobody and nobody blocks HR: they are who one turns to. Nor someone you report to, or who
-- reports to you: work has to reach both. A worker doesn't block an owner, super admin or ops manager either.
create function private.chat_may_block(p_organisation_id uuid, p_from uuid, p_to uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with two as (
    select m.id as membership_id, m.user_id, m.worker_id, w.line_manager_worker_id, w.line_manager_membership_id,
      'hr' = any (m.packs) and not ('super_admin' = any (m.packs)) as is_hr, m.role = 'worker' as is_worker,
      m.packs && array['owner', 'super_admin', 'hr', 'ops_manager']::public.membership_role[] as runs_it
    from public.memberships m
    left join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
    where m.organisation_id = p_organisation_id and m.user_id in (p_from, p_to)
  )
  select p_from <> p_to and not exists (select 1 from two t where t.is_hr) and not exists (
    select 1 from two a join two b on b.user_id = p_to and b.runs_it
    where a.user_id = p_from and a.is_worker
  ) and not exists (
    select 1 from two a join two b on a.user_id <> b.user_id
    where a.line_manager_worker_id = b.worker_id or a.line_manager_membership_id = b.membership_id
  )
$$;

revoke all on function private.chat_may_block(uuid, uuid, uuid) from public, anon, authenticated;

-- Either has blocked the other, and still may. Someone who becomes one's manager gets through again.
create function private.chat_blocked(p_organisation_id uuid, p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.chat_blocks b
    where b.organisation_id = p_organisation_id
      and (b.blocker_user_id, b.blocked_user_id) in ((p_a, p_b), (p_b, p_a))
      and private.chat_may_block(p_organisation_id, b.blocker_user_id, b.blocked_user_id)
  )
$$;

revoke all on function private.chat_blocked(uuid, uuid, uuid) from public, anon, authenticated;

-- In a one-to-one chat the caller is in. The other person is never told, and gets no signal.
create function private.chat_set_blocked(p_organisation_id uuid, p_conversation_id uuid, p_blocked boolean)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
  v_other uuid;
begin
  perform private.chat_stay(p_organisation_id, p_conversation_id, v_uid);
  select case when c.user_low = v_uid then c.user_high else c.user_low end into v_other
  from public.chat_conversations c where c.id = p_conversation_id and c.kind = 'direct';
  if v_other is null then
    raise exception 'You can''t block this person.' using errcode = 'MLCHK';
  end if;
  if p_blocked then
    if not private.chat_may_block(p_organisation_id, v_uid, v_other) then
      raise exception 'You can''t block this person.' using errcode = 'MLCHK';
    end if;
    insert into private.chat_blocks (organisation_id, blocker_user_id, blocked_user_id)
    values (p_organisation_id, v_uid, v_other)
    on conflict do nothing;
  else
    delete from private.chat_blocks b
    where b.organisation_id = p_organisation_id and b.blocker_user_id = v_uid and b.blocked_user_id = v_other;
  end if;
  return coalesce(p_blocked, false);
end;
$$;

create or replace function private.chat_pair_open(p_organisation_id uuid, p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  -- 14.6: nor while either has blocked the other. Asked last, so a block takes no less time to refuse.
  select case when exists (select 1 from private.chat_reach(p_organisation_id, p_a, array[p_b]))
      or exists (select 1 from private.chat_reach(p_organisation_id, p_b, array[p_a]))
    then not private.chat_blocked(p_organisation_id, p_a, p_b) else false end
$$;

create or replace function private.chat_start_direct(p_organisation_id uuid, p_user_id uuid)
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
  -- 14.6: a chat they have opens whether or not they may write in it now, so choosing someone who
  -- blocked them shows what any chat that can't be written in shows.
  if p_user_id is not null then
    select c.id into v_id from public.chat_conversations c
    join public.chat_members s on s.conversation_id = c.id and s.user_id = v_uid and s.left_at is null
    where c.organisation_id = p_organisation_id and c.kind = 'direct'
      and c.user_low = v_low and c.user_high = v_high;
    if v_id is not null then
      return v_id;
    end if;
  end if;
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

-- ---------------------------------------------------------------------------------------------
-- 6. The notice, group names and closing screens
-- ---------------------------------------------------------------------------------------------

-- The versions the app shows. An older reading stays on record.
create function private.chat_notice_known(p_version text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_version in ('0.4')
$$;

revoke all on function private.chat_notice_known(text) from public, anon, authenticated;

create function private.chat_read_notice(p_organisation_id uuid, p_version text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
begin
  if p_version is null or not private.chat_notice_known(p_version) then
    raise exception 'That notice isn''t the one in use. Reload the page.' using errcode = '22023';
  end if;
  insert into private.chat_notice_readings (organisation_id, user_id, notice_version)
  values (p_organisation_id, v_uid, p_version)
  on conflict do nothing;
  return true;
end;
$$;

-- A group's name: no control, hidden or direction characters, which make one name pass for another, and at
-- least one that can be seen (U+2800 is a blank). The app's rule too (src/server/chat/schemas.ts).
create function private.chat_name_ok(p_name text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_name !~ ('[\u0001-\u001f\u007f-\u009f<>\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f'
      || '\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff0-\ufffb'
      || '\U000e0000-\U000e0fff]')
    and p_name ~ '[^\s\u00a0\u2000-\u200a\u202f\u205f\u2800\u3000]'
$$;

revoke all on function private.chat_name_ok(text) from public, anon, authenticated;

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

-- "Read everything again" to these people's open screens. It holds nothing; what they may no longer
-- read is refused, and leaves their screen and phone.
create function private.chat_signal_people(p_organisation_id uuid, p_user_ids uuid[])
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  select realtime.send(jsonb_build_object('conversation_id', null), 'chat', 'chat:' || u::text, true)
  from unnest(p_user_ids) u
  -- Only those who have ever been in a chat here have a screen that shows one.
  where exists (
    select 1 from public.chat_members s where s.organisation_id = p_organisation_id and s.user_id = u)
$$;

revoke all on function private.chat_signal_people(uuid, uuid[]) from public, anon, authenticated;

create or replace function private.chat_end_stays(p_organisation_id uuid, p_user_ids uuid[])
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
    and c.id = s.conversation_id and c.kind <> 'direct';
  -- 14.6: their open screens close now.
  select private.chat_signal_people(p_organisation_id, p_user_ids)
$$;

create or replace function private.chat_state(p_organisation_id uuid)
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
      'state', case when v_state in ('on', 'read_only') then 'off' else v_state end,
      -- 14.6: chat was switched off for them lately, and there is someone they could report.
      'left_group', private.chat_lost_at(p_organisation_id, v_uid) is not null
        and exists (select 1 from private.chat_report_stays(p_organisation_id, v_uid) s where s.past));
  end if;
  return jsonb_build_object('can_read', true, 'can_send', v_state = 'on',
    'can_make_groups', v_state = 'on' and v_me.is_manager, 'state', v_state,
    -- 14.6: the notice they last read, and whether they were in a group until lately.
    'notice_read', (
      select r.notice_version from private.chat_notice_readings r
      where r.organisation_id = p_organisation_id and r.user_id = v_uid order by r.read_at desc limit 1),
    'left_group', exists (
      select 1 from private.chat_report_stays(p_organisation_id, v_uid) s where s.past));
end;
$$;

create or replace function private.set_company_chat(p_organisation_id uuid, p_mode text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_old text;
  v_out uuid[] := '{}';
  v_before uuid[]; -- 14.6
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
  -- 14.3: the groups' lock first, and "no key": a message being saved looks at this row while it holds
  -- its chat, which the groups below may want.
  perform private.chat_lock_groups(p_organisation_id);
  select o.chat_mode into v_old from public.organisations o where o.id = p_organisation_id for no key update;
  if v_old = p_mode then
    return jsonb_build_object('mode', p_mode, 'changed', false);
  end if;
  v_before := array(select p.user_id from private.chat_people(p_organisation_id) p); -- 14.6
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
  -- 14.6: the open screens of those who no longer have chat close now.
  perform private.chat_signal_people(p_organisation_id, array(
    select u from unnest(v_before) u
    where u not in (select p.user_id from private.chat_people(p_organisation_id) p)));
  -- 14.3: the groups the app makes follow who can use chat now.
  perform private.chat_sync_groups(p_organisation_id);
  perform private.log_audit_impl(
    p_organisation_id, 'company.chat_changed', 'organisations', p_organisation_id,
    jsonb_build_object('chat_mode', v_old), jsonb_build_object('chat_mode', p_mode), null);
  return jsonb_build_object('mode', p_mode, 'changed', true, 'people_out', cardinality(v_out));
end;
$$;

create or replace function private.chat_conversation(p_organisation_id uuid, p_conversation_id uuid)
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
  v_count integer;
  v_places private.chat_place[]; -- 14.3
begin
  select c.* into v_chat from public.chat_conversations c where c.id = p_conversation_id;
  v_users := array(select m.user_id from public.chat_members m
    where m.conversation_id = p_conversation_id and m.left_at is null);
  -- 14.3: the people who belong in it now. A big one lists those who write in it, and oneself.
  if v_chat.source_id is not null then
    v_places := array(select g from private.chat_group_places(
      p_organisation_id, null, v_chat.kind, v_chat.source_id) g where g.user_id = any (v_users));
    v_users := array(select g.user_id from unnest(v_places) g);
  end if;
  v_count := cardinality(v_users);
  if v_chat.source_id is not null and v_count > private.chat_limit('group_people') then
    v_users := array(select g.user_id from unnest(v_places) g where g.leads or g.user_id = v_uid)
      || array(select p.user_id from private.chat_people(p_organisation_id, v_users) p where p.is_manager);
  end if;
  select p.is_manager into v_manager from private.chat_people(p_organisation_id, array[v_uid]) p;
  v_closed := case
    when v_chat.kind = 'direct'
      and not private.chat_pair_open(p_organisation_id, v_chat.user_low, v_chat.user_high) then 'pair'
    when v_chat.kind = 'group'
      and private.chat_group_managers(p_organisation_id, p_conversation_id) = 0 then 'no_manager'
    -- 14.3
    when v_chat.source_id is not null and not private.chat_group_open(v_chat)
      and not private.chat_leads(v_chat, v_uid) then 'leaders' end;
  return jsonb_build_object(
    'id', v_chat.id, 'kind', v_chat.kind, 'title',
      coalesce(v_chat.title, private.chat_group_title(
        p_organisation_id, v_chat.kind, v_chat.source_id, v_manager)),
    -- 14.3
    'people_count', v_count, 'muted', exists (
      select 1 from public.chat_mutes q where q.conversation_id = v_chat.id and q.user_id = v_uid),
    'last_seq', v_chat.last_seq,
    'from_seq', v_stay.from_seq,
    'can_send', v_on and v_closed is null,
    -- Why nobody can send in this chat, the company's switch aside: pair, no_manager or leaders.
    'closed', v_closed,
    -- 14.6
    'blocked', exists (
      select 1 from private.chat_blocks b
      where v_chat.kind = 'direct' and b.organisation_id = p_organisation_id and b.blocker_user_id = v_uid
        and b.blocked_user_id in (v_chat.user_low, v_chat.user_high)),
    'can_block', v_chat.kind = 'direct'
      and private.chat_may_block(p_organisation_id, v_uid,
        case when v_chat.user_low = v_uid then v_chat.user_high else v_chat.user_low end),
    'my_reports', coalesce((
      select jsonb_agg(jsonb_build_object('message_id', r.message_id, 'closed', r.closed_at is not null))
      from private.chat_reports r
      where r.reporter_user_id = v_uid and r.conversation_id = v_chat.id and r.message_id is not null), '[]'::jsonb),
    'last_manager', v_chat.kind = 'group'
      and private.chat_last_manager(p_organisation_id, p_conversation_id, v_uid),
    'can_manage', v_on and v_manager and v_chat.kind = 'group',
    'people', (
      select jsonb_agg(jsonb_build_object(
        'user_id', n.user_id, 'name', n.name, 
        -- 14.3: workers may share one with people they can't message, so names only.
        'job_title', case when v_chat.source_id is null or v_manager then p.job_title end,
        'leads', coalesce((select g.leads from unnest(v_places) g where g.user_id = n.user_id), false),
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
-- 7. One's own messages, to keep
-- ---------------------------------------------------------------------------------------------

-- What the caller wrote, oldest first, a page at a time. HR and owners make a person's copy of
-- everything else, and must never read their chats, so this is theirs alone. Chat needn't be on.
create function private.chat_my_messages(
  p_organisation_id uuid, p_after_at timestamptz, p_after_id uuid, p_limit integer
)
returns table (
  id uuid, created_at timestamptz, chat text, body text, file text, edited_at timestamptz, removed_at timestamptz,
  by_company boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.session_uid();
begin
  if private.from_lira_card() then
    raise exception 'Lira doesn''t use team chat.' using errcode = 'MLCH0';
  end if;
  if v_uid is null or not exists (
    select 1 from public.memberships m where m.organisation_id = p_organisation_id and m.user_id = v_uid
  ) then
    raise exception 'Sign in to use team chat.' using errcode = '42501';
  end if;
  return query
    with page as materialized (
      select m.*, m as msg from public.chat_messages m
      where m.sender_user_id = v_uid and m.organisation_id = p_organisation_id
        and (p_after_at is null or (m.created_at, m.id) > (p_after_at, p_after_id))
      order by m.created_at, m.id
      limit least(greatest(coalesce(p_limit, 500), 1), 1000)
    )
    select g.id, g.created_at,
      -- Never who else was in it. A team's group is named after its supervisor.
      case when c.kind = 'direct' then 'One to one' when c.kind = 'team' then 'Team group'
        else coalesce(c.title, private.chat_group_title(p_organisation_id, c.kind, c.source_id), 'A group') end,
      -- An answer holds its own words only, never those it quotes.
      g.body,
      case when g.removed_at is null then
        case f.kind when 'photo' then 'Photo' when 'voice' then 'Voice note' else f.file_name end end,
      g.edited_at, g.removed_at, g.removed_at is not null and private.chat_company_removed(g.msg)
    from page g join public.chat_conversations c on c.id = g.conversation_id
    left join private.chat_files f on f.id = g.file_id
    order by g.created_at, g.id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 8. What is too old goes
-- ---------------------------------------------------------------------------------------------

-- In place of 14.0's "never deleted": a message, the words before, a stay, a mark or a chat goes only once
-- its time is up, whoever deletes it.
-- A file in a report outlives its message, removed or 12 months old (14.4a's hourly job asks).
create or replace function private.chat_file_held(p_file_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.chat_report_copies c where c.file_id = p_file_id and not c.file_gone)
$$;

-- Its bytes are gone, and so is every message and report it was in: its record may go too.
create function private.chat_file_done(p_file private.chat_files)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_file.sent_at is not null and p_file.file_deleted_at is not null and p_file.holding_cleared_at is not null
    and not exists (select 1 from public.chat_messages m where m.file_id = p_file.id)
    and not exists (select 1 from private.chat_report_copies c where c.file_id = p_file.id)
$$;

revoke all on function private.chat_file_done(private.chat_files) from public, anon, authenticated;

-- Someone who looked at a report removed it, not the person who wrote it. Says nothing of the report.
create function private.chat_company_removed(p_msg public.chat_messages)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.chat_message_history h
    where h.message_id = p_msg.id and h.change = 'removed' and h.changed_by <> p_msg.sender_user_id)
$$;

revoke all on function private.chat_company_removed(public.chat_messages) from public, anon, authenticated;

-- Three functions of 14.4a and 14.4b, changed in one place each. Refused if that place isn't there.
do $$
declare
  v_change record;
  v_body text;
begin
  for v_change in select * from (values
    ('private.chat_messages_guard()'::regprocedure,
     E'\'removed\' end, old.sender_user_id, v_file_name)',
     E'\'removed\' end,\n    -- 14.6: or whoever looked at a report of it.\n    coalesce(nullif(current_setting(\'metalira.chat_remover\', true), \'\')::uuid, old.sender_user_id), v_file_name)'),
    ('private.chat_files_guard()'::regprocedure,
     E'interval \'1 day\' then\n      return old;\n    end if;',
     E'interval \'1 day\' then\n      return old;\n    end if;\n    if private.chat_file_done(old) then -- 14.6\n      return old;\n    end if;'),
    ('private.chat_message_extras(public.chat_messages, public.chat_members, boolean)'::regprocedure,
     E'if p_msg.removed_at is not null then\n    return null;',
     E'if p_msg.removed_at is not null then\n    -- 14.6: not by the person who wrote it.\n    return case when private.chat_company_removed(p_msg) then jsonb_build_object(\'by_company\', true) end;')
  ) t (fn, was, becomes) loop
    v_body := pg_get_functiondef(v_change.fn);
    if (length(v_body) - length(replace(v_body, v_change.was, ''))) <> length(v_change.was) then
      raise exception 'Expected one place to change in %', v_change.fn;
    end if;
    execute replace(v_body, v_change.was, v_change.becomes);
  end loop;
end;
$$;

create function private.chat_expired_guard()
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
    if old.left_at < v_cut then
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

revoke all on function private.chat_expired_guard() from public, anon, authenticated;

do $$
declare
  v_table text;
begin
  foreach v_table in array array['public.chat_conversations', 'public.chat_members', 'public.chat_messages',
    'public.chat_reads', 'private.chat_message_history', 'private.chat_urgent'] loop
    execute format('drop trigger %I on %s', split_part(v_table, '.', 2) || '_guard_delete', v_table);
    execute format(
      'create trigger %I before delete on %s for each row
         when (not private.deleting_company_row(old.organisation_id)) execute function private.chat_expired_guard()',
      split_part(v_table, '.', 2) || '_guard_delete', v_table);
    execute format('alter table %s enable always trigger %I', v_table, split_part(v_table, '.', 2) || '_guard_delete');
  end loop;
end;
$$;

create index chat_messages_age_idx on public.chat_messages (created_at);
create index chat_members_left_idx on public.chat_members (left_at) where left_at is not null;

-- A company under a hold, or closing, keeps everything: its own deletion follows, or it comes back.
create function private.chat_tidy_companies()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select o.id from public.organisations o
  where private.company_hold(o.id) is null
    and not exists (
      select 1 from public.company_closures c where c.organisation_id = o.id and c.cancelled_at is null)
$$;

revoke all on function private.chat_tidy_companies() from public, anon, authenticated;

-- One small step; how many rows went. The oldest first, so a chat never has a hole in it.
create function private.chat_tidy_step(p_what text, p_limit integer)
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

revoke all on function private.chat_tidy_step(text, integer) from public, anon, authenticated, service_role;

-- Each step in a transaction of its own, for 5 minutes at most; what is left goes the next night. A
-- procedure that commits, as 14.3's: no definer and no settings of its own.
create procedure private.chat_tidy(p_rows integer default 2000)
language plpgsql
as $$
declare
  v_what text;
  v_done integer;
  v_begun timestamptz := pg_catalog.clock_timestamp();
begin
  foreach v_what in array array['messages', 'reports', 'files', 'stays', 'reads', 'chats'] loop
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

revoke all on procedure private.chat_tidy(integer) from public, anon, authenticated, service_role;

select cron.schedule('chat-tidy', '40 1 * * *', $$call private.chat_tidy()$$);

-- ---------------------------------------------------------------------------------------------
-- 9. Public wrappers
-- ---------------------------------------------------------------------------------------------

create function public.chat_report_check(p_organisation_id uuid, p_message_id uuid)
returns boolean language sql stable security invoker set search_path = ''
as $$ select private.chat_report_check(p_organisation_id, p_message_id) $$;

create function public.chat_report(
  p_organisation_id uuid, p_message_id uuid, p_reason text, p_note text default null, p_around boolean default false
)
returns uuid language sql volatile security invoker set search_path = ''
as $$ select private.chat_report(p_organisation_id, p_message_id, p_reason, p_note, p_around) $$;

create function public.chat_left_groups(p_organisation_id uuid)
returns table (conversation_id uuid, title text, left_at timestamptz, writers jsonb)
language sql stable security invoker set search_path = ''
as $$ select * from private.chat_left_groups(p_organisation_id) $$;

create function public.chat_report_left(
  p_organisation_id uuid, p_conversation_id uuid, p_about uuid, p_reason text, p_note text default null,
  p_around boolean default false
)
returns uuid language sql volatile security invoker set search_path = ''
as $$ select private.chat_report_left(p_organisation_id, p_conversation_id, p_about, p_reason, p_note, p_around) $$;

create function public.chat_reports_waiting(p_organisation_id uuid)
returns integer language sql stable security invoker set search_path = ''
as $$ select private.chat_reports_waiting(p_organisation_id) $$;

create function public.chat_reports_list(
  p_organisation_id uuid, p_closed boolean default false, p_limit integer default 100
)
returns table (
  id uuid, about_name text, reason text, chat_kind text, created_at timestamptz, closed_at timestamptz,
  opened boolean
)
language sql stable security invoker set search_path = ''
as $$ select * from private.chat_reports_list(p_organisation_id, p_closed, p_limit) $$;

create function public.chat_report_open(p_organisation_id uuid, p_report_id uuid)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.chat_report_open(p_organisation_id, p_report_id) $$;

create function public.chat_report_act(
  p_organisation_id uuid, p_report_id uuid, p_action text, p_note text default null, p_message_id uuid default null
)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.chat_report_act(p_organisation_id, p_report_id, p_action, p_note, p_message_id) $$;

create function public.chat_set_blocked(p_organisation_id uuid, p_conversation_id uuid, p_blocked boolean)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.chat_set_blocked(p_organisation_id, p_conversation_id, p_blocked) $$;

create function public.chat_read_notice(p_organisation_id uuid, p_version text)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.chat_read_notice(p_organisation_id, p_version) $$;

create function public.chat_my_messages(
  p_organisation_id uuid, p_after_at timestamptz default null, p_after_id uuid default null,
  p_limit integer default 500
)
returns table (
  id uuid, created_at timestamptz, chat text, body text, file text, edited_at timestamptz, removed_at timestamptz,
  by_company boolean
)
language sql stable security invoker set search_path = ''
as $$ select * from private.chat_my_messages(p_organisation_id, p_after_at, p_after_id, p_limit) $$;

create function public.chat_report_files(p_organisation_id uuid, p_report_id uuid, p_file_ids uuid[])
returns table (id uuid, key uuid, small_key uuid)
language sql volatile security invoker set search_path = ''
as $$ select * from private.chat_report_files(p_organisation_id, p_report_id, p_file_ids) $$;

create function public.claim_chat_report_catch_up()
returns table (organisation_id uuid, user_id uuid)
language sql volatile security invoker set search_path = ''
as $$ select * from private.claim_chat_report_catch_up() $$;

create function public.claim_chat_report_email(p_report_id uuid)
returns table (organisation_id uuid, user_id uuid)
language sql volatile security invoker set search_path = ''
as $$ select * from private.claim_chat_report_email(p_report_id) $$;

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.proname in (
      'chat_report_check', 'chat_report', 'chat_left_groups', 'chat_report_left', 'chat_reports_waiting',
      'chat_reports_list', 'chat_report_open', 'chat_report_act', 'chat_set_blocked', 'chat_read_notice',
      'chat_my_messages', 'chat_report_files')
  loop
    execute format('revoke all on function %s from public, anon, service_role', v_fn);
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.proname in ('claim_chat_report_email', 'claim_chat_report_catch_up')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end;
$$;
