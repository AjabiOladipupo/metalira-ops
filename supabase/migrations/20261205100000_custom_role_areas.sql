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
--   - the check that keeps a payroll run an approver or releaser (MLCU5, from CR.3:
--     private.runs_without_approver) counts only approvers who see payroll, so hiding payroll
--     from a role is refused when it would leave a run with no one but its preparers.
-- The solo company-bank path (private.company_bank_approver_count, solo_bank_change_blocker) is
-- unchanged: a finance member with payroll hidden still counts there.
--
-- Every other area is enforced in the database too (security review H1): private.area_tables
-- maps each area's tables to their read and write areas, and each gets the statement-level write
-- guard (private.area_write_guard, MLAR1) and a restrictive select policy (<table>_area); the
-- require_* helpers and definer wrappers check their area before any lookup. Shared tables
-- (punches, shifts, timesheets, Work Units, posts, the leave ledger) are guarded through the
-- functions that write them. A submit nobody else could approve because roles hide Payroll is
-- refused (MLAR2). The app checks too (pages, the sidebar, every mutate() spec, routes);
-- see docs/ROLES.md "What CR.4 built".
--
-- create_custom_role and update_custom_role take p_areas (null: every area on create, unchanged
-- on update). Lira never manages roles: both still refuse a Lira card request. Every change is
-- audited by custom_roles_audit.
--
-- Error codes: MLAR1 the area is hidden for the caller's role; MLAR2 nobody else could approve
-- a submitted run because their roles hide Payroll; MLCU8 a role must show at least one area, or
-- an unknown area; MLCU4 (CR.3) also covers showing Payroll on a role holding Finance.

-- ---------------------------------------------------------------------------------------------
-- 1. custom_roles.areas: every area for roles made before CR.4, at least one from now on
-- ---------------------------------------------------------------------------------------------

-- The per-row audit trigger is off for the backfill; one summary row per company records it
-- instead (money re-review L2), with no actor (a migration, as the system).
alter table public.custom_roles disable trigger custom_roles_audit;
with changed as (
  update public.custom_roles
  set areas = private.app_areas()
  where cardinality(areas) = 0
  returning organisation_id, id
)
insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after,
  reason)
select c.organisation_id, null, 'custom_roles.areas_backfilled', 'custom_roles', null,
  jsonb_build_object('areas', '[]'::jsonb),
  jsonb_build_object('role_ids', jsonb_agg(c.id order by c.id),
    'areas', to_jsonb(private.app_areas())),
  'Roles made before areas show every part of the app (CR.4)'
from changed c
group by c.organisation_id;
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

-- Refuses the signed-in member when their role shows none of p_areas in the company (MLAR1).
-- One area is the usual case; a few name the parts that share a check (a roster is changed from
-- Roster and from My team).
create function private.assert_any_area_visible(p_organisation_id uuid, p_areas text[])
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

-- True when the signed-in member's role hides p_area in the company. For reads that leave rows
-- out rather than refuse (payout_match_candidates).
create function private.area_hidden_for_me(p_organisation_id uuid, p_area text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    private.member_area_hidden(
      p_organisation_id, coalesce(private.session_uid(), auth.uid()), p_area),
    false)
$$;

revoke all on function private.assert_any_area_visible(uuid, text[]) from public, anon;
revoke all on function private.area_hidden_for_me(uuid, text) from public, anon;
grant execute on function private.assert_any_area_visible(uuid, text[]) to authenticated, service_role;
grant execute on function private.area_hidden_for_me(uuid, text) to authenticated, service_role;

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
    raise exception 'choose areas from the list' using errcode = 'MLCU8';
  end if;
  select array_agg(a.x order by a.ord) into v_clean
  from unnest(v_all) with ordinality as a(x, ord)
  where a.x = any (p_areas);
  if v_clean is null or cardinality(v_clean) = 0 then
    raise exception 'A role shows at least one part of the app.' using errcode = 'MLCU8';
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

-- private.runs_without_approver (the MLCU5 guard of role edits, role changes and removals) and
-- private.payroll_run_notice_approvers (who hears a run waits) both read
-- private.payroll_approver_confirmed, so they count only approvers who see payroll from here.

-- The areas a row of a split table needs to be written (security re-review M2): a client's site
-- is Clients, or People, whose imports add a client's new sites as they add clients and projects
-- (money fix check M; imports never add offices); an office is Settings. A checkpoint is Clients
-- or Settings by its site's kind; one whose site is gone (a cascade) needs either. Any other
-- table: its mapped write areas.
create function private.area_row_write_areas(p_split text, p_default text[], p_row jsonb)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select case p_split
    when 'site_kind' then
      case when p_row ->> 'kind' = 'office' then array['settings']
        else array['clients', 'people'] end
    when 'checkpoint_site_kind' then coalesce(
      (select case when s.kind = 'office' then array['settings'] else array['clients'] end
       from public.sites s
       where s.id = (p_row ->> 'site_id')::uuid),
      array['clients', 'settings'])
    else p_default
  end
$$;

revoke all on function private.area_row_write_areas(text, text[], jsonb)
  from public, anon, authenticated;

-- The write guard: any insert, update or delete on an area's table by a signed-in member whose
-- role shows none of the row's write areas (private.area_tables) in the row's company.
-- Statement-level with transition tables, so a large save checks the caller once, and only
-- scans the rows when the caller holds a custom role somewhere. Requests with no signed-in user
-- (the secret key, cron jobs, migrations, a signed-out cancel link) pass. The member is the
-- trusted session (private.session_uid()) or, failing that, the request's user (auth.uid()), so
-- a session that isn't trusted yet is never let through on a technicality (money review L1).
-- Own rows pass only where the worker app writes them (own_write: leave requests and decisions,
-- bank-detail changes and their lookups, change requests): a manager who is also a worker
-- requests leave, cancels it and changes their bank details whatever their role shows (money
-- re-review M1). Their own worker record, pay rates and site mapping are People's like anyone's
-- (fix check M): an HR role that hides People can't give itself a rise. On an update both the
-- old and the new rows must pass (fix check L1), so a row can't be moved out of an area.
create function private.area_write_guard()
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
  join public.custom_roles c
    on c.organisation_id = m.organisation_id and c.id = m.custom_role_id
  where not (c.areas && x.areas)
    and not coalesce(
      v_own is not null and (x.j ->> v_own)::uuid in (select private.my_worker_ids()), false)
  limit 1;
  if v_hit is not null then
    raise exception 'This part of the app is hidden for your role (%). Ask an owner to show it in Settings, Team.',
      array_to_string(v_hit, ' or ')
      using errcode = 'MLAR1';
  end if;
  return null;
