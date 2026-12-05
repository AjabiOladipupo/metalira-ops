-- Slice MC.3 (owner, 5 Dec 2026, "yes please"; docs/PHASE_3.md "MC.3 Sole owner links their own
-- record"): a company's ONLY owner links their own manager login to their own employee record, so
-- they get the "Me" pages (My time, My hours, My leave, My pay). MC.1 lets only another owner link
-- an owner's login (MLMCE) and nobody starts a link to their own login (MLMC6); with one owner
-- nobody could. Both rules stay for every other case.
--
-- 1. private.link_own_clock_record_sole_owner (public wrapper of the same name): one step, owner
--    only, when the company has exactly one owner membership. It needs a PASSWORD sign-in in the
--    last 5 minutes in a session that still exists (FP.3's private.fresh_password_sign_in, the
--    same check the solo bank-account path makes) and is refused for 14 days after a password
--    reset or change, or an emailed sign-in or recovery link (FP.3's private.solo_recent_recovery).
--    The record is the one whose email equals the owner's sign-in email, compared exactly as
--    start_manager_clock_link does (private.manager_clock_candidate). Every MC.1 refusal on the
--    record and the login still applies (MLMC2 to MLMC5, MLMC7, MLMCA, MLMCB, MLMCD, MLMCF). It
--    inserts the link (pending, as the table's guard requires), accepts it and sets
--    memberships.worker_id in the same transaction, exactly as accept_manager_clock_link does, so
--    the memberships triggers see an accepted link. The row triggers audit the link and the
--    membership; an extra audit row `manager_clock_link.sole_owner_self_link` marks it.
-- 2. private.sole_owner_clock_link_option (public wrapper): what My time and the owner's own
--    employee page show the owner: whether the one-step link is open, for which record (name and
--    staff ID only), and if not, why. Null for anyone but an owner of the company.
-- 3. private.manager_clock_link_owner_notice: restated in full from
--    20261206110000_manager_clock_in.sql with one new key, `self_linked` (the person who asked is
--    the manager: only this path makes such a link), so the owners' email says the owner linked
--    their own login.
--
-- Unchanged: unlinking stays owner or super admin, never one's own (MLMC6), and an owner's login
-- is unlinked by an owner only (MLMCE), so a sole owner's link stays until a second owner unlinks
-- it. A second owner joining later undoes nothing. The own-pay rules (MLPOA, MLPOW) and "never
-- one's own day or leave" read the link as MC.1's do.
--
-- New error codes: MLMCG the company has more than one owner (another owner starts the link,
-- MLMCE path); MLMCH no password sign-in in the last 5 minutes; MLMCI a password reset or change,
-- or an emailed sign-in or recovery link, in the last 14 days. MLMC1 is reused for a caller who
-- isn't an owner.

-- ---------------------------------------------------------------------------------------------
-- 1. The one-step link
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
  -- One link at a time for the record (as MC.1), and the owner's membership row locked so the
  -- owner count and the link are read and written together.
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
    )
  );
  return jsonb_build_object(
    'link_id', v_id,
    'organisation_id', p_organisation_id,
    'worker_id', p_worker_id
  );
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
-- 2. What the owner is shown
-- ---------------------------------------------------------------------------------------------

-- For an owner of the company only (null for anyone else): `state` is one of
--   available        the one-step link is open for `worker_id` (name and staff ID given);
--   linked           the owner's login is already linked;
--   other_owners     the company has more than one owner (another owner starts it);
--   no_record        no employee record uses the owner's sign-in email;
--   several          more than one current record uses it;
--   ended            the only record with it has ended;
--   pending          a link for the login or the record is waiting (accept it on My time);
--   has_login        the record has a login of its own;
--   record_new       the record is new or its email changed in the last 7 days (MLMCB);
--   email_changed    the owner's sign-in email changed in the last 7 days (MLMCF);
--   recent_recovery  a password reset or change, or an emailed link, in the last 14 days (MLMCI).
-- The fresh password is asked for on the action, not here.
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
  select count(*) into v_matches
  from public.workers w
  where w.organisation_id = p_organisation_id
    and w.status <> 'ended'
    and nullif(btrim(w.email), '') is not null
    and lower(btrim(w.email)) = lower(v_email);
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
    'staff_id', v_worker.staff_id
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
-- 3. The owners' email says when the owner linked their own login
-- ---------------------------------------------------------------------------------------------

-- Restated in full from 20261206110000_manager_clock_in.sql (7g); only `self_linked` is new.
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
      -- Slice MC.3: only the sole owner's one-step link is asked for by the manager themselves.
      'self_linked', l.requested_by = l.manager_user_id,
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
