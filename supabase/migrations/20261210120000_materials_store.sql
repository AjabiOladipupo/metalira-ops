-- Slice 7.2: the materials store (docs/PHASE_7.md "7.2 Materials store" and "What 7.2 built";
-- docs/DATA_MODEL.md "Materials store"; CLAUDE.md rules 1, 2 and 4). Every function here is new
-- except private.app_areas(), restated with the new area; no migration in production is edited.
--
-- 1. stores: a store at a site or an office of the company, with an optional keeper (a member).
--    Renamed, given a keeper or archived through save_store; never deleted.
-- 2. items: what a company stocks (unit, reorder level, an equipment flag, an optional direct
--    cost category). Suggested per sector on request (seed_stock_items), as cost categories are.
-- 3. stock_movements: an insert-only ledger (rule 4). Purchase, issue to a site, return from a
--    site, transfer out and in (one pair, one transfer_id, the same value), adjustment and
--    write-off. Quantity in thousandths of a unit (qty_milli, signed: in positive, out negative),
--    value in kobo (rule 1), signed the same way. On hand and its value are never columns: they
--    are the sums of the ledger (public.stock_on_hand, invoker, under RLS).
-- 4. Weighted average in ONE function, private.stock_average_value: a movement valued at the
--    store's moving average takes value x quantity / on hand, rounded half up (away from zero)
--    once per movement; taking everything takes the whole value, so every rounding's remainder
--    stays in the store and the value on hand is always the sum of the movement values. Beyond
--    what is on hand (an override), the rest is valued at a fallback unit cost. The pure twin is
--    src/lib/materials/stock.ts (fixture fixtures/materials/three-sites.json).
-- 5. stock_counts and stock_count_lines: a count records what was found; each difference posts
--    an adjustment movement with the count's reason. Insert-only.
-- 6. An issue (or transfer out, write-off or downward adjustment) below zero is refused unless an
--    owner, super admin or operations manager overrides it with a reason.
-- 7. Equipment (items.is_equipment) issued at more than N100,000 a unit (owner question 3,
--    default) is not a materials issue: the movement takes it out of the store and a cost entry
--    spread over 12 months is logged for the site through 7.1's private.cost_entry_write; the
--    movement keeps its cost_entry_id, so 7.5 never counts it twice.
--
-- Who (owner question 5, default): owner, super admin and the operations manager set up stores
-- and items, move stock in any store and override; a store's keeper moves stock and counts in
-- that store. Readers: those, plus Finance and admin; a keeper reads their own stores. Written only
-- by the definer functions below (role, area and company checked in each), audited by row
-- triggers.
--
-- A new CR.4 area `stores` (the Stores page; each sidebar item is its own area): custom roles
-- that show Costs are backfilled to show Stores too (one audit row per company).
--
-- Refusals (SQLSTATE), mapped in src/server/materials/stock.ts:
--   MLSK1 movements, counts and lines are kept as written   MLSK2 the store or item (missing,
--   archived, name taken, never deleted)   MLSK3 not enough on hand   MLSK4 an override needs an
--   owner, super admin or operations manager and a reason   MLSK5 equipment going to costs needs
--   an owner, super admin or operations manager   MLSK6 equipment needs a direct cost category
--   MLSK7 the site or the other store   MLSK8 the keeper   MLSK9 the date   MLSKA the count's lines
--   (and the ledger moved since the counter saw it)   MLSKB a return of equipment that went to costs
--   42501 the wrong role; MLAR1 Stores hidden; 22023 an invalid quantity, amount or text

-- ---------------------------------------------------------------------------------------------
-- 0. The `stores` area
-- ---------------------------------------------------------------------------------------------

create or replace function private.app_areas()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'roster', 'attendance', 'timesheets', 'people', 'team', 'leave', 'payroll', 'clients',
    'projects', 'unbilled', 'invoices', 'collections', 'revenue', 'costs', 'stores', 'settings'
  ]
$$;

alter table public.custom_roles disable trigger custom_roles_audit;
with changed as (
  update public.custom_roles r
  set areas = (
    select array_agg(a.area order by a.ord)
    from unnest(private.app_areas()) with ordinality as a(area, ord)
    where a.area = any (r.areas) or a.area = 'stores'
  )
  where 'costs' = any (r.areas) and not ('stores' = any (r.areas))
  returning r.organisation_id, r.id
)
insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after,
  reason)
select c.organisation_id, null, 'custom_roles.areas_backfilled', 'custom_roles', null,
  null,
  jsonb_build_object('role_ids', jsonb_agg(c.id order by c.id), 'added', '["stores"]'::jsonb),
  'Roles that show Costs show the new Stores page too (slice 7.2)'
from changed c
group by c.organisation_id;
alter table public.custom_roles enable trigger custom_roles_audit;

-- ---------------------------------------------------------------------------------------------
-- 1. stores
-- ---------------------------------------------------------------------------------------------

create table public.stores (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null
    constraint stores_name_text check (
      name = btrim(name)
      and char_length(name) between 2 and 80
      and name !~ '[\x01-\x1f\x7f-\x9f<>]'
      and name !~* '(://|www\.)'
    ),
  -- The site or office it is at.
  site_id uuid not null,
  -- The member who keeps it, or null. Checked when set (MLSK8); no foreign key, so removing a
  -- member never fails here (a removed member's id matches no one).
  keeper_membership_id uuid,
  status text not null default 'active'
    constraint stores_status_value check (status in ('active', 'archived')),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint stores_organisation_id_id_key unique (organisation_id, id),
  constraint stores_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id)
);

create unique index stores_name_key on public.stores (organisation_id, lower(name));

comment on table public.stores is
  'Materials stores (slice 7.2): at a site or office, with an optional keeper. Renamed or archived, never deleted. Written only through save_store.';

-- ---------------------------------------------------------------------------------------------
-- 2. items
-- ---------------------------------------------------------------------------------------------

create table public.items (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null
    constraint items_name_text check (
      name = btrim(name)
      and char_length(name) between 2 and 80
      and name !~ '[\x01-\x1f\x7f-\x9f<>]'
      and name !~* '(://|www\.)'
    ),
  unit text not null
    constraint items_unit_value check (
      unit in ('piece', 'litre', 'kg', 'pack', 'roll', 'box', 'pair', 'metre', 'set')
    ),
  is_equipment boolean not null default false,
  -- Thousandths of a unit; 0 never warns.
  reorder_level_milli bigint not null default 0
    constraint items_reorder_level_range check (reorder_level_milli between 0 and 1000000000000),
  -- The direct cost category an equipment issue is logged under (7.1), or null.
  category_id uuid,
  sector text
    constraint items_sector_value check (
      sector is null
      or sector in ('common', 'security_facility', 'cleaning', 'staffing', 'field_sales', 'logistics')
    ),
  status text not null default 'active'
    constraint items_status_value check (status in ('active', 'archived')),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint items_organisation_id_id_key unique (organisation_id, id),
  constraint items_category_fkey foreign key (organisation_id, category_id)
    references public.cost_categories (organisation_id, id)
);

create unique index items_name_key on public.items (organisation_id, lower(name));

comment on table public.items is
  'Stock items (slice 7.2): unit, reorder level, equipment flag and an optional direct cost category. Suggested per sector on request. Renamed or archived, never deleted. Written only through save_stock_item and seed_stock_items.';

-- Stores and items are archived, never deleted.
create function private.stores_items_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'A store or item is archived, never deleted.' using errcode = 'MLSK2';
end;
$$;

revoke all on function private.stores_items_guard() from public, anon, authenticated;

create trigger stores_guard before delete on public.stores
  for each row execute function private.stores_items_guard();
create trigger stores_no_truncate before truncate on public.stores
  for each statement execute function private.stores_items_guard();
