-- Slice 7.3: overhead allocation (docs/PHASE_7.md, the 7.3 row, owner questions 2 and 7, and
-- "What 7.3 built"; CLAUDE.md rules 1, 2 and 3). Every function here is new; no migration in
-- production is edited.
--
-- 1. overhead_rules: how a month's overhead is shared across the company's client sites, as dated
--    versions (rule 3): a company default (category_id null) plus optional rules for one 7.1
--    overhead cost category each. Basis: approved hours (owner question 2, the default when no
--    rule is set), headcount (distinct workers with approved days at the site that month) or
--    revenue (posted invoice lines less credit notes, VAT-exclusive, in the month of the
--    invoice's period). A version runs whole months: it starts on a month's first day and ends on
--    a month's last day or stays open. Versions of one rule never overlap. A new version starts
--    from the current month at the earliest; it closes the one before and replaces versions that
--    haven't started. A started version is never changed except to close it.
-- 2. overhead_basis(organisation, from, to): per month and client site, the approved minutes,
--    the headcount and the net revenue (kobo), for the server's read
--    (src/server/revenue/overhead.ts), which shares the pool by largest remainder
--    (src/lib/revenue/overhead.ts). Office sites never take a share. Only ids, counts, minutes and
--    kobo come back: no names, no pay.
--
-- Writers: owner, super admin and Finance. Readers: those plus admin and the operations manager.
-- Area: Revenue (CR.4), the part of the app overhead belongs to (true margin); a role hiding
-- Revenue reads nothing (restrictive policy) and is refused with MLAR1.
--
-- Refusals (SQLSTATE), mapped in src/server/revenue/overhead.ts:
--   MLOH1 a started version is kept as written (only its end is set, never before this month)
--   MLOH2 the category (missing, archived or not an overhead category)
--   MLOH3 the start (a month's first day, from this month to 12 months ahead, and no version of
--         the rule already starting that month or later)
--   42501 the wrong role; MLAR1 Revenue hidden; 22023 the basis or the range

-- ---------------------------------------------------------------------------------------------
-- 1. overhead_rules
-- ---------------------------------------------------------------------------------------------

create table public.overhead_rules (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  -- Null: the company default. Otherwise an overhead cost category of the company.
  category_id uuid,
  basis text not null
    constraint overhead_rules_basis_value check (basis in ('approved_hours', 'headcount', 'revenue')),
  effective_from date not null
    constraint overhead_rules_from_month check (
      effective_from = date_trunc('month', effective_from)::date
    ),
  effective_to date,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint overhead_rules_organisation_id_id_key unique (organisation_id, id),
  constraint overhead_rules_category_fkey foreign key (organisation_id, category_id)
    references public.cost_categories (organisation_id, id),
  constraint overhead_rules_dates check (
    effective_to is null
    or (
      effective_to >= effective_from
      and effective_to = (date_trunc('month', effective_to) + interval '1 month')::date - 1
    )
  ),
  constraint overhead_rules_no_overlap exclude using gist (
    organisation_id with =,
    (coalesce(category_id, '00000000-0000-0000-0000-000000000000'::uuid)) with =,
    daterange(effective_from, effective_to, '[]') with &&
  )
);

create index overhead_rules_org_from_idx on public.overhead_rules (organisation_id, effective_from);

comment on table public.overhead_rules is
  'How overhead is shared across client sites (slice 7.3), as dated versions of whole months: a company default (no category) and optional rules per overhead cost category. Basis approved_hours, headcount or revenue. Written only through set_overhead_rule; a started version is only ever closed.';

-- A started version (from this month or earlier) is kept: only its end is set, to the end of
-- last month or later, and only while it hasn't ended. A version that hasn't started may be
-- removed (set_overhead_rule replaces it). Even the table owner is held to this (enable always).
create function private.overhead_rules_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_month date;
begin
  if tg_op = 'TRUNCATE' then
    raise exception 'Overhead rules are kept as written.' using errcode = 'MLOH1';
  end if;
  v_month := date_trunc('month', private.org_today(old.organisation_id))::date;
  if tg_op = 'DELETE' then
    if old.effective_from <= v_month then
      raise exception 'A started overhead rule is kept. Add a new version instead.'
        using errcode = 'MLOH1';
    end if;
    return old;
  end if;
  if new.id <> old.id
    or new.organisation_id <> old.organisation_id
    or new.category_id is distinct from old.category_id
    or new.basis <> old.basis
    or new.effective_from <> old.effective_from
    or new.created_by is distinct from old.created_by
    or new.created_at <> old.created_at
    or new.effective_to is null
    or (old.effective_to is not null and old.effective_to < v_month - 1)
    or new.effective_to < v_month - 1 then
    raise exception 'An overhead rule is kept as written. Add a new version instead.'
      using errcode = 'MLOH1';
  end if;
  return new;
end;
$$;

revoke all on function private.overhead_rules_guard() from public, anon, authenticated;

create trigger overhead_rules_guard before update or delete on public.overhead_rules
  for each row execute function private.overhead_rules_guard();
create trigger overhead_rules_no_truncate before truncate on public.overhead_rules
  for each statement execute function private.overhead_rules_guard();
alter table public.overhead_rules enable always trigger overhead_rules_guard;
alter table public.overhead_rules enable always trigger overhead_rules_no_truncate;

create trigger overhead_rules_audit after insert or update or delete on public.overhead_rules
  for each row execute function private.audit_row_change();

-- Who reads and who writes (owner question 7's office staff are overhead; see the read).
create function private.overhead_reader_packs()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['owner', 'super_admin', 'finance', 'admin', 'ops_manager']
$$;

create function private.overhead_writer_packs()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['owner', 'super_admin', 'finance']
$$;

revoke all on function private.overhead_reader_packs() from public, anon;
revoke all on function private.overhead_writer_packs() from public, anon;
grant execute on function private.overhead_reader_packs() to authenticated, service_role;
grant execute on function private.overhead_writer_packs() to authenticated, service_role;

alter table public.overhead_rules enable row level security;

create policy overhead_rules_select on public.overhead_rules for select to authenticated
  using (organisation_id in (
    -- The same list as private.overhead_reader_packs(), inline so the policy runs it once.
    select private.role_org_ids(array['owner', 'super_admin', 'finance', 'admin', 'ops_manager'])
  ));

revoke all on table public.overhead_rules from anon, authenticated, service_role;
grant select on table public.overhead_rules to authenticated, service_role;

-- CR.4: Revenue. Written only by the definer below (it checks the area), so no write guard.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('overhead_rules', '{revenue}', null, null, false, null);

create policy overhead_rules_area on public.overhead_rules as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['revenue'])));

