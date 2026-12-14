-- Slice AP.5: the admin portal's support desk (docs/ADMIN_PORTAL.md "What AP.5 built").
--
-- Owner decisions (13 Dec 2026, "Support desk only"): admins never look inside a customer account
-- (no impersonation, no customer screens). The support desk finds one person in one chosen company
-- by an exact email address or staff ID, shows only their name, email, roles and areas and their
-- sign-in status, and offers a few fixes: send a pending invite again, email a link to choose a new
-- password to the person's own address, lift a sign-in or PIN lockout, and sign the person out
-- everywhere. Owner and support admins ('support' capability). Every lookup and fix is in the
-- platform log and in the company's own audit_log as "Metalira support" (no admin's id); a company
-- the admin belongs to is refused (MLPAC), and so is a person who shares any company with the admin.
-- Lira is never involved (MLPA0).
--
-- 1. private.platform_support_invite_links: an invite a support admin asked to send again, waiting
--    for the server (secret key) to give it a fresh link, once (the AP.3 pattern: the token is made
--    on the server and only its sha256 reaches the database; no admin ever holds a token).
-- 2. The lookup (platform_admin_support_find), its exact fields, and its limit (60 an hour an
--    admin, MLPX4).
-- 3. The fixes, each with a reason (MLPAJ), 30 an hour an admin (MLPXA):
--    platform_admin_support_resend_manager_invite, platform_admin_support_resend_worker_invite,
--    platform_support_invite_issue and platform_support_invite_commit (secret key only),
--    platform_admin_support_reset_link (and platform_support_password_link_failed, secret key),
--    platform_admin_support_unlock_sign_in, platform_admin_support_unlock_pin,
--    platform_admin_support_sign_out.
-- 4. The company problems panel (platform_admin_support_problems): counts and status only.
--
-- Refusals MLPX4 to MLPXA (docs/ADMIN_PORTAL.md "Refusals").

-- ---------------------------------------------------------------------------------------------
-- 1. Invites waiting for a fresh link
-- ---------------------------------------------------------------------------------------------

create table private.platform_support_invite_links (
  id uuid primary key default gen_random_uuid(),
  kind text not null constraint platform_support_invite_links_kind check (kind in ('manager', 'worker')),
  -- A manager invite: the membership invite to send again. A worker invite: the new invite's id,
  -- made by the server once the email went.
  invite_id uuid not null,
  worker_id uuid,
  -- The customer company (no foreign key, no organisation_id column: Metalira's own record).
  subject_organisation_id uuid not null,
  asked_by uuid not null,
  asked_at timestamptz not null default now(),
  -- Review L3: two steps. Issued: the server made the link (its hash and end are kept here, the
  -- invite is unchanged, so the old link still works). Committed: the email went, and only then
  -- does the invite take the new link.
  issued_at timestamptz,
  token_hash text constraint platform_support_invite_links_hash check (token_hash ~ '^[0-9a-f]{64}$'),
  link_expires_at timestamptz,
  committed_at timestamptz,
  constraint platform_support_invite_links_worker check ((kind = 'worker') = (worker_id is not null)),
  constraint platform_support_invite_links_issued check (
    (issued_at is null) = (token_hash is null) and (issued_at is null) = (link_expires_at is null)
    and (committed_at is null or issued_at is not null)
  )
);
create index platform_support_invite_links_invite_idx
  on private.platform_support_invite_links (invite_id, asked_at desc);
revoke all on table private.platform_support_invite_links from public, anon, authenticated, service_role;

-- Issued once, then committed once; nothing else ever changes; never deleted.
create function private.platform_support_invite_links_issue_once()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_steps constant text[] := array['issued_at', 'token_hash', 'link_expires_at', 'committed_at'];
begin
  if (to_jsonb(new) - v_steps) is distinct from (to_jsonb(old) - v_steps)
    or not (
      -- Issue: from nothing to issued, not committed.
      (old.issued_at is null and new.issued_at is not null and new.committed_at is null)
      -- Commit: an issued link, its issue unchanged, committed once.
      or (old.issued_at is not null and old.committed_at is null and new.committed_at is not null
        and new.issued_at = old.issued_at and new.token_hash = old.token_hash
        and new.link_expires_at = old.link_expires_at)
    ) then
    raise exception 'A support invite link is only ever issued, then committed, once.' using errcode = 'MLPAE';
  end if;
  return new;
end;
$$;

revoke all on function private.platform_support_invite_links_issue_once() from public, anon, authenticated;

create trigger platform_support_invite_links_update_guard
  before update on private.platform_support_invite_links
  for each row execute function private.platform_support_invite_links_issue_once();
create trigger platform_support_invite_links_delete_guard
  before delete on private.platform_support_invite_links
  for each row
  when (not private.deleting_company())
  execute function private.platform_admin_kept();
create trigger platform_support_invite_links_no_truncate
  before truncate on private.platform_support_invite_links
  for each statement execute function private.append_only_no_truncate();

alter table private.platform_support_invite_links
  enable always trigger platform_support_invite_links_update_guard;
alter table private.platform_support_invite_links
  enable always trigger platform_support_invite_links_delete_guard;
alter table private.platform_support_invite_links
  enable always trigger platform_support_invite_links_no_truncate;

-- The limits count the platform log by actor and action.
create index platform_admin_actions_actor_idx
  on private.platform_admin_actions (actor_user_id, action, created_at)
  where actor_user_id is not null;
create index platform_admin_actions_target_idx
  on private.platform_admin_actions (target_user_id, action, created_at)
  where target_user_id is not null;

-- ---------------------------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------------------------

-- One row in the company's own audit_log about a person, as "Metalira support" (the support
-- actor trigger of AP.3 blanks the actor; the setting is on from platform_admin_company_for_action).
create function private.platform_support_audit(
  p_organisation_id uuid,
  p_action text,
  p_entity text,
  p_entity_id uuid,
  p_after jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform set_config('metalira.platform_support', 'on', true);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (p_organisation_id, null, p_action, p_entity, p_entity_id, null, p_after, 'Metalira support');
end;
$$;

revoke all on function private.platform_support_audit(uuid, text, text, uuid, jsonb) from public, anon, authenticated;

-- The support fixes logged in the platform log (the 30-an-hour limit counts these).
create function private.platform_support_fix_actions()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'support.invite_resent', 'support.worker_invite_resent', 'support.password_link_sent',
    'support.sign_in_unlocked', 'support.pin_unlocked', 'support.signed_out'
  ]
$$;

revoke all on function private.platform_support_fix_actions() from public, anon, authenticated;

-- At most 30 fixes an admin in an hour (MLPXA).
create function private.platform_support_fix_rate(p_admin uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('platform_support_fix:' || p_admin::text, 0));
  if (
    select count(*) from private.platform_admin_actions a
    where a.actor_user_id = p_admin and a.action = any (private.platform_support_fix_actions())
      and a.created_at > now() - interval '1 hour'
  ) >= 30 then
    raise exception 'You made 30 support fixes in the last hour.' using errcode = 'MLPXA';
  end if;
