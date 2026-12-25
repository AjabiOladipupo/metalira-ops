-- Slice 3.5: breaks and overtime rules (docs/PHASE_12_WAVE_3.md "What 3.5 built").
--
-- - work_rules: insert-only dated versions, applying from tomorrow at the earliest, so no day already
--   worked changes. A company with no version behaves exactly as before. Owner, super admin or HR;
--   never Lira.
-- - break_records: insert-only. A worker clocks out and in for a break, or answers at clock-out, or a
--   manager records what happened, with a reason.
-- - timesheet_lines.break_minutes (unpaid minutes taken off) and break_state, worked out by the refresh.
-- - A client bills the time on site unless the company chooses paid time.
-- - Optionally a rostered shift over the company's cap is refused (MLWR5). Off unless chosen.
--
-- Legal reading: the employment lawyer's answers of 25 Dec 2026, docs/RULES_NIGERIA.md
-- "Breaks, rest, shift length and overtime (slice 3.5)". Automatic deduction is never the default.
--
-- Refusals: MLWR0 changed through Lira; MLWR1 who may change; MLWR2 from tomorrow; MLWR3 a value that
-- isn't valid; MLWR4 rules are history; MLWR5 a shift over the company's cap.
-- MLBR0 through Lira; MLBR1 not clocked in; MLBR2 breaks aren't recorded that day; MLBR3 too old;
-- MLBR4 break records are history; MLBR5 the day is decided; MLBR6 a break is already running or
-- none is running; MLBR7 already answered; MLBR8 too many break records for one clock-in.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table public.work_rules (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  effective_from date not null,
  break_mode text not null default 'off'
    constraint work_rules_break_mode_value check (break_mode in ('off', 'record', 'ask', 'auto')),
  break_minutes integer not null default 60
    constraint work_rules_break_minutes_range check (break_minutes between 5 and 240),
  break_after_minutes integer not null default 360
    constraint work_rules_break_after_range check (break_after_minutes between 60 and 1440),
  break_paid boolean not null default false,
  break_billing text not null default 'on_site'
    constraint work_rules_break_billing_value check (break_billing in ('on_site', 'paid')),
  warn_rest_day boolean not null default false,
  cap_day_minutes integer
    constraint work_rules_cap_day_range check (cap_day_minutes between 60 and 1440),
  cap_night_minutes integer
    constraint work_rules_cap_night_range check (cap_night_minutes between 60 and 1440),
  block_over_cap boolean not null default false,
  ot_after_minutes integer
    constraint work_rules_ot_after_range check (ot_after_minutes between 60 and 1440),
  ot_weekday_bps integer
    constraint work_rules_ot_weekday_range check (ot_weekday_bps between 10000 and 50000),
  ot_rest_day_bps integer
    constraint work_rules_ot_rest_range check (ot_rest_day_bps between 10000 and 50000),
  ot_holiday_bps integer
    constraint work_rules_ot_holiday_range check (ot_holiday_bps between 10000 and 50000),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  seq bigint generated always as identity,
  constraint work_rules_break_shorter check (break_minutes < break_after_minutes),
  constraint work_rules_organisation_id_id_key unique (organisation_id, id)
);
create index work_rules_org_from_idx on public.work_rules (organisation_id, effective_from desc, seq desc);

comment on table public.work_rules is
  'Slice 3.5: the company''s break, rest, shift length and overtime rules as dated versions; the latest version starting on or before a day decides it. Insert only, through set_work_rules.';

create table public.break_records (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  kind text not null
    constraint break_records_kind_value check (kind in ('start', 'end', 'answer', 'manager')),
  -- A worker's record belongs to their clock-in; a manager's to the timesheet day.
  in_punch_id uuid,
  line_id uuid,
  happened_at timestamptz not null,
  took boolean,
  minutes integer
    constraint break_records_minutes_range check (minutes between 0 and 240),
  reason text
    constraint break_records_reason_text check (reason is null or private.timesheet_reason_ok(reason)),
  client_event_id uuid,
  actor_id uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  seq bigint generated always as identity,
  constraint break_records_organisation_id_id_key unique (organisation_id, id),
  constraint break_records_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint break_records_punch_fkey foreign key (organisation_id, in_punch_id)
    references public.punches (organisation_id, id),
  constraint break_records_line_fkey foreign key (organisation_id, line_id, worker_id)
    references public.timesheet_lines (organisation_id, id, worker_id),
  constraint break_records_shape check (
    case kind
      when 'manager' then line_id is not null and in_punch_id is null and took is not null
        and minutes is not null and reason is not null and client_event_id is null
      when 'answer' then in_punch_id is not null and line_id is null and took is not null
        and minutes is null and client_event_id is not null
      else in_punch_id is not null and line_id is null and took is null
        and minutes is null and client_event_id is not null
    end
  )
);
create unique index break_records_event_key on public.break_records (worker_id, client_event_id)
  where client_event_id is not null;
create unique index break_records_one_answer on public.break_records (in_punch_id)
  where kind = 'answer';
create index break_records_punch_idx on public.break_records (in_punch_id) where in_punch_id is not null;
create index break_records_line_idx on public.break_records (line_id) where line_id is not null;

comment on table public.break_records is
  'Slice 3.5: breaks as clocked or answered by the worker, and a manager''s correction with a reason. Insert only.';

