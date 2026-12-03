-- Slice CR.1 (docs/ROLES.md): role packs, the foundation for super admin (CR.2) and custom roles
-- (CR.3 to CR.5). No change in behaviour: every member's packs are their role.
--
-- A member's `role` stays their kind: owner, a built-in role, super_admin or custom (the two new
-- values come from 20261204180000_membership_kinds_enum.sql, its own transaction). What they may
-- do is now read from `packs`, the built-in roles they hold:
--   - a built-in kind holds itself ({hr}, {finance}, ...); the owner holds {owner};
--   - super_admin holds {super_admin, admin, hr, finance, ops_manager, line_manager};
--   - custom holds the packs of its row in public.custom_roles.
-- The memberships_packs trigger sets them on every insert and update, so nothing else writes
-- them. In CR.1 nothing can make a super_admin or custom member (private.team_roles() is
-- unchanged and custom_roles has no write path), so every member's packs equal {role}.
--
-- private.has_role and private.role_org_ids now match on packs. Every live function that read a
-- manager's `role` directly reads packs (the list below). The owner machinery (owner changes,
-- owner counts, the solo bank path's "am I the owner") stays on the strict kind, role = 'owner'.
-- Super admin fails closed: it is admitted only where 'super_admin' is added to a list on
-- purpose (CR.2), or through a pack it holds.
--
-- tests/rls/packs-equivalence.test.ts proves has_role and role_org_ids answer as before for every
-- membership; tests/rls/role-reads.test.ts fails if a live function reads a manager's kind
-- outside its allow-list.

-- ---------------------------------------------------------------------------------------------
-- 1. memberships.packs, backfilled in this transaction
-- ---------------------------------------------------------------------------------------------

-- The default only keeps generated insert types optional: memberships_packs always sets packs.
alter table public.memberships
  add column packs public.membership_role[] not null default '{}';

-- A schema backfill, not a change by anyone, so only the row audit trigger is paused for it (as
-- 20261203130000_solo_bank_change.sql did). The approver triggers are ENABLE ALWAYS and stay
-- that way: the backfill changes no kind, so memberships_set_approver_since keeps every
-- approver_since, and the departure and solo-revert triggers don't fire on packs yet.
alter table public.memberships disable trigger memberships_audit;
update public.memberships m set packs = array[m.role];
alter table public.memberships enable trigger memberships_audit;

comment on column public.memberships.packs is
  'The built-in roles this member holds (CR.1). Set by the memberships_packs trigger from the '
  'kind (role) and, for a custom member, the custom role. Never written directly.';

-- ---------------------------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------------------------

-- Every pack that uses the manager app. Replaces the written-out lists of manager roles.
create function private.manager_packs()
returns public.membership_role[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'owner', 'super_admin', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager'
  ]::public.membership_role[]
$$;

-- The packs a super admin holds (CR.2 grants the kind).
create function private.super_admin_packs()
returns public.membership_role[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'super_admin', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager'
  ]::public.membership_role[]
$$;

-- Who counts as a second approver for the company bank account, and closes the solo path
-- (CLAUDE.md rule 10): an owner, a super admin, or anyone with the finance pack (even with the
-- payroll area hidden). memberships_set_approver_since writes the same list out, as it is not a
-- definer.
create function private.company_bank_approver_packs()
returns public.membership_role[]
language sql
immutable
set search_path = ''
as $$
  select array['owner', 'super_admin', 'finance']::public.membership_role[]
$$;

-- The app areas a custom role may show (CR.4). Mirrors APP_AREAS in src/lib/access.ts
-- (tests/unit/access.test.ts compares them).
create function private.app_areas()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'roster', 'attendance', 'timesheets', 'people', 'team', 'leave', 'payroll', 'clients',
    'projects', 'unbilled', 'invoices', 'collections', 'revenue', 'settings'
  ]
$$;

revoke all on function private.manager_packs() from public, anon;
revoke all on function private.super_admin_packs() from public, anon;
revoke all on function private.company_bank_approver_packs() from public, anon;
revoke all on function private.app_areas() from public, anon;
grant execute on function private.manager_packs() to authenticated, service_role;
grant execute on function private.super_admin_packs() to authenticated, service_role;
grant execute on function private.company_bank_approver_packs() to authenticated, service_role;
grant execute on function private.app_areas() to authenticated, service_role;

-- Was 20261118120000_owners.sql: the kind. Now any pack. Still sql, stable and definer, with no
-- joins, so policies keep calling it once per statement.
create or replace function private.has_role(org uuid, roles text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    where m.organisation_id = org
      and m.user_id = (select private.session_uid())
      and m.packs::text[] && roles
  )
$$;

-- Was 20261120110000_rls_once_per_statement.sql: the kind. Now any pack.
create or replace function private.role_org_ids(roles text[])
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select distinct m.organisation_id
  from public.memberships m
  where m.user_id = (select private.session_uid())
    and m.packs::text[] && roles
$$;

-- The strict owner: the kind, never a pack. For the owner machinery, the solo bank path, the
-- company Lira switch and (Phase 9) the subscription plan.
create function private.is_owner(org uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    where m.organisation_id = org
      and m.user_id = (select private.session_uid())
      and m.role = 'owner'
  )
$$;

-- An owner or a super admin: where a super admin does what an owner does (CR.2 decides each
-- place).
create function private.acts_as_owner(org uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    where m.organisation_id = org
      and m.user_id = (select private.session_uid())
      and m.packs && array['owner', 'super_admin']::public.membership_role[]
  )
$$;

revoke all on function private.is_owner(uuid) from public, anon;
revoke all on function private.acts_as_owner(uuid) from public, anon;
grant execute on function private.is_owner(uuid) to authenticated, service_role;
grant execute on function private.acts_as_owner(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. public.custom_roles (empty until CR.3)
-- ---------------------------------------------------------------------------------------------

create table public.custom_roles (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  name text not null
    constraint custom_roles_name check (
      name = btrim(name) and char_length(name) between 1 and 60
    ),
  -- At least one pack, each a built-in manager role a company may give (the CR.1 list of
  -- private.team_roles(), written out so super_admin never becomes a pack of a custom role
  -- when CR.2 adds it to team_roles()).
  packs public.membership_role[] not null
    constraint custom_roles_packs check (
      cardinality(packs) >= 1
      and packs <@ array['admin', 'hr', 'finance', 'ops_manager', 'line_manager']::public.membership_role[]
    ),
  areas text[] not null default '{}'
    constraint custom_roles_areas check (areas <@ private.app_areas()),
  lira_enabled boolean not null default true,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  constraint custom_roles_org_id unique (organisation_id, id)
);

comment on table public.custom_roles is
  'A company''s own roles (CR.3): a name plus packs, areas and the Lira switch. At most 20 per '
  'company. Empty until CR.3, which adds the write path; members point at one with '
  'memberships.custom_role_id.';

-- Unique per company ignoring case, among roles still in use.
create unique index custom_roles_name_key
  on public.custom_roles (organisation_id, lower(name))
  where archived_at is null;

create trigger custom_roles_set_updated_at
  before update on public.custom_roles
  for each row execute function private.set_updated_at();

create trigger custom_roles_audit
  after insert or update or delete on public.custom_roles
  for each row execute function private.audit_row_change();

alter table public.custom_roles enable row level security;
-- No write grants at all until CR.3 (not even the secret key): nothing can make a custom role yet.
revoke all on table public.custom_roles from public, anon, authenticated, service_role;
grant select on table public.custom_roles to authenticated, service_role;

create policy custom_roles_select on public.custom_roles
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(
    array['owner', 'super_admin', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager']
  )));

-- ---------------------------------------------------------------------------------------------
-- 4. memberships.custom_role_id and the packs trigger
-- ---------------------------------------------------------------------------------------------

alter table public.memberships
  add column custom_role_id uuid,
  add constraint memberships_custom_role_fk
    foreign key (organisation_id, custom_role_id)
    references public.custom_roles (organisation_id, id),
  add constraint memberships_custom_role_kind
    check ((role = 'custom') = (custom_role_id is not null));

create index memberships_custom_role_idx
  on public.memberships (organisation_id, custom_role_id)
  where custom_role_id is not null;

-- Sets packs from the kind on every insert and update. Named to sort before
-- memberships_set_approver_since (triggers fire in name order), which reads the packs; that one
-- keeps its name because tests switch it by name.
create function private.memberships_packs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_packs public.membership_role[];
  v_archived timestamptz;
begin
  if new.role = 'custom' and new.custom_role_id is null then
    -- No role named: no packs, and the memberships_custom_role_kind check refuses the row.
    new.packs := '{}';
  elsif new.role = 'custom' then
    select r.packs, r.archived_at into v_packs, v_archived
    from public.custom_roles r
    where r.organisation_id = new.organisation_id and r.id = new.custom_role_id;
    if v_packs is null then
      raise exception 'That role wasn''t found.' using errcode = 'P0002';
    end if;
    if v_archived is not null and (
      tg_op = 'INSERT' or new.custom_role_id is distinct from old.custom_role_id
      or new.role is distinct from old.role
    ) then
      raise exception 'That role is archived. Choose another.' using errcode = 'MLCR9';
    end if;
    new.packs := v_packs;
  elsif new.role = 'super_admin' then
    new.packs := private.super_admin_packs();
  else
    new.packs := array[new.role];
  end if;
  return new;
end;
$$;

revoke all on function private.memberships_packs() from public, anon, authenticated;

create trigger memberships_packs
  before insert or update on public.memberships
  for each row execute function private.memberships_packs();
-- Like the approver triggers it feeds: it runs for the secret key and with replication off too.
alter table public.memberships enable always trigger memberships_packs;

-- A custom role's packs change: every member holding it follows, so the approver triggers see the
-- change (packs is in their column lists).
create function private.custom_roles_propagate_packs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.packs is distinct from old.packs then
    update public.memberships m
    set packs = new.packs
    where m.organisation_id = new.organisation_id
      and m.custom_role_id = new.id;
  end if;
  return null;
end;
$$;

revoke all on function private.custom_roles_propagate_packs() from public, anon, authenticated;

create trigger custom_roles_propagate_packs
  after update of packs on public.custom_roles
  for each row execute function private.custom_roles_propagate_packs();

-- The approver triggers also follow a change of packs: a custom role's edit (packs written by
-- custom_roles_propagate_packs) or a member moved to another custom role (custom_role_id; packs
-- then change in the BEFORE trigger, which an UPDATE OF list doesn't see). Recreated ENABLE
-- ALWAYS, as 20261203130000_solo_bank_change.sql made them.
drop trigger memberships_record_approver_departure on public.memberships;
create trigger memberships_record_approver_departure
  after delete or update of role, packs, custom_role_id, user_id, organisation_id
  on public.memberships
  for each row execute function private.memberships_record_approver_departure();
alter table public.memberships enable always trigger memberships_record_approver_departure;

drop trigger memberships_solo_bank_revert on public.memberships;
create trigger memberships_solo_bank_revert
  after insert or update of role, packs, custom_role_id on public.memberships
  for each row execute function private.memberships_solo_bank_revert();
alter table public.memberships enable always trigger memberships_solo_bank_revert;

-- Restated, though nothing above changes it: the approver clock always runs.
alter table public.memberships enable always trigger memberships_set_approver_since;

-- Departures: any kind that held an approver pack, and what it held.
alter table private.company_bank_approver_departures
  drop constraint company_bank_approver_departures_old_role,
  add constraint company_bank_approver_departures_old_role
    check (old_role in ('owner', 'super_admin', 'finance', 'custom')),
  add column old_packs text[];

-- ---------------------------------------------------------------------------------------------
-- 5. Functions that read a manager's kind now read packs (each from its latest definition,
--    unchanged otherwise)
-- ---------------------------------------------------------------------------------------------

-- From 20261117100000 (via its latest definition): any manager pack, not a manager kind.
CREATE OR REPLACE FUNCTION private.manages_member(uid uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.memberships target
    join public.memberships me on me.organisation_id = target.organisation_id
    where target.user_id = uid
      and me.user_id = (select private.session_uid())
      and me.packs && private.manager_packs()
  )
$function$;

-- As manages_member.
CREATE OR REPLACE FUNCTION private.managed_user_ids()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select distinct target.user_id
  from public.memberships me
  join public.memberships target on target.organisation_id = me.organisation_id
  where me.user_id = (select private.session_uid())
    and me.packs && private.manager_packs()
$function$;

