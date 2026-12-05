-- Slice MC.1 (owner, 5 Dec 2026; docs/PHASE_3.md "MC.1 Manager clock-in"): a manager who is also
-- an employee clocks in and out, and sees their own shifts, from their normal manager login,
-- without a separate worker-app login.
--
-- 1. `manager_clock_links`: one row per link, from its start to its end. An owner, super admin,
--    HR or admin starts it on the employee page, only when a manager login in the same company
--    signs in with the employee record's email (trimmed, any case, confirmed). The manager accepts
--    it once, from their own signed-in session; that sets `memberships.worker_id` on their
--    membership (a security-definer function, as the worker invite does). Status moves forward
--    only: pending -> accepted -> unlinked, or pending -> cancelled (cancelled by a starter,
--    declined by the manager, expired after 14 days, or the membership removed). Rows are never
--    deleted, and only status and its actor and time columns change, by the functions below.
--    Starting or accepting never changes a role, packs or anything else on the membership.
-- 2. Refused (MLMC*): the record already has a login (a worker membership, a PIN login, an open
--    worker invite, or another membership linked); the manager login is already linked; the
--    record has ended; a person starting a link to their own login, or unlinking their own.
-- 3. Unlink: owner or super admin only, never their own, and never while the person has a punch
--    today or a clock-in still open from the last 20 hours. Clears `memberships.worker_id`.
-- 4. A guard on memberships: a manager membership (any role but worker) gets a worker record only
--    with an accepted link for exactly that membership and record (MLMC9). An owner or super admin
--    may now hold a linked record (MLOW3 relaxed for an accepted link to an email login; a worker's
--    PIN login is still never an owner or super admin).
-- 5. Clock-in: private.record_punch, private.my_clock_context, private.attach_punch_selfie and
--    private.accept_worker_consent (the location and selfie notices) accept the caller's
--    membership with worker_id set, whatever its role, not only role 'worker'. Each is restated
--    from its latest definition with only that change: the geofence, accuracy, shift matching,
--    idempotency, device time, office rules, notices and rate limits are kept exactly. Everything
--    that already read private.my_worker_ids() (own punches, shifts, timesheets, leave, payslips
--    through my_payslips, "never your own day, leave or payroll line") now treats the linked
--    record as the manager's own, as it does for a worker.
-- 6. Audit: every row change on the link table and on memberships by private.audit_row_change in
--    the same transaction. Areas (CR.4): People; a manager's own links stay readable whatever
--    their role shows. The clock-in itself is area-free (the worker app is unaffected by areas).
--
-- Error codes: MLMC1 the role can't start, cancel or unlink a link; MLMC2 no manager login with
-- that email in the company; MLMC3 the record already has a login; MLMC4 the manager login is
-- already linked; MLMC5 the record has ended; MLMC6 your own login or record; MLMC7 the link isn't
-- open (not found, not pending, expired, or not yours); MLMC8 a punch today or a clock-in still
-- open; MLMC9 a link row changed outside the rules, or a worker record set on a manager login
-- without an accepted link. Review fixes (5 Dec 2026): MLMCA more than 3 starts for a record in
-- a day; MLMCB the record's email changed in the last 7 days; MLMCC the person who started the
-- link no longer may; MLMCD asked through Lira; MLMCE only an owner links or unlinks an owner's
-- or super admin's login. Own pay (owner decision, 5 Dec 2026): MLPOA a payroll run with your own
-- pay approved or released without ticking "This run includes my own pay"; MLPOW your own pay
-- rate, pay items or tax inputs. Re-review fixes (5 Dec 2026): MLMCF the manager login's own
-- email changed in the last 7 days.

-- ---------------------------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------------------------

create table public.manager_clock_links (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  -- The manager's membership and login when the link started. No foreign key to memberships: a
  -- removed membership keeps its history here (the link is closed by a trigger).
  membership_id uuid not null,
  manager_user_id uuid not null,
  status text not null default 'pending'
    constraint manager_clock_links_status_value
      check (status in ('pending', 'accepted', 'cancelled', 'unlinked')),
  requested_by uuid not null,
  requested_at timestamptz not null default now(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  closed_at timestamptz,
  closed_by uuid,
  close_reason text
    constraint manager_clock_links_close_reason_value check (close_reason in (
      'cancelled', 'declined', 'expired', 'unlinked', 'membership_removed'
    )),
  updated_at timestamptz not null default now(),
  constraint manager_clock_links_organisation_id_id_key unique (organisation_id, id),
  constraint manager_clock_links_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint manager_clock_links_expiry check (expires_at > requested_at),
  constraint manager_clock_links_state check (
    (status = 'pending' and accepted_at is null and closed_at is null and close_reason is null)
    or (status = 'accepted' and accepted_at is not null and closed_at is null
      and close_reason is null)
    or (status = 'cancelled' and accepted_at is null and closed_at is not null
      and close_reason in ('cancelled', 'declined', 'expired', 'membership_removed'))
    or (status = 'unlinked' and accepted_at is not null and closed_at is not null
      and close_reason in ('unlinked', 'membership_removed'))
  )
);

-- At most one open link (pending or accepted) per employee record and per manager login.
create unique index manager_clock_links_open_worker_key
  on public.manager_clock_links (worker_id) where status in ('pending', 'accepted');
create unique index manager_clock_links_open_membership_key
  on public.manager_clock_links (membership_id) where status in ('pending', 'accepted');
create index manager_clock_links_org_idx
  on public.manager_clock_links (organisation_id, requested_at desc);
create index manager_clock_links_manager_idx
  on public.manager_clock_links (manager_user_id) where status = 'pending';

comment on table public.manager_clock_links is
  'Slice MC.1: a manager login linked to their own employee record so they clock in from the manager app. Started by an owner, super admin, HR or admin; accepted by the manager; unlinked by an owner or super admin. Rows are never deleted; status moves forward only.';

-- BEFORE INSERT/UPDATE/DELETE: never deleted; inserted pending; the request columns never change;
-- status moves forward only (pending -> accepted or cancelled, accepted -> unlinked).
create function private.manager_clock_links_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception 'Clock-in links are kept as history and can''t be deleted.'
      using errcode = 'MLMC9';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'pending' or new.accepted_at is not null or new.closed_at is not null then
      raise exception 'A clock-in link starts as pending.' using errcode = 'MLMC9';
    end if;
    return new;
  end if;
  if (new.id, new.organisation_id, new.worker_id, new.membership_id, new.manager_user_id,
      new.requested_by, new.requested_at, new.expires_at)
    is distinct from (old.id, old.organisation_id, old.worker_id, old.membership_id,
      old.manager_user_id, old.requested_by, old.requested_at, old.expires_at) then
    raise exception 'A clock-in link''s request never changes.' using errcode = 'MLMC9';
  end if;
  if not (
    (old.status = 'pending' and new.status in ('accepted', 'cancelled'))
    or (old.status = 'accepted' and new.status = 'unlinked')
  ) then
    raise exception 'A clock-in link moves forward only.' using errcode = 'MLMC9';
  end if;
  if old.accepted_at is not null and new.accepted_at is distinct from old.accepted_at then
    raise exception 'A clock-in link''s acceptance never changes.' using errcode = 'MLMC9';
  end if;
  return new;
end;
$$;

revoke all on function private.manager_clock_links_guard() from public, anon, authenticated;

create trigger manager_clock_links_guard
  before insert or update or delete on public.manager_clock_links
  for each row execute function private.manager_clock_links_guard();
alter table public.manager_clock_links enable always trigger manager_clock_links_guard;
create trigger manager_clock_links_no_truncate
  before truncate on public.manager_clock_links
  for each statement execute function private.manager_clock_links_guard();
create trigger manager_clock_links_set_updated_at before update on public.manager_clock_links
  for each row execute function private.set_updated_at();
create trigger manager_clock_links_audit
  after insert or update or delete on public.manager_clock_links
  for each row execute function private.audit_row_change();

alter table public.manager_clock_links enable row level security;

-- The starters (owner, super admin, admin, HR) read the company's links; a manager reads their
-- own. Nobody writes through the Data API: the functions below write as their owner.
create policy manager_clock_links_select on public.manager_clock_links for select to authenticated
  using (
    organisation_id in (select private.user_org_ids())
    and (
      organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'admin', 'hr']))
      or manager_user_id = (select private.session_uid())
    )
  );
create policy manager_clock_links_no_insert on public.manager_clock_links for insert
  to authenticated with check (false);
create policy manager_clock_links_no_update on public.manager_clock_links for update
  to authenticated using (false) with check (false);
create policy manager_clock_links_no_delete on public.manager_clock_links for delete
  to authenticated using (false);

revoke all on table public.manager_clock_links from anon, authenticated;
grant select on table public.manager_clock_links to authenticated;

-- Areas (CR.4): People. Written only by the definer functions below (which check the area), so
-- no write guard; a manager's own links stay readable whatever their role shows.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('manager_clock_links', '{people}', null, null, false, null);

create policy manager_clock_links_area on public.manager_clock_links as restrictive for select
  to authenticated
  using (
    organisation_id not in (select private.hidden_area_org_ids(array['people']))
    or manager_user_id = (select private.session_uid())
  );

-- ---------------------------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------------------------

-- The packs that start and cancel a link (owner decision 1): owner, super admin, HR or admin.
create function private.manager_clock_link_starter_packs()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['owner', 'super_admin', 'admin', 'hr']
$$;

revoke all on function private.manager_clock_link_starter_packs() from public, anon;
grant execute on function private.manager_clock_link_starter_packs() to authenticated, service_role;

