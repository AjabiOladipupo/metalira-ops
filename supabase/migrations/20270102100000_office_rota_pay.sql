-- Slice 12.7 (docs/PHASE_12.md): rotas at the company's own premises can decide paid working days.
--
-- Owner decision 7 of HO.2 (3 Dec 2026) made office pay follow the usual days whatever the rota
-- says. The owner chose (18 Dec 2026, option A) a switch on each of the company's own premises,
-- from the first day of a pay cycle, off until someone turns it on. While it is on, a day there
-- counts exactly as a day at a client's site does: a shift is a working day, no shift is an off
-- day up to the person's last shift there, and the usual days stand in after it.
--
-- What never changes: a full month's salary; public holidays, overtime, daily and hourly pay; the
-- rotation deduction (it stays off at the company's own premises, clause or no clause); someone
-- who doesn't clock in (12.9) is paid on their usual days; someone paid outside Metalira (12.4)
-- isn't paid here. A missed shift is flagged and never deducted.
--
-- 1. office_pay_rules: dated versions, insert-only (MLOR1), written by set_office_pay_rule only.
-- 2. office_rota_ranges, office_rota_days, on_usual_office_day: which days follow the rota.
-- 3. set_office_pay_rule (owner, super admin, HR with Payroll shown; never through Lira, MLOR0;
--    never on one's own pay, MLOR5), and office_rota_what_if for the cost preview.
-- 4. The payroll read gains `rota_days` on the people it touches, and only then, so every other
--    run keeps its inputs and its hash; its week counts leave out office days on the usual days
--    only. The approval refuses when a rule was set, or someone moved, after the figures were
--    read; whoever set the rule counts as someone who changed the first run it decides.
--
-- Refusals: MLOR0 through Lira; MLOR1 the history is kept; MLOR2 the place or date isn't usable;
-- MLOR3 a payroll run is in the way; MLOR4 nothing would change; MLOR5 one's own pay; MLOR6 nobody
-- could approve payroll afterwards.

-- ---------------------------------------------------------------------------------------------
-- 1. office_pay_rules
-- ---------------------------------------------------------------------------------------------

create table public.office_pay_rules (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  site_id uuid not null,
  -- Of two versions for one place, the higher is newer.
  version integer not null constraint office_pay_rules_version check (version >= 1),
  follows text not null constraint office_pay_rules_follows check (follows in ('usual', 'rota')),
  effective_from date not null
    constraint office_pay_rules_from check (effective_from between '2000-01-01' and '2100-12-31'),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint office_pay_rules_organisation_id_id_key unique (organisation_id, id),
  constraint office_pay_rules_version_key unique (organisation_id, site_id, version),
  constraint office_pay_rules_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id)
);

comment on table public.office_pay_rules is
  'How working days count for pay at one of the company''s own premises: the usual days or the rota, from a pay cycle''s first day (slice 12.7). Insert-only versions: the newest from a date on or before a day holds that day; none means the usual days.';

create function private.office_pay_rules_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'How working days count is kept as it was written. Add a change instead.'
      using errcode = 'MLOR1';
  end if;
  if not exists (
    select 1 from public.sites s
    where s.organisation_id = new.organisation_id and s.id = new.site_id and s.kind = 'office'
  ) then
    raise exception 'Only your own premises have this setting.' using errcode = 'MLOR2';
  end if;
  new.created_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function private.office_pay_rules_guard() from public, anon, authenticated;

create trigger office_pay_rules_stamp before insert or update on public.office_pay_rules
  for each row execute function private.office_pay_rules_guard();
create trigger office_pay_rules_guard before delete on public.office_pay_rules
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.office_pay_rules_guard();
create trigger office_pay_rules_no_truncate before truncate on public.office_pay_rules
  for each statement execute function private.append_only_no_truncate();
alter table public.office_pay_rules enable always trigger office_pay_rules_stamp;
alter table public.office_pay_rules enable always trigger office_pay_rules_guard;
alter table public.office_pay_rules enable always trigger office_pay_rules_no_truncate;

alter table public.office_pay_rules enable row level security;
create policy office_pay_rules_select on public.office_pay_rules
  for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'finance', 'ops_manager'])
  ));
create policy office_pay_rules_area on public.office_pay_rules as restrictive
  for select to authenticated
  using (organisation_id not in (
    select private.hidden_all_area_org_ids(array['payroll', 'settings'])
  ));
