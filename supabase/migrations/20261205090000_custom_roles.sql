-- Slice CR.3 (docs/ROLES.md): custom roles. Owners and super admins create, edit and archive a
-- company's own roles (a name plus packs), at most 20 in use per company, and give them in invites
-- and role changes (p_custom_role_id, from CR.2).
--
-- Owner decisions (3 Dec 2026):
--   1. Archiving a custom role is refused while anyone holds it (MLCU3). An owner or super admin
--      moves those members to another role first. Pending invites to it are cancelled.
--   2. Only owners add the admin, hr or finance pack to a custom role (MLCU4). A super admin
--      creates and edits roles without adding those packs.
--   3. The admin pack in a custom role makes its holders team managers, as the built-in Admin role
--      does: private.assert_team_level already reads packs, so nothing changes here for it.
--
-- Also:
--   - A change that would leave a payroll run in review with no approver, or an approved run
--     with no one to release it, other than the people who prepared or changed it
--     (private.payroll_run_touchers) and, for release, the maker of its bank file, is refused
--     (MLCU5). It covers custom-role edits, role changes and removals, each under one per-company
--     lock (review M1 and money L1).
--   - Role names refuse Unicode format characters and the names of the built-in roles (review
--     L2). A pack edit never confirms a holder who was waiting for an owner (review L3).
--   - The join page's lookup returns the custom role's name (review L4).
--   - Payroll notices go to approvers by a definer function that skips the run's touchers and
--     unconfirmed Finance (money L2).
--   - CR.2 re-review L-A: an invite to a custom role keeps the role's packs when it is sent
--     (membership_invites.custom_role_packs, refreshed by a resend, which re-checks the sender).
--     At acceptance, an owner's invite counts as confirmed for HR and Finance only if the role
--     holds no hr or finance it didn't hold when the invite was sent; otherwise the member waits
--     for an owner's confirmation in Settings, Team, as for a super admin's grant.
--   - The packs trigger locks the custom role it reads (for share), so an archive (for update)
--     and an assignment never cross: whichever comes second sees the other.
--   - Lira never manages roles: every function here refuses a Lira card request, and the app's
--     capabilities are agent: false.
--
-- custom_roles keeps no write grants: every write goes through these definer functions, and its
-- audit trigger (20261204180100) writes who, what, before and after. No new table.
--
-- Error codes (MLCU, custom roles): MLCU1 name in use, MLCU2 20 roles in use, MLCU3 someone holds
-- the role, MLCU4 owner-only pack, MLCU5 a payroll run would lose its last approver, MLCU6 the
-- role is archived.

-- ---------------------------------------------------------------------------------------------
-- 1. Invites keep the custom role's packs when sent (re-review L-A)
-- ---------------------------------------------------------------------------------------------

alter table public.membership_invites
  add column custom_role_packs public.membership_role[],
  add constraint membership_invites_custom_role_packs
    check (custom_role_packs is null or role = 'custom');

comment on column public.membership_invites.custom_role_packs is
  'CR.3: the custom role''s packs when the invite was sent (or last resent). At acceptance, hr or finance the role gained since leaves the member waiting for an owner''s confirmation.';

-- True when a pending invite of this user to this custom role was sent while the role held fewer
-- of hr and finance than `p_packs` (or kept no packs at all). Read by memberships_payroll_confirm
-- when an invite is accepted: the membership row is inserted before the invite is marked used.
create function private.invite_role_gained_confirmable(
  p_organisation_id uuid,
  p_user_id uuid,
  p_custom_role_id uuid,
  p_packs public.membership_role[]
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.membership_invites i
    join auth.users u on lower(u.email) = i.email
    where i.organisation_id = p_organisation_id
      and u.id = p_user_id
      and i.role = 'custom'
      and i.custom_role_id = p_custom_role_id
      and i.accepted_at is null
      and i.revoked_at is null
      and (
        i.custom_role_packs is null
        or not (
          array(select p from unnest(p_packs) p where p in ('hr', 'finance'))
            <@ i.custom_role_packs
        )
      )
  )
$$;

revoke all on function private.invite_role_gained_confirmable(uuid, uuid, uuid, public.membership_role[])
  from public, anon, authenticated;

