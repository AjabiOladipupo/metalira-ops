-- Slice 5.3a: headcount plan (docs/PHASE_12_WAVE_5.md "5.3a Headcount plan").
--
-- How many people a branch (a site or office) or a department should have, from a month, for one job
-- title or for everyone there, against how many it has. A plan line is a dated version: the newest
-- entry for the latest month at or before the month shown counts, and "no plan" is an entry too.
-- Entries are insert-only, so nothing planned is ever rewritten. Counts only: no money, no names.
-- Nothing here touches pay, rotas, contracts or anyone's record.
--
-- Off for every company until an owner or an admin turns Headcount plan on (set_staff_part, slice 2.1).
-- Who: owner, super admin and HR read and write. Admins, Finance, ops managers, line managers, limited
-- branch managers, workers, Metalira support and Lira: none.
--
-- Error codes: MLNH0 never through Lira; MLNH1 something entered that can't be used; MLNH2 the limit;
-- MLNH3 the plan of the company doesn't include it; MLNH4 entries are never changed.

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
-- 1. The switch. Each patch keeps the text it hangs on, so slices 5.2 and 5.5 compose with it.
-- =============================================================================================

alter table public.organisations add column headcount_enabled boolean not null default false;
comment on column public.organisations.headcount_enabled is
  'Slice 5.3a: Headcount plan. Off until an owner or an admin turns it on (set_staff_part). Off deletes nothing.';

do $constraints$
declare
  c record;
  v_def text;
