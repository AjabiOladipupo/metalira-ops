-- Slice 6.9: payroll payout debits (docs/PHASE_6.md 6.9 and decision 26; CLAUDE.md rules 1, 4, 5,
-- 6 and 9).
--
-- A bank statement's salary debit is matched to the payroll bank file it paid. Metalira never
-- moves the money (rule 6): the company uploaded the file to its own bank and exported the
-- statement; this only records which debit paid which file.
--
-- 1. payout_items.status and payout_supplement_items.status gain 'matched'. 5.4's and 5.7c's
--    guards (their latest versions, re-made here with every earlier rule kept) allow
--    pending -> matched only while a standing match row for the item is being written, and
--    matched -> pending only while its reversal row is being written. The supplementary
--    "paid once" index and private.payout_supplement_rows count a matched item as paid.
-- 2. payout_item_matches: insert-only (rule 4). One row per item a decision covers, all sharing
--    a group_id: the statement line, the debit's value date, the run, the file (batch or
--    supplementary file), the item, its amount, the basis (batch_total, supplement_total, item,
--    supplement_item, outside_file), confirmation auto (the server, rule payout_exact_v1, no
--    actor) or person (the actor), and a reason. A reversal is a new row per matched row
--    (entry 'reversal', reverses_id, same group), with a reason and an actor. A row is written
--    only inside the functions below (flag metalira.payout_match = its group), and the guard
--    refuses a second standing match for an item or a line. No narration is stored here.
-- 3. bank_statement_lines (6.4's guard, re-made): a debit line moves new -> matched while a
--    payout match is written and matched -> new while it is reversed; nothing else changes.
-- 4. The exact rule (decision 26; src/lib/billing/payout-matching.ts is the twin). Candidates:
--    the active bank file of each released run (its total, while none of its items is matched),
--    each confirmed supplementary file (likewise), their pending items, and left-out items not
--    yet paid (outside_file: never automatic). For a debit of amount A on value date D:
--      * one file total equals A, D is within 10 days after the file was made, and no other
--        candidate equals A except that file's own items: exact, the whole file;
--      * no file total equals A, exactly one candidate equal to A has its staff ID in the
--        narration (or, with no staff ID, the file's "Salary Oct 2026" reference), it is an item
--        in a file, and D is within the window: exact, that item;
--      * anything else equal to A waits in Suggested for a person; two files with the same total
--        are never automatic.
--    The server runs auto_match_payout_debits after an import commits (the secret key); a person
--    confirms a suggestion with confirm_payout_match (owner or finance), reverses a match with
--    reverse_payout_match, and records a left-out payslip paid outside the file with
--    mark_paid_outside_file (5.4 money review L7), with or without its statement debit, so a
--    supplementary file can't pay it again.
--
-- Personal data (rule 9): narrations name workers and may hold account numbers. They are read
-- here only to look for a staff ID or the file's reference, never copied, never in audit_log
-- (the events carry ids, counts and totals). Reasons refuse 10 digits in a row.
--
-- Refusals: MLPM1 (the line isn't an unmatched debit), MLPM2 (the file or item isn't open to a
-- match), MLPM3 (the amounts differ), MLPM4 (matches are kept as written), MLPM5 (a status move
-- that isn't allowed), MLPM6 (reason), MLPM7 (paid outside the file: not a left-out payslip
-- still owed), MLPM8 (nothing standing to reverse), MLPM9 (not an exact match any more).

-- ---------------------------------------------------------------------------
-- 1. Statuses
-- ---------------------------------------------------------------------------

alter table public.payout_items drop constraint payout_items_status_value;
alter table public.payout_items add constraint payout_items_status_value
  check (status in ('pending', 'left_out', 'voided', 'matched'));

alter table public.payout_supplement_items drop constraint payout_supplement_items_status_value;
alter table public.payout_supplement_items add constraint payout_supplement_items_status_value
  check (status in ('pending', 'voided', 'matched'));

-- A matched supplementary item still pays its payslip: one standing item per payslip.
drop index public.payout_supplement_items_paid_once;
create unique index payout_supplement_items_paid_once
  on public.payout_supplement_items (organisation_id, payslip_id)
  where status in ('pending', 'matched');

comment on column public.payout_items.status is
  'pending: in the file; left_out: not in it, with the reason; voided: its batch was replaced; matched: a bank statement debit paid it (slice 6.9, payout_item_matches).';
comment on column public.payout_supplement_items.status is
  'pending: in the file; voided: its file was replaced before it was confirmed; matched: a bank statement debit paid it (slice 6.9).';

-- ---------------------------------------------------------------------------
-- 2. payout_item_matches
-- ---------------------------------------------------------------------------

create table public.payout_item_matches (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  -- One decision (a match, and later its reversal) covers every row with this id.
  group_id uuid not null,
  entry text not null constraint payout_item_matches_entry_value check (entry in ('match', 'reversal')),
  -- A reversal names the match row it reverses (each is reversed once).
  reverses_id uuid,
  basis text not null
    constraint payout_item_matches_basis_value check (
      basis in ('batch_total', 'supplement_total', 'item', 'supplement_item', 'outside_file')
    ),
  -- The debit; null only for a payslip paid outside the file with no statement line.
  statement_line_id uuid,
  -- The debit's value date, or the day it was paid outside the file.
  value_date date not null,
  run_id uuid not null,
  batch_id uuid,
  supplement_id uuid,
  payout_item_id uuid,
  payout_supplement_item_id uuid,
  amount_kobo bigint not null
    constraint payout_item_matches_amount check (amount_kobo > 0 and amount_kobo <= 100000000000000),
  currency text not null default 'NGN' constraint payout_item_matches_currency check (currency = 'NGN'),
  confirmation text not null
    constraint payout_item_matches_confirmation_value check (confirmation in ('auto', 'person')),
  rule_version text
    constraint payout_item_matches_rule_version_text check (rule_version ~ '^[a-z][a-z0-9_]{1,39}$'),
  actor_id uuid,
  reason text not null
    constraint payout_item_matches_reason_text check (
      char_length(reason) between 1 and 500
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      -- An account number never lands here, spaced or dashed either (security review L1).
      and regexp_replace(reason, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
    ),
  created_at timestamptz not null default now(),
  constraint payout_item_matches_organisation_id_id_key unique (organisation_id, id),
  constraint payout_item_matches_reverses_key unique (reverses_id),
  constraint payout_item_matches_reverses_fkey foreign key (organisation_id, reverses_id)
    references public.payout_item_matches (organisation_id, id),
  constraint payout_item_matches_line_fkey foreign key (organisation_id, statement_line_id)
    references public.bank_statement_lines (organisation_id, id),
  constraint payout_item_matches_run_fkey foreign key (organisation_id, run_id)
    references public.payroll_runs (organisation_id, id),
  constraint payout_item_matches_batch_fkey foreign key (organisation_id, batch_id)
    references public.payout_batches (organisation_id, id),
  constraint payout_item_matches_supplement_fkey foreign key (organisation_id, supplement_id)
    references public.payout_supplements (organisation_id, id),
  constraint payout_item_matches_item_fkey foreign key (organisation_id, payout_item_id)
    references public.payout_items (organisation_id, id),
  constraint payout_item_matches_supplement_item_fkey foreign key (organisation_id, payout_supplement_item_id)
    references public.payout_supplement_items (organisation_id, id),
  constraint payout_item_matches_one_item check (
    num_nonnulls(payout_item_id, payout_supplement_item_id) = 1
  ),
  constraint payout_item_matches_basis_shape check (
    case
      when basis in ('batch_total', 'item', 'outside_file')
        then payout_item_id is not null and batch_id is not null and supplement_id is null
      else payout_supplement_item_id is not null and supplement_id is not null and batch_id is null
    end
  ),
  constraint payout_item_matches_line_needed check (basis = 'outside_file' or statement_line_id is not null),
  constraint payout_item_matches_entry_shape check ((entry = 'reversal') = (reverses_id is not null)),
  constraint payout_item_matches_confirmation_shape check (
    case confirmation
      when 'auto' then actor_id is null and rule_version is not null and entry = 'match'
        and basis <> 'outside_file'
      else actor_id is not null and rule_version is null
    end
  )
);

create index payout_item_matches_group_idx on public.payout_item_matches (organisation_id, group_id);
create index payout_item_matches_line_idx on public.payout_item_matches (organisation_id, statement_line_id)
  where statement_line_id is not null;
create index payout_item_matches_item_idx on public.payout_item_matches (organisation_id, payout_item_id)
  where payout_item_id is not null;
create index payout_item_matches_supplement_item_idx
  on public.payout_item_matches (organisation_id, payout_supplement_item_id)
  where payout_supplement_item_id is not null;
create index payout_item_matches_run_idx on public.payout_item_matches (organisation_id, run_id);

comment on table public.payout_item_matches is
  'Which bank statement debit paid which payroll bank file item (slice 6.9), one row per item, grouped by decision; reversals are new rows. Written only by the payout matching functions; insert-only. No narration is stored.';

-- A match row is standing while no reversal row names it.
create function private.payout_match_standing(p_organisation_id uuid, p_match_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (
    select 1 from public.payout_item_matches r
    where r.organisation_id = p_organisation_id and r.reverses_id = p_match_id
  )
$$;

revoke all on function private.payout_match_standing(uuid, uuid) from public, anon, authenticated;

-- Rows are written only inside a matching function, which names the group it is writing in the
-- transaction-local flag metalira.payout_match. A match may not stand twice for an item or a line;
-- a reversal reverses a standing match of its own group, item for item.
create function private.payout_item_matches_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_orig public.payout_item_matches%rowtype;
begin
  if tg_op <> 'INSERT'
    or coalesce(current_setting('metalira.payout_match', true), '') <> new.group_id::text then
    raise exception 'Payout matches are kept as written. Reverse a match with a reason instead.'
      using errcode = 'MLPM4';
  end if;
  if new.entry = 'match' then
    if exists (
      select 1 from public.payout_item_matches m
      where m.organisation_id = new.organisation_id and m.entry = 'match'
        and m.group_id <> new.group_id
        and (
          (new.payout_item_id is not null and m.payout_item_id = new.payout_item_id)
          or (new.payout_supplement_item_id is not null
            and m.payout_supplement_item_id = new.payout_supplement_item_id)
          or (new.statement_line_id is not null and m.statement_line_id = new.statement_line_id)
        )
        and private.payout_match_standing(m.organisation_id, m.id)
    ) then
      raise exception 'That debit or payslip is already matched.' using errcode = 'MLPM5';
    end if;
  else
    select m.* into v_orig
    from public.payout_item_matches m
    where m.organisation_id = new.organisation_id and m.id = new.reverses_id;
    if v_orig.id is null or v_orig.entry <> 'match' or v_orig.group_id <> new.group_id
      or (v_orig.basis, v_orig.statement_line_id, v_orig.run_id, v_orig.batch_id,
          v_orig.supplement_id, v_orig.payout_item_id, v_orig.payout_supplement_item_id,
          v_orig.amount_kobo, v_orig.value_date)
        is distinct from
         (new.basis, new.statement_line_id, new.run_id, new.batch_id, new.supplement_id,
          new.payout_item_id, new.payout_supplement_item_id, new.amount_kobo, new.value_date) then
      raise exception 'A reversal names the match it reverses, as written.' using errcode = 'MLPM5';
    end if;
  end if;
  new.currency := 'NGN';
  new.created_at := now();
  return new;
end;
$$;

revoke all on function private.payout_item_matches_guard() from public, anon, authenticated;

create trigger payout_item_matches_guard
  before insert or update or delete on public.payout_item_matches
  for each row execute function private.payout_item_matches_guard();
create trigger payout_item_matches_no_truncate before truncate on public.payout_item_matches
  for each statement execute function private.payroll_no_truncate();
-- No narration lives here, so the row audit is kept as for every payroll table.
create trigger payout_item_matches_audit after insert on public.payout_item_matches
  for each row execute function private.audit_row_change();

alter table public.payout_item_matches enable always trigger payout_item_matches_guard;
alter table public.payout_item_matches enable always trigger payout_item_matches_no_truncate;

-- Owner, hr and finance read (hr sees "matched to the statement" on the Pay step; the statement
-- lines themselves stay owner and finance only); nobody writes directly.
alter table public.payout_item_matches enable row level security;

create policy payout_item_matches_select on public.payout_item_matches for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'hr', 'finance'])));

