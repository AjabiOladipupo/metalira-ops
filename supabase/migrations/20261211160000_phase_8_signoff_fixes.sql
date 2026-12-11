-- Slice 8.7: Phase 8 sign-off, the whole-phase money and security review's fixes
-- (docs/PHASE_8.md "8.7 sign-off", "Review fixes"). The Phase 8 migrations 20261211090000 to
-- 20261211150000 are in production and are not edited; every change is here.
--
-- M1. A Work Unit made when a day is approved again (after a reopen or a worker's dispute
--     cancelled the one before) keeps the project tag of the unit it replaces, when that project
--     still exists, isn't cancelled and still matches the unit's site (or its contract when the
--     project has no site): private.work_units_keep_project, BEFORE INSERT on work_units.
-- L1. A milestone whose invoice line was credited in full ("returned") can be marked "don't bill
--     again" with a reason, by an owner, a super admin or Finance only: the insert-only, audited
--     public.project_milestone_billing_stops and stop_project_milestone_billing (MLMSH);
--     private.billable_milestone_items leaves stopped ones out; billable_milestone_inputs says
--     which ones were returned.
-- L2. Only an owner, a super admin or Finance gives a milestone a WHT rate other than its service
--     type's usual one (MLMSI): private.project_milestones_wht_rate, BEFORE INSERT on
--     project_milestones. A change that keeps the rate the version before had is allowed.
-- L4. A Work Unit's project tag never changes once the day's pay is in a released run (MLPJB):
--     private.work_units_tag_unpaid, BEFORE UPDATE OF project_id on work_units.
-- L5. A return names a project only when that project has at least that much of the item issued
--     to that site, less what came back (MLPJC): private.stock_movements_project_return.
-- Re-review (11 Dec 2026): set_project_work leaves out released days and counts them as skipped
-- (L1); work_units_keep_project enabled the default way, not always (L2);
-- stop_project_milestone_billing needs the Unbilled area, as its spec (L3).

-- ---------------------------------------------------------------------------------------------
-- 1. When a day's pay is released (L4)
-- ---------------------------------------------------------------------------------------------

-- True when the day's pay is in a released run: a released run's standing payslip source names
-- the timesheet day, or a released regular or off-cycle payslip of the worker covers the date
-- (8.4's project_budget splits such a payslip over the worker's days in its period).
create function private.work_day_pay_released(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_line_id uuid,
  p_work_date date
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (p_line_id is not null and exists (
      select 1
      from public.payslip_sources ps
      join public.payroll_runs r on r.organisation_id = ps.organisation_id and r.id = ps.run_id
      where ps.organisation_id = p_organisation_id
        and ps.source_kind = 'timesheet_line'
        and ps.source_id = p_line_id
        and ps.stands
        and r.status = 'released'
    ))
    or exists (
      select 1
      from public.payroll_runs r
      join public.payslips p on p.organisation_id = r.organisation_id and p.run_id = r.id
      where r.organisation_id = p_organisation_id
        and r.status = 'released'
        and r.kind in ('regular', 'off_cycle')
        and p.worker_id = p_worker_id
        and p_work_date between r.period_start and r.period_end
    ),
    false
  )
$$;

revoke all on function private.work_day_pay_released(uuid, uuid, uuid, date)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Work Units: the tag kept on approval again (M1), never moved once paid (L4)
-- ---------------------------------------------------------------------------------------------

-- BEFORE INSERT: a unit for a timesheet day with no project takes the project of the day's most
-- recently cancelled unit (the one a reopen or dispute cancelled), when that project still exists,
-- isn't cancelled, and the new unit is at its site (or, when it has no site, under its contract),
-- as set_project_work would tag it. A unit given a project, or with nothing cancelled before it,
-- is left as it is.
create function private.work_units_keep_project()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_previous uuid;
  v_project public.projects%rowtype;
