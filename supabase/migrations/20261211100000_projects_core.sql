-- Slice 8.0: projects core (docs/PHASE_8.md "What 8.0 built"; docs/DATA_MODEL.md "Projects
-- (Phase 8)"; CLAUDE.md rules 1, 2 and 4). Owner decisions of 10 Dec 2026; merge approval for
-- Phase 8 given 11 Dec 2026. No amounts or budgets here (8.4).
--
-- 1. The Projects pack (owner decision 1): `projects` (added to the enum in
--    20261211090000_projects_pack_enum.sql) is a pack a custom role may hold, never a member's
--    kind (memberships_role_not_projects). A role adds it beside at least one of the five other
--    packs, so its holders stay managers like any other (custom_roles_packs and
--    private.custom_role_clean_packs). Owners and super admins add it; it is not one of the
--    owner-only packs (it opens no pay, no bank details and no money).
-- 2. public.projects, until now name-only rows used by worker mapping and imports, becomes a
--    project: physical or digital (kind); a client project or internal (project_type: a client
--    project has a client, an internal one none); a contract and a site, both optional (the
--    contract is the client's, the site is the client's own site, or an office for an internal
--    project; a digital project has no site); a project manager (a member who runs projects);
--    description; start and target dates; status planning, active, on hold, done or cancelled.
--    Rows made before keep their client, become client projects, physical, active. A project's
--    client and type never change (MLPJ1), whoever writes. Existing direct writes (HR's name-only
--    rows, People's imports) are unchanged; everything new is written by save_project.
-- 3. public.project_members: members of the company who work on a project. Added, and removed
--    once (removed_at), never deleted or edited otherwise. Written only by set_project_member.
-- 4. A nullable project tag on cost_entries (7.1), stock_movements (7.2, issues and returns only)
--    and work_units (the column has been there since 4.3; set_project_work tags approved work at
--    the project's site, or under its contract, by date range). The Costs and Stores forms offer a
--    project; a reversal keeps its original's project (cost_entries_reversal_project); an
--    equipment issue that goes to costs carries the movement's project. Tags never change an
--    amount, a billing or a margin.
--
-- Who (owner decision 1): owner, super admin, admin, the operations manager and anyone holding
-- the Projects pack run projects (add, edit, staff, tag work); Finance reads them (and tags its
-- own costs, as a cost writer). HR and line managers keep reading projects for mapping, as before.
-- Every function checks the role and the Projects area (CR.4, MLAR1); the tables are written only
-- by definers, and every row is audited by the row trigger.
--
-- Refusals (SQLSTATE), mapped in src/server/projects/projects.ts:
--   MLPJ1 a project's client or type never changes   MLPJ2 the client or contract
--   MLPJ3 the site   MLPJ4 the project manager   MLPJ5 the member   MLPJ6 the dates or status
--   MLPJ7 the name is taken   MLPJ8 the project to tag (missing or cancelled)   MLPJ9 tagging
--   work (no site or contract, the range, too many days)   MLPJA a member row is kept as written
--   42501 the wrong role; MLAR1 Projects hidden; 22023 invalid text; P0002 not found

-- ---------------------------------------------------------------------------------------------
-- 1. The Projects pack
-- ---------------------------------------------------------------------------------------------

alter table public.memberships
  add constraint memberships_role_not_projects check (role <> 'projects');

alter table public.custom_roles drop constraint custom_roles_packs;
alter table public.custom_roles
  add constraint custom_roles_packs check (
    cardinality(packs) >= 1
    and packs <@ array['admin', 'hr', 'finance', 'ops_manager', 'line_manager', 'projects']::public.membership_role[]
    and packs && array['admin', 'hr', 'finance', 'ops_manager', 'line_manager']::public.membership_role[]
  );

-- From 20261205090000_custom_roles.sql, plus `projects` (last in the order) and the rule that it
-- comes with at least one other pack.
create or replace function private.custom_role_clean_packs(p_packs public.membership_role[])
returns public.membership_role[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_allowed constant public.membership_role[] :=
    array['admin', 'hr', 'finance', 'ops_manager', 'line_manager', 'projects']::public.membership_role[];
  v_clean public.membership_role[];
begin
  if p_packs is null or cardinality(p_packs) = 0 then
    raise exception 'choose at least one area of work for the role' using errcode = '22023';
  end if;
  if not (p_packs <@ v_allowed) or array_position(p_packs, null) is not null then
    raise exception 'choose from admin, HR, finance, operations manager, line manager and projects'
      using errcode = '22023';
  end if;
  if not (p_packs && array['admin', 'hr', 'finance', 'ops_manager', 'line_manager']::public.membership_role[]) then
    raise exception 'add projects beside at least one other area of work, such as line manager'
      using errcode = '22023';
  end if;
  select array_agg(a.p order by a.ord) into v_clean
  from unnest(v_allowed) with ordinality as a(p, ord)
  where a.p = any (p_packs);
  return v_clean;
end;
$$;

revoke all on function private.custom_role_clean_packs(public.membership_role[]) from public, anon;
grant execute on function private.custom_role_clean_packs(public.membership_role[]) to authenticated;

-- Who runs projects, and who reads them (the app's PROJECT_RUNNERS and PROJECT_READERS).
create function private.project_runner_packs()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['owner', 'super_admin', 'admin', 'ops_manager', 'projects']
$$;

create function private.project_reader_packs()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance']
$$;

revoke all on function private.project_runner_packs() from public, anon;
revoke all on function private.project_reader_packs() from public, anon;
grant execute on function private.project_runner_packs() to authenticated, service_role;
grant execute on function private.project_reader_packs() to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. projects
-- ---------------------------------------------------------------------------------------------

alter table public.projects
  alter column client_id drop not null,
  add column project_type text not null default 'client'
    constraint projects_project_type_value check (project_type in ('client', 'internal')),
  add column kind text not null default 'physical'
    constraint projects_kind_value check (kind in ('physical', 'digital')),
  add column contract_id uuid,
  add column site_id uuid,
  -- The member who manages it. Checked when set (MLPJ4); no foreign key, so removing a member
  -- never fails here (a removed member's id matches no one), as a store's keeper (7.2).
  add column manager_membership_id uuid,
  add column description text
    constraint projects_description_text check (
      description is null
      or (
        description = btrim(description)
        and char_length(description) between 1 and 1000
        and description !~ '[\x01-\x1f\x7f-\x9f<>]'
        and description !~* '(://|www\.)'
      )
    ),
  add column start_date date,
  add column target_date date,
  add column status text not null default 'active'
    constraint projects_status_value check (
      status in ('planning', 'active', 'on_hold', 'done', 'cancelled')
    ),
  add constraint projects_contract_fkey foreign key (organisation_id, contract_id)
    references public.contracts (organisation_id, id),
  add constraint projects_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id),
  add constraint projects_type_client check ((project_type = 'client') = (client_id is not null)),
  add constraint projects_dates check (
    (start_date is null or start_date between date '2000-01-01' and date '2100-12-31')
    and (target_date is null or target_date between date '2000-01-01' and date '2100-12-31')
    and (start_date is null or target_date is null or target_date >= start_date)
  ),
  add constraint projects_digital_no_site check (kind = 'physical' or site_id is null);

-- Internal projects have no client, so their names are unique across the company's internal ones.
create unique index projects_internal_name_key
  on public.projects (organisation_id, lower(name)) where client_id is null;
create index projects_org_status_idx on public.projects (organisation_id, status);

comment on table public.projects is
  'Projects (slice 8.0): physical or digital, a client project (with its client) or internal (none); contract and site optional; a project manager, dates and a status. Client and type never change. Workers read the names of their own projects through my_project_names. Written through save_project (the people import adds client projects by name).';

-- A project's links agree with its client, whoever writes: the contract is its client's, the
-- site is its client's own site (never the hidden "No fixed site") or, for an internal project,
-- an office; client and type never change (MLPJ1). Definer, so the check reads past RLS.
create function private.projects_before_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Review L4: every new name (save_project, imports, the secret key) takes save_project's rule.
  if tg_op = 'INSERT' or new.name is distinct from old.name then
    perform private.cost_plain_text(new.name, 2, 120,
      'Name the project in 2 to 120 characters of plain text, without web addresses or personal numbers.');
  end if;
  if tg_op = 'UPDATE' and (new.client_id is distinct from old.client_id
    or new.project_type is distinct from old.project_type) then
    raise exception 'A project''s client and type never change. Start a new project instead.'
      using errcode = 'MLPJ1';
  end if;
  if new.contract_id is not null and not exists (
    select 1 from public.contracts c
    where c.organisation_id = new.organisation_id and c.id = new.contract_id
      and c.client_id = new.client_id
  ) then
    raise exception 'Choose one of the project''s client''s contracts.' using errcode = 'MLPJ2';
  end if;
  if new.site_id is not null and not exists (
    select 1 from public.sites s
    where s.organisation_id = new.organisation_id and s.id = new.site_id
      and not s.is_placeholder
      and (
        (new.client_id is not null and s.kind = 'client' and s.client_id = new.client_id)
        or (new.client_id is null and s.kind = 'office')
      )
  ) then
    raise exception '%', case when new.client_id is null
      then 'An internal project''s site is one of your offices.'
      else 'Choose one of the project''s client''s sites.' end
      using errcode = 'MLPJ3';
  end if;
  return new;
end;
$$;

revoke all on function private.projects_before_write() from public, anon, authenticated;

create trigger projects_before_write
  before insert or update of name, client_id, project_type, contract_id, site_id on public.projects
  for each row execute function private.projects_before_write();
alter table public.projects enable always trigger projects_before_write;

-- Read by those who run or read projects (the Projects pack added), as well as HR and line
-- managers (for mapping, as before). Review L3: workers no longer read the table (it now holds a
-- description, contract, manager, dates and status); they read their own projects' id, name and
-- client through my_project_names below.
alter policy projects_select on public.projects
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager', 'projects'])
    )
  );

-- Review L4: members lose 1.3's direct rename grant and its policy; renames go through
-- save_project. The column insert grant (id, organisation_id, client_id, name; owner, admin and
-- HR by projects_insert) stays: the people import (public.commit_import_batch, security invoker)
-- adds the file's new client projects as the person committing it. Such a row is a client project
-- with the table's defaults, and projects_before_write gives its name save_project's rule.
revoke update on table public.projects from authenticated;
drop policy projects_update on public.projects;

-- The signed-in worker's own projects (those they are mapped to): id, name and client only.
create function private.my_project_names(p_organisation_id uuid)
returns table (id uuid, name text, client_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.name, p.client_id
  from public.projects p
  where p.organisation_id = p_organisation_id
    and p.id in (select private.my_assignment_target_ids())
  order by p.name, p.id
$$;

revoke all on function private.my_project_names(uuid) from public, anon;
grant execute on function private.my_project_names(uuid) to authenticated;

create function public.my_project_names(p_organisation_id uuid)
returns table (id uuid, name text, client_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.my_project_names(p_organisation_id)
$$;

revoke all on function public.my_project_names(uuid) from public, anon;
grant execute on function public.my_project_names(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. project_members
-- ---------------------------------------------------------------------------------------------

create table public.project_members (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  -- A member of the company (any manager pack or the Projects pack), checked when added (MLPJ5).
  -- No foreign key, as the project manager.
  membership_id uuid not null,
  added_by uuid,
  added_at timestamptz not null default now(),
  removed_by uuid,
  removed_at timestamptz,
  constraint project_members_organisation_id_id_key unique (organisation_id, id),
  constraint project_members_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id),
  constraint project_members_removed_shape check ((removed_at is null) = (removed_by is null))
);

create unique index project_members_active_key
  on public.project_members (project_id, membership_id) where removed_at is null;
create index project_members_org_project_idx on public.project_members (organisation_id, project_id);

comment on table public.project_members is
  'Members working on a project (slice 8.0). Added, and removed once (removed_at, removed_by); never deleted or otherwise edited. Written only through set_project_member.';

create function private.project_members_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.removed_at is null and new.removed_at is not null
    and new.removed_by is not null
    and (to_jsonb(new) - array['removed_at', 'removed_by'])
      = (to_jsonb(old) - array['removed_at', 'removed_by']) then
    return new;
  end if;
  raise exception 'A project member is removed once, never edited or deleted.' using errcode = 'MLPJA';
end;
$$;

revoke all on function private.project_members_guard() from public, anon, authenticated;

create trigger project_members_guard before update or delete on public.project_members
  for each row execute function private.project_members_guard();
create trigger project_members_no_truncate before truncate on public.project_members
  for each statement execute function private.project_members_guard();
alter table public.project_members enable always trigger project_members_guard;
alter table public.project_members enable always trigger project_members_no_truncate;
create trigger project_members_audit after insert or update on public.project_members
  for each row execute function private.audit_row_change();

alter table public.project_members enable row level security;

create policy project_members_select on public.project_members for select to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager', 'projects'])
    )
  );

revoke all on table public.project_members from anon, authenticated, service_role;
grant select on table public.project_members to authenticated, service_role;

-- CR.4: the Projects page; written only by the definer below, which checks the area.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('project_members', '{projects}', null, null, false, null);

create policy project_members_area on public.project_members as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));

-- ---------------------------------------------------------------------------------------------
-- 4. The project tag on costs, stock movements and work units
-- ---------------------------------------------------------------------------------------------

alter table public.cost_entries
  add column project_id uuid,
  add constraint cost_entries_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id);
