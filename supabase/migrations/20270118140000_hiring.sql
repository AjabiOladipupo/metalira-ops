-- Slice 5.4a: openings and applicants (docs/PHASE_12_WAVE_5.md "5.4a Openings and applicants").
--
-- Job openings, the applicants the company adds itself, a CV each, notes, and stages from New to Hired
-- or not. Off for every company until an owner or an admin turns Hiring on, one more part of the staff
-- file (set_staff_part). The public application page is slice 5.4b: an applicant's row already says where
-- it came from (source) and which notice the person was shown.
--
-- Who: owner, super admin and HR only, as for job offers. Admins, Finance, ops managers, line managers,
-- Metalira support and Lira: none. Nobody adds, sees or decides their own application (by email address).
--
-- Only what is needed to shortlist is kept: name, email, phone, a short summary and a CV. No health,
-- religion, age, state of origin, ID, bank or pension numbers, no photos, no talent pool.
--
-- Retention (the owner's lawyer, 26 Dec 2026): an application that didn't succeed is deleted 6 months
-- from the decision, by itself, with its CV and notes; only a live dispute keeps it longer. So nothing
-- about an applicant goes into the activity log: its rows hold ids, stages and dates only, never a name,
-- an address, a number, a note or a file name.
--
-- Error codes: MLHG0 never through Lira; MLHG1 not found or not open for that; MLHG2 something entered
-- that can't be used; MLHG3 the step doesn't follow (or history can't be changed); MLHG4 one's own;
-- MLHG5 a limit.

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
    replace(v_def, '''equipment''::text', '''equipment''::text, ''hiring''::text'));
end;
$$;

-- =============================================================================================
-- 1. The switch
-- =============================================================================================

alter table public.organisations add column hiring_enabled boolean not null default false;
comment on column public.organisations.hiring_enabled is
  'Slice 5.4a: Hiring. Off until an owner or an admin turns it on (set_staff_part). Off deletes nothing; old applications are still deleted on time.';

select private.add_part_to_check('public.organisations', 'organisations_staff_parts_used_value');
select private.add_part_to_check('public.organisations', 'organisations_modules_locked_value');
select private.add_part_to_check('private.section_tables', 'section_tables_sections_check');

-- Each anchor is a short piece that stays as it is when another part is added beside it.
do $patch$
declare
  v_set constant regprocedure := 'private.set_staff_part(uuid, text, boolean)'::regprocedure;
  v_admin constant regprocedure := 'private.platform_admin_set_module(uuid, text, boolean, text)'::regprocedure;
begin
  perform private.patch_once('private.staff_parts()'::regprocedure,
    $l$'equipment'$l$, $l$'equipment', 'hiring'$l$);
  perform private.patch_once('private.staff_part_on(public.organisations, text)'::regprocedure,
    $l$    when 'equipment' then p_org.equipment_enabled$l$,
    $l$    when 'equipment' then p_org.equipment_enabled
    when 'hiring' then p_org.hiring_enabled -- 5.4a$l$);
  perform private.patch_once('private.section_off_org_ids(text[])'::regprocedure,
    $l$      or (not (o.equipment_enabled and o.people_enabled) and 'equipment' = any (p_sections))$l$,
    $l$      or (not (o.equipment_enabled and o.people_enabled) and 'equipment' = any (p_sections))
      or (not (o.hiring_enabled and o.people_enabled) and 'hiring' = any (p_sections)) /* 5.4a */$l$);
  perform private.patch_once('private.areas_off_message(uuid, text[])'::regprocedure,
    $l$when 'equipment' then 'Equipment is' $l$,
    $l$when 'hiring' then 'Hiring is' when 'equipment' then 'Equipment is' $l$);
  perform private.patch_once('private.areas_off_message(uuid, text[])'::regprocedure,
    $l$when 'equipment' then 'it' $l$,
    $l$when 'hiring' then 'it' when 'equipment' then 'it' $l$);
  perform private.patch_once(v_set,
    $l$when 'checklists' then v_org.checklists_enabled $l$,
    $l$when 'hiring' then v_org.hiring_enabled when 'checklists' then v_org.checklists_enabled $l$);
  perform private.patch_once(v_set,
    $l$      staff_parts_used = case$l$,
    $l$      hiring_enabled = case when p_part = 'hiring' then p_enabled else o.hiring_enabled end, -- 5.4a
      staff_parts_used = case$l$);
  perform private.patch_once(v_admin,
    $l$when 'documents' then v_org.documents_enabled $l$,
    $l$when 'hiring' then v_org.hiring_enabled when 'documents' then v_org.documents_enabled $l$);
  perform private.patch_once(v_admin,
    $l$      equipment_enabled = o.equipment_enabled and not (p_module = 'equipment' and not p_enabled),$l$,
    $l$      equipment_enabled = o.equipment_enabled and not (p_module = 'equipment' and not p_enabled),
      hiring_enabled = o.hiring_enabled and not (p_module = 'hiring' and not p_enabled), -- 5.4a$l$);
  perform private.patch_once('private.platform_admin_customer(uuid)'::regprocedure,
    $l$'equipment', v_org.equipment_enabled$l$,
    $l$'equipment', v_org.equipment_enabled, 'hiring', v_org.hiring_enabled$l$);
end;
$patch$;

-- =============================================================================================
-- 2. Tables
-- =============================================================================================

create table public.job_openings (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  title text not null
    constraint job_openings_title_text check (
      private.onboarding_text_ok(title, 100) and title !~* '(://|www\.)' and not private.has_personal_number(title)
    ),
  description text
    constraint job_openings_description_text check (
      description = btrim(description) and char_length(description) between 1 and 4000
      and description !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]' and not private.has_personal_number(description)
    ),
  department_id uuid,
  site_id uuid,
  positions integer not null default 1
    constraint job_openings_positions_range check (positions between 1 and 1000),
  status text not null default 'open'
    constraint job_openings_status_value check (status in ('open', 'closed')),
  closed_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint job_openings_organisation_id_id_key unique (organisation_id, id),
  constraint job_openings_department_fkey foreign key (organisation_id, department_id)
    references public.departments (organisation_id, id),
  constraint job_openings_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id),
  constraint job_openings_closed check ((status = 'closed') = (closed_at is not null))
);
create index job_openings_org_idx on public.job_openings (organisation_id, status, created_at desc);
comment on table public.job_openings is
  'Slice 5.4a: a job a company is hiring for. Written by save_job_opening and set_job_opening_status. Closed, never deleted.';

create table public.job_applicants (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  opening_id uuid not null,
  first_name text not null constraint job_applicants_first_name_text check (
    private.onboarding_text_ok(first_name, 100) and not private.has_personal_number(first_name)),
  last_name text not null constraint job_applicants_last_name_text check (
    private.onboarding_text_ok(last_name, 100) and not private.has_personal_number(last_name)),
  -- The same rule as a job offer's address, so an applicant can always be sent one.
  email text constraint job_applicants_email_format check (
    email = lower(email) and char_length(email) between 6 and 254
    and email ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  phone text constraint job_applicants_phone_format check (phone ~ '^\+?[0-9][0-9 ()-]{5,18}[0-9]$'),
  summary text constraint job_applicants_summary_text check (
    summary = btrim(summary) and char_length(summary) between 1 and 2000
    and summary !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]' and not private.has_personal_number(summary)),
  -- 'public' is slice 5.4b: nobody signed in added it, and it records the notice the person was shown.
  source text not null default 'company'
    constraint job_applicants_source_value check (source in ('company', 'public')),
  notice_version text constraint job_applicants_notice_version_text check (char_length(notice_version) between 1 and 20),
  stage text not null default 'new'
    constraint job_applicants_stage_value check (
      stage in ('new', 'shortlisted', 'interview', 'offer', 'hired', 'not_successful', 'withdrawn')),
  stage_changed_at timestamptz not null default now(),
  -- When it was decided (hired, not successful or withdrawn). The 6 months count from here.
  decided_at timestamptz,
  -- A live dispute: not deleted while this is set.
  held_at timestamptz,
  held_by uuid,
  hold_reason text constraint job_applicants_hold_reason_text check (
    hold_reason = btrim(hold_reason) and char_length(hold_reason) between 1 and 300
    and hold_reason !~ '[\x01-\x1f\x7f-\x9f<>]' and not private.has_personal_number(hold_reason)),
  cv_path text,
  cv_file_name text constraint job_applicants_cv_name_text check (
    char_length(cv_file_name) between 1 and 120 and cv_file_name !~ '[\x01-\x1f\x7f-\x9f<>"\\/]'),
  cv_size_bytes integer constraint job_applicants_cv_size_range check (cv_size_bytes between 1 and 5242880),
  cv_sha256 text constraint job_applicants_cv_sha256_format check (cv_sha256 ~ '^[0-9a-f]{64}$'),
  cv_added_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint job_applicants_organisation_id_id_key unique (organisation_id, id),
  constraint job_applicants_opening_fkey foreign key (organisation_id, opening_id)
    references public.job_openings (organisation_id, id),
  constraint job_applicants_cv_path_key unique (cv_path),
  constraint job_applicants_cv_whole check (
    num_nulls(cv_path, cv_file_name, cv_size_bytes, cv_sha256, cv_added_at) in (0, 5)),
  constraint job_applicants_cv_path_shape check (
    cv_path ~ ('^' || organisation_id::text || '/[0-9a-f-]{36}\.pdf$')),
  constraint job_applicants_contact check (num_nonnulls(email, phone) >= 1),
  constraint job_applicants_source_who check (source = 'public' or created_by is not null),
  constraint job_applicants_decided check ((stage in ('hired', 'not_successful', 'withdrawn')) = (decided_at is not null)),
  constraint job_applicants_held check (num_nulls(held_at, held_by, hold_reason) in (0, 3))
);
create unique index job_applicants_one_an_opening
  on public.job_applicants (opening_id, email) where email is not null;
create index job_applicants_opening_idx on public.job_applicants (organisation_id, opening_id, stage);
create index job_applicants_email_idx on public.job_applicants (email) where email is not null;
create index job_applicants_decided_idx on public.job_applicants (decided_at)
  where stage in ('not_successful', 'withdrawn') and held_at is null;
comment on table public.job_applicants is
  'Slice 5.4a: somebody who applied. Only what is needed to shortlist. Deleted 6 months after an unsuccessful decision (purge_job_applicants), so it is not append-only.';

create table public.job_applicant_notes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  applicant_id uuid not null,
  body text not null constraint job_applicant_notes_body_text check (
    body = btrim(body) and char_length(body) between 1 and 1000
    and body !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]' and not private.has_personal_number(body)),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint job_applicant_notes_organisation_id_id_key unique (organisation_id, id),
  constraint job_applicant_notes_applicant_fkey foreign key (organisation_id, applicant_id)
    references public.job_applicants (organisation_id, id)
);
create index job_applicant_notes_applicant_idx on public.job_applicant_notes (organisation_id, applicant_id, created_at);
comment on table public.job_applicant_notes is
  'Slice 5.4a: notes on an applicant. Added, never changed; deleted with the applicant.';

-- Whether an address belongs to this login: its own, or an employee record it is (or was) linked to.
create function private.is_own_address(p_email text, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_email is not null and p_user_id is not null and (
    exists (select 1 from auth.users u where u.id = p_user_id and lower(u.email) = p_email)
    or exists (
      select 1 from public.workers w
      where w.id in (select private.identity_worker_ids_for(p_user_id)) and lower(w.email) = p_email
    )
  )
$$;

-- The applications that are the reader's own: left out of everything they read.
create function private.my_own_applicant_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with mine as materialized (
    select lower(u.email) as email from auth.users u where u.id = (select auth.uid())
    union
    select lower(w.email) from public.workers w
    where w.id in (select private.my_identity_worker_ids())
  )
  select a.id from public.job_applicants a where a.email in (select m.email from mine m)
$$;

create function private.job_openings_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Openings are never deleted. Close it instead.' using errcode = 'MLHG3';
  end if;
  if tg_op = 'UPDATE' and (new.id, new.organisation_id, new.created_by, new.created_at)
    is distinct from (old.id, old.organisation_id, old.created_by, old.created_at) then
    raise exception 'That can''t change.' using errcode = 'MLHG3';
  end if;
  if new.status = 'open' and (tg_op = 'INSERT' or old.status <> 'open') then
    perform pg_advisory_xact_lock(hashtextextended('job_openings:' || new.organisation_id::text, 0));
    if (select count(*) from public.job_openings o
        where o.organisation_id = new.organisation_id and o.status = 'open' and o.id <> new.id) >= 200 then
      raise exception 'A company keeps at most 200 openings open. Close one first.' using errcode = 'MLHG5';
    end if;
  end if;
  return new;
end;
$$;

-- For any writer: nobody writes their own application, the opening and source never change, and a held
-- application is never deleted.
create function private.job_applicants_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.held_at is not null then
      raise exception 'This application is kept for a dispute. Release it first.' using errcode = 'MLHG3';
    end if;
    if private.is_own_address(old.email, auth.uid()) then
      raise exception 'Somebody else looks after your own application.' using errcode = 'MLHG4';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    if (new.id, new.organisation_id, new.opening_id, new.source, new.notice_version, new.created_by, new.created_at)
      is distinct from
      (old.id, old.organisation_id, old.opening_id, old.source, old.notice_version, old.created_by, old.created_at) then
      raise exception 'That can''t change.' using errcode = 'MLHG3';
    end if;
    if private.is_own_address(old.email, auth.uid()) then
      raise exception 'Somebody else looks after your own application.' using errcode = 'MLHG4';
    end if;
  end if;
  if private.is_own_address(new.email, auth.uid()) then
    raise exception 'Somebody else looks after your own application.' using errcode = 'MLHG4';
  end if;
  return new;
end;
$$;

create function private.job_applicant_notes_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'A note can''t be changed. Add another.' using errcode = 'MLHG3';
  end if;
  if tg_op = 'DELETE' then
    -- Only with its applicant.
    if coalesce(current_setting('metalira.applicant_delete', true), '') <> old.applicant_id::text then
      raise exception 'A note goes only with its application.' using errcode = 'MLHG3';
    end if;
    return old;
  end if;
  if exists (select 1 from public.job_applicants a
    where a.id = new.applicant_id and private.is_own_address(a.email, auth.uid())) then
    raise exception 'Somebody else looks after your own application.' using errcode = 'MLHG4';
  end if;
  return new;
end;
$$;

-- The activity log: ids, stages and dates only. Never a name, address, number, note or file name, because
-- the log is kept and the application is not.
create function private.job_applicants_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action text;
begin
  if tg_op = 'INSERT' then
    v_action := 'applicant.added';
  elsif tg_op = 'DELETE' then
    v_action := 'applicant.deleted';
  elsif new.stage is distinct from old.stage then
    v_action := 'applicant.moved';
  elsif new.held_at is distinct from old.held_at then
    v_action := case when new.held_at is null then 'applicant.released' else 'applicant.held' end;
  elsif new.cv_path is distinct from old.cv_path then
    v_action := 'applicant.cv_added';
  elsif (new.first_name, new.last_name, new.email, new.phone, new.summary)
    is distinct from (old.first_name, old.last_name, old.email, old.phone, old.summary) then
    v_action := 'applicant.changed';
  else
    return null;
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    case when tg_op = 'DELETE' then old.organisation_id else new.organisation_id end,
    -- The CV is recorded by the server for a person it names (metalira.audit_actor, as punches do).
    coalesce(auth.uid(), nullif(current_setting('metalira.audit_actor', true), '')::uuid),
    v_action, 'job_applicants',
    case when tg_op = 'DELETE' then old.id else new.id end,
    case when tg_op <> 'INSERT' then jsonb_build_object('stage', old.stage) end,
    case when tg_op <> 'DELETE' then jsonb_build_object('stage', new.stage, 'opening_id', new.opening_id) end
  );
  return null;
end;
$$;

create function private.job_applicant_notes_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
  values (new.organisation_id, auth.uid(), 'applicant.note_added', 'job_applicant_notes', new.id,
    jsonb_build_object('applicant_id', new.applicant_id));
  return null;
end;
$$;

create trigger job_openings_guard before insert or update on public.job_openings
  for each row execute function private.job_openings_guard();
create trigger job_openings_guard_delete before delete on public.job_openings
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.job_openings_guard();
create trigger job_openings_set_updated_at before update on public.job_openings
  for each row execute function private.set_updated_at();
create trigger job_openings_audit after insert or update on public.job_openings
  for each row execute function private.audit_row_change();

create trigger job_applicants_guard before insert or update on public.job_applicants
  for each row execute function private.job_applicants_guard();
create trigger job_applicants_guard_delete before delete on public.job_applicants
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.job_applicants_guard();
create trigger job_applicants_set_updated_at before update on public.job_applicants
  for each row execute function private.set_updated_at();
create trigger job_applicants_audit after insert or update on public.job_applicants
  for each row execute function private.job_applicants_audit();
create trigger job_applicants_audit_delete after delete on public.job_applicants
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.job_applicants_audit();

create trigger job_applicant_notes_guard before insert or update on public.job_applicant_notes
  for each row execute function private.job_applicant_notes_guard();
create trigger job_applicant_notes_guard_delete before delete on public.job_applicant_notes
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.job_applicant_notes_guard();
create trigger job_applicant_notes_audit after insert on public.job_applicant_notes
  for each row execute function private.job_applicant_notes_audit();

alter table public.job_openings enable always trigger job_openings_guard;
alter table public.job_applicants enable always trigger job_applicants_guard;
alter table public.job_applicant_notes enable always trigger job_applicant_notes_guard;

-- =============================================================================================
-- 3. Parts, areas and who reads the tables
-- =============================================================================================

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('job_openings', '{people}', '{people}', null, false),
  ('job_applicants', '{people}', '{people}', null, false),
  ('job_applicant_notes', '{people}', '{people}', null, false);
insert into private.section_tables (table_name, sections) values
  ('job_openings', '{hiring}'), ('job_applicants', '{hiring}'), ('job_applicant_notes', '{hiring}');

do $guards$
declare
  t text;
begin
  foreach t in array array['job_openings', 'job_applicants', 'job_applicant_notes'] loop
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
      for each row execute function private.section_new_row_guard(''hiring'')', t || '_section_new', t);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
    execute (
      select string_agg(format('alter table public.%I enable always trigger %I;', t, g), ' ')
      from unnest(array[t || '_area_ins', t || '_area_upd', t || '_area_del', t || '_section_new', t || '_no_truncate']) g
    );
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.section_off_org_ids(array[''hiring''])))', t || '_section', t);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_area_org_ids(array[''people''])))', t || '_area', t);
    execute format('create policy %I on public.%I for select to authenticated using (
      organisation_id in (select private.role_org_ids(array[''owner'', ''hr''])))', t || '_select', t);
  end loop;
