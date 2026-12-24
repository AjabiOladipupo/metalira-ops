-- Slice 2.3 (docs/PHASE_12_WAVE_2.md "2.3 Joiner and leaver checklists"): a list of tasks that starts by itself
-- when somebody joins or leaves. Off until a company turns Checklists on (2.1's switch).
--
--   checklist_templates, checklist_template_tasks   the lists a company keeps; each save is a new version.
--   worker_checklists, worker_checklist_tasks       one list for one person: the tasks as they were when it started.
--   worker_checklist_events                         who ticked, took back or skipped what, and when. Insert-only.
--
-- A task the app can check (contract signed, bank details approved) has no tick anywhere: private.checklist_view
-- works it out from the record at each reading, so it can't be typed and it goes back by itself.
--
-- private.checklist_view is also the one place that says who sees which task and whose it is now. Every
-- screen, count, email and Lira's read go through it. A task whose answer a reader may not know is left out.
--
-- It holds nothing up. No other part of the app reads these tables, and the trigger on the employee's record
-- never raises: a fault is written down (private.checklist_faults) and the daily job puts it right.
--
-- Error codes: MLJL0 Lira may only tick or skip an ordinary task; MLJL1 history is never edited or deleted;
-- MLJL2 not found, or closed; MLJL3 the list of tasks can't be used as it is; MLJL4 changed since it was looked
-- at; MLJL5 a limit; MLJL6 one's own list; MLJL7 a task the app checks; MLJL8 not this person's task.

set local lock_timeout = '5s';

create function private.patch_once(p_function regprocedure, p_line text, p_new text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_def) - length(replace(v_def, p_line, ''))) / length(p_line) <> 1 then
    raise exception '%: expected this exactly once: %', p_function, p_line;
  end if;
  execute replace(v_def, p_line, p_new);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. Helpers
-- ---------------------------------------------------------------------------------------------

create function private.checklists_not_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Lira can tick or skip an ordinary task. Do the rest on screen.' using errcode = 'MLJL0';
  end if;
end;
$$;

create function private.checklist_history()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Checklists are kept as they were: nothing here is edited or deleted.' using errcode = 'MLJL1';
end;
$$;

create function private.checklist_text_ok(p_text text, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text = btrim(p_text) and char_length(p_text) between 1 and p_max
    and p_text !~ '[\x01-\x1f\x7f-\x9f<>]' and p_text !~* '(://|www\.)' and not private.has_personal_number(p_text)
$$;

-- What the app can check, and in which list.
create function private.checklist_checks(p_kind text)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select case p_kind
    when 'joiner' then array['contract', 'document', 'bank', 'pay_rate', 'worker_app', 'first_clock_in']
    when 'leaver' then array['equipment', 'final_pay', 'document'] else '{}' end
$$;

create function private.checklist_check_title(p_check text, p_document_type text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_check when 'contract' then 'Contract signed' when 'document' then p_document_type || ' on file'
    when 'bank' then 'Bank details approved' when 'pay_rate' then 'Pay rate set'
    when 'worker_app' then 'Joined the worker app' when 'first_clock_in' then 'First clock-in'
    when 'equipment' then 'Equipment returned' when 'final_pay' then 'Final pay released' end
$$;

-- Whether someone with these packs may know the answer to a check, by the rule of the screen that shows it:
--   contract        letters to sign: owner, super admin, HR (2.2a)
--   document        that a restricted paper is on file: also admins and ops managers; an ordinary one also the
--                   line manager when the type says so (2.1)
--   bank, pay_rate  "Needs pay details" on the person's page: every manager but a line manager
--   first_clock_in  who reads attendance; a line manager their own team's
--   final_pay       who reads payroll
-- An ordinary task and "joined the app" are anybody's who sees the list. No "set search_path", as
-- private.audit_part: with one Postgres can't fold it into the view below, which asks it 15,000 times.
create function private.checklist_knows(
  p_packs text[], p_payroll_hidden boolean, p_attendance_hidden boolean, p_team boolean,
  p_check text, p_restricted boolean, p_manager_reads boolean
)
returns boolean
language sql
immutable
as $$
  select case
    when p_check is null or p_check = 'worker_app' then true
    when p_check = 'contract' then p_packs && array['owner', 'hr']
    when p_check = 'document' then p_packs && array['owner', 'hr', 'admin', 'ops_manager']
      or (p_team and not coalesce(p_restricted, true) and coalesce(p_manager_reads, false))
    when p_check in ('bank', 'pay_rate') then p_packs && array['owner', 'hr', 'admin', 'ops_manager', 'finance']
    when p_check = 'first_clock_in' then (p_packs && array['owner', 'hr', 'admin', 'ops_manager'] and not p_attendance_hidden)
      or (p_team and not p_packs && array['finance'])
    when p_check = 'equipment' then p_packs && array['owner', 'hr', 'admin', 'ops_manager', 'finance'] or p_team
    when p_check = 'final_pay' then p_packs && array['owner', 'hr', 'finance'] and not p_payroll_hidden
    else false end
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

create table public.checklist_templates (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  kind text not null constraint checklist_templates_kind_value check (kind in ('joiner', 'leaver')),
  name text not null constraint checklist_templates_name_text check (private.checklist_text_ok(name, 80)),
  applies_to text not null default 'everyone'
    constraint checklist_templates_applies_to_value check (applies_to in ('everyone', 'departments', 'categories')),
  -- Each with the departments under it (12.6).
  department_ids uuid[] not null default '{}',
  categories public.worker_category[] not null default '{}',
  -- The tasks in force: checklist_template_tasks of this version.
  version integer not null default 1 constraint checklist_templates_from_one check (version >= 1),
  status text not null default 'active'
    constraint checklist_templates_status_value check (status in ('active', 'archived')),
  created_at timestamptz not null default now(),
  created_by uuid not null,
  updated_at timestamptz not null default now(),
  constraint checklist_templates_organisation_id_id_key unique (organisation_id, id),
  constraint checklist_templates_lists check (
    (applies_to = 'departments') = (cardinality(department_ids) > 0)
    and (applies_to = 'categories') = (cardinality(categories) > 0)
    and cardinality(department_ids) <= 100
  )
);
create unique index checklist_templates_active_name_key
  on public.checklist_templates (organisation_id, kind, lower(name)) where status = 'active';
comment on table public.checklist_templates is
  'The joiner and leaver lists a company keeps (slice 2.3). Written by save_checklist_template and archive_checklist_template: owner, super admin, HR, admin. Archived, never deleted. A change touches no list already started.';

create table public.checklist_template_tasks (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  template_id uuid not null,
  version integer not null,
  position integer not null constraint checklist_template_tasks_position check (position between 1 and 30),
  -- Null for a task the app checks: its name comes from the check.
  title text constraint checklist_template_tasks_title_text check (private.checklist_text_ok(title, 120)),
  check_kind text constraint checklist_template_tasks_check_value check (
    check_kind in ('contract', 'document', 'bank', 'pay_rate', 'worker_app', 'first_clock_in', 'equipment', 'final_pay')),
  document_type_id uuid,
  responsible text not null
    constraint checklist_template_tasks_responsible_value check (responsible in ('hr', 'line_manager', 'manager', 'person')),
  -- The login, not the membership: it outlives a role change.
  manager_user_id uuid,
  -- Days from the start date or the last day.
  offset_days integer not null constraint checklist_template_tasks_offset check (offset_days between -60 and 60),
  constraint checklist_template_tasks_organisation_id_id_key unique (organisation_id, id),
  constraint checklist_template_tasks_place unique (template_id, version, position),
  constraint checklist_template_tasks_template_fkey foreign key (organisation_id, template_id)
    references public.checklist_templates (organisation_id, id),
  constraint checklist_template_tasks_type_fkey foreign key (organisation_id, document_type_id)
    references public.document_types (organisation_id, id),
  constraint checklist_template_tasks_shape check (
    (title is null) = (check_kind is not null)
    and (coalesce(check_kind, '') = 'document') = (document_type_id is not null)
    and (responsible = 'manager') = (manager_user_id is not null)
    -- Due on the last day, as L2.14 works it out.
    and (coalesce(check_kind, '') <> 'final_pay' or offset_days = 0)
  )
);
create index checklist_template_tasks_org_idx on public.checklist_template_tasks (organisation_id, template_id);
create index checklist_template_tasks_type_idx on public.checklist_template_tasks (organisation_id, document_type_id)
  where document_type_id is not null;
comment on table public.checklist_template_tasks is
  'The tasks of each version of a list (slice 2.3). Insert-only: saving a list writes the next version.';

create table public.worker_checklists (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  kind text not null constraint worker_checklists_kind_value check (kind in ('joiner', 'leaver')),
  template_id uuid not null,
  template_version integer not null,
  name text not null,
  -- The start date or the last day. It follows the record while the list is open, unless somebody chose it.
  counts_from date not null,
  chosen_date boolean not null default false,
  -- After somebody comes back: contracts and clock-ins before this don't count.
  facts_from date,
  -- Null: the app started it.
  started_by uuid,
  started_at timestamptz not null default now(),
  status text not null default 'open'
    constraint worker_checklists_status_value check (status in ('open', 'closed', 'cancelled')),
  -- closed: time (60 days), left (before a joiner list was done). cancelled: stayed (the ending was undone),
  -- hand (somebody stopped it).
  ended_why text constraint worker_checklists_why_value check (ended_why in ('time', 'left', 'stayed', 'hand')),
  ended_at timestamptz,
  ended_by uuid,
  reason text constraint worker_checklists_reason_text check (private.checklist_text_ok(reason, 300)),
  constraint worker_checklists_organisation_id_id_key unique (organisation_id, id),
  constraint worker_checklists_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint worker_checklists_template_fkey foreign key (organisation_id, template_id)
    references public.checklist_templates (organisation_id, id),
  constraint worker_checklists_state check (
    (status = 'open') = (ended_at is null) and (status = 'open') = (ended_why is null)
    and (status = 'closed') = (coalesce(ended_why, '') in ('time', 'left'))
    and (coalesce(ended_why, '') = 'hand') = (reason is not null)
  )
);
create unique index worker_checklists_one_open on public.worker_checklists (worker_id, kind) where status = 'open';
create index worker_checklists_worker_idx on public.worker_checklists (organisation_id, worker_id, started_at);
create index worker_checklists_org_idx on public.worker_checklists (organisation_id, kind, status);
create index worker_checklists_template_idx on public.worker_checklists (organisation_id, template_id);
comment on table public.worker_checklists is
  'A person''s joiner or leaver list (slice 2.3). Started by a trigger on workers, or by hand. Added to, never rewritten: only the date it counts from and its status move.';

create table public.worker_checklist_tasks (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  checklist_id uuid not null,
  worker_id uuid not null,
  position integer not null,
  title text not null,
  check_kind text,
  -- What it is about, when its part of the app was off and somebody ticks it by hand instead. Who may see it,
  -- its note and its lines in the log follow this for good: "Contract signed" is still a contract.
  was_check text,
  document_type_id uuid,
  responsible text not null,
  manager_user_id uuid,
  offset_days integer not null,
  -- Its date is never earlier than this: the day the list started, or the day the person's date was moved
  -- back, so nothing is late on the day it is first asked for.
  not_before date not null,
  -- The date it first fell late on, when a move took that away. Then a later move never gives it a new day.
  late_from date,
  constraint worker_checklist_tasks_one_check check (check_kind is null or was_check is null),
  constraint worker_checklist_tasks_organisation_id_id_key unique (organisation_id, id),
  constraint worker_checklist_tasks_place unique (checklist_id, position),
  constraint worker_checklist_tasks_list_fkey foreign key (organisation_id, checklist_id)
    references public.worker_checklists (organisation_id, id),
  constraint worker_checklist_tasks_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint worker_checklist_tasks_type_fkey foreign key (organisation_id, document_type_id)
    references public.document_types (organisation_id, id)
);
create index worker_checklist_tasks_list_idx on public.worker_checklist_tasks (organisation_id, checklist_id);
create index worker_checklist_tasks_worker_idx on public.worker_checklist_tasks (organisation_id, worker_id);
create index worker_checklist_tasks_type_idx on public.worker_checklist_tasks (organisation_id, document_type_id)
  where document_type_id is not null;
comment on table public.worker_checklist_tasks is
  'The tasks of a person''s list, as they were when it started (slice 2.3). Never changed, but for the day it can first be due and the date it once fell late. Whether one is done isn''t here: worker_checklist_events, or the record itself for a task the app checks.';

create table public.worker_checklist_events (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  seq bigint generated always as identity,
  checklist_id uuid not null,
  task_id uuid,
  worker_id uuid not null,
  kind text not null constraint worker_checklist_events_kind_value check (kind in (
    'started', 'moved', 'closed', 'cancelled', 'reopened', 'ticked', 'tick_taken_back', 'skipped', 'skip_taken_back')),
  -- The person themselves, from the worker app or My checklist.
  by_person boolean not null default false,
  by_user_id uuid,
  note text constraint worker_checklist_events_note_text check (private.checklist_text_ok(note, 300)),
  counts_from date,
  at timestamptz not null default now(),
  constraint worker_checklist_events_organisation_id_id_key unique (organisation_id, id),
  constraint worker_checklist_events_list_fkey foreign key (organisation_id, checklist_id)
    references public.worker_checklists (organisation_id, id),
  constraint worker_checklist_events_task_fkey foreign key (organisation_id, task_id)
    references public.worker_checklist_tasks (organisation_id, id),
  constraint worker_checklist_events_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint worker_checklist_events_shape check (
    (task_id is not null) = (kind in ('ticked', 'tick_taken_back', 'skipped', 'skip_taken_back'))
    -- A tick by hand says who, and a skip says why.
    and (task_id is null or by_user_id is not null)
    and (kind <> 'skipped' or note is not null)
    and (not by_person or kind in ('ticked', 'tick_taken_back'))
  )
);
create index worker_checklist_events_task_idx on public.worker_checklist_events (task_id, seq desc) where task_id is not null;
create index worker_checklist_events_list_idx on public.worker_checklist_events (organisation_id, checklist_id, seq);
create index worker_checklist_events_worker_idx on public.worker_checklist_events (organisation_id, worker_id);
comment on table public.worker_checklist_events is
  'What happened to a list and its tasks: who, when and why (slice 2.3). Insert-only. The last line about a task says where it stands.';

-- What the trigger on the employee's record couldn't do (code: the error's), or left for the morning because
-- too many people were added or ended at once (code 'later'). The daily job does them;
-- System health counts the first kind.
create table private.checklist_faults (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  code text not null,
  at timestamptz not null default now(),
  tries integer not null default 0,
  tried_at timestamptz,
  repaired_at timestamptz
);
create index checklist_faults_waiting_idx on private.checklist_faults (organisation_id, id) where repaired_at is null;
create index checklist_faults_repaired_idx on private.checklist_faults (repaired_at) where repaired_at is not null;
-- Which managers named on a list have had the email about it: written once it went, so one that didn't go is
-- tried again the next morning.
create table private.checklist_told (
  organisation_id uuid not null references public.organisations (id),
  checklist_id uuid not null,
  user_id uuid not null,
  at timestamptz not null default now(),
  primary key (checklist_id, user_id)
);
create index checklist_told_org_idx on private.checklist_told (organisation_id);
alter table private.checklist_told enable row level security;
revoke all on table private.checklist_told from public, anon, authenticated, service_role;
alter table private.checklist_faults enable row level security;
revoke all on table private.checklist_faults from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. Guards and the change log
-- ---------------------------------------------------------------------------------------------

create function private.checklist_templates_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or (new.id, new.organisation_id, new.kind, new.created_at, new.created_by)
    is distinct from (old.id, old.organisation_id, old.kind, old.created_at, old.created_by)
    or new.version not in (old.version, old.version + 1) then
    raise exception 'A list is never deleted. Archive it instead.' using errcode = 'MLJL1';
  end if;
  return new;
end;
$$;

create function private.worker_checklists_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_moves constant text[] := array['status', 'ended_why', 'ended_at', 'ended_by', 'reason', 'counts_from'];
begin
  if tg_op = 'DELETE' or (to_jsonb(new) - v_moves) is distinct from (to_jsonb(old) - v_moves)
    -- What somebody stopped stays stopped.
    or (old.status = 'cancelled' and new.status <> 'cancelled')
    or (new.status = 'cancelled' and new.ended_why = 'stayed' and new.kind <> 'leaver')
    or (new.ended_why = 'left' and new.kind <> 'joiner') then
    raise exception 'Checklists are kept as they were: nothing here is edited or deleted.' using errcode = 'MLJL1';
  end if;
  return new;
end;
$$;

create function private.worker_checklist_tasks_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or new.not_before < old.not_before or (old.late_from is not null and new.late_from is distinct from old.late_from)
    or (to_jsonb(new) - array['not_before', 'late_from']) is distinct from (to_jsonb(old) - array['not_before', 'late_from']) then
    raise exception 'Checklists are kept as they were: nothing here is edited or deleted.' using errcode = 'MLJL1';
  end if;
  return new;
end;
$$;

-- For any writer, the secret key included: a tick is on an open list, on a task no record answers for, and
-- follows from the last one; and nobody ticks for their own record but the tasks meant for them.
create function private.worker_checklist_events_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_list public.worker_checklists;
  v_task public.worker_checklist_tasks;
  v_last text;
begin
  -- One change to a list at a time.
  select l.* into v_list from public.worker_checklists l where l.id = new.checklist_id for update;
  if v_list.id is null or v_list.organisation_id <> new.organisation_id or v_list.worker_id <> new.worker_id then
    raise exception 'That list wasn''t found.' using errcode = 'MLJL2';
  end if;
  if new.task_id is null then
    return new;
  end if;
  select t.* into v_task from public.worker_checklist_tasks t where t.id = new.task_id and t.checklist_id = v_list.id;
  if v_task.id is null or v_list.status <> 'open' then
    raise exception 'That list is closed.' using errcode = 'MLJL2';
  end if;
  if v_task.check_kind is not null and new.kind in ('ticked', 'tick_taken_back') then
    raise exception 'The app ticks this one itself, from the record.' using errcode = 'MLJL7';
  end if;
  if new.worker_id in (select private.identity_worker_ids_for(new.by_user_id))
    and not (new.by_person and v_task.responsible = 'person') then
    raise exception 'Somebody else ticks your own list.' using errcode = 'MLJL6';
  end if;
  select e.kind into v_last from public.worker_checklist_events e
  where e.task_id = new.task_id order by e.seq desc limit 1;
  if (case new.kind when 'tick_taken_back' then v_last is distinct from 'ticked'
    when 'skip_taken_back' then v_last is distinct from 'skipped'
    else coalesce(v_last, '') in ('ticked', 'skipped') end) then
    raise exception 'That task changed since you looked. Look again.' using errcode = 'MLJL4';
  end if;
  return new;
end;
$$;

-- The change log is read by admins. A task about a contract is for those who may know of contracts, and one
-- about final pay for those who read payroll; neither says so by its name either (private.audit_rules).
create function private.worker_checklist_events_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task public.worker_checklist_tasks;
  v_restricted boolean;
begin
  select t.* into v_task from public.worker_checklist_tasks t where t.id = new.task_id;
  select d.restricted into v_restricted from public.document_types d where d.id = v_task.document_type_id;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after, reason)
  select new.organisation_id, new.by_user_id, 'checklist.' || new.kind, 'worker_checklist_events', new.id,
    jsonb_strip_nulls(jsonb_build_object('worker_id', new.worker_id, 'checklist_id', l.id, 'kind', l.kind, 'task', v_task.title,
      'counts_from', new.counts_from,
      'about', case coalesce(v_task.check_kind, v_task.was_check) when 'contract' then 'contract' when 'final_pay' then 'pay' end)),
    case when v_restricted and new.note is not null then 'Reason kept with the list.' else new.note end
  from public.worker_checklists l where l.id = new.checklist_id;
  return null;
end;
$$;

create function private.checklist_templates_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
  values (new.organisation_id, auth.uid(),
    'checklist_template.' || case when tg_op = 'INSERT' then 'added'
      when new.status <> old.status and new.status = 'archived' then 'archived'
      when new.status <> old.status then 'brought_back' else 'changed' end,
    'checklist_templates', new.id,
    jsonb_build_object('name', new.name, 'kind', new.kind, 'applies_to', new.applies_to, 'status', new.status));
  return null;
end;
$$;

create trigger checklist_templates_guard before update or delete on public.checklist_templates
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.checklist_templates_guard();
create trigger checklist_templates_set_updated_at before update on public.checklist_templates
  for each row execute function private.set_updated_at();
create trigger checklist_templates_audit after insert or update on public.checklist_templates
  for each row execute function private.checklist_templates_audit();
create trigger checklist_template_tasks_guard before update or delete on public.checklist_template_tasks
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.checklist_history();
create trigger worker_checklists_guard before update or delete on public.worker_checklists
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.worker_checklists_guard();
create trigger worker_checklist_tasks_guard before update or delete on public.worker_checklist_tasks
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.worker_checklist_tasks_guard();
create trigger worker_checklist_events_check before insert on public.worker_checklist_events
  for each row execute function private.worker_checklist_events_check();
create trigger worker_checklist_events_guard before update or delete on public.worker_checklist_events
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.checklist_history();
create trigger worker_checklist_events_audit after insert on public.worker_checklist_events
  for each row execute function private.worker_checklist_events_audit();
alter table public.worker_checklist_events enable always trigger worker_checklist_events_check;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('checklist_templates', '{people}', '{people}', null, false),
  ('checklist_template_tasks', '{people}', '{people}', null, false),
  ('worker_checklists', '{people}', '{people}', null, false),
  ('worker_checklist_tasks', '{people}', '{people}', null, false),
  -- The person's own tick goes in whatever their role shows.
  ('worker_checklist_events', '{people}', '{people}', 'worker_id', true);
insert into private.section_tables (table_name, sections)
select t, array['checklists'] from unnest(array['checklist_templates', 'checklist_template_tasks',
  'worker_checklists', 'worker_checklist_tasks', 'worker_checklist_events']) t;

do $guards$
declare
  t record;
begin
  for t in
    select a.table_name from private.area_tables a
    join private.section_tables s on s.table_name = a.table_name and s.sections = array['checklists']
    order by a.table_name
  loop
    execute format('alter table public.%I enable row level security', t.table_name);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t.table_name);
    execute format('grant select on table public.%I to authenticated, service_role', t.table_name);
    execute format('create trigger %I after insert on public.%I referencing new table as new_rows
      for each statement execute function private.area_write_guard()', t.table_name || '_area_ins', t.table_name);
    execute format('create trigger %I after update on public.%I referencing old table as old_rows new table as new_rows
      for each statement execute function private.area_write_guard()', t.table_name || '_area_upd', t.table_name);
    execute format('create trigger %I after delete on public.%I referencing old table as old_rows
      for each statement when (not private.deleting_company()) execute function private.area_write_guard()',
      t.table_name || '_area_del', t.table_name);
    execute format('create trigger %I before insert on public.%I
      for each row execute function private.section_new_row_guard(''checklists'')',
      t.table_name || '_section_new', t.table_name);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()',
      t.table_name || '_no_truncate', t.table_name);
    execute (
      select string_agg(format('alter table public.%I enable always trigger %I;', t.table_name, g), ' ')
      from unnest(array[t.table_name || '_area_ins', t.table_name || '_area_upd', t.table_name || '_area_del',
        t.table_name || '_section_new', t.table_name || '_no_truncate', t.table_name || '_guard']) g
    );
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_area_org_ids(array[''people''])))',
      t.table_name || '_area', t.table_name);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.section_off_org_ids(array[''checklists''])))',
      t.table_name || '_section', t.table_name);
  end loop;