end;
$$;

revoke all on function private.area_write_guard() from public, anon, authenticated;

-- Each area's tables: who may read them (a role that shows any of `read_areas` sees the rows)
-- and who may write them (a role that shows any of `write_areas`), by any path. A table read
-- across the app (a client's name on an invoice, a worker's name on a roster) lists every area
-- whose screens show it; a table written by one part of the app lists that part. Tables left
-- shared on purpose (punches, shifts, shift assignments, timesheet lines, work units, posts,
-- the leave ledger) are guarded through their functions instead: see docs/ROLES.md "What CR.4
-- built".
create table private.area_tables (
  table_name text primary key,
  read_areas text[] not null,
  -- Null: reads only (the table's writers are definer functions of several parts, or notices).
  write_areas text[],
  -- The worker-id column of a worker-app table: a member's own rows as a worker (their leave,
  -- bank details, change requests, inbox) are never hidden or refused by areas (money re-review
  -- M1; docs/ROLES.md default 5: the worker app is unaffected by areas).
  own_column text,
  -- Whether the guard lets a member write their own rows too (only where the worker app writes
  -- them; fix check M). own_column alone keeps their own rows readable.
  own_write boolean not null default false,
  -- Rows whose areas depend on the row: 'site_kind' (a client's site is Clients, an office is
  -- Settings) and 'checkpoint_site_kind' (a checkpoint's site's kind). Their read policies are
  -- written by hand below.
  split text,
  constraint area_tables_known check (
    read_areas <@ private.app_areas() and cardinality(read_areas) >= 1
    and (write_areas is null
      or (write_areas <@ private.app_areas() and cardinality(write_areas) >= 1))
  ),
  constraint area_tables_split check (split in ('site_kind', 'checkpoint_site_kind'))
);