alter table public.timesheet_lines
  add column break_minutes integer not null default 0
    constraint timesheet_lines_break_range check (break_minutes between 0 and 1440),
  add column break_ot_minutes integer not null default 0
    constraint timesheet_lines_break_ot_range check (break_ot_minutes between 0 and 1440),
  add column break_state text
    constraint timesheet_lines_break_state_value check (
      break_state in ('clocked', 'over', 'said_yes', 'said_no', 'taken', 'not_taken', 'auto', 'missing')
    );

comment on column public.timesheet_lines.break_minutes is
  'Slice 3.5: unpaid break minutes taken off worked and overtime minutes.';
comment on column public.timesheet_lines.break_ot_minutes is
  'Slice 3.5: the part of break_minutes that came off overtime minutes.';
comment on column public.timesheet_lines.break_state is
  'Slice 3.5: how the break was recorded, or missing on a day long enough to need one; null when the company''s rules ask for none.';

-- ---------------------------------------------------------------------------
-- 2. Guards, access, history
-- ---------------------------------------------------------------------------

create function private.work_rules_history()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_table_name = 'work_rules' then
    raise exception 'A version of the rules never changes. Set a new one.' using errcode = 'MLWR4';
  end if;
  raise exception 'A break record never changes. Record a new one.' using errcode = 'MLBR4';
end;
$$;
revoke all on function private.work_rules_history() from public, anon, authenticated, service_role;

do $guards$
declare
  t text;
begin
  foreach t in array array['work_rules', 'break_records'] loop
    execute format('create trigger %I before update on public.%I
      for each row execute function private.work_rules_history()', t || '_guard_upd', t);
    execute format('create trigger %I before delete on public.%I
      for each row when (not private.deleting_company_row(old.organisation_id))
      execute function private.work_rules_history()', t || '_guard_del', t);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
    execute format('alter table public.%I enable always trigger %I', t, t || '_guard_upd');
    execute format('alter table public.%I enable always trigger %I', t, t || '_guard_del');
    execute format('alter table public.%I enable always trigger %I', t, t || '_no_truncate');
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to authenticated, service_role', t);
  end loop;
end;
$guards$;

-- The rules are read by the pay run, the rota and the worker app through work_rule_versions; a
-- direct read is for the people who set pay.
create policy work_rules_select on public.work_rules for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'hr', 'finance']))
);
create policy break_records_select on public.break_records for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'hr']))
);

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('work_rules', '{payroll}', '{payroll}', null, false, null),
  ('break_records', '{timesheets}', '{timesheets}', 'worker_id', true, null);

insert into private.audit_rules (scope, name, areas, admin_reads, with_hr, kind) values
  ('part', 'work_rules', '{payroll}', false, false, 'payroll'),
  ('part', 'break_records', '{timesheets}', false, false, 'timesheets');

insert into private.audit_database_events (name) values
  ('work_rules.set'), ('break.recorded'), ('break.corrected');

create policy work_rules_area on public.work_rules as restrictive for select to authenticated using (
  organisation_id not in (select private.hidden_all_area_org_ids(array['payroll']))
);
create policy break_records_area on public.break_records as restrictive for select to authenticated using (
  organisation_id not in (select private.hidden_all_area_org_ids(array['timesheets']))
);

do $area$
declare
  t text;
