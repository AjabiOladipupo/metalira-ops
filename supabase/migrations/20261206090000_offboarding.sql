-- Slice L2.14 (docs/LIRA.md "L2.14 Offboarding card and leaver presets" and "What L2.14 built";
-- docs/RULES_NIGERIA.md "Leavers and offboarding presets"): ending employment records why the
-- person leaves and the notice offboarding preset A gives them, and Lira offers it as a card.
--
-- Legal basis (confirm with an adviser): the owner kept preset A, "Labour Act minimum notice"
-- (3 Dec 2026), and dropped B and C. The employment lawyer confirmed (4 Dec 2026) the s.11 bands
-- (payroll answer 6: 1 day under 3 months, 1 week from exactly 3 months to under 2 years,
-- 2 weeks from 2 to under 5 years, 1 month from 5 years), 1 day during probation unless the
-- contract sets more (follow-up answer 8), final pay due by the end of notice or at once with pay
-- in lieu (Lira work answer 1, shown by LW.1), and no property deduction without a signed
-- agreement (LW.1's set-off agreements; nothing here deducts anything). HR changes the notice
-- days with a reason.
--
-- 1. `private.offboarding_notice_days`, `private.offboarding_notice_ends_on` and
--    `private.offboarding_notice_days_worked`: preset A's pre-fill, the last day of notice (whole
--    months for each 20 days, weeks for each further 5, then weekdays, so a longer notice never
--    ends earlier; money review L1) and the notice days worked by the last day in the same unit
--    (money re-review N-H1): the days left, notice days less those worked, between 0 and the
--    notice days, are the ones paid in lieu.
--    src/lib/offboarding/presets.ts works them out the same way; the public pure wrappers let the
--    tests compare the two.
-- 2. `offboarding_policies`: the company's preset as dated versions (rule 3): preset A, with the
--    probation notice its contracts set (1 day by default, up to 30). No version means preset A
--    with 1 day. Written only through `public.set_offboarding_policy` (owner and HR packs; super
--    admins hold the hr pack), from tomorrow at the earliest, never changing a started version
--    (money review L4); owner, admin, HR and Finance read.
-- 3. `worker_offboardings`: insert-only (rule 4), one row per ending made here: the leaving
--    reason (category and text), the day notice was given, the service and notice preset A gave,
--    the notice days used (a change needs a reason), when notice ends, the working days of notice
--    after the last day, whether they are worked, paid in lieu or not owed (by default not owed
--    when the employee resigned or a fixed-term or seasonal contract ended; HR changes it with a
--    reason), when final pay is due (the last working day either way, as LW.1's final-pay run
--    shows it) and, for a redundancy, that the person confirmed the Labour Act s.20 points.
--    Written only by `end_employment_with_notice`; owner, admin, HR and Finance read every column
--    but the two reasons, which owner, super admin and HR read through
--    `public.offboarding_reasons` (security review L1).
-- 4. `public.end_employment_with_notice`: the employee page's End employment and Lira's card
--    (people.end_employment). Owner, admin and HR (private.people_bulk_assert_editor, the bulk
--    end's own check), up to 200 people, all or nothing (MLBU2 names who can't be ended), never
--    one's own record (MLOB5), never someone on a probation with no decision yet (MLOB7: that
--    ending is the probation's own decision, on the employee's page). Each person is ended
--    through public.end_employment, unchanged.
-- 5. `public.offboarding_pay_prefill`: the final-pay figures the card's estimate starts from, for
--    a last day that isn't set yet (owner, HR and Finance, who read payroll; Payroll area shown).
--    The same figures as private.payroll_final_pay_prefill (LW.1), without a run, with the
--    loss-of-office cap, what earlier items used and the item types on other standing runs.
-- 6. Audit: every row change by private.audit_row_change, plus `people.employment_ended` per
--    person (with the category and the notice) and `people.bulk_employment_ended` per batch, in
--    the same transaction; a Lira card's rows carry the `lira` channel from the request.
-- 7. Areas (CR.4): the policy is Settings (read by Settings, People or Payroll); offboardings are
--    People (read by People or Payroll, for the final-pay run's notice).
--
-- Error codes: MLOB1 an offboarding is never edited or removed, or a started policy version;
-- MLOB2 no leaving reason category; MLOB3 the s.20 confirmation (needed for a redundancy, and only
-- then); MLOB4 notice days or pay in lieu changed without a plain reason, or days out of range;
-- MLOB5 your own record; MLOB6 a policy date or probation notice that doesn't fit; MLOB7 an
-- undecided probation; MLOB8 a notice date before the start, after the last day or after today.

-- ---------------------------------------------------------------------------------------------
-- 1. Preset A
-- ---------------------------------------------------------------------------------------------

-- Preset A's bands, as src/lib/offboarding/presets.ts NOTICE_BANDS (tests compare them).
create function private.offboarding_preset_rows()
returns table (from_months integer, to_months integer, notice text, days integer)
language sql
immutable
set search_path = ''
as $$
  values
    (0, 3, '1 day', 1),
    (3, 24, '1 week', 5),
    (24, 60, '2 weeks', 10),
    (60, null::integer, '1 month', 20)
$$;

-- The days preset A pre-fills for p_months complete months of service: the band's, and in the
-- first band (under 3 months: probation under preset A) the company's probation notice, 1 to 30.
create function private.offboarding_notice_days(p_months integer, p_probation_days integer)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when coalesce(p_months, 0) < 3 then least(greatest(coalesce(p_probation_days, 1), 1), 30)
    else (
      select r.days from private.offboarding_preset_rows() r
      where p_months >= r.from_months and (r.to_months is null or p_months < r.to_months)
    )
  end
$$;

-- The last day of p_days working days' notice given on p_notice_on (money review L1): each 20
-- days are a calendar month from the notice day (date + interval clamps to the month's end), each
-- further 5 a calendar week, and the rest weekdays, Monday to Friday. A longer notice never ends
-- earlier. 0 is no notice (the notice day itself).
create function private.offboarding_notice_ends_on(p_notice_on date, p_days integer)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_day date;
  v_left integer;
begin
  if p_notice_on is null or p_days is null or p_days < 0 or p_days > 260 then
    return null;
  end if;
  v_day := (p_notice_on + make_interval(months => p_days / 20))::date + ((p_days % 20) / 5) * 7;
  v_left := p_days % 5;
  while v_left > 0 loop
    v_day := v_day + 1;
    if extract(isodow from v_day) < 6 then
      v_left := v_left - 1;
    end if;
  end loop;
  return v_day;
end;
$$;

-- The days of p_days notice given on p_notice_on worked by the last day p_end (money re-review
-- N-H1): the most k from 0 to p_days whose notice end is on or before p_end, so in the notice's
-- own unit (20 a month, 5 a week, then Monday-to-Friday weekdays, holidays not removed, whatever
-- the roster). Notice given on the last day works 0; a last day on or after the notice end works
-- all of it. As noticeDaysWorked in src/lib/offboarding/presets.ts.
create function private.offboarding_notice_days_worked(
  p_notice_on date,
  p_end date,
  p_days integer
)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_k integer := 0;
begin
  if p_notice_on is null or p_end is null or p_days is null or p_days < 0 or p_days > 260 then
    return null;
  end if;
  while v_k < p_days and private.offboarding_notice_ends_on(p_notice_on, v_k + 1) <= p_end loop
    v_k := v_k + 1;
  end loop;
  return v_k;
end;
$$;

-- The notice days left after the last day, paid in lieu when owed: p_days less those worked,
-- between 0 and p_days. As unworkedNoticeDays.
create function private.offboarding_unworked_notice_days(
  p_notice_on date,
  p_end date,
  p_days integer
)
returns integer
language sql
immutable
set search_path = ''
as $$
  select least(p_days, greatest(0, p_days - private.offboarding_notice_days_worked(p_notice_on, p_end, p_days)))
$$;

revoke all on function private.offboarding_preset_rows() from public, anon;
revoke all on function private.offboarding_notice_days(integer, integer) from public, anon;
revoke all on function private.offboarding_notice_ends_on(date, integer) from public, anon;
revoke all on function private.offboarding_notice_days_worked(date, date, integer) from public, anon;
revoke all on function private.offboarding_unworked_notice_days(date, date, integer)
  from public, anon;
grant execute on function private.offboarding_preset_rows() to authenticated, service_role;
grant execute on function private.offboarding_notice_days(integer, integer)
  to authenticated, service_role;
grant execute on function private.offboarding_notice_ends_on(date, integer)
  to authenticated, service_role;
grant execute on function private.offboarding_notice_days_worked(date, date, integer)
  to authenticated, service_role;
grant execute on function private.offboarding_unworked_notice_days(date, date, integer)
  to authenticated, service_role;

-- Pure wrappers, so the tests compare the database with src/lib/offboarding/presets.ts. Each takes
-- only its arguments and reads no table.
create function public.offboarding_preset_rows()
returns table (from_months integer, to_months integer, notice text, days integer)
language sql
immutable
security invoker
set search_path = ''
as $$ select * from private.offboarding_preset_rows() $$;

-- Preset A's notice for someone who started on p_start, given notice on p_notice_on: complete
-- months of service on that day (private.payroll_complete_months(start, day - 1), as
-- serviceMonthsOn) and the days. A definer only because members can't run
-- private.payroll_complete_months; it reads no table.
create function private.offboarding_notice_days_on(
  p_start date,
  p_notice_on date,
  p_probation_days integer
)
returns table (months integer, days integer)
language sql
immutable
security definer
set search_path = ''
as $$
  select m.n, private.offboarding_notice_days(m.n, p_probation_days)
  from (select private.payroll_complete_months(p_start, p_notice_on - 1) as n) m
$$;

revoke all on function private.offboarding_notice_days_on(date, date, integer) from public, anon;
grant execute on function private.offboarding_notice_days_on(date, date, integer)
  to authenticated, service_role;

create function public.offboarding_notice_days(
  p_start date,
  p_notice_on date,
  p_probation_days integer
)
returns table (months integer, days integer)
language sql
immutable
security invoker
set search_path = ''
as $$ select * from private.offboarding_notice_days_on(p_start, p_notice_on, p_probation_days) $$;

create function public.offboarding_notice_ends_on(p_notice_on date, p_days integer)
returns date
language sql
immutable
security invoker
set search_path = ''
as $$ select private.offboarding_notice_ends_on(p_notice_on, p_days) $$;

create function public.offboarding_unworked_notice_days(
  p_notice_on date,
  p_end date,
  p_days integer
)
returns integer
language sql
immutable
security invoker
set search_path = ''
as $$ select private.offboarding_unworked_notice_days(p_notice_on, p_end, p_days) $$;

revoke all on function public.offboarding_preset_rows() from public, anon;
revoke all on function public.offboarding_notice_days(date, date, integer) from public, anon;
revoke all on function public.offboarding_notice_ends_on(date, integer) from public, anon;
revoke all on function public.offboarding_unworked_notice_days(date, date, integer)
  from public, anon;
grant execute on function public.offboarding_preset_rows() to authenticated;
grant execute on function public.offboarding_notice_days(date, date, integer) to authenticated;
grant execute on function public.offboarding_notice_ends_on(date, integer) to authenticated;
grant execute on function public.offboarding_unworked_notice_days(date, date, integer)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. offboarding_policies
-- ---------------------------------------------------------------------------------------------

create table public.offboarding_policies (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  -- Preset A (owner, 3 Dec 2026). B and C were dropped; adding one needs a migration.
  preset text not null default 'labour_act'
    constraint offboarding_policies_preset_value check (preset = 'labour_act'),
  -- Notice during probation (the first 3 months under preset A): 1 day unless the company's
  -- contracts set a longer one (employment lawyer's follow-up answer 8).
  probation_notice_days smallint not null default 1
    constraint offboarding_policies_probation_days check (probation_notice_days between 1 and 30),
  effective_from date not null,
  effective_to date,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  constraint offboarding_policies_organisation_id_id_key unique (organisation_id, id),
  constraint offboarding_policies_dates check (effective_to >= effective_from),
  constraint offboarding_policies_no_overlap exclude using gist (
    organisation_id with =,
    daterange(effective_from, effective_to, '[]') with &&
  )
);

create index offboarding_policies_org_from_idx
  on public.offboarding_policies (organisation_id, effective_from);

comment on table public.offboarding_policies is
  'A company''s offboarding preset as dated versions (L2.14): preset A, Labour Act minimum notice, with its contracts'' probation notice. Never edited except to close effective_to; confirm with an adviser.';

-- BEFORE UPDATE/DELETE: only the end changes, from today at the earliest and never on a version
-- that has ended; a started version (from today or earlier) is never removed. Members never write
-- the table (security review L3, money review L4): only public.set_offboarding_policy, which
-- checks the owner and HR packs, so this guard checks no role.
create function private.offboarding_policies_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := coalesce(new.organisation_id, old.organisation_id);
  v_today date := private.org_today(v_org);
begin
  if tg_op = 'DELETE' then
    if old.effective_from <= v_today then
      raise exception 'This preset has started and can''t be removed. Set a new one instead.'
        using errcode = 'MLOB1';
    end if;
    return old;
  end if;

  if (
    new.id, new.organisation_id, new.preset, new.probation_notice_days, new.effective_from,
    new.created_at, new.created_by
  ) is distinct from (
    old.id, old.organisation_id, old.preset, old.probation_notice_days, old.effective_from,
    old.created_at, old.created_by
  ) then
    raise exception 'A preset version is never edited. Set a new one from a date.'
      using errcode = 'MLOB1';
  end if;
  if new.effective_to is distinct from old.effective_to then
    if old.effective_to is not null and old.effective_to < v_today then
      raise exception 'This preset version has ended and can''t change.' using errcode = 'MLOB1';
    end if;
    if new.effective_to is null or new.effective_to < v_today then
      raise exception 'A preset closes from today at the earliest.' using errcode = 'MLOB6';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.offboarding_policies_guard() from public, anon, authenticated;

create trigger offboarding_policies_guard
  before update or delete on public.offboarding_policies
  for each row execute function private.offboarding_policies_guard();
create trigger offboarding_policies_set_updated_at before update on public.offboarding_policies
  for each row execute function private.set_updated_at();
create trigger offboarding_policies_audit
  after insert or update or delete on public.offboarding_policies
  for each row execute function private.audit_row_change();

alter table public.offboarding_policies enable row level security;

create policy offboarding_policies_select on public.offboarding_policies for select
  to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'finance'])
  ));