insert into private.area_tables (table_name, read_areas, write_areas, own_column, split) values
  -- Payroll (owner decision: a role that hides payroll can't read or write any of it).
  ('payroll_runs', '{payroll}', '{payroll}', null, null),
  ('payroll_run_decisions', '{payroll}', '{payroll}', null, null),
  ('payroll_run_workers', '{payroll}', '{payroll}', null, null),
  ('payroll_adjustments', '{payroll}', '{payroll}', null, null),
  ('payroll_anomalies', '{payroll}', '{payroll}', null, null),
  ('payroll_approval_checks', '{payroll}', '{payroll}', null, null),
  ('payroll_final_pay_items', '{payroll}', '{payroll}', null, null),
  ('payroll_holiday_pay_rates', '{payroll}', '{payroll}', null, null),
  ('payroll_itf_turnover', '{payroll}', '{payroll}', null, null),
  ('payroll_opening_balances', '{payroll}', '{payroll}', null, null),
  ('payroll_relief_declarations', '{payroll}', '{payroll}', null, null),
  ('payroll_relief_proofs', '{payroll}', '{payroll}', null, null),
  ('payroll_relief_verifications', '{payroll}', '{payroll}', null, null),
  ('payslips', '{payroll}', '{payroll}', null, null),
  ('payslip_lines', '{payroll}', '{payroll}', null, null),
  ('payslip_snapshots', '{payroll}', '{payroll}', null, null),
  ('payslip_sources', '{payroll}', '{payroll}', null, null),
  ('payslip_documents', '{payroll}', '{payroll}', null, null),
  ('payout_batches', '{payroll}', '{payroll}', null, null),
  ('payout_supplements', '{payroll}', '{payroll}', null, null),
  -- Paying payslips needs Payroll as well as Collections (money review H1): matching a payroll
  -- debit, marking pay paid outside the file and reversing either write these.
  ('payout_items', '{payroll}', '{payroll}', null, null),
  ('payout_supplement_items', '{payroll}', '{payroll}', null, null),
  ('payout_item_matches', '{payroll}', '{payroll}', null, null),
  ('statutory_payment_resolutions', '{payroll}', '{payroll}', null, null),
  ('statutory_payments', '{payroll}', '{payroll}', null, null),
  ('statutory_receipts', '{payroll}', '{payroll}', null, null),
  ('statutory_remittance_voids', '{payroll}', '{payroll}', null, null),
  ('statutory_remittances', '{payroll}', '{payroll}', null, null),
  -- Tax rule sets are Settings > Payroll rules, which needs both parts to open. The payroll run
  -- reads them, so a role that hides Payroll neither reads nor writes them, and the rules writer
  -- also needs Settings (private.require_payroll_rules_writer).
  ('tax_rule_sets', '{payroll}', '{payroll}', null, null),
  -- Clients.
  ('clients', '{clients,roster,attendance,timesheets,people,projects,unbilled,invoices,collections,revenue}', '{clients,people}', null, null),
  ('client_contacts', '{clients,invoices,collections}', '{clients}', null, null),
  ('contracts', '{clients,roster,timesheets,projects,unbilled,invoices,revenue}', '{clients}', null, null),
  ('contract_sites', '{clients,roster,timesheets,projects,unbilled,invoices,revenue}', '{clients}', null, null),
  ('contract_changes', '{clients,roster}', '{clients}', null, null),
  ('contract_documents', '{clients}', '{clients}', null, null),
  ('rate_cards', '{clients,unbilled,invoices,revenue}', '{clients}', null, null),
  ('rate_card_lines', '{clients,unbilled,invoices,revenue}', '{clients}', null, null),
  -- Invoices (drafting from unbilled work is part of Invoices; there is no quotes table yet).
  ('invoices', '{invoices,collections,unbilled,clients,projects,revenue}', '{invoices}', null, null),
  ('invoice_lines', '{invoices,collections,unbilled,revenue}', '{invoices}', null, null),
  ('invoice_line_sources', '{invoices,collections,unbilled,revenue}', '{invoices,collections}', null, null),
  ('invoice_documents', '{invoices,collections}', '{invoices,collections}', null, null),
  ('invoice_sends', '{invoices,collections}', '{invoices,collections}', null, null),
  ('credit_notes', '{invoices,collections,revenue}', '{collections}', null, null),
  ('credit_note_lines', '{invoices,collections,revenue}', '{collections}', null, null),
  ('credit_note_documents', '{invoices,collections}', '{collections}', null, null),
  -- Collections.
  ('payments', '{collections,invoices,revenue}', '{collections}', null, null),
  ('payment_allocations', '{collections,invoices,revenue}', '{collections}', null, null),
  ('bank_statement_imports', '{collections}', '{collections}', null, null),
  ('bank_statement_lines', '{collections}', '{collections}', null, null),
  ('match_proposals', '{collections}', '{collections}', null, null),
  ('statement_formats', '{collections}', '{collections}', null, null),
  ('receipts', '{collections,invoices}', '{collections}', null, null),
  ('receipt_lines', '{collections,invoices}', '{collections}', null, null),
  ('receipt_documents', '{collections,invoices}', '{collections}', null, null),
  ('receipt_cancellations', '{collections,invoices}', '{collections}', null, null),
  ('wht_credit_notes', '{collections,invoices}', '{collections}', null, null),
  ('wht_credit_note_items', '{collections,invoices}', '{collections}', null, null),
  ('wht_credit_note_voids', '{collections,invoices}', '{collections}', null, null),
  ('client_credit_entries', '{collections,invoices}', '{collections}', null, null),
  ('client_credit_refunds', '{collections,invoices}', '{collections}', null, null),
  ('credit_refund_matches', '{collections}', '{collections}', null, null),
  ('reminder_pauses', '{collections,invoices}', '{collections}', null, null),
  -- Leave (the ledger is shared: balances are topped up when any screen reads them).
  ('leave_requests', '{leave,team,roster,timesheets,people,payroll}', '{leave,team}', 'worker_id', null),
  ('leave_decisions', '{leave,team}', '{leave,team}', 'worker_id', null),
  ('leave_request_pay', '{leave,team,payroll}', '{leave,team}', null, null),
  ('leave_entitlements', '{leave,settings,people}', '{leave,settings}', null, null),
  -- People.
  ('workers', '{people,roster,attendance,timesheets,team,leave,payroll,projects,unbilled,revenue}', '{people}', 'id', null),
  ('pay_rates', '{people,payroll}', '{people}', 'worker_id', null),
  ('bank_detail_changes', '{people}', '{people}', 'worker_id', null),
  ('import_batches', '{people}', '{people}', null, null),
  ('import_rows', '{people}', '{people}', null, null),
  ('worker_invites', '{people,team}', '{people}', 'worker_id', null),
  ('onboarding_invites', '{people}', '{people}', 'worker_id', null),
  ('bank_account_lookups', '{people,settings}', '{people,settings}', 'worker_id', null),
  -- Settings.
  ('organisation_bank_accounts', '{settings,invoices,collections}', '{settings}', null, null),
  ('billing_settings', '{settings,invoices,collections}', '{settings}', null, null),
  ('leave_types', '{settings,leave,people,team}', '{settings,leave}', null, null),
  -- Written through the Data API too (security re-review M2).
  -- Sites: a client's site is Clients, an office is Settings (the guard splits by kind; the read
  -- policies are below).
  ('sites', '{clients,settings}', '{clients,people,settings}', null, 'site_kind'),
  ('site_checkpoints', '{clients,settings}', '{clients,settings}', null, 'checkpoint_site_kind'),
  ('worker_assignments', '{people,roster,attendance,timesheets,team,leave,payroll,projects,unbilled,revenue}', '{people}', 'worker_id', null),
  ('worker_change_requests', '{people}', '{people}', 'worker_id', null),
  ('staff_id_corrections', '{people}', '{people}', null, null),
  -- Departments are set up in Settings > Departments and created by People's imports.
  ('departments', '{people,team,roster,attendance,timesheets,leave,payroll,settings}', '{people,settings}', null, null),
  -- Projects are created by People's imports today.
  ('projects', '{projects,unbilled,invoices,revenue,timesheets,roster,clients,people}', '{projects,people}', null, null),
  -- Reads only. Staff queries are People (and My team, where a line manager raises them);
  -- another worker's inbox is People; a member's own queries and inbox stay visible.
  ('staff_queries', '{people,team}', null, 'worker_id', null),
  ('inbox_items', '{people}', null, 'worker_id', null);

update private.area_tables
set own_write = true
where table_name in ('leave_requests', 'leave_decisions', 'bank_detail_changes',
  'worker_change_requests', 'bank_account_lookups');

revoke all on table private.area_tables from public, anon, authenticated;

-- The companies where the signed-in member's custom role shows NONE of p_areas. For policies on
-- a table several parts read: `organisation_id not in (select private.hidden_all_area_org_ids(
-- array['clients', 'invoices']))`, run once per statement.
create function private.hidden_all_area_org_ids(p_areas text[])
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
    and not (r.areas && p_areas)
$$;

revoke all on function private.hidden_all_area_org_ids(text[]) from public, anon;
grant execute on function private.hidden_all_area_org_ids(text[]) to authenticated, service_role;

do $$
declare
  t record;
  v_reads text;
  v_hidden text;
