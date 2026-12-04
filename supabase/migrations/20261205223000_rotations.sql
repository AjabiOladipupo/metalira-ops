-- Slice L2.19 (docs/LIRA.md "L2.19 Rotation patterns", owner decision 13 of 3 Dec 2026):
-- rotation patterns, each worker's rotation as dated versions, a read the roster fills ahead
-- from, and the payroll read for unapproved days off on a rotation.
--
-- 1. `rotation_patterns`: a company's patterns, a cycle of day codes up to 84 days long (D a day
--    on, N a night on, O a day off; "DDDDDOO" is the owner's 5 on and 2 off). The shift times
--    come from the post's roster requirement, never from the pattern (a post has one shift a
--    day). A pattern is never edited: only archived, once. An archived pattern takes no new
--    rotations; versions already on it stay.
-- 2. `worker_rotations`: a worker on a pattern from an anchor date (the cycle's first day), at
--    a post and, when the pattern has both days and nights, a night post (a nights-only
--    pattern's nights are on its one post). Dated versions per worker with no
--    overlaps (GiST), never edited except to close effective_to (from today at the earliest,
--    never one that has already ended), and only a version that hasn't started may be removed.
--    Members start a version from tomorrow at the earliest; only the secret key (no signed-in
--    user: test fixtures, data repair) starts one in the past. Posts are a client's (never an
--    office: office pay follows the usual days, never the roster, slice HO.2), on an active, real
--    site, open on the first day. A rotation never makes an assignment by itself: the roster fills
--    ahead only when a person applies it (roster.apply_rotations, through assign_worker_to_shift's
--    own checks), and assignments already made stay until a person removes them.
-- 3. RLS: owner, admin (super admins hold it) and ops_manager write; they and HR read (the
--    worker page and the payroll run's deduction lines). Areas (CR.4): patterns are Settings or
--    the Roster, rotations the Roster or People.
-- 4. Audit: `rotation_pattern.added`, `.archived`; `worker_rotation.added`, `.closed`,
--    `.cancelled`, with the row before and after, the caller as actor, in the same transaction.
-- 5. `public.set_worker_rotation` and `public.stop_worker_rotation` (security invoker: the
--    caller's own RLS), as `set_patrol_schedule` and `stop_patrol_schedule` do.
-- 6. `public.rotation_plan_context` (a wrapper of the private definer, roster editors with the Roster shown): the versions,
--    post-days, assignments and approved leave a plan needs, as one jsonb (no row cap).
-- 7. `public.payroll_rotation_days` (a wrapper of the private definer, payroll readers): per worker on a rotation in the
--    pay period, the rotation's days and the rostered client days where every line the worker
--    has that day is approved with no minutes (a rejected day stays open, not a day off). The engine (src/lib/payroll/earnings.ts)
--    deducts them from a monthly worker's pay at monthly gross x days ÷ rostered working days in
--    the cycle (owner decision 13; confirm with an adviser), leaving out office days, public
--    holidays and approved leave, and shows each in the run (`rotation_days_deducted`).
--    It also returns `clause_confirmed` (section 12), each worker's `deducted_dates` (days a posted
--    run deducted) and `leave_refused_dates` (leave still waiting over one).
-- 8. `private.payroll_anomaly_severity` gains `rotation_days_deducted`, `rotation_days_not_deducted`,
--    `rotation_day_worked_later` and `rotation_leave_refused` (warnings).
-- 9. Each deducted day is a `rotation_day` payslip source (paid once), and leave is never
--    approved over a day a posted run deducted (settled with an adjustment instead).
-- 10. `private.save_payroll_results` accepts the `rotation_day` source (a day of the run's own
--     period, on a regular, final-pay or missed-worker run).
-- 11. `private.approve_payroll_run` refuses when a rotation or the clause changed after the run
--     was read.
-- 12. `payroll_rotation_clause` and `set_rotation_clause` (employment lawyer, 4 Dec 2026): no
--     deduction unless the company confirms its contracts or handbook state it.
--
-- Error codes: MLRT1 a version is never edited or removed once started, a pattern never edited;
-- MLRT2 a start before tomorrow, or a close before today; MLRT3 an archived or unknown pattern;
-- MLRT4 the posts don't fit the pattern (days and nights need both posts, any other one post);
-- MLRT5 a post that isn't a client's open post on an active site; MLRT6 the worker has left by
-- then, or has ended; MLRT8 nothing to stop; MLRT9 a pattern name taken. (MLRT7 is the
-- receipts' code and isn't used here.)
-- Nothing here stores money.

-- ---------------------------------------------------------------------------------------------
-- 1. Patterns
-- ---------------------------------------------------------------------------------------------

create table public.rotation_patterns (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null
    constraint rotation_patterns_name_text check (
      name = btrim(name)
      and char_length(name) between 1 and 80
      and name !~ '[\x01-\x1f\x7f-\x9f<>]'
      and name !~* '(://|www\.)'
    ),
  -- D a day on, N a night on, O a day off; 1 to 84 days, at least one on.
  cycle text not null
    constraint rotation_patterns_cycle_value check (cycle ~ '^[DNO]{1,84}$' and cycle ~ '[DN]'),
  cycle_days integer generated always as (char_length(cycle)) stored,
  archived_at timestamptz,
  archived_by uuid,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  constraint rotation_patterns_organisation_id_id_key unique (organisation_id, id),
  constraint rotation_patterns_archived_known check ((archived_at is null) = (archived_by is null))
);

create unique index rotation_patterns_open_name_key
  on public.rotation_patterns (organisation_id, lower(name)) where archived_at is null;

comment on table public.rotation_patterns is
  'A company''s rotation patterns (L2.19): a cycle of day codes (D day on, N night on, O off) up to 84 days. Never edited; archived once.';

-- BEFORE INSERT/UPDATE/DELETE: only roster editors; never edited except to archive, once; never
-- removed.
create function private.rotation_patterns_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not private.has_role(
    coalesce(new.organisation_id, old.organisation_id), array['owner', 'admin', 'ops_manager']
  ) then
    raise exception 'Your role can''t change rotation patterns.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Rotation patterns are never removed. Archive it instead.' using errcode = 'MLRT1';
  end if;
  if tg_op = 'INSERT' then
    if exists (
      select 1 from public.rotation_patterns p
      where p.organisation_id = new.organisation_id and p.archived_at is null
        and lower(p.name) = lower(new.name)
    ) then
      raise exception 'There''s already a pattern with that name.' using errcode = 'MLRT9';
    end if;
    new.archived_at := null;
    new.archived_by := null;
    return new;
  end if;
  if (new.id, new.organisation_id, new.name, new.cycle, new.created_at, new.created_by)
    is distinct from (old.id, old.organisation_id, old.name, old.cycle, old.created_at, old.created_by)
  then
    raise exception 'A pattern is never edited. Add a new one instead.' using errcode = 'MLRT1';
  end if;
  if old.archived_at is not null then
    raise exception 'This pattern is already archived.' using errcode = 'MLRT1';
  end if;
  if new.archived_at is distinct from old.archived_at then
    new.archived_at := now();
    new.archived_by := coalesce(auth.uid(), new.archived_by);
    if new.archived_by is null then
      raise exception 'Say who archived the pattern.' using errcode = 'MLRT1';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.rotation_patterns_guard() from public, anon, authenticated;

create trigger rotation_patterns_guard
  before insert or update or delete on public.rotation_patterns
  for each row execute function private.rotation_patterns_guard();
create trigger rotation_patterns_set_updated_at before update on public.rotation_patterns
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------
-- 2. Worker rotations
-- ---------------------------------------------------------------------------------------------

create table public.worker_rotations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  pattern_id uuid not null,
  -- The post a D day is rostered on; the post an N day is (only when the pattern has nights).
  post_id uuid not null,
  night_post_id uuid,
  -- Day 1 of the cycle.
  anchor_date date not null,
  effective_from date not null,
  -- Null means until changed or stopped.
  effective_to date,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  constraint worker_rotations_organisation_id_id_key unique (organisation_id, id),
  constraint worker_rotations_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint worker_rotations_pattern_fkey foreign key (organisation_id, pattern_id)
    references public.rotation_patterns (organisation_id, id),
  constraint worker_rotations_post_fkey foreign key (organisation_id, post_id)
    references public.posts (organisation_id, id),
  constraint worker_rotations_night_post_fkey foreign key (organisation_id, night_post_id)
    references public.posts (organisation_id, id),
  constraint worker_rotations_dates check (effective_to >= effective_from),
  constraint worker_rotations_anchor_range check (
    anchor_date between date '2000-01-01' and date '2100-12-31'
  ),
  constraint worker_rotations_no_overlap exclude using gist (
    worker_id with =,
    daterange(effective_from, effective_to, '[]') with &&
  )
);

create index worker_rotations_worker_from_idx on public.worker_rotations (worker_id, effective_from);
create index worker_rotations_org_dates_idx
  on public.worker_rotations (organisation_id, effective_from, effective_to);
create index worker_rotations_pattern_idx on public.worker_rotations (organisation_id, pattern_id);

comment on table public.worker_rotations is
  'A worker on a rotation pattern from an anchor date, at a day post and a night post (L2.19). Dated versions per worker with no overlaps; never edited except to close effective_to, and only one that has not started is removed.';

-- BEFORE INSERT/UPDATE/DELETE on worker_rotations.
create function private.worker_rotations_guard()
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

revoke all on function private.worker_rotations_guard() from public, anon, authenticated;

create trigger worker_rotations_guard
  before insert or update or delete on public.worker_rotations
  for each row execute function private.worker_rotations_guard();
create trigger worker_rotations_set_updated_at before update on public.worker_rotations
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------
-- 3. Audit (the row before and after, the caller as actor)
-- ---------------------------------------------------------------------------------------------

create function private.rotations_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_id uuid;
  v_action text;
  v_noun text := case tg_table_name
    when 'rotation_patterns' then 'rotation_pattern' else 'worker_rotation' end;
begin
  if tg_op = 'DELETE' then
    v_org := old.organisation_id;
    v_id := old.id;
  else
    v_org := new.organisation_id;
    v_id := new.id;
  end if;
  if tg_op = 'INSERT' then
    v_action := v_noun || '.added';
  elsif tg_op = 'DELETE' then
    v_action := v_noun || '.cancelled';
  elsif tg_table_name = 'rotation_patterns' then
    if (to_jsonb(new) ->> 'archived_at') is not distinct from (to_jsonb(old) ->> 'archived_at') then
      return null;
    end if;
    v_action := 'rotation_pattern.archived';
  elsif (to_jsonb(new) ->> 'effective_to') is distinct from (to_jsonb(old) ->> 'effective_to') then
    v_action := 'worker_rotation.closed';
  else
    return null;
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    v_org,
    auth.uid(),
    v_action,
    tg_table_name,
    v_id,
    case when tg_op <> 'INSERT' then private.audit_redact(to_jsonb(old)) end,
    case when tg_op <> 'DELETE' then private.audit_redact(to_jsonb(new)) end
  );
  return null;
end;
$$;

revoke all on function private.rotations_audit() from public, anon, authenticated;

create trigger rotation_patterns_audit
  after insert or update or delete on public.rotation_patterns
  for each row execute function private.rotations_audit();
create trigger worker_rotations_audit
  after insert or update or delete on public.worker_rotations
  for each row execute function private.rotations_audit();

-- ---------------------------------------------------------------------------------------------
-- 4. Row-level security, grants and areas
-- ---------------------------------------------------------------------------------------------

alter table public.rotation_patterns enable row level security;
alter table public.worker_rotations enable row level security;

