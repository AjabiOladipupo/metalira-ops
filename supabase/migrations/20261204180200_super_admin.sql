-- Slice CR.2 (docs/ROLES.md): super admin.
--
-- A super admin (kind super_admin, packs {super_admin, admin, hr, finance, ops_manager,
-- line_manager} from CR.1) does everything an owner can, except what stays strictly owner-only:
-- owners and super admins themselves (granting, changing or removing either), the solo
-- company-bank path, the company Lira switch (set_company_lira), the subscription plan
-- (Phase 9, private.is_owner), the first bank account added during setup, and the owner's
-- single-approver import. A super admin counts as a second approver for payroll and the company
-- bank account (through the finance pack and private.company_bank_approver_packs()), which closes
-- the solo path; every same-person check stays.
--
-- Team management has three levels now:
--   team       owner, super_admin or admin: open the team, invite and change ops_manager and
--              line_manager;
--   sensitive  owner or super_admin: give, change or take away admin, hr, finance or a custom
--              role (private.sensitive_grant);
--   owner      the strict owner (private.is_owner): give, change or take away super_admin, and
--              owner invites.
-- A super admin can't change themselves (MLTM6, as before) or another super admin (owner level).
-- Any single owner may make a super admin alone; the app emails every owner (owner-notices.ts).
--
-- Functions that change a member's kind take p_custom_role_id (default null), so the app's
-- current calls still resolve; custom roles have no rows until CR.3.

-- ---------------------------------------------------------------------------------------------
-- 1. Levels and grants
-- ---------------------------------------------------------------------------------------------

