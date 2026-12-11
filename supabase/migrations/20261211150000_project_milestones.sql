-- Slice 8.5: phase review and milestone billing (docs/PHASE_8.md "What 8.5 built"; CLAUDE.md rules
-- 1 to 5 and 9). Owner decision 3 (10 Dec 2026): the project manager approves a phase review;
-- optionally the client accepts online through a signed-out link; either way the milestone goes to
-- unbilled work. Done-when 1: approving a phase review adds its milestone to unbilled work
-- (tests/rls/project-milestones.test.ts). Merge approval for 8.5 given 11 Dec 2026.
--
-- No migration in production is edited: the drafting, posting and crediting functions are
-- restated below from their latest definitions (20261210140000_rebillable_costs.sql, which kept
-- FP.3's lock, clock and replaced-account lines, AC.1, AC.2 and FP.5), every line kept, with the
-- 8.5 lines marked "8.5".
--
-- 1. public.project_milestones: a phase's milestone as numbered versions, entered by a person only
--    (never Lira, never worked out): an amount in integer kobo plus a currency, the service type
--    and WHT rate the invoice line takes (the service types invoices already use, the type's own
--    default WHT rate unless the person changes it, as a manual line), and the contract it bills
--    (the project's contract when set: only a client project with a contract has milestones,
--    MLMS3). Insert-only (MLMS1): a change is the next version with a reason; a removal is a last
--    version marked removed. Fixed while a review of the phase waits or once one is approved
--    (MLMS6), so what was approved is what is billed.
-- 2. public.project_phase_reviews: a request to sign a phase off, with what was handed over, the
--    milestone version in force (if any) and the project's manager when it was asked for
--    (manager_at_request: as 8.2's M1, a later manager never decides it). One waiting at a time a
--    phase, and none once the phase was approved (MLMS7).
-- 3. public.project_phase_review_decisions: one decision a review (MLMS8): approved or returned
--    with a reason (MLMSC) by the manager recorded at the request, an owner or a super admin
--    (MLMSA), never by the person who asked for it (MLMS9, two people); withdrawn by the person
--    who asked for it (MLMSB); or approved by the client through the accept link (route
--    client_link, no member). Insert-only.
-- 4. public.project_review_links: the client accept link of a waiting review of a client project,
--    issued by someone who decides the review (not the person who asked for it). Only the
--    SHA-256 of the link's secret is kept (members never read it); 14 days; single use (the
--    review's one decision); a newer link ends the older ones; at most 5 a review (MLMSD). The
--    public page and its button go through the server's secret key only
--    (project_review_link_lookup, accept_project_review_by_link), counted by
--    project_review_link_attempt_allowed; every refusal there is one generic MLMSE.
-- 5. Unbilled work: private.billable_milestone_items lists each approved review whose milestone is
--    not on a standing invoice line, waiting on its contract (bill date: the approval day in the
--    company's time zone, inside the contract's go-live and end dates; contract_not_live while the
--    contract isn't live). public.billable_milestone_inputs is the server's read (owner, admin,
--    Finance and operations managers who show Unbilled or Invoices, as 7.4).
-- 6. Invoices: one line of kind `milestone` (unit milestone, quantity 1, the milestone's amount,
--    VAT-able at the invoice's treatment, the milestone's service type and WHT rate, the project's
--    site when it is on the contract) with one source of kind `project_milestone` naming the
--    review. A review is on one standing source at most (unique index): billed once.
--    write_invoice_draft_lines checks it against the queue; post_invoice checks it again;
--    post_credit_note returns a milestone line credited in full to the queue (as 7.4's costs).
--
-- Refusals (SQLSTATE), mapped in src/server/projects/milestones.ts (MLPR* belongs to payroll):
--   MLMS1 milestones, reviews, decisions and links are never edited or deleted
--   MLMS2 a cancelled project   MLMS3 a milestone (or a client link) needs a client project with
--   a contract   MLMS4 the amount   MLMS5 the milestone changed since, was removed, wasn't found or
--   nothing changes   MLMS6 a milestone is fixed while its phase's review waits or once approved
--   MLMS7 the phase isn't this project's, a review already waits, or the phase was approved
--   MLMS8 the review isn't waiting   MLMS9 nobody decides (or links) their own review
--   MLMSA only the manager recorded at the request, an owner or a super admin decides
--   MLMSB only the person who asked withdraws   MLMSC a return or a change needs a reason
--   MLMSD at most 5 links a review   MLMSE the link can't be used (generic)
--   MLMSF the project's contract changed since the milestone was set   MLMSG the service type or
--   WHT rate   42501 the wrong role; MLAR1 Projects hidden; 22023 invalid text; P0002 not found.
--   MLIN7, MLIN8, MLIN9 as for every invoice line.

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

create table public.project_milestones (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  phase_id uuid not null,
  version integer not null constraint project_milestones_version check (version between 1 and 1000),
  -- Integer kobo. A removal keeps the amount it removed.
  amount_kobo bigint not null
    constraint project_milestones_amount_range check (amount_kobo between 1 and 1000000000000),
  currency text not null default 'NGN'
    constraint project_milestones_currency_value check (currency = 'NGN'),
  -- What the invoice line pays for, which sets its WHT (the service types invoices use; never a
  -- reimbursed cost).
  service_type text not null
    constraint project_milestones_service_type_value check (
      service_type in (
        'services', 'management_fee', 'rent_hire', 'goods', 'other', 'recruitment_fee',
        'consultancy'
      )
    ),
  wht_rate_bps integer not null
    constraint project_milestones_wht_range check (wht_rate_bps between 0 and 2000),
  -- The contract it bills: the project's contract when the version was written.
  contract_id uuid not null,
  removed boolean not null default false,
  reason text
    constraint project_milestones_reason_text check (
      reason is null
      or (
        reason = btrim(reason)
        and char_length(reason) between 3 and 500
        and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
        and reason !~* '(://|www\.)'
      )
    ),
  created_by uuid not null,
  created_by_membership_id uuid,
  created_at timestamptz not null default now(),
  constraint project_milestones_organisation_id_id_key unique (organisation_id, id),
  constraint project_milestones_org_phase_id_key unique (organisation_id, phase_id, id),
  constraint project_milestones_phase_version_key unique (phase_id, version),
  constraint project_milestones_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id),
  constraint project_milestones_phase_fkey foreign key (project_id, phase_id)
    references public.project_phases (project_id, id),
  constraint project_milestones_contract_fkey foreign key (organisation_id, contract_id)
    references public.contracts (organisation_id, id),
  constraint project_milestones_first_kept check (version > 1 or (not removed and reason is null)),
  constraint project_milestones_reason_needed check (version = 1 or reason is not null)
);

create index project_milestones_org_project_idx
  on public.project_milestones (organisation_id, project_id, phase_id, version desc);

comment on table public.project_milestones is
  'A phase''s milestone (slice 8.5): numbered versions of an amount in integer kobo, the service type and WHT rate its invoice line takes, and the contract it bills. Entered by a person only. Insert-only: a change is the next version with a reason; a removal is a last version marked removed. Fixed while a review of the phase waits or once one is approved. Written only through set_project_milestone and remove_project_milestone.';

create table public.project_phase_reviews (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  phase_id uuid not null,
  -- The milestone version in force when the review was asked for; none when the phase had none.
  milestone_id uuid,
  -- What was handed over, for the person (or client) who signs it off.
  note text not null
    constraint project_phase_reviews_note check (char_length(note) between 3 and 1000),
  -- The project's manager when it was asked for: a manager-based decision is accepted only from
  -- this member (as 8.2's review M1).
  manager_at_request uuid,
  requested_by uuid not null,
  requested_by_membership_id uuid,
  requested_at timestamptz not null default now(),
  constraint project_phase_reviews_organisation_id_id_key unique (organisation_id, id),
  constraint project_phase_reviews_org_id_project_key unique (organisation_id, id, project_id),
  constraint project_phase_reviews_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id),
  constraint project_phase_reviews_phase_fkey foreign key (project_id, phase_id)
    references public.project_phases (project_id, id),
  -- The milestone is the phase's own.
  constraint project_phase_reviews_milestone_fkey foreign key (organisation_id, phase_id, milestone_id)
    references public.project_milestones (organisation_id, phase_id, id)
);

create index project_phase_reviews_org_project_idx
  on public.project_phase_reviews (organisation_id, project_id, phase_id, requested_at desc);

comment on table public.project_phase_reviews is
  'A request to sign a project phase off (slice 8.5): what was handed over, the milestone version in force and the project''s manager when it was asked for. Insert-only; decided once in project_phase_review_decisions. Written only through request_project_phase_review.';

create table public.project_review_links (
  -- The link's id: the first half of the token in the address.
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  review_id uuid not null,
  -- SHA-256 of the link's secret (the second half of the token). Never readable by members.
  token_hash bytea not null constraint project_review_links_hash_length check (octet_length(token_hash) = 32),
  expires_at timestamptz not null,
  created_by uuid not null,
  created_by_membership_id uuid,
  created_at timestamptz not null default now(),
  constraint project_review_links_organisation_id_id_key unique (organisation_id, id),
  constraint project_review_links_review_fkey foreign key (organisation_id, review_id, project_id)
    references public.project_phase_reviews (organisation_id, id, project_id),
  constraint project_review_links_expiry check (expires_at > created_at)
);

create index project_review_links_review_idx
  on public.project_review_links (organisation_id, review_id, created_at desc);

comment on table public.project_review_links is
  'The client accept link of a waiting phase review (slice 8.5): only the SHA-256 of its secret, 14 days, single use (the review''s one decision), a newer link ends the older ones. Issued by someone who decides the review; used signed out through the server only. Insert-only.';

create table public.project_phase_review_decisions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  review_id uuid not null,
  decision text not null
    constraint project_phase_review_decisions_decision check (decision in ('approved', 'returned', 'withdrawn')),
  -- manager: a member decided on the project page; client_link: the client accepted online.
  route text not null
    constraint project_phase_review_decisions_route check (route in ('manager', 'client_link')),
  link_id uuid,
  -- Review L4: what an approval bills, fixed when it is approved (the contract is the milestone
  -- version's): the line's description and its site (the project's site when it was on the
  -- contract). A later rename of the project or phase, or a change of its site, never changes it.
  bill_description text,
  bill_site_id uuid,
  reason text
    constraint project_phase_review_decisions_reason check (reason is null or char_length(reason) between 3 and 1000),
  decided_by uuid,
  decided_by_membership_id uuid,
  -- The company's day it was decided: an approval's milestone bills in the period that holds it.
  decided_on date not null,
  decided_at timestamptz not null default now(),
  constraint project_phase_review_decisions_organisation_id_id_key unique (organisation_id, id),
  constraint project_phase_review_decisions_review_key unique (review_id),
  constraint project_phase_review_decisions_review_fkey foreign key (organisation_id, review_id, project_id)
    references public.project_phase_reviews (organisation_id, id, project_id),
  constraint project_phase_review_decisions_link_fkey foreign key (organisation_id, link_id)
    references public.project_review_links (organisation_id, id),
  -- A member decides on the page; the client only approves, only through a link.
  constraint project_phase_review_decisions_route_shape check (
    case route
      when 'manager' then decided_by is not null and link_id is null
      else decided_by is null and link_id is not null and decision = 'approved'
    end
  ),
  constraint project_phase_review_decisions_return_reason check (decision <> 'returned' or reason is not null),
  constraint project_phase_review_decisions_bill_shape check (
    case when decision = 'approved'
      then bill_description is not null and char_length(bill_description) between 1 and 300
      else bill_description is null and bill_site_id is null
    end
  ),
  constraint project_phase_review_decisions_bill_site_fkey foreign key (organisation_id, bill_site_id)
    references public.sites (organisation_id, id)
);

create index project_phase_review_decisions_org_project_idx
  on public.project_phase_review_decisions (organisation_id, project_id);

comment on table public.project_phase_review_decisions is
  'One decision per phase review (slice 8.5): approved or returned (with a reason) by the project''s manager recorded at the request, an owner or a super admin, never by the person who asked; withdrawn by the person who asked; or approved by the client through the accept link. Insert-only. An approval puts the phase''s milestone in unbilled work.';

-- A link names a review of its own project, and a decision's link is its review's.
alter table public.project_review_links
  add constraint project_review_links_org_id_review_key unique (organisation_id, id, review_id);
alter table public.project_phase_review_decisions
  add constraint project_phase_review_decisions_link_review_fkey foreign key (organisation_id, link_id, review_id)
    references public.project_review_links (organisation_id, id, review_id);

-- Insert-only, whoever writes (MLMS1).
create function private.project_milestones_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Milestones, phase reviews, their decisions and links are never edited or deleted.'
    using errcode = 'MLMS1';
end;
$$;

revoke all on function private.project_milestones_guard() from public, anon, authenticated;

create trigger project_milestones_guard before update or delete on public.project_milestones
  for each row execute function private.project_milestones_guard();
create trigger project_milestones_no_truncate before truncate on public.project_milestones
  for each statement execute function private.project_milestones_guard();
create trigger project_phase_reviews_guard before update or delete on public.project_phase_reviews
  for each row execute function private.project_milestones_guard();
create trigger project_phase_reviews_no_truncate before truncate on public.project_phase_reviews
  for each statement execute function private.project_milestones_guard();
create trigger project_review_links_guard before update or delete on public.project_review_links
  for each row execute function private.project_milestones_guard();
create trigger project_review_links_no_truncate before truncate on public.project_review_links
  for each statement execute function private.project_milestones_guard();
create trigger project_phase_review_decisions_guard before update or delete on public.project_phase_review_decisions
  for each row execute function private.project_milestones_guard();
create trigger project_phase_review_decisions_no_truncate before truncate on public.project_phase_review_decisions
  for each statement execute function private.project_milestones_guard();
alter table public.project_milestones enable always trigger project_milestones_guard;
alter table public.project_milestones enable always trigger project_milestones_no_truncate;
alter table public.project_phase_reviews enable always trigger project_phase_reviews_guard;
alter table public.project_phase_reviews enable always trigger project_phase_reviews_no_truncate;
alter table public.project_review_links enable always trigger project_review_links_guard;
alter table public.project_review_links enable always trigger project_review_links_no_truncate;
alter table public.project_phase_review_decisions enable always trigger project_phase_review_decisions_guard;
alter table public.project_phase_review_decisions enable always trigger project_phase_review_decisions_no_truncate;

-- Every row is audited. A link's row is audited by its issuing function without its hash (a
-- named `project_review_link.issued` row), so the hash never reaches the audit log.
create trigger project_milestones_audit after insert on public.project_milestones
  for each row execute function private.audit_row_change();
create trigger project_phase_reviews_audit after insert on public.project_phase_reviews
  for each row execute function private.audit_row_change();
create trigger project_phase_review_decisions_audit after insert on public.project_phase_review_decisions
  for each row execute function private.audit_row_change();

-- A phase that has (or had) a milestone or a review stays: they keep naming it (MLPT1, as a phase
-- with tasks or budget lines).
create function private.project_phases_milestone_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.project_milestones m
    where m.project_id = old.project_id and m.phase_id = old.id
  ) or exists (
    select 1 from public.project_phase_reviews r
    where r.project_id = old.project_id and r.phase_id = old.id
  ) then
    raise exception 'This phase has a milestone or a review, so it stays. Their history keeps naming it.'
      using errcode = 'MLPT1';
  end if;
  return old;
end;
$$;

revoke all on function private.project_phases_milestone_guard() from public, anon, authenticated;

create trigger project_phases_milestone_guard before delete on public.project_phases
  for each row execute function private.project_phases_milestone_guard();
alter table public.project_phases enable always trigger project_phases_milestone_guard;

-- Read by the project readers (the runners and Finance); written only by the definers below.
alter table public.project_milestones enable row level security;
alter table public.project_phase_reviews enable row level security;
alter table public.project_review_links enable row level security;
alter table public.project_phase_review_decisions enable row level security;

create policy project_milestones_select on public.project_milestones for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance'])
    )
  );
