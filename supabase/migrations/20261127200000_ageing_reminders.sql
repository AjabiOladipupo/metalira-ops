-- Slice 6.8: ageing and reminders (docs/PHASE_6.md 6.8; decisions 13, 20 and 21, open questions
-- 11 to 13 at their defaults; CLAUDE.md rules 4, 5 and 8).
--
-- Ageing is worked out on read from public.invoice_balances (src/lib/billing/ageing.ts); nothing
-- is stored for it. Reminders are emails only, worked out on read by the daily job
-- (/api/cron/billing, src/lib/billing/reminders.ts) and sent through 6.3's caps.
--
-- 1. reminder_pauses (insert-only): Finance or the owner pauses reminders for a whole client or
--    for one posted invoice, with a reason ("In dispute"), and resumes them with a new row. The
--    newest row for a client (invoice_id null) or for an invoice says whether it is paused. Never
--    updated, deleted or truncated, by anyone (ENABLE ALWAYS guards).
-- 2. reminder_send_invoices (insert-only): the invoices one reminder email covers. A reminder is
--    an invoice_sends row of kind 'reminder' (6.3) keyed on the oldest invoice it names; this
--    table names every invoice in it, the schedule step it answers (step_on: the day of the
--    cadence it was due on, decision 21) and the balance it stated. A missed day never sends
--    twice, because a step already answered is never answered again, whatever day the job runs.
-- 3. set_reminder_pause (owner, Finance; trusted session): pauses or resumes, audited.
-- 4. reminder_candidates (the secret key only): the posted invoices with a balance across
--    companies (or one company), with the company's reminder policy and time zone, the pauses
--    and the steps already answered. invoice_balances returns rows only to signed-in readers, so
--    the daily job reads through this definer instead; the balance is private.invoice_outstanding
--    (the one SQL twin of settle(), which 6.7 extends with credit notes).
-- 5. claim_reminder_email (the secret key only): re-checks every invoice of one reminder (posted,
--    the client's, a balance, not paused, reminders on, under the company's cap of reminders per
--    invoice, none in the last 24 hours), then claims the send through claim_billing_email (kind
--    reminder, the server as sender, the company, client and platform caps counted once for the
--    email) and records the invoices it covers, in one transaction. Over a cap the send row is
--    refused_cap (never dropped) and the invoices are still recorded against it, so the invoice
--    page says the reminder waits for the next day's run.
--
-- Reads: owner, admin and Finance read pauses; owner, admin, Finance and ops_manager read
-- reminder_send_invoices (as invoice_sends). Nobody signed in writes either table directly.
--
-- Refusals (SQLSTATE), mapped in src/server/business/collections/reminders.ts:
--   MLRM1 already paused / already on             MLRM2 not a posted invoice of that client
--   MLRM3 reminders are kept as written           MLRM4 the invoice has had its reminders (cap)
--   MLRM5 a reminder went in the last 24 hours    MLRM6 settled, paused or reminders off
--   MLRM7 the balance changed since the job read it
--   42501 the wrong role or caller; P0002 not found; 22023 an invalid input

-- ---------------------------------------------------------------------------
-- 1. reminder_pauses
-- ---------------------------------------------------------------------------

create table public.reminder_pauses (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  client_id uuid not null,
  -- Null: the whole client. Otherwise one posted invoice of that client.
  invoice_id uuid,
  action text not null
    constraint reminder_pauses_action_value check (action in ('pause', 'resume')),
  reason text
    constraint reminder_pauses_reason_length check (char_length(reason) between 1 and 500),
  actor_id uuid not null,
  created_at timestamptz not null default now(),
  constraint reminder_pauses_organisation_id_id_key unique (organisation_id, id),
  constraint reminder_pauses_client_fkey foreign key (organisation_id, client_id)
    references public.clients (organisation_id, id),
  constraint reminder_pauses_invoice_fkey foreign key (organisation_id, invoice_id)
    references public.invoices (organisation_id, id),
  constraint reminder_pauses_reason_needed check (action = 'resume' or reason is not null)
);

create index reminder_pauses_target_idx
  on public.reminder_pauses (organisation_id, client_id, invoice_id, created_at desc);

