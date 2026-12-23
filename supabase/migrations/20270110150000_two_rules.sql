-- Slice 12.8d: two rules (docs/PHASE_12.md "Two rules (12.8d)"; owner, 23 Dec 2026: "Yes to both").
--
-- 1. Whoever changes a worker's rotation, or switches their clocking in on or off, can't approve the pay
--    runs it affects. A rotation change counts only when it decides differently on a day that run's pay
--    rests on. The app warns before saving when nobody could approve.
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
-- 1. Who took a rotation away, and when
-- ---------------------------------------------------------------------------------------------

-- Each time a rotation's end is set or brought earlier, or a planned one is taken off: which days it no
-- longer covers and whose doing that is. worker_rotations itself keeps only the last end. Written by its
-- guard alone. In private, so no role reads it; the activity log says the same to those who may read it.
create table private.worker_rotation_changes (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  rotation_id uuid not null,
  effective_from date not null,
  -- Its end before (null: none) and after; cancelled: it never started.
  was_to date,
  now_to date,
  cancelled boolean not null default false,
  -- What it said and who set it: a run approved before it was taken off still went by it.
  pattern_id uuid not null,
  anchor_date date not null,
  set_by uuid,
  set_at timestamptz not null,
  changed_by uuid,
  changed_at timestamptz not null default clock_timestamp()
);

create index worker_rotation_changes_worker_idx
  on private.worker_rotation_changes (organisation_id, worker_id, changed_at);
create index worker_rotation_changes_rotation_idx
  on private.worker_rotation_changes (rotation_id, changed_at);

revoke all on table private.worker_rotation_changes from public, anon, authenticated, service_role;

comment on table private.worker_rotation_changes is
  'Slice 12.8d: whose doing it is that a rotation no longer covers a day (private.rotation_change_authors).';

