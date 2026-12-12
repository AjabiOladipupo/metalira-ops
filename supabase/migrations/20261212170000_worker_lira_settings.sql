-- Slice 9.6: worker Lira, settings, notice and caps (docs/PHASE_9.md "What 9.6 built"; the former
-- stage W.1, docs/LIRA.md "Stage W"). Owner decisions 4 and 5 (11 Dec 2026) and the owner's brief of
-- 12 Dec 2026 ("Start 9.6 and 9.7"). Every function here is new or restates a function whose whole
-- latest body is copied into this file with its changes marked; no migration in production is edited.
--
-- Worker Lira answers a worker's questions about their own record in the worker app (slice 9.7 adds
-- the tools). It rests on a notice each worker reads, never on consent (CLAUDE.md rule 9, the
-- employment lawyer's answer of 4 Dec 2026): the reading is recorded with its version.
--
-- 1. `lira_usage.audience` gains 'worker'. A worker's questions have their own caps and never use the
--    managers' and supervisors' share: the company's 300 a day (lira_begin_question,
--    lira_begin_supervisor_question, restated) and the plan's monthly allowance
--    (private.subscription_lira_allowance and private.lira_allowance_guard, restated) count every
--    audience but 'worker'. Read-only still pauses worker Lira (MLSU1).
-- 2. The shipping gate (owner, 12 Dec 2026): worker Lira can't be switched on, and no worker question
--    begins, unless BOTH the Worker Privacy Notice is approved (a version the database knows,
--    private.legal_document_known('worker_privacy', v), never a 0.x draft; slice 9.3's approval
--    migration adds it) AND the AI service's agreement with Standard Contractual Clauses is
--    confirmed (private.settings key 'lira_transfer_scc' = 'confirmed', added by a migration once the
--    owner confirms it, like the legal approval). Today neither holds, so the switch is refused
--    (MLWL8) on every path.
-- 3. public.worker_lira_settings: the owner's "Lira for workers" switch and the company's daily pool,
--    as insert-only versions (the latest row is in force). Written only by set_worker_lira (owners
--    only, never through Lira, the Settings area, the gate when turning on, a plan that includes
--    worker Lira). Audited; RLS owner, super admin, admin; CR.4 read-only area Settings; truncate
--    guard; 9.2's deletion bypass.
-- 4. public.worker_lira_choices: a worker's own rows: 'notice_read' (the Lira notice's version, a
--    record that they read it, not consent) and 'off' / 'on' (their own switch; the latest wins at
--    once). Written only by record_worker_lira_choice with the worker's own session (a worker login,
--    never through Lira). Insert-only, audited; RLS the worker's own rows, and owner, super admin and
--    HR; CR.4 read-only area People with the worker's own rows always visible; truncate guard; 9.2's
--    deletion bypass.
-- 5. public.lira_begin_worker_question: a worker login whose record is employed, in a company whose
--    switch is on (MLWL1), the gate still holding (MLWL8), on a plan with worker Lira (MLWL5), not
--    switched off by the worker (MLWL6), the current Lira notice read (MLWL7); caps: 5 questions a
--    worker a day (MLWL2) and 30 a month (MLWL3), in the company's time zone, and the company's
--    worker pool a day (MLWL4): the owner's daily cap, and never more than 2 a day for each
--    employed worker. lira_finish_question is unchanged.
-- 6. public.worker_lira_state: what the worker app shows (the worker's own: available or not, the
--    notice read, switched off, used today and this month). No other worker's data.
--    public.worker_lira_company_usage: today's and this month's worker questions and the pool, for
--    owners, super admins and admins (Settings > Company > Lira).
-- 7. public.worker_lira_names_in: the worker asking and their line manager, and the company's people
--    whose names are words of the worker's conversation, so the server replaces them with codes
--    before the AI service (owner decision 4). Secret key only.
--
-- Refusals: MLWL0 through Lira; MLWL1 worker Lira off for the company; MLWL2 5 today; MLWL3 30 this
-- month; MLWL4 the company's worker pool today; MLWL5 not on the plan; MLWL6 switched off by the
-- worker; MLWL7 the Lira notice not read; MLWL8 the gate (privacy notice approval and the AI
-- agreement); MLWL9 a row is kept as written; MLWLA not an owner; MLWLB not the worker's own login;
-- MLWLC an unknown notice version or choice.
--
-- 9.2's deletion bypass: the two guards here fire on UPDATE or DELETE only, per row, on tables with
-- organisation_id: WHEN (NOT private.deleting_company_row(old.organisation_id)).

-- ---------------------------------------------------------------------------------------------
-- 1. Audience
-- ---------------------------------------------------------------------------------------------

alter table public.lira_usage
  drop constraint lira_usage_audience_value,
  add constraint lira_usage_audience_value check (audience in ('manager', 'supervisor', 'worker'));

comment on column public.lira_usage.audience is
  'Who asked: a manager in the manager app, a crew supervisor in the worker app (slice L2.21), or a worker about their own record (slice 9.6).';

create index lira_usage_org_audience_created
  on public.lira_usage (organisation_id, audience, created_at desc);

-- ---------------------------------------------------------------------------------------------
-- 2. The shipping gate
-- ---------------------------------------------------------------------------------------------

