-- Slice 5.2: training (docs/PHASE_12_WAVE_5.md "5.2 Training").
--
-- The company's own courses, who is assigned to each, due dates and who finished. No course content:
-- a course may hold a web link. A worker taps "I've done this"; a manager confirms. A course may add a
-- certificate (L2.16) with an expiry date when it is confirmed. Off for every company until an owner or
-- an admin turns Training on, one more part of the staff file (set_staff_part, slice 2.1).
--
-- Who: owner, super admin and HR keep courses and see and confirm everyone. A line manager sees, assigns,
-- confirms, sends back and cancels for their own team; a course that adds a certificate is confirmed by
-- owner, super admin or HR only (a line manager can't add certificates). The person reads and answers
-- their own. Admins, Finance, ops managers, Metalira support and Lira: none. Nobody confirms, sends back
-- or cancels their own, for any writer (trigger). Nothing here touches pay.
--
-- Error codes: MLTN0 never through Lira; MLTN1 a course or an assignment that isn't there or isn't in use;
-- MLTN2 something entered that can't be used; MLTN3 the step doesn't follow from where it is, and history
-- is never deleted; MLTN4 one's own; MLTN5 the limits.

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
    replace(v_def, '''equipment''::text', '''equipment''::text, ''training''::text'));
end;
$$;

-- =============================================================================================
-- 1. The switch
-- =============================================================================================

alter table public.organisations add column training_enabled boolean not null default false;
comment on column public.organisations.training_enabled is
  'Slice 5.2: Training. Off until an owner or an admin turns it on (set_staff_part). Off deletes nothing.';

select private.add_part_to_check('public.organisations', 'organisations_staff_parts_used_value');
select private.add_part_to_check('public.organisations', 'organisations_modules_locked_value');
select private.add_part_to_check('private.section_tables', 'section_tables_sections_check');

do $patch$
declare
  v_set constant regprocedure := 'private.set_staff_part(uuid, text, boolean)'::regprocedure;
  v_admin constant regprocedure := 'private.platform_admin_set_module(uuid, text, boolean, text)'::regprocedure;
begin
  perform private.patch_once('private.staff_parts()'::regprocedure,
    $l$'equipment']$l$, $l$'equipment', 'training']$l$);
  perform private.patch_once('private.staff_part_on(public.organisations, text)'::regprocedure,
    $l$    when 'equipment' then p_org.equipment_enabled$l$,
    $l$    when 'equipment' then p_org.equipment_enabled
    when 'training' then p_org.training_enabled -- 5.2$l$);
  perform private.patch_once('private.section_off_org_ids(text[])'::regprocedure,
    $l$      or (not (o.equipment_enabled and o.people_enabled) and 'equipment' = any (p_sections))$l$,
    $l$      or (not (o.equipment_enabled and o.people_enabled) and 'equipment' = any (p_sections))
      or (not (o.training_enabled and o.people_enabled) and 'training' = any (p_sections)) /* 5.2 */$l$);
  perform private.patch_once('private.areas_off_message(uuid, text[])'::regprocedure,
    $l$case p_areas[1] when 'equipment' then 'Equipment is' $l$,
    $l$case p_areas[1] when 'training' then 'Training is' when 'equipment' then 'Equipment is' $l$);
  perform private.patch_once('private.areas_off_message(uuid, text[])'::regprocedure,
    $l$|| case p_areas[1] when 'equipment' then 'it' $l$,
    $l$|| case p_areas[1] when 'training' then 'it' when 'equipment' then 'it' $l$);
  perform private.patch_once(v_set,
    $l$when 'checklists' then v_org.checklists_enabled $l$,
    $l$when 'training' then v_org.training_enabled when 'checklists' then v_org.checklists_enabled $l$);
  perform private.patch_once(v_set,
    $l$      staff_parts_used = case$l$,
    $l$      training_enabled = case when p_part = 'training' then p_enabled else o.training_enabled end, -- 5.2
      staff_parts_used = case$l$);
  perform private.patch_once(v_admin,
    $l$when 'documents' then v_org.documents_enabled $l$,
    $l$when 'training' then v_org.training_enabled when 'documents' then v_org.documents_enabled $l$);
  perform private.patch_once(v_admin,
    $l$      equipment_enabled = o.equipment_enabled and not (p_module = 'equipment' and not p_enabled),$l$,
    $l$      equipment_enabled = o.equipment_enabled and not (p_module = 'equipment' and not p_enabled),
      training_enabled = o.training_enabled and not (p_module = 'training' and not p_enabled), -- 5.2$l$);
  perform private.patch_once('private.platform_admin_customer(uuid)'::regprocedure,
    $l$'equipment', v_org.equipment_enabled$l$,
    $l$'equipment', v_org.equipment_enabled, 'training', v_org.training_enabled$l$);
