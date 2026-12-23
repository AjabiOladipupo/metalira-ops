-- Slice 12.8 (docs/PHASE_12.md "What 12.8 built"): the end of wave 1.
--   1. 12.4's warning before an undo looks at each pay cycle on its own.
--   2. The wave's security check: M1 nobody sets their own rotation, L1 the activity log keeps who is
--      paid by their usual days from admins, L2 two more events only their own change writes.
--   3. The wave's money check: late unpaid leave of a cycle a missed-worker or final-pay run paid is
--      taken back, and the worker's pay estimate follows what was settled outside.
--   4. A note on 20270110130000's private.timesheet_asker_mark, from its review.

-- ---------------------------------------------------------------------------------------------
-- 1. The warning before an undo
-- ---------------------------------------------------------------------------------------------

-- Undoing a record that somebody was
-- paid outside Metalira warns when nobody could approve the run after it. The warning looked at every
-- cycle at once, so it stayed quiet when another of them was blocked already. Each cycle is now
-- compared with itself. Nothing else in the function changes.

-- Whether somebody could approve, for this pay cycle first, then each cycle the record belongs to.
create function private.pay_change_approvers(
  p_organisation_id uuid, p_worker_id uuid, p_this date, p_cycles date[]
)
returns boolean[]
language sql
stable
security definer
set search_path = ''
as $$
  select array[private.pay_change_leaves_approver(p_organisation_id, p_this, null)] || array(
    select private.pay_change_leaves_approver(p_organisation_id, c.start, p_worker_id)
    from unnest(p_cycles) with ordinality c(start, n)
    order by c.n
  )
$$;

revoke all on function private.pay_change_approvers(uuid, uuid, date, date[])
  from public, anon, authenticated;

