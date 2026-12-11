-- Slice 8.3: KPIs, metrics, risks (docs/PHASE_8.md "What 8.3 built"; CLAUDE.md rules 2, 4 and 9).
-- Owner decisions of 10 Dec 2026; merge approval for Phase 8 given 11 Dec 2026. No amounts in a
-- KPI: costing is the budget's (8.4).
--
-- 1. public.project_kpis: a project's KPIs: name, unit, direction (higher or lower is better), a
--    target and an optional amber threshold. Values are whole thousandths (value_milli, as stock
--    quantities in 7.2), never floats. The name, target and threshold may be changed (audited);
--    the unit and direction are fixed once set (MLKP2); a KPI is retired, never deleted (MLKP1),
--    and a retired one takes no change or reading (MLKP5).
-- 2. public.project_kpi_measurements: insert-only readings (MLKP1). Each copies the KPI's
--    direction, target and threshold as they were and carries its red, amber or green status,
--    worked out by private.project_kpi_status (the twin of kpiStatus in
--    src/lib/project-kpis.ts) and checked by the table for every writer. A wrong reading is
--    corrected by a new one that names it, with a reason (corrects_id, once, MLKPA).
-- 3. public.project_risks and public.project_risk_updates: a risks and issues log. A risk has a
--    likelihood and an impact, an issue a severity (MLKP7); an owner (a manager on the project or
--    its manager, MLKP8), a mitigation and a status (open, being handled, closed). Every change,
--    status included, is a new update row with the whole state, an actor and a reason; nothing is
--    edited or deleted (MLKP1).
--
-- Who: the runners (private.assert_project_runner: owner, super admin, admin, ops manager and the
-- Projects pack, Projects area shown) write; the project readers (the runners and Finance) read.
-- HR and line managers, who read the projects list for mapping, don't. Rows are written only by
-- the definers below and audited by the row triggers.
--
-- Refusals (SQLSTATE), mapped in src/server/projects/kpis.ts:
--   MLKP1 never edited or deleted   MLKP2 a KPI's project, unit and direction are fixed
--   MLKP3 a cancelled project   MLKP4 the amber threshold is on the wrong side of the target
--   MLKP5 a retired KPI   MLKP6 changed since it was opened   MLKP7 a risk takes likelihood and
--   impact, an issue severity   MLKP8 the owner isn't on the project   MLKP9 too many
--   MLKPA a correction names another KPI's reading, or one corrected already   MLKPB nothing
--   changes   MLKPC an amount in a KPI's name or unit   MLKPD a reading dated after today
--   MLKPE a KPI of that name is on the project already   MLKPF a correction keeps the date and
--   rule of the reading it corrects   MLKPG a risk owner who isn't a member of the company
--   42501 the wrong role; MLAR1 Projects
--   hidden; 22023 invalid text or number; P0002 not found

-- ---------------------------------------------------------------------------------------------
-- 1. Pure helpers
-- ---------------------------------------------------------------------------------------------

-- A KPI reading's status (the twin of kpiStatus in src/lib/project-kpis.ts). Higher is better:
-- green at or above the target, amber at or above the amber threshold (when set), else red.
-- Lower is better: green at or below the target, amber at or below the threshold, else red.
create function private.project_kpi_status(
  p_direction text,
  p_target bigint,
  p_amber bigint,
  p_value bigint
)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_direction is null or p_target is null or p_value is null then null
    when p_direction = 'higher' then
      case
        when p_value >= p_target then 'green'
        when p_amber is not null and p_value >= p_amber then 'amber'
        else 'red'
      end
    when p_direction = 'lower' then
      case
        when p_value <= p_target then 'green'
        when p_amber is not null and p_value <= p_amber then 'amber'
        else 'red'
      end
  end
$$;

revoke all on function private.project_kpi_status(text, bigint, bigint, bigint) from public, anon;
-- The measurements table's check calls it as whoever inserts.
grant execute on function private.project_kpi_status(text, bigint, bigint, bigint)
  to authenticated, service_role;

-- A number typed on the form as whole thousandths: up to 12 digits before the point and 3 after,
-- an optional minus sign. Commas only between groups of three (1,250.5); a decimal comma (97,5)
-- is refused, never read as 975 (review L1). Refused (22023) otherwise.
create function private.project_kpi_milli(p_value text, p_message text)
returns bigint
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text := btrim(normalize(coalesce(p_value, ''), NFKC));
begin
  if v_text !~ '^-?([0-9]{1,3}(,[0-9]{3})+|[0-9]{1,12})(\.[0-9]{1,3})?$'
    or char_length(split_part(replace(ltrim(v_text, '-'), ',', ''), '.', 1)) > 12 then
    raise exception '%', p_message using errcode = '22023';
  end if;
  return round(replace(v_text, ',', '')::numeric * 1000)::bigint;
end;
$$;

revoke all on function private.project_kpi_milli(text, text) from public, anon, authenticated;

-- Plain text for the KPI and risk log: NFKC, then one line (runs of white space made one space)
-- or, with p_multiline, line breaks kept (at most one blank line in a row). Null when empty and
-- not required. Refused (22023): control characters, angle brackets, web addresses, personal
-- numbers (rule 9, with the incident text rule for 10 or more digits joined by separators).
create function private.project_log_text(
  p_text text,
  p_min integer,
  p_max integer,
  p_message text,
  p_required boolean,
  p_multiline boolean
)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text := normalize(coalesce(p_text, ''), NFKC);
begin
  if p_multiline then
    v_text := regexp_replace(v_text, '\r\n?', E'\n', 'g');
    v_text := regexp_replace(v_text, '[\t ]+', ' ', 'g');
    v_text := regexp_replace(v_text, ' ?\n ?', E'\n', 'g');
    v_text := regexp_replace(v_text, '\n{3,}', E'\n\n', 'g');
    v_text := nullif(btrim(v_text, E' \n'), '');
  else
    v_text := nullif(btrim(regexp_replace(v_text, '\s+', ' ', 'g')), '');
  end if;
  if v_text is null then
    if p_required then
      raise exception '%', p_message using errcode = '22023';
    end if;
    return null;
  end if;
  if char_length(v_text) < p_min or char_length(v_text) > p_max
    or v_text ~ '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]' or v_text ~* '(://|www\.)'
    or private.has_personal_number(v_text)
    or v_text ~ private.incident_long_number_pattern() then
    raise exception '%', p_message using errcode = '22023';
  end if;
  return v_text;
