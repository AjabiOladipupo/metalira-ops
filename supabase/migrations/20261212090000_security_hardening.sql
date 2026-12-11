-- Slice 9.0: Phase 9 security hardening, the whole-app review's fixes (docs/PHASE_9.md "What 9.0
-- built"). Earlier migrations are in production and are not edited; every change is here.
--
-- M3. A revoked session stops working at once: private.session_trusted() is false for a signed-in
--     request whose access token's session is no longer a row of auth.sessions
--     (private.session_live(), FP.3). Before, only the company bank account checked it, so a token
--     from a session signed out everywhere (the cancel link) read and wrote until it expired.
-- M2. Manager password sign-in has its own attempt counter: 10 failures for one email address in
--     15 minutes lock that address for 15 minutes, 30 failures from one address (x-real-ip) in 15
--     minutes refuse that address. Each attempt is reserved atomically before the password is
--     checked, so parallel attempts count too (re-review M-1). Only failures stay counted; a
--     success clears the email's count. Each company audits every lock; owners are emailed at most
--     once a login in 24 hours and 5 times a company a day (re-review L-1).
-- L1. Company settings (the 25 columns members may update over the Data API) are guarded by the
--     Settings area, like every other area table (CR.4): private.organisations_area_guard.
-- L4. The solo bank-change cancel link (FP.3) counts page views and cancels per address and per
--     link, like the project phase accept link (8.5).
-- L5. Members can no longer write the org-assets bucket directly: the logo is stored by the
--     server after checkLogo, so an SVG can't skip the check.
-- L6. Every append-only or history table that lacked one gets a statement-level no-truncate guard,
--     and the secret key's TRUNCATE privilege on them is revoked.
-- L7. Two private functions anon could execute no longer can.

-- ---------------------------------------------------------------------------------------------
-- 1. M3: a revoked session is not trusted
-- ---------------------------------------------------------------------------------------------

-- Restated from 20261118120000_owners.sql with one new branch: a signed-in request whose session
-- is gone (signed out everywhere, revoked, or a token with no session_id) is not trusted, so it
-- has no organisations, no roles and no own rows under every policy. Calls with no user (the
-- secret key, cron, migrations) are trusted as before; worker, crew and PIN logins sign in
-- through Supabase Auth (verifyOtp), so their tokens carry a live session_id like any other.
create or replace function private.session_trusted()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with t as (select auth.jwt() as jwt, auth.uid() as uid)
  select case
    when t.uid is null then true
    -- Slice 9.0 (security review M3): the access token's session must still exist.
    when not private.session_live() then false
    when (t.jwt -> 'app_metadata' ->> 'login') = 'worker' then true
    -- An email-link session: every amr method is one of these (the same list as
    -- EMAIL_LINK_METHODS in src/lib/auth/amr.ts). Anything else, unknown methods included,
    -- needs a trusted password.
    when jsonb_typeof(t.jwt -> 'amr') = 'array'
      and jsonb_array_length(t.jwt -> 'amr') > 0
      and not exists (
        select 1
        from jsonb_array_elements(t.jwt -> 'amr') e
        where coalesce(e ->> 'method', '') not in ('otp', 'magiclink', 'recovery', 'email/signup', 'invite')
      ) then true
    else coalesce((
      select private.password_trusted(u.raw_app_meta_data ->> 'password_set_at', u.email_confirmed_at)
      from auth.users u
      where u.id = t.uid
    ), false)
  end
  from t
$$;

revoke all on function private.session_trusted() from public, anon;
grant execute on function private.session_trusted() to authenticated, service_role;

-- session_trusted (a definer owned by the migration role) calls session_live, which was revoked
-- from authenticated; the call runs as the owner, so nothing else is granted.

-- ---------------------------------------------------------------------------------------------
-- 2. M2: manager password sign-in attempts
-- ---------------------------------------------------------------------------------------------

