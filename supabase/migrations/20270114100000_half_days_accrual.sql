-- Slice 3.3: half days and leave that builds up (docs/PHASE_12_WAVE_3.md "What 3.3 built").
--
-- - organisations.leave_half_days (off), leave_accrual ('yearly', the default, or 'monthly') and
--   leave_borrow_days (none),
--   changed only through set_leave_rules (owner, admin or HR; never through Lira). With both left
--   alone every company behaves as before.
-- - Half days: one date, morning or afternoon, on a working-day leave type. The balance moves by
--   half a day. Days are numeric(5,1) with a halves check; the database does the arithmetic. A
--   half day doesn't take anyone off the rota: they still work the other half.
-- - Monthly leave: a worker's year runs the way it started. The year's grant row says so
--   (leave_ledger.accrues) and monthly 'accrual' rows add up to the same total as the yearly grant.
--   Switching on first grants this year the old way to everyone who has none, so no balance
--   changes; new joiners and the next year build up month by month.
--
-- Choices a lawyer should confirm are in docs/RULES_NIGERIA.md "Half days and leave that builds
-- up (slice 3.3)".
--
-- Refusals: MLHF0 changed through Lira; MLHF1 half days are off; MLHF2 a half day is one date;
-- MLHF3 half days are for leave counted in working days.

-- ---------------------------------------------------------------------------
-- 0. A helper to restate functions from the definition in force (dropped at commit)
-- ---------------------------------------------------------------------------

-- p_pairs: old, new, old, new, ... Each old text must occur exactly once. The function is dropped
-- and created again (a changed return type or parameter list needs that), keeping its grants and
-- comment.
create function pg_temp.remake(p_signature text, p_pairs text[])
returns void
language plpgsql
as $remake$
declare
  v_oid oid := p_signature::regprocedure;
  v_def text := pg_get_functiondef(v_oid);
  v_acl aclitem[];
  v_comment text := obj_description(v_oid, 'pg_proc');
  v_new regprocedure;
  v_head text;
  i integer;
  r record;
begin
  select p.proacl into v_acl from pg_proc p where p.oid = v_oid;
  for i in 1 .. cardinality(p_pairs) by 2 loop
    if (length(v_def) - length(replace(v_def, p_pairs[i], ''))) <> length(p_pairs[i]) then
      raise exception 'Slice 3.3: % does not hold exactly once: %', p_signature, p_pairs[i];
    end if;
    v_def := replace(v_def, p_pairs[i], p_pairs[i + 1]);
  end loop;
  execute format('drop function %s', p_signature);
  execute v_def;
  v_head := substring(v_def from 'FUNCTION ([a-z_]+\.[a-z0-9_]+)\(');
  select p.oid::regprocedure into strict v_new
  from pg_proc p where p.oid::regproc::text = v_head or p.pronamespace::regnamespace::text || '.' || p.proname = v_head;
  execute format('revoke all on function %s from public, anon, authenticated, service_role', v_new);
  for r in
    select distinct x.grantee, g.rolname
    from aclexplode(coalesce(v_acl, acldefault('f', (select proowner from pg_proc where oid = v_new)))) x
    left join pg_roles g on g.oid = x.grantee
    where x.privilege_type = 'EXECUTE'
  loop
    execute format('grant execute on function %s to %s', v_new,
      case when r.grantee = 0 then 'public' else quote_ident(r.rolname) end);
  end loop;
  if v_comment is not null then
    execute format('comment on function %s is %L', v_new, v_comment);
  end if;
end;
$remake$;

-- ---------------------------------------------------------------------------
-- 1. Settings and columns
-- ---------------------------------------------------------------------------

alter table public.organisations
  add column leave_half_days boolean not null default false,
  add column leave_accrual text not null default 'yearly'
    constraint organisations_leave_accrual_value check (leave_accrual in ('yearly', 'monthly')),
  add column leave_borrow_days integer
    constraint organisations_leave_borrow_range check (leave_borrow_days between 1 and 366);

comment on column public.organisations.leave_half_days is
  'Slice 3.3: staff may ask for half a day. Changed only through set_leave_rules.';
comment on column public.organisations.leave_accrual is
  'Slice 3.3: yearly (all at once, the default) or monthly (a share each month), for years not yet granted. Changed only through set_leave_rules.';
comment on column public.organisations.leave_borrow_days is
  'Slice 3.3: days staff may take before earning them, on monthly leave; null (the default) none. Never deducted from pay by itself. Changed only through set_leave_rules.';
revoke update (leave_half_days, leave_accrual, leave_borrow_days) on table public.organisations from anon, authenticated;

alter table public.leave_requests
  add column half text
    constraint leave_requests_half_values check (half in ('morning', 'afternoon')),
  alter column days type numeric(5, 1),
  drop constraint leave_requests_days_range,
  add constraint leave_requests_days_range check (days >= 0.5 and days <= 366),
  add constraint leave_requests_days_halves check (days * 2 = trunc(days * 2)),
  add constraint leave_requests_half_shape check (
    case when half is null then days = trunc(days) else days = 0.5 and end_date = start_date end
  );

comment on column public.leave_requests.half is
  'Slice 3.3: morning or afternoon of start_date; null for whole days.';

alter table public.leave_decisions
  alter column days type numeric(5, 1),
  drop constraint leave_decisions_days_range,
  add constraint leave_decisions_days_range check (days >= 0 and days <= 366 and days * 2 = trunc(days * 2));

alter table public.leave_ledger
  alter column days type numeric(5, 1),
  add column accrues boolean not null default false,
  add column accrual_month smallint,
  drop constraint leave_ledger_days_range,
  drop constraint leave_ledger_signs,
  drop constraint leave_ledger_kind_values,
  add constraint leave_ledger_days_range check (days >= -366 and days <= 366 and days * 2 = trunc(days * 2)),
  add constraint leave_ledger_kind_values check (
    kind in ('grant', 'carry_over', 'taken', 'returned', 'adjustment', 'accrual')
  ),
  add constraint leave_ledger_accrual_shape check (
    (kind = 'accrual') = (accrual_month is not null)
    and (accrual_month is null or accrual_month between 1 and 12)
    and (not accrues or (kind = 'grant' and days = 0 and entitlement_id is not null))
  ),
  add constraint leave_ledger_signs check (
    case kind
      when 'grant' then days >= 0
      when 'carry_over' then days >= 0
      when 'accrual' then days > 0
      when 'taken' then days < 0 and request_id is not null
      when 'returned' then days > 0 and request_id is not null
      else days <> 0 and reason is not null
    end
  );

