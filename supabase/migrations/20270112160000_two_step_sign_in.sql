-- Phase 12 wave 2, slice 2.6a: two-step sign-in for managers (docs/PHASE_12_WAVE_2.md "2.6a").
--
-- After the password (or Google, or an emailed link) a manager who switched it on types a 6-digit code
-- from an app on their phone. Supabase Auth keeps the devices and checks the codes; this app never sees or
-- keeps either.
--
-- 1. Nothing changes for a login that hasn't switched it on, and nobody has on release: "on" is a row in
--    private.two_step_logins, written only by the person, and never the mere presence of a device (the
--    admin portal's logins have one).
-- 2. private.session_trusted() is what every access rule reads. Its body moves whole into
--    private.session_signed_in() (copied from the definition in force, so every line of 9.0, AP.3 and GS.1
--    stays), and session_trusted() is that, then private.two_step_passed().
-- 3. An owner may require it for people who see pay, or for every manager: public.two_step_rules, dated.
--    Each person has 14 days.
-- 4. A lost phone: an owner resets it (a super admin for anyone but an owner). Someone nobody in the
--    company can help, or who manages another company too, goes through Metalira support: confirmed from
--    their email, 3 days' wait, cancelled by a link or by signing in with a code.
-- 5. 5 wrong codes in 15 minutes lock the code step for 15 minutes: AP.1's counter, each try counted before
--    the code is checked, so tries sent together count too.
--
-- The way back out is supabase/take-out/two-step-sign-in.sql (docs/OPERATIONS.md "Two-step sign-in").
--
-- Refusals: MLTW0 through Lira; MLTW1 not a manager's own full sign-in; MLTW2 a code first; MLTW3 no
-- device; MLTW4 the company requires it; MLTW5 only an owner sets the rule; MLTW6 have it on yourself
-- first; MLTW7 who may reset whom; MLTW8 never one's own; MLTW9 Metalira support must do it; MLTWA nothing
-- to reset; MLTWB 3 resets a day; MLTWC a link that can't be used; MLTWD someone in the company can do it;
-- MLTWE history kept as written.

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

-- Who switched it on. One row a login; no row, no change for them.
create table private.two_step_logins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  turned_on_at timestamptz not null default clock_timestamp()
);
alter table private.two_step_logins enable row level security;
revoke all on table private.two_step_logins from public, anon, authenticated, service_role;
comment on table private.two_step_logins is
  'Slice 2.6a: logins with two-step sign-in on. It counts only while the login also has a finished phone app (auth.mfa_factors), so a half-finished one never blocks.';

-- Every time somebody's two-step sign-in was reset. Kept after the login or the company goes.
create table private.two_step_resets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  kind text not null check (kind in ('company', 'support', 'database')),
  subject_organisation_id uuid,
  reset_by uuid,
  reason text not null check (char_length(reason) between 3 and 500),
  created_at timestamptz not null default clock_timestamp()
);
create index two_step_resets_user_idx on private.two_step_resets (user_id, created_at desc);
alter table private.two_step_resets enable row level security;
revoke all on table private.two_step_resets from public, anon, authenticated, service_role;

-- Resets Metalira support started (decision 8). Forward only; the links' hashes are made on the server.
create table private.two_step_support_resets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  subject_organisation_id uuid not null,
  started_by uuid not null,
  reason text not null,
  started_at timestamptz not null default clock_timestamp(),
  confirm_hash bytea check (octet_length(confirm_hash) = 32),
  confirm_by timestamptz,
  confirmed_at timestamptz,
  due_at timestamptz,
  cancel_hash bytea check (octet_length(cancel_hash) = 32),
  cancelled_at timestamptz,
  cancelled_how text check (cancelled_how in ('link', 'code', 'replaced', 'reset')),
  applied_at timestamptz,
  constraint two_step_support_resets_confirmed check (
    (confirmed_at is null) = (due_at is null) and (confirmed_at is null) = (cancel_hash is null)
  ),
  constraint two_step_support_resets_ended check (
    (cancelled_at is null) = (cancelled_how is null) and num_nonnulls(cancelled_at, applied_at) <= 1
    and (applied_at is null or (confirmed_at is not null and applied_at >= due_at))
  )
);
create unique index two_step_support_resets_open_key on private.two_step_support_resets (user_id)
  where cancelled_at is null and applied_at is null;
alter table private.two_step_support_resets enable row level security;
revoke all on table private.two_step_support_resets from public, anon, authenticated, service_role;

create function private.two_step_history_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and tg_table_name = 'two_step_support_resets' then
    -- A step is recorded once; who, why and when it started never change.
    if (new.id, new.user_id, new.subject_organisation_id, new.started_by, new.reason, new.started_at)
         is not distinct from
       (old.id, old.user_id, old.subject_organisation_id, old.started_by, old.reason, old.started_at)
      and old.cancelled_at is null and old.applied_at is null
      and (old.confirm_hash is null or new.confirm_hash = old.confirm_hash)
      and (old.confirmed_at is null or
        (new.confirmed_at, new.due_at, new.cancel_hash) = (old.confirmed_at, old.due_at, old.cancel_hash))
    then
      return new;
    end if;
  end if;
  raise exception 'Two-step sign-in''s history is kept as it was written.' using errcode = 'MLTWE';
end;
$$;
revoke all on function private.two_step_history_guard() from public, anon, authenticated;

create trigger two_step_resets_guard before update or delete on private.two_step_resets
  for each row execute function private.two_step_history_guard();