end;
$patch$;

-- =============================================================================================
-- 2. Tables
-- =============================================================================================

create table public.training_courses (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null
    constraint training_courses_name_text check (
      name = btrim(name)
      and char_length(name) between 1 and 100
      and name !~ '[\x01-\x1f\x7f-\x9f<>]'
      and name !~* '(://|www\.)'
      and not private.has_personal_number(name)
    ),
  description text
    constraint training_courses_description_text check (
      description = btrim(description)
      and char_length(description) between 1 and 1000
      and description !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]'
      and not private.has_personal_number(description)
    ),
  -- A web page to read or watch. https only, no user name in the address.
  link text
    constraint training_courses_link_https check (
      char_length(link) <= 500 and link ~ '^https://[^\s/?#@"''<>\\]+([/?#][^\s"''<>\\]*)?$'
    ),
  -- Confirming the course adds this certificate, valid this many months (null: it doesn't expire).
  certificate_type_id uuid,
  valid_months integer
    constraint training_courses_valid_months_range check (valid_months between 1 and 120),
  status text not null default 'active'
    constraint training_courses_status_value check (status in ('active', 'archived')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint training_courses_organisation_id_id_key unique (organisation_id, id),
  constraint training_courses_certificate_fkey foreign key (organisation_id, certificate_type_id)
    references public.certificate_types (organisation_id, id),
  constraint training_courses_months_need_certificate check (
    valid_months is null or certificate_type_id is not null
  )
);
create unique index training_courses_name_key
  on public.training_courses (organisation_id, lower(name)) where status = 'active';
comment on table public.training_courses is
  'Slice 5.2: the company''s own courses. Written by save_training_course and set_training_course_status. Archived, never deleted.';

create table public.training_assignments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  course_id uuid not null,
  worker_id uuid not null,
  due_on date,
  status text not null default 'assigned'
    constraint training_assignments_status_value check (
      status in ('assigned', 'waiting', 'completed', 'cancelled')
    ),
  assigned_by uuid not null,
  assigned_at timestamptz not null default now(),
  -- "I've done this": when, and what they wrote.
  said_done_at timestamptz,
  note text
    constraint training_assignments_note_text check (
      note = btrim(note) and char_length(note) between 1 and 500
      and note !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]' and not private.has_personal_number(note)
    ),
  sent_back_reason text
    constraint training_assignments_sent_back_text check (
      sent_back_reason = btrim(sent_back_reason) and char_length(sent_back_reason) between 1 and 500
      and sent_back_reason !~ '[\x01-\x1f\x7f-\x9f<>]' and not private.has_personal_number(sent_back_reason)
    ),
  completed_on date,
  confirmed_by uuid,
  confirmed_at timestamptz,
  certificate_id uuid,
  cancelled_by uuid,
  cancelled_at timestamptz,
  cancel_reason text
    constraint training_assignments_cancel_text check (
      cancel_reason = btrim(cancel_reason) and char_length(cancel_reason) between 1 and 500
      and cancel_reason !~ '[\x01-\x1f\x7f-\x9f<>]' and not private.has_personal_number(cancel_reason)
    ),
  updated_at timestamptz not null default now(),
  constraint training_assignments_organisation_id_id_key unique (organisation_id, id),
  constraint training_assignments_course_fkey foreign key (organisation_id, course_id)
    references public.training_courses (organisation_id, id),
  constraint training_assignments_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint training_assignments_certificate_fkey foreign key (organisation_id, certificate_id)
    references public.worker_certificates (organisation_id, id),
  constraint training_assignments_state check (
    (status <> 'completed' or (completed_on is not null and confirmed_by is not null and confirmed_at is not null))
    and (status <> 'cancelled' or (cancelled_by is not null and cancelled_at is not null and cancel_reason is not null))
    and (status <> 'waiting' or said_done_at is not null)
  )
);
create unique index training_assignments_one_open
  on public.training_assignments (course_id, worker_id) where status in ('assigned', 'waiting');
