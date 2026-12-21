-- Slice 11.14: fewer, better emails (owner, 21 Dec 2026; docs/PHASE_11.md "11.14").
-- Every object here is new; no migration in production is edited.
--
-- 1. public.manager_email_preferences: whether a manager gets the one "Today at <company>" email
--    each morning (06:00), which replaces the separate leave, overdue task, certificate,
--    low-stock and probation emails for them. Insert-only history, one row each time a person
--    switches it: the latest row for a person and company is in force, and no row means on
--    (the default). A person reads only their own rows. Written only by set_daily_email.
-- 2. set_daily_email(org, on): any manager of the company (a pack that is one of the manager
--    packs) sets their own switch; a call that changes nothing adds no row. Never through Lira.
-- 3. daily_digest_facts(org, user, keys, ...): the morning job's counts for one manager. The job
--    has no signed-in person, and the app's own counts (Home's "Needs you today") are worked out
--    under the person's session, so this is the same set of counts worked out from the person's
--    own membership: one function, secret key only, for a manager of that company, naming only
--    the counts the server asks for (the server decides which rows the person's role, areas and
--    the company's modules allow, with the same check as Home). Counts only: no name, amount,
--    personal number or file is read. Nothing signs in as the person.
--
-- 4. claim_daily_digest_email(org, ref, record): the morning email's own claim (review M1), modelled
--    on claim_project_notice_email. 'daily_digest' rows are left out of private.emails_sent_24h
--    (restated from the project-notices migration, every line kept, one more kind left out), so
--    the shared 30 and 80 a day that payroll, leave, worker and security emails depend on can
--    neither starve the digest nor be used up by it. The claim is once for each reference (the
--    company, the day and the person) and has its own ceilings: 60 emails a company and, across
--    every company, the platform ceiling the server passes (default 40) in 24 hours.
--    It is called in two steps so a claim is never burned without a send: `record` false only
--    asks (nothing is written), the server sends, then `record` true writes the row. A row in
--    manager_emails of kind 'daily_digest' therefore means the email went.
--
-- The table: RLS through private.user_org_ids() and the person's own id, no write grants (only
-- the definer writes), audited on insert, truncate guard, and 9.2's deletion bypass on the
-- guard (written by hand). No CR.4 area: a person's own email setting belongs to no part of the
-- app a custom role can hide.
--
-- Review fixes (slice 11.14 security review, same migration, nothing of it in production yet):
-- M1 the claim above; M2 a suspended (held) company gets no morning email (`{}`); M3 the
-- probation count follows the old reminder's recipients exactly (the server passes who can see
-- People, see p_people_viewers).
-- Re-review fix (same migration): M-1 a platform-wide ceiling on digests in 24 hours
-- (p_platform_cap, clamped to 0 to 5000 in the function), apart from the shared caps.
--
-- Refusals: MLEM0 through Lira; MLEM1 not a manager of this company; MLEM2 the switch history is
-- kept as it was; MLEM3 the switch needs a yes or no.

-- ---------------------------------------------------------------------------------------------
-- 1. manager_email_preferences
-- ---------------------------------------------------------------------------------------------

create table public.manager_email_preferences (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  user_id uuid not null,
  daily_email boolean not null default true,
  set_at timestamptz not null default clock_timestamp(),
  constraint manager_email_preferences_organisation_id_id_key unique (organisation_id, id)
);

create index manager_email_preferences_latest_idx
  on public.manager_email_preferences (organisation_id, user_id, set_at desc, id desc);

comment on table public.manager_email_preferences is
  'Whether a manager gets the one morning email, "Today at <company>" (slice 11.14). Insert-only history: the latest row for a person and company is in force and no row means on. A person reads only their own rows. Written only by set_daily_email.';

create function private.manager_email_preferences_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'The email setting is kept as it was set. Switch it again to change it.'
    using errcode = 'MLEM2';
end;
$$;

revoke all on function private.manager_email_preferences_guard() from public, anon, authenticated;

-- 9.2's deletion bypass, written by hand: the guard stands aside only for the deleting company's
-- own rows inside delete_company_data's transaction.
create trigger manager_email_preferences_guard before update or delete
  on public.manager_email_preferences
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.manager_email_preferences_guard();
create trigger manager_email_preferences_no_truncate before truncate
  on public.manager_email_preferences
  for each statement execute function private.append_only_no_truncate();
