-- Role parity Finance, money and security review M1 (4 Dec 2026): a receipt issued while the
-- company doesn't email receipts is never emailed later by the daily job.
--
-- Before this, the server's own send for such a receipt returned "skipped: off" and recorded
-- nothing, so if the company switched receipt emails on within the daily job's 14 days, the job
-- emailed every receipt from those days in one burst. Now the skip is recorded as a finished
-- send with status 'off' (no contacts, nothing sent, never counted by the caps), and the server's
-- send treats that row as done, as it already did for 'not_configured' (money review M3). A
-- person's "Send again" still sends it. Claude default under the owner's delegation, 3 Dec 2026.
--
-- * invoice_sends: status 'off' joins the status check and the shape check; an 'off' row names
--   no contacts and no copy (recipients 0) and is finished when written.
-- * private.invoice_sends_guard: every rule kept, plus an 'off' row is written only for a receipt
--   (claim_receipt_email's flag), by the server (sent_by null), with no contacts.
-- * private.claim_receipt_email: same signature; the server's send records the 'off' row when
--   emailing is off, treats 'off' as done, and skips (reason 'no_contact') when there is no one to
--   send to instead of failing the contacts check.
-- * Backfill: receipts from the last 15 days that pay an invoice, stand, have no send at all and
--   belong to a company that doesn't email receipts now get their 'off' row, so the first job
--   after this migration can't send them either.

-- ---------------------------------------------------------------------------
-- 1. invoice_sends: the 'off' status
-- ---------------------------------------------------------------------------

alter table public.invoice_sends drop constraint invoice_sends_status_value;
alter table public.invoice_sends add constraint invoice_sends_status_value check (
  status in ('pending', 'sent', 'failed', 'not_configured', 'refused_cap', 'off')
);

alter table public.invoice_sends drop constraint invoice_sends_contacts_count;
alter table public.invoice_sends add constraint invoice_sends_contacts_count check (
  case when status = 'off' then cardinality(contact_ids) = 0
    else cardinality(contact_ids) between 1 and 10 end
);

alter table public.invoice_sends drop constraint invoice_sends_recipients_range;
alter table public.invoice_sends add constraint invoice_sends_recipients_range check (
  case when status = 'off' then recipients = 0 and not cc_invoice_email
    else recipients between 1 and 11 end
);

alter table public.invoice_sends drop constraint invoice_sends_status_shape;
alter table public.invoice_sends add constraint invoice_sends_status_shape check (
  case status
    when 'pending' then
      num_nonnulls(refused_by, error_name, resend_message_id, finished_at) = 0
    when 'sent' then
      finished_at is not null and refused_by is null and error_name is null
    when 'failed' then
      finished_at is not null and refused_by is null and error_name is not null
      and resend_message_id is null
    when 'not_configured' then
      finished_at is not null and num_nonnulls(refused_by, error_name, resend_message_id) = 0
    when 'off' then
      finished_at is not null and kind = 'receipt' and sent_by is null
      and num_nonnulls(refused_by, error_name, resend_message_id) = 0
    else
      finished_at is not null and refused_by is not null
      and num_nonnulls(error_name, resend_message_id) = 0
  end
);

-- ---------------------------------------------------------------------------
-- 2. The guard: 6.3's and 6.6's rules, plus the 'off' row
-- ---------------------------------------------------------------------------

create or replace function private.invoice_sends_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv record;
  v_receipt uuid;
begin
  if tg_op = 'DELETE' then
    raise exception 'Invoice documents and sends are kept as written.' using errcode = 'MLINI';
  end if;
  if tg_op = 'INSERT' then
    select i.lifecycle, i.client_id into v_inv
    from public.invoices i
    where i.organisation_id = new.organisation_id and i.id = new.invoice_id;
    if v_inv.lifecycle is null or v_inv.client_id <> new.client_id then
      raise exception 'That send doesn''t match its invoice.' using errcode = 'MLINL';
    end if;
    if v_inv.lifecycle <> 'posted' then
      raise exception 'An invoice is sent once it is posted.' using errcode = 'MLINJ';
    end if;
    if exists (
      select 1 from unnest(new.contact_ids) as c(id)
      where not exists (
        select 1 from public.client_contacts cc
        where cc.organisation_id = new.organisation_id and cc.client_id = new.client_id
          and cc.id = c.id and cc.status = 'active'
      )
    ) or cardinality(new.contact_ids) <> (select count(distinct c.id) from unnest(new.contact_ids) as c(id)) then
      raise exception 'Send only to the client''s own contacts, once each.' using errcode = 'MLINM';
    end if;
    -- M1 (4 Dec 2026): 'off' records the server's receipt send skipped while emailing was off.
    if new.status = 'off' then
      if new.kind <> 'receipt' or new.sent_by is not null or cardinality(new.contact_ids) <> 0
        or new.cc_invoice_email then
        raise exception 'Only the server''s skipped receipt email is recorded as off.'
          using errcode = 'MLINL';
      end if;
    elsif new.status not in ('pending', 'refused_cap') then
      raise exception 'A send starts pending or refused.' using errcode = 'MLINL';
    end if;
    -- Slice 6.6: the receipt comes only from claim_receipt_email's flag.
    if new.kind = 'receipt' then
      v_receipt := nullif(current_setting('metalira.receipt_send', true), '')::uuid;
      if v_receipt is null or not exists (
        select 1
        from public.receipts r
        join public.receipt_lines rl
          on rl.organisation_id = r.organisation_id and rl.receipt_id = r.id
        where r.organisation_id = new.organisation_id and r.id = v_receipt
          and r.client_id = new.client_id and rl.invoice_id = new.invoice_id
          and not exists (
            select 1 from public.receipt_cancellations rc
            where rc.organisation_id = r.organisation_id and rc.receipt_id = r.id
          )
      ) then
        raise exception 'That send doesn''t match its receipt.' using errcode = 'MLINL';
      end if;
      new.receipt_id := v_receipt;
    else
      new.receipt_id := null;
    end if;
    new.created_at := now();
    new.finished_at := case when new.status in ('refused_cap', 'off') then now() end;
    return new;
  end if;
  -- UPDATE: only a pending row's outcome, once.
  if old.status <> 'pending' then
    raise exception 'This send is already finished.' using errcode = 'MLINN';
  end if;
  if new.status not in ('sent', 'failed', 'not_configured') then
    raise exception 'A send finishes as sent, failed or not configured.' using errcode = 'MLINL';
  end if;
  if (new.id, new.organisation_id, new.invoice_id, new.client_id, new.kind, new.contact_ids,
      new.cc_invoice_email, new.recipients, new.sent_by, new.created_at, new.refused_by,
      new.receipt_id)
    is distinct from
    (old.id, old.organisation_id, old.invoice_id, old.client_id, old.kind, old.contact_ids,
      old.cc_invoice_email, old.recipients, old.sent_by, old.created_at, old.refused_by,
      old.receipt_id) then
    raise exception 'Invoice documents and sends are kept as written.' using errcode = 'MLINI';
  end if;
  new.finished_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. claim_receipt_email: the server's send records 'off' and treats it as done
-- ---------------------------------------------------------------------------

-- Claims one receipt email under 6.3's billing caps (claim_billing_email, kind 'receipt'), for the
-- server only. p_actor is the person sending it again (owner or Finance) or null for the
-- server's own send after the payment was confirmed. The server's send goes only when the
-- company emails receipts and the receipt isn't sent, recorded as off or being sent already;
-- when the company doesn't email receipts it records the receipt as off (once) so the daily job
-- never sends it later (M1). Returns claim_billing_email's {send_id, status, refused_by}, or
-- {status: 'skipped', reason} when the server's own send isn't needed.
create or replace function private.claim_receipt_email(
  p_organisation_id uuid,
  p_receipt_id uuid,
  p_contact_ids uuid[],
  p_cc_invoice_email boolean,
  p_actor uuid,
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
  v_receipt public.receipts%rowtype;
  v_invoice uuid;
  v_result jsonb;
begin
  perform private.invoice_send_server_only();
  if p_organisation_id is null or p_receipt_id is null then
    raise exception 'Name the company and the receipt.' using errcode = '22023';
  end if;
  -- One claim per receipt at a time, so the server's send and its retry never both go.
  perform pg_advisory_xact_lock(hashtextextended('receipt_send:' || p_receipt_id::text, 0));
  select r.* into v_receipt
  from public.receipts r
  where r.organisation_id = p_organisation_id and r.id = p_receipt_id;
  if v_receipt.id is null then
    raise exception 'That receipt wasn''t found.' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.receipt_cancellations c
    where c.organisation_id = p_organisation_id and c.receipt_id = p_receipt_id
  ) then
    raise exception 'That receipt was cancelled.' using errcode = 'MLRT3';
  end if;
  select rl.invoice_id into v_invoice
  from public.receipt_lines rl
  where rl.organisation_id = p_organisation_id and rl.receipt_id = p_receipt_id
  order by rl.position
  limit 1;
  if v_invoice is null then
    raise exception 'That receipt pays no invoice, so there is nothing to email it against. Download it instead.'
      using errcode = 'MLRT4';
  end if;
  if p_actor is null then
    if exists (
      select 1 from public.invoice_sends s
      where s.organisation_id = p_organisation_id and s.receipt_id = p_receipt_id
        -- not_configured: email wasn't set up when it went; off: the company didn't email
        -- receipts when it was issued. Switching either on later never sends old receipts in a
        -- burst (money review M3, role parity review M1).
        and (s.status in ('sent', 'not_configured', 'off')
          or (s.status = 'pending' and s.created_at > now() - interval '15 minutes'))
    ) then
      return jsonb_build_object('status', 'skipped', 'reason', 'already');
    end if;
    if not coalesce((
      select o.auto_email_receipts from public.organisations o where o.id = p_organisation_id
    ), false) then
      perform set_config('metalira.receipt_send', p_receipt_id::text, true);
      insert into public.invoice_sends (
        organisation_id, invoice_id, client_id, kind, contact_ids, cc_invoice_email, recipients,
        status, sent_by
      ) values (
        p_organisation_id, v_invoice, v_receipt.client_id, 'receipt', '{}'::uuid[], false, 0,
        'off', null
      );
      perform set_config('metalira.receipt_send', '', true);
      return jsonb_build_object('status', 'skipped', 'reason', 'off');
    end if;
    if coalesce(cardinality(p_contact_ids), 0) = 0 then
      return jsonb_build_object('status', 'skipped', 'reason', 'no_contact');
    end if;
  elsif exists (
    select 1 from public.invoice_sends s
    where s.organisation_id = p_organisation_id and s.receipt_id = p_receipt_id
      and s.status = 'pending' and s.created_at > now() - interval '15 minutes'
  ) then
    -- A person's "Send again" waits for a send still going (money review L5).
    raise exception 'That receipt is being sent now. Try again in a few minutes.'
      using errcode = 'MLRT6';
  end if;
  perform set_config('metalira.receipt_send', p_receipt_id::text, true);
  v_result := private.claim_billing_email(
    p_organisation_id, v_invoice, 'receipt', p_contact_ids, p_cc_invoice_email, p_actor,
    p_company_cap, p_client_cap, p_platform_cap
  );
  perform set_config('metalira.receipt_send', '', true);
  return v_result;
end;
$$;

revoke all on function private.claim_receipt_email(uuid, uuid, uuid[], boolean, uuid, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function private.claim_receipt_email(uuid, uuid, uuid[], boolean, uuid, integer, integer, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- 4. Backfill: recent receipts of companies that don't email receipts
-- ---------------------------------------------------------------------------

do $$
declare
  v record;
begin
  for v in
    select r.organisation_id, r.id, r.client_id,
      (select rl.invoice_id from public.receipt_lines rl
        where rl.organisation_id = r.organisation_id and rl.receipt_id = r.id
        order by rl.position limit 1) as invoice_id
    from public.receipts r
    join public.organisations o on o.id = r.organisation_id
    where not o.auto_email_receipts
      and r.issued_at > now() - interval '15 days'
      and exists (
        select 1 from public.receipt_lines rl
        where rl.organisation_id = r.organisation_id and rl.receipt_id = r.id
      )
      and not exists (
        select 1 from public.receipt_cancellations c
        where c.organisation_id = r.organisation_id and c.receipt_id = r.id
      )
      and not exists (
        select 1 from public.invoice_sends s
        where s.organisation_id = r.organisation_id and s.receipt_id = r.id
      )
  loop
    perform set_config('metalira.receipt_send', v.id::text, true);
    insert into public.invoice_sends (
      organisation_id, invoice_id, client_id, kind, contact_ids, cc_invoice_email, recipients,
      status, sent_by
    ) values (
      v.organisation_id, v.invoice_id, v.client_id, 'receipt', '{}'::uuid[], false, 0, 'off', null
    );
  end loop;
  perform set_config('metalira.receipt_send', '', true);
end;
$$;