create index training_assignments_course_idx
  on public.training_assignments (organisation_id, course_id, status);
create index training_assignments_worker_idx
  on public.training_assignments (organisation_id, worker_id);
comment on table public.training_assignments is
  'Slice 5.2: who is on which course. Never deleted: cancelled with a reason. Written only by the training functions.';

create function private.training_courses_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Courses are never deleted. Archive the course instead.' using errcode = 'MLTN3';
  end if;
  if tg_op = 'UPDATE' and (new.id, new.organisation_id, new.created_by, new.created_at)
    is distinct from (old.id, old.organisation_id, old.created_by, old.created_at) then
    raise exception 'That can''t change.' using errcode = 'MLTN3';
  end if;
  if new.status = 'active' and (tg_op = 'INSERT' or old.status <> 'active') then
    perform pg_advisory_xact_lock(hashtextextended('training_courses:' || new.organisation_id::text, 0));
    if (select count(*) from public.training_courses c
        where c.organisation_id = new.organisation_id and c.status = 'active' and c.id <> new.id) >= 200 then
      raise exception 'A company keeps at most 200 courses. Archive one first.' using errcode = 'MLTN5';
    end if;
  end if;
  return new;
end;
$$;

-- Who is on what never changes; the status only moves forward (or back from "waiting", sent back); and
-- nobody is recorded as confirming or cancelling their own, whoever writes.
create function private.training_assignments_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Training records are never deleted. Cancel it with a reason instead.' using errcode = 'MLTN3';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'assigned' then
      raise exception 'A course starts as assigned.' using errcode = 'MLTN3';
    end if;
    return new;
  end if;
  if (new.id, new.organisation_id, new.course_id, new.worker_id, new.assigned_by, new.assigned_at, new.due_on)
    is distinct from
    (old.id, old.organisation_id, old.course_id, old.worker_id, old.assigned_by, old.assigned_at, old.due_on) then
    raise exception 'That can''t change. Cancel it and assign the course again.' using errcode = 'MLTN3';
  end if;
  if not (
    (old.status = 'assigned' and new.status in ('waiting', 'completed', 'cancelled'))
    or (old.status = 'waiting' and new.status in ('assigned', 'completed', 'cancelled'))
    or (old.status = 'completed' and new.status = 'cancelled')
  ) then
    raise exception 'This has moved on. Reload the page.' using errcode = 'MLTN3';
  end if;
  if (new.status = 'completed' and new.worker_id in (select private.identity_worker_ids_for(new.confirmed_by)))
    or (new.status = 'cancelled' and new.worker_id in (select private.identity_worker_ids_for(new.cancelled_by))) then
    raise exception 'Somebody else decides your own training.' using errcode = 'MLTN4';
  end if;
  return new;
end;
$$;

create trigger training_courses_guard before insert or update on public.training_courses
  for each row execute function private.training_courses_guard();
create trigger training_courses_guard_delete before delete on public.training_courses
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.training_courses_guard();
create trigger training_courses_set_updated_at before update on public.training_courses
  for each row execute function private.set_updated_at();
create trigger training_courses_audit after insert or update on public.training_courses
  for each row execute function private.audit_row_change();