begin
  foreach t in array array['work_rules', 'break_records'] loop
    execute format('create trigger %I after insert on public.%I referencing new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_ins', t);
    execute format('create trigger %I after update on public.%I referencing old table as old_rows
      new table as new_rows for each statement execute function private.area_write_guard()',
      t || '_area_upd', t);
    execute format('create trigger %I after delete on public.%I referencing old table as old_rows
      for each statement when (not private.deleting_company())
      execute function private.area_write_guard()', t || '_area_del', t);
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_ins');
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_upd');
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_del');
  end loop;
end;
$area$;

-- ---------------------------------------------------------------------------
-- 3. Reading the rules
-- ---------------------------------------------------------------------------

-- The version deciding p_date, or a row of nulls when the company has none yet.
create function private.work_rule_on(p_organisation_id uuid, p_date date)
returns public.work_rules
language sql
stable
security definer
set search_path = ''
as $$
  select r from public.work_rules r
  where r.organisation_id = p_organisation_id and r.effective_from <= p_date
  order by r.effective_from desc, r.seq desc
  limit 1
$$;
revoke all on function private.work_rule_on(uuid, date) from public, anon, authenticated, service_role;

-- Every version that decides some day, oldest first: the latest of each start date. Any member of the
-- company may read them (they are the rules people work under), the pay run and the pay estimate
-- included, whatever parts their role shows: a hidden rule would mean wrong pay.
create function private.work_rule_versions(p_organisation_id uuid)
returns setof public.work_rules
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row public.work_rules;
  v_setter boolean;
begin
  if p_organisation_id is null or p_organisation_id not in (select private.user_org_ids()) then
    raise exception 'That company wasn''t found.' using errcode = 'P0002';
  end if;
  v_setter := private.has_role(p_organisation_id, array['owner', 'super_admin', 'hr', 'finance']);
  for v_row in
    select distinct on (r.effective_from) r.*
    from public.work_rules r
    where r.organisation_id = p_organisation_id
    order by r.effective_from, r.seq desc
  loop
    -- Who saved a version is for the people who set pay.
    if not v_setter then
      v_row.created_by := null;
    end if;
    return next v_row;
  end loop;
end;
$$;

create function public.work_rule_versions(p_organisation_id uuid)
returns setof public.work_rules
language sql
stable
security invoker
set search_path = ''
as $$ select * from private.work_rule_versions(p_organisation_id) $$;

revoke all on function private.work_rule_versions(uuid) from public, anon;
grant execute on function private.work_rule_versions(uuid) to authenticated;
revoke all on function public.work_rule_versions(uuid) from public, anon;
grant execute on function public.work_rule_versions(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Setting the rules
-- ---------------------------------------------------------------------------

create function private.set_work_rules(
  p_organisation_id uuid,
  p_effective_from date,
  p_break_mode text,
  p_break_minutes integer,
  p_break_after_minutes integer,
  p_break_paid boolean,
  p_break_billing text,
  p_warn_rest_day boolean,
  p_cap_day_minutes integer,
  p_cap_night_minutes integer,
  p_block_over_cap boolean,
  p_ot_after_minutes integer,
  p_ot_weekday_bps integer,
  p_ot_rest_day_bps integer,
  p_ot_holiday_bps integer
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_zone text;
  v_id uuid;
  v_new public.work_rules;
  v_before public.work_rules;
begin
  if private.from_lira_card() then
    raise exception 'Lira can''t change the working time rules.' using errcode = 'MLWR0';
  end if;
  if p_organisation_id is null or auth.uid() is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'hr']) then
    raise exception 'Only the owner, a super admin or HR can change these rules.' using errcode = 'MLWR1';
  end if;
  select coalesce(o.timezone, 'Africa/Lagos') into v_zone
  from public.organisations o where o.id = p_organisation_id;
  if p_effective_from is null or p_effective_from <= (now() at time zone v_zone)::date
    or p_effective_from > (now() at time zone v_zone)::date + 366 then
    raise exception 'Choose a start date from tomorrow, within a year.' using errcode = 'MLWR2';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('work_rules:' || p_organisation_id::text, 0));
  v_before := private.work_rule_on(p_organisation_id, p_effective_from);

  begin
    insert into public.work_rules (
      organisation_id, effective_from, break_mode, break_minutes, break_after_minutes, break_paid,
      break_billing, warn_rest_day, cap_day_minutes, cap_night_minutes, block_over_cap,
      ot_after_minutes, ot_weekday_bps, ot_rest_day_bps, ot_holiday_bps
    ) values (
      p_organisation_id, p_effective_from, p_break_mode, p_break_minutes, p_break_after_minutes,
      p_break_paid, p_break_billing, p_warn_rest_day, p_cap_day_minutes, p_cap_night_minutes,
      p_block_over_cap, p_ot_after_minutes, p_ot_weekday_bps, p_ot_rest_day_bps, p_ot_holiday_bps
    ) returning * into v_new;
  exception when check_violation or not_null_violation then
    raise exception 'One of those values isn''t valid.' using errcode = 'MLWR3';
  end;

  perform private.log_audit_impl(
    p_organisation_id, 'work_rules.set', 'work_rules', v_new.id,
    case when v_before.id is null then null
      else to_jsonb(v_before) - array['id', 'organisation_id', 'created_by', 'created_at', 'seq'] end,
    to_jsonb(v_new) - array['id', 'organisation_id', 'created_by', 'created_at', 'seq'], null
  );
  return v_new.id;
end;
$$;

create function public.set_work_rules(
  p_organisation_id uuid,
  p_effective_from date,
  p_break_mode text default 'off',
  p_break_minutes integer default 60,
  p_break_after_minutes integer default 360,
  p_break_paid boolean default false,
  p_break_billing text default 'on_site',
  p_warn_rest_day boolean default false,
  p_cap_day_minutes integer default null,
  p_cap_night_minutes integer default null,
  p_block_over_cap boolean default false,
  p_ot_after_minutes integer default null,
  p_ot_weekday_bps integer default null,
  p_ot_rest_day_bps integer default null,
  p_ot_holiday_bps integer default null
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_work_rules(
    p_organisation_id, p_effective_from, p_break_mode, p_break_minutes, p_break_after_minutes,
    p_break_paid, p_break_billing, p_warn_rest_day, p_cap_day_minutes, p_cap_night_minutes,
    p_block_over_cap, p_ot_after_minutes, p_ot_weekday_bps, p_ot_rest_day_bps, p_ot_holiday_bps
  )
$$;

revoke all on function private.set_work_rules(uuid, date, text, integer, integer, boolean, text, boolean, integer, integer, boolean, integer, integer, integer, integer) from public, anon;
grant execute on function private.set_work_rules(uuid, date, text, integer, integer, boolean, text, boolean, integer, integer, boolean, integer, integer, integer, integer) to authenticated;
revoke all on function public.set_work_rules(uuid, date, text, integer, integer, boolean, text, boolean, integer, integer, boolean, integer, integer, integer, integer) from public, anon;
grant execute on function public.set_work_rules(uuid, date, text, integer, integer, boolean, text, boolean, integer, integer, boolean, integer, integer, integer, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. The break on a timesheet day
-- ---------------------------------------------------------------------------

-- The break a day filled by Lira leaves out in "auto" mode (0 otherwise).
create function private.auto_fill_break(p_organisation_id uuid, p_date date, p_scheduled integer)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select case
      when r.break_mode = 'auto' and not r.break_paid and p_scheduled >= r.break_after_minutes
        then r.break_minutes
      else 0
    end
    from (select (private.work_rule_on(p_organisation_id, p_date)).*) r
  ), 0)