end;
$$;

revoke all on function private.project_log_text(text, integer, integer, text, boolean, boolean)
  from public, anon, authenticated;

-- A KPI's name and unit hold no amount (MLKPC): the scope rules of 8.2 (a currency sign or word,
-- a capital N right before digits, money shorthand on a number). Money is the budget's (8.4).
create function private.project_kpi_no_amount(p_text text)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_text ~* '(₦|[$£€]|\m(ngn|usd|naira|kobo|dollars?)\M)'
    or p_text ~ '(^|[^[:alnum:]])N ?[0-9]'
    or p_text ~* '[0-9]( ?(million|billion|bn)|k)\M' then
    raise exception 'A KPI isn''t an amount. Track money on the project''s budget.'
      using errcode = 'MLKPC';
  end if;
end;
$$;

revoke all on function private.project_kpi_no_amount(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

create table public.project_kpis (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  name text not null constraint project_kpis_name check (char_length(name) between 2 and 120),
  unit text not null constraint project_kpis_unit check (char_length(unit) between 1 and 20),
  direction text not null constraint project_kpis_direction check (direction in ('higher', 'lower')),
  target_milli bigint not null
    constraint project_kpis_target_range check (target_milli between -999999999999999 and 999999999999999),
  amber_milli bigint
    constraint project_kpis_amber_range check (amber_milli between -999999999999999 and 999999999999999),
  retired_at timestamptz,
  retired_by uuid,
  created_by uuid not null,
  created_by_membership_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint project_kpis_organisation_id_id_key unique (organisation_id, id),
  constraint project_kpis_org_id_project_key unique (organisation_id, id, project_id),
  constraint project_kpis_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id),
  -- The amber band sits between red and green (MLKP4).
  constraint project_kpis_amber_side check (
    amber_milli is null
    or (direction = 'higher' and amber_milli < target_milli)
    or (direction = 'lower' and amber_milli > target_milli)
  ),
  constraint project_kpis_retired_shape check ((retired_at is null) = (retired_by is null))
);

create index project_kpis_org_project_idx on public.project_kpis (organisation_id, project_id);
create unique index project_kpis_live_name_key on public.project_kpis (project_id, lower(name))
  where retired_at is null;

comment on table public.project_kpis is
  'A project''s KPIs (slice 8.3): name, unit, direction, target and optional amber threshold, in whole thousandths. Never deleted (retired instead); unit and direction fixed. Written only through save_project_kpi and retire_project_kpi.';

create table public.project_kpi_measurements (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  kpi_id uuid not null,
  measured_on date not null
    constraint project_kpi_measurements_date check (measured_on between date '2000-01-01' and date '2100-12-31'),
  value_milli bigint not null
    constraint project_kpi_measurements_value_range check (value_milli between -999999999999999 and 999999999999999),
  -- The KPI as it stood when the reading was taken.
  direction text not null
    constraint project_kpi_measurements_direction check (direction in ('higher', 'lower')),
  target_milli bigint not null,
  amber_milli bigint,
  status text not null
    constraint project_kpi_measurements_status_value check (status in ('red', 'amber', 'green')),
  note text constraint project_kpi_measurements_note check (note is null or char_length(note) between 3 and 500),
  -- The reading this one corrects (same KPI), with the reason in note.
  corrects_id uuid,
  recorded_by uuid not null,
  recorded_by_membership_id uuid,
  recorded_at timestamptz not null default now(),
  constraint project_kpi_measurements_organisation_id_id_key unique (organisation_id, id),
  constraint project_kpi_measurements_org_id_kpi_key unique (organisation_id, id, kpi_id),
  constraint project_kpi_measurements_corrects_key unique (corrects_id),
  constraint project_kpi_measurements_kpi_fkey foreign key (organisation_id, kpi_id, project_id)
    references public.project_kpis (organisation_id, id, project_id),
  constraint project_kpi_measurements_corrects_fkey foreign key (organisation_id, corrects_id, kpi_id)
    references public.project_kpi_measurements (organisation_id, id, kpi_id),
  constraint project_kpi_measurements_not_self check (corrects_id is null or corrects_id <> id),
  constraint project_kpi_measurements_correction_reason check (corrects_id is null or note is not null),
  -- The status always follows the rule, whoever writes.
  constraint project_kpi_measurements_status_rule check (
    status = private.project_kpi_status(direction, target_milli, amber_milli, value_milli)
  )
);

create index project_kpi_measurements_kpi_idx
  on public.project_kpi_measurements (kpi_id, measured_on desc, recorded_at desc);
create index project_kpi_measurements_org_project_idx
  on public.project_kpi_measurements (organisation_id, project_id);

comment on table public.project_kpi_measurements is
  'KPI readings (slice 8.3), insert-only: the value, the KPI''s direction, target and threshold as they stood, and the red, amber or green status from private.project_kpi_status. Corrections are new rows naming the reading they correct. Written only through record_project_kpi_measurement.';

create table public.project_risks (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  kind text not null constraint project_risks_kind check (kind in ('risk', 'issue')),
  title text not null constraint project_risks_title check (char_length(title) between 3 and 160),
  description text
    constraint project_risks_description check (description is null or char_length(description) between 1 and 2000),
  created_by uuid not null,
  created_by_membership_id uuid,
  created_at timestamptz not null default now(),
  constraint project_risks_organisation_id_id_key unique (organisation_id, id),
  constraint project_risks_org_id_project_kind_key unique (organisation_id, id, project_id, kind),
  constraint project_risks_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id)
);

create index project_risks_org_project_idx on public.project_risks (organisation_id, project_id);

comment on table public.project_risks is
  'A project''s risks and issues (slice 8.3): kind, title and description, insert-only. Their state is the latest project_risk_updates row. Written only through log_project_risk.';