-- The manager login in the company whose confirmed sign-in email equals the employee record's
-- email (trimmed, any case): a membership holding a manager pack, never a worker's PIN login.
-- Null when there is none (or no email on the record).
create function private.manager_clock_candidate(p_organisation_id uuid, p_worker_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.id
  from public.workers w
  join public.memberships m on m.organisation_id = w.organisation_id
  join auth.users u on u.id = m.user_id
  where w.organisation_id = p_organisation_id
    and w.id = p_worker_id
    and nullif(btrim(w.email), '') is not null
    and u.email is not null
    and u.email_confirmed_at is not null
    -- Review fix (security M3): plain ASCII addresses only, so no look-alike letters match.
    and btrim(w.email) ~ '^[!-~]+$'
    and btrim(u.email) ~ '^[!-~]+$'
    and lower(btrim(u.email)) = lower(btrim(w.email))
    and m.role <> 'worker'
    and m.packs && private.manager_packs()
    and not private.is_worker_login(m.user_id)
  order by m.created_at, m.id
  limit 1
$$;

revoke all on function private.manager_clock_candidate(uuid, uuid) from public, anon, authenticated;

-- True when the employee record already has a login of its own: a membership linked to it (a
-- worker's, or another manager's), a PIN login, or an open worker invite.
create function private.worker_has_login(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
      select 1 from public.memberships m
      where m.organisation_id = p_organisation_id and m.worker_id = p_worker_id
    )
    or exists (
      select 1 from public.worker_credentials c
      where c.organisation_id = p_organisation_id and c.worker_id = p_worker_id
    )
    or exists (
      select 1 from public.worker_invites i
      where i.organisation_id = p_organisation_id and i.worker_id = p_worker_id
        and i.used_at is null and i.revoked_at is null and i.expires_at > now()
    )
$$;

revoke all on function private.worker_has_login(uuid, uuid) from public, anon, authenticated;

-- True when the membership is a manager login whose worker record came from an accepted
-- clock-in link for exactly that membership, login and record (review fix, security L2).
create function private.membership_clock_linked(p_membership_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    join public.manager_clock_links l
      on l.membership_id = m.id
     and l.organisation_id = m.organisation_id
     and l.worker_id = m.worker_id
     and l.manager_user_id = m.user_id
     and l.status = 'accepted'
    where m.id = p_membership_id
      and m.role <> 'worker'
  )
$$;

revoke all on function private.membership_clock_linked(uuid) from public, anon, authenticated;

-- The clock-in paths take a membership's worker record only from a worker's own login, or from a
-- manager login with an accepted link (security L2 / money L3). A manager membership holding a
-- worker record any other way (the secret key, test set-up) never clocks in through it.
create function private.membership_may_clock(p_membership_id uuid, p_is_worker boolean)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(p_is_worker, false) or private.membership_clock_linked(p_membership_id)
$$;

revoke all on function private.membership_may_clock(uuid, boolean) from public, anon, authenticated;

-- The caller's identity for "never your own" refusals (money review M2): every worker record
-- their logins hold now, and every record they were ever linked to by a clock-in link (accepted
-- or since unlinked). Only refusals use it; reads keep private.my_worker_ids(), the records held
-- now, so an unlinked manager reads nothing of the old record.
create function private.identity_worker_ids_for(p_user_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.worker_id
  from public.memberships m
  where m.user_id = p_user_id
    and m.worker_id is not null
  union
  select l.worker_id
  from public.manager_clock_links l
  where l.manager_user_id = p_user_id
    and l.status in ('accepted', 'unlinked')
$$;

revoke all on function private.identity_worker_ids_for(uuid) from public, anon, authenticated;

-- Re-review money L2: refusals fail closed, so the identity is the request's user even when the
-- session isn't trusted (private.session_uid() is null then).
create function private.my_identity_worker_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select private.identity_worker_ids_for(coalesce((select private.session_uid()), auth.uid()))
$$;

revoke all on function private.my_identity_worker_ids() from public, anon;
grant execute on function private.my_identity_worker_ids() to authenticated, service_role;

-- A request made through Lira (security L7): links are made on screen only.
create function private.assert_clock_link_not_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Clock-in links are made on screen, not through Lira.' using errcode = 'MLMCD';
  end if;
end;
$$;

revoke all on function private.assert_clock_link_not_lira() from public, anon, authenticated;

-- True when the employee record's email changed in the last 7 days (security M3), from the audit
-- log of the workers table. Re-review L-C: a record added in the last 7 days counts too.
create function private.worker_email_changed_recently(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.audit_log a
    where a.organisation_id = p_organisation_id
      and a.entity = 'workers'
      and a.entity_id = p_worker_id
      and a.at > now() - interval '7 days'
      and (
        a.action = 'workers.insert'
        or (
          a.action = 'workers.update'
          and lower(btrim(coalesce(a.before ->> 'email', '')))
            is distinct from lower(btrim(coalesce(a.after ->> 'email', '')))
        )
      )
  )
$$;

revoke all on function private.worker_email_changed_recently(uuid, uuid)
  from public, anon, authenticated;

-- Re-review L-D: true when the login's own email changed (or a change was asked for) in the last
-- 7 days.
create function private.login_email_changed_recently(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from auth.users u
    where u.id = p_user_id
      and u.email_change_sent_at is not null
      and u.email_change_sent_at > now() - interval '7 days'
  )
$$;

revoke all on function private.login_email_changed_recently(uuid)
  from public, anon, authenticated;

-- The caller's own worker record in the company for clock-in and its notices: a worker's own
-- login or a manager's linked login (slice MC.1), or an error. As private.my_worker_in, which
-- the worker app's other functions keep using unchanged.
create function private.my_clock_worker_in(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_status public.worker_status;
begin
  select m.worker_id, w.status into v_worker, v_status
  from public.memberships m
  join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  where m.organisation_id = p_organisation_id
    and m.user_id = (select private.session_uid())
    and m.worker_id is not null
    and private.membership_may_clock(m.id, m.role = 'worker');
  if v_worker is null then
    raise exception 'Only the employee can do this, signed in to their own login.'
      using errcode = 'MLCN1';
  end if;
  if v_status = 'ended' then
    raise exception 'You have left this company.' using errcode = 'MLCN2';
  end if;
  return v_worker;
end;
$$;

revoke all on function private.my_clock_worker_in(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Memberships: a manager's worker record only through an accepted link
-- ---------------------------------------------------------------------------------------------

-- BEFORE INSERT OR UPDATE on memberships: a manager membership (any role but worker) gets a
-- worker record, or a different one, only with an accepted link for exactly that membership and
-- record. Every write made for a signed-in user (only the definer functions can write the column
-- for one: signed-in users have no update grant on it) is checked. A write with no signed-in user
-- (the secret key, a migration, test set-up, which already makes line managers and HR with worker
-- records) passes for roles other than owner and super admin; those two still need the link
-- (memberships_owner_not_worker, and the secret key never writes them at all). A signed-out
-- request with any other JWT role never passes (review fix, security L1). Such a record never
-- clocks in (private.membership_may_clock).
create function private.memberships_manager_worker_link()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  -- The request's JWT role (both settings PostgREST may use); null with no request at all.
  v_jwt_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  );
begin
  if new.role = 'worker' or new.worker_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.worker_id is not distinct from old.worker_id then
    return new;
  end if;
  -- Review fix (security L1): only the secret key, or no request at all (a migration, test
  -- set-up as the table owner), skips the link, and never for an owner or super admin.
  if auth.uid() is null
    and (current_user = 'service_role' or v_jwt_role is null or v_jwt_role = 'service_role')
    and new.role::text not in ('owner', 'super_admin') then
    return new;
  end if;
  if not exists (
    select 1 from public.manager_clock_links l
    where l.organisation_id = new.organisation_id
      and l.membership_id = new.id
      and l.worker_id = new.worker_id
      and l.manager_user_id = new.user_id
      and l.status = 'accepted'
  ) then
    raise exception 'A manager login gets an employee record only when they accept the link.'
      using errcode = 'MLMC9';
  end if;
  return new;
end;
$$;

revoke all on function private.memberships_manager_worker_link() from public, anon, authenticated;

create trigger memberships_manager_worker_link
  before insert or update on public.memberships
  for each row execute function private.memberships_manager_worker_link();
alter table public.memberships enable always trigger memberships_manager_worker_link;

-- Was 20261204180100_membership_packs.sql: no worker sign-in is an owner, nor a super admin. Now
-- an owner or super admin may hold an employee record they accepted a clock-in link for (slice
-- MC.1); a worker's PIN login never is one, and no other worker record is allowed.
create or replace function private.memberships_owner_not_worker()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.role::text in ('owner', 'super_admin')
    and (
      private.is_worker_login(new.user_id)
      or (new.worker_id is not null and not exists (
        select 1 from public.manager_clock_links l
        where l.organisation_id = new.organisation_id
          and l.membership_id = new.id
          and l.worker_id = new.worker_id
          and l.manager_user_id = new.user_id
          and l.status = 'accepted'
      ))
    ) then
    raise exception 'a worker can''t be an owner or a super admin' using errcode = 'MLOW3';
  end if;
  return new;
end;
$$;

-- AFTER DELETE on memberships: a removed manager's open link closes (pending: cancelled; accepted:
-- unlinked), so the record can be linked again. The record's history stays. Review fix (security
-- M3): AFTER DELETE or UPDATE, a removed or demoted starter's waiting links (no longer
-- owner, super admin, admin or HR in the company) are cancelled.
create function private.memberships_close_clock_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and old.role <> 'worker' then
    update public.manager_clock_links l
    set status = case when l.status = 'accepted' then 'unlinked' else 'cancelled' end,
      closed_at = now(),
      closed_by = auth.uid(),
      close_reason = 'membership_removed'
    where l.membership_id = old.id and l.status in ('pending', 'accepted');
  end if;
  if not (old.packs::text[] && private.manager_clock_link_starter_packs()) then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    if new.packs::text[] && private.manager_clock_link_starter_packs() then
      return null;
    end if;
  end if;
  update public.manager_clock_links l
  set status = 'cancelled', closed_at = now(), closed_by = auth.uid(), close_reason = 'cancelled'
  where l.organisation_id = old.organisation_id
    and l.requested_by = old.user_id
    and l.status = 'pending';
  return null;
end;
$$;

revoke all on function private.memberships_close_clock_link() from public, anon, authenticated;

create trigger memberships_close_clock_link
  after delete or update on public.memberships
  for each row execute function private.memberships_close_clock_link();
alter table public.memberships enable always trigger memberships_close_clock_link;

-- ---------------------------------------------------------------------------------------------
-- 4. Start, accept, cancel or decline, unlink
-- ---------------------------------------------------------------------------------------------

