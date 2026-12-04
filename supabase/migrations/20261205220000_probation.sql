-- Slice L2.18 (docs/LIRA.md "L2.18 Probation dates"): each new employee's probation end date
-- from the company's probation preset, a reminder before it ends, and the person's decision
-- (confirm, or end the employment) recorded for good. Lira reads who is due and offers a
-- one-person confirmation card; it never ends anyone.
--
-- Legal basis (docs/RULES_NIGERIA.md "Probation presets", confirm with an adviser): no Nigerian
-- statute sets a probation length; it exists only by contract. The owner kept preset A,
-- "3 months, no extension" (3 Dec 2026), and dropped B and C. An employment lawyer confirms
-- preset A before it ships to customers. Extensions are refused outright (Nwanguma v Artee
-- Industries, NICN 2024: no extension beyond what the contract stipulates).
--
-- 1. `probation_policies`: the company's preset as dated versions (rule 3): `three_months` (3
--    months, no extension) or `none` (no probation for people added from that day). No overlaps
--    per company. A version is never edited except to close `effective_to`, and only a version no
--    probation uses yet may be removed. Members start a version from today at the earliest.
--    Owner and HR write (super admins hold the hr pack); owner, admin and HR read. Off until set:
--    a company with no version gives nobody a probation.
-- 2. `worker_probations`: one per employee, made by the database when the employee is added
--    (permanent and contract employees only; casual and daily workers get none), from the version
--    in force on the day they are added, starting on their start date. Its end date is the day
--    before the same date 3 months later, or that month's last day when the date doesn't exist
--    (private.probation_end_date; src/lib/probation.ts works it out the same way). None is made
--    when that end date has already passed. A start date corrected before any decision moves the
--    dates with it; after a decision they stay. Nobody writes the table directly.
-- 3. `probation_decisions`: insert-only (rule 4). `confirmed` (the employee is active), `ended`
--    (the employment was ended in the same transaction, with a reason) and `extended` (refused:
--    no preset allows one, and never after the end date). The latest decision is the status; a
--    probation is decided once. Nobody decides their own probation. The app never decides on its
--    own: past the end date with no decision it shows "Decision overdue".
-- 4. `public.confirm_probation`, `public.end_probation_employment` (ends the employment through
--    public.end_employment, then records `ended`) and `public.set_probation_policy`, security
--    invoker: the caller's own RLS and the guards apply. `public.probation_reminders_due` (secret
--    key only) lists the undecided probations within 14 days of their end (or past it) that have
--    had no reminder; the daily job claims each with public.claim_manager_email (kind
--    `probation_due`), so a reminder goes once, within the shared email caps.
-- 5. Audit: every row change by private.audit_row_change in the same transaction; a confirmed
--    Lira card's rows carry the `lira` channel from the request, as elsewhere.
-- 6. Areas (CR.4): probations and decisions are People; the policy is Settings (read by People
--    too). Each table is in private.area_tables with its write guard and a restrictive read
--    policy.
--
-- Error codes: MLPB1 never edited or deleted; MLPB2 no probation for that employee; MLPB3 already
-- decided; MLPB4 the employee's state doesn't fit the decision; MLPB5 an extension (no preset
-- allows one, and never after the end date); MLPB6 a note or reason that isn't plain text, or a
-- missing reason; MLPB7 deciding your own probation; MLPB8 a policy date that doesn't fit.

-- ---------------------------------------------------------------------------------------------
-- 0. The end date
-- ---------------------------------------------------------------------------------------------

-- The last day of a probation of p_months starting on p_start: the day before the same date
-- p_months later; when that date doesn't exist (31 Jan + 1 month), the last day of that month.
-- 1 Jan + 3 months ends 31 Mar; 30 Nov 2026 + 3 months ends 28 Feb 2027; 30 Nov 2027 ends
-- 29 Feb 2028.
create function private.probation_end_date(p_start date, p_months integer)
returns date
language sql
immutable
set search_path = ''
as $$
  select case
    when p_start is null or p_months is null then null
    when extract(day from (p_start + make_interval(months => p_months)))
      = extract(day from p_start)
      then (p_start + make_interval(months => p_months))::date - 1
    else (p_start + make_interval(months => p_months))::date
  end
$$;

