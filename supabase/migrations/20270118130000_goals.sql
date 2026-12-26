-- Slice 5.1a: goals (docs/PHASE_12_WAVE_5.md "5.1a Goals").
--
-- Goals with a due date and progress, set by a manager or proposed by the person. Off for every company
-- until an owner or an admin turns Goals on, one more part of the staff file (set_staff_part, slice 2.1),
-- beside slice 5.2's Training. Nothing here touches pay, and nothing is scored.
--
-- Who: owner, super admin and HR set, approve, close and read everyone's. A line manager does the same
-- for their own team. The person reads their own, proposes, records progress and takes back a proposal
-- nobody has decided. Admins, Finance, ops managers (unless they line-manage), limited branch managers,
-- Metalira support and Lira: none. Nobody sets, approves, turns down, marks done or drops their own, for
-- any writer (trigger).
--
-- Error codes: MLGL0 never through Lira; MLGL1 a goal that isn't there; MLGL2 something entered that
-- can't be used; MLGL3 the step doesn't follow, and history is never changed; MLGL4 one's own; MLGL5 the
-- limits.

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

-- The same for a check constraint, from the definition in force, so two slices can each add a name.
create function private.add_part_to_check(p_table regclass, p_constraint text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_def text;
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into v_def
  from pg_catalog.pg_constraint c where c.conrelid = p_table and c.conname = p_constraint;
  if v_def is null or length(v_def) - length(replace(v_def, '''equipment''::text', '')) <> length('''equipment''::text') then
    raise exception '% is not as expected', p_constraint;
  end if;
  execute format('alter table %s drop constraint %I', p_table, p_constraint);
  execute format('alter table %s add constraint %I %s', p_table, p_constraint,
    replace(v_def, '''equipment''::text', '''equipment''::text, ''goals''::text'));
end;
$$;

-- =============================================================================================
-- 1. The switch
-- =============================================================================================

alter table public.organisations add column goals_enabled boolean not null default false;
comment on column public.organisations.goals_enabled is
  'Slice 5.1a: Goals. Off until an owner or an admin turns it on (set_staff_part). Off deletes nothing.';

select private.add_part_to_check('public.organisations', 'organisations_staff_parts_used_value');
select private.add_part_to_check('public.organisations', 'organisations_modules_locked_value');
select private.add_part_to_check('private.section_tables', 'section_tables_sections_check');

do $patch$
declare
  v_set constant regprocedure := 'private.set_staff_part(uuid, text, boolean)'::regprocedure;
  v_admin constant regprocedure := 'private.platform_admin_set_module(uuid, text, boolean, text)'::regprocedure;
begin
  perform private.patch_once('private.staff_parts()'::regprocedure, $l$']$l$, $l$', 'goals']$l$);
  perform private.patch_once('private.staff_part_on(public.organisations, text)'::regprocedure,
    $l$    when 'equipment' then p_org.equipment_enabled$l$,
    $l$    when 'equipment' then p_org.equipment_enabled
    when 'goals' then p_org.goals_enabled -- 5.1a$l$);
  perform private.patch_once('private.section_off_org_ids(text[])'::regprocedure,
    $l$      or (not (o.equipment_enabled and o.people_enabled) and 'equipment' = any (p_sections))$l$,
    $l$      or (not (o.equipment_enabled and o.people_enabled) and 'equipment' = any (p_sections))
      or (not (o.goals_enabled and o.people_enabled) and 'goals' = any (p_sections)) /* 5.1a */$l$);
  perform private.patch_once('private.areas_off_message(uuid, text[])'::regprocedure,
    $l$when 'equipment' then 'Equipment is' $l$,
    $l$when 'goals' then 'Goals are' when 'equipment' then 'Equipment is' $l$);
  perform private.patch_once('private.areas_off_message(uuid, text[])'::regprocedure,
    $l$when 'equipment' then 'it' $l$,
    $l$when 'goals' then 'them' when 'equipment' then 'it' $l$);
  perform private.patch_once(v_set,
    $l$when 'checklists' then v_org.checklists_enabled $l$,
    $l$when 'goals' then v_org.goals_enabled when 'checklists' then v_org.checklists_enabled $l$);
  perform private.patch_once(v_set,
    $l$      staff_parts_used = case$l$,
    $l$      goals_enabled = case when p_part = 'goals' then p_enabled else o.goals_enabled end, -- 5.1a
      staff_parts_used = case$l$);
  perform private.patch_once(v_admin,
    $l$when 'documents' then v_org.documents_enabled $l$,
    $l$when 'goals' then v_org.goals_enabled when 'documents' then v_org.documents_enabled $l$);
  perform private.patch_once(v_admin,
    $l$      equipment_enabled = o.equipment_enabled and not (p_module = 'equipment' and not p_enabled),$l$,
    $l$      equipment_enabled = o.equipment_enabled and not (p_module = 'equipment' and not p_enabled),
      goals_enabled = o.goals_enabled and not (p_module = 'goals' and not p_enabled), -- 5.1a$l$);
  perform private.patch_once('private.platform_admin_customer(uuid)'::regprocedure,
    $l$'equipment', v_org.equipment_enabled$l$,
    $l$'equipment', v_org.equipment_enabled, 'goals', v_org.goals_enabled$l$);
end;
$patch$;

-- =============================================================================================
-- 2. Tables
-- =============================================================================================

create table public.goals (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  title text not null
    constraint goals_title_text check (
      title = btrim(title) and char_length(title) between 1 and 150
      and title !~ '[\x01-\x1f\x7f-\x9f<>]' and not private.has_personal_number(title)
    ),
  description text
    constraint goals_description_text check (
      description = btrim(description) and char_length(description) between 1 and 1000
      and description !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]' and not private.has_personal_number(description)
    ),
  due_on date not null,
  -- How far along, as last recorded. Only a manager says it is done.
  progress integer not null default 0
    constraint goals_progress_range check (progress between 0 and 100),
  status text not null
    constraint goals_status_value check (status in ('proposed', 'active', 'done', 'declined', 'dropped')),
  -- True when the person asked for it themselves.
  proposed boolean not null default false,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  closed_by uuid,
  closed_at timestamptz,
  reason text
    constraint goals_reason_text check (
      reason = btrim(reason) and char_length(reason) between 1 and 500
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]' and not private.has_personal_number(reason)
    ),
  updated_at timestamptz not null default now(),
  constraint goals_organisation_id_id_worker_key unique (organisation_id, id, worker_id),
  constraint goals_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint goals_state check (
    (status <> 'declined' or (decided_by is not null and reason is not null))
    and (status not in ('done', 'dropped') or (closed_by is not null and closed_at is not null))
    and (status <> 'dropped' or reason is not null)
  )
);
create index goals_status_idx on public.goals (organisation_id, status, due_on);
create index goals_worker_idx on public.goals (organisation_id, worker_id);
comment on table public.goals is
  'Slice 5.1a: a person''s goals. Never deleted: dropped or turned down with a reason. Written only by the goal functions. Nothing here reaches pay.';

create table public.goal_updates (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  goal_id uuid not null,
  worker_id uuid not null,
  progress integer not null constraint goal_updates_progress_range check (progress between 0 and 100),
  note text
    constraint goal_updates_note_text check (
      note = btrim(note) and char_length(note) between 1 and 500
      and note !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]' and not private.has_personal_number(note)
    ),
  recorded_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  constraint goal_updates_goal_fkey foreign key (organisation_id, goal_id, worker_id)
    references public.goals (organisation_id, id, worker_id)
);
create index goal_updates_goal_idx on public.goal_updates (goal_id, recorded_at desc);
create index goal_updates_worker_idx on public.goal_updates (organisation_id, worker_id);
comment on table public.goal_updates is
  'Slice 5.1a: progress recorded on a goal. Insert-only.';

-- The status only moves forward, whose goal it is never changes, and nobody is recorded as setting,
-- approving or closing their own, whoever writes. Taking back one's own undecided proposal is not that.
create function private.goals_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Goals are never deleted. Drop it with a reason instead.' using errcode = 'MLGL3';
  end if;
  if tg_op = 'INSERT' then
    if new.status not in ('proposed', 'active') or new.proposed <> (new.status = 'proposed') then
      raise exception 'A goal starts as proposed or active.' using errcode = 'MLGL3';
    end if;
    if new.status = 'active'
      and new.worker_id in (select private.identity_worker_ids_for(new.created_by)) then
      raise exception 'Somebody else sets or approves your own goal.' using errcode = 'MLGL4';
    end if;
  else
    if (new.id, new.organisation_id, new.worker_id, new.proposed, new.created_by, new.created_at)
      is distinct from
      (old.id, old.organisation_id, old.worker_id, old.proposed, old.created_by, old.created_at) then
      raise exception 'That can''t change.' using errcode = 'MLGL3';
    end if;
    if old.status not in ('proposed', 'active') then
      raise exception 'This goal is closed. Set a new one.' using errcode = 'MLGL3';
    end if;
    if new.status <> old.status then
      if not (
        (old.status = 'proposed' and new.status in ('active', 'declined', 'dropped'))
        or (old.status = 'active' and new.status in ('done', 'dropped'))
      ) then
        raise exception 'This has moved on. Reload the page.' using errcode = 'MLGL3';
      end if;
      if (new.status in ('active', 'declined')
          and (new.decided_by is null
            or new.worker_id in (select private.identity_worker_ids_for(new.decided_by))))
        or (new.status = 'done'
          and new.worker_id in (select private.identity_worker_ids_for(new.closed_by)))
        or (new.status = 'dropped' and old.status = 'active'
          and new.worker_id in (select private.identity_worker_ids_for(new.closed_by))) then
        raise exception 'Somebody else decides your own goal.' using errcode = 'MLGL4';
      end if;
    end if;
  end if;
  if new.status in ('proposed', 'active') and (tg_op = 'INSERT' or old.status not in ('proposed', 'active')) then
    perform pg_advisory_xact_lock(hashtextextended('goals:' || new.worker_id::text, 0));
    if (select count(*) from public.goals g
        where g.worker_id = new.worker_id and g.status in ('proposed', 'active') and g.id <> new.id) >= 20 then
      raise exception 'A person has at most 20 open goals. Close one first.' using errcode = 'MLGL5';
    end if;
  end if;
  return new;
end;
$$;

create function private.goal_updates_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Progress records are never changed or deleted.' using errcode = 'MLGL3';
end;
$$;

create trigger goals_guard before insert or update on public.goals
  for each row execute function private.goals_guard();
create trigger goals_guard_delete before delete on public.goals
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.goals_guard();
create trigger goals_set_updated_at before update on public.goals
  for each row execute function private.set_updated_at();
create trigger goals_audit after insert or update on public.goals
  for each row execute function private.audit_row_change();

create trigger goal_updates_guard before update on public.goal_updates
  for each row execute function private.goal_updates_guard();
create trigger goal_updates_guard_delete before delete on public.goal_updates
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.goal_updates_guard();
create trigger goal_updates_audit after insert on public.goal_updates
  for each row execute function private.audit_row_change();

alter table public.goals enable always trigger goals_guard;
alter table public.goal_updates enable always trigger goal_updates_guard;

-- =============================================================================================
-- 3. Parts, areas and who reads the tables
-- =============================================================================================

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  -- The person's own proposal and progress go in whatever their role shows.
  ('goals', '{people}', '{people}', 'worker_id', true),
  ('goal_updates', '{people}', '{people}', 'worker_id', true);
insert into private.section_tables (table_name, sections) values
  ('goals', '{goals}'), ('goal_updates', '{goals}');

do $guards$
declare
  t text;
begin
  foreach t in array array['goals', 'goal_updates'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to authenticated, service_role', t);
    execute format('create trigger %I after insert on public.%I referencing new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_ins', t);
    execute format('create trigger %I after update on public.%I referencing old table as old_rows new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_upd', t);
    execute format('create trigger %I after delete on public.%I referencing old table as old_rows
      for each statement when (not private.deleting_company()) execute function private.area_write_guard()',
      t || '_area_del', t);
    execute format('create trigger %I before insert on public.%I
      for each row execute function private.section_new_row_guard(''goals'')', t || '_section_new', t);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
    execute (
      select string_agg(format('alter table public.%I enable always trigger %I;', t, g), ' ')
      from unnest(array[t || '_area_ins', t || '_area_upd', t || '_area_del', t || '_section_new', t || '_no_truncate']) g
    );
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.section_off_org_ids(array[''goals''])))', t || '_section', t);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_area_org_ids(array[''people'']))
      or worker_id in (select private.my_self_worker_ids()))', t || '_area', t);
    execute format('create policy %I on public.%I for select to authenticated using (
      organisation_id in (select private.role_org_ids(array[''owner'', ''hr'']))
      or worker_id in (select private.my_reportee_ids())
      or worker_id in (select private.my_self_worker_ids()))', t || '_select', t);
  end loop;
