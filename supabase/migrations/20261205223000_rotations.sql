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
-- 6. `public.rotation_plan_context` (definer, roster editors with the Roster shown): the versions,
--    post-days, assignments and approved leave a plan needs, as one jsonb (no row cap).
-- 7. `public.payroll_rotation_days` (definer, payroll readers): per worker on a rotation in the
--    pay period, the rotation's days and the rostered days that were not worked and are decided
--    (every line approved with no minutes, or rejected). The engine (src/lib/payroll/earnings.ts)
--    deducts them from a monthly worker's pay at monthly gross x days ÷ rostered working days in
--    the cycle (owner decision 13; confirm with an adviser), leaving out office days, public
--    holidays and approved leave, and shows each in the run (`rotation_days_deducted`).
-- 8. `private.payroll_anomaly_severity` gains `rotation_days_deducted` (a warning).
--
-- Error codes: MLRT1 a version is never edited or removed once started, a pattern never edited;
-- MLRT2 a start before tomorrow, or a close before today; MLRT3 an archived or unknown pattern;
-- MLRT4 the posts don't fit the pattern (days and nights need both posts, any other one post);
-- MLRT5 a post that isn't a client's open post on an active site; MLRT6 the worker has left by
-- then; MLRT7 already changed today; MLRT8 nothing to stop; MLRT9 a pattern name taken.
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
    if not found or (v_worker.end_date is not null and v_worker.end_date < new.effective_from) then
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

  if exists (
    select 1 from public.worker_rotations r
    where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
      and r.effective_from >= p_effective_from and r.effective_from <= v_today
  ) then
    raise exception 'This rotation already changed today. Change it from tomorrow.'
      using errcode = 'MLRT7';
  end if;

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

  if exists (
    select 1 from public.worker_rotations r
    where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
      and r.effective_from > p_last_day and r.effective_from <= v_today
  ) then
    raise exception 'This rotation already changed today. Stop it from today.'
      using errcode = 'MLRT7';
  end if;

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
create function public.rotation_plan_context(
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

revoke all on function public.rotation_plan_context(uuid, date, date, uuid) from public, anon;
grant execute on function public.rotation_plan_context(uuid, date, date, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. Payroll: unapproved days off on a rotation (owner decision 13; confirm with an adviser)
-- ---------------------------------------------------------------------------------------------

-- Per worker with a rotation in force at some point of the pay period starting p_period_start:
-- `ranges`, the rotation's days inside the period; `absent_dates`, rostered client days inside
-- them that were not worked and are decided: every timesheet line of a shift that day is decided
-- (approved or rejected), none approved with minutes; `open_dates`, such days with a line still
-- pending or disputed (not deducted; the run's open-day warning covers them). Office days never
-- count (slice HO.2). The engine applies the rest: monthly pay only, a working day of the calendar
-- with an assigned shift, inside the employment, not a public holiday and not approved leave.
-- Only what a payroll reader may read (owner, HR, finance with Payroll shown).
create function public.payroll_rotation_days(
  p_organisation_id uuid,
  p_period_start date,
  p_worker_ids uuid[] default null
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

  with ranges as (
    select r.worker_id, greatest(r.effective_from, v_start) as from_date,
      least(coalesce(r.effective_to, v_end), v_end) as to_date
    from public.worker_rotations r
    where r.organisation_id = p_organisation_id
      and (p_worker_ids is null or r.worker_id = any (p_worker_ids))
      and r.effective_from <= v_end
      and (r.effective_to is null or r.effective_to >= v_start)
  ),
  day_lines as (
    select l.worker_id, l.work_date,
      bool_or(l.status in ('pending', 'disputed')) as open,
      bool_or(l.status = 'approved' and l.worked_minutes + l.ot_minutes > 0) as worked,
      bool_and(l.status in ('approved', 'rejected')) as decided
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
    group by l.worker_id, l.work_date
  )
  select jsonb_build_object(
    'version', 1,
    'period', jsonb_build_object('start', v_start, 'end', v_end),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker_id', w.worker_id,
        'ranges', (
          select jsonb_agg(jsonb_build_object('from', g.from_date, 'to', g.to_date)
            order by g.from_date)
          from ranges g where g.worker_id = w.worker_id
        ),
        'absent_dates', coalesce((
          select jsonb_agg(d.work_date order by d.work_date)
          from day_lines d
          where d.worker_id = w.worker_id and d.decided and not d.worked
            and not private.on_office_day(p_organisation_id, d.worker_id, d.work_date)
        ), '[]'::jsonb),
        'open_dates', coalesce((
          select jsonb_agg(d.work_date order by d.work_date)
          from day_lines d
          where d.worker_id = w.worker_id and d.open and not d.worked
            and not private.on_office_day(p_organisation_id, d.worker_id, d.work_date)
        ), '[]'::jsonb)
      ) order by w.worker_id)
      from (select distinct g.worker_id from ranges g) w
    ), '[]'::jsonb)
  )
  into v_result;
  return v_result;
end;
$$;

revoke all on function public.payroll_rotation_days(uuid, date, uuid[]) from public, anon;
grant execute on function public.payroll_rotation_days(uuid, date, uuid[])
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
      -- Slice L2.19 (owner decision 13): a rotation worker's unapproved days off, deducted.
      'rotation_days_deducted'
    ) then 'warning'
  end
$$;

revoke all on function private.payroll_anomaly_severity(text) from public, anon, authenticated;
