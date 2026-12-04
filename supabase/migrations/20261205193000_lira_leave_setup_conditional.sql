-- Role parity RP.HR-2 (docs/LIRA.md "What RP.HR-2 built"): the conditional writes behind two of
-- Lira's whole-form leave-setup cards.
--
-- A card shows the form as it was when it was made and pins it; Confirm checks the pin and then
-- saves. A change saved on the screen between those two steps would be overwritten with the old
-- values the card kept. As the company settings cards do with a conditional update
-- (role parity owner and admin, security review L1), these two functions save only when the row
-- still holds what the card showed, in the same transaction, under the row's lock:
--
-- * public.lira_set_work_week: the company's working week, only while it is still p_expected.
-- * public.lira_save_leave_type: one leave type's details (name, counting, paid, certificate,
--   minimum service, status), only while they are still p_expected.
--
-- Each checks the caller first (private.require_leave_setup_role: owner, admin or hr by packs, so
-- a super admin too), locks the row, compares, and then runs the screen's own function
-- (private.set_work_week, private.save_leave_type), which checks the caller and every value again
-- and is audited as before. Nothing else changes: the screen keeps calling the unconditional
-- functions. A moved row raises MLLV8 (working week) or MLLV9 (leave type), which the app turns
-- into "changed since the card was made".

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
  for update;
  if not found then
    raise exception 'That company wasn''t found.' using errcode = 'P0002';
  end if;
  select array_agg(distinct d order by d) into v_expected from unnest(p_expected) d;
  select array_agg(distinct d order by d) into v_now from unnest(v_now) d;
  if v_expected is null or v_now is distinct from v_expected then
    raise exception 'The working week changed since the card was made. Ask Lira again.'
      using errcode = 'MLLV8';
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

-- p_expected: {name, counting, paid, needs_certificate, min_service_months, status} as the card
-- showed them. The days, carry-over and pay of a type change only through dated versions
-- (add_leave_entitlement_version); turning paid on or off adds one from tomorrow, as on screen.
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
  if p_expected is null or jsonb_build_object(
      'name', v_type.name,
      'counting', v_type.counting,
      'paid', v_type.paid,
      'needs_certificate', v_type.needs_certificate,
      'min_service_months', v_type.min_service_months,
      'status', v_type.status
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
