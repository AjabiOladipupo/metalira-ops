-- Role parity RP.HR-2 (docs/LIRA.md "What RP.HR-2 built"): the conditional writes behind Lira's
-- leave-setup cards.
--
-- A card shows the form as it was when it was made and pins it; Confirm checks the pin and then
-- saves. A change saved on the screen between those two steps would be overwritten with the old
-- values the card kept, or would make the card write something it never showed. As the company
-- settings cards do with a conditional update (role parity owner and admin, security review L1),
-- these functions save only when the rows still hold what the card showed, in the same
-- transaction, under the same lock the screen's function takes:
--
-- * public.lira_set_work_week: the company's working week, only while it is still p_expected, and
--   never while a regular or off-cycle pay run is in review or approved (money review M1 and L1,
--   re-review: the week is not versioned and payroll reads it each time a run is worked out).
--   Company row lock (for no key update: the screen's update of the week takes the same, and
--   it doesn't block inserts that reference the company).
-- * public.lira_save_leave_type: one leave type's details (name, counting, paid, certificate,
--   minimum service, status) and its latest entitlement version's id (security review L3,
--   re-review L-2), only while they are still p_expected. Type row lock.
-- * public.lira_add_leave_entitlement_version: a dated version, only while the type's latest
--   version is still p_expected_version (security review L2). Type row lock.
-- * public.lira_apply_leave_preset: preset A or B, only while every leave type (its details,
--   preset, source and latest version) is still p_expected (security review L2, re-review L-1).
--   The company's leave-types advisory lock, then every leave type row of the company, so a
--   screen edit of one type (which takes only its row lock) can't slip between the compare and
--   the write.
--
-- Each checks the caller first (private.require_leave_setup_role: owner, admin or hr by packs, so
-- a super admin too, with the Settings or Leave area), locks, compares, and then runs the screen's
-- own function, which checks the caller and every value again and is audited as before. Nothing
-- else changes: the screen keeps calling the unconditional functions. A moved row raises MLLV8
-- (working week), MLLV9 (leave type) or MLLV7 (versions or preset); a run waiting for release
-- raises MLLV6. The app turns each into "changed since the card was made" or the run's refusal.

-- ---------------------------------------------------------------------------
-- 1. The working week
-- ---------------------------------------------------------------------------

create function private.lira_set_work_week(
  p_organisation_id uuid,
  p_expected smallint[],
  p_days smallint[]
)
returns smallint[]
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now smallint[];
  v_expected smallint[];
begin
  perform private.require_leave_setup_role(p_organisation_id);
  select o.default_work_days into v_now
  from public.organisations o
  where o.id = p_organisation_id
  for no key update;
  if not found then
    raise exception 'That company wasn''t found.' using errcode = 'P0002';
  end if;
  select array_agg(distinct d order by d) into v_expected from unnest(p_expected) d;
  select array_agg(distinct d order by d) into v_now from unnest(v_now) d;
  if v_expected is null or v_now is distinct from v_expected then
    raise exception 'The working week changed since the card was made. Ask Lira again.'
      using errcode = 'MLLV8';
  end if;
  -- Any regular or off-cycle run not yet released is worked out on the week as it is when
  -- recalculated. A discarded off-cycle run is always a draft; it is named for clarity.
  if exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id
      and r.kind in ('regular', 'off_cycle')
      and r.discarded_at is null
      and r.status in ('review', 'approved')
  ) then
    raise exception 'A pay run is in review or approved. Change the working week after it is released or returned to draft.'
      using errcode = 'MLLV6';
  end if;
  return private.set_work_week(p_organisation_id, p_days);
end;
$$;

revoke all on function private.lira_set_work_week(uuid, smallint[], smallint[]) from public, anon;
grant execute on function private.lira_set_work_week(uuid, smallint[], smallint[]) to authenticated;

create function public.lira_set_work_week(
  p_organisation_id uuid,
  p_expected smallint[],
  p_days smallint[]
)
returns smallint[]
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.lira_set_work_week(p_organisation_id, p_expected, p_days)
$$;