create unique index leave_ledger_accrual_key
  on public.leave_ledger (worker_id, leave_type_id, leave_year, accrual_month) where kind = 'accrual';

comment on column public.leave_ledger.accrues is
  'Slice 3.3: on a year''s grant row, the days build up month by month (accrual rows).';

alter table public.payslips
  alter column leave_deducted_days type numeric(5, 1),
  drop constraint payslips_leave_days,
  add constraint payslips_leave_days check (
    leave_deducted_days >= 0 and leave_deducted_days <= 62
    and leave_deducted_days * 2 = trunc(leave_deducted_days * 2)
  );

-- Pay in lieu of untaken leave takes half days; notice stays whole days.
alter table public.payroll_final_pay_items
  alter column days type numeric(5, 1),
  alter column prefill_days type numeric(5, 1),
  drop constraint payroll_final_pay_items_days_range,
  add constraint payroll_final_pay_items_days_range check (
    days >= 0.5 and days <= 366 and days * 2 = trunc(days * 2)
    and (item_type = 'leave_in_lieu' or days = trunc(days))
  );

-- A trigger function can't be dropped while its trigger stands: restate it in place.
do $guard$
declare
  v_def text := pg_get_functiondef('private.leave_requests_guard()'::regprocedure);
  v_old text := 'new.start_date, new.end_date, new.reason, new.created_at, new.created_by';
begin
  if position(v_old in v_def) = 0 or position(replace(v_old, 'new.', 'old.') in v_def) = 0 then
    raise exception 'Slice 3.3: the leave request guard changed.';
  end if;
  v_def := replace(v_def, v_old, v_old || ', new.half');
  v_def := replace(v_def, replace(v_old, 'new.', 'old.'), replace(v_old, 'new.', 'old.') || ', old.half');
  execute v_def;
end;
$guard$;

-- ---------------------------------------------------------------------------
-- 2. Monthly leave
-- ---------------------------------------------------------------------------

-- Whole days of p_total (the year's days, already shared for a joiner) earned by p_as_of: a share
-- on the 1st of each month employed (the start date in the first one), rounded down, so December
-- reaches p_total exactly.
create function private.leave_earned_by(p_total integer, p_start date, p_year integer, p_as_of date)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when p_total is null or p_as_of is null or p_as_of < greatest(p_start, make_date(p_year, 1, 1))
      then 0
    when p_as_of >= make_date(p_year, 12, 1) then p_total
    else (
      p_total * (extract(month from p_as_of)::integer - f.first + 1) / (13 - f.first)
    )
  end
  from (
    select case when p_start <= make_date(p_year, 1, 1) then 1
      else extract(month from p_start)::integer end as first
  ) f
$$;

revoke all on function private.leave_earned_by(integer, date, integer, date)
  from public, anon, authenticated;

-- Writes the months earned by today for each accruing grant of the year. Idempotent.
create function private.leave_accrue(p_organisation_id uuid, p_year integer, p_worker_ids uuid[])
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_today date := private.org_today(p_organisation_id);
  v_n integer;
begin
  insert into public.leave_ledger (
    organisation_id, worker_id, leave_type_id, leave_year, kind, days, entitlement_id, accrual_month
  )
  select g.organisation_id, g.worker_id, g.leave_type_id, p_year, 'accrual', x.days,
    g.entitlement_id, m.month
  from public.leave_ledger g
  join public.workers w on w.organisation_id = g.organisation_id and w.id = g.worker_id
  join public.leave_types t on t.organisation_id = g.organisation_id and t.id = g.leave_type_id
  join public.leave_entitlements e
    on e.organisation_id = g.organisation_id and e.id = g.entitlement_id
  cross join lateral (
    select private.leave_prorate(e.days_per_year, w.start_date, p_year) as total,
      least(v_today, make_date(p_year, 12, 31), coalesce(w.end_date, v_today)) as upto
  ) y
  cross join generate_series(1, 12) as m(month)
  cross join lateral (
    select private.leave_earned_by(
        y.total, w.start_date, p_year,
        (make_date(p_year, m.month, 1) + interval '1 month - 1 day')::date
      ) - private.leave_earned_by(y.total, w.start_date, p_year, make_date(p_year, m.month, 1) - 1) as days
  ) x
  where g.organisation_id = p_organisation_id and g.leave_year = p_year and g.kind = 'grant'
    and g.accrues
    and w.status = 'active' and t.status = 'active'
    and (p_worker_ids is null or g.worker_id = any (p_worker_ids))
    and greatest(make_date(p_year, m.month, 1), w.start_date) <= y.upto
    and x.days > 0
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke all on function private.leave_accrue(uuid, integer, uuid[]) from public, anon, authenticated;

-- Days a monthly year will have earned by p_by beyond what is in the ledger (0 otherwise).
create function private.leave_to_come(
  p_organisation_id uuid, p_worker_id uuid, p_leave_type_id uuid, p_year integer, p_by date
)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select greatest(
      private.leave_earned_by(
        private.leave_prorate(e.days_per_year, w.start_date, p_year), w.start_date, p_year,
        least(p_by, coalesce(w.end_date, p_by))
      ) - coalesce((
        select sum(a.days) from public.leave_ledger a
        where a.organisation_id = g.organisation_id and a.worker_id = g.worker_id
          and a.leave_type_id = g.leave_type_id and a.leave_year = g.leave_year and a.kind = 'accrual'
      ), 0), 0)
    from public.leave_ledger g
    join public.workers w on w.organisation_id = g.organisation_id and w.id = g.worker_id
    join public.leave_entitlements e
      on e.organisation_id = g.organisation_id and e.id = g.entitlement_id
    where g.organisation_id = p_organisation_id and g.worker_id = p_worker_id
      and g.leave_type_id = p_leave_type_id and g.leave_year = p_year and g.kind = 'grant'
      and g.accrues and w.status = 'active'
  ), 0)
$$;

revoke all on function private.leave_to_come(uuid, uuid, uuid, integer, date)
  from public, anon, authenticated;

select pg_temp.remake('private.leave_balance(uuid,uuid,uuid,integer)', array[
  'RETURNS integer', 'RETURNS numeric',
  'coalesce(sum(l.days), 0)::integer', 'coalesce(sum(l.days), 0)'
]);

select pg_temp.remake('private.leave_pending_days(uuid,uuid,uuid,integer,uuid)', array[
  'RETURNS integer', 'RETURNS numeric',
  'coalesce(sum(r.days), 0)::integer', 'coalesce(sum(r.days), 0)'
]);

