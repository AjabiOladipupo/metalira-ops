-- Slice L2.11 (docs/LIRA.md "L2.11 Patrol rounds and missed patrols"): a site's expected patrol
-- rounds, so the patrol history and Lira can say "missed" instead of "not scanned".
--
-- 1. `patrol_schedules`: per site, dated versions of the rounds a site expects: which weekdays,
--    the window (22:00 to 06:00 crosses midnight; equal start and end is a 24-hour window), a
--    round every N minutes (30 to 720), the grace minutes a late scan still counts, and which
--    checkpoints (null: every active checkpoint, else a list of the site's checkpoints). Mirrors
--    roster_requirements: no overlaps per site (GiST), a version is never edited except to close
--    effective_to (from today at the earliest, never one that has already ended), and only a
--    version that hasn't started may be removed (a scheduled change cancelled).
-- 2. Members change rounds from tomorrow at the earliest and stop them from today (tonight's
--    rounds never change once the day has begun; security review L1). Only the secret key (no
--    signed-in user: test fixtures, data repair) may start a version in the past; nobody closes
--    one before today. Archived sites and the hidden
--    "No fixed site" placeholder take no rounds.
-- 3. RLS: owner, admin and ops_manager write (super admins hold the admin pack); the patrol
--    history's readers (owner, admin, hr, ops_manager, line_manager) read. Areas (CR.4): a
--    client's site's rounds are Clients, an office's Settings (written), and they are read with
--    their site.
-- 4. Audit: every insert is `patrol_schedule.added`, every close `patrol_schedule.closed` and
--    every removal of a version that hadn't started `patrol_schedule.cancelled`, with the row
--    before and after, the caller as actor, in the same transaction.
-- 5. `public.set_patrol_schedule` and `public.stop_patrol_schedule` (security invoker, so the
--    caller's own RLS applies): set new rounds from a date (the version in force closes the day
--    before; a later version that hadn't started is replaced), or stop them after a last day.
--
-- Error codes: MLPT1 a version is never edited or removed once started; MLPT2 a start before
-- tomorrow, or a close before today; MLPT3 a site that is archived, a placeholder or another
-- company's; MLPT4 a checkpoint that isn't one of the site's active checkpoints; MLPT5 the
-- rounds don't fit (grace, window); MLPT6 nothing to stop; MLPT7 rounds already changed today.

-- ---------------------------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------------------------

create table public.patrol_schedules (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  site_id uuid not null,
  effective_from date not null,
  -- Null means until changed or stopped.
  effective_to date,
  -- ISO weekdays, 1 = Monday to 7 = Sunday, sorted, each once: the night a window STARTS on.
  days_of_week smallint[] not null
    constraint patrol_schedules_days_value check (
      cardinality(days_of_week) between 1 and 7
      and array_ndims(days_of_week) = 1
      and array_position(days_of_week, null) is null
      and days_of_week <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]
    ),
  start_time time not null
    constraint patrol_schedules_start_quarter check (
      date_part('minute', start_time)::integer % 15 = 0 and date_part('second', start_time) = 0
    ),
  -- At or before start_time means the next day; equal is a 24-hour window.
  end_time time not null
    constraint patrol_schedules_end_quarter check (
      date_part('minute', end_time)::integer % 15 = 0 and date_part('second', end_time) = 0
    ),
  window_minutes integer generated always as (
    case
      when end_time > start_time then (date_part('epoch', end_time - start_time) / 60)::integer
      else 1440 - (date_part('epoch', start_time - end_time) / 60)::integer
    end
  ) stored,
  every_minutes integer not null
    constraint patrol_schedules_every_range check (
      every_minutes between 30 and 720 and every_minutes % 15 = 0
    ),
  grace_minutes integer not null default 15
    constraint patrol_schedules_grace_range check (grace_minutes between 0 and 120),
  -- Null: every active checkpoint of the site that night. Else the site's checkpoints, sorted.
  checkpoint_ids uuid[]
    constraint patrol_schedules_checkpoints_value check (
      checkpoint_ids is null or (
        cardinality(checkpoint_ids) between 1 and 200
        and array_ndims(checkpoint_ids) = 1
        and array_position(checkpoint_ids, null) is null
      )
    ),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  constraint patrol_schedules_organisation_id_id_key unique (organisation_id, id),
  constraint patrol_schedules_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id),
  constraint patrol_schedules_dates check (effective_to >= effective_from),
  constraint patrol_schedules_grace_below_every check (grace_minutes < every_minutes),
  constraint patrol_schedules_every_fits check (every_minutes <= window_minutes),
  constraint patrol_schedules_no_overlap exclude using gist (
    site_id with =,
    daterange(effective_from, effective_to, '[]') with &&
  )
);