create table public.project_risk_updates (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  risk_id uuid not null,
  kind text not null constraint project_risk_updates_kind check (kind in ('risk', 'issue')),
  seq integer not null constraint project_risk_updates_seq check (seq between 1 and 10000),
  status text not null
    constraint project_risk_updates_status_value check (status in ('open', 'in_progress', 'closed')),
  likelihood text constraint project_risk_updates_likelihood check (likelihood in ('low', 'medium', 'high')),
  impact text constraint project_risk_updates_impact check (impact in ('low', 'medium', 'high')),
  severity text constraint project_risk_updates_severity check (severity in ('low', 'medium', 'high')),
  owner_membership_id uuid,
  mitigation text
    constraint project_risk_updates_mitigation check (mitigation is null or char_length(mitigation) between 1 and 2000),
  -- Why it changed; every update after the first gives one.
  reason text constraint project_risk_updates_reason check (reason is null or char_length(reason) between 3 and 500),
  created_by uuid not null,
  created_by_membership_id uuid,
  created_at timestamptz not null default now(),
  constraint project_risk_updates_organisation_id_id_key unique (organisation_id, id),
  constraint project_risk_updates_risk_seq_key unique (risk_id, seq),
  constraint project_risk_updates_risk_fkey foreign key (organisation_id, risk_id, project_id, kind)
    references public.project_risks (organisation_id, id, project_id, kind),
  constraint project_risk_updates_shape check (
    (kind = 'risk' and likelihood is not null and impact is not null and severity is null)
    or (kind = 'issue' and severity is not null and likelihood is null and impact is null)
  ),
  constraint project_risk_updates_reason_after_first check (seq = 1 or reason is not null)
);

create index project_risk_updates_risk_idx on public.project_risk_updates (risk_id, seq desc);
create index project_risk_updates_org_project_idx on public.project_risk_updates (organisation_id, project_id);

comment on table public.project_risk_updates is
  'The history of a project risk or issue (slice 8.3), insert-only: each row holds the whole state (status, likelihood and impact or severity, owner, mitigation) with its actor and reason. Written only through log_project_risk and update_project_risk.';

-- ---------------------------------------------------------------------------------------------
-- 3. Guards and row triggers
-- ---------------------------------------------------------------------------------------------

-- Insert-only, whoever writes (MLKP1).
create function private.project_log_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'KPI readings and the risks and issues log are never edited or deleted.'
    using errcode = 'MLKP1';
end;
$$;

revoke all on function private.project_log_guard() from public, anon, authenticated;

-- A KPI is never deleted (MLKP1); its project, unit, direction and author never change, and a
-- retired KPI stays as it is (MLKP2, MLKP5). The updated time is stamped here.
create function private.project_kpis_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A KPI is never deleted. Retire it instead.' using errcode = 'MLKP1';
  end if;
  if new.organisation_id is distinct from old.organisation_id
    or new.project_id is distinct from old.project_id
    or new.unit is distinct from old.unit
    or new.direction is distinct from old.direction
    or new.created_by is distinct from old.created_by
    or new.created_by_membership_id is distinct from old.created_by_membership_id
    or new.created_at is distinct from old.created_at then
    raise exception 'A KPI''s unit and direction are fixed. Add a new KPI instead.'
      using errcode = 'MLKP2';
  end if;
  if old.retired_at is not null then
    raise exception 'This KPI is retired.' using errcode = 'MLKP5';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function private.project_kpis_guard() from public, anon, authenticated;

create trigger project_kpis_guard before update or delete on public.project_kpis
  for each row execute function private.project_kpis_guard();
create trigger project_kpis_no_truncate before truncate on public.project_kpis
  for each statement execute function private.project_log_guard();
alter table public.project_kpis enable always trigger project_kpis_guard;
alter table public.project_kpis enable always trigger project_kpis_no_truncate;

create trigger project_kpi_measurements_guard before update or delete on public.project_kpi_measurements
  for each row execute function private.project_log_guard();
create trigger project_kpi_measurements_no_truncate before truncate on public.project_kpi_measurements
  for each statement execute function private.project_log_guard();
-- Every reading, whoever writes (review L3, M1): never on a retired KPI (MLKP5), and a correction
-- keeps the date, direction, target and threshold of the reading it corrects (MLKPF), so it
-- stands in that reading's place and never becomes a newer reading in force.
create function private.project_kpi_measurements_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_original public.project_kpi_measurements%rowtype;
begin
  if exists (
    select 1 from public.project_kpis k where k.id = new.kpi_id and k.retired_at is not null
  ) then
    raise exception 'This KPI is retired. It takes no more readings.' using errcode = 'MLKP5';
  end if;
  if new.corrects_id is not null then
    select m.* into v_original
    from public.project_kpi_measurements m
    where m.organisation_id = new.organisation_id and m.id = new.corrects_id;
    if v_original.id is not null and (
      v_original.measured_on is distinct from new.measured_on
      or v_original.direction is distinct from new.direction
      or v_original.target_milli is distinct from new.target_milli
      or v_original.amber_milli is distinct from new.amber_milli
    ) then
      raise exception 'A correction keeps the date and target of the reading it corrects.'
        using errcode = 'MLKPF';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.project_kpi_measurements_before_insert() from public, anon, authenticated;

create trigger project_kpi_measurements_before_insert before insert on public.project_kpi_measurements
  for each row execute function private.project_kpi_measurements_before_insert();
alter table public.project_kpi_measurements enable always trigger project_kpi_measurements_before_insert;

-- A risk's owner is a membership of the same company when it is set or changed (review L4). Not a
-- foreign key: memberships are deleted when someone leaves the company, and these rows are
-- insert-only, so a key would block the removal; an owner already named stays named.
create function private.project_risk_updates_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.owner_membership_id is not null
    and new.owner_membership_id is distinct from (
      select u.owner_membership_id from public.project_risk_updates u
      where u.risk_id = new.risk_id and u.seq = new.seq - 1
    )
    and not exists (
      select 1 from public.memberships m
      where m.organisation_id = new.organisation_id and m.id = new.owner_membership_id
    ) then
    raise exception 'The owner is a member of this company.' using errcode = 'MLKPG';
  end if;
  return new;
end;
$$;

revoke all on function private.project_risk_updates_before_insert() from public, anon, authenticated;

create trigger project_risk_updates_before_insert before insert on public.project_risk_updates
  for each row execute function private.project_risk_updates_before_insert();
alter table public.project_risk_updates enable always trigger project_risk_updates_before_insert;

create trigger project_risks_guard before update or delete on public.project_risks
  for each row execute function private.project_log_guard();
create trigger project_risks_no_truncate before truncate on public.project_risks
  for each statement execute function private.project_log_guard();
create trigger project_risk_updates_guard before update or delete on public.project_risk_updates
  for each row execute function private.project_log_guard();
