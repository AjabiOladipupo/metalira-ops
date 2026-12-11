-- Slice 8.1: phases and tasks (docs/PHASE_8.md "What 8.1 built"; owner decisions of 10 Dec 2026,
-- decision 2: workers see their own project tasks in the worker app from the start, view and mark
-- done). No amounts anywhere.
--
-- 1. public.project_phases: a project's phases, in order (position), with optional dates and a
--    status (not started, in progress, done). Removed only while no task is in them.
-- 2. public.project_tasks: a task of a project, in a phase or none; one assignee at most (a
--    manager of the company who is on the project, or a worker of the company), a start date and
--    a deadline, a priority and a status (to do, in progress, blocked, done, cancelled). Never
--    deleted: a task no longer needed is cancelled.
-- 3. public.project_task_dependencies: "this task waits for that one", both of the same project;
--    never a cycle (checked on every insert, for every writer, under a per-project lock). A task
--    isn't done while a task it waits for is still open (MLPT5).
-- 4. public.project_task_checklist_items: a task's checklist; ticked by its runner or assignee.
-- 5. public.project_task_reminders: insert-only, one row per task per day at most (unique), made
--    by the daily job when it reminds an assignee of an overdue task.
--
-- Who (owner decision 1): project runners (private.assert_project_runner: owner, super admin,
-- admin, operations manager and the Projects pack, with the Projects area shown) write phases,
-- tasks, dependencies and checklists. A task's assignee (the manager it names, or the worker it
-- names, through the worker app) moves their own task's status and ticks its checklist; a worker
-- only marks it done or not done. Readers of the tables are the project readers (Finance added).
-- Workers never read the tables: their own tasks come through my_project_tasks (names only: the
-- task, its checklist, its phase and project names; never a project description or other people).
--
-- Refusals (SQLSTATE), mapped in src/server/projects/tasks.ts:
--   MLPT1 the phase   MLPT2 the task's details   MLPT3 the assignee   MLPT4 the dependency
--   MLPT5 waiting on an open task   MLPT6 not your task, or a status you can't set
--   MLPT7 the project is cancelled   MLPT8 the checklist   MLPT9 too many
--   MLPTA a record kept as written (dependencies, reminders)
--   MLPTB a done task can't start waiting for an open one   MLPTC the task changed since the
--   form was opened
--   42501 the wrong role; MLAR1 Projects hidden; 22023 invalid text; P0002 not found

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

create table public.project_phases (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  name text not null
    constraint project_phases_name_text check (
      name = btrim(name) and char_length(name) between 2 and 120
      and name !~ '[\x01-\x1f\x7f-\x9f<>]' and name !~* '(://|www\.)'
    ),
  position integer not null constraint project_phases_position_range check (position between 1 and 1000),
  start_date date,
  end_date date,
  status text not null default 'not_started'
    constraint project_phases_status_value check (status in ('not_started', 'in_progress', 'done')),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint project_phases_organisation_id_id_key unique (organisation_id, id),
  constraint project_phases_project_id_id_key unique (project_id, id),
  constraint project_phases_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id),
  constraint project_phases_position_key unique (project_id, position) deferrable initially deferred,
  constraint project_phases_dates check (
    (start_date is null or start_date between date '2000-01-01' and date '2100-12-31')
    and (end_date is null or end_date between date '2000-01-01' and date '2100-12-31')
    and (start_date is null or end_date is null or end_date >= start_date)
  )
);

create index project_phases_org_project_idx on public.project_phases (organisation_id, project_id);

comment on table public.project_phases is
  'A project''s phases in order (slice 8.1), with optional dates and a status. Written only through save_project_phase, move_project_phase and remove_project_phase (a phase is removed only while no task is in it).';

create table public.project_tasks (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  phase_id uuid,
  title text not null
    constraint project_tasks_title_text check (
      title = btrim(title) and char_length(title) between 2 and 160
      and title !~ '[\x01-\x1f\x7f-\x9f<>]' and title !~* '(://|www\.)'
    ),
  notes text
    constraint project_tasks_notes_text check (
      notes is null or (
        notes = btrim(notes) and char_length(notes) between 1 and 1000
        and notes !~ '[\x01-\x1f\x7f-\x9f<>]' and notes !~* '(://|www\.)'
      )
    ),
  -- A manager of the company on the project (checked when set, MLPT3). No foreign key, as the
  -- project manager (8.0): a removed member's id matches no one.
  assignee_membership_id uuid,
  -- A worker of the company (checked when set, MLPT3).
  assignee_worker_id uuid,
  start_date date,
  due_date date,
  priority text not null default 'normal'
    constraint project_tasks_priority_value check (priority in ('low', 'normal', 'high', 'urgent')),
  status text not null default 'todo'
    constraint project_tasks_status_value check (
      status in ('todo', 'in_progress', 'blocked', 'done', 'cancelled')
    ),
  done_at timestamptz,
  done_by uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint project_tasks_organisation_id_id_key unique (organisation_id, id),
  constraint project_tasks_project_id_id_key unique (project_id, id),
  constraint project_tasks_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id),
  -- A task's phase is one of its own project's.
  constraint project_tasks_phase_fkey foreign key (project_id, phase_id)
    references public.project_phases (project_id, id),
  constraint project_tasks_worker_fkey foreign key (organisation_id, assignee_worker_id)
    references public.workers (organisation_id, id),
  constraint project_tasks_one_assignee check (
    assignee_membership_id is null or assignee_worker_id is null
  ),
  constraint project_tasks_dates check (
    (start_date is null or start_date between date '2000-01-01' and date '2100-12-31')
    and (due_date is null or due_date between date '2000-01-01' and date '2100-12-31')
    and (start_date is null or due_date is null or due_date >= start_date)
  ),
  constraint project_tasks_done_shape check ((status = 'done') = (done_at is not null))
);

create index project_tasks_org_project_idx on public.project_tasks (organisation_id, project_id);
create index project_tasks_member_idx on public.project_tasks (assignee_membership_id)
  where assignee_membership_id is not null;
create index project_tasks_worker_idx on public.project_tasks (assignee_worker_id)
  where assignee_worker_id is not null;
create index project_tasks_open_due_idx on public.project_tasks (due_date)
  where status in ('todo', 'in_progress', 'blocked') and due_date is not null;

comment on table public.project_tasks is
  'Tasks of a project (slice 8.1): a phase or none, one assignee at most (a manager on the project or a worker), dates, priority and status. Never deleted (cancelled instead). Written through save_project_task and set_project_task_status; workers read their own through my_project_tasks.';

create table public.project_task_dependencies (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  -- The task that waits ...
  task_id uuid not null,
  -- ... for this one (same project, by the foreign keys).
  depends_on_task_id uuid not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  constraint project_task_dependencies_organisation_id_id_key unique (organisation_id, id),
  constraint project_task_dependencies_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id),
  constraint project_task_dependencies_task_fkey foreign key (project_id, task_id)
    references public.project_tasks (project_id, id),
  constraint project_task_dependencies_on_fkey foreign key (project_id, depends_on_task_id)
    references public.project_tasks (project_id, id),
  constraint project_task_dependencies_not_self check (task_id <> depends_on_task_id),
  constraint project_task_dependencies_pair_key unique (task_id, depends_on_task_id)
);

create index project_task_dependencies_on_idx on public.project_task_dependencies (depends_on_task_id);
create index project_task_dependencies_org_project_idx
  on public.project_task_dependencies (organisation_id, project_id);

comment on table public.project_task_dependencies is
  'Which task waits for which (slice 8.1), within one project. Never a cycle (project_task_dependencies_no_cycle). Added or removed through set_project_task_dependency, never edited.';

create table public.project_task_checklist_items (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  task_id uuid not null,
  label text not null
    constraint project_task_checklist_items_label_text check (
      label = btrim(label) and char_length(label) between 1 and 160
      and label !~ '[\x01-\x1f\x7f-\x9f<>]' and label !~* '(://|www\.)'
    ),
  position integer not null
    constraint project_task_checklist_items_position_range check (position between 1 and 1000),
  done_at timestamptz,
  done_by uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  constraint project_task_checklist_items_organisation_id_id_key unique (organisation_id, id),
  constraint project_task_checklist_items_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id),
  constraint project_task_checklist_items_task_fkey foreign key (project_id, task_id)
    references public.project_tasks (project_id, id),
  constraint project_task_checklist_items_done_shape check ((done_at is null) = (done_by is null))
);