alter table public.stores enable always trigger stores_guard;
alter table public.stores enable always trigger stores_no_truncate;
create trigger stores_audit after insert or update on public.stores
  for each row execute function private.audit_row_change();

create trigger items_guard before delete on public.items
  for each row execute function private.stores_items_guard();
create trigger items_no_truncate before truncate on public.items
  for each statement execute function private.stores_items_guard();
alter table public.items enable always trigger items_guard;
alter table public.items enable always trigger items_no_truncate;
create trigger items_audit after insert or update on public.items
  for each row execute function private.audit_row_change();

-- ---------------------------------------------------------------------------------------------
-- 3. stock_counts, stock_count_lines and stock_movements
-- ---------------------------------------------------------------------------------------------

create table public.stock_counts (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  store_id uuid not null,
  counted_on date not null,
  note text
    constraint stock_counts_note_text check (
      note is null
      or (
        note = btrim(note)
        and char_length(note) between 3 and 500
        and note !~ '[\x01-\x1f\x7f-\x9f<>]'
        and note !~* '(://|www\.)'
      )
    ),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint stock_counts_organisation_id_id_key unique (organisation_id, id),
  constraint stock_counts_store_fkey foreign key (organisation_id, store_id)
    references public.stores (organisation_id, id)
);

create index stock_counts_store_idx on public.stock_counts (organisation_id, store_id, counted_on);

comment on table public.stock_counts is
  'Stock counts (slice 7.2): what was found in a store on a day. Insert-only; each difference posts an adjustment movement.';

create table public.stock_count_lines (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  count_id uuid not null,
  item_id uuid not null,
  -- The ledger's on hand when the count was posted, and what was counted (thousandths).
  expected_qty_milli bigint not null,
  counted_qty_milli bigint not null
    constraint stock_count_lines_counted_range check (counted_qty_milli between 0 and 1000000000000),
  created_at timestamptz not null default now(),
  constraint stock_count_lines_organisation_id_id_key unique (organisation_id, id),
  constraint stock_count_lines_item_once unique (count_id, item_id),
  constraint stock_count_lines_count_fkey foreign key (organisation_id, count_id)
    references public.stock_counts (organisation_id, id),
  constraint stock_count_lines_item_fkey foreign key (organisation_id, item_id)
    references public.items (organisation_id, id)
);

comment on table public.stock_count_lines is
  'Stock count lines (slice 7.2): an item''s expected and counted quantity. Insert-only.';

create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  store_id uuid not null,
  item_id uuid not null,
  kind text not null
    constraint stock_movements_kind_value check (
      kind in ('purchase', 'issue', 'return', 'transfer_out', 'transfer_in', 'adjustment', 'write_off')
    ),
  -- Thousandths of a unit: positive in, negative out.
  qty_milli bigint not null,
  -- Kobo a whole unit this movement was valued at (a purchase's own; else the average used).
  unit_cost_kobo bigint not null
    constraint stock_movements_unit_cost_range check (unit_cost_kobo between 0 and 1000000000000),
  -- Kobo, signed as the quantity: the sum over a store and item is the value on hand.
  value_kobo bigint not null
    constraint stock_movements_value_range check (value_kobo between -1000000000000 and 1000000000000),
  currency text not null default 'NGN'
    constraint stock_movements_currency_value check (currency = 'NGN'),
  movement_date date not null,
  -- The site an issue goes to or a return comes from.
  site_id uuid,
  -- The pair of a transfer: one out and one in.
  transfer_id uuid,
  -- The count an adjustment came from.
  count_id uuid,
  -- An equipment issue logged as a spread cost (7.1) instead of a materials issue.
  cost_entry_id uuid
    constraint stock_movements_cost_entry_id_key unique,
  supplier text
    constraint stock_movements_supplier_text check (
      supplier is null
      or (
        supplier = btrim(supplier)
        and char_length(supplier) between 2 and 120
        and supplier !~ '[\x01-\x1f\x7f-\x9f<>]'
        and supplier !~* '(://|www\.)'
      )
    ),
  reason text
    constraint stock_movements_reason_text check (
      reason is null
      or (
        reason = btrim(reason)
        and char_length(reason) between 3 and 500
        and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
        and reason !~* '(://|www\.)'
      )
    ),
  below_zero_override boolean not null default false,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint stock_movements_organisation_id_id_key unique (organisation_id, id),
  constraint stock_movements_transfer_pair unique (transfer_id, kind),
  constraint stock_movements_store_fkey foreign key (organisation_id, store_id)
    references public.stores (organisation_id, id),
  constraint stock_movements_item_fkey foreign key (organisation_id, item_id)
    references public.items (organisation_id, id),
  constraint stock_movements_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id),
  constraint stock_movements_count_fkey foreign key (organisation_id, count_id)
    references public.stock_counts (organisation_id, id),
  constraint stock_movements_cost_entry_fkey foreign key (organisation_id, cost_entry_id)
    references public.cost_entries (organisation_id, id),
  constraint stock_movements_qty_shape check (
    qty_milli between -1000000000000 and 1000000000000
    and (
      (kind in ('purchase', 'return', 'transfer_in') and qty_milli > 0)
      or (kind in ('issue', 'transfer_out', 'write_off') and qty_milli < 0)
      or (kind = 'adjustment' and qty_milli <> 0)
    )
  ),
  constraint stock_movements_links_shape check (
    ((kind in ('issue', 'return')) = (site_id is not null))
    and ((kind in ('transfer_out', 'transfer_in')) = (transfer_id is not null))
    and (count_id is null or kind = 'adjustment')
    and (cost_entry_id is null or kind = 'issue')
    and (supplier is null or kind = 'purchase')
  ),
  constraint stock_movements_reason_needed check (
    reason is not null
    or (kind not in ('adjustment', 'write_off') and not below_zero_override)
  )
);

create index stock_movements_store_item_idx
  on public.stock_movements (organisation_id, store_id, item_id, created_at);
create index stock_movements_site_idx
  on public.stock_movements (organisation_id, site_id, movement_date) where site_id is not null;

comment on table public.stock_movements is
  'Stock ledger (slice 7.2): insert-only. Quantity in thousandths (signed), value in kobo (signed); on hand and its value are the sums. Out movements are valued at the store''s moving weighted average (private.stock_average_value). Corrections are new movements.';

-- Movements, counts and lines are never changed or deleted, by anyone (rule 4).
create function private.stock_ledger_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Stock records are kept as written. Record a new movement instead.'
    using errcode = 'MLSK1';
end;
$$;

revoke all on function private.stock_ledger_guard() from public, anon, authenticated;

create trigger stock_movements_guard before update or delete on public.stock_movements
  for each row execute function private.stock_ledger_guard();
create trigger stock_movements_no_truncate before truncate on public.stock_movements
  for each statement execute function private.stock_ledger_guard();
alter table public.stock_movements enable always trigger stock_movements_guard;
alter table public.stock_movements enable always trigger stock_movements_no_truncate;
create trigger stock_movements_audit after insert on public.stock_movements
  for each row execute function private.cost_audit_insert();

create trigger stock_counts_guard before update or delete on public.stock_counts
  for each row execute function private.stock_ledger_guard();
create trigger stock_counts_no_truncate before truncate on public.stock_counts
  for each statement execute function private.stock_ledger_guard();
alter table public.stock_counts enable always trigger stock_counts_guard;
alter table public.stock_counts enable always trigger stock_counts_no_truncate;
create trigger stock_counts_audit after insert on public.stock_counts
  for each row execute function private.cost_audit_insert();

create trigger stock_count_lines_guard before update or delete on public.stock_count_lines
  for each row execute function private.stock_ledger_guard();
