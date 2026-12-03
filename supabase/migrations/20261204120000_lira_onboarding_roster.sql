-- Slice L2.5 (docs/LIRA.md, owner decisions 1 to 3): Lira's CSV onboarding, bulk people and
-- mapping, and roster copy and publish cards.
--
-- Every L2.5 card runs the screen's own spec and database functions as the signed-in person; no
-- new table is needed. One rule changes in the database:
--
-- Decision 1: "Bank-detail changes in an import still need the second approver (rule 10)." The
-- owner's first import before setup is finished normally saves bank details straight to the new
-- workers (owner decision 20, slice 1.11, private.import_single_approver). An import confirmed
-- from a Lira card never takes that path: whenever the request carries the Lira card header
-- (x-metalira-lira-card, slice L2.2) with any value, import_single_approver says no, so
-- commit_import_batch sends every row's bank details to Bank-detail approvals as a
-- `not_checked` request for a second approver. It fails closed: an expired, finished or made-up
-- token says no too, and so does a header that can't be read. A browser sending the header
-- itself only makes its own import stricter. The People import screen is unchanged.
--
-- As in 20261117180000_pin_lockout_staff_id.sql, plus the Lira card check first.

create or replace function private.import_single_approver(p_organisation_id uuid, p_batch_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_completed timestamptz;
  v_found boolean;
  v_card text;
begin
  if auth.uid() is null or not private.has_role(p_organisation_id, array['owner']) then
    return false;
  end if;
  -- L2.5: never for a change a Lira card confirmed. Fail closed: any card header at all (armed,
  -- expired, finished, made up) and a header that can't be read both say no, so the bank
  -- details wait for a second approver. The header can only make this stricter, never looser,
  -- so whether the card is still armed doesn't matter here.
  begin
    v_card := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-metalira-lira-card';
  exception when others then
    return false;
  end;
  if v_card is not null then
    return false;
  end if;
  select o.setup_completed_at, true into v_completed, v_found
  from public.organisations o
  where o.id = p_organisation_id
  for update;
  return coalesce(v_found, false)
    and v_completed is null
    and not exists (
      select 1
      from public.audit_log a
      where a.organisation_id = p_organisation_id
        and a.action = 'people.bank_details_single_approver'
        and (a.after ->> 'batch_id')::uuid is distinct from p_batch_id
    );
end;
$$;

comment on function private.import_single_approver(uuid, uuid) is
  'Whether this commit may save new workers'' bank details without a second approver: the owner''s first import before setup is finished, never one confirmed from a Lira card (slice L2.5, decision 1).';

revoke all on function private.import_single_approver(uuid, uuid) from public, anon;
grant execute on function private.import_single_approver(uuid, uuid) to authenticated;