comment on table public.reminder_pauses is
  'Reminder pauses (slice 6.8): pause or resume for a client (invoice_id null) or one posted invoice, with a reason and the actor. Insert-only; the newest row for a target decides.';

-- ---------------------------------------------------------------------------
-- 2. reminder_send_invoices
-- ---------------------------------------------------------------------------

create table public.reminder_send_invoices (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  send_id uuid not null,
  invoice_id uuid not null,
  client_id uuid not null,
  -- The cadence step the reminder answers (decision 21), in the company's calendar.
  step_on date not null,
  -- The balance the reminder stated.
  outstanding_kobo bigint not null
    constraint reminder_send_invoices_outstanding_positive check (outstanding_kobo > 0),
  currency text not null default 'NGN'
    constraint reminder_send_invoices_currency_value check (currency = 'NGN'),
  created_at timestamptz not null default now(),
  constraint reminder_send_invoices_organisation_id_id_key unique (organisation_id, id),
  constraint reminder_send_invoices_send_invoice_key unique (send_id, invoice_id),
  constraint reminder_send_invoices_send_fkey foreign key (organisation_id, send_id)
    references public.invoice_sends (organisation_id, id),
  constraint reminder_send_invoices_invoice_fkey foreign key (organisation_id, invoice_id)
    references public.invoices (organisation_id, id),
  constraint reminder_send_invoices_client_fkey foreign key (organisation_id, client_id)
    references public.clients (organisation_id, id)
);

create index reminder_send_invoices_invoice_idx
  on public.reminder_send_invoices (organisation_id, invoice_id, created_at desc);

comment on table public.reminder_send_invoices is
  'The invoices each reminder email covers (slice 6.8), with the cadence step it answers and the balance it stated. The email itself is the invoice_sends row (kind reminder). Insert-only.';

-- Guards, for every role (the database owner and the secret key included):
-- * reminder_pauses: a new row names a client of the company and, when it names an invoice, a
--   posted invoice of that client; nothing is updated or deleted.
-- * reminder_send_invoices: a new row names a reminder send of the same client and a posted
--   invoice of that client; nothing is updated or deleted.
create function private.reminder_pauses_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'Reminder pauses are kept as written.' using errcode = 'MLRM3';
  end if;
  if new.invoice_id is not null and not exists (
    select 1 from public.invoices i
    where i.organisation_id = new.organisation_id and i.id = new.invoice_id
      and i.client_id = new.client_id and i.lifecycle = 'posted'
  ) then
    raise exception 'Pause reminders on a posted invoice of that client.' using errcode = 'MLRM2';
  end if;
  -- clock_timestamp, so two rows in one transaction keep their order (security review L4).
  new.created_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function private.reminder_pauses_guard() from public, anon, authenticated;

create function private.reminder_send_invoices_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'Reminders are kept as written.' using errcode = 'MLRM3';
  end if;
  if not exists (
    select 1 from public.invoice_sends s
    where s.organisation_id = new.organisation_id and s.id = new.send_id
      and s.kind = 'reminder' and s.client_id = new.client_id
  ) or not exists (
    select 1 from public.invoices i
    where i.organisation_id = new.organisation_id and i.id = new.invoice_id
      and i.client_id = new.client_id and i.lifecycle = 'posted'
  ) then
    raise exception 'A reminder covers posted invoices of its own client.' using errcode = 'MLRM2';
  end if;
  new.currency := 'NGN';
  new.created_at := now();
  return new;
end;
$$;

revoke all on function private.reminder_send_invoices_guard() from public, anon, authenticated;

create function private.reminder_records_no_truncate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Reminders are kept as written.' using errcode = 'MLRM3';
end;
$$;

revoke all on function private.reminder_records_no_truncate() from public, anon, authenticated;

create trigger reminder_pauses_guard before insert or update or delete on public.reminder_pauses
  for each row execute function private.reminder_pauses_guard();
create trigger reminder_pauses_no_truncate before truncate on public.reminder_pauses
  for each statement execute function private.reminder_records_no_truncate();
create trigger reminder_send_invoices_guard
  before insert or update or delete on public.reminder_send_invoices
  for each row execute function private.reminder_send_invoices_guard();
create trigger reminder_send_invoices_no_truncate before truncate on public.reminder_send_invoices
  for each statement execute function private.reminder_records_no_truncate();