create index project_task_checklist_items_task_idx on public.project_task_checklist_items (task_id, position);
create index project_task_checklist_items_org_idx on public.project_task_checklist_items (organisation_id);

comment on table public.project_task_checklist_items is
  'A task''s checklist (slice 8.1). Added, renamed and removed by project runners; ticked by a runner or the task''s assignee.';

create table public.project_task_reminders (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  task_id uuid not null,
  reminded_on date not null,
  assignee_membership_id uuid,
  assignee_worker_id uuid,
  created_at timestamptz not null default now(),
  constraint project_task_reminders_organisation_id_id_key unique (organisation_id, id),
  constraint project_task_reminders_task_fkey foreign key (organisation_id, task_id)
    references public.project_tasks (organisation_id, id),
  constraint project_task_reminders_once_a_day unique (task_id, reminded_on),
  constraint project_task_reminders_one_assignee check (
    (assignee_membership_id is null) <> (assignee_worker_id is null)
  )
);

create index project_task_reminders_org_idx on public.project_task_reminders (organisation_id, reminded_on);

comment on table public.project_task_reminders is
  'Overdue-task reminders (slice 8.1): one row per task per day at most, made only by claim_project_task_reminders for the daily job. Insert-only.';

-- ---------------------------------------------------------------------------------------------
-- 2. Guards and row triggers
-- ---------------------------------------------------------------------------------------------

-- A task's done stamp, its updated time, and the waiting rule (MLPT5) for every writer.
create function private.project_tasks_before_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (new.organisation_id is distinct from old.organisation_id
    or new.project_id is distinct from old.project_id
    or new.created_at is distinct from old.created_at
    or new.created_by is distinct from old.created_by) then
    raise exception 'A task stays on its project.' using errcode = 'MLPT2';
  end if;
  new.updated_at := now();
  if new.status = 'done' and (tg_op = 'INSERT' or old.status <> 'done') then
    if tg_op = 'UPDATE' and exists (
      select 1
      from public.project_task_dependencies d
      join public.project_tasks t on t.id = d.depends_on_task_id
      where d.task_id = new.id and t.status not in ('done', 'cancelled')
    ) then
      raise exception 'This task waits for another one that isn''t done yet.' using errcode = 'MLPT5';
    end if;
    new.done_at := now();
    new.done_by := private.session_uid();
    if new.done_by is null then
      new.done_by := auth.uid();
    end if;
  elsif new.status <> 'done' then
    new.done_at := null;
    new.done_by := null;
  else
    new.done_at := old.done_at;
    new.done_by := old.done_by;
  end if;
  return new;
end;
$$;

revoke all on function private.project_tasks_before_write() from public, anon, authenticated;

create trigger project_tasks_before_write before insert or update on public.project_tasks
  for each row execute function private.project_tasks_before_write();
alter table public.project_tasks enable always trigger project_tasks_before_write;

create function private.project_rows_no_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'A task is never deleted. Cancel it instead.' using errcode = 'MLPT2';
end;
$$;

revoke all on function private.project_rows_no_delete() from public, anon, authenticated;

create trigger project_tasks_no_delete before delete on public.project_tasks
  for each row execute function private.project_rows_no_delete();
create trigger project_tasks_no_truncate before truncate on public.project_tasks
  for each statement execute function private.project_rows_no_delete();
alter table public.project_tasks enable always trigger project_tasks_no_delete;
alter table public.project_tasks enable always trigger project_tasks_no_truncate;

create function private.project_phases_before_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (new.organisation_id is distinct from old.organisation_id
    or new.project_id is distinct from old.project_id
    or new.created_at is distinct from old.created_at) then
    raise exception 'A phase stays on its project.' using errcode = 'MLPT1';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function private.project_phases_before_write() from public, anon, authenticated;

create trigger project_phases_before_write before insert or update on public.project_phases
  for each row execute function private.project_phases_before_write();
alter table public.project_phases enable always trigger project_phases_before_write;

-- No cycle, for every writer: the new edge (task waits for depends_on) closes a loop when the
-- task is reached by following what depends_on waits for. One lock per project, so two edges
-- added at once can't make a loop between them.
create function private.project_task_dependencies_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'A dependency is added or removed, never edited.' using errcode = 'MLPTA';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('project_task_deps:' || new.project_id::text, 0));
  if exists (
    with recursive chain(id) as (
      select new.depends_on_task_id
      union
      select d.depends_on_task_id
      from public.project_task_dependencies d
      join chain c on d.task_id = c.id
    )
    select 1 from chain where id = new.task_id
  ) then
    raise exception 'That would make the tasks wait for each other in a loop.' using errcode = 'MLPT4';
  end if;
  -- A done task can't start waiting for one still open (review L6a).
  if exists (
    select 1
    from public.project_tasks t
    join public.project_tasks o on o.id = new.depends_on_task_id
    where t.id = new.task_id and t.status = 'done' and o.status not in ('done', 'cancelled')
  ) then
    raise exception 'This task is done, so it can''t wait for a task that is still open. Reopen it first.'
      using errcode = 'MLPTB';
  end if;
  return new;
end;
$$;

revoke all on function private.project_task_dependencies_guard() from public, anon, authenticated;

create trigger project_task_dependencies_no_cycle before insert or update on public.project_task_dependencies
  for each row execute function private.project_task_dependencies_guard();
alter table public.project_task_dependencies enable always trigger project_task_dependencies_no_cycle;

create function private.project_checklist_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (to_jsonb(new) - array['label', 'position', 'done_at', 'done_by'])
    is distinct from (to_jsonb(old) - array['label', 'position', 'done_at', 'done_by']) then
    raise exception 'A checklist item stays on its task.' using errcode = 'MLPT8';
  end if;
  return new;
end;
$$;

revoke all on function private.project_checklist_guard() from public, anon, authenticated;

create trigger project_checklist_guard before update on public.project_task_checklist_items
  for each row execute function private.project_checklist_guard();
alter table public.project_task_checklist_items enable always trigger project_checklist_guard;

create function private.project_task_reminders_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'A reminder is kept as written.' using errcode = 'MLPTA';
end;
$$;

revoke all on function private.project_task_reminders_guard() from public, anon, authenticated;

create trigger project_task_reminders_guard before update or delete on public.project_task_reminders
  for each row execute function private.project_task_reminders_guard();
create trigger project_task_reminders_no_truncate before truncate on public.project_task_reminders
  for each statement execute function private.project_task_reminders_guard();
alter table public.project_task_reminders enable always trigger project_task_reminders_guard;
alter table public.project_task_reminders enable always trigger project_task_reminders_no_truncate;

-- Every row change is audited.
create trigger project_phases_audit after insert or update or delete on public.project_phases
  for each row execute function private.audit_row_change();
create trigger project_tasks_audit after insert or update on public.project_tasks
  for each row execute function private.audit_row_change();
create trigger project_task_dependencies_audit after insert or delete on public.project_task_dependencies
  for each row execute function private.audit_row_change();
create trigger project_task_checklist_items_audit after insert or update or delete
  on public.project_task_checklist_items
  for each row execute function private.audit_row_change();
create trigger project_task_reminders_audit after insert on public.project_task_reminders
  for each row execute function private.audit_row_change();

-- ---------------------------------------------------------------------------------------------
-- 3. Row-level security and areas (CR.4: the Projects area)
-- ---------------------------------------------------------------------------------------------

alter table public.project_phases enable row level security;
alter table public.project_tasks enable row level security;
alter table public.project_task_dependencies enable row level security;
alter table public.project_task_checklist_items enable row level security;
alter table public.project_task_reminders enable row level security;

-- Read by those who read projects (private.project_reader_packs()); written only by the definers
-- below, so no write grants.
create policy project_phases_select on public.project_phases for select to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'finance', 'ops_manager', 'projects'])
    )
  );
