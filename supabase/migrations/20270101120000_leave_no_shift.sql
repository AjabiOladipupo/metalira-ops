-- Slice 12.10: leave days with no shift planned (docs/PHASE_12.md "What 12.10 built").
--
-- The roster refuses a shift on a day of approved leave (MLRSL). Leave approved before the roster was
-- planned left nothing on it, and on or before someone's last shift a day without one is a day off: so
-- those days dropped out of the leave's days and out of the cycle's working days.
--
-- 1. The date the rule starts for each company that is here today: the first day of its next pay cycle.
-- 2. The rule itself, one function over dates and arrays, the twin of src/lib/leave/no-shift.ts.
-- 3. leave_day_answers: which of those days were working days, as payroll said. Insert-only.
-- 4. What the rule reads about a person, and the days it gives.
-- 5. Answering, and the list on a run.
-- 6. The payroll read, leave arrears, the count a balance uses and the worker's form, from their
--    latest definitions with the lines marked "12.10" only.
--
-- Refusals: MLLN0 through Lira; MLLN1 the history is kept; MLLN2 a day that can't be answered; MLLN3 the
-- run is submitted or already paid the leave; MLLN4 nobody could approve payroll after it.

-- ---------------------------------------------------------------------------------------------
-- 1. When it starts
-- ---------------------------------------------------------------------------------------------

-- A company without a row here (made after this slice) has the rule from its first day.
create table private.leave_no_shift_starts (
  organisation_id uuid primary key references public.organisations (id) on delete cascade,
  starts_on date not null,
  created_at timestamptz not null default clock_timestamp()
);

revoke all on table private.leave_no_shift_starts from public, anon, authenticated, service_role;

insert into private.leave_no_shift_starts (organisation_id, starts_on)
select o.id, p.period_end + 1
from public.organisations o
cross join lateral private.payroll_period_for(o.id, private.org_today(o.id)) p;

create function private.leave_no_shift_from(p_organisation_id uuid)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select s.starts_on from private.leave_no_shift_starts s
    where s.organisation_id = p_organisation_id
  ), '2000-01-01')
$$;

