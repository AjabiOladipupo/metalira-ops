-- Slice 8.2: scope and change control (docs/PHASE_8.md "What 8.2 built"; CLAUDE.md rules 2, 3
-- and 4). Owner decisions of 10 Dec 2026; merge approval for Phase 8 given 11 Dec 2026. No
-- amounts anywhere: costing is entered on the budget (8.4).
--
-- 1. public.project_scope_versions: a project's scope statement (deliverables, in scope, out of
--    scope, acceptance criteria) as numbered, dated versions. Insert-only: a version is never
--    edited or deleted (MLSC1). Version 1 is the first statement, written directly by someone who
--    runs projects; every later version comes from an approved change request, and only from one
--    ((version = 1) = (change_id is null), checked by the table).
-- 2. public.project_scope_changes: a change request raised by someone who runs projects against
--    the scope version in force: what changes (a summary), the reason, an impact note (no
--    amounts, MLSC9) and the whole proposed statement. Insert-only.
-- 3. public.project_scope_decisions: one decision per request, insert-only: approved or
--    rejected by the project's manager recorded when it was raised (review M1), an owner or a
--    super admin, never by the person who raised it (MLSC4); or withdrawn by the person who raised it. Approval inserts the next scope version
--    in the same transaction, only while the request's base is still the scope in force (MLSC7).
--
-- Who: the runners (private.assert_project_runner: owner, super admin, admin, ops manager and the
-- Projects pack, Projects area shown) write the first statement and raise requests; the
-- project's manager, an owner or a super admin decides; Finance and the runners read (the
-- project readers). HR and line managers, who read the projects list for mapping, don't read
-- scope. Rows are written only by the definers below and audited by the row triggers.
--
-- Refusals (SQLSTATE), mapped in src/server/projects/scope.ts:
--   MLSC1 scope rows are never edited or deleted   MLSC2 the first statement is set once; later
--   changes are requests (or: set the first statement before raising one)   MLSC3 a cancelled
--   project   MLSC4 nobody decides their own request   MLSC5 only the project's manager when
--   the request was raised (manager_at_raise), an owner or a super admin decides   MLSC6 the request isn't waiting (decided or not found)
--   MLSC7 the scope changed since the request was raised   MLSC8 nothing in the scope changes
--   MLSC9 amounts left in the text   MLSCA only the person who raised it withdraws it
--   MLSCB too many requests waiting   42501 the wrong role; MLAR1 Projects hidden;
--   22023 invalid text; P0002 not found

-- ---------------------------------------------------------------------------------------------
-- 1. Text
-- ---------------------------------------------------------------------------------------------

-- Multi-line plain text: line breaks kept (at most one blank line in a row), tabs and runs of
-- spaces made one space, trimmed. Null when empty and not required. Refused (22023): control
-- characters, angle brackets, web addresses, personal numbers (rule 9). Refused (MLSC9): amounts
-- (a naira sign, NGN, naira, kobo or another currency sign), because costing is the budget's (8.4).
create function private.project_scope_text(
  p_text text,
  p_min integer,
  p_max integer,
  p_message text,
  p_required boolean
)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  -- Review L1 and L2: read after NFKC (fullwidth digits, signs and letters become plain ones).
  v_text text := normalize(coalesce(p_text, ''), NFKC);
