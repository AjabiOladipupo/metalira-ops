-- Slice 4.3b (docs/PHASE_12_WAVE_4.md): branch managers, part 1. The limit itself. A limited
-- operations manager keeps their login and membership but holds NO role in the database: no packs,
-- not a member for user_org_ids(), and the Data API refuses everything but a short list. The one
-- thing opened is the staff records of the people mapped to their branches. Nobody is limited until
-- 4.3c adds the screen: no signed-in person may call set_branch_limit yet, and every check below
-- reads as before while memberships.branch_limited is false everywhere.
--
-- Refusals: MLBR1 (not open to a limited manager), MLBR2 (the login belongs to another company),
-- MLBR3 (the login is limited in another company), MLBR4 (lift the limit first), MLBR5 (only an
-- operations manager can be limited), MLBR6 (a place that isn't the company's).

alter table public.memberships add column branch_limited boolean not null default false;
alter table public.memberships add constraint memberships_branch_limit_kind
  check (not branch_limited or role::text = 'ops_manager');
create index memberships_branch_limited_idx on public.memberships (user_id) where branch_limited;

comment on column public.memberships.branch_limited is
  'Slice 4.3b: an operations manager limited to branches. They hold no packs and see only staff records at their branches (manager_branches).';

-- ---------------------------------------------------------------------------------------------
-- A manager's branches
-- ---------------------------------------------------------------------------------------------

create table public.manager_branches (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  membership_id uuid not null,
  site_id uuid not null,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  constraint manager_branches_once unique (membership_id, site_id),
  constraint manager_branches_membership_fk foreign key (organisation_id, membership_id)
    references public.memberships (organisation_id, id) on delete cascade,
  constraint manager_branches_site_fk foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id) on delete cascade
);
create index manager_branches_org_idx on public.manager_branches (organisation_id);
create index manager_branches_site_idx on public.manager_branches (organisation_id, site_id);

alter table public.manager_branches enable row level security;
revoke all on table public.manager_branches from anon, authenticated, service_role;
grant select on table public.manager_branches to authenticated, service_role;

create policy manager_branches_area on public.manager_branches as restrictive for select to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['settings'])));
create policy manager_branches_select on public.manager_branches for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'super_admin'])));

create trigger manager_branches_audit after insert or update on public.manager_branches
  for each row execute function private.audit_row_change();
create trigger manager_branches_audit_delete after delete on public.manager_branches
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.audit_row_change();

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('manager_branches', '{settings}', '{settings}', null, false);
create trigger manager_branches_area_ins after insert on public.manager_branches referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger manager_branches_area_upd after update on public.manager_branches
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger manager_branches_area_del after delete on public.manager_branches referencing old table as old_rows
  for each statement when (not private.deleting_company()) execute function private.area_write_guard();
alter table public.manager_branches enable always trigger manager_branches_area_ins;
alter table public.manager_branches enable always trigger manager_branches_area_upd;
alter table public.manager_branches enable always trigger manager_branches_area_del;

insert into private.audit_rules (scope, name, areas, admin_reads, kind, background)
values ('part', 'manager_branches', '{settings}', false, 'team', false);

-- ---------------------------------------------------------------------------------------------
-- The limit holds whoever writes
-- ---------------------------------------------------------------------------------------------

-- A limited login belongs to one company only, so the Data API can close it whole; the role of a
-- limited manager can't change and only an owner or super admin removes them.
create function private.memberships_branch_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.branch_limited and auth.uid() is not null
      and not private.has_role(old.organisation_id, array['owner', 'super_admin']) then
      raise exception 'Only an owner or super admin can remove a manager who is limited to branches.'
        using errcode = 'MLBR4';
    end if;
    return old;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('branch_limit:' || new.user_id::text, 0));
  if new.branch_limited then
    if new.role::text <> 'ops_manager' then
      raise exception 'Lift this manager''s branch limit before you change their role.'
        using errcode = 'MLBR4';
    end if;
    if exists (select 1 from public.memberships m
      where m.user_id = new.user_id and m.id <> new.id) then
      raise exception 'This login also belongs to another company, so it can''t be limited to branches.'
        using errcode = 'MLBR2';
    end if;
  elsif exists (select 1 from public.memberships m
    where m.user_id = new.user_id and m.branch_limited and m.id <> new.id) then
    raise exception 'This login is limited to branches in another company. Use a different email address.'
      using errcode = 'MLBR3';
  end if;
  return new;
end;
$$;
revoke all on function private.memberships_branch_guard() from public, anon, authenticated;

create trigger memberships_branch_guard before insert or update on public.memberships
  for each row execute function private.memberships_branch_guard();
create trigger memberships_branch_guard_delete before delete on public.memberships
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.memberships_branch_guard();

-- ---------------------------------------------------------------------------------------------
-- No role while limited
-- ---------------------------------------------------------------------------------------------
-- Every rule in the app reads packs (private.has_role, role_org_ids) or user_org_ids(). The few
-- that must still see a limited manager are patched, each from the definition in force.