-- Members only read it (security review L3, money review L4): every write is
-- public.set_offboarding_policy's.
revoke all on table public.offboarding_policies from anon, authenticated;
grant select on table public.offboarding_policies to authenticated;

-- The probation notice in force on p_day: the version's, or 1 day when none is set.
create function private.offboarding_probation_days(p_organisation_id uuid, p_day date)
returns table (policy_id uuid, probation_notice_days integer)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.probation_notice_days::integer
  from (select 1) one
  left join public.offboarding_policies p
    on p.organisation_id = p_organisation_id
   and p.effective_from <= p_day
   and (p.effective_to is null or p.effective_to >= p_day)
  limit 1
$$;

revoke all on function private.offboarding_probation_days(uuid, date) from public, anon, authenticated;

-- The preset for leavers from p_effective_from (tomorrow at the earliest, so a started version is
-- never changed; money review L4): versions that start then or later (none has started) are
-- removed, the version in force closes the day before, and the new one is added with no end.
-- Owner and HR packs only (super admins hold the hr pack), in a company whose role shows Settings.
-- Returns its id.
create function private.set_offboarding_policy(
  p_organisation_id uuid,
  p_probation_notice_days integer,
  p_effective_from date
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_id uuid;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr'])
    or p_organisation_id in (select private.hidden_area_org_ids(array['settings'])) then
    raise exception 'Only an owner or HR can change the offboarding preset.'
      using errcode = '42501';
  end if;
  if p_probation_notice_days is null or p_probation_notice_days not between 1 and 30 then
    raise exception 'Notice during probation is 1 to 30 working days.' using errcode = 'MLOB6';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_effective_from is null or p_effective_from <= v_today then
    raise exception 'A preset starts from tomorrow at the earliest.' using errcode = 'MLOB6';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('offboarding_policies:' || p_organisation_id::text, 0)
  );

  delete from public.offboarding_policies pp
  where pp.organisation_id = p_organisation_id
    and pp.effective_from >= p_effective_from
    and not exists (
      select 1 from public.worker_offboardings o
      where o.organisation_id = pp.organisation_id and o.policy_id = pp.id
    );
  if exists (
    select 1 from public.offboarding_policies pp
    where pp.organisation_id = p_organisation_id and pp.effective_from >= p_effective_from
  ) then
    raise exception 'The preset already applies from that day. Change it from tomorrow.'
      using errcode = 'MLOB6';
  end if;

  update public.offboarding_policies pp
  set effective_to = p_effective_from - 1
  where pp.organisation_id = p_organisation_id
    and pp.effective_from < p_effective_from
    and (pp.effective_to is null or pp.effective_to >= p_effective_from);

  insert into public.offboarding_policies (
    organisation_id, preset, probation_notice_days, effective_from, created_by
  )
  values (
    p_organisation_id, 'labour_act', p_probation_notice_days, p_effective_from,
    private.session_uid()
  )
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.set_offboarding_policy(uuid, integer, date) from public, anon;
grant execute on function private.set_offboarding_policy(uuid, integer, date) to authenticated;