-- An owner, super admin, HR or admin starts a link for an employee record whose email is a
-- manager login's in the company. Returns {link_id, expires_at}. The server then emails the
-- manager (one email per link, inside the shared caps).
create function private.start_manager_clock_link(p_organisation_id uuid, p_worker_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_worker public.workers;
  v_membership public.memberships;
  v_candidate uuid;
  v_id uuid;
  v_expires timestamptz := now() + interval '14 days';
begin
  if v_uid is null or p_organisation_id is null or p_worker_id is null
    or not private.has_role(p_organisation_id, private.manager_clock_link_starter_packs()) then
    raise exception 'Only an owner, super admin, HR or admin can link a manager login.'
      using errcode = 'MLMC1';
  end if;
  perform private.assert_clock_link_not_lira();
  perform private.assert_area_visible(p_organisation_id, 'people');
  perform pg_advisory_xact_lock(hashtextextended('manager_clock_link:' || p_worker_id::text, 0));
  -- Review fix (security L6): at most 3 starts for a record in a day.
  if (
    select count(*) from public.manager_clock_links l
    where l.organisation_id = p_organisation_id and l.worker_id = p_worker_id
      and l.requested_at > now() - interval '1 day'
  ) >= 3 then
    raise exception 'This record was asked to link 3 times today. Try again tomorrow.'
      using errcode = 'MLMCA';
  end if;

  select w.* into v_worker
  from public.workers w
  where w.organisation_id = p_organisation_id and w.id = p_worker_id
  for share;
  if not found then
    raise exception 'That employee wasn''t found.' using errcode = 'MLMC7';
  end if;
  if v_worker.status = 'ended' then
    raise exception 'This employee has left, so their record can''t be linked.'
      using errcode = 'MLMC5';
  end if;
  if p_worker_id in (select private.my_worker_ids()) then
    raise exception 'You can''t link your own record. Ask another owner, HR or admin.'
      using errcode = 'MLMC6';
  end if;

  -- Pending links past their 14 days close first, so they never block a new one.
  update public.manager_clock_links l
  set status = 'cancelled', closed_at = now(), closed_by = null, close_reason = 'expired'
  where l.organisation_id = p_organisation_id and l.worker_id = p_worker_id
    and l.status = 'pending' and l.expires_at <= now();

  if exists (
    select 1 from public.manager_clock_links l
    where l.worker_id = p_worker_id and l.status in ('pending', 'accepted')
  ) or private.worker_has_login(p_organisation_id, p_worker_id) then
    raise exception 'This employee already has a login of their own.' using errcode = 'MLMC3';
  end if;

  v_candidate := private.manager_clock_candidate(p_organisation_id, p_worker_id);
  if v_candidate is null then
    raise exception 'No manager login in this company signs in with this employee''s email.'
      using errcode = 'MLMC2';
  end if;
  select m.* into v_membership from public.memberships m where m.id = v_candidate for update;
  if v_membership.user_id = v_uid then
    raise exception 'You can''t link your own login. Ask another owner, HR or admin.'
      using errcode = 'MLMC6';
  end if;
  -- Review fix (security M2): an owner's or super admin's login is linked by an owner only.
  if v_membership.role::text in ('owner', 'super_admin') and not private.is_owner(p_organisation_id)
  then
    raise exception 'Only an owner can link an owner''s or super admin''s login.'
      using errcode = 'MLMCE';
  end if;
  if v_membership.worker_id is not null then
    raise exception 'That manager login is already linked to an employee record.'
      using errcode = 'MLMC4';
  end if;
  update public.manager_clock_links l
  set status = 'cancelled', closed_at = now(), closed_by = null, close_reason = 'expired'
  where l.membership_id = v_membership.id and l.status = 'pending' and l.expires_at <= now();
  if exists (
    select 1 from public.manager_clock_links l
    where l.membership_id = v_membership.id and l.status in ('pending', 'accepted')
  ) then
    raise exception 'That manager login already has a link waiting.' using errcode = 'MLMC4';
  end if;
  -- Review fix (security M3): never while the record's email changed in the last 7 days.
  if private.worker_email_changed_recently(p_organisation_id, p_worker_id) then
    raise exception 'This employee record is new or its email changed in the last 7 days. Link it after that.'
      using errcode = 'MLMCB';
  end if;
  -- Re-review L-D: nor while the manager login's own email changed in the last 7 days.
  if private.login_email_changed_recently(v_membership.user_id) then
    raise exception 'That manager login''s email changed in the last 7 days. Link it after that.'
      using errcode = 'MLMCF';
  end if;

  insert into public.manager_clock_links (
    organisation_id, worker_id, membership_id, manager_user_id, requested_by, expires_at
  ) values (
    p_organisation_id, p_worker_id, v_membership.id, v_membership.user_id, v_uid, v_expires
  )
  returning id into v_id;
  return jsonb_build_object('link_id', v_id, 'expires_at', v_expires);
end;
$$;

-- The manager accepts their own pending link, once, signed in. Sets memberships.worker_id on
-- their membership; nothing else on it changes. Every start check is made again.
create function private.accept_manager_clock_link(p_link_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_link public.manager_clock_links;
  v_membership public.memberships;
  v_status public.worker_status;
begin
  if v_uid is null or p_link_id is null then
    raise exception 'Sign in to accept this link.' using errcode = '42501';
  end if;
  perform private.assert_clock_link_not_lira();
  select l.* into v_link from public.manager_clock_links l where l.id = p_link_id;
  if not found or v_link.manager_user_id <> v_uid then
    raise exception 'This link wasn''t found.' using errcode = 'MLMC7';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('manager_clock_link:' || v_link.worker_id::text, 0));
  select l.* into v_link from public.manager_clock_links l where l.id = p_link_id for update;
  if v_link.status <> 'pending' then
    raise exception 'This link isn''t waiting any more.' using errcode = 'MLMC7';
  end if;
  if v_link.expires_at <= now() then
    raise exception 'This link has expired. Ask HR to start it again.' using errcode = 'MLMC7';
  end if;

  select m.* into v_membership
  from public.memberships m
  where m.id = v_link.membership_id and m.organisation_id = v_link.organisation_id
    and m.user_id = v_uid
  for update;
  if not found or v_membership.role = 'worker'
    or not (v_membership.packs && private.manager_packs()) then
    raise exception 'This link wasn''t found.' using errcode = 'MLMC7';
  end if;
  if v_membership.worker_id is not null then
    raise exception 'Your login is already linked to an employee record.' using errcode = 'MLMC4';
  end if;
  select w.status into v_status
  from public.workers w
  where w.organisation_id = v_link.organisation_id and w.id = v_link.worker_id
  for share;
  if v_status is null then
    raise exception 'This link wasn''t found.' using errcode = 'MLMC7';
  end if;
  if v_status = 'ended' then
    raise exception 'This employee record has ended, so it can''t be linked.'
      using errcode = 'MLMC5';
  end if;
  if private.worker_has_login(v_link.organisation_id, v_link.worker_id) then
    raise exception 'This employee record already has a login of its own.' using errcode = 'MLMC3';
  end if;
  -- The email still matches this login (HR may have changed the record since).
  if private.manager_clock_candidate(v_link.organisation_id, v_link.worker_id)
    is distinct from v_membership.id then
    raise exception 'The employee record''s email no longer matches your login. Ask HR.'
      using errcode = 'MLMC2';
  end if;
  -- Review fixes (security M3, M2): the email hasn't changed in the last 7 days; the person who
  -- started it still is an owner, super admin, admin or HR here (an owner, for an owner's or
  -- super admin's login).
  if private.worker_email_changed_recently(v_link.organisation_id, v_link.worker_id) then
    raise exception 'This employee record is new or its email changed in the last 7 days. Ask HR to start it again after that.'
      using errcode = 'MLMCB';
  end if;
  if private.login_email_changed_recently(v_uid) then
    raise exception 'Your login''s email changed in the last 7 days. Ask HR to start it again after that.'
      using errcode = 'MLMCF';
  end if;
  if not exists (
    select 1 from public.memberships s
    where s.organisation_id = v_link.organisation_id
      and s.user_id = v_link.requested_by
      and s.packs::text[] && case
        when v_membership.role::text in ('owner', 'super_admin') then array['owner']
        else private.manager_clock_link_starter_packs()
      end
  ) then
    raise exception 'The person who asked can''t link logins any more. Ask HR to start it again.'
      using errcode = 'MLMCC';
  end if;

  update public.manager_clock_links
  set status = 'accepted', accepted_at = now()
  where id = v_link.id;
  update public.memberships
  set worker_id = v_link.worker_id
  where id = v_membership.id;
  return jsonb_build_object(
    'link_id', v_link.id,
    'organisation_id', v_link.organisation_id,
    'worker_id', v_link.worker_id
  );
end;
$$;

-- Closes a pending link: the manager it names declines it, or an owner, super admin, HR or admin
-- (who sees People) cancels it.
create function private.cancel_manager_clock_link(p_organisation_id uuid, p_link_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_link public.manager_clock_links;
  v_reason text;
begin
  if v_uid is null or p_organisation_id is null or p_link_id is null then
    raise exception 'Sign in to do this.' using errcode = '42501';
  end if;
  select l.* into v_link
  from public.manager_clock_links l
  where l.organisation_id = p_organisation_id and l.id = p_link_id;
  if not found then
    raise exception 'This link wasn''t found.' using errcode = 'MLMC7';
  end if;
  if v_link.manager_user_id = v_uid then
    v_reason := 'declined';
  elsif private.has_role(p_organisation_id, private.manager_clock_link_starter_packs()) then
    perform private.assert_area_visible(p_organisation_id, 'people');
    v_reason := 'cancelled';
  else
    raise exception 'Only an owner, super admin, HR or admin can cancel this link.'
      using errcode = 'MLMC1';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('manager_clock_link:' || v_link.worker_id::text, 0));
  select l.* into v_link from public.manager_clock_links l where l.id = p_link_id for update;
  if v_link.status <> 'pending' then
    raise exception 'This link isn''t waiting any more.' using errcode = 'MLMC7';
  end if;
  update public.manager_clock_links
  set status = 'cancelled', closed_at = now(), closed_by = v_uid, close_reason = v_reason
  where id = v_link.id;
end;
$$;

-- An owner or super admin unlinks a manager login from their employee record: never their own,
-- and never while the person has a punch today or a clock-in still open from the last 20 hours.
create function private.unlink_manager_clock_link(p_organisation_id uuid, p_worker_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_link public.manager_clock_links;
  v_membership public.memberships;
  v_zone text;
  v_last public.punches;
begin
  if v_uid is null or p_organisation_id is null or p_worker_id is null
    or not private.acts_as_owner(p_organisation_id) then
    raise exception 'Only an owner or super admin can unlink a manager login.'
      using errcode = 'MLMC1';
  end if;
  perform private.assert_clock_link_not_lira();
  -- Review fix (security L4): People is shown to the caller's role.
  perform private.assert_area_visible(p_organisation_id, 'people');
  perform pg_advisory_xact_lock(hashtextextended('manager_clock_link:' || p_worker_id::text, 0));
  -- One punch at a time per worker (record_punch takes the same lock), so no punch lands between
  -- the check below and the unlink.
  perform pg_advisory_xact_lock(hashtextextended('punches:' || p_worker_id::text, 0));
  select l.* into v_link
  from public.manager_clock_links l
  where l.organisation_id = p_organisation_id and l.worker_id = p_worker_id
    and l.status = 'accepted'
  for update;
  if not found then
    raise exception 'This employee record isn''t linked to a manager login.'
      using errcode = 'MLMC7';
  end if;
  select m.* into v_membership
  from public.memberships m
  where m.id = v_link.membership_id and m.organisation_id = p_organisation_id
  for update;
  if v_membership.user_id = v_uid or p_worker_id in (select private.my_worker_ids()) then
    raise exception 'You can''t unlink your own login. Ask another owner.' using errcode = 'MLMC6';
  end if;
  -- Review fix (security M2): an owner's or super admin's login is unlinked by an owner only.
  if v_membership.role::text in ('owner', 'super_admin') and not private.is_owner(p_organisation_id)
  then
    raise exception 'Only an owner can unlink an owner''s or super admin''s login.'
      using errcode = 'MLMCE';
  end if;

  select coalesce(o.timezone, 'Africa/Lagos') into v_zone
  from public.organisations o where o.id = p_organisation_id;
  if exists (
    select 1 from public.punches p
    where p.organisation_id = p_organisation_id and p.worker_id = p_worker_id
      and p.kind in ('in', 'out')
      and (p.recorded_at at time zone v_zone)::date = private.org_today(p_organisation_id)
  ) then
    raise exception 'They have clocked in or out today. Unlink tomorrow.' using errcode = 'MLMC8';
  end if;
  select p.* into v_last
  from public.punches p
  where p.organisation_id = p_organisation_id and p.worker_id = p_worker_id
    and p.kind in ('in', 'out')
  order by p.recorded_at desc, p.created_at desc
  limit 1;
  if v_last.kind = 'in' and v_last.recorded_at > now() - interval '20 hours' then
    raise exception 'They are still clocked in. Unlink after they clock out.' using errcode = 'MLMC8';
  end if;

  update public.manager_clock_links
  set status = 'unlinked', closed_at = now(), closed_by = v_uid, close_reason = 'unlinked'
  where id = v_link.id;
  if v_membership.id is not null and v_membership.worker_id = p_worker_id then
    update public.memberships set worker_id = null where id = v_membership.id;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Reads
-- ---------------------------------------------------------------------------------------------

-- For the employee page (owner, super admin, admin and HR, who see People): what the record's
-- link looks like now. `state` is one of linked, pending, eligible, no_match, has_login,
-- manager_linked, self, ended. The manager's name only, never their email.
create function private.manager_clock_link_state(p_organisation_id uuid, p_worker_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_status public.worker_status;
  v_link public.manager_clock_links;
  v_candidate public.memberships;
  v_candidate_id uuid;
  v_name text;
begin
  if v_uid is null or p_organisation_id is null or p_worker_id is null
    or not private.has_role(p_organisation_id, private.manager_clock_link_starter_packs()) then
    raise exception 'Only an owner, super admin, HR or admin can see this.' using errcode = 'MLMC1';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'people');
  select w.status into v_status
  from public.workers w
  where w.organisation_id = p_organisation_id and w.id = p_worker_id;
  if v_status is null then
    return null;
  end if;

  select l.* into v_link
  from public.manager_clock_links l
  where l.organisation_id = p_organisation_id and l.worker_id = p_worker_id
    and (l.status = 'accepted' or (l.status = 'pending' and l.expires_at > now()))
  order by l.requested_at desc
  limit 1;
  if found then
    select p.full_name into v_name from public.profiles p where p.user_id = v_link.manager_user_id;
    return jsonb_build_object(
      'state', case v_link.status when 'accepted' then 'linked' else 'pending' end,
      'link_id', v_link.id,
      'manager_name', v_name,
      'expires_at', v_link.expires_at,
      'accepted_at', v_link.accepted_at,
      'self', v_link.manager_user_id = v_uid
    );
  end if;

  if v_status = 'ended' then
    return jsonb_build_object('state', 'ended');
  end if;
  if private.worker_has_login(p_organisation_id, p_worker_id) then
    return jsonb_build_object('state', 'has_login');
  end if;
  v_candidate_id := private.manager_clock_candidate(p_organisation_id, p_worker_id);
  if v_candidate_id is null then
    return jsonb_build_object('state', 'no_match');
  end if;
  select m.* into v_candidate from public.memberships m where m.id = v_candidate_id;
  select p.full_name into v_name from public.profiles p where p.user_id = v_candidate.user_id;
  if v_candidate.user_id = v_uid or p_worker_id in (select private.my_worker_ids()) then
    return jsonb_build_object('state', 'self', 'manager_name', v_name);
  end if;
  if v_candidate.worker_id is not null then
    return jsonb_build_object('state', 'manager_linked', 'manager_name', v_name);
  end if;
  return jsonb_build_object('state', 'eligible', 'manager_name', v_name);
end;
$$;

-- The signed-in manager's links waiting for them (not expired), with the company, the record's
-- name and staff ID, and who started it. For the accept screen.
create function private.my_manager_clock_links()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', l.id,
      'organisation_id', l.organisation_id,
      'organisation_name', o.name,
      'worker_name', btrim(w.first_name || ' ' || w.last_name),
      'staff_id', w.staff_id,
      'requested_by_name', rp.full_name,
      'requested_at', l.requested_at,
      'expires_at', l.expires_at
    ) order by l.requested_at desc), '[]'::jsonb)
  from public.manager_clock_links l
  join public.organisations o on o.id = l.organisation_id
  join public.workers w on w.organisation_id = l.organisation_id and w.id = l.worker_id
  left join public.profiles rp on rp.user_id = l.requested_by
  where (select private.session_uid()) is not null
    and l.manager_user_id = (select private.session_uid())
    and l.status = 'pending'
    and l.expires_at > now()
    and exists (
      select 1 from public.memberships m
      where m.id = l.membership_id and m.user_id = l.manager_user_id
    )
$$;

-- Secret key only: what the link email needs (the server emails the manager after a start).
create function private.manager_clock_link_email(p_link_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only the server sends link emails.' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object(
      'link_id', l.id,
      'organisation_id', l.organisation_id,
      'organisation_name', o.name,
      'manager_user_id', l.manager_user_id,
      'manager_name', mp.full_name,
      'worker_name', btrim(w.first_name || ' ' || w.last_name),
      'staff_id', w.staff_id,
      'requested_by_name', rp.full_name,
      'expires_at', l.expires_at
    )
    from public.manager_clock_links l
    join public.organisations o on o.id = l.organisation_id
    join public.workers w on w.organisation_id = l.organisation_id and w.id = l.worker_id
    left join public.profiles mp on mp.user_id = l.manager_user_id
    left join public.profiles rp on rp.user_id = l.requested_by
    where l.id = p_link_id and l.status = 'pending'
  );