revoke all on function private.leave_no_shift_from(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. The rule
-- ---------------------------------------------------------------------------------------------

-- The weekdays someone works by the roster around a leave: 'weekly' with their days when the weeks
-- agree; 'unclear' when they don't; 'usual' when there is too little to tell and it agrees with their
-- usual days (src/lib/leave/no-shift.ts ownWeek).
create function private.leave_own_week(
  p_leave_from date, p_leave_to date, p_busy daterange[], p_shifts date[], p_holidays date[],
  p_usual integer[], p_lo date, p_hi date, out kind text, out days integer[]
)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_step integer;
  v_monday date;
  v_side integer;
  v_from date;
  v_to date;
  v_day date;
  v_n integer;
  v_worked integer[] := '{}';
  v_free integer[] := '{}';
  v_holiday integer[] := '{}';
  v_weeks integer := 0;
  v_total integer := 0;
  v_agrees boolean := true;
begin
  foreach v_step in array array[-7, 7] loop
    v_monday := date_trunc('week', case when v_step < 0 then p_leave_from else p_leave_to end)::date
      + v_step;
    v_side := 0;
    for i in 1..12 loop
      exit when v_side >= 4;
      v_from := greatest(v_monday, p_lo);
      v_to := least(v_monday + 6, p_hi);
      if v_from <= v_to and not exists (
        select 1 from unnest(p_busy) b where b && daterange(v_monday, v_monday + 6, '[]')
      ) then
        v_side := v_side + 1;
        v_weeks := v_weeks + 1;
        v_day := v_from;
        while v_day <= v_to loop
          v_n := extract(isodow from v_day)::integer;
          if v_day = any (p_holidays) then
            if v_day = any (p_shifts) then
              v_holiday := v_holiday || v_n;
            end if;
          else
            v_total := v_total + 1;
            if v_day = any (p_shifts) then
              v_worked := v_worked || v_n;
            else
              v_free := v_free || v_n;
            end if;
            if (v_day = any (p_shifts)) <> (v_n = any (p_usual)) then
              v_agrees := false;
            end if;
          end if;
          v_day := v_day + 1;
        end loop;
      end if;
      v_monday := v_monday + v_step;
    end loop;
  end loop;
  if v_worked && v_free then
    kind := 'unclear';
    return;
  end if;
  select coalesce(array_agg(distinct w order by w), '{}') into days
  from (
    select unnest(v_worked) as w
    union all
    select h from unnest(v_holiday) h where not h = any (v_free)
  ) x;
  if v_weeks >= 2 and v_total >= 10 and cardinality(days) > 0 then
    kind := 'weekly';
  else
    kind := case when v_agrees then 'usual' else 'unclear' end;
  end if;
end;
$$;

revoke all on function private.leave_own_week(
  date, date, daterange[], date[], date[], integer[], date, date
) from public, anon, authenticated;

-- A leave's days with no shift between p_from and p_to, whether each was a working day, and how that
-- is known: 'answer', 'rotation', 'weekly', 'usual', or 'unclear' (nobody guesses). What each means,
-- what "steady" is and what is left out: src/lib/leave/no-shift.ts, compared with this one over
-- generated cases by tests/rls/leave-no-shift.test.ts. p_shifts holds the first and the last ever.
create function private.leave_no_shift_days(
  p_from date, p_to date, p_asked daterange[], p_leave daterange[], p_shifts date[],
  p_holidays date[], p_skip daterange[], p_rotation_on date[], p_rotation_off date[],
  p_answered_on date[], p_answered_off date[], p_usual integer[], p_per_week integer,
  p_start date, p_end date
)
returns table (day date, how text, working boolean)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_first date;
  v_last date;
  v_lo date;
  v_hi date;
  v_week_from date := date_trunc('week', p_from)::date;
  v_week_to date := date_trunc('week', p_to)::date + 6;
  v_asked record;
  v_week record;
  v_from date;
  v_to date;
  v_planned_to date;
  v_follows_rotation boolean;
  v_follows_week boolean;
  v_asks boolean;
  v_gap integer;
  v_run integer;
  v_longest integer;
  v_day date;
  v_how text;
  v_working boolean;
  v_cap integer;
  v_days date[] := '{}';
  v_hows text[] := '{}';
  v_flags boolean[] := '{}';
  v_caps integer[] := '{}';
  v_used integer;
  v_row record;
  v_monday date;
begin
  if coalesce(cardinality(p_shifts), 0) = 0 or p_from > p_to then
    return;
  end if;
  select min(s), max(s) into v_first, v_last from unnest(p_shifts) s;
  v_lo := greatest(v_first, p_start);
  v_hi := least(v_last, p_end);
  for v_asked in
    select lower(a) as f, upper(a) - 1 as t from unnest(p_asked) a order by 1, 2
  loop
    v_from := greatest(v_asked.f, v_week_from, p_start);
    v_to := least(v_asked.t, v_week_to, p_end);
    continue when v_from > v_to;
    select w.kind, w.days into v_week
    from private.leave_own_week(
      v_asked.f, v_asked.t, p_leave || p_asked || p_skip, p_shifts, p_holidays, p_usual, v_lo, v_hi
    ) w;
    select max(s) into v_planned_to from unnest(p_shifts) s where s between v_asked.f and v_asked.t;
    -- The leave starts on or before their last shift, or no working day lies between the two.
    if v_asked.f <= v_last then
      v_follows_rotation := true;
      v_follows_week := true;
    elsif v_last + 84 < v_asked.f then
      v_follows_rotation := false;
      v_follows_week := false;
    else
      select
        coalesce(bool_and(not g.skipped and (g.free or g.d = any (p_rotation_off))), true),
        coalesce(bool_and(not g.skipped
          and (g.free or not extract(isodow from g.d)::integer = any (v_week.days))), true)
      into v_follows_rotation, v_follows_week
      from (
        select x::date as d,
          exists (select 1 from unnest(p_skip) s where s @> x::date) as skipped,
          x::date = any (p_holidays)
            or exists (select 1 from unnest(p_leave) s where s @> x::date) as free
        from generate_series(v_last + 1, v_asked.f - 1, interval '1 day') x
      ) g;
    end if;
    v_follows_week := v_follows_week and v_week.kind = 'weekly';
    -- A changing week: the days between are no more than a run of days off they had before.
    v_asks := v_week.kind = 'unclear' and v_last + 84 >= v_asked.f;
    if v_asks and v_asked.f > v_last then
      select
        count(*) filter (where not g.d = any (p_holidays)
          and not exists (select 1 from unnest(p_leave) s where s @> g.d)),
        not coalesce(bool_or(exists (select 1 from unnest(p_skip) s where s @> g.d)), false)
      into v_gap, v_asks
      from (
        select x::date as d from generate_series(v_last + 1, v_asked.f - 1, interval '1 day') x
      ) g;
      v_run := 0;
      v_longest := 0;
      v_day := greatest(v_lo, v_asked.f - 84);
      while v_day <= v_last loop
        if v_day = any (p_shifts) or exists (select 1 from unnest(p_skip || p_leave) s where s @> v_day)
        then
          v_run := 0;
        elsif not v_day = any (p_holidays) then
          v_run := v_run + 1;
        end if;
        v_longest := greatest(v_longest, v_run);
        v_day := v_day + 1;
      end loop;
      v_asks := v_asks and v_gap <= v_longest;
    end if;
    v_day := v_from - 1;
    while v_day < v_to loop
      v_day := v_day + 1;
      continue when v_day = any (v_days) or v_day = any (p_shifts)
        or exists (select 1 from unnest(p_skip) s where s @> v_day)
        or v_day < v_planned_to;
      v_cap := 7;
      if v_day = any (p_answered_on) or v_day = any (p_answered_off) then
        v_how := 'answer';
        v_working := v_day = any (p_answered_on);
      elsif (v_day = any (p_rotation_on) or v_day = any (p_rotation_off))
        and (v_day <= v_last or v_follows_rotation) then
        v_how := 'rotation';
        v_working := v_day = any (p_rotation_on);
      elsif v_week.kind = 'weekly' and (v_day <= v_last or v_follows_week) then
        v_how := 'weekly';
        v_working := extract(isodow from v_day)::integer = any (v_week.days);
        v_cap := greatest(p_per_week, cardinality(v_week.days));
      elsif v_asks then
        v_how := 'unclear';
        v_working := false;
      elsif v_day <= v_last then
        v_how := 'usual';
        v_working := extract(isodow from v_day)::integer = any (p_usual);
        v_cap := p_per_week;
      else
        continue;
      end if;
      v_days := v_days || v_day;
      v_hows := v_hows || v_how;
      v_flags := v_flags || v_working;
      v_caps := v_caps || v_cap;
    end loop;
  end loop;

  -- Never more days in a week than the company works, or than their own week has.
  for v_row in
    select x.d, x.h, x.w, x.c from unnest(v_days, v_hows, v_flags, v_caps) as x(d, h, w, c)
    order by x.d
  loop
    v_working := v_row.w;
    if v_row.w and v_row.h in ('weekly', 'usual') then
      if date_trunc('week', v_row.d)::date is distinct from v_monday then
        v_monday := date_trunc('week', v_row.d)::date;
        select
          (select count(distinct s) from unnest(p_shifts) s where s between v_monday and v_monday + 6)
          + (
            select count(*) from unnest(v_days, v_hows, v_flags) as y(d, h, w)
            where y.w and y.h in ('answer', 'rotation') and y.d between v_monday and v_monday + 6
          )
        into v_used;
      end if;
      if v_used >= v_row.c then
        v_working := false;
      else
        v_used := v_used + 1;
      end if;
    end if;
    if v_row.d between p_from and p_to then
      day := v_row.d;
      how := v_row.h;
      working := v_working;
      return next;
    end if;
  end loop;
end;
$$;

revoke all on function private.leave_no_shift_days(
  date, date, daterange[], daterange[], date[], date[], daterange[], date[], date[], date[], date[],
  integer[], integer, date, date
) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. leave_day_answers
-- ---------------------------------------------------------------------------------------------

create table public.leave_day_answers (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  leave_request_id uuid not null,
  version integer not null constraint leave_day_answers_version check (version >= 1),
  -- The days answered, and which of them were working days. Null: the answer for them is taken back.
  days date[] not null
    constraint leave_day_answers_days check (
      cardinality(days) between 1 and 62 and array_position(days, null) is null
    ),
  working date[]
    constraint leave_day_answers_working check (
      working is null or (working <@ days and array_position(working, null) is null)
    ),
  reason text not null
    constraint leave_day_answers_reason check (char_length(reason) between 3 and 300),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint leave_day_answers_organisation_id_id_key unique (organisation_id, id),
  constraint leave_day_answers_version_key unique (organisation_id, leave_request_id, version),
  constraint leave_day_answers_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint leave_day_answers_request_fkey foreign key (organisation_id, leave_request_id)
    references public.leave_requests (organisation_id, id)
);

create index leave_day_answers_worker_idx on public.leave_day_answers (organisation_id, worker_id);

comment on table public.leave_day_answers is
  'Which days of an approved leave with no shift were working days, as whoever prepares payroll said (slice 12.10). Insert-only: for each day the newest version counts, and a version with no working days list takes it back. Nothing once the leave is cancelled. Written only by answer_leave_days.';

create function private.leave_day_answers_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'An answer about leave days is kept as it was written. Add a new one instead.'
      using errcode = 'MLLN1';
  end if;
  new.created_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function private.leave_day_answers_guard() from public, anon, authenticated;

create trigger leave_day_answers_stamp before insert or update on public.leave_day_answers
  for each row execute function private.leave_day_answers_guard();
create trigger leave_day_answers_guard before delete on public.leave_day_answers
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.leave_day_answers_guard();
create trigger leave_day_answers_no_truncate before truncate on public.leave_day_answers
  for each statement execute function private.append_only_no_truncate();
alter table public.leave_day_answers enable always trigger leave_day_answers_stamp;
alter table public.leave_day_answers enable always trigger leave_day_answers_guard;
alter table public.leave_day_answers enable always trigger leave_day_answers_no_truncate;

alter table public.leave_day_answers enable row level security;
create policy leave_day_answers_select on public.leave_day_answers
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'hr', 'finance'])));
create policy leave_day_answers_area on public.leave_day_answers as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['payroll'])));
revoke all on table public.leave_day_answers from anon, authenticated, service_role;
grant select on table public.leave_day_answers to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('leave_day_answers', '{payroll}', '{payroll}', null, false, null);

create trigger leave_day_answers_area_ins after insert on public.leave_day_answers
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger leave_day_answers_area_upd after update on public.leave_day_answers
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger leave_day_answers_area_del after delete on public.leave_day_answers
  referencing old table as old_rows
  for each statement when (not private.deleting_company())
  execute function private.area_write_guard();
alter table public.leave_day_answers enable always trigger leave_day_answers_area_ins;
alter table public.leave_day_answers enable always trigger leave_day_answers_area_upd;
alter table public.leave_day_answers enable always trigger leave_day_answers_area_del;