create index patrol_schedules_site_from_idx on public.patrol_schedules (site_id, effective_from);
create index patrol_schedules_org_dates_idx
  on public.patrol_schedules (organisation_id, effective_from, effective_to);

comment on table public.patrol_schedules is
  'A site''s expected patrol rounds (L2.11). Dated versions per site with no overlaps; a version is never edited except to close effective_to, and only one that has not started is removed.';
comment on column public.patrol_schedules.checkpoint_ids is
  'Null: every active checkpoint of the site. Else the checkpoints a round must scan.';

-- ---------------------------------------------------------------------------------------------
-- 2. The guard: versions are never edited once started
-- ---------------------------------------------------------------------------------------------

-- BEFORE INSERT/UPDATE/DELETE on patrol_schedules.
-- * insert: from tomorrow at the earliest for a signed-in member; an active, real site of the
--   company; the listed checkpoints are the site's active ones (sorted, each once);
-- * update: only closing effective_to, from today at the earliest (everyone), never on a
--   version that has already ended;
-- * delete: only a version that hasn't started.
create function private.patrol_schedules_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := private.org_today(coalesce(new.organisation_id, old.organisation_id));
  v_site record;
  v_found integer;
begin
  -- A member who can't write here is refused first, before any check that reads the site
  -- (this trigger runs before RLS's own check, so it must not answer for another company).
  if auth.uid() is not null and not private.has_role(
    coalesce(new.organisation_id, old.organisation_id), array['owner', 'admin', 'ops_manager']
  ) then
    raise exception 'Your role can''t change patrol rounds.' using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    if old.effective_from <= v_today then
      raise exception 'These rounds have started and can''t be removed. Stop them instead.'
        using errcode = 'MLPT1';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if auth.uid() is not null and new.effective_from <= v_today then
      raise exception 'Rounds change from tomorrow at the earliest.' using errcode = 'MLPT2';
    end if;
    select s.status, s.is_placeholder into v_site
    from public.sites s
    where s.id = new.site_id and s.organisation_id = new.organisation_id;
    if not found or v_site.status <> 'active' or v_site.is_placeholder then
      raise exception 'Rounds are set on an active site of the company.' using errcode = 'MLPT3';
    end if;
    new.days_of_week := array(select distinct d from unnest(new.days_of_week) d order by d);
    if new.checkpoint_ids is not null then
      new.checkpoint_ids := array(
        select distinct c from unnest(new.checkpoint_ids) c order by c
      );
      select count(*) into v_found
      from public.site_checkpoints c
      where c.organisation_id = new.organisation_id
        and c.site_id = new.site_id
        and c.status = 'active'
        and c.id = any (new.checkpoint_ids);
      if v_found <> cardinality(new.checkpoint_ids) then
        raise exception 'Choose the site''s own active checkpoints.' using errcode = 'MLPT4';
      end if;
    elsif not exists (
      select 1 from public.site_checkpoints c
      where c.organisation_id = new.organisation_id
        and c.site_id = new.site_id
        and c.status = 'active'
    ) then
      raise exception 'Add checkpoints to the site before setting rounds.' using errcode = 'MLPT4';
    end if;
    return new;
  end if;

  if (
    new.id, new.organisation_id, new.site_id, new.effective_from, new.days_of_week,
    new.start_time, new.end_time, new.every_minutes, new.grace_minutes, new.checkpoint_ids,
    new.created_at, new.created_by
  ) is distinct from (
    old.id, old.organisation_id, old.site_id, old.effective_from, old.days_of_week,
    old.start_time, old.end_time, old.every_minutes, old.grace_minutes, old.checkpoint_ids,
    old.created_at, old.created_by
  ) then
    raise exception 'Rounds are never edited. Set new rounds from a date instead.'
      using errcode = 'MLPT1';
  end if;
  if new.effective_to is distinct from old.effective_to then
    if old.effective_to is not null and old.effective_to < v_today then
      raise exception 'These rounds have ended and can''t change.' using errcode = 'MLPT1';
    end if;
    if new.effective_to is null or new.effective_to < v_today then
      raise exception 'Rounds stop from today at the earliest.' using errcode = 'MLPT2';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.patrol_schedules_guard() from public, anon, authenticated;

create trigger patrol_schedules_guard
  before insert or update or delete on public.patrol_schedules
  for each row execute function private.patrol_schedules_guard();
create trigger patrol_schedules_refuse_placeholder before insert or update of site_id
  on public.patrol_schedules for each row execute function private.refuse_placeholder_site();
create trigger patrol_schedules_set_updated_at before update on public.patrol_schedules
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------
-- 3. Audit: added, closed, cancelled (the row before and after, the caller as actor)
-- ---------------------------------------------------------------------------------------------

create function private.patrol_schedules_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_id uuid;
  v_action text;
begin
  if tg_op = 'DELETE' then
    v_org := old.organisation_id;
    v_id := old.id;
  else
    v_org := new.organisation_id;
    v_id := new.id;
  end if;
  if tg_op = 'INSERT' then
    v_action := 'patrol_schedule.added';
  elsif tg_op = 'DELETE' then
    v_action := 'patrol_schedule.cancelled';
  elsif new.effective_to is distinct from old.effective_to then
    v_action := 'patrol_schedule.closed';
  else
    return null;
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    v_org,
    auth.uid(),
    v_action,
    'patrol_schedules',
    v_id,
    case when tg_op <> 'INSERT' then private.audit_redact(to_jsonb(old)) end,
    case when tg_op <> 'DELETE' then private.audit_redact(to_jsonb(new)) end
  );
  return null;
