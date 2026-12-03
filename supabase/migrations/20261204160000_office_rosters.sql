-- Slice HO.2: office rosters for head office staff (owner decisions, 3 Dec 2026).
--
-- Until now an office (sites.kind = 'office', slice 6.11) had no posts, so its staff clocked in
-- with the no-shift clock-in and nobody rostered them. The owner approved, as suggested:
--   * Non-billable posts at an office ("Front desk"), with a dated requirement like any post.
--     An office post has NO contract: posts, roster_requirements and shifts take a null
--     contract_id at an office, and only there.
--   * The roster machinery works for office staff unchanged (assign, remove, copy, publish, the
--     Lira roster cards), and office shifts feed clock-in, timesheets and payroll as field
--     shifts do. Office shifts are never billed: an approved office day makes NO Work Unit
--     (private.timesheet_approve_one joins the post's contract, which an office post hasn't, so it
--     is unchanged), and work_units and invoice_lines keep refusing an office (MLHO4).
--   * Who: owner, admin and ops_manager everywhere, as today. HR manages every office's roster
--     and posts. A line manager assigns, removes, copies and publishes for their own team at
--     offices (private.line_manager_site_ids); a publish with anyone outside their team is
--     refused (MLRPT) and a copy skips them (MLRSM). Post and hours setup is owner, admin,
--     ops_manager and HR. Clients' sites stay as they are: HR has no client roster, and a line
--     manager keeps assign and remove for their team there, but no copy or publish.
--   * Field workers can go on office shifts (the screen flags "not mapped here"); someone mapped
--     to an office still can't go on a client's shift (MLHO6).
--   * Office post setup is screen-only (the four capabilities are agent: false).
--   * Payroll: office minutes and overtime reach payroll through timesheet_lines as before; the
--     payroll calendar of office staff stays on their usual days (roster-based office pay is a
--     later slice). Office shifts never set a joiner's or leaver's pattern, never make a day an
--     off day or a sixth shift, and never count as a field worker's last rostered day (section 8
--     and src/lib/payroll/earnings.ts), so rostering never changes office pay.
--
-- 1. Schema: contract_id nullable on posts, roster_requirements and shifts; a key
--    (organisation_id, id, site_id) on posts and foreign keys from requirements and shifts to it,
--    so a null contract never skips the post-and-site check (a composite key with a null column
--    isn't checked); posts_office_no_headcount; one open office post per name per office.
-- 2. Guards: the posts, roster_requirements and shifts refuse-office triggers make way for
--    private.post_site_kind_guard (ENABLE ALWAYS): at an office the contract is null (MLHO4), at a
--    client's site it is required (MLHO8), and a requirement's or shift's contract is its post's
--    (null-safe; MLHO8). work_units_refuse_office, invoice_lines_refuse_office,
--    private.refuse_office_site and the contract, headcount and contract_changes office triggers
--    are unchanged.
-- 3. Redeclared from their latest definitions: posts_guard (an office insert path),
--    post_day_requirement and required_shifts (contracts left-joined, an office branch),
--    shift_assignments_office_guard (MLHO6 at clients' shifts only), release_shifts_for_office
--    (clients' shifts only), record_punch (an office clock-in meets its shift at that office,
--    never a client's), copy_last_week, roster_publish_check, publish_roster,
--    roster_notice_targets, roster_publication_status (a line manager's counts cover their team
--    only), roster_assignment_details, roster_leave (an optional site),
--    roster_leave_removals, roster_may_assign, roster_assert_may_assign, assign_worker_to_shift
--    and remove_assignment.
-- 4. Scope: private.roster_site_scope(org, site) ('all', 'office', 'team' or null),
--    private.require_site_roster_role, private.hr_office_site_ids, and the shared read
--    public.roster_manageable_sites(org).
-- 5. Office posts: add_office_post, change_office_post_requirement, close_office_post and
--    cancel_office_requirement_change (owner, admin, ops_manager, hr), each a definer with an
--    invoker wrapper, under a per-office advisory lock; no contract_changes row; audited as
--    office_post.*.
-- 6. RLS: shifts_select and shift_assignments_select admit HR at offices.
-- 8. Payroll inputs (private.payroll_run_inputs, redeclared): `last_rostered` and the arrears
--    week counts leave office days out (private.on_office_day).
--
-- Refusals (SQLSTATE): MLHO4 a contract on an office's post, requirement or shift (as before);
-- MLHO8 no contract at a client's site, or a contract that isn't the post's; MLRPT a line
-- manager's publish with people outside their team; MLRSM: a line manager's copy skips people
-- outside their team and returns only how many (`outside_team`); MLPC2, MLPC3, MLPC5 to MLPC9 for office posts as for
-- contract posts (src/server/sites/office-posts.ts maps them); MLRSA taking someone off a shift
-- whose timesheet day is approved, MLRSP off a shift in a submitted, approved or released payroll
-- run (any role); 42501 the wrong role or scope, or HR changing their own shifts.
--
-- Operational note (owner, 3 Dec 2026): no office rosters in the pilot company until after the
-- 17 Dec payroll run. Nothing in code enforces it.
-- Nothing here stores money.

-- ---------------------------------------------------------------------------
-- 1. Schema: a null contract for office rows
-- ---------------------------------------------------------------------------

alter table public.posts alter column contract_id drop not null;
alter table public.roster_requirements alter column contract_id drop not null;
alter table public.shifts alter column contract_id drop not null;

-- The four-column keys (organisation, post, contract, site) skip their check when the contract
-- is null, so requirements and shifts also point at (organisation, post, site).
alter table public.posts
  add constraint posts_org_id_site_key unique (organisation_id, id, site_id);
alter table public.roster_requirements
  add constraint roster_requirements_post_site_fkey foreign key (organisation_id, post_id, site_id)
    references public.posts (organisation_id, id, site_id);
alter table public.shifts
  add constraint shifts_post_site_fkey foreign key (organisation_id, post_id, site_id)
    references public.posts (organisation_id, id, site_id);

-- An office post never comes from contract headcount.
alter table public.posts
  add constraint posts_office_no_headcount
    check (contract_id is not null or headcount_requirement_id is null);

-- posts_open_name_key is per contract and site, and a null contract never collides, so office
-- posts get their own: one open post per name at each office.
create unique index posts_office_open_name_key
  on public.posts (site_id, private.rate_key_part(name))
  where status = 'open' and contract_id is null;

comment on column public.posts.contract_id is
  'The contract the post staffs. Null only at an office (slice HO.2): office posts are never billed.';
comment on column public.roster_requirements.contract_id is
  'The post''s contract, copied. Null only at an office (slice HO.2).';
comment on column public.shifts.contract_id is
  'The post''s contract, copied. Null only at an office (slice HO.2): no Work Unit is ever made from it.';

-- ---------------------------------------------------------------------------
-- 2. Guards: a contract at a client's site, none at an office
-- ---------------------------------------------------------------------------

drop trigger posts_refuse_office on public.posts;
drop trigger roster_requirements_refuse_office on public.roster_requirements;
drop trigger shifts_refuse_office on public.shifts;

-- BEFORE INSERT/UPDATE on posts, roster_requirements and shifts (ENABLE ALWAYS, so the secret
-- key and the database owner with triggers off are checked too):
-- * at an office the contract is null (MLHO4);
-- * at a client's site (or a site not found) the contract is required (MLHO8);
-- * a requirement's or shift's contract is its post's, compared null-safely (MLHO8). A post that
--   isn't found is left to the foreign keys, and so is this comparison when the database owner
--   writes with triggers off (session_replication_role = replica, as test seeds do), since it
--   only repeats what the foreign keys check then skip.
-- Named to run after each table's own guard (triggers fire in name order), so shifts_guard has
-- filled the shift's contract from the requirement first.
create function private.post_site_kind_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind text;
  v_post_found boolean := false;
  v_post_contract uuid;
begin
  select s.kind into v_kind
  from public.sites s
  where s.organisation_id = new.organisation_id and s.id = new.site_id;
  if v_kind = 'office' then
    if new.contract_id is not null then
      raise exception 'An office isn''t a client''s site, so its posts have no contract.'
        using errcode = 'MLHO4';
    end if;
  elsif new.contract_id is null then
    raise exception 'A post at a client''s site belongs to its contract.' using errcode = 'MLHO8';
  end if;

  if tg_table_name in ('roster_requirements', 'shifts')
    and current_setting('session_replication_role') <> 'replica' then
    select true, p.contract_id into v_post_found, v_post_contract
    from public.posts p
    where p.organisation_id = new.organisation_id and p.id = new.post_id;
    if coalesce(v_post_found, false) and new.contract_id is distinct from v_post_contract then
      raise exception 'This row''s contract isn''t its post''s.' using errcode = 'MLHO8';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.post_site_kind_guard() from public, anon, authenticated;

create trigger posts_site_kind_guard before insert or update of site_id, contract_id
  on public.posts
  for each row execute function private.post_site_kind_guard();
create trigger roster_requirements_site_kind_guard
  before insert or update of site_id, contract_id, post_id on public.roster_requirements
  for each row execute function private.post_site_kind_guard();
create trigger shifts_site_kind_guard before insert or update of site_id, contract_id, post_id
  on public.shifts
  for each row execute function private.post_site_kind_guard();

alter table public.posts enable always trigger posts_site_kind_guard;
alter table public.roster_requirements enable always trigger roster_requirements_site_kind_guard;
alter table public.shifts enable always trigger shifts_site_kind_guard;

-- ---------------------------------------------------------------------------
-- 3. Redeclared functions, each from its latest definition
-- ---------------------------------------------------------------------------

-- private.posts_guard: its latest definition (20261119160000_live_contract_changes.sql), unchanged
-- except for the office insert path (a post with no contract, at an office in use). Closing an
-- office post reuses the `metalira.post_closing` flag (close_office_post below).
create or replace function private.posts_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_kind text;
  v_site_status text;
  v_start date;
  v_end date;
  v_ending text := coalesce(current_setting('metalira.contract_ending', true), '');
  v_closing text := coalesce(current_setting('metalira.post_closing', true), '');
begin
  if tg_op = 'DELETE' then
    raise exception 'Posts are never deleted. Close the post instead.' using errcode = 'MLPO1';
  end if;

  if tg_op = 'INSERT' then
    -- Slice HO.2: a post with no contract is an office post (post_site_kind_guard refuses one
    -- anywhere else, for every path). It opens on any day, at an office in use.
    if new.contract_id is null then
      select s.kind, s.status into v_kind, v_site_status
      from public.sites s
      where s.id = new.site_id and s.organisation_id = new.organisation_id;
      if v_kind is distinct from 'office' then
        raise exception 'A post at a client''s site belongs to its contract.' using errcode = 'MLHO8';
      end if;
      if v_site_status = 'archived' then
        raise exception 'This office is archived. Restore it first.' using errcode = 'MLPO1';
      end if;
      if new.status <> 'open' then
        raise exception 'A new post is open.' using errcode = 'MLPO1';
      end if;
      return new;
    end if;
    select c.status, c.start_date, c.end_date into v_status, v_start, v_end
    from public.contracts c
    where c.id = new.contract_id and c.organisation_id = new.organisation_id;
    if v_status is distinct from 'active' then
      raise exception 'Posts are added to a live contract only.' using errcode = 'MLPO1';
    end if;
    if new.opened_on < v_start or (v_end is not null and new.opened_on > v_end) then
      raise exception 'A post opens inside the contract''s dates.' using errcode = 'MLPO1';
    end if;
    if new.status <> 'open' then
      raise exception 'A new post is open.' using errcode = 'MLPO1';
    end if;
    return new;
  end if;

  if (
    new.id, new.organisation_id, new.contract_id, new.site_id, new.headcount_requirement_id, new.name,
    new.role, new.band, new.unit, new.opened_on, new.created_at, new.created_by
  ) is distinct from (
    old.id, old.organisation_id, old.contract_id, old.site_id, old.headcount_requirement_id, old.name,
    old.role, old.band, old.unit, old.opened_on, old.created_at, old.created_by
  ) then
    raise exception 'A post never changes. Close it and add a new one.' using errcode = 'MLPO1';
  end if;
  if old.status = 'closed' and (
    new.status, new.closed_on, new.closed_reason
  ) is distinct from (
    old.status, old.closed_on, old.closed_reason
  ) then
    if new.status = 'closed' and new.closed_on < old.closed_on and (
      v_ending in (new.contract_id::text, '*')
      or (v_closing = new.id::text and new.closed_on >= private.org_today(new.organisation_id))
    ) then
      return new;
    end if;
    raise exception 'This post is closed and posts don''t reopen.' using errcode = 'MLPO1';
  end if;
  return new;
end;
$$;

revoke all on function private.posts_guard() from public, anon, authenticated;

-- private.post_day_requirement: its latest definition (20261120120000_roster_shifts.sql), with
-- contracts left-joined and an office branch: an office post has no contract and is staffed by its
-- own open dates and requirement. A client's post still needs its contract live that day.
create or replace function private.post_day_requirement(p_organisation_id uuid, p_post_id uuid, p_date date)
returns table (
  requirement_id uuid,
  post_id uuid,
  site_id uuid,
  contract_id uuid,
  post_name text,
  starts_at timestamptz,
  ends_at timestamptz,
  required_count integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, p.id, p.site_id, p.contract_id, p.name,
    (p_date + r.start_time) at time zone tz.zone,
    ((p_date + r.start_time) + make_interval(mins => r.duration_minutes)) at time zone tz.zone,
    r.required_count
  from public.posts p
  join public.roster_requirements r
    on r.post_id = p.id
    and r.organisation_id = p.organisation_id
    and r.effective_from <= p_date
    and (r.effective_to is null or r.effective_to >= p_date)
    and extract(isodow from p_date)::smallint = any (r.days_of_week)
  left join public.contracts c
    on c.id = p.contract_id and c.organisation_id = p.organisation_id
  cross join lateral (
    select coalesce(
      (select o.timezone from public.organisations o where o.id = p_organisation_id),
      'Africa/Lagos'
    ) as zone
  ) tz
  where p.organisation_id = p_organisation_id
    and p.id = p_post_id
    and p.opened_on <= p_date
    and (p.closed_on is null or p.closed_on >= p_date)
    and (
      -- Slice HO.2: an office post (no contract) is staffed by its own dates and requirement.
      (
        p.contract_id is null
        and exists (
          select 1 from public.sites s
          where s.organisation_id = p.organisation_id and s.id = p.site_id and s.kind = 'office'
        )
      )
      or (
        c.status in ('active', 'ended')
        and (c.go_live_date is null or c.go_live_date <= p_date)
        and (c.end_date is null or c.end_date >= p_date)
      )
    )
$$;

revoke all on function private.post_day_requirement(uuid, uuid, date) from public, anon, authenticated;

-- private.required_shifts: its only definition (20261119150000_posts_roster_requirements.sql),
-- with contracts left-joined and the same office branch. Rows for an office have a null
-- contract_id; every reader that counts contracts leaves those out.
create or replace function private.required_shifts(p_organisation_id uuid, p_from date, p_to date)
returns table (
  requirement_id uuid,
  post_id uuid,
  site_id uuid,
  contract_id uuid,
  post_name text,
  role text,
  band text,
  unit text,
  kind text,
  shift_date date,
  starts_at timestamptz,
  ends_at timestamptz,
  required_count integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
begin
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Choose a from date on or before the to date.' using errcode = '22023';
  end if;
  if p_to - p_from > 61 then
    raise exception 'Ask for 62 days or fewer at a time.' using errcode = '22023';
  end if;
  if p_organisation_id is null or not private.has_role(
    p_organisation_id, array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager']
  ) then
    return;
  end if;
  select coalesce(o.timezone, 'Africa/Lagos') into v_tz
  from public.organisations o
  where o.id = p_organisation_id;

  return query
  select r.id, p.id, p.site_id, p.contract_id, p.name, p.role, p.band, p.unit, p.kind,
    d.day,
    (d.day + r.start_time) at time zone v_tz,
    ((d.day + r.start_time) + make_interval(mins => r.duration_minutes)) at time zone v_tz,
    r.required_count
  from generate_series(p_from, p_to, interval '1 day') as g(ts)
  cross join lateral (select g.ts::date as day) d
  join public.roster_requirements r
    on r.organisation_id = p_organisation_id
    and r.effective_from <= d.day
    and (r.effective_to is null or r.effective_to >= d.day)
    and extract(isodow from d.day)::smallint = any (r.days_of_week)
  join public.posts p
    on p.id = r.post_id
    and p.organisation_id = r.organisation_id
    and p.opened_on <= d.day
    and (p.closed_on is null or p.closed_on >= d.day)
  left join public.contracts c
    on c.id = p.contract_id and c.organisation_id = p.organisation_id
  where
    -- Slice HO.2: an office post (no contract) is staffed by its own dates and requirement.
    (
      p.contract_id is null
      and exists (
        select 1 from public.sites s
        where s.organisation_id = p.organisation_id and s.id = p.site_id and s.kind = 'office'
      )
    )
    -- Ended contracts too: the dates bound them (posts and requirements close on the end
    -- date), so a night shift on the last day and past days stay visible after the job runs.
    or (
      c.status in ('active', 'ended')
      and (c.go_live_date is null or c.go_live_date <= d.day)
      and (c.end_date is null or c.end_date >= d.day)
    )
  order by d.day, r.start_time, p.name, p.id;
end;
$$;

-- private.shift_assignments_office_guard: its only definition (20261127090000_head_office.sql),
-- unchanged except that a shift at an office is never refused: MLHO6 is for clients' shifts.
create or replace function private.shift_assignments_office_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_office text;
begin
  if new.status is distinct from 'assigned' then
    return new;
  end if;
  -- Slice HO.2: an office's shift takes anyone, office staff and field workers alike (the
  -- roster flags someone not mapped there). Only a client's shift is refused.
  if exists (
    select 1 from public.sites s
    where s.organisation_id = new.organisation_id and s.id = new.site_id and s.kind = 'office'
  ) then
    return new;
  end if;
  select s.name into v_office
  from public.worker_assignments wa
  join public.sites s on s.organisation_id = wa.organisation_id and s.id = wa.site_id
  where wa.organisation_id = new.organisation_id
    and wa.worker_id = new.worker_id
    and s.kind = 'office'
    and wa.effective_from <= new.shift_date
    and (wa.effective_to is null or wa.effective_to >= new.shift_date)
  order by wa.effective_from desc
  limit 1;
  if v_office is not null then
    raise exception 'This person is mapped to %. Map them to the client site first.', v_office
      using errcode = 'MLHO6';
  end if;
  return new;
end;
$$;

-- private.release_shifts_for_office: its only definition (20261127090000_head_office.sql),
-- unchanged except that it releases shifts at clients' sites only: someone moved to an office
-- keeps their office shifts. It also keeps (skips, never removes) a client shift whose day is
-- approved or in a submitted, approved or released payroll run: remove_assignment's MLRSA and
-- MLRSP checks (money re-review L2). Kept shifts come back in the same array marked
-- `"kept": true` (so save_worker_mapping and bulk_map_workers pass them on unchanged, and the
-- screen says "N client shifts kept (approved or in payroll)"), and the audit row counts them.
create or replace function private.release_shifts_for_office(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_from date
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_released jsonb;
  v_kept jsonb;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'hr']) then
    raise exception 'Only an owner, an admin or HR can change employee records.'
      using errcode = '42501';
  end if;
  -- Security re-check L1: only for someone mapped to an office from that day.
  if p_from is null or not exists (
    select 1
    from public.worker_assignments wa
    join public.sites s on s.organisation_id = wa.organisation_id and s.id = wa.site_id
    where wa.organisation_id = p_organisation_id and wa.worker_id = p_worker_id
      and s.kind = 'office'
      and wa.effective_from <= p_from
      and (wa.effective_to is null or wa.effective_to >= p_from)
  ) then
    raise exception 'That employee isn''t mapped to an office from that day.' using errcode = 'MLHO7';
  end if;

  with released as (
    update public.shift_assignments a
    set status = 'removed',
      removed_reason = 'Mapped to an office from ' || to_char(p_from, 'FMDD Mon YYYY') || '.'
    where a.organisation_id = p_organisation_id
      and a.worker_id = p_worker_id
      and a.status = 'assigned'
      and a.shift_date >= greatest(p_from, private.org_today(p_organisation_id))
      -- Slice HO.2: office shifts stay; only shifts at clients' sites are released.
      and exists (
        select 1 from public.sites cs
        where cs.organisation_id = a.organisation_id and cs.id = a.site_id and cs.kind = 'client'
      )
      -- Money re-review L2: a decided or paid day keeps its shift (as remove_assignment's
      -- MLRSA and MLRSP).
      and not exists (
        select 1 from public.timesheet_lines l
        where l.organisation_id = a.organisation_id
          and l.shift_assignment_id = a.id
          and l.status = 'approved'
      )
      and not exists (
        select 1 from public.payroll_runs r
        where r.organisation_id = a.organisation_id
          and r.status in ('review', 'approved', 'released')
          and a.shift_date between r.period_start and r.period_end
          and (
            r.kind = 'regular'
            or exists (
              select 1 from public.payroll_run_workers rw
              where rw.organisation_id = a.organisation_id
                and rw.run_id = r.id and rw.worker_id = a.worker_id
            )
          )
      )
    returning a.id, a.shift_date, a.site_id
  )
  select coalesce(
    jsonb_agg(jsonb_build_object(
      'assignment_id', r.id, 'shift_date', r.shift_date, 'site_id', r.site_id,
      'site_name', s.name
    ) order by r.shift_date, r.id),
    '[]'::jsonb
  )
  into v_released
  from released r
  left join public.sites s on s.organisation_id = p_organisation_id and s.id = r.site_id;

  -- Money re-review L2: the client shifts from that day still assigned are the ones kept (every
  -- other one was just released).
  select coalesce(
    jsonb_agg(jsonb_build_object(
      'assignment_id', a.id, 'shift_date', a.shift_date, 'site_id', a.site_id,
      'site_name', s.name, 'kept', true
    ) order by a.shift_date, a.id),
    '[]'::jsonb
  )
  into v_kept
  from public.shift_assignments a
  join public.sites s
    on s.organisation_id = a.organisation_id and s.id = a.site_id and s.kind = 'client'
  where a.organisation_id = p_organisation_id
    and a.worker_id = p_worker_id
    and a.status = 'assigned'
    and a.shift_date >= greatest(p_from, private.org_today(p_organisation_id));

  if jsonb_array_length(v_released) > 0 or jsonb_array_length(v_kept) > 0 then
    perform private.log_audit_impl(
      p_organisation_id, 'roster.office_mapping_released', 'workers', p_worker_id, null,
      jsonb_build_object(
        'from', p_from,
        'count', jsonb_array_length(v_released),
        'assignment_ids', coalesce(
          (select jsonb_agg(x -> 'assignment_id') from jsonb_array_elements(v_released) x),
          '[]'::jsonb
        ),
        'kept', jsonb_array_length(v_kept),
        'kept_assignment_ids', coalesce(
          (select jsonb_agg(x -> 'assignment_id') from jsonb_array_elements(v_kept) x),
          '[]'::jsonb
        )
      ),
      null
    );
  end if;
  return v_released || v_kept;
end;
$$;

-- private.record_punch: its latest definition (20261203140000_phase_6_followups.sql, the 6.10b
-- window rule kept exactly), unchanged except for one block: a clock-in at an office the worker is
-- mapped to meets their assigned shift at that same office. It never meets a shift elsewhere (a
-- leftover client shift), as before.
create or replace function private.record_punch(
  p_expected_organisation_id uuid,
  p_expected_worker_id uuid,
  p_client_event_id uuid,
  p_kind text,
  p_device_time timestamptz,
  p_sent_device_time timestamptz,
  p_elapsed_ms bigint,
  p_site_id uuid,
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_m double precision,
  p_outside_reason text,
  p_outside_note text,
  p_has_selfie boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_org uuid;
  v_worker uuid;
  v_status public.worker_status;
  v_existing public.punches;
  v_hash text;
  v_note text := nullif(btrim(p_outside_note), '');
  v_received timestamptz := now();
  v_recorded timestamptz;
  v_time_source text;
  v_drift integer;
  v_has_point boolean;
  v_point extensions.geography;
  v_accuracy integer;
  v_prev public.punches;
  v_asg_id uuid;
  v_asg_shift uuid;
  v_asg_site uuid;
  v_asg_start timestamptz;
  v_asg_end timestamptz;
  v_site uuid;
  v_result text := 'unknown';
  v_distance integer;
  v_selfie boolean := false;
  v_grace integer;
  v_flags text[];
  v_reason text;
  v_today date;
  v_row public.punches;
  v_at_office boolean := false;
  v_punch_date date;
  v_window_from date;
  v_window_to date;
begin
  if v_uid is null then
    raise exception 'Sign in to the worker app to clock in.' using errcode = '42501';
  end if;

  -- The caller's own worker login, in the company the phone's queue belongs to.
  select m.organisation_id, m.worker_id, w.status into v_org, v_worker, v_status
  from public.memberships m
  join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  where m.user_id = v_uid
    and m.role = 'worker'
    and m.worker_id is not null
    and m.organisation_id = p_expected_organisation_id
    and m.worker_id = p_expected_worker_id;
  if v_worker is null then
    if exists (
      select 1 from public.memberships m
      where m.user_id = v_uid and m.role = 'worker' and m.worker_id is not null
    ) then
      raise exception 'This punch was saved by someone else on this phone.' using errcode = 'MLPU9';
    end if;
    raise exception 'Only a worker can clock in, signed in to the worker app.' using errcode = 'MLPU1';
  end if;

  if p_client_event_id is null or p_kind is null or p_kind not in ('in', 'out')
    or p_device_time is null
    or p_device_time not between '2020-01-01 00:00:00+00' and '2100-01-01 00:00:00+00'
    or (p_sent_device_time is not null
      and p_sent_device_time not between '2020-01-01 00:00:00+00' and '2100-01-01 00:00:00+00')
    or (p_elapsed_ms is not null and abs(p_elapsed_ms) > 1000000000000) then
    raise exception 'This punch is incomplete.' using errcode = 'MLPU5';
  end if;

  perform set_config('metalira.audit_channel', 'worker_app', true);
  -- One punch at a time per worker: sequencing, the rate limit and idempotency see each other.
  perform pg_advisory_xact_lock(hashtextextended('punches:' || v_worker::text, 0));

  v_hash := md5(concat_ws('|',
    p_kind,
    (extract(epoch from p_device_time) * 1000)::bigint,
    coalesce(p_site_id::text, '-'),
    coalesce(round(p_latitude::numeric, 6)::text, '-'),
    coalesce(round(p_longitude::numeric, 6)::text, '-'),
    coalesce(round(p_accuracy_m::numeric)::text, '-'),
    coalesce(p_outside_reason, '-'),
    coalesce(v_note, '-'),
    coalesce(p_has_selfie, false)::text
  ));

  -- Idempotency: the same event sent again gets the row it made.
  select p.* into v_existing
  from public.punches p
  where p.organisation_id = v_org and p.worker_id = v_worker
    and p.client_event_id = p_client_event_id;
  if found then
    if v_existing.payload_hash <> v_hash then
      raise exception 'A different punch was already sent under this id.' using errcode = 'MLPU2';
    end if;
    return jsonb_build_object(
      'id', v_existing.id,
      'duplicate', true,
      'kind', v_existing.kind,
      'recorded_at', v_existing.recorded_at,
      'geofence_result', v_existing.geofence_result,
      'distance_m', v_existing.distance_m,
      'flags', to_jsonb(v_existing.flags),
      'selfie_wanted', v_existing.selfie_expected and v_existing.selfie_path is null
        and v_existing.selfie_deleted_at is null
    );
  end if;

  if v_status = 'ended' then
    raise exception 'You have left this company, so you can''t clock in.' using errcode = 'MLPU3';
  end if;
  if not private.org_shifts_enabled(v_org) then
    raise exception 'Clock-in is switched off for your company.' using errcode = 'MLPU4';
  end if;

  -- Values.
  v_has_point := p_latitude is not null and p_longitude is not null;
  if (p_latitude is null) <> (p_longitude is null)
    or (v_has_point and (
      p_latitude not between -90 and 90 or p_longitude not between -180 and 180
      or p_latitude = 'NaN'::double precision or p_longitude = 'NaN'::double precision
    ))
    or (p_accuracy_m is not null and (p_accuracy_m < 0 or p_accuracy_m = 'NaN'::double precision))
    or (p_outside_reason is not null
      and p_outside_reason not in ('gate_locked', 'errand', 'location_wrong', 'other'))
    or (v_note is not null and not private.punch_note_ok(v_note))
    or (v_note is not null and p_outside_reason is null) then
    raise exception 'This punch has values that aren''t valid.' using errcode = 'MLPU5';
  end if;

  if not private.worker_has_consent(v_org, v_worker, 'location') then
    raise exception 'Agree to share your location first, or ask your supervisor to clock you in.'
      using errcode = 'MLPU6';
  end if;

  -- At most 20 punches an hour per worker.
  if (
    select count(*) from public.punches p
    where p.worker_id = v_worker and p.received_at > v_received - interval '1 hour'
      and p.kind in ('in', 'out')
  ) >= 20 then
    raise exception 'Too many punches in the last hour. Try again later.' using errcode = 'MLPU8';
  end if;

  -- Time.
  select t.recorded_at, t.time_source into v_recorded, v_time_source
  from private.punch_corrected_time(p_device_time, p_sent_device_time, p_elapsed_ms, v_received) t;
  v_drift := round(extract(epoch from (p_device_time - v_recorded)))::integer;

  -- The punch before this one, by the time it happened.
  select p.* into v_prev
  from public.punches p
  where p.worker_id = v_worker and p.organisation_id = v_org and p.recorded_at <= v_recorded
    and p.kind in ('in', 'out')
  order by p.recorded_at desc, p.created_at desc
  limit 1;

  -- The shift. A clock-out belongs to its open clock-in's shift when it has one.
  if p_kind = 'out' and v_prev.kind = 'in' and v_prev.shift_assignment_id is not null
    and v_prev.recorded_at > v_recorded - interval '20 hours' then
    select a.id, a.shift_id, a.site_id, a.starts_at, a.ends_at
    into v_asg_id, v_asg_shift, v_asg_site, v_asg_start, v_asg_end
    from public.shift_assignments a
    where a.organisation_id = v_org and a.id = v_prev.shift_assignment_id;
  end if;
  -- Slice 6.11 (money review M1): a clock-in at an office the worker is mapped to is office
  -- work. It never matches a shift at another site (a leftover client shift), so it can't
  -- become a Work Unit there.
  -- (Round 2, L2: mapped there on the company's own today. L4: a clock-out naming no site that
  -- closes an office clock-in with no shift is office work too.)
  -- Slice 6.10: mapped there on the punch's own day in the company's time zone (an offline punch
  -- synced after midnight, or after the mapping changed, is judged on the day it was made).
  -- 6.10 follow-up (security review L4, then PR #122 review M1): the office check runs on that
  -- real day only, and only when the day is inside the window the site check below accepts (the
  -- company's today, one day either side; both checks use v_window_from and v_window_to). A punch
  -- made outside the window is never office work: it goes through the shift match and the
  -- MLPU7 site check like any other punch, so a backdated punch can't use an office mapping to
  -- skip the shift it was rostered on (nor its late and early checks).
  v_today := private.org_today(v_org);
  v_window_from := v_today - 1;
  v_window_to := v_today + 1;
  v_punch_date := (v_recorded at time zone coalesce(
    (select o.timezone from public.organisations o where o.id = v_org), 'Africa/Lagos'
  ))::date;
  if p_site_id is not null then
    v_at_office := v_punch_date between v_window_from and v_window_to and exists (
      select 1
      from public.sites s
      join public.worker_assignments wa
        on wa.organisation_id = s.organisation_id and wa.site_id = s.id
      where s.organisation_id = v_org and s.id = p_site_id and s.kind = 'office'
        and wa.worker_id = v_worker
        and wa.effective_from <= v_punch_date
        and (wa.effective_to is null or wa.effective_to >= v_punch_date)
    );
  elsif p_kind = 'out' and v_prev.kind = 'in' and v_prev.shift_assignment_id is null
    and v_prev.recorded_at > v_recorded - interval '20 hours' then
    v_at_office := exists (
      select 1 from public.sites s
      where s.organisation_id = v_org and s.id = v_prev.site_id and s.kind = 'office'
    );
  end if;
  -- Slice HO.2: an office clock-in meets the worker's assigned shift at that same office (so
  -- late, early and overtime are judged against it, as at a client's site), and never a shift
  -- anywhere else. With none, it stays office work with no shift, as before.
  if v_asg_id is null and v_at_office and p_site_id is not null then
    select a.id, a.shift_id, a.site_id, a.starts_at, a.ends_at
    into v_asg_id, v_asg_shift, v_asg_site, v_asg_start, v_asg_end
    from public.shift_assignments a
    where a.organisation_id = v_org
      and a.worker_id = v_worker
      and a.site_id = p_site_id
      and a.status = 'assigned'
      and v_recorded >= a.starts_at - interval '2 hours'
      and v_recorded <= a.ends_at + interval '4 hours'
    order by exists (
        select 1 from public.roster_publications rp
        where rp.organisation_id = a.organisation_id
          and rp.site_id = a.site_id
          and rp.week_start = a.shift_date - (extract(isodow from a.shift_date)::integer - 1)
          and rp.snapshot @> jsonb_build_array(jsonb_build_object('a', a.id::text))
      ) desc,
      abs(extract(epoch from (v_recorded - a.starts_at))), a.starts_at
    limit 1;
  end if;
  if v_asg_id is null and not v_at_office then
    select a.id, a.shift_id, a.site_id, a.starts_at, a.ends_at
    into v_asg_id, v_asg_shift, v_asg_site, v_asg_start, v_asg_end
    from public.shift_assignments a
    where a.organisation_id = v_org
      and a.worker_id = v_worker
      and a.status = 'assigned'
      and v_recorded >= a.starts_at - interval '2 hours'
      and v_recorded <= a.ends_at + interval '4 hours'
    -- A published assignment (slice 3.3) before an unpublished one, then the nearest start.
    order by exists (
        select 1 from public.roster_publications rp
        where rp.organisation_id = a.organisation_id
          and rp.site_id = a.site_id
          and rp.week_start = a.shift_date - (extract(isodow from a.shift_date)::integer - 1)
          and rp.snapshot @> jsonb_build_array(jsonb_build_object('a', a.id::text))
      ) desc,
      abs(extract(epoch from (v_recorded - a.starts_at))), a.starts_at
    limit 1;
  end if;

  -- The site: the shift's; else one the worker is mapped to or rostered at (never another
  -- company's); else, for a clock-out, the clock-in's.
  -- (6.10 follow-up: v_today and the window are set above, before the office check.)
  if v_asg_id is not null then
    v_site := v_asg_site;
  elsif p_site_id is not null then
    if not exists (
      select 1 from public.worker_assignments wa
      where wa.organisation_id = v_org and wa.worker_id = v_worker and wa.site_id = p_site_id
        and wa.effective_from <= v_window_to
        and (wa.effective_to is null or wa.effective_to >= v_window_from)
    ) and not exists (
      select 1 from public.shift_assignments a
      where a.organisation_id = v_org and a.worker_id = v_worker and a.site_id = p_site_id
        and a.shift_date between v_today - 2 and v_today + 1
    ) then
      raise exception 'You aren''t working at that site.' using errcode = 'MLPU7';
    end if;
    v_site := p_site_id;
  elsif p_kind = 'out' and v_prev.kind = 'in' then
    v_site := v_prev.site_id;
  end if;

  -- Where.
  if v_has_point then
    v_point := extensions.st_setsrid(
      extensions.st_makepoint(p_longitude, p_latitude), 4326
    )::extensions.geography;
    v_accuracy := least(round(coalesce(p_accuracy_m, 0)), 100000)::integer;
    if v_site is not null then
      v_result := coalesce(private.site_geofence_check(v_org, v_site, v_point, v_accuracy), 'unknown');
      select round(extensions.st_distance(coalesce(s.centre, s.geofence), v_point))::integer
      into v_distance
      from public.sites s
      where s.organisation_id = v_org and s.id = v_site
        and coalesce(s.centre, s.geofence) is not null;
    end if;
  end if;
  if v_result in ('outside', 'near') then
    v_reason := p_outside_reason;
  else
    v_reason := null;
    v_note := null;
  end if;

  -- The selfie: clock-ins only, and only with the worker's consent.
  v_selfie := p_kind = 'in' and coalesce(p_has_selfie, false)
    and private.worker_has_consent(v_org, v_worker, 'selfie');

  select o.late_grace_minutes into v_grace from public.organisations o where o.id = v_org;
  v_flags := private.punch_flags(
    p_kind, v_result, v_has_point, v_selfie, v_asg_start, v_asg_end, v_grace,
    v_recorded, v_received, v_drift, v_time_source, v_prev.kind, v_prev.recorded_at
  );
  -- Slice 6.11 (security review M1): a clock-in at an office with no geofence yet is recorded
  -- (never refused) and flagged, so the unchecked location is seen.
  if v_site is not null and exists (
    select 1 from public.sites s
    where s.organisation_id = v_org and s.id = v_site and s.kind = 'office' and s.geofence is null
  ) then
    v_flags := v_flags || 'no_geofence'::text;
  end if;

  insert into public.punches (
    organisation_id, worker_id, kind, source, recorded_by_user, client_event_id,
    shift_assignment_id, shift_id, site_id, device_time, received_at, recorded_at, time_source,
    clock_drift_seconds, location, accuracy_m, distance_m, geofence_result, outside_reason,
    outside_note, selfie_expected, flags, payload_hash
  ) values (
    v_org, v_worker, p_kind, 'self', v_uid, p_client_event_id,
    v_asg_id, v_asg_shift, v_site, p_device_time, v_received, v_recorded, v_time_source,
    v_drift, v_point, case when v_has_point then v_accuracy end, v_distance, v_result, v_reason,
    v_note, v_selfie, v_flags, v_hash
  )
  returning * into v_row;

  return jsonb_build_object(
    'id', v_row.id,
    'duplicate', false,
    'kind', v_row.kind,
    'recorded_at', v_row.recorded_at,
    'geofence_result', v_row.geofence_result,
    'distance_m', v_row.distance_m,
    'flags', to_jsonb(v_row.flags),
    'selfie_wanted', v_row.selfie_expected
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Who manages which roster
-- ---------------------------------------------------------------------------

-- The offices of the companies where the caller is HR (trusted sessions only, as
-- private.role_org_ids). A set computed once per statement, for policies.
create function private.hr_office_site_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select s.id
  from public.sites s
  where s.kind = 'office'
    and s.organisation_id in (select private.role_org_ids(array['hr']))
$$;

revoke all on function private.hr_office_site_ids() from public, anon;
grant execute on function private.hr_office_site_ids() to authenticated, service_role;

-- How the caller may manage one site's roster:
--   'all'    owner, admin or ops_manager (any site, as before);
--   'office' HR at one of the company's offices;
--   'team'   a line manager (any manager role someone reports to) at an office in
--            private.line_manager_site_ids: their reportees only, never themselves;
--   null     anyone else, any client's site for HR and line managers, an unknown site, or an
--            untrusted session.
-- A line manager's assign and remove at their team's clients' sites stay with
-- private.roster_may_assign, as before; copying and publishing need a scope here.
create function private.roster_site_scope(p_organisation_id uuid, p_site_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_kind text;
begin
  if private.session_uid() is null or p_organisation_id is null or p_site_id is null then
    return null;
  end if;
  select s.kind into v_kind
  from public.sites s
  where s.organisation_id = p_organisation_id and s.id = p_site_id;
  if v_kind is null then
    return null;
  end if;
  if private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    return 'all';
  end if;
  if v_kind <> 'office' then
    return null;
  end if;
  if private.has_role(p_organisation_id, array['hr']) then
    return 'office';
  end if;
  if private.is_line_manager_in(p_organisation_id)
    and p_site_id in (select private.line_manager_site_ids()) then
    return 'team';
  end if;
  return null;
end;
$$;

revoke all on function private.roster_site_scope(uuid, uuid) from public, anon, authenticated;

-- The caller's scope at a site, or a refusal: 42501 for a role with no roster at all or no scope
-- at this site, P0002 for a site that isn't the company's. Roles are checked before the site, so
-- a caller without them learns nothing about it.
create function private.require_site_roster_role(p_organisation_id uuid, p_site_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_kind text;
  v_scope text;
begin
  if private.session_uid() is null or p_organisation_id is null or not (
    private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'hr'])
    or private.is_line_manager_in(p_organisation_id)
  ) then
    raise exception 'Your role can''t change rosters.' using errcode = '42501';
  end if;
  select s.kind into v_kind
  from public.sites s
  where s.id = p_site_id and s.organisation_id = p_organisation_id;
  if v_kind is null then
    raise exception 'That site wasn''t found.' using errcode = 'P0002';
  end if;
  v_scope := private.roster_site_scope(p_organisation_id, p_site_id);
  if v_scope is null then
    if v_kind = 'office' then
      raise exception 'You can change only your team''s office rosters. Ask HR.' using errcode = '42501';
    end if;
    if private.has_role(p_organisation_id, array['hr']) then
      raise exception 'HR changes office rosters only. Ask ops about a client''s site.'
        using errcode = '42501';
    end if;
    raise exception 'Copying and publishing a client''s roster is for ops. Ask your operations manager.'
      using errcode = '42501';
  end if;
  return v_scope;
end;
$$;

revoke all on function private.require_site_roster_role(uuid, uuid) from public, anon, authenticated;

-- private.copy_last_week: its latest definition (20261127090000_head_office.sql), unchanged
-- except for the role check (private.require_site_roster_role) and, in a line manager's team
-- scope, skipping anyone who isn't their reportee (MLRSM) instead of copying them: counted in
-- `outside_team`, never named.
create or replace function private.copy_last_week(
  p_organisation_id uuid,
  p_site_id uuid,
  p_week_start date,
  p_dry_run boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_source record;
  v_target date;
  v_shift_id uuid;
  v_copied integer := 0;
  v_already integer := 0;
  v_total integer := 0;
  v_skipped jsonb := '[]'::jsonb;
  v_code text;
  v_message text;
  v_result jsonb;
  v_existing uuid;
  v_required integer;
  v_leave record;
  v_lock_worker uuid;
  v_scope text;
  v_outside integer := 0;
begin
  -- Slice HO.2: owner, admin and ops_manager anywhere; HR at an office; a line manager at their
  -- team's office (reportees only, below).
  v_scope := private.require_site_roster_role(p_organisation_id, p_site_id);
  if p_week_start is null or extract(isodow from p_week_start) <> 1 then
    raise exception 'A roster week starts on a Monday.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.sites s where s.id = p_site_id and s.organisation_id = p_organisation_id
  ) then
    raise exception 'That site wasn''t found.' using errcode = 'P0002';
  end if;
  -- One copy per site at a time.
  perform pg_advisory_xact_lock(hashtextextended('roster_copy:' || p_site_id::text, 0));

  -- Slice 4.5: every source worker's leave lock, shared, up front and in worker order (the guard
  -- takes the same key per insert; HR's approval takes it exclusively). Taking them all first, in
  -- one order, keeps two copies and two approvals from waiting on each other in a cycle.
  for v_lock_worker in
    select distinct a.worker_id
    from public.shift_assignments a
    where a.organisation_id = p_organisation_id
      and a.site_id = p_site_id
      and a.status = 'assigned'
      and a.shift_date between p_week_start - 7 and p_week_start - 1
    order by a.worker_id
  loop
    perform pg_advisory_xact_lock_shared(hashtextextended('leave_requests:' || v_lock_worker::text, 0));
  end loop;

  begin
    for v_source in
      select a.worker_id, s.post_id, s.shift_date, p.name as post_name,
        w.first_name || ' ' || w.last_name as worker_name
      from public.shift_assignments a
      join public.shifts s on s.id = a.shift_id and s.organisation_id = a.organisation_id
      join public.posts p on p.id = s.post_id and p.organisation_id = a.organisation_id
      join public.workers w on w.id = a.worker_id and w.organisation_id = a.organisation_id
      where a.organisation_id = p_organisation_id
        and a.site_id = p_site_id
        and a.status = 'assigned'
        and a.shift_date between p_week_start - 7 and p_week_start - 1
      order by a.shift_date, a.starts_at, p.name, w.last_name, w.first_name, a.id
      limit 1000
    loop
      v_total := v_total + 1;
      v_target := v_source.shift_date + 7;

      -- Slice HO.2: a line manager copies their own team only, never themselves. The others are
      -- only counted (security review L2: no names or ids of people outside their team).
      if v_scope = 'team' and (
        v_source.worker_id not in (select private.my_reportee_ids())
        or v_source.worker_id in (select private.my_worker_ids())
      ) then
        v_outside := v_outside + 1;
        continue;
      end if;

      -- Slice 4.5: approved leave on the target day.
      v_leave := null;
      select r.start_date, r.end_date into v_leave
      from public.leave_requests r
      where r.organisation_id = p_organisation_id
        and r.worker_id = v_source.worker_id
        and r.status = 'approved'
        and v_target between r.start_date and r.end_date
      limit 1;
      if v_leave.start_date is not null then
        v_skipped := v_skipped || jsonb_build_object(
          'post_id', v_source.post_id,
          'post_name', v_source.post_name,
          'shift_date', v_target,
          'worker_id', v_source.worker_id,
          'worker_name', v_source.worker_name,
          'code', 'MLRSL',
          'reason', 'On approved leave ' || private.leave_short_range(v_leave.start_date, v_leave.end_date) || '.'
        );
        continue;
      end if;

      -- The cheap refusals in plain SQL first (no subtransaction): already on the shift, or the
      -- shift already full by the requirement in force. The block below stays as the backstop.
      select s.id into v_existing
      from public.shifts s
      where s.post_id = v_source.post_id and s.shift_date = v_target
        and s.organisation_id = p_organisation_id;
      if v_existing is not null then
        if exists (
          select 1 from public.shift_assignments a
          where a.organisation_id = p_organisation_id
            and a.shift_id = v_existing and a.worker_id = v_source.worker_id
            and a.status = 'assigned'
        ) then
          v_already := v_already + 1;
          continue;
        end if;
        select r.required_count into v_required
        from private.post_day_requirement(p_organisation_id, v_source.post_id, v_target) r;
        if v_required is not null and (
          select count(*) from public.shift_assignments a
          where a.organisation_id = p_organisation_id
            and a.shift_id = v_existing and a.status = 'assigned'
        ) >= v_required then
          v_skipped := v_skipped || jsonb_build_object(
            'post_id', v_source.post_id,
            'post_name', v_source.post_name,
            'shift_date', v_target,
            'worker_id', v_source.worker_id,
            'worker_name', v_source.worker_name,
            'code', 'MLRS4',
            'reason', format('%s on %s already has the %s %s it needs.', v_source.post_name,
              to_char(v_target, 'FMDy FMDD Mon'), v_required,
              case when v_required = 1 then 'person' else 'people' end)
          );
          continue;
        end if;
      end if;

      begin
        v_shift_id := private.materialise_shift(p_organisation_id, v_source.post_id, v_target);
        insert into public.shift_assignments (
          organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at
        )
        values (
          p_organisation_id, v_shift_id, p_site_id, v_target, v_source.worker_id,
          now(), now() + interval '1 minute'
        );
        v_copied := v_copied + 1;
      exception
        when sqlstate 'MLRS7' then
          v_already := v_already + 1;
        when sqlstate 'MLRS1' or sqlstate 'MLRS2' or sqlstate 'MLRS3' or sqlstate 'MLRS4'
          or sqlstate 'MLRS5' or sqlstate 'MLRS6' or sqlstate 'MLRS9' or sqlstate 'MLRSL'
          or sqlstate 'MLHO6' or sqlstate '23P01' or sqlstate '23505' then
          get stacked diagnostics v_code = returned_sqlstate, v_message = message_text;
          if v_code = '23P01' then
            v_code := 'MLRS5';
            v_message := v_source.worker_name || ' is already on an overlapping shift.';
          elsif v_code = '23505' then
            v_code := 'MLRS7';
            v_message := v_source.worker_name || ' is already on this shift.';
          end if;
          v_skipped := v_skipped || jsonb_build_object(
            'post_id', v_source.post_id,
            'post_name', v_source.post_name,
            'shift_date', v_target,
            'worker_id', v_source.worker_id,
            'worker_name', v_source.worker_name,
            'code', v_code,
            'reason', v_message
          );
      end;
    end loop;

    v_result := jsonb_build_object(
      'week_start', p_week_start,
      'source', v_total,
      'copied', v_copied,
      'already', v_already,
      'skipped', v_skipped,
      -- Slice HO.2: shifts of people outside a line manager's team, not copied (MLRSM).
      'outside_team', v_outside,
      'dry_run', coalesce(p_dry_run, false)
    );

    if coalesce(p_dry_run, false) then
      -- Undo everything above; v_result survives (variables aren't transactional).
      raise exception 'dry run' using errcode = 'MLRSD';
    end if;
  exception
    when sqlstate 'MLRSD' then
      return v_result;
  end;

  if v_copied > 0 then
    perform private.log_audit_impl(
      p_organisation_id, 'roster.week_copied', 'sites', p_site_id, null,
      jsonb_build_object(
        'week_start', p_week_start, 'copied', v_copied, 'already', v_already,
        'skipped', jsonb_array_length(v_skipped), 'outside_team', v_outside
      ),
      null
    );
  end if;
  return v_result;
end;
$$;

-- private.roster_publish_check: its only definition (20261120180000_roster_publications.sql),
-- with the site's roster scope instead of the three roster roles. publish_roster,
-- roster_notice_targets and roster_publication_status all check through it.
create or replace function private.roster_publish_check(
  p_organisation_id uuid,
  p_site_id uuid,
  p_week_start date
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  -- Slice HO.2: the site's roster scope (owner, admin, ops_manager; HR at an office; a line
  -- manager at their team's office). roster_publication_status reads through this check.
  perform private.require_site_roster_role(p_organisation_id, p_site_id);
  if p_week_start is null or extract(isodow from p_week_start) <> 1 then
    raise exception 'A roster week starts on a Monday.' using errcode = '22023';
  end if;
  select s.status into v_status
  from public.sites s
  where s.id = p_site_id and s.organisation_id = p_organisation_id;
  if v_status is null then
    raise exception 'That site wasn''t found.' using errcode = 'P0002';
  end if;
  return v_status;
end;
$$;

-- private.publish_roster: its only definition (20261120180000_roster_publications.sql),
-- unchanged except that a line manager's publish (team scope) is refused when the week has
-- anyone outside their team (MLRPT), the dry run included.
create or replace function private.publish_roster(
  p_organisation_id uuid,
  p_site_id uuid,
  p_week_start date,
  p_dry_run boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_site_status text;
  v_today date;
  v_prev public.roster_publications%rowtype;
  v_snapshot jsonb;
  v_open integer;
  v_assigned integer;
  v_affected jsonb;
  v_counts jsonb;
  v_id uuid;
  v_version integer;
  v_published_at timestamptz;
  v_site_name text;
  v_zone text;
  v_scope text;
begin
  v_site_status := private.roster_publish_check(p_organisation_id, p_site_id, p_week_start);
  v_scope := private.roster_site_scope(p_organisation_id, p_site_id);
  v_today := private.org_today(p_organisation_id);
  if p_week_start + 6 < v_today then
    raise exception 'This week has passed. Publish this week or a later one.' using errcode = 'MLRP1';
  end if;
  if v_site_status = 'archived' then
    raise exception 'This site is archived. Rosters are for sites in use.' using errcode = 'MLRS3';
  end if;

  -- Exclusive with assign (shared) and copy (exclusive) on this site, so the snapshot is one
  -- consistent roster, and two publishes of one week take turns.
  perform pg_advisory_xact_lock(hashtextextended('roster_copy:' || p_site_id::text, 0));

  select * into v_prev
  from public.roster_publications p
  where p.organisation_id = p_organisation_id and p.site_id = p_site_id
    and p.week_start = p_week_start
  order by p.version desc
  limit 1;

  v_snapshot := private.roster_week_snapshot(p_organisation_id, p_site_id, p_week_start);
  v_assigned := jsonb_array_length(v_snapshot);

  -- Slice HO.2: a line manager publishes their own team's week only. Anyone else on it, now or
  -- in the version before, means HR publishes it (MLRPT).
  if v_scope = 'team' and exists (
    select 1
    from jsonb_array_elements(v_snapshot || coalesce(v_prev.snapshot, '[]'::jsonb)) e
    where (e ->> 'w')::uuid not in (select private.my_reportee_ids())
      or (e ->> 'w')::uuid in (select private.my_worker_ids())
  ) then
    raise exception 'This week has people outside your team. Ask HR to publish it.'
      using errcode = 'MLRPT';
  end if;

  -- Places still open: each staffed post-day's people required now, less those assigned.
  select coalesce(sum(greatest(r.required_count - coalesce(c.n, 0), 0)), 0)::integer into v_open
  from private.required_shifts(p_organisation_id, p_week_start, p_week_start + 6) r
  left join lateral (
    select count(*) as n
    from jsonb_array_elements(v_snapshot) e
    where (e ->> 'p')::uuid = r.post_id and (e ->> 'd')::date = r.shift_date
  ) c on true
  where r.site_id = p_site_id;

  v_affected := private.roster_affected_workers(
    p_organisation_id,
    case when v_prev.id is null then '[]'::jsonb else v_prev.snapshot end,
    v_snapshot
  );
  v_counts := private.roster_affected_counts(v_affected);

  select s.name, coalesce(o.timezone, 'Africa/Lagos') into v_site_name, v_zone
  from public.sites s
  join public.organisations o on o.id = s.organisation_id
  where s.id = p_site_id;

  if v_prev.id is not null and jsonb_array_length(v_affected) = 0 and not coalesce(p_dry_run, false) then
    raise exception 'Nothing has changed since version % was published.', v_prev.version
      using errcode = 'MLRP2';
  end if;

  if not coalesce(p_dry_run, false) then
    insert into public.roster_publications (
      organisation_id, site_id, week_start, version, snapshot, assigned_count, open_count
    )
    values (p_organisation_id, p_site_id, p_week_start, 1, v_snapshot, v_assigned, v_open)
    returning id, version, published_at into v_id, v_version, v_published_at;

    perform private.log_audit_impl(
      p_organisation_id, 'roster.published', 'roster_publications', v_id, null,
      jsonb_build_object(
        'site_id', p_site_id, 'week_start', p_week_start, 'version', v_version,
        'assigned', v_assigned, 'open', v_open, 'workers', v_counts
      ),
      null
    );
  end if;

  return jsonb_build_object(
    'publication_id', v_id,
    'version', coalesce(v_version, coalesce(v_prev.version, 0) + 1),
    'previous_version', v_prev.version,
    'published_at', v_published_at,
    'site_id', p_site_id,
    'site_name', v_site_name,
    'time_zone', v_zone,
    'week_start', p_week_start,
    'assigned', v_assigned,
    'open', v_open,
    'dry_run', coalesce(p_dry_run, false),
    'nothing_changed', v_prev.id is not null and jsonb_array_length(v_affected) = 0,
    'counts', v_counts,
    'affected', v_affected
  );
end;
$$;

-- private.roster_publication_status: its only definition (20261120180000_roster_publications.sql),
-- unchanged except for a line manager at their team's office (team scope; owner, 3 Dec 2026,
-- security review L3): their counts cover their own team only. `assigned` counts their team's
-- places in the published week; `open` is the places their team hasn't filled (as if nobody else
-- were on it); `workers_affected` and `changed` come from their team's changes only. Owner, admin,
-- ops_manager and HR keep the office-wide counts. publish_roster needs nothing more: a team-scope
-- publish or dry run with anyone outside the team is refused (MLRPT), so its counts are the team's.
create or replace function private.roster_publication_status(
  p_organisation_id uuid,
  p_site_id uuid,
  p_week_start date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_prev public.roster_publications%rowtype;
  v_changed jsonb;
  v_workers integer;
  v_team boolean;
  v_published jsonb;
  v_assigned integer;
  v_open integer;
begin
  perform private.roster_publish_check(p_organisation_id, p_site_id, p_week_start);
  v_team := private.roster_site_scope(p_organisation_id, p_site_id) = 'team';
  select * into v_prev
  from public.roster_publications p
  where p.organisation_id = p_organisation_id and p.site_id = p_site_id
    and p.week_start = p_week_start
  order by p.version desc
  limit 1;
  if v_prev.id is null then
    return jsonb_build_object('version', null, 'changed', '[]'::jsonb, 'workers_affected', 0);
  end if;

  with d as (
    select * from private.roster_snapshot_diff(
      v_prev.snapshot,
      private.roster_week_snapshot(p_organisation_id, p_site_id, p_week_start)
    ) x
    where not v_team or (
      x.worker_id in (select private.my_reportee_ids())
      and x.worker_id not in (select private.my_worker_ids())
    )
  )
  select
    coalesce((
      select jsonb_agg(distinct jsonb_build_object('post_id', d.post_id, 'shift_date', d.shift_date))
      from d
    ), '[]'::jsonb),
    (select count(distinct d.worker_id)::integer from d)
  into v_changed, v_workers;

  v_assigned := v_prev.assigned_count;
  v_open := v_prev.open_count;
  if v_team then
    select coalesce(jsonb_agg(e), '[]'::jsonb) into v_published
    from jsonb_array_elements(v_prev.snapshot) e
    where (e ->> 'w')::uuid in (select private.my_reportee_ids())
      and (e ->> 'w')::uuid not in (select private.my_worker_ids());
    v_assigned := jsonb_array_length(v_published);
    select coalesce(sum(greatest(r.required_count - coalesce(c.n, 0), 0)), 0)::integer
    into v_open
    from private.required_shifts(p_organisation_id, p_week_start, p_week_start + 6) r
    left join lateral (
      select count(*) as n
      from jsonb_array_elements(v_published) e
      where (e ->> 'p')::uuid = r.post_id and (e ->> 'd')::date = r.shift_date
    ) c on true
    where r.site_id = p_site_id;
  end if;

  return jsonb_build_object(
    'version', v_prev.version,
    'published_at', v_prev.published_at,
    'assigned', v_assigned,
    'open', v_open,
    'workers_affected', v_workers,
    'changed', v_changed
  );
end;
$$;

-- private.roster_notice_targets: its only definition (20261120180000_roster_publications.sql),
-- unchanged except for the same team-scope refusal as publish_roster (MLRPT).
create or replace function private.roster_notice_targets(
  p_organisation_id uuid,
  p_site_id uuid,
  p_week_start date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_pub public.roster_publications%rowtype;
  v_prev jsonb;
  v_affected jsonb;
  v_site_name text;
  v_zone text;
  v_scope text;
begin
  perform private.roster_publish_check(p_organisation_id, p_site_id, p_week_start);
  v_scope := private.roster_site_scope(p_organisation_id, p_site_id);
  select * into v_pub
  from public.roster_publications p
  where p.organisation_id = p_organisation_id and p.site_id = p_site_id
    and p.week_start = p_week_start
  order by p.version desc
  limit 1;
  if v_pub.id is null then
    raise exception 'This week hasn''t been published yet.' using errcode = 'MLRP3';
  end if;
  select p.snapshot into v_prev
  from public.roster_publications p
  where p.organisation_id = p_organisation_id and p.site_id = p_site_id
    and p.week_start = p_week_start and p.version = v_pub.version - 1;

  -- Slice HO.2: a line manager publishes their own team's week only. Anyone else on it, now or
  -- in the version before, means HR publishes it (MLRPT).
  if v_scope = 'team' and exists (
    select 1
    from jsonb_array_elements(v_pub.snapshot || coalesce(v_prev, '[]'::jsonb)) e
    where (e ->> 'w')::uuid not in (select private.my_reportee_ids())
      or (e ->> 'w')::uuid in (select private.my_worker_ids())
  ) then
    raise exception 'This week has people outside your team. Ask HR to publish it.'
      using errcode = 'MLRPT';
  end if;

  v_affected := private.roster_affected_workers(
    p_organisation_id, coalesce(v_prev, '[]'::jsonb), v_pub.snapshot, v_pub.id
  );
  select s.name, coalesce(o.timezone, 'Africa/Lagos') into v_site_name, v_zone
  from public.sites s
  join public.organisations o on o.id = s.organisation_id
  where s.id = p_site_id;

  return jsonb_build_object(
    'publication_id', v_pub.id,
    'version', v_pub.version,
    'previous_version', case when v_pub.version > 1 then v_pub.version - 1 end,
    'published_at', v_pub.published_at,
    'site_id', p_site_id,
    'site_name', v_site_name,
    'time_zone', v_zone,
    'week_start', p_week_start,
    'assigned', v_pub.assigned_count,
    'open', v_pub.open_count,
    'dry_run', false,
    'nothing_changed', false,
    'counts', private.roster_affected_counts(v_affected),
    'affected', v_affected
  );
end;
$$;

-- private.roster_assignment_details: its only definition (20261120120000_roster_shifts.sql),
-- with the site's roster scope instead of the three roster roles.
create or replace function private.roster_assignment_details(
  p_organisation_id uuid,
  p_site_id uuid,
  p_from date,
  p_to date
)
returns table (
  id uuid,
  assigned_by uuid,
  assigned_at timestamptz,
  removed_by uuid,
  removed_at timestamptz,
  removed_reason text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_scope text;
begin
  -- Slice HO.2: the site's roster scope; a line manager reads their reportees' rows only.
  v_scope := private.require_site_roster_role(p_organisation_id, p_site_id);
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 61 then
    raise exception 'Ask for 62 days or fewer at a time.' using errcode = '22023';
  end if;
  return query
  select a.id, a.assigned_by, a.assigned_at, a.removed_by, a.removed_at, a.removed_reason
  from public.shift_assignments a
  where a.organisation_id = p_organisation_id
    and a.site_id = p_site_id
    and a.shift_date between p_from and p_to
    and (
      v_scope <> 'team'
      or (
        a.worker_id in (select private.my_reportee_ids())
        and a.worker_id not in (select private.my_worker_ids())
      )
    )
  order by a.shift_date, a.assigned_at;
end;
$$;

-- private.roster_leave_removals: its only definition (20261121190000_leave_roster.sql), with
-- the site's roster scope instead of the three roster roles.
create or replace function private.roster_leave_removals(
  p_organisation_id uuid,
  p_site_id uuid,
  p_from date,
  p_to date
)
returns table (assignment_id uuid, post_id uuid, shift_date date, worker_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_scope text;
begin
  -- Slice HO.2: the site's roster scope; a line manager reads their reportees' rows only.
  v_scope := private.require_site_roster_role(p_organisation_id, p_site_id);
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 61 then
    raise exception 'Ask for 62 days or fewer at a time.' using errcode = '22023';
  end if;
  return query
  select a.id, s.post_id, a.shift_date, a.worker_id
  from public.shift_assignments a
  join public.shifts s on s.organisation_id = a.organisation_id and s.id = a.shift_id
  where a.organisation_id = p_organisation_id
    and a.site_id = p_site_id
    and a.shift_date between p_from and p_to
    and a.status = 'removed'
    and a.removed_reason = 'on_leave'
    and exists (
      select 1 from public.leave_requests r
      where r.organisation_id = a.organisation_id
        and r.worker_id = a.worker_id
        and r.status = 'approved'
        and a.shift_date between r.start_date and r.end_date
    )
    -- Not back on the same shift since.
    and not exists (
      select 1 from public.shift_assignments b
      where b.shift_id = a.shift_id and b.worker_id = a.worker_id and b.status = 'assigned'
    )
    and (
      v_scope <> 'team'
      or (
        a.worker_id in (select private.my_reportee_ids())
        and a.worker_id not in (select private.my_worker_ids())
      )
    )
  order by a.shift_date, a.id;
end;
$$;

-- private.roster_leave and its wrapper: the only definition (20261121190000_leave_roster.sql),
-- with an optional site. Dropped and made again because the arguments change; a call with the
-- three old arguments reaches the new function unchanged.
drop function public.roster_leave(uuid, date, date);
drop function private.roster_leave(uuid, date, date);

create function private.roster_leave(
  p_organisation_id uuid,
  p_from date,
  p_to date,
  p_site_id uuid default null
)
returns table (worker_id uuid, start_date date, end_date date, status text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_scope text := 'all';
begin
  -- Slice HO.2: with no site, the three roster roles as before; with a site, its roster scope
  -- (a line manager reads their reportees' leave only).
  if p_site_id is null then
    perform private.require_roster_role(p_organisation_id);
  else
    v_scope := private.require_site_roster_role(p_organisation_id, p_site_id);
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 61 then
    raise exception 'Ask for 62 days or fewer at a time.' using errcode = '22023';
  end if;
  return query
  select r.worker_id, r.start_date, r.end_date,
    case when r.status = 'approved' then 'approved' else 'pending' end
  from public.leave_requests r
  where r.organisation_id = p_organisation_id
    and r.status in ('pending_line_manager', 'pending_hr', 'approved')
    and r.start_date <= p_to and r.end_date >= p_from
    and (
      v_scope <> 'team'
      or (
        r.worker_id in (select private.my_reportee_ids())
        and r.worker_id not in (select private.my_worker_ids())
      )
    )
  order by r.start_date, r.worker_id
  limit 2000;
end;
$$;

revoke all on function private.roster_leave(uuid, date, date, uuid) from public, anon;
grant execute on function private.roster_leave(uuid, date, date, uuid) to authenticated;

create function public.roster_leave(
  p_organisation_id uuid,
  p_from date,
  p_to date,
  p_site_id uuid default null
)
returns table (worker_id uuid, start_date date, end_date date, status text)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.roster_leave(p_organisation_id, p_from, p_to, p_site_id)
$$;

revoke all on function public.roster_leave(uuid, date, date, uuid) from public, anon;
grant execute on function public.roster_leave(uuid, date, date, uuid) to authenticated;

-- private.roster_may_assign: its latest definition (20261201300000_line_manager_any_role.sql),
-- plus HR at an office (never their own shifts). A line manager keeps their reportees at their
-- team's sites (offices and clients' sites alike), never themselves.
create or replace function private.roster_may_assign(p_organisation_id uuid, p_worker_id uuid, p_site_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.session_uid() is not null
    and p_organisation_id is not null
    and (
      private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager'])
      -- Slice HO.2: HR at any of the company's offices, never on their own shifts (security
      -- review M1: HR can't put themselves on, or take themselves off, a shift).
      or (
        private.has_role(p_organisation_id, array['hr'])
        and p_worker_id not in (select private.my_worker_ids())
        and exists (
          select 1 from public.sites s
          where s.organisation_id = p_organisation_id and s.id = p_site_id and s.kind = 'office'
        )
      )
      or (
        private.is_line_manager_in(p_organisation_id)
        and p_worker_id in (select private.my_reportee_ids())
        and p_worker_id not in (select private.my_worker_ids())
        and p_site_id in (select private.line_manager_site_ids())
      )
    )
$$;

-- private.roster_assert_may_assign: its latest definition (20261201300000_line_manager_any_role.sql),
-- plus HR's own refusal text at a client's site.
create or replace function private.roster_assert_may_assign(p_organisation_id uuid, p_worker_id uuid, p_site_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null then
    raise exception 'Your role can''t change rosters.' using errcode = '42501';
  end if;
  if private.roster_may_assign(p_organisation_id, p_worker_id, p_site_id) then
    return;
  end if;
  if private.is_line_manager_in(p_organisation_id) then
    raise exception 'You can assign only people who report to you, at your team''s sites.'
      using errcode = '42501';
  end if;
  -- Slice HO.2: HR rosters offices only, and never their own shifts.
  if private.has_role(p_organisation_id, array['hr'])
    and p_worker_id in (select private.my_worker_ids()) then
    raise exception 'You can''t change your own shifts. Ask your operations manager.'
      using errcode = '42501';
  end if;
  if private.has_role(p_organisation_id, array['hr']) then
    raise exception 'HR changes office rosters only. Ask ops about a client''s site.'
      using errcode = '42501';
  end if;
  raise exception 'Your role can''t change rosters.' using errcode = '42501';
end;
$$;

-- private.assign_worker_to_shift: its latest definition (20261201300000_line_manager_any_role.sql),
-- with hr in the role gate; private.roster_assert_may_assign narrows HR to offices.
create or replace function private.assign_worker_to_shift(
  p_organisation_id uuid,
  p_post_id uuid,
  p_shift_date date,
  p_worker_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_shift_id uuid;
  v_site_id uuid;
  v_id uuid;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not (
      private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'hr', 'line_manager'])
      or private.is_line_manager_in(p_organisation_id)
    ) then
    raise exception 'Your role can''t change rosters.' using errcode = '42501';
  end if;
  if p_shift_date is null then
    raise exception 'Choose a day.' using errcode = '22023';
  end if;
  select p.site_id into v_site_id
  from public.posts p
  where p.id = p_post_id and p.organisation_id = p_organisation_id;
  if v_site_id is null then
    raise exception 'That post wasn''t found.' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from public.workers w where w.id = p_worker_id and w.organisation_id = p_organisation_id
  ) then
    raise exception 'That employee wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.roster_assert_may_assign(p_organisation_id, p_worker_id, v_site_id);

  -- Shared with other assigns at the site, exclusive with copy_last_week, so a copy and a
  -- hand assignment on one site never interleave.
  perform pg_advisory_xact_lock_shared(hashtextextended('roster_copy:' || v_site_id::text, 0));
  v_shift_id := private.materialise_shift(p_organisation_id, p_post_id, p_shift_date);
  -- The guard fills the site, day and times, and checks everything else (approved leave too).
  insert into public.shift_assignments (
    organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at
  )
  values (
    p_organisation_id, v_shift_id, v_site_id, p_shift_date, p_worker_id,
    now(), now() + interval '1 minute'
  )
  returning id into v_id;

  return jsonb_build_object(
    'assignment_id', v_id,
    'shift_id', v_shift_id,
    'mapped', private.mapped_to_site(p_organisation_id, p_worker_id, v_site_id, p_shift_date)
  );
end;
$$;

-- private.remove_assignment: its latest definition (20261201300000_line_manager_any_role.sql),
-- with hr in the role gate; private.roster_assert_may_assign narrows HR to offices.
create or replace function private.remove_assignment(
  p_organisation_id uuid,
  p_assignment_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.shift_assignments%rowtype;
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
begin
  if private.session_uid() is null or p_organisation_id is null
    or not (
      private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'hr', 'line_manager'])
      or private.is_line_manager_in(p_organisation_id)
    ) then
    raise exception 'Your role can''t change rosters.' using errcode = '42501';
  end if;
  select * into v_row
  from public.shift_assignments a
  where a.id = p_assignment_id and a.organisation_id = p_organisation_id
  for update;
  if not found then
    raise exception 'That assignment wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.roster_assert_may_assign(p_organisation_id, v_row.worker_id, v_row.site_id);
  -- A line manager (not owner, admin or ops_manager) takes people off shifts that haven't
  -- started only, so a started or finished shift (and a no-show on it) can't be hidden.
  -- (Slice HO.2: HR at an office, who manages its roster, is treated as ops is, except on their
  -- own shifts: security review M1.)
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager'])
    and (
      private.roster_site_scope(p_organisation_id, v_row.site_id) is distinct from 'office'
      or v_row.worker_id in (select private.my_worker_ids())
    )
    and v_row.starts_at <= now() then
    raise exception 'This shift has started. Ask ops to change it.' using errcode = 'MLRS6';
  end if;
  if v_row.status = 'removed' then
    raise exception 'This assignment was already removed.' using errcode = 'MLRS8';
  end if;
  -- Slice HO.2 (security review L1), every role: a day that is decided or being paid keeps its
  -- shift. An approved timesheet day is reopened first; a day in a submitted, approved or
  -- released payroll run stays as it is.
  if exists (
    select 1 from public.timesheet_lines l
    where l.organisation_id = p_organisation_id
      and l.shift_assignment_id = v_row.id
      and l.status = 'approved'
  ) then
    raise exception 'This day''s timesheet is approved. Reopen the day before changing the shift.'
      using errcode = 'MLRSA';
  end if;
  if exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id
      and r.status in ('review', 'approved', 'released')
      and v_row.shift_date between r.period_start and r.period_end
      and (
        r.kind = 'regular'
        or exists (
          select 1 from public.payroll_run_workers w
          where w.organisation_id = p_organisation_id
            and w.run_id = r.id and w.worker_id = v_row.worker_id
        )
      )
  ) then
    raise exception 'This day is in a payroll run that has been submitted or approved. Ask finance.'
      using errcode = 'MLRSP';
  end if;
  if v_reason is not null and (
    char_length(v_reason) > 500 or v_reason ~ '[\x01-\x1f\x7f-\x9f<>]' or v_reason ~* '(://|www\.)'
  ) then
    raise exception 'Keep the reason to 500 characters of plain text, without web addresses.'
      using errcode = 'MLRS0';
  end if;

  update public.shift_assignments a
  set status = 'removed',
    removed_at = now(),
    removed_by = private.session_uid(),
    removed_reason = v_reason
  where a.id = p_assignment_id;

  return jsonb_build_object(
    'assignment_id', p_assignment_id,
    'shift_id', v_row.shift_id,
    'worker_id', v_row.worker_id,
    'shift_date', v_row.shift_date
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Office posts: add, change hours from a date, close, cancel a change
-- ---------------------------------------------------------------------------
-- Owner, admin, ops_manager and HR, trusted sessions only. Each takes the office's advisory lock
-- (one post change at an office at a time), writes no contract_changes row (an office has no
-- contract; the audit log is the history) and audits office_post.*. The table guards check every
-- path again. Days are the company's calendar (private.org_today).

create function private.require_office_post_role(p_organisation_id uuid)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'hr']) then
    raise exception 'Your role can''t change office posts.' using errcode = '42501';
  end if;
end;
$$;

revoke all on function private.require_office_post_role(uuid) from public, anon, authenticated;

-- The office (kind office, in the company) with its lock taken. P0002 for anything else.
create function private.lock_office_site(p_organisation_id uuid, p_site_id uuid)
returns public.sites
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_site public.sites%rowtype;
begin
  select * into v_site
  from public.sites s
  where s.id = p_site_id and s.organisation_id = p_organisation_id and s.kind = 'office';
  if not found then
    raise exception 'That office wasn''t found.' using errcode = 'P0002';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('office_posts:' || p_site_id::text, 0));
  return v_site;
end;
$$;

revoke all on function private.lock_office_site(uuid, uuid) from public, anon, authenticated;

-- An office post (no contract) of the company, locked. P0002 for anything else (a client's post
-- is changed on its contract).
create function private.lock_office_post(p_organisation_id uuid, p_post_id uuid)
returns public.posts
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_site_id uuid;
  v_post public.posts%rowtype;
begin
  select p.site_id into v_site_id
  from public.posts p
  where p.id = p_post_id and p.organisation_id = p_organisation_id and p.contract_id is null;
  if v_site_id is null then
    raise exception 'That office post wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.lock_office_site(p_organisation_id, v_site_id);
  select * into v_post from public.posts p where p.id = p_post_id for update;
  return v_post;
end;
$$;

revoke all on function private.lock_office_post(uuid, uuid) from public, anon, authenticated;

-- "Add post": a post at an office from p_from (today or later) with its first requirement, open
-- until closed. Its name is also its role (an office post has no rate key) and unique among the
-- office's posts staffed on or after p_from.
create function private.add_office_post(
  p_organisation_id uuid,
  p_site_id uuid,
  p_name text,
  p_from date,
  p_days smallint[],
  p_start time,
  p_end time,
  p_count integer,
  p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_site public.sites%rowtype;
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_days smallint[];
  v_note text;
  v_post uuid;
  v_requirement uuid;
begin
  perform private.require_office_post_role(p_organisation_id);
  v_site := private.lock_office_site(p_organisation_id, p_site_id);
  if v_site.status = 'archived' then
    raise exception '% is archived. Restore it first.', v_site.name using errcode = 'MLPC5';
  end if;
  if p_from is null then
    raise exception 'Choose the date the post starts.' using errcode = 'MLPC2';
  end if;
  if p_from < private.org_today(p_organisation_id) then
    raise exception 'A new post starts today or later.' using errcode = 'MLPC2';
  end if;
  if char_length(v_name) not between 1 and 80 or v_name ~ '[\x01-\x1f\x7f-\x9f<>]'
    or v_name ~* '(://|www\.)' then
    raise exception 'Name the post (80 characters or fewer, plain text).' using errcode = 'MLPC8';
  end if;
  v_days := private.check_requirement_values(p_days, p_start, p_end, p_count);
  v_note := private.check_change_reason(p_note, false);

  if exists (
    select 1 from public.posts p
    where p.organisation_id = p_organisation_id and p.site_id = p_site_id
      and p.contract_id is null
      and (p.closed_on is null or p.closed_on >= p_from)
      and private.rate_key_part(p.name) = private.rate_key_part(v_name)
  ) then
    raise exception 'There''s already a post called % at % on or after that day.', v_name, v_site.name
      using errcode = 'MLPC8';
  end if;

  insert into public.posts (
    organisation_id, contract_id, site_id, name, role, band, unit, opened_on
  )
  values (p_organisation_id, null, p_site_id, v_name, v_name, 'standard', 'shift', p_from)
  returning id into v_post;

  insert into public.roster_requirements (
    organisation_id, post_id, contract_id, site_id, effective_from, effective_to,
    days_of_week, start_time, end_time, required_count
  )
  values (
    p_organisation_id, v_post, null, p_site_id, p_from, null, v_days, p_start, p_end, p_count
  )
  returning id into v_requirement;

  perform private.log_audit_impl(
    p_organisation_id, 'office_post.added', 'posts', v_post, null,
    jsonb_build_object(
      'site_id', p_site_id, 'name', v_name, 'opened_on', p_from, 'days', v_days,
      'start', p_start, 'end', p_end, 'count', p_count
    ),
    v_note
  );

  return jsonb_build_object(
    'post_id', v_post, 'requirement_id', v_requirement, 'name', v_name, 'opened_on', p_from
  );
end;
$$;

revoke all on function private.add_office_post(
  uuid, uuid, text, date, smallint[], time, time, integer, text
) from public, anon;
grant execute on function private.add_office_post(
  uuid, uuid, text, date, smallint[], time, time, integer, text
) to authenticated;

create function public.add_office_post(
  p_organisation_id uuid,
  p_site_id uuid,
  p_name text,
  p_from date,
  p_days smallint[],
  p_start time,
  p_end time,
  p_count integer,
  p_note text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.add_office_post(
    p_organisation_id, p_site_id, p_name, p_from, p_days, p_start, p_end, p_count, p_note
  )
$$;

revoke all on function public.add_office_post(
  uuid, uuid, text, date, smallint[], time, time, integer, text
) from public, anon;
grant execute on function public.add_office_post(
  uuid, uuid, text, date, smallint[], time, time, integer, text
) to authenticated;

-- "Change hours from": change_post_requirement's rules for an office post (from tomorrow at the
-- earliest; the version in force closes the day before, or one that hasn't started and starts
-- that day is replaced; refused when a later change is scheduled or nothing changes).
create function private.change_office_post_requirement(
  p_organisation_id uuid,
  p_post_id uuid,
  p_from date,
  p_days smallint[],
  p_start time,
  p_end time,
  p_count integer,
  p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_post public.posts%rowtype;
  v_current public.roster_requirements%rowtype;
  v_days smallint[];
  v_note text;
  v_later date;
  v_new uuid;
  v_closed uuid;
  v_replaced uuid;
begin
  perform private.require_office_post_role(p_organisation_id);
  v_post := private.lock_office_post(p_organisation_id, p_post_id);

  if p_from is null then
    raise exception 'Choose the date the change starts.' using errcode = 'MLPC2';
  end if;
  if p_from <= private.org_today(p_organisation_id) then
    raise exception 'A change to a post starts tomorrow or later.' using errcode = 'MLPC2';
  end if;
  if p_from < v_post.opened_on then
    raise exception 'This post opens on %. Change it from that day or later.',
      to_char(v_post.opened_on, 'FMDD Mon YYYY') using errcode = 'MLPC2';
  end if;
  if v_post.closed_on is not null and p_from > v_post.closed_on then
    raise exception 'This post closes after %. Changes after that day can''t be made.',
      to_char(v_post.closed_on, 'FMDD Mon YYYY') using errcode = 'MLPC6';
  end if;
  v_days := private.check_requirement_values(p_days, p_start, p_end, p_count);
  v_note := private.check_change_reason(p_note, false);

  select min(r.effective_from) into v_later
  from public.roster_requirements r
  where r.post_id = p_post_id and r.effective_from > p_from;
  if v_later is not null then
    raise exception 'A change is already scheduled from %. Choose that day or later.',
      to_char(v_later, 'FMDD Mon YYYY') using errcode = 'MLPC3';
  end if;

  select * into v_current
  from public.roster_requirements r
  where r.post_id = p_post_id
    and r.effective_from <= p_from
    and (r.effective_to is null or r.effective_to >= p_from);
  if v_current.id is null then
    raise exception 'This post has no requirement on %.', to_char(p_from, 'FMDD Mon YYYY')
      using errcode = 'MLPC2';
  end if;
  if (v_current.days_of_week, v_current.start_time, v_current.end_time, v_current.required_count)
    = (v_days, p_start, p_end, p_count) then
    raise exception 'Nothing changes: the post already needs that from %.',
      to_char(p_from, 'FMDD Mon YYYY') using errcode = 'MLPC9';
  end if;

  if v_current.effective_from = p_from then
    delete from public.roster_requirements r where r.id = v_current.id;
    v_replaced := v_current.id;
  else
    update public.roster_requirements r
    set effective_to = p_from - 1
    where r.id = v_current.id;
    v_closed := v_current.id;
  end if;

  insert into public.roster_requirements (
    organisation_id, post_id, contract_id, site_id, effective_from, effective_to,
    days_of_week, start_time, end_time, required_count
  )
  values (
    p_organisation_id, p_post_id, null, v_post.site_id, p_from, v_current.effective_to, v_days,
    p_start, p_end, p_count
  )
  returning id into v_new;

  perform private.log_audit_impl(
    p_organisation_id, 'office_post.requirement_changed', 'posts', p_post_id,
    jsonb_build_object(
      'requirement_id', v_current.id, 'effective_from', v_current.effective_from,
      'effective_to', v_current.effective_to, 'days', v_current.days_of_week,
      'start', v_current.start_time, 'end', v_current.end_time,
      'count', v_current.required_count
    ),
    jsonb_build_object(
      'requirement_id', v_new, 'effective_from', p_from, 'effective_to', v_current.effective_to,
      'days', v_days, 'start', p_start, 'end', p_end, 'count', p_count,
      'replaced', v_replaced is not null
    ),
    v_note
  );

  return jsonb_build_object(
    'post_id', p_post_id, 'site_id', v_post.site_id, 'requirement_id', v_new, 'closed_id', v_closed,
    'replaced_id', v_replaced, 'effective_from', p_from, 'effective_to', v_current.effective_to
  );
end;
$$;

revoke all on function private.change_office_post_requirement(
  uuid, uuid, date, smallint[], time, time, integer, text
) from public, anon;
grant execute on function private.change_office_post_requirement(
  uuid, uuid, date, smallint[], time, time, integer, text
) to authenticated;

create function public.change_office_post_requirement(
  p_organisation_id uuid,
  p_post_id uuid,
  p_from date,
  p_days smallint[],
  p_start time,
  p_end time,
  p_count integer,
  p_note text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.change_office_post_requirement(
    p_organisation_id, p_post_id, p_from, p_days, p_start, p_end, p_count, p_note
  )
$$;

revoke all on function public.change_office_post_requirement(
  uuid, uuid, date, smallint[], time, time, integer, text
) from public, anon;
grant execute on function public.change_office_post_requirement(
  uuid, uuid, date, smallint[], time, time, integer, text
) to authenticated;

-- "Close post": close_post's rules for an office post (its last day staffed, today or later; a
-- post already closing closes sooner, never later; requirements starting after it are removed,
-- the rest close on it). The reason is kept in the audit log; the post reads "Post closed".
create function private.close_office_post(
  p_organisation_id uuid,
  p_post_id uuid,
  p_last_day date,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_post public.posts%rowtype;
  v_today date;
  v_reason text;
  v_cancelled integer;
  v_closed integer;
begin
  perform private.require_office_post_role(p_organisation_id);
  v_post := private.lock_office_post(p_organisation_id, p_post_id);
  v_today := private.org_today(p_organisation_id);

  if v_post.status = 'closed' and (
    v_post.closed_on < v_today or p_last_day is null or p_last_day >= v_post.closed_on
  ) then
    raise exception 'This post already closes after %.%', to_char(v_post.closed_on, 'FMDD Mon YYYY'),
      case when v_post.closed_on >= v_today then ' Choose an earlier day to close it sooner.' else '' end
      using errcode = 'MLPC6';
  end if;
  if p_last_day is null then
    raise exception 'Choose the last day the post is staffed.' using errcode = 'MLPC2';
  end if;
  if p_last_day < v_today then
    raise exception 'The last day can''t be in the past.' using errcode = 'MLPC2';
  end if;
  if p_last_day < v_post.opened_on - 1 then
    raise exception 'This post opens on %. Its last day can''t be before that.',
      to_char(v_post.opened_on, 'FMDD Mon YYYY') using errcode = 'MLPC2';
  end if;
  v_reason := private.check_change_reason(p_reason, true);

  perform set_config('metalira.post_closing', p_post_id::text, true);
  delete from public.roster_requirements r
  where r.post_id = p_post_id and r.effective_from > p_last_day;
  get diagnostics v_cancelled = row_count;
  update public.roster_requirements r
  set effective_to = p_last_day
  where r.post_id = p_post_id and (r.effective_to is null or r.effective_to > p_last_day);
  get diagnostics v_closed = row_count;

  update public.posts p
  set status = 'closed', closed_on = p_last_day, closed_reason = 'Post closed'
  where p.id = p_post_id;
  perform set_config('metalira.post_closing', '', true);

  perform private.log_audit_impl(
    p_organisation_id, 'office_post.closed', 'posts', p_post_id,
    jsonb_build_object('status', v_post.status, 'closed_on', v_post.closed_on),
    jsonb_build_object(
      'status', 'closed', 'closed_on', p_last_day, 'requirements_closed', v_closed,
      'requirements_cancelled', v_cancelled
    ),
    v_reason
  );

  return jsonb_build_object(
    'post_id', p_post_id, 'site_id', v_post.site_id, 'closed_on', p_last_day,
    'requirements_closed', v_closed,
    'requirements_cancelled', v_cancelled
  );
end;
$$;

revoke all on function private.close_office_post(uuid, uuid, date, text) from public, anon;
grant execute on function private.close_office_post(uuid, uuid, date, text) to authenticated;

create function public.close_office_post(
  p_organisation_id uuid,
  p_post_id uuid,
  p_last_day date,
  p_reason text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.close_office_post(p_organisation_id, p_post_id, p_last_day, p_reason)
$$;

revoke all on function public.close_office_post(uuid, uuid, date, text) from public, anon;
grant execute on function public.close_office_post(uuid, uuid, date, text) to authenticated;

-- "Cancel change": cancel_post_requirement_change's rules for an office post (the post's latest
-- version, not started, with a version before it; that one runs on to where the cancelled one ran).
create function private.cancel_office_requirement_change(
  p_organisation_id uuid,
  p_requirement_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_post_id uuid;
  v_req public.roster_requirements%rowtype;
  v_previous public.roster_requirements%rowtype;
  v_later date;
  v_note text;
begin
  perform private.require_office_post_role(p_organisation_id);
  select r.post_id into v_post_id
  from public.roster_requirements r
  where r.id = p_requirement_id and r.organisation_id = p_organisation_id
    and r.contract_id is null;
  if v_post_id is null then
    raise exception 'That requirement wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.lock_office_post(p_organisation_id, v_post_id);
  select * into v_req from public.roster_requirements r where r.id = p_requirement_id;
  v_note := private.check_change_reason(p_note, false);

  if v_req.effective_from <= private.org_today(p_organisation_id) then
    raise exception 'This change has started and can''t be cancelled. Change the post again from a later day.'
      using errcode = 'MLPC2';
  end if;
  select min(r.effective_from) into v_later
  from public.roster_requirements r
  where r.post_id = v_req.post_id and r.effective_from > v_req.effective_from;
  if v_later is not null then
    raise exception 'A later change is scheduled from %. Cancel that one first.',
      to_char(v_later, 'FMDD Mon YYYY') using errcode = 'MLPC3';
  end if;
  select * into v_previous
  from public.roster_requirements r
  where r.post_id = v_req.post_id and r.effective_to = v_req.effective_from - 1;
  if v_previous.id is null then
    raise exception 'This is the post''s first requirement. Close the post instead.'
      using errcode = 'MLPC3';
  end if;

  delete from public.roster_requirements r where r.id = v_req.id;
  perform set_config('metalira.requirement_reopening', v_req.post_id::text, true);
  update public.roster_requirements r
  set effective_to = v_req.effective_to
  where r.id = v_previous.id;
  perform set_config('metalira.requirement_reopening', '', true);

  perform private.log_audit_impl(
    p_organisation_id, 'office_post.requirement_change_cancelled', 'posts', v_req.post_id,
    jsonb_build_object(
      'requirement_id', v_req.id, 'effective_from', v_req.effective_from,
      'effective_to', v_req.effective_to, 'days', v_req.days_of_week, 'start', v_req.start_time,
      'end', v_req.end_time, 'count', v_req.required_count,
      'previous_effective_to', v_previous.effective_to
    ),
    jsonb_build_object('requirement_id', v_previous.id, 'effective_to', v_req.effective_to),
    v_note
  );

  return jsonb_build_object(
    'post_id', v_req.post_id, 'site_id', v_req.site_id, 'cancelled_id', v_req.id,
    'restored_id', v_previous.id,
    'effective_from', v_req.effective_from, 'effective_to', v_req.effective_to
  );
end;
$$;

revoke all on function private.cancel_office_requirement_change(uuid, uuid, text) from public, anon;
grant execute on function private.cancel_office_requirement_change(uuid, uuid, text) to authenticated;

create function public.cancel_office_requirement_change(
  p_organisation_id uuid,
  p_requirement_id uuid,
  p_note text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.cancel_office_requirement_change(p_organisation_id, p_requirement_id, p_note)
$$;

revoke all on function public.cancel_office_requirement_change(uuid, uuid, text) from public, anon;
grant execute on function public.cancel_office_requirement_change(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. The sites the caller may roster (the Roster screen and Lira's roster cards)
-- ---------------------------------------------------------------------------

-- Each site whose roster the caller manages, with its kind, client and scope: clients' sites
-- with a post open or closed in the last 60 days (owner, admin, ops_manager), and offices with
-- such a post for owner, admin, ops_manager, HR, and a line manager at their team's offices.
-- Offices first, then by client and name. Nothing for anyone else.
create function private.roster_manageable_sites(p_organisation_id uuid)
returns table (
  site_id uuid,
  site_name text,
  kind text,
  client_name text,
  archived boolean,
  scope text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_since date;
begin
  if private.session_uid() is null or p_organisation_id is null then
    return;
  end if;
  v_since := private.org_today(p_organisation_id) - 60;
  return query
  select s.id, s.name, s.kind, c.name, s.status = 'archived', sc.scope
  from public.sites s
  left join public.clients c on c.organisation_id = s.organisation_id and c.id = s.client_id
  cross join lateral (select private.roster_site_scope(p_organisation_id, s.id) as scope) sc
  where s.organisation_id = p_organisation_id
    and not s.is_placeholder
    and sc.scope is not null
    -- Offices as client sites: only with a post open now or in the last 60 days, so a company
    -- that hasn't set up office posts sees the Roster's empty state, not an empty office week.
    and exists (
      select 1 from public.posts p
      where p.organisation_id = s.organisation_id and p.site_id = s.id
        and (p.closed_on is null or p.closed_on >= v_since)
    )
  order by (s.kind = 'office') desc, c.name nulls first, s.name, s.id
  limit 500;
end;
$$;

revoke all on function private.roster_manageable_sites(uuid) from public, anon;
grant execute on function private.roster_manageable_sites(uuid) to authenticated;

create function public.roster_manageable_sites(p_organisation_id uuid)
returns table (
  site_id uuid,
  site_name text,
  kind text,
  client_name text,
  archived boolean,
  scope text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.roster_manageable_sites(p_organisation_id)
$$;

revoke all on function public.roster_manageable_sites(uuid) from public, anon;
grant execute on function public.roster_manageable_sites(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. RLS: HR reads the shifts and assignments at the company's offices
-- ---------------------------------------------------------------------------

alter policy shift_assignments_select on public.shift_assignments
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'admin', 'ops_manager']))
    or worker_id in (select private.my_worker_ids())
    or worker_id in (select private.my_reportee_ids())
    -- Slice HO.2: HR manages every office's roster.
    or site_id in (select private.hr_office_site_ids())
  );

alter policy shifts_select on public.shifts
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'admin', 'ops_manager']))
    or site_id in (select private.line_manager_site_ids())
    or id in (select a.shift_id from public.shift_assignments a where a.status = 'assigned')
    -- Slice HO.2: HR manages every office's roster.
    or site_id in (select private.hr_office_site_ids())
  );

-- ---------------------------------------------------------------------------
-- 8. Payroll inputs: office days never count as rostered field days (money re-check M1, M2)
-- ---------------------------------------------------------------------------

-- private.on_office_day: the worker's site of record on that day is an office (the same test as
-- payroll_run_inputs' `office_days`, without its period cap). Used only inside definers.
create function private.on_office_day(p_organisation_id uuid, p_worker_id uuid, p_date date)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.worker_assignments wa
    join public.sites s on s.organisation_id = wa.organisation_id and s.id = wa.site_id
    where wa.organisation_id = p_organisation_id and wa.worker_id = p_worker_id
      and s.kind = 'office'
      and wa.effective_from <= p_date
      and (wa.effective_to is null or wa.effective_to >= p_date)
  )
$$;

revoke all on function private.on_office_day(uuid, uuid, date) from public, anon, authenticated;

-- private.payroll_run_inputs: its latest definition (20261127090000_head_office.sql), unchanged
-- except for four office-day filters, matching the engine (src/lib/payroll/earnings.ts, which
-- leaves office days out of the sixth-shift rule and the off day):
--   * `last_rostered` is the last rostered day that isn't an office day. Before, an office shift
--     (even one past the period) made a mover's earlier unrostered field days look unrostered
--     and paid them as off days, and raised a false roster_pattern_unknown.
--   * the arrears week counts `week_shift_rank`, `week_shift_days` and `week_off_days_paid` leave
--     office days out, so a mixed office and field week counts its field shifts only.
create or replace function private.payroll_run_inputs(
  p_organisation_id uuid,
  p_period_start date,
  p_worker_ids uuid[],
  p_run_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org public.organisations%rowtype;
  v_start date;
  v_end date;
  v_pay_date date;
  v_context_from date;
  v_arrears_from date;
  v_workers uuid[];
  v_result jsonb;
begin
  perform private.require_payroll_reader(p_organisation_id);
  if p_period_start is null then
    raise exception 'Choose the pay period.' using errcode = '22023';
  end if;
  if p_worker_ids is not null and cardinality(p_worker_ids) > 2000 then
    raise exception 'Ask for 2000 workers or fewer at a time.' using errcode = '22023';
  end if;

  select * into v_org from public.organisations o where o.id = p_organisation_id;
  if not found then
    raise exception 'That company wasn''t found.' using errcode = '22023';
  end if;
  if p_run_id is not null and not exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id
  ) then
    raise exception 'That payroll run wasn''t found.' using errcode = '22023';
  end if;

  select p.period_start, p.period_end, p.pay_date into v_start, v_end, v_pay_date
  from private.payroll_period_for(p_organisation_id, p_period_start) p;
  if v_start <> p_period_start then
    raise exception 'A pay period starts on day % of the month.', v_org.pay_cycle_start_day
      using errcode = '22023';
  end if;
  v_context_from := v_start - 6;
  v_arrears_from := v_start - 400;

  select coalesce(array_agg(w.id order by w.id), '{}') into v_workers
  from public.workers w
  where w.organisation_id = p_organisation_id
    and (p_worker_ids is null or w.id = any (p_worker_ids))
    and (
      p_worker_ids is not null
      or (w.start_date <= v_end and (w.end_date is null or w.end_date >= v_start))
      or exists (
        select 1
        from public.timesheet_lines l
        where l.organisation_id = p_organisation_id and l.worker_id = w.id
          and l.status = 'approved'
          and l.work_date >= v_arrears_from and l.work_date < v_start
          and private.timesheet_period_posted(p_organisation_id, l.work_date)
          and not private.payroll_source_paid(
            p_organisation_id, 'timesheet_line', l.id, l.work_date, l.work_date, p_run_id
          )
      )
    );
  if cardinality(v_workers) > 2000 then
    raise exception 'This company has more than 2000 workers in the period: ask for them in batches.'
      using errcode = '22023';
  end if;

  select jsonb_build_object(
    'version', 1,
    'organisation', jsonb_build_object(
      'pay_cycle_start_day', v_org.pay_cycle_start_day,
      'pay_day', v_org.pay_day,
      'standard_shift_minutes', v_org.standard_shift_minutes,
      'hourly_rate_divisor_days', v_org.hourly_rate_divisor_days,
      'work_days_per_week', v_org.work_days_per_week,
      'default_work_days', to_jsonb(v_org.default_work_days),
      'shifts_enabled', v_org.shifts_enabled
    ),
    'period', jsonb_build_object('start', v_start, 'end', v_end, 'pay_date', v_pay_date),
    'holidays', coalesce((
      select jsonb_agg(distinct h.holiday_date order by h.holiday_date)
      from public.public_holidays h
      where h.organisation_id = p_organisation_id and h.removed_at is null
        and h.holiday_date between v_arrears_from and v_end
    ), '[]'::jsonb),
    'workers', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'worker_id', w.id,
          'employment_type', w.employment_type,
          'start_date', w.start_date,
          'end_date', w.end_date,
          'status', w.status,
          'usual_work_days', to_jsonb(w.usual_work_days),
          'statutory', jsonb_build_object(
            'tax_state', w.tax_state,
            'pfa_name', w.pfa_name,
            'nhf_opt_in', w.nhf_opt_in,
            'annual_rent_declared_kobo', w.annual_rent_declared_kobo::text,
            'has_tin', w.tin is not null,
            'has_rsa_pin', w.rsa_pin_enc is not null
          ),
          'pay_rates', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', r.id,
                'pay_type', r.pay_type,
                'currency', r.currency,
                'basic_kobo', r.basic_kobo::text,
                'housing_kobo', r.housing_kobo::text,
                'transport_kobo', r.transport_kobo::text,
                'other_allowances_kobo', r.other_allowances_kobo::text,
                'daily_rate_kobo', r.daily_rate_kobo::text,
                'hourly_rate_kobo', r.hourly_rate_kobo::text,
                'effective_from', r.effective_from,
                'effective_to', r.effective_to
              ) order by r.effective_from, r.id
            )
            from public.pay_rates r
            where r.organisation_id = p_organisation_id and r.worker_id = w.id
              and r.effective_from <= v_end
              and (r.effective_to is null or r.effective_to >= v_arrears_from)
          ), '[]'::jsonb),
          'shifts', coalesce((
            select jsonb_agg(
              jsonb_build_object('date', a.shift_date, 'on_leave', a.status = 'removed')
              order by a.shift_date, a.id
            )
            from public.shift_assignments a
            where a.organisation_id = p_organisation_id and a.worker_id = w.id
              and a.shift_date between v_start and v_end
              and (a.status = 'assigned' or a.removed_reason = 'on_leave')
          ), '[]'::jsonb),
          -- Slice HO.2 (money re-check M1): the last rostered day off an office day only, so
          -- office shifts (past or beyond the period) never decide a field day's calendar.
          'last_rostered', (
            select max(a.shift_date)
            from public.shift_assignments a
            where a.organisation_id = p_organisation_id and a.worker_id = w.id
              and (a.status = 'assigned' or a.removed_reason = 'on_leave')
              and not private.on_office_day(p_organisation_id, w.id, a.shift_date)
          ),
          'lines', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', l.id,
                'work_date', l.work_date,
                'worked_minutes', l.worked_minutes,
                'ot_minutes', l.ot_minutes,
                'has_shift', l.shift_assignment_id is not null,
                'project_id', u.project_id
              ) order by l.work_date, l.id
            )
            from public.timesheet_lines l
            left join public.work_units u
              on u.organisation_id = l.organisation_id and u.id = l.work_unit_id
            where l.organisation_id = p_organisation_id and l.worker_id = w.id
              and l.status = 'approved'
              and l.work_date between v_context_from and v_end
          ), '[]'::jsonb),
          'arrears', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', l.id,
                'work_date', l.work_date,
                'worked_minutes', l.worked_minutes,
                'ot_minutes', l.ot_minutes,
                'has_shift', l.shift_assignment_id is not null,
                'project_id', u.project_id,
                'period_start', private.timesheet_period_start(l.work_date, v_org.pay_cycle_start_day),
                'week_shift_rank', (
                  select count(distinct l2.work_date)
                  from public.timesheet_lines l2
                  where l2.organisation_id = p_organisation_id and l2.worker_id = w.id
                    and l2.status = 'approved'
                    and l2.shift_assignment_id is not null
                    and l2.worked_minutes + l2.ot_minutes > 0
                    and date_trunc('week', l2.work_date) = date_trunc('week', l.work_date)
                    and l2.work_date <= l.work_date
                    and not private.on_office_day(p_organisation_id, w.id, l2.work_date)
                ),
                -- Only days before the cycle: a week that runs into the cycle has its off day paid by
                -- the current run's own off-day rule (money review M1).
                'week_shift_days', (
                  select count(distinct l2.work_date)
                  from public.timesheet_lines l2
                  where l2.organisation_id = p_organisation_id and l2.worker_id = w.id
                    and l2.status = 'approved'
                    and l2.shift_assignment_id is not null
                    and l2.worked_minutes + l2.ot_minutes > 0
                    and date_trunc('week', l2.work_date) = date_trunc('week', l.work_date)
                    and l2.work_date < v_start
                    and not private.on_office_day(p_organisation_id, w.id, l2.work_date)
                ),
                -- Shift days of this ISO week another standing payslip paid as off-day work.
                'week_off_days_paid', (
                  select count(distinct s.from_date)
                  from public.payslip_sources s
                  join public.timesheet_lines l3
                    on l3.organisation_id = s.organisation_id and l3.id = s.source_id
                  where s.organisation_id = p_organisation_id and s.worker_id = w.id
                    and s.source_kind = 'timesheet_line'
                    and s.off_day and s.stands
                    and (p_run_id is null or s.run_id <> p_run_id)
                    and l3.shift_assignment_id is not null
                    and date_trunc('week', s.from_date) = date_trunc('week', l.work_date)
                    and not private.on_office_day(p_organisation_id, w.id, s.from_date)
                )
              ) order by l.work_date, l.id
            )
            from public.timesheet_lines l
            left join public.work_units u
              on u.organisation_id = l.organisation_id and u.id = l.work_unit_id
            where l.organisation_id = p_organisation_id and l.worker_id = w.id
              and l.status = 'approved'
              and l.work_date >= v_arrears_from and l.work_date < v_start
              and private.timesheet_period_posted(p_organisation_id, l.work_date)
              and not private.payroll_source_paid(
                p_organisation_id, 'timesheet_line', l.id, l.work_date, l.work_date, p_run_id
              )
          ), '[]'::jsonb),
          'no_show_dates', coalesce((
            select jsonb_agg(distinct l.work_date order by l.work_date)
            from public.timesheet_lines l
            where l.organisation_id = p_organisation_id and l.worker_id = w.id
              and l.work_date between v_start and v_end
              and (l.status = 'rejected' or 'no_show' = any (l.exceptions))
          ), '[]'::jsonb),
          'open_line_count', (
            select count(*)
            from public.timesheet_lines l
            where l.organisation_id = p_organisation_id and l.worker_id = w.id
              and l.work_date between v_start and v_end
              and l.status in ('pending', 'disputed')
          ),
          -- Slice 6.11 (money review H1-b): the days the worker's site of record is an office;
          -- the engine counts their working days by the usual days, never by client shifts.
          'office_days', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'from', greatest(wa.effective_from, v_arrears_from),
                'to', least(coalesce(wa.effective_to, v_end), v_end)
              ) order by wa.effective_from, wa.id
            )
            from public.worker_assignments wa
            join public.sites s on s.organisation_id = wa.organisation_id and s.id = wa.site_id
            where wa.organisation_id = p_organisation_id and wa.worker_id = w.id
              and s.kind = 'office'
              and wa.effective_from <= v_end
              and (wa.effective_to is null or wa.effective_to >= v_arrears_from)
          ), '[]'::jsonb),
          -- Slice 6.11 (money review H1-a): shifts in the posted periods arrears come from, so a
          -- no-shift arrears day is an off day only when its own period's calendar has it off.
          'arrears_shifts', coalesce((
            select jsonb_agg(
              jsonb_build_object('date', a.shift_date, 'on_leave', a.status = 'removed')
              order by a.shift_date, a.id
            )
            from public.shift_assignments a
            where a.organisation_id = p_organisation_id and a.worker_id = w.id
              and a.shift_date >= v_arrears_from and a.shift_date < v_start
              and (a.status = 'assigned' or a.removed_reason = 'on_leave')
          ), '[]'::jsonb),
          'leave', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'request_id', q.id,
                'type_code', t.code,
                'counting', t.counting,
                'start_date', q.start_date,
                'end_date', q.end_date,
                'pay_percent', p.pay_percent,
                'pay_below_service', p.pay_below_service
              ) order by q.start_date, q.id
            )
            from public.leave_requests q
            join public.leave_types t
              on t.organisation_id = q.organisation_id and t.id = q.leave_type_id
            left join public.leave_request_pay p
              on p.organisation_id = q.organisation_id and p.request_id = q.id
            where q.organisation_id = p_organisation_id and q.worker_id = w.id
              and q.status = 'approved'
              and q.start_date <= v_end and q.end_date >= v_start
              and not private.payroll_source_paid(
                p_organisation_id, 'leave_request', q.id,
                greatest(q.start_date, v_start), least(q.end_date, v_end), p_run_id
              )
          ), '[]'::jsonb)
        ) order by w.id
      )
      from public.workers w
      where w.organisation_id = p_organisation_id and w.id = any (v_workers)
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;