create trigger training_assignments_guard before insert or update on public.training_assignments
  for each row execute function private.training_assignments_guard();
create trigger training_assignments_guard_delete before delete on public.training_assignments
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.training_assignments_guard();
create trigger training_assignments_set_updated_at before update on public.training_assignments
  for each row execute function private.set_updated_at();
create trigger training_assignments_audit after insert or update on public.training_assignments
  for each row execute function private.audit_row_change();

alter table public.training_courses enable always trigger training_courses_guard;
alter table public.training_assignments enable always trigger training_assignments_guard;

-- =============================================================================================
-- 3. Parts, areas and who reads the tables
-- =============================================================================================

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('training_courses', '{people}', '{people}', null, false),
  -- The person's own "I've done this" goes in whatever their role shows.
  ('training_assignments', '{people}', '{people}', 'worker_id', true);
insert into private.section_tables (table_name, sections) values
  ('training_courses', '{training}'), ('training_assignments', '{training}');

do $guards$
declare
  t text;
begin
  foreach t in array array['training_courses', 'training_assignments'] loop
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
      for each row execute function private.section_new_row_guard(''training'')', t || '_section_new', t);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
    execute (
      select string_agg(format('alter table public.%I enable always trigger %I;', t, g), ' ')
      from unnest(array[t || '_area_ins', t || '_area_upd', t || '_area_del', t || '_section_new', t || '_no_truncate']) g
    );
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.section_off_org_ids(array[''training''])))', t || '_section', t);
  end loop;
end;
$guards$;

-- The person's own stay readable when their role hides People.
create policy training_assignments_area on public.training_assignments as restrictive for select to authenticated
  using (
    organisation_id not in (select private.hidden_area_org_ids(array['people']))
    or worker_id in (select private.my_self_worker_ids())
  );
create policy training_assignments_select on public.training_assignments for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'hr']))
    or worker_id in (select private.my_reportee_ids())
    or worker_id in (select private.my_self_worker_ids())
  );
-- A course is company information every member may read: its name is on each person's own list.
create policy training_courses_area on public.training_courses as restrictive for select to authenticated
  using (
    organisation_id not in (select private.hidden_area_org_ids(array['people']))
    or id in (select a.course_id from public.training_assignments a
      where a.worker_id in (select private.my_self_worker_ids()))
  );
create policy training_courses_select on public.training_courses for select to authenticated
  using (organisation_id in (select private.user_org_ids()));

-- =============================================================================================
-- 4. Writing, as the person (definers behind invoker wrappers)
-- =============================================================================================

create function private.training_not_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Training is kept on screen, not through Lira.' using errcode = 'MLTN0';
  end if;
end;
$$;