create trigger stock_count_lines_no_truncate before truncate on public.stock_count_lines
  for each statement execute function private.stock_ledger_guard();
alter table public.stock_count_lines enable always trigger stock_count_lines_guard;
alter table public.stock_count_lines enable always trigger stock_count_lines_no_truncate;
create trigger stock_count_lines_audit after insert on public.stock_count_lines
  for each row execute function private.cost_audit_insert();

-- ---------------------------------------------------------------------------------------------
-- 4. Who: managers, keepers and readers
-- ---------------------------------------------------------------------------------------------

-- Set up stores and items, move stock anywhere and override below zero (owner question 5).
create function private.stock_manager_packs()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['owner', 'super_admin', 'ops_manager']
$$;

-- Who may be named a store's keeper.
create function private.stock_keeper_packs()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['owner', 'super_admin', 'admin', 'finance', 'ops_manager', 'line_manager']
$$;

revoke all on function private.stock_manager_packs() from public, anon;
revoke all on function private.stock_keeper_packs() from public, anon;
grant execute on function private.stock_manager_packs() to authenticated, service_role;
grant execute on function private.stock_keeper_packs() to authenticated, service_role;

-- The stores the signed-in member keeps (for the policies; a definer, so no policy recursion).
create function private.my_kept_store_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select s.id
  from public.stores s
  join public.memberships m
    on m.organisation_id = s.organisation_id and m.id = s.keeper_membership_id
  where m.user_id = (select private.session_uid())
    and m.packs::text[] && private.stock_keeper_packs()
$$;

-- The companies where the signed-in member keeps a store.
create function private.my_keeper_org_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select distinct s.organisation_id
  from public.stores s
  where s.id in (select private.my_kept_store_ids())
$$;

revoke all on function private.my_kept_store_ids() from public, anon;
revoke all on function private.my_keeper_org_ids() from public, anon;
grant execute on function private.my_kept_store_ids() to authenticated, service_role;
grant execute on function private.my_keeper_org_ids() to authenticated, service_role;

create function private.stock_is_manager(p_organisation_id uuid, p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_actor is not null and exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_actor
      and m.packs::text[] && private.stock_manager_packs()
  )
$$;

revoke all on function private.stock_is_manager(uuid, uuid) from public, anon, authenticated;

create function private.assert_stores_area(p_organisation_id uuid, p_actor uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.member_area_hidden(p_organisation_id, p_actor, 'stores') then
    raise exception 'This part of the app is hidden for your role (stores). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
end;
$$;

revoke all on function private.assert_stores_area(uuid, uuid) from public, anon, authenticated;

-- Refuses an actor who isn't a stock manager of the company (42501) or whose role hides Stores.
create function private.assert_stock_manager(p_organisation_id uuid, p_actor uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_organisation_id is null or not private.stock_is_manager(p_organisation_id, p_actor) then
    raise exception 'Only an owner, a super admin or an operations manager sets up stores and items.'
      using errcode = '42501';
  end if;
  perform private.assert_stores_area(p_organisation_id, p_actor);
end;
$$;

revoke all on function private.assert_stock_manager(uuid, uuid) from public, anon, authenticated;

-- Refuses an actor who neither manages stock nor keeps p_store_id (42501), or whose role hides
-- Stores (MLAR1). True when the actor is a manager (who may override).
create function private.assert_stock_mover(p_organisation_id uuid, p_store_id uuid, p_actor uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_manager boolean := private.stock_is_manager(p_organisation_id, p_actor);
begin
  if p_organisation_id is null or p_actor is null or (not v_manager and not exists (
    select 1
    from public.stores s
    join public.memberships m
      on m.organisation_id = s.organisation_id and m.id = s.keeper_membership_id
    where s.organisation_id = p_organisation_id
      and s.id = p_store_id
      and m.user_id = p_actor
      and m.packs::text[] && private.stock_keeper_packs()
  )) then
    raise exception 'Only an owner, a super admin, an operations manager or the store''s keeper moves its stock.'
      using errcode = '42501';
  end if;
  perform private.assert_stores_area(p_organisation_id, p_actor);
  return v_manager;
end;
$$;

revoke all on function private.assert_stock_mover(uuid, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. RLS and areas
-- ---------------------------------------------------------------------------------------------

alter table public.stores enable row level security;
alter table public.items enable row level security;
alter table public.stock_movements enable row level security;
alter table public.stock_counts enable row level security;
alter table public.stock_count_lines enable row level security;

create policy stores_select on public.stores for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager']))
    or id in (select private.my_kept_store_ids())
  );
create policy items_select on public.items for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager']))
    or organisation_id in (select private.my_keeper_org_ids())
  );
create policy stock_movements_select on public.stock_movements for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager']))
    or store_id in (select private.my_kept_store_ids())
  );
create policy stock_counts_select on public.stock_counts for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager']))
    or store_id in (select private.my_kept_store_ids())
  );
create policy stock_count_lines_select on public.stock_count_lines for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager']))
    or count_id in (
      select c.id from public.stock_counts c
      where c.store_id in (select private.my_kept_store_ids())
    )
  );

revoke all on table public.stores from anon, authenticated, service_role;
revoke all on table public.items from anon, authenticated, service_role;
revoke all on table public.stock_movements from anon, authenticated, service_role;
revoke all on table public.stock_counts from anon, authenticated, service_role;
revoke all on table public.stock_count_lines from anon, authenticated, service_role;
grant select on table public.stores to authenticated, service_role;
grant select on table public.items to authenticated, service_role;
grant select on table public.stock_movements to authenticated, service_role;
grant select on table public.stock_counts to authenticated, service_role;
grant select on table public.stock_count_lines to authenticated, service_role;

-- Areas (CR.4): Stores. Written only by the definers below (each checks the area), so no write
-- guard; a role hiding Stores reads none of it.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('stores', '{stores}', null, null, false, null),
  ('items', '{stores}', null, null, false, null),
  ('stock_movements', '{stores}', null, null, false, null),
  ('stock_counts', '{stores}', null, null, false, null),
  ('stock_count_lines', '{stores}', null, null, false, null);

create policy stores_area on public.stores as restrictive for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['stores'])));
create policy items_area on public.items as restrictive for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['stores'])));
create policy stock_movements_area on public.stock_movements as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['stores'])));
create policy stock_counts_area on public.stock_counts as restrictive for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['stores'])));
create policy stock_count_lines_area on public.stock_count_lines as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['stores'])));

-- ---------------------------------------------------------------------------------------------
-- 6. The weighted average and the position
-- ---------------------------------------------------------------------------------------------

-- THE one weighted-average function (twin: averageValue in src/lib/materials/stock.ts). The value
-- of p_qty (> 0 thousandths) at a store's moving average, given what it holds (p_on_hand_qty,
-- p_on_hand_value): with something on hand and the whole quantity in it, value x qty / on hand,
-- rounded half up (away from zero) once; everything on hand takes the whole value, so the
-- remainder of every earlier rounding stays in the store. Beyond what is on hand, the rest at
-- p_fallback_unit_kobo a whole unit.
create function private.stock_average_value(
  p_on_hand_qty bigint,
  p_on_hand_value bigint,
  p_qty bigint,
  p_fallback_unit_kobo bigint
)
returns bigint
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_qty is null or p_qty <= 0 then
    raise exception 'A movement moves something.' using errcode = '22023';
  end if;
  if p_on_hand_qty > 0 then
    if p_qty = p_on_hand_qty then
      return p_on_hand_value;
    end if;
    if p_qty < p_on_hand_qty then
      return round(p_on_hand_value::numeric * p_qty / p_on_hand_qty)::bigint;
    end if;
    return p_on_hand_value
      + round((p_qty - p_on_hand_qty)::numeric * coalesce(p_fallback_unit_kobo, 0) / 1000)::bigint;
  end if;
  return round(p_qty::numeric * coalesce(p_fallback_unit_kobo, 0) / 1000)::bigint;