-- The days free for leave starting on p_start (p_except: the request being decided). For a year
-- granted at once: the balance less what waits for a decision, as before. For a monthly year, days
-- earned by the start date count, and no later booked or waiting leave may be left short.
create function private.leave_available(
  p_organisation_id uuid, p_worker_id uuid, p_leave_type_id uuid, p_year integer, p_start date,
  p_except uuid
)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when not exists (
      select 1 from public.leave_ledger g
      where g.organisation_id = p_organisation_id and g.worker_id = p_worker_id
        and g.leave_type_id = p_leave_type_id and g.leave_year = p_year and g.kind = 'grant'
        and g.accrues
    ) then
      private.leave_balance(p_organisation_id, p_worker_id, p_leave_type_id, p_year)
      - private.leave_pending_days(p_organisation_id, p_worker_id, p_leave_type_id, p_year, p_except)
    else (
      with live as (
        select r.start_date, r.days, r.status from public.leave_requests r
        where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
          and r.leave_type_id = p_leave_type_id and r.leave_year = p_year
          and r.status in ('pending_line_manager', 'pending_hr', 'approved')
          and r.id is distinct from p_except
      )
      select min(
        private.leave_balance(p_organisation_id, p_worker_id, p_leave_type_id, p_year)
        + least(
          private.leave_to_come(p_organisation_id, p_worker_id, p_leave_type_id, p_year, d.day)
          -- The company's cap on days taken before they are earned, never past the year's days.
          + coalesce((
            select o.leave_borrow_days from public.organisations o where o.id = p_organisation_id
          ), 0),
          private.leave_to_come(
            p_organisation_id, p_worker_id, p_leave_type_id, p_year, make_date(p_year, 12, 31)
          )
        )
        -- Approved leave after this date is already in the balance but not yet due.
        + coalesce((select sum(l.days) from live l where l.status = 'approved' and l.start_date > d.day), 0)
        - coalesce((select sum(l.days) from live l where l.status <> 'approved' and l.start_date <= d.day), 0)
      )
      from (
        select p_start as day
        union select l.start_date from live l where l.start_date > p_start
      ) d
    )
  end
$$;

revoke all on function private.leave_available(uuid, uuid, uuid, integer, date, uuid)
  from public, anon, authenticated;

-- The year's rows. A grant in a monthly company is a ₦0-day marker that accrues; last year's
-- months are finished before this year's carry-over reads them.
do $core$
declare
  v_def text := pg_get_functiondef('private.leave_ensure_year_core(uuid,integer,uuid[])'::regprocedure);
  v_pairs text[] := array[
    -- the grant
    'organisation_id, worker_id, leave_type_id, leave_year, kind, days, entitlement_id
  )
  select w.organisation_id, w.id, t.id, p_year, ''grant'',
    private.leave_prorate(e.days_per_year, w.start_date, p_year), e.id
  from public.workers w',
    'organisation_id, worker_id, leave_type_id, leave_year, kind, days, entitlement_id, accrues
  )
  select w.organisation_id, w.id, t.id, p_year, ''grant'',
    case when o.leave_accrual = ''monthly'' then 0
      else private.leave_prorate(e.days_per_year, w.start_date, p_year) end,
    e.id, o.leave_accrual = ''monthly''
  from public.workers w
  join public.organisations o on o.id = w.organisation_id',
    '  -- Carry-over:',
    '  -- Slice 3.3: finish last year''s months before its remainder is carried.
  perform private.leave_accrue(p_organisation_id, p_year - 1, p_worker_ids);

  -- Carry-over:',
    'select sum(l.days)::integer as remainder', 'select sum(l.days) as remainder',
    '  return v_added;',
    '  v_added := v_added + private.leave_accrue(p_organisation_id, p_year, p_worker_ids); -- 3.3

  return v_added;'
  ];
  i integer;
begin
  for i in 1 .. cardinality(v_pairs) by 2 loop
    if (length(v_def) - length(replace(v_def, v_pairs[i], ''))) <> length(v_pairs[i]) then
      raise exception 'Slice 3.3: leave_ensure_year_core does not hold exactly once: %', v_pairs[i];
    end if;
    v_def := replace(v_def, v_pairs[i], v_pairs[i + 1]);
  end loop;
  execute v_def;
end;
$core$;

-- ---------------------------------------------------------------------------
-- 3. Balances and lists
-- ---------------------------------------------------------------------------

drop function public.leave_balances(uuid, integer, uuid[]);
select pg_temp.remake('private.leave_balances(uuid,integer,uuid[])', array[
  'granted integer, carried integer, adjusted integer, taken integer, pending integer, balance integer, available integer)',
  'granted numeric, carried numeric, adjusted numeric, taken numeric, pending numeric, balance numeric, available numeric, to_come numeric)',
  'coalesce(sum(l.days) filter (where l.kind = ''grant''), 0)::integer,',
  'coalesce(sum(l.days) filter (where l.kind in (''grant'', ''accrual'')), 0),',
  'coalesce(sum(l.days) filter (where l.kind = ''carry_over''), 0)::integer,',
  'coalesce(sum(l.days) filter (where l.kind = ''carry_over''), 0),',
  'coalesce(sum(l.days) filter (where l.kind = ''adjustment''), 0)::integer,',
  'coalesce(sum(l.days) filter (where l.kind = ''adjustment''), 0),',
  '(-coalesce(sum(l.days) filter (where l.kind in (''taken'', ''returned'')), 0))::integer,',
  '(-coalesce(sum(l.days) filter (where l.kind in (''taken'', ''returned'')), 0)),',
  'coalesce(sum(l.days), 0)::integer,
    (coalesce(sum(l.days), 0) - private.leave_pending_days(p_organisation_id, w.id, t.id, p_year, null))::integer',
  'coalesce(sum(l.days), 0),
    coalesce(sum(l.days), 0) - private.leave_pending_days(p_organisation_id, w.id, t.id, p_year, null),
    private.leave_to_come(p_organisation_id, w.id, t.id, p_year, make_date(p_year, 12, 31))'
]);

create function public.leave_balances(
  p_organisation_id uuid, p_year integer, p_worker_ids uuid[] default null
)
returns table (
  worker_id uuid, leave_type_id uuid, granted numeric, carried numeric, adjusted numeric,
  taken numeric, pending numeric, balance numeric, available numeric, to_come numeric
)
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.leave_balances(p_organisation_id, p_year, p_worker_ids)
$$;

revoke all on function public.leave_balances(uuid, integer, uuid[]) from public, anon;
grant execute on function public.leave_balances(uuid, integer, uuid[]) to authenticated;

