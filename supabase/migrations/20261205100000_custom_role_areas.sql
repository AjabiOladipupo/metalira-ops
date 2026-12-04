-- Slice CR.4 (docs/ROLES.md): areas, the parts of the app a custom role shows.
--
-- A custom role is a name, packs (what its holders may do), areas (which parts of the app they
-- see) and the Lira switch (CR.5). Areas only narrow what the packs give: showing an area never
-- grants anything the packs don't. Built-in roles, owners and super admins see every area.
--
-- public.custom_roles.areas holds the areas the role SHOWS (private.app_areas() lists them all).
-- Roles made before this slice hold '{}' (CR.3 never wrote areas) and are backfilled to every
-- area, so nobody loses anything today. A role shows at least one area.
--
-- Owner decision (3 Dec 2026): "A finance pack with the payroll area hidden cannot approve
-- payroll, but still counts for closing the solo bank path." The database enforces the payroll
-- area, whatever path a request takes:
--   - private.payroll_approver_confirmed (approve, return, reverse, approve a reversal, release
--     and a supplementary file's confirmation) is false for a member whose role hides payroll,
--     and private.require_payroll_approver, require_payroll_preparer and require_payout_maker
--     refuse them first with MLAR1;
--   - the decision-row trigger refuses an approved, released, returned or reversed row by such a
--     member (MLAR1);
--   - a statement-level guard on the payroll tables refuses any insert, update or delete by a
--     signed-in member whose role hides payroll in that company (MLAR1), so a definer function
--     that checks only packs can't write payroll for them either. Left out: payroll_nhf_numbers
--     (HR approving a self-onboarding writes it from People) and the payout items and matches
--     that Collections' statement matching writes;
--   - a restrictive select policy on every payroll table but payroll_nhf_numbers hides its rows
--     from such a member;
--   - the "payroll in review keeps an approver" check (MLCU5) counts only approvers who see
--     payroll, so hiding payroll from a role is refused when it would leave a run in review
--     with no approver but its preparers.
-- The solo company-bank path (private.company_bank_approver_count, solo_bank_change_blocker) is
-- unchanged: a finance member with payroll hidden still counts there.
--
-- The other areas are enforced in the app (pages, the sidebar, every mutate() spec names its
-- area, exports and downloads); see docs/ROLES.md "What CR.4 built".
--
-- create_custom_role and update_custom_role take p_areas (null: every area on create, unchanged
-- on update). Lira never manages roles: both still refuse a Lira card request. Every change is
-- audited by custom_roles_audit.
--
-- Error codes: MLAR1 the area is hidden for the caller's role; MLCU7 a role must show at least
-- one area, or an unknown area.

-- ---------------------------------------------------------------------------------------------
-- 1. custom_roles.areas: every area for roles made before CR.4, at least one from now on
-- ---------------------------------------------------------------------------------------------

alter table public.custom_roles disable trigger custom_roles_audit;
update public.custom_roles
set areas = private.app_areas()
where cardinality(areas) = 0;
alter table public.custom_roles enable trigger custom_roles_audit;

alter table public.custom_roles
  alter column areas set default private.app_areas(),
  add constraint custom_roles_areas_some check (cardinality(areas) >= 1);

comment on column public.custom_roles.areas is
  'The parts of the app the role shows (CR.4), within private.app_areas(). Areas only narrow '
  'what the packs give. A finance pack with payroll hidden cannot approve payroll.';

-- ---------------------------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------------------------

-- The companies where the signed-in member's custom role hides any of p_areas. For policies:
-- `organisation_id not in (select private.hidden_area_org_ids(array['payroll']))`, run once per
-- statement. A built-in role, owner or super admin hides nothing.
create function private.hidden_area_org_ids(p_areas text[])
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
$$;

-- True when p_user's custom role in p_organisation_id hides p_area.
create function private.member_area_hidden(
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
$$;

-- Refuses the signed-in member when their role hides p_area in the company (MLAR1).
create function private.assert_area_visible(p_organisation_id uuid, p_area text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_organisation_id is not null
    and private.member_area_hidden(p_organisation_id, private.session_uid(), p_area) then
    raise exception 'This part of the app is hidden for your role (%). Ask an owner to show it in Settings, Team.',
      p_area
      using errcode = 'MLAR1';
  end if;
end;
$$;

revoke all on function private.hidden_area_org_ids(text[]) from public, anon;
revoke all on function private.member_area_hidden(uuid, uuid, text) from public, anon;
revoke all on function private.assert_area_visible(uuid, text) from public, anon;
grant execute on function private.hidden_area_org_ids(text[]) to authenticated, service_role;
grant execute on function private.member_area_hidden(uuid, uuid, text) to authenticated, service_role;
grant execute on function private.assert_area_visible(uuid, text) to authenticated, service_role;

-- Areas written in the order of private.app_areas(), without repeats. Null keeps p_default.
create function private.custom_role_clean_areas(p_areas text[], p_default text[])
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_all constant text[] := private.app_areas();
  v_clean text[];
begin
  if p_areas is null then
    return p_default;
  end if;
  if array_position(p_areas, null) is not null or not (p_areas <@ v_all) then
    raise exception 'choose areas from the list' using errcode = 'MLCU7';
  end if;
  select array_agg(a.x order by a.ord) into v_clean
  from unnest(v_all) with ordinality as a(x, ord)
  where a.x = any (p_areas);
  if v_clean is null or cardinality(v_clean) = 0 then
    raise exception 'A role shows at least one part of the app.' using errcode = 'MLCU7';
  end if;
  return v_clean;
end;
$$;

revoke all on function private.custom_role_clean_areas(text[], text[]) from public, anon;
grant execute on function private.custom_role_clean_areas(text[], text[]) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Payroll: a role that hides payroll can't prepare, approve, release or read it
-- ---------------------------------------------------------------------------------------------

-- Was 20261204180200: plus the payroll area.
create or replace function private.payroll_approver_confirmed(p_organisation_id uuid, p_user_id uuid)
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
  and not private.member_area_hidden(p_organisation_id, p_user_id, 'payroll')
$$;

revoke all on function private.payroll_approver_confirmed(uuid, uuid) from public, anon, authenticated;

-- Was 20261204180200: the payroll area is checked before the confirmation.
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
  perform private.assert_area_visible(p_organisation_id, 'payroll');
  if not private.payroll_approver_confirmed(p_organisation_id, v_uid) then
    raise exception 'An owner needs to confirm your Finance access before you can approve, return, reverse or release payroll, or confirm a bank file went to the bank.'
      using errcode = 'MLCR6';
  end if;
  return v_uid;
end;
$$;

revoke all on function private.require_payroll_approver(uuid) from public, anon, authenticated;

-- Was 20261122120000: plus the payroll area.
create or replace function private.require_payroll_preparer(p_organisation_id uuid)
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
    or not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner or HR can prepare payroll.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'payroll');
  return v_uid;
end;
$$;

revoke all on function private.require_payroll_preparer(uuid) from public, anon, authenticated;

-- Was 20261122170000: plus the payroll area.
create or replace function private.require_payout_maker(p_organisation_id uuid)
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
    raise exception 'Only an owner or Finance can make, download or release the bank file.'
      using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'payroll');
  return v_uid;
end;
$$;

revoke all on function private.require_payout_maker(uuid) from public, anon, authenticated;

-- Was 20261204180200: an actor whose role hides payroll is refused with MLAR1 first.
create or replace function private.payroll_decision_confirmed_actor()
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
  if v_actor is not null
    and private.member_area_hidden(new.organisation_id, v_actor, 'payroll') then
    raise exception 'This part of the app is hidden for your role (payroll). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
  if v_actor is null or not private.payroll_approver_confirmed(new.organisation_id, v_actor) then
    raise exception 'An owner needs to confirm your Finance access before you can approve, return, reverse or release payroll, or confirm a bank file went to the bank.'
      using errcode = 'MLCR6';
  end if;
  return new;
end;
$$;

revoke all on function private.payroll_decision_confirmed_actor() from public, anon, authenticated;

-- Was 20261205090000: approvers who see payroll only.
create or replace function private.review_runs_without_approver(p_organisation_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(r.id order by r.id), '{}')
  from public.payroll_runs r
  where r.organisation_id = p_organisation_id
    and r.status = 'review'
    and not exists (
      select 1
      from public.memberships m
      where m.organisation_id = p_organisation_id
        and (
          m.packs && array['owner', 'super_admin']::public.membership_role[]
          or ('finance' = any (m.packs) and m.payroll_approver_confirmed_at is not null)
        )
        and not private.member_area_hidden(p_organisation_id, m.user_id, 'payroll')
        and not (m.user_id = any (private.payroll_run_touchers(p_organisation_id, r.id)))
    )
$$;

revoke all on function private.review_runs_without_approver(uuid) from public, anon, authenticated;

-- The write guard: any insert, update or delete on a payroll table by a signed-in member whose
-- role hides payroll in the row's company. Statement-level with transition tables, so a large
-- payroll save checks the caller once, and only scans the rows when the caller hides payroll
-- somewhere. Requests with no signed-in user (the secret key, cron jobs, migrations) pass.
create function private.payroll_area_write_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_orgs uuid[];
  v_hit boolean;
begin
  if v_uid is null then
    return null;
  end if;
  select coalesce(array_agg(m.organisation_id), '{}') into v_orgs
  from public.memberships m
  join public.custom_roles r
    on r.organisation_id = m.organisation_id and r.id = m.custom_role_id
  where m.user_id = v_uid
    and m.custom_role_id is not null
    and not ('payroll' = any (r.areas));
  if cardinality(v_orgs) = 0 then
    return null;
  end if;
  if tg_op = 'DELETE' then
    select exists (select 1 from old_rows o where o.organisation_id = any (v_orgs)) into v_hit;
  else
    select exists (select 1 from new_rows n where n.organisation_id = any (v_orgs)) into v_hit;
  end if;
  if v_hit then
    raise exception 'This part of the app is hidden for your role (payroll). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
  return null;
end;
$$;

revoke all on function private.payroll_area_write_guard() from public, anon, authenticated;

do $$
declare
  t text;
  -- Every payroll table but payroll_nhf_numbers (written from People by a self-onboarding
  -- approval) and the payout items and matches (written by Collections' statement matching).
  v_guarded constant text[] := array[
    'payroll_runs', 'payroll_run_decisions', 'payroll_run_workers', 'payroll_adjustments',
    'payroll_anomalies', 'payroll_approval_checks', 'payroll_final_pay_items',
    'payroll_holiday_pay_rates', 'payroll_itf_turnover', 'payroll_opening_balances',
    'payroll_relief_declarations', 'payroll_relief_proofs', 'payroll_relief_verifications',
    'payslips', 'payslip_lines', 'payslip_snapshots', 'payslip_sources', 'payslip_documents',
    'payout_batches', 'payout_supplements', 'statutory_payment_resolutions',
    'statutory_payments', 'statutory_receipts', 'statutory_remittance_voids',
    'statutory_remittances', 'tax_rule_sets'
  ];
  -- Hidden from a member whose role hides payroll: every payroll table but payroll_nhf_numbers.
  v_hidden constant text[] := v_guarded || array[
    'payout_items', 'payout_supplement_items', 'payout_item_matches'
  ];
begin
  foreach t in array v_guarded loop
    execute format(
      'create trigger %I after insert on public.%I referencing new table as new_rows '
      'for each statement execute function private.payroll_area_write_guard()',
      t || '_area_ins', t);
    execute format(
      'create trigger %I after update on public.%I referencing new table as new_rows '
      'for each statement execute function private.payroll_area_write_guard()',
      t || '_area_upd', t);
    execute format(
      'create trigger %I after delete on public.%I referencing old table as old_rows '
      'for each statement execute function private.payroll_area_write_guard()',
      t || '_area_del', t);
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_ins');
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_upd');
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_del');
  end loop;
  foreach t in array v_hidden loop
    execute format(
      'create policy %I on public.%I as restrictive for select to authenticated '
      'using (organisation_id not in (select private.hidden_area_org_ids(array[''payroll''])))',
      t || '_payroll_area', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Create and edit take the areas (from 20261205090000)
-- ---------------------------------------------------------------------------------------------

drop function public.create_custom_role(uuid, text, public.membership_role[]);
drop function public.update_custom_role(uuid, uuid, text, public.membership_role[]);
drop function private.create_custom_role_impl(uuid, text, public.membership_role[]);
drop function private.update_custom_role_impl(uuid, uuid, text, public.membership_role[]);

create function private.create_custom_role_impl(
  p_organisation_id uuid,
  p_name text,
  p_packs public.membership_role[],
  p_areas text[]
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
  v_areas text[] := private.custom_role_clean_areas(p_areas, private.app_areas());
  v_id uuid;
begin
  perform private.assert_custom_role_manager(p_organisation_id);
  if v_packs && private.custom_role_owner_packs() and not private.is_owner(p_organisation_id) then
    raise exception 'Only an owner can give a role the Admin, HR or Finance area.'
      using errcode = 'MLCU4';
  end if;
  -- One at a time per company, so the cap holds.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('custom_roles:' || p_organisation_id::text, 0));
  if (
    select count(*) from public.custom_roles r
    where r.organisation_id = p_organisation_id and r.archived_at is null
  ) >= 20 then
    raise exception 'Your company has 20 roles. Archive one you no longer use first.'
      using errcode = 'MLCU2';
  end if;
  begin
    insert into public.custom_roles (organisation_id, name, packs, areas, created_by)
    values (p_organisation_id, v_name, v_packs, v_areas, auth.uid())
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
  p_packs public.membership_role[],
  p_areas text[]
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
  v_areas text[];
  r public.custom_roles%rowtype;
  v_before uuid[];
  v_after uuid[];
begin
  perform private.assert_custom_role_manager(p_organisation_id);
  -- Locks the role: assignments (memberships_packs, for share) wait for this edit.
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
  v_areas := private.custom_role_clean_areas(p_areas, r.areas);
  -- Owner decision 2: adding admin, hr or finance is owner-only. Taking them away, renaming,
  -- the other packs and the areas are open to a super admin too.
  if exists (
    select 1 from unnest(v_packs) p
    where p = any (private.custom_role_owner_packs()) and not (p = any (r.packs))
  ) and not private.is_owner(p_organisation_id) then
    raise exception 'Only an owner can give a role the Admin, HR or Finance area.'
      using errcode = 'MLCU4';
  end if;
  if v_name = r.name and v_packs = r.packs and v_areas = r.areas then
    return;
  end if;

  v_before := private.review_runs_without_approver(p_organisation_id);
  begin
    -- Its packs follow to every member holding it (custom_roles_propagate_packs), and the
    -- membership triggers record approver changes and the owners' grant notices. Areas are read
    -- from the role itself, so its holders see the change at once.
    update public.custom_roles x
    set name = v_name, packs = v_packs, areas = v_areas
    where x.id = r.id;
  exception when unique_violation then
    raise exception 'A role with that name already exists.' using errcode = 'MLCU1';
  end;
  v_after := private.review_runs_without_approver(p_organisation_id);
  if exists (select 1 from unnest(v_after) a where not (a = any (v_before))) then
    raise exception 'A payroll run in review would have no one left to approve it but the people who prepared it. Approve or return it first, or keep Finance and Payroll in this role.'
      using errcode = 'MLCU5';
  end if;
end;
$$;

create function public.create_custom_role(
  p_organisation_id uuid,
  p_name text,
  p_packs public.membership_role[],
  p_areas text[] default null
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.create_custom_role_impl(p_organisation_id, p_name, p_packs, p_areas)
$$;

create function public.update_custom_role(
  p_organisation_id uuid,
  p_custom_role_id uuid,
  p_name text,
  p_packs public.membership_role[],
  p_areas text[] default null
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.update_custom_role_impl(p_organisation_id, p_custom_role_id, p_name, p_packs, p_areas)
$$;

revoke all on function private.create_custom_role_impl(uuid, text, public.membership_role[], text[]) from public, anon;
revoke all on function private.update_custom_role_impl(uuid, uuid, text, public.membership_role[], text[]) from public, anon;
revoke all on function public.create_custom_role(uuid, text, public.membership_role[], text[]) from public, anon;
revoke all on function public.update_custom_role(uuid, uuid, text, public.membership_role[], text[]) from public, anon;
grant execute on function private.create_custom_role_impl(uuid, text, public.membership_role[], text[]) to authenticated;
grant execute on function private.update_custom_role_impl(uuid, uuid, text, public.membership_role[], text[]) to authenticated;
grant execute on function public.create_custom_role(uuid, text, public.membership_role[], text[]) to authenticated;
grant execute on function public.update_custom_role(uuid, uuid, text, public.membership_role[], text[]) to authenticated;