-- As 20261231110000_pay_exclusions, but for the lines marked 12.8.
create or replace function private.settle_worker_pay(
  p_organisation_id uuid, p_worker_id uuid, p_run_id uuid, p_days date[], p_undoes uuid,
  p_reason text, p_dry_run boolean, p_no_approver_known boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_reason text;
  v_days date[];
  v_start date;
  v_end date;
  v_draft uuid;
  v_this date;
  v_cycles date[];
  v_approver boolean;
  v_before boolean[];
  v_after boolean[];
  v_id uuid;
begin
  select c.by_user, c.reason into v_uid, v_reason
  from private.pay_change_start(p_organisation_id, p_worker_id, p_reason) c;
  if num_nonnulls(p_run_id, p_days, p_undoes) <> 1 then
    raise exception 'Choose the owed days, the pay cycle or the record to undo.' using errcode = '22023';
  end if;
  perform 1 from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.kind in ('regular', 'off_cycle')
    and r.status in ('draft', 'review') and r.discarded_at is null
  order by r.id
  for update;
  if exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular' and r.status = 'review'
      and r.discarded_at is null
  ) then
    raise exception 'A payroll run is waiting for approval. Do this once it''s approved or returned to HR.'
      using errcode = 'MLNP3';
  end if;
  if p_days is not null then
    select array_agg(distinct d order by d) into v_days from unnest(p_days) d where d is not null;
    select r.id into v_draft from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular' and r.status = 'draft'
      and r.discarded_at is null
    order by r.period_start desc limit 1;
    if v_days is null or cardinality(v_days) > 1000 or not v_days <@ coalesce((
      select array_agg(o.d)
      from private.pay_owed_days(p_organisation_id, p_worker_id, (
        select max(r.period_end) + 1 from public.payroll_runs r
        where r.organisation_id = p_organisation_id and r.kind = 'regular'
          and r.status in ('approved', 'released')
      ), v_draft) o(d)
    ), '{}') or not exists (
      select 1 from public.worker_pay_exclusions e
      where e.organisation_id = p_organisation_id and e.worker_id = p_worker_id
    ) then
      raise exception 'Those days aren''t owed here any more. Reload the page.' using errcode = 'MLNP8';
    end if;
  elsif p_run_id is not null then
    select m.period_start, m.period_end into v_start, v_end
    from private.pay_missed_cycles(p_organisation_id, p_worker_id, null, null) m
    where m.run_id = p_run_id;
    if v_start is null then
      raise exception 'That pay cycle isn''t waiting to be paid here. Reload the page.'
        using errcode = 'MLNP8';
    end if;
    if exists (
      select 1
      from public.payroll_run_workers x
      join public.payroll_runs r on r.organisation_id = x.organisation_id and r.id = x.run_id
      where x.organisation_id = p_organisation_id and x.worker_id = p_worker_id
        and r.off_cycle_reason in ('final_pay', 'missed_worker') and r.period_start = v_start
        and r.discarded_at is null and r.status <> 'reversed'
    ) then
      raise exception 'A missed-worker or final-pay run for that pay cycle already holds them. Discard it first.'
        using errcode = 'MLNP5';
    end if;
  elsif not exists (
    select 1 from public.worker_pay_settlements t
    where t.organisation_id = p_organisation_id and t.worker_id = p_worker_id and t.id = p_undoes
      and t.undoes is null
      and not exists (
        select 1 from public.worker_pay_settlements u
        where u.organisation_id = p_organisation_id and u.undoes = t.id
      )
  ) then
    raise exception 'That record was already undone, or isn''t theirs. Reload the page.'
      using errcode = 'MLNP8';
  end if;

  select p.period_start into v_this
  from private.payroll_period_for(p_organisation_id, private.org_today(p_organisation_id)) p;
  -- Undoing: the cycles the record belongs to, whose runs can pay them again.
  select coalesce(array_agg(distinct p.period_start), '{}') into v_cycles
  from public.worker_pay_settlements k
  left join public.payroll_runs r on r.organisation_id = k.organisation_id and r.id = k.run_id
  cross join lateral unnest(coalesce(k.days, array[r.period_start])) d(day)
  cross join lateral private.payroll_period_for(p_organisation_id, d.day) p
  where k.organisation_id = p_organisation_id and k.id = p_undoes;
  -- 12.8: each cycle is compared with itself, before and after. Until then, one cycle nobody could
  -- approve already kept the warning quiet about another this undo would block.
  v_before := private.pay_change_approvers(p_organisation_id, p_worker_id, v_this, v_cycles);
  begin
    insert into public.worker_pay_settlements (
      organisation_id, worker_id, run_id, days, undoes, reason, created_by
    )
    values (p_organisation_id, p_worker_id, p_run_id, v_days, p_undoes, v_reason, v_uid);
    v_after := private.pay_change_approvers(p_organisation_id, p_worker_id, v_this, v_cycles);
    raise exception 'tried' using errcode = 'NPTRY';
  exception when sqlstate 'NPTRY' then null;
  end;
  v_approver := not exists (
    select 1 from unnest(v_before, v_after) c(could, can) where c.could and not c.can
  );
  if not coalesce(p_dry_run, false) then
    if not v_approver and not coalesce(p_no_approver_known, false) then
      raise exception 'After this, nobody could approve payroll: everyone who can has changed who it pays. Tick that you know, or ask someone who doesn''t approve payroll to make the change.'
        using errcode = 'MLNPA';
    end if;
    insert into public.worker_pay_settlements (
      organisation_id, worker_id, run_id, days, undoes, reason, created_by
    )
    values (p_organisation_id, p_worker_id, p_run_id, v_days, p_undoes, v_reason, v_uid)
    returning id into v_id;
    update public.payroll_runs r set needs_recalculation = true
    where r.organisation_id = p_organisation_id and r.status = 'draft'
      and r.discarded_at is null and not r.needs_recalculation
      and (r.kind = 'regular' or (
        private.pay_run_whole_cycle(p_organisation_id, r.id) and exists (
          select 1 from public.payroll_run_workers x
          where x.organisation_id = p_organisation_id and x.run_id = r.id
            and x.worker_id = p_worker_id
        )
      ));
    perform private.log_audit_impl(
      p_organisation_id,
      case when p_undoes is null then 'payroll.settlement_recorded'
        else 'payroll.settlement_undone' end,
      'worker_pay_settlements', v_id, null,
      jsonb_build_object('worker_id', p_worker_id, 'run_id', p_run_id, 'days', to_jsonb(v_days),
        'undoes', p_undoes),
      v_reason
    );
  end if;
  return jsonb_build_object('id', v_id, 'start', v_start, 'end', v_end, 'days', cardinality(v_days),
    'no_approver', not v_approver);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. The wave's security check
-- ---------------------------------------------------------------------------------------------

-- M1. As 20261205223000_rotations, but for the lines marked 12.8.
create or replace function private.worker_rotations_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := coalesce(new.organisation_id, old.organisation_id);
  v_today date := private.org_today(coalesce(new.organisation_id, old.organisation_id));
  v_cycle text;
  v_archived timestamptz;
  v_worker record;
  v_post uuid;
  v_bad boolean;