create index cost_entries_project_idx
  on public.cost_entries (organisation_id, project_id) where project_id is not null;

alter table public.stock_movements
  add column project_id uuid,
  add constraint stock_movements_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id),
  add constraint stock_movements_project_shape check (
    project_id is null or kind in ('issue', 'return')
  );
create index stock_movements_project_idx
  on public.stock_movements (organisation_id, project_id) where project_id is not null;

create index work_units_project_idx
  on public.work_units (organisation_id, project_id) where project_id is not null;

comment on column public.cost_entries.project_id is
  'The project this cost is for (slice 8.0), or null. A reversal keeps its original''s.';
comment on column public.stock_movements.project_id is
  'The project an issue went to or a return came from (slice 8.0), or null.';
comment on column public.work_units.project_id is
  'The project this work was for (slice 8.0, set_project_work), or null. Never changes a price or a billing.';

-- A reversal keeps its original's project, whoever writes (reverse_cost_entry is unchanged).
create function private.cost_entries_reversal_project()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.reverses_id is not null then
    select e.project_id into new.project_id
    from public.cost_entries e
    where e.organisation_id = new.organisation_id and e.id = new.reverses_id;
  end if;
  return new;
end;
$$;

revoke all on function private.cost_entries_reversal_project() from public, anon, authenticated;

create trigger cost_entries_reversal_project before insert on public.cost_entries
  for each row execute function private.cost_entries_reversal_project();
alter table public.cost_entries enable always trigger cost_entries_reversal_project;

-- ---------------------------------------------------------------------------------------------
-- 5. Helpers
-- ---------------------------------------------------------------------------------------------

-- Refuses an actor who doesn't run projects in the company (42501) or whose role hides Projects
-- (MLAR1).
create function private.assert_project_runner(p_organisation_id uuid, p_actor uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_actor is null or p_organisation_id is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_actor
      and m.packs::text[] && private.project_runner_packs()
  ) then
    raise exception 'Your role can''t run projects.' using errcode = '42501';
  end if;
  if private.member_area_hidden(p_organisation_id, p_actor, 'projects') then
    raise exception 'This part of the app is hidden for your role (projects). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
end;
$$;

revoke all on function private.assert_project_runner(uuid, uuid) from public, anon, authenticated;

-- Refuses an actor who doesn't read projects in the company (42501) or whose role hides Projects
-- (MLAR1).
create function private.assert_project_reader(p_organisation_id uuid, p_actor uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_actor is null or p_organisation_id is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_actor
      and m.packs::text[] && private.project_reader_packs()
  ) then
    raise exception 'Your role can''t see projects.' using errcode = '42501';
  end if;
  if private.member_area_hidden(p_organisation_id, p_actor, 'projects') then
    raise exception 'This part of the app is hidden for your role (projects). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
end;
$$;

revoke all on function private.assert_project_reader(uuid, uuid) from public, anon, authenticated;

