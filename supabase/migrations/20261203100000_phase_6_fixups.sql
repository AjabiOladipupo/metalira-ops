-- Slice 6.10: Phase 6 review fix-ups (docs/PHASE_6.md "6.10" and its sign-off section).
--
-- 1. Timesheet corrections: a "set minutes" correction's worked and overtime minutes together are
--    at most 1,440 (a day). Each was already checked on its own; overtime runs past the shift's
--    end, so the two are separate counts. NOT VALID: new rows are checked, existing rows (never
--    edited, rule 4) are left as written. The app's Zod schema says the same first.
-- 2. Versioned rates (rule 3): rate_cards_guard and rate_card_lines_guard fire ENABLE ALWAYS, as
--    the pay rate and tax rule set guards do, so replica mode can't backdate or edit a version.
-- 3. Receipts (6.6):
--    a. invoice_sends: an ops manager reads invoice, credit-note and reminder sends, but no longer
--       receipt sends (receipts are owner, admin and Finance only).
--    b. private.issue_receipt refuses a payment allocated to more than 50 invoices in plain words
--       (MLRT7) before a receipt number is used, instead of the receipt_lines position check.
--       Every other line of its 6.6 definition is unchanged.
-- 4. WHT credit notes (6.7): a reversal of an allocation that a standing (not voided) WHT credit
--    note covers is refused (MLCXD, ENABLE ALWAYS, whichever function writes): void the WHT credit
--    note first, so the tracker never shows WHT received for money no longer allocated.
-- 5. Head office punches (6.11 low): private.record_punch decides "mapped to this office" on the
--    punch's own day in the company's time zone, not the day it reached the server (an offline
--    punch synced after midnight). Every other line of its 6.11 definition is unchanged.
-- 6. invoices.inputs_sha256's comment names the payment terms (the draft's canonical inputs v2,
--    src/lib/billing/drafts.ts), so a terms change after the preview makes the draft stale.
--
-- Refusals (SQLSTATE): MLRT7 more than 50 invoices on one payment's receipt (mapped in
-- src/server/business/collections/payments.ts); MLCXD a reversal a WHT credit note covers (same);
-- 23514 a correction over a day (src/server/workforce/timesheets.ts).
--
-- Production: the Phase 6 migrations (20261127*) landed after 20261201*, so the owner pushes with
-- `supabase db push --include-all` (docs/PHASE_6.md sign-off). This file sorts after both.

-- ---------------------------------------------------------------------------
-- 1. Timesheet corrections: worked + overtime within a day
-- ---------------------------------------------------------------------------

alter table public.timesheet_corrections
  add constraint timesheet_corrections_day_total
  check (minutes is null or minutes + coalesce(ot_minutes, 0) <= 1440) not valid;

-- ---------------------------------------------------------------------------
-- 2. Rate card guards fire always
-- ---------------------------------------------------------------------------

alter table public.rate_cards enable always trigger rate_cards_guard;
alter table public.rate_card_lines enable always trigger rate_card_lines_guard;

-- ---------------------------------------------------------------------------
-- 3a. Receipt sends are not for ops managers
-- ---------------------------------------------------------------------------

drop policy invoice_sends_select on public.invoice_sends;
create policy invoice_sends_select on public.invoice_sends for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance']))
    or (
      kind <> 'receipt'
      and organisation_id in (select private.role_org_ids(array['ops_manager']))
    )
  );

-- ---------------------------------------------------------------------------
-- 3b. private.issue_receipt: at most 50 invoices, refused in plain words
-- ---------------------------------------------------------------------------