-- From 20261204180200_super_admin.sql, plus: a new custom membership an owner gave through an
-- invite is unconfirmed when the role gained hr or finance after the invite was sent.
create or replace function private.memberships_payroll_confirm()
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
  -- CR.3 review L3: a custom role's pack edit (the same role before and after) never confirms a
  -- holder who held hr or finance unconfirmed before it; they still wait for an owner.
  if tg_op = 'UPDATE' and new.role = old.role
    and new.custom_role_id is not distinct from old.custom_role_id
    and cardinality(v_old) > 0 and old.payroll_approver_confirmed_at is null then
    new.payroll_approver_confirmed_at := null;
    new.payroll_approver_confirmed_by := null;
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
  elsif tg_op = 'INSERT' and new.role = 'custom'
    and private.invite_role_gained_confirmable(
      new.organisation_id, new.user_id, new.custom_role_id, new.packs) then
    -- CR.3 (re-review L-A): the owner's invite was for the role as it was; hr or finance added
    -- since waits for an owner's confirmation.
    new.payroll_approver_confirmed_at := null;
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

-- From 20261204180100_membership_packs.sql, plus `for share` on the custom role it reads, so an
-- assignment waits for an archive or an edit in progress and then reads the role as it stands.
create or replace function private.memberships_packs()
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
    where r.organisation_id = new.organisation_id and r.id = new.custom_role_id
    for share;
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

-- ---------------------------------------------------------------------------------------------
-- 2. Invites: create and resend keep the role's packs (each from 20261204180200)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.create_membership_invite_impl(p_organisation_id uuid, p_email text, p_role membership_role, p_custom_role_id uuid DEFAULT NULL::uuid)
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
  v_role_packs public.membership_role[];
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
    -- CR.3 (re-review L-A): the role's packs as they are now, kept on the invite.
    select r.packs into v_role_packs
    from public.custom_roles r
    where r.organisation_id = p_organisation_id and r.id = p_custom_role_id
    for share;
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
    organisation_id, email, role, token_hash, created_by, custom_role_id, custom_role_packs
  )
  values (
    p_organisation_id,
    v_email,
    p_role,
    encode(extensions.digest(v_token, 'sha256'), 'hex'),
    uid,
    case when p_role = 'custom' then p_custom_role_id end,
    case when p_role = 'custom' then v_role_packs end
  );

  return v_token;
end;
$function$;

-- A resend makes the resender the inviter (CR.2), so the invite now stands for the role's packs
-- as the resender sees them: refreshed here. Also refuses a custom role archived since.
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
  v_role_packs public.membership_role[];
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

  -- CR.3 review L1: a custom invite's role first (for share), then the invite, the order an
  -- archive takes (the role for update, then its invites), so the two can't deadlock.
  perform 1
  from public.custom_roles r
  join public.membership_invites i on i.custom_role_id = r.id
  where i.id = p_invite_id
    and i.organisation_id = p_organisation_id
    and r.organisation_id = p_organisation_id
  for share of r;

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
  if inv.role = 'custom' then
    perform private.assert_custom_role_grantable(p_organisation_id, inv.custom_role_id);
    select r.packs into v_role_packs
    from public.custom_roles r
    where r.organisation_id = p_organisation_id and r.id = inv.custom_role_id
    for share;
  end if;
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
      created_by = case when inv.role = 'owner' then inv.created_by else uid end,
      custom_role_packs = case when inv.role = 'custom' then v_role_packs end
  where i.id = inv.id
  returning i.expires_at into v_expires_at;

  return query select v_token, inv.email, inv.role, v_expires_at;
end;
$function$;

-- ---------------------------------------------------------------------------------------------
-- 3. Helpers
-- ---------------------------------------------------------------------------------------------

-- The packs only a strict owner adds to a custom role (owner decision 2).
create function private.custom_role_owner_packs()
returns public.membership_role[]
language sql
immutable
set search_path = ''
as $$
  select array['admin', 'hr', 'finance']::public.membership_role[]
$$;

revoke all on function private.custom_role_owner_packs() from public, anon;
grant execute on function private.custom_role_owner_packs() to authenticated, service_role;