create policy project_phase_reviews_select on public.project_phase_reviews for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance'])
    )
  );
create policy project_review_links_select on public.project_review_links for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance'])
    )
  );
create policy project_phase_review_decisions_select on public.project_phase_review_decisions for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance'])
    )
  );

revoke all on table public.project_milestones from anon, authenticated, service_role;
revoke all on table public.project_phase_reviews from anon, authenticated, service_role;
revoke all on table public.project_review_links from anon, authenticated, service_role;
revoke all on table public.project_phase_review_decisions from anon, authenticated, service_role;
grant select on table public.project_milestones to authenticated, service_role;
grant select on table public.project_phase_reviews to authenticated, service_role;
grant select on table public.project_phase_review_decisions to authenticated, service_role;
-- The link's hash is never granted to members.
grant select (id, organisation_id, project_id, review_id, expires_at, created_by,
  created_by_membership_id, created_at)
  on table public.project_review_links to authenticated;
grant select on table public.project_review_links to service_role;

-- CR.4: the Projects page; written only by the definers below, which check the area.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('project_milestones', '{projects}', null, null, false, null),
  ('project_phase_reviews', '{projects}', null, null, false, null),
  ('project_review_links', '{projects}', null, null, false, null),
  ('project_phase_review_decisions', '{projects}', null, null, false, null);

create policy project_milestones_area on public.project_milestones as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));
create policy project_phase_reviews_area on public.project_phase_reviews as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));
create policy project_review_links_area on public.project_review_links as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));
create policy project_phase_review_decisions_area on public.project_phase_review_decisions as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));

-- ---------------------------------------------------------------------------------------------
-- 1b. Invoice lines and sources of kind milestone
-- ---------------------------------------------------------------------------------------------

alter table public.invoice_lines drop constraint invoice_lines_kind_value;
alter table public.invoice_lines add constraint invoice_lines_kind_value check (
  kind in ('work', 'overtime', 'fixed', 'job', 'manual', 'deposit', 'deposit_deduction', 'cost',
    'milestone')
);
alter table public.invoice_lines drop constraint invoice_lines_unit_value;
alter table public.invoice_lines add constraint invoice_lines_unit_value check (
  unit in ('shift', 'hour', 'visit', 'month', 'job', 'overtime_hour', 'manual', 'deposit',
    'deposit_deduction', 'cost', 'milestone')
);
alter table public.invoice_lines drop constraint invoice_lines_manual_shape;
alter table public.invoice_lines add constraint invoice_lines_manual_shape check (
  case
    when kind = 'manual' then
      unit = 'manual' and rate_line_id is null and rate_card_id is null and site_id is null
      and manual_quantity is not null and manual_reason is not null
      and amount_kobo = manual_quantity::bigint * unit_rate_kobo
    when kind in ('deposit', 'deposit_deduction') then
      rate_line_id is null and rate_card_id is null and site_id is null
      and manual_quantity is null and manual_reason is null and not disbursement
      and quantity = '1' and unit_rate_kobo = amount_kobo
    -- 7.4: a rebilled cost, one cost a line, its site when it has one. 8.5: a project milestone,
    -- one milestone a line, the project's site when it is on the contract.
    when kind in ('cost', 'milestone') then
      rate_line_id is null and rate_card_id is null
      and manual_quantity is null and manual_reason is null and not disbursement
      and quantity = '1' and unit_rate_kobo = amount_kobo and vatable
    else
      unit <> 'manual' and rate_line_id is not null and rate_card_id is not null
      and manual_quantity is null and manual_reason is null and not disbursement
  end
);
alter table public.invoice_lines drop constraint invoice_lines_kind_unit;
alter table public.invoice_lines add constraint invoice_lines_kind_unit check (
  case kind
    when 'work' then unit in ('shift', 'hour', 'visit')
    when 'overtime' then unit = 'overtime_hour'
    when 'fixed' then unit = 'month'
    when 'job' then unit = 'job'
    when 'deposit' then unit = 'deposit'
    when 'deposit_deduction' then unit = 'deposit_deduction'
    when 'cost' then unit = 'cost'
    when 'milestone' then unit = 'milestone'
    else unit = 'manual'
  end
);
alter table public.invoice_lines drop constraint invoice_lines_site_needed;
alter table public.invoice_lines add constraint invoice_lines_site_needed check (
  case
    when kind in ('work', 'overtime', 'job') then site_id is not null
    when kind in ('cost', 'milestone') then true
    else site_id is null
  end
);

alter table public.invoice_line_sources
  -- 8.5: the approved phase review whose milestone this source bills.
  add column phase_review_id uuid,
  add constraint invoice_line_sources_phase_review_fkey foreign key (organisation_id, phase_review_id)
    references public.project_phase_reviews (organisation_id, id);

alter table public.invoice_line_sources drop constraint invoice_line_sources_kind_value;
alter table public.invoice_line_sources add constraint invoice_line_sources_kind_value check (
  kind in ('work_unit', 'fixed_period', 'cost_entry', 'stock_movement', 'project_milestone')
);
alter table public.invoice_line_sources drop constraint invoice_line_sources_shape;
alter table public.invoice_line_sources add constraint invoice_line_sources_shape check (
  case kind
    when 'work_unit' then
      work_unit_id is not null and part is not null and period_from is null and period_to is null
      and (part = 'normal' or minutes = 0)
      and num_nonnulls(cost_entry_id, stock_movement_id, cost_month, cost_kobo, markup_bps,
        phase_review_id) = 0
    when 'fixed_period' then
      work_unit_id is null and part is null and minutes = 0 and ot_minutes = 0
      and period_from is not null and period_to is not null and period_from <= period_to
      and num_nonnulls(cost_entry_id, stock_movement_id, cost_month, cost_kobo, markup_bps,
        phase_review_id) = 0
    when 'cost_entry' then
      cost_entry_id is not null and cost_month is not null
      and extract(day from cost_month) = 1
      and stock_movement_id is null and phase_review_id is null
      and work_unit_id is null and part is null and minutes = 0 and ot_minutes = 0
      and period_from is null and period_to is null
      and cost_kobo between 1 and 1000000000000 and markup_bps between 0 and 10000
    when 'project_milestone' then
      phase_review_id is not null
      and num_nonnulls(cost_entry_id, stock_movement_id, cost_month, cost_kobo, markup_bps) = 0
      and work_unit_id is null and part is null and minutes = 0 and ot_minutes = 0
      and period_from is null and period_to is null
    else
      stock_movement_id is not null and cost_entry_id is null and cost_month is null
      and phase_review_id is null
      and work_unit_id is null and part is null and minutes = 0 and ot_minutes = 0
      and period_from is null and period_to is null
      and cost_kobo between 1 and 1000000000000 and markup_bps between 0 and 10000
  end
);

-- A phase review's milestone is on one standing line at most: billed once.
create unique index invoice_line_sources_phase_review_once
  on public.invoice_line_sources (organisation_id, phase_review_id)
  where stands and kind = 'project_milestone';

-- ---------------------------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------------------------

-- The phase's milestone version in force (its latest, unless that one is a removal), or none.
create function private.project_milestone_in_force(p_organisation_id uuid, p_phase_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select x.id from (
    select m.id, m.removed
    from public.project_milestones m
    where m.organisation_id = p_organisation_id and m.phase_id = p_phase_id
    order by m.version desc
    limit 1
  ) x
  where not x.removed
$$;

revoke all on function private.project_milestone_in_force(uuid, uuid) from public, anon, authenticated;

-- Whether a review of the phase waits (no decision yet) or was approved.
create function private.project_phase_review_state(p_organisation_id uuid, p_phase_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when exists (
      select 1 from public.project_phase_reviews r
      join public.project_phase_review_decisions d on d.review_id = r.id
      where r.organisation_id = p_organisation_id and r.phase_id = p_phase_id
        and d.decision = 'approved'
    ) then 'approved'
    when exists (
      select 1 from public.project_phase_reviews r
      where r.organisation_id = p_organisation_id and r.phase_id = p_phase_id
        and not exists (select 1 from public.project_phase_review_decisions d where d.review_id = r.id)
    ) then 'waiting'
    else 'open'
  end
$$;

revoke all on function private.project_phase_review_state(uuid, uuid) from public, anon, authenticated;

-- A person's name for the project page ("A team member" when none).
create function private.project_user_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select nullif(btrim(pr.full_name), '') from public.profiles pr where pr.user_id = p_user_id
  ), 'A team member')
$$;

revoke all on function private.project_user_name(uuid) from public, anon, authenticated;

-- Review L4: what an approval of the review bills, worked out when it is approved: the line's
-- description "Milestone: <phase>, <project>" and the project's site when that site is on the
-- milestone's contract (else none).
create function private.project_review_bill_facts(
  p_organisation_id uuid,
  p_review_id uuid,
  out description text,
  out site_id uuid
)
language sql
stable
security definer
set search_path = ''
as $$
  select left('Milestone: ' || ph.name || ', ' || p.name, 300),
    case when m.id is not null and exists (
      select 1 from public.contract_sites cs
      where cs.organisation_id = p_organisation_id and cs.contract_id = m.contract_id
        and cs.site_id = p.site_id
    ) then p.site_id end
  from public.project_phase_reviews r
  join public.projects p on p.organisation_id = r.organisation_id and p.id = r.project_id
  join public.project_phases ph on ph.project_id = r.project_id and ph.id = r.phase_id
  left join public.project_milestones m on m.organisation_id = r.organisation_id and m.id = r.milestone_id
  where r.organisation_id = p_organisation_id and r.id = p_review_id
$$;

revoke all on function private.project_review_bill_facts(uuid, uuid) from public, anon, authenticated;

-- MLMSF (review M2): whether the review's milestone was set under another contract than the
-- project's now (save_project can change it while a review waits). Checked at the request, the
-- approval, a client link's issue, its page and its Accept.
create function private.project_review_contract_changed(p_organisation_id uuid, p_review_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.project_phase_reviews r
    join public.project_milestones m on m.organisation_id = r.organisation_id and m.id = r.milestone_id
    join public.projects p on p.organisation_id = r.organisation_id and p.id = r.project_id
    where r.organisation_id = p_organisation_id and r.id = p_review_id
      and m.contract_id is distinct from p.contract_id
  )
$$;

revoke all on function private.project_review_contract_changed(uuid, uuid) from public, anon, authenticated;

-- Whether a client link can still be accepted (review M2, L1): its review waits, it is the
-- review's latest link and not expired, the project isn't cancelled, the milestone's contract is
-- still the project's, and the member who made it still signs this review off.
create function private.project_review_link_usable(p_link_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.project_review_links l
    join public.project_phase_reviews r on r.organisation_id = l.organisation_id and r.id = l.review_id
    join public.projects p on p.organisation_id = r.organisation_id and p.id = r.project_id
    where l.id = p_link_id
      and p.status <> 'cancelled'
      and l.expires_at > now()
      and not exists (select 1 from public.project_phase_review_decisions d where d.review_id = r.id)
      and not exists (
        select 1 from public.project_review_links n
        where n.organisation_id = l.organisation_id and n.review_id = l.review_id
          and n.created_at > l.created_at
      )
      and not private.project_review_contract_changed(l.organisation_id, r.id)
      and private.project_scope_decider(l.organisation_id, r.manager_at_request, l.created_by)
      and r.requested_by <> l.created_by
  )
$$;

revoke all on function private.project_review_link_usable(uuid) from public, anon, authenticated;

-- Locks the project (private.project_scope_lock), refuses a cancelled one (MLMS2) and returns the
-- project row.
create function private.project_milestone_lock(p_organisation_id uuid, p_project_id uuid)
returns public.projects
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_project public.projects%rowtype;
begin
  perform private.project_scope_lock(p_organisation_id, p_project_id);
  select p.* into v_project from public.projects p
  where p.organisation_id = p_organisation_id and p.id = p_project_id;
  if v_project.status = 'cancelled' then
    raise exception 'This project is cancelled. Reopen it to change its milestones and reviews.'
      using errcode = 'MLMS2';
  end if;
  return v_project;
end;
$$;