-- 'all' (owner, super admin, HR) or 'team' (a line manager), with the part on and People shown.
create function private.training_scope(p_organisation_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_scope text;
begin
  perform private.training_not_lira();
  if private.session_uid() is not null and p_organisation_id is not null then
    v_scope := case
      when private.has_role(p_organisation_id, array['owner', 'hr']) then 'all'
      when private.is_line_manager_in(p_organisation_id) then 'team' end;
  end if;
  if v_scope is null then
    raise exception 'Your role can''t do this with training.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'training');
  perform private.assert_area_visible(p_organisation_id, 'people');
  return v_scope;
end;
$$;

create function private.save_training_course(
  p_organisation_id uuid, p_course_id uuid, p_name text, p_description text, p_link text,
  p_certificate_type_id uuid, p_valid_months integer
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if private.training_scope(p_organisation_id) <> 'all' then
    raise exception 'Only an owner or HR keeps the courses.' using errcode = '42501';
  end if;
  if p_certificate_type_id is not null and not exists (
    select 1 from public.certificate_types t
    where t.organisation_id = p_organisation_id and t.id = p_certificate_type_id
      and t.status = 'active' and not t.needs_number and not t.needs_file
  ) then
    raise exception 'Choose a certificate that needs no number and no copy.' using errcode = 'MLTN2';
  end if;
  if exists (select 1 from public.training_courses c
    where c.organisation_id = p_organisation_id and c.status = 'active'
      and lower(c.name) = lower(btrim(p_name)) and c.id is distinct from p_course_id) then
    raise exception 'There is already a course with that name.' using errcode = 'MLTN2';
  end if;
  if p_course_id is null then
    insert into public.training_courses (organisation_id, name, description, link, certificate_type_id, valid_months, created_by)
    values (p_organisation_id, btrim(p_name), nullif(btrim(p_description), ''), nullif(btrim(p_link), ''),
      p_certificate_type_id, p_valid_months, private.session_uid())
    returning id into v_id;
  else
    update public.training_courses c
    set name = btrim(p_name), description = nullif(btrim(p_description), ''), link = nullif(btrim(p_link), ''),
        certificate_type_id = p_certificate_type_id, valid_months = p_valid_months
    where c.organisation_id = p_organisation_id and c.id = p_course_id
    returning c.id into v_id;
    if v_id is null then
      raise exception 'That course wasn''t found.' using errcode = 'MLTN1';
    end if;
  end if;
  return v_id;
end;
$$;

create function private.set_training_course_status(p_organisation_id uuid, p_course_id uuid, p_active boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if private.training_scope(p_organisation_id) <> 'all' then
    raise exception 'Only an owner or HR keeps the courses.' using errcode = '42501';
  end if;
  update public.training_courses c set status = case when p_active then 'active' else 'archived' end
  where c.organisation_id = p_organisation_id and c.id = p_course_id;
  if not found then
    raise exception 'That course wasn''t found.' using errcode = 'MLTN1';
  end if;
end;
$$;

-- People who have left, aren't in the caller's team, or are on the course already are counted, not refused.
create function private.assign_training(p_organisation_id uuid, p_course_id uuid, p_worker_ids uuid[], p_due_on date)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_scope text := private.training_scope(p_organisation_id);
  v_course public.training_courses;
  v_today date;
  v_asked integer;
  v_done integer;
begin
  select c.* into v_course from public.training_courses c
  where c.organisation_id = p_organisation_id and c.id = p_course_id and c.status = 'active'
  for share;
  if v_course.id is null then
    raise exception 'That course isn''t in use.' using errcode = 'MLTN1';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_due_on < v_today or p_due_on > v_today + 1100 then
    raise exception 'Choose a due date from today, at most 3 years ahead.' using errcode = 'MLTN2';
  end if;
  v_asked := (select count(distinct u) from unnest(p_worker_ids) u);
  if v_asked = 0 then
    raise exception 'Choose at least one person.' using errcode = 'MLTN2';
  end if;
  if v_asked > 5000 then
    raise exception 'Assign at most 5,000 people at a time.' using errcode = 'MLTN5';
  end if;
  with added as (
    insert into public.training_assignments (organisation_id, course_id, worker_id, due_on, assigned_by)
    select p_organisation_id, v_course.id, w.id, p_due_on, private.session_uid()
    from public.workers w
    where w.organisation_id = p_organisation_id and w.id = any (p_worker_ids) and w.status <> 'ended'
      and (v_scope = 'all' or w.id in (select private.my_reportee_ids()))
    order by w.id
    on conflict (course_id, worker_id) where status in ('assigned', 'waiting') do nothing
    returning worker_id
  ), told as (
    insert into public.inbox_items (organisation_id, worker_id, kind, title, body, link_path)
    select p_organisation_id, a.worker_id, 'training', 'A course for you',
      v_course.name || coalesce('. Due ' || to_char(p_due_on, 'FMDD Mon YYYY'), '') || '.', '/m/me/training'
    from added a
    returning 1
  )
  select count(*) into v_done from added;
  return jsonb_build_object('assigned', v_done, 'skipped', v_asked - v_done);
end;
$$;

create function private.training_said_done(p_organisation_id uuid, p_assignment_id uuid, p_note text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
begin
  perform private.training_not_lira();
  -- First who is asking, so that somebody outside the company learns nothing about it.
  -- MLCN1 when the login isn't the employee's own, MLCN2 when they have left.
  v_worker := private.my_worker_in(p_organisation_id);
  perform private.assert_section_on(p_organisation_id, 'training');
  update public.training_assignments a
  set status = 'waiting', said_done_at = now(), note = nullif(btrim(p_note), ''), sent_back_reason = null
  where a.organisation_id = p_organisation_id and a.id = p_assignment_id and a.worker_id = v_worker
    and a.status = 'assigned';
  if not found and not exists (
    select 1 from public.training_assignments a
    where a.organisation_id = p_organisation_id and a.id = p_assignment_id and a.worker_id = v_worker
      and a.status in ('waiting', 'completed')
  ) then
    raise exception 'That course isn''t on your list any more.' using errcode = 'MLTN1';
  end if;
end;
$$;

-- Confirms up to 500 at once. One's own, another team's, a course whose certificate only HR adds, and
-- anything already decided are counted, not refused.
create function private.confirm_training(p_organisation_id uuid, p_assignment_ids uuid[], p_completed_on date)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_scope text := private.training_scope(p_organisation_id);
  v_uid uuid := private.session_uid();
  v_mine uuid[] := array(select private.my_identity_worker_ids());
  v_team uuid[] := array(select private.my_reportee_ids());
  v_today date := private.org_today(p_organisation_id);
  r record;
  v_on date;
  v_expires date;
  v_certificate uuid;
  v_type public.certificate_types;
  v_active public.worker_certificates;
  v_done integer := 0;
  v_own integer := 0;
  v_not_yours integer := 0;
  v_needs_hr integer := 0;
  v_moved integer := 0;
  v_added integer := 0;
  v_kept integer := 0;
begin
  if p_completed_on > v_today or p_completed_on < v_today - 3653 then
    raise exception 'The date they finished can''t be in the future.' using errcode = 'MLTN2';
  end if;
  if coalesce(cardinality(p_assignment_ids), 0) = 0 then
    raise exception 'Choose at least one person.' using errcode = 'MLTN2';
  end if;
  if cardinality(p_assignment_ids) > 500 then
    raise exception 'Confirm at most 500 at a time.' using errcode = 'MLTN5';
  end if;
  for r in
    select a.id, a.worker_id, a.status, a.said_done_at, c.certificate_type_id, c.valid_months, w.status as worker_status
    from public.training_assignments a
    join public.training_courses c on c.id = a.course_id
    join public.workers w on w.id = a.worker_id
    where a.organisation_id = p_organisation_id and a.id = any (p_assignment_ids)
    order by a.worker_id, a.id
    for update of a
  loop
    if v_scope <> 'all' and not (r.worker_id = any (v_team)) then
      v_not_yours := v_not_yours + 1;
      continue;
    end if;
    if r.worker_id = any (v_mine) then
      v_own := v_own + 1;
      continue;
    end if;
    if r.status not in ('assigned', 'waiting') or r.worker_status = 'ended' then
      v_moved := v_moved + 1;
      continue;
    end if;
    v_on := coalesce(p_completed_on, (r.said_done_at at time zone
      (select o.timezone from public.organisations o where o.id = p_organisation_id))::date, v_today);
    v_certificate := null;
    if r.certificate_type_id is not null then
      if v_scope <> 'all' then
        v_needs_hr := v_needs_hr + 1;
        continue;
      end if;
      select t.* into v_type from public.certificate_types t
      where t.organisation_id = p_organisation_id and t.id = r.certificate_type_id;
      if v_type.status <> 'active' or v_type.needs_number or v_type.needs_file then
        raise exception 'This course''s certificate now needs a number or a copy, or is archived. Change the course first.'
          using errcode = 'MLTN2';
      end if;
      v_expires := (v_on + make_interval(months => r.valid_months))::date;
      perform pg_advisory_xact_lock(hashtextextended('worker_certificates:' || r.worker_id::text, 0));
      select c.* into v_active from public.worker_certificates c
      where c.organisation_id = p_organisation_id and c.worker_id = r.worker_id
        and c.certificate_type_id = r.certificate_type_id and c.status = 'active';
      -- A certificate that lasts as long or longer is left as it is.
      if v_active.id is not null and (v_active.expires_on is null or v_active.expires_on >= v_expires) then
        v_kept := v_kept + 1;
      else
        v_certificate := gen_random_uuid();
        update public.worker_certificates c
        set status = 'replaced', replaced_by = v_certificate, ended_at = now(), ended_by = v_uid
        where c.id = v_active.id;
        insert into public.worker_certificates (
          id, organisation_id, worker_id, certificate_type_id, issued_on, expires_on, source, status, created_by
        ) values (
          v_certificate, p_organisation_id, r.worker_id, r.certificate_type_id, v_on, v_expires,
          'manager', 'active', v_uid
        );
        v_added := v_added + 1;
      end if;
    end if;
    update public.training_assignments a
    set status = 'completed', completed_on = v_on, confirmed_by = v_uid, confirmed_at = now(),
        certificate_id = v_certificate, sent_back_reason = null
    where a.id = r.id;
    v_done := v_done + 1;
  end loop;
  return jsonb_build_object('done', v_done, 'own', v_own, 'not_yours', v_not_yours, 'needs_hr', v_needs_hr,
    'moved_on', v_moved, 'certificates_added', v_added, 'certificates_kept', v_kept);
end;
$$;

-- "Send back" (waiting, to assigned) or "Cancel" (p_cancel), each with a reason the person reads.
create function private.refuse_training(p_organisation_id uuid, p_assignment_id uuid, p_reason text, p_cancel boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_scope text := private.training_scope(p_organisation_id);
  v_row public.training_assignments;
  v_name text;
begin
  if nullif(btrim(p_reason), '') is null then
    raise exception 'Say why.' using errcode = 'MLTN2';
  end if;
  select a.* into v_row from public.training_assignments a
  where a.organisation_id = p_organisation_id and a.id = p_assignment_id for update;
  if v_row.id is null or (v_scope <> 'all' and v_row.worker_id not in (select private.my_reportee_ids())) then
    raise exception 'That wasn''t found.' using errcode = 'MLTN1';
  end if;
  if v_row.worker_id in (select private.my_identity_worker_ids()) then
    raise exception 'Somebody else decides your own training.' using errcode = 'MLTN4';
  end if;
  -- A finished one is struck out by an owner or HR only.
  if (not p_cancel and v_row.status <> 'waiting') or v_row.status = 'cancelled'
    or (v_row.status = 'completed' and v_scope <> 'all') then
    raise exception 'This has moved on. Reload the page.' using errcode = 'MLTN3';
  end if;
  if p_cancel then
    update public.training_assignments a
    set status = 'cancelled', cancelled_by = private.session_uid(), cancelled_at = now(), cancel_reason = btrim(p_reason)
    where a.id = v_row.id;
    -- A certificate this course added goes with it. One it replaced stays replaced (rule 4: a
    -- certificate only moves forward), so it has to be added again if it still counts.
    if v_row.certificate_id is not null then
      perform pg_advisory_xact_lock(hashtextextended('worker_certificates:' || v_row.worker_id::text, 0));
      update public.worker_certificates c
      set status = 'removed', ended_at = now(), ended_by = private.session_uid(),
        removed_reason = translate(regexp_replace(btrim(p_reason), '[[:cntrl:]]+', ' ', 'g'), '<>', '()')
      where c.organisation_id = p_organisation_id and c.id = v_row.certificate_id and c.status = 'active';
    end if;
  else
    update public.training_assignments a
    set status = 'assigned', said_done_at = null, sent_back_reason = btrim(p_reason)
    where a.id = v_row.id;
    select c.name into v_name from public.training_courses c where c.id = v_row.course_id;
    insert into public.inbox_items (organisation_id, worker_id, kind, title, body, link_path)
    values (p_organisation_id, v_row.worker_id, 'training', 'A course was sent back to you',
      v_name || '. Open it to see why.', '/m/me/training');
  end if;
end;
$$;

-- Counts for the course list: the rows the reader's policy shows; people who left are not counted.
-- A definer because a line manager reads their team's records only through functions.
create function private.training_counts(p_organisation_id uuid)
returns table (course_id uuid, open integer, waiting integer, late integer, done integer)
language sql
stable
security definer
set search_path = ''
as $$
  with me as materialized (
    select p_organisation_id in (select private.role_org_ids(array['owner', 'hr'])) as everyone,
      array(select private.my_reportee_ids()) as team,
      (select (now() at time zone o.timezone)::date from public.organisations o where o.id = p_organisation_id) as today
    where not private.section_off(p_organisation_id, 'training')
      and p_organisation_id not in (select private.hidden_area_org_ids(array['people']))
  )
  select a.course_id,
    (count(*) filter (where a.status = 'assigned'))::integer,
    (count(*) filter (where a.status = 'waiting'))::integer,
    (count(*) filter (where a.status = 'assigned' and a.due_on < me.today))::integer,
    (count(*) filter (where a.status = 'completed'))::integer
  from me
  join public.training_assignments a on a.organisation_id = p_organisation_id
    and (me.everyone or a.worker_id = any (me.team))
  join public.workers w on w.id = a.worker_id and w.status <> 'ended'
  group by a.course_id
$$;

create function public.training_counts(p_organisation_id uuid)
returns table (course_id uuid, open integer, waiting integer, late integer, done integer)
language sql
stable
set search_path = ''
as $$ select * from private.training_counts(p_organisation_id) $$;

create function public.save_training_course(
  p_organisation_id uuid, p_name text, p_course_id uuid default null, p_description text default null,
  p_link text default null, p_certificate_type_id uuid default null, p_valid_months integer default null
)
returns uuid language sql set search_path = ''
as $$ select private.save_training_course(p_organisation_id, p_course_id, p_name, p_description, p_link, p_certificate_type_id, p_valid_months) $$;

create function public.set_training_course_status(p_organisation_id uuid, p_course_id uuid, p_active boolean)
returns void language sql set search_path = ''
as $$ select private.set_training_course_status(p_organisation_id, p_course_id, p_active) $$;

create function public.assign_training(
  p_organisation_id uuid, p_course_id uuid, p_worker_ids uuid[], p_due_on date default null
)
returns jsonb language sql set search_path = ''
as $$ select private.assign_training(p_organisation_id, p_course_id, p_worker_ids, p_due_on) $$;

create function public.training_said_done(p_organisation_id uuid, p_assignment_id uuid, p_note text default null)
returns void language sql set search_path = ''
as $$ select private.training_said_done(p_organisation_id, p_assignment_id, p_note) $$;

create function public.confirm_training(
  p_organisation_id uuid, p_assignment_ids uuid[], p_completed_on date default null
)
returns jsonb language sql set search_path = ''
as $$ select private.confirm_training(p_organisation_id, p_assignment_ids, p_completed_on) $$;

create function public.refuse_training(p_organisation_id uuid, p_assignment_id uuid, p_reason text, p_cancel boolean)
returns void language sql set search_path = ''
as $$ select private.refuse_training(p_organisation_id, p_assignment_id, p_reason, p_cancel) $$;

do $grants$
declare
  v_fn regprocedure;
  v_open constant text[] := array['save_training_course', 'set_training_course_status', 'assign_training',
    'training_said_done', 'confirm_training', 'refuse_training', 'training_counts'];
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public')
      and (p.proname = any (v_open) or p.proname in ('training_scope', 'training_not_lira',
        'training_courses_guard', 'training_assignments_guard'))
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
  ('part', 'training_courses', '{people}', false, 'people', 'training'),
  ('part', 'training_assignments', '{people}', false, 'people', 'training');

drop function private.add_part_to_check(regclass, text);
drop function private.patch_once(regprocedure, text, text);
