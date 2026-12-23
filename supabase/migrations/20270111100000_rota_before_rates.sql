-- Slice 13.7: a rota before rates are agreed (docs/PHASE_13.md "What 13.7 built"; owner, 21 Dec 2026:
-- a rota may start before rates are agreed; 23 Dec 2026: "go with your recommendations").
--
-- A contract may go live with no rate card. Its posts are staffed, clocked and paid as any other, and
-- its days wait: held out of every draft, never invoiced and never at NGN 0. When rates are agreed they
-- are ordinary dated rate card versions, so each day takes the version covering its own date.
--
-- 1. contracts.started_without_rates: set once, at activation.
-- 2. Two narrow openings in the rate card guards, for agreeing and for taking back. Each needs a
--    transaction-local setting only its own function sets AND the contract's state read again under lock.
-- 3. billing_write_offs: days with no agreed price that won't be billed, with a reason. Insert-only.
-- 4. The functions. None through Lira. How the client pays may still change while no rate is agreed and
--    no work was invoiced: the contract's type, its posts' unit and its waiting Work Units, together.
-- 5. Reads leave written-off days out. Existing functions change by named lines only, marked "13.7".
--
-- Refusals: MLNR1 rates are already entered     MLNR2 this kind of contract needs its price first
--   MLNR3 not a contract waiting for rates      MLNR4 the price lists aren't usable (shape, dates, units)
--   MLNR5 a post has no price                   MLNR6 days before the first price aren't settled
--   MLNR7 days changed since they were shown    MLNR8 an invoice has used these rates
--   MLNR9 write-off dates refused               MLNRA write-offs are kept as written
--   MLNRB a written-off day can't be invoiced   MLNRC this write-off can't be undone
--   MLNRD never through Lira                    MLNRE how the client pays can't change here

create function private.patch_once(p_function regprocedure, p_line text, p_new text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_def) - length(replace(v_def, p_line, ''))) / length(p_line) <> 1 then
    raise exception '%: expected this exactly once: %', p_function, p_line;
  end if;
  execute replace(v_def, p_line, p_new);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. The contract's own marker
-- ---------------------------------------------------------------------------------------------

alter table public.contracts add column started_without_rates boolean not null default false;
comment on column public.contracts.started_without_rates is
  'True when the contract went live before its rates were agreed (slice 13.7). Set once by start_contract_without_rates and never changed.';
grant select (started_without_rates) on table public.contracts to authenticated, service_role;