begin
  if auth.uid() is not null and not private.has_role(v_org, array['owner', 'admin', 'ops_manager'])
  then
    raise exception 'Your role can''t change rotations.' using errcode = '42501';
  end if;
  -- 12.8 (M1): since 12.10 a rotation can say which days of unpaid leave are taken off pay.
  perform private.assert_not_own_pay(array[coalesce(new.worker_id, old.worker_id)]);

  if tg_op = 'DELETE' then
    if old.effective_from <= v_today then
      raise exception 'This rotation has started and can''t be removed. Stop it instead.'
        using errcode = 'MLRT1';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if auth.uid() is not null and new.effective_from <= v_today then
      raise exception 'A rotation starts from tomorrow at the earliest.' using errcode = 'MLRT2';
    end if;
    select p.cycle, p.archived_at into v_cycle, v_archived
    from public.rotation_patterns p
    where p.organisation_id = v_org and p.id = new.pattern_id;
    if not found or v_archived is not null then
      raise exception 'Choose one of the company''s rotation patterns.' using errcode = 'MLRT3';
    end if;
    -- A pattern with days and nights needs both posts; a nights-only pattern's N days are on
    -- post_id (the night post is left out).
    if position('N' in v_cycle) > 0 and position('D' in v_cycle) > 0 and new.night_post_id is null
    then
      raise exception 'This pattern has days and nights: choose the night post too.'
        using errcode = 'MLRT4';
    end if;
    if not (position('N' in v_cycle) > 0 and position('D' in v_cycle) > 0)
      and new.night_post_id is not null then
      raise exception 'Choose one post for this pattern.' using errcode = 'MLRT4';
    end if;
    foreach v_post in array array[new.post_id, new.night_post_id] loop
      continue when v_post is null;
      select not (
        s.status = 'active' and not s.is_placeholder and s.kind = 'client'
        and (p.closed_on is null or p.closed_on >= new.effective_from)
      ) into v_bad
      from public.posts p
      join public.sites s on s.organisation_id = p.organisation_id and s.id = p.site_id
      where p.organisation_id = v_org and p.id = v_post;
      if v_bad is null or v_bad then
        raise exception 'Choose an open post at one of your clients'' active sites.'
          using errcode = 'MLRT5';
      end if;
    end loop;
    select w.status, w.end_date into v_worker
    from public.workers w where w.organisation_id = v_org and w.id = new.worker_id;
    if not found or v_worker.status = 'ended'
      or (v_worker.end_date is not null and v_worker.end_date < new.effective_from) then
      raise exception 'This employee has left by then.' using errcode = 'MLRT6';
    end if;
    return new;
  end if;

  if (
    new.id, new.organisation_id, new.worker_id, new.pattern_id, new.post_id, new.night_post_id,
    new.anchor_date, new.effective_from, new.created_at, new.created_by
  ) is distinct from (
    old.id, old.organisation_id, old.worker_id, old.pattern_id, old.post_id, old.night_post_id,
    old.anchor_date, old.effective_from, old.created_at, old.created_by
  ) then
    raise exception 'A rotation is never edited. Set a new one from a date instead.'
      using errcode = 'MLRT1';
  end if;
  if new.effective_to is distinct from old.effective_to then
    if old.effective_to is not null and old.effective_to < v_today then
      raise exception 'This rotation has ended and can''t change.' using errcode = 'MLRT1';
    end if;
    if new.effective_to is null or new.effective_to < v_today then
      raise exception 'A rotation stops from today at the earliest.' using errcode = 'MLRT2';
    end if;
    -- A closed version only ever closes earlier: it is never reopened or extended.
    if old.effective_to is not null and new.effective_to > old.effective_to then
      raise exception 'A stopped rotation is never extended. Set a new one from a date instead.'
        using errcode = 'MLRT1';
    end if;
  end if;
  return new;
end;
$$;

-- L1. The policy as it is, with one more thing an admin doesn't read: who is paid by their usual days
-- instead of the rota (12.7). Owners and super admins still do.
do $$
declare
  v_was text;
  v_from constant text := $q$ARRAY['pay_rates'::text, 'tax_rule_sets'::text]$q$;
  v_to constant text := $q$ARRAY['pay_rates'::text, 'tax_rule_sets'::text, 'rota_pay_exceptions'::text]$q$;