revoke all on table public.office_pay_rules from anon, authenticated, service_role;
grant select on table public.office_pay_rules to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('office_pay_rules', '{payroll,settings}', '{payroll}', null, false, null);

create trigger office_pay_rules_area_ins after insert on public.office_pay_rules
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger office_pay_rules_area_upd after update on public.office_pay_rules
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger office_pay_rules_area_del after delete on public.office_pay_rules
  referencing old table as old_rows
  for each statement when (not private.deleting_company())
  execute function private.area_write_guard();
alter table public.office_pay_rules enable always trigger office_pay_rules_area_ins;
alter table public.office_pay_rules enable always trigger office_pay_rules_area_upd;
alter table public.office_pay_rules enable always trigger office_pay_rules_area_del;

-- ---------------------------------------------------------------------------------------------
-- 2. Which days follow the rota
-- ---------------------------------------------------------------------------------------------

-- Each place's days on the rota (the rest are on the usual days).
create function private.office_rota_ranges(p_organisation_id uuid)
returns table (site_id uuid, from_date date, to_date date)
language sql
stable
security definer
set search_path = ''
as $$
  with changes as (
    select distinct r.site_id, r.effective_from
    from public.office_pay_rules r
    where r.organisation_id = p_organisation_id
  ),
  held as (
    select c.site_id, c.effective_from as f,
      lead(c.effective_from) over (partition by c.site_id order by c.effective_from) - 1 as t,
      (
        select r.follows from public.office_pay_rules r
        where r.organisation_id = p_organisation_id and r.site_id = c.site_id
          and r.effective_from <= c.effective_from
        order by r.version desc
        limit 1
      ) as follows
    from changes c
  )
  select h.site_id, h.f, coalesce(h.t, date '2100-12-31') from held h where h.follows = 'rota'
$$;

revoke all on function private.office_rota_ranges(uuid) from public, anon, authenticated;

-- The people mapped to such a place between two dates, with their last shift there (up to p_to).
-- p_site asks for one place as if it followed the rota the whole time.
create function private.office_rota_days(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_to date, p_site uuid default null
)
returns table (worker_id uuid, site_id uuid, from_date date, to_date date, last_rostered date)
language sql
stable
security definer
set search_path = ''
as $$
  with rota as materialized (
    select r.site_id, r.from_date, r.to_date
    from private.office_rota_ranges(p_organisation_id) r
    where p_site is null
    union all
    select p_site, p_from, p_to where p_site is not null
  ),
  days as materialized (
    select wa.worker_id, wa.site_id,
      greatest(wa.effective_from, r.from_date, p_from) as f,
      least(coalesce(wa.effective_to, p_to), r.to_date, p_to) as t
    from public.worker_assignments wa
    join rota r on r.site_id = wa.site_id
    join public.sites s on s.organisation_id = wa.organisation_id and s.id = wa.site_id
    where wa.organisation_id = p_organisation_id and wa.worker_id = any (p_worker_ids)
      and s.kind = 'office'
  ),
  -- 12.9: a day someone doesn't clock in never carries the rota further.
  off as materialized (
    select x.* from private.attendance_pay_off_ranges(
      p_organisation_id, (select array_agg(distinct d.worker_id) from days d where d.f <= d.t),
      p_from, '2100-12-31'
    ) x
  )
  select d.worker_id, d.site_id, d.f, d.t, (
    -- Null when they were never on it: least() alone would skip the null and answer p_to.
    select case when max(a.shift_date) > p_to then p_to else max(a.shift_date) end
    from public.shift_assignments a
    where a.organisation_id = p_organisation_id and a.worker_id = d.worker_id
      and (a.status = 'assigned' or a.removed_reason = 'on_leave')
      and exists (
        select 1 from public.worker_assignments m
        where m.organisation_id = p_organisation_id and m.worker_id = d.worker_id
          and m.site_id = d.site_id and m.effective_from <= a.shift_date
          and (m.effective_to is null or m.effective_to >= a.shift_date)
      )
      and not exists (
        select 1 from off o
        where o.worker_id = d.worker_id and a.shift_date between o.from_date and o.to_date
      )
  )
  from days d
  where d.f <= d.t
$$;

revoke all on function private.office_rota_days(uuid, uuid[], date, date, uuid)
  from public, anon, authenticated;