select private.patch_once('private.contracts_before_write()'::regprocedure,
  '    if new.status <> ''draft'' or new.activated_at is not null or new.ended_at is not null then',
  '    if new.status <> ''draft'' or new.activated_at is not null or new.ended_at is not null
      or new.started_without_rates then -- 13.7');
select private.patch_once('private.contracts_before_write()'::regprocedure,
  '  if new.reference <> old.reference then',
  '  if new.started_without_rates <> old.started_without_rates and not (
    old.status = ''draft'' and new.status = ''active'' and new.started_without_rates
    and coalesce(current_setting(''metalira.start_without_rates'', true), '''') = new.id::text
  ) then -- 13.7
    raise exception ''How a contract started never changes.'' using errcode = ''MLCO1'';
  end if;
  if new.reference <> old.reference then');

-- True while the contract is live or ended, started without rates and has no rate card.
create function private.contract_waits_for_rates(p_contract_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.contracts c
    where c.id = p_contract_id and c.started_without_rates and c.status in ('active', 'ended')
      and not exists (select 1 from public.rate_cards r where r.contract_id = c.id)
  )
$$;
revoke all on function private.contract_waits_for_rates(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. The openings in the rate card guards
-- ---------------------------------------------------------------------------------------------

-- True only while agree_contract_rates writes this contract's first rates: its own setting, and the
-- contract locked and read again: it started without rates, no version was there before this
-- transaction, and no invoice line, of any kind of invoice, ever used one.
create function private.rates_agreeing(p_organisation_id uuid, p_contract_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_contract public.contracts%rowtype;
begin
  if p_contract_id is null
    or coalesce(current_setting('metalira.rates_agreeing', true), '') <> p_contract_id::text then
    return false;
  end if;
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = p_contract_id
  for update;
  return coalesce(v_contract.started_without_rates, false)
    and v_contract.status in ('active', 'ended')
    and not exists (
      select 1 from public.rate_cards r
      where r.contract_id = p_contract_id and r.created_at is distinct from now()
    )
    and not exists (
      select 1 from public.invoice_lines l
      join public.rate_cards r on r.organisation_id = l.organisation_id and r.id = l.rate_card_id
      where l.organisation_id = p_organisation_id and r.contract_id = p_contract_id
    );
end;
$$;
revoke all on function private.rates_agreeing(uuid, uuid) from public, anon, authenticated;
-- The guard runs as whoever writes; the secret key's writes are refused by it, not by this.
grant execute on function private.rates_agreeing(uuid, uuid) to service_role;

-- True only while take_back_agreed_rates removes them: its own setting, and the contract locked and
-- read again: it started without rates and no invoice line ever used one of its versions.
create function private.rates_taking_back(p_organisation_id uuid, p_contract_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_contract public.contracts%rowtype;
begin
  if p_contract_id is null
    or coalesce(current_setting('metalira.rates_taking_back', true), '') <> p_contract_id::text then
    return false;
  end if;
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = p_contract_id
  for update;
  return coalesce(v_contract.started_without_rates, false)
    and v_contract.status in ('active', 'ended')
    and not exists (
      select 1 from public.invoice_lines l
      join public.rate_cards r on r.organisation_id = l.organisation_id and r.id = l.rate_card_id
      where l.organisation_id = p_organisation_id and r.contract_id = p_contract_id
    );
end;
$$;
revoke all on function private.rates_taking_back(uuid, uuid) from public, anon, authenticated;
-- The guard runs as whoever writes; the secret key's writes are refused by it, not by this.
grant execute on function private.rates_taking_back(uuid, uuid) to service_role;

-- True only while change_client_pay_way rewrites how one contract is charged: its own setting, and the
-- contract locked and read again: no rate is agreed and none of its work is, or was, on an invoice.
create function private.pay_way_changing(p_organisation_id uuid, p_contract_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_contract_id is null
    or coalesce(current_setting('metalira.pay_way_changing', true), '') <> p_contract_id::text then
    return false;
  end if;
  perform 1 from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = p_contract_id
  for update;
  return private.contract_waits_for_rates(p_contract_id)
    and not private.contract_work_invoiced(p_organisation_id, p_contract_id);
end;
$$;
revoke all on function private.pay_way_changing(uuid, uuid) from public, anon;
-- The guards run as whoever writes: without the setting it says no before reading anything.
grant execute on function private.pay_way_changing(uuid, uuid) to authenticated, service_role;

-- Whether any of the contract's own work (a Work Unit, or days charged by the month) was ever on an
-- invoice, a discarded draft included. Rebilled costs and project stages have their own prices.
create function private.contract_work_invoiced(p_organisation_id uuid, p_contract_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.invoice_line_sources s
    where s.organisation_id = p_organisation_id and s.contract_id = p_contract_id
      and s.kind in ('work_unit', 'fixed_period')
  )
$$;
revoke all on function private.contract_work_invoiced(uuid, uuid) from public, anon, authenticated;

select private.patch_once('private.contracts_before_write()'::regprocedure,
  '    new.name, new.type, new.start_date, new.billing_frequency,',
  '    new.name,
    case when private.pay_way_changing(old.organisation_id, old.id) then old.type else new.type end, -- 13.7
    new.start_date, new.billing_frequency,');
select private.patch_once('private.posts_guard()'::regprocedure,
  '    new.role, new.band, new.unit, new.opened_on, new.created_at, new.created_by',
  '    new.role, new.band,
    case when private.pay_way_changing(old.organisation_id, old.contract_id) then old.unit else new.unit end, -- 13.7
    new.opened_on, new.created_at, new.created_by');
-- Only the unit, the contract's type and whether it bills; an approval that waited for the change takes
-- the contract as it is now.
select private.patch_once('private.work_units_guard()'::regprocedure,
  '    new.created_at := now();
    new.cancelled_at := null;',
  '    if new.kind = ''shift_post'' then -- 13.7
      declare
        v_way record;
      begin
        -- Waits for a change under way; the read after it sees what was saved.
        perform 1 from public.contracts c
        where c.organisation_id = new.organisation_id and c.id = new.contract_id and c.started_without_rates
        for share;
        if found then
          select c.type, p.unit into strict v_way
          from public.contracts c
          join public.posts p on p.organisation_id = c.organisation_id and p.id = new.post_id
          where c.organisation_id = new.organisation_id and c.id = new.contract_id;
          new.contract_type := v_way.type;
          new.billable := private.work_unit_billable(v_way.type);
          new.unit := v_way.unit;
        end if;
      end;
    end if;
    new.created_at := now();
    new.cancelled_at := null;');
select private.patch_once('private.work_units_guard()'::regprocedure,
  '  if old.kind = ''job'' then',
  '  if old.kind = ''shift_post'' and old.status = ''approved'' -- 13.7
    and (to_jsonb(new) - array[''unit'', ''contract_type'', ''billable''])
      is not distinct from (to_jsonb(old) - array[''unit'', ''contract_type'', ''billable''])
    and private.pay_way_changing(old.organisation_id, old.contract_id) then
    return new;
  end if;
  if old.kind = ''job'' then');
select private.patch_once('private.rate_cards_guard()'::regprocedure,
  '  if v_status = ''ended'' then',
  '  if tg_op = ''DELETE'' and private.rates_taking_back(v_org, v_contract) then -- 13.7
    return old;
  end if;
  if v_status = ''ended'' and not (tg_op = ''INSERT'' and private.rates_agreeing(v_org, v_contract)) then -- 13.7');
select private.patch_once('private.rate_cards_guard()'::regprocedure,
  '    if new.effective_from < v_floor then',
  '    if new.effective_from < v_floor and not private.rates_agreeing(v_org, v_contract) then -- 13.7');
select private.patch_once('private.rate_card_lines_guard()'::regprocedure,
  '  if v_from > v_today or (tg_op = ''INSERT'' and v_created = now()) then',
  '  if tg_op = ''DELETE'' and private.rates_taking_back(old.organisation_id, (
    select r.contract_id from public.rate_cards r where r.id = v_card
  )) then -- 13.7
    return old;
  end if;
  if v_from > v_today or (tg_op = ''INSERT'' and v_created = now()) then');

-- ---------------------------------------------------------------------------------------------
-- 3. Days that won't be billed
-- ---------------------------------------------------------------------------------------------

create table public.billing_write_offs (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  contract_id uuid not null,
  -- Null: every post, and the whole monthly amount of a fixed monthly contract.
  post_id uuid,
  from_date date not null,
  to_date date not null,
  reason text not null
    constraint billing_write_offs_reason check (char_length(reason) between 3 and 500),
  -- An undo: a second row naming the first, with its contract, post and dates.
  reverses_id uuid,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint billing_write_offs_organisation_id_id_key unique (organisation_id, id),
  constraint billing_write_offs_reverses_key unique (reverses_id),
  constraint billing_write_offs_dates check (to_date >= from_date),
  constraint billing_write_offs_contract_fkey foreign key (organisation_id, contract_id)
    references public.contracts (organisation_id, id),
  constraint billing_write_offs_post_fkey foreign key (organisation_id, post_id)
    references public.posts (organisation_id, id),
  constraint billing_write_offs_reverses_fkey foreign key (organisation_id, reverses_id)
    references public.billing_write_offs (organisation_id, id)
);
create index billing_write_offs_contract_idx
  on public.billing_write_offs (organisation_id, contract_id, from_date);
create index billing_write_offs_post_idx on public.billing_write_offs (organisation_id, post_id)
  where post_id is not null;

comment on table public.billing_write_offs is
  'Worked days with no agreed price that won''t be billed to the client, with a reason (slice 13.7). Insert-only; undone once by a row with reverses_id. Written only by write_off_unpriced_days, agree_contract_rates and undo_billing_write_off.';

create function private.billing_write_offs_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_first public.billing_write_offs%rowtype;
begin
  if tg_op <> 'INSERT' then
    raise exception 'Days that won''t be billed are kept as they were recorded. Undo it instead.'
      using errcode = 'MLNRA';
  end if;
  if new.reverses_id is not null then
    select w.* into v_first from public.billing_write_offs w
    where w.organisation_id = new.organisation_id and w.id = new.reverses_id;
    if v_first.id is null or v_first.reverses_id is not null
      or (v_first.contract_id, v_first.post_id, v_first.from_date, v_first.to_date)
        is distinct from (new.contract_id, new.post_id, new.from_date, new.to_date) then
      raise exception 'An undo names the days it puts back.' using errcode = 'MLNRA';
    end if;
  elsif new.post_id is not null and not exists (
    select 1 from public.posts p
    where p.organisation_id = new.organisation_id and p.id = new.post_id
      and p.contract_id = new.contract_id
  ) then
    raise exception 'That post isn''t on this contract.' using errcode = 'MLNR9';
  end if;
  new.created_at := now();
  return new;
end;
$$;
revoke all on function private.billing_write_offs_guard() from public, anon, authenticated;

create trigger billing_write_offs_stamp before insert or update on public.billing_write_offs
  for each row execute function private.billing_write_offs_guard();
create trigger billing_write_offs_guard before delete on public.billing_write_offs
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.billing_write_offs_guard();
create trigger billing_write_offs_no_truncate before truncate on public.billing_write_offs
  for each statement execute function private.append_only_no_truncate();
alter table public.billing_write_offs enable always trigger billing_write_offs_stamp;
alter table public.billing_write_offs enable always trigger billing_write_offs_guard;
alter table public.billing_write_offs enable always trigger billing_write_offs_no_truncate;

alter table public.billing_write_offs enable row level security;
create policy billing_write_offs_select on public.billing_write_offs
  for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager'])
  ));
create policy billing_write_offs_area on public.billing_write_offs as restrictive
  for select to authenticated
  using (organisation_id not in (
    select private.hidden_all_area_org_ids(array['clients', 'unbilled', 'invoices', 'revenue'])
  ));
create policy billing_write_offs_section on public.billing_write_offs as restrictive
  for select to authenticated
  using (organisation_id not in (select private.section_off_org_ids(array['billing'])));
revoke all on table public.billing_write_offs from anon, authenticated, service_role;
grant select on table public.billing_write_offs to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('billing_write_offs', '{clients,unbilled,invoices,revenue}', '{clients,unbilled}', null, false, null);
insert into private.section_tables (table_name, sections) values ('billing_write_offs', '{billing}');

create trigger billing_write_offs_area_ins after insert on public.billing_write_offs
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger billing_write_offs_area_upd after update on public.billing_write_offs
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger billing_write_offs_area_del after delete on public.billing_write_offs
  referencing old table as old_rows
  for each statement when (not private.deleting_company())
  execute function private.area_write_guard();
alter table public.billing_write_offs enable always trigger billing_write_offs_area_ins;
alter table public.billing_write_offs enable always trigger billing_write_offs_area_upd;
alter table public.billing_write_offs enable always trigger billing_write_offs_area_del;

-- The write-offs in force: not an undo, and not undone.
create function private.standing_write_offs(p_organisation_id uuid, p_contract_id uuid default null)
returns table (id uuid, contract_id uuid, post_id uuid, days daterange, reason text, created_by uuid, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select w.id, w.contract_id, w.post_id, daterange(w.from_date, w.to_date, '[]'), w.reason,
    w.created_by, w.created_at
  from public.billing_write_offs w
  where w.organisation_id = p_organisation_id
    and (p_contract_id is null or w.contract_id = p_contract_id)
    and w.reverses_id is null
    and not exists (
      select 1 from public.billing_write_offs u
      where u.organisation_id = w.organisation_id and u.reverses_id = w.id
    )
$$;
revoke all on function private.standing_write_offs(uuid, uuid) from public, anon, authenticated;

-- A fixed monthly contract's days that wait no more: on a standing invoice, or written off.
create function private.fixed_period_settled_ranges(p_organisation_id uuid, p_contract_id uuid)
returns setof daterange
language sql
stable
security definer
set search_path = ''
as $$
  select r from private.fixed_period_billed_ranges(p_organisation_id, p_contract_id) as r
  union all
  select w.days from private.standing_write_offs(p_organisation_id, p_contract_id) w
  where w.post_id is null
$$;
revoke all on function private.fixed_period_settled_ranges(uuid, uuid) from public, anon, authenticated;

-- A written-off day never reaches an invoice, whatever drafts it.
create function private.invoice_source_not_written_off()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.kind = 'work_unit' and exists (
    select 1 from public.work_units u
    join private.standing_write_offs(new.organisation_id, u.contract_id) w
      on (w.post_id is null or w.post_id = u.post_id) and w.days @> u.work_date
    where u.organisation_id = new.organisation_id and u.id = new.work_unit_id
  ) or new.kind = 'fixed_period' and exists (
    select 1 from private.standing_write_offs(new.organisation_id, new.contract_id) w
    where w.post_id is null and w.days && daterange(new.period_from, new.period_to, '[]')
  ) then
    raise exception 'Some of these days were marked "Won''t be billed". Refresh the queue.'
      using errcode = 'MLNRB';
  end if;
  return new;
end;
$$;
revoke all on function private.invoice_source_not_written_off() from public, anon, authenticated;
create trigger invoice_line_sources_not_written_off before insert on public.invoice_line_sources
  for each row execute function private.invoice_source_not_written_off();
alter table public.invoice_line_sources enable always trigger invoice_line_sources_not_written_off;

-- ---------------------------------------------------------------------------------------------
-- 4. The functions
-- ---------------------------------------------------------------------------------------------

create function private.require_rate_waiting_role(p_organisation_id uuid, p_packs text[], p_message text, p_area text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or p_organisation_id is null or not private.has_role(p_organisation_id, p_packs) then
    raise exception '%', p_message using errcode = '42501';
  end if;
  if private.from_lira_card() then
    raise exception 'Lira can''t do this. Do it on the contract''s page.' using errcode = 'MLNRD';
  end if;
  perform private.assert_section_on(p_organisation_id, 'billing');
  perform private.assert_area_visible(p_organisation_id, p_area);
  return v_uid;
end;
$$;
revoke all on function private.require_rate_waiting_role(uuid, text[], text, text) from public, anon, authenticated;

-- activate_contract does the work: every check but the rate card's and the billing contact's.
select private.patch_once('private.activate_contract(uuid, uuid, date, boolean)'::regprocedure,
  '  v_services boolean;
begin',
  '  v_services boolean;
  v_without boolean; -- 13.7
begin');
select private.patch_once('private.activate_contract(uuid, uuid, date, boolean)'::regprocedure,
  '  v_services := private.org_is_services(p_organisation_id);',
  '  v_without := coalesce(current_setting(''metalira.start_without_rates'', true), '''') = p_contract_id::text
    and not exists (select 1 from public.rate_cards r where r.contract_id = p_contract_id); -- 13.7
  v_services := private.org_is_services(p_organisation_id);');
select private.patch_once('private.activate_contract(uuid, uuid, date, boolean)'::regprocedure,
  '  if not exists (
    select 1 from public.client_contacts k',
  '  if not v_without and not exists ( -- 13.7
    select 1 from public.client_contacts k');
select private.patch_once('private.activate_contract(uuid, uuid, date, boolean)'::regprocedure,
  '  if not v_has_card then',
  '  if v_without then
    null; -- 13.7: its days wait for a price
  elsif not v_has_card then');
select private.patch_once('private.activate_contract(uuid, uuid, date, boolean)'::regprocedure,
  '  set status = ''active'',',
  '  set status = ''active'', started_without_rates = v_without, -- 13.7');

create function private.start_contract_without_rates(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_go_live_date date default null,
  p_send_welcome boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_contract public.contracts%rowtype;
  v_result jsonb;
begin
  perform private.require_rate_waiting_role(p_organisation_id, array['owner', 'admin', 'ops_manager'],
    'Your role can''t activate contracts.', 'clients');
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = p_contract_id
  for update;
  if v_contract.id is null then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  if v_contract.type not in ('manned_post', 'per_visit', 'fixed_monthly') then
    raise exception 'A contract charged per job needs its job price first: each job is recorded against it.'
      using errcode = 'MLNR2';
  end if;
  if v_contract.status = 'draft' and exists (
    select 1 from public.rate_cards r where r.contract_id = p_contract_id
  ) then
    raise exception 'This contract already has rates. Finish the rate card and activate it.'
      using errcode = 'MLNR1';
  end if;
  if v_contract.type = 'fixed_monthly' and v_contract.status = 'draft' and not exists (
    select 1 from public.headcount_requirements h where h.contract_id = p_contract_id
  ) then
    raise exception 'Add who the client needs first, so the rota has shifts to fill.' using errcode = 'MLNR2';
  end if;
  perform set_config('metalira.start_without_rates', p_contract_id::text, true);
  v_result := private.activate_contract(p_organisation_id, p_contract_id, p_go_live_date, p_send_welcome);
  perform set_config('metalira.start_without_rates', '', true);
  if (v_result ->> 'activated_now')::boolean then
    perform private.log_audit_impl(
      p_organisation_id, 'contract.started_without_rates', 'contracts', p_contract_id, null,
      jsonb_build_object('go_live_date', v_result ->> 'go_live_date', 'type', v_contract.type), null
    );
  end if;
  return v_result;
end;
$$;

-- One form: the site, the shifts and how many people. A contract, its headcount and its posts in one go.
create function private.start_rota_without_rates(p_organisation_id uuid, p_rota jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_site public.sites%rowtype;
  v_type text := p_rota ->> 'type';
  v_unit text := p_rota ->> 'unit';
  v_contract uuid;
  v_post jsonb;
  v_days smallint[];
begin
  perform private.require_rate_waiting_role(p_organisation_id, array['owner', 'admin', 'ops_manager'],
    'Your role can''t start a rota for a client.', 'clients');
  if v_type is null or v_type not in ('manned_post', 'per_visit', 'fixed_monthly') then
    raise exception 'Choose how the client will pay.' using errcode = 'MLNR2';
  end if;
  if v_unit is null or not (case v_type
    when 'manned_post' then v_unit in ('shift', 'hour')
    when 'per_visit' then v_unit = 'visit'
    else v_unit = 'shift' end) then
    raise exception 'Choose how the client will pay.' using errcode = 'MLNR2';
  end if;
  if jsonb_typeof(p_rota -> 'posts') is distinct from 'array'
    or jsonb_array_length(p_rota -> 'posts') not between 1 and 20 then
    raise exception 'Add 1 to 20 shifts.' using errcode = 'MLPC8';
  end if;
  select s.* into v_site from public.sites s
  where s.organisation_id = p_organisation_id and s.id = (p_rota ->> 'site_id')::uuid
    and s.kind = 'client' and not s.is_placeholder;
  if v_site.id is null or v_site.client_id is distinct from (p_rota ->> 'client_id')::uuid then
    raise exception 'That site wasn''t found at this client.' using errcode = 'P0002';
  end if;
  insert into public.contracts (organisation_id, client_id, name, type, start_date)
  values (
    p_organisation_id, v_site.client_id,
    coalesce(nullif(btrim(p_rota ->> 'name'), ''), v_site.name), v_type,
    (p_rota ->> 'start_date')::date
  )
  returning id into v_contract;
  insert into public.contract_sites (organisation_id, contract_id, site_id)
  values (p_organisation_id, v_contract, v_site.id);
  for v_post in select value from jsonb_array_elements(p_rota -> 'posts') loop
    v_days := private.check_requirement_values(
      array(select jsonb_array_elements_text(v_post -> 'days')::smallint),
      (v_post ->> 'start')::time, (v_post ->> 'end')::time, (v_post ->> 'count')::integer
    );
    insert into public.headcount_requirements (
      organisation_id, contract_id, site_id, post_name, role, band, unit, days_of_week,
      start_time, end_time, required_count
    ) values (
      p_organisation_id, v_contract, v_site.id, nullif(btrim(v_post ->> 'post_name'), ''),
      btrim(v_post ->> 'role'), coalesce(nullif(btrim(v_post ->> 'band'), ''), 'standard'), v_unit,
      v_days, (v_post ->> 'start')::time, (v_post ->> 'end')::time, (v_post ->> 'count')::integer
    );
  end loop;
  return private.start_contract_without_rates(
    p_organisation_id, v_contract, (p_rota ->> 'start_date')::date,
    coalesce((p_rota ->> 'send_welcome')::boolean, false)
  ) || jsonb_build_object('client_id', v_site.client_id, 'site_id', v_site.id);
end;
$$;

-- What waits on one contract, and a fingerprint of it: agreeing is refused when it changed meanwhile.
create function private.rates_waiting(p_organisation_id uuid, p_contract_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_contract public.contracts%rowtype;
  v_result jsonb;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t see what waits for a price.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'billing');
  if private.member_area_hidden(p_organisation_id, private.session_uid(), 'unbilled') then
    perform private.assert_area_visible(p_organisation_id, 'clients');
  end if;
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = p_contract_id;
  if v_contract.id is null then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  select jsonb_build_object(
    'started_without_rates', v_contract.started_without_rates,
    'waiting', private.contract_waits_for_rates(p_contract_id),
    'type', v_contract.type,
    'work_invoiced', private.contract_work_invoiced(p_organisation_id, p_contract_id),
    'invoiced', exists (
      select 1 from public.invoice_lines l
      join public.rate_cards r on r.organisation_id = l.organisation_id and r.id = l.rate_card_id
      where l.organisation_id = p_organisation_id and r.contract_id = p_contract_id
    ),
    'posts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'site_id', p.site_id, 'role', p.role, 'band', p.band,
        'unit', p.unit, 'opened_on', p.opened_on, 'closed_on', p.closed_on
      ) order by p.created_at, p.id)
      from public.posts p
      where p.organisation_id = p_organisation_id and p.contract_id = p_contract_id
        and (p.closed_on is null or p.closed_on >= p.opened_on)
    ), '[]'::jsonb),
    'write_offs', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', w.id, 'post_id', w.post_id, 'from', lower(w.days), 'to', upper(w.days) - 1,
        'reason', w.reason, 'created_at', w.created_at
      ) order by lower(w.days), w.id)
      from private.standing_write_offs(p_organisation_id, p_contract_id) w
    ), '[]'::jsonb),
    'digest', md5(coalesce((
      select string_agg(u.id::text || ':' || u.quantity_minutes || ':' || u.ot_minutes, ',' order by u.id)
      from public.work_units u
      where u.organisation_id = p_organisation_id and u.contract_id = p_contract_id
        and u.status = 'approved'
    ), '') || '|' || coalesce((
      select string_agg(l.id::text || ':' || l.worked_minutes || ':' || l.ot_minutes, ',' order by l.id)
      from public.timesheet_lines l
      join public.posts p on p.organisation_id = l.organisation_id and p.id = l.post_id
      where l.organisation_id = p_organisation_id and p.contract_id = p_contract_id
        and l.status in ('pending', 'disputed') and l.shift_assignment_id is not null
        and (l.worked_minutes > 0 or l.ot_minutes > 0)
    ), '') || '|' || coalesce((
      select string_agg(p.id::text || ':' || coalesce(p.closed_on::text, ''), ',' order by p.id)
      from public.posts p where p.organisation_id = p_organisation_id and p.contract_id = p_contract_id
    ), '') || '|' || coalesce((
      select string_agg(w.id::text, ',' order by w.id)
      from private.standing_write_offs(p_organisation_id, p_contract_id) w
    ), '') || '|' || coalesce((
      select string_agg(r.id::text, ',' order by r.id)
      from public.rate_cards r where r.contract_id = p_contract_id
    ), '') || '|' || v_contract.type || '|' || coalesce(v_contract.end_date::text, '')
      || '|' || private.org_today(p_organisation_id)::text)
  ) into v_result;
  return v_result;