create function pg_temp.branch_patch(p_function regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_function);
begin
  if length(v_def) - length(replace(v_def, p_old, '')) <> length(p_old) then
    raise exception 'Slice 4.3b: % is not as expected: %', p_function, p_old;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

select pg_temp.branch_patch('private.memberships_packs()',
  E'  if new.role = ''custom'' and new.custom_role_id is null then\n',
  E'  if new.branch_limited then\n    -- 4.3b: a limited manager holds no role.\n    new.packs := ''{}'';\n  elsif new.role = ''custom'' and new.custom_role_id is null then\n');

select pg_temp.branch_patch('private.user_org_ids()',
  'where m.user_id = (select private.session_uid())',
  'where m.user_id = (select private.session_uid())
    and not m.branch_limited -- 4.3b');

-- Two-step sign-in asks a limited manager for a code as it did before.
select pg_temp.branch_patch('private.two_step_due_at(uuid, uuid)',
  'm.packs && private.manager_packs()',
  '(m.packs && private.manager_packs() or m.branch_limited)');
select pg_temp.branch_patch('private.two_step_reset_refusal(uuid, uuid, uuid)',
  'coalesce(t.packs && private.manager_packs(), false)',
  'coalesce(t.packs && private.manager_packs() or t.branch_limited, false)');

-- Owners still see and manage them on Settings, Team.
select pg_temp.branch_patch('private.team_members_impl(uuid)',
  'm.packs && private.manager_packs()',
  '(m.packs && private.manager_packs() or m.branch_limited)');

drop function pg_temp.branch_patch(regprocedure, text, text);

-- ---------------------------------------------------------------------------------------------
-- Setting the limit (no signed-in person may call it until 4.3c)
-- ---------------------------------------------------------------------------------------------

create function private.set_branch_limit(
  p_organisation_id uuid, p_membership_id uuid, p_limited boolean, p_site_ids uuid[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.memberships;
  v_sites uuid[] := array(select distinct s from unnest(coalesce(p_site_ids, '{}')) s where s is not null);
begin
  if auth.uid() is not null
    and (private.from_lira_card()
      or not private.has_role(p_organisation_id, array['owner', 'super_admin'])) then
    raise exception 'Only an owner or super admin can limit a manager to branches.' using errcode = '42501';
  end if;
  select * into v_member from public.memberships m
  where m.organisation_id = p_organisation_id and m.id = p_membership_id for update;
  if v_member.id is null then
    raise exception 'That person wasn''t found.' using errcode = 'P0002';
  end if;
  if v_member.role::text <> 'ops_manager' then
    raise exception 'Only an operations manager can be limited to branches.' using errcode = 'MLBR5';
  end if;
  if p_limited and exists (select 1 from unnest(v_sites) s where not exists (
      select 1 from public.sites t where t.organisation_id = p_organisation_id and t.id = s)) then
    raise exception 'One of those places isn''t your company''s.' using errcode = 'MLBR6';
  end if;
  if not p_limited then
    v_sites := '{}';
  end if;
  -- packs is named so the triggers on it run (a role given up or taken back).
  update public.memberships set branch_limited = p_limited, packs = packs where id = v_member.id;
  delete from public.manager_branches b
  where b.organisation_id = p_organisation_id and b.membership_id = v_member.id
    and not (b.site_id = any (v_sites));
  insert into public.manager_branches (organisation_id, membership_id, site_id)
  select p_organisation_id, v_member.id, s from unnest(v_sites) s
  on conflict (membership_id, site_id) do nothing;
end;
$$;
revoke all on function private.set_branch_limit(uuid, uuid, boolean, uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- What a limited manager reads
-- ---------------------------------------------------------------------------------------------

-- The caller's limited membership: none unless the session is trusted.

create function private.my_branch_companies()
returns table (organisation_id uuid, organisation_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select o.id, o.name
  from public.memberships m
  join public.organisations o on o.id = m.organisation_id
  where m.user_id = (select private.session_uid()) and m.branch_limited
$$;

create function public.my_branch_companies()
returns table (organisation_id uuid, organisation_name text)
language sql
stable
security invoker
set search_path = ''
as $$ select * from private.my_branch_companies() $$;

-- The people mapped to the caller's branches now or from a later date, not ended: the one answer
-- for every screen 4.3c opens. A limited manager with no branch has nobody.
create function private.my_branch_worker_ids(p_organisation_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select distinct a.worker_id
  from public.memberships m
  join public.manager_branches b on b.organisation_id = m.organisation_id and b.membership_id = m.id
  join public.worker_assignments a on a.organisation_id = b.organisation_id and a.site_id = b.site_id
  join public.workers w on w.organisation_id = a.organisation_id and w.id = a.worker_id
  where m.organisation_id = p_organisation_id
    and m.user_id = (select private.session_uid())
    and m.branch_limited
    and w.status <> 'ended'
    and a.effective_from <= private.org_today(p_organisation_id)
    and (a.effective_to is null or a.effective_to > private.org_today(p_organisation_id))
    and not ('people' = any (private.company_areas_off(p_organisation_id)))
$$;

-- Staff records: the work details an operations manager reads on People, never pay, bank, ID
-- numbers, address or birth date. Places are only the caller's own branches.
create function private.branch_staff(p_organisation_id uuid, p_worker_id uuid default null)
returns table (
  id uuid, staff_id text, first_name text, last_name text, job_title text, category public.worker_category,
  employment_type public.employment_type, status public.worker_status, start_date date,
  department_name text, phone text, email text, places text[]
)
language sql
stable
security definer
set search_path = ''
as $$
  select w.id, w.staff_id, w.first_name, w.last_name, w.job_title, w.category, w.employment_type,
    w.status, w.start_date, d.name, w.phone, w.email,
    array(
      select distinct s.name
      from public.worker_assignments a
      join public.manager_branches b on b.organisation_id = a.organisation_id and b.site_id = a.site_id
      join public.memberships m on m.organisation_id = b.organisation_id and m.id = b.membership_id
      join public.sites s on s.organisation_id = a.organisation_id and s.id = a.site_id
      where a.organisation_id = w.organisation_id and a.worker_id = w.id
        and m.user_id = (select private.session_uid()) and m.branch_limited
        and a.effective_from <= private.org_today(p_organisation_id)
        and (a.effective_to is null or a.effective_to > private.org_today(p_organisation_id))
      order by s.name)
  from public.workers w
  left join public.departments d on d.organisation_id = w.organisation_id and d.id = w.department_id
  where w.organisation_id = p_organisation_id
    and w.id in (select private.my_branch_worker_ids(p_organisation_id))
    and (p_worker_id is null or w.id = p_worker_id)
  order by w.last_name, w.first_name, w.id
$$;

create function public.branch_staff(p_organisation_id uuid, p_worker_id uuid default null)
returns table (
  id uuid, staff_id text, first_name text, last_name text, job_title text, category public.worker_category,
  employment_type public.employment_type, status public.worker_status, start_date date,
  department_name text, phone text, email text, places text[]
)
language sql
stable
security invoker
set search_path = ''
as $$ select * from private.branch_staff(p_organisation_id, p_worker_id) $$;

revoke all on function private.my_branch_companies(), public.my_branch_companies(),
  private.my_branch_worker_ids(uuid), private.branch_staff(uuid, uuid), public.branch_staff(uuid, uuid)
  from public, anon;
revoke all on function private.my_branch_worker_ids(uuid) from authenticated;
grant execute on function private.my_branch_companies(), public.my_branch_companies(),
  private.branch_staff(uuid, uuid), public.branch_staff(uuid, uuid) to authenticated;

-- Email is the one thing that reaches a manager without a request from them: the server asks here
-- before every message that isn't about the person's own sign-in.

create function private.email_closed_to(p_email text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    join auth.users u on u.id = m.user_id
    where m.branch_limited and lower(u.email) = lower(btrim(p_email))
  )
$$;

create function public.email_closed_to(p_email text)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$ select private.email_closed_to(p_email) $$;
revoke all on function public.email_closed_to(text), private.email_closed_to(text)
  from public, anon, authenticated;
grant execute on function public.email_closed_to(text), private.email_closed_to(text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- The wall: the Data API is closed to a limited login, except this list
-- ---------------------------------------------------------------------------------------------
-- Runs before every Data API request. Closed by default: a new table or function is refused without
-- anyone doing anything. Nobody else is touched. (Storage and Auth don't pass here; Storage is
-- closed by the policies above, which all rest on a role or on a row the person can read.)

create function private.request_gate()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_method text := coalesce(current_setting('request.method', true), '');
  v_path text := coalesce(current_setting('request.path', true), '');
begin
  if not exists (select 1 from public.memberships m
    where m.user_id = auth.uid() and m.branch_limited) then
    return;
  end if;
  -- Their own sign-in and name, the second step, and the staff records of their branches.
  if (v_method in ('GET', 'HEAD') and v_path in ('/memberships', '/profiles'))
    or (v_method = 'PATCH' and v_path = '/profiles')
    or (v_method in ('GET', 'HEAD', 'POST') and v_path in (
      '/rpc/my_branch_companies', '/rpc/branch_staff', '/rpc/end_other_sessions', '/rpc/my_login_blocked',
      '/rpc/my_two_step', '/rpc/two_step_apply_my_reset', '/rpc/two_step_try_code',
      '/rpc/two_step_code_right', '/rpc/two_step_code_wrong', '/rpc/two_step_confirm_email',
      '/rpc/two_step_start_clean', '/rpc/two_step_turn_on', '/rpc/two_step_turn_off')) then
    return;
  end if;
  raise exception 'Your role is limited to your branches. This isn''t open to you.' using errcode = 'MLBR1';
end;
$$;

create function public.request_gate()
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    perform private.request_gate();
  end if;
end;
$$;

revoke all on function private.request_gate(), public.request_gate() from public;
grant execute on function private.request_gate() to authenticated, service_role;
grant execute on function public.request_gate() to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'public.request_gate';
notify pgrst, 'reload config';