drop function public.leave_request_list(uuid, text[], date, date, uuid);
do $list$
declare
  v_def text := pg_get_functiondef('private.leave_request_list(uuid,text[],date,date,uuid)'::regprocedure);
  v_from integer;
begin
  if position('days integer,' in v_def) = 0 or position('can_cancel boolean)' in v_def) = 0
    or position(E'\n  from base b\n' in v_def) = 0 then
    raise exception 'Slice 3.3: leave_request_list changed.';
  end if;
  v_def := replace(v_def, 'days integer,', 'days numeric,');
  v_def := replace(v_def, 'can_cancel boolean)', 'can_cancel boolean, half text)');
  v_from := position(E'\n  from base b\n' in v_def);
  v_def := substr(v_def, 1, v_from - 1) || E',\n    b.half' || substr(v_def, v_from);
  drop function private.leave_request_list(uuid, text[], date, date, uuid);
  execute v_def;
end;
$list$;

revoke all on function private.leave_request_list(uuid, text[], date, date, uuid) from public, anon;
grant execute on function private.leave_request_list(uuid, text[], date, date, uuid) to authenticated;

create function public.leave_request_list(
  p_organisation_id uuid,
  p_statuses text[] default null,
  p_from date default null,
  p_to date default null,
  p_request_id uuid default null
)
returns table (
  id uuid, worker_id uuid, worker_name text, staff_id text, department_name text,
  leave_type_id uuid, leave_type_name text, counting text, needs_certificate boolean,
  start_date date, end_date date, leave_year integer, days numeric, reason text, status text,
  certificate_seen boolean, pay_percent integer, pay_below_service boolean,
  created_at timestamptz, decided_at timestamptz, cancelled_at timestamptz, cancel_reason text,
  line_manager_name text, has_line_manager boolean, lm_decision text, lm_note text,
  lm_decided_at timestamptz, lm_actor_name text, hr_decision text, hr_note text,
  hr_decided_at timestamptz, hr_actor_name text, can_decide_step1 boolean,
  can_decide_step2 boolean, can_cancel boolean, half text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.leave_request_list(p_organisation_id, p_statuses, p_from, p_to, p_request_id)
$$;

revoke all on function public.leave_request_list(uuid, text[], date, date, uuid) from public, anon;
grant execute on function public.leave_request_list(uuid, text[], date, date, uuid) to authenticated;

drop function public.crew_leave_requests(uuid);
select pg_temp.remake('private.crew_leave_requests(uuid)', array[
  'days integer, reason text, created_at timestamp with time zone, balance integer, other_pending integer, open_shifts jsonb)',
  'days numeric, reason text, created_at timestamp with time zone, balance numeric, other_pending numeric, open_shifts jsonb, half text)',
  '), 0)::integer,
      private.leave_pending_days(',
  '), 0),
      private.leave_pending_days(',
  'r.organisation_id, r.worker_id, r.start_date, r.end_date
        ) s
      ), ''[]''::jsonb)',
  'r.organisation_id, r.worker_id, r.start_date, r.end_date
        ) s
        where r.half is null -- 3.3: a half day keeps the shift
      ), ''[]''::jsonb),
      r.half'
]);