end;
$$;

create function private.agree_contract_rates(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_versions jsonb,
  p_expected text,
  p_write_off_reason text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_contract public.contracts%rowtype;
  v_today date;
  v_count integer;
  v_i integer;
  v_version jsonb;
  v_from date;
  v_next date;
  v_to date;
  v_first date;
  v_card uuid;
  v_missing text;
  v_gap record;
  v_written integer := 0;
begin
  v_uid := private.require_rate_waiting_role(p_organisation_id, array['owner', 'admin', 'ops_manager'],
    'Your role can''t change rates on this contract.', 'clients');
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = p_contract_id
  for update;
  if v_contract.id is null then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  if not private.contract_waits_for_rates(p_contract_id) then
    raise exception 'This contract isn''t waiting for its first rates. Use Change rates instead.'
      using errcode = 'MLNR3';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('invoice_contract:' || p_contract_id::text, 0));
  if p_expected is distinct from private.rates_waiting(p_organisation_id, p_contract_id) ->> 'digest' then
    raise exception 'The days waiting changed since you looked. Check the new figures and confirm again.'
      using errcode = 'MLNR7';
  end if;
  v_today := private.org_today(p_organisation_id);
  v_count := case when jsonb_typeof(p_versions) = 'array' then jsonb_array_length(p_versions) else 0 end;
  if v_count not between 1 and 12 then
    raise exception 'Add 1 to 12 price dates.' using errcode = 'MLNR4';
  end if;

  v_first := (p_versions -> 0 ->> 'effective_from')::date;
  if v_first is null or v_first < v_contract.go_live_date then
    raise exception 'The first price starts on % or later, the first day of work.',
      to_char(v_contract.go_live_date, 'FMDD Mon YYYY') using errcode = 'MLNR4';
  end if;

  -- Days before the first price are settled in the same go: written off by someone who may, or refused.
  if v_first > v_contract.go_live_date then
    for v_gap in
      select g.post_id, lower(g.piece) as from_date, upper(g.piece) - 1 as to_date
      from private.unsettled_days(p_organisation_id, p_contract_id, v_contract.go_live_date, v_first - 1) g
      order by g.post_id nulls first, lower(g.piece)
    loop
      if nullif(btrim(coalesce(p_write_off_reason, '')), '') is null then
        raise exception 'The days from % to % have no price. Start the price earlier, or mark them "Won''t be billed" with a reason.',
          to_char(v_gap.from_date, 'FMDD Mon YYYY'), to_char(v_gap.to_date, 'FMDD Mon YYYY')
          using errcode = 'MLNR6';
      end if;
      perform private.insert_write_off(
        p_organisation_id, p_contract_id, v_gap.post_id, v_gap.from_date, v_gap.to_date, p_write_off_reason
      );
      v_written := v_written + 1;
    end loop;
  end if;

  perform set_config('metalira.rates_agreeing', p_contract_id::text, true);
  for v_i in 0 .. v_count - 1 loop
    v_version := p_versions -> v_i;
    v_from := (v_version ->> 'effective_from')::date;
    v_next := (p_versions -> (v_i + 1) ->> 'effective_from')::date;
    if v_from is null or (v_i < v_count - 1 and (v_next is null or v_next <= v_from)) then
      raise exception 'Give each price its own date, oldest first.' using errcode = 'MLNR4';
    end if;
    if v_contract.end_date is not null and v_from > v_contract.end_date then
      raise exception 'The contract ends on %, so no price starts after it.',
        to_char(v_contract.end_date, 'FMDD Mon YYYY') using errcode = 'MLNR4';
    end if;
    v_to := coalesce(v_next - 1, v_contract.end_date);
    -- A price in another unit would be kept and never used.
    if jsonb_typeof(v_version -> 'lines') is distinct from 'array' or exists (
      select 1 from jsonb_array_elements(v_version -> 'lines') l
      where not case v_contract.type
        when 'fixed_monthly' then l.value ->> 'unit' = 'month'
        else l.value ->> 'unit' in ('shift', 'hour', 'visit') end is true
    ) then
      raise exception 'Give the price the way this contract is charged: %.', case v_contract.type
        when 'fixed_monthly' then 'an amount a month'
        else 'per shift, hour or visit' end
        using errcode = 'MLNR4';
    end if;
    if v_contract.type <> 'fixed_monthly' then
      -- One contract is priced all together: every post staffed on these days has a price, unless its
      -- days here were all written off.
      select string_agg(distinct p.role || case when private.rate_key_part(p.band) = 'standard' then ''
          else ' · ' || p.band end || ' (' || p.unit || ')', ', ')
      into v_missing
      from public.posts p
      where p.organisation_id = p_organisation_id and p.contract_id = p_contract_id
        and (p.closed_on is null or p.closed_on >= p.opened_on)
        and daterange(p.opened_on, p.closed_on, '[]') && daterange(v_from, v_to, '[]')
        and exists (
          select 1 from private.unsettled_days(p_organisation_id, p_contract_id, v_from, v_to) g
          where g.post_id = p.id
        )
        and not exists (
          select 1 from jsonb_array_elements(v_version -> 'lines') l
          where private.rate_key_part(l.value ->> 'role') = private.rate_key_part(p.role)
            and private.rate_key_part(coalesce(nullif(btrim(l.value ->> 'band'), ''), 'standard'))
              = private.rate_key_part(p.band)
            and l.value ->> 'unit' = p.unit
        );
      if v_missing is not null then
        raise exception 'No price for % from %. Price every post, or close the post and mark its days "Won''t be billed".',
          v_missing, to_char(v_from, 'FMDD Mon YYYY') using errcode = 'MLNR5';
      end if;
    end if;
    insert into public.rate_cards (organisation_id, contract_id, effective_from, effective_to, note)
    values (p_organisation_id, p_contract_id, v_from, v_to, nullif(btrim(v_version ->> 'note'), ''))
    returning id into v_card;
    perform private.rate_card_insert_lines(p_organisation_id, v_card, v_version -> 'lines');
  end loop;
  perform set_config('metalira.rates_agreeing', '', true);

  -- Counts and dates only: the audit log is read by roles that don't see billing.
  perform private.log_audit_impl(
    p_organisation_id, 'contract.rates_agreed', 'contracts', p_contract_id, null,
    jsonb_build_object(
      'client_id', v_contract.client_id, 'reference', v_contract.reference, 'versions', v_count,
      'from', v_first, 'worked_up_to', v_today, 'write_offs', v_written
    ),
    null
  );
  return jsonb_build_object(
    'contract_id', p_contract_id, 'versions', v_count, 'write_offs', v_written
  );
