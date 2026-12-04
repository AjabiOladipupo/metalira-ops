-- Follow-ups to 20261205170000_receipt_email_off.sql (migration review L2, 4 Dec 2026).
--
-- That migration's backfill recorded 'off' only for receipts with no send row at all. A receipt
-- whose only sends are a person's failed or capped "Send again" (status failed or refused_cap)
-- has no 'off' row either, so once the company switched receipt emails on, the daily job would
-- email it. The daily job now records 'off' itself for such a receipt while emailing is off
-- (src/server/business/collections/receipts.ts, retryReceipts); this backfills the ones from
-- before.
--
-- private.backfill_receipts_off(p_days): for companies that don't email receipts now, each
-- standing receipt issued in the last p_days days that pays an invoice and has no send that is
-- done for the daily job (sent, not_configured, off, or pending of any age, as retryReceipts
-- reads it) gets one 'off' row, written as claim_receipt_email writes it. Returns how many.
-- Database owner only (migrations and the database tests); nobody signed in and not the secret
-- key. 20261205170000 is not edited.

create function private.backfill_receipts_off(p_days integer)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v record;
  v_count integer := 0;
begin
  if p_days is null or p_days < 1 or p_days > 60 then
    raise exception 'Backfill between 1 and 60 days.' using errcode = '22023';
  end if;
  for v in
    select r.organisation_id, r.id, r.client_id,
      (select rl.invoice_id from public.receipt_lines rl
        where rl.organisation_id = r.organisation_id and rl.receipt_id = r.id
        order by rl.position limit 1) as invoice_id
    from public.receipts r
    join public.organisations o on o.id = r.organisation_id
    where not o.auto_email_receipts
      and r.issued_at > now() - make_interval(days => p_days)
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
          and s.status in ('sent', 'not_configured', 'off', 'pending')
      )
    order by r.organisation_id, r.id
  loop
    -- One receipt at a time, as claim_receipt_email takes it.
    perform pg_advisory_xact_lock(hashtextextended('receipt_send:' || v.id::text, 0));
    perform set_config('metalira.receipt_send', v.id::text, true);
    insert into public.invoice_sends (
      organisation_id, invoice_id, client_id, kind, contact_ids, cc_invoice_email, recipients,
      status, sent_by
    ) values (
      v.organisation_id, v.invoice_id, v.client_id, 'receipt', '{}'::uuid[], false, 0, 'off', null
    );
    v_count := v_count + 1;
  end loop;
  perform set_config('metalira.receipt_send', '', true);
  return v_count;
end;
$$;

revoke all on function private.backfill_receipts_off(integer)
  from public, anon, authenticated, service_role;

select private.backfill_receipts_off(15);
