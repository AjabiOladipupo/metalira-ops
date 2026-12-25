-- Slice 3.4 (docs/PHASE_12_WAVE_3.md "3.4 Shared clock-in tablet"): one tablet at a site's gate. A worker types
-- their staff ID and PIN, a photo is taken, and they are clocked in or out. Off until a company switches it
-- on. A tablet belongs to one site, holds a secret made once (only its hash is kept), and can be switched off.
--
-- There is no second set of clock-in rules. The PIN is checked by the server with the worker app's own
-- attempt counting and lockout (worker_sign_in_begin and _finish). The punch is made by private.record_punch
-- itself, as that worker: record_tablet_punch names the worker for that one transaction, and only the
-- secret key can call it. No session is ever opened for the worker.
--
--   tablet_devices    the company's tablets: name, site, registered, switched off. No secrets.
--   private.tablet_keys   the hashes of the one-time code and of the tablet's secret.
--   tablet_punches    which punches were made on a tablet (punches is unchanged).
--   tablet_refusals   what a tablet refused, so a manager sees a wrong PIN or the wrong site.
--
-- Error codes: MLKI0 not through Lira; MLKI1 the tablet is switched off or unknown; MLKI2 tablet clock-in is
-- off for the company; MLKI4 not this tablet's site; MLKI5 a limit.

set local lock_timeout = '5s';

alter table public.organisations
  add column tablet_clock_in_enabled boolean not null default false;

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

create table public.tablet_devices (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  site_id uuid not null,
  name text not null constraint tablet_devices_name_text check (
    name = btrim(name) and char_length(name) between 1 and 60
    and name !~ '[\x01-\x1f\x7f-\x9f<>]' and name !~* '(://|www\.)'
    and name !~ '[0-9]([ -]*[0-9]){9,}'),
  created_at timestamptz not null default now(),
  created_by uuid not null,
  registered_at timestamptz,
  last_seen_at timestamptz,
  switched_off_at timestamptz,
  switched_off_by uuid,
  constraint tablet_devices_organisation_id_id_key unique (organisation_id, id),
  constraint tablet_devices_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id)
);
create index tablet_devices_org_idx on public.tablet_devices (organisation_id, created_at);
comment on table public.tablet_devices is
  'Shared clock-in tablets (slice 3.4). Written only by the database''s own functions; never deleted. A tablet''s secret is never here.';

create table private.tablet_keys (
  device_id uuid primary key references public.tablet_devices (id) on delete cascade,
  code_hash text constraint tablet_keys_code_hash check (code_hash ~ '^[0-9a-f]{64}$'),
  code_expires_at timestamptz,
  secret_hash text constraint tablet_keys_secret_hash check (secret_hash ~ '^[0-9a-f]{64}$')
);
create unique index tablet_keys_code_idx on private.tablet_keys (code_hash) where code_hash is not null;
revoke all on table private.tablet_keys from public, anon, authenticated, service_role;

create table public.tablet_punches (
  punch_id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  device_id uuid not null,
  worker_id uuid not null,
  client_event_id uuid not null,
  created_at timestamptz not null default now(),
  constraint tablet_punches_event_key unique (device_id, client_event_id),
  constraint tablet_punches_punch_fkey foreign key (organisation_id, punch_id)
    references public.punches (organisation_id, id),
  constraint tablet_punches_device_fkey foreign key (organisation_id, device_id)
    references public.tablet_devices (organisation_id, id),
  constraint tablet_punches_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id)
);
create index tablet_punches_org_idx on public.tablet_punches (organisation_id, created_at);
create index tablet_punches_worker_idx on public.tablet_punches (worker_id);
comment on table public.tablet_punches is
  'Which clock-ins and clock-outs were made on a shared tablet (slice 3.4). Insert-only.';