create policy project_tasks_select on public.project_tasks for select to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'finance', 'ops_manager', 'projects'])
    )
  );
create policy project_task_dependencies_select on public.project_task_dependencies for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'finance', 'ops_manager', 'projects'])
    )
  );
create policy project_task_checklist_items_select on public.project_task_checklist_items for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'finance', 'ops_manager', 'projects'])
    )
  );
create policy project_task_reminders_select on public.project_task_reminders for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects'])
    )
  );

revoke all on table public.project_phases from anon, authenticated, service_role;
revoke all on table public.project_tasks from anon, authenticated, service_role;
revoke all on table public.project_task_dependencies from anon, authenticated, service_role;
revoke all on table public.project_task_checklist_items from anon, authenticated, service_role;
revoke all on table public.project_task_reminders from anon, authenticated, service_role;
grant select on table public.project_phases to authenticated, service_role;
grant select on table public.project_tasks to authenticated, service_role;
grant select on table public.project_task_dependencies to authenticated, service_role;
grant select on table public.project_task_checklist_items to authenticated, service_role;
grant select on table public.project_task_reminders to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('project_phases', '{projects}', '{projects}', null, false, null),
  -- The worker app's own task (a manager linked to their own record marks it done as a worker).
  ('project_tasks', '{projects}', '{projects}', 'assignee_worker_id', true, null),
  ('project_task_dependencies', '{projects}', '{projects}', null, false, null),
  ('project_task_checklist_items', '{projects}', '{projects}', null, false, null),
  -- Written by the daily job only.
  ('project_task_reminders', '{projects}', null, null, false, null);

create policy project_phases_area on public.project_phases as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));
create policy project_tasks_area on public.project_tasks as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));
create policy project_task_dependencies_area on public.project_task_dependencies as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));
create policy project_task_checklist_items_area on public.project_task_checklist_items as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));
create policy project_task_reminders_area on public.project_task_reminders as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));

create trigger project_phases_area_ins after insert on public.project_phases
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger project_phases_area_upd after update on public.project_phases
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger project_phases_area_del after delete on public.project_phases
  referencing old table as old_rows
  for each statement execute function private.area_write_guard();
alter table public.project_phases enable always trigger project_phases_area_ins;
alter table public.project_phases enable always trigger project_phases_area_upd;
alter table public.project_phases enable always trigger project_phases_area_del;

create trigger project_tasks_area_ins after insert on public.project_tasks
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger project_tasks_area_upd after update on public.project_tasks
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
-- Deletes are refused anyway (project_tasks_no_delete); the guard is kept so every area table
-- carries all three (CR.4).
create trigger project_tasks_area_del after delete on public.project_tasks
  referencing old table as old_rows
  for each statement execute function private.area_write_guard();
alter table public.project_tasks enable always trigger project_tasks_area_ins;
alter table public.project_tasks enable always trigger project_tasks_area_upd;
alter table public.project_tasks enable always trigger project_tasks_area_del;

create trigger project_task_dependencies_area_ins after insert on public.project_task_dependencies
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
-- Updates are refused anyway (project_task_dependencies_no_cycle); kept as above.
create trigger project_task_dependencies_area_upd after update on public.project_task_dependencies
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger project_task_dependencies_area_del after delete on public.project_task_dependencies
  referencing old table as old_rows
  for each statement execute function private.area_write_guard();
alter table public.project_task_dependencies enable always trigger project_task_dependencies_area_ins;
alter table public.project_task_dependencies enable always trigger project_task_dependencies_area_upd;
alter table public.project_task_dependencies enable always trigger project_task_dependencies_area_del;

create trigger project_task_checklist_items_area_ins after insert on public.project_task_checklist_items
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger project_task_checklist_items_area_upd after update on public.project_task_checklist_items
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger project_task_checklist_items_area_del after delete on public.project_task_checklist_items
  referencing old table as old_rows
  for each statement execute function private.area_write_guard();
alter table public.project_task_checklist_items enable always trigger project_task_checklist_items_area_ins;
alter table public.project_task_checklist_items enable always trigger project_task_checklist_items_area_upd;
alter table public.project_task_checklist_items enable always trigger project_task_checklist_items_area_del;

-- ---------------------------------------------------------------------------------------------
-- 4. Helpers
-- ---------------------------------------------------------------------------------------------