alter table public.reminder_pauses enable always trigger reminder_pauses_guard;
alter table public.reminder_pauses enable always trigger reminder_pauses_no_truncate;
alter table public.reminder_send_invoices enable always trigger reminder_send_invoices_guard;
alter table public.reminder_send_invoices enable always trigger reminder_send_invoices_no_truncate;

create trigger reminder_pauses_audit after insert on public.reminder_pauses
  for each row execute function private.audit_row_change();
create trigger reminder_send_invoices_audit after insert on public.reminder_send_invoices
  for each row execute function private.audit_row_change();

alter table public.reminder_pauses enable row level security;
alter table public.reminder_send_invoices enable row level security;

create policy reminder_pauses_select on public.reminder_pauses for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance'])));

create policy reminder_send_invoices_select on public.reminder_send_invoices for select
  to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager'])
  ));

revoke all on table public.reminder_pauses from anon, authenticated, service_role;
grant select on table public.reminder_pauses to authenticated, service_role;
revoke all on table public.reminder_send_invoices from anon, authenticated, service_role;
grant select on table public.reminder_send_invoices to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Pausing and resuming
-- ---------------------------------------------------------------------------

-- Whether reminders are paused for the client (p_invoice_id null) or for that one invoice: the
-- newest row for that target. No role check (definers call it).
create function private.reminder_target_paused(
  p_organisation_id uuid,
  p_client_id uuid,
  p_invoice_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select p.action = 'pause'
    from public.reminder_pauses p
    where p.organisation_id = p_organisation_id and p.client_id = p_client_id
      and p.invoice_id is not distinct from p_invoice_id
    order by p.created_at desc, p.id desc
    limit 1
  ), false)
$$;

revoke all on function private.reminder_target_paused(uuid, uuid, uuid) from public, anon, authenticated;

-- Pauses (p_pause true, with a reason) or resumes reminders for a client or one of its posted
-- invoices. Owner or Finance. Returns {pause_id, paused}. MLRM1 when it is already so.
create function private.set_reminder_pause(
  p_organisation_id uuid,
  p_client_id uuid,
  p_invoice_id uuid,
  p_pause boolean,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_reason text := private.tax_clean_text(p_reason, 500);
  v_paused boolean;
  v_id uuid;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance']) then
    raise exception 'Only an owner or Finance pauses reminders.' using errcode = '42501';
  end if;
  if p_client_id is null or p_pause is null then
    raise exception 'Choose a client and pause or resume.' using errcode = '22023';
  end if;
  if p_pause and v_reason is null then
    raise exception 'Give a reason of up to 500 characters, with no web addresses.'
      using errcode = '22023';
  end if;
  if p_reason is not null and btrim(p_reason) <> '' and v_reason is null then
    raise exception 'Give a reason of up to 500 characters, with no web addresses.'
      using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.clients c
    where c.organisation_id = p_organisation_id and c.id = p_client_id
  ) then
    raise exception 'That client wasn''t found.' using errcode = 'P0002';
  end if;
  if p_invoice_id is not null and not exists (
    select 1 from public.invoices i
    where i.organisation_id = p_organisation_id and i.id = p_invoice_id
      and i.client_id = p_client_id and i.lifecycle = 'posted'
  ) then
    raise exception 'Pause reminders on a posted invoice of that client.' using errcode = 'MLRM2';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    'reminder_pause:' || p_organisation_id::text || ':' || p_client_id::text, 0
  ));
  v_paused := private.reminder_target_paused(p_organisation_id, p_client_id, p_invoice_id);
  if v_paused = p_pause then
    raise exception '%', case when p_pause then 'Reminders are already paused.'
      else 'Reminders are already on.' end using errcode = 'MLRM1';
  end if;

  insert into public.reminder_pauses (organisation_id, client_id, invoice_id, action, reason, actor_id)
  values (
    p_organisation_id, p_client_id, p_invoice_id,
    case when p_pause then 'pause' else 'resume' end, v_reason, private.session_uid()
  )
  returning id into v_id;

  perform private.log_audit_impl(
    p_organisation_id,
    case when p_pause then 'billing.reminders_paused' else 'billing.reminders_resumed' end,
    case when p_invoice_id is null then 'clients' else 'invoices' end,
    coalesce(p_invoice_id, p_client_id),
    jsonb_build_object('paused', v_paused),
    jsonb_build_object('paused', p_pause, 'pause_id', v_id, 'client_id', p_client_id),
    v_reason
  );
  return jsonb_build_object('pause_id', v_id, 'paused', p_pause);
