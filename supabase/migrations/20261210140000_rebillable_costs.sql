-- Slice 7.4: rebillable costs on invoices (docs/PHASE_7.md "7.4 Rebillable costs on invoices" and
-- "What 7.4 built"; CLAUDE.md rules 1 to 5). No migration in production is edited: the drafting,
-- posting and crediting functions are restated below from their latest definitions
-- (20261206030000_deposits.sql, which kept FP.3, AC.1 and AC.2), every line kept, with the 7.4
-- lines marked "7.4".
--
-- 1. contract_rebill_terms: a contract's rebill terms as dated versions (rule 3), insert-only:
--    the markup on rebilled costs (0 to 100%, default 0% with no row: owner question 4) and
--    whether materials issued to its sites are rebilled (default no). The version in force on a
--    day is the one with the latest effective_from on or before it (a correction on the same day
--    is a newer row, the latest written wins). Written only by set_contract_rebill_terms (owner,
--    super admin or Finance, from today, with a reason; audited).
-- 2. What waits in the unbilled queue (private.rebillable_cost_items, read by the server through
--    public.rebillable_cost_inputs): every rebillable cost entry (7.1) that no reversal cancels,
--    one row a month for a monthly one up to today, the whole amount once for a one-off or a
--    spread; and every materials issue (7.2) to a site whose one live contract there bills
--    materials on the issue date (equipment that went to costs is a cost entry, not an issue).
--    Each waits on one contract: a cost tagged to a contract waits on it (once it is live); one
--    tagged to a site or client, on the one live contract covering that site or client on its
--    date; otherwise it is listed as waiting for a contract, never billed. It is billed in the
--    period holding its date (clamped to the contract's go-live and end dates).
-- 3. Each one is its own invoice line of kind `cost` ("Materials: Bleach 10 L", or the cost's
--    description), amount = cost + cost x markup, rounded half up once per line (rule 1), VAT-able
--    at the invoice's treatment, service type goods (2% WHT) for materials and reimbursed cost
--    (0% WHT) for other costs, with its site when it has one. Its one source names the cost entry
--    and month or the movement, with the cost and the markup used. A cost is on one standing
--    source at most (unique indexes), so it is billed once.
-- 4. write_invoice_draft_lines checks every cost line against the queue as the database sees it;
--    post_invoice checks again under a lock on the cost entries (a reversal waits for the
--    posting) and with the markup in force on the issue date; post_credit_note returns a cost line
--    credited in full to the queue (its source stops standing, as "bill again").
--
-- Refusals (SQLSTATE): MLRB1 rebill terms are kept as written; MLRB2 the terms (markup, date,
-- contract ended); MLIN7, MLIN8 and MLIN9 as for every line; 42501 the wrong role; MLAR1 a
-- hidden area.

-- ---------------------------------------------------------------------------
-- 1. contract_rebill_terms
-- ---------------------------------------------------------------------------

create table public.contract_rebill_terms (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  contract_id uuid not null,
  effective_from date not null,
  -- Basis points on the cost: 0 (at cost) to 10,000 (cost plus 100%).
  markup_bps integer not null
    constraint contract_rebill_terms_markup_range check (markup_bps between 0 and 10000),
  rebill_materials boolean not null default false,
  reason text not null
    constraint contract_rebill_terms_reason_text check (
      reason = btrim(reason)
      and char_length(reason) between 3 and 500
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and reason !~* '(://|www\.)'
    ),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint contract_rebill_terms_organisation_id_id_key unique (organisation_id, id),
  constraint contract_rebill_terms_contract_fkey foreign key (organisation_id, contract_id)
    references public.contracts (organisation_id, id)
);

create index contract_rebill_terms_contract_idx
  on public.contract_rebill_terms (organisation_id, contract_id, effective_from desc, created_at desc);

comment on table public.contract_rebill_terms is
  'Slice 7.4: a contract''s rebill terms as dated versions (markup on rebilled costs, whether materials issued are rebilled). Insert-only; the version in force on a day is the latest effective_from on or before it, the latest written first. Written only by set_contract_rebill_terms.';

-- Insert-only, and only through set_contract_rebill_terms (a transaction-local flag), for every
-- role, the secret key and the table owner included.
create function private.contract_rebill_terms_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'Rebill terms are kept as written. Add a new version instead.'
      using errcode = 'MLRB1';
  end if;
  if coalesce(current_setting('metalira.rebill_terms_write', true), '') <> 'on' then
    raise exception 'Rebill terms are set only from the contract page.' using errcode = 'MLRB1';
  end if;
  new.created_at := now();
  return new;
end;
$$;

revoke all on function private.contract_rebill_terms_guard() from public, anon, authenticated;

create trigger contract_rebill_terms_guard before insert or update or delete
  on public.contract_rebill_terms
  for each row execute function private.contract_rebill_terms_guard();
alter table public.contract_rebill_terms enable always trigger contract_rebill_terms_guard;

create trigger contract_rebill_terms_no_truncate before truncate on public.contract_rebill_terms
  for each statement execute function private.billing_no_truncate();
alter table public.contract_rebill_terms enable always trigger contract_rebill_terms_no_truncate;

create trigger contract_rebill_terms_audit after insert on public.contract_rebill_terms
  for each row execute function private.audit_row_change();

alter table public.contract_rebill_terms enable row level security;

-- Read by those who read contracts' billing: owner, super admin (through its packs), admin,
-- Finance and operations managers.
create policy contract_rebill_terms_select on public.contract_rebill_terms for select
  to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager']))
  );