-- 20261201300000_line_manager_any_role.sql: any manager pack.
CREATE OR REPLACE FUNCTION private.my_line_manager_keys()
 RETURNS TABLE(organisation_id uuid, membership_id uuid, worker_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select m.organisation_id, m.id, m.worker_id
  from public.memberships m
  where m.user_id = (select private.session_uid())
    and m.packs && private.manager_packs()
$function$;

-- 20261201300000_line_manager_any_role.sql: any manager pack.
CREATE OR REPLACE FUNCTION private.is_line_manager_for(org uuid, lm_worker uuid, lm_membership uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select (lm_worker is not null or lm_membership is not null) and exists (
    select 1
    from public.memberships m
    where m.organisation_id = org
      and m.user_id = (select private.session_uid())
      and m.packs && private.manager_packs()
      and (m.id = lm_membership or (m.worker_id is not null and m.worker_id = lm_worker))
  )
$function$;

-- 20261201300000_line_manager_any_role.sql: a manager's own sites need the line_manager pack.
CREATE OR REPLACE FUNCTION private.line_manager_site_ids()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select distinct wa.site_id
  from private.my_line_manager_keys() k
  join public.worker_assignments wa on wa.organisation_id = k.organisation_id
  where wa.site_id is not null
    and (wa.effective_to is null or wa.effective_to >= private.org_today(k.organisation_id))
    and (
      (
        wa.worker_id = k.worker_id
        and exists (
          select 1 from public.memberships lm
          where lm.id = k.membership_id and 'line_manager' = any (lm.packs)
        )
      )
      or wa.worker_id in (select private.my_reportee_ids())
    )
$function$;

-- Any manager pack. The worker-supervisor branch (m.role = worker) is unchanged.
CREATE OR REPLACE FUNCTION private.leave_has_line_manager(p_organisation_id uuid, p_worker_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.workers w
    join public.memberships m
      on m.organisation_id = w.organisation_id
     and m.packs && private.manager_packs()
     and (
       m.id = w.line_manager_membership_id
       or (m.worker_id is not null and m.worker_id = w.line_manager_worker_id)
     )
    where w.organisation_id = p_organisation_id and w.id = p_worker_id
  )
  or exists (
    select 1
    from public.workers w
    join public.memberships m
      on m.organisation_id = w.organisation_id and m.role = 'worker'
     and m.worker_id = w.line_manager_worker_id
    join public.workers sup
      on sup.organisation_id = w.organisation_id and sup.id = w.line_manager_worker_id
    where w.organisation_id = p_organisation_id and w.id = p_worker_id
      and w.line_manager_worker_id <> w.id
      and sup.status = 'active'
      and (sup.end_date is null or sup.end_date >= private.org_today(p_organisation_id))
  )
$function$;

-- The caller's highest-ranked pack (a built-in member's pack is their role, as before).
CREATE OR REPLACE FUNCTION private.staff_query_manager_role(p_organisation_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select r.pack
  from public.memberships m
  cross join lateral unnest(m.packs::text[]) as r(pack)
  where m.organisation_id = p_organisation_id
    and m.user_id = (select private.session_uid())
    and (
      r.pack in ('owner', 'admin', 'hr', 'line_manager')
      or (
        r.pack in ('finance', 'ops_manager')
        and private.is_line_manager_in(p_organisation_id)
      )
    )
  order by array_position(
    array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager'], r.pack
  )
  limit 1
$function$;

-- 20261120230000_crew_punches.sql (latest definition): a manager login supervises a crew with the
-- line_manager pack; its actor kind stays 'line_manager'.
CREATE OR REPLACE FUNCTION private.record_crew_punch(p_expected_organisation_id uuid, p_expected_actor_id uuid, p_client_batch_id uuid, p_kind text, p_site_id uuid, p_device_time timestamp with time zone, p_sent_device_time timestamp with time zone, p_elapsed_ms bigint, p_worker_ids uuid[], p_client_event_ids uuid[], p_latitude double precision, p_longitude double precision, p_accuracy_m double precision, p_has_photo boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.session_uid();
  v_org uuid;
  v_role text;
  v_sup_worker uuid;
  v_sup_status public.worker_status;
  v_n integer;
  v_i integer;
  v_worker uuid;
  v_event uuid;
  v_hash text;
  v_existing public.crew_punch_batches;
  v_received timestamptz := now();
  v_recorded timestamptz;
  v_time_source text;
  v_drift integer;
  v_has_point boolean;
  v_point extensions.geography;
  v_accuracy integer;
  v_result text := 'unknown';
  v_distance integer;
  v_photo boolean;
  v_grace integer;
  v_batch public.crew_punch_batches;
  v_prev public.punches;
  v_asg_id uuid;
  v_asg_shift uuid;
  v_asg_start timestamptz;
  v_asg_end timestamptz;
  v_flags text[];
  v_row public.punches;
  v_out jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'Sign in again to clock in your crew.' using errcode = '42501';
  end if;

  -- The caller: a worker login (actor = their worker record) or a line_manager login (actor =
  -- their membership), in the company the phone's queue belongs to.
  select m.organisation_id,
    case when m.role = 'worker' then 'worker' else 'line_manager' end,
    m.worker_id
  into v_org, v_role, v_sup_worker
  from public.memberships m
  where m.user_id = v_uid
    and m.organisation_id = p_expected_organisation_id
    and (m.role = 'worker' or 'line_manager' = any (m.packs))
    and p_expected_actor_id = case when m.role = 'worker' then m.worker_id else m.id end;
  if v_org is null then
    if exists (
      select 1 from public.memberships m
      where m.user_id = v_uid and (m.role = 'worker' or 'line_manager' = any (m.packs))
    ) then
      raise exception 'This crew punch was saved by someone else on this phone.' using errcode = 'MLPU9';
    end if;
    raise exception 'Only a crew supervisor can clock in a crew.' using errcode = 'MLCR1';
  end if;

  v_n := coalesce(cardinality(p_worker_ids), 0);
  if p_client_batch_id is null or p_kind is null or p_kind not in ('in', 'out')
    or p_device_time is null or p_site_id is null
    or p_device_time not between '2020-01-01 00:00:00+00' and '2100-01-01 00:00:00+00'
    or (p_sent_device_time is not null
      and p_sent_device_time not between '2020-01-01 00:00:00+00' and '2100-01-01 00:00:00+00')
    or (p_elapsed_ms is not null and abs(p_elapsed_ms) > 1000000000000)
    or v_n < 1 or v_n > 50
    or coalesce(cardinality(p_client_event_ids), 0) <> v_n
    or array_position(p_worker_ids, null) is not null
    or array_position(p_client_event_ids, null) is not null
    or (select count(distinct w) from unnest(p_worker_ids) as w) <> v_n then
    raise exception 'This crew punch is incomplete.' using errcode = 'MLPU5';
  end if;

  perform set_config('metalira.audit_channel', 'worker_app', true);
  -- One batch at a time per supervisor, then one punch at a time per worker (in id order, so two
  -- batches never wait on each other): sequencing, limits and idempotency see each other.
  perform pg_advisory_xact_lock(hashtextextended('crew:' || v_uid::text, 0));
  for v_worker in select w from unnest(p_worker_ids) as w order by w loop
    perform pg_advisory_xact_lock(hashtextextended('punches:' || v_worker::text, 0));
  end loop;

  v_hash := md5(concat_ws('|',
    p_kind,
    p_site_id::text,
    (extract(epoch from p_device_time) * 1000)::bigint,
    coalesce(round(p_latitude::numeric, 6)::text, '-'),
    coalesce(round(p_longitude::numeric, 6)::text, '-'),
    coalesce(round(p_accuracy_m::numeric)::text, '-'),
    coalesce(p_has_photo, false)::text,
    (
      select string_agg(e.w::text || ':' || e.c::text, ',' order by e.w)
      from unnest(p_worker_ids, p_client_event_ids) as e (w, c)
    )
  ));

  -- Idempotency: the same batch sent again gets what it made.
  select b.* into v_existing
  from public.crew_punch_batches b
  where b.organisation_id = v_org and b.recorded_by_user = v_uid
    and b.client_batch_id = p_client_batch_id;
  if found then
    if v_existing.payload_hash <> v_hash then
      raise exception 'A different crew punch was already sent under this id.' using errcode = 'MLPU2';
    end if;
    return jsonb_build_object(
      'batch_id', v_existing.id,
      'duplicate', true,
      'kind', v_existing.kind,
      'recorded_at', v_existing.recorded_at,
      'geofence_result', v_existing.geofence_result,
      'count', v_existing.worker_count,
      'photo_wanted', v_existing.photo_expected and v_existing.photo_path is null
        and v_existing.photo_deleted_at is null,
      'punches', coalesce((
        select jsonb_agg(jsonb_build_object('worker_id', p.worker_id, 'id', p.id, 'flags', to_jsonb(p.flags))
          order by p.worker_id)
        from public.punches p
        where p.organisation_id = v_org and p.crew_batch_id = v_existing.id
      ), '[]'::jsonb)
    );
  end if;

  if v_sup_worker is not null then
    select w.status into v_sup_status
    from public.workers w where w.organisation_id = v_org and w.id = v_sup_worker;
    if v_sup_status = 'ended' then
      raise exception 'You have left this company, so you can''t clock in a crew.' using errcode = 'MLPU3';
    end if;
  end if;
  if not private.org_shifts_enabled(v_org) then
    raise exception 'Clock-in is switched off for your company.' using errcode = 'MLPU4';
  end if;

  -- Values.
  v_has_point := p_latitude is not null and p_longitude is not null;
  if (p_latitude is null) <> (p_longitude is null)
    or (v_has_point and (
      p_latitude not between -90 and 90 or p_longitude not between -180 and 180
      or p_latitude = 'NaN'::double precision or p_longitude = 'NaN'::double precision
    ))
    or (p_accuracy_m is not null and (p_accuracy_m < 0 or p_accuracy_m = 'NaN'::double precision)) then
    raise exception 'This crew punch has values that aren''t valid.' using errcode = 'MLPU5';
  end if;
  -- The supervisor's own location, only with their own consent (rule 9).
  if v_has_point and (
    v_sup_worker is null or not private.worker_has_consent(v_org, v_sup_worker, 'location')
  ) then
    raise exception 'Agree to share your location first, or clock in the crew without it.'
      using errcode = 'MLPU6';
  end if;

  if not exists (
    select 1 from public.sites s where s.organisation_id = v_org and s.id = p_site_id
  ) then
    raise exception 'That site isn''t one of your company''s.' using errcode = 'MLPU7';
  end if;

  -- A supervisor never clocks themselves in through their own crew punch.
  if v_sup_worker is not null and v_sup_worker = any (p_worker_ids) then
    raise exception 'You can only clock in people in your crew.' using errcode = 'MLCR1';
  end if;
  -- Everyone in the batch is in the caller's crew, in this company.
  if (
    select count(*) from public.workers w
    where w.organisation_id = v_org
      and w.id = any (p_worker_ids)
      and w.id in (select private.my_crew_ids())
  ) <> v_n then
    raise exception 'You can only clock in people in your crew.' using errcode = 'MLCR1';
  end if;
  if exists (
    select 1 from public.workers w
    where w.organisation_id = v_org and w.id = any (p_worker_ids) and w.status = 'ended'
  ) then
    raise exception 'Someone in this crew has left the company.' using errcode = 'MLPU3';
  end if;

  -- At most 30 crew batches an hour per supervisor, and 20 punches an hour per worker.
  if (
    select count(*) from public.crew_punch_batches b
    where b.recorded_by_user = v_uid and b.received_at > v_received - interval '1 hour'
  ) >= 30 or exists (
    select 1 from public.punches p
    where p.worker_id = any (p_worker_ids) and p.received_at > v_received - interval '1 hour'
      and p.kind in ('in', 'out')
    group by p.worker_id
    having count(*) >= 20
  ) then
    raise exception 'Too many punches in the last hour. Try again later.' using errcode = 'MLPU8';
  end if;

  -- A client_event_id already used by the same worker is a different punch.
  if exists (
    select 1 from public.punches p
    join unnest(p_worker_ids, p_client_event_ids) as e (w, c)
      on p.worker_id = e.w and p.client_event_id = e.c
    where p.organisation_id = v_org
  ) then
    raise exception 'A different punch was already sent under this id.' using errcode = 'MLPU2';
  end if;

  -- Time.
  select t.recorded_at, t.time_source into v_recorded, v_time_source
  from private.punch_corrected_time(p_device_time, p_sent_device_time, p_elapsed_ms, v_received) t;
  v_drift := round(extract(epoch from (p_device_time - v_recorded)))::integer;

  -- A supervisor with a worker record is on shift at the site.
  if v_sup_worker is not null and not exists (
    select 1 from public.shift_assignments a
    where a.organisation_id = v_org and a.worker_id = v_sup_worker
      and a.site_id = p_site_id and a.status = 'assigned'
      and v_recorded >= a.starts_at - interval '2 hours'
      and v_recorded <= a.ends_at + interval '4 hours'
  ) then
    raise exception 'You aren''t on shift at this site now.' using errcode = 'MLCR2';
  end if;

  -- Where the supervisor's phone is.
  if v_has_point then
    v_point := extensions.st_setsrid(
      extensions.st_makepoint(p_longitude, p_latitude), 4326
    )::extensions.geography;
    v_accuracy := least(round(coalesce(p_accuracy_m, 0)), 100000)::integer;
    v_result := coalesce(private.site_geofence_check(v_org, p_site_id, v_point, v_accuracy), 'unknown');
    select round(extensions.st_distance(coalesce(s.centre, s.geofence), v_point))::integer
    into v_distance
    from public.sites s
    where s.organisation_id = v_org and s.id = p_site_id
      and coalesce(s.centre, s.geofence) is not null;
  end if;

  -- The group photo: clock-ins only, and only when everyone in it agreed to photos.
  v_photo := p_kind = 'in' and coalesce(p_has_photo, false) and not exists (
    select 1 from unnest(p_worker_ids) as w
    where not private.worker_has_consent(v_org, w, 'selfie')
  );

  select o.late_grace_minutes into v_grace from public.organisations o where o.id = v_org;

  insert into public.crew_punch_batches (
    organisation_id, kind, site_id, recorded_by_user, supervisor_worker_id, client_batch_id,
    device_time, received_at, recorded_at, time_source, worker_count, accuracy_m, distance_m,
    geofence_result, photo_expected, payload_hash
  ) values (
    v_org, p_kind, p_site_id, v_uid, v_sup_worker, p_client_batch_id,
    p_device_time, v_received, v_recorded, v_time_source, v_n,
    case when v_has_point then v_accuracy end, v_distance, v_result, v_photo, v_hash
  )
  returning * into v_batch;

  for v_i in 1 .. v_n loop
    v_worker := p_worker_ids[v_i];
    v_event := p_client_event_ids[v_i];
    v_asg_id := null;
    v_asg_shift := null;
    v_asg_start := null;
    v_asg_end := null;

    select p.* into v_prev
    from public.punches p
    where p.worker_id = v_worker and p.organisation_id = v_org and p.recorded_at <= v_recorded
      and p.kind in ('in', 'out')
    order by p.recorded_at desc, p.created_at desc
    limit 1;

    -- A clock-out belongs to its open clock-in's shift at this site.
    if p_kind = 'out' and v_prev.kind = 'in' and v_prev.shift_assignment_id is not null
      and v_prev.recorded_at > v_recorded - interval '20 hours' then
      select a.id, a.shift_id, a.starts_at, a.ends_at
      into v_asg_id, v_asg_shift, v_asg_start, v_asg_end
      from public.shift_assignments a
      where a.organisation_id = v_org and a.id = v_prev.shift_assignment_id
        and a.site_id = p_site_id;
    end if;
    if v_asg_id is null then
      select a.id, a.shift_id, a.starts_at, a.ends_at
      into v_asg_id, v_asg_shift, v_asg_start, v_asg_end
      from public.shift_assignments a
      where a.organisation_id = v_org
        and a.worker_id = v_worker
        and a.site_id = p_site_id
        and a.status = 'assigned'
        and v_recorded >= a.starts_at - interval '2 hours'
        and v_recorded <= a.ends_at + interval '4 hours'
      order by exists (
          select 1 from public.roster_publications rp
          where rp.organisation_id = a.organisation_id
            and rp.site_id = a.site_id
            and rp.week_start = a.shift_date - (extract(isodow from a.shift_date)::integer - 1)
            and rp.snapshot @> jsonb_build_array(jsonb_build_object('a', a.id::text))
        ) desc,
        abs(extract(epoch from (v_recorded - a.starts_at))), a.starts_at
      limit 1;
    end if;
    if v_asg_id is null then
      raise exception 'Someone in this crew isn''t on a shift at this site now.' using errcode = 'MLCR3';
    end if;

    v_flags := private.punch_flags(
      p_kind, v_result, v_has_point, v_photo, v_asg_start, v_asg_end, v_grace,
      v_recorded, v_received, v_drift, v_time_source, v_prev.kind, v_prev.recorded_at
    );

    insert into public.punches (
      organisation_id, worker_id, kind, source, recorded_by_user, client_event_id,
      shift_assignment_id, shift_id, site_id, device_time, received_at, recorded_at, time_source,
      clock_drift_seconds, accuracy_m, distance_m, geofence_result, selfie_expected, flags,
      payload_hash, crew_batch_id
    ) values (
      v_org, v_worker, p_kind, 'supervisor', v_uid, v_event,
      v_asg_id, v_asg_shift, p_site_id, p_device_time, v_received, v_recorded, v_time_source,
      v_drift, case when v_has_point then v_accuracy end, v_distance, v_result, false, v_flags,
      md5(v_hash || '|' || v_worker::text), v_batch.id
    )
    returning * into v_row;

    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'worker_id', v_row.worker_id, 'id', v_row.id, 'flags', to_jsonb(v_row.flags)
    ));
  end loop;

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    v_org, auth.uid(),
    case p_kind when 'in' then 'crew.clocked_in' else 'crew.clocked_out' end,
    'crew_punch_batches', v_batch.id, null,
    jsonb_build_object(
      'site_id', p_site_id, 'count', v_n, 'photo_expected', v_photo,
      'geofence_result', v_result, 'worker_ids', to_jsonb(p_worker_ids)
    )
  );

  return jsonb_build_object(
    'batch_id', v_batch.id,
    'duplicate', false,
    'kind', v_batch.kind,
    'recorded_at', v_batch.recorded_at,
    'geofence_result', v_batch.geofence_result,
    'count', v_n,
    'photo_wanted', v_photo,
    'punches', v_out
  );
end;
$function$;

-- As record_crew_punch.
CREATE OR REPLACE FUNCTION private.my_crew_context(p_organisation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.session_uid();
  v_role text;
  v_actor uuid;
  v_sup_worker uuid;
  v_status public.worker_status;
  v_crew uuid[];
  v_result jsonb;
begin
  select case when m.role = 'worker' then 'worker' else 'line_manager' end,
    case when m.role = 'worker' then m.worker_id else m.id end, m.worker_id
  into v_role, v_actor, v_sup_worker
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = v_uid
    and (m.role = 'worker' or 'line_manager' = any (m.packs));
  if v_uid is null or v_actor is null then
    raise exception 'Only a crew supervisor can open crew clock-in.' using errcode = 'MLCR1';
  end if;
  if v_sup_worker is not null then
    select w.status into v_status from public.workers w
    where w.organisation_id = p_organisation_id and w.id = v_sup_worker;
  end if;
  -- An ended supervisor sees no crew, and nobody does with Shifts off (security review M1).
  if v_status = 'ended' then
    raise exception 'You have left this company, so you can''t clock in a crew.' using errcode = 'MLPU3';
  end if;
  if not private.org_shifts_enabled(p_organisation_id) then
    raise exception 'Clock-in is switched off for your company.' using errcode = 'MLPU4';
  end if;

  select coalesce(array_agg(w.id), '{}') into v_crew
  from public.workers w
  where w.organisation_id = p_organisation_id
    and w.status <> 'ended'
    and w.id in (select private.my_crew_ids());

  with crew_asg as (
    select a.id, a.worker_id, a.site_id, a.starts_at, a.ends_at, p.name as post_name
    from public.shift_assignments a
    join public.shifts s on s.organisation_id = a.organisation_id and s.id = a.shift_id
    join public.posts p on p.organisation_id = s.organisation_id and p.id = s.post_id
    where a.organisation_id = p_organisation_id
      and a.worker_id = any (v_crew)
      and a.status = 'assigned'
      and now() >= a.starts_at - interval '2 hours'
      and now() <= a.ends_at + interval '4 hours'
  ),
  own_asg as (
    select a.site_id, min(a.starts_at) as starts_at, max(a.ends_at) as ends_at,
      min(p.name) as post_name
    from public.shift_assignments a
    join public.shifts s on s.organisation_id = a.organisation_id and s.id = a.shift_id
    join public.posts p on p.organisation_id = s.organisation_id and p.id = s.post_id
    where v_sup_worker is not null
      and a.organisation_id = p_organisation_id
      and a.worker_id = v_sup_worker
      and a.status = 'assigned'
      and now() >= a.starts_at - interval '2 hours'
      and now() <= a.ends_at + interval '4 hours'
    group by a.site_id
  ),
  site_ids as (
    select o.site_id as id from own_asg o
    union
    select c.site_id from crew_asg c where v_sup_worker is null
  ),
  last_punch as (
    select distinct on (p.worker_id) p.worker_id, p.kind, p.recorded_at, p.source
    from public.punches p
    where p.organisation_id = p_organisation_id
      and p.worker_id = any (v_crew)
      and p.recorded_at > now() - interval '20 hours'
      and p.kind in ('in', 'out')
    order by p.worker_id, p.recorded_at desc, p.created_at desc
  )
  select jsonb_build_object(
    'actor_kind', v_role,
    'actor_id', v_actor,
    'supervisor_status', v_status,
    'shifts_enabled', private.org_shifts_enabled(p_organisation_id),
    'location_consent', v_sup_worker is not null
      and private.worker_has_consent(p_organisation_id, v_sup_worker, 'location'),
    'crew_size', cardinality(v_crew),
    'sites', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id,
        'name', s.name,
        'centre_lat', extensions.st_y(extensions.geometry(s.centre)),
        'centre_lng', extensions.st_x(extensions.geometry(s.centre)),
        'radius_m', s.radius_m,
        'boundary', extensions.st_asgeojson(s.boundary, 7)::jsonb,
        'has_geofence', s.geofence is not null,
        'shift', (
          select jsonb_build_object('starts_at', o.starts_at, 'ends_at', o.ends_at, 'post_name', o.post_name)
          from own_asg o where o.site_id = s.id
        ),
        'crew', coalesce((
          select jsonb_agg(jsonb_build_object(
            'worker_id', w.id,
            'first_name', w.first_name,
            'last_name', w.last_name,
            'staff_id', w.staff_id,
            'no_phone', w.supervisor_clock_in,
            'starts_at', c.starts_at,
            'ends_at', c.ends_at,
            'post_name', c.post_name,
            'selfie_consent', private.worker_has_consent(p_organisation_id, w.id, 'selfie'),
            'last_kind', lp.kind,
            'last_at', lp.recorded_at,
            'last_by_supervisor', lp.source = 'supervisor'
          ) order by w.first_name, w.last_name, w.id)
          from (
            select distinct on (ca.worker_id) ca.*
            from crew_asg ca
            where ca.site_id = s.id
            order by ca.worker_id, abs(extract(epoch from (now() - ca.starts_at)))
          ) c
          join public.workers w on w.organisation_id = p_organisation_id and w.id = c.worker_id
          left join last_punch lp on lp.worker_id = w.id
        ), '[]'::jsonb)
      ) order by s.name)
      from public.sites s
      where s.organisation_id = p_organisation_id
        and s.id in (select site_ids.id from site_ids)
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$function$;