begin
  v_text := regexp_replace(v_text, '\r\n?', E'\n', 'g');
  v_text := regexp_replace(v_text, '[\t ]+', ' ', 'g');
  v_text := regexp_replace(v_text, ' ?\n ?', E'\n', 'g');
  v_text := regexp_replace(v_text, '\n{3,}', E'\n\n', 'g');
  v_text := nullif(btrim(v_text, E' \n'), '');
  if v_text is null then
    if p_required then
      raise exception '%', p_message using errcode = '22023';
    end if;
    return null;
  end if;
  if char_length(v_text) < p_min or char_length(v_text) > p_max
    or v_text ~ '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]' or v_text ~* '(://|www\.)'
    or private.has_personal_number(v_text)
    -- Review L2: 10 or more digits joined by spaces, line breaks, dots, slashes, brackets,
    -- commas, low lines or dashes (the incident text rule, FU.1 L-C).
    or v_text ~ private.incident_long_number_pattern() then
    raise exception '%', p_message using errcode = '22023';
  end if;
  -- Review L1, the same three rules as src/lib/project-scope.ts: (1) a currency sign or word:
  -- naira sign, $, pound, euro, NGN, USD, naira, kobo, dollar(s); (2) a capital N right before
  -- digits (N2,500,000, N 2.5m); (3) money shorthand on a number: k written on it (50k), or
  -- million, billion or bn on it or after a space. A bare m is a length (3 m of cable), never
  -- money; quantities and dates (40 doors, 15/01/2027) are fine.
  if v_text ~* '(₦|[$£€]|\m(ngn|usd|naira|kobo|dollars?)\M)'
    or v_text ~ '(^|[^[:alnum:]])N ?[0-9]'
    or v_text ~* '[0-9]( ?(million|billion|bn)|k)\M' then
    raise exception 'Leave amounts out of the scope. Costing goes on the project''s budget.'
      using errcode = 'MLSC9';
  end if;
  return v_text;
end;
$$;

revoke all on function private.project_scope_text(text, integer, integer, text, boolean)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

create table public.project_scope_versions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  version integer not null constraint project_scope_versions_version check (version between 1 and 10000),
  deliverables text not null
    constraint project_scope_versions_deliverables check (char_length(deliverables) between 1 and 4000),
  in_scope text
    constraint project_scope_versions_in_scope check (in_scope is null or char_length(in_scope) between 1 and 4000),
  out_of_scope text
    constraint project_scope_versions_out_of_scope check (out_of_scope is null or char_length(out_of_scope) between 1 and 4000),
  acceptance_criteria text
    constraint project_scope_versions_acceptance check (
      acceptance_criteria is null or char_length(acceptance_criteria) between 1 and 4000
    ),
  -- The approved change request this version came from; none for the first statement.
  change_id uuid,
  created_by uuid not null,
  created_by_membership_id uuid,
  created_at timestamptz not null default now(),
  constraint project_scope_versions_organisation_id_id_key unique (organisation_id, id),
  constraint project_scope_versions_project_version_key unique (project_id, version),
  constraint project_scope_versions_change_key unique (change_id),
  -- Review L3: targets for the composite keys below (a change's base is of its project; a
  -- decision's version is the one made from its change).
  constraint project_scope_versions_org_id_project_key unique (organisation_id, id, project_id),
  constraint project_scope_versions_org_id_change_key unique (organisation_id, id, change_id),
  constraint project_scope_versions_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id),
  constraint project_scope_versions_first_direct check ((version = 1) = (change_id is null))
);

create index project_scope_versions_org_project_idx
  on public.project_scope_versions (organisation_id, project_id, version desc);

comment on table public.project_scope_versions is
  'A project''s scope statement as numbered, dated versions (slice 8.2). Insert-only. Version 1 is the first statement; every later one comes from an approved project_scope_changes row. Written only through set_project_scope and decide_project_scope_change.';

create table public.project_scope_changes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  -- The scope version in force when it was raised.
  base_version_id uuid not null,
  summary text not null
    constraint project_scope_changes_summary check (char_length(summary) between 3 and 500),
  reason text not null
    constraint project_scope_changes_reason check (char_length(reason) between 3 and 1000),
  impact text not null
    constraint project_scope_changes_impact check (char_length(impact) between 3 and 1000),
  -- The whole statement as it would read once approved.
  deliverables text not null
    constraint project_scope_changes_deliverables check (char_length(deliverables) between 1 and 4000),
  in_scope text
    constraint project_scope_changes_in_scope check (in_scope is null or char_length(in_scope) between 1 and 4000),
  out_of_scope text
    constraint project_scope_changes_out_of_scope check (out_of_scope is null or char_length(out_of_scope) between 1 and 4000),
  acceptance_criteria text
    constraint project_scope_changes_acceptance check (
      acceptance_criteria is null or char_length(acceptance_criteria) between 1 and 4000
    ),
  -- Review M1: the project's manager when it was raised. A manager-based decision is accepted
  -- only from this member, so reassigning the manager afterwards never lets someone decide it.
  manager_at_raise uuid,
  raised_by uuid not null,
  raised_by_membership_id uuid,
  raised_at timestamptz not null default now(),
  constraint project_scope_changes_organisation_id_id_key unique (organisation_id, id),
  constraint project_scope_changes_org_id_project_key unique (organisation_id, id, project_id),
  constraint project_scope_changes_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id),
  -- Review L3: the base version is one of this project's.
  constraint project_scope_changes_base_fkey foreign key (organisation_id, base_version_id, project_id)
    references public.project_scope_versions (organisation_id, id, project_id)
);

