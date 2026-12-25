-- Slice 3.2 follow-up (owner, 25 Dec 2026: "Add undo button"): "Paid outside payroll" can be undone.
-- A claim's status follows the latest of the marks and undos, so the claim goes back to "approved" and the
-- next pay run takes it. Lines are never changed; an undo is a new line with a reason.

alter table public.expense_claim_decisions
  drop constraint expense_claim_decisions_step_value,
  drop constraint expense_claim_decisions_value,
  drop constraint expense_claim_decisions_shape;
alter table public.expense_claim_decisions
  add constraint expense_claim_decisions_step_value check (
    step in ('manager', 'finance', 'withdraw', 'cancel', 'costing', 'outside', 'outside_undo')
  ),
  add constraint expense_claim_decisions_value check (
    decision in ('approved', 'rejected', 'withdrawn', 'cancelled', 'recorded', 'paid_outside',
      'paid_outside_undone')
  ),
  add constraint expense_claim_decisions_shape check (
    case step
      when 'manager' then decision in ('approved', 'rejected')
      when 'finance' then decision in ('approved', 'rejected')
      when 'withdraw' then decision = 'withdrawn'
      when 'cancel' then decision = 'cancelled' and reason is not null
      when 'outside' then decision = 'paid_outside' and reason is not null
      when 'outside_undo' then decision = 'paid_outside_undone' and reason is not null
      else decision = 'recorded' and cost_entry_id is not null
    end
    and (decision <> 'rejected' or reason is not null)
    and business_confirmed = (decision = 'approved')
  );

drop index public.expense_claim_decisions_step_key;
create unique index expense_claim_decisions_step_key
  on public.expense_claim_decisions (claim_id, step)
  where step not in ('costing', 'outside', 'outside_undo');

create or replace function private.expense_status(p_claim public.expense_claims)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when bool_or(d.step = 'cancel') then 'cancelled'
    when bool_or(d.step = 'withdraw') then 'withdrawn'
    when bool_or(d.decision = 'rejected') then 'rejected'
    when (array_agg(d.step order by d.seq desc) filter (where d.step in ('outside', 'outside_undo')))[1]
      = 'outside' then 'paid_outside'
    when bool_or(d.step = 'manager' and d.decision = 'approved')
      and (not p_claim.needs_finance or bool_or(d.step = 'finance' and d.decision = 'approved'))
      then 'approved'
    when bool_or(d.step = 'manager' and d.decision = 'approved') then 'waiting_finance'
    else 'waiting_manager'
  end
  from (select 1) x
  left join public.expense_claim_decisions d on d.claim_id = p_claim.id
$$;

revoke all on function private.expense_status(public.expense_claims) from public, anon, authenticated, service_role;

create function private.unmark_expense_paid_outside(
  p_organisation_id uuid,
  p_claim_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_claim public.expense_claims;
  v_reason text;
begin
  perform private.expense_not_lira();
  if v_uid is null or p_organisation_id is null or not private.expense_is_finance(p_organisation_id) then
    raise exception 'Only an owner or Finance undoes a claim recorded as paid outside payroll.'
      using errcode = '42501';
  end if;
  v_claim := private.expense_locked(p_organisation_id, p_claim_id);
  if private.expense_is_own(p_organisation_id, v_claim.worker_id) then
    raise exception 'This is your own claim. Someone else decides it.' using errcode = 'MLEX7';
  end if;
  if private.expense_status(v_claim) <> 'paid_outside' then
    raise exception 'Only a claim recorded as paid outside payroll can be undone.' using errcode = 'MLEX6';
  end if;
  v_reason := private.cost_plain_text(p_reason, 3, 300,
    'Say why in 3 to 300 characters of plain text, without web addresses or personal numbers.');
  perform private.expense_line(v_claim, 'outside_undo', 'paid_outside_undone', v_uid, v_reason, null);
  perform private.expense_notice(v_claim, 'Your expense claim is waiting to be paid with salary again');
  return jsonb_build_object('status', 'approved');
end;
$$;

create function public.unmark_expense_paid_outside(p_organisation_id uuid, p_claim_id uuid, p_reason text)
returns jsonb language sql volatile set search_path = ''
as $$ select private.unmark_expense_paid_outside(p_organisation_id, p_claim_id, p_reason) $$;

revoke all on function private.unmark_expense_paid_outside(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.unmark_expense_paid_outside(uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function private.unmark_expense_paid_outside(uuid, uuid, text) to authenticated;
grant execute on function public.unmark_expense_paid_outside(uuid, uuid, text) to authenticated;

-- Security review low: "left off payroll" is told only to a role that sees Payroll.
do $patch$
declare
  v_def text := pg_catalog.pg_get_functiondef((
    select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname = 'expense_claims_list'));
  v_old constant text := E'            when (\n              select e.excluded from public.worker_pay_exclusions e';
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'expense_claims_list: expected the left-off branch exactly once';
  end if;
  execute replace(v_def, v_old,
    E'            when not private.member_area_hidden(p_organisation_id, private.session_uid(), ''payroll'') and (\n              select e.excluded from public.worker_pay_exclusions e');
end;
$patch$;
