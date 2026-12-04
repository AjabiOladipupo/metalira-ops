-- Slice FU.1 (docs/LIRA.md "What FU.1 built"): incident and probation follow-ups. The L2.17 and
-- L2.18 migrations (20261205211700_incidents.sql, 20261205220000_probation.sql) are already in
-- production, so every change here redefines their functions and policies.
--
-- 1. Reports about a supervisor (owner, 4 Dec 2026): a report about someone never reaches that
--    person; managers and HR still see every report.
--    * The worker app's form has "This is about my supervisor". report_incident stores
--      `about_supervisor` and, from the reporter's own record at that moment, the person named:
--      `about_worker_id` (a supervisor who is a worker), `about_membership_id` (a manager-app
--      line manager) and `about_user_id` (that membership's login, security review L2). All are
--      reported facts: never changed (the guard).
--    * Crew supervisors (workers with a crew) never see a report flagged about a supervisor, at
--      all (private.supervisor_incident_ids), so the person named, their peers at the site and
--      their own supervisor read none of it. my_worker_incidents, the photo rows and Storage all
--      read that one function, so the list, the photo links and Storage agree.
--    * Owners read every report. Admin, HR (super admins hold admin and hr) and ops_manager read
--      every report (owner, 4 Dec 2026: "Managers and HR still see everything") and line managers
--      their team's sites, within the area policies, except a report naming them
--      (private.incidents_about_me, matched by worker record, membership or login): the person a
--      report names never reads it, whatever their role, unless they are an owner (security
--      review M1, Claude default under the owner's delegation, 4 Dec 2026). That covers the
--      table, so its notes, photos and Storage, and Lira's incidents.summary, which reads under
--      their own RLS. A line manager who also supervises a crew reads no report about a
--      supervisor (security review L3).
--    * The person named adds no note of any kind (correction, close, reopen, share, unshare) and
--      no photo to it, unless they are an owner: a BEFORE INSERT guard on incident_notes and
--      incident_photos, and add_incident_note refuses first, with the same message as any
--      refused change (security review L6). The high-severity email leaves them out
--      (src/server/workforce/incident-notify.ts).
--    * The reporter still sees their own report by its title, as before.
--    * Older incidents (security review L1): production held no incidents when this was built,
--      so no report needs the new columns backfilled.
-- 2. Kind names (security review L-B): the active-kind checks in report_incident, log_incident and
--    add_incident_note read the kind FOR SHARE, so a rename waits for a report being filed under
--    that kind and then sees it (MLINQ), and a report waits for a rename and then files under the
--    new name. The FK's KEY SHARE lock doesn't conflict with a name change, hence the row lock.
-- 3. Long numbers (security review L-C): `,` and `_` join digits too (after NFKC, so fullwidth and
--    small commas and low lines count). src/lib/incidents.ts `hasLongNumber` checks the same.
-- 4. Probation notes in the audit log (owner, 4 Dec 2026): the note or reason written when a
--    probation is decided, and the reason of the `people.employment_ended` event that ending
--    employment during probation writes, are hidden in the audit log. A BEFORE INSERT trigger on
--    audit_log replaces them with `note_hidden` / `reason_hidden` markers, for every row from any
--    path; the words stay only in probation_decisions, read by owner, super admin and HR through
--    probation_decision_notes. Who, what and when stay in the audit row. Rows written before this
--    migration still hold the words: the audit log's admin branch no longer shows those rows
--    (owners and super admins still do, as they may read the notes). Security review L4: the
--    trigger fires under any session_replication_role (`enable always`), hides note and reason
--    on every `probation.%` action too, and hides an ending's reason only when it is tied to a
--    probation decision (its `probation_decision_id`, or an `ended` decision dated that day), so
--    the ending of a later re-employment keeps its reason.

-- ---------------------------------------------------------------------------------------------
-- 1. Long numbers: `,` and `_` join digits (L-C)
-- ---------------------------------------------------------------------------------------------

-- As 20261205211700_incidents.sql, with `,` and `_` among the joiners.
create or replace function private.incident_long_number_pattern()
returns text
language sql
immutable
set search_path = ''
as $$
  select d || '(' || j || '*' || d || '){9,}'
  from (select
    '[0-9\u0660-\u0669\u06f0-\u06f9\u07c0-\u07c9\u0966-\u096f\u09e6-\u09ef'
    || '\u0a66-\u0a6f\u0ae6-\u0aef\u0b66-\u0b6f\u0be6-\u0bef\u0c66-\u0c6f\u0ce6-\u0cef'
    || '\u0d66-\u0d6f\u0de6-\u0def\u0e50-\u0e59\u0ed0-\u0ed9\u0f20-\u0f29\u1040-\u1049'
    || '\u1090-\u1099\u17e0-\u17e9\u1810-\u1819\u1946-\u194f\u19d0-\u19d9\u1a80-\u1a89'
    || '\u1a90-\u1a99\u1b50-\u1b59\u1bb0-\u1bb9\u1c40-\u1c49\u1c50-\u1c59\ua620-\ua629'
    || '\ua8d0-\ua8d9\ua900-\ua909\ua9d0-\ua9d9\ua9f0-\ua9f9\uaa50-\uaa59\uabf0-\uabf9'
    || '\uff10-\uff19]'::text as d,
    '[ \t\n\r\u000b\u000c./(),_\u00a0\u00ad\u1680\u2000-\u200d\u2010-\u2015\u2028\u2029'
    || '\u202f\u205f\u2060\u2212\u3000\ufe58\ufe63\uff0d\ufeff-]'::text as j
  ) x
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Reports about a supervisor: the columns
-- ---------------------------------------------------------------------------------------------

alter table public.incidents
  add column about_supervisor boolean not null default false,
  -- The reporter's supervisor when they sent it: a worker, or a manager-app user who isn't one
  -- (a membership; no foreign key, so removing a member never needs an update here).
  add column about_worker_id uuid,
  add column about_membership_id uuid,
  -- The login behind that supervisor at report time (security review L2), so a membership
  -- removed and given again, or a second membership of the same person, still matches.
  add column about_user_id uuid,
  add constraint incidents_about_worker_fkey foreign key (organisation_id, about_worker_id)
    references public.workers (organisation_id, id),
  add constraint incidents_about_shape check (
    (
      about_supervisor
      or (about_worker_id is null and about_membership_id is null and about_user_id is null)
    )
    and (not about_supervisor or source = 'worker_app')
  );

create index incidents_about_supervisor_idx on public.incidents (organisation_id)
  where about_supervisor;

comment on column public.incidents.about_supervisor is
  'The reporter said the report is about their supervisor (FU.1): crew supervisors never read it, and the person named never reads it unless they are an owner.';

-- As 20261205211700_incidents.sql, with the about columns among the reported facts.
create or replace function private.incidents_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Incidents are never deleted. Close one with a reason instead.'
      using errcode = 'MLIN1';
  end if;
  if coalesce(current_setting('metalira.incident_state', true), '') <> 'on' then
    raise exception 'Incidents are never edited. Add a note or a correction instead.'
      using errcode = 'MLIN1';
  end if;
  if (
    new.id, new.organisation_id, new.site_id, new.occurred_at, new.reported_at, new.kind_id,
    new.severity, new.title, new.description, new.source, new.reported_by,
    new.reporter_worker_id, new.client_event_id, new.payload_hash, new.created_at,
    new.about_supervisor, new.about_worker_id, new.about_membership_id, new.about_user_id
  ) is distinct from (
    old.id, old.organisation_id, old.site_id, old.occurred_at, old.reported_at, old.kind_id,
    old.severity, old.title, old.description, old.source, old.reported_by,
    old.reporter_worker_id, old.client_event_id, old.payload_hash, old.created_at,
    old.about_supervisor, old.about_worker_id, old.about_membership_id, old.about_user_id
  ) then
    raise exception 'What was reported never changes. Add a correction instead.'
      using errcode = 'MLIN1';
  end if;
  return new;
end;
$$;

-- The incidents that name the signed-in person as the reporter's supervisor: by their worker
-- record, their membership or their login (security review L2). The person named never reads
-- these and never adds notes or photos to them, whatever their role, unless they are an owner
-- (security review M1).
create function private.incidents_about_me()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select i.id
  from public.incidents i
  where i.organisation_id in (select private.user_org_ids())
    and i.about_supervisor
    and (
      i.about_user_id = (select private.session_uid())
      or i.about_worker_id in (select private.my_worker_ids())
      or i.about_membership_id in (
        select m.id from public.memberships m
        where m.user_id = (select private.session_uid())
      )
    )
$$;

revoke all on function private.incidents_about_me() from public, anon;
grant execute on function private.incidents_about_me() to authenticated, service_role;

-- The same incidents as text, to match audit rows: an incident's own rows by entity_id, its
-- notes' and photos' rows by the row image's incident_id (re-review M-1).
create function private.incidents_about_me_keys()
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select x::text from private.incidents_about_me() x
$$;

revoke all on function private.incidents_about_me_keys() from public, anon;
grant execute on function private.incidents_about_me_keys() to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. Reports about a supervisor: every read path
-- ---------------------------------------------------------------------------------------------

-- The organisations where the signed-in person supervises a crew through their own worker
-- record: someone at that company reports to that record (line_manager_worker_id), whatever the
-- membership's role, so a manager who is also a worker with a crew counts (security review L3).
create or replace function private.incident_crew_supervisor_org_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select distinct m.organisation_id
  from public.memberships m
  join public.workers sup
    on sup.organisation_id = m.organisation_id and sup.id = m.worker_id
  join public.workers w
    on w.organisation_id = m.organisation_id and w.line_manager_worker_id = m.worker_id
  where m.user_id = (select private.session_uid())
    and m.worker_id is not null
    and w.id <> m.worker_id
    and w.status = 'active'
    and sup.status = 'active'
    and (sup.end_date is null or sup.end_date >= private.org_today(m.organisation_id))
$$;

revoke all on function private.incident_crew_supervisor_org_ids() from public, anon;
grant execute on function private.incident_crew_supervisor_org_ids() to authenticated, service_role;

-- The table (and so its notes, photo rows and Storage, which read it): owners every incident;
-- admin, HR (super admins hold admin and hr) and ops_manager every incident, reports about a
-- supervisor included (owner, 4 Dec 2026: "Managers and HR still see everything"); a line manager
-- their team's sites. Whatever the role, the person a report names never reads it unless they are
-- an owner (security review M1), and a line manager who also supervises a crew never reads a
-- report about a supervisor (security review L3). The area policies (Live attendance) still apply.
alter policy incidents_select on public.incidents
  using (
    organisation_id in (select private.user_org_ids())
    and (
      organisation_id in (select private.role_org_ids(array['owner']))
      or (
        id not in (select private.incidents_about_me())
        and (
          organisation_id in (select private.role_org_ids(array['admin', 'hr', 'ops_manager']))
          or (
            site_id in (select private.line_manager_site_ids())
            and not (
              about_supervisor
              and organisation_id in (select private.incident_crew_supervisor_org_ids())
            )
          )
        )
      )
    )
  );

-- As 20261205211700_incidents.sql, without any report about a supervisor: crew supervisors read
-- none of those (owner, 4 Dec 2026). my_worker_incidents, the photo rows' policies and Storage
-- read this one list.
create or replace function private.supervisor_incident_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select i.id
  from public.incidents i
  where i.source = 'worker_app'
    and not i.about_supervisor
    and i.organisation_id in (
      select m.organisation_id from public.memberships m
      where m.user_id = (select private.session_uid()) and m.role = 'worker'
    )
    and i.site_id in (select private.my_supervisor_site_ids())
$$;

-- BEFORE INSERT on incident_notes and incident_photos: the person a report names adds no note of
-- any kind (note, correction, close, reopen, share, unshare) and no photo to it, whatever their
-- role, unless they are an owner (security review M1). The refusal reads like any other refused
-- change, so it never tells them a report is about them (security review L6). The secret key (no
-- signed-in person) is unaffected.
create function private.incident_refuse_person_named()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is not null
    and new.incident_id in (select private.incidents_about_me())
    and not private.has_role(new.organisation_id, array['owner']) then
    raise exception 'Your role can''t change this incident.' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function private.incident_refuse_person_named() from public, anon, authenticated;

create trigger incident_notes_person_named
  before insert on public.incident_notes
  for each row execute function private.incident_refuse_person_named();
create trigger incident_photos_person_named
  before insert on public.incident_photos
  for each row execute function private.incident_refuse_person_named();

-- ---------------------------------------------------------------------------------------------
-- 4. report_incident: "This is about my supervisor", and the kind read FOR SHARE (L-B)
-- ---------------------------------------------------------------------------------------------

drop function public.report_incident(uuid, uuid, uuid, uuid, timestamptz, uuid, text, text, text);
drop function private.report_incident(uuid, uuid, uuid, uuid, timestamptz, uuid, text, text, text);

-- As 20261205211700_incidents.sql, plus p_about_supervisor: the supervisor named is taken from
-- the reporter's own record now, never from input. The resend fingerprint adds the flag only
-- when it is set, so a report queued before this change resends as the same incident.
create function private.report_incident(
  p_expected_organisation_id uuid,
  p_expected_worker_id uuid,
  p_client_event_id uuid,
  p_site_id uuid,
  p_occurred_at timestamptz,
  p_kind_id uuid,
  p_severity text,
  p_title text,
  p_description text,
  p_about_supervisor boolean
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
  v_about boolean := coalesce(p_about_supervisor, false);
  v_about_worker uuid;
  v_about_membership uuid;
  v_about_user uuid;
  v_fingerprint jsonb;
  v_hash text;
  v_kind uuid;
  v_existing public.incidents;
  v_row public.incidents;
begin
  if v_uid is null then
    raise exception 'Sign in to the worker app to report an incident.' using errcode = '42501';
  end if;

  select m.organisation_id, m.worker_id, w.status into v_org, v_worker, v_status
  from public.memberships m
  join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  where m.user_id = v_uid
    and m.role = 'worker'
    and m.worker_id is not null
    and m.organisation_id = p_expected_organisation_id
    and m.worker_id = p_expected_worker_id;
  if v_worker is null then
    if exists (
      select 1 from public.memberships m
      where m.user_id = v_uid and m.role = 'worker' and m.worker_id is not null
    ) then
      raise exception 'This report was saved by someone else on this phone.'
        using errcode = 'MLPU9';
    end if;
    raise exception 'Only a worker reports incidents from the worker app.' using errcode = 'MLPU1';
  end if;

  if p_client_event_id is null or p_site_id is null or p_occurred_at is null
    or p_kind_id is null or p_severity is null or p_title is null or p_description is null then
    raise exception 'This report is incomplete.' using errcode = 'MLPU5';
  end if;

  perform set_config('metalira.audit_channel', 'worker_app', true);
  perform pg_advisory_xact_lock(hashtextextended('incidents:' || v_worker::text, 0));

  -- The resend check's fingerprint: a JSON array keeps every field apart, so no two different
  -- reports share it by moving a separator between fields (security review L3). The supervisor
  -- flag is added only when set, so reports queued before it existed keep their fingerprint.
  v_fingerprint := jsonb_build_array(
    p_site_id, (extract(epoch from p_occurred_at) * 1000)::bigint, p_kind_id, p_severity,
    p_title, p_description
  );
  if v_about then
    v_fingerprint := v_fingerprint || jsonb_build_array('about_supervisor');
  end if;
  v_hash := encode(sha256(convert_to(v_fingerprint::text, 'UTF8')), 'hex');

  select i.* into v_existing
  from public.incidents i
  where i.organisation_id = v_org and i.client_event_id = p_client_event_id;
  if found then
    if v_existing.reporter_worker_id is distinct from v_worker
      or v_existing.payload_hash is distinct from v_hash then
      raise exception 'A different report was already sent under this id.'
        using errcode = 'MLPU2';
    end if;
    return jsonb_build_object(
      'id', v_existing.id, 'duplicate', true, 'severity', v_existing.severity
    );
  end if;

  if v_status = 'ended' then
    raise exception 'You have left this company, so you can''t report incidents.'
      using errcode = 'MLPU3';
  end if;
  if not private.org_shifts_enabled(v_org) then
    raise exception 'Shifts is switched off for your company.' using errcode = 'MLPU4';
  end if;
  if p_severity not in ('low', 'medium', 'high') then
    raise exception 'Choose low, medium or high.' using errcode = 'MLPU5';
  end if;
  if p_occurred_at < now() - interval '14 days' or p_occurred_at > now() + interval '10 minutes' then
    raise exception 'The time must be in the last 14 days.' using errcode = 'MLIN9';
  end if;
  if not private.incident_text_ok(p_title, 120, false)
    or not private.incident_text_ok(p_description, 4000, true) then
    raise exception 'Use plain words, with no phone or account numbers.' using errcode = 'MLIN6';
  end if;
  if p_site_id not in (select private.worker_incident_site_ids(v_org, v_worker)) then
    raise exception 'Choose one of your sites.' using errcode = 'MLIN3';
  end if;
  -- FOR SHARE: a rename of this kind waits for this report, then sees it (security review L-B).
  select k.id into v_kind
  from public.incident_kinds k
  where k.organisation_id = v_org and k.id = p_kind_id and k.status = 'active'
  for share;
  if v_kind is null then
    raise exception 'Choose one of the kinds on the list.' using errcode = 'MLIN4';
  end if;
  if (
    select count(*) from public.incidents i
    where i.reporter_worker_id = v_worker and i.reported_at > now() - interval '24 hours'
  ) >= 20 then
    raise exception 'You have sent 20 reports today. Tell your supervisor directly.'
      using errcode = 'MLIN5';
  end if;

  if v_about then
    select w.line_manager_worker_id, w.line_manager_membership_id
    into v_about_worker, v_about_membership
    from public.workers w
    where w.organisation_id = v_org and w.id = v_worker;
    -- The supervisor's login now (security review L2): the named membership's, or the one that
    -- holds the supervisor's worker record.
    select m.user_id into v_about_user
    from public.memberships m
    where m.organisation_id = v_org
      and (m.id = v_about_membership or (v_about_worker is not null and m.worker_id = v_about_worker))
    order by (m.id = v_about_membership) desc nulls last, m.created_at
    limit 1;
  end if;

  insert into public.incidents (
    organisation_id, site_id, occurred_at, kind_id, severity, title, description, source,
    reported_by, reporter_worker_id, client_event_id, payload_hash, current_kind_id,
    current_severity, about_supervisor, about_worker_id, about_membership_id, about_user_id
  ) values (
    v_org, p_site_id, p_occurred_at, p_kind_id, p_severity, p_title, p_description,
    'worker_app', v_uid, v_worker, p_client_event_id, v_hash, p_kind_id, p_severity,
    v_about, v_about_worker, v_about_membership, v_about_user
  )
  returning * into v_row;

  return jsonb_build_object('id', v_row.id, 'duplicate', false, 'severity', v_row.severity);
end;
$$;

revoke all on function private.report_incident(uuid, uuid, uuid, uuid, timestamptz, uuid, text, text, text, boolean)
  from public, anon;
grant execute on function private.report_incident(uuid, uuid, uuid, uuid, timestamptz, uuid, text, text, text, boolean)
  to authenticated;

create function public.report_incident(
  p_expected_organisation_id uuid,
  p_expected_worker_id uuid,
  p_client_event_id uuid,
  p_site_id uuid,
  p_occurred_at timestamptz,
  p_kind_id uuid,
  p_severity text,
  p_title text,
  p_description text,
  p_about_supervisor boolean default false
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.report_incident(
    p_expected_organisation_id, p_expected_worker_id, p_client_event_id, p_site_id,
    p_occurred_at, p_kind_id, p_severity, p_title, p_description, p_about_supervisor
  )
$$;

revoke all on function public.report_incident(uuid, uuid, uuid, uuid, timestamptz, uuid, text, text, text, boolean)
  from public, anon;
grant execute on function public.report_incident(uuid, uuid, uuid, uuid, timestamptz, uuid, text, text, text, boolean)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. log_incident and add_incident_note: the kind read FOR SHARE (L-B)
-- ---------------------------------------------------------------------------------------------

-- As 20261205211700_incidents.sql, with the kind read FOR SHARE.
create or replace function private.log_incident(
  p_organisation_id uuid,
  p_site_id uuid,
  p_occurred_at timestamptz,
  p_kind_id uuid,
  p_severity text,
  p_title text,
  p_description text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_site record;
  v_source text := 'screen';
  v_card text;
  v_kind uuid;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null or p_site_id is null
    or not private.incident_noter(p_organisation_id, p_site_id) then
    raise exception 'Your role can''t log incidents at this site.' using errcode = '42501';
  end if;
  if not private.org_shifts_enabled(p_organisation_id) then
    raise exception 'Shifts is switched off for your company.' using errcode = 'MLPU4';
  end if;
  select s.status, s.is_placeholder into v_site
  from public.sites s
  where s.organisation_id = p_organisation_id and s.id = p_site_id;
  if not found or v_site.status <> 'active' or v_site.is_placeholder then
    raise exception 'Choose an active site.' using errcode = 'MLIN3';
  end if;
  if p_severity is null or p_severity not in ('low', 'medium', 'high') then
    raise exception 'Choose low, medium or high.' using errcode = 'MLIN6';
  end if;
  if p_occurred_at is null or p_occurred_at < now() - interval '31 days'
    or p_occurred_at > now() + interval '10 minutes' then
    raise exception 'The time must be in the last 31 days.' using errcode = 'MLIN9';
  end if;
  if not private.incident_text_ok(p_title, 120, false)
    or not private.incident_text_ok(p_description, 4000, true) then
    raise exception 'Use plain words, with no phone or account numbers.' using errcode = 'MLIN6';
  end if;
  -- FOR SHARE: a rename of this kind waits for this log, then sees it (security review L-B).
  select k.id into v_kind
  from public.incident_kinds k
  where k.organisation_id = p_organisation_id and k.id = p_kind_id and k.status = 'active'
  for share;
  if v_kind is null then
    raise exception 'Choose one of the kinds on the list.' using errcode = 'MLIN4';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('incidents:' || v_uid::text, 0));
  if (
    select count(*) from public.incidents i
    where i.reported_by = v_uid and i.reported_at > now() - interval '24 hours'
  ) >= 50 then
    raise exception 'You have logged 50 incidents today.' using errcode = 'MLIN5';
  end if;

  begin
    v_card := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-metalira-lira-card';
    if v_card is not null and private.lira_card_armed(v_card, p_organisation_id) then
      v_source := 'lira';
    end if;
  exception when others then
    v_source := 'screen';
  end;

  insert into public.incidents (
    organisation_id, site_id, occurred_at, kind_id, severity, title, description, source,
    reported_by, current_kind_id, current_severity
  ) values (
    p_organisation_id, p_site_id, p_occurred_at, p_kind_id, p_severity, p_title, p_description,
    v_source, v_uid, p_kind_id, p_severity
  )
  returning id into v_id;
  return v_id;
end;
$$;

-- As 20261205211700_incidents.sql, with a correction's new kind read FOR SHARE, and the person a
-- report names refused like anyone who can't change it (security review M1, L6).
create or replace function private.add_incident_note(
  p_organisation_id uuid,
  p_incident_id uuid,
  p_kind text,
  p_body text,
  p_reason text,
  p_new_severity text,
  p_new_kind_id uuid
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_incident public.incidents;
  v_kind uuid;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null or p_incident_id is null then
    raise exception 'Your role can''t change incidents.' using errcode = '42501';
  end if;
  select i.* into v_incident
  from public.incidents i
  where i.organisation_id = p_organisation_id and i.id = p_incident_id
  for update;
  if not found or not private.incident_noter(p_organisation_id, v_incident.site_id) then
    raise exception 'Your role can''t change this incident.' using errcode = '42501';
  end if;
  -- The person a report names: the same refusal as above, before any status check, so nothing
  -- tells them the report exists or what state it is in (security review M1, L6). Nor a line
  -- manager who supervises a crew, who doesn't read reports about a supervisor (re-review L-2).
  if (
      v_incident.id in (select private.incidents_about_me())
      and not private.has_role(p_organisation_id, array['owner'])
    ) or (
      v_incident.about_supervisor
      and not private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager'])
      and p_organisation_id in (select private.incident_crew_supervisor_org_ids())
    ) then
    raise exception 'Your role can''t change this incident.' using errcode = '42501';
  end if;
  if p_kind in ('closed', 'reopened')
    and not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    raise exception 'Owners, admins and operations managers close incidents.'
      using errcode = '42501';
  end if;
  if p_kind in ('shared', 'unshared')
    and not private.has_role(p_organisation_id, array['owner', 'ops_manager']) then
    raise exception 'Owners and operations managers share incidents with the client.'
      using errcode = '42501';
  end if;

  if p_kind = 'closed' and v_incident.status <> 'open' then
    raise exception 'This incident is already closed.' using errcode = 'MLIN7';
  elsif p_kind = 'reopened' and v_incident.status <> 'closed' then
    raise exception 'This incident is open.' using errcode = 'MLIN7';
  elsif p_kind = 'shared' and exists (
    select 1 from public.sites s
    where s.organisation_id = p_organisation_id and s.id = v_incident.site_id
      and (s.kind = 'office' or s.client_id is null)
  ) then
    -- An office has no client to share with (security review L1).
    raise exception 'An office''s incidents are never shared with a client.' using errcode = 'MLINP';
  elsif p_kind = 'unshared' and not v_incident.client_visible then
    raise exception 'This incident isn''t shared with the client.' using errcode = 'MLIN7';
  elsif p_kind = 'correction'
    and (p_new_severity is null or p_new_severity = v_incident.current_severity)
    and (p_new_kind_id is null or p_new_kind_id = v_incident.current_kind_id)
    and p_body is null then
    raise exception 'A correction changes the severity, the kind or adds the corrected words.'
      using errcode = 'MLIN7';
  end if;
  if p_new_kind_id is not null then
    -- FOR SHARE: a rename of this kind waits for this correction, then sees it (L-B).
    select k.id into v_kind
    from public.incident_kinds k
    where k.organisation_id = p_organisation_id and k.id = p_new_kind_id and k.status = 'active'
    for share;
    if v_kind is null then
      raise exception 'Choose one of the kinds on the list.' using errcode = 'MLIN4';
    end if;
  end if;
  if (p_body is not null and not private.incident_text_ok(p_body,
        case when p_kind = 'shared' then 1000 else 2000 end, true))
    or (p_reason is not null and not private.incident_text_ok(p_reason, 500, true)) then
    raise exception 'Use plain words, with no phone or account numbers.' using errcode = 'MLIN6';
  end if;

  insert into public.incident_notes (
    organisation_id, incident_id, kind, body, reason, new_severity, new_kind_id, author_id
  ) values (
    p_organisation_id, p_incident_id, p_kind, p_body, p_reason,
    case when p_kind = 'correction' then p_new_severity end,
    case when p_kind = 'correction' then p_new_kind_id end,
    v_uid
  )
  returning id into v_id;

  if p_kind <> 'note' then
    perform set_config('metalira.incident_state', 'on', true);
    update public.incidents i
    set current_severity = case when p_kind = 'correction' and p_new_severity is not null
          then p_new_severity else i.current_severity end,
        current_kind_id = case when p_kind = 'correction' and p_new_kind_id is not null
          then p_new_kind_id else i.current_kind_id end,
        status = case p_kind when 'closed' then 'closed' when 'reopened' then 'open'
          else i.status end,
        closed_at = case p_kind when 'closed' then now() when 'reopened' then null
          else i.closed_at end,
        client_visible = case p_kind when 'shared' then true when 'unshared' then false
          else i.client_visible end,
        client_summary = case p_kind when 'shared' then p_body when 'unshared' then null
          else i.client_summary end
    where i.organisation_id = p_organisation_id and i.id = p_incident_id;
    perform set_config('metalira.incident_state', 'off', true);
  end if;
  return v_id;
end;
$$;


-- As 20261205211700_incidents.sql, refusing the person a report names and a line manager who
-- supervises a crew (on a report about a supervisor) like any caller who can't add photos
-- (re-review L-1, L-2). The guard on incident_photos still backs it.
create or replace function private.attach_incident_photo(
  p_organisation_id uuid,
  p_incident_id uuid,
  p_position smallint,
  p_ext text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_incident public.incidents;
  v_path text;
  v_object record;
  v_existing public.incident_photos;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null or p_incident_id is null then
    raise exception 'Sign in to add photos.' using errcode = '42501';
  end if;
  select i.* into v_incident
  from public.incidents i
  where i.organisation_id = p_organisation_id and i.id = p_incident_id
  for update;
  if not found then
    raise exception 'You can''t add photos to this incident.' using errcode = '42501';
  end if;
  if not (
    (v_incident.reporter_worker_id is not null
      and v_incident.reporter_worker_id in (select private.my_worker_ids()))
    or private.incident_noter(p_organisation_id, v_incident.site_id)
  ) then
    raise exception 'You can''t add photos to this incident.' using errcode = '42501';
  end if;
  -- The person a report names, and a line manager who supervises a crew on a report about a
  -- supervisor: the same refusal as any caller who can't add photos, before any resend or
  -- position check, so nothing tells them the report exists (re-review L-1, L-2). The reporter's
  -- own path is unaffected.
  if (v_incident.reporter_worker_id is null
      or v_incident.reporter_worker_id not in (select private.my_worker_ids()))
    and (
      (
        v_incident.id in (select private.incidents_about_me())
        and not private.has_role(p_organisation_id, array['owner'])
      ) or (
        v_incident.about_supervisor
        and not private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager'])
        and p_organisation_id in (select private.incident_crew_supervisor_org_ids())
      )
    ) then
    raise exception 'You can''t add photos to this incident.' using errcode = '42501';
  end if;
  if v_incident.reporter_worker_id is not null
    and v_incident.reporter_worker_id in (select private.my_worker_ids()) then
    perform set_config('metalira.audit_channel', 'worker_app', true);
    -- The reporter's own path is for the photos that travel with the report (security review
    -- L4): only while they still work here, the incident is open and not shared with the client,
    -- and within 24 hours of the report. A manager who may add notes adds photos at any time.
    if not private.incident_noter(p_organisation_id, v_incident.site_id) and (
      v_incident.status <> 'open'
      or v_incident.client_visible
      or now() > v_incident.reported_at + interval '24 hours'
      or not exists (
        select 1 from public.workers w
        where w.organisation_id = p_organisation_id
          and w.id = v_incident.reporter_worker_id
          and w.status = 'active'
      )
    ) then
      raise exception 'Photos can be added to a report for 24 hours, while it is open.'
        using errcode = '42501';
    end if;
  end if;
  if p_position is null or p_position not between 1 and 4 or p_ext not in ('jpg', 'webp') then
    raise exception 'That photo doesn''t fit.' using errcode = 'MLIN8';
  end if;
  v_path := format('%s/%s/%s.%s', p_organisation_id, p_incident_id, p_position, p_ext);

  select p.* into v_existing
  from public.incident_photos p
  where p.incident_id = p_incident_id and p.position = p_position;
  if found then
    if v_existing.storage_path = v_path then
      return v_existing.id;
    end if;
    raise exception 'That photo doesn''t fit.' using errcode = 'MLIN8';
  end if;
  if v_incident.photo_count >= 4 then
    raise exception 'An incident has at most 4 photos.' using errcode = 'MLIN8';
  end if;
  -- A worker's photo needs their open agreement to the photo notice (owner, 4 Dec 2026).
  if v_incident.reporter_worker_id is not null
    and v_incident.reporter_worker_id in (select private.my_worker_ids())
    and not private.worker_has_consent(
      p_organisation_id, v_incident.reporter_worker_id, 'incident_photo'
    ) then
    raise exception 'Agree to the photo notice before adding photos.' using errcode = 'MLINA';
  end if;

  select o.metadata into v_object
  from storage.objects o
  where o.bucket_id = 'incident-photos' and o.name = v_path;
  if not found then
    raise exception 'That photo wasn''t uploaded.' using errcode = 'MLIN8';
  end if;

  insert into public.incident_photos (
    organisation_id, incident_id, position, storage_path, content_type, size_bytes, uploaded_by
  ) values (
    p_organisation_id, p_incident_id, p_position, v_path,
    case p_ext when 'jpg' then 'image/jpeg' else 'image/webp' end,
    greatest(1, least(614400, coalesce((v_object.metadata ->> 'size')::integer, 1))),
    v_uid
  )
  returning id into v_id;

  perform set_config('metalira.incident_state', 'on', true);
  update public.incidents i
  set photo_count = i.photo_count + 1
  where i.organisation_id = p_organisation_id and i.id = p_incident_id;
  perform set_config('metalira.incident_state', 'off', true);
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Probation notes hidden in the audit log (owner, 4 Dec 2026)
-- ---------------------------------------------------------------------------------------------

-- The workers whose probation ended with their employment (a decision `ended`), each with the
-- days within one of that decision, in the caller's companies: an audit row written on one of
-- those days (UTC) belongs to that decision. A later ending, after the person was employed again,
-- doesn't (security review L4). The audit log's admin branch reads it once per statement.
create function private.probation_ended_days()
returns table (worker_id uuid, day date)
language sql
stable
security definer
set search_path = ''
as $$
  select d.worker_id, d.decided_on + o.n
  from public.probation_decisions d
  cross join (values (-1), (0), (1)) as o (n)
  where d.organisation_id in (select private.user_org_ids())
    and d.decision = 'ended'
$$;

revoke all on function private.probation_ended_days() from public, anon;
grant execute on function private.probation_ended_days() to authenticated, service_role;

-- A JSON row image without its `key`, marked `<key>_hidden` (true when it held words).
create function private.audit_hide_key(p_doc jsonb, p_key text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when p_doc is null or jsonb_typeof(p_doc) <> 'object' or not (p_doc ? p_key) then p_doc
    else (p_doc - p_key) || jsonb_build_object(
      p_key || '_hidden', jsonb_typeof(p_doc -> p_key) <> 'null'
    )
  end
$$;

revoke all on function private.audit_hide_key(jsonb, text) from public, anon, authenticated;

-- BEFORE INSERT on audit_log, for every row from any path (row triggers, log_audit, the secret
-- key): a probation decision's note never reaches the audit log, nor the reason of the
-- `people.employment_ended` event for someone whose probation ended with their employment. The
-- words stay in probation_decisions (owner, super admin and HR read them through
-- probation_decision_notes); the audit row keeps who, what and when, and says the words are
-- hidden.
create function private.audit_log_hide_probation_notes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- A decision's row images, and any app event named probation.* (security review L4): no note or
  -- reason, in the row images or the reason column.
  if new.entity = 'probation_decisions' or new.action like 'probation.%' then
    new.before := private.audit_hide_key(private.audit_hide_key(new.before, 'note'), 'reason');
    new.after := private.audit_hide_key(private.audit_hide_key(new.after, 'note'), 'reason');
    if new.reason is not null then
      new.reason := null;
      new.after := coalesce(new.after, '{}'::jsonb) || jsonb_build_object('reason_hidden', true);
    end if;
  -- The employment-ended event that belongs to a probation decision: it names the decision
  -- (endProbationSpec sends its id), or the worker's probation ended with their employment today.
  -- A later ending, after the person was employed again, keeps its reason (security review L4).
  elsif new.action = 'people.employment_ended'
    and new.entity_id is not null
    and exists (
      select 1 from public.probation_decisions d
      where d.organisation_id = new.organisation_id
        and d.worker_id = new.entity_id
        and d.decision = 'ended'
        and (
          d.id::text = coalesce(new.after ->> 'probation_decision_id', '')
          or d.decided_on = private.org_today(new.organisation_id)
        )
    ) then
    new.after := coalesce(private.audit_hide_key(new.after, 'reason'), '{}'::jsonb)
      || jsonb_build_object('reason_hidden', true, 'probation', true);
    new.reason := null;
  end if;
  return new;
end;
$$;

revoke all on function private.audit_log_hide_probation_notes() from public, anon, authenticated;

create trigger audit_log_hide_probation_notes
  before insert on public.audit_log
  for each row execute function private.audit_log_hide_probation_notes();
-- Fires under any session_replication_role too (security review L4).
alter table public.audit_log enable always trigger audit_log_hide_probation_notes;

-- The whole audit log: owners, unchanged. Super admins the whole log too, except the rows of an
-- incident that names them, its notes and its photos (re-review M-1: audit rows carry the
-- report's words, and the person a report names never reads it unless an owner). Admins keep
-- the non-payroll part, with the same exception, and no longer the rows written before this
-- migration that still hold a probation note or an ended-in-probation reason (new rows never do:
-- the trigger above hides the words, so admins see that the event happened). Was
-- 20261204180200_super_admin.sql.
alter policy audit_log_select on public.audit_log
  using (
    organisation_id in (select private.role_org_ids(array['owner']))
    or (
      organisation_id in (select private.role_org_ids(array['super_admin']))
      and not (
        entity in ('incidents', 'incident_notes', 'incident_photos')
        and (
          case when entity = 'incidents' then entity_id::text
            else coalesce(after ->> 'incident_id', before ->> 'incident_id') end
        ) in (select private.incidents_about_me_keys())
      )
    )
    or (
      organisation_id in (select private.role_org_ids(array['admin']))
      and not (
        entity in ('incidents', 'incident_notes', 'incident_photos')
        and (
          case when entity = 'incidents' then entity_id::text
            else coalesce(after ->> 'incident_id', before ->> 'incident_id') end
        ) in (select private.incidents_about_me_keys())
      )
      and entity not in ('pay_rates', 'tax_rule_sets')
      and entity not like 'payroll\_%'
      and entity not like 'payslip%'
      and entity not like 'payout\_%'
      and entity not like 'statutory\_%'
      and action not like 'payroll.%'
      and action not like 'statutory.%'
      and not (
        entity = 'probation_decisions'
        and (
          coalesce(jsonb_typeof(after -> 'note'), 'null') <> 'null'
          or coalesce(jsonb_typeof(before -> 'note'), 'null') <> 'null'
        )
      )
      and not (
        action = 'people.employment_ended'
        and reason is not null
        and entity_id is not null
        and (entity_id, (at at time zone 'UTC')::date) in (
          select k.worker_id, k.day from private.probation_ended_days() k
        )
      )
    )
  );
