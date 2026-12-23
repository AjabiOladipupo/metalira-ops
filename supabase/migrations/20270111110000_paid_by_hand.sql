-- Slice 13.8: mark an invoice paid by hand (docs/PHASE_13.md 13.8; owner, 21 and 23 Dec 2026).
--
-- A client's payment can be recorded before the bank statement shows it. It is a payment like any other
-- (public.payments, source 'hand'), so its allocations settle the invoice, and balances, ageing,
-- reminders and deposits follow. Metalira still never holds or moves money (CLAUDE.md rule 6).
--
-- 1. payments.source: 'statement' (every row so far) or 'hand'. A hand entry has a method (transfer,
--    cheque, cash) and no statement line or account of its own.
-- 2. hand_payment_events, insert-only: what happened to an entry since. linked (the bank line that is
--    the same money), unlinked, different (a person said a bank line is another payment), checked (someone
--    checked the cash), reversed. An entry is "seen" while a link stands.
-- 3. Never counted twice. private.hand_in_the_way(line, client) lists the entries a bank credit could be
--    the same money as: not seen, the same client or the same amount, near in date, and nobody said it is
--    different. While there is one, the exact rule returns nothing (private.payment_exact_invoice) and no
--    writer can turn the line into a payment (trigger payments_hand_check) or a deposit invoice (trigger
--    invoices_hand_check). A line is a payment of its own or a link, never both (the lines guard).
--    With no hand entries the list is empty and nothing changes.
-- 4. Receipts: cash at once ("Received in cash"); a transfer or cheque only when a link shows it, with the
--    bank's date. A reversed entry cancels its receipt (rule 5).
-- 5. An unseen entry's money moves only as a whole: reversed with a reason, never re-allocated in part,
--    and one nobody has seen, or cash nobody checked, never becomes client credit through a credit note.
--
-- Everyone who may confirm payments may do this (owner, super admin, Finance; Money in shown); an owner
-- alone may do all of it. Never from a Lira card.
--
-- Refusals: MLHE0 Lira, MLHE1 the credit may be the same money as an entry, MLHE2 a waiting credit has the
-- same amount as the entry being made, MLHE3 the date, MLHE4 the invoice changed since the person looked,
-- MLHE5 the entry isn't open for that, MLHE6 the amounts differ, MLHE7 can't be unlinked, MLHE8 an entry
-- is reversed whole, MLHE9 a credit note on money not seen yet, MLHEA the cash check, MLHEB kept as written, MLHEC client credit rests on
-- the checked cash being reversed, MLHED the credit seems to be another client's.

set local lock_timeout = '5s';

-- Changes a function by one named piece of text, from the definition in force.
create function private.patch_once(p_function regprocedure, p_line text, p_new text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_def) - length(replace(v_def, p_line, ''))) / length(p_line) <> 1 then
    raise exception '%: expected this exactly once: %', p_function, p_line;
  end if;
  execute replace(v_def, p_line, p_new);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. payments: a kind, and a method for a hand entry
-- ---------------------------------------------------------------------------------------------

-- A constant default: the rows are not rewritten.
alter table public.payments
  add column source text not null default 'statement',
  add column method text;
alter table public.payments alter column statement_line_id drop not null;
alter table public.payments alter column organisation_bank_account_id drop not null;
alter table public.payments
  add constraint payments_source_shape check (
    case source
      when 'statement' then statement_line_id is not null
        and organisation_bank_account_id is not null and method is null
      when 'hand' then statement_line_id is null and organisation_bank_account_id is null
        and method is not null and method in ('transfer', 'cheque', 'cash')
        and confirmation = 'person'
      else false
    end
  ) not valid;
alter table public.payments validate constraint payments_source_shape;

create index payments_hand_idx on public.payments (organisation_id, client_id) where source = 'hand';

comment on column public.payments.source is
  'statement: made from a bank statement credit. hand (slice 13.8): entered by a person before the statement shows it; hand_payment_events says whether it was seen, checked or reversed since.';
comment on column public.payments.method is
  'How a hand entry was paid: transfer, cheque or cash. Null for a statement credit.';
comment on table public.payments is
  'Client payments: one per confirmed bank statement credit (slice 6.5, statement_line_id unique) or per entry made by hand (slice 13.8), for one client. auto = the server''s exact match (rule version, no actor); person = owner or Finance. Insert-only. Read it through payment_facts to tell money seen on a statement from money entered by hand.';

-- ---------------------------------------------------------------------------------------------
-- 2. hand_payment_events
-- ---------------------------------------------------------------------------------------------

create table public.hand_payment_events (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  payment_id uuid not null,
  kind text not null constraint hand_payment_events_kind_value check (
    kind in ('linked', 'unlinked', 'different', 'checked', 'reversed')
  ),
  -- For reversed: the credit whose own figures replaced the entry; null when a person took it back.
  statement_line_id uuid,
  -- The bank's own date and the account, copied from the line when linked (an admin reads payments but
  -- not statement lines).
  bank_value_date date,
  organisation_bank_account_id uuid,
  -- For different: the payment already on record that a person said is another one (else the credit).
  other_payment_id uuid,
  -- The link an unlinked row ends.
  undoes uuid,
  reason text constraint hand_payment_events_reason_text check (
    char_length(reason) between 1 and 500
    and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
    and regexp_replace(reason, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
  ),
  actor_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint hand_payment_events_organisation_id_id_key unique (organisation_id, id),
  constraint hand_payment_events_undone_once unique (undoes),
  constraint hand_payment_events_payment_fkey foreign key (organisation_id, payment_id)
    references public.payments (organisation_id, id),
  constraint hand_payment_events_other_fkey foreign key (organisation_id, other_payment_id)
    references public.payments (organisation_id, id),
  constraint hand_payment_events_line_fkey foreign key (organisation_id, statement_line_id)
    references public.bank_statement_lines (organisation_id, id),
  constraint hand_payment_events_account_fkey foreign key (organisation_id, organisation_bank_account_id)
    references public.organisation_bank_accounts (organisation_id, id),
  constraint hand_payment_events_undoes_fkey foreign key (organisation_id, undoes)
    references public.hand_payment_events (organisation_id, id),
  constraint hand_payment_events_shape check (
    case kind
      when 'different' then num_nonnulls(statement_line_id, other_payment_id) = 1
      when 'reversed' then other_payment_id is null
      else other_payment_id is null and (statement_line_id is not null) = (kind in ('linked', 'unlinked'))
    end
    and (bank_value_date is not null) = (kind = 'linked')
    and (organisation_bank_account_id is not null) = (kind = 'linked')
    and (undoes is not null) = (kind = 'unlinked')
    and (kind not in ('unlinked', 'reversed') or reason is not null)
  )
);

create index hand_payment_events_payment_idx
  on public.hand_payment_events (organisation_id, payment_id);
create index hand_payment_events_line_idx
  on public.hand_payment_events (organisation_id, statement_line_id) where statement_line_id is not null;
create unique index hand_payment_events_once
  on public.hand_payment_events (payment_id, kind) where kind in ('checked', 'reversed');

comment on table public.hand_payment_events is
  'What happened to a payment entered by hand (slice 13.8): linked to a bank statement credit, unlinked, told apart from one (different), its cash checked, or reversed. Insert-only; written only by the hand payment functions.';