create index project_scope_changes_org_project_idx
  on public.project_scope_changes (organisation_id, project_id, raised_at desc);

comment on table public.project_scope_changes is
  'Scope change requests (slice 8.2): what changes, the reason, an impact note (no amounts) and the proposed statement, raised against the version in force. Insert-only; decided once in project_scope_decisions. Written only through raise_project_scope_change.';

alter table public.project_scope_versions
  -- Review L3: a version made from a change is of that change's project.
  add constraint project_scope_versions_change_fkey foreign key (organisation_id, change_id, project_id)
    references public.project_scope_changes (organisation_id, id, project_id);

create table public.project_scope_decisions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  change_id uuid not null,
  decision text not null
    constraint project_scope_decisions_decision check (decision in ('approved', 'rejected', 'withdrawn')),
  reason text
    constraint project_scope_decisions_reason check (reason is null or char_length(reason) between 3 and 1000),
  -- The scope version the approval made; none otherwise.
  version_id uuid,
  decided_by uuid not null,
  decided_by_membership_id uuid,
  decided_at timestamptz not null default now(),
  constraint project_scope_decisions_organisation_id_id_key unique (organisation_id, id),
  constraint project_scope_decisions_change_key unique (change_id),
  constraint project_scope_decisions_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id),
  -- Review L3: a decision is of its change's project, and an approval's version is the one made
  -- from that change.
  constraint project_scope_decisions_change_fkey foreign key (organisation_id, change_id, project_id)
    references public.project_scope_changes (organisation_id, id, project_id),
  constraint project_scope_decisions_version_fkey foreign key (organisation_id, version_id, change_id)
    references public.project_scope_versions (organisation_id, id, change_id),
  constraint project_scope_decisions_version_shape check ((decision = 'approved') = (version_id is not null)),
  constraint project_scope_decisions_reject_reason check (decision <> 'rejected' or reason is not null)
);

create index project_scope_decisions_org_project_idx
  on public.project_scope_decisions (organisation_id, project_id);

comment on table public.project_scope_decisions is
  'One decision per scope change request (slice 8.2): approved or rejected by the project''s manager, an owner or a super admin (never the person who raised it), or withdrawn by the person who raised it. Insert-only. Written only through decide_project_scope_change.';

-- Insert-only, whoever writes (MLSC1).
create function private.project_scope_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Scope versions, change requests and decisions are never edited or deleted.'
    using errcode = 'MLSC1';
end;
$$;

revoke all on function private.project_scope_guard() from public, anon, authenticated;

create trigger project_scope_versions_guard before update or delete on public.project_scope_versions
  for each row execute function private.project_scope_guard();
create trigger project_scope_versions_no_truncate before truncate on public.project_scope_versions
  for each statement execute function private.project_scope_guard();
create trigger project_scope_changes_guard before update or delete on public.project_scope_changes
  for each row execute function private.project_scope_guard();
create trigger project_scope_changes_no_truncate before truncate on public.project_scope_changes
  for each statement execute function private.project_scope_guard();
create trigger project_scope_decisions_guard before update or delete on public.project_scope_decisions
  for each row execute function private.project_scope_guard();
create trigger project_scope_decisions_no_truncate before truncate on public.project_scope_decisions
  for each statement execute function private.project_scope_guard();
