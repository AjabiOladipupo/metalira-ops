-- Slice 12.8: a bug of 12.4 (docs/PHASE_12.md "What 12.8 built"). Undoing a record that somebody was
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
