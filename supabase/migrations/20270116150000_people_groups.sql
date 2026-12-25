-- Slice 4.3a (docs/PHASE_12_WAVE_4.md "4.3a Groups"): saved groups of people that update themselves.
--
-- A group is a rule, never a list of names: branches (where someone works), departments (each with those
-- under it), job titles and staff categories. Any of one kind, and every kind that is set. Active people only.
-- Somebody new who fits is in it at once; nothing is stored per person.
--
-- A group is for lists, letters, reports and reminders. It never decides pay, clock-in or who can see what:
-- no policy reads it, and reading a group gives nobody a row they couldn't already read.
--
-- private.group_worker_ids is the one answer to "who is in it" (slices 4.4a and 4.5 use it too).
--
-- Error codes: MLGP0 never through Lira; MLGP1 the name or rules; MLGP2 100 groups a company;
-- MLGP3 a private letter follows the group, so only the owner or HR change its rules or delete it.

set local lock_timeout = '5s';

create table public.people_groups (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null
    constraint people_groups_name_text check (
      name = btrim(name) and char_length(name) between 1 and 60
      and name !~ '[\x01-\x1f\x7f-\x9f<>]' and not private.has_personal_number(name)
    ),
  site_ids uuid[] not null default '{}',
  department_ids uuid[] not null default '{}',
  job_titles text[] not null default '{}',
  categories public.worker_category[] not null default '{}',
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint people_groups_rules check (
    cardinality(site_ids) + cardinality(department_ids) + cardinality(job_titles) + cardinality(categories) > 0
    and cardinality(site_ids) <= 100 and cardinality(department_ids) <= 100 and cardinality(job_titles) <= 50
    and array_position(site_ids, null) is null and array_position(department_ids, null) is null
    and array_position(job_titles, null) is null and array_position(categories, null) is null
  )
);
create unique index people_groups_name_key on public.people_groups (organisation_id, lower(name));
comment on table public.people_groups is
  'Slice 4.3a: a saved group of people, as a rule. Never read it to decide pay, clock-in or access.';

-- How a job title is compared: ignoring case and spacing, as the People list's filter does.
create function private.title_key(p_title text)
returns text
language sql
immutable
set search_path = ''
as $$ select lower(regexp_replace(btrim(coalesce(p_title, '')), '\s+', ' ', 'g')) $$;

create function private.people_groups_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Groups are made on screen, not through Lira.' using errcode = 'MLGP0';
  end if;
  -- A private letter for later joiners goes to whoever the rule says, so changing the rule, or ending
  -- the send by deleting the group, takes someone who handles private letters. A new name doesn't.
  if tg_op <> 'INSERT' then
    if (tg_op = 'DELETE'
        or not (new.site_ids @> old.site_ids and old.site_ids @> new.site_ids
          and new.department_ids @> old.department_ids and old.department_ids @> new.department_ids
          and new.categories @> old.categories and old.categories @> new.categories
          and array(select distinct private.title_key(t) from unnest(new.job_titles) t order by 1)
            = array(select distinct private.title_key(t) from unnest(old.job_titles) t order by 1)))
      and not private.has_role(old.organisation_id, array['owner', 'hr'])
      and exists (
        select 1 from public.policy_sends s
        where s.organisation_id = old.organisation_id and s.audience = 'group' and s.office_ids = array[old.id]
          and s.private and s.new_joiners and s.stopped_at is null) then
      raise exception 'A private letter follows this group.' using errcode = 'MLGP3';
    end if;
  end if;
  if tg_op = 'DELETE' then
    -- A policy that was to reach whoever joins this group later stops: there is no group to join.
    update public.policy_sends s set stopped_at = now(), stopped_by = coalesce(auth.uid(), s.sent_by)
    where s.organisation_id = old.organisation_id and s.audience = 'group' and s.office_ids = array[old.id]
      and s.new_joiners and s.stopped_at is null;
    return old;
  end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.created_at := now();
    perform pg_advisory_xact_lock(hashtextextended('people_groups:' || new.organisation_id::text, 0));
    if (select count(*) from public.people_groups g where g.organisation_id = new.organisation_id) >= 100 then
      raise exception 'A company keeps at most 100 groups.' using errcode = 'MLGP2';
    end if;
  elsif new.organisation_id <> old.organisation_id or new.id <> old.id then
    raise exception 'A group stays in its company.' using errcode = 'MLGP1';
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  -- A title is shown as the name is, so it takes the same checks.
  if exists (select 1 from unnest(new.job_titles) t
      where t ~ '[\x01-\x1f\x7f-\x9f<>]' or private.has_personal_number(t)) then
    raise exception 'Choose job titles from the list.' using errcode = 'MLGP1';
  end if;
  new.job_titles := array(
    select distinct on (private.title_key(t)) regexp_replace(btrim(t), '\s+', ' ', 'g')
    from unnest(new.job_titles) t order by private.title_key(t), t);
  if exists (select 1 from unnest(new.job_titles) t where char_length(t) not between 1 and 120) then
    raise exception 'Choose job titles from the list.' using errcode = 'MLGP1';
  end if;
  -- Only what is newly chosen: a department removed since doesn't block a change of name.
  if exists (select 1 from unnest(new.site_ids) u
      where (tg_op = 'INSERT' or u <> all (old.site_ids)) and not exists (
        select 1 from public.sites s where s.organisation_id = new.organisation_id and s.id = u))
    or exists (select 1 from unnest(new.department_ids) u
      where (tg_op = 'INSERT' or u <> all (old.department_ids)) and not exists (
        select 1 from public.departments d where d.organisation_id = new.organisation_id and d.id = u)) then
    raise exception 'Choose the company''s own places and departments.' using errcode = 'MLGP1';
  end if;
  return new;
