-- Slice 6.1: the unbilled queue and recorded jobs (docs/PHASE_6.md decisions 2 to 8).
--
-- 1. Recorded jobs. A per_job contract's completed job is a Work Unit of kind 'job' with no
--    post, shift, timesheet day or approval decision: `post_id`, `shift_id`, `timesheet_line_id`,
--    `worker_id` and `approved_decision_id` become nullable for kind 'job' only
--    (work_units_shift_post_complete keeps all five required for every other kind). A job carries
--    its rate key (`rate_role`, `rate_band`; its unit is 'job'), a whole `quantity`, a
--    `description`, who recorded it (`recorded_by`) and, once cancelled, `cancel_reason` and
--    `cancelled_by`. It is billable at once (no timesheet) and is cancelled, never deleted, while
--    unbilled. record_job and cancel_job are the only writers (owner, finance, ops_manager);
--    work_units still has no write grant for anyone, the secret key included.
--    Every Work Unit's site is a site of its company (work_units_site_fkey; shift work was tied
--    through its post already), and a job's site is one of its contract's client sites (the
--    guard checks it on insert, whoever writes).
-- 2. private.work_unit_billed(org, unit): the "is this Work Unit on a standing invoice line?"
--    hook. It returns false until 6.2 replaces it with a read of invoice_line_sources. 4.3's
--    reopen_timesheet_line and dispute_timesheet_line (their only definitions, slice 4.3) call it
--    and refuse a billed day (MLINB); cancel_job and the Work Unit guard refuse a billed job.
--    private.fixed_period_billed_ranges(org, contract) is its twin for fixed-monthly contracts:
--    the day ranges already on a standing invoice line, none until 6.2 replaces it. Neither is
--    callable by signed-in users (only the definer functions here and the guard call them).
-- 3. private.unbilled_inputs(org, up_to, client_ids): what the unbilled queue prices, read as
--    the database owner for owner, admin, finance and ops_manager (finance reads no timesheet
--    lines under RLS, but the queue shows the estimate of pending days). Approved, billable Work
--    Units on or before `up_to` that are not billed, at client sites only (sites.kind = 'client',
--    slice 6.11's rule: an office never reaches an invoice), with their post's role and band (or
--    the job's rate key); the contracts, their client's tax settings, their client sites and every
--    rate card version and line, and each fixed-monthly contract's billed day ranges; and the
--    pending or disputed timesheet days with minutes on billable posts inside the contract's
--    dates, as counts and minute sums per contract, site and rate key (never per day, so they
--    can't be matched to a worker), for the estimate, which is worked out in TypeScript and never
--    stored. No worker names or ids, no money maths: amounts leave as text of whole kobo.
--
-- Office sites: work_units already carries slice 6.11's work_units_refuse_office trigger
-- (ENABLE ALWAYS), so a recorded job at an office is refused (MLHO4) before record_job's own
-- check. This slice adds no table.
--
-- Refusals (SQLSTATE), mapped in src/server/business/invoicing/jobs.ts:
--   MLJB1 the contract isn't per job              MLJB2 the contract isn't live
--   MLJB3 the date is in the future or outside the contract's dates
--   MLJB4 the site isn't one of the contract's client sites
--   MLJB5 no job rate for that role and band on the rate card in force that day
--   MLJB6 the quantity isn't a whole number from 1 to 10,000
--   MLJB7 the description or reason is missing or isn't plain text
--   MLJB8 the worker isn't in the company          MLJB9 the job is cancelled or on an invoice
--   MLINB the day or job is on an invoice (6.2 makes the hook real)
--   42501 the wrong role or an untrusted session   P0002 not found     22023 an invalid input

-- ---------------------------------------------------------------------------
-- 1. work_units: recorded jobs
-- ---------------------------------------------------------------------------

alter table public.work_units
  alter column post_id drop not null,
  alter column shift_id drop not null,
  alter column timesheet_line_id drop not null,
  alter column worker_id drop not null,
  alter column approved_decision_id drop not null;

alter table public.work_units
  add column rate_role text
    constraint work_units_rate_role_text check (
      rate_role = btrim(rate_role)
      and char_length(rate_role) between 1 and 80
      and rate_role !~ '[\x01-\x1f\x7f-\x9f<>]'
      and rate_role !~* '(://|www\.)'
    ),
  add column rate_band text
    constraint work_units_rate_band_text check (
      rate_band = btrim(rate_band)
      and char_length(rate_band) between 1 and 40
      and rate_band !~ '[\x01-\x1f\x7f-\x9f<>]'
      and rate_band !~* '(://|www\.)'
    ),
  add column quantity integer
    constraint work_units_quantity_whole check (quantity between 1 and 10000),
  add column description text
    constraint work_units_description_text check (
      description = btrim(description)
      and char_length(description) between 1 and 300
      and description !~ '[\x01-\x1f\x7f-\x9f<>]'
      and description !~* '(://|www\.)'
    ),
  add column recorded_by uuid,
  add column cancel_reason text
    constraint work_units_cancel_reason_text check (
      cancel_reason = btrim(cancel_reason)
      and char_length(cancel_reason) between 1 and 500
      and cancel_reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and cancel_reason !~* '(://|www\.)'
    ),
  add column cancelled_by uuid;

alter table public.work_units
  drop constraint work_units_unit_value,
  add constraint work_units_unit_value check (unit in ('shift', 'hour', 'visit', 'job'));

-- Shift work stays billable by its contract's type (4.3); a job is billable on a per_job contract.
alter table public.work_units
  drop constraint work_units_billable_rule,
  add constraint work_units_billable_rule check (
    case
      when kind = 'job' then contract_type = 'per_job' and billable
      else billable = (contract_type in ('manned_post', 'per_visit'))
    end
  );

-- Shift work is cancelled by the reopen or dispute that names it (4.3); a job by cancel_job,
-- with a reason and who cancelled it.
alter table public.work_units
  drop constraint work_units_cancelled,
  add constraint work_units_cancelled check (
    case
      when kind = 'job' then
        cancelled_by_decision_id is null
        and (status = 'cancelled') = (cancelled_at is not null)
        and (status = 'cancelled') = (cancel_reason is not null)
        and (status = 'cancelled') = (cancelled_by is not null)
      else
        (status = 'cancelled') = (cancelled_by_decision_id is not null)
        and (status = 'cancelled') = (cancelled_at is not null)
        and cancel_reason is null
        and cancelled_by is null
    end
  );

-- Every kind except a job keeps its post, shift, timesheet day, worker and approval, and carries
-- none of a job's columns.
alter table public.work_units
  add constraint work_units_shift_post_complete check (
    kind = 'job'
    or (
      post_id is not null and shift_id is not null and timesheet_line_id is not null
      and worker_id is not null and approved_decision_id is not null
      and rate_role is null and rate_band is null and quantity is null
      and description is null and recorded_by is null
    )
  );

-- A job has no post, shift, timesheet day or approval; it has its rate key, a quantity, a
-- description and who recorded it; its unit is 'job' and it counts no minutes.
alter table public.work_units
  add constraint work_units_job_complete check (
    kind <> 'job'
    or (
      post_id is null and shift_id is null and timesheet_line_id is null
      and approved_decision_id is null
      and unit = 'job' and quantity_minutes = 0 and ot_minutes = 0
      and rate_role is not null and rate_band is not null and quantity is not null
      and description is not null and recorded_by is not null
    )
  );

-- A Work Unit's site belongs to its company. Shift work was tied through its post; a job has no
-- post, so this is what keeps a job off a site that doesn't exist.
alter table public.work_units
  add constraint work_units_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id);

-- The unbilled read: approved billable units of a company up to a date.
create index work_units_unbilled_idx on public.work_units (organisation_id, work_date)
  where status = 'approved' and billable;

comment on table public.work_units is
  'Billable work: one per approved timesheet day on a post with minutes (slice 4.3), or one per recorded job on a per_job contract (kind job, slice 6.1). Minutes or a job quantity only, no money; Phase 6 prices it from the rate card in force on its date. Insert-only, except approved to cancelled once (a reopen or dispute of its day, or cancel_job for a job). Never deleted.';
comment on column public.work_units.rate_role is
  'A job''s rate key role (kind job only). Shift work takes its role from the post.';
comment on column public.work_units.quantity is
  'How many of the job were done (kind job only), billed at the rate line''s rate_kobo each.';

-- ---------------------------------------------------------------------------
-- 2. The billed hook
-- ---------------------------------------------------------------------------

-- Is this Work Unit on a standing invoice line (a draft, or a posted invoice not credited "bill
-- again" for that line)? Slice 6.2 MUST replace this with a read of invoice_line_sources; until
-- then nothing is billed, so every approved billable unit is unbilled.
create function private.work_unit_billed(p_organisation_id uuid, p_work_unit_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select false
$$;

revoke all on function private.work_unit_billed(uuid, uuid) from public, anon, authenticated;

-- The day ranges of a fixed-monthly contract already on a standing invoice line ("bill again"
-- credits free them). Slice 6.2 MUST replace this with a read of invoice_line_sources (kind
-- fixed_period) and keep it uncallable by signed-in users; until then nothing is billed. Return
-- bounded ranges (an open one reads as billed to the contract's end or the chosen day).
create function private.fixed_period_billed_ranges(p_organisation_id uuid, p_contract_id uuid)
returns setof daterange
language sql
stable
set search_path = ''
as $$
  select null::daterange where false
$$;

revoke all on function private.fixed_period_billed_ranges(uuid, uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. The Work Unit guard, replaced
-- ---------------------------------------------------------------------------

-- work_units: a new unit is approved. Shift work becomes cancelled once, naming a reopen or
-- dispute decision on its own line (4.3, unchanged). A job becomes cancelled once by cancel_job,
-- with a reason, while it isn't billed; who cancelled it is the session's user. Nothing else ever
-- changes; never deleted.
create or replace function private.work_units_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_moving constant text[] := array['status', 'cancelled_by_decision_id', 'cancelled_at'];
  v_job_moving constant text[] := array['status', 'cancelled_at', 'cancel_reason', 'cancelled_by'];
  v_kind text;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'approved' or new.cancelled_by_decision_id is not null
      or new.cancel_reason is not null or new.cancelled_by is not null then
      raise exception 'A new Work Unit starts approved.' using errcode = 'MLTA0';
    end if;
    if new.kind = 'job' then
      -- A job's site is one of its contract's client sites, whoever writes it.
      if not exists (
        select 1
        from public.contract_sites cs
        join public.sites s on s.organisation_id = cs.organisation_id and s.id = cs.site_id
        where cs.organisation_id = new.organisation_id and cs.contract_id = new.contract_id
          and cs.site_id = new.site_id and s.kind = 'client'
      ) then
        raise exception 'A job''s site is one of its contract''s sites.' using errcode = 'MLJB4';
      end if;
      new.recorded_by := coalesce(private.session_uid(), new.recorded_by);
    end if;
    new.created_at := now();
    new.cancelled_at := null;
    return new;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'A Work Unit is never deleted. Reopen its day to cancel it.' using errcode = 'MLTA0';
  end if;
  if old.kind = 'job' then
    if old.status <> 'approved' or new.status <> 'cancelled' or new.cancel_reason is null
      or (to_jsonb(new) - v_job_moving) is distinct from (to_jsonb(old) - v_job_moving) then
      raise exception 'A recorded job never changes, except to be cancelled once with a reason.'
        using errcode = 'MLTA0';
    end if;
    if private.work_unit_billed(old.organisation_id, old.id) then
      raise exception 'This job is on an invoice. Credit the invoice line first.'
        using errcode = 'MLINB';
    end if;
    new.cancelled_by := coalesce(private.session_uid(), new.cancelled_by);
    new.cancelled_at := now();
    return new;
  end if;
  if old.status <> 'approved' or new.status <> 'cancelled' or new.cancelled_by_decision_id is null
    or (to_jsonb(new) - v_moving) is distinct from (to_jsonb(old) - v_moving) then
    raise exception 'A Work Unit never changes, except to be cancelled once by reopening its day.'
      using errcode = 'MLTA0';
  end if;
  -- The cancelling decision is the line's latest one (security review L3).
  select d.decision into v_kind
  from public.timesheet_decisions d
  where d.organisation_id = new.organisation_id
    and d.id = new.cancelled_by_decision_id
    and d.line_id = new.timesheet_line_id
    and d.seq = (
      select max(x.seq) from public.timesheet_decisions x
      where x.organisation_id = new.organisation_id and x.line_id = new.timesheet_line_id
    );
  if v_kind is null or v_kind not in ('reopened', 'disputed') then
    raise exception 'Only reopening its day cancels a Work Unit.' using errcode = 'MLTA0';
  end if;
  new.cancelled_at := now();
  return new;
end;
$$;

revoke all on function private.work_units_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Reopen and dispute refuse a billed day (4.3's functions with only that check added)
-- ---------------------------------------------------------------------------

create or replace function private.reopen_timesheet_line(
  p_organisation_id uuid,
  p_line_id uuid,
  p_reason text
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
  v_line public.timesheet_lines;
  v_decision uuid;
  v_unit uuid;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to reopen a timesheet.' using errcode = '42501';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    raise exception 'Your role can''t reopen timesheets.' using errcode = '42501';
  end if;
  select l.* into v_line
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id;
  if not found then
    raise exception 'That timesheet day wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.timesheet_assert_decider(p_organisation_id, v_line.worker_id);
  if v_reason is null or not private.timesheet_reason_ok(v_reason) then
    raise exception 'Give a reason in plain text, without web addresses or long numbers.'
      using errcode = 'MLTA4';
  end if;
  perform private.timesheet_lock(p_organisation_id, array[v_line.worker_id]);
  select l.* into v_line
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id
  for update;
  if v_line.status not in ('approved', 'rejected') then
    raise exception 'Only an approved or rejected day can be reopened.' using errcode = 'MLTA2';
  end if;
  if private.timesheet_period_posted(p_organisation_id, v_line.work_date) then
    raise exception 'Payroll for this period is posted. This day can''t be reopened.'
      using errcode = 'MLTA5';
  end if;
  -- Slice 6.1: billed work is locked (decision 7).
  if exists (
    select 1 from public.work_units u
    where u.organisation_id = p_organisation_id and u.timesheet_line_id = v_line.id
      and u.status = 'approved' and private.work_unit_billed(p_organisation_id, u.id)
  ) then
    raise exception 'This day is on an invoice. Credit the invoice line first.'
      using errcode = 'MLINB';
  end if;
  v_decision := private.timesheet_record_decision(v_line, 'reopened', v_reason, v_uid);
  update public.work_units
  set status = 'cancelled', cancelled_by_decision_id = v_decision
  where organisation_id = p_organisation_id and timesheet_line_id = v_line.id
    and status = 'approved'
  returning id into v_unit;
  update public.timesheet_lines
  set status = 'pending', work_unit_id = null
  where organisation_id = p_organisation_id and id = v_line.id;
  perform private.timesheet_refresh(
    p_organisation_id, v_line.work_date, v_line.work_date, array[v_line.worker_id]
  );
  select l.* into v_line from public.timesheet_lines l where l.id = p_line_id;
  return jsonb_build_object(
    'line_id', v_line.id, 'decision_id', v_decision, 'cancelled_work_unit_id', v_unit,
    'worked_minutes', v_line.worked_minutes, 'ot_minutes', v_line.ot_minutes,
    'exceptions', to_jsonb(v_line.exceptions)
  );
end;
$$;

create or replace function private.dispute_timesheet_line(p_line_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_reason text := private.timesheet_clean_reason(p_reason);
  v_line public.timesheet_lines;
  v_decision uuid;
  v_unit uuid;
begin
  if v_uid is null then
    raise exception 'Sign in to send this.' using errcode = '42501';
  end if;
  select l.* into v_line
  from public.timesheet_lines l
  where l.id = p_line_id and l.worker_id in (select private.my_worker_ids());
  if not found then
    raise exception 'That day wasn''t found.' using errcode = 'P0002';
  end if;
  if v_reason is null or not private.timesheet_reason_ok(v_reason) then
    raise exception 'Say what is wrong in plain text, without web addresses or long numbers.'
      using errcode = 'MLTA4';
  end if;
  perform private.timesheet_lock(v_line.organisation_id, array[v_line.worker_id]);
  select l.* into v_line
  from public.timesheet_lines l
  where l.organisation_id = v_line.organisation_id and l.id = p_line_id
  for update;
  if v_line.status not in ('pending', 'approved') then
    raise exception 'This day is already with your manager or was decided.' using errcode = 'MLTA2';
  end if;
  if private.timesheet_period_posted(v_line.organisation_id, v_line.work_date) then
    raise exception 'Payroll for this period is posted. Speak to your manager.' using errcode = 'MLTA5';
  end if;
  -- Slice 6.1: billed work is locked (decision 7).
  if exists (
    select 1 from public.work_units u
    where u.organisation_id = v_line.organisation_id and u.timesheet_line_id = v_line.id
      and u.status = 'approved' and private.work_unit_billed(v_line.organisation_id, u.id)
  ) then
    raise exception 'This day is already on an invoice. Speak to your manager.'
      using errcode = 'MLINB';
  end if;
  if (
    select count(*) from public.timesheet_decisions d
    where d.organisation_id = v_line.organisation_id and d.line_id = v_line.id
      and d.decision = 'disputed'
  ) >= 3 then
    raise exception 'You have flagged this day 3 times. Speak to your manager.' using errcode = 'MLTA6';
  end if;
  perform set_config('metalira.audit_channel', 'worker_app', true);
  v_decision := private.timesheet_record_decision(v_line, 'disputed', v_reason, v_uid);
  update public.work_units
  set status = 'cancelled', cancelled_by_decision_id = v_decision
  where organisation_id = v_line.organisation_id and timesheet_line_id = v_line.id
    and status = 'approved'
  returning id into v_unit;
  update public.timesheet_lines
  set status = 'disputed', work_unit_id = null
  where organisation_id = v_line.organisation_id and id = v_line.id;
  return jsonb_build_object(
    'line_id', v_line.id, 'decision_id', v_decision, 'cancelled_work_unit_id', v_unit
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. record_job and cancel_job
-- ---------------------------------------------------------------------------

create function private.require_job_role(p_organisation_id uuid)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t record jobs.' using errcode = '42501';
  end if;
  return v_uid;
end;
$$;

revoke all on function private.require_job_role(uuid) from public, anon, authenticated;

-- Plain text of 1 to p_max characters, or raises MLJB7.
create function private.job_text(p_text text, p_max integer, p_message text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text := btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g'));
begin
  if v_text = '' or char_length(v_text) > p_max or v_text ~ '[\x01-\x1f\x7f-\x9f<>]'
    or v_text ~* '(://|www\.)' then
    raise exception '%', p_message using errcode = 'MLJB7';
  end if;
  return v_text;
end;
$$;

revoke all on function private.job_text(text, integer, text) from public, anon, authenticated;

-- "Record a completed job" on a live per_job contract: the date (today or earlier, inside the
-- contract's dates from go-live), one of the contract's client sites, a job rate key on the rate
-- card in force that day, a whole quantity, a description and, optionally, who did it. Owner,
-- finance and ops_manager. Returns {work_unit_id, rate_card_line_id}.
create function private.record_job(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_site_id uuid,
  p_work_date date,
  p_role text,
  p_band text,
  p_quantity integer,
  p_description text,
  p_worker_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_contract public.contracts%rowtype;
  v_today date;
  v_role text;
  v_band text;
  v_description text;
  v_line uuid;
  v_unit uuid;
begin
  v_uid := private.require_job_role(p_organisation_id);
  select c.* into v_contract
  from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = p_contract_id
  for share;
  if not found then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  if v_contract.type <> 'per_job' then
    raise exception 'Jobs are recorded on per job contracts only.' using errcode = 'MLJB1';
  end if;
  if v_contract.status = 'draft' or v_contract.go_live_date is null then
    raise exception 'This contract isn''t live yet. Jobs are recorded once it is.'
      using errcode = 'MLJB2';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_work_date is null or p_work_date > v_today then
    raise exception 'Choose the day the job was done: today or earlier.' using errcode = 'MLJB3';
  end if;
  if p_work_date < v_contract.go_live_date
    or (v_contract.end_date is not null and p_work_date > v_contract.end_date) then
    raise exception 'Choose a day inside the contract''s dates (% to %).',
      to_char(v_contract.go_live_date, 'FMDD Mon YYYY'),
      coalesce(to_char(v_contract.end_date, 'FMDD Mon YYYY'), 'today')
      using errcode = 'MLJB3';
  end if;
  if not exists (
    select 1
    from public.contract_sites cs
    join public.sites s on s.organisation_id = cs.organisation_id and s.id = cs.site_id
    where cs.organisation_id = p_organisation_id and cs.contract_id = p_contract_id
      and cs.site_id = p_site_id and s.kind = 'client'
  ) then
    raise exception 'Choose one of this contract''s sites.' using errcode = 'MLJB4';
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > 10000 then
    raise exception 'Enter how many: a whole number from 1 to 10,000.' using errcode = 'MLJB6';
  end if;
  v_role := private.job_text(p_role, 80, 'Choose the job rate.');
  v_band := coalesce(nullif(btrim(coalesce(p_band, '')), ''), 'standard');
  v_band := private.job_text(v_band, 40, 'Choose the job rate.');
  v_description := private.job_text(
    p_description, 300, 'Describe the job in plain text, up to 300 characters, without web addresses.'
  );
  -- The job rate line on the version in force that day, matched by its rate key.
  select l.id into v_line
  from public.rate_cards rc
  join public.rate_card_lines l on l.organisation_id = rc.organisation_id and l.rate_card_id = rc.id
  where rc.organisation_id = p_organisation_id and rc.contract_id = p_contract_id
    and rc.effective_from <= p_work_date
    and (rc.effective_to is null or rc.effective_to >= p_work_date)
    and l.unit = 'job'
    and private.rate_key_part(l.role) = private.rate_key_part(v_role)
    and private.rate_key_part(l.band) = private.rate_key_part(v_band)
  limit 1;
  if v_line is null then
    raise exception 'The rate card in force on % has no job rate for %. Add it to the rate card first.',
      to_char(p_work_date, 'FMDD Mon YYYY'), v_role using errcode = 'MLJB5';
  end if;
  if p_worker_id is not null and not exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = p_worker_id
  ) then
    raise exception 'That person wasn''t found.' using errcode = 'MLJB8';
  end if;

  insert into public.work_units (
    organisation_id, contract_id, site_id, worker_id, kind, work_date, unit, quantity_minutes,
    ot_minutes, contract_type, billable, rate_role, rate_band, quantity, description, recorded_by
  ) values (
    p_organisation_id, p_contract_id, p_site_id, p_worker_id, 'job', p_work_date, 'job', 0,
    0, 'per_job', true, v_role, v_band, p_quantity, v_description, v_uid
  )
  returning id into v_unit;

  perform private.log_audit_impl(
    p_organisation_id, 'work_unit.job_recorded', 'work_units', v_unit, null,
    jsonb_build_object(
      'contract_id', p_contract_id, 'site_id', p_site_id, 'work_date', p_work_date,
      'role', v_role, 'band', v_band, 'quantity', p_quantity,
      'worker_named', p_worker_id is not null
    ),
    null
  );
  return jsonb_build_object('work_unit_id', v_unit, 'rate_card_line_id', v_line);
end;
$$;

-- Cancels a recorded job that isn't billed, with a reason. Owner, finance and ops_manager.
-- Returns {work_unit_id}.
create function private.cancel_job(p_organisation_id uuid, p_work_unit_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_unit public.work_units%rowtype;
  v_reason text;
begin
  v_uid := private.require_job_role(p_organisation_id);
  select u.* into v_unit
  from public.work_units u
  where u.organisation_id = p_organisation_id and u.id = p_work_unit_id and u.kind = 'job'
  for update;
  if not found then
    raise exception 'That job wasn''t found.' using errcode = 'P0002';
  end if;
  if v_unit.status <> 'approved' then
    raise exception 'This job is already cancelled.' using errcode = 'MLJB9';
  end if;
  if private.work_unit_billed(p_organisation_id, v_unit.id) then
    raise exception 'This job is on an invoice. Credit the invoice line first.'
      using errcode = 'MLJB9';
  end if;
  v_reason := private.job_text(
    p_reason, 500, 'Say why in plain text, up to 500 characters, without web addresses.'
  );
  update public.work_units
  set status = 'cancelled', cancel_reason = v_reason, cancelled_by = v_uid
  where organisation_id = p_organisation_id and id = v_unit.id;
  perform private.log_audit_impl(
    p_organisation_id, 'work_unit.job_cancelled', 'work_units', v_unit.id,
    jsonb_build_object('status', 'approved'),
    jsonb_build_object('status', 'cancelled'),
    v_reason
  );
  return jsonb_build_object('work_unit_id', v_unit.id);
end;
$$;

revoke all on function private.record_job(uuid, uuid, uuid, date, text, text, integer, text, uuid)
  from public, anon;
revoke all on function private.cancel_job(uuid, uuid, text) from public, anon;
grant execute on function private.record_job(uuid, uuid, uuid, date, text, text, integer, text, uuid)
  to authenticated;
grant execute on function private.cancel_job(uuid, uuid, text) to authenticated;

create function public.record_job(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_site_id uuid,
  p_work_date date,
  p_role text,
  p_band text,
  p_quantity integer,
  p_description text,
  p_worker_id uuid default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_job(
    p_organisation_id, p_contract_id, p_site_id, p_work_date, p_role, p_band, p_quantity,
    p_description, p_worker_id
  )
$$;

create function public.cancel_job(p_organisation_id uuid, p_work_unit_id uuid, p_reason text)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$ select private.cancel_job(p_organisation_id, p_work_unit_id, p_reason) $$;

revoke all on function public.record_job(uuid, uuid, uuid, date, text, text, integer, text, uuid)
  from public, anon;
revoke all on function public.cancel_job(uuid, uuid, text) from public, anon;
grant execute on function public.record_job(uuid, uuid, uuid, date, text, text, integer, text, uuid)
  to authenticated;
grant execute on function public.cancel_job(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. The unbilled read
-- ---------------------------------------------------------------------------

-- What the unbilled queue prices, up to and including p_up_to (today or earlier), for the given
-- clients (null for all). Owner, admin, finance and ops_manager. Amounts are text of whole kobo.
-- Returns {today, contracts, rate_cards, units, pending}.
create function private.unbilled_inputs(
  p_organisation_id uuid,
  p_up_to date,
  p_client_ids uuid[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_contracts uuid[];
  v_result jsonb;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t see unbilled work.' using errcode = '42501';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_up_to is null or p_up_to > v_today then
    raise exception 'Choose a day up to today.' using errcode = '22023';
  end if;
  if p_client_ids is not null and cardinality(p_client_ids) > 500 then
    raise exception 'Choose up to 500 clients.' using errcode = '22023';
  end if;

  -- Live or ended contracts that went live by p_up_to, of the chosen clients.
  select coalesce(array_agg(c.id), '{}') into v_contracts
  from public.contracts c
  where c.organisation_id = p_organisation_id
    and c.status in ('active', 'ended')
    and c.go_live_date is not null
    and c.go_live_date <= p_up_to
    and (p_client_ids is null or c.client_id = any (p_client_ids));

  select jsonb_build_object(
    'today', v_today,
    -- VAT for the estimate on screen (slice 6.0): the company's registration and the rate in
    -- force today (its own version, else Metalira's starting template). 6.2 takes the rate on the
    -- issue date when it drafts.
    'vat_registered', o.vat_registered,
    'vat_registered_from', o.vat_registered_from,
    'vat_rate_bps', coalesce(
      (
        select v.rate_bps from public.vat_rates v
        where v.organisation_id = p_organisation_id
          and v.effective_from <= v_today
          and (v.effective_to is null or v.effective_to >= v_today)
        limit 1
      ),
      (
        select t.rate_bps from private.vat_rate_template() t
        where t.effective_from <= v_today
        order by t.effective_from desc
        limit 1
      )
    ),
    'contracts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'client_id', c.client_id,
        'client_name', cl.name,
        'client_deducts_wht', cl.deducts_wht,
        'client_withholds_vat', cl.withholds_vat,
        'reference', c.reference,
        'name', c.name,
        'type', c.type,
        'billing_frequency', c.billing_frequency,
        'start_date', c.start_date,
        'go_live_date', c.go_live_date,
        'end_date', c.end_date,
        'vat_applies', c.vat_applies,
        'vat_treatment', c.vat_treatment,
        'billed_ranges', case when c.type = 'fixed_monthly' then coalesce((
          select jsonb_agg(jsonb_build_object(
            'from', lower(r.range),
            'to', coalesce(upper(r.range) - 1, c.end_date, p_up_to)
          ) order by lower(r.range))
          from private.fixed_period_billed_ranges(p_organisation_id, c.id) as r (range)
          where not isempty(r.range)
        ), '[]'::jsonb) else '[]'::jsonb end,
        'sites', coalesce((
          select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name, s.id)
          from public.contract_sites cs
          join public.sites s on s.organisation_id = cs.organisation_id and s.id = cs.site_id
          where cs.organisation_id = c.organisation_id and cs.contract_id = c.id
            and s.kind = 'client'
        ), '[]'::jsonb)
      ) order by cl.name, c.reference)
      from public.contracts c
      join public.clients cl on cl.organisation_id = c.organisation_id and cl.id = c.client_id
      where c.organisation_id = p_organisation_id and c.id = any (v_contracts)
    ), '[]'::jsonb),
    'rate_cards', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', rc.id,
        'contract_id', rc.contract_id,
        'effective_from', rc.effective_from,
        'effective_to', rc.effective_to,
        'lines', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', l.id,
            'role', l.role,
            'band', l.band,
            'unit', l.unit,
            'rate_kobo', l.rate_kobo::text,
            'ot_rate_kobo', l.ot_rate_kobo::text,
            'currency', l.currency,
            'service_type', l.service_type,
            'wht_rate_bps', l.wht_rate_bps
          ) order by l.role, l.band, l.unit, l.id)
          from public.rate_card_lines l
          where l.organisation_id = rc.organisation_id and l.rate_card_id = rc.id
        ), '[]'::jsonb)
      ) order by rc.contract_id, rc.effective_from)
      from public.rate_cards rc
      where rc.organisation_id = p_organisation_id and rc.contract_id = any (v_contracts)
    ), '[]'::jsonb),
    'units', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', u.id,
        'contract_id', u.contract_id,
        'site_id', u.site_id,
        'kind', u.kind,
        'work_date', u.work_date,
        'unit', u.unit,
        'quantity_minutes', u.quantity_minutes,
        'ot_minutes', u.ot_minutes,
        'quantity', u.quantity,
        'role', coalesce(p.role, u.rate_role),
        'band', coalesce(p.band, u.rate_band),
        'description', u.description
      ) order by u.work_date, u.id)
      from public.work_units u
      join public.sites s on s.organisation_id = u.organisation_id and s.id = u.site_id
      left join public.posts p on p.organisation_id = u.organisation_id and p.id = u.post_id
      where u.organisation_id = p_organisation_id
        and u.contract_id = any (v_contracts)
        and u.status = 'approved'
        and u.billable
        and u.work_date <= p_up_to
        and s.kind = 'client'
        and (u.kind = 'job' or p.id is not null)
        and not private.work_unit_billed(p_organisation_id, u.id)
    ), '[]'::jsonb),
    'pending', coalesce((
      select jsonb_agg(jsonb_build_object(
        'contract_id', g.contract_id,
        'site_id', g.site_id,
        'role', g.role,
        'band', g.band,
        'unit', g.unit,
        'days', g.days,
        'days_with_minutes', g.days_with_minutes,
        'worked_minutes', g.worked_minutes,
        'ot_minutes', g.ot_minutes
      ) order by g.contract_id, g.site_id, g.role, g.band, g.unit)
      from (
        select p.contract_id, p.site_id, p.role, p.band, p.unit,
          count(*)::integer as days,
          (count(*) filter (where l.worked_minutes > 0))::integer as days_with_minutes,
          sum(l.worked_minutes)::bigint as worked_minutes,
          sum(l.ot_minutes)::bigint as ot_minutes
        from public.timesheet_lines l
        join public.posts p on p.organisation_id = l.organisation_id and p.id = l.post_id
        join public.contracts c on c.organisation_id = p.organisation_id and c.id = p.contract_id
        join public.sites s on s.organisation_id = p.organisation_id and s.id = p.site_id
        where l.organisation_id = p_organisation_id
          and l.status in ('pending', 'disputed')
          and l.shift_assignment_id is not null
          and (l.worked_minutes > 0 or l.ot_minutes > 0)
          and l.work_date <= p_up_to
          and l.work_date >= c.go_live_date
          and (c.end_date is null or l.work_date <= c.end_date)
          and p.contract_id = any (v_contracts)
          and private.work_unit_billable(c.type)
          and s.kind = 'client'
        group by p.contract_id, p.site_id, p.role, p.band, p.unit
      ) g
    ), '[]'::jsonb)
  ) into v_result
  from public.organisations o
  where o.id = p_organisation_id;
  return v_result;
end;
$$;

revoke all on function private.unbilled_inputs(uuid, date, uuid[]) from public, anon;
grant execute on function private.unbilled_inputs(uuid, date, uuid[]) to authenticated;

create function public.unbilled_inputs(
  p_organisation_id uuid,
  p_up_to date,
  p_client_ids uuid[] default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.unbilled_inputs(p_organisation_id, p_up_to, p_client_ids) $$;

revoke all on function public.unbilled_inputs(uuid, date, uuid[]) from public, anon;
grant execute on function public.unbilled_inputs(uuid, date, uuid[]) to authenticated;