end;
$$;

revoke all on function private.platform_support_fix_rate(uuid) from public, anon, authenticated;

-- Review M2, L2, L7: how many times one login had a fix of this kind in 24 hours (counted from the
-- platform log's target; a password link that didn't go is left out, review L2), at most p_cap
-- (MLPXA). Serialised per login and kind.
create function private.platform_support_login_rate(p_user_id uuid, p_action text, p_cap integer)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('platform_support_login:' || p_action || ':' || p_user_id::text, 0));
  if (
    select count(*) from private.platform_admin_actions a
    where a.target_user_id = p_user_id and a.action = p_action
      and a.created_at > now() - interval '24 hours'
      and not exists (
        select 1 from private.platform_admin_actions f
        where f.action = 'support.password_link_failed' and f.target_user_id = p_user_id
          and (f.after ->> 'log_id')::bigint = a.id
      )
  ) >= p_cap then
    raise exception 'A support limit for this person is reached.' using errcode = 'MLPXA';
  end if;
end;
$$;

revoke all on function private.platform_support_login_rate(uuid, text, integer) from public, anon, authenticated;

-- One platform log row for a support action, returning its id (review L6: the target text is left
-- empty; the person is the target login and the ids in `after`).
create function private.platform_support_log(
  p_action text,
  p_target_user_id uuid,
  p_after jsonb,
  p_reason text,
  p_organisation_id uuid
)
returns bigint
language sql
volatile
security definer
set search_path = ''
as $$
  insert into private.platform_admin_actions (
    actor_user_id, action, subject_organisation_id, target_user_id, target, before, after, reason
  ) values (
    auth.uid(), p_action, p_organisation_id, p_target_user_id, null, null, p_after, p_reason
  )
  returning id
$$;

revoke all on function private.platform_support_log(text, uuid, jsonb, text, uuid) from public, anon, authenticated;

-- Why a login is out of the support desk's reach, or null: a platform admin's (MLPX6), the admin's
-- own or one sharing any company with the admin (MLPAC).
create function private.platform_support_login_refusal(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_user_id is null then null
    when exists (
      select 1 from private.platform_admins a where a.user_id = p_user_id and a.removed_at is null
    ) then 'MLPX6'
    when p_user_id = auth.uid() or exists (
      select 1 from public.memberships mine
      join public.memberships theirs on theirs.organisation_id = mine.organisation_id
      where mine.user_id = auth.uid() and theirs.user_id = p_user_id
    ) then 'MLPAC'
  end
$$;

revoke all on function private.platform_support_login_refusal(uuid) from public, anon, authenticated;

-- A login a fix touches: never a platform admin's (MLPX6), never one that shares any company with the
-- admin, or the admin's own (MLPAC).
create function private.platform_support_login_outside(p_user_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  case private.platform_support_login_refusal(p_user_id)
    when 'MLPX6' then
      raise exception 'That login is a Metalira admin''s.' using errcode = 'MLPX6';
    when 'MLPAC' then
      raise exception 'You belong to this person''s company, so another admin must do this.'
        using errcode = 'MLPAC';
    else
      null;
  end case;
end;
$$;

revoke all on function private.platform_support_login_outside(uuid) from public, anon, authenticated;

-- The login a fix is for: a member of this company (a manager login when p_manager_only), and
-- outside the admin's reach as above.
create function private.platform_support_login_target(
  p_organisation_id uuid,
  p_user_id uuid,
  p_manager_only boolean
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_user_id is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_user_id
      and (not p_manager_only or m.role <> 'worker')
  ) or (p_manager_only and private.platform_admin_is_worker_login(p_user_id)) then
    raise exception 'That person can''t be changed from the support desk.' using errcode = 'MLPX6';
  end if;
  perform private.platform_support_login_outside(p_user_id);
end;
$$;

revoke all on function private.platform_support_login_target(uuid, uuid, boolean) from public, anon, authenticated;

-- 9.0's password attempt counter keys an address as this hash (password_sign_in_lock_notice).
create function private.platform_support_sign_in_key(p_email text)
returns text
language sql
immutable
set search_path = ''
as $$
  select 'email:' || encode(
    sha256(convert_to('password-sign-in:email:' || lower(btrim(coalesce(p_email, ''))), 'UTF8')),
    'hex'
  )
$$;

revoke all on function private.platform_support_sign_in_key(text) from public, anon, authenticated;

-- A login's display name (profiles, else the sign-up name).
create function private.platform_support_login_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select nullif(btrim(p.full_name), '') from public.profiles p where p.user_id = p_user_id),
    (select nullif(btrim(u.raw_user_meta_data ->> 'full_name'), '') from auth.users u where u.id = p_user_id)
  )
$$;

revoke all on function private.platform_support_login_name(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. The lookup
-- ---------------------------------------------------------------------------------------------

-- A manager login's section: roles (packs) and areas, status, last sign-in, 9.0's lock.
create function private.platform_support_manager_section(p_membership public.memberships)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user auth.users;
  v_role public.custom_roles;
  v_key text;
begin
  select * into v_user from auth.users u where u.id = p_membership.user_id;
  if p_membership.custom_role_id is not null then
    select * into v_role from public.custom_roles r
    where r.organisation_id = p_membership.organisation_id and r.id = p_membership.custom_role_id;
  end if;
  v_key := private.platform_support_sign_in_key(v_user.email);
  return jsonb_build_object(
    'user_id', p_membership.user_id,
    'roles', to_jsonb(p_membership.packs::text[]),
    'custom_role', v_role.name,
    -- A custom role shows the areas it lists; a built-in role shows every area (null).
    'areas', case when v_role.id is null then null else to_jsonb(v_role.areas) end,
    'status', case when v_user.last_sign_in_at is null then 'never_signed_in' else 'signed_up' end,
    'member_since', p_membership.created_at,
    'last_sign_in_at', v_user.last_sign_in_at,
    'sign_in_locked_until', (
      select max(l.locked_until) from private.password_sign_in_locks l
      where l.key = v_key and l.locked_until > now()
    ),
    'failed_sign_ins_15m', (
      select count(*) from private.password_sign_in_attempts a
      where a.key = v_key and a.outcome = 'failed' and a.at > now() - interval '15 minutes'
    )
  );
end;
$$;

revoke all on function private.platform_support_manager_section(public.memberships) from public, anon, authenticated;

-- A worker's section: PIN set or locked, last app sign-in, last clock-in (time and site name only,
-- never coordinates), the worker invite, notices read, lockouts and flagged punches in 7 days.
create function private.platform_support_worker_section(p_worker public.workers)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cred public.worker_credentials;
  v_invite public.worker_invites;
  v_in_at timestamptz;
  v_in_site text;
