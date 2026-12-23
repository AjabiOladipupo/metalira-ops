-- Slice 12.8d: two rules (docs/PHASE_12.md "Two rules (12.8d)"; owner, 23 Dec 2026: "Yes to both").
--
-- 1. Whoever changes a worker's rotation, or switches their clocking in on or off, can't approve the pay
--    runs it affects. A rotation change counts only when it changed what somebody is paid on that run. The
--    app warns before saving when nobody could approve.
-- 2. Managers can't change their own shifts at client sites (add, move or remove, also when sick). An
--    admin, another operations manager or their line manager does it.
--
-- Functions are changed by one named line at a time, marked "12.8d", so earlier slices' lines stay.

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
-- 1. Who stopped a rotation, and when
-- ---------------------------------------------------------------------------------------------

alter table public.worker_rotations
  add column closed_by uuid,
  add column closed_at timestamptz;

comment on column public.worker_rotations.closed_by is
  'Who last set its end (12.8d), stamped by the guard. Null while it has none, or when it was set before 12.8d.';

do $$
begin
  perform private.patch_once('private.worker_rotations_guard()'::regprocedure,
    '  if tg_op = ''DELETE'' then
    if old.effective_from', '  -- 12.8d: written here only, never by the caller.
  if tg_op = ''INSERT'' then
    new.closed_by := null;
    new.closed_at := null;
  elsif tg_op = ''UPDATE'' then
    if new.effective_to is distinct from old.effective_to then
      new.closed_by := coalesce(private.session_uid(), auth.uid());
      new.closed_at := clock_timestamp();
    else
      new.closed_by := old.closed_by;
      new.closed_at := old.closed_at;
    end if;
  end if;

  if tg_op = ''DELETE'' then
    if old.effective_from');
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Who a run pays, and what they were last paid on
-- ---------------------------------------------------------------------------------------------

-- The people a run pays (one not made or worked out yet: everyone it would take), each with the last
-- approved run that paid them their cycle: until when it paid them and when it was approved.
create function private.pay_run_people(
  p_organisation_id uuid, p_run_id uuid, p_kind text, p_start date, p_end date,
  p_approved_at timestamptz
)
returns table (worker_id uuid, added_at timestamptz, last_end date, last_approved_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  with slips as materialized (
    select distinct s.worker_id from public.payslips s
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
  ),
  people as (
    select w.id, w.created_at
    from public.workers w
    where w.organisation_id = p_organisation_id
      and case
        when p_kind <> 'regular' then private.pay_run_whole_cycle(p_organisation_id, p_run_id)
          and exists (
            select 1 from public.payroll_run_workers x
            where x.organisation_id = p_organisation_id and x.run_id = p_run_id
              and x.worker_id = w.id
          )
        when exists (select 1 from slips) then w.id in (select s.worker_id from slips s)
        else w.start_date <= p_end and (w.end_date is null or w.end_date >= p_start)
      end
  )
  select p.id, p.created_at, last.period_end, last.approved_at
  from people p
  left join lateral (
    select a.period_end, a.approved_at
    from public.payroll_runs a
    join public.payslips s on s.organisation_id = a.organisation_id and s.run_id = a.id
    where a.organisation_id = p_organisation_id and s.worker_id = p.id
      and a.status in ('approved', 'released') and a.id is distinct from p_run_id
      and (a.kind = 'regular'
        or (a.kind = 'off_cycle' and a.off_cycle_reason in ('final_pay', 'missed_worker')))
      and a.period_start <= p_start
      and (p_approved_at is null or a.approved_at < p_approved_at)
    order by a.period_start desc, a.approved_at desc
    limit 1
  ) last on true
$$;

revoke all on function private.pay_run_people(uuid, uuid, text, date, date, timestamptz)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Who switched someone's clocking in
-- ---------------------------------------------------------------------------------------------

-- Whoever wrote the settings that make someone's answer on a day of the run differ from what the last
-- approved run that paid them went by: their own setting, their staff category's, their department's (or
-- one above it) or their office's. Set back to what it was, nobody counts. For someone no run has paid
-- yet: settings written since they were added. A move to another department, category or office is not a
-- setting, and nobody is recorded as having switched anyone by it (12.9).
create function private.attendance_change_authors(
  p_organisation_id uuid, p_run_id uuid, p_kind text, p_start date, p_end date,
  p_approved_at timestamptz
)
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_now integer;
  v_group record;
  v_diff jsonb;
begin
  select max(s.version) into v_now from public.attendance_settings s
  where s.organisation_id = p_organisation_id
    and (p_approved_at is null or s.created_at <= p_approved_at);
  if v_now is null then
    return;
  end if;
  for v_group in
    select g.known, g.last_end, g.last_approved_at, array_agg(g.worker_id) as ids
    from (
      select p.*, coalesce((
        select max(s.version) from public.attendance_settings s
        where s.organisation_id = p_organisation_id
          and s.created_at <= coalesce(p.last_approved_at, p.added_at)
      ), 0) as known
      from private.pay_run_people(
        p_organisation_id, p_run_id, p_kind, p_start, p_end, p_approved_at
      ) p
    ) g
    group by g.known, g.last_end, g.last_approved_at
  loop
    -- Nothing written since, and nothing written before that only starts after the run they were on.
    continue when not exists (
      select 1 from public.attendance_settings s
      where s.organisation_id = p_organisation_id and s.version <= v_now
        and s.effective_from <= p_end
        and (s.version > v_group.known or s.effective_from > v_group.last_end)
    );
    with days as (
      select b.worker_id, b.day
      from private.attendance_person_breaks(p_organisation_id, v_group.ids, p_start) b
      where b.day <= p_end
    ),
    pairs as (select array_agg(d.worker_id) as ws, array_agg(d.day) as ds from days d),
    now_ as (
      select a.* from pairs p
      cross join lateral private.attendance_at(p_organisation_id, p.ws, p.ds, v_now) a
    ),
    was as (
      select a.worker_id, a.day, a.off from pairs p
      cross join lateral private.attendance_at(
        p_organisation_id, p.ws,
        case when v_group.last_end is null then p.ds
          else array_fill(v_group.last_end, array[cardinality(p.ds)]) end,
        v_group.known
      ) a
    )
    select jsonb_agg(jsonb_build_object(
      'w', n.worker_id, 'd', n.day, 'source', n.source, 'id', n.source_id
    )) into v_diff
    from now_ n
    join was w on w.worker_id = n.worker_id and (v_group.last_end is not null or w.day = n.day)
    where n.off <> w.off;
    continue when v_diff is null;

    return query
    with recursive diff as (
      select (x ->> 'w')::uuid as w, (x ->> 'd')::date as d, x ->> 'source' as source,
        x ->> 'id' as source_id
      from jsonb_array_elements(v_diff) x
    ),
    person as (
      select f.*,
        case when m.id is null then k.department_id else m.old_department_id end as department_id,
        case when m.id is null then k.category else m.old_category end as category
      from diff f
      join public.workers k on k.organisation_id = p_organisation_id and k.id = f.w
      left join lateral (
        select x.id, x.old_department_id, x.old_category
        from private.attendance_moves x
        where x.organisation_id = p_organisation_id and x.worker_id = f.w and x.moved_on > f.d
        order by x.moved_on, x.id
        limit 1
      ) m on true
    ),
    -- Their department and those above it, up to the one that decides.
    up as (
      select p.w, p.d, p.department_id as id, p.source, p.source_id, 0 as step
      from person p
      where p.department_id is not null and coalesce(p.source, '') not in ('worker', 'category')
      union all
      select u.w, u.d, t.parent_id, u.source, u.source_id, u.step + 1
      from up u
      join public.departments t on t.organisation_id = p_organisation_id and t.id = u.id
      where t.parent_id is not null and u.step < 10
        and not (u.source = 'department' and u.source_id = u.id::text)
    ),
    -- What each level says that day, from the person down to the one that decides: a level above it
    -- says nothing of its own, which can itself be the change.
    levels as (
      select p.w, p.d, 'worker'::text as scope, p.w as worker_id, null::public.worker_category as category,
        null::uuid as department_id, null::uuid as site_id
      from person p
      union all
      select p.w, p.d, 'category', null, p.category, null, null from person p
      where p.category is not null and coalesce(p.source, '') <> 'worker'
      union all
      select u.w, u.d, 'department', null, null, u.id, null from up u
      union all
      select p.w, p.d, 'site', null, null, null, a.site_id
      from person p
      join public.worker_assignments a
        on a.organisation_id = p_organisation_id and a.worker_id = p.w and a.site_id is not null
        and a.effective_from <= p.d and (a.effective_to is null or a.effective_to >= p.d)
      where coalesce(p.source, 'site') = 'site'
    )
    select distinct held.created_by
    from levels l
    cross join lateral (
      select s.created_by, s.version, s.effective_from
      from public.attendance_settings s
      where s.organisation_id = p_organisation_id and s.scope = l.scope
        and s.version <= v_now and s.effective_from <= l.d
        and s.worker_id is not distinct from l.worker_id
        and s.category is not distinct from l.category
        and s.department_id is not distinct from l.department_id
        and s.site_id is not distinct from l.site_id
      order by s.version desc
      limit 1
    ) held
    where held.version > v_group.known or held.effective_from > v_group.last_end;
  end loop;
end;
$$;

revoke all on function
  private.attendance_change_authors(uuid, uuid, text, date, date, timestamptz)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Who changed a rotation, when that changed somebody's pay
-- ---------------------------------------------------------------------------------------------

-- Someone's rotation day by day as it was known at a time (null: now). p_keep: that version alone, as if
-- it had simply gone on. here: they are mapped to its post's site, as unpaid leave asks (12.10).
create function private.rotation_days_known(
  p_organisation_id uuid, p_worker_id uuid, p_from date, p_to date, p_as_of timestamptz, p_keep uuid
)
returns table (day date, rotation_id uuid, on_day boolean, here boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select g.day, r.id, substr(
      p.cycle, 1 + mod(mod(g.day - r.anchor_date, p.cycle_days) + p.cycle_days, p.cycle_days), 1
    ) <> 'O',
    exists (
      select 1
      from public.posts o
      join public.worker_assignments wa
        on wa.organisation_id = o.organisation_id and wa.site_id = o.site_id
      where o.organisation_id = p_organisation_id and o.id in (r.post_id, r.night_post_id)
        and wa.worker_id = p_worker_id and wa.effective_from <= g.day
        and (wa.effective_to is null or wa.effective_to >= g.day)
    )
  from public.worker_rotations r
  join public.rotation_patterns p on p.organisation_id = r.organisation_id and p.id = r.pattern_id
  cross join lateral (
    select x::date as day
    from generate_series(
      greatest(case when p_keep is null then r.effective_from else p_from end, p_from),
      -- Ended since then: it hadn't been.
      least(case when p_keep is null and (p_as_of is null or r.closed_at is null or r.closed_at <= p_as_of)
        then coalesce(r.effective_to, p_to) else p_to end, p_to),
      interval '1 day'
    ) x
  ) g
  where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
    and (p_keep is null or r.id = p_keep)
    and (p_as_of is null or r.created_at <= p_as_of)
$$;

revoke all on function private.rotation_days_known(uuid, uuid, date, date, timestamptz, uuid)
  from public, anon, authenticated;

-- What somebody is paid on this run is worked out twice, with their rotation as it is and as the last
-- approved run that paid them had it: the leave days with no shift it decides (12.10), and the rostered
-- days not worked that come off under the rotation clause (L2.19). On each day that differs, whoever set
-- the rotation in force that day counts, or whoever stopped the one that was. Set back to the same days on
-- and off, or changed with nobody's pay different, nobody counts.
create function private.rotation_change_authors(
  p_organisation_id uuid, p_run_id uuid, p_kind text, p_start date, p_end date,
  p_approved_at timestamptz
)
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_clause boolean := private.rotation_clause_on(p_organisation_id, p_start);
  v_person record;
  v_kept uuid;
  v_lo date;
  v_hi date;
  v_now jsonb;
  v_was jsonb;
  v_leave jsonb;
  v_absent date[];
  v_days date[];
  v_off date[];
  v_asks boolean;
  v_found uuid[] := '{}';
begin
  for v_person in
    select p.*, w.start_date, w.end_date,
      exists (
        select 1 from public.leave_requests q
        where q.organisation_id = p_organisation_id and q.worker_id = p.worker_id
          and q.status = 'approved' and q.start_date <= p_end and q.end_date >= p_start
      ) as on_leave,
      exists (
        select 1 from public.leave_requests q
        left join public.leave_request_pay lp
          on lp.organisation_id = q.organisation_id and lp.request_id = q.id
        where q.organisation_id = p_organisation_id and q.worker_id = p.worker_id
          and q.status = 'approved' and q.start_date <= p_end and q.end_date >= p_start
          and (lp.request_id is null or lp.pay_percent < 100 or lp.pay_below_service)
      ) as pay_taken
    from private.pay_run_people(
      p_organisation_id, p_run_id, p_kind, p_start, p_end, p_approved_at
    ) p
    join public.workers w on w.organisation_id = p_organisation_id and w.id = p.worker_id
    where exists (
        select 1 from public.worker_rotations r
        where r.organisation_id = p_organisation_id and r.worker_id = p.worker_id
          and r.effective_from <= p_end
          -- Set or ended since that run, or to start or end after it.
          and (p.last_approved_at is null or r.created_at > p.last_approved_at
            or r.effective_from > p.last_end or r.closed_at > p.last_approved_at
            or r.effective_to >= p.last_end)
      )
      and exists (
        select 1 from public.pay_rates k
        where k.organisation_id = p_organisation_id and k.worker_id = p.worker_id
          and k.pay_type = 'monthly' and k.effective_from <= p_end
          and (k.effective_to is null or k.effective_to >= p_start)
      )
  loop
    -- Everyone who could count for this person already does: many people changed by one person is one
    -- calculation, not one each.
    continue when not exists (
      select 1
      from public.worker_rotations r
      cross join lateral (values (r.created_by), (r.closed_by)) x(author)
      where r.organisation_id = p_organisation_id and r.worker_id = v_person.worker_id
        and x.author is not null and not (x.author = any (v_found))
    );
    v_days := '{}';
    v_absent := '{}';

    -- Rostered days nobody worked, away from leave and holidays.
    if v_clause then
      select coalesce(array_agg(x.work_date), '{}') into v_absent
      from (
        select l.work_date
        from public.timesheet_lines l
        where l.organisation_id = p_organisation_id and l.worker_id = v_person.worker_id
          and l.work_date between p_start and p_end
        group by l.work_date
        having bool_and(l.status = 'approved') and max(l.worked_minutes + l.ot_minutes) = 0
          and bool_or(exists (
            select 1
            from public.shift_assignments a
            join public.sites s on s.organisation_id = a.organisation_id and s.id = a.site_id
            where a.organisation_id = l.organisation_id and a.id = l.shift_assignment_id
              and s.kind = 'client'
          ))
      ) x
      where not private.on_office_day(p_organisation_id, v_person.worker_id, x.work_date)
        and not exists (
          select 1 from public.public_holidays h
          where h.organisation_id = p_organisation_id and h.removed_at is null
            and h.holiday_date = x.work_date
        )
        and not exists (
          select 1 from public.leave_requests q
          where q.organisation_id = p_organisation_id and q.worker_id = v_person.worker_id
            and q.status = 'approved' and x.work_date between q.start_date and q.end_date
        );
    end if;
    -- Leave days with no shift matter to pay when leave takes something off, when the cycle's working days
    -- split a joiner's or leaver's salary, or when they share a day's deduction.
    v_asks := v_person.on_leave and (v_person.pay_taken or v_person.start_date > p_start
      or coalesce(v_person.end_date < p_end, false) or cardinality(v_absent) > 0);
    -- Most people: nothing a rotation could change.
    continue when not v_asks and cardinality(v_absent) = 0;

    -- The rotation that run went by, if any.
    v_kept := null;
    if v_person.last_end is not null then
      select r.id into v_kept
      from public.worker_rotations r
      where r.organisation_id = p_organisation_id and r.worker_id = v_person.worker_id
        and r.created_at <= v_person.last_approved_at and r.effective_from <= v_person.last_end
        and (r.effective_to is null or r.effective_to >= v_person.last_end
          or r.closed_at > v_person.last_approved_at)
      order by r.effective_from desc
      limit 1;
    end if;
    v_lo := p_start - 98;
    v_hi := p_end + 7;
    select coalesce(jsonb_object_agg(k.day::text, jsonb_build_object('on', k.on_day, 'here', k.here)), '{}')
    into v_now
    from private.rotation_days_known(
      p_organisation_id, v_person.worker_id, v_lo, v_hi, p_approved_at, null
    ) k;
    select coalesce(jsonb_object_agg(k.day::text, jsonb_build_object('on', k.on_day, 'here', k.here)), '{}')
    into v_was
    from (
      select k.* from private.rotation_days_known(
        p_organisation_id, v_person.worker_id, v_lo, coalesce(v_person.last_end, v_lo - 1),
        v_person.last_approved_at, null
      ) k
      union all
      select k.* from private.rotation_days_known(
        p_organisation_id, v_person.worker_id, v_person.last_end + 1, v_hi, null, v_kept
      ) k
      where v_kept is not null
    ) k;
    v_days := array(
      select d from unnest(v_absent) d where (v_now ? d::text) <> (v_was ? d::text)
    );

    if v_asks then
      v_leave := private.leave_no_shift_data(
        p_organisation_id, v_person.worker_id, p_start, p_end, 'own_premises', p_approved_at
      );
      if v_leave is not null then
        select v_days || coalesce(array_agg(coalesce(a.day, b.day)), '{}') into v_off
        from (
          select d.* from private.rotation_leave_days(v_leave, v_now, p_start, p_end) d
        ) a
        full join (
          select d.* from private.rotation_leave_days(v_leave, v_was, p_start, p_end) d
        ) b on b.day = a.day
        where coalesce(a.working, false) <> coalesce(b.working, false)
          and private.leave_no_shift_applies(
            p_organisation_id, v_person.worker_id, coalesce(a.day, b.day)
          );
        v_days := v_off;
      end if;
    end if;

    v_found := v_found || array(
      select distinct coalesce(
        (
          select r.created_by
          from public.worker_rotations r
          where r.organisation_id = p_organisation_id and r.worker_id = v_person.worker_id
            and r.effective_from <= x.d
            and (p_approved_at is null or r.created_at <= p_approved_at)
            and (r.effective_to is null or r.effective_to >= x.d or r.closed_at > p_approved_at)
            -- One that run already went by isn't a change.
            and (v_person.last_end is null or r.created_at > v_person.last_approved_at
              or r.effective_from > v_person.last_end)
          order by r.effective_from desc
          limit 1
        ),
        (
          select r.closed_by
          from public.worker_rotations r
          where r.organisation_id = p_organisation_id and r.worker_id = v_person.worker_id
            and r.effective_to < x.d and (p_approved_at is null or r.closed_at <= p_approved_at)
            and (v_person.last_end is null or r.closed_at > v_person.last_approved_at
              or r.effective_to >= v_person.last_end)
          order by r.effective_to desc
          limit 1
        )
      )
      from unnest(v_days) x(d)
    );
  end loop;
  return query select distinct a from unnest(v_found) a where a is not null;
end;
$$;

-- 12.10's rule for someone's leave days in a cycle, with a given rotation in place of their own.
create function private.rotation_leave_days(p_data jsonb, p_rotation jsonb, p_from date, p_to date)
returns table (day date, how text, working boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select d.day, d.how, d.working
  from private.leave_no_shift_days(
    p_from, p_to, private.leave_spans(p_data -> 'asked'), private.leave_spans(p_data -> 'leave'),
    private.leave_dates(p_data -> 'shifts'), private.leave_dates(p_data -> 'holidays'),
    private.leave_spans(p_data -> 'skip'),
    array(select e.key::date from jsonb_each(p_rotation) e
      where (e.value ->> 'here')::boolean and (e.value ->> 'on')::boolean order by 1),
    array(select e.key::date from jsonb_each(p_rotation) e
      where (e.value ->> 'here')::boolean and not (e.value ->> 'on')::boolean order by 1),
    private.leave_dates(p_data -> 'answered_on'), private.leave_dates(p_data -> 'answered_off'),
    array(select x::integer from jsonb_array_elements_text(p_data -> 'usual') x),
    (p_data ->> 'per_week')::integer, (p_data ->> 'start_date')::date, (p_data ->> 'end_date')::date
  ) d
$$;

revoke all on function private.rotation_leave_days(jsonb, jsonb, date, date)
  from public, anon, authenticated;
revoke all on function
  private.rotation_change_authors(uuid, uuid, text, date, date, timestamptz)
  from public, anon, authenticated;

-- Both, where 12.4, 12.7 and 12.10 already say who changed what a run pays.
do $$
begin
  perform private.patch_once(
    'private.pay_change_authors(uuid, uuid, text, date, date, timestamptz)'::regprocedure,
    '  -- 12.10
  select l.author', '  -- 12.8d: whoever switched someone''s clocking in, or changed a rotation that changed their pay.
  select t.author
  from private.attendance_change_authors(
    p_organisation_id, p_run_id, p_kind, p_start, p_end, p_approved_at
  ) as t(author)
  where t.author is not null
  union
  select t.author
  from private.rotation_change_authors(
    p_organisation_id, p_run_id, p_kind, p_start, p_end, p_approved_at
  ) as t(author)
  where t.author is not null
  union
  -- 12.10
  select l.author');
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. The warning before saving, when nobody could approve
-- ---------------------------------------------------------------------------------------------

-- For the rotation functions, which run as the caller: yes or no, to those who may change a rotation.
create function private.rotation_leaves_approver(p_organisation_id uuid, p_from date)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    raise exception 'Your role can''t change rotations.' using errcode = '42501';
  end if;
  return private.pay_change_leaves_approver(p_organisation_id, p_from, null);
end;
$$;

revoke all on function private.rotation_leaves_approver(uuid, date) from public, anon;
grant execute on function private.rotation_leaves_approver(uuid, date) to authenticated, service_role;

-- As they are, with one more argument and the check around the change.
do $$
declare
  v_def text;
  v_refuse constant text := '
    raise exception ''After this, nobody could approve payroll: whoever changes a rotation can''''t approve the pay it changes. Tick that you know, or ask someone who doesn''''t approve payroll to do it.''
      using errcode = ''MLRTA'';
  end if;
';
  v_part text[];
begin
  v_def := pg_get_functiondef('public.set_worker_rotation(uuid, uuid, uuid, uuid, uuid, date, date)'::regprocedure);
  foreach v_part slice 1 in array array[
    ['p_effective_from date)', 'p_effective_from date, p_no_approver_known boolean DEFAULT false)'],
    ['  v_id uuid;
', '  v_id uuid;
  v_could boolean; -- 12.8d
'],
    ['  delete from public.worker_rotations r', '  -- 12.8d: could somebody approve the first run it can change, before and after?
  v_could := not coalesce(p_no_approver_known, false)
    and private.rotation_leaves_approver(p_organisation_id, p_effective_from);

  delete from public.worker_rotations r'],
    ['  returning id into v_id;
', '  returning id into v_id;
  if v_could and not private.rotation_leaves_approver(p_organisation_id, p_effective_from) then' || v_refuse]
  ] loop
    if (length(v_def) - length(replace(v_def, v_part[1], ''))) / length(v_part[1]) <> 1 then
      raise exception 'set_worker_rotation isn''t as expected: %', v_part[1];
    end if;
    v_def := replace(v_def, v_part[1], v_part[2]);
  end loop;
  drop function public.set_worker_rotation(uuid, uuid, uuid, uuid, uuid, date, date);
  execute v_def;

  v_def := pg_get_functiondef('public.stop_worker_rotation(uuid, uuid, date)'::regprocedure);
  foreach v_part slice 1 in array array[
    ['p_last_day date)', 'p_last_day date, p_no_approver_known boolean DEFAULT false)'],
    ['  v_closed integer;
', '  v_closed integer;
  v_could boolean; -- 12.8d
'],
    ['  delete from public.worker_rotations r', '  -- 12.8d
  v_could := not coalesce(p_no_approver_known, false)
    and private.rotation_leaves_approver(p_organisation_id, p_last_day + 1);

  delete from public.worker_rotations r'],
    ['  return v_removed + v_closed;
', '  if v_could and not private.rotation_leaves_approver(p_organisation_id, p_last_day + 1) then' || v_refuse || '  return v_removed + v_closed;
']
  ] loop
    if (length(v_def) - length(replace(v_def, v_part[1], ''))) / length(v_part[1]) <> 1 then
      raise exception 'stop_worker_rotation isn''t as expected: %', v_part[1];
    end if;
    v_def := replace(v_def, v_part[1], v_part[2]);
  end loop;
  drop function public.stop_worker_rotation(uuid, uuid, date);
  execute v_def;

  v_def := pg_get_functiondef('private.set_attendance(uuid, text, text, text, date, boolean)'::regprocedure);
  foreach v_part slice 1 in array array[
    ['p_dry_run boolean)', 'p_dry_run boolean, p_no_approver_known boolean)'],
    ['  v_result jsonb;
begin', '  v_result jsonb;
  v_could boolean; -- 12.8d
begin'],
    ['  begin
    select coalesce(max(s.version), 0) + 1 into v_version', '  -- 12.8d: could somebody approve the first run it can change, before and after?
  v_could := private.pay_change_leaves_approver(p_organisation_id, p_effective_from, null);

  begin
    select coalesce(max(s.version), 0) + 1 into v_version'],
    ['      ''kept_own'', v_kept > 0
    );
    if coalesce(p_dry_run, false) then', '      ''kept_own'', v_kept > 0,
      -- 12.8d
      ''no_approver'', v_could
        and not private.pay_change_leaves_approver(p_organisation_id, p_effective_from, null)
    );
    if coalesce(p_dry_run, false) then'],
    ['    perform private.assert_attendance_shifts(p_organisation_id, v_ids, p_effective_from);
', '    perform private.assert_attendance_shifts(p_organisation_id, v_ids, p_effective_from);
    if (v_result ->> ''no_approver'')::boolean and not coalesce(p_no_approver_known, false) then
      raise exception ''After this, nobody could approve payroll: whoever switches clocking in can''''t approve the pay it changes. Tick that you know, or ask someone who doesn''''t approve payroll to do it.''
        using errcode = ''MLTGB'';
    end if;
']
  ] loop
    if (length(v_def) - length(replace(v_def, v_part[1], ''))) / length(v_part[1]) <> 1 then
      raise exception 'set_attendance isn''t as expected: %', v_part[1];
    end if;
    v_def := replace(v_def, v_part[1], v_part[2]);
  end loop;
  drop function public.set_attendance(uuid, text, text, text, date, boolean);
  drop function private.set_attendance(uuid, text, text, text, date, boolean);
  execute v_def;
end;
$$;

create function public.set_attendance(
  p_organisation_id uuid, p_scope text, p_target text, p_attendance text, p_effective_from date,
  p_dry_run boolean default false, p_no_approver_known boolean default false
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.set_attendance(
    p_organisation_id, p_scope, p_target, p_attendance, p_effective_from, p_dry_run,
    p_no_approver_known
  )
$$;

revoke all on function
  public.set_worker_rotation(uuid, uuid, uuid, uuid, uuid, date, date, boolean),
  public.stop_worker_rotation(uuid, uuid, date, boolean),
  private.set_attendance(uuid, text, text, text, date, boolean, boolean),
  public.set_attendance(uuid, text, text, text, date, boolean, boolean)
  from public, anon;
grant execute on function
  public.set_worker_rotation(uuid, uuid, uuid, uuid, uuid, date, date, boolean),
  public.stop_worker_rotation(uuid, uuid, date, boolean),
  private.set_attendance(uuid, text, text, text, date, boolean, boolean),
  public.set_attendance(uuid, text, text, text, date, boolean, boolean)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. One's own shifts at a client's site
-- ---------------------------------------------------------------------------------------------

-- 12.7's guard, on every route a shift is added or taken off, whoever's own it is (linked in the past
-- included). Approved leave still takes one's shifts off. Publishing a week changes no shift.
do $$
begin
  perform private.patch_once('private.shift_assignments_not_own()'::regprocedure,
    '  if not found then
    return new;
  end if;', '  -- 12.8d: and any shift at a client''s site.
  if not found and not exists (
    select 1 from public.sites s
    where s.organisation_id = new.organisation_id and s.id = new.site_id and s.kind = ''client''
  ) then
    return new;
  end if;');
  perform private.patch_once('private.shift_assignments_not_own()'::regprocedure,
    '  raise exception ''The rota decides', '  if v_name is null then -- 12.8d
    raise exception ''You can''''t change your own shifts at a client''''s site. An admin, another operations manager or your line manager does it.''
      using errcode = ''MLPOW'';
  end if;
  raise exception ''The rota decides');
  -- Mapping oneself to an office takes those shifts off too: said on one's own line of a batch.
  perform private.patch_once(
    'private.bulk_map_workers(uuid, uuid[], uuid, uuid[], text, boolean)'::regprocedure,
    '(''MLTG3'', ''MLTG7'', ''MLOR7'')', '(''MLTG3'', ''MLTG7'', ''MLOR7'', ''MLPOW'')');
end;
$$;

drop function private.patch_once(regprocedure, text, text);
