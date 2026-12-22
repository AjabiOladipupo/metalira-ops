-- Slice 12.9: time and attendance by group (docs/PHASE_12.md 12.9).
--
-- 1. public.attendance_settings: "clocks in" or "doesn't clock in" for one person, a staff
--    category, a department or an office, from a date. Dated versions, insert-only: the newest
--    version from a day or before says what holds that day, so each version overrides what was
--    said before from its own date on. 'follow' takes a setting away again. Nobody has one until
--    someone says so: existing companies see no change.
-- 2. private.attendance_moves: the department and category a person had, and where a department
--    sat, before a change made while the company has settings. The settings are dated; with this
--    the groups are too, so a past day is always answered as it stood.
-- 3. private.attendance_answers(org, people, days): the one answer to "does this person clock in
--    on this date?", for any list. A person's own setting wins, then their category, then their
--    department (its own, else the nearest above it), then the office they are mapped to.
--    private.attendance_off and private.clocks_in are the same answer for one person and day;
--    private.attendance_off_ranges is the same answer as dates.
-- 4. Two rules every route keeps, in the database: nobody paid by the day or hour is off
--    (MLTG2, they would be paid nothing), and nobody who is off holds a shift (MLTG3, MLTG9).
--    Checked when a setting is made and whenever someone's department, category, office, pay rate
--    or dates change, or a department moves, on every date ahead where an answer can change.
--    Who is paid by the day or hour is named only to someone who sees pay, never to a Lira card.
-- 5. set_attendance: owner, super admin and HR; never through Lira (MLTG0); never on one's own
--    record (MLTG5). A group one belongs to may be set, but the person setting it stays as they
--    were: their own answer is written down beside it. One's own category is refused on every
--    route (MLTG6), and so is a move that would change one's own answer (MLTG7).
-- 6. Readers: my_attendance (the worker app and My time), attendance_off_people (rotas, checks),
--    person_attendance (the person page).
-- 7. Restated from their latest definitions with the lines marked "12.9" only:
--    record_punch, my_clock_context, shift_assignments_guard, copy_last_week, crew_today,
--    rotation_plan_context, payroll_run_inputs, bulk_map_workers, leave_count_days,
--    my_leave_calendar, approve_payroll_run, pay_change_start; 7.0's labour_cost_split (whole) and
--    labour_cost_lines (one more column), and 7.5's copy labour_cost_rows_all.
--
-- Refusals: MLTG0 through Lira; MLTG1 the history is kept; MLTG2 paid by the day or hour; MLTG3
-- booked on shifts; MLTG4 the target or date isn't usable; MLTG5 one's own setting; MLTG6 one's
-- own category; MLTG7 a move that changes one's own answer; MLTG8 nothing would change; MLTG9 a
-- shift for someone who is off; MLTGA a clock-in by someone who is off.

-- ---------------------------------------------------------------------------------------------
-- 1. attendance_settings
-- ---------------------------------------------------------------------------------------------

create table public.attendance_settings (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  -- One count for the whole company: of two versions for the same target, the higher is newer.
  version integer not null constraint attendance_settings_version check (version >= 1),
  scope text not null
    constraint attendance_settings_scope check (scope in ('worker', 'category', 'department', 'site')),
  worker_id uuid,
  category public.worker_category,
  -- No foreign key: a department can still be deleted, and its history stays, with its name.
  department_id uuid,
  department_name text,
  site_id uuid,
  attendance text not null
    constraint attendance_settings_attendance check (attendance in ('on', 'off', 'follow')),
  effective_from date not null
    constraint attendance_settings_from check (effective_from between '2000-01-01' and '2100-12-31'),
  -- Written beside a group's setting to keep the person who made it as they were.
  keeps_own boolean not null default false,
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint attendance_settings_target check (
    (scope = 'worker') = (worker_id is not null)
    and (scope = 'category') = (category is not null)
    and (scope = 'department') = (department_id is not null)
    and (scope = 'department') = (department_name is not null)
    and (scope = 'site') = (site_id is not null)
  ),
  constraint attendance_settings_keeps_own check (not keeps_own or scope = 'worker'),
  constraint attendance_settings_organisation_id_id_key unique (organisation_id, id),
  constraint attendance_settings_version_key unique (organisation_id, version),
  constraint attendance_settings_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint attendance_settings_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id)
);

create index attendance_settings_worker_idx on public.attendance_settings (organisation_id, worker_id)
  where worker_id is not null;
create index attendance_settings_site_idx on public.attendance_settings (organisation_id, site_id)
  where site_id is not null;

comment on table public.attendance_settings is
  'Who clocks in and who doesn''t, by person, staff category, department or office, from a date (slice 12.9). Insert-only versions: the newest from a day or before holds that day. Written only by set_attendance.';

create function private.attendance_settings_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'Who clocks in is kept as it was written. Add a change instead.'
      using errcode = 'MLTG1';
  end if;
  new.created_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function private.attendance_settings_guard() from public, anon, authenticated;

create trigger attendance_settings_stamp before insert or update on public.attendance_settings
  for each row execute function private.attendance_settings_guard();
create trigger attendance_settings_guard before delete on public.attendance_settings
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.attendance_settings_guard();
create trigger attendance_settings_no_truncate before truncate on public.attendance_settings
  for each statement execute function private.append_only_no_truncate();
alter table public.attendance_settings enable always trigger attendance_settings_stamp;
alter table public.attendance_settings enable always trigger attendance_settings_guard;
alter table public.attendance_settings enable always trigger attendance_settings_no_truncate;

alter table public.attendance_settings enable row level security;
create policy attendance_settings_select on public.attendance_settings
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager'])));
create policy attendance_settings_area on public.attendance_settings as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['people'])));
revoke all on table public.attendance_settings from anon, authenticated, service_role;
grant select on table public.attendance_settings to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('attendance_settings', '{people}', '{people}', null, false, null);

create trigger attendance_settings_area_ins after insert on public.attendance_settings
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger attendance_settings_area_upd after update on public.attendance_settings
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger attendance_settings_area_del after delete on public.attendance_settings
  referencing old table as old_rows
  for each statement when (not private.deleting_company())
  execute function private.area_write_guard();
alter table public.attendance_settings enable always trigger attendance_settings_area_ins;
alter table public.attendance_settings enable always trigger attendance_settings_area_upd;
alter table public.attendance_settings enable always trigger attendance_settings_area_del;

-- ---------------------------------------------------------------------------------------------
-- 2. attendance_moves
-- ---------------------------------------------------------------------------------------------

-- What held before a change, up to the day before moved_on. Written by triggers only, and only
-- while the company has a setting: a setting never starts in the past, so nothing earlier matters.
create table private.attendance_moves (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id),
  moved_on date not null,
  worker_id uuid,
  old_department_id uuid,
  old_category public.worker_category,
  department_id uuid,
  old_parent_id uuid,
  created_at timestamptz not null default clock_timestamp(),
  constraint attendance_moves_target check ((worker_id is null) <> (department_id is null))
);

create index attendance_moves_worker_idx
  on private.attendance_moves (organisation_id, worker_id, moved_on, id) where worker_id is not null;
create index attendance_moves_department_idx
  on private.attendance_moves (organisation_id, department_id, moved_on, id)
  where department_id is not null;

revoke all on table private.attendance_moves from public, anon, authenticated, service_role;

comment on table private.attendance_moves is
  'The department and category a person had, and where a department sat, before a change (slice 12.9), so a past day is answered as it stood.';

-- ---------------------------------------------------------------------------------------------
-- 3. The answer
-- ---------------------------------------------------------------------------------------------

create function private.attendance_in_use(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.attendance_settings s where s.organisation_id = p_organisation_id
  )
$$;

revoke all on function private.attendance_in_use(uuid) from public, anon, authenticated;

