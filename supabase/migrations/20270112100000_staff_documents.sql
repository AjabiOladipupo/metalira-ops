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

drop function private.patch_once(regprocedure, text, text);