begin
  select * into v_cred from public.worker_credentials c
  where c.organisation_id = p_worker.organisation_id and c.worker_id = p_worker.id;
  select * into v_invite from public.worker_invites i
  where i.organisation_id = p_worker.organisation_id and i.worker_id = p_worker.id
  order by i.created_at desc, i.id desc limit 1;
  select p.recorded_at, s.name into v_in_at, v_in_site
  from public.punches p
  left join public.sites s on s.id = p.site_id
  where p.organisation_id = p_worker.organisation_id and p.worker_id = p_worker.id and p.kind = 'in'
  order by p.recorded_at desc limit 1;
  return jsonb_build_object(
    'worker_id', p_worker.id,
    'staff_id', p_worker.staff_id,
    'status', p_worker.status,
    'login_user_id', v_cred.auth_user_id,
    'pin_set', v_cred.pin_set_at is not null,
    'pin_set_at', v_cred.pin_set_at,
    'pin_locked_until', case when v_cred.locked_until > now() then v_cred.locked_until end,
    'pin_held', v_cred.held_at is not null,
    'failed_pins', coalesce(v_cred.failed_attempts, 0),
    'last_app_sign_in_at', v_cred.last_sign_in_at,
    'last_clock_in_at', v_in_at,
    'last_clock_in_site', v_in_site,
    'invite', case when v_invite.id is null then null else jsonb_build_object(
      'state', case
        when v_invite.used_at is not null then 'used'
        when v_invite.revoked_at is not null then 'cancelled'
        when v_invite.expires_at <= now() then 'expired'
        else 'pending' end,
      'sent_at', v_invite.created_at,
      'expires_at', v_invite.expires_at
    ) end,
    'can_resend_invite', p_worker.status = 'active' and p_worker.email is not null
      and v_invite.id is not null
      and not private.list_bulk_worker_signed_up(p_worker.organisation_id, p_worker.id),
    'notices', coalesce((
      select jsonb_agg(jsonb_build_object(
          'kind', c.kind, 'version', c.notice_version, 'read_at', c.accepted_at,
          'withdrawn_at', c.withdrawn_at) order by c.kind)
      from (
        select distinct on (x.kind) x.kind, x.notice_version, x.accepted_at, x.withdrawn_at
        from public.worker_consents x
        where x.organisation_id = p_worker.organisation_id and x.worker_id = p_worker.id
        order by x.kind, x.accepted_at desc
      ) c), '[]'::jsonb),
    'lockouts_7d', (
      select count(*) from public.audit_log a
      where a.action = 'worker_auth.locked' and a.entity_id = p_worker.id
        and a.organisation_id = p_worker.organisation_id and a.at > now() - interval '7 days'
    ),
    -- Clock-in refusals aren't stored (a refused punch is never written), so the punches the
    -- worker sent in 7 days that carry flags: codes only (src/lib/punches/flags.ts).
    'recent_flags', coalesce((
      select jsonb_agg(jsonb_build_object('at', f.recorded_at, 'kind', f.kind, 'flags', to_jsonb(f.flags))
        order by f.recorded_at desc)
      from (
        select p.recorded_at, p.kind, p.flags from public.punches p
        where p.organisation_id = p_worker.organisation_id and p.worker_id = p_worker.id
          and p.recorded_at > now() - interval '7 days' and cardinality(p.flags) > 0
        order by p.recorded_at desc limit 20
      ) f), '[]'::jsonb)
  );
end;
$$;

revoke all on function private.platform_support_worker_section(public.workers) from public, anon, authenticated;

-- Review M1: a manager invite support may deliver again: pending and not expired (re-delivery
-- only: an expired invite needs the company to send a new one), never an owner or super admin
-- invite, never one for the Admin, HR or Finance packs (built in or through a custom role: their
-- delivery stays with the company), the custom role not archived, the address not a member yet,
-- the company not banned.
create function private.platform_support_invite_resendable(p_invite public.membership_invites)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_invite.id is not null
    and p_invite.accepted_at is null and p_invite.revoked_at is null
    and p_invite.expires_at > now()
    and not p_invite.provisioned
    and p_invite.role::text not in ('owner', 'super_admin')
    and not (array[p_invite.role] && private.custom_role_owner_packs())
    and not private.company_banned(p_invite.organisation_id)
    and (
      p_invite.custom_role_id is null
      or exists (
        select 1 from public.custom_roles r
        where r.organisation_id = p_invite.organisation_id and r.id = p_invite.custom_role_id
          and r.archived_at is null and not (r.packs && private.custom_role_owner_packs())
      )
    )
    and not exists (
      select 1 from public.memberships m join auth.users u on u.id = m.user_id
      where m.organisation_id = p_invite.organisation_id and lower(u.email::text) = lower(p_invite.email)
    )
$$;

revoke all on function private.platform_support_invite_resendable(public.membership_invites) from public, anon, authenticated;

