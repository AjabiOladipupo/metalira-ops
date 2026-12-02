-- Slice 6.4c: bank charges as statement lines of their own (docs/PHASE_6.md 6.4c; CLAUDE.md
-- rules 1, 2, 4 and 9).
--
-- Moniepoint's business export folds the charge into the settlement amount (Settlement Debit =
-- Transaction Amount + Charge; Settlement Credit = Transaction Amount − Charge). A ₦745,250
-- salary transfer with a ₦50 charge came in as one ₦745,300 debit, which no bank file equals, and
-- a credit with a charge as less than the invoice. The server now splits such a row into two
-- lines: the transaction at its own amount and a bank charge debit (src/lib/billing/
-- statement-parse.ts). Together they equal the row.
--
-- 1. bank_statement_lines gains:
--    * kind: 'transaction' (every line before 6.4c) or 'bank_charge'. A bank charge is money
--      out (a debit) and is never matched: not to an invoice (6.5, credits only), not to a bank
--      file (6.9: auto_match_payout_debits leaves it, and a guard refuses moving it to matched).
--    * part: 'whole' (a row that is one line: every line before 6.4c), or 'main' and 'charge'
--      (a row split in two). The row number stays the line's position; a position holds one
--      'whole' line or exactly one 'main' and one 'charge' (unique (import_id, position, part)).
--    Both are written only by the import and kept as written: 6.4's guard compares every column
--    but the status ones, so they can never change.
-- 2. statement_lines_from_json takes part and kind (both optional: callers before 6.4c send
--    neither and get 'whole' and 'transaction') and checks a split row: one 'main' and one
--    'charge', the same date and reference, the charge a debit, the balances running on inside
--    the row (the main line's balance = the charge line's + the charge). Identity is the row's:
--    its signed settlement amount (the sum of its lines) and its balance after (the charge
--    line's), its occurrence counted among rows; a 'whole' line hashes exactly as in 6.4, and a
--    part hashes as SHA-256(row hash || '|' || part). So re-importing a file is refused as before
--    (its SHA-256), and an overlapping file skips both parts of a row it repeats. A row that a
--    6.4b import stored whole (at its settlement amount, under the row's hash) counts as already
--    imported for both its parts, so an overlap across the change never counts it twice.
--    src/lib/billing/statement-dedupe.ts is the twin.
-- 3. preview_statement_import and record_statement_import (6.4's, every check kept) key lines by
--    position and part. record_statement_import also takes the server's own balance check in
--    p_summary (balance_check, balance_failed_rows): the database worked the flag out from the
--    opening and closing alone, so it could say ok where a row's own balances failed (6.4b
--    money review). The stored flag is now the worse of the two, and the rows are kept.
-- 4. bank_statement_imports gains balance_failed_rows (up to 200 row numbers, insert-only like the
--    rest of the row), and its balances check lets a check fail with no opening and closing (a
--    file where only some rows show balances).
-- 5. auto_match_payout_debits (6.9's, unchanged but the kind) checks transaction lines only.
--
-- Personal data (rule 9) as in 6.4: a charge line's narration is "Bank charge" and the row's
-- reference (or the row's narration when it has none); nothing new reaches audit_log.

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------

alter table public.bank_statement_lines
  add column kind text not null default 'transaction'
    constraint bank_statement_lines_kind_value check (kind in ('transaction', 'bank_charge')),
  add column part text not null default 'whole'
    constraint bank_statement_lines_part_value check (part in ('whole', 'main', 'charge'));

alter table public.bank_statement_lines
  add constraint bank_statement_lines_part_kind check (
    (part <> 'charge' or kind = 'bank_charge')
    and (part <> 'main' or kind = 'transaction')
    and (kind <> 'bank_charge' or direction = 'debit')
  );

alter table public.bank_statement_lines drop constraint bank_statement_lines_position_key;
alter table public.bank_statement_lines
  add constraint bank_statement_lines_position_key unique (import_id, "position", part);

comment on column public.bank_statement_lines.kind is
  'transaction, or bank_charge: a charge the bank took (slice 6.4c), a debit never matched to an invoice or a bank file.';
comment on column public.bank_statement_lines.part is
  'whole (the row in the file is this one line), or main and charge: a row split into the transaction at its own amount and the charge folded into its settlement amount (slice 6.4c).';

alter table public.bank_statement_imports
  add column balance_failed_rows integer[] not null default '{}'
    constraint bank_statement_imports_balance_failed_rows check (
      cardinality(balance_failed_rows) <= 200
      and array_position(balance_failed_rows, null) is null
      and 0 < all (balance_failed_rows)
    );

comment on column public.bank_statement_imports.balance_failed_rows is
  'Rows (up to 200) whose own balance before and after didn''t agree with their amount (slice 6.4b layouts), as the server checked them.';

alter table public.bank_statement_imports drop constraint bank_statement_imports_balances;
alter table public.bank_statement_imports
  add constraint bank_statement_imports_balances check (
    (opening_balance_kobo is null) = (closing_balance_kobo is null)
    and (balance_check <> 'ok' or opening_balance_kobo is not null)
    and (balance_check <> 'none' or opening_balance_kobo is null)
  );

-- ---------------------------------------------------------------------------
-- 2. A bank charge is never matched (every role, the secret key and the database owner included)
-- ---------------------------------------------------------------------------

-- Beside 6.4's guard (as 6.5 and 6.9 re-made it), which still decides every other move.
create function private.bank_statement_lines_charge_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.kind = 'bank_charge' and new.status = 'matched' then
    raise exception 'A bank charge isn''t a payment, so it can''t be matched.'
      using errcode = 'MLPM1';
  end if;
  return new;
end;
$$;

revoke all on function private.bank_statement_lines_charge_guard() from public, anon, authenticated;

create trigger bank_statement_lines_charge_guard
  before update on public.bank_statement_lines
  for each row execute function private.bank_statement_lines_charge_guard();

alter table public.bank_statement_lines enable always trigger bank_statement_lines_charge_guard;

-- ---------------------------------------------------------------------------
-- 3. Lines from the server, checked and hashed
-- ---------------------------------------------------------------------------

-- The return type changes (part and kind), so the function is made again. Only the two import
-- functions below call it.
drop function private.statement_lines_from_json(uuid, jsonb);

create function private.statement_lines_from_json(p_account_id uuid, p_lines jsonb)
returns table (
  "position" integer,
  part text,
  kind text,
  value_date date,
  narration text,
  direction text,
  amount_kobo bigint,
  balance_kobo bigint,
  bank_reference text,
  occurrence integer,
  line_hash text,
  row_hash text
)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_bad integer;
  v_max_date date := (now() at time zone 'Africa/Lagos')::date + 7;
begin
  if p_account_id is null or p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'The statement''s lines weren''t sent.' using errcode = 'MLBS6';
  end if;
  select min(coalesce(x."position", 0)) into v_bad
  from jsonb_to_recordset(p_lines) as x(
    "position" integer, part text, kind text, value_date text, narration text, direction text,
    amount_kobo text, balance_kobo text, bank_reference text
  )
  where x."position" is null or x."position" not between 1 and 1000000
    or x.value_date is null or x.value_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or x.direction is null or x.direction not in ('credit', 'debit')
    -- Casts only behind CASE: OR doesn't promise to test the pattern first.
    or case when coalesce(x.amount_kobo, '') ~ '^[0-9]{1,15}$'
         then x.amount_kobo::bigint not between 1 and 100000000000000 else true end
    or case when x.balance_kobo is null then false
         when x.balance_kobo ~ '^-?[0-9]{1,15}$'
         then x.balance_kobo::bigint not between -100000000000000 and 100000000000000
         else true end
    or x.narration is null or char_length(x.narration) > 500 or x.narration ~ '[\x01-\x1f\x7f]'
    or (x.bank_reference is not null and (
      char_length(x.bank_reference) not between 1 and 100 or x.bank_reference ~ '[\x01-\x1f\x7f]'
    ))
    -- Slice 6.4c: the part and kind, each optional; a charge part is a bank charge, a main part
    -- a transaction, and a bank charge is money out.
    or coalesce(x.part, 'whole') not in ('whole', 'main', 'charge')
    or coalesce(x.kind, case when x.part = 'charge' then 'bank_charge' else 'transaction' end)
      not in ('transaction', 'bank_charge')
    or (x.part = 'charge' and coalesce(x.kind, 'bank_charge') <> 'bank_charge')
    or (x.part = 'main' and coalesce(x.kind, 'transaction') <> 'transaction')
    or ((x.kind = 'bank_charge' or x.part = 'charge') and x.direction <> 'debit');
  if found and v_bad is not null then
    raise exception 'Row % of the statement isn''t a valid line.', v_bad using errcode = 'MLBS6';
  end if;
  -- Dates: real calendar days, from 2000 to a week ahead (a value date can run ahead).
  begin
    select min(x."position") into v_bad
    from jsonb_to_recordset(p_lines) as x("position" integer, value_date text)
    where x.value_date::date not between date '2000-01-01' and v_max_date;
  exception when others then
    raise exception 'A date in the statement isn''t a real day.' using errcode = 'MLBS6';
  end;
  if v_bad is not null then
    raise exception 'The date in row % of the statement is out of range.', v_bad using errcode = 'MLBS6';
  end if;
  if (
    select count(*) <> count(distinct (x."position", coalesce(x.part, 'whole')))
    from jsonb_to_recordset(p_lines) as x("position" integer, part text)
  ) then
    raise exception 'Two lines of the statement share a row number.' using errcode = 'MLBS6';
  end if;
  -- A row is one whole line, or exactly a main and a charge line that agree: the same date and
  -- reference, both balances or neither, the main line's balance the charge line's plus the
  -- charge (the balances run on inside the row), and a settlement amount that isn't zero.
  select min(r."position") into v_bad
  from (
    select x."position",
           count(*) filter (where coalesce(x.part, 'whole') = 'whole') as wholes,
           count(*) filter (where x.part = 'main') as mains,
           count(*) filter (where x.part = 'charge') as charges,
           count(distinct x.value_date) as dates,
           count(distinct coalesce(x.bank_reference, '')) as refs,
           count(*) filter (where x.balance_kobo is null) as no_balance,
           max(x.balance_kobo) filter (where x.part = 'main') as main_balance,
           max(x.balance_kobo) filter (where x.part = 'charge') as charge_balance,
           max(x.amount_kobo) filter (where x.part = 'charge') as charge_amount,
           max(case when x.direction = 'credit' then x.amount_kobo::bigint
                    else -(x.amount_kobo::bigint) end) filter (where x.part = 'main') as main_signed
    from jsonb_to_recordset(p_lines) as x(
      "position" integer, part text, value_date text, direction text, amount_kobo text,
      balance_kobo text, bank_reference text
    )
    group by x."position"
  ) r
  where not (r.wholes = 1 and r.mains = 0 and r.charges = 0)
    and not (
      r.wholes = 0 and r.mains = 1 and r.charges = 1 and r.dates = 1 and r.refs = 1
      and r.no_balance in (0, 2)
      and (r.no_balance = 2
        or r.main_balance::bigint = r.charge_balance::bigint + r.charge_amount::bigint)
      and r.main_signed - r.charge_amount::bigint <> 0
    );
  if v_bad is not null then
    raise exception 'Row % of the statement isn''t a valid line.', v_bad using errcode = 'MLBS6';
  end if;

  return query
  with src as (
    select x."position", coalesce(x.part, 'whole') as part,
           coalesce(x.kind, case when x.part = 'charge' then 'bank_charge' else 'transaction' end)
             as kind,
           x.value_date::date as value_date, x.narration, x.direction,
           x.amount_kobo::bigint as amount_kobo, x.balance_kobo::bigint as balance_kobo,
           x.bank_reference,
           case when x.direction = 'credit' then x.amount_kobo::bigint else -(x.amount_kobo::bigint) end
             as signed_kobo
    from jsonb_to_recordset(p_lines) as x(
      "position" integer, part text, kind text, value_date text, narration text, direction text,
      amount_kobo text, balance_kobo text, bank_reference text
    )
  ), rows_in_file as (
    -- The row as the file shows it: its settlement amount and its balance after.
    select s."position", min(s.value_date) as value_date, sum(s.signed_kobo)::bigint as signed_kobo,
           max(s.balance_kobo) filter (where s.part in ('whole', 'charge')) as balance_kobo,
           min(s.bank_reference) as bank_reference
    from src s
    group by s."position"
  ), numbered as (
    select r.*,
           (row_number() over (
             partition by r.value_date, r.signed_kobo, r.balance_kobo, r.bank_reference
             order by r."position"
           ))::integer as occurrence
    from rows_in_file r
  ), hashed as (
    select n."position", n.occurrence,
           encode(sha256(convert_to(
             lower(p_account_id::text) || '|' || to_char(n.value_date, 'YYYY-MM-DD') || '|'
               || n.signed_kobo::text || '|' || coalesce(n.balance_kobo::text, '') || '|'
               || coalesce(n.bank_reference, '') || '|' || n.occurrence::text,
             'UTF8'
           )), 'hex') as row_hash
    from numbered n
  )
  select s."position", s.part, s.kind, s.value_date, s.narration, s.direction, s.amount_kobo,
         s.balance_kobo, s.bank_reference, h.occurrence,
         case when s.part = 'whole' then h.row_hash
              else encode(sha256(convert_to(h.row_hash || '|' || s.part, 'UTF8')), 'hex')
         end,
         h.row_hash
  from src s
  join hashed h on h."position" = s."position";
end;
$$;

revoke all on function private.statement_lines_from_json(uuid, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. The preview and the import (6.4's, keyed by position and part)
-- ---------------------------------------------------------------------------

create or replace function private.preview_statement_import(
  p_organisation_id uuid,
  p_account_id uuid,
  p_sha256 text,
  p_lines jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_statement_editor(p_organisation_id);
  v_imported_on timestamptz;
  v_result jsonb;
begin
  perform private.statement_account_last4(p_organisation_id, p_account_id);
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'The file''s fingerprint is missing.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_lines) > 20000 then
    raise exception 'A statement has at most 20,000 lines.' using errcode = 'MLBS5';
  end if;
  select i.created_at into v_imported_on
  from public.bank_statement_imports i
  where i.organisation_id = p_organisation_id and i.organisation_bank_account_id = p_account_id
    and i.sha256 = p_sha256;
  with given as (
    select g.* from private.statement_lines_from_json(p_account_id, p_lines) g
  ), existing as (
    -- Already imported: the line's own hash, or (a split part) its row stored whole by a 6.4b
    -- import, whose hash is the row's.
    select g."position", g.part, (
             select l.import_id from public.bank_statement_lines l
             where l.organisation_id = p_organisation_id
               and l.organisation_bank_account_id = p_account_id
               and (l.line_hash = g.line_hash
               or (g.part <> 'whole' and l.part = 'whole' and l.line_hash = g.row_hash))
             order by l.created_at
             limit 1
           ) as import_id
    from given g
    where exists (
      select 1 from public.bank_statement_lines l
      where l.organisation_id = p_organisation_id
        and l.organisation_bank_account_id = p_account_id
        and (l.line_hash = g.line_hash
               or (g.part <> 'whole' and l.part = 'whole' and l.line_hash = g.row_hash))
    )
  ), lookalike as (
    select g."position"
    from given g
    where not exists (
        select 1 from existing e where e."position" = g."position" and e.part = g.part
      )
      and exists (
        select 1 from public.bank_statement_lines l
        where l.organisation_id = p_organisation_id
          and l.organisation_bank_account_id = p_account_id
          and l.value_date = g.value_date and l.amount_kobo = g.amount_kobo
          and l.direction = g.direction
          and private.statement_narrations_alike(l.narration, g.narration)
      )
  )
  select jsonb_build_object(
    'already_imported_at', v_imported_on,
    'skipped', (select count(*) from existing),
    'skipped_first_imported_at', (
      select min(i.created_at) from existing e
      join public.bank_statement_imports i
        on i.organisation_id = p_organisation_id and i.id = e.import_id
    ),
    'suspected', (select count(*) from lookalike)
  )
  into v_result;
  return v_result;
end;
$$;

-- As 6.4's, but: p_lines may carry part and kind (slice 6.4c), and p_summary may carry the
-- server's balance_check ('ok', 'failed' or 'none') and balance_failed_rows (row numbers). The
-- stored check is the database's (opening + credits − debits = closing) made worse, never
-- better, by the server's: 'failed' from the server stays 'failed'.
create or replace function private.record_statement_import(
  p_organisation_id uuid,
  p_account_id uuid,
  p_import_id uuid,
  p_actor uuid,
  p_file_ext text,
  p_size_bytes integer,
  p_sha256 text,
  p_format jsonb,
  p_summary jsonb,
  p_lines jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_last4 text;
  v_file_last4 text := nullif(p_summary ->> 'file_account_last4', '');
  v_path text;
  v_mime text;
  v_size bigint;
  v_type text;
  v_previous timestamptz;
  v_format_id uuid;
  v_format_name text := btrim(coalesce(p_format ->> 'name', ''));
  v_format_kind text := p_format ->> 'kind';
  v_template_id text := nullif(p_format ->> 'template_id', '');
  v_column_map jsonb := p_format -> 'column_map';
  v_opening text := nullif(p_summary ->> 'opening_balance_kobo', '');
  v_closing text := nullif(p_summary ->> 'closing_balance_kobo', '');
  v_refused_rows jsonb := coalesce(p_summary -> 'refused_rows', '[]'::jsonb);
  v_server_check text := nullif(p_summary ->> 'balance_check', '');
  v_failed_json jsonb := coalesce(p_summary -> 'balance_failed_rows', '[]'::jsonb);
  v_failed_rows integer[];
  v_refused_count integer;
  v_non_tx integer;
  v_stats record;
  v_check text;
  v_inserted integer;
  v_suspected integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server records statement imports.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_account_id is null or p_import_id is null
    or p_actor is null then
    raise exception 'Name the company, the account, the import and who imported it.'
      using errcode = '22023';
  end if;
  if p_file_ext is null or p_file_ext not in ('csv', 'xlsx')
    or p_size_bytes is null or p_size_bytes not between 1 and 10485760
    or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'A statement is a CSV or XLSX file of 10 MB or less.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
      and m.role in ('owner', 'finance')
  ) then
    raise exception 'Only the owner or Finance can import bank statements.' using errcode = '42501';
  end if;

  -- Imports into one account take turns, so two overlapping files can't both add a line.
  perform pg_advisory_xact_lock(hashtextextended('bank_statement_account:' || p_account_id::text, 0));
  v_last4 := private.statement_account_last4(p_organisation_id, p_account_id);
  if v_file_last4 is not null and (v_file_last4 !~ '^[0-9]{4}$' or v_file_last4 <> v_last4) then
    raise exception 'This statement is for another account (ending %). Choose the account ending % or the right file.',
      case when v_file_last4 ~ '^[0-9]{4}$' then v_file_last4 else '????' end, v_last4
      using errcode = 'MLBS2';
  end if;

  v_mime := case p_file_ext
    when 'csv' then 'text/csv'
    else 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  end;
  v_path := p_organisation_id::text || '/' || p_account_id::text || '/' || p_import_id::text
    || '.' || p_file_ext;
  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype'
  into v_size, v_type
  from storage.objects o
  where o.bucket_id = 'bank-statements' and o.name = v_path;
  if not found then
    raise exception 'The statement didn''t arrive. Choose the file again.' using errcode = 'MLBS3';
  end if;
  if v_size is distinct from p_size_bytes::bigint or v_type is distinct from v_mime then
    raise exception 'The statement doesn''t match the file chosen. Choose it again.'
      using errcode = 'MLBS3';
  end if;

  select i.created_at into v_previous
  from public.bank_statement_imports i
  where i.organisation_id = p_organisation_id and i.organisation_bank_account_id = p_account_id
    and i.sha256 = p_sha256;
  if found then
    raise exception 'This file was already imported on %. Nothing was added.',
      to_char(v_previous at time zone 'Africa/Lagos', 'FMDD Mon YYYY')
      using errcode = 'MLBS4';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'The file has no statement lines to import.' using errcode = 'MLBS5';
  end if;
  if jsonb_array_length(p_lines) > 20000 then
    raise exception 'A statement has at most 20,000 lines. Export a shorter period.'
      using errcode = 'MLBS5';
  end if;

  -- The format.
  if v_format_kind is null or v_format_kind not in ('generic', 'template')
    or (v_format_kind = 'template') <> (v_template_id is not null)
    or v_column_map is null or jsonb_typeof(v_column_map) <> 'object'
    or octet_length(v_column_map::text) > 8192
    or char_length(v_format_name) not between 1 and 80
    or v_format_name ~ '[\x01-\x1f\x7f-\x9f<>]' or v_format_name ~ '[0-9]{10}' then
    raise exception 'The statement''s format isn''t valid. Map the columns again.'
      using errcode = 'MLBS6';
  end if;

  -- The summary the server worked out.
  if (v_opening is null) <> (v_closing is null)
    or (v_opening is not null and (v_opening !~ '^-?[0-9]{1,15}$' or v_closing !~ '^-?[0-9]{1,15}$'))
    or jsonb_typeof(v_refused_rows) <> 'array' or jsonb_array_length(v_refused_rows) > 200
    or octet_length(v_refused_rows::text) > 65536
    or coalesce(p_summary ->> 'refused_count', '') !~ '^[0-9]{1,6}$'
    or coalesce(p_summary ->> 'non_transaction_count', '') !~ '^[0-9]{1,7}$'
    or (v_server_check is not null and v_server_check not in ('ok', 'failed', 'none'))
    or jsonb_typeof(v_failed_json) <> 'array' then
    raise exception 'The statement''s summary isn''t valid.' using errcode = 'MLBS6';
  end if;
  -- Only once it is known to be an array (OR doesn't promise to test the type first).
  if jsonb_array_length(v_failed_json) > 200 or exists (
    select 1 from jsonb_array_elements(v_failed_json) e
    where jsonb_typeof(e) <> 'number' or e::text !~ '^[1-9][0-9]{0,6}$'
  ) then
    raise exception 'The statement''s summary isn''t valid.' using errcode = 'MLBS6';
  end if;
  v_refused_count := (p_summary ->> 'refused_count')::integer;
  v_non_tx := (p_summary ->> 'non_transaction_count')::integer;
  select coalesce(array_agg(distinct e::text::integer order by e::text::integer), '{}')
  into v_failed_rows
  from jsonb_array_elements(v_failed_json) e;
  if v_refused_count < jsonb_array_length(v_refused_rows) or exists (
    select 1 from jsonb_array_elements(v_refused_rows) r
    where jsonb_typeof(r) <> 'object'
      or coalesce(r ->> 'row', '') !~ '^[0-9]{1,7}$'
      or char_length(coalesce(r ->> 'message', '')) not between 1 and 300
      or char_length(coalesce(r ->> 'column', '')) > 60
      or (r ->> 'message') ~ '[\x01-\x1f\x7f-\x9f<>]'
      or (r ->> 'message') ~ '[0-9]{10}' or coalesce(r ->> 'column', '') ~ '[0-9]{10}'
  ) then
    raise exception 'The statement''s refused rows aren''t valid.' using errcode = 'MLBS6';
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.statement_import', p_import_id::text, true);

  select f.id into v_format_id
  from public.statement_formats f
  where f.organisation_id = p_organisation_id and f.organisation_bank_account_id = p_account_id
    and f.kind = v_format_kind and f.template_id is not distinct from v_template_id
    and f.column_map = v_column_map
  order by f.created_at desc
  limit 1;
  if v_format_id is null then
    insert into public.statement_formats (
      organisation_id, organisation_bank_account_id, name, kind, template_id, column_map, created_by
    )
    values (
      p_organisation_id, p_account_id, v_format_name, v_format_kind, v_template_id, v_column_map,
      p_actor
    )
    returning id into v_format_id;
    insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
    values (
      p_organisation_id, p_actor, 'billing.statement_format_saved', 'statement_formats',
      v_format_id, null,
      jsonb_build_object(
        'account_id', p_account_id, 'name', v_format_name, 'kind', v_format_kind,
        'template_id', v_template_id
      )
    );
  end if;

  -- Counts and totals over every line read; skipped and suspected against earlier imports.
  with given as (
    select g.* from private.statement_lines_from_json(p_account_id, p_lines) g
  ), flagged as (
    select g.*,
           exists (
             select 1 from public.bank_statement_lines l
             where l.organisation_id = p_organisation_id
               and l.organisation_bank_account_id = p_account_id
               and (l.line_hash = g.line_hash
               or (g.part <> 'whole' and l.part = 'whole' and l.line_hash = g.row_hash))
           ) as skipped,
           exists (
             select 1 from public.bank_statement_lines l
             where l.organisation_id = p_organisation_id
               and l.organisation_bank_account_id = p_account_id
               and l.value_date = g.value_date and l.amount_kobo = g.amount_kobo
               and l.direction = g.direction
               and private.statement_narrations_alike(l.narration, g.narration)
           ) as lookalike
    from given g
  )
  select count(*)::integer as lines_read,
         count(*) filter (where f.direction = 'credit')::integer as credit_count,
         coalesce(sum(f.amount_kobo) filter (where f.direction = 'credit'), 0)::bigint as credit_total,
         count(*) filter (where f.direction = 'debit')::integer as debit_count,
         coalesce(sum(f.amount_kobo) filter (where f.direction = 'debit'), 0)::bigint as debit_total,
         count(*) filter (where f.skipped)::integer as skipped_count,
         count(*) filter (where not f.skipped and f.lookalike)::integer as suspected_count,
         min(f.value_date) as period_from,
         max(f.value_date) as period_to
  into v_stats
  from flagged f;

  -- The database's check, made worse (never better) by the server's per-row check.
  v_check := case
    when v_opening is null then
      case when v_server_check = 'failed' or cardinality(v_failed_rows) > 0 then 'failed'
        else 'none' end
    when v_opening::bigint + v_stats.credit_total - v_stats.debit_total = v_closing::bigint
      and coalesce(v_server_check, 'ok') <> 'failed'
      and cardinality(v_failed_rows) = 0 then 'ok'
    else 'failed'
  end;

  insert into public.bank_statement_imports (
    id, organisation_id, organisation_bank_account_id, format_id, file_path, file_ext, size_bytes,
    sha256, status, period_from, period_to, lines_read, credit_count, credit_total_kobo,
    debit_count, debit_total_kobo, inserted_count, skipped_count, suspected_count, refused_count,
    refused_rows, non_transaction_count, opening_balance_kobo, closing_balance_kobo,
    balance_check, balance_failed_rows, imported_by
  )
  values (
    p_import_id, p_organisation_id, p_account_id, v_format_id, v_path, p_file_ext, p_size_bytes,
    p_sha256, 'done', v_stats.period_from, v_stats.period_to, v_stats.lines_read,
    v_stats.credit_count, v_stats.credit_total, v_stats.debit_count, v_stats.debit_total,
    v_stats.lines_read - v_stats.skipped_count, v_stats.skipped_count, v_stats.suspected_count,
    v_refused_count, v_refused_rows, v_non_tx, v_opening::bigint, v_closing::bigint, v_check,
    v_failed_rows, p_actor
  );

  -- The line rows: new ones only, lookalikes of earlier imports' lines held for review.
  with given as (
    select g.* from private.statement_lines_from_json(p_account_id, p_lines) g
  ), fresh as (
    select g.* from given g
    where not exists (
      select 1 from public.bank_statement_lines l
      where l.organisation_id = p_organisation_id
        and l.organisation_bank_account_id = p_account_id
        and (l.line_hash = g.line_hash
               or (g.part <> 'whole' and l.part = 'whole' and l.line_hash = g.row_hash))
    )
  )
  insert into public.bank_statement_lines (
    organisation_id, import_id, organisation_bank_account_id, "position", part, kind, value_date,
    narration, direction, amount_kobo, balance_kobo, bank_reference, occurrence, line_hash,
    status, duplicate_of_line_id
  )
  select p_organisation_id, p_import_id, p_account_id, f."position", f.part, f.kind, f.value_date,
         f.narration, f.direction, f.amount_kobo, f.balance_kobo, f.bank_reference, f.occurrence,
         f.line_hash,
         case when d.id is null then 'new' else 'suspected_duplicate' end, d.id
  from fresh f
  left join lateral (
    select l.id
    from public.bank_statement_lines l
    where l.organisation_id = p_organisation_id
      and l.organisation_bank_account_id = p_account_id
      and l.import_id <> p_import_id
      and l.value_date = f.value_date and l.amount_kobo = f.amount_kobo
      and l.direction = f.direction
      and private.statement_narrations_alike(l.narration, f.narration)
    order by l.created_at, l."position", l.part
    limit 1
  ) d on true
  order by f."position", f.part desc;
  get diagnostics v_inserted = row_count;

  select count(*)::integer into v_suspected
  from public.bank_statement_lines l
  where l.organisation_id = p_organisation_id and l.import_id = p_import_id
    and l.status = 'suspected_duplicate';

  if v_inserted <> v_stats.lines_read - v_stats.skipped_count
    or v_suspected <> v_stats.suspected_count then
    raise exception 'The statement''s lines didn''t add up. Nothing was imported.' using errcode = 'MLBS6';
  end if;
  perform set_config('metalira.statement_import', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'billing.statement_imported', 'bank_statement_imports',
    p_import_id, null,
    jsonb_build_object(
      'account_id', p_account_id, 'format_id', v_format_id, 'file_ext', p_file_ext,
      'size_bytes', p_size_bytes, 'sha256', p_sha256,
      'period_from', v_stats.period_from, 'period_to', v_stats.period_to,
      'lines_read', v_stats.lines_read, 'credit_count', v_stats.credit_count,
      'credit_total_kobo', v_stats.credit_total::text, 'debit_count', v_stats.debit_count,
      'debit_total_kobo', v_stats.debit_total::text, 'inserted', v_inserted,
      'skipped', v_stats.skipped_count, 'suspected', v_suspected,
      'refused', v_refused_count, 'balance_check', v_check,
      'balance_failed_rows', cardinality(v_failed_rows)
    )
  );

  return jsonb_build_object(
    'import_id', p_import_id,
    'format_id', v_format_id,
    'lines_read', v_stats.lines_read,
    'inserted', v_inserted,
    'skipped', v_stats.skipped_count,
    'suspected', v_suspected,
    'balance_check', v_check
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Payout debits: transaction lines only (6.9's, unchanged but the kind)
-- ---------------------------------------------------------------------------

create or replace function private.auto_match_payout_debits(p_organisation_id uuid, p_import_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_found jsonb := '[]'::jsonb;
  v_line record;
  v_t record;
  v_checked integer := 0;
  v_matched integer := 0;
  v_pick jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server matches payout debits on its own.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_import_id is null then
    raise exception 'Name the company and the import.' using errcode = '22023';
  end if;
  perform private.payout_match_lock(p_organisation_id);

  for v_line in
    select l.id, l.value_date, l.amount_kobo, l.narration
    from public.bank_statement_lines l
    where l.organisation_id = p_organisation_id and l.import_id = p_import_id
      and l.direction = 'debit' and l.status = 'new' and l.kind = 'transaction'
    order by l."position", l.part desc
  loop
    v_checked := v_checked + 1;
    select t.* into v_t
    from private.payout_exact_target(
      p_organisation_id, v_line.value_date, v_line.amount_kobo, v_line.narration
    ) t;
    if found then
      v_found := v_found || jsonb_build_array(jsonb_build_object(
        'line_id', v_line.id, 'basis', v_t.basis, 'target_id', v_t.target_id,
        'file_id', v_t.file_id
      ));
    end if;
  end loop;

  -- Two debits on one file (a total and anything in that file) or on one item: neither is sure.
  for v_pick in
    select f
    from jsonb_array_elements(v_found) f
    where not exists (
      select 1 from jsonb_array_elements(v_found) g
      where g ->> 'line_id' <> f ->> 'line_id'
        and (
          g ->> 'target_id' = f ->> 'target_id'
          or (g ->> 'file_id' = f ->> 'file_id'
            and (g ->> 'basis' in ('batch_total', 'supplement_total')
              or f ->> 'basis' in ('batch_total', 'supplement_total')))
        )
    )
  loop
    begin
      perform private.apply_payout_match(
        p_organisation_id, (v_pick ->> 'line_id')::uuid, v_pick ->> 'basis',
        (v_pick ->> 'target_id')::uuid, null,
        case v_pick ->> 'basis'
          when 'batch_total' then 'Exact match: the bank file''s total, within 10 days of the file'
          when 'supplement_total' then 'Exact match: the supplementary file''s total, within 10 days of the file'
          else 'Exact match: the worker''s pay and staff ID or file reference, within 10 days of the file'
        end
      );
      v_matched := v_matched + 1;
    exception when sqlstate 'MLPM1' or sqlstate 'MLPM2' or sqlstate 'MLPM3' or sqlstate 'MLPM5'
      or sqlstate 'MLPM9' then
      -- Left for a person.
      null;
    end;
  end loop;

  return jsonb_build_object('checked', v_checked, 'matched', v_matched);
end;
$$;
