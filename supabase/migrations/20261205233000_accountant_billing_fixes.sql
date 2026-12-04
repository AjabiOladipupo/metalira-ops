-- Slice AC.1: the accountant's answers of 4 Dec 2026, billing fixes (docs/RULES_NIGERIA.md
-- "Accountant's answers (4 Dec 2026)" answers 1, 2, 3, 9 and 10; docs/PHASE_6.md "AC.1";
-- CLAUDE.md rules 1, 2, 4, 5, 6 and 9). Every function here is new or a redefinition of the
-- latest one on main (record_wht_credit_note: 20261127190000_credit_notes.sql); no migration in
-- production is edited.
--
-- 1. One WHT credit note across an invoice's part payments (answer 2). A WHT credit note now
--    either covers an invoice (`wht_credit_notes.invoice_id`) or the payments Finance names (the
--    client's remittance schedule names a tranche, as before).
--      * Invoice-wide: the note is spread over the invoice's standing payments in proportion to
--        what each settled (cash + WHT + VAT withheld) of what the invoice stands for (its total
--        less credit notes, plus what they released). The unpaid rest takes its own share, which
--        stays on the note "awaiting payment"; when more payments come in,
--        spread_wht_credit_note gives them the rest the same way. Shares are rounded with
--        private.allocate_kobo, the twin of src/lib/money.ts allocateKobo (largest remainder,
--        ties to the earlier payment by id, the rest last), so they sum to the note exactly.
--        Upper bound: the note is at most the larger of the invoice's expected WHT (net of credit
--        notes) and the WHT recorded on its standing payments.
--      * Named payments: each must be this client's, with WHT recorded, standing and not covered;
--        the note is at most the WHT recorded on them and is shared in proportion to that WHT
--        (equal to it, each share is exactly its WHT, as before).
--    This replaces MLCX8's "equal to the WHT recorded" rule (money review M2 of 6.7). Item shares
--    may be 0 kobo (a very small payment's share), so wht_credit_note_items.wht_kobo is now >= 0.
-- 2. Proof of VAT withheld at source (answer 10): vat_withholding_proofs, their items and voids,
--    mirroring the WHT credit-note tracker (insert-only, a void with a reason, an optional scan in
--    the private billing-evidence bucket at {organisation_id}/vat/{id}.{type}, opened through an
--    audited yes and a 60-second signed URL). A proof names the payments with VAT withheld it
--    covers and is at most the VAT withheld recorded on them, shared in proportion to it. A
--    reversal of a payment a standing proof covers is refused (MLCXE), as for WHT (MLCXD).
-- 3. A standard contract with VAT switched off (answer 9): contracts.vat_off_basis
--    ('exempt_supply' prints "VAT Exempt Supply"; 'other' prints the note as the reason) and
--    vat_off_note, set by set_contract_vat_off_reason (owner, super admin, Finance; Settings and
--    Clients areas; audited; only on a standard contract with VAT off). The note prints on client
--    invoices, so it refuses an account number (10 digits once spaces, dots, dashes and slashes
--    go) and the words account, acct, bank and "pay to" (security review M1, rule 10); the
--    contract's vat_reference gets the same digit rule. Invoices keep their own copy
--    (invoices.vat_off_basis, vat_off_note), set from the contract while the invoice is a draft
--    and at posting, so a posted invoice prints what it printed then; the reason is in the
--    draft's hash (src/lib/billing/drafts.ts), so a change after review makes the draft stale.
--    Turning VAT back on, or a treatment other than standard, clears the reason (trigger
--    contracts_vat_off_clear; money review L3/L4). The small-business footer of a company that isn't VAT registered is unchanged (the NTA 2025
--    test, owner default until the accountant confirms the threshold; no figure is invented).
--
-- Refusals (SQLSTATE), mapped in src/server/business/collections/credit-notes.ts and
-- vat-proofs.ts:
--   MLCX8 a payment can't take this note or proof, or the amount is over the bound
--   MLCX9 the scan isn't in storage as recorded     MLCXA kept as written (the guards)
--   MLCXE a reversal of a payment a standing VAT proof covers
--   MLIN4 a contract's VAT-off reason that can't be saved
--   42501 the wrong role; P0002 not found; 22023 an invalid input

-- ---------------------------------------------------------------------------
-- 0. allocate_kobo: src/lib/money.ts allocateKobo, in SQL
-- ---------------------------------------------------------------------------