-- ---------------------------------------------------------------------------------------------
-- 2. Gates
-- ---------------------------------------------------------------------------------------------

-- Refuses p_actor unless they hold one of p_packs in the company (42501) and their role shows
-- Revenue (MLAR1).
create function private.assert_overhead_member(
  p_organisation_id uuid,
  p_actor uuid,
  p_packs text[],
  p_message text
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_actor is null or p_organisation_id is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_actor
      and m.packs::text[] && p_packs
  ) then
    raise exception '%', p_message using errcode = '42501';
  end if;
  if private.member_area_hidden(p_organisation_id, p_actor, 'revenue') then
    raise exception 'This part of the app is hidden for your role (revenue). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
end;
$$;

revoke all on function private.assert_overhead_member(uuid, uuid, text[], text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. set_overhead_rule
-- ---------------------------------------------------------------------------------------------

create function private.set_overhead_rule(
  p_organisation_id uuid,
  p_basis text,
  p_effective_from date,
  p_category_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_month date;
  v_key uuid;
  v_id uuid;
begin
  perform private.assert_overhead_member(
    p_organisation_id, v_uid, private.overhead_writer_packs(),
    'Only an owner, a super admin or Finance changes how overhead is shared.'
  );
  if p_basis is null or p_basis not in ('approved_hours', 'headcount', 'revenue') then
    raise exception 'Choose approved hours, headcount or revenue.' using errcode = '22023';
  end if;
  if p_category_id is not null and not exists (
    select 1 from public.cost_categories c
    where c.organisation_id = p_organisation_id
      and c.id = p_category_id
      and c.kind = 'overhead'
      and c.status = 'active'
  ) then
    raise exception 'Choose an active overhead cost category of your company.'
      using errcode = 'MLOH2';
  end if;
  -- Lock first, so the month and the versions are read under the lock (review L1).
  perform pg_advisory_xact_lock(
    hashtextextended('overhead_rules:' || p_organisation_id::text, 0)
  );
  v_month := date_trunc('month', private.org_today(p_organisation_id))::date;
  if p_effective_from is null
    or p_effective_from <> date_trunc('month', p_effective_from)::date
    or p_effective_from < v_month
    or p_effective_from > (v_month + interval '12 months')::date then
    raise exception 'A rule starts on the first day of a month, from this month to 12 months ahead.'
      using errcode = 'MLOH3';
  end if;
  v_key := coalesce(p_category_id, '00000000-0000-0000-0000-000000000000'::uuid);

  -- Versions that haven't started from that month on are replaced.
  delete from public.overhead_rules r
  where r.organisation_id = p_organisation_id
    and coalesce(r.category_id, '00000000-0000-0000-0000-000000000000'::uuid) = v_key
    and r.effective_from >= p_effective_from
    and r.effective_from > v_month;
  if exists (
    select 1 from public.overhead_rules r
    where r.organisation_id = p_organisation_id
      and coalesce(r.category_id, '00000000-0000-0000-0000-000000000000'::uuid) = v_key
      and r.effective_from >= p_effective_from
  ) then
    raise exception 'A version of this rule already starts that month. Choose a later month.'
      using errcode = 'MLOH3';
  end if;

  update public.overhead_rules r
  set effective_to = p_effective_from - 1,
      updated_at = now()
  where r.organisation_id = p_organisation_id
    and coalesce(r.category_id, '00000000-0000-0000-0000-000000000000'::uuid) = v_key
    and r.effective_from < p_effective_from
    and (r.effective_to is null or r.effective_to >= p_effective_from);

  insert into public.overhead_rules (organisation_id, category_id, basis, effective_from, created_by)
  values (p_organisation_id, p_category_id, p_basis, p_effective_from, v_uid)
  returning id into v_id;
  return jsonb_build_object('id', v_id);
end;
$$;

revoke all on function private.set_overhead_rule(uuid, text, date, uuid) from public, anon;
grant execute on function private.set_overhead_rule(uuid, text, date, uuid) to authenticated;

create function public.set_overhead_rule(
  p_organisation_id uuid,
  p_basis text,
  p_effective_from date,
  p_category_id uuid default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_overhead_rule(p_organisation_id, p_basis, p_effective_from, p_category_id)
$$;

revoke all on function public.set_overhead_rule(uuid, text, date, uuid) from public, anon;
grant execute on function public.set_overhead_rule(uuid, text, date, uuid) to authenticated;

comment on function public.set_overhead_rule(uuid, text, date, uuid) is
  'Slice 7.3: a new version of the company''s overhead rule (no category) or of one overhead category''s rule, from a month''s first day (this month to 12 months ahead). Owner, super admin and Finance with Revenue shown.';

-- ---------------------------------------------------------------------------------------------
-- 4. overhead_basis
-- ---------------------------------------------------------------------------------------------

-- Per month and client site in the range (whole months, at most 12): approved minutes (worked +
-- overtime of approved days), headcount (distinct workers with such a day) and net revenue
-- (posted regular invoices' lines, less the credit note lines on them, VAT-exclusive, in the month
-- the invoice's period ends; a final invoice's deposit deduction is left out, so the deposit
-- counts once, in the final invoice's gross). The definer reads days and invoices some readers
-- can't read under RLS and returns only ids, minutes, counts and kobo (review M1): minutes and
-- headcount only to roles that read timesheet days with Timesheets shown (owner, super admin,
-- admin, HR, ops manager, as timesheet_lines_select), revenue only to invoice readers with Invoices
-- shown (owner, super admin, admin, Finance, ops manager, as invoices_select); otherwise null, and
-- that source's sites aren't listed. Returns {"hoursShown", "revenueShown", "rows"}, rows ordered
-- by month and site.
create function private.overhead_basis(p_organisation_id uuid, p_from date, p_to date)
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

create function public.overhead_basis(p_organisation_id uuid, p_from date, p_to date)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.overhead_basis(p_organisation_id, p_from, p_to)
$$;

revoke all on function public.overhead_basis(uuid, date, date) from public, anon;
grant execute on function public.overhead_basis(uuid, date, date) to authenticated;

comment on function public.overhead_basis(uuid, date, date) is
  'Slice 7.3: per month and client site, approved minutes and headcount (timesheet readers) and net revenue (invoice readers) (posted invoice lines less credit notes, VAT-exclusive, by the month the invoice period ends), for sharing overhead. Owner, super admin, Finance, admin and ops manager with Revenue shown.';