$$;
revoke all on function private.auto_fill_break(uuid, date, integer)
  from public, anon, authenticated, service_role;

-- Takes the unpaid break off a day's worked minutes (then its overtime minutes). A manager's record
-- decides over the worker's. Minutes a manager set by hand are final, except a Lira fill in "auto"
-- mode, which is already net of the break. A company with no rules, or break_mode off, gets the
-- minutes back unchanged and no state.
create function private.break_apply(
  p_organisation_id uuid,
  p_line_id uuid,
  p_in_punch_id uuid,
  p_out_at timestamptz,
  p_work_date date,
  p_worked integer,
  p_ot integer,
  p_set_by_hand boolean
)
returns table (
  worked_minutes integer,
  ot_minutes integer,
  break_minutes integer,
  break_ot_minutes integer,
  break_state text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_rule public.work_rules;
  v_total integer := coalesce(p_worked, 0) + coalesce(p_ot, 0);
  v_minutes integer := 0;
  v_state text;
  v_take integer;
  v_manager record;
  v_answer boolean;
  v_clocked integer;
  v_scheduled integer;
  v_fill integer;
  v_reason text;
begin
  worked_minutes := p_worked;
  ot_minutes := p_ot;
  break_minutes := 0;
  break_ot_minutes := 0;
  break_state := null;
  v_rule := private.work_rule_on(p_organisation_id, p_work_date);
  if v_rule.id is null or v_rule.break_mode = 'off' or v_total <= 0 then
    return next;
    return;
  end if;

  select r.took, r.minutes into v_manager
  from public.break_records r
  where r.organisation_id = p_organisation_id and r.line_id = p_line_id and r.kind = 'manager'
  order by r.seq desc
  limit 1;

  if coalesce(p_set_by_hand, false) and v_rule.break_mode = 'auto' and coalesce(p_ot, 0) = 0 then
    select l.scheduled_minutes into v_scheduled
    from public.timesheet_lines l
    where l.organisation_id = p_organisation_id and l.id = p_line_id;
    v_fill := private.auto_fill_break(p_organisation_id, p_work_date, coalesce(v_scheduled, 0));
    if v_fill > 0 and p_worked = v_scheduled - v_fill then
      select x.reason into v_reason
      from public.timesheet_corrections x
      where x.line_id = p_line_id and x.kind = 'set_minutes'
      order by x.seq desc
      limit 1;
      if v_reason like 'Filled to rota hours via Lira%' then
        if v_manager.took is null then
          break_minutes := v_fill;
          break_state := 'auto';
        else
          break_minutes := least(case when v_manager.took then v_manager.minutes else 0 end, v_scheduled);
          worked_minutes := v_scheduled - break_minutes;
          break_state := case when v_manager.took then 'taken' else 'not_taken' end;
        end if;
        return next;
        return;
      end if;
    end if;
  end if;

  if v_manager.took is not null then
    v_state := case when v_manager.took then 'taken' else 'not_taken' end;
    v_minutes := case when v_manager.took then v_manager.minutes else 0 end;
  elsif v_rule.break_mode = 'record' then
    -- Each start with the first end after it (before the next start), no later than the clock-out.
    -- A break never ended counts for nothing.
    select coalesce(sum(greatest(0, floor(extract(epoch from (
      least(e.happened_at, coalesce(p_out_at, e.happened_at)) - s.happened_at)) / 60))), 0)::integer
    into v_clocked
    from public.break_records s
    cross join lateral (
      select x.happened_at from public.break_records x
      where x.organisation_id = p_organisation_id and x.in_punch_id = p_in_punch_id and x.kind = 'end'
        and x.happened_at > s.happened_at
        and not exists (
          select 1 from public.break_records n
          where n.organisation_id = p_organisation_id and n.in_punch_id = p_in_punch_id
            and n.kind = 'start' and n.happened_at > s.happened_at and n.happened_at < x.happened_at
        )
      order by x.happened_at
      limit 1
    ) e
    where s.organisation_id = p_organisation_id and s.in_punch_id = p_in_punch_id and s.kind = 'start';
    if v_clocked > v_rule.break_minutes + 15 then
      -- Far longer than the company's break: the break only comes off, and a person looks.
      v_state := 'over';
      v_minutes := v_rule.break_minutes;
    elsif v_clocked > 0 then
      v_state := 'clocked';
      v_minutes := v_clocked;
    end if;
  elsif v_rule.break_mode = 'ask' then
    select r.took into v_answer
    from public.break_records r
    where r.organisation_id = p_organisation_id and r.in_punch_id = p_in_punch_id and r.kind = 'answer'
    limit 1;
    if v_answer is not null then
      v_state := case when v_answer then 'said_yes' else 'said_no' end;
      v_minutes := case when v_answer and v_total >= v_rule.break_after_minutes
        then v_rule.break_minutes else 0 end;
    end if;
  elsif v_total >= v_rule.break_after_minutes then
    v_state := 'auto';
    v_minutes := v_rule.break_minutes;
  end if;

  if v_state is null and v_total >= v_rule.break_after_minutes then
    v_state := 'missing';
  end if;
  break_state := v_state;

  if not v_rule.break_paid and not coalesce(p_set_by_hand, false) and v_minutes > 0 then
    v_take := least(v_minutes, v_total);
    worked_minutes := p_worked - least(v_take, p_worked);
    break_ot_minutes := v_take - least(v_take, p_worked);
    ot_minutes := p_ot - break_ot_minutes;
    break_minutes := v_take;
  end if;
  return next;
end;
$$;
revoke all on function private.break_apply(uuid, uuid, uuid, timestamptz, date, integer, integer, boolean)
  from public, anon, authenticated, service_role;

-- Restate the refresh and the approval from the definitions in force (each text exactly once).
create function pg_temp.patch(p_signature text, p_pairs text[])
returns void
language plpgsql
as $patch$
declare
  v_def text := pg_get_functiondef(p_signature::regprocedure);
  i integer;
begin
  for i in 1 .. cardinality(p_pairs) by 2 loop
    if (length(v_def) - length(replace(v_def, p_pairs[i], ''))) <> length(p_pairs[i]) then
      raise exception 'Slice 3.5: % does not hold exactly once: %', p_signature, p_pairs[i];
    end if;
    v_def := replace(v_def, p_pairs[i], p_pairs[i + 1]);
  end loop;
  execute v_def;
end;
$patch$;

select pg_temp.patch('private.timesheet_refresh(uuid,date,date,uuid[])', array[
  'm.scheduled_minutes, m.worked_minutes, m.late_minutes, m.early_minutes, m.ot_minutes,',
  'm.scheduled_minutes, br.worked_minutes, m.late_minutes, m.early_minutes, br.ot_minutes, br.break_minutes, br.break_ot_minutes, br.break_state, /* 3.5 */',
  ') m;',
  ') m
  cross join lateral private.break_apply(
    p_organisation_id, r.line_id, r.in_id, coalesce(r.set_out, r.out_at), r.work_date, m.worked_minutes, m.ot_minutes,
    r.set_minutes is not null
  ) br; /* 3.5 */',
  'ot_minutes = c.ot_minutes,',
  'ot_minutes = c.ot_minutes,
    break_minutes = c.break_minutes, /* 3.5 */
    break_ot_minutes = c.break_ot_minutes,
    break_state = c.break_state,',
  'l.scheduled_minutes, l.worked_minutes, l.late_minutes, l.early_minutes, l.ot_minutes,',
  'l.scheduled_minutes, l.worked_minutes, l.late_minutes, l.early_minutes, l.ot_minutes, l.break_minutes, l.break_ot_minutes, l.break_state, /* 3.5 */',
  'c.scheduled_minutes, c.worked_minutes, c.late_minutes, c.early_minutes, c.ot_minutes,
         c.exceptions',
  'c.scheduled_minutes, c.worked_minutes, c.late_minutes, c.early_minutes, c.ot_minutes, c.break_minutes, c.break_ot_minutes, c.break_state, /* 3.5 */
         c.exceptions',
  'late_minutes, early_minutes, ot_minutes, exceptions, needs_review
  )',
  'late_minutes, early_minutes, ot_minutes, exceptions, needs_review, break_minutes, break_ot_minutes, break_state /* 3.5 */
  )',
  'c.late_minutes, c.early_minutes, c.ot_minutes, c.exceptions, c.needs_review
  from',
  'c.late_minutes, c.early_minutes, c.ot_minutes, c.exceptions, c.needs_review, c.break_minutes, c.break_ot_minutes, c.break_state /* 3.5 */
  from',
  'and not exists (select 1 from public.timesheet_decisions d where d.line_id = l.id);',
  'and not exists (select 1 from public.timesheet_decisions d where d.line_id = l.id)
    and not exists (select 1 from public.break_records b where b.line_id = l.id); /* 3.5 */'
]);