revoke all on table public.contract_rebill_terms from anon, authenticated, service_role;
grant select on table public.contract_rebill_terms to authenticated, service_role;

-- CR.4: read with the contract and its invoices; written only by the definer below, which
-- checks the areas.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values (
  'contract_rebill_terms', '{clients,unbilled,invoices,revenue}', null, null, false, null
);

create policy contract_rebill_terms_area on public.contract_rebill_terms as restrictive for select
  to authenticated
  using (
    organisation_id not in (
      select private.hidden_all_area_org_ids(array['clients', 'unbilled', 'invoices', 'revenue'])
    )
  );

-- The version in force on p_on (no row: 0% and no materials).
create function private.rebill_terms_on(p_organisation_id uuid, p_contract_id uuid, p_on date)
returns table (markup_bps integer, rebill_materials boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(t.markup_bps, 0), coalesce(t.rebill_materials, false)
  from (select 1) d
  left join lateral (
    select r.markup_bps, r.rebill_materials
    from public.contract_rebill_terms r
    where r.organisation_id = p_organisation_id and r.contract_id = p_contract_id
      and r.effective_from <= p_on
    order by r.effective_from desc, r.created_at desc, r.id desc
    limit 1
  ) t on true
$$;

revoke all on function private.rebill_terms_on(uuid, uuid, date) from public, anon, authenticated;

-- Sets a contract's rebill terms from p_effective_from (today up to a year ahead): owner, super
-- admin or Finance, with Clients and Invoices shown. The contract row is locked, so a posting of
-- its invoices (which reads it FOR SHARE) never runs beside a change of terms.
create function private.set_contract_rebill_terms(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_effective_from date,
  p_markup_bps integer,
  p_rebill_materials boolean,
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
  v_today date;
  v_contract public.contracts%rowtype;
  v_reason text := private.tax_clean_text(p_reason, 500);
  v_before record;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance']) then
    raise exception 'Only an owner or Finance sets what a contract rebills.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'clients');
  perform private.assert_area_visible(p_organisation_id, 'invoices');
  v_today := private.org_today(p_organisation_id);
  if p_effective_from is null or p_effective_from < v_today or p_effective_from > v_today + 366 then
    raise exception 'Rebill terms start today or later, up to a year ahead.' using errcode = 'MLRB2';
  end if;
  if p_markup_bps is null or p_markup_bps not between 0 and 10000 then
    raise exception 'The markup is 0 to 100%%.' using errcode = 'MLRB2';
  end if;
  if v_reason is null or char_length(v_reason) < 3 then
    raise exception 'Say why, in 3 to 500 characters, with no web addresses.' using errcode = '22023';
  end if;
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = p_contract_id
  for update;
  if v_contract.id is null then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  if v_contract.status = 'ended' then
    raise exception 'This contract has ended; its rebill terms are kept.' using errcode = 'MLRB2';
  end if;
  select t.* into v_before from private.rebill_terms_on(p_organisation_id, p_contract_id, p_effective_from) t;
  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.rebill_terms_write', 'on', true);
  insert into public.contract_rebill_terms (
    organisation_id, contract_id, effective_from, markup_bps, rebill_materials, reason, created_by
  ) values (
    p_organisation_id, p_contract_id, p_effective_from, p_markup_bps,
    coalesce(p_rebill_materials, false), v_reason, v_uid
  )
  returning id into v_id;
  perform set_config('metalira.rebill_terms_write', '', true);
  perform private.log_audit_impl(
    p_organisation_id, 'billing.contract_rebill_terms_set', 'contracts', p_contract_id,
    jsonb_build_object('markup_bps', v_before.markup_bps, 'rebill_materials', v_before.rebill_materials),
    jsonb_build_object(
      'terms_id', v_id, 'effective_from', p_effective_from, 'markup_bps', p_markup_bps,
      'rebill_materials', coalesce(p_rebill_materials, false)
    ),
    v_reason
  );
  return jsonb_build_object('id', v_id);
end;
$$;

revoke all on function private.set_contract_rebill_terms(uuid, uuid, date, integer, boolean, text)
  from public, anon;
grant execute on function private.set_contract_rebill_terms(uuid, uuid, date, integer, boolean, text)
  to authenticated;

create function public.set_contract_rebill_terms(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_effective_from date,
  p_markup_bps integer,
  p_rebill_materials boolean,
  p_reason text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_contract_rebill_terms(
    p_organisation_id, p_contract_id, p_effective_from, p_markup_bps, p_rebill_materials, p_reason
  )
$$;

revoke all on function public.set_contract_rebill_terms(uuid, uuid, date, integer, boolean, text)
  from public, anon;
grant execute on function public.set_contract_rebill_terms(uuid, uuid, date, integer, boolean, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Invoice lines and sources of kind cost
-- ---------------------------------------------------------------------------

alter table public.invoice_lines drop constraint invoice_lines_kind_value;
alter table public.invoice_lines add constraint invoice_lines_kind_value check (
  kind in ('work', 'overtime', 'fixed', 'job', 'manual', 'deposit', 'deposit_deduction', 'cost')
);
alter table public.invoice_lines drop constraint invoice_lines_unit_value;
alter table public.invoice_lines add constraint invoice_lines_unit_value check (
  unit in ('shift', 'hour', 'visit', 'month', 'job', 'overtime_hour', 'manual', 'deposit',
    'deposit_deduction', 'cost')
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
    -- 7.4: a rebilled cost, one cost a line, its site when it has one.
    when kind = 'cost' then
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
    else unit = 'manual'
  end
);
alter table public.invoice_lines drop constraint invoice_lines_site_needed;
alter table public.invoice_lines add constraint invoice_lines_site_needed check (
  case
    when kind in ('work', 'overtime', 'job') then site_id is not null
    when kind = 'cost' then true
    else site_id is null
  end
);

alter table public.invoice_line_sources
  add column cost_entry_id uuid,
  add column stock_movement_id uuid,
  -- The month of the cost entry this source bills (a monthly cost bills each month once).
  add column cost_month date,
  -- The cost and the markup (basis points) the line was priced from.
  add column cost_kobo bigint,
  add column markup_bps integer,
  add constraint invoice_line_sources_cost_entry_fkey foreign key (organisation_id, cost_entry_id)
    references public.cost_entries (organisation_id, id),
  add constraint invoice_line_sources_stock_movement_fkey
    foreign key (organisation_id, stock_movement_id)
    references public.stock_movements (organisation_id, id);

alter table public.invoice_line_sources drop constraint invoice_line_sources_kind_value;
alter table public.invoice_line_sources add constraint invoice_line_sources_kind_value check (
  kind in ('work_unit', 'fixed_period', 'cost_entry', 'stock_movement')
);
alter table public.invoice_line_sources drop constraint invoice_line_sources_shape;
alter table public.invoice_line_sources add constraint invoice_line_sources_shape check (
  case kind
    when 'work_unit' then
      work_unit_id is not null and part is not null and period_from is null and period_to is null
      and (part = 'normal' or minutes = 0)
      and num_nonnulls(cost_entry_id, stock_movement_id, cost_month, cost_kobo, markup_bps) = 0
    when 'fixed_period' then
      work_unit_id is null and part is null and minutes = 0 and ot_minutes = 0
      and period_from is not null and period_to is not null and period_from <= period_to
      and num_nonnulls(cost_entry_id, stock_movement_id, cost_month, cost_kobo, markup_bps) = 0
    when 'cost_entry' then
      cost_entry_id is not null and cost_month is not null
      and extract(day from cost_month) = 1
      and stock_movement_id is null
      and work_unit_id is null and part is null and minutes = 0 and ot_minutes = 0
      and period_from is null and period_to is null
      and cost_kobo between 1 and 1000000000000 and markup_bps between 0 and 10000
    else
      stock_movement_id is not null and cost_entry_id is null and cost_month is null
      and work_unit_id is null and part is null and minutes = 0 and ot_minutes = 0
      and period_from is null and period_to is null
      and cost_kobo between 1 and 1000000000000 and markup_bps between 0 and 10000
  end
);

-- A cost (an entry's month, or a materials issue) is on one standing line at most: billed once.
create unique index invoice_line_sources_cost_entry_once
  on public.invoice_line_sources (organisation_id, cost_entry_id, cost_month)
  where stands and kind = 'cost_entry';
create unique index invoice_line_sources_stock_movement_once
  on public.invoice_line_sources (organisation_id, stock_movement_id)
  where stands and kind = 'stock_movement';

-- ---------------------------------------------------------------------------
-- 3. What waits to be rebilled
-- ---------------------------------------------------------------------------

-- Rebillable costs and materials issued, up to p_up_to, that no standing source of another
-- invoice than p_invoice_id bills; for one contract (p_contract_id) or, with null, every one
-- including those waiting for a contract (contract_id null, waiting_reason set):
--   contract_not_live  tagged to a contract that isn't live yet
--   no_contract        no live contract covers its site or client on its date
--   several_contracts  more than one does
--   worker             tagged to a person (tag it to a site, contract or client to bill it)
-- bill_date is the item's date inside the contract's go-live and end dates: the period that
-- holds it bills it.
create function private.rebillable_cost_items(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_invoice_id uuid,
  p_up_to date
)
returns table (
  source_kind text,
  cost_entry_id uuid,
  stock_movement_id uuid,
  cost_month date,
  item_date date,
  bill_date date,
  contract_id uuid,
  site_id uuid,
  cost_kobo bigint,
  description text,
  service_type text,
  wht_rate_bps integer,
  waiting_reason text
)
language sql
stable
security definer
set search_path = ''
as $$
  with live as (
    select c.id, c.client_id, c.go_live_date, c.end_date
    from public.contracts c
    where c.organisation_id = p_organisation_id
      and c.status in ('active', 'ended')
      and c.go_live_date is not null
  ),
  entries as (
    select e.*
    from public.cost_entries e
    where e.organisation_id = p_organisation_id
      and e.rebillable
      and e.reverses_id is null
      and e.tag_kind <> 'overhead'
      and not exists (
        select 1 from public.cost_entries r
        where r.organisation_id = e.organisation_id and r.reverses_id = e.id
      )
  ),
  months as (
    select e.id as entry_id, e.tag_kind, e.site_id, e.contract_id as tagged_contract_id,
           e.client_id, e.description, e.schedule, e.amount_kobo,
           m.month::date as cost_month,
           case when m.month::date = e.start_month then e.entry_date else m.month::date end
             as item_date
    from entries e
    cross join lateral generate_series(
      e.start_month::timestamp,
      (case when e.schedule = 'recurring_monthly'
        then least(
          coalesce(e.end_month, date_trunc('month', p_up_to)::date),
          date_trunc('month', p_up_to)::date
        )
        else e.start_month end)::timestamp,
      interval '1 month'
    ) as m (month)
  ),
  cost_rows as (
    select 'cost_entry'::text as source_kind, mo.entry_id as cost_entry_id,
           null::uuid as stock_movement_id, mo.cost_month, mo.item_date,
           case when k.n = 1 then k.one end as contract_id,
           case when mo.tag_kind = 'site' then mo.site_id end as site_id,
           mo.amount_kobo as cost_kobo,
           mo.description || case when mo.schedule = 'recurring_monthly'
             then ' (' || to_char(mo.cost_month, 'FMMon YYYY') || ')' else '' end as description,
           'reimbursed_cost'::text as service_type,
           0 as wht_rate_bps,
           case
             when k.n = 1 then null
             when mo.tag_kind = 'worker' then 'worker'
             when mo.tag_kind = 'contract' then 'contract_not_live'
             when k.n = 0 then 'no_contract'
             else 'several_contracts'
           end as waiting_reason
    from months mo
    cross join lateral (
      select count(*) as n, (array_agg(l.id order by l.id))[1] as one
      from live l
      where case mo.tag_kind
        when 'contract' then l.id = mo.tagged_contract_id
        when 'site' then l.go_live_date <= mo.item_date
          and (l.end_date is null or l.end_date >= mo.item_date)
          and exists (
            select 1 from public.contract_sites cs
            where cs.organisation_id = p_organisation_id and cs.contract_id = l.id
              and cs.site_id = mo.site_id
          )
        when 'client' then l.client_id = mo.client_id and l.go_live_date <= mo.item_date
          and (l.end_date is null or l.end_date >= mo.item_date)
        else false
      end
    ) k
    where mo.item_date <= p_up_to
      and not exists (
        select 1 from public.invoice_line_sources s
        where s.organisation_id = p_organisation_id and s.stands and s.kind = 'cost_entry'
          and s.cost_entry_id = mo.entry_id and s.cost_month = mo.cost_month
          and s.invoice_id is distinct from p_invoice_id
      )
  ),
  material_rows as (
    select 'stock_movement'::text as source_kind, null::uuid as cost_entry_id,
           m.id as stock_movement_id, null::date as cost_month, m.movement_date as item_date,
           case when k.n = 1 then k.one end as contract_id,
           m.site_id,
           -m.value_kobo as cost_kobo,
           'Materials: ' || i.name || ' ' || q.qty || ' ' || case i.unit
             when 'litre' then 'L'
             when 'kg' then 'kg'
             when 'metre' then 'm'
             when 'box' then case when q.qty = '1' then 'box' else 'boxes' end
             else i.unit || case when q.qty = '1' then '' else 's' end
           end as description,
           'goods'::text as service_type,
           200 as wht_rate_bps,
           case when k.n = 1 then null else 'several_contracts' end as waiting_reason
    from public.stock_movements m
    join public.items i on i.organisation_id = m.organisation_id and i.id = m.item_id
    cross join lateral (
      select trim_scale((-m.qty_milli)::numeric / 1000)::text as qty
    ) q
    cross join lateral (
      select count(*) as n, (array_agg(l.id order by l.id))[1] as one
      from live l
      where l.go_live_date <= m.movement_date
        and (l.end_date is null or l.end_date >= m.movement_date)
        and exists (
          select 1 from public.contract_sites cs
          where cs.organisation_id = p_organisation_id and cs.contract_id = l.id
            and cs.site_id = m.site_id
        )
        and (select t.rebill_materials
             from private.rebill_terms_on(p_organisation_id, l.id, m.movement_date) t)
    ) k
    where m.organisation_id = p_organisation_id
      and m.kind = 'issue'
      and m.cost_entry_id is null
      and m.site_id is not null
      and m.value_kobo < 0
      and m.movement_date <= p_up_to
      and k.n >= 1
      and not exists (
        select 1 from public.invoice_line_sources s
        where s.organisation_id = p_organisation_id and s.stands and s.kind = 'stock_movement'
          and s.stock_movement_id = m.id
          and s.invoice_id is distinct from p_invoice_id
      )
  ),
  all_rows as (
    select * from cost_rows
    union all
    select * from material_rows
  )
  select r.source_kind, r.cost_entry_id, r.stock_movement_id, r.cost_month, r.item_date,
         case when l.id is null then null
           else least(greatest(r.item_date, l.go_live_date),
             coalesce(l.end_date, greatest(r.item_date, l.go_live_date))) end,
         r.contract_id, r.site_id, r.cost_kobo, r.description, r.service_type, r.wht_rate_bps,
         r.waiting_reason
  from all_rows r
  left join live l on l.id = r.contract_id
  where (p_contract_id is null or r.contract_id = p_contract_id)
$$;

revoke all on function private.rebillable_cost_items(uuid, uuid, uuid, date)
  from public, anon, authenticated;

-- The server's read (the unbilled queue and the draft's inputs): the items above as text kobo,
-- and every contract's rebill terms versions in order (seq: later wins on the same date), for
-- owner, admin, Finance and operations managers who show Unbilled or Invoices.
-- Items that will be billed (waiting_reason null) become invoice lines, so Unbilled or Invoices
-- is enough for them. Items that only wait are the Costs and Stores areas' records (review M1,
-- Claude default under the owner's delegation, 11 Dec 2026): a waiting cost entry is returned
-- only when the member's role shows Costs, a waiting materials issue only when it shows Stores.
create function private.rebillable_cost_inputs(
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
  v_costs boolean;
  v_stores boolean;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t see unbilled work.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['unbilled', 'invoices']);
  v_costs := not private.member_area_hidden(p_organisation_id, private.session_uid(), 'costs');
  v_stores := not private.member_area_hidden(p_organisation_id, private.session_uid(), 'stores');
  v_today := private.org_today(p_organisation_id);
  -- Nothing waits after today: a later day reads as today.
  v_up_to := least(coalesce(p_up_to, v_today), v_today);
  return jsonb_build_object(
    'up_to', v_up_to,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'source_kind', i.source_kind,
        'cost_entry_id', i.cost_entry_id,
        'stock_movement_id', i.stock_movement_id,
        'cost_month', i.cost_month,
        'item_date', i.item_date,
        'bill_date', i.bill_date,
        'contract_id', i.contract_id,
        'site_id', i.site_id,
        'cost_kobo', i.cost_kobo::text,
        'description', i.description,
        'service_type', i.service_type,
        'wht_rate_bps', i.wht_rate_bps,
        'waiting_reason', i.waiting_reason
      ) order by i.item_date, i.source_kind, coalesce(i.cost_entry_id, i.stock_movement_id),
        i.cost_month)
      from private.rebillable_cost_items(p_organisation_id, p_contract_id, p_invoice_id, v_up_to) i
      where i.waiting_reason is null
        or (i.source_kind = 'cost_entry' and v_costs)
        or (i.source_kind = 'stock_movement' and v_stores)
    ), '[]'::jsonb),
    'terms', coalesce((
      select jsonb_agg(jsonb_build_object(
        'contract_id', t.contract_id,
        'effective_from', t.effective_from,
        'markup_bps', t.markup_bps,
        'rebill_materials', t.rebill_materials,
        'seq', t.seq
      ) order by t.contract_id, t.seq)
      from (
        select r.contract_id, r.effective_from, r.markup_bps, r.rebill_materials,
               row_number() over (
                 partition by r.contract_id order by r.effective_from, r.created_at, r.id
               )::integer as seq
        from public.contract_rebill_terms r
        where r.organisation_id = p_organisation_id
          and (p_contract_id is null or r.contract_id = p_contract_id)
      ) t
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function private.rebillable_cost_inputs(uuid, uuid, uuid, date) from public, anon;
grant execute on function private.rebillable_cost_inputs(uuid, uuid, uuid, date) to authenticated;

create function public.rebillable_cost_inputs(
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
  select private.rebillable_cost_inputs(p_organisation_id, p_contract_id, p_invoice_id, p_up_to)
$$;

revoke all on function public.rebillable_cost_inputs(uuid, uuid, uuid, date) from public, anon;
grant execute on function public.rebillable_cost_inputs(uuid, uuid, uuid, date) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Writing a draft's figures (its latest definition, 20261206030000, every line kept; plus
--    rebilled cost lines)
-- ---------------------------------------------------------------------------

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

    v_count := 0;
    v_minutes := 0;
    v_jobs := 0;
    for v_src in select e from jsonb_array_elements(v_line -> 'sources') e loop
      -- 7.4: a cost line's source is written above.
      exit when v_kind = 'cost';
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
    if v_kind not in ('manual', 'deposit', 'deposit_deduction', 'cost') and v_amount <> (case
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


-- ---------------------------------------------------------------------------
-- 5. Posting (its latest definition, 20261206030000, every line kept: FP.3's bank account lock,
--    clock and replaced-account refusal, FP.5's deposit checks; plus the rebilled costs)
-- ---------------------------------------------------------------------------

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


-- ---------------------------------------------------------------------------
-- 6. Crediting (its latest definition, 20261206030000, every rule kept; plus a rebilled cost
--    credited in full goes back to the queue)
-- ---------------------------------------------------------------------------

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
      -- standing, as "bill again"); a part credit keeps it billed.
      if v_line.kind = 'cost' then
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


-- ---------------------------------------------------------------------------
-- 7. Overhead's revenue basis leaves out rebilled costs (its latest definition,
--    20261210130000, every line kept; review L1)
-- ---------------------------------------------------------------------------

-- A rebilled cost line (kind cost) passes a cost through to the client, so it isn't a site's
-- revenue for sharing overhead: the invoice lines and the credit note lines on them leave out
-- kind cost, as they leave out a deposit deduction. The margins screens still count it as
-- revenue (Claude default under the owner's delegation, 11 Dec 2026). Owner, grants and
-- search_path unchanged.
create or replace function private.overhead_basis(p_organisation_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_from date;
  v_to date;
  v_rows jsonb;
  v_uid uuid := private.session_uid();
  v_hours boolean;
  v_revenue boolean;
begin
  perform private.assert_overhead_member(
    p_organisation_id, private.session_uid(), private.overhead_reader_packs(),
    'Your role can''t read overhead.'
  );
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Choose a start on or before the end.' using errcode = '22023';
  end if;
  v_from := date_trunc('month', p_from)::date;
  v_to := (date_trunc('month', p_to) + interval '1 month')::date - 1;
  if v_to >= (v_from + interval '12 months')::date then
    raise exception 'Choose 12 months or less.' using errcode = '22023';
  end if;
  v_hours := exists (
      select 1 from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = v_uid
        and m.packs::text[] && array['owner', 'super_admin', 'admin', 'hr', 'ops_manager']
    )
    and not private.member_area_hidden(p_organisation_id, v_uid, 'timesheets');
  v_revenue := exists (
      select 1 from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = v_uid
        and m.packs::text[] && array['owner', 'super_admin', 'admin', 'finance', 'ops_manager']
    )
    and not private.member_area_hidden(p_organisation_id, v_uid, 'invoices');

  with client_sites as (
    select s.id
    from public.sites s
    where s.organisation_id = p_organisation_id and s.kind is distinct from 'office'
  ),
  days as (
    select date_trunc('month', l.work_date)::date as mo, l.site_id as s, l.worker_id as w,
      (l.worked_minutes + l.ot_minutes)::bigint as m
    from public.timesheet_lines l
    join client_sites cs on cs.id = l.site_id
    where v_hours
      and l.organisation_id = p_organisation_id
      and l.status = 'approved'
      and l.work_date between v_from and v_to
      and l.worked_minutes + l.ot_minutes > 0
  ),
  hours as (
    select d.mo, d.s, sum(d.m)::bigint as m, count(distinct d.w)::integer as hc
    from days d
    group by d.mo, d.s
  ),
  lines as (
    select date_trunc('month', i.period_to)::date as mo, il.site_id as s, il.amount_kobo::bigint as k
    from public.invoices i
    join public.invoice_lines il
      on il.organisation_id = i.organisation_id and il.invoice_id = i.id
    join client_sites cs on cs.id = il.site_id
    where v_revenue
      and i.organisation_id = p_organisation_id
      and i.lifecycle = 'posted'
      and i.kind = 'regular'
      and il.kind <> 'deposit_deduction'
      and il.kind <> 'cost'
      and i.period_to between v_from and v_to
    union all
    -- credit_note_lines.amount_kobo is stored negative (review H1).
    select date_trunc('month', i.period_to)::date, il.site_id, cl.amount_kobo::bigint
    from public.credit_note_lines cl
    join public.invoices i on i.organisation_id = cl.organisation_id and i.id = cl.invoice_id
    join public.invoice_lines il
      on il.organisation_id = cl.organisation_id and il.id = cl.invoice_line_id
    join client_sites cs on cs.id = il.site_id
    where v_revenue
      and cl.organisation_id = p_organisation_id
      and i.lifecycle = 'posted'
      and i.kind = 'regular'
      and il.kind <> 'deposit_deduction'
      and il.kind <> 'cost'
      and i.period_to between v_from and v_to
  ),
  rev as (
    select x.mo, x.s, sum(x.k)::bigint as k from lines x group by x.mo, x.s
  ),
  keys as (
    select h.mo, h.s from hours h
    union
    select r.mo, r.s from rev r
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'month', to_char(k.mo, 'YYYY-MM-DD'),
      'siteId', k.s,
      'approvedMinutes', case when v_hours then coalesce(h.m, 0) end,
      'headcount', case when v_hours then coalesce(h.hc, 0) end,
      'revenueKobo', case when v_revenue then coalesce(r.k, 0)::text end
    ) order by k.mo, k.s::text collate "C"), '[]'::jsonb)
  into v_rows
  from keys k
  left join hours h on h.mo = k.mo and h.s = k.s
  left join rev r on r.mo = k.mo and r.s = k.s;
  return jsonb_build_object('hoursShown', v_hours, 'revenueShown', v_revenue, 'rows', v_rows);
end;
$$;

revoke all on function private.overhead_basis(uuid, date, date) from public, anon;
grant execute on function private.overhead_basis(uuid, date, date) to authenticated;
