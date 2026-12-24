-- Slice 2.1 (docs/PHASE_12_WAVE_2.md "2.1 Staff documents"): a private file for each person.
--
-- Part A adds the wave's four company switches, which the later slices build on:
--   Documents, Letters, Checklists and Equipment, each off for every company until an owner or an
--   admin turns it on (set_staff_part). They are parts of People, so each also counts as off while
--   People is off. A table of one of them needs a private.section_tables row naming its part; then
--   the existing 12.0 machinery hides and refuses it, and the exports still carry it.
-- Part B is staff documents.
--
-- Functions of earlier slices are changed in place: private.patch_once takes the definition in
-- force, replaces text that must be there exactly once, and fails loudly otherwise.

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

-- =============================================================================================
-- Part A. The four switches
-- =============================================================================================

alter table public.organisations
  add column documents_enabled boolean not null default false,
  add column letters_enabled boolean not null default false,
  add column checklists_enabled boolean not null default false,
  add column equipment_enabled boolean not null default false,
  -- Which of the four were ever on. A part that never was holds nothing, so an export doesn't name it.
  add column staff_parts_used text[] not null default '{}'
    constraint organisations_staff_parts_used_value check (
      staff_parts_used <@ array['documents', 'letters', 'checklists', 'equipment']
    );

comment on column public.organisations.documents_enabled is
  'Slice 2.1: Staff documents. Off until an owner or an admin turns it on (set_staff_part). Off deletes nothing.';
comment on column public.organisations.letters_enabled is 'Slice 2.1, for 2.2: Letters and policies. As documents_enabled.';
comment on column public.organisations.checklists_enabled is 'Slice 2.1, for 2.3: Joiner and leaver checklists. As documents_enabled.';
comment on column public.organisations.equipment_enabled is 'Slice 2.1, for 2.4: Equipment register. As documents_enabled.';

alter table public.organisations drop constraint organisations_modules_locked_value;
alter table public.organisations add constraint organisations_modules_locked_value check (
  modules_locked <@ array[
    'shifts', 'people', 'payroll', 'lira', 'billing', 'projects', 'revenue', 'costs', 'stores',
    'documents', 'letters', 'checklists', 'equipment'
  ]
);

alter table private.section_tables drop constraint section_tables_sections_check;
alter table private.section_tables add constraint section_tables_sections_check check (
  cardinality(sections) > 0
  and sections <@ array['billing', 'projects', 'documents', 'letters', 'checklists', 'equipment']
);
comment on table private.section_tables is
  'Slices 12.0 and 2.1: which tables belong to a part a company can switch off (billing, projects; documents, letters, checklists, equipment). Read by area_write_guard. A new table of any part gets a row here.';

-- The four, by name.
create function private.staff_parts()
returns text[]
language sql
immutable
set search_path = ''
as $$ select array['documents', 'letters', 'checklists', 'equipment'] $$;

-- Whether one of the four is on for a company row: its own switch, and People.
create function private.staff_part_on(p_org public.organisations, p_part text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_org.people_enabled and case p_part
    when 'documents' then p_org.documents_enabled
    when 'letters' then p_org.letters_enabled
    when 'checklists' then p_org.checklists_enabled
    when 'equipment' then p_org.equipment_enabled
    else false
  end
$$;

revoke all on function private.staff_parts() from public, anon, authenticated, service_role;
revoke all on function private.staff_part_on(public.organisations, text) from public, anon, authenticated, service_role;

do $patch$
begin
  perform private.patch_once('private.section_off(uuid, text)'::regprocedure,
    $l$        or (p_section = 'projects' and not o.projects_enabled))$l$,
    $l$        or (p_section = 'projects' and not o.projects_enabled)
        or (p_section = any (private.staff_parts()) and not private.staff_part_on(o, p_section))) -- 2.1$l$);

  perform private.patch_once('private.section_off_org_ids(text[])'::regprocedure,
    $l$      or (not o.projects_enabled and 'projects' = any (p_sections)))$l$,
    $l$      or (not o.projects_enabled and 'projects' = any (p_sections))
      -- 2.1
      or (not (o.documents_enabled and o.people_enabled) and 'documents' = any (p_sections))
      or (not (o.letters_enabled and o.people_enabled) and 'letters' = any (p_sections))
      or (not (o.checklists_enabled and o.people_enabled) and 'checklists' = any (p_sections))
      or (not (o.equipment_enabled and o.people_enabled) and 'equipment' = any (p_sections)))$l$);

  perform private.patch_once('private.areas_off_message(uuid, text[])'::regprocedure,
    $l$    else 'This part of the app is switched off for your company ('$l$,
    $l$    -- 2.1: one of the four, or the People they belong to.
    when p_areas && private.staff_parts() and not o.people_enabled and not ('people' = any (o.modules_locked))
      then 'People is switched off for your company. An owner or an admin can switch it on in Settings, App and features.'
    when p_areas && private.staff_parts() and not (o.modules_locked && (p_areas || array['people']))
      then case p_areas[1] when 'equipment' then 'Equipment is' else initcap(p_areas[1]) || ' are' end
        || ' switched off for your company. An owner or an admin can switch '
        || case p_areas[1] when 'equipment' then 'it' else 'them' end || ' on in Settings, App and features.'
    else 'This part of the app is switched off for your company ('$l$);

  -- The four are off by default, so nearly every company would lose the shortcut out of the guard: it
  -- looks at them only on their own tables.
  perform private.patch_once('private.area_write_guard()'::regprocedure,
    $l$      and not (o.billing_enabled and o.projects_enabled and o.revenue_enabled and o.costs_enabled and o.stores_enabled)
  ) then$l$,
    $l$      and not (o.billing_enabled and o.projects_enabled and o.revenue_enabled and o.costs_enabled and o.stores_enabled)
  ) and not exists ( -- 2.1
    select 1 from private.section_tables s
    where s.table_name = tg_table_name and s.sections && private.staff_parts()
  ) then$l$);
end;
$patch$;

-- The switch. One part at a time, so two people changing two parts never undo each other.
create function private.set_staff_part(p_organisation_id uuid, p_part text, p_enabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org public.organisations%rowtype;
  v_was boolean;
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Parts of the app are switched on or off on screen, not through Lira.' using errcode = 'MLDX0';
  end if;
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin']) then
    raise exception 'Only an owner or an admin can switch parts of the app on or off.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_enabled is null or p_part is null or not (p_part = any (private.staff_parts())) then
    raise exception 'Choose the part, and on or off.' using errcode = '22023';
  end if;

  -- Locked first: a new record of the part takes a key share lock on this row
  -- (private.section_new_row_guard), so neither slips past the other.
  select o.* into v_org from public.organisations o where o.id = p_organisation_id for update;
  perform private.assert_module_not_locked(v_org, p_part, p_enabled);
  if p_enabled and not v_org.people_enabled then
    raise exception '%', private.areas_off_message(p_organisation_id, array[p_part]) using errcode = 'MLAR1';
  end if;
  v_was := case p_part
    when 'documents' then v_org.documents_enabled when 'letters' then v_org.letters_enabled
    when 'checklists' then v_org.checklists_enabled else v_org.equipment_enabled end;
  if v_was = p_enabled then
    return jsonb_build_object('part', p_part, 'enabled', p_enabled, 'changed', false);
  end if;

  update public.organisations o
  set documents_enabled = case when p_part = 'documents' then p_enabled else o.documents_enabled end,
      letters_enabled = case when p_part = 'letters' then p_enabled else o.letters_enabled end,
      checklists_enabled = case when p_part = 'checklists' then p_enabled else o.checklists_enabled end,
      equipment_enabled = case when p_part = 'equipment' then p_enabled else o.equipment_enabled end,
      staff_parts_used = case when p_part = any (o.staff_parts_used) then o.staff_parts_used
        else o.staff_parts_used || p_part end
  where o.id = p_organisation_id;

  perform private.log_audit_impl(
    p_organisation_id, 'company.staff_part_changed', 'organisations', p_organisation_id,
    jsonb_build_object('part', p_part, 'enabled', v_was),
    jsonb_build_object('part', p_part, 'enabled', p_enabled), null);
  return jsonb_build_object('part', p_part, 'enabled', p_enabled, 'changed', true);
end;
$$;

create function public.set_staff_part(p_organisation_id uuid, p_part text, p_enabled boolean)
returns jsonb
language sql
set search_path = ''
as $$
  select private.set_staff_part(p_organisation_id, p_part, p_enabled)
$$;

revoke all on function private.set_staff_part(uuid, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.set_staff_part(uuid, text, boolean) from public, anon, authenticated, service_role;
grant execute on function private.set_staff_part(uuid, text, boolean) to authenticated;
grant execute on function public.set_staff_part(uuid, text, boolean) to authenticated;

-- Metalira support. The four are off until the company turns them on, so they work as Lira does:
-- taking one away turns it off and locks it; giving it back unlocks it, and the company turns it on.
do $patch$
declare
  v_fn constant regprocedure := 'private.platform_admin_set_module(uuid, text, boolean, text)'::regprocedure;
  v_line constant text := $l$'on', case when p_module = 'lira' then v_after.lira_enabled else p_enabled end,$l$;
  v_def text;
begin
  perform private.patch_once(v_fn,
    $l$  if p_module is null or p_module not in ('shifts', 'people', 'payroll', 'lira', 'billing', 'projects', 'revenue', 'costs', 'stores') -- 12.0: billing$l$,
    $l$  if p_module is null or not (p_module in ('shifts', 'people', 'payroll', 'lira', 'billing', 'projects', 'revenue', 'costs', 'stores') -- 12.0: billing
      or p_module = any (private.staff_parts())) -- 2.1$l$);
  perform private.patch_once(v_fn,
    $l$    when 'costs' then v_org.costs_enabled else v_org.stores_enabled end;$l$,
    $l$    when 'costs' then v_org.costs_enabled
    -- 2.1
    when 'documents' then v_org.documents_enabled when 'letters' then v_org.letters_enabled
    when 'checklists' then v_org.checklists_enabled when 'equipment' then v_org.equipment_enabled
    else v_org.stores_enabled end;$l$);
  perform private.patch_once(v_fn,
    $l$    if (p_module = 'lira' and not v_locked) or (p_module <> 'lira' and v_on and not v_locked) then$l$,
    $l$    if (v_theirs and not v_locked) or (not v_theirs and v_on and not v_locked) then -- 2.1$l$);
  perform private.patch_once(v_fn,
    $l$(Lira: already available to the company''s owner).$l$,
    $l$(Lira, Documents, Letters, Checklists and Equipment: already there for the company to turn on).$l$);
  perform private.patch_once(v_fn,
    $l$  v_locked boolean;$l$,
    $l$  v_locked boolean;
  -- 2.1: the company turns these on itself.
  v_theirs boolean := coalesce(p_module = 'lira' or p_module = any (private.staff_parts()), false);
  v_on_after boolean;$l$);
  perform private.patch_once(v_fn,
    $l$      stores_enabled = case when p_module = 'stores' then p_enabled else o.stores_enabled end,$l$,
    $l$      stores_enabled = case when p_module = 'stores' then p_enabled else o.stores_enabled end,
      -- 2.1: taken away here, turned on only by the company.
      documents_enabled = o.documents_enabled and not (p_module = 'documents' and not p_enabled),
      letters_enabled = o.letters_enabled and not (p_module = 'letters' and not p_enabled),
      checklists_enabled = o.checklists_enabled and not (p_module = 'checklists' and not p_enabled),
      equipment_enabled = o.equipment_enabled and not (p_module = 'equipment' and not p_enabled),$l$);
  perform private.patch_once(v_fn,
    $l$  perform private.platform_admin_company_audit(p_organisation_id,$l$,
    $l$  v_on_after := case when p_module = 'lira' then v_after.lira_enabled
    when v_theirs then private.staff_part_on(v_after, p_module) else p_enabled end; -- 2.1
  perform private.platform_admin_company_audit(p_organisation_id,$l$);
  -- Once for the company's log and once for the platform's.
  v_def := pg_catalog.pg_get_functiondef(v_fn);
  if (length(v_def) - length(replace(v_def, v_line, ''))) / length(v_line) <> 2 then
    raise exception '%: expected this exactly twice: %', v_fn, v_line;
  end if;
  execute replace(v_def, v_line, $l$'on', v_on_after,$l$);

  perform private.patch_once('private.platform_admin_customer(uuid)'::regprocedure,
    $l$      'costs', v_org.costs_enabled, 'stores', v_org.stores_enabled$l$,
    $l$      'costs', v_org.costs_enabled, 'stores', v_org.stores_enabled,
      'documents', v_org.documents_enabled, 'letters', v_org.letters_enabled, -- 2.1
      'checklists', v_org.checklists_enabled, 'equipment', v_org.equipment_enabled$l$);
end;
$patch$;

-- Exports: a switched-off part's tables come through the export's own read, as billing's do. All four
-- belong to People, which HR reads in full, so HR's copy of one person has them too.
do $patch$
declare
  v_fn constant regprocedure := 'private.data_export_off_tables(uuid, text)'::regprocedure;
begin
  perform private.patch_once(v_fn,
    $l$      case when not o.projects_enabled then 'projects' end], null), o.payroll_enabled$l$,
    $l$      case when not o.projects_enabled then 'projects' end], null)
      || array( -- 2.1: those that were ever on
        select p from unnest(o.staff_parts_used) p where not private.staff_part_on(o, p)
      ), o.payroll_enabled$l$);
  perform private.patch_once(v_fn,
    $l$        when t.sections && v_sections then$l$,
    $l$        when t.sections && private.staff_parts() then -- 2.1
          (select p from unnest(t.sections) p where p = any (v_sections) limit 1)
        when t.sections && v_sections then$l$);
  perform private.patch_once(v_fn,
    $l$(v_owner or x.part = 'projects')))$l$,
    $l$(v_owner or x.part = 'projects' or x.part = any (private.staff_parts())))) -- 2.1$l$);
end;
$patch$;

-- =============================================================================================
-- Part B. Staff documents
-- =============================================================================================
--
-- Who opens a paper:
--   owner; super admin and HR (never one on their own record);
--   admin and ops manager: ordinary types. Of a restricted one they learn that it is on file and when
--   it expires, only through person_documents and staff_documents, never from the table;
--   a line manager: their own team's, when an ordinary type says so;
--   the person: their own, unless the type is "HR only";
--   Finance, Metalira support and Lira: none.
-- A withdrawn paper opens for nobody. Its file belongs to the new entry, if it was moved.
--
-- The bucket has no policy for anyone signed in. open_worker_document checks the person and writes the
-- audit row; the server then streams the file itself (src/server/people/staff-document-file.ts).
--
-- No file name is stored: scans are named after people, and a file can turn out to be somebody else's.
-- History is added to, never rewritten: a paper is corrected by a new entry with a reason.
--
-- Error codes: MLSD0 never through Lira; MLSD1 history is never edited or deleted; MLSD2 not found or
-- not open for that any more; MLSD3 the type or the person can't be used; MLSD4 the file; MLSD5 dates;
-- MLSD6 a limit; MLSD7 one's own record; MLSD8 how many files a change opens has to be seen; MLSD9 the
-- person wasn't asked for it.