end;
$guards$;

-- The lists a company keeps: whoever reads every list. A person's: owners, super admins and HR, for the
-- exports, never their own but an owner's. Everybody else, and every screen, reads private.checklist_view.
create policy checklist_templates_select on public.checklist_templates for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'hr', 'admin', 'ops_manager'])));
create policy checklist_template_tasks_select on public.checklist_template_tasks for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'hr', 'admin', 'ops_manager'])));
-- Final pay's tasks, for a role that hides Payroll: it reads the tables for the copies, and what the screens
-- leave out isn't there either.
create function private.hidden_final_pay_task_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select k.id from public.worker_checklist_tasks k
  where k.check_kind = 'final_pay' and k.organisation_id in (select private.hidden_area_org_ids(array['payroll']))
$$;
revoke all on function private.hidden_final_pay_task_ids() from public, anon, authenticated, service_role;
grant execute on function private.hidden_final_pay_task_ids() to authenticated;
create policy worker_checklist_tasks_final_pay on public.worker_checklist_tasks as restrictive for select to authenticated using (
  check_kind is distinct from 'final_pay' or organisation_id not in (select private.hidden_area_org_ids(array['payroll'])));
create policy worker_checklist_events_final_pay on public.worker_checklist_events as restrictive for select to authenticated using (
  task_id is null or task_id not in (select private.hidden_final_pay_task_ids()));
do $policies$
declare
  t text;
  v_worker constant text := 'worker_id';
begin
  foreach t in array array['worker_checklists', 'worker_checklist_tasks', 'worker_checklist_events'] loop
    execute format('create policy %I on public.%I for select to authenticated using (
      organisation_id in (select private.role_org_ids(array[''owner'']))
      or (organisation_id in (select private.role_org_ids(array[''hr'']))
        and %I not in (select private.my_identity_worker_ids())))', t || '_select', t, v_worker);
  end loop;
end;
$policies$;

-- An admin's or a super admin's own list isn't in the log for them either; and a line about final pay is for
-- those whose role shows Payroll as well.
create policy audit_log_checklists on public.audit_log as restrictive for select to authenticated using (
  entity <> 'worker_checklist_events'
  or organisation_id in (select private.role_org_ids(array['owner']))
  or (
    coalesce(after ->> 'worker_id', '') not in (select private.my_identity_worker_keys())
    and (coalesce(after ->> 'about', '') <> 'pay' or organisation_id not in (select private.hidden_area_org_ids(array['payroll'])))
  )
);

insert into private.audit_rules (scope, name, areas, admin_reads, with_hr, kind, background, staff_part) values
  ('part', 'checklist_templates', '{people}', true, false, 'people', false, 'checklists'),
  ('part', 'worker_checklist_events:open', '{people}', true, false, 'people', false, 'checklists'),
  ('part', 'worker_checklist_events:contract', '{people}', false, true, 'people', false, 'checklists'),
  ('part', 'worker_checklist_events:pay', '{people}', false, true, 'people', false, 'checklists'),
  -- What the app does by itself.
  ('action', 'checklist.started', '{people}', true, false, 'people', true, 'checklists'),
  ('action', 'checklist.moved', '{people}', true, false, 'people', true, 'checklists'),
  ('action', 'checklist.closed', '{people}', true, false, 'people', true, 'checklists'),
  ('action', 'checklist.reopened', '{people}', true, false, 'people', true, 'checklists');