-- workers_before_write: any manager pack may be named a line manager.
CREATE OR REPLACE FUNCTION private.workers_before_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  -- A manager-app user as line manager: a manager role in this organisation, not a worker
  -- login (a worker who manages others is referenced by line_manager_worker_id instead).
  if new.line_manager_membership_id is not null
    and (tg_op = 'INSERT' or new.line_manager_membership_id is distinct from old.line_manager_membership_id)
    and not exists (
      select 1
      from public.memberships m
      where m.id = new.line_manager_membership_id
        and m.organisation_id = new.organisation_id
        and m.packs && private.manager_packs()
        and m.worker_id is null
    ) then
    raise exception 'The line manager must be a manager in this company who is not on the worker list.'
      using errcode = 'MLLM2';
  end if;

  -- No cycles in the line-manager chain. The advisory lock serialises line-manager changes in
  -- one organisation so two concurrent edits cannot each close half of a loop.
  if new.line_manager_worker_id is not null
    and (tg_op = 'INSERT' or new.line_manager_worker_id is distinct from old.line_manager_worker_id) then
    if new.line_manager_worker_id = new.id then
      raise exception 'A worker can''t be their own line manager.' using errcode = 'MLLM1';
    end if;
    perform pg_advisory_xact_lock(
      hashtextextended('workers_line_manager:' || new.organisation_id::text, 0)
    );
    if exists (
      with recursive chain (id) as (
        select new.line_manager_worker_id
        union
        select w.line_manager_worker_id
        from public.workers w
        join chain c on w.id = c.id
        where w.line_manager_worker_id is not null
      )
      select 1 from chain where chain.id = new.id
    ) then
      raise exception 'That line manager reports to this worker, which would make a loop.'
        using errcode = 'MLLM1';
    end if;
  end if;

  -- A snapshot at write time: payroll still resolves the rate as of each pay date. The rate
  -- must be in force on the later of today and the start date, so a worker whose only rate
  -- starts next month, or whose rates have all closed, is flagged.
  new.needs_pay_details := new.bank_name is null
    or new.account_name is null
    or new.bank_account_enc is null
    or not exists (
      select 1
      from public.pay_rates p
      where p.worker_id = new.id
        and p.effective_from <= greatest(private.org_today(new.organisation_id), new.start_date)
        and (
          p.effective_to is null
          or p.effective_to >= greatest(private.org_today(new.organisation_id), new.start_date)
        )
    );

  return new;
end;
$function$;

-- import_manager_directory: any manager pack may be named a line manager.
CREATE OR REPLACE FUNCTION private.import_manager_directory(org uuid)
 RETURNS TABLE(membership_id uuid, email text, full_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select m.id, lower(u.email)::text, coalesce(p.full_name, '')
  from public.memberships m
  join auth.users u on u.id = m.user_id
  left join public.profiles p on p.user_id = m.user_id
  where m.organisation_id = org
    and m.worker_id is null
    and m.packs && private.manager_packs()
    and u.email is not null
    and private.has_role(org, array['owner', 'admin', 'hr'])
$function$;

-- bulk_set_line_manager: any manager pack may be named a line manager.
CREATE OR REPLACE FUNCTION private.bulk_set_line_manager(p_organisation_id uuid, p_worker_ids uuid[], p_line_manager_worker_id uuid DEFAULT NULL::uuid, p_line_manager_membership_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
  v_refusals jsonb;
  v_row record;
  v_changed integer := 0;
begin
  perform private.people_bulk_assert_editor(p_organisation_id);
  if num_nonnulls(p_line_manager_worker_id, p_line_manager_membership_id) <> 1 then
    raise exception 'Choose one line manager.' using errcode = 'MLBU5';
  end if;
  v_ids := private.people_bulk_ids(p_worker_ids, 1000);

  if p_line_manager_worker_id is not null and not exists (
    select 1 from public.workers w
    where w.id = p_line_manager_worker_id
      and w.organisation_id = p_organisation_id
      and w.status = 'active'
  ) then
    raise exception 'That line manager wasn''t found or has left.' using errcode = 'MLBU5';
  end if;
  if p_line_manager_membership_id is not null and not exists (
    select 1 from public.memberships m
    where m.id = p_line_manager_membership_id
      and m.organisation_id = p_organisation_id
      and m.packs && private.manager_packs()
      and m.worker_id is null
  ) then
    raise exception 'The line manager must be a manager in this company who is not on the worker list.'
      using errcode = 'MLBU5';
  end if;

  perform 1
  from public.workers w
  where w.organisation_id = p_organisation_id
    and w.id = any (v_ids)
  order by w.id
  for update;

  v_refusals := private.people_bulk_inactive(p_organisation_id, v_ids);
  if jsonb_array_length(v_refusals) > 0 then
    raise exception 'Nothing was changed: % of the people selected can''t be.',
      jsonb_array_length(v_refusals)
      using errcode = 'MLBU2', detail = v_refusals::text;
  end if;

  -- One person at a time, so the workers trigger checks each change against the ones before it
  -- (a loop closed by two of the selected people is refused).
  for v_row in
    select w.id, w.first_name, w.last_name, w.staff_id,
           w.line_manager_worker_id, w.line_manager_membership_id
    from public.workers w
    where w.organisation_id = p_organisation_id
      and w.id = any (v_ids)
    order by w.id
  loop
    if (v_row.line_manager_worker_id, v_row.line_manager_membership_id)
      is not distinct from (p_line_manager_worker_id, p_line_manager_membership_id) then
      continue;
    end if;
    begin
      update public.workers w
      set line_manager_worker_id = p_line_manager_worker_id,
          line_manager_membership_id = p_line_manager_membership_id
      where w.id = v_row.id
        and w.organisation_id = p_organisation_id;
    exception
      when sqlstate 'MLLM1' or sqlstate 'MLLM2' or check_violation then
        v_refusals := v_refusals || jsonb_build_array(jsonb_build_object(
          'worker_id', v_row.id,
          'name', v_row.first_name || ' ' || v_row.last_name,
          'staff_id', v_row.staff_id,
          'reason', case
            when sqlstate = '23514' then 'A worker can''t be their own line manager.'
            else sqlerrm
          end
        ));
        continue;
    end;
    perform private.log_audit_impl(
      p_organisation_id,
      'people.line_manager_changed',
      'workers',
      v_row.id,
      jsonb_build_object(
        'line_manager_worker_id', v_row.line_manager_worker_id,
        'line_manager_membership_id', v_row.line_manager_membership_id
      ),
      jsonb_build_object(
        'line_manager_worker_id', p_line_manager_worker_id,
        'line_manager_membership_id', p_line_manager_membership_id,
        'bulk', true
      ),
      null
    );
    v_changed := v_changed + 1;
  end loop;

  if jsonb_array_length(v_refusals) > 0 then
    raise exception 'Nothing was changed: % of the people selected can''t be.',
      jsonb_array_length(v_refusals)
      using errcode = 'MLBU2', detail = v_refusals::text;
  end if;

  perform private.log_audit_impl(
    p_organisation_id,
    'people.bulk_line_manager_changed',
    'workers',
    null,
    null,
    jsonb_build_object(
      'count', cardinality(v_ids),
      'changed', v_changed,
      'line_manager_worker_id', p_line_manager_worker_id,
      'line_manager_membership_id', p_line_manager_membership_id,
      'worker_ids', to_jsonb(v_ids)
    ),
    null
  );

  return jsonb_build_object('selected', cardinality(v_ids), 'changed', v_changed);
end;
$function$;

-- create_self_onboarding_invite: any manager pack may be named a line manager.
CREATE OR REPLACE FUNCTION private.create_self_onboarding_invite(p_organisation_id uuid, p_email text, p_role text, p_on_payroll boolean, p_department_id uuid, p_line_manager_worker_id uuid, p_line_manager_membership_id uuid)
 RETURNS TABLE(invite_id uuid, token text, invite_expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.onboarding_assert_staff(p_organisation_id);
  v_email text := lower(btrim(p_email));
  v_token text;
  v_id uuid;
  v_expires timestamptz;
begin
  if p_role is null or p_role not in (
    'hr', 'finance', 'ops_manager', 'line_manager', 'supervisor', 'guard', 'cleaner'
  ) then
    raise exception 'Choose HR, finance, operations manager, line manager, supervisor, guard or cleaner.'
      using errcode = '22023';
  end if;
  -- Security review H1: manager roles are the owner's to grant (HR and finance are owner-only
  -- roles since 20261119110100, and HR can't make managers today). HR onboards worker roles only.
  if private.onboarding_is_manager_role(p_role)
    and not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only the owner can invite managers. HR invites supervisors, guards and cleaners.'
      using errcode = '42501';
  end if;
  if v_email is null or char_length(v_email) not between 3 and 320
    or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if p_line_manager_worker_id is not null and p_line_manager_membership_id is not null then
    raise exception 'Choose one line manager.' using errcode = '22023';
  end if;
  if p_department_id is not null and not exists (
    select 1 from public.departments d
    where d.organisation_id = p_organisation_id and d.id = p_department_id
  ) then
    raise exception 'That department wasn''t found.' using errcode = 'P0002';
  end if;
  if p_line_manager_worker_id is not null and not exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = p_line_manager_worker_id
      and w.status = 'active'
  ) then
    raise exception 'That line manager wasn''t found.' using errcode = 'P0002';
  end if;
  if p_line_manager_membership_id is not null and not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.id = p_line_manager_membership_id
      and m.packs && private.manager_packs()
  ) then
    raise exception 'That line manager wasn''t found.' using errcode = 'P0002';
  end if;

  perform private.onboarding_assert_address(p_organisation_id, v_email);

  -- One company's sends queue here, so the daily count holds.
  perform pg_advisory_xact_lock(hashtextextended('onboarding_invites:' || p_organisation_id::text, 0));
  if (
    select count(*) from public.onboarding_invites i
    where i.organisation_id = p_organisation_id and i.sent_at > now() - interval '24 hours'
  ) >= 50 then
    raise exception 'Your company has sent 50 onboarding invites in 24 hours. Try again tomorrow.'
      using errcode = 'MLSO9';
  end if;
  if exists (
    select 1 from public.onboarding_invites i
    where i.organisation_id = p_organisation_id and i.email = v_email
      and i.status in ('sent', 'opened', 'submitted')
  ) then
    raise exception 'An invite for this address is already open. Resend or cancel it.'
      using errcode = 'MLSO2';
  end if;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.onboarding_invites (
    organisation_id, email, role, on_payroll, department_id, line_manager_worker_id,
    line_manager_membership_id, token_hash, created_by
  )
  values (
    p_organisation_id, v_email, p_role,
    coalesce(p_on_payroll, false) or not private.onboarding_is_manager_role(p_role),
    p_department_id, p_line_manager_worker_id, p_line_manager_membership_id,
    encode(extensions.digest(v_token, 'sha256'), 'hex'), v_uid
  )
  returning id, expires_at into v_id, v_expires;

  perform private.onboarding_audit(
    p_organisation_id, v_uid, 'onboarding.invited', v_id, jsonb_build_object('role', p_role)
  );
  return query select v_id, v_token, v_expires;
end;
$function$;

-- Packs, not kinds. The worker branch is unchanged.
CREATE OR REPLACE FUNCTION private.begin_bank_account_lookup(p_organisation_id uuid, p_user_id uuid, p_purpose bank_lookup_purpose, p_worker_id uuid, p_bank_code text, p_bank_account_digest text, p_bank_account_last4 text, p_client_ip text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_roles text[];
  v_allowed boolean;
  v_in_setup boolean;
  v_worker_enc_md5 text;
  v_id uuid;
  v_ip text := nullif(left(btrim(p_client_ip), 64), '');
begin
  if auth.uid() is not null then
    raise exception 'Only the server can look up bank accounts.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_user_id is null or p_purpose is null then
    raise exception 'A lookup needs a company, a user and a purpose.' using errcode = '22023';
  end if;

  v_roles := case p_purpose
    when 'company_bank' then array['owner', 'admin', 'finance']
    else array['owner', 'admin', 'hr']
  end;
  select exists (
    select 1
    from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_user_id
      and (
        m.packs::text[] && v_roles
        -- A worker checks only their own new bank details (slice 1.10).
        or (
          p_purpose = 'worker_bank'
          and m.role = 'worker'
          and p_worker_id is not null
          and m.worker_id = p_worker_id
        )
      )
  ) into v_allowed;
  if not v_allowed then
    raise exception 'Your role can''t check this bank account.' using errcode = '42501';
  end if;

  if p_worker_id is not null then
    select md5(w.bank_account_enc) into v_worker_enc_md5
    from public.workers w
    where w.id = p_worker_id and w.organisation_id = p_organisation_id;
    if not found then
      raise exception 'That employee wasn''t found.' using errcode = 'P0002';
    end if;
  end if;

  select o.setup_completed_at is null into v_in_setup
  from public.organisations o
  where o.id = p_organisation_id;

  -- One lock for all lookups, so parallel lookups can't pass a limit together. The network
  -- call happens after this returns, so the lock is held only for the counts.
  perform pg_advisory_xact_lock(hashtextextended('bank_account_lookups', 0));
  if (
    select count(*) from public.bank_account_lookups l
    where l.requested_by = p_user_id and l.created_at > now() - interval '1 hour'
  ) >= 30 then
    raise exception 'You have checked 30 bank accounts in the last hour. Try again later.'
      using errcode = 'MLBL1';
  end if;
  if v_ip is not null and (
    select count(*) from public.bank_account_lookups l
    where l.client_ip = v_ip and l.created_at > now() - interval '1 hour'
  ) >= 60 then
    raise exception 'Too many bank account checks from your network in the last hour. Try again later.'
      using errcode = 'MLBL1';
  end if;
  if p_purpose = 'company_bank' and (
    select count(*) from public.bank_account_lookups l
    where l.organisation_id = p_organisation_id and l.purpose = 'company_bank'
      and l.created_at > now() - interval '1 hour'
  ) >= 20 then
    raise exception 'Your company has checked its own account 20 times in the last hour. Try again later.'
      using errcode = 'MLBL2';
  end if;
  if p_purpose <> 'company_bank' and (
    select count(*) from public.bank_account_lookups l
    where l.organisation_id = p_organisation_id and l.purpose <> 'company_bank'
      and l.created_at > now() - interval '1 hour'
  ) >= 100 then
    raise exception 'Your company has checked 100 employee bank accounts in the last hour. Try again later.'
      using errcode = 'MLBL2';
  end if;
  if v_in_setup and (
    select count(*) from public.bank_account_lookups l
    where l.organisation_id = p_organisation_id and l.created_at > now() - interval '24 hours'
  ) >= 10 then
    raise exception 'Your company can check 10 bank accounts a day until setup is finished.'
      using errcode = 'MLBL2';
  end if;
  if (
    select count(*) from public.bank_account_lookups l
    where l.created_at > now() - interval '1 hour'
  ) >= 2000 or (
    v_in_setup and (
      select count(*)
      from public.bank_account_lookups l
      join public.organisations o on o.id = l.organisation_id
      where o.setup_completed_at is null and l.created_at > now() - interval '1 hour'
    ) >= 200
  ) then
    raise exception 'Bank account checks are busy right now. Try again in a few minutes.'
      using errcode = 'MLBL9';
  end if;

  insert into public.bank_account_lookups (
    organisation_id, requested_by, purpose, worker_id, bank_code, bank_account_digest,
    bank_account_last4, client_ip, worker_enc_md5
  )
  values (
    p_organisation_id, p_user_id, p_purpose, p_worker_id, p_bank_code, p_bank_account_digest,
    p_bank_account_last4, v_ip,
    case when p_purpose = 'worker_check' then v_worker_enc_md5 end
  )
  returning id into v_id;
  return v_id;
end;
$function$;

-- Packs, not kinds.
CREATE OR REPLACE FUNCTION private.lock_pending_contract_document(p_organisation_id uuid, p_document_id uuid, p_actor uuid)
 RETURNS contract_documents
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_doc public.contract_documents;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only the server confirms uploads.' using errcode = '42501';
  end if;
  if p_actor is null or not exists (
    select 1
    from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_actor
      and m.packs::text[] && array['owner', 'admin', 'ops_manager']
  ) then
    raise exception 'Your role can''t upload contract documents.' using errcode = '42501';
  end if;
  select d.* into v_doc
  from public.contract_documents d
  where d.id = p_document_id
    and d.organisation_id = p_organisation_id
    and d.uploaded_by = p_actor
  for update;
  if v_doc.id is null then
    raise exception 'That upload wasn''t found.' using errcode = 'MLCD1';
  end if;
  if v_doc.status <> 'pending' then
    raise exception 'That upload has already been dealt with.' using errcode = 'MLCD2';
  end if;
  -- The person acted in the manager app; the secret key only carried it.
  perform set_config('metalira.audit_channel', 'web', true);
  return v_doc;
end;
$function$;

-- Packs, not kinds.
CREATE OR REPLACE FUNCTION private.invoice_server_actor(p_organisation_id uuid, p_actor uuid, p_roles text[], p_message text)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server writes invoice figures.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_actor is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor and m.packs::text[] && p_roles
  ) then
    raise exception '%', p_message using errcode = '42501';
  end if;
  return p_actor;
end;
$function$;

-- record_payroll_approval_check: packs, not kinds (same roles).
CREATE OR REPLACE FUNCTION private.record_payroll_approval_check(p_organisation_id uuid, p_run_id uuid, p_actor uuid, p_inputs_sha256 text, p_read_started_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_run public.payroll_runs%rowtype;
  v_id uuid;
  v_matches boolean;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server checks a run''s inputs.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_run_id is null or p_actor is null then
    raise exception 'Name the company, the run and who is approving.' using errcode = '22023';
  end if;
  if p_inputs_sha256 is null or p_inputs_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'The inputs hash isn''t a SHA-256.' using errcode = '22023';
  end if;
  if p_read_started_at is null or p_read_started_at > clock_timestamp()
    or p_read_started_at < clock_timestamp() - interval '2 minutes' then
    raise exception 'Say when the read began, from the database''s clock, in the last 2 minutes.'
      using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
      and m.packs && array['owner', 'finance']::public.membership_role[]
  ) then
    raise exception 'Only an owner or Finance can approve payroll.' using errcode = '42501';
  end if;
  select r.* into v_run
  from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.id = p_run_id;
  if v_run.id is null then
    raise exception 'That payroll run wasn''t found.' using errcode = 'P0002';
  end if;
  if v_run.status <> 'review' then
    raise exception 'Only a run waiting for approval is checked.' using errcode = 'MLPRD';
  end if;
  v_matches := v_run.inputs_sha256 is not null and v_run.inputs_sha256 = p_inputs_sha256;
  perform set_config('metalira.audit_channel', 'web', true);
  insert into public.payroll_approval_checks (
    organisation_id, run_id, actor_id, inputs_sha256, matches, read_started_at
  )
  values (p_organisation_id, p_run_id, p_actor, p_inputs_sha256, v_matches, p_read_started_at)
  returning id into v_id;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'payroll.inputs_checked', 'payroll_runs', p_run_id, null,
    jsonb_build_object('check_id', v_id, 'matches', v_matches, 'inputs_sha256', p_inputs_sha256)
  );
  return jsonb_build_object('check_id', v_id, 'matches', v_matches);