end;
$guards$;

create policy job_applicants_not_own on public.job_applicants as restrictive for select to authenticated
  using (id not in (select private.my_own_applicant_ids()));
create policy job_applicant_notes_not_own on public.job_applicant_notes as restrictive for select to authenticated
  using (applicant_id not in (select private.my_own_applicant_ids()));
-- Nor what the change history says happened to it.
create policy audit_log_job_applications_own on public.audit_log as restrictive for select to authenticated using (
  case entity
    when 'job_applicants' then entity_id not in (select private.my_own_applicant_ids())
    when 'job_applicant_notes' then (after ->> 'applicant_id')::uuid not in (select private.my_own_applicant_ids())
    else true
  end
);

-- =============================================================================================
-- 4. Writing, as the person (definers behind invoker wrappers)
-- =============================================================================================

create function private.hiring_not_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Hiring is done on screen, not through Lira.' using errcode = 'MLHG0';
  end if;
end;
$$;

-- Owner, super admin or HR, with the part on and People shown.
create function private.hiring_caller(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.hiring_not_lira();
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Your role can''t do this with hiring.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'hiring');
  perform private.assert_area_visible(p_organisation_id, 'people');
end;
$$;

-- The applicant, locked, for a change by the caller. Their own is "not found".
create function private.hiring_applicant(p_organisation_id uuid, p_applicant_id uuid)
returns public.job_applicants
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.job_applicants;
begin
  perform private.hiring_caller(p_organisation_id);
  select a.* into v_row from public.job_applicants a
  where a.organisation_id = p_organisation_id and a.id = p_applicant_id for update;
  if v_row.id is null or private.is_own_address(v_row.email, private.session_uid()) then
    raise exception 'That application wasn''t found.' using errcode = 'MLHG1';
  end if;
  return v_row;