create function public.set_offboarding_policy(
  p_organisation_id uuid,
  p_probation_notice_days integer,
  p_effective_from date
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_offboarding_policy(p_organisation_id, p_probation_notice_days, p_effective_from)
$$;

revoke all on function public.set_offboarding_policy(uuid, integer, date) from public, anon;
grant execute on function public.set_offboarding_policy(uuid, integer, date) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. worker_offboardings
-- ---------------------------------------------------------------------------------------------

create table public.worker_offboardings (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  -- The last working day (workers.end_date).
  end_date date not null,
  -- The day the notice is given: today by default, or the day the person says (never before the
  -- start, after the last day or after today; money review M1).
  notice_on date not null,
  category text not null
    constraint worker_offboardings_category_value check (category in (
      'resigned', 'dismissed', 'redundancy', 'contract_ended', 'end_of_season', 'other'
    )),
  reason text not null
    constraint worker_offboardings_reason_text check (
      char_length(reason) between 3 and 500 and not private.has_personal_number(reason)
    ),
  service_months integer not null constraint worker_offboardings_service check (service_months >= 0),
  policy_id uuid,
  -- What preset A pre-filled, and the days used (HR's change needs a reason).
  preset_notice_days smallint not null
    constraint worker_offboardings_preset_days check (preset_notice_days between 1 and 30),
  notice_days smallint not null
    constraint worker_offboardings_notice_days check (notice_days between 0 and 260),
  notice_reason text
    constraint worker_offboardings_notice_reason_text check (
      notice_reason is null
      or (char_length(notice_reason) between 3 and 500 and not private.has_personal_number(notice_reason))
    ),
  notice_ends_on date not null,
  -- The notice days not worked by the last day, in notice days (money re-review N-H1; never more
  -- than the notice): only these are paid in lieu (money review H1).
  unworked_notice_days smallint not null
    constraint worker_offboardings_unworked_days check (unworked_notice_days between 0 and 260),
  notice_outcome text not null
    constraint worker_offboardings_outcome_value check (
      notice_outcome in ('worked', 'in_lieu', 'not_owed')
    ),
  -- Final pay is due on the last working day: the end of notice, or the termination date with pay
  -- in lieu (s.11(9); LW.1's finalPayDue).
  final_pay_due_on date not null,
  -- For a redundancy: the person confirmed the Labour Act s.20 points (the app never judges them).
  redundancy_confirmed boolean not null default false,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  constraint worker_offboardings_organisation_id_id_key unique (organisation_id, id),
  constraint worker_offboardings_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint worker_offboardings_policy_fkey foreign key (organisation_id, policy_id)
    references public.offboarding_policies (organisation_id, id),
  -- A notice that differs from preset A, or pay in lieu that differs from the leaving reason's
  -- default, needs HR's reason.
  constraint worker_offboardings_notice_changed check (
    notice_reason is not null
    or (
      notice_days = preset_notice_days
      and (
        unworked_notice_days = 0
        or (notice_outcome = 'in_lieu')
          = (category not in ('resigned', 'contract_ended', 'end_of_season'))
      )
    )
  ),
  constraint worker_offboardings_notice_on check (notice_on <= end_date),
  -- Days in lieu are counted in notice days (money re-review N-H1): never more than the notice.
  constraint worker_offboardings_unworked_within check (unworked_notice_days <= notice_days),
  constraint worker_offboardings_unworked_after_end check (
    end_date < notice_ends_on or unworked_notice_days = 0
  ),
  constraint worker_offboardings_outcome_fits check (
    case
      when notice_days = 0 then notice_outcome = 'not_owed' and unworked_notice_days = 0
      when unworked_notice_days = 0 then notice_outcome = 'worked'
      else notice_outcome in ('in_lieu', 'not_owed')
    end
  ),
  constraint worker_offboardings_due check (final_pay_due_on = end_date),
  constraint worker_offboardings_redundancy check (
    redundancy_confirmed = (category = 'redundancy')
  )
);

create index worker_offboardings_worker_idx
  on public.worker_offboardings (organisation_id, worker_id, created_at desc);

comment on table public.worker_offboardings is
  'Insert-only record of each ending of employment made with offboarding preset A (L2.14): the leaving reason, the notice preset A gave and the days used, the notice days left after the last day, worked, paid in lieu or not owed, and when final pay is due.';

create function private.worker_offboardings_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'An offboarding record is never edited or removed.' using errcode = 'MLOB1';
end;
$$;

revoke all on function private.worker_offboardings_guard() from public, anon, authenticated;

create trigger worker_offboardings_guard
  before update or delete on public.worker_offboardings
  for each row execute function private.worker_offboardings_guard();
create trigger worker_offboardings_audit
  after insert on public.worker_offboardings
  for each row execute function private.audit_row_change();

alter table public.worker_offboardings enable row level security;

create policy worker_offboardings_select on public.worker_offboardings for select
  to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'finance'])
  ));