end;
$function$;

-- save_payroll_results: packs, not kinds (same roles).
CREATE OR REPLACE FUNCTION private.save_payroll_results(p_organisation_id uuid, p_run_id uuid, p_actor uuid, p_results jsonb, p_inputs_sha256 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_run public.payroll_runs%rowtype;
  v_slip jsonb;
  v_line jsonb;
  v_src jsonb;
  v_anomaly jsonb;
  v_slip_id uuid;
  v_worker uuid;
  v_pos integer;
  v_kind text;
  v_code text;
  v_amount bigint;
  v_from date;
  v_to date;
  v_src_id uuid;
  v_src_kind text;
  v_amounts jsonb;
  v_gross bigint; v_paye bigint; v_pee bigint; v_nhf bigint; v_other bigint; v_net bigint;
  v_carried bigint; v_per bigint; v_nsitf bigint; v_itf bigint; v_cost bigint;
  v_sum_earn bigint; v_sum_paye bigint; v_sum_pee bigint; v_sum_nhf bigint; v_sum_ded bigint;
  v_sum_per bigint; v_sum_nsitf bigint; v_sum_itf bigint;
  v_old_acks jsonb;
  v_before jsonb;
  v_totals record;
  v_anomaly_count integer := 0;
  v_ack_by uuid;
  v_ack_at timestamptz;
  v_detail jsonb;
  v_text text;
  v_slip_count integer := 0;
  v_sources jsonb;
  v_key text;
  v_severity text;
  v_adj public.payroll_adjustments%rowtype;
  -- Slice 5.7c: a leave refund pays back exactly what the leave deduction took.
  v_refund bigint;
  v_owed bigint;
  v_mismatch boolean;
  -- Slice 5.10 (L3): this run's clawbacks so far per corrected payslip.
  v_clawed jsonb := '{}'::jsonb;
  v_corrected uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server saves payroll results.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_run_id is null or p_actor is null then
    raise exception 'Name the company, the run and who recalculated it.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
      and m.packs && array['owner', 'hr']::public.membership_role[]
  ) then
    raise exception 'Only an owner or HR can recalculate payroll.' using errcode = '42501';
  end if;
  if p_inputs_sha256 is null or p_inputs_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'The inputs hash isn''t a SHA-256.' using errcode = 'MLPR6';
  end if;
  if p_results is null or jsonb_typeof(p_results) <> 'object'
    or jsonb_typeof(p_results -> 'payslips') <> 'array'
    or jsonb_typeof(p_results -> 'anomalies') <> 'array'
    or jsonb_typeof(p_results -> 'totals') <> 'object'
    or jsonb_typeof(p_results -> 'itf_applies') <> 'boolean' then
    raise exception 'The results aren''t in the expected shape.' using errcode = 'MLPR6';
  end if;
  if jsonb_array_length(p_results -> 'payslips') > 5000
    or jsonb_array_length(p_results -> 'anomalies') > 20000 then
    raise exception 'The results are too large.' using errcode = 'MLPR6';
  end if;

  v_run := private.payroll_lock_run(p_organisation_id, p_run_id);
  if v_run.status <> 'draft' then
    raise exception 'Only a draft run is recalculated.' using errcode = 'MLPRD';
  end if;
  perform set_config('metalira.audit_channel', 'web', true);
  -- Slice 5.10 (money review round 2, L3): one run at a time per corrected payslip, in uuid
  -- order, so two runs saving clawbacks of the same payslip can't both use the same room.
  for v_corrected in
    select distinct a.corrects_payslip_id from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
      and a.kind = 'deduction' and a.corrects_payslip_id is not null
    order by a.corrects_payslip_id
  loop
    perform pg_advisory_xact_lock(hashtextextended('payroll_clawback:' || v_corrected::text, 0));
  end loop;

  v_before := jsonb_build_object(
    'gross_kobo', v_run.gross_kobo::text, 'net_kobo', v_run.net_kobo::text,
    'worker_count', v_run.worker_count, 'inputs_sha256', v_run.inputs_sha256
  );

  -- Acknowledged warnings, to carry over to identical anomalies.
  select coalesce(jsonb_agg(jsonb_build_object(
    'worker_id', a.worker_id, 'code', a.code, 'detail', a.detail,
    'by', a.acknowledged_by, 'at', a.acknowledged_at
  )), '[]'::jsonb) into v_old_acks
  from public.payroll_anomalies a
  where a.organisation_id = p_organisation_id and a.run_id = p_run_id
    and a.acknowledged_at is not null;

  delete from public.payroll_anomalies a
  where a.organisation_id = p_organisation_id and a.run_id = p_run_id;
  delete from public.payslips s
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id;

  for v_slip in select e from jsonb_array_elements(p_results -> 'payslips') e loop
    if jsonb_typeof(v_slip) <> 'object' or jsonb_typeof(v_slip -> 'lines') <> 'array'
      or jsonb_typeof(v_slip -> 'days') <> 'object'
      or jsonb_typeof(v_slip -> 'pay_rate_ids') <> 'array' then
      raise exception 'A payslip isn''t in the expected shape.' using errcode = 'MLPR6';
    end if;
    begin
      v_worker := (v_slip ->> 'worker_id')::uuid;
    exception when others then
      raise exception 'A payslip names no worker.' using errcode = 'MLPR6';
    end;
    if v_worker is null or not exists (
      select 1 from public.workers w
      where w.organisation_id = p_organisation_id and w.id = v_worker
    ) then
      raise exception 'A payslip names a worker outside the company.' using errcode = 'MLPR6';
    end if;

    v_gross := private.payroll_kobo(v_slip -> 'gross_kobo', false, 'gross pay');
    v_paye := private.payroll_kobo(v_slip -> 'paye_kobo', false, 'PAYE');
    v_pee := private.payroll_kobo(v_slip -> 'pension_employee_kobo', false, 'employee pension');
    v_nhf := private.payroll_kobo(v_slip -> 'nhf_kobo', false, 'NHF');
    v_other := private.payroll_kobo(v_slip -> 'other_deductions_kobo', false, 'other deductions');
    v_net := private.payroll_kobo(v_slip -> 'net_kobo', false, 'net pay');
    v_carried := private.payroll_kobo(v_slip -> 'carried_forward_kobo', false, 'the carried deduction');
    v_per := private.payroll_kobo(v_slip -> 'pension_employer_kobo', false, 'employer pension');
    v_nsitf := private.payroll_kobo(v_slip -> 'nsitf_kobo', false, 'NSITF');
    v_itf := private.payroll_kobo(v_slip -> 'itf_kobo', false, 'ITF');
    v_cost := private.payroll_kobo(v_slip -> 'employer_cost_kobo', false, 'employer cost');

    if v_net <> v_gross - v_paye - v_pee - v_nhf - v_other then
      raise exception 'A payslip''s net pay isn''t gross less its deductions.' using errcode = 'MLPR6';
    end if;
    if v_cost <> v_gross + v_per + v_nsitf + v_itf then
      raise exception 'A payslip''s employer cost isn''t gross plus employer pension and levies.'
        using errcode = 'MLPR6';
    end if;
    if not (v_slip ->> 'employment_type') in ('permanent', 'contract', 'casual', 'daily') then
      raise exception 'A payslip has no employment type.' using errcode = 'MLPR6';
    end if;
    begin
      if exists (
        select 1 from jsonb_array_elements_text(v_slip -> 'pay_rate_ids') x
        where not exists (
          select 1 from public.pay_rates r
          where r.organisation_id = p_organisation_id and r.worker_id = v_worker
            and r.id = x::uuid
        )
      ) then
        raise exception 'A payslip names a pay rate that isn''t this worker''s.' using errcode = 'MLPR6';
      end if;
    exception when invalid_text_representation then
      raise exception 'A payslip names a pay rate that isn''t an id.' using errcode = 'MLPR6';
    end;

    begin
      insert into public.payslips (
        organisation_id, run_id, worker_id, gross_kobo, paye_kobo, pension_employee_kobo,
        pension_employer_kobo, nhf_kobo, other_deductions_kobo, net_kobo, carried_forward_kobo,
        nsitf_kobo, itf_kobo, employer_cost_kobo, rule_set_id, pay_rate_ids, employment_type,
        tax_state, pfa_name, cycle_days, rostered_days, employed_rostered_days,
        leave_deducted_days, trace, trace_version
      )
      values (
        p_organisation_id, p_run_id, v_worker, v_gross, v_paye, v_pee, v_per, v_nhf, v_other,
        v_net, v_carried, v_nsitf, v_itf, v_cost, v_run.rule_set_id,
        (select coalesce(array_agg(x::uuid), '{}') from jsonb_array_elements_text(v_slip -> 'pay_rate_ids') x),
        v_slip ->> 'employment_type',
        nullif(btrim(v_slip ->> 'tax_state'), ''),
        nullif(btrim(v_slip ->> 'pfa_name'), ''),
        (v_slip -> 'days' ->> 'cycle')::integer,
        (v_slip -> 'days' ->> 'rostered')::integer,
        (v_slip -> 'days' ->> 'employed_rostered')::integer,
        (v_slip -> 'days' ->> 'leave_deducted')::integer,
        v_slip -> 'trace',
        (v_slip -> 'trace' ->> 'trace_version')::integer
      )
      returning id into v_slip_id;
    exception
      when unique_violation then
        raise exception 'A worker has two payslips in the results.' using errcode = 'MLPR6';
      when check_violation or not_null_violation or invalid_text_representation
        or numeric_value_out_of_range or foreign_key_violation then
        raise exception 'A payslip breaks a payroll rule (%).', sqlerrm using errcode = 'MLPR6';
    end;
    v_slip_count := v_slip_count + 1;

    v_sum_earn := 0; v_sum_paye := 0; v_sum_pee := 0; v_sum_nhf := 0; v_sum_ded := 0;
    v_sum_per := 0; v_sum_nsitf := 0; v_sum_itf := 0;
    v_pos := 0;
    v_sources := '{}'::jsonb;
    for v_line in select e from jsonb_array_elements(v_slip -> 'lines') e loop
      v_pos := v_pos + 1;
      v_code := v_line ->> 'code';
      v_kind := v_line ->> 'kind';
      -- Slice 5.9a: a pre-tax clawback is negative, as a leave deduction.
      v_amount := private.payroll_kobo(
        v_line -> 'amount_kobo', v_code in ('leave_deduction', 'clawback'), 'a line''s amount'
      );
      if jsonb_typeof(v_line -> 'pensionable') <> 'boolean'
        or jsonb_typeof(v_line -> 'taxable') <> 'boolean'
        or jsonb_typeof(v_line -> 'sources') <> 'array' then
        raise exception 'A payslip line isn''t in the expected shape.' using errcode = 'MLPR6';
      end if;
      begin
        -- Slice 5.9a: an earning line's regular flag (NSITF's base), as the engine decided it.
        insert into public.payslip_lines (
          organisation_id, payslip_id, run_id, position, code, kind, label, amount_kobo,
          pensionable, taxable, regular
        )
        values (
          p_organisation_id, v_slip_id, p_run_id, v_pos, v_code, v_kind, v_line ->> 'label',
          v_amount, (v_line ->> 'pensionable')::boolean, (v_line ->> 'taxable')::boolean,
          case when v_kind = 'earning' and jsonb_typeof(v_line -> 'regular') = 'boolean'
            then (v_line ->> 'regular')::boolean end
        );
      exception
        when check_violation or not_null_violation then
          raise exception 'A payslip line breaks a payroll rule (%).', sqlerrm using errcode = 'MLPR6';
      end;
      case
        when v_kind = 'earning' then v_sum_earn := v_sum_earn + v_amount;
        when v_code = 'paye' then v_sum_paye := v_sum_paye + v_amount;
        when v_code = 'pension_employee' then v_sum_pee := v_sum_pee + v_amount;
        when v_code = 'nhf' then v_sum_nhf := v_sum_nhf + v_amount;
        when v_kind = 'deduction' then v_sum_ded := v_sum_ded + v_amount;
        when v_code = 'pension_employer' then v_sum_per := v_sum_per + v_amount;
        when v_code = 'nsitf' then v_sum_nsitf := v_sum_nsitf + v_amount;
        when v_code = 'itf' then v_sum_itf := v_sum_itf + v_amount;
      end case;

      -- Slice 5.9a: a clawback line pays exactly one adjustment too.
      if v_code in ('adjustment_earning', 'deduction', 'clawback') and not (
        jsonb_array_length(v_line -> 'sources') = 1
        and v_line -> 'sources' -> 0 ->> 'kind' = 'adjustment'
      ) then
        raise exception 'An adjustment line pays exactly one adjustment.' using errcode = 'MLPR6';
      end if;
      -- Slice 5.7c: a leave refund line pays exactly one refund, and only refund lines pay one.
      if v_code = 'leave_refund' and not (
        jsonb_array_length(v_line -> 'sources') = 1
        and v_line -> 'sources' -> 0 ->> 'kind' = 'leave_refund'
      ) then
        raise exception 'A leave refund line pays exactly one refund.' using errcode = 'MLPR6';
      end if;
      if v_code <> 'leave_refund' and exists (
        select 1 from jsonb_array_elements(v_line -> 'sources') x where x ->> 'kind' = 'leave_refund'
      ) then
        raise exception 'Only a leave refund line pays a refund.' using errcode = 'MLPR6';
      end if;
      for v_src in select e from jsonb_array_elements(v_line -> 'sources') e loop
        v_src_kind := v_src ->> 'kind';
        begin
          v_src_id := (v_src ->> 'id')::uuid;
          v_from := (v_src ->> 'from')::date;
          v_to := (v_src ->> 'to')::date;
        exception when others then
          raise exception 'A payslip source isn''t in the expected shape.' using errcode = 'MLPR6';
        end;
        if v_src_id is null or v_from is null or v_to is null or v_to < v_from then
          raise exception 'A payslip source isn''t in the expected shape.' using errcode = 'MLPR6';
        end if;
        if not (case v_src_kind
          when 'timesheet_line' then v_from = v_to and exists (
            select 1 from public.timesheet_lines l
            where l.organisation_id = p_organisation_id and l.id = v_src_id
              and l.worker_id = v_worker and l.status = 'approved' and l.work_date = v_from
          )
          when 'leave_request' then exists (
            select 1 from public.leave_requests q
            where q.organisation_id = p_organisation_id and q.id = v_src_id
              and q.worker_id = v_worker and q.status = 'approved'
              and q.start_date <= v_from and q.end_date >= v_to
          )
          when 'pay_rate' then exists (
            select 1 from public.pay_rates r
            where r.organisation_id = p_organisation_id and r.id = v_src_id
              and r.worker_id = v_worker
              and r.effective_from <= v_from and (r.effective_to is null or r.effective_to >= v_to)
          )
          when 'adjustment' then exists (
            select 1 from public.payroll_adjustments a
            where a.organisation_id = p_organisation_id and a.id = v_src_id
              and a.run_id = p_run_id and a.worker_id = v_worker
          ) and v_from = v_run.period_start and v_to = v_run.period_end
          -- Slice 5.7c: leave cancelled after a posted payslip deducted these days; the refund
          -- names the deduction's exact days.
          when 'leave_refund' then exists (
            select 1 from public.leave_requests q
            where q.organisation_id = p_organisation_id and q.id = v_src_id
              and q.worker_id = v_worker and q.status = 'cancelled'
          ) and exists (
            select 1
            from public.payslip_sources o
            join public.payroll_runs orun
              on orun.organisation_id = o.organisation_id and orun.id = o.run_id
            where o.organisation_id = p_organisation_id and o.source_kind = 'leave_request'
              and o.source_id = v_src_id and o.worker_id = v_worker and o.stands
              and o.run_id <> p_run_id and orun.status in ('approved', 'released')
              and orun.kind = 'regular'
              and o.from_date = v_from and o.to_date = v_to
          )
          else false
        end) then
          raise exception 'A payslip pays a source that isn''t this worker''s to pay (%).', v_src_kind
            using errcode = 'MLPR6';
        end if;
        if v_src_kind = 'adjustment' then
          select a.* into v_adj from public.payroll_adjustments a
          where a.organisation_id = p_organisation_id and a.id = v_src_id;
          if not (
            (v_code = 'adjustment_earning' and v_adj.kind = 'earning' and v_amount = v_adj.amount_kobo
              -- Slice 5.10 (L4): regular pay only when HR marked the allowance regular.
              and coalesce((v_line ->> 'regular')::boolean, false) = v_adj.regular)
            or (v_code = 'deduction' and v_adj.kind = 'deduction' and v_amount <= v_adj.amount_kobo)
            -- Slice 5.9a: a deduction correcting an earning of a payslip in the same tax year as
            -- this run, recovered before tax up to what that payslip's taxable earnings paid (the
            -- rest carried after tax: money review M2, M6; security review L1), with the
            -- correction's pensionable flag (add_payroll_correction checks it against the
            -- corrected payslip's pensionable pay).
            or (v_code = 'clawback' and v_adj.kind = 'deduction'
              and v_adj.corrects_payslip_id is not null
              and v_amount <= 0
              and -v_amount <= least(v_adj.amount_kobo, greatest(coalesce((
                select sum(cl.amount_kobo)
                from public.payslip_lines cl
                where cl.organisation_id = p_organisation_id
                  and cl.payslip_id = v_adj.corrects_payslip_id
                  and cl.kind = 'earning' and cl.taxable
              ), 0)
                -- Slice 5.10 (money review round 2, L3): less what earlier corrections of the
                -- same payslip clawed back before tax on other runs whose payslips stand.
                - private.payroll_clawed_back_kobo(
                  p_organisation_id, v_adj.corrects_payslip_id, p_run_id
                )
                -- and less this run's earlier clawbacks of it.
                - coalesce((v_clawed ->> v_adj.corrects_payslip_id::text)::bigint, 0), 0))
              and exists (
                select 1
                from public.payslips cs
                join public.payroll_runs cr
                  on cr.organisation_id = cs.organisation_id and cr.id = cs.run_id
                where cs.organisation_id = p_organisation_id and cs.id = v_adj.corrects_payslip_id
                  and extract(year from cr.pay_date) = extract(year from v_run.pay_date)
              )
              and (v_line ->> 'pensionable')::boolean = v_adj.pensionable
              and (v_line ->> 'taxable')::boolean)
          ) then
            raise exception 'A payslip line doesn''t pay its adjustment''s amount.' using errcode = 'MLPR6';
          end if;
          if v_code = 'clawback' then
            v_clawed := jsonb_set(
              v_clawed, array[v_adj.corrects_payslip_id::text],
              to_jsonb(coalesce((v_clawed ->> v_adj.corrects_payslip_id::text)::bigint, 0) - v_amount)
            );
          end if;
        end if;
        -- Slice 5.7c (money review H1): keyed by kind, id and days, so one leave request can back
        -- this period's leave and an earlier period's arrears on one payslip.
        v_key := v_src_kind || ':' || v_src_id::text || ':' || v_from::text || ':' || v_to::text;
        if v_src_kind = 'adjustment' and v_sources ? v_key then
          raise exception 'An adjustment is paid on two lines.' using errcode = 'MLPR6';
        end if;
        if v_sources ? v_key then
          v_sources := jsonb_set(
            v_sources, array[v_key],
            (v_sources -> v_key)
              || jsonb_build_object(
                'positions', (v_sources -> v_key -> 'positions') || to_jsonb(v_pos),
                'off_day', (v_sources -> v_key ->> 'off_day')::boolean
                  or coalesce((v_src ->> 'off_day')::boolean, false)
              )
          );
        else
          v_sources := v_sources || jsonb_build_object(v_key, jsonb_build_object(
            'kind', v_src_kind, 'id', v_src_id, 'from', v_from, 'to', v_to,
            'off_day', coalesce((v_src ->> 'off_day')::boolean, false),
            'positions', jsonb_build_array(v_pos)
          ));
        end if;
      end loop;
    end loop;

    -- One row per source per payslip, naming every line it backs.
    for v_src in select e.value from jsonb_each(v_sources) e loop
      -- Slice 5.7c: a refund is exactly what the deduction took, never more.
      if v_src ->> 'kind' = 'leave_refund' then
        -- Line by line (money review L3): the refund's lines, in order, pay back the posted lines
        -- in order; a leave deduction's earning line with its own taxable and pensionable flags, an
        -- after-tax leave arrears line outside tax and pension.
        with mine as (
          select l.amount_kobo, l.taxable, l.pensionable,
            row_number() over (order by l.position) as n
          from public.payslip_lines l
          where l.organisation_id = p_organisation_id and l.payslip_id = v_slip_id
            and l.position in (select x::integer from jsonb_array_elements_text(v_src -> 'positions') x)
        ),
        -- Slice 5.9a: a pre-tax leave deduction cut to fit (money review M2) carried its rest after
        -- tax; its refund pays that rest back after tax, after the pre-tax lines, so the worker
        -- nets ₦0 for the cancelled days (5.7c's case D under NTA 2025 v2).
        posted as (
          select ol.*
          from public.payslip_sources o
          join public.payroll_runs orun
            on orun.organisation_id = o.organisation_id and orun.id = o.run_id
          join public.payslip_lines ol
            on ol.organisation_id = o.organisation_id and ol.payslip_id = o.payslip_id
              and ol.position = any (o.line_positions)
              and ol.code in ('leave_deduction', 'leave_arrears')
          where o.organisation_id = p_organisation_id and o.source_kind = 'leave_request'
            and o.source_id = (v_src ->> 'id')::uuid and o.worker_id = v_worker and o.stands
            and o.run_id <> p_run_id and orun.status in ('approved', 'released')
            and orun.kind = 'regular'
            and o.from_date = (v_src ->> 'from')::date and o.to_date = (v_src ->> 'to')::date
        ),
        expected as (
          select 0 as grp, p.position,
            case
              when p.code = 'leave_arrears'
                then coalesce(
                  private.leave_arrears_wanted(p.organisation_id, p.payslip_id, p.label),
                  p.amount_kobo
                )
              else -p.amount_kobo
            end as amount_kobo,
            case when p.code = 'leave_arrears' then false else p.taxable end as taxable,
            case when p.code = 'leave_arrears' then false else p.pensionable end as pensionable
          from posted p
          union all
          select 1 as grp, p.position,
            private.recovery_carried_kobo(p.organisation_id, p.payslip_id, p.label),
            false, false
          from posted p
          where p.code = 'leave_deduction'
        ),
        theirs as (
          select e.amount_kobo, e.taxable, e.pensionable,
            row_number() over (order by e.grp, e.position) as n
          from expected e
          where e.amount_kobo > 0
        )
        -- One statement: the CTEs above are visible to it alone.
        select coalesce((select sum(amount_kobo) from mine), 0),
               coalesce((select sum(amount_kobo) from theirs), 0),
               exists (
                 select 1 from mine m full join theirs t on t.n = m.n
                 where m.n is null or t.n is null
                   or m.amount_kobo <> t.amount_kobo
                   or m.taxable <> t.taxable or m.pensionable <> t.pensionable
               )
        into v_refund, v_owed, v_mismatch;
        if v_refund <= 0 or v_refund <> v_owed or v_mismatch then
          raise exception 'A leave refund isn''t what the leave deduction took.' using errcode = 'MLPR6';
        end if;
      end if;
      begin
        insert into public.payslip_sources (
          organisation_id, payslip_id, run_id, worker_id, source_kind, source_id, from_date,
          to_date, off_day, line_positions
        )
        values (
          p_organisation_id, v_slip_id, p_run_id, v_worker, v_src ->> 'kind',
          (v_src ->> 'id')::uuid, (v_src ->> 'from')::date, (v_src ->> 'to')::date,
          (v_src ->> 'off_day')::boolean,
          (select array_agg(x::integer order by x::integer)
           from jsonb_array_elements_text(v_src -> 'positions') x)
        );
      exception
        when exclusion_violation then
          raise exception 'A source in these results is already paid by another payslip.'
            using errcode = 'MLPRC';
        when check_violation then
          raise exception 'A payslip source breaks a payroll rule (%).', sqlerrm using errcode = 'MLPR6';
      end;
    end loop;

    if v_sum_earn <> v_gross or v_sum_paye <> v_paye or v_sum_pee <> v_pee or v_sum_nhf <> v_nhf
      or v_sum_ded <> v_other or v_sum_per <> v_per or v_sum_nsitf <> v_nsitf
      or v_sum_itf <> v_itf then
      raise exception 'A payslip''s lines don''t add up to its totals.' using errcode = 'MLPR6';
    end if;
  end loop;

  select
    coalesce(sum(s.gross_kobo), 0) as gross, coalesce(sum(s.paye_kobo), 0) as paye,
    coalesce(sum(s.pension_employee_kobo), 0) as pee, coalesce(sum(s.pension_employer_kobo), 0) as per,
    coalesce(sum(s.nhf_kobo), 0) as nhf, coalesce(sum(s.other_deductions_kobo), 0) as other,
    coalesce(sum(s.net_kobo), 0) as net, coalesce(sum(s.nsitf_kobo), 0) as nsitf,
    coalesce(sum(s.itf_kobo), 0) as itf, coalesce(sum(s.employer_cost_kobo), 0) as cost,
    coalesce(sum(s.carried_forward_kobo), 0) as carried, count(*)::integer as n
  into v_totals
  from public.payslips s
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id;

  v_amounts := p_results -> 'totals';
  if private.payroll_kobo(v_amounts -> 'gross_kobo', false, 'total gross') <> v_totals.gross
    or private.payroll_kobo(v_amounts -> 'paye_kobo', false, 'total PAYE') <> v_totals.paye
    or private.payroll_kobo(v_amounts -> 'pension_employee_kobo', false, 'total employee pension') <> v_totals.pee
    or private.payroll_kobo(v_amounts -> 'pension_employer_kobo', false, 'total employer pension') <> v_totals.per
    or private.payroll_kobo(v_amounts -> 'nhf_kobo', false, 'total NHF') <> v_totals.nhf
    or private.payroll_kobo(v_amounts -> 'other_deductions_kobo', false, 'total other deductions') <> v_totals.other
    or private.payroll_kobo(v_amounts -> 'net_kobo', false, 'total net') <> v_totals.net
    or private.payroll_kobo(v_amounts -> 'nsitf_kobo', false, 'total NSITF') <> v_totals.nsitf
    or private.payroll_kobo(v_amounts -> 'itf_kobo', false, 'total ITF') <> v_totals.itf
    or private.payroll_kobo(v_amounts -> 'employer_cost_kobo', false, 'total employer cost') <> v_totals.cost
    or private.payroll_kobo(v_amounts -> 'carried_forward_kobo', false, 'total carried') <> v_totals.carried
    or (v_amounts ->> 'worker_count') is distinct from v_totals.n::text then
    raise exception 'The run''s totals don''t reconcile with its payslips.' using errcode = 'MLPR6';
  end if;

  for v_anomaly in select e from jsonb_array_elements(p_results -> 'anomalies') e loop
    v_detail := coalesce(v_anomaly -> 'detail', '{}'::jsonb);
    v_worker := null;
    if v_anomaly ? 'worker_id' and jsonb_typeof(v_anomaly -> 'worker_id') = 'string' then
      begin
        v_worker := (v_anomaly ->> 'worker_id')::uuid;
      exception when others then
        raise exception 'An anomaly names no worker.' using errcode = 'MLPR6';
      end;
    end if;
    v_ack_by := null;
    v_ack_at := null;
    v_severity := private.payroll_anomaly_severity(v_anomaly ->> 'code');
    if v_severity is null then
      raise exception 'An anomaly has a code payroll doesn''t know.' using errcode = 'MLPR6';
    end if;
    if v_severity = 'warning' then
      select (o ->> 'by')::uuid, (o ->> 'at')::timestamptz into v_ack_by, v_ack_at
      from jsonb_array_elements(v_old_acks) o
      where (o ->> 'worker_id') is not distinct from v_worker::text
        and o ->> 'code' = v_anomaly ->> 'code'
        and o -> 'detail' = v_detail
      limit 1;
    end if;
    begin
      insert into public.payroll_anomalies (
        organisation_id, run_id, worker_id, code, severity, detail, acknowledged_by,
        acknowledged_at
      )
      values (
        p_organisation_id, p_run_id, v_worker, v_anomaly ->> 'code', v_severity,
        v_detail, v_ack_by, v_ack_at
      );
    exception
      when check_violation or not_null_violation or foreign_key_violation then
        raise exception 'An anomaly breaks a payroll rule (%).', sqlerrm using errcode = 'MLPR6';
    end;
    v_anomaly_count := v_anomaly_count + 1;
  end loop;

  -- Every adjustment of the run is paid on its worker's payslip, unless the engine refused that
  -- worker (no payslip and a blocking anomaly naming them): the run can't be submitted then.
  if exists (
    select 1 from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
      and not exists (
        select 1 from public.payslip_sources s
        where s.organisation_id = p_organisation_id and s.run_id = p_run_id
          and s.source_kind = 'adjustment' and s.source_id = a.id and s.worker_id = a.worker_id
      )
      and not (
        not exists (
          select 1 from public.payslips p
          where p.organisation_id = p_organisation_id and p.run_id = p_run_id
            and p.worker_id = a.worker_id
        )
        and exists (
          select 1 from public.payroll_anomalies x
          where x.organisation_id = p_organisation_id and x.run_id = p_run_id
            and x.worker_id = a.worker_id and x.severity = 'blocking'
        )
      )
  ) then
    raise exception 'An adjustment of this run isn''t on its worker''s payslip.' using errcode = 'MLPR6';
  end if;

  update public.payroll_runs r
  set gross_kobo = v_totals.gross, paye_kobo = v_totals.paye,
      pension_employee_kobo = v_totals.pee, pension_employer_kobo = v_totals.per,
      nhf_kobo = v_totals.nhf, other_deductions_kobo = v_totals.other, net_kobo = v_totals.net,
      nsitf_kobo = v_totals.nsitf, itf_kobo = v_totals.itf, employer_cost_kobo = v_totals.cost,
      carried_forward_kobo = v_totals.carried, worker_count = v_totals.n,
      itf_applies = (p_results ->> 'itf_applies')::boolean,
      inputs_sha256 = p_inputs_sha256,
      needs_recalculation = false,
      calculated_at = now(),
      calculated_by = p_actor
  where r.id = p_run_id;

  v_text := 'payroll.results_saved';
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, v_text, 'payroll_runs', p_run_id, v_before,
    jsonb_build_object(
      'gross_kobo', v_totals.gross::text, 'net_kobo', v_totals.net::text,
      'paye_kobo', v_totals.paye::text, 'employer_cost_kobo', v_totals.cost::text,
      'worker_count', v_totals.n, 'anomalies', v_anomaly_count,
      'inputs_sha256', p_inputs_sha256
    )
  );

  return jsonb_build_object(
    'payslips', v_slip_count,
    'anomalies', v_anomaly_count,
    'gross_kobo', v_totals.gross::text,
    'net_kobo', v_totals.net::text
  );