end;
$$;

revoke all on function private.stock_average_value(bigint, bigint, bigint, bigint) from public, anon, authenticated;

-- Review L3 (twin: settleValue in src/lib/materials/stock.ts): an in that brings a store's quantity
-- to exactly 0 (after an override took it below zero) takes the value left, so nothing on hand is
-- always worth N0. Otherwise the in keeps p_value.
create function private.stock_settle_value(
  p_on_hand_qty bigint,
  p_on_hand_value bigint,
  p_qty bigint,
  p_value bigint
)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case when p_on_hand_qty + p_qty = 0 then -p_on_hand_value else p_value end
$$;

revoke all on function private.stock_settle_value(bigint, bigint, bigint, bigint) from public, anon, authenticated;

-- What a store holds of an item now: the sums of the ledger.
create function private.stock_position(p_store_id uuid, p_item_id uuid)
returns table (qty_milli bigint, value_kobo bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(m.qty_milli), 0)::bigint, coalesce(sum(m.value_kobo), 0)::bigint
  from public.stock_movements m
  where m.store_id = p_store_id and m.item_id = p_item_id
$$;

revoke all on function private.stock_position(uuid, uuid) from public, anon, authenticated;

-- The fallback unit cost: the average while something is on hand, else the store's last
-- purchase's unit cost, else 0.
create function private.stock_fallback_unit(p_store_id uuid, p_item_id uuid)
returns bigint
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_qty bigint;
  v_value bigint;
  v_unit bigint;
begin
  select p.qty_milli, p.value_kobo into v_qty, v_value
  from private.stock_position(p_store_id, p_item_id) p;
  if v_qty > 0 then
    return greatest(round(v_value::numeric * 1000 / v_qty)::bigint, 0);
  end if;
  select m.unit_cost_kobo into v_unit
  from public.stock_movements m
  where m.store_id = p_store_id and m.item_id = p_item_id and m.kind = 'purchase'
  order by m.created_at desc, m.id desc
  limit 1;
  return coalesce(v_unit, 0);
end;
$$;

revoke all on function private.stock_fallback_unit(uuid, uuid) from public, anon, authenticated;

-- Values an out of p_qty (> 0) from a store at its average (the movement's value is minus this).
create function private.stock_out_value(p_store_id uuid, p_item_id uuid, p_qty bigint)
returns bigint
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_qty bigint;
  v_value bigint;
begin
  select p.qty_milli, p.value_kobo into v_qty, v_value
  from private.stock_position(p_store_id, p_item_id) p;
  return private.stock_average_value(v_qty, v_value, p_qty,
    private.stock_fallback_unit(p_store_id, p_item_id));
end;
$$;

revoke all on function private.stock_out_value(uuid, uuid, bigint) from public, anon, authenticated;

-- Serialises every movement of one store and item.
create function private.stock_lock(p_store_id uuid, p_item_id uuid)
returns void
language sql
volatile
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('stock:' || p_store_id::text || ':' || p_item_id::text, 0))
$$;

revoke all on function private.stock_lock(uuid, uuid) from public, anon, authenticated;

-- Plain text, as cost_plain_text: no control characters, no < or >, no web addresses, no personal
-- numbers (rule 9). Null for blank when p_optional.
create function private.stock_text(p_text text, p_min integer, p_max integer, p_message text,
  p_optional boolean default false)
returns text
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_optional and nullif(btrim(coalesce(p_text, '')), '') is null then
    return null;
  end if;
  return private.cost_plain_text(p_text, p_min, p_max, p_message);
end;
$$;

revoke all on function private.stock_text(text, integer, integer, text, boolean) from public, anon, authenticated;

-- A quantity in thousandths from its digit string (optionally signed), within 1,000,000,000 units.
create function private.stock_qty(p_qty text, p_signed boolean)
returns bigint
language plpgsql
immutable
set search_path = ''
as $$
declare
  v bigint;
begin
  if p_qty is null or p_qty !~ (case when p_signed then '^-?[0-9]{1,13}$' else '^[0-9]{1,13}$' end) then
    raise exception 'Enter a quantity above 0, in thousandths of a unit.' using errcode = '22023';
  end if;
  v := p_qty::bigint;
  if v = 0 or abs(v) > 1000000000000 then
    raise exception 'Enter a quantity above 0 and up to 1,000,000,000 units.' using errcode = '22023';
  end if;
  return v;
end;
$$;

revoke all on function private.stock_qty(text, boolean) from public, anon, authenticated;

-- Inserts one movement; returns its id.
create function private.stock_insert(
  p_organisation_id uuid,
  p_store_id uuid,
  p_item_id uuid,
  p_kind text,
  p_qty bigint,
  p_value bigint,
  p_unit bigint,
  p_date date,
  p_actor uuid,
  p_site_id uuid default null,
  p_transfer_id uuid default null,
  p_count_id uuid default null,
  p_cost_entry_id uuid default null,
  p_supplier text default null,
  p_reason text default null,
  p_override boolean default false
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.stock_movements (
    organisation_id, store_id, item_id, kind, qty_milli, unit_cost_kobo, value_kobo,
    movement_date, site_id, transfer_id, count_id, cost_entry_id, supplier, reason,
    below_zero_override, created_by
  ) values (
    p_organisation_id, p_store_id, p_item_id, p_kind, p_qty, greatest(coalesce(p_unit, 0), 0),
    p_value, p_date, p_site_id, p_transfer_id, p_count_id, p_cost_entry_id, p_supplier, p_reason,
    coalesce(p_override, false), p_actor
  )
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.stock_insert(uuid, uuid, uuid, text, bigint, bigint, bigint, date, uuid, uuid, uuid, uuid, uuid, text, text, boolean)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. Stores and items
-- ---------------------------------------------------------------------------------------------

-- With no p_store_id: adds a store (name and site required). With one: renames it, moves it,
-- sets or clears its keeper, or archives or restores it; a null leaves that part.
create function private.save_store(
  p_organisation_id uuid,
  p_store_id uuid default null,
  p_name text default null,
  p_site_id uuid default null,
  p_keeper_membership_id uuid default null,
  p_clear_keeper boolean default false,
  p_archived boolean default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_name text;
  v_row public.stores%rowtype;
begin
  perform private.assert_stock_manager(p_organisation_id, v_uid);
  if p_name is not null then
    v_name := private.stock_text(p_name, 2, 80, 'Name the store in 2 to 80 characters of plain text.');
  end if;
  if p_site_id is not null and not exists (
    select 1 from public.sites s where s.organisation_id = p_organisation_id and s.id = p_site_id
  ) then
    raise exception 'That site wasn''t found in your company.' using errcode = 'MLSK7';
  end if;
  if p_keeper_membership_id is not null and not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.id = p_keeper_membership_id
      and m.packs::text[] && private.stock_keeper_packs()
  ) then
    raise exception 'Choose a keeper who is a manager in your company.' using errcode = 'MLSK8';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('stores:' || p_organisation_id::text, 0));
  if v_name is not null and exists (
    select 1 from public.stores s
    where s.organisation_id = p_organisation_id and lower(s.name) = lower(v_name)
      and s.id is distinct from p_store_id
  ) then
    raise exception 'A store with that name already exists.' using errcode = 'MLSK2';
  end if;
  if p_store_id is null then
    if v_name is null or p_site_id is null then
      raise exception 'Name the store and choose its site or office.' using errcode = '22023';
    end if;
    insert into public.stores (organisation_id, name, site_id, keeper_membership_id, created_by)
    values (p_organisation_id, v_name, p_site_id, p_keeper_membership_id, v_uid)
    returning * into v_row;
    return jsonb_build_object('id', v_row.id);
  end if;
  select s.* into v_row
  from public.stores s
  where s.organisation_id = p_organisation_id and s.id = p_store_id
  for update;
  if v_row.id is null then
    raise exception 'That store wasn''t found.' using errcode = 'MLSK2';
  end if;
  update public.stores s
  set name = coalesce(v_name, s.name),
      site_id = coalesce(p_site_id, s.site_id),
      keeper_membership_id = case
        when coalesce(p_clear_keeper, false) then null
        else coalesce(p_keeper_membership_id, s.keeper_membership_id)
      end,
      status = case
        when p_archived is null then s.status
        when p_archived then 'archived'
        else 'active'
      end,
      updated_at = now()
  where s.id = v_row.id;
  return jsonb_build_object('id', v_row.id);