-- The client bills the time on site unless the company chose paid time (the breaks off the bill).
-- A break taken off overtime goes back to overtime, never to ordinary time.
create function private.break_on_site(p_line public.timesheet_lines)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_line.break_minutes > 0
    and coalesce(
      (private.work_rule_on(p_line.organisation_id, p_line.work_date)).break_billing = 'on_site', false)
$$;

create function private.break_billed_ot(p_line public.timesheet_lines)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when private.break_on_site(p_line)
    then least(p_line.ot_minutes + p_line.break_ot_minutes, 1440) else p_line.ot_minutes end
$$;

create function private.break_billed_minutes(p_line public.timesheet_lines)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when private.break_on_site(p_line)
    then least(p_line.worked_minutes + p_line.break_minutes - p_line.break_ot_minutes,
      1440 - private.break_billed_ot(p_line))
    else p_line.worked_minutes end
$$;
revoke all on function private.break_on_site(public.timesheet_lines),
  private.break_billed_ot(public.timesheet_lines), private.break_billed_minutes(public.timesheet_lines)
  from public, anon, authenticated, service_role;

select pg_temp.patch('private.timesheet_approve_one(public.timesheet_lines,text,uuid)', array[
  '(p_line.worked_minutes > 0 or p_line.ot_minutes > 0)',
  '(private.break_billed_minutes(p_line) > 0 or private.break_billed_ot(p_line) > 0) /* 3.5 */',
  'p_line.worked_minutes, p_line.ot_minutes, v_post.contract_type',
  'private.break_billed_minutes(p_line), private.break_billed_ot(p_line) /* 3.5 */, v_post.contract_type'
]);