-- Whether the AI service's data processing agreement with Standard Contractual Clauses is confirmed
-- (owner's step; docs/PHASE_9.md "What 9.6 built"). A migration inserts the setting once the owner
-- confirms the agreement is signed and zero retention is set in the account; never the app.
create function private.lira_transfer_safeguard_confirmed()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select s.value = 'confirmed' from private.settings s where s.key = 'lira_transfer_scc'),
    false
  )
$$;

revoke all on function private.lira_transfer_safeguard_confirmed() from public, anon, authenticated;

-- The latest approved version of the Worker Privacy Notice (review L5). None today: the notice is a
-- 0.1 draft. The migration that records the lawyer's approval restates this with the approved
-- version ('1.0'), beside private.legal_document_known, so a switch turned on under an older
-- approved version stops counting once a newer one is approved (the owner turns it on again).
create function private.worker_privacy_latest_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select null::text
$$;

revoke all on function private.worker_privacy_latest_version() from public, anon, authenticated;

-- The whole gate for a Worker Privacy Notice version: approved (known to the database, never 0.x),
-- the latest approved version (review L5), and the transfer safeguard confirmed.
create function private.worker_lira_gate_open(p_privacy_version text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_privacy_version is not null
    and p_privacy_version !~ '^0\.'
    and private.legal_document_known('worker_privacy', p_privacy_version)
    and p_privacy_version = private.worker_privacy_latest_version()
    and private.lira_transfer_safeguard_confirmed()
$$;

revoke all on function private.worker_lira_gate_open(text) from public, anon, authenticated;

-- The worker Lira notice versions the app ships (src/lib/messages/worker-lira.ts). 1.0 is the
-- draft for the lawyer: nobody can read it while the gate is closed, so it ships as 1.0 once the
-- lawyer approves its words (a changed text before then keeps 1.0; after, a new version here).
create function private.worker_lira_notice_known(p_version text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_version in ('1.0')
$$;

revoke all on function private.worker_lira_notice_known(text) from public, anon, authenticated;

-- Whether the company's plan in force includes worker Lira (Operations and Complete; the trial runs
-- on Complete). A company with no subscription row yet counts as the trial.
create function private.worker_lira_on_plan(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select p.worker_lira
     from public.company_subscriptions c
     cross join lateral private.subscription_plan_on(c.plan_code, private.subscription_today()) p
     where c.organisation_id = p_organisation_id),
    (select p.worker_lira from private.subscription_plan_on('complete', private.subscription_today()) p),
    false
  )
$$;

revoke all on function private.worker_lira_on_plan(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. worker_lira_settings
-- ---------------------------------------------------------------------------------------------

create table public.worker_lira_settings (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  enabled boolean not null,
  -- The company's worker pool: at most this many worker questions a day (and never more than 2 for
  -- each employed worker).
  daily_cap integer not null constraint worker_lira_settings_daily_cap check (daily_cap between 1 and 5000),
  -- The Worker Privacy Notice version that was approved when the switch was turned on.
  privacy_version text
    constraint worker_lira_settings_privacy_version check (privacy_version ~ '^[0-9]{1,3}\.[0-9]{1,3}$'),
  set_by uuid not null,
  created_at timestamptz not null default now(),
  constraint worker_lira_settings_organisation_id_id_key unique (organisation_id, id),
  constraint worker_lira_settings_on check (not enabled or privacy_version is not null)
);

create index worker_lira_settings_org_created
  on public.worker_lira_settings (organisation_id, created_at desc, id desc);

comment on table public.worker_lira_settings is
  'The owner''s "Lira for workers" switch and the company''s daily worker pool (slice 9.6), as insert-only versions: the latest row is in force. Written only by set_worker_lira (owners only), which refuses turning it on until the Worker Privacy Notice is approved and the AI service''s agreement is confirmed.';

create function private.worker_lira_kept_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'This is kept as it was written; add a new row instead.' using errcode = 'MLWL9';
end;
$$;

revoke all on function private.worker_lira_kept_guard() from public, anon, authenticated;

create trigger worker_lira_settings_guard before update or delete on public.worker_lira_settings
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.worker_lira_kept_guard();
create trigger worker_lira_settings_no_truncate before truncate on public.worker_lira_settings
  for each statement execute function private.append_only_no_truncate();
alter table public.worker_lira_settings enable always trigger worker_lira_settings_guard;
alter table public.worker_lira_settings enable always trigger worker_lira_settings_no_truncate;

create trigger worker_lira_settings_audit after insert on public.worker_lira_settings
  for each row execute function private.audit_row_change();

alter table public.worker_lira_settings enable row level security;

revoke all on table public.worker_lira_settings from public, anon, authenticated, service_role;
grant select on table public.worker_lira_settings to authenticated, service_role;

-- Company settings: owners, super admins and admins read it (Settings > Company > Lira).
create policy worker_lira_settings_select on public.worker_lira_settings for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'admin'])));

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('worker_lira_settings', '{settings}', null, null, false, null);

create policy worker_lira_settings_area on public.worker_lira_settings as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['settings'])));