-- The answer in force for each day of a person's approved leave: the newest version that names it.
create function private.leave_answers_in_force(p_organisation_id uuid, p_worker_id uuid)
returns table (leave_request_id uuid, day date, working boolean, answer_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select x.leave_request_id, x.day, x.day = any (x.working), x.id
  from (
    select distinct on (a.leave_request_id, d.day)
      a.leave_request_id, d.day, a.working, a.id
    from public.leave_day_answers a
    join public.leave_requests q
      on q.organisation_id = a.organisation_id and q.id = a.leave_request_id
        and q.status = 'approved'
    cross join lateral unnest(a.days) as d(day)
    where a.organisation_id = p_organisation_id and a.worker_id = p_worker_id
    order by a.leave_request_id, d.day, a.version desc
  ) x
  where x.working is not null
$$;

revoke all on function private.leave_answers_in_force(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. What the rule reads about a person
-- ---------------------------------------------------------------------------------------------

create function private.leave_dates(p jsonb)
returns date[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(x::date), '{}') from jsonb_array_elements_text(p) x
$$;

create function private.leave_spans(p jsonb)
returns daterange[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(daterange((x ->> 'from')::date, (x ->> 'to')::date, '[]')), '{}')
  from jsonb_array_elements(p) x
$$;

revoke all on function private.leave_dates(jsonb) from public, anon, authenticated;
revoke all on function private.leave_spans(jsonb) from public, anon, authenticated;

-- Everything the rule reads about one person for leave between p_from and p_to, as the worker's form
-- takes it too. p_where: 'client_sites' leaves office days to the usual days. p_as_of: the roster and
-- the leave as they stood then.
create function private.leave_no_shift_data(
  p_organisation_id uuid, p_worker_id uuid, p_from date, p_to date, p_where text,
  p_as_of timestamptz default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- The weeks a leave's own week is read from, either side.
  v_lo date;
  v_hi date;
  v_out jsonb;
begin
  -- Counted from the whole leave, so the answer is the same whichever part of it is asked about.
  select least(p_from, min(q.start_date)) - 98, greatest(p_to, max(q.end_date)) + 98
  into v_lo, v_hi
  from public.leave_requests q
  where q.organisation_id = p_organisation_id and q.worker_id = p_worker_id
    and (q.status = 'approved' or q.cancelled_at > p_as_of)
    and q.start_date <= p_to + 7 and q.end_date >= p_from - 7;
  if p_where <> 'client_sites' then
    raise exception 'Unknown place for leave days with no shift: %', p_where using errcode = '22023';
  end if;
  with person as (
    select w.start_date, w.end_date, coalesce(w.usual_work_days, o.default_work_days) as usual,
      o.work_days_per_week as per_week
    from public.workers w
    join public.organisations o on o.id = w.organisation_id
    where w.organisation_id = p_organisation_id and w.id = p_worker_id
  ),
  -- Office days, and days they don't clock in: the usual days decide those.
  skip as materialized (
    select wa.effective_from as f, coalesce(wa.effective_to, '2100-12-31') as t
    from public.worker_assignments wa
    join public.sites s on s.organisation_id = wa.organisation_id and s.id = wa.site_id
    where wa.organisation_id = p_organisation_id and wa.worker_id = p_worker_id
      and s.kind = 'office'
    union all
    select x.from_date, x.to_date
    from private.attendance_pay_off_ranges(
      p_organisation_id, array[p_worker_id], '2000-01-01', '2100-12-31'
    ) x
  ),
  shifts as materialized (
    select distinct a.shift_date as day
    from public.shift_assignments a
    where a.organisation_id = p_organisation_id and a.worker_id = p_worker_id
      and (a.status = 'assigned' or a.removed_reason = 'on_leave' or a.removed_at > p_as_of)
      and (p_as_of is null or a.assigned_at <= p_as_of)
      and not exists (select 1 from skip k where a.shift_date between k.f and k.t)
  ),
  ends as (select min(s.day) as first_day, max(s.day) as last_day from shifts s),
  -- Leave approved since p_as_of too, not asked about: the days it left empty say nothing of their week.
  leave as (
    select q.start_date as f, q.end_date as t, p_as_of is null or q.decided_at <= p_as_of as asked
    from public.leave_requests q
    where q.organisation_id = p_organisation_id and q.worker_id = p_worker_id
      and (q.status = 'approved' or q.cancelled_at > p_as_of)
      and q.start_date <= v_hi and q.end_date >= v_lo
  ),
  -- Their rotation, where it is for a place they are mapped to that day.
  rotation as (
    select g.day, substr(
      p.cycle, 1 + mod(mod(g.day - r.anchor_date, p.cycle_days) + p.cycle_days, p.cycle_days), 1
    ) <> 'O' as on_day
    from public.worker_rotations r
    join public.rotation_patterns p
      on p.organisation_id = r.organisation_id and p.id = r.pattern_id
    cross join lateral (
      select x::date as day
      from generate_series(
        greatest(r.effective_from, v_lo), least(coalesce(r.effective_to, v_hi), v_hi),
        interval '1 day'
      ) x
    ) g
    where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
      and exists (
        select 1
        from public.posts o
        join public.worker_assignments wa
          on wa.organisation_id = o.organisation_id and wa.site_id = o.site_id
        where o.organisation_id = p_organisation_id and o.id in (r.post_id, r.night_post_id)
          and wa.worker_id = p_worker_id and wa.effective_from <= g.day
          and (wa.effective_to is null or wa.effective_to >= g.day)
      )
  ),
  answers as (
    select i.day, i.working from private.leave_answers_in_force(p_organisation_id, p_worker_id) i
  )
  select jsonb_build_object(
    'leave', coalesce((
      select jsonb_agg(jsonb_build_object('from', l.f, 'to', l.t) order by l.f, l.t) from leave l
    ), '[]'::jsonb),
    'asked', coalesce((
      select jsonb_agg(jsonb_build_object('from', l.f, 'to', l.t) order by l.f, l.t) from leave l
      where l.asked
    ), '[]'::jsonb),
    'shifts', coalesce((
      select jsonb_agg(s.day order by s.day) from shifts s, ends e
      where s.day between v_lo and v_hi or s.day in (e.first_day, e.last_day)
    ), '[]'::jsonb),
    'holidays', coalesce((
      select jsonb_agg(distinct h.holiday_date order by h.holiday_date)
      from public.public_holidays h
      where h.organisation_id = p_organisation_id and h.removed_at is null
        and h.holiday_date between v_lo and v_hi
    ), '[]'::jsonb),
    'skip', coalesce((
      select jsonb_agg(jsonb_build_object('from', k.f, 'to', k.t) order by k.f, k.t) from skip k
      where k.f <= v_hi and k.t >= v_lo
    ), '[]'::jsonb),
    'rotation_on', coalesce((
      select jsonb_agg(distinct r.day order by r.day) from rotation r where r.on_day
    ), '[]'::jsonb),
    'rotation_off', coalesce((
      select jsonb_agg(distinct r.day order by r.day) from rotation r where not r.on_day
    ), '[]'::jsonb),
    'answered_on', coalesce((
      select jsonb_agg(distinct a.day order by a.day) from answers a where a.working
    ), '[]'::jsonb),
    'answered_off', coalesce((
      select jsonb_agg(distinct a.day order by a.day) from answers a where not a.working
    ), '[]'::jsonb),
    'usual', to_jsonb(p.usual),
    'per_week', p.per_week,
    'start_date', p.start_date,
    'end_date', p.end_date
  ) into v_out
  from person p;
  return v_out;
end;
$$;

revoke all on function private.leave_no_shift_data(uuid, uuid, date, date, text, timestamptz)
  from public, anon, authenticated;

-- A person's days of approved leave with no shift between p_from and p_to, whether each was a working
-- day, and how that is known. p_where: where it applies ('client_sites': office days stay on the usual
-- days). p_as_of answers as the roster and the leave stood then. p_leave asks about one leave, approved
-- or not. p_answers false: as if payroll had answered nothing. It doesn't look at when the rule starts:
-- whoever asks does.
create function private.leave_days_without_shift(
  p_organisation_id uuid, p_worker_id uuid, p_from date, p_to date, p_where text,
  p_site uuid default null, p_as_of timestamptz default null, p_leave daterange default null,
  p_answers boolean default true
)
returns table (day date, how text, working boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v jsonb;
  v_leave daterange[];
begin
  -- Most people have no leave there: nothing is read.
  if p_leave is null and not exists (
    select 1 from public.leave_requests q
    where q.organisation_id = p_organisation_id and q.worker_id = p_worker_id
      and (q.status = 'approved' or q.cancelled_at > p_as_of)
      and q.start_date <= p_to and q.end_date >= p_from
  ) then
    return;
  end if;
  v := private.leave_no_shift_data(
    p_organisation_id, p_worker_id, least(p_from, lower(p_leave)),
    greatest(p_to, upper(p_leave) - 1), p_where, p_as_of
  );
  if v is null then
    return;
  end if;
  v_leave := private.leave_spans(v -> 'leave');
  return query
  select d.day, d.how, d.working
  from private.leave_no_shift_days(
    p_from, p_to, case when p_leave is null then private.leave_spans(v -> 'asked') else array[p_leave] end, v_leave,
    private.leave_dates(v -> 'shifts'), private.leave_dates(v -> 'holidays'),
    private.leave_spans(v -> 'skip'),
    private.leave_dates(v -> 'rotation_on'), private.leave_dates(v -> 'rotation_off'),
    case when p_answers then private.leave_dates(v -> 'answered_on') else '{}' end,
    case when p_answers then private.leave_dates(v -> 'answered_off') else '{}' end,
    array(select x::integer from jsonb_array_elements_text(v -> 'usual') x),
    (v ->> 'per_week')::integer, (v ->> 'start_date')::date, (v ->> 'end_date')::date
  ) d;
end;
$$;

revoke all on function private.leave_days_without_shift(
  uuid, uuid, date, date, text, uuid, timestamptz, daterange, boolean
) from public, anon, authenticated;

-- The same days as payroll reads them: whether the rule (or an answer) decides each, and for an
-- answered day what the rule says without the answer.
create function private.leave_no_shift_json(
  p_organisation_id uuid, p_worker_id uuid, p_from date, p_to date,
  p_as_of timestamptz default null, p_leave daterange default null
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with found as materialized (
    select d.day, d.how, d.working
    from private.leave_days_without_shift(
      p_organisation_id, p_worker_id, p_from, p_to, 'client_sites', null, p_as_of, p_leave
    ) d
  ),
  bare as materialized (
    select b.day, b.how, b.working
    from private.leave_days_without_shift(
      p_organisation_id, p_worker_id, p_from, p_to, 'client_sites', null, p_as_of, p_leave, false
    ) b
    where exists (select 1 from found f where f.how = 'answer')
  )
  select jsonb_agg(
    jsonb_build_object(
      'date', f.day, 'how', f.how, 'working', f.working,
      'applies', f.how = 'answer' or f.day >= s.starts_on
    ) || case when f.how = 'answer' and b.day is not null then jsonb_build_object('instead',
      jsonb_build_object('how', b.how, 'working', b.working, 'applies', f.day >= s.starts_on)
    ) else '{}'::jsonb end
    order by f.day
  )
  from found f
  cross join (select private.leave_no_shift_from(p_organisation_id) as starts_on) s
  left join bare b on b.day = f.day
$$;

revoke all on function private.leave_no_shift_json(uuid, uuid, date, date, timestamptz, daterange)
  from public, anon, authenticated;

-- What posted payslips took for a leave's days between p_from and p_to, carried parts included (as a
-- refund would give it back). Null when no standing payslip but p_run_id's settled them.
create function private.leave_taken_kobo(
  p_organisation_id uuid, p_request_id uuid, p_from date, p_to date, p_run_id uuid
)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select sum(coalesce((
    select sum(case when l.code = 'leave_arrears'
      then coalesce(
        private.leave_arrears_wanted(l.organisation_id, l.payslip_id, l.label), l.amount_kobo)
      else private.recovery_carried_kobo(l.organisation_id, l.payslip_id, l.label) - l.amount_kobo
    end)
    from public.payslip_lines l
    where l.organisation_id = s.organisation_id and l.payslip_id = s.payslip_id
      and l.position = any (s.line_positions) and l.code in ('leave_deduction', 'leave_arrears')
  ), 0))::bigint
  from public.payslip_sources s
  where s.organisation_id = p_organisation_id and s.source_kind = 'leave_request'
    and s.source_id = p_request_id and s.stands
    and daterange(s.from_date, s.to_date, '[]') && daterange(p_from, p_to, '[]')
    and (p_run_id is null or s.run_id <> p_run_id)
$$;

revoke all on function private.leave_taken_kobo(uuid, uuid, date, date, uuid)
  from public, anon, authenticated;

-- What leave approved after its cycle was paid adds to its item in payroll_leave_corrections: its days
-- with no shift as that run stood; how far the roster went then, once the rule is in force for the
-- cycle (later shifts would turn its last days into days off); and, when any late leave of that cycle
-- adds working days to it, the person's other leave there with what was already taken for it: the days
-- of every late leave join the cycle's working days. A null p_request_id gives all of that leave.
create function private.leave_arrears_extras(
  p_organisation_id uuid, p_worker_id uuid, p_request_id uuid, p_period_start date,
  p_period_end date, p_approved_at timestamptz, p_run_id uuid
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with cycle as materialized (
    select q.id, q.start_date, t.counting, lp.pay_percent, lp.pay_below_service,
      q.decided_at > p_approved_at as late, c.f, c.t,
      private.leave_no_shift_json(
        p_organisation_id, p_worker_id, c.f, c.t, p_approved_at,
        daterange(q.start_date, q.end_date, '[]')
      ) as j
    from public.leave_requests q
    join public.leave_types t on t.organisation_id = q.organisation_id and t.id = q.leave_type_id
    left join public.leave_request_pay lp
      on lp.organisation_id = q.organisation_id and lp.request_id = q.id
    cross join lateral (
      select greatest(q.start_date, p_period_start) as f, least(q.end_date, p_period_end) as t
    ) c
    where q.organisation_id = p_organisation_id and q.worker_id = p_worker_id
      and q.status = 'approved' and q.start_date <= p_period_end and q.end_date >= p_period_start
  ),
  -- Leave that run already knew asks nothing again.
  days as (select max(c.j::text) filter (where c.id = p_request_id and c.late)::jsonb as j from cycle c),
  others as (
    select jsonb_agg(
      jsonb_build_object(
        'request_id', c.id, 'late', c.late, 'counting', c.counting, 'pay_percent', c.pay_percent,
        'pay_below_service', c.pay_below_service, 'from', c.f, 'to', c.t,
        'taken_kobo',
          private.leave_taken_kobo(p_organisation_id, c.id, c.f, c.t, p_run_id)::text,
        'leave_no_shift', coalesce(c.j, '[]'::jsonb)
      ) order by c.start_date, c.id
    ) as j
    from cycle c
    where c.id is distinct from p_request_id
      and (c.late or c.pay_percent is null or c.pay_percent < 100 or c.pay_below_service)
      and exists (
        select 1 from cycle x
        cross join lateral jsonb_array_elements(x.j) d
        where x.late and (d ->> 'working')::boolean and (d ->> 'applies')::boolean
      )
  ),
  last as (
    select max(a.shift_date) filter (
        where a.assigned_at <= p_approved_at
          and (a.status = 'assigned' or a.removed_reason = 'on_leave' or a.removed_at > p_approved_at)
      ) as then_day,
      max(a.shift_date) filter (
        where a.status = 'assigned' or a.removed_reason = 'on_leave'
      ) as now_day
    from public.shift_assignments a
    where a.organisation_id = p_organisation_id and a.worker_id = p_worker_id
      and not private.on_office_day(p_organisation_id, p_worker_id, a.shift_date)
  )
  select case when d.j is null then '{}'::jsonb else jsonb_build_object('leave_no_shift', d.j) end
    || case
      when p_period_start >= private.leave_no_shift_from(p_organisation_id)
        and l.then_day is distinct from l.now_day
        then jsonb_build_object('rostered_to', coalesce(l.then_day, p_period_start - 1))
      else '{}'::jsonb
    end
    || case when o.j is null then '{}'::jsonb else jsonb_build_object('others', o.j) end
  from days d, last l, others o
$$;

revoke all on function private.leave_arrears_extras(uuid, uuid, uuid, date, date, timestamptz, uuid)
  from public, anon, authenticated;

-- Paid cycles that ended before p_start where leave was already taken back and another leave approved
-- late adds working days: what was taken may now be more than the pay for those days (later paid leave
-- is never an item of its own, so it is only seen here). The engine works out by how much, and warns
-- (leave_over_taken). told_kobo: what standing payslips' approved runs already warned of for that
-- cycle, so each amount is asked about once, whether it was added or only acknowledged.
create function private.leave_paid_cycles(
  p_organisation_id uuid, p_start date, p_from date, p_worker_ids uuid[], p_run_id uuid
)
returns table (worker_id uuid, period_start date, item jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  with cycle as (
    select distinct q.worker_id, r.id as run_id, r.period_start, r.period_end, r.approved_at,
      s.rostered_days
    from public.leave_requests q
    join public.payroll_runs r on r.organisation_id = q.organisation_id and r.kind = 'regular'
      and r.status in ('approved', 'released') and r.period_end < p_start
      and r.period_start <= q.end_date and r.period_end >= q.start_date
      and r.approved_at < q.decided_at
    join public.payslips s
      on s.organisation_id = r.organisation_id and s.run_id = r.id and s.worker_id = q.worker_id
    where q.organisation_id = p_organisation_id and q.status = 'approved'
      and (p_worker_ids is null or q.worker_id = any (p_worker_ids))
      and q.start_date < p_start and q.end_date >= p_from
      and exists (
        select 1 from public.leave_requests o
        where o.organisation_id = q.organisation_id and o.worker_id = q.worker_id
          and o.status = 'approved' and o.id <> q.id
          and o.start_date <= r.period_end and o.end_date >= r.period_start
          and private.leave_taken_kobo(
            o.organisation_id, o.id, greatest(o.start_date, r.period_start),
            least(o.end_date, r.period_end), p_run_id
          ) > 0
      )
  )
  select c.worker_id, c.period_start, jsonb_build_object(
    'period_start', c.period_start,
    'period_end', c.period_end,
    'rostered_days', c.rostered_days,
    'shifts', coalesce((
      select jsonb_agg(
        jsonb_build_object('date', a.shift_date, 'on_leave', a.status = 'removed')
        order by a.shift_date, a.id
      )
      from public.shift_assignments a
      where a.organisation_id = p_organisation_id and a.worker_id = c.worker_id
        and a.shift_date between c.period_start and c.period_end
        and (a.status = 'assigned' or a.removed_reason = 'on_leave')
    ), '[]'::jsonb),
    'told_kobo', coalesce((
      select sum((a.detail ->> 'amount_kobo')::bigint)
      from public.payroll_anomalies a
      join public.payroll_runs r on r.organisation_id = a.organisation_id and r.id = a.run_id
      where a.organisation_id = p_organisation_id and a.worker_id = c.worker_id
        and a.code = 'leave_over_taken'
        and a.detail ->> 'period_start' = c.period_start::text
        and r.status in ('approved', 'released') and (p_run_id is null or r.id <> p_run_id)
        and exists (
          select 1 from public.payslip_sources s
          where s.organisation_id = a.organisation_id and s.run_id = a.run_id
            and s.worker_id = a.worker_id and s.stands
        )
    ), 0)::text,
    -- Every naira of it after tax: it never lowered the pension base.
    'after_tax', not exists (
      select 1
      from public.payslip_sources s
      join public.payslip_lines l on l.organisation_id = s.organisation_id
        and l.payslip_id = s.payslip_id and l.position = any (s.line_positions)
        and l.code = 'leave_deduction'
      where s.organisation_id = p_organisation_id and s.worker_id = c.worker_id
        and s.source_kind = 'leave_request' and s.stands
        and s.from_date <= c.period_end and s.to_date >= c.period_start
        and (p_run_id is null or s.run_id <> p_run_id)
    )
  ) || x.extras
  from cycle c
  cross join lateral (
    select private.leave_arrears_extras(
      p_organisation_id, c.worker_id, null, c.period_start, c.period_end, c.approved_at, p_run_id
    ) as extras
  ) x
  where x.extras ? 'others'
$$;

revoke all on function private.leave_paid_cycles(uuid, date, date, uuid[], uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. Answering, and the list on a run
-- ---------------------------------------------------------------------------------------------

-- A leave's days with no shift, as payroll can answer them. state: 'open' (an answer counts), 'paid' (a
-- posted run already paid the day knowing the leave, or took it back since), 'part' (as 'open', but they
-- joined or left inside that paid cycle, so payroll can't take it back by itself), 'review' (on a run
-- waiting for approval).
create function private.leave_answer_days(p_organisation_id uuid, p_request_id uuid)
returns table (day date, how text, working boolean, applies boolean, instead jsonb, state text)
language sql
stable
security definer
set search_path = ''
as $$
  with q as (
    select r.id, r.worker_id, r.start_date, r.end_date, r.decided_at,
      coalesce(lp.pay_percent < 100 or lp.pay_below_service, true) as reduced
    from public.leave_requests r
    left join public.leave_request_pay lp
      on lp.organisation_id = r.organisation_id and lp.request_id = r.id
    where r.organisation_id = p_organisation_id and r.id = p_request_id and r.status = 'approved'
  ),
  -- The runs that paid them whole cycles this leave is in.
  paid as (
    select r.id, r.kind, r.period_start, r.period_end, r.approved_at
    from q
    join public.payslips s on s.organisation_id = p_organisation_id and s.worker_id = q.worker_id
    join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
    where r.status in ('approved', 'released')
      and (r.kind = 'regular'
        or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')))
      and r.period_start <= q.end_date and r.period_end >= q.start_date
  ),
  -- The leave in pieces: each paid cycle as its run saw it, and the rest as it is now.
  pieces as (
    select p.period_start as f, p.period_end as t, p.approved_at as as_of,
      case when p.kind = 'regular' and q.decided_at > p.approved_at and q.reduced
        -- A draft that lists the leave hasn't settled it.
        and not exists (
          select 1 from public.payslip_sources s
          join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
          where s.organisation_id = p_organisation_id and s.source_kind = 'leave_request'
            and s.source_id = q.id and s.stands and r.status in ('approved', 'released')
            and daterange(s.from_date, s.to_date, '[]')
              && daterange(p.period_start, p.period_end, '[]')
        ) then case when w.start_date <= p.period_start
          and coalesce(w.end_date, p.period_end) >= p.period_end then 'open' else 'part' end
        else 'paid' end as state
    from q
    join public.workers w on w.organisation_id = p_organisation_id and w.id = q.worker_id
    cross join paid p
    union all
    select null, null, null, 'open'
  ),
  days as (
    select (x ->> 'date')::date as day, x ->> 'how' as how, (x ->> 'working')::boolean as working,
      (x ->> 'applies')::boolean as applies, x -> 'instead' as instead, p.state
    from q
    cross join pieces p
    cross join lateral jsonb_array_elements(coalesce(private.leave_no_shift_json(
      p_organisation_id, q.worker_id, greatest(q.start_date, p.f), least(q.end_date, p.t), p.as_of,
      daterange(q.start_date, q.end_date, '[]')
    ), '[]'::jsonb)) x
    where p.f is not null
      or not exists (
        select 1 from paid c where (x ->> 'date')::date between c.period_start and c.period_end
      )
  )
  select d.day, d.how, d.working, d.applies, d.instead,
    case when d.state = 'open' and exists (
      select 1
      from public.payslips s
      join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
      where s.organisation_id = p_organisation_id and s.worker_id = q.worker_id
        and r.status = 'review' and r.period_end >= d.day
        and (r.period_start <= d.day or exists (select 1 from paid c where d.day between c.period_start and c.period_end))
    ) then 'review' else d.state end
  from days d
  cross join q
$$;

revoke all on function private.leave_answer_days(uuid, uuid) from public, anon, authenticated;

-- What a leave counts on a balance by its shifts, this rule and the answers (working-day types): shown
-- beside what was taken when it was approved, never written.
create function private.leave_days_expected(p_organisation_id uuid, p_request_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  with q as (
    select r.worker_id, r.start_date as f, r.end_date as t,
      private.leave_no_shift_data(
        p_organisation_id, r.worker_id, r.start_date, r.end_date, 'client_sites'
      ) as v
    from public.leave_requests r
    where r.organisation_id = p_organisation_id and r.id = p_request_id
  ),
  ruled as (
    select d.day, d.working from private.leave_answer_days(p_organisation_id, p_request_id) d
    where d.applies and d.how <> 'unclear'
  )
  select count(*)::integer
  from q
  cross join lateral (
    select x::date as day from generate_series(q.f, q.t, interval '1 day') x
  ) g
  where not q.v -> 'holidays' ? g.day::text
    and coalesce(
      (select r.working from ruled r where r.day = g.day),
      q.v -> 'shifts' ? g.day::text
        or ((
            g.day > coalesce((select max(s) from jsonb_array_elements_text(q.v -> 'shifts') s)::date,
              '2000-01-01')
            or exists (
              select 1 from jsonb_array_elements(q.v -> 'skip') k
              where g.day between (k ->> 'from')::date and (k ->> 'to')::date
            )
          )
          and q.v -> 'usual' @> to_jsonb(extract(isodow from g.day)::integer))
    )
$$;

revoke all on function private.leave_days_expected(uuid, uuid) from public, anon, authenticated;

-- Who answered for a run's leave days, so they can't approve or release it (part of
-- private.pay_change_authors). For each day the newest answer decides; taking one back counts unless
-- every answer before it was the same person's own. Days in the run's cycle, and days of an earlier
-- cycle answered since the last approved run or paid on this one.
create function private.leave_answer_authors(
  p_organisation_id uuid, p_run_id uuid, p_kind text, p_start date, p_end date,
  p_approved_at timestamptz
)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with last as (
    select max(a.approved_at) as approved_at
    from public.payroll_runs a
    where a.organisation_id = p_organisation_id and a.kind = 'regular'
      and a.status in ('approved', 'released') and a.id is distinct from p_run_id
      and (p_approved_at is null or a.approved_at < p_approved_at)
  ),
  answers as (
    select a.leave_request_id, a.worker_id, a.version, a.working, a.created_by, a.created_at, d.day,
      row_number() over (partition by a.leave_request_id, d.day order by a.version desc) as rn
    from public.leave_day_answers a
    join public.leave_requests q
      on q.organisation_id = a.organisation_id and q.id = a.leave_request_id
        and q.status = 'approved'
    cross join lateral unnest(a.days) as d(day)
    where a.organisation_id = p_organisation_id
      and (p_approved_at is null or a.created_at <= p_approved_at)
      and d.day <= p_end
  )
  select distinct n.created_by
  from answers n
  cross join last
  where n.rn = 1
    and (n.working is not null or exists (
      select 1 from answers o
      where o.leave_request_id = n.leave_request_id and o.day = n.day and o.rn > 1
        and o.created_by <> n.created_by
    ))
    and (
      n.day >= p_start
      or last.approved_at is null or n.created_at > last.approved_at
      or exists (
        select 1 from public.payslip_sources s
        where s.organisation_id = p_organisation_id and s.run_id = p_run_id
          and s.source_kind = 'leave_request' and s.source_id = n.leave_request_id
          and n.day between s.from_date and s.to_date
      )
    )
    and case
      when p_kind = 'regular' then not exists (
        select 1 from public.payslips s
        where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      ) or exists (
        select 1 from public.payslips s
        where s.organisation_id = p_organisation_id and s.run_id = p_run_id
          and s.worker_id = n.worker_id
      )
      else private.pay_run_whole_cycle(p_organisation_id, p_run_id) and exists (
        select 1 from public.payroll_run_workers x
        where x.organisation_id = p_organisation_id and x.run_id = p_run_id
          and x.worker_id = n.worker_id
      )
    end
$$;

revoke all on function private.leave_answer_authors(uuid, uuid, text, date, date, timestamptz)
  from public, anon, authenticated;

-- Says which of a leave's days with no shift were working days (p_working null: take the answer for
-- p_days back). With p_dry_run nothing is kept. p_run_id: the run it is asked from; the answer then
-- comes back as that run would read it, for the pay effect.
create function private.answer_leave_days(
  p_organisation_id uuid, p_request_id uuid, p_days date[], p_working date[], p_reason text,
  p_dry_run boolean, p_no_approver_known boolean, p_run_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_reason text;
  v_worker uuid;
  v_taken integer;
  v_counting text;
  v_days date[];
  v_working date[];
  v_states text[];
  v_id uuid := gen_random_uuid();
  v_version integer;
  v_approver boolean;
  v_known boolean := coalesce(p_no_approver_known, false);
  v_dry boolean := coalesce(p_dry_run, false);
  v_run public.payroll_runs%rowtype;
  v_out jsonb;
  v_before jsonb;
begin
  if private.from_lira_card() then
    raise exception 'Which leave days were working days is answered on the payroll run, not through Lira.'
      using errcode = 'MLLN0';
  end if;
  select q.worker_id, q.days, t.counting into v_worker, v_taken, v_counting
  from public.leave_requests q
  join public.leave_types t on t.organisation_id = q.organisation_id and t.id = q.leave_type_id
  where q.organisation_id = p_organisation_id and q.id = p_request_id;
  if v_worker is null then
    -- Says nothing about a leave of another company, or to someone who doesn't prepare payroll.
    perform private.require_payroll_preparer(p_organisation_id);
    raise exception 'That leave wasn''t found.' using errcode = '22023';
  end if;
  select c.by_user, c.reason into v_uid, v_reason
  from private.pay_change_start(
    p_organisation_id, v_worker, coalesce(p_reason, case when v_dry then 'Preview' end)
  ) c;
  v_days := array(select distinct d from unnest(p_days) d where d is not null order by d);
  v_working := case when p_working is not null then
    array(select distinct d from unnest(p_working) d where d is not null order by d) end;
  if cardinality(v_days) not between 1 and 62 or not coalesce(v_working <@ v_days, true) then
    raise exception 'Choose 1 to 62 days of the leave.' using errcode = 'MLLN2';
  end if;
  -- A run being submitted or approved now finishes first, or waits and is refused as changed.
  perform 1 from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.kind in ('regular', 'off_cycle')
    and r.status in ('draft', 'review') and r.discarded_at is null and r.period_end >= v_days[1]
  order by r.id
  for update;

  select array_agg(distinct coalesce(l.state, 'none')) into v_states
  from unnest(v_days) d
  left join private.leave_answer_days(p_organisation_id, p_request_id) l on l.day = d;
  if 'none' = any (v_states) then
    raise exception 'Only days of approved leave with no shift can be answered. The leave or the roster may have changed: reload the page.'
      using errcode = 'MLLN2';
  end if;
  if 'part' = any (v_states) then
    raise exception 'They joined or left inside a cycle that is already paid, so an answer would change nothing. Settle those days by hand.'
      using errcode = 'MLLN2';
  end if;
  if v_states && array['paid', 'review'] then
    raise exception 'A payroll run that is submitted, approved or released already pays that leave.'
      using errcode = 'MLLN3';
  end if;
  if v_working is null and not exists (
    select 1 from private.leave_answers_in_force(p_organisation_id, v_worker) i
    where i.leave_request_id = p_request_id and i.day = any (v_days)
  ) then
    raise exception 'Those days have no answer to take back.' using errcode = 'MLLN2';
  end if;
  if p_run_id is not null then
    select r.* into v_run from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id
      and r.kind in ('regular', 'off_cycle');
    if v_run.id is null then
      raise exception 'That payroll run wasn''t found.' using errcode = '22023';
    end if;
  end if;

  select coalesce(max(a.version), 0) + 1 into v_version
  from public.leave_day_answers a
  where a.organisation_id = p_organisation_id and a.leave_request_id = p_request_id;
  select jsonb_agg(jsonb_build_object('day', i.day, 'working', i.working) order by i.day)
  into v_before
  from private.leave_answers_in_force(p_organisation_id, v_worker) i
  where i.leave_request_id = p_request_id and i.day = any (v_days);
  -- Somebody could approve before it: then somebody must after.
  v_approver := private.pay_change_leaves_approver(p_organisation_id, v_days[1], null);
  begin
    insert into public.leave_day_answers (
      id, organisation_id, worker_id, leave_request_id, version, days, working, reason, created_by
    )
    values (
      v_id, p_organisation_id, v_worker, p_request_id, v_version, v_days, v_working, v_reason, v_uid
    );
    v_approver := not v_approver
      or private.pay_change_leaves_approver(p_organisation_id, v_days[1], null);
    v_out := jsonb_build_object(
      'id', case when not v_dry then v_id end,
      'no_approver', not v_approver,
      'days', (
        select jsonb_agg(
          jsonb_build_object('date', l.day, 'how', l.how, 'working', l.working, 'applies', l.applies)
          order by l.day
        )
        from private.leave_answer_days(p_organisation_id, p_request_id) l
      ),
      'taken_days', v_taken,
      'counted_days', case when v_counting = 'working_days'
        then private.leave_days_expected(p_organisation_id, p_request_id) else v_taken end
    );
    if v_run.id is not null then
      v_out := v_out || jsonb_build_object(
        'leave_no_shift', coalesce(private.leave_no_shift_json(
          p_organisation_id, v_worker, v_run.period_start, v_run.period_end
        ), '[]'::jsonb),
        'arrears', coalesce((
          select jsonb_agg(
            jsonb_build_object('request_id', o.id, 'period_start', r.period_start) || x.extra
            order by r.period_start, o.id)
          from public.leave_requests q
          join public.leave_requests o
            on o.organisation_id = q.organisation_id and o.worker_id = q.worker_id
              and o.status = 'approved'
          join public.payroll_runs r
            on r.organisation_id = q.organisation_id and r.kind = 'regular'
              and r.period_start <= o.end_date and r.period_end >= o.start_date
              and r.status in ('approved', 'released') and r.period_end < v_run.period_start
              and r.period_start <= q.end_date and r.period_end >= q.start_date
          join public.payslips s
            on s.organisation_id = r.organisation_id and s.run_id = r.id
              and s.worker_id = q.worker_id
          cross join lateral (
            select private.leave_arrears_extras(
              p_organisation_id, v_worker, o.id, r.period_start, r.period_end, r.approved_at, v_run.id
            ) as extra
          ) x
          where q.organisation_id = p_organisation_id and q.id = p_request_id
        ), '[]'::jsonb)
      );
    end if;
    if v_dry then
      raise exception 'tried' using errcode = 'NPTRY';
    end if;
  exception when sqlstate 'NPTRY' then null;
  end;
  if v_dry then
    return v_out;
  end if;
  if not v_approver and not v_known then
    raise exception 'After this, nobody could approve payroll: whoever answers can''t also approve it. Tick that you know, or ask someone who doesn''t approve payroll to answer.'
      using errcode = 'MLLN4';
  end if;
  update public.payroll_runs r set needs_recalculation = true
  where r.organisation_id = p_organisation_id and r.status = 'draft' and r.discarded_at is null
    and r.period_end >= v_days[1] and not r.needs_recalculation
    and (r.kind = 'regular' or (r.kind = 'off_cycle' and exists (
      select 1 from public.payroll_run_workers x
      where x.organisation_id = p_organisation_id and x.run_id = r.id and x.worker_id = v_worker
    )));
  perform private.log_audit_impl(
    p_organisation_id,
    case when v_working is null then 'payroll.leave_days_taken_back'
      else 'payroll.leave_days_answered' end,
    'leave_day_answers', v_id,
    jsonb_build_object('worker_id', v_worker, 'answers', v_before),
    jsonb_build_object(
      'worker_id', v_worker, 'leave_request_id', p_request_id, 'version', v_version,
      'days', to_jsonb(v_days), 'working', to_jsonb(v_working)
    ),
    v_reason
  );
  return v_out;
end;
$$;

revoke all on function private.answer_leave_days(
  uuid, uuid, date[], date[], text, boolean, boolean, uuid
) from public, anon;
grant execute on function private.answer_leave_days(
  uuid, uuid, date[], date[], text, boolean, boolean, uuid
) to authenticated;

create function public.answer_leave_days(
  p_organisation_id uuid, p_request_id uuid, p_days date[], p_working date[] default null,
  p_reason text default null, p_dry_run boolean default false,
  p_no_approver_known boolean default false, p_run_id uuid default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.answer_leave_days(
    p_organisation_id, p_request_id, p_days, p_working, p_reason, p_dry_run, p_no_approver_known,
    p_run_id
  )
$$;

revoke all on function public.answer_leave_days(
  uuid, uuid, date[], date[], text, boolean, boolean, uuid
) from public, anon;
grant execute on function public.answer_leave_days(
  uuid, uuid, date[], date[], text, boolean, boolean, uuid
) to authenticated;

-- The run's card "Leave days with no shift": each person's approved leave with such days, how each
-- counts, and who answered, when and why. For whoever sees payroll.
create function private.payroll_leave_days(p_organisation_id uuid, p_run_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_run public.payroll_runs%rowtype;
begin
  perform private.require_payroll_reader(p_organisation_id);
  select r.* into v_run from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.id = p_run_id
    and (r.kind = 'regular' or private.pay_run_whole_cycle(p_organisation_id, r.id));
  if v_run.id is null then
    return '[]'::jsonb;
  end if;
  return coalesce((
    with people as (
      select s.worker_id from public.payslips s
      where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      union
      select x.worker_id from public.payroll_run_workers x
      where x.organisation_id = p_organisation_id and x.run_id = p_run_id
    ),
    leave as (
      select q.*, t.name as type_name, lp.pay_percent, w.first_name, w.last_name, w.staff_id
      from public.leave_requests q
      join people p on p.worker_id = q.worker_id
      join public.workers w on w.organisation_id = q.organisation_id and w.id = q.worker_id
      join public.leave_types t
        on t.organisation_id = q.organisation_id and t.id = q.leave_type_id
      left join public.leave_request_pay lp
        on lp.organisation_id = q.organisation_id and lp.request_id = q.id
      where q.organisation_id = p_organisation_id and q.status = 'approved'
        and q.start_date <= v_run.period_end
        and (q.end_date >= v_run.period_start or (
          q.end_date >= v_run.period_start - 400 and exists (
            select 1
            from public.payroll_runs r
            join public.payslips s
              on s.organisation_id = r.organisation_id and s.run_id = r.id
                and s.worker_id = q.worker_id
            where r.organisation_id = p_organisation_id and r.kind = 'regular'
              and r.status in ('approved', 'released') and r.approved_at < q.decided_at
              and r.period_start <= q.end_date and r.period_end >= q.start_date
              and r.period_end < v_run.period_start
          )
        ))
    ),
    listed as (
      select l.*, d.open_days
      from leave l
      cross join lateral (
        select jsonb_agg(
          jsonb_build_object(
            'date', x.day, 'how', x.how, 'working', x.working, 'applies', x.applies,
            'can_answer', x.state = 'open' and v_run.status = 'draft', 'part', x.state = 'part',
            'holiday', exists (
              select 1 from public.public_holidays h
              where h.organisation_id = p_organisation_id and h.removed_at is null
                and h.holiday_date = x.day
            )
          ) order by x.day
        ) as open_days
        from private.leave_answer_days(p_organisation_id, l.id) x
        where x.day <= v_run.period_end
          -- An earlier cycle's days only while this run can still settle them, or once it did.
          and (x.day >= v_run.period_start or x.state <> 'paid' or exists (
            select 1 from public.payslip_sources s
            where s.organisation_id = p_organisation_id and s.run_id = p_run_id
              and s.source_kind = 'leave_request' and s.source_id = l.id
              and x.day between s.from_date and s.to_date
          ))
      ) d
      where d.open_days is not null
    )
    select jsonb_agg(
      jsonb_build_object(
        'worker_id', l.worker_id, 'name', btrim(l.first_name || ' ' || l.last_name),
        'staff_id', l.staff_id, 'request_id', l.id, 'type_name', l.type_name,
        'pay_percent', l.pay_percent, 'start_date', l.start_date, 'end_date', l.end_date,
        'own', l.worker_id in (select private.my_identity_worker_ids()),
        'days', l.open_days,
        'answers', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'at', a.created_at, 'by', coalesce(nullif(btrim(f.full_name), ''), 'Someone who left'),
              'reason', a.reason, 'days', to_jsonb(a.days), 'working', to_jsonb(a.working)
            ) order by a.version desc
          )
          from public.leave_day_answers a
          left join public.profiles f on f.user_id = a.created_by
          where a.organisation_id = p_organisation_id and a.leave_request_id = l.id
        ), '[]'::jsonb)
      )
      order by l.first_name, l.last_name, l.worker_id, l.start_date
    )
    from listed l
  ), '[]'::jsonb);
end;
$$;

revoke all on function private.payroll_leave_days(uuid, uuid) from public, anon;
grant execute on function private.payroll_leave_days(uuid, uuid) to authenticated;

create function public.payroll_leave_days(p_organisation_id uuid, p_run_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.payroll_leave_days(p_organisation_id, p_run_id)
$$;

revoke all on function public.payroll_leave_days(uuid, uuid) from public, anon;
grant execute on function public.payroll_leave_days(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. The reads that use it, from their latest definitions
-- ---------------------------------------------------------------------------------------------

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
  v_late constant regprocedure := 'private.payroll_leave_corrections(uuid, date, uuid[], uuid)'::regprocedure;
  v_leave constant regprocedure := 'private.leave_count_days(uuid, uuid, text, date, date)'::regprocedure;
  v_calendar constant regprocedure := 'private.my_leave_calendar(uuid, date, date)'::regprocedure;
  v_severity constant regprocedure := 'private.payroll_anomaly_severity(text)'::regprocedure;
  v_authors constant regprocedure := 'private.pay_change_authors(uuid, uuid, text, date, date, timestamptz)'::regprocedure;
  v_audit constant regprocedure := 'public.log_audit(uuid, text, text, uuid, jsonb, jsonb, text)'::regprocedure;
begin
  -- Only on someone who has such days, so every other run keeps its inputs (and hash).
  perform private.patch_once(v_run, ' || coalesce(v_attendance -> w.id::text, ''{}''::jsonb) order by w.id -- 12.9', ' || coalesce(v_attendance -> w.id::text, ''{}''::jsonb) -- 12.9
          || coalesce((
            select jsonb_build_object(''leave_no_shift'', n.j)
            from private.leave_no_shift_json(p_organisation_id, w.id, v_start, v_end) as n(j)
            where n.j is not null
          ), ''{}''::jsonb) order by w.id -- 12.10');

  perform private.patch_once(v_late, '      ) as item
    from public.leave_requests q', '      ) || private.leave_arrears_extras( -- 12.10
        p_organisation_id, q.worker_id, q.id, r.period_start, r.period_end, r.approved_at, p_run_id
      ) as item
    from public.leave_requests q');
  perform private.patch_once(v_late, '  people as (
    select a.worker_id from arrears a
    union', '  cycles as ( -- 12.10
    select c.* from private.leave_paid_cycles(
      p_organisation_id, v_start, v_from, p_worker_ids, p_run_id
    ) c
  ),
  people as (
    select a.worker_id from arrears a
    union
    select c.worker_id from cycles c -- 12.10
    union');
  perform private.patch_once(v_late, '            from refunds f where f.worker_id = p.worker_id
          ), ''[]''::jsonb)
        )', '            from refunds f where f.worker_id = p.worker_id
          ), ''[]''::jsonb)
        ) || coalesce(( -- 12.10
          select jsonb_build_object(''leave_cycles'', jsonb_agg(c.item order by c.period_start))
          from cycles c where c.worker_id = p.worker_id having count(*) > 0
        ), ''{}''::jsonb)');

  perform private.patch_once(v_leave, '  span as (', '  -- 12.10: the days with no shift, once the rule is in force for them, as payroll counts them.
  no_shift as (
    select n.day, n.working
    from private.leave_days_without_shift(
      p_organisation_id, p_worker_id, p_from, p_to, ''client_sites'', null, null,
      daterange(p_from, p_to, ''[]'')
    ) n
    where n.how <> ''unclear''
      and (n.how = ''answer'' or n.day >= private.leave_no_shift_from(p_organisation_id))
  ),
  span as (');
  perform private.patch_once(v_leave, '          and (
            s.day in (select shift_date from assigned)', '          and coalesce((select n.working from no_shift n where n.day = s.day),
            s.day in (select shift_date from assigned)');

  -- The form counts on the phone as they choose dates (src/lib/leave/days.ts).
  perform private.patch_once(v_calendar, '    ''holidays'', coalesce((', '    -- 12.10
    ''no_shift'', private.leave_no_shift_data(
        p_organisation_id, v_worker, p_from, p_to, ''client_sites''
      ) || jsonb_build_object(''starts_on'', private.leave_no_shift_from(p_organisation_id)),
    ''holidays'', coalesce((');

  perform private.patch_once(v_severity, '''was_paid_outside''', '''was_paid_outside'', ''leave_no_shift'', ''leave_over_taken''');

  -- Whoever answers can't approve or release the run it changes.
  perform private.patch_once(v_authors, '  select t.created_by
  from public.worker_pay_settlements t
  cross join (', '  -- 12.10
  select l.author
  from private.leave_answer_authors(
    p_organisation_id, p_run_id, p_kind, p_start, p_end, p_approved_at
  ) as l(author)
  union
  select t.created_by
  from public.worker_pay_settlements t
  cross join (');

  perform private.patch_once(v_audit, '  or p_action like ''payroll.settlement\_%'' then', '  or p_action like ''payroll.settlement\_%''
  -- 12.10
  or p_action like ''payroll.leave\_days\_%'' then');
end;
$patch$;

drop function private.patch_once(regprocedure, text, text);