begin
  if new.project_id is not null or new.timesheet_line_id is null then
    return new;
  end if;
  select u.project_id into v_previous
  from public.work_units u
  where u.organisation_id = new.organisation_id
    and u.timesheet_line_id = new.timesheet_line_id
    and u.status = 'cancelled'
  order by u.cancelled_at desc nulls last, u.created_at desc, u.id desc
  limit 1;
  if v_previous is null then
    return new;
  end if;
  select p.* into v_project
  from public.projects p
  where p.organisation_id = new.organisation_id and p.id = v_previous;
  if v_project.id is null or v_project.status = 'cancelled' then
    return new;
  end if;
  if (v_project.site_id is not null and v_project.site_id = new.site_id)
    or (v_project.site_id is null and v_project.contract_id is not null
      and v_project.contract_id = new.contract_id) then
    new.project_id := v_project.id;
  end if;
  return new;
end;
$$;

revoke all on function private.work_units_keep_project() from public, anon, authenticated;

create trigger work_units_keep_project before insert on public.work_units
  for each row execute function private.work_units_keep_project();
-- Re-review L2: enabled the default way (not always): it fills data rather than guarding it, so a
-- replica or data-only restore never re-tags units.

-- BEFORE UPDATE OF project_id: an approved unit's tag (on or off) never changes once the day's pay
-- is in a released run, whoever writes, so released labour never moves between projects.
create function private.work_units_tag_unpaid()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.project_id is distinct from old.project_id and old.status = 'approved'
    and private.work_day_pay_released(
      old.organisation_id, old.worker_id, old.timesheet_line_id, old.work_date
    ) then
    raise exception 'Some of these days are paid in a released payroll run, so their project tag stays. Choose days after the last released pay period.'
      using errcode = 'MLPJB';
  end if;
  return new;
end;
$$;

revoke all on function private.work_units_tag_unpaid() from public, anon, authenticated;

create trigger work_units_tag_unpaid before update of project_id on public.work_units
  for each row execute function private.work_units_tag_unpaid();
alter table public.work_units enable always trigger work_units_tag_unpaid;

-- ---------------------------------------------------------------------------------------------
-- 3. Stock returns to a project (L5)
-- ---------------------------------------------------------------------------------------------