create table public.tablet_refusals (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  device_id uuid not null,
  -- Set only when the staff ID typed is a worker's; what was typed is never kept.
  worker_id uuid,
  client_event_id uuid not null,
  reason text not null constraint tablet_refusals_reason_value check (reason in (
    'wrong_pin', 'held', 'locked', 'not_here', 'left', 'attendance_off', 'no_login', 'refused',
    'limit_reached')),
  -- The punch's own time, corrected as a punch's is, so a supervisor can add the right one.
  happened_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint tablet_refusals_event_key unique (device_id, client_event_id),
  constraint tablet_refusals_device_fkey foreign key (organisation_id, device_id)
    references public.tablet_devices (organisation_id, id),
  constraint tablet_refusals_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id)
);
create index tablet_refusals_org_idx on public.tablet_refusals (organisation_id, created_at);
create index tablet_refusals_worker_idx on public.tablet_refusals (worker_id);
comment on table public.tablet_refusals is
  'Clock-ins a shared tablet refused (slice 3.4), for managers. Insert-only; no PIN, no typed text, no photo.';

create function private.tablet_history()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'Tablet clock-ins are kept as they were made.' using errcode = '42501';
  end if;
  raise exception 'Tablet records are kept as history: they are never deleted.' using errcode = '42501';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Access
-- ---------------------------------------------------------------------------------------------

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('tablet_devices', '{attendance}', '{attendance}', null, false),
  ('tablet_punches', '{attendance}', '{attendance}', 'worker_id', true),
  ('tablet_refusals', '{attendance}', '{attendance}', 'worker_id', true);

do $guards$
declare
  t text;
begin
  foreach t in array array['tablet_devices', 'tablet_punches', 'tablet_refusals'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to authenticated, service_role', t);
    execute format('create trigger %I after insert on public.%I referencing new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_ins', t);
    execute format('create trigger %I after update on public.%I referencing old table as old_rows new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_upd', t);
    execute format('create trigger %I after delete on public.%I referencing old table as old_rows
      for each statement when (not private.deleting_company()) execute function private.area_write_guard()',
      t || '_area_del', t);
    execute format('create trigger %I before delete on public.%I for each row
      when (not private.deleting_company_row(old.organisation_id))
      execute function private.tablet_history()', t || '_guard', t);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
    execute (
      select string_agg(format('alter table public.%I enable always trigger %I;', t, g), ' ')
      from unnest(array[t || '_area_ins', t || '_area_upd', t || '_area_del', t || '_guard', t || '_no_truncate']) g
    );
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_area_org_ids(array[''attendance''])))', t || '_area', t);
  end loop;
  foreach t in array array['tablet_punches', 'tablet_refusals'] loop
    execute format('create trigger %I before update on public.%I for each row execute function private.tablet_history()',
      t || '_fixed', t);
    execute format('alter table public.%I enable always trigger %I', t, t || '_fixed');
  end loop;
end;
$guards$;

create policy tablet_devices_select on public.tablet_devices for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'admin', 'ops_manager', 'hr'])));
-- As punches_select: the person themselves, the people who see every punch, and their line manager.
create policy tablet_punches_select on public.tablet_punches for select to authenticated using (
  worker_id in (select private.my_worker_ids())
  or organisation_id in (select private.role_org_ids(array['owner', 'admin', 'ops_manager', 'hr']))
  or (worker_id in (select private.my_reportee_ids())
    and organisation_id not in (select private.role_org_ids(array['finance']))));
create policy tablet_refusals_select on public.tablet_refusals for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'admin', 'ops_manager', 'hr'])));

-- ---------------------------------------------------------------------------------------------
-- 3. Change history
-- ---------------------------------------------------------------------------------------------

insert into private.audit_rules (scope, name, areas, admin_reads, kind, background) values
  ('part', 'tablet_devices', '{attendance}', true, 'timesheets', false),
  ('part', 'tablet_punches', '{attendance}', true, 'timesheets', true),
  ('part', 'tablet_refusals', '{attendance}', true, 'timesheets', true);
insert into private.audit_database_events (name)
select n from regexp_split_to_table(
  'tablet.clock_in_switched tablet.added tablet.registered tablet.switched_off', '\s+') n;