end;
$function$;

-- record_payroll_relief_proof: packs, not kinds (same roles).
CREATE OR REPLACE FUNCTION private.record_payroll_relief_proof(p_organisation_id uuid, p_declaration_id uuid, p_proof_id uuid, p_actor uuid, p_document_kind text, p_file_ext text, p_size_bytes integer, p_sha256 text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_decl public.payroll_relief_declarations%rowtype;
  v_path text;
  v_mime text;
  v_size bigint;
  v_type text;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server checks proof files.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_declaration_id is null or p_proof_id is null
    or p_actor is null then
    raise exception 'Name the company, the declaration, the file and who uploaded it.'
      using errcode = '22023';
  end if;
  if p_file_ext is null or p_file_ext not in ('pdf', 'png', 'jpg')
    or p_size_bytes is null or p_size_bytes not between 1 and 10485760
    or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$'
    or p_document_kind is null or p_document_kind not in (
      'tenancy_agreement', 'rent_receipt', 'payment_record', 'contribution_statement',
      'policy_document', 'premium_receipt', 'other'
    ) then
    raise exception 'A proof is a PDF, PNG or JPEG of 10 MB or less, of a listed kind.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
      and m.packs && array['owner', 'hr']::public.membership_role[]
  ) then
    raise exception 'Only an owner or HR can add proof files.' using errcode = '42501';
  end if;
  select d.* into v_decl
  from public.payroll_relief_declarations d
  where d.organisation_id = p_organisation_id and d.id = p_declaration_id;
  if v_decl.id is null then
    raise exception 'That declaration wasn''t found.' using errcode = 'P0002';
  end if;
  v_mime := case p_file_ext
    when 'pdf' then 'application/pdf' when 'png' then 'image/png' else 'image/jpeg'
  end;
  v_path := p_organisation_id::text || '/' || v_decl.worker_id::text || '/' || v_decl.id::text
    || '/' || p_proof_id::text || '.' || p_file_ext;
  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype'
  into v_size, v_type
  from storage.objects o
  where o.bucket_id = 'payroll-relief-proofs' and o.name = v_path;
  if not found or v_size is distinct from p_size_bytes::bigint or v_type is distinct from v_mime then
    raise exception 'The file didn''t arrive as chosen. Choose it again.' using errcode = '22023';
  end if;
  perform set_config('metalira.audit_channel', 'web', true);
  insert into public.payroll_relief_proofs (
    id, organisation_id, declaration_id, worker_id, document_kind, file_ext, mime_type,
    size_bytes, sha256, storage_path, checked_by
  )
  values (
    p_proof_id, p_organisation_id, v_decl.id, v_decl.worker_id, p_document_kind, p_file_ext,
    v_mime, p_size_bytes, p_sha256, v_path, p_actor
  );
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'payroll.relief_proof_checked', 'payroll_relief_declarations',
    v_decl.id, null,
    jsonb_build_object(
      'proof_id', p_proof_id, 'document_kind', p_document_kind, 'mime_type', v_mime,
      'size_bytes', p_size_bytes, 'sha256', p_sha256
    )
  );
  return p_proof_id;
end;
$function$;