revoke all on function private.probation_end_date(date, integer) from public, anon;
grant execute on function private.probation_end_date(date, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 1. probation_policies
-- ---------------------------------------------------------------------------------------------

create table public.probation_policies (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  -- Preset A (owner, 3 Dec 2026) or none. B and C were dropped; adding one needs a migration.
  preset text not null
    constraint probation_policies_preset_value check (preset in ('three_months', 'none')),
  months smallint,
  -- Preset C only, which was dropped: always false.
  extension_allowed boolean not null default false
    constraint probation_policies_no_extension check (extension_allowed = false),
  effective_from date not null,
  effective_to date,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  constraint probation_policies_organisation_id_id_key unique (organisation_id, id),
  constraint probation_policies_months_fit check (
    (preset = 'three_months' and months = 3) or (preset = 'none' and months is null)
  ),
  constraint probation_policies_dates check (effective_to >= effective_from),
  constraint probation_policies_no_overlap exclude using gist (
    organisation_id with =,
    daterange(effective_from, effective_to, '[]') with &&
  )
);

create index probation_policies_org_from_idx
  on public.probation_policies (organisation_id, effective_from);

comment on table public.probation_policies is
  'A company''s probation preset as dated versions (L2.18): three_months (preset A, no extension) or none. Never edited except to close effective_to; confirm preset A with an employment lawyer.';

-- BEFORE INSERT/UPDATE/DELETE: owner or HR; from today at the earliest; only the end changes, and
-- never on a version that has ended; a version is removed only before any probation uses it
-- (the foreign key from worker_probations refuses the rest).
create function private.probation_policies_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := coalesce(new.organisation_id, old.organisation_id);
  v_today date := private.org_today(v_org);
begin
  if auth.uid() is not null and not private.has_role(v_org, array['owner', 'hr']) then
    raise exception 'Only an owner or HR can change the probation preset.' using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    if old.effective_from < v_today then
      raise exception 'This preset has started and can''t be removed. Set a new one instead.'
        using errcode = 'MLPB1';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if auth.uid() is not null and new.effective_from < v_today then
      raise exception 'A preset starts from today at the earliest.' using errcode = 'MLPB8';
    end if;
    new.extension_allowed := false;
    return new;
  end if;

  if (
    new.id, new.organisation_id, new.preset, new.months, new.extension_allowed,
    new.effective_from, new.created_at, new.created_by
  ) is distinct from (
    old.id, old.organisation_id, old.preset, old.months, old.extension_allowed,
    old.effective_from, old.created_at, old.created_by
  ) then
    raise exception 'A preset version is never edited. Set a new one from a date.'
      using errcode = 'MLPB1';
  end if;
  if new.effective_to is distinct from old.effective_to then
    if old.effective_to is not null and old.effective_to < v_today - 1 then
      raise exception 'This preset version has ended and can''t change.' using errcode = 'MLPB1';
    end if;
    if new.effective_to is null or new.effective_to < v_today - 1 then
      raise exception 'A preset closes from yesterday at the earliest.' using errcode = 'MLPB8';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.probation_policies_guard() from public, anon, authenticated;

create trigger probation_policies_guard
  before insert or update or delete on public.probation_policies
  for each row execute function private.probation_policies_guard();
create trigger probation_policies_set_updated_at before update on public.probation_policies
  for each row execute function private.set_updated_at();
create trigger probation_policies_audit
  after insert or update or delete on public.probation_policies
  for each row execute function private.audit_row_change();

alter table public.probation_policies enable row level security;

create policy probation_policies_select on public.probation_policies for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr'])));
create policy probation_policies_insert on public.probation_policies for insert to authenticated
  with check (organisation_id in (select private.role_org_ids(array['owner', 'hr'])));
create policy probation_policies_update on public.probation_policies for update to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'hr'])))
  with check (organisation_id in (select private.role_org_ids(array['owner', 'hr'])));
create policy probation_policies_delete on public.probation_policies for delete to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'hr'])));

revoke all on table public.probation_policies from anon, authenticated;
grant select, delete on table public.probation_policies to authenticated;
grant insert (organisation_id, preset, months, effective_from, effective_to)
  on table public.probation_policies to authenticated;
grant update (effective_to) on table public.probation_policies to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. worker_probations
-- ---------------------------------------------------------------------------------------------