-- BEFORE INSERT: a return naming a project needs that project's issues of the item to the same
-- site, less its returns from there, to be at least the quantity returned. Returns on one project
-- wait for each other (the project row's lock), so two can't both use the same issue.
create function private.stock_movements_project_return()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_net bigint;
begin
  if new.kind <> 'return' or new.project_id is null then
    return new;
  end if;
  perform 1 from public.projects p
  where p.organisation_id = new.organisation_id and p.id = new.project_id
  for update;
  select coalesce(-sum(m.qty_milli), 0)::bigint into v_net
  from public.stock_movements m
  where m.organisation_id = new.organisation_id
    and m.project_id = new.project_id
    and m.item_id = new.item_id
    and m.site_id is not distinct from new.site_id
    and m.kind in ('issue', 'return');
  if v_net < new.qty_milli then
    raise exception 'That project didn''t get that much of this item at this site. Return it without the project, or choose the project it was issued to.'
      using errcode = 'MLPJC';
  end if;
  return new;
end;
$$;

revoke all on function private.stock_movements_project_return() from public, anon, authenticated;

create trigger stock_movements_project_return before insert on public.stock_movements
  for each row execute function private.stock_movements_project_return();
alter table public.stock_movements enable always trigger stock_movements_project_return;

-- ---------------------------------------------------------------------------------------------
-- 4. A milestone's WHT rate (L2)
-- ---------------------------------------------------------------------------------------------

-- BEFORE INSERT: a milestone version with a WHT rate other than its service type's usual one is
-- set by an owner, a super admin or Finance only (MLMSI), unless it keeps the rate and service
-- type of the version before it (a change of amount by a project runner keeps a rate someone
-- allowed to set it chose). Removals copy the version before and are not checked. The secret key
-- and the table owner (no signed-in member) are not checked: members write only through
-- set_project_milestone.
create function private.project_milestones_wht_rate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before public.project_milestones%rowtype;
begin
  if new.removed or private.session_uid() is null
    or new.wht_rate_bps = private.default_wht_rate_bps(new.service_type)
    or private.has_role(new.organisation_id, array['owner', 'super_admin', 'finance']) then
    return new;
  end if;
  select m.* into v_before
  from public.project_milestones m
  where m.organisation_id = new.organisation_id and m.phase_id = new.phase_id
    and m.version < new.version
  order by m.version desc
  limit 1;
  if v_before.id is not null and not v_before.removed
    and v_before.wht_rate_bps = new.wht_rate_bps and v_before.service_type = new.service_type then
    return new;
  end if;
  raise exception 'Only an owner, a super admin or Finance sets a WHT rate other than the usual one for what the milestone pays for. Leave the rate empty to use the usual one.'
    using errcode = 'MLMSI';
end;
$$;

revoke all on function private.project_milestones_wht_rate() from public, anon, authenticated;

create trigger project_milestones_wht_rate before insert on public.project_milestones
  for each row execute function private.project_milestones_wht_rate();
alter table public.project_milestones enable always trigger project_milestones_wht_rate;

-- ---------------------------------------------------------------------------------------------
-- 5. Don't bill a returned milestone again (L1)
-- ---------------------------------------------------------------------------------------------

create table public.project_milestone_billing_stops (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  -- The approved phase review whose milestone is not billed again.
  review_id uuid not null,
  reason text not null
    constraint project_milestone_billing_stops_reason check (char_length(reason) between 3 and 500),
  decided_by uuid not null,
  decided_by_membership_id uuid,
  decided_at timestamptz not null default now(),
  constraint project_milestone_billing_stops_organisation_id_id_key unique (organisation_id, id),
  constraint project_milestone_billing_stops_review_key unique (review_id),
  constraint project_milestone_billing_stops_review_fkey foreign key (organisation_id, review_id, project_id)
    references public.project_phase_reviews (organisation_id, id, project_id)
);

create index project_milestone_billing_stops_org_project_idx
  on public.project_milestone_billing_stops (organisation_id, project_id);

comment on table public.project_milestone_billing_stops is
  'A returned milestone not billed again (slice 8.7, review L1): an approved phase review whose milestone''s invoice line was credited in full, taken out of unbilled work for good with a reason, by an owner, a super admin or Finance. Insert-only, one a review. Written only through stop_project_milestone_billing.';

create trigger project_milestone_billing_stops_guard before update or delete
  on public.project_milestone_billing_stops
  for each row execute function private.project_milestones_guard();
create trigger project_milestone_billing_stops_no_truncate before truncate
  on public.project_milestone_billing_stops
  for each statement execute function private.project_milestones_guard();
alter table public.project_milestone_billing_stops
  enable always trigger project_milestone_billing_stops_guard;
alter table public.project_milestone_billing_stops
  enable always trigger project_milestone_billing_stops_no_truncate;

create trigger project_milestone_billing_stops_audit after insert
  on public.project_milestone_billing_stops
  for each row execute function private.audit_row_change();

alter table public.project_milestone_billing_stops enable row level security;

-- Read as the milestones are (the project readers), and by the billing roles who decide it.
create policy project_milestone_billing_stops_select on public.project_milestone_billing_stops
  for select to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance'])
    )
  );

revoke all on table public.project_milestone_billing_stops from anon, authenticated, service_role;
grant select on table public.project_milestone_billing_stops to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('project_milestone_billing_stops', '{projects,unbilled,invoices}', null, null, false, null);

-- Hidden only from a role that shows none of Projects, Unbilled and Invoices.
create policy project_milestone_billing_stops_area on public.project_milestone_billing_stops
  as restrictive for select to authenticated
  using (
    organisation_id not in (
      select private.hidden_all_area_org_ids(array['projects', 'unbilled', 'invoices'])
    )
  );

-- True when an approved review's milestone was billed on a posted invoice and its line credited
-- in full (its source stopped standing), and no standing line bills it now.
create function private.project_milestone_returned(p_organisation_id uuid, p_review_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.invoice_line_sources s
    join public.invoices i on i.organisation_id = s.organisation_id and i.id = s.invoice_id
    where s.organisation_id = p_organisation_id and s.kind = 'project_milestone'
      and s.phase_review_id = p_review_id and not s.stands
      and i.lifecycle not in ('draft', 'discarded')
  ) and not exists (
    select 1 from public.invoice_line_sources s
    where s.organisation_id = p_organisation_id and s.kind = 'project_milestone'
      and s.phase_review_id = p_review_id and s.stands
  )