-- A cost, movement or piece of work may name a project of the company that isn't cancelled
-- (MLPJ8), by an actor whose role shows Projects (MLAR1). The caller checks its own role.
create function private.assert_project_tag(p_organisation_id uuid, p_project_id uuid, p_actor uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_project_id is null then
    return;
  end if;
  if private.member_area_hidden(p_organisation_id, p_actor, 'projects') then
    raise exception 'This part of the app is hidden for your role (projects). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
  if not exists (
    select 1 from public.projects p
    where p.organisation_id = p_organisation_id and p.id = p_project_id
      and p.status <> 'cancelled'
  ) then
    raise exception 'Choose a project of your company that isn''t cancelled.' using errcode = 'MLPJ8';
  end if;
end;
$$;

revoke all on function private.assert_project_tag(uuid, uuid, uuid) from public, anon, authenticated;

-- A member who may manage a project: they run projects in the company.
create function private.project_manager_ok(p_organisation_id uuid, p_membership_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.id = p_membership_id
      and m.packs::text[] && private.project_runner_packs()
  )
$$;

revoke all on function private.project_manager_ok(uuid, uuid) from public, anon, authenticated;


-- ---------------------------------------------------------------------------------------------
-- 6. save_project
-- ---------------------------------------------------------------------------------------------

-- With no p_project_id: adds a project (name and type required; a client project names its
-- client; kind physical and status planning unless given; the manager is the person adding it
-- unless given). With one: saves the edit form. Name, kind, status and manager: a null keeps
-- what is there. Contract, site, description and dates are the form's own: a null clears them.
-- Client and type never change (MLPJ1).
create function private.save_project(
  p_organisation_id uuid,
  p_project_id uuid default null,
  p_name text default null,
  p_project_type text default null,
  p_kind text default null,
  p_client_id uuid default null,
  p_contract_id uuid default null,
  p_site_id uuid default null,
  p_manager_membership_id uuid default null,
  p_description text default null,
  p_start_date date default null,
  p_target_date date default null,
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
  v_name text;
  v_description text;
  v_type text;
  v_client uuid;
  v_kind text;
  v_status text;
  v_manager uuid;
  v_id uuid;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);

  if p_project_id is not null then
    select p.* into v_project
    from public.projects p
    where p.organisation_id = p_organisation_id and p.id = p_project_id
    for update;
    if v_project.id is null then
      raise exception 'That project wasn''t found.' using errcode = 'P0002';
    end if;
    if (p_project_type is not null and p_project_type is distinct from v_project.project_type)
      or (p_client_id is not null and p_client_id is distinct from v_project.client_id) then
      raise exception 'A project''s client and type never change. Start a new project instead.'
        using errcode = 'MLPJ1';
    end if;
    v_type := v_project.project_type;
    v_client := v_project.client_id;
  else
    if p_name is null then
      raise exception 'Name the project.' using errcode = '22023';
    end if;
    if p_project_type is null or p_project_type not in ('client', 'internal') then
      raise exception 'Choose a client project or an internal one.' using errcode = '22023';
    end if;
    v_type := p_project_type;
    v_client := p_client_id;
    if v_type = 'client' then
      if v_client is null or not exists (
        select 1 from public.clients c
        where c.organisation_id = p_organisation_id and c.id = v_client and c.status = 'active'
      ) then
        raise exception 'Choose one of your clients.' using errcode = 'MLPJ2';
      end if;
    elsif v_client is not null then
      raise exception 'An internal project has no client.' using errcode = 'MLPJ2';
    end if;
  end if;

  if p_name is not null then
    v_name := private.cost_plain_text(p_name, 2, 120,
      'Name the project in 2 to 120 characters of plain text, without web addresses or personal numbers.');
  else
    v_name := v_project.name;
  end if;
  if nullif(btrim(coalesce(p_description, '')), '') is null then
    v_description := null;
  else
    v_description := private.cost_plain_text(p_description, 1, 1000,
      'Describe the project in up to 1,000 characters of plain text, without web addresses or personal numbers.');
  end if;

  v_kind := coalesce(p_kind, v_project.kind, 'physical');
  if v_kind not in ('physical', 'digital') then
    raise exception 'Choose physical or digital.' using errcode = '22023';
  end if;
  v_status := coalesce(p_status, v_project.status, 'planning');
  if v_status not in ('planning', 'active', 'on_hold', 'done', 'cancelled') then
    raise exception 'Choose planning, active, on hold, done or cancelled.' using errcode = 'MLPJ6';
  end if;

  if p_contract_id is not null and (v_client is null or not exists (
    select 1 from public.contracts c
    where c.organisation_id = p_organisation_id and c.id = p_contract_id
      and c.client_id = v_client
  )) then
    raise exception 'Choose one of the project''s client''s contracts.' using errcode = 'MLPJ2';
  end if;
  if p_site_id is not null then
    if v_kind = 'digital' then
      raise exception 'A digital project has no site. Choose physical to give it one.'
        using errcode = 'MLPJ3';
    end if;
    if not exists (
      select 1 from public.sites s
      where s.organisation_id = p_organisation_id and s.id = p_site_id
        and s.status = 'active' and not s.is_placeholder
        and ((v_client is not null and s.kind = 'client' and s.client_id = v_client)
          or (v_client is null and s.kind = 'office'))
    ) then
      raise exception '%', case when v_client is null
        then 'An internal project''s site is one of your offices in use.'
        else 'Choose one of the project''s client''s sites in use.' end
        using errcode = 'MLPJ3';
    end if;
  end if;

  if p_start_date is not null and p_start_date not between date '2000-01-01' and date '2100-12-31'
    or p_target_date is not null and p_target_date not between date '2000-01-01' and date '2100-12-31' then
    raise exception 'Use dates from 2000 to 2100.' using errcode = 'MLPJ6';
  end if;
  if p_start_date is not null and p_target_date is not null and p_target_date < p_start_date then
    raise exception 'The target date is on or after the start date.' using errcode = 'MLPJ6';
  end if;

  if p_manager_membership_id is not null then
    v_manager := p_manager_membership_id;
  elsif p_project_id is not null then
    v_manager := v_project.manager_membership_id;
  else
    select m.id into v_manager
    from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid;
  end if;
  if v_manager is not null and (p_project_id is null
      or v_manager is distinct from v_project.manager_membership_id)
    and not private.project_manager_ok(p_organisation_id, v_manager) then
    raise exception 'The project manager is someone in your company who runs projects.'
      using errcode = 'MLPJ4';
  end if;

  begin
    if p_project_id is null then
      insert into public.projects (
        organisation_id, client_id, name, project_type, kind, contract_id, site_id,
        manager_membership_id, description, start_date, target_date, status
      ) values (
        p_organisation_id, v_client, v_name, v_type, v_kind, p_contract_id, p_site_id,
        v_manager, v_description, p_start_date, p_target_date, v_status
      )
      returning id into v_id;
    else
      update public.projects p
      set name = v_name,
          kind = v_kind,
          contract_id = p_contract_id,
          site_id = p_site_id,
          manager_membership_id = v_manager,
          description = v_description,
          start_date = p_start_date,
          target_date = p_target_date,
          status = v_status
      where p.organisation_id = p_organisation_id and p.id = p_project_id
      returning p.id into v_id;
    end if;
  exception when unique_violation then
    raise exception '%', case when v_client is null
      then 'An internal project already has that name.'
      else 'That client already has a project with that name.' end
      using errcode = 'MLPJ7';
  end;
  return jsonb_build_object('id', v_id);
end;
$$;

revoke all on function private.save_project(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, text, date, date, text)
  from public, anon;
grant execute on function private.save_project(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, text, date, date, text)
  to authenticated;

create function public.save_project(
  p_organisation_id uuid,
  p_project_id uuid default null,
  p_name text default null,
  p_project_type text default null,
  p_kind text default null,
  p_client_id uuid default null,
  p_contract_id uuid default null,
  p_site_id uuid default null,
  p_manager_membership_id uuid default null,
  p_description text default null,
  p_start_date date default null,
  p_target_date date default null,
  p_status text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.save_project(p_organisation_id, p_project_id, p_name, p_project_type, p_kind,
    p_client_id, p_contract_id, p_site_id, p_manager_membership_id, p_description, p_start_date,
    p_target_date, p_status)
$$;

revoke all on function public.save_project(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, text, date, date, text)
  from public, anon;
grant execute on function public.save_project(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, text, date, date, text)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. set_project_member
-- ---------------------------------------------------------------------------------------------

-- Adds a member to a project (a member of the company holding a manager pack or the Projects
-- pack; at most 50 a project), or removes one (p_remove). Never one already there, or one who
-- isn't.
create function private.set_project_member(
  p_organisation_id uuid,
  p_project_id uuid,
  p_membership_id uuid,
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
  v_row public.project_members%rowtype;
  v_id uuid;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  perform 1 from public.projects p
  where p.organisation_id = p_organisation_id and p.id = p_project_id
  for update;
  if not found then
    raise exception 'That project wasn''t found.' using errcode = 'P0002';
  end if;
  select pm.* into v_row
  from public.project_members pm
  where pm.organisation_id = p_organisation_id and pm.project_id = p_project_id
    and pm.membership_id = p_membership_id and pm.removed_at is null;

  if coalesce(p_remove, false) then
    if v_row.id is null then
      raise exception 'They aren''t on this project.' using errcode = 'MLPJ5';
    end if;
    update public.project_members pm
    set removed_at = now(), removed_by = v_uid
    where pm.id = v_row.id;
    return jsonb_build_object('id', v_row.id, 'removed', true);
  end if;

  if v_row.id is not null then
    raise exception 'They''re on this project already.' using errcode = 'MLPJ5';
  end if;
  if p_membership_id is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.id = p_membership_id
      and m.packs::text[] && (private.manager_packs()::text[] || array['projects'])
  ) then
    raise exception 'Choose a manager of your company.' using errcode = 'MLPJ5';
  end if;
  if (
    select count(*) from public.project_members pm
    where pm.organisation_id = p_organisation_id and pm.project_id = p_project_id
      and pm.removed_at is null
  ) >= 50 then
    raise exception 'A project has at most 50 members.' using errcode = 'MLPJ5';
  end if;
  insert into public.project_members (organisation_id, project_id, membership_id, added_by)
  values (p_organisation_id, p_project_id, p_membership_id, v_uid)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'removed', false);
end;
$$;

revoke all on function private.set_project_member(uuid, uuid, uuid, boolean) from public, anon;
grant execute on function private.set_project_member(uuid, uuid, uuid, boolean) to authenticated;

create function public.set_project_member(
  p_organisation_id uuid,
  p_project_id uuid,
  p_membership_id uuid,
  p_remove boolean default false
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_project_member(p_organisation_id, p_project_id, p_membership_id, p_remove)
$$;

revoke all on function public.set_project_member(uuid, uuid, uuid, boolean) from public, anon;
grant execute on function public.set_project_member(uuid, uuid, uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 8. set_project_work: tag (or untag) work units
-- ---------------------------------------------------------------------------------------------

-- Tags the approved work at the project's site (or, with no site, under its contract) from p_from
-- to p_to that no project names yet; with p_untag, takes this project's tag off that range. At
-- most 366 days, up to today, 5,000 work units a call. A tag never changes an amount, a price or
-- a billing: private.work_units_guard lets only project_id change, and only while this function
-- says so (metalira.project_work_tag).
create function private.set_project_work(
  p_organisation_id uuid,
  p_project_id uuid,
  p_from date,
  p_to date,
  p_untag boolean default false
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
  v_ids uuid[];
  v_count integer;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  select p.* into v_project
  from public.projects p
  where p.organisation_id = p_organisation_id and p.id = p_project_id
  for update;
  if v_project.id is null then
    raise exception 'That project wasn''t found.' using errcode = 'P0002';
  end if;
  if not coalesce(p_untag, false) and v_project.status = 'cancelled' then
    raise exception 'A cancelled project takes no work.' using errcode = 'MLPJ8';
  end if;
  if v_project.site_id is null and v_project.contract_id is null then
    raise exception 'Give the project a site or a contract first, so its work can be found.'
      using errcode = 'MLPJ9';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 365
    or p_from < date '2000-01-01' or p_to > private.org_today(p_organisation_id) then
    raise exception 'Choose up to a year of days, ending today or earlier.' using errcode = 'MLPJ9';
  end if;

  -- Tag: untagged approved units at the project's site (or under its contract). Untag (review
  -- L2): this project's units in the range wherever they are, so tags left after a site or
  -- contract change can still be taken back.
  if coalesce(p_untag, false) then
    select coalesce(array_agg(u.id), '{}') into v_ids
    from public.work_units u
    where u.organisation_id = p_organisation_id
      and u.work_date between p_from and p_to
      and u.project_id = v_project.id;
  else
    select coalesce(array_agg(u.id), '{}') into v_ids
    from public.work_units u
    where u.organisation_id = p_organisation_id
      and u.work_date between p_from and p_to
      and u.status = 'approved'
      and (
        (v_project.site_id is not null and u.site_id = v_project.site_id)
        or (v_project.site_id is null and u.contract_id = v_project.contract_id)
      )
      and u.project_id is null;
  end if;
  if cardinality(v_ids) > 5000 then
    raise exception 'That is more than 5,000 days of work. Choose a shorter range.'
      using errcode = 'MLPJ9';
  end if;
  v_count := 0;
  if cardinality(v_ids) > 0 then
    perform set_config('metalira.project_work_tag', 'on', true);
    -- Review L1: the tag condition is checked again on the row itself, so a concurrent call for
    -- another project at the same site (which waits on the row lock and re-reads it) never
    -- overwrites a tag; the count is what this call changed.
    if coalesce(p_untag, false) then
      update public.work_units u
      set project_id = null
      where u.organisation_id = p_organisation_id and u.id = any (v_ids)
        and u.project_id = v_project.id;
    else
      update public.work_units u
      set project_id = v_project.id
      where u.organisation_id = p_organisation_id and u.id = any (v_ids)
        and u.project_id is null;
    end if;
    get diagnostics v_count = row_count;
    perform set_config('metalira.project_work_tag', '', true);
  end if;
  return jsonb_build_object('count', v_count, 'untagged', coalesce(p_untag, false));
end;
$$;

revoke all on function private.set_project_work(uuid, uuid, date, date, boolean) from public, anon;
grant execute on function private.set_project_work(uuid, uuid, date, date, boolean) to authenticated;

create function public.set_project_work(
  p_organisation_id uuid,
  p_project_id uuid,
  p_from date,
  p_to date,
  p_untag boolean default false
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_project_work(p_organisation_id, p_project_id, p_from, p_to, p_untag)
$$;

revoke all on function public.set_project_work(uuid, uuid, date, date, boolean) from public, anon;
grant execute on function public.set_project_work(uuid, uuid, date, date, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 9. Reads: the people who can be on a project, and a project's tagged work
-- ---------------------------------------------------------------------------------------------

-- The company's managers (any manager pack or the Projects pack) by name, for the project
-- manager and member pickers, with whether they run projects. Names only: no email, no phone.
create function private.project_people(p_organisation_id uuid)
returns table (membership_id uuid, full_name text, runs_projects boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.assert_project_reader(p_organisation_id, private.session_uid());
  return query
    select m.id,
      coalesce(nullif(btrim(p.full_name), ''), 'A team member')::text,
      m.packs::text[] && private.project_runner_packs()
    from public.memberships m
    left join public.profiles p on p.user_id = m.user_id
    where m.organisation_id = p_organisation_id
      and m.packs::text[] && (private.manager_packs()::text[] || array['projects'])
    order by 2, m.id;
end;
$$;

revoke all on function private.project_people(uuid) from public, anon;
grant execute on function private.project_people(uuid) to authenticated;

create function public.project_people(p_organisation_id uuid)
returns table (membership_id uuid, full_name text, runs_projects boolean)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.project_people(p_organisation_id)
$$;

revoke all on function public.project_people(uuid) from public, anon;
grant execute on function public.project_people(uuid) to authenticated;

-- What work is tagged to a project: work units, days, minutes and overtime minutes of approved
-- shift and visit work, and jobs by count; first and last day. No pay and no prices (8.4).
create function private.project_work_summary(p_organisation_id uuid, p_project_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  perform private.assert_project_reader(p_organisation_id, private.session_uid());
  if not exists (
    select 1 from public.projects p
    where p.organisation_id = p_organisation_id and p.id = p_project_id
  ) then
    raise exception 'That project wasn''t found.' using errcode = 'P0002';
  end if;
  select jsonb_build_object(
    'units', count(*)::integer,
    'days', count(distinct u.work_date)::integer,
    'workers', count(distinct u.worker_id)::integer,
    'minutes', coalesce(sum(u.quantity_minutes) filter (where u.kind <> 'job'), 0)::bigint,
    'ot_minutes', coalesce(sum(u.ot_minutes) filter (where u.kind <> 'job'), 0)::bigint,
    'jobs', coalesce(sum(coalesce(u.quantity, 1)) filter (where u.kind = 'job'), 0)::bigint,
    'first', min(u.work_date),
    'last', max(u.work_date)
  ) into v_result
  from public.work_units u
  where u.organisation_id = p_organisation_id and u.project_id = p_project_id
    and u.status = 'approved';
  return v_result;
end;
$$;

revoke all on function private.project_work_summary(uuid, uuid) from public, anon;
grant execute on function private.project_work_summary(uuid, uuid) to authenticated;

create function public.project_work_summary(p_organisation_id uuid, p_project_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.project_work_summary(p_organisation_id, p_project_id)
$$;

revoke all on function public.project_work_summary(uuid, uuid) from public, anon;
grant execute on function public.project_work_summary(uuid, uuid) to authenticated;


-- ---------------------------------------------------------------------------------------------
-- 10. Costs take a project (7.1's functions, restated whole with p_project_id)
-- ---------------------------------------------------------------------------------------------

drop function public.log_cost_entry(uuid, uuid, text, date, text, text, text, date, integer, uuid, boolean);
drop function private.log_cost_entry(uuid, uuid, text, date, text, text, text, date, integer, uuid, boolean);
drop function public.record_cost_entry_with_evidence(uuid, uuid, uuid, text, date, text, text, text, uuid, text, text, bigint, text, date, integer, uuid, boolean);
drop function private.record_cost_entry_with_evidence(uuid, uuid, uuid, text, date, text, text, text, uuid, text, text, bigint, text, date, integer, uuid, boolean);
drop function private.cost_entry_write(uuid, uuid, uuid, text, date, text, date, integer, text, uuid, boolean, text, uuid);

-- From 20261210110000_costs.sql, plus p_project_id: a project of the company that isn't
-- cancelled, by an actor whose role shows Projects (private.assert_project_tag).

create function private.cost_entry_write(
  p_actor uuid,
  p_organisation_id uuid,
  p_category_id uuid,
  p_amount_kobo text,
  p_entry_date date,
  p_schedule text,
  p_end_month date,
  p_spread_months integer,
  p_tag_kind text,
  p_tag_id uuid,
  p_rebillable boolean,
  p_description text,
  p_evidence_file_id uuid,
  p_project_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_amount bigint;
  v_description text;
  v_start date;
  v_today date;
  v_category public.cost_categories%rowtype;
  v_id uuid;
begin
  perform private.assert_cost_writer(p_organisation_id, p_actor);
  perform private.assert_project_tag(p_organisation_id, p_project_id, p_actor);

  if p_amount_kobo is null or p_amount_kobo !~ '^[0-9]{1,13}$' then
    raise exception 'Enter an amount above ₦0.' using errcode = '22023';
  end if;
  v_amount := p_amount_kobo::bigint;
  if v_amount < 1 or v_amount > 1000000000000 then
    raise exception 'Enter an amount above ₦0 and up to ₦10,000,000,000.' using errcode = '22023';
  end if;
  v_description := private.cost_plain_text(p_description, 3, 200,
    'Describe the cost in 3 to 200 characters of plain text, without web addresses or personal numbers.');

  select c.* into v_category
  from public.cost_categories c
  where c.organisation_id = p_organisation_id and c.id = p_category_id;
  if v_category.id is null or v_category.status <> 'active' then
    raise exception 'Choose a category in use.' using errcode = 'MLCS2';
  end if;

  v_today := private.org_today(p_organisation_id);
  if p_entry_date is null or p_entry_date < date '2000-01-01' or p_entry_date > v_today + 366 then
    raise exception 'Use a date from 2000 to a year from today.' using errcode = 'MLCS4';
  end if;
  v_start := p_entry_date - (extract(day from p_entry_date)::integer - 1);
  if p_schedule = 'one_off' then
    if p_end_month is not null or p_spread_months is not null then
      raise exception 'A one-off cost has no end month or spread.' using errcode = 'MLCS4';
    end if;
  elsif p_schedule = 'recurring_monthly' then
    if p_spread_months is not null
      or (p_end_month is not null
        and (extract(day from p_end_month) <> 1 or p_end_month < v_start
          or p_end_month > date '2100-12-01')) then
      raise exception 'The end month must be on or after the first month.' using errcode = 'MLCS4';
    end if;
  elsif p_schedule = 'spread' then
    if p_end_month is not null or p_spread_months is null or p_spread_months not between 1 and 60 then
      raise exception 'Spread a cost over 1 to 60 months.' using errcode = 'MLCS4';
    end if;
  else
    raise exception 'Choose one-off, monthly or spread.' using errcode = 'MLCS4';
  end if;

  if p_tag_kind is null or p_tag_kind not in ('site', 'contract', 'client', 'worker', 'overhead')
    or (p_tag_kind = 'overhead') <> (p_tag_id is null) then
    raise exception 'Tag the cost to one site, contract, client or person, or to overhead.'
      using errcode = 'MLCS3';
  end if;
  if (p_tag_kind = 'site' and not exists (
        select 1 from public.sites s where s.organisation_id = p_organisation_id and s.id = p_tag_id))
    or (p_tag_kind = 'contract' and not exists (
        select 1 from public.contracts c
        where c.organisation_id = p_organisation_id and c.id = p_tag_id))
    or (p_tag_kind = 'client' and not exists (
        select 1 from public.clients c
        where c.organisation_id = p_organisation_id and c.id = p_tag_id))
    or (p_tag_kind = 'worker' and not exists (
        select 1 from public.workers w
        where w.organisation_id = p_organisation_id and w.id = p_tag_id)) then
    raise exception 'That % wasn''t found in your company.', replace(p_tag_kind, 'worker', 'person')
      using errcode = 'MLCS3';
  end if;
  if (v_category.kind = 'overhead') <> (p_tag_kind = 'overhead') then
    raise exception '%', case when v_category.kind = 'overhead'
      then 'An overhead category goes on overhead only. Choose a direct category to tag a site, contract, client or person.'
      else 'A direct category is tagged to a site, contract, client or person. Choose an overhead category for overhead.'
      end
      using errcode = 'MLCSA';
  end if;
  if coalesce(p_rebillable, false) and p_tag_kind = 'overhead' then
    raise exception 'An overhead cost can''t be rebilled. Tag it to a site, contract, client or person.'
      using errcode = 'MLCS8';
  end if;

  if p_evidence_file_id is not null and not exists (
    select 1 from public.cost_evidence_files f
    where f.organisation_id = p_organisation_id
      and f.id = p_evidence_file_id
      and f.uploaded_by = p_actor
      and f.created_at > now() - interval '2 hours'
      and not exists (
        select 1 from public.cost_entries e where e.evidence_file_id = f.id
      )
  ) then
    raise exception 'That file can''t be used. Choose it again.' using errcode = 'MLCS7';
  end if;

  insert into public.cost_entries (
    organisation_id, category_id, amount_kobo, entry_date, schedule, start_month, end_month,
    spread_months, tag_kind, site_id, contract_id, client_id, worker_id, rebillable, description,
    evidence_file_id, created_by, project_id
  ) values (
    p_organisation_id, p_category_id, v_amount, p_entry_date, p_schedule, v_start,
    case when p_schedule = 'recurring_monthly' then p_end_month end,
    case when p_schedule = 'spread' then p_spread_months end,
    p_tag_kind,
    case when p_tag_kind = 'site' then p_tag_id end,
    case when p_tag_kind = 'contract' then p_tag_id end,
    case when p_tag_kind = 'client' then p_tag_id end,
    case when p_tag_kind = 'worker' then p_tag_id end,
    coalesce(p_rebillable, false), v_description, p_evidence_file_id, p_actor, p_project_id
  )
  returning id into v_id;
  return jsonb_build_object('id', v_id);
end;
$$;

revoke all on function private.cost_entry_write(uuid, uuid, uuid, text, date, text, date, integer, text, uuid, boolean, text, uuid, uuid)
  from public, anon, authenticated;

-- From 20261210110000_costs.sql, plus p_project_id (last, default null).

create function private.log_cost_entry(
  p_organisation_id uuid,
  p_category_id uuid,
  p_amount_kobo text,
  p_entry_date date,
  p_schedule text,
  p_tag_kind text,
  p_description text,
  p_end_month date default null,
  p_spread_months integer default null,
  p_tag_id uuid default null,
  p_rebillable boolean default false,
  p_project_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  return private.cost_entry_write(
    private.session_uid(), p_organisation_id, p_category_id, p_amount_kobo, p_entry_date,
    p_schedule, p_end_month, p_spread_months, p_tag_kind, p_tag_id, p_rebillable, p_description,
    null, p_project_id
  );
end;
$$;

revoke all on function private.log_cost_entry(uuid, uuid, text, date, text, text, text, date, integer, uuid, boolean, uuid)
  from public, anon;
grant execute on function private.log_cost_entry(uuid, uuid, text, date, text, text, text, date, integer, uuid, boolean, uuid)
  to authenticated;

create function public.log_cost_entry(
  p_organisation_id uuid,
  p_category_id uuid,
  p_amount_kobo text,
  p_entry_date date,
  p_schedule text,
  p_tag_kind text,
  p_description text,
  p_end_month date default null,
  p_spread_months integer default null,
  p_tag_id uuid default null,
  p_rebillable boolean default false,
  p_project_id uuid default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.log_cost_entry(p_organisation_id, p_category_id, p_amount_kobo, p_entry_date,
    p_schedule, p_tag_kind, p_description, p_end_month, p_spread_months, p_tag_id, p_rebillable,
    p_project_id)
$$;

revoke all on function public.log_cost_entry(uuid, uuid, text, date, text, text, text, date, integer, uuid, boolean, uuid)
  from public, anon;
grant execute on function public.log_cost_entry(uuid, uuid, text, date, text, text, text, date, integer, uuid, boolean, uuid)
  to authenticated;

-- From 20261210110000_costs.sql, plus p_project_id (last, default null).

-- The server read the object back from the bucket, checked its type from its magic bytes and its
-- size and worked out its sha256; here the file and its entry are recorded together for the
-- person it verified (all or nothing). The object must be at the file's own path, fresh, with that
-- size and type, and the upload one this person started (cost_evidence_uploads).
create function private.record_cost_entry_with_evidence(
  p_actor uuid,
  p_organisation_id uuid,
  p_category_id uuid,
  p_amount_kobo text,
  p_entry_date date,
  p_schedule text,
  p_tag_kind text,
  p_description text,
  p_file_id uuid,
  p_file_ext text,
  p_file_name text,
  p_size_bytes bigint,
  p_sha256 text,
  p_end_month date default null,
  p_spread_months integer default null,
  p_tag_id uuid default null,
  p_rebillable boolean default false,
  p_project_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_path text;
  v_mime text;
  v_size bigint;
  v_type text;
  v_uploaded_at timestamptz;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server records cost evidence.' using errcode = '42501';
  end if;
  perform private.assert_cost_writer(p_organisation_id, p_actor);
  if p_file_id is null then
    raise exception 'Choose the file again.' using errcode = 'MLCS7';
  end if;

  -- Only an upload this person started here, in the last 90 minutes (L1; the cap is on starts).
  if not exists (
    select 1 from public.cost_evidence_uploads u
    where u.id = p_file_id
      and u.organisation_id = p_organisation_id
      and u.uploaded_by = p_actor
      and u.file_ext = p_file_ext
      and u.created_at > now() - interval '90 minutes'
  ) then
    raise exception 'Choose the file again.' using errcode = 'MLCS7';
  end if;

  v_mime := case p_file_ext
    when 'pdf' then 'application/pdf'
    when 'png' then 'image/png'
    when 'jpg' then 'image/jpeg'
  end;
  if v_mime is null then
    raise exception 'Upload a PDF, PNG or JPEG.' using errcode = 'MLCS7';
  end if;
  v_path := p_organisation_id::text || '/' || p_file_id::text || '.' || p_file_ext;

  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype', o.created_at
  into v_size, v_type, v_uploaded_at
  from storage.objects o
  where o.bucket_id = 'cost-evidence' and o.name = v_path;
  if not found then
    raise exception 'The file didn''t arrive. Choose it again.' using errcode = 'MLCS7';
  end if;
  if v_uploaded_at is null or v_uploaded_at <= now() - interval '90 minutes' then
    raise exception 'That upload is too old. Choose it again.' using errcode = 'MLCS7';
  end if;
  if v_size is distinct from p_size_bytes or v_type is distinct from v_mime then
    raise exception 'The upload doesn''t match the file chosen. Choose it again.'
      using errcode = 'MLCS7';
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  -- The audit rows name the person the server verified (L2).
  perform set_config('metalira.audit_actor', p_actor::text, true);
  insert into public.cost_evidence_files (
    id, organisation_id, file_name, file_ext, mime_type, storage_path, size_bytes, sha256,
    uploaded_by
  ) values (
    p_file_id, p_organisation_id, p_file_name, p_file_ext, v_mime, v_path, p_size_bytes, p_sha256,
    p_actor
  );
  return private.cost_entry_write(
    p_actor, p_organisation_id, p_category_id, p_amount_kobo, p_entry_date, p_schedule,
    p_end_month, p_spread_months, p_tag_kind, p_tag_id, p_rebillable, p_description, p_file_id,
    p_project_id
  );
end;
$$;

revoke all on function private.record_cost_entry_with_evidence(uuid, uuid, uuid, text, date, text, text, text, uuid, text, text, bigint, text, date, integer, uuid, boolean, uuid)
  from public, anon, authenticated;
grant execute on function private.record_cost_entry_with_evidence(uuid, uuid, uuid, text, date, text, text, text, uuid, text, text, bigint, text, date, integer, uuid, boolean, uuid)
  to service_role;

create function public.record_cost_entry_with_evidence(
  p_actor uuid,
  p_organisation_id uuid,
  p_category_id uuid,
  p_amount_kobo text,
  p_entry_date date,
  p_schedule text,
  p_tag_kind text,
  p_description text,
  p_file_id uuid,
  p_file_ext text,
  p_file_name text,
  p_size_bytes bigint,
  p_sha256 text,
  p_end_month date default null,
  p_spread_months integer default null,
  p_tag_id uuid default null,
  p_rebillable boolean default false,
  p_project_id uuid default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_cost_entry_with_evidence(p_actor, p_organisation_id, p_category_id,
    p_amount_kobo, p_entry_date, p_schedule, p_tag_kind, p_description, p_file_id, p_file_ext,
    p_file_name, p_size_bytes, p_sha256, p_end_month, p_spread_months, p_tag_id, p_rebillable,
    p_project_id)
$$;

revoke all on function public.record_cost_entry_with_evidence(uuid, uuid, uuid, text, date, text, text, text, uuid, text, text, bigint, text, date, integer, uuid, boolean, uuid)
  from public, anon, authenticated;
grant execute on function public.record_cost_entry_with_evidence(uuid, uuid, uuid, text, date, text, text, text, uuid, text, text, bigint, text, date, integer, uuid, boolean, uuid)
  to service_role;


-- ---------------------------------------------------------------------------------------------
-- 11. Stock issues and returns take a project (7.2's functions, restated whole with p_project_id)
-- ---------------------------------------------------------------------------------------------

drop function public.record_stock_movement(uuid, uuid, uuid, text, text, date, text, uuid, uuid, text, boolean, text);
drop function private.record_stock_movement(uuid, uuid, uuid, text, text, date, text, uuid, uuid, text, boolean, text);
drop function private.stock_insert(uuid, uuid, uuid, text, bigint, bigint, bigint, date, uuid, uuid, uuid, uuid, uuid, text, text, boolean);

-- From 20261210120000_materials_store.sql, plus p_project_id (last, default null).

create function private.stock_insert(
  p_organisation_id uuid,
  p_store_id uuid,
  p_item_id uuid,
  p_kind text,
  p_qty bigint,
  p_value bigint,
  p_unit bigint,
  p_date date,
  p_actor uuid,
  p_site_id uuid default null,
  p_transfer_id uuid default null,
  p_count_id uuid default null,
  p_cost_entry_id uuid default null,
  p_supplier text default null,
  p_reason text default null,
  p_override boolean default false,
  p_project_id uuid default null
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
  insert into public.stock_movements (
    organisation_id, store_id, item_id, kind, qty_milli, unit_cost_kobo, value_kobo,
    movement_date, site_id, transfer_id, count_id, cost_entry_id, supplier, reason,
    below_zero_override, created_by, project_id
  ) values (
    p_organisation_id, p_store_id, p_item_id, p_kind, p_qty, greatest(coalesce(p_unit, 0), 0),
    p_value, p_date, p_site_id, p_transfer_id, p_count_id, p_cost_entry_id, p_supplier, p_reason,
    coalesce(p_override, false), p_actor, p_project_id
  )
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.stock_insert(uuid, uuid, uuid, text, bigint, bigint, bigint, date, uuid, uuid, uuid, uuid, uuid, text, text, boolean, uuid)
  from public, anon, authenticated;

-- From 20261210120000_materials_store.sql (with its review fixes), plus p_project_id: only an
-- issue or a return names a project (MLSK7), a project of the company that isn't cancelled, by
-- an actor whose role shows Projects (private.assert_project_tag); equipment that goes to costs
-- carries it to its cost entry.

create function private.record_stock_movement(
  p_organisation_id uuid,
  p_store_id uuid,
  p_item_id uuid,
  p_kind text,
  p_qty_milli text,
  p_movement_date date,
  p_total_kobo text default null,
  p_site_id uuid default null,
  p_to_store_id uuid default null,
  p_reason text default null,
  p_override boolean default false,
  p_supplier text default null,
  p_project_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_manager boolean;
  v_store public.stores%rowtype;
  v_to public.stores%rowtype;
  v_item public.items%rowtype;
  v_qty bigint;
  v_total bigint;
  v_value bigint;
  v_unit bigint;
  v_on_hand bigint;
  v_on_hand_value bigint;
  v_reason text;
  v_supplier text;
  v_override boolean := coalesce(p_override, false);
  v_out boolean;
  v_id uuid;
  v_in_id uuid;
  v_transfer uuid;
  v_cost jsonb;
  v_cost_id uuid;
  v_category public.cost_categories%rowtype;
  v_to_qty bigint;
  v_to_value bigint;
  v_in_value bigint;
begin
  v_manager := private.assert_stock_mover(p_organisation_id, p_store_id, v_uid);
  if p_kind is null
    or p_kind not in ('purchase', 'issue', 'return', 'transfer', 'adjustment', 'write_off') then
    raise exception 'Choose what kind of movement.' using errcode = '22023';
  end if;
  v_qty := private.stock_qty(p_qty_milli, p_kind = 'adjustment');
  v_reason := private.stock_text(p_reason, 3, 500,
    'Say why in 3 to 500 characters of plain text, without web addresses or personal numbers.', true);
  if p_kind = 'purchase' then
    v_supplier := private.stock_text(p_supplier, 2, 120,
      'Name the supplier in 2 to 120 characters of plain text.', true);
  end if;
  if (p_kind in ('adjustment', 'write_off') or v_override) and v_reason is null then
    raise exception 'Say why.' using errcode = '22023';
  end if;
  if v_override and not v_manager then
    raise exception 'Only an owner, a super admin or an operations manager takes a store below zero.'
      using errcode = 'MLSK4';
  end if;
  if p_movement_date is null or p_movement_date < date '2000-01-01'
    or p_movement_date > private.org_today(p_organisation_id) then
    raise exception 'Use a date from 2000 to today.' using errcode = 'MLSK9';
  end if;

  select s.* into v_store from public.stores s
  where s.organisation_id = p_organisation_id and s.id = p_store_id;
  select i.* into v_item from public.items i
  where i.organisation_id = p_organisation_id and i.id = p_item_id;
  if v_store.id is null or v_store.status <> 'active' then
    raise exception 'Choose a store in use.' using errcode = 'MLSK2';
  end if;
  if v_item.id is null or v_item.status <> 'active' then
    raise exception 'Choose an item in use.' using errcode = 'MLSK2';
  end if;
  if p_kind in ('issue', 'return') then
    if p_site_id is null or not exists (
      select 1 from public.sites s where s.organisation_id = p_organisation_id and s.id = p_site_id
    ) then
      raise exception 'Choose the site in your company.' using errcode = 'MLSK7';
    end if;
  elsif p_site_id is not null then
    raise exception 'Only an issue or a return names a site.' using errcode = 'MLSK7';
  end if;
  if p_project_id is not null then
    if p_kind not in ('issue', 'return') then
      raise exception 'Only an issue or a return names a project.' using errcode = 'MLSK7';
    end if;
    perform private.assert_project_tag(p_organisation_id, p_project_id, v_uid);
  end if;
  if p_kind = 'transfer' then
    select s.* into v_to from public.stores s
    where s.organisation_id = p_organisation_id and s.id = p_to_store_id;
    if v_to.id is null or v_to.status <> 'active' or v_to.id = v_store.id then
      raise exception 'Choose another store in use to transfer to.' using errcode = 'MLSK7';
    end if;
    -- Both stores, in one order, so two transfers never wait on each other.
    if v_store.id < v_to.id then
      perform private.stock_lock(v_store.id, v_item.id);
      perform private.stock_lock(v_to.id, v_item.id);
    else
      perform private.stock_lock(v_to.id, v_item.id);
      perform private.stock_lock(v_store.id, v_item.id);
    end if;
  else
    if p_to_store_id is not null then
      raise exception 'Only a transfer names another store.' using errcode = 'MLSK7';
    end if;
    perform private.stock_lock(v_store.id, v_item.id);
  end if;

  select p.qty_milli, p.value_kobo into v_on_hand, v_on_hand_value
  from private.stock_position(v_store.id, v_item.id) p;
  v_out := p_kind in ('issue', 'transfer', 'write_off') or (p_kind = 'adjustment' and v_qty < 0);
  if v_out and abs(v_qty) > v_on_hand and not v_override then
    raise exception 'Only % on hand. An owner, a super admin or an operations manager can override with a reason.',
      trim(to_char(greatest(v_on_hand, 0)::numeric / 1000, 'FM999G999G999G990D999'), '.')
      using errcode = 'MLSK3';
  end if;
  if not v_out then
    v_override := false;
  end if;

  if p_kind = 'purchase' then
    if p_total_kobo is null or p_total_kobo !~ '^[0-9]{1,13}$'
      or p_total_kobo::bigint > 1000000000000 then
      raise exception 'Enter what was paid, ₦0 or more.' using errcode = '22023';
    end if;
    v_total := p_total_kobo::bigint;
    -- The unit cost keeps what was paid (the next fallback); the value settles a store brought
    -- back to exactly 0 (review L3).
    v_unit := round(v_total::numeric * 1000 / v_qty)::bigint;
    v_value := private.stock_settle_value(v_on_hand, v_on_hand_value, v_qty, v_total);
    v_id := private.stock_insert(p_organisation_id, v_store.id, v_item.id, 'purchase', v_qty,
      v_value, v_unit, p_movement_date, v_uid, p_supplier => v_supplier, p_reason => v_reason);
    return jsonb_build_object('id', v_id, 'value_kobo', v_value::text);
  elsif p_total_kobo is not null then
    raise exception 'Only a purchase takes what was paid; the rest move at the average cost.'
      using errcode = '22023';
  end if;

  v_unit := private.stock_fallback_unit(v_store.id, v_item.id);
  if v_out then
    v_value := private.stock_out_value(v_store.id, v_item.id, abs(v_qty));
  else
    -- In at the average (a return or an upward adjustment), the one function again; an in that
    -- brings the store to exactly 0 takes the value left (review L3).
    v_value := private.stock_settle_value(v_on_hand, v_on_hand_value, v_qty,
      private.stock_average_value(v_on_hand, v_on_hand_value, v_qty, v_unit));
  end if;

  if p_kind = 'issue' then
    if v_item.is_equipment and v_value::numeric * 1000 > 10000000::numeric * v_qty then
      -- Review L1: only an owner, a super admin or an operations manager (not every cost writer).
      if not v_manager then
        raise exception 'Equipment above ₦100,000 a unit goes to costs. Ask an owner or an operations manager to issue it.'
          using errcode = 'MLSK5';
      end if;
      select c.* into v_category from public.cost_categories c
      where c.organisation_id = p_organisation_id and c.id = v_item.category_id;
      if v_category.id is null or v_category.kind <> 'direct' or v_category.status <> 'active' then
        raise exception 'Give this equipment a direct cost category first, so it goes to costs.'
          using errcode = 'MLSK6';
      end if;
      v_cost := private.cost_entry_write(
        v_uid, p_organisation_id, v_category.id, v_value::text, p_movement_date, 'spread', null,
        12, 'site', p_site_id, false,
        left('Equipment from ' || v_store.name || ': ' || v_item.name, 200), null, p_project_id
      );
      v_cost_id := (v_cost ->> 'id')::uuid;
    end if;
    v_id := private.stock_insert(p_organisation_id, v_store.id, v_item.id, 'issue', -v_qty,
      -v_value, v_unit, p_movement_date, v_uid, p_site_id => p_site_id,
      p_cost_entry_id => v_cost_id, p_reason => v_reason, p_override => v_override,
      p_project_id => p_project_id);
  elsif p_kind = 'return' then
    -- Review M1: equipment issued to this site as a cost (and not reversed on Costs) never comes
    -- back into a store as stock, or it would be counted twice.
    if exists (
      select 1 from public.stock_movements m
      join public.cost_entries c
        on c.organisation_id = m.organisation_id and c.id = m.cost_entry_id
      where m.organisation_id = p_organisation_id and m.item_id = v_item.id
        and m.site_id = p_site_id and m.kind = 'issue' and m.cost_entry_id is not null
        and not exists (select 1 from public.cost_entries r where r.reverses_id = c.id)
    ) then
      raise exception 'This equipment went to costs when it was issued to the site. Reverse its cost entry on Costs instead of returning it.'
        using errcode = 'MLSKB';
    end if;
    v_id := private.stock_insert(p_organisation_id, v_store.id, v_item.id, 'return', v_qty,
      v_value, v_unit, p_movement_date, v_uid, p_site_id => p_site_id, p_reason => v_reason,
      p_project_id => p_project_id);
  elsif p_kind = 'transfer' then
    v_transfer := gen_random_uuid();
    -- The in carries the out's value, unless it brings the other store to exactly 0 (review L3).
    select p.qty_milli, p.value_kobo into v_to_qty, v_to_value
    from private.stock_position(v_to.id, v_item.id) p;
    v_in_value := private.stock_settle_value(v_to_qty, v_to_value, v_qty, v_value);
    v_id := private.stock_insert(p_organisation_id, v_store.id, v_item.id, 'transfer_out', -v_qty,
      -v_value, v_unit, p_movement_date, v_uid, p_transfer_id => v_transfer,
      p_reason => v_reason, p_override => v_override);
    v_in_id := private.stock_insert(p_organisation_id, v_to.id, v_item.id, 'transfer_in', v_qty,
      v_in_value, v_unit, p_movement_date, v_uid, p_transfer_id => v_transfer, p_reason => v_reason);
  elsif p_kind = 'adjustment' then
    v_id := private.stock_insert(p_organisation_id, v_store.id, v_item.id, 'adjustment', v_qty,
      case when v_qty < 0 then -v_value else v_value end, v_unit, p_movement_date, v_uid,
      p_reason => v_reason, p_override => v_override);
  else
    v_id := private.stock_insert(p_organisation_id, v_store.id, v_item.id, 'write_off', -v_qty,
      -v_value, v_unit, p_movement_date, v_uid, p_reason => v_reason, p_override => v_override);
  end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'id', v_id,
    'in_id', v_in_id,
    'value_kobo', v_value::text,
    'cost_entry_id', v_cost_id
  ));
end;
$$;

revoke all on function private.record_stock_movement(uuid, uuid, uuid, text, text, date, text, uuid, uuid, text, boolean, text, uuid) from public, anon;
grant execute on function private.record_stock_movement(uuid, uuid, uuid, text, text, date, text, uuid, uuid, text, boolean, text, uuid) to authenticated;

create function public.record_stock_movement(
  p_organisation_id uuid,
  p_store_id uuid,
  p_item_id uuid,
  p_kind text,
  p_qty_milli text,
  p_movement_date date,
  p_total_kobo text default null,
  p_site_id uuid default null,
  p_to_store_id uuid default null,
  p_reason text default null,
  p_override boolean default false,
  p_supplier text default null,
  p_project_id uuid default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_stock_movement(p_organisation_id, p_store_id, p_item_id, p_kind,
    p_qty_milli, p_movement_date, p_total_kobo, p_site_id, p_to_store_id, p_reason, p_override,
    p_supplier, p_project_id)
$$;

revoke all on function public.record_stock_movement(uuid, uuid, uuid, text, text, date, text, uuid, uuid, text, boolean, text, uuid) from public, anon;
grant execute on function public.record_stock_movement(uuid, uuid, uuid, text, text, date, text, uuid, uuid, text, boolean, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 12. Work units take a project tag (the guard from 20261127130000_invoices.sql, restated whole)
-- ---------------------------------------------------------------------------------------------

-- The Work Unit guard (6.2's latest version), with one change: while set_project_work says so
-- (metalira.project_work_tag, transaction-local), an update that changes only project_id passes.
-- Nothing else about a unit ever changes that way, whoever writes.

create or replace function private.work_units_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_moving constant text[] := array['status', 'cancelled_by_decision_id', 'cancelled_at'];
  v_job_moving constant text[] := array['status', 'cancelled_at', 'cancel_reason', 'cancelled_by'];
  v_kind text;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'approved' or new.cancelled_by_decision_id is not null
      or new.cancel_reason is not null or new.cancelled_by is not null then
      raise exception 'A new Work Unit starts approved.' using errcode = 'MLTA0';
    end if;
    if new.kind = 'job' then
      -- A job's site is one of its contract's client sites, whoever writes it.
      if not exists (
        select 1
        from public.contract_sites cs
        join public.sites s on s.organisation_id = cs.organisation_id and s.id = cs.site_id
        where cs.organisation_id = new.organisation_id and cs.contract_id = new.contract_id
          and cs.site_id = new.site_id and s.kind = 'client'
      ) then
        raise exception 'A job''s site is one of its contract''s sites.' using errcode = 'MLJB4';
      end if;
      new.recorded_by := coalesce(private.session_uid(), new.recorded_by);
    end if;
    new.created_at := now();
    new.cancelled_at := null;
    return new;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'A Work Unit is never deleted. Reopen its day to cancel it.' using errcode = 'MLTA0';
  end if;
  -- Slice 8.0: the project tag, and nothing else, through set_project_work only.
  if coalesce(current_setting('metalira.project_work_tag', true), '') = 'on'
    and new.project_id is distinct from old.project_id
    and (to_jsonb(new) - 'project_id') is not distinct from (to_jsonb(old) - 'project_id') then
    return new;
  end if;
  if old.kind = 'job' then
    if old.status <> 'approved' or new.status <> 'cancelled' or new.cancel_reason is null
      or (to_jsonb(new) - v_job_moving) is distinct from (to_jsonb(old) - v_job_moving) then
      raise exception 'A recorded job never changes, except to be cancelled once with a reason.'
        using errcode = 'MLTA0';
    end if;
    if private.work_unit_billed(old.organisation_id, old.id) then
      raise exception 'This job is on an invoice. Credit the invoice line first.'
        using errcode = 'MLINB';
    end if;
    new.cancelled_by := coalesce(private.session_uid(), new.cancelled_by);
    new.cancelled_at := now();
    return new;
  end if;
  if old.status <> 'approved' or new.status <> 'cancelled' or new.cancelled_by_decision_id is null
    or (to_jsonb(new) - v_moving) is distinct from (to_jsonb(old) - v_moving) then
    raise exception 'A Work Unit never changes, except to be cancelled once by reopening its day.'
      using errcode = 'MLTA0';
  end if;
  -- Slice 6.2: billed work is locked (decision 7), whoever writes.
  if private.work_unit_billed(old.organisation_id, old.id) then
    raise exception 'This day is on an invoice. Credit the invoice line first.'
      using errcode = 'MLINB';
  end if;
  -- The cancelling decision is the line's latest one (security review L3).
  select d.decision into v_kind
  from public.timesheet_decisions d
  where d.organisation_id = new.organisation_id
    and d.id = new.cancelled_by_decision_id
    and d.line_id = new.timesheet_line_id
    and d.seq = (
      select max(x.seq) from public.timesheet_decisions x
      where x.organisation_id = new.organisation_id and x.line_id = new.timesheet_line_id
    );
  if v_kind is null or v_kind not in ('reopened', 'disputed') then
    raise exception 'Only reopening its day cancels a Work Unit.' using errcode = 'MLTA0';
  end if;
  new.cancelled_at := now();
  return new;
end;
$$;

revoke all on function private.work_units_guard() from public, anon, authenticated;