create policy rotation_patterns_select on public.rotation_patterns for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager', 'hr'])
  ));
create policy rotation_patterns_insert on public.rotation_patterns for insert to authenticated
  with check (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager'])
  ));
create policy rotation_patterns_update on public.rotation_patterns for update to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager'])
  ))
  with check (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager'])
  ));

create policy worker_rotations_select on public.worker_rotations for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager', 'hr'])
  ));
create policy worker_rotations_insert on public.worker_rotations for insert to authenticated
  with check (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager'])
  ));
create policy worker_rotations_update on public.worker_rotations for update to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager'])
  ))
  with check (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager'])
  ));
create policy worker_rotations_delete on public.worker_rotations for delete to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager'])
  ));

revoke all on table public.rotation_patterns from anon, authenticated;
revoke all on table public.worker_rotations from anon, authenticated;
grant select on table public.rotation_patterns to authenticated;
grant insert (organisation_id, name, cycle) on table public.rotation_patterns to authenticated;
grant update (archived_at) on table public.rotation_patterns to authenticated;
grant select, delete on table public.worker_rotations to authenticated;
grant insert (
  organisation_id, worker_id, pattern_id, post_id, night_post_id, anchor_date, effective_from,
  effective_to
) on table public.worker_rotations to authenticated;
grant update (effective_to) on table public.worker_rotations to authenticated;

-- Areas (CR.4): patterns are set up in Settings and used on the Roster; a worker's rotation is
-- set on the worker page (People) or the Roster.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('rotation_patterns', '{roster,settings,people}', '{roster,settings}', null, false, null),
  ('worker_rotations', '{roster,people,settings}', '{roster,people}', null, false, null);

do $$
declare
  t text;
begin
  foreach t in array array['rotation_patterns', 'worker_rotations']
  loop
    execute format(
      'create trigger %I after insert on public.%I referencing new table as new_rows '
      'for each statement execute function private.area_write_guard()',
      t || '_area_ins', t);
    execute format(
      'create trigger %I after update on public.%I '
      'referencing old table as old_rows new table as new_rows '
      'for each statement execute function private.area_write_guard()',
      t || '_area_upd', t);
    execute format(
      'create trigger %I after delete on public.%I referencing old table as old_rows '
      'for each statement execute function private.area_write_guard()',
      t || '_area_del', t);
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_ins');
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_upd');
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_del');
  end loop;
end;
$$;

create policy rotation_patterns_area on public.rotation_patterns as restrictive for select
  to authenticated
  using (organisation_id not in (
    select private.hidden_all_area_org_ids(array['roster', 'settings', 'people'])
  ));
create policy worker_rotations_area on public.worker_rotations as restrictive for select
  to authenticated
  using (organisation_id not in (
    select private.hidden_all_area_org_ids(array['roster', 'people', 'settings'])
  ));

-- ---------------------------------------------------------------------------------------------
-- 5. Set and stop a worker's rotation, in one transaction, as the caller (security invoker)
-- ---------------------------------------------------------------------------------------------

-- A new rotation from p_effective_from: a later version that hasn't started is removed, the one
-- in force closes the day before, and the new one is added with no end. Returns its id.
create function public.set_worker_rotation(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_pattern_id uuid,
  p_post_id uuid,
  p_night_post_id uuid,
  p_anchor_date date,
  p_effective_from date
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_today date;
  v_id uuid;
begin
  if p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    raise exception 'Your role can''t change rotations.' using errcode = '42501';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_effective_from is null or p_effective_from <= v_today then
    raise exception 'A rotation starts from tomorrow at the earliest.' using errcode = 'MLRT2';
  end if;
  if p_anchor_date is null then
    raise exception 'Choose the day the cycle starts.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('worker_rotations:' || p_worker_id::text, 0));

  delete from public.worker_rotations r
  where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
    and r.effective_from >= p_effective_from and r.effective_from > v_today;

  update public.worker_rotations r
  set effective_to = p_effective_from - 1
  where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
    and r.effective_from < p_effective_from
    and (r.effective_to is null or r.effective_to >= p_effective_from);

  insert into public.worker_rotations (
    organisation_id, worker_id, pattern_id, post_id, night_post_id, anchor_date, effective_from
  ) values (
    p_organisation_id, p_worker_id, p_pattern_id, p_post_id, p_night_post_id, p_anchor_date,
    p_effective_from
  )
  returning id into v_id;
  return v_id;
end;
$$;

-- No rotation after p_last_day (today at the earliest): versions that hadn't started by then are
-- removed and the one in force closes on that day. Returns how many versions changed.
create function public.stop_worker_rotation(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_last_day date
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_today date;
  v_removed integer;
  v_closed integer;
begin
  if p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    raise exception 'Your role can''t change rotations.' using errcode = '42501';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_last_day is null or p_last_day < v_today then
    raise exception 'A rotation stops from today at the earliest.' using errcode = 'MLRT2';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('worker_rotations:' || p_worker_id::text, 0));

  delete from public.worker_rotations r
  where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
    and r.effective_from > p_last_day and r.effective_from > v_today;
  get diagnostics v_removed = row_count;

  update public.worker_rotations r
  set effective_to = p_last_day
  where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
    and r.effective_from <= p_last_day
    and (r.effective_to is null or r.effective_to > p_last_day);
  get diagnostics v_closed = row_count;

  if v_removed + v_closed = 0 then
    raise exception 'This employee has no rotation to stop after that day.' using errcode = 'MLRT8';
  end if;
  return v_removed + v_closed;
end;
$$;

revoke all on function public.set_worker_rotation(uuid, uuid, uuid, uuid, uuid, date, date)
  from public, anon;
revoke all on function public.stop_worker_rotation(uuid, uuid, date) from public, anon;
grant execute on function public.set_worker_rotation(uuid, uuid, uuid, uuid, uuid, date, date)
  to authenticated;
grant execute on function public.stop_worker_rotation(uuid, uuid, date) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. What a plan needs (roster editors with the Roster shown)
-- ---------------------------------------------------------------------------------------------

-- For the rotations in force at some point from p_from to p_to (at most 42 days, from tomorrow at
-- the earliest), optionally only those whose posts are at p_site_id: the versions with their
-- pattern's cycle; the workers (name, staff ID, start and end dates, no personal numbers); each
-- of their posts' days with the requirement in force (private.post_day_requirement, the rule
-- assign_worker_to_shift checks) and who is assigned there; the workers' own assignments from the
-- day before to the day after (overlaps); and their approved leave. One jsonb, so no row cap
-- applies. The roster checks every row again when it is assigned.
create function private.rotation_plan_context(
  p_organisation_id uuid,
  p_from date,
  p_to date,
  p_site_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_result jsonb;
begin
  perform private.require_roster_role(p_organisation_id);
  perform private.assert_any_area_visible(p_organisation_id, array['roster']);
  v_today := private.org_today(p_organisation_id);
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 41 then
    raise exception 'Choose up to 6 weeks.' using errcode = '22023';
  end if;
  if p_from <= v_today then
    raise exception 'Rotations fill the roster from tomorrow.' using errcode = '22023';
  end if;

  with versions as (
    select r.id, r.worker_id, r.pattern_id, p.name as pattern_name, p.cycle, r.post_id,
      r.night_post_id, r.anchor_date, r.effective_from, r.effective_to
    from public.worker_rotations r
    join public.rotation_patterns p
      on p.organisation_id = r.organisation_id and p.id = r.pattern_id
    where r.organisation_id = p_organisation_id
      and r.effective_from <= p_to
      and (r.effective_to is null or r.effective_to >= p_from)
      and (
        p_site_id is null
        or exists (
          select 1 from public.posts pp
          where pp.organisation_id = r.organisation_id
            and pp.id in (r.post_id, r.night_post_id) and pp.site_id = p_site_id
        )
      )
  ),
  post_ids as (
    select v.post_id as id from versions v
    union
    select v.night_post_id from versions v where v.night_post_id is not null
  ),
  days as (
    select d::date as day from generate_series(p_from, p_to, interval '1 day') d
  ),
  post_days as (
    select q.post_id, q.site_id, q.post_name, d.day, q.starts_at, q.ends_at, q.required_count
    from post_ids pi
    cross join days d
    cross join lateral private.post_day_requirement(p_organisation_id, pi.id, d.day) q
  ),
  worker_ids as (select distinct v.worker_id as id from versions v)
  select jsonb_build_object(
    'today', v_today,
    'versions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', v.id, 'worker_id', v.worker_id, 'pattern_id', v.pattern_id,
        'pattern_name', v.pattern_name, 'cycle', v.cycle, 'post_id', v.post_id,
        'night_post_id', v.night_post_id, 'anchor_date', v.anchor_date,
        'effective_from', v.effective_from, 'effective_to', v.effective_to
      ) order by v.worker_id, v.effective_from)
      from versions v
    ), '[]'::jsonb),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', w.id, 'first_name', w.first_name, 'last_name', w.last_name,
        'staff_id', w.staff_id, 'start_date', w.start_date, 'end_date', w.end_date,
        'ended', w.status = 'ended'
      ) order by w.last_name, w.first_name, w.id)
      from public.workers w
      where w.organisation_id = p_organisation_id and w.id in (select id from worker_ids)
    ), '[]'::jsonb),
    'posts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'site_id', p.site_id, 'site_name', s.name
      ) order by s.name, p.name, p.id)
      from public.posts p
      join public.sites s on s.organisation_id = p.organisation_id and s.id = p.site_id
      where p.organisation_id = p_organisation_id and p.id in (select id from post_ids)
    ), '[]'::jsonb),
    'post_days', coalesce((
      select jsonb_agg(jsonb_build_object(
        'post_id', pd.post_id, 'site_id', pd.site_id, 'date', pd.day,
        'starts_at', pd.starts_at, 'ends_at', pd.ends_at, 'required', pd.required_count,
        'assigned', coalesce((
          select jsonb_agg(a.worker_id order by a.worker_id)
          from public.shifts sh
          join public.shift_assignments a
            on a.organisation_id = sh.organisation_id and a.shift_id = sh.id
            and a.status = 'assigned'
          where sh.organisation_id = p_organisation_id and sh.post_id = pd.post_id
            and sh.shift_date = pd.day
        ), '[]'::jsonb)
      ) order by pd.day, pd.post_id)
      from post_days pd
    ), '[]'::jsonb),
    'booked', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker_id', a.worker_id, 'date', a.shift_date, 'starts_at', a.starts_at,
        'ends_at', a.ends_at, 'post_id', sh.post_id
      ) order by a.worker_id, a.starts_at)
      from public.shift_assignments a
      join public.shifts sh on sh.organisation_id = a.organisation_id and sh.id = a.shift_id
      where a.organisation_id = p_organisation_id and a.status = 'assigned'
        and a.worker_id in (select id from worker_ids)
        and a.shift_date between p_from - 1 and p_to + 1
    ), '[]'::jsonb),
    'leave', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker_id', q.worker_id, 'start_date', q.start_date, 'end_date', q.end_date
      ) order by q.worker_id, q.start_date)
      from public.leave_requests q
      where q.organisation_id = p_organisation_id and q.status = 'approved'
        and q.worker_id in (select id from worker_ids)
        and q.start_date <= p_to and q.end_date >= p_from
    ), '[]'::jsonb)
  )
  into v_result;
  return v_result;
end;
$$;

revoke all on function private.rotation_plan_context(uuid, date, date, uuid) from public, anon;
grant execute on function private.rotation_plan_context(uuid, date, date, uuid) to authenticated;