-- Its only definition (20261127180000_receipts.sql), unchanged except for the MLRT7 check before
-- the receipt is numbered.
create or replace function private.issue_receipt(
  p_organisation_id uuid,
  p_payment_id uuid,
  p_actor uuid,
  p_replaces uuid
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_payment public.payments%rowtype;
  v_org public.organisations%rowtype;
  v_client record;
  v_bank record;
  v_allocated bigint;
  v_credit bigint;
  v_number text;
  v_value bigint;
  v_id uuid := gen_random_uuid();
  v_lines integer;
  v_count integer;
begin
  select p.* into v_payment
  from public.payments p
  where p.organisation_id = p_organisation_id and p.id = p_payment_id;
  if v_payment.id is null then
    raise exception 'That payment wasn''t found.' using errcode = 'P0002';
  end if;
  if private.payment_standing_receipt(p_organisation_id, p_payment_id) is not null then
    raise exception 'The payment already has a receipt.' using errcode = 'MLRT1';
  end if;
  select o.* into v_org from public.organisations o where o.id = p_organisation_id;
  select coalesce(c.legal_name, c.name) as legal_name into v_client
  from public.clients c
  where c.organisation_id = p_organisation_id and c.id = v_payment.client_id;
  select a.bank_name, a.bank_account_last4 into v_bank
  from public.organisation_bank_accounts a
  where a.organisation_id = p_organisation_id and a.id = v_payment.organisation_bank_account_id;
  -- Reversal rows negate what they reverse, so the sums are what stands.
  select coalesce(sum(pa.amount_kobo), 0)::bigint into v_allocated
  from public.payment_allocations pa
  where pa.organisation_id = p_organisation_id and pa.payment_id = p_payment_id;
  select coalesce(sum(ce.amount_kobo), 0)::bigint into v_credit
  from public.client_credit_entries ce
  where ce.organisation_id = p_organisation_id and ce.payment_id = p_payment_id
    and ce.kind = 'overpayment';

  -- Slice 6.10: a receipt lists at most 50 invoices (receipt_lines_position_range). Refused here,
  -- before numbering, so the person sees why and no receipt number is used.
  select count(*)::integer into v_count
  from (
    select pa.invoice_id
    from public.payment_allocations pa
    where pa.organisation_id = p_organisation_id and pa.payment_id = p_payment_id
    group by pa.invoice_id
    having sum(pa.amount_kobo) > 0
  ) s;
  if v_count > 50 then
    raise exception 'One payment can pay at most 50 invoices on its receipt. Allocate it to 50 invoices or fewer, keep the rest as the client''s credit, then apply that credit to the others.'
      using errcode = 'MLRT7';
  end if;

  v_number := private.next_billing_number(p_organisation_id, 'receipt');
  v_value := substring(v_number from '[0-9]+$')::bigint;

  perform set_config('metalira.receipt_write', 'on', true);
  insert into public.receipts (
    id, organisation_id, payment_id, client_id, number, number_value, amount_kobo,
    allocated_kobo, credit_kept_kobo, value_date, issued_by, replaces_receipt_id,
    supplier_legal_name, supplier_trading_name, supplier_rc_number, supplier_tin, supplier_address,
    client_legal_name, bank_name, account_last4
  ) values (
    v_id, p_organisation_id, p_payment_id, v_payment.client_id, v_number, v_value,
    v_payment.amount_kobo, v_allocated, v_credit, v_payment.value_date, p_actor, p_replaces,
    coalesce(v_org.legal_name, v_org.name), v_org.trading_name, v_org.rc_number, v_org.tin,
    v_org.address, v_client.legal_name, v_bank.bank_name, v_bank.bank_account_last4
  );
  insert into public.receipt_lines (
    organisation_id, receipt_id, client_id, invoice_id, position, invoice_number, amount_kobo,
    wht_kobo, vat_withheld_kobo, outstanding_after_kobo
  )
  select p_organisation_id, v_id, v_payment.client_id, s.invoice_id,
         (row_number() over (order by i.number_value))::smallint,
         i.number, s.amount, s.wht, s.vat,
         private.invoice_outstanding(p_organisation_id, s.invoice_id)
  from (
    select pa.invoice_id,
           sum(pa.amount_kobo)::bigint as amount,
           sum(pa.wht_kobo)::bigint as wht,
           sum(pa.vat_withheld_kobo)::bigint as vat
    from public.payment_allocations pa
    where pa.organisation_id = p_organisation_id and pa.payment_id = p_payment_id
    group by pa.invoice_id
  ) s
  join public.invoices i on i.organisation_id = p_organisation_id and i.id = s.invoice_id
  where s.amount > 0;
  get diagnostics v_lines = row_count;
  perform set_config('metalira.receipt_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'billing.receipt_issued', 'receipts', v_id, null,
    jsonb_build_object(
      'payment_id', p_payment_id, 'number', v_number, 'amount_kobo', v_payment.amount_kobo::text,
      'allocated_kobo', v_allocated::text, 'credit_kept_kobo', v_credit::text,
      'invoices', v_lines, 'replaces_receipt_id', p_replaces
    )
  );
  return v_id;
end;
$$;

revoke all on function private.issue_receipt(uuid, uuid, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. A reversal a standing WHT credit note covers
-- ---------------------------------------------------------------------------

-- BEFORE INSERT on payment_allocations (ENABLE ALWAYS), whichever function writes: a reversal of
-- an allocation named on a WHT credit note that isn't voided is refused. Void the WHT credit note
-- (with its reason) first; the allocation can then be reversed and a new note recorded.
create function private.payment_allocations_wht_note_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.entry <> 'reversal' or new.reverses_id is null then
    return new;
  end if;
  if exists (
    select 1
    from public.wht_credit_note_items i
    where i.organisation_id = new.organisation_id and i.allocation_id = new.reverses_id
      and not exists (
        select 1 from public.wht_credit_note_voids v
        where v.organisation_id = i.organisation_id and v.wht_credit_note_id = i.wht_credit_note_id
      )
  ) then
    raise exception 'The client''s WHT credit note covers this allocation. Void that WHT credit note first, then reverse the allocation.'
      using errcode = 'MLCXD';
  end if;
  return new;
end;
$$;

revoke all on function private.payment_allocations_wht_note_check() from public, anon, authenticated;

create trigger payment_allocations_wht_note_check before insert on public.payment_allocations
  for each row execute function private.payment_allocations_wht_note_check();
alter table public.payment_allocations enable always trigger payment_allocations_wht_note_check;

-- ---------------------------------------------------------------------------
-- 5. private.record_punch: the office check on the punch's own day
-- ---------------------------------------------------------------------------

-- Its latest definition (20261127090000_head_office.sql), unchanged except for v_punch_date.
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
  v_punch_date := (v_recorded at time zone coalesce(
    (select o.timezone from public.organisations o where o.id = v_org), 'Africa/Lagos'
  ))::date;
  if p_site_id is not null then
    v_at_office := exists (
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
  v_today := private.org_today(v_org);
  if v_asg_id is not null then
    v_site := v_asg_site;
  elsif p_site_id is not null then
    if not exists (
      select 1 from public.worker_assignments wa
      where wa.organisation_id = v_org and wa.worker_id = v_worker and wa.site_id = p_site_id
        and wa.effective_from <= v_today + 1
        and (wa.effective_to is null or wa.effective_to >= v_today - 1)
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
-- 6. The draft hash names the payment terms
-- ---------------------------------------------------------------------------

comment on column public.invoices.inputs_sha256 is
  'SHA-256 of the draft''s canonical inputs (src/lib/billing/drafts.ts, v2 since slice 6.10): Work Units and minutes, rate lines, VAT treatment and rate, contract terms, payment terms in days, client tax settings, manual lines. Posting refuses a different hash (decision 8).';