end;
$$;

-- The days from p_from to p_to (null: no end) no write-off covers: one row a post, inside its open days;
-- one for the whole contract (post null) when it is charged by the month.
create function private.unsettled_days(p_organisation_id uuid, p_contract_id uuid, p_from date, p_to date)
returns table (post_id uuid, piece daterange)
language sql
stable
security definer
set search_path = ''
as $$
  select t.post_id, d.piece
  from (
    select p.id as post_id, daterange(p.opened_on, p.closed_on, '[]') as open_days
    from public.posts p
    join public.contracts c on c.organisation_id = p.organisation_id and c.id = p.contract_id
    where p.organisation_id = p_organisation_id and p.contract_id = p_contract_id
      and c.type <> 'fixed_monthly' and (p.closed_on is null or p.closed_on >= p.opened_on)
    union all
    select null, daterange(c.go_live_date, c.end_date, '[]')
    from public.contracts c
    where c.organisation_id = p_organisation_id and c.id = p_contract_id and c.type = 'fixed_monthly'
  ) t
  cross join lateral unnest(
    datemultirange(t.open_days * daterange(p_from, p_to, '[]')) - coalesce((
      select range_agg(w.days) from private.standing_write_offs(p_organisation_id, p_contract_id) w
      where w.post_id is null or w.post_id = t.post_id
    ), '{}'::datemultirange)
  ) as d(piece)