-- One row per password sign-in attempt under each key: 'email:<hash>' (the typed address) and
-- 'ip:<hash>' (the visitor's address as the platform gives it), tied by attempt_id. A row is
-- 'pending' from the moment the attempt is let through (before Supabase Auth checks the
-- password) and 'failed' once it fails; a success deletes the email key's rows and its own address
-- row. Pending rows count against the caps, so attempts sent in parallel can't all slip through
-- while the password checks run (re-review M-1). Keys are hashes the server computes; nothing
-- readable is stored. Server secret key only.
create table private.password_sign_in_attempts (
  id bigint generated always as identity primary key,
  attempt_id uuid not null,
  key text not null
    constraint password_sign_in_attempts_key check (key ~ '^(email|ip):[0-9a-f]{64}$'),
  outcome text not null default 'pending'
    constraint password_sign_in_attempts_outcome check (outcome in ('pending', 'failed')),
  at timestamptz not null default now()
);
create index password_sign_in_attempts_key_idx on private.password_sign_in_attempts (key, at);
create index password_sign_in_attempts_attempt_idx on private.password_sign_in_attempts (attempt_id);
-- The clean-up deletes by age alone (re-review L-4).
create index password_sign_in_attempts_at_idx on private.password_sign_in_attempts (at);
revoke all on table private.password_sign_in_attempts from public, anon, authenticated, service_role;

-- One row per lock of an email key: 15 minutes from the tenth failure. notified_at is set when the
-- audit rows are written and the owners to email are handed out, once.
create table private.password_sign_in_locks (
  id uuid primary key default gen_random_uuid(),
  key text not null
    constraint password_sign_in_locks_key check (key ~ '^email:[0-9a-f]{64}$'),
  locked_at timestamptz not null default now(),
  locked_until timestamptz not null,
  notified_at timestamptz
);
create index password_sign_in_locks_key_idx on private.password_sign_in_locks (key, locked_until);
create index password_sign_in_locks_until_idx on private.password_sign_in_locks (locked_until);
revoke all on table private.password_sign_in_locks from public, anon, authenticated, service_role;

-- The lock emails handed out (re-review L-1): at most one a login (email key) an owner in 24 hours,
-- and at most 5 a company a day. The audit row is written for every lock all the same.
create table private.password_lock_emails (
  id bigint generated always as identity primary key,
  key text not null
    constraint password_lock_emails_key check (key ~ '^email:[0-9a-f]{64}$'),
  organisation_id uuid not null,
  owner_user_id uuid not null,
  at timestamptz not null default now()
);
create index password_lock_emails_owner_idx
  on private.password_lock_emails (key, owner_user_id, at);
create index password_lock_emails_org_idx on private.password_lock_emails (organisation_id, at);
create index password_lock_emails_at_idx on private.password_lock_emails (at);
revoke all on table private.password_lock_emails from public, anon, authenticated, service_role;

create function private.password_sign_in_keys_ok(p_email_key text, p_ip_key text)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_email_key is null or p_email_key !~ '^email:[0-9a-f]{64}$'
    or p_ip_key is null or p_ip_key !~ '^ip:[0-9a-f]{64}$' then
    raise exception 'give an email key and an address key' using errcode = '22023';
  end if;
end;
$$;

revoke all on function private.password_sign_in_keys_ok(text, text) from public, anon, authenticated;

-- Starts one password sign-in, atomically (re-review M-1): with both keys locked, refuses (null)
-- when the email is locked, the email has 10 attempts pending or failed in the last 15 minutes, or
-- the address has 30; otherwise records one pending row under each key and returns the attempt's
-- id. Only then may the password go to Supabase Auth.
create function private.password_sign_in_begin(p_email_key text, p_ip_key text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_attempt uuid := gen_random_uuid();
begin
  perform private.password_sign_in_keys_ok(p_email_key, p_ip_key);
  -- Always the email key first, then the address key: no two callers wait on each other in turn.
  perform pg_advisory_xact_lock(hashtextextended('password_sign_in:' || p_email_key, 0));
  perform pg_advisory_xact_lock(hashtextextended('password_sign_in:' || p_ip_key, 0));
  delete from private.password_sign_in_attempts a where a.at < now() - interval '1 day';
  delete from private.password_sign_in_locks l where l.locked_until < now() - interval '30 days';
  delete from private.password_lock_emails e where e.at < now() - interval '2 days';
  if exists (
    select 1 from private.password_sign_in_locks l
    where l.key = p_email_key and l.locked_until > now()
  ) then
    return null;
  end if;
  if (
    select count(*) from private.password_sign_in_attempts a
    where a.key = p_email_key and a.at > now() - interval '15 minutes'
  ) >= 10 then
    return null;
  end if;
  if (
    select count(*) from private.password_sign_in_attempts a
    where a.key = p_ip_key and a.at > now() - interval '15 minutes'
  ) >= 30 then
    return null;
  end if;
  insert into private.password_sign_in_attempts (attempt_id, key)
  values (v_attempt, p_email_key), (v_attempt, p_ip_key);
  return v_attempt;
end;
$$;

-- The attempt failed: its rows stay as failures. On the tenth failure for the email key in 15
-- minutes (and no lock standing), locks it for 15 minutes and returns the lock's id, once.
create function private.password_sign_in_failed(p_attempt_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_lock uuid;
begin
  select a.key into v_email
  from private.password_sign_in_attempts a
  where a.attempt_id = p_attempt_id and a.key like 'email:%';
  if v_email is null then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('password_sign_in:' || v_email, 0));
  update private.password_sign_in_attempts a set outcome = 'failed'
  where a.attempt_id = p_attempt_id;
  if exists (
    select 1 from private.password_sign_in_locks l
    where l.key = v_email and l.locked_until > now()
  ) then
    return null;
  end if;
  if (
    select count(*) from private.password_sign_in_attempts a
    where a.key = v_email and a.outcome = 'failed' and a.at > now() - interval '15 minutes'
  ) >= 10 then
    insert into private.password_sign_in_locks (key, locked_until)
    values (v_email, now() + interval '15 minutes')
    returning id into v_lock;
  end if;
  return v_lock;
end;
$$;

-- The attempt succeeded: the email key's rows go (its failures are cleared), and so does this
-- attempt's own address row. The address's earlier failures stay: one known password must not
-- reset a guesser's count.
create function private.password_sign_in_succeeded(p_attempt_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_email text;
begin
  select a.key into v_email
  from private.password_sign_in_attempts a
  where a.attempt_id = p_attempt_id and a.key like 'email:%';
  if v_email is null then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('password_sign_in:' || v_email, 0));
  delete from private.password_sign_in_attempts a
  where a.key = v_email or a.attempt_id = p_attempt_id;
end;
$$;

-- For a new lock, once: an audit row in each company the login belongs to
-- (identity.password_sign_in_locked, no address and no email), and the owners to email, at most
-- one email a login an owner in 24 hours and 5 a company a day (re-review L-1). The email must hash
-- to the lock's key, so this never looks up an address it wasn't given by a failing sign-in.
-- Returns nothing for an address with no account, or a second time.
create function private.password_sign_in_lock_notice(p_lock_id uuid, p_email text)
returns table (organisation_id uuid, organisation_name text, owner_user_id uuid, locked_until timestamptz)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_lock private.password_sign_in_locks%rowtype;
  v_user uuid;
  v_org record;
  v_owner uuid;
begin
  select * into v_lock from private.password_sign_in_locks l where l.id = p_lock_id for update;
  if not found or v_lock.notified_at is not null then
    return;
  end if;
  if v_lock.key <> 'email:' || encode(
    sha256(convert_to('password-sign-in:email:' || lower(btrim(coalesce(p_email, ''))), 'UTF8')),
    'hex'
  ) then
    raise exception 'the email does not match the lock' using errcode = '22023';
  end if;
  update private.password_sign_in_locks l set notified_at = now() where l.id = p_lock_id;
  select u.id into v_user
  from auth.users u
  where lower(u.email) = lower(btrim(p_email))
  limit 1;
  if v_user is null then
    return;
  end if;
  for v_org in
    select distinct m.organisation_id as id, o.name
    from public.memberships m
    join public.organisations o on o.id = m.organisation_id
    where m.user_id = v_user
    order by 1
  loop
    insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after, channel)
    values (
      v_org.id, null, 'identity.password_sign_in_locked', 'profiles', v_user,
      jsonb_build_object(
        'failures', 10, 'window_minutes', 15, 'locked_until', v_lock.locked_until,
        'lock_id', v_lock.id
      ),
      'system'
    );
    perform pg_advisory_xact_lock(hashtextextended('password_lock_emails:' || v_org.id::text, 0));
    for v_owner in
      select m.user_id
      from public.memberships m
      where m.organisation_id = v_org.id
        and m.packs @> array['owner']::public.membership_role[]
      order by m.user_id
    loop
      exit when (
        select count(*) from private.password_lock_emails e
        where e.organisation_id = v_org.id and e.at > now() - interval '1 day'
      ) >= 5;
      continue when exists (
        select 1 from private.password_lock_emails e
        where e.key = v_lock.key and e.owner_user_id = v_owner
          and e.at > now() - interval '24 hours'
      );
      insert into private.password_lock_emails (key, organisation_id, owner_user_id)
      values (v_lock.key, v_org.id, v_owner);
      organisation_id := v_org.id;
      organisation_name := v_org.name;
      owner_user_id := v_owner;
      locked_until := v_lock.locked_until;
      return next;
    end loop;
  end loop;
end;
$$;

revoke all on function private.password_sign_in_begin(text, text) from public, anon, authenticated;
revoke all on function private.password_sign_in_failed(uuid) from public, anon, authenticated;
revoke all on function private.password_sign_in_succeeded(uuid) from public, anon, authenticated;
revoke all on function private.password_sign_in_lock_notice(uuid, text) from public, anon, authenticated;
grant execute on function private.password_sign_in_begin(text, text) to service_role;
grant execute on function private.password_sign_in_failed(uuid) to service_role;
grant execute on function private.password_sign_in_succeeded(uuid) to service_role;
grant execute on function private.password_sign_in_lock_notice(uuid, text) to service_role;

-- The Data API wrappers (server secret key only).
create function public.password_sign_in_begin(p_email_key text, p_ip_key text)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.password_sign_in_begin(p_email_key, p_ip_key)
$$;

create function public.password_sign_in_failed(p_attempt_id uuid)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.password_sign_in_failed(p_attempt_id)
$$;

create function public.password_sign_in_succeeded(p_attempt_id uuid)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.password_sign_in_succeeded(p_attempt_id)
$$;

create function public.password_sign_in_lock_notice(p_lock_id uuid, p_email text)
returns table (organisation_id uuid, organisation_name text, owner_user_id uuid, locked_until timestamptz)
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.password_sign_in_lock_notice(p_lock_id, p_email)
$$;

revoke all on function public.password_sign_in_begin(text, text) from public, anon, authenticated;
revoke all on function public.password_sign_in_failed(uuid) from public, anon, authenticated;
revoke all on function public.password_sign_in_succeeded(uuid) from public, anon, authenticated;
revoke all on function public.password_sign_in_lock_notice(uuid, text) from public, anon, authenticated;
grant execute on function public.password_sign_in_begin(text, text) to service_role;
grant execute on function public.password_sign_in_failed(uuid) to service_role;
grant execute on function public.password_sign_in_succeeded(uuid) to service_role;
grant execute on function public.password_sign_in_lock_notice(uuid, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. L1: company settings follow the Settings area
-- ---------------------------------------------------------------------------------------------

-- The columns members may update over the Data API (owners and the admin pack, organisations_update
-- policy), as a JSON object of the row. tests/rls/security-hardening.test.ts checks this list
-- equals the columns granted to authenticated, so a new grant can't skip the guard.
create function private.organisations_member_columns(p_row jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(k, p_row -> k), '{}'::jsonb)
  from unnest(array[
    'address', 'auto_email_receipts', 'head_office_state', 'hourly_rate_divisor_days', 'industry',
    'invoice_email', 'invoice_number_start', 'late_grace_minutes', 'legal_name', 'logo_path',
    'name', 'no_show_after_minutes', 'pay_cycle_start_day', 'pay_day', 'payment_terms_days',
    'phone', 'rc_number', 'setup_step', 'standard_shift_minutes', 'timezone', 'tin',
    'trading_name', 'vat_registered', 'vat_registered_from', 'work_days_per_week'
  ]) as k
$$;

revoke all on function private.organisations_member_columns(jsonb) from public, anon, authenticated;

-- The organisations row is the company itself (no organisation_id column), so it gets its own
-- guard in the CR.4 pattern rather than a private.area_tables row: a signed-in member whose custom
-- role hides Settings in that company can't change any of the member columns, by any path.
-- Definer functions that write other columns (the Lira switch, modules, the working week, the
-- remittance days, the plan) keep their own role and area checks. Requests with no signed-in user
-- pass, as in private.area_write_guard.
create function private.organisations_area_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := coalesce(private.session_uid(), auth.uid());
  v_hit uuid;
begin
  if v_uid is null then
    return null;
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.user_id = v_uid and m.custom_role_id is not null
  ) then
    return null;
  end if;
  select n.id into v_hit
  from new_rows n
  join old_rows o on o.id = n.id
  join public.memberships m on m.organisation_id = n.id and m.user_id = v_uid
  join public.custom_roles c on c.organisation_id = m.organisation_id and c.id = m.custom_role_id
  where not (c.areas && array['settings'])
    and private.organisations_member_columns(to_jsonb(n))
      is distinct from private.organisations_member_columns(to_jsonb(o))
  limit 1;
  if v_hit is not null then
    raise exception 'This part of the app is hidden for your role (settings). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
  return null;
end;
$$;

revoke all on function private.organisations_area_guard() from public, anon, authenticated;

create trigger organisations_area_upd after update on public.organisations
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.organisations_area_guard();
alter table public.organisations enable always trigger organisations_area_upd;

-- ---------------------------------------------------------------------------------------------
-- 4. L4: limits on the solo bank-change cancel link
-- ---------------------------------------------------------------------------------------------

-- As private.project_review_link_attempts (8.5): page views from one address (60 an hour), cancels
-- by one link (10 an hour) and from one address (30 an hour). Keys are hashes made by the server.
create table private.solo_cancel_link_attempts (
  id bigint generated always as identity primary key,
  key text not null constraint solo_cancel_link_attempts_key_length check (char_length(key) between 8 and 200),
  at timestamptz not null default now()
);
create index solo_cancel_link_attempts_key_idx on private.solo_cancel_link_attempts (key, at);
-- The clean-up deletes by age alone (re-review L-4).
create index solo_cancel_link_attempts_at_idx on private.solo_cancel_link_attempts (at);
revoke all on table private.solo_cancel_link_attempts from public, anon, authenticated, service_role;

create function private.solo_cancel_link_attempt_allowed(p_keys text[])
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  k text;
  v_cap integer;
begin
  if p_keys is null or cardinality(p_keys) = 0 or cardinality(p_keys) > 4 then
    raise exception 'give one to four keys' using errcode = '22023';
  end if;
  foreach k in array p_keys loop
    perform pg_advisory_xact_lock(hashtextextended('solo_cancel_link_attempt:' || k, 0));
  end loop;
  foreach k in array p_keys loop
    v_cap := case split_part(k, ':', 1) when 'view' then 60 when 'ip' then 30 else 10 end;
    if (
      select count(*) from private.solo_cancel_link_attempts a
      where a.key = k and a.at > now() - interval '1 hour'
    ) >= v_cap then
      return false;
    end if;
  end loop;
  insert into private.solo_cancel_link_attempts (key) select unnest(p_keys);
  delete from private.solo_cancel_link_attempts a where a.at < now() - interval '1 day';
  return true;
end;
$$;

revoke all on function private.solo_cancel_link_attempt_allowed(text[]) from public, anon, authenticated;
grant execute on function private.solo_cancel_link_attempt_allowed(text[]) to service_role;

create function public.solo_cancel_link_attempt_allowed(p_keys text[])
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.solo_cancel_link_attempt_allowed(p_keys)
$$;

revoke all on function public.solo_cancel_link_attempt_allowed(text[]) from public, anon, authenticated;
grant execute on function public.solo_cancel_link_attempt_allowed(text[]) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 5. L5: the logo is stored by the server only
-- ---------------------------------------------------------------------------------------------

-- Members read their company's logo and may remove it; only the server (secret key, after
-- checkLogo in uploadLogoSpec) writes it. The bucket's own size and type limits stay.
drop policy org_assets_insert on storage.objects;
drop policy org_assets_update on storage.objects;