begin
  for t in select * from private.area_tables order by table_name loop
    if t.write_areas is not null then
      execute format(
        'create trigger %I after insert on public.%I referencing new table as new_rows '
        'for each statement execute function private.area_write_guard()',
        t.table_name || '_area_ins', t.table_name);
      execute format(
        'create trigger %I after update on public.%I '
        'referencing old table as old_rows new table as new_rows '
        'for each statement execute function private.area_write_guard()',
        t.table_name || '_area_upd', t.table_name);
      execute format(
        'create trigger %I after delete on public.%I referencing old table as old_rows '
        'for each statement execute function private.area_write_guard()',
        t.table_name || '_area_del', t.table_name);
      execute format('alter table public.%I enable always trigger %I',
        t.table_name, t.table_name || '_area_ins');
      execute format('alter table public.%I enable always trigger %I',
        t.table_name, t.table_name || '_area_upd');
      execute format('alter table public.%I enable always trigger %I',
        t.table_name, t.table_name || '_area_del');
    end if;
    continue when t.split is not null;
    v_reads := (select string_agg(quote_literal(a), ', ') from unnest(t.read_areas) a);
    v_hidden := format('organisation_id not in (select private.%s(array[%s]))',
      case when cardinality(t.read_areas) = 1 then 'hidden_area_org_ids'
        else 'hidden_all_area_org_ids' end,
      v_reads);
    if t.own_column is not null then
      v_hidden := format('%s or %I in (select private.my_worker_ids())', v_hidden, t.own_column);
    end if;
    execute format(
      'create policy %I on public.%I as restrictive for select to authenticated using (%s)',
      t.table_name || '_area', t.table_name, v_hidden);
  end loop;
end;
$$;

-- Sites by kind (security re-review M2): an office is read by the parts that show offices'
-- people and shifts, and by Settings; a client's site by every part but Settings alone.
create policy sites_area on public.sites as restrictive for select to authenticated
  using (
    (kind = 'office'
      and organisation_id not in (select private.hidden_all_area_org_ids(array[
        'settings', 'roster', 'attendance', 'timesheets', 'people', 'team', 'leave',
        'payroll'])))
    or (kind <> 'office'
      and organisation_id not in (select private.hidden_all_area_org_ids(array[
        'roster', 'attendance', 'timesheets', 'people', 'team', 'leave', 'payroll', 'clients',
        'projects', 'unbilled', 'invoices', 'collections', 'revenue'])))
  );

-- A checkpoint is read with its site.
create policy site_checkpoints_area on public.site_checkpoints as restrictive for select
  to authenticated
  using (site_id in (select s.id from public.sites s));

-- The contract documents' files are hidden with their rows (security review H1).
create policy contract_docs_clients_area on storage.objects as restrictive for select
  to authenticated
  using (
    bucket_id <> 'contract-docs'
    or private.contract_doc_org_id(name) not in (
      select private.hidden_area_org_ids(array['clients'])
    )
  );

-- Selfies and crew photos are Timesheets and Live attendance, as their links are (security
-- re-review L1): hidden from a role that shows neither.
create policy punch_photos_area on storage.objects as restrictive for select
  to authenticated
  using (
    bucket_id <> 'punch-photos'
    or exists (
      select 1 from public.punches p
      where p.selfie_path = objects.name
        and p.organisation_id not in (
          select private.hidden_all_area_org_ids(array['timesheets', 'attendance']))
    )
    or exists (
      select 1 from public.crew_punch_batches b
      where b.photo_path = objects.name
        and b.organisation_id not in (
          select private.hidden_all_area_org_ids(array['timesheets', 'attendance']))
    )
  );