-- The callable name, as the caller (definers live in private).
create function public.rotation_plan_context(
  p_organisation_id uuid,
  p_from date,
  p_to date,
  p_site_id uuid default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.rotation_plan_context(p_organisation_id, p_from, p_to, p_site_id)
$$;

revoke all on function public.rotation_plan_context(uuid, date, date, uuid) from public, anon;
grant execute on function public.rotation_plan_context(uuid, date, date, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. Payroll: unapproved days off on a rotation (owner decision 13; confirm with an adviser)
-- ---------------------------------------------------------------------------------------------

-- Per worker with a rotation in force at some point of the pay period starting p_period_start:
-- `ranges`, the rotation's days inside the period; `absent_dates`, rostered client days inside
-- them where every timesheet line the worker has that day (any shift, an office or no shift) is
-- approved and none has minutes; `open_dates`, such days not worked with a line still pending,
-- disputed or rejected (not deducted; the run's open-day warning covers them). Office days never
-- count (slice HO.2). The engine applies the rest: monthly pay only, a working day of the calendar
-- with an assigned shift, inside the employment, not a public holiday and not approved leave.
-- A day another standing payslip (not of p_run_id) already deducted is left out, so it is
-- deducted once. Each range names its rotation version (`rotation_id`), the deduction's source.
-- Only what a payroll reader may read (owner, HR, finance with Payroll shown).
create function private.payroll_rotation_days(
  p_organisation_id uuid,
  p_period_start date,
  p_worker_ids uuid[] default null,
  p_run_id uuid default null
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
  v_clause boolean;
  v_result jsonb;
begin
  perform private.require_payroll_reader(p_organisation_id);
  if p_period_start is null then
    raise exception 'Choose the pay period.' using errcode = '22023';
  end if;
  if p_worker_ids is not null and cardinality(p_worker_ids) > 2000 then
    raise exception 'Ask for 2000 workers or fewer at a time.' using errcode = '22023';
  end if;
  select p.period_start, p.period_end into v_start, v_end
  from private.payroll_period_for(p_organisation_id, p_period_start) p;
  if v_start is null or v_start <> p_period_start then
    raise exception 'That isn''t the start of a pay period.' using errcode = '22023';
  end if;
  -- The employment lawyer (4 Dec 2026): lawful only with a contract or handbook clause. The
  -- company's statement in force on the cycle's first day decides the whole cycle.
  v_clause := private.rotation_clause_on(p_organisation_id, v_start);

  with ranges as (
    select r.id as rotation_id, r.worker_id, greatest(r.effective_from, v_start) as from_date,
      least(coalesce(r.effective_to, v_end), v_end) as to_date
    from public.worker_rotations r
    where r.organisation_id = p_organisation_id
      and (p_worker_ids is null or r.worker_id = any (p_worker_ids))
      and r.effective_from <= v_end
      and (r.effective_to is null or r.effective_to >= v_start)
  ),
  -- The days that can count: a line of a client shift inside the rotation's days.
  candidates as (
    select distinct l.worker_id, l.work_date
    from public.timesheet_lines l
    join public.shift_assignments a
      on a.organisation_id = l.organisation_id and a.id = l.shift_assignment_id
    join public.sites s on s.organisation_id = a.organisation_id and s.id = a.site_id
    where l.organisation_id = p_organisation_id
      and l.worker_id in (select g.worker_id from ranges g)
      and l.work_date between v_start and v_end
      and s.kind = 'client'
      and exists (
        select 1 from ranges g
        where g.worker_id = l.worker_id and l.work_date between g.from_date and g.to_date
      )
  ),
  -- Each candidate day judged on every line the worker has that day (any shift, office or none):
  -- worked when any line is approved with minutes; open while any line is pending, disputed or
  -- rejected (a rejected day waits for a correction, it is not a day off); an unapproved day off
  -- only when every line is approved and none has minutes (a no-show, or a day approved at 0).
  day_lines as (
    select c.worker_id, c.work_date,
      bool_or(l.status in ('pending', 'disputed', 'rejected')) as open,
      bool_or(l.status = 'approved' and l.worked_minutes + l.ot_minutes > 0) as worked,
      bool_and(l.status = 'approved') as decided
    from candidates c
    join public.timesheet_lines l
      on l.organisation_id = p_organisation_id and l.worker_id = c.worker_id
      and l.work_date = c.work_date
    group by c.worker_id, c.work_date
  ),
  -- Days a posted run (approved or released, not this one) deducted, in the last 400 days: an
  -- arrears day paid on one is flagged (review L-a), as is leave still waiting over one (L-b).
  deducted as (
    select distinct s.worker_id, d::date as work_date
    from public.payslip_sources s
    join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
    cross join lateral generate_series(s.from_date, s.to_date, interval '1 day') d
    where s.organisation_id = p_organisation_id
      and s.source_kind = 'rotation_day' and s.stands
      and r.status in ('approved', 'released')
      and (p_run_id is null or s.run_id <> p_run_id)
      and (p_worker_ids is null or s.worker_id = any (p_worker_ids))
      and s.to_date >= v_end - 400 and s.from_date <= v_end
  ),
  people as (
    select g.worker_id from ranges g
    union
    select d.worker_id from deducted d
  )
  select jsonb_build_object(
    'version', 1,
    'period', jsonb_build_object('start', v_start, 'end', v_end),
    'clause_confirmed', v_clause,
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker_id', w.worker_id,
        'ranges', coalesce((
          select jsonb_agg(jsonb_build_object(
              'rotation_id', g.rotation_id, 'from', g.from_date, 'to', g.to_date
            ) order by g.from_date)
          from ranges g where g.worker_id = w.worker_id
        ), '[]'::jsonb),
        'deducted_dates', coalesce((
          select jsonb_agg(d.work_date order by d.work_date)
          from deducted d where d.worker_id = w.worker_id
        ), '[]'::jsonb),
        'leave_refused_dates', coalesce((
          select jsonb_agg(d.work_date order by d.work_date)
          from deducted d
          where d.worker_id = w.worker_id and exists (
            select 1 from public.leave_requests q
            where q.organisation_id = p_organisation_id and q.worker_id = d.worker_id
              and q.status in ('pending_line_manager', 'pending_hr')
              and d.work_date between q.start_date and q.end_date
          )
        ), '[]'::jsonb),
        'absent_dates', coalesce((
          select jsonb_agg(d.work_date order by d.work_date)
          from day_lines d
          where d.worker_id = w.worker_id and d.decided and not d.worked
            and not private.on_office_day(p_organisation_id, d.worker_id, d.work_date)
            -- Deducted once (review H1): a day another standing payslip deducted stays out.
            and not exists (
              select 1 from public.payslip_sources s
              where s.organisation_id = p_organisation_id and s.worker_id = d.worker_id
                and s.source_kind = 'rotation_day' and s.stands
                and d.work_date between s.from_date and s.to_date
                and (p_run_id is null or s.run_id <> p_run_id)
            )
        ), '[]'::jsonb),
        'open_dates', coalesce((
          select jsonb_agg(d.work_date order by d.work_date)
          from day_lines d
          where d.worker_id = w.worker_id and d.open and not d.worked
            and not private.on_office_day(p_organisation_id, d.worker_id, d.work_date)
        ), '[]'::jsonb)
      ) order by w.worker_id)
      from people w
    ), '[]'::jsonb)
  )
  into v_result;
  return v_result;
end;
$$;

revoke all on function private.payroll_rotation_days(uuid, date, uuid[], uuid) from public, anon;
grant execute on function private.payroll_rotation_days(uuid, date, uuid[], uuid)
  to authenticated, service_role;