create table public.worker_probations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  policy_id uuid not null,
  months smallint not null constraint worker_probations_months_range check (months between 1 and 12),
  starts_on date not null,
  ends_on date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint worker_probations_organisation_id_id_key unique (organisation_id, id),
  constraint worker_probations_one_per_worker unique (worker_id),
  constraint worker_probations_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint worker_probations_policy_fkey foreign key (organisation_id, policy_id)
    references public.probation_policies (organisation_id, id),
  constraint worker_probations_dates check (ends_on >= starts_on)
);

create index worker_probations_org_ends_idx on public.worker_probations (organisation_id, ends_on);

comment on table public.worker_probations is
  'An employee''s probation (L2.18), made by the database when they are added, from the preset in force that day. Its status is its latest probation_decisions row; none means undecided.';

-- Only the start-date follow-up below moves the dates, and only before a decision; nothing is
-- ever removed.
create function private.worker_probations_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A probation is never removed.' using errcode = 'MLPB1';
  end if;
  if (new.id, new.organisation_id, new.worker_id, new.policy_id, new.months, new.created_at)
    is distinct from
    (old.id, old.organisation_id, old.worker_id, old.policy_id, old.months, old.created_at)
  then
    raise exception 'A probation is never edited.' using errcode = 'MLPB1';
  end if;
  if exists (
    select 1 from public.probation_decisions d
    where d.organisation_id = old.organisation_id and d.probation_id = old.id
  ) then
    raise exception 'This probation has been decided and its dates stay as they are.'
      using errcode = 'MLPB1';
  end if;
  return new;
end;
$$;

revoke all on function private.worker_probations_guard() from public, anon, authenticated;

create trigger worker_probations_guard
  before update or delete on public.worker_probations
  for each row execute function private.worker_probations_guard();
create trigger worker_probations_set_updated_at before update on public.worker_probations
  for each row execute function private.set_updated_at();
create trigger worker_probations_audit
  after insert or update on public.worker_probations
  for each row execute function private.audit_row_change();

alter table public.worker_probations enable row level security;

create policy worker_probations_select on public.worker_probations for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr'])));

revoke all on table public.worker_probations from anon, authenticated;
grant select on table public.worker_probations to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. probation_decisions
-- ---------------------------------------------------------------------------------------------

create table public.probation_decisions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  probation_id uuid not null,
  worker_id uuid not null,
  decision text not null
    constraint probation_decisions_decision_value check (
      decision in ('confirmed', 'extended', 'ended')
    ),
  -- The person's note (confirmed, optional) or reason (ended and extended, required).
  note text,
  -- An extension's new last day (never stored today: no preset allows one).
  extended_to date,
  decided_on date not null,
  decided_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  constraint probation_decisions_organisation_id_id_key unique (organisation_id, id),
  constraint probation_decisions_probation_fkey foreign key (organisation_id, probation_id)
    references public.worker_probations (organisation_id, id),
  constraint probation_decisions_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint probation_decisions_shape check (
    case decision
      when 'confirmed' then extended_to is null
      when 'ended' then note is not null and extended_to is null
      else note is not null and extended_to is not null
    end
  )
);

create index probation_decisions_probation_idx
  on public.probation_decisions (probation_id, created_at);

comment on table public.probation_decisions is
  'Insert-only decisions on a probation (L2.18): confirmed, ended (with the employment ended and a reason) or extended (refused: no preset allows it). Decided once, never by the employee themselves.';

-- BEFORE INSERT: who, which probation, once, the employee's state, the extension rule and the
-- text, with the day and the decider set here (never from input).
create function private.probation_decisions_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_probation record;
  v_extension boolean;
  v_worker record;
  v_today date;