end;
$$;

revoke all on function private.start_manager_clock_link(uuid, uuid) from public, anon;
revoke all on function private.accept_manager_clock_link(uuid) from public, anon;
revoke all on function private.cancel_manager_clock_link(uuid, uuid) from public, anon;
revoke all on function private.unlink_manager_clock_link(uuid, uuid) from public, anon;
revoke all on function private.manager_clock_link_state(uuid, uuid) from public, anon;
revoke all on function private.my_manager_clock_links() from public, anon;
revoke all on function private.manager_clock_link_email(uuid) from public, anon, authenticated;
grant execute on function private.start_manager_clock_link(uuid, uuid) to authenticated;
grant execute on function private.accept_manager_clock_link(uuid) to authenticated;
grant execute on function private.cancel_manager_clock_link(uuid, uuid) to authenticated;
grant execute on function private.unlink_manager_clock_link(uuid, uuid) to authenticated;
grant execute on function private.manager_clock_link_state(uuid, uuid) to authenticated;
grant execute on function private.my_manager_clock_links() to authenticated;
grant execute on function private.manager_clock_link_email(uuid) to service_role;

-- The Data API names (invoker wrappers).
create function public.start_manager_clock_link(p_organisation_id uuid, p_worker_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$ select private.start_manager_clock_link(p_organisation_id, p_worker_id) $$;

create function public.accept_manager_clock_link(p_link_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$ select private.accept_manager_clock_link(p_link_id) $$;

create function public.cancel_manager_clock_link(p_organisation_id uuid, p_link_id uuid)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$ select private.cancel_manager_clock_link(p_organisation_id, p_link_id) $$;

create function public.unlink_manager_clock_link(p_organisation_id uuid, p_worker_id uuid)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$ select private.unlink_manager_clock_link(p_organisation_id, p_worker_id) $$;

create function public.manager_clock_link_state(p_organisation_id uuid, p_worker_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.manager_clock_link_state(p_organisation_id, p_worker_id) $$;

create function public.my_manager_clock_links()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.my_manager_clock_links() $$;

create function public.manager_clock_link_email(p_link_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.manager_clock_link_email(p_link_id) $$;

revoke all on function public.start_manager_clock_link(uuid, uuid) from public, anon;
revoke all on function public.accept_manager_clock_link(uuid) from public, anon;
revoke all on function public.cancel_manager_clock_link(uuid, uuid) from public, anon;
revoke all on function public.unlink_manager_clock_link(uuid, uuid) from public, anon;
revoke all on function public.manager_clock_link_state(uuid, uuid) from public, anon;
revoke all on function public.my_manager_clock_links() from public, anon;
revoke all on function public.manager_clock_link_email(uuid) from public, anon, authenticated;
grant execute on function public.start_manager_clock_link(uuid, uuid) to authenticated;
grant execute on function public.accept_manager_clock_link(uuid) to authenticated;
grant execute on function public.cancel_manager_clock_link(uuid, uuid) to authenticated;
grant execute on function public.unlink_manager_clock_link(uuid, uuid) to authenticated;
grant execute on function public.manager_clock_link_state(uuid, uuid) to authenticated;
grant execute on function public.my_manager_clock_links() to authenticated;
grant execute on function public.manager_clock_link_email(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 6. Clock-in for a linked login (each restated from its latest definition; only the membership
--    lookup changes: worker_id set, whatever the role)
-- ---------------------------------------------------------------------------------------------


-- Was 20261204160000_office_rosters.sql. Slice MC.1: the caller's login is any membership with
-- worker_id set (a linked manager clocks in as their own record); every other check is unchanged.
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
    -- Slice MC.1: a worker's own login, or a manager login with an accepted clock-in link.
    and m.worker_id is not null
    and private.membership_may_clock(m.id, m.role = 'worker')
    and m.organisation_id = p_expected_organisation_id
    and m.worker_id = p_expected_worker_id;
  if v_worker is null then
    if exists (
      select 1 from public.memberships m
      where m.user_id = v_uid and m.worker_id is not null
        and private.membership_may_clock(m.id, m.role = 'worker')
    ) then
      raise exception 'This punch was saved by someone else on this phone.' using errcode = 'MLPU9';
    end if;
    raise exception 'Only an employee can clock in, signed in to their own login.' using errcode = 'MLPU1';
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
  -- Slice MC.1 (re-review L-E): a linked manager login has read the worker app notice (My time
  -- records it); a worker's own login is unchanged.
  if not exists (
    select 1 from public.memberships m
    where m.user_id = v_uid and m.organisation_id = v_org and m.worker_id = v_worker
      and m.role = 'worker'
  ) and not exists (
    select 1 from public.worker_consents c
    where c.organisation_id = v_org and c.worker_id = v_worker and c.kind = 'app_notice'
      and c.withdrawn_at is null
  ) then
    raise exception 'Read the notice on My time first.' using errcode = 'MLPU6';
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

-- Was 20261120220000_checkpoint_scans.sql. Slice MC.1: any membership with worker_id set.
create or replace function private.my_clock_context(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_today date;
  v_result jsonb;
begin
  select m.worker_id into v_worker
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = (select private.session_uid())
    -- Slice MC.1: a worker's own login, or a manager login with an accepted clock-in link.
    and m.worker_id is not null
    and private.membership_may_clock(m.id, m.role = 'worker');
  if v_worker is null then
    raise exception 'Only the worker can do this, signed in to the worker app.' using errcode = 'MLPU1';
  end if;
  v_today := private.org_today(p_organisation_id);

  with asg as (
    select a.id, a.shift_id, a.site_id, a.starts_at, a.ends_at, p.name as post_name
    from public.shift_assignments a
    join public.shifts s on s.organisation_id = a.organisation_id and s.id = a.shift_id
    join public.posts p on p.organisation_id = s.organisation_id and p.id = s.post_id
    where a.organisation_id = p_organisation_id and a.worker_id = v_worker
      and a.status = 'assigned'
      and a.ends_at > now() - interval '20 hours'
      and a.starts_at < now() + interval '24 hours'
    order by a.starts_at
    limit 6
  ),
  site_ids as (
    select asg.site_id as id from asg
    union
    select wa.site_id from public.worker_assignments wa
    where wa.organisation_id = p_organisation_id and wa.worker_id = v_worker
      and wa.site_id is not null
      and wa.effective_from <= v_today
      and (wa.effective_to is null or wa.effective_to >= v_today)
  ),
  last_punch as (
    select p.kind, p.recorded_at, p.site_id
    from public.punches p
    where p.organisation_id = p_organisation_id and p.worker_id = v_worker
      and p.kind in ('in', 'out')
    order by p.recorded_at desc, p.created_at desc
    limit 1
  )
  select jsonb_build_object(
    'worker_id', v_worker,
    'worker_status', (select w.status from public.workers w where w.id = v_worker),
    'shifts_enabled', private.org_shifts_enabled(p_organisation_id),
    'late_grace_minutes', (select o.late_grace_minutes from public.organisations o where o.id = p_organisation_id),
    'location_consent', private.worker_has_consent(p_organisation_id, v_worker, 'location'),
    'selfie_consent', private.worker_has_consent(p_organisation_id, v_worker, 'selfie'),
    'last_punch', (select to_jsonb(lp) from last_punch lp),
    'assignments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', asg.id, 'shift_id', asg.shift_id, 'site_id', asg.site_id,
        'starts_at', asg.starts_at, 'ends_at', asg.ends_at, 'post_name', asg.post_name
      ) order by asg.starts_at)
      from asg
    ), '[]'::jsonb),
    'sites', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id,
        'name', s.name,
        'centre_lat', extensions.st_y(extensions.geometry(s.centre)),
        'centre_lng', extensions.st_x(extensions.geometry(s.centre)),
        'radius_m', s.radius_m,
        'boundary', extensions.st_asgeojson(s.boundary, 7)::jsonb,
        'has_geofence', s.geofence is not null
      ) order by s.name)
      from public.sites s
      where s.organisation_id = p_organisation_id
        and s.id in (select site_ids.id from site_ids)
        and s.status = 'active'
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;


-- Was 20261120190000_punches.sql. Slice MC.1: the selfie's actor is any login linked to the record.
create or replace function private.attach_punch_selfie(p_punch_id uuid, p_actor uuid, p_path text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_punch public.punches;
  v_ext text;
  v_size bigint;
  v_mime text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only the server attaches selfies.' using errcode = '42501';
  end if;
  select p.* into v_punch from public.punches p where p.id = p_punch_id for update;
  if not found or p_actor is null or not exists (
    select 1 from public.memberships m
    -- Slice MC.1: a worker's own login, or a manager login with an accepted clock-in link.
    where m.user_id = p_actor and m.worker_id is not null
      and m.organisation_id = v_punch.organisation_id and m.worker_id = v_punch.worker_id
      and private.membership_may_clock(m.id, m.role = 'worker')
  ) then
    raise exception 'That punch wasn''t found.' using errcode = 'MLPS1';
  end if;
  if v_punch.kind <> 'in' or not v_punch.selfie_expected or v_punch.selfie_path is not null
    or v_punch.selfie_deleted_at is not null or v_punch.created_at < now() - interval '24 hours' then
    raise exception 'This punch doesn''t take a selfie now.' using errcode = 'MLPS1';
  end if;
  -- The consent may have been withdrawn since the punch (security review L1).
  if not private.worker_has_consent(v_punch.organisation_id, v_punch.worker_id, 'selfie') then
    raise exception 'The worker no longer agrees to selfies.' using errcode = 'MLPS1';
  end if;
  v_ext := substring(p_path from '\.(webp|jpg)$');
  if v_ext is null or p_path <> private.punch_selfie_path(v_punch, v_ext) then
    raise exception 'That isn''t this punch''s selfie.' using errcode = 'MLPS1';
  end if;
  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype' into v_size, v_mime
  from storage.objects o
  where o.bucket_id = 'punch-photos' and o.name = p_path;
  if v_size is null or v_size < 1 or v_size > 204800
    or v_mime is distinct from (case v_ext when 'webp' then 'image/webp' else 'image/jpeg' end) then
    raise exception 'The selfie isn''t in storage as stated.' using errcode = 'MLPS2';
  end if;
  perform set_config('metalira.audit_channel', 'worker_app', true);
  perform set_config('metalira.audit_actor', p_actor::text, true);
  update public.punches
  set selfie_path = p_path, selfie_uploaded_at = now()
  where id = v_punch.id;
end;
$$;

-- Was 20261206010000_pay_estimate.sql. Slice MC.1: a linked manager records their notice reading
-- (location, selfie) for their own record through private.my_clock_worker_in; the kinds are unchanged.
create or replace function private.accept_worker_consent(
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
  v_id uuid;
begin
  if p_kind is null or p_notice_version is null or p_kind = 'app_notice'
    or not private.consent_notice_known(p_kind, p_notice_version) then
    raise exception 'Unknown consent or notice.' using errcode = 'MLCN3';
  end if;
  -- Slice MC.1: a worker's own login or a manager's linked login.
  v_worker := private.my_clock_worker_in(p_organisation_id);
  perform set_config('metalira.audit_channel', 'worker_app', true);
  -- Serialise this worker's consent changes, so two taps can't race the one-open rule.
  perform pg_advisory_xact_lock(hashtextextended('worker_consents:' || v_worker::text, 0));

  select c.id into v_id
  from public.worker_consents c
  where c.worker_id = v_worker and c.kind = p_kind and c.withdrawn_at is null
    and private.consent_version_major(c.notice_version) = private.consent_notice_major(p_kind);
  if v_id is not null then
    return v_id;
  end if;
  -- An open consent to an older meaning of the notice is closed before the new one starts.
  update public.worker_consents c
  set withdrawn_at = greatest(now(), c.accepted_at)
  where c.worker_id = v_worker and c.kind = p_kind and c.withdrawn_at is null;

  insert into public.worker_consents (organisation_id, worker_id, kind, notice_version, created_by)
  values (p_organisation_id, v_worker, p_kind, p_notice_version, auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. Review fixes (5 Dec 2026): own-record refusals after an unlink, a line manager's reach, the
--    app notice, "never signed in", and own pay (owner decision, 5 Dec 2026)
-- ---------------------------------------------------------------------------------------------

-- 7a. Money review M2: "never your own" stays after an unlink. Each function below uses
-- private.my_worker_ids() only to refuse the caller their own record (their own day, leave,
-- balance, bank details, staff ID, probation, ending, sign-in unlock, set-off, shifts), never to
-- let them read or do something. Each is re-created from its live definition with only that call
-- changed to private.my_identity_worker_ids() (which adds the records the caller was ever linked
-- to), so the refusal can only get wider. Production check: each body holds
-- `private.my_identity_worker_ids()` and no `private.my_worker_ids()`. A later migration that
-- restates one of these from an older text must keep the change.
do $mc1_identity$
declare
  v_entry text;
  v_name text;
  v_count integer;
  v_oid oid;
  v_def text;
begin
  -- Each entry is name:count, the exact number of private.my_worker_ids() calls its live body
  -- holds (re-review M-B): any other pre-image stops the migration.
  foreach v_entry in array array[
    'private.add_final_set_off:1',
    'private.adjust_leave_balance:1',
    'private.approve_clean_timesheet_lines:2',
    'private.bank_detail_changes_before_update:1',
    'private.bulk_approve_leave:2',
    'private.cancel_leave_request:1',
    'private.copy_last_week:1',
    'private.decide_leave_hr:1',
    'private.decide_leave_line_manager:1',
    'private.end_employment_with_notice:1',
    'private.incidents_about_me:1',
    'private.leave_can_decide_step1:1',
    'private.leave_can_decide_step2:1',
    'private.lira_fill_approve_day:1',
    'private.probation_decisions_guard:1',
    'private.publish_roster:1',
    'private.remove_assignment:1',
    'private.roster_assert_may_assign:1',
    'private.roster_may_assign:2',
    'private.roster_notice_targets:1',
    'private.staff_id_corrections_before_insert:1',
    'private.staff_id_corrections_before_update:1',
    'private.timesheet_assert_decider:1',
    'private.timesheet_can_decide:1',
    'private.unlock_worker_sign_in_impl:1',
    'private.void_set_off_agreement:1',
    'public.end_probation_employment:1'
  ] loop
    v_name := split_part(v_entry, ':', 1);
    v_count := split_part(v_entry, ':', 2)::integer;
    if (
      select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname || '.' || p.proname = v_name
    ) <> 1 then
      raise exception 'MC.1: expected exactly one function %', v_name;
    end if;
    select p.oid into v_oid
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname || '.' || p.proname = v_name;
    v_def := pg_get_functiondef(v_oid);
    if array_length(string_to_array(v_def, 'private.my_worker_ids()'), 1) - 1 <> v_count then
      raise exception 'MC.1: % does not read private.my_worker_ids() exactly % times', v_name, v_count;
    end if;
    execute replace(v_def, 'private.my_worker_ids()', 'private.my_identity_worker_ids()');
  end loop;
end;
$mc1_identity$;

-- 7a (TS.1, merged 5 Dec 2026). The same change for TS.1's functions: each is restated exactly as
-- 20261206100000_timesheet_bulk_adjust.sql defines it, with only private.my_worker_ids() changed to
-- private.my_identity_worker_ids() (one's own day: the correction and clock-times refusal MLTS1,
-- and bulk adjust's own-day leave-out and "own" skip). TS.1's add_timesheet_correction,
-- add_timesheet_clock_times and preview go through timesheet_correction_apply; its
-- approve_timesheet_line and reject_timesheet_line go through private.timesheet_assert_decider
-- (patched above). Production check: these bodies hold no private.my_worker_ids().
create or replace function private.timesheet_correction_apply(
  p_organisation_id uuid,
  p_line_id uuid,
  p_kind text,
  p_corrected_at timestamptz,
  p_minutes integer,
  p_ot_minutes integer,
  p_punch_id uuid,
  p_reason text,
  p_check_pair boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
  v_line public.timesheet_lines;
  v_from timestamptz;
  v_to timestamptz;
  v_id uuid;
  v_in timestamptz;
  v_out timestamptz;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to correct a timesheet.' using errcode = '42501';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'line_manager'])
    and not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Your role can''t correct timesheets.' using errcode = '42501';
  end if;
  -- Security review L3 (5 Dec 2026): a role hiding Timesheets corrects nothing (MLAR1).
  perform private.assert_area_visible(p_organisation_id, 'timesheets');

  select l.* into v_line
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id;
  if not found then
    raise exception 'That timesheet day wasn''t found.' using errcode = 'P0002';
  end if;
  -- The refresh's lock for this worker, so a correction and a refresh of the same worker queue.
  perform private.timesheet_lock(p_organisation_id, array[v_line.worker_id]);
  select l.* into v_line
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id
  for update;
  if v_line.worker_id in (select private.my_identity_worker_ids()) then
    raise exception 'You can''t correct your own timesheet.' using errcode = 'MLTS1';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager'])
    and v_line.worker_id not in (select private.my_reportee_ids()) then
    raise exception 'You can correct only the timesheets of people who report to you.'
      using errcode = '42501';
  end if;
  if v_line.status not in ('pending', 'disputed') then
    raise exception 'This day is already decided. Reopen it to correct it.' using errcode = 'MLTS2';
  end if;
  if v_reason is null or not private.timesheet_reason_ok(v_reason) then
    raise exception 'Give a reason in plain text, without web addresses or long numbers.'
      using errcode = 'MLTS4';
  end if;

  if p_kind in ('set_clock_in', 'set_clock_out') then
    if v_line.shift_assignment_id is not null then
      select a.starts_at - interval '12 hours', a.ends_at + interval '24 hours' into v_from, v_to
      from public.shift_assignments a
      where a.organisation_id = p_organisation_id and a.id = v_line.shift_assignment_id;
    else
      -- A no-shift day spans at most 24 hours (security review M1): 4 hours before the clock-in
      -- that made it to 20 hours after it (its clock-out pairing window).
      select p.recorded_at - interval '4 hours', p.recorded_at + interval '20 hours'
      into v_from, v_to
      from public.punches p
      where p.organisation_id = p_organisation_id and p.id = v_line.no_shift_punch_id;
    end if;
    if p_corrected_at is null or p_corrected_at > now()
      or p_corrected_at < v_from or p_corrected_at > v_to
      or p_minutes is not null or p_ot_minutes is not null or p_punch_id is not null then
      raise exception 'Give a time on the day of this shift (within 24 hours for a day with no shift), not in the future.'
        using errcode = 'MLTS3';
    end if;
  elsif p_kind = 'set_minutes' then
    if p_minutes is null or p_minutes not between 0 and 1440
      or (p_ot_minutes is not null and p_ot_minutes not between 0 and 1440)
      or p_corrected_at is not null or p_punch_id is not null then
      raise exception 'Give the minutes worked, from 0 to 1,440.' using errcode = 'MLTS3';
    end if;
  elsif p_kind = 'void_punch' then
    if p_punch_id is null or p_punch_id not in (
        coalesce(v_line.in_punch_id, '00000000-0000-0000-0000-000000000000'::uuid),
        coalesce(v_line.out_punch_id, '00000000-0000-0000-0000-000000000000'::uuid)
      )
      or p_corrected_at is not null or p_minutes is not null or p_ot_minutes is not null then
      raise exception 'Choose this day''s clock-in or clock-out to set aside.' using errcode = 'MLTS3';
    end if;
  else
    raise exception 'Choose what to correct.' using errcode = 'MLTS3';
  end if;

  insert into public.timesheet_corrections (
    organisation_id, line_id, worker_id, kind, corrected_at, minutes, ot_minutes, punch_id,
    reason, actor_id
  ) values (
    p_organisation_id, v_line.id, v_line.worker_id, p_kind, p_corrected_at, p_minutes,
    case when p_kind = 'set_minutes' then coalesce(p_ot_minutes, 0) end, p_punch_id,
    v_reason, v_uid
  )
  returning id into v_id;

  -- The day is rebuilt from its corrections. A clock-in set together with a clock-out
  -- (p_check_pair false), and bulk adjust, rebuild the day themselves (money L3).
  if coalesce(p_check_pair, true) then
    perform private.timesheet_refresh(
      p_organisation_id, v_line.work_date, v_line.work_date, array[v_line.worker_id]
    );
  end if;

  select l.* into v_line from public.timesheet_lines l where l.id = v_line.id;

  -- TS.1: the day's clock-out must come after its clock-in, whichever side was corrected. The
  -- effective time is the latest correction of that side, else the punch the day uses.
  if coalesce(p_check_pair, true) and p_kind in ('set_clock_in', 'set_clock_out') then
    v_in := private.timesheet_effective_time(p_organisation_id, v_line, 'in');
    v_out := private.timesheet_effective_time(p_organisation_id, v_line, 'out');
    if v_in is not null and v_out is not null and v_out <= v_in then
      raise exception 'The clock-out must be after the clock-in. For a night shift, give a clock-out on the next day.'
        using errcode = 'MLTS5';
    end if;
  end if;

  return jsonb_build_object(
    'correction_id', v_id,
    'line_id', v_line.id,
    'worked_minutes', v_line.worked_minutes,
    'ot_minutes', v_line.ot_minutes,
    'exceptions', to_jsonb(v_line.exceptions)
  );
end;
$$;

create or replace function private.bulk_adjust_timesheet_lines(
  p_organisation_id uuid,
  p_line_ids uuid[],
  p_mode text,
  p_clock_in time,
  p_clock_out time,
  p_minutes integer,
  p_ot_minutes integer,
  p_reason text,
  p_approve boolean,
  p_dry_run boolean,
  p_run_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_reason text := private.timesheet_clean_reason(p_reason);
  v_reader boolean;
  v_wide boolean;
  v_zone text;
  v_ids uuid[];
  v_workers uuid[];
  v_from date;
  v_to date;
  v_row record;
  v_line public.timesheet_lines;
  v_before public.timesheet_lines;
  v_in timestamptz;
  v_out timestamptz;
  v_code text;
  v_approved boolean;
  v_approve_code text;
  v_done jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_hidden jsonb := '[]'::jsonb;
  v_fixed jsonb := '[]'::jsonb;
  v_fixed_workers uuid[];
  v_fix record;
  v_approved_count integer := 0;
  v_out_json jsonb;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to correct a timesheet.' using errcode = '42501';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'line_manager'])
    and not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Your role can''t correct timesheets.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'timesheets');

  if p_mode = 'times' then
    -- time accepts '24:00'; a time of day here is 00:00 to 23:59 as on the form.
    if p_clock_in is null or p_clock_out is null or p_minutes is not null
      or p_ot_minutes is not null
      or p_clock_in >= time '24:00' or p_clock_out >= time '24:00' then
      raise exception 'Give the clock-in and the clock-out.' using errcode = 'MLTS3';
    end if;
    if p_clock_out = p_clock_in then
      raise exception 'The clock-out must be after the clock-in. For a night shift, give a clock-out on the next day.'
        using errcode = 'MLTS5';
    end if;
  elsif p_mode = 'minutes' then
    if p_minutes is null or p_minutes not between 0 and 1440
      or coalesce(p_ot_minutes, 0) not between 0 and 1440
      or p_minutes + coalesce(p_ot_minutes, 0) > 1440
      or p_clock_in is not null or p_clock_out is not null then
      raise exception 'Give the minutes worked and overtime, together at most 1,440.'
        using errcode = 'MLTS3';
    end if;
  else
    raise exception 'Choose what to adjust.' using errcode = '22023';
  end if;
  if v_reason is null or not private.timesheet_reason_ok(v_reason) then
    raise exception 'Give a reason in plain text, without web addresses or long numbers.'
      using errcode = 'MLTS4';
  end if;

  select coalesce(array_agg(distinct u.id), '{}'::uuid[]) into v_ids
  from unnest(coalesce(p_line_ids, '{}'::uuid[])) as u (id)
  where u.id is not null;
  if cardinality(v_ids) = 0 or cardinality(v_ids) > 500 then
    raise exception 'Choose from 1 to 500 days.' using errcode = '22023';
  end if;

  select coalesce(o.timezone, 'Africa/Lagos') into v_zone
  from public.organisations o
  where o.id = p_organisation_id;
  if v_zone is null then
    raise exception 'That company wasn''t found.' using errcode = 'P0002';
  end if;

  -- Who reads every day on the screen (public.timesheet_review_days), and who corrects anyone's.
  v_reader := private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']);
  v_wide := private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']);

  -- Only the days the caller may correct are locked and refreshed (as approve_clean does), so
  -- nobody locks or refreshes other people's days by listing them.
  select coalesce(array_agg(distinct l.worker_id), '{}'::uuid[]), min(l.work_date), max(l.work_date)
  into v_workers, v_from, v_to
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = any (v_ids)
    and l.worker_id not in (select private.my_identity_worker_ids())
    and (v_wide or l.worker_id in (select private.my_reportee_ids()));
  if v_to - v_from > 62 then
    raise exception 'Choose days within 62 days of each other.' using errcode = '22023';
  end if;

  begin
    if cardinality(v_workers) > 0 then
      perform private.timesheet_lock(p_organisation_id, v_workers);
      -- Once for the range, so each day below starts from its punches as they are now.
      perform private.timesheet_refresh(p_organisation_id, v_from, v_to, v_workers);
    end if;

    -- Days the caller may read first, by date and name; the rest after them by id only, so their
    -- order says nothing about them.
    for v_row in
      select q.*
      from (
        select u.id as line_id, l.id as found_id, l.worker_id,
          nullif(btrim(concat_ws(' ', w.first_name, w.last_name)), '') as worker_name,
          l.work_date,
          (l.id is not null and (
            v_reader
            or l.worker_id in (select private.my_reportee_ids())
            or l.worker_id in (select private.my_identity_worker_ids())
          )) as readable
        from unnest(v_ids) as u (id)
        left join public.timesheet_lines l
          on l.organisation_id = p_organisation_id and l.id = u.id
        left join public.workers w on w.organisation_id = l.organisation_id and w.id = l.worker_id
      ) q
      order by q.readable desc,
        case when q.readable then q.work_date end,
        case when q.readable then q.worker_name end,
        q.line_id
    loop
      -- A day the caller may not read is "not found", with no name.
      if not v_row.readable then
        v_hidden := v_hidden || jsonb_build_object('line_id', v_row.line_id, 'code', 'not_found');
        continue;
      end if;

      v_code := null;
      select l.* into v_line
      from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.id = v_row.line_id;
      v_code := case
        when v_line.worker_id in (select private.my_identity_worker_ids()) then 'own'
        when not v_wide and v_line.worker_id not in (select private.my_reportee_ids())
          then 'not_yours'
        when v_line.status not in ('pending', 'disputed') then 'decided'
        when private.timesheet_period_posted(p_organisation_id, v_line.work_date) then 'posted'
      end;

      if v_code is null then
        begin
          -- The day as refreshed above, locked.
          select l.* into v_before
          from public.timesheet_lines l
          where l.organisation_id = p_organisation_id and l.id = v_line.id
          for update;
          if v_before.status not in ('pending', 'disputed') then
            v_code := 'decided';
          elsif private.timesheet_line_running(p_organisation_id, v_before.id) then
            v_code := 'running';
          elsif p_mode = 'times' then
            v_in := (v_before.work_date + p_clock_in)::timestamp at time zone v_zone;
            v_out := (
              v_before.work_date + case when p_clock_out < p_clock_in then 1 else 0 end
              + p_clock_out
            )::timestamp at time zone v_zone;
            if exists (
              select 1 from public.timesheet_corrections x
              where x.organisation_id = p_organisation_id and x.line_id = v_before.id
                and x.kind = 'set_minutes'
            ) then
              -- A day whose minutes were set keeps them whatever its times say.
              v_code := 'minutes_set';
            elsif private.timesheet_effective_time(p_organisation_id, v_before, 'in') = v_in
              and private.timesheet_effective_time(p_organisation_id, v_before, 'out') = v_out then
              v_code := 'unchanged';
            end if;
          elsif exists (
            select 1
            from (
              select x.minutes, x.ot_minutes
              from public.timesheet_corrections x
              where x.organisation_id = p_organisation_id and x.line_id = v_before.id
                and x.kind = 'set_minutes'
              order by x.seq desc
              limit 1
            ) last
            where last.minutes = p_minutes
              and coalesce(last.ot_minutes, 0) = coalesce(p_ot_minutes, 0)
          ) then
            v_code := 'unchanged';
          end if;

          -- Each row goes through the single correction's checks; the days are rebuilt together
          -- after the loop (money review L3: one rebuild for the run, not one a day). The pair
          -- needs no check here: the clock-out is after the clock-in by construction (the next
          -- day when earlier, equal refused above) and at most 24 hours later.
          if v_code is null then
            if p_mode = 'times' then
              perform private.timesheet_correction_apply(
                p_organisation_id, v_before.id, 'set_clock_in', v_in, null, null, null,
                v_reason, false
              );
              perform private.timesheet_correction_apply(
                p_organisation_id, v_before.id, 'set_clock_out', v_out, null, null, null,
                v_reason, false
              );
            else
              perform private.timesheet_correction_apply(
                p_organisation_id, v_before.id, 'set_minutes', null, p_minutes,
                coalesce(p_ot_minutes, 0), null, v_reason, false
              );
            end if;
          end if;
        exception
          when sqlstate 'MLTS1' then v_code := 'own';
          when sqlstate 'MLTS2' then v_code := 'decided';
          when sqlstate 'MLTS3' then v_code := 'out_of_range';
          when sqlstate 'MLTS5' then v_code := 'out_before_in';
          when sqlstate '42501' then v_code := 'not_yours';
          when sqlstate 'P0002' then v_code := 'not_found';
          when sqlstate '23514' then v_code := 'too_long';
        end;
      end if;

      if v_code is not null then
        v_skipped := v_skipped || jsonb_build_object(
          'line_id', v_row.line_id, 'code', v_code, 'worker_name', v_row.worker_name,
          'work_date', v_row.work_date
        );
        continue;
      end if;

      v_fixed := v_fixed || jsonb_build_object(
        'line_id', v_before.id, 'worker_id', v_before.worker_id,
        'worker_name', v_row.worker_name,
        'worked_minutes', v_before.worked_minutes, 'ot_minutes', v_before.ot_minutes
      );
    end loop;

    -- The corrected days rebuilt once, together.
    select coalesce(array_agg(distinct (f ->> 'worker_id')::uuid), '{}'::uuid[])
    into v_fixed_workers
    from jsonb_array_elements(v_fixed) as f;
    if cardinality(v_fixed_workers) > 0 then
      perform private.timesheet_refresh(p_organisation_id, v_from, v_to, v_fixed_workers);
    end if;

    for v_fix in select f from jsonb_array_elements(v_fixed) as f
    loop
      select l.* into v_line
      from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.id = (v_fix.f ->> 'line_id')::uuid;

      v_approved := false;
      v_approve_code := null;
      if coalesce(p_approve, false) then
        -- A dispute or a day needing review stays for a person to look at (money review M1).
        if v_line.status = 'disputed' then
          v_approve_code := 'disputed';
        elsif v_line.needs_review then
          v_approve_code := 'needs_review';
        else
          -- The single approval's checks without its second rebuild of the day (money L3): the
          -- day was rebuilt just now, under this worker's lock, and was checked above as not
          -- one's own, pending, and not running. timesheet_approve_one is what
          -- approve_timesheet_line and approve_clean call to decide and make the Work Unit.
          begin
            if not private.timesheet_can_decide(p_organisation_id, v_line.worker_id) then
              v_approve_code := 'not_yours';
            else
              perform private.timesheet_approve_one(v_line, null, v_uid);
              v_approved := true;
            end if;
          exception
            when sqlstate 'MLTA1' then v_approve_code := 'own';
            when sqlstate 'MLTA2' then v_approve_code := 'decided';
            when sqlstate 'MLTA3' then v_approve_code := 'running';
            when sqlstate 'MLTA7' then v_approve_code := 'changed';
            when sqlstate '42501' then v_approve_code := 'not_yours';
            when sqlstate 'P0002' then v_approve_code := 'not_found';
            when sqlstate 'MLTA4' then v_approve_code := 'refused';
          end;
        end if;
      end if;
      if v_approved then
        v_approved_count := v_approved_count + 1;
      end if;

      v_done := v_done || jsonb_build_object(
        'line_id', v_line.id,
        'worker_id', v_line.worker_id,
        'worker_name', v_fix.f -> 'worker_name',
        'work_date', v_line.work_date,
        'before', jsonb_build_object(
          'worked_minutes', v_fix.f -> 'worked_minutes', 'ot_minutes', v_fix.f -> 'ot_minutes'
        ),
        'after', jsonb_build_object(
          'worked_minutes', v_line.worked_minutes, 'ot_minutes', v_line.ot_minutes,
          'exceptions', to_jsonb(v_line.exceptions)
        ),
        'approved', v_approved,
        'approve_code', v_approve_code,
        'run_in_review', exists (
          select 1
          from public.payroll_runs r
          where r.organisation_id = p_organisation_id
            and r.kind = 'regular'
            and r.status = 'review'
            and v_line.work_date between r.period_start and r.period_end
        )
      );
    end loop;

    v_skipped := v_skipped || v_hidden;

    if not coalesce(p_dry_run, false) and jsonb_array_length(v_done) > 0 then
      perform private.log_audit_impl(
        p_organisation_id, 'timesheet.bulk_adjusted', 'timesheet_lines', null, null,
        jsonb_build_object(
          'mode', p_mode,
          'clock_in', p_clock_in, 'clock_out', p_clock_out,
          'minutes', p_minutes,
          'ot_minutes', case when p_mode = 'minutes' then coalesce(p_ot_minutes, 0) end,
          'adjusted', jsonb_array_length(v_done), 'skipped', jsonb_array_length(v_skipped),
          'approve', coalesce(p_approve, false), 'approved', v_approved_count,
          'from', v_from, 'to', v_to,
          -- The server sends a run in chunks of at most 100 days, each its own call and
          -- transaction; every chunk's row carries the run's id so they join up.
          'run_id', p_run_id
        ),
        v_reason
      );
    end if;
    v_out_json := jsonb_build_object(
      'dry_run', coalesce(p_dry_run, false), 'done', v_done, 'skipped', v_skipped
    );
    if coalesce(p_dry_run, false) then
      -- The preview: undo every write in this block (variables keep their values).
      raise exception 'preview' using errcode = 'MLTAP';
    end if;
  exception when sqlstate 'MLTAP' then
    null;
  end;
  return v_out_json;
end;
$$;

-- 7b. Security review M1: linking never widens a line manager's reach. Was
-- 20261204180100_membership_packs.sql: the own-site branch (a line manager's own assignments'
-- sites) leaves out a worker record that came from a clock-in link.
create or replace function private.line_manager_site_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select distinct wa.site_id
  from private.my_line_manager_keys() k
  join public.worker_assignments wa on wa.organisation_id = k.organisation_id
  where wa.site_id is not null
    and (wa.effective_to is null or wa.effective_to >= private.org_today(k.organisation_id))
    and (
      (
        wa.worker_id = k.worker_id
        and exists (
          select 1 from public.memberships lm
          where lm.id = k.membership_id and 'line_manager' = any (lm.packs)
        )
        -- Slice MC.1 (security review M1): not through a clock-in link.
        and not private.membership_clock_linked(k.membership_id)
      )
      or wa.worker_id in (select private.my_reportee_ids())
    )
$$;

-- Security review M1: a line manager's crew clock-in keeps its earlier behaviour after linking:
-- the worker record from a clock-in link isn't the supervisor's record there (no own-shift check,
-- no own location consent; the crew list already leaves the caller's own records out).
-- Re-created from its live definition with that one line changed. Production check: the body
-- holds `private.membership_clock_linked(m.id)` once.
do $mc1_crew$
declare
  v_def text;
  v_old constant text := E'    m.worker_id\n  into v_org, v_role, v_sup_worker';
  v_new constant text := E'    case when m.role <> ''worker'' and private.membership_clock_linked(m.id) then null\n      else m.worker_id end\n  into v_org, v_role, v_sup_worker';
begin
  v_def := pg_get_functiondef('private.record_crew_punch'::regproc);
  if array_length(string_to_array(v_def, v_old), 1) <> 2 then
    raise exception 'MC.1: record_crew_punch no longer reads the supervisor as expected';
  end if;
  execute replace(v_def, v_old, v_new);
end;
$mc1_crew$;

-- 7c. Security review L5: a linked manager reads the worker app notice on My time before their
-- first clock-in, recorded as the worker app records it. Was 20261206010000_pay_estimate.sql:
-- the reader is a worker's own login or a manager login with an accepted link.
create or replace function private.record_app_notice_reading(
  p_organisation_id uuid,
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
  v_id uuid;
begin
  if p_notice_version is null or not private.consent_notice_known('app_notice', p_notice_version)
  then
    raise exception 'Unknown notice.' using errcode = 'MLCN3';
  end if;
  select m.worker_id into v_worker
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = (select private.session_uid())
    -- Slice MC.1: a worker's own login, or a manager login with an accepted clock-in link.
    and private.membership_may_clock(m.id, m.role = 'worker')
    and m.worker_id is not null;
  if v_worker is null then
    raise exception 'Only the worker can do this, signed in to the worker app.' using errcode = 'MLCN1';
  end if;
  perform set_config('metalira.audit_channel', 'worker_app', true);
  perform pg_advisory_xact_lock(hashtextextended('worker_consents:' || v_worker::text, 0));

  select c.id into v_id
  from public.worker_consents c
  where c.worker_id = v_worker and c.kind = 'app_notice' and c.withdrawn_at is null
    and private.consent_version_major(c.notice_version)
      >= private.consent_version_major(p_notice_version);
  if v_id is not null then
    return v_id;
  end if;
  -- An earlier version's reading is superseded.
  update public.worker_consents c
  set withdrawn_at = greatest(now(), c.accepted_at)
  where c.worker_id = v_worker and c.kind = 'app_notice' and c.withdrawn_at is null;

  insert into public.worker_consents (organisation_id, worker_id, kind, notice_version, created_by)
  values (p_organisation_id, v_worker, 'app_notice', p_notice_version, auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

-- 7d. Money review L1: a linked manager counts as signed in when their login has signed in, or
-- they clocked in for their own record. Read inside the two definer checks below only.
create function private.worker_linked_login_used(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.manager_clock_links l
    join public.memberships m
      on m.id = l.membership_id and m.worker_id = l.worker_id and m.user_id = l.manager_user_id
    left join auth.users u on u.id = l.manager_user_id
    where l.organisation_id = p_organisation_id
      and l.worker_id = p_worker_id
      and l.status = 'accepted'
      and (
        u.last_sign_in_at is not null
        or exists (
          select 1 from public.punches p
          where p.organisation_id = p_organisation_id and p.worker_id = p_worker_id
            and p.recorded_by_user = l.manager_user_id
        )
      )
  )
$$;

revoke all on function private.worker_linked_login_used(uuid, uuid) from public, anon, authenticated;

-- Was 20261204110000_lira_payroll_checks.sql (money review L1: a linked manager's login counts).
create or replace function private.lira_run_sign_in_counts(p_organisation_id uuid, p_run_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_workers integer;
  v_never integer;
begin
  perform private.require_payroll_reader(p_organisation_id);
  if p_run_id is null or not exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id
      and r.id = p_run_id
      and r.kind = 'regular'
  ) then
    raise exception 'That payroll run wasn''t found.' using errcode = '22023';
  end if;

  select count(*)::integer,
         count(*) filter (
           where c.last_sign_in_at is null
             -- Slice MC.1 (money review L1): a linked manager's login that was used counts.
             and not private.worker_linked_login_used(p_organisation_id, paid.worker_id)
         )::integer
  into v_workers, v_never
  from (
    select distinct p.worker_id
    from public.payslips p
    where p.organisation_id = p_organisation_id
      and p.run_id = p_run_id
      and p.sign = 1
      and p.net_kobo > 0
  ) paid
  left join public.worker_credentials c
    on c.organisation_id = p_organisation_id
   and c.worker_id = paid.worker_id;

  return jsonb_build_object('workers', v_workers, 'never_signed_in', v_never);
end;
$$;

-- Was 20261204190000_lira_never_signed_in.sql (money review L1: a linked manager's login counts).
create or replace function private.lira_run_never_signed_in(
  p_organisation_id uuid,
  p_run_id uuid,
  p_limit integer default 15
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 15), 1), 50);
  v_count integer;
  v_people jsonb;
begin
  perform private.require_payroll_reader(p_organisation_id);
  if p_run_id is null or not exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id
      and r.id = p_run_id
      and r.kind = 'regular'
  ) then
    raise exception 'That payroll run wasn''t found.' using errcode = '22023';
  end if;

  with paid as (
    select distinct p.worker_id
    from public.payslips p
    where p.organisation_id = p_organisation_id
      and p.run_id = p_run_id
      and p.sign = 1
      and p.net_kobo > 0
  ),
  unsigned as (
    select w.first_name, w.last_name, w.staff_id
    from paid
    join public.workers w
      on w.organisation_id = p_organisation_id
     and w.id = paid.worker_id
    left join public.worker_credentials c
      on c.organisation_id = p_organisation_id
     and c.worker_id = paid.worker_id
    where c.last_sign_in_at is null
      -- Slice MC.1 (money review L1): a linked manager's login that was used counts.
      and not private.worker_linked_login_used(p_organisation_id, paid.worker_id)
  )
  select
    (select count(*)::integer from unsigned),
    coalesce(
      (select jsonb_agg(
                jsonb_build_object(
                  'first_name', n.first_name,
                  'last_name', n.last_name,
                  'staff_id', n.staff_id
                )
                order by n.first_name, n.last_name, n.staff_id
              )
       from (
         select * from unsigned
         order by first_name, last_name, staff_id
         limit v_limit
       ) n),
      '[]'::jsonb
    )
  into v_count, v_people;

  return jsonb_build_object('never_signed_in', v_count, 'people', v_people);
end;
$$;

-- 7e. Owner decision (5 Dec 2026): a linked manager may approve or release a payroll run that
-- holds their own pay only after ticking "This run includes my own pay". The approval or release
-- row records it (`own_pay_acknowledged`). Without the tick the database refuses (MLPOA). The
-- tick reaches the database through public.approve_payroll_run_own_pay and
-- public.release_payroll_run_own_pay, which set a transaction-local flag and then make the same
-- approval or release; every other check is unchanged. "Own" is any record the person holds or
-- was ever linked to (private.my_identity_worker_ids).
alter table public.payroll_run_decisions
  add column own_pay_acknowledged boolean not null default false;

comment on column public.payroll_run_decisions.own_pay_acknowledged is
  'Slice MC.1: true when the person approving or releasing ticked "This run includes my own pay" for a run holding their own pay.';

-- True when the run pays, or adjusts the pay of, a record that is the signed-in person's own.
create function private.payroll_run_has_own_pay(p_organisation_id uuid, p_run_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(private.session_uid(), auth.uid()) is not null and (
    exists (
      select 1 from public.payslips p
      where p.organisation_id = p_organisation_id and p.run_id = p_run_id
        and p.worker_id in (select private.my_identity_worker_ids())
    )
    or exists (
      select 1 from public.payroll_run_workers w
      where w.organisation_id = p_organisation_id and w.run_id = p_run_id
        and w.worker_id in (select private.my_identity_worker_ids())
    )
    or exists (
      select 1 from public.payroll_adjustments a
      where a.organisation_id = p_organisation_id and a.run_id = p_run_id
        and a.worker_id in (select private.my_identity_worker_ids())
    )
  )
$$;

revoke all on function private.payroll_run_has_own_pay(uuid, uuid) from public, anon;
grant execute on function private.payroll_run_has_own_pay(uuid, uuid) to authenticated;

-- For the approve and release screens: whether to show the tick box.
-- Re-review L-A: a payroll reader of the company only. The reader check is a definer that
-- authenticated can't call, so a private definer runs it and answers for the caller's own session.
create function private.payroll_run_has_own_pay_for_reader(p_organisation_id uuid, p_run_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_organisation_id is null
    or p_organisation_id not in (select private.user_org_ids()) then
    raise exception 'That run wasn''t found.' using errcode = '42501';
  end if;
  perform private.require_payroll_reader(p_organisation_id);
  return private.payroll_run_has_own_pay(p_organisation_id, p_run_id);
end;
$$;

revoke all on function private.payroll_run_has_own_pay_for_reader(uuid, uuid) from public, anon;
grant execute on function private.payroll_run_has_own_pay_for_reader(uuid, uuid) to authenticated;

create function public.payroll_run_has_own_pay(p_organisation_id uuid, p_run_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.payroll_run_has_own_pay_for_reader(p_organisation_id, p_run_id)
$$;

revoke all on function public.payroll_run_has_own_pay(uuid, uuid) from public, anon;
grant execute on function public.payroll_run_has_own_pay(uuid, uuid) to authenticated;

-- BEFORE INSERT on payroll_run_decisions: an approval or release of a run with the person's own
-- pay needs the tick; the flag is never taken from the row as sent.
create function private.payroll_decision_own_pay()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.own_pay_acknowledged := false;
  if new.decision not in ('approved', 'released')
    or not private.payroll_run_has_own_pay(new.organisation_id, new.run_id) then
    return new;
  end if;
  if coalesce(current_setting('metalira.own_pay_acknowledged', true), '') <> 'on' then
    raise exception 'This run includes your own pay. Tick "This run includes my own pay" to go on.'
      using errcode = 'MLPOA';
  end if;
  new.own_pay_acknowledged := true;
  return new;
end;
$$;

revoke all on function private.payroll_decision_own_pay() from public, anon, authenticated;

create trigger payroll_run_decisions_own_pay
  before insert on public.payroll_run_decisions
  for each row execute function private.payroll_decision_own_pay();
alter table public.payroll_run_decisions enable always trigger payroll_run_decisions_own_pay;

-- The ticked approval and release (Data API names; invoker, as the plain ones).
create function public.approve_payroll_run_own_pay(p_organisation_id uuid, p_run_id uuid)
returns uuid
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  perform set_config('metalira.own_pay_acknowledged', 'on', true);
  return private.approve_payroll_run(p_organisation_id, p_run_id);
end;
$$;

create function public.release_payroll_run_own_pay(
  p_organisation_id uuid,
  p_run_id uuid,
  p_batch_id uuid,
  p_file_sha256 text,
  p_uploaded_on date default null
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  perform set_config('metalira.own_pay_acknowledged', 'on', true);
  return private.release_payroll_run(
    p_organisation_id, p_run_id, p_batch_id, p_file_sha256, p_uploaded_on
  );
end;
$$;

revoke all on function public.approve_payroll_run_own_pay(uuid, uuid) from public, anon;
revoke all on function public.release_payroll_run_own_pay(uuid, uuid, uuid, text, date)
  from public, anon;
grant execute on function public.approve_payroll_run_own_pay(uuid, uuid) to authenticated;
grant execute on function public.release_payroll_run_own_pay(uuid, uuid, uuid, text, date)
  to authenticated;

-- 7f. Owner decision (5 Dec 2026): nobody changes their own pay rate or adds, corrects or removes
-- pay items on their own pay, nor makes an off-cycle or final-pay run for themselves (MLPOW).
-- Pay rates: a guard on the table (add, cancel, imports). Pay items and off-cycle runs: the Data
-- API names check first, then call the same function. Items the payroll engine carries itself
-- (loan instalments, arrears) are unchanged.
create function private.assert_not_own_pay(p_worker_ids uuid[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(private.session_uid(), auth.uid()) is not null
    and p_worker_ids && array(select private.my_identity_worker_ids()) then
    raise exception 'This is your own pay, so someone else must change it.' using errcode = 'MLPOW';
  end if;
end;
$$;

revoke all on function private.assert_not_own_pay(uuid[]) from public, anon;
grant execute on function private.assert_not_own_pay(uuid[]) to authenticated;

create function private.assert_not_own_payslip(p_organisation_id uuid, p_payslip_id uuid)
returns void
language sql
stable
security definer
set search_path = ''
as $$
  select private.assert_not_own_pay(array(
    select p.worker_id from public.payslips p
    where p.organisation_id = p_organisation_id and p.id = p_payslip_id
  ))
$$;

revoke all on function private.assert_not_own_payslip(uuid, uuid) from public, anon;
grant execute on function private.assert_not_own_payslip(uuid, uuid) to authenticated;

create function private.assert_not_own_adjustment(p_organisation_id uuid, p_adjustment_id uuid)
returns void
language sql
stable
security definer
set search_path = ''
as $$
  select private.assert_not_own_pay(array(
    select a.worker_id from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.id = p_adjustment_id
  ))
$$;

revoke all on function private.assert_not_own_adjustment(uuid, uuid) from public, anon;
grant execute on function private.assert_not_own_adjustment(uuid, uuid) to authenticated;

-- BEFORE INSERT, UPDATE or DELETE on pay_rates, for a signed-in person: never their own record.
create function private.pay_rates_not_own()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform private.assert_not_own_pay(array[old.worker_id]);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform private.assert_not_own_pay(array[new.worker_id]);
    return new;
  end if;
  return old;
end;
$$;

revoke all on function private.pay_rates_not_own() from public, anon, authenticated;

create trigger pay_rates_not_own
  before insert or update or delete on public.pay_rates
  for each row execute function private.pay_rates_not_own();
alter table public.pay_rates enable always trigger pay_rates_not_own;

-- Was 20261206000000_lw1_payroll_law.sql: the own-pay check first.
create or replace function public.add_payroll_adjustment(
  p_organisation_id uuid,
  p_run_id uuid,
  p_worker_id uuid,
  p_kind text,
  p_label text,
  p_amount_kobo text,
  p_pensionable boolean,
  p_taxable boolean,
  p_instalments integer,
  p_reason text,
  p_regular boolean default false,
  p_deduction_basis text default null
)
returns uuid
language sql
set search_path = ''
as $$
  select private.assert_not_own_pay(array[p_worker_id]);
  select private.add_payroll_adjustment(
    p_organisation_id, p_run_id, p_worker_id, p_kind, p_label, p_amount_kobo, p_pensionable,
    p_taxable, p_instalments, p_reason, p_regular, p_deduction_basis
  )
$$;

-- The own-pay check first.
create or replace function public.add_final_pay_item(
  p_organisation_id uuid,
  p_run_id uuid,
  p_worker_id uuid,
  p_item_type text,
  p_amount_kobo text,
  p_reason text,
  p_days integer default null,
  p_computed_kobo text default null,
  p_exempt_kobo text default null,
  p_part_of_settlement boolean default false,
  p_change_reason text default null,
  p_further_reason text default null
)
returns uuid
language sql
set search_path = ''
as $$
  select private.assert_not_own_pay(array[p_worker_id]);
  select private.add_final_pay_item(
    p_organisation_id, p_run_id, p_worker_id, p_item_type, p_amount_kobo, p_reason, p_days,
    p_computed_kobo, p_exempt_kobo, p_part_of_settlement, p_change_reason, p_further_reason
  )
$$;

-- The own-pay check first.
create or replace function public.add_payroll_correction(
  p_organisation_id uuid,
  p_run_id uuid,
  p_payslip_id uuid,
  p_kind text,
  p_label text,
  p_amount_kobo text,
  p_pensionable boolean,
  p_reason text,
  p_repeat boolean default false
)
returns uuid
language sql
set search_path = ''
as $$
  select private.assert_not_own_payslip(p_organisation_id, p_payslip_id);
  select private.add_payroll_correction(
    p_organisation_id, p_run_id, p_payslip_id, p_kind, p_label, p_amount_kobo, p_pensionable,
    p_reason, p_repeat
  )
$$;

-- The own-pay check first.
create or replace function public.remove_payroll_adjustment(
  p_organisation_id uuid,
  p_adjustment_id uuid,
  p_reason text
)
returns void
language sql
set search_path = ''
as $$
  select private.assert_not_own_adjustment(p_organisation_id, p_adjustment_id);
  select private.remove_payroll_adjustment(p_organisation_id, p_adjustment_id, p_reason)
$$;

-- The own-pay check first: no off-cycle or final-pay run for oneself.
create or replace function public.create_off_cycle_run(
  p_organisation_id uuid,
  p_period_start date,
  p_pay_date date,
  p_reason text,
  p_note text,
  p_worker_ids uuid[]
)
returns uuid
language sql
set search_path = ''
as $$
  select private.assert_not_own_pay(p_worker_ids);
  select private.create_off_cycle_run(
    p_organisation_id, p_period_start, p_pay_date, p_reason, p_note, p_worker_ids
  )
$$;

-- 7g. Security review M2: every owner is emailed when an owner's or super admin's login accepts
-- a clock-in link. Secret key only: what that email needs, or null for any other link.
create function private.manager_clock_link_owner_notice(p_link_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only the server sends link emails.' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object(
      'link_id', l.id,
      'organisation_id', l.organisation_id,
      'organisation_name', o.name,
      'manager_name', mp.full_name,
      'manager_role', m.role::text,
      'worker_id', l.worker_id,
      'worker_name', btrim(w.first_name || ' ' || w.last_name),
      'staff_id', w.staff_id,
      'owner_user_ids', coalesce((
        select jsonb_agg(ow.user_id order by ow.created_at, ow.id)
        from public.memberships ow
        where ow.organisation_id = l.organisation_id and ow.role = 'owner'
      ), '[]'::jsonb)
    )
    from public.manager_clock_links l
    join public.memberships m on m.id = l.membership_id
    join public.organisations o on o.id = l.organisation_id
    join public.workers w on w.organisation_id = l.organisation_id and w.id = l.worker_id
    left join public.profiles mp on mp.user_id = l.manager_user_id
    where l.id = p_link_id and l.status = 'accepted'
      and m.role::text in ('owner', 'super_admin')
  );
end;
$$;

revoke all on function private.manager_clock_link_owner_notice(uuid) from public, anon, authenticated;
grant execute on function private.manager_clock_link_owner_notice(uuid) to service_role;

create function public.manager_clock_link_owner_notice(p_link_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.manager_clock_link_owner_notice(p_link_id) $$;

revoke all on function public.manager_clock_link_owner_notice(uuid) from public, anon, authenticated;
grant execute on function public.manager_clock_link_owner_notice(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 7h. Re-review fixes (5 Dec 2026)
-- ---------------------------------------------------------------------------------------------

-- Money L1 / security L-B: two own-record refusals that name the actor also refuse a record the
-- actor was ever linked to. Each is re-created from its live definition with one line changed;
-- the exact pre-image must be there once. Production check: set_off_agreement_checked holds
-- `private.identity_worker_ids_for(p_actor)` and certificate_for_check
-- `private.identity_worker_ids_for(v_uid)`, once each.
do $mc1_actor$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  v_def := pg_get_functiondef(
    'private.set_off_agreement_checked(uuid, uuid, uuid, text, date, text, text, uuid, text)'::regprocedure
  );
  v_old := E'      and m.worker_id = p_worker_id\n  ) then';
  v_new := E'      and m.worker_id = p_worker_id\n  ) or p_worker_id in (select private.identity_worker_ids_for(p_actor)) then';
  if array_length(string_to_array(v_def, v_old), 1) <> 2 then
    raise exception 'MC.1: set_off_agreement_checked no longer reads the actor''s record as expected';
  end if;
  execute replace(v_def, v_old, v_new);

  v_def := pg_get_functiondef('private.certificate_for_check(uuid, uuid)'::regprocedure);
  v_old := E'      and m.worker_id = v_row.worker_id\n  ) then';
  v_new := E'      and m.worker_id = v_row.worker_id\n  ) or v_row.worker_id in (select private.identity_worker_ids_for(v_uid)) then';
  if array_length(string_to_array(v_def, v_old), 1) <> 2 then
    raise exception 'MC.1: certificate_for_check no longer reads the checker''s record as expected';
  end if;
  execute replace(v_def, v_old, v_new);
end;
$mc1_actor$;

-- Security M-A: a clock-in link never makes the linked record's reportees (people whose
-- line_manager_worker_id is that record) the manager's. Both restated exactly as
-- 20261204180100_membership_packs.sql defines them, with only the linked record left out.
-- private.my_reportee_ids, private.my_reportees, private.leave_is_my_reportee, private.my_crew_ids
-- (its manager branch) and private.line_manager_site_ids read private.my_line_manager_keys, so
-- they follow. The crew-supervisor paths (private.my_supervised_crew_ids, my_supervisor_site_ids,
-- lira_is_supervisor) are for worker logins only and are unchanged;
-- private.incident_crew_supervisor_org_ids only hides reports (security L3), so it stays.
create or replace function private.my_line_manager_keys()
 returns table(organisation_id uuid, membership_id uuid, worker_id uuid)
 language sql
 stable security definer
 set search_path to ''
as $function$
  select m.organisation_id, m.id,
    -- Slice MC.1 (re-review M-A): not a record from a clock-in link.
    case when private.membership_clock_linked(m.id) then null else m.worker_id end
  from public.memberships m
  where m.user_id = (select private.session_uid())
    and m.packs && private.manager_packs()
$function$;

create or replace function private.is_line_manager_for(org uuid, lm_worker uuid, lm_membership uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to ''
as $function$
  select (lm_worker is not null or lm_membership is not null) and exists (
    select 1
    from public.memberships m
    where m.organisation_id = org
      and m.user_id = (select private.session_uid())
      and m.packs && private.manager_packs()
      and (
        m.id = lm_membership
        or (
          m.worker_id is not null and m.worker_id = lm_worker
          -- Slice MC.1 (re-review M-A): not a record from a clock-in link.
          and not private.membership_clock_linked(m.id)
        )
      )
  )
$function$;

-- Money M1: a payroll reversal holding the approver's own pay needs the same tick (the reversal's
-- approval is an 'approved' decision, which the trigger in 7e checks).
create function public.approve_payroll_reversal_own_pay(
  p_organisation_id uuid,
  p_run_id uuid,
  p_not_uploaded boolean default false
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  perform set_config('metalira.own_pay_acknowledged', 'on', true);
  return private.approve_payroll_reversal(p_organisation_id, p_run_id, p_not_uploaded);
end;
$$;

revoke all on function public.approve_payroll_reversal_own_pay(uuid, uuid, boolean) from public, anon;
grant execute on function public.approve_payroll_reversal_own_pay(uuid, uuid, boolean) to authenticated;

-- Money M2: carrying a recurring item's next instalment onto a run is changing that worker's pay.
create function private.assert_not_own_series(p_organisation_id uuid, p_series_id uuid)
returns void
language sql
stable
security definer
set search_path = ''
as $$
  select private.assert_not_own_pay(array(
    select distinct a.worker_id from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.series_id = p_series_id
  ))
$$;

revoke all on function private.assert_not_own_series(uuid, uuid) from public, anon;
grant execute on function private.assert_not_own_series(uuid, uuid) to authenticated;

-- Was 20261122120000_payroll_runs.sql: the own-pay check first.
create or replace function public.carry_payroll_instalment(
  p_organisation_id uuid,
  p_run_id uuid,
  p_series_id uuid
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.assert_not_own_series(p_organisation_id, p_series_id);
  select private.carry_payroll_instalment(p_organisation_id, p_run_id, p_series_id)
$$;

-- Money M3: one's own tax inputs are one's own pay (MLPOW): opening balances (one, or each row of
-- an import), verifying a relief declaration, and the NHF number.
create function private.assert_not_own_pay_rows(p_rows jsonb)
returns void
language sql
stable
security definer
set search_path = ''
as $$
  select private.assert_not_own_pay(array(
    select (e ->> 'worker_id')::uuid
    from jsonb_array_elements(case when jsonb_typeof(p_rows) = 'array' then p_rows else '[]'::jsonb end) e
    where e ->> 'worker_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ))
$$;

revoke all on function private.assert_not_own_pay_rows(jsonb) from public, anon;
grant execute on function private.assert_not_own_pay_rows(jsonb) to authenticated;

create function private.assert_not_own_relief(p_organisation_id uuid, p_declaration_id uuid)
returns void
language sql
stable
security definer
set search_path = ''
as $$
  select private.assert_not_own_pay(array(
    select d.worker_id from public.payroll_relief_declarations d
    where d.organisation_id = p_organisation_id and d.id = p_declaration_id
  ))
$$;

revoke all on function private.assert_not_own_relief(uuid, uuid) from public, anon;
grant execute on function private.assert_not_own_relief(uuid, uuid) to authenticated;

-- Was 20261122230000_payroll_adviser_engine.sql: the own-pay check first.
create or replace function public.record_payroll_opening_balance(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_tax_year integer,
  p_as_of_month date,
  p_gross_kobo text,
  p_chargeable_kobo text,
  p_paye_kobo text,
  p_pension_kobo text,
  p_reason text,
  p_supersedes_id uuid default null
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.assert_not_own_pay(array[p_worker_id]);
  select private.record_payroll_opening_balance(
    p_organisation_id, p_worker_id, p_tax_year, p_as_of_month, p_gross_kobo, p_chargeable_kobo,
    p_paye_kobo, p_pension_kobo, p_reason, p_supersedes_id
  )
$$;

-- Was 20261122230000_payroll_adviser_engine.sql: the own-pay check first, on every row.
create or replace function public.import_payroll_opening_balances(
  p_organisation_id uuid,
  p_tax_year integer,
  p_as_of_month date,
  p_rows jsonb,
  p_reason text
)
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.assert_not_own_pay_rows(p_rows);
  select private.import_payroll_opening_balances(
    p_organisation_id, p_tax_year, p_as_of_month, p_rows, p_reason
  )
$$;

-- Was 20261122230000_payroll_adviser_engine.sql: the own-pay check first, on the declaration's
-- worker.
create or replace function public.verify_payroll_relief(
  p_organisation_id uuid,
  p_declaration_id uuid,
  p_decision text,
  p_note text default null
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.assert_not_own_relief(p_organisation_id, p_declaration_id);
  select private.verify_payroll_relief(p_organisation_id, p_declaration_id, p_decision, p_note)
$$;

-- Was 20261122230000_payroll_adviser_engine.sql: the own-pay check first.
create or replace function public.set_payroll_nhf_number(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_id uuid,
  p_nhf_number_enc bytea,
  p_last4 text,
  p_reason text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.assert_not_own_pay(array[p_worker_id]);
  select private.set_payroll_nhf_number(
    p_organisation_id, p_worker_id, p_id, p_nhf_number_enc, p_last4, p_reason
  )
$$;