-- A day Lira fills in "auto" mode is filled to the rota hours less the break.
select pg_temp.patch('private.lira_fill_approve_day(uuid,uuid,text,integer,jsonb,text,text)', array[
  'p_minutes <> v_line.scheduled_minutes',
  'p_minutes <> (v_line.scheduled_minutes - case when p_kind = ''fill'' /* 3.5 */ then private.auto_fill_break(p_organisation_id, v_line.work_date, v_line.scheduled_minutes) else 0 end)'
]);

-- ---------------------------------------------------------------------------
-- 6. The worker's breaks
-- ---------------------------------------------------------------------------

create function private.record_break(
  p_expected_organisation_id uuid,
  p_expected_worker_id uuid,
  p_client_event_id uuid,
  p_kind text,
  p_took boolean,
  p_device_time timestamptz,
  p_sent_device_time timestamptz,
  p_elapsed_ms bigint
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_zone text;
  v_at timestamptz;
  v_punch record;
  v_rule public.work_rules;
  v_last text;
  v_id uuid;
  v_count integer;
  v_id_answers integer;
begin
  if private.from_lira_card() then
    raise exception 'Lira can''t record a break.' using errcode = 'MLBR0';
  end if;
  v_worker := private.my_clock_worker_in(p_expected_organisation_id);
  if v_worker is distinct from p_expected_worker_id then
    raise exception 'Only the employee can do this, signed in to their own login.'
      using errcode = 'MLCN1';
  end if;
  if p_client_event_id is null or p_kind not in ('start', 'end', 'answer')
    or (p_kind = 'answer') <> (p_took is not null) or p_device_time is null then
    raise exception 'That break couldn''t be read.' using errcode = '22023';
  end if;
  perform private.timesheet_lock(p_expected_organisation_id, array[v_worker]);
  if exists (
    select 1 from public.break_records r
    where r.worker_id = v_worker and r.client_event_id = p_client_event_id
  ) then
    return jsonb_build_object('duplicate', true);
  end if;

  -- The same clocks as a punch: time since the event when the page lived on, else the phone's clock
  -- corrected by how far off it is now.
  v_at := case
    when p_elapsed_ms is not null and p_elapsed_ms >= 0 then now() - p_elapsed_ms * interval '1 millisecond'
    when p_sent_device_time is not null then now() + (p_device_time - p_sent_device_time)
    else p_device_time
  end;
  v_at := least(v_at, now());
  if v_at < now() - interval '14 days' then
    raise exception 'That break is too old to record.' using errcode = 'MLBR3';
  end if;

  select p.id, p.recorded_at, p.shift_assignment_id into v_punch
  from public.punches p
  where p.organisation_id = p_expected_organisation_id and p.worker_id = v_worker and p.kind = 'in'
    and p.recorded_at <= v_at + interval '5 minutes' and p.recorded_at > v_at - interval '24 hours'
  order by p.recorded_at desc
  limit 1;
  if v_punch.id is null or (p_kind = 'start' and exists (
    select 1 from public.punches o
    where o.organisation_id = p_expected_organisation_id and o.worker_id = v_worker and o.kind = 'out'
      and o.recorded_at > v_punch.recorded_at and o.recorded_at <= v_at
  )) then
    raise exception 'Clock in first.' using errcode = 'MLBR1';
  end if;

  select coalesce(o.timezone, 'Africa/Lagos') into v_zone
  from public.organisations o where o.id = p_expected_organisation_id;
  v_rule := private.work_rule_on(
    p_expected_organisation_id, (v_punch.recorded_at at time zone v_zone)::date
  );
  if v_rule.id is null
    or (p_kind = 'answer' and v_rule.break_mode <> 'ask')
    or (p_kind <> 'answer' and v_rule.break_mode <> 'record') then
    raise exception 'Your company doesn''t record breaks this way.' using errcode = 'MLBR2';
  end if;

  -- A decided day takes no more records.
  if exists (
    select 1 from public.timesheet_lines l
    where l.organisation_id = p_expected_organisation_id and l.worker_id = v_worker
      and l.status in ('approved', 'rejected')
      and (l.in_punch_id = v_punch.id or l.no_shift_punch_id = v_punch.id
        or l.shift_assignment_id = v_punch.shift_assignment_id)
  ) then
    raise exception 'This day is already decided. Ask your manager.' using errcode = 'MLBR5';
  end if;
  select count(*), count(*) filter (where r.kind = 'answer') into v_count, v_id_answers
  from public.break_records r
  where r.organisation_id = p_expected_organisation_id and r.in_punch_id = v_punch.id;
  if p_kind = 'answer' and v_id_answers > 0 then
    raise exception 'You have already answered for this shift.' using errcode = 'MLBR7';
  end if;
  if v_count >= 10 then
    raise exception 'That is too many breaks for one shift. Ask your manager.' using errcode = 'MLBR8';
  end if;

  if p_kind <> 'answer' then
    select r.kind into v_last
    from public.break_records r
    where r.organisation_id = p_expected_organisation_id and r.in_punch_id = v_punch.id
      and r.kind in ('start', 'end')
    order by r.happened_at desc, r.seq desc
    limit 1;
    if (p_kind = 'start' and v_last = 'start') or (p_kind = 'end' and v_last is distinct from 'start') then
      raise exception '%', case when p_kind = 'start' then 'Your break has already started.'
        else 'You haven''t started a break.' end using errcode = 'MLBR6';
    end if;
  end if;

  insert into public.break_records (
    organisation_id, worker_id, kind, in_punch_id, happened_at, took, client_event_id
  ) values (
    p_expected_organisation_id, v_worker, p_kind, v_punch.id, v_at, p_took, p_client_event_id
  ) returning id into v_id;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_expected_organisation_id, auth.uid(), 'break.recorded', 'break_records', v_id, null,
    jsonb_build_object('worker_id', v_worker, 'kind', p_kind, 'happened_at', v_at, 'took', p_took)
  );
  return jsonb_build_object('duplicate', false);