create trigger two_step_resets_no_truncate before truncate on private.two_step_resets
  for each statement execute function private.append_only_no_truncate();
create trigger two_step_support_resets_guard before update or delete on private.two_step_support_resets
  for each row execute function private.two_step_history_guard();
create trigger two_step_support_resets_no_truncate before truncate on private.two_step_support_resets
  for each statement execute function private.append_only_no_truncate();

-- Who must have it, from when. The newest row of a company counts.
create table public.two_step_rules (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  seq bigint generated always as identity,
  -- 'pay': owners, super admins, HR and Finance (a custom role holding one of those counts).
  who text not null constraint two_step_rules_who check (who in ('nobody', 'pay', 'everyone')),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint two_step_rules_organisation_id_id_key unique (organisation_id, id)
);
create index two_step_rules_organisation_idx on public.two_step_rules (organisation_id, seq desc);
comment on table public.two_step_rules is
  'Slice 2.6a: which managers must use two-step sign-in, each row from its own date. Insert-only; written only by set_two_step_rule (owners). People have 14 days.';

create function private.two_step_rules_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'What an owner required before is kept. Choose again instead.' using errcode = 'MLTWE';
end;
$$;
revoke all on function private.two_step_rules_guard() from public, anon, authenticated;

create trigger two_step_rules_keep before update on public.two_step_rules
  for each row execute function private.two_step_rules_guard();
create trigger two_step_rules_guard before delete on public.two_step_rules
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.two_step_rules_guard();
create trigger two_step_rules_no_truncate before truncate on public.two_step_rules
  for each statement execute function private.append_only_no_truncate();
create trigger two_step_rules_audit after insert or update or delete on public.two_step_rules
  for each row when (not private.deleting_company()) execute function private.audit_row_change();
alter table public.two_step_rules enable always trigger two_step_rules_keep;
alter table public.two_step_rules enable always trigger two_step_rules_guard;
alter table public.two_step_rules enable always trigger two_step_rules_no_truncate;

alter table public.two_step_rules enable row level security;
revoke all on table public.two_step_rules from public, anon, authenticated, service_role;
grant select on table public.two_step_rules to authenticated, service_role;
insert into private.area_tables (table_name, read_areas, write_areas) values ('two_step_rules', '{settings}', '{settings}');
create policy two_step_rules_select on public.two_step_rules for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'admin'])));
create policy two_step_rules_area on public.two_step_rules as restrictive for select to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['settings'])));

insert into private.audit_rules (scope, name, areas, admin_reads, kind, background)
values
  ('part', 'two_step_rules', '{settings}', true, 'team', false),
  ('action', 'two_step.on', '{settings}', true, 'team', false),
  ('action', 'two_step.off', '{settings}', true, 'team', false),
  ('action', 'two_step.reset', '{settings}', true, 'team', false),
  ('action', 'two_step.locked', '{settings}', true, 'team', false),
  ('action', 'metalira_support.two_step_reset_started', '{settings}', true, 'support', false),
  ('action', 'metalira_support.two_step_reset_done', '{settings}', true, 'support', false);
insert into private.audit_database_events (name)
values ('two_step.on'), ('two_step.off'), ('two_step.reset'), ('two_step.locked'),
  ('metalira_support.two_step_reset_started'), ('metalira_support.two_step_reset_done');

-- ---------------------------------------------------------------------------------------------
-- 2. What the session check reads
-- ---------------------------------------------------------------------------------------------

-- The take-out script turns this to false: then nothing below asks for a code and the app stops too.
create function private.two_step_enforced()
returns boolean
language sql
immutable
set search_path = ''
as $$ select true $$;

-- On: switched on, and a finished phone app to answer with.
create function private.two_step_on(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.two_step_logins l where l.user_id = p_user_id)
    and exists (
      select 1 from auth.mfa_factors f
      where f.user_id = p_user_id and f.status = 'verified' and f.factor_type = 'totp'
    )
$$;

-- The date a login must have it from (the earliest over its companies, or in the one named), or null when
-- no rule covers it.
-- A rule counts from the first of the newest unbroken run of rows that cover the person, so widening "people
-- who see pay" to "every manager" gives nobody more time.
create function private.two_step_due_at(p_user_id uuid, p_organisation_id uuid default null)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select min(greatest(m.created_at, s.since) + interval '14 days')
  from public.memberships m
  cross join lateral (
    select case
      when m.packs && array['owner', 'super_admin', 'hr', 'finance']::public.membership_role[]
        then array['pay', 'everyone'] else array['everyone'] end as who
  ) c
  cross join lateral (
    select min(r.created_at) as since
    from public.two_step_rules r
    where r.organisation_id = m.organisation_id and r.who = any (c.who)
      and r.seq > coalesce((
        select max(n.seq) from public.two_step_rules n
        where n.organisation_id = m.organisation_id and not (n.who = any (c.who))
      ), 0)
  ) s
  where m.user_id = p_user_id and m.role not in ('worker', 'client_approver') and s.since is not null
    and (p_organisation_id is null or m.organisation_id = p_organisation_id)
$$;

-- True when this session owes no code: it passed one, or none is asked of the login. Staff ID and PIN
-- logins are never asked.
create function private.two_step_passed()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not private.two_step_enforced()
    or coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
    or coalesce(auth.jwt() -> 'app_metadata' ->> 'login', '') = 'worker'
    or not (
      private.two_step_on(auth.uid())
      or coalesce(private.two_step_due_at(auth.uid()) <= now(), false)
    )
$$;