create function private.staff_documents_not_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Staff documents are handled on screen, not through Lira.' using errcode = 'MLSD0';
  end if;
end;
$$;

-- Any change to history, by any writer. The delete of a closed company passes (9.2).
create function private.staff_documents_history()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Staff documents are kept as history: nothing here is edited or deleted.'
    using errcode = 'MLSD1';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. document_types
-- ---------------------------------------------------------------------------------------------

create table public.document_types (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null
    constraint document_types_name_text check (
      name = btrim(name) and char_length(name) between 1 and 60
      and name !~ '[\x01-\x1f\x7f-\x9f<>]' and name !~* '(://|www\.)'
      and not private.has_personal_number(name)
    ),
  -- Only the owner, a super admin and HR open it.
  restricted boolean not null default true,
  -- Nor does the person it is about, except in a copy of their own data.
  hr_only boolean not null default false,
  -- Line managers open their own team's.
  manager_reads boolean not null default false,
  needs_expiry boolean not null default false,
  required_of text not null default 'nobody'
    constraint document_types_required_of_value check (
      required_of in ('nobody', 'everyone', 'categories', 'departments')
    ),
  required_categories public.worker_category[] not null default '{}',
  -- Each with the departments under it (12.6).
  required_department_ids uuid[] not null default '{}',
  warn_days integer not null default 30
    constraint document_types_warn_days_range check (warn_days between 1 and 180),
  status text not null default 'active'
    constraint document_types_status_value check (status in ('active', 'archived')),
  created_at timestamptz not null default now(),
  created_by uuid not null,
  updated_at timestamptz not null default now(),
  constraint document_types_organisation_id_id_key unique (organisation_id, id),
  constraint document_types_hr_only_restricted check (restricted or not hr_only),
  constraint document_types_manager_ordinary check (not (restricted and manager_reads)),
  constraint document_types_required_lists check (
    (required_of = 'categories') = (cardinality(required_categories) > 0)
    and (required_of = 'departments') = (cardinality(required_department_ids) > 0)
    and cardinality(required_department_ids) <= 100
  )
);
create unique index document_types_active_name_key
  on public.document_types (organisation_id, lower(name)) where status = 'active';
comment on table public.document_types is
  'The kinds of paper a company keeps about its people (slice 2.1). Written only by save_document_type and archive_document_type. Never deleted: archived.';

-- ---------------------------------------------------------------------------------------------
-- 2. worker_document_files and the bucket
-- ---------------------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('staff-documents', 'staff-documents', false, 10485760,
  array['application/pdf', 'image/png', 'image/jpeg'])
on conflict (id) do update
set public = excluded.public, file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create table public.worker_document_files (
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  file_ext text not null,
  mime_type text not null,
  -- The company and the file's number, never the person: correcting a mistake never moves a file.
  storage_path text not null constraint worker_document_files_storage_path_key unique,
  size_bytes bigint not null
    constraint worker_document_files_size_range check (size_bytes between 1 and 10485760),
  sha256 text not null
    constraint worker_document_files_sha256_format check (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by uuid not null,
  created_at timestamptz not null default now(),
  constraint worker_document_files_organisation_id_id_key unique (organisation_id, id),
  constraint worker_document_files_type check (
    (file_ext, mime_type) in (('pdf', 'application/pdf'), ('png', 'image/png'), ('jpg', 'image/jpeg'))
  ),
  constraint worker_document_files_path_shape check (
    storage_path = organisation_id::text || '/' || id::text || '.' || file_ext
  )
);
create index worker_document_files_uploader_idx on public.worker_document_files (uploaded_by, created_at);
create index worker_document_files_org_idx on public.worker_document_files (organisation_id);
comment on table public.worker_document_files is
  'Stored files of staff documents (slice 2.1), recorded by the server after it checked the bytes. Insert-only. Holds no person and no file name.';

-- ---------------------------------------------------------------------------------------------
-- 3. worker_documents
-- ---------------------------------------------------------------------------------------------

create table public.worker_documents (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  document_type_id uuid not null,
  file_id uuid not null,
  issued_on date,
  expires_on date,
  -- moved: put here by a correction of another entry.
  source text not null
    constraint worker_documents_source_value check (source in ('manager', 'worker', 'moved')),
  -- waiting: the person's own upload, until someone else checks it.
  status text not null
    constraint worker_documents_status_value check (
      status in ('waiting', 'active', 'replaced', 'rejected', 'withdrawn')
    ),
  checked_by uuid,
  checked_at timestamptz,
  replaced_by uuid,
  -- What it was before it was replaced, so taking a wrong replacement away puts it back.
  replaced_from text
    constraint worker_documents_replaced_from_value check (replaced_from in ('waiting', 'active')),
  ended_at timestamptz,
  ended_by uuid,
  -- Why it was rejected or withdrawn.
  reason text
    constraint worker_documents_reason_text check (
      reason = btrim(reason) and char_length(reason) between 1 and 300
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]' and not private.has_personal_number(reason)
    ),
  withdrawn_kind text
    constraint worker_documents_withdrawn_kind_value check (
      withdrawn_kind in ('wrong_person', 'wrong_details', 'wrong_file')
    ),
  -- The entry a correction made of this one, and the other way round.
  moved_to uuid,
  moved_from uuid,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint worker_documents_organisation_id_id_key unique (organisation_id, id),
  constraint worker_documents_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint worker_documents_type_fkey foreign key (organisation_id, document_type_id)
    references public.document_types (organisation_id, id),
  constraint worker_documents_file_fkey foreign key (organisation_id, file_id)
    references public.worker_document_files (organisation_id, id),
  constraint worker_documents_replaced_fkey foreign key (organisation_id, replaced_by)
    references public.worker_documents (organisation_id, id) deferrable initially deferred,
  constraint worker_documents_moved_to_fkey foreign key (organisation_id, moved_to)
    references public.worker_documents (organisation_id, id) deferrable initially deferred,
  constraint worker_documents_moved_from_fkey foreign key (organisation_id, moved_from)
    references public.worker_documents (organisation_id, id),
  constraint worker_documents_dates check (
    expires_on is null or issued_on is null or expires_on >= issued_on
  ),
  constraint worker_documents_state check (
    (checked_by is null) = (checked_at is null)
    and (source = 'moved') = (moved_from is not null)
    and (status = 'replaced') = (replaced_by is not null)
    and (status = 'replaced') = (replaced_from is not null)
    and (status in ('replaced', 'rejected', 'withdrawn')) = (ended_at is not null)
    and (ended_at is null) = (ended_by is null)
    and (status in ('rejected', 'withdrawn')) = (reason is not null)
    and (status = 'withdrawn') = (withdrawn_kind is not null)
    and (moved_to is not null) = (coalesce(withdrawn_kind, '') in ('wrong_person', 'wrong_details'))
  )
);
-- A file is on one entry at a time. A withdrawn entry keeps its number, and opens nothing.
create unique index worker_documents_file_once
  on public.worker_documents (file_id) where status <> 'withdrawn';
create index worker_documents_file_idx on public.worker_documents (file_id);
create index worker_documents_worker_idx on public.worker_documents (organisation_id, worker_id, created_at);
create index worker_documents_type_idx on public.worker_documents (organisation_id, document_type_id, status);
create index worker_documents_waiting_idx
  on public.worker_documents (organisation_id, created_at) where status = 'waiting';
create index worker_documents_expiry_idx
  on public.worker_documents (organisation_id, expires_on) where status = 'active' and expires_on is not null;
create index worker_documents_replaced_by_idx
  on public.worker_documents (replaced_by) where replaced_by is not null;
comment on table public.worker_documents is
  'The papers on each person''s file (slice 2.1). Added to, never rewritten: only the status moves on. Written by add_worker_document, check_worker_document and correct_worker_document.';

-- ---------------------------------------------------------------------------------------------
-- 4. worker_document_requests
-- ---------------------------------------------------------------------------------------------

create table public.worker_document_requests (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  document_type_id uuid not null,
  status text not null default 'open'
    constraint worker_document_requests_status_value check (status in ('open', 'answered', 'cancelled')),
  inbox_item_id uuid not null references public.inbox_items (id),
  requested_by uuid not null,
  created_at timestamptz not null default now(),
  -- The paper that answered it, once it was accepted.
  document_id uuid,
  closed_at timestamptz,
  closed_by uuid,
  updated_at timestamptz not null default now(),
  constraint worker_document_requests_organisation_id_id_key unique (organisation_id, id),
  constraint worker_document_requests_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint worker_document_requests_type_fkey foreign key (organisation_id, document_type_id)
    references public.document_types (organisation_id, id),
  constraint worker_document_requests_document_fkey foreign key (organisation_id, document_id)
    references public.worker_documents (organisation_id, id),
  constraint worker_document_requests_state check (
    (status = 'open') = (closed_at is null) and (closed_at is null) = (closed_by is null)
    and (status = 'answered') = (document_id is not null)
  )
);
create unique index worker_document_requests_one_open
  on public.worker_document_requests (organisation_id, worker_id, document_type_id) where status = 'open';
create index worker_document_requests_worker_idx
  on public.worker_document_requests (organisation_id, worker_id, created_at);
create index worker_document_requests_type_idx
  on public.worker_document_requests (organisation_id, document_type_id);
create index worker_document_requests_item_idx on public.worker_document_requests (inbox_item_id);
comment on table public.worker_document_requests is
  '"Please upload your guarantor form" (slice 2.1). Answered when a paper of that type is accepted, or cancelled.';

-- What one login opened, and as whom: 60 an hour, and the answer that sends a file needs its own opening
-- a moment before. Kept for a day.
create table private.staff_document_opens (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  document_id uuid not null,
  own boolean not null,
  at timestamptz not null default now()
);
create index staff_document_opens_user_at_idx on private.staff_document_opens (user_id, at);

-- Uploads started and what the server found in them. A file goes on record only together with the paper
-- it is on (add_worker_document), so a refused one leaves nothing behind but its object, which the server
-- deletes at once and the daily sweep after 2 hours. Kept for 2 days, for the daily limits.
create table private.staff_document_uploads (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  document_type_id uuid not null,
  own boolean not null,
  file_ext text not null check (file_ext in ('pdf', 'png', 'jpg')),
  uploaded_by uuid not null,
  created_at timestamptz not null default now(),
  -- Set by the server after it read the object back: what was in it, and which stored object it was.
  size_bytes bigint,
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  object_id uuid,
  object_version text,
  object_created_at timestamptz,
  checked_at timestamptz,
  used_at timestamptz,
  check (num_nulls(size_bytes, sha256, object_id, object_created_at, checked_at) in (0, 5))
);
create index staff_document_uploads_by_idx on private.staff_document_uploads (uploaded_by, created_at);
create index staff_document_uploads_worker_idx on private.staff_document_uploads (organisation_id, worker_id, created_at);
revoke all on table private.staff_document_uploads from public, anon, authenticated, service_role;
revoke all on table private.staff_document_opens from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 5. Guards, audit, parts and areas
-- ---------------------------------------------------------------------------------------------

create function private.document_types_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or (new.id, new.organisation_id, new.created_at, new.created_by)
    is distinct from (old.id, old.organisation_id, old.created_at, old.created_by) then
    raise exception 'A document type is never deleted. Archive it instead.' using errcode = 'MLSD1';
  end if;
  return new;
end;
$$;

-- What describes a paper never changes. Its dates may be set when somebody checks it, before it counts.
create function private.worker_documents_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or (
    new.id, new.organisation_id, new.worker_id, new.document_type_id, new.file_id, new.source,
    new.moved_from, new.created_by, new.created_at
  ) is distinct from (
    old.id, old.organisation_id, old.worker_id, old.document_type_id, old.file_id, old.source,
    old.moved_from, old.created_by, old.created_at
  ) then
    raise exception 'A staff document is never edited or deleted. Correct it with a new entry.'
      using errcode = 'MLSD1';
  end if;
  if (new.issued_on, new.expires_on) is distinct from (old.issued_on, old.expires_on)
    and not (old.status = 'waiting' and new.status = 'active') then
    raise exception 'A staff document''s dates are never edited. Correct it with a new entry.'
      using errcode = 'MLSD1';
  end if;
  if old.status in ('waiting', 'active') and new.status in ('replaced', 'withdrawn')
    or old.status = 'waiting' and new.status in ('active', 'rejected')
    or old.status in ('replaced', 'rejected') and new.status = 'withdrawn' then
    return new;
  end if;
  -- The one that replaced it was put here by mistake: it comes back, or follows the correction.
  if old.status = 'replaced' and new.status in ('replaced', old.replaced_from) and exists (
    select 1 from public.worker_documents d
    where d.organisation_id = old.organisation_id and d.id = old.replaced_by and d.status = 'withdrawn'
  ) then
    return new;
  end if;
  raise exception 'This document can''t change that way.' using errcode = 'MLSD2';
end;
$$;

create function private.worker_document_requests_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or (
    new.id, new.organisation_id, new.worker_id, new.document_type_id, new.inbox_item_id,
    new.requested_by, new.created_at
  ) is distinct from (
    old.id, old.organisation_id, old.worker_id, old.document_type_id, old.inbox_item_id,
    old.requested_by, old.created_at
  ) then
    raise exception 'A request for a document is kept as it was sent.' using errcode = 'MLSD1';
  end if;
  -- Open until it is answered or cancelled. When the paper that answered it was withdrawn: open again, or
  -- answered by another current one of the type.
  if old.status = 'open' or (old.status = 'answered' and exists (
    select 1 from public.worker_documents d where d.id = old.document_id and d.status = 'withdrawn'
  ) and (new.status = 'open' or (new.status = 'answered' and exists (
    select 1 from public.worker_documents a
    where a.id = new.document_id and a.worker_id = new.worker_id
      and a.document_type_id = new.document_type_id and a.status = 'active'
  )))) then
    return new;
  end if;
  raise exception 'That request is closed.' using errcode = 'MLSD1';
end;
$$;

-- Every file on record is on a paper: checked when the change that recorded it ends.
create function private.worker_document_files_on_a_paper()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.worker_documents d where d.file_id = new.id) then
    raise exception 'A file is recorded only with the document it is.' using errcode = 'MLSD4';
  end if;
  return null;