-- Members never write it directly: only end_employment_with_notice (below). They read every
-- column but the two reasons (security review L1: Finance and admins never read why someone
-- left); owner, super admin and HR read those through public.offboarding_reasons (its private
-- definer checks the role).
revoke all on table public.worker_offboardings from anon, authenticated;
grant select (
  id, organisation_id, worker_id, end_date, notice_on, category, service_months, policy_id,
  preset_notice_days, notice_days, notice_ends_on, unworked_notice_days, notice_outcome,
  final_pay_due_on, redundancy_confirmed, created_by, created_at
) on table public.worker_offboardings to authenticated;

-- The leaving reason and the notice reason of a worker's endings, newest first: owner and HR packs
-- (super admins hold the hr pack), in a company whose role shows People.
create function private.offboarding_reasons(p_organisation_id uuid, p_worker_id uuid)
returns table (
  id uuid,
  end_date date,
  category text,
  reason text,
  notice_reason text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr'])
    or p_organisation_id in (select private.hidden_area_org_ids(array['people'])) then
    raise exception 'Only an owner or HR reads why someone left.' using errcode = '42501';
  end if;
  return query
    select o.id, o.end_date, o.category, o.reason, o.notice_reason, o.created_at
    from public.worker_offboardings o
    where o.organisation_id = p_organisation_id and o.worker_id = p_worker_id
    order by o.created_at desc, o.id
    limit 50;
end;
$$;

revoke all on function private.offboarding_reasons(uuid, uuid) from public, anon;
grant execute on function private.offboarding_reasons(uuid, uuid) to authenticated;

create function public.offboarding_reasons(p_organisation_id uuid, p_worker_id uuid)
returns table (
  id uuid,
  end_date date,
  category text,
  reason text,
  notice_reason text,
  created_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$ select * from private.offboarding_reasons(p_organisation_id, p_worker_id) $$;

revoke all on function public.offboarding_reasons(uuid, uuid) from public, anon;
grant execute on function public.offboarding_reasons(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Areas (CR.4)
-- ---------------------------------------------------------------------------------------------

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('offboarding_policies', '{settings,people,payroll}', '{settings}', null, false, null),
  ('worker_offboardings', '{people,payroll}', '{people}', null, false, null);

do $$
declare
  t text;
begin
  foreach t in array array['offboarding_policies', 'worker_offboardings'] loop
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

create policy offboarding_policies_area on public.offboarding_policies as restrictive for select
  to authenticated
  using (organisation_id not in (
    select private.hidden_all_area_org_ids(array['settings', 'people', 'payroll'])
  ));
create policy worker_offboardings_area on public.worker_offboardings as restrictive for select
  to authenticated
  using (organisation_id not in (
    select private.hidden_all_area_org_ids(array['people', 'payroll'])
  ));

-- ---------------------------------------------------------------------------------------------
-- 5. End employment with notice
-- ---------------------------------------------------------------------------------------------

-- A changed notice's reason: 3 to 500 characters of plain text, no web addresses, no personal
-- numbers (the leaving reason's rules, private.people_bulk_reason, with this field's code).
create function private.offboarding_notice_reason(p_reason text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
begin
  if v_reason is null or char_length(v_reason) < 3 then
    raise exception 'Say why the notice differs from the preset.' using errcode = 'MLOB4';
  end if;
  if char_length(v_reason) > 500 or v_reason ~ '[\x01-\x1f\x7f-\x9f<>]' or v_reason ~* '(://|www\.)'
    or private.has_personal_number(v_reason) then
    raise exception 'Keep the notice reason to 500 characters of plain text, without web addresses or personal numbers.'
      using errcode = 'MLOB4';
  end if;
  return v_reason;
end;
$$;

revoke all on function private.offboarding_notice_reason(text) from public, anon, authenticated;

-- p_notice_on: the day notice is given, null for today (or the last day once it has passed);
-- p_notice_in_lieu: whether unworked notice is paid in lieu, null for the leaving reason's default
-- (not for a resignation or a fixed-term or seasonal contract ending; confirm with an adviser).
create function private.end_employment_with_notice(
  p_organisation_id uuid,
  p_worker_ids uuid[],
  p_end_date date,
  p_category text,
  p_reason text,
  p_notice_days integer,
  p_notice_reason text,
  p_redundancy_confirmed boolean,
  p_notice_on date,
  p_notice_in_lieu boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
  v_reason text;
  v_notice_reason text;
  v_refusals jsonb;
  v_today date;
  v_notice_on date;
  v_default_in_lieu boolean;
  v_in_lieu boolean;
  v_undecided integer;
  v_policy uuid;
  v_probation_days integer;
  v_row record;
  v_months integer;
  v_preset integer;
  v_days integer;
  v_ends date;
  v_unworked integer;
  v_outcome text;
  v_people jsonb := '[]'::jsonb;
  v_count integer := 0;
begin
  perform private.people_bulk_assert_editor(p_organisation_id);
  if p_end_date is null then
    raise exception 'Choose the last working day.' using errcode = 'MLBU4';
  end if;
  if p_category is null or p_category not in (
    'resigned', 'dismissed', 'redundancy', 'contract_ended', 'end_of_season', 'other'
  ) then
    raise exception 'Choose why they are leaving.' using errcode = 'MLOB2';
  end if;
  v_reason := private.people_bulk_reason(p_reason);
  if p_category = 'redundancy' and not coalesce(p_redundancy_confirmed, false) then
    raise exception 'For a redundancy, confirm the three Labour Act s.20 points.'
      using errcode = 'MLOB3';
  end if;
  if p_category <> 'redundancy' and coalesce(p_redundancy_confirmed, false) then
    raise exception 'The Labour Act s.20 points are only for a redundancy.' using errcode = 'MLOB3';
  end if;
  if p_notice_days is not null and p_notice_days not between 0 and 260 then
    raise exception 'Notice is 0 to 260 working days.' using errcode = 'MLOB4';
  end if;
  v_default_in_lieu := p_category not in ('resigned', 'contract_ended', 'end_of_season');
  v_in_lieu := coalesce(p_notice_in_lieu, v_default_in_lieu);
  if p_notice_days is not null or v_in_lieu <> v_default_in_lieu then
    v_notice_reason := private.offboarding_notice_reason(p_notice_reason);
  elsif nullif(btrim(coalesce(p_notice_reason, '')), '') is not null then
    raise exception 'A notice reason goes with changed notice days or pay in lieu.'
      using errcode = 'MLOB4';
  end if;
  v_ids := private.people_bulk_ids(p_worker_ids, 200);
  if v_ids && array(select private.my_worker_ids()) then
    raise exception 'Someone else ends your own employment.' using errcode = 'MLOB5';
  end if;

  v_today := private.org_today(p_organisation_id);
  v_notice_on := coalesce(p_notice_on, least(v_today, p_end_date));
  if v_notice_on > v_today or v_notice_on > p_end_date then
    raise exception 'Notice is given on or before today and the last working day.'
      using errcode = 'MLOB8';
  end if;
  select d.policy_id, coalesce(d.probation_notice_days, 1)
  into v_policy, v_probation_days
  from private.offboarding_probation_days(p_organisation_id, v_notice_on) d;
  v_probation_days := coalesce(v_probation_days, 1);

  -- Lock everyone selected, in one order, so two batches never interleave on the same people.
  perform 1
  from public.workers w
  where w.organisation_id = p_organisation_id
    and w.id = any (v_ids)
  order by w.id
  for update;

  -- An undecided probation ends through the probation's own decision, on the employee's page
  -- (security review M1; slice L2.18's end_probation_employment).
  select count(*) into v_undecided
  from public.worker_probations p
  where p.organisation_id = p_organisation_id
    and p.worker_id = any (v_ids)
    and not exists (
      select 1 from public.probation_decisions d
      where d.organisation_id = p.organisation_id and d.probation_id = p.id
        and d.decision in ('confirmed', 'ended')
    );
  if v_undecided > 0 then
    raise exception '% of these people % on probation with no decision yet. End their employment on their page, under Probation.',
      v_undecided, case when v_undecided = 1 then 'is' else 'are' end
      using errcode = 'MLOB7';
  end if;

  if exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = any (v_ids)
      and w.start_date > v_notice_on
  ) then
    raise exception 'Notice can''t be given before someone''s start date.' using errcode = 'MLOB8';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'worker_id', c.worker_id,
    'name', c.name,
    'staff_id', c.staff_id,
    'reason', c.refusal
  )), '[]'::jsonb)
  into v_refusals
  from private.people_bulk_end_check(p_organisation_id, v_ids, p_end_date) c
  where c.refusal is not null;

  if jsonb_array_length(v_refusals) > 0 then
    raise exception 'Nobody was ended: % of the people selected can''t be.',
      jsonb_array_length(v_refusals)
      using errcode = 'MLBU2', detail = v_refusals::text;
  end if;

  for v_row in
    select w.id, w.status, w.end_date, w.start_date
    from public.workers w
    where w.organisation_id = p_organisation_id
      and w.id = any (v_ids)
    order by w.id
  loop
    v_months := private.payroll_complete_months(v_row.start_date, v_notice_on - 1);
    v_preset := private.offboarding_notice_days(v_months, v_probation_days);
    v_days := coalesce(p_notice_days, v_preset);
    v_ends := private.offboarding_notice_ends_on(v_notice_on, v_days);
    v_unworked := private.offboarding_unworked_notice_days(v_notice_on, p_end_date, v_days);
    v_outcome := case
      when v_days = 0 then 'not_owed'
      when v_unworked = 0 then 'worked'
      when v_in_lieu then 'in_lieu'
      else 'not_owed'
    end;

    insert into public.worker_offboardings (
      organisation_id, worker_id, end_date, notice_on, category, reason, service_months,
      policy_id, preset_notice_days, notice_days, notice_reason, notice_ends_on,
      unworked_notice_days, notice_outcome, final_pay_due_on, redundancy_confirmed
    )
    values (
      p_organisation_id, v_row.id, p_end_date, v_notice_on, p_category, v_reason, v_months,
      v_policy, v_preset, v_days,
      case
        when v_days <> v_preset or (v_unworked > 0 and v_in_lieu <> v_default_in_lieu)
          then v_notice_reason
      end,
      v_ends, v_unworked, v_outcome, p_end_date, p_category = 'redundancy'
    );

    -- The single rule, unchanged: the row triggers audit the worker and assignment changes.
    perform public.end_employment(p_organisation_id, v_row.id, p_end_date);
    perform private.log_audit_impl(
      p_organisation_id,
      'people.employment_ended',
      'workers',
      v_row.id,
      jsonb_build_object('status', v_row.status, 'end_date', v_row.end_date),
      jsonb_build_object(
        'status', 'ended', 'end_date', p_end_date, 'category', p_category,
        'notice_on', v_notice_on, 'notice_days', v_days, 'preset_notice_days', v_preset,
        'unworked_notice_days', v_unworked, 'notice_outcome', v_outcome,
        'final_pay_due_on', p_end_date
      ),
      v_reason
    );
    v_people := v_people || jsonb_build_object(
      'worker_id', v_row.id,
      'service_months', v_months,
      'preset_notice_days', v_preset,
      'notice_days', v_days,
      'notice_ends_on', v_ends,
      'unworked_notice_days', v_unworked,
      'notice_outcome', v_outcome,
      'final_pay_due_on', p_end_date
    );
    v_count := v_count + 1;
  end loop;

  perform private.log_audit_impl(
    p_organisation_id,
    'people.bulk_employment_ended',
    'workers',
    null,
    null,
    jsonb_build_object(
      'count', v_count, 'end_date', p_end_date, 'category', p_category,
      'worker_ids', to_jsonb(v_ids)
    ),
    v_reason
  );

  return jsonb_build_object(
    'ended', v_count, 'end_date', p_end_date, 'notice_on', v_notice_on, 'people', v_people
  );
end;
$$;

revoke all on function private.end_employment_with_notice(
  uuid, uuid[], date, text, text, integer, text, boolean, date, boolean
) from public, anon;
grant execute on function private.end_employment_with_notice(
  uuid, uuid[], date, text, text, integer, text, boolean, date, boolean
) to authenticated;

create function public.end_employment_with_notice(
  p_organisation_id uuid,
  p_worker_ids uuid[],
  p_end_date date,
  p_category text,
  p_reason text,
  p_notice_days integer,
  p_notice_reason text,
  p_redundancy_confirmed boolean,
  p_notice_on date,
  p_notice_in_lieu boolean
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.end_employment_with_notice(
    p_organisation_id, p_worker_ids, p_end_date, p_category, p_reason, p_notice_days,
    p_notice_reason, p_redundancy_confirmed, p_notice_on, p_notice_in_lieu
  )
$$;

revoke all on function public.end_employment_with_notice(
  uuid, uuid[], date, text, text, integer, text, boolean, date, boolean
) from public, anon;
grant execute on function public.end_employment_with_notice(
  uuid, uuid[], date, text, text, integer, text, boolean, date, boolean
) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. The final-pay estimate's figures, before the last day is set
-- ---------------------------------------------------------------------------------------------

-- Per worker, what private.payroll_final_pay_prefill (LW.1) gives on a final-pay run, for a last
-- day of p_end_date that isn't recorded yet: the basic of the pay version in force that day (monthly
-- pay only), the divisor, the annual working days and the leave-in-lieu days. Owner, HR and
-- Finance (who read payroll), in a company whose role shows Payroll; at most 200 workers.
create function private.offboarding_pay_prefill(
  p_organisation_id uuid,
  p_worker_ids uuid[],
  p_end_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_out jsonb;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr', 'finance'])
    or p_organisation_id in (select private.hidden_area_org_ids(array['payroll'])) then
    raise exception 'Only an owner, HR or Finance can read payroll.' using errcode = '42501';
  end if;
  if p_end_date is null or cardinality(coalesce(p_worker_ids, '{}')) > 200 then
    raise exception 'Choose up to 200 people and a last working day.' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(x.doc order by x.worker_id), '[]'::jsonb) into v_out
  from (
    select w.id as worker_id, jsonb_build_object(
      'worker_id', w.id,
      'start_date', w.start_date,
      'end_date', p_end_date,
      'basic_monthly_kobo', (
        select case when pr.pay_type = 'monthly' then pr.basic_kobo::text end
        from public.pay_rates pr
        where pr.organisation_id = p_organisation_id and pr.worker_id = w.id
          and pr.effective_from <= p_end_date
          and (pr.effective_to is null or pr.effective_to >= p_end_date)
        order by pr.effective_from desc
        limit 1
      ),
      'divisor_days', o.hourly_rate_divisor_days,
      'annual_working_days', private.annual_working_days_on(p_organisation_id, p_end_date),
      'leave', private.payroll_leave_in_lieu(
        p_organisation_id, w.id, w.start_date, p_end_date, null
      ),
      -- Money review L2: the loss-of-office cap in force on the last day (as
      -- private.payroll_exempt_cap without a run), what the worker's earlier items used, and the
      -- item types already on a standing run.
      'exempt_cap_kobo', coalesce(
        (select t.loss_of_office_exempt_kobo from public.tax_rule_sets t
         where t.organisation_id = p_organisation_id and t.effective_from <= p_end_date
           and (t.effective_to is null or t.effective_to >= p_end_date)
         order by t.effective_from desc limit 1),
        5000000000::bigint
      )::text,
      'exempt_used_kobo', (
        select coalesce(sum(i.exempt_kobo), 0)::text
        from public.payroll_final_pay_items i
        join public.payroll_runs ir on ir.organisation_id = i.organisation_id and ir.id = i.run_id
        where i.organisation_id = p_organisation_id and i.worker_id = w.id
          and ir.status <> 'reversed' and ir.kind <> 'reversal' and ir.discarded_at is null
      ),
      'other_run_item_types', coalesce((
        select jsonb_agg(distinct i.item_type)
        from public.payroll_final_pay_items i
        join public.payroll_runs ir on ir.organisation_id = i.organisation_id and ir.id = i.run_id
        where i.organisation_id = p_organisation_id and i.worker_id = w.id
          and ir.status <> 'reversed' and ir.kind <> 'reversal' and ir.discarded_at is null
      ), '[]'::jsonb)
    ) as doc
    from public.workers w
    join public.organisations o on o.id = w.organisation_id
    where w.organisation_id = p_organisation_id
      and w.id = any (p_worker_ids)
      and w.status = 'active'
      and w.start_date <= p_end_date
  ) x;
  return v_out;
end;
$$;

revoke all on function private.offboarding_pay_prefill(uuid, uuid[], date) from public, anon;
grant execute on function private.offboarding_pay_prefill(uuid, uuid[], date) to authenticated;

create function public.offboarding_pay_prefill(
  p_organisation_id uuid,
  p_worker_ids uuid[],
  p_end_date date
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.offboarding_pay_prefill(p_organisation_id, p_worker_ids, p_end_date) $$;

revoke all on function public.offboarding_pay_prefill(uuid, uuid[], date) from public, anon;
grant execute on function public.offboarding_pay_prefill(uuid, uuid[], date) to authenticated;
