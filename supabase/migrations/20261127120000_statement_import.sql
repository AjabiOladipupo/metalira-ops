-- Slice 6.4: bank statement import (docs/PHASE_6.md 6.4, decisions 22 to 25, "Statement lines
-- (6.4)"; CLAUDE.md rules 1, 2, 4, 6 and 9).
--
-- The company exports a statement from its own bank (CSV or XLSX) and uploads it. Metalira reads
-- every line; nothing calls a bank or payment API (rule 6). Matching credits to invoices is 6.5
-- and debits to payroll files 6.9.
--
-- 1. statement_formats: how one company account's export is laid out (a column map: header row,
--    date column and day/month order, narration, money as credit + debit, one signed amount or
--    amount + DR/CR, balance, reference; src/lib/billing/statement-format.ts). kind 'generic' is
--    the person's own mapping; kind 'template' names a bank template in code
--    (src/server/business/collections/statement-formats/), so adding one needs no schema change.
--    Written only by record_statement_import, insert-only; an identical map is reused.
-- 2. bank_statement_imports: one per file imported. The file's SHA-256 is unique per account, so
--    the same file is refused the second time (MLBS4). Counts and totals over every line read,
--    lines skipped as already imported, suspected duplicates, refused rows with their reasons
--    (row and column only, never cell text), rows that hold no transaction, the period, opening
--    and closing balance and the balance check. Insert-only.
-- 3. bank_statement_lines: insert-only lines (rule 4). value_date, narration, direction, amount
--    in kobo (> 0) with currency, balance (may be negative), bank_reference, occurrence and
--    line_hash, unique per account, worked out here from the lines given (never trusted from the
--    caller; src/lib/billing/statement-dedupe.ts is the twin). A line whose hash exists is
--    skipped; a line with the same account, date, direction, amount and narration as an earlier
--    import's line but another hash is stored as suspected_duplicate, pointing at it. Only status
--    moves (suspected_duplicate -> new or ignored; new -> ignored; 6.5 adds matched), only
--    through the functions below, with a reason and an actor.
-- 4. Personal data (rule 9): narrations name payers and, on debits, workers and account numbers.
--    Lines and formats are read by owner and finance only; admin reads import summaries (counts
--    and totals) only; nobody else reads anything. No row audit trigger on these tables: the
--    functions write their own audit events with ids, counts and totals, never a narration or a
--    reference. The file's own account number never reaches the database: the server sends only
--    its last four digits, checked against the chosen account (MLBS2).
-- 5. Bucket bank-statements: private, CSV and XLSX, 10 MB, no Storage policy (the 5.4 pattern).
--    The browser uploads with a signed upload token for one path
--    {organisation_id}/{account_id}/{import_id}.{ext}; the server reads the object back, checks
--    its bytes, parses it and records it with the secret key. Uploads that never become an import
--    are swept daily (orphan_statement_objects).
-- 6. Functions: record_statement_import (secret key, naming the user), preview_statement_import
--    (owner, finance: what an import would skip and hold, writes nothing),
--    resolve_suspected_duplicate and ignore_statement_line (owner, finance, with a reason).
--
-- Refusals: MLBS1 (account), MLBS2 (last-4 mismatch), MLBS3 (upload missing or changed), MLBS4
-- (file already imported), MLBS5 (no lines, or more than 20,000), MLBS6 (a line or format that
-- isn't valid), MLBS7 (lines, imports and formats are kept as written), MLBS8 (a status change
-- that isn't allowed), MLBS9 (reason).

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table public.statement_formats (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  organisation_bank_account_id uuid not null,
  name text not null
    constraint statement_formats_name_text check (
      name = btrim(name) and char_length(name) between 1 and 80
      and name !~ '[\x01-\x1f\x7f-\x9f<>]' and name !~ '[0-9]{10}'
    ),
  kind text not null constraint statement_formats_kind_value check (kind in ('generic', 'template')),
  template_id text
    constraint statement_formats_template_id_text check (template_id ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  column_map jsonb not null
    constraint statement_formats_column_map_shape check (
      jsonb_typeof(column_map) = 'object' and octet_length(column_map::text) <= 8192
    ),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint statement_formats_organisation_id_id_key unique (organisation_id, id),
  constraint statement_formats_account_fkey foreign key (organisation_id, organisation_bank_account_id)
    references public.organisation_bank_accounts (organisation_id, id),
  constraint statement_formats_template_kind check ((kind = 'template') = (template_id is not null))
);

create index statement_formats_account_idx
  on public.statement_formats (organisation_id, organisation_bank_account_id, created_at desc);

comment on table public.statement_formats is
  'How a company account''s statement export is laid out (slice 6.4): the person''s generic column map, or a bank template by id. Written only by record_statement_import; insert-only.';

create table public.bank_statement_imports (
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  organisation_bank_account_id uuid not null,
  format_id uuid not null,
  file_path text not null,
  file_ext text not null constraint bank_statement_imports_ext check (file_ext in ('csv', 'xlsx')),
  size_bytes integer not null
    constraint bank_statement_imports_size check (size_bytes between 1 and 10485760),
  sha256 text not null constraint bank_statement_imports_sha check (sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'done'
    constraint bank_statement_imports_status_value check (status in ('processing', 'done', 'refused')),
  period_from date not null,
  period_to date not null,
  lines_read integer not null constraint bank_statement_imports_lines_read check (lines_read between 1 and 20000),
  credit_count integer not null constraint bank_statement_imports_credit_count check (credit_count >= 0),
  credit_total_kobo bigint not null constraint bank_statement_imports_credit_total check (credit_total_kobo >= 0),
  debit_count integer not null constraint bank_statement_imports_debit_count check (debit_count >= 0),
  debit_total_kobo bigint not null constraint bank_statement_imports_debit_total check (debit_total_kobo >= 0),
  currency text not null default 'NGN' constraint bank_statement_imports_currency check (currency = 'NGN'),
  inserted_count integer not null constraint bank_statement_imports_inserted check (inserted_count >= 0),
  skipped_count integer not null constraint bank_statement_imports_skipped check (skipped_count >= 0),
  suspected_count integer not null constraint bank_statement_imports_suspected check (suspected_count >= 0),
  refused_count integer not null constraint bank_statement_imports_refused check (refused_count >= 0),
  -- Up to 200 refused rows: {row, column, message}. Messages name the row and column, never the
  -- cell's text.
  refused_rows jsonb not null default '[]'::jsonb
    constraint bank_statement_imports_refused_rows check (
      jsonb_typeof(refused_rows) = 'array' and jsonb_array_length(refused_rows) <= 200
      and octet_length(refused_rows::text) <= 65536
    ),
  non_transaction_count integer not null
    constraint bank_statement_imports_non_transaction check (non_transaction_count >= 0),
  opening_balance_kobo bigint,
  closing_balance_kobo bigint,
  balance_check text not null
    constraint bank_statement_imports_balance_check_value check (balance_check in ('ok', 'failed', 'none')),
  imported_by uuid not null,
  created_at timestamptz not null default now(),
  constraint bank_statement_imports_organisation_id_id_key unique (organisation_id, id),
  constraint bank_statement_imports_account_fkey foreign key (organisation_id, organisation_bank_account_id)
    references public.organisation_bank_accounts (organisation_id, id),
  constraint bank_statement_imports_format_fkey foreign key (organisation_id, format_id)
    references public.statement_formats (organisation_id, id),
  constraint bank_statement_imports_sha_key unique (organisation_id, organisation_bank_account_id, sha256),
  constraint bank_statement_imports_path_key unique (file_path),
  constraint bank_statement_imports_path check (
    file_path = organisation_id::text || '/' || organisation_bank_account_id::text || '/' || id::text
      || '.' || file_ext
  ),
  constraint bank_statement_imports_period check (period_from <= period_to),
  constraint bank_statement_imports_counts check (
    credit_count + debit_count = lines_read and inserted_count + skipped_count = lines_read
    and suspected_count <= inserted_count
  ),
  constraint bank_statement_imports_balances check (
    (balance_check = 'none') = (opening_balance_kobo is null and closing_balance_kobo is null)
    and (opening_balance_kobo is null) = (closing_balance_kobo is null)
  )
);

create index bank_statement_imports_account_idx
  on public.bank_statement_imports (organisation_id, organisation_bank_account_id, created_at desc);
create index bank_statement_imports_org_idx
  on public.bank_statement_imports (organisation_id, created_at desc);

comment on column public.bank_statement_imports.credit_total_kobo is
  'Sum of every credit line read from the file, lines skipped as already imported included (it checks the file''s balances). Never add these across imports: sum bank_statement_lines instead.';
comment on column public.bank_statement_imports.debit_total_kobo is
  'Sum of every debit line read from the file, skipped lines included. Never add these across imports: sum bank_statement_lines instead.';

comment on table public.bank_statement_imports is
  'One per bank statement file imported (slice 6.4): the file in the private bank-statements bucket, its SHA-256 (unique per account), counts and totals. Written only by record_statement_import; insert-only. Admin reads these summaries; lines are owner and finance only.';

create table public.bank_statement_lines (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  import_id uuid not null,
  organisation_bank_account_id uuid not null,
  -- The row number in the file (header included), for "row 14".
  position integer not null constraint bank_statement_lines_position check (position between 1 and 1000000),
  value_date date not null,
  narration text not null
    constraint bank_statement_lines_narration_text check (
      char_length(narration) <= 500 and narration !~ '[\x01-\x1f\x7f]'
    ),
  direction text not null constraint bank_statement_lines_direction_value check (direction in ('credit', 'debit')),
  amount_kobo bigint not null
    constraint bank_statement_lines_amount check (amount_kobo > 0 and amount_kobo <= 100000000000000),
  currency text not null default 'NGN' constraint bank_statement_lines_currency check (currency = 'NGN'),
  balance_kobo bigint
    constraint bank_statement_lines_balance check (balance_kobo between -100000000000000 and 100000000000000),
  bank_reference text
    constraint bank_statement_lines_reference_text check (
      char_length(bank_reference) between 1 and 100 and bank_reference !~ '[\x01-\x1f\x7f]'
    ),
  occurrence integer not null constraint bank_statement_lines_occurrence check (occurrence >= 1),
  line_hash text not null constraint bank_statement_lines_hash check (line_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'new'
    constraint bank_statement_lines_status_value check (
      status in ('new', 'suspected_duplicate', 'matched', 'ignored')
    ),
  duplicate_of_line_id uuid,
  -- The last status change: why, by whom, when (the full history is in audit_log).
  status_reason text
    constraint bank_statement_lines_status_reason_text check (
      char_length(status_reason) between 1 and 500
      and status_reason !~ '[\x01-\x1f\x7f-\x9f<>]' and status_reason !~ '[0-9]{10}'
    ),
  status_by uuid,
  status_at timestamptz,
  created_at timestamptz not null default now(),
  constraint bank_statement_lines_organisation_id_id_key unique (organisation_id, id),
  constraint bank_statement_lines_import_fkey foreign key (organisation_id, import_id)
    references public.bank_statement_imports (organisation_id, id),
  constraint bank_statement_lines_account_fkey foreign key (organisation_id, organisation_bank_account_id)
    references public.organisation_bank_accounts (organisation_id, id),
  constraint bank_statement_lines_duplicate_fkey foreign key (organisation_id, duplicate_of_line_id)
    references public.bank_statement_lines (organisation_id, id),
  constraint bank_statement_lines_hash_key unique (organisation_id, organisation_bank_account_id, line_hash),
  constraint bank_statement_lines_position_key unique (import_id, position),
  constraint bank_statement_lines_duplicate_status check (
    status <> 'suspected_duplicate' or duplicate_of_line_id is not null
  )
);

create index bank_statement_lines_import_idx
  on public.bank_statement_lines (organisation_id, import_id, position);
create index bank_statement_lines_lookalike_idx
  on public.bank_statement_lines (organisation_id, organisation_bank_account_id, value_date, amount_kobo);
create index bank_statement_lines_status_idx
  on public.bank_statement_lines (organisation_id, status)
  where status in ('new', 'suspected_duplicate');
create index bank_statement_lines_duplicate_idx
  on public.bank_statement_lines (organisation_id, duplicate_of_line_id)
  where duplicate_of_line_id is not null;

comment on table public.bank_statement_lines is
  'Bank statement lines (slice 6.4), insert-only: only status moves, through resolve_suspected_duplicate and ignore_statement_line (6.5 adds matched). Narrations name payers and workers: owner and finance read them; they never reach audit_log or logs.';

-- ---------------------------------------------------------------------------
-- 2. Guards (every role, the secret key and the database owner included; ENABLE ALWAYS)
-- ---------------------------------------------------------------------------

-- Rows are written only inside record_statement_import, which names the import it is writing in
-- the transaction-local flag metalira.statement_import.
create function private.statement_formats_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT'
    or coalesce(current_setting('metalira.statement_import', true), '') = '' then
    raise exception 'Statement formats are kept as written.' using errcode = 'MLBS7';
  end if;
  new.created_at := now();
  return new;
end;
$$;

revoke all on function private.statement_formats_guard() from public, anon, authenticated;

create trigger statement_formats_guard
  before insert or update or delete on public.statement_formats
  for each row execute function private.statement_formats_guard();

create function private.bank_statement_imports_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT'
    or coalesce(current_setting('metalira.statement_import', true), '') <> new.id::text then
    raise exception 'Statement imports are kept as written.' using errcode = 'MLBS7';
  end if;
  new.currency := 'NGN';
  new.created_at := now();
  return new;
end;
$$;

revoke all on function private.bank_statement_imports_guard() from public, anon, authenticated;

create trigger bank_statement_imports_guard
  before insert or update or delete on public.bank_statement_imports
  for each row execute function private.bank_statement_imports_guard();

-- Lines: inserted only by their import; afterwards only the status columns change, only inside
-- a status function (flag metalira.statement_line_change = the line's id), only by an allowed
-- move.
create function private.bank_statement_lines_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_keep constant text[] := array['status', 'status_reason', 'status_by', 'status_at'];
begin
  if tg_op = 'INSERT' then
    if coalesce(current_setting('metalira.statement_import', true), '') <> new.import_id::text then
      raise exception 'Statement lines are written only by their import.' using errcode = 'MLBS7';
    end if;
    new.currency := 'NGN';
    new.status_reason := null;
    new.status_by := null;
    new.status_at := null;
    new.created_at := now();
    return new;
  end if;
  if tg_op = 'DELETE'
    or coalesce(current_setting('metalira.statement_line_change', true), '') <> old.id::text
    or (to_jsonb(new) - v_keep) is distinct from (to_jsonb(old) - v_keep) then
    raise exception 'Statement lines are kept as imported. Ignore a line with a reason instead.'
      using errcode = 'MLBS7';
  end if;
  if not (
    (old.status = 'suspected_duplicate' and new.status in ('new', 'ignored'))
    or (old.status = 'new' and new.status = 'ignored')
  ) then
    raise exception 'That line''s status can''t change that way.' using errcode = 'MLBS8';
  end if;
  new.status_at := now();
  return new;
end;
$$;

revoke all on function private.bank_statement_lines_guard() from public, anon, authenticated;

create trigger bank_statement_lines_guard
  before insert or update or delete on public.bank_statement_lines
  for each row execute function private.bank_statement_lines_guard();

-- TRUNCATE skips row triggers: refuse it.
create function private.bank_statements_no_truncate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Bank statements are kept.' using errcode = 'MLBS7';
end;
$$;

revoke all on function private.bank_statements_no_truncate() from public, anon, authenticated;

create trigger statement_formats_no_truncate before truncate on public.statement_formats
  for each statement execute function private.bank_statements_no_truncate();
create trigger bank_statement_imports_no_truncate before truncate on public.bank_statement_imports
  for each statement execute function private.bank_statements_no_truncate();
create trigger bank_statement_lines_no_truncate before truncate on public.bank_statement_lines
  for each statement execute function private.bank_statements_no_truncate();

-- session_replication_role = replica doesn't skip them.
alter table public.statement_formats enable always trigger statement_formats_guard;
alter table public.bank_statement_imports enable always trigger bank_statement_imports_guard;
alter table public.bank_statement_lines enable always trigger bank_statement_lines_guard;
alter table public.statement_formats enable always trigger statement_formats_no_truncate;
alter table public.bank_statement_imports enable always trigger bank_statement_imports_no_truncate;
alter table public.bank_statement_lines enable always trigger bank_statement_lines_no_truncate;

-- ---------------------------------------------------------------------------
-- 3. Row-level security and grants: nobody writes directly
-- ---------------------------------------------------------------------------

alter table public.statement_formats enable row level security;
alter table public.bank_statement_imports enable row level security;
alter table public.bank_statement_lines enable row level security;

create policy statement_formats_select on public.statement_formats
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'finance'])));
-- Import summaries (counts, totals, refusal reasons by row): admin too.
create policy bank_statement_imports_select on public.bank_statement_imports
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance'])));
create policy bank_statement_lines_select on public.bank_statement_lines
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'finance'])));