revoke all on table public.payout_item_matches from anon, authenticated, service_role;
grant select on table public.payout_item_matches to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Guards re-made
-- ---------------------------------------------------------------------------

-- 5.4's items guard, with the two moves this slice adds. Everything else as before: written with
-- their batch, once; never deleted; pending -> voided once the batch is voided.
create or replace function private.payout_items_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_batch public.payout_batches%rowtype;
  v_group text := coalesce(current_setting('metalira.payout_match', true), '');
begin
  if tg_op = 'DELETE' then
    raise exception 'Bank file items are kept.' using errcode = 'MLBF5';
  end if;
  select b.* into v_batch
  from public.payout_batches b
  where b.organisation_id = new.organisation_id and b.id = new.batch_id;
  if tg_op = 'INSERT' then
    if v_batch.id is null or v_batch.status <> 'active' or v_batch.created_at <> now()
      or v_batch.run_id <> new.run_id then
      raise exception 'Bank file items are written with their file, once.' using errcode = 'MLBF5';
    end if;
    if new.status not in ('pending', 'left_out') then
      raise exception 'A new item is in the file or left out.' using errcode = 'MLBF5';
    end if;
    new.created_at := now();
    return new;
  end if;
  if (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
    raise exception 'Bank file items never change.' using errcode = 'MLBF5';
  end if;
  if old.status = 'pending' and new.status = 'voided' and v_batch.status = 'voided' then
    return new;
  end if;
  -- Slice 6.9: matched by a statement debit, while its standing match row is written.
  if old.status = 'pending' and new.status = 'matched' and v_group <> '' and exists (
    select 1 from public.payout_item_matches m
    where m.organisation_id = new.organisation_id and m.payout_item_id = new.id
      and m.group_id::text = v_group and m.entry = 'match'
      and private.payout_match_standing(m.organisation_id, m.id)
  ) then
    return new;
  end if;
  -- ... and back to pending while that match's reversal is written.
  if old.status = 'matched' and new.status = 'pending' and v_group <> '' and exists (
    select 1 from public.payout_item_matches r
    where r.organisation_id = new.organisation_id and r.payout_item_id = new.id
      and r.group_id::text = v_group and r.entry = 'reversal'
  ) then
    return new;
  end if;
  raise exception 'Bank file items never change.' using errcode = 'MLBF5';
end;
$$;

-- 5.7c's supplementary items guard, likewise.
create or replace function private.payout_supplement_items_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_supplement public.payout_supplements%rowtype;
  v_group text := coalesce(current_setting('metalira.payout_match', true), '');
begin
  if tg_op = 'DELETE' then
    raise exception 'Supplementary bank file items are kept.' using errcode = 'MLAR2';
  end if;
  select s.* into v_supplement
  from public.payout_supplements s
  where s.organisation_id = new.organisation_id and s.id = new.supplement_id;
  if tg_op = 'INSERT' then
    if v_supplement.id is null or v_supplement.status <> 'active'
      or v_supplement.created_at <> now() or v_supplement.run_id <> new.run_id
      or new.status <> 'pending' then
      raise exception 'Supplementary bank file items are written with their file, once.'
        using errcode = 'MLAR2';
    end if;
    new.created_at := now();
    return new;
  end if;
  if (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
    raise exception 'Supplementary bank file items never change.' using errcode = 'MLAR2';
  end if;
  if old.status = 'pending' and new.status = 'voided' and v_supplement.status = 'voided' then
    return new;
  end if;
  if old.status = 'pending' and new.status = 'matched' and v_supplement.status = 'confirmed'
    and v_group <> '' and exists (
      select 1 from public.payout_item_matches m
      where m.organisation_id = new.organisation_id and m.payout_supplement_item_id = new.id
        and m.group_id::text = v_group and m.entry = 'match'
        and private.payout_match_standing(m.organisation_id, m.id)
    ) then
    return new;
  end if;
  if old.status = 'matched' and new.status = 'pending' and v_group <> '' and exists (
    select 1 from public.payout_item_matches r
    where r.organisation_id = new.organisation_id and r.payout_supplement_item_id = new.id
      and r.group_id::text = v_group and r.entry = 'reversal'
  ) then
    return new;
  end if;
  raise exception 'Supplementary bank file items never change.' using errcode = 'MLAR2';
end;
$$;

-- 6.4's lines guard, with the payout moves: a debit new -> matched while a payout match of it is
-- written, matched -> new while it is reversed.
create or replace function private.bank_statement_lines_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_keep constant text[] := array['status', 'status_reason', 'status_by', 'status_at'];
  v_group text := coalesce(current_setting('metalira.payout_match', true), '');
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
  if (old.status = 'suspected_duplicate' and new.status in ('new', 'ignored'))
    or (old.status = 'new' and new.status = 'ignored') then
    new.status_at := now();
    return new;
  end if;
  if old.direction = 'debit' and v_group <> '' and (
    (old.status = 'new' and new.status = 'matched' and exists (
      select 1 from public.payout_item_matches m
      where m.organisation_id = old.organisation_id and m.statement_line_id = old.id
        and m.group_id::text = v_group and m.entry = 'match'
    ))
    or (old.status = 'matched' and new.status = 'new' and exists (
      select 1 from public.payout_item_matches r
      where r.organisation_id = old.organisation_id and r.statement_line_id = old.id
        and r.group_id::text = v_group and r.entry = 'reversal'
    ))
  ) then
    new.status_at := now();
    return new;
  end if;
  raise exception 'That line''s status can''t change that way.' using errcode = 'MLBS8';
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Candidates and the exact rule
-- ---------------------------------------------------------------------------

-- What a debit may be matched to, now. No role check: definers call it.
--   batch_total       the active bank file of a released run, while none of its items is matched
--   supplement_total  a confirmed supplementary file, likewise
--   item              a pending item of such a bank file
--   supplement_item   a pending item of a confirmed supplementary file
--   outside_file      a left-out payslip still owed (no bank details or a bank change in its
--                     hold, net pay above 0), in no waiting or confirmed supplementary file and
--                     not already paid outside the file: a person's choice only
-- made_on is the day the file was made (Lagos); file_id the bank file or supplementary file.
create function private.payout_candidates(p_organisation_id uuid)
returns table (
  basis text,
  target_id uuid,
  file_id uuid,
  run_id uuid,
  amount_kobo bigint,
  made_on date,
  period_end date,
  off_cycle boolean,
  staff_id text,
  worker_id uuid
)
language sql
stable
security definer
set search_path = ''
as $$
  select 'batch_total', b.id, b.id, b.run_id, b.total_kobo,
         (b.created_at at time zone 'Africa/Lagos')::date, r.period_end, r.kind = 'off_cycle',
         null::text, null::uuid
  from public.payout_batches b
  join public.payroll_runs r on r.organisation_id = b.organisation_id and r.id = b.run_id
  where b.organisation_id = p_organisation_id and b.status = 'active' and r.status = 'released'
    and exists (
      select 1 from public.payout_items i
      where i.organisation_id = b.organisation_id and i.batch_id = b.id and i.status = 'pending'
    )
    and not exists (
      select 1 from public.payout_items i
      where i.organisation_id = b.organisation_id and i.batch_id = b.id and i.status = 'matched'
    )
  union all
  select 'supplement_total', s.id, s.id, s.run_id, s.total_kobo,
         (s.created_at at time zone 'Africa/Lagos')::date, r.period_end, r.kind = 'off_cycle',
         null::text, null::uuid
  from public.payout_supplements s
  join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
  where s.organisation_id = p_organisation_id and s.status = 'confirmed'
    and exists (
      select 1 from public.payout_supplement_items x
      where x.organisation_id = s.organisation_id and x.supplement_id = s.id and x.status = 'pending'
    )
    and not exists (
      select 1 from public.payout_supplement_items x
      where x.organisation_id = s.organisation_id and x.supplement_id = s.id and x.status = 'matched'
    )
  union all
  select 'item', i.id, i.batch_id, i.run_id, i.amount_kobo,
         (b.created_at at time zone 'Africa/Lagos')::date, r.period_end, r.kind = 'off_cycle',
         w.staff_id, i.worker_id
  from public.payout_items i
  join public.payout_batches b on b.organisation_id = i.organisation_id and b.id = i.batch_id
  join public.payroll_runs r on r.organisation_id = i.organisation_id and r.id = i.run_id
  join public.workers w on w.organisation_id = i.organisation_id and w.id = i.worker_id
  where i.organisation_id = p_organisation_id and i.status = 'pending' and b.status = 'active'
    and r.status = 'released'
  union all
  select 'supplement_item', x.id, x.supplement_id, x.run_id, x.amount_kobo,
         (s.created_at at time zone 'Africa/Lagos')::date, r.period_end, r.kind = 'off_cycle',
         w.staff_id, x.worker_id
  from public.payout_supplement_items x
  join public.payout_supplements s on s.organisation_id = x.organisation_id and s.id = x.supplement_id
  join public.payroll_runs r on r.organisation_id = x.organisation_id and r.id = x.run_id
  join public.workers w on w.organisation_id = x.organisation_id and w.id = x.worker_id
  where x.organisation_id = p_organisation_id and x.status = 'pending' and s.status = 'confirmed'
  union all
  select 'outside_file', i.id, i.batch_id, i.run_id, p.net_kobo,
         (b.created_at at time zone 'Africa/Lagos')::date, r.period_end, r.kind = 'off_cycle',
         w.staff_id, i.worker_id
  from public.payout_items i
  join public.payout_batches b on b.organisation_id = i.organisation_id and b.id = i.batch_id
  join public.payroll_runs r on r.organisation_id = i.organisation_id and r.id = i.run_id
  join public.payslips p on p.organisation_id = i.organisation_id and p.id = i.payslip_id
  join public.workers w on w.organisation_id = i.organisation_id and w.id = i.worker_id
  where i.organisation_id = p_organisation_id and i.status = 'left_out'
    and i.left_out_reason in ('no_bank_details', 'bank_change_in_hold')
    and b.status = 'active' and r.status = 'released' and p.net_kobo > 0
    and not exists (
      select 1
      from public.payout_supplement_items x
      join public.payout_supplements s on s.organisation_id = x.organisation_id and s.id = x.supplement_id
      where x.organisation_id = i.organisation_id and x.payslip_id = i.payslip_id
        and x.status in ('pending', 'matched') and s.status in ('active', 'confirmed')
    )
    and not exists (
      select 1 from public.payout_item_matches m
      where m.organisation_id = i.organisation_id and m.payout_item_id = i.id
        and m.entry = 'match' and private.payout_match_standing(m.organisation_id, m.id)
    )
$$;

revoke all on function private.payout_candidates(uuid) from public, anon, authenticated;

-- Whether a narration (as its padded key: ' ' || statement_narration_key || ' ') holds a token as
-- whole words.
create function private.payout_token_in(p_padded_key text, p_token text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    char_length(private.statement_narration_key(p_token)) > 0
      and position(' ' || private.statement_narration_key(p_token) || ' ' in p_padded_key) > 0,
    false
  )
$$;

revoke all on function private.payout_token_in(text, text) from public, anon, authenticated;

-- A staff ID in a narration: "MLS-0001" as "MLS 0001" or "MLS0001".
create function private.payout_staff_in(p_padded_key text, p_staff_id text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_staff_id is not null and (
    private.payout_token_in(p_padded_key, p_staff_id)
    or private.payout_token_in(
      p_padded_key, replace(private.statement_narration_key(p_staff_id), ' ', '')
    )
  )
$$;

revoke all on function private.payout_staff_in(text, text) from public, anon, authenticated;

-- A file's reference in a narration: "SALARY OCT 2026" or "SALARY OCTOBER 2026" ("OFF CYCLE"
-- for an off-cycle run), from the run's period end, as src/server/payroll/bank-formats writes it.
create function private.payout_ref_in(p_padded_key text, p_period_end date, p_off_cycle boolean)
returns boolean
language sql
immutable
set search_path = ''
as $$
  with w as (
    select case when p_off_cycle then 'OFF CYCLE' else 'SALARY' end as what,
           extract(year from p_period_end)::integer::text as yr,
           (array['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'])
             [extract(month from p_period_end)::integer] as mon,
           (array['JANUARY','FEBRUARY','MARCH','APRIL','MAY','JUNE','JULY','AUGUST','SEPTEMBER',
                  'OCTOBER','NOVEMBER','DECEMBER'])[extract(month from p_period_end)::integer] as month
  )
  select p_period_end is not null and (
    private.payout_token_in(p_padded_key, w.what || ' ' || w.mon || ' ' || w.yr)
    or private.payout_token_in(p_padded_key, w.what || ' ' || w.month || ' ' || w.yr)
  )
  from w
$$;

revoke all on function private.payout_ref_in(text, date, boolean) from public, anon, authenticated;

-- The exact target of a debit (decision 26, as in the header), or no row. Mirrors
-- scorePayoutDebit in src/lib/billing/payout-matching.ts.
create function private.payout_exact_target(
  p_organisation_id uuid,
  p_value_date date,
  p_amount_kobo bigint,
  p_narration text
)
returns table (basis text, target_id uuid, file_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_key text := ' ' || private.statement_narration_key(p_narration) || ' ';
  v_cands jsonb;
  v_totals integer;
  v_one jsonb;
  v_n integer;
begin
  select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb) into v_cands
  from private.payout_candidates(p_organisation_id) c
  where c.amount_kobo = p_amount_kobo;
  if jsonb_array_length(v_cands) = 0 then
    return;
  end if;

  select count(*) into v_totals
  from jsonb_array_elements(v_cands) e
  where e ->> 'basis' in ('batch_total', 'supplement_total');
  if v_totals > 1 then
    return;
  end if;
  if v_totals = 1 then
    select e into v_one
    from jsonb_array_elements(v_cands) e
    where e ->> 'basis' in ('batch_total', 'supplement_total');
    if p_value_date between (v_one ->> 'made_on')::date and (v_one ->> 'made_on')::date + 10
      and not exists (
        select 1 from jsonb_array_elements(v_cands) e
        where e ->> 'basis' not in ('batch_total', 'supplement_total')
          and not (e ->> 'basis' in ('item', 'supplement_item')
            and e ->> 'file_id' = v_one ->> 'file_id')
      ) then
      return query select v_one ->> 'basis', (v_one ->> 'target_id')::uuid, (v_one ->> 'file_id')::uuid;
    end if;
    return;
  end if;

  -- No file total: one item named by its staff ID, else by the file's reference.
  select count(*) into v_n
  from jsonb_array_elements(v_cands) e
  where private.payout_staff_in(v_key, e ->> 'staff_id');
  if v_n = 0 then
    select count(*) into v_n
    from jsonb_array_elements(v_cands) e
    where private.payout_ref_in(v_key, (e ->> 'period_end')::date, (e ->> 'off_cycle')::boolean);
    if v_n <> 1 then
      return;
    end if;
    select e into v_one
    from jsonb_array_elements(v_cands) e
    where private.payout_ref_in(v_key, (e ->> 'period_end')::date, (e ->> 'off_cycle')::boolean);
  elsif v_n = 1 then
    select e into v_one
    from jsonb_array_elements(v_cands) e
    where private.payout_staff_in(v_key, e ->> 'staff_id');
  else
    return;
  end if;
  if v_one ->> 'basis' in ('item', 'supplement_item')
    and p_value_date between (v_one ->> 'made_on')::date and (v_one ->> 'made_on')::date + 10 then
    return query select v_one ->> 'basis', (v_one ->> 'target_id')::uuid, (v_one ->> 'file_id')::uuid;
  end if;
end;
$$;

revoke all on function private.payout_exact_target(uuid, date, bigint, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Writing a match
-- ---------------------------------------------------------------------------

-- A reason: 1 to 500 characters, no control characters or < >, never 10 digits in a row.
create function private.payout_match_reason(p_reason text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := btrim(coalesce(p_reason, ''));
begin
  if char_length(v) not between 1 and 500 or v ~ '[\x01-\x1f\x7f-\x9f<>]'
    or regexp_replace(v, '[[:space:].\-/]', '', 'g') ~ '[0-9]{10}' then
    raise exception 'Say why, in up to 500 characters, without an account number.'
      using errcode = 'MLPM6';
  end if;
  return v;
end;
$$;

revoke all on function private.payout_match_reason(text) from public, anon, authenticated;

-- Payout matching of a company takes turns, so two decisions never pay one item or use one line.
create function private.payout_match_lock(p_organisation_id uuid)
returns void
language sql
volatile
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('payout_match:' || p_organisation_id::text, 0))
$$;

revoke all on function private.payout_match_lock(uuid) from public, anon, authenticated;

-- Matches one debit line to a file total or an item, in one go: the rows, the item statuses, the
-- line's status and the audit event. p_actor null means the server's exact match (auto), which
-- is checked against the exact rule again here. Returns the group id.
create function private.apply_payout_match(
  p_organisation_id uuid,
  p_line_id uuid,
  p_basis text,
  p_target_id uuid,
  p_actor uuid,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_line public.bank_statement_lines%rowtype;
  v_auto boolean := p_actor is null;
  v_reason text := private.payout_match_reason(p_reason);
  v_group uuid := gen_random_uuid();
  v_run_id uuid;
  v_file_id uuid;
  v_total bigint;
  v_count integer;
  v_rows integer;
  v_made_on date;
begin
  if p_basis is null or p_basis not in ('batch_total', 'supplement_total', 'item', 'supplement_item')
    or p_target_id is null or p_line_id is null then
    raise exception 'Choose the bank file or the worker the debit paid.' using errcode = '22023';
  end if;
  perform private.payout_match_lock(p_organisation_id);

  select l.* into v_line
  from public.bank_statement_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id
  for update;
  if v_line.id is null then
    raise exception 'That statement line wasn''t found.' using errcode = 'P0002';
  end if;
  if v_line.direction <> 'debit' then
    raise exception 'Only money out can pay a payroll bank file. This line is money in.'
      using errcode = 'MLPM1';
  end if;
  if v_line.status <> 'new' then
    raise exception 'That debit isn''t waiting for a match. Reload the page.' using errcode = 'MLPM1';
  end if;

  -- The target, locked, open and of the debit's amount.
  if p_basis = 'batch_total' then
    select b.run_id, b.id, b.total_kobo into v_run_id, v_file_id, v_total
    from public.payout_batches b
    join public.payroll_runs r on r.organisation_id = b.organisation_id and r.id = b.run_id
    where b.organisation_id = p_organisation_id and b.id = p_target_id
      and b.status = 'active' and r.status = 'released'
    for update of b;
    if v_file_id is null then
      raise exception 'That bank file isn''t one a debit can pay: the run isn''t released or the file was replaced.'
        using errcode = 'MLPM2';
    end if;
    perform 1 from public.payout_items i
    where i.organisation_id = p_organisation_id and i.batch_id = v_file_id
      and i.status in ('pending', 'matched')
    for update;
    if exists (
      select 1 from public.payout_items i
      where i.organisation_id = p_organisation_id and i.batch_id = v_file_id and i.status = 'matched'
    ) then
      raise exception 'Someone in that bank file is already matched. Match the others one by one.'
        using errcode = 'MLPM2';
    end if;
    select count(*), coalesce(sum(i.amount_kobo), 0) into v_count, v_total
    from public.payout_items i
    where i.organisation_id = p_organisation_id and i.batch_id = v_file_id and i.status = 'pending';
  elsif p_basis = 'supplement_total' then
    select s.run_id, s.id into v_run_id, v_file_id
    from public.payout_supplements s
    where s.organisation_id = p_organisation_id and s.id = p_target_id and s.status = 'confirmed'
    for update;
    if v_file_id is null then
      raise exception 'That supplementary file isn''t confirmed as sent to the bank.' using errcode = 'MLPM2';
    end if;
    perform 1 from public.payout_supplement_items x
    where x.organisation_id = p_organisation_id and x.supplement_id = v_file_id
      and x.status in ('pending', 'matched')
    for update;
    if exists (
      select 1 from public.payout_supplement_items x
      where x.organisation_id = p_organisation_id and x.supplement_id = v_file_id
        and x.status = 'matched'
    ) then
      raise exception 'Someone in that supplementary file is already matched. Match the others one by one.'
        using errcode = 'MLPM2';
    end if;
    select count(*), coalesce(sum(x.amount_kobo), 0) into v_count, v_total
    from public.payout_supplement_items x
    where x.organisation_id = p_organisation_id and x.supplement_id = v_file_id
      and x.status = 'pending';
  elsif p_basis = 'item' then
    select i.run_id, i.batch_id, i.amount_kobo into v_run_id, v_file_id, v_total
    from public.payout_items i
    join public.payout_batches b on b.organisation_id = i.organisation_id and b.id = i.batch_id
    join public.payroll_runs r on r.organisation_id = i.organisation_id and r.id = i.run_id
    where i.organisation_id = p_organisation_id and i.id = p_target_id and i.status = 'pending'
      and b.status = 'active' and r.status = 'released'
    for update of i;
    v_count := 1;
  else
    select x.run_id, x.supplement_id, x.amount_kobo into v_run_id, v_file_id, v_total
    from public.payout_supplement_items x
    join public.payout_supplements s on s.organisation_id = x.organisation_id and s.id = x.supplement_id
    where x.organisation_id = p_organisation_id and x.id = p_target_id and x.status = 'pending'
      and s.status = 'confirmed'
    for update of x;
    v_count := 1;
  end if;
  if v_file_id is null or v_count = 0 then
    raise exception 'That payment isn''t waiting for a match any more. Reload the page.'
      using errcode = 'MLPM2';
  end if;
  if v_total <> v_line.amount_kobo then
    raise exception 'The debit is a different amount from what that file or worker was paid.'
      using errcode = 'MLPM3';
  end if;
  -- Money can't leave for a file before the file existed (money review L1), whoever confirms.
  select (coalesce(
    (select b.created_at from public.payout_batches b
     where b.organisation_id = p_organisation_id and b.id = v_file_id),
    (select x.created_at from public.payout_supplements x
     where x.organisation_id = p_organisation_id and x.id = v_file_id)
  ) at time zone 'Africa/Lagos')::date into v_made_on;
  if v_line.value_date < v_made_on then
    raise exception 'The debit is dated before that bank file was made, so it can''t have paid it.'
      using errcode = 'MLPM3';
  end if;
  if v_auto and not exists (
    select 1 from private.payout_exact_target(
      p_organisation_id, v_line.value_date, v_line.amount_kobo, v_line.narration
    ) t
    where t.basis = p_basis and t.target_id = p_target_id
  ) then
    raise exception 'That debit isn''t an exact match any more.' using errcode = 'MLPM9';
  end if;

  perform set_config('metalira.audit_channel', case when v_auto then 'system' else 'web' end, true);
  perform set_config('metalira.payout_match', v_group::text, true);

  if p_basis in ('batch_total', 'item') then
    insert into public.payout_item_matches (
      organisation_id, group_id, entry, basis, statement_line_id, value_date, run_id, batch_id,
      payout_item_id, amount_kobo, confirmation, rule_version, actor_id, reason
    )
    select p_organisation_id, v_group, 'match', p_basis, v_line.id, v_line.value_date, i.run_id,
           i.batch_id, i.id, i.amount_kobo, case when v_auto then 'auto' else 'person' end,
           case when v_auto then 'payout_exact_v1' end, p_actor, v_reason
    from public.payout_items i
    where i.organisation_id = p_organisation_id and i.status = 'pending'
      and ((p_basis = 'item' and i.id = p_target_id)
        or (p_basis = 'batch_total' and i.batch_id = v_file_id))
    order by i.position;
    get diagnostics v_rows = row_count;
    update public.payout_items i
    set status = 'matched'
    where i.organisation_id = p_organisation_id and i.status = 'pending'
      and ((p_basis = 'item' and i.id = p_target_id)
        or (p_basis = 'batch_total' and i.batch_id = v_file_id));
  else
    insert into public.payout_item_matches (
      organisation_id, group_id, entry, basis, statement_line_id, value_date, run_id,
      supplement_id, payout_supplement_item_id, amount_kobo, confirmation, rule_version, actor_id,
      reason
    )
    select p_organisation_id, v_group, 'match', p_basis, v_line.id, v_line.value_date, x.run_id,
           x.supplement_id, x.id, x.amount_kobo, case when v_auto then 'auto' else 'person' end,
           case when v_auto then 'payout_exact_v1' end, p_actor, v_reason
    from public.payout_supplement_items x
    where x.organisation_id = p_organisation_id and x.status = 'pending'
      and ((p_basis = 'supplement_item' and x.id = p_target_id)
        or (p_basis = 'supplement_total' and x.supplement_id = v_file_id))
    order by x.position;
    get diagnostics v_rows = row_count;
    update public.payout_supplement_items x
    set status = 'matched'
    where x.organisation_id = p_organisation_id and x.status = 'pending'
      and ((p_basis = 'supplement_item' and x.id = p_target_id)
        or (p_basis = 'supplement_total' and x.supplement_id = v_file_id));
  end if;
  if v_rows <> v_count then
    raise exception 'The match didn''t add up. Nothing was matched.' using errcode = 'MLPM2';
  end if;

  perform set_config('metalira.statement_line_change', v_line.id::text, true);
  update public.bank_statement_lines
  set status = 'matched', status_reason = v_reason, status_by = p_actor
  where organisation_id = p_organisation_id and id = v_line.id;
  perform set_config('metalira.statement_line_change', '', true);
  perform set_config('metalira.payout_match', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    p_organisation_id, p_actor, 'billing.payout_matched', 'payout_item_matches', v_group,
    jsonb_build_object('line_status', 'new'),
    jsonb_build_object(
      'statement_line_id', v_line.id, 'basis', p_basis, 'target_id', p_target_id,
      'run_id', v_run_id, 'file_id', v_file_id, 'items', v_rows,
      'amount_kobo', v_line.amount_kobo::text, 'value_date', v_line.value_date,
      'confirmation', case when v_auto then 'auto' else 'person' end,
      'rule_version', case when v_auto then 'payout_exact_v1' end
    ),
    v_reason
  );
  return v_group;
end;
$$;

revoke all on function private.apply_payout_match(uuid, uuid, text, uuid, uuid, text)
  from public, anon, authenticated;

-- A person confirms a suggestion: owner or Finance, in a trusted session, with a reason.
create function private.confirm_payout_match(
  p_organisation_id uuid,
  p_line_id uuid,
  p_basis text,
  p_target_id uuid,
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
begin
  return private.apply_payout_match(
    p_organisation_id, p_line_id, p_basis, p_target_id, v_uid, p_reason
  );
end;
$$;

revoke all on function private.confirm_payout_match(uuid, uuid, text, uuid, text) from public, anon;
grant execute on function private.confirm_payout_match(uuid, uuid, text, uuid, text) to authenticated;

create function public.confirm_payout_match(
  p_organisation_id uuid,
  p_line_id uuid,
  p_basis text,
  p_target_id uuid,
  p_reason text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.confirm_payout_match(p_organisation_id, p_line_id, p_basis, p_target_id, p_reason)
$$;

revoke all on function public.confirm_payout_match(uuid, uuid, text, uuid, text) from public, anon;
grant execute on function public.confirm_payout_match(uuid, uuid, text, uuid, text) to authenticated;

-- The server's step after an import commits (the secret key only): every new debit of the import
-- with an exact target is matched, with nobody touching it. Two debits of the import that would
-- pay the same file or item are both left for a person. A debit that can't be matched any more
-- (someone matched it first) is skipped. Returns {checked, matched}.
create function private.auto_match_payout_debits(p_organisation_id uuid, p_import_id uuid)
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
      and l.direction = 'debit' and l.status = 'new'
    order by l."position"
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

revoke all on function private.auto_match_payout_debits(uuid, uuid) from public, anon, authenticated;
grant execute on function private.auto_match_payout_debits(uuid, uuid) to service_role;

create function public.auto_match_payout_debits(p_organisation_id uuid, p_import_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.auto_match_payout_debits(p_organisation_id, p_import_id)
$$;

revoke all on function public.auto_match_payout_debits(uuid, uuid) from public, anon, authenticated;
grant execute on function public.auto_match_payout_debits(uuid, uuid) to service_role;

-- Reverses a standing match (every row of its group): new reversal rows with the reason and the
-- actor, the items back to pending (an outside-the-file payslip is owed again), the debit back to
-- new. Owner or Finance.
create function private.reverse_payout_match(
  p_organisation_id uuid,
  p_group_id uuid,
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
  v_reason text := private.payout_match_reason(p_reason);
  v_first public.payout_item_matches%rowtype;
  v_rows integer;
  v_total bigint;
begin
  if p_group_id is null then
    raise exception 'Choose the match to reverse.' using errcode = '22023';
  end if;
  perform private.payout_match_lock(p_organisation_id);

  select m.* into v_first
  from public.payout_item_matches m
  where m.organisation_id = p_organisation_id and m.group_id = p_group_id and m.entry = 'match'
  order by m.created_at, m.id
  limit 1;
  if v_first.id is null then
    raise exception 'That match wasn''t found.' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.payout_item_matches r
    where r.organisation_id = p_organisation_id and r.group_id = p_group_id and r.entry = 'reversal'
  ) then
    raise exception 'That match was already reversed. Reload the page.' using errcode = 'MLPM8';
  end if;
  if v_first.statement_line_id is not null then
    perform 1 from public.bank_statement_lines l
    where l.organisation_id = p_organisation_id and l.id = v_first.statement_line_id
    for update;
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.payout_match', p_group_id::text, true);
  insert into public.payout_item_matches (
    organisation_id, group_id, entry, reverses_id, basis, statement_line_id, value_date, run_id,
    batch_id, supplement_id, payout_item_id, payout_supplement_item_id, amount_kobo, confirmation,
    actor_id, reason
  )
  select m.organisation_id, m.group_id, 'reversal', m.id, m.basis, m.statement_line_id,
         m.value_date, m.run_id, m.batch_id, m.supplement_id, m.payout_item_id,
         m.payout_supplement_item_id, m.amount_kobo, 'person', v_uid, v_reason
  from public.payout_item_matches m
  where m.organisation_id = p_organisation_id and m.group_id = p_group_id and m.entry = 'match'
  order by m.created_at, m.id;
  get diagnostics v_rows = row_count;
  select coalesce(sum(m.amount_kobo), 0) into v_total
  from public.payout_item_matches m
  where m.organisation_id = p_organisation_id and m.group_id = p_group_id and m.entry = 'match';

  if v_first.basis <> 'outside_file' then
    update public.payout_items i
    set status = 'pending'
    where i.organisation_id = p_organisation_id and i.status = 'matched'
      and i.id in (
        select m.payout_item_id from public.payout_item_matches m
        where m.organisation_id = p_organisation_id and m.group_id = p_group_id
          and m.entry = 'match' and m.payout_item_id is not null
      );
    update public.payout_supplement_items x
    set status = 'pending'
    where x.organisation_id = p_organisation_id and x.status = 'matched'
      and x.id in (
        select m.payout_supplement_item_id from public.payout_item_matches m
        where m.organisation_id = p_organisation_id and m.group_id = p_group_id
          and m.entry = 'match' and m.payout_supplement_item_id is not null
      );
  end if;
  if v_first.statement_line_id is not null then
    perform set_config('metalira.statement_line_change', v_first.statement_line_id::text, true);
    update public.bank_statement_lines
    set status = 'new', status_reason = v_reason, status_by = v_uid
    where organisation_id = p_organisation_id and id = v_first.statement_line_id
      and status = 'matched';
    perform set_config('metalira.statement_line_change', '', true);
  end if;
  perform set_config('metalira.payout_match', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    p_organisation_id, v_uid, 'billing.payout_match_reversed', 'payout_item_matches', p_group_id,
    jsonb_build_object('basis', v_first.basis, 'confirmation', v_first.confirmation),
    jsonb_build_object(
      'statement_line_id', v_first.statement_line_id, 'run_id', v_first.run_id,
      'items', v_rows, 'amount_kobo', v_total::text
    ),
    v_reason
  );
  return p_group_id;
end;
$$;

revoke all on function private.reverse_payout_match(uuid, uuid, text) from public, anon;
grant execute on function private.reverse_payout_match(uuid, uuid, text) to authenticated;

create function public.reverse_payout_match(p_organisation_id uuid, p_group_id uuid, p_reason text)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.reverse_payout_match(p_organisation_id, p_group_id, p_reason)
$$;

revoke all on function public.reverse_payout_match(uuid, uuid, text) from public, anon;
grant execute on function public.reverse_payout_match(uuid, uuid, text) to authenticated;

-- "Mark paid outside the file" (5.4 money review L7): a payslip a released run's bank file left
-- out (no bank details, or a bank change in its hold) that the company paid by its own transfer.
-- With its statement debit (the same amount as the net pay) or, when it isn't on a statement
-- yet, the day it was paid. A match without a batch: the supplementary file can't pay it again.
-- Owner or Finance, with a reason.
create function private.mark_paid_outside_file(
  p_organisation_id uuid,
  p_item_id uuid,
  p_reason text,
  p_line_id uuid default null,
  p_paid_on date default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_statement_editor(p_organisation_id);
  v_reason text := private.payout_match_reason(p_reason);
  v_item public.payout_items%rowtype;
  v_run public.payroll_runs%rowtype;
  v_net bigint;
  v_line public.bank_statement_lines%rowtype;
  v_value_date date;
  v_group uuid := gen_random_uuid();
  v_today date := (now() at time zone 'Africa/Lagos')::date;
begin
  if p_item_id is null then
    raise exception 'Choose the payslip that was paid.' using errcode = '22023';
  end if;
  perform private.payout_match_lock(p_organisation_id);

  select i.* into v_item
  from public.payout_items i
  where i.organisation_id = p_organisation_id and i.id = p_item_id;
  if v_item.id is null then
    raise exception 'That payslip wasn''t found in a bank file.' using errcode = 'P0002';
  end if;
  -- As make_payout_supplement: the run's lock, so a supplementary file and this take turns.
  v_run := private.payroll_lock_run(p_organisation_id, v_item.run_id);
  perform 1 from public.payout_items i
  where i.organisation_id = p_organisation_id and i.id = p_item_id
  for update;
  if v_run.status <> 'released' or v_item.status <> 'left_out'
    or v_item.left_out_reason not in ('no_bank_details', 'bank_change_in_hold')
    or not exists (
      select 1 from public.payout_batches b
      where b.organisation_id = p_organisation_id and b.id = v_item.batch_id and b.status = 'active'
    ) then
    raise exception 'Only a payslip a released run''s bank file left out can be paid outside the file.'
      using errcode = 'MLPM7';
  end if;
  select p.net_kobo into v_net
  from public.payslips p
  where p.organisation_id = p_organisation_id and p.id = v_item.payslip_id;
  if coalesce(v_net, 0) <= 0 then
    raise exception 'That payslip has nothing to pay.' using errcode = 'MLPM7';
  end if;
  if exists (
    select 1
    from public.payout_supplement_items x
    join public.payout_supplements s on s.organisation_id = x.organisation_id and s.id = x.supplement_id
    where x.organisation_id = p_organisation_id and x.payslip_id = v_item.payslip_id
      and x.status in ('pending', 'matched') and s.status in ('active', 'confirmed')
  ) then
    raise exception 'That payslip is in a supplementary file. Replace a waiting file first; a confirmed one already paid it.'
      using errcode = 'MLPM7';
  end if;
  if exists (
    select 1 from public.payout_item_matches m
    where m.organisation_id = p_organisation_id and m.payout_item_id = p_item_id
      and m.entry = 'match' and private.payout_match_standing(m.organisation_id, m.id)
  ) then
    raise exception 'That payslip is already recorded as paid outside the file.' using errcode = 'MLPM7';
  end if;

  if p_line_id is not null then
    select l.* into v_line
    from public.bank_statement_lines l
    where l.organisation_id = p_organisation_id and l.id = p_line_id
    for update;
    if v_line.id is null then
      raise exception 'That statement line wasn''t found.' using errcode = 'P0002';
    end if;
    if v_line.direction <> 'debit' then
      raise exception 'Only money out can pay a worker. This line is money in.' using errcode = 'MLPM1';
    end if;
    if v_line.status <> 'new' then
      raise exception 'That debit isn''t waiting for a match. Reload the page.' using errcode = 'MLPM1';
    end if;
    if v_line.amount_kobo <> v_net then
      raise exception 'The debit is a different amount from the payslip''s net pay.' using errcode = 'MLPM3';
    end if;
    if v_line.value_date < v_run.period_start then
      raise exception 'The debit is dated before the pay period, so it can''t have paid this payslip.'
        using errcode = 'MLPM3';
    end if;
    v_value_date := v_line.value_date;
  else
    if p_paid_on is null or p_paid_on > v_today or p_paid_on < v_run.period_start then
      raise exception 'Give the day it was paid: not before the pay period and not in the future.'
        using errcode = '22023';
    end if;
    v_value_date := p_paid_on;
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.payout_match', v_group::text, true);
  insert into public.payout_item_matches (
    organisation_id, group_id, entry, basis, statement_line_id, value_date, run_id, batch_id,
    payout_item_id, amount_kobo, confirmation, actor_id, reason
  )
  values (
    p_organisation_id, v_group, 'match', 'outside_file', v_line.id, v_value_date, v_item.run_id,
    v_item.batch_id, v_item.id, v_net, 'person', v_uid, v_reason
  );
  if v_line.id is not null then
    perform set_config('metalira.statement_line_change', v_line.id::text, true);
    update public.bank_statement_lines
    set status = 'matched', status_reason = v_reason, status_by = v_uid
    where organisation_id = p_organisation_id and id = v_line.id;
    perform set_config('metalira.statement_line_change', '', true);
  end if;
  perform set_config('metalira.payout_match', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    p_organisation_id, v_uid, 'billing.payout_paid_outside_file', 'payout_item_matches', v_group,
    null,
    jsonb_build_object(
      'payout_item_id', v_item.id, 'payslip_id', v_item.payslip_id, 'run_id', v_item.run_id,
      'statement_line_id', v_line.id, 'paid_on', v_value_date, 'amount_kobo', v_net::text
    ),
    v_reason
  );
  return v_group;
end;
$$;

revoke all on function private.mark_paid_outside_file(uuid, uuid, text, uuid, date) from public, anon;
grant execute on function private.mark_paid_outside_file(uuid, uuid, text, uuid, date) to authenticated;

create function public.mark_paid_outside_file(
  p_organisation_id uuid,
  p_item_id uuid,
  p_reason text,
  p_line_id uuid default null,
  p_paid_on date default null
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.mark_paid_outside_file(p_organisation_id, p_item_id, p_reason, p_line_id, p_paid_on)
$$;

revoke all on function public.mark_paid_outside_file(uuid, uuid, text, uuid, date) from public, anon;
grant execute on function public.mark_paid_outside_file(uuid, uuid, text, uuid, date) to authenticated;

-- The candidates as the Money out screen reads them (owner or Finance): amounts as text, the
-- worker's name and staff ID for items, the file's reference parts. src/lib/billing/
-- payout-matching.ts scores each debit against them for Suggested.
create function private.payout_match_candidates(p_organisation_id uuid)
returns table (
  basis text,
  target_id uuid,
  file_id uuid,
  run_id uuid,
  amount_kobo text,
  made_on date,
  period_end date,
  off_cycle boolean,
  staff_id text,
  worker_name text,
  item_count integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_statement_editor(p_organisation_id);
  return query
  select c.basis, c.target_id, c.file_id, c.run_id, c.amount_kobo::text, c.made_on, c.period_end,
         c.off_cycle, c.staff_id,
         case when w.id is null then null else btrim(w.first_name || ' ' || w.last_name) end,
         case c.basis
           when 'batch_total' then (
             select count(*)::integer from public.payout_items i
             where i.organisation_id = p_organisation_id and i.batch_id = c.file_id
               and i.status = 'pending'
           )
           when 'supplement_total' then (
             select count(*)::integer from public.payout_supplement_items x
             where x.organisation_id = p_organisation_id and x.supplement_id = c.file_id
               and x.status = 'pending'
           )
           else 1
         end
  from private.payout_candidates(p_organisation_id) c
  left join public.workers w on w.organisation_id = p_organisation_id and w.id = c.worker_id
  order by c.made_on desc, c.basis, c.target_id;
end;
$$;

revoke all on function private.payout_match_candidates(uuid) from public, anon;
grant execute on function private.payout_match_candidates(uuid) to authenticated;

create function public.payout_match_candidates(p_organisation_id uuid)
returns table (
  basis text,
  target_id uuid,
  file_id uuid,
  run_id uuid,
  amount_kobo text,
  made_on date,
  period_end date,
  off_cycle boolean,
  staff_id text,
  worker_name text,
  item_count integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.payout_match_candidates(p_organisation_id)
$$;

revoke all on function public.payout_match_candidates(uuid) from public, anon;
grant execute on function public.payout_match_candidates(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Supplementary files never pay what was paid
-- ---------------------------------------------------------------------------

-- 5.7c's outstanding rows (unchanged but the last two conditions): a payslip paid by a confirmed
-- supplementary file's item, pending or matched, or recorded as paid outside the file, is out.
create or replace function private.payout_supplement_rows(p_organisation_id uuid, p_run_id uuid)
returns table (
  payslip_id uuid,
  worker_id uuid,
  worker_name text,
  staff_id text,
  original_item_id uuid,
  left_out_reason text,
  net_kobo bigint,
  bank_name text,
  bank_code text,
  account_name text,
  bank_account_last4 text,
  bank_detail_change_id uuid,
  bank_account_enc bytea,
  in_hold boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    s.id, s.worker_id, btrim(w.first_name || ' ' || w.last_name), w.staff_id, i.id,
    i.left_out_reason, s.net_kobo,
    d.bank_name, d.bank_code, d.account_name, d.bank_account_last4, d.bank_detail_change_id,
    d.bank_account_enc,
    exists (
      select 1 from public.bank_detail_changes c
      where c.organisation_id = s.organisation_id and c.worker_id = s.worker_id
        and (c.status = 'pending' or (c.status = 'approved' and c.applies_after > now()))
    )
  from public.payout_batches b
  join public.payout_items i
    on i.organisation_id = b.organisation_id and i.batch_id = b.id
  join public.payslips s on s.organisation_id = i.organisation_id and s.id = i.payslip_id
  join public.workers w on w.organisation_id = s.organisation_id and w.id = s.worker_id
  left join lateral private.worker_bank_details_as_of(s.organisation_id, s.worker_id, now()) d
    on true
  where b.organisation_id = p_organisation_id and b.run_id = p_run_id and b.status = 'active'
    and i.status = 'left_out'
    and i.left_out_reason in ('no_bank_details', 'bank_change_in_hold')
    and s.net_kobo > 0
    and not exists (
      select 1
      from public.payout_supplement_items x
      join public.payout_supplements y
        on y.organisation_id = x.organisation_id and y.id = x.supplement_id
      where x.organisation_id = s.organisation_id and x.payslip_id = s.id
        and x.status in ('pending', 'matched') and y.status = 'confirmed'
    )
    and not exists (
      select 1 from public.payout_item_matches m
      where m.organisation_id = i.organisation_id and m.payout_item_id = i.id
        and m.basis = 'outside_file' and m.entry = 'match'
        and private.payout_match_standing(m.organisation_id, m.id)
    )
  order by w.last_name, w.first_name, w.staff_id, s.id
$$;

revoke all on function private.payout_supplement_rows(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. The bank on a payslip keeps the paid item once it is matched (money review M1)
-- ---------------------------------------------------------------------------

-- 5.4's private.payslip_view (migration 20261122170000), unchanged but for the item status: a
-- matched item paid the payslip as much as a pending one, so the payslip (and the snapshot its
-- first PDF freezes) keeps the bank the file paid, not the worker's current record.
create or replace function private.payslip_view(p_organisation_id uuid, p_payslip_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'payslip_id', s.id,
    'run_id', s.run_id,
    'worker_id', s.worker_id,
    'run_status', r.status,
    'period_start', r.period_start,
    'period_end', r.period_end,
    'pay_date', r.pay_date,
    'currency', s.currency,
    'gross_kobo', s.gross_kobo::text,
    'paye_kobo', s.paye_kobo::text,
    'pension_employee_kobo', s.pension_employee_kobo::text,
    'pension_employer_kobo', s.pension_employer_kobo::text,
    'nhf_kobo', s.nhf_kobo::text,
    'other_deductions_kobo', s.other_deductions_kobo::text,
    'net_kobo', s.net_kobo::text,
    'carried_forward_kobo', s.carried_forward_kobo::text,
    'nsitf_kobo', s.nsitf_kobo::text,
    'itf_kobo', s.itf_kobo::text,
    'employment_type', s.employment_type,
    'tax_state', s.tax_state,
    'pfa_name', s.pfa_name,
    'rule_set_name', t.name,
    'organisation', jsonb_build_object(
      'name', o.name, 'legal_name', o.legal_name, 'address', o.address, 'logo_path', o.logo_path
    ),
    'worker', jsonb_build_object(
      'first_name', w.first_name,
      'last_name', w.last_name,
      'staff_id', w.staff_id,
      'job_title', w.job_title,
      -- Frozen with the payslip's first PDF (payslip_snapshots); until then the bank the released
      -- run's bank file paid (slice 5.4's payout item), else the worker record.
      'bank_name', case when sp.payslip_id is null then coalesce(pi.bank_name, w.bank_name)
        else sp.bank_name end,
      'bank_account_last4', case when sp.payslip_id is null
        then coalesce(pi.bank_account_last4, w.bank_account_last4)
        else sp.bank_account_last4 end,
      'rsa_pin_last4', case when sp.payslip_id is null then w.rsa_pin_last4 else sp.rsa_pin_last4 end
    ),
    'annual_rent_kobo', (
      select st -> 'inputs' ->> 'annual_rent_kobo'
      from jsonb_array_elements(
        case when jsonb_typeof(s.trace -> 'steps') = 'array' then s.trace -> 'steps' else '[]'::jsonb end
      ) st
      where st ->> 'step' = 'rent_relief'
      limit 1
    ),
    'lines', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'position', l.position, 'code', l.code, 'kind', l.kind, 'label', l.label,
          'amount_kobo', l.amount_kobo::text
        )
        order by l.position
      )
      from public.payslip_lines l
      where l.organisation_id = s.organisation_id and l.payslip_id = s.id
    ), '[]'::jsonb),
    -- Year to date (decision "Year to date"): this worker's payslips of RELEASED runs in the
    -- calendar year of this one's pay date, up to and including this one in the order
    -- my_payslips lists them (pay date, then approval time, then id). Only released runs, so an
    -- approved run not released yet never shows through a released payslip's figures. Frozen with
    -- the payslip's first PDF (payslip_snapshots), so a run released later never changes it.
    'year_to_date', case when sp.payslip_id is not null then jsonb_build_object(
        'year', sp.ytd_year,
        'payslips', sp.ytd_payslips,
        'gross_kobo', sp.ytd_gross_kobo::text,
        'paye_kobo', sp.ytd_paye_kobo::text,
        'pension_employee_kobo', sp.ytd_pension_employee_kobo::text,
        'nhf_kobo', sp.ytd_nhf_kobo::text,
        'net_kobo', sp.ytd_net_kobo::text
      ) else (
      select jsonb_build_object(
        'year', extract(year from r.pay_date)::integer,
        'payslips', count(*)::integer,
        'gross_kobo', coalesce(sum(y.gross_kobo), 0)::bigint::text,
        'paye_kobo', coalesce(sum(y.paye_kobo), 0)::bigint::text,
        'pension_employee_kobo', coalesce(sum(y.pension_employee_kobo), 0)::bigint::text,
        'nhf_kobo', coalesce(sum(y.nhf_kobo), 0)::bigint::text,
        'net_kobo', coalesce(sum(y.net_kobo), 0)::bigint::text
      )
      from public.payslips y
      join public.payroll_runs yr on yr.organisation_id = y.organisation_id and yr.id = y.run_id
      where y.organisation_id = s.organisation_id
        and y.worker_id = s.worker_id
        and (y.id = s.id or yr.status = 'released')
        and yr.pay_date >= make_date(extract(year from r.pay_date)::integer, 1, 1)
        and (y.id = s.id or (yr.pay_date, yr.approved_at, y.id) <= (r.pay_date, r.approved_at, s.id))
    ) end,
    'snapshot_at', sp.taken_at,
    'document', (
      select jsonb_build_object('id', d.id, 'made_at', d.made_at)
      from public.payslip_documents d
      where d.organisation_id = s.organisation_id and d.payslip_id = s.id
      order by d.made_at desc, d.id desc
      limit 1
    )
  )
  from public.payslips s
  join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
  join public.workers w on w.organisation_id = s.organisation_id and w.id = s.worker_id
  join public.organisations o on o.id = s.organisation_id
  left join public.tax_rule_sets t on t.organisation_id = s.organisation_id and t.id = s.rule_set_id
  left join public.payslip_snapshots sp
    on sp.organisation_id = s.organisation_id and sp.payslip_id = s.id
  -- The released run's active bank file paid this payslip (an item left out pays nothing).
  left join lateral (
    select i.bank_name, i.bank_account_last4
    from public.payout_items i
    join public.payout_batches b on b.organisation_id = i.organisation_id and b.id = i.batch_id
    where i.organisation_id = s.organisation_id and i.payslip_id = s.id
      and b.status = 'active' and i.status in ('pending', 'matched') and r.status = 'released'
    limit 1
  ) pi on true
  where s.organisation_id = p_organisation_id and s.id = p_payslip_id
$$;