-- Personal numbers in free text (review L5), restated whole: every earlier rule kept (every
-- character but letters and digits ignored, then 10 or more digits in a row, or PEN followed by
-- 12 digits; migrations 20261122190000 and 20261122250000), now after NFKC normalisation and the
-- Arabic-Indic digits mapped to 0 to 9, so full-width, circled, mathematical and Arabic-Indic
-- digits count as digits. src/lib/personal-number.ts is the same rule. Email addresses are left
-- as they are (Claude default under the owner's delegation, 11 Dec 2026).
create or replace function private.has_personal_number(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    regexp_replace(
      translate(normalize(p_text, NFKC), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
      '[^[:alnum:]]', '', 'g') ~ '[0-9]{10}'
    or regexp_replace(
      translate(normalize(p_text, NFKC), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
      '[^[:alnum:]]', '', 'g') ~* 'PEN[0-9]{12}',
    false
  )
$$;

revoke all on function private.has_personal_number(text) from public, anon;
-- The column checks call it as whoever inserts.
grant execute on function private.has_personal_number(text) to authenticated, service_role;

-- The project, locked, refused when missing (P0002) or cancelled (MLPT7).
create function private.project_for_tasks(p_organisation_id uuid, p_project_id uuid)
returns public.projects
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_project public.projects%rowtype;
begin
  select p.* into v_project
  from public.projects p
  where p.organisation_id = p_organisation_id and p.id = p_project_id
  for update;
  if v_project.id is null then
    raise exception 'That project wasn''t found.' using errcode = 'P0002';
  end if;
  if v_project.status = 'cancelled' then
    raise exception 'This project is cancelled. Reopen it to change its plan.' using errcode = 'MLPT7';
  end if;
  return v_project;
end;
$$;

revoke all on function private.project_for_tasks(uuid, uuid) from public, anon, authenticated;

-- The signed-in person's own worker records (a worker login, or an accepted clock-in link,
-- private.my_self_worker_ids) that are still working: an ended worker acts on no task and reads
-- none (review L1).
create function private.my_working_worker_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select w.id
  from public.workers w
  where w.id in (select private.my_self_worker_ids())
    and w.status <> 'ended'
$$;

revoke all on function private.my_working_worker_ids() from public, anon, authenticated;

-- Whether a membership can hold a task on a project now: a manager of the company (any manager
-- pack or Projects) whose role shows Projects, and who is the project's manager or a current
-- member (review L3: a manager taken off the project keeps no task of it until re-added; a
-- runner gives the task to someone else).
create function private.project_task_manager_ok(p_project_id uuid, p_membership_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_membership_id is not null and exists (
    select 1
    from public.projects p
    join public.memberships m on m.organisation_id = p.organisation_id and m.id = p_membership_id
    where p.id = p_project_id
      and m.packs::text[] && (private.manager_packs()::text[] || array['projects'])
      and not private.member_area_hidden(p.organisation_id, m.user_id, 'projects')
      and (
        m.id = p.manager_membership_id
        or exists (
          select 1 from public.project_members pm
          where pm.project_id = p.id and pm.membership_id = m.id and pm.removed_at is null
        )
      )
  )
$$;

revoke all on function private.project_task_manager_ok(uuid, uuid) from public, anon, authenticated;

-- Whether the signed-in person is the task's assignee: the manager it names (their own
-- membership, still on the project with Projects shown, private.project_task_manager_ok) or the
-- worker it names (their own record, still working, private.my_working_worker_ids).
create function private.is_project_task_assignee(p_task public.project_tasks, p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_actor is not null and (
    (p_task.assignee_membership_id is not null and exists (
      select 1 from public.memberships m
      where m.id = p_task.assignee_membership_id
        and m.organisation_id = p_task.organisation_id
        and m.user_id = p_actor
    ) and private.project_task_manager_ok(p_task.project_id, p_task.assignee_membership_id))
    or (p_task.assignee_worker_id is not null
      and p_task.assignee_worker_id in (select private.my_working_worker_ids()))
  )
$$;

revoke all on function private.is_project_task_assignee(public.project_tasks, uuid) from public, anon, authenticated;

-- Refuses an assignee who isn't a manager on the project (a current member or its project
-- manager, whose role shows Projects) or a worker of the company still working (MLPT3).
create function private.assert_project_assignee(
  p_project public.projects,
  p_membership_id uuid,
  p_worker_id uuid
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid;
begin
  if p_membership_id is not null and p_worker_id is not null then
    raise exception 'Give the task to one person.' using errcode = 'MLPT3';
  end if;
  if p_membership_id is not null then
    select m.user_id into v_user
    from public.memberships m
    where m.organisation_id = p_project.organisation_id and m.id = p_membership_id
      and m.packs::text[] && (private.manager_packs()::text[] || array['projects'])
      and (
        m.id = p_project.manager_membership_id
        or exists (
          select 1 from public.project_members pm
          where pm.project_id = p_project.id and pm.membership_id = m.id and pm.removed_at is null
        )
      );
    if v_user is null or private.member_area_hidden(p_project.organisation_id, v_user, 'projects') then
      raise exception 'Give the task to a manager on this project, or to a worker.' using errcode = 'MLPT3';
    end if;
  end if;
  if p_worker_id is not null and not exists (
    select 1 from public.workers w
    where w.organisation_id = p_project.organisation_id and w.id = p_worker_id
      and w.status <> 'ended'
  ) then
    raise exception 'Choose a worker of your company who is still working.' using errcode = 'MLPT3';
  end if;
end;
$$;

revoke all on function private.assert_project_assignee(public.projects, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. Phases
-- ---------------------------------------------------------------------------------------------

-- With no p_phase_id: adds a phase last (at most 30 a project). With one: saves its name, dates
-- and status (a null name or status keeps what is there; null dates clear them).
create function private.save_project_phase(
  p_organisation_id uuid,
  p_project_id uuid,
  p_phase_id uuid default null,
  p_name text default null,
  p_start_date date default null,
  p_end_date date default null,
  p_status text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_project public.projects%rowtype;
  v_phase public.project_phases%rowtype;
  v_name text;
  v_status text;
  v_id uuid;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  v_project := private.project_for_tasks(p_organisation_id, p_project_id);
  if p_phase_id is not null then
    select ph.* into v_phase
    from public.project_phases ph
    where ph.organisation_id = p_organisation_id and ph.project_id = p_project_id
      and ph.id = p_phase_id
    for update;
    if v_phase.id is null then
      raise exception 'That phase wasn''t found on this project.' using errcode = 'MLPT1';
    end if;
  elsif p_name is null then
    raise exception 'Name the phase.' using errcode = 'MLPT1';
  end if;
  if p_name is not null then
    v_name := private.cost_plain_text(p_name, 2, 120,
      'Name the phase in 2 to 120 characters of plain text, without web addresses or personal numbers.');
  else
    v_name := v_phase.name;
  end if;
  v_status := coalesce(p_status, v_phase.status, 'not_started');
  if v_status not in ('not_started', 'in_progress', 'done') then
    raise exception 'Choose not started, in progress or done.' using errcode = 'MLPT1';
  end if;
  if (p_start_date is not null and p_start_date not between date '2000-01-01' and date '2100-12-31')
    or (p_end_date is not null and p_end_date not between date '2000-01-01' and date '2100-12-31') then
    raise exception 'Use dates from 2000 to 2100.' using errcode = 'MLPT1';
  end if;
  if p_start_date is not null and p_end_date is not null and p_end_date < p_start_date then
    raise exception 'The phase ends on or after it starts.' using errcode = 'MLPT1';
  end if;

  if p_phase_id is null then
    if (select count(*) from public.project_phases ph where ph.project_id = p_project_id) >= 30 then
      raise exception 'A project has at most 30 phases.' using errcode = 'MLPT9';
    end if;
    insert into public.project_phases (
      organisation_id, project_id, name, position, start_date, end_date, status, created_by
    ) values (
      p_organisation_id, p_project_id, v_name,
      coalesce((select max(ph.position) from public.project_phases ph where ph.project_id = p_project_id), 0) + 1,
      p_start_date, p_end_date, v_status, v_uid
    )
    returning id into v_id;
  else
    update public.project_phases ph
    set name = v_name, start_date = p_start_date, end_date = p_end_date, status = v_status
    where ph.id = p_phase_id
    returning ph.id into v_id;
  end if;
  return jsonb_build_object('id', v_id);
end;
$$;

revoke all on function private.save_project_phase(uuid, uuid, uuid, text, date, date, text) from public, anon;
grant execute on function private.save_project_phase(uuid, uuid, uuid, text, date, date, text) to authenticated;

create function public.save_project_phase(
  p_organisation_id uuid,
  p_project_id uuid,
  p_phase_id uuid default null,
  p_name text default null,
  p_start_date date default null,
  p_end_date date default null,
  p_status text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.save_project_phase(p_organisation_id, p_project_id, p_phase_id, p_name,
    p_start_date, p_end_date, p_status)
$$;

revoke all on function public.save_project_phase(uuid, uuid, uuid, text, date, date, text) from public, anon;
grant execute on function public.save_project_phase(uuid, uuid, uuid, text, date, date, text) to authenticated;

-- Moves a phase one place earlier (p_up) or later, swapping with its neighbour; at the top or
-- bottom it stays where it is.
create function private.move_project_phase(
  p_organisation_id uuid,
  p_phase_id uuid,
  p_up boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_phase public.project_phases%rowtype;
  v_other public.project_phases%rowtype;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  select ph.* into v_phase
  from public.project_phases ph
  where ph.organisation_id = p_organisation_id and ph.id = p_phase_id;
  if v_phase.id is null then
    raise exception 'That phase wasn''t found.' using errcode = 'MLPT1';
  end if;
  perform private.project_for_tasks(p_organisation_id, v_phase.project_id);
  select ph.* into v_other
  from public.project_phases ph
  where ph.project_id = v_phase.project_id
    and case when coalesce(p_up, false) then ph.position < v_phase.position
      else ph.position > v_phase.position end
  order by case when coalesce(p_up, false) then -ph.position else ph.position end
  limit 1
  for update;
  if v_other.id is null then
    return jsonb_build_object('id', v_phase.id, 'moved', false);
  end if;
  update public.project_phases ph set position = v_other.position where ph.id = v_phase.id;
  update public.project_phases ph set position = v_phase.position where ph.id = v_other.id;
  return jsonb_build_object('id', v_phase.id, 'moved', true);
end;
$$;

revoke all on function private.move_project_phase(uuid, uuid, boolean) from public, anon;
grant execute on function private.move_project_phase(uuid, uuid, boolean) to authenticated;

create function public.move_project_phase(p_organisation_id uuid, p_phase_id uuid, p_up boolean)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.move_project_phase(p_organisation_id, p_phase_id, p_up)
$$;

revoke all on function public.move_project_phase(uuid, uuid, boolean) from public, anon;
grant execute on function public.move_project_phase(uuid, uuid, boolean) to authenticated;

-- Removes a phase that has no task (MLPT1 otherwise). Audited by the row trigger.
create function private.remove_project_phase(p_organisation_id uuid, p_phase_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_phase public.project_phases%rowtype;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  select ph.* into v_phase
  from public.project_phases ph
  where ph.organisation_id = p_organisation_id and ph.id = p_phase_id;
  if v_phase.id is null then
    raise exception 'That phase wasn''t found.' using errcode = 'MLPT1';
  end if;
  perform private.project_for_tasks(p_organisation_id, v_phase.project_id);
  if exists (select 1 from public.project_tasks t where t.phase_id = p_phase_id) then
    raise exception 'Move or cancel this phase''s tasks first: a phase with tasks stays.'
      using errcode = 'MLPT1';
  end if;
  delete from public.project_phases ph where ph.id = p_phase_id;
  return jsonb_build_object('id', p_phase_id, 'removed', true);
end;
$$;

revoke all on function private.remove_project_phase(uuid, uuid) from public, anon;
grant execute on function private.remove_project_phase(uuid, uuid) to authenticated;

create function public.remove_project_phase(p_organisation_id uuid, p_phase_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.remove_project_phase(p_organisation_id, p_phase_id)
$$;

revoke all on function public.remove_project_phase(uuid, uuid) from public, anon;
grant execute on function public.remove_project_phase(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. Tasks
-- ---------------------------------------------------------------------------------------------

-- With no p_task_id: adds a task (title required; to do and normal unless given; at most 500 a
-- project). With one: saves the task form. Title, priority and status: a null keeps what is
-- there. Phase, notes, assignee and dates are the form's own: a null clears them.
create function private.save_project_task(
  p_organisation_id uuid,
  p_project_id uuid,
  p_task_id uuid default null,
  p_phase_id uuid default null,
  p_title text default null,
  p_notes text default null,
  p_assignee_membership_id uuid default null,
  p_assignee_worker_id uuid default null,
  p_start_date date default null,
  p_due_date date default null,
  p_priority text default null,
  p_status text default null,
  p_expected_updated_at timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_project public.projects%rowtype;
  v_task public.project_tasks%rowtype;
  v_title text;
  v_notes text;
  v_priority text;
  v_status text;
  v_id uuid;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  v_project := private.project_for_tasks(p_organisation_id, p_project_id);
  if p_task_id is not null then
    select t.* into v_task
    from public.project_tasks t
    where t.organisation_id = p_organisation_id and t.project_id = p_project_id and t.id = p_task_id
    for update;
    if v_task.id is null then
      raise exception 'That task wasn''t found on this project.' using errcode = 'P0002';
    end if;
    -- An edit saves only the task as the form showed it (review L6b): a page opened before the
    -- assignee or someone else changed it refuses instead of overwriting the newer status.
    if p_expected_updated_at is null or v_task.updated_at is distinct from p_expected_updated_at then
      raise exception 'This task changed since you opened it. Refresh the page and try again.'
        using errcode = 'MLPTC';
    end if;
  elsif p_title is null then
    raise exception 'Say what the task is.' using errcode = 'MLPT2';
  end if;

  if p_title is not null then
    v_title := private.cost_plain_text(p_title, 2, 160,
      'Say what the task is in 2 to 160 characters of plain text, without web addresses or personal numbers.');
  else
    v_title := v_task.title;
  end if;
  if nullif(btrim(coalesce(p_notes, '')), '') is null then
    v_notes := null;
  else
    v_notes := private.cost_plain_text(p_notes, 1, 1000,
      'Keep the notes to 1,000 characters of plain text, without web addresses or personal numbers.');
  end if;
  v_priority := coalesce(p_priority, v_task.priority, 'normal');
  if v_priority not in ('low', 'normal', 'high', 'urgent') then
    raise exception 'Choose low, normal, high or urgent.' using errcode = 'MLPT2';
  end if;
  v_status := coalesce(p_status, v_task.status, 'todo');
  if v_status not in ('todo', 'in_progress', 'blocked', 'done', 'cancelled') then
    raise exception 'Choose to do, in progress, blocked, done or cancelled.' using errcode = 'MLPT2';
  end if;
  if (p_start_date is not null and p_start_date not between date '2000-01-01' and date '2100-12-31')
    or (p_due_date is not null and p_due_date not between date '2000-01-01' and date '2100-12-31') then
    raise exception 'Use dates from 2000 to 2100.' using errcode = 'MLPT2';
  end if;
  if p_start_date is not null and p_due_date is not null and p_due_date < p_start_date then
    raise exception 'The deadline is on or after the start date.' using errcode = 'MLPT2';
  end if;
  if p_phase_id is not null and not exists (
    select 1 from public.project_phases ph
    where ph.project_id = p_project_id and ph.id = p_phase_id
  ) then
    raise exception 'Choose one of this project''s phases.' using errcode = 'MLPT1';
  end if;
  -- A changed (or new) assignee is checked. One already on the task stays named on it when they
  -- leave the project, so the other fields can still be edited, but while off the project they
  -- don't see it, act on it or get its reminders (private.project_task_manager_ok, review L3)
  -- until they are added back or a runner gives the task to someone else.
  if p_task_id is null
    or p_assignee_membership_id is distinct from v_task.assignee_membership_id
    or p_assignee_worker_id is distinct from v_task.assignee_worker_id then
    perform private.assert_project_assignee(v_project, p_assignee_membership_id, p_assignee_worker_id);
  end if;

  if p_task_id is null then
    if (select count(*) from public.project_tasks t where t.project_id = p_project_id) >= 500 then
      raise exception 'A project has at most 500 tasks.' using errcode = 'MLPT9';
    end if;
    insert into public.project_tasks (
      organisation_id, project_id, phase_id, title, notes, assignee_membership_id,
      assignee_worker_id, start_date, due_date, priority, status, created_by
    ) values (
      p_organisation_id, p_project_id, p_phase_id, v_title, v_notes, p_assignee_membership_id,
      p_assignee_worker_id, p_start_date, p_due_date, v_priority, v_status, v_uid
    )
    returning id into v_id;
  else
    update public.project_tasks t
    set phase_id = p_phase_id,
        title = v_title,
        notes = v_notes,
        assignee_membership_id = p_assignee_membership_id,
        assignee_worker_id = p_assignee_worker_id,
        start_date = p_start_date,
        due_date = p_due_date,
        priority = v_priority,
        status = v_status
    where t.id = p_task_id
    returning t.id into v_id;
  end if;
  return jsonb_build_object('id', v_id);
end;
$$;

revoke all on function private.save_project_task(uuid, uuid, uuid, uuid, text, text, uuid, uuid, date, date, text, text, timestamptz)
  from public, anon;
grant execute on function private.save_project_task(uuid, uuid, uuid, uuid, text, text, uuid, uuid, date, date, text, text, timestamptz)
  to authenticated;

create function public.save_project_task(
  p_organisation_id uuid,
  p_project_id uuid,
  p_task_id uuid default null,
  p_phase_id uuid default null,
  p_title text default null,
  p_notes text default null,
  p_assignee_membership_id uuid default null,
  p_assignee_worker_id uuid default null,
  p_start_date date default null,
  p_due_date date default null,
  p_priority text default null,
  p_status text default null,
  p_expected_updated_at timestamptz default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.save_project_task(p_organisation_id, p_project_id, p_task_id, p_phase_id, p_title,
    p_notes, p_assignee_membership_id, p_assignee_worker_id, p_start_date, p_due_date, p_priority,
    p_status, p_expected_updated_at)
$$;

revoke all on function public.save_project_task(uuid, uuid, uuid, uuid, text, text, uuid, uuid, date, date, text, text, timestamptz)
  from public, anon;
grant execute on function public.save_project_task(uuid, uuid, uuid, uuid, text, text, uuid, uuid, date, date, text, text, timestamptz)
  to authenticated;

-- A task's status, by a project runner (any status) or its assignee: a manager assignee moves it
-- between to do, in progress, blocked and done; a worker assignee marks it done or to do (owner
-- decision 2). Not on a cancelled project (MLPT7), nor on a cancelled task by an assignee; done
-- waits for the tasks it depends on (MLPT5, in the row trigger).
create function private.set_project_task_status(
  p_organisation_id uuid,
  p_task_id uuid,
  p_status text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_project_id uuid;
  v_task public.project_tasks%rowtype;
  v_runner boolean;
begin
  if v_uid is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
  ) then
    raise exception 'Sign in to this company first.' using errcode = '42501';
  end if;
  select t.project_id into v_project_id
  from public.project_tasks t
  where t.organisation_id = p_organisation_id and t.id = p_task_id;
  if v_project_id is null then
    raise exception 'That task wasn''t found.' using errcode = 'P0002';
  end if;
  -- The project's lock first, then the task's (review L2), as every plan write takes them; who
  -- may act is decided on the locked row.
  perform private.project_for_tasks(p_organisation_id, v_project_id);
  select t.* into v_task from public.project_tasks t where t.id = p_task_id for update;
  v_runner := exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.packs::text[] && private.project_runner_packs()
  ) and not private.member_area_hidden(p_organisation_id, v_uid, 'projects');
  if not v_runner and not private.is_project_task_assignee(v_task, v_uid) then
    raise exception 'Only the person the task is for, or someone who runs projects, changes it.'
      using errcode = 'MLPT6';
  end if;
  if p_status is null or p_status not in ('todo', 'in_progress', 'blocked', 'done', 'cancelled') then
    raise exception 'Choose to do, in progress, blocked, done or cancelled.' using errcode = 'MLPT2';
  end if;
  if not v_runner then
    if v_task.status = 'cancelled' then
      raise exception 'This task was cancelled.' using errcode = 'MLPT6';
    end if;
    if v_task.assignee_worker_id is not null
      and v_task.assignee_worker_id in (select private.my_working_worker_ids()) then
      if p_status not in ('todo', 'done') then
        raise exception 'Mark the task done, or not done yet.' using errcode = 'MLPT6';
      end if;
    elsif p_status = 'cancelled' then
      raise exception 'Ask the project manager to cancel a task.' using errcode = 'MLPT6';
    end if;
  end if;
  if p_status is distinct from v_task.status then
    update public.project_tasks t set status = p_status where t.id = p_task_id;
  end if;
  return jsonb_build_object('id', p_task_id, 'status', p_status);
end;
$$;

revoke all on function private.set_project_task_status(uuid, uuid, text) from public, anon;
grant execute on function private.set_project_task_status(uuid, uuid, text) to authenticated;

create function public.set_project_task_status(p_organisation_id uuid, p_task_id uuid, p_status text)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_project_task_status(p_organisation_id, p_task_id, p_status)
$$;

revoke all on function public.set_project_task_status(uuid, uuid, text) from public, anon;
grant execute on function public.set_project_task_status(uuid, uuid, text) to authenticated;

-- "This task waits for that one" (both of the same project; at most 20 a task), or removes it
-- (p_remove). A loop is refused by the table's own trigger (MLPT4).
create function private.set_project_task_dependency(
  p_organisation_id uuid,
  p_task_id uuid,
  p_depends_on_task_id uuid,
  p_remove boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_task public.project_tasks%rowtype;
  v_id uuid;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  select t.* into v_task
  from public.project_tasks t
  where t.organisation_id = p_organisation_id and t.id = p_task_id;
  if v_task.id is null then
    raise exception 'That task wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.project_for_tasks(p_organisation_id, v_task.project_id);
  if coalesce(p_remove, false) then
    delete from public.project_task_dependencies d
    where d.task_id = p_task_id and d.depends_on_task_id = p_depends_on_task_id
    returning d.id into v_id;
    if v_id is null then
      raise exception 'This task doesn''t wait for that one.' using errcode = 'MLPT4';
    end if;
    return jsonb_build_object('id', v_id, 'removed', true);
  end if;
  if p_depends_on_task_id is null or p_depends_on_task_id = p_task_id or not exists (
    select 1 from public.project_tasks t
    where t.project_id = v_task.project_id and t.id = p_depends_on_task_id
  ) then
    raise exception 'Choose another task of this project.' using errcode = 'MLPT4';
  end if;
  if exists (
    select 1 from public.project_task_dependencies d
    where d.task_id = p_task_id and d.depends_on_task_id = p_depends_on_task_id
  ) then
    raise exception 'This task waits for that one already.' using errcode = 'MLPT4';
  end if;
  if (select count(*) from public.project_task_dependencies d where d.task_id = p_task_id) >= 20 then
    raise exception 'A task waits for at most 20 others.' using errcode = 'MLPT9';
  end if;
  insert into public.project_task_dependencies (
    organisation_id, project_id, task_id, depends_on_task_id, created_by
  ) values (p_organisation_id, v_task.project_id, p_task_id, p_depends_on_task_id, v_uid)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'removed', false);
end;
$$;

revoke all on function private.set_project_task_dependency(uuid, uuid, uuid, boolean) from public, anon;
grant execute on function private.set_project_task_dependency(uuid, uuid, uuid, boolean) to authenticated;

create function public.set_project_task_dependency(
  p_organisation_id uuid,
  p_task_id uuid,
  p_depends_on_task_id uuid,
  p_remove boolean default false
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_project_task_dependency(p_organisation_id, p_task_id, p_depends_on_task_id, p_remove)
$$;

revoke all on function public.set_project_task_dependency(uuid, uuid, uuid, boolean) from public, anon;
grant execute on function public.set_project_task_dependency(uuid, uuid, uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. Checklists
-- ---------------------------------------------------------------------------------------------

-- Adds an item last (at most 30 a task), renames one (p_item_id and p_label) or removes one
-- (p_remove). Project runners only.
create function private.save_project_checklist_item(
  p_organisation_id uuid,
  p_task_id uuid,
  p_item_id uuid default null,
  p_label text default null,
  p_remove boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_task public.project_tasks%rowtype;
  v_label text;
  v_id uuid;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  select t.* into v_task
  from public.project_tasks t
  where t.organisation_id = p_organisation_id and t.id = p_task_id;
  if v_task.id is null then
    raise exception 'That task wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.project_for_tasks(p_organisation_id, v_task.project_id);
  if p_item_id is not null and not exists (
    select 1 from public.project_task_checklist_items i
    where i.task_id = p_task_id and i.id = p_item_id
  ) then
    raise exception 'That checklist item wasn''t found on this task.' using errcode = 'MLPT8';
  end if;
  if coalesce(p_remove, false) then
    if p_item_id is null then
      raise exception 'Choose the item to remove.' using errcode = 'MLPT8';
    end if;
    delete from public.project_task_checklist_items i where i.id = p_item_id;
    return jsonb_build_object('id', p_item_id, 'removed', true);
  end if;
  if p_label is null then
    raise exception 'Say what to check.' using errcode = 'MLPT8';
  end if;
  v_label := private.cost_plain_text(p_label, 1, 160,
    'Say what to check in up to 160 characters of plain text, without web addresses or personal numbers.');
  if p_item_id is not null then
    update public.project_task_checklist_items i set label = v_label where i.id = p_item_id
    returning i.id into v_id;
  else
    if (select count(*) from public.project_task_checklist_items i where i.task_id = p_task_id) >= 30 then
      raise exception 'A task has at most 30 checklist items.' using errcode = 'MLPT9';
    end if;
    insert into public.project_task_checklist_items (
      organisation_id, project_id, task_id, label, position, created_by
    ) values (
      p_organisation_id, v_task.project_id, p_task_id, v_label,
      coalesce((select max(i.position) from public.project_task_checklist_items i where i.task_id = p_task_id), 0) + 1,
      v_uid
    )
    returning id into v_id;
  end if;
  return jsonb_build_object('id', v_id, 'removed', false);
end;
$$;

revoke all on function private.save_project_checklist_item(uuid, uuid, uuid, text, boolean) from public, anon;
grant execute on function private.save_project_checklist_item(uuid, uuid, uuid, text, boolean) to authenticated;

create function public.save_project_checklist_item(
  p_organisation_id uuid,
  p_task_id uuid,
  p_item_id uuid default null,
  p_label text default null,
  p_remove boolean default false
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.save_project_checklist_item(p_organisation_id, p_task_id, p_item_id, p_label, p_remove)
$$;

revoke all on function public.save_project_checklist_item(uuid, uuid, uuid, text, boolean) from public, anon;
grant execute on function public.save_project_checklist_item(uuid, uuid, uuid, text, boolean) to authenticated;

-- Ticks (or unticks) one checklist item, by a project runner or the task's assignee; never on a
-- cancelled task or project.
create function private.tick_project_checklist_item(
  p_organisation_id uuid,
  p_item_id uuid,
  p_done boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_item public.project_task_checklist_items%rowtype;
  v_task public.project_tasks%rowtype;
  v_runner boolean;
begin
  if v_uid is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
  ) then
    raise exception 'Sign in to this company first.' using errcode = '42501';
  end if;
  select i.* into v_item
  from public.project_task_checklist_items i
  where i.organisation_id = p_organisation_id and i.id = p_item_id;
  if v_item.id is null then
    raise exception 'That checklist item wasn''t found.' using errcode = 'P0002';
  end if;
  -- The project's lock first, then the task's (review L2); who may act is decided on the locked
  -- task.
  perform private.project_for_tasks(p_organisation_id, v_item.project_id);
  select t.* into v_task from public.project_tasks t where t.id = v_item.task_id for update;
  select i.* into v_item from public.project_task_checklist_items i where i.id = p_item_id;
  if v_item.id is null then
    raise exception 'That checklist item wasn''t found.' using errcode = 'P0002';
  end if;
  v_runner := exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.packs::text[] && private.project_runner_packs()
  ) and not private.member_area_hidden(p_organisation_id, v_uid, 'projects');
  if not v_runner and not private.is_project_task_assignee(v_task, v_uid) then
    raise exception 'Only the person the task is for, or someone who runs projects, ticks its checklist.'
      using errcode = 'MLPT6';
  end if;
  if v_task.status = 'cancelled' then
    raise exception 'This task was cancelled.' using errcode = 'MLPT6';
  end if;
  update public.project_task_checklist_items i
  set done_at = case when coalesce(p_done, false) then coalesce(i.done_at, now()) end,
      done_by = case when coalesce(p_done, false) then coalesce(i.done_by, v_uid) end
  where i.id = p_item_id;
  return jsonb_build_object('id', p_item_id, 'done', coalesce(p_done, false));
end;
$$;

revoke all on function private.tick_project_checklist_item(uuid, uuid, boolean) from public, anon;
grant execute on function private.tick_project_checklist_item(uuid, uuid, boolean) to authenticated;

create function public.tick_project_checklist_item(p_organisation_id uuid, p_item_id uuid, p_done boolean)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.tick_project_checklist_item(p_organisation_id, p_item_id, p_done)
$$;

revoke all on function public.tick_project_checklist_item(uuid, uuid, boolean) from public, anon;
grant execute on function public.tick_project_checklist_item(uuid, uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 8. Templates: a starting set of phases, tasks and checklists, all or nothing
-- ---------------------------------------------------------------------------------------------

-- p_plan: [{"name": text, "tasks": [{"title": text, "priority": text, "start_date": date|null,
-- "due_date": date|null, "checklist": [text]}]}]. The sector templates live in the app
-- (src/lib/projects/templates.ts); the server sends one, and every row is checked here as if
-- typed. Phases go after the project's own; at most 12 phases and 60 tasks a call, and the
-- project's limits hold. Nothing has an assignee: people are given tasks afterwards.
create function private.apply_project_template(
  p_organisation_id uuid,
  p_project_id uuid,
  p_plan jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_phase jsonb;
  v_task jsonb;
  v_item jsonb;
  v_phase_id uuid;
  v_task_id uuid;
  v_phases integer := 0;
  v_tasks integer := 0;
  v_position integer;
  v_item_position integer;
  v_priority text;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  perform private.project_for_tasks(p_organisation_id, p_project_id);
  if p_plan is null or jsonb_typeof(p_plan) <> 'array' or jsonb_array_length(p_plan) not between 1 and 12 then
    raise exception 'A template has 1 to 12 phases.' using errcode = 'MLPT9';
  end if;
  v_position := coalesce((select max(ph.position) from public.project_phases ph where ph.project_id = p_project_id), 0);
  for v_phase in select * from jsonb_array_elements(p_plan) loop
    if jsonb_typeof(v_phase -> 'tasks') is distinct from 'array' then
      raise exception 'Each phase lists its tasks.' using errcode = 'MLPT9';
    end if;
    v_position := v_position + 1;
    v_phases := v_phases + 1;
    insert into public.project_phases (organisation_id, project_id, name, position, created_by)
    values (
      p_organisation_id, p_project_id,
      private.cost_plain_text(v_phase ->> 'name', 2, 120,
        'Name the phase in 2 to 120 characters of plain text, without web addresses or personal numbers.'),
      v_position, v_uid
    )
    returning id into v_phase_id;
    for v_task in select * from jsonb_array_elements(v_phase -> 'tasks') loop
      v_tasks := v_tasks + 1;
      if v_tasks > 60 then
        raise exception 'A template has at most 60 tasks.' using errcode = 'MLPT9';
      end if;
      v_priority := coalesce(v_task ->> 'priority', 'normal');
      if v_priority not in ('low', 'normal', 'high', 'urgent') then
        raise exception 'Choose low, normal, high or urgent.' using errcode = 'MLPT2';
      end if;
      insert into public.project_tasks (
        organisation_id, project_id, phase_id, title, priority, start_date, due_date, created_by
      ) values (
        p_organisation_id, p_project_id, v_phase_id,
        private.cost_plain_text(v_task ->> 'title', 2, 160,
          'Say what the task is in 2 to 160 characters of plain text, without web addresses or personal numbers.'),
        v_priority,
        (v_task ->> 'start_date')::date,
        (v_task ->> 'due_date')::date,
        v_uid
      )
      returning id into v_task_id;
      if jsonb_typeof(v_task -> 'checklist') = 'array' then
        if jsonb_array_length(v_task -> 'checklist') > 30 then
          raise exception 'A task has at most 30 checklist items.' using errcode = 'MLPT9';
        end if;
        v_item_position := 0;
        for v_item in select * from jsonb_array_elements(v_task -> 'checklist') loop
          v_item_position := v_item_position + 1;
          insert into public.project_task_checklist_items (
            organisation_id, project_id, task_id, label, position, created_by
          ) values (
            p_organisation_id, p_project_id, v_task_id,
            private.cost_plain_text(v_item #>> '{}', 1, 160,
              'Say what to check in up to 160 characters of plain text, without web addresses or personal numbers.'),
            v_item_position, v_uid
          );
        end loop;
      end if;
    end loop;
  end loop;
  if (select count(*) from public.project_phases ph where ph.project_id = p_project_id) > 30 then
    raise exception 'A project has at most 30 phases.' using errcode = 'MLPT9';
  end if;
  if (select count(*) from public.project_tasks t where t.project_id = p_project_id) > 500 then
    raise exception 'A project has at most 500 tasks.' using errcode = 'MLPT9';
  end if;
  return jsonb_build_object('phases', v_phases, 'tasks', v_tasks);
end;
$$;

revoke all on function private.apply_project_template(uuid, uuid, jsonb) from public, anon;
grant execute on function private.apply_project_template(uuid, uuid, jsonb) to authenticated;

create function public.apply_project_template(p_organisation_id uuid, p_project_id uuid, p_plan jsonb)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.apply_project_template(p_organisation_id, p_project_id, p_plan)
$$;

revoke all on function public.apply_project_template(uuid, uuid, jsonb) from public, anon;
grant execute on function public.apply_project_template(uuid, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 9. Reads
-- ---------------------------------------------------------------------------------------------

-- The company's workers by name and staff ID, for the task assignee picker and the names on the
-- plan (project readers only). No contact details, no pay.
create function private.project_task_workers(p_organisation_id uuid)
returns table (worker_id uuid, full_name text, staff_id text, working boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.assert_project_reader(p_organisation_id, private.session_uid());
  return query
    select w.id,
      coalesce(nullif(btrim(concat_ws(' ', w.first_name, w.last_name)), ''), 'A worker')::text,
      w.staff_id,
      w.status <> 'ended'
    from public.workers w
    where w.organisation_id = p_organisation_id
    order by 2, w.id
    limit 5000;
end;
$$;

revoke all on function private.project_task_workers(uuid) from public, anon;
grant execute on function private.project_task_workers(uuid) to authenticated;

create function public.project_task_workers(p_organisation_id uuid)
returns table (worker_id uuid, full_name text, staff_id text, working boolean)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.project_task_workers(p_organisation_id)
$$;

revoke all on function public.project_task_workers(uuid) from public, anon;
grant execute on function public.project_task_workers(uuid) to authenticated;

-- The signed-in person's own tasks in the company: those naming their membership (a manager,
-- with Projects shown, still on the project) or their own worker record while still working (a
-- worker login, or a manager's accepted clock-in link; review L1 and L3). Not cancelled ones, nor those of a cancelled project; done ones from the last
-- 30 days. Names only: the task, its notes and checklist, its phase and project names, and how
-- many tasks it still waits for. Never a project description, another person or an amount.
create function private.my_project_tasks(p_organisation_id uuid)
returns table (
  task_id uuid,
  project_id uuid,
  project_name text,
  phase_name text,
  title text,
  notes text,
  start_date date,
  due_date date,
  priority text,
  status text,
  done_at timestamptz,
  as_worker boolean,
  waiting_on integer,
  checklist jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.session_uid();
  v_membership uuid;
begin
  if v_uid is null then
    return;
  end if;
  if not private.member_area_hidden(p_organisation_id, v_uid, 'projects') then
    select m.id into v_membership
    from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid and m.role <> 'worker';
  end if;
  return query
    select t.id, t.project_id, p.name, ph.name, t.title, t.notes, t.start_date, t.due_date,
      t.priority, t.status, t.done_at,
      t.assignee_worker_id is not null,
      (select count(*)::integer
       from public.project_task_dependencies d
       join public.project_tasks o on o.id = d.depends_on_task_id
       where d.task_id = t.id and o.status not in ('done', 'cancelled')),
      coalesce((
        select jsonb_agg(jsonb_build_object('id', i.id, 'label', i.label, 'done', i.done_at is not null)
          order by i.position, i.id)
        from public.project_task_checklist_items i
        where i.task_id = t.id
      ), '[]'::jsonb)
    from public.project_tasks t
    join public.projects p on p.id = t.project_id
    left join public.project_phases ph on ph.id = t.phase_id
    where t.organisation_id = p_organisation_id
      and p.status <> 'cancelled'
      and t.status <> 'cancelled'
      and (t.status <> 'done' or t.done_at > now() - interval '30 days')
      and (
        (v_membership is not null and t.assignee_membership_id = v_membership
          and private.project_task_manager_ok(t.project_id, v_membership))
        or t.assignee_worker_id in (
          select w from private.my_working_worker_ids() w
        )
      )
    order by (t.status = 'done'), t.due_date nulls last, t.created_at, t.id
    limit 300;
end;
$$;

revoke all on function private.my_project_tasks(uuid) from public, anon;
grant execute on function private.my_project_tasks(uuid) to authenticated;

create function public.my_project_tasks(p_organisation_id uuid)
returns table (
  task_id uuid,
  project_id uuid,
  project_name text,
  phase_name text,
  title text,
  notes text,
  start_date date,
  due_date date,
  priority text,
  status text,
  done_at timestamptz,
  as_worker boolean,
  waiting_on integer,
  checklist jsonb
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.my_project_tasks(p_organisation_id)
$$;

revoke all on function public.my_project_tasks(uuid) from public, anon;
grant execute on function public.my_project_tasks(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 10. Overdue reminders (the daily job, secret key only)
-- ---------------------------------------------------------------------------------------------

-- Claims today's reminders for up to p_assignees people: open tasks (to do, in progress,
-- blocked) of planning or active projects, past their deadline in the company's own time zone,
-- with an assignee still able to act on it (a manager still on the project with Projects shown,
-- or a worker still working; review L3), that had no reminder in the last 7 days. One row per
-- task per day at most (unique); the first on the day after the deadline, then every 7 days while
-- it stays open.
--
-- Fair and whole (review L4): people are taken in turns across companies (each company's first
-- person, then each company's second, ...), each person with all their due tasks up to 20, and
-- never a person already reminded today, so the server sends one notice a person a day and a
-- run that stops early leaves the rest, unclaimed, for the next run. Returns names and dates only.
create function private.claim_project_task_reminders(p_assignees integer)
returns table (
  reminder_id uuid,
  organisation_id uuid,
  task_id uuid,
  title text,
  project_name text,
  due_date date,
  assignee_membership_id uuid,
  assignee_user_id uuid,
  assignee_worker_id uuid
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if p_assignees is null or p_assignees not between 1 and 100 then
    raise exception 'Claim reminders for 1 to 100 people.' using errcode = '22023';
  end if;
  return query
    with due as (
      select t.id, t.organisation_id, t.title, p.name as project_name, t.due_date,
        t.assignee_membership_id, m.user_id, t.assignee_worker_id,
        coalesce('m:' || t.assignee_membership_id::text, 'w:' || t.assignee_worker_id::text) as who,
        private.org_today(t.organisation_id) as today
      from public.project_tasks t
      join public.projects p on p.id = t.project_id
      left join public.memberships m
        on m.id = t.assignee_membership_id and m.organisation_id = t.organisation_id
      left join public.workers w
        on w.id = t.assignee_worker_id and w.organisation_id = t.organisation_id
      where t.status in ('todo', 'in_progress', 'blocked')
        and t.due_date is not null
        and p.status in ('planning', 'active')
        and (
          (t.assignee_membership_id is not null and m.id is not null
            and private.project_task_manager_ok(t.project_id, t.assignee_membership_id))
          or (t.assignee_worker_id is not null and w.status <> 'ended')
        )
    ),
    eligible as (
      select d.*
      from due d
      where d.due_date < d.today
        and not exists (
          select 1 from public.project_task_reminders r
          where r.task_id = d.id and r.reminded_on > d.today - 7
        )
        and not exists (
          select 1 from public.project_task_reminders r
          where r.organisation_id = d.organisation_id and r.reminded_on = d.today
            and (r.assignee_membership_id = d.assignee_membership_id
              or r.assignee_worker_id = d.assignee_worker_id)
        )
    ),
    ranked as (
      select e.*,
        row_number() over (partition by e.organisation_id, e.who order by e.due_date, e.id) as task_turn,
        min(e.due_date) over (partition by e.organisation_id, e.who) as first_due
      from eligible e
    ),
    people as (
      select x.organisation_id, x.who, x.first_due,
        row_number() over (partition by x.organisation_id order by x.first_due, x.who) as turn
      from (select distinct r.organisation_id, r.who, r.first_due from ranked r) x
    ),
    chosen as (
      select pe.organisation_id, pe.who
      from people pe
      order by pe.turn, pe.first_due, pe.organisation_id, pe.who
      limit p_assignees
    ),
    picked as (
      select r.*
      from ranked r
      join chosen c on c.organisation_id = r.organisation_id and c.who = r.who
      where r.task_turn <= 20
    ),
    inserted as (
      insert into public.project_task_reminders (
        organisation_id, task_id, reminded_on, assignee_membership_id, assignee_worker_id
      )
      select pk.organisation_id, pk.id, pk.today, pk.assignee_membership_id, pk.assignee_worker_id
      from picked pk
      on conflict on constraint project_task_reminders_once_a_day do nothing
      returning project_task_reminders.id, project_task_reminders.task_id
    )
    select i.id, pk.organisation_id, pk.id, pk.title, pk.project_name, pk.due_date,
      pk.assignee_membership_id, pk.user_id, pk.assignee_worker_id
    from inserted i
    join picked pk on pk.id = i.task_id
    order by pk.organisation_id, pk.who, pk.due_date, pk.id;
end;
$$;

revoke all on function private.claim_project_task_reminders(integer) from public, anon, authenticated;
grant execute on function private.claim_project_task_reminders(integer) to service_role;

create function public.claim_project_task_reminders(p_assignees integer)
returns table (
  reminder_id uuid,
  organisation_id uuid,
  task_id uuid,
  title text,
  project_name text,
  due_date date,
  assignee_membership_id uuid,
  assignee_user_id uuid,
  assignee_worker_id uuid
)
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.claim_project_task_reminders(p_assignees)
$$;

revoke all on function public.claim_project_task_reminders(integer) from public, anon, authenticated;
grant execute on function public.claim_project_task_reminders(integer) to service_role;