-- Removing an import's file is People's.
create policy imports_people_area on storage.objects as restrictive for delete
  to authenticated
  using (
    bucket_id <> 'imports'
    or private.import_file_org_id(name) not in (
      select private.hidden_area_org_ids(array['people'])
    )
  );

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
  -- Lock order (CR.3 re-review L1): membership through user_org_ids (no row lock), then the
  -- per-company lock, then the manager check, which locks the caller's membership for share.
  -- One at a time per company, so the cap holds.
  if p_organisation_id is null or not (p_organisation_id in (select private.user_org_ids())) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('custom_roles:' || p_organisation_id::text, 0));
  perform private.assert_custom_role_manager(p_organisation_id);
  if v_packs && private.custom_role_owner_packs() and not private.is_owner(p_organisation_id) then
    raise exception 'Only an owner can give a role the Admin, HR or Finance area.'
      using errcode = 'MLCU4';
  end if;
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
begin
  -- Lock order (CR.3 review M1, re-review L1): membership through user_org_ids (no row lock),
  -- then the per-company lock, then the manager check (the caller's membership for share), then
  -- the role: assignments (memberships_packs, for share) wait for this edit.
  if p_organisation_id is null or not (p_organisation_id in (select private.user_org_ids())) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  v_before := private.approver_guard_begin(p_organisation_id);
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
  -- Showing Payroll again on a role holding Finance gives its holders payroll approval back, so
  -- it is owner-only like adding Finance (security review M2).
  if 'payroll' = any (v_areas) and not ('payroll' = any (r.areas))
    and 'finance' = any (v_packs) and not private.is_owner(p_organisation_id) then
    raise exception 'Only an owner can show Payroll on a role that holds Finance.'
      using errcode = 'MLCU4';
  end if;
  if v_name = r.name and v_packs = r.packs and v_areas = r.areas then
    return;
  end if;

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
  -- Hiding Payroll takes approvers away as taking Finance does (payroll_approver_confirmed).
  perform private.approver_guard_end(p_organisation_id, v_before);
  -- Payroll shown again on a role that already held Finance: the owners hear of it as of a
  -- Finance grant, one notice per holder (a Finance pack added by this edit has its own notice
  -- from the membership trigger).
  if 'payroll' = any (v_areas) and not ('payroll' = any (r.areas))
    and 'finance' = any (v_packs) and 'finance' = any (r.packs) then
    insert into public.role_grant_notices
      (organisation_id, member_user_id, pack, actor_id, needs_payroll_confirmation)
    select m.organisation_id, m.user_id, 'finance', auth.uid(),
      m.payroll_approver_confirmed_at is null
    from public.memberships m
    where m.organisation_id = p_organisation_id and m.custom_role_id = r.id;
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

-- ---------------------------------------------------------------------------------------------
-- 5. Every area's checks (security review H1, H2): the shared role checks name their area
-- ---------------------------------------------------------------------------------------------

-- Was its last definition: plus the area (CR.4 review H1).
create or replace function private.require_billing_settings_writer(p_organisation_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance']) then
    raise exception 'Only an owner or Finance can change billing settings.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['settings']);
end;
$function$;

-- Was its last definition: plus the area (CR.4 review H1).
create or replace function private.require_credit_editor(p_organisation_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance']) then
    raise exception 'Only the owner or Finance can credit invoices or record refunds.'
      using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['collections']);
  return v_uid;
end;
$function$;

-- Was its last definition: plus the area (CR.4 review H1).
create or replace function private.require_job_role(p_organisation_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t record jobs.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['clients']);
  return v_uid;
end;
$function$;

-- Was its last definition: plus the area (CR.4 review H1).
create or replace function private.require_leave_setup_role(p_organisation_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'hr']) then
    raise exception 'Only an owner, an admin or HR can change leave settings.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['settings', 'leave']);
end;
$function$;

-- Was its last definition: plus the area (CR.4 review H1).
create or replace function private.require_live_change_role(p_organisation_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    raise exception 'Your role can''t change live contracts.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['clients']);
end;
$function$;

-- Was its last definition: plus the area (CR.4 review H1).
create or replace function private.require_office_post_role(p_organisation_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'hr']) then
    raise exception 'Your role can''t change office posts.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['settings']);
end;
$function$;

-- Was its last definition: plus the area (CR.4 review H1).
create or replace function private.require_payment_editor(p_organisation_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance']) then
    raise exception 'Only the owner or Finance can confirm payments.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['collections']);
  return v_uid;
end;
$function$;

-- Was its last definition: plus the area (CR.4 review H1).
create or replace function private.require_payroll_reader(p_organisation_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if coalesce(auth.role(), '') = 'service_role' and auth.uid() is null then
    return;
  end if;
  if p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr', 'finance']) then
    raise exception 'Only the owner, HR or finance can read payroll.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['payroll']);
end;
$function$;

-- Was its last definition: plus the area (CR.4 review H1).
create or replace function private.require_payroll_rules_writer(p_organisation_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner or HR can change the payroll rules.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['payroll']);
  perform private.assert_any_area_visible(p_organisation_id, array['settings']);
end;
$function$;

-- Was its last definition: plus the area (CR.4 review H1).
create or replace function private.require_payroll_tax_writer(p_organisation_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner or HR can change payroll tax records.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['payroll']);
  return v_uid;
end;
$function$;

-- Was its last definition: plus the area (CR.4 review H1).
create or replace function private.require_remittance_recorder(p_organisation_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr', 'finance']) then
    raise exception 'Only an owner, HR or Finance can record remittances.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['payroll']);
  return v_uid;
end;
$function$;

-- Was its last definition: plus the area (CR.4 review H1).
create or replace function private.require_roster_role(p_organisation_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    raise exception 'Your role can''t change rosters.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['roster', 'team']);
end;
$function$;

-- Was its last definition: plus the area (CR.4 review H1).
create or replace function private.require_site_roster_role(p_organisation_id uuid, p_site_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_kind text;
  v_scope text;
begin
  if private.session_uid() is null or p_organisation_id is null or not (
    private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'hr'])
    or private.is_line_manager_in(p_organisation_id)
  ) then
    raise exception 'Your role can''t change rosters.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['roster', 'team']);
  select s.kind into v_kind
  from public.sites s
  where s.id = p_site_id and s.organisation_id = p_organisation_id;
  if v_kind is null then
    raise exception 'That site wasn''t found.' using errcode = 'P0002';
  end if;
  v_scope := private.roster_site_scope(p_organisation_id, p_site_id);
  if v_scope is null then
    if v_kind = 'office' then
      raise exception 'You can change only your team''s office rosters. Ask HR.' using errcode = '42501';
    end if;
    if private.has_role(p_organisation_id, array['hr']) then
      raise exception 'HR changes office rosters only. Ask ops about a client''s site.'
        using errcode = '42501';
    end if;
    raise exception 'Copying and publishing a client''s roster is for ops. Ask your operations manager.'
      using errcode = '42501';
  end if;
  return v_scope;
end;
$function$;

-- Was its last definition: plus the area (CR.4 review H1).
create or replace function private.require_statement_editor(p_organisation_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance']) then
    raise exception 'Only the owner or Finance can import bank statements.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['collections']);
  return v_uid;
end;
$function$;


-- ---------------------------------------------------------------------------------------------
-- 6. Payroll reads and payout matching that check roles inline (security review H2, money H1)
-- ---------------------------------------------------------------------------------------------

-- A payslip's PDF: a member opening their own payslip (they are a worker here too) is never
-- asked for the payroll area; anyone else is.
create function private.assert_payslip_area(p_organisation_id uuid, p_payslip_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.payslips p
    where p.organisation_id = p_organisation_id and p.id = p_payslip_id
      and p.worker_id in (select private.my_worker_ids())
  ) then
    return;
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['payroll']);
end;
$$;

revoke all on function private.assert_payslip_area(uuid, uuid) from public, anon;
grant execute on function private.assert_payslip_area(uuid, uuid) to authenticated;

create or replace function public.open_payslip_document(p_organisation_id uuid, p_payslip_id uuid)
returns jsonb
language sql
set search_path = ''
as $$
  select private.assert_payslip_area(p_organisation_id, p_payslip_id);
  select private.open_payslip_document(p_organisation_id, p_payslip_id)
$$;

create or replace function public.payout_file_downloads(p_organisation_id uuid, p_run_id uuid)
returns table(batch_id uuid, actor_id uuid, downloaded_at timestamp with time zone)
language sql
stable
set search_path = ''
as $$
  select private.assert_any_area_visible(p_organisation_id, array['payroll']);
  select * from private.payout_file_downloads(p_organisation_id, p_run_id)
$$;

create or replace function public.payout_supplement_downloads(p_organisation_id uuid, p_run_id uuid)
returns table(supplement_id uuid, actor_id uuid, downloaded_at timestamp with time zone)
language sql
stable
set search_path = ''
as $$
  select private.assert_any_area_visible(p_organisation_id, array['payroll']);
  select * from private.payout_supplement_downloads(p_organisation_id, p_run_id)
$$;

create or replace function public.payroll_final_pay_prefill(p_organisation_id uuid, p_run_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select private.assert_any_area_visible(p_organisation_id, array['payroll']);
  select private.payroll_final_pay_prefill(p_organisation_id, p_run_id)
$$;

create or replace function public.payroll_instalments_not_carried(p_organisation_id uuid)
returns table(worker_id uuid, series_id uuid, instalment integer, of_count integer,
  amount_kobo text, paid_by_run_id uuid, regular_run_id uuid, at timestamp with time zone)
language sql
stable
set search_path = ''
as $$
  select private.assert_any_area_visible(p_organisation_id, array['payroll']);
  select * from private.payroll_instalments_not_carried(p_organisation_id)
$$;

create or replace function public.statutory_schedule_check(p_organisation_id uuid, p_remittance_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select private.assert_any_area_visible(p_organisation_id, array['payroll']);
  select private.statutory_schedule_check(p_organisation_id, p_remittance_id)
$$;

-- Paying payslips needs Payroll as well as Collections (money review H1): the statement check
-- (private.require_statement_editor) asks for Collections, these ask for Payroll, and the
-- payout tables' write guard refuses the rest.
create or replace function public.confirm_payout_match(p_organisation_id uuid, p_line_id uuid,
  p_basis text, p_target_id uuid, p_reason text)
returns uuid
language sql
set search_path = ''
as $$
  select private.assert_any_area_visible(p_organisation_id, array['payroll']);
  select private.confirm_payout_match(p_organisation_id, p_line_id, p_basis, p_target_id, p_reason)
$$;

create or replace function public.mark_paid_outside_file(p_organisation_id uuid, p_item_id uuid,
  p_reason text, p_line_id uuid default null::uuid, p_paid_on date default null::date)
returns uuid
language sql
set search_path = ''
as $$
  select private.assert_any_area_visible(p_organisation_id, array['payroll']);
  select private.mark_paid_outside_file(p_organisation_id, p_item_id, p_reason, p_line_id, p_paid_on)
$$;

create or replace function public.reverse_payout_match(p_organisation_id uuid, p_group_id uuid,
  p_reason text)
returns uuid
language sql
set search_path = ''
as $$
  select private.assert_any_area_visible(p_organisation_id, array['payroll']);
  select private.reverse_payout_match(p_organisation_id, p_group_id, p_reason)
$$;

-- A member whose role hides Payroll gets no payroll candidates (no names, no amounts) on the
-- statement page; the bank's lines stay theirs to match to invoices.
create or replace function public.payout_match_candidates(p_organisation_id uuid)
returns table(basis text, target_id uuid, file_id uuid, run_id uuid, amount_kobo text,
  made_on date, period_end date, off_cycle boolean, staff_id text, worker_name text,
  item_count integer)
language sql
stable
set search_path = ''
as $$
  select c.*
  from private.payout_match_candidates(p_organisation_id) c
  where not private.area_hidden_for_me(p_organisation_id, 'payroll')
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. Submitting a run nobody else could approve (money review M2)
-- ---------------------------------------------------------------------------------------------

-- A run is submitted only when someone other than the people who prepared or changed it could
-- approve it. Refused (MLAR2) when roles that hide Payroll leave nobody: the message names the
-- owners who can show Payroll again or confirm another Finance member. A company with no second
-- approver at all keeps today's behaviour (it invites one while the run waits).
create function private.payroll_submit_has_approver()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owners text;
begin
  if new.decision <> 'submitted' then
    return new;
  end if;
  if exists (
    select 1 from private.payroll_run_notice_approvers(new.organisation_id, new.run_id) a
    where a.user_id is distinct from new.actor_id
  ) then
    return new;
  end if;
  -- Would anyone approve it but for a role that hides Payroll?
  if not exists (
    select 1
    from public.memberships m
    where m.organisation_id = new.organisation_id
      and m.user_id is distinct from new.actor_id
      and not (m.user_id = any (private.payroll_run_touchers(new.organisation_id, new.run_id)))
      and private.member_area_hidden(new.organisation_id, m.user_id, 'payroll')
      and (
        m.packs && array['owner', 'super_admin']::public.membership_role[]
        or ('finance' = any (m.packs) and m.payroll_approver_confirmed_at is not null)
      )
  ) then
    return new;
  end if;
  select string_agg(coalesce(nullif(btrim(p.full_name), ''), 'an owner'), ', ' order by m.created_at)
  into v_owners
  from public.memberships m
  left join public.profiles p on p.user_id = m.user_id
  where m.organisation_id = new.organisation_id and 'owner' = any (m.packs);
  raise exception 'No one else can approve this run: the Finance members who could approve it have Payroll hidden. Ask % to show Payroll on their role in Settings, Team.',
    coalesce(v_owners, 'an owner')
    using errcode = 'MLAR2';
end;
$$;

revoke all on function private.payroll_submit_has_approver() from public, anon, authenticated;

create trigger payroll_run_decisions_submit_approver
  before insert on public.payroll_run_decisions
  for each row execute function private.payroll_submit_has_approver();
alter table public.payroll_run_decisions enable always trigger payroll_run_decisions_submit_approver;

-- ---------------------------------------------------------------------------------------------
-- 8. CR.3 money re-review: releasing needs someone to make the file, and submits queue behind
--    role changes
-- ---------------------------------------------------------------------------------------------

-- Was 20261205090000 (re-review Low 1). An approved run with no active bank file needs, besides
-- a releaser X, someone other than X who can make the file (an owner or Finance member whose
-- role shows Payroll; a toucher is fine), since X can't release a file they made (MLBFA). With an
-- active file the rule is as before: a releaser who didn't make it. Every approver here counts
-- only when their role shows Payroll (private.payroll_approver_confirmed), as for the notices
-- (private.payroll_run_notice_approvers): both agree with who can actually approve.
create or replace function private.runs_without_approver(p_organisation_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(r.id order by r.id), '{}')
  from public.payroll_runs r
  where r.organisation_id = p_organisation_id
    and r.status in ('review', 'approved')
    and not exists (
      select 1
      from public.memberships m
      where m.organisation_id = p_organisation_id
        and private.payroll_approver_confirmed(p_organisation_id, m.user_id)
        and not (m.user_id = any (private.payroll_run_touchers(p_organisation_id, r.id)))
        and (
          r.status = 'review'
          or exists (
            select 1
            from public.payout_batches b
            where b.organisation_id = p_organisation_id
              and b.run_id = r.id
              and b.status = 'active'
              and b.made_by is distinct from m.user_id
          )
          or (
            not exists (
              select 1
              from public.payout_batches b
              where b.organisation_id = p_organisation_id
                and b.run_id = r.id
                and b.status = 'active'
            )
            and exists (
              select 1
              from public.memberships y
              where y.organisation_id = p_organisation_id
                and y.user_id <> m.user_id
                and y.packs && array['owner', 'finance']::public.membership_role[]
                and not private.member_area_hidden(p_organisation_id, y.user_id, 'payroll')
            )
          )
        )
    )
$$;

revoke all on function private.runs_without_approver(uuid) from public, anon, authenticated;

-- The per-company role lock for a member of the company (re-review Low 2): a submit waits for a
-- role edit, change or removal in flight, so its "someone else can approve" check
-- (payroll_run_decisions_submit_approver) and their approver guard run one after the other.
create function private.lock_custom_roles(p_organisation_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_organisation_id is null or not (p_organisation_id in (select private.user_org_ids())) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('custom_roles:' || p_organisation_id::text, 0));
end;
$$;

revoke all on function private.lock_custom_roles(uuid) from public, anon;
grant execute on function private.lock_custom_roles(uuid) to authenticated;

create or replace function public.submit_payroll_run(p_organisation_id uuid, p_run_id uuid)
returns uuid
language sql
set search_path = ''
as $$
  select private.lock_custom_roles(p_organisation_id);
  select private.submit_payroll_run(p_organisation_id, p_run_id)
$$;

-- Invoice drafts and leave decisions name their part too (security review H1): the drafts'
-- tables are guarded by private.area_tables, and these checks refuse before any read.
create or replace function public.discard_invoice_draft(p_organisation_id uuid,
  p_invoice_id uuid, p_reason text, p_expected_sha text)
returns jsonb
language sql
set search_path = ''
as $$
  select private.assert_any_area_visible(p_organisation_id, array['invoices']);
  select private.discard_invoice_draft(p_organisation_id, p_invoice_id, p_reason, p_expected_sha)
$$;

create or replace function public.decide_leave_hr(p_organisation_id uuid, p_request_id uuid,
  p_decision text, p_note text default null::text, p_certificate_seen boolean default false,
  p_dry_run boolean default false)
returns jsonb
language sql
set search_path = ''
as $$
  select private.assert_any_area_visible(p_organisation_id, array['leave', 'team']);
  select private.decide_leave_hr(p_organisation_id, p_request_id, p_decision, p_note,
    p_certificate_seen, p_dry_run)
$$;

create or replace function public.decide_leave_line_manager(p_organisation_id uuid,
  p_request_id uuid, p_decision text, p_note text default null::text,
  p_certificate_seen boolean default false)
returns jsonb
language sql
set search_path = ''
as $$
  select private.assert_any_area_visible(p_organisation_id, array['leave', 'team']);
  select private.decide_leave_line_manager(p_organisation_id, p_request_id, p_decision, p_note,
    p_certificate_seen)
$$;

-- Bulk people changes are part of People.
create or replace function public.bulk_set_department(p_organisation_id uuid,
  p_worker_ids uuid[], p_department_id uuid)
returns jsonb
language sql
set search_path = ''
as $$
  select private.assert_any_area_visible(p_organisation_id, array['people']);
  select private.bulk_set_department(p_organisation_id, p_worker_ids, p_department_id)
$$;

-- ---------------------------------------------------------------------------------------------
-- 9. Security and money re-reviews
-- ---------------------------------------------------------------------------------------------

-- Security re-review M1 and fix check L2: moving someone from a role that hides the part their
-- pack approves in to one that shows it, keeping the pack, gives back that approval: Finance with
-- Payroll (payroll approval), HR with People (worker bank-detail approval). It is treated as
-- gaining the pack: the confirmation is cleared unless an owner made the move, and the owners get
-- the grant notice.
create function private.membership_approver_area_shown(p_old_role uuid, p_new_role uuid,
  p_old_packs public.membership_role[], p_new_packs public.membership_role[],
  p_pack public.membership_role)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with gate as (
    select case p_pack when 'finance' then 'payroll' when 'hr' then 'people' end as area
  )
  select coalesce((
    select p_pack = any (p_old_packs) and p_pack = any (p_new_packs)
      and p_old_role is not null
      and p_old_role is distinct from p_new_role
      and exists (
        select 1 from public.custom_roles r
        where r.id = p_old_role and not (g.area = any (r.areas))
      )
      and not exists (
        select 1 from public.custom_roles r
        where r.id = p_new_role and not (g.area = any (r.areas))
      )
    from gate g
    where g.area is not null
  ), false)
$$;

-- Finance with Payroll or HR with People shown by the move.
create function private.membership_payroll_shown(p_old_role uuid, p_new_role uuid,
  p_old_packs public.membership_role[], p_new_packs public.membership_role[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.membership_approver_area_shown(p_old_role, p_new_role, p_old_packs,
      p_new_packs, 'finance')
    or private.membership_approver_area_shown(p_old_role, p_new_role, p_old_packs,
      p_new_packs, 'hr')
$$;

-- The membership triggers run as the caller (memberships_payroll_confirm is not a definer), so
-- members and the secret key call them; they answer only whether two given roles hide a part.
revoke all on function private.membership_approver_area_shown(uuid, uuid,
  public.membership_role[], public.membership_role[], public.membership_role) from public, anon;
grant execute on function private.membership_approver_area_shown(uuid, uuid,
  public.membership_role[], public.membership_role[], public.membership_role)
  to authenticated, service_role;
revoke all on function private.membership_payroll_shown(uuid, uuid, public.membership_role[],
  public.membership_role[]) from public, anon;
grant execute on function private.membership_payroll_shown(uuid, uuid, public.membership_role[],
  public.membership_role[]) to authenticated, service_role;

create or replace function private.memberships_payroll_confirm()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_confirmable constant public.membership_role[] := array['hr', 'finance'];
  v_new public.membership_role[] := array(
    select p from unnest(new.packs) p where p = any (v_confirmable) order by p);
  v_old public.membership_role[] := case when tg_op = 'UPDATE' then array(
    select p from unnest(old.packs) p where p = any (v_confirmable) order by p) end;
  -- The request's JWT role (both settings PostgREST may use); null with no request at all.
  v_jwt_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  );
  v_secret boolean := current_user = 'service_role'
    or coalesce(v_jwt_role = 'service_role', false);
  v_actor uuid;
begin
  if v_secret and (
    (tg_op = 'INSERT'
      and (new.payroll_approver_confirmed_at is not null
        or new.payroll_approver_confirmed_by is not null))
    or (tg_op = 'UPDATE'
      and (new.payroll_approver_confirmed_at, new.payroll_approver_confirmed_by)
        is distinct from (old.payroll_approver_confirmed_at, old.payroll_approver_confirmed_by))
  ) then
    raise exception 'Only an owner confirms HR or Finance access, in the app.'
      using errcode = '42501';
  end if;

  if cardinality(v_new) = 0 then
    new.payroll_approver_confirmed_at := null;
    new.payroll_approver_confirmed_by := null;
    return new;
  end if;
  -- No hr or finance gained (the same, or some taken away; another pack may have changed): keep
  -- it. Only a gain asks who gave it (re-review L-1).
  -- CR.4 (security re-review M1, fix check L2): a move from a role that hides Payroll to one
  -- that shows it keeping Finance, or that hides People to one that shows it keeping HR, is a
  -- gain of the pack's approvals: it asks who gave it, like a new pack.
  if tg_op = 'UPDATE' and v_new <@ v_old
    and not private.membership_payroll_shown(old.custom_role_id, new.custom_role_id, old.packs,
      new.packs) then
    return new;
  end if;
  -- CR.3 review L3: a custom role's pack edit (the same role before and after) never confirms a
  -- holder who held hr or finance unconfirmed before it; they still wait for an owner.
  if tg_op = 'UPDATE' and new.role = old.role
    and new.custom_role_id is not distinct from old.custom_role_id
    and cardinality(v_old) > 0 and old.payroll_approver_confirmed_at is null then
    new.payroll_approver_confirmed_at := null;
    new.payroll_approver_confirmed_by := null;
    return new;
  end if;

  if v_secret then
    v_actor := null;
  elsif tg_op = 'INSERT' then
    v_actor := coalesce(new.created_by, private.session_uid());
  else
    v_actor := private.session_uid();
  end if;

  if v_actor is null then
    if not v_secret and v_jwt_role is null and auth.uid() is null
      and session_user = (
        select pg_catalog.pg_get_userbyid(c.relowner)
        from pg_catalog.pg_class c
        where c.oid = 'public.memberships'::regclass
      ) then
      -- A migration or test setup, connected as the table owner with no request.
      new.payroll_approver_confirmed_at := now();
    else
      new.payroll_approver_confirmed_at := null;
    end if;
    new.payroll_approver_confirmed_by := null;
  elsif tg_op = 'INSERT' and new.role = 'custom'
    and private.invite_role_gained_confirmable(
      new.organisation_id, new.user_id, new.custom_role_id, new.packs) then
    -- CR.3 (re-review L-A): the owner's invite was for the role as it was; hr or finance added
    -- since waits for an owner's confirmation.
    new.payroll_approver_confirmed_at := null;
    new.payroll_approver_confirmed_by := null;
  elsif exists (
    select 1 from public.memberships m
    where m.organisation_id = new.organisation_id and m.user_id = v_actor and m.role = 'owner'
  ) then
    new.payroll_approver_confirmed_at := now();
    new.payroll_approver_confirmed_by := v_actor;
  else
    new.payroll_approver_confirmed_at := null;
    new.payroll_approver_confirmed_by := null;
  end if;
  return new;
end;
$$;

create or replace function private.memberships_role_grant_notice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.membership_role[] := case when tg_op = 'INSERT' then '{}' else old.packs end;
  -- The request's JWT role, as in memberships_payroll_confirm (re-review L-2).
  v_jwt_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  );
  v_secret boolean := current_user = 'service_role'
    or coalesce(v_jwt_role = 'service_role', false);
  -- A new membership's giver is its created_by (the inviter, or the self-onboarding approver).
  -- The secret key names nobody: its created_by is ignored, so no email names a faked giver.
  v_actor uuid := case
    when v_secret then null
    when tg_op = 'INSERT' then coalesce(new.created_by, auth.uid())
    else auth.uid()
  end;
  v_pack public.membership_role;
begin
  if 'super_admin' = any (new.packs) and not ('super_admin' = any (v_old)) then
    insert into public.role_grant_notices (organisation_id, member_user_id, pack, actor_id)
    values (new.organisation_id, new.user_id, 'super_admin', v_actor);
    return null;
  end if;
  foreach v_pack in array array['admin', 'hr', 'finance']::public.membership_role[] loop
    if v_pack = any (new.packs) and not (v_pack = any (v_old)) then
      insert into public.role_grant_notices
        (organisation_id, member_user_id, pack, actor_id, needs_payroll_confirmation)
      values (new.organisation_id, new.user_id, v_pack, v_actor,
        v_pack in ('hr', 'finance') and new.payroll_approver_confirmed_at is null);
    end if;
  end loop;
  -- CR.4 (security re-review M1, fix check L2): Finance kept through a move that shows Payroll,
  -- or HR kept through one that shows People, tells the owners, as a new pack does.
  if tg_op = 'UPDATE' then
    foreach v_pack in array array['hr', 'finance']::public.membership_role[] loop
      if private.membership_approver_area_shown(old.custom_role_id, new.custom_role_id,
          old.packs, new.packs, v_pack) then
        insert into public.role_grant_notices
          (organisation_id, member_user_id, pack, actor_id, needs_payroll_confirmation)
        values (new.organisation_id, new.user_id, v_pack, v_actor,
          new.payroll_approver_confirmed_at is null);
      end if;
    end loop;
  end if;
  return null;
end;
$$;

-- Money re-review L1: a reversal inserts a 'submitted' decision, which MLAR2 checks
-- (payroll_run_decisions_submit_approver), so it takes the role lock first, as a submit does.
create or replace function public.reverse_payroll_run(p_organisation_id uuid, p_run_id uuid,
  p_reason text, p_not_uploaded boolean default false)
returns uuid
language sql
set search_path = ''
as $$
  select private.lock_custom_roles(p_organisation_id);
  select private.reverse_payroll_run(p_organisation_id, p_run_id, p_reason, p_not_uploaded)
$$;