-- record_statutory_receipt: packs, not kinds (same roles).
CREATE OR REPLACE FUNCTION private.record_statutory_receipt(p_organisation_id uuid, p_remittance_id uuid, p_receipt_id uuid, p_actor uuid, p_file_ext text, p_size_bytes integer, p_sha256 text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_path text;
  v_mime text;
  v_size bigint;
  v_type text;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server checks receipts.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_remittance_id is null or p_receipt_id is null
    or p_actor is null then
    raise exception 'Name the company, the remittance, the receipt and who uploaded it.'
      using errcode = '22023';
  end if;
  if p_file_ext is null or p_file_ext not in ('pdf', 'png', 'jpg')
    or p_size_bytes is null or p_size_bytes not between 1 and 10485760
    or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'A receipt is a PDF, PNG or JPEG of 10 MB or less.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
      and m.packs && array['owner', 'hr', 'finance']::public.membership_role[]
  ) then
    raise exception 'Only an owner, HR or Finance can record remittances.' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.statutory_remittances r
    where r.organisation_id = p_organisation_id and r.id = p_remittance_id
  ) then
    raise exception 'That remittance wasn''t found.' using errcode = 'P0002';
  end if;
  v_mime := case p_file_ext
    when 'pdf' then 'application/pdf' when 'png' then 'image/png' else 'image/jpeg'
  end;
  v_path := p_organisation_id::text || '/' || p_remittance_id::text || '/' || p_receipt_id::text
    || '.' || p_file_ext;
  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype'
  into v_size, v_type
  from storage.objects o
  where o.bucket_id = 'payroll-evidence' and o.name = v_path;
  if not found then
    raise exception 'The receipt didn''t arrive. Choose the file again.' using errcode = 'MLSR5';
  end if;
  if v_size is distinct from p_size_bytes::bigint or v_type is distinct from v_mime then
    raise exception 'The receipt doesn''t match the file chosen. Choose it again.'
      using errcode = 'MLSR5';
  end if;
  perform set_config('metalira.audit_channel', 'web', true);
  insert into public.statutory_receipts (
    id, organisation_id, remittance_id, file_ext, mime_type, size_bytes, sha256, storage_path,
    checked_by
  )
  values (
    p_receipt_id, p_organisation_id, p_remittance_id, p_file_ext, v_mime, p_size_bytes, p_sha256,
    v_path, p_actor
  );
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'payroll.remittance_receipt_checked', 'statutory_remittances',
    p_remittance_id, null,
    jsonb_build_object(
      'receipt_id', p_receipt_id, 'mime_type', v_mime, 'size_bytes', p_size_bytes,
      'sha256', p_sha256
    )
  );
  return p_receipt_id;
end;
$function$;

-- claim_billing_email: packs, not kinds (same roles).
CREATE OR REPLACE FUNCTION private.claim_billing_email(p_organisation_id uuid, p_invoice_id uuid, p_kind text, p_contact_ids uuid[], p_cc_invoice_email boolean, p_actor uuid, p_company_cap integer, p_client_cap integer, p_platform_cap integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_inv record;
  v_recipients integer;
  v_company integer;
  v_client integer;
  v_platform integer;
  v_refused text;
  v_id uuid;
  v_status text;
begin
  perform private.invoice_send_server_only();
  if p_company_cap is null or p_company_cap < 0 or p_client_cap is null or p_client_cap < 0
    or p_platform_cap is null or p_platform_cap < 0 then
    raise exception 'Caps must be zero or more.' using errcode = '22023';
  end if;
  if p_kind is null or p_kind not in ('invoice', 'credit_note', 'receipt', 'reminder') then
    raise exception 'Unknown email kind.' using errcode = '22023';
  end if;
  if p_contact_ids is null or cardinality(p_contact_ids) not between 1 and 10
    or p_cc_invoice_email is null then
    raise exception 'Send to 1 to 10 of the client''s contacts.' using errcode = 'MLINM';
  end if;
  if p_actor is null then
    if p_kind not in ('receipt', 'reminder') then
      raise exception 'A person sends invoices and credit notes.' using errcode = '42501';
    end if;
  elsif not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
      and m.packs && array['owner', 'finance']::public.membership_role[]
  ) then
    raise exception 'Only an owner or Finance sends invoices.' using errcode = '42501';
  end if;
  select i.lifecycle, i.client_id into v_inv
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  if v_inv.lifecycle is null then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_inv.lifecycle <> 'posted' then
    raise exception 'An invoice is sent once it is posted.' using errcode = 'MLINJ';
  end if;
  v_recipients := cardinality(p_contact_ids) + case when p_cc_invoice_email then 1 else 0 end;

  -- One claim at a time across every company, so no two sends pass a cap together.
  perform pg_advisory_xact_lock(hashtextextended('billing_email_cap', 0));
  select
    coalesce(sum(s.recipients) filter (where s.organisation_id = p_organisation_id), 0)::integer,
    coalesce(sum(s.recipients) filter (
      where s.organisation_id = p_organisation_id and s.client_id = v_inv.client_id), 0)::integer,
    coalesce(sum(s.recipients), 0)::integer
  into v_company, v_client, v_platform
  from public.invoice_sends s
  where s.created_at > now() - interval '24 hours'
    and (s.status = 'sent'
      -- A send left pending (a crash before its outcome was written) stops holding the caps
      -- after 15 minutes.
      or (s.status = 'pending' and s.created_at > now() - interval '15 minutes'));

  if p_kind = 'reminder' and exists (
    select 1 from public.invoice_sends s
    where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
      and s.kind = 'reminder' and s.status in ('pending', 'sent')
      and s.created_at > now() - interval '24 hours'
  ) then
    v_refused := 'invoice';
  elsif v_platform + v_recipients > p_platform_cap then
    v_refused := 'platform';
  elsif v_company + v_recipients > p_company_cap then
    v_refused := 'company';
  elsif v_client + v_recipients > p_client_cap then
    v_refused := 'client';
  end if;
  v_status := case when v_refused is null then 'pending' else 'refused_cap' end;

  insert into public.invoice_sends (
    organisation_id, invoice_id, client_id, kind, contact_ids, cc_invoice_email, recipients,
    status, refused_by, sent_by
  )
  values (
    p_organisation_id, p_invoice_id, v_inv.client_id, p_kind, p_contact_ids, p_cc_invoice_email,
    v_recipients, v_status, v_refused, p_actor
  )
  returning id into v_id;

  if v_refused is not null then
    insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
    values (
      p_organisation_id, p_actor, 'invoice.send_refused', 'invoices', p_invoice_id, null,
      jsonb_build_object(
        'send_id', v_id, 'kind', p_kind, 'refused_by', v_refused,
        'contact_ids', to_jsonb(p_contact_ids), 'cc_invoice_email', p_cc_invoice_email
      )
    );
  end if;
  return jsonb_build_object('send_id', v_id, 'status', v_status, 'refused_by', v_refused);
end;
$function$;