create function public.crew_leave_requests(p_organisation_id uuid)
returns table (
  id uuid, worker_id uuid, worker_name text, staff_id text, leave_type_name text, counting text,
  needs_certificate boolean, start_date date, end_date date, days numeric, reason text,
  created_at timestamptz, balance numeric, other_pending numeric, open_shifts jsonb, half text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.crew_leave_requests(p_organisation_id)
$$;

revoke all on function public.crew_leave_requests(uuid) from public, anon;
grant execute on function public.crew_leave_requests(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Asking, deciding, adjusting
-- ---------------------------------------------------------------------------

drop function public.request_leave(uuid, uuid, date, date, text);
select pg_temp.remake('private.request_leave(uuid,uuid,date,date,text)', array[
  'p_reason text DEFAULT NULL::text)', 'p_reason text DEFAULT NULL::text, p_half text DEFAULT NULL::text)',
  'v_available integer;', 'v_available numeric;
  v_days numeric;',
  '  if p_start_date < v_today then',
  '  if p_half is not null then -- 3.3
    if p_half not in (''morning'', ''afternoon'') then
      raise exception ''Choose morning or afternoon.'' using errcode = ''22023'';
    end if;
    if not exists (
      select 1 from public.organisations o where o.id = p_organisation_id and o.leave_half_days
    ) then
      raise exception ''Your company doesn''''t offer half days.'' using errcode = ''MLHF1'';
    end if;
    if p_start_date <> p_end_date then
      raise exception ''A half day is one date.'' using errcode = ''MLHF2'';
    end if;
  end if;
  if p_start_date < v_today then',
  '  -- One request at a time per worker',
  '  if p_half is not null and v_type.counting <> ''working_days'' then -- 3.3
    raise exception ''% is counted in calendar days, so it has no half days.'', v_type.name
      using errcode = ''MLHF3'';
  end if;

  -- One request at a time per worker',
  '  select r.start_date, r.end_date into v_overlap',
  '  v_days := case when p_half is null then v_count.days else v_count.days * 0.5 end; -- 3.3

  select r.start_date, r.end_date into v_overlap',
  'v_available := private.leave_balance(p_organisation_id, v_worker, v_type.id, v_year)
      - private.leave_pending_days(p_organisation_id, v_worker, v_type.id, v_year, null);',
  'v_available := private.leave_available(
      p_organisation_id, v_worker, v_type.id, v_year, p_start_date, null
    );',
  'if v_available < v_count.days then', 'if v_available < v_days then',
  'greatest(v_available, 0), lower(v_type.name),', 'trim_scale(greatest(v_available, 0)), lower(v_type.name),',
  'organisation_id, worker_id, leave_type_id, leave_year, start_date, end_date, days, reason
  )',
  'organisation_id, worker_id, leave_type_id, leave_year, start_date, end_date, days, reason, half
  )',
  'p_end_date, v_count.days,
    v_reason
  )', 'p_end_date, v_days,
    v_reason, p_half
  )',
  '''days'', v_count.days,', '''days'', trim_scale(v_days),'
]);

create function public.request_leave(
  p_organisation_id uuid,
  p_leave_type_id uuid,
  p_start_date date,
  p_end_date date,
  p_reason text default null,
  p_half text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.request_leave(p_organisation_id, p_leave_type_id, p_start_date, p_end_date, p_reason, p_half)
$$;

revoke all on function public.request_leave(uuid, uuid, date, date, text, text) from public, anon;
grant execute on function public.request_leave(uuid, uuid, date, date, text, text) to authenticated;

do $decide$
declare
  v_def text;
  v_pairs text[];
  v_sig text;
  i integer;
begin
  foreach v_sig in array array[
    'private.decide_leave_line_manager(uuid,uuid,text,text,boolean)',
    'private.decide_leave_hr(uuid,uuid,text,text,boolean,boolean)',
    'private.bulk_approve_leave(uuid,uuid[],boolean)'
  ] loop
    v_def := pg_get_functiondef(v_sig::regprocedure);
    if v_sig like '%line_manager%' then
      v_pairs := array[
        'v_days integer;', 'v_days numeric;',
        'select c.days into v_days
    from',
        'select case when v_request.half is null then c.days else c.days * 0.5 end into v_days
    from'
      ];
    elsif v_sig like '%decide_leave_hr%' then
      v_pairs := array[
        'v_count record;', 'v_count record;
  v_days numeric; -- 3.3: the days the request takes',
        'v_available integer;', 'v_available numeric;',
        'v_version := private.leave_version_on(v_type.id, v_request.start_date);',
        'v_days := case when v_request.half is null then v_count.days else v_count.days * 0.5 end; -- 3.3
  v_version := private.leave_version_on(v_type.id, v_request.start_date);',
        'v_available := private.leave_balance(
      p_organisation_id, v_request.worker_id, v_type.id, v_request.leave_year
    ) - private.leave_pending_days(
      p_organisation_id, v_request.worker_id, v_type.id, v_request.leave_year, v_request.id
    );',
        'v_available := private.leave_available(
      p_organisation_id, v_request.worker_id, v_type.id, v_request.leave_year, v_request.start_date,
      v_request.id
    );',
        'v_available < v_count.days then', 'v_available < v_days then',
        'greatest(v_available, 0), case when greatest(v_available, 0) = 1 then ''day'' else ''days'' end,
        v_count.days',
        'trim_scale(greatest(v_available, 0)), case when greatest(v_available, 0) = 1 then ''day'' else ''days'' end,
        trim_scale(v_days)',
        -- shifts a half day covers stay
        'v_request.worker_id, v_request.start_date, v_request.end_date
    ) o;',
        'v_request.worker_id, v_request.start_date, v_request.end_date
    ) o
    where v_request.half is null;',
        '''id'', v_request.id, ''status'', v_status, ''days'', coalesce(v_count.days, v_request.days),
      ''worker_id'', v_request.worker_id, ''dry_run'', true,',
        '''id'', v_request.id, ''status'', v_status, ''days'', trim_scale(coalesce(v_days, v_request.days)),
      ''worker_id'', v_request.worker_id, ''dry_run'', true,',
        '''balance_before'', v_available,
      ''balance_after'', case when v_status = ''approved'' then v_available - v_count.days else v_available end,
      ''shifts''',
        '''balance_before'', trim_scale(v_available),
      ''balance_after'', trim_scale(case when v_status = ''approved'' then v_available - v_days else v_available end),
      ''shifts''',
        'coalesce(v_count.days, 0), private.session_uid()', 'coalesce(v_days, 0), private.session_uid()',
        'days = case when v_status = ''approved'' then v_count.days else r.days end,',
        'days = case when v_status = ''approved'' then v_days else r.days end,',
        '-v_count.days, v_request.id, private.session_uid()', '-v_days, v_request.id, private.session_uid()',
        '''status'', v_status, ''days'', coalesce(v_count.days, v_request.days), ''decision'', p_decision,',
        '''status'', v_status, ''days'', trim_scale(coalesce(v_days, v_request.days)), ''decision'', p_decision,',
        '''id'', v_request.id, ''status'', v_status, ''days'', coalesce(v_count.days, v_request.days),
    ''worker_id'', v_request.worker_id, ''dry_run'', false,
    ''balance_before'', v_available,
    ''balance_after'', case when v_status = ''approved'' then v_available - v_count.days else v_available end,',
        '''id'', v_request.id, ''status'', v_status, ''days'', trim_scale(coalesce(v_days, v_request.days)),
    ''worker_id'', v_request.worker_id, ''dry_run'', false,
    ''balance_before'', trim_scale(v_available),
    ''balance_after'', trim_scale(case when v_status = ''approved'' then v_available - v_days else v_available end),'
      ];
    else
      v_pairs := array[
        'r.status, r.days, r.start_date,', 'r.status, r.days, r.half, r.start_date,',
        'if coalesce(v_count, 0) <> v_row.days then',
        'if coalesce(v_count, 0) * (case when v_row.half is null then 1 else 0.5 end) <> v_row.days then',
        'coalesce(v_count, 0), v_row.days);',
        'trim_scale(coalesce(v_count, 0) * (case when v_row.half is null then 1 else 0.5 end)), trim_scale(v_row.days));',
        '''days'', coalesce((v_result ->> ''days'')::integer, v_row.days),',
        '''days'', trim_scale(coalesce((v_result ->> ''days'')::numeric, v_row.days)),',
        '(v_result ->> ''balance_after'')::integer', '(v_result ->> ''balance_after'')::numeric'
      ];
    end if;
    for i in 1 .. cardinality(v_pairs) by 2 loop
      if (length(v_def) - length(replace(v_def, v_pairs[i], ''))) <> length(v_pairs[i]) then
        raise exception 'Slice 3.3: % does not hold exactly once: %', v_sig, v_pairs[i];
      end if;
      v_def := replace(v_def, v_pairs[i], v_pairs[i + 1]);
    end loop;
    execute v_def;
  end loop;
end;
$decide$;