revoke all on function public.lira_set_work_week(uuid, smallint[], smallint[]) from public, anon;
grant execute on function public.lira_set_work_week(uuid, smallint[], smallint[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. One leave type's details
-- ---------------------------------------------------------------------------

-- The latest entitlement version of a type: its id and start, or nulls when it has none.
create function private.lira_latest_leave_version(p_leave_type_id uuid)
returns table (id uuid, effective_from date)
language sql
stable
set search_path = ''
as $$
  select e.id, e.effective_from
  from public.leave_entitlements e
  where e.leave_type_id = p_leave_type_id
  order by e.effective_from desc
  limit 1
$$;

revoke all on function private.lira_latest_leave_version(uuid) from public, anon, authenticated;

-- p_expected: {name, counting, paid, needs_certificate, min_service_months, status,
-- latest_version_id} as the card showed them (latest_version_id: the latest entitlement
-- version's id, or null). The days, carry-over and pay of a type change only
-- through dated versions (add_leave_entitlement_version); turning paid on or off adds one from
-- tomorrow, as on screen.
create function private.lira_save_leave_type(
  p_organisation_id uuid,
  p_leave_type_id uuid,
  p_expected jsonb,
  p_name text,
  p_counting text,
  p_paid boolean,
  p_needs_certificate boolean,
  p_min_service_months smallint,
  p_status text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_type public.leave_types%rowtype;
  v_latest uuid;
begin
  perform private.require_leave_setup_role(p_organisation_id);
  if p_leave_type_id is null then
    raise exception 'Choose a leave type.' using errcode = '22023';
  end if;
  select t.* into v_type
  from public.leave_types t
  where t.id = p_leave_type_id and t.organisation_id = p_organisation_id
  for update;
  if v_type.id is null then
    raise exception 'That leave type wasn''t found.' using errcode = 'P0002';
  end if;
  select l.id into v_latest from private.lira_latest_leave_version(v_type.id) l;
  if p_expected is null or jsonb_build_object(
      'name', v_type.name,
      'counting', v_type.counting,
      'paid', v_type.paid,
      'needs_certificate', v_type.needs_certificate,
      'min_service_months', v_type.min_service_months,
      'status', v_type.status,
      'latest_version_id', v_latest
    ) is distinct from p_expected then
    raise exception 'That leave type changed since the card was made. Ask Lira again.'
      using errcode = 'MLLV9';
  end if;
  return private.save_leave_type(
    p_organisation_id, p_name, p_counting, p_paid, p_needs_certificate, p_min_service_months,
    p_status, p_leave_type_id
  );
end;
$$;

revoke all on function private.lira_save_leave_type(
  uuid, uuid, jsonb, text, text, boolean, boolean, smallint, text
) from public, anon;
grant execute on function private.lira_save_leave_type(
  uuid, uuid, jsonb, text, text, boolean, boolean, smallint, text
) to authenticated;

create function public.lira_save_leave_type(
  p_organisation_id uuid,
  p_leave_type_id uuid,
  p_expected jsonb,
  p_name text,
  p_counting text,
  p_paid boolean,
  p_needs_certificate boolean,
  p_min_service_months smallint,
  p_status text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.lira_save_leave_type(
    p_organisation_id, p_leave_type_id, p_expected, p_name, p_counting, p_paid,
    p_needs_certificate, p_min_service_months, p_status
  )
$$;

revoke all on function public.lira_save_leave_type(
  uuid, uuid, jsonb, text, text, boolean, boolean, smallint, text
) from public, anon;
grant execute on function public.lira_save_leave_type(
  uuid, uuid, jsonb, text, text, boolean, boolean, smallint, text
) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. A dated entitlement version
-- ---------------------------------------------------------------------------

-- p_expected_version: the type's latest version id as the card showed it (null, or left out, when
-- it had none).
create function private.lira_add_leave_entitlement_version(
  p_organisation_id uuid,
  p_leave_type_id uuid,
  p_from date,
  p_days_per_year integer,
  p_pay_percent integer,
  p_expected_version uuid default null,
  p_carry_over_cap_days integer default null,
  p_pay_min_service_months smallint default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_latest uuid;
begin
  perform private.require_leave_setup_role(p_organisation_id);
  -- The lock private.leave_entitlement_write takes, taken first so the compare holds.
  perform 1 from public.leave_types t
  where t.id = p_leave_type_id and t.organisation_id = p_organisation_id
  for update;
  if not found then
    raise exception 'That leave type wasn''t found.' using errcode = 'P0002';
  end if;
  select l.id into v_latest from private.lira_latest_leave_version(p_leave_type_id) l;
  if v_latest is distinct from p_expected_version then
    raise exception 'That leave type''s days changed since the card was made. Ask Lira again.'
      using errcode = 'MLLV7';
  end if;
  return private.add_leave_entitlement_version(
    p_organisation_id, p_leave_type_id, p_from, p_days_per_year, p_pay_percent,
    p_carry_over_cap_days, p_pay_min_service_months, false
  );
end;
$$;

revoke all on function private.lira_add_leave_entitlement_version(
  uuid, uuid, date, integer, integer, uuid, integer, smallint
) from public, anon;
grant execute on function private.lira_add_leave_entitlement_version(
  uuid, uuid, date, integer, integer, uuid, integer, smallint
) to authenticated;

create function public.lira_add_leave_entitlement_version(
  p_organisation_id uuid,
  p_leave_type_id uuid,
  p_from date,
  p_days_per_year integer,
  p_pay_percent integer,
  p_expected_version uuid default null,
  p_carry_over_cap_days integer default null,
  p_pay_min_service_months smallint default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.lira_add_leave_entitlement_version(
    p_organisation_id, p_leave_type_id, p_from, p_days_per_year, p_pay_percent,
    p_expected_version, p_carry_over_cap_days, p_pay_min_service_months
  )
$$;

revoke all on function public.lira_add_leave_entitlement_version(
  uuid, uuid, date, integer, integer, uuid, integer, smallint
) from public, anon;
grant execute on function public.lira_add_leave_entitlement_version(
  uuid, uuid, date, integer, integer, uuid, integer, smallint
) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. A leave preset
-- ---------------------------------------------------------------------------

-- What a preset depends on: every leave type of the company by id, with its code, details,
-- preset, source label and latest version id ("none" when it has none). The card sends the same
-- object (typesSnapshot in src/server/lira/hr2-cards.ts).
create function private.lira_leave_types_snapshot(p_organisation_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(
    jsonb_object_agg(
      t.id::text,
      jsonb_build_object(
        'code', t.code,
        'name', t.name,
        'counting', t.counting,
        'paid', t.paid,
        'needs_certificate', t.needs_certificate,
        'min_service_months', t.min_service_months,
        'preset', t.preset,
        'source_label', t.source_label,
        'status', t.status,
        'latest', coalesce((select l.id::text from private.lira_latest_leave_version(t.id) l), 'none')
      )
    ),
    '{}'::jsonb
  )
  from public.leave_types t
  where t.organisation_id = p_organisation_id
$$;

revoke all on function private.lira_leave_types_snapshot(uuid) from public, anon, authenticated;

create function private.lira_apply_leave_preset(
  p_organisation_id uuid,
  p_preset text,
  p_expected jsonb,
  p_from date default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.require_leave_setup_role(p_organisation_id);
  -- The lock private.apply_leave_preset takes, taken first, and then every leave type row of
  -- the company (the lock a screen edit of one type takes), so the compare holds to the write.
  perform pg_advisory_xact_lock(hashtextextended('leave_types:' || p_organisation_id::text, 0));
  perform 1 from public.leave_types t
  where t.organisation_id = p_organisation_id
  order by t.id
  for update;
  if p_expected is null
    or private.lira_leave_types_snapshot(p_organisation_id) is distinct from p_expected then
    raise exception 'The leave types changed since the card was made. Ask Lira again.'
      using errcode = 'MLLV7';
  end if;
  return private.apply_leave_preset(p_organisation_id, p_preset, p_from, false);
end;
$$;

revoke all on function private.lira_apply_leave_preset(uuid, text, jsonb, date) from public, anon;
grant execute on function private.lira_apply_leave_preset(uuid, text, jsonb, date) to authenticated;

create function public.lira_apply_leave_preset(
  p_organisation_id uuid,
  p_preset text,
  p_expected jsonb,
  p_from date default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.lira_apply_leave_preset(p_organisation_id, p_preset, p_expected, p_from)
$$;

revoke all on function public.lira_apply_leave_preset(uuid, text, jsonb, date) from public, anon;
grant execute on function public.lira_apply_leave_preset(uuid, text, jsonb, date) to authenticated;