create trigger project_risk_updates_no_truncate before truncate on public.project_risk_updates
  for each statement execute function private.project_log_guard();
alter table public.project_kpi_measurements enable always trigger project_kpi_measurements_guard;
alter table public.project_kpi_measurements enable always trigger project_kpi_measurements_no_truncate;
alter table public.project_risks enable always trigger project_risks_guard;
alter table public.project_risks enable always trigger project_risks_no_truncate;
alter table public.project_risk_updates enable always trigger project_risk_updates_guard;
alter table public.project_risk_updates enable always trigger project_risk_updates_no_truncate;

create trigger project_kpis_audit after insert or update on public.project_kpis
  for each row execute function private.audit_row_change();
create trigger project_kpi_measurements_audit after insert on public.project_kpi_measurements
  for each row execute function private.audit_row_change();
create trigger project_risks_audit after insert on public.project_risks
  for each row execute function private.audit_row_change();
create trigger project_risk_updates_audit after insert on public.project_risk_updates
  for each row execute function private.audit_row_change();

-- Read by the project readers (the runners and Finance); written only by the definers below.
alter table public.project_kpis enable row level security;
alter table public.project_kpi_measurements enable row level security;
alter table public.project_risks enable row level security;
alter table public.project_risk_updates enable row level security;

create policy project_kpis_select on public.project_kpis for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance'])
    )
  );
create policy project_kpi_measurements_select on public.project_kpi_measurements for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance'])
    )
  );
create policy project_risks_select on public.project_risks for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance'])
    )
  );
create policy project_risk_updates_select on public.project_risk_updates for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance'])
    )
  );

revoke all on table public.project_kpis from anon, authenticated, service_role;
revoke all on table public.project_kpi_measurements from anon, authenticated, service_role;
revoke all on table public.project_risks from anon, authenticated, service_role;
revoke all on table public.project_risk_updates from anon, authenticated, service_role;
grant select on table public.project_kpis to authenticated, service_role;
grant select on table public.project_kpi_measurements to authenticated, service_role;
grant select on table public.project_risks to authenticated, service_role;
grant select on table public.project_risk_updates to authenticated, service_role;

-- CR.4: the Projects page; written only by the definers below, which check the area.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('project_kpis', '{projects}', null, null, false, null),
  ('project_kpi_measurements', '{projects}', null, null, false, null),
  ('project_risks', '{projects}', null, null, false, null),
  ('project_risk_updates', '{projects}', null, null, false, null);

create policy project_kpis_area on public.project_kpis as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));
create policy project_kpi_measurements_area on public.project_kpi_measurements as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));
create policy project_risks_area on public.project_risks as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));
create policy project_risk_updates_area on public.project_risk_updates as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));

-- ---------------------------------------------------------------------------------------------
-- 4. KPIs: save and retire
-- ---------------------------------------------------------------------------------------------