alter table public.project_scope_versions enable always trigger project_scope_versions_guard;
alter table public.project_scope_versions enable always trigger project_scope_versions_no_truncate;
alter table public.project_scope_changes enable always trigger project_scope_changes_guard;
alter table public.project_scope_changes enable always trigger project_scope_changes_no_truncate;
alter table public.project_scope_decisions enable always trigger project_scope_decisions_guard;
alter table public.project_scope_decisions enable always trigger project_scope_decisions_no_truncate;

create trigger project_scope_versions_audit after insert on public.project_scope_versions
  for each row execute function private.audit_row_change();
create trigger project_scope_changes_audit after insert on public.project_scope_changes
  for each row execute function private.audit_row_change();
create trigger project_scope_decisions_audit after insert on public.project_scope_decisions
  for each row execute function private.audit_row_change();

-- Read by the project readers (the runners and Finance); written only by the definers below.
alter table public.project_scope_versions enable row level security;
alter table public.project_scope_changes enable row level security;
alter table public.project_scope_decisions enable row level security;

create policy project_scope_versions_select on public.project_scope_versions for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance'])
    )
  );
create policy project_scope_changes_select on public.project_scope_changes for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance'])
    )
  );
create policy project_scope_decisions_select on public.project_scope_decisions for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance'])
    )
  );

revoke all on table public.project_scope_versions from anon, authenticated, service_role;
revoke all on table public.project_scope_changes from anon, authenticated, service_role;
revoke all on table public.project_scope_decisions from anon, authenticated, service_role;
grant select on table public.project_scope_versions to authenticated, service_role;
grant select on table public.project_scope_changes to authenticated, service_role;
grant select on table public.project_scope_decisions to authenticated, service_role;

-- CR.4: the Projects page; written only by the definers below, which check the area.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('project_scope_versions', '{projects}', null, null, false, null),
  ('project_scope_changes', '{projects}', null, null, false, null),
  ('project_scope_decisions', '{projects}', null, null, false, null);

create policy project_scope_versions_area on public.project_scope_versions as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));
create policy project_scope_changes_area on public.project_scope_changes as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));
create policy project_scope_decisions_area on public.project_scope_decisions as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));

-- ---------------------------------------------------------------------------------------------
-- 3. Helpers
-- ---------------------------------------------------------------------------------------------

