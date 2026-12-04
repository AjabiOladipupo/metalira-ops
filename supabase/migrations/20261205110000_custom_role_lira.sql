-- Slice CR.5 (docs/ROLES.md "CR.5 (Lira per role)"): Lira per custom role.
--
-- A custom role has `lira_enabled` (CR.1's column, on by default). Until now Lira was off for every
-- custom-role member in the app; CR.5 turns it on for members whose role has it on, while the
-- company's own Lira switch is on. The app filters Lira's reads and cards by the member's packs
-- and the role's areas (src/server/lira/areas.ts); the area checks in the database (CR.4, MLAR1
-- and the restrictive select policies) stay the backstop, since Lira runs as the signed-in person.
--
-- This migration:
--   1. private.lira_role_allows(company, user): false for a member whose custom role has Lira off
--      (or whose custom role can't be found). Built-in roles, owners and super admins: true.
--   2. lira_begin_question, lira_card_issue and lira_card_take refuse such a member (42501),
--      so switching a role's Lira off stops its questions and its cards, even one already shown.
--      Restated from their latest definitions (20261201100000 and 20261204180100) with that one
--      check added. The supervisor's Lira in the worker app is unchanged.
--   3. create_custom_role and update_custom_role take `p_lira_enabled boolean default null`
--      (null: on for a new role, unchanged on an edit). Owners and super admins, never from a
--      Lira card (private.assert_custom_role_manager). The CR.4 functions do every other check
--      and are called unchanged; the switch is set after them in the same transaction, and
--      audited by custom_roles_audit like every other change to the role.

-- ---------------------------------------------------------------------------------------------
-- 1. Whether the member's role lets them use Lira
-- ---------------------------------------------------------------------------------------------

create function private.lira_role_allows(p_organisation_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (
    select 1
    from public.memberships m
    left join public.custom_roles r
      on r.id = m.custom_role_id and r.organisation_id = m.organisation_id
    where m.organisation_id = p_organisation_id
      and m.user_id = p_user_id
      -- A custom role's member (memberships_custom_role_kind: custom kind = a role id), read
      -- by the role id, not the kind (tests/rls/role-reads.test.ts).
      and m.custom_role_id is not null
      and not coalesce(r.lira_enabled, false)
  )
$$;

comment on function private.lira_role_allows(uuid, uuid) is
  'CR.5: false when the member''s custom role has Lira off (or can''t be found). Built-in roles: true.';

revoke all on function private.lira_role_allows(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Lira's questions and cards check it
-- ---------------------------------------------------------------------------------------------

-- From 20261201100000_lira_stage_1.sql (its only definition), plus the role's Lira switch.
create or replace function private.lira_begin_question(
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
  v_enabled boolean;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(
      p_organisation_id, array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager']
    ) then
    raise exception 'Only a manager of this company can ask Lira.' using errcode = '42501';
  end if;
  -- CR.5: a custom role asks Lira only while its own Lira switch is on.
  if not private.lira_role_allows(p_organisation_id, v_uid) then
    raise exception 'Lira is off for your role.' using errcode = '42501';
  end if;
  if p_model is null or p_model !~ '^[A-Za-z0-9._:/@+-]{1,120}$' then
    raise exception 'Check the model name.' using errcode = '22023';
  end if;
  if p_finish_hash is null or p_finish_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the finish token.' using errcode = '22023';
  end if;

  -- Locks, always the user's before the company's, so parallel questions (in one company or
  -- several) can't pass a cap together and two requests can't deadlock.
  perform pg_advisory_xact_lock(hashtextextended('lira_user:' || v_uid::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('lira_usage:' || p_organisation_id::text, 0));

  select o.lira_enabled into v_enabled from public.organisations o where o.id = p_organisation_id;
  if not coalesce(v_enabled, false) then
    raise exception 'Lira is off for your company.' using errcode = 'MLLI1';
  end if;

  if (
    select count(*) from public.lira_usage u
    where u.user_id = v_uid and u.created_at > now() - interval '1 hour'
  ) >= 20 then
    raise exception 'You''ve asked 20 questions in the last hour.' using errcode = 'MLLI2';
  end if;
  if (
    select count(*) from public.lira_usage u
    where u.user_id = v_uid and u.created_at > now() - interval '1 day'
  ) >= 60 then
    raise exception 'You''ve asked 60 questions today.' using errcode = 'MLLI3';
  end if;
  if (
    select count(*) from public.lira_usage u
    where u.organisation_id = p_organisation_id and u.created_at > now() - interval '1 day'
  ) >= 300 then
    raise exception 'Your company has asked 300 questions today.' using errcode = 'MLLI4';
  end if;

  insert into public.lira_usage (organisation_id, user_id, model, finish_hash)
  values (p_organisation_id, v_uid, p_model, p_finish_hash)
  returning id into v_id;
  return v_id;
end;
$$;

-- From 20261204180100_membership_packs.sql (latest definition), plus the role's Lira switch.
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
  -- CR.5: a custom role uses Lira only while its own Lira switch is on.
  if not private.lira_role_allows(p_organisation_id, p_user_id) then
    raise exception 'Lira is off for your role.' using errcode = '42501';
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

-- From 20261204180100_membership_packs.sql (latest definition), plus the role's Lira switch. A card
-- shown before the role's Lira was switched off can't be confirmed after.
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
    or v_card.audience <> 'manager'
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
  -- CR.5: a custom role uses Lira only while its own Lira switch is on.
  if not private.lira_role_allows(p_organisation_id, p_user_id) then
    raise exception 'Lira is off for your role.' using errcode = '42501';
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

-- ---------------------------------------------------------------------------------------------
-- 3. The role's Lira switch on create and edit
-- ---------------------------------------------------------------------------------------------

-- Sets a role's Lira switch, after create_custom_role_impl or update_custom_role_impl has made
-- every other check in the same transaction. Checks again itself: a member of the company, an
-- owner or super admin at the sensitive team level, never a Lira card, a role of this company
-- that isn't archived. Audited by custom_roles_audit.
create function private.set_custom_role_lira(
  p_organisation_id uuid,
  p_custom_role_id uuid,
  p_lira_enabled boolean
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r public.custom_roles%rowtype;
begin
  if p_lira_enabled is null then
    return;
  end if;
  if p_organisation_id is null or not (p_organisation_id in (select private.user_org_ids())) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- The per-company role lock (security review L1), in CR.4's order: membership, the lock, the
  -- manager check, the role. Taken again here even when a wrapper already holds it (an advisory
  -- transaction lock is re-entrant), so a direct call is serialised like every role change.
  perform private.lock_custom_roles(p_organisation_id);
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
  if r.lira_enabled = p_lira_enabled then
    return;
  end if;
  update public.custom_roles x set lira_enabled = p_lira_enabled where x.id = r.id;
end;
$$;

revoke all on function private.set_custom_role_lira(uuid, uuid, boolean) from public, anon;
grant execute on function private.set_custom_role_lira(uuid, uuid, boolean) to authenticated;

drop function public.create_custom_role(uuid, text, public.membership_role[], text[]);
drop function public.update_custom_role(uuid, uuid, text, public.membership_role[], text[]);

create function public.create_custom_role(
  p_organisation_id uuid,
  p_name text,
  p_packs public.membership_role[],
  p_areas text[] default null,
  p_lira_enabled boolean default null
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  v_id := private.create_custom_role_impl(p_organisation_id, p_name, p_packs, p_areas);
  -- A new role has Lira on (the column's default); only "off" needs a change.
  if p_lira_enabled is not null and not p_lira_enabled then
    perform private.set_custom_role_lira(p_organisation_id, v_id, false);
  end if;
  return v_id;
end;
$$;

create function public.update_custom_role(
  p_organisation_id uuid,
  p_custom_role_id uuid,
  p_name text,
  p_packs public.membership_role[],
  p_areas text[] default null,
  p_lira_enabled boolean default null
)
returns void
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  perform private.update_custom_role_impl(
    p_organisation_id, p_custom_role_id, p_name, p_packs, p_areas);
  perform private.set_custom_role_lira(p_organisation_id, p_custom_role_id, p_lira_enabled);
end;
$$;

revoke all on function public.create_custom_role(uuid, text, public.membership_role[], text[], boolean) from public, anon;
revoke all on function public.update_custom_role(uuid, uuid, text, public.membership_role[], text[], boolean) from public, anon;
grant execute on function public.create_custom_role(uuid, text, public.membership_role[], text[], boolean) to authenticated;
grant execute on function public.update_custom_role(uuid, uuid, text, public.membership_role[], text[], boolean) to authenticated;
