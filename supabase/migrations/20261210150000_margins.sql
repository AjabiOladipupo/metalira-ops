-- Slice 7.5: margin dashboards (docs/PHASE_7.md "Definitions", the 7.5 row and "What 7.5 built";
-- CLAUDE.md rules 1, 2 and 9). No new table, no write: two reads for /app/revenue.
--
-- 1. `revenue_lines(organisation, from, to)`: the revenue behind every margin, one row a posted
--    invoice line or credit note line. Revenue is posted regular invoices' lines (VAT-exclusive:
--    `invoice_lines.amount_kobo` is the line before VAT) plus the credit note lines on them
--    (stored negative, so they are added), in the month the invoice's period ends, with the
--    line's site and the invoice's contract and client. A final invoice's deposit deduction line
--    is left out and deposit invoices are not regular, so a deposit counts once, inside the final
--    invoice's gross (FP.5), as 7.3's `overhead_basis` does. Slice 7.4's rebilled cost lines are
--    ordinary invoice lines and count with no special case.
--    Readers: owner, super admin, Finance, admin and ops manager with Revenue and Invoices shown
--    (the invoice readers; 42501 otherwise, MLAR1 for a hidden area). The definer reads credit
--    notes the ops manager can't read under RLS (as `overhead_basis` does): their amounts count,
--    but the credit note's id and number come back only to credit note readers (owner, admin,
--    Finance; a super admin holds admin). Paged by `line_key` ("C" order) as `labour_cost_lines`.
-- 2. `site_labour_totals(organisation, from, to)`: for the operations manager, who sees no pay
--    (PHASE_5 decision 8), loaded labour cost only as a total per month and site (and one office
--    and one "no site" total a month), and only when 3 or more workers' released payslips make it
--    up and no day there is still an estimate (owner question 6, default). Otherwise the total is
--    null with the reason (`few_workers` or `estimate`). No worker ids, no minutes. Estimates are
--    priced by the payroll engine in the server as the signed-in person, which an ops manager
--    can't do, so an estimate is never shown to them.
--    The rows come from `private.labour_cost_rows_all`, a copy of 7.0's
--    `private.labour_cost_lines` made here from its own definition (pg_get_functiondef) with the
--    payroll-reader gate taken out, so no labour rule is restated; nobody but the definers here
--    may execute it. A later migration that redefines `private.labour_cost_lines` must remake the
--    copy (this block, again).
--
-- Refusals: 42501 the wrong role; MLAR1 Revenue or Invoices hidden; 22023 the range (whole
-- months, at most 12) or the page size.

-- ---------------------------------------------------------------------------------------------
-- 1. revenue_lines
-- ---------------------------------------------------------------------------------------------