-- An office day counted on the usual days: its shifts never make off-day work (HO.2, decision 7).
create function private.on_usual_office_day(p_organisation_id uuid, p_worker_id uuid, p_date date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.on_office_day(p_organisation_id, p_worker_id, p_date)
    and not exists (
      select 1
      from private.office_rota_ranges(p_organisation_id) r
      join public.worker_assignments wa
        on wa.organisation_id = p_organisation_id and wa.site_id = r.site_id
      where wa.worker_id = p_worker_id and p_date between r.from_date and r.to_date
        and wa.effective_from <= p_date and (wa.effective_to is null or wa.effective_to >= p_date)
    )
$$;

revoke all on function private.on_usual_office_day(uuid, uuid, date)
  from public, anon, authenticated;

create function private.office_rota_json(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_to date, p_site uuid default null
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(w.worker_id, jsonb_build_object('rota_days', w.days)), '{}')
  from (
    select d.worker_id,
      jsonb_agg(
        jsonb_build_object(
          'site_id', d.site_id, 'from', d.from_date, 'to', d.to_date,
          'last_rostered', d.last_rostered
        ) order by d.from_date, d.site_id
      ) as days
    from private.office_rota_days(p_organisation_id, p_worker_ids, p_from, p_to, p_site) d
    group by d.worker_id
  ) w
$$;

revoke all on function private.office_rota_json(uuid, uuid[], date, date, uuid)
  from public, anon, authenticated;

-- Whoever set a rule this run is the first to follow (12.4's rule for who a run pays): the
-- versions holding any day of it, for a place where someone in the cycle is based, that no run
-- approved since they were written already followed.
create function private.office_pay_authors(
  p_organisation_id uuid, p_run_id uuid, p_start date, p_end date, p_approved_at timestamptz
)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select distinct o.created_by
  from public.office_pay_rules o
  where o.organisation_id = p_organisation_id and o.effective_from <= p_end
    and (p_approved_at is null or o.created_at <= p_approved_at)
    and not exists (
      select 1 from public.office_pay_rules n
      where n.organisation_id = p_organisation_id and n.site_id = o.site_id
        and n.version > o.version
        and n.effective_from <= greatest(o.effective_from, p_start)
        and (p_approved_at is null or n.created_at <= p_approved_at)
    )
    and not exists (
      select 1 from public.payroll_runs a
      where a.organisation_id = p_organisation_id and a.kind = 'regular'
        and a.status in ('approved', 'released') and a.id is distinct from p_run_id
        and a.period_end >= o.effective_from and a.approved_at > o.created_at
        and (p_approved_at is null or a.approved_at < p_approved_at)
    )
    and exists (
      select 1
      from public.worker_assignments wa
      join public.workers w on w.organisation_id = wa.organisation_id and w.id = wa.worker_id
      where wa.organisation_id = p_organisation_id and wa.site_id = o.site_id
        and wa.effective_from <= p_end
        and (wa.effective_to is null or wa.effective_to >= greatest(o.effective_from, p_start))
        and w.start_date <= p_end and (w.end_date is null or w.end_date >= p_start)
    )
$$;

revoke all on function private.office_pay_authors(uuid, uuid, date, date, timestamptz)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Setting it
-- ---------------------------------------------------------------------------------------------

create function private.set_office_pay_rule(
  p_organisation_id uuid, p_site_id uuid, p_follows text, p_effective_from date,
  p_dry_run boolean, p_no_approver_known boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_site public.sites%rowtype;
  v_start date;
  v_this date;
  v_last date;
  v_before text;
  v_version integer;
  v_id uuid;
  v_approver boolean;
  v_people integer;
  v_unrostered integer;
  v_cancels jsonb;
begin
  if private.from_lira_card() then
    raise exception 'How working days count for pay is set on the office''s page, not through Lira.'
      using errcode = 'MLOR0';
  end if;
  v_uid := private.require_payroll_preparer(p_organisation_id);
  if p_follows is null or p_follows not in ('usual', 'rota') or p_effective_from is null then
    raise exception 'Choose the usual days or the rota, and the pay cycle.' using errcode = '22023';
  end if;
  -- One change to a company's payroll at a time, with the runs it could reach held still.
  perform pg_advisory_xact_lock(hashtextextended('payroll_runs:' || p_organisation_id::text, 0));
  select s.* into v_site from public.sites s
  where s.organisation_id = p_organisation_id and s.id = p_site_id
  for share;
  if v_site.id is null or v_site.kind <> 'office' or v_site.status <> 'active' then
    raise exception 'Choose one of your own premises that is still in use.' using errcode = 'MLOR2';
  end if;
  if p_follows = 'rota' and not private.org_shifts_enabled(p_organisation_id) then
    raise exception 'Shifts are switched off for the company, so there is no rota to follow.'
      using errcode = 'MLOR2';
  end if;
  select p.period_start into v_start
  from private.payroll_period_for(p_organisation_id, p_effective_from) p;
  select p.period_start into v_this
  from private.payroll_period_for(p_organisation_id, private.org_today(p_organisation_id)) p;
  v_last := (v_this + interval '1 year')::date;
  if v_start is distinct from p_effective_from or p_effective_from not between v_this and v_last then
    raise exception 'Choose a pay cycle by its first day: this one, or one up to a year ahead.'
      using errcode = 'MLOR2';
  end if;

  perform 1 from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.kind in ('regular', 'off_cycle')
    and r.period_end >= p_effective_from and r.status in ('draft', 'review')
    and r.discarded_at is null
  order by r.id
  for update;

  v_before := coalesce((
    select r.follows from public.office_pay_rules r
    where r.organisation_id = p_organisation_id and r.site_id = p_site_id
      and r.effective_from <= p_effective_from
    order by r.version desc
    limit 1
  ), 'usual');
  -- Later changes already planned for this place that this one overrides.
  select coalesce(jsonb_agg(
    jsonb_build_object('follows', r.follows, 'from', r.effective_from) order by r.effective_from
  ), '[]') into v_cancels
  from public.office_pay_rules r
  where r.organisation_id = p_organisation_id and r.site_id = p_site_id
    and r.effective_from > p_effective_from and r.follows <> p_follows
    and not exists (
      select 1 from public.office_pay_rules n
      where n.organisation_id = p_organisation_id and n.site_id = p_site_id
        and n.version > r.version and n.effective_from <= r.effective_from
    );
  if v_before = p_follows and v_cancels = '[]' then
    raise exception 'That is already how working days count here from that date.'
      using errcode = 'MLOR4';
  end if;

  -- Never one's own pay (MC.1): someone based here now or later asks somebody else.
  if exists (
    select 1 from public.worker_assignments wa
    where wa.organisation_id = p_organisation_id and wa.site_id = p_site_id
      and wa.worker_id in (select private.my_identity_worker_ids())
      and (wa.effective_to is null or wa.effective_to >= p_effective_from)
  ) then
    raise exception 'You are based here, so this could change your own pay. Someone else must set it.'
      using errcode = 'MLOR5';
  end if;

  -- A cycle whose pay is already with an approver, approved or released keeps the rule it was
  -- worked out on.
  if exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.discarded_at is null
      and r.period_end >= p_effective_from and r.status in ('review', 'approved', 'released')
      and (r.kind = 'regular' or (
        r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')
        and exists (
          select 1
          from public.payroll_run_workers x
          join public.worker_assignments wa
            on wa.organisation_id = x.organisation_id and wa.worker_id = x.worker_id
          where x.organisation_id = p_organisation_id and x.run_id = r.id
            and wa.site_id = p_site_id and wa.effective_from <= r.period_end
            and (wa.effective_to is null or wa.effective_to >= p_effective_from)
        )
      ))
  ) then
    raise exception 'The payroll run for that pay cycle, or a later one, is already submitted, approved or released. Choose a later pay cycle.'
      using errcode = 'MLOR3';
  end if;

  select count(*)::integer, count(*) filter (where not exists (
    select 1 from public.shift_assignments a
    where a.organisation_id = p_organisation_id and a.worker_id = b.id
      and a.status = 'assigned' and a.shift_date >= p_effective_from
  ))::integer
  into v_people, v_unrostered
  from (
    select distinct w.id
    from public.worker_assignments wa
    join public.workers w on w.organisation_id = wa.organisation_id and w.id = wa.worker_id
    where wa.organisation_id = p_organisation_id and wa.site_id = p_site_id
      and (wa.effective_to is null or wa.effective_to >= p_effective_from)
      and (w.end_date is null or w.end_date >= p_effective_from)
  ) b;

  select coalesce(max(r.version), 0) + 1 into v_version
  from public.office_pay_rules r
  where r.organisation_id = p_organisation_id and r.site_id = p_site_id;
  -- Whether anyone could still approve payroll once this is written (tried and taken back here).
  v_approver := not private.pay_change_leaves_approver(p_organisation_id, p_effective_from, null);
  if not v_approver then
    begin
      insert into public.office_pay_rules (
        organisation_id, site_id, version, follows, effective_from, created_by
      )
      values (p_organisation_id, p_site_id, v_version, p_follows, p_effective_from, v_uid);
      v_approver := private.pay_change_leaves_approver(p_organisation_id, p_effective_from, null);
      raise exception 'tried' using errcode = 'NPTRY';
    exception when sqlstate 'NPTRY' then null;
    end;
  end if;

  if not coalesce(p_dry_run, false) then
    if not v_approver and not coalesce(p_no_approver_known, false) then
      raise exception 'After this, nobody could approve the first payroll it changes. Tick that you know, or ask someone who doesn''t approve payroll to set it.'
        using errcode = 'MLOR6';
    end if;
    insert into public.office_pay_rules (
      organisation_id, site_id, version, follows, effective_from, created_by
    )
    values (p_organisation_id, p_site_id, v_version, p_follows, p_effective_from, v_uid)
    returning id into v_id;
    -- Every draft it can change is worked out again before it goes on.
    update public.payroll_runs r set needs_recalculation = true
    where r.organisation_id = p_organisation_id and r.status = 'draft'
      and (r.kind = 'regular'
        or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')))
      and r.discarded_at is null and r.period_end >= p_effective_from
      and not r.needs_recalculation;
    perform private.log_audit_impl(
      p_organisation_id, 'office_pay_rule.set', 'office_pay_rules', v_id,
      jsonb_build_object('site_id', p_site_id, 'follows', v_before),
      jsonb_build_object(
        'site_id', p_site_id, 'site_name', v_site.name, 'follows', p_follows,
        'effective_from', p_effective_from, 'version', v_version, 'cancels', v_cancels
      ),
      null
    );
  end if;
  return jsonb_build_object(
    'id', v_id, 'before', v_before, 'cancels', v_cancels, 'people', v_people,
    'unrostered', v_unrostered, 'no_approver', not v_approver
  );
end;
$$;

revoke all on function private.set_office_pay_rule(uuid, uuid, text, date, boolean, boolean)
  from public, anon;
grant execute on function private.set_office_pay_rule(uuid, uuid, text, date, boolean, boolean)
  to authenticated;

create function public.set_office_pay_rule(
  p_organisation_id uuid, p_site_id uuid, p_follows text, p_effective_from date,
  p_dry_run boolean default false, p_no_approver_known boolean default false
)
returns jsonb
language sql
set search_path = ''
as $$
  select private.set_office_pay_rule(
    p_organisation_id, p_site_id, p_follows, p_effective_from, p_dry_run, p_no_approver_known
  )
$$;

revoke all on function public.set_office_pay_rule(uuid, uuid, text, date, boolean, boolean)
  from public, anon;
grant execute on function public.set_office_pay_rule(uuid, uuid, text, date, boolean, boolean)
  to authenticated;

-- One place as if it followed the rota for a whole pay cycle, for the cost preview: payroll
-- readers only, and nothing is saved.
create function private.office_rota_what_if(
  p_organisation_id uuid, p_site_id uuid, p_period_start date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_start date;
  v_end date;
begin
  perform private.require_payroll_reader(p_organisation_id);
  select p.period_start, p.period_end into v_start, v_end
  from private.payroll_period_for(p_organisation_id, p_period_start) p;
  if v_start is null or v_start <> p_period_start then
    raise exception 'Choose a pay cycle by its first day.' using errcode = '22023';
  end if;
  return private.office_rota_json(p_organisation_id, (
    select coalesce(array_agg(distinct wa.worker_id), '{}')
    from public.worker_assignments wa
    where wa.organisation_id = p_organisation_id and wa.site_id = p_site_id
      and wa.effective_from <= v_end and (wa.effective_to is null or wa.effective_to >= v_start)
  ), v_start, v_end, p_site_id);
end;
$$;

revoke all on function private.office_rota_what_if(uuid, uuid, date) from public, anon;
grant execute on function private.office_rota_what_if(uuid, uuid, date) to authenticated;

create function public.office_rota_what_if(
  p_organisation_id uuid, p_site_id uuid, p_period_start date
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select private.office_rota_what_if(p_organisation_id, p_site_id, p_period_start)
$$;

revoke all on function public.office_rota_what_if(uuid, uuid, date) from public, anon;
grant execute on function public.office_rota_what_if(uuid, uuid, date) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. The payroll read and the approval
-- ---------------------------------------------------------------------------------------------

-- Replaces a line of a live function, which must be there exactly p_times. Dropped below.
create function private.patch_times(
  p_function regprocedure, p_line text, p_new text, p_times integer default 1
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_def) - length(replace(v_def, p_line, ''))) / length(p_line) <> p_times then
    raise exception '%: expected this % times: %', p_function, p_times, p_line;
  end if;
  execute replace(v_def, p_line, p_new);
end;
$$;

do $patch$
declare
  v_run constant regprocedure := 'private.payroll_run_inputs(uuid, date, uuid[], uuid)'::regprocedure;
  v_approve constant regprocedure := 'private.approve_payroll_run(uuid, uuid)'::regprocedure;
  v_severity constant regprocedure := 'private.payroll_anomaly_severity(text)'::regprocedure;
  v_authors constant regprocedure :=
    'private.pay_change_authors(uuid, uuid, text, date, date, timestamptz)'::regprocedure;
begin
  perform private.patch_times(v_run, '  v_attendance jsonb; -- 12.9', '  v_attendance jsonb; -- 12.9
  v_rota jsonb; -- 12.7');
  perform private.patch_times(v_run, '    p_organisation_id, v_workers, v_arrears_from, v_end
  );
', '    p_organisation_id, v_workers, v_arrears_from, v_end
  );
  -- 12.7: empty unless one of the company''s own premises follows its rota, so every other run
  -- keeps its inputs (and hash).
  v_rota := private.office_rota_json(p_organisation_id, v_workers, v_arrears_from, v_end);
');
  perform private.patch_times(v_run,
    '        ) || coalesce(v_attendance -> w.id::text, ''{}''::jsonb) order by w.id -- 12.9',
    '        ) || coalesce(v_attendance -> w.id::text, ''{}''::jsonb) -- 12.9
          || coalesce(v_rota -> w.id::text, ''{}''::jsonb) order by w.id -- 12.7');
  -- 12.7: a week''s shifts at a place on the rota count as a client''s do (rank, days, paid).
  perform private.patch_times(v_run,
    'and not private.on_office_day(p_organisation_id, w.id, l2.work_date)',
    'and not private.on_usual_office_day(p_organisation_id, w.id, l2.work_date)', 2);
  perform private.patch_times(v_run,
    'and not private.on_office_day(p_organisation_id, w.id, s.from_date)',
    'and not private.on_usual_office_day(p_organisation_id, w.id, s.from_date)');

  perform private.patch_times(v_approve, '      and exists (
        select 1 from public.attendance_settings s
        where s.organisation_id = p_organisation_id and s.scope = ''site''
      )', '      and (exists (
        select 1 from public.attendance_settings s
        where s.organisation_id = p_organisation_id and s.scope = ''site''
      ) or exists ( -- 12.7: or a place''s rota decides its working days
        select 1 from public.office_pay_rules o where o.organisation_id = p_organisation_id
      ))
    -- 12.7: how working days count at one of the company''s own premises changed since then. Ten
    -- seconds more, as 12.9''s above: a change is stamped before it commits.
    union all
    select 1
    from public.office_pay_rules o
    where o.organisation_id = p_organisation_id and o.effective_from <= v_run.period_end
      and o.created_at > v_check.read_started_at - interval ''10 seconds''');

  perform private.patch_times(v_severity, '''paid_here_again'', ''paye_gap_outside'', ''was_paid_outside''',
    '''paid_here_again'', ''paye_gap_outside'', ''was_paid_outside'',
      -- 12.7: at a place on the rota, the rota stops before the cycle does; or days were worked
      -- there without a shift and are paid as off days.
      ''rota_ends_early'', ''rota_days_unrostered''');

  perform private.patch_times(v_authors, '  select v.created_by
  from before b', '  -- 12.7: and whoever set how working days count at one of the company''s own premises.
  select o.author
  from private.office_pay_authors(p_organisation_id, p_run_id, p_start, p_end, p_approved_at) o(author)
  union
  select v.created_by
  from before b');
end;
$patch$;

drop function private.patch_times(regprocedure, text, text, integer);