create function private.hand_payment_events_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' or coalesce(current_setting('metalira.hand_write', true), '') <> 'on' then
    raise exception 'What happened to a payment entered by hand is kept as written.' using errcode = 'MLHEB';
  end if;
  new.created_at := clock_timestamp();
  return new;
end;
$$;
revoke all on function private.hand_payment_events_guard() from public, anon, authenticated;

create trigger hand_payment_events_guard before insert or update on public.hand_payment_events
  for each row execute function private.hand_payment_events_guard();
create trigger hand_payment_events_keep before delete on public.hand_payment_events
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.hand_payment_events_guard();
create trigger hand_payment_events_no_truncate before truncate on public.hand_payment_events
  for each statement execute function private.append_only_no_truncate();
create trigger hand_payment_events_section_new before insert on public.hand_payment_events
  for each row execute function private.section_new_row_guard('billing');
create trigger hand_payment_events_audit after insert on public.hand_payment_events
  for each row execute function private.audit_row_change();
alter table public.hand_payment_events enable always trigger hand_payment_events_guard;
alter table public.hand_payment_events enable always trigger hand_payment_events_keep;
alter table public.hand_payment_events enable always trigger hand_payment_events_no_truncate;
alter table public.hand_payment_events enable always trigger hand_payment_events_section_new;

alter table public.hand_payment_events enable row level security;
create policy hand_payment_events_select on public.hand_payment_events for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance'])));
create policy hand_payment_events_area on public.hand_payment_events as restrictive
  for select to authenticated
  using (organisation_id not in (
    select private.hidden_all_area_org_ids(array['collections', 'invoices', 'revenue'])
  ));
create policy hand_payment_events_section on public.hand_payment_events as restrictive
  for select to authenticated
  using (organisation_id not in (select private.section_off_org_ids(array['billing'])));
revoke all on table public.hand_payment_events from anon, authenticated, service_role;
grant select on table public.hand_payment_events to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('hand_payment_events', '{collections,invoices,revenue}', '{collections}', null, false, null);
insert into private.section_tables (table_name, sections) values ('hand_payment_events', '{billing}');

create trigger hand_payment_events_area_ins after insert on public.hand_payment_events
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger hand_payment_events_area_upd after update on public.hand_payment_events
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger hand_payment_events_area_del after delete on public.hand_payment_events
  referencing old table as old_rows
  for each statement when (not private.deleting_company())
  execute function private.area_write_guard();
alter table public.hand_payment_events enable always trigger hand_payment_events_area_ins;
alter table public.hand_payment_events enable always trigger hand_payment_events_area_upd;
alter table public.hand_payment_events enable always trigger hand_payment_events_area_del;

-- ---------------------------------------------------------------------------------------------
-- 3. Reading payments: what the bank showed, and what was only entered
-- ---------------------------------------------------------------------------------------------

-- Every payment with its kind worked out (security invoker, so payments' and events' own policies
-- apply). value_date is the bank's date once a statement showed it, else the date typed; paid_on is
-- always the date recorded with the payment. seen: on a bank statement. A reader that adds up money in
-- says which it counts.
create view public.payment_facts with (security_invoker = true) as
select p.id,
       p.organisation_id,
       p.client_id,
       coalesce(p.statement_line_id, l.statement_line_id) as statement_line_id,
       p.source,
       p.method,
       p.amount_kobo,
       p.currency,
       p.value_date as paid_on,
       coalesce(l.bank_value_date, p.value_date) as value_date,
       p.confirmation,
       p.rule_version,
       p.confirmed_by,
       p.reason,
       p.created_at,
       (p.source = 'statement' or l.id is not null) as seen,
       r.id is not null as reversed,
       k.id is not null as cash_checked,
       l.reason as link_note
from public.payments p
left join lateral (
  select e.id, e.statement_line_id, e.bank_value_date, e.reason
  from public.hand_payment_events e
  where p.source = 'hand' and e.organisation_id = p.organisation_id and e.payment_id = p.id
    and e.kind = 'linked'
    and not exists (select 1 from public.hand_payment_events u where u.undoes = e.id)
  limit 1
) l on true
left join public.hand_payment_events r
  on p.source = 'hand' and r.organisation_id = p.organisation_id and r.payment_id = p.id and r.kind = 'reversed'
left join public.hand_payment_events k
  on p.source = 'hand' and k.organisation_id = p.organisation_id and k.payment_id = p.id and k.kind = 'checked';

revoke all on table public.payment_facts from public, anon, authenticated, service_role;
grant select on table public.payment_facts to authenticated, service_role;
comment on view public.payment_facts is
  'Payments with their kind (slice 13.8): seen on a bank statement or not, reversed, cash checked, and the date that counts (the bank''s once seen). Security invoker.';

