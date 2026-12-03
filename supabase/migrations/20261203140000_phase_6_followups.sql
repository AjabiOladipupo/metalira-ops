-- Slice 6.10 follow-up (PR #121's review lows; docs/PHASE_6.md "6.10b").
--
-- 1. Head office punches (security review L4): private.record_punch judged "mapped to this
--    office" on the punch's own Lagos date, which the phone reports and can be up to 7 days back,
--    while the site check (MLPU7) used the company's today, one day either side. Both now use one
--    window, today - 1 to today + 1: the office check runs on the punch's real day only when that
--    day is inside the window; a punch from outside it is never office work and goes through the
--    shift match and MLPU7 like any other punch (PR #122 review M1: holding the day inside the
--    window let a backdated punch skip a real client shift). Every other line of its 6.10
--    definition (20261203100000_phase_6_fixups.sql) is unchanged.
-- 2. Posting (money review L1): public.post_invoice takes the payment terms the server's
--    re-gathered draft shows (p_terms_days) and refuses with MLIN9 ("Something changed since this
--    draft was made: refresh it.") when they differ from the terms post_invoice used. The check is
--    in the public wrapper, after private.post_invoice runs in the same transaction, so the
--    refusal rolls the posting back and gives its number back. private.post_invoice itself is
--    NOT redefined here, so PR #120 (FP.3), which redefines private.post_invoice(uuid, uuid, uuid,
--    date, text), merges without touching this file. The old five-argument public wrapper is
--    dropped so no caller can skip the check. Callers must post through public.post_invoice
--    (the server does, src/server/business/invoicing/invoices.ts); private.post_invoice alone
--    doesn't check the terms (its comment below says so).
--    Deploy order: the app passes p_terms_days, so posting fails between the Vercel deploy and
--    the owner's db push; push straight after merge.
--
-- Refusals (SQLSTATE): MLIN9 the payment terms differ (mapped in
-- src/server/business/invoicing/invoices.ts, as the hash refusal is).
--
-- Production: the owner pushes with `supabase db push --include-all` (docs/PHASE_6.md sign-off).

-- ---------------------------------------------------------------------------
-- 1. private.record_punch: one bounded day rule for the office and site checks
-- ---------------------------------------------------------------------------

-- Its latest definition (20261203100000_phase_6_fixups.sql), unchanged except that v_today and
-- the window are set before the office check, the office check needs v_punch_date inside the
-- window, and the site check reads the same window.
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
    and m.role = 'worker'
    and m.worker_id is not null
    and m.organisation_id = p_expected_organisation_id
    and m.worker_id = p_expected_worker_id;
  if v_worker is null then
    if exists (
      select 1 from public.memberships m
      where m.user_id = v_uid and m.role = 'worker' and m.worker_id is not null
    ) then
      raise exception 'This punch was saved by someone else on this phone.' using errcode = 'MLPU9';
    end if;
    raise exception 'Only a worker can clock in, signed in to the worker app.' using errcode = 'MLPU1';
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

-- ---------------------------------------------------------------------------
-- 2. public.post_invoice: the payment terms the person saw
-- ---------------------------------------------------------------------------

drop function public.post_invoice(uuid, uuid, uuid, date, text);

-- Secret key only (as before). p_terms_days is the draft's terms in days as the server
-- re-gathered them for this issue date (invoice_draft_inputs' posting.terms_days); posting is
-- refused when they differ from the terms private.post_invoice wrote. Returns what
-- private.post_invoice returns.
create function public.post_invoice(
  p_organisation_id uuid,
  p_actor uuid,
  p_invoice_id uuid,
  p_issue_date date,
  p_inputs_sha256 text,
  p_terms_days integer
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_result jsonb;
  v_terms integer;
begin
  v_result := private.post_invoice(
    p_organisation_id, p_actor, p_invoice_id, p_issue_date, p_inputs_sha256
  );
  -- The posting above holds the invoice row's lock until this transaction ends.
  select i.terms_days into v_terms
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  if p_terms_days is null or v_terms is distinct from p_terms_days then
    raise exception 'Something changed since this draft was made: refresh it.' using errcode = 'MLIN9';
  end if;
  return v_result;
end;
$$;

revoke all on function public.post_invoice(uuid, uuid, uuid, date, text, integer)
  from public, anon, authenticated;
grant execute on function public.post_invoice(uuid, uuid, uuid, date, text, integer) to service_role;

comment on function private.post_invoice(uuid, uuid, uuid, date, text) is
  'Posts a draft invoice (slice 6.2). Does NOT check the payment terms the person saw: callers must post through public.post_invoice(uuid, uuid, uuid, date, text, integer), which refuses different terms (MLIN9, slice 6.10b).';