-- record_statement_import: packs, not kinds (same roles).
CREATE OR REPLACE FUNCTION private.record_statement_import(p_organisation_id uuid, p_account_id uuid, p_import_id uuid, p_actor uuid, p_file_ext text, p_size_bytes integer, p_sha256 text, p_format jsonb, p_summary jsonb, p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_last4 text;
  v_file_last4 text := nullif(p_summary ->> 'file_account_last4', '');
  v_path text;
  v_mime text;
  v_size bigint;
  v_type text;
  v_previous timestamptz;
  v_format_id uuid;
  v_format_name text := btrim(coalesce(p_format ->> 'name', ''));
  v_format_kind text := p_format ->> 'kind';
  v_template_id text := nullif(p_format ->> 'template_id', '');
  v_column_map jsonb := p_format -> 'column_map';
  v_opening text := nullif(p_summary ->> 'opening_balance_kobo', '');
  v_closing text := nullif(p_summary ->> 'closing_balance_kobo', '');
  v_refused_rows jsonb := coalesce(p_summary -> 'refused_rows', '[]'::jsonb);
  v_server_check text := nullif(p_summary ->> 'balance_check', '');
  v_failed_json jsonb := coalesce(p_summary -> 'balance_failed_rows', '[]'::jsonb);
  v_failed_rows integer[];
  v_refused_count integer;
  v_non_tx integer;
  v_stats record;
  v_check text;
  v_inserted integer;
  v_suspected integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server records statement imports.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_account_id is null or p_import_id is null
    or p_actor is null then
    raise exception 'Name the company, the account, the import and who imported it.'
      using errcode = '22023';
  end if;
  if p_file_ext is null or p_file_ext not in ('csv', 'xlsx')
    or p_size_bytes is null or p_size_bytes not between 1 and 10485760
    or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'A statement is a CSV or XLSX file of 10 MB or less.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
      and m.packs && array['owner', 'finance']::public.membership_role[]
  ) then
    raise exception 'Only the owner or Finance can import bank statements.' using errcode = '42501';
  end if;

  -- Imports into one account take turns, so two overlapping files can't both add a line.
  perform pg_advisory_xact_lock(hashtextextended('bank_statement_account:' || p_account_id::text, 0));
  v_last4 := private.statement_account_last4(p_organisation_id, p_account_id);
  if v_file_last4 is not null and (v_file_last4 !~ '^[0-9]{4}$' or v_file_last4 <> v_last4) then
    raise exception 'This statement is for another account (ending %). Choose the account ending % or the right file.',
      case when v_file_last4 ~ '^[0-9]{4}$' then v_file_last4 else '????' end, v_last4
      using errcode = 'MLBS2';
  end if;

  v_mime := case p_file_ext
    when 'csv' then 'text/csv'
    else 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  end;
  v_path := p_organisation_id::text || '/' || p_account_id::text || '/' || p_import_id::text
    || '.' || p_file_ext;
  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype'
  into v_size, v_type
  from storage.objects o
  where o.bucket_id = 'bank-statements' and o.name = v_path;
  if not found then
    raise exception 'The statement didn''t arrive. Choose the file again.' using errcode = 'MLBS3';
  end if;
  if v_size is distinct from p_size_bytes::bigint or v_type is distinct from v_mime then
    raise exception 'The statement doesn''t match the file chosen. Choose it again.'
      using errcode = 'MLBS3';
  end if;

  select i.created_at into v_previous
  from public.bank_statement_imports i
  where i.organisation_id = p_organisation_id and i.organisation_bank_account_id = p_account_id
    and i.sha256 = p_sha256;
  if found then
    raise exception 'This file was already imported on %. Nothing was added.',
      to_char(v_previous at time zone 'Africa/Lagos', 'FMDD Mon YYYY')
      using errcode = 'MLBS4';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'The file has no statement lines to import.' using errcode = 'MLBS5';
  end if;
  if jsonb_array_length(p_lines) > 20000 then
    raise exception 'A statement has at most 20,000 lines. Export a shorter period.'
      using errcode = 'MLBS5';
  end if;

  -- The format.
  if v_format_kind is null or v_format_kind not in ('generic', 'template')
    or (v_format_kind = 'template') <> (v_template_id is not null)
    or v_column_map is null or jsonb_typeof(v_column_map) <> 'object'
    or octet_length(v_column_map::text) > 8192
    or char_length(v_format_name) not between 1 and 80
    or v_format_name ~ '[\x01-\x1f\x7f-\x9f<>]' or v_format_name ~ '[0-9]{10}' then
    raise exception 'The statement''s format isn''t valid. Map the columns again.'
      using errcode = 'MLBS6';
  end if;

  -- The summary the server worked out.
  if (v_opening is null) <> (v_closing is null)
    or (v_opening is not null and (v_opening !~ '^-?[0-9]{1,15}$' or v_closing !~ '^-?[0-9]{1,15}$'))
    or jsonb_typeof(v_refused_rows) <> 'array' or jsonb_array_length(v_refused_rows) > 200
    or octet_length(v_refused_rows::text) > 65536
    or coalesce(p_summary ->> 'refused_count', '') !~ '^[0-9]{1,6}$'
    or coalesce(p_summary ->> 'non_transaction_count', '') !~ '^[0-9]{1,7}$'
    or (v_server_check is not null and v_server_check not in ('ok', 'failed', 'none'))
    or jsonb_typeof(v_failed_json) <> 'array' then
    raise exception 'The statement''s summary isn''t valid.' using errcode = 'MLBS6';
  end if;
  -- Only once it is known to be an array (OR doesn't promise to test the type first).
  if jsonb_array_length(v_failed_json) > 200 or exists (
    select 1 from jsonb_array_elements(v_failed_json) e
    where jsonb_typeof(e) <> 'number' or e::text !~ '^[1-9][0-9]{0,6}$'
  ) then
    raise exception 'The statement''s summary isn''t valid.' using errcode = 'MLBS6';
  end if;
  v_refused_count := (p_summary ->> 'refused_count')::integer;
  v_non_tx := (p_summary ->> 'non_transaction_count')::integer;
  select coalesce(array_agg(distinct e::text::integer order by e::text::integer), '{}')
  into v_failed_rows
  from jsonb_array_elements(v_failed_json) e;
  if v_refused_count < jsonb_array_length(v_refused_rows) or exists (
    select 1 from jsonb_array_elements(v_refused_rows) r
    where jsonb_typeof(r) <> 'object'
      or coalesce(r ->> 'row', '') !~ '^[0-9]{1,7}$'
      or char_length(coalesce(r ->> 'message', '')) not between 1 and 300
      or char_length(coalesce(r ->> 'column', '')) > 60
      or (r ->> 'message') ~ '[\x01-\x1f\x7f-\x9f<>]'
      or (r ->> 'message') ~ '[0-9]{10}' or coalesce(r ->> 'column', '') ~ '[0-9]{10}'
  ) then
    raise exception 'The statement''s refused rows aren''t valid.' using errcode = 'MLBS6';
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.statement_import', p_import_id::text, true);

  select f.id into v_format_id
  from public.statement_formats f
  where f.organisation_id = p_organisation_id and f.organisation_bank_account_id = p_account_id
    and f.kind = v_format_kind and f.template_id is not distinct from v_template_id
    and f.column_map = v_column_map
  order by f.created_at desc
  limit 1;
  if v_format_id is null then
    insert into public.statement_formats (
      organisation_id, organisation_bank_account_id, name, kind, template_id, column_map, created_by
    )
    values (
      p_organisation_id, p_account_id, v_format_name, v_format_kind, v_template_id, v_column_map,
      p_actor
    )
    returning id into v_format_id;
    insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
    values (
      p_organisation_id, p_actor, 'billing.statement_format_saved', 'statement_formats',
      v_format_id, null,
      jsonb_build_object(
        'account_id', p_account_id, 'name', v_format_name, 'kind', v_format_kind,
        'template_id', v_template_id
      )
    );
  end if;

  -- Counts and totals over every line read; skipped and suspected against earlier imports.
  with given as (
    select g.* from private.statement_lines_from_json(p_account_id, p_lines) g
  ), flagged as (
    select g.*,
           exists (
             select 1 from public.bank_statement_lines l
             where l.organisation_id = p_organisation_id
               and l.organisation_bank_account_id = p_account_id
               and (l.line_hash = g.line_hash
               or (g.part <> 'whole' and l.part = 'whole' and l.line_hash = g.row_hash))
           ) as skipped,
           exists (
             select 1 from public.bank_statement_lines l
             where l.organisation_id = p_organisation_id
               and l.organisation_bank_account_id = p_account_id
               and l.value_date = g.value_date and l.amount_kobo = g.amount_kobo
               and l.direction = g.direction
               and private.statement_narrations_alike(l.narration, g.narration)
           ) as lookalike
    from given g
  )
  select count(*)::integer as lines_read,
         count(*) filter (where f.direction = 'credit')::integer as credit_count,
         coalesce(sum(f.amount_kobo) filter (where f.direction = 'credit'), 0)::bigint as credit_total,
         count(*) filter (where f.direction = 'debit')::integer as debit_count,
         coalesce(sum(f.amount_kobo) filter (where f.direction = 'debit'), 0)::bigint as debit_total,
         count(*) filter (where f.skipped)::integer as skipped_count,
         count(*) filter (where not f.skipped and f.lookalike)::integer as suspected_count,
         min(f.value_date) as period_from,
         max(f.value_date) as period_to
  into v_stats
  from flagged f;

  -- The database's check, made worse (never better) by the server's per-row check.
  v_check := case
    when v_opening is null then
      case when v_server_check = 'failed' or cardinality(v_failed_rows) > 0 then 'failed'
        else 'none' end
    when v_opening::bigint + v_stats.credit_total - v_stats.debit_total = v_closing::bigint
      and coalesce(v_server_check, 'ok') <> 'failed'
      and cardinality(v_failed_rows) = 0 then 'ok'
    else 'failed'
  end;

  insert into public.bank_statement_imports (
    id, organisation_id, organisation_bank_account_id, format_id, file_path, file_ext, size_bytes,
    sha256, status, period_from, period_to, lines_read, credit_count, credit_total_kobo,
    debit_count, debit_total_kobo, inserted_count, skipped_count, suspected_count, refused_count,
    refused_rows, non_transaction_count, opening_balance_kobo, closing_balance_kobo,
    balance_check, balance_failed_rows, imported_by
  )
  values (
    p_import_id, p_organisation_id, p_account_id, v_format_id, v_path, p_file_ext, p_size_bytes,
    p_sha256, 'done', v_stats.period_from, v_stats.period_to, v_stats.lines_read,
    v_stats.credit_count, v_stats.credit_total, v_stats.debit_count, v_stats.debit_total,
    v_stats.lines_read - v_stats.skipped_count, v_stats.skipped_count, v_stats.suspected_count,
    v_refused_count, v_refused_rows, v_non_tx, v_opening::bigint, v_closing::bigint, v_check,
    v_failed_rows, p_actor
  );

  -- The line rows: new ones only, lookalikes of earlier imports' lines held for review.
  with given as (
    select g.* from private.statement_lines_from_json(p_account_id, p_lines) g
  ), fresh as (
    select g.* from given g
    where not exists (
      select 1 from public.bank_statement_lines l
      where l.organisation_id = p_organisation_id
        and l.organisation_bank_account_id = p_account_id
        and (l.line_hash = g.line_hash
               or (g.part <> 'whole' and l.part = 'whole' and l.line_hash = g.row_hash))
    )
  )
  insert into public.bank_statement_lines (
    organisation_id, import_id, organisation_bank_account_id, "position", part, kind, value_date,
    narration, direction, amount_kobo, balance_kobo, bank_reference, occurrence, line_hash,
    status, duplicate_of_line_id
  )
  select p_organisation_id, p_import_id, p_account_id, f."position", f.part, f.kind, f.value_date,
         f.narration, f.direction, f.amount_kobo, f.balance_kobo, f.bank_reference, f.occurrence,
         f.line_hash,
         case when d.id is null then 'new' else 'suspected_duplicate' end, d.id
  from fresh f
  left join lateral (
    select l.id
    from public.bank_statement_lines l
    where l.organisation_id = p_organisation_id
      and l.organisation_bank_account_id = p_account_id
      and l.import_id <> p_import_id
      and l.value_date = f.value_date and l.amount_kobo = f.amount_kobo
      and l.direction = f.direction
      and private.statement_narrations_alike(l.narration, f.narration)
    order by l.created_at, l."position", l.part
    limit 1
  ) d on true
  order by f."position", f.part desc;
  get diagnostics v_inserted = row_count;

  select count(*)::integer into v_suspected
  from public.bank_statement_lines l
  where l.organisation_id = p_organisation_id and l.import_id = p_import_id
    and l.status = 'suspected_duplicate';

  if v_inserted <> v_stats.lines_read - v_stats.skipped_count
    or v_suspected <> v_stats.suspected_count then
    raise exception 'The statement''s lines didn''t add up. Nothing was imported.' using errcode = 'MLBS6';
  end if;
  perform set_config('metalira.statement_import', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'billing.statement_imported', 'bank_statement_imports',
    p_import_id, null,
    jsonb_build_object(
      'account_id', p_account_id, 'format_id', v_format_id, 'file_ext', p_file_ext,
      'size_bytes', p_size_bytes, 'sha256', p_sha256,
      'period_from', v_stats.period_from, 'period_to', v_stats.period_to,
      'lines_read', v_stats.lines_read, 'credit_count', v_stats.credit_count,
      'credit_total_kobo', v_stats.credit_total::text, 'debit_count', v_stats.debit_count,
      'debit_total_kobo', v_stats.debit_total::text, 'inserted', v_inserted,
      'skipped', v_stats.skipped_count, 'suspected', v_suspected,
      'refused', v_refused_count, 'balance_check', v_check,
      'balance_failed_rows', cardinality(v_failed_rows)
    )
  );

  return jsonb_build_object(
    'import_id', p_import_id,
    'format_id', v_format_id,
    'lines_read', v_stats.lines_read,
    'inserted', v_inserted,
    'skipped', v_stats.skipped_count,
    'suspected', v_suspected,
    'balance_check', v_check
  );
end;
$function$;

-- lira_card_issue: packs, not kinds (same roles).
CREATE OR REPLACE FUNCTION private.lira_card_issue(p_organisation_id uuid, p_user_id uuid, p_capability text, p_input jsonb, p_input_sha256 text, p_token_sha256 text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_enabled boolean;
  v_id uuid;
begin
  if p_organisation_id is null or p_user_id is null then
    raise exception 'Check the card.' using errcode = '22023';
  end if;
  if p_capability is null or p_capability !~ '^[a-z_]{1,40}(\.[a-z_]{1,40}){1,3}$' then
    raise exception 'Check the capability.' using errcode = '22023';
  end if;
  if p_input is null or jsonb_typeof(p_input) <> 'object' or octet_length(p_input::text) > 16000 then
    raise exception 'Check the card input.' using errcode = '22023';
  end if;
  if p_input_sha256 is null or p_input_sha256 !~ '^[0-9a-f]{64}$'
    or p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the card hashes.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_user_id
      and m.packs && private.manager_packs()
  ) then
    raise exception 'Only a manager of this company can use Lira.' using errcode = '42501';
  end if;
  select o.lira_enabled into v_enabled from public.organisations o where o.id = p_organisation_id;
  if not coalesce(v_enabled, false) then
    raise exception 'Lira is off for your company.' using errcode = 'MLLC4';
  end if;

  -- Keep a day of cards per company, no more.
  delete from private.lira_cards c
  where c.organisation_id = p_organisation_id and c.created_at < now() - interval '1 day';

  insert into private.lira_cards (
    organisation_id, user_id, capability, input, input_sha256, token_sha256, expires_at
  )
  values (
    p_organisation_id, p_user_id, p_capability, p_input, p_input_sha256, p_token_sha256,
    now() + interval '10 minutes'
  )
  returning id into v_id;
  return v_id;
end;
$function$;

-- lira_card_take: packs, not kinds (same roles). It also keeps slice lira-sup-1's check that the
-- card is a manager's (lira_cards.audience), read through to_jsonb so this definition is right
-- whichever of the two migrations lands first: without the column every card is a manager's.
CREATE OR REPLACE FUNCTION private.lira_card_take(p_card_id uuid, p_organisation_id uuid, p_user_id uuid, p_token_sha256 text, p_arm_sha256 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_card private.lira_cards%rowtype;
  v_enabled boolean;
begin
  if p_card_id is null or p_organisation_id is null or p_user_id is null
    or p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$'
    or p_arm_sha256 is null or p_arm_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the card.' using errcode = '22023';
  end if;

  select * into v_card from private.lira_cards c where c.id = p_card_id for update;
  -- One answer for every mismatch, so a probe learns nothing about other people's cards.
  if not found
    or coalesce(to_jsonb(v_card) ->> 'audience', 'manager') <> 'manager'
    or v_card.organisation_id <> p_organisation_id
    or v_card.user_id <> p_user_id
    or v_card.token_sha256 <> p_token_sha256 then
    raise exception 'That card wasn''t found.' using errcode = 'MLLC1';
  end if;
  if v_card.confirmed_at is not null then
    raise exception 'That card was already used.' using errcode = 'MLLC3';
  end if;
  if v_card.expires_at <= now() then
    raise exception 'That card has expired.' using errcode = 'MLLC2';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_user_id
      and m.packs && private.manager_packs()
  ) then
    raise exception 'Only a manager of this company can use Lira.' using errcode = '42501';
  end if;
  select o.lira_enabled into v_enabled from public.organisations o where o.id = p_organisation_id;
  if not coalesce(v_enabled, false) then
    raise exception 'Lira is off for your company.' using errcode = 'MLLC4';
  end if;

  update private.lira_cards c
  set confirmed_at = now(),
      arm_sha256 = p_arm_sha256,
      armed_until = now() + interval '5 minutes'
  where c.id = p_card_id;

  return jsonb_build_object(
    'capability', v_card.capability,
    'input', v_card.input,
    'input_sha256', v_card.input_sha256
  );
end;
$function$;

-- From 20261203130000_solo_bank_change.sql (latest definition): the requester still manages the
-- account by pack.
CREATE OR REPLACE FUNCTION private.organisation_bank_accounts_before_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := private.session_uid();
  v_approver boolean;
  v_blocker text;
  v_token_user uuid;
begin
  if auth.uid() is not null and v_actor is null then
    raise exception 'Sign in again to change the company bank account.' using errcode = '42501';
  end if;
  if (
    new.id, new.organisation_id, new.requested_by, new.bank_name, new.account_name,
    new.bank_account_enc, new.bank_account_last4, new.reason, new.single_approver, new.created_at
  ) is distinct from (
    old.id, old.organisation_id, old.requested_by, old.bank_name, old.account_name,
    old.bank_account_enc, old.bank_account_last4, old.reason, old.single_approver, old.created_at
  ) then
    raise exception 'A bank account request can''t be edited. Reject it and raise a new one.'
      using errcode = 'MLOB4';
  end if;

  if new.status = old.status then
    -- The only change without a status move: marking the email that fits the status as sent,
    -- once (waiting: requested; on hold: approved; in use: applied). Nothing else may change.
    if (
        new.approved_by, new.rejected_by, new.cancelled_by, new.decided_at, new.decision_note,
        new.applies_after, new.activated_at, new.retired_at, new.cancelled_at, new.solo_change,
        new.new_approver_hold
      ) is not distinct from (
        old.approved_by, old.rejected_by, old.cancelled_by, old.decided_at, old.decision_note,
        old.applies_after, old.activated_at, old.retired_at, old.cancelled_at, old.solo_change,
        old.new_approver_hold
      )
      and (
        (old.status = 'pending'
          and old.requested_notified_at is null and new.requested_notified_at is not null
          and (new.approved_notified_at, new.applied_notified_at)
            is not distinct from (old.approved_notified_at, old.applied_notified_at))
        or (old.status = 'approved'
          and old.approved_notified_at is null and new.approved_notified_at is not null
          and (new.requested_notified_at, new.applied_notified_at)
            is not distinct from (old.requested_notified_at, old.applied_notified_at)
          -- FP.3 (security review M2; re-review L-2): a held change's email counts only when it
          -- went at least 24 hours before the hold ends, so the owners always have a day to use
          -- the cancel link. Later, it stays out of force (section 10a) until an approver stops it.
          and (not (old.solo_change or old.new_approver_hold)
            or clock_timestamp() <= old.applies_after - interval '24 hours'))
        or (old.status in ('active', 'retired')
          and old.applied_notified_at is null and new.applied_notified_at is not null
          and (new.requested_notified_at, new.approved_notified_at)
            is not distinct from (old.requested_notified_at, old.approved_notified_at))
      ) then
      return new;
    end if;
    raise exception 'This request has already been decided.' using errcode = 'MLOB4';
  end if;

  -- From here the status moves. Everything but the note is set here, never by the caller.
  new.approved_by := old.approved_by;
  new.rejected_by := old.rejected_by;
  new.cancelled_by := old.cancelled_by;
  new.decided_at := old.decided_at;
  new.applies_after := old.applies_after;
  new.activated_at := old.activated_at;
  new.retired_at := old.retired_at;
  new.cancelled_at := old.cancelled_at;
  new.requested_notified_at := old.requested_notified_at;
  new.approved_notified_at := old.approved_notified_at;
  new.applied_notified_at := old.applied_notified_at;
  -- FP.3: only the branches below change them.
  new.solo_change := old.solo_change;
  new.new_approver_hold := old.new_approver_hold;

  v_approver := v_actor is not null
    and private.has_role(old.organisation_id, array['owner', 'finance']);

  if old.status = 'pending' and new.status in ('approved', 'rejected') then
    if not v_approver then
      raise exception 'Only an owner or finance can approve or reject a company bank account.'
        using errcode = '42501';
    end if;
    if v_actor = old.requested_by then
      -- FP.3: the requester confirming their own request alone. Open only to an owner who is
      -- the company's only approver, under the organisation row lock (a second approver joining
      -- at the same moment waits, then moves it back to pending; see section 5).
      if new.status = 'approved' then
        perform 1 from public.organisations o where o.id = old.organisation_id for update;
        v_blocker := private.solo_bank_change_blocker(old.organisation_id, v_actor);
      end if;
      if new.status <> 'approved' or v_blocker in ('not_owner', 'other_approver') then
        raise exception 'You raised this request, so someone else must approve or reject it.'
          using errcode = 'MLOB1';
      end if;
      if v_blocker is not null then
        raise exception '%', case v_blocker
            when 'no_account' then 'The company has no account in use yet, so this needs a second approver.'
            when 'too_new' then 'You joined this company less than 7 days ago, so you can''t change its bank account alone yet.'
            when 'email_changed' then 'Your sign-in email was changed in the last 14 days, so you can''t change the bank account alone yet.'
            when 'recent_solo_change' then 'The bank account was changed alone in the last 30 days. Wait, or add a second owner or finance user to approve it.'
            when 'approver_left' then 'An owner or finance user was removed or given another role in the last 30 days, so this needs a second approver for now.'
            when 'recent_recovery' then 'Your password was reset or changed, or you signed in with an emailed link, in the last 14 days, so you can''t change the bank account alone yet.'
            when 'cancelled_by_link' then 'A change was cancelled from the emailed link in the last 30 days, so this needs a second approver for now.'
            else 'You can''t change the bank account alone right now.'
          end
          using errcode = 'MLOS2';
      end if;
      if not private.fresh_password_sign_in(interval '5 minutes') then
        raise exception 'Sign in again (enter your password) to confirm a change on your own.'
          using errcode = 'MLOS1';
      end if;
      new.solo_change := true;
      new.decided_at := now();
      new.applies_after := new.decided_at + interval '7 days';
      new.decision_note := coalesce(new.decision_note, old.decision_note);
      return new;
    end if;
    -- A request from someone who has since left, or no longer raises requests, can only be
    -- rejected (as for owner changes, MLOW5).
    if new.status = 'approved' and not exists (
      select 1
      from public.memberships m
      where m.organisation_id = old.organisation_id
        and m.user_id = old.requested_by
        and m.packs && array['owner', 'admin', 'finance']::public.membership_role[]
    ) then
      raise exception 'The person who raised this request no longer manages the company bank account. Reject it.'
        using errcode = 'MLOB5';
    end if;
    new.decided_at := now();
    if new.status = 'approved' then
      new.approved_by := v_actor;
      -- FP.3 (owner decision, 3 Dec 2026; money review L1): when the approver OR the requester
      -- joined the company less than 7 days ago, the change gets the solo path's safeguards
      -- (7-day hold, cancel link and reminder to every owner). Someone who took over an owner's
      -- sign-in can invite an accomplice who either approves the owner's request or raises one
      -- the owner approves; neither gets the 72-hour hold. Read from the membership rows, never
      -- from the caller. A requester who has left can't have a request approved (MLOB5 above).
      -- Security re-review M-A: the approver counts from when they became an owner or finance
      -- user (approver_since), so promoting a long-standing member doesn't skip the hold; the
      -- requester from when they joined.
      if exists (
        select 1
        from public.memberships m
        where m.organisation_id = old.organisation_id
          and (
            (m.user_id = v_actor
              and coalesce(m.approver_since, m.created_at) > clock_timestamp() - interval '7 days')
            or (m.user_id = old.requested_by
              and m.created_at > clock_timestamp() - interval '7 days')
          )
      ) then
        new.new_approver_hold := true;
        new.applies_after := new.decided_at + interval '7 days';
      else
        new.applies_after := new.decided_at + interval '72 hours';
      end if;
    else
      new.rejected_by := v_actor;
    end if;

  elsif old.status = 'pending' and new.status = 'cancelled' then
    if v_actor is null or v_actor <> old.requested_by then
      raise exception 'Only the person who raised this request can withdraw it. Reject it instead.'
        using errcode = '42501';
    end if;
    new.cancelled_by := v_actor;
    new.cancelled_at := now();
    new.decision_note := old.decision_note;

  elsif old.status = 'approved' and new.status = 'cancelled' then
    -- FP.3: the clock, not the transaction's start, so a cancel that began just before the hold
    -- ended can't commit after an invoice already printed the new account (post_invoice locks
    -- these rows and reads the clock too).
    -- FP.3 (security review M2): a held change whose email never went is not in force, so an
    -- owner or finance user may still stop it in the app after its hold.
    if clock_timestamp() >= old.applies_after and not (
      v_actor is not null
      and (old.solo_change or old.new_approver_hold)
      and old.approved_notified_at is null
    ) then
      raise exception 'The hold has ended, so this account is in use. Raise a new change instead.'
        using errcode = 'MLOB3';
    end if;
    if v_actor is null then
      -- FP.3: the cancel link, used inside private.cancel_solo_bank_change_by_token (it marks the
      -- token used in this transaction, first, and names it). Without that token, for this
      -- change and this hold, there is nobody to act.
      select t.user_id into v_token_user
      from private.solo_bank_cancel_tokens t
      where t.id = nullif(current_setting('metalira.solo_cancel_token', true), '')::uuid
        and t.account_id = old.id
        and t.expires_at = old.applies_after
        and t.used_at is not null;
      if not (old.solo_change or old.new_approver_hold) or v_token_user is null then
        raise exception 'Only an owner or finance can stop an approved bank account change.'
          using errcode = '42501';
      end if;
      new.cancelled_by := v_token_user;
    else
      if not v_approver then
        raise exception 'Only an owner or finance can stop an approved bank account change.'
          using errcode = '42501';
      end if;
      new.cancelled_by := v_actor;
    end if;
    new.cancelled_at := now();
    -- The approver's note stays; a note given when stopping is used only when there was none
    -- (the row audit keeps both).
    new.decision_note := coalesce(old.decision_note, new.decision_note);

  elsif old.status = 'approved' and new.status = 'pending' then
    -- FP.3: a solo change goes back to waiting for a second person once one exists, during the
    -- hold only (after it, the account is already in force for invoices).
    if not old.solo_change then
      raise exception 'This request has already been decided.' using errcode = 'MLOB4';
    end if;
    -- The clock, not the transaction's start (money review M1): a revert that waited on
    -- post_invoice's lock past the end of the hold must not send back an account an invoice
    -- has just printed.
    if clock_timestamp() >= old.applies_after then
      raise exception 'The hold has ended, so this account is in use.' using errcode = 'MLOB3';
    end if;
    if private.company_bank_approver_count(old.organisation_id) < 2 then
      raise exception 'A change made alone goes back to waiting only when a second owner or finance user joins.'
        using errcode = 'MLOB4';
    end if;
    new.solo_change := false;
    new.decided_at := null;
    new.applies_after := null;
    -- Announce it again, now to the new approver.
    new.requested_notified_at := null;
    new.approved_notified_at := null;
    new.decision_note := old.decision_note;

  elsif old.status = 'approved' and new.status = 'active' then
    if now() < old.applies_after then
      raise exception 'This account is still on hold.' using errcode = 'MLOB3';
    end if;
    -- FP.3 (security review M2): never without the email that carried the cancel link.
    if (old.solo_change or old.new_approver_hold) and old.approved_notified_at is null then
      raise exception 'The email about this change wasn''t sent, so it can''t take effect. Stop it and raise it again.'
        using errcode = 'MLOB3';
    end if;
    new.activated_at := now();
    new.decision_note := old.decision_note;

  elsif old.status = 'active' and new.status = 'retired' then
    -- An account is retired only by the one that replaces it: an approved account of the same
    -- company whose hold has ended (private.apply_due_org_bank_accounts retires, then activates).
    if not exists (
      select 1
      from public.organisation_bank_accounts a
      where a.organisation_id = old.organisation_id
        and a.status = 'approved'
        and a.applies_after <= now()
        and not ((a.solo_change or a.new_approver_hold) and a.approved_notified_at is null)
    ) then
      raise exception 'An account is retired only when an approved account replaces it.'
        using errcode = 'MLOB4';
    end if;
    new.retired_at := now();
    new.decision_note := old.decision_note;

  else
    raise exception 'This request has already been decided.' using errcode = 'MLOB4';
  end if;

  return new;