end;
$$;

create trigger people_groups_guard before insert or update on public.people_groups
  for each row execute function private.people_groups_guard();
create trigger people_groups_guard_delete before delete on public.people_groups
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.people_groups_guard();
create trigger people_groups_audit after insert or update on public.people_groups
  for each row execute function private.audit_row_change();
create trigger people_groups_audit_delete after delete on public.people_groups
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.audit_row_change();

-- Areas (CR.4): the People part, as departments.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('people_groups', '{people}', '{people}', null, false);
create trigger people_groups_area_ins after insert on public.people_groups referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger people_groups_area_upd after update on public.people_groups
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger people_groups_area_del after delete on public.people_groups referencing old table as old_rows
  for each statement when (not private.deleting_company()) execute function private.area_write_guard();
alter table public.people_groups enable always trigger people_groups_area_ins;
alter table public.people_groups enable always trigger people_groups_area_upd;
alter table public.people_groups enable always trigger people_groups_area_del;

alter table public.people_groups enable row level security;
revoke all on table public.people_groups from anon, authenticated, service_role;
grant select on table public.people_groups to authenticated, service_role;
grant delete on table public.people_groups to authenticated;
grant insert (organisation_id, name, site_ids, department_ids, job_titles, categories)
  on table public.people_groups to authenticated;
grant update (name, site_ids, department_ids, job_titles, categories)
  on table public.people_groups to authenticated;

