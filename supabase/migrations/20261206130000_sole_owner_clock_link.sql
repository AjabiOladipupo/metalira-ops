-- Slice MC.3 (owner, 5 Dec 2026, "yes please"; docs/PHASE_3.md "MC.3 Sole owner links their own
-- record"): a company's ONLY owner links their own manager login to their own employee record, so
-- they get the "Me" pages (My time, My hours, My leave, My pay). MC.1 lets only another owner link
-- an owner's login (MLMCE) and nobody starts a link to their own login (MLMC6); with one owner
-- nobody could. Both rules stay for every other case.
--
-- 1. private.link_own_clock_record_sole_owner (public wrapper of the same name): one step, owner
--    only, when the company has exactly one owner membership, counted under the organisation row
--    lock (FP.3's order: a second owner added at the same moment either waits for this to commit
--    or is seen and refuses it). It needs a PASSWORD sign-in in the last 5 minutes in a session
--    that still exists (FP.3's private.fresh_password_sign_in, the same check the solo
--    bank-account path makes), is refused for 14 days after a password reset or change, or an
--    emailed sign-in or recovery link (FP.3's private.solo_recent_recovery), and while FP.3's
--    other solo closures apply (review fix L3): an owner, super admin or finance user removed or
--    demoted in the last 30 days, a change cancelled from an emailed link in the last 30 days, or
--    the caller an owner for less than 7 days. The record is the one whose email equals the
--    owner's sign-in email, compared exactly as start_manager_clock_link does
--    (private.manager_clock_candidate), and the only current record with that email (review fix
--    L1). Every MC.1 refusal on the record and the login still applies (MLMC2 to MLMC5, MLMC7,
--    MLMCA, MLMCB, MLMCD, MLMCF). It inserts the link (pending, as the table's guard requires),
--    accepts it and sets memberships.worker_id in the same transaction, exactly as
--    accept_manager_clock_link does. The row triggers audit the link and the membership; an extra
--    audit row `manager_clock_link.sole_owner_self_link` marks it, with how many pay rates and
--    open-run pay items on the record the owner made themselves (review fix, money L1).
-- 2. private.sole_owner_clock_link_option (public wrapper): what My time and the owner's own
--    employee page show the owner: whether the one-step link is open, for which record (name and
--    staff ID only), and if not, why; and how many other members could set the owner's pay and
--    decide their leave (review fix, money L2: a warning, never a refusal). Null for anyone but an
--    owner of the company.
-- 3. private.manager_clock_link_owner_notice: restated in full from
--    20261206110000_manager_clock_in.sql with four new keys: `self_linked` (the person who asked
--    is the manager: only this path makes such a link), `manager_user_id` (so only that owner gets
--    the self-link wording, review fix L2), and `own_pay_rates` and `own_open_adjustments` (money
--    L1).
-- 4. Review fix, money M1: a BEFORE UPDATE trigger on public.workers (enabled always) refuses a
--    signed-in person changing a pay-affecting column of their own record (MLPOW), as pay rates
--    already are. The secret key and writes with no signed-in user pass.
--
-- Unchanged: unlinking stays owner or super admin, never one's own (MLMC6), and an owner's login
-- is unlinked by an owner only (MLMCE), so a sole owner's link stays until a second owner unlinks
-- it. A second owner joining later undoes nothing. The own-pay rules (MLPOA, MLPOW) and "never
-- one's own day or leave" read the link as MC.1's do.
--
-- New error codes: MLMCG the company has more than one owner (another owner starts the link,
-- MLMCE path); MLMCH no password sign-in in the last 5 minutes; MLMCI a password reset or change,
-- or an emailed sign-in or recovery link, in the last 14 days; MLMCJ an owner, super admin or
-- finance user removed or demoted in the last 30 days; MLMCK a change cancelled from an emailed
-- link in the last 30 days; MLMCL an owner for less than 7 days; MLMCM more than one current
-- record uses the owner's email. MLMC1 is reused for a caller who isn't an owner.

-- ---------------------------------------------------------------------------------------------
-- 1. Helpers
-- ---------------------------------------------------------------------------------------------

-- FP.3's solo closures that aren't about the bank account itself (review fix L3), as
-- private.solo_bank_change_blocker reads them: 'approver_left' (an owner, super admin or finance
-- user removed or demoted in the last 30 days), 'cancelled_by_link' (a solo change cancelled from
-- the emailed link in the last 30 days), 'owner_too_new' (an owner for less than 7 days, counted
-- from approver_since as FP.3 does), or null.
create function private.sole_owner_link_closure(p_organisation_id uuid, p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_since timestamptz;
begin
  if exists (
    select 1 from private.company_bank_approver_departures d
    where d.organisation_id = p_organisation_id
      and d.departed_at > now() - interval '30 days'
  ) then
    return 'approver_left';
  end if;
  if exists (
    select 1 from private.solo_bank_cancel_tokens t
    where t.organisation_id = p_organisation_id
      and t.used_at is not null
      and t.used_at > now() - interval '30 days'
  ) then
    return 'cancelled_by_link';
  end if;
  select coalesce(m.approver_since, m.created_at) into v_since
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = p_user_id
    and m.role::text = 'owner';
  if v_since is null or v_since > now() - interval '7 days' then
    return 'owner_too_new';
  end if;
  return null;
end;
$$;

revoke all on function private.sole_owner_link_closure(uuid, uuid) from public, anon, authenticated;

-- Money L1: the pay rates and the pay items in open runs (not released, reversed or discarded) on
-- a record that p_user_id made themselves.
create function private.own_pay_items_on_record(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_user_id uuid
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'own_pay_rates', (
      select count(*) from public.pay_rates r
      where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
        and r.created_by = p_user_id
    ),
    'own_open_adjustments', (
      select count(*) from public.payroll_adjustments a
      join public.payroll_runs pr on pr.organisation_id = a.organisation_id and pr.id = a.run_id
      where a.organisation_id = p_organisation_id and a.worker_id = p_worker_id
        and a.created_by = p_user_id
        and pr.status in ('draft', 'review', 'approved')
        and pr.discarded_at is null
    )
  )
$$;

revoke all on function private.own_pay_items_on_record(uuid, uuid, uuid)
  from public, anon, authenticated;

-- The current (not ended) records in the company whose email is p_user_id's confirmed sign-in
-- email (trimmed, any case, plain ASCII), as private.manager_clock_candidate compares them.
create function private.records_with_login_email(p_organisation_id uuid, p_user_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select w.id
  from public.workers w
  join auth.users u on u.id = p_user_id
  where w.organisation_id = p_organisation_id
    and w.status <> 'ended'
    and nullif(btrim(w.email), '') is not null
    and u.email is not null
    and u.email_confirmed_at is not null
    and btrim(w.email) ~ '^[!-~]+$'
    and btrim(u.email) ~ '^[!-~]+$'
    and lower(btrim(w.email)) = lower(btrim(u.email))
$$;

revoke all on function private.records_with_login_email(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. The one-step link
-- ---------------------------------------------------------------------------------------------

create function private.link_own_clock_record_sole_owner(p_organisation_id uuid, p_worker_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_membership public.memberships;
  v_worker public.workers;
  v_owners integer;
  v_closure text;
  v_items jsonb;
  v_id uuid;
  v_expires timestamptz := now() + interval '14 days';
begin
  if v_uid is null or p_organisation_id is null or p_worker_id is null then
    raise exception 'Sign in to do this.' using errcode = '42501';
  end if;
  perform private.assert_clock_link_not_lira();
  if not private.is_owner(p_organisation_id) then
    raise exception 'Only the company''s owner can link their own record this way.'
      using errcode = 'MLMC1';
  end if;
  -- Review fix (security M1, money L3): the organisation row lock first, as FP.3's solo path and
  -- memberships_solo_bank_revert take it, so the owner count below and a second owner added at
  -- the same moment never both pass: the other insert's trigger waits for this commit, or this
  -- waits for it and counts the new owner.
  perform 1 from public.organisations o where o.id = p_organisation_id for update;
  -- One link at a time for the record (as MC.1).
  perform pg_advisory_xact_lock(hashtextextended('manager_clock_link:' || p_worker_id::text, 0));
  select m.* into v_membership
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = v_uid
    and m.role::text = 'owner'
  for update;
  if not found then
    raise exception 'Only the company''s owner can link their own record this way.'
      using errcode = 'MLMC1';
  end if;
  select count(*) into v_owners
  from public.memberships m
  where m.organisation_id = p_organisation_id and m.role::text = 'owner';
  if v_owners <> 1 then
    raise exception 'Your company has more than one owner. Ask another owner to link your login on your employee page.'
      using errcode = 'MLMCG';
  end if;
  -- Review fix L3: FP.3's other solo closures.
  v_closure := private.sole_owner_link_closure(p_organisation_id, v_uid);
  if v_closure = 'approver_left' then
    raise exception 'An owner, super admin or finance user was removed or given another role in the last 30 days. Link your record after that.'
      using errcode = 'MLMCJ';
  elsif v_closure = 'cancelled_by_link' then
    raise exception 'A change was cancelled from an emailed link in the last 30 days. Link your record after that.'
      using errcode = 'MLMCK';
  elsif v_closure is not null then
    raise exception 'You became an owner of this company less than 7 days ago. Link your record after that.'
      using errcode = 'MLMCL';
  end if;
  -- FP.3's fresh sign-in: a password typed in the last 5 minutes, in a session that still exists.
  if not private.fresh_password_sign_in(interval '5 minutes') then
    raise exception 'Enter your password again to link your own record.' using errcode = 'MLMCH';
  end if;
  -- FP.3's 14-day closure after a password reset or change, or an emailed sign-in link.
  if private.solo_recent_recovery(v_uid) then
    raise exception 'Your password was reset or changed, or you signed in with an emailed link, in the last 14 days. Link your record after that.'
      using errcode = 'MLMCI';
  end if;
  if v_membership.worker_id is not null then
    raise exception 'Your login is already linked to an employee record.' using errcode = 'MLMC4';
  end if;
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
    raise exception 'This employee record has ended, so it can''t be linked.'
      using errcode = 'MLMC5';
  end if;
  -- Review fix L1: never when two current records use the owner's email (the page says so too).
  if (select count(*) from private.records_with_login_email(p_organisation_id, v_uid)) > 1 then
    raise exception 'More than one employee record uses the email you sign in with. Change the email on the one that isn''t yours.'
      using errcode = 'MLMCM';
  end if;

  -- Waiting links past their 14 days close first, as in start_manager_clock_link.
  update public.manager_clock_links l
  set status = 'cancelled', closed_at = now(), closed_by = null, close_reason = 'expired'
  where l.organisation_id = p_organisation_id
    and (l.worker_id = p_worker_id or l.membership_id = v_membership.id)
    and l.status = 'pending' and l.expires_at <= now();
  if exists (
    select 1 from public.manager_clock_links l
    where l.membership_id = v_membership.id and l.status in ('pending', 'accepted')
  ) then
    raise exception 'Your login already has a link waiting. Accept it on My time.'
      using errcode = 'MLMC4';
  end if;
  if exists (
    select 1 from public.manager_clock_links l
    where l.worker_id = p_worker_id and l.status in ('pending', 'accepted')
  ) or private.worker_has_login(p_organisation_id, p_worker_id) then
    raise exception 'This employee record already has a login of its own.' using errcode = 'MLMC3';
  end if;
  -- The record's email is the owner's own sign-in email, compared as start_manager_clock_link
  -- does (trimmed, any case, confirmed, plain ASCII).
  if private.manager_clock_candidate(p_organisation_id, p_worker_id)
    is distinct from v_membership.id then
    raise exception 'This employee record''s email isn''t the one you sign in with.'
      using errcode = 'MLMC2';
  end if;
  if private.worker_email_changed_recently(p_organisation_id, p_worker_id) then
    raise exception 'This employee record is new or its email changed in the last 7 days. Link it after that.'
      using errcode = 'MLMCB';
  end if;
  if private.login_email_changed_recently(v_uid) then
    raise exception 'Your login''s email changed in the last 7 days. Link it after that.'
      using errcode = 'MLMCF';
  end if;

  v_items := private.own_pay_items_on_record(p_organisation_id, p_worker_id, v_uid);

  -- Inserted pending (the table's guard), then accepted and set on the membership exactly as
  -- accept_manager_clock_link does, all in this transaction.
  insert into public.manager_clock_links (
    organisation_id, worker_id, membership_id, manager_user_id, requested_by, expires_at
  ) values (
    p_organisation_id, p_worker_id, v_membership.id, v_uid, v_uid, v_expires
  )
  returning id into v_id;
  update public.manager_clock_links
  set status = 'accepted', accepted_at = now()
  where id = v_id;
  update public.memberships
  set worker_id = p_worker_id
  where id = v_membership.id;

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id,
    v_uid,
    'manager_clock_link.sole_owner_self_link',
    'manager_clock_links',
    v_id,
    null,
    jsonb_build_object(
      'worker_id', p_worker_id,
      'membership_id', v_membership.id,
      'solo_self_link', true,
      'owners', v_owners,
      'fresh_password', true
    ) || v_items
  );
  return jsonb_build_object(
    'link_id', v_id,
    'organisation_id', p_organisation_id,
    'worker_id', p_worker_id
  ) || v_items;
end;
$$;

revoke all on function private.link_own_clock_record_sole_owner(uuid, uuid) from public, anon;
grant execute on function private.link_own_clock_record_sole_owner(uuid, uuid) to authenticated;

create function public.link_own_clock_record_sole_owner(p_organisation_id uuid, p_worker_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$ select private.link_own_clock_record_sole_owner(p_organisation_id, p_worker_id) $$;

revoke all on function public.link_own_clock_record_sole_owner(uuid, uuid) from public, anon;
grant execute on function public.link_own_clock_record_sole_owner(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. What the owner is shown
-- ---------------------------------------------------------------------------------------------

-- For an owner of the company only (null for anyone else): `state` is one of
--   available          the one-step link is open for `worker_id` (name and staff ID given);
--   linked             the owner's login is already linked;
--   other_owners       the company has more than one owner (another owner starts it);
--   no_record          no employee record uses the owner's sign-in email;
--   several            more than one current record uses it (MLMCM);
--   ended              the only record with it has ended;
--   pending            a link for the login or the record is waiting (accept it on My time);
--   has_login          the record has a login of its own;
--   record_new         the record is new or its email changed in the last 7 days (MLMCB);
--   email_changed      the owner's sign-in email changed in the last 7 days (MLMCF);
--   recent_recovery    a password reset or change, or an emailed link, in 14 days (MLMCI);
--   approver_left      an owner, super admin or finance user left in 30 days (MLMCJ);
--   cancelled_by_link  a change cancelled from an emailed link in 30 days (MLMCK);
--   owner_too_new      an owner for less than 7 days (MLMCL).
-- With a record, also `other_deciders`: how many other members hold the HR or super admin pack
-- (money L2, who could set the owner's pay and decide their leave once linked). The fresh
-- password is asked for on the action, not here.
create function private.sole_owner_clock_link_option(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_membership public.memberships;
  v_email text;
  v_matches integer;
  v_worker public.workers;
  v_record jsonb;
  v_closure text;
begin
  if v_uid is null or p_organisation_id is null then
    return null;
  end if;
  select m.* into v_membership
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = v_uid
    and m.role::text = 'owner';
  if not found then
    return null;
  end if;
  if v_membership.worker_id is not null then
    return jsonb_build_object('state', 'linked');
  end if;
  if (
    select count(*) from public.memberships m
    where m.organisation_id = p_organisation_id and m.role::text = 'owner'
  ) <> 1 then
    return jsonb_build_object('state', 'other_owners');
  end if;

  select btrim(u.email) into v_email
  from auth.users u
  where u.id = v_uid and u.email_confirmed_at is not null;
  if nullif(v_email, '') is null or v_email !~ '^[!-~]+$' then
    return jsonb_build_object('state', 'no_record');
  end if;
  select count(*) into v_matches from private.records_with_login_email(p_organisation_id, v_uid);
  if v_matches > 1 then
    return jsonb_build_object('state', 'several');
  end if;
  select w.* into v_worker
  from public.workers w
  where w.organisation_id = p_organisation_id
    and nullif(btrim(w.email), '') is not null
    and lower(btrim(w.email)) = lower(v_email)
  order by (w.status = 'ended'), w.created_at desc, w.id
  limit 1;
  if not found then
    return jsonb_build_object('state', 'no_record');
  end if;
  v_record := jsonb_build_object(
    'worker_id', v_worker.id,
    'worker_name', btrim(v_worker.first_name || ' ' || v_worker.last_name),
    'staff_id', v_worker.staff_id,
    'other_deciders', (
      select count(distinct m.user_id) from public.memberships m
      where m.organisation_id = p_organisation_id
        and m.user_id <> v_uid
        and m.packs && array['hr', 'super_admin']::public.membership_role[]
    )
  );
  if v_worker.status = 'ended' then
    return v_record || jsonb_build_object('state', 'ended');
  end if;
  if exists (
    select 1 from public.manager_clock_links l
    where (l.membership_id = v_membership.id or l.worker_id = v_worker.id)
      and l.status = 'pending' and l.expires_at > now()
  ) then
    return v_record || jsonb_build_object('state', 'pending');
  end if;
  if exists (
    select 1 from public.manager_clock_links l
    where l.worker_id = v_worker.id and l.status = 'accepted'
  ) or private.worker_has_login(p_organisation_id, v_worker.id) then
    return v_record || jsonb_build_object('state', 'has_login');
  end if;
  if private.manager_clock_candidate(p_organisation_id, v_worker.id)
    is distinct from v_membership.id then
    return jsonb_build_object('state', 'no_record');
  end if;
  v_closure := private.sole_owner_link_closure(p_organisation_id, v_uid);
  if v_closure is not null then
    return v_record || jsonb_build_object('state', v_closure);
  end if;
  if private.worker_email_changed_recently(p_organisation_id, v_worker.id) then
    return v_record || jsonb_build_object('state', 'record_new');
  end if;
  if private.login_email_changed_recently(v_uid) then
    return v_record || jsonb_build_object('state', 'email_changed');
  end if;
  if private.solo_recent_recovery(v_uid) then
    return v_record || jsonb_build_object('state', 'recent_recovery');
  end if;
  return v_record || jsonb_build_object('state', 'available');
end;
$$;

revoke all on function private.sole_owner_clock_link_option(uuid) from public, anon;
grant execute on function private.sole_owner_clock_link_option(uuid) to authenticated;

create function public.sole_owner_clock_link_option(p_organisation_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.sole_owner_clock_link_option(p_organisation_id) $$;

revoke all on function public.sole_owner_clock_link_option(uuid) from public, anon;
grant execute on function public.sole_owner_clock_link_option(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. The owners' email
-- ---------------------------------------------------------------------------------------------

-- Restated in full from 20261206110000_manager_clock_in.sql (7g); only `manager_user_id`,
-- `self_linked`, `own_pay_rates` and `own_open_adjustments` are new.
create or replace function private.manager_clock_link_owner_notice(p_link_id uuid)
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
      -- Slice MC.3: only the sole owner's one-step link is asked for by the manager themselves;
      -- only that owner's own copy of the email says "your login" (review fix L2).
      'manager_user_id', l.manager_user_id,
      'self_linked', l.requested_by = l.manager_user_id,
      'owner_user_ids', coalesce((
        select jsonb_agg(ow.user_id order by ow.created_at, ow.id)
        from public.memberships ow
        where ow.organisation_id = l.organisation_id and ow.role = 'owner'
      ), '[]'::jsonb)
    ) || private.own_pay_items_on_record(l.organisation_id, l.worker_id, l.manager_user_id)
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

-- ---------------------------------------------------------------------------------------------
-- 5. Review fix, money M1: nobody changes the pay-affecting details of their own record
-- ---------------------------------------------------------------------------------------------

-- BEFORE UPDATE on public.workers: a signed-in person (identity from the session, or the request's
-- user when the session isn't trusted, as private.assert_not_own_pay) whose own record this is,
-- or ever was through a clock-in link (private.my_identity_worker_ids), can't change a column the
-- payroll engine reads for pay, tax, pension, NHF or proration: employment type, start and end
-- date, usual working days, NHF opt-in, tax state, PFA, the declared rent and its stamp, TIN and
-- currency (MLPOW). `status` is left out: ending employment has its own "never your own" check
-- (end_employment), and no flow lets a person change it on their own record. Bank details have
-- their own two-person flow. Anyone else's change, the secret key and writes with no signed-in
-- user (imports run by the server, self-onboarding's public form, migrations) pass.
create function private.workers_not_own_pay()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (new.employment_type, new.start_date, new.end_date, new.usual_work_days, new.nhf_opt_in,
      new.tax_state, new.pfa_name, new.annual_rent_declared_kobo, new.rent_declared_at,
      new.rent_declared_by, new.tin, new.currency)
    is distinct from
     (old.employment_type, old.start_date, old.end_date, old.usual_work_days, old.nhf_opt_in,
      old.tax_state, old.pfa_name, old.annual_rent_declared_kobo, old.rent_declared_at,
      old.rent_declared_by, old.tin, old.currency) then
    perform private.assert_not_own_pay(array[old.id]);
  end if;
  return new;
end;
$$;

revoke all on function private.workers_not_own_pay() from public, anon, authenticated;

create trigger workers_not_own_pay
  before update on public.workers
  for each row execute function private.workers_not_own_pay();
alter table public.workers enable always trigger workers_not_own_pay;