end;
$$;

revoke all on function private.patrol_schedules_audit() from public, anon, authenticated;

create trigger patrol_schedules_audit
  after insert or update or delete on public.patrol_schedules
  for each row execute function private.patrol_schedules_audit();

-- ---------------------------------------------------------------------------------------------
-- 4. Row-level security and grants
-- ---------------------------------------------------------------------------------------------

alter table public.patrol_schedules enable row level security;

create policy patrol_schedules_select on public.patrol_schedules for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager', 'line_manager'])
  ));
create policy patrol_schedules_insert on public.patrol_schedules for insert to authenticated
  with check (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager'])
  ));
create policy patrol_schedules_update on public.patrol_schedules for update to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager'])
  ))
  with check (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager'])
  ));
create policy patrol_schedules_delete on public.patrol_schedules for delete to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager'])
  ));

revoke all on table public.patrol_schedules from anon, authenticated;
grant select, delete on table public.patrol_schedules to authenticated;
grant insert (
  organisation_id, site_id, effective_from, effective_to, days_of_week, start_time, end_time,
  every_minutes, grace_minutes, checkpoint_ids
) on table public.patrol_schedules to authenticated;
grant update (effective_to) on table public.patrol_schedules to authenticated;

-- Areas (CR.4): written as its site's area (a client's site is Clients, an office Settings, as
-- checkpoints are), read with its site.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, split)
values ('patrol_schedules', '{attendance,clients,settings}', '{clients,settings}', null,
  'checkpoint_site_kind');

create trigger patrol_schedules_area_ins after insert on public.patrol_schedules
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger patrol_schedules_area_upd after update on public.patrol_schedules
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger patrol_schedules_area_del after delete on public.patrol_schedules
  referencing old table as old_rows
  for each statement execute function private.area_write_guard();
alter table public.patrol_schedules enable always trigger patrol_schedules_area_ins;
alter table public.patrol_schedules enable always trigger patrol_schedules_area_upd;
alter table public.patrol_schedules enable always trigger patrol_schedules_area_del;

-- Read with its site, and hidden from a role that shows none of the parts that show rounds.
create policy patrol_schedules_area on public.patrol_schedules as restrictive for select
  to authenticated
  using (
    organisation_id not in (
      select private.hidden_all_area_org_ids(array['attendance', 'clients', 'settings'])
    )
    and site_id in (select s.id from public.sites s)
  );