create function private.revenue_lines(
  p_organisation_id uuid,
  p_from date,
  p_to date,
  p_after text default null,
  p_limit integer default null
)
returns table (
  line_key text,
  month date,
  source text,
  invoice_id uuid,
  invoice_number text,
  credit_note_id uuid,
  credit_note_number text,
  client_id uuid,
  contract_id uuid,
  site_id uuid,
  line_kind text,
  description text,
  amount_kobo bigint,
  currency text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.session_uid();
  v_from date;
  v_to date;
  v_notes boolean;
begin
  perform private.assert_overhead_member(
    p_organisation_id, v_uid, private.overhead_reader_packs(),
    'Your role can''t read margins.'
  );
  if private.member_area_hidden(p_organisation_id, v_uid, 'invoices') then
    raise exception 'This part of the app is hidden for your role (invoices). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Choose a start on or before the end.' using errcode = '22023';
  end if;
  v_from := date_trunc('month', p_from)::date;
  v_to := (date_trunc('month', p_to) + interval '1 month')::date - 1;
  if v_to >= (v_from + interval '12 months')::date then
    raise exception 'Choose 12 months or less.' using errcode = '22023';
  end if;
  if p_limit is not null and (p_limit < 1 or p_limit > 1000) then
    raise exception 'A page is 1 to 1,000 rows.' using errcode = '22023';
  end if;
  -- Credit notes' own ids and numbers only to the roles that read credit notes on screen.
  v_notes := exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.packs::text[] && array['owner', 'admin', 'finance']
  );

  return query
  with rows_out as (
    select
      'i|' || il.id::text as k,
      date_trunc('month', i.period_to)::date as mo,
      'invoice'::text as src,
      i.id as iid,
      i.number as inum,
      null::uuid as nid,
      null::text as nnum,
      i.client_id as cl,
      i.contract_id as ct,
      il.site_id as s,
      il.kind as lk,
      il.description as d,
      il.amount_kobo::bigint as amt,
      il.currency as cur
    from public.invoices i
    join public.invoice_lines il
      on il.organisation_id = i.organisation_id and il.invoice_id = i.id
    where i.organisation_id = p_organisation_id
      and i.lifecycle = 'posted'
      and i.kind = 'regular'
      and il.kind <> 'deposit_deduction'
      and i.period_to between v_from and v_to
    union all
    -- credit_note_lines.amount_kobo is stored negative: added, never subtracted (7.3 review H1).
    select
      'c|' || cl.id::text,
      date_trunc('month', i.period_to)::date,
      'credit_note'::text,
      i.id,
      i.number,
      case when v_notes then cn.id end,
      case when v_notes then cn.number end,
      i.client_id,
      i.contract_id,
      il.site_id,
      il.kind,
      il.description,
      cl.amount_kobo::bigint,
      cl.currency
    from public.credit_note_lines cl
    join public.credit_notes cn
      on cn.organisation_id = cl.organisation_id and cn.id = cl.credit_note_id
    join public.invoices i on i.organisation_id = cl.organisation_id and i.id = cl.invoice_id
    join public.invoice_lines il
      on il.organisation_id = cl.organisation_id and il.id = cl.invoice_line_id
    where cl.organisation_id = p_organisation_id
      and i.lifecycle = 'posted'
      and i.kind = 'regular'
      and il.kind <> 'deposit_deduction'
      and i.period_to between v_from and v_to
  )
  select r.k, r.mo, r.src, r.iid, r.inum, r.nid, r.nnum, r.cl, r.ct, r.s, r.lk, r.d, r.amt, r.cur
  from rows_out r
  where p_after is null or r.k collate "C" > p_after collate "C"
  order by r.k collate "C"
  limit p_limit;
end;
$$;

revoke all on function private.revenue_lines(uuid, date, date, text, integer) from public, anon;
grant execute on function private.revenue_lines(uuid, date, date, text, integer)
  to authenticated, service_role;