-- Each person on each day: off or not, and what says so (worker, category, department, site; null
-- when nothing does, which is on). p_version: only the versions up to that one (null: all), so a
-- change can be compared with what held before it.
-- p_worker_ids and p_days are pairs (the same length), so people who change on different days are
-- asked about their own days only. attendance_answers below asks about everyone on every day.
create function private.attendance_at(
  p_organisation_id uuid, p_worker_ids uuid[], p_days date[], p_version integer default null
)
returns table (worker_id uuid, day date, off boolean, source text, source_id text)
language sql
stable
security definer
set search_path = ''
as $$
  with recursive pairs as (
    select distinct x.w, x.d as day from unnest(p_worker_ids, p_days) as x(w, d)
    where x.w is not null and x.d is not null
  ),
  days as (
    select distinct p.day from pairs p
  ),
  held as (
    select distinct on (d.day, s.scope, s.category, s.department_id, s.site_id)
      d.day, s.scope, s.category, s.department_id, s.site_id, s.attendance
    from days d
    join public.attendance_settings s
      on s.organisation_id = p_organisation_id and s.effective_from <= d.day
      and (p_version is null or s.version <= p_version)
      and s.scope <> 'worker'
    order by d.day, s.scope, s.category, s.department_id, s.site_id, s.version desc
  ),
  says as (
    select h.* from held h where h.attendance <> 'follow'
  ),
  people as (
    select w.id, d.day,
      case when m.id is null then w.department_id else m.old_department_id end as department_id,
      case when m.id is null then w.category else m.old_category end as category,
      own.attendance as own
    from pairs d
    join public.workers w on w.organisation_id = p_organisation_id and w.id = d.w
    left join lateral (
      select nullif(s.attendance, 'follow') as attendance
      from public.attendance_settings s
      where s.organisation_id = p_organisation_id and s.worker_id = d.w
        and s.effective_from <= d.day and (p_version is null or s.version <= p_version)
      order by s.version desc
      limit 1
    ) own on true
    left join lateral (
      select x.id, x.old_department_id, x.old_category
      from private.attendance_moves x
      where x.organisation_id = p_organisation_id and x.worker_id = w.id and x.moved_on > d.day
      order by x.moved_on, x.id
      limit 1
    ) m on true
  ),
  -- Each department up to the top, as the tree stood that day. The step limit only stops a loop,
  -- which the departments guard already refuses.
  up as (
    select distinct p.day, p.department_id as start_id, p.department_id as at_id, 0 as step
    from people p
    where p.department_id is not null and exists (select 1 from says s where s.scope = 'department')
    union all
    select u.day, u.start_id, n.parent_id, u.step + 1
    from up u
    cross join lateral (
      select case when m.id is null then d.parent_id else m.old_parent_id end as parent_id
      from (select 1) one
      left join public.departments d on d.organisation_id = p_organisation_id and d.id = u.at_id
      left join lateral (
        select x.id, x.old_parent_id
        from private.attendance_moves x
        where x.organisation_id = p_organisation_id and x.department_id = u.at_id
          and x.moved_on > u.day
        order by x.moved_on, x.id
        limit 1
      ) m on true
    ) n
    where n.parent_id is not null and u.step < 10
  ),
  by_department as (
    select distinct on (u.day, u.start_id) u.day, u.start_id, u.at_id, s.attendance
    from up u
    join says s on s.scope = 'department' and s.day = u.day and s.department_id = u.at_id
    order by u.day, u.start_id, u.step
  ),
  by_office as (
    select distinct on (a.worker_id, p.day) a.worker_id, p.day, a.site_id
    from people p
    join public.worker_assignments a
      on a.organisation_id = p_organisation_id and a.worker_id = p.id
      and a.effective_from <= p.day and (a.effective_to is null or a.effective_to >= p.day)
    join public.sites si
      on si.organisation_id = p_organisation_id and si.id = a.site_id and si.kind = 'office'
    where exists (select 1 from says s where s.scope = 'site')
    order by a.worker_id, p.day, a.effective_from desc, a.id
  )
  select p.id, p.day,
    coalesce(p.own, c.attendance, d.attendance, f.attendance, 'on') = 'off',
    case
      when p.own is not null then 'worker'
      when c.attendance is not null then 'category'
      when d.attendance is not null then 'department'
      when f.attendance is not null then 'site'
    end,
    case
      when p.own is not null then p.id::text
      when c.attendance is not null then p.category::text
      when d.attendance is not null then d.at_id::text
      when f.attendance is not null then f.site_id::text
    end
  from people p
  left join says c on c.scope = 'category' and c.day = p.day and c.category = p.category
  left join by_department d on d.day = p.day and d.start_id = p.department_id
  left join by_office b on b.day = p.day and b.worker_id = p.id
  left join says f on f.scope = 'site' and f.day = p.day and f.site_id = b.site_id
$$;

revoke all on function private.attendance_at(uuid, uuid[], date[], integer)
  from public, anon, authenticated;

-- The same for every one of these people (null: everyone) on every one of these days.
create function private.attendance_answers(
  p_organisation_id uuid, p_worker_ids uuid[], p_days date[], p_version integer default null
)
returns table (worker_id uuid, day date, off boolean, source text, source_id text)
language sql
stable
security definer
set search_path = ''
as $$
  select a.*
  from (
    select array_agg(w.id) as ws, array_agg(d.day) as ds
    from public.workers w
    cross join (select distinct x as day from unnest(p_days) x where x is not null) d
    where w.organisation_id = p_organisation_id
      and (p_worker_ids is null or w.id = any (p_worker_ids))
  ) p
  cross join lateral private.attendance_at(p_organisation_id, p.ws, p.ds, p_version) a
$$;

revoke all on function private.attendance_answers(uuid, uuid[], date[], integer)
  from public, anon, authenticated;

-- Whether attendance is off for this person that day by a setting (the company's Shifts switch
-- apart).
create function private.attendance_off(p_organisation_id uuid, p_worker_id uuid, p_day date)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.attendance_in_use(p_organisation_id) then
    return false;
  end if;
  return coalesce((
    select a.off from private.attendance_answers(p_organisation_id, array[p_worker_id], array[p_day]) a
  ), false);
end;
$$;

revoke all on function private.attendance_off(uuid, uuid, date) from public, anon, authenticated;