-- The actor's membership in the company (null when none).
create function private.project_scope_membership(p_organisation_id uuid, p_actor uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.id from public.memberships m
  where m.organisation_id = p_organisation_id and m.user_id = p_actor
  limit 1
$$;

revoke all on function private.project_scope_membership(uuid, uuid) from public, anon, authenticated;

-- Whether the actor decides a scope change request: they run projects and show the Projects
-- area, and are an owner, a super admin or the manager recorded on the request when it was raised
-- (p_manager_membership_id, review M1: never whoever manages the project now). A recorded manager
-- who has since lost the runner packs or the Projects area no longer decides; owners and super
-- admins still do. The caller refuses the person who raised it.
create function private.project_scope_decider(
  p_organisation_id uuid,
  p_manager_membership_id uuid,
  p_actor uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
      and m.packs::text[] && private.project_runner_packs()
      and not private.member_area_hidden(p_organisation_id, p_actor, 'projects')
      and (
        m.packs::text[] && array['owner', 'super_admin']
        or (p_manager_membership_id is not null and m.id = p_manager_membership_id)
      )
  )
$$;

revoke all on function private.project_scope_decider(uuid, uuid, uuid) from public, anon, authenticated;

-- Locks the project for a scope write and returns its status (P0002 when not found).
create function private.project_scope_lock(p_organisation_id uuid, p_project_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  select p.status into v_status
  from public.projects p
  where p.organisation_id = p_organisation_id and p.id = p_project_id
  for update;
  if v_status is null then
    raise exception 'That project wasn''t found.' using errcode = 'P0002';
  end if;
  return v_status;
end;
$$;

revoke all on function private.project_scope_lock(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. set_project_scope: the first statement
-- ---------------------------------------------------------------------------------------------

-- Writes a project's first scope statement (version 1). Once there is one, every change is a
-- request (MLSC2). Never on a cancelled project (MLSC3).
create function private.set_project_scope(
  p_organisation_id uuid,
  p_project_id uuid,
  p_deliverables text,
  p_in_scope text default null,
  p_out_of_scope text default null,
  p_acceptance_criteria text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_id uuid;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  if private.project_scope_lock(p_organisation_id, p_project_id) = 'cancelled' then
    raise exception 'This project is cancelled. Reopen it to set its scope.' using errcode = 'MLSC3';
  end if;
  if exists (
    select 1 from public.project_scope_versions v
    where v.organisation_id = p_organisation_id and v.project_id = p_project_id
  ) then
    raise exception 'This project has a scope already. Raise a change request to change it.'
      using errcode = 'MLSC2';
  end if;
  insert into public.project_scope_versions (
    organisation_id, project_id, version, deliverables, in_scope, out_of_scope,
    acceptance_criteria, change_id, created_by, created_by_membership_id
  ) values (
    p_organisation_id, p_project_id, 1,
    private.project_scope_text(p_deliverables, 1, 4000,
      'List the deliverables in up to 4,000 characters of plain text, without web addresses or personal numbers.', true),
    private.project_scope_text(p_in_scope, 1, 4000,
      'Say what is in scope in up to 4,000 characters of plain text, without web addresses or personal numbers.', false),
    private.project_scope_text(p_out_of_scope, 1, 4000,
      'Say what is out of scope in up to 4,000 characters of plain text, without web addresses or personal numbers.', false),
    private.project_scope_text(p_acceptance_criteria, 1, 4000,
      'Give the acceptance criteria in up to 4,000 characters of plain text, without web addresses or personal numbers.', false),
    null, v_uid, private.project_scope_membership(p_organisation_id, v_uid)
  )
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'version', 1);
end;
$$;

revoke all on function private.set_project_scope(uuid, uuid, text, text, text, text) from public, anon;
grant execute on function private.set_project_scope(uuid, uuid, text, text, text, text) to authenticated;

create function public.set_project_scope(
  p_organisation_id uuid,
  p_project_id uuid,
  p_deliverables text,
  p_in_scope text default null,
  p_out_of_scope text default null,
  p_acceptance_criteria text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_project_scope(p_organisation_id, p_project_id, p_deliverables, p_in_scope,
    p_out_of_scope, p_acceptance_criteria)
$$;

revoke all on function public.set_project_scope(uuid, uuid, text, text, text, text) from public, anon;
grant execute on function public.set_project_scope(uuid, uuid, text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. raise_project_scope_change
-- ---------------------------------------------------------------------------------------------

-- Raises a change request against the version in force (p_base_version_id must be it, MLSC7):
-- what changes, why, the impact (no amounts) and the whole proposed statement, which must differ
-- from the base (MLSC8). At most 20 requests waiting on a project (MLSCB).
create function private.raise_project_scope_change(
  p_organisation_id uuid,
  p_project_id uuid,
  p_base_version_id uuid,
  p_summary text,
  p_reason text,
  p_impact text,
  p_deliverables text,
  p_in_scope text default null,
  p_out_of_scope text default null,
  p_acceptance_criteria text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_base public.project_scope_versions%rowtype;
  v_deliverables text;
  v_in text;
  v_out text;
  v_acceptance text;
  v_id uuid;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  if private.project_scope_lock(p_organisation_id, p_project_id) = 'cancelled' then
    raise exception 'This project is cancelled. Reopen it to change its scope.' using errcode = 'MLSC3';
  end if;
  select v.* into v_base
  from public.project_scope_versions v
  where v.organisation_id = p_organisation_id and v.project_id = p_project_id
  order by v.version desc
  limit 1;
  if v_base.id is null then
    raise exception 'Set the project''s scope first. Changes are raised against it.'
      using errcode = 'MLSC2';
  end if;
  if p_base_version_id is distinct from v_base.id then
    raise exception 'The scope changed since you opened it. Refresh the page and raise the change again.'
      using errcode = 'MLSC7';
  end if;
  if (
    select count(*) from public.project_scope_changes c
    where c.organisation_id = p_organisation_id and c.project_id = p_project_id
      and not exists (select 1 from public.project_scope_decisions d where d.change_id = c.id)
  ) >= 20 then
    raise exception 'A project has at most 20 change requests waiting. Decide or withdraw some first.'
      using errcode = 'MLSCB';
  end if;

  v_deliverables := private.project_scope_text(p_deliverables, 1, 4000,
    'List the deliverables in up to 4,000 characters of plain text, without web addresses or personal numbers.', true);
  v_in := private.project_scope_text(p_in_scope, 1, 4000,
    'Say what is in scope in up to 4,000 characters of plain text, without web addresses or personal numbers.', false);
  v_out := private.project_scope_text(p_out_of_scope, 1, 4000,
    'Say what is out of scope in up to 4,000 characters of plain text, without web addresses or personal numbers.', false);
  v_acceptance := private.project_scope_text(p_acceptance_criteria, 1, 4000,
    'Give the acceptance criteria in up to 4,000 characters of plain text, without web addresses or personal numbers.', false);
  if v_deliverables = v_base.deliverables
    and v_in is not distinct from v_base.in_scope
    and v_out is not distinct from v_base.out_of_scope
    and v_acceptance is not distinct from v_base.acceptance_criteria then
    raise exception 'Change at least one part of the scope.' using errcode = 'MLSC8';
  end if;

  insert into public.project_scope_changes (
    organisation_id, project_id, base_version_id, summary, reason, impact, deliverables,
    in_scope, out_of_scope, acceptance_criteria, manager_at_raise, raised_by,
    raised_by_membership_id
  ) values (
    p_organisation_id, p_project_id, v_base.id,
    private.project_scope_text(p_summary, 3, 500,
      'Say what changes in 3 to 500 characters of plain text, without web addresses or personal numbers.', true),
    private.project_scope_text(p_reason, 3, 1000,
      'Give the reason in 3 to 1,000 characters of plain text, without web addresses or personal numbers.', true),
    private.project_scope_text(p_impact, 3, 1000,
      'Describe the impact in 3 to 1,000 characters of plain text, without web addresses or personal numbers.', true),
    v_deliverables, v_in, v_out, v_acceptance,
    -- Review M1: read under the project lock taken above.
    (select p.manager_membership_id from public.projects p
     where p.organisation_id = p_organisation_id and p.id = p_project_id),
    v_uid, private.project_scope_membership(p_organisation_id, v_uid)
  )
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'base_version', v_base.version);
end;
$$;

revoke all on function private.raise_project_scope_change(uuid, uuid, uuid, text, text, text, text, text, text, text)
  from public, anon;
grant execute on function private.raise_project_scope_change(uuid, uuid, uuid, text, text, text, text, text, text, text)
  to authenticated;

create function public.raise_project_scope_change(
  p_organisation_id uuid,
  p_project_id uuid,
  p_base_version_id uuid,
  p_summary text,
  p_reason text,
  p_impact text,
  p_deliverables text,
  p_in_scope text default null,
  p_out_of_scope text default null,
  p_acceptance_criteria text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.raise_project_scope_change(p_organisation_id, p_project_id, p_base_version_id,
    p_summary, p_reason, p_impact, p_deliverables, p_in_scope, p_out_of_scope, p_acceptance_criteria)
$$;

revoke all on function public.raise_project_scope_change(uuid, uuid, uuid, text, text, text, text, text, text, text)
  from public, anon;
grant execute on function public.raise_project_scope_change(uuid, uuid, uuid, text, text, text, text, text, text, text)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. decide_project_scope_change
-- ---------------------------------------------------------------------------------------------

-- Decides a waiting request once (MLSC6):
-- - approved or rejected by the project's manager, an owner or a super admin (MLSC5), never the
--   person who raised it (MLSC4); a rejection gives a reason, an approval may. Approval inserts
--   the next scope version from the request, only while its base is the version in force (MLSC7)
--   and the project isn't cancelled (MLSC3).
-- - withdrawn by the person who raised it (MLSCA), with an optional reason.
create function private.decide_project_scope_change(
  p_organisation_id uuid,
  p_change_id uuid,
  p_decision text,
  p_reason text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_change public.project_scope_changes%rowtype;
  v_status text;
  v_latest public.project_scope_versions%rowtype;
  v_reason text;
  v_version_id uuid;
  v_version integer;
  v_membership uuid;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  if p_decision is null or p_decision not in ('approved', 'rejected', 'withdrawn') then
    raise exception 'Choose approve, reject or withdraw.' using errcode = '22023';
  end if;
  select c.* into v_change
  from public.project_scope_changes c
  where c.organisation_id = p_organisation_id and c.id = p_change_id;
  if v_change.id is null then
    raise exception 'That change request wasn''t found.' using errcode = 'P0002';
  end if;
  v_status := private.project_scope_lock(p_organisation_id, v_change.project_id);
  if exists (select 1 from public.project_scope_decisions d where d.change_id = v_change.id) then
    raise exception 'This change request was decided already.' using errcode = 'MLSC6';
  end if;

  if p_decision = 'withdrawn' then
    if v_change.raised_by is distinct from v_uid then
      raise exception 'Only the person who raised a change request withdraws it.' using errcode = 'MLSCA';
    end if;
  else
    if v_change.raised_by = v_uid then
      raise exception 'Nobody decides their own change request. Ask the project''s manager or an owner.'
        using errcode = 'MLSC4';
    end if;
    if not private.project_scope_decider(p_organisation_id, v_change.manager_at_raise, v_uid) then
      raise exception 'Only the project''s manager when it was raised, an owner or a super admin decides a scope change.'
        using errcode = 'MLSC5';
    end if;
  end if;

  v_reason := private.project_scope_text(p_reason, 3, 1000,
    'Give the reason in 3 to 1,000 characters of plain text, without web addresses or personal numbers.',
    p_decision = 'rejected');
  v_membership := private.project_scope_membership(p_organisation_id, v_uid);

  if p_decision = 'approved' then
    if v_status = 'cancelled' then
      raise exception 'This project is cancelled. Reopen it to change its scope.' using errcode = 'MLSC3';
    end if;
    select v.* into v_latest
    from public.project_scope_versions v
    where v.organisation_id = p_organisation_id and v.project_id = v_change.project_id
    order by v.version desc
    limit 1;
    if v_latest.id is distinct from v_change.base_version_id then
      raise exception 'The scope changed since this request was raised. Reject it, or withdraw it and raise it again.'
        using errcode = 'MLSC7';
    end if;
    v_version := v_latest.version + 1;
    insert into public.project_scope_versions (
      organisation_id, project_id, version, deliverables, in_scope, out_of_scope,
      acceptance_criteria, change_id, created_by, created_by_membership_id
    ) values (
      p_organisation_id, v_change.project_id, v_version, v_change.deliverables,
      v_change.in_scope, v_change.out_of_scope, v_change.acceptance_criteria, v_change.id,
      v_uid, v_membership
    )
    returning id into v_version_id;
  end if;

  insert into public.project_scope_decisions (
    organisation_id, project_id, change_id, decision, reason, version_id, decided_by,
    decided_by_membership_id
  ) values (
    p_organisation_id, v_change.project_id, v_change.id, p_decision, v_reason, v_version_id,
    v_uid, v_membership
  );
  return jsonb_build_object('decision', p_decision, 'version', v_version);
end;
$$;

revoke all on function private.decide_project_scope_change(uuid, uuid, text, text) from public, anon;
grant execute on function private.decide_project_scope_change(uuid, uuid, text, text) to authenticated;

create function public.decide_project_scope_change(
  p_organisation_id uuid,
  p_change_id uuid,
  p_decision text,
  p_reason text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.decide_project_scope_change(p_organisation_id, p_change_id, p_decision, p_reason)
$$;

revoke all on function public.decide_project_scope_change(uuid, uuid, text, text) from public, anon;
grant execute on function public.decide_project_scope_change(uuid, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. project_scope_history: the read the project page shows
-- ---------------------------------------------------------------------------------------------

-- A project's scope versions (newest first) and change requests (newest first, with their
-- decision), each with the name of who wrote it (names only, no contact details), whether the
-- reader raised it and decides it, and whether the reader would decide a request raised now. At most 200 of each.
-- For project readers (42501, MLAR1).
create function private.project_scope_history(p_organisation_id uuid, p_project_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_versions jsonb;
  v_changes jsonb;
begin
  perform private.assert_project_reader(p_organisation_id, v_uid);
  if not exists (
    select 1 from public.projects p
    where p.organisation_id = p_organisation_id and p.id = p_project_id
  ) then
    raise exception 'That project wasn''t found.' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(x.item order by x.version desc), '[]'::jsonb) into v_versions
  from (
    select v.version, jsonb_build_object(
      'id', v.id,
      'version', v.version,
      'deliverables', v.deliverables,
      'in_scope', v.in_scope,
      'out_of_scope', v.out_of_scope,
      'acceptance_criteria', v.acceptance_criteria,
      'change_id', v.change_id,
      'created_at', v.created_at,
      'created_by_name', coalesce(nullif(btrim(pr.full_name), ''), 'A team member')
    ) as item
    from public.project_scope_versions v
    left join public.profiles pr on pr.user_id = v.created_by
    where v.organisation_id = p_organisation_id and v.project_id = p_project_id
    order by v.version desc
    limit 200
  ) x;

  select coalesce(jsonb_agg(x.item order by x.raised_at desc, x.id), '[]'::jsonb) into v_changes
  from (
    select c.raised_at, c.id, jsonb_build_object(
      'id', c.id,
      'base_version', b.version,
      'summary', c.summary,
      'reason', c.reason,
      'impact', c.impact,
      'deliverables', c.deliverables,
      'in_scope', c.in_scope,
      'out_of_scope', c.out_of_scope,
      'acceptance_criteria', c.acceptance_criteria,
      'raised_at', c.raised_at,
      'raised_by_name', coalesce(nullif(btrim(pr.full_name), ''), 'A team member'),
      'raised_by_you', c.raised_by = v_uid,
      -- Review M1: whether the reader decides this request (never one they raised).
      'you_decide', c.raised_by <> v_uid
        and private.project_scope_decider(p_organisation_id, c.manager_at_raise, v_uid),
      'decision', d.decision,
      'decision_reason', d.reason,
      'decided_at', d.decided_at,
      'decided_by_name', case when d.id is null then null
        else coalesce(nullif(btrim(dp.full_name), ''), 'A team member') end,
      'new_version', nv.version
    ) as item
    from public.project_scope_changes c
    join public.project_scope_versions b
      on b.organisation_id = c.organisation_id and b.id = c.base_version_id
    left join public.profiles pr on pr.user_id = c.raised_by
    left join public.project_scope_decisions d on d.change_id = c.id
    left join public.profiles dp on dp.user_id = d.decided_by
    left join public.project_scope_versions nv
      on nv.organisation_id = d.organisation_id and nv.id = d.version_id
    where c.organisation_id = p_organisation_id and c.project_id = p_project_id
    order by c.raised_at desc, c.id
    limit 200
  ) x;

  return jsonb_build_object(
    'versions', v_versions,
    'changes', v_changes,
    -- Whether the reader would decide a request raised now (the project's manager now, an owner
    -- or a super admin); each request carries its own you_decide.
    'you_decide', private.project_scope_decider(p_organisation_id,
      (select p.manager_membership_id from public.projects p
       where p.organisation_id = p_organisation_id and p.id = p_project_id), v_uid)
  );
end;
$$;

revoke all on function private.project_scope_history(uuid, uuid) from public, anon;
grant execute on function private.project_scope_history(uuid, uuid) to authenticated;

create function public.project_scope_history(p_organisation_id uuid, p_project_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.project_scope_history(p_organisation_id, p_project_id)
$$;

revoke all on function public.project_scope_history(uuid, uuid) from public, anon;
grant execute on function public.project_scope_history(uuid, uuid) to authenticated;