-- The callable name, as the caller (definers live in private).
create function public.payroll_rotation_days(
  p_organisation_id uuid,
  p_period_start date,
  p_worker_ids uuid[] default null,
  p_run_id uuid default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.payroll_rotation_days(p_organisation_id, p_period_start, p_worker_ids, p_run_id)
$$;

revoke all on function public.payroll_rotation_days(uuid, date, uuid[], uuid) from public, anon;
grant execute on function public.payroll_rotation_days(uuid, date, uuid[], uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 8. The run's new warning: each worker's rotation days deducted, with their dates
-- ---------------------------------------------------------------------------------------------

-- Its latest definition (20261122280000_payroll_fixup2.sql) plus `rotation_days_deducted`.
create or replace function private.payroll_anomaly_severity(p_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_code in (
      'no_pay_rate', 'no_rostered_days', 'no_tax_state', 'calculation_failed',
      'previous_not_posted'
    ) then 'blocking'
    when p_code in (
      'roster_pattern_unknown', 'leave_pay_missing', 'open_timesheet_days', 'no_show_days',
      'bank_missing', 'bank_in_hold', 'bank_not_checked', 'bank_unreadable', 'bank_shared',
      'bank_shared_unchecked', 'first_pay', 'final_pay', 'net_change', 'deduction_cut',
      'no_pension_details', 'recurring_not_carried', 'on_off_cycle_run',
      'leave_correction_pending', 'carry_settled_later', 'refund_uncollected_carry',
      'deduction_capped', 'paye_overwithheld', 'nhf_not_deducted', 'rent_relief_unverified',
      'paye_not_withheld', 'recovery_carried',
      -- Slice 5.10 (money review round 2, M2 and M3).
      'no_opening_balance', 'leaver_carry_unrecoverable',
      -- Slice L2.19 (owner decision 13): a rotation worker's unapproved days off, deducted, or
      -- not deducted without the contract clause; an arrears day worked on a deducted day; leave
      -- waiting over a deducted day.
      'rotation_days_deducted', 'rotation_days_not_deducted', 'rotation_day_worked_later',
      'rotation_leave_refused'
    ) then 'warning'
  end
$$;

revoke all on function private.payroll_anomaly_severity(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 9. Each deducted day is a payslip source (review H1): paid once, and leave can't land on it
-- ---------------------------------------------------------------------------------------------

-- `rotation_day`: one unapproved day off on the rotation (source_id the rotation version, from
-- and to that day). The 5.2 exclusion constraint keeps a day deducted once while it stands.
alter table public.payslip_sources drop constraint payslip_sources_kind_value;
alter table public.payslip_sources
  add constraint payslip_sources_kind_value check (
    source_kind in (
      'timesheet_line', 'leave_request', 'pay_rate', 'adjustment', 'leave_refund', 'rotation_day'
    )
  );

-- BEFORE INSERT OR UPDATE on leave_requests: leave never becomes approved over a day a posted
-- payslip (an approved or released run) deducted as an unapproved day off on the rotation. Paid
-- leave would leave the deduction unrefunded and unpaid leave would deduct the day twice (as
-- 5.7c's arrears), so the day is settled with a payroll adjustment instead (review H1, the
-- fallback the review allows; a refund path is a later slice).
create function private.leave_requests_rotation_deducted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'approved'
    and (
      tg_op = 'INSERT'
      or (old.status, old.start_date, old.end_date, old.worker_id)
        is distinct from ('approved', new.start_date, new.end_date, new.worker_id)
    )
    and exists (
      select 1
      from public.payslip_sources s
      join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
      where s.organisation_id = new.organisation_id
        and s.worker_id = new.worker_id
        and s.source_kind = 'rotation_day'
        and s.stands
        and r.status in ('approved', 'released')
        and daterange(s.from_date, s.to_date, '[]') && daterange(new.start_date, new.end_date, '[]')
    ) then
    raise exception 'A posted payroll run deducted a day of this leave as an unapproved day off on the rotation. Keep the leave off that day, and settle it with a payroll adjustment in the next run.'
      using errcode = 'MLTA5';
  end if;
  return new;
end;
$$;

revoke all on function private.leave_requests_rotation_deducted() from public, anon, authenticated;

create trigger leave_requests_rotation_deducted before insert or update on public.leave_requests
  for each row execute function private.leave_requests_rotation_deducted();
alter table public.leave_requests enable always trigger leave_requests_rotation_deducted;

-- ---------------------------------------------------------------------------------------------
-- 10. Saving results: the rotation_day source
-- ---------------------------------------------------------------------------------------------

-- Its latest definition (20261204180100_membership_packs.sql), copied exactly except for the
-- `rotation_day` branch marked "Slice L2.19". The grants stand.
CREATE OR REPLACE FUNCTION private.save_payroll_results(p_organisation_id uuid, p_run_id uuid, p_actor uuid, p_results jsonb, p_inputs_sha256 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_run public.payroll_runs%rowtype;
  v_slip jsonb;
  v_line jsonb;
  v_src jsonb;
  v_anomaly jsonb;
  v_slip_id uuid;
  v_worker uuid;
  v_pos integer;
  v_kind text;
  v_code text;
  v_amount bigint;
  v_from date;
  v_to date;
  v_src_id uuid;
  v_src_kind text;
  v_amounts jsonb;
  v_gross bigint; v_paye bigint; v_pee bigint; v_nhf bigint; v_other bigint; v_net bigint;
  v_carried bigint; v_per bigint; v_nsitf bigint; v_itf bigint; v_cost bigint;
  v_sum_earn bigint; v_sum_paye bigint; v_sum_pee bigint; v_sum_nhf bigint; v_sum_ded bigint;
  v_sum_per bigint; v_sum_nsitf bigint; v_sum_itf bigint;
  v_old_acks jsonb;
  v_before jsonb;
  v_totals record;
  v_anomaly_count integer := 0;
  v_ack_by uuid;
  v_ack_at timestamptz;
  v_detail jsonb;
  v_text text;
  v_slip_count integer := 0;
  v_sources jsonb;
  v_key text;
  v_severity text;
  v_adj public.payroll_adjustments%rowtype;
  -- Slice 5.7c: a leave refund pays back exactly what the leave deduction took.
  v_refund bigint;
  v_owed bigint;
  v_mismatch boolean;
  -- Slice 5.10 (L3): this run's clawbacks so far per corrected payslip.
  v_clawed jsonb := '{}'::jsonb;
  v_corrected uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server saves payroll results.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_run_id is null or p_actor is null then
    raise exception 'Name the company, the run and who recalculated it.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
      and m.packs && array['owner', 'hr']::public.membership_role[]
  ) then
    raise exception 'Only an owner or HR can recalculate payroll.' using errcode = '42501';
  end if;
  if p_inputs_sha256 is null or p_inputs_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'The inputs hash isn''t a SHA-256.' using errcode = 'MLPR6';
  end if;
  if p_results is null or jsonb_typeof(p_results) <> 'object'
    or jsonb_typeof(p_results -> 'payslips') <> 'array'
    or jsonb_typeof(p_results -> 'anomalies') <> 'array'
    or jsonb_typeof(p_results -> 'totals') <> 'object'
    or jsonb_typeof(p_results -> 'itf_applies') <> 'boolean' then
    raise exception 'The results aren''t in the expected shape.' using errcode = 'MLPR6';
  end if;
  if jsonb_array_length(p_results -> 'payslips') > 5000
    or jsonb_array_length(p_results -> 'anomalies') > 20000 then
    raise exception 'The results are too large.' using errcode = 'MLPR6';
  end if;

  v_run := private.payroll_lock_run(p_organisation_id, p_run_id);
  if v_run.status <> 'draft' then
    raise exception 'Only a draft run is recalculated.' using errcode = 'MLPRD';
  end if;
  perform set_config('metalira.audit_channel', 'web', true);
  -- Slice 5.10 (money review round 2, L3): one run at a time per corrected payslip, in uuid
  -- order, so two runs saving clawbacks of the same payslip can't both use the same room.
  for v_corrected in
    select distinct a.corrects_payslip_id from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
      and a.kind = 'deduction' and a.corrects_payslip_id is not null
    order by a.corrects_payslip_id
  loop
    perform pg_advisory_xact_lock(hashtextextended('payroll_clawback:' || v_corrected::text, 0));
  end loop;

  v_before := jsonb_build_object(
    'gross_kobo', v_run.gross_kobo::text, 'net_kobo', v_run.net_kobo::text,
    'worker_count', v_run.worker_count, 'inputs_sha256', v_run.inputs_sha256
  );

  -- Acknowledged warnings, to carry over to identical anomalies.
  select coalesce(jsonb_agg(jsonb_build_object(
    'worker_id', a.worker_id, 'code', a.code, 'detail', a.detail,
    'by', a.acknowledged_by, 'at', a.acknowledged_at
  )), '[]'::jsonb) into v_old_acks
  from public.payroll_anomalies a
  where a.organisation_id = p_organisation_id and a.run_id = p_run_id
    and a.acknowledged_at is not null;

  delete from public.payroll_anomalies a
  where a.organisation_id = p_organisation_id and a.run_id = p_run_id;
  delete from public.payslips s
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id;

  for v_slip in select e from jsonb_array_elements(p_results -> 'payslips') e loop
    if jsonb_typeof(v_slip) <> 'object' or jsonb_typeof(v_slip -> 'lines') <> 'array'
      or jsonb_typeof(v_slip -> 'days') <> 'object'
      or jsonb_typeof(v_slip -> 'pay_rate_ids') <> 'array' then
      raise exception 'A payslip isn''t in the expected shape.' using errcode = 'MLPR6';
    end if;
    begin
      v_worker := (v_slip ->> 'worker_id')::uuid;
    exception when others then
      raise exception 'A payslip names no worker.' using errcode = 'MLPR6';
    end;
    if v_worker is null or not exists (
      select 1 from public.workers w
      where w.organisation_id = p_organisation_id and w.id = v_worker
    ) then
      raise exception 'A payslip names a worker outside the company.' using errcode = 'MLPR6';
    end if;

    v_gross := private.payroll_kobo(v_slip -> 'gross_kobo', false, 'gross pay');
    v_paye := private.payroll_kobo(v_slip -> 'paye_kobo', false, 'PAYE');
    v_pee := private.payroll_kobo(v_slip -> 'pension_employee_kobo', false, 'employee pension');
    v_nhf := private.payroll_kobo(v_slip -> 'nhf_kobo', false, 'NHF');
    v_other := private.payroll_kobo(v_slip -> 'other_deductions_kobo', false, 'other deductions');
    v_net := private.payroll_kobo(v_slip -> 'net_kobo', false, 'net pay');
    v_carried := private.payroll_kobo(v_slip -> 'carried_forward_kobo', false, 'the carried deduction');
    v_per := private.payroll_kobo(v_slip -> 'pension_employer_kobo', false, 'employer pension');
    v_nsitf := private.payroll_kobo(v_slip -> 'nsitf_kobo', false, 'NSITF');
    v_itf := private.payroll_kobo(v_slip -> 'itf_kobo', false, 'ITF');
    v_cost := private.payroll_kobo(v_slip -> 'employer_cost_kobo', false, 'employer cost');

    if v_net <> v_gross - v_paye - v_pee - v_nhf - v_other then
      raise exception 'A payslip''s net pay isn''t gross less its deductions.' using errcode = 'MLPR6';
    end if;
    if v_cost <> v_gross + v_per + v_nsitf + v_itf then
      raise exception 'A payslip''s employer cost isn''t gross plus employer pension and levies.'
        using errcode = 'MLPR6';
    end if;
    if not (v_slip ->> 'employment_type') in ('permanent', 'contract', 'casual', 'daily') then
      raise exception 'A payslip has no employment type.' using errcode = 'MLPR6';
    end if;
    begin
      if exists (
        select 1 from jsonb_array_elements_text(v_slip -> 'pay_rate_ids') x
        where not exists (
          select 1 from public.pay_rates r
          where r.organisation_id = p_organisation_id and r.worker_id = v_worker
            and r.id = x::uuid
        )
      ) then
        raise exception 'A payslip names a pay rate that isn''t this worker''s.' using errcode = 'MLPR6';
      end if;
    exception when invalid_text_representation then
      raise exception 'A payslip names a pay rate that isn''t an id.' using errcode = 'MLPR6';
    end;

    begin
      insert into public.payslips (
        organisation_id, run_id, worker_id, gross_kobo, paye_kobo, pension_employee_kobo,
        pension_employer_kobo, nhf_kobo, other_deductions_kobo, net_kobo, carried_forward_kobo,
        nsitf_kobo, itf_kobo, employer_cost_kobo, rule_set_id, pay_rate_ids, employment_type,
        tax_state, pfa_name, cycle_days, rostered_days, employed_rostered_days,
        leave_deducted_days, trace, trace_version
      )
      values (
        p_organisation_id, p_run_id, v_worker, v_gross, v_paye, v_pee, v_per, v_nhf, v_other,
        v_net, v_carried, v_nsitf, v_itf, v_cost, v_run.rule_set_id,
        (select coalesce(array_agg(x::uuid), '{}') from jsonb_array_elements_text(v_slip -> 'pay_rate_ids') x),
        v_slip ->> 'employment_type',
        nullif(btrim(v_slip ->> 'tax_state'), ''),
        nullif(btrim(v_slip ->> 'pfa_name'), ''),
        (v_slip -> 'days' ->> 'cycle')::integer,
        (v_slip -> 'days' ->> 'rostered')::integer,
        (v_slip -> 'days' ->> 'employed_rostered')::integer,
        (v_slip -> 'days' ->> 'leave_deducted')::integer,
        v_slip -> 'trace',
        (v_slip -> 'trace' ->> 'trace_version')::integer
      )
      returning id into v_slip_id;
    exception
      when unique_violation then
        raise exception 'A worker has two payslips in the results.' using errcode = 'MLPR6';
      when check_violation or not_null_violation or invalid_text_representation
        or numeric_value_out_of_range or foreign_key_violation then
        raise exception 'A payslip breaks a payroll rule (%).', sqlerrm using errcode = 'MLPR6';
    end;
    v_slip_count := v_slip_count + 1;

    v_sum_earn := 0; v_sum_paye := 0; v_sum_pee := 0; v_sum_nhf := 0; v_sum_ded := 0;
    v_sum_per := 0; v_sum_nsitf := 0; v_sum_itf := 0;
    v_pos := 0;
    v_sources := '{}'::jsonb;
    for v_line in select e from jsonb_array_elements(v_slip -> 'lines') e loop
      v_pos := v_pos + 1;
      v_code := v_line ->> 'code';
      v_kind := v_line ->> 'kind';
      -- Slice 5.9a: a pre-tax clawback is negative, as a leave deduction.
      v_amount := private.payroll_kobo(
        v_line -> 'amount_kobo', v_code in ('leave_deduction', 'clawback'), 'a line''s amount'
      );
      if jsonb_typeof(v_line -> 'pensionable') <> 'boolean'
        or jsonb_typeof(v_line -> 'taxable') <> 'boolean'
        or jsonb_typeof(v_line -> 'sources') <> 'array' then
        raise exception 'A payslip line isn''t in the expected shape.' using errcode = 'MLPR6';
      end if;
      begin
        -- Slice 5.9a: an earning line's regular flag (NSITF's base), as the engine decided it.
        insert into public.payslip_lines (
          organisation_id, payslip_id, run_id, position, code, kind, label, amount_kobo,
          pensionable, taxable, regular
        )
        values (
          p_organisation_id, v_slip_id, p_run_id, v_pos, v_code, v_kind, v_line ->> 'label',
          v_amount, (v_line ->> 'pensionable')::boolean, (v_line ->> 'taxable')::boolean,
          case when v_kind = 'earning' and jsonb_typeof(v_line -> 'regular') = 'boolean'
            then (v_line ->> 'regular')::boolean end
        );
      exception
        when check_violation or not_null_violation then
          raise exception 'A payslip line breaks a payroll rule (%).', sqlerrm using errcode = 'MLPR6';
      end;
      case
        when v_kind = 'earning' then v_sum_earn := v_sum_earn + v_amount;
        when v_code = 'paye' then v_sum_paye := v_sum_paye + v_amount;
        when v_code = 'pension_employee' then v_sum_pee := v_sum_pee + v_amount;
        when v_code = 'nhf' then v_sum_nhf := v_sum_nhf + v_amount;
        when v_kind = 'deduction' then v_sum_ded := v_sum_ded + v_amount;
        when v_code = 'pension_employer' then v_sum_per := v_sum_per + v_amount;
        when v_code = 'nsitf' then v_sum_nsitf := v_sum_nsitf + v_amount;
        when v_code = 'itf' then v_sum_itf := v_sum_itf + v_amount;
      end case;

      -- Slice 5.9a: a clawback line pays exactly one adjustment too.
      if v_code in ('adjustment_earning', 'deduction', 'clawback') and not (
        jsonb_array_length(v_line -> 'sources') = 1
        and v_line -> 'sources' -> 0 ->> 'kind' = 'adjustment'
      ) then
        raise exception 'An adjustment line pays exactly one adjustment.' using errcode = 'MLPR6';
      end if;
      -- Slice 5.7c: a leave refund line pays exactly one refund, and only refund lines pay one.
      if v_code = 'leave_refund' and not (
        jsonb_array_length(v_line -> 'sources') = 1
        and v_line -> 'sources' -> 0 ->> 'kind' = 'leave_refund'
      ) then
        raise exception 'A leave refund line pays exactly one refund.' using errcode = 'MLPR6';
      end if;
      if v_code <> 'leave_refund' and exists (
        select 1 from jsonb_array_elements(v_line -> 'sources') x where x ->> 'kind' = 'leave_refund'
      ) then
        raise exception 'Only a leave refund line pays a refund.' using errcode = 'MLPR6';
      end if;
      for v_src in select e from jsonb_array_elements(v_line -> 'sources') e loop
        v_src_kind := v_src ->> 'kind';
        begin
          v_src_id := (v_src ->> 'id')::uuid;
          v_from := (v_src ->> 'from')::date;
          v_to := (v_src ->> 'to')::date;
        exception when others then
          raise exception 'A payslip source isn''t in the expected shape.' using errcode = 'MLPR6';
        end;
        if v_src_id is null or v_from is null or v_to is null or v_to < v_from then
          raise exception 'A payslip source isn''t in the expected shape.' using errcode = 'MLPR6';
        end if;
        if not (case v_src_kind
          when 'timesheet_line' then v_from = v_to and exists (
            select 1 from public.timesheet_lines l
            where l.organisation_id = p_organisation_id and l.id = v_src_id
              and l.worker_id = v_worker and l.status = 'approved' and l.work_date = v_from
          )
          when 'leave_request' then exists (
            select 1 from public.leave_requests q
            where q.organisation_id = p_organisation_id and q.id = v_src_id
              and q.worker_id = v_worker and q.status = 'approved'
              and q.start_date <= v_from and q.end_date >= v_to
          )
          when 'pay_rate' then exists (
            select 1 from public.pay_rates r
            where r.organisation_id = p_organisation_id and r.id = v_src_id
              and r.worker_id = v_worker
              and r.effective_from <= v_from and (r.effective_to is null or r.effective_to >= v_to)
          )
          when 'adjustment' then exists (
            select 1 from public.payroll_adjustments a
            where a.organisation_id = p_organisation_id and a.id = v_src_id
              and a.run_id = p_run_id and a.worker_id = v_worker
          ) and v_from = v_run.period_start and v_to = v_run.period_end
          -- Slice 5.7c: leave cancelled after a posted payslip deducted these days; the refund
          -- names the deduction's exact days.
          when 'leave_refund' then exists (
            select 1 from public.leave_requests q
            where q.organisation_id = p_organisation_id and q.id = v_src_id
              and q.worker_id = v_worker and q.status = 'cancelled'
          ) and exists (
            select 1
            from public.payslip_sources o
            join public.payroll_runs orun
              on orun.organisation_id = o.organisation_id and orun.id = o.run_id
            where o.organisation_id = p_organisation_id and o.source_kind = 'leave_request'
              and o.source_id = v_src_id and o.worker_id = v_worker and o.stands
              and o.run_id <> p_run_id and orun.status in ('approved', 'released')
              and orun.kind = 'regular'
              and o.from_date = v_from and o.to_date = v_to
          )
          -- Slice L2.19 (review H1): a rotation's unapproved day off, deducted once: one day of
          -- the worker's own rotation version, on a leave deduction line only.
          -- Review L-c: a day of the run's own period, on a regular, final-pay or missed-worker
          -- run (a correction or one-off run never deducts one).
          when 'rotation_day' then v_code = 'leave_deduction' and v_from = v_to
            and v_from between v_run.period_start and v_run.period_end
            and (v_run.kind = 'regular'
              or (v_run.kind = 'off_cycle' and v_run.off_cycle_reason in ('final_pay', 'missed_worker')))
            and exists (
            select 1 from public.worker_rotations w
            where w.organisation_id = p_organisation_id and w.id = v_src_id
              and w.worker_id = v_worker and w.effective_from <= v_from
              and (w.effective_to is null or w.effective_to >= v_to)
          )
          else false
        end) then
          raise exception 'A payslip pays a source that isn''t this worker''s to pay (%).', v_src_kind
            using errcode = 'MLPR6';
        end if;
        if v_src_kind = 'adjustment' then
          select a.* into v_adj from public.payroll_adjustments a
          where a.organisation_id = p_organisation_id and a.id = v_src_id;
          if not (
            (v_code = 'adjustment_earning' and v_adj.kind = 'earning' and v_amount = v_adj.amount_kobo
              -- Slice 5.10 (L4): regular pay only when HR marked the allowance regular.
              and coalesce((v_line ->> 'regular')::boolean, false) = v_adj.regular)
            or (v_code = 'deduction' and v_adj.kind = 'deduction' and v_amount <= v_adj.amount_kobo)
            -- Slice 5.9a: a deduction correcting an earning of a payslip in the same tax year as
            -- this run, recovered before tax up to what that payslip's taxable earnings paid (the
            -- rest carried after tax: money review M2, M6; security review L1), with the
            -- correction's pensionable flag (add_payroll_correction checks it against the
            -- corrected payslip's pensionable pay).
            or (v_code = 'clawback' and v_adj.kind = 'deduction'
              and v_adj.corrects_payslip_id is not null
              and v_amount <= 0
              and -v_amount <= least(v_adj.amount_kobo, greatest(coalesce((
                select sum(cl.amount_kobo)
                from public.payslip_lines cl
                where cl.organisation_id = p_organisation_id
                  and cl.payslip_id = v_adj.corrects_payslip_id
                  and cl.kind = 'earning' and cl.taxable
              ), 0)
                -- Slice 5.10 (money review round 2, L3): less what earlier corrections of the
                -- same payslip clawed back before tax on other runs whose payslips stand.
                - private.payroll_clawed_back_kobo(
                  p_organisation_id, v_adj.corrects_payslip_id, p_run_id
                )
                -- and less this run's earlier clawbacks of it.
                - coalesce((v_clawed ->> v_adj.corrects_payslip_id::text)::bigint, 0), 0))
              and exists (
                select 1
                from public.payslips cs
                join public.payroll_runs cr
                  on cr.organisation_id = cs.organisation_id and cr.id = cs.run_id
                where cs.organisation_id = p_organisation_id and cs.id = v_adj.corrects_payslip_id
                  and extract(year from cr.pay_date) = extract(year from v_run.pay_date)
              )
              and (v_line ->> 'pensionable')::boolean = v_adj.pensionable
              and (v_line ->> 'taxable')::boolean)
          ) then
            raise exception 'A payslip line doesn''t pay its adjustment''s amount.' using errcode = 'MLPR6';
          end if;
          if v_code = 'clawback' then
            v_clawed := jsonb_set(
              v_clawed, array[v_adj.corrects_payslip_id::text],
              to_jsonb(coalesce((v_clawed ->> v_adj.corrects_payslip_id::text)::bigint, 0) - v_amount)
            );
          end if;
        end if;
        -- Slice 5.7c (money review H1): keyed by kind, id and days, so one leave request can back
        -- this period's leave and an earlier period's arrears on one payslip.
        v_key := v_src_kind || ':' || v_src_id::text || ':' || v_from::text || ':' || v_to::text;
        if v_src_kind = 'adjustment' and v_sources ? v_key then
          raise exception 'An adjustment is paid on two lines.' using errcode = 'MLPR6';
        end if;
        if v_sources ? v_key then
          v_sources := jsonb_set(
            v_sources, array[v_key],
            (v_sources -> v_key)
              || jsonb_build_object(
                'positions', (v_sources -> v_key -> 'positions') || to_jsonb(v_pos),
                'off_day', (v_sources -> v_key ->> 'off_day')::boolean
                  or coalesce((v_src ->> 'off_day')::boolean, false)
              )
          );
        else
          v_sources := v_sources || jsonb_build_object(v_key, jsonb_build_object(
            'kind', v_src_kind, 'id', v_src_id, 'from', v_from, 'to', v_to,
            'off_day', coalesce((v_src ->> 'off_day')::boolean, false),
            'positions', jsonb_build_array(v_pos)
          ));
        end if;
      end loop;
    end loop;

    -- One row per source per payslip, naming every line it backs.
    for v_src in select e.value from jsonb_each(v_sources) e loop
      -- Slice 5.7c: a refund is exactly what the deduction took, never more.
      if v_src ->> 'kind' = 'leave_refund' then
        -- Line by line (money review L3): the refund's lines, in order, pay back the posted lines
        -- in order; a leave deduction's earning line with its own taxable and pensionable flags, an
        -- after-tax leave arrears line outside tax and pension.
        with mine as (
          select l.amount_kobo, l.taxable, l.pensionable,
            row_number() over (order by l.position) as n
          from public.payslip_lines l
          where l.organisation_id = p_organisation_id and l.payslip_id = v_slip_id
            and l.position in (select x::integer from jsonb_array_elements_text(v_src -> 'positions') x)
        ),
        -- Slice 5.9a: a pre-tax leave deduction cut to fit (money review M2) carried its rest after
        -- tax; its refund pays that rest back after tax, after the pre-tax lines, so the worker
        -- nets ₦0 for the cancelled days (5.7c's case D under NTA 2025 v2).
        posted as (
          select ol.*
          from public.payslip_sources o
          join public.payroll_runs orun
            on orun.organisation_id = o.organisation_id and orun.id = o.run_id
          join public.payslip_lines ol
            on ol.organisation_id = o.organisation_id and ol.payslip_id = o.payslip_id
              and ol.position = any (o.line_positions)
              and ol.code in ('leave_deduction', 'leave_arrears')
          where o.organisation_id = p_organisation_id and o.source_kind = 'leave_request'
            and o.source_id = (v_src ->> 'id')::uuid and o.worker_id = v_worker and o.stands
            and o.run_id <> p_run_id and orun.status in ('approved', 'released')
            and orun.kind = 'regular'
            and o.from_date = (v_src ->> 'from')::date and o.to_date = (v_src ->> 'to')::date
        ),
        expected as (
          select 0 as grp, p.position,
            case
              when p.code = 'leave_arrears'
                then coalesce(
                  private.leave_arrears_wanted(p.organisation_id, p.payslip_id, p.label),
                  p.amount_kobo
                )
              else -p.amount_kobo
            end as amount_kobo,
            case when p.code = 'leave_arrears' then false else p.taxable end as taxable,
            case when p.code = 'leave_arrears' then false else p.pensionable end as pensionable
          from posted p
          union all
          select 1 as grp, p.position,
            private.recovery_carried_kobo(p.organisation_id, p.payslip_id, p.label),
            false, false
          from posted p
          where p.code = 'leave_deduction'
        ),
        theirs as (
          select e.amount_kobo, e.taxable, e.pensionable,
            row_number() over (order by e.grp, e.position) as n
          from expected e
          where e.amount_kobo > 0
        )
        -- One statement: the CTEs above are visible to it alone.
        select coalesce((select sum(amount_kobo) from mine), 0),
               coalesce((select sum(amount_kobo) from theirs), 0),
               exists (
                 select 1 from mine m full join theirs t on t.n = m.n
                 where m.n is null or t.n is null
                   or m.amount_kobo <> t.amount_kobo
                   or m.taxable <> t.taxable or m.pensionable <> t.pensionable
               )
        into v_refund, v_owed, v_mismatch;
        if v_refund <= 0 or v_refund <> v_owed or v_mismatch then
          raise exception 'A leave refund isn''t what the leave deduction took.' using errcode = 'MLPR6';
        end if;
      end if;
      begin
        insert into public.payslip_sources (
          organisation_id, payslip_id, run_id, worker_id, source_kind, source_id, from_date,
          to_date, off_day, line_positions
        )
        values (
          p_organisation_id, v_slip_id, p_run_id, v_worker, v_src ->> 'kind',
          (v_src ->> 'id')::uuid, (v_src ->> 'from')::date, (v_src ->> 'to')::date,
          (v_src ->> 'off_day')::boolean,
          (select array_agg(x::integer order by x::integer)
           from jsonb_array_elements_text(v_src -> 'positions') x)
        );
      exception
        when exclusion_violation then
          raise exception 'A source in these results is already paid by another payslip.'
            using errcode = 'MLPRC';
        when check_violation then
          raise exception 'A payslip source breaks a payroll rule (%).', sqlerrm using errcode = 'MLPR6';
      end;
    end loop;

    if v_sum_earn <> v_gross or v_sum_paye <> v_paye or v_sum_pee <> v_pee or v_sum_nhf <> v_nhf
      or v_sum_ded <> v_other or v_sum_per <> v_per or v_sum_nsitf <> v_nsitf
      or v_sum_itf <> v_itf then
      raise exception 'A payslip''s lines don''t add up to its totals.' using errcode = 'MLPR6';
    end if;
  end loop;

  select
    coalesce(sum(s.gross_kobo), 0) as gross, coalesce(sum(s.paye_kobo), 0) as paye,
    coalesce(sum(s.pension_employee_kobo), 0) as pee, coalesce(sum(s.pension_employer_kobo), 0) as per,
    coalesce(sum(s.nhf_kobo), 0) as nhf, coalesce(sum(s.other_deductions_kobo), 0) as other,
    coalesce(sum(s.net_kobo), 0) as net, coalesce(sum(s.nsitf_kobo), 0) as nsitf,
    coalesce(sum(s.itf_kobo), 0) as itf, coalesce(sum(s.employer_cost_kobo), 0) as cost,
    coalesce(sum(s.carried_forward_kobo), 0) as carried, count(*)::integer as n
  into v_totals
  from public.payslips s
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id;

  v_amounts := p_results -> 'totals';
  if private.payroll_kobo(v_amounts -> 'gross_kobo', false, 'total gross') <> v_totals.gross
    or private.payroll_kobo(v_amounts -> 'paye_kobo', false, 'total PAYE') <> v_totals.paye
    or private.payroll_kobo(v_amounts -> 'pension_employee_kobo', false, 'total employee pension') <> v_totals.pee
    or private.payroll_kobo(v_amounts -> 'pension_employer_kobo', false, 'total employer pension') <> v_totals.per
    or private.payroll_kobo(v_amounts -> 'nhf_kobo', false, 'total NHF') <> v_totals.nhf
    or private.payroll_kobo(v_amounts -> 'other_deductions_kobo', false, 'total other deductions') <> v_totals.other
    or private.payroll_kobo(v_amounts -> 'net_kobo', false, 'total net') <> v_totals.net
    or private.payroll_kobo(v_amounts -> 'nsitf_kobo', false, 'total NSITF') <> v_totals.nsitf
    or private.payroll_kobo(v_amounts -> 'itf_kobo', false, 'total ITF') <> v_totals.itf
    or private.payroll_kobo(v_amounts -> 'employer_cost_kobo', false, 'total employer cost') <> v_totals.cost
    or private.payroll_kobo(v_amounts -> 'carried_forward_kobo', false, 'total carried') <> v_totals.carried
    or (v_amounts ->> 'worker_count') is distinct from v_totals.n::text then
    raise exception 'The run''s totals don''t reconcile with its payslips.' using errcode = 'MLPR6';
  end if;

  for v_anomaly in select e from jsonb_array_elements(p_results -> 'anomalies') e loop
    v_detail := coalesce(v_anomaly -> 'detail', '{}'::jsonb);
    v_worker := null;
    if v_anomaly ? 'worker_id' and jsonb_typeof(v_anomaly -> 'worker_id') = 'string' then
      begin
        v_worker := (v_anomaly ->> 'worker_id')::uuid;
      exception when others then
        raise exception 'An anomaly names no worker.' using errcode = 'MLPR6';
      end;
    end if;
    v_ack_by := null;
    v_ack_at := null;
    v_severity := private.payroll_anomaly_severity(v_anomaly ->> 'code');
    if v_severity is null then
      raise exception 'An anomaly has a code payroll doesn''t know.' using errcode = 'MLPR6';
    end if;
    if v_severity = 'warning' then
      select (o ->> 'by')::uuid, (o ->> 'at')::timestamptz into v_ack_by, v_ack_at
      from jsonb_array_elements(v_old_acks) o
      where (o ->> 'worker_id') is not distinct from v_worker::text
        and o ->> 'code' = v_anomaly ->> 'code'
        and o -> 'detail' = v_detail
      limit 1;
    end if;
    begin
      insert into public.payroll_anomalies (
        organisation_id, run_id, worker_id, code, severity, detail, acknowledged_by,
        acknowledged_at
      )
      values (
        p_organisation_id, p_run_id, v_worker, v_anomaly ->> 'code', v_severity,
        v_detail, v_ack_by, v_ack_at
      );
    exception
      when check_violation or not_null_violation or foreign_key_violation then
        raise exception 'An anomaly breaks a payroll rule (%).', sqlerrm using errcode = 'MLPR6';
    end;
    v_anomaly_count := v_anomaly_count + 1;
  end loop;

  -- Every adjustment of the run is paid on its worker's payslip, unless the engine refused that
  -- worker (no payslip and a blocking anomaly naming them): the run can't be submitted then.
  if exists (
    select 1 from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
      and not exists (
        select 1 from public.payslip_sources s
        where s.organisation_id = p_organisation_id and s.run_id = p_run_id
          and s.source_kind = 'adjustment' and s.source_id = a.id and s.worker_id = a.worker_id
      )
      and not (
        not exists (
          select 1 from public.payslips p
          where p.organisation_id = p_organisation_id and p.run_id = p_run_id
            and p.worker_id = a.worker_id
        )
        and exists (
          select 1 from public.payroll_anomalies x
          where x.organisation_id = p_organisation_id and x.run_id = p_run_id
            and x.worker_id = a.worker_id and x.severity = 'blocking'
        )
      )
  ) then
    raise exception 'An adjustment of this run isn''t on its worker''s payslip.' using errcode = 'MLPR6';
  end if;

  update public.payroll_runs r
  set gross_kobo = v_totals.gross, paye_kobo = v_totals.paye,
      pension_employee_kobo = v_totals.pee, pension_employer_kobo = v_totals.per,
      nhf_kobo = v_totals.nhf, other_deductions_kobo = v_totals.other, net_kobo = v_totals.net,
      nsitf_kobo = v_totals.nsitf, itf_kobo = v_totals.itf, employer_cost_kobo = v_totals.cost,
      carried_forward_kobo = v_totals.carried, worker_count = v_totals.n,
      itf_applies = (p_results ->> 'itf_applies')::boolean,
      inputs_sha256 = p_inputs_sha256,
      needs_recalculation = false,
      calculated_at = now(),
      calculated_by = p_actor
  where r.id = p_run_id;

  v_text := 'payroll.results_saved';
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, v_text, 'payroll_runs', p_run_id, v_before,
    jsonb_build_object(
      'gross_kobo', v_totals.gross::text, 'net_kobo', v_totals.net::text,
      'paye_kobo', v_totals.paye::text, 'employer_cost_kobo', v_totals.cost::text,
      'worker_count', v_totals.n, 'anomalies', v_anomaly_count,
      'inputs_sha256', p_inputs_sha256
    )
  );

  return jsonb_build_object(
    'payslips', v_slip_count,
    'anomalies', v_anomaly_count,
    'gross_kobo', v_totals.gross::text,
    'net_kobo', v_totals.net::text
  );
end;
$function$;

-- ---------------------------------------------------------------------------------------------
-- 11. Approving a run: a rotation changed since the run was read (review L2)
-- ---------------------------------------------------------------------------------------------

-- Its latest definition (20261122280000_payroll_fixup2.sql), copied exactly except for the
-- worker_rotations check marked "Slice L2.19". The grants stand.
create or replace function private.approve_payroll_run(p_organisation_id uuid, p_run_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payroll_approver(p_organisation_id);
  v_run public.payroll_runs%rowtype;
  v_check public.payroll_approval_checks%rowtype;
  v_blocking integer;
  v_open integer;
  v_acked integer;
  v_totals record;
  v_id uuid;
  v_worker uuid;
  v_month_start date;
  v_month_end date;
  v_year_start date;
  v_year_end date;
begin
  v_run := private.payroll_lock_run(p_organisation_id, p_run_id);
  if v_run.status <> 'review' then
    raise exception 'Only a run waiting for approval is approved.' using errcode = 'MLPRD';
  end if;
  if v_uid = any (private.payroll_run_touchers(p_organisation_id, p_run_id)) then
    raise exception 'You prepared or changed this run, so a different person must approve it.'
      using errcode = 'MLPRE';
  end if;
  -- Slice 5.9a (security review M3): whoever recorded an opening balance in force, or verified a
  -- relief in force, for one of the run's workers in its tax year changed what the run pays.
  if exists (
    select 1
    from public.payslips s
    cross join lateral private.payroll_opening_in_force(
      p_organisation_id, s.worker_id, extract(year from v_run.pay_date)::integer
    ) b
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id and b.created_by = v_uid
  ) or exists (
    select 1
    from public.payslips s
    cross join lateral private.payroll_verified_reliefs(
      p_organisation_id, s.worker_id, extract(year from v_run.pay_date)::integer
    ) r
    join public.payroll_relief_verifications v
      on v.organisation_id = p_organisation_id and v.declaration_id = r.id
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      and v.created_by = v_uid
  ) then
    raise exception 'You prepared or changed this run, so a different person must approve it.'
      using errcode = 'MLPRE';
  end if;
  if v_run.needs_recalculation or v_run.calculated_at is null or v_run.inputs_sha256 is null then
    raise exception 'The run needs recalculating. Return it to HR.' using errcode = 'MLPRD';
  end if;
  -- Slice 5.10 (money review round 2, L2): worked out before the engine changed.
  if v_run.calculated_at < private.payroll_fixup2_at() then
    raise exception 'The run was worked out before the payroll engine changed on 25 Nov 2026. Return it to HR to recalculate.'
      using errcode = 'MLPRD';
  end if;

  -- Decision 7: the approver's own server check, after the latest submission, read in the last
  -- 2 minutes, must have found the inputs the run was worked out from.
  select c.* into v_check
  from public.payroll_approval_checks c
  where c.organisation_id = p_organisation_id and c.run_id = p_run_id and c.actor_id = v_uid
    and c.created_at >= v_run.submitted_at
  order by c.created_at desc, c.id desc
  limit 1;
  if v_check.id is null or v_check.read_started_at < now() - interval '2 minutes' then
    raise exception 'The run''s inputs must be checked again just before approving. Try again.'
      using errcode = 'MLPRF';
  end if;
  if not v_check.matches or v_check.inputs_sha256 <> v_run.inputs_sha256 then
    raise exception 'Something this run was worked out from has changed since (a timesheet day, a pay rate, leave or bank details). Return it to HR to recalculate.'
      using errcode = 'MLPRF';
  end if;

  -- Money review M1: the server's read and this approval are separate transactions, so hold what
  -- the run pays still (the workers' leave locks, as 4.4 takes them, in a fixed order; FOR SHARE on
  -- the paid timesheet days, leave and pay versions, so a reopen, dispute, cancellation or pay
  -- change waits for this transaction), refuse if a paid source isn't approved or there any more,
  -- and refuse if anything in the run's scope was written after the read began.
  for v_worker in
    select distinct s.worker_id from public.payslips s
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    order by s.worker_id
  loop
    perform pg_advisory_xact_lock(hashtextextended('leave_requests:' || v_worker::text, 0));
  end loop;

  -- Slice 5.9a: cumulative year-to-date PAYE (tax adviser) reads every standing payslip of the
  -- worker in the tax year (the calendar year of the pay date), the opening balance in force and
  -- the verified reliefs; it replaces 5.7b's month aggregate, so 5.8's month lock becomes a tax
  -- year lock. Approvals take one lock per (company, worker, tax year), in worker order, after
  -- the leave locks; writers of a worker's opening balance or reliefs take the same lock (one
  -- each, so no cycle). Then this approval is refused if another run's payslip for one of its
  -- workers in the year was approved after the read began, or if the year's standing payslips,
  -- the opening balance in force or the verified reliefs aren't the ones each payslip's PAYE
  -- counted (its trace's year_to_date step, by the server's rule: with an opening balance, only
  -- payslips paid after its as-of month count). That also covers a write whose transaction began
  -- before the read and committed after it, which a timestamp can't show.
  v_year_start := date_trunc('year', v_run.pay_date)::date;
  v_year_end := (v_year_start + interval '1 year')::date;
  -- Shared with writers of NHF numbers and the ITF switch, who take it exclusively (money L1).
  perform private.payroll_tax_org_lock(p_organisation_id, true);
  for v_worker in
    select distinct s.worker_id from public.payslips s
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    order by s.worker_id
  loop
    perform private.payroll_year_lock(
      p_organisation_id, v_worker, extract(year from v_run.pay_date)::integer
    );
  end loop;
  if exists (
    select 1
    from public.payslips o
    join public.payroll_runs x on x.organisation_id = o.organisation_id and x.id = o.run_id
    where o.organisation_id = p_organisation_id and o.run_id <> p_run_id
      and o.worker_id in (
        select s.worker_id from public.payslips s
        where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      )
      and x.kind <> 'reversal' and x.status in ('approved', 'released')
      and x.pay_date >= v_year_start and x.pay_date < v_year_end
      and x.approved_at > v_check.read_started_at
  ) or exists (
    with mine as (
      select s.worker_id,
        (
          select st from jsonb_array_elements(
            case when jsonb_typeof(s.trace -> 'steps') = 'array' then s.trace -> 'steps'
              else '[]'::jsonb end
          ) st
          where st ->> 'step' = 'year_to_date'
          limit 1
        ) as ytd
      from public.payslips s
      where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    )
    select 1
    from mine m
    left join lateral (
      select b.id, b.as_of_month
      from private.payroll_opening_in_force(
        p_organisation_id, m.worker_id, extract(year from v_run.pay_date)::integer
      ) b
      where b.id is not null
    ) ob on true
    -- Only payslips the bands ran on (an exempt daily worker's under NTA 2025 v1 has no step).
    where m.ytd is not null and (
      coalesce(m.ytd -> 'inputs' ->> 'opening_balance_id', '') <> coalesce(ob.id::text, '')
      or coalesce(m.ytd -> 'inputs' ->> 'relief_ids', '')
        <> private.payroll_verified_relief_ids(
          p_organisation_id, m.worker_id, extract(year from v_run.pay_date)::integer
        )
      -- Slice 5.10 (money review round 2, M2): and the months elapsed it counted (from the
      -- worker's first in-app pay month without an opening balance), by the server's rule.
      or coalesce(m.ytd -> 'inputs' ->> 'months', '')
        <> private.payroll_ytd_months(p_organisation_id, m.worker_id, v_run.pay_date, p_run_id)::text
      or (case when (m.ytd -> 'inputs' ->> 'payslips') ~ '^[0-9]{1,4}$'
          then (m.ytd -> 'inputs' ->> 'payslips')::integer else -1 end)
        <> (
          select count(*)::integer
          from public.payslips o
          join public.payroll_runs x on x.organisation_id = o.organisation_id and x.id = o.run_id
          where o.organisation_id = p_organisation_id and o.worker_id = m.worker_id
            and o.run_id <> p_run_id
            and x.kind <> 'reversal' and x.status in ('approved', 'released')
            and x.pay_date >= v_year_start and x.pay_date < v_year_end
            and (ob.as_of_month is null
              or x.pay_date >= (ob.as_of_month + interval '1 month')::date)
            -- A daily worker's payslip under a rule set that exempted them isn't in the year (the
            -- server's rule: a later rule set never taxes months a dated rule exempted).
            and not (o.employment_type = 'daily' and exists (
              select 1 from public.tax_rule_sets t
              where t.organisation_id = x.organisation_id and t.id = x.rule_set_id
                and t.rules ->> 'daily_workers_exempt' = 'true'
            ))
        )
    )
  ) then
    raise exception 'Something changed while you were approving. Try again.'
      using errcode = 'MLPRF';
  end if;
  -- Slice 5.9a (money review M5): an opening balance covering the pay date's month would count it
  -- twice.
  if exists (
    select 1
    from public.payslips s
    cross join lateral private.payroll_opening_in_force(
      p_organisation_id, s.worker_id, extract(year from v_run.pay_date)::integer
    ) b
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      and b.as_of_month >= date_trunc('month', v_run.pay_date)::date
  ) then
    raise exception 'An opening balance covers this run''s pay-date month. Correct it to an earlier month, then recalculate.'
      using errcode = 'MLYA6';
  end if;
  -- Slice 5.10 (money review round 2, L5): the overpayment window again at approval, measured as
  -- add_payroll_correction measures it (the corrected payslip's pay date against today less the
  -- rule set's months), so a correction that aged past it while waiting isn't approved.
  if exists (
    select 1
    from public.payroll_adjustments a
    join public.payslips cs
      on cs.organisation_id = a.organisation_id and cs.id = a.corrects_payslip_id
    join public.payroll_runs cr on cr.organisation_id = cs.organisation_id and cr.id = cs.run_id
    join public.tax_rule_sets t
      on t.organisation_id = p_organisation_id and t.id = v_run.rule_set_id
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id and a.kind = 'deduction'
      and (t.rules #>> '{adviser,clawback,max_age_months}') ~ '^[0-9]{1,3}$'
      and cr.pay_date < (
        private.org_today(p_organisation_id)
        - make_interval(months => (t.rules #>> '{adviser,clawback,max_age_months}')::integer)
      )::date
  ) then
    raise exception 'An overpayment this run deducts was paid longer ago than the rule set''s overpayment window, so it can''t be deducted from wages (Labour Act s.5(5)). Remove it and recover it another way, outside payroll.'
      using errcode = 'MLYA1';
  end if;
  -- Slice 5.10 (money review round 2, L3): the clawbacks of a corrected payslip, this run's and
  -- other standing runs' together, are at most what its taxable earnings paid (save checks it
  -- too; this catches a run saved at the same moment as another).
  if exists (
    select 1
    from (
      select a.corrects_payslip_id as slip, -sum(l.amount_kobo) as taken
      from public.payroll_adjustments a
      join public.payslip_sources o
        on o.organisation_id = a.organisation_id and o.source_kind = 'adjustment'
          and o.source_id = a.id and o.run_id = p_run_id
      join public.payslip_lines l
        on l.organisation_id = o.organisation_id and l.payslip_id = o.payslip_id
          and l.position = any (o.line_positions) and l.code = 'clawback'
      where a.organisation_id = p_organisation_id and a.run_id = p_run_id
        and a.kind = 'deduction' and a.corrects_payslip_id is not null
      group by a.corrects_payslip_id
    ) c
    where c.taken + private.payroll_clawed_back_kobo(p_organisation_id, c.slip, p_run_id)
      > coalesce((
        select sum(cl.amount_kobo) from public.payslip_lines cl
        where cl.organisation_id = p_organisation_id and cl.payslip_id = c.slip
          and cl.kind = 'earning' and cl.taxable
      ), 0)
  ) then
    raise exception 'Something changed while you were approving. Try again.'
      using errcode = 'MLPRF';
  end if;
  -- Slice 5.9a (money review L1, security review M4): the engine's other inputs written after the
  -- read began: an NHF number of one of the run's workers, the ITF switch, or any worker of the
  -- company (headcount, start and end dates, declared rent).
  if exists (
    select 1 from public.payroll_nhf_numbers n
    where n.organisation_id = p_organisation_id and n.created_at > v_check.read_started_at
      and n.worker_id in (
        select s.worker_id from public.payslips s
        where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      )
  ) or exists (
    select 1 from public.payroll_itf_turnover t
    where t.organisation_id = p_organisation_id and t.created_at > v_check.read_started_at
  ) or exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.updated_at > v_check.read_started_at
  ) then
    raise exception 'Something changed while you were approving. Try again.'
      using errcode = 'MLPRF';
  end if;
  perform 1
  from public.pay_rates r
  join public.payslip_sources s
    on s.organisation_id = r.organisation_id and s.source_id = r.id
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    and s.source_kind = 'pay_rate'
  for share of r;
  perform 1
  from public.timesheet_lines l
  join public.payslip_sources s
    on s.organisation_id = l.organisation_id and s.source_id = l.id
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    and s.source_kind = 'timesheet_line'
  for share of l;
  perform 1
  from public.leave_requests q
  join public.payslip_sources s
    on s.organisation_id = q.organisation_id and s.source_id = q.id
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    and s.source_kind = 'leave_request'
  for share of q;
  if exists (
    select 1
    from public.payslip_sources s
    left join public.timesheet_lines l
      on s.source_kind = 'timesheet_line' and l.organisation_id = s.organisation_id
        and l.id = s.source_id
    left join public.leave_requests q
      on s.source_kind = 'leave_request' and q.organisation_id = s.organisation_id
        and q.id = s.source_id
    left join public.pay_rates r
      on s.source_kind = 'pay_rate' and r.organisation_id = s.organisation_id
        and r.id = s.source_id
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      and (
        (s.source_kind = 'timesheet_line' and l.status is distinct from 'approved')
        or (s.source_kind = 'leave_request' and q.status is distinct from 'approved')
        or (s.source_kind = 'pay_rate' and (
          r.id is null or r.worker_id <> s.worker_id
          or r.effective_from > s.from_date
          or (r.effective_to is not null and r.effective_to < s.to_date)
          or greatest(r.created_at, r.updated_at) > v_check.read_started_at
        ))
      )
  ) then
    raise exception 'Something changed while you were approving. Try again.'
      using errcode = 'MLPRF';
  end if;
  if exists (
    with scope as (
      select s.worker_id from public.payslips s
      where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      union
      select a.worker_id from public.payroll_adjustments a
      where a.organisation_id = p_organisation_id and a.run_id = p_run_id
    )
    select 1
    from public.timesheet_decisions d
    join public.timesheet_lines l
      on l.organisation_id = d.organisation_id and l.id = d.line_id
    where d.organisation_id = p_organisation_id
      and d.worker_id in (select worker_id from scope)
      and l.work_date between v_run.period_start - 400 and v_run.period_end
      and d.created_at > v_check.read_started_at
    union all
    select 1
    from public.leave_decisions d
    join public.leave_requests q on q.organisation_id = d.organisation_id and q.id = d.request_id
    where d.organisation_id = p_organisation_id
      and d.worker_id in (select worker_id from scope)
      and q.start_date <= v_run.period_end and q.end_date >= v_run.period_start
      and d.created_at > v_check.read_started_at
    union all
    select 1
    from public.pay_rates r
    where r.organisation_id = p_organisation_id
      and r.worker_id in (select worker_id from scope)
      and greatest(r.created_at, r.updated_at) > v_check.read_started_at
    union all
    select 1
    from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
      and a.created_at > v_check.read_started_at
    -- Slice L2.19 (review L2): a rotation set, stopped or closed since the run was read.
    union all
    select 1
    from public.worker_rotations w
    where w.organisation_id = p_organisation_id
      and w.worker_id in (select worker_id from scope)
      and greatest(w.created_at, w.updated_at) > v_check.read_started_at
    -- The contract clause confirmed or withdrawn since the run was read.
    union all
    select 1
    from public.payroll_rotation_clause c
    where c.organisation_id = p_organisation_id
      and c.created_at > v_check.read_started_at
  ) then
    raise exception 'Something changed while you were approving. Try again.'
      using errcode = 'MLPRF';
  end if;

  select count(*) filter (where a.severity = 'blocking'),
         count(*) filter (where a.severity = 'warning' and a.acknowledged_at is null),
         count(*) filter (where a.acknowledged_at is not null)
  into v_blocking, v_open, v_acked
  from public.payroll_anomalies a
  where a.organisation_id = p_organisation_id and a.run_id = p_run_id;
  if v_blocking > 0 or v_open > 0 then
    raise exception 'Anomalies on this run block it or aren''t acknowledged. Return it to HR.'
      using errcode = 'MLPR4';
  end if;

  select
    coalesce(sum(s.gross_kobo), 0) as gross, coalesce(sum(s.paye_kobo), 0) as paye,
    coalesce(sum(s.pension_employee_kobo), 0) as pee, coalesce(sum(s.pension_employer_kobo), 0) as per,
    coalesce(sum(s.nhf_kobo), 0) as nhf, coalesce(sum(s.other_deductions_kobo), 0) as other,
    coalesce(sum(s.net_kobo), 0) as net, coalesce(sum(s.nsitf_kobo), 0) as nsitf,
    coalesce(sum(s.itf_kobo), 0) as itf, coalesce(sum(s.employer_cost_kobo), 0) as cost,
    coalesce(sum(s.carried_forward_kobo), 0) as carried, count(*)::integer as n
  into v_totals
  from public.payslips s
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id;
  if v_totals.n = 0
    or (v_totals.gross, v_totals.paye, v_totals.pee, v_totals.per, v_totals.nhf, v_totals.other,
        v_totals.net, v_totals.nsitf, v_totals.itf, v_totals.cost, v_totals.carried, v_totals.n)
    is distinct from
       (v_run.gross_kobo, v_run.paye_kobo, v_run.pension_employee_kobo, v_run.pension_employer_kobo,
        v_run.nhf_kobo, v_run.other_deductions_kobo, v_run.net_kobo, v_run.nsitf_kobo,
        v_run.itf_kobo, v_run.employer_cost_kobo, v_run.carried_forward_kobo, v_run.worker_count) then
    raise exception 'The run''s totals don''t reconcile with its payslips.' using errcode = 'MLPR6';
  end if;

  update public.payroll_runs r
  set status = 'approved', approved_at = now(), approved_by = v_uid
  where r.id = p_run_id;
  insert into public.payroll_run_decisions (
    organisation_id, run_id, decision, actor_id, inputs_sha256, gross_kobo, net_kobo, worker_count
  )
  values (
    p_organisation_id, p_run_id, 'approved', v_uid, v_run.inputs_sha256, v_run.gross_kobo,
    v_run.net_kobo, v_run.worker_count
  )
  returning id into v_id;
  perform private.log_audit_impl(
    p_organisation_id, 'payroll.run_approved', 'payroll_runs', p_run_id, null,
    jsonb_build_object(
      'decision_id', v_id, 'check_id', v_check.id, 'inputs_sha256', v_run.inputs_sha256,
      'gross_kobo', v_run.gross_kobo::text, 'net_kobo', v_run.net_kobo::text,
      'worker_count', v_run.worker_count, 'anomalies_acknowledged', v_acked,
      'period_start', v_run.period_start, 'period_end', v_run.period_end
    ),
    null
  );
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 12. The contract clause (employment lawyer, 4 Dec 2026): no deduction without it
-- ---------------------------------------------------------------------------------------------

-- The company's statement that its contracts or handbook state the deduction, from a date. Dated
-- and insert-only (as payroll_itf_turnover): a withdrawal is a new row. A cycle deducts only when
-- the row in force on its first day (the 20th) is confirmed.
create table public.payroll_rotation_clause (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  confirmed boolean not null,
  effective_from date not null
    constraint payroll_rotation_clause_from check (effective_from between '2000-01-01' and '2100-12-31'),
  -- The exact words confirmed, kept with the row.
  statement text not null
    constraint payroll_rotation_clause_statement check (char_length(statement) between 1 and 500),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint payroll_rotation_clause_organisation_id_id_key unique (organisation_id, id)
);

create index payroll_rotation_clause_org_idx
  on public.payroll_rotation_clause (organisation_id, effective_from desc, created_at desc);

comment on table public.payroll_rotation_clause is
  'The company confirms (or withdraws) that its contracts or handbook state the rotation deduction, from a date (slice L2.19, employment lawyer 4 Dec 2026). Insert-only; the latest row in force on a cycle''s first day counts. Owner or HR, audited.';

create function private.payroll_rotation_clause_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'These payroll records are kept as written. Add a new one instead.'
      using errcode = 'MLYA5';
  end if;
  -- The statement's clock, as approval compares it with its read (MLPRF).
  new.created_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function private.payroll_rotation_clause_guard() from public, anon, authenticated;

create trigger payroll_rotation_clause_guard before insert or update or delete
  on public.payroll_rotation_clause
  for each row execute function private.payroll_rotation_clause_guard();
alter table public.payroll_rotation_clause enable always trigger payroll_rotation_clause_guard;
create trigger payroll_rotation_clause_no_truncate before truncate on public.payroll_rotation_clause
  for each statement execute function private.payroll_tax_records_no_truncate();
alter table public.payroll_rotation_clause enable always trigger payroll_rotation_clause_no_truncate;

alter table public.payroll_rotation_clause enable row level security;
create policy payroll_rotation_clause_select on public.payroll_rotation_clause
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'hr', 'finance'])));
revoke all on table public.payroll_rotation_clause from anon, authenticated, service_role;
grant select on table public.payroll_rotation_clause to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('payroll_rotation_clause', '{payroll}', '{payroll}', null, false, null);

do $$
declare
  t text := 'payroll_rotation_clause';
begin
  execute format(
    'create trigger %I after insert on public.%I referencing new table as new_rows '
    'for each statement execute function private.area_write_guard()',
    t || '_area_ins', t);
  execute format(
    'create trigger %I after update on public.%I '
    'referencing old table as old_rows new table as new_rows '
    'for each statement execute function private.area_write_guard()',
    t || '_area_upd', t);
  execute format(
    'create trigger %I after delete on public.%I referencing old table as old_rows '
    'for each statement execute function private.area_write_guard()',
    t || '_area_del', t);
  execute format('alter table public.%I enable always trigger %I', t, t || '_area_ins');
  execute format('alter table public.%I enable always trigger %I', t, t || '_area_upd');
  execute format('alter table public.%I enable always trigger %I', t, t || '_area_del');
end;
$$;

create policy payroll_rotation_clause_area on public.payroll_rotation_clause as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['payroll'])));