end;
$function$;

-- Owner, super admin or the finance pack (a finance pack with the payroll area hidden counts too).
CREATE OR REPLACE FUNCTION private.company_bank_approver_count(p_organisation_id uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select count(distinct m.user_id)::integer
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.packs && private.company_bank_approver_packs()
$function$;

-- "Am I the owner" stays strict (role = owner); any other owner, super admin or finance pack closes
-- the path.
CREATE OR REPLACE FUNCTION private.solo_bank_change_blocker(p_organisation_id uuid, p_user_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_joined timestamptz;
begin
  -- Security re-review M-A: counted from when they became an owner, not when they joined.
  select coalesce(m.approver_since, m.created_at) into v_joined
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = p_user_id
    and m.role::text = 'owner';
  if not found then
    return 'not_owner';
  end if;
  if exists (
    select 1
    from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id <> p_user_id
      and m.packs && private.company_bank_approver_packs()
  ) then
    return 'other_approver';
  end if;
  -- Security review H2: removing or demoting the other approver must not open the path at once
  -- (a hijacked owner account could remove the finance user, then change the account alone).
  if exists (
    select 1
    from private.company_bank_approver_departures d
    where d.organisation_id = p_organisation_id
      and d.departed_at > now() - interval '30 days'
  ) then
    return 'approver_left';
  end if;
  if not exists (
    select 1 from private.org_bank_account_in_force(p_organisation_id, now())
  ) then
    return 'no_account';
  end if;
  if v_joined > now() - interval '7 days' then
    return 'too_new';
  end if;
  if exists (
    select 1
    from auth.users u
    where u.id = p_user_id
      and u.email_change_sent_at is not null
      and u.email_change_sent_at > now() - interval '14 days'
  ) then
    return 'email_changed';
  end if;
  -- Security review H1: someone who reached the mailbox can reset the password through an
  -- emailed link, then sign in with it. Any recovery or sign-in link in the last 14 days, or a
  -- password chosen from one, closes the path.
  if private.solo_recent_recovery(p_user_id) then
    return 'recent_recovery';
  end if;
  -- Security review M1 (second pass): a change stopped from an emailed cancel link means
  -- someone else may hold the sign-in, so the path stays closed for 30 days after.
  if exists (
    select 1
    from private.solo_bank_cancel_tokens t
    where t.organisation_id = p_organisation_id
      and t.used_at is not null
      and t.used_at > now() - interval '30 days'
  ) then
    return 'cancelled_by_link';
  end if;
  if exists (
    select 1
    from public.organisation_bank_accounts a
    where a.organisation_id = p_organisation_id
      and a.solo_change
      and a.status in ('approved', 'active', 'retired')
      and a.decided_at > now() - interval '30 days'
  ) then
    return 'recent_solo_change';
  end if;
  return null;
end;
$function$;

-- Packs gained, not a kind.
CREATE OR REPLACE FUNCTION private.memberships_set_approver_since()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  -- CR.1: from the packs (set first, by memberships_packs). Stamped when the member gains an
  -- approver pack, kept while they hold any of them.
  -- (Not a definer: the list is written out, as private.company_bank_approver_packs() says.)
  if not (new.packs && array['owner', 'super_admin', 'finance']::public.membership_role[]) then
    new.approver_since := null;
  elsif tg_op = 'INSERT' then
    new.approver_since := new.created_at;
  elsif old.packs && array['owner', 'super_admin', 'finance']::public.membership_role[] then
    new.approver_since := old.approver_since;
  else
    new.approver_since := clock_timestamp();
  end if;
  return new;
end;
$function$;

-- Packs lost, not a kind. old_role keeps the kind; old_packs records what they held.
CREATE OR REPLACE FUNCTION private.memberships_record_approver_departure()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_new text := case when tg_op = 'UPDATE' then new.role::text end;
begin
  -- CR.1: a departure is losing every one of the approver packs (owner, super_admin, finance).
  if not (old.packs && private.company_bank_approver_packs()) then
    return null;
  end if;
  -- Still an approver, as the same person in the same company: nobody left.
  if tg_op = 'UPDATE' and new.packs && private.company_bank_approver_packs()
    and new.user_id = old.user_id and new.organisation_id = old.organisation_id then
    return null;
  end if;
  insert into private.company_bank_approver_departures (
    organisation_id, user_id, old_role, new_role, approvers_left, old_packs
  )
  values (
    old.organisation_id, old.user_id, old.role::text, v_new,
    (select count(distinct m.user_id)::integer
     from public.memberships m
     where m.organisation_id = old.organisation_id
       and m.packs && private.company_bank_approver_packs()),
    old.packs::text[]
  );
  return null;
end;
$function$;

-- A second approver by pack sends a held solo change back to two-person approval.
CREATE OR REPLACE FUNCTION private.memberships_solo_bank_revert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not (new.packs && private.company_bank_approver_packs()) then
    return null;
  end if;
  perform 1 from public.organisations o where o.id = new.organisation_id for update;
  if private.company_bank_approver_count(new.organisation_id) < 2 then
    return null;
  end if;
  update public.organisation_bank_accounts a
  set status = 'pending'
  where a.organisation_id = new.organisation_id
    and a.status = 'approved'
    and a.solo_change
    -- The clock (money review M1): re-read after waiting on a row lock.
    and a.applies_after > clock_timestamp();
  return null;
end;
$function$;

-- ---------------------------------------------------------------------------------------------
-- 6. The team list: every manager by pack, with the custom role's id, name and the packs.
--    Dropped and recreated (new columns), with the same grants.
-- ---------------------------------------------------------------------------------------------

drop function public.team_members(uuid);
drop function private.team_members_impl(uuid);

create function private.team_members_impl(p_organisation_id uuid)
returns table (
  membership_id uuid,
  user_id uuid,
  role public.membership_role,
  full_name text,
  email text,
  joined_at timestamptz,
  custom_role_id uuid,
  role_name text,
  packs public.membership_role[]
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_team_manager(p_organisation_id, false);
  return query
    select m.id, m.user_id, m.role, p.full_name, lower(u.email)::text, m.created_at,
      m.custom_role_id, r.name, m.packs
    from public.memberships m
    join auth.users u on u.id = m.user_id
    left join public.profiles p on p.user_id = m.user_id
    left join public.custom_roles r
      on r.organisation_id = m.organisation_id and r.id = m.custom_role_id
    where m.organisation_id = p_organisation_id
      and m.packs && private.manager_packs()
    order by m.created_at, m.id;
end;
$$;

create function public.team_members(p_organisation_id uuid)
returns table (
  membership_id uuid,
  user_id uuid,
  role public.membership_role,
  full_name text,
  email text,
  joined_at timestamptz,
  custom_role_id uuid,
  role_name text,
  packs public.membership_role[]
)
language sql
set search_path = ''
as $$
  select * from private.team_members_impl(p_organisation_id)
$$;

revoke all on function private.team_members_impl(uuid) from public, anon;
revoke all on function public.team_members(uuid) from public, anon;
grant execute on function private.team_members_impl(uuid) to authenticated;
grant execute on function public.team_members(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 9. The secret key never makes or changes a super admin; owner-only checks name the owner
-- ---------------------------------------------------------------------------------------------

-- Was 20261118120000_owners.sql: the secret key can't write owners, nor (default pending the
-- owner, docs/ROLES.md) super admins. The definer functions that grant either (invite accept,
-- role change, owner changes, create_organisation) run as their owner, never as service_role,
-- so they pass; the secret key calling them has no auth.uid() and is refused there.
CREATE OR REPLACE FUNCTION private.memberships_owner_not_service_role()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if current_user = 'service_role' and (
    (tg_op in ('INSERT', 'UPDATE') and new.role::text in ('owner', 'super_admin'))
    or (tg_op in ('UPDATE', 'DELETE') and old.role::text in ('owner', 'super_admin'))
  ) then
    raise exception 'owners and super admins change only through the team and owner screens, never with the secret key'
      using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$function$;

-- Was 20261118120000_owners.sql: no worker sign-in is an owner, nor a super admin.
CREATE OR REPLACE FUNCTION private.memberships_owner_not_worker()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.role::text in ('owner', 'super_admin')
    and (new.worker_id is not null or private.is_worker_login(new.user_id)) then
    raise exception 'a worker can''t be an owner or a super admin' using errcode = 'MLOW3';
  end if;
  return new;
end;
$function$;

-- Owner-only checks read the strict owner (private.is_owner), not has_role(org, array['owner']),
-- so the intent is plain (review L3). Each from its latest definition; nothing else changes.
CREATE OR REPLACE FUNCTION private.set_company_lira(p_organisation_id uuid, p_enabled boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_before boolean;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.is_owner(p_organisation_id) then
    raise exception 'Only an owner can turn Lira on or off.' using errcode = '42501';
  end if;
  if p_enabled is null then
    raise exception 'Choose on or off.' using errcode = '22023';
  end if;

  select o.lira_enabled into v_before
  from public.organisations o
  where o.id = p_organisation_id
  for update;

  if v_before = p_enabled then
    return jsonb_build_object('lira_enabled', p_enabled, 'changed', false);
  end if;

  update public.organisations o set lira_enabled = p_enabled where o.id = p_organisation_id;

  perform private.log_audit_impl(
    p_organisation_id, 'company.lira_changed', 'organisations', p_organisation_id,
    jsonb_build_object('lira_enabled', v_before), jsonb_build_object('lira_enabled', p_enabled),
    null
  );
  return jsonb_build_object('lira_enabled', p_enabled, 'changed', true);
end;
$function$;

CREATE OR REPLACE FUNCTION private.assert_team_manager(org uuid, needs_owner boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is null then
    raise exception 'sign in to manage your team' using errcode = '42501';
  end if;
  perform 1
  from public.memberships m
  where m.organisation_id = org
    and m.user_id = auth.uid()
  for share;
  if org is null or not private.has_role(org, array['owner', 'admin']) then
    raise exception 'only an owner or an admin can manage the team' using errcode = '42501';
  end if;
  if needs_owner and not private.is_owner(org) then
    raise exception 'only an owner can give, change or remove the admin, finance or HR role, or change an owner'
      using errcode = '42501';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION private.approve_self_onboarding(p_organisation_id uuid, p_invite_id uuid, p_worker jsonb, p_pay_rate jsonb, p_bank_account_enc bytea, p_nhf_id uuid, p_nhf_enc bytea)
 RETURNS TABLE(worker_id uuid, membership_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.onboarding_assert_staff(p_organisation_id);
  inv public.onboarding_invites%rowtype;
  v_worker uuid;
  v_membership uuid;
  v_login text;
  v_email text;
  v_confirmed timestamptz;
  v_supervisor boolean;
begin
  select * into inv
  from public.onboarding_invites i
  where i.organisation_id = p_organisation_id and i.id = p_invite_id
  for update;
  if not found then
    raise exception 'That invite wasn''t found.' using errcode = 'P0002';
  end if;
  if inv.status <> 'submitted' then
    raise exception 'Only details that were sent and not yet decided can be approved.'
      using errcode = 'MLSO6';
  end if;

  -- The membership, with the invite's role.
  -- Security review H1, checked again here: the approver may not be who sent the invite.
  if private.onboarding_is_manager_role(inv.role)
    and not private.is_owner(p_organisation_id) then
    raise exception 'Only the owner can approve a manager.' using errcode = '42501';
  end if;

  if private.onboarding_is_manager_role(inv.role) then
    -- Security review L3: still the invited, confirmed address and no worker's sign-in.
    select u.raw_app_meta_data ->> 'login', lower(u.email), u.email_confirmed_at
    into v_login, v_email, v_confirmed
    from auth.users u where u.id = inv.user_id;
    if inv.user_id is null or not found or v_login = 'worker'
      or v_email is distinct from inv.email or v_confirmed is null then
      raise exception 'This person''s account is no longer valid. Cancel the invite and send a new one.'
        using errcode = 'MLSO7';
    end if;
    if exists (
      select 1 from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = inv.user_id
    ) then
      raise exception 'This person is already a member of your company.' using errcode = 'MLSO1';
    end if;
    insert into public.memberships (organisation_id, user_id, role, created_by)
    values (p_organisation_id, inv.user_id, inv.role::public.membership_role, v_uid)
    returning id into v_membership;
  end if;

  -- The worker, when the role pays them through payroll.
  if inv.on_payroll then
    if p_worker is null or jsonb_typeof(p_worker) <> 'object'
      or nullif(p_worker ->> 'id', '') is null then
      raise exception 'Give the employee''s start date and employment type.' using errcode = '22023';
    end if;
    if (inv.nin_enc is null) <> (nullif(p_worker ->> 'nin_enc', '') is null)
      or (inv.rsa_pin_enc is null) <> (nullif(p_worker ->> 'rsa_pin_enc', '') is null)
      or (inv.bank_account_enc is null) <> (p_bank_account_enc is null)
      -- Security review L1: the number re-encrypted is the one the invitee sent.
      or (inv.bank_account_enc is not null
        and (p_worker ->> 'bank_account_digest') is distinct from inv.bank_account_digest)
      or (inv.nhf_number_enc is null) <> (p_nhf_enc is null)
      or (p_nhf_enc is null) <> (p_nhf_id is null) then
      raise exception 'The personal numbers sent don''t match the details. Reload and try again.'
        using errcode = '22023';
    end if;
    v_supervisor := exists (
      select 1 from public.workers w
      where w.organisation_id = p_organisation_id and w.status = 'active' and w.phone = inv.phone
    );
    v_worker := public.create_worker(
      jsonb_build_object(
        'id', p_worker ->> 'id',
        'organisation_id', p_organisation_id,
        'staff_id', p_worker ->> 'staff_id',
        'first_name', inv.first_name,
        'last_name', inv.last_name,
        'phone', inv.phone,
        'email', inv.email,
        'job_title', private.onboarding_job_title(inv.role),
        'department_id', inv.department_id,
        'line_manager_worker_id', inv.line_manager_worker_id,
        'line_manager_membership_id', inv.line_manager_membership_id,
        'employment_type', p_worker ->> 'employment_type',
        'start_date', p_worker ->> 'start_date',
        'nin_enc', nullif(p_worker ->> 'nin_enc', ''),
        'tax_state', inv.tax_state,
        'pfa_name', inv.pfa_name,
        'rsa_pin_enc', nullif(p_worker ->> 'rsa_pin_enc', ''),
        'rsa_pin_last4', inv.rsa_pin_last4,
        'nhf_opt_in', inv.nhf_opt_in,
        'annual_rent_declared_kobo', inv.annual_rent_declared_kobo,
        'next_of_kin_name', inv.next_of_kin_name,
        'next_of_kin_phone', inv.next_of_kin_phone,
        'supervisor_clock_in', v_supervisor
      ),
      p_pay_rate
    );
    update public.workers w
    set date_of_birth = inv.date_of_birth, home_address = inv.home_address
    where w.id = v_worker and w.organisation_id = p_organisation_id;

    -- Rule 10: a pending, unchecked request raised by the approver, so a second person decides it.
    if inv.bank_account_enc is not null then
      insert into public.bank_detail_changes (
        organisation_id, worker_id, bank_name, account_name, bank_account_enc,
        bank_account_last4, reason, bank_code
      )
      values (
        p_organisation_id, v_worker, inv.bank_name, inv.account_name, p_bank_account_enc,
        inv.bank_account_last4, 'Bank details the employee gave at self-onboarding', inv.bank_code
      );
    end if;

    if inv.nhf_number_enc is not null then
      perform private.set_payroll_nhf_number(
        p_organisation_id, v_worker, p_nhf_id, p_nhf_enc, inv.nhf_number_last4,
        'Given by the employee at self-onboarding'
      );
    end if;

    if inv.location_consent_version is not null then
      insert into public.worker_consents (
        organisation_id, worker_id, kind, notice_version, accepted_at, channel, created_by
      )
      values (
        p_organisation_id, v_worker, 'location', inv.location_consent_version,
        inv.location_consent_at, 'onboarding', null
      );
    end if;
    if inv.selfie_consent_version is not null then
      insert into public.worker_consents (
        organisation_id, worker_id, kind, notice_version, accepted_at, channel, created_by
      )
      values (
        p_organisation_id, v_worker, 'selfie', inv.selfie_consent_version,
        inv.selfie_consent_at, 'onboarding', null
      );
    end if;
  end if;

  perform private.onboarding_clear_personal(inv.id);
  update public.onboarding_invites i
  set status = 'approved', decided_at = now(), decided_by = v_uid,
      worker_id = v_worker, membership_id = v_membership
  where i.id = inv.id;

  perform private.onboarding_audit(
    p_organisation_id, v_uid, 'onboarding.approved', inv.id,
    jsonb_build_object('role', inv.role, 'worker_id', v_worker, 'membership_id', v_membership)
  );
  return query select v_worker, v_membership;
end;
$function$;