$$;

revoke all on function private.project_milestone_returned(uuid, uuid) from public, anon, authenticated;

-- Marks a returned milestone (MLMSH) "don't bill again", with a reason, once. Owner, super admin
-- or Finance (42501) showing Unbilled or Invoices (MLAR1). The project is locked first, as the
-- posting check locks it, so a draft made before this can't post the milestone afterwards (MLIN9).
create function private.stop_project_milestone_billing(
  p_organisation_id uuid,
  p_review_id uuid,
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
  v_project uuid;
  v_reason text;
  v_id uuid := gen_random_uuid();
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance']) then
    raise exception 'Only an owner, a super admin or Finance stops a milestone being billed again.'
      using errcode = '42501';
  end if;
  -- Re-review L3: the Unbilled area, as the screen's spec.
  perform private.assert_area_visible(p_organisation_id, 'unbilled');
  select r.project_id into v_project
  from public.project_phase_reviews r
  where r.organisation_id = p_organisation_id and r.id = p_review_id;
  if v_project is null then
    raise exception 'That milestone wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.project_scope_lock(p_organisation_id, v_project);
  if not exists (
    select 1 from public.project_phase_review_decisions d
    where d.organisation_id = p_organisation_id and d.review_id = p_review_id
      and d.decision = 'approved'
  ) or not private.project_milestone_returned(p_organisation_id, p_review_id) then
    raise exception 'Only a signed-off milestone whose invoice line was credited in full can be kept off invoices.'
      using errcode = 'MLMSH';
  end if;
  if exists (
    select 1 from public.project_milestone_billing_stops b
    where b.organisation_id = p_organisation_id and b.review_id = p_review_id
  ) then
    raise exception 'This milestone is already kept off invoices.' using errcode = 'MLMSH';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'Say why it isn''t billed again.' using errcode = 'MLMSC';
  end if;
  v_reason := private.cost_plain_text(p_reason, 3, 500,
    'Give the reason in 3 to 500 characters of plain text, without web addresses or personal numbers.');
  insert into public.project_milestone_billing_stops (
    id, organisation_id, project_id, review_id, reason, decided_by, decided_by_membership_id
  ) values (
    v_id, p_organisation_id, v_project, p_review_id, v_reason, v_uid,
    private.project_scope_membership(p_organisation_id, v_uid)
  );
  return jsonb_build_object('id', v_id);
end;
$$;

revoke all on function private.stop_project_milestone_billing(uuid, uuid, text) from public, anon;
grant execute on function private.stop_project_milestone_billing(uuid, uuid, text) to authenticated;

create function public.stop_project_milestone_billing(
  p_organisation_id uuid,
  p_review_id uuid,
  p_reason text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.stop_project_milestone_billing(p_organisation_id, p_review_id, p_reason)
$$;

revoke all on function public.stop_project_milestone_billing(uuid, uuid, text) from public, anon;
grant execute on function public.stop_project_milestone_billing(uuid, uuid, text) to authenticated;

-- Restated from 20261211150000_project_milestones.sql, every line kept; 8.7 (review L1): a
-- milestone kept off invoices (project_milestone_billing_stops) is left out.
--
-- Approved phase reviews whose milestone no standing source of another invoice than p_invoice_id
-- bills, approved up to p_up_to; for one contract (p_contract_id) or, with null, every one,
-- including those whose contract isn't live yet (waiting_reason contract_not_live). bill_date is
-- the approval day inside the contract's go-live and end dates: the period that holds it bills it.
-- The line's description is "Milestone: <phase>, <project>"; its site is the project's site when
-- that site is on the contract.
create or replace function private.billable_milestone_items(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_invoice_id uuid,
  p_up_to date
)
returns table (
  review_id uuid,
  milestone_id uuid,
  project_id uuid,
  phase_id uuid,
  approved_on date,
  route text,
  bill_date date,
  contract_id uuid,
  site_id uuid,
  amount_kobo bigint,
  description text,
  service_type text,
  wht_rate_bps integer,
  waiting_reason text,
  link_made_by text
)
language sql
stable
security definer
set search_path = ''
as $$
  select x.* from (
  select r.id as review_id, m.id as milestone_id, r.project_id, r.phase_id,
    d.decided_on as approved_on, d.route,
    case when c.status in ('active', 'ended') and c.go_live_date is not null
      then least(greatest(d.decided_on, c.go_live_date),
        coalesce(c.end_date, greatest(d.decided_on, c.go_live_date)))
    end as bill_date,
    m.contract_id,
    d.bill_site_id as site_id,
    m.amount_kobo,
    d.bill_description as description,
    m.service_type,
    m.wht_rate_bps,
    case when c.status in ('active', 'ended') and c.go_live_date is not null then null
      else 'contract_not_live' end as waiting_reason,
    case when d.route = 'client_link' then (
      select private.project_user_name(l.created_by) from public.project_review_links l
      where l.organisation_id = d.organisation_id and l.id = d.link_id
    ) end as link_made_by
  from public.project_phase_review_decisions d
  join public.project_phase_reviews r on r.organisation_id = d.organisation_id and r.id = d.review_id
  join public.project_milestones m on m.organisation_id = r.organisation_id and m.id = r.milestone_id
  join public.contracts c on c.organisation_id = m.organisation_id and c.id = m.contract_id
  where d.organisation_id = p_organisation_id
    and d.decision = 'approved'
    and not m.removed
    and (p_contract_id is null or m.contract_id = p_contract_id)
    and not exists (
      select 1 from public.invoice_line_sources s
      where s.organisation_id = p_organisation_id and s.stands and s.kind = 'project_milestone'
        and s.phase_review_id = r.id
        and s.invoice_id is distinct from p_invoice_id
    )
    -- 8.7 (review L1): never one kept off invoices.
    and not exists (
      select 1 from public.project_milestone_billing_stops b
      where b.organisation_id = p_organisation_id and b.review_id = r.id
    )
  ) x
  -- Review M1: by the bill date (the approval day kept inside the contract's dates), so one
  -- approved after its contract ended still joins the contract's last period.
  where coalesce(x.bill_date, x.approved_on) <= p_up_to
$$;

revoke all on function private.billable_milestone_items(uuid, uuid, uuid, date)
  from public, anon, authenticated;

-- Restated from 20261211150000_project_milestones.sql, every line kept; 8.7 (review L1): each item
-- says whether it was returned (billed, then credited in full), so Unbilled can offer "Don't bill
-- again" to the roles that decide it.
--
-- The server's read (the unbilled queue and the draft's inputs): the items above, amounts as text
-- kobo, for owner, admin, Finance and operations managers who show Unbilled or Invoices (as
-- 7.4's rebillable_cost_inputs). Milestones waiting for a live contract only when the role also
-- shows Projects (they are the project page's records until they bill).
create or replace function private.billable_milestone_inputs(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_invoice_id uuid,
  p_up_to date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_up_to date;
  v_projects boolean;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t see unbilled work.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['unbilled', 'invoices']);
  v_projects := not private.member_area_hidden(p_organisation_id, private.session_uid(), 'projects');
  v_today := private.org_today(p_organisation_id);
  v_up_to := least(coalesce(p_up_to, v_today), v_today);
  return jsonb_build_object(
    'up_to', v_up_to,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'review_id', i.review_id,
        'milestone_id', i.milestone_id,
        'project_id', i.project_id,
        'phase_id', i.phase_id,
        'approved_on', i.approved_on,
        'route', i.route,
        'bill_date', i.bill_date,
        'contract_id', i.contract_id,
        'site_id', i.site_id,
        'amount_kobo', i.amount_kobo::text,
        'description', i.description,
        'service_type', i.service_type,
        'wht_rate_bps', i.wht_rate_bps,
        'waiting_reason', i.waiting_reason,
        'link_made_by', i.link_made_by,
        'returned', private.project_milestone_returned(p_organisation_id, i.review_id)
      ) order by i.approved_on, i.review_id)
      from private.billable_milestone_items(p_organisation_id, p_contract_id, p_invoice_id, v_up_to) i
      where i.waiting_reason is null or v_projects
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function private.billable_milestone_inputs(uuid, uuid, uuid, date) from public, anon;
grant execute on function private.billable_milestone_inputs(uuid, uuid, uuid, date) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. set_project_work restated (8.7 re-review L1)
-- ---------------------------------------------------------------------------------------------

-- Restated from 20261211100000_projects_core.sql keeping every line; the one change: approved
-- days whose pay is in a released run are left out of the tag or untag and returned as
-- `skipped`, instead of the whole call being refused by MLPJB (which stays as the backstop).
create or replace function private.set_project_work(
  p_organisation_id uuid,
  p_project_id uuid,
  p_from date,
  p_to date,
  p_untag boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_project public.projects%rowtype;
  v_ids uuid[];
  v_count integer;
  v_found integer;
  v_skipped integer := 0;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  select p.* into v_project
  from public.projects p
  where p.organisation_id = p_organisation_id and p.id = p_project_id
  for update;
  if v_project.id is null then
    raise exception 'That project wasn''t found.' using errcode = 'P0002';
  end if;
  if not coalesce(p_untag, false) and v_project.status = 'cancelled' then
    raise exception 'A cancelled project takes no work.' using errcode = 'MLPJ8';
  end if;
  if v_project.site_id is null and v_project.contract_id is null then
    raise exception 'Give the project a site or a contract first, so its work can be found.'
      using errcode = 'MLPJ9';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 365
    or p_from < date '2000-01-01' or p_to > private.org_today(p_organisation_id) then
    raise exception 'Choose up to a year of days, ending today or earlier.' using errcode = 'MLPJ9';
  end if;

  -- Tag: untagged approved units at the project's site (or under its contract). Untag (review
  -- L2): this project's units in the range wherever they are, so tags left after a site or
  -- contract change can still be taken back.
  if coalesce(p_untag, false) then
    select coalesce(array_agg(u.id), '{}') into v_ids
    from public.work_units u
    where u.organisation_id = p_organisation_id
      and u.work_date between p_from and p_to
      and u.project_id = v_project.id;
  else
    select coalesce(array_agg(u.id), '{}') into v_ids
    from public.work_units u
    where u.organisation_id = p_organisation_id
      and u.work_date between p_from and p_to
      and u.status = 'approved'
      and (
        (v_project.site_id is not null and u.site_id = v_project.site_id)
        or (v_project.site_id is null and u.contract_id = v_project.contract_id)
      )
      and u.project_id is null;
  end if;
  -- 8.7 re-review L1: approved days whose pay is in a released run keep their tag (MLPJB guards
  -- the row); they are left out and counted as skipped, so a long range still tags the rest.
  v_found := cardinality(v_ids);
  if v_found > 0 then
    select coalesce(array_agg(u.id), '{}') into v_ids
    from public.work_units u
    where u.organisation_id = p_organisation_id and u.id = any (v_ids)
      and not (u.status = 'approved' and private.work_day_pay_released(
        u.organisation_id, u.worker_id, u.timesheet_line_id, u.work_date));
    v_skipped := v_found - cardinality(v_ids);
  end if;
  if cardinality(v_ids) > 5000 then
    raise exception 'That is more than 5,000 days of work. Choose a shorter range.'
      using errcode = 'MLPJ9';
  end if;
  v_count := 0;
  if cardinality(v_ids) > 0 then
    perform set_config('metalira.project_work_tag', 'on', true);
    -- Review L1: the tag condition is checked again on the row itself, so a concurrent call for
    -- another project at the same site (which waits on the row lock and re-reads it) never
    -- overwrites a tag; the count is what this call changed.
    if coalesce(p_untag, false) then
      update public.work_units u
      set project_id = null
      where u.organisation_id = p_organisation_id and u.id = any (v_ids)
        and u.project_id = v_project.id;
    else
      update public.work_units u
      set project_id = v_project.id
      where u.organisation_id = p_organisation_id and u.id = any (v_ids)
        and u.project_id is null;
    end if;
    get diagnostics v_count = row_count;
    perform set_config('metalira.project_work_tag', '', true);
  end if;
  return jsonb_build_object(
    'count', v_count,
    'untagged', coalesce(p_untag, false),
    'skipped', v_skipped
  );
end;
$$;