drop function public.adjust_leave_balance(uuid, uuid, uuid, integer, integer, text);
select pg_temp.remake('private.adjust_leave_balance(uuid,uuid,uuid,integer,integer,text)', array[
  'p_days integer,', 'p_days numeric,',
  'v_balance integer;', 'v_balance numeric;',
  'if p_days is null or p_days = 0 or p_days not between -366 and 366 then
    raise exception ''Add or take away a whole number of days, not 0.'' using errcode = ''22023'';
  end if;',
  'if p_days is null or p_days = 0 or p_days not between -366 and 366 or p_days * 2 <> trunc(p_days * 2)
    -- 3.3: halves only where the company offers half days, or to put right a half already there.
    or (p_days <> trunc(p_days) and not exists (
      select 1 from public.organisations o where o.id = p_organisation_id and o.leave_half_days
    ) and not exists (
      select 1 from public.leave_ledger l
      where l.organisation_id = p_organisation_id and l.worker_id = p_worker_id
        and l.days <> trunc(l.days)
    )) then
    raise exception ''Add or take away a whole number of days, not 0.'' using errcode = ''22023'';
  end if;',
  'if v_balance + p_days < 0 then',
  '-- 3.3: a monthly year with leave booked ahead may be below 0; adding days is still fine.
  if v_balance + p_days < 0 and (p_days < 0 or not exists (
    select 1 from public.leave_ledger g
    where g.organisation_id = p_organisation_id and g.worker_id = p_worker_id
      and g.leave_type_id = p_leave_type_id and g.leave_year = p_year and g.accrues
  )) then',
  'v_balance + p_days, v_balance
      using errcode', 'trim_scale(v_balance + p_days), trim_scale(v_balance)
      using errcode',
  'jsonb_build_object(''balance'', v_balance),', 'jsonb_build_object(''balance'', trim_scale(v_balance)),',
  'jsonb_build_object(''balance'', v_balance + p_days, ''days'', p_days,',
  'jsonb_build_object(''balance'', trim_scale(v_balance + p_days), ''days'', trim_scale(p_days),',
  'return jsonb_build_object(''balance'', v_balance + p_days);',
  'return jsonb_build_object(''balance'', trim_scale(v_balance + p_days));'
]);