$$;
revoke all on function private.unsettled_days(uuid, uuid, date, date) from public, anon, authenticated;

-- Each post (or the monthly amount) with a day from p_from to p_to that no agreed price covers: a version
-- in force whose line has the post's own role, band and unit, or a month line when charged by the month.
create function private.days_without_price(
  p_organisation_id uuid, p_contract_id uuid, p_post_id uuid, p_from date, p_to date
)
returns table (post_id uuid, label text)
language sql
stable
security definer
set search_path = ''
as $$
  select t.post_id, t.label
  from (
    select p.id as post_id, p.role, p.band, p.unit,
      p.role || case when private.rate_key_part(p.band) = 'standard' then '' else ' · ' || p.band end
        || ' (' || p.unit || ')' as label,
      daterange(p.opened_on, p.closed_on, '[]') * daterange(p_from, p_to, '[]') as days
    from public.posts p
    join public.contracts c on c.organisation_id = p.organisation_id and c.id = p.contract_id
    where p.organisation_id = p_organisation_id and p.contract_id = p_contract_id
      and c.type <> 'fixed_monthly' and (p_post_id is null or p.id = p_post_id)
      and (p.closed_on is null or p.closed_on >= p.opened_on)
    union all
    select null, null, null, 'month', 'the monthly amount',
      daterange(c.go_live_date, c.end_date, '[]') * daterange(p_from, p_to, '[]')
    from public.contracts c
    where c.organisation_id = p_organisation_id and c.id = p_contract_id and c.type = 'fixed_monthly'
  ) t
  where not isempty(datemultirange(t.days) - coalesce((
    select range_agg(daterange(r.effective_from, r.effective_to, '[]'))
    from public.rate_cards r
    where r.contract_id = p_contract_id and exists (
      select 1 from public.rate_card_lines l
      where l.rate_card_id = r.id and l.unit = t.unit
        and (t.post_id is null or (
          private.rate_key_part(l.role) = private.rate_key_part(t.role)
          and private.rate_key_part(l.band) = private.rate_key_part(t.band)
        ))
    )
  ), '{}'::datemultirange))
$$;
revoke all on function private.days_without_price(uuid, uuid, uuid, date, date) from public, anon, authenticated;

