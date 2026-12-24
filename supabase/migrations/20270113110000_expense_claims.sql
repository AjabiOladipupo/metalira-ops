-- Slice 3.2: expense claims (docs/PHASE_12_WAVE_3.md "3.2 Expense claims" and "What 3.2 built";
-- decisions 6 and 7). Staff send a receipt, their line manager approves, and above a limit the
-- company sets a second person (Finance) approves too. Off for every company until it switches it on.
--
-- Paying (section 11): an approved claim is paid once, on the next regular run or a final-pay run, as
-- its own "Expenses repaid" payslip line added to net pay and outside gross pay, so outside PAYE,
-- pension, NHF, NSITF, ITF, the one-third deduction limit and the minimum-wage check (the
-- accountant's answers of 24 Dec 2026 as the owner reported them; docs/RULES_NIGERIA.md).
--
-- 1. expense_settings: insert-only; the latest row is the company's switch and second-approval limit.
-- 2. expense_receipts: a photo in the private `expense-receipts` bucket, recorded by the server
--    after checking its bytes, together with its claim.
-- 3. expense_claims: insert-only, the claimant's own. Whether it needs Finance is fixed when sent.
-- 4. expense_claim_decisions: insert-only: the manager's and Finance's answers, a withdrawal, a
--    cancellation after approval, and where its cost sits. A claim's status is read from these.
--
-- Nobody approves their own claim (their employee record, linked login or the record's email). The
-- two approvals are two different people. Final approval writes one cost entry (7.1); billing it on
-- is the 7.4 rules' business.
--
-- Refusals: MLEX0 never through Lira; MLEX1 claims and answers are kept as written; MLEX2 not
-- switched on; MLEX3 no employee record to claim for; MLEX4 the same receipt; MLEX5 the date,
-- amount or receipt; MLEX6 the claim isn't waiting for that; MLEX7 one's own claim; MLEX8 a second
-- person is needed; MLEX9 a daily limit; MLEXA the tag; MLEXB its cost is on an invoice; MLEXC the
-- claim is in a pay run or paid; MLEXD a claim in a pay run is no longer approved; MLEXE the
-- approver hasn't confirmed it; MLEXF a claim's cost is changed from the claim.

set local lock_timeout = '5s';

create function private.expense_not_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Expense claims are sent and approved on screen, not through Lira.'
      using errcode = 'MLEX0';
  end if;
end;
$$;

revoke all on function private.expense_not_lira() from public, anon, authenticated, service_role;

create function private.expense_history()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'A claim is kept as written. Put a mistake right with a new one.'
    using errcode = 'MLEX1';
end;
$$;

revoke all on function private.expense_history() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

create table public.expense_settings (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  seq integer not null,
  enabled boolean not null,
  -- Claims above this need Finance as well. 0: every claim does.
  finance_limit_kobo bigint not null
    constraint expense_settings_limit_range check (finance_limit_kobo between 0 and 100000000000),
  currency text not null default 'NGN' constraint expense_settings_currency check (currency = 'NGN'),
  set_by uuid not null,
  created_at timestamptz not null default now(),
  constraint expense_settings_seq_key unique (organisation_id, seq)
);
comment on table public.expense_settings is
  'Slice 3.2: the expense claims switch and the second-approval limit, as insert-only versions; the latest wins. No row: off, with a limit of ₦50,000.';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'expense-receipts', 'expense-receipts', false, 2097152, array['image/jpeg', 'image/webp']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create table public.expense_receipts (
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  storage_path text not null constraint expense_receipts_storage_path_key unique,
  mime_type text not null
    constraint expense_receipts_mime_value check (mime_type in ('image/jpeg', 'image/webp')),
  size_bytes bigint not null
    constraint expense_receipts_size_range check (size_bytes between 1 and 2097152),
  sha256 text not null constraint expense_receipts_sha256_format check (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by uuid not null,
  created_at timestamptz not null default now(),
  constraint expense_receipts_organisation_id_id_key unique (organisation_id, id),
  constraint expense_receipts_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint expense_receipts_path_shape check (
    storage_path = organisation_id::text || '/' || id::text
      || case mime_type when 'image/jpeg' then '.jpg' else '.webp' end
  )
);
create index expense_receipts_sha_idx on public.expense_receipts (organisation_id, sha256);
create index expense_receipts_worker_idx on public.expense_receipts (organisation_id, worker_id);
comment on table public.expense_receipts is
  'Slice 3.2: receipt photos in the private expense-receipts bucket, checked by their bytes. Insert-only; opened by 60-second signed links.';

create table public.expense_claims (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  category text not null
    constraint expense_claims_category_value check (
      category in ('transport', 'meals', 'accommodation', 'phone_data', 'supplies', 'repairs', 'other')
    ),
  amount_kobo bigint not null
    constraint expense_claims_amount_range check (amount_kobo between 1 and 1000000000),
  currency text not null default 'NGN' constraint expense_claims_currency check (currency = 'NGN'),
  spent_on date not null,
  note text not null
    constraint expense_claims_note_text check (
      note = btrim(note) and char_length(note) between 3 and 200
      and note !~ '[\x01-\x1f\x7f-\x9f<>]' and note !~* '(://|www\.)'
    ),
  receipt_id uuid not null constraint expense_claims_receipt_key unique,
  -- Where the claimant says it was spent.
  site_id uuid,
  -- The claim this one puts right.
  replaces_id uuid,
  needs_finance boolean not null,
  submitted_by uuid not null,
  created_at timestamptz not null default now(),
  constraint expense_claims_organisation_id_id_key unique (organisation_id, id),
  constraint expense_claims_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint expense_claims_receipt_fkey foreign key (organisation_id, receipt_id)
    references public.expense_receipts (organisation_id, id),
  constraint expense_claims_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id),
  constraint expense_claims_replaces_fkey foreign key (organisation_id, replaces_id)
    references public.expense_claims (organisation_id, id)
);
create index expense_claims_org_idx on public.expense_claims (organisation_id, created_at desc, id);
create index expense_claims_worker_idx on public.expense_claims (organisation_id, worker_id, created_at desc);
comment on table public.expense_claims is
  'Slice 3.2: expense claims, each the claimant''s own. Insert-only: a claim never changes; its status is read from expense_claim_decisions.';

create table public.expense_claim_decisions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  claim_id uuid not null,
  worker_id uuid not null,
  seq integer not null,
  step text not null
    constraint expense_claim_decisions_step_value check (
      step in ('manager', 'finance', 'withdraw', 'cancel', 'costing', 'outside')
    ),
  decision text not null
    constraint expense_claim_decisions_value check (
      decision in ('approved', 'rejected', 'withdrawn', 'cancelled', 'recorded', 'paid_outside')
    ),
  reason text
    constraint expense_claim_decisions_reason_text check (
      reason is null or (
        reason = btrim(reason) and char_length(reason) between 3 and 300
        and reason !~ '[\x01-\x1f\x7f-\x9f<>]' and reason !~* '(://|www\.)'
      )
    ),
  cost_entry_id uuid,
  -- The approver's tick: a business expense, and not more than the receipt.
  business_confirmed boolean not null default false,
  decided_by uuid not null,
  created_at timestamptz not null default now(),
  constraint expense_claim_decisions_seq_key unique (claim_id, seq),
  constraint expense_claim_decisions_claim_fkey foreign key (organisation_id, claim_id)
    references public.expense_claims (organisation_id, id),
  constraint expense_claim_decisions_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint expense_claim_decisions_cost_fkey foreign key (organisation_id, cost_entry_id)
    references public.cost_entries (organisation_id, id),
  constraint expense_claim_decisions_shape check (
    case step
      when 'manager' then decision in ('approved', 'rejected')
      when 'finance' then decision in ('approved', 'rejected')
      when 'withdraw' then decision = 'withdrawn'
      when 'cancel' then decision = 'cancelled' and reason is not null
      when 'outside' then decision = 'paid_outside' and reason is not null
      else decision = 'recorded' and cost_entry_id is not null
    end
    and (decision <> 'rejected' or reason is not null)
    and business_confirmed = (decision = 'approved')
  )
);
-- One answer a step (where its cost sits may be recorded more than once).
create unique index expense_claim_decisions_step_key
  on public.expense_claim_decisions (claim_id, step) where step <> 'costing';
create index expense_claim_decisions_org_idx
  on public.expense_claim_decisions (organisation_id, claim_id, seq);
comment on table public.expense_claim_decisions is
  'Slice 3.2: what was done to a claim. Insert-only. cost_entry_id is the cost (7.1) the claim stands on from that line.';

-- ---------------------------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------------------------

create function private.expense_setting(p_organisation_id uuid)
returns table (enabled boolean, finance_limit_kobo bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(s.enabled, false), coalesce(s.finance_limit_kobo, 5000000)
  from (select 1) d
  left join lateral (
    select e.enabled, e.finance_limit_kobo from public.expense_settings e
    where e.organisation_id = p_organisation_id
    order by e.seq desc limit 1
  ) s on true
$$;

revoke all on function private.expense_setting(uuid) from public, anon, authenticated, service_role;

create function private.expense_status(p_claim public.expense_claims)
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
    when bool_or(d.step = 'outside') then 'paid_outside'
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

-- The same receipt is claimed once, whoever writes the row.
create function private.expense_claims_receipt_once()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sha text;
begin
  select r.sha256 into v_sha from public.expense_receipts r
  where r.organisation_id = new.organisation_id and r.id = new.receipt_id
    and r.worker_id = new.worker_id;
  if v_sha is null then
    raise exception 'Choose the receipt photo again.' using errcode = 'MLEX5';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('expense_receipt:' || new.organisation_id::text || ':' || v_sha, 0));
  if exists (
    select 1 from public.expense_receipts r
    join public.expense_claims c on c.organisation_id = r.organisation_id and c.receipt_id = r.id
    where r.organisation_id = new.organisation_id and r.sha256 = v_sha
      and private.expense_status(c) not in ('withdrawn', 'rejected', 'cancelled')
  ) then
    raise exception 'This receipt photo is already on a claim.' using errcode = 'MLEX4';
  end if;
  return new;
end;
$$;

revoke all on function private.expense_claims_receipt_once() from public, anon, authenticated, service_role;

create trigger expense_claims_receipt_once before insert on public.expense_claims
  for each row execute function private.expense_claims_receipt_once();
alter table public.expense_claims enable always trigger expense_claims_receipt_once;

-- Insert-only for every writer; only a company's deletion (9.2) removes rows.
do $guards$
declare
  t text;
begin
  foreach t in array array[
    'expense_settings', 'expense_receipts', 'expense_claims', 'expense_claim_decisions'
  ] loop
    execute format('create trigger %I before update on public.%I
      for each row execute function private.expense_history()', t || '_guard_upd', t);
    execute format('create trigger %I before delete on public.%I
      for each row when (not private.deleting_company_row(old.organisation_id))
      execute function private.expense_history()', t || '_guard_del', t);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
    execute format('create trigger %I after insert on public.%I
      for each row execute function private.cost_audit_insert()', t || '_audit', t);
    execute format('alter table public.%I enable always trigger %I', t, t || '_guard_upd');
    execute format('alter table public.%I enable always trigger %I', t, t || '_guard_del');
    execute format('alter table public.%I enable always trigger %I', t, t || '_no_truncate');
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to authenticated, service_role', t);
    -- A claimant and a line manager read through the functions below, never the table.
    execute format('create policy %I on public.%I for select to authenticated using (
      organisation_id in (select private.role_org_ids(array[''owner'', ''super_admin'', ''finance'', ''hr''])))',
      t || '_select', t);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_all_area_org_ids(array[''people''])))',
      t || '_area', t);
  end loop;