-- "Does this person clock in on this date?" The company's Shifts switch wins.
create function private.clocks_in(p_organisation_id uuid, p_worker_id uuid, p_day date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.org_shifts_enabled(p_organisation_id)
    and not private.attendance_off(p_organisation_id, p_worker_id, p_day)
$$;

revoke all on function private.clocks_in(uuid, uuid, date) from public, anon, authenticated;

-- The days from p_from on which a person's answer, or whether it matters, can change: between two
-- of them nothing does. p_worker_ids null: everyone's.
create function private.attendance_person_breaks(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date
)
returns table (worker_id uuid, day date)
language sql
stable
security definer
set search_path = ''
as $$
  with people as (
    select w.id, w.start_date from public.workers w
    where w.organisation_id = p_organisation_id
      and (p_worker_ids is null or w.id = any (p_worker_ids))
  ),
  everyones as (
    select p_from as d
    union
    select s.effective_from from public.attendance_settings s
    where s.organisation_id = p_organisation_id and s.worker_id is null
    union
    select m.moved_on from private.attendance_moves m
    where m.organisation_id = p_organisation_id and m.worker_id is null
  )
  select p.id, e.d from people p cross join everyones e where e.d >= p_from
  union
  select s.worker_id, s.effective_from
  from public.attendance_settings s join people p on p.id = s.worker_id
  where s.organisation_id = p_organisation_id and s.effective_from >= p_from
  union
  select m.worker_id, m.moved_on
  from private.attendance_moves m join people p on p.id = m.worker_id
  where m.organisation_id = p_organisation_id and m.moved_on >= p_from
  union
  select a.worker_id, e.d
  from public.worker_assignments a
  join people p on p.id = a.worker_id
  cross join lateral (values (a.effective_from), (a.effective_to + 1)) as e(d)
  where a.organisation_id = p_organisation_id and a.site_id is not null and e.d >= p_from
    and exists (
      select 1 from public.attendance_settings s
      where s.organisation_id = p_organisation_id and s.scope = 'site'
    )
  union
  select r.worker_id, r.effective_from
  from public.pay_rates r join people p on p.id = r.worker_id
  where r.organisation_id = p_organisation_id and r.pay_type <> 'monthly'
    and r.effective_from >= p_from
  union
  select p.id, p.start_date from people p where p.start_date >= p_from
$$;

revoke all on function private.attendance_person_breaks(uuid, uuid[], date)
  from public, anon, authenticated;

-- The same days for all of them together.
create function private.attendance_breaks(p_organisation_id uuid, p_worker_ids uuid[], p_from date)
returns date[]
language sql
stable
security definer
set search_path = ''
as $$
  select array_agg(distinct b.day order by b.day)
  from private.attendance_person_breaks(p_organisation_id, p_worker_ids, p_from) b
$$;

revoke all on function private.attendance_breaks(uuid, uuid[], date) from public, anon, authenticated;

-- The same answer as dates: each run of days a person is off, inside p_from to p_to.
create function private.attendance_off_ranges(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_to date
)
returns table (worker_id uuid, from_date date, to_date date)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.attendance_in_use(p_organisation_id) then
    return;
  end if;
  return query
  with a as (
    select x.worker_id, x.day, x.off,
      lead(x.day) over (partition by x.worker_id order by x.day) - 1 as last_day
    from (
      select array_agg(b.worker_id) as ws, array_agg(b.day) as ds
      from private.attendance_person_breaks(p_organisation_id, p_worker_ids, p_from) b
      where b.day <= p_to
    ) p
    cross join lateral private.attendance_at(p_organisation_id, p.ws, p.ds) x
  ),
  g as (
    select a.*, count(*) filter (where not a.off)
      over (partition by a.worker_id order by a.day) as run
    from a
  )
  select g.worker_id, min(g.day),
    case when bool_or(g.last_day is null) then p_to else max(g.last_day) end
  from g
  where g.off
  group by g.worker_id, g.run;
end;
$$;

revoke all on function private.attendance_off_ranges(uuid, uuid[], date, date)
  from public, anon, authenticated;

-- The same for pay and labour cost: a day the person still holds a shift (one left on the day they
-- were moved) is a rostered day, never an off day, so working it is paid once (money review M1).
create function private.attendance_pay_off_ranges(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_to date
)
returns table (worker_id uuid, from_date date, to_date date)
language sql
stable
security definer
set search_path = ''
as $$
  with r as (
    select x.* from private.attendance_off_ranges(p_organisation_id, p_worker_ids, p_from, p_to) x
  ),
  starts as (
    select r.worker_id, r.from_date as run, r.to_date, r.from_date as day from r
    union
    select r.worker_id, r.from_date, r.to_date, a.shift_date + 1
    from r
    join public.shift_assignments a
      on a.organisation_id = p_organisation_id and a.worker_id = r.worker_id
      and a.status = 'assigned' and a.shift_date between r.from_date and r.to_date
  ),
  pieces as (
    select st.worker_id, st.day,
      -- Up to the day before the next shift: the next piece starts the day after it.
      coalesce(
        lead(st.day) over (partition by st.worker_id, st.run order by st.day) - 2, st.to_date
      ) as last_day
    from starts st
  )
  select p.worker_id, p.day, p.last_day from pieces p where p.day <= p.last_day
$$;

revoke all on function private.attendance_pay_off_ranges(uuid, uuid[], date, date)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. The two rules
-- ---------------------------------------------------------------------------------------------

-- Employed people paid by the day or hour on a day from p_from that they are off: they would be
-- paid nothing. The first such day each.
create function private.attendance_pay_conflicts(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date
)
returns table (worker_id uuid, day date)
language sql
stable
security definer
set search_path = ''
as $$
  select a.worker_id, min(a.day)
  from (
    select array_agg(b.worker_id) as ws, array_agg(b.day) as ds
    from private.attendance_person_breaks(p_organisation_id, p_worker_ids, p_from) b
  ) p
  cross join lateral private.attendance_at(p_organisation_id, p.ws, p.ds) a
  join public.workers w on w.organisation_id = p_organisation_id and w.id = a.worker_id
  where a.off
    and w.start_date <= a.day and (w.end_date is null or w.end_date >= a.day)
    and (w.status <> 'ended' or w.end_date is not null)
    and exists (
      select 1 from public.pay_rates r
      where r.organisation_id = p_organisation_id and r.worker_id = a.worker_id
        and r.pay_type <> 'monthly'
        and r.effective_from <= a.day and (r.effective_to is null or r.effective_to >= a.day)
    )
  group by a.worker_id
$$;

revoke all on function private.attendance_pay_conflicts(uuid, uuid[], date)
  from public, anon, authenticated;

-- Shifts someone holds from p_from on days they are off.
create function private.attendance_shift_conflicts(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date
)
returns table (worker_id uuid, first_day date, shifts integer)
language sql
stable
security definer
set search_path = ''
as $$
  with booked as materialized (
    select a.worker_id, a.shift_date
    from public.shift_assignments a
    where a.organisation_id = p_organisation_id and a.status = 'assigned'
      and a.shift_date >= p_from
      and (p_worker_ids is null or a.worker_id = any (p_worker_ids))
  )
  select b.worker_id, min(b.shift_date), count(*)::integer
  from (select array_agg(x.worker_id) as ws, array_agg(x.shift_date) as ds from booked x) p
  cross join lateral private.attendance_at(p_organisation_id, p.ws, p.ds) a
  join booked b on b.worker_id = a.worker_id and b.shift_date = a.day
  where a.off
  group by b.worker_id
$$;

revoke all on function private.attendance_shift_conflicts(uuid, uuid[], date)
  from public, anon, authenticated;

-- "Musa Ibrahim, Ada Obi and 3 more" (at most 5 names).
create function private.attendance_names(p_organisation_id uuid, p_worker_ids uuid[])
returns text
language sql
stable
security definer
set search_path = ''
as $$
  with n as (
    select btrim(w.first_name || ' ' || w.last_name) as name,
      row_number() over (order by w.last_name, w.first_name, w.id) as i,
      count(*) over () as total
    from public.workers w
    where w.organisation_id = p_organisation_id and w.id = any (p_worker_ids)
  ),
  shown as (
    select n.*, least(n.total, 5) as last from n where n.i <= 5
  )
  select string_agg(
    case
      when s.i = 1 then ''
      when s.i = s.last and s.total <= 5 then ' and '
      else ', '
    end || s.name, '' order by s.i
  ) || case when max(s.total) > 5 then ' and ' || (max(s.total) - 5)::text || ' more' else '' end
  from shown s
$$;

revoke all on function private.attendance_names(uuid, uuid[]) from public, anon, authenticated;

-- Whether this request comes from a Lira card. Fail closed: any card header at all, or headers that
-- can't be read, count as one (as private.confirm_payroll_approver_impl). One place, so other
-- functions that are never for Lira can ask it too.
create function private.from_lira_card()
returns boolean
language plpgsql
stable
set search_path = ''
as $$
begin
  return coalesce(
    nullif(current_setting('request.headers', true), '')::jsonb ? 'x-metalira-lira-card', false
  );
exception when others then
  return true;
end;
$$;

revoke all on function private.from_lira_card() from public, anon, authenticated;

-- Who may be told, by name, that someone is paid by the day or hour: the roles that see pay on
-- screen (owner, super admin, HR, Finance, with People or Payroll shown), and never through Lira.
create function private.may_name_pay_type(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.session_uid() is not null
    and private.has_role(p_organisation_id, array['owner', 'hr', 'finance'])
    and p_organisation_id not in (
      select private.hidden_all_area_org_ids(array['people', 'payroll'])
    )
    and not private.from_lira_card()
$$;

revoke all on function private.may_name_pay_type(uuid) from public, anon, authenticated;

create function private.assert_attendance_pay(p_organisation_id uuid, p_worker_ids uuid[], p_from date)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
  v_first date;
begin
  if not private.attendance_in_use(p_organisation_id) then
    return;
  end if;
  select array_agg(c.worker_id), min(c.day) into v_ids, v_first
  from private.attendance_pay_conflicts(p_organisation_id, p_worker_ids, p_from) c;
  if v_ids is not null and not coalesce(private.may_name_pay_type(p_organisation_id), false) then
    -- Security review M1: no names and no reason to someone who doesn't see pay.
    raise exception 'Someone here has to clock in, so this can''t be saved. Ask the owner or HR.'
      using errcode = 'MLTG2';
  end if;
  if v_ids is not null then
    raise exception 'Paid by the day or hour, so clocking in can''t be off from %: %. Move them to monthly pay first, or set clocking in to on for them.',
      to_char(v_first, 'FMDD Mon YYYY'), private.attendance_names(p_organisation_id, v_ids)
      using errcode = 'MLTG2';
  end if;
end;
$$;

revoke all on function private.assert_attendance_pay(uuid, uuid[], date)
  from public, anon, authenticated;

create function private.assert_attendance_shifts(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
  v_first date;
  v_shifts integer;
begin
  if not private.attendance_in_use(p_organisation_id) then
    return;
  end if;
  select array_agg(c.worker_id), min(c.first_day), sum(c.shifts)::integer
  into v_ids, v_first, v_shifts
  from private.attendance_shift_conflicts(p_organisation_id, p_worker_ids, p_from) c;
  if v_ids is not null then
    raise exception 'Still on % from %: %. Take them off the roster first, or choose a later date.',
      case when v_shifts = 1 then '1 shift' else v_shifts::text || ' shifts' end,
      to_char(v_first, 'FMDD Mon YYYY'), private.attendance_names(p_organisation_id, v_ids)
      using errcode = 'MLTG3';
  end if;
end;
$$;

revoke all on function private.assert_attendance_shifts(uuid, uuid[], date)
  from public, anon, authenticated;

-- Changes to one person (a move, a mapping, a pay rate, a shift) and changes to a group take turns,
-- so two changes that are each fine alone can't meet in a refused state. A person's change holds
-- the company's lock shared, so it never crosses a setting being made (even the first one), and,
-- once the company has settings, their own lock. Everything after reads what was saved meanwhile.
create function private.attendance_lock_person(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock_shared(
    hashtextextended('attendance:' || p_organisation_id::text, 0)
  );
  if not private.attendance_in_use(p_organisation_id) then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('attendance_worker:' || p_worker_id::text, 0));
  return true;
end;
$$;

revoke all on function private.attendance_lock_person(uuid, uuid) from public, anon, authenticated;

-- The person making the change: their own records in this company, however linked.
create function private.attendance_own_ids(p_organisation_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select array(
    select w.id from public.workers w
    where w.organisation_id = p_organisation_id
      and w.id in (select private.my_identity_worker_ids())
    order by w.id
  )
$$;

revoke all on function private.attendance_own_ids(uuid) from public, anon, authenticated;

-- Before a move: what the person making it answers from today on, kept for this transaction (the
-- first time only), so the check at the end compares with how it stood before any of it.
create function private.attendance_keep_own(p_organisation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_own uuid[];
begin
  if not private.attendance_in_use(p_organisation_id)
    or coalesce(nullif(current_setting('metalira.attendance_own', true), '')::jsonb ->> 'org', '')
      = p_organisation_id::text then
    return;
  end if;
  v_own := private.attendance_own_ids(p_organisation_id);
  if cardinality(v_own) = 0 then
    return;
  end if;
  perform set_config('metalira.attendance_own', jsonb_build_object(
    'org', p_organisation_id,
    'answers', (
      select jsonb_agg(jsonb_build_object('w', a.worker_id, 'd', a.day, 'off', a.off))
      from private.attendance_answers(p_organisation_id, v_own, private.attendance_breaks(
        p_organisation_id, v_own, private.org_today(p_organisation_id)
      )) a
    )
  )::text, true);
end;
$$;

revoke all on function private.attendance_keep_own(uuid) from public, anon, authenticated;

-- At the end of the transaction: nobody has switched their own clocking in by moving themselves
-- (department, office, or a department above them).
create function private.attendance_assert_own(p_organisation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kept jsonb := nullif(current_setting('metalira.attendance_own', true), '')::jsonb;
  v_own uuid[];
begin
  if v_kept is null or v_kept ->> 'org' is distinct from p_organisation_id::text then
    return;
  end if;
  v_own := private.attendance_own_ids(p_organisation_id);
  if exists (
    with was as (
      select (k ->> 'w')::uuid as w, (k ->> 'd')::date as d, (k ->> 'off')::boolean as off
      from jsonb_array_elements(coalesce(v_kept -> 'answers', '[]'::jsonb)) k
    )
    select 1
    from private.attendance_answers(p_organisation_id, v_own, array(
      select unnest(private.attendance_breaks(
        p_organisation_id, v_own, private.org_today(p_organisation_id)
      ))
      union
      select was.d from was
    )) a
    where a.off is distinct from (
      select was.off from was where was.w = a.worker_id and was.d <= a.day
      order by was.d desc limit 1
    )
    and exists (select 1 from was where was.w = a.worker_id)
  ) then
    raise exception 'This would change whether you clock in yourself, so someone else must do it.'
      using errcode = 'MLTG7';
  end if;
end;
$$;

revoke all on function private.attendance_assert_own(uuid) from public, anon, authenticated;

-- One's own staff category, on every route: it can decide whether one clocks in (review of 12.3).
create function private.workers_not_own_category()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(private.session_uid(), auth.uid()) is not null
    and old.id in (select private.my_identity_worker_ids()) then
    raise exception 'This is your own staff category, so someone else must change it.'
      using errcode = 'MLTG6';
  end if;
  return new;
end;
$$;

revoke all on function private.workers_not_own_category() from public, anon, authenticated;

create trigger workers_not_own_category before update on public.workers
  for each row when (new.category is distinct from old.category)
  execute function private.workers_not_own_category();
alter table public.workers enable always trigger workers_not_own_category;

create function private.workers_attendance_before()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.attendance_lock_person(new.organisation_id, new.id) and tg_op = 'UPDATE' then
    perform private.attendance_keep_own(new.organisation_id);
  end if;
  return new;
end;
$$;

revoke all on function private.workers_attendance_before() from public, anon, authenticated;

create function private.workers_attendance_after()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date;
begin
  if not private.attendance_in_use(new.organisation_id) then
    return null;
  end if;
  v_today := private.org_today(new.organisation_id);
  if tg_op = 'UPDATE' and (new.department_id, new.category)
    is distinct from (old.department_id, old.category) then
    insert into private.attendance_moves (
      organisation_id, moved_on, worker_id, old_department_id, old_category
    ) values (new.organisation_id, v_today, new.id, old.department_id, old.category);
  end if;
  perform private.assert_attendance_pay(new.organisation_id, array[new.id], v_today);
  -- Today's shift stands (its clock-in still counts); later ones come off the roster first.
  perform private.assert_attendance_shifts(new.organisation_id, array[new.id], v_today + 1);
  return null;
end;
$$;

revoke all on function private.workers_attendance_after() from public, anon, authenticated;

create function private.attendance_own_after()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.attendance_assert_own(coalesce(new.organisation_id, old.organisation_id));
  return null;
end;
$$;

revoke all on function private.attendance_own_after() from public, anon, authenticated;

create trigger workers_attendance_before_insert before insert on public.workers
  for each row execute function private.workers_attendance_before();
create trigger workers_attendance_before_update before update on public.workers
  for each row when (
    (new.department_id, new.category, new.status, new.start_date, new.end_date)
    is distinct from (old.department_id, old.category, old.status, old.start_date, old.end_date)
  )
  execute function private.workers_attendance_before();
create trigger workers_attendance_after_insert after insert on public.workers
  for each row execute function private.workers_attendance_after();
create trigger workers_attendance_after_update after update on public.workers
  for each row when (
    (new.department_id, new.category, new.status, new.start_date, new.end_date)
    is distinct from (old.department_id, old.category, old.status, old.start_date, old.end_date)
  )
  execute function private.workers_attendance_after();
create constraint trigger workers_attendance_own after update on public.workers
  deferrable initially deferred
  for each row when (new.department_id is distinct from old.department_id)
  execute function private.attendance_own_after();
alter table public.workers enable always trigger workers_attendance_before_insert;
alter table public.workers enable always trigger workers_attendance_before_update;
alter table public.workers enable always trigger workers_attendance_after_insert;
alter table public.workers enable always trigger workers_attendance_after_update;
alter table public.workers enable always trigger workers_attendance_own;

-- A mapping to or from an office. Moving someone to an office also takes them off clients' shifts
-- (slice 6.11) later in the same save, so their shifts are judged when the save ends.
create function private.worker_assignments_attendance_before()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.attendance_lock_person(
    coalesce(new.organisation_id, old.organisation_id), coalesce(new.worker_id, old.worker_id)
  ) then
    perform private.attendance_keep_own(coalesce(new.organisation_id, old.organisation_id));
  end if;
  return coalesce(new, old);
end;
$$;

revoke all on function private.worker_assignments_attendance_before()
  from public, anon, authenticated;

create function private.worker_assignments_attendance_after()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := coalesce(new.organisation_id, old.organisation_id);
  v_worker uuid := coalesce(new.worker_id, old.worker_id);
begin
  if not private.attendance_in_use(v_org) then
    return null;
  end if;
  perform private.assert_attendance_pay(v_org, array[v_worker], private.org_today(v_org));
  perform private.assert_attendance_shifts(v_org, array[v_worker], private.org_today(v_org) + 1);
  perform private.attendance_assert_own(v_org);
  return null;
end;
$$;

revoke all on function private.worker_assignments_attendance_after()
  from public, anon, authenticated;

create trigger worker_assignments_attendance_before before insert or update
  on public.worker_assignments
  for each row when (new.site_id is not null)
  execute function private.worker_assignments_attendance_before();
create trigger worker_assignments_attendance_before_delete before delete
  on public.worker_assignments
  for each row when (not private.deleting_company_row(old.organisation_id) and (old.site_id is not null))
  execute function private.worker_assignments_attendance_before();
create constraint trigger worker_assignments_attendance after insert or update
  on public.worker_assignments deferrable initially deferred
  for each row when (new.site_id is not null)
  execute function private.worker_assignments_attendance_after();
create constraint trigger worker_assignments_attendance_delete after delete
  on public.worker_assignments deferrable initially deferred
  for each row when (not private.deleting_company_row(old.organisation_id) and (old.site_id is not null))
  execute function private.worker_assignments_attendance_after();
alter table public.worker_assignments enable always trigger worker_assignments_attendance_before;
alter table public.worker_assignments enable always trigger worker_assignments_attendance_before_delete;
alter table public.worker_assignments enable always trigger worker_assignments_attendance;
alter table public.worker_assignments enable always trigger worker_assignments_attendance_delete;

-- A daily or hourly rate, new, scheduled, backdated or reopened: never over a day they are off.
create function private.pay_rates_attendance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.pay_type = old.pay_type and new.effective_from >= old.effective_from
    and coalesce(new.effective_to, 'infinity') <= coalesce(old.effective_to, 'infinity') then
    return null;
  end if;
  if private.attendance_lock_person(new.organisation_id, new.worker_id) then
    perform private.assert_attendance_pay(
      new.organisation_id, array[new.worker_id], new.effective_from
    );
  end if;
  return null;
end;
$$;

revoke all on function private.pay_rates_attendance() from public, anon, authenticated;

create trigger pay_rates_attendance after insert or update on public.pay_rates
  for each row when (new.pay_type <> 'monthly')
  execute function private.pay_rates_attendance();
alter table public.pay_rates enable always trigger pay_rates_attendance;

-- A department moved under another, or deleted.
create function private.departments_attendance_before()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- The whole company's: a move can change many people.
  perform pg_advisory_xact_lock(hashtextextended('attendance:' || old.organisation_id::text, 0));
  if private.attendance_in_use(old.organisation_id) then
    perform private.attendance_keep_own(old.organisation_id);
    insert into private.attendance_moves (organisation_id, moved_on, department_id, old_parent_id)
    values (old.organisation_id, private.org_today(old.organisation_id), old.id, old.parent_id);
  end if;
  return coalesce(new, old);
end;
$$;

revoke all on function private.departments_attendance_before() from public, anon, authenticated;

create function private.departments_attendance_after()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_people uuid[];
begin
  if not private.attendance_in_use(new.organisation_id) then
    return null;
  end if;
  v_today := private.org_today(new.organisation_id);
  v_people := array(
    select w.id from public.workers w
    where w.organisation_id = new.organisation_id
      and w.department_id in (select private.department_subtree(new.organisation_id, new.id))
  );
  perform private.assert_attendance_pay(new.organisation_id, v_people, v_today);
  perform private.assert_attendance_shifts(new.organisation_id, v_people, v_today + 1);
  perform private.attendance_assert_own(new.organisation_id);
  return null;
end;
$$;

revoke all on function private.departments_attendance_after() from public, anon, authenticated;

create trigger departments_attendance_before before update on public.departments
  for each row when (new.parent_id is distinct from old.parent_id)
  execute function private.departments_attendance_before();
create trigger departments_attendance_before_delete before delete on public.departments
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.departments_attendance_before();
create trigger departments_attendance_after after update on public.departments
  for each row when (new.parent_id is distinct from old.parent_id)
  execute function private.departments_attendance_after();
alter table public.departments enable always trigger departments_attendance_before;
alter table public.departments enable always trigger departments_attendance_before_delete;
alter table public.departments enable always trigger departments_attendance_after;

-- ---------------------------------------------------------------------------------------------
-- 5. set_attendance
-- ---------------------------------------------------------------------------------------------

create function private.set_attendance(
  p_organisation_id uuid, p_scope text, p_target text, p_attendance text, p_effective_from date,
  p_dry_run boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_today date;
  v_worker uuid;
  v_category public.worker_category;
  v_department uuid;
  v_site uuid;
  v_name text;
  v_version integer;
  v_id uuid;
  v_before text;
  v_ids uuid[];
  v_own uuid[];
  v_cancels jsonb;
  v_changed jsonb;
  v_pay jsonb;
  v_shifts jsonb;
  v_kept integer := 0;
  v_step record;
  v_result jsonb;
begin
  if private.from_lira_card() then
    raise exception 'Who clocks in is set on screen, not through Lira.' using errcode = 'MLTG0';
  end if;
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner or HR can set who clocks in.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['people']);
  if p_scope is null or p_scope not in ('worker', 'category', 'department', 'site')
    or p_target is null or p_attendance is null or p_attendance not in ('on', 'off', 'follow') then
    raise exception 'Name who it is for, and on or off.' using errcode = 'MLTG4';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('attendance:' || p_organisation_id::text, 0));
  v_today := private.org_today(p_organisation_id);
  if p_effective_from is null or p_effective_from < v_today or p_effective_from > v_today + 366 then
    raise exception 'Choose a start date from today, up to a year ahead.' using errcode = 'MLTG4';
  end if;

  if p_scope = 'category' then
    if not (p_target = any (enum_range(null::public.worker_category)::text[])) then
      raise exception 'That staff category wasn''t found.' using errcode = 'MLTG4';
    end if;
    v_category := p_target::public.worker_category;
  elsif p_target !~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' then
    raise exception 'That person or group wasn''t found.' using errcode = 'MLTG4';
  elsif p_scope = 'worker' then
    select w.id into v_worker from public.workers w
    where w.organisation_id = p_organisation_id and w.id = p_target::uuid
      and w.status <> 'ended' and (w.end_date is null or w.end_date >= p_effective_from);
    if v_worker is null then
      raise exception 'That person wasn''t found, or leaves before then.' using errcode = 'MLTG4';
    end if;
  elsif p_scope = 'department' then
    select d.id, d.name into v_department, v_name from public.departments d
    where d.organisation_id = p_organisation_id and d.id = p_target::uuid;
    if v_department is null then
      raise exception 'That department wasn''t found.' using errcode = 'MLTG4';
    end if;
  else
    select s.id into v_site from public.sites s
    where s.organisation_id = p_organisation_id and s.id = p_target::uuid
      and s.kind = 'office' and s.status = 'active';
    if v_site is null then
      raise exception 'That office wasn''t found.' using errcode = 'MLTG4';
    end if;
  end if;

  v_own := private.attendance_own_ids(p_organisation_id);
  if v_worker = any (v_own) then
    raise exception 'This is your own record, so someone else must set whether you clock in.'
      using errcode = 'MLTG5';
  end if;

  -- What this target says on the start date now, and later changes this one overrides.
  select s.attendance into v_before from public.attendance_settings s
  where s.organisation_id = p_organisation_id and s.scope = p_scope
    and s.worker_id is not distinct from v_worker and s.category is not distinct from v_category
    and s.department_id is not distinct from v_department and s.site_id is not distinct from v_site
    and s.effective_from <= p_effective_from
  order by s.version desc
  limit 1;
  v_before := coalesce(v_before, 'follow');
  select coalesce(jsonb_agg(
    jsonb_build_object('attendance', s.attendance, 'from', s.effective_from)
    order by s.effective_from, s.version
  ), '[]'::jsonb) into v_cancels
  from public.attendance_settings s
  where s.organisation_id = p_organisation_id and s.scope = p_scope
    and s.worker_id is not distinct from v_worker and s.category is not distinct from v_category
    and s.department_id is not distinct from v_department and s.site_id is not distinct from v_site
    and s.effective_from > p_effective_from
    and not exists (
      select 1 from public.attendance_settings n
      where n.organisation_id = p_organisation_id and n.scope = p_scope
        and n.worker_id is not distinct from v_worker and n.category is not distinct from v_category
        and n.department_id is not distinct from v_department
        and n.site_id is not distinct from v_site
        and n.version > s.version and n.effective_from <= s.effective_from
    );
  if v_before = p_attendance and v_cancels = '[]'::jsonb then
    raise exception 'That is already how it is from that date.' using errcode = 'MLTG8';
  end if;

  begin
    select coalesce(max(s.version), 0) + 1 into v_version
    from public.attendance_settings s where s.organisation_id = p_organisation_id;
    insert into public.attendance_settings (
      organisation_id, version, scope, worker_id, category, department_id, department_name,
      site_id, attendance, effective_from, created_by
    ) values (
      p_organisation_id, v_version, p_scope, v_worker, v_category, v_department, v_name,
      v_site, p_attendance, p_effective_from, v_uid
    )
    returning id into v_id;

    -- The person making the change stays as they were, on every date ahead: the answers they had
    -- are written on their own record, from the first one that would have changed.
    if p_scope <> 'worker' and cardinality(v_own) > 0 then
      for v_step in
        with was as (
          select a.worker_id, a.day, a.off
          from private.attendance_answers(p_organisation_id, v_own, private.attendance_breaks(
            p_organisation_id, v_own, p_effective_from), v_version - 1) a
        ),
        becomes as (
          select a.worker_id, a.day, a.off
          from private.attendance_answers(p_organisation_id, v_own, private.attendance_breaks(
            p_organisation_id, v_own, p_effective_from), v_version) a
        ),
        first_change as (
          select w.worker_id, min(w.day) as day
          from was w join becomes b on b.worker_id = w.worker_id and b.day = w.day
          where b.off <> w.off
          group by w.worker_id
        ),
        steps as (
          select w.worker_id, w.day, w.off,
            lag(w.off) over (partition by w.worker_id order by w.day) as last_off
          from was w join first_change f on f.worker_id = w.worker_id and w.day >= f.day
        )
        select s.worker_id, s.day, s.off from steps s
        where s.last_off is null or s.last_off <> s.off
        order by s.worker_id, s.day
      loop
        v_kept := v_kept + 1;
        insert into public.attendance_settings (
          organisation_id, version, scope, worker_id, attendance, effective_from, keeps_own,
          created_by
        ) values (
          p_organisation_id, v_version + v_kept, 'worker', v_step.worker_id,
          case when v_step.off then 'off' else 'on' end, v_step.day, true, v_uid
        );
      end loop;
    end if;

    -- Who it changes, who can't be off, and whose shifts come off first.
    with days as (
      select private.attendance_breaks(p_organisation_id, null, p_effective_from) as d
    ),
    diff as (
      select b.worker_id, min(b.day) as day
      from days,
        lateral private.attendance_answers(p_organisation_id, null, days.d) b
      join lateral private.attendance_answers(p_organisation_id, null, days.d, v_version - 1) w
        on w.worker_id = b.worker_id and w.day = b.day
      join public.workers p on p.organisation_id = p_organisation_id and p.id = b.worker_id
      where b.off <> w.off and p.status <> 'ended' and p.start_date <= b.day
        and (p.end_date is null or p.end_date >= b.day)
      group by b.worker_id
    )
    select coalesce((select array_agg(diff.worker_id) from diff), '{}'), jsonb_build_object(
      'count', (select count(*) from diff),
      'names', coalesce((
        select jsonb_agg(x.name order by x.i) from (
          select btrim(p.first_name || ' ' || p.last_name) as name,
            row_number() over (order by p.last_name, p.first_name, p.id) as i
          from diff join public.workers p on p.id = diff.worker_id
        ) x where x.i <= 20
      ), '[]'::jsonb)
    ) into v_ids, v_changed;
    select coalesce(jsonb_agg(jsonb_build_object(
      'worker_id', c.worker_id, 'name', btrim(p.first_name || ' ' || p.last_name),
      'staff_id', p.staff_id, 'from', c.day
    ) order by p.last_name, p.first_name, p.id), '[]'::jsonb) into v_pay
    from private.attendance_pay_conflicts(p_organisation_id, null, p_effective_from) c
    join public.workers p on p.id = c.worker_id;
    select coalesce(jsonb_agg(jsonb_build_object(
      'worker_id', c.worker_id, 'name', btrim(p.first_name || ' ' || p.last_name),
      'staff_id', p.staff_id, 'first', c.first_day, 'shifts', c.shifts
    ) order by p.last_name, p.first_name, p.id), '[]'::jsonb) into v_shifts
    -- Only of the people it changes: someone moved while on a shift today keeps that shift, and
    -- doesn't stop anyone else's change.
    from private.attendance_shift_conflicts(p_organisation_id, v_ids, p_effective_from) c
    join public.workers p on p.id = c.worker_id;

    v_result := jsonb_build_object(
      'before', v_before, 'attendance', p_attendance, 'from', p_effective_from,
      'cancels', v_cancels, 'changed', v_changed, 'paid_by_time', v_pay, 'booked', v_shifts,
      'kept_own', v_kept > 0
    );
    if coalesce(p_dry_run, false) then
      raise exception 'preview' using errcode = 'MLTAP';
    end if;
    perform private.assert_attendance_pay(p_organisation_id, null, p_effective_from);
    perform private.assert_attendance_shifts(p_organisation_id, v_ids, p_effective_from);
  exception
    when sqlstate 'MLTAP' then
      return v_result;
  end;

  perform private.log_audit_impl(
    p_organisation_id, 'attendance.set', 'attendance_settings', v_id,
    jsonb_build_object('attendance', v_before),
    jsonb_build_object(
      'scope', p_scope, 'target', p_target, 'department', v_name, 'attendance', p_attendance,
      'effective_from', p_effective_from, 'people_changed', v_changed -> 'count',
      'kept_own', v_kept > 0
    ),
    null
  );
  return v_result;
end;
$$;

revoke all on function private.set_attendance(uuid, text, text, text, date, boolean)
  from public, anon;
grant execute on function private.set_attendance(uuid, text, text, text, date, boolean)
  to authenticated;

create function public.set_attendance(
  p_organisation_id uuid, p_scope text, p_target text, p_attendance text, p_effective_from date,
  p_dry_run boolean default false
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.set_attendance(
    p_organisation_id, p_scope, p_target, p_attendance, p_effective_from, p_dry_run
  )
$$;

revoke all on function public.set_attendance(uuid, text, text, text, date, boolean)
  from public, anon;
grant execute on function public.set_attendance(uuid, text, text, text, date, boolean)
  to authenticated;

comment on function public.set_attendance(uuid, text, text, text, date, boolean) is
  'Sets whether a person, staff category, department or office clocks in, from a date (slice 12.9). Owner, super admin and HR; never through Lira, never one''s own record. p_dry_run answers without saving.';

-- ---------------------------------------------------------------------------------------------
-- 6. Readers
-- ---------------------------------------------------------------------------------------------

-- A person's own answer on their phone today: whether clock-in shows (a shift they still hold or
-- an open clock-in keeps it until it is done), and whether recent hours are worth showing.
create function private.my_attendance_state(p_organisation_id uuid, p_worker_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with t as (
    select private.org_today(p_organisation_id) as today,
      private.attendance_off(
        p_organisation_id, p_worker_id, private.org_today(p_organisation_id)
      ) as off
  )
  select case when not t.off then jsonb_build_object('off', false, 'clock', true, 'hours', true)
  else jsonb_build_object(
    'off', true,
    'clock', exists (
      select 1 from public.shift_assignments a
      where a.organisation_id = p_organisation_id and a.worker_id = p_worker_id
        and a.status = 'assigned'
        and a.ends_at > now() - interval '4 hours' and a.starts_at < now() + interval '24 hours'
    ) or coalesce((
      select p.kind = 'in' and p.recorded_at > now() - interval '20 hours'
      from public.punches p
      where p.organisation_id = p_organisation_id and p.worker_id = p_worker_id
        and p.kind in ('in', 'out')
      order by p.recorded_at desc, p.created_at desc
      limit 1
    ), false),
    'hours', exists (
      select 1 from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.worker_id = p_worker_id
        and l.work_date > t.today - 62
    )
  ) end
  from t
$$;

revoke all on function private.my_attendance_state(uuid, uuid) from public, anon, authenticated;

create function private.my_attendance(p_organisation_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select private.my_attendance_state(p_organisation_id, w.id)
  from public.workers w
  where w.organisation_id = p_organisation_id
    and w.id in (select private.my_self_worker_ids())
  order by (w.status <> 'ended') desc, w.start_date desc, w.id
  limit 1
$$;

revoke all on function private.my_attendance(uuid) from public, anon;
grant execute on function private.my_attendance(uuid) to authenticated;

create function public.my_attendance(p_organisation_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.my_attendance(p_organisation_id)
$$;

revoke all on function public.my_attendance(uuid) from public, anon;
grant execute on function public.my_attendance(uuid) to authenticated;

comment on function public.my_attendance(uuid) is
  'The signed-in person''s own record: whether they clock in today, and what the app still shows them (slice 12.9). Null with no record of their own.';

-- Who is off between two dates (ids and dates only), for rotas and checks: every manager role that
-- reads the people; a line manager, their own team.
create function private.attendance_off_people(p_organisation_id uuid, p_from date, p_to date)
returns table (worker_id uuid, from_date date, to_date date)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_all boolean;
begin
  v_all := private.has_role(
    p_organisation_id, array['owner', 'admin', 'hr', 'finance', 'ops_manager']
  );
  if private.session_uid() is null
    or not (v_all or private.is_line_manager_in(p_organisation_id)) then
    raise exception 'Your role can''t see who clocks in.' using errcode = '42501';
  end if;
  -- The parts of the app that show it: the person page and settings, rotas, and the pay checks.
  perform private.assert_any_area_visible(
    p_organisation_id, array['people', 'roster', 'payroll']
  );
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'Ask for 400 days or fewer at a time.' using errcode = '22023';
  end if;
  return query
  select r.worker_id, r.from_date, r.to_date
  from private.attendance_off_ranges(
    p_organisation_id,
    case when v_all then null else array(select private.my_reportee_ids()) end,
    p_from, p_to
  ) r
  order by r.worker_id, r.from_date;
end;
$$;

revoke all on function private.attendance_off_people(uuid, date, date) from public, anon;
grant execute on function private.attendance_off_people(uuid, date, date) to authenticated;

create function public.attendance_off_people(p_organisation_id uuid, p_from date, p_to date)
returns table (worker_id uuid, from_date date, to_date date)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.attendance_off_people(p_organisation_id, p_from, p_to)
$$;

revoke all on function public.attendance_off_people(uuid, date, date) from public, anon;
grant execute on function public.attendance_off_people(uuid, date, date) to authenticated;

comment on function public.attendance_off_people(uuid, date, date) is
  'Who doesn''t clock in between two dates, as worker ids and dates (slice 12.9). A line manager gets their own team.';

-- One person's answer from today on, and what says so, for their page.
create function private.person_attendance(p_organisation_id uuid, p_worker_id uuid)
returns table (from_date date, off boolean, source text, source_id text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']) then
    raise exception 'Your role can''t see who clocks in.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['people']);
  return query
  select x.day, x.off, x.source, x.source_id
  from (
    select a.*, lag(a.off) over w as last_off, lag(a.source) over w as last_source,
      lag(a.source_id) over w as last_id, row_number() over w as i
    from private.attendance_answers(p_organisation_id, array[p_worker_id],
      private.attendance_breaks(
        p_organisation_id, array[p_worker_id], private.org_today(p_organisation_id)
      )) a
    window w as (order by a.day)
  ) x
  where x.i = 1
    or (x.off, x.source, x.source_id) is distinct from (x.last_off, x.last_source, x.last_id)
  order by x.day;
end;
$$;

revoke all on function private.person_attendance(uuid, uuid) from public, anon;
grant execute on function private.person_attendance(uuid, uuid) to authenticated;

create function public.person_attendance(p_organisation_id uuid, p_worker_id uuid)
returns table (from_date date, off boolean, source text, source_id text)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.person_attendance(p_organisation_id, p_worker_id)
$$;

revoke all on function public.person_attendance(uuid, uuid) from public, anon;
grant execute on function public.person_attendance(uuid, uuid) to authenticated;

comment on function public.person_attendance(uuid, uuid) is
  'Whether one person clocks in from today on, each later change, and which setting says so (slice 12.9).';

-- ---------------------------------------------------------------------------------------------
-- 7. The functions that ask
-- ---------------------------------------------------------------------------------------------

-- Pay: the run's inputs gain, only for someone who is off on some day it reads, those days (their
-- working days are their usual days, as at an office) and their last rostered day without them. A
-- day they still hold a shift stays a rostered day.
create function private.payroll_attendance_extras(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_to date
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with r as materialized (
    select x.*
    from private.attendance_pay_off_ranges(p_organisation_id, p_worker_ids, p_from, '2100-12-31') x
  ),
  who as materialized (
    select r.worker_id as id,
      jsonb_agg(jsonb_build_object('from', r.from_date, 'to', least(r.to_date, p_to))
        order by r.from_date) as days
    from r
    where r.from_date <= p_to
    group by r.worker_id
  )
  select coalesce(jsonb_object_agg(w.id, jsonb_build_object(
    'attendance_off', w.days,
    'last_rostered', (
      select a.shift_date
      from public.shift_assignments a
      where a.organisation_id = p_organisation_id and a.worker_id = w.id
        and (a.status = 'assigned' or a.removed_reason = 'on_leave')
        and not private.on_office_day(p_organisation_id, w.id, a.shift_date)
        and not exists (
          select 1 from r where r.worker_id = w.id and a.shift_date between r.from_date and r.to_date
        )
      order by a.shift_date desc
      limit 1
    )
  )), '{}'::jsonb)
  from who w
$$;

revoke all on function private.payroll_attendance_extras(uuid, uuid[], date, date)
  from public, anon, authenticated;

-- Labour cost: the working days someone off would have clocked in, so their pay is placed as it is
-- while they clock in (money review M2). One standard shift each, on a usual working day they are
-- employed and paid by the month, not a public holiday or approved leave, and with no approved
-- hours of its own. The site is the one they are mapped to that day; null when there is none.
create function private.labour_off_days(p_organisation_id uuid, p_from date, p_to date)
returns table (worker_id uuid, day date, site_id uuid, site_kind text, minutes bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select w.id, d.day, m.site_id, m.kind, o.standard_shift_minutes::bigint
  from private.attendance_pay_off_ranges(p_organisation_id, null, p_from, p_to) r
  join public.workers w on w.organisation_id = p_organisation_id and w.id = r.worker_id
  join public.organisations o on o.id = p_organisation_id
  cross join lateral (
    select g::date as day from generate_series(
      greatest(r.from_date, w.start_date), least(r.to_date, w.end_date), interval '1 day'
    ) g
  ) d
  left join lateral (
    select a.site_id, si.kind::text as kind
    from public.worker_assignments a
    join public.sites si on si.organisation_id = a.organisation_id and si.id = a.site_id
    where a.organisation_id = p_organisation_id and a.worker_id = w.id
      and a.effective_from <= d.day and (a.effective_to is null or a.effective_to >= d.day)
    order by a.effective_from desc, a.id
    limit 1
  ) m on true
  where extract(isodow from d.day)::smallint = any (coalesce(w.usual_work_days, o.default_work_days))
    and exists (
      select 1 from public.pay_rates p
      where p.organisation_id = p_organisation_id and p.worker_id = w.id and p.pay_type = 'monthly'
        and p.effective_from <= d.day and (p.effective_to is null or p.effective_to >= d.day)
    )
    and not exists (
      select 1 from public.public_holidays h
      where h.organisation_id = p_organisation_id and h.removed_at is null and h.holiday_date = d.day
    )
    and not exists (
      select 1 from public.leave_requests q
      where q.organisation_id = p_organisation_id and q.worker_id = w.id and q.status = 'approved'
        and d.day between q.start_date and q.end_date
    )
    and not exists (
      select 1 from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.worker_id = w.id and l.work_date = d.day
        and l.status = 'approved' and l.worked_minutes + l.ot_minutes > 0
    )
$$;

revoke all on function private.labour_off_days(uuid, date, date) from public, anon, authenticated;

-- 7.0's split, plus days marked "off": they weigh in the shares and are never counted as approved
-- minutes. With no site they are overhead (`office`), as office days are. Without any such line it
-- is 7.0's rule unchanged. src/lib/revenue/labour.ts is the same rule; both run the fixture.
create or replace function private.labour_cost_split(
  p_cost bigint, p_fallback_month date, p_lines jsonb
)
returns table (
  month date, bucket text, site_id uuid, contract_id uuid, minutes bigint, cost_kobo bigint
)
language plpgsql
immutable
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_months date[];
  v_buckets text[];
  v_sites uuid[];
  v_contracts uuid[];
  v_minutes bigint[];
  v_weights bigint[];
  v_parts bigint[];
begin
  if p_cost is null or p_cost < 0 or p_fallback_month is null then
    raise exception 'labour_cost_split: a cost of 0 or more and a month are needed.'
      using errcode = '22023';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'labour_cost_split: lines must be an array.' using errcode = '22023';
  end if;

  with l as (
    select
      (e ->> 'workDate')::date as d,
      case
        when coalesce((e ->> 'off')::boolean, false) and e ->> 'siteId' is null then 'office'
        else private.labour_bucket((e ->> 'siteId')::uuid, e ->> 'siteKind')
      end as b,
      (e ->> 'siteId')::uuid as s,
      (e ->> 'contractId')::uuid as c,
      (e ->> 'minutes')::bigint as m,
      coalesce((e ->> 'off')::boolean, false) as off
    from jsonb_array_elements(p_lines) as e
  ),
  g as (
    select
      date_trunc('month', l.d)::date as mo,
      l.b,
      case when l.b = 'site' then l.s end as s,
      case when l.b = 'site' then l.c end as c,
      coalesce(sum(l.m) filter (where not l.off), 0)::bigint as m,
      sum(l.m)::bigint as weight
    from l
    where l.m > 0
    group by 1, 2, 3, 4
  ),
  k as (
    select g.*,
      to_char(g.mo, 'YYYY-MM-DD') || '|' || g.b || '|' || coalesce(g.s::text, '') || '|'
        || coalesce(g.c::text, '') as sort_key
    from g
  )
  select
    array_agg(k.mo order by k.sort_key collate "C"),
    array_agg(k.b order by k.sort_key collate "C"),
    array_agg(k.s order by k.sort_key collate "C"),
    array_agg(k.c order by k.sort_key collate "C"),
    array_agg(k.m order by k.sort_key collate "C"),
    array_agg(k.weight order by k.sort_key collate "C")
  into v_months, v_buckets, v_sites, v_contracts, v_minutes, v_weights
  from k;

  if v_weights is null then
    return query select date_trunc('month', p_fallback_month)::date, 'unallocated'::text,
      null::uuid, null::uuid, 0::bigint, p_cost;
    return;
  end if;

  v_parts := private.allocate_kobo(p_cost, v_weights);
  return query
    select u.mo, u.b, u.s, u.c, u.m, u.p
    from unnest(v_months, v_buckets, v_sites, v_contracts, v_minutes, v_parts)
      as u(mo, b, s, c, m, p);
end;
$$;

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
  v_run constant regprocedure := 'private.payroll_run_inputs(uuid, date, uuid[], uuid)'::regprocedure;
  v_punch constant regprocedure := 'private.record_punch(uuid, uuid, uuid, text, timestamptz, timestamptz, bigint, uuid, double precision, double precision, double precision, text, text, boolean)'::regprocedure;
  v_copy constant regprocedure := 'private.copy_last_week(uuid, uuid, date, boolean)'::regprocedure;
  v_guard constant regprocedure := 'private.shift_assignments_guard()'::regprocedure;
  v_crew constant regprocedure := 'private.crew_today(uuid)'::regprocedure;
  v_plan constant regprocedure := 'private.rotation_plan_context(uuid, date, date, uuid)'::regprocedure;
  v_clock constant regprocedure := 'private.my_clock_context(uuid)'::regprocedure;
  v_bulk constant regprocedure := 'private.bulk_map_workers(uuid, uuid[], uuid, uuid[], text, boolean)'::regprocedure;
  v_leave constant regprocedure := 'private.leave_count_days(uuid, uuid, text, date, date)'::regprocedure;
  v_calendar constant regprocedure := 'private.my_leave_calendar(uuid, date, date)'::regprocedure;
  v_approve constant regprocedure := 'private.approve_payroll_run(uuid, uuid)'::regprocedure;
  v_pay constant regprocedure := 'private.pay_change_start(uuid, uuid, text)'::regprocedure;
begin
  -- payroll_run_inputs
  perform private.patch_once(v_run, '  v_excluded jsonb;
begin', '  v_excluded jsonb;
  v_attendance jsonb; -- 12.9
begin');
  perform private.patch_once(v_run, '  select jsonb_build_object(
    ''version'', 1,', '  -- 12.9: empty for a company where everyone clocks in, so its runs keep their inputs (and hash).
  v_attendance := private.payroll_attendance_extras(
    p_organisation_id, v_workers, v_arrears_from, v_end
  );

  select jsonb_build_object(
    ''version'', 1,');
  perform private.patch_once(v_run, '          ), ''[]''::jsonb)
        ) order by w.id', '          ), ''[]''::jsonb)
        ) || coalesce(v_attendance -> w.id::text, ''{}''::jsonb) order by w.id -- 12.9');

  -- record_punch: with no shift to clock in for, someone who is off that day doesn't clock in. A
  -- clock-out still closes their open clock-in.
  perform private.patch_once(v_punch, '  -- The site: the shift''s; else one the worker is mapped to or rostered at (never another', '  -- 12.9: attendance is off for them on the day of the punch.
  if v_asg_id is null
    and not (p_kind = ''out'' and v_prev.kind is not distinct from ''in''
      and v_prev.recorded_at > v_recorded - interval ''20 hours'')
    and private.attendance_off(v_org, v_worker, v_punch_date) then
    raise exception ''You don''''t need to clock in. Your company has switched clocking in off for you.''
      using errcode = ''MLTGA'';
  end if;

  -- The site: the shift''s; else one the worker is mapped to or rostered at (never another');

  -- And before anything is asked of them (security review L4): someone off with no shift near the
  -- punch and no clock-in to close isn't asked to share their location first.
  perform private.patch_once(v_punch, '  if not private.worker_has_consent(v_org, v_worker, ''location'') then
    raise exception ''Agree to share', '  -- 12.9
  select t.recorded_at into v_recorded
  from private.punch_corrected_time(p_device_time, p_sent_device_time, p_elapsed_ms, v_received) t;
  if private.attendance_off(v_org, v_worker, (v_recorded at time zone coalesce(
      (select o.timezone from public.organisations o where o.id = v_org), ''Africa/Lagos''
    ))::date)
    and not exists (
      select 1 from public.shift_assignments a
      where a.organisation_id = v_org and a.worker_id = v_worker and a.status = ''assigned''
        and v_recorded >= a.starts_at - interval ''2 hours''
        and v_recorded <= a.ends_at + interval ''4 hours''
    )
    and not (p_kind = ''out'' and coalesce((
      select p.kind = ''in'' and p.recorded_at > v_recorded - interval ''20 hours''
      from public.punches p
      where p.organisation_id = v_org and p.worker_id = v_worker and p.recorded_at <= v_recorded
        and p.kind in (''in'', ''out'')
      order by p.recorded_at desc, p.created_at desc
      limit 1
    ), false)) then
    raise exception ''You don''''t need to clock in. Your company has switched clocking in off for you.''
      using errcode = ''MLTGA'';
  end if;

  if not private.worker_has_consent(v_org, v_worker, ''location'') then
    raise exception ''Agree to share');

  -- my_clock_context
  perform private.patch_once(v_clock, '    ''late_grace_minutes'',', '    ''attendance'', private.my_attendance_state(p_organisation_id, v_worker), -- 12.9
    ''late_grace_minutes'',');

  -- shift_assignments_guard
  perform private.patch_once(v_guard, '  if exists (
    select 1 from public.shift_assignments a
    where a.shift_id = v_shift.id and a.worker_id = new.worker_id and a.status = ''assigned''
  ) then', '  -- 12.9: never for someone who doesn''t clock in that day.
  if private.attendance_lock_person(new.organisation_id, new.worker_id)
    and private.attendance_off(new.organisation_id, new.worker_id, v_shift.shift_date) then
    raise exception ''% doesn''''t clock in on %, so they can''''t go on a shift.'', v_name,
      to_char(v_shift.shift_date, ''FMDD Mon YYYY'')
      using errcode = ''MLTG9'';
  end if;

  if exists (
    select 1 from public.shift_assignments a
    where a.shift_id = v_shift.id and a.worker_id = new.worker_id and a.status = ''assigned''
  ) then');

  -- Bulk changes take each person's lock in one order (security review L3).
  perform private.patch_once(v_copy, '    perform pg_advisory_xact_lock_shared(hashtextextended(''leave_requests:'' || v_lock_worker::text, 0));', '    perform pg_advisory_xact_lock_shared(hashtextextended(''leave_requests:'' || v_lock_worker::text, 0));
    perform private.attendance_lock_person(p_organisation_id, v_lock_worker); -- 12.9');

  -- bulk_map_workers: the same order; and each person's mapping is judged as it is made, not when
  -- the save ends, so the preview shows who can't move (security review L2). How someone is paid
  -- isn't said in the list.
  perform private.patch_once(v_bulk, '  -- Not in this company, or left: the single save''s own words (P0002, MLAS2).', '  -- 12.9
  perform private.attendance_lock_person(p_organisation_id, x.id)
  from (select u.id from unnest(v_ids) as u (id) order by u.id) x;

  -- Not in this company, or left: the single save''s own words (P0002, MLAS2).');
  perform private.patch_once(v_bulk, '          v_save_projects
        );
      exception', '          v_save_projects
        );
        -- 12.9
        set constraints public.worker_assignments_attendance,
          public.worker_assignments_attendance_delete immediate;
        set constraints public.worker_assignments_attendance,
          public.worker_assignments_attendance_delete deferred;
      exception');
  perform private.patch_once(v_bulk, '            when v_state in (''MLAS1'',', '            -- 12.9: only to someone who sees how people are paid; others read the line below.
            when v_state = ''MLTG2'' and private.may_name_pay_type(p_organisation_id)
              then ''Can''''t go there while clocking in is off there. Ask the owner or HR.''
            when v_state in (''MLTG3'', ''MLTG7'')
              then v_message
            when v_state in (''MLAS1'',');

  -- Leave: a day someone doesn't clock in has no roster, so their usual days count, as after
  -- the last rostered day (money review M3). A shift they still hold counts as a shift.
  perform private.patch_once(v_leave, '  span as (', '  -- 12.9
  off as (
    select r.from_date, r.to_date
    from private.attendance_off_ranges(p_organisation_id, array[p_worker_id], p_from, p_to) r
  ),
  span as (');
  perform private.patch_once(v_leave, '              (lr.last_day is null or s.day > lr.last_day)', '              (lr.last_day is null or s.day > lr.last_day
                or exists (select 1 from off where s.day between off.from_date and off.to_date))');
  perform private.patch_once(v_calendar, '    ''holidays'', coalesce((', '    -- 12.9
    ''attendance_off'', coalesce((
      select jsonb_agg(jsonb_build_object(''from'', r.from_date, ''to'', r.to_date)
        order by r.from_date)
      from private.attendance_off_ranges(p_organisation_id, array[v_worker], p_from, p_to) r
    ), ''[]''::jsonb),
    ''holidays'', coalesce((');

  -- approve_payroll_run: a change to who clocks in, for a day of the cycle or before it, since the
  -- run was read (money review L1).
  perform private.patch_once(v_approve, '    -- The contract clause confirmed or withdrawn since the run was read.', '    -- 12.9: who clocks in changed since the run was read. Ten seconds more, since a
    -- change is stamped before it commits (a request ends within 8), so the read may have missed it.
    union all
    select 1
    from public.attendance_settings s
    where s.organisation_id = p_organisation_id and s.effective_from <= v_run.period_end
      and (s.worker_id is null or s.worker_id in (select worker_id from scope))
      and s.created_at > v_check.read_started_at - interval ''10 seconds''
    union all
    select 1
    from private.attendance_moves m
    where m.organisation_id = p_organisation_id and m.moved_on <= v_run.period_end
      and (m.worker_id is null or m.worker_id in (select worker_id from scope))
      and m.created_at > v_check.read_started_at - interval ''10 seconds''
    union all
    select 1
    from public.worker_assignments a
    where a.organisation_id = p_organisation_id and a.site_id is not null
      and a.worker_id in (select worker_id from scope)
      and a.effective_from <= v_run.period_end
      and greatest(a.created_at, a.updated_at) > v_check.read_started_at - interval ''10 seconds''
      and exists (
        select 1 from public.attendance_settings s
        where s.organisation_id = p_organisation_id and s.scope = ''site''
      )
    -- The contract clause confirmed or withdrawn since the run was read.');

  -- copy_last_week: such a shift is skipped with the reason.
  perform private.patch_once(v_copy, 'or sqlstate ''MLHO6'' or', 'or sqlstate ''MLHO6'' or sqlstate ''MLTG9'' or');

  -- crew_today: someone who is off, with no shift today, isn''t in the crew to clock in.
  perform private.patch_once(v_crew, '    and w.id in (select private.my_supervised_crew_ids());', '    and w.id in (select private.my_supervised_crew_ids())
    -- 12.9
    and (
      not private.attendance_off(p_organisation_id, w.id, v_today)
      or exists (
        select 1 from public.shift_assignments a
        where a.organisation_id = p_organisation_id and a.worker_id = w.id
          and a.status = ''assigned''
          and (a.shift_date = v_today
            or (now() >= a.starts_at - interval ''2 hours'' and now() <= a.ends_at + interval ''4 hours''))
      )
    );');

  -- pay_change_start (12.4): both set_worker_pay_exclusion and settle_worker_pay start here. It
  -- looked for Lira in a setting nothing writes; now it reads the card header a Lira card sends.
  perform private.patch_once(v_pay, '  if coalesce(current_setting(''metalira.audit_channel'', true), '''') = ''lira'' then', '  if private.from_lira_card() then -- 12.9');

  -- rotation_plan_context: the days each person on a rotation is off.
  perform private.patch_once(v_plan, '    ''leave'', coalesce((', '    -- 12.9
    ''attendance_off'', coalesce((
      select jsonb_agg(jsonb_build_object(
        ''worker_id'', o.worker_id, ''start_date'', o.from_date, ''end_date'', o.to_date
      ) order by o.worker_id, o.from_date)
      from private.attendance_off_ranges(
        p_organisation_id, array(select id from worker_ids), p_from, p_to
      ) o
    ), ''[]''::jsonb),
    ''leave'', coalesce((');
end;
$patch$;

-- labour_cost_lines (7.0) gains off_minutes: the days someone off weighs in an estimate, which the
-- server prices. A new column needs a new function, so the live one is read, changed and made again;
-- then 7.5's copy without the gate, as that migration made it.
do $labour$
declare
  v_def text := pg_catalog.pg_get_functiondef(
    'private.labour_cost_lines(uuid, date, date, text, integer)'::regprocedure
  );
  v_gate constant text := 'perform private.require_payroll_reader(p_organisation_id);';
  v_head constant text := 'FUNCTION private.labour_cost_lines(';
  v_step record;
begin
  for v_step in
    select * from (values
      ('run_id uuid, currency text)', 'run_id uuid, currency text, off_minutes bigint)'),
      ('  slips as (', '  -- 12.9: the working days of people who don''t clock in.
  off_days as materialized (
    select o.worker_id as w, o.day as d, o.site_id as s, o.site_kind as k, o.minutes as m
    from private.labour_off_days(p_organisation_id, v_lo, v_hi) o
  ),
  slips as ('),
      ('          where li.w = sl.w and li.d between sl.ps and sl.pe
        ),
        ''[]''::jsonb
      )', '          where li.w = sl.w and li.d between sl.ps and sl.pe
        ),
        ''[]''::jsonb
      ) || coalesce(fo.days, ''[]''::jsonb)'),
      ('  actual as (', '  -- Once for every payslip, not once each: a large company has many of both.
  slip_off as materialized (
    select sl.rid, sl.w, jsonb_agg(jsonb_build_object(
      ''workDate'', f.d, ''siteId'', f.s, ''siteKind'', f.k, ''minutes'', f.m, ''off'', true
    )) as days
    from slips sl
    join off_days f on f.w = sl.w and f.d between sl.ps and sl.pe
    group by sl.rid, sl.w
  ),
  actual as ('),
      ('    from slips sl
    cross join lateral private.labour_cost_split(', '    from slips sl
    left join slip_off fo on fo.rid = sl.rid and fo.w = sl.w
    cross join lateral private.labour_cost_split('),
      ('  estimate as (
    select
      o.w,
      o.tps as ps,
      o.tpe as pe,
      date_trunc(''month'', o.d)::date as mo,
      private.labour_bucket(o.s, o.k) as b,
      case when private.labour_bucket(o.s, o.k) = ''site'' then o.s end as s,
      case when private.labour_bucket(o.s, o.k) = ''site'' then o.c end as c,
      sum(o.m)::bigint as m
    from open_days o', '  -- Up to today, as approved days are; never for someone paid outside Metalira.
  off_periods as (
    select x.w, x.d, p.period_start as tps, p.period_end as tpe
    from (select f.w, f.d from off_days f where f.d <= private.org_today(p_organisation_id)) x
    join (
      select g.d, q.period_start, q.period_end
      from (select distinct f.d from off_days f) g
      cross join lateral private.payroll_period_for(p_organisation_id, g.d) q
    ) p on p.d = x.d
    where p.period_start <= v_to and p.period_end >= v_from
      and not exists (
        select 1 from slips sl
        where sl.full_pay and sl.w = x.w and x.d between sl.ps and sl.pe
      )
  ),
  off_people as (
    select z.w, z.tps
    from (select distinct f.w, f.tps from off_periods f) z
    where not private.pay_excluded(p_organisation_id, z.w, z.tps)
  ),
  weighed as (
    select li.w, li.tps, li.tpe, li.d, li.s, li.c, private.labour_bucket(li.s, li.k) as b, li.m,
      0::bigint as off
    from open_days li
    union all
    select f.w, p.tps, p.tpe, f.d, f.s, null::uuid,
      case when f.s is null then ''office'' else private.labour_bucket(f.s, f.k) end, 0::bigint, f.m
    from off_periods p
    join off_people u on u.w = p.w and u.tps = p.tps
    join off_days f on f.w = p.w and f.d = p.d
  ),
  estimate as (
    select
      o.w,
      o.tps as ps,
      o.tpe as pe,
      date_trunc(''month'', o.d)::date as mo,
      o.b,
      case when o.b = ''site'' then o.s end as s,
      case when o.b = ''site'' then o.c end as c,
      sum(o.m)::bigint as m,
      sum(o.off)::bigint as off
    from weighed o'),
      ('a.m, a.kobo, ''actual''::text as basis, a.rid', 'a.m, a.kobo, ''actual''::text as basis, a.rid,
      0::bigint as off'),
      ('null::bigint, ''estimate''::text, null::uuid', 'null::bigint, ''estimate''::text, null::uuid,
      e.off'),
      ('    ''NGN''::text
', '    ''NGN''::text, kk.off
')
    ) as v (line, new)
  loop
    if (length(v_def) - length(replace(v_def, v_step.line, ''))) / length(v_step.line) <> 1 then
      raise exception 'private.labour_cost_lines: expected this exactly once: %', v_step.line;
    end if;
    v_def := replace(v_def, v_step.line, v_step.new);
  end loop;
  if (length(v_def) - length(replace(v_def, v_gate, ''))) / length(v_gate) <> 1
    or (length(v_def) - length(replace(v_def, v_head, ''))) / length(v_head) <> 1 then
    raise exception 'private.labour_cost_lines: expected the gate and the header once';
  end if;
  drop function public.labour_cost_lines(uuid, date, date, text, integer);
  drop function private.labour_cost_lines(uuid, date, date, text, integer);
  drop function private.labour_cost_rows_all(uuid, date, date, text, integer);
  execute v_def;
  v_def := replace(
    v_def, v_gate,
    '-- No gate: only private.site_labour_totals (slice 7.5) calls this, after its own.'
  );
  execute replace(v_def, v_head, 'FUNCTION private.labour_cost_rows_all(');
end;
$labour$;

revoke all on function private.labour_cost_lines(uuid, date, date, text, integer) from public, anon;
grant execute on function private.labour_cost_lines(uuid, date, date, text, integer)
  to authenticated, service_role;
revoke all on function private.labour_cost_rows_all(uuid, date, date, text, integer)
  from public, anon, authenticated, service_role;

comment on function private.labour_cost_rows_all(uuid, date, date, text, integer) is
  'Slice 7.5, made again by 12.9: private.labour_cost_lines without its payroll-reader gate. Executed only by private.site_labour_totals, which checks the reader and returns totals of 3 or more workers, none above half, only. tests/rls/margins.test.ts checks its body equals the original''s with the gate replaced.';

create function public.labour_cost_lines(
  p_organisation_id uuid,
  p_from date,
  p_to date,
  p_after text default null,
  p_limit integer default null
)
returns table (
  line_key text,
  worker_id uuid,
  month date,
  bucket text,
  site_id uuid,
  contract_id uuid,
  period_start date,
  period_end date,
  approved_minutes bigint,
  cost_kobo bigint,
  basis text,
  run_id uuid,
  currency text,
  off_minutes bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.labour_cost_lines(p_organisation_id, p_from, p_to, p_after, p_limit)
$$;

revoke all on function public.labour_cost_lines(uuid, date, date, text, integer) from public, anon;
grant execute on function public.labour_cost_lines(uuid, date, date, text, integer)
  to authenticated, service_role;

comment on function public.labour_cost_lines(uuid, date, date, text, integer) is
  'Slices 7.0 and 12.9: loaded labour cost (gross + employer pension + NSITF + ITF) per worker, month, site and contract. Actual rows share a released payslip''s employer_cost_kobo by approved minutes, and by one standard shift for each working day of someone who doesn''t clock in (largest remainder); estimate rows carry minutes only (off_minutes apart) and are priced by the server with the payroll engine. Paged by line_key. Owner, super admin, HR and Finance with Payroll shown.';

drop function private.patch_once(regprocedure, text, text);