-- One write-off, after every check. Owner, super admin or Finance; days with no agreed price only.
create function private.insert_write_off(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_post_id uuid,
  p_from date,
  p_to date,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_contract public.contracts%rowtype;
  v_reason text;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance']) then
    raise exception 'Only an owner, a super admin or Finance marks days as "Won''t be billed".'
      using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'unbilled');
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = p_contract_id
  for update;
  if v_contract.id is null then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  if not private.contract_waits_for_rates(p_contract_id) then
    raise exception 'Only days with no agreed price can be marked "Won''t be billed".'
      using errcode = 'MLNR3';
  end if;
  if p_post_id is not null and v_contract.type = 'fixed_monthly' then
    raise exception 'This contract is charged by the month, so choose the days for the whole contract.'
      using errcode = 'MLNR9';
  end if;
  if p_post_id is not null and not exists (
    select 1 from public.posts p
    where p.organisation_id = p_organisation_id and p.id = p_post_id and p.contract_id = p_contract_id
  ) then
    raise exception 'That post wasn''t found on this contract.' using errcode = 'P0002';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_from < v_contract.go_live_date
    or p_to > least(v_contract.end_date, private.org_today(p_organisation_id)) then
    raise exception 'Choose days from % to %.', to_char(v_contract.go_live_date, 'FMDD Mon YYYY'),
      to_char(least(v_contract.end_date, private.org_today(p_organisation_id)), 'FMDD Mon YYYY')
      using errcode = 'MLNR9';
  end if;
  if exists (
    select 1 from private.standing_write_offs(p_organisation_id, p_contract_id) w
    where w.days && daterange(p_from, p_to, '[]')
      and (w.post_id is null or p_post_id is null or w.post_id = p_post_id)
  ) then
    raise exception 'Some of these days are already marked "Won''t be billed".' using errcode = 'MLNR9';
  end if;
  v_reason := private.cost_plain_text(p_reason, 3, 500,
    'Give the reason in 3 to 500 characters of plain text, without web addresses or personal numbers.');
  insert into public.billing_write_offs (
    organisation_id, contract_id, post_id, from_date, to_date, reason, created_by
  ) values (p_organisation_id, p_contract_id, p_post_id, p_from, p_to, v_reason, v_uid)
  returning id into v_id;
  perform private.log_audit_impl(
    p_organisation_id, 'billing.days_written_off', 'billing_write_offs', v_id, null,
    jsonb_build_object('contract_id', p_contract_id, 'post_id', p_post_id, 'from', p_from, 'to', p_to),
    v_reason
  );
  return v_id;
end;
$$;
revoke all on function private.insert_write_off(uuid, uuid, uuid, date, date, text) from public, anon, authenticated;