create function private.tablet_audit(
  p_organisation_id uuid, p_action text, p_entity text, p_entity_id uuid, p_after jsonb
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
  values (p_organisation_id, auth.uid(), p_action, p_entity, p_entity_id, private.audit_redact(p_after))
$$;
revoke all on function private.tablet_audit(uuid, text, text, uuid, jsonb) from public, anon, authenticated;
revoke all on function private.tablet_history() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. The manager's side
-- ---------------------------------------------------------------------------------------------

create function private.tablet_manager_check(p_organisation_id uuid, p_roles text[])
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Lira can''t set up tablets. Do it on screen.' using errcode = 'MLKI0';
  end if;
  if v_uid is null or p_organisation_id is null or not private.has_role(p_organisation_id, p_roles) then
    raise exception 'You can''t set up tablets here.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'attendance');
  return v_uid;
end;
$$;
revoke all on function private.tablet_manager_check(uuid, text[]) from public, anon, authenticated;

create function private.set_tablet_clock_in(p_organisation_id uuid, p_enabled boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.tablet_manager_check(p_organisation_id, array['owner', 'super_admin', 'admin']);
  if p_enabled is null then
    raise exception 'Choose on or off.' using errcode = '22023';
  end if;
  update public.organisations o set tablet_clock_in_enabled = p_enabled
  where o.id = p_organisation_id and o.tablet_clock_in_enabled is distinct from p_enabled;
  if not found then
    return jsonb_build_object('changed', false);
  end if;
  perform private.tablet_audit(p_organisation_id, 'tablet.clock_in_switched', 'organisations',
    p_organisation_id, jsonb_build_object('enabled', p_enabled));
  return jsonb_build_object('changed', true);
end;
$$;

create function private.add_tablet(
  p_organisation_id uuid, p_site_id uuid, p_name text, p_code_hash text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_id uuid;
  v_name text := btrim(coalesce(p_name, ''));
begin
  v_uid := private.tablet_manager_check(p_organisation_id,
    array['owner', 'super_admin', 'admin', 'ops_manager']);
  if not exists (select 1 from public.organisations o
    where o.id = p_organisation_id and o.tablet_clock_in_enabled and o.shifts_enabled) then
    raise exception 'Switch tablet clock-in on first.' using errcode = 'MLKI2';
  end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' or char_length(v_name) not between 1 and 60 then
    raise exception 'Name the tablet.' using errcode = '22023';
  end if;
  perform 1 from public.sites s
  where s.organisation_id = p_organisation_id and s.id = p_site_id and s.status = 'active';
  if not found then
    raise exception 'Choose a site.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tablets:' || p_organisation_id::text, 0));
  if (select count(*) from public.tablet_devices d
      where d.organisation_id = p_organisation_id and d.switched_off_at is null) >= 30 then
    raise exception 'A company can have 30 tablets. Switch off one you no longer use.' using errcode = 'MLKI5';
  end if;
  insert into public.tablet_devices (organisation_id, site_id, name, created_by)
  values (p_organisation_id, p_site_id, v_name, v_uid)
  returning id into v_id;
  insert into private.tablet_keys (device_id, code_hash, code_expires_at)
  values (v_id, p_code_hash, now() + interval '30 minutes');
  perform private.tablet_audit(p_organisation_id, 'tablet.added', 'tablet_devices', v_id,
    jsonb_build_object('name', v_name, 'site_id', p_site_id));
  return v_id;
end;
$$;

-- Switching a tablet off always works, whether or not the company still uses tablets.
create function private.switch_off_tablet(p_organisation_id uuid, p_device_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
begin
  v_uid := private.tablet_manager_check(p_organisation_id,
    array['owner', 'super_admin', 'admin', 'ops_manager']);
  update public.tablet_devices d set switched_off_at = now(), switched_off_by = v_uid
  where d.organisation_id = p_organisation_id and d.id = p_device_id and d.switched_off_at is null;
  if not found then
    return false;
  end if;
  -- The secret's hash stays, so the tablet is told it was switched off (and clears itself). The code goes.
  update private.tablet_keys k set code_hash = null, code_expires_at = null where k.device_id = p_device_id;
  perform private.tablet_audit(p_organisation_id, 'tablet.switched_off', 'tablet_devices', p_device_id, '{}'::jsonb);
  return true;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. The tablet's side (secret key only)
-- ---------------------------------------------------------------------------------------------

create function private.tablet_service_only()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only the server does this.' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.tablet_service_only() from public, anon, authenticated;

-- Uses a one-time code: at most 10 tries in 15 minutes from one network address.
create function private.claim_tablet(p_code_hash text, p_secret_hash text, p_ip_key text)
returns table (outcome text, device_id uuid, organisation_id uuid)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_attempts integer;
  v_device uuid;
  v_org uuid;
begin
  perform private.tablet_service_only();
  if p_ip_key !~ '^[0-9a-f]{64}$' or p_secret_hash !~ '^[0-9a-f]{64}$' or p_code_hash is null then
    raise exception 'A network key is required.' using errcode = '22023';
  end if;
  insert into private.auth_throttle as a (key, attempts, window_started_at, updated_at)
  values ('ip:' || p_ip_key, 1, now(), now())
  on conflict on constraint auth_throttle_pkey do update
  set attempts = case when a.window_started_at <= now() - interval '15 minutes' then 1 else a.attempts + 1 end,
      window_started_at = case
        when a.window_started_at <= now() - interval '15 minutes' then now() else a.window_started_at
      end,
      updated_at = now()
  returning a.attempts into v_attempts;
  if v_attempts > 10 then
    outcome := 'too_many';
    return next;
    return;
  end if;
  select d.id, d.organisation_id into v_device, v_org
  from private.tablet_keys k
  join public.tablet_devices d on d.id = k.device_id
  join public.organisations o on o.id = d.organisation_id
  where k.code_hash = p_code_hash and k.code_expires_at > now() and d.switched_off_at is null
    and o.tablet_clock_in_enabled and o.shifts_enabled
  for update of k, d;
  if v_device is null then
    outcome := 'invalid';
    return next;
    return;
  end if;
  update private.tablet_keys k set code_hash = null, code_expires_at = null, secret_hash = p_secret_hash
  where k.device_id = v_device;
  update public.tablet_devices d set registered_at = now(), last_seen_at = now() where d.id = v_device;
  perform private.tablet_audit(v_org, 'tablet.registered', 'tablet_devices', v_device, '{}'::jsonb);
  outcome := 'ok';
  device_id := v_device;
  organisation_id := v_org;
  return next;
end;
$$;

-- Who is this tablet, and may it be used now? state: ok, off (switched off) or paused (the company has
-- switched tablet clock-in or Shifts off). No row for an unknown id or a wrong secret.
create function private.tablet_context(p_device_id uuid, p_secret_hash text)
returns table (
  state text, organisation_id uuid, organisation_name text, company_code text, timezone text,
  site_id uuid, site_name text, device_name text
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.tablet_service_only();
  update public.tablet_devices d set last_seen_at = now()
  where d.id = p_device_id and (d.last_seen_at is null or d.last_seen_at < now() - interval '5 minutes')
    and d.switched_off_at is null
    and exists (select 1 from private.tablet_keys k where k.device_id = d.id and k.secret_hash = p_secret_hash);
  return query
  select case
      when d.switched_off_at is not null then 'off'
      when not (o.tablet_clock_in_enabled and o.shifts_enabled) then 'paused'
      else 'ok'
    end,
    o.id, o.name, o.company_code, o.timezone, s.id, s.name, d.name
  from public.tablet_devices d
  join private.tablet_keys k on k.device_id = d.id
  join public.organisations o on o.id = d.organisation_id
  join public.sites s on s.organisation_id = d.organisation_id and s.id = d.site_id
  where d.id = p_device_id and k.secret_hash = p_secret_hash;
end;
$$;

-- A punch this tablet already made under this id: its resend needs no PIN.
create function private.tablet_punch_seen(p_device_id uuid, p_secret_hash text, p_client_event_id uuid)
returns table (
  punch_id uuid, worker_id uuid, auth_user_id uuid, kind text, recorded_at timestamptz,
  selfie_wanted boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.tablet_service_only();
  return query
  select p.id, p.worker_id, p.recorded_by_user, p.kind, p.recorded_at,
    p.selfie_expected and p.selfie_path is null and p.selfie_deleted_at is null
  from private.tablet_keys k
  join public.tablet_punches t on t.device_id = k.device_id
  join public.punches p on p.organisation_id = t.organisation_id and p.id = t.punch_id
  where k.device_id = p_device_id and k.secret_hash = p_secret_hash
    and t.client_event_id = p_client_event_id;
end;
$$;

-- What a tablet refused, at most 200 a tablet a day, once an event.
create function private.tablet_log_refusal(
  p_device_id uuid, p_secret_hash text, p_client_event_id uuid, p_staff_id text, p_reason text,
  p_device_time timestamptz, p_sent_device_time timestamptz, p_elapsed_ms bigint
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_count integer;
begin
  perform private.tablet_service_only();
  select d.organisation_id into v_org
  from public.tablet_devices d join private.tablet_keys k on k.device_id = d.id
  where d.id = p_device_id and k.secret_hash = p_secret_hash and d.switched_off_at is null;
  if v_org is null then
    return;
  end if;
  select count(*) into v_count from public.tablet_refusals r
  where r.organisation_id = v_org and r.device_id = p_device_id and r.created_at > now() - interval '1 day';
  if v_count >= 200 then
    return;
  end if;
  -- The 200th says the list is full, so the ones after it aren't missed in silence.
  if v_count = 199 then
    insert into public.tablet_refusals (organisation_id, device_id, client_event_id, reason)
    values (v_org, p_device_id, gen_random_uuid(), 'limit_reached');
    return;
  end if;
  insert into public.tablet_refusals (organisation_id, device_id, worker_id, client_event_id, reason,
    happened_at)
  values (v_org, p_device_id,
    (select w.id from public.workers w
     where w.organisation_id = v_org and lower(w.staff_id) = lower(btrim(p_staff_id))),
    p_client_event_id, p_reason,
    coalesce(
      (select t.recorded_at
       from private.punch_corrected_time(p_device_time, p_sent_device_time, p_elapsed_ms, now()) t
       where p_device_time is not null),
      now()))
  on conflict (device_id, client_event_id) do nothing;
end;
$$;

-- The login record_tablet_punch is acting for, inside its own transaction. Never anything for a signed-in
-- person: only the secret key's requests carry the role, and the setting is made only by that function.
create function private.tablet_user()
returns uuid
language sql
stable
set search_path = ''
as $$
  select case when coalesce(auth.role(), '') = 'service_role'
    then nullif(current_setting('metalira.tablet_user', true), '')::uuid end
$$;
revoke all on function private.tablet_user() from public, anon, authenticated;

-- Marks the punch a tablet made, and refuses one that belongs to another site: the tablet works only at its
-- own. (A shift elsewhere, or a clock-out for a clock-in at another site.)
create function private.tablet_mark_punch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device public.tablet_devices;
begin
  select d.* into v_device from public.tablet_devices d
  where d.id = nullif(current_setting('metalira.tablet_device', true), '')::uuid
    and d.organisation_id = new.organisation_id;
  if not found then
    raise exception 'This tablet is switched off.' using errcode = 'MLKI1';
  end if;
  if new.site_id is distinct from v_device.site_id then
    raise exception 'You aren''t working at this tablet''s site now.' using errcode = 'MLKI4';
  end if;
  insert into public.tablet_punches (punch_id, organisation_id, device_id, worker_id, client_event_id)
  values (new.id, new.organisation_id, v_device.id, new.worker_id, new.client_event_id);
  return null;
end;
$$;
revoke all on function private.tablet_mark_punch() from public, anon, authenticated;

create trigger punches_tablet_mark after insert on public.punches
  for each row
  when (coalesce(current_setting('metalira.tablet_device', true), '') <> '')
  execute function private.tablet_mark_punch();

-- A wrong PIN typed at a tablet locks sign-in for the usual 15 minutes, but a lock set by a try from a tablet
-- never counts towards the hold: somebody at a gate could otherwise hold a colleague's sign-in. It is written
-- as worker_auth.tablet_locked, which the hold rule doesn't count. A lock set by a try on a phone counts as
-- before, whatever came before it.
insert into private.audit_rules (scope, name, areas, admin_reads, kind, background) values
  ('action', 'worker_auth.tablet_locked', '{people}', true, 'team', false);
insert into private.audit_database_events (name) values ('worker_auth.tablet_locked');
-- Both kinds of lock are looked up by the person (the once-a-lock check, the support desk).
create index audit_log_worker_any_lock_idx on public.audit_log (entity_id, at)
  where action in ('worker_auth.locked', 'worker_auth.tablet_locked');

create function private.tablet_pin()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(current_setting('metalira.tablet_pin', true), '') = '1'
$$;
revoke all on function private.tablet_pin() from public, anon, authenticated;

create function private.tablet_sign_in_begin(p_company_code text, p_staff_id text, p_ip_key text)
returns table (
  outcome text, worker_id uuid, organisation_id uuid, auth_user_id uuid, pin_hash text,
  locks_on_failure boolean, holds_on_failure boolean, alert_organisation_id uuid, begun_at timestamptz
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.tablet_service_only();
  perform set_config('metalira.tablet_pin', '1', true);
  return query select * from private.worker_sign_in_begin_impl(p_company_code, p_staff_id, p_ip_key);
  perform set_config('metalira.tablet_pin', '', true);
end;
$$;

create function private.tablet_sign_in_finish(
  p_worker_id uuid, p_ok boolean, p_ip_key text, p_begun_at timestamptz
)
returns table (outcome text, alert_organisation_id uuid)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.tablet_service_only();
  perform set_config('metalira.tablet_pin', '1', true);
  return query select * from private.worker_sign_in_finish_impl(p_worker_id, p_ok, p_ip_key, p_begun_at);
  perform set_config('metalira.tablet_pin', '', true);
end;
$$;

create function public.tablet_sign_in_begin(p_company_code text, p_staff_id text, p_ip_key text)
returns table (
  outcome text, worker_id uuid, organisation_id uuid, auth_user_id uuid, pin_hash text,
  locks_on_failure boolean, holds_on_failure boolean, alert_organisation_id uuid, begun_at timestamptz
)
language sql volatile security invoker set search_path = ''
as $$ select * from private.tablet_sign_in_begin(p_company_code, p_staff_id, p_ip_key) $$;

create function public.tablet_sign_in_finish(
  p_worker_id uuid, p_ok boolean, p_ip_key text, p_begun_at timestamptz default null
)
returns table (outcome text, alert_organisation_id uuid)
language sql volatile security invoker set search_path = ''
as $$ select * from private.tablet_sign_in_finish(p_worker_id, p_ok, p_ip_key, p_begun_at) $$;

-- The punch functions read who is acting from the session. For a tablet, it is the worker whose PIN the
-- server has just checked: these two lines are the only change to them.
create function private.patch_once(p_function regprocedure, p_line text, p_new text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_def) - length(replace(v_def, p_line, ''))) / length(p_line) <> 1 then
    raise exception '%: expected this exactly once: %', p_function, p_line;
  end if;
  execute replace(v_def, p_line, p_new);
end;
$$;

do $patch$
declare
  v_begin constant regprocedure := 'private.worker_sign_in_begin_impl(text, text, text)'::regprocedure;
  v_finish constant regprocedure :=
    'private.worker_sign_in_finish_impl(uuid, boolean, text, timestamptz)'::regprocedure;
  v_punch constant regprocedure := 'private.record_punch(uuid, uuid, uuid, text, timestamptz, timestamptz, bigint, uuid, double precision, double precision, double precision, text, text, boolean)'::regprocedure;
  v_mine constant regprocedure := 'private.my_clock_worker_in(uuid)'::regprocedure;
  v_accept constant regprocedure := 'private.accept_worker_consent(uuid, text, text)'::regprocedure;
begin
  -- 3.4, begin: an unknown pair's tries at a tablet don't count towards its hold either.
  perform private.patch_once(v_begin, 'from unnest(v_times || now()) as u (x)',
    'from unnest(case when private.tablet_pin() then v_times else v_times || now() end) as u (x) /* 3.4 */');
  perform private.patch_once(v_begin, 'holds_on_failure := v_count >= hold_after_lockouts;',
    'holds_on_failure := v_count >= hold_after_lockouts and not private.tablet_pin(); -- 3.4');
  -- 3.4, finish: a lock set by a tablet's try isn't counted towards the hold.
  perform private.patch_once(v_finish, 'where a.action = ''worker_auth.locked''',
    'where a.action in (''worker_auth.locked'', ''worker_auth.tablet_locked'') /* 3.4 */');
  perform private.patch_once(v_finish,
    E'    insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)\n'
    || E'    values (\n      cred.organisation_id,\n      null,\n      ''worker_auth.locked'',',
    E'    if private.tablet_pin() then -- 3.4\n'
    || E'      insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)\n'
    || E'      values (cred.organisation_id, null, ''worker_auth.tablet_locked'', ''workers'', cred.worker_id,\n'
    || E'        jsonb_build_object(''failed_attempts'', cred.failed_attempts, ''locked_until'', cred.locked_until));\n'
    || E'      outcome := ''locked'';\n      return next;\n      return;\n    end if;\n'
    || E'    insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)\n'
    || E'    values (\n      cred.organisation_id,\n      null,\n      ''worker_auth.locked'',');
  -- 3.4: the support desk counts both kinds of lock, and nobody writes the new one by hand.
  perform private.patch_once('private.platform_support_worker_section(public.workers)'::regprocedure,
    'where a.action = ''worker_auth.locked''',
    'where a.action in (''worker_auth.locked'', ''worker_auth.tablet_locked'') /* 3.4 */');
  perform private.patch_once(
    'public.log_audit(uuid, text, text, uuid, jsonb, jsonb, text)'::regprocedure,
    '''worker_auth.locked'',', '''worker_auth.locked'', ''worker_auth.tablet_locked'', /* 3.4 */');
  perform private.patch_once(v_punch, 'v_uid uuid := private.session_uid();',
    'v_uid uuid := coalesce(private.tablet_user(), private.session_uid()); -- 3.4');
  perform private.patch_once(v_mine, '(select private.session_uid())',
    '(select coalesce(private.tablet_user(), private.session_uid())) /* 3.4 */');
  perform private.patch_once(v_accept, 'p_notice_version, auth.uid())',
    'p_notice_version, coalesce(private.tablet_user(), auth.uid())) /* 3.4 */');
end;
$patch$;
drop function private.patch_once(regprocedure, text, text);

-- One clock-in or clock-out from a tablet, after the server checked the worker's PIN. The reading of the
-- photo and location notices is recorded first (the tablet showed them), then private.record_punch makes
-- the punch exactly as for the worker's own phone.
create function private.record_tablet_punch(
  p_device_id uuid,
  p_secret_hash text,
  p_worker_id uuid,
  p_auth_user_id uuid,
  p_location_notice text,
  p_selfie_notice text,
  p_client_event_id uuid,
  p_kind text,
  p_device_time timestamptz,
  p_sent_device_time timestamptz,
  p_elapsed_ms bigint,
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_m double precision,
  p_has_selfie boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_site uuid;
  v_result jsonb;
begin
  perform private.tablet_service_only();
  select d.organisation_id, d.site_id into v_org, v_site
  from public.tablet_devices d
  join private.tablet_keys k on k.device_id = d.id
  join public.organisations o on o.id = d.organisation_id
  where d.id = p_device_id and k.secret_hash = p_secret_hash and d.switched_off_at is null
    and o.tablet_clock_in_enabled and o.shifts_enabled
  for share of d;
  if v_org is null then
    raise exception 'This tablet is switched off.' using errcode = 'MLKI1';
  end if;
  if private.platform_login_blocked(p_auth_user_id) then
    raise exception 'Only an employee can clock in.' using errcode = 'MLPU1';
  end if;

  perform set_config('metalira.tablet_user', p_auth_user_id::text, true);
  if p_location_notice is not null then
    perform private.accept_worker_consent(v_org, 'location', p_location_notice);
  end if;
  if p_has_selfie and p_selfie_notice is not null then
    perform private.accept_worker_consent(v_org, 'selfie', p_selfie_notice);
  end if;
  perform set_config('metalira.tablet_device', p_device_id::text, true);
  v_result := private.record_punch(
    v_org, p_worker_id, p_client_event_id, p_kind, p_device_time, p_sent_device_time, p_elapsed_ms, v_site,
    p_latitude, p_longitude, p_accuracy_m, null, null, p_has_selfie);
  perform set_config('metalira.tablet_device', '', true);
  perform set_config('metalira.tablet_user', '', true);
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Wrappers and grants
-- ---------------------------------------------------------------------------------------------

create function public.set_tablet_clock_in(p_organisation_id uuid, p_enabled boolean)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.set_tablet_clock_in(p_organisation_id, p_enabled) $$;

create function public.add_tablet(p_organisation_id uuid, p_site_id uuid, p_name text, p_code_hash text)
returns uuid language sql volatile security invoker set search_path = ''
as $$ select private.add_tablet(p_organisation_id, p_site_id, p_name, p_code_hash) $$;

create function public.switch_off_tablet(p_organisation_id uuid, p_device_id uuid)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.switch_off_tablet(p_organisation_id, p_device_id) $$;

create function public.claim_tablet(p_code_hash text, p_secret_hash text, p_ip_key text)
returns table (outcome text, device_id uuid, organisation_id uuid)
language sql volatile security invoker set search_path = ''
as $$ select * from private.claim_tablet(p_code_hash, p_secret_hash, p_ip_key) $$;

create function public.tablet_context(p_device_id uuid, p_secret_hash text)
returns table (
  state text, organisation_id uuid, organisation_name text, company_code text, timezone text,
  site_id uuid, site_name text, device_name text
)
language sql volatile security invoker set search_path = ''
as $$ select * from private.tablet_context(p_device_id, p_secret_hash) $$;

create function public.tablet_punch_seen(p_device_id uuid, p_secret_hash text, p_client_event_id uuid)
returns table (
  punch_id uuid, worker_id uuid, auth_user_id uuid, kind text, recorded_at timestamptz,
  selfie_wanted boolean
)
language sql stable security invoker set search_path = ''
as $$ select * from private.tablet_punch_seen(p_device_id, p_secret_hash, p_client_event_id) $$;

create function public.tablet_log_refusal(
  p_device_id uuid, p_secret_hash text, p_client_event_id uuid, p_staff_id text, p_reason text,
  p_device_time timestamptz default null, p_sent_device_time timestamptz default null,
  p_elapsed_ms bigint default null
)
returns void language sql volatile security invoker set search_path = ''
as $$
  select private.tablet_log_refusal(p_device_id, p_secret_hash, p_client_event_id, p_staff_id, p_reason,
    p_device_time, p_sent_device_time, p_elapsed_ms)
$$;

create function public.record_tablet_punch(
  p_device_id uuid, p_secret_hash text, p_worker_id uuid, p_auth_user_id uuid, p_location_notice text,
  p_selfie_notice text, p_client_event_id uuid, p_kind text, p_device_time timestamptz,
  p_sent_device_time timestamptz, p_elapsed_ms bigint, p_latitude double precision default null,
  p_longitude double precision default null, p_accuracy_m double precision default null,
  p_has_selfie boolean default false
)
returns jsonb language sql volatile security invoker set search_path = ''
as $$
  select private.record_tablet_punch(p_device_id, p_secret_hash, p_worker_id, p_auth_user_id,
    p_location_notice, p_selfie_notice, p_client_event_id, p_kind, p_device_time, p_sent_device_time,
    p_elapsed_ms, p_latitude, p_longitude, p_accuracy_m, p_has_selfie)
$$;

do $grants$
declare
  f text;
begin
  foreach f in array array[
    'set_tablet_clock_in(uuid, boolean)', 'add_tablet(uuid, uuid, text, text)', 'switch_off_tablet(uuid, uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated, service_role', f);
    execute format('revoke all on function private.%s from public, anon, authenticated, service_role', f);
    execute format('grant execute on function public.%s to authenticated', f);
    execute format('grant execute on function private.%s to authenticated', f);
  end loop;
  foreach f in array array[
    'tablet_sign_in_begin(text, text, text)', 'tablet_sign_in_finish(uuid, boolean, text, timestamptz)',
    'claim_tablet(text, text, text)', 'tablet_context(uuid, text)', 'tablet_punch_seen(uuid, text, uuid)',
    'tablet_log_refusal(uuid, text, uuid, text, text, timestamptz, timestamptz, bigint)',
    'record_tablet_punch(uuid, text, uuid, uuid, text, text, uuid, text, timestamptz, timestamptz, bigint, double precision, double precision, double precision, boolean)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated, service_role', f);
    execute format('revoke all on function private.%s from public, anon, authenticated, service_role', f);
    execute format('grant execute on function public.%s to service_role', f);
    execute format('grant execute on function private.%s to service_role', f);
  end loop;
end;
$grants$;