revoke all on function private.two_step_enforced(), private.two_step_on(uuid), private.two_step_due_at(uuid, uuid),
  private.two_step_passed() from public, anon, authenticated, service_role;

-- session_signed_in(): the definition of session_trusted() in force, whole. One change: an emailed link
-- followed by a code is still an emailed-link session.
do $$
declare
  v_def text := pg_get_functiondef('private.session_trusted()'::regprocedure);
  v_name constant text := 'FUNCTION private.session_trusted()';
  v_methods constant text := $q$where coalesce(e ->> 'method', '') not in ('otp', 'magiclink', 'recovery', 'email/signup', 'invite')
      ) then true$q$;
  v_acl aclitem[];
begin
  if length(v_def) - length(replace(v_def, v_name, '')) <> length(v_name)
    or length(v_def) - length(replace(v_def, v_methods, '')) <> length(v_methods) then
    raise exception 'Expected private.session_trusted() as slices 9.0, AP.3 and GS.1 left it';
  end if;
  v_def := replace(v_def, v_name, 'FUNCTION private.session_signed_in()');
  v_def := replace(v_def, v_methods, $q$where coalesce(e ->> 'method', '') not in ('otp', 'magiclink', 'recovery', 'email/signup', 'invite', 'totp')
      )
      -- Slice 2.6a: a code beside the link; a code alone is no link.
      and exists (
        select 1
        from jsonb_array_elements(t.jwt -> 'amr') e
        where e ->> 'method' in ('otp', 'magiclink', 'recovery', 'email/signup', 'invite')
      ) then true$q$);
  execute v_def;
end;
$$;
revoke all on function private.session_signed_in() from public, anon, authenticated, service_role;
comment on function private.session_signed_in() is
  'Slice 2.6a: the sign-in counts, whatever two-step sign-in still asks: session_trusted() as it was before (9.0, AP.3, GS.1). Only the code step and the admin portal read it.';

create or replace function private.session_trusted()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  -- A live, not banned, trusted sign-in (9.0, AP.3, GS.1: every rule is in session_signed_in()), and the
  -- code when the login owes one (slice 2.6a).
  select case
    when auth.uid() is null then true
    when not private.session_signed_in() then false
    else private.two_step_passed()
  end
$$;

-- "Typed the password in the last 5 minutes" needs the code too: the same session, before and after it.
do $$
declare
  v_def text := pg_get_functiondef('private.fresh_password_sign_in(interval)'::regprocedure);
  v_line constant text := E'  if not private.session_live() then\n    return false;\n  end if;\n';
begin
  if length(v_def) - length(replace(v_def, v_line, '')) <> length(v_line) then
    raise exception 'Expected private.fresh_password_sign_in as FP.3 left it';
  end if;
  execute replace(v_def, v_line, v_line
    || E'  -- Slice 2.6a: and the code, for a login that owes one.\n'
    || E'  if not private.two_step_passed() then\n    return false;\n  end if;\n');
end;
$$;

-- The admin portal finds out who is at its door before its own code step, so it reads the sign-in alone.
-- private.platform_admin_role() still needs a password and a code on every request.
do $$
declare
  v_def text := pg_get_functiondef('private.platform_admin_role_unchecked()'::regprocedure);
  v_line constant text := 'and private.session_trusted()';
begin
  if length(v_def) - length(replace(v_def, v_line, '')) <> length(v_line) then
    raise exception 'Expected private.platform_admin_role_unchecked as AP.1 left it';
  end if;
  execute replace(v_def, v_line, 'and private.session_signed_in()');
end;
$$;

-- A reset closes the paths an owner walks alone (FP.3, 9.5, MC.3) for 14 days, as a password reset does.
do $$
declare
  v_def text := pg_get_functiondef('private.solo_recent_recovery(uuid)'::regprocedure);
  v_line constant text := E'  return exists (\n    select 1\n    from auth.mfa_amr_claims c\n';
begin
  if length(v_def) - length(replace(v_def, v_line, '')) <> length(v_line) then
    raise exception 'Expected private.solo_recent_recovery as FP.3 left it';
  end if;
  execute replace(v_def, v_line,
    E'  -- Slice 2.6a: two-step sign-in was reset.\n'
    || E'  if exists (\n    select 1 from private.two_step_resets r\n'
    || E'    where r.user_id = p_user_id and r.created_at > v_since\n  ) then\n    return true;\n  end if;\n' || v_line);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. One's own
-- ---------------------------------------------------------------------------------------------

create function private.two_step_no_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card() or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Two-step sign-in is never set through Lira.' using errcode = 'MLTW0';
  end if;
end;
$$;

-- The caller, once their sign-in counts and they aren't a staff ID and PIN login.
create function private.two_step_caller()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.two_step_no_lira();
  if auth.uid() is null or not private.session_signed_in()
    or private.platform_admin_is_worker_login(auth.uid()) then
    raise exception 'Sign in again first.' using errcode = 'MLTW1';
  end if;
  return auth.uid();
end;
$$;

create function private.two_step_is_admin(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.platform_admins a where a.user_id = p_user_id and a.removed_at is null)
$$;

-- A code typed in the last 5 minutes, in this session.
create function private.two_step_fresh_code()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2' and exists (
    select 1
    from jsonb_array_elements(
      case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end
    ) e
    where e ->> 'method' = 'totp' and jsonb_typeof(e -> 'timestamp') = 'number'
      and to_timestamp((e ->> 'timestamp')::double precision) >= clock_timestamp() - interval '5 minutes'
  )
$$;