create function private.write_off_unpriced_days(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_post_id uuid,
  p_from date,
  p_to date,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.require_rate_waiting_role(p_organisation_id, array['owner', 'super_admin', 'finance'],
    'Only an owner, a super admin or Finance marks days as "Won''t be billed".', 'unbilled');
  return jsonb_build_object('id', private.insert_write_off(
    p_organisation_id, p_contract_id, p_post_id, p_from, p_to, p_reason
  ));
end;
$$;

create function private.undo_billing_write_off(p_organisation_id uuid, p_write_off_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_row public.billing_write_offs%rowtype;
  v_missing text;
  v_reason text;
  v_id uuid;
begin
  v_uid := private.require_rate_waiting_role(p_organisation_id, array['owner', 'super_admin', 'finance'],
    'Only an owner, a super admin or Finance changes days marked "Won''t be billed".', 'unbilled');
  select w.* into v_row from public.billing_write_offs w
  where w.organisation_id = p_organisation_id and w.id = p_write_off_id and w.reverses_id is null;
  if v_row.id is null then
    raise exception 'That entry wasn''t found.' using errcode = 'P0002';
  end if;
  perform 1 from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = v_row.contract_id for update;
  if exists (select 1 from public.billing_write_offs u where u.reverses_id = v_row.id) then
    raise exception 'This was already undone.' using errcode = 'MLNRC';
  end if;
  -- Once rates are agreed, a day put back needs its own post's price: nothing could give it one afterwards.
  if exists (select 1 from public.rate_cards r where r.contract_id = v_row.contract_id) then
    select string_agg(distinct u.label, ', ') into v_missing
    from private.days_without_price(
      p_organisation_id, v_row.contract_id, v_row.post_id, v_row.from_date, v_row.to_date
    ) u;
    if v_missing is not null then
      raise exception 'No agreed price covers these days for %, so they would never be billed. Take back the rates and agree them again with that price, or leave the days as they are and add a line by hand to a draft invoice.',
        v_missing using errcode = 'MLNRC';
    end if;
  end if;
  v_reason := private.cost_plain_text(p_reason, 3, 500,
    'Give the reason in 3 to 500 characters of plain text, without web addresses or personal numbers.');
  insert into public.billing_write_offs (
    organisation_id, contract_id, post_id, from_date, to_date, reason, reverses_id, created_by
  ) values (
    p_organisation_id, v_row.contract_id, v_row.post_id, v_row.from_date, v_row.to_date, v_reason,
    v_row.id, v_uid
  ) returning id into v_id;
  perform private.log_audit_impl(
    p_organisation_id, 'billing.days_write_off_undone', 'billing_write_offs', v_id,
    jsonb_build_object('write_off_id', v_row.id, 'contract_id', v_row.contract_id, 'post_id', v_row.post_id,
      'from', v_row.from_date, 'to', v_row.to_date),
    null, v_reason
  );
  return jsonb_build_object('id', v_id);
end;
$$;

-- How the client pays, changed while no rate is agreed: "I don't know yet" is never a dead end. The
-- contract's type, its posts' unit and its approved Work Units change together; nothing else does, and
-- workers' pay reads none of the three.
create function private.change_client_pay_way(
  p_organisation_id uuid, p_contract_id uuid, p_type text, p_unit text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_contract public.contracts%rowtype;
  v_units text;
  v_posts integer;
  v_work integer;
begin
  perform private.require_rate_waiting_role(p_organisation_id, array['owner', 'admin', 'ops_manager'],
    'Your role can''t change how this client pays.', 'clients');
  if not coalesce((p_type = 'manned_post' and p_unit in ('shift', 'hour'))
    or (p_type = 'per_visit' and p_unit = 'visit')
    or (p_type = 'fixed_monthly' and p_unit = 'shift'), false) then
    raise exception 'Choose how the client will pay.' using errcode = 'MLNR2';
  end if;
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = p_contract_id
  for update;
  if v_contract.id is null then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  if not private.contract_waits_for_rates(p_contract_id) then
    raise exception 'How a client pays changes only while no rate is agreed.' using errcode = 'MLNRE';
  end if;
  if private.contract_work_invoiced(p_organisation_id, p_contract_id) then
    raise exception 'Work on this contract has been on an invoice, so how the client pays is kept.'
      using errcode = 'MLNRE';
  end if;
  select string_agg(distinct p.unit, ',' order by p.unit) into v_units
  from public.posts p
  where p.organisation_id = p_organisation_id and p.contract_id = p_contract_id;
  if v_contract.type = p_type and v_units is not distinct from p_unit then
    raise exception 'This client already pays that way.' using errcode = 'MLNRE';
  end if;
  -- A month is charged whole: days taken off one post would silently count again.
  if p_type = 'fixed_monthly' and exists (
    select 1 from private.standing_write_offs(p_organisation_id, p_contract_id) w where w.post_id is not null
  ) then
    raise exception 'Some days of one post are marked "Won''t be billed". Put them back first: a monthly amount covers every post.'
      using errcode = 'MLNRE';
  end if;

  perform set_config('metalira.pay_way_changing', p_contract_id::text, true);
  update public.contracts c set type = p_type
  where c.organisation_id = p_organisation_id and c.id = p_contract_id and c.type <> p_type;
  update public.posts p set unit = p_unit
  where p.organisation_id = p_organisation_id and p.contract_id = p_contract_id and p.unit <> p_unit;
  get diagnostics v_posts = row_count;
  update public.work_units u
  set unit = p_unit, contract_type = p_type, billable = private.work_unit_billable(p_type)
  where u.organisation_id = p_organisation_id and u.contract_id = p_contract_id
    and u.kind = 'shift_post' and u.status = 'approved'
    and (u.unit, u.contract_type) is distinct from (p_unit, p_type);
  get diagnostics v_work = row_count;
  perform set_config('metalira.pay_way_changing', '', true);

  perform private.log_audit_impl(
    p_organisation_id, 'contract.pay_way_changed', 'contracts', p_contract_id,
    jsonb_build_object('type', v_contract.type, 'units', v_units),
    jsonb_build_object('type', p_type, 'unit', p_unit, 'posts', v_posts, 'days', v_work), null
  );
  return jsonb_build_object('contract_id', p_contract_id, 'type', p_type, 'unit', p_unit, 'days', v_work);
end;
$$;

create function private.take_back_agreed_rates(p_organisation_id uuid, p_contract_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_contract public.contracts%rowtype;
  v_reason text;
  v_versions integer;
  v_card uuid;
begin
  perform private.require_rate_waiting_role(p_organisation_id, array['owner', 'admin', 'ops_manager'],
    'Your role can''t change rates on this contract.', 'clients');
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = p_contract_id
  for update;
  if v_contract.id is null then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('invoice_contract:' || p_contract_id::text, 0));
  select count(*) into v_versions from public.rate_cards r where r.contract_id = p_contract_id;
  if not v_contract.started_without_rates or v_versions = 0 then
    raise exception 'Only rates agreed after the work started can be taken back.' using errcode = 'MLNR3';
  end if;
  if exists (
    select 1 from public.invoice_lines l
    join public.rate_cards r on r.organisation_id = l.organisation_id and r.id = l.rate_card_id
    where l.organisation_id = p_organisation_id and r.contract_id = p_contract_id
  ) then
    raise exception 'An invoice or a draft has used these rates, so they are kept. If the price was too low, add a line by hand to the draft; if it was too high, post it and credit the difference.'
      using errcode = 'MLNR8';
  end if;
  v_reason := private.cost_plain_text(p_reason, 3, 500,
    'Give the reason in 3 to 500 characters of plain text, without web addresses or personal numbers.');
  perform set_config('metalira.rates_taking_back', p_contract_id::text, true);
  -- Oldest first: rate_cards_reopen_previous then finds no version before the one removed.
  for v_card in
    select r.id from public.rate_cards r where r.contract_id = p_contract_id order by r.effective_from
  loop
    delete from public.rate_card_lines l where l.rate_card_id = v_card;
    delete from public.rate_cards r where r.id = v_card;
  end loop;
  perform set_config('metalira.rates_taking_back', '', true);
  perform private.log_audit_impl(
    p_organisation_id, 'contract.rates_taken_back', 'contracts', p_contract_id,
    jsonb_build_object('client_id', v_contract.client_id, 'reference', v_contract.reference,
      'versions', v_versions),
    null, v_reason
  );
  return jsonb_build_object('contract_id', p_contract_id, 'versions', v_versions);
end;
$$;

-- Days with no agreed price, and days that won't be billed, by month and contract: for the money
-- screens, which would otherwise show NGN 0 billed and a loss. Only contracts that started without rates.
create function private.unpriced_days(p_organisation_id uuid, p_from date, p_to date)
returns table (
  month date, client_id uuid, contract_id uuid, site_id uuid, waiting_days integer, written_off_days integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_today date;
  v_from date;
  v_to date;
begin
  perform private.assert_overhead_member(
    p_organisation_id, private.session_uid(), private.overhead_reader_packs(), 'Your role can''t read margins.'
  );
  perform private.assert_section_on(p_organisation_id, 'billing');
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Choose a start on or before the end.' using errcode = '22023';
  end if;
  v_today := private.org_today(p_organisation_id);
  v_from := date_trunc('month', p_from)::date;
  v_to := least((date_trunc('month', p_to) + interval '1 month')::date - 1, v_today);
  if p_to >= (v_from + interval '12 months')::date then
    raise exception 'Choose 12 months or less.' using errcode = '22023';
  end if;
  return query
  with c as (
    select c.id, c.client_id, c.type, c.go_live_date, c.end_date
    from public.contracts c
    where c.organisation_id = p_organisation_id and c.started_without_rates
  ),
  off as materialized (
    select w.contract_id, w.post_id, w.days from private.standing_write_offs(p_organisation_id) w
  ),
  days as (
    select date_trunc('month', u.work_date)::date as mo, c.client_id as cl, c.id as ct, u.site_id as st,
      exists (
        select 1 from off o
        where o.contract_id = c.id and (o.post_id is null or o.post_id = u.post_id) and o.days @> u.work_date
      ) as gone,
      exists (
        select 1 from public.rate_cards r
        join public.rate_card_lines l on l.rate_card_id = r.id and l.unit = u.unit
          and private.rate_key_part(l.role) = private.rate_key_part(p.role)
          and private.rate_key_part(l.band) = private.rate_key_part(p.band)
        where r.contract_id = c.id and r.effective_from <= u.work_date
          and (r.effective_to is null or r.effective_to >= u.work_date)
      ) as priced
    from c
    join public.work_units u on u.organisation_id = p_organisation_id and u.contract_id = c.id
    join public.posts p on p.organisation_id = u.organisation_id and p.id = u.post_id
    where c.type <> 'fixed_monthly' and u.status = 'approved' and u.billable
      and u.work_date between v_from and v_to
    union all
    -- By the month: every calendar day of the contract, once, whatever its sites.
    select date_trunc('month', d.day)::date, c.client_id, c.id, null,
      exists (
        select 1 from off o where o.contract_id = c.id and o.post_id is null and o.days @> d.day::date
      ),
      exists (
        select 1 from public.rate_cards r
        join public.rate_card_lines l on l.rate_card_id = r.id and l.unit = 'month'
        where r.contract_id = c.id and r.effective_from <= d.day::date
          and (r.effective_to is null or r.effective_to >= d.day::date)
      )
    from c
    cross join lateral generate_series(
      greatest(c.go_live_date, v_from), least(c.end_date, v_to), interval '1 day'
    ) as d(day)
    where c.type = 'fixed_monthly'
  )
  select d.mo, d.cl, d.ct, d.st,
    (count(*) filter (where not d.gone and not d.priced))::integer,
    (count(*) filter (where d.gone))::integer
  from days d
  where d.gone or not d.priced
  group by d.mo, d.cl, d.ct, d.st
  order by d.mo, d.ct, d.st;
end;
$$;

do $$
declare
  v_name text;
begin
  foreach v_name in array array[
    'start_contract_without_rates(uuid, uuid, date, boolean)', 'start_rota_without_rates(uuid, jsonb)',
    'rates_waiting(uuid, uuid)', 'agree_contract_rates(uuid, uuid, jsonb, text, text)',
    'write_off_unpriced_days(uuid, uuid, uuid, date, date, text)',
    'undo_billing_write_off(uuid, uuid, text)', 'take_back_agreed_rates(uuid, uuid, text)',
    'change_client_pay_way(uuid, uuid, text, text)',
    'unpriced_days(uuid, date, date)'
  ] loop
    execute 'revoke all on function private.' || v_name || ' from public, anon';
    execute 'grant execute on function private.' || v_name || ' to authenticated';
  end loop;
end;
$$;

create function public.start_contract_without_rates(
  p_organisation_id uuid, p_contract_id uuid, p_go_live_date date default null, p_send_welcome boolean default false
) returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.start_contract_without_rates(p_organisation_id, p_contract_id, p_go_live_date, p_send_welcome) $$;
create function public.start_rota_without_rates(p_organisation_id uuid, p_rota jsonb)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.start_rota_without_rates(p_organisation_id, p_rota) $$;
create function public.rates_waiting(p_organisation_id uuid, p_contract_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.rates_waiting(p_organisation_id, p_contract_id) $$;
create function public.agree_contract_rates(
  p_organisation_id uuid, p_contract_id uuid, p_versions jsonb, p_expected text, p_write_off_reason text default null
) returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.agree_contract_rates(p_organisation_id, p_contract_id, p_versions, p_expected, p_write_off_reason) $$;
create function public.write_off_unpriced_days(
  p_organisation_id uuid, p_contract_id uuid, p_from date, p_to date, p_reason text, p_post_id uuid default null
) returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.write_off_unpriced_days(p_organisation_id, p_contract_id, p_post_id, p_from, p_to, p_reason) $$;
create function public.undo_billing_write_off(p_organisation_id uuid, p_write_off_id uuid, p_reason text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.undo_billing_write_off(p_organisation_id, p_write_off_id, p_reason) $$;
create function public.take_back_agreed_rates(p_organisation_id uuid, p_contract_id uuid, p_reason text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.take_back_agreed_rates(p_organisation_id, p_contract_id, p_reason) $$;
create function public.change_client_pay_way(p_organisation_id uuid, p_contract_id uuid, p_type text, p_unit text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.change_client_pay_way(p_organisation_id, p_contract_id, p_type, p_unit) $$;
create function public.unpriced_days(p_organisation_id uuid, p_from date, p_to date)
returns table (
  month date, client_id uuid, contract_id uuid, site_id uuid, waiting_days integer, written_off_days integer
) language sql stable security invoker set search_path = ''
as $$ select * from private.unpriced_days(p_organisation_id, p_from, p_to) $$;

do $$
declare
  v_name text;
begin
  foreach v_name in array array[
    'start_contract_without_rates(uuid, uuid, date, boolean)', 'start_rota_without_rates(uuid, jsonb)',
    'rates_waiting(uuid, uuid)', 'agree_contract_rates(uuid, uuid, jsonb, text, text)',
    'write_off_unpriced_days(uuid, uuid, date, date, text, uuid)',
    'undo_billing_write_off(uuid, uuid, text)', 'take_back_agreed_rates(uuid, uuid, text)',
    'change_client_pay_way(uuid, uuid, text, text)',
    'unpriced_days(uuid, date, date)'
  ] loop
    execute 'revoke all on function public.' || v_name || ' from public, anon';
    execute 'grant execute on function public.' || v_name || ' to authenticated';
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. What already reads a rate or a waiting day
-- ---------------------------------------------------------------------------------------------

-- A post can be added without a price while the contract has none at all.
select private.patch_once(
  'private.add_post(uuid, uuid, uuid, text, text, text, text, date, smallint[], time, time, integer, boolean, text)'::regprocedure,
  '  if not exists (
    select 1 from public.rate_cards r
    where r.contract_id = p_contract_id
      and r.effective_from <= p_from',
  '  if not private.contract_waits_for_rates(p_contract_id) and not exists ( -- 13.7
    select 1 from public.rate_cards r
    where r.contract_id = p_contract_id
      and r.effective_from <= p_from');

select private.patch_once('private.unbilled_inputs(uuid, date, uuid[])'::regprocedure,
  '          from private.fixed_period_billed_ranges(p_organisation_id, c.id) as r (range)',
  '          from private.fixed_period_settled_ranges(p_organisation_id, c.id) as r (range) -- 13.7');
select private.patch_once('private.unbilled_inputs(uuid, date, uuid[])'::regprocedure,
  '        and not private.work_unit_on_invoice(p_organisation_id, u.id)',
  '        and not private.work_unit_on_invoice(p_organisation_id, u.id)
        and not exists ( -- 13.7
          select 1 from private.standing_write_offs(p_organisation_id) w
          where w.contract_id = u.contract_id and (w.post_id is null or w.post_id = u.post_id)
            and w.days @> u.work_date
        )');
select private.patch_once('private.unbilled_inputs(uuid, date, uuid[])'::regprocedure,
  '          and private.work_unit_billable(c.type)',
  '          and private.work_unit_billable(c.type)
          and not exists ( -- 13.7
            select 1 from private.standing_write_offs(p_organisation_id) w
            where w.contract_id = p.contract_id and (w.post_id is null or w.post_id = p.id)
              and w.days @> l.work_date
          )');

select private.patch_once('private.invoice_draft_inputs(uuid, uuid, date, date, date, uuid)'::regprocedure,
  '          and s.invoice_id is distinct from p_invoice_id
      ), ''[]''::jsonb),',
  '          and s.invoice_id is distinct from p_invoice_id
      ), ''[]''::jsonb) || coalesce(( -- 13.7
        select jsonb_agg(jsonb_build_object(''from'', lower(w.days), ''to'', upper(w.days) - 1) order by w.days)
        from private.standing_write_offs(p_organisation_id, p_contract_id) w
        where w.post_id is null
      ), ''[]''::jsonb),');
select private.patch_once('private.invoice_draft_inputs(uuid, uuid, date, date, date, uuid)'::regprocedure,
  '        and u.work_date between p_period_from and p_period_to',
  '        and u.work_date between p_period_from and p_period_to
        and not exists ( -- 13.7
          select 1 from private.standing_write_offs(p_organisation_id, p_contract_id) w
          where (w.post_id is null or w.post_id = u.post_id) and w.days @> u.work_date
        )');

select private.patch_once('private.billing_waiting_items(uuid)'::regprocedure,
  '    and not private.work_unit_on_invoice(p_organisation_id, u.id)',
  '    and not private.work_unit_on_invoice(p_organisation_id, u.id)
    and not exists ( -- 13.7
      select 1 from private.standing_write_offs(p_organisation_id) w
      where w.contract_id = u.contract_id and (w.post_id is null or w.post_id = u.post_id)
        and w.days @> u.work_date
    )');
select private.patch_once('private.billing_waiting_items(uuid)'::regprocedure,
  '        select range_agg(r) from private.fixed_period_billed_ranges(p_organisation_id, c.id) as r',
  '        select range_agg(r) from private.fixed_period_settled_ranges(p_organisation_id, c.id) as r -- 13.7');
select private.patch_once('private.billing_waiting_items(uuid)'::regprocedure,
  '    and private.work_unit_billable(c.type)',
  '    and private.work_unit_billable(c.type)
    and not exists ( -- 13.7
      select 1 from private.standing_write_offs(p_organisation_id) w
      where w.contract_id = p.contract_id and (w.post_id is null or w.post_id = p.id)
        and w.days @> l.work_date
    )');

-- Only the change itself writes these.
select private.patch_once('public.log_audit(uuid, text, text, uuid, jsonb, jsonb, text)'::regprocedure,
  '  -- 12.7, and 12.9''s own; 12.0''s and 12.5''s (12.8, L2)',
  '  or p_action in ( -- 13.7
    ''contract.started_without_rates'', ''contract.rates_agreed'', ''contract.rates_taken_back'',
    ''contract.pay_way_changed'', ''billing.days_written_off'', ''billing.days_write_off_undone''
  )
  -- 12.7, and 12.9''s own; 12.0''s and 12.5''s (12.8, L2)');

drop function private.patch_once(regprocedure, text, text);
