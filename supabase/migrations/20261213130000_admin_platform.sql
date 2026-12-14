-- Slice AP.4: the admin portal's platform tools (docs/ADMIN_PORTAL.md "What AP.4 built").
--
-- 1. Capabilities: 'announce' (owner and support admins), 'features' and 'maintenance' (owner
--    admins) join AP.1's table.
-- 2. private.platform_job_runs: one row each time a daily job runs (job name, started, finished,
--    ok, the HTTP status and a counts-only summary; no personal data). Written by the cron routes
--    through two functions only the secret key may call; a finished row is never changed; rows
--    older than 90 days are pruned by the start function.
-- 3. private.platform_announcements: a banner for managers in the customer app, posted by owner
--    and support admins, for every company or chosen ones, between two times; withdrawn once;
--    at most 5 live or scheduled. Read by customers only through public.my_announcements()
--    (no admin names).
-- 4. private.platform_feature_kills: insert-only versions of a feature paused for one company or
--    for every company, by owner admins, with a reason. Enforced in the database at each
--    feature's existing choke point (MLFK1, "Paused by Metalira support") and in the app.
--    Payroll (final pay and reversals included) and a company's own data export are never
--    paused.
-- 5. private.platform_maintenance: insert-only versions of the maintenance switch (owner admins):
--    while on, the customer app and sign-in show "We're updating Metalira Ops" (the proxy reads
--    public.platform_maintenance_state() with the secret key, src/server/ops/maintenance.ts).
--    App level only.
-- 6. The customer list export's log and limit (10 an hour an admin).
-- 7. public.platform_admin_system_health(): the system health page's counts.
--
-- Every table is in schema private with no grants and no organisation_id column (9.2's deletion
-- leaves them, as AP.1's); every trigger that fires on DELETE carries 9.2's bypass; each has a
-- no-truncate guard. Refusals MLPAX to MLPAZ, MLPX1 to MLPX3 (the MLPA* range is full) and MLFK1
-- (customers).

-- ---------------------------------------------------------------------------------------------
-- 1. Capabilities
-- ---------------------------------------------------------------------------------------------

-- Restated from 20261213120000_admin_customer_actions.sql; added: announce (owner, support),
-- features and maintenance (owner).
create or replace function private.platform_admin_role_can(p_role text, p_capability text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case p_capability
    when 'read' then p_role in ('owner', 'support', 'billing', 'read_only')
    when 'confirm' then p_role in ('owner', 'support', 'billing', 'read_only')
    when 'manage_admins' then p_role = 'owner'
    when 'support' then p_role in ('owner', 'support')
    when 'billing' then p_role in ('owner', 'billing')
    when 'extend' then p_role in ('owner', 'support', 'billing')
    when 'suspend' then p_role = 'owner'
    when 'modules' then p_role = 'owner'
    when 'provision' then p_role = 'owner'
    when 'announce' then p_role in ('owner', 'support')
    when 'features' then p_role = 'owner'
    when 'maintenance' then p_role = 'owner'
    else false
  end
$$;

revoke all on function private.platform_admin_role_can(text, text) from public, anon, authenticated;

-- Plain text an admin types for customers: no control characters (a body may have line breaks),
-- no HTML, no links, no account or ID numbers.
create function private.platform_plain_text(p_text text, p_min integer, p_max integer, p_lines boolean)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text is not null
    and p_text = btrim(p_text)
    and char_length(p_text) between p_min and p_max
    and p_text !~ (case when p_lines then '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]' else '[\x01-\x1f\x7f-\x9f<>]' end)
    and p_text !~* '(://|www\.|\]\(|mailto:|javascript:)'
    and not private.has_personal_number(p_text)
$$;

revoke all on function private.platform_plain_text(text, integer, integer, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Job runs
-- ---------------------------------------------------------------------------------------------

-- The daily jobs in vercel.json. A new job is added here and in src/lib/admin/jobs.ts.
create function private.platform_job_names()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'import-uploads', 'contract-documents', 'punch-photos', 'timesheets', 'leave-year',
    'company-closures', 'query-reminders', 'subscriptions', 'bank-detail-changes', 'billing'
  ]
$$;

revoke all on function private.platform_job_names() from public, anon, authenticated;

create table private.platform_job_runs (
  id uuid primary key default gen_random_uuid(),
  job text not null constraint platform_job_runs_job check (job ~ '^[a-z][a-z0-9-]{1,39}$'),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  http_status integer constraint platform_job_runs_status check (http_status between 100 and 599),
  -- Counts only: numbers and true/false under plain keys (private.platform_job_summary).
  summary jsonb constraint platform_job_runs_summary check (
    summary is null or (jsonb_typeof(summary) = 'object' and octet_length(summary::text) <= 4000)
  ),
  constraint platform_job_runs_finished check (
    (finished_at is null and ok is null and http_status is null and summary is null)
    or (finished_at is not null and ok is not null)
  )
);
create index platform_job_runs_job_idx on private.platform_job_runs (job, started_at desc);
create index platform_job_runs_started_idx on private.platform_job_runs (started_at);
revoke all on table private.platform_job_runs from public, anon, authenticated, service_role;

comment on table private.platform_job_runs is
  'Slice AP.4: each run of a daily job (vercel.json): started, finished, ok, HTTP status and a counts-only summary. No personal data. Finished once; pruned after 90 days by platform_job_run_start.';

-- A run is finished once; nothing else changes. Rows go only when pruned (90 days) or with 9.2.
create function private.platform_job_runs_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('metalira.prune_job_runs', true), '') = 'on'
      and old.started_at < now() - interval '90 days' then
      return old;
    end if;
    raise exception 'Job runs are kept 90 days.' using errcode = 'MLPAE';
  end if;
  if old.finished_at is not null or new.finished_at is null
    or (to_jsonb(new) - array['finished_at', 'ok', 'http_status', 'summary'])
      is distinct from (to_jsonb(old) - array['finished_at', 'ok', 'http_status', 'summary']) then
    raise exception 'A job run is only ever finished, once.' using errcode = 'MLPAE';
  end if;
  return new;
end;
$$;

revoke all on function private.platform_job_runs_guard() from public, anon, authenticated;

create trigger platform_job_runs_guard before update or delete on private.platform_job_runs
  for each row
  when (not private.deleting_company())
  execute function private.platform_job_runs_guard();
create trigger platform_job_runs_no_truncate before truncate on private.platform_job_runs
  for each statement execute function private.append_only_no_truncate();
alter table private.platform_job_runs enable always trigger platform_job_runs_guard;
alter table private.platform_job_runs enable always trigger platform_job_runs_no_truncate;

-- Keeps only numbers and true/false under plain keys (at most 40): a summary never carries text.
create function private.platform_job_summary(p_summary jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case when p_summary is null or jsonb_typeof(p_summary) <> 'object' then '{}'::jsonb
  else coalesce((
    select jsonb_object_agg(e.key, e.value)
    from (
      select key, value from jsonb_each(p_summary)
      where key ~ '^[A-Za-z][A-Za-z0-9_.]{0,59}$'
        and jsonb_typeof(value) in ('number', 'boolean')
      order by key
      limit 40
    ) e
  ), '{}'::jsonb) end
$$;

revoke all on function private.platform_job_summary(jsonb) from public, anon, authenticated;

-- Secret key only. A known job; at most 100 starts a job a day (more returns null and records
-- nothing). Prunes runs older than 90 days.
create function private.platform_job_run_start(p_job text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_job is null or not (p_job = any (private.platform_job_names())) then
    raise exception 'Unknown job.' using errcode = '22023';
  end if;
  perform set_config('metalira.prune_job_runs', 'on', true);
  delete from private.platform_job_runs r
  where r.id in (
    select x.id from private.platform_job_runs x
    where x.started_at < now() - interval '90 days'
    order by x.started_at
    limit 1000
  );
  perform set_config('metalira.prune_job_runs', '', true);
  if (select count(*) from private.platform_job_runs r
      where r.job = p_job and r.started_at > now() - interval '1 day') >= 100 then
    return null;
  end if;
  insert into private.platform_job_runs (job) values (p_job) returning id into v_id;
  return v_id;
end;
$$;

create function private.platform_job_run_finish(
  p_id uuid,
  p_ok boolean,
  p_http_status integer,
  p_summary jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_id is null or p_ok is null then
    raise exception 'Check the run.' using errcode = '22023';
  end if;
  update private.platform_job_runs r
  set finished_at = now(),
      ok = p_ok,
      http_status = case when p_http_status between 100 and 599 then p_http_status end,
      summary = private.platform_job_summary(p_summary)
  where r.id = p_id and r.finished_at is null;
end;
$$;

revoke all on function private.platform_job_run_start(text) from public, anon, authenticated;
revoke all on function private.platform_job_run_finish(uuid, boolean, integer, jsonb) from public, anon, authenticated;
grant execute on function private.platform_job_run_start(text) to service_role;
grant execute on function private.platform_job_run_finish(uuid, boolean, integer, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. Announcements
-- ---------------------------------------------------------------------------------------------

create table private.platform_announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null constraint platform_announcements_title check (char_length(title) between 3 and 80),
  body text not null constraint platform_announcements_body check (char_length(body) between 1 and 500),
  level text not null constraint platform_announcements_level check (level in ('info', 'warning')),
  audience text not null constraint platform_announcements_audience check (audience in ('all', 'companies')),
  organisation_ids uuid[] not null default '{}',
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  withdrawn_at timestamptz,
  withdrawn_by uuid,
  constraint platform_announcements_companies check (
    (audience = 'all' and cardinality(organisation_ids) = 0)
    or (audience = 'companies' and cardinality(organisation_ids) between 1 and 50)
  ),
  constraint platform_announcements_window check (
    ends_at > starts_at and ends_at <= starts_at + interval '90 days'
  ),
  constraint platform_announcements_withdrawn check ((withdrawn_at is null) = (withdrawn_by is null))
);
create index platform_announcements_live_idx on private.platform_announcements (ends_at)
  where withdrawn_at is null;
revoke all on table private.platform_announcements from public, anon, authenticated, service_role;

comment on table private.platform_announcements is
  'Slice AP.4: a banner for managers in the customer app, from Metalira (owner and support admins). Plain text. Withdrawn once; never edited or removed.';

create function private.platform_announcements_withdraw_once()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.withdrawn_at is not null
    or new.withdrawn_at is null
    or (to_jsonb(new) - array['withdrawn_at', 'withdrawn_by'])
      is distinct from (to_jsonb(old) - array['withdrawn_at', 'withdrawn_by']) then
    raise exception 'An announcement is only ever withdrawn, once.' using errcode = 'MLPAE';
  end if;
  return new;
end;
$$;

revoke all on function private.platform_announcements_withdraw_once() from public, anon, authenticated;

create trigger platform_announcements_update_guard before update on private.platform_announcements
  for each row execute function private.platform_announcements_withdraw_once();
create trigger platform_announcements_delete_guard before delete on private.platform_announcements
  for each row
  when (not private.deleting_company())
  execute function private.platform_admin_kept();
create trigger platform_announcements_no_truncate before truncate on private.platform_announcements
  for each statement execute function private.append_only_no_truncate();
alter table private.platform_announcements enable always trigger platform_announcements_update_guard;
alter table private.platform_announcements enable always trigger platform_announcements_delete_guard;
alter table private.platform_announcements enable always trigger platform_announcements_no_truncate;

-- Owner and support admins. Plain text (MLPAX); chosen companies must exist (MLPAI); at most 5
-- live or scheduled (MLPX1). Starts now or later (up to 30 days ahead), ends within 90 days.
create function private.platform_admin_announcement_post(
  p_title text,
  p_body text,
  p_level text,
  p_audience text,
  p_organisation_ids uuid[],
  p_starts_at timestamptz,
  p_ends_at timestamptz
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('announce');
  v_title text := btrim(coalesce(p_title, ''));
  v_body text := btrim(replace(coalesce(p_body, ''), E'\r', ''));
  v_ids uuid[];
  v_starts timestamptz := coalesce(p_starts_at, now());
  v_id uuid;
begin
  if not private.platform_plain_text(v_title, 3, 80, false)
    or not private.platform_plain_text(v_body, 1, 500, true)
    or p_level is null or p_level not in ('info', 'warning')
    or p_audience is null or p_audience not in ('all', 'companies')
    or p_ends_at is null
    or v_starts < now() - interval '5 minutes'
    or v_starts > now() + interval '30 days'
    or p_ends_at <= greatest(v_starts, now())
    or p_ends_at > v_starts + interval '90 days' then
    raise exception 'Check the announcement.' using errcode = 'MLPAX';
  end if;
  if p_audience = 'companies' then
    select coalesce(array_agg(distinct x), '{}') into v_ids
    from unnest(coalesce(p_organisation_ids, '{}')) x where x is not null;
    if cardinality(v_ids) not between 1 and 50 then
      raise exception 'Check the announcement.' using errcode = 'MLPAX';
    end if;
    if exists (
      select 1 from unnest(v_ids) x
      where not exists (select 1 from public.organisations o where o.id = x)
    ) then
      raise exception 'No such company.' using errcode = 'MLPAI';
    end if;
  else
    v_ids := '{}';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('platform_announcements', 0));
  if (select count(*) from private.platform_announcements a
      where a.withdrawn_at is null and a.ends_at > now()) >= 5 then
    raise exception 'There are already 5 announcements live or scheduled.' using errcode = 'MLPX1';
  end if;
  insert into private.platform_announcements (
    title, body, level, audience, organisation_ids, starts_at, ends_at, created_by
  ) values (
    v_title, v_body, p_level, p_audience, v_ids, greatest(v_starts, now()), p_ends_at, v_me
  ) returning id into v_id;
  perform private.platform_admin_log('announcement.posted', null, v_title, null,
    jsonb_build_object('id', v_id, 'level', p_level, 'audience', p_audience,
      'companies', cardinality(v_ids), 'starts_at', greatest(v_starts, now()), 'ends_at', p_ends_at),
    null, null);
  return v_id;
end;
$$;

create function private.platform_admin_announcement_withdraw(p_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('announce');
  v_row private.platform_announcements;
begin
  select * into v_row from private.platform_announcements a where a.id = p_id for update;
  if not found or v_row.withdrawn_at is not null or v_row.ends_at <= now() then
    raise exception 'That announcement is already withdrawn or over.' using errcode = 'MLPX3';
  end if;
  update private.platform_announcements a
  set withdrawn_at = now(), withdrawn_by = v_me
  where a.id = p_id;
  perform private.platform_admin_log('announcement.withdrawn', null, v_row.title,
    jsonb_build_object('id', p_id), jsonb_build_object('id', p_id, 'withdrawn', true), null, null);
end;
$$;

-- Every announcement of the last 90 days and every live or scheduled one, newest first.
create function private.platform_admin_announcements_list()
returns table (
  id uuid, title text, body text, level text, audience text, companies jsonb,
  starts_at timestamptz, ends_at timestamptz, created_by_email text, created_at timestamptz,
  withdrawn_at timestamptz, withdrawn_by_email text, state text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('read');
  return query
  select a.id, a.title, a.body, a.level, a.audience,
    coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name) order by o.name)
      from public.organisations o where o.id = any (a.organisation_ids)
    ), '[]'::jsonb),
    a.starts_at, a.ends_at, private.platform_admin_email(a.created_by), a.created_at,
    a.withdrawn_at, private.platform_admin_email(a.withdrawn_by),
    case
      when a.withdrawn_at is not null then 'withdrawn'
      when a.ends_at <= now() then 'ended'
      when a.starts_at > now() then 'scheduled'
      else 'live'
    end
  from private.platform_announcements a
  where a.created_at > now() - interval '90 days' or (a.withdrawn_at is null and a.ends_at > now())
  order by a.created_at desc
  limit 100;
end;
$$;

-- What a signed-in manager sees: live announcements for every company or one of their companies
-- (a manager membership). No admin names. Worker app logins see none.
create function private.my_announcements()
returns table (id uuid, title text, body text, level text, starts_at timestamptz, ends_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id, a.title, a.body, a.level, a.starts_at, a.ends_at
  from private.platform_announcements a
  where a.withdrawn_at is null
    and a.starts_at <= now()
    and a.ends_at > now()
    and private.session_uid() is not null
    and exists (
      select 1 from public.memberships m
      where m.user_id = private.session_uid()
        and m.role <> 'worker'
        and (a.audience = 'all' or m.organisation_id = any (a.organisation_ids))
    )
  order by a.level = 'warning' desc, a.starts_at desc
  limit 5
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Feature off-switches
-- ---------------------------------------------------------------------------------------------

-- The features that can be paused, each at an existing choke point (docs/ADMIN_PORTAL.md). A new
-- one is added here, in src/lib/admin/features.ts and at its choke point.
create function private.platform_feature_names()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['lira', 'worker_lira', 'client_emails', 'payment_reminders', 'imports', 'self_onboarding']
$$;

revoke all on function private.platform_feature_names() from public, anon, authenticated;

create table private.platform_feature_kills (
  id uuid primary key default gen_random_uuid(),
  -- Null: every company.
  subject_organisation_id uuid,
  feature text not null constraint platform_feature_kills_feature check (
    feature in ('lira', 'worker_lira', 'client_emails', 'payment_reminders', 'imports', 'self_onboarding')
  ),
  killed boolean not null,
  reason text not null constraint platform_feature_kills_reason check (char_length(reason) between 3 and 500),
  set_by uuid not null,
  set_at timestamptz not null default clock_timestamp()
);
create index platform_feature_kills_latest_idx
  on private.platform_feature_kills (feature, subject_organisation_id, set_at desc);
revoke all on table private.platform_feature_kills from public, anon, authenticated, service_role;

comment on table private.platform_feature_kills is
  'Slice AP.4: a feature paused (or resumed) for one company or every company by an owner admin. Insert-only versions: the latest row for a company and feature decides, and so does the latest for every company.';

create trigger platform_feature_kills_guard before update or delete on private.platform_feature_kills
  for each row
  when (not private.deleting_company())
  execute function private.platform_admin_kept();
create trigger platform_feature_kills_no_truncate before truncate on private.platform_feature_kills
  for each statement execute function private.append_only_no_truncate();
alter table private.platform_feature_kills enable always trigger platform_feature_kills_guard;
alter table private.platform_feature_kills enable always trigger platform_feature_kills_no_truncate;

-- Paused for this company: its own latest switch, or the latest for every company.
create function private.feature_killed(p_organisation_id uuid, p_feature text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select k.killed from private.platform_feature_kills k
    where k.feature = p_feature and k.subject_organisation_id = p_organisation_id
    order by k.set_at desc, k.id desc limit 1
  ), false)
  or coalesce((
    select k.killed from private.platform_feature_kills k
    where k.feature = p_feature and k.subject_organisation_id is null
    order by k.set_at desc, k.id desc limit 1
  ), false)
$$;

revoke all on function private.feature_killed(uuid, text) from public, anon, authenticated;

-- The customer's sentence for each paused feature (MLFK1).
create function private.feature_kill_refuse(p_organisation_id uuid, p_feature text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_organisation_id is not null and private.feature_killed(p_organisation_id, p_feature) then
    raise exception '% paused by Metalira support. Contact Metalira support for more.',
      case p_feature
        when 'lira' then 'Lira is'
        when 'worker_lira' then 'Lira in the worker app is'
        when 'client_emails' then 'Emails to clients are'
        when 'payment_reminders' then 'Payment reminders are'
        when 'imports' then 'Employee file imports are'
        when 'self_onboarding' then 'Self-onboarding is'
        else 'This is'
      end
      using errcode = 'MLFK1';
  end if;
end;
$$;

revoke all on function private.feature_kill_refuse(uuid, text) from public, anon, authenticated;

-- The choke points: one guard, the feature named by the trigger (or by Lira's audience).
create function private.feature_kill_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_feature text := tg_argv[0];
begin
  if v_feature = 'lira_by_audience' then
    v_feature := case when to_jsonb(new) ->> 'audience' = 'worker' then 'worker_lira' else 'lira' end;
  end if;
  perform private.feature_kill_refuse(new.organisation_id, v_feature);
  return new;
end;
$$;

revoke all on function private.feature_kill_guard() from public, anon, authenticated;

-- Lira: a question (lira_usage, written before the model is called) and a card issued or
-- confirmed. By audience: workers' Lira is 'worker_lira', managers' and supervisors' 'lira'.
create trigger lira_usage_feature_kill before insert on public.lira_usage
  for each row execute function private.feature_kill_guard('lira_by_audience');
create trigger lira_cards_feature_kill before insert on private.lira_cards
  for each row execute function private.feature_kill_guard('lira_by_audience');
create trigger lira_cards_feature_kill_take before update of confirmed_at on private.lira_cards
  for each row
  when (old.confirmed_at is null and new.confirmed_at is not null)
  execute function private.feature_kill_guard('lira_by_audience');
-- Emails to clients: every send is claimed as a pending invoice_sends row first (invoices,
-- credit notes, receipts, reminders). Reminders alone: kind 'reminder'.
create trigger invoice_sends_feature_kill before insert on public.invoice_sends
  for each row
  when (new.status = 'pending')
  execute function private.feature_kill_guard('client_emails');
create trigger invoice_sends_feature_kill_reminders before insert on public.invoice_sends
  for each row
  when (new.status = 'pending' and new.kind = 'reminder')
  execute function private.feature_kill_guard('payment_reminders');
-- Employee file imports: a new upload and a commit.
create trigger import_batches_feature_kill before insert on public.import_batches
  for each row execute function private.feature_kill_guard('imports');
create trigger import_batches_feature_kill_commit before update of status on public.import_batches
  for each row
  when (new.status = 'committed' and old.status is distinct from new.status)
  execute function private.feature_kill_guard('imports');
-- Self-onboarding: a new invite and a submission.
create trigger onboarding_invites_feature_kill before insert on public.onboarding_invites
  for each row execute function private.feature_kill_guard('self_onboarding');
create trigger onboarding_invites_feature_kill_submit before update of status on public.onboarding_invites
  for each row
  when (new.status = 'submitted' and old.status is distinct from new.status)
  execute function private.feature_kill_guard('self_onboarding');

-- Restated from 20261213120000_admin_customer_actions.sql; the only change: no reminder while
-- client emails or payment reminders are paused by Metalira support (AP.4).
create or replace function private.reminder_candidates(p_organisation_id uuid)
returns table (
  organisation_id uuid,
  timezone text,
  reminders_enabled boolean,
  reminder_days_before_due integer,
  reminder_days_after_due integer[],
  reminder_repeat_days integer,
  reminder_cap integer,
  invoice_id uuid,
  client_id uuid,
  number text,
  number_value bigint,
  issue_date date,
  due_date date,
  terms_days integer,
  total_kobo text,
  outstanding_kobo text,
  currency text,
  client_paused boolean,
  invoice_paused boolean,
  steps_answered date[]
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.invoice_send_server_only();
  return query
  select i.organisation_id,
         o.timezone,
         coalesce(s.reminders_enabled, true),
         coalesce(s.reminder_days_before_due, 3),
         coalesce(s.reminder_days_after_due, '{1,7,14,30}'::integer[]),
         coalesce(s.reminder_repeat_days, 30),
         coalesce(s.reminder_cap, 6),
         i.id,
         i.client_id,
         i.number,
         i.number_value,
         i.issue_date,
         i.due_date,
         i.terms_days,
         i.total_kobo::text,
         b.outstanding::text,
         i.currency,
         private.reminder_target_paused(i.organisation_id, i.client_id, null),
         private.reminder_target_paused(i.organisation_id, i.client_id, i.id),
         private.reminder_steps_answered(i.organisation_id, i.id)
  from public.invoices i
  join public.organisations o on o.id = i.organisation_id
  left join public.billing_settings s on s.organisation_id = i.organisation_id
  cross join lateral (
    select private.invoice_outstanding(i.organisation_id, i.id) as outstanding
  ) b
  where i.lifecycle = 'posted'
    and (p_organisation_id is null or i.organisation_id = p_organisation_id)
    and coalesce(s.reminders_enabled, true)
    -- AP.3 review H1: a suspended or banned company sends its clients nothing.
    and private.company_hold(i.organisation_id) is null
    -- AP.4: paused by Metalira support.
    and not private.feature_killed(i.organisation_id, 'client_emails')
    and not private.feature_killed(i.organisation_id, 'payment_reminders')
    and b.outstanding > 0
  order by i.organisation_id, i.client_id, i.number_value
  limit 20000;
end;
$$;

-- Owner admins. A company (MLPAI, MLPAC; written to its own audit log as Metalira support) or
-- every company (null; the platform log only). Already so: MLPAY.
create function private.platform_admin_set_feature(
  p_organisation_id uuid,
  p_feature text,
  p_killed boolean,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('features');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations;
  v_now boolean;
begin
  if p_feature is null or not (p_feature = any (private.platform_feature_names())) or p_killed is null then
    raise exception 'Choose a feature and pause or resume.' using errcode = 'MLPAY';
  end if;
  if p_organisation_id is not null then
    v_org := private.platform_admin_company_for_action(p_organisation_id);
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'platform_feature:' || p_feature || ':' || coalesce(p_organisation_id::text, 'all'), 0));
  select k.killed into v_now from private.platform_feature_kills k
  where k.feature = p_feature and k.subject_organisation_id is not distinct from p_organisation_id
  order by k.set_at desc, k.id desc limit 1;
  if coalesce(v_now, false) = p_killed then
    raise exception 'That feature is already so.' using errcode = 'MLPAY';
  end if;
  insert into private.platform_feature_kills (subject_organisation_id, feature, killed, reason, set_by)
  values (p_organisation_id, p_feature, p_killed, v_reason, v_me);
  if p_organisation_id is not null then
    perform private.platform_admin_company_audit(p_organisation_id,
      case when p_killed then 'metalira_support.feature_paused' else 'metalira_support.feature_resumed' end,
      jsonb_build_object('feature', p_feature, 'paused', coalesce(v_now, false)),
      jsonb_build_object('feature', p_feature, 'paused', p_killed));
  end if;
  perform private.platform_admin_log(
    case when p_killed then 'feature.paused' else 'feature.resumed' end,
    null, coalesce(v_org.name, 'Every company'),
    jsonb_build_object('feature', p_feature, 'paused', coalesce(v_now, false),
      'scope', case when p_organisation_id is null then 'all' else 'company' end),
    jsonb_build_object('feature', p_feature, 'paused', p_killed,
      'scope', case when p_organisation_id is null then 'all' else 'company' end),
    v_reason, p_organisation_id);
  return jsonb_build_object('feature', p_feature, 'paused', p_killed);
end;
$$;

-- Each feature's state for a company (or for every company, null): paused here, paused for all,
-- since when, why and by whom (admins only).
create function private.platform_admin_feature_kills(p_organisation_id uuid default null)
returns table (
  feature text, paused boolean, paused_for_all boolean, set_at timestamptz, reason text,
  set_by_email text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('read');
  if p_organisation_id is not null
    and not exists (select 1 from public.organisations o where o.id = p_organisation_id) then
    raise exception 'No such company.' using errcode = 'MLPAI';
  end if;
  return query
  select f.feature,
    coalesce(own.killed, false),
    coalesce(allc.killed, false) and p_organisation_id is not null,
    own.set_at, own.reason, private.platform_admin_email(own.set_by)
  from unnest(private.platform_feature_names()) with ordinality as f(feature, n)
  left join lateral (
    select k.killed, k.set_at, k.reason, k.set_by from private.platform_feature_kills k
    where k.feature = f.feature and k.subject_organisation_id is not distinct from p_organisation_id
    order by k.set_at desc, k.id desc limit 1
  ) own on true
  left join lateral (
    select k.killed from private.platform_feature_kills k
    where k.feature = f.feature and k.subject_organisation_id is null
    order by k.set_at desc, k.id desc limit 1
  ) allc on true
  order by f.n;
end;
$$;

-- The features paused for one of the caller's companies (any membership), for the app's own
-- checks and wording. Empty for a company the caller doesn't belong to.
create function private.my_paused_features(p_organisation_id uuid)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(f order by f), '{}')
  from unnest(private.platform_feature_names()) f
  where p_organisation_id in (select private.user_org_ids())
    and private.feature_killed(p_organisation_id, f)
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Maintenance
-- ---------------------------------------------------------------------------------------------

create table private.platform_maintenance (
  id bigint generated always as identity primary key,
  active boolean not null,
  message text constraint platform_maintenance_message check (char_length(message) between 3 and 300),
  ends_at timestamptz,
  set_by uuid not null,
  set_at timestamptz not null default now(),
  constraint platform_maintenance_shape check (
    (active and message is not null) or (not active and message is null and ends_at is null)
  )
);
revoke all on table private.platform_maintenance from public, anon, authenticated, service_role;

comment on table private.platform_maintenance is
  'Slice AP.4: the maintenance switch (owner admins), insert-only versions; the latest decides. While on, the customer app and sign-in show the maintenance page (app level, src/proxy.ts).';

create trigger platform_maintenance_guard before update or delete on private.platform_maintenance
  for each row
  when (not private.deleting_company())
  execute function private.platform_admin_kept();
create trigger platform_maintenance_no_truncate before truncate on private.platform_maintenance
  for each statement execute function private.append_only_no_truncate();
alter table private.platform_maintenance enable always trigger platform_maintenance_guard;
alter table private.platform_maintenance enable always trigger platform_maintenance_no_truncate;

-- On now: the latest row is on and its end time (if any) hasn't passed. The secret key only (the
-- proxy reads it on the server); nothing but the switch, the message and the end time.
create function private.platform_maintenance_state()
returns table (active boolean, message text, ends_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(m.active and (m.ends_at is null or m.ends_at > now()), false),
         case when m.active and (m.ends_at is null or m.ends_at > now()) then m.message end,
         case when m.active and (m.ends_at is null or m.ends_at > now()) then m.ends_at end
  from (select 1) one
  left join lateral (
    select x.active, x.message, x.ends_at from private.platform_maintenance x
    order by x.id desc limit 1
  ) m on true
$$;

-- Owner admins. On: a plain-text message (3 to 300) and an optional end time within 7 days;
-- on again replaces the message. Off when off: MLPAZ.
create function private.platform_admin_set_maintenance(p_active boolean, p_message text, p_ends_at timestamptz)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('maintenance');
  v_message text := btrim(coalesce(p_message, ''));
  v_now record;
begin
  perform pg_advisory_xact_lock(hashtextextended('platform_maintenance', 0));
  select * into v_now from private.platform_maintenance_state();
  if p_active is null then
    raise exception 'Check the maintenance switch.' using errcode = 'MLPAZ';
  end if;
  if p_active then
    if not private.platform_plain_text(v_message, 3, 300, false)
      or (p_ends_at is not null and (p_ends_at <= now() + interval '1 minute' or p_ends_at > now() + interval '7 days')) then
      raise exception 'Check the maintenance message and end time.' using errcode = 'MLPAZ';
    end if;
    insert into private.platform_maintenance (active, message, ends_at, set_by)
    values (true, v_message, p_ends_at, v_me);
  else
    if not coalesce(v_now.active, false) then
      raise exception 'Maintenance is already off.' using errcode = 'MLPAZ';
    end if;
    insert into private.platform_maintenance (active, message, ends_at, set_by)
    values (false, null, null, v_me);
  end if;
  perform private.platform_admin_log(
    case when not p_active then 'maintenance.off'
         when coalesce(v_now.active, false) then 'maintenance.updated'
         else 'maintenance.on' end,
    null, 'Maintenance page',
    jsonb_build_object('active', coalesce(v_now.active, false)),
    jsonb_build_object('active', p_active, 'message', case when p_active then v_message end,
      'ends_at', case when p_active then p_ends_at end),
    null, null);
  return jsonb_build_object('active', p_active);
end;
$$;

-- The switch's last 10 changes, for the system page.
create function private.platform_admin_maintenance_history()
returns table (active boolean, message text, ends_at timestamptz, set_by_email text, set_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('read');
  return query
  select m.active, m.message, m.ends_at, private.platform_admin_email(m.set_by), m.set_at
  from private.platform_maintenance m
  order by m.id desc
  limit 10;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. The customer list export: logged, 10 an hour an admin (MLPX2)
-- ---------------------------------------------------------------------------------------------

create function private.platform_admin_customers_export_begin(p_filters jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('read');
  v_filters jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('platform_export:' || v_me::text, 0));
  if (select count(*) from private.platform_admin_actions a
      where a.actor_user_id = v_me and a.action = 'customers.exported'
        and a.created_at > now() - interval '1 hour') >= 10 then
    raise exception 'You exported the customer list 10 times in the last hour.' using errcode = 'MLPX2';
  end if;
  -- Only the list's filter names, each a short string.
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into v_filters
  from jsonb_each(case when jsonb_typeof(p_filters) = 'object' then p_filters else '{}'::jsonb end) e
  where e.key in ('q', 'status', 'plan', 'type', 'risk')
    and jsonb_typeof(e.value) = 'string' and char_length(e.value #>> '{}') <= 100;
  perform private.platform_admin_log('customers.exported', null, 'Customer list', null, v_filters, null, null);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. System health (counts only, no personal data)
-- ---------------------------------------------------------------------------------------------

create function private.platform_admin_system_health()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Africa/Lagos')::date;
  v_month date := date_trunc('month', (now() at time zone 'Africa/Lagos'))::date;
  v_jobs jsonb;
  v_emails jsonb;
  v_webhooks jsonb;
  v_lira jsonb;
  v_data jsonb;
  v_closures jsonb;
begin
  perform private.platform_admin_assert('read');

  select coalesce(jsonb_agg(jsonb_build_object(
      'job', j.job,
      'last', (
        select jsonb_build_object('started_at', r.started_at, 'finished_at', r.finished_at,
          'ok', r.ok, 'http_status', r.http_status, 'summary', r.summary)
        from private.platform_job_runs r where r.job = j.job order by r.started_at desc limit 1),
      'last_ok_at', (select max(r.finished_at) from private.platform_job_runs r where r.job = j.job and r.ok),
      'runs_7', (select count(*) from private.platform_job_runs r
                 where r.job = j.job and r.started_at > now() - interval '7 days'),
      'failed_7', (select count(*) from private.platform_job_runs r
                   where r.job = j.job and r.started_at > now() - interval '7 days' and r.ok is false),
      'unfinished_7', (select count(*) from private.platform_job_runs r
                       where r.job = j.job and r.started_at > now() - interval '7 days'
                         and r.finished_at is null and r.started_at < now() - interval '15 minutes')
    ) order by j.n), '[]'::jsonb)
  into v_jobs
  from unnest(private.platform_job_names()) with ordinality as j(job, n);

  v_emails := jsonb_build_object(
    'client', coalesce((
      select jsonb_agg(jsonb_build_object('kind', x.kind, 'status', x.status, 'count', x.c) order by x.kind, x.status)
      from (
        select s.kind, s.status, count(*) as c from public.invoice_sends s
        where s.created_at > now() - interval '7 days'
        group by s.kind, s.status
      ) x), '[]'::jsonb),
    'manager_emails', (select count(*) from public.manager_emails e where e.created_at > now() - interval '7 days'),
    'subscription_notices', (select count(*) from public.subscription_notices n where n.claimed_at > now() - interval '7 days'),
    'team_invites', (select count(*) from private.team_invite_sends t where t.sent_at > now() - interval '7 days'),
    'sign_in_links', (select count(*) from private.email_link_sends l where l.sent_at > now() - interval '7 days'),
    'closure_notices', (select count(*) from private.company_closure_notices c where c.sent_at > now() - interval '7 days')
  );

  v_webhooks := jsonb_build_object(
    'outcomes', coalesce((
      select jsonb_object_agg(x.outcome, x.c) from (
        select w.outcome, count(*) as c from private.subscription_webhook_events w
        where w.received_at > now() - interval '7 days' group by w.outcome
      ) x), '{}'::jsonb),
    'payments_to_review', (select count(*) from private.subscription_payments_to_review)
  );

  v_lira := jsonb_build_object(
    'days', coalesce((
      select jsonb_agg(jsonb_build_object(
          'day', x.day, 'manager', x.manager, 'supervisor', x.supervisor, 'worker', x.worker,
          'failed', x.failed, 'input_tokens', x.input_tokens, 'output_tokens', x.output_tokens)
        order by x.day desc)
      from (
        select (q.created_at at time zone 'Africa/Lagos')::date as day,
          count(*) filter (where q.audience = 'manager') as manager,
          count(*) filter (where q.audience = 'supervisor') as supervisor,
          count(*) filter (where q.audience = 'worker') as worker,
          count(*) filter (where q.status = 'failed') as failed,
          coalesce(sum(q.input_tokens), 0) as input_tokens,
          coalesce(sum(q.output_tokens), 0) as output_tokens
        from public.lira_usage q
        where q.created_at >= (v_today - 13)::timestamp at time zone 'Africa/Lagos'
        group by 1
      ) x), '[]'::jsonb),
    'month_questions', (
      select count(*) from public.lira_usage q
      where q.created_at >= v_month::timestamp at time zone 'Africa/Lagos'),
    'month_input_tokens', (
      select coalesce(sum(q.input_tokens), 0) from public.lira_usage q
      where q.created_at >= v_month::timestamp at time zone 'Africa/Lagos'),
    'month_output_tokens', (
      select coalesce(sum(q.output_tokens), 0) from public.lira_usage q
      where q.created_at >= v_month::timestamp at time zone 'Africa/Lagos'),
    'companies_near_allowance', (
      select count(*) from (
        select distinct q.organisation_id from public.lira_usage q
        where q.created_at >= v_month::timestamp at time zone 'Africa/Lagos' and q.audience <> 'worker'
      ) c
      cross join lateral private.subscription_lira_allowance(c.organisation_id) a
      where a.allowance > 0 and a.used * 10 >= a.allowance * 8)
  );

  v_data := jsonb_build_object(
    'open', (select count(*) from public.worker_data_requests r where r.status = 'open'),
    'oldest_open_at', (select min(r.requested_at) from public.worker_data_requests r where r.status = 'open'),
    'open_over_30_days', (select count(*) from public.worker_data_requests r
                          where r.status = 'open' and r.requested_at < now() - interval '30 days')
  );

  v_closures := jsonb_build_object(
    'closing', (select count(*) from public.company_closures c where c.cancelled_at is null),
    'deletions_due', (select count(*) from public.company_closures c
                      where c.cancelled_at is null and c.deletion_due_on <= v_today),
    'deleted_30_days', (select count(*) from private.company_deletions d where d.deleted_at > now() - interval '30 days'),
    'companies', coalesce((
      select jsonb_agg(jsonb_build_object('name', x.name, 'closed_on', x.closed_on,
          'deletion_due_on', x.deletion_due_on, 'banned', x.banned) order by x.deletion_due_on, x.name)
      from (
        select o.name, c.closed_on, c.deletion_due_on, c.reason = 'banned' as banned
        from public.company_closures c
        join public.organisations o on o.id = c.organisation_id
        where c.cancelled_at is null
        order by c.deletion_due_on, o.name
        limit 50
      ) x), '[]'::jsonb)
  );

  return jsonb_build_object(
    'today', v_today,
    'now', now(),
    'jobs', v_jobs,
    'emails', v_emails,
    'webhooks', v_webhooks,
    'lira', v_lira,
    'data_requests', v_data,
    'closures', v_closures,
    'maintenance', (select to_jsonb(s) from private.platform_maintenance_state() s),
    'features_paused', (
      select count(*) from (
        select distinct on (k.feature, k.subject_organisation_id) k.killed
        from private.platform_feature_kills k
        order by k.feature, k.subject_organisation_id, k.set_at desc, k.id desc
      ) x where x.killed),
    'announcements_live', (
      select count(*) from private.platform_announcements a
      where a.withdrawn_at is null and a.starts_at <= now() and a.ends_at > now())
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 8. Grants and invoker wrappers
-- ---------------------------------------------------------------------------------------------

revoke all on function private.platform_admin_announcement_post(text, text, text, text, uuid[], timestamptz, timestamptz) from public, anon;
revoke all on function private.platform_admin_announcement_withdraw(uuid) from public, anon;
revoke all on function private.platform_admin_announcements_list() from public, anon;
revoke all on function private.my_announcements() from public, anon;
revoke all on function private.platform_admin_set_feature(uuid, text, boolean, text) from public, anon;
revoke all on function private.platform_admin_feature_kills(uuid) from public, anon;
revoke all on function private.my_paused_features(uuid) from public, anon;
revoke all on function private.platform_maintenance_state() from public, anon, authenticated;
revoke all on function private.platform_admin_set_maintenance(boolean, text, timestamptz) from public, anon;
revoke all on function private.platform_admin_maintenance_history() from public, anon;
revoke all on function private.platform_admin_customers_export_begin(jsonb) from public, anon;
revoke all on function private.platform_admin_system_health() from public, anon;

grant execute on function private.platform_admin_announcement_post(text, text, text, text, uuid[], timestamptz, timestamptz) to authenticated;
grant execute on function private.platform_admin_announcement_withdraw(uuid) to authenticated;
grant execute on function private.platform_admin_announcements_list() to authenticated;
grant execute on function private.my_announcements() to authenticated;
grant execute on function private.platform_admin_set_feature(uuid, text, boolean, text) to authenticated;
grant execute on function private.platform_admin_feature_kills(uuid) to authenticated;
grant execute on function private.my_paused_features(uuid) to authenticated;
grant execute on function private.platform_maintenance_state() to service_role;
grant execute on function private.platform_admin_set_maintenance(boolean, text, timestamptz) to authenticated;
grant execute on function private.platform_admin_maintenance_history() to authenticated;
grant execute on function private.platform_admin_customers_export_begin(jsonb) to authenticated;
grant execute on function private.platform_admin_system_health() to authenticated;

create function public.platform_job_run_start(p_job text)
returns uuid
language sql volatile security invoker set search_path = ''
as $$ select private.platform_job_run_start(p_job) $$;

create function public.platform_job_run_finish(p_id uuid, p_ok boolean, p_http_status integer, p_summary jsonb)
returns void
language sql volatile security invoker set search_path = ''
as $$ select private.platform_job_run_finish(p_id, p_ok, p_http_status, p_summary) $$;

create function public.platform_admin_announcement_post(
  p_title text,
  p_body text,
  p_level text,
  p_audience text,
  p_organisation_ids uuid[] default null,
  p_starts_at timestamptz default null,
  p_ends_at timestamptz default null
)
returns uuid
language sql volatile security invoker set search_path = ''
as $$
  select private.platform_admin_announcement_post(p_title, p_body, p_level, p_audience,
    p_organisation_ids, p_starts_at, p_ends_at)
$$;

create function public.platform_admin_announcement_withdraw(p_id uuid)
returns void
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_announcement_withdraw(p_id) $$;

create function public.platform_admin_announcements_list()
returns table (
  id uuid, title text, body text, level text, audience text, companies jsonb,
  starts_at timestamptz, ends_at timestamptz, created_by_email text, created_at timestamptz,
  withdrawn_at timestamptz, withdrawn_by_email text, state text
)
language sql stable security invoker set search_path = ''
as $$ select * from private.platform_admin_announcements_list() $$;

create function public.my_announcements()
returns table (id uuid, title text, body text, level text, starts_at timestamptz, ends_at timestamptz)
language sql stable security invoker set search_path = ''
as $$ select * from private.my_announcements() $$;

create function public.platform_admin_set_feature(
  p_organisation_id uuid,
  p_feature text,
  p_killed boolean,
  p_reason text
)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_set_feature(p_organisation_id, p_feature, p_killed, p_reason) $$;

create function public.platform_admin_feature_kills(p_organisation_id uuid default null)
returns table (
  feature text, paused boolean, paused_for_all boolean, set_at timestamptz, reason text,
  set_by_email text
)
language sql stable security invoker set search_path = ''
as $$ select * from private.platform_admin_feature_kills(p_organisation_id) $$;

create function public.my_paused_features(p_organisation_id uuid)
returns text[]
language sql stable security invoker set search_path = ''
as $$ select private.my_paused_features(p_organisation_id) $$;

create function public.platform_maintenance_state()
returns table (active boolean, message text, ends_at timestamptz)
language sql stable security invoker set search_path = ''
as $$ select * from private.platform_maintenance_state() $$;

create function public.platform_admin_set_maintenance(p_active boolean, p_message text default null, p_ends_at timestamptz default null)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_set_maintenance(p_active, p_message, p_ends_at) $$;

create function public.platform_admin_maintenance_history()
returns table (active boolean, message text, ends_at timestamptz, set_by_email text, set_at timestamptz)
language sql stable security invoker set search_path = ''
as $$ select * from private.platform_admin_maintenance_history() $$;

create function public.platform_admin_customers_export_begin(p_filters jsonb default '{}'::jsonb)
returns void
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_customers_export_begin(p_filters) $$;

create function public.platform_admin_system_health()
returns jsonb
language sql stable security invoker set search_path = ''
as $$ select private.platform_admin_system_health() $$;

revoke all on function public.platform_job_run_start(text) from public, anon, authenticated;
revoke all on function public.platform_job_run_finish(uuid, boolean, integer, jsonb) from public, anon, authenticated;
revoke all on function public.platform_admin_announcement_post(text, text, text, text, uuid[], timestamptz, timestamptz) from public, anon;
revoke all on function public.platform_admin_announcement_withdraw(uuid) from public, anon;
revoke all on function public.platform_admin_announcements_list() from public, anon;
revoke all on function public.my_announcements() from public, anon;
revoke all on function public.platform_admin_set_feature(uuid, text, boolean, text) from public, anon;
revoke all on function public.platform_admin_feature_kills(uuid) from public, anon;
revoke all on function public.my_paused_features(uuid) from public, anon;
revoke all on function public.platform_maintenance_state() from public, anon, authenticated;
revoke all on function public.platform_admin_set_maintenance(boolean, text, timestamptz) from public, anon;
revoke all on function public.platform_admin_maintenance_history() from public, anon;
revoke all on function public.platform_admin_customers_export_begin(jsonb) from public, anon;
revoke all on function public.platform_admin_system_health() from public, anon;

grant execute on function public.platform_job_run_start(text) to service_role;
grant execute on function public.platform_job_run_finish(uuid, boolean, integer, jsonb) to service_role;
grant execute on function public.platform_admin_announcement_post(text, text, text, text, uuid[], timestamptz, timestamptz) to authenticated;
grant execute on function public.platform_admin_announcement_withdraw(uuid) to authenticated;
grant execute on function public.platform_admin_announcements_list() to authenticated;
grant execute on function public.my_announcements() to authenticated;
grant execute on function public.platform_admin_set_feature(uuid, text, boolean, text) to authenticated;
grant execute on function public.platform_admin_feature_kills(uuid) to authenticated;
grant execute on function public.my_paused_features(uuid) to authenticated;
grant execute on function public.platform_maintenance_state() to service_role;
grant execute on function public.platform_admin_set_maintenance(boolean, text, timestamptz) to authenticated;
grant execute on function public.platform_admin_maintenance_history() to authenticated;
grant execute on function public.platform_admin_customers_export_begin(jsonb) to authenticated;
grant execute on function public.platform_admin_system_health() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 9. Review fixes (AP.4; docs/ADMIN_PORTAL.md "Review fixes (AP.4)")
-- ---------------------------------------------------------------------------------------------

-- Review M1: the contract welcome email goes to the client's contacts, so a company with client
-- emails paused, or suspended or banned, gets no contacts to welcome.
-- Restated from 20261119150000_posts_roster_requirements.sql; the only change is marked.
create or replace function private.contract_welcome_allowed(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_contact_ids uuid[]
)
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_sent integer;
  v_left integer;
begin
  if p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    return;
  end if;
  -- AP.4 review M1: paused by Metalira support, or the company held.
  if private.feature_killed(p_organisation_id, 'client_emails')
    or private.company_hold(p_organisation_id) is not null then
    return;
  end if;
  select coalesce(sum(
    case when (a.after ->> 'recipients') ~ '^[0-9]{1,4}$' then (a.after ->> 'recipients')::integer else 0 end
  ), 0)
  into v_sent
  from public.audit_log a
  where a.organisation_id = p_organisation_id
    and a.action = 'contract.welcome_sent'
    and a.at > now() - interval '24 hours';
  v_left := greatest(20 - v_sent, 0);
  if v_left = 0 then
    return;
  end if;
  return query
  select k.id
  from public.client_contacts k
  join public.contracts c on c.client_id = k.client_id and c.organisation_id = k.organisation_id
  where c.id = p_contract_id
    and k.organisation_id = p_organisation_id
    and k.status = 'active'
    and k.id = any (coalesce(p_contact_ids, '{}'))
    and not exists (
      select 1 from public.audit_log a
      where a.organisation_id = p_organisation_id
        and a.action = 'contract.welcome_sent'
        and a.at > now() - interval '24 hours'
        and (a.after -> 'contact_ids') ? k.id::text
    )
  order by array_position(p_contact_ids, k.id)
  limit v_left;
end;
$$;

-- Review L1: a receipt made while client emails are paused is recorded as not emailed ('off'),
-- as while read-only, so the daily job never sends it late (and never retries it for 14 days).
-- Restated from 20261213120000_admin_customer_actions.sql; the only change is marked.
create or replace function private.record_receipt_off_read_only(p_organisation_id uuid, p_receipt_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_client uuid;
  v_invoice uuid;
begin
  if private.subscription_status_of(p_organisation_id) is distinct from 'read_only'
    and private.company_hold(p_organisation_id) is null -- AP.3 (review H1: any hold)
    -- AP.4 review L1: client emails paused by Metalira support record the receipt as not emailed.
    and not private.feature_killed(p_organisation_id, 'client_emails')
  then
    return false;
  end if;
  -- Re-review L-C: the same lock every receipt send takes, so two runs record it once.
  perform pg_advisory_xact_lock(hashtextextended('receipt_send:' || p_receipt_id::text, 0));
  select r.client_id into v_client
  from public.receipts r
  where r.organisation_id = p_organisation_id and r.id = p_receipt_id;
  if v_client is null or exists (
    select 1 from public.receipt_cancellations c
    where c.organisation_id = p_organisation_id and c.receipt_id = p_receipt_id
  ) then
    return false;
  end if;
  select rl.invoice_id into v_invoice
  from public.receipt_lines rl
  where rl.organisation_id = p_organisation_id and rl.receipt_id = p_receipt_id
  order by rl.position
  limit 1;
  if v_invoice is null or exists (
    select 1 from public.invoice_sends s
    where s.organisation_id = p_organisation_id and s.receipt_id = p_receipt_id
      and s.status in ('sent', 'not_configured', 'off', 'pending')
  ) then
    return false;
  end if;
  perform set_config('metalira.receipt_send', p_receipt_id::text, true);
  insert into public.invoice_sends (
    organisation_id, invoice_id, client_id, kind, contact_ids, cc_invoice_email, recipients,
    status, sent_by
  ) values (
    p_organisation_id, v_invoice, v_client, 'receipt', '{}'::uuid[], false, 0, 'off', null
  );
  perform set_config('metalira.receipt_send', '', true);
  return true;
end;
$$;


-- Review L2: resending a self-onboarding invite makes a new link (token_hash): refused while
-- self-onboarding is paused.
create trigger onboarding_invites_feature_kill_resend before update of token_hash on public.onboarding_invites
  for each row
  when (old.token_hash is distinct from new.token_hash)
  execute function private.feature_kill_guard('self_onboarding');

-- The server's own check (secret key only) for the paused actions the database can't see from the
-- outside (the contract welcome after activation, the receipts job).
create function private.feature_paused_for(p_organisation_id uuid, p_feature text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_organisation_id is not null and private.feature_killed(p_organisation_id, p_feature)
$$;

revoke all on function private.feature_paused_for(uuid, text) from public, anon, authenticated;
grant execute on function private.feature_paused_for(uuid, text) to service_role;

create function public.feature_paused_for(p_organisation_id uuid, p_feature text)
returns boolean
language sql stable security invoker set search_path = ''
as $$ select private.feature_paused_for(p_organisation_id, p_feature) $$;

revoke all on function public.feature_paused_for(uuid, text) from public, anon, authenticated;
grant execute on function public.feature_paused_for(uuid, text) to service_role;