-- The kinds a team invite or role change may give (custom is given with its role's id).
create or replace function private.team_roles()
returns public.membership_role[]
language sql
immutable
set search_path = ''
as $$
  select array['admin', 'hr', 'finance', 'ops_manager', 'line_manager', 'super_admin']::public.membership_role[]
$$;

-- True for a grant that only an owner or a super admin may give, change or take away: the roles
-- that approve bank account and bank-detail changes or see pay (admin, hr, finance), and every
-- custom role (it may hold any of them). Replaces private.owner_only_role.
create function private.sensitive_grant(p_kind public.membership_role, p_custom_role_id uuid default null)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_kind in ('admin', 'hr', 'finance', 'custom')
$$;

revoke all on function private.sensitive_grant(public.membership_role, uuid) from public, anon;
grant execute on function private.sensitive_grant(public.membership_role, uuid) to authenticated, service_role;

-- The caller's team level in `org`, or refuses (42501). Locks the caller's membership for share,
-- so a concurrent change of their own role waits.
create function private.assert_team_level(org uuid, p_level text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'sign in to manage your team' using errcode = '42501';
  end if;
  perform 1
  from public.memberships m
  where m.organisation_id = org
    and m.user_id = auth.uid()
  for share;
  if org is null or not private.has_role(org, array['owner', 'super_admin', 'admin']) then
    raise exception 'only an owner, a super admin or an admin can manage the team' using errcode = '42501';
  end if;
  if p_level = 'sensitive' and not private.has_role(org, array['owner', 'super_admin']) then
    raise exception 'only an owner or a super admin can give, change or remove the admin, finance, HR or a custom role'
      using errcode = '42501';
  end if;
  if p_level = 'owner' and not private.is_owner(org) then
    raise exception 'only an owner can give, change or remove the super admin role, or change an owner'
      using errcode = '42501';
  end if;
  if p_level not in ('team', 'sensitive', 'owner') then
    raise exception 'unknown team level' using errcode = '22023';
  end if;
end;
$$;

revoke all on function private.assert_team_level(uuid, text) from public, anon;
grant execute on function private.assert_team_level(uuid, text) to authenticated;

-- Was 20261119110100_owner_only_sensitive_roles.sql: needs_owner now means the sensitive level
-- (owner or super admin). The strict owner is private.assert_team_level(org, 'owner').
create or replace function private.assert_team_manager(org uuid, needs_owner boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_team_level(org, case when needs_owner then 'sensitive' else 'team' end);
end;
$$;

-- The level a grant of `p_kind` needs.
create function private.grant_level(p_kind public.membership_role)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_kind in ('owner', 'super_admin') then 'owner'
    when private.sensitive_grant(p_kind) then 'sensitive'
    else 'team'
  end
$$;

revoke all on function private.grant_level(public.membership_role) from public, anon;
grant execute on function private.grant_level(public.membership_role) to authenticated;

-- A custom role of this company that may be given: found and not archived.
create function private.assert_custom_role_grantable(org uuid, p_custom_role_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_custom_role_id is null or not exists (
    select 1 from public.custom_roles r
    where r.organisation_id = org and r.id = p_custom_role_id and r.archived_at is null
  ) then
    raise exception 'choose one of your company''s roles' using errcode = '22023';
  end if;
end;
$$;

revoke all on function private.assert_custom_role_grantable(uuid, uuid) from public, anon;
grant execute on function private.assert_custom_role_grantable(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Invites carry a custom role's id (CR.3), and may be for a super admin
-- ---------------------------------------------------------------------------------------------

alter table public.membership_invites
  add column custom_role_id uuid,
  add constraint membership_invites_custom_role_fk
    foreign key (organisation_id, custom_role_id)
    references public.custom_roles (organisation_id, id),
  add constraint membership_invites_custom_role_kind
    check ((role = 'custom') = (custom_role_id is not null));

alter table public.membership_invites
  drop constraint membership_invites_manager_role,
  add constraint membership_invites_manager_role
    check (
      accepted_at is not null
      or revoked_at is not null
      or (
        role in ('admin', 'hr', 'finance', 'ops_manager', 'line_manager', 'super_admin', 'custom')
        and owner_change_id is null
      )
      or (role = 'owner' and owner_change_id is not null)
    );

-- ---------------------------------------------------------------------------------------------
-- 3. Team functions (each from its latest definition)
-- ---------------------------------------------------------------------------------------------

drop function public.create_membership_invite(uuid, text, public.membership_role);
drop function private.create_membership_invite_impl(uuid, text, public.membership_role);

-- Team level to invite; the grant's level for the role (super admin: a strict owner).
CREATE FUNCTION private.create_membership_invite_impl(p_organisation_id uuid, p_email text, p_role membership_role, p_custom_role_id uuid DEFAULT NULL::uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  v_email text := lower(btrim(p_email));
  v_token text;
  v_existing public.membership_role;
  v_pending_id uuid;
  v_pending_role public.membership_role;
begin
  perform private.assert_team_level(p_organisation_id, 'team');
  if p_role is null or not (p_role = any (private.team_roles()) or p_role = 'custom') then
    raise exception 'choose admin, HR, finance, operations manager, line manager or super admin'
      using errcode = '22023';
  end if;
  -- CR.2: super admin needs a strict owner; admin, hr, finance and custom roles an owner or a
  -- super admin.
  perform private.assert_team_level(p_organisation_id, private.grant_level(p_role));
  if p_role = 'custom' then
    perform private.assert_custom_role_grantable(p_organisation_id, p_custom_role_id);
  elsif p_custom_role_id is not null then
    raise exception 'only a custom role takes a role id' using errcode = '22023';
  end if;
  if v_email is null
    or char_length(v_email) not between 3 and 320
    or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    raise exception 'enter a valid email address' using errcode = '22023';
  end if;

  if v_email like '%.invalid' or exists (
    select 1
    from auth.users u
    where lower(u.email) = v_email
      and u.raw_app_meta_data ->> 'login' = 'worker'
  ) then
    raise exception 'this address can''t be invited as a manager' using errcode = 'MLTM2';
  end if;

  select m.role
  into v_existing
  from public.memberships m
  join auth.users u on u.id = m.user_id
  where m.organisation_id = p_organisation_id
    and lower(u.email) = v_email
  limit 1;
  if v_existing = 'worker' then
    raise exception 'this address can''t be invited as a manager' using errcode = 'MLTM2';
  elsif v_existing is not null then
    raise exception 'this person is already a member' using errcode = 'MLTM1';
  end if;

  select i.id, i.role
  into v_pending_id, v_pending_role
  from public.membership_invites i
  where i.organisation_id = p_organisation_id
    and i.email = v_email
    and i.accepted_at is null
    and i.revoked_at is null
  for update;
  if v_pending_role is not null then
    perform private.assert_team_level(p_organisation_id, private.grant_level(v_pending_role));
  end if;

  perform private.record_team_invite_send(p_organisation_id);

  if v_pending_id is not null then
    update public.membership_invites i
    set revoked_at = now(),
        revoked_by = uid
    where i.id = v_pending_id;
  end if;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');

  insert into public.membership_invites (
    organisation_id, email, role, token_hash, created_by, custom_role_id
  )
  values (
    p_organisation_id,
    v_email,
    p_role,
    encode(extensions.digest(v_token, 'sha256'), 'hex'),
    uid,
    case when p_role = 'custom' then p_custom_role_id end
  );

  return v_token;
end;
$function$;

create function public.create_membership_invite(
  p_organisation_id uuid,
  p_email text,
  p_role public.membership_role,
  p_custom_role_id uuid default null
)
returns text
language sql
set search_path = ''
as $$
  select private.create_membership_invite_impl(p_organisation_id, p_email, p_role, p_custom_role_id)
$$;

revoke all on function private.create_membership_invite_impl(uuid, text, public.membership_role, uuid) from public, anon;
revoke all on function public.create_membership_invite(uuid, text, public.membership_role, uuid) from public, anon;
grant execute on function private.create_membership_invite_impl(uuid, text, public.membership_role, uuid) to authenticated;
grant execute on function public.create_membership_invite(uuid, text, public.membership_role, uuid) to authenticated;

-- The grant's level for the invite's role.
CREATE OR REPLACE FUNCTION private.resend_membership_invite_impl(p_organisation_id uuid, p_invite_id uuid)
 RETURNS TABLE(token text, invite_email text, invite_role membership_role, invite_expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  inv public.membership_invites%rowtype;
  v_token text;
  v_expires_at timestamptz;
begin
  -- Owner invites: the organisation lock first, then memberships, then the invite row (the
  -- order every owner change takes), so a resend and an acceptance can't deadlock.
  if p_organisation_id in (select private.user_org_ids()) and exists (
    select 1 from public.membership_invites i
    where i.id = p_invite_id and i.organisation_id = p_organisation_id and i.role = 'owner'
  ) then
    perform private.lock_owners(p_organisation_id);
  end if;
  perform private.assert_team_level(p_organisation_id, 'team');

  select *
  into inv
  from public.membership_invites i
  where i.id = p_invite_id
    and i.organisation_id = p_organisation_id
  for update;
  if not found then
    raise exception 'invite not found' using errcode = 'P0002';
  end if;
  if inv.accepted_at is not null then
    raise exception 'this invite has already been used' using errcode = 'MLTM3';
  end if;
  if inv.revoked_at is not null then
    raise exception 'this invite was cancelled' using errcode = 'MLTM5';
  end if;
  if not (inv.role = any (private.team_roles()) or inv.role in ('owner', 'custom')) then
    raise exception 'this invite is from before team invites and can''t be sent again'
      using errcode = '22023';
  end if;
  -- CR.2: owner and super admin invites need a strict owner; sensitive ones an owner or a super
  -- admin.
  perform private.assert_team_level(p_organisation_id, private.grant_level(inv.role));
  if inv.role = 'owner' then
    perform private.lock_owners(p_organisation_id);
    if private.owner_invite_usable(inv) = 'invalid' then
      raise exception 'this owner invite is no longer valid: cancel it and ask again'
        using errcode = '42501';
    end if;
    if private.owner_invite_usable(inv) = 'needs_approval' then
      raise exception 'the company has two or more owners now, so this owner invite needs another owner''s approval: cancel it and ask again'
        using errcode = 'MLOW6';
    end if;
  end if;
  if exists (
    select 1
    from public.memberships m
    join auth.users u on u.id = m.user_id
    where m.organisation_id = p_organisation_id
      and lower(u.email) = inv.email
  ) then
    raise exception 'this person is already a member' using errcode = 'MLTM1';
  end if;

  perform private.record_team_invite_send(p_organisation_id);

  v_token := encode(extensions.gen_random_bytes(32), 'hex');

  update public.membership_invites i
  set token_hash = encode(extensions.digest(v_token, 'sha256'), 'hex'),
      expires_at = now() + interval '7 days',
      sent_at = now(),
      -- An owner invite keeps the owner who asked for it as its inviter.
      created_by = case when inv.role = 'owner' then inv.created_by else uid end
  where i.id = inv.id
  returning i.expires_at into v_expires_at;

  return query select v_token, inv.email, inv.role, v_expires_at;
end;
$function$;

-- Owner and super admin invites: a strict owner.
CREATE OR REPLACE FUNCTION private.revoke_membership_invite_impl(p_organisation_id uuid, p_invite_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  inv public.membership_invites%rowtype;
begin
  perform private.assert_team_level(p_organisation_id, 'team');

  select *
  into inv
  from public.membership_invites i
  where i.id = p_invite_id
    and i.organisation_id = p_organisation_id
  for update;
  if not found then
    raise exception 'invite not found' using errcode = 'P0002';
  end if;
  if inv.accepted_at is not null then
    raise exception 'this invite has already been used' using errcode = 'MLTM3';
  end if;
  if inv.revoked_at is not null then
    raise exception 'this invite was cancelled' using errcode = 'MLTM5';
  end if;
  if not (inv.role = any (private.team_roles()) or inv.role in ('owner', 'custom')) then
    raise exception 'this invite is from before team invites' using errcode = '22023';
  end if;
  -- As before, HR and finance invites may be cancelled by any team manager. CR.2: owner and super
  -- admin invites need a strict owner, admin and custom ones an owner or a super admin.
  if inv.role in ('owner', 'super_admin') then
    perform private.assert_team_level(p_organisation_id, 'owner');
  elsif inv.role in ('admin', 'custom') then
    perform private.assert_team_level(p_organisation_id, 'sensitive');
  end if;

  update public.membership_invites i
  set revoked_at = now(),
      revoked_by = auth.uid()
  where i.id = inv.id;
end;
$function$;

-- The inviter re-check by level; a custom invite brings its role.
CREATE OR REPLACE FUNCTION private.accept_membership_invite_impl(p_token text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  inv public.membership_invites%rowtype;
  v_email text;
  v_confirmed_at timestamptz;
  v_login text;
  v_existing public.membership_role;
  v_inviter_role public.membership_role;
  v_inviter_packs public.membership_role[];
  v_usable text;
  v_org uuid;
  v_password_set_at text;
begin
  if uid is null then
    raise exception 'sign in to accept the invite' using errcode = '42501';
  end if;
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    raise exception 'this invite link is not valid' using errcode = '22023';
  end if;

  -- Owner invites: the organisation lock first, then the invite row (the order every owner
  -- change takes).
  select i.organisation_id into v_org
  from public.membership_invites i
  where i.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and i.role = 'owner';
  if v_org is not null then
    perform private.lock_owners(v_org);
  end if;

  select *
  into inv
  from public.membership_invites i
  where i.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
  for update;

  if not found then
    raise exception 'this invite link is not valid' using errcode = '22023';
  end if;
  if inv.accepted_at is not null then
    raise exception 'this invite has already been used' using errcode = 'MLTM3';
  end if;
  if inv.revoked_at is not null then
    raise exception 'this invite was cancelled' using errcode = 'MLTM5';
  end if;
  if inv.expires_at <= now() then
    raise exception 'this invite has expired' using errcode = 'MLTM4';
  end if;
  if not (inv.role = any (private.team_roles()) or inv.role in ('owner', 'custom')) then
    raise exception 'this invite is no longer valid' using errcode = '42501';
  end if;
  if inv.role = 'custom' and not exists (
    select 1 from public.custom_roles r
    where r.organisation_id = inv.organisation_id and r.id = inv.custom_role_id
      and r.archived_at is null
  ) then
    raise exception 'this invite is no longer valid' using errcode = '42501';
  end if;

  select lower(u.email), u.email_confirmed_at, u.raw_app_meta_data ->> 'login',
    u.raw_app_meta_data ->> 'password_set_at'
  into v_email, v_confirmed_at, v_login, v_password_set_at
  from auth.users u
  where u.id = uid;

  if v_login = 'worker' then
    raise exception 'a worker''s sign-in can''t join as a manager' using errcode = 'MLTM2';
  end if;

  if v_email is distinct from inv.email or v_confirmed_at is null then
    raise exception 'this invite is for a different email address' using errcode = '42501';
  end if;

  -- Slice 1.13: an account's password is trusted only once it was chosen after the address was
  -- confirmed, from an email-link session (app_metadata.password_set_at, written by the server
  -- with the secret key; backfilled for accounts confirmed before this migration). Otherwise
  -- it may be a password someone else chose by signing the address up first.
  if not private.password_trusted(v_password_set_at, v_confirmed_at) then
    raise exception 'choose your password from the link we emailed you, then accept'
      using errcode = 'MLPW1';
  end if;

  -- The inviter must still be able to give this role (CR.2): an owner anything; a super admin
  -- anything but owner and super admin; anyone with the admin pack ops_manager or line_manager.
  select m.role, m.packs
  into v_inviter_role, v_inviter_packs
  from public.memberships m
  where m.organisation_id = inv.organisation_id
    and m.user_id = inv.created_by
  for share;
  if inv.created_by is null
    or v_inviter_role is null
    or not (
      v_inviter_role = 'owner'
      or (v_inviter_role = 'super_admin' and inv.role not in ('owner', 'super_admin'))
      or ('admin' = any (v_inviter_packs) and inv.role in ('ops_manager', 'line_manager'))
    ) then
    raise exception 'this invite is no longer valid' using errcode = '42501';
  end if;

  if inv.role = 'owner' then
    v_usable := private.owner_invite_usable(inv);
    if v_usable = 'needs_approval' then
      raise exception 'this owner invite now needs a second owner''s approval' using errcode = 'MLOW6';
    elsif v_usable <> 'ok' then
      raise exception 'this invite is no longer valid' using errcode = '42501';
    end if;
  end if;

  select m.role
  into v_existing
  from public.memberships m
  where m.organisation_id = inv.organisation_id
    and m.user_id = uid;
  if v_existing = 'worker' then
    raise exception 'your sign-in is a worker''s at this company' using errcode = 'MLTM2';
  elsif v_existing is not null then
    raise exception 'you are already a member of this organisation' using errcode = 'MLTM1';
  end if;

  insert into public.memberships (organisation_id, user_id, role, created_by, custom_role_id)
  values (inv.organisation_id, uid, inv.role, inv.created_by, inv.custom_role_id);

  update public.membership_invites i
  set accepted_at = now(),
      accepted_by = uid
  where i.id = inv.id;

  return inv.organisation_id;
end;
$function$;

-- The target's level: super admins by a strict owner only.
CREATE OR REPLACE FUNCTION private.team_target(p_organisation_id uuid, p_membership_id uuid)
 RETURNS memberships
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  target public.memberships%rowtype;
begin
  perform private.assert_team_level(p_organisation_id, 'team');

  select *
  into target
  from public.memberships m
  where m.id = p_membership_id
    and m.organisation_id = p_organisation_id
  for update;
  if not found then
    raise exception 'member not found' using errcode = 'P0002';
  end if;
  if target.user_id = auth.uid() then
    raise exception 'you can''t change your own role or remove yourself' using errcode = 'MLTM6';
  end if;
  if target.role = 'owner' then
    raise exception 'owners are changed with an owner request, which another owner approves'
      using errcode = 'MLTM7';
  end if;
  if not (target.role = any (private.team_roles()) or target.role = 'custom') then
    raise exception 'workers and client approvers are managed from People' using errcode = 'MLTM8';
  end if;
  -- CR.2: a super admin is changed or removed by a strict owner only (so never by themselves or
  -- another super admin); admin, hr, finance and custom members by an owner or a super admin.
  perform private.assert_team_level(p_organisation_id, private.grant_level(target.role));
  return target;
end;
$function$;

drop function public.change_member_role(uuid, uuid, public.membership_role);
drop function private.change_member_role_impl(uuid, uuid, public.membership_role);

-- The new role's level (super admin: a strict owner) and the target's.
CREATE FUNCTION private.change_member_role_impl(p_organisation_id uuid, p_membership_id uuid, p_role membership_role, p_custom_role_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(member_user_id uuid, member_email text, member_name text, old_role membership_role, new_role membership_role)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  target public.memberships%rowtype;
begin
  if p_role is null or not (p_role = any (private.team_roles()) or p_role = 'custom') then
    raise exception 'choose admin, HR, finance, operations manager, line manager or super admin'
      using errcode = '22023';
  end if;
  target := private.team_target(p_organisation_id, p_membership_id);
  perform private.assert_team_level(p_organisation_id, private.grant_level(p_role));
  if p_role = 'custom' then
    perform private.assert_custom_role_grantable(p_organisation_id, p_custom_role_id);
  elsif p_custom_role_id is not null then
    raise exception 'only a custom role takes a role id' using errcode = '22023';
  end if;
  if p_role = target.role and p_custom_role_id is not distinct from target.custom_role_id then
    raise exception 'they already have that role' using errcode = '22023';
  end if;

  update public.memberships m
  set role = p_role,
      custom_role_id = case when p_role = 'custom' then p_custom_role_id end
  where m.id = target.id;

  return query
    select target.user_id, lower(u.email)::text, p.full_name, target.role, p_role
    from auth.users u
    left join public.profiles p on p.user_id = u.id
    where u.id = target.user_id;
end;
$function$;

create function public.change_member_role(
  p_organisation_id uuid,
  p_membership_id uuid,
  p_role public.membership_role,
  p_custom_role_id uuid default null
)
returns table (
  member_user_id uuid,
  member_email text,
  member_name text,
  old_role public.membership_role,
  new_role public.membership_role
)
language sql
set search_path = ''
as $$
  select * from private.change_member_role_impl(p_organisation_id, p_membership_id, p_role, p_custom_role_id)
$$;

revoke all on function private.change_member_role_impl(uuid, uuid, public.membership_role, uuid) from public, anon;
revoke all on function public.change_member_role(uuid, uuid, public.membership_role, uuid) from public, anon;
grant execute on function private.change_member_role_impl(uuid, uuid, public.membership_role, uuid) to authenticated;
grant execute on function public.change_member_role(uuid, uuid, public.membership_role, uuid) to authenticated;

-- Every caller now uses private.sensitive_grant and private.grant_level.
drop function private.owner_only_role(public.membership_role);

-- ---------------------------------------------------------------------------------------------
-- 4. Owner-only checks that admit a super admin (each from its latest definition)
-- ---------------------------------------------------------------------------------------------

-- The tax adviser's confirmation: an owner or a super admin.
CREATE OR REPLACE FUNCTION private.confirm_tax_rule_set(p_organisation_id uuid, p_rule_set_id uuid, p_note text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_note text := private.tax_clean_text(p_note, 500);
  v_row public.tax_rule_sets%rowtype;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only an owner or a super admin can record the tax adviser''s confirmation.' using errcode = '42501';
  end if;
  if v_note is null then
    raise exception 'Say who confirmed the figures and when, in up to 500 characters.'
      using errcode = '22023';
  end if;
  select t.* into v_row
  from public.tax_rule_sets t
  where t.id = p_rule_set_id and t.organisation_id = p_organisation_id
  for update;
  if v_row.id is null then
    raise exception 'That version of the payroll rules wasn''t found.' using errcode = 'P0002';
  end if;
  if v_row.adviser_confirmed_at is not null then
    raise exception 'The adviser''s confirmation of this version is already recorded.'
      using errcode = 'MLPR9';
  end if;
  update public.tax_rule_sets t
  set adviser_confirmed_at = now(),
      adviser_confirmed_by = private.session_uid(),
      adviser_note = v_note
  where t.id = v_row.id;
  perform private.log_audit_impl(
    p_organisation_id, 'payroll.rule_set_confirmed', 'tax_rule_sets', v_row.id, null,
    jsonb_build_object('name', v_row.name, 'effective_from', v_row.effective_from),
    v_note
  );
end;
$function$;

-- The accountant's confirmation: an owner or a super admin.
CREATE OR REPLACE FUNCTION private.confirm_billing_accountant(p_organisation_id uuid, p_note text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_note text := private.tax_clean_text(p_note, 500);
  v_row public.billing_settings%rowtype;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only an owner or a super admin can record the accountant''s confirmation.' using errcode = '42501';
  end if;
  if v_note is null then
    raise exception 'Say who confirmed and when, in up to 500 characters.' using errcode = '22023';
  end if;
  insert into public.billing_settings (organisation_id)
  values (p_organisation_id)
  on conflict (organisation_id) do nothing;
  select s.* into v_row
  from public.billing_settings s
  where s.organisation_id = p_organisation_id
  for update;
  if v_row.accountant_confirmed_at is not null then
    raise exception 'The accountant''s confirmation is already recorded.' using errcode = 'MLIN5';
  end if;
  update public.billing_settings s
  set accountant_confirmed_at = now(),
      accountant_confirmed_by = private.session_uid(),
      accountant_note = v_note
  where s.id = v_row.id;
  perform private.log_audit_impl(
    p_organisation_id, 'billing.accountant_confirmed', 'billing_settings', v_row.id, null,
    jsonb_build_object('confirmed', true), v_note
  );
end;
$function$;

-- A manager self-onboarding invite: an owner or a super admin.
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
    and not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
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

-- As create_self_onboarding_invite.
CREATE OR REPLACE FUNCTION private.resend_self_onboarding_invite(p_organisation_id uuid, p_invite_id uuid)
 RETURNS TABLE(token text, invite_email text, invite_role text, invite_expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.onboarding_assert_staff(p_organisation_id);
  inv public.onboarding_invites%rowtype;
  v_token text;
  v_expires timestamptz;
begin
  select * into inv
  from public.onboarding_invites i
  where i.organisation_id = p_organisation_id and i.id = p_invite_id
  for update;
  if not found then
    raise exception 'That invite wasn''t found.' using errcode = 'P0002';
  end if;
  if inv.status not in ('sent', 'opened') then
    raise exception 'Only an invite nobody has sent details for can be sent again.' using errcode = 'MLSO6';
  end if;
  if private.onboarding_is_manager_role(inv.role)
    and not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only the owner can send a manager invite.' using errcode = '42501';
  end if;
  perform private.onboarding_assert_address(p_organisation_id, inv.email);

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  update public.onboarding_invites i
  set token_hash = encode(extensions.digest(v_token, 'sha256'), 'hex'),
      status = 'sent',
      sent_at = now(),
      opened_at = null,
      expires_at = now() + interval '7 days'
  where i.id = inv.id
  returning i.expires_at into v_expires;

  perform private.onboarding_audit(
    p_organisation_id, v_uid, 'onboarding.resent', inv.id, jsonb_build_object('role', inv.role)
  );
  return query select v_token, inv.email, inv.role, v_expires;
end;
$function$;

-- Approving a manager's self-onboarding: an owner or a super admin.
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
  -- Security review H1, checked again here: a manager is approved by an owner or a super admin
  -- (CR.2). CR.2 review L4: a super admin may not approve a manager they invited themselves
  -- (someone else, owner or super admin, must); an owner still may, as before, so a company with
  -- one owner can onboard its managers.
  if private.onboarding_is_manager_role(inv.role)
    and not private.acts_as_owner(p_organisation_id) then
    raise exception 'Only an owner or a super admin can approve a manager.' using errcode = '42501';
  end if;
  if private.onboarding_is_manager_role(inv.role)
    and inv.created_by = v_uid
    and not private.is_owner(p_organisation_id) then
    raise exception 'You invited this manager, so someone else approves them.' using errcode = 'MLSOA';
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

-- The whole audit log: owners and super admins (owner decision, 3 Dec 2026). Admins keep the
-- non-payroll part. Was 20261122210000_payroll_fixup.sql.
alter policy audit_log_select on public.audit_log
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'super_admin']))
    or (
      organisation_id in (select private.role_org_ids(array['admin']))
      and entity not in ('pay_rates', 'tax_rule_sets')
      and entity not like 'payroll\_%'
      and entity not like 'payslip%'
      and entity not like 'payout\_%'
      and entity not like 'statutory\_%'
      and action not like 'payroll.%'
      and action not like 'statutory.%'
    )
  );

-- Strictly owner-only, unchanged: private.assert_owner (owner changes), the first company bank
-- account during setup (organisation_bank_accounts_before_insert), private.set_company_lira,
-- private.import_single_approver, the solo bank path (solo_bank_change_blocker,
-- issue_solo_bank_cancel_token), and owner invites.

-- ---------------------------------------------------------------------------------------------
-- 5. HR or Finance given by a super admin waits for an owner before approving
-- ---------------------------------------------------------------------------------------------
-- Owner decision (3 Dec 2026): when a super admin gives someone the finance pack (an invite, a
-- role change or a self-onboarding approval), that person can't approve, return, reverse or
-- release payroll until an owner confirms the grant. Once an owner confirms, they can at once:
-- no 7-day wait. An owner's own grant counts as confirmed at once. Owners and super admins are
-- not affected, and the company bank account keeps its 7-day new-approver hold (FP.3).
-- Owner decision (3 Dec 2026, second): the same confirmation covers HR, and neither HR nor
-- Finance a super admin gave approves a worker's bank-detail change or a company bank-account
-- change until an owner confirms it (section 5b). One confirmation per member: it is set or
-- cleared again whenever the member gains hr or finance, and cleared when they hold neither. The columns keep their
-- payroll_ names. approver_since and the 7-day hold are untouched, and an unconfirmed member
-- still counts as a second person for the solo path and the approver count.
--
-- Who gave it: the signed-in user (private.session_uid(), as private.is_owner) for a change; for
-- a new membership its created_by (the inviter, re-checked when the invite is accepted, or the
-- approver of a self-onboarding), else the signed-in user. The secret key (its JWT role claim,
-- which survives definer calls such as custom_roles_propagate_packs) never confirms, and its
-- created_by is ignored. With no request at all and the table owner connected (a migration, or
-- test setup) it counts as confirmed; any other unknown giver leaves it unconfirmed. Giving
-- finance again (after losing it) resets the confirmation the same way; so does gaining hr.
-- Losing hr or finance (keeping the other) keeps it.

alter table public.memberships
  add column payroll_approver_confirmed_at timestamptz,
  add column payroll_approver_confirmed_by uuid,
  add constraint memberships_payroll_confirm_pair
    check (payroll_approver_confirmed_by is null or payroll_approver_confirmed_at is not null);

comment on column public.memberships.payroll_approver_confirmed_at is
  'CR.2: when the hr or finance pack counted for payroll and bank approvals (an owner gave or confirmed it). Null while a super admin''s grant waits for an owner.';

grant select (payroll_approver_confirmed_at, payroll_approver_confirmed_by)
  on public.memberships to authenticated;

-- Members who hold hr or finance today were given it by an owner (owner-only before CR.2).
alter table public.memberships disable trigger memberships_audit;
update public.memberships m
set payroll_approver_confirmed_at = coalesce(m.approver_since, m.created_at)
where m.packs && array['hr', 'finance']::public.membership_role[];
alter table public.memberships enable trigger memberships_audit;

-- BEFORE INSERT or UPDATE, after memberships_packs (name order): sets or clears the confirmation
-- when hr or finance is gained or lost; the secret key can't set it. Invoker: only definer functions
-- (as their owner) and the secret key write memberships, and both read memberships freely.
create function private.memberships_payroll_confirm()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_confirmable constant public.membership_role[] := array['hr', 'finance'];
  v_new public.membership_role[] := array(
    select p from unnest(new.packs) p where p = any (v_confirmable) order by p);
  v_old public.membership_role[] := case when tg_op = 'UPDATE' then array(
    select p from unnest(old.packs) p where p = any (v_confirmable) order by p) end;
  -- The request's JWT role (both settings PostgREST may use); null with no request at all.
  v_jwt_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  );
  v_secret boolean := current_user = 'service_role'
    or coalesce(v_jwt_role = 'service_role', false);
  v_actor uuid;
begin
  if v_secret and (
    (tg_op = 'INSERT'
      and (new.payroll_approver_confirmed_at is not null
        or new.payroll_approver_confirmed_by is not null))
    or (tg_op = 'UPDATE'
      and (new.payroll_approver_confirmed_at, new.payroll_approver_confirmed_by)
        is distinct from (old.payroll_approver_confirmed_at, old.payroll_approver_confirmed_by))
  ) then
    raise exception 'Only an owner confirms HR or Finance access, in the app.'
      using errcode = '42501';
  end if;

  if cardinality(v_new) = 0 then
    new.payroll_approver_confirmed_at := null;
    new.payroll_approver_confirmed_by := null;
    return new;
  end if;
  -- No hr or finance gained (the same, or some taken away; another pack may have changed): keep
  -- it. Only a gain asks who gave it (re-review L-1).
  if tg_op = 'UPDATE' and v_new <@ v_old then
    return new;
  end if;

  if v_secret then
    v_actor := null;
  elsif tg_op = 'INSERT' then
    v_actor := coalesce(new.created_by, private.session_uid());
  else
    v_actor := private.session_uid();
  end if;

  if v_actor is null then
    if not v_secret and v_jwt_role is null and auth.uid() is null
      and session_user = (
        select pg_catalog.pg_get_userbyid(c.relowner)
        from pg_catalog.pg_class c
        where c.oid = 'public.memberships'::regclass
      ) then
      -- A migration or test setup, connected as the table owner with no request.
      new.payroll_approver_confirmed_at := now();
    else
      new.payroll_approver_confirmed_at := null;
    end if;
    new.payroll_approver_confirmed_by := null;
  elsif exists (
    select 1 from public.memberships m
    where m.organisation_id = new.organisation_id and m.user_id = v_actor and m.role = 'owner'
  ) then
    new.payroll_approver_confirmed_at := now();
    new.payroll_approver_confirmed_by := v_actor;
  else
    new.payroll_approver_confirmed_at := null;
    new.payroll_approver_confirmed_by := null;
  end if;
  return new;
end;
$$;

revoke all on function private.memberships_payroll_confirm() from public, anon, authenticated;

create trigger memberships_payroll_confirm
  before insert or update on public.memberships
  for each row execute function private.memberships_payroll_confirm();
alter table public.memberships enable always trigger memberships_payroll_confirm;

-- True when this user's payroll decisions count: an owner or super admin, or a finance pack an
-- owner gave or confirmed.
create function private.payroll_approver_confirmed(p_organisation_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_user_id
      and (
        m.packs && array['owner', 'super_admin']::public.membership_role[]
        or ('finance' = any (m.packs) and m.payroll_approver_confirmed_at is not null)
      )
  )
$$;

revoke all on function private.payroll_approver_confirmed(uuid, uuid) from public, anon, authenticated;

-- Approve, return, reverse and approve a reversal (from 20261122120000, plus the confirmation).
create or replace function private.require_payroll_approver(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance']) then
    raise exception 'Only an owner or Finance can decide on a submitted payroll run.'
      using errcode = '42501';
  end if;
  if not private.payroll_approver_confirmed(p_organisation_id, v_uid) then
    raise exception 'An owner needs to confirm your Finance access before you can approve, return, reverse or release payroll, or confirm a bank file went to the bank.'
      using errcode = 'MLCR6';
  end if;
  return v_uid;
end;
$$;

revoke all on function private.require_payroll_approver(uuid) from public, anon, authenticated;

-- The decision rows themselves (approved, returned, reversed, released), whatever path writes
-- them, and a supplementary file's confirmation: release and the supplementary file use
-- require_payout_maker, which also lets Finance make and download files.
create function private.payroll_decision_confirmed_actor()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid;
begin
  -- Each table's fields are read only in its own branch (plpgsql checks fields when it runs).
  if tg_table_name = 'payroll_run_decisions' then
    if new.decision not in ('approved', 'released', 'returned', 'reversed') then
      return new;
    end if;
    v_actor := new.actor_id;
  else
    if new.status <> 'confirmed' or old.status = 'confirmed' then
      return new;
    end if;
    v_actor := new.confirmed_by;
  end if;
  if v_actor is null or not private.payroll_approver_confirmed(new.organisation_id, v_actor) then
    raise exception 'An owner needs to confirm your Finance access before you can approve, return, reverse or release payroll, or confirm a bank file went to the bank.'
      using errcode = 'MLCR6';
  end if;
  return new;
end;
$$;

revoke all on function private.payroll_decision_confirmed_actor() from public, anon, authenticated;

create trigger payroll_run_decisions_confirmed_actor
  before insert on public.payroll_run_decisions
  for each row execute function private.payroll_decision_confirmed_actor();
alter table public.payroll_run_decisions enable always trigger payroll_run_decisions_confirmed_actor;

create trigger payout_supplements_confirmed_actor
  before update on public.payout_supplements
  for each row execute function private.payroll_decision_confirmed_actor();
alter table public.payout_supplements enable always trigger payout_supplements_confirmed_actor;

-- 5b. Bank approvals (owner decision, 3 Dec 2026, second). A worker's bank-detail change and a
-- company bank-account change are approved only by an owner, a super admin, or an hr or finance
-- member whose access an owner gave or confirmed. AFTER triggers on the approval itself, so the
-- RLS update policy, the definers and any later path are all covered (ENABLE ALWAYS).
create function private.bank_approver_confirmed(p_organisation_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_user_id
      and (
        m.packs && array['owner', 'super_admin']::public.membership_role[]
        or (m.packs && array['hr', 'finance']::public.membership_role[]
          and m.payroll_approver_confirmed_at is not null)
      )
  )
$$;

revoke all on function private.bank_approver_confirmed(uuid, uuid) from public, anon, authenticated;

create function private.bank_approval_confirmed_actor()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'approved'
    and (tg_op = 'INSERT' or old.status is distinct from 'approved')
    and new.approved_by is not null
    and not private.bank_approver_confirmed(new.organisation_id, new.approved_by) then
    raise exception 'An owner needs to confirm your access before you can approve bank changes.'
      using errcode = 'MLCR8';
  end if;
  return null;
end;
$$;

revoke all on function private.bank_approval_confirmed_actor() from public, anon, authenticated;

create trigger bank_detail_changes_confirmed_approver
  after insert or update on public.bank_detail_changes
  for each row execute function private.bank_approval_confirmed_actor();
alter table public.bank_detail_changes enable always trigger bank_detail_changes_confirmed_approver;

create trigger organisation_bank_accounts_confirmed_approver
  after insert or update on public.organisation_bank_accounts
  for each row execute function private.bank_approval_confirmed_actor();
alter table public.organisation_bank_accounts
  enable always trigger organisation_bank_accounts_confirmed_approver;

-- An owner confirms an hr or finance grant a super admin gave. Audited by the memberships trigger.
create function private.confirm_payroll_approver_impl(p_organisation_id uuid, p_membership_id uuid)
returns timestamptz
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  m public.memberships%rowtype;
  v_at timestamptz;
  v_card text;
begin
  if v_uid is null or p_organisation_id is null or not private.is_owner(p_organisation_id) then
    raise exception 'Only an owner can confirm HR or Finance access.' using errcode = '42501';
  end if;
  -- Never from a Lira card (re-review L-4). Fail closed, as private.import_single_approver: any
  -- card header at all, or one that can't be read, refuses.
  begin
    v_card := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-metalira-lira-card';
  exception when others then
    v_card := 'unreadable';
  end;
  if v_card is not null then
    raise exception 'An owner confirms this on Settings, Team, not through Lira.' using errcode = '42501';
  end if;
  select * into m
  from public.memberships x
  where x.organisation_id = p_organisation_id and x.id = p_membership_id
  for update;
  if not found then
    raise exception 'That member was not found.' using errcode = 'P0002';
  end if;
  if not (m.packs && array['hr', 'finance']::public.membership_role[])
    or m.packs && array['owner', 'super_admin']::public.membership_role[] then
    raise exception 'This member has no HR or Finance access waiting for an owner.' using errcode = 'MLCR7';
  end if;
  if m.payroll_approver_confirmed_at is not null then
    return m.payroll_approver_confirmed_at;
  end if;
  update public.memberships x
  set payroll_approver_confirmed_at = now(),
      payroll_approver_confirmed_by = v_uid
  where x.id = m.id
  returning x.payroll_approver_confirmed_at into v_at;
  return v_at;
end;
$$;

create function public.confirm_payroll_approver(p_organisation_id uuid, p_membership_id uuid)
returns timestamptz
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.confirm_payroll_approver_impl(p_organisation_id, p_membership_id)
$$;

revoke all on function private.confirm_payroll_approver_impl(uuid, uuid) from public, anon;
grant execute on function private.confirm_payroll_approver_impl(uuid, uuid) to authenticated;
revoke all on function public.confirm_payroll_approver(uuid, uuid) from public, anon;
grant execute on function public.confirm_payroll_approver(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. Owners hear about every sensitive grant, whatever path made it (review M1)
-- ---------------------------------------------------------------------------------------------
-- Someone becoming a super admin, or gaining the admin, hr or finance pack (by kind today, or a
-- custom role from CR.3), is recorded in the same transaction by a trigger on memberships, so a
-- direct RPC or a definer path can't skip the owners' email. The server sends each row once
-- (src/server/identity/owner-notices.ts, sendRoleGrantNotices, keyed by the row's id) from the
-- team and onboarding actions and the daily billing sweep, and marks it sent.

create table public.role_grant_notices (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  member_user_id uuid not null,
  -- super_admin when they became one; otherwise each of admin, hr, finance gained.
  pack public.membership_role not null
    constraint role_grant_notices_pack check (pack in ('super_admin', 'admin', 'hr', 'finance')),
  -- Who made the change, when someone signed in did (null for the secret key or the database).
  actor_id uuid,
  -- HR or Finance a super admin gave: an owner must confirm it before it approves payroll or
  -- bank changes.
  needs_payroll_confirmation boolean not null default false,
  created_at timestamptz not null default now(),
  -- Owners already emailed for this row, so a retry doesn't email them again (review L2).
  sent_to uuid[] not null default '{}',
  -- Every owner's email went: the sweep stops retrying.
  notified_at timestamptz
);

create index role_grant_notices_due_idx
  on public.role_grant_notices (created_at)
  where notified_at is null;
create index role_grant_notices_org_idx on public.role_grant_notices (organisation_id, created_at desc);

comment on table public.role_grant_notices is
  'CR.2 (review M1): sensitive grants every owner is emailed about. Written only by the memberships trigger; the server marks each sent once.';

alter table public.role_grant_notices enable row level security;
revoke all on table public.role_grant_notices from public, anon, authenticated, service_role;
grant select on table public.role_grant_notices to authenticated, service_role;

-- Owners read their company's notices; nobody signed in writes them.
create policy role_grant_notices_select on public.role_grant_notices
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner'])));

-- Insert-only, except adding owners emailed and marking the row sent, once. Never deleted.
create function private.role_grant_notices_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and (new.id, new.organisation_id, new.member_user_id, new.pack, new.actor_id,
        new.needs_payroll_confirmation, new.created_at)
      is not distinct from
        (old.id, old.organisation_id, old.member_user_id, old.pack, old.actor_id,
        old.needs_payroll_confirmation, old.created_at)
    and old.notified_at is null
    and new.sent_to @> old.sent_to then
    return new;
  end if;
  raise exception 'Grant notices are kept as history.' using errcode = 'MLCR8';
end;
$$;

create trigger role_grant_notices_guard
  before update or delete on public.role_grant_notices
  for each row execute function private.role_grant_notices_guard();
create trigger role_grant_notices_no_truncate
  before truncate on public.role_grant_notices
  for each statement execute function private.role_grant_notices_guard();
alter table public.role_grant_notices enable always trigger role_grant_notices_guard;
alter table public.role_grant_notices enable always trigger role_grant_notices_no_truncate;

-- AFTER INSERT or UPDATE on memberships: the sensitive packs this change gave.
create function private.memberships_role_grant_notice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.membership_role[] := case when tg_op = 'INSERT' then '{}' else old.packs end;
  -- The request's JWT role, as in memberships_payroll_confirm (re-review L-2).
  v_jwt_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  );
  v_secret boolean := current_user = 'service_role'
    or coalesce(v_jwt_role = 'service_role', false);
  -- A new membership's giver is its created_by (the inviter, or the self-onboarding approver).
  -- The secret key names nobody: its created_by is ignored, so no email names a faked giver.
  v_actor uuid := case
    when v_secret then null
    when tg_op = 'INSERT' then coalesce(new.created_by, auth.uid())
    else auth.uid()
  end;
  v_pack public.membership_role;
begin
  if 'super_admin' = any (new.packs) and not ('super_admin' = any (v_old)) then
    insert into public.role_grant_notices (organisation_id, member_user_id, pack, actor_id)
    values (new.organisation_id, new.user_id, 'super_admin', v_actor);
    return null;
  end if;
  foreach v_pack in array array['admin', 'hr', 'finance']::public.membership_role[] loop
    if v_pack = any (new.packs) and not (v_pack = any (v_old)) then
      insert into public.role_grant_notices
        (organisation_id, member_user_id, pack, actor_id, needs_payroll_confirmation)
      values (new.organisation_id, new.user_id, v_pack, v_actor,
        v_pack in ('hr', 'finance') and new.payroll_approver_confirmed_at is null);
    end if;
  end loop;
  return null;
end;
$$;

revoke all on function private.memberships_role_grant_notice() from public, anon, authenticated;

create trigger memberships_role_grant_notice
  after insert or update of role, packs, custom_role_id on public.memberships
  for each row execute function private.memberships_role_grant_notice();
alter table public.memberships enable always trigger memberships_role_grant_notice;

-- For the email sweep (secret key): unsent notices from the last 7 days (a failed send is retried
-- that long), oldest first.
create function private.role_grant_notices_due(p_organisation_id uuid)
returns table (
  id uuid,
  organisation_id uuid,
  member_user_id uuid,
  pack public.membership_role,
  actor_id uuid,
  needs_payroll_confirmation boolean,
  sent_to uuid[]
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    raise exception 'Only the server reads grant notices.' using errcode = '42501';
  end if;
  return query
  select n.id, n.organisation_id, n.member_user_id, n.pack, n.actor_id,
    n.needs_payroll_confirmation, n.sent_to
  from public.role_grant_notices n
  where n.notified_at is null
    and n.created_at > now() - interval '7 days'
    and (p_organisation_id is null or n.organisation_id = p_organisation_id)
  order by n.created_at
  limit 200;
end;
$$;

create function private.mark_role_grant_notice_sent(p_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    raise exception 'Only the server marks grant notices.' using errcode = '42501';
  end if;
  update public.role_grant_notices n
  set notified_at = now()
  where n.id = p_id and n.notified_at is null;
end;
$$;

-- One owner's email for this row went.
create function private.mark_role_grant_notice_recipient(p_id uuid, p_recipient uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    raise exception 'Only the server marks grant notices.' using errcode = '42501';
  end if;
  update public.role_grant_notices n
  set sent_to = n.sent_to || p_recipient
  where n.id = p_id and n.notified_at is null and not (p_recipient = any (n.sent_to));
end;
$$;

create function public.mark_role_grant_notice_recipient(p_id uuid, p_recipient uuid)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.mark_role_grant_notice_recipient(p_id, p_recipient)
$$;

create function public.role_grant_notices_due(p_organisation_id uuid)
returns table (
  id uuid,
  organisation_id uuid,
  member_user_id uuid,
  pack public.membership_role,
  actor_id uuid,
  needs_payroll_confirmation boolean,
  sent_to uuid[]
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.role_grant_notices_due(p_organisation_id)
$$;

create function public.mark_role_grant_notice_sent(p_id uuid)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.mark_role_grant_notice_sent(p_id)
$$;

revoke all on function private.role_grant_notices_due(uuid) from public, anon, authenticated;
grant execute on function private.role_grant_notices_due(uuid) to service_role;
revoke all on function public.role_grant_notices_due(uuid) from public, anon, authenticated;
grant execute on function public.role_grant_notices_due(uuid) to service_role;
revoke all on function private.mark_role_grant_notice_sent(uuid) from public, anon, authenticated;
grant execute on function private.mark_role_grant_notice_sent(uuid) to service_role;
revoke all on function public.mark_role_grant_notice_sent(uuid) from public, anon, authenticated;
grant execute on function public.mark_role_grant_notice_sent(uuid) to service_role;
revoke all on function private.mark_role_grant_notice_recipient(uuid, uuid)
  from public, anon, authenticated;
grant execute on function private.mark_role_grant_notice_recipient(uuid, uuid) to service_role;
revoke all on function public.mark_role_grant_notice_recipient(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.mark_role_grant_notice_recipient(uuid, uuid) to service_role;