-- Owners and super admins manage custom roles, signed in, never through a Lira card. Locks the
-- caller's membership for share (private.assert_team_level), so their own role can't change
-- under them.
create function private.assert_custom_role_manager(p_organisation_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_card text;
begin
  begin
    v_card := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-metalira-lira-card';
  exception when others then
    v_card := 'unreadable';
  end;
  if v_card is not null then
    raise exception 'Roles are managed on Settings, Team, not through Lira.' using errcode = '42501';
  end if;
  perform private.assert_team_level(p_organisation_id, 'sensitive');
  return auth.uid();
end;
$$;

revoke all on function private.assert_custom_role_manager(uuid) from public, anon;
grant execute on function private.assert_custom_role_manager(uuid) to authenticated;

-- Packs written out in a fixed order, without repeats; refuses an empty list or one outside the
-- five a custom role may hold (the table's check says the same, less kindly).
create function private.custom_role_clean_packs(p_packs public.membership_role[])
returns public.membership_role[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_allowed constant public.membership_role[] :=
    array['admin', 'hr', 'finance', 'ops_manager', 'line_manager']::public.membership_role[];
  v_clean public.membership_role[];
begin
  if p_packs is null or cardinality(p_packs) = 0 then
    raise exception 'choose at least one area of work for the role' using errcode = '22023';
  end if;
  if not (p_packs <@ v_allowed) or array_position(p_packs, null) is not null then
    raise exception 'choose from admin, HR, finance, operations manager and line manager'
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

-- The built-in roles' names as the app shows them, lower case (src/lib/team.ts keeps the same
-- list in RESERVED_ROLE_NAMES; a unit test compares them).
create function private.reserved_role_names()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'owner', 'super admin', 'admin', 'hr', 'finance', 'operations manager', 'ops manager',
    'line manager', 'supervisor', 'crew supervisor', 'worker', 'client approver', 'custom role',
    'guard', 'cleaner'
  ]
$$;

revoke all on function private.reserved_role_names() from public, anon;
grant execute on function private.reserved_role_names() to authenticated;

-- A role name: trimmed, 1 to 60 characters, no control or format characters (review L2), and
-- not the name of a built-in role, in any case.
create function private.custom_role_clean_name(p_name text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  -- NFKC first (re-review L4), so full-width letters and compatibility spaces read as their
  -- plain forms, then every whitespace run, Unicode spaces included, becomes one space.
  -- Cross-script look-alikes (a Cyrillic letter for a Latin one) are accepted, as decided.
  v_name text := btrim(regexp_replace(
    normalize(coalesce(p_name, ''), NFKC),
    '[[:space:]\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+', ' ', 'g'));
begin
  if char_length(v_name) not between 1 and 60 then
    raise exception 'give the role a name of 1 to 60 characters' using errcode = '22023';
  end if;
  if v_name ~ '[[:cntrl:]]'
    -- Unicode format characters (category Cf): soft hyphen, bidi and zero-width marks, tags.
    or v_name ~ '[\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890-\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0001\U000E0020-\U000E007F]' then
    raise exception 'use letters, numbers and punctuation in the role name' using errcode = '22023';
  end if;
  if lower(v_name) = any (private.reserved_role_names()) then
    raise exception 'that name belongs to a built-in role: choose another' using errcode = 'MLCU7';
  end if;
  return v_name;
end;
$$;

revoke all on function private.custom_role_clean_name(text) from public, anon;
grant execute on function private.custom_role_clean_name(text) to authenticated;

-- The company's payroll runs that nobody left could take forward (reviews M1 and money L1): a run
-- in review with no possible approver, or an approved run with no one who could release it.
-- Approvers and releasers are owners, super admins and Finance members whose access counts for
-- payroll (private.payroll_approver_confirmed), never the people who prepared or changed the run
-- (private.payroll_run_touchers); for release, never the maker of its active bank file either.
create function private.runs_without_approver(p_organisation_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(r.id order by r.id), '{}')
  from public.payroll_runs r
  where r.organisation_id = p_organisation_id
    and r.status in ('review', 'approved')
    and not exists (
      select 1
      from public.memberships m
      where m.organisation_id = p_organisation_id
        and private.payroll_approver_confirmed(p_organisation_id, m.user_id)
        and not (m.user_id = any (private.payroll_run_touchers(p_organisation_id, r.id)))
        and (
          r.status = 'review'
          or not exists (
            select 1
            from public.payout_batches b
            where b.organisation_id = p_organisation_id
              and b.run_id = r.id
              and b.status = 'active'
              and b.made_by = m.user_id
          )
        )
    )
$$;

revoke all on function private.runs_without_approver(uuid) from public, anon, authenticated;

-- One per-company lock for every change that can take an approver away (a custom role's edit,
-- a role change, a removal) and for the custom role cap, then the runs nobody could take forward
-- now. Always taken before any row lock, so the paths queue instead of deadlocking.
create function private.approver_guard_begin(p_organisation_id uuid)
returns uuid[]
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('custom_roles:' || p_organisation_id::text, 0));
  return private.runs_without_approver(p_organisation_id);
end;
$$;

-- Refuses the change when it left a payroll run with nobody to take it forward that had one
-- before.
create function private.approver_guard_end(p_organisation_id uuid, p_before uuid[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from unnest(private.runs_without_approver(p_organisation_id)) a
    where not (a = any (coalesce(p_before, '{}')))
  ) then
    raise exception 'A payroll run in review or waiting for release would have no one left to approve or release it but the people who prepared it. Approve, release or return it first, or keep Finance with someone else.'
      using errcode = 'MLCU5';
  end if;
end;
$$;

revoke all on function private.approver_guard_begin(uuid) from public, anon, authenticated;
revoke all on function private.approver_guard_end(uuid, uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Create, edit and archive
-- ---------------------------------------------------------------------------------------------

create function private.create_custom_role_impl(
  p_organisation_id uuid,
  p_name text,
  p_packs public.membership_role[]
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text := private.custom_role_clean_name(p_name);
  v_packs public.membership_role[] := private.custom_role_clean_packs(p_packs);
  v_id uuid;
begin
  -- Lock order (re-review L1): membership through user_org_ids (no row lock), then the
  -- per-company lock, then the manager check, which locks the caller's membership for share.
  -- One at a time per company, so the cap holds.
  if p_organisation_id is null or not (p_organisation_id in (select private.user_org_ids())) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('custom_roles:' || p_organisation_id::text, 0));
  perform private.assert_custom_role_manager(p_organisation_id);
  if v_packs && private.custom_role_owner_packs() and not private.is_owner(p_organisation_id) then
    raise exception 'Only an owner can give a role the Admin, HR or Finance area.'
      using errcode = 'MLCU4';
  end if;
  if (
    select count(*) from public.custom_roles r
    where r.organisation_id = p_organisation_id and r.archived_at is null
  ) >= 20 then
    raise exception 'Your company has 20 roles. Archive one you no longer use first.'
      using errcode = 'MLCU2';
  end if;
  begin
    insert into public.custom_roles (organisation_id, name, packs, created_by)
    values (p_organisation_id, v_name, v_packs, auth.uid())
    returning id into v_id;
  exception when unique_violation then
    raise exception 'A role with that name already exists.' using errcode = 'MLCU1';
  end;
  return v_id;
end;
$$;

create function private.update_custom_role_impl(
  p_organisation_id uuid,
  p_custom_role_id uuid,
  p_name text,
  p_packs public.membership_role[]
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text := private.custom_role_clean_name(p_name);
  v_packs public.membership_role[] := private.custom_role_clean_packs(p_packs);
  r public.custom_roles%rowtype;
  v_before uuid[];
begin
  -- Lock order (review M1, re-review L1): membership through user_org_ids (no row lock), then
  -- the per-company lock, then the manager check (the caller's membership for share), then the
  -- role: assignments (memberships_packs, for share) wait for this edit.
  if p_organisation_id is null or not (p_organisation_id in (select private.user_org_ids())) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  v_before := private.approver_guard_begin(p_organisation_id);
  perform private.assert_custom_role_manager(p_organisation_id);
  select * into r
  from public.custom_roles x
  where x.organisation_id = p_organisation_id and x.id = p_custom_role_id
  for update;
  if not found then
    raise exception 'That role wasn''t found.' using errcode = 'P0002';
  end if;
  if r.archived_at is not null then
    raise exception 'That role is archived.' using errcode = 'MLCU6';
  end if;
  -- Owner decision 2: adding admin, hr or finance is owner-only. Taking them away, renaming and
  -- the other packs are open to a super admin too.
  if exists (
    select 1 from unnest(v_packs) p
    where p = any (private.custom_role_owner_packs()) and not (p = any (r.packs))
  ) and not private.is_owner(p_organisation_id) then
    raise exception 'Only an owner can give a role the Admin, HR or Finance area.'
      using errcode = 'MLCU4';
  end if;
  if v_name = r.name and v_packs = r.packs then
    return;
  end if;

  begin
    -- Its packs follow to every member holding it (custom_roles_propagate_packs), and the
    -- membership triggers record approver changes and the owners' grant notices.
    update public.custom_roles x
    set name = v_name, packs = v_packs
    where x.id = r.id;
  exception when unique_violation then
    raise exception 'A role with that name already exists.' using errcode = 'MLCU1';
  end;
  perform private.approver_guard_end(p_organisation_id, v_before);
end;
$$;

create function private.archive_custom_role_impl(p_organisation_id uuid, p_custom_role_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r public.custom_roles%rowtype;
  v_holders integer;
begin
  perform private.assert_custom_role_manager(p_organisation_id);
  select * into r
  from public.custom_roles x
  where x.organisation_id = p_organisation_id and x.id = p_custom_role_id
  for update;
  if not found then
    raise exception 'That role wasn''t found.' using errcode = 'P0002';
  end if;
  if r.archived_at is not null then
    return;
  end if;
  -- Owner decision 1: refused while anyone holds it.
  select count(*) into v_holders
  from public.memberships m
  where m.organisation_id = p_organisation_id and m.custom_role_id = r.id;
  if v_holders > 0 then
    raise exception 'Someone still has this role. Give them another role first.'
      using errcode = 'MLCU3', detail = v_holders::text;
  end if;
  -- Pending invites to it can't be accepted once it is archived: cancel them now.
  update public.membership_invites i
  set revoked_at = now(), revoked_by = auth.uid()
  where i.organisation_id = p_organisation_id
    and i.custom_role_id = r.id
    and i.accepted_at is null
    and i.revoked_at is null;
  update public.custom_roles x
  set archived_at = now()
  where x.id = r.id;
end;
$$;

create function public.create_custom_role(
  p_organisation_id uuid,
  p_name text,
  p_packs public.membership_role[]
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.create_custom_role_impl(p_organisation_id, p_name, p_packs)
$$;

create function public.update_custom_role(
  p_organisation_id uuid,
  p_custom_role_id uuid,
  p_name text,
  p_packs public.membership_role[]
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.update_custom_role_impl(p_organisation_id, p_custom_role_id, p_name, p_packs)
$$;

create function public.archive_custom_role(p_organisation_id uuid, p_custom_role_id uuid)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.archive_custom_role_impl(p_organisation_id, p_custom_role_id)
$$;

revoke all on function private.create_custom_role_impl(uuid, text, public.membership_role[]) from public, anon;
revoke all on function private.update_custom_role_impl(uuid, uuid, text, public.membership_role[]) from public, anon;
revoke all on function private.archive_custom_role_impl(uuid, uuid) from public, anon;
revoke all on function public.create_custom_role(uuid, text, public.membership_role[]) from public, anon;
revoke all on function public.update_custom_role(uuid, uuid, text, public.membership_role[]) from public, anon;
revoke all on function public.archive_custom_role(uuid, uuid) from public, anon;
grant execute on function private.create_custom_role_impl(uuid, text, public.membership_role[]) to authenticated;
grant execute on function private.update_custom_role_impl(uuid, uuid, text, public.membership_role[]) to authenticated;
grant execute on function private.archive_custom_role_impl(uuid, uuid) to authenticated;
grant execute on function public.create_custom_role(uuid, text, public.membership_role[]) to authenticated;
grant execute on function public.update_custom_role(uuid, uuid, text, public.membership_role[]) to authenticated;
grant execute on function public.archive_custom_role(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. Role changes and removals keep an approver (reviews M1 and money L1)
-- ---------------------------------------------------------------------------------------------
-- The 20261204180200 and 20261117120000 functions are kept as they are, renamed, and called
-- inside the per-company lock with the same before and after check as a custom role's edit.

alter function private.change_member_role_impl(uuid, uuid, public.membership_role, uuid)
  rename to change_member_role_unguarded;
alter function private.remove_member_impl(uuid, uuid)
  rename to remove_member_unguarded;
revoke all on function private.change_member_role_unguarded(uuid, uuid, public.membership_role, uuid)
  from public, anon, authenticated;
revoke all on function private.remove_member_unguarded(uuid, uuid)
  from public, anon, authenticated;

create function private.change_member_role_impl(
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
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_before uuid[];
begin
  -- Only a member takes the company's lock; the renamed function checks the rest.
  if p_organisation_id is null or not (p_organisation_id in (select private.user_org_ids())) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  v_before := private.approver_guard_begin(p_organisation_id);
  return query
    select * from private.change_member_role_unguarded(
      p_organisation_id, p_membership_id, p_role, p_custom_role_id);
  perform private.approver_guard_end(p_organisation_id, v_before);
end;
$$;

create function private.remove_member_impl(p_organisation_id uuid, p_membership_id uuid)
returns table (
  member_user_id uuid,
  member_email text,
  member_name text,
  old_role public.membership_role
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_before uuid[];
begin
  if p_organisation_id is null or not (p_organisation_id in (select private.user_org_ids())) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  v_before := private.approver_guard_begin(p_organisation_id);
  return query select * from private.remove_member_unguarded(p_organisation_id, p_membership_id);
  perform private.approver_guard_end(p_organisation_id, v_before);
end;
$$;

revoke all on function private.change_member_role_impl(uuid, uuid, public.membership_role, uuid)
  from public, anon;
revoke all on function private.remove_member_impl(uuid, uuid) from public, anon;
grant execute on function private.change_member_role_impl(uuid, uuid, public.membership_role, uuid)
  to authenticated;
grant execute on function private.remove_member_impl(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5b. Owner changes keep an approver too (re-review M1)
-- ---------------------------------------------------------------------------------------------
-- Removing or demoting an owner changes memberships through private.owner_change_apply, from a
-- request (when it applies at once) or an approval. The 20261118120000 functions are kept as they
-- are, renamed, and called inside the per-company lock with the same before and after check.
-- The lock comes first, before private.lock_owners and any row lock.

alter function private.request_owner_change_impl(
  uuid, public.owner_change_kind, uuid, text, public.membership_role, text
) rename to request_owner_change_unguarded;
alter function private.decide_owner_change_impl(uuid, uuid, text)
  rename to decide_owner_change_unguarded;
revoke all on function private.request_owner_change_unguarded(
  uuid, public.owner_change_kind, uuid, text, public.membership_role, text
) from public, anon, authenticated;
revoke all on function private.decide_owner_change_unguarded(uuid, uuid, text)
  from public, anon, authenticated;

create function private.request_owner_change_impl(
  p_organisation_id uuid,
  p_kind public.owner_change_kind,
  p_membership_id uuid,
  p_email text,
  p_new_role public.membership_role,
  p_reason text
)
returns table (
  change_id uuid,
  change_status public.owner_change_status,
  invite_token text
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_before uuid[];
begin
  if auth.uid() is null or p_organisation_id is null
    or not (p_organisation_id in (select private.user_org_ids())) then
    raise exception 'only an owner can change who owns the company' using errcode = '42501';
  end if;
  v_before := private.approver_guard_begin(p_organisation_id);
  return query
    select * from private.request_owner_change_unguarded(
      p_organisation_id, p_kind, p_membership_id, p_email, p_new_role, p_reason);
  perform private.approver_guard_end(p_organisation_id, v_before);
end;
$$;

create function private.decide_owner_change_impl(
  p_organisation_id uuid,
  p_change_id uuid,
  p_decision text
)
returns table (
  change_id uuid,
  change_status public.owner_change_status,
  invite_token text
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_before uuid[];
begin
  if auth.uid() is null then
    raise exception 'sign in to change the owners' using errcode = '42501';
  end if;
  if p_organisation_id is null or not (p_organisation_id in (select private.user_org_ids())) then
    raise exception 'only an owner can change who owns the company' using errcode = '42501';
  end if;
  v_before := private.approver_guard_begin(p_organisation_id);
  return query
    select * from private.decide_owner_change_unguarded(p_organisation_id, p_change_id, p_decision);
  perform private.approver_guard_end(p_organisation_id, v_before);
end;
$$;

revoke all on function private.request_owner_change_impl(
  uuid, public.owner_change_kind, uuid, text, public.membership_role, text
) from public, anon;
revoke all on function private.decide_owner_change_impl(uuid, uuid, text) from public, anon;
grant execute on function private.request_owner_change_impl(
  uuid, public.owner_change_kind, uuid, text, public.membership_role, text
) to authenticated;
grant execute on function private.decide_owner_change_impl(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. The join page names the custom role (review L4; from 20261118120000, plus its name)
-- ---------------------------------------------------------------------------------------------

drop function public.membership_invite_lookup(text);
drop function private.membership_invite_lookup_impl(text);

create function private.membership_invite_lookup_impl(p_token text)
returns table (
  invite_id uuid,
  organisation_id uuid,
  organisation_name text,
  email text,
  role public.membership_role,
  inviter_name text,
  expires_at timestamptz,
  state text,
  invited_at timestamptz,
  custom_role_name text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    i.id,
    i.organisation_id,
    o.name,
    i.email,
    i.role,
    p.full_name,
    i.expires_at,
    case
      when i.accepted_at is not null then 'accepted'
      when i.revoked_at is not null then 'revoked'
      when i.expires_at <= now() then 'expired'
      else 'pending'
    end,
    i.created_at,
    cr.name
  from public.membership_invites i
  join public.organisations o on o.id = i.organisation_id
  left join public.profiles p on p.user_id = i.created_by
  left join public.custom_roles cr
    on cr.organisation_id = i.organisation_id and cr.id = i.custom_role_id
  where p_token ~ '^[0-9a-f]{64}$'
    and i.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
$$;

create function public.membership_invite_lookup(p_token text)
returns table (
  invite_id uuid,
  organisation_id uuid,
  organisation_name text,
  email text,
  role public.membership_role,
  inviter_name text,
  expires_at timestamptz,
  state text,
  invited_at timestamptz,
  custom_role_name text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.membership_invite_lookup_impl(p_token)
$$;

revoke all on function private.membership_invite_lookup_impl(text) from public, anon, authenticated;
revoke all on function public.membership_invite_lookup(text) from public, anon, authenticated;
grant execute on function private.membership_invite_lookup_impl(text) to service_role;
grant execute on function public.membership_invite_lookup(text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 7. Who hears that a run waits for approval (money L2)
-- ---------------------------------------------------------------------------------------------
-- Members who could approve it: owners, super admins and confirmed Finance
-- (private.payroll_approver_confirmed), never the people who prepared or changed it. Owners come
-- first, then super admins, then Finance, oldest membership first, so the app's cap of 5 keeps
-- the owners. Server only (the system's secret-key client).

create function private.payroll_run_notice_approvers(p_organisation_id uuid, p_run_id uuid)
returns table (user_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select m.user_id
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and private.payroll_approver_confirmed(p_organisation_id, m.user_id)
    and not (m.user_id = any (private.payroll_run_touchers(p_organisation_id, p_run_id)))
  order by
    ('owner' = any (m.packs)) desc,
    ('super_admin' = any (m.packs)) desc,
    m.created_at,
    m.user_id
$$;

create function public.payroll_run_notice_approvers(p_organisation_id uuid, p_run_id uuid)
returns table (user_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.payroll_run_notice_approvers(p_organisation_id, p_run_id)
$$;

revoke all on function private.payroll_run_notice_approvers(uuid, uuid) from public, anon, authenticated;
revoke all on function public.payroll_run_notice_approvers(uuid, uuid) from public, anon, authenticated;
grant execute on function private.payroll_run_notice_approvers(uuid, uuid) to service_role;
grant execute on function public.payroll_run_notice_approvers(uuid, uuid) to service_role;

comment on table public.custom_roles is
  'A company''s own roles (CR.3): a name plus packs, areas and the Lira switch. At most 20 in use per '
  'company. Written only by public.create_custom_role, update_custom_role and archive_custom_role '
  '(owners and super admins); members point at one with memberships.custom_role_id.';