-- The version in force (no row: off, a pool of 100).
create function private.worker_lira_setting(p_organisation_id uuid)
returns table (enabled boolean, daily_cap integer, privacy_version text)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(s.enabled, false), coalesce(s.daily_cap, 100), s.privacy_version
  from (select 1) one
  left join lateral (
    select x.enabled, x.daily_cap, x.privacy_version
    from public.worker_lira_settings x
    where x.organisation_id = p_organisation_id
    order by x.created_at desc, x.id desc
    limit 1
  ) s on true
$$;

revoke all on function private.worker_lira_setting(uuid) from public, anon, authenticated;

-- The owner turns worker Lira on or off and sets the company's daily pool. Turning it on needs the
-- gate for the Worker Privacy Notice version the app ships (the server passes it) and a plan with
-- worker Lira. The same setting again changes nothing.
create function private.set_worker_lira(
  p_organisation_id uuid,
  p_enabled boolean,
  p_daily_cap integer,
  p_privacy_version text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_now record;
  v_cap integer;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Lira for workers is switched on screen, not through Lira.' using errcode = 'MLWL0';
  end if;
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner can switch Lira for workers.' using errcode = 'MLWLA';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_enabled is null then
    raise exception 'Say on or off.' using errcode = '22023';
  end if;
  if p_daily_cap is not null and (p_daily_cap < 1 or p_daily_cap > 5000) then
    raise exception 'The daily limit is between 1 and 5,000 questions.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('worker_lira_settings:' || p_organisation_id::text, 0));

  select * into v_now from private.worker_lira_setting(p_organisation_id);
  v_cap := coalesce(p_daily_cap, v_now.daily_cap);

  if p_enabled then
    if not private.worker_lira_gate_open(p_privacy_version) then
      raise exception 'Lira for workers waits for the lawyer''s approval of the Worker Privacy Notice and the AI service''s data agreement.'
        using errcode = 'MLWL8';
    end if;
    if not private.worker_lira_on_plan(p_organisation_id) then
      raise exception 'Lira for workers is on the Operations and Complete plans.' using errcode = 'MLWL5';
    end if;
  end if;

  if v_now.enabled = p_enabled and v_now.daily_cap = v_cap
    and (not p_enabled or v_now.privacy_version is not distinct from p_privacy_version) then
    return jsonb_build_object('enabled', p_enabled, 'daily_cap', v_cap, 'changed', false);
  end if;

  insert into public.worker_lira_settings (organisation_id, enabled, daily_cap, privacy_version, set_by)
  values (
    p_organisation_id, p_enabled, v_cap,
    case when p_enabled then p_privacy_version else v_now.privacy_version end,
    v_uid
  );
  return jsonb_build_object('enabled', p_enabled, 'daily_cap', v_cap, 'changed', true);
end;
$$;

revoke all on function private.set_worker_lira(uuid, boolean, integer, text) from public, anon;
grant execute on function private.set_worker_lira(uuid, boolean, integer, text) to authenticated;

create function public.set_worker_lira(
  p_organisation_id uuid,
  p_enabled boolean,
  p_daily_cap integer,
  p_privacy_version text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_worker_lira(p_organisation_id, p_enabled, p_daily_cap, p_privacy_version)
$$;

revoke all on function public.set_worker_lira(uuid, boolean, integer, text) from public, anon;
grant execute on function public.set_worker_lira(uuid, boolean, integer, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. worker_lira_choices
-- ---------------------------------------------------------------------------------------------

create table public.worker_lira_choices (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  kind text not null constraint worker_lira_choices_kind_value check (kind in ('notice_read', 'off', 'on')),
  notice_version text
    constraint worker_lira_choices_version_value check (notice_version ~ '^[0-9]{1,3}\.[0-9]{1,3}$'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint worker_lira_choices_organisation_id_id_key unique (organisation_id, id),
  constraint worker_lira_choices_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint worker_lira_choices_version check ((kind = 'notice_read') = (notice_version is not null))
);

create index worker_lira_choices_worker_created
  on public.worker_lira_choices (organisation_id, worker_id, created_at desc, id desc);

comment on table public.worker_lira_choices is
  'A worker''s own worker Lira record (slice 9.6): each reading of the Lira notice with its version (a record that they read it, never consent) and each time they switched it off or on for themselves; the latest off or on is in force at once. Insert-only; written only by record_worker_lira_choice with the worker''s own session.';

create trigger worker_lira_choices_guard before update or delete on public.worker_lira_choices
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.worker_lira_kept_guard();
create trigger worker_lira_choices_no_truncate before truncate on public.worker_lira_choices
  for each statement execute function private.append_only_no_truncate();
alter table public.worker_lira_choices enable always trigger worker_lira_choices_guard;
alter table public.worker_lira_choices enable always trigger worker_lira_choices_no_truncate;

create trigger worker_lira_choices_audit after insert on public.worker_lira_choices
  for each row execute function private.audit_row_change();

alter table public.worker_lira_choices enable row level security;

revoke all on table public.worker_lira_choices from public, anon, authenticated, service_role;
grant select on table public.worker_lira_choices to authenticated, service_role;

-- The worker's own rows; owners, super admins and HR read the company's (a worker's question about
-- what they read, and the DPIA's record of notices).
create policy worker_lira_choices_select on public.worker_lira_choices for select to authenticated
  using (
    (organisation_id in (select private.user_org_ids()) and worker_id in (select private.my_worker_ids()))
    or organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'hr']))
  );

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('worker_lira_choices', '{people}', null, 'worker_id', false, null);

create policy worker_lira_choices_area on public.worker_lira_choices as restrictive for select
  to authenticated
  using (
    organisation_id not in (select private.hidden_area_org_ids(array['people']))
    or worker_id in (select private.my_worker_ids())
  );

-- The signed-in worker login's own record in the company, employed today; null otherwise.
create function private.worker_lira_self(p_organisation_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select w.id
  from public.memberships m
  join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  where m.organisation_id = p_organisation_id
    and m.user_id = (select private.session_uid())
    and m.role = 'worker'
    and w.status = 'active'
    and (w.end_date is null or w.end_date >= private.org_today(m.organisation_id))
  limit 1
$$;

revoke all on function private.worker_lira_self(uuid) from public, anon, authenticated;

-- The worker's latest reading of the Lira notice (a known version), and whether they switched
-- worker Lira off.
create function private.worker_lira_choice_state(p_organisation_id uuid, p_worker_id uuid)
returns table (notice_version text, notice_read_at timestamptz, switched_off boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select
    (select c.notice_version from public.worker_lira_choices c
     where c.organisation_id = p_organisation_id and c.worker_id = p_worker_id
       and c.kind = 'notice_read' and private.worker_lira_notice_known(c.notice_version)
     order by c.created_at desc, c.id desc limit 1),
    (select c.created_at from public.worker_lira_choices c
     where c.organisation_id = p_organisation_id and c.worker_id = p_worker_id
       and c.kind = 'notice_read' and private.worker_lira_notice_known(c.notice_version)
     order by c.created_at desc, c.id desc limit 1),
    coalesce(
      (select c.kind = 'off' from public.worker_lira_choices c
       where c.organisation_id = p_organisation_id and c.worker_id = p_worker_id
         and c.kind in ('off', 'on')
       order by c.created_at desc, c.id desc limit 1),
      false
    )
$$;

revoke all on function private.worker_lira_choice_state(uuid, uuid) from public, anon, authenticated;

-- The worker records reading the Lira notice, or switches worker Lira off or on for themselves.
-- A repeat of the latest choice returns that row and writes nothing.
create function private.record_worker_lira_choice(
  p_organisation_id uuid,
  p_kind text,
  p_notice_version text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_last record;
  v_setting record;
  v_id uuid;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'This is your own choice, made on the Me screen.' using errcode = 'MLWL0';
  end if;
  if p_kind is null or p_kind not in ('notice_read', 'off', 'on')
    or (p_kind = 'notice_read' and not coalesce(private.worker_lira_notice_known(p_notice_version), false))
    or (p_kind <> 'notice_read' and p_notice_version is not null) then
    raise exception 'Unknown notice or choice.' using errcode = 'MLWLC';
  end if;
  -- The worker's own login in this company (a worker who has left may still switch it off).
  select m.worker_id into v_worker
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = (select private.session_uid())
    and m.role = 'worker'
    and m.worker_id is not null;
  if v_worker is null then
    raise exception 'Only the worker can do this, signed in to the worker app.' using errcode = 'MLWLB';
  end if;
  -- Review L2: reading the notice or switching Lira back on only while worker Lira is available
  -- to the company (its switch on and the gate holding). Switching it off is always allowed.
  if p_kind in ('notice_read', 'on') then
    select * into v_setting from private.worker_lira_setting(p_organisation_id);
    if not v_setting.enabled or not private.worker_lira_gate_open(v_setting.privacy_version) then
      raise exception 'Lira for workers isn''t available for your company yet.' using errcode = 'MLWL8';
    end if;
  end if;
  perform set_config('metalira.audit_channel', 'worker_app', true);
  perform pg_advisory_xact_lock(hashtextextended('worker_lira_choices:' || v_worker::text, 0));

  if p_kind = 'notice_read' then
    select c.id into v_id from public.worker_lira_choices c
    where c.organisation_id = p_organisation_id and c.worker_id = v_worker
      and c.kind = 'notice_read' and c.notice_version = p_notice_version
    order by c.created_at desc limit 1;
  else
    select c.id, c.kind into v_last from public.worker_lira_choices c
    where c.organisation_id = p_organisation_id and c.worker_id = v_worker and c.kind in ('off', 'on')
    order by c.created_at desc, c.id desc limit 1;
    -- Switching on with no earlier choice is the default already: nothing to record.
    if (v_last.id is not null and v_last.kind = p_kind) then
      v_id := v_last.id;
    end if;
  end if;
  if v_id is not null then
    return v_id;
  end if;

  insert into public.worker_lira_choices (organisation_id, worker_id, kind, notice_version, created_by)
  values (p_organisation_id, v_worker, p_kind, p_notice_version, (select private.session_uid()))
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.record_worker_lira_choice(uuid, text, text) from public, anon;
grant execute on function private.record_worker_lira_choice(uuid, text, text) to authenticated;

create function public.record_worker_lira_choice(
  p_organisation_id uuid,
  p_kind text,
  p_notice_version text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_worker_lira_choice(p_organisation_id, p_kind, p_notice_version)
$$;

revoke all on function public.record_worker_lira_choice(uuid, text, text) from public, anon;
grant execute on function public.record_worker_lira_choice(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. Caps
-- ---------------------------------------------------------------------------------------------

-- The start of today and of this month in the company's time zone.
create function private.worker_lira_day_month(p_organisation_id uuid)
returns table (day_start timestamptz, month_start timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select
    (private.org_today(o.id)::timestamp at time zone coalesce(o.timezone, 'Africa/Lagos')),
    (date_trunc('month', private.org_today(o.id))::date::timestamp
      at time zone coalesce(o.timezone, 'Africa/Lagos'))
  from public.organisations o
  where o.id = p_organisation_id
$$;

revoke all on function private.worker_lira_day_month(uuid) from public, anon, authenticated;

-- The company's worker pool today: the owner's cap, and at most 2 a day for each employed worker.
create function private.worker_lira_pool(p_organisation_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select least(
    (select s.daily_cap from private.worker_lira_setting(p_organisation_id) s),
    2 * (
      select count(*)::integer from public.workers w
      where w.organisation_id = p_organisation_id
        and w.status = 'active'
        and (w.end_date is null or w.end_date >= private.org_today(p_organisation_id))
    )
  )
$$;

revoke all on function private.worker_lira_pool(uuid) from public, anon, authenticated;

create function private.lira_begin_worker_question(
  p_organisation_id uuid,
  p_model text,
  p_finish_hash text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_worker uuid;
  v_setting record;
  v_choice record;
  v_bounds record;
  v_id uuid;
begin
  v_worker := private.worker_lira_self(p_organisation_id);
  if v_uid is null or p_organisation_id is null or v_worker is null then
    raise exception 'Only a worker of this company can ask Lira about their own record.' using errcode = '42501';
  end if;
  if p_model is null or p_model !~ '^[A-Za-z0-9._:/@+-]{1,120}$' then
    raise exception 'Check the model name.' using errcode = '22023';
  end if;
  if p_finish_hash is null or p_finish_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the finish token.' using errcode = '22023';
  end if;

  -- The same locks as every other question, user first, then company.
  perform pg_advisory_xact_lock(hashtextextended('lira_user:' || v_uid::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('lira_usage:' || p_organisation_id::text, 0));

  select * into v_setting from private.worker_lira_setting(p_organisation_id);
  if not v_setting.enabled then
    raise exception 'Lira for workers is off for your company.' using errcode = 'MLWL1';
  end if;
  if not private.worker_lira_gate_open(v_setting.privacy_version) then
    raise exception 'Lira for workers isn''t available yet.' using errcode = 'MLWL8';
  end if;
  if not private.worker_lira_on_plan(p_organisation_id) then
    raise exception 'Lira for workers isn''t on your company''s plan.' using errcode = 'MLWL5';
  end if;
  select * into v_choice from private.worker_lira_choice_state(p_organisation_id, v_worker);
  if v_choice.switched_off then
    raise exception 'You switched Lira off. Turn it on in Me, then Lira.' using errcode = 'MLWL6';
  end if;
  if v_choice.notice_version is null then
    raise exception 'Read the Lira notice first, in Me, then Lira.' using errcode = 'MLWL7';
  end if;

  select * into v_bounds from private.worker_lira_day_month(p_organisation_id);
  if (
    select count(*) from public.lira_usage u
    where u.organisation_id = p_organisation_id and u.user_id = v_uid and u.audience = 'worker'
      and u.created_at >= v_bounds.day_start
  ) >= 5 then
    raise exception 'You''ve asked 5 questions today.' using errcode = 'MLWL2';
  end if;
  if (
    select count(*) from public.lira_usage u
    where u.organisation_id = p_organisation_id and u.user_id = v_uid and u.audience = 'worker'
      and u.created_at >= v_bounds.month_start
  ) >= 30 then
    raise exception 'You''ve asked 30 questions this month.' using errcode = 'MLWL3';
  end if;
  if (
    select count(*) from public.lira_usage u
    where u.organisation_id = p_organisation_id and u.audience = 'worker'
      and u.created_at >= v_bounds.day_start
  ) >= private.worker_lira_pool(p_organisation_id) then
    raise exception 'Your company''s workers have used today''s Lira questions.' using errcode = 'MLWL4';
  end if;

  insert into public.lira_usage (organisation_id, user_id, model, finish_hash, audience)
  values (p_organisation_id, v_uid, p_model, p_finish_hash, 'worker')
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.lira_begin_worker_question(uuid, text, text) from public, anon;
grant execute on function private.lira_begin_worker_question(uuid, text, text) to authenticated;

create function public.lira_begin_worker_question(
  p_organisation_id uuid,
  p_model text,
  p_finish_hash text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.lira_begin_worker_question(p_organisation_id, p_model, p_finish_hash)
$$;

revoke all on function public.lira_begin_worker_question(uuid, text, text) from public, anon;
grant execute on function public.lira_begin_worker_question(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. What the worker app shows
-- ---------------------------------------------------------------------------------------------

create function private.worker_lira_state(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_worker uuid;
  v_setting record;
  v_choice record;
  v_bounds record;
  v_today integer;
  v_month integer;
begin
  v_worker := private.worker_lira_self(p_organisation_id);
  if v_uid is null or v_worker is null then
    raise exception 'Only a worker of this company can see this.' using errcode = '42501';
  end if;
  select * into v_setting from private.worker_lira_setting(p_organisation_id);
  select * into v_choice from private.worker_lira_choice_state(p_organisation_id, v_worker);
  select * into v_bounds from private.worker_lira_day_month(p_organisation_id);
  select count(*) filter (where u.created_at >= v_bounds.day_start)::integer,
         count(*)::integer
    into v_today, v_month
  from public.lira_usage u
  where u.organisation_id = p_organisation_id and u.user_id = v_uid and u.audience = 'worker'
    and u.created_at >= v_bounds.month_start;
  return jsonb_build_object(
    'available', v_setting.enabled
      and private.worker_lira_gate_open(v_setting.privacy_version)
      and private.worker_lira_on_plan(p_organisation_id),
    'notice_version', v_choice.notice_version,
    'notice_read_at', v_choice.notice_read_at,
    'switched_off', v_choice.switched_off,
    'used_today', v_today,
    'used_month', v_month,
    'day_cap', 5,
    'month_cap', 30
  );
end;
$$;

revoke all on function private.worker_lira_state(uuid) from public, anon;
grant execute on function private.worker_lira_state(uuid) to authenticated;

create function public.worker_lira_state(p_organisation_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.worker_lira_state(p_organisation_id)
$$;

revoke all on function public.worker_lira_state(uuid) from public, anon;
grant execute on function public.worker_lira_state(uuid) to authenticated;

-- Today's worker questions for the company (Settings > Company > Lira): owners, super admins and
-- admins.
create function private.worker_lira_company_usage(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_bounds record;
begin
  if not private.has_role(p_organisation_id, array['owner', 'super_admin', 'admin']) then
    raise exception 'Only owners and admins see this.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  select * into v_bounds from private.worker_lira_day_month(p_organisation_id);
  return jsonb_build_object(
    'today', (select count(*) from public.lira_usage u
      where u.organisation_id = p_organisation_id and u.audience = 'worker'
        and u.created_at >= v_bounds.day_start),
    'month', (select count(*) from public.lira_usage u
      where u.organisation_id = p_organisation_id and u.audience = 'worker'
        and u.created_at >= v_bounds.month_start),
    'pool', private.worker_lira_pool(p_organisation_id),
    'on_plan', private.worker_lira_on_plan(p_organisation_id)
  );
end;
$$;

revoke all on function private.worker_lira_company_usage(uuid) from public, anon;
grant execute on function private.worker_lira_company_usage(uuid) to authenticated;

create function public.worker_lira_company_usage(p_organisation_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.worker_lira_company_usage(p_organisation_id)
$$;

revoke all on function public.worker_lira_company_usage(uuid) from public, anon;
grant execute on function public.worker_lira_company_usage(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6b. Names to replace before the AI service (owner decision 4, 11 Dec 2026)
-- ---------------------------------------------------------------------------------------------

-- The names the server replaces with codes for one worker's question (slice 9.6): the worker
-- asking ('self') and their line manager ('supervisor'), always; and the company's other people
-- whose first or last name is a word of the given texts (the question and the conversation so
-- far): workers by each word of their first and last name, managers by each word of their profile's
-- full name. Secret key only (src/server/supabase/lira-names.ts, the one door): a worker's own
-- session could otherwise test whether a name works at the company. At most 2,000 characters a
-- text, 10 texts, 200 names.
--
-- Review M1: texts and names are compared NFKC-normalised and lower case, words split on anything
-- but letters, combining marks and hyphens (so "Amaka's" and "Amaka’s" hold "amaka"), a trailing
-- "s" left by a possessive dropped, and each word of a name compared on its own ("Mary Jane").
-- Review L1: self and supervisor first, then at least one person for each matched word before a
-- second for any; `truncated` is true on every row when more than 200 people matched, and the
-- server then stops before the model ("Ask a shorter question").
create function private.worker_lira_name_words(p_text text)
returns setof text
language sql
immutable
set search_path = ''
as $$
  select w
  from regexp_split_to_table(
    normalize(lower(coalesce(p_text, '')), NFKC),
    '[^[:alpha:]̀-ͯ-]+'
  ) w
  where char_length(w) >= 2
$$;

revoke all on function private.worker_lira_name_words(text) from public, anon, authenticated;

create function private.worker_lira_names_in(p_organisation_id uuid, p_worker_id uuid, p_texts text[])
returns table (name text, kind text, truncated boolean)
language sql
stable
security definer
set search_path = ''
as $$
  with t as (
    select distinct w as tok
    from unnest((coalesce(p_texts, '{}'::text[]))[1:10]) x,
      private.worker_lira_name_words(left(coalesce(x, ''), 2000)) w
  ),
  me as (
    select w.* from public.workers w
    where w.organisation_id = p_organisation_id and w.id = p_worker_id
  ),
  cand as (
    select btrim(me.first_name || ' ' || me.last_name) as name, 'self' as kind, 0 as prio,
      null::text as tok
    from me
    union all
    select btrim(lm.first_name || ' ' || lm.last_name), 'supervisor', 1, null
    from me join public.workers lm
      on lm.organisation_id = me.organisation_id and lm.id = me.line_manager_worker_id
    union all
    select btrim(p.full_name), 'supervisor', 1, null
    from me
    join public.memberships m
      on m.organisation_id = me.organisation_id and m.id = me.line_manager_membership_id
    join public.profiles p on p.user_id = m.user_id
    where nullif(btrim(p.full_name), '') is not null
    union all
    select btrim(w.first_name || ' ' || w.last_name), 'worker', 2, n
    from public.workers w
    cross join lateral private.worker_lira_name_words(w.first_name || ' ' || w.last_name) n
    where w.organisation_id = p_organisation_id
      and w.id is distinct from p_worker_id
      and (n in (select tok from t) or n || 's' in (select tok from t))
    union all
    select btrim(p.full_name), 'manager', 2, n
    from public.memberships m
    join public.profiles p on p.user_id = m.user_id
    cross join lateral private.worker_lira_name_words(p.full_name) n
    where m.organisation_id = p_organisation_id
      and m.role <> 'worker'
      and nullif(btrim(p.full_name), '') is not null
      and (n in (select tok from t) or n || 's' in (select tok from t))
  ),
  ranked as (
    select c.name, c.kind, c.prio,
      row_number() over (partition by c.tok order by c.prio, c.name) as rn
    from cand c
    where nullif(c.name, '') is not null
  ),
  best as (
    select r.name, r.kind, min(r.prio) as prio, min(r.rn) as rn
    from ranked r
    group by r.name, r.kind
  )
  select b.name, b.kind, (select count(*) from best) > 200
  from best b
  order by b.prio, b.rn, b.name
  limit 200
$$;

revoke all on function private.worker_lira_names_in(uuid, uuid, text[]) from public, anon, authenticated;
grant execute on function private.worker_lira_names_in(uuid, uuid, text[]) to service_role;

create function public.worker_lira_names_in(p_organisation_id uuid, p_worker_id uuid, p_texts text[])
returns table (name text, kind text, truncated boolean)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.worker_lira_names_in(p_organisation_id, p_worker_id, p_texts)
$$;

revoke all on function public.worker_lira_names_in(uuid, uuid, text[]) from public, anon, authenticated;
grant execute on function public.worker_lira_names_in(uuid, uuid, text[]) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 7. The managers' and supervisors' caps and allowance leave worker questions out
-- ---------------------------------------------------------------------------------------------

-- Restated from 20261205110000_custom_role_lira.sql; the only change: each count leaves out
-- audience 'worker' (marked 9.6).
create or replace function private.lira_begin_question(
  p_organisation_id uuid,
  p_model text,
  p_finish_hash text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_enabled boolean;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(
      p_organisation_id, array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager']
    ) then
    raise exception 'Only a manager of this company can ask Lira.' using errcode = '42501';
  end if;
  -- CR.5: a custom role asks Lira only while its own Lira switch is on.
  if not private.lira_role_allows(p_organisation_id, v_uid) then
    raise exception 'Lira is off for your role.' using errcode = '42501';
  end if;
  if p_model is null or p_model !~ '^[A-Za-z0-9._:/@+-]{1,120}$' then
    raise exception 'Check the model name.' using errcode = '22023';
  end if;
  if p_finish_hash is null or p_finish_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the finish token.' using errcode = '22023';
  end if;

  -- Locks, always the user's before the company's, so parallel questions (in one company or
  -- several) can't pass a cap together and two requests can't deadlock.
  perform pg_advisory_xact_lock(hashtextextended('lira_user:' || v_uid::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('lira_usage:' || p_organisation_id::text, 0));

  select o.lira_enabled into v_enabled from public.organisations o where o.id = p_organisation_id;
  if not coalesce(v_enabled, false) then
    raise exception 'Lira is off for your company.' using errcode = 'MLLI1';
  end if;

  if (
    select count(*) from public.lira_usage u
    where u.user_id = v_uid and u.created_at > now() - interval '1 hour'
      and u.audience <> 'worker' -- 9.6
  ) >= 20 then
    raise exception 'You''ve asked 20 questions in the last hour.' using errcode = 'MLLI2';
  end if;
  if (
    select count(*) from public.lira_usage u
    where u.user_id = v_uid and u.created_at > now() - interval '1 day'
      and u.audience <> 'worker' -- 9.6
  ) >= 60 then
    raise exception 'You''ve asked 60 questions today.' using errcode = 'MLLI3';
  end if;
  if (
    select count(*) from public.lira_usage u
    where u.organisation_id = p_organisation_id and u.created_at > now() - interval '1 day'
      and u.audience <> 'worker' -- 9.6
  ) >= 300 then
    raise exception 'Your company has asked 300 questions today.' using errcode = 'MLLI4';
  end if;

  insert into public.lira_usage (organisation_id, user_id, model, finish_hash)
  values (p_organisation_id, v_uid, p_model, p_finish_hash)
  returning id into v_id;
  return v_id;
end;
$$;

-- Restated from 20261204170000_lira_supervisors.sql; the only change: the company's 300 a day
-- leaves out audience 'worker' (marked 9.6).
create or replace function private.lira_begin_supervisor_question(
  p_organisation_id uuid,
  p_model text,
  p_finish_hash text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_enabled boolean;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null
    or not private.lira_is_supervisor(p_organisation_id, v_uid) then
    raise exception 'Only a crew supervisor of this company can ask Lira here.' using errcode = '42501';
  end if;
  if p_model is null or p_model !~ '^[A-Za-z0-9._:/@+-]{1,120}$' then
    raise exception 'Check the model name.' using errcode = '22023';
  end if;
  if p_finish_hash is null or p_finish_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the finish token.' using errcode = '22023';
  end if;

  -- The same locks as a manager's question, user first, then company: parallel questions can't
  -- pass a cap together, and a supervisor's and a manager's question never deadlock.
  perform pg_advisory_xact_lock(hashtextextended('lira_user:' || v_uid::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('lira_usage:' || p_organisation_id::text, 0));

  select o.lira_enabled into v_enabled from public.organisations o where o.id = p_organisation_id;
  if not coalesce(v_enabled, false) then
    raise exception 'Lira is off for your company.' using errcode = 'MLLI1';
  end if;

  if (
    select count(*) from public.lira_usage u
    where u.user_id = v_uid and u.audience = 'supervisor'
      and u.created_at > now() - interval '1 hour'
  ) >= 10 then
    raise exception 'You''ve asked 10 questions in the last hour.' using errcode = 'MLLI2';
  end if;
  if (
    select count(*) from public.lira_usage u
    where u.user_id = v_uid and u.audience = 'supervisor'
      and u.created_at > now() - interval '1 day'
  ) >= 30 then
    raise exception 'You''ve asked 30 questions today.' using errcode = 'MLLI3';
  end if;
  -- The supervisors' share: at most 150 of the company's 300 a day (security review L4).
  if (
    select count(*) from public.lira_usage u
    where u.organisation_id = p_organisation_id and u.audience = 'supervisor'
      and u.created_at > now() - interval '1 day'
  ) >= 150 then
    raise exception 'Your company''s supervisors have asked 150 questions today.' using errcode = 'MLLI4';
  end if;
  -- The company's cap counts every audience.
  if (
    select count(*) from public.lira_usage u
    where u.organisation_id = p_organisation_id and u.created_at > now() - interval '1 day'
      and u.audience <> 'worker' -- 9.6: workers have their own pool
  ) >= 300 then
    raise exception 'Your company has asked 300 questions today.' using errcode = 'MLLI4';
  end if;

  insert into public.lira_usage (organisation_id, user_id, model, finish_hash, audience)
  values (p_organisation_id, v_uid, p_model, p_finish_hash, 'supervisor')
  returning id into v_id;
  return v_id;
end;
$$;

-- Restated from 20261212150000_subscriptions.sql; the only change: `used` leaves out audience
-- 'worker' (marked 9.6). The plan's allowance is the managers' and supervisors' (docs/SUBSCRIPTION_
-- MODEL.md "Lira"); worker Lira has its own caps.
create or replace function private.subscription_lira_allowance(p_organisation_id uuid)
returns table (allowance integer, used integer, pack_questions integer)
language sql
stable
security definer
set search_path = ''
as $$
  with m as (
    select date_trunc('month', private.subscription_today())::date as month_start
  ),
  s as (
    select coalesce(
      (select p.lira_questions
       from public.company_subscriptions c
       cross join lateral private.subscription_plan_on(c.plan_code, private.subscription_today()) p
       where c.organisation_id = p_organisation_id),
      4000) as plan_questions
  ),
  k as (
    select coalesce(sum(q.questions), 0)::integer as pack_questions
    from public.lira_question_packs q, m
    where q.organisation_id = p_organisation_id and q.valid_month = m.month_start
      -- Re-review L-A: a pack whose invoice was cancelled by a credit note gives nothing.
      and not exists (select 1 from public.subscription_credit_notes c where c.invoice_id = q.invoice_id)
  )
  select (s.plan_questions + k.pack_questions)::integer,
    (select count(*)::integer from public.lira_usage u, m
     where u.organisation_id = p_organisation_id
       and u.audience <> 'worker' -- 9.6
       and u.created_at >= (m.month_start::timestamp at time zone 'Africa/Lagos')),
    k.pack_questions
  from s, k
$$;

-- Restated from 20261212150000_subscriptions.sql; the only change: a worker's question isn't
-- counted against the plan's allowance (MLSU3); read-only still pauses it (MLSU1) (marked 9.6).
create or replace function private.lira_allowance_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_allowance integer;
  v_used integer;
begin
  if private.subscription_status_of(new.organisation_id) = 'read_only' then
    raise exception 'Lira is paused until the subscription is paid. An owner can pay on Settings > Subscription.'
      using errcode = 'MLSU1';
  end if;
  if new.audience = 'worker' then -- 9.6
    return new;
  end if;
  select a.allowance, a.used into v_allowance, v_used
  from private.subscription_lira_allowance(new.organisation_id) a;
  if v_used >= v_allowance then
    raise exception 'This month''s Lira questions are used. An owner can add 1,000 more on Settings > Subscription.'
      using errcode = 'MLSU3';
  end if;
  return new;
end;
$$;