end;
$$;

create function private.save_job_opening(
  p_organisation_id uuid, p_opening_id uuid, p_title text, p_description text, p_department_id uuid,
  p_site_id uuid, p_positions integer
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
  perform private.hiring_caller(p_organisation_id);
  if p_opening_id is null then
    insert into public.job_openings (organisation_id, title, description, department_id, site_id, positions, created_by)
    values (p_organisation_id, btrim(p_title), nullif(btrim(p_description), ''), p_department_id, p_site_id,
      coalesce(p_positions, 1), private.session_uid())
    returning id into v_id;
  else
    update public.job_openings o
    set title = btrim(p_title), description = nullif(btrim(p_description), ''), department_id = p_department_id,
        site_id = p_site_id, positions = coalesce(p_positions, 1)
    where o.organisation_id = p_organisation_id and o.id = p_opening_id
    returning o.id into v_id;
    if v_id is null then
      raise exception 'That opening wasn''t found.' using errcode = 'MLHG1';
    end if;
  end if;
  return v_id;
end;
$$;

-- Closing decides everyone still waiting short of an offer: not successful, so their 6 months start.
-- Someone at "Offer" or "Hired" is left as they are.
create function private.set_job_opening_status(p_organisation_id uuid, p_opening_id uuid, p_open boolean)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_count integer := 0;
begin
  perform private.hiring_caller(p_organisation_id);
  select o.status into v_status from public.job_openings o
  where o.organisation_id = p_organisation_id and o.id = p_opening_id for update;
  if v_status is null then
    raise exception 'That opening wasn''t found.' using errcode = 'MLHG1';
  end if;
  if p_open is null or (v_status = 'open') = p_open then
    return 0;
  end if;
  update public.job_openings o
  set status = case when p_open then 'open' else 'closed' end,
      closed_at = case when p_open then null else now() end
  where o.id = p_opening_id;
  if not p_open then
    update public.job_applicants a
    set stage = 'not_successful', stage_changed_at = now(), decided_at = now()
    where a.organisation_id = p_organisation_id and a.opening_id = p_opening_id
      and a.stage in ('new', 'shortlisted', 'interview')
      -- The caller's own, if they applied, is left for somebody else (and for the 12 month rule).
      and not private.is_own_address(a.email, private.session_uid());
    get diagnostics v_count = row_count;
  end if;
  return v_count;
end;
$$;

create function private.add_job_applicant(
  p_organisation_id uuid, p_opening_id uuid, p_first_name text, p_last_name text, p_email text,
  p_phone text, p_summary text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_email text := nullif(lower(btrim(p_email)), '');
  v_id uuid;
begin
  perform private.hiring_caller(p_organisation_id);
  perform 1 from public.job_openings o
  where o.organisation_id = p_organisation_id and o.id = p_opening_id and o.status = 'open'
  for update;
  if not found then
    raise exception 'That opening is closed or wasn''t found.' using errcode = 'MLHG1';
  end if;
  if v_email is null and nullif(btrim(p_phone), '') is null then
    raise exception 'Add an email address or a phone number.' using errcode = 'MLHG2';
  end if;
  if (select count(*) from public.job_applicants a where a.opening_id = p_opening_id) >= 2000 then
    raise exception 'An opening holds at most 2,000 applicants.' using errcode = 'MLHG5';
  end if;
  if v_email is not null and exists (
    select 1 from public.job_applicants a where a.opening_id = p_opening_id and a.email = v_email
  ) then
    raise exception 'Somebody with that email address is already on this opening.' using errcode = 'MLHG2';
  end if;
  insert into public.job_applicants (
    organisation_id, opening_id, first_name, last_name, email, phone, summary, created_by
  ) values (
    p_organisation_id, p_opening_id, btrim(p_first_name), btrim(p_last_name), v_email,
    nullif(btrim(p_phone), ''), nullif(btrim(p_summary), ''), private.session_uid()
  ) returning id into v_id;
  return v_id;
end;
$$;

create function private.update_job_applicant(
  p_organisation_id uuid, p_applicant_id uuid, p_first_name text, p_last_name text, p_email text,
  p_phone text, p_summary text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.job_applicants := private.hiring_applicant(p_organisation_id, p_applicant_id);
  v_email text := nullif(lower(btrim(p_email)), '');
begin
  if v_email is null and nullif(btrim(p_phone), '') is null then
    raise exception 'Add an email address or a phone number.' using errcode = 'MLHG2';
  end if;
  if v_email is not null and exists (
    select 1 from public.job_applicants a
    where a.opening_id = v_row.opening_id and a.email = v_email and a.id <> v_row.id
  ) then
    raise exception 'Somebody with that email address is already on this opening.' using errcode = 'MLHG2';
  end if;
  update public.job_applicants a
  set first_name = btrim(p_first_name), last_name = btrim(p_last_name), email = v_email,
      phone = nullif(btrim(p_phone), ''), summary = nullif(btrim(p_summary), '')
  where a.id = v_row.id;
end;
$$;

create function private.set_job_applicant_stage(p_organisation_id uuid, p_applicant_id uuid, p_stage text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.job_applicants := private.hiring_applicant(p_organisation_id, p_applicant_id);
  v_decided boolean := p_stage in ('hired', 'not_successful', 'withdrawn');
begin
  if p_stage is null or p_stage not in ('new', 'shortlisted', 'interview', 'offer', 'hired', 'not_successful', 'withdrawn') then
    raise exception 'Choose a stage.' using errcode = 'MLHG2';
  end if;
  if v_row.stage = p_stage then
    return;
  end if;
  if not v_decided and exists (
    select 1 from public.job_openings o where o.id = v_row.opening_id and o.status = 'closed'
  ) then
    raise exception 'This opening is closed. Open it again first.' using errcode = 'MLHG3';
  end if;
  update public.job_applicants a
  set stage = p_stage, stage_changed_at = now(),
      -- Between Not successful and Withdrawn the decision, and its 6 months, stand.
      decided_at = case
        when a.stage in ('not_successful', 'withdrawn') and p_stage in ('not_successful', 'withdrawn') then a.decided_at
        when v_decided then now()
      end
  where a.id = v_row.id;
end;
$$;

-- A reason keeps it (a live dispute); no reason releases it.
create function private.set_job_applicant_hold(p_organisation_id uuid, p_applicant_id uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.job_applicants := private.hiring_applicant(p_organisation_id, p_applicant_id);
  v_reason text := nullif(btrim(p_reason), '');
begin
  update public.job_applicants a
  set held_at = case when v_reason is null then null else coalesce(a.held_at, now()) end,
      held_by = case when v_reason is null then null else private.session_uid() end,
      hold_reason = v_reason
  where a.id = v_row.id;
end;
$$;

create function private.add_job_applicant_note(p_organisation_id uuid, p_applicant_id uuid, p_body text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.job_applicants := private.hiring_applicant(p_organisation_id, p_applicant_id);
begin
  if (select count(*) from public.job_applicant_notes n where n.applicant_id = v_row.id) >= 200 then
    raise exception 'An application holds at most 200 notes.' using errcode = 'MLHG5';
  end if;
  insert into public.job_applicant_notes (organisation_id, applicant_id, body, created_by)
  values (p_organisation_id, v_row.id, btrim(p_body), private.session_uid());
end;
$$;

-- The notes go with the application. The CV in the store goes with the daily job (no row names it).
create function private.erase_job_applicant(p_applicant_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform set_config('metalira.applicant_delete', p_applicant_id::text, true);
  delete from public.job_applicant_notes n where n.applicant_id = p_applicant_id;
  delete from public.job_applicants a where a.id = p_applicant_id;
  perform set_config('metalira.applicant_delete', '', true);
end;
$$;

-- "Delete now": when the person asks, or it was added by mistake.
create function private.delete_job_applicant(p_organisation_id uuid, p_applicant_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.job_applicants := private.hiring_applicant(p_organisation_id, p_applicant_id);
begin
  if v_row.held_at is not null then
    raise exception 'This application is kept for a dispute. Release it first.' using errcode = 'MLHG3';
  end if;
  perform private.erase_job_applicant(v_row.id);
end;
$$;

-- The CV to open, for the caller; the opening of it is logged.
create function private.job_applicant_cv(p_organisation_id uuid, p_applicant_id uuid)
returns table (storage_path text, file_name text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_row public.job_applicants := private.hiring_applicant(p_organisation_id, p_applicant_id);
begin
  if v_row.cv_path is null then
    return;
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id)
  values (p_organisation_id, private.session_uid(), 'applicant.cv_opened', 'job_applicants', v_row.id);
  return query select v_row.cv_path, v_row.cv_file_name;
end;
$$;

-- =============================================================================================
-- 5. The CV file, and the server's own jobs
-- =============================================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('applicant-cvs', 'applicant-cvs', false, 5242880, array['application/pdf'])
on conflict (id) do update
set public = false, file_size_limit = 5242880, allowed_mime_types = array['application/pdf'];
-- No storage policy for anyone: the server writes and reads it, after the database has said who may.

-- The server has checked the bytes of the object at <org>/<file id>.pdf; this checks who and records it.
create function private.set_job_applicant_cv(
  p_organisation_id uuid, p_applicant_id uuid, p_actor uuid, p_file_id uuid, p_file_name text,
  p_size_bytes integer, p_sha256 text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.job_applicants;
  v_path text;
  v_size bigint;
  v_type text;
  v_uploaded_at timestamptz;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only the server records a CV.' using errcode = '42501';
  end if;
  if p_actor is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
      and m.packs::text[] && array['owner', 'hr']
  ) or private.member_area_hidden(p_organisation_id, p_actor, 'people') then
    raise exception 'Your role can''t do this with hiring.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'hiring');
  select a.* into v_row from public.job_applicants a
  where a.organisation_id = p_organisation_id and a.id = p_applicant_id for update;
  if v_row.id is null or private.is_own_address(v_row.email, p_actor) then
    raise exception 'That application wasn''t found.' using errcode = 'MLHG1';
  end if;
  v_path := p_organisation_id::text || '/' || p_file_id::text || '.pdf';
  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype', o.created_at
  into v_size, v_type, v_uploaded_at
  from storage.objects o where o.bucket_id = 'applicant-cvs' and o.name = v_path;
  -- A fresh upload only: an older one may be about to go in the daily sweep.
  if not found or v_uploaded_at <= now() - interval '90 minutes'
    or v_size is distinct from p_size_bytes or v_type is distinct from 'application/pdf' then
    raise exception 'The upload doesn''t match the file chosen. Choose it again.' using errcode = 'MLHG2';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('applicant_cvs:' || p_organisation_id::text, 0));
  if (select count(*) from public.job_applicants a
      where a.organisation_id = p_organisation_id and a.cv_added_at > now() - interval '24 hours') >= 200 then
    raise exception 'That is 200 CVs today. Try again tomorrow.' using errcode = 'MLHG5';
  end if;
  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.audit_actor', p_actor::text, true);
  update public.job_applicants a
  set cv_path = v_path, cv_file_name = p_file_name, cv_size_bytes = p_size_bytes, cv_sha256 = p_sha256,
      cv_added_at = now()
  where a.id = v_row.id;
  perform set_config('metalira.audit_actor', '', true);
end;
$$;

-- The daily job (the secret key only). Whether Hiring is on or off:
--   * an application nobody has decided or moved for 12 months is marked not successful;
--   * one not successful or withdrawn 6 months ago or more is deleted, unless held for a dispute.
create function private.purge_job_applicants(p_limit integer default 500)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_decided integer;
  v_deleted integer := 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server deletes old applications.' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'Up to 1,000 at a time.' using errcode = '22023';
  end if;
  update public.job_applicants a
  set stage = 'not_successful', stage_changed_at = now(), decided_at = now()
  where a.id in (
    select b.id from public.job_applicants b
    where b.stage in ('new', 'shortlisted', 'interview', 'offer') and b.held_at is null
      and b.stage_changed_at <= now() - interval '12 months'
    limit p_limit for update skip locked
  );
  get diagnostics v_decided = row_count;
  for v_id in
    select a.id from public.job_applicants a
    where a.stage in ('not_successful', 'withdrawn') and a.held_at is null
      and a.decided_at <= now() - interval '6 months'
    order by a.decided_at limit p_limit for update skip locked
  loop
    perform private.erase_job_applicant(v_id);
    v_deleted := v_deleted + 1;
  end loop;
  return jsonb_build_object('decided', v_decided, 'deleted', v_deleted);
end;
$$;

-- CV files no application names any more (deleted, replaced, or never recorded).
create function private.orphan_applicant_cv_objects(p_older_than_minutes integer default 120, p_limit integer default 500)
returns setof text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server sweeps CVs.' using errcode = '42501';
  end if;
  if p_older_than_minutes is null or p_older_than_minutes < 60
    or p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'Sweep uploads at least an hour old, up to 1000 at a time.' using errcode = '22023';
  end if;
  return query
    select o.name from storage.objects o
    where o.bucket_id = 'applicant-cvs'
      and o.created_at < now() - make_interval(mins => p_older_than_minutes)
      and not exists (select 1 from public.job_applicants a where a.cv_path = o.name)
    order by o.created_at limit p_limit;
end;
$$;

-- =============================================================================================
-- 6. Public wrappers and grants
-- =============================================================================================

create function public.save_job_opening(
  p_organisation_id uuid, p_title text, p_opening_id uuid default null, p_description text default null,
  p_department_id uuid default null, p_site_id uuid default null, p_positions integer default 1
)
returns uuid language sql set search_path = ''
as $$ select private.save_job_opening(p_organisation_id, p_opening_id, p_title, p_description, p_department_id, p_site_id, p_positions) $$;

create function public.set_job_opening_status(p_organisation_id uuid, p_opening_id uuid, p_open boolean)
returns integer language sql set search_path = ''
as $$ select private.set_job_opening_status(p_organisation_id, p_opening_id, p_open) $$;

create function public.add_job_applicant(
  p_organisation_id uuid, p_opening_id uuid, p_first_name text, p_last_name text, p_email text default null,
  p_phone text default null, p_summary text default null
)
returns uuid language sql set search_path = ''
as $$ select private.add_job_applicant(p_organisation_id, p_opening_id, p_first_name, p_last_name, p_email, p_phone, p_summary) $$;

create function public.update_job_applicant(
  p_organisation_id uuid, p_applicant_id uuid, p_first_name text, p_last_name text, p_email text default null,
  p_phone text default null, p_summary text default null
)
returns void language sql set search_path = ''
as $$ select private.update_job_applicant(p_organisation_id, p_applicant_id, p_first_name, p_last_name, p_email, p_phone, p_summary) $$;

create function public.set_job_applicant_stage(p_organisation_id uuid, p_applicant_id uuid, p_stage text)
returns void language sql set search_path = ''
as $$ select private.set_job_applicant_stage(p_organisation_id, p_applicant_id, p_stage) $$;

create function public.set_job_applicant_hold(p_organisation_id uuid, p_applicant_id uuid, p_reason text default null)
returns void language sql set search_path = ''
as $$ select private.set_job_applicant_hold(p_organisation_id, p_applicant_id, p_reason) $$;

create function public.add_job_applicant_note(p_organisation_id uuid, p_applicant_id uuid, p_body text)
returns void language sql set search_path = ''
as $$ select private.add_job_applicant_note(p_organisation_id, p_applicant_id, p_body) $$;

create function public.delete_job_applicant(p_organisation_id uuid, p_applicant_id uuid)
returns void language sql set search_path = ''
as $$ select private.delete_job_applicant(p_organisation_id, p_applicant_id) $$;

create function public.job_applicant_cv(p_organisation_id uuid, p_applicant_id uuid)
returns table (storage_path text, file_name text) language sql set search_path = ''
as $$ select * from private.job_applicant_cv(p_organisation_id, p_applicant_id) $$;

create function public.set_job_applicant_cv(
  p_organisation_id uuid, p_applicant_id uuid, p_actor uuid, p_file_id uuid, p_file_name text,
  p_size_bytes integer, p_sha256 text
)
returns void language sql set search_path = ''
as $$ select private.set_job_applicant_cv(p_organisation_id, p_applicant_id, p_actor, p_file_id, p_file_name, p_size_bytes, p_sha256) $$;

create function public.purge_job_applicants(p_limit integer default 500)
returns jsonb language sql set search_path = ''
as $$ select private.purge_job_applicants(p_limit) $$;

create function public.orphan_applicant_cv_objects(p_older_than_minutes integer default 120, p_limit integer default 500)
returns setof text language sql stable set search_path = ''
as $$ select private.orphan_applicant_cv_objects(p_older_than_minutes, p_limit) $$;

do $grants$
declare
  v_fn regprocedure;
  v_open constant text[] := array['save_job_opening', 'set_job_opening_status', 'add_job_applicant',
    'update_job_applicant', 'set_job_applicant_stage', 'set_job_applicant_hold', 'add_job_applicant_note',
    'delete_job_applicant', 'job_applicant_cv'];
  v_server constant text[] := array['set_job_applicant_cv', 'purge_job_applicants', 'orphan_applicant_cv_objects'];
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public')
      and (p.proname = any (v_open) or p.proname = any (v_server) or p.proname in (
        'is_own_address', 'my_own_applicant_ids', 'hiring_not_lira', 'hiring_caller', 'hiring_applicant',
        'erase_job_applicant', 'job_openings_guard', 'job_applicants_guard', 'job_applicant_notes_guard',
        'job_applicants_audit', 'job_applicant_notes_audit'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_open)
  loop
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_server)
  loop
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
  -- The reader's policy calls it.
  execute 'grant execute on function private.my_own_applicant_ids() to authenticated, service_role';
end;
$grants$;

-- =============================================================================================
-- 7. The company's data copy, and change history
-- =============================================================================================

do $patch$
begin
  perform private.patch_once('private.data_export_buckets()'::regprocedure,
    $l$    'payroll-relief-proofs'$l$, $l$    'payroll-relief-proofs', 'applicant-cvs'$l$);
  perform private.patch_once('private.data_export_bucket_area(text)'::regprocedure,
    $l$    when 'certificates' then 'people'$l$,
    $l$    when 'certificates' then 'people'
    when 'applicant-cvs' then 'people'$l$);
  -- Nobody's copy carries their own application, nor a CV no application names.
  perform private.patch_once('private.data_export_object_shown(uuid, text, text)'::regprocedure,
    $l$    and (
      p_bucket <> 'incident-photos'$l$,
    $l$    and (p_bucket <> 'applicant-cvs' or exists ( -- 5.4a
      select 1 from public.job_applicants a
      where a.organisation_id = p_organisation_id and a.cv_path = p_name
        and a.id not in (select private.my_own_applicant_ids())))
    and (
      p_bucket <> 'incident-photos'$l$);
  perform private.patch_once('private.data_export_shown_objects(uuid)'::regprocedure,
    $l$      when 'staff-documents' then o.name in (select f.storage_path from staff_files f)$l$,
    $l$      when 'staff-documents' then o.name in (select f.storage_path from staff_files f)
      when 'applicant-cvs' then o.name in (select a.cv_path from public.job_applicants a -- 5.4a
        where a.organisation_id = p_organisation_id and a.cv_path is not null
          and a.id not in (select private.my_own_applicant_ids()))$l$);
  -- While Hiring is off the company's copy reads the tables past their policies.
  perform private.patch_once(
    'private.data_export_rows(uuid, text, text, text, uuid, integer, integer)'::regprocedure,
    $l$      when p_table in ('worker_documents', 'worker_document_files')
        and not private.has_role$l$,
    $l$      -- 5.4a
      when p_table = 'job_applicants' then 'and t.id not in (select private.my_own_applicant_ids())'
      when p_table = 'job_applicant_notes' then 'and t.applicant_id not in (select private.my_own_applicant_ids())'
      when p_table in ('worker_documents', 'worker_document_files')
        and not private.has_role$l$);
  -- The log's rows about hiring are written only by the change itself.
  perform private.patch_once('public.log_audit(uuid, text, text, uuid, jsonb, jsonb, text)'::regprocedure,
    $l$  or p_action = 'payroll.run_left_out'$l$,
    $l$  or p_action = 'payroll.run_left_out'
  -- 5.4a
  or p_action like 'applicant.%' or p_entity in ('job_openings', 'job_applicants', 'job_applicant_notes')$l$);
end;
$patch$;

insert into private.audit_rules (scope, name, areas, admin_reads, with_hr, kind, staff_part) values
  ('part', 'job_openings', '{people}', false, true, 'people', 'hiring'),
  ('part', 'job_applicants', '{people}', false, true, 'people', 'hiring'),
  ('part', 'job_applicant_notes', '{people}', false, true, 'people', 'hiring');
insert into private.audit_database_events (name)
select 'applicant.' || n
from unnest(array['added', 'changed', 'moved', 'held', 'released', 'cv_added', 'cv_opened', 'deleted', 'note_added']) n;

drop function private.add_part_to_check(regclass, text);
drop function private.patch_once(regprocedure, text, text);