end;
$$;

-- The change log is read by admins, who may not open restricted papers, and goes in a person's copy of
-- their data. It gets record numbers, the type, the state and the expiry. Never the file, and never why
-- somebody's own upload was turned down. Why a paper was corrected is in it for an ordinary type only: for
-- a restricted one, before or after the correction, the words stay with the paper. The log's own policy
-- (section 6) says who reads these rows, by 'restricted' and the type as it is now.
create function private.worker_documents_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action text;
  v_restricted boolean;
begin
  v_action := case
    when tg_op = 'INSERT' and new.source = 'moved' then 'worker_document.moved_here'
    when tg_op = 'INSERT' and new.source = 'worker' then 'worker_document.uploaded'
    when tg_op = 'INSERT' then 'worker_document.added'
    when new.status = 'withdrawn' then 'worker_document.withdrawn'
    when new.status = 'replaced' and old.status = 'replaced' then null
    when new.status = 'replaced' then 'worker_document.replaced'
    when old.status = 'replaced' then 'worker_document.put_back'
    when new.status = 'rejected' then 'worker_document.rejected'
    else 'worker_document.accepted'
  end;
  if v_action is null then
    return null;
  end if;
  select t.restricted or coalesce(current_setting('metalira.staff_document_restricted', true), '') = 'on'
  into v_restricted
  from public.document_types t where t.id = new.document_type_id;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    new.organisation_id, auth.uid(), v_action, 'worker_documents', new.id,
    case when tg_op = 'UPDATE' then jsonb_build_object('status', old.status) end,
    jsonb_strip_nulls(jsonb_build_object(
      'worker_id', new.worker_id, 'document_type_id', new.document_type_id, 'restricted', v_restricted,
      'status', new.status, 'expires_on', new.expires_on, 'withdrawn_kind', new.withdrawn_kind,
      'moved_to', new.moved_to
    )),
    case when new.status = 'withdrawn' then
      case when v_restricted then 'Reason kept with the paper.' else new.reason end
    end
  );
  return null;
end;
$$;

create function private.worker_document_requests_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    new.organisation_id, auth.uid(),
    'worker_document_request.' || case when tg_op = 'INSERT' then 'asked'
      when new.status = 'open' then 'opened_again' else new.status end,
    'worker_document_requests', new.id,
    case when tg_op = 'UPDATE' then jsonb_build_object('status', old.status) end,
    jsonb_build_object('worker_id', new.worker_id, 'document_type_id', new.document_type_id,
      'restricted', (select t.restricted from public.document_types t where t.id = new.document_type_id),
      'status', new.status)
  );
  return null;
end;
$$;

create trigger document_types_guard before update or delete on public.document_types
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.document_types_guard();
create trigger document_types_set_updated_at before update on public.document_types
  for each row execute function private.set_updated_at();
create trigger document_types_audit after insert or update or delete on public.document_types
  for each row when (not private.deleting_company()) execute function private.audit_row_change();

create trigger worker_document_files_guard before update or delete on public.worker_document_files
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.staff_documents_history();

create constraint trigger worker_document_files_on_a_paper after insert on public.worker_document_files
  deferrable initially deferred for each row execute function private.worker_document_files_on_a_paper();

create trigger worker_documents_guard before update or delete on public.worker_documents
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.worker_documents_guard();
create trigger worker_documents_set_updated_at before update on public.worker_documents
  for each row execute function private.set_updated_at();
create trigger worker_documents_audit after insert or update on public.worker_documents
  for each row execute function private.worker_documents_audit();

create trigger worker_document_requests_guard before update or delete on public.worker_document_requests
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.worker_document_requests_guard();
create trigger worker_document_requests_set_updated_at before update on public.worker_document_requests
  for each row execute function private.set_updated_at();
create trigger worker_document_requests_audit after insert or update of status on public.worker_document_requests
  for each row execute function private.worker_document_requests_audit();

revoke all on function private.staff_documents_not_lira() from public, anon, authenticated, service_role;
revoke all on function private.staff_documents_history() from public, anon, authenticated, service_role;
revoke all on function private.document_types_guard() from public, anon, authenticated, service_role;
revoke all on function private.worker_documents_guard() from public, anon, authenticated, service_role;
revoke all on function private.worker_documents_audit() from public, anon, authenticated, service_role;
revoke all on function private.worker_document_requests_guard() from public, anon, authenticated, service_role;
revoke all on function private.worker_document_requests_audit() from public, anon, authenticated, service_role;
revoke all on function private.worker_document_files_on_a_paper() from public, anon, authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('document_types', '{people}', '{people}', null, false),
  -- Written with the person's own upload too, whatever their role shows; the paper beside it is guarded.
  ('worker_document_files', '{people}', null, null, false),
  ('worker_documents', '{people}', '{people}', 'worker_id', true),
  ('worker_document_requests', '{people}', '{people}', 'worker_id', true);
insert into private.section_tables (table_name, sections)
select t, array['documents'] from unnest(array[
  'document_types', 'worker_document_files', 'worker_documents', 'worker_document_requests'
]) t;

do $guards$
declare
  t record;
  v_hidden text;
  v_kind text;
begin
  for t in
    select a.* from private.area_tables a
    join private.section_tables s on s.table_name = a.table_name and s.sections = array['documents']
    order by a.table_name
  loop
    v_kind := case when t.write_areas is null then '_section' else '_area' end;
    execute format('alter table public.%I enable row level security', t.table_name);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t.table_name);
    execute format('grant select on table public.%I to authenticated, service_role', t.table_name);
    execute format('create trigger %I after insert on public.%I referencing new table as new_rows
      for each statement execute function private.area_write_guard()', t.table_name || v_kind || '_ins', t.table_name);
    execute format('create trigger %I after update on public.%I referencing old table as old_rows new table as new_rows
      for each statement execute function private.area_write_guard()', t.table_name || v_kind || '_upd', t.table_name);
    execute format('create trigger %I after delete on public.%I referencing old table as old_rows
      for each statement when (not private.deleting_company()) execute function private.area_write_guard()',
      t.table_name || v_kind || '_del', t.table_name);
    -- A new record, for every writer, the secret key included: refused while Documents is off.
    execute format('create trigger %I before insert on public.%I
      for each row execute function private.section_new_row_guard(''documents'')',
      t.table_name || '_section_new', t.table_name);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()',
      t.table_name || '_no_truncate', t.table_name);
    execute (
      select string_agg(format('alter table public.%I enable always trigger %I;', t.table_name, g), ' ')
      from unnest(array[
        t.table_name || v_kind || '_ins', t.table_name || v_kind || '_upd', t.table_name || v_kind || '_del',
        t.table_name || '_section_new', t.table_name || '_no_truncate', t.table_name || '_guard'
      ]) g
    );
    v_hidden := 'organisation_id not in (select private.hidden_area_org_ids(array[''people'']))';
    if t.own_column is not null then
      v_hidden := format('%s or %I in (select private.my_worker_ids())', v_hidden, t.own_column);
    end if;
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (%s)',
      t.table_name || '_area', t.table_name, v_hidden);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.section_off_org_ids(array[''documents''])))',
      t.table_name || '_section', t.table_name);
  end loop;
end;
$guards$;

-- ---------------------------------------------------------------------------------------------
-- 6. Who reads the tables
-- ---------------------------------------------------------------------------------------------

-- The types of the caller's companies that a reader of this kind opens. Read by the policies below.
create function private.open_document_type_ids(p_reader text[])
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.id
  from public.document_types t
  where t.organisation_id in (select private.user_org_ids())
    and case p_reader[1]
      when 'manager' then not t.restricted
      when 'line_manager' then not t.restricted and t.manager_reads
      when 'person' then not t.hr_only
      else false
    end
$$;
revoke all on function private.open_document_type_ids(text[]) from public, anon, authenticated, service_role;
grant execute on function private.open_document_type_ids(text[]) to authenticated;

-- One's own record while one still works there. A leaver's session ends with their status; this refuses
-- one that is somehow still open.
create function private.my_working_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select w.id from public.workers w
  where w.id in (select private.my_self_worker_ids()) and w.status = 'active'
$$;

-- The papers on the caller's own record.
create function private.my_own_staff_document_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select d.id from public.worker_documents d
  where d.organisation_id in (select private.user_org_ids())
    and d.worker_id in (select private.my_identity_worker_ids())
$$;

-- For the change log's policy, whose rows hold numbers as text: the caller's own records and the papers
-- on them, and the types that are ordinary now.
create function private.my_own_staff_document_keys()
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select i.id::text from private.my_identity_worker_ids() i(id)
  union all
  select d.id::text from private.my_own_staff_document_ids() d(id)
$$;
create function private.ordinary_document_type_keys()
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select t.id::text from public.document_types t
  where t.organisation_id in (select private.user_org_ids()) and not t.restricted
$$;
revoke all on function private.my_working_ids() from public, anon, authenticated, service_role;
revoke all on function private.my_own_staff_document_ids() from public, anon, authenticated, service_role;
revoke all on function private.my_own_staff_document_keys() from public, anon, authenticated, service_role;
revoke all on function private.ordinary_document_type_keys() from public, anon, authenticated, service_role;
grant execute on function private.my_working_ids() to authenticated;
grant execute on function private.my_own_staff_document_ids() to authenticated;
grant execute on function private.my_own_staff_document_keys() to authenticated;
grant execute on function private.ordinary_document_type_keys() to authenticated;

-- The change log's rows about staff documents: none for a role that hides People. An owner reads them
-- all. A super admin or an admin reads none about their own record, and an admin only those of a type
-- that was ordinary when the row was written and still is.
create policy audit_log_staff_documents on public.audit_log as restrictive for select to authenticated using (
  entity <> all (array['document_types', 'worker_documents', 'worker_document_files', 'worker_document_requests'])
  or (
    organisation_id not in (select private.hidden_area_org_ids(array['people']))
    and (
      organisation_id in (select private.role_org_ids(array['owner']))
      or (
        coalesce(after ->> 'worker_id', '') not in (select private.my_own_staff_document_keys())
        and coalesce(after ->> 'moved_to', '') not in (select private.my_own_staff_document_keys())
        and (
          organisation_id in (select private.role_org_ids(array['super_admin']))
          or (
            after ->> 'restricted' = 'false'
            and coalesce(after ->> 'document_type_id', entity_id::text)
              in (select private.ordinary_document_type_keys())
          )
        )
      )
    )
  )
);

create policy worker_documents_select on public.worker_documents for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner']))
  or (
    organisation_id in (select private.role_org_ids(array['hr']))
    and worker_id not in (select private.my_identity_worker_ids())
    -- Nor one taken off somebody else and put on their own record.
    and (moved_to is null or moved_to not in (select private.my_own_staff_document_ids()))
  )
  or (
    status <> 'withdrawn'
    and organisation_id in (select private.role_org_ids(array['admin', 'ops_manager']))
    and document_type_id in (select private.open_document_type_ids(array['manager']))
    and worker_id not in (select private.my_identity_worker_ids())
  )
  or (
    status <> 'withdrawn'
    and worker_id in (select private.my_reportee_ids())
    and document_type_id in (select private.open_document_type_ids(array['line_manager']))
    and worker_id not in (select private.my_identity_worker_ids())
  )
  or (
    status <> 'withdrawn'
    and worker_id in (select private.my_working_ids())
    and document_type_id in (select private.open_document_type_ids(array['person']))
  )
);

-- A file's row: for whoever reads an entry it is on (the subquery runs under their own policies).
create policy worker_document_files_select on public.worker_document_files for select to authenticated
  using (exists (
    select 1 from public.worker_documents d where d.file_id = worker_document_files.id
  ));

create policy worker_document_requests_select on public.worker_document_requests for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager']))
    or worker_id in (select private.my_working_ids())
  );

-- An "HR only" type's name is for the managers who keep the files.
create policy document_types_select on public.document_types for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager']))
  or (
    not hr_only
    and organisation_id in (select private.role_org_ids(array['line_manager', 'worker']))
  )
);

-- ---------------------------------------------------------------------------------------------
-- 7. Checks the functions share
-- ---------------------------------------------------------------------------------------------

-- Documents is on, People shows, and the caller holds one of these packs. Returns the caller.
create function private.staff_documents_caller(p_organisation_id uuid, p_packs text[])
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  perform private.staff_documents_not_lira();
  if v_uid is null or p_organisation_id is null or not private.has_role(p_organisation_id, p_packs) then
    raise exception 'Your role can''t do this with staff documents.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'documents');
  perform private.assert_area_visible(p_organisation_id, 'people');
  return v_uid;
end;
$$;

