-- Slice PR.1: payroll run tidy-ups (docs/PHASE_5.md "PR.1"; owner, 13 Dec 2026: "give me the
-- ability to delete a draft", "Discard them too", "Yes, build and merge"; CLAUDE.md rules 1, 4,
-- 5 and 10).
--
-- 1. A regular run's draft is discarded with a reason, as an off-cycle draft already is (5.7b's
--    pattern): the run row stays (status draft, discarded_at, discarded_by, discard_reason, totals
--    at zero) so the audit trail and every reference stay valid, and it never changes again.
--    Removed with it: its draft payslips (their lines and sources cascade), its anomalies and the
--    adjustments on it (one-offs, corrections, recurring items first added on it, and the copies of
--    standing instalments and of a reversed run's items). Kept: everything standing. A recurring
--    series whose earlier instalments a posted run paid, a reversed run's items, carried balances
--    (read from posted payslips), set-off agreements, final-pay items (only on final-pay runs) and
--    timesheet days are untouched, so the period's next run picks them up again
--    (create_payroll_run copies the next instalments and a reversed run's items as before).
--    The audit row keeps every deleted adjustment (id, worker, kind, label, amount, series and
--    instalment) and what the draft would have paid.
--    * Only a draft, never one that was ever submitted (any payroll_run_decisions row), refused
--      while another action holds the run's row lock (no wait), never by Lira (the registry entry
--      is agent: false and the function is called only from the screen's spec).
--    * Who: the payroll preparers (owner, super admin and HR through the hr pack; Finance doesn't
--      prepare, owner decision 4 Dec 2026), with the Payroll area shown
--      (private.require_payroll_preparer). A linked manager can't discard a draft holding an
--      adjustment on their own record (MLPOW, MC.1).
--    * The period is free again: payroll_runs_one_regular and create_payroll_run ignore a
--      discarded run.
-- 2. Anomalies acknowledged in a batch, with one optional note (acknowledge_payroll_anomaly_batch):
--    up to 500 a call (the server sends chunks), the same checks as 5.2's
--    acknowledge_payroll_anomalies (a draft, the run's own anomalies, never a blocking one), each
--    anomaly row recording its acknowledger and time as before; the note goes on the audit row.
--
-- Refusals (SQLSTATE), new here:
--   MLRG1 only a regular run is discarded here (an off-cycle draft has its own Discard)
--   MLRG2 the run is already discarded
--   MLRG3 only a draft is discarded
--   MLRG4 the draft was submitted before (it has a decision), so it isn't discarded
--   MLRG5 someone else is working on the run right now (its row lock is held)
-- Reused: MLOC7 (a discarded run never changes), MLPRB (a blocking anomaly), MLPRD (state),
-- MLPOW (own pay), MLSU1 (review M1: never while the company is read-only or paused by Metalira
-- support, since the period's new run couldn't be prepared), 42501, 22023, P0002.
--
-- No DELETE trigger is added or changed here (9.2's deletion bypass is untouched). No money maths.

-- ---------------------------------------------------------------------------
-- 1. Columns, checks and the one-regular-run index
-- ---------------------------------------------------------------------------

-- 5.7b's check, widened to regular drafts: a discarded run is a draft of an off-cycle or regular
-- run.
alter table public.payroll_runs drop constraint payroll_runs_discarded;
alter table public.payroll_runs
  add constraint payroll_runs_discarded check (
    (discarded_at is null) = (discarded_by is null)
    and (discarded_at is null) = (discard_reason is null)
    and (discarded_at is null or (kind in ('off_cycle', 'regular') and status = 'draft'))
  );

comment on column public.payroll_runs.discarded_at is
  'When an off-cycle (slice 5.7b) or regular (slice PR.1) draft was discarded; it never changes after.';

-- One live regular run per period: neither a reversed nor a discarded one holds it.
drop index public.payroll_runs_one_regular;
create unique index payroll_runs_one_regular on public.payroll_runs (organisation_id, period_start)
  where kind = 'regular' and status <> 'reversed' and discarded_at is null;

-- ---------------------------------------------------------------------------
-- 2. The run guard: 5.7b's off-cycle guard, widened to a regular draft's discard
-- ---------------------------------------------------------------------------

-- 20261122190000_payroll_off_cycle.sql's private.payroll_runs_off_cycle_guard (its only version),
-- copied with three changes marked "PR.1": a regular draft may be discarded too, never one that
-- was ever submitted, and the refusals name a run rather than an off-cycle run.
create or replace function private.payroll_runs_off_cycle_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.discarded_at is not null or new.discarded_by is not null or new.discard_reason is not null then
      raise exception 'A new payroll run isn''t discarded.' using errcode = 'MLOC7';
    end if;
    return new;
  end if;
  if old.discarded_at is not null then
    -- PR.1: either kind of discarded draft.
    raise exception 'This payroll run was discarded and never changes.' using errcode = 'MLOC7';
  end if;
  if (new.off_cycle_reason, new.off_cycle_note) is distinct from (old.off_cycle_reason, old.off_cycle_note) then
    raise exception 'An off-cycle run''s reason is fixed when it is created.' using errcode = 'MLOC8';
  end if;
  if new.discarded_at is not null then
    -- Discarding records who and why, zeroes the totals (its payslips are gone) and marks it for
    -- recalculation, so nothing can submit it; nothing else changes.
    -- PR.1: an off-cycle or regular draft.
    if old.kind not in ('off_cycle', 'regular') or old.status <> 'draft' or new.status <> 'draft'
      or new.discarded_by is null or new.discard_reason is null
      or not new.needs_recalculation or new.worker_count <> 0
      or (new.gross_kobo, new.paye_kobo, new.pension_employee_kobo, new.pension_employer_kobo,
          new.nhf_kobo, new.other_deductions_kobo, new.net_kobo, new.nsitf_kobo, new.itf_kobo,
          new.employer_cost_kobo, new.carried_forward_kobo)
        is distinct from (0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint,
          0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint)
      or (to_jsonb(new) - 'discarded_at' - 'discarded_by' - 'discard_reason' - 'updated_at'
          - 'needs_recalculation' - 'worker_count' - 'gross_kobo' - 'paye_kobo'
          - 'pension_employee_kobo' - 'pension_employer_kobo' - 'nhf_kobo'
          - 'other_deductions_kobo' - 'net_kobo' - 'nsitf_kobo' - 'itf_kobo'
          - 'employer_cost_kobo' - 'carried_forward_kobo')
        is distinct from (to_jsonb(old) - 'discarded_at' - 'discarded_by' - 'discard_reason'
          - 'updated_at' - 'needs_recalculation' - 'worker_count' - 'gross_kobo' - 'paye_kobo'
          - 'pension_employee_kobo' - 'pension_employer_kobo' - 'nhf_kobo'
          - 'other_deductions_kobo' - 'net_kobo' - 'nsitf_kobo' - 'itf_kobo'
          - 'employer_cost_kobo' - 'carried_forward_kobo')
    then
      raise exception 'Only a draft is discarded, and nothing else about it changes.'
        using errcode = 'MLOC7';
    end if;
    -- PR.1: a regular run that was ever submitted keeps its decisions' trail as a live run.
    if old.kind = 'regular' and exists (
      select 1 from public.payroll_run_decisions d
      where d.organisation_id = old.organisation_id and d.run_id = old.id
    ) then
      raise exception 'This run was submitted before, so it isn''t discarded.' using errcode = 'MLRG4';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.payroll_runs_off_cycle_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. create_payroll_run: a discarded draft no longer holds its period
-- ---------------------------------------------------------------------------

-- 20261206000000_lw1_payroll_law.sql's private.create_payroll_run (its latest version), copied
-- exactly but for the one line marked "PR.1" in the period check. The grants stand.
create or replace function private.create_payroll_run(
  p_organisation_id uuid,
  p_period_start date,
  p_pay_date date default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payroll_preparer(p_organisation_id);
  v_start date;
  v_end date;
  v_pay date;
  v_rule_set uuid;
  v_id uuid;
  v_carried integer;
  v_from_reversed integer;
begin
  if p_period_start is null then
    raise exception 'Choose the pay period.' using errcode = '22023';
  end if;
  select p.period_start, p.period_end, p.pay_date into v_start, v_end, v_pay
  from private.payroll_period_for(p_organisation_id, p_period_start) p;
  if v_start is null or v_start <> p_period_start then
    raise exception 'Choose a pay period by its first day.' using errcode = '22023';
  end if;
  v_pay := coalesce(p_pay_date, v_pay);
  if v_pay < v_start or v_pay > v_end + 45 then
    raise exception 'The pay date falls in the period or up to 45 days after it.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('payroll_runs:' || p_organisation_id::text, 0));
  if exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular' and r.period_start = v_start
      and r.status <> 'reversed'
      -- PR.1: a discarded draft no longer holds its period.
      and r.discarded_at is null
  ) then
    raise exception 'A payroll run for this period already exists.' using errcode = 'MLPRA';
  end if;

  perform private.ensure_tax_rule_set(p_organisation_id);
  select t.id into v_rule_set from private.tax_rule_set_on(p_organisation_id, v_pay) t;
  if v_rule_set is null then
    raise exception 'No payroll rules are in force on the pay date.' using errcode = '22023';
  end if;

  insert into public.payroll_runs (
    organisation_id, kind, period_start, period_end, pay_date, rule_set_id, prepared_by
  )
  values (p_organisation_id, 'regular', v_start, v_end, v_pay, v_rule_set, v_uid)
  returning id into v_id;

  -- LW.1 re-review (L2): take the lock of every series this run may copy or carry, in series order,
  -- before reading them, the same lock add_final_set_off takes. A set-off added at the same moment
  -- then either lands first (and the series is skipped below) or waits for this run.
  perform pg_advisory_xact_lock(hashtextextended('payroll_series:' || c.series_id::text, 0))
  from (
    select distinct a.series_id
    from public.payroll_adjustments a
    join public.payroll_runs r on r.organisation_id = a.organisation_id and r.id = a.run_id
    where a.organisation_id = p_organisation_id
      and (
        (r.kind = 'regular' and r.period_start = v_start and r.status = 'reversed')
        or (r.status in ('approved', 'released') and r.period_start < v_start
          and a.instalment_number < a.instalment_count)
      )
    order by a.series_id
  ) c;

  -- Money review H1 (slice 5.7a): the period's latest reversed regular run's adjustments come
  -- across as they were (one-offs, recurring instalments with the same series and number, and
  -- corrections naming the same payslip), for workers employed in the period. The reversed run's
  -- rows no longer hold their instalment numbers (payroll_adjustments_series_once).
  with reversed as (
    select r.id from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular'
      and r.period_start = v_start and r.status = 'reversed'
    order by r.created_at desc
    limit 1
  )
  insert into public.payroll_adjustments (
    organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable, taxable,
    series_id, instalment_number, instalment_count, reason, created_by, corrects_payslip_id,
    deduction_basis
  )
  select a.organisation_id, v_id, a.worker_id, a.kind, a.label, a.amount_kobo, a.pensionable,
    a.taxable, a.series_id, a.instalment_number, a.instalment_count, a.reason, v_uid,
    a.corrects_payslip_id,
    -- LW.1 re-review (L3): the deduction's basis comes across with it.
    a.deduction_basis
  from public.payroll_adjustments a
  join reversed x on x.id = a.run_id
  join public.workers w on w.organisation_id = a.organisation_id and w.id = a.worker_id
  where a.organisation_id = p_organisation_id
    and w.start_date <= v_end and (w.end_date is null or w.end_date >= v_start)
    -- LW.1 review (money M1): never a series with a set-off on a standing run (the rest of the loan
    -- is on the leaver's final pay; payroll_adjustments_set_off_series_check would refuse it).
    and not exists (
      select 1
      from public.payroll_adjustments so
      join public.payroll_runs sr on sr.organisation_id = so.organisation_id and sr.id = so.run_id
      where so.organisation_id = p_organisation_id and so.set_off_series_id = a.series_id
        and sr.status <> 'reversed' and sr.kind <> 'reversal' and sr.discarded_at is null
    )
  order by a.created_at, a.id;
  get diagnostics v_from_reversed = row_count;

  -- Recurring adjustments: the next instalment of each series whose latest instalment was paid
  -- in a posted run of an earlier period.
  with latest as (
    select distinct on (a.series_id) a.*
    from public.payroll_adjustments a
    join public.payroll_runs r on r.organisation_id = a.organisation_id and r.id = a.run_id
    where a.organisation_id = p_organisation_id
      and r.status in ('approved', 'released')
      and r.period_start < v_start
    order by a.series_id, a.instalment_number desc
  )
  insert into public.payroll_adjustments (
    organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable, taxable,
    series_id, instalment_number, instalment_count, reason, created_by, deduction_basis
  )
  select l.organisation_id, v_id, l.worker_id, l.kind, l.label, l.amount_kobo, l.pensionable,
    l.taxable, l.series_id, l.instalment_number + 1, l.instalment_count, l.reason, v_uid,
    -- LW.1 re-review (L3): every instalment keeps the basis the series was added with.
    l.deduction_basis
  from latest l
  join public.workers w on w.organisation_id = l.organisation_id and w.id = l.worker_id
  where l.instalment_number < l.instalment_count
    and (w.end_date is null or w.end_date >= v_start)
    and not exists (
      select 1
      from public.payroll_adjustments x
      join public.payroll_runs xr on xr.organisation_id = x.organisation_id and xr.id = x.run_id
      where x.series_id = l.series_id and x.instalment_number = l.instalment_number + 1
        and xr.status <> 'reversed'
    )
    -- LW.1 review (money M1): never a series with a set-off on a standing run (the rest of the loan
    -- is on the leaver's final pay; payroll_adjustments_set_off_series_check would refuse it).
    and not exists (
      select 1
      from public.payroll_adjustments so
      join public.payroll_runs sr on sr.organisation_id = so.organisation_id and sr.id = so.run_id
      where so.organisation_id = p_organisation_id and so.set_off_series_id = l.series_id
        and sr.status <> 'reversed' and sr.kind <> 'reversal' and sr.discarded_at is null
    );
  get diagnostics v_carried = row_count;

  perform private.log_audit_impl(
    p_organisation_id, 'payroll.run_created', 'payroll_runs', v_id, null,
    jsonb_build_object(
      'period_start', v_start, 'period_end', v_end, 'pay_date', v_pay,
      'rule_set_id', v_rule_set, 'recurring_adjustments', v_carried,
      'from_reversed_run', v_from_reversed
    ),
    null
  );
  return v_id;
exception
  when unique_violation then
    raise exception 'A payroll run for this period already exists.' using errcode = 'MLPRA';
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Discarding a regular draft
-- ---------------------------------------------------------------------------

-- Discards a regular run's draft (owner, super admin or HR with Payroll shown; trusted session
-- through require_payroll_preparer), with a reason: its draft payslips (with their lines and
-- sources), anomalies and adjustments are deleted, its totals go to zero (the audit row keeps what
-- it would have paid and every deleted adjustment), and the run never changes again. Standing
-- records stay (see the header). Called from the screen's spec only; never a Lira card.
create function private.discard_regular_run(p_organisation_id uuid, p_run_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payroll_preparer(p_organisation_id);
  v_run public.payroll_runs%rowtype;
  v_reason text := private.tax_clean_text(p_reason, 500);
  v_slips integer;
  v_adjustments integer;
  v_anomalies integer;
  v_deleted jsonb;
begin
  if v_reason is null then
    raise exception 'Give a reason of up to 500 characters, with no web addresses.' using errcode = '22023';
  end if;
  if private.has_personal_number(v_reason) then
    raise exception 'Leave personal numbers out of the reason (10 or more digits, or an RSA PIN).'
      using errcode = '22023';
  end if;
  -- The run's row lock without waiting: a recalculation, an adjustment or a submission working on
  -- it now is never cut short (MLRG5).
  begin
    select r.* into v_run
    from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id
    for update nowait;
  exception
    when lock_not_available then
      raise exception 'Someone is working on this run right now. Try again in a minute.'
        using errcode = 'MLRG5';
  end;
  if v_run.id is null then
    raise exception 'That payroll run wasn''t found.' using errcode = 'P0002';
  end if;
  if v_run.kind <> 'regular' then
    raise exception 'Only a regular run is discarded here. An off-cycle draft has its own Discard.'
      using errcode = 'MLRG1';
  end if;
  if v_run.discarded_at is not null then
    raise exception 'This run is already discarded.' using errcode = 'MLRG2';
  end if;
  if v_run.status <> 'draft' then
    raise exception 'Only a draft is discarded. A run in review, approved or released stays.'
      using errcode = 'MLRG3';
  end if;
  if exists (
    select 1 from public.payroll_run_decisions d
    where d.organisation_id = p_organisation_id and d.run_id = p_run_id
  ) then
    raise exception 'This run was submitted before, so it isn''t discarded. Recalculate it instead.'
      using errcode = 'MLRG4';
  end if;
  -- Review M1: while the company is read-only (9.4) or paused by Metalira support (AP.3), a new
  -- regular run can't be prepared (create_payroll_run is refused, MLSU1), so the draft stays.
  if exists (
    select 1 from public.company_subscriptions cs
    where cs.organisation_id = p_organisation_id and cs.status = 'read_only'
  ) or private.company_hold(p_organisation_id) is not null then
    raise exception 'Keep this draft: a new run can''t be prepared until the subscription is paid.'
      using errcode = 'MLSU1';
  end if;
  -- MC.1: never one's own pay items (a linked manager's own adjustments stay for someone else).
  -- MC.3: so a linked owner whose own standing item (an instalment) was copied into the draft
  -- can't discard it either; recalculating the draft still works.
  perform private.assert_not_own_pay(array(
    select distinct a.worker_id from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
  ));
  perform set_config('metalira.audit_channel', 'web', true);

  -- What the audit keeps of the adjustments that go: ids, workers, amounts and series.
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id, 'worker_id', a.worker_id, 'kind', a.kind, 'label', a.label,
    'amount_kobo', a.amount_kobo::text, 'series_id', a.series_id,
    'instalment_number', a.instalment_number, 'instalment_count', a.instalment_count,
    'corrects_payslip_id', a.corrects_payslip_id
  ) order by a.created_at, a.id), '[]'::jsonb) into v_deleted
  from public.payroll_adjustments a
  where a.organisation_id = p_organisation_id and a.run_id = p_run_id;

  delete from public.payroll_anomalies a
  where a.organisation_id = p_organisation_id and a.run_id = p_run_id;
  get diagnostics v_anomalies = row_count;
  delete from public.payslips s
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id;
  get diagnostics v_slips = row_count;
  delete from public.payroll_adjustments a
  where a.organisation_id = p_organisation_id and a.run_id = p_run_id;
  get diagnostics v_adjustments = row_count;

  update public.payroll_runs r
  set discarded_at = now(), discarded_by = v_uid, discard_reason = v_reason,
      needs_recalculation = true, worker_count = 0, gross_kobo = 0, paye_kobo = 0,
      pension_employee_kobo = 0, pension_employer_kobo = 0, nhf_kobo = 0,
      other_deductions_kobo = 0, net_kobo = 0, nsitf_kobo = 0, itf_kobo = 0,
      employer_cost_kobo = 0, carried_forward_kobo = 0
  where r.organisation_id = p_organisation_id and r.id = p_run_id;

  perform private.log_audit_impl(
    p_organisation_id, 'payroll.run_discarded', 'payroll_runs', p_run_id,
    jsonb_build_object(
      'period_start', v_run.period_start, 'period_end', v_run.period_end,
      'payslips', v_slips, 'anomalies', v_anomalies, 'adjustments', v_adjustments,
      'deleted_adjustments', v_deleted, 'worker_count', v_run.worker_count,
      'gross_kobo', v_run.gross_kobo::text, 'net_kobo', v_run.net_kobo::text,
      'employer_cost_kobo', v_run.employer_cost_kobo::text
    ),
    null,
    v_reason
  );
  return jsonb_build_object(
    'payslips', v_slips, 'anomalies', v_anomalies, 'adjustments', v_adjustments
  );
end;
$$;

revoke all on function private.discard_regular_run(uuid, uuid, text) from public, anon;
grant execute on function private.discard_regular_run(uuid, uuid, text) to authenticated;

create function public.discard_regular_run(p_organisation_id uuid, p_run_id uuid, p_reason text)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.discard_regular_run(p_organisation_id, p_run_id, p_reason)
$$;

revoke all on function public.discard_regular_run(uuid, uuid, text) from public, anon;
grant execute on function public.discard_regular_run(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Acknowledging anomalies in a batch, with one note
-- ---------------------------------------------------------------------------

-- 5.2's acknowledge_payroll_anomalies with an optional note and at most 500 anomalies a call (the
-- server sends chunks): the same checks (a draft, not discarded, the run's own anomalies, never a
-- blocking one, MLPRB), each anomaly row records who acknowledged it and when, and one audit row
-- a call keeps the ids and the note. Anomalies already acknowledged are skipped (counted 0).
create function private.acknowledge_payroll_anomaly_batch(
  p_organisation_id uuid,
  p_run_id uuid,
  p_anomaly_ids uuid[],
  p_note text default null
)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payroll_preparer(p_organisation_id);
  v_run public.payroll_runs%rowtype;
  v_note text := private.tax_clean_text(p_note, 500);
  v_count integer;
begin
  if p_anomaly_ids is null or cardinality(p_anomaly_ids) = 0 or cardinality(p_anomaly_ids) > 500
    or array_position(p_anomaly_ids, null) is not null then
    raise exception 'Choose 1 to 500 anomalies.' using errcode = '22023';
  end if;
  if btrim(coalesce(p_note, '')) <> '' and v_note is null then
    raise exception 'Keep the note to 500 characters, with no web addresses.' using errcode = '22023';
  end if;
  if private.has_personal_number(v_note) then
    raise exception 'Leave personal numbers out of the note (10 or more digits, or an RSA PIN).'
      using errcode = '22023';
  end if;
  v_run := private.payroll_lock_run(p_organisation_id, p_run_id);
  if v_run.discarded_at is not null then
    raise exception 'This run is discarded.' using errcode = 'MLRG2';
  end if;
  if v_run.status <> 'draft' then
    raise exception 'Anomalies are acknowledged while the run is a draft.' using errcode = 'MLPRD';
  end if;
  if (
    select count(*) from public.payroll_anomalies a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
      and a.id = any (p_anomaly_ids)
  ) <> cardinality(array(select distinct unnest(p_anomaly_ids))) then
    raise exception 'Some of those anomalies aren''t on this run. Reload the page.' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.payroll_anomalies a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
      and a.id = any (p_anomaly_ids) and a.severity = 'blocking'
  ) then
    raise exception 'A blocking anomaly is fixed, not acknowledged.' using errcode = 'MLPRB';
  end if;
  update public.payroll_anomalies a
  set acknowledged_by = v_uid, acknowledged_at = now()
  where a.organisation_id = p_organisation_id and a.run_id = p_run_id
    and a.id = any (p_anomaly_ids) and a.acknowledged_at is null;
  get diagnostics v_count = row_count;
  if v_count > 0 then
    perform private.log_audit_impl(
      p_organisation_id, 'payroll.anomalies_acknowledged', 'payroll_runs', p_run_id, null,
      jsonb_build_object(
        'count', v_count, 'anomaly_ids', to_jsonb(p_anomaly_ids), 'batch', true,
        'noted', v_note is not null
      ),
      v_note
    );
  end if;
  return v_count;
end;
$$;

revoke all on function private.acknowledge_payroll_anomaly_batch(uuid, uuid, uuid[], text) from public, anon;
grant execute on function private.acknowledge_payroll_anomaly_batch(uuid, uuid, uuid[], text) to authenticated;

create function public.acknowledge_payroll_anomaly_batch(
  p_organisation_id uuid,
  p_run_id uuid,
  p_anomaly_ids uuid[],
  p_note text default null
)
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.acknowledge_payroll_anomaly_batch(p_organisation_id, p_run_id, p_anomaly_ids, p_note)
$$;

revoke all on function public.acknowledge_payroll_anomaly_batch(uuid, uuid, uuid[], text) from public, anon;
grant execute on function public.acknowledge_payroll_anomaly_batch(uuid, uuid, uuid[], text) to authenticated;