create function public.revenue_lines(
  p_organisation_id uuid,
  p_from date,
  p_to date,
  p_after text default null,
  p_limit integer default null
)
returns table (
  line_key text,
  month date,
  source text,
  invoice_id uuid,
  invoice_number text,
  credit_note_id uuid,
  credit_note_number text,
  client_id uuid,
  contract_id uuid,
  site_id uuid,
  line_kind text,
  description text,
  amount_kobo bigint,
  currency text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.revenue_lines(p_organisation_id, p_from, p_to, p_after, p_limit)
$$;

revoke all on function public.revenue_lines(uuid, date, date, text, integer) from public, anon;
grant execute on function public.revenue_lines(uuid, date, date, text, integer)
  to authenticated, service_role;

comment on function public.revenue_lines(uuid, date, date, text, integer) is
  'Slice 7.5: revenue for margins, one row a posted regular invoice line (deposit deductions left out) or credit note line on it (negative), VAT-exclusive, in the month the invoice period ends, with the line''s site and the invoice''s contract and client. Credit note ids and numbers only to credit note readers. Paged by line_key. Owner, super admin, Finance, admin and ops manager with Revenue and Invoices shown.';

-- ---------------------------------------------------------------------------------------------
-- 2. The ungated copy of 7.0's labour rows, for the totals below only
-- ---------------------------------------------------------------------------------------------

do $$
declare
  v_def text;
  v_gate constant text := 'perform private.require_payroll_reader(p_organisation_id);';
  v_head constant text := 'FUNCTION private.labour_cost_lines(';
begin
  v_def := pg_get_functiondef(
    'private.labour_cost_lines(uuid, date, date, text, integer)'::regprocedure
  );
  if (length(v_def) - length(replace(v_def, v_gate, ''))) / length(v_gate) <> 1 then
    raise exception 'Expected the payroll gate once in private.labour_cost_lines';
  end if;
  if (length(v_def) - length(replace(v_def, v_head, ''))) / length(v_head) <> 1 then
    raise exception 'Expected the header once in private.labour_cost_lines';
  end if;
  v_def := replace(
    v_def, v_gate,
    '-- No gate: only private.site_labour_totals (slice 7.5) calls this, after its own.'
  );
  v_def := replace(v_def, v_head, 'FUNCTION private.labour_cost_rows_all(');
  execute v_def;
end;
$$;

revoke all on function private.labour_cost_rows_all(uuid, date, date, text, integer)
  from public, anon, authenticated, service_role;

comment on function private.labour_cost_rows_all(uuid, date, date, text, integer) is
  'Slice 7.5: private.labour_cost_lines without its payroll-reader gate, copied from its definition by migration 20261210150000. Executed only by private.site_labour_totals, which checks the reader and returns totals of 3 or more workers only.';

-- ---------------------------------------------------------------------------------------------
-- 3. site_labour_totals
-- ---------------------------------------------------------------------------------------------

create function private.site_labour_totals(p_organisation_id uuid, p_from date, p_to date)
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
begin
  perform private.assert_overhead_member(
    p_organisation_id, private.session_uid(), array['ops_manager'],
    'Only an operations manager reads labour totals by site.'
  );
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Choose a start on or before the end.' using errcode = '22023';
  end if;
  v_from := date_trunc('month', p_from)::date;
  v_to := (date_trunc('month', p_to) + interval '1 month')::date - 1;
  if v_to >= (v_from + interval '12 months')::date then
    raise exception 'Choose 12 months or less.' using errcode = '22023';
  end if;

  with r as (
    select x.month as mo, x.bucket as b, x.site_id as s, x.worker_id as w, x.cost_kobo as k,
      x.basis as basis
    from private.labour_cost_rows_all(p_organisation_id, v_from, v_to, null, null) x
    -- Estimate rows come with their whole pay period: only the range's months.
    where x.month between v_from and v_to
  ),
  g as (
    select r.mo, r.b,
      -- One office total and one "no site" total a month: never by office.
      case when r.b = 'site' then r.s end as s,
      count(distinct r.w) filter (where r.basis = 'actual') as workers,
      sum(r.k) filter (where r.basis = 'actual') as k,
      bool_or(r.basis = 'estimate') as est
    from r
    group by 1, 2, 3
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'month', to_char(g.mo, 'YYYY-MM-DD'),
      'bucket', g.b,
      'siteId', g.s,
      'costKobo', case when not g.est and g.workers >= 3 then coalesce(g.k, 0)::text end,
      'reason', case when g.est then 'estimate' when g.workers < 3 then 'few_workers' end
    ) order by g.mo, g.b, g.s::text collate "C"), '[]'::jsonb)
  into v_rows
  from g;
  return jsonb_build_object('rows', v_rows);
end;
$$;

revoke all on function private.site_labour_totals(uuid, date, date) from public, anon;
grant execute on function private.site_labour_totals(uuid, date, date) to authenticated;

create function public.site_labour_totals(p_organisation_id uuid, p_from date, p_to date)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.site_labour_totals(p_organisation_id, p_from, p_to)
$$;

revoke all on function public.site_labour_totals(uuid, date, date) from public, anon;
grant execute on function public.site_labour_totals(uuid, date, date) to authenticated;

comment on function public.site_labour_totals(uuid, date, date) is
  'Slice 7.5: for the operations manager, loaded labour cost per month and client site (one office and one no-site total a month), only when 3 or more workers'' released payslips make it up and no day is still an estimate; else null with the reason. Operations manager with Revenue shown.';
