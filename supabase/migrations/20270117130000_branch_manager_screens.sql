-- Slice 4.3c (docs/PHASE_12_WAVE_4.md): branch managers, part 2. A limited operations manager
-- gets rota, attendance, hours and leave for their branches, through functions of their own. They
-- still hold no role pack, so nothing else in the database opens to them; each function below checks
-- the person and the place before it does anything, and the request gate lists them by name.
--
-- To reuse the rules of the existing screens (rota guards, timesheet approval, leave step 1), the
-- branch functions mark their own transaction (metalira.branch_act). The mark grants nothing by
-- itself: private.branch_acting() checks the limit, the company and the worker again each time.
--
-- Refusals: MLBH7 (the week has people from outside your branches), MLBH8 (this person can't be
-- limited: yourself, a platform admin, or the database wall isn't in place).

create function private.my_branch_site_ids(p_organisation_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select b.site_id
  from public.memberships m
  join public.manager_branches b on b.organisation_id = m.organisation_id and b.membership_id = m.id
  where m.organisation_id = p_organisation_id
    and m.user_id = (select private.session_uid())
    and m.branch_limited
$$;

create function private.is_branch_limited(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = (select private.session_uid())
      and m.branch_limited
  )
$$;

-- Who counts as the manager themselves: their linked records, and any employee record of the
-- company that carries their sign-in address, linked or not.
create function private.my_branch_own_ids(p_organisation_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select private.my_identity_worker_ids()
  union
  select w.id
  from auth.users u
  join public.workers w on lower(btrim(w.email)) = lower(u.email)
  where u.id = coalesce((select private.session_uid()), auth.uid())
    and w.organisation_id = p_organisation_id
$$;

-- True only inside a branch function (the mark), for a limited manager, and, when a worker is
-- named, only for someone at their branches who isn't themselves.
create function private.branch_acting(p_organisation_id uuid, p_worker_id uuid default null)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_organisation_id is not null
    and coalesce(current_setting('metalira.branch_act', true), '') = p_organisation_id::text
    and private.is_branch_limited(p_organisation_id)
    and (
      p_worker_id is null
      or (
        p_worker_id in (select private.my_branch_worker_ids(p_organisation_id))
        and p_worker_id not in (select private.my_branch_own_ids(p_organisation_id))
      )
    )
$$;

revoke all on function private.my_branch_site_ids(uuid), private.is_branch_limited(uuid),
  private.branch_acting(uuid, uuid), private.my_branch_own_ids(uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The existing rules learn the branch mark (each from the definition in force)
-- ---------------------------------------------------------------------------------------------

create function pg_temp.branch_patch(p_function regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_function);
begin
  if length(v_def) - length(replace(v_def, p_old, '')) <> length(p_old) then
    raise exception 'Slice 4.3c: % is not as expected: %', p_function, p_old;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

-- Leave step 1: as an operations manager does it, for someone with no line manager.
select pg_temp.branch_patch('private.leave_can_decide_step1(uuid, uuid)',
  '-- own team
    end',
  '-- own team
        or private.branch_acting(p_organisation_id, p_worker_id) -- 4.3c
    end');

-- Timesheet days.
select pg_temp.branch_patch('private.timesheet_can_decide(uuid, uuid)',
  E'private.has_role(p_organisation_id, array[''owner'', ''admin'', ''ops_manager''])\n',
  E'private.has_role(p_organisation_id, array[''owner'', ''admin'', ''ops_manager''])\n      or private.branch_acting(p_organisation_id, p_worker_id) -- 4.3c\n');
select pg_temp.branch_patch('private.approve_timesheet_line(uuid, uuid, text)',
  'and not private.is_line_manager_in(p_organisation_id) then',
  'and not private.is_line_manager_in(p_organisation_id)
    and not private.branch_acting(p_organisation_id) /* 4.3c */ then');
select pg_temp.branch_patch('private.reject_timesheet_line(uuid, uuid, text)',
  'and not private.is_line_manager_in(p_organisation_id) then',
  'and not private.is_line_manager_in(p_organisation_id)
    and not private.branch_acting(p_organisation_id) /* 4.3c */ then');

-- Rota: assign, take off, publish.
select pg_temp.branch_patch('private.roster_may_assign(uuid, uuid, uuid)',
  E'private.has_role(p_organisation_id, array[''owner'', ''admin'', ''ops_manager''])\n',
  E'private.has_role(p_organisation_id, array[''owner'', ''admin'', ''ops_manager''])\n      or ( -- 4.3c\n        private.branch_acting(p_organisation_id, p_worker_id)\n        and p_site_id in (select private.my_branch_site_ids(p_organisation_id))\n      )\n');
select pg_temp.branch_patch('private.assign_worker_to_shift(uuid, uuid, date, uuid)',
  'or private.is_line_manager_in(p_organisation_id)
    ) then',
  'or private.is_line_manager_in(p_organisation_id)
      or private.branch_acting(p_organisation_id) -- 4.3c
    ) then');
select pg_temp.branch_patch('private.remove_assignment(uuid, uuid, text)',
  'or private.is_line_manager_in(p_organisation_id)
    ) then',
  'or private.is_line_manager_in(p_organisation_id)
      or private.branch_acting(p_organisation_id) -- 4.3c
    ) then');
select pg_temp.branch_patch('private.require_site_roster_role(uuid, uuid)',
  'or private.is_line_manager_in(p_organisation_id)
  ) then',
  'or private.is_line_manager_in(p_organisation_id)
    or (private.branch_acting(p_organisation_id) -- 4.3c
      and p_site_id in (select private.my_branch_site_ids(p_organisation_id)))
  ) then');
select pg_temp.branch_patch('private.roster_site_scope(uuid, uuid)',
  E'  if private.has_role(p_organisation_id, array[''owner'', ''admin'', ''ops_manager'']) then\n',
  E'  if private.branch_acting(p_organisation_id) then -- 4.3c\n    return case when p_site_id in (select private.my_branch_site_ids(p_organisation_id))\n      then ''branch'' end;\n  end if;\n  if private.has_role(p_organisation_id, array[''owner'', ''admin'', ''ops_manager'']) then\n');
-- A week with anyone from outside their branches, now or in the version before, is someone
-- else's to publish (it would tell those people's shifts to this manager).
select pg_temp.branch_patch('private.publish_roster(uuid, uuid, date, boolean)',
  '  -- Places still open:',
  '  if v_scope = ''branch'' and exists ( -- 4.3c
    select 1
    from jsonb_array_elements(v_snapshot || coalesce(v_prev.snapshot, ''[]''::jsonb)) e
    where (e ->> ''w'')::uuid not in (select private.my_branch_worker_ids(p_organisation_id))
  ) then
    raise exception ''This week has people from outside your branches. Ask an owner or another operations manager to publish it.''
      using errcode = ''MLBH7'';
  end if;

  -- Places still open:');
select pg_temp.branch_patch('private.log_audit_impl(uuid, text, text, uuid, jsonb, jsonb, text)',
  'array[''owner'', ''admin'', ''hr'', ''finance'', ''ops_manager'', ''line_manager'']
  ) then',
  'array[''owner'', ''admin'', ''hr'', ''finance'', ''ops_manager'', ''line_manager'']
  ) and not private.branch_acting(p_organisation_id) /* 4.3c */ then');

-- ---------------------------------------------------------------------------------------------
-- The branch functions
-- ---------------------------------------------------------------------------------------------

-- Every one starts here: a limited manager of this company, with the part switched on.
create function private.branch_require(p_organisation_id uuid, p_part text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_on boolean;
begin
  if not private.is_branch_limited(p_organisation_id) then
    raise exception 'This is for managers limited to branches.' using errcode = '42501';
  end if;
  select case p_part when 'shifts' then o.shifts_enabled when 'people' then o.people_enabled end
  into v_on from public.organisations o where o.id = p_organisation_id;
  if not coalesce(v_on, false) then
    raise exception 'Your company has this part of the app switched off.' using errcode = 'MLAR1';
  end if;
end;
$$;

create function private.branch_mark(p_organisation_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform set_config('metalira.branch_act', coalesce(p_organisation_id::text, ''), true);
end;
$$;

create function private.branch_places(p_organisation_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'today', private.org_today(p_organisation_id),
    'time_zone', coalesce(o.timezone, 'Africa/Lagos'),
    'shifts', o.shifts_enabled,
    'people', o.people_enabled,
    'places', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name, s.id)
      from public.sites s
      where s.organisation_id = o.id
        and s.id in (select private.my_branch_site_ids(o.id))
    ), '[]'::jsonb)
  )
  from public.organisations o
  where o.id = p_organisation_id and private.is_branch_limited(p_organisation_id)
$$;

-- One branch's week. Someone from outside the manager's branches is counted, never named.
create function private.branch_rota(p_organisation_id uuid, p_site_id uuid, p_week_start date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_days jsonb;
  v_pub record;
begin
  perform private.branch_require(p_organisation_id, 'shifts');
  if p_site_id is null or p_site_id not in (select private.my_branch_site_ids(p_organisation_id)) then
    raise exception 'That branch wasn''t found.' using errcode = 'P0002';
  end if;
  if p_week_start is null or extract(isodow from p_week_start) <> 1 then
    raise exception 'A roster week starts on a Monday.' using errcode = '22023';
  end if;
  with mine as materialized (
    select w.id from private.my_branch_worker_ids(p_organisation_id) w(id)
  ),
  people as materialized (
    select a.id, s.post_id, a.shift_date, a.worker_id, a.starts_at, a.ends_at,
      a.worker_id in (select id from mine) as ours
    from public.shift_assignments a
    join public.shifts s on s.organisation_id = a.organisation_id and s.id = a.shift_id
    where a.organisation_id = p_organisation_id and a.site_id = p_site_id
      and a.status = 'assigned' and a.shift_date between p_week_start and p_week_start + 6
  ),
  needed as (
    select r.post_id, r.shift_date, r.required_count
    from private.required_shifts(p_organisation_id, p_week_start, p_week_start + 6) r
    where r.site_id = p_site_id
  ),
  slots as (
    select post_id, shift_date from needed
    union
    select post_id, shift_date from people
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'post_id', x.post_id, 'post_name', p.name, 'date', x.shift_date,
      'required', coalesce(n.required_count, 0),
      'others', (select count(*) from people q
        where q.post_id = x.post_id and q.shift_date = x.shift_date and not q.ours),
      'people', coalesce((
        select jsonb_agg(jsonb_build_object(
            'assignment_id', q.id, 'worker_id', q.worker_id,
            'name', w.first_name || ' ' || w.last_name,
            'starts_at', q.starts_at, 'ends_at', q.ends_at,
            'mine', q.worker_id in (select private.my_branch_own_ids(p_organisation_id)))
          order by w.first_name, w.last_name, q.id)
        from people q
        join public.workers w on w.id = q.worker_id and w.organisation_id = p_organisation_id
        where q.post_id = x.post_id and q.shift_date = x.shift_date and q.ours
      ), '[]'::jsonb)
    ) order by x.shift_date, p.name, x.post_id), '[]'::jsonb)
  into v_days
  from slots x
  join public.posts p on p.organisation_id = p_organisation_id and p.id = x.post_id
  left join needed n on n.post_id = x.post_id and n.shift_date = x.shift_date;

  select q.version, q.published_at into v_pub
  from public.roster_publications q
  where q.organisation_id = p_organisation_id and q.site_id = p_site_id and q.week_start = p_week_start
  order by q.version desc limit 1;

  return jsonb_build_object('slots', v_days, 'version', v_pub.version, 'published_at', v_pub.published_at);