-- The entry's standing link, or null.
create function private.hand_link(p_organisation_id uuid, p_payment_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select e.id from public.hand_payment_events e
  where e.organisation_id = p_organisation_id and e.payment_id = p_payment_id and e.kind = 'linked'
    and not exists (select 1 from public.hand_payment_events u where u.undoes = e.id)
  limit 1
$$;

-- Entered by hand and not on a statement now (reversed ones too).
create function private.hand_unseen(p_organisation_id uuid, p_payment_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.payments p
    where p.organisation_id = p_organisation_id and p.id = p_payment_id and p.source = 'hand'
  ) and private.hand_link(p_organisation_id, p_payment_id) is null
$$;

-- Unseen and standing: what may still be linked, checked or reversed.
create function private.hand_open(p_organisation_id uuid, p_payment_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.hand_unseen(p_organisation_id, p_payment_id) and not exists (
    select 1 from public.hand_payment_events e
    where e.organisation_id = p_organisation_id and e.payment_id = p_payment_id and e.kind = 'reversed'
  )
$$;

-- Whether a credit of that day could be the money of an entry: from 60 days before the date typed (the
-- furthest back one may be dated), with no end. Only cash of another amount ends, after 45 days: a client
-- who once paid cash isn't asked about every later transfer, and the confirm step names that cash.
create function private.hand_near(p_method text, p_paid_on date, p_value_date date, p_same_amount boolean)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_value_date >= p_paid_on - 60 and (
    p_same_amount or p_method <> 'cash' or p_value_date <= p_paid_on + 45
  )
$$;

-- Whether a person said a credit and an entry are different payments, and nobody linked them since.
create function private.hand_apart(p_payment_id uuid, p_line_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select e.kind = 'different' from public.hand_payment_events e
    where e.payment_id = p_payment_id and e.statement_line_id = p_line_id
      and e.kind in ('different', 'linked')
    order by e.created_at desc
    limit 1
  ), false)
$$;

-- The open entries a bank credit could be the same money as, for a client (null: only by amount).
create function private.hand_in_the_way(p_organisation_id uuid, p_line_id uuid, p_client_id uuid)
returns table (payment_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id
  from public.payments p
  join public.bank_statement_lines l
    on l.organisation_id = p.organisation_id and l.id = p_line_id
  where p.organisation_id = p_organisation_id and p.source = 'hand'
    and (p.client_id = p_client_id or p.amount_kobo = l.amount_kobo)
    and private.hand_near(p.method, p.value_date, l.value_date, p.amount_kobo = l.amount_kobo)
    and private.hand_open(p.organisation_id, p.id)
    and not private.hand_apart(p.id, l.id)
$$;

revoke all on function private.hand_apart(uuid, uuid) from public, anon, authenticated;
revoke all on function private.hand_link(uuid, uuid) from public, anon, authenticated;
revoke all on function private.hand_unseen(uuid, uuid) from public, anon, authenticated;
revoke all on function private.hand_open(uuid, uuid) from public, anon, authenticated;
revoke all on function private.hand_near(text, date, date, boolean) from public, anon, authenticated;
revoke all on function private.hand_in_the_way(uuid, uuid, uuid) from public, anon, authenticated;

-- What each posted invoice was paid by hand and no statement showed yet: transfers and cheques, and cash,
-- apart. For the people who read balances (as invoice_balance_rows), an operations manager included.
create function private.invoice_hand_paid(p_organisation_id uuid)
returns table (invoice_id uuid, transfer_kobo bigint, cash_kobo bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select pa.invoice_id,
         coalesce(sum(pa.amount_kobo) filter (where p.method <> 'cash'), 0)::bigint,
         coalesce(sum(pa.amount_kobo) filter (where p.method = 'cash'), 0)::bigint
  from public.payments p
  join public.payment_allocations pa
    on pa.organisation_id = p.organisation_id and pa.payment_id = p.id
  where p.organisation_id = p_organisation_id and p.source = 'hand'
    and private.hand_open(p.organisation_id, p.id)
    and private.has_role(p_organisation_id, array['owner', 'admin', 'finance', 'ops_manager'])
    and p_organisation_id not in (
      select private.hidden_all_area_org_ids(array['collections', 'invoices', 'revenue'])
    )
    and not private.section_off(p_organisation_id, 'billing')
  group by pa.invoice_id
  having sum(pa.amount_kobo) > 0
$$;
create function public.invoice_hand_paid(p_organisation_id uuid)
returns table (invoice_id uuid, transfer_kobo bigint, cash_kobo bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.invoice_hand_paid(p_organisation_id)
$$;
revoke all on function private.invoice_hand_paid(uuid) from public, anon, authenticated;
revoke all on function public.invoice_hand_paid(uuid) from public, anon, authenticated;
grant execute on function private.invoice_hand_paid(uuid) to authenticated;
grant execute on function public.invoice_hand_paid(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Never counted twice: the stops, whoever writes
-- ---------------------------------------------------------------------------------------------

create function private.payments_hand_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from private.hand_in_the_way(new.organisation_id, new.statement_line_id, new.client_id)
  ) then
    raise exception 'This may be a payment you already entered by hand. Say first whether it is the same payment or a different one.'
      using errcode = 'MLHE1';
  end if;
  return new;
end;
$$;
revoke all on function private.payments_hand_check() from public, anon, authenticated;
create trigger payments_hand_check before insert on public.payments
  for each row when (new.source = 'statement') execute function private.payments_hand_check();
alter table public.payments enable always trigger payments_hand_check;

create function private.invoices_hand_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1
    from private.hand_in_the_way(new.organisation_id, new.deposit_statement_line_id, new.client_id)
  ) then
    raise exception 'This may be a payment you already entered by hand. Say first whether it is the same payment or a different one.'
      using errcode = 'MLHE1';
  end if;
  return new;
end;
$$;
revoke all on function private.invoices_hand_check() from public, anon, authenticated;
create trigger invoices_hand_check before insert on public.invoices
  for each row when (new.deposit_statement_line_id is not null)
  execute function private.invoices_hand_check();
create trigger invoices_hand_check_post before update of lifecycle on public.invoices
  for each row when (new.deposit_statement_line_id is not null and new.lifecycle = 'posted'
    and old.lifecycle is distinct from 'posted')
  execute function private.invoices_hand_check();
alter table public.invoices enable always trigger invoices_hand_check;
alter table public.invoices enable always trigger invoices_hand_check_post;

-- An unseen entry's money moves only through the hand payment functions: never re-allocated, never
-- reversed one invoice at a time, never kept as credit.
create function private.hand_money_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('metalira.hand_write', true), '') <> 'on'
    and private.hand_unseen(new.organisation_id, new.payment_id) then
    raise exception 'This payment was entered by hand and no bank statement shows it. Reverse the whole entry instead.'
      using errcode = 'MLHE8';
  end if;
  return new;
end;
$$;
revoke all on function private.hand_money_check() from public, anon, authenticated;
create trigger payment_allocations_hand_check before insert on public.payment_allocations
  for each row when (new.payment_id is not null) execute function private.hand_money_check();
create trigger client_credit_entries_hand_check before insert on public.client_credit_entries
  for each row when (new.payment_id is not null) execute function private.hand_money_check();
alter table public.payment_allocations enable always trigger payment_allocations_hand_check;
alter table public.client_credit_entries enable always trigger client_credit_entries_hand_check;

-- Whether an invoice's credit notes give the client more credit than the money really there covers (13.8
-- reviews: security M1, money M2). Real: settled by bank money, by credit used, by an entry linked to its
-- bank line or by cash someone checked, with the WHT and VAT withheld recorded with it; never an entry
-- nobody has seen or checked, nor the links in p_without. Credit is then at most what is really settled,
-- less the WHT and VAT the notes kept, beyond what the invoice still comes to after its notes.
-- p_credit, p_credited, p_kept: a note being written, on top of those on record.
create function private.hand_credit_beyond(
  p_organisation_id uuid, p_invoice_id uuid, p_credit bigint, p_credited bigint, p_kept bigint,
  p_without uuid[]
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select n.credit > 0 and n.credit > greatest(0, coalesce((
    select sum(pa.amount_kobo + pa.wht_kobo + pa.vat_withheld_kobo)
    from public.payment_allocations pa
    left join public.payments p on p.organisation_id = pa.organisation_id and p.id = pa.payment_id
    where pa.organisation_id = p_organisation_id and pa.invoice_id = p_invoice_id
      and (p.id is null or p.source = 'statement' or exists (
        select 1 from public.hand_payment_events k
        where k.organisation_id = p.organisation_id and k.payment_id = p.id and k.kind = 'checked'
      ) or (
        private.hand_link(p.organisation_id, p.id) is not null and p.id <> all (p_without)
      ))
  ), 0) - n.kept - (i.total_kobo - n.credited))
  from public.invoices i
  cross join lateral (
    select coalesce(sum(cn.to_credit_kobo), 0) + p_credit as credit,
           coalesce(sum(-cn.total_kobo), 0) + p_credited as credited,
           coalesce(sum(cn.wht_kept_kobo + cn.vat_kept_kobo), 0) + p_kept as kept
    from public.credit_notes cn
    where cn.organisation_id = i.organisation_id and cn.invoice_id = i.id
  ) n
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id
$$;
revoke all on function private.hand_credit_beyond(uuid, uuid, bigint, bigint, bigint, uuid[])
  from public, anon, authenticated;

create function private.credit_notes_hand_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.hand_credit_beyond(
    new.organisation_id, new.invoice_id, new.to_credit_kobo, -new.total_kobo,
    new.wht_kept_kobo + new.vat_kept_kobo, '{}'
  ) then
    raise exception 'This credit note would give the client credit for a payment entered by hand that no bank statement shows yet, or cash nobody has checked. Link it to its bank line, have the cash checked, or reverse it, first.'
      using errcode = 'MLHE9';
  end if;
  return new;
end;
$$;
revoke all on function private.credit_notes_hand_check() from public, anon, authenticated;
create trigger credit_notes_hand_check before insert on public.credit_notes
  for each row when (new.to_credit_kobo > 0) execute function private.credit_notes_hand_check();
alter table public.credit_notes enable always trigger credit_notes_hand_check;

-- The exact rule: nothing is confirmed on its own while the credit may be an entry's money. Without this,
-- ₦200,000 entered on a ₦400,000 invoice leaves ₦200,000 owing, and the bank line for that same money
-- would match the rest exactly.
do $patch$
begin
  perform private.patch_once('private.payment_exact_invoice(uuid, uuid)'::regprocedure,
    '  return v_invoice;', '  if exists ( -- 13.8
    select 1 from private.hand_in_the_way(p_organisation_id, p_line_id, (
      select i.client_id from public.invoices i
      where i.organisation_id = p_organisation_id and i.id = v_invoice
    ))
  ) then
    return null;
  end if;
  return v_invoice;');

  -- A credit may also be matched by a link, and goes back to waiting only when that link was undone and it
  -- made no payment.
  perform private.patch_once('private.bank_statement_lines_guard()'::regprocedure,
    '  raise exception ''That line''''s status can''''t change that way.''', '  if old.direction = ''credit'' -- 13.8
    and coalesce(current_setting(''metalira.hand_write'', true), '''') = ''on''
    and not exists (
      select 1 from public.payments p
      where p.organisation_id = old.organisation_id and p.statement_line_id = old.id
    )
    and (old.status, new.status) in ((''new'', ''matched''), (''matched'', ''new''))
    and (new.status = ''matched'') = exists (
      select 1 from public.hand_payment_events e
      where e.organisation_id = old.organisation_id and e.statement_line_id = old.id and e.kind = ''linked''
        and not exists (select 1 from public.hand_payment_events u where u.undoes = e.id)
    ) then
    new.status_at := now();
    return new;
  end if;
  raise exception ''That line''''s status can''''t change that way.''');
end;
$patch$;

-- ---------------------------------------------------------------------------------------------
-- 5. Receipts
-- ---------------------------------------------------------------------------------------------

alter table public.receipts add column method text not null default 'transfer';
alter table public.receipts alter column bank_name drop not null;
alter table public.receipts alter column account_last4 drop not null;
alter table public.receipts add constraint receipts_method_shape check (
  method in ('transfer', 'cheque', 'cash')
  and (bank_name is null) = (method = 'cash') and (account_last4 is null) = (method = 'cash')
) not valid;
alter table public.receipts validate constraint receipts_method_shape;
comment on column public.receipts.method is
  'How the money came: transfer, cheque or cash (slice 13.8). Cash names no bank account.';

do $patch$
begin
  perform private.patch_once('private.issue_receipt(uuid, uuid, uuid, uuid)'::regprocedure,
    '  select o.* into v_org from public.organisations o where o.id = p_organisation_id;',
    '  -- 13.8: cash names no account and keeps the date typed; a transfer or cheque entered by hand has a
  -- receipt only once a bank line shows it, with that line''s date and account.
  if v_payment.source = ''hand'' and v_payment.method <> ''cash'' then
    select e.bank_value_date, e.organisation_bank_account_id
    into v_payment.value_date, v_payment.organisation_bank_account_id
    from public.hand_payment_events e
    where e.id = private.hand_link(p_organisation_id, p_payment_id);
    if not found then
      raise exception ''A payment entered by hand has a receipt once a bank statement shows it.''
        using errcode = ''MLHE5'';
    end if;
  end if;
  select o.* into v_org from public.organisations o where o.id = p_organisation_id;');
  perform private.patch_once('private.issue_receipt(uuid, uuid, uuid, uuid)'::regprocedure,
    'client_legal_name, bank_name, account_last4', 'client_legal_name, bank_name, account_last4, method');
  perform private.patch_once('private.issue_receipt(uuid, uuid, uuid, uuid)'::regprocedure,
    'v_bank.bank_name, v_bank.bank_account_last4',
    'v_bank.bank_name, v_bank.bank_account_last4, coalesce(v_payment.method, ''transfer'')');
end;
$patch$;

-- ---------------------------------------------------------------------------------------------
-- 6. What people do
-- ---------------------------------------------------------------------------------------------

-- The people who confirm payments, never from a Lira card.
create function private.require_hand_editor(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Payments are entered by hand on screen, not through Lira.' using errcode = 'MLHE0';
  end if;
  return private.require_payment_editor(p_organisation_id);
end;
$$;
revoke all on function private.require_hand_editor(uuid) from public, anon, authenticated;

-- One event, with its audit row. The caller holds the payment lock.
create function private.hand_event(
  p_organisation_id uuid, p_payment_id uuid, p_kind text, p_line_id uuid, p_other_payment_id uuid,
  p_undoes uuid, p_reason text, p_actor uuid
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.hand_write', 'on', true);
  insert into public.hand_payment_events (
    organisation_id, payment_id, kind, statement_line_id, other_payment_id, bank_value_date,
    organisation_bank_account_id, undoes, reason, actor_id
  )
  select p_organisation_id, p_payment_id, p_kind, p_line_id, p_other_payment_id,
         case when p_kind = 'linked' then l.value_date end,
         case when p_kind = 'linked' then l.organisation_bank_account_id end,
         p_undoes, p_reason, p_actor
  from (select 1) one
  left join public.bank_statement_lines l
    on l.organisation_id = p_organisation_id and l.id = p_line_id;
  perform set_config('metalira.hand_write', '', true);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  select p_organisation_id, p_actor, 'billing.hand_payment_' || p_kind, 'payments', p.id, null,
         jsonb_build_object(
           'client_id', p.client_id, 'amount_kobo', p.amount_kobo::text, 'method', p.method,
           'paid_on', p.value_date, 'statement_line_id', p_line_id,
           'other_payment_id', p_other_payment_id
         ), p_reason
  from public.payments p
  where p.organisation_id = p_organisation_id and p.id = p_payment_id;
end;
$$;
revoke all on function private.hand_event(uuid, uuid, text, uuid, uuid, uuid, text, uuid)
  from public, anon, authenticated;

-- Records a payment nobody has seen on a statement: the client's invoices it pays, with WHT and VAT
-- withheld under matching's own limits. Each allocation names what the invoice owed when the person
-- looked (owes_kobo). p_different_lines and p_different_payments: the waiting credits, and the client's
-- payments already on record (matched to an invoice, kept as credit, linked or entered by hand), of the
-- same amount near that date or on one of these invoices, that the person said are other payments. One left out refuses the entry;
-- each answer is kept.
create function private.record_hand_payment(
  p_organisation_id uuid,
  p_client_id uuid,
  p_method text,
  p_paid_on date,
  p_allocations jsonb,
  p_different_lines uuid[],
  p_different_payments uuid[],
  p_note text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_hand_editor(p_organisation_id);
  v_note text := private.payment_reason(p_note, false);
  v_today date := private.org_today(p_organisation_id);
  v_id uuid := gen_random_uuid();
  v_client uuid;
  v_amount bigint;
  v_line uuid;
  v_waiting uuid[];
  v_known uuid[];
begin
  if p_method is null or p_method not in ('transfer', 'cheque', 'cash') then
    raise exception 'Choose how the client paid: bank transfer, cheque or cash.' using errcode = '22023';
  end if;
  if p_paid_on is null or p_paid_on > v_today or p_paid_on < v_today - 60 then
    raise exception 'Choose the day the client paid, up to 60 days back and not after today.'
      using errcode = 'MLHE3';
  end if;
  perform private.payment_lock(p_organisation_id);
  v_client := private.allocation_client(p_organisation_id, p_allocations, p_client_id);
  if v_client is null or jsonb_array_length(p_allocations) = 0 then
    raise exception 'Choose the invoice the client paid.' using errcode = '22023';
  end if;
  perform 1 from public.invoices i
  where i.organisation_id = p_organisation_id
    and i.id in (select (e ->> 'invoice_id')::uuid from jsonb_array_elements(p_allocations) e)
  order by i.id
  for update;
  if exists (
    select 1 from jsonb_array_elements(p_allocations) e
    where not (e ? 'owes_kobo') or private.payment_kobo(e -> 'owes_kobo') is distinct from
      private.invoice_outstanding(p_organisation_id, (e ->> 'invoice_id')::uuid)
  ) then
    raise exception 'What the invoice owes changed since you looked. Check it again.' using errcode = 'MLHE4';
  end if;
  select coalesce(sum(private.payment_kobo(e -> 'amount_kobo')), 0)::bigint into v_amount
  from jsonb_array_elements(p_allocations) e;
  if v_amount <= 0 then
    raise exception 'Enter an amount above ₦0.' using errcode = '22023';
  end if;

  select coalesce(array_agg(l.id order by l.id), '{}') into v_waiting
  from public.bank_statement_lines l
  where l.organisation_id = p_organisation_id and l.direction = 'credit'
    and l.status in ('new', 'suspected_duplicate') and l.amount_kobo = v_amount
    and private.hand_near(p_method, p_paid_on, l.value_date, true);
  if not v_waiting <@ coalesce(p_different_lines, '{}') then
    raise exception 'A credit of the same amount is waiting on your bank statement. Match that one instead, or say this is a different payment.'
      using errcode = 'MLHE2';
  end if;
  -- 27 days either side: a client who pays the same every month isn't asked about last month's. Whatever
  -- the date when it already pays one of these invoices (a cheque that clears a month later).
  select coalesce(array_agg(f.id order by f.id), '{}') into v_known
  from public.payment_facts f
  where f.organisation_id = p_organisation_id and f.client_id = v_client and f.amount_kobo = v_amount
    and not f.reversed and (
      f.value_date between p_paid_on - 27 and p_paid_on + 27
      or exists (
        select 1 from public.payment_allocations pa
        where pa.organisation_id = p_organisation_id and pa.payment_id = f.id
          and pa.invoice_id in (
            select (e ->> 'invoice_id')::uuid from jsonb_array_elements(p_allocations) e
          )
        group by pa.invoice_id
        having sum(pa.amount_kobo) > 0
      )
    );
  if not v_known <@ coalesce(p_different_payments, '{}') then
    raise exception 'A payment of the same amount from this client is already recorded near that date. Say this is a different payment, or leave it.'
      using errcode = 'MLHE2';
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.payment_write', 'on', true);
  perform set_config('metalira.hand_write', 'on', true);
  insert into public.payments (
    id, organisation_id, client_id, source, method, amount_kobo, value_date, confirmation, confirmed_by, reason
  ) values (
    v_id, p_organisation_id, v_client, 'hand', p_method, v_amount, p_paid_on, 'person', v_uid, v_note
  );
  perform private.write_allocations(
    p_organisation_id, 'payment', v_id, v_client, p_allocations, v_uid, v_note
  );
  perform set_config('metalira.payment_write', '', true);
  perform set_config('metalira.hand_write', '', true);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    p_organisation_id, v_uid, 'billing.hand_payment_recorded', 'payments', v_id, null,
    jsonb_build_object(
      'client_id', v_client, 'method', p_method, 'paid_on', p_paid_on, 'amount_kobo', v_amount::text,
      'invoices', jsonb_array_length(p_allocations)
    ), v_note
  );
  foreach v_line in array v_waiting loop
    perform private.hand_event(p_organisation_id, v_id, 'different', v_line, null, null, null, v_uid);
  end loop;
  foreach v_line in array v_known loop
    perform private.hand_event(p_organisation_id, v_id, 'different', null, v_line, null, null, v_uid);
  end loop;
  if p_method = 'cash' then
    perform private.issue_receipt(p_organisation_id, v_id, v_uid, null);
  end if;
  return v_id;
end;
$$;

-- Whether reversing these entries left an invoice's credit notes giving more credit than the money really
-- there (money re-review): only cash someone checked counted, so only then can it. Raises MLHEC.
create function private.hand_credit_kept(p_organisation_id uuid, p_payment_ids uuid[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1
    from public.hand_payment_events k
    join public.payment_allocations pa
      on pa.organisation_id = k.organisation_id and pa.payment_id = k.payment_id
    where k.organisation_id = p_organisation_id and k.payment_id = any (p_payment_ids)
      and k.kind = 'checked'
      and private.hand_credit_beyond(p_organisation_id, pa.invoice_id, 0, 0, 0, '{}')
  ) then
    raise exception 'A credit note gave the client credit that rests on this cash, so it can''t be reversed. If the bank shows the full amount, link it on Money in. If less was banked, settle the difference with the client first: the bank line can wait on Money in until then.'
      using errcode = 'MLHEC';
  end if;
end;
$$;
revoke all on function private.hand_credit_kept(uuid, uuid[]) from public, anon, authenticated;

-- Reverses a whole open entry: every invoice owes its part again and the receipt is cancelled. p_line_id:
-- the bank credit whose figures replace it, or null. The caller holds the lock and checked the reason.
create function private.hand_reverse(
  p_organisation_id uuid, p_payment_id uuid, p_reason text, p_actor uuid, p_line_id uuid
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.hand_open(p_organisation_id, p_payment_id) then
    raise exception 'That entry isn''t open any more: it was linked to a bank line or reversed. Reload the page.'
      using errcode = 'MLHE5';
  end if;
  perform 1 from public.invoices i
  where i.organisation_id = p_organisation_id and i.id in (
    select pa.invoice_id from public.payment_allocations pa
    where pa.organisation_id = p_organisation_id and pa.payment_id = p_payment_id
  )
  order by i.id
  for update;
  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.payment_write', 'on', true);
  perform set_config('metalira.hand_write', 'on', true);
  insert into public.payment_allocations (
    organisation_id, source, payment_id, client_id, invoice_id, entry, reverses_id,
    amount_kobo, wht_kobo, vat_withheld_kobo, confirmation, actor_id, reason
  )
  select a.organisation_id, a.source, a.payment_id, a.client_id, a.invoice_id, 'reversal', a.id,
         -a.amount_kobo, -a.wht_kobo, -a.vat_withheld_kobo, 'person', p_actor, p_reason
  from public.payment_allocations a
  where a.organisation_id = p_organisation_id and a.payment_id = p_payment_id and a.entry = 'allocation'
    and not exists (
      select 1 from public.payment_allocations r
      where r.organisation_id = p_organisation_id and r.reverses_id = a.id
    )
  order by a.invoice_id;
  perform set_config('metalira.payment_write', '', true);
  perform set_config('metalira.hand_write', '', true);
  perform private.cancel_payment_receipt(p_organisation_id, p_payment_id, p_actor, p_reason, null);
  perform private.hand_event(p_organisation_id, p_payment_id, 'reversed', p_line_id, null, null, p_reason, p_actor);
  -- Replaced by the bank's figures, it is asked once the bank's payment is in.
  if p_line_id is null then
    perform private.hand_credit_kept(p_organisation_id, array[p_payment_id]);
  end if;
end;
$$;

create function private.reverse_hand_payment(p_organisation_id uuid, p_payment_id uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_hand_editor(p_organisation_id);
  v_reason text := private.payment_reason(p_reason, true);
begin
  perform private.payment_lock(p_organisation_id);
  perform private.hand_reverse(p_organisation_id, p_payment_id, v_reason, v_uid, null);
end;
$$;

-- A waiting credit, locked.
create function private.hand_waiting_line(p_organisation_id uuid, p_line_id uuid)
returns public.bank_statement_lines
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_line public.bank_statement_lines%rowtype;
begin
  select l.* into v_line from public.bank_statement_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id
  for update;
  if v_line.id is null then
    raise exception 'That statement line wasn''t found.' using errcode = 'P0002';
  end if;
  if v_line.direction <> 'credit' or v_line.status <> 'new' then
    raise exception 'That credit isn''t waiting for a match. Reload the page.' using errcode = 'MLMA1';
  end if;
  return v_line;
end;
$$;

-- The clients a credit seems to be from: those its suggestion names, and those whose invoice its narration
-- names.
create function private.hand_line_clients(p_organisation_id uuid, p_line_id uuid)
returns table (client_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  with latest as (
    select mp.client_id, mp.candidates
    from public.match_proposals mp
    where mp.organisation_id = p_organisation_id and mp.statement_line_id = p_line_id
    order by mp.made_at desc, mp.id desc
    limit 1
  )
  select l.client_id from latest l where l.client_id is not null
  union
  select i.client_id
  from latest l
  cross join lateral jsonb_array_elements(l.candidates) c
  join public.invoices i
    on i.organisation_id = p_organisation_id and i.id = (c ->> 'invoice_id')::uuid
  union
  select i.client_id
  from public.bank_statement_lines b
  join public.invoices i
    on i.organisation_id = b.organisation_id and i.lifecycle = 'posted'
    and i.number_value = any (private.invoice_numbers_in(b.narration))
  where b.organisation_id = p_organisation_id and b.id = p_line_id
$$;
revoke all on function private.hand_line_clients(uuid, uuid) from public, anon, authenticated;

-- "It's the same payment": the credit is one or more open entries of one client, to the kobo. No payment
-- is made. A transfer or cheque gets its receipt now, with the bank's date. A credit that seems to be from
-- another client needs p_other_client: the person says it is this client's all the same, and the link keeps it.
create function private.link_hand_payments(
  p_organisation_id uuid, p_line_id uuid, p_payment_ids uuid[], p_other_client boolean
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_hand_editor(p_organisation_id);
  v_line public.bank_statement_lines%rowtype;
  v_ids uuid[];
  v_id uuid;
  v_sum bigint;
  v_clients integer;
  v_other boolean;
begin
  perform private.payment_lock(p_organisation_id);
  v_line := private.hand_waiting_line(p_organisation_id, p_line_id);
  select array_agg(p.id order by p.id), sum(p.amount_kobo)::bigint, count(distinct p.client_id)::integer
  into v_ids, v_sum, v_clients
  from public.payments p
  where p.organisation_id = p_organisation_id and p.id = any (p_payment_ids)
    and private.hand_open(p.organisation_id, p.id);
  if v_ids is null or cardinality(v_ids) > 50
    or cardinality(v_ids) <> (select count(distinct x) from unnest(p_payment_ids) x) then
    raise exception 'That entry isn''t open any more: it was linked to a bank line or reversed. Reload the page.'
      using errcode = 'MLHE5';
  end if;
  if v_clients <> 1 then
    raise exception 'A payment pays invoices of one client only.' using errcode = 'MLMA5';
  end if;
  if v_sum <> v_line.amount_kobo then
    raise exception 'The bank shows a different amount. Use the bank''s figures instead.' using errcode = 'MLHE6';
  end if;
  v_other := exists (select 1 from private.hand_line_clients(p_organisation_id, v_line.id))
    and not exists (
      select 1 from private.hand_line_clients(p_organisation_id, v_line.id) s
      join public.payments p on p.client_id = s.client_id
      where p.organisation_id = p_organisation_id and p.id = v_ids[1]
    );
  if v_other and not coalesce(p_other_client, false) then
    raise exception 'That bank credit looks like another client''s. Check who paid, then say it is this client''s payment all the same.'
      using errcode = 'MLHED';
  end if;
  foreach v_id in array v_ids loop
    perform private.hand_event(p_organisation_id, v_id, 'linked', v_line.id, null, null,
      case when v_other then 'The bank credit looked like another client''s; confirmed as this client''s' end, v_uid);
  end loop;
  perform set_config('metalira.hand_write', 'on', true);
  perform set_config('metalira.statement_line_change', v_line.id::text, true);
  update public.bank_statement_lines
  set status = 'matched', status_reason = 'The same payment as one entered by hand', status_by = v_uid
  where organisation_id = p_organisation_id and id = v_line.id;
  perform set_config('metalira.statement_line_change', '', true);
  perform set_config('metalira.hand_write', '', true);
  foreach v_id in array v_ids loop
    if private.payment_standing_receipt(p_organisation_id, v_id) is null then
      perform private.issue_receipt(p_organisation_id, v_id, v_uid, null);
    end if;
  end loop;
end;
$$;

-- Undoes a link (every entry of the credit at once): the credit waits again and the entries go back to
-- "not seen". A transfer's or cheque's receipt is cancelled, because nothing shows the money now.
create function private.unlink_hand_payments(p_organisation_id uuid, p_line_id uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_hand_editor(p_organisation_id);
  v_reason text := private.payment_reason(p_reason, true);
  v_ids uuid[];
  v_e record;
begin
  perform private.payment_lock(p_organisation_id);
  perform 1 from public.bank_statement_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id for update;
  select array_agg(e.payment_id) into v_ids
  from public.hand_payment_events e
  where e.organisation_id = p_organisation_id and e.statement_line_id = p_line_id and e.kind = 'linked'
    and not exists (select 1 from public.hand_payment_events u where u.undoes = e.id);
  if v_ids is null then
    raise exception 'That credit isn''t linked to an entry made by hand. Reload the page.' using errcode = 'MLHE5';
  end if;
  if exists (
    select 1 from unnest(v_ids) x (id)
    where private.payment_unallocated(p_organisation_id, x.id) <> 0
      or exists (
        select 1 from public.client_credit_entries ce
        where ce.organisation_id = p_organisation_id and ce.payment_id = x.id
      )
  ) or exists (
    select 1 from public.payment_allocations pa
    where pa.organisation_id = p_organisation_id and pa.payment_id = any (v_ids)
      and private.hand_credit_beyond(p_organisation_id, pa.invoice_id, 0, 0, 0, v_ids)
  ) then
    raise exception 'This payment''s money was moved since it was linked: an invoice''s part was reversed, kept as credit or credited to the client. It can''t be unlinked now.'
      using errcode = 'MLHE7';
  end if;
  for v_e in
    select e.id, e.payment_id, p.method
    from public.hand_payment_events e
    join public.payments p on p.organisation_id = e.organisation_id and p.id = e.payment_id
    where e.organisation_id = p_organisation_id and e.statement_line_id = p_line_id and e.kind = 'linked'
      and not exists (select 1 from public.hand_payment_events u where u.undoes = e.id)
    order by e.payment_id
  loop
    perform private.hand_event(
      p_organisation_id, v_e.payment_id, 'unlinked', p_line_id, null, v_e.id, v_reason, v_uid
    );
    if v_e.method <> 'cash' then
      perform private.cancel_payment_receipt(p_organisation_id, v_e.payment_id, v_uid, v_reason, null);
    end if;
  end loop;
  perform set_config('metalira.hand_write', 'on', true);
  perform set_config('metalira.statement_line_change', p_line_id::text, true);
  update public.bank_statement_lines
  set status = 'new', status_reason = v_reason, status_by = v_uid
  where organisation_id = p_organisation_id and id = p_line_id;
  perform set_config('metalira.statement_line_change', '', true);
  perform set_config('metalira.hand_write', '', true);
end;
$$;

-- "Use the bank's figures": the entries are reversed and the credit is confirmed the normal way, all or
-- nothing, for the entries' own client (security re-review).
create function private.replace_hand_payments(
  p_organisation_id uuid,
  p_line_id uuid,
  p_payment_ids uuid[],
  p_client_id uuid,
  p_allocations jsonb,
  p_credit_kept_kobo text,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_hand_editor(p_organisation_id);
  v_reason text := private.payment_reason(p_reason, true);
  v_id uuid;
begin
  perform private.payment_lock(p_organisation_id);
  perform private.hand_waiting_line(p_organisation_id, p_line_id);
  if coalesce(cardinality(p_payment_ids), 0) not between 1 and 50 then
    raise exception 'Choose the entry the bank line replaces.' using errcode = '22023';
  end if;
  for v_id in select distinct x from unnest(p_payment_ids) x order by x loop
    perform private.hand_reverse(p_organisation_id, v_id, v_reason, v_uid, p_line_id);
  end loop;
  v_id := private.apply_payment(
    p_organisation_id, p_line_id, p_client_id, coalesce(p_allocations, '[]'::jsonb),
    coalesce(p_credit_kept_kobo, '0'), v_uid, v_reason
  );
  if exists (
    select 1 from public.payments bank
    join public.payments p on p.organisation_id = bank.organisation_id and p.id = any (p_payment_ids)
    where bank.organisation_id = p_organisation_id and bank.id = v_id and p.client_id <> bank.client_id
  ) then
    raise exception 'That bank credit is recorded for another client than the payment you entered. Reverse the entry with a reason instead.'
      using errcode = 'MLMA5';
  end if;
  perform private.hand_credit_kept(p_organisation_id, p_payment_ids);
  return v_id;
end;
$$;

-- "It's a different payment": the credit and every entry it could be are told apart, for good. Nothing is
-- matched by this; the credit can then be confirmed like any other.
create function private.tell_hand_payments_apart(
  p_organisation_id uuid, p_line_id uuid, p_payment_ids uuid[]
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_hand_editor(p_organisation_id);
  v_id uuid;
begin
  perform private.payment_lock(p_organisation_id);
  perform private.hand_waiting_line(p_organisation_id, p_line_id);
  if coalesce(cardinality(p_payment_ids), 0) not between 1 and 200 then
    raise exception 'Choose the entry.' using errcode = '22023';
  end if;
  for v_id in select distinct x from unnest(p_payment_ids) x order by x loop
    if not private.hand_open(p_organisation_id, v_id) then
      raise exception 'That entry isn''t open any more: it was linked to a bank line or reversed. Reload the page.'
        using errcode = 'MLHE5';
    end if;
    if not private.hand_apart(v_id, p_line_id) then
      perform private.hand_event(p_organisation_id, v_id, 'different', p_line_id, null, null, null, v_uid);
    end if;
  end loop;
end;
$$;

-- Whether this person may check cash that p_entered_by entered: anyone but them, or they themselves while
-- nobody else in the company confirms payments with Money in shown.
create function private.hand_may_check(p_organisation_id uuid, p_entered_by uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_entered_by is distinct from p_user_id or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id <> p_user_id
      and m.packs::text[] && array['owner', 'finance']
      and not private.member_area_hidden(p_organisation_id, m.user_id, 'collections')
  )
$$;
revoke all on function private.hand_may_check(uuid, uuid, uuid) from public, anon, authenticated;

-- The entries that want a look, for one person: cash nobody checked (theirs to check), and a transfer or
-- cheque no statement shows, 7 days after the day typed or as soon as a statement for that day is in. At
-- once when a person already reversed another entry on one of its invoices (entering it again never
-- starts the 7 days over); a reversal by the bank's own figures doesn't count when the payment made from
-- that bank credit still pays the same invoice. At once too when a person
-- said that money of the same amount, on the bank's side or on record, is another payment.
-- The one rule behind Home, the morning email and Money in's list.
create function private.hand_to_look_at(p_organisation_id uuid, p_user_id uuid)
returns table (payment_id uuid, why text)
language sql
stable
security definer
set search_path = ''
as $$
  select x.id, x.why
  from (
    select p.id,
      case
        when p.method = 'cash' then case
          when private.hand_may_check(p.organisation_id, p.confirmed_by, p_user_id) and not exists (
            select 1 from public.hand_payment_events e
            where e.payment_id = p.id and e.kind = 'checked'
          ) then 'cash' end
        when exists (
          select 1
          from public.payment_allocations own
          join public.payment_allocations before
            on before.organisation_id = own.organisation_id and before.invoice_id = own.invoice_id
            and before.payment_id <> own.payment_id
          join public.hand_payment_events r
            on r.organisation_id = before.organisation_id and r.payment_id = before.payment_id
            and r.kind = 'reversed'
          where not exists (
              select 1
              from public.payments bank
              join public.payment_allocations pa
                on pa.organisation_id = bank.organisation_id and pa.payment_id = bank.id
                and pa.invoice_id = own.invoice_id
              where bank.organisation_id = r.organisation_id
                and bank.statement_line_id = r.statement_line_id
              having sum(pa.amount_kobo) > 0
            )
            and own.organisation_id = p.organisation_id and own.payment_id = p.id
        ) then 'again'
        when exists (
          select 1
          from public.hand_payment_events d
          left join public.bank_statement_lines l
            on l.organisation_id = d.organisation_id and l.id = d.statement_line_id
          where d.organisation_id = p.organisation_id and d.payment_id = p.id and d.kind = 'different'
            and (d.other_payment_id is not null or (
              l.amount_kobo = p.amount_kobo and private.hand_apart(p.id, l.id)
            ))
        ) then 'apart'
        when exists (
          select 1 from public.bank_statement_imports i
          where i.organisation_id = p.organisation_id
            and i.period_from <= p.value_date and i.period_to > p.value_date
        ) then 'statement'
        when p.value_date <= private.org_today(p.organisation_id) - 7 then 'days'
      end as why
    from public.payments p
    where p.organisation_id = p_organisation_id and p.source = 'hand'
      and private.hand_open(p.organisation_id, p.id)
      and not private.section_off(p.organisation_id, 'billing')
  ) x
  where x.why is not null
$$;
revoke all on function private.hand_to_look_at(uuid, uuid) from public, anon, authenticated;

create function private.hand_payments_to_look_at(p_organisation_id uuid)
returns table (payment_id uuid, why text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return query
  select l.payment_id, l.why
  from private.hand_to_look_at(
    p_organisation_id, private.require_payment_editor(p_organisation_id)
  ) l;
end;
$$;
create function public.hand_payments_to_look_at(p_organisation_id uuid)
returns table (payment_id uuid, why text)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.hand_payments_to_look_at(p_organisation_id)
$$;
revoke all on function private.hand_payments_to_look_at(uuid) from public, anon, authenticated;
revoke all on function public.hand_payments_to_look_at(uuid) from public, anon, authenticated;
grant execute on function private.hand_payments_to_look_at(uuid) to authenticated;
grant execute on function public.hand_payments_to_look_at(uuid) to authenticated;

-- "Cash checked": someone other than the person who entered it saw the cash. An owner may check their own
-- entry while nobody else in the company could.
create function private.check_hand_cash(p_organisation_id uuid, p_payment_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_hand_editor(p_organisation_id);
  v_payment public.payments%rowtype;
begin
  perform private.payment_lock(p_organisation_id);
  select p.* into v_payment from public.payments p
  where p.organisation_id = p_organisation_id and p.id = p_payment_id;
  if v_payment.id is null or v_payment.method is distinct from 'cash'
    or not private.hand_open(p_organisation_id, p_payment_id)
    or exists (
      select 1 from public.hand_payment_events e
      where e.payment_id = p_payment_id and e.kind = 'checked'
    ) then
    raise exception 'That cash isn''t waiting for a check. Reload the page.' using errcode = 'MLHE5';
  end if;
  if not private.hand_may_check(p_organisation_id, v_payment.confirmed_by, v_uid) then
    raise exception 'Someone else checks the cash you entered: an owner, a super admin or Finance.'
      using errcode = 'MLHEA';
  end if;
  perform private.hand_event(p_organisation_id, p_payment_id, 'checked', null, null, null, null, v_uid);
end;
$$;

-- What switching Clients and billing off would leave behind: money entered by hand nobody has seen.
do $patch$
begin
  perform private.patch_once('private.billing_waiting_items(uuid)'::regprocedure,
    '  select 10, ''wht_proofs''', '  -- 13.8: transfers and cheques entered by hand that no statement shows yet.
  select 14, ''hand_payments'', count(*), coalesce(sum(p.amount_kobo), 0)
  from public.payments p
  where p.organisation_id = p_organisation_id and p.source = ''hand'' and p.method <> ''cash''
    and private.hand_open(p.organisation_id, p.id)
  union all
  select 10, ''wht_proofs''');
end;
$patch$;

-- The audit rows of these changes come only from the changes themselves (security review L1): the
-- payment functions alone write that a payment was confirmed, or entered by hand and what became of it.
do $patch$
begin
  perform private.patch_once(
    'public.log_audit(uuid, text, text, uuid, jsonb, jsonb, text)'::regprocedure,
    '  or p_action like ''payroll.leave\_days\_%''', '  or p_action like ''payroll.leave\_days\_%''
  or p_action = ''billing.payment_confirmed'' -- 13.8
  or p_action like ''billing.hand\_payment\_%''');
end;
$patch$;

-- ---------------------------------------------------------------------------------------------
-- 7. Public wrappers
-- ---------------------------------------------------------------------------------------------

create function public.record_hand_payment(
  p_organisation_id uuid, p_client_id uuid, p_method text, p_paid_on date, p_allocations jsonb,
  p_different_lines uuid[] default '{}', p_different_payments uuid[] default '{}',
  p_note text default null
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_hand_payment(
    p_organisation_id, p_client_id, p_method, p_paid_on, p_allocations, p_different_lines,
    p_different_payments, p_note
  )
$$;
create function public.reverse_hand_payment(p_organisation_id uuid, p_payment_id uuid, p_reason text)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.reverse_hand_payment(p_organisation_id, p_payment_id, p_reason)
$$;
create function public.link_hand_payments(
  p_organisation_id uuid, p_line_id uuid, p_payment_ids uuid[], p_other_client boolean default false
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.link_hand_payments(p_organisation_id, p_line_id, p_payment_ids, p_other_client)
$$;
create function public.unlink_hand_payments(p_organisation_id uuid, p_line_id uuid, p_reason text)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.unlink_hand_payments(p_organisation_id, p_line_id, p_reason)
$$;
create function public.replace_hand_payments(
  p_organisation_id uuid, p_line_id uuid, p_payment_ids uuid[], p_client_id uuid, p_allocations jsonb,
  p_credit_kept_kobo text, p_reason text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.replace_hand_payments(
    p_organisation_id, p_line_id, p_payment_ids, p_client_id, p_allocations, p_credit_kept_kobo, p_reason
  )
$$;
create function public.tell_hand_payments_apart(
  p_organisation_id uuid, p_line_id uuid, p_payment_ids uuid[]
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.tell_hand_payments_apart(p_organisation_id, p_line_id, p_payment_ids)
$$;
create function public.check_hand_cash(p_organisation_id uuid, p_payment_id uuid)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.check_hand_cash(p_organisation_id, p_payment_id)
$$;

revoke all on function private.hand_reverse(uuid, uuid, text, uuid, uuid) from public, anon, authenticated;
revoke all on function private.hand_waiting_line(uuid, uuid) from public, anon, authenticated;
do $grants$
declare
  v_sig text;
begin
  foreach v_sig in array array[
    'record_hand_payment(uuid, uuid, text, date, jsonb, uuid[], uuid[], text)',
    'reverse_hand_payment(uuid, uuid, text)',
    'link_hand_payments(uuid, uuid, uuid[], boolean)',
    'unlink_hand_payments(uuid, uuid, text)',
    'replace_hand_payments(uuid, uuid, uuid[], uuid, jsonb, text, text)',
    'tell_hand_payments_apart(uuid, uuid, uuid[])',
    'check_hand_cash(uuid, uuid)'
  ] loop
    execute format('revoke all on function private.%s from public, anon, authenticated', v_sig);
    execute format('revoke all on function public.%s from public, anon, authenticated', v_sig);
    execute format('grant execute on function private.%s to authenticated', v_sig);
    execute format('grant execute on function public.%s to authenticated', v_sig);
  end loop;
end;
$grants$;

-- The morning email's count of the same list. The server asks for it only for a person who matches payments.
do $patch$
begin
  perform private.patch_once(
    'private.daily_digest_facts(uuid, uuid, text[], boolean, date, date, date, date, uuid[])'::regprocedure,
    '  if ''tasks'' = any (v_keys) then', '  if ''hand_payments'' = any (v_keys) then -- 13.8
    select count(*)::integer into v_n from private.hand_to_look_at(p_organisation_id, p_user_id);
    v_out := v_out || jsonb_build_object(''hand_payments'', v_n);
  end if;

  if ''tasks'' = any (v_keys) then');
end;
$patch$;

drop function private.patch_once(regprocedure, text, text);