begin
  if auth.uid() is not null and not private.has_role(new.organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner or HR can decide a probation.' using errcode = '42501';
  end if;

  select p.id, p.worker_id, p.policy_id, p.ends_on into v_probation
  from public.worker_probations p
  where p.organisation_id = new.organisation_id and p.id = new.probation_id;
  if not found or v_probation.worker_id is distinct from new.worker_id then
    raise exception 'That employee has no probation on record.' using errcode = 'MLPB2';
  end if;

  if auth.uid() is not null and new.worker_id in (select private.my_worker_ids()) then
    raise exception 'Someone else decides your own probation.' using errcode = 'MLPB7';
  end if;

  -- One decision a probation, one at a time.
  perform pg_advisory_xact_lock(hashtextextended('probation:' || new.probation_id::text, 0));
  if exists (
    select 1 from public.probation_decisions d
    where d.organisation_id = new.organisation_id and d.probation_id = new.probation_id
      and d.decision in ('confirmed', 'ended')
  ) then
    raise exception 'This probation has already been decided.' using errcode = 'MLPB3';
  end if;

  v_today := private.org_today(new.organisation_id);
  new.decided_on := v_today;
  new.decided_by := auth.uid();
  new.created_at := now();

  if new.note is not null and not private.incident_text_ok(new.note, 500, false) then
    raise exception 'Use plain words, up to 500 characters, with no phone or ID numbers.'
      using errcode = 'MLPB6';
  end if;

  if new.decision = 'extended' then
    select pp.extension_allowed into v_extension
    from public.probation_policies pp
    where pp.organisation_id = new.organisation_id and pp.id = v_probation.policy_id;
    if not coalesce(v_extension, false) then
      raise exception 'Your probation preset allows no extension.' using errcode = 'MLPB5';
    end if;
    if v_today > v_probation.ends_on then
      raise exception 'A probation can''t be extended after its end date.' using errcode = 'MLPB5';
    end if;
    raise exception 'Probation extensions are not available.' using errcode = 'MLPB5';
  end if;

  select w.status into v_worker
  from public.workers w
  where w.organisation_id = new.organisation_id and w.id = new.worker_id;
  if new.decision = 'confirmed' and v_worker.status is distinct from 'active' then
    raise exception 'Only an employee still working here can be confirmed.' using errcode = 'MLPB4';
  end if;
  if new.decision = 'ended' then
    if new.note is null then
      raise exception 'Give a reason for ending the employment.' using errcode = 'MLPB6';
    end if;
    if v_worker.status is distinct from 'ended' then
      raise exception 'End the employment with this decision.' using errcode = 'MLPB4';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.probation_decisions_guard() from public, anon, authenticated;

create function private.probation_decisions_immutable()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Probation decisions are never edited or deleted.' using errcode = 'MLPB1';
end;
$$;

revoke all on function private.probation_decisions_immutable() from public, anon, authenticated;

create trigger probation_decisions_guard
  before insert on public.probation_decisions
  for each row execute function private.probation_decisions_guard();
create trigger probation_decisions_immutable
  before update or delete on public.probation_decisions
  for each row execute function private.probation_decisions_immutable();
create trigger probation_decisions_audit
  after insert on public.probation_decisions
  for each row execute function private.audit_row_change();

alter table public.probation_decisions enable row level security;

create policy probation_decisions_select on public.probation_decisions for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr'])));
create policy probation_decisions_insert on public.probation_decisions for insert to authenticated
  with check (organisation_id in (select private.role_org_ids(array['owner', 'hr'])));

revoke all on table public.probation_decisions from anon, authenticated;
-- Every column but the note: admins see the decision and its day, not the person's words. Owner
-- and HR read notes through probation_decision_notes (security review L3).
grant select (
  id, organisation_id, probation_id, worker_id, decision, extended_to, decided_on, decided_by,
  created_at
) on table public.probation_decisions to authenticated;
grant insert (organisation_id, probation_id, worker_id, decision, note, extended_to)
  on table public.probation_decisions to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. A probation for each new employee, and start-date corrections
-- ---------------------------------------------------------------------------------------------

-- AFTER INSERT on workers: permanent and contract employees get a probation from the preset in
-- force on the day they are added (in the company's time zone), starting on their start date,
-- unless its end date has already passed.
create function private.workers_start_probation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_policy record;
  v_ends date;
begin
  if new.status <> 'active' or new.employment_type not in ('permanent', 'contract') then
    return null;
  end if;
  v_today := private.org_today(new.organisation_id);
  select pp.id, pp.preset, pp.months into v_policy
  from public.probation_policies pp
  where pp.organisation_id = new.organisation_id
    and pp.effective_from <= v_today
    and (pp.effective_to is null or pp.effective_to >= v_today);
  if not found or v_policy.preset <> 'three_months' then
    return null;
  end if;
  v_ends := private.probation_end_date(new.start_date, v_policy.months);
  if v_ends < v_today then
    return null;
  end if;
  insert into public.worker_probations (
    organisation_id, worker_id, policy_id, months, starts_on, ends_on
  ) values (
    new.organisation_id, new.id, v_policy.id, v_policy.months, new.start_date, v_ends
  )
  on conflict (worker_id) do nothing;
  return null;
end;
$$;

revoke all on function private.workers_start_probation() from public, anon, authenticated;

create trigger workers_start_probation
  after insert on public.workers
  for each row execute function private.workers_start_probation();

-- AFTER UPDATE OF start_date on workers: an undecided probation follows a corrected start date.
create function private.workers_move_probation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.start_date is not distinct from old.start_date then
    return null;
  end if;
  update public.worker_probations p
  set starts_on = new.start_date,
      ends_on = private.probation_end_date(new.start_date, p.months)
  where p.organisation_id = new.organisation_id
    and p.worker_id = new.id
    and not exists (
      select 1 from public.probation_decisions d
      where d.organisation_id = p.organisation_id and d.probation_id = p.id
    );
  return null;
end;
$$;

revoke all on function private.workers_move_probation() from public, anon, authenticated;

create trigger workers_move_probation
  after update of start_date on public.workers
  for each row execute function private.workers_move_probation();

-- ---------------------------------------------------------------------------------------------
-- 5. Areas (CR.4): probations and decisions are People; the preset is Settings, read by People.
-- ---------------------------------------------------------------------------------------------

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('probation_policies', '{settings,people}', '{settings}', null, false, null),
  -- Written only by the database when an employee is added or their start date is corrected.
  ('worker_probations', '{people}', null, null, false, null),
  ('probation_decisions', '{people}', '{people}', null, false, null);

do $$
declare
  t text;
begin
  foreach t in array array['probation_policies', 'probation_decisions'] loop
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

create policy probation_policies_area on public.probation_policies as restrictive for select
  to authenticated
  using (organisation_id not in (
    select private.hidden_all_area_org_ids(array['settings', 'people'])
  ));
create policy worker_probations_area on public.worker_probations as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['people'])));
create policy probation_decisions_area on public.probation_decisions as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['people'])));