create policy people_groups_area on public.people_groups as restrictive for select to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['people'])));
-- Operations managers pick a group (lists and letters); owners, super admins, admins and HR make them.
create policy people_groups_select on public.people_groups for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager'])));
create policy people_groups_insert on public.people_groups for insert to authenticated
  with check (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr'])));
create policy people_groups_update on public.people_groups for update to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr'])))
  with check (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr'])));
create policy people_groups_delete on public.people_groups for delete to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr'])));

insert into private.audit_rules (scope, name, areas, admin_reads, kind, background)
values ('part', 'people_groups', '{people}', true, 'people', false);

-- ---------------------------------------------------------------------------------------------
-- Who is in a group now
-- ---------------------------------------------------------------------------------------------

-- Security invoker, as department_subtree: a signed-in person gets only what their own row-level
-- security lets them read; a definer (letters, a report or reminder job) gets the whole group.
-- "Where someone works" is the People list's site filter: every mapping that hasn't ended, one that
-- starts with the next shift included.
create function private.group_worker_ids(p_organisation_id uuid, p_group_id uuid)
returns setof uuid
language sql
stable
security invoker
set search_path = ''
as $$
  with g as materialized (
    select x.* from public.people_groups x where x.organisation_id = p_organisation_id and x.id = p_group_id
  ), d as materialized (
    select distinct s.id from g cross join lateral unnest(g.department_ids) u(id)
    cross join lateral private.department_subtree(p_organisation_id, u.id) s(id)
  ), placed as materialized (
    select distinct a.worker_id from g
    join public.worker_assignments a on a.organisation_id = p_organisation_id and a.site_id = any (g.site_ids)
    where a.effective_to is null or a.effective_to > private.org_today(p_organisation_id)
  ), titles as materialized (
    select private.title_key(t) as title from g cross join lateral unnest(g.job_titles) t
  )
  select w.id from g
  join public.workers w on w.organisation_id = p_organisation_id and w.status = 'active'
  where (cardinality(g.site_ids) = 0 or w.id in (select p.worker_id from placed p))
    and (cardinality(g.department_ids) = 0 or w.department_id in (select d.id from d))
    and (cardinality(g.job_titles) = 0 or private.title_key(w.job_title) in (select t.title from titles t))
    and (cardinality(g.categories) = 0 or w.category = any (g.categories))
$$;

comment on function private.group_worker_ids(uuid, uuid) is
  'Slice 4.3a: the active people in a saved group now. The one answer for lists, letters, reports and reminders.';

-- One array, so the Data API's 1,000-row cap never cuts a group short.
create function public.group_worker_ids(p_organisation_id uuid, p_group_id uuid)
returns uuid[]
language sql
stable
security invoker
set search_path = ''
as $$ select array(select private.group_worker_ids(p_organisation_id, p_group_id)) $$;

revoke all on function private.title_key(text), private.group_worker_ids(uuid, uuid),
  public.group_worker_ids(uuid, uuid), private.people_groups_guard() from public, anon;
grant execute on function private.title_key(text), private.group_worker_ids(uuid, uuid),
  public.group_worker_ids(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Letters (2.2a): a read-and-confirm letter may go to a saved group
-- ---------------------------------------------------------------------------------------------
-- For audience 'group' the one group's id travels and is kept where offices' ids are
-- (p_office_ids, policy_sends.office_ids), so no signature changes and whoever joins the company later
-- is matched against the group as it is then.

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

alter table public.policy_sends drop constraint policy_sends_audience_value;
alter table public.policy_sends add constraint policy_sends_audience_value
  check (audience in ('everyone', 'departments', 'categories', 'offices', 'group'));
alter table public.policy_sends drop constraint policy_sends_lists;
alter table public.policy_sends add constraint policy_sends_lists check (
  (audience = 'departments') = (cardinality(department_ids) > 0)
  and (audience = 'categories') = (cardinality(categories) > 0)
  and (audience in ('offices', 'group')) = (cardinality(office_ids) > 0)
  and (audience <> 'group' or cardinality(office_ids) = 1)
  and cardinality(department_ids) <= 100 and cardinality(office_ids) <= 100
);

do $patch$
declare
  v_audience regprocedure := 'private.letter_audience(uuid, text, uuid[], public.worker_category[], uuid[])';
  v_checked regprocedure := 'private.letter_audience_checked(uuid, text, uuid[], public.worker_category[], uuid[])';
  v_send regprocedure := 'private.send_letter(uuid, uuid, uuid, text, uuid[], uuid[], public.worker_category[], uuid[], integer, boolean, boolean, uuid)';
begin
  perform private.patch_once(v_audience,
    $l$      when 'offices' then w.id in (select o.worker_id from at_office o)$l$,
    $l$      when 'offices' then w.id in (select o.worker_id from at_office o)
      when 'group' then w.id in (select private.group_worker_ids(p_organisation_id, p_office_ids[1])) -- 4.3a$l$);
  perform private.patch_once(v_checked,
    $l$not in ('everyone', 'departments', 'categories', 'offices')$l$,
    $l$not in ('everyone', 'departments', 'categories', 'offices', 'group')
    or (p_audience = 'group' and not (coalesce(cardinality(p_office_ids), 0) = 1 and exists ( -- 4.3a
      select 1 from public.people_groups g where g.organisation_id = p_organisation_id and g.id = p_office_ids[1])))$l$);
  perform private.patch_once(v_send,
    $l$case when p_audience = 'offices' then p_office_ids else '{}' end,$l$,
    $l$case when p_audience in ('offices', 'group') then p_office_ids else '{}' end, -- 4.3a$l$);
end;
$patch$;

drop function private.patch_once(regprocedure, text, text);

-- The send's audit row names the group it went to.
create or replace function private.policy_sends_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
  values (new.organisation_id, auth.uid(),
    'letter_policy.' || case when tg_op = 'INSERT' then 'sent' else 'stopped' end, 'policy_sends', new.id,
    jsonb_strip_nulls(jsonb_build_object('template_id', new.template_id, 'private', new.private,
      'audience', new.audience, 'people', new.people, 'new_joiners', new.new_joiners,
      'group_id', case when new.audience = 'group' then new.office_ids[1] end,
      'name', case when not new.private then (select t.name from public.letter_templates t where t.id = new.template_id) end)));
  return null;
end;
$$;

-- Does a letter still reach whoever joins this group? Only yes or no, so the form can warn someone who
-- doesn't see private letters before they are refused.
create function private.group_letter_follows(p_organisation_id uuid, p_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr']))
    and p_organisation_id not in (select private.hidden_area_org_ids(array['people']))
    and exists (
      select 1 from public.policy_sends s
      where s.organisation_id = p_organisation_id and s.audience = 'group' and s.office_ids = array[p_group_id]
        and s.new_joiners and s.stopped_at is null)
$$;

create function public.group_letter_follows(p_organisation_id uuid, p_group_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$ select private.group_letter_follows(p_organisation_id, p_group_id) $$;

revoke all on function private.group_letter_follows(uuid, uuid), public.group_letter_follows(uuid, uuid)
  from public, anon;
grant execute on function private.group_letter_follows(uuid, uuid), public.group_letter_follows(uuid, uuid)
  to authenticated, service_role;
