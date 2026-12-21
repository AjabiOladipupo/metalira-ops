-- Slice 11.7: "Get ready to bill" and "Get ready for payroll" on Home (owner, 21 Dec 2026;
-- docs/PHASE_11.md "11.7"). Home gets two more checklists beside 11.5's setup checklist, and a
-- person may hide each one for good. 11.5's dismissal table holds one row for each person and
-- company, so it can't hold a second checklist; this migration gives each row a checklist key.
-- No new table. Every object here is new or restated; no migration in production is edited.
--
-- 1. public.setup_checklist_dismissals.checklist_key: 'setup' (11.5, every row that exists), 'bill'
--    or 'payroll'. One row for each person, company and checklist (the unique constraint now
--    includes the key). Still insert-only (MLSQ7), still read only by the person who made the row.
-- 2. The restrictive read policy now follows the key: the setup checklist is a Settings row as
--    before, "bill" is an Invoices row and "payroll" a Payroll row, so a custom role that hides
--    that part of the app doesn't read its own dismissal of a checklist it never sees. The
--    policy is three constant branches, so it runs once for a statement, not once for a row.
-- 3. private.dismiss_setup_checklist(org): restated with the new conflict target; otherwise as
--    11.5 made it (owners, super admins and admins; Settings shown; never through Lira).
-- 4. dismiss_company_checklist(org, key): hides 'bill' (owner, super admin, admin, Finance;
--    Invoices shown) or 'payroll' (owner, super admin, HR; Payroll shown) for the
--    signed-in person, once. Any other key is refused (22023). Never through Lira (MLSQ0); a role
--    that doesn't use that checklist gets MLSQA.
--
-- Refusals: MLSQA not a role that uses that checklist. MLSQ0, MLSQ7 and MLAR1 as in 11.5.

-- ---------------------------------------------------------------------------------------------
-- 1. The checklist key
-- ---------------------------------------------------------------------------------------------

alter table public.setup_checklist_dismissals
  add column checklist_key text not null default 'setup'
    constraint setup_checklist_dismissals_key_value
      check (checklist_key in ('setup', 'bill', 'payroll'));

alter table public.setup_checklist_dismissals
  drop constraint setup_checklist_dismissals_org_user_key;
alter table public.setup_checklist_dismissals
  add constraint setup_checklist_dismissals_org_user_checklist_key
    unique (organisation_id, user_id, checklist_key);

comment on table public.setup_checklist_dismissals is
  'Home''s "Hide this checklist" (slices 11.5 and 11.7): one row for each person, company and checklist (setup, bill or payroll), insert-only. A person reads only their own rows. Written only by dismiss_setup_checklist and dismiss_company_checklist.';
comment on column public.setup_checklist_dismissals.checklist_key is
  'Which Home checklist was hidden: setup (11.5), bill or payroll (11.7).';

-- ---------------------------------------------------------------------------------------------
-- 2. The read policy follows the key
-- ---------------------------------------------------------------------------------------------

-- Three constant branches, one for each key, each an uncorrelated subquery, so the hidden-parts
-- lookup runs once for the statement and not once for each row (security review L3).
drop policy setup_checklist_dismissals_area on public.setup_checklist_dismissals;
create policy setup_checklist_dismissals_area on public.setup_checklist_dismissals as restrictive
  for select to authenticated
  using (
    (checklist_key = 'setup'
      and organisation_id not in (select private.hidden_all_area_org_ids(array['settings'])))
    or (checklist_key = 'bill'
      and organisation_id not in (select private.hidden_all_area_org_ids(array['invoices'])))
    or (checklist_key = 'payroll'
      and organisation_id not in (select private.hidden_all_area_org_ids(array['payroll'])))
  );

-- The CR.4 register row (private.area_tables) stays '{settings}': the data export reads its first
-- area, and the hand-written policy above is the rule for who reads which key. The policy's
-- comment says so for the next reader (security review L2).
comment on policy setup_checklist_dismissals_area on public.setup_checklist_dismissals is
  'CR.4 read guard, one branch for each key: setup follows Settings, bill follows Invoices, payroll follows Payroll. The private.area_tables row stays {settings} (the data export reads its first area).';

-- ---------------------------------------------------------------------------------------------
-- 3. dismiss_setup_checklist, with the new conflict target
-- ---------------------------------------------------------------------------------------------

create or replace function private.dismiss_setup_checklist(p_organisation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_row public.setup_checklist_dismissals%rowtype;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'The setup checklist is hidden on screen, not through Lira.'
      using errcode = 'MLSQ0';
  end if;
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin']) then
    raise exception 'Only an owner, a super admin or an admin can hide the setup checklist.'
      using errcode = 'MLSQ1';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');

  insert into public.setup_checklist_dismissals (organisation_id, user_id, checklist_key)
  values (p_organisation_id, v_uid, 'setup')
  on conflict (organisation_id, user_id, checklist_key) do nothing
  returning * into v_row;

  return jsonb_build_object('dismissed', true, 'already', v_row.id is null);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. dismiss_company_checklist
-- ---------------------------------------------------------------------------------------------

create function private.dismiss_company_checklist(p_organisation_id uuid, p_checklist_key text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_roles text[];
  v_area text;
  v_row public.setup_checklist_dismissals%rowtype;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'The Home checklists are hidden on screen, not through Lira.'
      using errcode = 'MLSQ0';
  end if;
  if p_checklist_key = 'bill' then
    v_roles := array['owner', 'admin', 'finance'];
    v_area := 'invoices';
  elsif p_checklist_key = 'payroll' then
    v_roles := array['owner', 'hr'];
    v_area := 'payroll';
  else
    raise exception 'That is not a checklist that can be hidden this way.'
      using errcode = '22023';
  end if;
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, v_roles) then
    raise exception 'Only the people who use this checklist can hide it.'
      using errcode = 'MLSQA';
  end if;
  perform private.assert_area_visible(p_organisation_id, v_area);

  insert into public.setup_checklist_dismissals (organisation_id, user_id, checklist_key)
  values (p_organisation_id, v_uid, p_checklist_key)
  on conflict (organisation_id, user_id, checklist_key) do nothing
  returning * into v_row;

  return jsonb_build_object('dismissed', true, 'already', v_row.id is null);
end;
$$;

revoke all on function private.dismiss_company_checklist(uuid, text) from public, anon;
grant execute on function private.dismiss_company_checklist(uuid, text) to authenticated;

create function public.dismiss_company_checklist(p_organisation_id uuid, p_checklist_key text)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.dismiss_company_checklist(p_organisation_id, p_checklist_key)
$$;

revoke all on function public.dismiss_company_checklist(uuid, text) from public, anon;
grant execute on function public.dismiss_company_checklist(uuid, text) to authenticated;