-- ---------------------------------------------------------------------------------------------
-- 6. Confirm, end, set the preset (security invoker: the caller's own RLS and the guards)
-- ---------------------------------------------------------------------------------------------

-- Confirms an employee's undecided probation. Returns the decision's id.
create function public.confirm_probation(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_note text
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_probation uuid;
  v_id uuid;
begin
  if p_organisation_id is null or not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner or HR can confirm a probation.' using errcode = '42501';
  end if;
  select p.id into v_probation
  from public.worker_probations p
  where p.organisation_id = p_organisation_id and p.worker_id = p_worker_id;
  if v_probation is null then
    raise exception 'That employee has no probation on record.' using errcode = 'MLPB2';
  end if;
  insert into public.probation_decisions (organisation_id, probation_id, worker_id, decision, note)
  values (p_organisation_id, v_probation, p_worker_id, 'confirmed', nullif(btrim(p_note), ''))
  returning id into v_id;
  return v_id;
end;
$$;

-- Ends the employment of an employee on probation (public.end_employment: the last working day,
-- their assignments closed) and records the decision with the person's reason, in one
-- transaction. Returns the decision's id.
create function public.end_probation_employment(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_end_date date,
  p_reason text
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_probation uuid;
  v_id uuid;
begin
  if p_organisation_id is null or not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner or HR can end employment during probation.'
      using errcode = '42501';
  end if;
  select p.id into v_probation
  from public.worker_probations p
  where p.organisation_id = p_organisation_id and p.worker_id = p_worker_id;
  if v_probation is null then
    raise exception 'That employee has no probation on record.' using errcode = 'MLPB2';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'Give a reason for ending the employment.' using errcode = 'MLPB6';
  end if;
  if p_worker_id in (select private.my_worker_ids()) then
    raise exception 'Someone else decides your own probation.' using errcode = 'MLPB7';
  end if;
  if exists (
    select 1 from public.probation_decisions d
    where d.organisation_id = p_organisation_id and d.probation_id = v_probation
      and d.decision in ('confirmed', 'ended')
  ) then
    raise exception 'This probation has already been decided.' using errcode = 'MLPB3';
  end if;
  perform public.end_employment(p_organisation_id, p_worker_id, p_end_date);
  insert into public.probation_decisions (organisation_id, probation_id, worker_id, decision, note)
  values (p_organisation_id, v_probation, p_worker_id, 'ended', btrim(p_reason))
  returning id into v_id;
  return v_id;
end;
$$;

-- The preset for people added from p_effective_from (today at the earliest): versions that
-- start then or later and that no probation uses are removed, the version in force closes the
-- day before, and the new one is added with no end. Returns its id.
create function public.set_probation_policy(
  p_organisation_id uuid,
  p_preset text,
  p_effective_from date
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_today date;
  v_id uuid;
begin
  if p_organisation_id is null or not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner or HR can change the probation preset.' using errcode = '42501';
  end if;
  if p_preset is null or p_preset not in ('three_months', 'none') then
    raise exception 'Choose 3 months or no probation.' using errcode = '22023';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_effective_from is null or p_effective_from < v_today then
    raise exception 'A preset starts from today at the earliest.' using errcode = 'MLPB8';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('probation_policies:' || p_organisation_id::text, 0));

  delete from public.probation_policies pp
  where pp.organisation_id = p_organisation_id
    and pp.effective_from >= p_effective_from
    and not exists (
      select 1 from public.worker_probations w
      where w.organisation_id = pp.organisation_id and w.policy_id = pp.id
    );
  if exists (
    select 1 from public.probation_policies pp
    where pp.organisation_id = p_organisation_id and pp.effective_from >= p_effective_from
  ) then
    raise exception 'The preset already applies to people added today. Change it from tomorrow.'
      using errcode = 'MLPB8';
  end if;

  update public.probation_policies pp
  set effective_to = p_effective_from - 1
  where pp.organisation_id = p_organisation_id
    and pp.effective_from < p_effective_from
    and (pp.effective_to is null or pp.effective_to >= p_effective_from);

  insert into public.probation_policies (organisation_id, preset, months, effective_from)
  values (
    p_organisation_id,
    p_preset,
    case when p_preset = 'three_months' then 3 end,
    p_effective_from
  )
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.confirm_probation(uuid, uuid, text) from public, anon;
revoke all on function public.end_probation_employment(uuid, uuid, date, text) from public, anon;
revoke all on function public.set_probation_policy(uuid, text, date) from public, anon;
grant execute on function public.confirm_probation(uuid, uuid, text) to authenticated;
grant execute on function public.end_probation_employment(uuid, uuid, date, text) to authenticated;
grant execute on function public.set_probation_policy(uuid, text, date) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6b. Reads: decision notes (owner and HR) and undecided probations filtered in the database
-- ---------------------------------------------------------------------------------------------

-- The notes of the given probations' decisions, for owner and HR (super admins hold the hr pack)
-- in a company whose role shows People; nothing for anyone else (security review L3).
create function private.probation_decision_notes(p_organisation_id uuid, p_probation_ids uuid[])
returns table (id uuid, probation_id uuid, note text)
language sql
stable
security definer
set search_path = ''
as $$
  select d.id, d.probation_id, d.note
  from public.probation_decisions d
  where p_organisation_id is not null
    and cardinality(p_probation_ids) <= 1000
    and private.has_role(p_organisation_id, array['owner', 'hr'])
    and p_organisation_id not in (select private.hidden_area_org_ids(array['people']))
    and d.organisation_id = p_organisation_id
    and d.probation_id = any (p_probation_ids)
    and d.note is not null
$$;

revoke all on function private.probation_decision_notes(uuid, uuid[]) from public, anon;
grant execute on function private.probation_decision_notes(uuid, uuid[]) to authenticated;

create function public.probation_decision_notes(p_organisation_id uuid, p_probation_ids uuid[])
returns table (id uuid, probation_id uuid, note text)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.probation_decision_notes(p_organisation_id, p_probation_ids)
$$;

revoke all on function public.probation_decision_notes(uuid, uuid[]) from public, anon;
grant execute on function public.probation_decision_notes(uuid, uuid[]) to authenticated;

-- Undecided probations of employees still working here, ending on or before p_until (the overdue
-- ones included), soonest first, at most p_limit (1 to 1000). Invoker: the caller's own RLS
-- (owner, admin, HR). The filter runs here, so a large company never gets a short or empty list
-- (security review L1).
create function public.open_probations(p_organisation_id uuid, p_until date, p_limit integer)
returns table (
  id uuid,
  worker_id uuid,
  starts_on date,
  ends_on date,
  months smallint,
  first_name text,
  last_name text,
  staff_id text,
  job_title text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select p.id, p.worker_id, p.starts_on, p.ends_on, p.months,
    w.first_name, w.last_name, w.staff_id, w.job_title
  from public.worker_probations p
  join public.workers w on w.organisation_id = p.organisation_id and w.id = p.worker_id
  where p.organisation_id = p_organisation_id
    and w.status = 'active'
    and p.ends_on <= p_until
    and not exists (
      select 1 from public.probation_decisions d
      where d.organisation_id = p.organisation_id and d.probation_id = p.id
        and d.decision in ('confirmed', 'ended')
    )
  order by p.ends_on, p.id
  limit least(greatest(coalesce(p_limit, 500), 1), 1000)
$$;

-- The same undecided probations counted: overdue (ended before p_today), in the window
-- (p_from or p_today, whichever is later, to p_until), before the window (not overdue, ending
-- before p_from) and later (after p_until).
create function public.open_probation_counts(
  p_organisation_id uuid,
  p_today date,
  p_from date,
  p_until date
)
returns table (overdue bigint, in_window bigint, before_window bigint, later bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    count(*) filter (where p.ends_on < p_today),
    count(*) filter (where p.ends_on >= greatest(p_from, p_today) and p.ends_on <= p_until),
    count(*) filter (where p.ends_on >= p_today and p.ends_on < p_from),
    count(*) filter (where p.ends_on > p_until)
  from public.worker_probations p
  join public.workers w on w.organisation_id = p.organisation_id and w.id = p.worker_id
  where p.organisation_id = p_organisation_id
    and w.status = 'active'
    and not exists (
      select 1 from public.probation_decisions d
      where d.organisation_id = p.organisation_id and d.probation_id = p.id
        and d.decision in ('confirmed', 'ended')
    )
$$;

revoke all on function public.open_probations(uuid, date, integer) from public, anon;
revoke all on function public.open_probation_counts(uuid, date, date, date) from public, anon;
grant execute on function public.open_probations(uuid, date, integer) to authenticated;
grant execute on function public.open_probation_counts(uuid, date, date, date) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. Reminders (the daily job, secret key only)
-- ---------------------------------------------------------------------------------------------

-- Undecided probations of employees still working, within 14 days of their end date or past it,
-- that have had no reminder (manager_emails kind `probation_due`), soonest first. The daily job
-- claims each with public.claim_manager_email before sending; a claim refused by the caps leaves
-- the probation here for the next day.
create function private.probation_reminders_due(p_limit integer)
returns table (
  organisation_id uuid,
  probation_id uuid,
  worker_id uuid,
  first_name text,
  last_name text,
  staff_id text,
  starts_on date,
  ends_on date
)
language sql
stable
security definer
set search_path = ''
as $$
  select p.organisation_id, p.id, p.worker_id, w.first_name, w.last_name, w.staff_id,
    p.starts_on, p.ends_on
  from public.worker_probations p
  join public.workers w on w.organisation_id = p.organisation_id and w.id = p.worker_id
  join public.organisations o on o.id = p.organisation_id
  where w.status = 'active'
    and o.people_enabled
    and p.ends_on <= private.org_today(p.organisation_id) + 14
    and not exists (
      select 1 from public.probation_decisions d
      where d.organisation_id = p.organisation_id and d.probation_id = p.id
        and d.decision in ('confirmed', 'ended')
    )
    and not exists (
      select 1 from public.manager_emails e
      where e.kind = 'probation_due' and e.ref_id = p.id
    )
  order by p.ends_on, p.id
  limit least(greatest(coalesce(p_limit, 100), 1), 200)
$$;

revoke all on function private.probation_reminders_due(integer) from public, anon, authenticated;
grant execute on function private.probation_reminders_due(integer) to service_role;

-- The cron job's entry point (secret key only), as certificate_digest_counts.
create function public.probation_reminders_due(p_limit integer)
returns table (
  organisation_id uuid,
  probation_id uuid,
  worker_id uuid,
  first_name text,
  last_name text,
  staff_id text,
  starts_on date,
  ends_on date
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.probation_reminders_due(p_limit)
$$;

revoke all on function public.probation_reminders_due(integer) from public, anon, authenticated;
grant execute on function public.probation_reminders_due(integer) to service_role;