begin
  select pg_get_expr(p.polqual, p.polrelid) into v_was from pg_policy p
  where p.polrelid = 'public.audit_log'::regclass and p.polname = 'audit_log_select';
  if v_was is null or (length(v_was) - length(replace(v_was, v_from, ''))) <> length(v_from) then
    raise exception 'Expected the policy audit_log_select';
  end if;
  execute format('alter policy audit_log_select on public.audit_log using (%s)',
    replace(v_was, v_from, v_to));
end;
$$;

-- L2. As it is, with 12.0's and 12.5's own events kept for their own change.
create or replace function public.log_audit(
  p_organisation_id uuid,
  p_action text,
  p_entity text,
  p_entity_id uuid default null,
  p_before jsonb default null,
  p_after jsonb default null,
  p_reason text default null
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_action in (
    'payroll.bank_file_downloaded', 'payroll.supplementary_file_downloaded',
    'payroll.instalment_not_carried', 'payroll.results_saved', 'payroll.run_created',
    'payroll.run_submitted', 'payroll.adjustment_added', 'payroll.adjustment_removed',
    'payroll.anomalies_acknowledged', 'payroll.instalment_carried', 'worker_auth.locked',
    'people.bank_details_single_approver',
    -- Slice 5.10.
    'payroll.rent_declared_set'
  )
  -- Slice U.4: only the self-onboarding functions write these.
  or p_action like 'onboarding.%'
  -- FP.3: only the bank account triggers write these.
  or p_action like 'billing.bank\_account\_solo\_change%'
  or p_action like 'billing.bank\_account\_new\_approver\_hold%'
  -- 12.4: only the change itself writes who a run left out, or was paid or settled outside.
  or p_action = 'payroll.run_left_out'
  or p_action like 'payroll.exclusion\_%'
  or p_action like 'payroll.settlement\_%'
  -- 12.10
  or p_action like 'payroll.leave\_days\_%'
  -- 12.7, and 12.9's own; 12.0's and 12.5's (12.8, L2)
  or p_action in (
    'office_pay_rule.set', 'rota_pay_exception.set', 'attendance.set',
    'company.sections_changed', 'company.words_changed'
  ) then
    raise exception 'That audit event is written only by the change it records.'
      using errcode = '42501';
  end if;
  return private.log_audit_impl(
    p_organisation_id, p_action, p_entity, p_entity_id, p_before, p_after, p_reason
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. The wave's money check
-- ---------------------------------------------------------------------------------------------

-- M. Unpaid leave approved after a missed-worker or final-pay run paid its cycle is taken back by the next
-- run, as it always was after a regular run. Leave such a payslip itself took stays frozen, as before
-- (private.leave_requests_freeze_paid): only leave a regular run took is ever refunded.
-- L. The worker's pay estimate says nothing is paid here for a cycle marked settled outside.
-- Each function below changes by one named line at a time, so the 12.4, 12.7, 12.9 and 12.10 lines stay.

-- Whether a posted run is the one that paid someone its cycle (as private.cycle_approved_at reads it):
-- the regular run, or the final-pay or missed-worker run that paid them instead.
create function private.pay_run_paid_cycle(
  p_organisation_id uuid, p_worker_id uuid, p_run_id uuid, p_period_start date
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(p_run_id = (
    select a.id
    from public.payroll_runs a
    join public.payslips x on x.organisation_id = a.organisation_id and x.run_id = a.id
    where a.organisation_id = p_organisation_id and x.worker_id = p_worker_id
      and a.period_start = p_period_start and a.status in ('approved', 'released')
      and (a.kind = 'regular'
        or (a.kind = 'off_cycle' and a.off_cycle_reason in ('final_pay', 'missed_worker')))
    order by a.approved_at desc nulls last, a.id desc
    limit 1
  ), false)
$$;

revoke all on function private.pay_run_paid_cycle(uuid, uuid, uuid, date)
  from public, anon, authenticated;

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
declare
  v_late constant regprocedure :=
    'private.payroll_leave_corrections(uuid, date, uuid[], uuid)'::regprocedure;
  v_cycles constant regprocedure :=
    'private.leave_paid_cycles(uuid, date, date, uuid[], uuid)'::regprocedure;
  v_days constant regprocedure := 'private.leave_answer_days(uuid, uuid)'::regprocedure;
  v_listed constant regprocedure := 'private.payroll_leave_days(uuid, uuid)'::regprocedure;
  v_answer constant regprocedure :=
    'private.answer_leave_days(uuid, uuid, date[], date[], text, boolean, boolean, uuid)'::regprocedure;
  v_estimate constant regprocedure := 'private.my_pay_estimate_inputs(uuid)'::regprocedure;
begin
  -- Late leave. The run that paid the cycle, whichever kind; what that run took itself is left out
  -- just below, as for a regular run (private.payroll_source_paid). After a missed-worker or final-pay
  -- run only days they were employed count: leave after a leaver's last day has nothing to take back.
  -- pay_date is said only for those runs, so what a regular run reads (and its hash) stays the same.
  perform private.patch_once(v_late, 'r.approved_at, p_run_id
      ) as item', 'r.approved_at, p_run_id
      ) || case when r.kind = ''off_cycle'' -- 12.8
        then jsonb_build_object(''pay_date'', r.pay_date) else ''{}''::jsonb end as item');
  perform private.patch_once(v_late, '        and r.kind = ''regular''
', '        and (r.kind = ''regular'' or (r.kind = ''off_cycle'' -- 12.8
          and r.off_cycle_reason in (''final_pay'', ''missed_worker'')
          and exists (
            select 1 from public.workers w
            where w.organisation_id = q.organisation_id and w.id = q.worker_id
              and greatest(q.start_date, r.period_start, w.start_date)
                <= least(q.end_date, r.period_end, w.end_date)
          )))
');
  perform private.patch_once(v_late, '      and (lp.request_id is null or lp.pay_percent < 100 or lp.pay_below_service)
', '      and (lp.request_id is null or lp.pay_percent < 100 or lp.pay_below_service)
      and private.pay_run_paid_cycle(p_organisation_id, q.worker_id, r.id, r.period_start) -- 12.8
');
  perform private.patch_once(v_cycles, 'and r.kind = ''regular''
', '
      and (r.kind = ''regular'' -- 12.8
        or (r.kind = ''off_cycle'' and r.off_cycle_reason in (''final_pay'', ''missed_worker'')))
');
  perform private.patch_once(v_cycles, '      and q.start_date < p_start and q.end_date >= p_from
', '      and q.start_date < p_start and q.end_date >= p_from
      and private.pay_run_paid_cycle(p_organisation_id, q.worker_id, r.id, r.period_start) -- 12.8
');
  -- And its days with no shift can be answered, and are listed on the run that settles them.
  perform private.patch_once(v_days, 'case when p.kind = ''regular'' and q.decided_at',
    'case when /* 12.8: either kind */ q.decided_at');
  perform private.patch_once(v_listed, 'and r.kind = ''regular''
              and r.status in (''approved'', ''released'') and r.approved_at < q.decided_at',
    'and (r.kind = ''regular'' -- 12.8
                or (r.kind = ''off_cycle'' and r.off_cycle_reason in (''final_pay'', ''missed_worker'')))
              and r.status in (''approved'', ''released'') and r.approved_at < q.decided_at');
  perform private.patch_once(v_answer, 'on r.organisation_id = q.organisation_id and r.kind = ''regular''
',
    'on r.organisation_id = q.organisation_id
              and private.pay_run_paid_cycle(p_organisation_id, v_worker, r.id, r.period_start) -- 12.8
');

  -- The pay estimate: no run pays someone a cycle that is, or has a day, marked settled outside (MLNP9).
  perform private.patch_once(v_estimate,
    '    and not private.pay_excluded(p_organisation_id, v_worker.id, v_prev_start)
', '    and not private.pay_excluded(p_organisation_id, v_worker.id, v_prev_start)
    and not private.pay_settled_in(p_organisation_id, v_worker.id, v_prev_start, v_prev_end) -- 12.8
');
  perform private.patch_once(v_estimate,
    '  elsif private.pay_excluded(p_organisation_id, v_worker.id, v_start) then
', '  elsif private.pay_excluded(p_organisation_id, v_worker.id, v_start)
    or private.pay_settled_in(p_organisation_id, v_worker.id, v_start, v_end) then -- 12.8
');

end;
$patch$;

drop function private.patch_once(regprocedure, text, text);

-- ---------------------------------------------------------------------------------------------
-- 4. A note for whoever changes who may decide a timesheet day
-- ---------------------------------------------------------------------------------------------

comment on function private.timesheet_asker_mark(uuid) is
  'Changes when anything private.timesheet_asked reads about the person changes. Change with has_role, my_reportee_ids and member_area_hidden, and the helpers they read: if one reads another table, this must watch it (tests/rls/timesheet-bulk-speed.test.ts holds their text).';