end;
$guards$;

-- A goal's notice holds its words and what was decided, so it and its change-history row are for the
-- person, the owner and HR only (as letters' notices are): never admins, never a role that hides People.
create policy inbox_items_goals on public.inbox_items as restrictive for select to authenticated using (
  kind <> 'goal'
  or worker_id in (select private.my_worker_ids())
  or worker_id in (select private.my_self_worker_ids())
  or (organisation_id in (select private.role_org_ids(array['owner', 'hr']))
    and organisation_id not in (select private.hidden_area_org_ids(array['people'])))
);
create policy audit_log_goal_notices on public.audit_log as restrictive for select to authenticated using (
  entity <> 'inbox_items'
  or coalesce(after ->> 'kind', before ->> 'kind', '') <> 'goal'
  or (organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'hr']))
    and organisation_id not in (select private.hidden_area_org_ids(array['people'])))
);

-- =============================================================================================
-- 4. Writing, as the person (definers behind invoker wrappers)
-- =============================================================================================

create function private.goals_not_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Goals are kept on screen, not through Lira.' using errcode = 'MLGL0';
  end if;
end;
$$;

-- 'all' (owner, super admin, HR) or 'team' (a line manager), with the part on and People shown.
create function private.goal_scope(p_organisation_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_scope text;
begin
  perform private.goals_not_lira();
  if private.session_uid() is not null and p_organisation_id is not null then
    v_scope := case
      when private.has_role(p_organisation_id, array['owner', 'hr']) then 'all'
      when private.is_line_manager_in(p_organisation_id) then 'team' end;
  end if;
  if v_scope is null then
    raise exception 'Your role can''t do this with goals.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'goals');
  perform private.assert_area_visible(p_organisation_id, 'people');
  return v_scope;
end;
$$;

-- A goal somebody else's manager works on, locked. Another team's reads as not there.
create function private.goal_of_someone(p_organisation_id uuid, p_goal_id uuid)
returns public.goals
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_scope text := private.goal_scope(p_organisation_id);
  v_row public.goals;
begin
  select g.* into v_row from public.goals g
  where g.organisation_id = p_organisation_id and g.id = p_goal_id for update;
  if v_row.id is null or (v_scope <> 'all' and v_row.worker_id not in (select private.my_reportee_ids())) then
    raise exception 'That goal wasn''t found.' using errcode = 'MLGL1';
  end if;
  if v_row.worker_id in (select private.my_identity_worker_ids()) then
    raise exception 'Somebody else decides your own goal.' using errcode = 'MLGL4';
  end if;
  return v_row;
end;
$$;

create function private.goal_check_due(p_organisation_id uuid, p_due_on date)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := private.org_today(p_organisation_id);
begin
  if p_due_on is null or p_due_on < v_today or p_due_on > v_today + 1100 then
    raise exception 'Choose a due date from today, at most 3 years ahead.' using errcode = 'MLGL2';
  end if;
end;
$$;

create function private.goal_tell(p_organisation_id uuid, p_worker_ids uuid[], p_title text, p_body text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.inbox_items (organisation_id, worker_id, kind, title, body, link_path)
  select p_organisation_id, w, 'goal', p_title, p_body, '/m/me/goals' from unnest(p_worker_ids) w
$$;

-- The same goal for one or more people. One's own, people who have left, another team's and anyone
-- with 20 open goals already are counted, not refused.
create function private.set_goal(
  p_organisation_id uuid, p_worker_ids uuid[], p_title text, p_description text, p_due_on date
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_scope text := private.goal_scope(p_organisation_id);
  v_uid uuid := private.session_uid();
  v_mine uuid[] := array(select private.my_identity_worker_ids());
  v_team uuid[] := array(select private.my_reportee_ids());
  v_asked integer := (select count(distinct u) from unnest(p_worker_ids) u);
  v_added uuid[] := '{}';
  r record;
begin
  perform private.goal_check_due(p_organisation_id, p_due_on);
  if nullif(btrim(p_title), '') is null then
    raise exception 'Say what the goal is.' using errcode = 'MLGL2';
  end if;
  if v_asked = 0 then
    raise exception 'Choose at least one person.' using errcode = 'MLGL2';
  end if;
  if v_asked > 500 then
    raise exception 'Set a goal for at most 500 people at a time.' using errcode = 'MLGL5';
  end if;
  for r in
    select w.id from public.workers w
    where w.organisation_id = p_organisation_id and w.id = any (p_worker_ids) and w.status <> 'ended'
      and not (w.id = any (v_mine))
      and (v_scope = 'all' or w.id = any (v_team))
    order by w.id
  loop
    perform pg_advisory_xact_lock(hashtextextended('goals:' || r.id::text, 0));
    continue when (select count(*) from public.goals g
      where g.worker_id = r.id and g.status in ('proposed', 'active')) >= 20;
    insert into public.goals (organisation_id, worker_id, title, description, due_on, status, created_by)
    values (p_organisation_id, r.id, btrim(p_title), nullif(btrim(p_description), ''), p_due_on, 'active', v_uid);
    v_added := v_added || r.id;
  end loop;
  perform private.goal_tell(p_organisation_id, v_added, 'A goal for you',
    btrim(p_title) || '. Due ' || to_char(p_due_on, 'FMDD Mon YYYY') || '.');
  return jsonb_build_object('added', cardinality(v_added), 'skipped', v_asked - cardinality(v_added));
end;
$$;

create function private.propose_goal(p_organisation_id uuid, p_title text, p_description text, p_due_on date)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_id uuid;
begin
  perform private.goals_not_lira();
  -- MLCN1 when the login isn't the employee's own, MLCN2 when they have left.
  v_worker := private.my_worker_in(p_organisation_id);
  perform private.assert_section_on(p_organisation_id, 'goals');
  perform private.goal_check_due(p_organisation_id, p_due_on);
  if nullif(btrim(p_title), '') is null then
    raise exception 'Say what the goal is.' using errcode = 'MLGL2';
  end if;
  -- Turned down or taken back ones count too, so nobody fills the list by asking again and again.
  perform pg_advisory_xact_lock(hashtextextended('goals:' || v_worker::text, 0));
  if (select count(*) from public.goals g
      where g.worker_id = v_worker and g.proposed and g.created_at > now() - interval '1 day') >= 10 then
    raise exception 'You can propose at most 10 goals a day.' using errcode = 'MLGL5';
  end if;
  insert into public.goals (organisation_id, worker_id, title, description, due_on, status, proposed, created_by)
  values (p_organisation_id, v_worker, btrim(p_title), nullif(btrim(p_description), ''), p_due_on,
    'proposed', true, private.session_uid())
  returning id into v_id;
  return v_id;
end;
$$;

create function private.withdraw_goal(p_organisation_id uuid, p_goal_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
begin
  perform private.goals_not_lira();
  v_worker := private.my_worker_in(p_organisation_id);
  perform private.assert_section_on(p_organisation_id, 'goals');
  update public.goals g
  set status = 'dropped', closed_by = private.session_uid(), closed_at = now(), reason = 'Taken back'
  where g.organisation_id = p_organisation_id and g.id = p_goal_id and g.worker_id = v_worker
    and g.status = 'proposed';
  if not found then
    raise exception 'That proposal has been decided or isn''t yours. Reload the page.' using errcode = 'MLGL3';
  end if;
end;
$$;

create function private.edit_goal(
  p_organisation_id uuid, p_goal_id uuid, p_title text, p_description text, p_due_on date
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.goals := private.goal_of_someone(p_organisation_id, p_goal_id);
begin
  if v_row.status not in ('proposed', 'active') then
    raise exception 'This goal is closed. Set a new one.' using errcode = 'MLGL3';
  end if;
  -- A late goal keeps its date; only a new date has to be ahead.
  if p_due_on is distinct from v_row.due_on then
    perform private.goal_check_due(p_organisation_id, p_due_on);
  end if;
  if nullif(btrim(p_title), '') is null then
    raise exception 'Say what the goal is.' using errcode = 'MLGL2';
  end if;
  update public.goals g
  set title = btrim(p_title), description = nullif(btrim(p_description), ''), due_on = p_due_on
  where g.id = v_row.id;
end;
$$;

-- approve or decline a proposal; mark an active goal done; drop a goal. Turning down and dropping say why.
-- p_seen is the goal as the screen showed it: a proposal edited meanwhile isn't approved unseen.
create function private.decide_goal(
  p_organisation_id uuid, p_goal_id uuid, p_step text, p_reason text, p_seen timestamptz
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.goals := private.goal_of_someone(p_organisation_id, p_goal_id);
  v_uid uuid := private.session_uid();
  v_reason text := nullif(btrim(p_reason), '');
begin
  if p_step not in ('approve', 'decline', 'done', 'drop') then
    raise exception 'Choose what to do.' using errcode = 'MLGL2';
  end if;
  if p_step in ('decline', 'drop') and v_reason is null then
    raise exception 'Say why.' using errcode = 'MLGL2';
  end if;
  if (p_step in ('approve', 'decline') and v_row.status <> 'proposed')
    or (p_step = 'done' and v_row.status <> 'active')
    or (p_step = 'drop' and v_row.status not in ('proposed', 'active'))
    or (p_seen is not null and v_row.updated_at <> p_seen) then
    raise exception 'This has moved on. Reload the page.' using errcode = 'MLGL3';
  end if;
  update public.goals g
  set status = case p_step when 'approve' then 'active' when 'decline' then 'declined'
        when 'done' then 'done' else 'dropped' end,
      decided_by = case when p_step in ('approve', 'decline') then v_uid else g.decided_by end,
      decided_at = case when p_step in ('approve', 'decline') then now() else g.decided_at end,
      closed_by = case when p_step in ('done', 'drop') then v_uid end,
      closed_at = case when p_step in ('done', 'drop') then now() end,
      reason = case when p_step in ('decline', 'drop') then v_reason end
  where g.id = v_row.id;
  perform private.goal_tell(p_organisation_id, array[v_row.worker_id],
    case p_step when 'approve' then 'Your goal was approved' when 'decline' then 'Your goal was turned down'
      when 'done' then 'A goal is marked done' else 'A goal was dropped' end,
    v_row.title || case when p_step in ('decline', 'drop') then '. Open it to see why.' else '.' end);
end;
$$;

-- The person records their own; an owner, HR or their line manager may record it for someone who
-- doesn't use the app.
create function private.record_goal_progress(
  p_organisation_id uuid, p_goal_id uuid, p_progress integer, p_note text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.goals;
begin
  perform private.goals_not_lira();
  select g.* into v_row from public.goals g
  where g.organisation_id = p_organisation_id and g.id = p_goal_id
    and g.worker_id in (select private.my_self_worker_ids());
  if v_row.id is not null then
    perform private.my_worker_in(p_organisation_id);
    perform private.assert_section_on(p_organisation_id, 'goals');
    select g.* into v_row from public.goals g where g.id = v_row.id for update;
  else
    v_row := private.goal_of_someone(p_organisation_id, p_goal_id);
  end if;
  if v_row.status <> 'active' then
    raise exception 'Progress goes on an approved goal that is still open.' using errcode = 'MLGL3';
  end if;
  if p_progress is null or p_progress < 0 or p_progress > 100 then
    raise exception 'Progress is from 0 to 100.' using errcode = 'MLGL2';
  end if;
  if (select count(*) from public.goal_updates u
      where u.goal_id = v_row.id and u.recorded_at > now() - interval '1 day') >= 20 then
    raise exception 'A goal takes at most 20 updates a day.' using errcode = 'MLGL5';
  end if;
  insert into public.goal_updates (organisation_id, goal_id, worker_id, progress, note, recorded_by)
  values (p_organisation_id, v_row.id, v_row.worker_id, p_progress, nullif(btrim(p_note), ''), private.session_uid());
  update public.goals g set progress = p_progress where g.id = v_row.id;
end;
$$;

create function public.set_goal(
  p_organisation_id uuid, p_worker_ids uuid[], p_title text, p_due_on date, p_description text default null
)
returns jsonb language sql set search_path = ''
as $$ select private.set_goal(p_organisation_id, p_worker_ids, p_title, p_description, p_due_on) $$;

create function public.propose_goal(p_organisation_id uuid, p_title text, p_due_on date, p_description text default null)
returns uuid language sql set search_path = ''
as $$ select private.propose_goal(p_organisation_id, p_title, p_description, p_due_on) $$;

create function public.withdraw_goal(p_organisation_id uuid, p_goal_id uuid)
returns void language sql set search_path = ''
as $$ select private.withdraw_goal(p_organisation_id, p_goal_id) $$;

create function public.edit_goal(
  p_organisation_id uuid, p_goal_id uuid, p_title text, p_due_on date, p_description text default null
)
returns void language sql set search_path = ''
as $$ select private.edit_goal(p_organisation_id, p_goal_id, p_title, p_description, p_due_on) $$;

create function public.decide_goal(
  p_organisation_id uuid, p_goal_id uuid, p_step text, p_reason text default null,
  p_seen timestamptz default null
)
returns void language sql set search_path = ''
as $$ select private.decide_goal(p_organisation_id, p_goal_id, p_step, p_reason, p_seen) $$;

create function public.record_goal_progress(
  p_organisation_id uuid, p_goal_id uuid, p_progress integer, p_note text default null
)
returns void language sql set search_path = ''
as $$ select private.record_goal_progress(p_organisation_id, p_goal_id, p_progress, p_note) $$;

do $grants$
declare
  v_fn regprocedure;
  v_open constant text[] := array['set_goal', 'propose_goal', 'withdraw_goal', 'edit_goal', 'decide_goal',
    'record_goal_progress'];
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public')
      and (p.proname = any (v_open) or p.proname in ('goal_scope', 'goals_not_lira', 'goal_of_someone',
        'goal_check_due', 'goal_tell', 'goals_guard', 'goal_updates_guard'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_open)
  loop
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
end;
$grants$;

-- =============================================================================================
-- 5. Change history
-- =============================================================================================

insert into private.audit_rules (scope, name, areas, admin_reads, kind, staff_part) values
  ('part', 'goals', '{people}', false, 'people', 'goals'),
  ('part', 'goal_updates', '{people}', false, 'people', 'goals');

drop function private.add_part_to_check(regclass, text);
drop function private.patch_once(regprocedure, text, text);