-- The statement in force on a date (the latest row from that date or before); false when none.
-- No role check: only definers call it.
create function private.rotation_clause_on(p_organisation_id uuid, p_on date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select c.confirmed from public.payroll_rotation_clause c
    where c.organisation_id = p_organisation_id and c.effective_from <= p_on
    order by c.effective_from desc, c.created_at desc
    limit 1
  ), false)
$$;

revoke all on function private.rotation_clause_on(uuid, date) from public, anon, authenticated;

-- Confirms or withdraws the clause from a date (owner or HR with Payroll shown), audited with the
-- statement's words.
create function private.set_rotation_clause(
  p_organisation_id uuid,
  p_confirmed boolean,
  p_effective_from date
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payroll_tax_writer(p_organisation_id);
  v_statement constant text := 'Our contracts or handbook state that unapproved days off on a rotation are deducted at monthly gross × days ÷ rostered working days';
  v_id uuid;
begin
  if p_confirmed is null or p_effective_from is null
    or p_effective_from not between '2000-01-01' and '2100-12-31' then
    raise exception 'Say whether the clause is confirmed, and from when.' using errcode = '22023';
  end if;
  perform private.payroll_tax_org_lock(p_organisation_id, false);
  insert into public.payroll_rotation_clause (
    organisation_id, confirmed, effective_from, statement, created_by
  ) values (p_organisation_id, p_confirmed, p_effective_from, v_statement, v_uid)
  returning id into v_id;
  perform private.log_audit_impl(
    p_organisation_id,
    case when p_confirmed then 'payroll.rotation_clause_confirmed'
      else 'payroll.rotation_clause_withdrawn' end,
    'payroll_rotation_clause', v_id, null,
    jsonb_build_object(
      'confirmed', p_confirmed, 'effective_from', p_effective_from, 'statement', v_statement
    ),
    null
  );
  return v_id;
end;
$$;

revoke all on function private.set_rotation_clause(uuid, boolean, date) from public, anon;
grant execute on function private.set_rotation_clause(uuid, boolean, date) to authenticated;

create function public.set_rotation_clause(
  p_organisation_id uuid,
  p_confirmed boolean,
  p_effective_from date
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_rotation_clause(p_organisation_id, p_confirmed, p_effective_from)
$$;

revoke all on function public.set_rotation_clause(uuid, boolean, date) from public, anon;
grant execute on function public.set_rotation_clause(uuid, boolean, date) to authenticated;