-- One line in the change history of each company the login manages.
create function private.two_step_audit(p_user_id uuid, p_action text, p_actor uuid, p_reason text default null)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  select m.organisation_id, p_actor, p_action, 'memberships', m.id, null,
    jsonb_build_object('user_id', m.user_id), p_reason
  from public.memberships m
  where m.user_id = p_user_id and m.role not in ('worker', 'client_approver')
$$;

-- What the pages need to know about the signed-in person. Read before the code step, so it says nothing
-- about any company. No row: the sign-in itself doesn't count.
create function private.my_two_step()
returns table (
  is_on boolean, passed boolean, required boolean, due_at timestamptz, overdue boolean, sees_pay boolean,
  metalira_admin boolean, locked_until timestamptz, reset_due_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select private.two_step_on(u.uid), private.two_step_passed(), d.at is not null, d.at,
    coalesce(d.at <= now(), false),
    exists (
      select 1 from public.memberships m
      where m.user_id = u.uid
        and m.packs && array['owner', 'super_admin', 'hr', 'finance']::public.membership_role[]
    ),
    private.two_step_is_admin(u.uid),
    (select max(l.locked_until) from private.mfa_locks l where l.user_id = u.uid and l.locked_until > now()),
    (select r.due_at from private.two_step_support_resets r
      where r.user_id = u.uid and r.cancelled_at is null and r.applied_at is null)
  from (select auth.uid() as uid) u
  cross join lateral (select private.two_step_due_at(u.uid) as at) d
  where u.uid is not null and private.two_step_enforced() and private.session_signed_in()
    and not private.platform_admin_is_worker_login(u.uid)
$$;

-- Locks the code step when 5 tries failed in 15 minutes. True when it is locked.
create function private.two_step_lock_if_due(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.mfa_locked(p_user_id) then
    return true;
  end if;
  if (
    select count(*) from private.mfa_verification_failures f
    where f.user_id = p_user_id and f.source = 'app' and f.at > now() - interval '15 minutes'
  ) < 5 then
    return false;
  end if;
  insert into private.mfa_locks (user_id, source, locked_until)
  values (p_user_id, 'app', now() + interval '15 minutes');
  if private.two_step_is_admin(p_user_id) then
    insert into private.platform_admin_actions (actor_user_id, action, target_user_id, target, after, reason)
    values (null, 'mfa.locked', p_user_id, private.platform_admin_email(p_user_id),
      jsonb_build_object('source', 'app', 'minutes', 15), '5 wrong codes in 15 minutes');
  end if;
  return true;
end;
$$;

-- Counts a try before the code is looked at (9.0's rule: tries sent together count too). False: locked.
create function private.two_step_try_code()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.two_step_caller();
begin
  perform pg_advisory_xact_lock(hashtextextended('mfa_failures:' || v_uid::text, 0));
  if private.two_step_lock_if_due(v_uid) then
    return false;
  end if;
  delete from private.mfa_verification_failures f where f.at < now() - interval '1 day';
  insert into private.mfa_verification_failures (user_id, source) values (v_uid, 'app');
  return true;
end;
$$;

-- The code was wrong: true when that was the fifth.
create function private.two_step_code_wrong()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.two_step_caller();
begin
  perform pg_advisory_xact_lock(hashtextextended('mfa_failures:' || v_uid::text, 0));
  return private.two_step_lock_if_due(v_uid);
end;
$$;

-- The code was right (the session says so itself): the count starts again, and a reset support started is
-- not needed any more, so it stops.
create function private.two_step_code_right()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.two_step_caller();
begin
  if not private.two_step_fresh_code() then
    raise exception 'Type a code from your phone app first.' using errcode = 'MLTW2';
  end if;
  delete from private.mfa_verification_failures f where f.user_id = v_uid and f.source = 'app';
  update private.two_step_support_resets r set cancelled_at = clock_timestamp(), cancelled_how = 'code'
  where r.user_id = v_uid and r.cancelled_at is null and r.applied_at is null;
end;
$$;

-- On: after a code from a finished phone app. Every other session of the login ends, so none opened before
-- carries on without the code.
create function private.two_step_turn_on()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.two_step_caller();
begin
  if not private.two_step_fresh_code() then
    raise exception 'Type a code from your phone app first.' using errcode = 'MLTW2';
  end if;
  if not exists (
    select 1 from auth.mfa_factors f
    where f.user_id = v_uid and f.status = 'verified' and f.factor_type = 'totp'
  ) then
    raise exception 'Set up a phone app first.' using errcode = 'MLTW3';
  end if;
  insert into private.two_step_logins (user_id) values (v_uid) on conflict (user_id) do nothing;
  if not found then
    return false;
  end if;
  delete from auth.sessions s
  where s.user_id = v_uid and s.id <> (auth.jwt() ->> 'session_id')::uuid;
  perform private.two_step_audit(v_uid, 'two_step.on', v_uid);
  return true;
end;
$$;

-- Off: a code again, and not while a company requires it. The phone apps go too, except a Metalira
-- admin's: the admin portal needs them.
create function private.two_step_turn_off()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.two_step_caller();
begin
  if not private.two_step_fresh_code() then
    raise exception 'Type a code from your phone app first.' using errcode = 'MLTW2';
  end if;
  if private.two_step_due_at(v_uid) is not null then
    raise exception 'Your company requires two-step sign-in, so it stays on.' using errcode = 'MLTW4';
  end if;
  delete from private.two_step_logins l where l.user_id = v_uid;
  if not found then
    return false;
  end if;
  if not private.two_step_is_admin(v_uid) then
    delete from auth.mfa_factors f where f.user_id = v_uid;
  end if;
  perform private.two_step_audit(v_uid, 'two_step.off', v_uid);
  return true;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. The company's rule, its team, and a lost phone
-- ---------------------------------------------------------------------------------------------

create function private.set_two_step_rule(p_organisation_id uuid, p_who text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_now text;
begin
  perform private.two_step_no_lira();
  if v_uid is null or p_organisation_id is null or not private.is_owner(p_organisation_id) then
    raise exception 'Only an owner decides who must use two-step sign-in.' using errcode = 'MLTW5';
  end if;
  if p_who is null or p_who not in ('nobody', 'pay', 'everyone') then
    raise exception 'Choose who must use it.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('two_step_rules:' || p_organisation_id::text, 0));
  if p_who <> 'nobody' and not private.two_step_on(v_uid) then
    raise exception 'Turn on two-step sign-in for yourself first.' using errcode = 'MLTW6';
  end if;
  select r.who into v_now from public.two_step_rules r
  where r.organisation_id = p_organisation_id order by r.seq desc limit 1;
  if coalesce(v_now, 'nobody') = p_who then
    return;
  end if;
  insert into public.two_step_rules (organisation_id, who, created_by) values (p_organisation_id, p_who, v_uid);
end;
$$;

-- Why the caller can't reset this person's, or null when they can.
create function private.two_step_reset_refusal(p_organisation_id uuid, p_actor uuid, p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when a.role is null or not (a.packs && array['owner', 'super_admin']::public.membership_role[])
      or t.role is null or t.role in ('worker', 'client_approver') then 'MLTW7'
    when p_actor = p_user_id then 'MLTW8'
    when t.role = 'owner' and a.role <> 'owner' then 'MLTW7'
    -- Someone else's company depends on it too, or Metalira's own portal does. Otherwise anybody could make
    -- a company, invite a person and take their second step away.
    when private.two_step_is_admin(p_user_id) or exists (
      select 1 from public.memberships o
      where o.user_id = p_user_id and o.organisation_id <> p_organisation_id
    ) then 'MLTW9'
  end
  from (select 1) one
  left join public.memberships a on a.organisation_id = p_organisation_id and a.user_id = p_actor
  left join public.memberships t on t.organisation_id = p_organisation_id and t.user_id = p_user_id
$$;

-- Takes it off a login: the switch, the phone apps and every session but p_keep. Only the resets call it.
create function private.two_step_clear(p_user_id uuid, p_keep uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from private.two_step_logins l where l.user_id = p_user_id;
  if not private.two_step_is_admin(p_user_id) then
    delete from auth.mfa_factors f where f.user_id = p_user_id;
  end if;
  delete from auth.sessions s where s.user_id = p_user_id and s.id is distinct from p_keep;
end;
$$;

create function private.two_step_reset_rate(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('two_step_reset:' || p_user_id::text, 0));
  if (
    select count(*) from private.two_step_resets r
    where r.user_id = p_user_id and r.created_at > now() - interval '24 hours'
  ) + (
    select count(*) from private.two_step_support_resets s
    where s.user_id = p_user_id and s.started_at > now() - interval '24 hours'
  ) >= 3 then
    raise exception 'This person''s two-step sign-in was reset 3 times in a day.' using errcode = 'MLTWB';
  end if;
end;
$$;

create function private.reset_two_step(p_organisation_id uuid, p_user_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_refusal text;
begin
  perform private.two_step_no_lira();
  if v_uid is null then
    raise exception 'Sign in again first.' using errcode = 'MLTW1';
  end if;
  v_refusal := private.two_step_reset_refusal(p_organisation_id, v_uid, p_user_id);
  if v_refusal = 'MLTW8' then
    raise exception 'You can''t reset your own two-step sign-in.' using errcode = 'MLTW8';
  elsif v_refusal = 'MLTW9' then
    raise exception 'Metalira support has to reset this person''s two-step sign-in.' using errcode = 'MLTW9';
  elsif v_refusal is not null then
    raise exception 'An owner resets it for another manager, a super admin for anyone but an owner.'
      using errcode = 'MLTW7';
  end if;
  if char_length(v_reason) not between 3 and 500 or v_reason ~ '[\x01-\x1f\x7f-\x9f<>]'
    or private.has_personal_number(v_reason) then
    raise exception 'Give a reason: 3 to 500 characters, plain text, no account or ID numbers.'
      using errcode = '22023';
  end if;
  perform private.two_step_reset_rate(p_user_id);
  if not private.two_step_on(p_user_id) then
    raise exception 'This person doesn''t have two-step sign-in on.' using errcode = 'MLTWA';
  end if;
  perform private.two_step_clear(p_user_id);
  update private.two_step_support_resets s set cancelled_at = clock_timestamp(), cancelled_how = 'reset'
  where s.user_id = p_user_id and s.cancelled_at is null and s.applied_at is null;
  insert into private.two_step_resets (user_id, kind, subject_organisation_id, reset_by, reason)
  values (p_user_id, 'company', p_organisation_id, v_uid, v_reason);
  perform private.two_step_audit(p_user_id, 'two_step.reset', v_uid, v_reason);
end;
$$;

-- Settings > Team: who has it on. Owners, super admins and admins whose role shows Settings.
create function private.two_step_team(p_organisation_id uuid)
returns table (user_id uuid, is_on boolean, due_at timestamptz, can_reset boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select m.user_id, private.two_step_on(m.user_id), d.at,
    private.two_step_on(m.user_id)
      and private.two_step_reset_refusal(p_organisation_id, (select private.session_uid()), m.user_id) is null
  from public.memberships m
  -- This company's own rule only: another company's is not this one's to know.
  cross join lateral (select private.two_step_due_at(m.user_id, p_organisation_id) as at) d
  where m.organisation_id = p_organisation_id and m.role not in ('worker', 'client_approver')
    and p_organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'admin']))
    and p_organisation_id not in (select private.hidden_area_org_ids(array['settings']))
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Metalira support (decision 8), and what the server sends
-- ---------------------------------------------------------------------------------------------

create or replace function private.platform_support_fix_actions()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'support.invite_resent', 'support.worker_invite_resent', 'support.password_link_sent',
    'support.sign_in_unlocked', 'support.pin_unlocked', 'support.signed_out', 'support.two_step_reset_started'
  ]
$$;

-- Starts a reset for a manager nobody in the company can reset. Nothing changes until the person confirms it
-- from their own email, and then only 3 days later.
create function private.platform_admin_support_two_step_start(p_organisation_id uuid, p_user_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('support');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_id uuid;
begin
  perform private.platform_support_fix_rate(v_me);
  perform private.platform_support_login_target(p_organisation_id, p_user_id, true);
  if not private.two_step_on(p_user_id) then
    raise exception 'This person doesn''t have two-step sign-in on.' using errcode = 'MLTWA';
  end if;
  if exists (
    select 1 from public.memberships a
    where a.organisation_id = p_organisation_id and a.user_id <> p_user_id
      and private.two_step_reset_refusal(p_organisation_id, a.user_id, p_user_id) is null
  ) then
    raise exception 'An owner or super admin of the company can reset it on Settings > Team.'
      using errcode = 'MLTWD';
  end if;
  perform private.two_step_reset_rate(p_user_id);
  update private.two_step_support_resets s set cancelled_at = clock_timestamp(), cancelled_how = 'replaced'
  where s.user_id = p_user_id and s.cancelled_at is null and s.applied_at is null;
  insert into private.two_step_support_resets (user_id, subject_organisation_id, started_by, reason)
  values (p_user_id, p_organisation_id, v_me, v_reason) returning id into v_id;
  perform private.platform_support_audit(p_organisation_id, 'metalira_support.two_step_reset_started',
    'memberships', (select m.id from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = p_user_id),
    jsonb_build_object('user_id', p_user_id));
  perform private.platform_support_log('support.two_step_reset_started', p_user_id,
    jsonb_build_object('reset_id', v_id), v_reason, p_organisation_id);
  return jsonb_build_object('reset_id', v_id, 'organisation_name', v_org.name);
end;
$$;

-- Everything from here to the end of the section is the server's (the secret key's) only.
create function private.two_step_server_only()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    raise exception 'Only the server does this.' using errcode = '42501';
  end if;
end;
$$;

-- The emailed confirm link, once a reset; 24 hours. Returns the address it goes to.
create function private.two_step_support_reset_issue(p_reset_id uuid, p_confirm_hash bytea)
returns table (email text, confirm_by timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.two_step_server_only();
  return query
    update private.two_step_support_resets r
    set confirm_hash = p_confirm_hash, confirm_by = clock_timestamp() + interval '24 hours'
    from auth.users u
    where r.id = p_reset_id and r.confirm_hash is null and p_confirm_hash is not null
      and r.cancelled_at is null and u.id = r.user_id
    returning lower(u.email::text), r.confirm_by;
end;
$$;

-- What a link opens: 'confirm' or 'cancel', only while it can still be used.
create function private.two_step_support_reset_lookup(p_reset_id uuid, p_hash bytea)
returns table (step text, due_at timestamptz, email text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.two_step_server_only();
  return query
    select case when r.confirmed_at is null then 'confirm' else 'cancel' end, r.due_at, lower(u.email::text)
    from private.two_step_support_resets r join auth.users u on u.id = r.user_id
    where r.id = p_reset_id and r.cancelled_at is null and r.applied_at is null
      and case when r.confirmed_at is null
        then r.confirm_hash = p_hash and r.confirm_by > clock_timestamp()
        else r.cancel_hash = p_hash end;
end;
$$;

create function private.two_step_support_reset_confirm(p_reset_id uuid, p_confirm_hash bytea, p_cancel_hash bytea)
returns table (user_id uuid, email text, due_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.two_step_server_only();
  return query
    update private.two_step_support_resets r
    set confirmed_at = clock_timestamp(), due_at = clock_timestamp() + interval '3 days', cancel_hash = p_cancel_hash
    from auth.users u
    where r.id = p_reset_id and r.confirm_hash = p_confirm_hash and r.confirm_by > clock_timestamp()
      and p_cancel_hash is not null
      and r.confirmed_at is null and r.cancelled_at is null and u.id = r.user_id
    returning r.user_id, lower(u.email::text), r.due_at;
  if not found then
    raise exception 'This link can''t be used. It may have been used already or expired.' using errcode = 'MLTWC';
  end if;
end;
$$;

create function private.two_step_support_reset_cancel(p_reset_id uuid, p_cancel_hash bytea)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
begin
  perform private.two_step_server_only();
  update private.two_step_support_resets r set cancelled_at = clock_timestamp(), cancelled_how = 'link'
  where r.id = p_reset_id and r.cancel_hash = p_cancel_hash and r.cancelled_at is null and r.applied_at is null
  returning r.user_id into v_user;
  if v_user is null then
    raise exception 'This link can''t be used. It may have been used already or expired.' using errcode = 'MLTWC';
  end if;
  return v_user;
end;
$$;

-- Does a confirmed reset whose 3 days are over. Checked again now: they may have joined the Metalira team.
create function private.two_step_support_reset_apply(p_reset_id uuid, p_keep uuid default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  r private.two_step_support_resets;
begin
  select * into r from private.two_step_support_resets x
  where x.id = p_reset_id and x.confirmed_at is not null and x.due_at <= clock_timestamp()
    and x.cancelled_at is null and x.applied_at is null
  for update;
  if not found or private.two_step_is_admin(r.user_id) then
    return null;
  end if;
  update private.two_step_support_resets x set applied_at = clock_timestamp() where x.id = r.id;
  perform private.two_step_clear(r.user_id, p_keep);
  insert into private.two_step_resets (user_id, kind, subject_organisation_id, reset_by, reason)
  values (r.user_id, 'support', r.subject_organisation_id, r.started_by, r.reason);
  if exists (select 1 from public.organisations o where o.id = r.subject_organisation_id) then
    perform private.platform_support_audit(r.subject_organisation_id, 'metalira_support.two_step_reset_done',
      'memberships', (select m.id from public.memberships m
        where m.organisation_id = r.subject_organisation_id and m.user_id = r.user_id),
      jsonb_build_object('user_id', r.user_id));
  end if;
  return r.user_id;
end;
$$;

-- The daily job: every reset that is due. Returns whose, for the emails.
create function private.two_step_support_resets_due()
returns setof uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_user uuid;
begin
  perform private.two_step_server_only();
  for v_id in
    select r.id from private.two_step_support_resets r
    where r.due_at <= clock_timestamp() and r.cancelled_at is null and r.applied_at is null
    order by r.due_at limit 200
  loop
    v_user := private.two_step_support_reset_apply(v_id);
    if v_user is not null then
      return next v_user;
    end if;
  end loop;
end;
$$;

-- The same for the person signing in once their 3 days are over, so nobody waits for the job. This session
-- (the password they just typed) stays.
create function private.two_step_apply_my_reset()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.two_step_caller();
begin
  return private.two_step_support_reset_apply((
    select r.id from private.two_step_support_resets r
    where r.user_id = v_uid and r.cancelled_at is null and r.applied_at is null
  ), (auth.jwt() ->> 'session_id')::uuid) is not null;
end;
$$;

-- Who hears about a change to a login's two-step sign-in: the person, and the owners of their companies.
create function private.two_step_people(p_user_id uuid)
returns table (email text, is_person boolean, person_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.two_step_server_only();
  return query
    select distinct on (lower(u.email::text)) lower(u.email::text), u.id = p_user_id,
      coalesce(nullif(btrim(p.full_name), ''), 'A manager')
    from auth.users u
    left join public.profiles p on p.user_id = p_user_id
    where u.email is not null and (u.id = p_user_id or u.id in (
      select o.user_id from public.memberships m
      join public.memberships o on o.organisation_id = m.organisation_id and o.role = 'owner'
      where m.user_id = p_user_id and m.role not in ('worker', 'client_approver')
    ))
    order by lower(u.email::text), (u.id = p_user_id) desc;
end;
$$;

-- Locks nobody was told about yet, each once and one a login a day. AP.1's own notices go to Metalira's
-- owners and keep their own mark.
alter table private.mfa_locks add column person_notified_at timestamptz;
create function private.two_step_lock_notices()
returns table (lock_id uuid, user_id uuid, locked_until timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lock private.mfa_locks;
begin
  perform private.two_step_server_only();
  for v_lock in
    select * from private.mfa_locks l
    where l.person_notified_at is null and l.locked_at > now() - interval '1 day'
    order by l.locked_at limit 100 for update skip locked
  loop
    update private.mfa_locks l set person_notified_at = clock_timestamp() where l.id = v_lock.id;
    continue when not private.two_step_on(v_lock.user_id);
    -- Here, not where the lock is made, so a lock the Auth hook made is in the history too.
    perform private.two_step_audit(v_lock.user_id, 'two_step.locked', null);
    if not exists (
      select 1 from private.mfa_locks o
      where o.user_id = v_lock.user_id and o.id <> v_lock.id and o.person_notified_at > now() - interval '24 hours'
    ) then
      lock_id := v_lock.id;
      user_id := v_lock.user_id;
      locked_until := v_lock.locked_until;
      return next;
    end if;
  end loop;
end;
$$;

-- For one person who can't get in and nobody can help: run in the SQL editor, like
-- bootstrap_platform_admin. No API role may call it. docs/OPERATIONS.md "Two-step sign-in".
create function private.two_step_clear_login(p_email text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
begin
  if session_user not in ('postgres', 'supabase_admin') or auth.uid() is not null
    or coalesce(current_setting('request.jwt.claims', true), '') <> '' then
    raise exception 'Only the database owner runs this.' using errcode = '42501';
  end if;
  select u.id into v_user from auth.users u where lower(u.email::text) = lower(btrim(p_email));
  if v_user is null then
    return 'No login has that address.';
  end if;
  if not private.two_step_on(v_user) then
    return 'That login doesn''t have two-step sign-in on.';
  end if;
  perform private.two_step_clear(v_user);
  insert into private.two_step_resets (user_id, kind, reason) values (v_user, 'database', 'Cleared in the SQL editor');
  perform private.two_step_audit(v_user, 'two_step.reset', null, 'Cleared by Metalira');
  return 'Two-step sign-in is off for that login. They sign in with their password.';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. The doors
-- ---------------------------------------------------------------------------------------------

do $$
declare
  f record;
begin
  -- Nothing in private is callable unless said below.
  for f in
    select p.oid::regprocedure as sig from pg_proc p
    where p.pronamespace = 'private'::regnamespace
      and (p.proname like '%two\_step%') and p.proname <> 'two_step_enforced'
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig);
  end loop;
end;
$$;

create function public.my_two_step()
returns table (
  is_on boolean, passed boolean, required boolean, due_at timestamptz, overdue boolean, sees_pay boolean,
  metalira_admin boolean, locked_until timestamptz, reset_due_at timestamptz
)
language sql stable set search_path = '' as $$ select * from private.my_two_step() $$;
create function public.two_step_try_code() returns boolean
language sql set search_path = '' as $$ select private.two_step_try_code() $$;
create function public.two_step_code_wrong() returns boolean
language sql set search_path = '' as $$ select private.two_step_code_wrong() $$;
create function public.two_step_code_right() returns void
language sql set search_path = '' as $$ select private.two_step_code_right() $$;
create function public.two_step_turn_on() returns boolean
language sql set search_path = '' as $$ select private.two_step_turn_on() $$;
create function public.two_step_turn_off() returns boolean
language sql set search_path = '' as $$ select private.two_step_turn_off() $$;
create function public.two_step_apply_my_reset() returns boolean
language sql set search_path = '' as $$ select private.two_step_apply_my_reset() $$;
create function public.set_two_step_rule(p_organisation_id uuid, p_who text) returns void
language sql set search_path = '' as $$ select private.set_two_step_rule(p_organisation_id, p_who) $$;
create function public.reset_two_step(p_organisation_id uuid, p_user_id uuid, p_reason text) returns void
language sql set search_path = '' as $$ select private.reset_two_step(p_organisation_id, p_user_id, p_reason) $$;
create function public.two_step_team(p_organisation_id uuid)
returns table (user_id uuid, is_on boolean, due_at timestamptz, can_reset boolean)
language sql stable set search_path = '' as $$ select * from private.two_step_team(p_organisation_id) $$;
create function public.platform_admin_support_two_step_start(p_organisation_id uuid, p_user_id uuid, p_reason text)
returns jsonb
language sql set search_path = ''
as $$ select private.platform_admin_support_two_step_start(p_organisation_id, p_user_id, p_reason) $$;

create function public.two_step_support_reset_issue(p_reset_id uuid, p_confirm_hash bytea)
returns table (email text, confirm_by timestamptz)
language sql set search_path = ''
as $$ select * from private.two_step_support_reset_issue(p_reset_id, p_confirm_hash) $$;
create function public.two_step_support_reset_lookup(p_reset_id uuid, p_hash bytea)
returns table (step text, due_at timestamptz, email text)
language sql stable set search_path = ''
as $$ select * from private.two_step_support_reset_lookup(p_reset_id, p_hash) $$;
create function public.two_step_support_reset_confirm(p_reset_id uuid, p_confirm_hash bytea, p_cancel_hash bytea)
returns table (user_id uuid, email text, due_at timestamptz)
language sql set search_path = ''
as $$ select * from private.two_step_support_reset_confirm(p_reset_id, p_confirm_hash, p_cancel_hash) $$;
create function public.two_step_support_reset_cancel(p_reset_id uuid, p_cancel_hash bytea) returns uuid
language sql set search_path = '' as $$ select private.two_step_support_reset_cancel(p_reset_id, p_cancel_hash) $$;
create function public.two_step_support_resets_due() returns setof uuid
language sql set search_path = '' as $$ select * from private.two_step_support_resets_due() $$;
create function public.two_step_people(p_user_id uuid)
returns table (email text, is_person boolean, person_name text)
language sql stable set search_path = '' as $$ select * from private.two_step_people(p_user_id) $$;
create function public.two_step_lock_notices()
returns table (lock_id uuid, user_id uuid, locked_until timestamptz)
language sql set search_path = '' as $$ select * from private.two_step_lock_notices() $$;

do $$
declare
  v_person constant text[] := array[
    'my_two_step()', 'two_step_try_code()', 'two_step_code_wrong()', 'two_step_code_right()',
    'two_step_turn_on()', 'two_step_turn_off()', 'two_step_apply_my_reset()',
    'set_two_step_rule(uuid, text)', 'reset_two_step(uuid, uuid, text)', 'two_step_team(uuid)',
    'platform_admin_support_two_step_start(uuid, uuid, text)'
  ];
  v_server constant text[] := array[
    'two_step_support_reset_issue(uuid, bytea)', 'two_step_support_reset_lookup(uuid, bytea)',
    'two_step_support_reset_confirm(uuid, bytea, bytea)', 'two_step_support_reset_cancel(uuid, bytea)',
    'two_step_support_resets_due()', 'two_step_people(uuid)', 'two_step_lock_notices()'
  ];
  v text;
begin
  foreach v in array v_person || v_server loop
    execute format('revoke all on function public.%s from public, anon, authenticated, service_role', v);
  end loop;
  foreach v in array v_person loop
    execute format('grant execute on function public.%s to authenticated', v);
    execute format('grant execute on function private.%s to authenticated', v);
  end loop;
  foreach v in array v_server loop
    execute format('grant execute on function public.%s to service_role', v);
    execute format('grant execute on function private.%s to service_role', v);
  end loop;
end;
$$;