insert into private.audit_database_events (name)
select n from regexp_split_to_table('checklist.started checklist.moved checklist.closed checklist.cancelled
checklist.reopened checklist.ticked checklist.tick_taken_back checklist.skipped checklist.skip_taken_back
checklist_template.added checklist_template.changed checklist_template.archived checklist_template.brought_back', '\s+') n;

do $patch$
begin
  perform private.patch_once('private.audit_part(text, jsonb, jsonb)'::regprocedure,
    $l$    else p_entity
  end$l$,
    $l$    when p_entity = 'worker_checklist_events' then 'worker_checklist_events:' || coalesce(p_after ->> 'about', 'open') -- 2.3
    else p_entity
  end$l$);
  perform private.patch_once('public.log_audit(uuid, text, text, uuid, jsonb, jsonb, text)'::regprocedure,
    $l$  or p_action = 'company.staff_part_changed'$l$,
    $l$  or p_action = 'company.staff_part_changed'
  or p_action like 'checklist%' -- 2.3
  or p_entity in ('checklist_templates', 'checklist_template_tasks', 'worker_checklists', 'worker_checklist_tasks', 'worker_checklist_events')$l$);
end;
$patch$;

-- ---------------------------------------------------------------------------------------------
-- 4. What the record says, and who sees and does what
-- ---------------------------------------------------------------------------------------------

-- Whether each task the app checks is done, from the record now. Null: the part that knows is off. `never`:
-- there is nothing to do, because they never had anything of the company's (equipment). For the
-- lists or the people named; the callers decide who may know the answer.
create function private.checklist_facts(
  p_organisation_id uuid, p_checklist_ids uuid[], p_worker_ids uuid[], p_open boolean, p_before date
)
returns table (task_id uuid, done boolean, never boolean)
language plpgsql
stable
security definer
set search_path = ''
set plan_cache_mode = force_custom_plan
set jit = off
-- Put back when the function ends: see the line below.
set enable_nestloop = on
as $$
declare
  v_today date := private.org_today(p_organisation_id);
  v_documents boolean := not private.section_off(p_organisation_id, 'documents');
  v_letters boolean := not private.section_off(p_organisation_id, 'letters');
  v_equipment boolean := not private.section_off(p_organisation_id, 'equipment');
  v_leavers uuid[] := '{}';
  v_holding uuid[] := '{}';
begin
  -- Without fresh statistics Postgres takes a company of 1,500 for one of 5 and compares every task with
  -- every other. Joined by hash it doesn't matter what it guesses.
  if p_worker_ids is null and coalesce(cardinality(p_checklist_ids), 1000) > 100 then
    perform set_config('enable_nestloop', 'off', true);
  end if;
  if v_equipment then
    v_leavers := array(
      select distinct l.worker_id from public.worker_checklists l
      join public.worker_checklist_tasks k on k.organisation_id = l.organisation_id and k.checklist_id = l.id and k.check_kind = 'equipment'
      where l.organisation_id = p_organisation_id
        and (p_checklist_ids is null or l.id = any (p_checklist_ids)) and (p_worker_ids is null or l.worker_id = any (p_worker_ids))
        and (not p_open or l.status = 'open') and (p_before is null or greatest(l.counts_from + k.offset_days, k.not_before) < p_before));
    if cardinality(v_leavers) > 0 then
      -- The register's own answer to who holds what: a thing marked lost or written off is with nobody.
      v_holding := array(select distinct e.worker_id from private.equipment_now(p_organisation_id, v_leavers) e where e.state = 'with_person');
    end if;
  end if;
  return query
  select k.id, case k.check_kind
    when 'contract' then case when v_letters then exists (
      select 1 from public.letters x
      where x.organisation_id = p_organisation_id and x.worker_id = l.worker_id and x.is_contract
        and x.status in ('signed', 'paper') and (l.facts_from is null or x.sent_at >= l.facts_from)) end
    when 'document' then case when v_documents then exists (
      select 1 from public.worker_documents x
      where x.organisation_id = p_organisation_id and x.worker_id = l.worker_id and x.document_type_id = k.document_type_id
        and x.status = 'active' and (x.expires_on is null or x.expires_on >= v_today)) end
    -- Bank details reach the record only once a second person has approved them.
    when 'bank' then w.bank_name is not null and w.account_name is not null and w.bank_account_enc is not null
    when 'pay_rate' then exists (
      select 1 from public.pay_rates x
      where x.worker_id = l.worker_id and x.effective_from <= greatest(v_today, w.start_date)
        and (x.effective_to is null or x.effective_to >= greatest(v_today, w.start_date)))
    when 'worker_app' then exists (
      select 1 from public.memberships x
      where x.organisation_id = p_organisation_id and x.worker_id = l.worker_id
        and (x.role = 'worker' or private.membership_clock_linked(x.id)))
    when 'first_clock_in' then exists (
      select 1 from public.punches x
      where x.worker_id = l.worker_id and x.kind = 'in' and (l.facts_from is null or x.recorded_at >= l.facts_from))
    when 'equipment' then case when v_equipment then not l.worker_id = any (v_holding) end
    -- A released run paid them for the last day, and no final-pay run for them is still open.
    when 'final_pay' then exists (
      select 1 from public.payslips x join public.payroll_runs r on r.id = x.run_id
      where x.organisation_id = p_organisation_id and x.worker_id = l.worker_id and x.sign = 1
        and r.status = 'released' and l.counts_from between r.period_start and r.period_end
        and (r.kind = 'regular' or (r.kind = 'off_cycle' and r.off_cycle_reason = 'final_pay')))
      and not exists (
        select 1 from public.payroll_run_workers x join public.payroll_runs r on r.id = x.run_id
        where x.organisation_id = p_organisation_id and x.worker_id = l.worker_id and r.off_cycle_reason = 'final_pay'
          and r.status in ('draft', 'review', 'approved') and r.discarded_at is null and r.period_end >= l.counts_from)
    end,
    coalesce(k.check_kind = 'equipment' and v_equipment and not l.worker_id = any (v_holding) and not exists (
      select 1 from public.equipment_movements x
      where x.organisation_id = p_organisation_id and x.worker_id = l.worker_id and x.kind = 'given'
        -- One undone was never theirs.
        and not exists (select 1 from public.equipment_movements u where u.corrects_id = x.id)), false)
  from public.worker_checklists l
  join public.worker_checklist_tasks k on k.organisation_id = l.organisation_id and k.checklist_id = l.id and k.check_kind is not null
  join public.workers w on w.organisation_id = l.organisation_id and w.id = l.worker_id
  where l.organisation_id = p_organisation_id
    and (p_checklist_ids is null or l.id = any (p_checklist_ids))
    and (p_worker_ids is null or l.worker_id = any (p_worker_ids))
    and (not p_open or l.status = 'open')
    and (p_before is null or greatest(l.counts_from + k.offset_days, k.not_before) < p_before);
end;
$$;

-- Every task this manager may see, where it stands, and whose it is now. For p_user_id, not the session, so
-- the morning email asks the same question as the screens.
--   state      done, open, skipped; none (nothing to return: they never had anything); off (its part is switched off, so nobody can tell); past (a closed list
--              whose person has since come back or left: the record is about something else now)
--   who        person, manager, line_manager, hr, owner, or nobody
--   was_name   whose it was, when they can't do it any more
--   mine       this manager is the one to do it. A person's own task becomes HR's once it is late.
create function private.checklist_view(
  p_organisation_id uuid, p_user_id uuid, p_checklist_ids uuid[], p_worker_ids uuid[], p_open boolean, p_late boolean
)
returns table (
  checklist_id uuid, worker_id uuid, task_id uuid, place integer, title text, check_kind text, document_type_id uuid,
  due_on date, state text, late boolean, marked_by text, marked_by_person boolean, marked_at timestamptz, note text,
  who text, who_name text, was_name text, mine boolean, can_tick boolean, can_skip boolean
)
language plpgsql
stable
security definer
set search_path = ''
-- One plan can't serve both one list and the whole company.
set plan_cache_mode = force_custom_plan
set jit = off
set enable_nestloop = on
as $$
#variable_conflict use_column
declare
  v_today date := private.org_today(p_organisation_id);
  v_member public.memberships;
  v_packs text[];
  v_key uuid;
  v_own uuid[];
  v_every boolean;
  v_acts boolean;
  v_payroll_hidden boolean;
  v_attendance_hidden boolean;
begin
  select m.* into v_member from public.memberships m
  where m.organisation_id = p_organisation_id and m.user_id = p_user_id and m.packs && private.manager_packs()
  limit 1;
  if v_member.id is null or private.member_area_hidden(p_organisation_id, p_user_id, 'people') then
    return;
  end if;
  v_packs := v_member.packs::text[];
  v_key := case when private.membership_clock_linked(v_member.id) then null else v_member.worker_id end;
  v_own := array(select private.identity_worker_ids_for(p_user_id));
  v_acts := v_packs && array['owner', 'hr', 'admin'];
  v_every := v_acts or v_packs && array['ops_manager'];
  v_payroll_hidden := private.member_area_hidden(p_organisation_id, p_user_id, 'payroll');
  v_attendance_hidden := private.member_area_hidden(p_organisation_id, p_user_id, 'attendance');
  -- As in private.checklist_facts.
  if p_worker_ids is null and coalesce(cardinality(p_checklist_ids), 1000) > 100 then
    perform set_config('enable_nestloop', 'off', true);
  end if;
  return query
  with m as materialized (
    -- Everyone a task can fall to: a manager who sees People.
    select x.id, x.user_id, x.packs::text[] as packs,
      case when private.membership_clock_linked(x.id) then null else x.worker_id end as key_worker,
      array(select private.identity_worker_ids_for(x.user_id)) as own,
      private.member_area_hidden(p_organisation_id, x.user_id, 'payroll') as payroll_hidden,
      private.member_area_hidden(p_organisation_id, x.user_id, 'attendance') as attendance_hidden,
      'hr' = any (x.packs::text[]) and not 'super_admin' = any (x.packs::text[]) as is_hr,
      x.packs::text[] && array['owner', 'super_admin'] as is_top
    from public.memberships x
    where x.organisation_id = p_organisation_id and x.packs && private.manager_packs()
      and not private.member_area_hidden(p_organisation_id, x.user_id, 'people')
  ),
  t as (
    select l.id as list_id, l.kind, l.status as list_status, l.counts_from, l.facts_from, k.*,
      greatest(l.counts_from + k.offset_days, k.not_before) as due, w.status as worker_status,
      w.line_manager_membership_id as lm_member, w.line_manager_worker_id as lm_worker,
      coalesce(k.check_kind, k.was_check) as about,
      d.restricted, d.manager_reads, l.worker_id = any (v_own) as is_own,
      coalesce(w.line_manager_membership_id = v_member.id, false)
        or coalesce(w.line_manager_worker_id = v_key, false) as team
    from public.worker_checklists l
    join public.worker_checklist_tasks k on k.organisation_id = l.organisation_id and k.checklist_id = l.id
    join public.workers w on w.organisation_id = l.organisation_id and w.id = l.worker_id
    left join public.document_types d on d.id = k.document_type_id
    where l.organisation_id = p_organisation_id
      and (p_checklist_ids is null or l.id = any (p_checklist_ids))
      and (p_worker_ids is null or l.worker_id = any (p_worker_ids))
      and (not p_open or l.status = 'open')
      and (not p_late or greatest(l.counts_from + k.offset_days, k.not_before) < v_today)
  ),
  seen as (
    select t.* from t
    -- One's own list only to an owner; for a manager who sees neither all nor the team, the tasks given them.
    where (not t.is_own or 'owner' = any (v_packs))
      and (v_every or t.team or (t.responsible = 'manager' and t.manager_user_id = p_user_id))
      and private.checklist_knows(v_packs, v_payroll_hidden, v_attendance_hidden, t.team, t.about, t.restricted, t.manager_reads)
  ),
  facts as materialized (
    select * from private.checklist_facts(p_organisation_id, p_checklist_ids, p_worker_ids, p_open,
      case when p_late then v_today end)
  ),
  stand as (
    select s.*, e.kind as mark, e.by_user_id, e.by_person, e.at, e.note,
      case
        when e.kind = 'skipped' then 'skipped'
        when s.check_kind is null then case when e.kind = 'ticked' then 'done' else 'open' end
        when s.list_status <> 'open' and (s.kind = 'joiner') <> (s.worker_status = 'active') then 'past'
        when f.never then 'none'
        else case f.done when true then 'done' when false then 'open' else 'off' end end as st
    from seen s
    left join facts f on f.task_id = s.id
    left join lateral (
      select x.kind, x.by_user_id, x.by_person, x.at, x.note from public.worker_checklist_events x
      where x.task_id = s.id order by x.seq desc limit 1
    ) e on true
  ),
  given as materialized (
    select s.*, a.user_id as to_user,
      case when s.responsible = 'person' then 'person'
        when a.user_id is not null then s.responsible
        when exists (select 1 from m where m.is_hr and not s.worker_id = any (m.own)
            and private.checklist_knows(m.packs, m.payroll_hidden, m.attendance_hidden, false, s.about, s.restricted, s.manager_reads)) then 'hr'
        when exists (select 1 from m where m.is_top and not s.worker_id = any (m.own)) then 'owner'
        else 'nobody' end as falls_to
    from stand s
    left join lateral (
      select m.user_id from m
      where not s.worker_id = any (m.own)
        and case s.responsible when 'manager' then m.user_id = s.manager_user_id
          when 'line_manager' then m.id = s.lm_member or m.key_worker = s.lm_worker else false end
        and private.checklist_knows(m.packs, m.payroll_hidden, m.attendance_hidden,
          coalesce(m.id = s.lm_member, false) or coalesce(m.key_worker = s.lm_worker, false),
          s.about, s.restricted, s.manager_reads)
      order by m.id limit 1
    ) a on s.responsible in ('manager', 'line_manager')
  )
  select g.list_id, g.worker_id, g.id, g.position, g.title, g.check_kind, g.document_type_id, g.due, g.st,
    g.st = 'open' and g.due < v_today and g.list_status = 'open',
    case when g.mark in ('ticked', 'skipped') then (select p.full_name from public.profiles p where p.user_id = g.by_user_id) end,
    g.mark = 'ticked' and g.by_person,
    case when g.mark in ('ticked', 'skipped') then g.at end,
    -- What HR wrote about a restricted paper stays with those who may open it, as 2.1's reasons do.
    case when g.mark in ('ticked', 'skipped') and (v_packs && array['owner', 'hr'] or not coalesce(g.restricted, false)) then g.note end,
    g.falls_to,
    case when g.to_user is not null then (select p.full_name from public.profiles p where p.user_id = g.to_user) end,
    case when g.responsible = 'manager' and g.to_user is null then
        coalesce((select p.full_name from public.profiles p where p.user_id = g.manager_user_id), 'a manager who left')
      when g.responsible = 'line_manager' and g.to_user is null then 'the line manager' end,
    not g.is_own and g.list_status = 'open' and (
      coalesce(g.to_user = p_user_id, false)
      or (g.falls_to = 'hr' or (g.falls_to = 'person' and g.due < v_today)) and exists (
        select 1 from m where m.user_id = p_user_id and m.is_hr)
      or g.falls_to = 'owner' and v_packs && array['owner', 'super_admin']
      -- No HR to look after what a person hasn't done.
      or g.falls_to = 'person' and g.due < v_today and v_packs && array['owner', 'super_admin']
        and not exists (select 1 from m where m.is_hr and not g.worker_id = any (m.own))),
    not g.is_own and g.list_status = 'open' and g.check_kind is null and (v_acts or coalesce(g.to_user = p_user_id, false)),
    not g.is_own and g.list_status = 'open' and v_acts
  from given g;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Starting and following a list
-- ---------------------------------------------------------------------------------------------

-- The list that fits somebody: the nearest department's going up, then their staff category's, then
-- everyone's; of two alike, the older.
create function private.checklist_template_for(
  p_organisation_id uuid, p_kind text, p_department_id uuid, p_category public.worker_category
)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  with recursive up as (
    select d.id, d.parent_id, 0 as step from public.departments d
    where d.organisation_id = p_organisation_id and d.id = p_department_id
    union all
    select d.id, d.parent_id, u.step + 1 from up u
    join public.departments d on d.organisation_id = p_organisation_id and d.id = u.parent_id
    where u.step < 10
  )
  select t.id
  from public.checklist_templates t
  left join lateral (select min(u.step) as step from up u where u.id = any (t.department_ids)) n on true
  where t.organisation_id = p_organisation_id and t.kind = p_kind and t.status = 'active'
    and case t.applies_to when 'departments' then n.step is not null
      when 'categories' then p_category = any (t.categories) else true end
  order by case t.applies_to when 'departments' then 0 when 'categories' then 1 else 2 end, n.step, t.created_at, t.id
  limit 1
$$;

-- Copies the list for a person. A check whose part of the app is off becomes an ordinary task; one that can't
-- apply (clock-in for somebody who doesn't, pay with Payroll off, an archived document type) is left out.
-- Null when nothing is left, or no list fits.
create function private.start_checklist_now(
  p_worker_id uuid, p_kind text, p_template_id uuid, p_counts_from date, p_chosen boolean, p_facts_from date, p_by uuid
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker public.workers;
  v_org public.organisations;
  v_template public.checklist_templates;
  v_list uuid := gen_random_uuid();
  v_count integer;
  v_clocks boolean;
begin
  select w.* into v_worker from public.workers w where w.id = p_worker_id;
  select o.* into v_org from public.organisations o where o.id = v_worker.organisation_id;
  select t.* into v_template from public.checklist_templates t
  where t.organisation_id = v_org.id and t.kind = p_kind and t.status = 'active'
    and t.id = coalesce(p_template_id,
      private.checklist_template_for(v_org.id, p_kind, v_worker.department_id, v_worker.category));
  if v_template.id is null then
    return null;
  end if;
  v_clocks := v_org.shifts_enabled;
  if v_clocks and exists (select 1 from public.attendance_settings a where a.organisation_id = v_org.id) then
    v_clocks := not coalesce((
      select a.off from private.attendance_answers(v_org.id, array[v_worker.id], array[v_worker.start_date]) a limit 1), false);
  end if;
  if not exists (
    select 1 from public.checklist_template_tasks k left join public.document_types d on d.id = k.document_type_id
    where k.template_id = v_template.id and k.version = v_template.version
      and private.checklist_task_fits(k.check_kind, v_clocks, v_org.payroll_enabled, d.status)) then
    return null;
  end if;

  insert into public.worker_checklists (id, organisation_id, worker_id, kind, template_id, template_version, name,
    counts_from, chosen_date, facts_from, started_by)
  values (v_list, v_org.id, v_worker.id, p_kind, v_template.id, v_template.version, v_template.name,
    p_counts_from, p_chosen, p_facts_from, p_by);
  insert into public.worker_checklist_tasks (organisation_id, checklist_id, worker_id, position, title, check_kind,
    was_check, document_type_id, responsible, manager_user_id, offset_days, not_before)
  select v_org.id, v_list, v_worker.id, k.position,
    coalesce(k.title, private.checklist_check_title(k.check_kind, d.name)),
    case when not x.off then k.check_kind end, case when x.off then k.check_kind end, k.document_type_id,
    k.responsible, k.manager_user_id, k.offset_days, private.org_today(v_org.id)
  from public.checklist_template_tasks k
  left join public.document_types d on d.id = k.document_type_id
  cross join lateral (select coalesce(k.check_kind = 'document' and not private.staff_part_on(v_org, 'documents')
    or k.check_kind = 'contract' and not private.staff_part_on(v_org, 'letters')
    or k.check_kind = 'equipment' and not private.staff_part_on(v_org, 'equipment'), false) as off) x
  where k.template_id = v_template.id and k.version = v_template.version
    and private.checklist_task_fits(k.check_kind, v_clocks, v_org.payroll_enabled, d.status);
  insert into public.worker_checklist_events (organisation_id, checklist_id, worker_id, kind, by_user_id, counts_from)
  values (v_org.id, v_list, v_worker.id, 'started', p_by, p_counts_from);

  select count(*) into v_count from public.worker_checklist_tasks k
  where k.checklist_id = v_list and k.responsible = 'person';
  if v_count > 0 and v_worker.status = 'active' then
    insert into public.inbox_items (organisation_id, worker_id, kind, title, body, link_path)
    values (v_org.id, v_worker.id, 'checklist', 'A few things to do as you join', 'Open your list in the app.', '/m/checklist');
  end if;
  return v_list;
end;
$$;

create function private.checklist_task_fits(p_check text, p_clocks boolean, p_payroll boolean, p_type_status text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case p_check when 'first_clock_in' then p_clocks when 'document' then p_type_status = 'active'
    when 'bank' then p_payroll when 'pay_rate' then p_payroll when 'final_pay' then p_payroll else true end
$$;

-- Moves a list on, with its line in the history. By the app when p_by is null.
create function private.move_checklist(
  p_list public.worker_checklists, p_event text, p_why text, p_counts_from date, p_by uuid, p_reason text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_today date := private.org_today(p_list.organisation_id);
  -- What was late before stays late. For a list opened again, before it was closed.
  v_since date := case when p_event = 'reopened' then private.local_day(p_list.organisation_id, p_list.ended_at) else v_today end;
begin
  if p_event in ('moved', 'reopened') then
    update public.worker_checklist_tasks k set late_from = greatest(p_list.counts_from + k.offset_days, k.not_before)
    where k.organisation_id = p_list.organisation_id and k.checklist_id = p_list.id and k.late_from is null
      and greatest(p_list.counts_from + k.offset_days, k.not_before) < v_since;
    -- One that was late once keeps its own days, so moving the date ahead and back clears nothing.
    update public.worker_checklist_tasks k set not_before = v_today
    where k.organisation_id = p_list.organisation_id and k.checklist_id = p_list.id and k.not_before < v_today and k.late_from is null
      and greatest(p_list.counts_from + k.offset_days, k.not_before) >= v_since
      and coalesce(p_counts_from, p_list.counts_from) + k.offset_days < v_today;
  end if;
  update public.worker_checklists l
  set status = case p_event when 'closed' then 'closed' when 'cancelled' then 'cancelled' when 'reopened' then 'open' else l.status end,
      ended_why = case when p_event = 'reopened' then null else coalesce(p_why, l.ended_why) end,
      ended_at = case when p_event in ('closed', 'cancelled') then now() when p_event = 'reopened' then null else l.ended_at end,
      ended_by = case when p_event in ('closed', 'cancelled') then p_by when p_event = 'reopened' then null else l.ended_by end,
      reason = case when p_event = 'cancelled' then p_reason else l.reason end,
      counts_from = coalesce(p_counts_from, l.counts_from)
  where l.id = p_list.id;
  insert into public.worker_checklist_events (organisation_id, checklist_id, worker_id, kind, by_user_id, note, counts_from)
  values (p_list.organisation_id, p_list.id, p_list.worker_id, p_event, p_by, p_reason, p_counts_from);
end;
$$;

-- Makes a person's lists agree with their record. It reads the record as it is, so running it again changes
-- nothing. p_new: they were just added, just left or just came back, so a list may start.
create function private.follow_checklists(p_worker_id uuid, p_new boolean, p_old_end date)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_days constant integer := 60;
  w public.workers;
  l public.worker_checklists;
  v_today date;
  v_last_end date;
begin
  -- One change to a person's lists at a time. In the trigger the row is this transaction's already.
  select x.* into w from public.workers x where x.id = p_worker_id for no key update;
  if w.id is null or private.section_off(w.organisation_id, 'checklists') then
    return;
  end if;
  v_today := private.org_today(w.organisation_id);
  -- The last time they left before this start, as far as the app knows.
  v_last_end := greatest(
    (select max(o.end_date) from public.worker_offboardings o
     where o.organisation_id = w.organisation_id and o.worker_id = w.id and o.end_date < w.start_date),
    (select max(x.counts_from) from public.worker_checklists x
     where x.worker_id = w.id and x.kind = 'leaver' and not x.chosen_date and x.counts_from < w.start_date),
    case when p_old_end < w.start_date then p_old_end end);

  if w.status = 'active' then
    -- Still here: their leaver list is cancelled and kept.
    for l in
      select x.* from public.worker_checklists x
      where x.worker_id = w.id and x.kind = 'leaver' and x.status in ('open', 'closed') order by x.started_at
    loop
      if l.status = 'open' or l.counts_from >= w.start_date then
        perform private.move_checklist(l, 'cancelled', 'stayed', null, null, null);
      end if;
    end loop;

    select x.* into l from public.worker_checklists x
    where x.worker_id = w.id and x.kind = 'joiner' order by (x.status = 'open') desc, x.started_at desc, x.id limit 1;
    if l.status = 'open' then
      if not l.chosen_date and l.counts_from <> w.start_date then
        perform private.move_checklist(l, 'moved', null, w.start_date, null, null);
      end if;
      return;
    end if;
    -- The same joining goes on: the ending was a mistake, or a date moved after 60 days.
    if l.id is not null and not l.chosen_date and l.status = 'closed' and coalesce(l.counts_from > v_last_end, true)
      and w.start_date + c_days >= v_today
      and (l.ended_why = 'left' and l.counts_from = w.start_date or l.ended_why = 'time' and l.counts_from <> w.start_date) then
      perform private.move_checklist(l, 'reopened', null, w.start_date, null, null);
      return;
    end if;
    if w.start_date >= v_today - 30 and (
      p_new and (l.id is null or l.counts_from <= v_last_end or (l.ended_why = 'left' and l.counts_from <> w.start_date))
      -- Their new start date came after they were put back.
      or v_last_end is not null and (l.id is null or l.counts_from <= v_last_end)) then
      perform private.start_checklist_now(w.id, 'joiner', null, w.start_date, false, v_last_end + 1, null);
    end if;
    return;
  end if;

  for l in
    select x.* from public.worker_checklists x where x.worker_id = w.id and x.kind = 'joiner' and x.status = 'open'
  loop
    perform private.move_checklist(l, 'closed', 'left', null, null, null);
  end loop;
  -- Their list for this leaving, if there was one.
  select x.* into l from public.worker_checklists x
  where x.worker_id = w.id and x.kind = 'leaver' and coalesce(x.ended_why, '') <> 'stayed'
    and (x.chosen_date or x.status = 'open' or x.counts_from >= least(w.start_date, w.end_date))
  order by (x.status = 'open') desc, x.started_at desc, x.id limit 1;
  if l.id is not null then
    if not l.chosen_date and l.counts_from <> coalesce(w.end_date, l.counts_from) then
      if l.status = 'open' then
        perform private.move_checklist(l, 'moved', null, w.end_date, null, null);
      elsif l.status = 'closed' and w.end_date + c_days >= v_today then
        perform private.move_checklist(l, 'reopened', null, w.end_date, null, null);
      end if;
    end if;
    return;
  end if;
  if p_new and coalesce(w.end_date, v_today) >= v_today - c_days then
    perform private.start_checklist_now(w.id, 'leaver', null, coalesce(w.end_date, v_today), false, null, null);
  end if;
end;
$$;

-- Every way of adding, ending, putting back and re-dating somebody goes through their record, so this sees
-- them all. Nothing here stops one: a fault is written down, and the daily job tries again.
create function private.workers_checklists()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_started integer;
  v_wait text;
begin
  if private.section_off(new.organisation_id, 'checklists') then
    return null;
  end if;
  if tg_op = 'INSERT' and (new.status <> 'active' or new.start_date < private.org_today(new.organisation_id) - 30) then
    return null;
  end if;
  -- Starting a list takes a few milliseconds. A file of 2,000 new starters, or 200 people ended at once,
  -- mustn't run out of time for it: past 200 lists or 3 seconds, the rest wait for the morning.
  if tg_op = 'INSERT' or old.status is distinct from new.status then
    v_started := coalesce(nullif(current_setting('metalira.checklists_started', true), ''), '0')::integer + 1;
    perform set_config('metalira.checklists_started', v_started::text, true);
    if v_started > 200 or clock_timestamp() - statement_timestamp() > interval '3 seconds' then
      insert into private.checklist_faults (organisation_id, worker_id, code) values (new.organisation_id, new.id, 'later');
      return null;
    end if;
  end if;
  -- And it waits for nobody: a list, or its template, that somebody else holds is a fault for the morning.
  v_wait := current_setting('lock_timeout');
  begin
    perform set_config('lock_timeout', '1s', true);
    perform private.follow_checklists(new.id, tg_op = 'INSERT' or old.status is distinct from new.status,
      case when tg_op = 'UPDATE' then old.end_date end);
    perform set_config('lock_timeout', v_wait, true);
  exception when others then
    -- Undone with the rest of the block: lock_timeout is what it was.
    begin
      insert into private.checklist_faults (organisation_id, worker_id, code) values (new.organisation_id, new.id, sqlstate);
    exception when others then
      raise warning 'workers_checklists: % %', new.id, sqlstate;
    end;
  end;
  return null;
end;
$$;
create trigger workers_checklists_insert after insert on public.workers
  for each row execute function private.workers_checklists();
create trigger workers_checklists_update after update of status, start_date, end_date on public.workers
  for each row when (old.status is distinct from new.status or old.start_date is distinct from new.start_date
    or old.end_date is distinct from new.end_date)
  execute function private.workers_checklists();

-- ---------------------------------------------------------------------------------------------
-- 6. The company's lists
-- ---------------------------------------------------------------------------------------------

-- Checklists is on, People shows, and the caller holds one of these packs. Returns the caller.
create function private.checklists_caller(p_organisation_id uuid, p_packs text[])
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or p_organisation_id is null or not private.has_role(p_organisation_id, p_packs) then
    raise exception 'Your role can''t do this with checklists.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'checklists');
  perform private.assert_area_visible(p_organisation_id, 'people');
  return v_uid;
end;
$$;

-- p_tasks: [{title | check, document_type_id, who, manager_user_id, days}], in order. p_version: the version
-- the form was opened at.
create function private.save_checklist_template(
  p_organisation_id uuid, p_template_id uuid, p_version integer, p_kind text, p_name text, p_applies_to text,
  p_department_ids uuid[], p_categories public.worker_category[], p_tasks jsonb
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_row public.checklist_templates;
  v_task record;
  v_type public.document_types;
  v_manager public.memberships;
  v_at text;
  v_name text := btrim(coalesce(p_name, ''));
  c_uuid constant text := '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$';
begin
  perform private.checklists_not_lira();
  v_uid := private.checklists_caller(p_organisation_id, array['owner', 'hr', 'admin']);
  if not private.checklist_text_ok(v_name, 80) then
    raise exception 'Give the list a plain name of up to 80 characters, with no web address or personal number.' using errcode = 'MLJL3';
  end if;
  if p_kind is null or p_kind not in ('joiner', 'leaver') or p_applies_to is null
    or p_applies_to not in ('everyone', 'departments', 'categories')
    or p_applies_to = 'departments' and coalesce(cardinality(p_department_ids), 0) not between 1 and 100
    or p_applies_to = 'categories' and coalesce(cardinality(p_categories), 0) = 0 then
    raise exception 'Choose who this list is for.' using errcode = 'MLJL3';
  end if;
  if p_applies_to = 'departments' and exists (select 1 from unnest(p_department_ids) u where not exists (
    select 1 from public.departments d where d.organisation_id = p_organisation_id and d.id = u)) then
    raise exception 'Choose the company''s own departments.' using errcode = 'MLJL3';
  end if;
  if p_tasks is null or jsonb_typeof(p_tasks) <> 'array' or jsonb_array_length(p_tasks) not between 1 and 30 then
    raise exception 'A list has 1 to 30 tasks.' using errcode = 'MLJL5';
  end if;

  for v_task in
    select x.n::integer as n, nullif(x.t ->> 'title', '') as title, nullif(x.t ->> 'check', '') as check_kind,
      case when x.t ->> 'document_type_id' ~* c_uuid then (x.t ->> 'document_type_id')::uuid end as type_id, x.t ->> 'who' as who,
      case when x.t ->> 'manager_user_id' ~* c_uuid then (x.t ->> 'manager_user_id')::uuid end as manager,
      case when x.t ->> 'days' ~ '^-?[0-9]{1,3}$' then (x.t ->> 'days')::integer end as days
    from jsonb_array_elements(p_tasks) with ordinality x(t, n) order by x.n
  loop
    v_at := 'Task ' || v_task.n || ': ';
    if (v_task.title is null) = (v_task.check_kind is null) then
      raise exception '%write what to do, or choose something the app checks.', v_at using errcode = 'MLJL3';
    end if;
    if v_task.title is not null and not private.checklist_text_ok(v_task.title, 120) then
      raise exception '%use up to 120 plain characters, with no web address or personal number.', v_at using errcode = 'MLJL3';
    end if;
    if v_task.check_kind is not null and not (v_task.check_kind = any (private.checklist_checks(p_kind))) then
      raise exception '%the app can''t check that in this kind of list.', v_at using errcode = 'MLJL3';
    end if;
    if v_task.days is null or v_task.days not between -60 and 60 then
      raise exception '%choose a day up to 60 days before or after.', v_at using errcode = 'MLJL3';
    end if;
    v_type := null;
    if v_task.check_kind = 'document' then
      select d.* into v_type from public.document_types d
      where d.organisation_id = p_organisation_id and d.id = v_task.type_id and d.status = 'active' and not d.for_letters;
      if v_type.id is null then
        raise exception '%choose one of your document types.', v_at using errcode = 'MLJL3';
      end if;
    end if;
    -- Nobody is given a task whose answer they may not know.
    if v_task.who = 'person' then
      if p_kind <> 'joiner' then
        raise exception '%somebody who left can''t open the app, so give it to HR or a manager.', v_at using errcode = 'MLJL3';
      end if;
      if v_task.check_kind in ('pay_rate', 'first_clock_in') or coalesce(v_type.hr_only, false) then
        raise exception '%that one is for HR.', v_at using errcode = 'MLJL3';
      end if;
    elsif v_task.who = 'manager' then
      select m.* into v_manager from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = v_task.manager and m.packs && private.manager_packs();
      if v_manager.id is null or private.member_area_hidden(p_organisation_id, v_task.manager, 'people')
        or not private.checklist_knows(v_manager.packs::text[], private.member_area_hidden(p_organisation_id, v_task.manager, 'payroll'),
          private.member_area_hidden(p_organisation_id, v_task.manager, 'attendance'), false, v_task.check_kind,
          v_type.restricted, v_type.manager_reads) then
        raise exception '%that manager''s role doesn''t show it. Choose somebody else.', v_at using errcode = 'MLJL3';
      end if;
    elsif v_task.who = 'line_manager' then
      if not private.checklist_knows(array['line_manager'], true, true, true, v_task.check_kind, v_type.restricted, v_type.manager_reads) then
        raise exception '%line managers can''t see that. Give it to HR.', v_at using errcode = 'MLJL3';
      end if;
    elsif v_task.who is distinct from 'hr' then
      raise exception '%choose who does it.', v_at using errcode = 'MLJL3';
    end if;
  end loop;
  if exists (
    select 1 from jsonb_array_elements(p_tasks) x(t) where nullif(x.t ->> 'check', '') is not null
    group by x.t ->> 'check', x.t ->> 'document_type_id' having count(*) > 1) then
    raise exception 'The app checks the same thing twice in this list. Take one out.' using errcode = 'MLJL3';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('checklist_templates:' || p_organisation_id::text, 0));
  if exists (select 1 from public.checklist_templates t where t.organisation_id = p_organisation_id and t.kind = p_kind
    and t.status = 'active' and lower(t.name) = lower(v_name) and t.id is distinct from p_template_id) then
    raise exception 'You already have a list with this name.' using errcode = 'MLJL3';
  end if;
  if p_template_id is null then
    if (select count(*) from public.checklist_templates t where t.organisation_id = p_organisation_id and t.status = 'active') >= 10 then
      raise exception 'You have 10 lists. Archive one first.' using errcode = 'MLJL5';
    end if;
    insert into public.checklist_templates (organisation_id, kind, name, applies_to, department_ids, categories, created_by)
    values (p_organisation_id, p_kind, v_name, p_applies_to,
      case when p_applies_to = 'departments' then p_department_ids else '{}' end,
      case when p_applies_to = 'categories' then p_categories else '{}' end, v_uid)
    returning * into v_row;
  else
    select t.* into v_row from public.checklist_templates t
    where t.organisation_id = p_organisation_id and t.id = p_template_id for update;
    if v_row.id is null or v_row.kind <> p_kind or v_row.status <> 'active' then
      raise exception 'That list wasn''t found.' using errcode = 'MLJL2';
    end if;
    if v_row.version is distinct from p_version then
      raise exception 'Somebody changed this list since you opened it. Open it again.' using errcode = 'MLJL4';
    end if;
    update public.checklist_templates t
    set name = v_name, applies_to = p_applies_to, version = t.version + 1,
        department_ids = case when p_applies_to = 'departments' then p_department_ids else '{}' end,
        categories = case when p_applies_to = 'categories' then p_categories else '{}' end
    where t.id = v_row.id returning * into v_row;
  end if;
  insert into public.checklist_template_tasks (organisation_id, template_id, version, position, title, check_kind,
    document_type_id, responsible, manager_user_id, offset_days)
  select p_organisation_id, v_row.id, v_row.version, x.n, nullif(x.t ->> 'title', ''), nullif(x.t ->> 'check', ''),
    case when x.t ->> 'check' = 'document' then (x.t ->> 'document_type_id')::uuid end, x.t ->> 'who',
    case when x.t ->> 'who' = 'manager' then (x.t ->> 'manager_user_id')::uuid end,
    case when x.t ->> 'check' = 'final_pay' then 0 else (x.t ->> 'days')::integer end
  from jsonb_array_elements(p_tasks) with ordinality x(t, n);
  return v_row.id;
end;
$$;

create function private.archive_checklist_template(p_organisation_id uuid, p_template_id uuid, p_archive boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.checklists_not_lira();
  perform private.checklists_caller(p_organisation_id, array['owner', 'hr', 'admin']);
  perform pg_advisory_xact_lock(hashtextextended('checklist_templates:' || p_organisation_id::text, 0));
  if not coalesce(p_archive, true) and (select count(*) from public.checklist_templates t
    where t.organisation_id = p_organisation_id and t.status = 'active') >= 10 then
    raise exception 'You have 10 lists. Archive one first.' using errcode = 'MLJL5';
  end if;
  if not coalesce(p_archive, true) and exists (
    select 1 from public.checklist_templates t join public.checklist_templates o
      on o.organisation_id = t.organisation_id and o.kind = t.kind and o.status = 'active' and lower(o.name) = lower(t.name)
    where t.organisation_id = p_organisation_id and t.id = p_template_id and t.status = 'archived') then
    raise exception 'You already have a list with this name. Change that one''s name first.' using errcode = 'MLJL3';
  end if;
  update public.checklist_templates t set status = case when coalesce(p_archive, true) then 'archived' else 'active' end
  where t.organisation_id = p_organisation_id and t.id = p_template_id
    and t.status = case when coalesce(p_archive, true) then 'active' else 'archived' end;
  if not found then
    raise exception 'That list wasn''t found.' using errcode = 'MLJL2';
  end if;
end;
$$;

-- Two lists to start from, the first time a company turns Checklists on. Guidance to edit: they say nothing
-- of what any law asks for.
create function private.seed_checklist_templates(p_organisation_id uuid, p_actor uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_joiner uuid;
  v_leaver uuid;
begin
  if exists (select 1 from public.checklist_templates t where t.organisation_id = p_organisation_id) then
    return;
  end if;
  insert into public.checklist_templates (organisation_id, kind, name, created_by)
  values (p_organisation_id, 'joiner', 'Joining', p_actor) returning id into v_joiner;
  insert into public.checklist_templates (organisation_id, kind, name, created_by)
  values (p_organisation_id, 'leaver', 'Leaving', p_actor) returning id into v_leaver;
  insert into public.checklist_template_tasks (organisation_id, template_id, version, position, title, check_kind, responsible, offset_days)
  select p_organisation_id, v_joiner, 1, row_number() over (order by x.n), x.title, x.check_kind, x.who, x.days
  from (values
    (1, null, 'contract', 'hr', 0), (2, null, 'bank', 'person', 0), (3, null, 'pay_rate', 'hr', 0),
    (4, null, 'worker_app', 'person', 0),
    (5, 'Get their uniform, tools or desk ready', null, 'line_manager', -1),
    (6, 'Show them round and introduce the team', null, 'line_manager', 0),
    (7, null, 'first_clock_in', 'hr', 1),
    (8, 'Ask how the first week went', null, 'line_manager', 7)) x(n, title, check_kind, who, days);
  insert into public.checklist_template_tasks (organisation_id, template_id, version, position, title, check_kind, responsible, offset_days)
  select p_organisation_id, v_leaver, 1, row_number() over (order by x.n), x.title, x.check_kind, x.who, x.days
  from (values
    (1, 'Hand over their work', null, 'line_manager', -1),
    (2, null, 'equipment', 'line_manager', 0),
    (3, 'Close their email and other accounts', null, 'hr', 0),
    (4, null, 'final_pay', 'hr', 0),
    (5, 'Give back any papers of theirs you hold', null, 'hr', 7)) x(n, title, check_kind, who, days);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. A person's list, on the manager's side
-- ---------------------------------------------------------------------------------------------

create function private.checklist_not_own(p_worker_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_worker_id in (select private.my_identity_worker_ids()) then
    raise exception 'Somebody else looks after your own list.' using errcode = 'MLJL6';
  end if;
end;
$$;

-- By hand: for somebody who was here before, or added while Checklists was off.
create function private.start_checklist(p_organisation_id uuid, p_worker_id uuid, p_template_id uuid, p_counts_from date)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_worker public.workers;
  v_kind text;
  v_date date;
  v_list uuid;
  v_today date := private.org_today(p_organisation_id);
begin
  perform private.checklists_not_lira();
  v_uid := private.checklists_caller(p_organisation_id, array['owner', 'hr', 'admin']);
  perform private.checklist_not_own(p_worker_id);
  select w.* into v_worker from public.workers w where w.organisation_id = p_organisation_id and w.id = p_worker_id
  for no key update;
  select t.kind into v_kind from public.checklist_templates t
  where t.organisation_id = p_organisation_id and t.id = p_template_id and t.status = 'active';
  if v_worker.id is null or v_kind is null then
    raise exception 'Choose the person and one of the company''s lists.' using errcode = 'MLJL2';
  end if;
  if (v_kind = 'joiner') <> (v_worker.status = 'active') then
    raise exception 'A joiner list is for somebody who works here, and a leaver list for somebody who has left.' using errcode = 'MLJL3';
  end if;
  if exists (select 1 from public.worker_checklists l where l.worker_id = p_worker_id and l.kind = v_kind and l.status = 'open') then
    raise exception 'They have a list of this kind already.' using errcode = 'MLJL4';
  end if;
  v_date := coalesce(p_counts_from, case v_kind when 'joiner' then v_worker.start_date else v_worker.end_date end, v_today);
  -- It would close by itself tomorrow.
  if v_date not between v_today - 59 and v_today + 365 then
    raise exception 'Choose a date in the last 59 days or ahead for the list to count from.' using errcode = 'MLJL3';
  end if;
  v_list := private.start_checklist_now(p_worker_id, v_kind, p_template_id, v_date,
    v_date is distinct from case v_kind when 'joiner' then v_worker.start_date else v_worker.end_date end, null, v_uid);
  if v_list is null then
    raise exception 'Nothing on that list applies to them.' using errcode = 'MLJL3';
  end if;
  return v_list;
end;
$$;

create function private.stop_checklist(p_organisation_id uuid, p_checklist_id uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_list public.worker_checklists;
begin
  perform private.checklists_not_lira();
  v_uid := private.checklists_caller(p_organisation_id, array['owner', 'hr', 'admin']);
  if not coalesce(private.checklist_text_ok(btrim(p_reason), 300), false) then
    raise exception 'Say why, in up to 300 plain characters with no personal numbers.' using errcode = 'MLJL3';
  end if;
  select l.* into v_list from public.worker_checklists l
  where l.organisation_id = p_organisation_id and l.id = p_checklist_id for update;
  if v_list.id is null or v_list.status <> 'open' then
    raise exception 'That list wasn''t found, or it is closed.' using errcode = 'MLJL2';
  end if;
  perform private.checklist_not_own(v_list.worker_id);
  perform private.move_checklist(v_list, 'cancelled', 'hand', null, v_uid, btrim(p_reason));
end;
$$;

-- p_mark: done, not_done, skip, not_skipped. The view says what the caller may see and do, so a task they may
-- not know of isn't found, whatever its state.
create function private.mark_checklist_task(p_organisation_id uuid, p_task_id uuid, p_mark text, p_note text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.checklists_caller(p_organisation_id, private.manager_packs()::text[]);
  v_task public.worker_checklist_tasks;
  v_seen record;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_mark is null or p_mark not in ('done', 'not_done', 'skip', 'not_skipped') then
    raise exception 'Choose what happened.' using errcode = '22023';
  end if;
  if v_note is not null and not private.checklist_text_ok(v_note, 300) then
    raise exception 'Keep the note to 300 plain characters, with no personal numbers.' using errcode = 'MLJL3';
  end if;
  if p_mark = 'skip' and v_note is null then
    raise exception 'Say why it doesn''t apply.' using errcode = 'MLJL3';
  end if;
  select t.* into v_task from public.worker_checklist_tasks t where t.organisation_id = p_organisation_id and t.id = p_task_id;
  select x.* into v_seen from private.checklist_view(p_organisation_id, v_uid, array[v_task.checklist_id], null, false, false) x
  where x.task_id = v_task.id;
  if v_seen.task_id is null then
    raise exception 'That task wasn''t found.' using errcode = 'MLJL2';
  end if;
  perform private.checklist_not_own(v_task.worker_id);
  if p_mark in ('not_done', 'not_skipped') or v_task.check_kind is not null then
    perform private.checklists_not_lira();
  end if;
  if v_task.check_kind is not null and p_mark in ('done', 'not_done') then
    raise exception 'The app ticks this one itself, from the record.' using errcode = 'MLJL7';
  end if;
  if (case when p_mark in ('skip', 'not_skipped') then not v_seen.can_skip else not v_seen.can_tick end) then
    if not exists (select 1 from public.worker_checklists l where l.id = v_task.checklist_id and l.status = 'open') then
      raise exception 'That list is closed.' using errcode = 'MLJL2';
    end if;
    raise exception 'That task is somebody else''s.' using errcode = 'MLJL8';
  end if;
  insert into public.worker_checklist_events (organisation_id, checklist_id, task_id, worker_id, kind, by_user_id, note)
  values (p_organisation_id, v_task.checklist_id, v_task.id, v_task.worker_id,
    case p_mark when 'done' then 'ticked' when 'not_done' then 'tick_taken_back' when 'skip' then 'skipped' else 'skip_taken_back' end,
    v_uid, v_note);
  return v_task.checklist_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 8. The manager's reads
-- ---------------------------------------------------------------------------------------------

-- Whether this login sees every list, so its heading too when every task on it is HR's to follow. Otherwise the
-- missing list would itself say that one is hidden there.
create function private.sees_every_checklist(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.has_role(p_organisation_id, array['owner'])
    or (private.has_role(p_organisation_id, array['hr', 'admin', 'ops_manager'])
      and p_worker_id not in (select private.my_identity_worker_ids()))
$$;

-- These people's lists with the tasks the caller may see. Closed ones stay readable, newest first.
create function private.person_checklists(p_organisation_id uuid, p_worker_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.checklists_caller(p_organisation_id, private.manager_packs()::text[]);
  v_acts boolean := private.has_role(p_organisation_id, array['owner', 'hr', 'admin']);
  v_own boolean := p_worker_id in (select private.my_identity_worker_ids());
  v_status public.worker_status;
begin
  select w.status into v_status from public.workers w where w.organisation_id = p_organisation_id and w.id = p_worker_id;
  if v_status is null then
    raise exception 'That person wasn''t found.' using errcode = 'MLJL2';
  end if;
  return (
    with v as materialized (
      select * from private.checklist_view(p_organisation_id, v_uid, null, array[p_worker_id], false, false)
    )
    select jsonb_build_object(
      'own', v_own,
      -- What the caller may start for them, when nothing of that kind is open.
      'can_start', case when v_acts and not v_own then coalesce((
        select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) order by lower(t.name))
        from public.checklist_templates t
        where t.organisation_id = p_organisation_id and t.status = 'active'
          and t.kind = case when v_status = 'active' then 'joiner' else 'leaver' end
          and not exists (select 1 from public.worker_checklists l
            where l.worker_id = p_worker_id and l.kind = t.kind and l.status = 'open')), '[]'::jsonb) else '[]'::jsonb end,
      'lists', coalesce((
        select jsonb_agg(jsonb_build_object('id', l.id, 'kind', l.kind, 'name', l.name, 'status', l.status,
          'ended_why', l.ended_why, 'ended_at', l.ended_at, 'reason', l.reason, 'counts_from', l.counts_from,
          'closes_on', greatest(l.counts_from, private.local_day(l.organisation_id, l.started_at)) + 60,
          'ended_by', (select p.full_name from public.profiles p where p.user_id = l.ended_by),
          'can_stop', v_acts and not v_own and l.status = 'open',
          'tasks', (select coalesce(jsonb_agg(to_jsonb(v) - array['checklist_id', 'worker_id', 'place']
            -- Equipment is done with something of theirs still marked lost or written off: say so.
            || jsonb_build_object('gone', v.check_kind = 'equipment' and v.state = 'done' and exists (
              select 1 from public.equipment_movements x
              where x.organisation_id = p_organisation_id and x.worker_id = p_worker_id and x.kind in ('lost', 'retired')
                and not exists (select 1 from public.equipment_movements u where u.corrects_id = x.id)
                and not exists (
                  select 1 from public.equipment_movements y
                  where y.item_id = x.item_id and y.seq > x.seq and y.kind = 'found'
                    and not exists (select 1 from public.equipment_movements u where u.corrects_id = y.id)))) order by v.due_on, v.place), '[]'::jsonb)
            from v where v.checklist_id = l.id)) order by (l.status = 'open') desc, l.started_at desc, l.id)
        from public.worker_checklists l
        where l.organisation_id = p_organisation_id and l.worker_id = p_worker_id
          and (l.id in (select v.checklist_id from v) or private.sees_every_checklist(p_organisation_id, p_worker_id))), '[]'::jsonb))
  );
end;
$$;

create function private.local_day(p_organisation_id uuid, p_at timestamptz)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select (p_at at time zone coalesce((select o.timezone from public.organisations o where o.id = p_organisation_id), 'Africa/Lagos'))::date
$$;

-- People > Joining and leaving. p_list: late, mine, open, done (nothing left that the caller can see), ended.
create function private.checklists_page(
  p_organisation_id uuid, p_kind text, p_list text, p_q text, p_limit integer, p_offset integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
-- Without fresh statistics every pair would be compared.
set enable_nestloop = off
set jit = off
as $$
declare
  v_uid uuid := private.checklists_caller(p_organisation_id, private.manager_packs()::text[]);
  v_q text := lower(nullif(btrim(coalesce(p_q, '')), ''));
  v_owner boolean := private.has_role(p_organisation_id, array['owner']);
  v_every boolean := private.has_role(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
begin
  if p_list is null or p_list not in ('late', 'mine', 'open', 'done', 'ended')
    or p_kind is not null and p_kind not in ('joiner', 'leaver') then
    raise exception 'Choose a list.' using errcode = '22023';
  end if;
  return (
    with v as materialized (
      select * from private.checklist_view(p_organisation_id, v_uid,
        case when p_list = 'ended' then array(
          select l.id from public.worker_checklists l
          where l.organisation_id = p_organisation_id and l.status <> 'open' and (p_kind is null or l.kind = p_kind)
            and l.ended_at > now() - interval '2 years'
          order by l.ended_at desc limit 500) end,
        null, p_list <> 'ended', false)
    ), g as materialized (
      select v.checklist_id, v.worker_id,
        count(*) filter (where v.state in ('open', 'done')) as tasks,
        count(*) filter (where v.state = 'open') as left_open,
        count(*) filter (where v.late) as late,
        count(*) filter (where v.mine and v.state = 'open') as mine,
        min(v.due_on) filter (where v.state = 'open') as next_due
      from v group by v.checklist_id, v.worker_id
      union all
      -- A list whose every task HR follows apart: its heading, with nothing left that the caller can see.
      select l.id, l.worker_id, 0, 0, 0, 0, null from public.worker_checklists l
      where v_every and l.organisation_id = p_organisation_id and (l.status = 'open') = (p_list <> 'ended')
        and (l.status = 'open' or l.ended_at > now() - interval '2 years')
        and (v_owner or l.worker_id not in (select private.my_identity_worker_ids()))
        and l.id not in (select v.checklist_id from v)
    ), r as materialized (
      select g.*, l.kind, l.name as list_name, l.status, l.ended_why, l.ended_at, l.counts_from,
        btrim(w.first_name || ' ' || w.last_name) as person, w.staff_id, w.last_name, w.first_name
      from g join public.worker_checklists l on l.organisation_id = p_organisation_id and l.id = g.checklist_id
      join public.workers w on w.organisation_id = p_organisation_id and w.id = g.worker_id
      where (p_kind is null or l.kind = p_kind)
        and (v_q is null or position(v_q in lower(w.first_name || ' ' || w.last_name)) > 0 or position(v_q in lower(w.staff_id)) > 0)
    ), picked as (
      select r.* from r
      where case p_list when 'late' then r.late > 0 when 'mine' then r.mine > 0 when 'open' then r.left_open > 0
        when 'done' then r.left_open = 0 else true end
    ), page as (
      select p.*, row_number() over (order by case when p_list = 'ended' then p.ended_at end desc nulls last,
        p.next_due nulls last, lower(p.last_name), lower(p.first_name), p.checklist_id) as n
      from picked p order by n
      limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
    )
    select jsonb_build_object(
      'counts', (select jsonb_build_object('late', count(*) filter (where r.late > 0), 'mine', count(*) filter (where r.mine > 0),
        'open', count(*) filter (where r.left_open > 0), 'done', count(*) filter (where r.left_open = 0)) from r where p_list <> 'ended'),
      'total', (select count(*) from picked),
      'rows', coalesce((select jsonb_agg(jsonb_build_object('id', p.checklist_id, 'worker_id', p.worker_id, 'person', p.person,
        'staff_id', p.staff_id, 'kind', p.kind, 'name', p.list_name, 'status', p.status, 'ended_why', p.ended_why,
        'ended_at', p.ended_at, 'counts_from', p.counts_from, 'tasks', p.tasks, 'left', p.left_open, 'late', p.late,
        'mine', p.mine, 'next_due', p.next_due,
        'next', (select v.title from v where v.checklist_id = p.checklist_id and v.state = 'open' order by v.due_on, v.place limit 1)
        ) order by p.n) from page p), '[]'::jsonb))
  );
end;
$$;

-- For Home and the morning email: the caller's own tasks past their date, and for how many people.
create function private.checklist_counts_for(p_organisation_id uuid, p_user_id uuid)
returns table (tasks integer, people integer)
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer, count(distinct v.worker_id)::integer
  from private.checklist_view(p_organisation_id, p_user_id, null, null, true, true) v
  where v.mine and v.late
$$;

create function private.checklist_counts(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.checklists_caller(p_organisation_id, private.manager_packs()::text[]);
begin
  return (select to_jsonb(c) from private.checklist_counts_for(p_organisation_id, v_uid) c);
end;
$$;

-- The note on the final-pay form: how many leaver tasks are open for these people. Information only.
create function private.leaver_tasks_open(p_organisation_id uuid, p_worker_ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.checklists_caller(p_organisation_id, private.manager_packs()::text[]);
begin
  if coalesce(cardinality(p_worker_ids), 0) not between 1 and 500 then
    raise exception 'Ask about 1 to 500 people.' using errcode = '22023';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('worker_id', x.worker_id, 'open', x.n) order by x.worker_id)
    from (
      select v.worker_id, count(*) as n
      from private.checklist_view(p_organisation_id, v_uid, null, p_worker_ids, true, false) v
      join public.worker_checklists l on l.id = v.checklist_id and l.kind = 'leaver'
      -- Final pay is what this form is for.
      where v.state = 'open' and coalesce(v.check_kind, '') <> 'final_pay'
      group by v.worker_id) x), '[]'::jsonb);
end;
$$;

-- "What is left for people joining and leaving", for Lira: names, tasks and dates. No note, and one's own
-- list is never in it.
create function private.checklists_left(p_organisation_id uuid, p_kind text, p_name text, p_late boolean, p_limit integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
-- Without fresh statistics every pair would be compared.
set enable_nestloop = off
as $$
declare
  v_uid uuid := private.checklists_caller(p_organisation_id, private.manager_packs()::text[]);
  v_name text := lower(nullif(btrim(coalesce(p_name, '')), ''));
begin
  return (
    with v as materialized (
      select v.*, l.kind, l.counts_from, btrim(w.first_name || ' ' || w.last_name) as person, w.staff_id
      from private.checklist_view(p_organisation_id, v_uid, null, null, true, false) v
      join public.worker_checklists l on l.id = v.checklist_id
      join public.workers w on w.organisation_id = p_organisation_id and w.id = v.worker_id
      where v.state = 'open' and (p_kind is null or l.kind = p_kind) and (not coalesce(p_late, false) or v.late)
        and v.worker_id not in (select private.my_identity_worker_ids())
        and (v_name is null or position(v_name in lower(w.first_name || ' ' || w.last_name)) > 0 or lower(w.staff_id) = v_name)
    ), p as (
      select v.checklist_id, v.worker_id, v.person, v.staff_id, v.kind, v.counts_from, min(v.due_on) as due, count(*) as n
      from v group by 1, 2, 3, 4, 5, 6
    ), page as (
      select p.* from p order by p.due, lower(p.person), p.checklist_id limit least(greatest(coalesce(p_limit, 20), 1), 50)
    )
    select jsonb_build_object('people', (select count(*) from p), 'tasks', (select count(*) from v),
      'rows', coalesce((select jsonb_agg(jsonb_build_object('worker_id', q.worker_id, 'person', q.person, 'staff_id', q.staff_id,
        'kind', q.kind, 'counts_from', q.counts_from, 'left', (
          select jsonb_agg(jsonb_build_object('id', v.task_id, 'task', v.title, 'due_on', v.due_on, 'late', v.late,
            'who', v.who, 'who_name', v.who_name, 'by_hand', v.check_kind is null, 'can_tick', v.can_tick, 'can_skip', v.can_skip)
            order by v.due_on, v.place) from v where v.checklist_id = q.checklist_id))
        order by q.due, lower(q.person), q.checklist_id) from page q), '[]'::jsonb))
  );
end;
$$;

-- One task, for Lira's card: what it shows, and what Confirm compares. Null when it isn't there for them.
create function private.checklist_task(p_organisation_id uuid, p_task_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.checklists_caller(p_organisation_id, private.manager_packs()::text[]);
begin
  return (
    select jsonb_build_object('id', v.task_id, 'worker_id', v.worker_id, 'person', btrim(w.first_name || ' ' || w.last_name),
      'kind', l.kind, 'task', v.title, 'state', v.state, 'due_on', v.due_on, 'by_hand', v.check_kind is null,
      'can_tick', v.can_tick, 'can_skip', v.can_skip)
    from public.worker_checklist_tasks k
    cross join lateral private.checklist_view(p_organisation_id, v_uid, array[k.checklist_id], null, true, false) v
    join public.worker_checklists l on l.id = v.checklist_id
    join public.workers w on w.id = v.worker_id
    where k.organisation_id = p_organisation_id and k.id = p_task_id and v.task_id = k.id);
end;
$$;

-- Settings > Checklists: the lists, their tasks now, and the managers a task can go to.
create function private.checklist_settings(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.checklists_caller(p_organisation_id, array['owner', 'hr', 'admin']);
  return jsonb_build_object(
    'templates', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'kind', t.kind, 'name', t.name, 'applies_to', t.applies_to,
        'department_ids', t.department_ids, 'categories', t.categories, 'version', t.version, 'status', t.status,
        'open', (select count(*) from public.worker_checklists l where l.template_id = t.id and l.status = 'open'),
        'tasks', (select jsonb_agg(jsonb_build_object('title', k.title, 'check', k.check_kind, 'document_type_id', k.document_type_id,
            'document_type', d.name, 'document_type_archived', d.status = 'archived', 'who', k.responsible,
            'manager_user_id', k.manager_user_id,
            'manager', case when k.manager_user_id is not null then coalesce(
              (select p.full_name from public.profiles p where p.user_id = k.manager_user_id), 'A manager') end,
            -- They have left, or their role doesn't show People: HR gets the task.
            'manager_gone', k.manager_user_id is not null and not exists (
              select 1 from public.memberships m where m.organisation_id = p_organisation_id and m.user_id = k.manager_user_id
                and m.packs && private.manager_packs()
                and not private.member_area_hidden(p_organisation_id, m.user_id, 'people')),
            'days', k.offset_days) order by k.position)
          from public.checklist_template_tasks k left join public.document_types d on d.id = k.document_type_id
          where k.template_id = t.id and k.version = t.version)) order by t.status, t.kind, lower(t.name))
      from public.checklist_templates t where t.organisation_id = p_organisation_id), '[]'::jsonb),
    'managers', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', m.user_id,
        'name', coalesce((select p.full_name from public.profiles p where p.user_id = m.user_id), 'A manager'),
        'checks', array(select c from unnest(array['contract', 'bank', 'pay_rate', 'first_clock_in', 'worker_app', 'equipment', 'final_pay', 'document']) c
          where private.checklist_knows(m.packs::text[], private.member_area_hidden(p_organisation_id, m.user_id, 'payroll'),
            private.member_area_hidden(p_organisation_id, m.user_id, 'attendance'), false, c, true, false)))
        order by lower((select p.full_name from public.profiles p where p.user_id = m.user_id)), m.user_id)
      from public.memberships m where m.organisation_id = p_organisation_id and m.packs && private.manager_packs()
        and not private.member_area_hidden(p_organisation_id, m.user_id, 'people')), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 9. The person's side
-- ---------------------------------------------------------------------------------------------

-- The tasks meant for them on their open joiner list, and only those. state 'sent': they have done their part
-- and somebody else checks it. No names but "HR" for who ticked: my_checklist says who, as the record does.
create function private.my_checklist(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
begin
  perform private.assert_section_on(p_organisation_id, 'checklists');
  v_worker := private.my_worker_in(p_organisation_id);
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'check', x.check_kind, 'document_type_id', x.document_type_id,
      'due_on', x.due_on, 'state', case
        when x.mark = 'ticked' or x.fact then 'done'
        when x.check_kind = 'bank' and exists (select 1 from public.bank_detail_changes b
          where b.organisation_id = p_organisation_id and b.worker_id = v_worker
            and (b.status = 'pending' or b.status = 'approved' and b.applied_at is null)) then 'sent'
        when x.check_kind = 'document' and exists (select 1 from public.worker_documents d
          where d.organisation_id = p_organisation_id and d.worker_id = v_worker and d.document_type_id = x.document_type_id
            and d.status = 'waiting') then 'sent'
        else 'open' end,
      'letter_id', case when x.check_kind = 'contract' then (
        select l.id from public.letters l where l.organisation_id = p_organisation_id and l.worker_id = v_worker
          and l.is_contract and l.status = 'sent' order by l.sent_at desc limit 1) end,
      'by_me', coalesce(x.by_user_id = private.session_uid(), false),
      'by', case when x.mark = 'ticked' then (select p.full_name from public.profiles p where p.user_id = x.by_user_id) end)
      order by x.due_on, x.position)
    from (
      select k.*, greatest(l.counts_from + k.offset_days, k.not_before) as due_on, e.kind as mark, e.by_user_id,
        f.done as fact
      from public.worker_checklists l
      join public.worker_checklist_tasks k on k.checklist_id = l.id and k.responsible = 'person'
      left join private.checklist_facts(p_organisation_id, null, array[v_worker], true, null) f on f.task_id = k.id
      left join public.document_types d on d.id = k.document_type_id
      left join lateral (
        select y.kind, y.by_user_id from public.worker_checklist_events y where y.task_id = k.id order by y.seq desc limit 1) e on true
      where l.organisation_id = p_organisation_id and l.worker_id = v_worker and l.kind = 'joiner' and l.status = 'open'
        and coalesce(e.kind, '') <> 'skipped' and not coalesce(d.hr_only, false)
    ) x
    -- Its part of the app is off: nothing they could do.
    where x.check_kind is null or x.fact is not null
  ), '[]'::jsonb);
end;
$$;

create function private.mark_my_checklist_task(p_organisation_id uuid, p_task_id uuid, p_done boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_task public.worker_checklist_tasks;
  v_last record;
begin
  perform private.checklists_not_lira();
  perform private.assert_section_on(p_organisation_id, 'checklists');
  v_worker := private.my_worker_in(p_organisation_id);
  select k.* into v_task from public.worker_checklist_tasks k join public.worker_checklists l on l.id = k.checklist_id
  where k.organisation_id = p_organisation_id and k.id = p_task_id and k.worker_id = v_worker and k.responsible = 'person'
    and l.status = 'open' for update of l;
  if v_task.id is null then
    raise exception 'That task wasn''t found.' using errcode = 'MLJL2';
  end if;
  if v_task.check_kind is not null then
    raise exception 'The app ticks this one itself, once it is done.' using errcode = 'MLJL7';
  end if;
  if not coalesce(p_done, false) then
    -- Their own tick only: what HR ticked, HR takes back.
    select e.kind, e.by_user_id into v_last from public.worker_checklist_events e where e.task_id = v_task.id order by e.seq desc limit 1;
    if v_last.by_user_id is distinct from private.session_uid() then
      raise exception 'Somebody else ticked that. Ask HR to change it.' using errcode = 'MLJL8';
    end if;
  end if;
  insert into public.worker_checklist_events (organisation_id, checklist_id, task_id, worker_id, kind, by_person, by_user_id)
  values (p_organisation_id, v_task.checklist_id, v_task.id, v_worker, case when p_done then 'ticked' else 'tick_taken_back' end,
    true, private.session_uid());
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 10. The daily job (the secret key only)
-- ---------------------------------------------------------------------------------------------

create function private.checklists_server_only()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server runs the daily checklists.' using errcode = '42501';
  end if;
end;
$$;

-- Open lists that no longer agree with their person's record: what happened while Checklists was off.
create function private.checklists_adrift(p_organisation_id uuid, p_limit integer)
returns setof uuid
language sql
stable
security definer
set search_path = ''
-- Without fresh statistics every pair would be compared.
set enable_nestloop = off
as $$
  select distinct x.worker_id from public.worker_checklists x
  join public.workers w on w.organisation_id = x.organisation_id and w.id = x.worker_id
  where x.organisation_id = p_organisation_id and x.status = 'open' and (
    (x.kind = 'joiner') <> (w.status = 'active')
    or not x.chosen_date and x.counts_from is distinct from case x.kind when 'joiner' then w.start_date else coalesce(w.end_date, x.counts_from) end)
    and not exists (select 1 from private.checklist_faults f
      where f.organisation_id = p_organisation_id and f.worker_id = x.worker_id and f.repaired_at is null)
  limit p_limit
$$;

-- Lists past their 60 days.
create function private.checklists_over(p_organisation_id uuid, p_limit integer)
returns setof uuid
language sql
stable
security definer
set search_path = ''
-- Without fresh statistics every pair would be compared.
set enable_nestloop = off
as $$
  select x.id from public.worker_checklists x
  where x.organisation_id = p_organisation_id and x.status = 'open'
    and x.counts_from + 60 < private.org_today(p_organisation_id)
    and private.local_day(p_organisation_id, x.started_at) + 60 < private.org_today(p_organisation_id)
    and not exists (select 1 from private.checklist_faults f
      where f.organisation_id = p_organisation_id and f.worker_id = x.worker_id and f.repaired_at is null)
  order by x.id limit p_limit
$$;

-- Managers named on a list who haven't been told of it. After 14 days there is no news left in it.
create function private.checklists_untold(p_organisation_id uuid)
returns table (checklist_id uuid, user_id uuid, started_at timestamptz)
language sql
stable
security definer
set search_path = ''
set enable_nestloop = off
as $$
  select distinct x.id, k.manager_user_id, x.started_at
  from public.worker_checklists x
  join public.worker_checklist_tasks k on k.organisation_id = x.organisation_id and k.checklist_id = x.id and k.responsible = 'manager'
  where x.organisation_id = p_organisation_id and x.status = 'open' and x.started_at > now() - interval '14 days'
    and (x.id, k.manager_user_id) not in (select t.checklist_id, t.user_id from private.checklist_told t where t.organisation_id = p_organisation_id)
$$;

-- The companies the morning job has something to do for, after p_after.
create function private.checklists_companies(p_after uuid, p_limit integer)
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.checklists_server_only();
  return query
  select o.id from public.organisations o
  where o.checklists_enabled and o.people_enabled and private.company_hold(o.id) is null and (p_after is null or o.id > p_after)
    and (exists (select 1 from private.checklist_faults f where f.organisation_id = o.id and f.repaired_at is null)
      or exists (select 1 from private.checklists_untold(o.id))
      or exists (select 1 from private.checklists_adrift(o.id, 1)) or exists (select 1 from private.checklists_over(o.id, 1)))
  order by o.id limit least(greatest(coalesce(p_limit, 500), 1), 1000);
end;
$$;

-- One company's morning: tries again what the trigger couldn't do, puts right lists that moved on while
-- Checklists was off, and closes lists 60 days after their date.
-- Each call does at most 100 people's lists, so it holds what it touched for a second or two, and passes over
-- anybody somebody else is changing just now. `more`: call again.
create function private.checklists_daily(p_organisation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_most constant integer := 100;
  v_fault record;
  v_id uuid;
  l public.worker_checklists;
  v_repaired integer := 0;
  v_started integer := 0;
  v_caught_up integer := 0;
  v_closed integer := 0;
  v_failed integer := 0;
begin
  perform private.checklists_server_only();
  if private.section_off(p_organisation_id, 'checklists') or private.company_hold(p_organisation_id) is not null then
    return jsonb_build_object('repaired', 0, 'started', 0, 'caught_up', 0, 'closed', 0, 'failed', 0, 'more', false);
  end if;
  perform set_config('lock_timeout', '2s', true);

  for v_fault in
    select f.id, f.worker_id, f.code from private.checklist_faults f
    where f.organisation_id = p_organisation_id and f.repaired_at is null
      and (f.tried_at is null or f.tried_at < now() - interval '6 hours')
    order by f.id limit c_most for update skip locked
  loop
    begin
      perform 1 from public.workers w where w.id = v_fault.worker_id for no key update skip locked;
      if found then
        perform private.follow_checklists(v_fault.worker_id, true, null);
        update private.checklist_faults f set repaired_at = now(), tried_at = now(), tries = f.tries + 1 where f.id = v_fault.id;
        if v_fault.code = 'later' then v_started := v_started + 1; else v_repaired := v_repaired + 1; end if;
      else
        update private.checklist_faults f set tried_at = now() where f.id = v_fault.id;
      end if;
    exception when others then
      update private.checklist_faults f set tries = f.tries + 1, tried_at = now(), code = sqlstate where f.id = v_fault.id;
      v_failed := v_failed + 1;
    end;
  end loop;

  -- One person's trouble never stops the next one's: it becomes a fault, and is tried again tomorrow.
  for v_id in select a from private.checklists_adrift(p_organisation_id, c_most - v_repaired - v_started - v_failed) a loop
    begin
      perform 1 from public.workers w where w.id = v_id for no key update skip locked;
      continue when not found;
      perform private.follow_checklists(v_id, false, null);
      v_caught_up := v_caught_up + 1;
    exception when others then
      insert into private.checklist_faults (organisation_id, worker_id, code, tried_at) values (p_organisation_id, v_id, sqlstate, now());
      v_failed := v_failed + 1;
    end;
  end loop;

  for l in
    select x.* from public.worker_checklists x
    where x.id in (select o from private.checklists_over(p_organisation_id, c_most - v_repaired - v_started - v_failed - v_caught_up) o)
    order by x.id for update skip locked
  loop
    begin
      perform private.move_checklist(l, 'closed', 'time', null, null, null);
      v_closed := v_closed + 1;
    exception when others then
      insert into private.checklist_faults (organisation_id, worker_id, code, tried_at) values (p_organisation_id, l.worker_id, sqlstate, now());
      v_failed := v_failed + 1;
    end;
  end loop;

  return jsonb_build_object('repaired', v_repaired, 'started', v_started, 'caught_up', v_caught_up,
    'closed', v_closed, 'failed', v_failed,
    'more', v_repaired + v_started + v_caught_up + v_closed + v_failed >= c_most);
end;
$$;

-- Who to write to about new lists, and which: each named manager's own view, so nobody is told of a task they
-- couldn't open. Somebody with nothing to do on a list (done already, or not theirs any more) is marked here,
-- as there is nothing to say.
create function private.checklists_to_tell(p_organisation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_manager record;
  v_mine record;
  v_out jsonb := '[]'::jsonb;
begin
  perform private.checklists_server_only();
  if private.section_off(p_organisation_id, 'checklists') or private.company_hold(p_organisation_id) is not null then
    return v_out;
  end if;
  for v_manager in
    select u.user_id, array_agg(u.checklist_id) as lists from private.checklists_untold(p_organisation_id) u group by u.user_id order by u.user_id
  loop
    select count(*) as tasks, count(distinct v.worker_id) as people, coalesce(array_agg(distinct v.checklist_id), '{}') as lists into v_mine
    from private.checklist_view(p_organisation_id, v_manager.user_id, v_manager.lists, null, true, false) v
    where v.mine and v.who = 'manager' and v.state = 'open';
    if v_mine.tasks > 0 then
      v_out := v_out || jsonb_build_object('user_id', v_manager.user_id, 'tasks', v_mine.tasks, 'people', v_mine.people, 'lists', v_mine.lists);
    end if;
    insert into private.checklist_told (organisation_id, checklist_id, user_id)
    select p_organisation_id, l, v_manager.user_id from unnest(v_manager.lists) l where not l = any (v_mine.lists)
    on conflict do nothing;
  end loop;
  return v_out;
end;
$$;

-- The email went.
create function private.checklists_told(p_organisation_id uuid, p_user_id uuid, p_checklist_ids uuid[])
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.checklists_server_only();
  insert into private.checklist_told (organisation_id, checklist_id, user_id)
  select p_organisation_id, x.id, p_user_id from public.worker_checklists x
  where x.organisation_id = p_organisation_id and x.id = any (p_checklist_ids)
  on conflict do nothing;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 11. Public wrappers and grants
-- ---------------------------------------------------------------------------------------------

create function public.save_checklist_template(
  p_organisation_id uuid, p_kind text, p_name text, p_applies_to text, p_tasks jsonb, p_template_id uuid default null,
  p_version integer default null, p_department_ids uuid[] default '{}', p_categories public.worker_category[] default '{}'
)
returns uuid language sql set search_path = ''
as $$ select private.save_checklist_template(p_organisation_id, p_template_id, p_version, p_kind, p_name, p_applies_to, p_department_ids, p_categories, p_tasks) $$;
create function public.archive_checklist_template(p_organisation_id uuid, p_template_id uuid, p_archive boolean)
returns void language sql set search_path = ''
as $$ select private.archive_checklist_template(p_organisation_id, p_template_id, p_archive) $$;
create function public.start_checklist(p_organisation_id uuid, p_worker_id uuid, p_template_id uuid, p_counts_from date default null)
returns uuid language sql set search_path = ''
as $$ select private.start_checklist(p_organisation_id, p_worker_id, p_template_id, p_counts_from) $$;
create function public.stop_checklist(p_organisation_id uuid, p_checklist_id uuid, p_reason text)
returns void language sql set search_path = ''
as $$ select private.stop_checklist(p_organisation_id, p_checklist_id, p_reason) $$;
create function public.mark_checklist_task(p_organisation_id uuid, p_task_id uuid, p_mark text, p_note text default null)
returns uuid language sql set search_path = ''
as $$ select private.mark_checklist_task(p_organisation_id, p_task_id, p_mark, p_note) $$;
create function public.person_checklists(p_organisation_id uuid, p_worker_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.person_checklists(p_organisation_id, p_worker_id) $$;
create function public.checklists_page(
  p_organisation_id uuid, p_list text, p_kind text default null, p_q text default null, p_limit integer default 50, p_offset integer default 0
)
returns jsonb language sql stable set search_path = ''
as $$ select private.checklists_page(p_organisation_id, p_kind, p_list, p_q, p_limit, p_offset) $$;
create function public.checklist_counts(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.checklist_counts(p_organisation_id) $$;
create function public.leaver_tasks_open(p_organisation_id uuid, p_worker_ids uuid[])
returns jsonb language sql stable set search_path = ''
as $$ select private.leaver_tasks_open(p_organisation_id, p_worker_ids) $$;
create function public.checklists_left(
  p_organisation_id uuid, p_kind text default null, p_name text default null, p_late boolean default false, p_limit integer default 20
)
returns jsonb language sql stable set search_path = ''
as $$ select private.checklists_left(p_organisation_id, p_kind, p_name, p_late, p_limit) $$;
create function public.checklist_task(p_organisation_id uuid, p_task_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.checklist_task(p_organisation_id, p_task_id) $$;
create function public.checklist_settings(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.checklist_settings(p_organisation_id) $$;
create function public.my_checklist(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.my_checklist(p_organisation_id) $$;
create function public.mark_my_checklist_task(p_organisation_id uuid, p_task_id uuid, p_done boolean)
returns void language sql set search_path = ''
as $$ select private.mark_my_checklist_task(p_organisation_id, p_task_id, p_done) $$;
create function public.checklists_companies(p_after uuid default null, p_limit integer default 500)
returns setof uuid language sql stable set search_path = '' as $$ select private.checklists_companies(p_after, p_limit) $$;
create function public.checklists_daily(p_organisation_id uuid)
returns jsonb language sql set search_path = '' as $$ select private.checklists_daily(p_organisation_id) $$;
create function public.checklists_to_tell(p_organisation_id uuid)
returns jsonb language sql set search_path = '' as $$ select private.checklists_to_tell(p_organisation_id) $$;
create function public.checklists_told(p_organisation_id uuid, p_user_id uuid, p_checklist_ids uuid[])
returns void language sql set search_path = '' as $$ select private.checklists_told(p_organisation_id, p_user_id, p_checklist_ids) $$;

do $grants$
declare
  v_fn regprocedure;
  v_open constant text[] := array['save_checklist_template', 'archive_checklist_template', 'start_checklist', 'stop_checklist',
    'mark_checklist_task', 'person_checklists', 'checklists_page', 'checklist_counts', 'leaver_tasks_open', 'checklists_left',
    'checklist_settings', 'checklist_task', 'my_checklist', 'mark_my_checklist_task'];
  -- By name: other parts of the app have checklists of their own (first steps, project tasks).
  v_all constant text[] := array[
    'archive_checklist_template', 'checklist_check_title', 'checklist_checks', 'checklist_counts',
    'checklist_counts_for', 'checklist_facts', 'checklist_history', 'checklist_knows',
    'checklist_not_own', 'checklist_settings', 'checklist_task', 'checklist_task_fits', 'checklist_template_for',
    'checklist_templates_audit', 'checklist_templates_guard', 'checklist_text_ok', 'checklist_view',
    'checklists_adrift', 'checklists_caller', 'checklists_companies', 'checklists_daily', 'checklists_left',
    'checklists_not_lira', 'checklists_over', 'checklists_page', 'checklists_server_only', 'checklists_to_tell', 'checklists_told', 'checklists_untold', 'follow_checklists',
    'hidden_final_pay_task_ids', 'leaver_tasks_open', 'local_day', 'mark_checklist_task', 'mark_my_checklist_task',
    'move_checklist', 'my_checklist', 'person_checklists', 'save_checklist_template', 'seed_checklist_templates',
    'sees_every_checklist', 'start_checklist', 'start_checklist_now', 'stop_checklist',
    'worker_checklist_events_audit', 'worker_checklist_events_check', 'worker_checklist_tasks_guard', 'worker_checklists_guard', 'workers_checklists'];
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_all)
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_open)
  loop
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
  grant execute on function private.checklists_daily(uuid), public.checklists_daily(uuid),
    private.checklists_companies(uuid, integer), public.checklists_companies(uuid, integer),
    private.checklists_to_tell(uuid), public.checklists_to_tell(uuid),
    private.checklists_told(uuid, uuid, uuid[]), public.checklists_told(uuid, uuid, uuid[]) to service_role;
  -- The policies' own.
  grant execute on function private.hidden_final_pay_task_ids() to authenticated;
end;
$grants$;

-- ---------------------------------------------------------------------------------------------
-- 12. The switch, the morning email, the exports and System health
-- ---------------------------------------------------------------------------------------------

do $patch$
begin
  perform private.patch_once('private.set_staff_part(uuid, text, boolean)'::regprocedure,
    $l$  perform private.log_audit_impl($l$,
    $l$  if p_part = 'checklists' and p_enabled then -- 2.3
    perform private.seed_checklist_templates(p_organisation_id, private.session_uid());
  end if;
  perform private.log_audit_impl($l$);

  perform private.patch_once(
    'private.daily_digest_facts(uuid, uuid, text[], boolean, date, date, date, date, uuid[])'::regprocedure,
    $l$  if 'worker_invites' = any (v_keys) then$l$,
    $l$  -- 2.3. Counts of this manager's own late tasks, only of tasks they may see.
  if 'checklists' = any (v_keys) and not private.section_off(p_organisation_id, 'checklists') then
    select v_out || jsonb_build_object('checklist_tasks', c.tasks, 'checklist_people', c.people) into v_out
    from private.checklist_counts_for(p_organisation_id, p_user_id) c;
  end if;

  if 'worker_invites' = any (v_keys) then$l$);

  -- While Checklists is off the copies are read past the tables' policies: a super admin's still leaves out
  -- their own lists.
  perform private.patch_once(
    'private.data_export_rows(uuid, text, text, text, uuid, integer, integer)'::regprocedure,
    $l$      when p_table in ('worker_documents', 'worker_document_files')
        and not private.has_role$l$,
    $l$      when p_table in ('worker_checklists', 'worker_checklist_tasks', 'worker_checklist_events') -- 2.3
        and not private.has_role(v_export.organisation_id, array['owner'])
        then 'and t.worker_id not in (select private.my_identity_worker_ids())'
          || case p_table when 'worker_checklists' then ''
            else format(' and (t.%1$I is null or t.%1$I not in (select private.hidden_final_pay_task_ids()))',
              case p_table when 'worker_checklist_tasks' then 'id' else 'task_id' end) end
      when p_table in ('worker_documents', 'worker_document_files')
        and not private.has_role$l$);

  perform private.patch_once(
    'private.data_export_worker_audit(uuid, timestamptz, uuid, integer)'::regprocedure,
    $l$    -- 2.1: what happened to a paper that was never theirs.$l$,
    $l$    -- 2.3: nor a line about final pay, in a copy made by a role that hides Payroll.
    and not (a.entity = 'worker_checklist_events' and a.after ->> 'about' = 'pay'
      and private.member_area_hidden(v_export.organisation_id, private.session_uid(), 'payroll'))
    -- 2.1: what happened to a paper that was never theirs.$l$);

  perform private.patch_once('private.platform_job_names()'::regprocedure, $l$'brief-alerts'$l$, $l$'brief-alerts', 'checklists'$l$); -- 2.3

  perform private.patch_once('private.platform_admin_system_health()'::regprocedure,
    $l$    'maintenance', (select$l$,
    $l$    'checklists', jsonb_build_object( -- 2.3
      'repaired_7', (select count(*) from private.checklist_faults f where f.code <> 'later' and f.repaired_at > now() - interval '7 days'),
      -- People whose list is still to be put right, or was left for a morning that has passed.
      'waiting', (select count(distinct f.worker_id) from private.checklist_faults f
        where f.repaired_at is null and (f.code <> 'later' or f.at < now() - interval '1 day')),
      -- Lists whose named manager hasn't had the email a day later.
      'untold', (select count(distinct u.checklist_id) from public.organisations o cross join lateral private.checklists_untold(o.id) u
        where o.checklists_enabled and o.people_enabled and u.started_at < now() - interval '1 day')),
    'maintenance', (select$l$);
end;
$patch$;

drop function private.patch_once(regprocedure, text, text);