end;
$$;

revoke all on function private.set_reminder_pause(uuid, uuid, uuid, boolean, text) from public, anon;
grant execute on function private.set_reminder_pause(uuid, uuid, uuid, boolean, text) to authenticated;

create function public.set_reminder_pause(
  p_organisation_id uuid,
  p_client_id uuid,
  p_invoice_id uuid,
  p_pause boolean,
  p_reason text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_reminder_pause(p_organisation_id, p_client_id, p_invoice_id, p_pause, p_reason)
$$;

revoke all on function public.set_reminder_pause(uuid, uuid, uuid, boolean, text) from public, anon;
grant execute on function public.set_reminder_pause(uuid, uuid, uuid, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. What the daily job reads
-- ---------------------------------------------------------------------------

-- The steps already answered for an invoice: reminders sent, sending (pending for under 15
-- minutes, the window claim_billing_email holds the caps for; a send left pending by a crash
-- answers nothing, so the next day's run tries again: security review L2) or recorded as sent
-- without an email key outside production. Refused and failed sends answer nothing either.
create function private.reminder_steps_answered(p_organisation_id uuid, p_invoice_id uuid)
returns date[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(r.step_on order by r.step_on), '{}'::date[])
  from public.reminder_send_invoices r
  join public.invoice_sends s on s.organisation_id = r.organisation_id and s.id = r.send_id
  where r.organisation_id = p_organisation_id and r.invoice_id = p_invoice_id
    and (s.status in ('sent', 'not_configured')
      or (s.status = 'pending' and s.created_at > now() - interval '15 minutes'))
$$;

revoke all on function private.reminder_steps_answered(uuid, uuid) from public, anon, authenticated;

-- Posted invoices with a balance, for every company (p_organisation_id null) or one, with what
-- the reminder schedule needs. The secret key only. No addresses, no account numbers.
create function private.reminder_candidates(p_organisation_id uuid)
returns table (
  organisation_id uuid,
  timezone text,
  reminders_enabled boolean,
  reminder_days_before_due integer,
  reminder_days_after_due integer[],
  reminder_repeat_days integer,
  reminder_cap integer,
  invoice_id uuid,
  client_id uuid,
  number text,
  number_value bigint,
  issue_date date,
  due_date date,
  terms_days integer,
  total_kobo text,
  outstanding_kobo text,
  currency text,
  client_paused boolean,
  invoice_paused boolean,
  steps_answered date[]
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.invoice_send_server_only();
  return query
  select i.organisation_id,
         o.timezone,
         coalesce(s.reminders_enabled, true),
         coalesce(s.reminder_days_before_due, 3),
         coalesce(s.reminder_days_after_due, '{1,7,14,30}'::integer[]),
         coalesce(s.reminder_repeat_days, 30),
         coalesce(s.reminder_cap, 6),
         i.id,
         i.client_id,
         i.number,
         i.number_value,
         i.issue_date,
         i.due_date,
         i.terms_days,
         i.total_kobo::text,
         b.outstanding::text,
         i.currency,
         private.reminder_target_paused(i.organisation_id, i.client_id, null),
         private.reminder_target_paused(i.organisation_id, i.client_id, i.id),
         private.reminder_steps_answered(i.organisation_id, i.id)
  from public.invoices i
  join public.organisations o on o.id = i.organisation_id
  left join public.billing_settings s on s.organisation_id = i.organisation_id
  cross join lateral (
    select private.invoice_outstanding(i.organisation_id, i.id) as outstanding
  ) b
  where i.lifecycle = 'posted'
    and (p_organisation_id is null or i.organisation_id = p_organisation_id)
    and coalesce(s.reminders_enabled, true)
    and b.outstanding > 0
  order by i.organisation_id, i.client_id, i.number_value
  limit 20000;
end;
$$;

revoke all on function private.reminder_candidates(uuid) from public, anon, authenticated;
grant execute on function private.reminder_candidates(uuid) to service_role;

create function public.reminder_candidates(p_organisation_id uuid)
returns table (
  organisation_id uuid,
  timezone text,
  reminders_enabled boolean,
  reminder_days_before_due integer,
  reminder_days_after_due integer[],
  reminder_repeat_days integer,
  reminder_cap integer,
  invoice_id uuid,
  client_id uuid,
  number text,
  number_value bigint,
  issue_date date,
  due_date date,
  terms_days integer,
  total_kobo text,
  outstanding_kobo text,
  currency text,
  client_paused boolean,
  invoice_paused boolean,
  steps_answered date[]
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.reminder_candidates(p_organisation_id)
$$;

revoke all on function public.reminder_candidates(uuid) from public, anon, authenticated;
grant execute on function public.reminder_candidates(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Claiming one reminder email
-- ---------------------------------------------------------------------------

-- One reminder email to a client's contacts covering p_invoice_ids (oldest first), each
-- answering the cadence step at the same position of p_steps. Re-checks every invoice, then
-- claims through claim_billing_email (kind reminder, keyed on the first invoice) and records the
-- invoices against the send. Returns claim_billing_email's {send_id, status, refused_by}.
create function private.claim_reminder_email(
  p_organisation_id uuid,
  p_client_id uuid,
  p_invoice_ids uuid[],
  p_steps date[],
  p_outstanding text[],
  p_contact_ids uuid[],
  p_cc_invoice_email boolean,
  p_company_cap integer,
  p_client_cap integer,
  p_platform_cap integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_cap integer;
  v_enabled boolean;
  v_inv record;
  v_claim jsonb;
  v_send uuid;
  v_outstanding bigint;
  v_n integer;
begin
  perform private.invoice_send_server_only();
  v_n := coalesce(cardinality(p_invoice_ids), 0);
  if p_organisation_id is null or p_client_id is null or v_n not between 1 and 20
    or cardinality(p_steps) is distinct from v_n
    or cardinality(p_outstanding) is distinct from v_n
    or array_position(p_outstanding, null) is not null
    or exists (select 1 from unnest(p_outstanding) as o(v) where v !~ '^[1-9][0-9]{0,14}$')
    or v_n <> (select count(distinct x) from unnest(p_invoice_ids) as t(x))
    or array_position(p_invoice_ids, null) is not null
    or array_position(p_steps, null) is not null then
    raise exception 'A reminder names 1 to 20 invoices, each once, with its step and balance.'
      using errcode = '22023';
  end if;

  -- One reminder claim at a time per company.
  perform pg_advisory_xact_lock(hashtextextended('reminder_claim:' || p_organisation_id::text, 0));

  select coalesce(s.reminders_enabled, true), coalesce(s.reminder_cap, 6)
  into v_enabled, v_cap
  from public.organisations o
  left join public.billing_settings s on s.organisation_id = o.id
  where o.id = p_organisation_id;
  if v_enabled is null then
    raise exception 'That company wasn''t found.' using errcode = 'P0002';
  end if;
  if not v_enabled then
    raise exception 'Reminders are off for this company.' using errcode = 'MLRM6';
  end if;
  if private.reminder_target_paused(p_organisation_id, p_client_id, null) then
    raise exception 'Reminders are paused for this client.' using errcode = 'MLRM6';
  end if;

  for i in 1 .. v_n loop
    select inv.id, inv.client_id, inv.lifecycle, inv.issue_date into v_inv
    from public.invoices inv
    where inv.organisation_id = p_organisation_id and inv.id = p_invoice_ids[i];
    if v_inv.id is null or v_inv.lifecycle <> 'posted' or v_inv.client_id <> p_client_id then
      raise exception 'A reminder covers posted invoices of its own client.' using errcode = 'MLRM2';
    end if;
    if p_steps[i] < v_inv.issue_date then
      raise exception 'A reminder step comes after the invoice''s issue date.' using errcode = '22023';
    end if;
    v_outstanding := private.invoice_outstanding(p_organisation_id, p_invoice_ids[i]);
    if v_outstanding is null or v_outstanding <= 0 then
      raise exception 'That invoice is settled.' using errcode = 'MLRM6';
    end if;
    -- The email states p_outstanding[i]: refuse when the balance moved since the job read it, so
    -- a client is never asked for money already matched (money review M1). The next run retries.
    if v_outstanding <> p_outstanding[i]::bigint then
      raise exception 'That invoice''s balance changed. It is reminded on the next run.'
        using errcode = 'MLRM7';
    end if;
    if private.reminder_target_paused(p_organisation_id, p_client_id, p_invoice_ids[i]) then
      raise exception 'Reminders are paused for that invoice.' using errcode = 'MLRM6';
    end if;
    if cardinality(private.reminder_steps_answered(p_organisation_id, p_invoice_ids[i])) >= v_cap then
      raise exception 'That invoice has had its % reminders.', v_cap using errcode = 'MLRM4';
    end if;
    if exists (
      select 1 from public.reminder_send_invoices r
      join public.invoice_sends s on s.organisation_id = r.organisation_id and s.id = r.send_id
      where r.organisation_id = p_organisation_id and r.invoice_id = p_invoice_ids[i]
        and s.status in ('pending', 'sent', 'not_configured')
        and s.created_at > now() - interval '24 hours'
    ) then
      raise exception 'A reminder for that invoice went in the last 24 hours.' using errcode = 'MLRM5';
    end if;
  end loop;

  -- One reminder email per client a day (decision 21; security review M1), whichever invoices
  -- it named: a second run, or invoices past the first 20, wait for tomorrow.
  if exists (
    select 1 from public.invoice_sends s
    where s.organisation_id = p_organisation_id and s.client_id = p_client_id
      and s.kind = 'reminder'
      and (s.status in ('sent', 'not_configured')
        or (s.status = 'pending' and s.created_at > now() - interval '15 minutes'))
      and s.created_at > now() - interval '24 hours'
  ) then
    raise exception 'This client had a reminder in the last 24 hours.' using errcode = 'MLRM5';
  end if;

  v_claim := private.claim_billing_email(
    p_organisation_id, p_invoice_ids[1], 'reminder', p_contact_ids, p_cc_invoice_email, null,
    p_company_cap, p_client_cap, p_platform_cap
  );
  v_send := (v_claim ->> 'send_id')::uuid;

  for i in 1 .. v_n loop
    insert into public.reminder_send_invoices (
      organisation_id, send_id, invoice_id, client_id, step_on, outstanding_kobo
    )
    values (
      p_organisation_id, v_send, p_invoice_ids[i], p_client_id, p_steps[i],
      p_outstanding[i]::bigint
    );
  end loop;

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, null, 'billing.reminder_claimed', 'invoice_sends', v_send, null,
    jsonb_build_object(
      'invoice_ids', to_jsonb(p_invoice_ids), 'steps', to_jsonb(p_steps),
      'status', v_claim ->> 'status', 'refused_by', v_claim ->> 'refused_by',
      'contact_ids', to_jsonb(p_contact_ids), 'cc_invoice_email', p_cc_invoice_email
    )
  );
  return v_claim;
end;
$$;

revoke all on function private.claim_reminder_email(uuid, uuid, uuid[], date[], text[], uuid[], boolean, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function private.claim_reminder_email(uuid, uuid, uuid[], date[], text[], uuid[], boolean, integer, integer, integer)
  to service_role;

create function public.claim_reminder_email(
  p_organisation_id uuid,
  p_client_id uuid,
  p_invoice_ids uuid[],
  p_steps date[],
  p_outstanding text[],
  p_contact_ids uuid[],
  p_cc_invoice_email boolean,
  p_company_cap integer,
  p_client_cap integer,
  p_platform_cap integer
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.claim_reminder_email(
    p_organisation_id, p_client_id, p_invoice_ids, p_steps, p_outstanding, p_contact_ids,
    p_cc_invoice_email,
    p_company_cap, p_client_cap, p_platform_cap
  )
$$;

revoke all on function public.claim_reminder_email(uuid, uuid, uuid[], date[], text[], uuid[], boolean, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.claim_reminder_email(uuid, uuid, uuid[], date[], text[], uuid[], boolean, integer, integer, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- 6. The reminder cadence never holds a null day (security review M2): `1 <= all(...)` passes an
--    array with a null element, which the daily job can't read.
-- ---------------------------------------------------------------------------

alter table public.billing_settings
  add constraint billing_settings_after_due_no_null
  check (array_position(reminder_days_after_due, null) is null);