end;
$$;

revoke all on function private.save_store(uuid, uuid, text, uuid, uuid, boolean, boolean) from public, anon;
grant execute on function private.save_store(uuid, uuid, text, uuid, uuid, boolean, boolean) to authenticated;

create function public.save_store(
  p_organisation_id uuid,
  p_store_id uuid default null,
  p_name text default null,
  p_site_id uuid default null,
  p_keeper_membership_id uuid default null,
  p_clear_keeper boolean default false,
  p_archived boolean default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.save_store(p_organisation_id, p_store_id, p_name, p_site_id,
    p_keeper_membership_id, p_clear_keeper, p_archived)
$$;

revoke all on function public.save_store(uuid, uuid, text, uuid, uuid, boolean, boolean) from public, anon;
grant execute on function public.save_store(uuid, uuid, text, uuid, uuid, boolean, boolean) to authenticated;

-- With no p_item_id: adds an item (name and unit required). With one: renames it, changes its
-- unit (only while no movement uses it), equipment flag, reorder level or category, or archives
-- or restores it; a null leaves that part.
create function private.save_stock_item(
  p_organisation_id uuid,
  p_item_id uuid default null,
  p_name text default null,
  p_unit text default null,
  p_is_equipment boolean default null,
  p_reorder_level_milli text default null,
  p_category_id uuid default null,
  p_clear_category boolean default false,
  p_archived boolean default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_name text;
  v_level bigint;
  v_row public.items%rowtype;
begin
  perform private.assert_stock_manager(p_organisation_id, v_uid);
  if p_name is not null then
    v_name := private.stock_text(p_name, 2, 80, 'Name the item in 2 to 80 characters of plain text.');
  end if;
  if p_unit is not null
    and p_unit not in ('piece', 'litre', 'kg', 'pack', 'roll', 'box', 'pair', 'metre', 'set') then
    raise exception 'Choose a unit.' using errcode = '22023';
  end if;
  if p_reorder_level_milli is not null then
    if p_reorder_level_milli !~ '^[0-9]{1,13}$' or p_reorder_level_milli::bigint > 1000000000000 then
      raise exception 'Enter a reorder level of 0 or more.' using errcode = '22023';
    end if;
    v_level := p_reorder_level_milli::bigint;
  end if;
  if p_category_id is not null and not exists (
    select 1 from public.cost_categories c
    where c.organisation_id = p_organisation_id and c.id = p_category_id
      and c.kind = 'direct' and c.status = 'active'
  ) then
    raise exception 'Choose a direct cost category in use.' using errcode = 'MLSK6';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('items:' || p_organisation_id::text, 0));
  if v_name is not null and exists (
    select 1 from public.items i
    where i.organisation_id = p_organisation_id and lower(i.name) = lower(v_name)
      and i.id is distinct from p_item_id
  ) then
    raise exception 'An item with that name already exists.' using errcode = 'MLSK2';
  end if;
  if p_item_id is null then
    if v_name is null or p_unit is null then
      raise exception 'Name the item and choose its unit.' using errcode = '22023';
    end if;
    insert into public.items (organisation_id, name, unit, is_equipment, reorder_level_milli,
      category_id, created_by)
    values (p_organisation_id, v_name, p_unit, coalesce(p_is_equipment, false),
      coalesce(v_level, 0), p_category_id, v_uid)
    returning * into v_row;
    return jsonb_build_object('id', v_row.id);
  end if;
  select i.* into v_row
  from public.items i
  where i.organisation_id = p_organisation_id and i.id = p_item_id
  for update;
  if v_row.id is null then
    raise exception 'That item wasn''t found.' using errcode = 'MLSK2';
  end if;
  if p_unit is not null and p_unit <> v_row.unit and exists (
    select 1 from public.stock_movements m
    where m.organisation_id = p_organisation_id and m.item_id = p_item_id
  ) then
    raise exception 'Stock already moved in this unit, so it stays. Add a new item instead.'
      using errcode = 'MLSK2';
  end if;
  update public.items i
  set name = coalesce(v_name, i.name),
      unit = coalesce(p_unit, i.unit),
      is_equipment = coalesce(p_is_equipment, i.is_equipment),
      reorder_level_milli = coalesce(v_level, i.reorder_level_milli),
      category_id = case
        when coalesce(p_clear_category, false) then null
        else coalesce(p_category_id, i.category_id)
      end,
      status = case
        when p_archived is null then i.status
        when p_archived then 'archived'
        else 'active'
      end,
      updated_at = now()
  where i.id = v_row.id;
  return jsonb_build_object('id', v_row.id);
end;
$$;

revoke all on function private.save_stock_item(uuid, uuid, text, text, boolean, text, uuid, boolean, boolean) from public, anon;
grant execute on function private.save_stock_item(uuid, uuid, text, text, boolean, text, uuid, boolean, boolean) to authenticated;

create function public.save_stock_item(
  p_organisation_id uuid,
  p_item_id uuid default null,
  p_name text default null,
  p_unit text default null,
  p_is_equipment boolean default null,
  p_reorder_level_milli text default null,
  p_category_id uuid default null,
  p_clear_category boolean default false,
  p_archived boolean default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.save_stock_item(p_organisation_id, p_item_id, p_name, p_unit, p_is_equipment,
    p_reorder_level_milli, p_category_id, p_clear_category, p_archived)
$$;

revoke all on function public.save_stock_item(uuid, uuid, text, text, boolean, text, uuid, boolean, boolean) from public, anon;
grant execute on function public.save_stock_item(uuid, uuid, text, text, boolean, text, uuid, boolean, boolean) to authenticated;

-- The suggested items: a common list plus the company's industry's (organisations.industry).
create function private.stock_item_presets(p_industry text)
returns table (sector text, name text, unit text, is_equipment boolean, reorder_level_milli bigint)
language sql
immutable
set search_path = ''
as $$
  select p.sector, p.name, p.unit, p.equipment, p.reorder
  from (values
    ('common', 'Uniform shirts', 'piece', false, 10000::bigint, 1),
    ('common', 'Safety boots', 'pair', false, 5000::bigint, 2),
    ('common', 'Reflective vests', 'piece', false, 10000::bigint, 3),
    ('common', 'First aid kits', 'piece', false, 2000::bigint, 4),
    ('common', 'Torch batteries', 'pack', false, 10000::bigint, 5),
    ('security_facility', 'Two-way radios', 'piece', true, 0::bigint, 6),
    ('security_facility', 'Batons', 'piece', false, 5000::bigint, 7),
    ('security_facility', 'Rain coats', 'piece', false, 5000::bigint, 8),
    ('security_facility', 'Occurrence books', 'piece', false, 5000::bigint, 9),
    ('cleaning', 'Bleach', 'litre', false, 20000::bigint, 6),
    ('cleaning', 'Liquid detergent', 'litre', false, 20000::bigint, 7),
    ('cleaning', 'Bin liners', 'roll', false, 10000::bigint, 8),
    ('cleaning', 'Toilet tissue', 'pack', false, 10000::bigint, 9),
    ('cleaning', 'Mops', 'piece', false, 5000::bigint, 10),
    ('cleaning', 'Rubber gloves', 'pair', false, 20000::bigint, 11),
    ('cleaning', 'Floor scrubbers', 'piece', true, 0::bigint, 12),
    ('cleaning', 'Pressure washers', 'piece', true, 0::bigint, 13),
    ('staffing', 'ID card holders', 'piece', false, 20000::bigint, 6),
    ('staffing', 'Lanyards', 'piece', false, 20000::bigint, 7),
    ('field_sales', 'Product samples', 'box', false, 5000::bigint, 6),
    ('field_sales', 'Branded caps', 'piece', false, 10000::bigint, 7),
    ('field_sales', 'Flyers', 'pack', false, 5000::bigint, 8),
    ('logistics', 'Engine oil', 'litre', false, 20000::bigint, 6),
    ('logistics', 'Ratchet straps', 'piece', false, 10000::bigint, 7),
    ('logistics', 'Pallet wrap', 'roll', false, 5000::bigint, 8)
  ) as p(sector, name, unit, equipment, reorder, ord)
  where p.sector = 'common' or p.sector = p_industry
  order by p.ord, p.sector
$$;

revoke all on function private.stock_item_presets(text) from public, anon, authenticated;

-- Adds the suggested items the company doesn't have yet (by name, any case, archived ones
-- included). Returns how many were added.
create function private.seed_stock_items(p_organisation_id uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_industry text;
  v_count integer;
begin
  perform private.assert_stock_manager(p_organisation_id, v_uid);
  perform pg_advisory_xact_lock(hashtextextended('items:' || p_organisation_id::text, 0));
  select o.industry into v_industry from public.organisations o where o.id = p_organisation_id;
  insert into public.items (organisation_id, name, unit, is_equipment, reorder_level_milli,
    sector, created_by)
  select p_organisation_id, p.name, p.unit, p.is_equipment, p.reorder_level_milli, p.sector, v_uid
  from private.stock_item_presets(v_industry) p
  where not exists (
    select 1 from public.items i
    where i.organisation_id = p_organisation_id and lower(i.name) = lower(p.name)
  );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function private.seed_stock_items(uuid) from public, anon;
grant execute on function private.seed_stock_items(uuid) to authenticated;

create function public.seed_stock_items(p_organisation_id uuid)
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.seed_stock_items(p_organisation_id)
$$;

revoke all on function public.seed_stock_items(uuid) from public, anon;
grant execute on function public.seed_stock_items(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 8. record_stock_movement
-- ---------------------------------------------------------------------------------------------

-- One movement (a transfer: its out and in pair). p_qty_milli is thousandths of a unit, positive
-- (an adjustment's is signed). A purchase takes p_total_kobo, what was paid; every other movement
-- is valued at the store's moving average. Out of stock below zero is refused (MLSK3) unless a
-- manager overrides with a reason (MLSK4). Equipment issued above N100,000 a unit goes to costs as
-- a 12-month spread for the site (MLSK5, MLSK6).
create function private.record_stock_movement(
  p_organisation_id uuid,
  p_store_id uuid,
  p_item_id uuid,
  p_kind text,
  p_qty_milli text,
  p_movement_date date,
  p_total_kobo text default null,
  p_site_id uuid default null,
  p_to_store_id uuid default null,
  p_reason text default null,
  p_override boolean default false,
  p_supplier text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_manager boolean;
  v_store public.stores%rowtype;
  v_to public.stores%rowtype;
  v_item public.items%rowtype;
  v_qty bigint;
  v_total bigint;
  v_value bigint;
  v_unit bigint;
  v_on_hand bigint;
  v_on_hand_value bigint;
  v_reason text;
  v_supplier text;
  v_override boolean := coalesce(p_override, false);
  v_out boolean;
  v_id uuid;
  v_in_id uuid;
  v_transfer uuid;
  v_cost jsonb;
  v_cost_id uuid;
  v_category public.cost_categories%rowtype;
  v_to_qty bigint;
  v_to_value bigint;
  v_in_value bigint;
begin
  v_manager := private.assert_stock_mover(p_organisation_id, p_store_id, v_uid);
  if p_kind is null
    or p_kind not in ('purchase', 'issue', 'return', 'transfer', 'adjustment', 'write_off') then
    raise exception 'Choose what kind of movement.' using errcode = '22023';
  end if;
  v_qty := private.stock_qty(p_qty_milli, p_kind = 'adjustment');
  v_reason := private.stock_text(p_reason, 3, 500,
    'Say why in 3 to 500 characters of plain text, without web addresses or personal numbers.', true);
  if p_kind = 'purchase' then
    v_supplier := private.stock_text(p_supplier, 2, 120,
      'Name the supplier in 2 to 120 characters of plain text.', true);
  end if;
  if (p_kind in ('adjustment', 'write_off') or v_override) and v_reason is null then
    raise exception 'Say why.' using errcode = '22023';
  end if;
  if v_override and not v_manager then
    raise exception 'Only an owner, a super admin or an operations manager takes a store below zero.'
      using errcode = 'MLSK4';
  end if;
  if p_movement_date is null or p_movement_date < date '2000-01-01'
    or p_movement_date > private.org_today(p_organisation_id) then
    raise exception 'Use a date from 2000 to today.' using errcode = 'MLSK9';
  end if;

  select s.* into v_store from public.stores s
  where s.organisation_id = p_organisation_id and s.id = p_store_id;
  select i.* into v_item from public.items i
  where i.organisation_id = p_organisation_id and i.id = p_item_id;
  if v_store.id is null or v_store.status <> 'active' then
    raise exception 'Choose a store in use.' using errcode = 'MLSK2';
  end if;
  if v_item.id is null or v_item.status <> 'active' then
    raise exception 'Choose an item in use.' using errcode = 'MLSK2';
  end if;
  if p_kind in ('issue', 'return') then
    if p_site_id is null or not exists (
      select 1 from public.sites s where s.organisation_id = p_organisation_id and s.id = p_site_id
    ) then
      raise exception 'Choose the site in your company.' using errcode = 'MLSK7';
    end if;
  elsif p_site_id is not null then
    raise exception 'Only an issue or a return names a site.' using errcode = 'MLSK7';
  end if;
  if p_kind = 'transfer' then
    select s.* into v_to from public.stores s
    where s.organisation_id = p_organisation_id and s.id = p_to_store_id;
    if v_to.id is null or v_to.status <> 'active' or v_to.id = v_store.id then
      raise exception 'Choose another store in use to transfer to.' using errcode = 'MLSK7';
    end if;
    -- Both stores, in one order, so two transfers never wait on each other.
    if v_store.id < v_to.id then
      perform private.stock_lock(v_store.id, v_item.id);
      perform private.stock_lock(v_to.id, v_item.id);
    else
      perform private.stock_lock(v_to.id, v_item.id);
      perform private.stock_lock(v_store.id, v_item.id);
    end if;
  else
    if p_to_store_id is not null then
      raise exception 'Only a transfer names another store.' using errcode = 'MLSK7';
    end if;
    perform private.stock_lock(v_store.id, v_item.id);
  end if;

  select p.qty_milli, p.value_kobo into v_on_hand, v_on_hand_value
  from private.stock_position(v_store.id, v_item.id) p;
  v_out := p_kind in ('issue', 'transfer', 'write_off') or (p_kind = 'adjustment' and v_qty < 0);
  if v_out and abs(v_qty) > v_on_hand and not v_override then
    raise exception 'Only % on hand. An owner, a super admin or an operations manager can override with a reason.',
      trim(to_char(greatest(v_on_hand, 0)::numeric / 1000, 'FM999G999G999G990D999'), '.')
      using errcode = 'MLSK3';
  end if;
  if not v_out then
    v_override := false;
  end if;

  if p_kind = 'purchase' then
    if p_total_kobo is null or p_total_kobo !~ '^[0-9]{1,13}$'
      or p_total_kobo::bigint > 1000000000000 then
      raise exception 'Enter what was paid, ₦0 or more.' using errcode = '22023';
    end if;
    v_total := p_total_kobo::bigint;
    -- The unit cost keeps what was paid (the next fallback); the value settles a store brought
    -- back to exactly 0 (review L3).
    v_unit := round(v_total::numeric * 1000 / v_qty)::bigint;
    v_value := private.stock_settle_value(v_on_hand, v_on_hand_value, v_qty, v_total);
    v_id := private.stock_insert(p_organisation_id, v_store.id, v_item.id, 'purchase', v_qty,
      v_value, v_unit, p_movement_date, v_uid, p_supplier => v_supplier, p_reason => v_reason);
    return jsonb_build_object('id', v_id, 'value_kobo', v_value::text);
  elsif p_total_kobo is not null then
    raise exception 'Only a purchase takes what was paid; the rest move at the average cost.'
      using errcode = '22023';
  end if;

  v_unit := private.stock_fallback_unit(v_store.id, v_item.id);
  if v_out then
    v_value := private.stock_out_value(v_store.id, v_item.id, abs(v_qty));
  else
    -- In at the average (a return or an upward adjustment), the one function again; an in that
    -- brings the store to exactly 0 takes the value left (review L3).
    v_value := private.stock_settle_value(v_on_hand, v_on_hand_value, v_qty,
      private.stock_average_value(v_on_hand, v_on_hand_value, v_qty, v_unit));
  end if;

  if p_kind = 'issue' then
    if v_item.is_equipment and v_value::numeric * 1000 > 10000000::numeric * v_qty then
      -- Review L1: only an owner, a super admin or an operations manager (not every cost writer).
      if not v_manager then
        raise exception 'Equipment above ₦100,000 a unit goes to costs. Ask an owner or an operations manager to issue it.'
          using errcode = 'MLSK5';
      end if;
      select c.* into v_category from public.cost_categories c
      where c.organisation_id = p_organisation_id and c.id = v_item.category_id;
      if v_category.id is null or v_category.kind <> 'direct' or v_category.status <> 'active' then
        raise exception 'Give this equipment a direct cost category first, so it goes to costs.'
          using errcode = 'MLSK6';
      end if;
      v_cost := private.cost_entry_write(
        v_uid, p_organisation_id, v_category.id, v_value::text, p_movement_date, 'spread', null,
        12, 'site', p_site_id, false,
        left('Equipment from ' || v_store.name || ': ' || v_item.name, 200), null
      );
      v_cost_id := (v_cost ->> 'id')::uuid;
    end if;
    v_id := private.stock_insert(p_organisation_id, v_store.id, v_item.id, 'issue', -v_qty,
      -v_value, v_unit, p_movement_date, v_uid, p_site_id => p_site_id,
      p_cost_entry_id => v_cost_id, p_reason => v_reason, p_override => v_override);
  elsif p_kind = 'return' then
    -- Review M1: equipment issued to this site as a cost (and not reversed on Costs) never comes
    -- back into a store as stock, or it would be counted twice.
    if exists (
      select 1 from public.stock_movements m
      join public.cost_entries c
        on c.organisation_id = m.organisation_id and c.id = m.cost_entry_id
      where m.organisation_id = p_organisation_id and m.item_id = v_item.id
        and m.site_id = p_site_id and m.kind = 'issue' and m.cost_entry_id is not null
        and not exists (select 1 from public.cost_entries r where r.reverses_id = c.id)
    ) then
      raise exception 'This equipment went to costs when it was issued to the site. Reverse its cost entry on Costs instead of returning it.'
        using errcode = 'MLSKB';
    end if;
    v_id := private.stock_insert(p_organisation_id, v_store.id, v_item.id, 'return', v_qty,
      v_value, v_unit, p_movement_date, v_uid, p_site_id => p_site_id, p_reason => v_reason);
  elsif p_kind = 'transfer' then
    v_transfer := gen_random_uuid();
    -- The in carries the out's value, unless it brings the other store to exactly 0 (review L3).
    select p.qty_milli, p.value_kobo into v_to_qty, v_to_value
    from private.stock_position(v_to.id, v_item.id) p;
    v_in_value := private.stock_settle_value(v_to_qty, v_to_value, v_qty, v_value);
    v_id := private.stock_insert(p_organisation_id, v_store.id, v_item.id, 'transfer_out', -v_qty,
      -v_value, v_unit, p_movement_date, v_uid, p_transfer_id => v_transfer,
      p_reason => v_reason, p_override => v_override);
    v_in_id := private.stock_insert(p_organisation_id, v_to.id, v_item.id, 'transfer_in', v_qty,
      v_in_value, v_unit, p_movement_date, v_uid, p_transfer_id => v_transfer, p_reason => v_reason);
  elsif p_kind = 'adjustment' then
    v_id := private.stock_insert(p_organisation_id, v_store.id, v_item.id, 'adjustment', v_qty,
      case when v_qty < 0 then -v_value else v_value end, v_unit, p_movement_date, v_uid,
      p_reason => v_reason, p_override => v_override);
  else
    v_id := private.stock_insert(p_organisation_id, v_store.id, v_item.id, 'write_off', -v_qty,
      -v_value, v_unit, p_movement_date, v_uid, p_reason => v_reason, p_override => v_override);
  end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'id', v_id,
    'in_id', v_in_id,
    'value_kobo', v_value::text,
    'cost_entry_id', v_cost_id
  ));
end;
$$;

revoke all on function private.record_stock_movement(uuid, uuid, uuid, text, text, date, text, uuid, uuid, text, boolean, text) from public, anon;
grant execute on function private.record_stock_movement(uuid, uuid, uuid, text, text, date, text, uuid, uuid, text, boolean, text) to authenticated;

create function public.record_stock_movement(
  p_organisation_id uuid,
  p_store_id uuid,
  p_item_id uuid,
  p_kind text,
  p_qty_milli text,
  p_movement_date date,
  p_total_kobo text default null,
  p_site_id uuid default null,
  p_to_store_id uuid default null,
  p_reason text default null,
  p_override boolean default false,
  p_supplier text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_stock_movement(p_organisation_id, p_store_id, p_item_id, p_kind,
    p_qty_milli, p_movement_date, p_total_kobo, p_site_id, p_to_store_id, p_reason, p_override,
    p_supplier)
$$;

revoke all on function public.record_stock_movement(uuid, uuid, uuid, text, text, date, text, uuid, uuid, text, boolean, text) from public, anon;
grant execute on function public.record_stock_movement(uuid, uuid, uuid, text, text, date, text, uuid, uuid, text, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 9. post_stock_count
-- ---------------------------------------------------------------------------------------------

-- Records a count of a store (1 to 200 items, each once; p_lines is
-- [{"item_id": uuid, "expected_qty_milli": "signed digits", "counted_qty_milli": "digits"}]) and
-- posts each difference from the ledger as an adjustment at the average cost, with the count's
-- reason. expected_qty_milli is what the counter saw on hand; a ledger that moved since is refused
-- (MLSKA, review M2), so a count never adjusts against movements its counter didn't see. A count
-- of 0 takes the whole value off. The store's managers and its keeper count.
create function private.post_stock_count(
  p_organisation_id uuid,
  p_store_id uuid,
  p_counted_on date,
  p_lines jsonb,
  p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_store public.stores%rowtype;
  v_note text;
  v_count_id uuid;
  v_reason text;
  v_line jsonb;
  v_item uuid;
  v_counted bigint;
  v_expected bigint;
  v_qty bigint;
  v_value bigint;
  v_diff bigint;
  v_change bigint;
  v_adjusted integer := 0;
begin
  perform private.assert_stock_mover(p_organisation_id, p_store_id, v_uid);
  v_note := private.stock_text(p_note, 3, 500,
    'Keep the note to 3 to 500 characters of plain text.', true);
  if p_counted_on is null or p_counted_on < date '2000-01-01'
    or p_counted_on > private.org_today(p_organisation_id) then
    raise exception 'Use a date from 2000 to today.' using errcode = 'MLSK9';
  end if;
  select s.* into v_store from public.stores s
  where s.organisation_id = p_organisation_id and s.id = p_store_id;
  if v_store.id is null or v_store.status <> 'active' then
    raise exception 'Choose a store in use.' using errcode = 'MLSK2';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array'
    or jsonb_array_length(p_lines) not between 1 and 200 then
    raise exception 'Count 1 to 200 items.' using errcode = 'MLSKA';
  end if;
  if (
    select count(distinct l ->> 'item_id') from jsonb_array_elements(p_lines) l
  ) <> jsonb_array_length(p_lines) then
    raise exception 'Count each item once.' using errcode = 'MLSKA';
  end if;

  insert into public.stock_counts (organisation_id, store_id, counted_on, note, created_by)
  values (p_organisation_id, v_store.id, p_counted_on, v_note, v_uid)
  returning id into v_count_id;
  v_reason := left('Stock count on ' || to_char(p_counted_on, 'FMDD Mon YYYY')
    || coalesce(': ' || v_note, ''), 500);

  for v_line in
    select l from jsonb_array_elements(p_lines) l order by l ->> 'item_id'
  loop
    begin
      v_item := (v_line ->> 'item_id')::uuid;
    exception when others then
      raise exception 'Choose the items again.' using errcode = 'MLSKA';
    end;
    if not exists (
      select 1 from public.items i
      where i.organisation_id = p_organisation_id and i.id = v_item and i.status = 'active'
    ) then
      raise exception 'Choose items in use.' using errcode = 'MLSK2';
    end if;
    if coalesce(v_line ->> 'counted_qty_milli', '') !~ '^[0-9]{1,13}$'
      or (v_line ->> 'counted_qty_milli')::bigint > 1000000000000 then
      raise exception 'Enter what was counted, 0 or more.' using errcode = 'MLSKA';
    end if;
    v_counted := (v_line ->> 'counted_qty_milli')::bigint;
    if coalesce(v_line ->> 'expected_qty_milli', '') !~ '^-?[0-9]{1,13}$' then
      raise exception 'Open the count again.' using errcode = 'MLSKA';
    end if;
    v_expected := (v_line ->> 'expected_qty_milli')::bigint;
    perform private.stock_lock(v_store.id, v_item);
    select p.qty_milli, p.value_kobo into v_qty, v_value
    from private.stock_position(v_store.id, v_item) p;
    if v_qty <> v_expected then
      raise exception 'Stock moved since this count was opened. Open the count again and recount the changed items.'
        using errcode = 'MLSKA';
    end if;
    insert into public.stock_count_lines (organisation_id, count_id, item_id, expected_qty_milli,
      counted_qty_milli)
    values (p_organisation_id, v_count_id, v_item, v_qty, v_counted);
    v_diff := v_counted - v_qty;
    if v_diff <> 0 then
      if v_counted = 0 then
        v_change := -v_value;
      elsif v_diff < 0 then
        v_change := -private.stock_out_value(v_store.id, v_item, -v_diff);
      else
        v_change := private.stock_average_value(v_qty, v_value, v_diff,
          private.stock_fallback_unit(v_store.id, v_item));
      end if;
      perform private.stock_insert(p_organisation_id, v_store.id, v_item, 'adjustment', v_diff,
        v_change, private.stock_fallback_unit(v_store.id, v_item), p_counted_on, v_uid,
        p_count_id => v_count_id, p_reason => v_reason);
      v_adjusted := v_adjusted + 1;
    end if;
  end loop;
  return jsonb_build_object('id', v_count_id, 'adjusted', v_adjusted);
end;
$$;

revoke all on function private.post_stock_count(uuid, uuid, date, jsonb, text) from public, anon;
grant execute on function private.post_stock_count(uuid, uuid, date, jsonb, text) to authenticated;

create function public.post_stock_count(
  p_organisation_id uuid,
  p_store_id uuid,
  p_counted_on date,
  p_lines jsonb,
  p_note text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.post_stock_count(p_organisation_id, p_store_id, p_counted_on, p_lines, p_note)
$$;

revoke all on function public.post_stock_count(uuid, uuid, date, jsonb, text) from public, anon;
grant execute on function public.post_stock_count(uuid, uuid, date, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 10. Reads: on hand and value, the low-stock digest
-- ---------------------------------------------------------------------------------------------

-- What each store holds of each item it has moved: the sums of the ledger, under the caller's own
-- RLS (invoker), so a keeper sees their own stores only. Never a stored column.
create function public.stock_on_hand(p_organisation_id uuid)
returns table (
  store_id uuid,
  item_id uuid,
  qty_milli bigint,
  value_kobo bigint,
  last_moved_on date
)
language sql
stable
security invoker
set search_path = ''
as $$
  select m.store_id, m.item_id, sum(m.qty_milli)::bigint, sum(m.value_kobo)::bigint,
    max(m.movement_date)
  from public.stock_movements m
  where m.organisation_id = p_organisation_id
  group by m.store_id, m.item_id
  order by m.store_id, m.item_id
$$;

revoke all on function public.stock_on_hand(uuid) from public, anon;
grant execute on function public.stock_on_hand(uuid) to authenticated, service_role;

-- The daily low-stock email (src/server/materials/low-stock-digest.ts, the secret key only): each
-- active store's active items at or below their reorder level (a level of 0 never warns), with
-- the company's date and the store's keeper's login. Names only leave the database in the email;
-- no quantities or values go there.
create function private.low_stock_digest_rows()
returns table (
  organisation_id uuid,
  today date,
  store_id uuid,
  store_name text,
  keeper_user_id uuid,
  item_name text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server sends the low-stock email.' using errcode = '42501';
  end if;
  return query
    select s.organisation_id, private.org_today(s.organisation_id), s.id, s.name, m.user_id,
      i.name
    from public.stores s
    join (
      select mv.store_id, mv.item_id, sum(mv.qty_milli) as qty
      from public.stock_movements mv
      group by mv.store_id, mv.item_id
    ) h on h.store_id = s.id
    join public.items i on i.organisation_id = s.organisation_id and i.id = h.item_id
    left join public.memberships m
      on m.organisation_id = s.organisation_id and m.id = s.keeper_membership_id
      and m.packs::text[] && private.stock_keeper_packs()
    where s.status = 'active'
      and i.status = 'active'
      and i.reorder_level_milli > 0
      and h.qty <= i.reorder_level_milli
    order by s.organisation_id, s.name, i.name;
end;
$$;

revoke all on function private.low_stock_digest_rows() from public, anon, authenticated;
grant execute on function private.low_stock_digest_rows() to service_role;

create function public.low_stock_digest_rows()
returns table (
  organisation_id uuid,
  today date,
  store_id uuid,
  store_name text,
  keeper_user_id uuid,
  item_name text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.low_stock_digest_rows()
$$;

revoke all on function public.low_stock_digest_rows() from public, anon, authenticated;
grant execute on function public.low_stock_digest_rows() to service_role;