revoke all on function private.project_milestone_lock(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. set_project_milestone and remove_project_milestone
-- ---------------------------------------------------------------------------------------------

-- Sets a phase's milestone: its first version (p_base_version null), or the next version of the
-- one in force (p_base_version the version the person saw, MLMS5; a reason, MLMSC). Only a client
-- project with a contract (MLMS3); never while a review of the phase waits or once one was
-- approved (MLMS6). The amount is whole kobo as text, above 0 and at most 10 billion naira
-- (MLMS4). The service type is one invoices use, never a reimbursed cost, consultancy only for a
-- services company; the WHT rate is 0 to 20% and defaults to the type's own (MLMSG).
create function private.set_project_milestone(
  p_organisation_id uuid,
  p_project_id uuid,
  p_phase_id uuid,
  p_amount_kobo text,
  p_service_type text,
  p_wht_rate_bps integer default null,
  p_base_version integer default null,
  p_reason text default null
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
  v_latest public.project_milestones%rowtype;
  v_amount bigint;
  v_bps integer;
  v_reason text;
  v_id uuid := gen_random_uuid();
  v_version integer := 1;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  v_project := private.project_milestone_lock(p_organisation_id, p_project_id);
  if v_project.project_type <> 'client' or v_project.contract_id is null then
    raise exception 'Milestones are billed, so they need a client project with a contract. Choose the contract in the project''s details first.'
      using errcode = 'MLMS3';
  end if;
  if p_phase_id is null or not exists (
    select 1 from public.project_phases ph
    where ph.organisation_id = p_organisation_id and ph.project_id = p_project_id and ph.id = p_phase_id
  ) then
    raise exception 'Choose one of this project''s phases.' using errcode = 'MLMS7';
  end if;
  if private.project_phase_review_state(p_organisation_id, p_phase_id) <> 'open' then
    raise exception 'This phase''s milestone is fixed while its review waits or once it is approved.'
      using errcode = 'MLMS6';
  end if;
  if p_amount_kobo is null or btrim(p_amount_kobo) !~ '^[0-9]{1,13}$' then
    raise exception 'Enter an amount above ₦0 and at most ₦10,000,000,000.' using errcode = 'MLMS4';
  end if;
  v_amount := btrim(p_amount_kobo)::bigint;
  if v_amount < 1 or v_amount > 1000000000000 then
    raise exception 'Enter an amount above ₦0 and at most ₦10,000,000,000.' using errcode = 'MLMS4';
  end if;
  if p_service_type is null or p_service_type not in (
      'services', 'management_fee', 'rent_hire', 'goods', 'other', 'recruitment_fee', 'consultancy'
    ) or (p_service_type = 'consultancy' and not private.is_services_company(p_organisation_id)) then
    raise exception 'Choose what the milestone pays for.' using errcode = 'MLMSG';
  end if;
  v_bps := coalesce(p_wht_rate_bps, private.default_wht_rate_bps(p_service_type));
  if v_bps < 0 or v_bps > 2000 then
    raise exception 'The WHT rate is 0%% to 20%%.' using errcode = 'MLMSG';
  end if;

  select m.* into v_latest
  from public.project_milestones m
  where m.organisation_id = p_organisation_id and m.phase_id = p_phase_id
  order by m.version desc
  limit 1;
  if p_base_version is null then
    -- A first milestone, or a new one after a removal.
    if v_latest.id is not null and not v_latest.removed then
      raise exception 'This phase has a milestone. Change it instead.' using errcode = 'MLMS5';
    end if;
    if v_latest.id is not null then
      if nullif(btrim(coalesce(p_reason, '')), '') is null then
        raise exception 'Say why the milestone is set again.' using errcode = 'MLMSC';
      end if;
      v_reason := private.cost_plain_text(p_reason, 3, 500,
        'Give the reason in 3 to 500 characters of plain text, without web addresses or personal numbers.');
      v_version := v_latest.version + 1;
    end if;
  else
    if v_latest.id is null or v_latest.removed then
      raise exception 'That milestone was removed or wasn''t found. Refresh the page.' using errcode = 'MLMS5';
    end if;
    if p_base_version is distinct from v_latest.version then
      raise exception 'This milestone changed since you opened it. Refresh the page and try again.'
        using errcode = 'MLMS5';
    end if;
    if nullif(btrim(coalesce(p_reason, '')), '') is null then
      raise exception 'Say why the milestone changes.' using errcode = 'MLMSC';
    end if;
    v_reason := private.cost_plain_text(p_reason, 3, 500,
      'Give the reason in 3 to 500 characters of plain text, without web addresses or personal numbers.');
    if v_latest.amount_kobo = v_amount and v_latest.service_type = p_service_type
      and v_latest.wht_rate_bps = v_bps and v_latest.contract_id = v_project.contract_id then
      raise exception 'Change the amount, what it pays for or the WHT rate.' using errcode = 'MLMS5';
    end if;
    v_version := v_latest.version + 1;
  end if;

  insert into public.project_milestones (
    id, organisation_id, project_id, phase_id, version, amount_kobo, currency, service_type,
    wht_rate_bps, contract_id, removed, reason, created_by, created_by_membership_id
  ) values (
    v_id, p_organisation_id, p_project_id, p_phase_id, v_version, v_amount, 'NGN', p_service_type,
    v_bps, v_project.contract_id, false, v_reason, v_uid,
    private.project_scope_membership(p_organisation_id, v_uid)
  );
  return jsonb_build_object('id', v_id, 'version', v_version);
end;
$$;

revoke all on function private.set_project_milestone(uuid, uuid, uuid, text, text, integer, integer, text)
  from public, anon;
grant execute on function private.set_project_milestone(uuid, uuid, uuid, text, text, integer, integer, text)
  to authenticated;

create function public.set_project_milestone(
  p_organisation_id uuid,
  p_project_id uuid,
  p_phase_id uuid,
  p_amount_kobo text,
  p_service_type text,
  p_wht_rate_bps integer default null,
  p_base_version integer default null,
  p_reason text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_project_milestone(p_organisation_id, p_project_id, p_phase_id, p_amount_kobo,
    p_service_type, p_wht_rate_bps, p_base_version, p_reason)
$$;

revoke all on function public.set_project_milestone(uuid, uuid, uuid, text, text, integer, integer, text)
  from public, anon;
grant execute on function public.set_project_milestone(uuid, uuid, uuid, text, text, integer, integer, text)
  to authenticated;

-- Removes the phase's milestone in force: a last version, a copy of the one the person saw
-- (MLMS5), marked removed, with a reason (MLMSC). Never while a review waits or once approved
-- (MLMS6).
create function private.remove_project_milestone(
  p_organisation_id uuid,
  p_project_id uuid,
  p_phase_id uuid,
  p_base_version integer,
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
  v_latest public.project_milestones%rowtype;
  v_reason text;
  v_id uuid := gen_random_uuid();
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  perform private.project_milestone_lock(p_organisation_id, p_project_id);
  select m.* into v_latest
  from public.project_milestones m
  where m.organisation_id = p_organisation_id and m.project_id = p_project_id
    and m.phase_id = p_phase_id
  order by m.version desc
  limit 1;
  if v_latest.id is null or v_latest.removed then
    raise exception 'That milestone was removed or wasn''t found. Refresh the page.' using errcode = 'MLMS5';
  end if;
  if p_base_version is distinct from v_latest.version then
    raise exception 'This milestone changed since you opened it. Refresh the page and try again.'
      using errcode = 'MLMS5';
  end if;
  if private.project_phase_review_state(p_organisation_id, p_phase_id) <> 'open' then
    raise exception 'This phase''s milestone is fixed while its review waits or once it is approved.'
      using errcode = 'MLMS6';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'Say why the milestone is removed.' using errcode = 'MLMSC';
  end if;
  v_reason := private.cost_plain_text(p_reason, 3, 500,
    'Give the reason in 3 to 500 characters of plain text, without web addresses or personal numbers.');
  insert into public.project_milestones (
    id, organisation_id, project_id, phase_id, version, amount_kobo, currency, service_type,
    wht_rate_bps, contract_id, removed, reason, created_by, created_by_membership_id
  ) values (
    v_id, p_organisation_id, p_project_id, p_phase_id, v_latest.version + 1, v_latest.amount_kobo,
    v_latest.currency, v_latest.service_type, v_latest.wht_rate_bps, v_latest.contract_id, true,
    v_reason, v_uid, private.project_scope_membership(p_organisation_id, v_uid)
  );
  return jsonb_build_object('id', v_id, 'version', v_latest.version + 1);
end;
$$;

revoke all on function private.remove_project_milestone(uuid, uuid, uuid, integer, text) from public, anon;
grant execute on function private.remove_project_milestone(uuid, uuid, uuid, integer, text) to authenticated;

create function public.remove_project_milestone(
  p_organisation_id uuid,
  p_project_id uuid,
  p_phase_id uuid,
  p_base_version integer,
  p_reason text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.remove_project_milestone(p_organisation_id, p_project_id, p_phase_id,
    p_base_version, p_reason)
$$;

revoke all on function public.remove_project_milestone(uuid, uuid, uuid, integer, text) from public, anon;
grant execute on function public.remove_project_milestone(uuid, uuid, uuid, integer, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. request_project_phase_review
-- ---------------------------------------------------------------------------------------------

-- Asks for a phase to be signed off, with what was handed over (3 to 1,000 characters, line
-- breaks kept, no markup, web addresses or personal numbers). Records the milestone in force and
-- the project's manager. One waiting at a time a phase, none once approved (MLMS7); at most 50
-- reviews a phase.
create function private.request_project_phase_review(
  p_organisation_id uuid,
  p_project_id uuid,
  p_phase_id uuid,
  p_note text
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
  v_note text;
  v_state text;
  v_milestone uuid;
  v_id uuid := gen_random_uuid();
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  v_project := private.project_milestone_lock(p_organisation_id, p_project_id);
  if p_phase_id is null or not exists (
    select 1 from public.project_phases ph
    where ph.organisation_id = p_organisation_id and ph.project_id = p_project_id and ph.id = p_phase_id
  ) then
    raise exception 'Choose one of this project''s phases.' using errcode = 'MLMS7';
  end if;
  v_state := private.project_phase_review_state(p_organisation_id, p_phase_id);
  if v_state = 'waiting' then
    raise exception 'A review of this phase is waiting. Decide or withdraw it first.' using errcode = 'MLMS7';
  end if;
  if v_state = 'approved' then
    raise exception 'This phase was signed off already.' using errcode = 'MLMS7';
  end if;
  if (
    select count(*) from public.project_phase_reviews r
    where r.organisation_id = p_organisation_id and r.phase_id = p_phase_id
  ) >= 50 then
    raise exception 'A phase has at most 50 reviews.' using errcode = 'MLMS7';
  end if;
  v_note := private.project_log_text(p_note, 3, 1000,
    'Say what was handed over in 3 to 1,000 characters of plain text, without web addresses or personal numbers.',
    true, true);
  v_milestone := private.project_milestone_in_force(p_organisation_id, p_phase_id);
  -- MLMSF: a milestone set under another contract than the project's now isn't billed by it.
  if v_milestone is not null and exists (
    select 1 from public.project_milestones m
    where m.id = v_milestone and m.contract_id is distinct from v_project.contract_id
  ) then
    raise exception 'The project''s contract changed since this milestone was set. Set the milestone again.'
      using errcode = 'MLMSF';
  end if;
  insert into public.project_phase_reviews (
    id, organisation_id, project_id, phase_id, milestone_id, note, manager_at_request,
    requested_by, requested_by_membership_id
  ) values (
    v_id, p_organisation_id, p_project_id, p_phase_id, v_milestone, v_note,
    v_project.manager_membership_id, v_uid, private.project_scope_membership(p_organisation_id, v_uid)
  );
  return jsonb_build_object('id', v_id, 'milestone_id', v_milestone);
end;
$$;

revoke all on function private.request_project_phase_review(uuid, uuid, uuid, text) from public, anon;
grant execute on function private.request_project_phase_review(uuid, uuid, uuid, text) to authenticated;

create function public.request_project_phase_review(
  p_organisation_id uuid,
  p_project_id uuid,
  p_phase_id uuid,
  p_note text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.request_project_phase_review(p_organisation_id, p_project_id, p_phase_id, p_note)
$$;

revoke all on function public.request_project_phase_review(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.request_project_phase_review(uuid, uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. decide_project_phase_review
-- ---------------------------------------------------------------------------------------------

-- Approves or returns (with a reason, MLMSC) a waiting review (MLMS8), as the manager recorded at
-- the request, an owner or a super admin (MLMSA), never the person who asked (MLMS9); or withdraws
-- it as the person who asked (MLMSB). Never on a cancelled project, except a withdrawal or a
-- return. An approval is what puts the milestone in unbilled work (private.billable_milestone_items).
create function private.decide_project_phase_review(
  p_organisation_id uuid,
  p_review_id uuid,
  p_decision text,
  p_reason text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_review public.project_phase_reviews%rowtype;
  v_status text;
  v_reason text;
  v_bill_description text;
  v_bill_site uuid;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  if p_decision is null or p_decision not in ('approved', 'returned', 'withdrawn') then
    raise exception 'Choose approve, return or withdraw.' using errcode = '22023';
  end if;
  select r.* into v_review
  from public.project_phase_reviews r
  where r.organisation_id = p_organisation_id and r.id = p_review_id;
  if v_review.id is null then
    raise exception 'That review wasn''t found.' using errcode = 'P0002';
  end if;
  v_status := private.project_scope_lock(p_organisation_id, v_review.project_id);
  if exists (select 1 from public.project_phase_review_decisions d where d.review_id = v_review.id) then
    raise exception 'This review was decided already.' using errcode = 'MLMS8';
  end if;
  if p_decision = 'withdrawn' then
    if v_review.requested_by is distinct from v_uid then
      raise exception 'Only the person who asked for a review withdraws it.' using errcode = 'MLMSB';
    end if;
  else
    if v_review.requested_by = v_uid then
      raise exception 'Nobody signs off their own review. Ask the project''s manager or an owner.'
        using errcode = 'MLMS9';
    end if;
    if not private.project_scope_decider(p_organisation_id, v_review.manager_at_request, v_uid) then
      raise exception 'Only the project''s manager when the review was asked for, an owner or a super admin signs a phase off.'
        using errcode = 'MLMSA';
    end if;
  end if;
  if p_decision = 'approved' and v_status = 'cancelled' then
    raise exception 'This project is cancelled. Reopen it to sign a phase off.' using errcode = 'MLMS2';
  end if;
  -- MLMSF again (review M2): the project's contract may have changed while the review waited.
  if p_decision = 'approved' and private.project_review_contract_changed(p_organisation_id, v_review.id) then
    raise exception 'The project''s contract changed since this milestone was set. Return the review and set the milestone again.'
      using errcode = 'MLMSF';
  end if;
  if p_decision = 'approved' then
    select f.description, f.site_id into v_bill_description, v_bill_site
    from private.project_review_bill_facts(p_organisation_id, v_review.id) f;
  end if;
  if p_decision = 'returned' and nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'Say why the review is returned.' using errcode = 'MLMSC';
  end if;
  v_reason := private.project_log_text(p_reason, 3, 1000,
    'Give the reason in 3 to 1,000 characters of plain text, without web addresses or personal numbers.',
    false, true);
  insert into public.project_phase_review_decisions (
    organisation_id, project_id, review_id, decision, route, reason, decided_by,
    decided_by_membership_id, decided_on, bill_description, bill_site_id
  ) values (
    p_organisation_id, v_review.project_id, v_review.id, p_decision, 'manager', v_reason, v_uid,
    private.project_scope_membership(p_organisation_id, v_uid), private.org_today(p_organisation_id),
    v_bill_description, v_bill_site
  );
  return jsonb_build_object('decision', p_decision, 'milestone_id', v_review.milestone_id);
end;
$$;

revoke all on function private.decide_project_phase_review(uuid, uuid, text, text) from public, anon;
grant execute on function private.decide_project_phase_review(uuid, uuid, text, text) to authenticated;

create function public.decide_project_phase_review(
  p_organisation_id uuid,
  p_review_id uuid,
  p_decision text,
  p_reason text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.decide_project_phase_review(p_organisation_id, p_review_id, p_decision, p_reason)
$$;

revoke all on function public.decide_project_phase_review(uuid, uuid, text, text) from public, anon;
grant execute on function public.decide_project_phase_review(uuid, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. The client accept link
-- ---------------------------------------------------------------------------------------------

-- Issues a client accept link for a waiting review of a client project with a contract (MLMS3),
-- as someone who decides the review (MLMSA) and isn't the person who asked (MLMS9). The server
-- makes the link's id and secret and passes the id and SHA-256 of the secret. 14 days; a newer
-- link ends the older ones; at most 5 a review (MLMSD). Audited as `project_review_link.issued`
-- (no hash).
create function private.issue_project_review_link(
  p_organisation_id uuid,
  p_review_id uuid,
  p_link_id uuid,
  p_token_hash bytea
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_review public.project_phase_reviews%rowtype;
  v_project public.projects%rowtype;
  v_expires timestamptz := now() + interval '14 days';
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  if p_link_id is null or p_token_hash is null or octet_length(p_token_hash) <> 32 then
    raise exception 'The link isn''t in the expected shape.' using errcode = '22023';
  end if;
  select r.* into v_review
  from public.project_phase_reviews r
  where r.organisation_id = p_organisation_id and r.id = p_review_id;
  if v_review.id is null then
    raise exception 'That review wasn''t found.' using errcode = 'P0002';
  end if;
  v_project := private.project_milestone_lock(p_organisation_id, v_review.project_id);
  if v_project.project_type <> 'client' or v_project.contract_id is null then
    raise exception 'A client accept link is for a client project with a contract.' using errcode = 'MLMS3';
  end if;
  if exists (select 1 from public.project_phase_review_decisions d where d.review_id = v_review.id) then
    raise exception 'This review was decided already.' using errcode = 'MLMS8';
  end if;
  if v_review.requested_by = v_uid then
    raise exception 'Nobody sends the client a link for their own review. Ask the project''s manager or an owner.'
      using errcode = 'MLMS9';
  end if;
  if not private.project_scope_decider(p_organisation_id, v_review.manager_at_request, v_uid) then
    raise exception 'Only someone who signs this phase off sends the client a link.' using errcode = 'MLMSA';
  end if;
  if private.project_review_contract_changed(p_organisation_id, v_review.id) then
    raise exception 'The project''s contract changed since this milestone was set. Return the review and set the milestone again.'
      using errcode = 'MLMSF';
  end if;
  if (
    select count(*) from public.project_review_links l
    where l.organisation_id = p_organisation_id and l.review_id = v_review.id
  ) >= 5 then
    raise exception 'A review has at most 5 client links. Copy the latest one.' using errcode = 'MLMSD';
  end if;
  insert into public.project_review_links (
    id, organisation_id, project_id, review_id, token_hash, expires_at, created_by,
    created_by_membership_id
  ) values (
    p_link_id, p_organisation_id, v_review.project_id, v_review.id, p_token_hash, v_expires, v_uid,
    private.project_scope_membership(p_organisation_id, v_uid)
  );
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, v_uid, 'project_review_link.issued', 'project_review_links', p_link_id, null,
    jsonb_build_object('review_id', v_review.id, 'project_id', v_review.project_id,
      'expires_at', v_expires)
  );
  return jsonb_build_object('id', p_link_id, 'expires_at', v_expires);
end;
$$;

revoke all on function private.issue_project_review_link(uuid, uuid, uuid, bytea) from public, anon;
grant execute on function private.issue_project_review_link(uuid, uuid, uuid, bytea) to authenticated;

create function public.issue_project_review_link(
  p_organisation_id uuid,
  p_review_id uuid,
  p_link_id uuid,
  p_token_hash bytea
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.issue_project_review_link(p_organisation_id, p_review_id, p_link_id, p_token_hash)
$$;

revoke all on function public.issue_project_review_link(uuid, uuid, uuid, bytea) from public, anon;
grant execute on function public.issue_project_review_link(uuid, uuid, uuid, bytea) to authenticated;

-- Limits on the public page and its button (server secret key only): page views from one address
-- (60 an hour), accepts by one token (10 an hour) and from one address (30 an hour). Keys are
-- hashes made by the server; nothing the visitor typed is stored.
create table private.project_review_link_attempts (
  id bigint generated always as identity primary key,
  key text not null constraint project_review_link_attempts_key_length check (char_length(key) between 8 and 200),
  at timestamptz not null default now()
);
create index project_review_link_attempts_key_idx on private.project_review_link_attempts (key, at);
revoke all on table private.project_review_link_attempts from public, anon, authenticated, service_role;

create function private.project_review_link_attempt_allowed(p_keys text[])
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  k text;
  v_cap integer;
begin
  if p_keys is null or cardinality(p_keys) = 0 or cardinality(p_keys) > 4 then
    raise exception 'give one to four keys' using errcode = '22023';
  end if;
  foreach k in array p_keys loop
    perform pg_advisory_xact_lock(hashtextextended('project_review_link_attempt:' || k, 0));
  end loop;
  foreach k in array p_keys loop
    v_cap := case split_part(k, ':', 1) when 'view' then 60 when 'ip' then 30 else 10 end;
    if (
      select count(*) from private.project_review_link_attempts a
      where a.key = k and a.at > now() - interval '1 hour'
    ) >= v_cap then
      return false;
    end if;
  end loop;
  insert into private.project_review_link_attempts (key) select unnest(p_keys);
  delete from private.project_review_link_attempts a where a.at < now() - interval '1 day';
  return true;
end;
$$;

revoke all on function private.project_review_link_attempt_allowed(text[]) from public, anon, authenticated;
grant execute on function private.project_review_link_attempt_allowed(text[]) to service_role;

create function public.project_review_link_attempt_allowed(p_keys text[])
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.project_review_link_attempt_allowed(p_keys)
$$;

revoke all on function public.project_review_link_attempt_allowed(text[]) from public, anon, authenticated;
grant execute on function public.project_review_link_attempt_allowed(text[]) to service_role;

-- What the public page shows for a link id (server secret key only): the hash to compare in
-- constant time, whether the link can still be used, and, for the page, the company's, project's
-- and phase's names, what was handed over and the milestone's amount. No person's name, contact
-- or number. The server shows nothing unless the hash matches and the state is ready.
create function private.project_review_link_lookup(p_token_id uuid)
returns table (
  token_hash bytea,
  state text,
  organisation_name text,
  project_name text,
  phase_name text,
  note text,
  amount_kobo text,
  currency text
)
language sql
stable
security definer
set search_path = ''
as $$
  select l.token_hash,
    case
      when private.project_review_link_usable(l.id) then 'ready'
      when d.id is null and p.status <> 'cancelled' and l.expires_at <= now() and not exists (
        select 1 from public.project_review_links n
        where n.organisation_id = l.organisation_id and n.review_id = l.review_id
          and n.created_at > l.created_at
      ) then 'expired'
      else 'closed'
    end,
    coalesce(o.trading_name, o.name),
    p.name,
    ph.name,
    r.note,
    case when m.id is not null and not m.removed then m.amount_kobo::text end,
    case when m.id is not null and not m.removed then m.currency end
  from public.project_review_links l
  join public.project_phase_reviews r on r.organisation_id = l.organisation_id and r.id = l.review_id
  join public.projects p on p.organisation_id = r.organisation_id and p.id = r.project_id
  join public.project_phases ph on ph.project_id = r.project_id and ph.id = r.phase_id
  join public.organisations o on o.id = l.organisation_id
  left join public.project_milestones m on m.organisation_id = r.organisation_id and m.id = r.milestone_id
  left join public.project_phase_review_decisions d on d.review_id = r.id
  where l.id = p_token_id
$$;

revoke all on function private.project_review_link_lookup(uuid) from public, anon, authenticated;
grant execute on function private.project_review_link_lookup(uuid) to service_role;

create function public.project_review_link_lookup(p_token_id uuid)
returns table (
  token_hash bytea,
  state text,
  organisation_name text,
  project_name text,
  phase_name text,
  note text,
  amount_kobo text,
  currency text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.project_review_link_lookup(p_token_id)
$$;

revoke all on function public.project_review_link_lookup(uuid) from public, anon, authenticated;
grant execute on function public.project_review_link_lookup(uuid) to service_role;

-- The client's Accept (server secret key only, after the server compared the hash in constant
-- time): checks the hash again, then that the link is the review's latest, not expired, the
-- review waits and the project isn't cancelled, and records the approval with route client_link
-- (no member). Every refusal is the one generic MLMSE.
create function private.accept_project_review_by_link(p_token_id uuid, p_token_hash bytea)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_link public.project_review_links%rowtype;
  v_status text;
  v_bill_description text;
  v_bill_site uuid;
begin
  select l.* into v_link from public.project_review_links l where l.id = p_token_id;
  if v_link.id is null or p_token_hash is null or v_link.token_hash <> p_token_hash then
    raise exception 'This link can''t be used.' using errcode = 'MLMSE';
  end if;
  v_status := private.project_scope_lock(v_link.organisation_id, v_link.project_id);
  -- Under the project's lock: the review waits, this is its latest link, not expired, the
  -- project isn't cancelled, the contract is the milestone's (review M2) and the link's maker
  -- still signs the review off (review L1). Every refusal is the same.
  if v_status = 'cancelled' or not private.project_review_link_usable(v_link.id) then
    raise exception 'This link can''t be used.' using errcode = 'MLMSE';
  end if;
  select f.description, f.site_id into v_bill_description, v_bill_site
  from private.project_review_bill_facts(v_link.organisation_id, v_link.review_id) f;
  insert into public.project_phase_review_decisions (
    organisation_id, project_id, review_id, decision, route, link_id, decided_on,
    bill_description, bill_site_id
  ) values (
    v_link.organisation_id, v_link.project_id, v_link.review_id, 'approved', 'client_link',
    v_link.id, private.org_today(v_link.organisation_id), v_bill_description, v_bill_site
  );
  return jsonb_build_object('review_id', v_link.review_id);
end;
$$;

revoke all on function private.accept_project_review_by_link(uuid, bytea) from public, anon, authenticated;
grant execute on function private.accept_project_review_by_link(uuid, bytea) to service_role;

create function public.accept_project_review_by_link(p_token_id uuid, p_token_hash bytea)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.accept_project_review_by_link(p_token_id, p_token_hash)
$$;

revoke all on function public.accept_project_review_by_link(uuid, bytea) from public, anon, authenticated;
grant execute on function public.accept_project_review_by_link(uuid, bytea) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 7. What waits to be billed
-- ---------------------------------------------------------------------------------------------

-- Approved phase reviews whose milestone no standing source of another invoice than p_invoice_id
-- bills, approved up to p_up_to; for one contract (p_contract_id) or, with null, every one,
-- including those whose contract isn't live yet (waiting_reason contract_not_live). bill_date is
-- the approval day inside the contract's go-live and end dates: the period that holds it bills it.
-- The line's description is "Milestone: <phase>, <project>"; its site is the project's site when
-- that site is on the contract.
create function private.billable_milestone_items(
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
  ) x
  -- Review M1: by the bill date (the approval day kept inside the contract's dates), so one
  -- approved after its contract ended still joins the contract's last period.
  where coalesce(x.bill_date, x.approved_on) <= p_up_to
$$;

revoke all on function private.billable_milestone_items(uuid, uuid, uuid, date)
  from public, anon, authenticated;

-- The server's read (the unbilled queue and the draft's inputs): the items above, amounts as text
-- kobo, for owner, admin, Finance and operations managers who show Unbilled or Invoices (as
-- 7.4's rebillable_cost_inputs). Milestones waiting for a live contract only when the role also
-- shows Projects (they are the project page's records until they bill).
create function private.billable_milestone_inputs(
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
        'link_made_by', i.link_made_by
      ) order by i.approved_on, i.review_id)
      from private.billable_milestone_items(p_organisation_id, p_contract_id, p_invoice_id, v_up_to) i
      where i.waiting_reason is null or v_projects
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function private.billable_milestone_inputs(uuid, uuid, uuid, date) from public, anon;
grant execute on function private.billable_milestone_inputs(uuid, uuid, uuid, date) to authenticated;

create function public.billable_milestone_inputs(
  p_organisation_id uuid,
  p_contract_id uuid default null,
  p_invoice_id uuid default null,
  p_up_to date default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.billable_milestone_inputs(p_organisation_id, p_contract_id, p_invoice_id, p_up_to)
$$;

revoke all on function public.billable_milestone_inputs(uuid, uuid, uuid, date) from public, anon;
grant execute on function public.billable_milestone_inputs(uuid, uuid, uuid, date) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 8. project_phase_review_overview: the read the project page shows
-- ---------------------------------------------------------------------------------------------

-- For project readers (42501, MLAR1): whether the project bills milestones (a client project
-- with a contract), whether the reader runs projects, and each phase in order with its milestone
-- in force, the milestone's latest 20 versions, and its latest 20 reviews (newest first), each
-- with its decision, whether the reader asked for it or decides it, its latest link (id and expiry
-- only, never the hash) and whether its milestone is on an invoice (the invoice's number and
-- state). Names only, no contact details.
create function private.project_phase_review_overview(p_organisation_id uuid, p_project_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_project public.projects%rowtype;
  v_runner boolean;
  v_invoices boolean;
  v_phases jsonb;
begin
  perform private.assert_project_reader(p_organisation_id, v_uid);
  -- Review L3: which invoice bills a milestone only for roles that read invoices or unbilled work
  -- and show one of those parts.
  v_invoices := private.has_role(p_organisation_id,
      array['owner', 'super_admin', 'admin', 'finance', 'ops_manager'])
    and (not private.member_area_hidden(p_organisation_id, v_uid, 'invoices')
      or not private.member_area_hidden(p_organisation_id, v_uid, 'unbilled'));
  select p.* into v_project from public.projects p
  where p.organisation_id = p_organisation_id and p.id = p_project_id;
  if v_project.id is null then
    raise exception 'That project wasn''t found.' using errcode = 'P0002';
  end if;
  v_runner := exists (
    select 1 from public.memberships mm
    where mm.organisation_id = p_organisation_id and mm.user_id = v_uid
      and mm.packs::text[] && private.project_runner_packs()
  ) and not private.member_area_hidden(p_organisation_id, v_uid, 'projects');

  select coalesce(jsonb_agg(jsonb_build_object(
      'phase_id', ph.id,
      'name', ph.name,
      'position', ph.position,
      'status', ph.status,
      'milestone', (
        select jsonb_build_object(
          'id', m.id, 'version', m.version, 'amount_kobo', m.amount_kobo::text,
          'currency', m.currency, 'service_type', m.service_type,
          'wht_rate_bps', m.wht_rate_bps, 'contract_id', m.contract_id,
          'created_at', m.created_at
        )
        from public.project_milestones m
        where m.organisation_id = p_organisation_id
          and m.id = private.project_milestone_in_force(p_organisation_id, ph.id)
      ),
      'milestone_versions', coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', x.id, 'version', x.version, 'amount_kobo', x.amount_kobo::text,
            'service_type', x.service_type, 'wht_rate_bps', x.wht_rate_bps,
            'removed', x.removed, 'reason', x.reason, 'created_at', x.created_at,
            'created_by_name', private.project_user_name(x.created_by)
          ) order by x.version desc)
        from (
          select m.* from public.project_milestones m
          where m.organisation_id = p_organisation_id and m.phase_id = ph.id
          order by m.version desc
          limit 20
        ) x
      ), '[]'::jsonb),
      'reviews', coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', r.id,
            'note', r.note,
            'milestone_id', r.milestone_id,
            'amount_kobo', (
              select mm.amount_kobo::text from public.project_milestones mm
              where mm.organisation_id = p_organisation_id and mm.id = r.milestone_id
            ),
            'requested_at', r.requested_at,
            'requested_by_name', private.project_user_name(r.requested_by),
            'requested_by_you', r.requested_by = v_uid,
            'you_decide', r.requested_by <> v_uid
              and private.project_scope_decider(p_organisation_id, r.manager_at_request, v_uid),
            'decision', d.decision,
            'route', d.route,
            'reason', d.reason,
            'decided_on', d.decided_on,
            'decided_at', d.decided_at,
            'decided_by_name', case when d.route = 'manager'
              then private.project_user_name(d.decided_by) end,
            'link_made_by_name', case when d.route = 'client_link' then (
              select private.project_user_name(ul.created_by) from public.project_review_links ul
              where ul.organisation_id = p_organisation_id and ul.id = d.link_id
            ) end,
            'link', (
              select jsonb_build_object('id', l.id, 'expires_at', l.expires_at, 'count', (
                  select count(*) from public.project_review_links c
                  where c.organisation_id = p_organisation_id and c.review_id = r.id
                ))
              from public.project_review_links l
              where l.organisation_id = p_organisation_id and l.review_id = r.id
              order by l.created_at desc
              limit 1
            ),
            'invoice', case when v_invoices then (
              select jsonb_build_object('id', i.id, 'number', i.number, 'lifecycle', i.lifecycle)
              from public.invoice_line_sources s
              join public.invoices i on i.organisation_id = s.organisation_id and i.id = s.invoice_id
              where s.organisation_id = p_organisation_id and s.kind = 'project_milestone'
                and s.phase_review_id = r.id and s.stands
              limit 1
            ) end
          ) order by r.requested_at desc)
        from (
          select rr.* from public.project_phase_reviews rr
          where rr.organisation_id = p_organisation_id and rr.phase_id = ph.id
          order by rr.requested_at desc
          limit 20
        ) r
        left join public.project_phase_review_decisions d on d.review_id = r.id
      ), '[]'::jsonb)
    ) order by ph.position), '[]'::jsonb)
  into v_phases
  from public.project_phases ph
  where ph.organisation_id = p_organisation_id and ph.project_id = p_project_id;

  return jsonb_build_object(
    'bills', v_project.project_type = 'client' and v_project.contract_id is not null,
    'contract_id', v_project.contract_id,
    'you_run', v_runner,
    'services_company', private.is_services_company(p_organisation_id),
    'phases', v_phases
  );
end;
$$;

revoke all on function private.project_phase_review_overview(uuid, uuid) from public, anon;
grant execute on function private.project_phase_review_overview(uuid, uuid) to authenticated;

create function public.project_phase_review_overview(p_organisation_id uuid, p_project_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.project_phase_review_overview(p_organisation_id, p_project_id)
$$;

revoke all on function public.project_phase_review_overview(uuid, uuid) from public, anon;
grant execute on function public.project_phase_review_overview(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 9. Drafting, posting and crediting (restated from 20261210140000_rebillable_costs.sql, every
--    line kept; the 8.5 lines are marked)
-- ---------------------------------------------------------------------------------------------

create or replace function private.write_invoice_draft_lines(
  p_organisation_id uuid,
  p_invoice_id uuid,
  p_draft jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv public.invoices%rowtype;
  v_contract public.contracts%rowtype;
  v_line jsonb;
  v_src jsonb;
  v_line_id uuid;
  v_kind text;
  v_unit text;
  v_amount bigint;
  v_rate bigint;
  v_wht bigint;
  v_bps integer;
  v_rl public.rate_card_lines%rowtype;
  v_card public.rate_cards%rowtype;
  v_u public.work_units%rowtype;
  v_site uuid;
  v_count integer;
  v_minutes bigint;
  v_jobs bigint;
  v_part text;
  v_from date;
  v_to date;
  v_dim integer;
  v_positions integer[] := '{}';
  v_sub bigint := 0;
  v_vatable bigint := 0;
  v_wht_sum bigint := 0;
  v_vat bigint;
  v_total jsonb;
  v_src_count integer := 0;
  v_mq integer;
  -- FP.5: deposits and deductions.
  v_neg boolean;
  v_dep uuid;
  v_facts record;
  v_fig record;
  v_ded_vat bigint;
  v_gross_vatable bigint := 0;
  v_ded_vat_sum bigint := 0;
  v_deposit_lines integer := 0;
  v_other_lines integer := 0;
  -- 7.4: a rebilled cost.
  v_ci record;
  v_markup integer;
  v_cost_src jsonb;
  -- 8.5: a project milestone.
  v_mi record;
  v_ms_src jsonb;
begin
  select i.* into v_inv from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = v_inv.contract_id;

  if p_draft is null or jsonb_typeof(p_draft) <> 'object'
    or jsonb_typeof(p_draft -> 'lines') <> 'array'
    or jsonb_typeof(p_draft -> 'totals') <> 'object' then
    raise exception 'The draft isn''t in the expected shape.' using errcode = 'MLIN7';
  end if;
  if jsonb_array_length(p_draft -> 'lines') = 0 then
    raise exception 'A draft needs at least one line.' using errcode = 'MLIN7';
  end if;
  if jsonb_array_length(p_draft -> 'lines') > 500 then
    raise exception 'A draft has at most 500 lines.' using errcode = 'MLIN7';
  end if;

  -- FP.5 (review L6): the deposits deducted are locked first, in id order, as posting and
  -- crediting take them, so two writers never wait on each other's locks.
  for v_dep in
    select distinct (e ->> 'deposit_invoice_id')::uuid
    from jsonb_array_elements(p_draft -> 'lines') e
    where jsonb_typeof(e) = 'object' and (e ->> 'kind') = 'deposit_deduction'
      and coalesce(e ->> 'deposit_invoice_id', '')
        ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    order by 1
  loop
    perform private.deposit_lock(v_dep);
  end loop;

  for v_line in select e from jsonb_array_elements(p_draft -> 'lines') e loop
    -- FP.5: only a deposit deduction is negative (amount, rate and WHT; the VAT share too).
    v_neg := jsonb_typeof(v_line) = 'object' and (v_line ->> 'kind') = 'deposit_deduction';
    if jsonb_typeof(v_line) <> 'object' or jsonb_typeof(v_line -> 'sources') <> 'array'
      or (v_line ->> 'amount_kobo') !~ '^-?[0-9]{1,15}$'
      or (v_line ->> 'unit_rate_kobo') !~ '^-?[0-9]{1,15}$'
      or (v_line ->> 'expected_wht_kobo') !~ '^-?[0-9]{1,15}$'
      -- A deduction's amount and rate are negative (its WHT may be 0); every other line's are not.
      or (left(v_line ->> 'amount_kobo', 1) = '-') <> v_neg
      or (left(v_line ->> 'unit_rate_kobo', 1) = '-') <> v_neg
      or (not v_neg and left(v_line ->> 'expected_wht_kobo', 1) = '-')
      or (v_line ->> 'position') !~ '^[0-9]{1,3}$'
      or (v_line ->> 'wht_rate_bps') !~ '^[0-9]{1,4}$'
      or jsonb_typeof(v_line -> 'vatable') <> 'boolean' then
      raise exception 'A line isn''t in the expected shape.' using errcode = 'MLIN7';
    end if;
    v_kind := v_line ->> 'kind';
    v_unit := v_line ->> 'unit';
    v_amount := (v_line ->> 'amount_kobo')::bigint;
    v_rate := (v_line ->> 'unit_rate_kobo')::bigint;
    v_wht := (v_line ->> 'expected_wht_kobo')::bigint;
    v_bps := (v_line ->> 'wht_rate_bps')::integer;
    if (v_line ->> 'position')::integer = any (v_positions) then
      raise exception 'Two lines share a position.' using errcode = 'MLIN7';
    end if;
    v_positions := v_positions || (v_line ->> 'position')::integer;
    -- WHT once per line, on the amount before VAT, half up (a deduction's is checked below).
    if not v_neg and v_wht <> private.billing_div_half_up(v_amount::numeric * v_bps, 10000) then
      raise exception 'A line''s expected WHT isn''t its amount at its WHT rate.' using errcode = 'MLIN7';
    end if;
    v_site := null;
    v_mq := null;
    v_dep := null;
    v_ded_vat := null;
    -- FP.5: a deposit invoice has its one deposit line; a regular invoice has none.
    if (v_kind = 'deposit') <> (v_inv.kind = 'deposit') then
      raise exception 'Only a deposit invoice has a deposit line, and it has no other.'
        using errcode = 'MLDP2';
    end if;

    if v_kind = 'deposit' then
      -- FP.5 (answer 8): "Advance Deposit for <service>", the amount before VAT, VAT-able,
      -- with its service type and WHT rate (answer 5); it bills no Work Unit.
      v_deposit_lines := v_deposit_lines + 1;
      if jsonb_array_length(v_line -> 'sources') <> 0 or v_unit is distinct from 'deposit'
        or v_amount <= 0 or v_rate <> v_amount or (v_line ->> 'quantity') is distinct from '1'
        or not (v_line ->> 'vatable')::boolean
        or coalesce((v_line ->> 'disbursement')::boolean, false)
        or (v_line ->> 'service_type') = 'reimbursed_cost'
        or (v_line ->> 'description') is distinct from 'Advance Deposit for ' || v_inv.deposit_service then
        raise exception 'A deposit line is "Advance Deposit for" its service, above zero and VAT-able.'
          using errcode = 'MLDP2';
      end if;
      -- Review L4: a percentage deposit is its sum at that percentage, rounded half up once.
      if v_inv.deposit_percent_bps is not null and v_amount <> private.billing_div_half_up(
          v_inv.deposit_base_kobo::numeric * v_inv.deposit_percent_bps, 10000) then
        raise exception 'A percentage deposit is its sum at that percentage.' using errcode = 'MLDP2';
      end if;
    elsif v_kind = 'deposit_deduction' then
      -- FP.5 (answers 4 and 5): minus a posted deposit of this contract, with its WHT rate and
      -- service type, its WHT and VAT share for that amount (the rest of the deposit takes
      -- exactly what it has left), at this invoice's VAT treatment and rate.
      v_other_lines := v_other_lines + 1;
      begin
        v_dep := (v_line ->> 'deposit_invoice_id')::uuid;
      exception when others then
        raise exception 'A deduction names its deposit invoice.' using errcode = 'MLDP3';
      end;
      if v_dep is null then
        raise exception 'A deduction names its deposit invoice.' using errcode = 'MLDP3';
      end if;
      if coalesce(v_line ->> 'deduction_vat_kobo', '') !~ '^-?[0-9]{1,15}$' then
        raise exception 'A deduction carries its VAT share.' using errcode = 'MLIN7';
      end if;
      select f.* into v_facts from private.deposit_facts(p_organisation_id, v_dep, p_invoice_id) f;
      if v_facts.invoice_id is null or v_facts.contract_id <> v_inv.contract_id then
        raise exception 'Only a posted deposit of this contract is deducted.' using errcode = 'MLDP3';
      end if;
      -- The same VAT and, review L3, the same client tax settings (WHT deducted, VAT withheld):
      -- otherwise the deposit's WHT or VAT withheld and the balance's don't add up.
      if v_facts.vat_treatment <> v_inv.vat_treatment or v_facts.vat_rate_bps <> v_inv.vat_rate_bps
        or v_facts.client_deducts_wht <> v_inv.client_deducts_wht
        or v_facts.client_withholds_vat <> v_inv.client_withholds_vat then
        raise exception '% was invoiced with different VAT or client tax settings. Ask your accountant how to deduct it.',
          v_facts.number using errcode = 'MLDP3';
      end if;
      select g.* into v_fig
      from private.deposit_deduction_figures(p_organisation_id, v_dep, p_invoice_id, -v_amount) g;
      v_ded_vat := (v_line ->> 'deduction_vat_kobo')::bigint;
      if jsonb_array_length(v_line -> 'sources') <> 0 or v_unit is distinct from 'deposit_deduction'
        or v_rate <> v_amount or (v_line ->> 'quantity') is distinct from '1'
        or not (v_line ->> 'vatable')::boolean
        or coalesce((v_line ->> 'disbursement')::boolean, false)
        or v_bps <> v_facts.wht_rate_bps
        or (v_line ->> 'service_type') is distinct from v_facts.service_type
        or (v_line ->> 'description') is distinct from 'Less: deposit, ' || v_facts.number
        or v_wht <> v_fig.wht_kobo or v_ded_vat <> v_fig.vat_kobo then
        raise exception 'A deduction''s figures aren''t its deposit''s.' using errcode = 'MLIN7';
      end if;
    elsif v_kind = 'cost' then
      -- 7.4: one rebillable cost or materials issue waiting on this contract in the period, at
      -- its cost plus the markup in force on the priced-for issue date, rounded half up once,
      -- VAT-able, with the service type, WHT rate, description and site the queue gives it.
      v_other_lines := v_other_lines + 1;
      v_cost_src := v_line -> 'sources' -> 0;
      if jsonb_array_length(v_line -> 'sources') <> 1 or jsonb_typeof(v_cost_src) <> 'object'
        or coalesce(v_cost_src ->> 'kind', '') not in ('cost_entry', 'stock_movement')
        or coalesce(v_cost_src ->> 'cost_kobo', '') !~ '^[0-9]{1,15}$'
        or coalesce(v_cost_src ->> 'markup_bps', '') !~ '^[0-9]{1,5}$' then
        raise exception 'A rebilled cost line bills one cost.' using errcode = 'MLIN7';
      end if;
      select ci.* into v_ci
      from private.rebillable_cost_items(
        p_organisation_id, v_inv.contract_id, p_invoice_id, v_inv.period_to
      ) ci
      where ci.source_kind = v_cost_src ->> 'kind'
        and (
          (ci.source_kind = 'cost_entry'
            and ci.cost_entry_id::text = v_cost_src ->> 'cost_entry_id'
            and ci.cost_month::text = v_cost_src ->> 'cost_month')
          or (ci.source_kind = 'stock_movement'
            and ci.stock_movement_id::text = v_cost_src ->> 'stock_movement_id')
        );
      if v_ci.source_kind is null
        or v_ci.bill_date not between v_inv.period_from and v_inv.period_to then
        raise exception 'A rebilled cost isn''t waiting on this contract in the period. Refresh the queue.'
          using errcode = 'MLIN8';
      end if;
      select t.markup_bps into v_markup
      from private.rebill_terms_on(p_organisation_id, v_inv.contract_id, v_inv.priced_on) t;
      if (v_cost_src ->> 'cost_kobo')::bigint <> v_ci.cost_kobo
        or (v_cost_src ->> 'markup_bps')::integer <> v_markup
        or v_amount <> v_ci.cost_kobo
          + private.billing_div_half_up(v_ci.cost_kobo::numeric * v_markup, 10000)
        or v_rate <> v_amount or (v_line ->> 'quantity') is distinct from '1'
        or v_unit is distinct from 'cost'
        or not (v_line ->> 'vatable')::boolean
        or coalesce((v_line ->> 'disbursement')::boolean, false)
        or (v_line ->> 'service_type') is distinct from v_ci.service_type
        or v_bps <> v_ci.wht_rate_bps
        or (v_line ->> 'description') is distinct from v_ci.description then
        raise exception 'A rebilled cost line''s figures aren''t its cost''s.' using errcode = 'MLIN7';
      end if;
      v_site := v_ci.site_id;
    elsif v_kind = 'milestone' then
      -- 8.5: one approved phase review's milestone waiting on this contract in the period, at the
      -- milestone's amount, VAT-able, with the service type, WHT rate, description and site the
      -- queue gives it.
      v_other_lines := v_other_lines + 1;
      v_ms_src := v_line -> 'sources' -> 0;
      if jsonb_array_length(v_line -> 'sources') <> 1 or jsonb_typeof(v_ms_src) <> 'object'
        or coalesce(v_ms_src ->> 'kind', '') <> 'project_milestone'
        or coalesce(v_ms_src ->> 'phase_review_id', '')
          !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'A milestone line bills one milestone.' using errcode = 'MLIN7';
      end if;
      select mi.* into v_mi
      from private.billable_milestone_items(
        p_organisation_id, v_inv.contract_id, p_invoice_id, v_inv.period_to
      ) mi
      where mi.review_id = (v_ms_src ->> 'phase_review_id')::uuid;
      if v_mi.review_id is null or v_mi.bill_date is null
        or v_mi.bill_date not between v_inv.period_from and v_inv.period_to then
        raise exception 'A milestone isn''t waiting on this contract in the period. Refresh the queue.'
          using errcode = 'MLIN8';
      end if;
      if v_amount <> v_mi.amount_kobo
        or v_rate <> v_amount or (v_line ->> 'quantity') is distinct from '1'
        or v_unit is distinct from 'milestone'
        or not (v_line ->> 'vatable')::boolean
        or coalesce((v_line ->> 'disbursement')::boolean, false)
        or (v_line ->> 'service_type') is distinct from v_mi.service_type
        or v_bps <> v_mi.wht_rate_bps
        or (v_line ->> 'description') is distinct from v_mi.description then
        raise exception 'A milestone line''s figures aren''t its milestone''s.' using errcode = 'MLIN7';
      end if;
      v_site := v_mi.site_id;
    elsif v_kind = 'manual' then
      v_other_lines := v_other_lines + 1;
      if jsonb_array_length(v_line -> 'sources') <> 0 then
        raise exception 'A manual line has no Work Units.' using errcode = 'MLIN7';
      end if;
      if (v_line ->> 'manual_quantity') !~ '^[0-9]{1,7}$' then
        raise exception 'A manual line needs a whole quantity.' using errcode = 'MLIN7';
      end if;
      v_mq := (v_line ->> 'manual_quantity')::integer;
      if v_rate <= 0 or v_amount <> v_mq::bigint * v_rate then
        raise exception 'A manual line''s amount is its quantity times its rate.' using errcode = 'MLIN7';
      end if;
      -- VAT follows the contract (a disbursement meeting all 4 conditions has none).
      if coalesce((v_line ->> 'disbursement')::boolean, false) = (v_line ->> 'vatable')::boolean then
        raise exception 'Only a disbursement is outside VAT.' using errcode = 'MLIN7';
      end if;
    else
      v_other_lines := v_other_lines + 1;
      -- The rate line, on a rate card of this contract.
      select l.* into v_rl from public.rate_card_lines l
      where l.organisation_id = p_organisation_id and l.id = (v_line ->> 'rate_line_id')::uuid;
      select rc.* into v_card from public.rate_cards rc
      where rc.organisation_id = p_organisation_id and rc.id = (v_line ->> 'rate_card_id')::uuid;
      if v_rl.id is null or v_card.id is null or v_rl.rate_card_id <> v_card.id
        or v_card.contract_id <> v_inv.contract_id then
        raise exception 'A line''s rate isn''t on this contract''s rate card.' using errcode = 'MLIN7';
      end if;
      if (v_line ->> 'service_type') is distinct from v_rl.service_type or v_bps <> v_rl.wht_rate_bps
        or not (v_line ->> 'vatable')::boolean then
        raise exception 'A line''s service type, WHT rate or VAT doesn''t match its rate line.'
          using errcode = 'MLIN7';
      end if;
      if v_kind = 'overtime' then
        if v_rl.ot_rate_kobo is null or v_rate <> v_rl.ot_rate_kobo then
          raise exception 'An overtime line is at its rate line''s overtime rate.' using errcode = 'MLIN7';
        end if;
      elsif v_rate <> v_rl.rate_kobo or v_unit is distinct from v_rl.unit then
        raise exception 'A line is at its rate line''s rate and unit.' using errcode = 'MLIN7';
      end if;
      if jsonb_array_length(v_line -> 'sources') = 0 then
        raise exception 'A priced line names what it bills.' using errcode = 'MLIN7';
      end if;
    end if;

    -- A work line bills one site: its first Work Unit's (each source is checked against it).
    if v_kind in ('work', 'overtime', 'job') then
      select u.site_id into v_site from public.work_units u
      where u.organisation_id = p_organisation_id
        and u.id = (v_line -> 'sources' -> 0 ->> 'work_unit_id')::uuid;
      if v_site is null then
        raise exception 'A work line names its site through its Work Units.' using errcode = 'MLIN8';
      end if;
    end if;

    insert into public.invoice_lines (
      organisation_id, invoice_id, position, kind, description, source_summary, rate_line_id,
      rate_card_id, site_id, unit, quantity, manual_quantity, unit_rate_kobo, amount_kobo, vatable,
      service_type, wht_rate_bps, expected_wht_kobo, manual_reason, disbursement,
      deposit_invoice_id, deduction_vat_kobo
    ) values (
      p_organisation_id, p_invoice_id, (v_line ->> 'position')::integer, v_kind,
      v_line ->> 'description', v_line ->> 'source_summary',
      case when v_kind = 'manual' then null else (v_line ->> 'rate_line_id')::uuid end,
      case when v_kind = 'manual' then null else (v_line ->> 'rate_card_id')::uuid end,
      v_site, v_unit, v_line ->> 'quantity', v_mq, v_rate, v_amount,
      (v_line ->> 'vatable')::boolean, v_line ->> 'service_type', v_bps, v_wht,
      case when v_kind = 'manual'
        then private.invoice_text(v_line ->> 'manual_reason', 3, 300,
          'Say why the line is added, in plain text of 3 to 300 characters.')
      end,
      coalesce((v_line ->> 'disbursement')::boolean, false),
      v_dep, v_ded_vat
    )
    returning id into v_line_id;

    -- 7.4: a rebilled cost's one source, on one standing line at most (unique indexes).
    if v_kind = 'cost' then
      begin
        insert into public.invoice_line_sources (
          organisation_id, invoice_id, line_id, contract_id, kind, cost_entry_id,
          stock_movement_id, cost_month, cost_kobo, markup_bps
        ) values (
          p_organisation_id, p_invoice_id, v_line_id, v_inv.contract_id, v_ci.source_kind,
          v_ci.cost_entry_id, v_ci.stock_movement_id, v_ci.cost_month, v_ci.cost_kobo, v_markup
        );
      exception when unique_violation then
        raise exception 'A cost is already on another invoice. Refresh the queue.'
          using errcode = 'MLIN8';
      end;
    end if;

    -- 8.5: a milestone's one source, on one standing line at most (unique index): billed once.
    if v_kind = 'milestone' then
      begin
        insert into public.invoice_line_sources (
          organisation_id, invoice_id, line_id, contract_id, kind, phase_review_id
        ) values (
          p_organisation_id, p_invoice_id, v_line_id, v_inv.contract_id, 'project_milestone',
          v_mi.review_id
        );
      exception when unique_violation then
        raise exception 'A milestone is already on another invoice. Refresh the queue.'
          using errcode = 'MLIN8';
      end;
    end if;

    v_count := 0;
    v_minutes := 0;
    v_jobs := 0;
    for v_src in select e from jsonb_array_elements(v_line -> 'sources') e loop
      -- 7.4: a cost line's source is written above.
      -- 8.5: so is a milestone line's.
      exit when v_kind in ('cost', 'milestone');
      v_src_count := v_src_count + 1;
      if v_src_count > 20000 then
        raise exception 'A draft bills at most 20,000 Work Units.' using errcode = 'MLIN7';
      end if;
      if v_kind = 'fixed' then
        if v_src ->> 'kind' <> 'fixed_period' then
          raise exception 'A monthly line bills a day range.' using errcode = 'MLIN7';
        end if;
        v_from := (v_src ->> 'from')::date;
        v_to := (v_src ->> 'to')::date;
        if v_contract.type <> 'fixed_monthly' or v_rl.unit <> 'month'
          or v_from < v_inv.period_from or v_to > v_inv.period_to or v_from > v_to
          or date_trunc('month', v_from) <> date_trunc('month', v_to)
          or v_card.effective_from > v_from
          or (v_card.effective_to is not null and v_card.effective_to < v_to)
          or v_from < coalesce(v_contract.go_live_date, v_contract.start_date)
          or (v_contract.end_date is not null and v_to > v_contract.end_date) then
          raise exception 'A monthly line''s days sit in one month, inside the period, the contract and its rate card.'
            using errcode = 'MLIN7';
        end if;
        -- rate x days, on cumulative days of the month, rounded half up (periods.ts).
        v_dim := extract(day from (date_trunc('month', v_from) + interval '1 month - 1 day'))::integer;
        if v_amount <> (
          case when extract(day from v_to)::integer = v_dim then v_rl.rate_kobo
            else private.billing_div_half_up(v_rl.rate_kobo::numeric * extract(day from v_to)::integer, v_dim) end
          - case when extract(day from v_from)::integer = 1 then 0
            else private.billing_div_half_up(v_rl.rate_kobo::numeric * (extract(day from v_from)::integer - 1), v_dim) end
        ) then
          raise exception 'A monthly line''s amount isn''t its share of the month.' using errcode = 'MLIN7';
        end if;
        if exists (
          select 1 from public.invoice_line_sources x
          join public.invoice_lines xl on xl.organisation_id = x.organisation_id and xl.id = x.line_id
          where x.organisation_id = p_organisation_id and x.invoice_id = p_invoice_id
            and x.kind = 'fixed_period' and xl.rate_line_id = v_rl.id
            and daterange(x.period_from, x.period_to, '[]') && daterange(v_from, v_to, '[]')
        ) then
          raise exception 'A monthly rate bills a day once.' using errcode = 'MLIN7';
        end if;
        insert into public.invoice_line_sources (
          organisation_id, invoice_id, line_id, contract_id, kind, period_from, period_to
        ) values (
          p_organisation_id, p_invoice_id, v_line_id, v_inv.contract_id, 'fixed_period', v_from, v_to
        );
        v_count := v_count + 1;
        continue;
      end if;

      if v_src ->> 'kind' <> 'work_unit' or (v_src ->> 'minutes') !~ '^[0-9]{1,4}$'
        or (v_src ->> 'ot_minutes') !~ '^[0-9]{1,4}$' then
        raise exception 'A line''s source isn''t a Work Unit.' using errcode = 'MLIN7';
      end if;
      v_part := case when v_kind = 'overtime' then 'overtime' else 'normal' end;
      select u.* into v_u from public.work_units u
      where u.organisation_id = p_organisation_id and u.id = (v_src ->> 'work_unit_id')::uuid
      for share;
      if v_u.id is null or v_u.contract_id <> v_inv.contract_id or v_u.status <> 'approved'
        or not v_u.billable
        or v_u.work_date not between v_inv.period_from and v_inv.period_to
        or not exists (
          select 1 from public.sites s
          where s.organisation_id = p_organisation_id and s.id = v_u.site_id and s.kind = 'client'
        ) then
        raise exception 'A Work Unit isn''t approved billable work of this contract in the period. Refresh the queue.'
          using errcode = 'MLIN8';
      end if;
      -- The line's rate card is the version in force on the unit's day, and its key is the
      -- unit's (the post's role and band, or the job's rate key).
      if v_card.effective_from > v_u.work_date
        or (v_card.effective_to is not null and v_card.effective_to < v_u.work_date)
        or (v_contract.end_date is not null and v_u.work_date > v_contract.end_date)
        or not exists (
          select 1
          from public.work_units u2
          left join public.posts p on p.organisation_id = u2.organisation_id and p.id = u2.post_id
          where u2.organisation_id = p_organisation_id and u2.id = v_u.id
            and private.rate_key_part(coalesce(p.role, u2.rate_role)) = private.rate_key_part(v_rl.role)
            and private.rate_key_part(coalesce(p.band, u2.rate_band)) = private.rate_key_part(v_rl.band)
            and u2.unit = v_rl.unit
        ) then
        raise exception 'A Work Unit is priced at a rate line that isn''t its own on its day.'
          using errcode = 'MLIN7';
      end if;
      if v_site is distinct from v_u.site_id then
        raise exception 'A line bills one site.' using errcode = 'MLIN7';
      end if;
      if v_part = 'normal' then
        if (v_src ->> 'minutes')::integer <> v_u.quantity_minutes or (v_src ->> 'ot_minutes')::integer <> 0
          or (v_u.kind <> 'job' and v_u.quantity_minutes = 0) then
          raise exception 'A source''s minutes aren''t its Work Unit''s.' using errcode = 'MLIN7';
        end if;
      elsif (v_src ->> 'minutes')::integer <> 0 or (v_src ->> 'ot_minutes')::integer <> v_u.ot_minutes
        or v_u.ot_minutes = 0 then
        raise exception 'An overtime source''s minutes aren''t its Work Unit''s overtime.' using errcode = 'MLIN7';
      end if;
      begin
        insert into public.invoice_line_sources (
          organisation_id, invoice_id, line_id, contract_id, kind, work_unit_id, part, minutes,
          ot_minutes
        ) values (
          p_organisation_id, p_invoice_id, v_line_id, v_inv.contract_id, 'work_unit', v_u.id, v_part,
          (v_src ->> 'minutes')::integer, (v_src ->> 'ot_minutes')::integer
        );
      exception when unique_violation then
        raise exception 'A Work Unit is already on another invoice. Refresh the queue.'
          using errcode = 'MLIN8';
      end;
      v_count := v_count + 1;
      v_minutes := v_minutes + case when v_part = 'normal' then v_u.quantity_minutes else v_u.ot_minutes end;
      v_jobs := v_jobs + coalesce(v_u.quantity, 1);
    end loop;

    -- The amount follows from the sources and the rate, rounded once (pricing.ts).
    if v_kind not in ('manual', 'deposit', 'deposit_deduction', 'cost', 'milestone') and v_amount <> (case
      when v_kind = 'fixed' then v_amount
      when v_kind = 'overtime' or v_unit = 'hour' then private.billing_div_half_up(v_minutes::numeric * v_rate, 60)
      when v_unit = 'job' then v_jobs * v_rate
      else v_count::bigint * v_rate
    end) then
      raise exception 'A line''s amount doesn''t follow from its Work Units and rate.' using errcode = 'MLIN7';
    end if;
    if v_kind = 'fixed' and v_count <> 1 then
      raise exception 'A monthly line bills one day range.' using errcode = 'MLIN7';
    end if;

    v_sub := v_sub + v_amount;
    if (v_line ->> 'vatable')::boolean then
      v_vatable := v_vatable + v_amount;
      if v_kind <> 'deposit_deduction' then
        v_gross_vatable := v_gross_vatable + v_amount;
      end if;
    end if;
    v_ded_vat_sum := v_ded_vat_sum + coalesce(v_ded_vat, 0);
    v_wht_sum := v_wht_sum + v_wht;
  end loop;

  -- FP.5: a deposit invoice is its one deposit line.
  if v_inv.kind = 'deposit' and (v_deposit_lines <> 1 or v_other_lines <> 0) then
    raise exception 'A deposit invoice has one deposit line.' using errcode = 'MLDP2';
  end if;

  -- Totals: the sums, VAT once per invoice at the stored rate (standard only), WHT expected only
  -- from a client that deducts it, VAT withheld only by a client that withholds it. FP.5: with
  -- deposit deductions, VAT once on the gross VAT-able lines plus the deductions' VAT shares; the
  -- subtotal, the VAT-able amount and the lines' WHT stay at zero or above (MLDP4).
  v_total := p_draft -> 'totals';
  if v_inv.vat_treatment <> 'standard' then
    v_vatable := 0;
    v_gross_vatable := 0;
    v_ded_vat_sum := 0;
  end if;
  if v_sub < 0 or v_vatable < 0 or v_wht_sum < 0 then
    raise exception 'The deposits deducted are more than this invoice: deduct less of the deposit.'
      using errcode = 'MLDP4';
  end if;
  v_vat := case when v_inv.vat_treatment = 'standard'
    then private.billing_div_half_up(v_gross_vatable::numeric * v_inv.vat_rate_bps, 10000)
      + v_ded_vat_sum
    else 0 end;
  if v_vat < 0 then
    raise exception 'The deposits deducted are more than this invoice: deduct less of the deposit.'
      using errcode = 'MLDP4';
  end if;
  if (v_total ->> 'subtotal_kobo') is distinct from v_sub::text
    or (v_total ->> 'vatable_kobo') is distinct from v_vatable::text
    or (v_total ->> 'vat_kobo') is distinct from v_vat::text
    or (v_total ->> 'total_kobo') is distinct from (v_sub + v_vat)::text
    or (v_total ->> 'expected_wht_kobo') is distinct from
      (case when v_inv.client_deducts_wht = 'expected' then v_wht_sum else 0 end)::text
    or (v_total ->> 'expected_vat_withheld_kobo') is distinct from
      (case when v_inv.client_withholds_vat then v_vat else 0 end)::text then
    raise exception 'The draft''s totals aren''t the sums of its lines with VAT once.'
      using errcode = 'MLIN7';
  end if;
  -- Review L4: a deposit for a statement credit expects no more than the credit received (its
  -- total less the WHT and VAT the client keeps back).
  if v_inv.deposit_statement_line_id is not null and (v_sub + v_vat
      - case when v_inv.client_deducts_wht = 'expected' then v_wht_sum else 0 end
      - case when v_inv.client_withholds_vat then v_vat else 0 end) > (
        select l.amount_kobo from public.bank_statement_lines l
        where l.organisation_id = p_organisation_id and l.id = v_inv.deposit_statement_line_id
      ) then
    raise exception 'The deposit expects more than the statement credit received.' using errcode = 'MLDP6';
  end if;
  update public.invoices i
  set subtotal_kobo = v_sub, vatable_kobo = v_vatable, vat_kobo = v_vat, total_kobo = v_sub + v_vat,
      expected_wht_kobo = case when v_inv.client_deducts_wht = 'expected' then v_wht_sum else 0 end,
      expected_vat_withheld_kobo = case when v_inv.client_withholds_vat then v_vat else 0 end
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
end;
$$;

create or replace function private.post_invoice(
  p_organisation_id uuid,
  p_actor uuid,
  p_invoice_id uuid,
  p_issue_date date,
  p_inputs_sha256 text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv public.invoices%rowtype;
  v_org public.organisations%rowtype;
  v_client public.clients%rowtype;
  v_contract public.contracts%rowtype;
  v_today date;
  v_latest date;
  v_number text;
  v_value bigint;
  v_terms integer;
  v_bank uuid;
  v_vat_id uuid;
  v_vat_bps integer;
  v_bad integer;
  -- FP.3: when it is posted (the clock, after the bank account lock), and the moment the bank
  -- account is read at (that, or the end of a backdated issue day).
  v_posted_at timestamptz;
  v_at timestamptz;
  v_bank_now uuid;
  v_bank_changed timestamptz;
  -- FP.5: deposits.
  v_ded record;
  v_facts record;
  v_fig record;
  v_credit public.bank_statement_lines%rowtype;
  v_tax_on date;
begin
  perform private.invoice_server_actor(
    p_organisation_id, p_actor, array['owner', 'finance'],
    'Only an owner or Finance posts invoices.'
  );
  select i.* into v_inv from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id
  for update;
  if not found then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_inv.lifecycle <> 'draft' then
    raise exception 'This invoice is already %.', v_inv.lifecycle using errcode = 'MLINF';
  end if;
  -- The contract row first, then the advisory lock, in the order add_rate_card_version takes them
  -- (contract FOR UPDATE, then the lock): one posting or backdated rate change at a time.
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = v_inv.contract_id
  for share;
  perform pg_advisory_xact_lock(hashtextextended('invoice_contract:' || v_inv.contract_id::text, 0));
  if p_inputs_sha256 is null or p_inputs_sha256 <> v_inv.inputs_sha256 then
    raise exception 'Something changed since this draft was made: refresh it.' using errcode = 'MLIN9';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_issue_date is null or p_issue_date > v_today or p_issue_date < v_today - 7 then
    raise exception 'The issue date is today or up to 7 days back.' using errcode = 'MLINA';
  end if;
  if p_issue_date < v_inv.period_to then
    raise exception 'The issue date can''t be before the period ends (%).',
      to_char(v_inv.period_to, 'FMDD Mon YYYY') using errcode = 'MLINA';
  end if;

  select cl.* into v_client from public.clients cl
  where cl.organisation_id = p_organisation_id and cl.id = v_inv.client_id
  for share;

  -- The sources, under row locks: still approved billable work, with the minutes billed, each
  -- day still under the line's rate card version. A reopen waits for this posting, then refuses.
  perform 1 from public.work_units u
  where u.organisation_id = p_organisation_id
    and u.id in (
      select s.work_unit_id from public.invoice_line_sources s
      where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
        and s.kind = 'work_unit'
    )
  order by u.id
  for share of u;
  select count(*) into v_bad
  from public.invoice_line_sources s
  join public.invoice_lines l on l.organisation_id = s.organisation_id and l.id = s.line_id
  join public.rate_cards rc on rc.organisation_id = l.organisation_id and rc.id = l.rate_card_id
  left join public.work_units u on u.organisation_id = s.organisation_id and u.id = s.work_unit_id
  where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
    and (
      (s.kind = 'work_unit' and (
        u.status <> 'approved' or not u.billable
        or (s.part = 'normal' and s.minutes <> u.quantity_minutes)
        or (s.part = 'overtime' and s.ot_minutes <> u.ot_minutes)
        or rc.effective_from > u.work_date
        or (rc.effective_to is not null and rc.effective_to < u.work_date)
        or (v_contract.end_date is not null and u.work_date > v_contract.end_date)
      ))
      or (s.kind = 'fixed_period' and (
        rc.effective_from > s.period_from
        or (rc.effective_to is not null and rc.effective_to < s.period_to)
        or (v_contract.end_date is not null and s.period_to > v_contract.end_date)
      ))
    );
  if v_bad > 0 then
    raise exception 'Something changed since this draft was made: refresh it.' using errcode = 'MLIN9';
  end if;

  -- 7.4: the rebilled costs are still waiting on this contract in the period at the cost billed
  -- (not reversed, the materials still billed by the contract's terms), with the markup in force
  -- on the issue date. The cost entries are locked first: a reversal's reference to its entry
  -- takes a key-share lock, so it waits for this posting.
  perform 1 from public.cost_entries e
  where e.organisation_id = p_organisation_id
    and e.id in (
      select s.cost_entry_id from public.invoice_line_sources s
      where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
        and s.kind = 'cost_entry'
    )
  order by e.id
  for update of e;
  with ci as materialized (
    select i.* from private.rebillable_cost_items(
      p_organisation_id, v_inv.contract_id, p_invoice_id, v_inv.period_to
    ) i
  ),
  mk as (
    select t.markup_bps
    from private.rebill_terms_on(p_organisation_id, v_inv.contract_id, p_issue_date) t
  )
  select count(*) into v_bad
  from public.invoice_line_sources s
  join public.invoice_lines l on l.organisation_id = s.organisation_id and l.id = s.line_id
  cross join mk
  where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
    and s.kind in ('cost_entry', 'stock_movement')
    and (
      s.markup_bps <> mk.markup_bps
      or not exists (
        select 1 from ci
        where ci.source_kind = s.kind
          and ci.contract_id = v_inv.contract_id
          and ci.cost_entry_id is not distinct from s.cost_entry_id
          and ci.cost_month is not distinct from s.cost_month
          and ci.stock_movement_id is not distinct from s.stock_movement_id
          and ci.cost_kobo = s.cost_kobo
          and ci.description = l.description
          and ci.site_id is not distinct from l.site_id
          and ci.bill_date between v_inv.period_from and v_inv.period_to
      )
    );
  if v_bad > 0 then
    raise exception 'A rebilled cost changed since this draft was made: refresh it.'
      using errcode = 'MLIN9';
  end if;

  -- 8.5: the milestones are still approved, waiting on this contract in the period, at the
  -- amount, service type, WHT rate, description and site billed. The projects are locked first,
  -- as the milestone and review writers take them.
  perform 1 from public.projects pj
  where pj.organisation_id = p_organisation_id
    and pj.id in (
      select r.project_id from public.invoice_line_sources s
      join public.project_phase_reviews r
        on r.organisation_id = s.organisation_id and r.id = s.phase_review_id
      where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
        and s.kind = 'project_milestone'
    )
  order by pj.id
  for update of pj;
  with mi as materialized (
    select i.* from private.billable_milestone_items(
      p_organisation_id, v_inv.contract_id, p_invoice_id, v_inv.period_to
    ) i
  )
  select count(*) into v_bad
  from public.invoice_line_sources s
  join public.invoice_lines l on l.organisation_id = s.organisation_id and l.id = s.line_id
  where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
    and s.kind = 'project_milestone'
    and not exists (
      select 1 from mi
      where mi.review_id = s.phase_review_id
        and mi.contract_id = v_inv.contract_id
        and mi.amount_kobo = l.amount_kobo
        and mi.service_type = l.service_type
        and mi.wht_rate_bps = l.wht_rate_bps
        and mi.description = l.description
        and mi.site_id is not distinct from l.site_id
        and mi.bill_date between v_inv.period_from and v_inv.period_to
    );
  if v_bad > 0 then
    raise exception 'A milestone changed since this draft was made: refresh it.'
      using errcode = 'MLIN9';
  end if;

  -- FP.5: a deposit invoice is a services company's, and one for a statement credit still names
  -- an unmatched credit. A final invoice's deductions are each still within what is left of
  -- their deposit (excluding this invoice), at the same figures, under each deposit's lock taken
  -- in id order.
  if v_inv.kind = 'deposit' then
    if not private.is_services_company(p_organisation_id) then
      raise exception 'Deposit invoices are for services companies.' using errcode = 'MLDP1';
    end if;
    -- Review L5: the credit is read FOR SHARE, so a match or an ignore waits for this posting.
    if v_inv.deposit_statement_line_id is not null then
      select l.* into v_credit from public.bank_statement_lines l
      where l.organisation_id = p_organisation_id and l.id = v_inv.deposit_statement_line_id
      for share;
    end if;
    if v_inv.deposit_statement_line_id is not null and (
      v_credit.id is null or v_credit.direction <> 'credit' or v_credit.status <> 'new'
      or exists (
        select 1 from public.payments p
        where p.organisation_id = p_organisation_id
          and p.statement_line_id = v_inv.deposit_statement_line_id
      )
    ) then
      raise exception 'That statement credit was matched or ignored since this draft was made. Discard the draft.'
        using errcode = 'MLDP6';
    end if;
  end if;
  for v_ded in
    select l.* from public.invoice_lines l
    where l.organisation_id = p_organisation_id and l.invoice_id = p_invoice_id
      and l.kind = 'deposit_deduction'
    order by l.deposit_invoice_id
  loop
    perform private.deposit_lock(v_ded.deposit_invoice_id);
    select f.* into v_facts
    from private.deposit_facts(p_organisation_id, v_ded.deposit_invoice_id, p_invoice_id) f;
    if v_facts.invoice_id is null or v_facts.contract_id <> v_inv.contract_id
      or v_facts.vat_treatment <> v_inv.vat_treatment or v_facts.vat_rate_bps <> v_inv.vat_rate_bps
      or v_facts.client_deducts_wht <> v_inv.client_deducts_wht
      or v_facts.client_withholds_vat <> v_inv.client_withholds_vat
      or v_facts.available_kobo < -v_ded.amount_kobo then
      raise exception 'A deposit this invoice deducts changed since the draft was made: refresh it.'
        using errcode = 'MLIN9';
    end if;
    -- Review M2: only what the client has paid of the deposit is deducted (a payment reversed
    -- since the draft refuses here).
    if v_facts.deductible_kobo < -v_ded.amount_kobo then
      raise exception 'Only what the client has paid of deposit % is deducted. Record its payment in Collections first, or deduct less.',
        v_facts.number using errcode = 'MLDP7';
    end if;
    select g.* into v_fig
    from private.deposit_deduction_figures(
      p_organisation_id, v_ded.deposit_invoice_id, p_invoice_id, -v_ded.amount_kobo
    ) g;
    if v_fig.vat_kobo <> v_ded.deduction_vat_kobo or v_fig.wht_kobo <> v_ded.expected_wht_kobo then
      raise exception 'A deposit this invoice deducts changed since the draft was made: refresh it.'
        using errcode = 'MLIN9';
    end if;
  end loop;

  -- The VAT treatment and rate on the issue date, and the client's tax settings, are the draft's.
  -- FP.5 (review L2): a deposit received by transfer, those on its date of payment (its tax
  -- point; confirm with the accountant).
  v_tax_on := coalesce(v_inv.deposit_paid_on, p_issue_date);
  select r.id, r.rate_bps into v_vat_id, v_vat_bps
  from private.invoice_vat_rate(p_organisation_id, v_tax_on) r;
  if private.invoice_vat_treatment(p_organisation_id, v_inv.contract_id, v_tax_on)
      is distinct from v_inv.vat_treatment
    or v_vat_bps is distinct from v_inv.vat_rate_bps
    or v_client.deducts_wht <> v_inv.client_deducts_wht
    or v_client.withholds_vat <> v_inv.client_withholds_vat
    or (v_inv.vat_treatment in ('exempt', 'zero_rated')
        and v_contract.vat_reference is distinct from v_inv.vat_reference) then
    raise exception 'The VAT or the client''s tax settings on that issue date aren''t the draft''s: refresh it.'
      using errcode = 'MLIN9';
  end if;

  select o.* into v_org from public.organisations o where o.id = p_organisation_id;
  if v_org.tin is null then
    raise exception 'Add your company''s TIN in Settings > Company first: every invoice prints it.'
      using errcode = 'MLINC';
  end if;
  if not exists (
    select 1 from public.client_contacts cc
    where cc.organisation_id = p_organisation_id and cc.client_id = v_inv.client_id
      and cc.status = 'active' and cc.role in ('billing', 'ops')
  ) then
    raise exception 'Add a billing contact for this client first.' using errcode = 'MLIND';
  end if;
  -- FP.3 (security review, medium): lock the company's bank account rows that can change state
  -- (on hold or in use) before reading which one is in force, so a cancel or an activation in
  -- flight finishes first; then read at the clock, not the transaction's start, so an account
  -- whose hold ended while this waited is read as it now stands. posted_at is that clock moment,
  -- so the PDF, which reads at least(posted_at, end of the issue day), reads the same account
  -- (private.invoice_document_bank_at). Rows on hold are locked before the one in use, the order
  -- private.apply_due_org_bank_accounts takes them in, so the two never deadlock.
  perform 1
  from public.organisation_bank_accounts a
  where a.organisation_id = p_organisation_id
    and a.status in ('approved', 'active')
  order by a.status = 'active', a.id
  for share;
  -- posted_at is the clock moment read after the lock above (money review L3), not now(): the
  -- PDF reads the account in force at posted_at, so it reads the one this posting checked.
  v_posted_at := clock_timestamp();
  v_at := least(
    v_posted_at,
    ((p_issue_date + 1)::timestamp at time zone coalesce(v_org.timezone, 'Africa/Lagos'))
      - interval '1 microsecond'
  );
  select a.id into v_bank
  from private.org_bank_account_in_force(p_organisation_id, v_at) a;
  if v_bank is null then
    raise exception 'Your company has no bank account in force on that day. Add it in Settings first.'
      using errcode = 'MLINE';
  end if;
  -- FP.3 (money review M3): a backdated issue date must not print an account that another has
  -- since replaced (clients would pay into an account the company has moved off). The account
  -- in force on the issue day must still be the one in force now, at the same clock.
  select a.id, a.applies_after into v_bank_now, v_bank_changed
  from private.org_bank_account_in_force(p_organisation_id, v_posted_at) a;
  if v_bank_now is distinct from v_bank then
    raise exception 'Your company bank account changed on %, after this issue date. Use today''s date, or % or later, so the invoice shows the account in use.',
      to_char(v_bank_changed at time zone coalesce(v_org.timezone, 'Africa/Lagos'), 'FMDD Mon YYYY'),
      to_char(v_bank_changed at time zone coalesce(v_org.timezone, 'Africa/Lagos'), 'FMDD Mon YYYY')
      using errcode = 'MLINO';
  end if;

  -- The number, inside this transaction: the sequence row stays locked until commit, so postings
  -- are one at a time and a refusal after this point gives the number back.
  v_number := private.next_billing_number(p_organisation_id, 'invoice');
  v_value := substring(v_number from '[0-9]+$')::bigint;
  select max(i.issue_date) into v_latest
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.lifecycle = 'posted';
  if v_latest is not null and p_issue_date < v_latest then
    raise exception 'The issue date can''t be before the latest posted invoice''s (%).',
      to_char(v_latest, 'FMDD Mon YYYY') using errcode = 'MLINA';
  end if;
  v_terms := coalesce(v_contract.billing_terms_days, v_client.billing_terms_days, v_org.payment_terms_days);

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.invoice_write', 'on', true);
  update public.invoices i
  set lifecycle = 'posted',
      number = v_number,
      number_value = v_value,
      issue_date = p_issue_date,
      terms_days = v_terms,
      due_date = p_issue_date + v_terms,
      organisation_bank_account_id = v_bank,
      -- The version in force on the issue date (the rate is the draft's, checked above).
      vat_rate_id = v_vat_id,
      supplier_legal_name = coalesce(v_org.legal_name, v_org.name),
      supplier_trading_name = v_org.trading_name,
      supplier_rc_number = v_org.rc_number,
      supplier_tin = v_org.tin,
      supplier_address = v_org.address,
      client_legal_name = coalesce(v_client.legal_name, v_client.name),
      client_address = v_client.billing_address,
      client_tin = v_client.tin,
      contract_reference = v_contract.reference,
      contract_name = v_contract.name,
      posted_by = p_actor,
      posted_at = v_posted_at
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  perform set_config('metalira.invoice_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'invoice.posted', 'invoices', p_invoice_id,
    jsonb_build_object('lifecycle', 'draft'),
    jsonb_build_object(
      'lifecycle', 'posted', 'number', v_number, 'issue_date', p_issue_date,
      'due_date', p_issue_date + v_terms, 'total_kobo', v_inv.total_kobo::text,
      'inputs_sha256', v_inv.inputs_sha256, 'kind', v_inv.kind
    )
  );
  return jsonb_build_object(
    'invoice_id', p_invoice_id, 'number', v_number, 'issue_date', p_issue_date,
    'due_date', p_issue_date + v_terms, 'total_kobo', v_inv.total_kobo::text
  );
end;
$$;

create or replace function private.post_credit_note(
  p_organisation_id uuid,
  p_invoice_id uuid,
  p_lines jsonb,
  p_reason text,
  p_expected_total_kobo text,
  p_expected_outstanding_kobo text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_credit_editor(p_organisation_id);
  v_reason text := private.credit_text(p_reason, 3, 500, true);
  v_inv public.invoices%rowtype;
  v_e jsonb;
  v_line public.invoice_lines%rowtype;
  v_amount bigint;
  v_bill boolean;
  v_left bigint;
  v_wht_left bigint;
  v_wht bigint;
  v_pos integer := 0;
  v_id uuid := gen_random_uuid();
  v_number text;
  v_subtotal bigint := 0;
  v_vatable bigint := 0;
  v_vat bigint := 0;
  v_vat_left bigint;
  v_line_wht bigint := 0;
  v_exp_wht bigint;
  v_inv_wht_left bigint;
  v_exp_vat_withheld bigint;
  v_total bigint;
  v_clears boolean;
  v_outstanding bigint;
  v_release bigint;
  v_wht_recorded bigint;
  v_vat_recorded bigint;
  v_wht_kept_so_far bigint;
  v_vat_kept_so_far bigint;
  v_wht_kept bigint;
  v_vat_kept bigint;
  v_wht_left_expected bigint;
  v_vat_left_expected bigint;
  v_to_credit bigint;
  v_freed integer := 0;
  v_rows jsonb := '[]'::jsonb;
  -- FP.5: deposits.
  v_deposit_available bigint;
  v_deposit_vat_left bigint;
  v_deposit_wht_left bigint;
  v_deposit_credit bigint;
  v_deductions integer := 0;
  v_left_after bigint;
  v_dep uuid;
begin
  if p_invoice_id is null or p_lines is null or jsonb_typeof(p_lines) <> 'array'
    or jsonb_array_length(p_lines) not between 1 and 500 then
    raise exception 'Choose the lines to credit.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_lines) e
    where jsonb_typeof(e) <> 'object'
      or coalesce(e ->> 'line_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or coalesce(jsonb_typeof(e -> 'bill_again'), 'boolean') <> 'boolean'
  ) or (select count(distinct e ->> 'line_id') from jsonb_array_elements(p_lines) e)
       <> jsonb_array_length(p_lines) then
    raise exception 'Choose each line once.' using errcode = '22023';
  end if;

  -- Credit notes and payments of a company take turns (6.5's lock), and the invoice is locked
  -- before its balance is read, so a credit note beside an allocation never settles an invoice
  -- past its total.
  perform private.payment_lock(p_organisation_id);
  select i.* into v_inv
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id
  for update;
  if v_inv.id is null then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_inv.lifecycle <> 'posted' then
    raise exception 'Only a posted invoice is credited. Discard a draft instead.' using errcode = 'MLCX1';
  end if;
  v_outstanding := private.invoice_outstanding(p_organisation_id, p_invoice_id);
  -- FP.5: the deposits this invoice is or deducts, locked in id order before what is left of them
  -- is read (drafting, refreshing and posting take the same locks).
  for v_dep in
    select x.id from (
      select p_invoice_id as id where v_inv.kind = 'deposit'
      union
      select l.deposit_invoice_id from public.invoice_lines l
      where l.organisation_id = p_organisation_id and l.invoice_id = p_invoice_id
        and l.kind = 'deposit_deduction'
    ) x
    order by x.id
  loop
    perform private.deposit_lock(v_dep);
  end loop;
  if v_inv.kind = 'deposit' then
    select f.available_kobo, f.vat_left_kobo, f.wht_left_kobo
    into v_deposit_available, v_deposit_vat_left, v_deposit_wht_left
    from private.deposit_facts(p_organisation_id, p_invoice_id, null) f;
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.credit_note_write', v_id::text, true);

  for v_e in
    select e from jsonb_array_elements(p_lines) e
    join public.invoice_lines l
      on l.organisation_id = p_organisation_id and l.invoice_id = p_invoice_id
     and l.id::text = e ->> 'line_id'
    order by l.position
  loop
    select l.* into v_line
    from public.invoice_lines l
    where l.organisation_id = p_organisation_id and l.invoice_id = p_invoice_id
      and l.id = (v_e ->> 'line_id')::uuid;
    v_amount := private.payment_kobo(v_e -> 'amount_kobo');
    v_bill := coalesce((v_e ->> 'bill_again')::boolean, false);
    select v_line.amount_kobo + coalesce(sum(cl.amount_kobo), 0),
           v_line.expected_wht_kobo + coalesce(sum(cl.expected_wht_kobo), 0)
    into v_left, v_wht_left
    from public.credit_note_lines cl
    where cl.organisation_id = p_organisation_id and cl.invoice_line_id = v_line.id;
    if v_line.kind = 'deposit_deduction' then
      -- FP.5: a deposit deduction (negative) is given back only in full (p_lines names its size),
      -- never billed again, and only by a credit note that clears the invoice (checked below).
      -- The credit note line is then positive: the deposit is free again.
      if v_left >= 0 or v_bill or v_amount <> -v_left then
        raise exception 'A deposit deduction is credited only in full, with the rest of the invoice.'
          using errcode = 'MLDP5';
      end if;
      v_amount := v_left;
      v_wht := -v_wht_left;
      v_deductions := v_deductions + 1;
    else
      if v_amount <= 0 or v_amount > v_left then
        raise exception 'That is more than is left to credit on line %.', v_line.position using errcode = 'MLCX2';
      end if;
      if v_bill and (v_amount <> v_left or v_line.kind in ('manual', 'deposit')) then
        raise exception 'Only a line with Work Units or days, credited in full, can be billed again.'
          using errcode = 'MLCX3';
      end if;
      -- 7.4: a rebilled cost credited in full goes back to the unbilled queue (its source stops
      -- standing, as "bill again"); a part credit keeps it billed. 8.5: so does a milestone.
      if v_line.kind in ('cost', 'milestone') then
        v_bill := v_amount = v_left;
      end if;
      -- FP.5: a deposit is credited only as far as no final invoice deducts it.
      if v_line.kind = 'deposit' and v_amount > coalesce(v_deposit_available, 0) then
        raise exception 'A final invoice deducts part of this deposit: credit at most what is left of it, or credit the final invoice first.'
          using errcode = 'MLDP5';
      end if;
      -- 6.0's creditLine: WHT half away from zero, capped at what the line has left; a credit
      -- that clears the line takes exactly the rest.
      v_wht := case
        when v_amount = v_left then -v_wht_left
        else greatest(private.billing_div_half_away(-v_amount::numeric * v_line.wht_rate_bps, 10000), -v_wht_left)
      end;
      -- FP.5 (money review M1): a deposit's credit is measured against what no final invoice
      -- deducts: the rest of it takes exactly the WHT left, a part is capped at it (the VAT
      -- likewise, below), so deductions and credits together give back exactly the deposit's.
      if v_line.kind = 'deposit' then
        v_deposit_credit := v_amount;
        v_wht := case
          when v_amount = v_deposit_available then -v_deposit_wht_left
          else greatest(v_wht, -v_deposit_wht_left)
        end;
      end if;
    end if;
    v_pos := v_pos + 1;
    v_subtotal := v_subtotal - v_amount;
    if v_line.vatable then
      v_vatable := v_vatable - v_amount;
    end if;
    v_line_wht := v_line_wht + v_wht;
    v_rows := v_rows || jsonb_build_object(
      'line_id', v_line.id, 'position', v_pos, 'amount_kobo', v_amount::text,
      'wht_kobo', v_wht::text, 'vatable', v_line.vatable, 'bill_again', v_bill
    );
  end loop;
  if v_pos <> jsonb_array_length(p_lines) then
    raise exception 'A line isn''t on this invoice.' using errcode = 'MLCX1';
  end if;

  -- 6.0's creditNoteTotals, at the invoice's own treatment and rate: VAT once on the credited
  -- VAT-able amount, half away from zero, capped at the invoice's VAT left; a credit note that
  -- leaves nothing on any line takes exactly the VAT left.
  select not exists (
    select 1 from public.invoice_lines l
    where l.organisation_id = p_organisation_id and l.invoice_id = p_invoice_id
      and l.amount_kobo + coalesce((
        select sum(cl.amount_kobo) from public.credit_note_lines cl
        where cl.organisation_id = p_organisation_id and cl.invoice_line_id = l.id
      ), 0) - coalesce((
        select sum((r ->> 'amount_kobo')::bigint) from jsonb_array_elements(v_rows) r
        where r ->> 'line_id' = l.id::text
      ), 0) <> 0
  ) into v_clears;
  -- FP.5: what the invoice's lines still stand for never goes below zero (a final invoice's
  -- other lines can't be credited past its deposit deductions), a deduction is given back only
  -- with the rest of the invoice, and a credit note always takes something off.
  select coalesce(sum(l.amount_kobo + coalesce((
    select sum(cl.amount_kobo) from public.credit_note_lines cl
    where cl.organisation_id = p_organisation_id and cl.invoice_line_id = l.id
  ), 0)), 0) + v_subtotal
  into v_left_after
  from public.invoice_lines l
  where l.organisation_id = p_organisation_id and l.invoice_id = p_invoice_id;
  if v_left_after < 0 then
    raise exception 'That credits more than this invoice charges after its deposit. Credit the whole invoice instead.'
      using errcode = 'MLDP5';
  end if;
  if v_deductions > 0 and not v_clears then
    raise exception 'A deposit deduction is credited only in full, with the rest of the invoice.'
      using errcode = 'MLDP5';
  end if;
  -- Money review M3: a final invoice that a 100% deposit brings to nothing still reverses, with a
  -- note of nothing that gives its deductions back and clears it.
  if v_subtotal > 0 or (v_subtotal = 0 and not (v_deductions > 0 and v_clears)) then
    raise exception 'This invoice has nothing left to credit.' using errcode = 'MLDP5';
  end if;
  if v_inv.vat_treatment = 'standard' then
    select v_inv.vat_kobo + coalesce(sum(cn.vat_kobo), 0) into v_vat_left
    from public.credit_notes cn
    where cn.organisation_id = p_organisation_id and cn.invoice_id = p_invoice_id;
    v_vat := case
      when v_clears then -v_vat_left
      else greatest(private.billing_div_half_away(v_vatable::numeric * v_inv.vat_rate_bps, 10000), -v_vat_left)
    end;
    -- FP.5 (money review M1): a deposit's VAT, as its WHT above.
    if v_deposit_credit is not null then
      v_vat := case
        when v_deposit_credit = v_deposit_available then -v_deposit_vat_left
        else greatest(v_vat, -v_deposit_vat_left)
      end;
    end if;
  else
    v_vatable := 0;
    v_vat := 0;
  end if;
  if v_inv.client_deducts_wht = 'expected' then
    select v_inv.expected_wht_kobo + coalesce(sum(cn.expected_wht_kobo), 0) into v_inv_wht_left
    from public.credit_notes cn
    where cn.organisation_id = p_organisation_id and cn.invoice_id = p_invoice_id;
    v_exp_wht := greatest(v_line_wht, -v_inv_wht_left);
  else
    v_exp_wht := 0;
  end if;
  v_exp_vat_withheld := case when v_inv.client_withholds_vat then v_vat else 0 end;
  v_total := v_subtotal + v_vat;
  if p_expected_total_kobo is null or p_expected_total_kobo !~ '^[0-9]{1,15}$'
    or p_expected_total_kobo::bigint <> -v_total then
    raise exception 'The credit note''s figures changed. Review it again.' using errcode = 'MLCX4';
  end if;
  -- What the invoice owed when the person looked: a payment or credit applied since changes how
  -- the credit note is released (to the client's credit or not), so it is shown again first.
  if p_expected_outstanding_kobo is null or p_expected_outstanding_kobo !~ '^[0-9]{1,15}$'
    or p_expected_outstanding_kobo::bigint <> v_outstanding then
    raise exception 'The invoice was paid or credited since you looked. Review it again.'
      using errcode = 'MLCX4';
  end if;

  -- Beyond what the invoice still owed (the accountant): WHT the client deducted is kept, VAT it
  -- withheld too, and the rest (net cash plus the VAT adjustment) goes to the client's credit.
  -- Recorded WHT (and VAT withheld) belongs first to what the invoice still stands for after this
  -- note; only the part beyond that is kept here (money review H1), so the client never gets cash
  -- credit for WHT it never paid in cash, and the invoice left shows no false variance.
  v_release := greatest(0, -v_total - v_outstanding);
  v_wht_kept := 0;
  v_vat_kept := 0;
  if v_release > 0 then
    select coalesce(sum(pa.wht_kobo), 0), coalesce(sum(pa.vat_withheld_kobo), 0)
    into v_wht_recorded, v_vat_recorded
    from public.payment_allocations pa
    where pa.organisation_id = p_organisation_id and pa.invoice_id = p_invoice_id;
    select coalesce(sum(cn.wht_kept_kobo), 0), coalesce(sum(cn.vat_kept_kobo), 0)
    into v_wht_kept_so_far, v_vat_kept_so_far
    from public.credit_notes cn
    where cn.organisation_id = p_organisation_id and cn.invoice_id = p_invoice_id;
    select case when v_inv.client_deducts_wht = 'expected'
             then v_inv.expected_wht_kobo + coalesce(sum(cn.expected_wht_kobo), 0) + v_exp_wht
             else 0 end,
           case when v_inv.client_withholds_vat
             then v_inv.expected_vat_withheld_kobo + coalesce(sum(cn.expected_vat_withheld_kobo), 0)
               + v_exp_vat_withheld
             else 0 end
    into v_wht_left_expected, v_vat_left_expected
    from public.credit_notes cn
    where cn.organisation_id = p_organisation_id and cn.invoice_id = p_invoice_id;
    v_wht_kept := greatest(0, least(
      v_release, v_wht_recorded - v_wht_kept_so_far - greatest(0, v_wht_left_expected)
    ));
    v_vat_kept := greatest(0, least(
      v_release - v_wht_kept, v_vat_recorded - v_vat_kept_so_far - greatest(0, v_vat_left_expected)
    ));
  end if;
  v_to_credit := v_release - v_wht_kept - v_vat_kept;

  v_number := private.next_billing_number(p_organisation_id, 'credit_note');
  insert into public.credit_notes (
    id, organisation_id, invoice_id, client_id, number, number_value, issue_date, reason,
    subtotal_kobo, vatable_kobo, vat_rate_bps, vat_kobo, total_kobo, expected_wht_kobo,
    expected_vat_withheld_kobo, outstanding_before_kobo, wht_kept_kobo, vat_kept_kobo,
    to_credit_kobo, created_by
  ) values (
    v_id, p_organisation_id, p_invoice_id, v_inv.client_id, v_number,
    substring(v_number from 4)::bigint, private.org_today(p_organisation_id), v_reason,
    v_subtotal, v_vatable, v_inv.vat_rate_bps, v_vat, v_total, v_exp_wht, v_exp_vat_withheld,
    v_outstanding, v_wht_kept, v_vat_kept, v_to_credit, v_uid
  );
  insert into public.credit_note_lines (
    organisation_id, credit_note_id, invoice_id, invoice_line_id, position, amount_kobo,
    expected_wht_kobo, vatable, bill_again
  )
  select p_organisation_id, v_id, p_invoice_id, (r ->> 'line_id')::uuid, (r ->> 'position')::integer,
         -(r ->> 'amount_kobo')::bigint, (r ->> 'wht_kobo')::bigint, (r ->> 'vatable')::boolean,
         (r ->> 'bill_again')::boolean
  from jsonb_array_elements(v_rows) r;

  -- Bill again: the lines' sources stop standing (the sources guard checks this credit note, and
  -- its flag is set only around this one statement).
  perform set_config('metalira.credit_note_bill_again', v_id::text, true);
  with freed as (
    update public.invoice_line_sources s
    set stands = false
    where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id and s.stands
      and s.line_id in (
        select cl.invoice_line_id from public.credit_note_lines cl
        where cl.organisation_id = p_organisation_id and cl.credit_note_id = v_id and cl.bill_again
      )
    returning 1
  )
  select count(*) into v_freed from freed;
  perform set_config('metalira.credit_note_bill_again', '', true);

  if v_to_credit > 0 then
    perform set_config('metalira.payment_write', 'on', true);
    insert into public.client_credit_entries (
      organisation_id, client_id, kind, credit_note_id, amount_kobo, actor_id, reason
    ) values (
      p_organisation_id, v_inv.client_id, 'credit_note', v_id, v_to_credit, v_uid,
      'Credit note ' || v_number
    );
    perform set_config('metalira.payment_write', '', true);
  end if;
  perform set_config('metalira.credit_note_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    p_organisation_id, v_uid, 'billing.credit_note_posted', 'credit_notes', v_id,
    jsonb_build_object('invoice_id', p_invoice_id, 'outstanding_kobo', v_outstanding::text),
    jsonb_build_object(
      'number', v_number, 'lines', v_rows, 'subtotal_kobo', v_subtotal::text,
      'vat_kobo', v_vat::text, 'total_kobo', v_total::text, 'expected_wht_kobo', v_exp_wht::text,
      'wht_kept_kobo', v_wht_kept::text, 'vat_kept_kobo', v_vat_kept::text,
      'to_credit_kobo', v_to_credit::text, 'sources_freed', v_freed
    ),
    v_reason
  );
  return v_id;
end;
$$;