-- ---------------------------------------------------------------------------------------------
-- 6. L6: no truncate on append-only and history tables
-- ---------------------------------------------------------------------------------------------

create function private.append_only_no_truncate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is kept as history: rows are never removed, so it can''t be truncated.',
    tg_table_name
    using errcode = 'MLTRN';
end;
$$;

revoke all on function private.append_only_no_truncate() from public, anon, authenticated;

-- Tables whose rows are never deleted (their guard refuses every delete) or that hold dated
-- versions or decisions kept as history, and had no truncate guard (listed in docs/PHASE_9.md).
do $$
declare
  t text;
begin
  foreach t in array array[
    'bank_detail_changes', 'certificate_files', 'certificate_reminders', 'certificate_types',
    'contract_changes', 'contract_documents', 'inbox_items', 'incident_kinds', 'incident_notes',
    'incident_photos', 'incidents', 'offboarding_policies', 'patrol_schedules', 'posts',
    'probation_decisions', 'probation_policies', 'rate_card_lines', 'rate_cards',
    'roster_requirements', 'rotation_patterns', 'shift_assignments', 'shifts',
    'staff_id_corrections', 'worker_certificates', 'worker_change_requests', 'worker_consents',
    'worker_offboardings', 'worker_probations', 'worker_rotations'
  ] loop
    if exists (
      select 1 from pg_trigger g
      where g.tgrelid = format('public.%I', t)::regclass and g.tgtype & 32 = 32
        and not g.tgisinternal
    ) then
      raise exception 'public.% already has a truncate guard', t;
    end if;
    execute format(
      'create trigger %I before truncate on public.%I '
      'for each statement execute function private.append_only_no_truncate()',
      t || '_no_truncate', t);
    execute format('alter table public.%I enable always trigger %I', t, t || '_no_truncate');
    execute format('revoke truncate on table public.%I from public, anon, authenticated, service_role', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. L7: private functions anon could execute
-- ---------------------------------------------------------------------------------------------

-- A trigger function needs no EXECUTE to fire.
revoke all on function private.role_grant_notices_guard() from public, anon;
-- tax_rules_valid (a check on tax_rule_sets) calls it, as tax_rules_base_valid's grants.
revoke all on function private.tax_adviser_valid(jsonb) from public, anon;
grant execute on function private.tax_adviser_valid(jsonb) to authenticated, service_role;