-- Finds one person in the chosen company by an exact email address (a manager login, a pending
-- manager invite, or a worker's email) or staff ID. Owner and support admins; 60 lookups an hour an
-- admin (MLPX4); a person whose login is a Metalira admin's (MLPX6) or shares a company with the
-- admin (MLPAC, review L4) is refused; every lookup in the platform log (no typed text, review L6)
-- and the company's audit_log.
create function private.platform_admin_support_find(p_organisation_id uuid, p_query text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('support');
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_q text := btrim(coalesce(p_query, ''));
  v_by text;
  v_member public.memberships;
  v_worker public.workers;
  v_invite public.membership_invites;
  v_invite_role public.custom_roles;
  v_found boolean;
  v_kind text;
  v_entity text := 'organisations';
  v_entity_id uuid := p_organisation_id;
  v_target uuid;
  v_refused text;
  v_out jsonb;
begin
  if v_q like '%@%' then
    v_q := lower(v_q);
    if char_length(v_q) > 320 or v_q !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
      raise exception 'Type an exact email address or staff ID.' using errcode = 'MLPX5';
    end if;
    v_by := 'email';
  else
    if v_q !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$' then
      raise exception 'Type an exact email address or staff ID.' using errcode = 'MLPX5';
    end if;
    v_by := 'staff_id';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('platform_support_lookup:' || v_me::text, 0));
  if (
    select count(*) from private.platform_admin_actions a
    where a.actor_user_id = v_me and a.action = 'support.person_looked_up'
      and a.created_at > now() - interval '1 hour'
  ) >= 60 then
    raise exception 'You looked up 60 people in the last hour.' using errcode = 'MLPX4';
  end if;

  if v_by = 'email' then
    select m.* into v_member
    from public.memberships m
    join auth.users u on u.id = m.user_id
    where m.organisation_id = p_organisation_id and lower(u.email::text) = v_q and m.role <> 'worker'
    order by m.created_at limit 1;
    if v_member.worker_id is not null then
      select w.* into v_worker from public.workers w
      where w.organisation_id = p_organisation_id and w.id = v_member.worker_id;
    elsif v_member.id is null then
      select w.* into v_worker from public.workers w
      where w.organisation_id = p_organisation_id and lower(w.email) = v_q
      order by (w.status = 'active') desc, w.created_at desc limit 1;
    end if;
    if v_member.id is null then
      select i.* into v_invite from public.membership_invites i
      where i.organisation_id = p_organisation_id and lower(i.email) = v_q
        and i.accepted_at is null and i.revoked_at is null
      order by i.created_at desc limit 1;
    end if;
  else
    -- Review L5: the form of workers_staff_id_key (organisation_id, lower(staff_id)).
    select w.* into v_worker from public.workers w
    where w.organisation_id = p_organisation_id and lower(w.staff_id) = lower(v_q);
    if v_worker.id is not null then
      select m.* into v_member from public.memberships m
      where m.organisation_id = p_organisation_id and m.worker_id = v_worker.id and m.role <> 'worker'
      order by m.created_at limit 1;
    end if;
  end if;

  if v_invite.id is not null and v_invite.custom_role_id is not null then
    select * into v_invite_role from public.custom_roles r
    where r.organisation_id = p_organisation_id and r.id = v_invite.custom_role_id;
  end if;

  v_found := v_member.id is not null or v_worker.id is not null or v_invite.id is not null;
  v_kind := case
    when v_member.id is not null then 'manager'
    when v_worker.id is not null then 'worker'
    when v_invite.id is not null then 'invite'
  end;
  if v_member.id is not null then
    v_entity := 'profiles'; v_entity_id := v_member.user_id; v_target := v_member.user_id;
  elsif v_worker.id is not null then
    v_entity := 'workers'; v_entity_id := v_worker.id;
    select c.auth_user_id into v_target from public.worker_credentials c
    where c.organisation_id = p_organisation_id and c.worker_id = v_worker.id;
  elsif v_invite.id is not null then
    v_entity := 'membership_invites'; v_entity_id := v_invite.id;
    select u.id into v_target from auth.users u where lower(u.email::text) = lower(v_invite.email)
    order by u.created_at limit 1;
  end if;
  -- Review L4: as every fix, never a Metalira admin's login or someone in the admin's own
  -- companies (a linked worker record's login too). Re-review N-L2: a refusal is a result, not an
  -- error, so the look-up still counts against the limit and is logged; no person details.
  v_refused := private.platform_support_login_refusal(v_target);
  if v_refused is null and v_worker.id is not null and v_member.id is not null then
    select private.platform_support_login_refusal(c.auth_user_id) into v_refused
    from public.worker_credentials c
    where c.organisation_id = p_organisation_id and c.worker_id = v_worker.id;
  end if;
  if v_refused is not null then
    perform private.platform_support_log('support.person_looked_up', v_target,
      jsonb_build_object('by', v_by, 'found', true, 'kind', v_kind, 'refused', v_refused),
      null, p_organisation_id);
    perform private.platform_support_audit(p_organisation_id, 'metalira_support.person_looked_up',
      'organisations', p_organisation_id, jsonb_build_object('by', v_by, 'refused', true));
    return jsonb_build_object('found', true, 'by', v_by, 'refused', v_refused, 'name', null,
      'email', null, 'manager', null, 'invite', null, 'worker', null);
  end if;

  v_out := jsonb_build_object(
    'found', v_found,
    'by', v_by,
    'refused', null,
    'name', case
      when v_member.id is not null then private.platform_support_login_name(v_member.user_id)
      when v_worker.id is not null then nullif(btrim(concat_ws(' ', v_worker.first_name, v_worker.last_name)), '')
    end,
    'email', case
      when v_member.id is not null then (select lower(u.email::text) from auth.users u where u.id = v_member.user_id)
      when v_worker.id is not null then lower(v_worker.email)
      when v_invite.id is not null then lower(v_invite.email)
    end,
    'manager', case when v_member.id is null then null
      else private.platform_support_manager_section(v_member) end,
    'invite', case when v_invite.id is null then null else jsonb_build_object(
      'invite_id', v_invite.id,
      'role', v_invite.role::text,
      'custom_role', v_invite_role.name,
      'sent_at', v_invite.sent_at,
      'expires_at', v_invite.expires_at,
      'expired', v_invite.expires_at <= now(),
      'can_resend', private.platform_support_invite_resendable(v_invite)
    ) end,
    'worker', case when v_worker.id is null then null
      else private.platform_support_worker_section(v_worker) end
  );

  -- Review L6: no typed text in the log; the person is the target login and the ids.
  perform private.platform_support_log('support.person_looked_up', v_target,
    jsonb_build_object('by', v_by, 'found', v_found, 'kind', v_kind,
      'worker_id', v_worker.id, 'invite_id', v_invite.id),
    null, p_organisation_id);
  perform private.platform_support_audit(p_organisation_id, 'metalira_support.person_looked_up',
    v_entity, v_entity_id, jsonb_build_object('by', v_by, 'found', v_found));
  return v_out;
end;
$$;

revoke all on function private.platform_admin_support_find(uuid, text) from public, anon;
grant execute on function private.platform_admin_support_find(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Fixes
-- ---------------------------------------------------------------------------------------------

-- Deliver a pending manager invite again (re-delivery only, review M1: private.platform_support_
-- invite_resendable, MLPX7). Counted by the customer app's own team invite limits (50 a company
-- and 20 a sender a day). The server makes a link (platform_support_invite_issue), emails it, and
-- only then does the invite take it (platform_support_invite_commit); the old link works until
-- then.
create function private.platform_admin_support_resend_manager_invite(
  p_organisation_id uuid,
  p_invite_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('support');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_inv public.membership_invites;
  v_link uuid;
begin
  perform private.platform_support_fix_rate(v_me);
  select * into v_inv from public.membership_invites i
  where i.id = p_invite_id and i.organisation_id = p_organisation_id
  for update;
  if not private.platform_support_invite_resendable(v_inv) then
    raise exception 'There is no invite waiting that support can send again.' using errcode = 'MLPX7';
  end if;
  begin
    perform private.record_team_invite_send(p_organisation_id);
  exception when sqlstate 'MLTM9' then
    raise exception 'The company''s invite limit for today is reached.' using errcode = 'MLPXA';
  end;
  insert into private.platform_support_invite_links (kind, invite_id, subject_organisation_id, asked_by)
  values ('manager', v_inv.id, p_organisation_id, v_me)
  returning id into v_link;
  perform private.platform_support_audit(p_organisation_id, 'metalira_support.invite_resent',
    'membership_invites', v_inv.id, jsonb_build_object('role', v_inv.role::text));
  perform private.platform_support_log('support.invite_resent', null,
    jsonb_build_object('invite_id', v_inv.id, 'link_id', v_link), v_reason, p_organisation_id);
  return jsonb_build_object('link_id', v_link, 'invite_id', v_inv.id);
end;
$$;

revoke all on function private.platform_admin_support_resend_manager_invite(uuid, uuid, text) from public, anon;
grant execute on function private.platform_admin_support_resend_manager_invite(uuid, uuid, text) to authenticated;

-- Send a worker invite again, by the rules of the customer app's own resend (list_bulk): an active
-- worker with an email address, invited before and not signed up yet; one resend a worker a day,
-- 20 resends a company a day, inside the shared manager email caps (the claim is spent here: an
-- email that then fails leaves the old link working, and the next resend waits until tomorrow).
-- The server makes the new link, emails it, and only then makes the new invite.
create function private.platform_admin_support_resend_worker_invite(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('support');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_worker public.workers;
  v_ref uuid;
  v_invite uuid := gen_random_uuid();
  v_link uuid;
begin
  perform private.platform_support_fix_rate(v_me);
  select * into v_worker from public.workers w
  where w.organisation_id = p_organisation_id and w.id = p_worker_id
  for update;
  if v_worker.id is null or v_worker.status <> 'active' or v_worker.email is null
    or private.company_banned(p_organisation_id)
    or not exists (
      select 1 from public.worker_invites i
      where i.organisation_id = p_organisation_id and i.worker_id = p_worker_id
    )
    or private.list_bulk_worker_signed_up(p_organisation_id, p_worker_id) then
    raise exception 'There is no worker invite that support can send again.' using errcode = 'MLPX7';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('inbox_email_cap', 0));
  v_ref := private.list_bulk_resend_ref(p_organisation_id, p_worker_id);
  -- Nested: the claim is made only once the other checks passed.
  if exists (select 1 from public.manager_emails e where e.kind = 'worker_invite_resend' and e.ref_id = v_ref)
    or (
      select count(*) from public.manager_emails e
      where e.organisation_id = p_organisation_id and e.kind = 'worker_invite_resend'
        and e.created_at > now() - interval '24 hours'
    ) >= 20 then
    raise exception 'This worker''s invite went today, or the company''s email limit is reached.'
      using errcode = 'MLPXA';
  end if;
  if not private.claim_manager_email(p_organisation_id, 'worker_invite_resend', v_ref, 1, 30, 80) then
    raise exception 'This worker''s invite went today, or the company''s email limit is reached.'
      using errcode = 'MLPXA';
  end if;
  insert into private.platform_support_invite_links (kind, invite_id, worker_id, subject_organisation_id, asked_by)
  values ('worker', v_invite, p_worker_id, p_organisation_id, v_me)
  returning id into v_link;
  perform private.platform_support_audit(p_organisation_id, 'metalira_support.worker_invite_resent',
    'workers', p_worker_id, null);
  perform private.platform_support_log('support.worker_invite_resent', null,
    jsonb_build_object('worker_id', p_worker_id, 'invite_id', v_invite, 'link_id', v_link),
    v_reason, p_organisation_id);
  return jsonb_build_object('link_id', v_link, 'invite_id', v_invite);
end;
$$;

revoke all on function private.platform_admin_support_resend_worker_invite(uuid, uuid, text) from public, anon;
grant execute on function private.platform_admin_support_resend_worker_invite(uuid, uuid, text) to authenticated;

-- Server only (secret key), step 1: within 15 minutes of the ask, once, records the new link's
-- hash and its 7 days on the support row and returns what the email needs. The invite itself is
-- unchanged, so the old link keeps working if the email fails (review L3).
create function private.platform_support_invite_issue(p_link_id uuid, p_token_hash text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_link private.platform_support_invite_links;
  v_inv public.membership_invites;
  v_worker public.workers;
  v_org public.organisations;
  v_expires timestamptz := now() + interval '7 days';
  v_role_name text;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'give a token hash' using errcode = '22023';
  end if;
  select * into v_link from private.platform_support_invite_links l where l.id = p_link_id for update;
  if v_link.id is null or v_link.issued_at is not null or v_link.asked_at < now() - interval '15 minutes' then
    raise exception 'That invite can no longer be used.' using errcode = 'MLPAF';
  end if;
  select * into v_org from public.organisations o where o.id = v_link.subject_organisation_id;
  if v_org.id is null or private.company_banned(v_org.id) then
    raise exception 'That invite can no longer be used.' using errcode = 'MLPAF';
  end if;

  if v_link.kind = 'manager' then
    select * into v_inv from public.membership_invites i
    where i.id = v_link.invite_id and i.organisation_id = v_org.id;
    if not private.platform_support_invite_resendable(v_inv) then
      raise exception 'That invite can no longer be used.' using errcode = 'MLPAF';
    end if;
    if v_inv.custom_role_id is not null then
      select r.name into v_role_name from public.custom_roles r
      where r.organisation_id = v_org.id and r.id = v_inv.custom_role_id;
    end if;
  else
    select * into v_worker from public.workers w
    where w.organisation_id = v_org.id and w.id = v_link.worker_id;
    if v_worker.id is null or v_worker.status <> 'active' or v_worker.email is null
      or private.list_bulk_worker_signed_up(v_org.id, v_worker.id) then
      raise exception 'That invite can no longer be used.' using errcode = 'MLPAF';
    end if;
  end if;

  update private.platform_support_invite_links l
  set issued_at = now(), token_hash = p_token_hash, link_expires_at = v_expires
  where l.id = p_link_id;

  if v_link.kind = 'manager' then
    return jsonb_build_object(
      'kind', 'manager',
      'invite_id', v_inv.id,
      'email', lower(v_inv.email),
      'organisation_name', v_org.name,
      'role', v_inv.role::text,
      'custom_role', v_role_name,
      'inviter_name', case when v_inv.created_by is null then null
        else private.platform_support_login_name(v_inv.created_by) end,
      'expires_at', v_expires
    );
  end if;
  return jsonb_build_object(
    'kind', 'worker',
    'invite_id', v_link.invite_id,
    'email', lower(v_worker.email),
    'organisation_name', v_org.name,
    'company_code', v_org.company_code,
    'first_name', v_worker.first_name,
    'staff_id', v_worker.staff_id,
    'expires_at', v_expires
  );
end;
$$;

revoke all on function private.platform_support_invite_issue(uuid, text) from public, anon, authenticated;
grant execute on function private.platform_support_invite_issue(uuid, text) to service_role;

-- Server only (secret key), step 2, after the email went: within 15 minutes of the issue, once,
-- the invite takes the new link. A manager invite: the new hash, its 7 days, and the custom role's
-- packs as they are now (review L8, as the customer app's resend refreshes them; every check of
-- step 1 again). A worker: the open invites are cancelled and the new one is made.
create function private.platform_support_invite_commit(p_link_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_link private.platform_support_invite_links;
  v_inv public.membership_invites;
  v_worker public.workers;
  v_packs public.membership_role[];
begin
  select * into v_link from private.platform_support_invite_links l where l.id = p_link_id for update;
  if v_link.id is null or v_link.issued_at is null or v_link.committed_at is not null
    or v_link.issued_at < now() - interval '15 minutes'
    or private.company_banned(v_link.subject_organisation_id) then
    raise exception 'That invite can no longer be used.' using errcode = 'MLPAF';
  end if;
  update private.platform_support_invite_links l set committed_at = now() where l.id = p_link_id;
  -- The rows below are the customer's.
  perform set_config('metalira.platform_support', 'on', true);

  if v_link.kind = 'manager' then
    perform 1 from public.custom_roles r
    join public.membership_invites i on i.custom_role_id = r.id
    where i.id = v_link.invite_id and r.organisation_id = v_link.subject_organisation_id
    for share of r;
    select * into v_inv from public.membership_invites i
    where i.id = v_link.invite_id and i.organisation_id = v_link.subject_organisation_id
    for update;
    if not private.platform_support_invite_resendable(v_inv) then
      raise exception 'That invite can no longer be used.' using errcode = 'MLPAF';
    end if;
    if v_inv.custom_role_id is not null then
      select r.packs into v_packs from public.custom_roles r
      where r.organisation_id = v_inv.organisation_id and r.id = v_inv.custom_role_id;
    end if;
    update public.membership_invites i
    set token_hash = v_link.token_hash, sent_at = now(), expires_at = v_link.link_expires_at,
      custom_role_packs = case when v_inv.role = 'custom' then v_packs else i.custom_role_packs end
    where i.id = v_inv.id;
    return;
  end if;

  select * into v_worker from public.workers w
  where w.organisation_id = v_link.subject_organisation_id and w.id = v_link.worker_id
  for update;
  if v_worker.id is null or v_worker.status <> 'active' or v_worker.email is null
    or private.list_bulk_worker_signed_up(v_worker.organisation_id, v_worker.id) then
    raise exception 'That invite can no longer be used.' using errcode = 'MLPAF';
  end if;
  update public.worker_invites i
  set revoked_at = now()
  where i.organisation_id = v_worker.organisation_id and i.worker_id = v_worker.id
    and i.used_at is null and i.revoked_at is null;
  insert into public.worker_invites (id, organisation_id, worker_id, token_hash, sent_via, created_by, expires_at)
  values (v_link.invite_id, v_worker.organisation_id, v_worker.id, v_link.token_hash, 'email', null,
    v_link.link_expires_at);
end;
$$;

revoke all on function private.platform_support_invite_commit(uuid) from public, anon, authenticated;
grant execute on function private.platform_support_invite_commit(uuid) to service_role;

-- A link to choose a new password, to the person's own address (the server sends it with the
-- customer app's own set-password link; an admin never sees or sets a password). Manager logins
-- only, never a platform admin's; 3 a login a day (links that didn't go aren't counted, review L2).
-- With p_dry_run, every check and nothing written: the server checks the customer app's own email
-- link limit between the two calls, so the logs and the cap hold only links that went to Supabase.
create function private.platform_admin_support_reset_link(
  p_organisation_id uuid,
  p_user_id uuid,
  p_reason text,
  p_dry_run boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('support');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_email text;
  v_log bigint;
begin
  perform private.platform_support_fix_rate(v_me);
  perform private.platform_support_login_target(p_organisation_id, p_user_id, true);
  select lower(u.email::text) into v_email from auth.users u where u.id = p_user_id;
  if v_email is null or private.company_banned(p_organisation_id) then
    raise exception 'That person can''t be changed from the support desk.' using errcode = 'MLPX6';
  end if;
  perform private.platform_support_login_rate(p_user_id, 'support.password_link_sent', 3);
  -- Re-review N-L1: a dry run says only that the link may go; the address comes from the logged
  -- call (or the server's own secret-key read), never from an unlogged one.
  if coalesce(p_dry_run, false) then
    return jsonb_build_object('ok', true);
  end if;
  perform private.platform_support_audit(p_organisation_id, 'metalira_support.password_link_sent',
    'profiles', p_user_id, null);
  v_log := private.platform_support_log('support.password_link_sent', p_user_id, null, v_reason,
    p_organisation_id);
  return jsonb_build_object('email', v_email, 'log_id', v_log);
end;
$$;

revoke all on function private.platform_admin_support_reset_link(uuid, uuid, text, boolean) from public, anon;
grant execute on function private.platform_admin_support_reset_link(uuid, uuid, text, boolean) to authenticated;

-- Server only (secret key): Supabase Auth didn't take a password link the support desk logged, so
-- the log says so and the link stops counting against the person's 3 a day (review L2). Once a
-- link.
create function private.platform_support_password_link_failed(p_log_id bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row private.platform_admin_actions;
begin
  select * into v_row from private.platform_admin_actions a
  where a.id = p_log_id and a.action = 'support.password_link_sent'
    and a.created_at > now() - interval '15 minutes';
  if v_row.id is null or exists (
    select 1 from private.platform_admin_actions f
    where f.action = 'support.password_link_failed' and f.target_user_id = v_row.target_user_id
      and (f.after ->> 'log_id')::bigint = p_log_id
  ) then
    raise exception 'That password link can''t be marked.' using errcode = '22023';
  end if;
  insert into private.platform_admin_actions (
    actor_user_id, action, subject_organisation_id, target_user_id, target, before, after, reason
  ) values (
    v_row.actor_user_id, 'support.password_link_failed', v_row.subject_organisation_id,
    v_row.target_user_id, null, null, jsonb_build_object('log_id', p_log_id), null
  );
  -- The company's own log says so too (its "sent" row stays: the log is insert-only).
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (v_row.subject_organisation_id, null, 'metalira_support.password_link_not_sent', 'profiles',
    v_row.target_user_id, null, null, 'Metalira support');
end;
$$;

revoke all on function private.platform_support_password_link_failed(bigint) from public, anon, authenticated;
grant execute on function private.platform_support_password_link_failed(bigint) to service_role;

-- Lifts 9.0's password sign-in lock for a manager login: the lock ends now and the address's
-- attempts are cleared (as a right password clears them). The network address's count stays. At
-- most 2 a login in 24 hours (review M2, MLPXA); the server emails the login's own address.
create function private.platform_admin_support_unlock_sign_in(
  p_organisation_id uuid,
  p_user_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('support');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_email text;
  v_key text;
  v_until timestamptz;
  v_log bigint;
begin
  perform private.platform_support_fix_rate(v_me);
  perform private.platform_support_login_target(p_organisation_id, p_user_id, true);
  perform private.platform_support_login_rate(p_user_id, 'support.sign_in_unlocked', 2);
  select lower(u.email::text) into v_email from auth.users u where u.id = p_user_id;
  v_key := private.platform_support_sign_in_key(v_email);
  perform pg_advisory_xact_lock(hashtextextended('password_sign_in:' || v_key, 0));
  select max(l.locked_until) into v_until from private.password_sign_in_locks l
  where l.key = v_key and l.locked_until > now();
  if v_until is null then
    raise exception 'Sign-in isn''t locked.' using errcode = 'MLPX8';
  end if;
  update private.password_sign_in_locks l set locked_until = now()
  where l.key = v_key and l.locked_until > now();
  delete from private.password_sign_in_attempts a where a.key = v_key;
  perform private.platform_support_audit(p_organisation_id, 'metalira_support.sign_in_unlocked',
    'profiles', p_user_id, jsonb_build_object('locked_until', v_until));
  v_log := private.platform_support_log('support.sign_in_unlocked', p_user_id,
    jsonb_build_object('locked_until', v_until), v_reason, p_organisation_id);
  return jsonb_build_object('locked_until', v_until, 'email', v_email, 'log_id', v_log,
    'organisation_name', v_org.name);
end;
$$;

revoke all on function private.platform_admin_support_unlock_sign_in(uuid, uuid, text) from public, anon;
grant execute on function private.platform_admin_support_unlock_sign_in(uuid, uuid, text) to authenticated;

-- Lifts a worker's 15-minute PIN lock, exactly as "Unlock sign-in" on the worker page does
-- (unlock_worker_sign_in_impl): failed tries to 0 and the lock cleared; never a hold (3 lockouts
-- in 24 hours, MLPX9: a new PIN from an HR invite), never a leaver's.
create function private.platform_admin_support_unlock_pin(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_reason text
)
returns timestamptz
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('support');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_worker public.workers;
  v_cred public.worker_credentials;
begin
  perform private.platform_support_fix_rate(v_me);
  select * into v_worker from public.workers w
  where w.organisation_id = p_organisation_id and w.id = p_worker_id;
  if v_worker.id is null then
    raise exception 'That person can''t be changed from the support desk.' using errcode = 'MLPX6';
  end if;
  select * into v_cred from public.worker_credentials c
  where c.organisation_id = p_organisation_id and c.worker_id = p_worker_id
  for update;
  if v_cred.id is not null then
    perform private.platform_support_login_outside(v_cred.auth_user_id);
  end if;
  if v_worker.status <> 'active' or v_cred.id is null then
    raise exception 'Sign-in isn''t locked.' using errcode = 'MLPX8';
  end if;
  if v_cred.held_at is not null then
    raise exception 'Sign-in was locked 3 times in 24 hours: HR sends a new invite.' using errcode = 'MLPX9';
  end if;
  if v_cred.locked_until is null or v_cred.locked_until <= now() then
    raise exception 'Sign-in isn''t locked.' using errcode = 'MLPX8';
  end if;
  update public.worker_credentials c
  set failed_attempts = 0, locked_until = null
  where c.id = v_cred.id;
  perform private.platform_support_audit(p_organisation_id, 'metalira_support.worker_sign_in_unlocked',
    'workers', p_worker_id,
    jsonb_build_object('locked_until', v_cred.locked_until, 'failed_attempts', v_cred.failed_attempts));
  perform private.platform_support_log('support.pin_unlocked', v_cred.auth_user_id,
    jsonb_build_object('worker_id', p_worker_id, 'locked_until', v_cred.locked_until), v_reason,
    p_organisation_id);
  return v_cred.locked_until;
end;
$$;

revoke all on function private.platform_admin_support_unlock_pin(uuid, uuid, text) from public, anon;
grant execute on function private.platform_admin_support_unlock_pin(uuid, uuid, text) to authenticated;

-- Signs one login out everywhere: every session of that login, and nobody else's. A manager login
-- or a worker's app login of this company; never a platform admin's (MLPX6) or a login that shares
-- a company with the admin (MLPAC). At most 3 a login in 24 hours (review L7, MLPXA); the server
-- emails a manager login's own address (a worker app login has none).
create function private.platform_admin_support_sign_out(
  p_organisation_id uuid,
  p_user_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('support');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_count integer;
  v_log bigint;
  v_email text;
begin
  perform private.platform_support_fix_rate(v_me);
  perform private.platform_support_login_target(p_organisation_id, p_user_id, false);
  perform private.platform_support_login_rate(p_user_id, 'support.signed_out', 3);
  with gone as (delete from auth.sessions s where s.user_id = p_user_id returning 1)
  select count(*) into v_count from gone;
  if not private.platform_admin_is_worker_login(p_user_id) then
    select lower(u.email::text) into v_email from auth.users u where u.id = p_user_id;
  end if;
  perform private.platform_support_audit(p_organisation_id, 'metalira_support.signed_out_everywhere',
    'profiles', p_user_id, jsonb_build_object('sessions', v_count));
  v_log := private.platform_support_log('support.signed_out', p_user_id,
    jsonb_build_object('sessions', v_count), v_reason, p_organisation_id);
  return jsonb_build_object('sessions', v_count, 'email', v_email, 'log_id', v_log,
    'organisation_name', v_org.name);
end;
$$;

revoke all on function private.platform_admin_support_sign_out(uuid, uuid, text) from public, anon;
grant execute on function private.platform_admin_support_sign_out(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. Company problems: counts and status only
-- ---------------------------------------------------------------------------------------------

-- What may be stuck in a company: client emails that didn't go (7 days, by kind and outcome), daily
-- jobs that failed (every company: jobs aren't per company), and items waiting longer than usual.
-- No amounts, names or addresses. Owner and support admins; read only, not logged.
create function private.platform_admin_support_problems(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('support');
  if not exists (select 1 from public.organisations o where o.id = p_organisation_id) then
    raise exception 'No such company.' using errcode = 'MLPAI';
  end if;
  perform private.platform_admin_assert_outside(p_organisation_id);
  return jsonb_build_object(
    'organisation_name', (select o.name from public.organisations o where o.id = p_organisation_id),
    'client_emails_7d', coalesce((
      select jsonb_agg(jsonb_build_object('kind', x.kind, 'status', x.status, 'count', x.c)
        order by x.kind, x.status)
      from (
        select s.kind, s.status, count(*) as c from public.invoice_sends s
        where s.organisation_id = p_organisation_id and s.created_at > now() - interval '7 days'
          and s.status in ('failed', 'refused_cap', 'not_configured')
        group by s.kind, s.status
      ) x), '[]'::jsonb),
    'manager_emails_7d', (
      select count(*) from public.manager_emails e
      where e.organisation_id = p_organisation_id and e.created_at > now() - interval '7 days'
    ),
    'team_invites_7d', (
      select count(*) from private.team_invite_sends t
      where t.organisation_id = p_organisation_id and t.sent_at > now() - interval '7 days'
    ),
    'jobs_failed_7d', coalesce((
      select jsonb_agg(jsonb_build_object('job', x.job, 'count', x.c) order by x.job)
      from (
        select r.job, count(*) as c from private.platform_job_runs r
        where r.started_at > now() - interval '7 days' and r.ok is false
        group by r.job
      ) x), '[]'::jsonb),
    'stuck', jsonb_build_object(
      'payroll_in_review', (
        select jsonb_build_object('count', count(*), 'oldest', min(coalesce(r.submitted_at, r.updated_at)))
        from public.payroll_runs r
        where r.organisation_id = p_organisation_id and r.status = 'review'
          and coalesce(r.submitted_at, r.updated_at) < now() - interval '3 days'
      ),
      'payroll_approved', (
        select jsonb_build_object('count', count(*), 'oldest', min(coalesce(r.approved_at, r.updated_at)))
        from public.payroll_runs r
        where r.organisation_id = p_organisation_id and r.status = 'approved'
          and coalesce(r.approved_at, r.updated_at) < now() - interval '3 days'
      ),
      'invoice_drafts', (
        select jsonb_build_object('count', count(*), 'oldest', min(i.created_at))
        from public.invoices i
        where i.organisation_id = p_organisation_id and i.lifecycle = 'draft'
          and i.created_at < now() - interval '14 days'
      ),
      'imports', (
        select jsonb_build_object('count', count(*), 'oldest', min(b.updated_at))
        from public.import_batches b
        where b.organisation_id = p_organisation_id and b.status in ('uploaded', 'validated')
          and b.updated_at < now() - interval '1 day'
      ),
      'worker_bank_changes', (
        select jsonb_build_object('count', count(*), 'oldest', min(c.created_at))
        from public.bank_detail_changes c
        where c.organisation_id = p_organisation_id and c.status = 'pending'
          and c.created_at < now() - interval '3 days'
      ),
      'company_bank_accounts', (
        select jsonb_build_object('count', count(*), 'oldest', min(a.created_at))
        from public.organisation_bank_accounts a
        where a.organisation_id = p_organisation_id and a.status = 'pending'
          and a.created_at < now() - interval '3 days'
      ),
      'staff_id_corrections', (
        select jsonb_build_object('count', count(*), 'oldest', min(c.created_at))
        from public.staff_id_corrections c
        where c.organisation_id = p_organisation_id and c.status = 'pending'
          and c.created_at < now() - interval '3 days'
      )
    )
  );
end;
$$;

revoke all on function private.platform_admin_support_problems(uuid) from public, anon;
grant execute on function private.platform_admin_support_problems(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. Public wrappers (invoker)
-- ---------------------------------------------------------------------------------------------

create function public.platform_admin_support_find(p_organisation_id uuid, p_query text)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_support_find(p_organisation_id, p_query) $$;

create function public.platform_admin_support_resend_manager_invite(
  p_organisation_id uuid, p_invite_id uuid, p_reason text
)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_support_resend_manager_invite(p_organisation_id, p_invite_id, p_reason) $$;

create function public.platform_admin_support_resend_worker_invite(
  p_organisation_id uuid, p_worker_id uuid, p_reason text
)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_support_resend_worker_invite(p_organisation_id, p_worker_id, p_reason) $$;

create function public.platform_support_invite_issue(p_link_id uuid, p_token_hash text)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_support_invite_issue(p_link_id, p_token_hash) $$;

create function public.platform_admin_support_reset_link(
  p_organisation_id uuid, p_user_id uuid, p_reason text, p_dry_run boolean default false
)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_support_reset_link(p_organisation_id, p_user_id, p_reason, p_dry_run) $$;

create function public.platform_support_invite_commit(p_link_id uuid)
returns void
language sql volatile security invoker set search_path = ''
as $$ select private.platform_support_invite_commit(p_link_id) $$;

create function public.platform_support_password_link_failed(p_log_id bigint)
returns void
language sql volatile security invoker set search_path = ''
as $$ select private.platform_support_password_link_failed(p_log_id) $$;

create function public.platform_admin_support_unlock_sign_in(p_organisation_id uuid, p_user_id uuid, p_reason text)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_support_unlock_sign_in(p_organisation_id, p_user_id, p_reason) $$;

create function public.platform_admin_support_unlock_pin(p_organisation_id uuid, p_worker_id uuid, p_reason text)
returns timestamptz
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_support_unlock_pin(p_organisation_id, p_worker_id, p_reason) $$;

create function public.platform_admin_support_sign_out(p_organisation_id uuid, p_user_id uuid, p_reason text)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_support_sign_out(p_organisation_id, p_user_id, p_reason) $$;

create function public.platform_admin_support_problems(p_organisation_id uuid)
returns jsonb
language sql stable security invoker set search_path = ''
as $$ select private.platform_admin_support_problems(p_organisation_id) $$;

revoke all on function public.platform_admin_support_find(uuid, text) from public, anon;
revoke all on function public.platform_admin_support_resend_manager_invite(uuid, uuid, text) from public, anon;
revoke all on function public.platform_admin_support_resend_worker_invite(uuid, uuid, text) from public, anon;
revoke all on function public.platform_support_invite_issue(uuid, text) from public, anon, authenticated;
revoke all on function public.platform_admin_support_reset_link(uuid, uuid, text, boolean) from public, anon;
revoke all on function public.platform_support_invite_commit(uuid) from public, anon, authenticated;
revoke all on function public.platform_support_password_link_failed(bigint) from public, anon, authenticated;
revoke all on function public.platform_admin_support_unlock_sign_in(uuid, uuid, text) from public, anon;
revoke all on function public.platform_admin_support_unlock_pin(uuid, uuid, text) from public, anon;
revoke all on function public.platform_admin_support_sign_out(uuid, uuid, text) from public, anon;
revoke all on function public.platform_admin_support_problems(uuid) from public, anon;

grant execute on function public.platform_admin_support_find(uuid, text) to authenticated;
grant execute on function public.platform_admin_support_resend_manager_invite(uuid, uuid, text) to authenticated;
grant execute on function public.platform_admin_support_resend_worker_invite(uuid, uuid, text) to authenticated;
grant execute on function public.platform_support_invite_issue(uuid, text) to service_role;
grant execute on function public.platform_admin_support_reset_link(uuid, uuid, text, boolean) to authenticated;
grant execute on function public.platform_support_invite_commit(uuid) to service_role;
grant execute on function public.platform_support_password_link_failed(bigint) to service_role;
grant execute on function public.platform_admin_support_unlock_sign_in(uuid, uuid, text) to authenticated;
grant execute on function public.platform_admin_support_unlock_pin(uuid, uuid, text) to authenticated;
grant execute on function public.platform_admin_support_sign_out(uuid, uuid, text) to authenticated;
grant execute on function public.platform_admin_support_problems(uuid) to authenticated;