do $$
begin
  perform private.patch_once('private.worker_rotations_guard()'::regprocedure,
    '        using errcode = ''MLRT1'';
    end if;
    return old;
  end if;', '        using errcode = ''MLRT1'';
    end if;
    insert into private.worker_rotation_changes ( -- 12.8d
      organisation_id, worker_id, rotation_id, effective_from, was_to, cancelled,
      pattern_id, anchor_date, set_by, set_at, changed_by
    ) values (
      old.organisation_id, old.worker_id, old.id, old.effective_from, old.effective_to, true,
      old.pattern_id, old.anchor_date, old.created_by, old.created_at,
      coalesce(private.session_uid(), auth.uid())
    );
    return old;
  end if;');
  perform private.patch_once('private.worker_rotations_guard()'::regprocedure,
    '        using errcode = ''MLRT1'';
    end if;
  end if;
  return new;
end;', '        using errcode = ''MLRT1'';
    end if;
    insert into private.worker_rotation_changes ( -- 12.8d
      organisation_id, worker_id, rotation_id, effective_from, was_to, now_to,
      pattern_id, anchor_date, set_by, set_at, changed_by
    ) values (
      old.organisation_id, old.worker_id, old.id, old.effective_from, old.effective_to,
      new.effective_to, old.pattern_id, old.anchor_date, old.created_by, old.created_at,
      coalesce(private.session_uid(), auth.uid())
    );
  end if;
  return new;
end;');
end;
$$;

-- A rotation's end as it was known at a time (null: now).
create function private.rotation_end_known(p_rotation_id uuid, p_effective_to date, p_as_of timestamptz)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select case when c.id is null then p_effective_to else c.was_to end
  from (select 1) one
  left join lateral (
    select x.id, x.was_to
    from private.worker_rotation_changes x
    where x.rotation_id = p_rotation_id and not x.cancelled and x.changed_at > p_as_of
    order by x.changed_at, x.id
    limit 1
  ) c on true
$$;

revoke all on function private.rotation_end_known(uuid, date, timestamptz)
  from public, anon, authenticated;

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
      'w', n.worker_id, 'd', n.day, 'off', n.off, 'source', n.source, 'id', n.source_id
    )) into v_diff
    from now_ n
    join was w on w.worker_id = n.worker_id and (v_group.last_end is not null or w.day = n.day)
    where n.off <> w.off;
    continue when v_diff is null;

    return query
    with recursive diff as (
      select (x ->> 'w')::uuid as w, (x ->> 'd')::date as d, (x ->> 'off')::boolean as off,
        x ->> 'source' as source, x ->> 'id' as source_id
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
    -- Their department and those above it.
    up as (
      select p.w, p.d, p.off, p.source, p.source_id, p.department_id as id, 0 as step
      from person p
      where p.department_id is not null
      union all
      select u.w, u.d, u.off, u.source, u.source_id, t.parent_id, u.step + 1
      from up u
      join public.departments t on t.organisation_id = p_organisation_id and t.id = u.id
      where t.parent_id is not null and u.step < 10
    ),
    -- Every level that has a say about them that day, the person first (12.9's order).
    levels as (
      select p.w, p.d, p.off, p.source, p.source_id, 1::numeric as place, 'worker'::text as scope,
        p.w as worker_id, null::public.worker_category as category, null::uuid as department_id,
        null::uuid as site_id
      from person p
      union all
      select p.w, p.d, p.off, p.source, p.source_id, 2, 'category', null, p.category, null, null
      from person p
      where p.category is not null
      union all
      select u.w, u.d, u.off, u.source, u.source_id, 3 + u.step / 100.0, 'department', null, null, u.id, null
      from up u
      union all
      select p.w, p.d, p.off, p.source, p.source_id, 4, 'site', null, null, null, a.site_id
      from person p
      join public.worker_assignments a
        on a.organisation_id = p_organisation_id and a.worker_id = p.w and a.site_id is not null
        and a.effective_from <= p.d and (a.effective_to is null or a.effective_to >= p.d)
    ),
    -- Where the one that decides sits; none decides: after them all.
    ranked as (
      select l.*, coalesce(min(l.place) filter (where l.source = l.scope and l.source_id = coalesce(
        l.worker_id::text, l.category::text, l.department_id::text, l.site_id::text
      )) over (partition by l.w, l.d), 9) as decides
      from levels l
    ),
    asked as (
      select distinct r.scope, r.worker_id, r.category, r.department_id, r.site_id, r.d, r.off,
        r.place < r.decides as above
      from ranked r
    ),
    -- What each of those levels has said by that day, newest first.
    said as (
      select l.*, s.version, s.attendance, s.created_by,
        s.version > v_group.known or coalesce(s.effective_from > v_group.last_end, false) as new,
        first_value(s.attendance) over w as last_said,
        -- What it said on the run they were last on.
        coalesce(first_value(s.attendance) over (
          partition by l.scope, l.worker_id, l.category, l.department_id, l.site_id, l.d, l.off, l.above
          order by s.version > v_group.known or coalesce(s.effective_from > v_group.last_end, false),
            s.version desc
        ), 'follow') as first_said,
        bool_and(s.version > v_group.known or coalesce(s.effective_from > v_group.last_end, false))
          over (partition by l.scope, l.worker_id, l.category, l.department_id, l.site_id, l.d, l.off, l.above)
          as all_new
      from asked l
      join public.attendance_settings s
        on s.organisation_id = p_organisation_id and s.scope = l.scope
        and s.version <= v_now and s.effective_from <= l.d
        and s.worker_id is not distinct from l.worker_id
        and s.category is not distinct from l.category
        and s.department_id is not distinct from l.department_id
        and s.site_id is not distinct from l.site_id
      window w as (
        partition by l.scope, l.worker_id, l.category, l.department_id, l.site_id, l.d, l.off, l.above
        order by s.version desc
      )
    )
    -- Everyone who wrote what a level says now, at any level that says the answer they have now (switched
    -- off twice, both count), or who took a setting of its own away above the one that decides. A level
    -- that says what it already said on that run was changed by nobody.
    select distinct h.created_by
    from said h
    where h.new and h.attendance = h.last_said
      and h.last_said <> case when h.all_new then 'follow' else h.first_said end
      and (h.attendance = case when h.off then 'off' else 'on' end
        or (h.attendance = 'follow' and h.above))
      and not exists (
        select 1 from said x
        where x.scope = h.scope and x.d = h.d and x.version > h.version
          and x.worker_id is not distinct from h.worker_id
          and x.category is not distinct from h.category
          and x.department_id is not distinct from h.department_id
          and x.site_id is not distinct from h.site_id
          and x.attendance <> h.attendance
      );
  end loop;
end;
$$;

revoke all on function
  private.attendance_change_authors(uuid, uuid, text, date, date, timestamptz)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Who changed a rotation, on a day it decides
-- ---------------------------------------------------------------------------------------------

-- Someone's rotations as they were known at a time (null: now): one taken off since then is still there.
create function private.rotations_known(
  p_organisation_id uuid, p_worker_id uuid, p_as_of timestamptz
)
returns table (
  id uuid, from_date date, to_date date, pattern_id uuid, anchor_date date, set_by uuid,
  set_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.effective_from,
    coalesce(private.rotation_end_known(r.id, r.effective_to, p_as_of), 'infinity'),
    r.pattern_id, r.anchor_date, r.created_by, r.created_at
  from public.worker_rotations r
  where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
    and (p_as_of is null or r.created_at <= p_as_of)
  union all
  select c.rotation_id, c.effective_from, coalesce(c.was_to, 'infinity'), c.pattern_id, c.anchor_date,
    c.set_by, c.set_at
  from private.worker_rotation_changes c
  where c.organisation_id = p_organisation_id and c.worker_id = p_worker_id
    and c.cancelled and c.set_at <= p_as_of and c.changed_at > p_as_of
$$;

revoke all on function private.rotations_known(uuid, uuid, timestamptz)
  from public, anon, authenticated;

-- Whether a pattern has someone on, that day.
create function private.rotation_on(p_organisation_id uuid, p_pattern_id uuid, p_anchor date, p_day date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select substr(
    p.cycle, 1 + mod(mod(p_day - p_anchor, p.cycle_days) + p.cycle_days, p.cycle_days), 1
  ) <> 'O'
  from public.rotation_patterns p
  where p.organisation_id = p_organisation_id and p.id = p_pattern_id
$$;

revoke all on function private.rotation_on(uuid, uuid, date, date) from public, anon, authenticated;

-- A rotation decides two things in pay: which days of approved leave with no shift are working days (12.10,
-- the days between someone's last shift and their leave included), and which rostered days nobody worked
-- come off under the rotation clause (L2.19). For everyone the run pays, on each such day of its cycle, and
-- of an earlier cycle whose late leave it takes back: their rotation now against the one the last approved
-- run that paid them went by. Where it says something else (on or off, or there or not), whoever set the
-- one in force counts, or whoever took away the one that was. Days are compared, not naira, so somebody
-- can count although the sum comes out the same; never the other way round. Set back to the same days,
-- nobody counts.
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
  v_kept record;
  v_last_shift date;
  v_leave date[];
  v_absent date[];
  v_found uuid[] := '{}';
begin
  for v_person in
    select p.*
    from private.pay_run_people(
      p_organisation_id, p_run_id, p_kind, p_start, p_end, p_approved_at
    ) p
    -- Only those whose rotation was set or taken away since that run, or starts or ends after it.
    where (
        exists (
          select 1 from public.worker_rotations r
          where r.organisation_id = p_organisation_id and r.worker_id = p.worker_id
            and r.effective_from <= p_end
            and (p.last_approved_at is null or r.created_at > p.last_approved_at
              or r.effective_from > p.last_end or r.effective_to >= p.last_end)
        )
        or exists (
          select 1 from private.worker_rotation_changes c
          where c.organisation_id = p_organisation_id and c.worker_id = p.worker_id
            and (p.last_approved_at is null or c.changed_at > p.last_approved_at)
        )
      )
      and exists (
        select 1 from public.pay_rates k
        where k.organisation_id = p_organisation_id and k.worker_id = p.worker_id
          and k.pay_type = 'monthly' and k.effective_from <= p_end
          and (k.effective_to is null or k.effective_to >= p_start)
      )
      and (v_clause or exists (
        select 1 from public.leave_requests q
        where q.organisation_id = p_organisation_id and q.worker_id = p.worker_id
          and q.status = 'approved' and q.start_date <= p_end and q.end_date >= p_start - 400
      ))
  loop
    -- Everyone who could count for this person already does: many people changed by one person is one
    -- comparison, not one each.
    continue when not exists (
      select 1
      from (
        select r.created_by as author from public.worker_rotations r
        where r.organisation_id = p_organisation_id and r.worker_id = v_person.worker_id
        union all
        select x.author
        from private.worker_rotation_changes c
        cross join lateral (values (c.changed_by), (c.set_by)) x(author)
        where c.organisation_id = p_organisation_id and c.worker_id = v_person.worker_id
      ) x
      where x.author is not null and not (x.author = any (v_found))
    );

    -- Approved leave of the cycle, and late leave of an earlier one that this run takes back: its days
    -- with no shift, and those since the last shift when it starts after it (12.10 reads them too).
    select max(a.shift_date) into v_last_shift
    from public.shift_assignments a
    where a.organisation_id = p_organisation_id and a.worker_id = v_person.worker_id
      and (a.status = 'assigned' or a.removed_reason = 'on_leave');
    select coalesce(array_agg(distinct g.day::date), '{}') into v_leave
    from (
      select q.start_date as f, least(q.end_date, p_end) as t,
        q.start_date < p_start and (q.decided_at > v_person.last_approved_at or exists (
          select 1 from public.payslip_sources s
          where s.organisation_id = p_organisation_id and s.run_id = p_run_id
            and s.source_kind = 'leave_request' and s.source_id = q.id and s.from_date < p_start
        )) as late
      from public.leave_requests q
      where q.organisation_id = p_organisation_id and q.worker_id = v_person.worker_id
        and q.status = 'approved' and q.start_date <= p_end and q.end_date >= p_start - 400
    ) l
    cross join lateral generate_series(
      case when l.f > v_last_shift and l.f <= v_last_shift + 84 then v_last_shift + 1 else l.f end,
      l.t, interval '1 day'
    ) g(day)
    where (l.t >= p_start or l.late)
      -- An earlier part of leave a run already settled isn't this run's; the days before it are.
      and (l.late or g.day >= p_start or g.day < l.f)
      and not exists (
        select 1 from public.shift_assignments a
        where a.organisation_id = p_organisation_id and a.worker_id = v_person.worker_id
          and a.shift_date = g.day::date and (a.status = 'assigned' or a.removed_reason = 'on_leave')
      );

    -- Rostered days nobody worked, away from leave and holidays.
    v_absent := '{}';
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
    continue when cardinality(v_leave) = 0 and cardinality(v_absent) = 0;

    -- The rotation that run went by on its last day goes on from there.
    select k.id, k.pattern_id, k.anchor_date into v_kept
    from private.rotations_known(
      p_organisation_id, v_person.worker_id, v_person.last_approved_at
    ) k
    where v_person.last_end between k.from_date and k.to_date
    order by k.from_date desc
    limit 1;

    v_found := v_found || array(
      with days as (
        select d as day, true as leave from unnest(v_leave) d
        union all
        select d, false from unnest(v_absent) d
      ),
      now_ as materialized (
        select k.* from private.rotations_known(
          p_organisation_id, v_person.worker_id, p_approved_at
        ) k
      ),
      then_ as materialized (
        select k.* from private.rotations_known(
          p_organisation_id, v_person.worker_id, v_person.last_approved_at
        ) k
        where v_person.last_approved_at is not null
      ),
      compared as (
        select d.day, d.leave, n.id as now_id, n.set_by, n.set_at, n.from_date,
          private.rotation_on(p_organisation_id, n.pattern_id, n.anchor_date, d.day) as now_on,
          case when d.day <= v_person.last_end
            then private.rotation_on(p_organisation_id, t.pattern_id, t.anchor_date, d.day)
            else private.rotation_on(p_organisation_id, v_kept.pattern_id, v_kept.anchor_date, d.day)
          end as then_on
        from days d
        left join lateral (
          select n.* from now_ n where d.day between n.from_date and n.to_date
          order by n.from_date desc limit 1
        ) n on true
        left join lateral (
          select t.* from then_ t where d.day between t.from_date and t.to_date
          order by t.from_date desc limit 1
        ) t on true
      ),
      changed as (
        select c.* from compared c
        where (c.now_on is null) <> (c.then_on is null) or (c.leave and c.now_on <> c.then_on)
      )
      -- The one in force that day, unless that run already went by it.
      select c.set_by from changed c
      where c.now_id is not null and (v_person.last_end is null
        or c.set_at > v_person.last_approved_at or c.from_date > v_person.last_end)
      union
      -- None is: whoever took the last one off that day.
      select gone.changed_by
      from changed c
      cross join lateral (
        select x.changed_by, x.changed_at, x.now_to
        from private.worker_rotation_changes x
        where x.organisation_id = p_organisation_id and x.worker_id = v_person.worker_id
          and x.effective_from <= c.day and (x.was_to is null or x.was_to >= c.day)
          and (x.cancelled or x.now_to < c.day)
          and (p_approved_at is null or x.changed_at <= p_approved_at)
        order by x.changed_at desc, x.id desc
        limit 1
      ) gone
      where c.now_id is null
    );
  end loop;
  return query select distinct a from unnest(v_found) a where a is not null;
end;
$$;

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

-- The list of who can't approve is worked out once, not once for each person who might, and not twice when
-- the run is there already (its own list holds everyone private.pay_change_authors names).
do $$
begin
  perform private.patch_once(
    'private.pay_change_leaves_approver(uuid, date, uuid)'::regprocedure,
    '  where p_worker_id is null or not exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = ''regular''
      and r.period_start = v_start and r.status in (''approved'', ''released'')
  );', '  where v_run.id is null and (p_worker_id is null or not exists ( -- 12.8d
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = ''regular''
      and r.period_start = v_start and r.status in (''approved'', ''released'')
  ));');
  perform private.patch_once('private.payroll_run_finisher_left(uuid, uuid, boolean)'::regprocedure,
    'any (private.payroll_run_touchers(p_organisation_id, p_run_id))',
    'any ((select private.payroll_run_touchers(p_organisation_id, p_run_id))::uuid[]) /* 12.8d */');
  perform private.patch_once('private.payroll_run_notice_approvers(uuid, uuid)'::regprocedure,
    'any (private.payroll_run_touchers(p_organisation_id, p_run_id))',
    'any ((select private.payroll_run_touchers(p_organisation_id, p_run_id))::uuid[]) /* 12.8d */');
  perform private.patch_once('private.payroll_submit_has_approver()'::regprocedure,
    'any (private.payroll_run_touchers(new.organisation_id, new.run_id))',
    'any ((select private.payroll_run_touchers(new.organisation_id, new.run_id))::uuid[]) /* 12.8d */');
end;
$$;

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
    if not coalesce(p_no_approver_known, false) then
      raise exception ''After this, nobody could approve payroll: whoever changes a rotation can''''t approve the pay it changes. Tick that you know, or ask someone who doesn''''t approve payroll to do it.''
        using errcode = ''MLRTA'';
    end if;
    -- They went ahead knowing it.
    perform private.log_audit_impl(
      p_organisation_id, ''worker_rotation.no_approver_known'', ''workers'', p_worker_id, null,
      jsonb_build_object(''from'', p_from_day), null
    );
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
  v_could := private.rotation_leaves_approver(p_organisation_id, p_effective_from);

  delete from public.worker_rotations r'],
    ['  returning id into v_id;
', '  returning id into v_id;
  if v_could and not private.rotation_leaves_approver(p_organisation_id, p_effective_from) then' || replace(v_refuse, 'p_from_day', 'p_effective_from')]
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
  v_could := private.rotation_leaves_approver(p_organisation_id, p_last_day + 1);

  delete from public.worker_rotations r'],
    ['  return v_removed + v_closed;
', '  if v_could and not private.rotation_leaves_approver(p_organisation_id, p_last_day + 1) then' || replace(v_refuse, 'p_from_day', 'p_last_day + 1') || '  return v_removed + v_closed;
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
    ['      ''kept_own'', v_kept > 0
    ),
    null
  );', '      ''kept_own'', v_kept > 0
    ) || case when (v_result ->> ''no_approver'')::boolean -- 12.8d: they went ahead knowing it
      then jsonb_build_object(''no_approver'', true) else ''{}''::jsonb end,
    null
  );'],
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

-- Only the change itself writes that row.
do $$
begin
  perform private.patch_once('public.log_audit(uuid, text, text, uuid, jsonb, jsonb, text)'::regprocedure,
    '''company.sections_changed''', '''worker_rotation.no_approver_known'', ''company.sections_changed''');
end;
$$;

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
