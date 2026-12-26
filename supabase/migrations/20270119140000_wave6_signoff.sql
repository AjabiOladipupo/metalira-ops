-- Wave 6 final check (slice 6.6; docs/PHASE_12_WAVE_6.md "What 6.6 built").
set local lock_timeout = '5s';

-- =============================================================================================
-- 1. Buying widened who is kept as a payee. HR reads payees for contractor payments only: a payee
--    and its account changes while contractor payments are on, or one that has contractor
--    payments. Owner, super admin and Finance read as before.
-- =============================================================================================
create policy contractors_hr_scope on public.contractors as restrictive for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'finance']))
  or organisation_id in (select o.id from public.organisations o where o.contractors_enabled)
  or id in (select p.contractor_id from public.contractor_payments p)
);
create policy contractor_bank_changes_hr_scope on public.contractor_bank_changes as restrictive
  for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'finance']))
  or organisation_id in (select o.id from public.organisations o where o.contractors_enabled)
  or contractor_id in (select p.contractor_id from public.contractor_payments p)
);

-- =============================================================================================
-- 2. A waiting purchase request whose requester is no longer a manager: an owner may turn it down,
--    with a reason. Nobody can approve it.
-- =============================================================================================
create or replace function private.purchase_turn(p_request public.purchase_requests)
returns table (step text, no_second boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org uuid := p_request.organisation_id;
  v_me uuid := private.session_uid();
  v_first uuid := private.purchase_first_approver(p_request.organisation_id);
  v_owner boolean;
  v_owners integer;
  v_by_owner boolean;
  v_first_by uuid;
begin
  -- Nothing to decide while Buying is off.
  if v_me is null or p_request.status <> 'waiting' or not private.purchase_is_member(v_org)
    or not private.buying_on(v_org) then
    return;
  end if;
  v_owner := private.purchase_is_owner(v_org, v_me);
  -- The requester has left: it can only be turned down, by an owner.
  if not private.purchase_still_manager(v_org, p_request.requested_by) then
    if v_owner then
      return query select 'reject_only'::text, false;
    end if;
    return;
  end if;
  v_owners := private.purchase_owner_count(v_org);
  select v.by_owner into v_by_owner from public.purchase_request_versions v
  where v.request_id = p_request.id and v.version = p_request.version;
  -- Sent as an owner who no longer is one: an ordinary request.
  v_by_owner := v_by_owner and private.purchase_is_owner(v_org, p_request.requested_by);

  if v_by_owner then
    -- The owner's own request: the first approver alone.
    if v_me = p_request.requested_by then
      if v_owner and v_owners = 1 and v_first = v_me then
        return query select 'final'::text, true;
      end if;
    elsif v_first is not null and v_first <> p_request.requested_by then
      if v_me = v_first then
        return query select 'final'::text, false;
      end if;
    elsif v_owner then
      -- The first approver is the requester (or gone): another owner.
      return query select 'final'::text, false;
    end if;
    return;
  end if;

  if v_me = p_request.requested_by then
    return;
  end if;
  select d.decided_by into v_first_by from public.purchase_request_decisions d
  where d.request_id = p_request.id and d.version = p_request.version and d.step = 'first';
  if v_first_by is not null or v_first = p_request.requested_by then
    -- The owner's step. A second owner, when the one who gave the first is not the only one.
    if v_owner and (v_first_by is distinct from v_me or v_owners = 1) then
      return query select 'final'::text, coalesce(v_first_by = v_me, false);
    end if;
  elsif v_me = v_first then
    if v_owner and v_owners = 1 then
      return query select 'final'::text, false;
    else
      return query select 'first'::text, false;
    end if;
  end if;
end;
$$;

do $patch$
declare
  v_def text := pg_catalog.pg_get_functiondef(
    'private.decide_purchase_request(uuid, uuid, integer, boolean, text)'::regprocedure);
  v_line text := '  if not p_approve and v_reason is null then';
begin
  if position(v_line in v_def) = 0 then
    raise exception 'decide_purchase_request: expected: %', v_line;
  end if;
  execute replace(v_def, v_line,
    $new$  -- 6.6: a request whose requester has left can only be turned down.
  if v_turn.step = 'reject_only' then
    if p_approve then
      raise exception 'The person who asked is no longer a manager here, so this can only be turned down.'
        using errcode = 'MLBY5';
    end if;
    v_turn.step := 'final';
  end if;
  if not p_approve and v_reason is null then$new$);
end;
$patch$;