end;
$$;

create function private.branch_assign_shift(
  p_organisation_id uuid, p_post_id uuid, p_shift_date date, p_worker_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  perform private.branch_require(p_organisation_id, 'shifts');
  if not exists (select 1 from public.posts p
    where p.organisation_id = p_organisation_id and p.id = p_post_id
      and p.site_id in (select private.my_branch_site_ids(p_organisation_id))) then
    raise exception 'That post wasn''t found.' using errcode = 'P0002';
  end if;
  if p_worker_id is null
    or p_worker_id not in (select private.my_branch_worker_ids(p_organisation_id)) then
    raise exception 'That employee wasn''t found.' using errcode = 'P0002';
  end if;
  if p_worker_id in (select private.my_branch_own_ids(p_organisation_id)) then
    raise exception 'You can''t change your own shifts. Ask an owner.' using errcode = '42501';
  end if;
  if not exists (select 1
    from public.worker_assignments a
    where a.organisation_id = p_organisation_id and a.worker_id = p_worker_id
      and a.site_id in (select private.my_branch_site_ids(p_organisation_id))
      and a.effective_from <= p_shift_date
      and (a.effective_to is null or a.effective_to > p_shift_date)) then
    raise exception 'That person isn''t at your branches on that day.' using errcode = '22023';
  end if;
  perform private.branch_mark(p_organisation_id);
  -- The other shift may be at a branch that isn't theirs: its post and time aren't said.
  begin
    v_result := private.assign_worker_to_shift(p_organisation_id, p_post_id, p_shift_date, p_worker_id);
  exception when sqlstate 'MLRS5' or sqlstate '23P01' then
    raise exception 'That person is already on another shift then.' using errcode = 'MLRS5';
  end;
  perform private.branch_mark(null);
  return v_result;
end;
$$;

create function private.branch_remove_shift(p_organisation_id uuid, p_assignment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.shift_assignments;
  v_result jsonb;
begin
  perform private.branch_require(p_organisation_id, 'shifts');
  select * into v_row from public.shift_assignments a
  where a.organisation_id = p_organisation_id and a.id = p_assignment_id;
  if v_row.id is null
    or v_row.site_id not in (select private.my_branch_site_ids(p_organisation_id))
    or v_row.worker_id not in (select private.my_branch_worker_ids(p_organisation_id)) then
    raise exception 'That assignment wasn''t found.' using errcode = 'P0002';
  end if;
  if v_row.worker_id in (select private.my_branch_own_ids(p_organisation_id)) then
    raise exception 'You can''t change your own shifts. Ask an owner.' using errcode = '42501';
  end if;
  perform private.branch_mark(p_organisation_id);
  v_result := private.remove_assignment(p_organisation_id, p_assignment_id);
  perform private.branch_mark(null);
  return v_result;
end;
$$;

create function private.branch_publish_rota(
  p_organisation_id uuid, p_site_id uuid, p_week_start date, p_dry_run boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  perform private.branch_require(p_organisation_id, 'shifts');
  if p_site_id is null or p_site_id not in (select private.my_branch_site_ids(p_organisation_id)) then
    raise exception 'That branch wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.branch_mark(p_organisation_id);
  v_result := private.publish_roster(p_organisation_id, p_site_id, p_week_start, p_dry_run);
  perform private.branch_mark(null);
  return v_result;
end;
$$;

-- Today at the branches: who is rostered there and whether they have clocked in. No locations.
create function private.branch_today(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_rows jsonb;
begin
  perform private.branch_require(p_organisation_id, 'shifts');
  select coalesce(jsonb_agg(jsonb_build_object(
      'assignment_id', a.id, 'name', w.first_name || ' ' || w.last_name, 'place', s.name,
      'post', p.name, 'starts_at', a.starts_at, 'ends_at', a.ends_at,
      'in_at', (select min(u.device_time) from public.punches u
        where u.organisation_id = a.organisation_id and u.shift_assignment_id = a.id and u.kind = 'in'),
      'out_at', (select max(u.device_time) from public.punches u
        where u.organisation_id = a.organisation_id and u.shift_assignment_id = a.id and u.kind = 'out')
    ) order by s.name, a.starts_at, w.first_name, w.last_name, a.id), '[]'::jsonb)
  into v_rows
  from public.shift_assignments a
  join public.workers w on w.organisation_id = a.organisation_id and w.id = a.worker_id
  join public.sites s on s.organisation_id = a.organisation_id and s.id = a.site_id
  join public.shifts h on h.organisation_id = a.organisation_id and h.id = a.shift_id
  join public.posts p on p.organisation_id = a.organisation_id and p.id = h.post_id
  where a.organisation_id = p_organisation_id and a.status = 'assigned'
    and a.shift_date = private.org_today(p_organisation_id)
    and a.site_id in (select private.my_branch_site_ids(p_organisation_id))
    and a.worker_id in (select private.my_branch_worker_ids(p_organisation_id));
  return v_rows;
end;
$$;

-- Timesheet days worked at a branch by its people. Rebuilt from the clock-ins first, as the
-- Timesheets screen does.
create function private.branch_hours(p_organisation_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_workers uuid[];
  v_rows jsonb;
begin
  perform private.branch_require(p_organisation_id, 'people');
  perform private.branch_require(p_organisation_id, 'shifts');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 31 then
    raise exception 'Choose up to 31 days.' using errcode = '22023';
  end if;
  v_workers := array(select private.my_branch_worker_ids(p_organisation_id));
  if cardinality(v_workers) > 0 then
    perform private.timesheet_refresh(p_organisation_id, p_from, p_to, v_workers);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', l.id, 'name', w.first_name || ' ' || w.last_name, 'date', l.work_date, 'place', s.name,
      'worked_minutes', l.worked_minutes, 'ot_minutes', l.ot_minutes, 'late_minutes', l.late_minutes,
      'early_minutes', l.early_minutes, 'exceptions', l.exceptions, 'status', l.status,
      'needs_review', l.needs_review,
      'mine', l.worker_id in (select private.my_branch_own_ids(p_organisation_id))
    ) order by (l.status not in ('pending', 'disputed')), l.work_date, w.first_name, w.last_name, l.id), '[]'::jsonb)
  into v_rows
  from public.timesheet_lines l
  join public.workers w on w.organisation_id = l.organisation_id and w.id = l.worker_id
  join public.sites s on s.organisation_id = l.organisation_id and s.id = l.site_id
  where l.organisation_id = p_organisation_id and l.work_date between p_from and p_to
    and l.worker_id = any (v_workers)
    and l.site_id in (select private.my_branch_site_ids(p_organisation_id));
  return v_rows;
end;
$$;

create function private.branch_decide_hours(
  p_organisation_id uuid, p_line_id uuid, p_decision text, p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_line public.timesheet_lines;
  v_result jsonb;
begin
  perform private.branch_require(p_organisation_id, 'people');
  perform private.branch_require(p_organisation_id, 'shifts');
  if p_decision is null or p_decision not in ('approved', 'rejected') then
    raise exception 'Approve or reject.' using errcode = '22023';
  end if;
  select * into v_line from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id;
  if v_line.id is null or v_line.site_id is null
    or v_line.site_id not in (select private.my_branch_site_ids(p_organisation_id))
    or v_line.worker_id not in (select private.my_branch_worker_ids(p_organisation_id)) then
    raise exception 'That timesheet day wasn''t found.' using errcode = 'P0002';
  end if;
  if v_line.worker_id in (select private.my_branch_own_ids(p_organisation_id)) then
    raise exception 'You can''t decide your own timesheet.' using errcode = 'MLTA1';
  end if;
  -- A disputed day, or one whose times need a look, is decided with the dispute and the clock-ins
  -- in view, on the Timesheets screen. Rebuilt first, so the check is of the day as it now is.
  perform private.timesheet_refresh(p_organisation_id, v_line.work_date, v_line.work_date,
    array[v_line.worker_id]);
  if exists (select 1 from public.timesheet_lines l
    where l.organisation_id = p_organisation_id and l.id = p_line_id
      and (l.status = 'disputed' or l.needs_review)) then
    raise exception 'This day is disputed or needs a closer look. An owner or another manager decides it on Timesheets.'
      using errcode = '42501';
  end if;
  perform private.branch_mark(p_organisation_id);
  if p_decision = 'approved' then
    v_result := private.approve_timesheet_line(p_organisation_id, p_line_id, p_reason);
  else
    v_result := private.reject_timesheet_line(p_organisation_id, p_line_id, p_reason);
  end if;
  -- The day must still be at their branch once rebuilt from the clock-ins.
  if not exists (select 1 from public.timesheet_lines l
    where l.organisation_id = p_organisation_id and l.id = p_line_id
      and l.site_id in (select private.my_branch_site_ids(p_organisation_id))) then
    raise exception 'This day changed since you opened it. Check it again.' using errcode = 'MLTA7';
  end if;
  perform private.branch_mark(null);
  return v_result;
end;
$$;

-- Leave of the branch people: names, type, dates and status, as an operations manager sees it.
create function private.branch_leave(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_rows jsonb;
begin
  perform private.branch_require(p_organisation_id, 'people');
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'name', w.first_name || ' ' || w.last_name, 'type', t.name,
      'start_date', r.start_date, 'end_date', r.end_date, 'days', r.days, 'half', r.half,
      'status', r.status,
      'can_decide', r.status = 'pending_line_manager'
        and r.worker_id not in (select private.my_branch_own_ids(p_organisation_id))
        and not private.leave_has_line_manager(p_organisation_id, r.worker_id)
    ) order by (r.status <> 'pending_line_manager'), r.start_date, w.first_name, w.last_name, r.id), '[]'::jsonb)
  into v_rows
  from public.leave_requests r
  join public.workers w on w.organisation_id = r.organisation_id and w.id = r.worker_id
  join public.leave_types t on t.organisation_id = r.organisation_id and t.id = r.leave_type_id
  where r.organisation_id = p_organisation_id
    and r.worker_id in (select private.my_branch_worker_ids(p_organisation_id))
    and r.status in ('pending_line_manager', 'pending_hr', 'approved')
    and r.end_date >= private.org_today(p_organisation_id) - 30;
  return v_rows;
end;
$$;

create function private.branch_decide_leave(
  p_organisation_id uuid, p_request_id uuid, p_decision text, p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_result jsonb;
begin
  perform private.branch_require(p_organisation_id, 'people');
  select r.worker_id into v_worker from public.leave_requests r
  where r.organisation_id = p_organisation_id and r.id = p_request_id;
  if v_worker is null
    or v_worker not in (select private.my_branch_worker_ids(p_organisation_id)) then
    raise exception 'That leave request wasn''t found.' using errcode = 'P0002';
  end if;
  if v_worker in (select private.my_branch_own_ids(p_organisation_id)) then
    raise exception 'You can''t decide your own leave.' using errcode = 'MLLQ6';
  end if;
  perform private.branch_mark(p_organisation_id);
  v_result := private.decide_leave_line_manager(p_organisation_id, p_request_id, p_decision, p_note, false);
  perform private.branch_mark(null);
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Wrappers, grants and the wall
-- ---------------------------------------------------------------------------------------------

create function public.branch_places(p_organisation_id uuid) returns jsonb
  language sql stable security invoker set search_path = ''
  as $$ select private.branch_places(p_organisation_id) $$;
create function public.branch_rota(p_organisation_id uuid, p_site_id uuid, p_week_start date) returns jsonb
  language sql stable security invoker set search_path = ''
  as $$ select private.branch_rota(p_organisation_id, p_site_id, p_week_start) $$;
create function public.branch_assign_shift(p_organisation_id uuid, p_post_id uuid, p_shift_date date, p_worker_id uuid)
  returns jsonb language sql volatile security invoker set search_path = ''
  as $$ select private.branch_assign_shift(p_organisation_id, p_post_id, p_shift_date, p_worker_id) $$;
create function public.branch_remove_shift(p_organisation_id uuid, p_assignment_id uuid) returns jsonb
  language sql volatile security invoker set search_path = ''
  as $$ select private.branch_remove_shift(p_organisation_id, p_assignment_id) $$;
create function public.branch_publish_rota(p_organisation_id uuid, p_site_id uuid, p_week_start date, p_dry_run boolean default false)
  returns jsonb language sql volatile security invoker set search_path = ''
  as $$ select private.branch_publish_rota(p_organisation_id, p_site_id, p_week_start, p_dry_run) $$;
create function public.branch_today(p_organisation_id uuid) returns jsonb
  language sql stable security invoker set search_path = ''
  as $$ select private.branch_today(p_organisation_id) $$;
create function public.branch_hours(p_organisation_id uuid, p_from date, p_to date) returns jsonb
  language sql volatile security invoker set search_path = ''
  as $$ select private.branch_hours(p_organisation_id, p_from, p_to) $$;
create function public.branch_decide_hours(p_organisation_id uuid, p_line_id uuid, p_decision text, p_reason text default null)
  returns jsonb language sql volatile security invoker set search_path = ''
  as $$ select private.branch_decide_hours(p_organisation_id, p_line_id, p_decision, p_reason) $$;
create function public.branch_leave(p_organisation_id uuid) returns jsonb
  language sql stable security invoker set search_path = ''
  as $$ select private.branch_leave(p_organisation_id) $$;
create function public.branch_decide_leave(p_organisation_id uuid, p_request_id uuid, p_decision text, p_note text default null)
  returns jsonb language sql volatile security invoker set search_path = ''
  as $$ select private.branch_decide_leave(p_organisation_id, p_request_id, p_decision, p_note) $$;

revoke all on function private.branch_require(uuid, text), private.branch_mark(uuid)
  from public, anon, authenticated;

do $$
declare
  f text;
begin
  foreach f in array array[
    'branch_places(uuid)', 'branch_rota(uuid, uuid, date)', 'branch_assign_shift(uuid, uuid, date, uuid)',
    'branch_remove_shift(uuid, uuid)', 'branch_publish_rota(uuid, uuid, date, boolean)', 'branch_today(uuid)',
    'branch_hours(uuid, date, date)', 'branch_decide_hours(uuid, uuid, text, text)', 'branch_leave(uuid)',
    'branch_decide_leave(uuid, uuid, text, text)'
  ] loop
    execute format('revoke all on function public.%s, private.%s from public, anon', f, f);
    execute format('grant execute on function public.%s, private.%s to authenticated', f, f);
  end loop;
end;
$$;

select pg_temp.branch_patch('private.request_gate()',
  '''/rpc/branch_staff'', ',
  '''/rpc/branch_staff'', ''/rpc/branch_places'', ''/rpc/branch_rota'', ''/rpc/branch_assign_shift'',
      ''/rpc/branch_remove_shift'', ''/rpc/branch_publish_rota'', ''/rpc/branch_today'', ''/rpc/branch_hours'',
      ''/rpc/branch_decide_hours'', ''/rpc/branch_leave'', ''/rpc/branch_decide_leave'', ');

drop function pg_temp.branch_patch(regprocedure, text, text);

-- ---------------------------------------------------------------------------------------------
-- Files and live messages: closed to a limited login, their own included
-- ---------------------------------------------------------------------------------------------
-- Storage and Realtime don't pass the request gate, and some of their rules rest on "my own
-- record". None of a limited manager's pages reads a file, so all of it closes.

create function private.branch_limited_login()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.memberships m where m.user_id = auth.uid() and m.branch_limited)
$$;
revoke all on function private.branch_limited_login() from public, anon;
grant execute on function private.branch_limited_login() to authenticated;

create policy branch_limit_closed on storage.objects as restrictive for all to authenticated
  using (not (select private.branch_limited_login()))
  with check (not (select private.branch_limited_login()));
create policy branch_limit_closed on realtime.messages as restrictive for all to authenticated
  using (not (select private.branch_limited_login()))
  with check (not (select private.branch_limited_login()));

-- ---------------------------------------------------------------------------------------------
-- Choosing a manager's branches: an owner or super admin, on screen
-- ---------------------------------------------------------------------------------------------

-- The database records that the owners are to be told, so a change made by calling the function
-- directly is emailed too (the server sends it at once from the screen, else the daily job).
alter table public.memberships
  add column branch_notice_at timestamptz,
  add column branch_notice_by uuid;
comment on column public.memberships.branch_notice_at is
  'Slice 4.3c: set when a signed-in person changes the branch limit; cleared once every owner is emailed.';

do $$
declare
  v_def text := pg_get_functiondef('private.set_branch_limit(uuid, uuid, boolean, uuid[])'::regprocedure);
  v_old text := '  update public.memberships set branch_limited = p_limited, packs = packs where id = v_member.id;';
  v_new text := '  if p_limited and auth.uid() is not null then
    if v_member.user_id = auth.uid() then
      raise exception ''You can''''t limit yourself to branches.'' using errcode = ''MLBH8'';
    end if;
    if exists (select 1 from private.platform_admins p
      where p.user_id = v_member.user_id and p.removed_at is null) then
      raise exception ''This login can''''t be limited to branches. Use a different email address.''
        using errcode = ''MLBH8'';
    end if;
    -- Without the check before every request, the limit would not hold.
    if not exists (
      select 1 from pg_catalog.pg_db_role_setting s
      join pg_catalog.pg_roles r on r.oid = s.setrole
      where r.rolname = ''authenticator''
        and ''pgrst.db_pre_request=public.request_gate'' = any (s.setconfig)
    ) then
      raise exception ''Branch limits aren''''t ready on this system. Tell Metalira support.''
        using errcode = ''MLBH8'';
    end if;
  end if;
' || '  update public.memberships set branch_limited = p_limited, packs = packs,
    branch_notice_at = case when auth.uid() is null then branch_notice_at else clock_timestamp() end,
    branch_notice_by = coalesce(auth.uid(), branch_notice_by)
  where id = v_member.id;';
begin
  if length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) then
    raise exception 'Slice 4.3c: set_branch_limit is not as expected';
  end if;
  execute replace(v_def, v_old, v_new);
end;
$$;

create function public.set_branch_limit(
  p_organisation_id uuid, p_membership_id uuid, p_limited boolean, p_site_ids uuid[]
)
returns void
language sql
security invoker
set search_path = ''
as $$ select private.set_branch_limit(p_organisation_id, p_membership_id, p_limited, p_site_ids) $$;
revoke all on function public.set_branch_limit(uuid, uuid, boolean, uuid[]) from public, anon;
grant execute on function public.set_branch_limit(uuid, uuid, boolean, uuid[]),
  private.set_branch_limit(uuid, uuid, boolean, uuid[]) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Email
-- ---------------------------------------------------------------------------------------------

-- Also the address on the employee record linked to a limited login. With a company given (client
-- documents), only that company's limited managers count.
drop function public.email_closed_to(text);
drop function private.email_closed_to(text);
create function private.email_closed_to(p_email text, p_organisation_id uuid default null)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    join auth.users u on u.id = m.user_id
    left join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
    where m.branch_limited and (p_organisation_id is null or m.organisation_id = p_organisation_id)
      and lower(btrim(p_email)) in (lower(u.email), lower(w.email))
  )
$$;
create function public.email_closed_to(p_email text, p_organisation_id uuid default null)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$ select private.email_closed_to(p_email, p_organisation_id) $$;
revoke all on function public.email_closed_to(text, uuid), private.email_closed_to(text, uuid)
  from public, anon, authenticated;
grant execute on function public.email_closed_to(text, uuid), private.email_closed_to(text, uuid)
  to service_role;

-- The limited managers who may hear about this worker: the worker is at one of their branches
-- and isn't them. For the server, which sends the leave request email.
create function private.branch_leave_deciders(p_organisation_id uuid, p_worker_id uuid)
returns table (user_id uuid, email text)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct m.user_id, u.email::text
  from public.memberships m
  join auth.users u on u.id = m.user_id
  join public.organisations o on o.id = m.organisation_id and o.people_enabled
  join public.manager_branches b on b.organisation_id = m.organisation_id and b.membership_id = m.id
  join public.worker_assignments a on a.organisation_id = b.organisation_id and a.site_id = b.site_id
  join public.workers w on w.organisation_id = a.organisation_id and w.id = a.worker_id
  where m.organisation_id = p_organisation_id and m.branch_limited
    and u.email_confirmed_at is not null
    and a.worker_id = p_worker_id and w.status <> 'ended'
    and m.worker_id is distinct from p_worker_id
    and lower(btrim(coalesce(w.email, ''))) <> lower(u.email)
    and a.effective_from <= private.org_today(p_organisation_id)
    and (a.effective_to is null or a.effective_to > private.org_today(p_organisation_id))
$$;

create function public.branch_leave_deciders(p_organisation_id uuid, p_worker_id uuid)
returns table (user_id uuid, email text)
language sql
stable
security invoker
set search_path = ''
as $$ select * from private.branch_leave_deciders(p_organisation_id, p_worker_id) $$;
revoke all on function private.branch_leave_deciders(uuid, uuid), public.branch_leave_deciders(uuid, uuid)
  from public, anon, authenticated;
grant execute on function private.branch_leave_deciders(uuid, uuid), public.branch_leave_deciders(uuid, uuid)
  to service_role;

notify pgrst, 'reload config';
notify pgrst, 'reload schema';