end;
$$;

create function public.record_break(
  p_expected_organisation_id uuid,
  p_expected_worker_id uuid,
  p_client_event_id uuid,
  p_kind text,
  p_took boolean,
  p_device_time timestamptz,
  p_sent_device_time timestamptz default null,
  p_elapsed_ms bigint default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_break(
    p_expected_organisation_id, p_expected_worker_id, p_client_event_id, p_kind, p_took,
    p_device_time, p_sent_device_time, p_elapsed_ms
  )
$$;

revoke all on function private.record_break(uuid, uuid, uuid, text, boolean, timestamptz, timestamptz, bigint) from public, anon;
grant execute on function private.record_break(uuid, uuid, uuid, text, boolean, timestamptz, timestamptz, bigint) to authenticated;
revoke all on function public.record_break(uuid, uuid, uuid, text, boolean, timestamptz, timestamptz, bigint) from public, anon;
grant execute on function public.record_break(uuid, uuid, uuid, text, boolean, timestamptz, timestamptz, bigint) to authenticated;

-- What the worker's clock screen needs: the way breaks are recorded on the day of their latest
-- clock-in (today's when they have none) and where that day stands. Own record only.
create function private.my_break_state(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_zone text;
  v_punch record;
  v_rule public.work_rules;
  v_last text;
begin
  v_worker := private.my_clock_worker_in(p_organisation_id);
  select coalesce(o.timezone, 'Africa/Lagos') into v_zone
  from public.organisations o where o.id = p_organisation_id;
  select p.id, p.recorded_at into v_punch
  from public.punches p
  where p.organisation_id = p_organisation_id and p.worker_id = v_worker and p.kind = 'in'
    and p.recorded_at > now() - interval '24 hours'
  order by p.recorded_at desc
  limit 1;
  v_rule := private.work_rule_on(
    p_organisation_id, (coalesce(v_punch.recorded_at, now()) at time zone v_zone)::date
  );
  if v_punch.id is not null then
    select r.kind into v_last
    from public.break_records r
    where r.organisation_id = p_organisation_id and r.in_punch_id = v_punch.id
      and r.kind in ('start', 'end')
    order by r.happened_at desc, r.seq desc
    limit 1;
  end if;
  return jsonb_build_object(
    'mode', coalesce(v_rule.break_mode, 'off'),
    'minutes', coalesce(v_rule.break_minutes, 60),
    'after_minutes', coalesce(v_rule.break_after_minutes, 360),
    'in_at', v_punch.recorded_at,
    'on_break', coalesce(v_last = 'start', false),
    'answered', coalesce(exists (
      select 1 from public.break_records r
      where r.organisation_id = p_organisation_id and r.in_punch_id = v_punch.id and r.kind = 'answer'
    ), false)
  );
end;
$$;

-- The unpaid break minutes taken off each of one's own days, for My hours.
create function private.my_break_days(p_organisation_id uuid, p_from date, p_to date)
returns table (line_id uuid, break_minutes integer)
language sql
stable
security definer
set search_path = ''
as $$
  select l.id, l.break_minutes
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id
    and l.worker_id in (select private.my_self_worker_ids())
    and l.work_date between p_from and least(p_to, p_from + 62)
    and l.break_minutes > 0
$$;

create function public.my_break_days(p_organisation_id uuid, p_from date, p_to date)
returns table (line_id uuid, break_minutes integer)
language sql
stable
security invoker
set search_path = ''
as $$ select * from private.my_break_days(p_organisation_id, p_from, p_to) $$;

revoke all on function private.my_break_days(uuid, date, date) from public, anon;
grant execute on function private.my_break_days(uuid, date, date) to authenticated;
revoke all on function public.my_break_days(uuid, date, date) from public, anon;
grant execute on function public.my_break_days(uuid, date, date) to authenticated;

create function public.my_break_state(p_organisation_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.my_break_state(p_organisation_id) $$;

revoke all on function private.my_break_state(uuid) from public, anon;
grant execute on function private.my_break_state(uuid) to authenticated;
revoke all on function public.my_break_state(uuid) from public, anon;
grant execute on function public.my_break_state(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. A manager's record of the break (the exception to the worker's answer)
-- ---------------------------------------------------------------------------

create function private.set_line_break(
  p_organisation_id uuid,
  p_line_id uuid,
  p_took boolean,
  p_minutes integer,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_line public.timesheet_lines;
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
  v_minutes integer := case when p_took then p_minutes else 0 end;
  v_id uuid;
begin
  if private.from_lira_card() then
    raise exception 'Lira can''t record a break.' using errcode = 'MLBR0';
  end if;
  if auth.uid() is null or p_organisation_id is null or p_took is null then
    raise exception 'Sign in to record a break.' using errcode = '42501';
  end if;
  select l.* into v_line
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id;
  if not found then
    raise exception 'That timesheet day wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.timesheet_assert_decider(p_organisation_id, v_line.worker_id);
  -- The correctors' gate (add_timesheet_correction's): deciding a day is not enough, so a crew
  -- supervisor never changes what a day pays.
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'line_manager'])
    and not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Your role can''t correct timesheets.' using errcode = '42501';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager'])
    and v_line.worker_id not in (select private.my_reportee_ids()) then
    raise exception 'You can correct only the timesheets of people who report to you.'
      using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'timesheets');
  v_line := private.timesheet_fresh_line(p_organisation_id, p_line_id);
  if v_line.status not in ('pending', 'disputed') then
    raise exception 'This day is already decided. Ask your manager.' using errcode = 'MLBR5';
  end if;
  if (private.work_rule_on(p_organisation_id, v_line.work_date)).break_mode is distinct from 'record'
    and (private.work_rule_on(p_organisation_id, v_line.work_date)).break_mode is distinct from 'ask'
    and (private.work_rule_on(p_organisation_id, v_line.work_date)).break_mode is distinct from 'auto' then
    raise exception 'Your company doesn''t record breaks this way.' using errcode = 'MLBR2';
  end if;
  if v_reason is null or not private.timesheet_reason_ok(v_reason)
    or v_minutes is null or v_minutes < 0 or v_minutes > 240 or (p_took and v_minutes = 0) then
    raise exception 'Give the minutes (up to 240) and a reason in plain text.' using errcode = '22023';
  end if;
  insert into public.break_records (
    organisation_id, worker_id, kind, line_id, happened_at, took, minutes, reason
  ) values (
    p_organisation_id, v_line.worker_id, 'manager', v_line.id, now(), p_took, v_minutes, v_reason
  ) returning id into v_id;
  perform private.timesheet_refresh(
    p_organisation_id, v_line.work_date, v_line.work_date, array[v_line.worker_id]
  );
  perform private.log_audit_impl(
    p_organisation_id, 'break.corrected', 'break_records', v_id,
    jsonb_build_object('worked_minutes', v_line.worked_minutes, 'ot_minutes', v_line.ot_minutes,
      'break_minutes', v_line.break_minutes),
    (select jsonb_build_object('line_id', l.id, 'worker_id', l.worker_id, 'took', p_took,
      'worked_minutes', l.worked_minutes, 'ot_minutes', l.ot_minutes, 'break_minutes', l.break_minutes)
      from public.timesheet_lines l where l.organisation_id = p_organisation_id and l.id = p_line_id),
    v_reason
  );
  return jsonb_build_object('id', v_id);