alter table public.manager_email_preferences
  enable always trigger manager_email_preferences_guard;
alter table public.manager_email_preferences
  enable always trigger manager_email_preferences_no_truncate;

create trigger manager_email_preferences_audit after insert on public.manager_email_preferences
  for each row execute function private.audit_row_change();

alter table public.manager_email_preferences enable row level security;

revoke all on table public.manager_email_preferences from anon, authenticated, service_role;
revoke truncate on table public.manager_email_preferences from public;
grant select on table public.manager_email_preferences to authenticated, service_role;

-- A person reads only their own rows, in a company they belong to.
create policy manager_email_preferences_select on public.manager_email_preferences
  for select to authenticated
  using (
    organisation_id in (select private.user_org_ids())
    and user_id = (select private.session_uid())
  );

-- ---------------------------------------------------------------------------------------------
-- 2. set_daily_email
-- ---------------------------------------------------------------------------------------------

create function private.set_daily_email(p_organisation_id uuid, p_on boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_latest boolean;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Your morning email is switched on or off on screen, not through Lira.'
      using errcode = 'MLEM0';
  end if;
  if v_uid is null or p_organisation_id is null or not exists (
    select 1
    from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = v_uid
      and m.packs && private.manager_packs()
  ) then
    raise exception 'Only a manager of this company has the morning email.'
      using errcode = 'MLEM1';
  end if;
  if p_on is null then
    raise exception 'Choose on or off.' using errcode = 'MLEM3';
  end if;

  -- One switch at a time for one person and company, so two clicks queue up.
  perform pg_advisory_xact_lock(hashtextextended('manager_email_preference|' || p_organisation_id::text || '|' || v_uid::text, 0));

  select p.daily_email into v_latest
  from public.manager_email_preferences p
  where p.organisation_id = p_organisation_id and p.user_id = v_uid
  order by p.set_at desc, p.id desc
  limit 1;

  -- No row means on. A call that changes nothing adds no row.
  if coalesce(v_latest, true) = p_on then
    return jsonb_build_object('daily_email', p_on, 'changed', false);
  end if;

  insert into public.manager_email_preferences (organisation_id, user_id, daily_email)
  values (p_organisation_id, v_uid, p_on);

  return jsonb_build_object('daily_email', p_on, 'changed', true);
end;
$$;

revoke all on function private.set_daily_email(uuid, boolean) from public, anon;
grant execute on function private.set_daily_email(uuid, boolean) to authenticated;

create function public.set_daily_email(p_organisation_id uuid, p_on boolean)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_daily_email(p_organisation_id, p_on)
$$;

revoke all on function public.set_daily_email(uuid, boolean) from public, anon;
grant execute on function public.set_daily_email(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. daily_digest_facts: the morning email's counts for one manager (secret key only)
-- ---------------------------------------------------------------------------------------------
-- The server decides which counts a person gets (the same plan as Home: the row's screen must
-- open for them by their packs, areas and the company's modules; approvals only for roles that
-- approve and not while an owner hasn't confirmed them) and passes those keys. A key not asked
-- for is not worked out. Each count below is the same rule as the one Home reads under the
-- person's own session, worked out from their membership:
--   pay_runs         payroll runs waiting in review that the person did not prepare, work out or
--                    submit (as countPayRunsWaiting)
--   bank_changes     worker bank-detail changes waiting that they didn't request and aren't about
--                    their own record
--   company_bank     company bank account changes waiting that they didn't request
--   timesheets       open (pending or disputed) timesheet days in the two date ranges the server
--                    gives (this pay period and the last, up to yesterday): an owner, admin or
--                    ops manager (p_decides_all) decides anyone's but their own; everyone else
--                    only their reportees' (a record whose line manager is their membership or
--                    their own worker record, a clock-in link's record left out, as
--                    private.my_line_manager_keys)
--   leave            requests at the step the person decides: step 1 (the line manager, else an
--                    owner, admin or ops manager when the worker has none who can sign in; never
--                    one's own) and step 2 (owner, admin or HR)
--   certificates     workers' own uploads waiting for a check, not the person's own
--   cert_expiring / cert_expired
--                    active certificates inside their warning window / past expiry, workers still
--                    active (the old certificate digest's totals; counts only)
--   worker_invites   active workers with an open app invite and no PIN yet
--   manager_invites  manager invites sent and not yet accepted, revoked or expired
--   tasks            open tasks past their deadline assigned to the person as a manager still on
--                    the project (private.project_task_manager_ok), projects not cancelled
--   low_stock        items at or below their reorder level in active stores: every store for an
--                    operations manager, their own stores for a store keeper
--   probations       undecided probations ending within 14 days or past, counted for the person
--                    where they are one of that probation's old-reminder recipients: among the
--                    managers who can see People (p_people_viewers) and aren't the employee, the
--                    HR (holding hr, not super admin) of that probation, else the owners and
--                    super admins
-- Returns {} for someone who isn't a manager of that company and for a company under any hold
-- (suspended or banned).

create function private.daily_digest_facts(
  p_organisation_id uuid,
  p_user_id uuid,
  p_keys text[],
  p_decides_all boolean,
  p_prev_from date,
  p_prev_to date,
  p_cur_from date,
  p_cur_to date,
  p_people_viewers uuid[] default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_m public.memberships%rowtype;
  v_today date;
  v_key_worker uuid;
  v_keys text[] := coalesce(p_keys, '{}'::text[]);
  v_out jsonb := '{}'::jsonb;
  v_n integer;
  v_n2 integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server sends the morning email.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_user_id is null then
    return '{}'::jsonb;
  end if;
  select m.* into v_m
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = p_user_id
    and m.packs && private.manager_packs()
  limit 1;
  -- A suspended or banned company (any hold) sends nothing (review M2).
  if v_m.id is null or private.company_hold(p_organisation_id) is not null then
    return '{}'::jsonb;
  end if;
  v_today := private.org_today(p_organisation_id);
  -- A manager's own worker record counts as theirs for line management only with no clock-in
  -- link (as private.my_line_manager_keys).
  v_key_worker := case when private.membership_clock_linked(v_m.id) then null else v_m.worker_id end;

  if 'pay_runs' = any (v_keys) then
    select count(*)::integer into v_n
    from public.payroll_runs r
    where r.organisation_id = p_organisation_id
      and r.status = 'review'
      and r.discarded_at is null
      and r.prepared_by is distinct from p_user_id
      and r.calculated_by is distinct from p_user_id
      and r.submitted_by is distinct from p_user_id;
    v_out := v_out || jsonb_build_object('pay_runs', v_n);
  end if;

  if 'bank_changes' = any (v_keys) then
    select count(*)::integer into v_n
    from public.bank_detail_changes c
    where c.organisation_id = p_organisation_id
      and c.status = 'pending'
      and c.requested_by <> p_user_id
      and (v_m.worker_id is null or c.worker_id <> v_m.worker_id);
    v_out := v_out || jsonb_build_object('bank_changes', v_n);
  end if;

  if 'company_bank' = any (v_keys) then
    select count(*)::integer into v_n
    from public.organisation_bank_accounts a
    where a.organisation_id = p_organisation_id
      and a.status = 'pending'
      and a.requested_by <> p_user_id;
    v_out := v_out || jsonb_build_object('company_bank', v_n);
  end if;

  if 'timesheets' = any (v_keys) then
    v_n := 0;
    v_n2 := 0;
    if p_prev_from is not null and p_prev_to is not null and p_prev_to >= p_prev_from then
      select count(*)::integer into v_n
      from public.timesheet_lines l
      where l.organisation_id = p_organisation_id
        and l.status in ('pending', 'disputed')
        and l.work_date between p_prev_from and p_prev_to
        and (
          case when coalesce(p_decides_all, false)
            then v_m.worker_id is null or l.worker_id <> v_m.worker_id
            else l.worker_id in (
              select w.id from public.workers w
              where w.organisation_id = p_organisation_id
                and (
                  w.line_manager_membership_id = v_m.id
                  or (v_key_worker is not null and w.line_manager_worker_id = v_key_worker)
                )
            )
          end
        );
    end if;
    if p_cur_from is not null and p_cur_to is not null and p_cur_to >= p_cur_from then
      select count(*)::integer into v_n2
      from public.timesheet_lines l
      where l.organisation_id = p_organisation_id
        and l.status in ('pending', 'disputed')
        and l.work_date between p_cur_from and p_cur_to
        and (
          case when coalesce(p_decides_all, false)
            then v_m.worker_id is null or l.worker_id <> v_m.worker_id
            else l.worker_id in (
              select w.id from public.workers w
              where w.organisation_id = p_organisation_id
                and (
                  w.line_manager_membership_id = v_m.id
                  or (v_key_worker is not null and w.line_manager_worker_id = v_key_worker)
                )
            )
          end
        );
    end if;
    v_out := v_out || jsonb_build_object('timesheets_last', v_n, 'timesheets_this', v_n2);
  end if;

  if 'leave' = any (v_keys) then
    select count(*)::integer into v_n
    from public.leave_requests r
    where r.organisation_id = p_organisation_id
      and (v_m.worker_id is null or r.worker_id <> v_m.worker_id)
      and (
        (
          r.status = 'pending_line_manager'
          and case
            when private.leave_has_line_manager(p_organisation_id, r.worker_id)
              then exists (
                select 1 from public.workers w
                where w.organisation_id = p_organisation_id
                  and w.id = r.worker_id
                  and (
                    w.line_manager_membership_id = v_m.id
                    or (v_key_worker is not null and w.line_manager_worker_id = v_key_worker)
                  )
              )
            else v_m.packs::text[] && array['owner', 'admin', 'ops_manager']
          end
        )
        or (
          r.status = 'pending_hr'
          and v_m.packs::text[] && array['owner', 'admin', 'hr']
        )
      );
    v_out := v_out || jsonb_build_object('leave', v_n);
  end if;

  if 'certificates' = any (v_keys) then
    select count(*)::integer into v_n
    from public.worker_certificates c
    where c.organisation_id = p_organisation_id
      and c.status = 'pending'
      and (v_m.worker_id is null or c.worker_id <> v_m.worker_id)
      and (c.created_by is null or c.created_by <> p_user_id);
    v_out := v_out || jsonb_build_object('certificates', v_n);
  end if;

  if 'cert_expiring' = any (v_keys) then
    select
      (count(*) filter (where c.expires_on >= v_today and c.expires_on - t.warn_days <= v_today))::integer,
      (count(*) filter (where c.expires_on < v_today))::integer
    into v_n, v_n2
    from public.worker_certificates c
    join public.certificate_types t
      on t.organisation_id = c.organisation_id and t.id = c.certificate_type_id
    join public.workers w on w.organisation_id = c.organisation_id and w.id = c.worker_id
    where c.organisation_id = p_organisation_id
      and w.status = 'active'
      and c.status = 'active'
      and c.expires_on is not null;
    v_out := v_out || jsonb_build_object('cert_expiring', v_n, 'cert_expired', v_n2);
  end if;

  if 'worker_invites' = any (v_keys) then
    select count(distinct i.worker_id)::integer into v_n
    from public.worker_invites i
    join public.workers w on w.organisation_id = i.organisation_id and w.id = i.worker_id
    where i.organisation_id = p_organisation_id
      and i.used_at is null
      and i.revoked_at is null
      and i.expires_at > now()
      and w.status = 'active'
      and not exists (
        select 1 from public.worker_credentials c
        where c.organisation_id = i.organisation_id
          and c.worker_id = i.worker_id
          and c.pin_set_at is not null
      );
    v_out := v_out || jsonb_build_object('worker_invites', v_n);
  end if;

  if 'manager_invites' = any (v_keys) then
    select count(*)::integer into v_n
    from public.membership_invites i
    where i.organisation_id = p_organisation_id
      and i.accepted_at is null
      and i.revoked_at is null
      and i.expires_at > now();
    v_out := v_out || jsonb_build_object('manager_invites', v_n);
  end if;

  if 'tasks' = any (v_keys) then
    select count(*)::integer into v_n
    from public.project_tasks t
    join public.projects p on p.id = t.project_id
    where t.organisation_id = p_organisation_id
      and t.assignee_membership_id = v_m.id
      and p.status <> 'cancelled'
      and t.status in ('todo', 'in_progress', 'blocked')
      and t.due_date is not null
      and t.due_date < v_today
      and private.project_task_manager_ok(t.project_id, v_m.id);
    v_out := v_out || jsonb_build_object('tasks', v_n);
  end if;

  if 'low_stock' = any (v_keys) then
    select count(*)::integer into v_n
    from public.stores s
    join (
      select mv.store_id, mv.item_id, sum(mv.qty_milli) as qty
      from public.stock_movements mv
      where mv.organisation_id = p_organisation_id
      group by mv.store_id, mv.item_id
    ) h on h.store_id = s.id
    join public.items i on i.organisation_id = s.organisation_id and i.id = h.item_id
    where s.organisation_id = p_organisation_id
      and s.status = 'active'
      and i.status = 'active'
      and i.reorder_level_milli > 0
      and h.qty <= i.reorder_level_milli
      and (
        v_m.packs::text[] && array['ops_manager']
        or (
          s.keeper_membership_id = v_m.id
          and v_m.packs::text[] && private.stock_keeper_packs()
        )
      );
    v_out := v_out || jsonb_build_object('low_stock', v_n);
  end if;

  if 'probations' = any (v_keys) then
    -- The old reminder's recipients, probation by probation (review M3): among the managers who
    -- can see People (p_people_viewers: the server's list) and aren't the employee themselves,
    -- the company's HR (holding hr and not super admin), else its owners and super admins.
    v_n := 0;
    if v_m.user_id = any (coalesce(p_people_viewers, '{}'::uuid[])) then
      select count(*)::integer into v_n
      from public.worker_probations p
      join public.workers w on w.organisation_id = p.organisation_id and w.id = p.worker_id
      join public.organisations o on o.id = p.organisation_id
      where p.organisation_id = p_organisation_id
        and w.status = 'active'
        and o.people_enabled
        and p.ends_on <= v_today + 14
        and v_m.worker_id is distinct from p.worker_id
        and not exists (
          select 1 from public.probation_decisions d
          where d.organisation_id = p.organisation_id and d.probation_id = p.id
            and d.decision in ('confirmed', 'ended')
        )
        and case
          when exists (
            select 1 from public.memberships h
            where h.organisation_id = p_organisation_id
              and h.user_id = any (coalesce(p_people_viewers, '{}'::uuid[]))
              and h.packs::text[] && array['hr']
              and not (h.packs::text[] && array['super_admin'])
              and h.worker_id is distinct from p.worker_id
          )
            then v_m.packs::text[] && array['hr'] and not (v_m.packs::text[] && array['super_admin'])
          else v_m.packs::text[] && array['owner', 'super_admin']
        end;
    end if;
    v_out := v_out || jsonb_build_object('probations', v_n);
  end if;

  return v_out;
end;
$$;

revoke all on function private.daily_digest_facts(uuid, uuid, text[], boolean, date, date, date, date, uuid[])
  from public, anon, authenticated;
grant execute on function private.daily_digest_facts(uuid, uuid, text[], boolean, date, date, date, date, uuid[])
  to service_role;

create function public.daily_digest_facts(
  p_organisation_id uuid,
  p_user_id uuid,
  p_keys text[],
  p_decides_all boolean,
  p_prev_from date,
  p_prev_to date,
  p_cur_from date,
  p_cur_to date,
  p_people_viewers uuid[] default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.daily_digest_facts(
    p_organisation_id, p_user_id, p_keys, p_decides_all,
    p_prev_from, p_prev_to, p_cur_from, p_cur_to, p_people_viewers
  )
$$;

revoke all on function public.daily_digest_facts(uuid, uuid, text[], boolean, date, date, date, date, uuid[])
  from public, anon, authenticated;
grant execute on function public.daily_digest_facts(uuid, uuid, text[], boolean, date, date, date, date, uuid[])
  to service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. The morning email's own claim (review M1)
-- ---------------------------------------------------------------------------------------------

-- Restated from the project-notices migration (20261212120000) keeping every line, with one more
-- kind left out: the morning email never counts against the shared caps.
create or replace function private.emails_sent_24h(p_organisation_id uuid)
returns table (company integer, overall integer)
language sql
stable
security definer
set search_path = ''
as $$
  with sent as (
    select i.organisation_id, 1 as n
    from public.inbox_items i
    where i.emailed_at > now() - interval '24 hours'
    union all
    select e.organisation_id, e.recipients
    from public.manager_emails e
    where e.created_at > now() - interval '24 hours'
      and e.kind <> 'incident_high'
      and e.kind not in ('project_scope_raised', 'project_scope_decided', 'project_kpi_red')
      and e.kind <> 'daily_digest'
  )
  select
    coalesce(sum(n) filter (where organisation_id = p_organisation_id), 0)::integer,
    coalesce(sum(n), 0)::integer
  from sent
$$;

revoke all on function private.emails_sent_24h(uuid) from public, anon, authenticated;
grant execute on function private.emails_sent_24h(uuid) to service_role;

-- One morning email a reference (the company, the day and the person: the server makes it), at
-- most 60 a company in any 24 hours (two days of 20 managers and then some, so yesterday's
-- emails can't starve today's), and at most p_platform_cap across every company in any 24 hours
-- (re-review M-1: the per-company ceiling alone never binds, so many small companies could burn
-- the account's daily Resend quota and starve payroll, security, invite and worker emails). The
-- server passes the platform ceiling from DAILY_DIGEST_PLATFORM_CAP (default 40, under Resend
-- Free's 100 a day, kept apart from the shared 80); it is clamped here to 0 to 5000, so a mis-set
-- value can't switch the limit off. With p_record false it only answers whether a claim would be
-- granted and writes nothing; with p_record true it writes the row (the server does that after
-- the email went, so a failed send never burns a claim). False when the reference was claimed
-- already or a ceiling would pass. Own lock, not the shared caps'.
create function private.claim_daily_digest_email(
  p_organisation_id uuid,
  p_ref_id uuid,
  p_record boolean,
  p_platform_cap integer
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_platform_cap integer;
begin
  if p_organisation_id is null or p_ref_id is null or p_record is null
     or p_platform_cap is null then
    raise exception 'Name the company, the reference, whether to record and the platform limit.'
      using errcode = '22023';
  end if;
  v_platform_cap := least(greatest(p_platform_cap, 0), 5000);
  perform pg_advisory_xact_lock(hashtextextended('daily_digest_cap', 0));
  if not exists (select 1 from public.organisations o where o.id = p_organisation_id) then
    return false;
  end if;
  if exists (
    select 1 from public.manager_emails e where e.kind = 'daily_digest' and e.ref_id = p_ref_id
  ) then
    return false;
  end if;
  if coalesce((
    select sum(e.recipients) from public.manager_emails e
    where e.organisation_id = p_organisation_id
      and e.kind = 'daily_digest'
      and e.created_at > now() - interval '24 hours'
  ), 0) + 1 > 60 then
    return false;
  end if;
  if coalesce((
    select sum(e.recipients) from public.manager_emails e
    where e.kind = 'daily_digest'
      and e.created_at > now() - interval '24 hours'
  ), 0) + 1 > v_platform_cap then
    return false;
  end if;
  if p_record then
    insert into public.manager_emails (organisation_id, kind, ref_id, recipients)
    values (p_organisation_id, 'daily_digest', p_ref_id, 1);
  end if;
  return true;
end;
$$;

revoke all on function private.claim_daily_digest_email(uuid, uuid, boolean, integer)
  from public, anon, authenticated;
grant execute on function private.claim_daily_digest_email(uuid, uuid, boolean, integer)
  to service_role;

create function public.claim_daily_digest_email(
  p_organisation_id uuid,
  p_ref_id uuid,
  p_record boolean,
  p_platform_cap integer
)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.claim_daily_digest_email(p_organisation_id, p_ref_id, p_record, p_platform_cap)
$$;

revoke all on function public.claim_daily_digest_email(uuid, uuid, boolean, integer)
  from public, anon, authenticated;
grant execute on function public.claim_daily_digest_email(uuid, uuid, boolean, integer)
  to service_role;