end;
$guards$;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('expense_settings', '{people}', null, null, false, null),
  ('expense_receipts', '{people}', null, null, false, null),
  ('expense_claims', '{people}', null, null, false, null),
  ('expense_claim_decisions', '{people}', null, null, false, null);

-- ---------------------------------------------------------------------------------------------
-- 3. Who may do what
-- ---------------------------------------------------------------------------------------------

-- The caller's own claim: their employee record, a login linked to it, or the record's email.
create function private.expense_is_own(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_worker_id in (select private.my_identity_worker_ids())
    or p_worker_id in (select private.my_self_worker_ids())
    or exists (
      select 1 from public.workers w
      join auth.users u on lower(u.email) = lower(btrim(w.email))
      where w.organisation_id = p_organisation_id and w.id = p_worker_id
        and u.id = private.session_uid()
    )
$$;

revoke all on function private.expense_is_own(uuid, uuid) from public, anon, authenticated, service_role;

-- Owner, super admin or a Finance access an owner has confirmed (rule 10), with People shown.
create function private.expense_is_finance(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = private.session_uid()
      and (
        m.packs && array['owner', 'super_admin']::public.membership_role[]
        or ('finance' = any (m.packs) and m.payroll_approver_confirmed_at is not null)
      )
  )
  and not private.member_area_hidden(p_organisation_id, private.session_uid(), 'people')
$$;

revoke all on function private.expense_is_finance(uuid) from public, anon, authenticated, service_role;

-- The claimant's line manager, or an owner or super admin standing in.
create function private.expense_is_manager(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
      private.has_role(p_organisation_id, array['owner', 'super_admin'])
      or exists (
        select 1 from public.workers w
        where w.organisation_id = p_organisation_id and w.id = p_worker_id
          and private.is_line_manager_for(
            p_organisation_id, w.line_manager_worker_id, w.line_manager_membership_id)
      )
    )
    and not private.member_area_hidden(p_organisation_id, private.session_uid(), 'people')
$$;

revoke all on function private.expense_is_manager(uuid, uuid) from public, anon, authenticated, service_role;

-- Who reads a claim beside its claimant: owner, super admin, Finance, HR, and the line manager.
create function private.expense_may_read(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
      private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance', 'hr'])
      or private.expense_is_manager(p_organisation_id, p_worker_id)
    )
    and not private.member_area_hidden(p_organisation_id, private.session_uid(), 'people')
$$;

revoke all on function private.expense_may_read(uuid, uuid) from public, anon, authenticated, service_role;

-- What the caller may do to a claim now.
create function private.expense_next_step(p_claim public.expense_claims, p_status text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when private.expense_is_own(p_claim.organisation_id, p_claim.worker_id) then null
    when p_status = 'waiting_manager'
      and private.expense_is_manager(p_claim.organisation_id, p_claim.worker_id) then 'manager'
    when p_status = 'waiting_finance' and private.expense_is_finance(p_claim.organisation_id)
      and not exists (
        select 1 from public.expense_claim_decisions d
        where d.claim_id = p_claim.id and d.step = 'manager'
          and d.decided_by = private.session_uid()
      ) then 'finance'
  end
$$;

revoke all on function private.expense_next_step(public.expense_claims, text) from public, anon, authenticated, service_role;

create function private.expense_is_cost_writer(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.has_role(p_organisation_id, private.cost_writer_packs())
    and not private.member_area_hidden(p_organisation_id, private.session_uid(), 'costs')
$$;

revoke all on function private.expense_is_cost_writer(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. The switch and the limit
-- ---------------------------------------------------------------------------------------------

create function private.set_expense_settings(
  p_organisation_id uuid,
  p_enabled boolean,
  p_finance_limit_kobo bigint
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_now record;
begin
  perform private.expense_not_lira();
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only an owner or super admin changes expense claims.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_enabled is null or p_finance_limit_kobo is null
    or p_finance_limit_kobo not between 0 and 100000000000 then
    raise exception 'Enter a limit from ₦0 to ₦1,000,000,000.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('expense_settings:' || p_organisation_id::text, 0));
  select s.* into v_now from private.expense_setting(p_organisation_id) s;
  if v_now.enabled = p_enabled and v_now.finance_limit_kobo = p_finance_limit_kobo then
    return jsonb_build_object('changed', false);
  end if;
  insert into public.expense_settings (organisation_id, seq, enabled, finance_limit_kobo, set_by)
  select p_organisation_id, coalesce(max(e.seq), 0) + 1, p_enabled, p_finance_limit_kobo, v_uid
  from public.expense_settings e where e.organisation_id = p_organisation_id;
  return jsonb_build_object('changed', true);
end;
$$;

-- What every screen needs to know: the switch, the limit, and whether the caller has a record to
-- claim for. Any member of the company.
create function private.expense_state(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_s record;
  v_worker uuid;
begin
  if p_organisation_id is null
    or p_organisation_id not in (select private.user_org_ids()) then
    raise exception 'Sign in to your company first.' using errcode = '42501';
  end if;
  select s.* into v_s from private.expense_setting(p_organisation_id) s;
  select w.id into v_worker from public.workers w
  where w.organisation_id = p_organisation_id and w.id in (select private.my_self_worker_ids())
    and w.status = 'active'
  limit 1;
  return jsonb_build_object(
    'enabled', v_s.enabled,
    'finance_limit_kobo', v_s.finance_limit_kobo,
    'worker_id', v_worker,
    'own_claims', exists (
      select 1 from public.expense_claims c
      where c.organisation_id = p_organisation_id and c.worker_id in (select private.my_self_worker_ids())
    ),
    'today', private.org_today(p_organisation_id)
  );
end;
$$;

-- The sites a person says an expense was for: the ones they are or were mapped to in the last year.
create function private.expense_sites_of(p_organisation_id uuid, p_worker_id uuid)
returns table (id uuid, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id, s.name
  from public.sites s
  where s.organisation_id = p_organisation_id
    and s.id in (
      select a.site_id from public.worker_assignments a
      where a.organisation_id = p_organisation_id and a.worker_id = p_worker_id
        and a.site_id is not null
        and (a.effective_to is null or a.effective_to >= private.org_today(p_organisation_id) - 366)
    )
  order by s.name, s.id
$$;

revoke all on function private.expense_sites_of(uuid, uuid) from public, anon, authenticated, service_role;

create function private.my_expense_sites(p_organisation_id uuid)
returns table (id uuid, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct s.id, s.name
  from public.workers w
  cross join lateral private.expense_sites_of(p_organisation_id, w.id) s
  where w.organisation_id = p_organisation_id and w.id in (select private.my_self_worker_ids())
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Sending a claim (the server, after checking the photo's bytes)
-- ---------------------------------------------------------------------------------------------

create function private.submit_expense_claim(
  p_actor uuid,
  p_organisation_id uuid,
  p_category text,
  p_amount_kobo text,
  p_spent_on date,
  p_note text,
  p_receipt_id uuid,
  p_mime_type text,
  p_size_bytes bigint,
  p_sha256 text,
  p_site_id uuid default null,
  p_replaces_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_setting record;
  v_amount bigint;
  v_note text;
  v_today date;
  v_path text;
  v_size bigint;
  v_type text;
  v_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server records an expense claim.' using errcode = '42501';
  end if;
  perform private.expense_not_lira();
  -- The person's own employee record, from their membership (a worker login, or a manager login
  -- linked to it), still employed.
  select w.id into v_worker
  from public.memberships m
  join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  where m.organisation_id = p_organisation_id and m.user_id = p_actor
    and private.membership_may_clock(m.id, m.role = 'worker')
    and w.status = 'active'
  limit 1;
  if v_worker is null then
    raise exception 'Your login has no employee record to claim for.' using errcode = 'MLEX3';
  end if;
  select s.* into v_setting from private.expense_setting(p_organisation_id) s;
  if not v_setting.enabled then
    raise exception 'Expense claims are not switched on for your company.' using errcode = 'MLEX2';
  end if;
  if p_category is null or p_category not in
    ('transport', 'meals', 'accommodation', 'phone_data', 'supplies', 'repairs', 'other') then
    raise exception 'Choose what it was for.' using errcode = '22023';
  end if;
  if p_amount_kobo is null or p_amount_kobo !~ '^[0-9]{1,10}$'
    or p_amount_kobo::bigint not between 1 and 1000000000 then
    raise exception 'Enter an amount above ₦0 and up to ₦10,000,000.' using errcode = 'MLEX5';
  end if;
  v_amount := p_amount_kobo::bigint;
  v_today := private.org_today(p_organisation_id);
  if p_spent_on is null or p_spent_on > v_today or p_spent_on < v_today - 366 then
    raise exception 'Use the date on the receipt: today or in the last 12 months.'
      using errcode = 'MLEX5';
  end if;
  v_note := private.cost_plain_text(p_note, 3, 200,
    'Say what it was for in 3 to 200 characters of plain text, without web addresses or personal numbers.');
  if p_site_id is not null and not exists (
    select 1 from private.expense_sites_of(p_organisation_id, v_worker) s where s.id = p_site_id
  ) then
    raise exception 'Choose one of your sites.' using errcode = 'MLEXA';
  end if;
  if p_replaces_id is not null and not exists (
    select 1 from public.expense_claims c
    where c.organisation_id = p_organisation_id and c.id = p_replaces_id and c.worker_id = v_worker
      and private.expense_status(c) in ('withdrawn', 'rejected', 'cancelled')
  ) then
    raise exception 'That claim can''t be replaced.' using errcode = 'MLEX6';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('expense_claims:' || v_worker::text, 0));
  if (
    select count(*) from public.expense_claims c
    where c.organisation_id = p_organisation_id and c.worker_id = v_worker
      and c.created_at > now() - interval '24 hours'
  ) >= 30 then
    raise exception 'That''s 30 claims today. Send the rest tomorrow.' using errcode = 'MLEX9';
  end if;

  if p_receipt_id is null or p_mime_type is null or p_mime_type not in ('image/jpeg', 'image/webp') then
    raise exception 'Add a photo of the receipt.' using errcode = 'MLEX5';
  end if;
  v_path := p_organisation_id::text || '/' || p_receipt_id::text
    || case p_mime_type when 'image/jpeg' then '.jpg' else '.webp' end;
  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype' into v_size, v_type
  from storage.objects o where o.bucket_id = 'expense-receipts' and o.name = v_path;
  if not found or v_size is distinct from p_size_bytes or v_type is distinct from p_mime_type then
    raise exception 'The photo didn''t arrive. Choose it again.' using errcode = 'MLEX5';
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.audit_actor', p_actor::text, true);
  insert into public.expense_receipts (
    id, organisation_id, worker_id, storage_path, mime_type, size_bytes, sha256, uploaded_by
  ) values (
    p_receipt_id, p_organisation_id, v_worker, v_path, p_mime_type, p_size_bytes, p_sha256, p_actor
  );
  insert into public.expense_claims (
    organisation_id, worker_id, category, amount_kobo, spent_on, note, receipt_id, site_id,
    replaces_id, needs_finance, submitted_by
  ) values (
    p_organisation_id, v_worker, p_category, v_amount, p_spent_on, v_note, p_receipt_id, p_site_id,
    p_replaces_id, v_amount > v_setting.finance_limit_kobo, p_actor
  )
  returning id into v_id;
  return jsonb_build_object('id', v_id);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Costs
-- ---------------------------------------------------------------------------------------------

-- The category claims go under: "Expense claims" (direct), or "Expense claims, overhead". Made
-- when first needed; a company may rename it afterwards (a new one is then made under this name).
create function private.expense_cost_category(p_organisation_id uuid, p_kind text, p_actor uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_base text := case p_kind when 'overhead' then 'Expense claims, overhead' else 'Expense claims' end;
  v_name text;
  v_id uuid;
  v_n integer := 1;
begin
  perform pg_advisory_xact_lock(hashtextextended('expense_category:' || p_organisation_id::text, 0));
  loop
    v_name := v_base || case when v_n = 1 then '' else ' ' || v_n end;
    select c.id into v_id from public.cost_categories c
    where c.organisation_id = p_organisation_id and lower(c.name) = lower(v_name)
      and c.kind = p_kind and c.status = 'active';
    if v_id is not null then
      return v_id;
    end if;
    if not exists (
      select 1 from public.cost_categories c
      where c.organisation_id = p_organisation_id and lower(c.name) = lower(v_name)
    ) then
      insert into public.cost_categories (organisation_id, name, kind, created_by)
      values (p_organisation_id, v_name, p_kind, p_actor)
      returning id into v_id;
      return v_id;
    end if;
    v_n := v_n + 1;
  end loop;
end;
$$;

revoke all on function private.expense_cost_category(uuid, text, uuid) from public, anon, authenticated, service_role;

-- The cost a claim stands on now: the one on its latest line that has one, unless reversed.
create function private.expense_standing_cost(p_claim_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select e.id
  from (
    select d.cost_entry_id from public.expense_claim_decisions d
    where d.claim_id = p_claim_id and d.cost_entry_id is not null
    order by d.seq desc limit 1
  ) l
  join public.cost_entries e on e.id = l.cost_entry_id
  where not exists (select 1 from public.cost_entries r where r.reverses_id = e.id)
$$;

revoke all on function private.expense_standing_cost(uuid) from public, anon, authenticated, service_role;

-- Writes the cost of an approved claim, tagged as the approver chose (7.1's rules).
create function private.expense_write_cost(
  p_claim public.expense_claims,
  p_actor uuid,
  p_tag_kind text,
  p_tag_id uuid,
  p_project_id uuid,
  p_rebillable boolean
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_org uuid := p_claim.organisation_id;
  v_writer boolean := private.expense_is_cost_writer(p_claim.organisation_id);
  v_tag text := coalesce(p_tag_kind, case when p_claim.site_id is null then 'overhead' else 'site' end);
  v_tag_id uuid := coalesce(p_tag_id, case when p_tag_kind is null then p_claim.site_id end);
  v_id uuid;
begin
  if v_tag not in ('site', 'client', 'overhead') or (v_tag = 'overhead') <> (v_tag_id is null) then
    raise exception 'Choose a site, a client or no site.' using errcode = 'MLEXA';
  end if;
  if not v_writer and (
    v_tag = 'client' or p_project_id is not null or coalesce(p_rebillable, false)
    or (v_tag = 'site' and v_tag_id is distinct from p_claim.site_id and not exists (
      select 1 from private.expense_sites_of(v_org, p_claim.worker_id) s where s.id = v_tag_id))
  ) then
    raise exception 'Only someone who logs costs chooses that.' using errcode = 'MLEXA';
  end if;
  if (v_tag = 'site' and not exists (
        select 1 from public.sites s where s.organisation_id = v_org and s.id = v_tag_id))
    or (v_tag = 'client' and not exists (
        select 1 from public.clients c where c.organisation_id = v_org and c.id = v_tag_id)) then
    raise exception 'That site or client wasn''t found.' using errcode = 'MLEXA';
  end if;
  if v_tag = 'client' then
    perform private.assert_section_on(v_org, 'billing');
  end if;
  if p_project_id is not null then
    perform private.assert_section_on(v_org, 'projects');
    perform private.assert_project_tag(v_org, p_project_id, p_actor);
  end if;
  if coalesce(p_rebillable, false) and v_tag = 'overhead' then
    raise exception 'Choose the site or client to bill.' using errcode = 'MLEXA';
  end if;

  insert into public.cost_entries (
    organisation_id, category_id, amount_kobo, entry_date, schedule, start_month, tag_kind,
    site_id, client_id, project_id, rebillable, description, created_by
  ) values (
    v_org,
    private.expense_cost_category(v_org, case v_tag when 'overhead' then 'overhead' else 'direct' end, p_actor),
    p_claim.amount_kobo, p_claim.spent_on, 'one_off',
    p_claim.spent_on - (extract(day from p_claim.spent_on)::integer - 1),
    v_tag,
    case when v_tag = 'site' then v_tag_id end,
    case when v_tag = 'client' then v_tag_id end,
    p_project_id,
    coalesce(p_rebillable, false),
    -- Never the person or their words: a rebilled cost's description prints on the client's invoice.
    'Expense claim, ' || replace(p_claim.category, 'phone_data', 'phone and data'),
    p_actor
  )
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.expense_write_cost(public.expense_claims, uuid, text, uuid, uuid, boolean) from public, anon, authenticated, service_role;

-- Reverses a claim's cost, if one stands; never one already on an invoice.
create function private.expense_reverse_cost(p_claim public.expense_claims, p_actor uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_entry public.cost_entries%rowtype;
begin
  v_id := private.expense_standing_cost(p_claim.id);
  if v_id is null then
    return;
  end if;
  select e.* into v_entry from public.cost_entries e where e.id = v_id for update;
  if exists (
    select 1 from public.invoice_line_sources s
    where s.organisation_id = p_claim.organisation_id and s.cost_entry_id = v_id and s.stands
  ) then
    raise exception 'This claim''s cost is on an invoice. Credit that line first.'
      using errcode = 'MLEXB';
  end if;
  insert into public.cost_entries (
    organisation_id, category_id, amount_kobo, currency, entry_date, schedule, start_month,
    end_month, spread_months, tag_kind, site_id, contract_id, client_id, worker_id, rebillable,
    description, reverses_id, reason, created_by
  ) values (
    v_entry.organisation_id, v_entry.category_id, -v_entry.amount_kobo, v_entry.currency,
    v_entry.entry_date, v_entry.schedule, v_entry.start_month, v_entry.end_month,
    v_entry.spread_months, v_entry.tag_kind, v_entry.site_id, v_entry.contract_id,
    v_entry.client_id, v_entry.worker_id, v_entry.rebillable, v_entry.description, v_entry.id,
    p_reason, p_actor
  );
end;
$$;

revoke all on function private.expense_reverse_cost(public.expense_claims, uuid, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 7. Deciding
-- ---------------------------------------------------------------------------------------------

-- The claim, locked, so two answers never pass each other.
create function private.expense_locked(p_organisation_id uuid, p_claim_id uuid)
returns public.expense_claims
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_claim public.expense_claims;
begin
  perform pg_advisory_xact_lock(hashtextextended('expense_claim:' || coalesce(p_claim_id::text, ''), 0));
  select c.* into v_claim from public.expense_claims c
  where c.organisation_id = p_organisation_id and c.id = p_claim_id;
  if v_claim.id is null then
    raise exception 'That claim wasn''t found.' using errcode = 'P0002';
  end if;
  return v_claim;
end;
$$;

revoke all on function private.expense_locked(uuid, uuid) from public, anon, authenticated, service_role;

create function private.expense_line(
  p_claim public.expense_claims,
  p_step text,
  p_decision text,
  p_actor uuid,
  p_reason text,
  p_cost_entry_id uuid
)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.expense_claim_decisions (
    organisation_id, claim_id, worker_id, seq, step, decision, reason, cost_entry_id,
    business_confirmed, decided_by
  )
  select p_claim.organisation_id, p_claim.id, p_claim.worker_id, coalesce(max(d.seq), 0) + 1,
    p_step, p_decision, p_reason, p_cost_entry_id, p_decision = 'approved', p_actor
  from public.expense_claim_decisions d where d.claim_id = p_claim.id
$$;

revoke all on function private.expense_line(public.expense_claims, text, text, uuid, text, uuid) from public, anon, authenticated, service_role;

-- A word to the claimant's worker app. No amount and no detail: an admin can read inboxes.
create function private.expense_notice(p_claim public.expense_claims, p_title text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.inbox_items (organisation_id, worker_id, kind, title, body, link_path)
  select p_claim.organisation_id, p_claim.worker_id, 'expense_claim', p_title,
    'Open Expenses to see it.', '/m/expenses'
  where exists (
    select 1 from public.memberships m
    where m.organisation_id = p_claim.organisation_id and m.worker_id = p_claim.worker_id
      and m.role = 'worker'
  )
$$;

revoke all on function private.expense_notice(public.expense_claims, text) from public, anon, authenticated, service_role;

create function private.decide_expense_claim(
  p_organisation_id uuid,
  p_claim_id uuid,
  p_step text,
  p_approve boolean,
  p_reason text default null,
  p_tag_kind text default null,
  p_tag_id uuid default null,
  p_project_id uuid default null,
  p_rebillable boolean default false,
  p_business boolean default false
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
  v_status text;
  v_next text;
  v_reason text;
  v_final boolean;
  v_cost uuid;
begin
  perform private.expense_not_lira();
  if v_uid is null or p_organisation_id is null or p_approve is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  v_claim := private.expense_locked(p_organisation_id, p_claim_id);
  if not private.expense_may_read(p_organisation_id, v_claim.worker_id) then
    raise exception 'Your role can''t decide this claim.' using errcode = '42501';
  end if;
  if private.expense_is_own(p_organisation_id, v_claim.worker_id) then
    raise exception 'This is your own claim. Someone else decides it.' using errcode = 'MLEX7';
  end if;
  v_status := private.expense_status(v_claim);
  if (p_step = 'manager' and v_status <> 'waiting_manager')
    or (p_step = 'finance' and v_status <> 'waiting_finance')
    or p_step is null or p_step not in ('manager', 'finance') then
    raise exception 'This claim has moved on. Refresh the page.' using errcode = 'MLEX6';
  end if;
  v_next := private.expense_next_step(v_claim, v_status);
  if v_next is distinct from p_step then
    if p_step = 'finance' and private.expense_is_finance(p_organisation_id) then
      raise exception 'You approved this claim already. A second person finishes it.'
        using errcode = 'MLEX8';
    end if;
    raise exception 'Your role can''t decide this claim.' using errcode = '42501';
  end if;
  if not p_approve then
    v_reason := private.cost_plain_text(p_reason, 3, 300,
      'Say why in 3 to 300 characters of plain text, without web addresses or personal numbers.');
    perform private.expense_line(v_claim, p_step, 'rejected', v_uid, v_reason, null);
    perform private.expense_notice(v_claim, 'Your expense claim was not approved');
    return jsonb_build_object('status', 'rejected');
  end if;
  if p_business is not true then
    raise exception 'Tick to confirm it was a business expense and not more than the receipt.'
      using errcode = 'MLEXE';
  end if;
  v_final := p_step = 'finance' or not v_claim.needs_finance;
  if not v_final and (p_tag_kind is not null or p_project_id is not null or p_rebillable) then
    raise exception 'Finance chooses where the cost goes.' using errcode = 'MLEXA';
  end if;
  if v_final then
    v_cost := private.expense_write_cost(v_claim, v_uid, p_tag_kind, p_tag_id, p_project_id, p_rebillable);
  end if;
  perform private.expense_line(v_claim, p_step, 'approved', v_uid, null, v_cost);
  if v_final then
    perform private.expense_notice(v_claim, 'Your expense claim was approved');
  end if;
  return jsonb_build_object('status', case when v_final then 'approved' else 'waiting_finance' end);
end;
$$;

create function private.withdraw_expense_claim(p_organisation_id uuid, p_claim_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_claim public.expense_claims;
begin
  perform private.expense_not_lira();
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  v_claim := private.expense_locked(p_organisation_id, p_claim_id);
  if v_claim.worker_id not in (select private.my_self_worker_ids()) then
    raise exception 'That claim wasn''t found.' using errcode = 'P0002';
  end if;
  if private.expense_status(v_claim) not in ('waiting_manager', 'waiting_finance') then
    raise exception 'This claim has been decided, so it can''t be taken back.' using errcode = 'MLEX6';
  end if;
  perform private.expense_line(v_claim, 'withdraw', 'withdrawn', v_uid, null, null);
  return jsonb_build_object('status', 'withdrawn');
end;
$$;

-- An approved claim found wrong, before it is paid: a new line, and its cost reversed.
create function private.cancel_expense_claim(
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
    raise exception 'Only an owner or Finance cancels an approved claim.' using errcode = '42501';
  end if;
  v_claim := private.expense_locked(p_organisation_id, p_claim_id);
  if private.expense_is_own(p_organisation_id, v_claim.worker_id) then
    raise exception 'This is your own claim. Someone else decides it.' using errcode = 'MLEX7';
  end if;
  if private.expense_status(v_claim) <> 'approved' then
    raise exception 'Only an approved claim is cancelled.' using errcode = 'MLEX6';
  end if;
  if private.expense_pay(v_claim.id) is not null then
    raise exception 'This claim is in a pay run or already paid, so it can''t be cancelled.'
      using errcode = 'MLEXC';
  end if;
  v_reason := private.cost_plain_text(p_reason, 3, 300,
    'Say why in 3 to 300 characters of plain text, without web addresses or personal numbers.');
  perform private.expense_reverse_cost(v_claim, v_uid, v_reason);
  perform private.expense_line(v_claim, 'cancel', 'cancelled', v_uid, v_reason, null);
  perform private.expense_notice(v_claim, 'Your approved expense claim was cancelled');
  return jsonb_build_object('status', 'cancelled');
end;
$$;

-- Moving an approved claim's cost, so it can be billed on under the 7.4 rules: the old cost is
-- reversed and a new one written.
create function private.set_expense_claim_costing(
  p_organisation_id uuid,
  p_claim_id uuid,
  p_tag_kind text,
  p_tag_id uuid default null,
  p_project_id uuid default null,
  p_rebillable boolean default false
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
  v_cost uuid;
begin
  perform private.expense_not_lira();
  if v_uid is null or p_organisation_id is null
    or not private.expense_is_cost_writer(p_organisation_id)
    or private.member_area_hidden(p_organisation_id, v_uid, 'people') then
    raise exception 'Your role can''t change where a cost goes.' using errcode = '42501';
  end if;
  v_claim := private.expense_locked(p_organisation_id, p_claim_id);
  if not private.expense_may_read(p_organisation_id, v_claim.worker_id) then
    raise exception 'That claim wasn''t found.' using errcode = 'P0002';
  end if;
  if private.expense_is_own(p_organisation_id, v_claim.worker_id) then
    raise exception 'This is your own claim. Someone else decides it.' using errcode = 'MLEX7';
  end if;
  if private.expense_status(v_claim) not in ('approved', 'paid_outside') or p_tag_kind is null
    or private.expense_standing_cost(v_claim.id) is null then
    raise exception 'This claim has no cost to move. Change it on the Costs page.' using errcode = 'MLEX6';
  end if;
  perform private.expense_reverse_cost(v_claim, v_uid, 'Moved from the expense claim');
  v_cost := private.expense_write_cost(v_claim, v_uid, p_tag_kind, p_tag_id, p_project_id, p_rebillable);
  perform private.expense_line(v_claim, 'costing', 'recorded', v_uid, null, v_cost);
  return jsonb_build_object('cost_entry_id', v_cost);
end;
$$;

-- An approved claim the company paid another way (the person left, isn't paid through payroll):
-- no run takes it, and its cost stays.
create function private.mark_expense_paid_outside(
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
    raise exception 'Only an owner or Finance records a claim as paid outside payroll.'
      using errcode = '42501';
  end if;
  v_claim := private.expense_locked(p_organisation_id, p_claim_id);
  if private.expense_is_own(p_organisation_id, v_claim.worker_id) then
    raise exception 'This is your own claim. Someone else decides it.' using errcode = 'MLEX7';
  end if;
  if private.expense_status(v_claim) <> 'approved' then
    raise exception 'Only an approved claim is recorded as paid.' using errcode = 'MLEX6';
  end if;
  if private.expense_pay(v_claim.id) is not null then
    raise exception 'This claim is in a pay run or already paid.' using errcode = 'MLEXC';
  end if;
  v_reason := private.cost_plain_text(p_reason, 3, 300,
    'Say how it was paid in 3 to 300 characters of plain text, without web addresses or personal numbers.');
  perform private.expense_line(v_claim, 'outside', 'paid_outside', v_uid, v_reason, null);
  perform private.expense_notice(v_claim, 'Your expense claim was paid outside payroll');
  return jsonb_build_object('status', 'paid_outside');
end;
$$;

create function public.mark_expense_paid_outside(p_organisation_id uuid, p_claim_id uuid, p_reason text)
returns jsonb language sql volatile set search_path = ''
as $$ select private.mark_expense_paid_outside(p_organisation_id, p_claim_id, p_reason) $$;

-- Receipt photos that never got a claim (a lost connection, a refusal that couldn't be answered),
-- at least a day old, for the daily sweep. The secret key only.
create function private.orphan_expense_receipt_objects(
  p_older_than_minutes integer default 1440,
  p_limit integer default 500
)
returns setof text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server sweeps receipt uploads.' using errcode = '42501';
  end if;
  if p_older_than_minutes is null or p_older_than_minutes < 120
    or p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'Sweep uploads at least 2 hours old, up to 1000 at a time.' using errcode = '22023';
  end if;
  return query
    select o.name from storage.objects o
    where o.bucket_id = 'expense-receipts'
      and o.created_at < now() - make_interval(mins => p_older_than_minutes)
      and not exists (select 1 from public.expense_receipts r where r.storage_path = o.name)
    order by o.created_at
    limit p_limit;
end;
$$;

create function public.orphan_expense_receipt_objects(
  p_older_than_minutes integer default 1440,
  p_limit integer default 500
)
returns setof text language sql stable set search_path = ''
as $$ select private.orphan_expense_receipt_objects(p_older_than_minutes, p_limit) $$;

revoke all on function private.orphan_expense_receipt_objects(integer, integer) from public, anon, authenticated;
revoke all on function public.orphan_expense_receipt_objects(integer, integer) from public, anon, authenticated;
grant execute on function private.orphan_expense_receipt_objects(integer, integer) to service_role;
grant execute on function public.orphan_expense_receipt_objects(integer, integer) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 8. Reading
-- ---------------------------------------------------------------------------------------------

-- Where a claim is in payroll: in a submitted or approved run, or paid (the run is released). Null
-- while it waits, also while only a draft holds it.
create function private.expense_pay(p_claim_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'state', case when r.status = 'released' then 'paid' else 'in_run' end,
    'pay_date', r.pay_date
  )
  from public.payslip_sources s
  join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
  where s.source_kind = 'expense_claim' and s.source_id = p_claim_id and s.stands
    and r.status in ('review', 'approved', 'released')
  limit 1
$$;

revoke all on function private.expense_pay(uuid) from public, anon, authenticated, service_role;

create function private.expense_row(p_claim public.expense_claims, p_status text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_claim.id,
    'worker_id', p_claim.worker_id,
    'category', p_claim.category,
    'amount_kobo', p_claim.amount_kobo::text,
    'spent_on', p_claim.spent_on,
    'note', p_claim.note,
    'site_id', p_claim.site_id,
    'site_name', (select s.name from public.sites s where s.id = p_claim.site_id),
    'replaces_id', p_claim.replaces_id,
    'needs_finance', p_claim.needs_finance,
    'sent_at', p_claim.created_at,
    'status', p_status,
    'pay', private.expense_pay(p_claim.id),
    'reason', (
      select d.reason from public.expense_claim_decisions d
      where d.claim_id = p_claim.id and d.decision in ('rejected', 'cancelled')
      order by d.seq desc limit 1
    )
  )
$$;

revoke all on function private.expense_row(public.expense_claims, text) from public, anon, authenticated, service_role;

create function private.my_expense_claims(
  p_organisation_id uuid,
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'total', (select count(*) from public.expense_claims c
      where c.organisation_id = p_organisation_id and c.worker_id in (select private.my_self_worker_ids())),
    'rows', coalesce((
      select jsonb_agg(private.expense_row(c, private.expense_status(c)) order by c.created_at desc, c.id)
      from (
        select c2.* from public.expense_claims c2
        where c2.organisation_id = p_organisation_id and c2.worker_id in (select private.my_self_worker_ids())
        order by c2.created_at desc, c2.id
        limit least(greatest(coalesce(p_limit, 20), 1), 100) offset greatest(coalesce(p_offset, 0), 0)
      ) c
    ), '[]'::jsonb)
  )
$$;

-- The claims a manager may see, by group: waiting, approved, closed; or one claim.
create function private.expense_claims_list(
  p_organisation_id uuid,
  p_group text default 'waiting',
  p_claim_id uuid default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_wide boolean;
  v_total bigint;
  v_rows jsonb;
begin
  if v_uid is null or p_organisation_id is null
    or p_organisation_id not in (select private.user_org_ids())
    or private.member_area_hidden(p_organisation_id, v_uid, 'people') then
    raise exception 'Your role can''t see expense claims.' using errcode = '42501';
  end if;
  v_wide := private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance', 'hr']);
  if not v_wide and not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.packs && private.manager_packs()
  ) then
    raise exception 'Your role can''t see expense claims.' using errcode = '42501';
  end if;

  with seen as (
    select c as claim, c.id, c.created_at, private.expense_status(c) as status
    from public.expense_claims c
    where c.organisation_id = p_organisation_id
      and (p_claim_id is null or c.id = p_claim_id)
      and (v_wide or c.worker_id in (
        select w.id from public.workers w
        join private.my_line_manager_keys() k
          on k.organisation_id = w.organisation_id
          and (w.line_manager_membership_id = k.membership_id or w.line_manager_worker_id = k.worker_id)
        where w.organisation_id = p_organisation_id
      ))
  ),
  picked as (
    select * from seen s
    where p_claim_id is not null
      or case coalesce(p_group, 'waiting')
        when 'waiting' then s.status in ('waiting_manager', 'waiting_finance')
        when 'approved' then s.status = 'approved'
        else s.status in ('rejected', 'withdrawn', 'cancelled', 'paid_outside')
      end
  )
  select
    (select count(*) from picked),
    coalesce((
      select jsonb_agg(
        private.expense_row(p.claim, p.status) || jsonb_build_object(
          'worker_name', w.first_name || ' ' || w.last_name,
          'staff_id', w.staff_id,
          'own', private.expense_is_own(p_organisation_id, w.id),
          -- Why salary may never pay it, told only to those who read every claim.
          'payroll_warning', case
            when not v_wide or p.status not in ('waiting_manager', 'waiting_finance', 'approved')
              then null
            when w.status <> 'active' or w.end_date < private.org_today(p_organisation_id)
              then 'ended'
            when (
              select e.excluded from public.worker_pay_exclusions e
              where e.organisation_id = p_organisation_id and e.worker_id = w.id
              order by e.version desc limit 1
            ) then 'left_off'
          end,
          'can', private.expense_next_step(p.claim, p.status),
          -- Another live claim of the same amount on the same day, by anyone.
          'look_alikes', (
            select count(*) from public.expense_claims o
            where o.organisation_id = p_organisation_id and o.id <> p.id
              and o.amount_kobo = (p.claim).amount_kobo and o.spent_on = (p.claim).spent_on
              and private.expense_status(o) not in ('rejected', 'withdrawn', 'cancelled')
          ),
          'cost', (
            select jsonb_build_object(
              'tag_kind', e.tag_kind, 'site_id', e.site_id, 'client_id', e.client_id,
              'project_id', e.project_id, 'rebillable', e.rebillable,
              'billed', exists (
                select 1 from public.invoice_line_sources ls
                where ls.organisation_id = p_organisation_id and ls.cost_entry_id = e.id and ls.stands)
            )
            from public.cost_entries e where e.id = private.expense_standing_cost(p.id)
          )
        )
        order by p.created_at desc, p.id
      )
      from (
        select * from picked order by created_at desc, id
        limit least(greatest(coalesce(p_limit, 20), 1), 100) offset greatest(coalesce(p_offset, 0), 0)
      ) p
      join public.workers w on w.organisation_id = p_organisation_id and w.id = (p.claim).worker_id
    ), '[]'::jsonb)
  into v_total, v_rows;

  return jsonb_build_object(
    'total', v_total,
    'rows', v_rows,
    'cost_writer', private.expense_is_cost_writer(p_organisation_id),
    'finance', private.expense_is_finance(p_organisation_id)
  );
end;
$$;

-- How many claims wait for the caller, for Home.
create function private.expense_claims_to_decide(p_organisation_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from public.expense_claims c
  where c.organisation_id = p_organisation_id
    and private.expense_may_read(p_organisation_id, c.worker_id)
    -- Only claims still open are looked at closely: a decided one has a closing line.
    and not exists (
      select 1 from public.expense_claim_decisions d
      where d.claim_id = c.id
        and (d.step in ('withdraw', 'cancel', 'finance') or d.decision = 'rejected'
          or (d.step = 'manager' and not c.needs_finance))
    )
    and private.expense_next_step(c, private.expense_status(c)) is not null
$$;

-- What an approver may tag a claim's cost to.
create function private.expense_tag_options(p_organisation_id uuid, p_claim_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_claim public.expense_claims;
  v_writer boolean;
begin
  select c.* into v_claim from public.expense_claims c
  where c.organisation_id = p_organisation_id and c.id = p_claim_id;
  if v_claim.id is null or not private.expense_may_read(p_organisation_id, v_claim.worker_id) then
    raise exception 'That claim wasn''t found.' using errcode = 'P0002';
  end if;
  v_writer := private.expense_is_cost_writer(p_organisation_id);
  return jsonb_build_object(
    'sites', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name, s.id)
      from public.sites s
      where s.organisation_id = p_organisation_id
        and (v_writer or s.id = v_claim.site_id or s.id in (
          select m.id from private.expense_sites_of(p_organisation_id, v_claim.worker_id) m))
    ), '[]'::jsonb),
    'clients', case when v_writer and not private.section_off(p_organisation_id, 'billing') then coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by c.name, c.id)
      from public.clients c where c.organisation_id = p_organisation_id
    ), '[]'::jsonb) else '[]'::jsonb end,
    'projects', case when v_writer and not private.section_off(p_organisation_id, 'projects')
      and not private.member_area_hidden(p_organisation_id, private.session_uid(), 'projects') then coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.name, p.id)
      from public.projects p
      where p.organisation_id = p_organisation_id and p.status <> 'cancelled'
    ), '[]'::jsonb) else '[]'::jsonb end
  );
end;
$$;

-- The receipt's path, for its claimant and for those who read the claim.
create function private.expense_receipt_path(p_organisation_id uuid, p_claim_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_claim public.expense_claims;
  v_path text;
begin
  select c.* into v_claim from public.expense_claims c
  where c.organisation_id = p_organisation_id and c.id = p_claim_id;
  if v_claim.id is null or not (
    v_claim.worker_id in (select private.my_self_worker_ids())
    or private.expense_may_read(p_organisation_id, v_claim.worker_id)
  ) then
    raise exception 'That claim wasn''t found.' using errcode = 'P0002';
  end if;
  select r.storage_path into v_path from public.expense_receipts r where r.id = v_claim.receipt_id;
  return v_path;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 9. Wrappers and grants
-- ---------------------------------------------------------------------------------------------

create function public.set_expense_settings(p_organisation_id uuid, p_enabled boolean, p_finance_limit_kobo bigint)
returns jsonb language sql volatile set search_path = ''
as $$ select private.set_expense_settings(p_organisation_id, p_enabled, p_finance_limit_kobo) $$;

create function public.expense_state(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.expense_state(p_organisation_id) $$;

create function public.my_expense_sites(p_organisation_id uuid)
returns table (id uuid, name text) language sql stable set search_path = ''
as $$ select * from private.my_expense_sites(p_organisation_id) $$;

create function public.submit_expense_claim(
  p_actor uuid, p_organisation_id uuid, p_category text, p_amount_kobo text, p_spent_on date,
  p_note text, p_receipt_id uuid, p_mime_type text, p_size_bytes bigint, p_sha256 text,
  p_site_id uuid default null, p_replaces_id uuid default null
)
returns jsonb language sql volatile set search_path = ''
as $$ select private.submit_expense_claim(p_actor, p_organisation_id, p_category, p_amount_kobo,
  p_spent_on, p_note, p_receipt_id, p_mime_type, p_size_bytes, p_sha256, p_site_id, p_replaces_id) $$;

create function public.decide_expense_claim(
  p_organisation_id uuid, p_claim_id uuid, p_step text, p_approve boolean, p_reason text default null,
  p_tag_kind text default null, p_tag_id uuid default null, p_project_id uuid default null,
  p_rebillable boolean default false, p_business boolean default false
)
returns jsonb language sql volatile set search_path = ''
as $$ select private.decide_expense_claim(p_organisation_id, p_claim_id, p_step, p_approve, p_reason,
  p_tag_kind, p_tag_id, p_project_id, p_rebillable, p_business) $$;

create function public.withdraw_expense_claim(p_organisation_id uuid, p_claim_id uuid)
returns jsonb language sql volatile set search_path = ''
as $$ select private.withdraw_expense_claim(p_organisation_id, p_claim_id) $$;

create function public.cancel_expense_claim(p_organisation_id uuid, p_claim_id uuid, p_reason text)
returns jsonb language sql volatile set search_path = ''
as $$ select private.cancel_expense_claim(p_organisation_id, p_claim_id, p_reason) $$;

create function public.set_expense_claim_costing(
  p_organisation_id uuid, p_claim_id uuid, p_tag_kind text, p_tag_id uuid default null,
  p_project_id uuid default null, p_rebillable boolean default false
)
returns jsonb language sql volatile set search_path = ''
as $$ select private.set_expense_claim_costing(p_organisation_id, p_claim_id, p_tag_kind, p_tag_id,
  p_project_id, p_rebillable) $$;

create function public.my_expense_claims(p_organisation_id uuid, p_limit integer default 20, p_offset integer default 0)
returns jsonb language sql stable set search_path = ''
as $$ select private.my_expense_claims(p_organisation_id, p_limit, p_offset) $$;

create function public.expense_claims_list(
  p_organisation_id uuid, p_group text default 'waiting', p_claim_id uuid default null,
  p_limit integer default 20, p_offset integer default 0
)
returns jsonb language sql stable set search_path = ''
as $$ select private.expense_claims_list(p_organisation_id, p_group, p_claim_id, p_limit, p_offset) $$;

create function public.expense_claims_to_decide(p_organisation_id uuid)
returns integer language sql stable set search_path = ''
as $$ select private.expense_claims_to_decide(p_organisation_id) $$;

create function public.expense_tag_options(p_organisation_id uuid, p_claim_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.expense_tag_options(p_organisation_id, p_claim_id) $$;

create function public.expense_receipt_path(p_organisation_id uuid, p_claim_id uuid)
returns text language sql stable set search_path = ''
as $$ select private.expense_receipt_path(p_organisation_id, p_claim_id) $$;

do $grants$
declare
  v_fn regprocedure;
  v_open constant text[] := array[
    'set_expense_settings', 'expense_state', 'my_expense_sites', 'decide_expense_claim',
    'withdraw_expense_claim', 'cancel_expense_claim', 'set_expense_claim_costing',
    'my_expense_claims', 'expense_claims_list', 'expense_claims_to_decide', 'expense_tag_options',
    'expense_receipt_path', 'mark_expense_paid_outside'
  ];
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = any (v_open || array['submit_expense_claim'])
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_open)
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
end;
$grants$;

revoke all on function private.submit_expense_claim(uuid, uuid, text, text, date, text, uuid, text, bigint, text, uuid, uuid)
  from public, anon, authenticated;
grant execute on function private.submit_expense_claim(uuid, uuid, text, text, date, text, uuid, text, bigint, text, uuid, uuid)
  to service_role;
grant execute on function public.submit_expense_claim(uuid, uuid, text, text, date, text, uuid, text, bigint, text, uuid, uuid)
  to service_role;

-- ---------------------------------------------------------------------------------------------
-- 10. Data copies and the change history
-- ---------------------------------------------------------------------------------------------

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

do $patch$
begin
  perform private.patch_once('private.data_export_buckets()'::regprocedure,
    $l$    'payroll-relief-proofs'$l$, $l$    'payroll-relief-proofs', 'expense-receipts'$l$);
  perform private.patch_once('private.data_export_bucket_area(text)'::regprocedure,
    $l$    when 'certificates' then 'people'$l$,
    $l$    when 'certificates' then 'people'
    when 'expense-receipts' then 'people'$l$);
  -- One person's copy carries their receipts.
  perform private.patch_once('private.data_export_worker_files(uuid)'::regprocedure,
    $l$    union all
    select 'set-off-agreements',$l$,
    $l$    union all
    select 'expense-receipts', r.storage_path, r.size_bytes, 'expense_receipt', null -- 3.2
    from public.expense_receipts r
    where r.organisation_id = v_org and r.worker_id = v_worker
    union all
    select 'set-off-agreements',$l$);
end;
$patch$;

-- ---------------------------------------------------------------------------------------------
-- 11. Paying a claim with salary
-- ---------------------------------------------------------------------------------------------

alter table public.payslips
  add column expenses_kobo bigint not null default 0
    constraint payslips_expenses_nonneg check (expenses_kobo >= 0);
comment on column public.payslips.expenses_kobo is
  'Slice 3.2: expenses repaid on this payslip, in net pay and outside gross.';
alter table public.payslips drop constraint payslips_net;
alter table public.payslips add constraint payslips_net check (
  net_kobo = gross_kobo - paye_kobo - pension_employee_kobo - nhf_kobo - other_deductions_kobo
    + expenses_kobo
);

-- The run keeps its own total, so its net is held as strictly as a payslip's.
alter table public.payroll_runs
  add column expenses_kobo bigint not null default 0
    constraint payroll_runs_expenses_nonneg check (expenses_kobo >= 0);
comment on column public.payroll_runs.expenses_kobo is
  'Slice 3.2: the payslips'' expenses repaid, in net_kobo and outside gross_kobo.';
alter table public.payroll_runs drop constraint payroll_runs_net;
alter table public.payroll_runs add constraint payroll_runs_net check (
  net_kobo = gross_kobo - paye_kobo - pension_employee_kobo - nhf_kobo - other_deductions_kobo
    + expenses_kobo
);

alter table public.payslip_lines drop constraint payslip_lines_code_value;
alter table public.payslip_lines add constraint payslip_lines_code_value check (code in (
  'basic', 'housing', 'transport', 'other_allowances', 'daily_pay', 'hourly_pay', 'overtime',
  'off_day', 'public_holiday', 'leave_deduction', 'adjustment_earning', 'arrears', 'paye',
  'pension_employee', 'nhf', 'deduction', 'carried_deduction', 'pension_employer', 'nsitf', 'itf',
  'leave_refund', 'leave_arrears', 'clawback', 'expense_repaid'
));
alter table public.payslip_lines drop constraint payslip_lines_kind_value;
alter table public.payslip_lines add constraint payslip_lines_kind_value check (
  kind in ('earning', 'deduction', 'statutory', 'employer', 'reimbursement')
);
alter table public.payslip_lines drop constraint payslip_lines_kind_matches;
alter table public.payslip_lines add constraint payslip_lines_kind_matches check (
  case
    when code in ('paye', 'pension_employee', 'nhf') then kind = 'statutory'
    when code in ('deduction', 'carried_deduction', 'leave_arrears') then kind = 'deduction'
    when code in ('pension_employer', 'nsitf', 'itf') then kind = 'employer'
    when code = 'expense_repaid' then
      kind = 'reimbursement' and not taxable and not pensionable and amount_kobo > 0
    else kind = 'earning'
  end
);

alter table public.payslip_sources drop constraint payslip_sources_kind_value;
alter table public.payslip_sources add constraint payslip_sources_kind_value check (
  source_kind in (
    'timesheet_line', 'leave_request', 'pay_rate', 'adjustment', 'leave_refund', 'rotation_day',
    'expense_claim'
  )
);
-- A claim is on one standing payslip at most, whatever the dates say.
create unique index payslip_sources_expense_claim_once
  on public.payslip_sources (organisation_id, source_id)
  where source_kind = 'expense_claim' and stands;

-- The claims a run pays, for the payroll engine and its inputs fingerprint. A draft takes every
-- approved claim no other run holds; a submitted or later run reads only the claims it holds, so a
-- claim approved meanwhile waits for the next run instead of sending this one back. Regular,
-- final-pay and missed-worker runs only.
create function private.payroll_expense_claims(
  p_organisation_id uuid,
  p_worker_ids uuid[],
  p_run_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_run public.payroll_runs%rowtype;
begin
  perform private.require_payroll_reader(p_organisation_id, p_worker_ids);
  if p_worker_ids is null or cardinality(p_worker_ids) > 2000 then
    raise exception 'Ask for 2000 workers or fewer at a time.' using errcode = '22023';
  end if;
  select r.* into v_run from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.id = p_run_id;
  if v_run.id is not null and v_run.kind <> 'regular'
    and not (v_run.kind = 'off_cycle' and v_run.off_cycle_reason in ('final_pay', 'missed_worker')) then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'worker_id', c.worker_id, 'claim_id', c.id, 'amount_kobo', c.amount_kobo::text,
      'spent_on', c.spent_on, 'spent_for', c.category
    ) order by c.worker_id, c.spent_on, c.id)
    from public.expense_claims c
    where c.organisation_id = p_organisation_id
      and c.worker_id = any (p_worker_ids)
      and private.expense_status(c) = 'approved'
      and case
        when coalesce(v_run.status, 'draft') = 'draft' then not exists (
          select 1 from public.payslip_sources s
          where s.organisation_id = c.organisation_id and s.source_kind = 'expense_claim'
            and s.source_id = c.id and s.stands and s.run_id is distinct from p_run_id
        )
        else exists (
          select 1 from public.payslip_sources s
          where s.organisation_id = c.organisation_id and s.source_kind = 'expense_claim'
            and s.source_id = c.id and s.run_id = p_run_id
        )
      end
  ), '[]'::jsonb);
end;
$$;

create function public.payroll_expense_claims(
  p_organisation_id uuid, p_worker_ids uuid[], p_run_id uuid default null
)
returns jsonb language sql stable set search_path = ''
as $$ select private.payroll_expense_claims(p_organisation_id, p_worker_ids, p_run_id) $$;

revoke all on function private.payroll_expense_claims(uuid, uuid[], uuid) from public, anon, service_role;
revoke all on function public.payroll_expense_claims(uuid, uuid[], uuid) from public, anon, service_role;
grant execute on function private.payroll_expense_claims(uuid, uuid[], uuid) to authenticated;
grant execute on function public.payroll_expense_claims(uuid, uuid[], uuid) to authenticated;

-- A run goes to review, is approved or released only while every claim it pays is still approved.
-- Each claim's lock is taken, so a cancellation and a submit never pass each other.
create function private.payroll_runs_expense_claims()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claim public.expense_claims;
  v_id uuid;
begin
  for v_id in
    select s.source_id from public.payslip_sources s
    where s.organisation_id = new.organisation_id and s.run_id = new.id
      and s.source_kind = 'expense_claim'
    order by s.source_id
  loop
    perform pg_advisory_xact_lock(hashtextextended('expense_claim:' || v_id::text, 0));
    select c.* into v_claim from public.expense_claims c where c.id = v_id;
    if private.expense_status(v_claim) is distinct from 'approved' then
      raise exception 'An expense claim in this run was cancelled or paid another way. Recalculate the run.'
        using errcode = 'MLEXD';
    end if;
  end loop;
  return new;
end;
$$;

revoke all on function private.payroll_runs_expense_claims() from public, anon, authenticated;

create trigger payroll_runs_expense_claims before update of status on public.payroll_runs
  for each row when (
    new.status is distinct from old.status and new.status in ('review', 'approved', 'released')
    and new.kind <> 'reversal'
  )
  execute function private.payroll_runs_expense_claims();
alter table public.payroll_runs enable always trigger payroll_runs_expense_claims;

-- People who left before a regular run's cycle and are still owed an approved claim: the run
-- takes them, so a claim never waits on a person no run would look at again. The same draft or
-- held rule as the claims read above, so a submitted run's inputs don't move.
create function private.expense_owed_workers(
  p_organisation_id uuid,
  p_run_id uuid,
  p_start date
)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct c.worker_id), '{}')
  from public.expense_claims c
  join public.workers w on w.organisation_id = c.organisation_id and w.id = c.worker_id
  left join public.payroll_runs r
    on r.organisation_id = c.organisation_id and r.id = p_run_id
  where c.organisation_id = p_organisation_id
    and coalesce(r.kind, 'regular') = 'regular'
    and w.end_date < p_start
    and private.expense_status(c) = 'approved'
    and case
      when coalesce(r.status, 'draft') = 'draft' then not exists (
        select 1 from public.payslip_sources s
        where s.organisation_id = c.organisation_id and s.source_kind = 'expense_claim'
          and s.source_id = c.id and s.stands and s.run_id is distinct from p_run_id
      )
      else exists (
        select 1 from public.payslip_sources s
        where s.organisation_id = c.organisation_id and s.source_kind = 'expense_claim'
          and s.source_id = c.id and s.run_id = p_run_id
      )
    end
$$;

revoke all on function private.expense_owed_workers(uuid, uuid, date) from public, anon, authenticated, service_role;

-- Approved claims a run doesn't pay and no submitted or released run holds, for the Submit step.
create function private.expense_claims_not_on_run(p_organisation_id uuid, p_run_id uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_payroll_reader(p_organisation_id, null);
  return (
    select count(*)::integer from public.expense_claims c
    where c.organisation_id = p_organisation_id
      and private.expense_status(c) = 'approved'
      and private.expense_pay(c.id) is null
      and not exists (
        select 1 from public.payslip_sources s
        where s.organisation_id = c.organisation_id and s.source_kind = 'expense_claim'
          and s.source_id = c.id and s.stands and s.run_id = p_run_id
      )
  );
end;
$$;

create function public.expense_claims_not_on_run(p_organisation_id uuid, p_run_id uuid)
returns integer language sql stable set search_path = ''
as $$ select private.expense_claims_not_on_run(p_organisation_id, p_run_id) $$;

revoke all on function private.expense_claims_not_on_run(uuid, uuid) from public, anon, service_role;
revoke all on function public.expense_claims_not_on_run(uuid, uuid) from public, anon, service_role;
grant execute on function private.expense_claims_not_on_run(uuid, uuid) to authenticated;
grant execute on function public.expense_claims_not_on_run(uuid, uuid) to authenticated;

-- The worker's own: approved claims not yet paid, for the pay estimate.
create function private.my_expenses_waiting(p_organisation_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(c.amount_kobo), 0)::bigint
  from public.expense_claims c
  where c.organisation_id = p_organisation_id
    and c.worker_id in (select private.my_self_worker_ids())
    and private.expense_status(c) = 'approved'
    and coalesce(private.expense_pay(c.id) ->> 'state', '') <> 'paid'
$$;

create function public.my_expenses_waiting(p_organisation_id uuid)
returns bigint language sql stable set search_path = ''
as $$ select private.my_expenses_waiting(p_organisation_id) $$;

revoke all on function private.my_expenses_waiting(uuid) from public, anon, service_role;
revoke all on function public.my_expenses_waiting(uuid) from public, anon, service_role;
grant execute on function private.my_expenses_waiting(uuid) to authenticated;
grant execute on function public.my_expenses_waiting(uuid) to authenticated;

do $patch$
declare
  f constant regprocedure := 'private.save_payroll_results(uuid,uuid,uuid,jsonb,text)'::regprocedure;
begin
  perform private.patch_once(f, 'employer_cost_kobo, rule_set_id, pay_rate_ids, employment_type,',
    'employer_cost_kobo, expenses_kobo, rule_set_id, pay_rate_ids, employment_type, -- 3.2');
  perform private.patch_once(f, '      v_run.rule_set_id,
      (select coalesce',
    '      private.payroll_kobo(coalesce(e -> ''expenses_kobo'', ''"0"''::jsonb), false, ''expenses repaid''), -- 3.2
      v_run.rule_set_id,
      (select coalesce');
  perform private.patch_once(f, '- s.other_deductions_kobo
        or s.employer_cost_kobo',
    '- s.other_deductions_kobo + s.expenses_kobo -- 3.2
        or s.employer_cost_kobo');
  -- A claim is paid on an expenses line of a regular or final-pay run, to its own claimant.
  perform private.patch_once(f, '      else false
    end, false)',
    '      when ''expense_claim'' then x.code = ''expense_repaid'' and x.from_date = x.to_date -- 3.2
        and (v_run.kind = ''regular''
          or (v_run.kind = ''off_cycle''
            and v_run.off_cycle_reason in (''final_pay'', ''missed_worker'')))
        and exists (
          select 1 from public.expense_claims c
          where c.organisation_id = p_organisation_id and c.id = x.source_id
            and c.worker_id = x.worker_id and c.spent_on = x.from_date
            and private.expense_status(c) = ''approved''
        )
      else false
    end, false)');
  perform private.patch_once(f, '  -- One row per source per payslip, naming every line it backs.',
    '  -- 3.2: an expenses line pays exactly one claim, its whole amount, once.
  if exists (
    select 1
    from jsonb_array_elements(v_slips) e
    cross join lateral jsonb_array_elements(e -> ''lines'') l
    where l ->> ''code'' = ''expense_repaid''
      and not (jsonb_array_length(l -> ''sources'') = 1
        and coalesce(l -> ''sources'' -> 0 ->> ''kind'' = ''expense_claim'', false))
  ) or exists (
    select 1 from unnest(v_sources) x
    left join public.expense_claims c
      on c.organisation_id = p_organisation_id and c.id = x.source_id
    where x.source_kind = ''expense_claim''
      and (c.id is null or private.payroll_kobo(x.line -> ''amount_kobo'', false, ''an amount'')
        is distinct from c.amount_kobo)
  ) or exists (
    select 1 from unnest(v_sources) x
    where x.source_kind = ''expense_claim''
    group by x.source_id
    having count(*) > 1
  ) then
    raise exception ''An expenses line must pay one claim in full.'' using errcode = ''MLPR6'';
  end if;

  -- One row per source per payslip, naming every line it backs.');
  perform private.patch_once(f, 'as itf
      from public.payslip_lines l',
    'as itf,
        coalesce(sum(l.amount_kobo) filter (where l.kind = ''reimbursement''), 0) as reimb -- 3.2
      from public.payslip_lines l');
  perform private.patch_once(f, 't.nsitf, t.itf) is distinct from (',
    't.nsitf, t.itf, t.reimb) is distinct from ( -- 3.2');
  perform private.patch_once(f, 's.pension_employer_kobo, s.nsitf_kobo, s.itf_kobo
      )',
    's.pension_employer_kobo, s.nsitf_kobo, s.itf_kobo, s.expenses_kobo -- 3.2
      )');
  -- Two runs saving the same claim at once: the claim's own index refuses in the same words.
  perform private.patch_once(f, 'when exclusion_violation then',
    'when exclusion_violation or unique_violation then');
  -- The source rows carry their line for adjustments only; claims need it too.
  perform private.patch_once('private.payroll_result_sources(jsonb)'::regprocedure,
    'case when s ->> ''kind'' = ''adjustment'' then l.e - ''sources'' end',
    'case when s ->> ''kind'' in (''adjustment'', ''expense_claim'') then l.e - ''sources'' end');

  -- A reversal copies the expenses with the payslip, so its net still adds up.
  perform private.patch_once(
    'private.reverse_payroll_run(uuid,uuid,text,boolean)'::regprocedure,
    'trace, trace_version, sign, reverses_payslip_id',
    'trace, trace_version, sign, reverses_payslip_id, expenses_kobo');
  perform private.patch_once(
    'private.reverse_payroll_run(uuid,uuid,text,boolean)'::regprocedure,
    '    -1, s.id
  from public.payslips s',
    '    -1, s.id, s.expenses_kobo
  from public.payslips s');
  -- The run's own total of expenses, wherever a run's totals are written.
  perform private.patch_once(f, 'carried_forward_kobo = v_totals.carried,',
    'carried_forward_kobo = v_totals.carried, expenses_kobo = v_totals.expenses,');
  perform private.patch_once(f, 'count(*)::integer as n
  into v_totals',
    'count(*)::integer as n, coalesce(sum(s.expenses_kobo), 0) as expenses -- 3.2
  into v_totals');
  perform private.patch_once(
    'private.reverse_payroll_run(uuid,uuid,text,boolean)'::regprocedure,
    'carried_forward_kobo = v_orig.carried_forward_kobo,',
    'carried_forward_kobo = v_orig.carried_forward_kobo, expenses_kobo = v_orig.expenses_kobo,');
  perform private.patch_once('private.discard_regular_run(uuid,uuid,text)'::regprocedure,
    'net_kobo = 0,', 'net_kobo = 0, expenses_kobo = 0,');
  perform private.patch_once('private.discard_off_cycle_run(uuid,uuid,text)'::regprocedure,
    'net_kobo = 0,', 'net_kobo = 0, expenses_kobo = 0,');
  perform private.patch_once('private.payroll_runs_off_cycle_guard()'::regprocedure,
    '(to_jsonb(new) - ''discarded_at''', '(to_jsonb(new) - ''expenses_kobo'' - ''discarded_at''');
  perform private.patch_once('private.payroll_runs_off_cycle_guard()'::regprocedure,
    '(to_jsonb(old) - ''discarded_at''', '(to_jsonb(old) - ''expenses_kobo'' - ''discarded_at''');
  -- Expenses change only while a run is a draft, as every total.
  perform private.patch_once('private.payroll_runs_guard()'::regprocedure,
    'new.pension_employer_kobo, new.nhf_kobo, new.other_deductions_kobo, new.net_kobo,',
    'new.pension_employer_kobo, new.nhf_kobo, new.other_deductions_kobo, new.net_kobo, new.expenses_kobo,');
  perform private.patch_once('private.payroll_runs_guard()'::regprocedure,
    'old.pension_employer_kobo, old.nhf_kobo, old.other_deductions_kobo, old.net_kobo,',
    'old.pension_employer_kobo, old.nhf_kobo, old.other_deductions_kobo, old.net_kobo, old.expenses_kobo,');

  -- A final-pay or missed-worker run takes its people's claims back from any regular draft, which
  -- is marked to be worked out again (as its one-off items move).
  perform private.patch_once(
    'private.create_off_cycle_run(uuid,date,date,text,text,uuid[])'::regprocedure,
    '  -- Money review M1: a full-pay run takes over',
    '  if v_full then -- 3.2
    update public.payroll_runs r set needs_recalculation = true
    where r.organisation_id = p_organisation_id and r.kind = ''regular'' and r.status = ''draft''
      and exists (
        select 1 from public.payslip_sources s
        where s.organisation_id = p_organisation_id and s.run_id = r.id
          and s.source_kind = ''expense_claim'' and s.worker_id = any (v_workers)
      );
    delete from public.payslip_sources s
    using public.payroll_runs r
    where s.organisation_id = p_organisation_id and s.source_kind = ''expense_claim''
      and s.worker_id = any (v_workers)
      and r.organisation_id = s.organisation_id and r.id = s.run_id
      and r.kind = ''regular'' and r.status = ''draft'';
  end if;

  -- Money review M1: a full-pay run takes over');

  perform private.patch_once(
    'private.payroll_run_inputs(uuid,date,uuid[],uuid)'::regprocedure,
    'v_arrears_from, v_start, p_run_id
      ) u
    );',
    'v_arrears_from, v_start, p_run_id
      ) u
    );
    v_owed := v_owed || private.expense_owed_workers(p_organisation_id, p_run_id, v_start); -- 3.2');

  -- A claim's cost is cancelled or moved from the claim, never reversed on the Costs page.
  perform private.patch_once('private.reverse_cost_entry(uuid,uuid,text)'::regprocedure,
    '  if v_entry.reverses_id is not null then',
    '  if exists ( -- 3.2
    select 1 from public.expense_claim_decisions d
    where d.organisation_id = p_organisation_id and d.cost_entry_id = v_entry.id
      and private.expense_standing_cost(d.claim_id) = v_entry.id
  ) then
    raise exception ''This cost belongs to an expense claim. Cancel the claim or move its cost there.''
      using errcode = ''MLEXF'';
  end if;
  if v_entry.reverses_id is not null then');

  -- An expenses line names its claim, as an earning names what it pays.
  perform private.patch_once('private.payslip_lines_need_source()'::regprocedure,
    'if new.kind = ''earning''', 'if new.kind in (''earning'', ''reimbursement'')');
end;
$patch$;

drop function private.patch_once(regprocedure, text, text);

insert into private.audit_rules (scope, name, areas, admin_reads, with_hr, kind) values
  ('part', 'expense_settings', '{people}', false, false, 'company'),
  ('part', 'expense_receipts', '{people}', false, true, 'files'),
  ('part', 'expense_claims', '{people}', false, true, 'costs'),
  ('part', 'expense_claim_decisions', '{people}', false, true, 'costs');