end;
$$;

create function public.set_line_break(
  p_organisation_id uuid,
  p_line_id uuid,
  p_took boolean,
  p_minutes integer,
  p_reason text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$ select private.set_line_break(p_organisation_id, p_line_id, p_took, p_minutes, p_reason) $$;

revoke all on function private.set_line_break(uuid, uuid, boolean, integer, text) from public, anon;
grant execute on function private.set_line_break(uuid, uuid, boolean, integer, text) to authenticated;
revoke all on function public.set_line_break(uuid, uuid, boolean, integer, text) from public, anon;
grant execute on function public.set_line_break(uuid, uuid, boolean, integer, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Shift caps, only when the company chose to block
-- ---------------------------------------------------------------------------

-- A night shift starts at 18:00 or later, before 05:00, or ends on the next day (company time).
create function private.shift_over_cap()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rule public.work_rules;
  v_zone text;
  v_start timestamp;
  v_end timestamp;
  v_cap integer;
begin
  if new.status <> 'assigned' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status = 'assigned'
    and new.starts_at = old.starts_at and new.ends_at = old.ends_at then
    return new;
  end if;
  v_rule := private.work_rule_on(new.organisation_id, new.shift_date);
  if v_rule.id is null or not v_rule.block_over_cap then
    return new;
  end if;
  select coalesce(o.timezone, 'Africa/Lagos') into v_zone
  from public.organisations o where o.id = new.organisation_id;
  v_start := new.starts_at at time zone v_zone;
  v_end := new.ends_at at time zone v_zone;
  v_cap := case
    when extract(hour from v_start) >= 18 or extract(hour from v_start) < 5
      or v_end::date > v_start::date then v_rule.cap_night_minutes
    else v_rule.cap_day_minutes
  end;
  if v_cap is not null and extract(epoch from (new.ends_at - new.starts_at)) / 60 > v_cap then
    raise exception 'That shift is longer than your company''s limit.' using errcode = 'MLWR5';
  end if;
  return new;
end;
$$;
revoke all on function private.shift_over_cap() from public, anon, authenticated, service_role;

create trigger shift_assignments_over_cap before insert or update on public.shift_assignments
  for each row execute function private.shift_over_cap();