begin
  for c in
    select x.conname, x.conrelid::regclass as tbl, pg_get_constraintdef(x.oid) as def
    from pg_constraint x
    where x.conname in ('organisations_staff_parts_used_value', 'organisations_modules_locked_value',
      'section_tables_sections_check')
  loop
    v_def := replace(c.def, '''equipment''::text', '''equipment''::text, ''headcount''::text');
    if v_def = c.def then
      raise exception '%: no list of parts found', c.conname;
    end if;
    execute format('alter table %s drop constraint %I', c.tbl, c.conname);
    execute format('alter table %s add constraint %I %s', c.tbl, c.conname, v_def);
  end loop;
end;
$constraints$;

-- Plans: Workforce, Operations and Complete (and the trial of one of them). Not Services.
create function private.headcount_plan_ok(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (
    select 1 from public.company_subscriptions s
    where s.organisation_id = p_organisation_id and (
      (s.status = 'trialing' and s.chosen_plan_code = 'services')
      or (s.status <> 'trialing' and s.plan_code = 'services'
        and coalesce(s.chosen_plan_code, 'services') = 'services')))
$$;
revoke all on function private.headcount_plan_ok(uuid) from public, anon, authenticated, service_role;

do $patch$
declare
  v_set constant regprocedure := 'private.set_staff_part(uuid, text, boolean)'::regprocedure;
  v_admin constant regprocedure := 'private.platform_admin_set_module(uuid, text, boolean, text)'::regprocedure;
begin
  perform private.patch_once('private.staff_parts()'::regprocedure,
    $l$'documents', $l$, $l$'headcount', 'documents', $l$);
  perform private.patch_once('private.staff_part_on(public.organisations, text)'::regprocedure,
    $l$when 'letters' then p_org.letters_enabled$l$,
    $l$when 'headcount' then p_org.headcount_enabled -- 5.3a
    when 'letters' then p_org.letters_enabled$l$);
  perform private.patch_once('private.section_off_org_ids(text[])'::regprocedure,
    $l$or (not (o.equipment_enabled and o.people_enabled) and 'equipment' = any (p_sections))$l$,
    $l$or (not (o.equipment_enabled and o.people_enabled) and 'equipment' = any (p_sections))
      or (not (o.headcount_enabled and o.people_enabled) and 'headcount' = any (p_sections)) /* 5.3a */$l$);
  perform private.patch_once('private.areas_off_message(uuid, text[])'::regprocedure,
    $l$when 'equipment' then 'Equipment is' $l$,
    $l$when 'headcount' then 'Headcount plan is' when 'equipment' then 'Equipment is' $l$);
  perform private.patch_once('private.areas_off_message(uuid, text[])'::regprocedure,
    $l$when 'equipment' then 'it' $l$,
    $l$when 'headcount' then 'it' when 'equipment' then 'it' $l$);

  perform private.patch_once(v_set, $l$v_was := case p_part$l$,
    $l$if p_part = 'headcount' and p_enabled and not private.headcount_plan_ok(p_organisation_id) then -- 5.3a
    raise exception 'Headcount plan comes with the Workforce, Operations and Complete plans.' using errcode = 'MLNH3';
  end if;
  v_was := case p_part$l$);
  perform private.patch_once(v_set, $l$when 'letters' then v_org.letters_enabled$l$,
    $l$when 'headcount' then v_org.headcount_enabled when 'letters' then v_org.letters_enabled$l$);
  perform private.patch_once(v_set, $l$      staff_parts_used = case$l$,
    $l$      headcount_enabled = case when p_part = 'headcount' then p_enabled else o.headcount_enabled end, -- 5.3a
      staff_parts_used = case$l$);

  perform private.patch_once(v_admin, $l$when 'letters' then v_org.letters_enabled$l$,
    $l$when 'headcount' then v_org.headcount_enabled when 'letters' then v_org.letters_enabled$l$);
  perform private.patch_once(v_admin, $l$      letters_enabled = o.letters_enabled and not ($l$,
    $l$      headcount_enabled = o.headcount_enabled and not (p_module = 'headcount' and not p_enabled), -- 5.3a
      letters_enabled = o.letters_enabled and not ($l$);
  perform private.patch_once('private.platform_admin_customer(uuid)'::regprocedure,
    $l$'letters', v_org.letters_enabled$l$,
    $l$'headcount', v_org.headcount_enabled, 'letters', v_org.letters_enabled$l$);
end;
$patch$;

-- =============================================================================================
-- 2. The plan
-- =============================================================================================

-- The place is checked when a line is entered, not by a foreign key: a department that is later
-- deleted takes its lines off the screen and nothing else.
create table public.headcount_plan_entries (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  seq bigint generated always as identity,
  site_id uuid,
  department_id uuid,
  job_title text
    constraint headcount_plan_entries_title check (
      job_title = btrim(job_title)
      and char_length(job_title) between 1 and 200
      and job_title !~ '[\x01-\x1f\x7f-\x9f<>]'
      and job_title !~* '(://|www\.)'
      and not private.has_personal_number(job_title)
    ),
  from_month date not null
    constraint headcount_plan_entries_month check (extract(day from from_month) = 1),
  -- Null: no plan for this line from this month.
  planned integer constraint headcount_plan_entries_planned check (planned between 0 and 10000),
  created_by uuid,
  created_at timestamptz not null default now(),
  constraint headcount_plan_entries_place check (num_nonnulls(site_id, department_id) = 1)
);
create index headcount_plan_entries_org_idx on public.headcount_plan_entries (organisation_id);
comment on table public.headcount_plan_entries is
  'Slice 5.3a: planned people at a site or department from a month. Insert-only; the newest entry counts.';

create function private.headcount_entries_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'A plan entry is never changed. Enter the new number instead.' using errcode = 'MLNH4';
end;
$$;
revoke all on function private.headcount_entries_guard() from public, anon, authenticated, service_role;

create trigger headcount_plan_entries_guard before update on public.headcount_plan_entries
  for each row execute function private.headcount_entries_guard();
create trigger headcount_plan_entries_guard_delete before delete on public.headcount_plan_entries
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.headcount_entries_guard();
create trigger headcount_plan_entries_audit after insert on public.headcount_plan_entries
  for each row execute function private.audit_row_change();
alter table public.headcount_plan_entries enable always trigger headcount_plan_entries_guard;
alter table public.headcount_plan_entries enable always trigger headcount_plan_entries_guard_delete;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('headcount_plan_entries', '{people}', '{people}', null, false);
insert into private.section_tables (table_name, sections) values
  ('headcount_plan_entries', '{headcount}');

do $guards$
declare
  t constant text := 'headcount_plan_entries';
begin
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
    for each row execute function private.section_new_row_guard(''headcount'')', t || '_section_new', t);
  execute format('create trigger %I before truncate on public.%I
    for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
  execute (
    select string_agg(format('alter table public.%I enable always trigger %I;', t, g), ' ')
    from unnest(array[t || '_area_ins', t || '_area_upd', t || '_area_del', t || '_section_new', t || '_no_truncate']) g
  );
  execute format('create policy %I on public.%I as restrictive for select to authenticated using (
    organisation_id not in (select private.section_off_org_ids(array[''headcount''])))', t || '_section', t);
  execute format('create policy %I on public.%I as restrictive for select to authenticated using (
    organisation_id not in (select private.hidden_area_org_ids(array[''people''])))', t || '_area', t);
  execute format('create policy %I on public.%I for select to authenticated using (
    organisation_id in (select private.role_org_ids(array[''owner'', ''hr''])))', t || '_select', t);
end;
$guards$;

-- =============================================================================================
-- 3. Writing and reading, as the person (definers behind invoker wrappers)
-- =============================================================================================

create function private.headcount_scope(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'The headcount plan is used on screen, not through Lira.' using errcode = 'MLNH0';
  end if;
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner or HR can use the headcount plan.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'headcount');
  perform private.assert_area_visible(p_organisation_id, 'people');
  -- A company that moved to Services after switching it on.
  if not private.headcount_plan_ok(p_organisation_id) then
    raise exception 'Headcount plan comes with the Workforce, Operations and Complete plans.' using errcode = 'MLNH3';
  end if;
end;
$$;

create function private.set_headcount_plan(
  p_organisation_id uuid, p_site_id uuid, p_department_id uuid, p_job_title text,
  p_from_month date, p_planned integer
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_title text := nullif(btrim(regexp_replace(coalesce(p_job_title, ''), '\s+', ' ', 'g')), '');
  v_now date;
  v_id uuid;
begin
  perform private.headcount_scope(p_organisation_id);
  v_now := date_trunc('month', private.org_today(p_organisation_id))::date;
  if num_nonnulls(p_site_id, p_department_id) <> 1 then
    raise exception 'Choose one branch or one department.' using errcode = 'MLNH1';
  end if;
  if p_site_id is not null and not exists (
    select 1 from public.sites s
    where s.organisation_id = p_organisation_id and s.id = p_site_id
      and s.name <> 'No fixed site') then
    raise exception 'That branch wasn''t found.' using errcode = 'MLNH1';
  end if;
  if p_department_id is not null and not exists (
    select 1 from public.departments d
    where d.organisation_id = p_organisation_id and d.id = p_department_id) then
    raise exception 'That department wasn''t found.' using errcode = 'MLNH1';
  end if;
  -- Past months are history: a plan is set from this month to three years ahead.
  if p_from_month is null or extract(day from p_from_month) <> 1
    or p_from_month < v_now or p_from_month > v_now + interval '36 months' then
    raise exception 'Choose a month from this one to three years ahead.' using errcode = 'MLNH1';
  end if;
  if p_planned is not null and (p_planned < 0 or p_planned > 10000) then
    raise exception 'Enter a number from 0 to 10,000.' using errcode = 'MLNH1';
  end if;
  if v_title is not null and (char_length(v_title) > 200 or v_title ~ '[\x01-\x1f\x7f-\x9f<>]'
    or v_title ~* '(://|www\.)' or private.has_personal_number(v_title)) then
    raise exception 'Check the job title: no numbers like phone or account numbers, links, < or >.'
      using errcode = 'MLNH1';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('headcount:' || p_organisation_id::text, 0));
  if (select count(*) from public.headcount_plan_entries e
      where e.organisation_id = p_organisation_id) >= 2000 then
    raise exception 'The plan is full: 2,000 entries is the most one company keeps.' using errcode = 'MLNH2';
  end if;

  insert into public.headcount_plan_entries
    (organisation_id, site_id, department_id, job_title, from_month, planned, created_by)
  values (p_organisation_id, p_site_id, p_department_id, v_title, p_from_month, p_planned,
    private.session_uid())
  returning id into v_id;
  return v_id;
end;
$$;

-- One document, so the Data API's 1,000-row cap never cuts it. For each line with a plan in any month
-- shown: its planned and actual people per month, and its dated changes. Actual is who is employed on
-- the month's last day (today for this month), mapped to the branch then, or in the department (and
-- those under it) and with the job title as recorded now.
create function private.headcount_view(p_organisation_id uuid, p_first_month date, p_months integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_out jsonb;
begin
  perform private.headcount_scope(p_organisation_id);
  if p_first_month is null or extract(day from p_first_month) <> 1
    or p_months is null or p_months < 1 or p_months > 12 then
    raise exception 'Choose the months.' using errcode = 'MLNH1';
  end if;
  v_today := private.org_today(p_organisation_id);

  with months as (
    select m::date as month,
      case when m::date = date_trunc('month', v_today)::date then v_today
        else (m + interval '1 month - 1 day')::date end as on_day
    from generate_series(p_first_month::timestamp,
      p_first_month::timestamp + make_interval(months => p_months - 1), interval '1 month') m
  ), entries as materialized (
    -- The newest entry for each line and month it starts from.
    select distinct on (e.site_id, e.department_id, private.title_key(e.job_title), e.from_month)
      e.site_id, e.department_id, private.title_key(e.job_title) as title_key, e.job_title,
      e.from_month, e.planned
    from public.headcount_plan_entries e
    where e.organisation_id = p_organisation_id
    order by e.site_id, e.department_id, private.title_key(e.job_title), e.from_month, e.seq desc
  ), named as materialized (
    select e.site_id, e.department_id, e.title_key,
      (array_agg(e.job_title order by e.from_month desc))[1] as job_title,
      coalesce(s.name, d.name) as place
    from entries e
    left join public.sites s on s.organisation_id = p_organisation_id and s.id = e.site_id
    left join public.departments d on d.organisation_id = p_organisation_id and d.id = e.department_id
    where coalesce(s.id, d.id) is not null
    group by e.site_id, e.department_id, e.title_key, s.name, d.name
  ), plans as materialized (
    select l.site_id, l.department_id, l.title_key, m.month, m.on_day, p.planned
    from named l
    cross join months m
    left join lateral (
      select e.planned from entries e
      where e.site_id is not distinct from l.site_id
        and e.department_id is not distinct from l.department_id
        and e.title_key = l.title_key and e.from_month <= m.month
      order by e.from_month desc
      limit 1
    ) p on true
  ), lines as materialized (
    -- Only a line with a plan in some month shown; nobody is counted for the others.
    select l.* from named l
    where exists (select 1 from plans c
      where c.site_id is not distinct from l.site_id
        and c.department_id is not distinct from l.department_id and c.title_key = l.title_key
        and c.planned is not null)
  ), people as materialized (
    -- Each person's title is normalised once, not once a cell.
    select w.id, w.department_id, private.title_key(w.job_title) as title_key,
      w.start_date, w.end_date, w.status
    from public.workers w
    where w.organisation_id = p_organisation_id and exists (select 1 from lines)
  ), cells as materialized (
    select l.site_id, l.department_id, l.title_key, c.month, c.planned, a.actual
    from lines l
    join plans c on c.site_id is not distinct from l.site_id
      and c.department_id is not distinct from l.department_id and c.title_key = l.title_key
    cross join lateral (
      select count(*)::integer as actual
      from people w
      where w.start_date <= c.on_day
        and (w.end_date >= c.on_day or (w.end_date is null and w.status = 'active'))
        and (l.title_key = '' or w.title_key = l.title_key)
        and (l.department_id is null or w.department_id in
          (select private.department_subtree(p_organisation_id, l.department_id)))
        and (l.site_id is null or exists (
          select 1 from public.worker_assignments x
          where x.organisation_id = p_organisation_id and x.worker_id = w.id and x.site_id = l.site_id
            and x.effective_from <= c.on_day
            and (x.effective_to is null or x.effective_to >= c.on_day)))
    ) a
  ), shown as (
    select l.*,
      (select jsonb_agg(jsonb_build_object('month', c.month, 'planned', c.planned, 'actual', c.actual)
          order by c.month)
        from cells c
        where c.site_id is not distinct from l.site_id
          and c.department_id is not distinct from l.department_id and c.title_key = l.title_key) as months,
      (select jsonb_agg(jsonb_build_object('month', e.from_month, 'planned', e.planned) order by e.from_month)
        from entries e
        where e.site_id is not distinct from l.site_id
          and e.department_id is not distinct from l.department_id and e.title_key = l.title_key) as changes
    from lines l
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'siteId', s.site_id, 'departmentId', s.department_id, 'jobTitle', s.job_title,
      'place', s.place, 'months', s.months, 'changes', s.changes)
    order by lower(s.place), s.site_id, s.department_id, s.title_key), '[]'::jsonb)
  into v_out
  from shown s;
  return v_out;
end;
$$;

create function public.set_headcount_plan(
  p_organisation_id uuid, p_from_month date, p_planned integer default null,
  p_site_id uuid default null, p_department_id uuid default null, p_job_title text default null
)
returns uuid language sql set search_path = ''
as $$ select private.set_headcount_plan(p_organisation_id, p_site_id, p_department_id, p_job_title, p_from_month, p_planned) $$;

create function public.headcount_view(p_organisation_id uuid, p_first_month date, p_months integer)
returns jsonb language sql stable set search_path = ''
as $$ select private.headcount_view(p_organisation_id, p_first_month, p_months) $$;

do $grants$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public')
      and p.proname in ('headcount_scope', 'set_headcount_plan', 'headcount_view')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname in ('set_headcount_plan', 'headcount_view')
  loop
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
end;
$grants$;

-- =============================================================================================
-- 4. Change history
-- =============================================================================================

insert into private.audit_rules (scope, name, areas, admin_reads, kind, staff_part) values
  ('part', 'headcount_plan_entries', '{people}', false, 'people', 'headcount');

drop function private.patch_once(regprocedure, text, text);
