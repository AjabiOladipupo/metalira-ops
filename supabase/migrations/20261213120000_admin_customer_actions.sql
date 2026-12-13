-- Slice AP.3: the admin portal acts on a company (docs/ADMIN_PORTAL.md "What AP.3 built").
--
-- Owner decisions (13 Dec 2026): adding a module switches it on at once; removing it turns it off
-- and the company's owner can't turn it back on; nothing is deleted. A ban: nobody in the company
-- signs in (managers and workers, the worker app included), the owner is emailed, data is kept and
-- deleted on the usual 3-month closure schedule (9.2), and it can be lifted; it needs a second admin
-- once more than one admin is active (AP.1's requests). Admins never look inside a customer
-- account. Every action is in the platform log and in the company's own audit_log, whose actor
-- shows as "Metalira support" (actor_id null, channel 'metalira_support'): no admin's id reaches
-- the customer. No action on a company the admin belongs to (MLPAC). Lira is never involved.
--
-- 1. Capabilities: 'modules' and 'provision' (owner admins) join AP.1's table.
-- 2. Tables in schema private (no grants, no organisation_id column, so 9.2's deletion leaves
--    them, as the platform log): platform_company_holds (suspend or ban, lifted once),
--    platform_company_labels (pilot, test, VIP, at risk, custom; removed once), insert-only
--    platform_company_notes, platform_company_provisions and platform_payment_reviews, and
--    platform_owner_invite_issues (one link a provisioned invite).
-- 3. organisations: projects_enabled, revenue_enabled, costs_enabled, stores_enabled (on for every
--    company) and modules_locked (modules Metalira support removed). The four new switches hide
--    their CR.4 area for everyone in the company: the area helpers and the write guard read them.
-- 4. A ban: private.session_trusted is false for a login with a membership in a banned company, so
--    every policy and function refuses it at once (as 9.0's revoked sessions); its sessions are
--    ended; a closure (reason 'banned', no person as closer) starts 9.2's 3-month clock.
-- 5. A suspension: the 9.4 read-only guard (MLSU1) and Lira's guard pause the same writes, with
--    their own sentence.
-- 6. Provisioning: a company with no owner yet and an owner invite (membership_invites.provisioned)
--    accepted on the usual /join page; the token is made and hashed on the server and set by a
--    function only the secret key may call.
-- 7. AP.2's reads: the "test" label leaves a company out of the figures (overview, revenue, MRR,
--    the at-risk list); the list and the customer page still show it, marked.
--
-- Refusals MLPAJ to MLPAV (docs/ADMIN_PORTAL.md "Refusals") and MLMO5 (a locked module, for the
-- company's owner).

-- ---------------------------------------------------------------------------------------------
-- 1. Capabilities
-- ---------------------------------------------------------------------------------------------

-- Restated from 20261213100000_platform_admins.sql; added: modules and provision (owner admins).
create or replace function private.platform_admin_role_can(p_role text, p_capability text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case p_capability
    when 'read' then p_role in ('owner', 'support', 'billing', 'read_only')
    when 'confirm' then p_role in ('owner', 'support', 'billing', 'read_only')
    when 'manage_admins' then p_role = 'owner'
    when 'support' then p_role in ('owner', 'support')
    when 'billing' then p_role in ('owner', 'billing')
    when 'extend' then p_role in ('owner', 'support', 'billing')
    when 'suspend' then p_role = 'owner'
    when 'modules' then p_role = 'owner'
    when 'provision' then p_role = 'owner'
    else false
  end
$$;

revoke all on function private.platform_admin_role_can(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

-- A suspension (read-only) or a ban (no sign-in). At most one open a company. Lifted once.
create table private.platform_company_holds (
  id uuid primary key default gen_random_uuid(),
  subject_organisation_id uuid not null,
  kind text not null constraint platform_company_holds_kind check (kind in ('suspend', 'ban')),
  reason text not null constraint platform_company_holds_reason check (char_length(reason) between 3 and 500),
  placed_by uuid not null,
  placed_at timestamptz not null default now(),
  -- The second admin's request behind a ban, when there was one.
  request_id uuid,
  -- The closure a ban opened (9.2's 3-month clock), reopened when the ban is lifted.
  closure_id uuid,
  lifted_at timestamptz,
  lifted_by uuid,
  lift_reason text constraint platform_company_holds_lift_reason check (char_length(lift_reason) between 3 and 500),
  constraint platform_company_holds_lifted check (
    (lifted_at is null and lifted_by is null and lift_reason is null)
    or (lifted_at is not null and lifted_by is not null and lift_reason is not null)
  ),
  constraint platform_company_holds_closure check (kind = 'ban' or closure_id is null)
);
create unique index platform_company_holds_open_key on private.platform_company_holds (subject_organisation_id)
  where lifted_at is null;
create index platform_company_holds_open_ban_idx on private.platform_company_holds (subject_organisation_id)
  where lifted_at is null and kind = 'ban';
revoke all on table private.platform_company_holds from public, anon, authenticated, service_role;

create table private.platform_company_labels (
  id uuid primary key default gen_random_uuid(),
  subject_organisation_id uuid not null,
  kind text not null
    constraint platform_company_labels_kind check (kind in ('pilot', 'test', 'vip', 'at_risk', 'custom')),
  custom_text text
    constraint platform_company_labels_text check (
      custom_text ~ '^[A-Za-z0-9][A-Za-z0-9 &''-]{0,39}$' and custom_text = btrim(custom_text)
    ),
  added_by uuid not null,
  added_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid,
  constraint platform_company_labels_custom check ((kind = 'custom') = (custom_text is not null)),
  constraint platform_company_labels_removed check ((removed_at is null) = (removed_by is null))
);
create unique index platform_company_labels_open_key
  on private.platform_company_labels (subject_organisation_id, kind, lower(coalesce(custom_text, '')))
  where removed_at is null;
revoke all on table private.platform_company_labels from public, anon, authenticated, service_role;

create table private.platform_company_notes (
  id bigint generated always as identity primary key,
  subject_organisation_id uuid not null,
  author_user_id uuid not null,
  body text not null constraint platform_company_notes_body check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index platform_company_notes_org_idx on private.platform_company_notes (subject_organisation_id, id desc);
revoke all on table private.platform_company_notes from public, anon, authenticated, service_role;

create table private.platform_company_provisions (
  id uuid primary key default gen_random_uuid(),
  subject_organisation_id uuid not null constraint platform_company_provisions_org_key unique,
  provisioned_by uuid not null,
  owner_email text not null,
  owner_name text not null,
  trial_days integer not null,
  plan_code text,
  cycle text,
  test_account boolean not null,
  created_at timestamptz not null default now()
);
create index platform_company_provisions_by_idx on private.platform_company_provisions (provisioned_by, created_at);
revoke all on table private.platform_company_provisions from public, anon, authenticated, service_role;

-- One link a provisioned owner invite: the server sets the token's hash once.
create table private.platform_owner_invite_issues (
  invite_id uuid primary key,
  subject_organisation_id uuid not null,
  issued_at timestamptz not null default now()
);
create index platform_owner_invite_issues_org_idx on private.platform_owner_invite_issues (subject_organisation_id, issued_at);
revoke all on table private.platform_owner_invite_issues from public, anon, authenticated, service_role;

-- A subscription payment waiting for review (9.4) marked as looked at, with a note. Money never
-- moves here: a refund is made by hand outside the app.
create table private.platform_payment_reviews (
  id uuid primary key default gen_random_uuid(),
  unapplied_payment_id uuid not null constraint platform_payment_reviews_payment_key unique,
  reviewed_by uuid not null,
  note text not null constraint platform_payment_reviews_note check (char_length(note) between 3 and 500),
  reviewed_at timestamptz not null default now()
);
revoke all on table private.platform_payment_reviews from public, anon, authenticated, service_role;

-- Guards: a hold is lifted once; a label removed once; the rest insert-only.
create function private.platform_company_holds_lift_once()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.lifted_at is not null
    or new.lifted_at is null
    or (to_jsonb(new) - array['lifted_at', 'lifted_by', 'lift_reason'])
      is distinct from (to_jsonb(old) - array['lifted_at', 'lifted_by', 'lift_reason']) then
    raise exception 'A suspension or ban is only ever lifted, once.' using errcode = 'MLPAE';
  end if;
  return new;
end;
$$;

revoke all on function private.platform_company_holds_lift_once() from public, anon, authenticated;

create function private.platform_company_labels_remove_once()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.removed_at is not null
    or new.removed_at is null
    or (to_jsonb(new) - array['removed_at', 'removed_by'])
      is distinct from (to_jsonb(old) - array['removed_at', 'removed_by']) then
    raise exception 'A label is only ever removed, once.' using errcode = 'MLPAE';
  end if;
  return new;
end;
$$;

revoke all on function private.platform_company_labels_remove_once() from public, anon, authenticated;

create trigger platform_company_holds_update_guard before update on private.platform_company_holds
  for each row execute function private.platform_company_holds_lift_once();
create trigger platform_company_holds_delete_guard before delete on private.platform_company_holds
  for each row
  when (not private.deleting_company())
  execute function private.platform_admin_kept();
create trigger platform_company_holds_no_truncate before truncate on private.platform_company_holds
  for each statement execute function private.append_only_no_truncate();

create trigger platform_company_labels_update_guard before update on private.platform_company_labels
  for each row execute function private.platform_company_labels_remove_once();
create trigger platform_company_labels_delete_guard before delete on private.platform_company_labels
  for each row
  when (not private.deleting_company())
  execute function private.platform_admin_kept();
create trigger platform_company_labels_no_truncate before truncate on private.platform_company_labels
  for each statement execute function private.append_only_no_truncate();

create trigger platform_company_notes_update_guard before update or delete on private.platform_company_notes
  for each row
  when (not private.deleting_company())
  execute function private.platform_admin_kept();
create trigger platform_company_notes_no_truncate before truncate on private.platform_company_notes
  for each statement execute function private.append_only_no_truncate();

create trigger platform_company_provisions_guard before update or delete on private.platform_company_provisions
  for each row
  when (not private.deleting_company())
  execute function private.platform_admin_kept();
create trigger platform_company_provisions_no_truncate before truncate on private.platform_company_provisions
  for each statement execute function private.append_only_no_truncate();

create trigger platform_owner_invite_issues_guard before update or delete on private.platform_owner_invite_issues
  for each row
  when (not private.deleting_company())
  execute function private.platform_admin_kept();
create trigger platform_owner_invite_issues_no_truncate before truncate on private.platform_owner_invite_issues
  for each statement execute function private.append_only_no_truncate();

create trigger platform_payment_reviews_guard before update or delete on private.platform_payment_reviews
  for each row
  when (not private.deleting_company())
  execute function private.platform_admin_kept();
create trigger platform_payment_reviews_no_truncate before truncate on private.platform_payment_reviews
  for each statement execute function private.append_only_no_truncate();

alter table private.platform_company_holds enable always trigger platform_company_holds_update_guard;
alter table private.platform_company_holds enable always trigger platform_company_holds_delete_guard;
alter table private.platform_company_holds enable always trigger platform_company_holds_no_truncate;
alter table private.platform_company_labels enable always trigger platform_company_labels_update_guard;
alter table private.platform_company_labels enable always trigger platform_company_labels_delete_guard;
alter table private.platform_company_labels enable always trigger platform_company_labels_no_truncate;
alter table private.platform_company_notes enable always trigger platform_company_notes_update_guard;
alter table private.platform_company_notes enable always trigger platform_company_notes_no_truncate;
alter table private.platform_company_provisions enable always trigger platform_company_provisions_guard;
alter table private.platform_company_provisions enable always trigger platform_company_provisions_no_truncate;
alter table private.platform_owner_invite_issues enable always trigger platform_owner_invite_issues_guard;
alter table private.platform_owner_invite_issues enable always trigger platform_owner_invite_issues_no_truncate;
alter table private.platform_payment_reviews enable always trigger platform_payment_reviews_guard;
alter table private.platform_payment_reviews enable always trigger platform_payment_reviews_no_truncate;

-- ---------------------------------------------------------------------------------------------
-- 3. Module switches and locks on the company
-- ---------------------------------------------------------------------------------------------

alter table public.organisations
  add column projects_enabled boolean not null default true,
  add column revenue_enabled boolean not null default true,
  add column costs_enabled boolean not null default true,
  add column stores_enabled boolean not null default true,
  add column modules_locked text[] not null default '{}'
    constraint organisations_modules_locked_value check (
      modules_locked <@ array['shifts', 'people', 'payroll', 'lira', 'projects', 'revenue', 'costs', 'stores']
    );

comment on column public.organisations.projects_enabled is
  'Slice AP.3: the Projects area for the whole company. Changed only by Metalira support (platform_admin_set_module); turning it off deletes nothing.';
comment on column public.organisations.revenue_enabled is
  'Slice AP.3: the Revenue area (margins, overhead) for the whole company. Changed only by Metalira support.';
comment on column public.organisations.costs_enabled is
  'Slice AP.3: the Costs area for the whole company. Changed only by Metalira support.';
comment on column public.organisations.stores_enabled is
  'Slice AP.3: the Stores area for the whole company. Changed only by Metalira support.';
comment on column public.organisations.modules_locked is
  'Slice AP.3 (owner decision 1): modules Metalira support removed. Each is off, and the company''s owner can''t turn it back on (set_company_modules and set_company_lira refuse, MLMO5) until support adds it again.';

revoke update (projects_enabled, revenue_enabled, costs_enabled, stores_enabled, modules_locked)
  on table public.organisations from anon, authenticated;

-- The CR.4 areas the company has switched off (Projects, Revenue, Costs, Stores).
create function private.company_areas_off(p_organisation_id uuid)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select array_remove(array[
      case when not o.projects_enabled then 'projects' end,
      case when not o.revenue_enabled then 'revenue' end,
      case when not o.costs_enabled then 'costs' end,
      case when not o.stores_enabled then 'stores' end
    ], null)
    from public.organisations o where o.id = p_organisation_id
  ), '{}'::text[])
$$;

revoke all on function private.company_areas_off(uuid) from public, anon;
grant execute on function private.company_areas_off(uuid) to authenticated, service_role;

-- The company's owner tries to turn on a module Metalira support removed (MLMO5).
create function private.assert_module_not_locked(
  p_org public.organisations,
  p_module text,
  p_enabled boolean
)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_enabled and p_module = any (p_org.modules_locked) then
    raise exception 'Metalira support turned % off for your company. Contact Metalira support to turn it back on.',
      initcap(p_module)
      using errcode = 'MLMO5';
  end if;
end;
$$;

revoke all on function private.assert_module_not_locked(public.organisations, text, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Holds: who is suspended or banned
-- ---------------------------------------------------------------------------------------------

create function private.company_hold(p_organisation_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select h.kind from private.platform_company_holds h
  where h.subject_organisation_id = p_organisation_id and h.lifted_at is null
$$;

create function private.company_suspended(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.platform_company_holds h
    where h.subject_organisation_id = p_organisation_id and h.lifted_at is null and h.kind = 'suspend'
  )
$$;

create function private.company_banned(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.platform_company_holds h
    where h.subject_organisation_id = p_organisation_id and h.lifted_at is null and h.kind = 'ban'
  )
$$;

-- True when the login holds a membership in a banned company (owner decision 2: nobody in a
-- banned company signs in, anywhere). Read by private.session_trusted on every request.
create function private.login_banned(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user_id is not null and exists (
    select 1
    from private.platform_company_holds h
    join public.memberships m on m.organisation_id = h.subject_organisation_id
    where h.lifted_at is null and h.kind = 'ban' and m.user_id = p_user_id
  )
$$;

revoke all on function private.company_hold(uuid) from public, anon, authenticated;
revoke all on function private.company_suspended(uuid) from public, anon;
revoke all on function private.company_banned(uuid) from public, anon, authenticated;
revoke all on function private.login_banned(uuid) from public, anon, authenticated;
-- The read-only guard runs as whoever writes (a definer owned by the migration role calls it).
grant execute on function private.company_suspended(uuid) to authenticated, service_role;

-- The signed-in member's company is suspended (for the paused notices). Members only.
create function private.my_company_hold(p_organisation_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select private.company_hold(p_organisation_id)
  where p_organisation_id in (select private.user_org_ids())
$$;

create function public.my_company_hold(p_organisation_id uuid)
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select private.my_company_hold(p_organisation_id)
$$;

revoke all on function private.my_company_hold(uuid) from public, anon;
revoke all on function public.my_company_hold(uuid) from public, anon;
grant execute on function private.my_company_hold(uuid) to authenticated;
grant execute on function public.my_company_hold(uuid) to authenticated;

-- The sign-in pages ask right after a password or email-link sign-in, whatever the session's
-- trust (a banned login's session is never trusted, so session_uid can't be used here).
create function private.my_login_blocked()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(private.login_banned(auth.uid()), false)
$$;

create function public.my_login_blocked()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.my_login_blocked()
$$;

revoke all on function private.my_login_blocked() from public, anon;
revoke all on function public.my_login_blocked() from public, anon;
grant execute on function private.my_login_blocked() to authenticated;
grant execute on function public.my_login_blocked() to authenticated;

-- The server (secret key): the worker app's PIN sign-in asks before it opens a session, and the
-- server's paused checks read a company's hold.
create function private.platform_login_blocked(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(private.login_banned(p_user_id), false)
$$;

create function private.company_hold_of(p_organisation_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select private.company_hold(p_organisation_id)
$$;

create function public.platform_login_blocked(p_user_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.platform_login_blocked(p_user_id)
$$;

create function public.company_hold_of(p_organisation_id uuid)
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select private.company_hold_of(p_organisation_id)
$$;

revoke all on function private.platform_login_blocked(uuid) from public, anon, authenticated;
revoke all on function private.company_hold_of(uuid) from public, anon, authenticated;
revoke all on function public.platform_login_blocked(uuid) from public, anon, authenticated;
revoke all on function public.company_hold_of(uuid) from public, anon, authenticated;
grant execute on function private.platform_login_blocked(uuid) to service_role;
grant execute on function private.company_hold_of(uuid) to service_role;
grant execute on function public.platform_login_blocked(uuid) to service_role;
grant execute on function public.company_hold_of(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 5. The company's audit_log: "Metalira support"
-- ---------------------------------------------------------------------------------------------

alter table public.audit_log
  drop constraint audit_log_channel_value,
  add constraint audit_log_channel_value
    check (channel in ('web', 'worker_app', 'import', 'system', 'lira', 'metalira_support'));

-- BEFORE INSERT on audit_log, after audit_log_set_channel (triggers fire in name order). Inside an
-- admin portal action (the transaction-local metalira.platform_support, set only by the portal's
-- definers) by a signed-in admin at aal2, every row written to a company's log, the row triggers'
-- included, shows Metalira support: no actor id, channel 'metalira_support'. Nothing else.
create function private.audit_log_support_actor()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('metalira.platform_support', true), '') = 'on'
    and private.platform_admin_role() is not null then
    new.actor_id := null;
    new.channel := 'metalira_support';
  end if;
  return new;
end;
$$;

revoke all on function private.audit_log_support_actor() from public, anon, authenticated;

create trigger audit_log_support_actor before insert on public.audit_log
  for each row execute function private.audit_log_support_actor();

-- One named row in the company's own log for each admin action (the free-text reason stays in the
-- platform log: Claude default under the owner's delegation, 13 Dec 2026).
create function private.platform_admin_company_audit(
  p_organisation_id uuid,
  p_action text,
  p_before jsonb,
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
  values (p_organisation_id, null, p_action, 'organisations', p_organisation_id, p_before, p_after,
    'Metalira support');
end;
$$;

revoke all on function private.platform_admin_company_audit(uuid, text, jsonb, jsonb) from public, anon, authenticated;

-- A reason an admin gives: 3 to 500 characters, plain text, no personal numbers (MLPAJ).
create function private.platform_admin_clean_reason(p_reason text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := btrim(coalesce(p_reason, ''));
begin
  if char_length(v) not between 3 and 500 or v ~ '[\x01-\x1f\x7f-\x9f<>]'
    or private.has_personal_number(v) then
    raise exception 'Give a reason: 3 to 500 characters, plain text, no account or ID numbers.'
      using errcode = 'MLPAJ';
  end if;
  return v;
end;
$$;

revoke all on function private.platform_admin_clean_reason(text) from public, anon, authenticated;

-- The company, locked, for an admin action: refused for an unknown company (MLPAI) and for one the
-- admin belongs to (MLPAC). Sets the support actor for the company's log.
create function private.platform_admin_company_for_action(p_organisation_id uuid)
returns public.organisations
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_org public.organisations;
begin
  select o.* into v_org from public.organisations o where o.id = p_organisation_id for update;
  if not found then
    raise exception 'No such company.' using errcode = 'MLPAI';
  end if;
  perform private.platform_admin_assert_outside(p_organisation_id);
  perform set_config('metalira.platform_support', 'on', true);
  return v_org;
end;
$$;

revoke all on function private.platform_admin_company_for_action(uuid) from public, anon, authenticated;

-- The owners' names and addresses, for the notices the server sends after a hold changes.
create function private.platform_company_owner_contacts(p_organisation_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'email', lower(u.email::text),
      'name', nullif(btrim(u.raw_user_meta_data ->> 'full_name'), '')
    ) order by m.created_at), '[]'::jsonb)
  from public.memberships m
  join auth.users u on u.id = m.user_id
  where m.organisation_id = p_organisation_id and 'owner'::public.membership_role = any (m.packs)
    and u.email is not null
$$;

revoke all on function private.platform_company_owner_contacts(uuid) from public, anon, authenticated;

-- A test account (the "test" label) is left out of AP.2's figures.
create function private.company_is_test(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.platform_company_labels l
    where l.subject_organisation_id = p_organisation_id and l.kind = 'test' and l.removed_at is null
  )
$$;

revoke all on function private.company_is_test(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. The four new switches hide their area for the whole company (CR.4's machinery)
-- ---------------------------------------------------------------------------------------------

-- Restated from 20261205100000_custom_role_areas.sql; added: an area the company has switched off
-- is hidden for every member, whatever their role (AP.3).
create or replace function private.member_area_hidden(
  p_organisation_id uuid,
  p_user_id uuid,
  p_area text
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
    join public.custom_roles r
      on r.organisation_id = m.organisation_id and r.id = m.custom_role_id
    where m.organisation_id = p_organisation_id
      and m.user_id = p_user_id
      and m.custom_role_id is not null
      and not (p_area = any (r.areas))
  )
  or p_area = any (private.company_areas_off(p_organisation_id))
$$;

-- Restated from 20261205100000_custom_role_areas.sql; added: companies that switched off any of
-- p_areas (AP.3).
create or replace function private.hidden_area_org_ids(p_areas text[])
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.organisation_id
  from public.memberships m
  join public.custom_roles r
    on r.organisation_id = m.organisation_id and r.id = m.custom_role_id
  where m.user_id = (select private.session_uid())
    and m.custom_role_id is not null
    and not (r.areas @> p_areas)
  union
  select m.organisation_id
  from public.memberships m
  join public.organisations o on o.id = m.organisation_id
  where m.user_id = (select private.session_uid())
    and (
      (not o.projects_enabled and 'projects' = any (p_areas))
      or (not o.revenue_enabled and 'revenue' = any (p_areas))
      or (not o.costs_enabled and 'costs' = any (p_areas))
      or (not o.stores_enabled and 'stores' = any (p_areas))
    )
$$;

-- Restated from 20261205100000_custom_role_areas.sql; added: the company's own switch, with its
-- own sentence (AP.3).
create or replace function private.assert_area_visible(p_organisation_id uuid, p_area text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_organisation_id is not null
    and p_area = any (private.company_areas_off(p_organisation_id)) then
    raise exception 'This part of the app is switched off for your company (%). Contact Metalira support.',
      p_area
      using errcode = 'MLAR1';
  end if;
  if p_organisation_id is not null
    and private.member_area_hidden(p_organisation_id, private.session_uid(), p_area) then
    raise exception 'This part of the app is hidden for your role (%). Ask an owner to show it in Settings, Team.',
      p_area
      using errcode = 'MLAR1';
  end if;
end;
$$;

-- Restated from 20261205100000_custom_role_areas.sql; added: refused when the company has every one
-- of p_areas switched off (AP.3).
create or replace function private.assert_any_area_visible(p_organisation_id uuid, p_areas text[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := coalesce(private.session_uid(), auth.uid());
begin
  if p_organisation_id is null or v_uid is null then
    return;
  end if;
  if private.company_areas_off(p_organisation_id) @> p_areas then
    raise exception 'This part of the app is switched off for your company (%). Contact Metalira support.',
      array_to_string(p_areas, ' or ')
      using errcode = 'MLAR1';
  end if;
  if exists (
    select 1
    from public.memberships m
    join public.custom_roles r
      on r.organisation_id = m.organisation_id and r.id = m.custom_role_id
    where m.organisation_id = p_organisation_id
      and m.user_id = v_uid
      and m.custom_role_id is not null
      and not (r.areas && p_areas)
  ) then
    raise exception 'This part of the app is hidden for your role (%). Ask an owner to show it in Settings, Team.',
      array_to_string(p_areas, ' or ')
      using errcode = 'MLAR1';
  end if;
end;
$$;

-- Restated from 20261205100000_custom_role_areas.sql; added: a member of a company that switched an
-- area off writes none of its tables, whatever their role (AP.3). A member with no custom role sees
-- every area but the company's switched-off ones.
create or replace function private.area_write_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := coalesce(private.session_uid(), auth.uid());
  v_write text[];
  v_own text;
  v_split text;
  v_rows jsonb[];
  v_hit text[];
begin
  if v_uid is null then
    return null;
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.user_id = v_uid and m.custom_role_id is not null
  ) and not exists (
    select 1 from public.memberships m
    join public.organisations o on o.id = m.organisation_id
    where m.user_id = v_uid
      and not (o.projects_enabled and o.revenue_enabled and o.costs_enabled and o.stores_enabled)
  ) then
    return null;
  end if;
  select a.write_areas, case when a.own_write then a.own_column end, a.split
  into v_write, v_own, v_split
  from private.area_tables a
  where a.table_name = tg_table_name;
  if tg_op = 'DELETE' then
    select array_agg(to_jsonb(r)) into v_rows from old_rows r;
  elsif tg_op = 'INSERT' then
    select array_agg(to_jsonb(r)) into v_rows from new_rows r;
  else
    select array_agg(j) into v_rows
    from (
      select to_jsonb(r) as j from old_rows r
      union all
      select to_jsonb(r) as j from new_rows r
    ) b;
  end if;
  select x.areas into v_hit
  from (
    select g.j, private.area_row_write_areas(v_split, v_write, g.j) as areas
    from unnest(coalesce(v_rows, '{}')) as g(j)
  ) x
  join public.memberships m
    on m.organisation_id = (x.j ->> 'organisation_id')::uuid and m.user_id = v_uid
  left join public.custom_roles c
    on c.organisation_id = m.organisation_id and c.id = m.custom_role_id
  where (m.custom_role_id is null or c.id is not null)
    and not (
      array(
        select a.area
        from unnest(coalesce(c.areas, private.app_areas())) as a(area)
        where not (a.area = any (private.company_areas_off(m.organisation_id)))
      ) && x.areas
    )
    and not coalesce(
      v_own is not null and (x.j ->> v_own)::uuid in (select private.my_worker_ids()), false)
  limit 1;
  if v_hit is not null then
    raise exception 'This part of the app is hidden for your role or switched off for your company (%).',
      array_to_string(v_hit, ' or ')
      using errcode = 'MLAR1';
  end if;
  return null;
end;
$$;

revoke all on function private.area_write_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. Closures a ban opens (9.2's 3-month clock); no person is named as closer
-- ---------------------------------------------------------------------------------------------

alter table public.company_closures
  alter column closed_by drop not null,
  drop constraint company_closures_reason_value,
  add constraint company_closures_reason_value check (
    reason is null or reason in (
      'too_expensive', 'missing_features', 'not_using', 'moved_elsewhere', 'business_closed',
      'support_or_reliability', 'other', 'banned'
    )
  ),
  drop constraint company_closures_cancelled,
  -- A ban's closure is opened and reopened by Metalira support, with no person named.
  add constraint company_closures_cancelled check (
    (cancelled_by is null) = (cancelled_at is null)
    or (reason = 'banned' and cancelled_by is null and cancelled_at is not null)
  ),
  add constraint company_closures_closed_by check (closed_by is not null or reason = 'banned');

-- ---------------------------------------------------------------------------------------------
-- 8. A ban waits for a second admin (AP.1's requests)
-- ---------------------------------------------------------------------------------------------

alter table private.platform_admin_requests
  add column subject_organisation_id uuid,
  add column reason text constraint platform_admin_requests_reason check (char_length(reason) between 3 and 500),
  drop constraint platform_admin_requests_kind,
  add constraint platform_admin_requests_kind check (kind in ('add', 'change_role', 'remove', 'ban')),
  drop constraint platform_admin_requests_target,
  add constraint platform_admin_requests_target check (
    (kind = 'add' and target_email is not null and target_user_id is null and subject_organisation_id is null)
    or (kind in ('change_role', 'remove') and target_user_id is not null and target_email is null
      and subject_organisation_id is null)
    or (kind = 'ban' and subject_organisation_id is not null and target_user_id is null
      and target_email is null and reason is not null)
  ),
  drop constraint platform_admin_requests_role_kind,
  add constraint platform_admin_requests_role_kind check ((kind in ('remove', 'ban')) = (role is null));

create index platform_admin_requests_open_org_idx on private.platform_admin_requests (subject_organisation_id)
  where outcome is null;

-- ---------------------------------------------------------------------------------------------
-- 9. Owner invites made with a provisioned company
-- ---------------------------------------------------------------------------------------------

alter table public.membership_invites
  add column provisioned boolean not null default false;

comment on column public.membership_invites.provisioned is
  'Slice AP.3: an owner invite Metalira support made with a new company (no inviter in the company, created_by null). Accepted on the usual /join page while the company has no owner.';

alter table public.membership_invites
  drop constraint membership_invites_manager_role,
  add constraint membership_invites_manager_role
    check (
      accepted_at is not null
      or revoked_at is not null
      or (
        role in ('admin', 'hr', 'finance', 'ops_manager', 'line_manager', 'super_admin', 'custom')
        and owner_change_id is null and not provisioned
      )
      or (role = 'owner' and owner_change_id is not null and not provisioned)
      or (role = 'owner' and provisioned and owner_change_id is null and created_by is null)
    );

revoke update (provisioned) on table public.membership_invites from anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Restated functions (each from its latest definition; the change is marked)
-- ---------------------------------------------------------------------------------------------

-- Restated from 20261212090000_security_hardening.sql; the only change: the ban (AP.3).
create or replace function private.session_trusted()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with t as (select auth.jwt() as jwt, auth.uid() as uid)
  select case
    when t.uid is null then true
    -- Slice 9.0 (security review M3): the access token's session must still exist.
    when not private.session_live() then false
    -- Slice AP.3 (owner decision 2): a login with a membership in a banned company counts for
    -- nothing anywhere: manager, worker app and admin portal sessions alike.
    when private.login_banned(t.uid) then false
    when (t.jwt -> 'app_metadata' ->> 'login') = 'worker' then true
    -- An email-link session: every amr method is one of these (the same list as
    -- EMAIL_LINK_METHODS in src/lib/auth/amr.ts). Anything else, unknown methods included,
    -- needs a trusted password.
    when jsonb_typeof(t.jwt -> 'amr') = 'array'
      and jsonb_array_length(t.jwt -> 'amr') > 0
      and not exists (
        select 1
        from jsonb_array_elements(t.jwt -> 'amr') e
        where coalesce(e ->> 'method', '') not in ('otp', 'magiclink', 'recovery', 'email/signup', 'invite')
      ) then true
    else coalesce((
      select private.password_trusted(u.raw_app_meta_data ->> 'password_set_at', u.email_confirmed_at)
      from auth.users u
      where u.id = t.uid
    ), false)
  end
  from t
$$;

-- Restated from 20261212150000_subscriptions.sql; the only change: a suspension pauses as read-only does (AP.3).
create or replace function private.subscription_write_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub public.company_subscriptions;
  v_api boolean := coalesce(current_setting('request.jwt.claims', true), '') <> '';
  v_services boolean;
  v_count integer;
begin
  select * into v_sub from public.company_subscriptions s where s.organisation_id = new.organisation_id;
  if not found then
    return new;
  end if;
  -- Slice AP.3: suspended or banned by Metalira support pauses the same writes as read-only, with
  -- its own sentence (the same code, so every screen that explains read-only explains this too).
  -- Review H1: a ban too, so the server's jobs never send a banned company's client emails.
  if tg_table_name <> 'memberships' and private.company_hold(new.organisation_id) is not null then
    raise exception 'Paused by Metalira support. The company''s owner has been emailed; clock-in, approvals, payroll already approved and exports keep working.'
      using errcode = 'MLSU1';
  end if;
  -- A login is never paused (sign-in and worker app logins keep working); only Services' limit.
  if v_sub.status = 'read_only' and tg_table_name <> 'memberships' then
    raise exception 'Paused until the subscription is paid. An owner can pay on Settings > Subscription; clock-in, approvals, payroll already approved and exports keep working.'
      using errcode = 'MLSU1';
  end if;
  if not v_api or tg_table_name not in ('workers', 'memberships') then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('subscription_limits:' || new.organisation_id::text, 0));
  v_services := v_sub.status <> 'trialing'
    and v_sub.plan_code = 'services'
    and coalesce(v_sub.chosen_plan_code, 'services') = 'services';
  if tg_table_name = 'workers' then
    -- Re-review M-A: Services chosen during the trial has no workers either.
    if v_services or (v_sub.status = 'trialing' and v_sub.chosen_plan_code = 'services') then
      raise exception 'The Services plan has no workers. An owner can choose another plan on Settings > Subscription first.'
        using errcode = 'MLSU4';
    end if;
    -- The trial's cap stops once an owner has chosen a paid plan with workers (review M4,
    -- re-review M-A): the extra workers are billed from the plan's first invoice. Local and CI databases only: supabase/seed.sql
    -- turns the cap off there, because the existing test suites add more than 50 workers to
    -- their trial companies. The hosted project gets migrations only, so the cap holds there.
    if v_sub.status = 'trialing'
      and (v_sub.chosen_plan_code is null or v_sub.chosen_plan_code = 'services')
      and not exists (
      select 1 from private.settings st where st.key = 'subscription_trial_cap' and st.value = 'off'
    ) then
      select count(*) into v_count
      from public.workers w
      where w.organisation_id = new.organisation_id and w.status = 'active' and w.id <> new.id;
      if v_count >= 50 then
        raise exception 'The trial covers up to 50 workers. An owner can choose a plan on Settings > Subscription to add more.'
          using errcode = 'MLSU2';
      end if;
    end if;
  elsif tg_table_name = 'memberships' then
    if v_services and new.role::text not in ('worker', 'client_approver') then
      select count(*) into v_count
      from public.memberships m
      where m.organisation_id = new.organisation_id
        and m.role::text not in ('worker', 'client_approver')
        and m.id <> new.id;
      if v_count >= 3 then
        raise exception 'The Services plan has 3 manager logins. An owner can choose another plan on Settings > Subscription.'
          using errcode = 'MLSU4';
      end if;
    end if;
  end if;
  return new;
end;
$$;

-- Restated from 20261212170000_worker_lira_settings.sql; the only change: a suspension pauses Lira (AP.3).
create or replace function private.lira_allowance_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_allowance integer;
  v_used integer;
begin
  if private.subscription_status_of(new.organisation_id) = 'read_only' then
    raise exception 'Lira is paused until the subscription is paid. An owner can pay on Settings > Subscription.'
      using errcode = 'MLSU1';
  end if;
  if private.company_hold(new.organisation_id) is not null then -- AP.3 (review H1: any hold)
    raise exception 'Lira is paused by Metalira support. The company''s owner has been emailed.'
      using errcode = 'MLSU1';
  end if;
  if new.audience = 'worker' then -- 9.6
    return new;
  end if;
  select a.allowance, a.used into v_allowance, v_used
  from private.subscription_lira_allowance(new.organisation_id) a;
  if v_used >= v_allowance then
    raise exception 'This month''s Lira questions are used. An owner can add 1,000 more on Settings > Subscription.'
      using errcode = 'MLSU3';
  end if;
  return new;
end;
$$;

-- Restated from 20261212150000_subscriptions.sql; the only change: also while suspended (AP.3).
create or replace function private.record_receipt_off_read_only(p_organisation_id uuid, p_receipt_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_client uuid;
  v_invoice uuid;
begin
  if private.subscription_status_of(p_organisation_id) is distinct from 'read_only'
    and private.company_hold(p_organisation_id) is null -- AP.3 (review H1: any hold)
  then
    return false;
  end if;
  -- Re-review L-C: the same lock every receipt send takes, so two runs record it once.
  perform pg_advisory_xact_lock(hashtextextended('receipt_send:' || p_receipt_id::text, 0));
  select r.client_id into v_client
  from public.receipts r
  where r.organisation_id = p_organisation_id and r.id = p_receipt_id;
  if v_client is null or exists (
    select 1 from public.receipt_cancellations c
    where c.organisation_id = p_organisation_id and c.receipt_id = p_receipt_id
  ) then
    return false;
  end if;
  select rl.invoice_id into v_invoice
  from public.receipt_lines rl
  where rl.organisation_id = p_organisation_id and rl.receipt_id = p_receipt_id
  order by rl.position
  limit 1;
  if v_invoice is null or exists (
    select 1 from public.invoice_sends s
    where s.organisation_id = p_organisation_id and s.receipt_id = p_receipt_id
      and s.status in ('sent', 'not_configured', 'off', 'pending')
  ) then
    return false;
  end if;
  perform set_config('metalira.receipt_send', p_receipt_id::text, true);
  insert into public.invoice_sends (
    organisation_id, invoice_id, client_id, kind, contact_ids, cc_invoice_email, recipients,
    status, sent_by
  ) values (
    p_organisation_id, v_invoice, v_client, 'receipt', '{}'::uuid[], false, 0, 'off', null
  );
  perform set_config('metalira.receipt_send', '', true);
  return true;
end;
$$;

-- Restated from 20261120100000_business_type_modules.sql; the only change: locked modules (AP.3).
create or replace function private.set_company_modules(
  p_organisation_id uuid,
  p_shifts_enabled boolean,
  p_people_enabled boolean,
  p_payroll_enabled boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_org public.organisations%rowtype;
  v_before jsonb;
  v_after jsonb;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin']) then
    raise exception 'Only an owner or an admin can switch parts of the app on or off.'
      using errcode = '42501';
  end if;
  if p_shifts_enabled is null or p_people_enabled is null or p_payroll_enabled is null then
    raise exception 'Choose on or off for each part.' using errcode = '22023';
  end if;
  if p_payroll_enabled and not p_people_enabled then
    raise exception 'Payroll needs People. Turn People on, or turn Payroll off.'
      using errcode = 'MLMO1';
  end if;
  if p_shifts_enabled and not p_people_enabled then
    raise exception 'Shifts need People. Turn People on, or turn Shifts off.'
      using errcode = 'MLMO2';
  end if;

  select o.* into v_org
  from public.organisations o
  where o.id = p_organisation_id
  for update;

  -- Slice AP.3 (owner decision 1): a module Metalira support removed stays off.
  perform private.assert_module_not_locked(v_org, 'shifts', p_shifts_enabled);
  perform private.assert_module_not_locked(v_org, 'people', p_people_enabled);
  perform private.assert_module_not_locked(v_org, 'payroll', p_payroll_enabled);

  v_before := jsonb_build_object(
    'shifts_enabled', v_org.shifts_enabled,
    'people_enabled', v_org.people_enabled,
    'payroll_enabled', v_org.payroll_enabled
  );
  v_after := jsonb_build_object(
    'shifts_enabled', p_shifts_enabled,
    'people_enabled', p_people_enabled,
    'payroll_enabled', p_payroll_enabled
  );
  if v_before = v_after then
    return v_after || jsonb_build_object('changed', false);
  end if;

  if v_org.shifts_enabled and not p_shifts_enabled then
    perform private.assert_shifts_can_be_switched_off(p_organisation_id);
  end if;

  -- Only the switches change. No data in any module is touched.
  update public.organisations o
  set shifts_enabled = p_shifts_enabled,
      people_enabled = p_people_enabled,
      payroll_enabled = p_payroll_enabled
  where o.id = p_organisation_id;

  perform private.log_audit_impl(
    p_organisation_id, 'company.modules_changed', 'organisations', p_organisation_id,
    v_before, v_after, null
  );
  return v_after || jsonb_build_object('changed', true);
end;
$$;

-- Restated from 20261120100000_business_type_modules.sql; the only change: locked modules stay off (AP.3).
create or replace function private.set_company_business_type(
  p_organisation_id uuid,
  p_business_type text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_org public.organisations%rowtype;
  v_default boolean;
  v_reset boolean;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin']) then
    raise exception 'Only an owner or an admin can change what the business does.'
      using errcode = '42501';
  end if;
  if p_business_type is null or p_business_type not in ('workforce', 'services') then
    raise exception 'Choose what your business does.' using errcode = '22023';
  end if;

  select o.* into v_org
  from public.organisations o
  where o.id = p_organisation_id
  for update;

  if v_org.business_type = p_business_type then
    return jsonb_build_object('business_type', p_business_type, 'changed', false, 'modules_reset', false);
  end if;

  v_reset := v_org.setup_completed_at is null;
  -- Slice AP.3: a module Metalira support removed stays off; People off takes Shifts and Payroll
  -- with it (they need People).
  v_default := p_business_type = 'workforce' and not ('people' = any (v_org.modules_locked));

  if v_reset and v_org.shifts_enabled and not v_default then
    perform private.assert_shifts_can_be_switched_off(p_organisation_id);
  end if;

  update public.organisations o
  set business_type = p_business_type,
      shifts_enabled = case when v_reset then v_default and not ('shifts' = any (v_org.modules_locked)) else o.shifts_enabled end,
      people_enabled = case when v_reset then v_default else o.people_enabled end,
      payroll_enabled = case when v_reset then v_default and not ('payroll' = any (v_org.modules_locked)) else o.payroll_enabled end
  where o.id = p_organisation_id;

  perform private.log_audit_impl(
    p_organisation_id, 'company.business_type_set', 'organisations', p_organisation_id,
    jsonb_build_object(
      'business_type', v_org.business_type,
      'shifts_enabled', v_org.shifts_enabled,
      'people_enabled', v_org.people_enabled,
      'payroll_enabled', v_org.payroll_enabled
    ),
    jsonb_build_object(
      'business_type', p_business_type,
      'shifts_enabled', case when v_reset then v_default and not ('shifts' = any (v_org.modules_locked)) else v_org.shifts_enabled end,
      'people_enabled', case when v_reset then v_default else v_org.people_enabled end,
      'payroll_enabled', case when v_reset then v_default and not ('payroll' = any (v_org.modules_locked)) else v_org.payroll_enabled end
    ),
    null
  );
  return jsonb_build_object('business_type', p_business_type, 'changed', true, 'modules_reset', v_reset);
end;
$$;

-- Restated from 20261204180100_membership_packs.sql; the only change: a locked Lira stays off (AP.3).
create or replace function private.set_company_lira(p_organisation_id uuid, p_enabled boolean)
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

  -- Slice AP.3: Lira removed by Metalira support stays off.
  if p_enabled and exists (
    select 1 from public.organisations o
    where o.id = p_organisation_id and 'lira' = any (o.modules_locked)
  ) then
    raise exception 'Metalira support turned Lira off for your company. Contact Metalira support to turn it back on.'
      using errcode = 'MLMO5';
  end if;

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

-- Restated from 20261204180200_super_admin.sql; the only change: provisioned owner invites (AP.3).
create or replace function private.accept_membership_invite_impl(p_token text)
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
  -- Slice AP.3 review L3: nobody joins a banned company, and a banned login joins nothing.
  if private.company_banned(inv.organisation_id) or private.login_banned(uid) then
    raise exception 'this invite is no longer valid' using errcode = '42501';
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

  -- Slice AP.3: an owner invite Metalira support made with a new company (no inviter in the
  -- company): usable while the company has no owner yet and isn't banned or suspended by a ban.
  if inv.provisioned then
    if inv.role <> 'owner' or private.owner_count(inv.organisation_id) > 0
      or private.company_banned(inv.organisation_id) then
      raise exception 'this invite is no longer valid' using errcode = '42501';
    end if;
  else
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

  end if;

  if inv.role = 'owner' and not inv.provisioned then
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
  values (inv.organisation_id, uid, inv.role, case when inv.provisioned then uid else inv.created_by end,
    inv.custom_role_id);

  update public.membership_invites i
  set accepted_at = now(),
      accepted_by = uid
  where i.id = inv.id;

  return inv.organisation_id;
end;
$function$;

-- Restated from 20261205090000_custom_roles.sql; the only change: a provisioned invite reads as from Metalira (AP.3).
create or replace function private.membership_invite_lookup_impl(p_token text)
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
    case when i.provisioned then 'Metalira' else p.full_name end,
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

-- ---------------------------------------------------------------------------------------------
-- 10. Provisioning a company
-- ---------------------------------------------------------------------------------------------

-- A new company with no owner yet and an owner invite (owner admins). The invite's token is made
-- and hashed by the server afterwards (platform_owner_invite_issue, secret key only): until then
-- it holds the hash of random bytes nobody has, so no admin ever holds a token. Modules: the
-- given ones are on and the rest off, none locked (the company's owner may change Shifts, People
-- and Payroll as usual; Lira always starts off, the owner turns it on). The trial is 1 to 90 days
-- (30 by default, as 9.4); a plan given is the plan chosen for the trial's end, as an owner's own
-- choice (9.4 prices and invoices it). At most 20 companies an admin in 24 hours (MLPAL).
create function private.platform_admin_provision_company(
  p_name text,
  p_business_type text,
  p_owner_name text,
  p_owner_email text,
  p_trial_days integer default null,
  p_plan_code text default null,
  p_cycle text default null,
  p_committed_workers integer default null,
  p_modules text[] default null,
  p_test boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('provision');
  v_name text := btrim(coalesce(p_name, ''));
  v_owner_name text := btrim(coalesce(p_owner_name, ''));
  v_email text;
  v_days integer := coalesce(p_trial_days, 30);
  v_modules text[];
  v_plan public.subscription_plans;
  v_org uuid;
  v_invite uuid;
  v_login uuid;
begin
  perform set_config('metalira.platform_support', 'on', true);
  perform pg_advisory_xact_lock(hashtextextended('platform_provision:' || v_me::text, 0));
  if (select count(*) from private.platform_company_provisions p
      where p.provisioned_by = v_me and p.created_at > now() - interval '24 hours') >= 20 then
    raise exception 'You set up 20 companies in the last 24 hours. Try again tomorrow.' using errcode = 'MLPAL';
  end if;
  if char_length(v_name) not between 1 and 200 or v_name ~ '[\x01-\x1f\x7f-\x9f<>]'
    or v_name ~* '(://|www\.)' then
    raise exception 'Give the company''s name: plain text, 1 to 200 characters, no web address.'
      using errcode = 'MLPAS';
  end if;
  if p_business_type is null or p_business_type not in ('workforce', 'services') then
    raise exception 'Choose what the business does.' using errcode = 'MLPAS';
  end if;
  if char_length(v_owner_name) not between 1 and 120 or v_owner_name ~ '[\x01-\x1f\x7f-\x9f<>]'
    or v_owner_name ~* '(://|www\.)' or private.has_personal_number(v_owner_name) then
    raise exception 'Give the owner''s name: plain text, 1 to 120 characters.' using errcode = 'MLPAS';
  end if;
  v_email := private.platform_admin_clean_email(p_owner_email);
  v_login := private.platform_admin_login_of(v_email);
  if v_email like '%.invalid' or (v_login is not null and private.platform_admin_is_worker_login(v_login)) then
    raise exception 'That address is a worker app login and can''t own a company.' using errcode = 'MLPA2';
  end if;
  if v_days not between 1 and 90 then
    raise exception 'A trial is 1 to 90 days.' using errcode = 'MLPAS';
  end if;
  if p_plan_code is not null then
    v_plan := private.subscription_plan_on(p_plan_code, private.subscription_today());
    if v_plan.id is null or p_cycle is null or p_cycle not in ('monthly', 'annual') then
      raise exception 'Choose one of the plans and monthly or annual billing.' using errcode = 'MLSUA';
    end if;
    if p_cycle = 'annual' and v_plan.includes_workers
      and (p_committed_workers is null or p_committed_workers not between 0 and 1000000) then
      raise exception 'Annual billing needs the number of workers committed to.' using errcode = 'MLSUA';
    end if;
    if p_cycle = 'monthly' and p_committed_workers is not null then
      raise exception 'Monthly billing counts active workers each month; no commitment.' using errcode = 'MLSUA';
    end if;
  elsif p_cycle is not null or p_committed_workers is not null then
    raise exception 'Choose a plan first.' using errcode = 'MLSUA';
  end if;
  v_modules := coalesce(p_modules, case when p_business_type = 'workforce'
    then array['shifts', 'people', 'payroll', 'projects', 'revenue', 'costs', 'stores']
    else array['projects', 'revenue', 'costs', 'stores'] end);
  if array_position(v_modules, null) is not null
    or not (v_modules <@ array['shifts', 'people', 'payroll', 'projects', 'revenue', 'costs', 'stores']) then
    raise exception 'Choose modules from the list (Lira is turned on by the company''s owner).' using errcode = 'MLPAS';
  end if;
  if ('payroll' = any (v_modules) or 'shifts' = any (v_modules)) and not ('people' = any (v_modules)) then
    raise exception 'Shifts and Payroll need People.' using errcode = 'MLPAS';
  end if;

  insert into public.organisations (
    name, created_by, business_type, shifts_enabled, people_enabled, payroll_enabled,
    projects_enabled, revenue_enabled, costs_enabled, stores_enabled
  ) values (
    v_name, null, p_business_type, 'shifts' = any (v_modules), 'people' = any (v_modules),
    'payroll' = any (v_modules), 'projects' = any (v_modules), 'revenue' = any (v_modules),
    'costs' = any (v_modules), 'stores' = any (v_modules)
  )
  returning id into v_org;

  -- The trial 9.4's trigger started today, at the length asked; a plan given waits for its end.
  update public.company_subscriptions s
  set trial_ends_on = s.trial_started_on + v_days,
      chosen_plan_code = p_plan_code,
      chosen_cycle = case when p_plan_code is not null then p_cycle end,
      chosen_committed_workers = case
        when p_plan_code is not null and p_cycle = 'annual'
          then case when v_plan.includes_workers then p_committed_workers else 0 end
      end,
      chosen_at = case when p_plan_code is not null then now() end,
      chosen_by = null,
      updated_at = now()
  where s.organisation_id = v_org;

  if coalesce(p_test, false) then
    insert into private.platform_company_labels (subject_organisation_id, kind, added_by)
    values (v_org, 'test', v_me);
  end if;

  insert into public.membership_invites (organisation_id, email, role, token_hash, created_by, provisioned)
  values (v_org, v_email, 'owner',
    encode(extensions.digest(extensions.gen_random_bytes(32), 'sha256'), 'hex'), null, true)
  returning id into v_invite;

  insert into private.platform_company_provisions (
    subject_organisation_id, provisioned_by, owner_email, owner_name, trial_days, plan_code, cycle,
    test_account
  ) values (v_org, v_me, v_email, v_owner_name, v_days, p_plan_code, p_cycle, coalesce(p_test, false));

  perform private.platform_admin_company_audit(v_org, 'metalira_support.company_provisioned', null,
    jsonb_build_object('business_type', p_business_type, 'modules', to_jsonb(v_modules),
      'trial_days', v_days, 'plan_code', p_plan_code, 'cycle', p_cycle));
  perform private.platform_admin_log('company.provisioned', v_login, v_email, null,
    jsonb_build_object('name', v_name, 'business_type', p_business_type, 'modules', to_jsonb(v_modules),
      'trial_days', v_days, 'plan_code', p_plan_code, 'cycle', p_cycle,
      'test', coalesce(p_test, false), 'invite_id', v_invite),
    null, v_org);
  return jsonb_build_object('organisation_id', v_org, 'invite_id', v_invite);
end;
$$;

-- A new owner invite for a provisioned company that has no owner yet (the old link stops). At most
-- 5 links a company in 24 hours (MLPAT).
create function private.platform_admin_owner_invite_resend(p_organisation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('provision');
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_old public.membership_invites;
  v_invite uuid;
begin
  if private.owner_count(p_organisation_id) > 0 or private.company_banned(p_organisation_id) then
    raise exception 'The company has an owner, or is banned: no owner invite to send.' using errcode = 'MLPAT';
  end if;
  select * into v_old from public.membership_invites i
  where i.organisation_id = p_organisation_id and i.provisioned and i.accepted_at is null
  order by i.created_at desc limit 1
  for update;
  if v_old.id is null then
    raise exception 'This company wasn''t set up from the portal.' using errcode = 'MLPAT';
  end if;
  if (select count(*) from private.platform_owner_invite_issues x
      where x.subject_organisation_id = p_organisation_id and x.issued_at > now() - interval '24 hours') >= 5 then
    raise exception 'The owner invite was sent 5 times today. Try again tomorrow.' using errcode = 'MLPAT';
  end if;
  update public.membership_invites i
  set revoked_at = now(), revoked_by = null
  where i.organisation_id = p_organisation_id and i.provisioned and i.accepted_at is null
    and i.revoked_at is null;
  insert into public.membership_invites (organisation_id, email, role, token_hash, created_by, provisioned)
  values (p_organisation_id, v_old.email, 'owner',
    encode(extensions.digest(extensions.gen_random_bytes(32), 'sha256'), 'hex'), null, true)
  returning id into v_invite;
  perform private.platform_admin_company_audit(p_organisation_id, 'metalira_support.owner_invite_resent',
    null, null);
  perform private.platform_admin_log('company.owner_invite_resent', null, v_old.email, null,
    jsonb_build_object('invite_id', v_invite), null, p_organisation_id);
  return jsonb_build_object('organisation_id', p_organisation_id, 'invite_id', v_invite);
end;
$$;

-- Server only (secret key): sets the provisioned invite's real token hash once and starts its 7
-- days. Returns what the email needs.
create function private.platform_owner_invite_issue(p_invite_id uuid, p_token_hash text)
returns table (email text, organisation_name text, expires_at timestamptz)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_row public.membership_invites;
  v_expires timestamptz := now() + interval '7 days';
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'give a token hash' using errcode = '22023';
  end if;
  select * into v_row from public.membership_invites i where i.id = p_invite_id for update;
  if v_row.id is null or not v_row.provisioned or v_row.accepted_at is not null
    or v_row.revoked_at is not null
    or exists (select 1 from private.platform_owner_invite_issues x where x.invite_id = p_invite_id) then
    raise exception 'That invite can no longer be used.' using errcode = 'MLPAF';
  end if;
  insert into private.platform_owner_invite_issues (invite_id, subject_organisation_id)
  values (p_invite_id, v_row.organisation_id);
  update public.membership_invites i
  set token_hash = p_token_hash, sent_at = now(), expires_at = v_expires
  where i.id = p_invite_id;
  return query
    select v_row.email, o.name, v_expires from public.organisations o where o.id = v_row.organisation_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 11. Subscription actions
-- ---------------------------------------------------------------------------------------------

-- Free days before the first paid period: the trial ends later (1 to 90 days an action, never
-- more than 365 days after it started; MLPAK). The owner's own one-time extension is left as it
-- is. A trial that ran out (read-only, no plan) runs again from today. Never on a banned or closing
-- company (MLPAN).
create function private.platform_admin_extend_trial(p_organisation_id uuid, p_days integer, p_reason text)
returns date
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('extend');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_sub public.company_subscriptions;
  v_today date := private.subscription_today();
  v_end date;
begin
  if private.company_banned(p_organisation_id) or exists (
    select 1 from public.company_closures c
    where c.organisation_id = p_organisation_id and c.cancelled_at is null
  ) then
    raise exception 'The company is banned or closing.' using errcode = 'MLPAN';
  end if;
  if p_days is null or p_days not between 1 and 90 then
    raise exception 'Give 1 to 90 days.' using errcode = 'MLPAK';
  end if;
  select * into v_sub from public.company_subscriptions s
  where s.organisation_id = p_organisation_id for update;
  if not found or v_sub.period_start is not null then
    raise exception 'Only a company that hasn''t started paying has a trial to extend. Use a credit note or a discount for a paying company.'
      using errcode = 'MLPAK';
  end if;
  v_end := greatest(v_sub.trial_ends_on, v_today) + p_days;
  if v_end > v_sub.trial_started_on + 365 then
    raise exception 'A trial ends at most 365 days after it started (%).',
      to_char(v_sub.trial_started_on + 365, 'FMDD Mon YYYY')
      using errcode = 'MLPAK';
  end if;
  update public.company_subscriptions s
  set trial_ends_on = v_end, updated_at = now()
  where s.organisation_id = p_organisation_id;
  perform private.subscription_refresh_status(p_organisation_id, v_today);
  perform private.platform_admin_company_audit(p_organisation_id, 'metalira_support.trial_extended',
    jsonb_build_object('trial_ends_on', v_sub.trial_ends_on),
    jsonb_build_object('trial_ends_on', v_end, 'days', p_days));
  perform private.platform_admin_log('company.trial_extended', null, v_org.name,
    jsonb_build_object('trial_ends_on', v_sub.trial_ends_on),
    jsonb_build_object('trial_ends_on', v_end, 'days', p_days), v_reason, p_organisation_id);
  return v_end;
end;
$$;

-- The plan, cycle and committed workers for the next invoice (or the trial's end), as an owner's
-- own choice (9.4's choose_subscription_plan, line for line but for the owner check): the daily job
-- starts the period and 9.4's pricing writes the invoice and its VAT. Posted invoices never change.
create function private.platform_admin_set_plan(
  p_organisation_id uuid,
  p_plan_code text,
  p_cycle text,
  p_committed_workers integer,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('billing');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_plan public.subscription_plans;
  v_before public.company_subscriptions;
  v_row public.company_subscriptions;
begin
  if private.company_banned(p_organisation_id) then
    raise exception 'The company is banned.' using errcode = 'MLPAN';
  end if;
  v_plan := private.subscription_plan_on(p_plan_code, private.subscription_today());
  if v_plan.id is null then
    raise exception 'Choose one of the plans.' using errcode = 'MLSUA';
  end if;
  if p_cycle is null or p_cycle not in ('monthly', 'annual') then
    raise exception 'Choose monthly or annual billing.' using errcode = 'MLSUA';
  end if;
  if p_cycle = 'annual' and v_plan.includes_workers
    and (p_committed_workers is null or p_committed_workers not between 0 and 1000000)
  then
    raise exception 'Annual billing needs the number of workers committed to.' using errcode = 'MLSUA';
  end if;
  if p_cycle = 'monthly' and p_committed_workers is not null then
    raise exception 'Monthly billing counts active workers each month; no commitment.' using errcode = 'MLSUA';
  end if;
  if p_plan_code = 'services' then
    if exists (
      select 1 from public.workers w
      where w.organisation_id = p_organisation_id and w.status = 'active'
    ) then
      raise exception 'The Services plan has no workers; the company has active workers.'
        using errcode = 'MLSU4';
    end if;
    if (
      select count(*) from public.memberships m
      where m.organisation_id = p_organisation_id and m.role::text not in ('worker', 'client_approver')
    ) > 3 then
      raise exception 'The Services plan has 3 manager logins; the company has more.'
        using errcode = 'MLSU4';
    end if;
  end if;
  select * into v_before from public.company_subscriptions s
  where s.organisation_id = p_organisation_id for update;
  update public.company_subscriptions s
  set chosen_plan_code = p_plan_code,
      chosen_cycle = p_cycle,
      chosen_committed_workers = case
        when p_cycle = 'annual' then case when v_plan.includes_workers then p_committed_workers else 0 end
      end,
      chosen_at = now(),
      chosen_by = null,
      updated_at = now()
  where s.organisation_id = p_organisation_id
  returning * into v_row;
  if not found then
    raise exception 'No subscription for this company.' using errcode = 'MLSUA';
  end if;
  perform private.platform_admin_company_audit(p_organisation_id, 'metalira_support.plan_chosen',
    jsonb_build_object('plan_code', v_before.chosen_plan_code, 'cycle', v_before.chosen_cycle),
    jsonb_build_object('plan_code', p_plan_code, 'cycle', p_cycle,
      'committed_workers', v_row.chosen_committed_workers));
  perform private.platform_admin_log('company.plan_chosen', null, v_org.name,
    jsonb_build_object('plan_code', v_before.chosen_plan_code, 'cycle', v_before.chosen_cycle,
      'committed_workers', v_before.chosen_committed_workers),
    jsonb_build_object('plan_code', p_plan_code, 'cycle', p_cycle,
      'committed_workers', v_row.chosen_committed_workers),
    v_reason, p_organisation_id);
  return jsonb_build_object('plan_code', v_row.chosen_plan_code, 'cycle', v_row.chosen_cycle,
    'committed_workers', v_row.chosen_committed_workers);
end;
$$;

-- 9.4's set_subscription_discount (basis points, 0 to 10,000; from the next invoice), with a reason.
create function private.platform_admin_set_discount(p_organisation_id uuid, p_bps integer, p_reason text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('billing');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_before integer;
begin
  if p_bps is null or p_bps not between 0 and 10000 then
    raise exception 'A discount is 0%% to 100%%.' using errcode = 'MLPAV';
  end if;
  if char_length(v_reason) > 200 then
    raise exception 'Keep a discount''s reason to 200 characters.' using errcode = 'MLPAJ';
  end if;
  select s.discount_bps into v_before from public.company_subscriptions s
  where s.organisation_id = p_organisation_id for update;
  if v_before is null then
    raise exception 'No subscription for this company.' using errcode = 'MLSUA';
  end if;
  if v_before = p_bps then
    raise exception 'The discount is already that.' using errcode = 'MLPAV';
  end if;
  perform private.set_subscription_discount(p_organisation_id, p_bps, v_reason);
  perform private.platform_admin_company_audit(p_organisation_id, 'metalira_support.discount_set',
    jsonb_build_object('discount_bps', v_before), jsonb_build_object('discount_bps', p_bps));
  perform private.platform_admin_log('company.discount_set', null, v_org.name,
    jsonb_build_object('discount_bps', v_before), jsonb_build_object('discount_bps', p_bps),
    v_reason, p_organisation_id);
  return p_bps;
end;
$$;

-- 9.4's credit note on one whole subscription invoice of the company (VAT reversed with it;
-- refund_due when it was paid, refunded by hand outside the app). Issued by "Metalira support".
create function private.platform_admin_credit_invoice(
  p_organisation_id uuid,
  p_invoice_number text,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('billing');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_invoice uuid;
  v_note public.subscription_credit_notes;
begin
  if char_length(v_reason) > 300 then
    raise exception 'Keep a credit note''s reason to 300 characters.' using errcode = 'MLPAJ';
  end if;
  select i.id into v_invoice from public.subscription_invoices i
  where i.organisation_id = p_organisation_id and i.number = btrim(coalesce(p_invoice_number, ''));
  if v_invoice is null then
    raise exception 'That invoice isn''t this company''s.' using errcode = 'MLPAR';
  end if;
  if exists (select 1 from public.subscription_credit_notes c where c.invoice_id = v_invoice) then
    raise exception 'That invoice already has a credit note.' using errcode = 'MLPAR';
  end if;
  v_note := private.issue_subscription_credit_note(v_invoice, v_reason, 'Metalira support');
  perform private.platform_admin_company_audit(p_organisation_id, 'metalira_support.credit_note_issued',
    null, jsonb_build_object('credit_note', v_note.number, 'invoice', btrim(p_invoice_number),
      'total_kobo', v_note.total_kobo, 'refund_due', v_note.refund_due));
  perform private.platform_admin_log('company.credit_note_issued', null, v_org.name, null,
    jsonb_build_object('credit_note', v_note.number, 'invoice', btrim(p_invoice_number),
      'net_kobo', v_note.net_kobo, 'vat_kobo', v_note.vat_kobo, 'total_kobo', v_note.total_kobo,
      'refund_due', v_note.refund_due),
    v_reason, p_organisation_id);
  return jsonb_build_object('number', v_note.number, 'refund_due', v_note.refund_due,
    'total_kobo', private.platform_admin_kobo(v_note.total_kobo));
end;
$$;

-- Subscription payments waiting for review (9.4), for owner and billing admins: amounts as kobo
-- strings. A company the admin belongs to is shown without its name.
create function private.platform_admin_payments_to_review()
returns table (
  id uuid,
  transaction_reference text,
  outcome text,
  organisation_id uuid,
  organisation_name text,
  invoice_number text,
  amount_kobo text,
  currency text,
  provider_env text,
  recorded_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('billing');
  return query
    select u.id, u.transaction_reference, u.outcome, u.buyer_organisation_id,
      case when exists (
        select 1 from public.memberships m
        where m.organisation_id = u.buyer_organisation_id and m.user_id = auth.uid()
      ) then null else o.name end,
      u.invoice_number, u.amount_kobo::text, u.currency, u.provider_env, u.recorded_at
    from private.subscription_payments_to_review u
    left join public.organisations o on o.id = u.buyer_organisation_id
    order by u.recorded_at
    limit 500;
end;
$$;

-- Marks a payment waiting for review as looked at, with a note. Money never moves (a refund is
-- made by hand); MLPAC for the admin's own company.
create function private.platform_admin_review_payment(p_unapplied_payment_id uuid, p_note text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('billing');
  v_note text := private.platform_admin_clean_reason(p_note);
  v_row private.subscription_unapplied_payments;
begin
  select * into v_row from private.subscription_payments_to_review u where u.id = p_unapplied_payment_id;
  if v_row.id is null then
    raise exception 'That payment isn''t waiting for review.' using errcode = 'MLPAQ';
  end if;
  if v_row.buyer_organisation_id is not null then
    perform private.platform_admin_assert_outside(v_row.buyer_organisation_id);
  end if;
  insert into private.platform_payment_reviews (unapplied_payment_id, reviewed_by, note)
  values (v_row.id, v_me, v_note)
  on conflict (unapplied_payment_id) do nothing;
  if not found then
    raise exception 'That payment isn''t waiting for review.' using errcode = 'MLPAQ';
  end if;
  if v_row.buyer_organisation_id is not null and exists (
    select 1 from public.organisations o where o.id = v_row.buyer_organisation_id
  ) then
    perform private.platform_admin_company_audit(v_row.buyer_organisation_id,
      'metalira_support.payment_reviewed', null,
      jsonb_build_object('transaction_reference', v_row.transaction_reference,
        'amount_kobo', v_row.amount_kobo, 'outcome', v_row.outcome));
  end if;
  perform private.platform_admin_log('payment.reviewed', null, v_row.transaction_reference, null,
    jsonb_build_object('outcome', v_row.outcome, 'amount_kobo', v_row.amount_kobo,
      'invoice_number', v_row.invoice_number),
    v_note, v_row.buyer_organisation_id);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 12. Modules
-- ---------------------------------------------------------------------------------------------

-- Owner decision 1: adding a module switches it on at once (and unlocks it); removing turns it
-- off and locks it, so the company's owner can't turn it back on; nothing is deleted. Shifts and
-- Payroll need People (add People first; remove Shifts and Payroll first). Shifts can't go while
-- shifts are on the roster ahead (MLMO3). Lira: adding unlocks it and the company's owner turns it
-- on (Lira stays off by default: Claude default under the owner's delegation, 13 Dec 2026).
create function private.platform_admin_set_module(
  p_organisation_id uuid,
  p_module text,
  p_enabled boolean,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('modules');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_on boolean;
  v_locked boolean;
  v_after public.organisations;
begin
  if p_module is null or p_module not in ('shifts', 'people', 'payroll', 'lira', 'projects', 'revenue', 'costs', 'stores')
    or p_enabled is null then
    raise exception 'Choose a module and add or remove.' using errcode = 'MLPAM';
  end if;
  if private.company_banned(p_organisation_id) then
    raise exception 'The company is banned.' using errcode = 'MLPAN';
  end if;
  v_on := case p_module
    when 'shifts' then v_org.shifts_enabled when 'people' then v_org.people_enabled
    when 'payroll' then v_org.payroll_enabled when 'lira' then v_org.lira_enabled
    when 'projects' then v_org.projects_enabled when 'revenue' then v_org.revenue_enabled
    when 'costs' then v_org.costs_enabled else v_org.stores_enabled end;
  v_locked := p_module = any (v_org.modules_locked);

  if p_enabled then
    if (p_module = 'lira' and not v_locked) or (p_module <> 'lira' and v_on and not v_locked) then
      raise exception 'That module is already on (Lira: already available to the company''s owner).'
        using errcode = 'MLPAM';
    end if;
    if p_module in ('shifts', 'payroll') and not v_org.people_enabled then
      raise exception 'Shifts and Payroll need People: add People first.' using errcode = 'MLPAM';
    end if;
  else
    if not v_on and v_locked then
      raise exception 'That module is already removed.' using errcode = 'MLPAM';
    end if;
    if p_module = 'people' and (v_org.shifts_enabled or v_org.payroll_enabled) then
      raise exception 'Shifts and Payroll need People: remove them first.' using errcode = 'MLPAM';
    end if;
    if p_module = 'shifts' and v_org.shifts_enabled then
      perform private.assert_shifts_can_be_switched_off(p_organisation_id);
    end if;
  end if;

  update public.organisations o
  set shifts_enabled = case when p_module = 'shifts' then p_enabled else o.shifts_enabled end,
      people_enabled = case when p_module = 'people' then p_enabled else o.people_enabled end,
      payroll_enabled = case when p_module = 'payroll' then p_enabled else o.payroll_enabled end,
      lira_enabled = case when p_module = 'lira' and not p_enabled then false else o.lira_enabled end,
      projects_enabled = case when p_module = 'projects' then p_enabled else o.projects_enabled end,
      revenue_enabled = case when p_module = 'revenue' then p_enabled else o.revenue_enabled end,
      costs_enabled = case when p_module = 'costs' then p_enabled else o.costs_enabled end,
      stores_enabled = case when p_module = 'stores' then p_enabled else o.stores_enabled end,
      modules_locked = case
        when p_enabled then array_remove(o.modules_locked, p_module)
        when p_module = any (o.modules_locked) then o.modules_locked
        else o.modules_locked || p_module
      end
  where o.id = p_organisation_id
  returning * into v_after;

  perform private.platform_admin_company_audit(p_organisation_id,
    case when p_enabled then 'metalira_support.module_added' else 'metalira_support.module_removed' end,
    jsonb_build_object('module', p_module, 'on', v_on, 'locked', v_locked),
    jsonb_build_object('module', p_module,
      'on', case when p_module = 'lira' then v_after.lira_enabled else p_enabled end,
      'locked', not p_enabled));
  perform private.platform_admin_log(
    case when p_enabled then 'company.module_added' else 'company.module_removed' end,
    null, v_org.name,
    jsonb_build_object('module', p_module, 'on', v_on, 'locked', v_locked),
    jsonb_build_object('module', p_module,
      'on', case when p_module = 'lira' then v_after.lira_enabled else p_enabled end,
      'locked', not p_enabled),
    v_reason, p_organisation_id);
  return jsonb_build_object('module', p_module, 'enabled', p_enabled,
    'modules_locked', to_jsonb(v_after.modules_locked));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 13. Suspend, ban, lift
-- ---------------------------------------------------------------------------------------------

-- Review L8: at most 6 suspensions and lifts a company in 24 hours (MLPAW), so a company's owners
-- never get a flood of notices. Re-review L-c: a ban is never held back by it (asked, confirmed or
-- applied at once), and bans don't count.
create function private.platform_admin_hold_rate(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (
    select count(*) from private.platform_admin_actions a
    where a.subject_organisation_id = p_organisation_id
      and a.action in ('company.suspended', 'company.suspension_lifted', 'company.ban_lifted')
      and a.created_at > now() - interval '24 hours'
  ) >= 6 then
    raise exception 'This company was suspended or lifted 6 times in 24 hours. Try again tomorrow.'
      using errcode = 'MLPAW';
  end if;
end;
$$;

revoke all on function private.platform_admin_hold_rate(uuid) from public, anon, authenticated;

-- Suspension: the company becomes read-only (9.4's guard, MLSU1, with its own sentence). Owner
-- admins; one admin is enough. Returns the owners to email.
create function private.platform_admin_suspend(p_organisation_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('suspend');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_hold uuid;
begin
  if private.company_hold(p_organisation_id) is not null then
    raise exception 'The company is already suspended or banned.' using errcode = 'MLPAN';
  end if;
  perform private.platform_admin_hold_rate(p_organisation_id);
  insert into private.platform_company_holds (subject_organisation_id, kind, reason, placed_by)
  values (p_organisation_id, 'suspend', v_reason, v_me)
  returning id into v_hold;
  perform private.platform_admin_company_audit(p_organisation_id, 'metalira_support.company_suspended',
    jsonb_build_object('hold', null), jsonb_build_object('hold', 'suspend'));
  perform private.platform_admin_log('company.suspended', null, v_org.name, null,
    jsonb_build_object('hold', 'suspend'), v_reason, p_organisation_id);
  return jsonb_build_object('status', 'applied', 'hold_id', v_hold, 'organisation_id', p_organisation_id,
    'organisation_name', v_org.name, 'owners', private.platform_company_owner_contacts(p_organisation_id));
end;
$$;

-- Applies a ban already checked (directly with one admin, or at a second admin's confirmation).
-- A suspension in force is replaced. A closure opens (reason 'banned', no person as closer) unless
-- one is open already, so 9.2's daily job deletes the data 3 months later; its own owner emails
-- are marked sent (the ban's notice replaces them). Every member's sessions end.
create function private.platform_company_ban_apply(
  p_organisation_id uuid,
  p_reason text,
  p_placed_by uuid,
  p_request_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_prev private.platform_company_holds;
  v_closure uuid;
  v_today date;
  v_sessions integer;
  v_hold uuid;
begin
  select * into v_prev from private.platform_company_holds h
  where h.subject_organisation_id = p_organisation_id and h.lifted_at is null
  for update;
  if v_prev.kind = 'ban' then
    raise exception 'The company is already banned.' using errcode = 'MLPAN';
  end if;
  if v_prev.id is not null then
    update private.platform_company_holds h
    set lifted_at = now(), lifted_by = coalesce(auth.uid(), p_placed_by), lift_reason = 'Replaced by a ban'
    where h.id = v_prev.id;
  end if;
  if not exists (
    select 1 from public.company_closures c
    where c.organisation_id = p_organisation_id and c.cancelled_at is null
  ) then
    v_today := (now() at time zone coalesce(v_org.timezone, 'Africa/Lagos'))::date;
    insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on, reason)
    values (p_organisation_id, null, v_today, (v_today + interval '3 months')::date, 'banned')
    returning id into v_closure;
    insert into private.company_closure_notices (closure_id, kind)
    values (v_closure, 'closed'), (v_closure, 'reminder_14'), (v_closure, 'reminder_1')
    on conflict do nothing;
  end if;
  insert into private.platform_company_holds (subject_organisation_id, kind, reason, placed_by, request_id, closure_id)
  values (p_organisation_id, 'ban', p_reason, p_placed_by, p_request_id, v_closure)
  returning id into v_hold;
  delete from auth.sessions s
  where s.user_id in (select m.user_id from public.memberships m where m.organisation_id = p_organisation_id);
  get diagnostics v_sessions = row_count;
  -- Review L3: the company's waiting invites end (lifting the ban doesn't bring them back).
  update public.membership_invites i set revoked_at = now(), revoked_by = null
  where i.organisation_id = p_organisation_id and i.accepted_at is null and i.revoked_at is null;
  update public.worker_invites i set revoked_at = now()
  where i.organisation_id = p_organisation_id and i.used_at is null and i.revoked_at is null;
  update public.onboarding_invites i set status = 'cancelled', decided_at = now()
  where i.organisation_id = p_organisation_id and i.status in ('sent', 'opened');
  perform private.subscription_refresh_status(p_organisation_id, private.subscription_today());
  perform private.platform_admin_company_audit(p_organisation_id, 'metalira_support.company_banned',
    jsonb_build_object('hold', v_prev.kind), jsonb_build_object('hold', 'ban', 'closure_id', v_closure));
  perform private.platform_admin_log('company.banned', null, v_org.name,
    jsonb_build_object('hold', v_prev.kind),
    jsonb_build_object('hold', 'ban', 'closure_id', v_closure, 'request_id', p_request_id,
      'requested_by', private.platform_admin_email(p_placed_by), 'sessions_ended', v_sessions),
    p_reason, p_organisation_id);
  return jsonb_build_object('status', 'applied', 'hold_id', v_hold, 'organisation_id', p_organisation_id,
    'organisation_name', v_org.name, 'owners', private.platform_company_owner_contacts(p_organisation_id));
end;
$$;

revoke all on function private.platform_company_ban_apply(uuid, text, uuid, uuid) from public, anon, authenticated;

-- A ban (owner admins). With one active admin it applies at once; otherwise it waits for a
-- second, different admin to confirm (owner decision 5, AP.1's requests). Returns {status,
-- request_id, owners}.
create function private.platform_admin_ban(p_organisation_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('suspend');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations;
  v_request uuid;
begin
  -- The team lock first, then the company's row: the order a confirmation takes.
  perform pg_advisory_xact_lock(hashtextextended('platform_admins', 0));
  v_org := private.platform_admin_company_for_action(p_organisation_id);
  if private.company_banned(p_organisation_id) then
    raise exception 'The company is already banned.' using errcode = 'MLPAN';
  end if;
  if exists (
    select 1 from private.platform_admin_requests r
    where r.kind = 'ban' and r.subject_organisation_id = p_organisation_id and r.outcome is null
      and r.requested_at > now() - interval '7 days'
  ) then
    raise exception 'A ban for this company is already waiting.' using errcode = 'MLPA8';
  end if;
  if private.platform_admin_active_count() <= 1 then
    return private.platform_company_ban_apply(p_organisation_id, v_reason, v_me, null);
  end if;
  insert into private.platform_admin_requests (kind, subject_organisation_id, reason, requested_by)
  values ('ban', p_organisation_id, v_reason, v_me)
  returning id into v_request;
  perform private.platform_admin_log('company_request.raised', null, v_org.name, null,
    jsonb_build_object('kind', 'ban', 'request_id', v_request), v_reason, p_organisation_id);
  return jsonb_build_object('status', 'pending', 'request_id', v_request, 'hold_id', null,
    'organisation_id', p_organisation_id,
    'organisation_name', v_org.name, 'owners', '[]'::jsonb);
end;
$$;

-- Lifts a suspension or a ban (owner admins, one admin is enough). A ban's own closure is
-- reopened (9.2's clock stops); a closure the owner made themselves stays.
create function private.platform_admin_lift_hold(p_organisation_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('suspend');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_hold private.platform_company_holds;
begin
  select * into v_hold from private.platform_company_holds h
  where h.subject_organisation_id = p_organisation_id and h.lifted_at is null
  for update;
  if v_hold.id is null then
    raise exception 'The company is neither suspended nor banned.' using errcode = 'MLPAN';
  end if;
  perform private.platform_admin_hold_rate(p_organisation_id);
  update private.platform_company_holds h
  set lifted_at = now(), lifted_by = v_me, lift_reason = v_reason
  where h.id = v_hold.id;
  if v_hold.closure_id is not null and exists (
    select 1 from public.company_closures c where c.id = v_hold.closure_id and c.cancelled_at is null
  ) then
    update public.company_closures c set cancelled_at = now(), cancelled_by = null
    where c.id = v_hold.closure_id;
    insert into private.company_closure_notices (closure_id, kind)
    values (v_hold.closure_id, 'reopened')
    on conflict do nothing;
  end if;
  perform private.subscription_refresh_status(p_organisation_id, private.subscription_today());
  perform private.platform_admin_company_audit(p_organisation_id,
    case v_hold.kind when 'ban' then 'metalira_support.ban_lifted' else 'metalira_support.suspension_lifted' end,
    jsonb_build_object('hold', v_hold.kind), jsonb_build_object('hold', null));
  perform private.platform_admin_log(
    case v_hold.kind when 'ban' then 'company.ban_lifted' else 'company.suspension_lifted' end,
    null, v_org.name, jsonb_build_object('hold', v_hold.kind), jsonb_build_object('hold', null),
    v_reason, p_organisation_id);
  return jsonb_build_object('status', 'applied', 'kind', v_hold.kind, 'hold_id', v_hold.id,
    'organisation_id', p_organisation_id,
    'organisation_name', v_org.name, 'owners', private.platform_company_owner_contacts(p_organisation_id));
end;
$$;

-- Bans waiting for a second admin (all, or one company's).
create function private.platform_admin_ban_requests_list(p_organisation_id uuid default null)
returns table (
  id uuid,
  organisation_id uuid,
  organisation_name text,
  reason text,
  requested_by_email text,
  requested_at timestamptz,
  expires_at timestamptz,
  mine boolean,
  can_confirm boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('read');
  return query
    select r.id, r.subject_organisation_id, o.name, r.reason,
      private.platform_admin_email(r.requested_by), r.requested_at,
      r.requested_at + interval '7 days', r.requested_by = auth.uid(),
      private.platform_admin_may_confirm(r.id) and not exists (
        select 1 from public.memberships m
        where m.organisation_id = r.subject_organisation_id and m.user_id = auth.uid()
      )
    from private.platform_admin_requests r
    left join public.organisations o on o.id = r.subject_organisation_id
    where r.kind = 'ban' and r.outcome is null and r.requested_at > now() - interval '7 days'
      and (p_organisation_id is null or r.subject_organisation_id = p_organisation_id)
    order by r.requested_at;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 14. Labels and notes (Metalira's own records: the platform log, never the company's log)
-- ---------------------------------------------------------------------------------------------

create function private.platform_admin_add_label(p_organisation_id uuid, p_kind text, p_text text default null)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  -- Review L5: the test label changes the revenue figures: owner and billing admins only; every
  -- other label owner and support admins.
  v_me uuid := private.platform_admin_assert(case when p_kind = 'test' then 'billing' else 'support' end);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_text text := nullif(btrim(coalesce(p_text, '')), '');
  v_id uuid;
begin
  if p_kind is null or p_kind not in ('pilot', 'test', 'vip', 'at_risk', 'custom')
    or (p_kind = 'custom') <> (v_text is not null)
    or (v_text is not null and v_text !~ '^[A-Za-z0-9][A-Za-z0-9 &''-]{0,39}$') then
    raise exception 'Choose a label, or type a custom one: letters, numbers and spaces, 40 at most.'
      using errcode = 'MLPAO';
  end if;
  if p_kind = 'custom' and (
    select count(*) from private.platform_company_labels l
    where l.subject_organisation_id = p_organisation_id and l.kind = 'custom' and l.removed_at is null
  ) >= 10 then
    raise exception 'A company has at most 10 custom labels.' using errcode = 'MLPAO';
  end if;
  insert into private.platform_company_labels (subject_organisation_id, kind, custom_text, added_by)
  values (p_organisation_id, p_kind, v_text, v_me)
  on conflict do nothing
  returning id into v_id;
  if v_id is null then
    raise exception 'The company already has that label.' using errcode = 'MLPAO';
  end if;
  perform private.platform_admin_log('company.label_added', null, v_org.name, null,
    jsonb_build_object('label', p_kind, 'text', v_text), null, p_organisation_id);
  return v_id;
end;
$$;

create function private.platform_admin_remove_label(p_organisation_id uuid, p_label_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  -- Review L5: as adding (the test label: owner and billing admins).
  v_me uuid := private.platform_admin_assert(case when exists (
    select 1 from private.platform_company_labels l where l.id = p_label_id and l.kind = 'test'
  ) then 'billing' else 'support' end);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_row private.platform_company_labels;
begin
  update private.platform_company_labels l
  set removed_at = now(), removed_by = v_me
  where l.id = p_label_id and l.subject_organisation_id = p_organisation_id and l.removed_at is null
  returning * into v_row;
  if v_row.id is null then
    raise exception 'The company doesn''t have that label.' using errcode = 'MLPAO';
  end if;
  perform private.platform_admin_log('company.label_removed', null, v_org.name,
    jsonb_build_object('label', v_row.kind, 'text', v_row.custom_text), null, null, p_organisation_id);
end;
$$;

create function private.platform_admin_add_note(p_organisation_id uuid, p_body text)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('support');
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_body text := btrim(coalesce(p_body, ''));
  v_id bigint;
begin
  if char_length(v_body) not between 1 and 2000 or v_body ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'
    or private.has_personal_number(v_body) then
    raise exception 'A note is 1 to 2,000 characters, with no account or ID numbers.' using errcode = 'MLPAP';
  end if;
  insert into private.platform_company_notes (subject_organisation_id, author_user_id, body)
  values (p_organisation_id, v_me, v_body)
  returning id into v_id;
  perform private.platform_admin_log('company.note_added', null, v_org.name, null,
    jsonb_build_object('note_id', v_id), null, p_organisation_id);
  return v_id;
end;
$$;

-- Labels and hold for the customer list (the companies on one page).
create function private.platform_admin_company_flags(p_ids uuid[])
returns table (organisation_id uuid, labels text[], hold text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('read');
  return query
    select x.id,
      coalesce((select array_agg(case when l.kind = 'custom' then l.custom_text else l.kind end
          order by l.added_at)
        from private.platform_company_labels l
        where l.subject_organisation_id = x.id and l.removed_at is null), '{}'::text[]),
      private.company_hold(x.id)
    from unnest(coalesce(p_ids[1:500], '{}'::uuid[])) as x(id);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- AP.1 and AP.2 restated for AP.3
-- ---------------------------------------------------------------------------------------------

-- Restated from 20261213100000_platform_admins.sql; added: the ban request's company and reason never change (AP.3).
create or replace function private.platform_admin_requests_decide_once()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.outcome is not null
    or new.outcome is null
    or new.id is distinct from old.id
    or new.kind is distinct from old.kind
    or new.target_user_id is distinct from old.target_user_id
    or new.target_email is distinct from old.target_email
    or new.role is distinct from old.role
    or new.requested_by is distinct from old.requested_by
    or new.requested_at is distinct from old.requested_at
    or new.subject_organisation_id is distinct from old.subject_organisation_id -- AP.3
    or new.reason is distinct from old.reason then
    raise exception 'A request is only ever decided, once.' using errcode = 'MLPAE';
  end if;
  return new;
end;
$$;

-- Restated from 20261213100000_platform_admins.sql; the only change: bans are listed apart (AP.3).
create or replace function private.platform_admin_requests_list()
returns table (
  id uuid,
  kind text,
  target_user_id uuid,
  target_email text,
  role text,
  role_now text,
  requested_by_email text,
  requested_at timestamptz,
  expires_at timestamptz,
  mine boolean,
  can_confirm boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('read');
  return query
    select r.id, r.kind, r.target_user_id,
      coalesce(r.target_email, private.platform_admin_email(r.target_user_id)), r.role,
      (select a.role from private.platform_admins a
        where a.user_id = r.target_user_id and a.removed_at is null),
      private.platform_admin_email(r.requested_by), r.requested_at,
      r.requested_at + interval '7 days',
      r.requested_by = auth.uid(),
      private.platform_admin_may_confirm(r.id)
    from private.platform_admin_requests r
    where r.outcome is null and r.requested_at > now() - interval '7 days'
      and r.kind <> 'ban' -- AP.3: bans are listed by platform_admin_ban_requests_list
    order by r.requested_at;
end;
$$;

-- Restated from 20261213100000_platform_admins.sql; the only change: a ban request applies the ban (AP.3).
create or replace function private.platform_admin_confirm(p_request_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('confirm');
  v_row private.platform_admin_requests;
  v_invite uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('platform_admins', 0));
  v_row := private.platform_admin_open_request(p_request_id);
  if not private.platform_admin_may_confirm(p_request_id) then
    raise exception 'A second, different admin must confirm this.' using errcode = 'MLPAA';
  end if;
  -- The person who asked must still be an owner.
  if not exists (
    select 1 from private.platform_admins a
    where a.user_id = v_row.requested_by and a.removed_at is null and a.role = 'owner'
  ) then
    raise exception 'That request is no longer waiting.' using errcode = 'MLPA9';
  end if;
  -- Slice AP.3: a ban. The confirmer must be outside the company too (MLPAC, checked as the
  -- ban applies); every other check runs again there.
  if v_row.kind = 'ban' then
    if private.company_banned(v_row.subject_organisation_id) then
      raise exception 'The company is already banned.' using errcode = 'MLPAN';
    end if;
    update private.platform_admin_requests r
    set outcome = 'confirmed', decided_by = v_me, decided_at = now()
    where r.id = p_request_id;
    return private.platform_company_ban_apply(
      v_row.subject_organisation_id, v_row.reason, v_row.requested_by, v_row.id
    ) || jsonb_build_object('kind', 'ban', 'invite_id', null, 'target_user_id', null);
  end if;
  perform private.platform_admin_change_check(
    v_row.kind, v_row.target_user_id, v_row.target_email, v_row.role, v_row.requested_by, v_row.id
  );
  update private.platform_admin_requests r
  set outcome = 'confirmed', decided_by = v_me, decided_at = now()
  where r.id = p_request_id;
  v_invite := private.platform_admin_change_apply(
    v_row.kind, v_row.target_user_id, v_row.target_email, v_row.role, v_row.requested_by, v_row.id
  );
  return jsonb_build_object('invite_id', v_invite, 'kind', v_row.kind, 'target_user_id', v_row.target_user_id);
end;
$$;

-- Restated from 20261213100000_platform_admins.sql; the only change: a ban request is logged with its company (AP.3).
create or replace function private.platform_admin_cancel(p_request_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('confirm');
  v_row private.platform_admin_requests;
  v_outcome text;
begin
  perform pg_advisory_xact_lock(hashtextextended('platform_admins', 0));
  v_row := private.platform_admin_open_request(p_request_id);
  v_outcome := case when v_row.requested_by = v_me then 'withdrawn' else 'declined' end;
  update private.platform_admin_requests r
  set outcome = v_outcome, decided_by = v_me, decided_at = now()
  where r.id = p_request_id;
  perform private.platform_admin_log(
    case when v_row.kind = 'ban' then 'company_request.' else 'admin_request.' end || v_outcome,
    v_row.target_user_id,
    coalesce(v_row.target_email, private.platform_admin_email(v_row.target_user_id),
      (select o.name from public.organisations o where o.id = v_row.subject_organisation_id)),
    jsonb_build_object('kind', v_row.kind, 'role', v_row.role, 'request_id', v_row.id), null, null,
    v_row.subject_organisation_id
  );
end;
$$;

-- Restated from 20261213110000_admin_overview.sql: test accounts (the "test" label) are left out
-- of the figures from AP.3. Every AP.2 figure reads through here.
create or replace function private.platform_admin_companies()
returns setof public.organisations
language sql
stable
security definer
set search_path = ''
as $$
  select o.* from public.organisations o
  where not exists (
    select 1 from private.platform_company_labels l
    where l.subject_organisation_id = o.id and l.kind = 'test' and l.removed_at is null
  )
$$;

revoke all on function private.platform_admin_companies() from public, anon, authenticated;

-- Every company, test accounts included: the customer list and the customer page (AP.3).
create function private.platform_admin_companies_all()
returns setof public.organisations
language sql
stable
security definer
set search_path = ''
as $$
  select o.* from public.organisations o
$$;

revoke all on function private.platform_admin_companies_all() from public, anon, authenticated;

-- Restated from 20261213110000_admin_overview.sql; the only change: test accounts left out (AP.3).
create or replace function private.platform_admin_money()
returns table (env text, month date, kind text, net bigint, vat bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select l.provider_env, date_trunc('month', l.on_date)::date,
    case when coalesce(l.invoice_kind, i.kind) = 'lira_pack' then 'packs' else 'subscriptions' end,
    l.net_kobo, l.vat_kobo
  from private.metalira_sales_ledger l
  left join public.subscription_invoices i on i.number = l.invoice_number
  where (l.entry_kind = 'payment'
     or (l.entry_kind = 'credit_note' and exists (
       select 1 from private.metalira_sales_ledger p
       where p.entry_kind = 'payment' and p.invoice_number = l.invoice_number
         and p.provider_env = l.provider_env
     )))
    -- AP.3: a test account's money is left out (labels outlive the company's data).
    and not private.company_is_test(l.buyer_organisation_id)
$$;

-- Restated from 20261213110000_admin_overview.sql; added: suspended and banned counts (AP.3).
create or replace function private.platform_admin_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_first date;
  v_week date;
  v_statuses jsonb;
  v_signups jsonb;
  v_weeks jsonb;
  v_lost jsonb;
  v_lira jsonb;
  v_revenue jsonb := null;
  v_to_review bigint;
begin
  perform private.platform_admin_assert('read');
  v_today := private.subscription_today();
  v_first := (date_trunc('month', v_today) - interval '11 months')::date;
  v_week := (date_trunc('week', v_today) - interval '11 weeks')::date;

  with c as (
    select o.id, s.status, s.trial_ends_on,
      exists (
        select 1 from public.company_closures cl
        where cl.organisation_id = o.id and cl.cancelled_at is null
      ) as closing,
      private.company_hold(o.id) as hold -- AP.3
    from private.platform_admin_companies() o
    left join public.company_subscriptions s on s.organisation_id = o.id
  )
  select jsonb_build_object(
    'total', count(*),
    'trialing', count(*) filter (where not closing and status = 'trialing'),
    'trial_ending_7', count(*) filter (
      where not closing and status = 'trialing' and trial_ends_on - v_today between 0 and 7),
    'active', count(*) filter (where not closing and status = 'active'),
    'past_due', count(*) filter (where not closing and status = 'past_due'),
    'grace', count(*) filter (where not closing and status = 'grace'),
    'read_only', count(*) filter (where not closing and status = 'read_only'),
    'closing', count(*) filter (where closing),
    'suspended', count(*) filter (where hold = 'suspend'),
    'banned', count(*) filter (where hold = 'ban')
  ) into v_statuses
  from c;

  select coalesce(jsonb_agg(jsonb_build_object('month', m.month, 'count', coalesce(n.count, 0))
    order by m.month), '[]'::jsonb)
  into v_signups
  from (
    select generate_series(v_first, date_trunc('month', v_today)::date, interval '1 month')::date as month
  ) m
  left join (
    select date_trunc('month', (o.created_at at time zone 'Africa/Lagos'))::date as month, count(*) as count
    from private.platform_admin_companies() o
    group by 1
  ) n on n.month = m.month;

  select coalesce(jsonb_agg(jsonb_build_object('week', w.week, 'count', coalesce(n.count, 0))
    order by w.week), '[]'::jsonb)
  into v_weeks
  from (
    select generate_series(v_week, date_trunc('week', v_today)::date, interval '1 week')::date as week
  ) w
  left join (
    select date_trunc('week', (o.created_at at time zone 'Africa/Lagos'))::date as week, count(*) as count
    from private.platform_admin_companies() o
    group by 1
  ) n on n.week = w.week;

  -- Customers lost: closures still closed (a reopened account isn't lost), by the closing month,
  -- from Metalira's own copy, so companies whose data was deleted still count.
  select coalesce(jsonb_agg(jsonb_build_object(
      'month', m.month,
      'count', coalesce(l.count, 0),
      'reasons', coalesce(l.reasons, '{}'::jsonb)
    ) order by m.month), '[]'::jsonb)
  into v_lost
  from (
    select generate_series(v_first, date_trunc('month', v_today)::date, interval '1 month')::date as month
  ) m
  left join (
    select r.month, sum(r.n) as count, jsonb_object_agg(r.reason, r.n) as reasons
    from (
      select date_trunc('month', d.closed_on)::date as month,
        coalesce(d.reason, 'not_given') as reason, count(*) as n
      from private.company_departures d
      where d.reopened_at is null
        and not private.company_is_test(d.subject_organisation_id) -- AP.3 review L6
      group by 1, 2
    ) r
    group by r.month
  ) l on l.month = m.month;

  -- Lira questions by month (counts only), by who asked.
  select coalesce(jsonb_agg(jsonb_build_object(
      'month', m.month,
      'manager', coalesce(u.manager, 0),
      'supervisor', coalesce(u.supervisor, 0),
      'worker', coalesce(u.worker, 0)
    ) order by m.month), '[]'::jsonb)
  into v_lira
  from (
    select generate_series(v_first, date_trunc('month', v_today)::date, interval '1 month')::date as month
  ) m
  left join (
    select date_trunc('month', (q.created_at at time zone 'Africa/Lagos'))::date as month,
      count(*) filter (where q.audience = 'manager') as manager,
      count(*) filter (where q.audience = 'supervisor') as supervisor,
      count(*) filter (where q.audience = 'worker') as worker
    from public.lira_usage q
    where q.created_at >= (v_first::timestamp at time zone 'Africa/Lagos')
      and q.organisation_id in (select o.id from private.platform_admin_companies() o)
    group by 1
  ) u on u.month = m.month;

  -- Review L3: subscription payments waiting for review (live), counted for every admin; the
  -- amount is in the revenue (billing only).
  select count(*) into v_to_review
  from private.subscription_payments_to_review u
  where u.provider_env = 'live'
    and not private.company_is_test(u.buyer_organisation_id); -- AP.3 review L6

  if private.platform_admin_has('billing') then
    v_revenue := private.platform_admin_revenue(v_today);
  end if;

  return jsonb_build_object(
    'today', v_today,
    'statuses', v_statuses,
    'signups_by_month', v_signups,
    'signups_by_week', v_weeks,
    'lost_by_month', v_lost,
    'lira_by_month', v_lira,
    'payments_to_review', v_to_review,
    'revenue', v_revenue
  );
end;
$$;

-- Restated from 20261213110000_admin_overview.sql; AP.3: every company listed (test accounts too, but
-- never on the at-risk list), filters for suspended, banned and test.
create or replace function private.platform_admin_customers(
  p_search text default null,
  p_status text default null,
  p_plan text default null,
  p_business_type text default null,
  p_limit integer default 50,
  p_after_name text default null,
  p_after_id uuid default null,
  p_at_risk boolean default false
)
returns table (
  organisation_id uuid,
  name text,
  business_type text,
  plan_code text,
  cycle text,
  status text,
  closing boolean,
  trial_ends_on date,
  period_end date,
  chosen_plan_code text,
  created_at timestamptz,
  owners integer,
  managers integer,
  managers_signed_in_7 integer,
  managers_signed_in_30 integer,
  managers_active_7 integer,
  last_sign_in_at timestamptz,
  active_workers integer,
  clock_ins_7 integer,
  clock_ins_prev_28 integer,
  last_clock_in_at timestamptz,
  manager_actions_7 integer,
  manager_actions_prev_28 integer,
  invoices_posted_30 integer,
  payroll_runs_30 integer,
  is_mine boolean,
  today date
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_today date := private.subscription_today();
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 500);
begin
  perform private.platform_admin_assert('read');
  if v_search is not null and char_length(v_search) > 100 then
    v_search := left(v_search, 100);
  end if;
  if p_status is not null and p_status not in (
    'trialing', 'trial_ending', 'active', 'past_due', 'grace', 'read_only', 'closing',
    'suspended', 'banned', 'test'
  ) then
    raise exception 'Not a status.' using errcode = '22023';
  end if;
  if p_plan is not null and p_plan not in ('services', 'workforce', 'operations', 'complete') then
    raise exception 'Not a plan.' using errcode = '22023';
  end if;
  if p_business_type is not null and p_business_type not in ('workforce', 'services') then
    raise exception 'Not a business type.' using errcode = '22023';
  end if;

  return query
  with base as (
    select o.id, o.name, o.business_type, o.created_at,
      s.plan_code, s.cycle, s.status, s.trial_ends_on, s.period_end, s.chosen_plan_code,
      exists (
        select 1 from public.company_closures cl
        where cl.organisation_id = o.id and cl.cancelled_at is null
      ) as closing
    from private.platform_admin_companies_all() o
    left join public.company_subscriptions s on s.organisation_id = o.id
    where (v_search is null or o.name ilike '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%')
      and (p_after_name is null
        or (lower(o.name), o.id) > (lower(p_after_name), coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid)))
  ),
  cust as (
    select b.id, b.name, b.business_type, b.plan_code, b.cycle, b.status, b.closing,
      b.trial_ends_on, b.period_end, b.chosen_plan_code, b.created_at,
      mg.owners, mg.managers, mg.signed_7, mg.signed_30, mg.active_7, mg.last_sign_in,
      (select count(*)::integer from public.workers w
        where w.organisation_id = b.id and w.status = 'active') as active_workers,
      (select count(*)::integer from public.punches p
        where p.organisation_id = b.id and p.kind = 'in'
          and p.recorded_at >= now() - interval '7 days') as c7,
      (select count(*)::integer from public.punches p
        where p.organisation_id = b.id and p.kind = 'in'
          and p.recorded_at >= now() - interval '35 days' and p.recorded_at < now() - interval '7 days') as c28,
      (select max(p.recorded_at) from public.punches p
        where p.organisation_id = b.id and p.kind = 'in') as last_clock_in,
      act.a7, act.a28,
      (select count(*)::integer from public.invoices i
        where i.organisation_id = b.id and i.lifecycle = 'posted'
          and i.posted_at >= now() - interval '30 days') as invoices_30,
      (select count(*)::integer from public.payroll_runs r
        where r.organisation_id = b.id and r.created_at >= now() - interval '30 days') as runs_30,
      exists (
        select 1 from public.memberships m where m.organisation_id = b.id and m.user_id = auth.uid()
      ) as mine
    from base b
    cross join lateral (
      select
        count(*) filter (where 'owner'::public.membership_role = any (m.packs))::integer as owners,
        count(*)::integer as managers,
        count(*) filter (where u.last_sign_in_at >= now() - interval '7 days')::integer as signed_7,
        count(*) filter (where u.last_sign_in_at >= now() - interval '30 days')::integer as signed_30,
        -- Review L5: signed in or acted in the last 7 days (a refreshed session keeps working
        -- without a new sign-in, so a sign-in alone undercounts).
        count(*) filter (
          where u.last_sign_in_at >= now() - interval '7 days'
            or exists (
              select 1 from public.audit_log a
              where a.organisation_id = b.id and a.actor_id = m.user_id
                and a.at >= now() - interval '7 days'
            )
        )::integer as active_7,
        max(u.last_sign_in_at) as last_sign_in
      from public.memberships m
      left join auth.users u on u.id = m.user_id
      where m.organisation_id = b.id and m.role <> 'worker'
        and not (m.packs && array['worker', 'client_approver']::public.membership_role[])
    ) mg
    cross join lateral (
      select
        count(*) filter (where a.at >= now() - interval '7 days')::integer as a7,
        count(*) filter (where a.at < now() - interval '7 days')::integer as a28
      from public.audit_log a
      where a.organisation_id = b.id
        and a.at >= now() - interval '35 days'
        and a.actor_id in (
          select m.user_id from public.memberships m
          where m.organisation_id = b.id and m.role <> 'worker'
            and not (m.packs && array['worker', 'client_approver']::public.membership_role[])
        )
    ) act
    where (p_plan is null or b.plan_code = p_plan)
      and (p_business_type is null or b.business_type = p_business_type)
      and (
        p_status is null
        or (p_status = 'closing' and b.closing)
        or (p_status = 'trial_ending' and not b.closing and b.status = 'trialing'
            and b.trial_ends_on - v_today between 0 and 7)
        or (p_status = 'suspended' and private.company_hold(b.id) = 'suspend')
        or (p_status = 'banned' and private.company_hold(b.id) = 'ban')
        or (p_status = 'test' and private.company_is_test(b.id))
        or (p_status not in ('closing', 'trial_ending', 'suspended', 'banned', 'test')
          and not b.closing and b.status = p_status)
      )
  )
  select r.id, r.name, r.business_type, r.plan_code, r.cycle, r.status, r.closing,
    r.trial_ends_on, r.period_end, r.chosen_plan_code, r.created_at,
    r.owners, r.managers, r.signed_7, r.signed_30, r.active_7, r.last_sign_in,
    r.active_workers, r.c7, r.c28, r.last_clock_in, r.a7, r.a28, r.invoices_30, r.runs_30,
    r.mine, v_today
  from cust r
  where not coalesce(p_at_risk, false)
    or (not private.company_is_test(r.id) and private.platform_admin_at_risk(
      r.status, r.closing, r.trial_ends_on, r.chosen_plan_code, v_today,
      r.signed_30, r.active_7, r.a7, r.a28, r.c7, r.c28
    ))
  order by lower(r.name), r.id
  limit v_limit;
end;
$$;

-- Restated from 20261213110000_admin_overview.sql; AP.3: test accounts too, the new modules and locks,
-- and the actions' state (hold, labels, notes, waiting ban, owner invite, payments to review).
create or replace function private.platform_admin_customer(p_organisation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_today date := private.subscription_today();
  v_org public.organisations;
  v_billing boolean;
  v_sub jsonb;
  v_owners jsonb;
  v_counts jsonb;
  v_runs jsonb;
  v_invoices jsonb;
  v_sub_invoices jsonb;
  v_credit_notes jsonb;
  v_closure jsonb;
  v_lira jsonb;
  v_ap3 jsonb;
begin
  perform private.platform_admin_assert('read');
  select o.* into v_org from private.platform_admin_companies_all() o where o.id = p_organisation_id;
  if not found then
    raise exception 'No such company.' using errcode = 'MLPAI';
  end if;
  perform private.platform_admin_assert_outside(p_organisation_id);
  v_billing := private.platform_admin_has('billing');

  select jsonb_build_object(
    'status', s.status, 'status_since', s.status_since, 'plan_code', s.plan_code, 'cycle', s.cycle,
    'committed_workers', s.committed_workers, 'chosen_plan_code', s.chosen_plan_code,
    'chosen_cycle', s.chosen_cycle, 'trial_started_on', s.trial_started_on,
    'trial_ends_on', s.trial_ends_on, 'trial_extended', s.trial_extended_at is not null,
    'period_start', s.period_start, 'period_end', s.period_end,
    'annual_start', s.annual_start, 'annual_end', s.annual_end,
    'discount_bps', case when v_billing then s.discount_bps end
  ) into v_sub
  from public.company_subscriptions s where s.organisation_id = p_organisation_id;

  -- The owners' names and emails, for contact (owner decision, 13 Dec 2026).
  select coalesce(jsonb_agg(jsonb_build_object(
      'name', nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
      'email', lower(u.email::text),
      'since', m.created_at
    ) order by m.created_at), '[]'::jsonb)
  into v_owners
  from public.memberships m
  join auth.users u on u.id = m.user_id
  where m.organisation_id = p_organisation_id and 'owner'::public.membership_role = any (m.packs);

  select jsonb_build_object(
    'active_workers', (select count(*) from public.workers w
      where w.organisation_id = p_organisation_id and w.status = 'active'),
    'ended_workers', (select count(*) from public.workers w
      where w.organisation_id = p_organisation_id and w.status = 'ended'),
    'managers', mg.managers,
    'managers_signed_in_7', mg.signed_7,
    'managers_signed_in_30', mg.signed_30,
    'last_sign_in_at', mg.last_sign_in,
    'sites', (select count(*) from public.sites st where st.organisation_id = p_organisation_id),
    'clock_ins_7', (select count(*) from public.punches p
      where p.organisation_id = p_organisation_id and p.kind = 'in'
        and p.recorded_at >= now() - interval '7 days'),
    'last_clock_in_at', (select max(p.recorded_at) from public.punches p
      where p.organisation_id = p_organisation_id and p.kind = 'in'),
    'last_manager_action_at', (select max(a.at) from public.audit_log a
      where a.organisation_id = p_organisation_id and a.actor_id in (
        select m.user_id from public.memberships m
        where m.organisation_id = p_organisation_id and m.role <> 'worker'
          and not (m.packs && array['worker', 'client_approver']::public.membership_role[])))
  ) into v_counts
  from (
    select count(*) as managers,
      count(*) filter (where u.last_sign_in_at >= now() - interval '7 days') as signed_7,
      count(*) filter (where u.last_sign_in_at >= now() - interval '30 days') as signed_30,
      max(u.last_sign_in_at) as last_sign_in
    from public.memberships m
    left join auth.users u on u.id = m.user_id
    where m.organisation_id = p_organisation_id and m.role <> 'worker'
      and not (m.packs && array['worker', 'client_approver']::public.membership_role[])
  ) mg;

  select coalesce(jsonb_object_agg(r.status, r.n), '{}'::jsonb) into v_runs
  from (
    select pr.status, count(*) as n from public.payroll_runs pr
    where pr.organisation_id = p_organisation_id and pr.discarded_at is null
    group by pr.status
  ) r;

  select coalesce(jsonb_object_agg(r.lifecycle, r.n), '{}'::jsonb) into v_invoices
  from (
    select i.lifecycle, count(*) as n from public.invoices i
    where i.organisation_id = p_organisation_id
    group by i.lifecycle
  ) r;

  select coalesce(jsonb_agg(jsonb_build_object(
      'number', i.number, 'kind', i.kind, 'plan_code', i.plan_code, 'cycle', i.cycle,
      'period_start', i.period_start, 'period_end', i.period_end,
      'issue_date', i.issue_date, 'due_date', i.due_date, 'provider_env', i.provider_env,
      'credited', i.credited,
      'paid_on', (select (p.paid_at at time zone 'Africa/Lagos')::date
        from public.subscription_payments p where p.invoice_id = i.id),
      'receipt_number', (select p.receipt_number
        from public.subscription_payments p where p.invoice_id = i.id),
      'net_kobo', case when v_billing then private.platform_admin_kobo(i.net_kobo) end,
      'vat_kobo', case when v_billing then private.platform_admin_kobo(i.vat_kobo) end,
      'total_kobo', case when v_billing then private.platform_admin_kobo(i.total_kobo) end
    ) order by i.issue_date desc, i.number desc), '[]'::jsonb)
  into v_sub_invoices
  from (
    select * from public.subscription_invoices i
    where i.organisation_id = p_organisation_id
    order by i.issue_date desc, i.number desc
    limit 24
  ) i;

  select coalesce(jsonb_agg(jsonb_build_object(
      'number', c.number,
      'invoice_number', (select i.number from public.subscription_invoices i where i.id = c.invoice_id),
      'issue_date', c.issue_date, 'refund_due', c.refund_due,
      'total_kobo', case when v_billing then private.platform_admin_kobo(c.total_kobo) end
    ) order by c.issue_date desc), '[]'::jsonb)
  into v_credit_notes
  from public.subscription_credit_notes c
  where c.organisation_id = p_organisation_id;

  select jsonb_build_object(
    'closed_on', c.closed_on, 'deletion_due_on', c.deletion_due_on, 'reason', c.reason
  ) into v_closure
  from public.company_closures c
  where c.organisation_id = p_organisation_id and c.cancelled_at is null;

  select jsonb_build_object(
    'this_month', count(*) filter (
      where q.created_at >= (date_trunc('month', v_today)::timestamp at time zone 'Africa/Lagos')),
    'last_30_days', count(*) filter (where q.created_at >= now() - interval '30 days')
  ) into v_lira
  from public.lira_usage q
  where q.organisation_id = p_organisation_id and q.created_at >= now() - interval '62 days';

  v_ap3 := private.platform_admin_customer_actions_state(p_organisation_id, v_billing);

  perform private.platform_admin_log(
    'customer.viewed', null, v_org.name, null, null, null, p_organisation_id
  );

  return jsonb_build_object(
    'organisation_id', v_org.id,
    'name', v_org.name,
    'business_type', v_org.business_type,
    'industry', v_org.industry,
    'head_office_state', v_org.head_office_state,
    'created_at', v_org.created_at,
    'setup_completed_at', v_org.setup_completed_at,
    'expected_workers', v_org.expected_workers,
    'modules', jsonb_build_object(
      'shifts', v_org.shifts_enabled, 'people', v_org.people_enabled,
      'payroll', v_org.payroll_enabled, 'lira', v_org.lira_enabled,
      'projects', v_org.projects_enabled, 'revenue', v_org.revenue_enabled,
      'costs', v_org.costs_enabled, 'stores', v_org.stores_enabled
    ),
    'modules_locked', to_jsonb(v_org.modules_locked),
    'subscription', v_sub,
    'owners', v_owners,
    'counts', v_counts,
    'payroll_runs', v_runs,
    'client_invoices', v_invoices,
    'subscription_invoices', v_sub_invoices,
    'subscription_credit_notes', v_credit_notes,
    'closure', v_closure,
    'lira', v_lira,
    'amounts_shown', v_billing,
    'today', v_today
  ) || v_ap3;
end;
$$;


-- ---------------------------------------------------------------------------------------------
-- 17. Review fixes (AP.3): restated functions (each from its latest definition, change marked)
-- ---------------------------------------------------------------------------------------------

-- Lira is on for the company: its switch is on and Metalira support hasn't removed it.
create function private.company_lira_on(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select o.lira_enabled and not ('lira' = any (o.modules_locked))
    from public.organisations o where o.id = p_organisation_id
  ), false)
$$;

revoke all on function private.company_lira_on(uuid) from public, anon, authenticated;

-- Restated from 20261127200000_ageing_reminders.sql; the only change: no reminder while held (AP.3 review H1).
create or replace function private.reminder_candidates(p_organisation_id uuid)
returns table (
  organisation_id uuid,
  timezone text,
  reminders_enabled boolean,
  reminder_days_before_due integer,
  reminder_days_after_due integer[],
  reminder_repeat_days integer,
  reminder_cap integer,
  invoice_id uuid,
  client_id uuid,
  number text,
  number_value bigint,
  issue_date date,
  due_date date,
  terms_days integer,
  total_kobo text,
  outstanding_kobo text,
  currency text,
  client_paused boolean,
  invoice_paused boolean,
  steps_answered date[]
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.invoice_send_server_only();
  return query
  select i.organisation_id,
         o.timezone,
         coalesce(s.reminders_enabled, true),
         coalesce(s.reminder_days_before_due, 3),
         coalesce(s.reminder_days_after_due, '{1,7,14,30}'::integer[]),
         coalesce(s.reminder_repeat_days, 30),
         coalesce(s.reminder_cap, 6),
         i.id,
         i.client_id,
         i.number,
         i.number_value,
         i.issue_date,
         i.due_date,
         i.terms_days,
         i.total_kobo::text,
         b.outstanding::text,
         i.currency,
         private.reminder_target_paused(i.organisation_id, i.client_id, null),
         private.reminder_target_paused(i.organisation_id, i.client_id, i.id),
         private.reminder_steps_answered(i.organisation_id, i.id)
  from public.invoices i
  join public.organisations o on o.id = i.organisation_id
  left join public.billing_settings s on s.organisation_id = i.organisation_id
  cross join lateral (
    select private.invoice_outstanding(i.organisation_id, i.id) as outstanding
  ) b
  where i.lifecycle = 'posted'
    and (p_organisation_id is null or i.organisation_id = p_organisation_id)
    and coalesce(s.reminders_enabled, true)
    -- AP.3 review H1: a suspended or banned company sends its clients nothing.
    and private.company_hold(i.organisation_id) is null
    and b.outstanding > 0
  order by i.organisation_id, i.client_id, i.number_value
  limit 20000;
end;
$$;

-- Restated from 20261211150000_project_milestones.sql; the only change: a banned company's client link can't be used (AP.3 review H1).
create or replace function private.project_review_link_usable(p_link_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.project_review_links l
    join public.project_phase_reviews r on r.organisation_id = l.organisation_id and r.id = l.review_id
    join public.projects p on p.organisation_id = r.organisation_id and p.id = r.project_id
    where l.id = p_link_id
      and p.status <> 'cancelled'
      and not private.company_banned(l.organisation_id) -- AP.3 review H1
      and l.expires_at > now()
      and not exists (select 1 from public.project_phase_review_decisions d where d.review_id = r.id)
      and not exists (
        select 1 from public.project_review_links n
        where n.organisation_id = l.organisation_id and n.review_id = l.review_id
          and n.created_at > l.created_at
      )
      and not private.project_review_contract_changed(l.organisation_id, r.id)
      and private.project_scope_decider(l.organisation_id, r.manager_at_request, l.created_by)
      and r.requested_by <> l.created_by
  )
$$;

-- Restated from 20261122300000_self_onboarding.sql; the only change: a banned company's link is not valid (AP.3 review H1).
create or replace function private.self_onboarding_lookup(p_token text, p_mark_opened boolean)
returns table (
  invite_id uuid,
  organisation_id uuid,
  organisation_name text,
  email text,
  role text,
  on_payroll boolean,
  state text,
  user_id uuid,
  expires_at timestamptz
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  inv public.onboarding_invites%rowtype;
  v_state text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    return;
  end if;
  select * into inv
  from public.onboarding_invites i
  where i.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if not found then
    return;
  end if;
  -- AP.3 review H1: a banned company's link reads as not valid.
  if private.company_banned(inv.organisation_id) then
    return;
  end if;
  v_state := case
    when inv.status in ('sent', 'opened') and inv.expires_at <= now() then 'expired'
    when inv.status in ('sent', 'opened') then 'pending'
    else inv.status
  end;
  if v_state = 'pending' and inv.status = 'sent' and coalesce(p_mark_opened, false) then
    update public.onboarding_invites i
    set status = 'opened', opened_at = now()
    where i.id = inv.id and i.status = 'sent';
  end if;
  return query
  select inv.id, inv.organisation_id, o.name, inv.email, inv.role, inv.on_payroll, v_state,
    inv.user_id, inv.expires_at
  from public.organisations o
  where o.id = inv.organisation_id;
end;
$$;

-- Restated from 20261122300000_self_onboarding.sql; the only change: refused for a banned company (AP.3 review H1).
create or replace function private.submit_self_onboarding(p_token text, p_user_id uuid, p_details jsonb)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  inv public.onboarding_invites%rowtype;
  v_manager boolean;
  v_employee boolean;
  v_email text;
  v_confirmed timestamptz;
  v_login text;
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_rent bigint;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    raise exception 'This invite link is not valid.' using errcode = '22023';
  end if;
  if jsonb_typeof(d) <> 'object' then
    raise exception 'Send the details as an object.' using errcode = '22023';
  end if;
  select * into inv
  from public.onboarding_invites i
  where i.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
  for update;
  if not found or private.company_banned(inv.organisation_id) then -- AP.3 review H1
    raise exception 'This invite link is not valid.' using errcode = '22023';
  end if;
  if inv.status in ('submitted', 'approved') then
    raise exception 'This invite has already been used.' using errcode = 'MLSO3';
  end if;
  if inv.status = 'cancelled' then
    raise exception 'This invite was cancelled.' using errcode = 'MLSO5';
  end if;
  if inv.expires_at <= now() then
    raise exception 'This invite has expired.' using errcode = 'MLSO4';
  end if;

  v_manager := private.onboarding_is_manager_role(inv.role);
  if v_manager then
    if p_user_id is null then
      raise exception 'Create your account first.' using errcode = 'MLSO7';
    end if;
    select lower(u.email), u.email_confirmed_at, u.raw_app_meta_data ->> 'login'
    into v_email, v_confirmed, v_login
    from auth.users u
    where u.id = p_user_id;
    if v_email is distinct from inv.email or v_confirmed is null or v_login = 'worker' then
      raise exception 'This invite is for a different email address.' using errcode = 'MLSO7';
    end if;
    if exists (
      select 1 from public.memberships m
      where m.organisation_id = inv.organisation_id and m.user_id = p_user_id
    ) then
      raise exception 'You are already a member of this company.' using errcode = 'MLSO1';
    end if;
  elsif p_user_id is not null then
    raise exception 'A worker''s details are sent without an account.' using errcode = '22023';
  end if;
  -- Employee details: every worker role, and a manager the company also pays through payroll.
  v_employee := inv.on_payroll;

  if nullif(btrim(d ->> 'first_name'), '') is null or nullif(btrim(d ->> 'last_name'), '') is null
    or nullif(btrim(d ->> 'phone'), '') is null then
    raise exception 'Enter your name and phone number.' using errcode = '22023';
  end if;
  if (d ? 'location_consent_version' and not private.consent_notice_known('location', d ->> 'location_consent_version'))
    or (d ? 'selfie_consent_version' and not private.consent_notice_known('selfie', d ->> 'selfie_consent_version')) then
    raise exception 'That consent notice isn''t one we know.' using errcode = '22023';
  end if;
  begin
    v_rent := nullif(d ->> 'annual_rent_declared_kobo', '')::bigint;
  exception when others then
    raise exception 'Enter the rent in whole kobo.' using errcode = '22023';
  end;

  update public.onboarding_invites i
  set status = 'submitted',
      submitted_at = now(),
      user_id = case when v_manager then p_user_id end,
      first_name = btrim(d ->> 'first_name'),
      last_name = btrim(d ->> 'last_name'),
      phone = btrim(d ->> 'phone'),
      date_of_birth = case when v_employee then nullif(d ->> 'date_of_birth', '')::date end,
      home_address = case when v_employee then nullif(btrim(d ->> 'home_address'), '') end,
      next_of_kin_name = case when v_employee then nullif(btrim(d ->> 'next_of_kin_name'), '') end,
      next_of_kin_phone = case when v_employee then nullif(btrim(d ->> 'next_of_kin_phone'), '') end,
      nin_enc = case when v_employee then nullif(d ->> 'nin_enc', '')::bytea end,
      nin_last4 = case when v_employee then nullif(d ->> 'nin_last4', '') end,
      pfa_name = case when v_employee then nullif(btrim(d ->> 'pfa_name'), '') end,
      rsa_pin_enc = case when v_employee then nullif(d ->> 'rsa_pin_enc', '')::bytea end,
      rsa_pin_last4 = case when v_employee then nullif(d ->> 'rsa_pin_last4', '') end,
      tax_state = case when v_employee then nullif(btrim(d ->> 'tax_state'), '') end,
      nhf_opt_in = v_employee and coalesce((d ->> 'nhf_opt_in')::boolean, false),
      nhf_number_enc = case when v_employee then nullif(d ->> 'nhf_number_enc', '')::bytea end,
      nhf_number_last4 = case when v_employee then nullif(d ->> 'nhf_number_last4', '') end,
      annual_rent_declared_kobo = case when v_employee then v_rent end,
      bank_code = case when v_employee then nullif(d ->> 'bank_code', '') end,
      bank_name = case when v_employee then nullif(btrim(d ->> 'bank_name'), '') end,
      account_name = case when v_employee then nullif(btrim(d ->> 'account_name'), '') end,
      bank_account_enc = case when v_employee then nullif(d ->> 'bank_account_enc', '')::bytea end,
      bank_account_last4 = case when v_employee then nullif(d ->> 'bank_account_last4', '') end,
      bank_account_digest = case when v_employee then nullif(d ->> 'bank_account_digest', '') end,
      location_consent_version = case when v_employee then nullif(d ->> 'location_consent_version', '') end,
      location_consent_at = case when v_employee and nullif(d ->> 'location_consent_version', '') is not null then now() end,
      selfie_consent_version = case when v_employee then nullif(d ->> 'selfie_consent_version', '') end,
      selfie_consent_at = case when v_employee and nullif(d ->> 'selfie_consent_version', '') is not null then now() end
  where i.id = inv.id;

  perform private.onboarding_audit(
    inv.organisation_id, case when v_manager then p_user_id end, 'onboarding.submitted', inv.id,
    jsonb_build_object('role', inv.role)
  );
  return inv.id;
end;
$$;

-- Restated from 20261211110000_project_tasks.sql; the only change: switched-off and held companies are skipped (AP.3 review L4).
create or replace function private.claim_project_task_reminders(p_assignees integer)
returns table (
  reminder_id uuid,
  organisation_id uuid,
  task_id uuid,
  title text,
  project_name text,
  due_date date,
  assignee_membership_id uuid,
  assignee_user_id uuid,
  assignee_worker_id uuid
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if p_assignees is null or p_assignees not between 1 and 100 then
    raise exception 'Claim reminders for 1 to 100 people.' using errcode = '22023';
  end if;
  return query
    with due as (
      select t.id, t.organisation_id, t.title, p.name as project_name, t.due_date,
        t.assignee_membership_id, m.user_id, t.assignee_worker_id,
        coalesce('m:' || t.assignee_membership_id::text, 'w:' || t.assignee_worker_id::text) as who,
        private.org_today(t.organisation_id) as today
      from public.project_tasks t
      join public.projects p on p.id = t.project_id
      left join public.memberships m
        on m.id = t.assignee_membership_id and m.organisation_id = t.organisation_id
      left join public.workers w
        on w.id = t.assignee_worker_id and w.organisation_id = t.organisation_id
      where t.status in ('todo', 'in_progress', 'blocked')
        and t.due_date is not null
        and p.status in ('planning', 'active')
        -- AP.3 review L4: nothing while Projects is switched off or the company is held.
        and private.company_hold(t.organisation_id) is null
        and not ('projects' = any (private.company_areas_off(t.organisation_id)))
        and (
          (t.assignee_membership_id is not null and m.id is not null
            and private.project_task_manager_ok(t.project_id, t.assignee_membership_id))
          or (t.assignee_worker_id is not null and w.status <> 'ended')
        )
    ),
    eligible as (
      select d.*
      from due d
      where d.due_date < d.today
        and not exists (
          select 1 from public.project_task_reminders r
          where r.task_id = d.id and r.reminded_on > d.today - 7
        )
        and not exists (
          select 1 from public.project_task_reminders r
          where r.organisation_id = d.organisation_id and r.reminded_on = d.today
            and (r.assignee_membership_id = d.assignee_membership_id
              or r.assignee_worker_id = d.assignee_worker_id)
        )
    ),
    ranked as (
      select e.*,
        row_number() over (partition by e.organisation_id, e.who order by e.due_date, e.id) as task_turn,
        min(e.due_date) over (partition by e.organisation_id, e.who) as first_due
      from eligible e
    ),
    people as (
      select x.organisation_id, x.who, x.first_due,
        row_number() over (partition by x.organisation_id order by x.first_due, x.who) as turn
      from (select distinct r.organisation_id, r.who, r.first_due from ranked r) x
    ),
    chosen as (
      select pe.organisation_id, pe.who
      from people pe
      order by pe.turn, pe.first_due, pe.organisation_id, pe.who
      limit p_assignees
    ),
    picked as (
      select r.*
      from ranked r
      join chosen c on c.organisation_id = r.organisation_id and c.who = r.who
      where r.task_turn <= 20
    ),
    inserted as (
      insert into public.project_task_reminders (
        organisation_id, task_id, reminded_on, assignee_membership_id, assignee_worker_id
      )
      select pk.organisation_id, pk.id, pk.today, pk.assignee_membership_id, pk.assignee_worker_id
      from picked pk
      on conflict on constraint project_task_reminders_once_a_day do nothing
      returning project_task_reminders.id, project_task_reminders.task_id
    )
    select i.id, pk.organisation_id, pk.id, pk.title, pk.project_name, pk.due_date,
      pk.assignee_membership_id, pk.user_id, pk.assignee_worker_id
    from inserted i
    join picked pk on pk.id = i.task_id
    order by pk.organisation_id, pk.who, pk.due_date, pk.id;
end;
$$;

-- Restated from 20261210120000_materials_store.sql; the only change: switched-off and held companies are skipped (AP.3 review L4).
create or replace function private.low_stock_digest_rows()
returns table (
  organisation_id uuid,
  today date,
  store_id uuid,
  store_name text,
  keeper_user_id uuid,
  item_name text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server sends the low-stock email.' using errcode = '42501';
  end if;
  return query
    select s.organisation_id, private.org_today(s.organisation_id), s.id, s.name, m.user_id,
      i.name
    from public.stores s
    join (
      select mv.store_id, mv.item_id, sum(mv.qty_milli) as qty
      from public.stock_movements mv
      group by mv.store_id, mv.item_id
    ) h on h.store_id = s.id
    join public.items i on i.organisation_id = s.organisation_id and i.id = h.item_id
    left join public.memberships m
      on m.organisation_id = s.organisation_id and m.id = s.keeper_membership_id
      and m.packs::text[] && private.stock_keeper_packs()
    where s.status = 'active'
      -- AP.3 review L4: nothing while Stores is switched off or the company is held.
      and private.company_hold(s.organisation_id) is null
      and not ('stores' = any (private.company_areas_off(s.organisation_id)))
      and i.status = 'active'
      and i.reorder_level_milli > 0
      and h.qty <= i.reorder_level_milli
    order by s.organisation_id, s.name, i.name;
end;
$$;

-- Restated from 20261205100000_custom_role_areas.sql; added: the company switches (AP.3 review L4).
create or replace function private.hidden_all_area_org_ids(p_areas text[])
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  -- AP.3 re-review L-b: one check a membership. Hidden when the areas the member sees (their
  -- custom role's, or every area for a built-in role) less the company's switched-off areas share
  -- nothing with p_areas.
  select m.organisation_id
  from public.memberships m
  left join public.custom_roles r
    on r.organisation_id = m.organisation_id and r.id = m.custom_role_id
  where m.user_id = (select private.session_uid())
    and (m.custom_role_id is null or r.id is not null)
    and not (
      array(
        select a.area
        from unnest(coalesce(r.areas, private.app_areas())) as a(area)
        where not (a.area = any (private.company_areas_off(m.organisation_id)))
      ) && p_areas
    )
$$;

-- Restated from 20261212180000_worker_lira_tools.sql; the only change: the company's Lira (AP.3 review M1).
create or replace function private.worker_lira_allowed_for(p_organisation_id uuid, p_user_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_setting record;
  v_choice record;
begin
  if p_organisation_id is null or p_user_id is null then
    return false;
  end if;
  select w.id into v_worker
  from public.memberships m
  join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  where m.organisation_id = p_organisation_id
    and m.user_id = p_user_id
    and m.role = 'worker'
    and w.status = 'active'
    and (w.end_date is null or w.end_date >= private.org_today(m.organisation_id))
  limit 1;
  if v_worker is null then
    return false;
  end if;
  -- AP.3 review M1: Lira on for the company (its switch, and not removed by Metalira support).
  if not private.company_lira_on(p_organisation_id) then
    return false;
  end if;
  select * into v_setting from private.worker_lira_setting(p_organisation_id);
  if not v_setting.enabled
    or not private.worker_lira_gate_open(v_setting.privacy_version)
    or not private.worker_lira_on_plan(p_organisation_id) then
    return false;
  end if;
  select * into v_choice from private.worker_lira_choice_state(p_organisation_id, v_worker);
  return not v_choice.switched_off and v_choice.notice_version is not null;
end;
$$;

-- Restated from 20261212170000_worker_lira_settings.sql; the only change: the company's Lira (AP.3 review M1).
create or replace function private.lira_begin_worker_question(
  p_organisation_id uuid,
  p_model text,
  p_finish_hash text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_worker uuid;
  v_setting record;
  v_choice record;
  v_bounds record;
  v_id uuid;
begin
  v_worker := private.worker_lira_self(p_organisation_id);
  if v_uid is null or p_organisation_id is null or v_worker is null then
    raise exception 'Only a worker of this company can ask Lira about their own record.' using errcode = '42501';
  end if;
  if p_model is null or p_model !~ '^[A-Za-z0-9._:/@+-]{1,120}$' then
    raise exception 'Check the model name.' using errcode = '22023';
  end if;
  if p_finish_hash is null or p_finish_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the finish token.' using errcode = '22023';
  end if;

  -- The same locks as every other question, user first, then company.
  perform pg_advisory_xact_lock(hashtextextended('lira_user:' || v_uid::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('lira_usage:' || p_organisation_id::text, 0));

  -- AP.3 review M1: Lira on for the company (its switch, and not removed by Metalira support).
  if not private.company_lira_on(p_organisation_id) then
    raise exception 'Lira is off for your company.' using errcode = 'MLWL1';
  end if;
  select * into v_setting from private.worker_lira_setting(p_organisation_id);
  if not v_setting.enabled then
    raise exception 'Lira for workers is off for your company.' using errcode = 'MLWL1';
  end if;
  if not private.worker_lira_gate_open(v_setting.privacy_version) then
    raise exception 'Lira for workers isn''t available yet.' using errcode = 'MLWL8';
  end if;
  if not private.worker_lira_on_plan(p_organisation_id) then
    raise exception 'Lira for workers isn''t on your company''s plan.' using errcode = 'MLWL5';
  end if;
  select * into v_choice from private.worker_lira_choice_state(p_organisation_id, v_worker);
  if v_choice.switched_off then
    raise exception 'You switched Lira off. Turn it on in Me, then Lira.' using errcode = 'MLWL6';
  end if;
  if v_choice.notice_version is null then
    raise exception 'Read the Lira notice first, in Me, then Lira.' using errcode = 'MLWL7';
  end if;

  select * into v_bounds from private.worker_lira_day_month(p_organisation_id);
  if (
    select count(*) from public.lira_usage u
    where u.organisation_id = p_organisation_id and u.user_id = v_uid and u.audience = 'worker'
      and u.created_at >= v_bounds.day_start
  ) >= 5 then
    raise exception 'You''ve asked 5 questions today.' using errcode = 'MLWL2';
  end if;
  if (
    select count(*) from public.lira_usage u
    where u.organisation_id = p_organisation_id and u.user_id = v_uid and u.audience = 'worker'
      and u.created_at >= v_bounds.month_start
  ) >= 30 then
    raise exception 'You''ve asked 30 questions this month.' using errcode = 'MLWL3';
  end if;
  if (
    select count(*) from public.lira_usage u
    where u.organisation_id = p_organisation_id and u.audience = 'worker'
      and u.created_at >= v_bounds.day_start
  ) >= private.worker_lira_pool(p_organisation_id) then
    raise exception 'Your company''s workers have used today''s Lira questions.' using errcode = 'MLWL4';
  end if;

  insert into public.lira_usage (organisation_id, user_id, model, finish_hash, audience)
  values (p_organisation_id, v_uid, p_model, p_finish_hash, 'worker')
  returning id into v_id;
  return v_id;
end;
$$;

-- Restated from 20261212170000_worker_lira_settings.sql; the only change: a locked Lira (AP.3 review M1).
create or replace function private.set_worker_lira(
  p_organisation_id uuid,
  p_enabled boolean,
  p_daily_cap integer,
  p_privacy_version text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_now record;
  v_cap integer;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Lira for workers is switched on screen, not through Lira.' using errcode = 'MLWL0';
  end if;
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner can switch Lira for workers.' using errcode = 'MLWLA';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_enabled is null then
    raise exception 'Say on or off.' using errcode = '22023';
  end if;
  if p_daily_cap is not null and (p_daily_cap < 1 or p_daily_cap > 5000) then
    raise exception 'The daily limit is between 1 and 5,000 questions.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('worker_lira_settings:' || p_organisation_id::text, 0));

  select * into v_now from private.worker_lira_setting(p_organisation_id);
  v_cap := coalesce(p_daily_cap, v_now.daily_cap);

  if p_enabled then
    -- AP.3 review M1: Lira removed by Metalira support stays off for workers too.
    if exists (
      select 1 from public.organisations o
      where o.id = p_organisation_id and 'lira' = any (o.modules_locked)
    ) then
      raise exception 'Metalira support turned Lira off for your company. Contact Metalira support to turn it back on.'
        using errcode = 'MLMO5';
    end if;
    -- AP.3 re-review L-a: worker Lira needs Lira on for the company.
    if not private.company_lira_on(p_organisation_id) then
      raise exception 'Turn Lira on for the company first.' using errcode = 'MLWL1';
    end if;
    if not private.worker_lira_gate_open(p_privacy_version) then
      raise exception 'Lira for workers waits for the lawyer''s approval of the Worker Privacy Notice and the AI service''s data agreement.'
        using errcode = 'MLWL8';
    end if;
    if not private.worker_lira_on_plan(p_organisation_id) then
      raise exception 'Lira for workers is on the Operations and Complete plans.' using errcode = 'MLWL5';
    end if;
  end if;

  if v_now.enabled = p_enabled and v_now.daily_cap = v_cap
    and (not p_enabled or v_now.privacy_version is not distinct from p_privacy_version) then
    return jsonb_build_object('enabled', p_enabled, 'daily_cap', v_cap, 'changed', false);
  end if;

  insert into public.worker_lira_settings (organisation_id, enabled, daily_cap, privacy_version, set_by)
  values (
    p_organisation_id, p_enabled, v_cap,
    case when p_enabled then p_privacy_version else v_now.privacy_version end,
    v_uid
  );
  return jsonb_build_object('enabled', p_enabled, 'daily_cap', v_cap, 'changed', true);
end;
$$;

-- Restated from 20261212150000_subscriptions.sql; the only change: the 365-day bound (AP.3 review L1).
create or replace function private.extend_subscription_trial(p_organisation_id uuid)
returns date
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_sub public.company_subscriptions;
begin
  perform private.subscription_assert_owner(p_organisation_id);
  select * into v_sub from public.company_subscriptions s
  where s.organisation_id = p_organisation_id
  for update;
  if not found or v_sub.status <> 'trialing' or v_sub.period_start is not null
    or private.subscription_today() >= v_sub.trial_ends_on
  then
    raise exception 'Only a trial that is still running can be extended.' using errcode = 'MLSU6';
  end if;
  if v_sub.trial_extended_at is not null then
    raise exception 'The trial was already extended once.' using errcode = 'MLSU6';
  end if;
  -- AP.3 review L1: never past 365 days from the trial's start (as Metalira support's extension).
  if v_sub.trial_ends_on >= v_sub.trial_started_on + 365 then
    raise exception 'The trial already runs 365 days from its start.' using errcode = 'MLSU6';
  end if;
  update public.company_subscriptions s
  set trial_ends_on = least(s.trial_ends_on + 15, s.trial_started_on + 365),
      trial_extended_at = now(),
      trial_extended_by = private.session_uid(),
      updated_at = now()
  where s.organisation_id = p_organisation_id;
  return least(v_sub.trial_ends_on + 15, v_sub.trial_started_on + 365);
end;
$$;

-- Restated from 20261213110000_admin_overview.sql; the only change: test accounts out of the review count (AP.3 review L6).
create or replace function private.platform_admin_revenue(p_today date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_first date := (date_trunc('month', p_today) - interval '11 months')::date;
  v_to_date jsonb;
  v_months jsonb;
  v_mrr jsonb;
  v_mrr_months jsonb;
  v_sandbox jsonb;
  v_review jsonb;
begin
  perform private.platform_admin_assert('billing');

  select jsonb_build_object(
    'net', private.platform_admin_kobo(sum(net)),
    'vat', private.platform_admin_kobo(sum(vat)),
    'total', private.platform_admin_kobo(sum(net + vat)),
    'subscriptions_net', private.platform_admin_kobo(sum(net) filter (where kind = 'subscriptions')),
    'packs_net', private.platform_admin_kobo(sum(net) filter (where kind = 'packs'))
  ) into v_to_date
  from private.platform_admin_money() where env = 'live';

  select coalesce(jsonb_agg(jsonb_build_object(
      'month', m.month,
      'net', private.platform_admin_kobo(x.net),
      'vat', private.platform_admin_kobo(x.vat),
      'total', private.platform_admin_kobo(x.net + x.vat),
      'subscriptions_net', private.platform_admin_kobo(x.subs),
      'packs_net', private.platform_admin_kobo(x.packs)
    ) order by m.month), '[]'::jsonb)
  into v_months
  from (
    select generate_series(v_first, date_trunc('month', p_today)::date, interval '1 month')::date as month
  ) m
  left join (
    select month, sum(net) as net, sum(vat) as vat,
      sum(net) filter (where kind = 'subscriptions') as subs,
      sum(net) filter (where kind = 'packs') as packs
    from private.platform_admin_money() where env = 'live'
    group by month
  ) x on x.month = m.month;

  select jsonb_build_object(
    'payments', count(*) filter (where net > 0),
    'total', private.platform_admin_kobo(sum(net + vat))
  ) into v_sandbox
  from private.platform_admin_money() where env = 'sandbox';

  with running as (
    select r.organisation_id, r.plan_code, r.mrr
    from private.platform_admin_mrr_rows(p_today, true) r
  )
  select jsonb_build_object(
    'total', private.platform_admin_kobo(sum(mrr)),
    'companies', count(distinct organisation_id),
    'by_plan', jsonb_build_object(
      'services', private.platform_admin_kobo(sum(mrr) filter (where plan_code = 'services')),
      'workforce', private.platform_admin_kobo(sum(mrr) filter (where plan_code = 'workforce')),
      'operations', private.platform_admin_kobo(sum(mrr) filter (where plan_code = 'operations')),
      'complete', private.platform_admin_kobo(sum(mrr) filter (where plan_code = 'complete'))
    )
  ) into v_mrr
  from running;

  -- Each earlier month on its last day, from the paid invoices (review M1); this month is today's.
  select coalesce(jsonb_agg(jsonb_build_object(
      'month', m.month,
      'mrr', private.platform_admin_kobo(case when m.month = date_trunc('month', p_today)::date
        then (v_mrr ->> 'total')::bigint else r.mrr end)
    ) order by m.month), '[]'::jsonb)
  into v_mrr_months
  from (
    select generate_series(v_first, date_trunc('month', p_today)::date, interval '1 month')::date as month
  ) m
  left join lateral (
    select sum(x.mrr) as mrr
    from private.platform_admin_mrr_rows((m.month + interval '1 month' - interval '1 day')::date, false) x
    where m.month < date_trunc('month', p_today)::date
  ) r on true;

  -- Review L3: money that reached Metalira but gave no value and still needs a look (9.4 M1, M-B),
  -- live only, next to Collected.
  select jsonb_build_object(
    'count', count(*),
    'amount', private.platform_admin_kobo(sum(u.amount_kobo))
  ) into v_review
  from private.subscription_payments_to_review u
  where u.provider_env = 'live'
    and not private.company_is_test(u.buyer_organisation_id); -- AP.3 review L6

  return jsonb_build_object(
    'to_date', v_to_date,
    'months', v_months,
    'mrr', v_mrr,
    'mrr_by_month', v_mrr_months,
    'sandbox', v_sandbox,
    'to_review', v_review
  );
end;
$$;

-- Restated from 20261212170000_worker_lira_settings.sql; the only change: available needs the
-- company's Lira (AP.3 re-review L-a).
create or replace function private.worker_lira_state(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_worker uuid;
  v_setting record;
  v_choice record;
  v_bounds record;
  v_today integer;
  v_month integer;
begin
  v_worker := private.worker_lira_self(p_organisation_id);
  if v_uid is null or v_worker is null then
    raise exception 'Only a worker of this company can see this.' using errcode = '42501';
  end if;
  select * into v_setting from private.worker_lira_setting(p_organisation_id);
  select * into v_choice from private.worker_lira_choice_state(p_organisation_id, v_worker);
  select * into v_bounds from private.worker_lira_day_month(p_organisation_id);
  select count(*) filter (where u.created_at >= v_bounds.day_start)::integer,
         count(*)::integer
    into v_today, v_month
  from public.lira_usage u
  where u.organisation_id = p_organisation_id and u.user_id = v_uid and u.audience = 'worker'
    and u.created_at >= v_bounds.month_start;
  return jsonb_build_object(
    'available', v_setting.enabled
      and private.worker_lira_gate_open(v_setting.privacy_version)
      and private.worker_lira_on_plan(p_organisation_id)
      and private.company_lira_on(p_organisation_id), -- AP.3 re-review L-a
    'notice_version', v_choice.notice_version,
    'notice_read_at', v_choice.notice_read_at,
    'switched_off', v_choice.switched_off,
    'used_today', v_today,
    'used_month', v_month,
    'day_cap', 5,
    'month_cap', 30
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 15. The customer page's action state (read by platform_admin_customer)
-- ---------------------------------------------------------------------------------------------

create function private.platform_admin_customer_actions_state(p_organisation_id uuid, p_billing boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'is_test', private.company_is_test(p_organisation_id),
    'hold', (
      select jsonb_build_object('kind', h.kind, 'reason', h.reason, 'placed_at', h.placed_at,
        'placed_by_email', private.platform_admin_email(h.placed_by))
      from private.platform_company_holds h
      where h.subject_organisation_id = p_organisation_id and h.lifted_at is null
    ),
    'labels', coalesce((
      select jsonb_agg(jsonb_build_object('id', l.id, 'kind', l.kind, 'text', l.custom_text,
        'added_at', l.added_at) order by l.added_at)
      from private.platform_company_labels l
      where l.subject_organisation_id = p_organisation_id and l.removed_at is null
    ), '[]'::jsonb),
    'notes', coalesce((
      select jsonb_agg(jsonb_build_object('id', n.id, 'body', n.body,
        'author_email', private.platform_admin_email(n.author_user_id), 'at', n.created_at)
        order by n.id desc)
      from (
        select * from private.platform_company_notes x
        where x.subject_organisation_id = p_organisation_id
        order by x.id desc limit 50
      ) n
    ), '[]'::jsonb),
    'ban_request', (
      select jsonb_build_object('id', r.id, 'reason', r.reason,
        'requested_by_email', private.platform_admin_email(r.requested_by),
        'requested_at', r.requested_at, 'expires_at', r.requested_at + interval '7 days',
        'mine', r.requested_by = auth.uid(),
        'can_confirm', private.platform_admin_may_confirm(r.id) and not exists (
          select 1 from public.memberships m
          where m.organisation_id = r.subject_organisation_id and m.user_id = auth.uid()
        ))
      from private.platform_admin_requests r
      where r.kind = 'ban' and r.subject_organisation_id = p_organisation_id and r.outcome is null
        and r.requested_at > now() - interval '7 days'
      order by r.requested_at desc limit 1
    ),
    'provisioned', exists (
      select 1 from private.platform_company_provisions p where p.subject_organisation_id = p_organisation_id
    ),
    'owner_invite', (
      select jsonb_build_object('email', i.email, 'sent_at', i.sent_at, 'expires_at', i.expires_at,
        'issued', exists (select 1 from private.platform_owner_invite_issues x where x.invite_id = i.id),
        'live', i.expires_at > now())
      from public.membership_invites i
      where i.organisation_id = p_organisation_id and i.provisioned and i.accepted_at is null
        and i.revoked_at is null
      order by i.created_at desc limit 1
    ),
    'payments_to_review', case when p_billing then coalesce((
      select jsonb_agg(jsonb_build_object('id', u.id, 'transaction_reference', u.transaction_reference,
        'outcome', u.outcome, 'invoice_number', u.invoice_number,
        'amount_kobo', private.platform_admin_kobo(u.amount_kobo), 'currency', u.currency,
        'provider_env', u.provider_env, 'recorded_at', u.recorded_at) order by u.recorded_at)
      from private.subscription_payments_to_review u
      where u.buyer_organisation_id = p_organisation_id
    ), '[]'::jsonb) end
  )
$$;

revoke all on function private.platform_admin_customer_actions_state(uuid, boolean) from public, anon, authenticated;

-- 9.4's view of payments still needing a look, restated: one marked as reviewed (AP.3) leaves it.
create or replace view private.subscription_payments_to_review
with (security_invoker = true)
as
  select u.*
  from private.subscription_unapplied_payments u
  where not exists (
    select 1 from public.subscription_payments p where p.transaction_reference = u.transaction_reference
  )
    and not exists (
      select 1 from private.platform_payment_reviews r where r.unapplied_payment_id = u.id
    );

revoke all on private.subscription_payments_to_review from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 16. Grants and invoker wrappers (the app calls these as the signed-in admin; the invite issue
--     with the secret key)
-- ---------------------------------------------------------------------------------------------

revoke all on function private.platform_admin_provision_company(text, text, text, text, integer, text, text, integer, text[], boolean) from public, anon;
revoke all on function private.platform_admin_owner_invite_resend(uuid) from public, anon;
revoke all on function private.platform_owner_invite_issue(uuid, text) from public, anon, authenticated;
revoke all on function private.platform_admin_extend_trial(uuid, integer, text) from public, anon;
revoke all on function private.platform_admin_set_plan(uuid, text, text, integer, text) from public, anon;
revoke all on function private.platform_admin_set_discount(uuid, integer, text) from public, anon;
revoke all on function private.platform_admin_credit_invoice(uuid, text, text) from public, anon;
revoke all on function private.platform_admin_payments_to_review() from public, anon;
revoke all on function private.platform_admin_review_payment(uuid, text) from public, anon;
revoke all on function private.platform_admin_set_module(uuid, text, boolean, text) from public, anon;
revoke all on function private.platform_admin_suspend(uuid, text) from public, anon;
revoke all on function private.platform_admin_ban(uuid, text) from public, anon;
revoke all on function private.platform_admin_lift_hold(uuid, text) from public, anon;
revoke all on function private.platform_admin_ban_requests_list(uuid) from public, anon;
revoke all on function private.platform_admin_add_label(uuid, text, text) from public, anon;
revoke all on function private.platform_admin_remove_label(uuid, uuid) from public, anon;
revoke all on function private.platform_admin_add_note(uuid, text) from public, anon;
revoke all on function private.platform_admin_company_flags(uuid[]) from public, anon;

grant execute on function private.platform_admin_provision_company(text, text, text, text, integer, text, text, integer, text[], boolean) to authenticated;
grant execute on function private.platform_admin_owner_invite_resend(uuid) to authenticated;
grant execute on function private.platform_owner_invite_issue(uuid, text) to service_role;
grant execute on function private.platform_admin_extend_trial(uuid, integer, text) to authenticated;
grant execute on function private.platform_admin_set_plan(uuid, text, text, integer, text) to authenticated;
grant execute on function private.platform_admin_set_discount(uuid, integer, text) to authenticated;
grant execute on function private.platform_admin_credit_invoice(uuid, text, text) to authenticated;
grant execute on function private.platform_admin_payments_to_review() to authenticated;
grant execute on function private.platform_admin_review_payment(uuid, text) to authenticated;
grant execute on function private.platform_admin_set_module(uuid, text, boolean, text) to authenticated;
grant execute on function private.platform_admin_suspend(uuid, text) to authenticated;
grant execute on function private.platform_admin_ban(uuid, text) to authenticated;
grant execute on function private.platform_admin_lift_hold(uuid, text) to authenticated;
grant execute on function private.platform_admin_ban_requests_list(uuid) to authenticated;
grant execute on function private.platform_admin_add_label(uuid, text, text) to authenticated;
grant execute on function private.platform_admin_remove_label(uuid, uuid) to authenticated;
grant execute on function private.platform_admin_add_note(uuid, text) to authenticated;
grant execute on function private.platform_admin_company_flags(uuid[]) to authenticated;

create function public.platform_admin_provision_company(
  p_name text,
  p_business_type text,
  p_owner_name text,
  p_owner_email text,
  p_trial_days integer default null,
  p_plan_code text default null,
  p_cycle text default null,
  p_committed_workers integer default null,
  p_modules text[] default null,
  p_test boolean default false
)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$
  select private.platform_admin_provision_company(p_name, p_business_type, p_owner_name, p_owner_email,
    p_trial_days, p_plan_code, p_cycle, p_committed_workers, p_modules, p_test)
$$;

create function public.platform_admin_owner_invite_resend(p_organisation_id uuid)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_owner_invite_resend(p_organisation_id) $$;

create function public.platform_owner_invite_issue(p_invite_id uuid, p_token_hash text)
returns table (email text, organisation_name text, expires_at timestamptz)
language sql volatile security invoker set search_path = ''
as $$ select * from private.platform_owner_invite_issue(p_invite_id, p_token_hash) $$;

create function public.platform_admin_extend_trial(p_organisation_id uuid, p_days integer, p_reason text)
returns date
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_extend_trial(p_organisation_id, p_days, p_reason) $$;

create function public.platform_admin_set_plan(
  p_organisation_id uuid,
  p_plan_code text,
  p_cycle text,
  p_committed_workers integer,
  p_reason text
)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$
  select private.platform_admin_set_plan(p_organisation_id, p_plan_code, p_cycle, p_committed_workers, p_reason)
$$;

create function public.platform_admin_set_discount(p_organisation_id uuid, p_bps integer, p_reason text)
returns integer
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_set_discount(p_organisation_id, p_bps, p_reason) $$;

create function public.platform_admin_credit_invoice(p_organisation_id uuid, p_invoice_number text, p_reason text)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_credit_invoice(p_organisation_id, p_invoice_number, p_reason) $$;

create function public.platform_admin_payments_to_review()
returns table (
  id uuid, transaction_reference text, outcome text, organisation_id uuid, organisation_name text,
  invoice_number text, amount_kobo text, currency text, provider_env text, recorded_at timestamptz
)
language sql stable security invoker set search_path = ''
as $$ select * from private.platform_admin_payments_to_review() $$;

create function public.platform_admin_review_payment(p_unapplied_payment_id uuid, p_note text)
returns void
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_review_payment(p_unapplied_payment_id, p_note) $$;

create function public.platform_admin_set_module(
  p_organisation_id uuid,
  p_module text,
  p_enabled boolean,
  p_reason text
)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_set_module(p_organisation_id, p_module, p_enabled, p_reason) $$;

create function public.platform_admin_suspend(p_organisation_id uuid, p_reason text)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_suspend(p_organisation_id, p_reason) $$;

create function public.platform_admin_ban(p_organisation_id uuid, p_reason text)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_ban(p_organisation_id, p_reason) $$;

create function public.platform_admin_lift_hold(p_organisation_id uuid, p_reason text)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_lift_hold(p_organisation_id, p_reason) $$;

create function public.platform_admin_ban_requests_list(p_organisation_id uuid default null)
returns table (
  id uuid, organisation_id uuid, organisation_name text, reason text, requested_by_email text,
  requested_at timestamptz, expires_at timestamptz, mine boolean, can_confirm boolean
)
language sql stable security invoker set search_path = ''
as $$ select * from private.platform_admin_ban_requests_list(p_organisation_id) $$;

create function public.platform_admin_add_label(p_organisation_id uuid, p_kind text, p_text text default null)
returns uuid
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_add_label(p_organisation_id, p_kind, p_text) $$;

create function public.platform_admin_remove_label(p_organisation_id uuid, p_label_id uuid)
returns void
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_remove_label(p_organisation_id, p_label_id) $$;

create function public.platform_admin_add_note(p_organisation_id uuid, p_body text)
returns bigint
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_add_note(p_organisation_id, p_body) $$;

create function public.platform_admin_company_flags(p_ids uuid[])
returns table (organisation_id uuid, labels text[], hold text)
language sql stable security invoker set search_path = ''
as $$ select * from private.platform_admin_company_flags(p_ids) $$;

revoke all on function public.platform_admin_provision_company(text, text, text, text, integer, text, text, integer, text[], boolean) from public, anon;
revoke all on function public.platform_admin_owner_invite_resend(uuid) from public, anon;
revoke all on function public.platform_owner_invite_issue(uuid, text) from public, anon, authenticated;
revoke all on function public.platform_admin_extend_trial(uuid, integer, text) from public, anon;
revoke all on function public.platform_admin_set_plan(uuid, text, text, integer, text) from public, anon;
revoke all on function public.platform_admin_set_discount(uuid, integer, text) from public, anon;
revoke all on function public.platform_admin_credit_invoice(uuid, text, text) from public, anon;
revoke all on function public.platform_admin_payments_to_review() from public, anon;
revoke all on function public.platform_admin_review_payment(uuid, text) from public, anon;
revoke all on function public.platform_admin_set_module(uuid, text, boolean, text) from public, anon;
revoke all on function public.platform_admin_suspend(uuid, text) from public, anon;
revoke all on function public.platform_admin_ban(uuid, text) from public, anon;
revoke all on function public.platform_admin_lift_hold(uuid, text) from public, anon;
revoke all on function public.platform_admin_ban_requests_list(uuid) from public, anon;
revoke all on function public.platform_admin_add_label(uuid, text, text) from public, anon;
revoke all on function public.platform_admin_remove_label(uuid, uuid) from public, anon;
revoke all on function public.platform_admin_add_note(uuid, text) from public, anon;
revoke all on function public.platform_admin_company_flags(uuid[]) from public, anon;

grant execute on function public.platform_admin_provision_company(text, text, text, text, integer, text, text, integer, text[], boolean) to authenticated;
grant execute on function public.platform_admin_owner_invite_resend(uuid) to authenticated;
grant execute on function public.platform_owner_invite_issue(uuid, text) to service_role;
grant execute on function public.platform_admin_extend_trial(uuid, integer, text) to authenticated;
grant execute on function public.platform_admin_set_plan(uuid, text, text, integer, text) to authenticated;
grant execute on function public.platform_admin_set_discount(uuid, integer, text) to authenticated;
grant execute on function public.platform_admin_credit_invoice(uuid, text, text) to authenticated;
grant execute on function public.platform_admin_payments_to_review() to authenticated;
grant execute on function public.platform_admin_review_payment(uuid, text) to authenticated;
grant execute on function public.platform_admin_set_module(uuid, text, boolean, text) to authenticated;
grant execute on function public.platform_admin_suspend(uuid, text) to authenticated;
grant execute on function public.platform_admin_ban(uuid, text) to authenticated;
grant execute on function public.platform_admin_lift_hold(uuid, text) to authenticated;
grant execute on function public.platform_admin_ban_requests_list(uuid) to authenticated;
grant execute on function public.platform_admin_add_label(uuid, text, text) to authenticated;
grant execute on function public.platform_admin_remove_label(uuid, uuid) to authenticated;
grant execute on function public.platform_admin_add_note(uuid, text) to authenticated;
grant execute on function public.platform_admin_company_flags(uuid[]) to authenticated;