create function public.adjust_leave_balance(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_leave_type_id uuid,
  p_year integer,
  p_days numeric,
  p_reason text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.adjust_leave_balance(p_organisation_id, p_worker_id, p_leave_type_id, p_year, p_days, p_reason)
$$;

revoke all on function public.adjust_leave_balance(uuid, uuid, uuid, integer, numeric, text) from public, anon;
grant execute on function public.adjust_leave_balance(uuid, uuid, uuid, integer, numeric, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. A half day keeps the person on the rota and at work
-- ---------------------------------------------------------------------------

do $onleave$
declare
  r record;
  v_def text;
begin
  for r in
    select * from (values
      ('private.shift_assignments_guard()', 'and r.status = ''approved''', 'and r.status = ''approved'' and r.half is null'),
      ('private.copy_last_week(uuid,uuid,date,boolean)', 'and r.status = ''approved''', 'and r.status = ''approved'' and r.half is null'),
      ('private.timesheet_on_leave(uuid,uuid,date)', 'and r.status = ''approved''', 'and r.status = ''approved'' and r.half is null'),
      ('private.crew_today(uuid)', 'and r.status = ''approved''', 'and r.status = ''approved'' and r.half is null'),
      ('private.roster_leave_removals(uuid,uuid,date,date)', 'and r.status = ''approved''', 'and r.status = ''approved'' and r.half is null'),
      ('private.rotation_plan_context(uuid,date,date,uuid,uuid[])', 'and q.status = ''approved''', 'and q.status = ''approved'' and q.half is null'),
      ('private.team_leave_open_shifts(uuid)', 'and r.status = ''pending_line_manager''', 'and r.status = ''pending_line_manager'' and r.half is null'),
      -- Without a request (the timesheet screen), a half day is not a day on leave.
      ('private.leave_dates(uuid,uuid[],date,date,uuid)', 'else r.worker_id = any (p_worker_ids)', 'else r.half is null and r.worker_id = any (p_worker_ids)')
    ) as x(sig, old, new)
  loop
    select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    where p.oid = coalesce(to_regprocedure(r.sig), (
      select q.oid from pg_proc q
      where q.pronamespace = 'private'::regnamespace
        and q.proname = split_part(split_part(r.sig, '.', 2), '(', 1)
        and position(r.old in q.prosrc) > 0
    ));
    if (length(v_def) - length(replace(v_def, r.old, ''))) <> length(r.old) then
      raise exception 'Slice 3.3: % does not hold exactly once: %', r.sig, r.old;
    end if;
    execute replace(v_def, r.old, r.new);
  end loop;
end;
$onleave$;

-- The rota shows a half day (and doesn't block the shift), so it says which half.
drop function public.roster_leave(uuid, date, date, uuid);
select pg_temp.remake('private.roster_leave(uuid,date,date,uuid)', array[
  'end_date date, status text)', 'end_date date, status text, half text)',
  'case when r.status = ''approved'' then ''approved'' else ''pending'' end',
  'case when r.status = ''approved'' then ''approved'' else ''pending'' end, r.half'
]);

create function public.roster_leave(
  p_organisation_id uuid, p_from date, p_to date, p_site_id uuid default null
)
returns table (worker_id uuid, start_date date, end_date date, status text, half text)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.roster_leave(p_organisation_id, p_from, p_to, p_site_id)
$$;

revoke all on function public.roster_leave(uuid, date, date, uuid) from public, anon;
grant execute on function public.roster_leave(uuid, date, date, uuid) to authenticated;

-- The worker's form asks whether half days are offered; nothing is added where they aren't.
do $calendar$
declare
  v_def text := pg_get_functiondef('private.my_leave_calendar(uuid,date,date)'::regprocedure);
  v_old text := '''today'', private.org_today(p_organisation_id),';
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) then
    raise exception 'Slice 3.3: my_leave_calendar changed.';
  end if;
  execute replace(v_def, v_old, v_old || '
    ''half_days'', (select o.leave_half_days from public.organisations o where o.id = p_organisation_id),');
end;
$calendar$;

-- Lira's timesheet cards never fill a day with half-day leave up to the whole shift: a person
-- checks it on Timesheets. A clean day is approved as it is.
do $fill$
declare
  v_def text := pg_get_functiondef(
    'private.lira_fill_approve_day(uuid,uuid,text,integer,jsonb,text,text)'::regprocedure
  );
  v_old text := '  select coalesce(array_agg(e order by e), ''{}''::text[]) into v_pinned_exceptions';
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) then
    raise exception 'Slice 3.3: lira_fill_approve_day changed.';
  end if;
  execute replace(v_def, v_old, '  if p_kind <> ''clean'' and exists ( -- 3.3
    select 1 from public.leave_requests r
    where r.organisation_id = p_organisation_id and r.worker_id = v_line.worker_id
      and r.status = ''approved'' and r.half is not null and r.start_date = v_line.work_date
  ) then
    raise exception ''Half-day leave: check this day by hand on Timesheets.''
      using errcode = ''MLTF3'';
  end if;

' || v_old);
end;
$fill$;

-- The days with approved half-day leave, for whoever may use those cards (ops managers don't
-- read leave requests). Days and people only.
create function private.half_leave_days(p_organisation_id uuid, p_from date, p_to date)
returns table (worker_id uuid, leave_date date)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_wide boolean;
begin
  v_wide := private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']);
  if private.session_uid() is null or p_organisation_id is null
    or not (v_wide or private.is_line_manager_in(p_organisation_id)) then
    raise exception 'Your role can''t see timesheet leave.' using errcode = '42501';
  end if;
  return query
  select r.worker_id, r.start_date
  from public.leave_requests r
  where r.organisation_id = p_organisation_id and r.status = 'approved' and r.half is not null
    and r.start_date between p_from and p_to
    and (v_wide or r.worker_id in (select private.my_reportee_ids()));
end;
$$;

revoke all on function private.half_leave_days(uuid, date, date) from public, anon;
grant execute on function private.half_leave_days(uuid, date, date) to authenticated;

create function public.half_leave_days(p_organisation_id uuid, p_from date, p_to date)
returns table (worker_id uuid, leave_date date)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.half_leave_days(p_organisation_id, p_from, p_to)
$$;

revoke all on function public.half_leave_days(uuid, date, date) from public, anon;
grant execute on function public.half_leave_days(uuid, date, date) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Payroll
-- ---------------------------------------------------------------------------

-- Days of a monthly year taken beyond what was earned by the last day, for HR to see on the final
-- pay form. {} unless there are some: nothing is ever deducted by itself.
create function private.leave_borrowed(
  p_organisation_id uuid, p_worker_id uuid, p_leave_type_id uuid, p_year integer, p_end date
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select case when x.days > 0 then jsonb_build_object('borrowed_days', trim_scale(x.days))
      else '{}'::jsonb end
    from public.leave_ledger g
    join public.workers w on w.organisation_id = g.organisation_id and w.id = g.worker_id
    join public.leave_entitlements e
      on e.organisation_id = g.organisation_id and e.id = g.entitlement_id
    join public.leave_types t on t.organisation_id = g.organisation_id and t.id = g.leave_type_id
    cross join lateral (
      select
        -- Approved leave up to the last day: a request that runs past it counts only its days
        -- up to then.
        coalesce((
          select sum(case when r.end_date <= p_end then r.days else least(r.days, (
              select c.days from private.leave_count_days(
                p_organisation_id, p_worker_id, t.counting, r.start_date, p_end
              ) c
            )) end)
          from public.leave_requests r
          where r.organisation_id = g.organisation_id and r.worker_id = g.worker_id
            and r.leave_type_id = g.leave_type_id and r.leave_year = g.leave_year
            and r.status = 'approved' and r.start_date <= p_end
        ), 0)
        - private.leave_earned_by(
          private.leave_prorate(e.days_per_year, w.start_date, p_year), w.start_date, p_year, p_end
        )
        -- Carried over and adjusted days.
        - coalesce((
          select sum(l.days) from public.leave_ledger l
          where l.organisation_id = g.organisation_id and l.worker_id = g.worker_id
            and l.leave_type_id = g.leave_type_id and l.leave_year = g.leave_year
            and l.kind in ('grant', 'carry_over', 'adjustment')
        ), 0) as days
    ) x
    where g.organisation_id = p_organisation_id and g.worker_id = p_worker_id
      and g.leave_type_id = p_leave_type_id and g.leave_year = p_year and g.kind = 'grant'
      and g.accrues
  ), '{}'::jsonb)
$$;

revoke all on function private.leave_borrowed(uuid, uuid, uuid, integer, date)
  from public, anon, authenticated;

-- Half leave carries 'half' into the engine; nothing is added for whole days, so a company without
-- half days gets byte for byte the inputs it had.
do $pay$
declare
  r record;
  v_def text;
begin
  for r in
    select * from (values
      ('payroll_run_inputs',
       '''pay_below_service'', p.pay_below_service
              ) order by q.start_date, q.id',
       '''pay_below_service'', p.pay_below_service
              ) || case when q.half is null then ''{}''::jsonb else ''{"half": true}''::jsonb end -- 3.3
              order by q.start_date, q.id'),
      ('payroll_leave_corrections',
       ') || private.leave_arrears_extras( -- 12.10',
       ') || case when q.half is null then ''{}''::jsonb else ''{"half": true}''::jsonb end -- 3.3
      || private.leave_arrears_extras( -- 12.10'),
      ('leave_arrears_extras',
       'select q.id, q.start_date, t.counting,',
       'select q.id, q.half, q.start_date, t.counting,'),
      ('leave_arrears_extras',
       '''leave_no_shift'', coalesce(c.j, ''[]''::jsonb)
      ) order by c.start_date, c.id',
       '''leave_no_shift'', coalesce(c.j, ''[]''::jsonb)
      ) || case when c.half is null then ''{}''::jsonb else ''{"half": true}''::jsonb end -- 3.3
      order by c.start_date, c.id'),
      ('answer_leave_days', 'v_days date[];', 'v_days date[];
  v_half boolean; -- 3.3'),
      ('answer_leave_days',
       'select q.worker_id, q.days, t.counting into v_worker, v_taken, v_counting',
       'select q.worker_id, q.days, t.counting, q.half is not null into v_worker, v_taken, v_counting, v_half'),
      ('answer_leave_days',
       'then private.leave_days_expected(p_organisation_id, p_request_id) else v_taken end',
       'then private.leave_days_expected(p_organisation_id, p_request_id)
          * (case when v_half then 0.5 else 1 end) else v_taken end'),
      ('save_payroll_results',
       '(e -> ''days'' ->> ''leave_deducted'')::integer,',
       '(e -> ''days'' ->> ''leave_deducted'')::numeric,'),
      ('answer_leave_days', 'v_taken integer;', 'v_taken numeric;'),
      ('payroll_leave_in_lieu', 'v_taken integer;', 'v_taken numeric;'),
      ('payroll_leave_in_lieu', 'v_elsewhere integer;', 'v_elsewhere numeric;'),
      ('payroll_leave_in_lieu', 'v_days integer;', 'v_days numeric;'),
      ('payroll_leave_in_lieu', 'greatest(-coalesce(sum(l.days), 0), 0)::integer into v_taken',
       'greatest(-coalesce(sum(l.days), 0), 0) into v_taken'),
      ('payroll_leave_in_lieu', 'coalesce(sum(i.days), 0)::integer into v_elsewhere',
       'coalesce(sum(i.days), 0) into v_elsewhere'),
      ('payroll_leave_in_lieu',
       'v_days := greatest(floor(v_entitlement * v_months / 12.0)::integer - v_taken - v_elsewhere, 0);',
       'v_days := trim_scale(greatest(floor(v_entitlement * v_months / 12.0) - v_taken - v_elsewhere, 0));
  v_taken := trim_scale(v_taken);
  v_elsewhere := trim_scale(v_elsewhere);'),
      ('payroll_leave_in_lieu',
       '''year'', v_year
  );',
       '''year'', v_year
  ) || private.leave_borrowed(p_organisation_id, p_worker_id, v_type, v_year, p_end); -- 3.3')
    ) as x(name, old, new)
  loop
    select pg_get_functiondef(p.oid) into strict v_def
    from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname = r.name;
    if (length(v_def) - length(replace(v_def, r.old, ''))) <> length(r.old) then
      raise exception 'Slice 3.3: % does not hold exactly once: %', r.name, r.old;
    end if;
    execute replace(v_def, r.old, r.new);
  end loop;
end;
$pay$;

do $drop_item$
declare
  v_sig text;
begin
  select p.oid::regprocedure::text into v_sig
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'add_final_pay_item';
  execute format('create temp table slice33_public as select %L::text as def',
    pg_get_functiondef(v_sig::regprocedure));
  execute format('drop function public.%s', split_part(v_sig, 'public.', case when v_sig like 'public.%' then 2 else 1 end));
  select p.oid::regprocedure::text into v_sig
  from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname = 'add_final_pay_item';
  perform pg_temp.remake(v_sig, array[
    'p_days integer DEFAULT NULL::integer', 'p_days numeric DEFAULT NULL::numeric',
    'v_balance integer;', 'v_balance numeric;',
    'if p_days is null or p_days not between 1 and 366 then
      raise exception ''Enter the days, 1 to 366.'' using errcode = ''22023'';',
    'if p_days is null or p_days not between 0.5 and 366 or p_days * 2 <> trunc(p_days * 2)
      -- 3.3: pay in lieu of leave takes half days; notice is whole days.
      or (p_item_type <> ''leave_in_lieu'' and p_days <> trunc(p_days)) then
      raise exception ''Enter the days, 1 to 366.'' using errcode = ''22023'';',
    'v_computed := (2 * p_days::bigint * v_basic * 12 + v_annual) / (2 * v_annual);',
    'v_computed := ((2 * p_days)::bigint * v_basic * 12 + v_annual) / (2 * v_annual);',
    'v_balance := (v_leave ->> ''days'')::integer;', 'v_balance := (v_leave ->> ''days'')::numeric;',
    '''Pay in lieu of untaken leave, '' || p_days', '''Pay in lieu of untaken leave, '' || trim_scale(p_days)',
    '''Pay in lieu of notice, '' || p_days', '''Pay in lieu of notice, '' || trim_scale(p_days)'
  ]);