-- ---------------------------------------------------------------------------------------------
-- 5. Set and stop, in one transaction, as the caller (security invoker: their own RLS)
-- ---------------------------------------------------------------------------------------------

-- New rounds from p_effective_from: a later version that hasn't started is removed, the version
-- in force closes the day before, and the new one is added with no end. Returns its id.
create function public.set_patrol_schedule(
  p_organisation_id uuid,
  p_site_id uuid,
  p_effective_from date,
  p_days_of_week smallint[],
  p_start_time time,
  p_end_time time,
  p_every_minutes integer,
  p_grace_minutes integer,
  p_checkpoint_ids uuid[]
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
    raise exception 'Your role can''t set patrol rounds.' using errcode = '42501';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_effective_from is null or p_effective_from <= v_today then
    raise exception 'Rounds change from tomorrow at the earliest.' using errcode = 'MLPT2';
  end if;
  -- One change per site at a time.
  perform pg_advisory_xact_lock(hashtextextended('patrol_schedules:' || p_site_id::text, 0));

  if exists (
    select 1 from public.patrol_schedules p
    where p.organisation_id = p_organisation_id and p.site_id = p_site_id
      and p.effective_from >= p_effective_from and p.effective_from <= v_today
  ) then
    raise exception 'These rounds already changed today. Change them from tomorrow.'
      using errcode = 'MLPT7';
  end if;

  delete from public.patrol_schedules p
  where p.organisation_id = p_organisation_id and p.site_id = p_site_id
    and p.effective_from >= p_effective_from and p.effective_from > v_today;

  update public.patrol_schedules p
  set effective_to = p_effective_from - 1
  where p.organisation_id = p_organisation_id and p.site_id = p_site_id
    and p.effective_from < p_effective_from
    and (p.effective_to is null or p.effective_to >= p_effective_from);

  insert into public.patrol_schedules (
    organisation_id, site_id, effective_from, days_of_week, start_time, end_time,
    every_minutes, grace_minutes, checkpoint_ids
  ) values (
    p_organisation_id, p_site_id, p_effective_from, p_days_of_week, p_start_time, p_end_time,
    p_every_minutes, p_grace_minutes, p_checkpoint_ids
  )
  returning id into v_id;
  return v_id;
end;
$$;

-- No rounds after p_last_day (yesterday at the earliest): versions that hadn't started by then
-- are removed and the one in force closes on that day. Returns how many versions changed.
create function public.stop_patrol_schedule(
  p_organisation_id uuid,
  p_site_id uuid,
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
    raise exception 'Your role can''t stop patrol rounds.' using errcode = '42501';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_last_day is null or p_last_day < v_today then
    raise exception 'Rounds stop from today at the earliest.' using errcode = 'MLPT2';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('patrol_schedules:' || p_site_id::text, 0));

  if exists (
    select 1 from public.patrol_schedules p
    where p.organisation_id = p_organisation_id and p.site_id = p_site_id
      and p.effective_from > p_last_day and p.effective_from <= v_today
  ) then
    raise exception 'These rounds already changed today. Stop them from today.'
      using errcode = 'MLPT7';
  end if;

  delete from public.patrol_schedules p
  where p.organisation_id = p_organisation_id and p.site_id = p_site_id
    and p.effective_from > p_last_day and p.effective_from > v_today;
  get diagnostics v_removed = row_count;

  update public.patrol_schedules p
  set effective_to = p_last_day
  where p.organisation_id = p_organisation_id and p.site_id = p_site_id
    and p.effective_from <= p_last_day
    and (p.effective_to is null or p.effective_to > p_last_day);
  get diagnostics v_closed = row_count;

  if v_removed + v_closed = 0 then
    raise exception 'This site has no rounds to stop after that day.' using errcode = 'MLPT6';
  end if;
  return v_removed + v_closed;
end;
$$;

revoke all on function public.set_patrol_schedule(
  uuid, uuid, date, smallint[], time, time, integer, integer, uuid[]
) from public, anon;
revoke all on function public.stop_patrol_schedule(uuid, uuid, date) from public, anon;
grant execute on function public.set_patrol_schedule(
  uuid, uuid, date, smallint[], time, time, integer, integer, uuid[]
) to authenticated;
grant execute on function public.stop_patrol_schedule(uuid, uuid, date) to authenticated;