-- Adds a KPI (p_kpi_id null) or changes one's name, target and threshold (p_expected_updated_at
-- must be the KPI's updated time as the form showed it, MLKP6). The unit and direction are set
-- once (MLKP2). Numbers come as text (whole thousandths kept). At most 30 KPIs in use a project
-- (MLKP9). Never on a cancelled project (MLKP3).
create function private.save_project_kpi(
  p_organisation_id uuid,
  p_project_id uuid,
  p_kpi_id uuid default null,
  p_name text default null,
  p_unit text default null,
  p_direction text default null,
  p_target text default null,
  p_amber text default null,
  p_expected_updated_at timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_kpi public.project_kpis%rowtype;
  v_name text;
  v_unit text;
  v_direction text;
  v_target bigint;
  v_amber bigint;
  v_id uuid;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  if private.project_scope_lock(p_organisation_id, p_project_id) = 'cancelled' then
    raise exception 'This project is cancelled. Reopen it to change its KPIs.' using errcode = 'MLKP3';
  end if;
  if p_kpi_id is not null then
    select k.* into v_kpi
    from public.project_kpis k
    where k.organisation_id = p_organisation_id and k.project_id = p_project_id and k.id = p_kpi_id
    for update;
    if v_kpi.id is null then
      raise exception 'That KPI wasn''t found on this project.' using errcode = 'P0002';
    end if;
    if v_kpi.retired_at is not null then
      raise exception 'This KPI is retired.' using errcode = 'MLKP5';
    end if;
    if p_expected_updated_at is null or v_kpi.updated_at is distinct from p_expected_updated_at then
      raise exception 'This KPI changed since you opened it. Refresh the page and try again.'
        using errcode = 'MLKP6';
    end if;
  end if;

  v_name := private.project_log_text(p_name, 2, 120,
    'Name the KPI in 2 to 120 characters of plain text, without web addresses or personal numbers.',
    true, false);
  perform private.project_kpi_no_amount(v_name);
  if p_kpi_id is null then
    v_unit := private.project_log_text(p_unit, 1, 20,
      'Give the unit in up to 20 characters, such as %, days or doors.', true, false);
    perform private.project_kpi_no_amount(v_unit);
    v_direction := p_direction;
    if v_direction is null or v_direction not in ('higher', 'lower') then
      raise exception 'Choose whether higher or lower is better.' using errcode = '22023';
    end if;
  else
    -- The unit and direction stay as first set (MLKP2).
    if (p_unit is not null and private.project_log_text(p_unit, 1, 20,
          'Give the unit in up to 20 characters, such as %, days or doors.', true, false)
          is distinct from v_kpi.unit)
      or (p_direction is not null and p_direction is distinct from v_kpi.direction) then
      raise exception 'A KPI''s unit and direction are fixed. Add a new KPI instead.'
        using errcode = 'MLKP2';
    end if;
    v_unit := v_kpi.unit;
    v_direction := v_kpi.direction;
  end if;
  v_target := private.project_kpi_milli(p_target,
    'Give the target as a number, with up to 3 decimal places.');
  if nullif(btrim(coalesce(p_amber, '')), '') is not null then
    v_amber := private.project_kpi_milli(p_amber,
      'Give the amber threshold as a number, with up to 3 decimal places.');
    if (v_direction = 'higher' and v_amber >= v_target)
      or (v_direction = 'lower' and v_amber <= v_target) then
      raise exception '%', case when v_direction = 'higher'
        then 'When higher is better, the amber threshold is below the target.'
        else 'When lower is better, the amber threshold is above the target.' end
        using errcode = 'MLKP4';
    end if;
  end if;
  if exists (
    select 1 from public.project_kpis k
    where k.project_id = p_project_id and k.retired_at is null
      and lower(k.name) = lower(v_name) and k.id is distinct from p_kpi_id
  ) then
    raise exception 'This project has a KPI of that name already.' using errcode = 'MLKPE';
  end if;

  if p_kpi_id is null then
    if (
      select count(*) from public.project_kpis k
      where k.project_id = p_project_id and k.retired_at is null
    ) >= 30 then
      raise exception 'A project has at most 30 KPIs in use. Retire one first.' using errcode = 'MLKP9';
    end if;
    insert into public.project_kpis (
      organisation_id, project_id, name, unit, direction, target_milli, amber_milli,
      created_by, created_by_membership_id
    ) values (
      p_organisation_id, p_project_id, v_name, v_unit, v_direction, v_target, v_amber,
      v_uid, private.project_scope_membership(p_organisation_id, v_uid)
    )
    returning id into v_id;
  else
    if v_name = v_kpi.name and v_target = v_kpi.target_milli
      and v_amber is not distinct from v_kpi.amber_milli then
      raise exception 'Nothing changed.' using errcode = 'MLKPB';
    end if;
    update public.project_kpis k
    set name = v_name, target_milli = v_target, amber_milli = v_amber
    where k.id = p_kpi_id
    returning k.id into v_id;
  end if;
  return jsonb_build_object('id', v_id);
end;
$$;

revoke all on function private.save_project_kpi(uuid, uuid, uuid, text, text, text, text, text, timestamptz)
  from public, anon;
grant execute on function private.save_project_kpi(uuid, uuid, uuid, text, text, text, text, text, timestamptz)
  to authenticated;

create function public.save_project_kpi(
  p_organisation_id uuid,
  p_project_id uuid,
  p_kpi_id uuid default null,
  p_name text default null,
  p_unit text default null,
  p_direction text default null,
  p_target text default null,
  p_amber text default null,
  p_expected_updated_at timestamptz default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.save_project_kpi(p_organisation_id, p_project_id, p_kpi_id, p_name, p_unit,
    p_direction, p_target, p_amber, p_expected_updated_at)
$$;

revoke all on function public.save_project_kpi(uuid, uuid, uuid, text, text, text, text, text, timestamptz)
  from public, anon;
grant execute on function public.save_project_kpi(uuid, uuid, uuid, text, text, text, text, text, timestamptz)
  to authenticated;

-- Retires a KPI: it keeps its readings and takes no more (MLKP5). Once only.
create function private.retire_project_kpi(p_organisation_id uuid, p_kpi_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_kpi public.project_kpis%rowtype;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  select k.* into v_kpi
  from public.project_kpis k
  where k.organisation_id = p_organisation_id and k.id = p_kpi_id;
  if v_kpi.id is null then
    raise exception 'That KPI wasn''t found.' using errcode = 'P0002';
  end if;
  if private.project_scope_lock(p_organisation_id, v_kpi.project_id) = 'cancelled' then
    raise exception 'This project is cancelled. Reopen it to change its KPIs.' using errcode = 'MLKP3';
  end if;
  select k.* into v_kpi from public.project_kpis k where k.id = p_kpi_id for update;
  if v_kpi.retired_at is not null then
    raise exception 'This KPI is retired already.' using errcode = 'MLKP5';
  end if;
  update public.project_kpis k
  set retired_at = now(), retired_by = v_uid
  where k.id = p_kpi_id;
  return jsonb_build_object('id', p_kpi_id);
end;
$$;

revoke all on function private.retire_project_kpi(uuid, uuid) from public, anon;
grant execute on function private.retire_project_kpi(uuid, uuid) to authenticated;

create function public.retire_project_kpi(p_organisation_id uuid, p_kpi_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.retire_project_kpi(p_organisation_id, p_kpi_id)
$$;

revoke all on function public.retire_project_kpi(uuid, uuid) from public, anon;
grant execute on function public.retire_project_kpi(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. KPI readings
-- ---------------------------------------------------------------------------------------------

-- Records a reading of a KPI in use, dated today or earlier in the company's time zone (MLKPD),
-- with the KPI's direction, target and threshold copied and its status worked out. A correction
-- names a reading of the same KPI not corrected already (MLKPA) and gives a reason. At most 2,000
-- readings a KPI (MLKP9).
create function private.record_project_kpi_measurement(
  p_organisation_id uuid,
  p_kpi_id uuid,
  p_measured_on date,
  p_value text,
  p_note text default null,
  p_corrects_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_kpi public.project_kpis%rowtype;
  v_value bigint;
  v_note text;
  v_status text;
  v_id uuid;
  v_original public.project_kpi_measurements%rowtype;
  v_on date := p_measured_on;
  v_direction text;
  v_target bigint;
  v_amber bigint;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  select k.* into v_kpi
  from public.project_kpis k
  where k.organisation_id = p_organisation_id and k.id = p_kpi_id;
  if v_kpi.id is null then
    raise exception 'That KPI wasn''t found.' using errcode = 'P0002';
  end if;
  if private.project_scope_lock(p_organisation_id, v_kpi.project_id) = 'cancelled' then
    raise exception 'This project is cancelled. Reopen it to record readings.' using errcode = 'MLKP3';
  end if;
  -- Read again under the lock: a retirement or a new target since is taken into account.
  select k.* into v_kpi from public.project_kpis k where k.id = p_kpi_id for share;
  if v_kpi.retired_at is not null then
    raise exception 'This KPI is retired. It takes no more readings.' using errcode = 'MLKP5';
  end if;
  -- Review M1: a correction stands in the corrected reading's place: its date, direction, target
  -- and threshold are copied from it (a different date is refused, MLKPF), so it is judged as the
  -- reading it corrects was and never becomes a newer reading in force.
  if p_corrects_id is not null then
    select m.* into v_original
    from public.project_kpi_measurements m
    where m.organisation_id = p_organisation_id and m.id = p_corrects_id and m.kpi_id = p_kpi_id;
    if v_original.id is null then
      raise exception 'Choose one of this KPI''s readings to correct.' using errcode = 'MLKPA';
    end if;
    if p_measured_on is not null and p_measured_on is distinct from v_original.measured_on then
      raise exception 'A correction keeps the date of the reading it corrects.' using errcode = 'MLKPF';
    end if;
    v_on := v_original.measured_on;
    v_direction := v_original.direction;
    v_target := v_original.target_milli;
    v_amber := v_original.amber_milli;
  else
    v_direction := v_kpi.direction;
    v_target := v_kpi.target_milli;
    v_amber := v_kpi.amber_milli;
  end if;
  if v_on is null or v_on < date '2000-01-01' then
    raise exception 'Give the date of the reading.' using errcode = '22023';
  end if;
  if v_on > private.org_today(p_organisation_id) then
    raise exception 'A reading is dated today or earlier.' using errcode = 'MLKPD';
  end if;
  v_value := private.project_kpi_milli(p_value,
    'Give the reading as a number, with up to 3 decimal places.');
  v_note := private.project_log_text(p_note, 3, 500,
    'Keep the note to 3 to 500 characters of plain text, without web addresses or personal numbers.',
    p_corrects_id is not null, false);
  if p_corrects_id is not null then
    if exists (select 1 from public.project_kpi_measurements m where m.corrects_id = p_corrects_id) then
      raise exception 'That reading was corrected already.' using errcode = 'MLKPA';
    end if;
  end if;
  if (select count(*) from public.project_kpi_measurements m where m.kpi_id = p_kpi_id) >= 2000 then
    raise exception 'A KPI has at most 2,000 readings.' using errcode = 'MLKP9';
  end if;
  v_status := private.project_kpi_status(v_direction, v_target, v_amber, v_value);
  insert into public.project_kpi_measurements (
    organisation_id, project_id, kpi_id, measured_on, value_milli, direction, target_milli,
    amber_milli, status, note, corrects_id, recorded_by, recorded_by_membership_id
  ) values (
    p_organisation_id, v_kpi.project_id, v_kpi.id, v_on, v_value, v_direction,
    v_target, v_amber, v_status, v_note, p_corrects_id, v_uid,
    private.project_scope_membership(p_organisation_id, v_uid)
  )
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'status', v_status);
end;
$$;

revoke all on function private.record_project_kpi_measurement(uuid, uuid, date, text, text, uuid)
  from public, anon;
grant execute on function private.record_project_kpi_measurement(uuid, uuid, date, text, text, uuid)
  to authenticated;

create function public.record_project_kpi_measurement(
  p_organisation_id uuid,
  p_kpi_id uuid,
  p_measured_on date,
  p_value text,
  p_note text default null,
  p_corrects_id uuid default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_project_kpi_measurement(p_organisation_id, p_kpi_id, p_measured_on,
    p_value, p_note, p_corrects_id)
$$;

revoke all on function public.record_project_kpi_measurement(uuid, uuid, date, text, text, uuid)
  from public, anon;
grant execute on function public.record_project_kpi_measurement(uuid, uuid, date, text, text, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. Risks and issues
-- ---------------------------------------------------------------------------------------------

-- Checks a risk's or issue's ratings (MLKP7) and owner (MLKP8, a manager on the project or its
-- manager, private.project_task_manager_ok).
create function private.project_risk_check(
  p_project_id uuid,
  p_kind text,
  p_likelihood text,
  p_impact text,
  p_severity text,
  p_owner_membership_id uuid,
  p_check_owner boolean
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_kind = 'risk' then
    if p_likelihood is null or p_impact is null or p_severity is not null
      or p_likelihood not in ('low', 'medium', 'high') or p_impact not in ('low', 'medium', 'high') then
      raise exception 'A risk takes a likelihood and an impact: low, medium or high.' using errcode = 'MLKP7';
    end if;
  else
    if p_severity is null or p_likelihood is not null or p_impact is not null
      or p_severity not in ('low', 'medium', 'high') then
      raise exception 'An issue takes a severity: low, medium or high.' using errcode = 'MLKP7';
    end if;
  end if;
  if p_check_owner and p_owner_membership_id is not null
    and not private.project_task_manager_ok(p_project_id, p_owner_membership_id) then
    raise exception 'The owner is a manager on this project or its manager.' using errcode = 'MLKP8';
  end if;
end;
$$;

revoke all on function private.project_risk_check(uuid, text, text, text, text, uuid, boolean)
  from public, anon, authenticated;

-- Logs a risk or an issue, open, with its first state (update 1). At most 200 a project (MLKP9).
create function private.log_project_risk(
  p_organisation_id uuid,
  p_project_id uuid,
  p_kind text,
  p_title text,
  p_description text default null,
  p_likelihood text default null,
  p_impact text default null,
  p_severity text default null,
  p_owner_membership_id uuid default null,
  p_mitigation text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_membership uuid;
  v_id uuid;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  if private.project_scope_lock(p_organisation_id, p_project_id) = 'cancelled' then
    raise exception 'This project is cancelled. Reopen it to log risks and issues.' using errcode = 'MLKP3';
  end if;
  if p_kind is null or p_kind not in ('risk', 'issue') then
    raise exception 'Choose risk or issue.' using errcode = '22023';
  end if;
  perform private.project_risk_check(p_project_id, p_kind, p_likelihood, p_impact, p_severity,
    p_owner_membership_id, true);
  if (select count(*) from public.project_risks r where r.project_id = p_project_id) >= 200 then
    raise exception 'A project logs at most 200 risks and issues.' using errcode = 'MLKP9';
  end if;
  v_membership := private.project_scope_membership(p_organisation_id, v_uid);
  insert into public.project_risks (
    organisation_id, project_id, kind, title, description, created_by, created_by_membership_id
  ) values (
    p_organisation_id, p_project_id, p_kind,
    private.project_log_text(p_title, 3, 160,
      'Say what it is in 3 to 160 characters of plain text, without web addresses or personal numbers.',
      true, false),
    private.project_log_text(p_description, 1, 2000,
      'Keep the description to 2,000 characters of plain text, without web addresses or personal numbers.',
      false, true),
    v_uid, v_membership
  )
  returning id into v_id;
  insert into public.project_risk_updates (
    organisation_id, project_id, risk_id, kind, seq, status, likelihood, impact, severity,
    owner_membership_id, mitigation, reason, created_by, created_by_membership_id
  ) values (
    p_organisation_id, p_project_id, v_id, p_kind, 1, 'open', p_likelihood, p_impact, p_severity,
    p_owner_membership_id,
    private.project_log_text(p_mitigation, 1, 2000,
      'Keep the mitigation to 2,000 characters of plain text, without web addresses or personal numbers.',
      false, true),
    null, v_uid, v_membership
  );
  return jsonb_build_object('id', v_id, 'seq', 1);
end;
$$;

revoke all on function private.log_project_risk(uuid, uuid, text, text, text, text, text, text, uuid, text)
  from public, anon;
grant execute on function private.log_project_risk(uuid, uuid, text, text, text, text, text, text, uuid, text)
  to authenticated;

create function public.log_project_risk(
  p_organisation_id uuid,
  p_project_id uuid,
  p_kind text,
  p_title text,
  p_description text default null,
  p_likelihood text default null,
  p_impact text default null,
  p_severity text default null,
  p_owner_membership_id uuid default null,
  p_mitigation text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.log_project_risk(p_organisation_id, p_project_id, p_kind, p_title,
    p_description, p_likelihood, p_impact, p_severity, p_owner_membership_id, p_mitigation)
$$;

revoke all on function public.log_project_risk(uuid, uuid, text, text, text, text, text, text, uuid, text)
  from public, anon;
grant execute on function public.log_project_risk(uuid, uuid, text, text, text, text, text, text, uuid, text)
  to authenticated;

-- Records a change to a risk or issue as the next update row: the whole new state (status,
-- ratings, owner, mitigation) and the reason. p_expected_seq is the update the form showed
-- (MLKP6); something must change (MLKPB). A changed owner is checked (MLKP8); an owner already
-- named who has since left the project may stay named. At most 500 updates (MLKP9).
create function private.update_project_risk(
  p_organisation_id uuid,
  p_risk_id uuid,
  p_expected_seq integer,
  p_status text,
  p_reason text,
  p_likelihood text default null,
  p_impact text default null,
  p_severity text default null,
  p_owner_membership_id uuid default null,
  p_mitigation text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_risk public.project_risks%rowtype;
  v_last public.project_risk_updates%rowtype;
  v_mitigation text;
  v_reason text;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  select r.* into v_risk
  from public.project_risks r
  where r.organisation_id = p_organisation_id and r.id = p_risk_id;
  if v_risk.id is null then
    raise exception 'That risk or issue wasn''t found.' using errcode = 'P0002';
  end if;
  if private.project_scope_lock(p_organisation_id, v_risk.project_id) = 'cancelled' then
    raise exception 'This project is cancelled. Reopen it to change its risks and issues.'
      using errcode = 'MLKP3';
  end if;
  select u.* into v_last
  from public.project_risk_updates u
  where u.risk_id = p_risk_id
  order by u.seq desc
  limit 1;
  if p_expected_seq is null or v_last.seq is distinct from p_expected_seq then
    raise exception 'This changed since you opened it. Refresh the page and try again.'
      using errcode = 'MLKP6';
  end if;
  if p_status is null or p_status not in ('open', 'in_progress', 'closed') then
    raise exception 'Choose open, being handled or closed.' using errcode = '22023';
  end if;
  perform private.project_risk_check(v_risk.project_id, v_risk.kind, p_likelihood, p_impact,
    p_severity, p_owner_membership_id,
    p_owner_membership_id is distinct from v_last.owner_membership_id);
  v_mitigation := private.project_log_text(p_mitigation, 1, 2000,
    'Keep the mitigation to 2,000 characters of plain text, without web addresses or personal numbers.',
    false, true);
  v_reason := private.project_log_text(p_reason, 3, 500,
    'Give the reason in 3 to 500 characters of plain text, without web addresses or personal numbers.',
    true, false);
  if p_status = v_last.status
    and p_likelihood is not distinct from v_last.likelihood
    and p_impact is not distinct from v_last.impact
    and p_severity is not distinct from v_last.severity
    and p_owner_membership_id is not distinct from v_last.owner_membership_id
    and v_mitigation is not distinct from v_last.mitigation then
    raise exception 'Nothing changed.' using errcode = 'MLKPB';
  end if;
  if v_last.seq >= 500 then
    raise exception 'A risk or issue has at most 500 updates.' using errcode = 'MLKP9';
  end if;
  insert into public.project_risk_updates (
    organisation_id, project_id, risk_id, kind, seq, status, likelihood, impact, severity,
    owner_membership_id, mitigation, reason, created_by, created_by_membership_id
  ) values (
    p_organisation_id, v_risk.project_id, v_risk.id, v_risk.kind, v_last.seq + 1, p_status,
    p_likelihood, p_impact, p_severity, p_owner_membership_id, v_mitigation, v_reason, v_uid,
    private.project_scope_membership(p_organisation_id, v_uid)
  );
  return jsonb_build_object('id', v_risk.id, 'seq', v_last.seq + 1);
end;
$$;

revoke all on function private.update_project_risk(uuid, uuid, integer, text, text, text, text, text, uuid, text)
  from public, anon;
grant execute on function private.update_project_risk(uuid, uuid, integer, text, text, text, text, text, uuid, text)
  to authenticated;

create function public.update_project_risk(
  p_organisation_id uuid,
  p_risk_id uuid,
  p_expected_seq integer,
  p_status text,
  p_reason text,
  p_likelihood text default null,
  p_impact text default null,
  p_severity text default null,
  p_owner_membership_id uuid default null,
  p_mitigation text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.update_project_risk(p_organisation_id, p_risk_id, p_expected_seq, p_status,
    p_reason, p_likelihood, p_impact, p_severity, p_owner_membership_id, p_mitigation)
$$;

revoke all on function public.update_project_risk(uuid, uuid, integer, text, text, text, text, text, uuid, text)
  from public, anon;
grant execute on function public.update_project_risk(uuid, uuid, integer, text, text, text, text, text, uuid, text)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. Reads for the project page
-- ---------------------------------------------------------------------------------------------

-- A project's KPIs (in use first, then retired, oldest first) with their latest 24 readings
-- (newest first), each with whether it was corrected and who recorded it (names only). Numbers
-- are whole thousandths as text. For project readers (42501, MLAR1).
create function private.project_kpi_overview(p_organisation_id uuid, p_project_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_kpis jsonb;
begin
  perform private.assert_project_reader(p_organisation_id, private.session_uid());
  if not exists (
    select 1 from public.projects p
    where p.organisation_id = p_organisation_id and p.id = p_project_id
  ) then
    raise exception 'That project wasn''t found.' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(x.item order by x.retired, x.created_at, x.id), '[]'::jsonb) into v_kpis
  from (
    select k.retired_at is not null as retired, k.created_at, k.id, jsonb_build_object(
      'id', k.id,
      'name', k.name,
      'unit', k.unit,
      'direction', k.direction,
      'target_milli', k.target_milli::text,
      'amber_milli', k.amber_milli::text,
      'retired_at', k.retired_at,
      'updated_at', k.updated_at,
      'readings', (select count(*) from public.project_kpi_measurements c where c.kpi_id = k.id),
      'measurements', coalesce((
        select jsonb_agg(m.item order by m.measured_on desc, m.recorded_at desc, m.id)
        from (
          select mm.measured_on, mm.recorded_at, mm.id, jsonb_build_object(
            'id', mm.id,
            'measured_on', mm.measured_on,
            'value_milli', mm.value_milli::text,
            'target_milli', mm.target_milli::text,
            'amber_milli', mm.amber_milli::text,
            'status', mm.status,
            'note', mm.note,
            'corrects_id', mm.corrects_id,
            'corrected', exists (
              select 1 from public.project_kpi_measurements cc where cc.corrects_id = mm.id
            ),
            'recorded_at', mm.recorded_at,
            'recorded_by_name', coalesce(nullif(btrim(pr.full_name), ''), 'A team member')
          ) as item
          from public.project_kpi_measurements mm
          left join public.profiles pr on pr.user_id = mm.recorded_by
          where mm.kpi_id = k.id
          order by mm.measured_on desc, mm.recorded_at desc, mm.id
          limit 24
        ) m
      ), '[]'::jsonb)
    ) as item
    from public.project_kpis k
    where k.organisation_id = p_organisation_id and k.project_id = p_project_id
    order by k.retired_at is not null, k.created_at, k.id
    limit 100
  ) x;

  return jsonb_build_object('kpis', v_kpis);
end;
$$;

revoke all on function private.project_kpi_overview(uuid, uuid) from public, anon;
grant execute on function private.project_kpi_overview(uuid, uuid) to authenticated;

create function public.project_kpi_overview(p_organisation_id uuid, p_project_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.project_kpi_overview(p_organisation_id, p_project_id)
$$;

revoke all on function public.project_kpi_overview(uuid, uuid) from public, anon;
grant execute on function public.project_kpi_overview(uuid, uuid) to authenticated;

-- A project's risks and issues (newest first), each with its current state and its history
-- (the latest 50 updates, newest first), with names only (no contact details). For project
-- readers (42501, MLAR1).
create function private.project_risk_log(p_organisation_id uuid, p_project_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_risks jsonb;
begin
  perform private.assert_project_reader(p_organisation_id, private.session_uid());
  if not exists (
    select 1 from public.projects p
    where p.organisation_id = p_organisation_id and p.id = p_project_id
  ) then
    raise exception 'That project wasn''t found.' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(x.item order by x.created_at desc, x.id), '[]'::jsonb) into v_risks
  from (
    select r.created_at, r.id, jsonb_build_object(
      'id', r.id,
      'kind', r.kind,
      'title', r.title,
      'description', r.description,
      'created_at', r.created_at,
      'created_by_name', coalesce(nullif(btrim(cp.full_name), ''), 'A team member'),
      'updates', coalesce((
        select jsonb_agg(u.item order by u.seq desc)
        from (
          select uu.seq, jsonb_build_object(
            'seq', uu.seq,
            'status', uu.status,
            'likelihood', uu.likelihood,
            'impact', uu.impact,
            'severity', uu.severity,
            'owner_membership_id', uu.owner_membership_id,
            'owner_name', case when uu.owner_membership_id is null then null
              else coalesce(nullif(btrim(op.full_name), ''), 'A team member') end,
            'mitigation', uu.mitigation,
            'reason', uu.reason,
            'created_at', uu.created_at,
            'created_by_name', coalesce(nullif(btrim(up.full_name), ''), 'A team member')
          ) as item
          from public.project_risk_updates uu
          left join public.memberships om
            on om.organisation_id = uu.organisation_id and om.id = uu.owner_membership_id
          left join public.profiles op on op.user_id = om.user_id
          left join public.profiles up on up.user_id = uu.created_by
          where uu.risk_id = r.id
          order by uu.seq desc
          limit 50
        ) u
      ), '[]'::jsonb)
    ) as item
    from public.project_risks r
    left join public.profiles cp on cp.user_id = r.created_by
    where r.organisation_id = p_organisation_id and r.project_id = p_project_id
    order by r.created_at desc, r.id
    limit 200
  ) x;

  return jsonb_build_object('risks', v_risks);
end;
$$;

revoke all on function private.project_risk_log(uuid, uuid) from public, anon;
grant execute on function private.project_risk_log(uuid, uuid) to authenticated;

create function public.project_risk_log(p_organisation_id uuid, p_project_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.project_risk_log(p_organisation_id, p_project_id)
$$;

revoke all on function public.project_risk_log(uuid, uuid) from public, anon;
grant execute on function public.project_risk_log(uuid, uuid) to authenticated;

-- Review L5: the members a risk may name as owner, by the rule log_project_risk and
-- update_project_risk check (private.project_task_manager_ok: a manager on the project or its
-- manager, with a manager pack or Projects, Projects shown). For project readers (42501, MLAR1).
create function private.project_risk_owner_ids(p_organisation_id uuid, p_project_id uuid)
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.assert_project_reader(p_organisation_id, private.session_uid());
  return query
    select m.id
    from public.memberships m
    join public.projects p on p.organisation_id = m.organisation_id and p.id = p_project_id
    where m.organisation_id = p_organisation_id
      and private.project_task_manager_ok(p_project_id, m.id);
end;
$$;

revoke all on function private.project_risk_owner_ids(uuid, uuid) from public, anon;
grant execute on function private.project_risk_owner_ids(uuid, uuid) to authenticated;

create function public.project_risk_owner_ids(p_organisation_id uuid, p_project_id uuid)
returns setof uuid
language sql
stable
security invoker
set search_path = ''
as $$
  select private.project_risk_owner_ids(p_organisation_id, p_project_id)
$$;

revoke all on function public.project_risk_owner_ids(uuid, uuid) from public, anon;
grant execute on function public.project_risk_owner_ids(uuid, uuid) to authenticated;