revoke all on table public.statement_formats, public.bank_statement_imports,
  public.bank_statement_lines
  from anon, authenticated, service_role;
grant select on table public.statement_formats, public.bank_statement_imports,
  public.bank_statement_lines
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Bucket
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'bank-statements',
  'bank-statements',
  false,
  10485760,
  array['text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- 5. Helpers
-- ---------------------------------------------------------------------------

-- The narration as compared for suspected duplicates (mirrors narrationKey in
-- src/lib/billing/statement-dedupe.ts): upper case, runs of spaces, slashes and dashes folded.
create function private.statement_narration_key(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select btrim(regexp_replace(upper(coalesce(p, '')), '[[:space:]/\\-]+', ' ', 'g'))
$$;

revoke all on function private.statement_narration_key(text) from public, anon, authenticated;

-- Two narrations are alike for suspected duplicates when their keys are equal, or one is the
-- start of the other and the shorter has at least 8 characters: banks shorten or cut narrations
-- between channels (money review M4). Only ever holds a line for review; never drops one.
create function private.statement_narrations_alike(p_a text, p_b text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  with k as (
    select private.statement_narration_key(p_a) as a, private.statement_narration_key(p_b) as b
  )
  select k.a = k.b
    or (least(char_length(k.a), char_length(k.b)) >= 8
      and (left(k.a, char_length(k.b)) = k.b or left(k.b, char_length(k.a)) = k.a))
  from k
$$;

revoke all on function private.statement_narrations_alike(text, text) from public, anon, authenticated;

-- The lines of a file as given by the server, checked, with their occurrence and line_hash
-- worked out here (mirrors hashStatementLines). Raises MLBS6 on the first line that isn't valid,
-- by its row number only. Amounts arrive as digit strings and become bigint here; no maths but
-- the sign.
create function private.statement_lines_from_json(p_account_id uuid, p_lines jsonb)
returns table (
  "position" integer,
  value_date date,
  narration text,
  direction text,
  amount_kobo bigint,
  balance_kobo bigint,
  bank_reference text,
  occurrence integer,
  line_hash text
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
    "position" integer, value_date text, narration text, direction text, amount_kobo text,
    balance_kobo text, bank_reference text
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
    ));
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
    select count(*) <> count(distinct x."position")
    from jsonb_to_recordset(p_lines) as x("position" integer)
  ) then
    raise exception 'Two lines of the statement share a row number.' using errcode = 'MLBS6';
  end if;

  return query
  with src as (
    select x."position", x.value_date::date as value_date, x.narration, x.direction,
           x.amount_kobo::bigint as amount_kobo, x.balance_kobo::bigint as balance_kobo,
           x.bank_reference,
           case when x.direction = 'credit' then x.amount_kobo::bigint else -(x.amount_kobo::bigint) end
             as signed_kobo
    from jsonb_to_recordset(p_lines) as x(
      "position" integer, value_date text, narration text, direction text, amount_kobo text,
      balance_kobo text, bank_reference text
    )
  ), numbered as (
    select s.*,
           (row_number() over (
             partition by s.value_date, s.signed_kobo, s.balance_kobo, s.bank_reference
             order by s."position"
           ))::integer as occurrence
    from src s
  )
  select n."position", n.value_date, n.narration, n.direction, n.amount_kobo, n.balance_kobo,
         n.bank_reference, n.occurrence,
         encode(sha256(convert_to(
           lower(p_account_id::text) || '|' || to_char(n.value_date, 'YYYY-MM-DD') || '|'
             || n.signed_kobo::text || '|' || coalesce(n.balance_kobo::text, '') || '|'
             || coalesce(n.bank_reference, '') || '|' || n.occurrence::text,
           'UTF8'
         )), 'hex')
  from numbered n;
end;
$$;

revoke all on function private.statement_lines_from_json(uuid, jsonb) from public, anon, authenticated;

-- Owner or finance of the organisation, in a trusted session.
create function private.require_statement_editor(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance']) then
    raise exception 'Only the owner or Finance can import bank statements.' using errcode = '42501';
  end if;
  return v_uid;
end;
$$;

revoke all on function private.require_statement_editor(uuid) from public, anon, authenticated;

-- An account of the organisation that a statement may belong to (active or retired: a credit
-- into a retired account still counts). Returns its last four digits.
create function private.statement_account_last4(p_organisation_id uuid, p_account_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_last4 text;
begin
  select a.bank_account_last4 into v_last4
  from public.organisation_bank_accounts a
  where a.organisation_id = p_organisation_id and a.id = p_account_id
    and a.status in ('active', 'retired');
  if v_last4 is null then
    raise exception 'Choose one of the company''s bank accounts in use or retired.'
      using errcode = 'MLBS1';
  end if;
  return v_last4;
end;
$$;

revoke all on function private.statement_account_last4(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Functions
-- ---------------------------------------------------------------------------

-- What importing these lines into this account would do, without writing: whether the file was
-- imported before (by SHA-256), how many lines would be skipped as already imported (and the
-- first day those were imported), and how many held as suspected duplicates. Owner or finance.
create function private.preview_statement_import(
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
    select g."position", l.import_id
    from given g
    join public.bank_statement_lines l
      on l.organisation_id = p_organisation_id and l.organisation_bank_account_id = p_account_id
      and l.line_hash = g.line_hash
  ), lookalike as (
    select g."position"
    from given g
    where not exists (select 1 from existing e where e."position" = g."position")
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

revoke all on function private.preview_statement_import(uuid, uuid, text, jsonb) from public, anon;
grant execute on function private.preview_statement_import(uuid, uuid, text, jsonb) to authenticated;

create function public.preview_statement_import(
  p_organisation_id uuid,
  p_account_id uuid,
  p_sha256 text,
  p_lines jsonb
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.preview_statement_import(p_organisation_id, p_account_id, p_sha256, p_lines)
$$;

revoke all on function public.preview_statement_import(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.preview_statement_import(uuid, uuid, text, jsonb) to authenticated;

-- Records an import the server read (the secret key only, no signed-in user), in one
-- transaction. The server downloaded the object from bank-statements, checked its bytes, worked
-- out its SHA-256 and parsed it with the format; p_actor is the user mutate() verified.
--   p_format  {name, kind, template_id, column_map}: reused when the account has an identical one.
--   p_summary {file_account_last4 (null when the file shows no account number),
--              opening_balance_kobo, closing_balance_kobo (digit strings or null),
--              refused_count, refused_rows, non_transaction_count}
--   p_lines   [{position, value_date, narration, direction, amount_kobo, balance_kobo,
--              bank_reference}]
-- Refuses: an actor who isn't owner or finance (42501), an account not in use or retired
-- (MLBS1), a last-4 mismatch (MLBS2), an object that isn't in the bucket at the import's path
-- with that size and type (MLBS3), a file already imported into the account (MLBS4), no lines
-- or more than 20,000 (MLBS5), a line or format that isn't valid (MLBS6). Lines whose hash
-- exists are skipped; lookalikes of an earlier import's lines are held as suspected_duplicate.
-- Imports into one account take turns. Returns the import's summary.
create function private.record_statement_import(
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
    or coalesce(p_summary ->> 'non_transaction_count', '') !~ '^[0-9]{1,7}$' then
    raise exception 'The statement''s summary isn''t valid.' using errcode = 'MLBS6';
  end if;
  v_refused_count := (p_summary ->> 'refused_count')::integer;
  v_non_tx := (p_summary ->> 'non_transaction_count')::integer;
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
               and l.organisation_bank_account_id = p_account_id and l.line_hash = g.line_hash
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

  v_check := case
    when v_opening is null then 'none'
    when v_opening::bigint + v_stats.credit_total - v_stats.debit_total = v_closing::bigint then 'ok'
    else 'failed'
  end;

  insert into public.bank_statement_imports (
    id, organisation_id, organisation_bank_account_id, format_id, file_path, file_ext, size_bytes,
    sha256, status, period_from, period_to, lines_read, credit_count, credit_total_kobo,
    debit_count, debit_total_kobo, inserted_count, skipped_count, suspected_count, refused_count,
    refused_rows, non_transaction_count, opening_balance_kobo, closing_balance_kobo,
    balance_check, imported_by
  )
  values (
    p_import_id, p_organisation_id, p_account_id, v_format_id, v_path, p_file_ext, p_size_bytes,
    p_sha256, 'done', v_stats.period_from, v_stats.period_to, v_stats.lines_read,
    v_stats.credit_count, v_stats.credit_total, v_stats.debit_count, v_stats.debit_total,
    v_stats.lines_read - v_stats.skipped_count, v_stats.skipped_count, v_stats.suspected_count,
    v_refused_count, v_refused_rows, v_non_tx, v_opening::bigint, v_closing::bigint, v_check,
    p_actor
  );

  -- The line rows: new ones only, lookalikes of earlier imports' lines held for review.
  with given as (
    select g.* from private.statement_lines_from_json(p_account_id, p_lines) g
  ), fresh as (
    select g.* from given g
    where not exists (
      select 1 from public.bank_statement_lines l
      where l.organisation_id = p_organisation_id
        and l.organisation_bank_account_id = p_account_id and l.line_hash = g.line_hash
    )
  )
  insert into public.bank_statement_lines (
    organisation_id, import_id, organisation_bank_account_id, "position", value_date, narration,
    direction, amount_kobo, balance_kobo, bank_reference, occurrence, line_hash, status,
    duplicate_of_line_id
  )
  select p_organisation_id, p_import_id, p_account_id, f."position", f.value_date, f.narration,
         f.direction, f.amount_kobo, f.balance_kobo, f.bank_reference, f.occurrence, f.line_hash,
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
    order by l.created_at, l."position"
    limit 1
  ) d on true
  order by f."position";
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
      'refused', v_refused_count, 'balance_check', v_check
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

revoke all on function private.record_statement_import(uuid, uuid, uuid, uuid, text, integer, text, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function private.record_statement_import(uuid, uuid, uuid, uuid, text, integer, text, jsonb, jsonb, jsonb)
  to service_role;

create function public.record_statement_import(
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
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_statement_import(
    p_organisation_id, p_account_id, p_import_id, p_actor, p_file_ext, p_size_bytes, p_sha256,
    p_format, p_summary, p_lines
  )
$$;

revoke all on function public.record_statement_import(uuid, uuid, uuid, uuid, text, integer, text, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_statement_import(uuid, uuid, uuid, uuid, text, integer, text, jsonb, jsonb, jsonb)
  to service_role;

-- A reason for a status change: 1 to 500 characters, no control characters or < >, and never 10
-- digits in a row (an account number never lands in a reason, and so in audit_log).
create function private.statement_reason(p_reason text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := btrim(coalesce(p_reason, ''));
begin
  if char_length(v) not between 1 and 500 or v ~ '[\x01-\x1f\x7f-\x9f<>]' or v ~ '[0-9]{10}' then
    raise exception 'Say why, in up to 500 characters, without an account number.'
      using errcode = 'MLBS9';
  end if;
  return v;
end;
$$;

revoke all on function private.statement_reason(text) from public, anon, authenticated;

-- Moves one line's status inside the guard's flag, audited with ids and statuses only.
create function private.set_statement_line_status(
  p_organisation_id uuid,
  p_line_id uuid,
  p_from text[],
  p_to text,
  p_reason text,
  p_actor uuid,
  p_action text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_line public.bank_statement_lines%rowtype;
begin
  select l.* into v_line
  from public.bank_statement_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id
  for update;
  if v_line.id is null then
    raise exception 'That statement line wasn''t found.' using errcode = 'P0002';
  end if;
  if not (v_line.status = any (p_from)) then
    raise exception 'That line isn''t waiting for this any more. Reload the page.'
      using errcode = 'MLBS8';
  end if;
  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.statement_line_change', p_line_id::text, true);
  update public.bank_statement_lines
  set status = p_to, status_reason = p_reason, status_by = p_actor
  where organisation_id = p_organisation_id and id = p_line_id;
  perform set_config('metalira.statement_line_change', '', true);
  perform private.log_audit_impl(
    p_organisation_id, p_action, 'bank_statement_lines', p_line_id,
    jsonb_build_object('status', v_line.status, 'import_id', v_line.import_id),
    jsonb_build_object(
      'status', p_to, 'duplicate_of_line_id', v_line.duplicate_of_line_id,
      'direction', v_line.direction, 'amount_kobo', v_line.amount_kobo::text,
      'value_date', v_line.value_date
    ),
    p_reason
  );
  return p_line_id;
end;
$$;

revoke all on function private.set_statement_line_status(uuid, uuid, text[], text, text, uuid, text)
  from public, anon, authenticated;

-- A suspected duplicate, decided by the owner or Finance: keep it as a line of its own (new) or
-- ignore it as the same transaction as the earlier line, with a reason.
create function private.resolve_suspected_duplicate(
  p_organisation_id uuid,
  p_line_id uuid,
  p_decision text,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_statement_editor(p_organisation_id);
  v_reason text := private.statement_reason(p_reason);
begin
  if p_decision is null or p_decision not in ('keep', 'ignore') then
    raise exception 'Choose keep or ignore.' using errcode = '22023';
  end if;
  return private.set_statement_line_status(
    p_organisation_id, p_line_id, array['suspected_duplicate'],
    case when p_decision = 'keep' then 'new' else 'ignored' end, v_reason, v_uid,
    case when p_decision = 'keep' then 'billing.statement_duplicate_kept'
      else 'billing.statement_duplicate_ignored' end
  );
end;
$$;

revoke all on function private.resolve_suspected_duplicate(uuid, uuid, text, text) from public, anon;
grant execute on function private.resolve_suspected_duplicate(uuid, uuid, text, text) to authenticated;

create function public.resolve_suspected_duplicate(
  p_organisation_id uuid,
  p_line_id uuid,
  p_decision text,
  p_reason text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.resolve_suspected_duplicate(p_organisation_id, p_line_id, p_decision, p_reason)
$$;

revoke all on function public.resolve_suspected_duplicate(uuid, uuid, text, text) from public, anon;
grant execute on function public.resolve_suspected_duplicate(uuid, uuid, text, text) to authenticated;

-- Ignores a new line that isn't a client payment or a payroll payout (a loan, a supplier's
-- refund, a transfer between the company's own accounts), with a reason. Owner or Finance.
create function private.ignore_statement_line(
  p_organisation_id uuid,
  p_line_id uuid,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_statement_editor(p_organisation_id);
  v_reason text := private.statement_reason(p_reason);
begin
  return private.set_statement_line_status(
    p_organisation_id, p_line_id, array['new'], 'ignored', v_reason, v_uid,
    'billing.statement_line_ignored'
  );
end;
$$;

revoke all on function private.ignore_statement_line(uuid, uuid, text) from public, anon;
grant execute on function private.ignore_statement_line(uuid, uuid, text) to authenticated;

create function public.ignore_statement_line(
  p_organisation_id uuid,
  p_line_id uuid,
  p_reason text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.ignore_statement_line(p_organisation_id, p_line_id, p_reason)
$$;

revoke all on function public.ignore_statement_line(uuid, uuid, text) from public, anon;
grant execute on function public.ignore_statement_line(uuid, uuid, text) to authenticated;

-- Objects in bank-statements older than p_older_than_minutes (at least 60) that no import names:
-- uploads never imported (the tab closed, or the import was refused and the server's own delete
-- failed). The secret key only; the daily sweep deletes them through the Storage API
-- (src/server/business/collections/statement-sweep.ts, run by /api/cron/contract-documents).
create function private.orphan_statement_objects(
  p_older_than_minutes integer default 120,
  p_limit integer default 500
)
returns setof text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server sweeps statement uploads.' using errcode = '42501';
  end if;
  if p_older_than_minutes is null or p_older_than_minutes < 60
    or p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'Sweep uploads at least an hour old, up to 1000 at a time.' using errcode = '22023';
  end if;
  return query
    select o.name
    from storage.objects o
    where o.bucket_id = 'bank-statements'
      and o.created_at < now() - make_interval(mins => p_older_than_minutes)
      and not exists (
        select 1 from public.bank_statement_imports i where i.file_path = o.name
      )
    order by o.created_at
    limit p_limit;
end;
$$;

revoke all on function private.orphan_statement_objects(integer, integer)
  from public, anon, authenticated;
grant execute on function private.orphan_statement_objects(integer, integer) to service_role;

create function public.orphan_statement_objects(
  p_older_than_minutes integer default 120,
  p_limit integer default 500
)
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select private.orphan_statement_objects(p_older_than_minutes, p_limit)
$$;

revoke all on function public.orphan_statement_objects(integer, integer)
  from public, anon, authenticated;
grant execute on function public.orphan_statement_objects(integer, integer) to service_role;