-- Nobody handles their own record, an owner included.
create function private.staff_documents_not_own(p_worker_ids uuid[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from private.my_identity_worker_ids() m(id) where m.id = any (p_worker_ids)) then
    raise exception 'Somebody else handles your own documents.' using errcode = 'MLSD7';
  end if;
end;
$$;

-- Whether this session opens an ordinary or a restricted paper of someone else's, as a manager.
create function private.opens_staff_documents(p_organisation_id uuid, p_restricted boolean)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.has_role(p_organisation_id, case when p_restricted
    then array['owner', 'hr'] else array['owner', 'hr', 'admin', 'ops_manager'] end)
$$;

-- An active type of the company, held so its settings can't change under what is being added.
create function private.staff_document_type_for_use(p_organisation_id uuid, p_type_id uuid)
returns public.document_types
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_type public.document_types;
begin
  select t.* into v_type from public.document_types t
  where t.organisation_id = p_organisation_id and t.id = p_type_id
  for share;
  if v_type.id is null or v_type.status <> 'active' then
    raise exception 'Choose one of the company''s document types.' using errcode = 'MLSD3';
  end if;
  return v_type;
end;
$$;

create function private.staff_document_dates_ok(
  p_organisation_id uuid, p_type public.document_types, p_issued_on date, p_expires_on date
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := private.org_today(p_organisation_id);
begin
  if p_type.needs_expiry and p_expires_on is null then
    raise exception 'This type needs an expiry date.' using errcode = 'MLSD5';
  end if;
  if p_issued_on > v_today then
    raise exception 'The issue date can''t be in the future.' using errcode = 'MLSD5';
  end if;
  if p_expires_on < p_issued_on then
    raise exception 'It can''t expire before it was issued.' using errcode = 'MLSD5';
  end if;
  if p_expires_on > v_today + 18263 or p_issued_on < v_today - 36525 then
    raise exception 'Check the dates.' using errcode = 'MLSD5';
  end if;
end;
$$;

-- One more paper for a person: at most 20 a day and 100 current. The person's lock is held. Never asked
-- of a correction: a limit must not keep a paper on the wrong person. What the person sent and what managers
-- added are counted apart, so neither uses up the other's day.
create function private.staff_documents_room(p_organisation_id uuid, p_worker_id uuid, p_source text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (
    select count(*) from public.worker_documents d
    where d.organisation_id = p_organisation_id and d.worker_id = p_worker_id
      and d.source = p_source and d.created_at > now() - interval '24 hours'
  ) >= 20 then
    raise exception 'That''s 20 documents for this person today. Try again tomorrow.' using errcode = 'MLSD6';
  end if;
  if (
    select count(*) from public.worker_documents d
    where d.organisation_id = p_organisation_id and d.worker_id = p_worker_id
      and d.status in ('waiting', 'active')
  ) >= 100 then
    raise exception 'This person has 100 current documents, the most the app keeps.' using errcode = 'MLSD6';
  end if;
end;
$$;

-- The current paper a new one takes the place of: the same person and type.
create function private.staff_document_replace(
  p_organisation_id uuid, p_worker_id uuid, p_type_id uuid, p_replaces uuid, p_by uuid, p_actor uuid
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_replaces is null then
    return;
  end if;
  update public.worker_documents d
  set status = 'replaced', replaced_from = d.status, replaced_by = p_by, ended_at = now(), ended_by = p_actor
  where d.organisation_id = p_organisation_id and d.id = p_replaces and d.worker_id = p_worker_id
    and d.document_type_id = p_type_id and d.status = 'active' and d.id <> p_by;
  if not found then
    raise exception 'The document it replaces isn''t current any more. Look again.' using errcode = 'MLSD2';
  end if;
end;
$$;

-- An accepted paper answers what was asked for.
create function private.staff_document_answers(p_document public.worker_documents, p_actor uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.worker_document_requests r
  set status = 'answered', document_id = p_document.id, closed_at = now(), closed_by = p_actor
  where r.organisation_id = p_document.organisation_id and r.worker_id = p_document.worker_id
    and r.document_type_id = p_document.document_type_id and r.status = 'open'
$$;

create function private.lock_staff_documents(p_worker_ids uuid[])
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  -- In one order, so two corrections never wait on each other.
  select pg_advisory_xact_lock(hashtextextended('staff_documents:' || w::text, 0))
  from (select distinct u as w from unnest(p_worker_ids) u where u is not null order by u) x
$$;

-- Who each "must have it" type is asked of, among the people still working here.
create function private.staff_documents_required(p_organisation_id uuid)
returns table (document_type_id uuid, worker_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  with t as materialized (
    select t.id, t.required_of, t.required_categories,
      case when t.required_of = 'departments' then array(
        select s.id from unnest(t.required_department_ids) u(id)
        cross join lateral private.department_subtree(p_organisation_id, u.id) s(id)
      ) end as departments
    from public.document_types t
    where t.organisation_id = p_organisation_id and t.status = 'active' and t.required_of <> 'nobody'
  )
  select t.id, w.id
  from t
  join public.workers w on w.organisation_id = p_organisation_id and w.status = 'active'
    and case t.required_of
      when 'everyone' then true
      when 'categories' then w.category = any (t.required_categories)
      else w.department_id = any (t.departments)
    end
$$;

-- ---------------------------------------------------------------------------------------------
-- 8. Document types: owner, super admin and HR
-- ---------------------------------------------------------------------------------------------

-- What a change opens to more people: how many papers, withdrawn ones aside.
create function private.document_type_opening(
  p_type public.document_types, p_restricted boolean, p_hr_only boolean, p_manager_reads boolean
)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when (p_type.restricted and not p_restricted) or (p_type.hr_only and not p_hr_only)
      or (p_manager_reads and not p_type.manager_reads)
    then (
      select count(*)::integer from public.worker_documents d
      where d.organisation_id = p_type.organisation_id and d.document_type_id = p_type.id
        and d.status <> 'withdrawn'
    ) else 0 end
$$;

-- Adds a type (p_type_id null) or changes one. Making it stricter works at once. Making it more open
-- needs p_files_seen, the number of papers that opens, as the person was shown it.
create function private.save_document_type(
  p_organisation_id uuid, p_type_id uuid, p_name text, p_restricted boolean, p_hr_only boolean,
  p_manager_reads boolean, p_needs_expiry boolean, p_required_of text,
  p_required_categories public.worker_category[], p_required_department_ids uuid[], p_warn_days integer,
  p_files_seen integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.staff_documents_caller(p_organisation_id, array['owner', 'hr']);
  v_type public.document_types;
  v_opens integer;
  v_categories public.worker_category[] := '{}';
  v_departments uuid[] := '{}';
  v_id uuid;
begin
  if p_restricted is null or p_hr_only is null or p_manager_reads is null or p_needs_expiry is null
    or p_required_of is null then
    raise exception 'Choose who opens it and who must have it.' using errcode = '22023';
  end if;
  if p_required_of = 'categories' then
    v_categories := array(select distinct c from unnest(p_required_categories) c where c is not null order by c);
  elsif p_required_of = 'departments' then
    v_departments := array(
      select d.id from public.departments d
      where d.organisation_id = p_organisation_id and d.id = any (p_required_department_ids)
      order by d.id
    );
    if cardinality(v_departments) <> (select count(distinct u) from unnest(p_required_department_ids) u) then
      raise exception 'Choose the company''s own departments.' using errcode = 'MLSD3';
    end if;
  end if;
  if p_type_id is null then
    perform pg_advisory_xact_lock(hashtextextended('document_types:' || p_organisation_id::text, 0));
    if (select count(*) from public.document_types t
        where t.organisation_id = p_organisation_id and t.status = 'active') >= 40 then
      raise exception 'A company keeps at most 40 document types. Archive one first.' using errcode = 'MLSD6';
    end if;
    insert into public.document_types (
      organisation_id, name, restricted, hr_only, manager_reads, needs_expiry, required_of,
      required_categories, required_department_ids, warn_days, created_by
    ) values (
      p_organisation_id, btrim(p_name), p_restricted, p_hr_only, p_manager_reads, p_needs_expiry,
      p_required_of, v_categories, v_departments, coalesce(p_warn_days, 30), v_uid
    ) returning id into v_id;
    return v_id;
  end if;

  select t.* into v_type from public.document_types t
  where t.organisation_id = p_organisation_id and t.id = p_type_id
  for update;
  if v_type.id is null or v_type.status <> 'active' then
    raise exception 'That document type isn''t in use.' using errcode = 'MLSD3';
  end if;
  v_opens := private.document_type_opening(v_type, p_restricted, p_hr_only, p_manager_reads);
  if v_opens > 0 and p_files_seen is distinct from v_opens then
    raise exception 'This opens % to more people. Check, then confirm.',
      case when v_opens = 1 then '1 file' else v_opens || ' files' end
      using errcode = 'MLSD8', detail = v_opens::text;
  end if;
  update public.document_types t
  set name = btrim(p_name), restricted = p_restricted, hr_only = p_hr_only, manager_reads = p_manager_reads,
      needs_expiry = p_needs_expiry, required_of = p_required_of, required_categories = v_categories,
      required_department_ids = v_departments, warn_days = coalesce(p_warn_days, 30)
  where t.id = v_type.id;
  -- Nobody is asked for a paper they couldn't see afterwards.
  if p_hr_only and not v_type.hr_only then
    update public.worker_document_requests r
    set status = 'cancelled', closed_at = now(), closed_by = v_uid
    where r.organisation_id = p_organisation_id and r.document_type_id = v_type.id and r.status = 'open';
  end if;
  return v_type.id;
end;
$$;

-- Archived: nothing new is added and nobody has to have it. What is on file stays, opened by the same people.
create function private.archive_document_type(p_organisation_id uuid, p_type_id uuid, p_archive boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.staff_documents_caller(p_organisation_id, array['owner', 'hr']);
begin
  perform pg_advisory_xact_lock(hashtextextended('document_types:' || p_organisation_id::text, 0));
  if p_archive is null then
    raise exception 'Choose archive or bring back.' using errcode = '22023';
  end if;
  if not p_archive and (select count(*) from public.document_types t
      where t.organisation_id = p_organisation_id and t.status = 'active' and t.id <> p_type_id) >= 40 then
    raise exception 'A company keeps at most 40 document types. Archive one first.' using errcode = 'MLSD6';
  end if;
  update public.document_types t
  set status = case when p_archive then 'archived' else 'active' end
  where t.organisation_id = p_organisation_id and t.id = p_type_id;
  if not found then
    raise exception 'That document type wasn''t found.' using errcode = 'MLSD3';
  end if;
  if p_archive then
    update public.worker_document_requests r
    set status = 'cancelled', closed_at = now(), closed_by = v_uid
    where r.organisation_id = p_organisation_id and r.document_type_id = p_type_id and r.status = 'open';
  end if;
end;
$$;

-- The four a company starts with, the first time Documents is turned on. Three are restricted.
create function private.seed_document_types(p_organisation_id uuid, p_actor uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.document_types (organisation_id, name, restricted, created_by)
  select p_organisation_id, x.name, x.restricted, p_actor
  from (values ('ID copy', true), ('Signed contract', true), ('Guarantor form', true),
    ('Reference letter', false)) x(name, restricted)
  where not exists (select 1 from public.document_types t where t.organisation_id = p_organisation_id)
$$;

do $patch$
begin
  perform private.patch_once('private.set_staff_part(uuid, text, boolean)'::regprocedure,
    $l$  perform private.log_audit_impl($l$,
    $l$  if p_part = 'documents' and p_enabled then
    perform private.seed_document_types(p_organisation_id, private.session_uid());
  end if;
  perform private.log_audit_impl($l$);
end;
$patch$;

-- ---------------------------------------------------------------------------------------------
-- 9. Adding a paper
-- ---------------------------------------------------------------------------------------------

-- Whether the caller may add this type to this person, as a manager or (p_own) as the person. Asked
-- before the upload starts, and again when the paper is added.
create function private.assert_may_add_staff_document(
  p_organisation_id uuid, p_worker_id uuid, p_type_id uuid, p_own boolean
)
returns public.document_types
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_type public.document_types;
begin
  if coalesce(p_own, false) then
    perform private.staff_documents_not_lira();
    perform private.assert_section_on(p_organisation_id, 'documents');
    -- MLCN1 or MLCN2 when the login isn't the employee's own, or they have left.
    if private.my_worker_in(p_organisation_id) is distinct from p_worker_id then
      raise exception 'You can add documents to your own file only.' using errcode = '42501';
    end if;
    v_type := private.staff_document_type_for_use(p_organisation_id, p_type_id);
    -- What the company asked for: a request, or a type they must have with none in date.
    if v_type.hr_only or not (
      exists (
        select 1 from public.worker_document_requests r
        where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
          and r.document_type_id = p_type_id and r.status = 'open'
      )
      or (
        exists (
          select 1 from private.staff_documents_required(p_organisation_id) q
          where q.document_type_id = p_type_id and q.worker_id = p_worker_id
        )
        and not exists (
          select 1 from public.worker_documents d
          where d.organisation_id = p_organisation_id and d.worker_id = p_worker_id
            and d.document_type_id = p_type_id and d.status = 'active'
            and (d.expires_on is null
              or d.expires_on - v_type.warn_days > private.org_today(p_organisation_id))
        )
      )
    ) then
      raise exception 'Your company hasn''t asked you for this document.' using errcode = 'MLSD9';
    end if;
    return v_type;
  end if;

  perform private.staff_documents_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  perform private.staff_documents_not_own(array[p_worker_id]);
  if not exists (
    select 1 from public.workers w where w.organisation_id = p_organisation_id and w.id = p_worker_id
  ) then
    raise exception 'That person wasn''t found.' using errcode = 'MLSD3';
  end if;
  v_type := private.staff_document_type_for_use(p_organisation_id, p_type_id);
  if not private.opens_staff_documents(p_organisation_id, v_type.restricted) then
    raise exception 'Only an owner, a super admin or HR adds this type of document.' using errcode = '42501';
  end if;
  return v_type;
end;
$$;

-- Starts an upload: where the file goes, for this person and type and nobody and nothing else. At most 20
-- for one person's record in a day; and 300 started by one manager, 20 by a person for their own. What a
-- person starts for themselves and what managers start are counted apart, so neither uses up the other.
create function private.start_worker_document_upload(
  p_organisation_id uuid, p_worker_id uuid, p_type_id uuid, p_file_ext text, p_own boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_own boolean := coalesce(p_own, false);
  v_id uuid;
begin
  perform private.assert_may_add_staff_document(p_organisation_id, p_worker_id, p_type_id, v_own);
  if p_file_ext is null or p_file_ext not in ('pdf', 'png', 'jpg') then
    raise exception 'Upload a PDF, PNG or JPEG file.' using errcode = 'MLSD4';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('staff_document_uploads:' || v_uid::text, 0));
  perform private.lock_staff_documents(array[p_worker_id]);
  if (
    select count(*) from private.staff_document_uploads u
    where u.organisation_id = p_organisation_id and u.worker_id = p_worker_id and u.own = v_own
      and u.created_at > now() - interval '24 hours'
  ) >= 20 then
    raise exception 'That''s 20 uploads for this person today. Try again tomorrow.' using errcode = 'MLSD6';
  end if;
  if (
    select count(*) from private.staff_document_uploads u
    where u.uploaded_by = v_uid and u.own = v_own and u.created_at > now() - interval '24 hours'
  ) >= (case when v_own then 20 else 300 end) then
    raise exception 'That''s the most files one person uploads in a day. Try again tomorrow.' using errcode = 'MLSD6';
  end if;
  insert into private.staff_document_uploads (organisation_id, worker_id, document_type_id, own, file_ext, uploaded_by)
  values (p_organisation_id, p_worker_id, p_type_id, v_own, p_file_ext, v_uid)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'path', p_organisation_id::text || '/' || v_id::text || '.' || p_file_ext);
end;
$$;

-- What the server found in an upload (the secret key only): it read the object back, checked its type
-- from its first bytes and its size, and worked out its fingerprint. Records no file yet.
create function private.check_worker_document_upload(
  p_organisation_id uuid, p_file_id uuid, p_actor uuid, p_size_bytes bigint, p_sha256 text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_upload private.staff_document_uploads;
  v_object record;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server checks files.' using errcode = '42501';
  end if;
  select u.* into v_upload from private.staff_document_uploads u
  where u.id = p_file_id and u.organisation_id = p_organisation_id and u.uploaded_by = p_actor
    and u.used_at is null
  for update;
  if v_upload.id is not null then
    select o.id, o.version, (o.metadata ->> 'size')::bigint as size, o.metadata ->> 'mimetype' as mime, o.created_at
    into v_object
    from storage.objects o
    where o.bucket_id = 'staff-documents'
      and o.name = p_organisation_id::text || '/' || p_file_id::text || '.' || v_upload.file_ext;
  end if;
  -- Not one the daily sweep may be about to take (2 hours).
  if v_object is null or v_object.created_at <= now() - interval '90 minutes' then
    raise exception 'The file didn''t arrive. Choose it again.' using errcode = 'MLSD4';
  end if;
  if v_object.size is distinct from p_size_bytes or v_object.size not between 1 and 10485760
    or v_object.mime is distinct from (case v_upload.file_ext when 'pdf' then 'application/pdf'
      when 'png' then 'image/png' else 'image/jpeg' end) then
    raise exception 'The upload doesn''t match the file chosen. Choose it again.' using errcode = 'MLSD4';
  end if;
  update private.staff_document_uploads u
  set size_bytes = p_size_bytes, sha256 = p_sha256, object_id = v_object.id, object_version = v_object.version,
    object_created_at = v_object.created_at, checked_at = now()
  where u.id = v_upload.id;
end;
$$;

-- An upload that was refused (the secret key only): what the server found in it is forgotten, so it can't
-- be added any more, and its place is returned for the server to delete. Nothing when it isn't that login's,
-- or its paper was added: the row's lock puts the two in order, so a file on record is never deleted.
create function private.refuse_worker_document_upload(p_organisation_id uuid, p_file_id uuid, p_actor uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_path text;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server checks files.' using errcode = '42501';
  end if;
  update private.staff_document_uploads u
  set size_bytes = null, sha256 = null, object_id = null, object_version = null, object_created_at = null,
    checked_at = null
  where u.id = p_file_id and u.organisation_id = p_organisation_id and u.uploaded_by = p_actor and u.used_at is null
  returning u.organisation_id::text || '/' || u.id::text || '.' || u.file_ext into v_path;
  return v_path;
end;
$$;

-- Records the checked file and puts it on the person, in one step: every check first, so a refusal
-- records nothing. A manager's counts at once and may take the place of a current one of its type
-- (p_replaces). The person's own waits for a check.
create function private.add_worker_document(
  p_organisation_id uuid, p_worker_id uuid, p_type_id uuid, p_file_id uuid, p_issued_on date,
  p_expires_on date, p_replaces uuid, p_own boolean
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_own boolean := coalesce(p_own, false);
  v_type public.document_types;
  v_upload private.staff_document_uploads;
  v_row public.worker_documents;
  v_id uuid := gen_random_uuid();
begin
  v_type := private.assert_may_add_staff_document(p_organisation_id, p_worker_id, p_type_id, v_own);
  perform private.staff_document_dates_ok(p_organisation_id, v_type, p_issued_on, p_expires_on);
  perform private.lock_staff_documents(array[p_worker_id]);
  -- The upload this same person started for this person and type, checked by the server, used once.
  select u.* into v_upload from private.staff_document_uploads u
  where u.id = p_file_id and u.organisation_id = p_organisation_id and u.uploaded_by = v_uid
    and u.worker_id = p_worker_id and u.document_type_id = p_type_id and u.own = v_own
    and u.used_at is null and u.checked_at > now() - interval '90 minutes'
  for update;
  -- And still the stored object the server looked at, too new for the daily sweep (2 hours).
  if v_upload.id is null or not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'staff-documents'
      and o.name = p_organisation_id::text || '/' || v_upload.id::text || '.' || v_upload.file_ext
      and o.id = v_upload.object_id and o.version is not distinct from v_upload.object_version
      and o.created_at = v_upload.object_created_at and o.created_at > now() - interval '90 minutes'
      and (o.metadata ->> 'size')::bigint = v_upload.size_bytes
  ) then
    raise exception 'That file can''t be used here. Upload it again.' using errcode = 'MLSD4';
  end if;
  -- A second upload of one's own takes the place of the one still waiting.
  if v_own then
    update public.worker_documents d
    set status = 'replaced', replaced_from = 'waiting', replaced_by = v_id, ended_at = now(), ended_by = v_uid
    where d.organisation_id = p_organisation_id and d.worker_id = p_worker_id
      and d.document_type_id = p_type_id and d.status = 'waiting';
  else
    perform private.staff_document_replace(p_organisation_id, p_worker_id, p_type_id, p_replaces, v_id, v_uid);
  end if;
  perform private.staff_documents_room(p_organisation_id, p_worker_id, case when v_own then 'worker' else 'manager' end);
  insert into public.worker_document_files (
    id, organisation_id, file_ext, mime_type, storage_path, size_bytes, sha256, uploaded_by
  ) values (
    v_upload.id, p_organisation_id, v_upload.file_ext,
    case v_upload.file_ext when 'pdf' then 'application/pdf' when 'png' then 'image/png' else 'image/jpeg' end,
    p_organisation_id::text || '/' || v_upload.id::text || '.' || v_upload.file_ext,
    v_upload.size_bytes, v_upload.sha256, v_uid
  );
  insert into public.worker_documents (
    id, organisation_id, worker_id, document_type_id, file_id, issued_on, expires_on, source, status, created_by
  ) values (
    v_id, p_organisation_id, p_worker_id, p_type_id, v_upload.id, p_issued_on, p_expires_on,
    case when v_own then 'worker' else 'manager' end, case when v_own then 'waiting' else 'active' end, v_uid
  ) returning * into v_row;
  update private.staff_document_uploads u set used_at = now() where u.id = v_upload.id;
  if v_row.status = 'active' then
    perform private.staff_document_answers(v_row, v_uid);
  end if;
  return v_id;
end;
$$;

-- Somebody else checks a person's own upload: accepted (its dates set, taking the place of p_replaces)
-- or turned down with a reason the person reads in the app.
create function private.check_worker_document(
  p_organisation_id uuid, p_document_id uuid, p_accept boolean, p_reason text, p_issued_on date,
  p_expires_on date, p_replaces uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.staff_documents_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  v_row public.worker_documents;
  v_type public.document_types;
  v_item uuid;
begin
  if p_accept is null then
    raise exception 'Accept it or turn it down.' using errcode = '22023';
  end if;
  select d.* into v_row from public.worker_documents d
  where d.organisation_id = p_organisation_id and d.id = p_document_id;
  if v_row.id is null then
    raise exception 'That document wasn''t found.' using errcode = 'MLSD2';
  end if;
  select t.* into v_type from public.document_types t where t.id = v_row.document_type_id for share;
  if not private.opens_staff_documents(p_organisation_id, v_type.restricted) then
    raise exception 'That document wasn''t found.' using errcode = 'MLSD2';
  end if;
  perform private.staff_documents_not_own(array[v_row.worker_id]);
  if v_row.created_by = v_uid then
    raise exception 'Somebody else checks what you uploaded.' using errcode = 'MLSD7';
  end if;
  perform private.lock_staff_documents(array[v_row.worker_id]);
  select d.* into v_row from public.worker_documents d where d.id = p_document_id for update;
  if v_row.status <> 'waiting' then
    raise exception 'That upload isn''t waiting for a check any more.' using errcode = 'MLSD2';
  end if;
  if p_accept then
    if v_type.status <> 'active' then
      raise exception 'That type is archived. Bring it back in Settings, or turn the upload down.' using errcode = 'MLSD3';
    end if;
    perform private.staff_document_dates_ok(p_organisation_id, v_type, p_issued_on, p_expires_on);
    perform private.staff_document_replace(
      p_organisation_id, v_row.worker_id, v_row.document_type_id, p_replaces, v_row.id, v_uid);
    update public.worker_documents d
    set status = 'active', checked_by = v_uid, checked_at = now(), issued_on = p_issued_on, expires_on = p_expires_on
    where d.id = v_row.id returning * into v_row;
    perform private.staff_document_answers(v_row, v_uid);
    return jsonb_build_object('status', 'active');
  end if;
  update public.worker_documents d
  set status = 'rejected', checked_by = v_uid, checked_at = now(), ended_at = now(), ended_by = v_uid,
      reason = btrim(coalesce(p_reason, ''))
  where d.id = v_row.id;
  -- The type's name and the reason stay in the app's own page.
  insert into public.inbox_items (organisation_id, worker_id, kind, title, body, link_path)
  values (p_organisation_id, v_row.worker_id, 'document_rejected', 'A document wasn''t accepted',
    'Open My documents to see why, then send it again.', '/m/me/documents')
  returning id into v_item;
  return jsonb_build_object('status', 'rejected', 'worker_id', v_row.worker_id, 'item_id', v_item);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 10. A wrong upload: owner, super admin and HR
-- ---------------------------------------------------------------------------------------------

-- The entry is withdrawn with a reason and opens for nobody from then on.
--   wrong_person: a new entry on the right person, with the same file.
--   wrong_details: a new entry on the same person, with the right type or dates.
--   wrong_file: nothing in its place.
-- A paper this one had taken the place of comes back.
create function private.correct_worker_document(
  p_organisation_id uuid, p_document_id uuid, p_kind text, p_reason text, p_to_worker_id uuid,
  p_to_type_id uuid, p_issued_on date, p_expires_on date, p_replaces uuid
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.staff_documents_caller(p_organisation_id, array['owner', 'hr']);
  v_reason text := btrim(coalesce(p_reason, ''));
  v_row public.worker_documents;
  v_new public.worker_documents;
  v_type public.document_types;
  v_id uuid;
  v_to uuid;
  v_restricted boolean;
begin
  if p_kind is null or p_kind not in ('wrong_person', 'wrong_details', 'wrong_file') then
    raise exception 'Say what is wrong with it.' using errcode = '22023';
  end if;
  if char_length(v_reason) not between 1 and 300 or private.has_personal_number(v_reason) then
    raise exception 'Say why, in up to 300 characters and with no personal numbers.' using errcode = '22023';
  end if;
  select d.* into v_row from public.worker_documents d
  where d.organisation_id = p_organisation_id and d.id = p_document_id;
  if v_row.id is null then
    raise exception 'That document wasn''t found.' using errcode = 'MLSD2';
  end if;
  v_to := case p_kind when 'wrong_person' then p_to_worker_id when 'wrong_details' then v_row.worker_id end;
  perform private.staff_documents_not_own(array[v_row.worker_id, v_to]);
  if p_kind <> 'wrong_file' then
    if v_to is null or (p_kind = 'wrong_person') = (v_to = v_row.worker_id) or not exists (
      select 1 from public.workers w where w.organisation_id = p_organisation_id and w.id = v_to
    ) then
      raise exception 'Choose the person it belongs to.' using errcode = 'MLSD3';
    end if;
    v_type := private.staff_document_type_for_use(p_organisation_id, coalesce(p_to_type_id, v_row.document_type_id));
    perform private.staff_document_dates_ok(p_organisation_id, v_type, p_issued_on, p_expires_on);
    v_id := gen_random_uuid();
  end if;
  perform private.lock_staff_documents(array[v_row.worker_id, v_to]);
  select d.* into v_row from public.worker_documents d where d.id = p_document_id for update;
  if v_row.status = 'withdrawn' or (p_kind = 'wrong_details' and v_row.status not in ('waiting', 'active')) then
    raise exception 'That document was changed already. Look again.' using errcode = 'MLSD2';
  end if;

  -- The log keeps the reason's words only when neither the old type nor the right one is restricted.
  select coalesce(bool_or(t.restricted), true) into v_restricted
  from public.document_types t where t.id in (v_row.document_type_id, v_type.id);
  perform set_config('metalira.staff_document_restricted', case when v_restricted then 'on' else '' end, true);
  update public.worker_documents d
  set status = 'withdrawn', withdrawn_kind = p_kind, reason = v_reason, moved_to = v_id,
      ended_at = now(), ended_by = v_uid, replaced_by = null, replaced_from = null
  where d.id = v_row.id;
  perform set_config('metalira.staff_document_restricted', '', true);
  -- What it had replaced: back in place; or, when this one was replaced itself or is only corrected
  -- within its type, replaced by the one that took its place.
  if v_row.status = 'replaced' or (p_kind = 'wrong_details' and v_type.id = v_row.document_type_id) then
    update public.worker_documents d
    set replaced_by = coalesce(v_row.replaced_by, v_id)
    where d.organisation_id = p_organisation_id and d.replaced_by = v_row.id;
  else
    update public.worker_documents d
    set status = d.replaced_from, replaced_from = null, replaced_by = null, ended_at = null, ended_by = null
    where d.organisation_id = p_organisation_id and d.replaced_by = v_row.id;
  end if;
  -- What it had answered is answered by another current paper of the type, if the person has one.
  update public.worker_document_requests r
  set document_id = (
    select a.id from public.worker_documents a
    where a.organisation_id = r.organisation_id and a.worker_id = r.worker_id
      and a.document_type_id = r.document_type_id and a.status = 'active'
    order by a.created_at desc, a.id limit 1)
  where r.organisation_id = p_organisation_id and r.document_id = v_row.id and r.status = 'answered'
    and exists (
      select 1 from public.worker_documents a
      where a.organisation_id = r.organisation_id and a.worker_id = r.worker_id
        and a.document_type_id = r.document_type_id and a.status = 'active');
  -- Else it is asked for again, unless it was asked for again already or can't be asked now.
  update public.worker_document_requests r
  set status = 'open', document_id = null, closed_at = null, closed_by = null
  where r.organisation_id = p_organisation_id and r.document_id = v_row.id and r.status = 'answered'
    and not exists (
      select 1 from public.worker_document_requests o
      where o.organisation_id = r.organisation_id and o.worker_id = r.worker_id
        and o.document_type_id = r.document_type_id and o.status = 'open')
    and exists (
      select 1 from public.document_types t where t.id = r.document_type_id and t.status = 'active' and not t.hr_only)
    and exists (select 1 from public.workers w where w.id = r.worker_id and w.status = 'active')
    and r.id = (
      select x.id from public.worker_document_requests x
      where x.organisation_id = p_organisation_id and x.document_id = v_row.id
      order by x.created_at desc, x.id limit 1);
  if v_id is null then
    return null;
  end if;

  perform private.staff_document_replace(p_organisation_id, v_to, v_type.id, p_replaces, v_id, v_uid);
  insert into public.worker_documents (
    id, organisation_id, worker_id, document_type_id, file_id, issued_on, expires_on, source, status,
    moved_from, created_by
  ) values (
    v_id, p_organisation_id, v_to, v_type.id, v_row.file_id, p_issued_on, p_expires_on, 'moved', 'active',
    v_row.id, v_uid
  ) returning * into v_new;
  perform private.staff_document_answers(v_new, v_uid);
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 11. Asking for a paper
-- ---------------------------------------------------------------------------------------------

-- One inbox item a person, naming what is asked for; the server emails after, without the names. At
-- most 3 a person a day, and the same type not twice in 3 days. A person who can't be asked is skipped
-- with the reason; the rest are asked.
create function private.request_worker_documents(p_organisation_id uuid, p_worker_ids uuid[], p_type_ids uuid[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.staff_documents_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  v_workers uuid[] := array(select distinct u from unnest(p_worker_ids) u where u is not null order by u);
  v_types uuid[] := array(select distinct u from unnest(p_type_ids) u where u is not null order by u);
  v_worker uuid;
  v_ask uuid[];
  v_names text;
  v_item uuid;
  v_out jsonb := '[]'::jsonb;
begin
  if cardinality(v_workers) not between 1 and 200 or cardinality(v_types) not between 1 and 10 then
    raise exception 'Ask 1 to 200 people for 1 to 10 documents at a time.' using errcode = '22023';
  end if;
  if (
    select count(*) from public.document_types t
    where t.organisation_id = p_organisation_id and t.id = any (v_types) and t.status = 'active'
      and not t.hr_only and private.opens_staff_documents(p_organisation_id, t.restricted)
  ) <> cardinality(v_types) then
    raise exception 'Choose types you can open, and none marked HR only.' using errcode = 'MLSD3';
  end if;
  perform private.lock_staff_documents(v_workers);
  foreach v_worker in array v_workers loop
    if v_worker in (select private.my_identity_worker_ids()) then
      v_out := v_out || jsonb_build_object('worker_id', v_worker, 'status', 'own');
      continue;
    end if;
    if not exists (
      select 1 from public.workers w
      where w.organisation_id = p_organisation_id and w.id = v_worker and w.status = 'active'
    ) then
      v_out := v_out || jsonb_build_object('worker_id', v_worker, 'status', 'left');
      continue;
    end if;
    v_ask := array(
      select u from unnest(v_types) u
      where not exists (
        select 1 from public.worker_document_requests r
        where r.organisation_id = p_organisation_id and r.worker_id = v_worker and r.document_type_id = u
          and r.status = 'open' and r.created_at > now() - interval '3 days'
      ) and not exists (
        select 1 from public.worker_documents d
        where d.organisation_id = p_organisation_id and d.worker_id = v_worker and d.document_type_id = u
          and d.status = 'waiting'
      )
    );
    if cardinality(v_ask) = 0 then
      v_out := v_out || jsonb_build_object('worker_id', v_worker, 'status', 'asked');
      continue;
    end if;
    if (
      select count(distinct r.inbox_item_id) from public.worker_document_requests r
      where r.organisation_id = p_organisation_id and r.worker_id = v_worker
        and r.created_at > now() - interval '24 hours'
    ) >= 3 then
      v_out := v_out || jsonb_build_object('worker_id', v_worker, 'status', 'capped');
      continue;
    end if;
    select string_agg(t.name, ', ' order by lower(t.name)) into v_names
    from public.document_types t where t.id = any (v_ask);
    insert into public.inbox_items (organisation_id, worker_id, kind, title, body, link_path)
    values (p_organisation_id, v_worker, 'document_request',
      case when cardinality(v_ask) = 1 then 'Your company asks for a document'
        else 'Your company asks for ' || cardinality(v_ask) || ' documents' end,
      'Please upload: ' || v_names || '. Open My documents to send a photo or a PDF.', '/m/me/documents')
    returning id into v_item;
    update public.worker_document_requests r
    set status = 'cancelled', closed_at = now(), closed_by = v_uid
    where r.organisation_id = p_organisation_id and r.worker_id = v_worker
      and r.document_type_id = any (v_ask) and r.status = 'open';
    insert into public.worker_document_requests (organisation_id, worker_id, document_type_id, inbox_item_id, requested_by)
    select p_organisation_id, v_worker, u, v_item, v_uid from unnest(v_ask) u;
    v_out := v_out || jsonb_build_object('worker_id', v_worker, 'status', 'sent', 'item_id', v_item,
      'asked', cardinality(v_ask));
  end loop;
  return v_out;
end;
$$;

create function private.cancel_worker_document_request(p_organisation_id uuid, p_request_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.staff_documents_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  v_worker uuid;
begin
  select r.worker_id into v_worker from public.worker_document_requests r
  join public.document_types t on t.id = r.document_type_id
  where r.organisation_id = p_organisation_id and r.id = p_request_id
    and private.opens_staff_documents(p_organisation_id, t.restricted);
  perform private.staff_documents_not_own(array[v_worker]);
  update public.worker_document_requests r
  set status = 'cancelled', closed_at = now(), closed_by = v_uid
  where r.organisation_id = p_organisation_id and r.id = p_request_id and r.worker_id = v_worker and r.status = 'open';
  if not found then
    raise exception 'That request isn''t open any more.' using errcode = 'MLSD2';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 12. Opening a file
-- ---------------------------------------------------------------------------------------------

-- Whether this session opens this paper now: 'manager', 'person', or null. The table's own policy, in one place.
create function private.staff_document_way_in(p_document public.worker_documents, p_own boolean)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_document.status = 'withdrawn' or private.section_off(p_document.organisation_id, 'documents') then null
    when coalesce(p_own, false) then case
      when p_document.worker_id in (select private.my_working_ids()) and not t.hr_only then 'person' end
    when private.member_area_hidden(p_document.organisation_id, private.session_uid(), 'people') then null
    when private.has_role(p_document.organisation_id, array['owner']) then 'manager'
    when p_document.worker_id in (select private.my_identity_worker_ids()) then null
    when private.opens_staff_documents(p_document.organisation_id, t.restricted) then 'manager'
    when not t.restricted and t.manager_reads and p_document.worker_id in (select private.my_reportee_ids())
      then 'manager'
  end
  from public.document_types t
  where t.id = p_document.document_type_id
$$;

-- Asked for just before a link is made: at most 60 an hour, and an audit row for a manager.
create function private.open_worker_document(p_organisation_id uuid, p_document_id uuid, p_own boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_row public.worker_documents;
  v_way text;
begin
  perform private.staff_documents_not_lira();
  select d.* into v_row from public.worker_documents d
  where d.organisation_id = p_organisation_id and d.id = p_document_id;
  if v_uid is not null and v_row.id is not null then
    v_way := private.staff_document_way_in(v_row, p_own);
  end if;
  if v_way is null then
    raise exception 'You can''t open that document.' using errcode = 'MLSD2';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('staff_document_opens:' || v_uid::text, 0));
  delete from private.staff_document_opens o where o.user_id = v_uid and o.at < now() - interval '1 day';
  if (select count(*) from private.staff_document_opens o
      where o.user_id = v_uid and o.at > now() - interval '1 hour') >= 60 then
    raise exception 'You opened 60 files in the last hour. Try again later.' using errcode = 'MLSD6';
  end if;
  insert into private.staff_document_opens (user_id, document_id, own)
  values (v_uid, v_row.id, coalesce(p_own, false));
  if v_way = 'manager' then
    insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
    values (p_organisation_id, v_uid, 'worker_document.opened', 'worker_documents', v_row.id,
      jsonb_build_object('worker_id', v_row.worker_id, 'document_type_id', v_row.document_type_id,
        'restricted', (select t.restricted from public.document_types t where t.id = v_row.document_type_id)));
  end if;
end;
$$;

-- Where the file is, for the server that streams it, checked again at that moment: a type made
-- stricter, or a paper withdrawn, a second ago is closed even to a link already made. Only for the login
-- that opened this paper, this way, in the last 2 minutes.
create function private.worker_document_file(p_organisation_id uuid, p_document_id uuid, p_own boolean)
returns table (storage_path text, mime_type text, file_ext text, size_bytes bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_row public.worker_documents;
begin
  perform private.staff_documents_not_lira();
  select d.* into v_row from public.worker_documents d
  where d.organisation_id = p_organisation_id and d.id = p_document_id;
  if private.session_uid() is null or v_row.id is null or private.staff_document_way_in(v_row, p_own) is null
    or not exists (
      select 1 from private.staff_document_opens o
      where o.user_id = private.session_uid() and o.document_id = v_row.id
        and o.own = coalesce(p_own, false) and o.at > now() - interval '2 minutes'
    ) then
    raise exception 'You can''t open that document.' using errcode = 'MLSD2';
  end if;
  return query
  select f.storage_path, f.mime_type, f.file_ext, f.size_bytes
  from public.worker_document_files f where f.id = v_row.file_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 13. The lists on screen
-- ---------------------------------------------------------------------------------------------

-- One person's papers, for their page. Someone who may not open a restricted one gets its type, that it
-- is on file and its expiry, and nothing else.
create function private.person_documents(p_organisation_id uuid, p_worker_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- Any manager may be somebody's line manager, Finance too (U.5): what they see is decided below.
  v_uid uuid := private.staff_documents_caller(p_organisation_id, private.manager_packs()::text[]);
  v_owner boolean := private.has_role(p_organisation_id, array['owner']);
  v_hr boolean := private.has_role(p_organisation_id, array['owner', 'hr']);
  v_admin boolean := private.has_role(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  v_team boolean := p_worker_id in (select private.my_reportee_ids());
  v_own boolean := p_worker_id in (select private.my_identity_worker_ids());
  v_active boolean;
begin
  select w.status = 'active' into v_active from public.workers w
  where w.organisation_id = p_organisation_id and w.id = p_worker_id;
  if v_active is null or not (v_admin or v_team) then
    raise exception 'That person wasn''t found.' using errcode = 'MLSD2';
  end if;
  -- One's own record from this side: an owner reads it and changes nothing; anyone else uses My documents.
  if v_own and not v_owner then
    return jsonb_build_object('own', true, 'documents', '[]'::jsonb, 'types', '[]'::jsonb,
      'missing', '[]'::jsonb, 'requests', '[]'::jsonb);
  end if;
  return jsonb_build_object(
    'own', v_own,
    'documents', coalesce((
      select jsonb_agg(case when x.opens then jsonb_build_object(
          'id', x.id, 'type_id', x.document_type_id, 'type', x.type_name, 'restricted', x.restricted,
          'status', x.status, 'issued_on', x.issued_on, 'expires_on', x.expires_on, 'warn_days', x.warn_days,
          'opens', x.status <> 'withdrawn', 'source', x.source, 'created_at', x.created_at,
          'reason', x.reason, 'withdrawn_kind', x.withdrawn_kind, 'ended_at', x.ended_at,
          -- "Who moved it": managers read each other's names elsewhere too.
          'ended_by', case when x.status = 'withdrawn' then (
            select p.full_name from public.profiles p where p.user_id = x.ended_by) end,
          'mine', x.created_by = v_uid
        ) else jsonb_build_object(
          'id', x.id, 'type_id', x.document_type_id, 'type', x.type_name, 'restricted', true,
          'status', 'active', 'expires_on', x.expires_on, 'warn_days', x.warn_days, 'opens', false
        ) end order by x.created_at desc, x.id)
      from (
        select d.*, t.name as type_name, t.restricted, t.warn_days,
          v_hr or (not t.restricted and (v_admin or (v_team and t.manager_reads))) as opens
        from public.worker_documents d
        join public.document_types t on t.id = d.document_type_id
        where d.organisation_id = p_organisation_id and d.worker_id = p_worker_id
          and (v_owner or d.moved_to is null or d.moved_to not in (select private.my_own_staff_document_ids()))
        order by (d.status in ('waiting', 'active')) desc, d.created_at desc, d.id
        limit 400
      ) x
      where case when x.opens then x.status <> 'withdrawn' or v_hr else v_admin and x.status = 'active' end
    ), '[]'::jsonb),
    -- What the caller may add.
    'types', case when v_own or not v_admin then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'restricted', t.restricted,
        'hr_only', t.hr_only, 'needs_expiry', t.needs_expiry) order by lower(t.name))
      from public.document_types t
      where t.organisation_id = p_organisation_id and t.status = 'active' and (v_hr or not t.restricted)
    ), '[]'::jsonb) end,
    'missing', case when not v_admin then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('type_id', t.id, 'type', t.name,
        'can_ask', not t.hr_only and not v_own and (v_hr or not t.restricted)) order by lower(t.name))
      from private.staff_documents_required(p_organisation_id) q
      join public.document_types t on t.id = q.document_type_id
      where q.worker_id = p_worker_id and not exists (
        select 1 from public.worker_documents d
        where d.organisation_id = p_organisation_id and d.worker_id = p_worker_id
          and d.document_type_id = t.id and d.status = 'active'
      )
    ), '[]'::jsonb) end,
    'requests', case when not v_admin then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'type_id', t.id, 'type', t.name, 'asked_on', r.created_at,
        'can_cancel', not v_own and (v_hr or not t.restricted)) order by r.created_at desc)
      from public.worker_document_requests r
      join public.document_types t on t.id = r.document_type_id
      where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id and r.status = 'open'
    ), '[]'::jsonb) end
  );
end;
$$;

-- Whose paper of a type is near or past its date: for each person and type, the current one that lasts
-- longest, when even that one is inside the type's warning days. One pass over the company's papers.
create function private.staff_documents_running_out(p_organisation_id uuid, p_today date)
returns table (id uuid, worker_id uuid, document_type_id uuid, expires_on date, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  with latest as materialized (
    select distinct on (d.worker_id, d.document_type_id)
      d.id, d.worker_id, d.document_type_id, d.expires_on, d.created_at
    from public.worker_documents d
    where d.organisation_id = p_organisation_id and d.status = 'active'
    order by d.worker_id, d.document_type_id, d.expires_on desc nulls first, d.created_at desc
  )
  select l.id, l.worker_id, l.document_type_id, l.expires_on, l.created_at
  from latest l
  join public.document_types t on t.id = l.document_type_id and t.status = 'active'
  where l.expires_on - t.warn_days <= p_today
$$;

-- People > Documents and Lira's read: who is missing a paper they must have ('missing'), whose is near
-- or past its date ('expiring'), and which uploads wait for a check ('waiting', those the caller may
-- check: anybody else's aren't mentioned). p_department includes the departments under it. p_lira: restricted types the caller can't open
-- are counted and not named.
create function private.staff_documents(
  p_organisation_id uuid, p_list text, p_department_id uuid, p_category public.worker_category,
  p_type_id uuid, p_limit integer, p_offset integer, p_lira boolean
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_hr boolean;
  v_owner boolean;
  v_today date := private.org_today(p_organisation_id);
  v_out jsonb;
begin
  -- As staff_documents_caller, but a read Lira may make.
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']) then
    raise exception 'Your role can''t do this with staff documents.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'documents');
  perform private.assert_area_visible(p_organisation_id, 'people');
  if p_list is null or p_list not in ('missing', 'expiring', 'waiting') then
    raise exception 'Choose missing, expiring or waiting.' using errcode = '22023';
  end if;
  v_hr := private.has_role(p_organisation_id, array['owner', 'hr']);
  v_owner := private.has_role(p_organisation_id, array['owner']);
  with rows as materialized (
    select null::uuid as id, q.worker_id, q.document_type_id, null::date as expires_on, null::timestamptz as created_at
    from private.staff_documents_required(p_organisation_id) q
    where p_list = 'missing' and not exists (
      select 1 from public.worker_documents d
      where d.organisation_id = p_organisation_id and d.worker_id = q.worker_id
        and d.document_type_id = q.document_type_id and d.status = 'active'
    )
    union all
    select x.id, x.worker_id, x.document_type_id, x.expires_on, x.created_at
    from private.staff_documents_running_out(p_organisation_id, v_today) x
    where p_list = 'expiring'
    union all
    select d.id, d.worker_id, d.document_type_id, d.expires_on, d.created_at
    from public.worker_documents d
    where p_list = 'waiting' and d.organisation_id = p_organisation_id and d.status = 'waiting'
      and d.created_by <> v_uid
  ),
  picked as materialized (
    select r.*, t.name as type_name, t.restricted, t.hr_only, w.first_name, w.last_name, w.staff_id,
      v_hr or not t.restricted as opens
    from rows r
    join public.document_types t on t.id = r.document_type_id
    join public.workers w on w.organisation_id = p_organisation_id and w.id = r.worker_id and w.status = 'active'
    where (p_type_id is null or r.document_type_id = p_type_id)
      and (p_category is null or w.category = p_category)
      and (p_department_id is null or w.department_id in (
        select private.department_subtree(p_organisation_id, p_department_id)))
      -- One's own papers are in My documents, but for an owner.
      and (v_owner or r.worker_id not in (select private.my_identity_worker_ids()))
  ),
  shown as materialized (
    select * from picked p where p.opens or not (p_list = 'waiting' or coalesce(p_lira, false))
  )
  select jsonb_build_object(
    'total', (select count(*) from shown),
    'people', (select count(distinct s.worker_id) from shown s),
    -- Never of uploads waiting: that one waits is HR's to know.
    'not_named', case when p_list = 'waiting' then 0
      else (select count(*) from picked) - (select count(*) from shown) end,
    'rows', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', x.id, 'worker_id', x.worker_id, 'name', btrim(x.first_name || ' ' || x.last_name),
        'staff_id', x.staff_id, 'type_id', x.document_type_id, 'type', x.type_name,
        'expires_on', x.expires_on, 'created_at', x.created_at, 'opens', x.opens,
        'can_ask', x.opens and not x.hr_only and x.worker_id not in (select private.my_identity_worker_ids()),
        'asked_on', (
          select max(r.created_at) from public.worker_document_requests r
          where r.organisation_id = p_organisation_id and r.worker_id = x.worker_id
            and r.document_type_id = x.document_type_id and r.status = 'open')
      )) order by x.n)
      from (
        select s.*, row_number() over (
          order by s.expires_on nulls last, case when p_list = 'waiting' then s.created_at end,
            lower(s.last_name), lower(s.first_name), s.worker_id, lower(s.type_name), s.id
        ) as n
        from shown s
        order by n
        limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
      ) x
    ), '[]'::jsonb)
  ) into v_out;
  return v_out;
end;
$$;

-- For Home and the morning email: uploads this manager may check, and papers near or past their date.
create function private.staff_document_counts_for(p_organisation_id uuid, p_user_id uuid, p_hr boolean)
returns table (waiting integer, expiring integer)
language sql
stable
security definer
set search_path = ''
as $$
  select
    (select count(*)::integer
     from public.worker_documents d
     join public.document_types t on t.id = d.document_type_id
     join public.workers w on w.organisation_id = d.organisation_id and w.id = d.worker_id and w.status = 'active'
     where d.organisation_id = p_organisation_id and d.status = 'waiting' and d.created_by <> p_user_id
       and (p_hr or not t.restricted)
       and d.worker_id not in (select private.identity_worker_ids_for(p_user_id))),
    (select count(*)::integer
     from private.staff_documents_running_out(p_organisation_id, private.org_today(p_organisation_id)) x
     join public.workers w on w.organisation_id = p_organisation_id and w.id = x.worker_id and w.status = 'active'
     where x.worker_id not in (select private.identity_worker_ids_for(p_user_id)))
$$;

create function private.staff_document_counts(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.staff_documents_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
begin
  return (
    select jsonb_build_object('waiting', c.waiting, 'expiring', c.expiring)
    from private.staff_document_counts_for(
      p_organisation_id, v_uid, private.has_role(p_organisation_id, array['owner', 'hr'])) c
  );
end;
$$;

-- The person's own: what is asked for, and what is on file. Nothing of a withdrawn entry, and nothing
-- of a type marked "HR only".
create function private.my_documents(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_today date := private.org_today(p_organisation_id);
begin
  perform private.assert_section_on(p_organisation_id, 'documents');
  -- MLCN2 for somebody who left.
  v_worker := private.my_worker_in(p_organisation_id);
  return jsonb_build_object(
    'worker_id', v_worker,
    'asked', coalesce((
      select jsonb_agg(jsonb_build_object('type_id', t.id, 'type', t.name, 'needs_expiry', t.needs_expiry,
        'asked_on', r.created_at, 'waiting', exists (
          select 1 from public.worker_documents d
          where d.organisation_id = p_organisation_id and d.worker_id = v_worker
            and d.document_type_id = t.id and d.status = 'waiting')
      ) order by r.created_at nulls last, lower(t.name))
      from public.document_types t
      left join public.worker_document_requests r
        on r.organisation_id = p_organisation_id and r.worker_id = v_worker
        and r.document_type_id = t.id and r.status = 'open'
      where t.organisation_id = p_organisation_id and t.status = 'active' and not t.hr_only
        and (r.id is not null or (
          exists (
            select 1 from private.staff_documents_required(p_organisation_id) q
            where q.document_type_id = t.id and q.worker_id = v_worker
          )
          and not exists (
            select 1 from public.worker_documents d
            where d.organisation_id = p_organisation_id and d.worker_id = v_worker
              and d.document_type_id = t.id and d.status = 'active'
              and (d.expires_on is null or d.expires_on - t.warn_days > v_today)
          )
        ))
    ), '[]'::jsonb),
    'documents', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.id, 'type_id', x.document_type_id, 'type', x.type_name,
        'status', x.status, 'issued_on', x.issued_on, 'expires_on', x.expires_on, 'warn_days', x.warn_days,
        'created_at', x.created_at, 'reason', x.reason, 'ended_at', x.ended_at) order by x.created_at desc, x.id)
      from (
        select d.*, t.name as type_name, t.warn_days
        from public.worker_documents d
        join public.document_types t on t.id = d.document_type_id and not t.hr_only
        where d.organisation_id = p_organisation_id and d.worker_id = v_worker and d.status <> 'withdrawn'
        order by (d.status in ('waiting', 'active')) desc, d.created_at desc, d.id
        limit 200
      ) x
    ), '[]'::jsonb)
  );
end;
$$;

-- Uploads that never became a paper, for the daily sweep (the secret key only). A file on record is always
-- on one (worker_document_files_on_a_paper). Started uploads are forgotten after 2 days.
create function private.orphan_staff_document_objects(p_limit integer)
returns setof text
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server sweeps uploads.' using errcode = '42501';
  end if;
  delete from private.staff_document_uploads u where u.created_at < now() - interval '2 days';
  return query
  select o.name from storage.objects o
  where o.bucket_id = 'staff-documents' and o.created_at < now() - interval '2 hours'
    and not exists (select 1 from public.worker_document_files f where f.storage_path = o.name)
  order by o.created_at
  limit least(greatest(coalesce(p_limit, 500), 1), 1000);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 14. Public wrappers and grants
-- ---------------------------------------------------------------------------------------------

create function public.save_document_type(
  p_organisation_id uuid, p_name text, p_restricted boolean, p_hr_only boolean, p_manager_reads boolean,
  p_needs_expiry boolean, p_required_of text, p_type_id uuid default null,
  p_required_categories public.worker_category[] default null, p_required_department_ids uuid[] default null,
  p_warn_days integer default null, p_files_seen integer default null
)
returns uuid language sql set search_path = '' as $$
  select private.save_document_type(p_organisation_id, p_type_id, p_name, p_restricted, p_hr_only,
    p_manager_reads, p_needs_expiry, p_required_of, coalesce(p_required_categories, '{}'),
    coalesce(p_required_department_ids, '{}'), p_warn_days, p_files_seen)
$$;
create function public.archive_document_type(p_organisation_id uuid, p_type_id uuid, p_archive boolean)
returns void language sql set search_path = '' as $$
  select private.archive_document_type(p_organisation_id, p_type_id, p_archive)
$$;
create function public.start_worker_document_upload(
  p_organisation_id uuid, p_worker_id uuid, p_type_id uuid, p_file_ext text, p_own boolean default false
)
returns jsonb language sql set search_path = '' as $$
  select private.start_worker_document_upload(p_organisation_id, p_worker_id, p_type_id, p_file_ext, p_own)
$$;
create function public.check_worker_document_upload(
  p_organisation_id uuid, p_file_id uuid, p_actor uuid, p_size_bytes bigint, p_sha256 text
)
returns void language sql set search_path = '' as $$
  select private.check_worker_document_upload(p_organisation_id, p_file_id, p_actor, p_size_bytes, p_sha256)
$$;
create function public.refuse_worker_document_upload(p_organisation_id uuid, p_file_id uuid, p_actor uuid)
returns text language sql set search_path = '' as $$
  select private.refuse_worker_document_upload(p_organisation_id, p_file_id, p_actor)
$$;
create function public.add_worker_document(
  p_organisation_id uuid, p_worker_id uuid, p_type_id uuid, p_file_id uuid, p_issued_on date default null,
  p_expires_on date default null, p_replaces uuid default null, p_own boolean default false
)
returns uuid language sql set search_path = '' as $$
  select private.add_worker_document(p_organisation_id, p_worker_id, p_type_id, p_file_id, p_issued_on,
    p_expires_on, p_replaces, p_own)
$$;
create function public.check_worker_document(
  p_organisation_id uuid, p_document_id uuid, p_accept boolean, p_reason text default null,
  p_issued_on date default null, p_expires_on date default null, p_replaces uuid default null
)
returns jsonb language sql set search_path = '' as $$
  select private.check_worker_document(p_organisation_id, p_document_id, p_accept, p_reason, p_issued_on,
    p_expires_on, p_replaces)
$$;
create function public.correct_worker_document(
  p_organisation_id uuid, p_document_id uuid, p_kind text, p_reason text, p_to_worker_id uuid default null,
  p_to_type_id uuid default null, p_issued_on date default null, p_expires_on date default null,
  p_replaces uuid default null
)
returns uuid language sql set search_path = '' as $$
  select private.correct_worker_document(p_organisation_id, p_document_id, p_kind, p_reason, p_to_worker_id,
    p_to_type_id, p_issued_on, p_expires_on, p_replaces)
$$;
create function public.request_worker_documents(p_organisation_id uuid, p_worker_ids uuid[], p_type_ids uuid[])
returns jsonb language sql set search_path = '' as $$
  select private.request_worker_documents(p_organisation_id, p_worker_ids, p_type_ids)
$$;
create function public.cancel_worker_document_request(p_organisation_id uuid, p_request_id uuid)
returns void language sql set search_path = '' as $$
  select private.cancel_worker_document_request(p_organisation_id, p_request_id)
$$;
create function public.open_worker_document(p_organisation_id uuid, p_document_id uuid, p_own boolean default false)
returns void language sql set search_path = '' as $$
  select private.open_worker_document(p_organisation_id, p_document_id, p_own)
$$;
create function public.worker_document_file(p_organisation_id uuid, p_document_id uuid, p_own boolean default false)
returns table (storage_path text, mime_type text, file_ext text, size_bytes bigint)
language sql stable set search_path = '' as $$
  select * from private.worker_document_file(p_organisation_id, p_document_id, p_own)
$$;
create function public.person_documents(p_organisation_id uuid, p_worker_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select private.person_documents(p_organisation_id, p_worker_id)
$$;
create function public.staff_documents(
  p_organisation_id uuid, p_list text, p_department_id uuid default null,
  p_category public.worker_category default null, p_type_id uuid default null, p_limit integer default 50,
  p_offset integer default 0, p_lira boolean default false
)
returns jsonb language sql stable set search_path = '' as $$
  select private.staff_documents(p_organisation_id, p_list, p_department_id, p_category, p_type_id, p_limit,
    p_offset, p_lira)
$$;
create function public.staff_document_counts(p_organisation_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select private.staff_document_counts(p_organisation_id)
$$;
create function public.my_documents(p_organisation_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select private.my_documents(p_organisation_id)
$$;
create function public.orphan_staff_document_objects(p_limit integer default 500)
returns setof text language sql set search_path = '' as $$
  select private.orphan_staff_document_objects(p_limit)
$$;

do $grants$
declare
  v_fn regprocedure;
  v_open constant text[] := array[
    'save_document_type', 'archive_document_type', 'start_worker_document_upload',
    'add_worker_document', 'check_worker_document', 'correct_worker_document', 'request_worker_documents',
    'cancel_worker_document_request', 'open_worker_document', 'worker_document_file', 'person_documents',
    'staff_documents', 'staff_document_counts', 'my_documents'
  ];
  v_server constant text[] := array['check_worker_document_upload', 'refuse_worker_document_upload', 'orphan_staff_document_objects'];
  v_inner constant text[] := array[
    'staff_documents_caller', 'assert_may_add_staff_document', 'staff_documents_not_own', 'opens_staff_documents', 'staff_document_type_for_use',
    'staff_document_dates_ok', 'staff_documents_room', 'staff_document_replace', 'staff_document_answers',
    'lock_staff_documents', 'staff_documents_required', 'document_type_opening', 'seed_document_types',
    'staff_document_way_in', 'staff_document_counts_for', 'staff_documents_running_out'
  ];
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_open || v_server || v_inner)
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
end;
$grants$;

-- ---------------------------------------------------------------------------------------------
-- 15. The morning email, Metalira support's counts, and the exports
-- ---------------------------------------------------------------------------------------------

do $patch$
begin
  perform private.patch_once(
    'private.daily_digest_facts(uuid, uuid, text[], boolean, date, date, date, date, uuid[])'::regprocedure,
    $l$  if 'worker_invites' = any (v_keys) then$l$,
    $l$  -- 2.1. Counts only, and only of papers this manager may check or be told about.
  if 'staff_documents' = any (v_keys) and not private.section_off(p_organisation_id, 'documents')
    and v_m.packs::text[] && array['owner', 'hr', 'admin', 'ops_manager']
    and not private.member_area_hidden(p_organisation_id, p_user_id, 'people') then
    select c.waiting, c.expiring into v_n, v_n2
    from private.staff_document_counts_for(
      p_organisation_id, p_user_id, v_m.packs::text[] && array['owner', 'hr']) c;
    v_out := v_out || jsonb_build_object('documents_waiting', v_n, 'documents_expiring', v_n2);
  end if;

  if 'worker_invites' = any (v_keys) then$l$);

  -- How many files and how big. Never a type, a person or a date.
  perform private.patch_once('private.platform_admin_customer(uuid)'::regprocedure,
    $l$    'sites', (select count(*) from public.sites st where st.organisation_id = p_organisation_id),$l$,
    $l$    'sites', (select count(*) from public.sites st where st.organisation_id = p_organisation_id),
    'staff_documents', (select count(*) from public.worker_document_files f -- 2.1
      where f.organisation_id = p_organisation_id),
    'staff_document_bytes', (select coalesce(sum(f.size_bytes), 0) from public.worker_document_files f
      where f.organisation_id = p_organisation_id),$l$);
end;
$patch$;

-- The stored file in a company's copy: every one for an owner. A super admin's copy has the files whose
-- current entry is somebody else's; their own papers, and withdrawn ones, are an owner's to download.
create function private.staff_file_in_company_copy(p_organisation_id uuid, p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.worker_document_files f
    where f.organisation_id = p_organisation_id and f.storage_path = p_name
      and (
        private.has_role(p_organisation_id, array['owner'])
        or exists (
          select 1 from public.worker_documents d
          where d.file_id = f.id and d.status <> 'withdrawn'
            and d.worker_id not in (select private.my_identity_worker_ids())
        )
      )
  )
$$;
revoke all on function private.staff_file_in_company_copy(uuid, text) from public, anon, authenticated, service_role;

do $patch$
begin
  perform private.patch_once('private.data_export_buckets()'::regprocedure,
    $l$    'payroll-relief-proofs'$l$, $l$    'payroll-relief-proofs', 'staff-documents'$l$);
  perform private.patch_once('private.data_export_bucket_area(text)'::regprocedure,
    $l$    when 'certificates' then 'people'$l$,
    $l$    when 'certificates' then 'people'
    when 'staff-documents' then 'people'$l$);
  perform private.patch_once('private.data_export_object_shown(uuid, text, text)'::regprocedure,
    $l$    and (
      p_bucket <> 'incident-photos'$l$,
    $l$    and (p_bucket <> 'staff-documents' or private.staff_file_in_company_copy(p_organisation_id, p_name)) -- 2.1
    and (
      p_bucket <> 'incident-photos'$l$);

  -- One person's copy: their papers, "HR only" ones too. Never one that was withdrawn: it was put on
  -- them by mistake and is somebody else's. Whoever makes the copy may open them all (owner, super
  -- admin, HR), and only an owner makes one of their own record.
  perform private.patch_once('private.data_export_worker_files(uuid)'::regprocedure,
    $l$    union all
    select 'set-off-agreements',$l$,
    $l$    union all
    select 'staff-documents', f.storage_path, f.size_bytes, 'staff_document', null -- 2.1
    from public.worker_documents d
    join public.worker_document_files f on f.organisation_id = d.organisation_id and f.id = d.file_id
    where d.organisation_id = v_org and d.worker_id = v_worker and d.status <> 'withdrawn'
    union all
    select 'set-off-agreements',$l$);
  perform private.patch_once(
    'private.data_export_worker_audit(uuid, timestamptz, uuid, integer)'::regprocedure,
    $l$    and a.entity not in ('incidents', 'incident_notes', 'incident_photos')$l$,
    $l$    and a.entity not in ('incidents', 'incident_notes', 'incident_photos')
    -- 2.1: what happened to a paper that was never theirs.
    and not (a.entity = 'worker_documents' and exists (
      select 1 from public.worker_documents d where d.id = a.entity_id and d.status = 'withdrawn'))$l$);
  -- A part of the files (below) holds no tables.
  perform private.patch_once('private.data_export_off_tables(uuid, text)'::regprocedure,
    $l$  v_owner boolean := private.has_role(v_export.organisation_id, array['owner', 'super_admin']);
begin$l$,
    $l$  v_owner boolean := private.has_role(v_export.organisation_id, array['owner', 'super_admin']);
begin
  if v_export.part is not null then -- 2.1
    raise exception 'This export has expired. Start it again.' using errcode = 'MLDX6';
  end if;$l$);
  perform private.patch_once(
    'private.data_export_rows(uuid, text, text, text, uuid, integer, integer)'::regprocedure,
    $l$  if p_table is null or not exists ($l$,
    $l$  if v_export.part is not null then -- 2.1
    raise exception 'This export has expired. Start it again.' using errcode = 'MLDX6';
  end if;
  if p_table is null or not exists ($l$);
  -- While Documents is off the tables come this way, past their policies.
  perform private.patch_once(
    'private.data_export_rows(uuid, text, text, text, uuid, integer, integer)'::regprocedure,
    $l$      when p_table in ('bank_verification_uploads', 'cost_evidence_uploads') then 'and t.uploaded_by = $6'$l$,
    $l$      when p_table in ('bank_verification_uploads', 'cost_evidence_uploads') then 'and t.uploaded_by = $6'
      -- 2.1
      when p_table = 'worker_documents' and p_kind = 'worker' then 'and t.status <> ''withdrawn'''
      when p_table in ('worker_documents', 'worker_document_files')
        and not private.has_role(v_export.organisation_id, array['owner'])
        then case p_table when 'worker_documents'
          then 'and t.worker_id not in (select private.my_identity_worker_ids())
            and (t.moved_to is null or t.moved_to not in (select private.my_own_staff_document_ids()))'
          else 'and private.staff_file_in_company_copy(t.organisation_id, t.storage_path)' end$l$);
end;
$patch$;

-- Files in parts. The company's files go past what one download carries, so they are cut into parts by
-- the year each was stored, and a year into parts of about 500 MB or 2,000 files, oldest first. New files
-- go at the end, so a part already downloaded stays the same.
alter table public.data_exports add column part text
  constraint data_exports_part_format check (
    part is null or (kind = 'company' and with_files and part ~ '^[0-9]{4}-[0-9]{1,4}$')
  );
comment on column public.data_exports.part is
  'Slice 2.1: one part of the company''s files ("2026-3"), with no tables. Null for a whole export.';

-- The files a company export carries, as private.data_export_object_shown decides one at a time, for the
-- whole company at once: that check takes about a millisecond a file, too slow for tens of thousands.
create function private.data_export_shown_objects(p_organisation_id uuid)
returns table (bucket text, name text, size_bytes bigint, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  with open_buckets as materialized (
    select b.bucket from unnest(private.data_export_buckets()) b(bucket)
    where private.data_export_bucket_area(b.bucket) is not null
      and not private.role_hides_areas(
        p_organisation_id, private.session_uid(), array[private.data_export_bucket_area(b.bucket)])
  ),
  staff_files as materialized (
    select f.storage_path from public.worker_document_files f
    where f.organisation_id = p_organisation_id
      and (
        (select private.has_role(p_organisation_id, array['owner']))
        or f.id in (
          select d.file_id from public.worker_documents d
          where d.organisation_id = p_organisation_id and d.status <> 'withdrawn'
            and d.worker_id not in (select private.my_identity_worker_ids())
        )
      )
  )
  select o.bucket_id::text, o.name::text, coalesce((o.metadata ->> 'size')::bigint, 0), o.created_at
  from storage.objects o
  where o.bucket_id in (select b.bucket from open_buckets b)
    and o.name like p_organisation_id::text || '/%'
    and private.data_export_name_ok(p_organisation_id, o.name)
    and case o.bucket_id
      when 'staff-documents' then o.name in (select f.storage_path from staff_files f)
      when 'incident-photos' then private.data_export_object_shown(p_organisation_id, o.bucket_id, o.name)
      else true
    end
$$;
revoke all on function private.data_export_shown_objects(uuid) from public, anon, authenticated, service_role;

create function private.data_export_file_parts(p_organisation_id uuid)
returns table (part text, bucket text, name text, size_bytes bigint)
language sql
stable
security definer
set search_path = ''
as $$
  with f as (
    select o.bucket, o.name, o.created_at, o.size_bytes,
      to_char(o.created_at at time zone 'UTC', 'YYYY') as y
    from private.data_export_shown_objects(p_organisation_id) o
  ),
  s as (
    -- Each file counts as 250,000 bytes at least, which makes 500 MB at most 2,000 files.
    select f.*, coalesce(sum(greatest(f.size_bytes, 250000)) over (
      partition by f.y order by f.created_at, f.bucket, f.name rows between unbounded preceding and 1 preceding
    ), 0) as before
    from f
  )
  select s.y || '-' || (floor(s.before / 500000000) + 1)::text, s.bucket, s.name, s.size_bytes
  from s
$$;
revoke all on function private.data_export_file_parts(uuid) from public, anon, authenticated, service_role;

create function private.data_export_parts(p_organisation_id uuid)
returns table (part text, files bigint, size_bytes bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only an owner or a super admin can export the company''s data.' using errcode = '42501';
  end if;
  return query
  select p.part, count(*)::bigint, sum(p.size_bytes)::bigint
  from private.data_export_file_parts(p_organisation_id) p
  group by p.part
  order by split_part(p.part, '-', 1), split_part(p.part, '-', 2)::integer;
end;
$$;

-- Begins the download of one part. The same people and refusals as the company's export, with its own
-- limit: 30 an hour and 100 a day for the company.
create function private.data_export_begin_part(p_organisation_id uuid, p_part text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_id uuid;
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Data exports are made on screen, not through Lira.' using errcode = 'MLDX0';
  end if;
  if v_uid is null then
    raise exception 'Sign in to export data.' using errcode = 'MLDX1';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only an owner or a super admin can export the company''s data.' using errcode = '42501';
  end if;
  if p_organisation_id in (select private.hidden_all_area_org_ids(array['settings'])) then
    raise exception 'Your role doesn''t show Settings.' using errcode = 'MLAR1';
  end if;
  if p_part is null or p_part !~ '^[0-9]{4}-[0-9]{1,4}$' then
    raise exception 'Choose one of the parts.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('data_export:company:' || p_organisation_id::text, 0));
  if (
    select count(*) from public.data_exports e
    where e.organisation_id = p_organisation_id and e.part is not null and e.built_at > now() - interval '1 hour'
  ) >= 30 or (
    select count(*) from public.data_exports e
    where e.organisation_id = p_organisation_id and e.part is not null and e.built_at > now() - interval '1 day'
  ) >= 100 then
    raise exception 'The company''s files can be downloaded at most 30 parts an hour and 100 a day.'
      using errcode = 'MLDX4';
  end if;
  insert into public.data_exports (organisation_id, kind, with_files, part, built_by)
  values (p_organisation_id, 'company', true, p_part, v_uid)
  returning id into v_id;
  return v_id;
end;
$$;

create function public.data_export_parts(p_organisation_id uuid)
returns table (part text, files bigint, size_bytes bigint)
language sql stable set search_path = '' as $$ select * from private.data_export_parts(p_organisation_id) $$;
create function public.begin_data_export_part(p_organisation_id uuid, p_part text)
returns uuid language sql set search_path = '' as $$ select private.data_export_begin_part(p_organisation_id, p_part) $$;
revoke all on function private.data_export_parts(uuid) from public, anon, authenticated, service_role;
revoke all on function public.data_export_parts(uuid) from public, anon, authenticated, service_role;
revoke all on function private.data_export_begin_part(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.begin_data_export_part(uuid, text) from public, anon, authenticated, service_role;
grant execute on function private.data_export_parts(uuid) to authenticated;
grant execute on function public.data_export_parts(uuid) to authenticated;
grant execute on function private.data_export_begin_part(uuid, text) to authenticated;
grant execute on function public.begin_data_export_part(uuid, text) to authenticated;

do $patch$
declare
  v_fn constant regprocedure := 'private.data_export_begin(uuid, text, uuid, boolean)'::regprocedure;
  v_line constant text := $l$where e.organisation_id = p_organisation_id and e.kind = 'company'$l$;
  v_def text := pg_catalog.pg_get_functiondef(v_fn);
begin
  -- A part doesn't use up the whole exports' own limit: the hour's and the day's count.
  if (length(v_def) - length(replace(v_def, v_line, ''))) / length(v_line) <> 2 then
    raise exception '%: expected this exactly twice: %', v_fn, v_line;
  end if;
  execute replace(v_def, v_line, v_line || ' and e.part is null');

  perform private.patch_once('private.data_export_storage_summary(uuid)'::regprocedure,
    $l$  select count(*)::bigint, coalesce(sum((o.metadata ->> 'size')::bigint), 0)::bigint
  from storage.objects o
  where o.bucket_id = any (private.data_export_buckets())
    and o.name like p_organisation_id::text || '/%'
    and private.data_export_object_shown(p_organisation_id, o.bucket_id, o.name);$l$,
    $l$  select count(*)::bigint, coalesce(sum(o.size_bytes), 0)::bigint
  from private.data_export_shown_objects(p_organisation_id) o; -- 2.1$l$);

  perform private.patch_once('private.data_export_storage_objects(uuid, text, text, integer)'::regprocedure,
    $l$  return query
  select o.bucket_id::text,$l$,
    $l$  if v_export.part is not null then -- 2.1
    return query
    select p.bucket, p.name, p.size_bytes
    from private.data_export_file_parts(v_export.organisation_id) p
    where p.part = v_export.part
      and (p_after_bucket is null or (p.bucket, p.name) > (p_after_bucket, coalesce(p_after_name, '')))
    order by p.bucket, p.name
    limit least(greatest(coalesce(p_limit, 1000), 1), 1000);
    return;
  end if;
  return query
  select o.bucket_id::text,$l$);
end;
$patch$;

-- The log's rows about staff documents and the switch are written only by the change itself.
do $patch$
begin
  perform private.patch_once('public.log_audit(uuid, text, text, uuid, jsonb, jsonb, text)'::regprocedure,
    $l$  or p_action = 'payroll.run_left_out'$l$,
    $l$  or p_action = 'payroll.run_left_out'
  -- 2.1
  or p_action like 'worker\_document%'
  or p_action like 'document\_type%'
  or p_action = 'company.staff_part_changed'
  or p_entity in ('document_types', 'worker_documents', 'worker_document_files', 'worker_document_requests')$l$);
end;
$patch$;

drop function private.patch_once(regprocedure, text, text);