end;
$drop_item$;

do $public_item$
declare
  v_def text;
  v_new regprocedure;
begin
  select def into v_def from slice33_public;
  if position('p_days integer DEFAULT NULL::integer' in v_def) = 0 then
    raise exception 'Slice 3.3: add_final_pay_item changed.';
  end if;
  execute replace(v_def, 'p_days integer DEFAULT NULL::integer', 'p_days numeric DEFAULT NULL::numeric');
  select p.oid::regprocedure into v_new from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.proname = 'add_final_pay_item';
  execute format('revoke all on function %s from public, anon', v_new);
  execute format('grant execute on function %s to authenticated', v_new);
  drop table slice33_public;
end;
$public_item$;

-- ---------------------------------------------------------------------------
-- 7. The leave rules
-- ---------------------------------------------------------------------------

create function private.set_leave_rules(
  p_organisation_id uuid, p_half_days boolean, p_accrual text, p_borrow_days integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_half boolean;
  v_accrual text;
  v_borrow integer;
  v_new_borrow integer := nullif(p_borrow_days, 0);
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Leave rules are changed in Settings, not through Lira.' using errcode = 'MLHF0';
  end if;
  perform private.require_leave_setup_role(p_organisation_id);
  if p_half_days is null or p_accrual is null or p_accrual not in ('yearly', 'monthly') then
    raise exception 'Choose both leave rules.' using errcode = '22023';
  end if;
  if v_new_borrow not between 1 and 366 then
    raise exception 'Days taken before they are earned: a whole number from 0 to 366.'
      using errcode = '22023';
  end if;

  -- The yearly grant takes turns with a change of how it is given.
  perform pg_advisory_xact_lock(hashtextextended('leave_year:' || p_organisation_id::text, 0));
  select o.leave_half_days, o.leave_accrual, o.leave_borrow_days into v_half, v_accrual, v_borrow
  from public.organisations o where o.id = p_organisation_id for update;
  if (v_half, v_accrual, v_borrow) is not distinct from (p_half_days, p_accrual, v_new_borrow) then
    return jsonb_build_object(
      'half_days', v_half, 'accrual', v_accrual, 'borrow_days', v_borrow, 'changed', false
    );
  end if;
  -- This year stands as it was: anyone not yet granted gets it the old way first.
  if v_accrual <> p_accrual then
    perform private.leave_ensure_year_core(
      p_organisation_id, extract(year from private.org_today(p_organisation_id))::integer, null
    );
  end if;
  update public.organisations o
  set leave_half_days = p_half_days, leave_accrual = p_accrual, leave_borrow_days = v_new_borrow
  where o.id = p_organisation_id;
  perform private.log_audit_impl(
    p_organisation_id, 'leave.rules_changed', 'organisations', p_organisation_id,
    jsonb_build_object(
      'leave_half_days', v_half, 'leave_accrual', v_accrual, 'leave_borrow_days', v_borrow
    ),
    jsonb_build_object(
      'leave_half_days', p_half_days, 'leave_accrual', p_accrual,
      'leave_borrow_days', v_new_borrow
    ),
    null
  );
  return jsonb_build_object(
    'half_days', p_half_days, 'accrual', p_accrual, 'borrow_days', v_new_borrow, 'changed', true
  );
end;
$$;

revoke all on function private.set_leave_rules(uuid, boolean, text, integer) from public, anon;
grant execute on function private.set_leave_rules(uuid, boolean, text, integer) to authenticated;

create function public.set_leave_rules(
  p_organisation_id uuid, p_half_days boolean, p_accrual text, p_borrow_days integer default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_leave_rules(p_organisation_id, p_half_days, p_accrual, p_borrow_days)
$$;

revoke all on function public.set_leave_rules(uuid, boolean, text, integer) from public, anon;
grant execute on function public.set_leave_rules(uuid, boolean, text, integer) to authenticated;

insert into private.audit_database_events (name) values ('leave.rules_changed');