-- Splits p_total in proportion to p_weights (none negative, not all zero), largest remainder
-- first, ties to the earlier weight; the parts sum to p_total exactly. Integer arithmetic in
-- numeric (no overflow, never fractional).
create function private.allocate_kobo(p_total bigint, p_weights bigint[])
returns bigint[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_n integer := coalesce(cardinality(p_weights), 0);
  v_sum numeric := 0;
  v_abs numeric := abs(p_total::numeric);
  v_parts bigint[] := '{}';
  v_rem numeric[] := '{}';
  v_done numeric := 0;
  v_left bigint;
  v_i integer;
begin
  if p_total is null or v_n = 0 then
    raise exception 'allocate_kobo: a total and weights are needed.' using errcode = '22023';
  end if;
  for v_i in 1 .. v_n loop
    if p_weights[v_i] is null or p_weights[v_i] < 0 then
      raise exception 'allocate_kobo: weights must not be negative.' using errcode = '22023';
    end if;
    v_sum := v_sum + p_weights[v_i];
  end loop;
  if v_sum = 0 then
    raise exception 'allocate_kobo: weights must not all be zero.' using errcode = '22023';
  end if;
  for v_i in 1 .. v_n loop
    v_parts[v_i] := div(v_abs * p_weights[v_i], v_sum)::bigint;
    v_rem[v_i] := mod(v_abs * p_weights[v_i], v_sum);
    v_done := v_done + v_parts[v_i];
  end loop;
  v_left := (v_abs - v_done)::bigint;
  for v_i in
    select g.i
    from generate_subscripts(v_rem, 1) as g(i)
    where v_rem[g.i] > 0
    order by v_rem[g.i] desc, g.i
    limit v_left
  loop
    v_parts[v_i] := v_parts[v_i] + 1;
  end loop;
  if p_total < 0 then
    select array_agg(-p order by o) into v_parts from unnest(v_parts) with ordinality as u(p, o);
  end if;
  return v_parts;
end;
$$;

revoke all on function private.allocate_kobo(bigint, bigint[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. WHT credit notes: invoice-wide, spread in proportion
-- ---------------------------------------------------------------------------

alter table public.wht_credit_notes
  add column invoice_id uuid,
  add constraint wht_credit_notes_invoice_fkey foreign key (organisation_id, invoice_id, client_id)
    references public.invoices (organisation_id, id, client_id);

create index wht_credit_notes_invoice_idx on public.wht_credit_notes (organisation_id, invoice_id)
  where invoice_id is not null;

comment on column public.wht_credit_notes.invoice_id is
  'Set when the note covers an invoice (slice AC.1, the accountant''s answer 2): spread over its payments in proportion to what each settled; the unpaid rest''s share waits on the note. Null: the note covers the payments it names.';

-- A share may round to 0 kobo on a very small payment.
alter table public.wht_credit_note_items drop constraint wht_credit_note_items_wht;
alter table public.wht_credit_note_items
  add constraint wht_credit_note_items_wht check (wht_kobo between 0 and 100000000000000);

comment on column public.wht_credit_note_items.wht_kobo is
  'The note''s share for this payment (slice AC.1): in proportion to what it settled (an invoice-wide note) or to its WHT recorded (named payments). Shares of a note never exceed its amount.';

-- Whether an allocation is covered by a WHT credit note that stands.
create function private.wht_note_covers(p_organisation_id uuid, p_allocation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.wht_credit_note_items it
    where it.organisation_id = p_organisation_id and it.allocation_id = p_allocation_id
      and not exists (
        select 1 from public.wht_credit_note_voids v
        where v.organisation_id = it.organisation_id and v.wht_credit_note_id = it.wht_credit_note_id
      )
  )
$$;

revoke all on function private.wht_note_covers(uuid, uuid) from public, anon, authenticated;

-- What an invoice stands for (its total less credit notes, plus what they released), its expected
-- WHT net of credit notes (as invoice_balances), and the WHT recorded on its standing payments.
create function private.wht_invoice_basis(p_organisation_id uuid, p_invoice_id uuid)
returns table (basis_kobo bigint, expected_wht_kobo bigint, recorded_wht_kobo bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select (i.total_kobo + coalesce(c.total, 0) + coalesce(c.released, 0))::bigint,
         (i.expected_wht_kobo + coalesce(c.wht, 0) + coalesce(c.wht_kept, 0))::bigint,
         coalesce((
           select sum(a.wht_kobo)
           from public.payment_allocations a
           where a.organisation_id = i.organisation_id and a.invoice_id = i.id
             and a.entry = 'allocation'
             and not exists (
               select 1 from public.payment_allocations r
               where r.organisation_id = a.organisation_id and r.reverses_id = a.id
             )
         ), 0)::bigint
  from public.invoices i
  left join lateral (
    select sum(cn.total_kobo) as total,
           sum(cn.wht_kept_kobo + cn.vat_kept_kobo + cn.to_credit_kobo) as released,
           sum(cn.expected_wht_kobo) as wht,
           sum(cn.wht_kept_kobo) as wht_kept
    from public.credit_notes cn
    where cn.organisation_id = i.organisation_id and cn.invoice_id = i.id
  ) c on true
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id and i.lifecycle = 'posted'
$$;

revoke all on function private.wht_invoice_basis(uuid, uuid) from public, anon, authenticated;

-- Gives an invoice-wide note's rest to its invoice's standing payments that no note covers yet:
-- weights are what each settled (by allocation id), then the invoice's unpaid rest; the rest of
-- the note (its amount less the shares already given) is split by allocate_kobo and the unpaid
-- rest's share is left on the note. Refuses when another standing note covers any of the
-- invoice's payments, or when there is no new payment. Inside the caller's lock and flag.
-- Returns the number of payments given a share.
create function private.wht_note_spread(p_organisation_id uuid, p_note_id uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_note public.wht_credit_notes%rowtype;
  v_basis bigint;
  v_settled bigint;
  v_given bigint;
  v_ids uuid[];
  v_weights bigint[];
  v_shares bigint[];
  v_i integer;
begin
  select w.* into v_note
  from public.wht_credit_notes w
  where w.organisation_id = p_organisation_id and w.id = p_note_id;
  if v_note.id is null or v_note.invoice_id is null then
    raise exception 'That WHT credit note doesn''t cover an invoice.' using errcode = 'P0002';
  end if;
  if exists (
    select 1
    from public.payment_allocations a
    join public.wht_credit_note_items it
      on it.organisation_id = a.organisation_id and it.allocation_id = a.id
      and it.wht_credit_note_id <> v_note.id
    where a.organisation_id = p_organisation_id and a.invoice_id = v_note.invoice_id
      and a.entry = 'allocation'
      and not exists (
        select 1 from public.payment_allocations r
        where r.organisation_id = a.organisation_id and r.reverses_id = a.id
      )
      and not exists (
        select 1 from public.wht_credit_note_voids v
        where v.organisation_id = it.organisation_id and v.wht_credit_note_id = it.wht_credit_note_id
      )
  ) then
    raise exception 'Another WHT credit note covers a payment on this invoice. Name the payments this one covers instead.'
      using errcode = 'MLCX8';
  end if;
  select b.basis_kobo into v_basis
  from private.wht_invoice_basis(p_organisation_id, v_note.invoice_id) b;
  -- Every standing payment's settled amount, and those this note doesn't cover yet.
  select coalesce(sum(a.amount_kobo + a.wht_kobo + a.vat_withheld_kobo), 0),
         array_agg(a.id order by a.id) filter (where not exists (
           select 1 from public.wht_credit_note_items it
           where it.organisation_id = a.organisation_id and it.allocation_id = a.id
             and it.wht_credit_note_id = v_note.id
         )),
         array_agg(a.amount_kobo + a.wht_kobo + a.vat_withheld_kobo order by a.id)
           filter (where not exists (
             select 1 from public.wht_credit_note_items it
             where it.organisation_id = a.organisation_id and it.allocation_id = a.id
               and it.wht_credit_note_id = v_note.id
           ))
  into v_settled, v_ids, v_weights
  from public.payment_allocations a
  where a.organisation_id = p_organisation_id and a.invoice_id = v_note.invoice_id
    and a.entry = 'allocation'
    and not exists (
      select 1 from public.payment_allocations r
      where r.organisation_id = a.organisation_id and r.reverses_id = a.id
    );
  if v_ids is null or cardinality(v_ids) = 0 then
    raise exception 'No payment on this invoice is waiting for this WHT credit note.'
      using errcode = 'MLCX8';
  end if;
  select coalesce(sum(it.wht_kobo), 0) into v_given
  from public.wht_credit_note_items it
  where it.organisation_id = p_organisation_id and it.wht_credit_note_id = v_note.id;
  v_shares := private.allocate_kobo(
    v_note.amount_kobo - v_given,
    v_weights || greatest(coalesce(v_basis, 0) - v_settled, 0)
  );
  for v_i in 1 .. cardinality(v_ids) loop
    insert into public.wht_credit_note_items (
      organisation_id, wht_credit_note_id, client_id, allocation_id, wht_kobo
    ) values (p_organisation_id, v_note.id, v_note.client_id, v_ids[v_i], v_shares[v_i]);
  end loop;
  return cardinality(v_ids);
end;
$$;

revoke all on function private.wht_note_spread(uuid, uuid) from public, anon, authenticated;

drop function public.record_wht_credit_note(uuid, uuid, uuid, text, date, text, uuid[], text, text, integer);
drop function private.record_wht_credit_note(uuid, uuid, uuid, text, date, text, uuid[], text, text, integer);

-- Records a client's WHT credit note, either for an invoice (p_invoice_id, spread in proportion
-- over its payments) or for the payments it names (p_allocation_ids). The scan, when given, is
-- already in the bucket at {organisation_id}/wht/{p_id}.{type} with that size. Owner or Finance.
-- Returns the id. Latest definition: 20261127190000_credit_notes.sql, every check kept except
-- MLCX8's "equal to the WHT recorded" (above).
create function private.record_wht_credit_note(
  p_organisation_id uuid,
  p_id uuid,
  p_client_id uuid,
  p_reference text,
  p_issued_on date,
  p_amount_kobo text,
  p_allocation_ids uuid[],
  p_invoice_id uuid,
  p_scan_type text,
  p_scan_sha256 text,
  p_scan_size_bytes integer
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_credit_editor(p_organisation_id);
  v_reference text := private.credit_text(p_reference, 1, 100, true);
  v_amount bigint := private.payment_kobo(to_jsonb(coalesce(p_amount_kobo, '0')));
  v_path text;
  v_count integer;
  v_wht bigint;
  v_ids uuid[];
  v_weights bigint[];
  v_shares bigint[];
  v_expected bigint;
  v_i integer;
  v_by_invoice boolean := p_invoice_id is not null;
begin
  if p_id is null or p_client_id is null or p_issued_on is null or v_amount <= 0
    or (v_by_invoice and coalesce(cardinality(p_allocation_ids), 0) <> 0)
    or (not v_by_invoice and (p_allocation_ids is null
      or cardinality(p_allocation_ids) not between 1 and 200
      or (select count(distinct a) from unnest(p_allocation_ids) a) <> cardinality(p_allocation_ids))) then
    raise exception 'Choose the client, the invoice or the payments it covers, the date and the amount.'
      using errcode = '22023';
  end if;
  if p_issued_on > private.org_today(p_organisation_id) then
    raise exception 'A credit note''s date isn''t in the future.' using errcode = '22023';
  end if;
  perform private.payment_lock(p_organisation_id);

  if v_by_invoice then
    if not exists (
      select 1 from public.invoices i
      where i.organisation_id = p_organisation_id and i.id = p_invoice_id
        and i.client_id = p_client_id and i.lifecycle = 'posted'
    ) then
      raise exception 'That invoice isn''t this client''s posted invoice.' using errcode = 'MLCX8';
    end if;
    select b.expected_wht_kobo, b.recorded_wht_kobo into v_expected, v_wht
    from private.wht_invoice_basis(p_organisation_id, p_invoice_id) b;
    -- A sane upper bound: no more than the invoice is expected to have deducted, or what the
    -- client actually deducted when that is more.
    if v_amount > greatest(coalesce(v_expected, 0), coalesce(v_wht, 0)) then
      raise exception 'The credit note is more than the WHT expected or recorded on this invoice.'
        using errcode = 'MLCX8';
    end if;
  else
    select count(*), coalesce(sum(a.wht_kobo), 0),
           array_agg(a.id order by a.id), array_agg(a.wht_kobo order by a.id)
    into v_count, v_wht, v_ids, v_weights
    from public.payment_allocations a
    where a.organisation_id = p_organisation_id and a.id = any (p_allocation_ids)
      and a.client_id = p_client_id and a.entry = 'allocation' and a.wht_kobo > 0
      and not exists (
        select 1 from public.payment_allocations r
        where r.organisation_id = a.organisation_id and r.reverses_id = a.id
      )
      and not private.wht_note_covers(a.organisation_id, a.id);
    if v_count <> cardinality(p_allocation_ids) then
      raise exception 'Each payment must be this client''s, with WHT recorded, not reversed and not covered by another WHT credit note.'
        using errcode = 'MLCX8';
    end if;
    -- Money review M1: a payment whose invoice has a standing whole-invoice note with a share
    -- still to spread takes that note's share; naming it here would count its WHT twice and
    -- block that note's spread for good.
    if exists (
      select 1 from public.wht_credit_notes w
      where w.organisation_id = p_organisation_id and w.invoice_id is not null
        and w.invoice_id in (
          select a.invoice_id from public.payment_allocations a
          where a.organisation_id = p_organisation_id and a.id = any (p_allocation_ids)
        )
        and not exists (
          select 1 from public.wht_credit_note_voids v
          where v.organisation_id = w.organisation_id and v.wht_credit_note_id = w.id
        )
        and w.amount_kobo > coalesce((
          select sum(it.wht_kobo) from public.wht_credit_note_items it
          where it.organisation_id = w.organisation_id and it.wht_credit_note_id = w.id
        ), 0)
    ) then
      raise exception 'The client''s WHT credit note for this invoice still has a share for these payments. Use "Spread over new payments" on that note instead.'
        using errcode = 'MLCX8';
    end if;
    -- The note covers at most the WHT recorded on those payments; less is a difference to
    -- follow up, shown on the tracker.
    if v_amount > v_wht then
      raise exception 'The credit note is more than the WHT recorded on the payments it covers.'
        using errcode = 'MLCX8';
    end if;
  end if;

  if p_scan_type is not null then
    if p_scan_type not in ('pdf', 'png', 'jpg') or p_scan_sha256 is null
      or p_scan_sha256 !~ '^[0-9a-f]{64}$' or p_scan_size_bytes is null
      or p_scan_size_bytes not between 1 and 2097152 then
      raise exception 'The scan isn''t in storage as recorded.' using errcode = 'MLCX9';
    end if;
    v_path := p_organisation_id::text || '/wht/' || p_id::text || '.' || p_scan_type;
    if not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'billing-evidence' and o.name = v_path
        and (o.metadata ->> 'size') is not null
        and (o.metadata ->> 'size')::bigint = p_scan_size_bytes
    ) then
      raise exception 'The scan isn''t in storage as recorded.' using errcode = 'MLCX9';
    end if;
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.credit_note_write', 'wht', true);
  insert into public.wht_credit_notes (
    id, organisation_id, client_id, invoice_id, reference, issued_on, amount_kobo, scan_path,
    scan_sha256, scan_size_bytes, scan_type, recorded_by
  ) values (
    p_id, p_organisation_id, p_client_id, p_invoice_id, v_reference, p_issued_on, v_amount, v_path,
    case when v_path is not null then p_scan_sha256 end,
    case when v_path is not null then p_scan_size_bytes end,
    case when v_path is not null then p_scan_type end, v_uid
  );
  if v_by_invoice then
    v_count := private.wht_note_spread(p_organisation_id, p_id);
  else
    v_shares := private.allocate_kobo(v_amount, v_weights);
    for v_i in 1 .. cardinality(v_ids) loop
      insert into public.wht_credit_note_items (
        organisation_id, wht_credit_note_id, client_id, allocation_id, wht_kobo
      ) values (p_organisation_id, p_id, p_client_id, v_ids[v_i], v_shares[v_i]);
    end loop;
  end if;
  perform set_config('metalira.credit_note_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, v_uid, 'billing.wht_credit_note_recorded', 'wht_credit_notes', p_id, null,
    jsonb_build_object(
      'client_id', p_client_id, 'invoice_id', p_invoice_id, 'issued_on', p_issued_on,
      'amount_kobo', v_amount::text, 'wht_recorded_kobo', v_wht::text,
      'allocations', v_count, 'scan', v_path is not null,
      'split', case when v_by_invoice then 'invoice' else 'payments' end
    )
  );
  return p_id;
end;
$$;

revoke all on function private.record_wht_credit_note(uuid, uuid, uuid, text, date, text, uuid[], uuid, text, text, integer)
  from public, anon;
grant execute on function private.record_wht_credit_note(uuid, uuid, uuid, text, date, text, uuid[], uuid, text, text, integer)
  to authenticated;

create function public.record_wht_credit_note(
  p_organisation_id uuid,
  p_id uuid,
  p_client_id uuid,
  p_reference text,
  p_issued_on date,
  p_amount_kobo text,
  p_allocation_ids uuid[] default null,
  p_invoice_id uuid default null,
  p_scan_type text default null,
  p_scan_sha256 text default null,
  p_scan_size_bytes integer default null
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_wht_credit_note(
    p_organisation_id, p_id, p_client_id, p_reference, p_issued_on, p_amount_kobo,
    p_allocation_ids, p_invoice_id, p_scan_type, p_scan_sha256, p_scan_size_bytes
  )
$$;

revoke all on function public.record_wht_credit_note(uuid, uuid, uuid, text, date, text, uuid[], uuid, text, text, integer)
  from public, anon;
grant execute on function public.record_wht_credit_note(uuid, uuid, uuid, text, date, text, uuid[], uuid, text, text, integer)
  to authenticated;

-- Gives a standing invoice-wide note's rest to the invoice's payments made since (owner or
-- Finance). Returns the number of payments given a share.
create function private.spread_wht_credit_note(p_organisation_id uuid, p_id uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_credit_editor(p_organisation_id);
  v_count integer;
begin
  perform private.payment_lock(p_organisation_id);
  if not exists (
    select 1 from public.wht_credit_notes w
    where w.organisation_id = p_organisation_id and w.id = p_id and w.invoice_id is not null
  ) then
    raise exception 'That WHT credit note wasn''t found.' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.wht_credit_note_voids v
    where v.organisation_id = p_organisation_id and v.wht_credit_note_id = p_id
  ) then
    raise exception 'That WHT credit note was voided. Reload the page.' using errcode = 'MLCXA';
  end if;
  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.credit_note_write', 'wht', true);
  v_count := private.wht_note_spread(p_organisation_id, p_id);
  perform set_config('metalira.credit_note_write', '', true);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, v_uid, 'billing.wht_credit_note_spread', 'wht_credit_notes', p_id, null,
    jsonb_build_object('allocations', v_count)
  );
  return v_count;
end;
$$;

revoke all on function private.spread_wht_credit_note(uuid, uuid) from public, anon;
grant execute on function private.spread_wht_credit_note(uuid, uuid) to authenticated;

create function public.spread_wht_credit_note(p_organisation_id uuid, p_id uuid)
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.spread_wht_credit_note(p_organisation_id, p_id)
$$;

revoke all on function public.spread_wht_credit_note(uuid, uuid) from public, anon;
grant execute on function public.spread_wht_credit_note(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Proof of VAT withheld at source
-- ---------------------------------------------------------------------------

create table public.vat_withholding_proofs (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  client_id uuid not null,
  -- What the client sent (the accountant's answer 10).
  kind text not null
    constraint vat_withholding_proofs_kind_value
      check (kind in ('schedule', 'remittance_receipt', 'taxpromax_credit_note')),
  -- The number on it, and its date.
  reference text not null
    constraint vat_withholding_proofs_reference_text check (
      char_length(reference) between 1 and 100
      and reference !~ '[\x01-\x1f\x7f-\x9f<>]'
      and reference !~ '(^|[^0-9])[0-9]{10,11}($|[^0-9])'
      and (regexp_replace(reference, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
        or reference ~ '^[0-9]{12,40}$')
    ),
  issued_on date not null,
  amount_kobo bigint not null
    constraint vat_withholding_proofs_amount check (amount_kobo between 1 and 100000000000000),
  currency text not null default 'NGN'
    constraint vat_withholding_proofs_currency check (currency = 'NGN'),
  scan_path text,
  scan_sha256 text constraint vat_withholding_proofs_scan_sha check (scan_sha256 ~ '^[0-9a-f]{64}$'),
  scan_size_bytes integer
    constraint vat_withholding_proofs_scan_size check (scan_size_bytes between 1 and 2097152),
  scan_type text constraint vat_withholding_proofs_scan_type check (scan_type in ('pdf', 'png', 'jpg')),
  recorded_by uuid not null,
  created_at timestamptz not null default now(),
  constraint vat_withholding_proofs_organisation_id_id_key unique (organisation_id, id),
  constraint vat_withholding_proofs_organisation_id_id_client_key unique (organisation_id, id, client_id),
  constraint vat_withholding_proofs_client_fkey foreign key (organisation_id, client_id)
    references public.clients (organisation_id, id),
  constraint vat_withholding_proofs_scan_shape check (
    num_nonnulls(scan_path, scan_sha256, scan_size_bytes, scan_type) in (0, 4)
    and (scan_path is null or scan_path = organisation_id::text || '/vat/' || id::text || '.' || scan_type)
  )
);

create index vat_withholding_proofs_client_idx
  on public.vat_withholding_proofs (organisation_id, client_id, issued_on);

comment on table public.vat_withholding_proofs is
  'Proof of VAT a client withheld at source (slice AC.1, the accountant''s answer 10): a VAT withholding schedule, a remittance receipt or the TaxPro-Max VAT credit note, with its number, date, amount and an optional scan in the private billing-evidence bucket. Insert-only; voided by a vat_withholding_proof_voids row.';

create table public.vat_withholding_proof_items (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  proof_id uuid not null,
  client_id uuid not null,
  allocation_id uuid not null,
  vat_kobo bigint not null
    constraint vat_withholding_proof_items_vat check (vat_kobo between 0 and 100000000000000),
  created_at timestamptz not null default now(),
  constraint vat_withholding_proof_items_organisation_id_id_key unique (organisation_id, id),
  constraint vat_withholding_proof_items_proof_fkey foreign key (organisation_id, proof_id, client_id)
    references public.vat_withholding_proofs (organisation_id, id, client_id),
  constraint vat_withholding_proof_items_allocation_fkey foreign key (organisation_id, allocation_id)
    references public.payment_allocations (organisation_id, id),
  constraint vat_withholding_proof_items_once unique (proof_id, allocation_id)
);

create index vat_withholding_proof_items_allocation_idx
  on public.vat_withholding_proof_items (organisation_id, allocation_id);

comment on table public.vat_withholding_proof_items is
  'The payments (with the VAT the client withheld) a proof of VAT withheld covers, and the proof''s share of each (slice AC.1). Insert-only.';

create table public.vat_withholding_proof_voids (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  proof_id uuid not null,
  reason text not null
    constraint vat_withholding_proof_voids_reason_text check (
      char_length(reason) between 3 and 500
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and regexp_replace(reason, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
    ),
  voided_by uuid not null,
  created_at timestamptz not null default now(),
  constraint vat_withholding_proof_voids_organisation_id_id_key unique (organisation_id, id),
  constraint vat_withholding_proof_voids_proof_key unique (proof_id),
  constraint vat_withholding_proof_voids_proof_fkey foreign key (organisation_id, proof_id)
    references public.vat_withholding_proofs (organisation_id, id)
);

comment on table public.vat_withholding_proof_voids is
  'A proof of VAT withheld recorded by mistake, voided with a reason (slice AC.1). Insert-only; the payments it covered are awaited again.';

-- Guards, audit, RLS and grants as the WHT credit notes have (6.7): written only inside the
-- functions below (the metalira.credit_note_write flag), never updated or deleted by anyone.
do $$
declare
  t text;
begin
  foreach t in array array['vat_withholding_proofs', 'vat_withholding_proof_items', 'vat_withholding_proof_voids']
  loop
    execute format(
      'create trigger %1$s_guard before insert or update or delete on public.%1$I
         for each row execute function private.credit_records_guard()', t);
    execute format(
      'create trigger %1$s_no_truncate before truncate on public.%1$I
         for each statement execute function private.credit_records_no_truncate()', t);
    execute format('alter table public.%1$I enable always trigger %1$s_guard', t);
    execute format('alter table public.%1$I enable always trigger %1$s_no_truncate', t);
    execute format(
      'create trigger %1$s_audit after insert on public.%1$I
         for each row execute function private.audit_row_change()', t);
    execute format('alter table public.%1$I enable row level security', t);
    execute format(
      'create policy %1$s_select on public.%1$I for select to authenticated
         using (organisation_id in (select private.role_org_ids(array[''owner'', ''admin'', ''finance''])))',
      t);
    execute format('revoke all on table public.%1$I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%1$I to authenticated, service_role', t);
  end loop;
end;
$$;

-- Areas (CR.4): Collections, as the WHT credit notes.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, split) values
  ('vat_withholding_proofs', '{collections,invoices}', '{collections}', null, null),
  ('vat_withholding_proof_items', '{collections,invoices}', '{collections}', null, null),
  ('vat_withholding_proof_voids', '{collections,invoices}', '{collections}', null, null);

do $$
declare
  t record;
  v_reads text;
begin
  for t in
    select * from private.area_tables
    where table_name in ('vat_withholding_proofs', 'vat_withholding_proof_items',
      'vat_withholding_proof_voids')
    order by table_name
  loop
    execute format(
      'create trigger %I after insert on public.%I referencing new table as new_rows '
      'for each statement execute function private.area_write_guard()',
      t.table_name || '_area_ins', t.table_name);
    execute format(
      'create trigger %I after update on public.%I '
      'referencing old table as old_rows new table as new_rows '
      'for each statement execute function private.area_write_guard()',
      t.table_name || '_area_upd', t.table_name);
    execute format(
      'create trigger %I after delete on public.%I referencing old table as old_rows '
      'for each statement execute function private.area_write_guard()',
      t.table_name || '_area_del', t.table_name);
    execute format('alter table public.%I enable always trigger %I',
      t.table_name, t.table_name || '_area_ins');
    execute format('alter table public.%I enable always trigger %I',
      t.table_name, t.table_name || '_area_upd');
    execute format('alter table public.%I enable always trigger %I',
      t.table_name, t.table_name || '_area_del');
    v_reads := (select string_agg(quote_literal(a), ', ') from unnest(t.read_areas) a);
    execute format(
      'create policy %I on public.%I as restrictive for select to authenticated using (%s)',
      t.table_name || '_area', t.table_name,
      format('organisation_id not in (select private.hidden_all_area_org_ids(array[%s]))', v_reads));
  end loop;
end;
$$;

-- Whether an allocation is covered by a proof of VAT withheld that stands.
create function private.vat_proof_covers(p_organisation_id uuid, p_allocation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.vat_withholding_proof_items it
    where it.organisation_id = p_organisation_id and it.allocation_id = p_allocation_id
      and not exists (
        select 1 from public.vat_withholding_proof_voids v
        where v.organisation_id = it.organisation_id and v.proof_id = it.proof_id
      )
  )
$$;

revoke all on function private.vat_proof_covers(uuid, uuid) from public, anon, authenticated;

-- Records a client's proof of VAT withheld for payments of that client with VAT withheld,
-- standing and not covered by another proof that stands. At most the VAT withheld recorded on
-- them, shared in proportion to it. The scan, when given, is already in the bucket at
-- {organisation_id}/vat/{p_id}.{type} with that size. Owner or Finance. Returns the id.
create function private.record_vat_withholding_proof(
  p_organisation_id uuid,
  p_id uuid,
  p_client_id uuid,
  p_kind text,
  p_reference text,
  p_issued_on date,
  p_amount_kobo text,
  p_allocation_ids uuid[],
  p_scan_type text,
  p_scan_sha256 text,
  p_scan_size_bytes integer
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_credit_editor(p_organisation_id);
  v_reference text := private.credit_text(p_reference, 1, 100, true);
  v_amount bigint := private.payment_kobo(to_jsonb(coalesce(p_amount_kobo, '0')));
  v_path text;
  v_count integer;
  v_vat bigint;
  v_ids uuid[];
  v_weights bigint[];
  v_shares bigint[];
  v_i integer;
begin
  if p_id is null or p_client_id is null or p_issued_on is null or v_amount <= 0
    or p_kind is null or p_kind not in ('schedule', 'remittance_receipt', 'taxpromax_credit_note')
    or p_allocation_ids is null or cardinality(p_allocation_ids) not between 1 and 200
    or (select count(distinct a) from unnest(p_allocation_ids) a) <> cardinality(p_allocation_ids) then
    raise exception 'Choose the client, what they sent, the payments it covers, the date and the amount.'
      using errcode = '22023';
  end if;
  if p_issued_on > private.org_today(p_organisation_id) then
    raise exception 'The proof''s date isn''t in the future.' using errcode = '22023';
  end if;
  perform private.payment_lock(p_organisation_id);
  select count(*), coalesce(sum(a.vat_withheld_kobo), 0),
         array_agg(a.id order by a.id), array_agg(a.vat_withheld_kobo order by a.id)
  into v_count, v_vat, v_ids, v_weights
  from public.payment_allocations a
  where a.organisation_id = p_organisation_id and a.id = any (p_allocation_ids)
    and a.client_id = p_client_id and a.entry = 'allocation' and a.vat_withheld_kobo > 0
    and not exists (
      select 1 from public.payment_allocations r
      where r.organisation_id = a.organisation_id and r.reverses_id = a.id
    )
    and not private.vat_proof_covers(a.organisation_id, a.id);
  if v_count <> cardinality(p_allocation_ids) then
    raise exception 'Each payment must be this client''s, with VAT withheld, not reversed and not covered by another proof.'
      using errcode = 'MLCX8';
  end if;
  if v_amount > v_vat then
    raise exception 'The proof is more than the VAT withheld on the payments it covers.'
      using errcode = 'MLCX8';
  end if;
  if p_scan_type is not null then
    if p_scan_type not in ('pdf', 'png', 'jpg') or p_scan_sha256 is null
      or p_scan_sha256 !~ '^[0-9a-f]{64}$' or p_scan_size_bytes is null
      or p_scan_size_bytes not between 1 and 2097152 then
      raise exception 'The scan isn''t in storage as recorded.' using errcode = 'MLCX9';
    end if;
    v_path := p_organisation_id::text || '/vat/' || p_id::text || '.' || p_scan_type;
    if not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'billing-evidence' and o.name = v_path
        and (o.metadata ->> 'size') is not null
        and (o.metadata ->> 'size')::bigint = p_scan_size_bytes
    ) then
      raise exception 'The scan isn''t in storage as recorded.' using errcode = 'MLCX9';
    end if;
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.credit_note_write', 'vat_proof', true);
  insert into public.vat_withholding_proofs (
    id, organisation_id, client_id, kind, reference, issued_on, amount_kobo, scan_path,
    scan_sha256, scan_size_bytes, scan_type, recorded_by
  ) values (
    p_id, p_organisation_id, p_client_id, p_kind, v_reference, p_issued_on, v_amount, v_path,
    case when v_path is not null then p_scan_sha256 end,
    case when v_path is not null then p_scan_size_bytes end,
    case when v_path is not null then p_scan_type end, v_uid
  );
  v_shares := private.allocate_kobo(v_amount, v_weights);
  for v_i in 1 .. cardinality(v_ids) loop
    insert into public.vat_withholding_proof_items (
      organisation_id, proof_id, client_id, allocation_id, vat_kobo
    ) values (p_organisation_id, p_id, p_client_id, v_ids[v_i], v_shares[v_i]);
  end loop;
  perform set_config('metalira.credit_note_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, v_uid, 'billing.vat_proof_recorded', 'vat_withholding_proofs', p_id, null,
    jsonb_build_object(
      'client_id', p_client_id, 'kind', p_kind, 'issued_on', p_issued_on,
      'amount_kobo', v_amount::text, 'vat_withheld_kobo', v_vat::text,
      'allocations', v_count, 'scan', v_path is not null
    )
  );
  return p_id;
end;
$$;

revoke all on function private.record_vat_withholding_proof(uuid, uuid, uuid, text, text, date, text, uuid[], text, text, integer)
  from public, anon;
grant execute on function private.record_vat_withholding_proof(uuid, uuid, uuid, text, text, date, text, uuid[], text, text, integer)
  to authenticated;

create function public.record_vat_withholding_proof(
  p_organisation_id uuid,
  p_id uuid,
  p_client_id uuid,
  p_kind text,
  p_reference text,
  p_issued_on date,
  p_amount_kobo text,
  p_allocation_ids uuid[],
  p_scan_type text default null,
  p_scan_sha256 text default null,
  p_scan_size_bytes integer default null
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_vat_withholding_proof(
    p_organisation_id, p_id, p_client_id, p_kind, p_reference, p_issued_on, p_amount_kobo,
    p_allocation_ids, p_scan_type, p_scan_sha256, p_scan_size_bytes
  )
$$;

revoke all on function public.record_vat_withholding_proof(uuid, uuid, uuid, text, text, date, text, uuid[], text, text, integer)
  from public, anon;
grant execute on function public.record_vat_withholding_proof(uuid, uuid, uuid, text, text, date, text, uuid[], text, text, integer)
  to authenticated;

-- Voids a proof recorded by mistake, with a reason: its payments are awaited again.
create function private.void_vat_withholding_proof(p_organisation_id uuid, p_id uuid, p_reason text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_credit_editor(p_organisation_id);
  v_reason text := private.credit_text(p_reason, 3, 500, true);
  v_id uuid := gen_random_uuid();
begin
  perform private.payment_lock(p_organisation_id);
  if not exists (
    select 1 from public.vat_withholding_proofs w
    where w.organisation_id = p_organisation_id and w.id = p_id
  ) then
    raise exception 'That proof wasn''t found.' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.vat_withholding_proof_voids v
    where v.organisation_id = p_organisation_id and v.proof_id = p_id
  ) then
    raise exception 'That proof was already voided. Reload the page.' using errcode = 'MLCXA';
  end if;
  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.credit_note_write', 'vat_proof_void', true);
  insert into public.vat_withholding_proof_voids (id, organisation_id, proof_id, reason, voided_by)
  values (v_id, p_organisation_id, p_id, v_reason, v_uid);
  perform set_config('metalira.credit_note_write', '', true);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    p_organisation_id, v_uid, 'billing.vat_proof_voided', 'vat_withholding_proofs', p_id, null,
    jsonb_build_object('void_id', v_id), v_reason
  );
  return v_id;
end;
$$;

revoke all on function private.void_vat_withholding_proof(uuid, uuid, text) from public, anon;
grant execute on function private.void_vat_withholding_proof(uuid, uuid, text) to authenticated;

create function public.void_vat_withholding_proof(p_organisation_id uuid, p_id uuid, p_reason text)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.void_vat_withholding_proof(p_organisation_id, p_id, p_reason)
$$;

revoke all on function public.void_vat_withholding_proof(uuid, uuid, text) from public, anon;
grant execute on function public.void_vat_withholding_proof(uuid, uuid, text) to authenticated;

-- Yes or no to opening a proof's scan (owner, Finance), audited, before the server signs a
-- 60-second URL. Returns the path (for the server to sign) and its type.
create function private.open_vat_withholding_proof_scan(p_organisation_id uuid, p_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_credit_editor(p_organisation_id);
  v_row public.vat_withholding_proofs%rowtype;
begin
  select w.* into v_row
  from public.vat_withholding_proofs w
  where w.organisation_id = p_organisation_id and w.id = p_id;
  if v_row.id is null or v_row.scan_path is null then
    raise exception 'That scan wasn''t found.' using errcode = 'P0002';
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, v_uid, 'billing.vat_proof_scan_opened', 'vat_withholding_proofs', p_id,
    null, null
  );
  return jsonb_build_object('storage_path', v_row.scan_path, 'scan_type', v_row.scan_type);
end;
$$;

revoke all on function private.open_vat_withholding_proof_scan(uuid, uuid) from public, anon;
grant execute on function private.open_vat_withholding_proof_scan(uuid, uuid) to authenticated;

create function public.open_vat_withholding_proof_scan(p_organisation_id uuid, p_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.open_vat_withholding_proof_scan(p_organisation_id, p_id)
$$;

revoke all on function public.open_vat_withholding_proof_scan(uuid, uuid) from public, anon;
grant execute on function public.open_vat_withholding_proof_scan(uuid, uuid) to authenticated;

-- BEFORE INSERT on payment_allocations (ENABLE ALWAYS), whichever function writes: a reversal of
-- an allocation a standing proof of VAT withheld covers is refused, as for WHT (MLCXD).
create function private.payment_allocations_vat_proof_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.entry <> 'reversal' or new.reverses_id is null then
    return new;
  end if;
  -- Money review L2: a proof's 0 share covers nothing, so it never blocks a reversal.
  if exists (
    select 1 from public.vat_withholding_proof_items it
    where it.organisation_id = new.organisation_id and it.allocation_id = new.reverses_id
      and it.vat_kobo > 0
      and not exists (
        select 1 from public.vat_withholding_proof_voids v
        where v.organisation_id = it.organisation_id and v.proof_id = it.proof_id
      )
  ) then
    raise exception 'The client''s proof of VAT withheld covers this allocation. Void that proof first, then reverse the allocation.'
      using errcode = 'MLCXE';
  end if;
  return new;
end;
$$;

revoke all on function private.payment_allocations_vat_proof_check() from public, anon, authenticated;

create trigger payment_allocations_vat_proof_check before insert on public.payment_allocations
  for each row execute function private.payment_allocations_vat_proof_check();
alter table public.payment_allocations enable always trigger payment_allocations_vat_proof_check;

-- ---------------------------------------------------------------------------
-- 3. A standard contract with VAT switched off: why
-- ---------------------------------------------------------------------------

-- Security review M1(a): the contract's VAT exemption or zero-rating reference prints on client
-- invoices too, so it refuses an account number (10 digits once spaces, dots, dashes and slashes
-- go). NOT VALID: rows written before keep their text (production wasn't checked from here); every
-- new or changed reference is checked.
alter table public.contracts
  add constraint contracts_vat_reference_no_account
    check (regexp_replace(vat_reference, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}') not valid;

alter table public.contracts
  add column vat_off_basis text
    constraint contracts_vat_off_basis_value check (vat_off_basis in ('exempt_supply', 'other')),
  add column vat_off_note text
    constraint contracts_vat_off_note_text check (
      vat_off_note = btrim(vat_off_note)
      and char_length(vat_off_note) between 3 and 200
      and vat_off_note !~ '[\x01-\x1f\x7f-\x9f<>]'
      and vat_off_note !~* '(://|www\.)'
      -- Security review M1 (rule 10): it prints on client invoices, so no account number and no
      -- payment instruction.
      and regexp_replace(vat_off_note, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
      and vat_off_note !~* '(account|acct|bank|pay[[:space:]]+to)'
    ),
  add constraint contracts_vat_off_shape check (
    (vat_off_basis is not null or vat_off_note is null)
    and (vat_off_basis is distinct from 'other' or vat_off_note is not null)
  );

comment on column public.contracts.vat_off_basis is
  'Why a standard contract of a VAT-registered company charges no VAT (vat_applies off; slice AC.1, the accountant''s answer 9): exempt_supply prints "VAT Exempt Supply", other prints vat_off_note. Null prints nothing (the draft still warns). Set only by set_contract_vat_off_reason.';
comment on column public.contracts.vat_off_note is
  'The reason printed for vat_off_basis other (3 to 200 characters), or an optional note after "VAT Exempt Supply".';

alter table public.invoices
  add column vat_off_basis text
    constraint invoices_vat_off_basis_value check (vat_off_basis in ('exempt_supply', 'other')),
  add column vat_off_note text
    constraint invoices_vat_off_note_text check (
      vat_off_note = btrim(vat_off_note)
      and char_length(vat_off_note) between 3 and 200
      and vat_off_note !~ '[\x01-\x1f\x7f-\x9f<>]'
    ),
  add constraint invoices_vat_off_shape check (
    (vat_off_basis is null or vat_treatment = 'not_charged')
    and (vat_off_basis is not null or vat_off_note is null)
    and (vat_off_basis is distinct from 'other' or vat_off_note is not null)
  );

comment on column public.invoices.vat_off_basis is
  'The contract''s vat_off_basis copied while the invoice is a draft and at posting (slice AC.1), for a not_charged invoice only. A posted invoice keeps what it printed.';

-- BEFORE INSERT OR UPDATE on invoices, after invoices_guard (which refuses any change to a posted
-- or discarded invoice first): a draft, and a draft being posted, take the contract's reason for
-- not charging VAT when the invoice's treatment is not_charged; any other treatment takes none.
create function private.invoices_vat_off_copy()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.lifecycle = 'discarded' then
    return new;
  end if;
  if new.vat_treatment = 'not_charged' then
    select c.vat_off_basis, c.vat_off_note into new.vat_off_basis, new.vat_off_note
    from public.contracts c
    where c.organisation_id = new.organisation_id and c.id = new.contract_id;
  else
    new.vat_off_basis := null;
    new.vat_off_note := null;
  end if;
  return new;
end;
$$;

revoke all on function private.invoices_vat_off_copy() from public, anon, authenticated;

create trigger invoices_vat_off_copy before insert or update on public.invoices
  for each row execute function private.invoices_vat_off_copy();
alter table public.invoices enable always trigger invoices_vat_off_copy;

-- Sets (or, with p_basis null or empty, clears) why a contract charges no VAT. Owner, admin or Finance,
-- as the contract's VAT treatment; refused on an ended contract; audited with a reason.
create function private.set_contract_vat_off_reason(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_basis text,
  p_note text,
  p_reason text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_basis text := nullif(btrim(coalesce(p_basis, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_reason text := private.tax_clean_text(p_reason, 500);
  v_row public.contracts%rowtype;
begin
  -- Security review M1(c): owner, super admin and Finance only (admin dropped).
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance']) then
    raise exception 'Your role can''t change a contract''s VAT settings.' using errcode = '42501';
  end if;
  -- Security review L1: set from the contract page (Clients) and part of the VAT settings
  -- (Settings); both must show, so the contracts write guard (Clients) never refuses later.
  perform private.assert_area_visible(p_organisation_id, 'settings');
  perform private.assert_area_visible(p_organisation_id, 'clients');
  if v_basis is not null and v_basis not in ('exempt_supply', 'other') then
    raise exception 'Choose exempt supply or another reason.' using errcode = 'MLIN4';
  end if;
  if v_note is not null then
    v_note := private.tax_clean_text(v_note, 200);
    if v_note is null or char_length(v_note) < 3 then
      raise exception 'Write the reason in 3 to 200 characters, with no web addresses.'
        using errcode = 'MLIN4';
    end if;
    -- Security review M1: the note prints on client invoices; never bank details.
    if regexp_replace(v_note, '[[:space:].\-/]', '', 'g') ~ '[0-9]{10}'
      or v_note ~* '(account|acct|bank|pay[[:space:]]+to)' then
      raise exception 'The reason can''t hold bank details or an account number.'
        using errcode = 'MLIN4';
    end if;
  end if;
  if v_basis = 'other' and v_note is null then
    raise exception 'Write the reason the invoice prints, in 3 to 200 characters.'
      using errcode = 'MLIN4';
  end if;
  if v_basis is null then
    v_note := null;
  end if;
  if v_reason is null then
    raise exception 'Give a reason of up to 500 characters, with no web addresses.'
      using errcode = '22023';
  end if;
  select c.* into v_row
  from public.contracts c
  where c.id = p_contract_id and c.organisation_id = p_organisation_id
  for update;
  if v_row.id is null then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  if v_row.status = 'ended' then
    raise exception 'This contract has ended; its VAT settings are kept.' using errcode = 'MLIN4';
  end if;
  -- Security review M1(b): only a standard contract with VAT switched off has a reason to print.
  if v_basis is not null and (v_row.vat_treatment <> 'standard' or v_row.vat_applies) then
    raise exception 'Only a standard contract with VAT switched off records why VAT isn''t charged.'
      using errcode = 'MLIN4';
  end if;
  if (v_row.vat_off_basis, v_row.vat_off_note) is not distinct from (v_basis, v_note) then
    return;
  end if;
  update public.contracts c
  set vat_off_basis = v_basis, vat_off_note = v_note
  where c.id = v_row.id;
  perform private.log_audit_impl(
    p_organisation_id, 'billing.contract_vat_off_reason_set', 'contracts', v_row.id,
    jsonb_build_object('vat_off_basis', v_row.vat_off_basis, 'vat_off_note', v_row.vat_off_note),
    jsonb_build_object('vat_off_basis', v_basis, 'vat_off_note', v_note),
    v_reason
  );
end;
$$;

revoke all on function private.set_contract_vat_off_reason(uuid, uuid, text, text, text) from public, anon;
grant execute on function private.set_contract_vat_off_reason(uuid, uuid, text, text, text) to authenticated;

create function public.set_contract_vat_off_reason(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_basis text,
  p_note text,
  p_reason text
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_contract_vat_off_reason(p_organisation_id, p_contract_id, p_basis, p_note, p_reason)
$$;

revoke all on function public.set_contract_vat_off_reason(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.set_contract_vat_off_reason(uuid, uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Review fixes (4 Dec 2026)
-- ---------------------------------------------------------------------------

-- Money review L2: a WHT credit note's 0 share covers nothing, so it never blocks a reversal.
-- Latest definition: 20261203100000_phase_6_fixups.sql, unchanged but for wht_kobo > 0.
create or replace function private.payment_allocations_wht_note_check()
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
      and i.wht_kobo > 0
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

-- Money review L3/L4: the reason for not charging VAT belongs to a standard contract with VAT off.
-- Turning VAT back on, or moving to exempt or zero-rated, clears it in the same update (the
-- contract's own audit row shows the VAT change; the reason is gone with it).
create function private.contracts_vat_off_clear()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.vat_off_basis is not null and (new.vat_applies or new.vat_treatment <> 'standard') then
    new.vat_off_basis := null;
    new.vat_off_note := null;
  end if;
  return new;
end;
$$;

revoke all on function private.contracts_vat_off_clear() from public, anon, authenticated;

create trigger contracts_vat_off_clear before update of vat_applies, vat_treatment on public.contracts
  for each row execute function private.contracts_vat_off_clear();
alter table public.contracts enable always trigger contracts_vat_off_clear;
