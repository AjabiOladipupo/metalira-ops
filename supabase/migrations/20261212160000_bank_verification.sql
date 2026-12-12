-- Slice 9.5: company bank-details verification (docs/PHASE_9.md "What 9.5 built"; owner decision
-- 3 of 11 Dec 2026; CLAUDE.md rules 6, 9 and 10). Every function here is new except the cancel
-- link table's guard (restated with one more column); no migration in production is edited.
--
-- Before a client invoice shows the company's bank account as checked, the company verifies it:
-- a person shows the company's documents (a registered business: its CAC documents; an
-- unregistered business: an identity document, whose name must be the same as the account's), the
-- server looks the account name up with the bank network (Metalira's own provider account, the
-- existing account name lookup) and compares the names, and a DIFFERENT person of the company's
-- own staff (owner, super admin, ops manager or Finance) checks the documents and approves.
-- Metalira staff never review them.
--
-- 1. bank_verification_uploads: started uploads (one row per signed upload link), as 7.1's cost
--    evidence: 20 a person a day, only the person who started one records it, swept after a day.
-- 2. bank_verifications: one submission (a version) per bank account; insert-only. What was
--    shown: business type, the name on the documents as typed, the account as it was, the
--    company's names as they were, the lookup's answer (or that it wasn't available) and the
--    normalised comparisons worked out by the server (match, partial, mismatch). No document
--    number is stored (rule 9: the files and the typed name only).
-- 3. bank_verification_files: the documents, in the private `bank-verification` bucket, recorded
--    by the server after its magic-byte check (PDF, PNG, JPEG). Insert-only.
-- 4. bank_verification_decisions: insert-only: approved, rejected (with a reason), withdrawn by
--    the submitter, and the solo path (solo_approved with a 7-day hold; cancelled from the
--    emailed link; reverted when a second approver joins). The only updates: the server marking
--    a solo hold's email (with the cancel link) and its reminder as sent, once each.
--
-- A verification belongs to one bank account row: a changed account (FP.3 or the usual
-- two-person change) is a new row, so it starts as "needs verification" with nothing to carry.
--
-- Two people (rule 10): the approver is never the submitter. One exception, as FP.3: an owner
-- who is the company's only possible approver (no other owner, super admin, ops manager or
-- Finance) confirms their own submission after typing their password in the last 5 minutes; it
-- counts after 7 days, every owner is emailed a cancel link that works signed out and a reminder
-- about a day before; a second approver joining sends it back to waiting. The cancel links live in
-- FP.3's own table (private.solo_bank_cancel_tokens, new column verification_decision_id), so a
-- cancel by link closes every solo path for 30 days exactly as FP.3's does
-- (private.solo_bank_change_blocker reads used links of that table), and asks for a new password.
--
-- Invoices: public.bank_verification_as_of (secret key only) says whether the account an invoice
-- printed was verified at the moment its posting read it; the server prints the line from it.
--
-- Readers: owner, super admin, admin, ops manager, Finance, with Settings shown (CR.4). Writes only
-- through the definers below; never through Lira (MLBV5).
--
-- Refusals (SQLSTATE):
--   MLBV1 kept as written                 MLBV2 a verification is already open or done
--   MLBV3 the names don't match           MLBV4 the submitter can't approve their own
--   MLBV5 through Lira                    MLBV6 not waiting for a decision
--   MLBV7 a reason or note is needed      MLBV8 the account can't be verified (not approved)
--   MLBV9 the limits                      MLBVA the solo path isn't open (blocker in the message)
--   MLBVB no password sign-in in 5 minutes  MLBVC the files    MLCR8 an owner must confirm Finance
--   MLAR1 Settings hidden                 42501 the wrong role
--
-- Review fixes (PR #210, 12 Dec 2026), in this migration: M1 the solo blocker as its own ordered
-- list; M2 ops-manager departures (private.bank_verification_approver_events); M3 an account changed
-- alone or held is never verified alone (MLBVA held_account); M4 rule 10's 7-day hold for a new
-- sender or approver; M5 the trust worked out in post_invoice and stored on the invoice (sections
-- 13, with the date as a database setting); L1 documents read by approvers and the sender only;
-- L2 no personal numbers in file names; L3 the dry run (bank_verification_send_check) and the
-- lookup counted by begin_bank_account_lookup (section 14); L4 FP.3's token functions filter
-- verification links (section 12); L5 a stored date that isn't one counts as unset.
--
-- 9.2's deletion bypass: every trigger here that fires on DELETE carries
-- WHEN (NOT private.deleting_company_row(old.organisation_id)).

-- ---------------------------------------------------------------------------------------------
-- 0. Helpers
-- ---------------------------------------------------------------------------------------------

-- Who may approve (owner decision 3): owner, super admin, ops manager and Finance.
create function private.bank_verification_approver_packs()
returns public.membership_role[]
language sql
immutable
set search_path = ''
as $$
  select array['owner', 'super_admin', 'ops_manager', 'finance']::public.membership_role[]
$$;

-- Who may submit documents and read the verification: the approvers and admins (who may already
-- ask to change the account). Claude default under the owner's delegation, 12 Dec 2026.
create function private.bank_verification_member_packs()
returns public.membership_role[]
language sql
immutable
set search_path = ''
as $$
  select array['owner', 'super_admin', 'admin', 'ops_manager', 'finance']::public.membership_role[]
$$;

revoke all on function private.bank_verification_approver_packs() from public, anon;
revoke all on function private.bank_verification_member_packs() from public, anon;
grant execute on function private.bank_verification_approver_packs() to authenticated, service_role;
grant execute on function private.bank_verification_member_packs() to authenticated, service_role;

create function private.bank_verification_kept()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'A bank verification record is kept as written.' using errcode = 'MLBV1';
end;
$$;

revoke all on function private.bank_verification_kept() from public, anon, authenticated;

-- Audit rows for inserts: the signed-in caller, or on the server's secret-key path the person it
-- verified (metalira.audit_actor), as 7.1's cost evidence.
create function private.bank_verification_audit_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action text := tg_table_name || '.insert';
begin
  if tg_table_name = 'bank_verification_decisions' then
    v_action := 'bank_verification.' || new.decision;
  elsif tg_table_name = 'bank_verifications' then
    v_action := 'bank_verification.submitted';
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    new.organisation_id,
    coalesce(auth.uid(), nullif(current_setting('metalira.audit_actor', true), '')::uuid),
    v_action,
    tg_table_name,
    new.id,
    null,
    private.audit_redact(to_jsonb(new))
  );
  return null;
end;
$$;

revoke all on function private.bank_verification_audit_insert() from public, anon, authenticated;

-- Refuses p_actor unless they hold one of p_packs in the company (42501) and see Settings (MLAR1).
-- Takes the actor so the secret-key path checks the person the server verified.
create function private.assert_bank_verification_member(
  p_organisation_id uuid,
  p_actor uuid,
  p_packs public.membership_role[]
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Bank account verification is done on screen, not through Lira.'
      using errcode = 'MLBV5';
  end if;
  if p_actor is null or p_organisation_id is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_actor
      and m.packs && p_packs
  ) then
    raise exception 'Your role can''t do this.' using errcode = '42501';
  end if;
  if private.member_area_hidden(p_organisation_id, p_actor, 'settings') then
    raise exception 'This part of the app is hidden for your role (settings). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
end;
$$;

revoke all on function private.assert_bank_verification_member(uuid, uuid, public.membership_role[])
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 1. The bucket and started uploads
-- ---------------------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'bank-verification',
  'bank-verification',
  false,
  10485760,
  array['application/pdf', 'image/png', 'image/jpeg']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create table public.bank_verification_uploads (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  uploaded_by uuid not null,
  file_ext text not null
    constraint bank_verification_uploads_file_ext_value check (file_ext in ('pdf', 'png', 'jpg')),
  storage_path text not null
    constraint bank_verification_uploads_storage_path_key unique,
  created_at timestamptz not null default now(),
  constraint bank_verification_uploads_storage_path_shape check (
    storage_path = organisation_id::text || '/' || id::text || '.' || file_ext
  )
);

create index bank_verification_uploads_uploader_idx
  on public.bank_verification_uploads (uploaded_by, created_at);

comment on table public.bank_verification_uploads is
  'Bank verification document uploads started (slice 9.5): one row per signed upload link, counted for the 20-a-day cap and checked so only the person who started an upload records it. Insert-only; the secret-key sweep removes rows over a day old.';

create function private.bank_verification_uploads_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and coalesce(auth.role(), '') = 'service_role' and auth.uid() is null
    and old.created_at < now() - interval '1 day' then
    return old;
  end if;
  raise exception 'A started upload is kept as written.' using errcode = 'MLBV1';
end;
$$;

revoke all on function private.bank_verification_uploads_guard() from public, anon, authenticated;

create trigger bank_verification_uploads_guard
  before update or delete on public.bank_verification_uploads
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.bank_verification_uploads_guard();
create trigger bank_verification_uploads_no_truncate
  before truncate on public.bank_verification_uploads
  for each statement execute function private.append_only_no_truncate();
alter table public.bank_verification_uploads enable always trigger bank_verification_uploads_guard;
alter table public.bank_verification_uploads enable always trigger bank_verification_uploads_no_truncate;
create trigger bank_verification_uploads_audit after insert on public.bank_verification_uploads
  for each row execute function private.bank_verification_audit_insert();

alter table public.bank_verification_uploads enable row level security;

-- A person reads only the uploads they started.
create policy bank_verification_uploads_select on public.bank_verification_uploads for select
  to authenticated
  using (
    uploaded_by = (select auth.uid())
    and organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'finance'])
    )
  );

revoke all on table public.bank_verification_uploads from anon, authenticated, service_role;
grant select on table public.bank_verification_uploads to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. bank_verifications
-- ---------------------------------------------------------------------------------------------

create table public.bank_verifications (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  account_id uuid not null,
  -- 1 for the account's first submission; a new one only after the last was rejected, withdrawn
  -- or cancelled.
  version integer not null constraint bank_verifications_version_range check (version between 1 and 1000),
  business_type text not null
    constraint bank_verifications_business_type_value check (business_type in ('registered', 'unregistered')),
  -- The name on the documents, as the submitter typed it (never a document number).
  document_name text not null
    constraint bank_verifications_document_name_text check (
      document_name = btrim(document_name)
      and char_length(document_name) between 2 and 200
      and document_name !~ '[\x01-\x1f\x7f-\x9f<>]'
      and document_name !~* '(://|www\.)'
    ),
  -- The company's names when it was submitted (Settings > Company).
  company_legal_name text constraint bank_verifications_company_legal_length check (char_length(company_legal_name) <= 300),
  company_trading_name text constraint bank_verifications_company_trading_length check (char_length(company_trading_name) <= 300),
  -- The account as it was (so ops managers, who don't read the account table, see what they check).
  bank_name text not null constraint bank_verifications_bank_name_length check (char_length(bank_name) between 1 and 200),
  account_name text not null constraint bank_verifications_account_name_length check (char_length(account_name) between 1 and 300),
  account_last4 text not null constraint bank_verifications_last4 check (account_last4 ~ '^\d{4}$'),
  -- The bank network's answer at submission: checked, not available (no provider keys, or test
  -- answers where they aren't allowed) or failed (the bank didn't answer).
  lookup_status text not null
    constraint bank_verifications_lookup_status_value check (lookup_status in ('checked', 'not_available', 'failed')),
  lookup_source text
    constraint bank_verifications_lookup_source_value check (lookup_source in ('bank', 'sandbox', 'test')),
  lookup_account_name text constraint bank_verifications_lookup_name_length check (char_length(lookup_account_name) <= 300),
  -- What the names were compared with: the lookup's name when checked, else the account's own.
  compared_account_name text not null,
  -- Normalised comparisons (src/lib/bank-verification.ts, worked out by the server).
  document_match text not null
    constraint bank_verifications_document_match_value check (document_match in ('match', 'partial', 'mismatch')),
  company_match text
    constraint bank_verifications_company_match_value check (company_match in ('match', 'partial', 'mismatch')),
  document_company_match text
    constraint bank_verifications_document_company_value check (document_company_match in ('match', 'partial', 'mismatch')),
  note text
    constraint bank_verifications_note_text check (
      note is null or (
        note = btrim(note) and char_length(note) between 3 and 500
        and note !~ '[\x01-\x1f\x7f-\x9f<>]' and note !~* '(://|www\.)'
      )
    ),
  submitted_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint bank_verifications_organisation_id_id_key unique (organisation_id, id),
  constraint bank_verifications_version_key unique (account_id, version),
  constraint bank_verifications_account_fkey foreign key (organisation_id, account_id)
    references public.organisation_bank_accounts (organisation_id, id),
  constraint bank_verifications_lookup_shape check (
    (lookup_status = 'checked') = (lookup_account_name is not null and lookup_source is not null)
  ),
  constraint bank_verifications_compared_shape check (
    (lookup_status = 'checked' and compared_account_name = lookup_account_name)
    or (lookup_status <> 'checked' and compared_account_name = account_name)
  ),
  -- A mismatch is refused before it is recorded; an unregistered business's identity document
  -- must name the account holder exactly (owner decision 3).
  constraint bank_verifications_names_shape check (
    document_match <> 'mismatch'
    and (business_type = 'registered' or document_match = 'match')
  )
);

create index bank_verifications_org_idx on public.bank_verifications (organisation_id, created_at desc);
create index bank_verifications_account_idx on public.bank_verifications (account_id, version desc);

comment on table public.bank_verifications is
  'Company bank account verification (slice 9.5): one submission per version of a bank account, insert-only. The documents shown, the name on them as typed, the bank lookup''s answer and the normalised name comparisons. No document numbers. Decided in bank_verification_decisions.';

create trigger bank_verifications_guard before update or delete on public.bank_verifications
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.bank_verification_kept();
create trigger bank_verifications_no_truncate before truncate on public.bank_verifications
  for each statement execute function private.append_only_no_truncate();
alter table public.bank_verifications enable always trigger bank_verifications_guard;
alter table public.bank_verifications enable always trigger bank_verifications_no_truncate;
create trigger bank_verifications_audit after insert on public.bank_verifications
  for each row execute function private.bank_verification_audit_insert();

-- ---------------------------------------------------------------------------------------------
-- 3. bank_verification_files
-- ---------------------------------------------------------------------------------------------

create table public.bank_verification_files (
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  verification_id uuid not null,
  -- What the document is. CAC document names are for the submitter to choose; confirm the list
  -- with an adviser (docs/RULES_NIGERIA.md "Bank account verification documents").
  document_kind text not null
    constraint bank_verification_files_kind_value check (
      document_kind in ('registration_certificate', 'registration_status', 'identity_document', 'other')
    ),
  file_name text not null
    constraint bank_verification_files_file_name_text check (
      file_name = btrim(file_name)
      and char_length(file_name) between 1 and 120
      and file_name !~ '[\x01-\x1f\x7f-\x9f<>"\\/:*?|]'
      and file_name !~ '^\.'
    ),
  file_ext text not null
    constraint bank_verification_files_file_ext_value check (file_ext in ('pdf', 'png', 'jpg')),
  mime_type text not null
    constraint bank_verification_files_mime_type_value check (
      (file_ext = 'pdf' and mime_type = 'application/pdf')
      or (file_ext = 'png' and mime_type = 'image/png')
      or (file_ext = 'jpg' and mime_type = 'image/jpeg')
    ),
  storage_path text not null constraint bank_verification_files_storage_path_key unique,
  size_bytes bigint not null constraint bank_verification_files_size_range check (size_bytes between 1 and 10485760),
  sha256 text not null constraint bank_verification_files_sha256_format check (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by uuid not null,
  created_at timestamptz not null default now(),
  constraint bank_verification_files_organisation_id_id_key unique (organisation_id, id),
  constraint bank_verification_files_verification_fkey foreign key (organisation_id, verification_id)
    references public.bank_verifications (organisation_id, id),
  constraint bank_verification_files_storage_path_shape check (
    storage_path = organisation_id::text || '/' || id::text || '.' || file_ext
  )
);

create index bank_verification_files_verification_idx
  on public.bank_verification_files (organisation_id, verification_id);

comment on table public.bank_verification_files is
  'The documents behind a bank verification (slice 9.5) in the private bank-verification bucket, recorded by the server after its magic-byte check. Insert-only. Opened by 60-second signed URLs after an audited read.';

create trigger bank_verification_files_guard before update or delete on public.bank_verification_files
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.bank_verification_kept();
create trigger bank_verification_files_no_truncate before truncate on public.bank_verification_files
  for each statement execute function private.append_only_no_truncate();
alter table public.bank_verification_files enable always trigger bank_verification_files_guard;
alter table public.bank_verification_files enable always trigger bank_verification_files_no_truncate;
create trigger bank_verification_files_audit after insert on public.bank_verification_files
  for each row execute function private.bank_verification_audit_insert();

-- ---------------------------------------------------------------------------------------------
-- 4. bank_verification_decisions
-- ---------------------------------------------------------------------------------------------

create table public.bank_verification_decisions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  verification_id uuid not null,
  decision text not null
    constraint bank_verification_decisions_value check (
      decision in ('approved', 'rejected', 'withdrawn', 'solo_approved', 'cancelled', 'reverted')
    ),
  -- The person; for `cancelled`, the owner whose emailed link was used; null only for `reverted`
  -- (the database, when a second approver joined).
  decided_by uuid,
  note text
    constraint bank_verification_decisions_note_text check (
      note is null or (
        note = btrim(note) and char_length(note) between 3 and 500
        and note !~ '[\x01-\x1f\x7f-\x9f<>]' and note !~* '(://|www\.)'
      )
    ),
  -- A held approval (solo_approved always; approved when someone new is involved, rule 10's 7-day
  -- hold, review fix M4): when it counts (7 days), when its email with the cancel link went, and
  -- when its reminder went.
  hold_ends_at timestamptz,
  notified_at timestamptz,
  reminded_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  constraint bank_verification_decisions_organisation_id_id_key unique (organisation_id, id),
  constraint bank_verification_decisions_verification_fkey foreign key (organisation_id, verification_id)
    references public.bank_verifications (organisation_id, id),
  constraint bank_verification_decisions_shape check (
    (decision <> 'solo_approved' or hold_ends_at is not null)
    and (hold_ends_at is null or decision in ('solo_approved', 'approved'))
    and (hold_ends_at is not null or (notified_at is null and reminded_at is null))
    and ((decision = 'reverted') = (decided_by is null))
    and (decision <> 'rejected' or note is not null)
  )
);

create index bank_verification_decisions_verification_idx
  on public.bank_verification_decisions (verification_id, created_at desc);
create index bank_verification_decisions_hold_idx
  on public.bank_verification_decisions (hold_ends_at)
  where hold_ends_at is not null;

comment on table public.bank_verification_decisions is
  'Decisions on a bank verification (slice 9.5), insert-only: approved or rejected by a person other than the submitter, withdrawn by the submitter, or the solo path (solo_approved with a 7-day hold, cancelled from the emailed link, reverted when a second approver joins). The latest decides. Only notified_at and reminded_at of a solo approval are set later, once, by the server.';

-- Never removed; a solo approval's email and reminder are marked once each by the server (secret
-- key), and nothing else changes.
create function private.bank_verification_decisions_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and coalesce(auth.role(), '') = 'service_role' and auth.uid() is null
    and old.hold_ends_at is not null
    and (to_jsonb(new) - 'notified_at' - 'reminded_at') = (to_jsonb(old) - 'notified_at' - 'reminded_at')
    and (old.notified_at is null or new.notified_at is not distinct from old.notified_at)
    and (old.reminded_at is null or new.reminded_at is not distinct from old.reminded_at)
  then
    return new;
  end if;
  raise exception 'A bank verification decision is kept as written.' using errcode = 'MLBV1';
end;
$$;

revoke all on function private.bank_verification_decisions_guard() from public, anon, authenticated;

create trigger bank_verification_decisions_guard before update or delete on public.bank_verification_decisions
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.bank_verification_decisions_guard();
create trigger bank_verification_decisions_no_truncate before truncate on public.bank_verification_decisions
  for each statement execute function private.append_only_no_truncate();
alter table public.bank_verification_decisions enable always trigger bank_verification_decisions_guard;
alter table public.bank_verification_decisions enable always trigger bank_verification_decisions_no_truncate;
create trigger bank_verification_decisions_audit after insert on public.bank_verification_decisions
  for each row execute function private.bank_verification_audit_insert();

-- The server's marks on a solo approval, audited too.
create function private.bank_verification_decisions_audit_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    new.organisation_id,
    null,
    case when new.notified_at is distinct from old.notified_at
      then 'bank_verification.solo_notified' else 'bank_verification.solo_reminded' end,
    'bank_verification_decisions',
    new.id,
    jsonb_build_object('notified_at', old.notified_at, 'reminded_at', old.reminded_at),
    jsonb_build_object('notified_at', new.notified_at, 'reminded_at', new.reminded_at)
  );
  return null;
end;
$$;

revoke all on function private.bank_verification_decisions_audit_update() from public, anon, authenticated;

create trigger bank_verification_decisions_audit_update after update on public.bank_verification_decisions
  for each row execute function private.bank_verification_decisions_audit_update();

-- ---------------------------------------------------------------------------------------------
-- 5. Row-level security and areas (CR.4: Settings). Written only by the definers below (each
--    checks the area), so no write guard; a role hiding Settings reads none of it.
-- ---------------------------------------------------------------------------------------------

alter table public.bank_verifications enable row level security;
alter table public.bank_verification_files enable row level security;
alter table public.bank_verification_decisions enable row level security;

create policy bank_verifications_select on public.bank_verifications for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'finance'])
  ));
-- Review fix L1: the documents are opened only by the people who can approve (owner, super admin,
-- ops manager, Finance an owner confirmed) and by the person who sent them. Admins see the status.
create function private.bank_verification_document_org_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.organisation_id
  from public.memberships m
  where m.user_id = (select private.session_uid())
    and (
      m.packs && array['owner', 'super_admin', 'ops_manager']::public.membership_role[]
      or (m.packs && array['finance']::public.membership_role[]
        and m.payroll_approver_confirmed_at is not null)
    )
$$;

revoke all on function private.bank_verification_document_org_ids() from public, anon;
grant execute on function private.bank_verification_document_org_ids() to authenticated;

create policy bank_verification_files_select on public.bank_verification_files for select to authenticated
  using (
    organisation_id in (select private.bank_verification_document_org_ids())
    or (
      uploaded_by = (select private.session_uid())
      and organisation_id in (
        select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'finance'])
      )
    )
  );
create policy bank_verification_decisions_select on public.bank_verification_decisions for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'finance'])
  ));

revoke all on table public.bank_verifications from anon, authenticated, service_role;
revoke all on table public.bank_verification_files from anon, authenticated, service_role;
revoke all on table public.bank_verification_decisions from anon, authenticated, service_role;
grant select on table public.bank_verifications to authenticated, service_role;
grant select on table public.bank_verification_files to authenticated, service_role;
grant select on table public.bank_verification_decisions to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('bank_verification_uploads', '{settings}', null, null, false, null),
  ('bank_verifications', '{settings}', null, null, false, null),
  ('bank_verification_files', '{settings}', null, null, false, null),
  ('bank_verification_decisions', '{settings}', null, null, false, null);

create policy bank_verification_uploads_area on public.bank_verification_uploads as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['settings'])));
create policy bank_verifications_area on public.bank_verifications as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['settings'])));
create policy bank_verification_files_area on public.bank_verification_files as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['settings'])));
create policy bank_verification_decisions_area on public.bank_verification_decisions as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['settings'])));

-- ---------------------------------------------------------------------------------------------
-- 6. Status
-- ---------------------------------------------------------------------------------------------

-- A verification's status at p_at, from its latest decision made by then:
--   pending (none yet, or reverted), on_hold (a held approval, hold running), verified (approved;
--   or held with the hold ended and its email sent), lapsed (held, hold ended, its email never
--   went: waiting again), rejected, withdrawn, cancelled.
-- src/lib/bank-verification.ts verificationStatus is the same rule (tests compare them).
create function private.bank_verification_state(p_verification_id uuid, p_at timestamptz)
returns table (status text, verified_at timestamptz, decision_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  with latest as (
    select d.*
    from public.bank_verification_decisions d
    where d.verification_id = p_verification_id
      and d.created_at <= p_at
    order by d.created_at desc, d.id desc
    limit 1
  )
  select
    case
      when l.decision is null or l.decision = 'reverted' then 'pending'
      -- A held approval (solo, or with someone new) counts once its hold ends and its email went.
      when l.hold_ends_at is not null then
        case
          when l.hold_ends_at > p_at then 'on_hold'
          when l.notified_at is not null and l.notified_at <= p_at then 'verified'
          else 'lapsed'
        end
      when l.decision = 'approved' then 'verified'
      else l.decision
    end,
    case
      when l.hold_ends_at is not null then
        case when l.hold_ends_at <= p_at and l.notified_at is not null and l.notified_at <= p_at
          then l.hold_ends_at end
      when l.decision = 'approved' then l.created_at
    end,
    l.id
  from (select 1) one
  left join latest l on true
$$;

revoke all on function private.bank_verification_state(uuid, timestamptz) from public, anon, authenticated;

-- The account's latest verification (by version) made by p_at, and its status then.
create function private.bank_account_verification(
  p_organisation_id uuid,
  p_account_id uuid,
  p_at timestamptz
)
returns table (
  verification_id uuid,
  status text,
  verified_at timestamptz,
  business_type text,
  lookup_status text,
  lookup_source text,
  document_match text
)
language sql
stable
security definer
set search_path = ''
as $$
  select v.id, s.status, s.verified_at, v.business_type, v.lookup_status, v.lookup_source,
    v.document_match
  from public.bank_verifications v
  cross join lateral private.bank_verification_state(v.id, p_at) s
  where v.organisation_id = p_organisation_id
    and v.account_id = p_account_id
    and v.created_at <= p_at
  order by v.version desc
  limit 1
$$;

revoke all on function private.bank_account_verification(uuid, uuid, timestamptz) from public, anon, authenticated;

-- For invoices (the server, secret key only): whether the account was verified at p_at (the
-- moment the invoice's posting read it, public.invoice_document_bank_at). No row when it wasn't.
create function private.bank_verification_as_of(
  p_organisation_id uuid,
  p_account_id uuid,
  p_at timestamptz
)
returns table (
  verification_id uuid,
  verified_at timestamptz,
  business_type text,
  lookup_status text,
  lookup_source text,
  document_match text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server reads this for invoices.' using errcode = '42501';
  end if;
  return query
  select b.verification_id, b.verified_at, b.business_type, b.lookup_status, b.lookup_source,
    b.document_match
  from private.bank_account_verification(p_organisation_id, p_account_id, p_at) b
  where b.status = 'verified';
end;
$$;

revoke all on function private.bank_verification_as_of(uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function private.bank_verification_as_of(uuid, uuid, timestamptz) to service_role;

create function public.bank_verification_as_of(
  p_organisation_id uuid,
  p_account_id uuid,
  p_at timestamptz
)
returns table (
  verification_id uuid,
  verified_at timestamptz,
  business_type text,
  lookup_status text,
  lookup_source text,
  document_match text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.bank_verification_as_of(p_organisation_id, p_account_id, p_at)
$$;

revoke all on function public.bank_verification_as_of(uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.bank_verification_as_of(uuid, uuid, timestamptz) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 7. Submitting (uploads as the person; the record on the server's secret-key path)
-- ---------------------------------------------------------------------------------------------

-- Records an upload the person is about to make and returns its id and path; the server then
-- signs an upload link for that path only. At most 20 started a person in 24 hours (MLBV9).
create function private.start_bank_verification_upload(p_organisation_id uuid, p_file_ext text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.session_uid();
  v_id uuid := gen_random_uuid();
  v_path text;
begin
  perform private.assert_bank_verification_member(
    p_organisation_id, v_actor, private.bank_verification_member_packs());
  if p_file_ext is null or p_file_ext not in ('pdf', 'png', 'jpg') then
    raise exception 'Upload a PDF, PNG or JPEG.' using errcode = 'MLBVC';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('bank_verification_upload:' || v_actor::text, 0));
  if (
    select count(*) from public.bank_verification_uploads u
    where u.uploaded_by = v_actor and u.created_at > now() - interval '24 hours'
  ) >= 20 then
    raise exception 'That''s 20 documents today. Try again tomorrow.' using errcode = 'MLBV9';
  end if;
  v_path := p_organisation_id::text || '/' || v_id::text || '.' || p_file_ext;
  insert into public.bank_verification_uploads (id, organisation_id, uploaded_by, file_ext, storage_path)
  values (v_id, p_organisation_id, v_actor, p_file_ext, v_path);
  return jsonb_build_object('id', v_id, 'path', v_path);
end;
$$;

revoke all on function private.start_bank_verification_upload(uuid, text) from public, anon, authenticated;
grant execute on function private.start_bank_verification_upload(uuid, text) to authenticated;

create function public.start_bank_verification_upload(p_organisation_id uuid, p_file_ext text)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.start_bank_verification_upload(p_organisation_id, p_file_ext)
$$;

revoke all on function public.start_bank_verification_upload(uuid, text) from public, anon;
grant execute on function public.start_bank_verification_upload(uuid, text) to authenticated;

-- The checks before anything is sent (review fix L3: the server runs them through
-- bank_verification_send_check before it asks the bank for the account name, and
-- record_bank_verification runs them again): the account is approved or in use (MLBV8), it has no
-- verification waiting or done (MLBV2), and the company has sent fewer than 5 today (MLBV9).
-- Takes the account's and the company's locks.
create function private.bank_verification_assert_can_send(p_organisation_id uuid, p_account_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_open text;
begin
  perform pg_advisory_xact_lock(hashtextextended('bank_verification:' || p_account_id::text, 0));
  select a.status::text into v_status
  from public.organisation_bank_accounts a
  where a.organisation_id = p_organisation_id and a.id = p_account_id;
  if v_status is null or v_status not in ('approved', 'active') then
    raise exception 'Only an approved account, or the one in use, can be verified.' using errcode = 'MLBV8';
  end if;
  select b.status into v_open
  from private.bank_account_verification(p_organisation_id, p_account_id, clock_timestamp()) b;
  if v_open in ('pending', 'on_hold', 'lapsed', 'verified') then
    raise exception 'This account already has a verification waiting or done.' using errcode = 'MLBV2';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('bank_verification_org:' || p_organisation_id::text, 0));
  if (
    select count(*) from public.bank_verifications v
    where v.organisation_id = p_organisation_id and v.created_at > now() - interval '24 hours'
  ) >= 5 then
    raise exception 'That''s 5 verifications today. Try again tomorrow.' using errcode = 'MLBV9';
  end if;
end;
$$;

revoke all on function private.bank_verification_assert_can_send(uuid, uuid) from public, anon, authenticated;

-- The dry run, as the person (review fix L3): refuses what record_bank_verification would refuse
-- before the server spends a name lookup.
create function private.bank_verification_send_check(p_organisation_id uuid, p_account_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.assert_bank_verification_member(
    p_organisation_id, private.session_uid(), private.bank_verification_member_packs());
  perform private.bank_verification_assert_can_send(p_organisation_id, p_account_id);
end;
$$;

revoke all on function private.bank_verification_send_check(uuid, uuid) from public, anon, authenticated;
grant execute on function private.bank_verification_send_check(uuid, uuid) to authenticated;

create function public.bank_verification_send_check(p_organisation_id uuid, p_account_id uuid)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.bank_verification_send_check(p_organisation_id, p_account_id)
$$;

revoke all on function public.bank_verification_send_check(uuid, uuid) from public, anon;
grant execute on function public.bank_verification_send_check(uuid, uuid) to authenticated;

-- Records a submission for p_actor (checked here): the account must be approved (on hold) or in
-- use, with no verification of it open or done (MLBV2); the names as the server compared them
-- (a mismatch, or anything but an exact match for an unregistered business, is refused, MLBV3);
-- 1 to 5 documents, each an upload p_actor started here in the last 90 minutes, of the kinds the
-- business type needs (MLBVC); at most 5 submissions a company a day (MLBV9). The secret key
-- only: the lookup's answer comes from the server, never from the browser.
-- p_files: [{"id": uuid, "kind": text, "file_ext": text, "file_name": text, "size_bytes": n,
--            "sha256": text}, ...]
create function private.record_bank_verification(
  p_actor uuid,
  p_organisation_id uuid,
  p_account_id uuid,
  p_business_type text,
  p_document_name text,
  p_note text,
  p_lookup_status text,
  p_lookup_source text,
  p_lookup_account_name text,
  p_document_match text,
  p_company_match text,
  p_document_company_match text,
  p_files jsonb
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_account record;
  v_org record;
  v_open text;
  v_version integer;
  v_id uuid := gen_random_uuid();
  v_file jsonb;
  v_kinds text[] := '{}';
  v_name text := nullif(btrim(regexp_replace(coalesce(p_document_name, ''), '\s+', ' ', 'g')), '');
  v_note text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server records bank verifications.' using errcode = '42501';
  end if;
  perform private.assert_bank_verification_member(
    p_organisation_id, p_actor, private.bank_verification_member_packs());

  if v_name is null or char_length(v_name) not between 2 and 200
    or v_name ~ '[\x01-\x1f\x7f-\x9f<>]' or v_name ~* '(://|www\.)'
    or private.has_personal_number(v_name) then
    raise exception 'Type the name exactly as the documents show it, without numbers.' using errcode = '22023';
  end if;
  if v_note is not null and (char_length(v_note) not between 3 and 500
    or v_note ~ '[\x01-\x1f\x7f-\x9f<>]' or v_note ~* '(://|www\.)'
    or private.has_personal_number(v_note)) then
    raise exception 'Keep the note to plain words, without numbers from the documents.' using errcode = '22023';
  end if;
  if p_business_type is null or p_business_type not in ('registered', 'unregistered') then
    raise exception 'Choose registered or unregistered.' using errcode = '22023';
  end if;
  if p_document_match is null or p_document_match = 'mismatch'
    or (p_business_type = 'unregistered' and p_document_match <> 'match') then
    raise exception 'The name on the documents must be the same as the account name.' using errcode = 'MLBV3';
  end if;

  -- The account, one open verification an account, and the daily cap (the same checks the server
  -- runs before the name lookup, review fix L3), under the locks.
  perform private.bank_verification_assert_can_send(p_organisation_id, p_account_id);
  select a.id, a.status, a.bank_name, a.account_name, a.bank_account_last4 into v_account
  from public.organisation_bank_accounts a
  where a.organisation_id = p_organisation_id and a.id = p_account_id;

  if p_lookup_status is null or p_lookup_status not in ('checked', 'not_available', 'failed')
    or ((p_lookup_status = 'checked') <> (p_lookup_account_name is not null and p_lookup_source is not null)) then
    raise exception 'The bank check''s answer is incomplete.' using errcode = '22023';
  end if;

  if jsonb_typeof(p_files) is distinct from 'array'
    or jsonb_array_length(p_files) not between 1 and 5 then
    raise exception 'Add 1 to 5 documents.' using errcode = 'MLBVC';
  end if;
  for v_file in select * from jsonb_array_elements(p_files) loop
    if not exists (
      select 1 from public.bank_verification_uploads u
      where u.id = (v_file ->> 'id')::uuid
        and u.organisation_id = p_organisation_id
        and u.uploaded_by = p_actor
        and u.file_ext = v_file ->> 'file_ext'
        and u.created_at > now() - interval '90 minutes'
    ) or exists (
      select 1 from public.bank_verification_files f where f.id = (v_file ->> 'id')::uuid
    ) then
      raise exception 'Choose the documents again.' using errcode = 'MLBVC';
    end if;
    -- Review fix L2: the server stores generic names; a name holding a personal number is refused.
    if private.has_personal_number(coalesce(v_file ->> 'file_name', '')) then
      raise exception 'A document''s name can''t hold a number from it.' using errcode = 'MLBVC';
    end if;
    if (v_file ->> 'kind') is null
      or (p_business_type = 'registered' and (v_file ->> 'kind') not in ('registration_certificate', 'registration_status', 'other'))
      or (p_business_type = 'unregistered' and (v_file ->> 'kind') not in ('identity_document', 'other')) then
      raise exception 'Choose what each document is.' using errcode = 'MLBVC';
    end if;
    v_kinds := v_kinds || (v_file ->> 'kind');
  end loop;
  if p_business_type = 'registered' and not ('registration_certificate' = any (v_kinds)) then
    raise exception 'Add the business''s registration certificate.' using errcode = 'MLBVC';
  end if;
  if p_business_type = 'unregistered' and not ('identity_document' = any (v_kinds)) then
    raise exception 'Add the identity document.' using errcode = 'MLBVC';
  end if;

  select o.legal_name, o.trading_name into v_org from public.organisations o where o.id = p_organisation_id;
  select coalesce(max(v.version), 0) + 1 into v_version
  from public.bank_verifications v where v.account_id = p_account_id;

  perform set_config('metalira.audit_actor', p_actor::text, true);
  insert into public.bank_verifications (
    id, organisation_id, account_id, version, business_type, document_name,
    company_legal_name, company_trading_name, bank_name, account_name, account_last4,
    lookup_status, lookup_source, lookup_account_name, compared_account_name,
    document_match, company_match, document_company_match, note, submitted_by
  )
  values (
    v_id, p_organisation_id, p_account_id, v_version, p_business_type, v_name,
    nullif(btrim(v_org.legal_name), ''), nullif(btrim(v_org.trading_name), ''),
    v_account.bank_name, v_account.account_name, v_account.bank_account_last4,
    p_lookup_status, case when p_lookup_status = 'checked' then p_lookup_source end,
    case when p_lookup_status = 'checked' then p_lookup_account_name end,
    case when p_lookup_status = 'checked' then p_lookup_account_name else v_account.account_name end,
    p_document_match, p_company_match, p_document_company_match, v_note, p_actor
  );
  for v_file in select * from jsonb_array_elements(p_files) loop
    insert into public.bank_verification_files (
      id, organisation_id, verification_id, document_kind, file_name, file_ext, mime_type,
      storage_path, size_bytes, sha256, uploaded_by
    )
    values (
      (v_file ->> 'id')::uuid, p_organisation_id, v_id, v_file ->> 'kind', v_file ->> 'file_name',
      v_file ->> 'file_ext',
      case v_file ->> 'file_ext' when 'pdf' then 'application/pdf' when 'png' then 'image/png' else 'image/jpeg' end,
      p_organisation_id::text || '/' || (v_file ->> 'id') || '.' || (v_file ->> 'file_ext'),
      (v_file ->> 'size_bytes')::bigint, v_file ->> 'sha256', p_actor
    );
  end loop;
  perform set_config('metalira.audit_actor', '', true);
  return v_id;
end;
$$;

revoke all on function private.record_bank_verification(uuid, uuid, uuid, text, text, text, text, text, text, text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function private.record_bank_verification(uuid, uuid, uuid, text, text, text, text, text, text, text, text, text, jsonb)
  to service_role;

create function public.record_bank_verification(
  p_actor uuid,
  p_organisation_id uuid,
  p_account_id uuid,
  p_business_type text,
  p_document_name text,
  p_note text,
  p_lookup_status text,
  p_lookup_source text,
  p_lookup_account_name text,
  p_document_match text,
  p_company_match text,
  p_document_company_match text,
  p_files jsonb
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_bank_verification(
    p_actor, p_organisation_id, p_account_id, p_business_type, p_document_name, p_note,
    p_lookup_status, p_lookup_source, p_lookup_account_name, p_document_match, p_company_match,
    p_document_company_match, p_files)
$$;

revoke all on function public.record_bank_verification(uuid, uuid, uuid, text, text, text, text, text, text, text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_bank_verification(uuid, uuid, uuid, text, text, text, text, text, text, text, text, text, jsonb)
  to service_role;

-- ---------------------------------------------------------------------------------------------
-- 7b. Ops managers becoming or ceasing to be approvers (review fixes M2 and M4)
-- ---------------------------------------------------------------------------------------------
-- FP.3 records owners, super admins and Finance leaving (private.company_bank_approver_departures)
-- and when each became one (memberships.approver_since). The ops manager approves verifications
-- too (owner decision 3), so this table records an ops manager pack gained or lost: a loss closes
-- the solo path for 30 days, as FP.3's departures do (M2), and a gain starts the 7 days in which
-- their approvals are held (M4). Insert-only.
create table private.bank_verification_approver_events (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  user_id uuid not null,
  kind text not null constraint bank_verification_approver_events_kind check (kind in ('gained', 'left')),
  at timestamptz not null default clock_timestamp()
);

create index bank_verification_approver_events_org_idx
  on private.bank_verification_approver_events (organisation_id, kind, at desc);

comment on table private.bank_verification_approver_events is
  'Slice 9.5 review fixes M2 and M4: an ops manager pack gained or lost, per company and person. Read by the verification solo path (approver_left, 30 days) and the new-member hold (7 days). Insert-only; written only by the memberships trigger.';

alter table private.bank_verification_approver_events enable row level security;
revoke all on table private.bank_verification_approver_events from public, anon, authenticated, service_role;

create trigger bank_verification_approver_events_guard
  before update or delete on private.bank_verification_approver_events
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.bank_verification_kept();
create trigger bank_verification_approver_events_no_truncate
  before truncate on private.bank_verification_approver_events
  for each statement execute function private.append_only_no_truncate();
alter table private.bank_verification_approver_events enable always trigger bank_verification_approver_events_guard;
alter table private.bank_verification_approver_events enable always trigger bank_verification_approver_events_no_truncate;

-- AFTER UPDATE or DELETE on memberships: an ops manager pack gained or lost.
create function private.memberships_bank_verification_events()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_had boolean := old.packs @> array['ops_manager']::public.membership_role[];
  v_has boolean := tg_op = 'UPDATE' and new.packs @> array['ops_manager']::public.membership_role[]
    and new.organisation_id = old.organisation_id and new.user_id = old.user_id;
begin
  if v_had and not v_has then
    insert into private.bank_verification_approver_events (organisation_id, user_id, kind)
    values (old.organisation_id, old.user_id, 'left');
  end if;
  if tg_op = 'UPDATE' and new.packs @> array['ops_manager']::public.membership_role[] and not (v_had and v_has) then
    insert into private.bank_verification_approver_events (organisation_id, user_id, kind)
    values (new.organisation_id, new.user_id, 'gained');
  end if;
  return null;
end;
$$;

revoke all on function private.memberships_bank_verification_events() from public, anon, authenticated;

create trigger memberships_bank_verification_events
  -- Re-review fix L-3: only the columns that change who holds which pack in which company.
  after update of role, packs, custom_role_id, user_id, organisation_id or delete on public.memberships
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.memberships_bank_verification_events();
alter table public.memberships enable always trigger memberships_bank_verification_events;

-- Rule 10's 7-day hold (review fix M4): true when the sender joined the company, or the approver
-- joined it or became an approver (approver_since for owner, super admin and Finance; an ops
-- manager pack gained, above), less than 7 days ago. A sender who has left counts as new.
create function private.bank_verification_new_member(
  p_organisation_id uuid,
  p_sender uuid,
  p_approver uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    coalesce((
      select max(m.created_at) from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = p_sender
    ), clock_timestamp()) > clock_timestamp() - interval '7 days'
    or coalesce((
      select greatest(
        m.created_at,
        coalesce(m.approver_since, m.created_at),
        coalesce((
          select max(e.at) from private.bank_verification_approver_events e
          where e.organisation_id = p_organisation_id and e.user_id = p_approver and e.kind = 'gained'
        ), m.created_at)
      )
      from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = p_approver
    ), clock_timestamp()) > clock_timestamp() - interval '7 days'
$$;

revoke all on function private.bank_verification_new_member(uuid, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 8. Deciding (as the signed-in person)
-- ---------------------------------------------------------------------------------------------

-- Locks the verification's account and returns the verification with its status now. P0002 when
-- it isn't the company's.
create function private.bank_verification_for_decision(p_organisation_id uuid, p_verification_id uuid)
returns table (
  id uuid,
  account_id uuid,
  business_type text,
  document_match text,
  submitted_by uuid,
  status text,
  decision_id uuid
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v record;
begin
  select x.id, x.account_id, x.business_type, x.document_match, x.submitted_by into v
  from public.bank_verifications x
  where x.organisation_id = p_organisation_id and x.id = p_verification_id;
  if not found then
    raise exception 'That verification wasn''t found.' using errcode = 'P0002';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('bank_verification:' || v.account_id::text, 0));
  return query
  select v.id, v.account_id, v.business_type, v.document_match, v.submitted_by, s.status, s.decision_id
  from private.bank_verification_state(v.id, clock_timestamp()) s;
end;
$$;

revoke all on function private.bank_verification_for_decision(uuid, uuid) from public, anon, authenticated;

-- The checks an approval (two-person or solo) makes on the verification itself.
create function private.bank_verification_assert_approvable(
  p_organisation_id uuid,
  p_account_id uuid,
  p_business_type text,
  p_document_match text,
  p_note text
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.organisation_bank_accounts a
    where a.organisation_id = p_organisation_id and a.id = p_account_id
      and a.status in ('approved', 'active')
  ) then
    raise exception 'This account is no longer approved or in use, so it can''t be verified. Reject it.'
      using errcode = 'MLBV8';
  end if;
  if p_document_match = 'mismatch' or (p_business_type = 'unregistered' and p_document_match <> 'match') then
    raise exception 'The name on the documents must be the same as the account name.' using errcode = 'MLBV3';
  end if;
  if p_document_match = 'partial' and char_length(coalesce(btrim(p_note), '')) < 10 then
    raise exception 'The names are close but not the same. Say why the documents and the account belong to the same business (at least 10 characters).'
      using errcode = 'MLBV7';
  end if;
end;
$$;

revoke all on function private.bank_verification_assert_approvable(uuid, uuid, text, text, text)
  from public, anon, authenticated;

-- Approve or reject (owner, super admin, ops manager or Finance; never the submitter, MLBV4;
-- Finance given by a super admin only once an owner confirmed it, MLCR8 as rule 10 says).
create function private.decide_bank_verification(
  p_organisation_id uuid,
  p_verification_id uuid,
  p_decision text,
  p_note text
)
returns public.bank_verification_decisions
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.session_uid();
  v record;
  v_note text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
  v_row public.bank_verification_decisions;
begin
  perform private.assert_bank_verification_member(
    p_organisation_id, v_actor, private.bank_verification_approver_packs());
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_actor
      and (
        m.packs && array['owner', 'super_admin', 'ops_manager']::public.membership_role[]
        or m.payroll_approver_confirmed_at is not null
      )
  ) then
    raise exception 'An owner needs to confirm your access before you can approve bank changes.'
      using errcode = 'MLCR8';
  end if;
  if p_decision is null or p_decision not in ('approve', 'reject') then
    raise exception 'Choose approve or reject.' using errcode = '22023';
  end if;
  if v_note is not null and (char_length(v_note) not between 3 and 500
    or v_note ~ '[\x01-\x1f\x7f-\x9f<>]' or v_note ~* '(://|www\.)'
    or private.has_personal_number(v_note)) then
    raise exception 'Keep the note to plain words, without numbers from the documents.' using errcode = '22023';
  end if;

  select * into v from private.bank_verification_for_decision(p_organisation_id, p_verification_id);
  if v.submitted_by = v_actor then
    raise exception 'Someone other than the person who sent the documents must decide.' using errcode = 'MLBV4';
  end if;
  if v.status not in ('pending', 'lapsed') then
    raise exception 'This verification isn''t waiting for a decision.' using errcode = 'MLBV6';
  end if;
  if p_decision = 'reject' then
    if v_note is null then
      raise exception 'Say why it''s rejected, so the person who sent it can put it right.' using errcode = 'MLBV7';
    end if;
  else
    perform private.bank_verification_assert_approvable(
      p_organisation_id, v.account_id, v.business_type, v.document_match, v_note);
  end if;

  -- Review fix M4: someone new involved (rule 10): the approval waits 7 days, every owner is
  -- emailed the cancel link and a reminder, and it counts only once that email went.
  insert into public.bank_verification_decisions (organisation_id, verification_id, decision, decided_by, note, hold_ends_at)
  values (
    p_organisation_id, v.id, case p_decision when 'approve' then 'approved' else 'rejected' end, v_actor, v_note,
    case when p_decision = 'approve'
      and private.bank_verification_new_member(p_organisation_id, v.submitted_by, v_actor)
      then clock_timestamp() + interval '7 days' end
  )
  returning * into v_row;
  return v_row;
end;
$$;

revoke all on function private.decide_bank_verification(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function private.decide_bank_verification(uuid, uuid, text, text) to authenticated;

create function public.decide_bank_verification(
  p_organisation_id uuid,
  p_verification_id uuid,
  p_decision text,
  p_note text default null
)
returns public.bank_verification_decisions
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.decide_bank_verification(p_organisation_id, p_verification_id, p_decision, p_note)
$$;

revoke all on function public.decide_bank_verification(uuid, uuid, text, text) from public, anon;
grant execute on function public.decide_bank_verification(uuid, uuid, text, text) to authenticated;

-- The submitter takes their submission back while it waits.
create function private.withdraw_bank_verification(p_organisation_id uuid, p_verification_id uuid)
returns public.bank_verification_decisions
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.session_uid();
  v record;
  v_row public.bank_verification_decisions;
begin
  perform private.assert_bank_verification_member(
    p_organisation_id, v_actor, private.bank_verification_member_packs());
  select * into v from private.bank_verification_for_decision(p_organisation_id, p_verification_id);
  if v.submitted_by is distinct from v_actor then
    raise exception 'Only the person who sent the documents can withdraw them.' using errcode = '42501';
  end if;
  if v.status not in ('pending', 'lapsed') then
    raise exception 'This verification isn''t waiting for a decision.' using errcode = 'MLBV6';
  end if;
  insert into public.bank_verification_decisions (organisation_id, verification_id, decision, decided_by)
  values (p_organisation_id, v.id, 'withdrawn', v_actor)
  returning * into v_row;
  return v_row;
end;
$$;

revoke all on function private.withdraw_bank_verification(uuid, uuid) from public, anon, authenticated;
grant execute on function private.withdraw_bank_verification(uuid, uuid) to authenticated;

create function public.withdraw_bank_verification(p_organisation_id uuid, p_verification_id uuid)
returns public.bank_verification_decisions
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.withdraw_bank_verification(p_organisation_id, p_verification_id)
$$;

revoke all on function public.withdraw_bank_verification(uuid, uuid) from public, anon;
grant execute on function public.withdraw_bank_verification(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 9. The solo path (FP.3's rules)
-- ---------------------------------------------------------------------------------------------

-- Why p_user_id can't confirm their own verification alone, or null when they may (review fix M1:
-- its own ordered list, calling the same parts as FP.3's blocker, so no closure is skipped):
-- not_owner; other_approver (another owner, super admin, ops manager or Finance); approver_left
-- (an owner, super admin or Finance, FP.3's table, or an ops manager, this slice's, removed or
-- demoted in the last 30 days, M2); too_new (an owner for less than 7 days, from approver_since);
-- email_changed (14 days); recent_recovery (FP.3's private.solo_recent_recovery: a recovery or
-- emailed sign-in link, or a new password, in 14 days); cancelled_by_link (any solo link used in
-- 30 days, FP.3's table). FP.3's two account-change reasons (no account in force, a solo account
-- change in 30 days) aren't closures here; a held account is refused at confirm (M3).
create function private.bank_verification_solo_blocker(p_organisation_id uuid, p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_since timestamptz;
begin
  select coalesce(m.approver_since, m.created_at) into v_since
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = p_user_id
    and m.role::text = 'owner';
  if not found then
    return 'not_owner';
  end if;
  if exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id <> p_user_id
      and m.packs && private.bank_verification_approver_packs()
  ) then
    return 'other_approver';
  end if;
  if exists (
    select 1 from private.company_bank_approver_departures d
    where d.organisation_id = p_organisation_id
      and d.departed_at > now() - interval '30 days'
  ) or exists (
    select 1 from private.bank_verification_approver_events e
    where e.organisation_id = p_organisation_id
      and e.kind = 'left'
      and e.at > now() - interval '30 days'
  ) then
    return 'approver_left';
  end if;
  if v_since > now() - interval '7 days' then
    return 'too_new';
  end if;
  if exists (
    select 1 from auth.users u
    where u.id = p_user_id
      and u.email_change_sent_at is not null
      and u.email_change_sent_at > now() - interval '14 days'
  ) then
    return 'email_changed';
  end if;
  if private.solo_recent_recovery(p_user_id) then
    return 'recent_recovery';
  end if;
  if exists (
    select 1 from private.solo_bank_cancel_tokens t
    where t.organisation_id = p_organisation_id
      and t.used_at is not null
      and t.used_at > now() - interval '30 days'
  ) then
    return 'cancelled_by_link';
  end if;
  return null;
end;
$$;

revoke all on function private.bank_verification_solo_blocker(uuid, uuid) from public, anon, authenticated;

-- For the page: 'open', or why not.
create function private.bank_verification_solo_status(p_organisation_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.session_uid();
begin
  perform private.assert_bank_verification_member(
    p_organisation_id, v_actor, private.bank_verification_member_packs());
  return coalesce(private.bank_verification_solo_blocker(p_organisation_id, v_actor), 'open');
end;
$$;

revoke all on function private.bank_verification_solo_status(uuid) from public, anon, authenticated;
grant execute on function private.bank_verification_solo_status(uuid) to authenticated;

create function public.bank_verification_solo_status(p_organisation_id uuid)
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select private.bank_verification_solo_status(p_organisation_id)
$$;

revoke all on function public.bank_verification_solo_status(uuid) from public, anon;
grant execute on function public.bank_verification_solo_status(uuid) to authenticated;

-- The owner confirms their own submission alone: 7-day hold, then it counts once its email with
-- the cancel link went (the server marks it).
create function private.confirm_bank_verification_solo(
  p_organisation_id uuid,
  p_verification_id uuid,
  p_note text
)
returns public.bank_verification_decisions
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.session_uid();
  v record;
  v_blocker text;
  v_note text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
  v_row public.bank_verification_decisions;
begin
  perform private.assert_bank_verification_member(
    p_organisation_id, v_actor, array['owner']::public.membership_role[]);
  if not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner can confirm alone.' using errcode = '42501';
  end if;
  if v_note is not null and (char_length(v_note) not between 3 and 500
    or v_note ~ '[\x01-\x1f\x7f-\x9f<>]' or v_note ~* '(://|www\.)'
    or private.has_personal_number(v_note)) then
    raise exception 'Keep the note to plain words, without numbers from the documents.' using errcode = '22023';
  end if;
  -- Under the company lock FP.3's confirm takes, so a second approver joining can't race it.
  -- Re-review fix L-2: FOR NO KEY UPDATE, so a membership insert's foreign-key share lock on the
  -- company row never deadlocks with it; the revert trigger below takes the same lock.
  perform 1 from public.organisations o where o.id = p_organisation_id for no key update;
  select * into v from private.bank_verification_for_decision(p_organisation_id, p_verification_id);
  if v.submitted_by is distinct from v_actor then
    raise exception 'The solo path confirms only your own documents.' using errcode = 'MLBV4';
  end if;
  if v.status not in ('pending', 'lapsed') then
    raise exception 'This verification isn''t waiting for a decision.' using errcode = 'MLBV6';
  end if;
  v_blocker := private.bank_verification_solo_blocker(p_organisation_id, v_actor);
  -- Review fix M3 (Claude default under the owner's delegation, 12 Dec 2026): an account whose
  -- own change was made alone or held for someone new needs a second person to verify it.
  if v_blocker is null and exists (
    select 1 from public.organisation_bank_accounts a
    where a.organisation_id = p_organisation_id and a.id = v.account_id
      and (a.solo_change or a.new_approver_hold)
  ) then
    v_blocker := 'held_account';
  end if;
  if v_blocker is not null then
    raise exception 'You can''t confirm this alone now (%).', v_blocker using errcode = 'MLBVA';
  end if;
  if not private.fresh_password_sign_in(interval '5 minutes') then
    raise exception 'Enter your password again to confirm it''s you.' using errcode = 'MLBVB';
  end if;
  perform private.bank_verification_assert_approvable(
    p_organisation_id, v.account_id, v.business_type, v.document_match, v_note);

  insert into public.bank_verification_decisions (
    organisation_id, verification_id, decision, decided_by, note, hold_ends_at
  )
  values (
    p_organisation_id, v.id, 'solo_approved', v_actor, v_note, clock_timestamp() + interval '7 days'
  )
  returning * into v_row;
  return v_row;
end;
$$;

revoke all on function private.confirm_bank_verification_solo(uuid, uuid, text) from public, anon, authenticated;
grant execute on function private.confirm_bank_verification_solo(uuid, uuid, text) to authenticated;

create function public.confirm_bank_verification_solo(
  p_organisation_id uuid,
  p_verification_id uuid,
  p_note text default null
)
returns public.bank_verification_decisions
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.confirm_bank_verification_solo(p_organisation_id, p_verification_id, p_note)
$$;

revoke all on function public.confirm_bank_verification_solo(uuid, uuid, text) from public, anon;
grant execute on function public.confirm_bank_verification_solo(uuid, uuid, text) to authenticated;

-- A second approver joining (or a member gaining an approver pack) during a solo hold sends it
-- back to waiting for a second person, as FP.3 (ENABLE ALWAYS).
create function private.memberships_bank_verification_revert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (new.packs && private.bank_verification_approver_packs()) then
    return null;
  end if;
  if tg_op = 'UPDATE' and old.packs && private.bank_verification_approver_packs() then
    return null;
  end if;
  -- Re-review fix M-1: the company lock confirm_bank_verification_solo takes, before the states
  -- are read, so a confirm and a second approver joining at once end either with the approval
  -- reverted (the confirm committed first) or with the confirm refused (other_approver).
  perform 1 from public.organisations o where o.id = new.organisation_id for no key update;
  insert into public.bank_verification_decisions (organisation_id, verification_id, decision, decided_by)
  select v.organisation_id, v.id, 'reverted', null
  from public.bank_verifications v
  cross join lateral private.bank_verification_state(v.id, clock_timestamp()) s
  join public.bank_verification_decisions d on d.id = s.decision_id
  where v.organisation_id = new.organisation_id
    and s.status = 'on_hold'
    and d.decision = 'solo_approved'
    and d.decided_by is distinct from new.user_id;
  return null;
end;
$$;

revoke all on function private.memberships_bank_verification_revert() from public, anon, authenticated;

create trigger memberships_bank_verification_revert
  after insert or update on public.memberships
  for each row execute function private.memberships_bank_verification_revert();
alter table public.memberships enable always trigger memberships_bank_verification_revert;

-- Solo approvals whose email with the cancel link hasn't gone, while at least 24 hours of the hold
-- are left (FP.3's re-review L-2). The secret key only.
create function private.bank_verification_solo_notices_due()
returns table (
  decision_id uuid,
  decision text,
  organisation_id uuid,
  verification_id uuid,
  hold_ends_at timestamptz,
  decided_by uuid,
  bank_name text,
  account_last4 text,
  organisation_name text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server reads this.' using errcode = '42501';
  end if;
  return query
  select d.id, d.decision, d.organisation_id, v.id, d.hold_ends_at, d.decided_by, v.bank_name, v.account_last4, o.name
  from public.bank_verification_decisions d
  join public.bank_verifications v on v.organisation_id = d.organisation_id and v.id = d.verification_id
  join public.organisations o on o.id = d.organisation_id
  cross join lateral private.bank_verification_state(v.id, clock_timestamp()) s
  where d.hold_ends_at is not null
    and d.notified_at is null
    and s.decision_id = d.id
    and s.status = 'on_hold'
    and d.hold_ends_at > clock_timestamp() + interval '24 hours'
  order by d.created_at
  limit 100;
end;
$$;

revoke all on function private.bank_verification_solo_notices_due() from public, anon, authenticated;
grant execute on function private.bank_verification_solo_notices_due() to service_role;

create function public.bank_verification_solo_notices_due()
returns table (
  decision_id uuid,
  decision text,
  organisation_id uuid,
  verification_id uuid,
  hold_ends_at timestamptz,
  decided_by uuid,
  bank_name text,
  account_last4 text,
  organisation_name text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.bank_verification_solo_notices_due()
$$;

revoke all on function public.bank_verification_solo_notices_due() from public, anon, authenticated;
grant execute on function public.bank_verification_solo_notices_due() to service_role;

-- Records that a solo approval's email went: once, while it is still the latest decision, on
-- hold, with at least 24 hours left. False otherwise.
create function private.mark_bank_verification_solo_notified(p_decision_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server marks this.' using errcode = '42501';
  end if;
  update public.bank_verification_decisions d
  set notified_at = clock_timestamp()
  where d.id = p_decision_id
    and d.hold_ends_at is not null
    and d.notified_at is null
    and d.hold_ends_at > clock_timestamp() + interval '24 hours'
    and (select s.decision_id from private.bank_verification_state(d.verification_id, clock_timestamp()) s) = d.id;
  get diagnostics v_n = row_count;
  return v_n = 1;
end;
$$;

revoke all on function private.mark_bank_verification_solo_notified(uuid) from public, anon, authenticated;
grant execute on function private.mark_bank_verification_solo_notified(uuid) to service_role;

create function public.mark_bank_verification_solo_notified(p_decision_id uuid)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.mark_bank_verification_solo_notified(p_decision_id)
$$;

revoke all on function public.mark_bank_verification_solo_notified(uuid) from public, anon, authenticated;
grant execute on function public.mark_bank_verification_solo_notified(uuid) to service_role;

-- Holds ending in the next 36 hours whose reminder hasn't gone (the daily job: one run always
-- falls between 36 and 12 hours before the end, as FP.3).
create function private.bank_verification_solo_reminders_due()
returns table (
  decision_id uuid,
  decision text,
  organisation_id uuid,
  verification_id uuid,
  hold_ends_at timestamptz,
  bank_name text,
  account_last4 text,
  organisation_name text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server reads this.' using errcode = '42501';
  end if;
  return query
  select d.id, d.decision, d.organisation_id, v.id, d.hold_ends_at, v.bank_name, v.account_last4, o.name
  from public.bank_verification_decisions d
  join public.bank_verifications v on v.organisation_id = d.organisation_id and v.id = d.verification_id
  join public.organisations o on o.id = d.organisation_id
  cross join lateral private.bank_verification_state(v.id, clock_timestamp()) s
  where d.hold_ends_at is not null
    and d.notified_at is not null
    and d.reminded_at is null
    and s.decision_id = d.id
    and s.status = 'on_hold'
    and d.hold_ends_at <= clock_timestamp() + interval '36 hours'
  order by d.hold_ends_at
  limit 100;
end;
$$;

revoke all on function private.bank_verification_solo_reminders_due() from public, anon, authenticated;
grant execute on function private.bank_verification_solo_reminders_due() to service_role;

create function public.bank_verification_solo_reminders_due()
returns table (
  decision_id uuid,
  decision text,
  organisation_id uuid,
  verification_id uuid,
  hold_ends_at timestamptz,
  bank_name text,
  account_last4 text,
  organisation_name text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.bank_verification_solo_reminders_due()
$$;

revoke all on function public.bank_verification_solo_reminders_due() from public, anon, authenticated;
grant execute on function public.bank_verification_solo_reminders_due() to service_role;

create function private.mark_bank_verification_solo_reminded(p_decision_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server marks this.' using errcode = '42501';
  end if;
  update public.bank_verification_decisions d
  set reminded_at = clock_timestamp()
  where d.id = p_decision_id
    and d.hold_ends_at is not null
    and d.notified_at is not null
    and d.reminded_at is null
    and d.hold_ends_at > clock_timestamp()
    and (select s.decision_id from private.bank_verification_state(d.verification_id, clock_timestamp()) s) = d.id;
  get diagnostics v_n = row_count;
  return v_n = 1;
end;
$$;

revoke all on function private.mark_bank_verification_solo_reminded(uuid) from public, anon, authenticated;
grant execute on function private.mark_bank_verification_solo_reminded(uuid) to service_role;

create function public.mark_bank_verification_solo_reminded(p_decision_id uuid)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.mark_bank_verification_solo_reminded(p_decision_id)
$$;

revoke all on function public.mark_bank_verification_solo_reminded(uuid) from public, anon, authenticated;
grant execute on function public.mark_bank_verification_solo_reminded(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 10. Cancel links, in FP.3's table
-- ---------------------------------------------------------------------------------------------

alter table private.solo_bank_cancel_tokens add column verification_decision_id uuid;
alter table private.solo_bank_cancel_tokens
  add constraint solo_bank_cancel_tokens_verification_fkey
  foreign key (organisation_id, verification_decision_id)
  references public.bank_verification_decisions (organisation_id, id);
create index solo_bank_cancel_tokens_verification_idx
  on private.solo_bank_cancel_tokens (verification_decision_id)
  where verification_decision_id is not null;

comment on column private.solo_bank_cancel_tokens.verification_decision_id is
  'Slice 9.5: set for a bank verification''s solo hold (the link cancels that decision); null for FP.3''s account changes. A used link of either kind closes every solo path for 30 days (private.solo_bank_change_blocker).';

-- As FP.3, with the new column kept too.
create or replace function private.solo_bank_cancel_tokens_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if (new.id, new.organisation_id, new.account_id, new.user_id, new.token_hash, new.expires_at,
        new.created_at, new.verification_decision_id)
      is not distinct from
       (old.id, old.organisation_id, old.account_id, old.user_id, old.token_hash, old.expires_at,
        old.created_at, old.verification_decision_id)
      and old.used_at is null and new.used_at is not null then
      return new;
    end if;
    raise exception 'A cancel link is used once and never changed.' using errcode = 'MLOS6';
  end if;
  raise exception 'Cancel links are kept as history.' using errcode = 'MLOS6';
end;
$$;

-- Records the link for one owner of a solo verification on hold, or returns the one already
-- recorded (the server derives the secret from the id). FP.3's lookup and cancel functions never
-- act on these: their account and hold never match a verification's.
create function private.issue_bank_verification_cancel_token(
  p_decision_id uuid,
  p_user_id uuid,
  p_token_id uuid,
  p_token_hash bytea
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  d record;
  v_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server issues cancel links.' using errcode = '42501';
  end if;
  select x.id, x.organisation_id, x.hold_ends_at, v.account_id into d
  from public.bank_verification_decisions x
  join public.bank_verifications v on v.organisation_id = x.organisation_id and v.id = x.verification_id
  cross join lateral private.bank_verification_state(v.id, clock_timestamp()) s
  where x.id = p_decision_id
    and x.hold_ends_at is not null
    and s.decision_id = x.id
    and s.status = 'on_hold';
  if not found then
    raise exception 'There is no verification on hold to cancel.' using errcode = 'MLOS7';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = d.organisation_id and m.user_id = p_user_id and m.role::text = 'owner'
  ) then
    raise exception 'Cancel links go to owners only.' using errcode = '42501';
  end if;
  insert into private.solo_bank_cancel_tokens (
    id, organisation_id, account_id, user_id, token_hash, expires_at, verification_decision_id
  )
  values (p_token_id, d.organisation_id, d.account_id, p_user_id, p_token_hash, d.hold_ends_at, d.id)
  on conflict (account_id, user_id, expires_at) do nothing;
  select t.id into v_id
  from private.solo_bank_cancel_tokens t
  where t.verification_decision_id = d.id and t.user_id = p_user_id;
  return v_id;
end;
$$;

revoke all on function private.issue_bank_verification_cancel_token(uuid, uuid, uuid, bytea) from public, anon, authenticated;
grant execute on function private.issue_bank_verification_cancel_token(uuid, uuid, uuid, bytea) to service_role;

create function public.issue_bank_verification_cancel_token(
  p_decision_id uuid,
  p_user_id uuid,
  p_token_id uuid,
  p_token_hash bytea
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.issue_bank_verification_cancel_token(p_decision_id, p_user_id, p_token_id, p_token_hash)
$$;

revoke all on function public.issue_bank_verification_cancel_token(uuid, uuid, uuid, bytea) from public, anon, authenticated;
grant execute on function public.issue_bank_verification_cancel_token(uuid, uuid, uuid, bytea) to service_role;

-- What the cancel page shows, once the server has checked the hash. No row for an unknown id or
-- an FP.3 link.
create function private.bank_verification_cancel_token_lookup(p_token_id uuid)
returns table (
  token_hash bytea,
  expires_at timestamptz,
  used_at timestamptz,
  decision_id uuid,
  on_hold boolean,
  hold_ends_at timestamptz,
  bank_name text,
  account_last4 text,
  organisation_name text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server reads cancel links.' using errcode = '42501';
  end if;
  return query
  select t.token_hash, t.expires_at, t.used_at, d.id,
    (s.decision_id = d.id and s.status = 'on_hold'),
    d.hold_ends_at, v.bank_name, v.account_last4, o.name
  from private.solo_bank_cancel_tokens t
  join public.bank_verification_decisions d
    on d.organisation_id = t.organisation_id and d.id = t.verification_decision_id
  join public.bank_verifications v on v.organisation_id = d.organisation_id and v.id = d.verification_id
  join public.organisations o on o.id = t.organisation_id
  cross join lateral private.bank_verification_state(v.id, clock_timestamp()) s
  where t.id = p_token_id;
end;
$$;

revoke all on function private.bank_verification_cancel_token_lookup(uuid) from public, anon, authenticated;
grant execute on function private.bank_verification_cancel_token_lookup(uuid) to service_role;

create function public.bank_verification_cancel_token_lookup(p_token_id uuid)
returns table (
  token_hash bytea,
  expires_at timestamptz,
  used_at timestamptz,
  decision_id uuid,
  on_hold boolean,
  hold_ends_at timestamptz,
  bank_name text,
  account_last4 text,
  organisation_name text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.bank_verification_cancel_token_lookup(p_token_id)
$$;

revoke all on function public.bank_verification_cancel_token_lookup(uuid) from public, anon, authenticated;
grant execute on function public.bank_verification_cancel_token_lookup(uuid) to service_role;

-- Uses a cancel link: checks the hash again, marks the link used, cancels the solo approval and
-- ends every session of the owner it was sent to, and makes them choose a new password, in one
-- transaction (as FP.3). The used link closes every solo path for 30 days.
create function private.cancel_bank_verification_by_token(p_token_id uuid, p_token_hash bytea)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  t record;
  s record;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server uses cancel links.' using errcode = '42501';
  end if;
  select x.id, x.organisation_id, x.user_id, x.token_hash, x.expires_at, x.used_at,
    x.verification_decision_id, d.verification_id, d.hold_ends_at, v.account_id
  into t
  from private.solo_bank_cancel_tokens x
  join public.bank_verification_decisions d
    on d.organisation_id = x.organisation_id and d.id = x.verification_decision_id
  join public.bank_verifications v on v.organisation_id = d.organisation_id and v.id = d.verification_id
  where x.id = p_token_id
  for update of x;
  if not found
    or p_token_hash is null
    or t.token_hash <> p_token_hash
    or t.used_at is not null
    or t.expires_at <= clock_timestamp() then
    raise exception 'This link can''t be used. It may have been used already or expired.'
      using errcode = 'MLOS6';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('bank_verification:' || t.account_id::text, 0));
  select * into s from private.bank_verification_state(t.verification_id, clock_timestamp());
  if s.decision_id is distinct from t.verification_decision_id or s.status <> 'on_hold' then
    raise exception 'This verification is no longer on hold, so there is nothing to cancel here.'
      using errcode = 'MLOS7';
  end if;

  update private.solo_bank_cancel_tokens x set used_at = clock_timestamp() where x.id = t.id;
  insert into public.bank_verification_decisions (organisation_id, verification_id, decision, decided_by, note)
  values (t.organisation_id, t.verification_id, 'cancelled', t.user_id, 'Cancelled from the emailed link.');
  delete from auth.sessions x where x.user_id = t.user_id;
  update auth.users u
  set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) - 'password_set_at'
  where u.id = t.user_id;
  return t.verification_id;
end;
$$;

revoke all on function private.cancel_bank_verification_by_token(uuid, bytea) from public, anon, authenticated;
grant execute on function private.cancel_bank_verification_by_token(uuid, bytea) to service_role;

create function public.cancel_bank_verification_by_token(p_token_id uuid, p_token_hash bytea)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.cancel_bank_verification_by_token(p_token_id, p_token_hash)
$$;

revoke all on function public.cancel_bank_verification_by_token(uuid, bytea) from public, anon, authenticated;
grant execute on function public.cancel_bank_verification_by_token(uuid, bytea) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 11. Notices and the sweep (secret key)
-- ---------------------------------------------------------------------------------------------

-- Uploads that never became a file: objects in `bank-verification` at least p_older_than_minutes
-- old that no bank_verification_files row names (the daily /api/cron/contract-documents job).
create function private.orphan_bank_verification_objects(
  p_older_than_minutes integer default 1440,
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
    raise exception 'Only the server sweeps uploads.' using errcode = '42501';
  end if;
  if p_older_than_minutes is null or p_older_than_minutes < 120
    or p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'Sweep uploads at least 2 hours old, up to 1000 at a time.' using errcode = '22023';
  end if;
  return query
    select o.name
    from storage.objects o
    where o.bucket_id = 'bank-verification'
      and o.created_at < now() - make_interval(mins => p_older_than_minutes)
      and not exists (
        select 1 from public.bank_verification_files f where f.storage_path = o.name
      )
    order by o.created_at
    limit p_limit;
end;
$$;

revoke all on function private.orphan_bank_verification_objects(integer, integer) from public, anon, authenticated;
grant execute on function private.orphan_bank_verification_objects(integer, integer) to service_role;

create function public.orphan_bank_verification_objects(
  p_older_than_minutes integer default 1440,
  p_limit integer default 500
)
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.orphan_bank_verification_objects(p_older_than_minutes, p_limit)
$$;

revoke all on function public.orphan_bank_verification_objects(integer, integer) from public, anon, authenticated;
grant execute on function public.orphan_bank_verification_objects(integer, integer) to service_role;

-- Forgets started uploads more than a day old. Returns how many went.
create function private.prune_bank_verification_uploads(p_older_than_minutes integer default 1500)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server sweeps uploads.' using errcode = '42501';
  end if;
  if p_older_than_minutes is null or p_older_than_minutes < 1440 then
    raise exception 'Forget uploads at least a day old.' using errcode = '22023';
  end if;
  delete from public.bank_verification_uploads u
  where u.created_at < now() - make_interval(mins => p_older_than_minutes);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke all on function private.prune_bank_verification_uploads(integer) from public, anon, authenticated;
grant execute on function private.prune_bank_verification_uploads(integer) to service_role;

create function public.prune_bank_verification_uploads(p_older_than_minutes integer default 1500)
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.prune_bank_verification_uploads(p_older_than_minutes)
$$;

revoke all on function public.prune_bank_verification_uploads(integer) from public, anon, authenticated;
grant execute on function public.prune_bank_verification_uploads(integer) to service_role;


-- ---------------------------------------------------------------------------------------------
-- 12. Review fix L4: FP.3's own cancel-link functions never read, reuse or use a bank
--     verification's link. Restated from their latest definitions, every line kept, with the
--     marked filter added.
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.issue_solo_bank_cancel_token(p_account_id uuid, p_user_id uuid, p_token_id uuid, p_token_hash bytea)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a record;
  v_id uuid;
begin
  if auth.uid() is not null then
    raise exception 'Only the server issues cancel links.' using errcode = '42501';
  end if;
  select x.organisation_id, x.applies_after into a
  from public.organisation_bank_accounts x
  where x.id = p_account_id
    and x.status = 'approved'
    and (x.solo_change or x.new_approver_hold)
    and x.applies_after > now();
  if not found then
    raise exception 'There is no change on hold to cancel.' using errcode = 'MLOS7';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = a.organisation_id
      and m.user_id = p_user_id
      and m.role::text = 'owner'
  ) then
    raise exception 'Cancel links go to owners only.' using errcode = '42501';
  end if;
  insert into private.solo_bank_cancel_tokens as t (
    id, organisation_id, account_id, user_id, token_hash, expires_at
  )
  values (p_token_id, a.organisation_id, p_account_id, p_user_id, p_token_hash, a.applies_after)
  on conflict (account_id, user_id, expires_at) do nothing;
  -- This hold's link only: a link from an earlier hold of the same request is never reused.
  select t.id into v_id
  from private.solo_bank_cancel_tokens t
  where t.account_id = p_account_id
    and t.user_id = p_user_id
    and t.expires_at = a.applies_after
    -- Slice 9.5 review fix L4: never a bank verification's link.
    and t.verification_decision_id is null;
  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION private.solo_bank_cancel_token_lookup(p_token_id uuid)
 RETURNS TABLE(token_hash bytea, expires_at timestamp with time zone, used_at timestamp with time zone, account_id uuid, status org_bank_account_status, solo_change boolean, new_approver_hold boolean, applies_after timestamp with time zone, bank_name text, bank_account_last4 text, organisation_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is not null then
    raise exception 'Only the server reads cancel links.' using errcode = '42501';
  end if;
  return query
  select t.token_hash, t.expires_at, t.used_at, a.id, a.status, a.solo_change, a.new_approver_hold,
    a.applies_after,
    a.bank_name, a.bank_account_last4, o.name
  from private.solo_bank_cancel_tokens t
  join public.organisation_bank_accounts a
    on a.organisation_id = t.organisation_id and a.id = t.account_id
  join public.organisations o on o.id = t.organisation_id
  where t.id = p_token_id
    -- Slice 9.5 review fix L4: a bank verification's link is read by its own function.
    and t.verification_decision_id is null;
end;
$function$;

CREATE OR REPLACE FUNCTION private.cancel_solo_bank_change_by_token(p_token_id uuid, p_token_hash bytea)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  t record;
  a record;
begin
  if auth.uid() is not null then
    raise exception 'Only the server uses cancel links.' using errcode = '42501';
  end if;
  select x.id, x.account_id, x.organisation_id, x.user_id, x.token_hash, x.expires_at, x.used_at
  into t
  from private.solo_bank_cancel_tokens x
  where x.id = p_token_id
    -- Slice 9.5 review fix L4: a bank verification's link never cancels an account change.
    and x.verification_decision_id is null
  for update;
  if not found
    or p_token_hash is null
    or t.token_hash <> p_token_hash
    or t.used_at is not null
    or t.expires_at <= clock_timestamp() then
    raise exception 'This link can''t be used. It may have been used already or expired.'
      using errcode = 'MLOS6';
  end if;
  select x.status, x.solo_change, x.new_approver_hold, x.applies_after into a
  from public.organisation_bank_accounts x
  where x.organisation_id = t.organisation_id and x.id = t.account_id
  for update;
  if a.status is distinct from 'approved' or not (a.solo_change or a.new_approver_hold)
    or clock_timestamp() >= a.applies_after then
    raise exception 'This change is no longer on hold, so there is nothing to cancel here.'
      using errcode = 'MLOS7';
  end if;
  -- The link belongs to one hold: the change went back to waiting and was confirmed again since
  -- it was sent, so the owner has a newer link for the newer hold.
  if t.expires_at is distinct from a.applies_after then
    raise exception 'This link can''t be used. It may have been used already or expired.'
      using errcode = 'MLOS6';
  end if;

  update private.solo_bank_cancel_tokens x set used_at = clock_timestamp() where x.id = t.id;
  -- Names the token for the bank account trigger, for this statement's transaction only.
  perform set_config('metalira.solo_cancel_token', t.id::text, true);
  update public.organisation_bank_accounts x
  set status = 'cancelled'
  where x.organisation_id = t.organisation_id and x.id = t.account_id;
  perform set_config('metalira.solo_cancel_token', '', true);
  -- Ends every session of that owner. Refresh tokens stop working, and so does an access token
  -- already issued, for every write to the company bank account (private.session_live).
  delete from auth.sessions s where s.user_id = t.user_id;
  -- Security review M1 (second pass): the password no longer counts, so whoever used it must
  -- choose a new one from an emailed link (slice 1.13: password_set_at must follow the email
  -- confirmation), which also closes the solo path for 14 days.
  update auth.users u
  set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) - 'password_set_at'
  where u.id = t.user_id;
  return t.account_id;
end;
$function$;

-- ---------------------------------------------------------------------------------------------
-- 13. Review fix M5: what an invoice prints about the account, fixed at posting (rule 5)
-- ---------------------------------------------------------------------------------------------

-- The date from which an invoice posted for an account that isn't verified withholds it (Lagos).
-- A platform setting in private.settings, key `bank_verification_required_from`, set only in the
-- database (the SQL editor, as 9.4's discount): select private.set_bank_verification_required_from('2027-01-15');
-- Null (the default): never; invoices print the account with the old line. A stored value that
-- isn't a date counts as unset and raises a warning (review fix L5).
create function private.bank_verification_required_from()
returns date
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_raw text;
begin
  select s.value into v_raw from private.settings s where s.key = 'bank_verification_required_from';
  if v_raw is null or btrim(v_raw) = '' then
    return null;
  end if;
  begin
    return v_raw::date;
  exception when others then
    raise warning 'bank_verification_required_from is not a date; verification is not required.';
    return null;
  end;
end;
$$;

revoke all on function private.bank_verification_required_from() from public, anon;
grant execute on function private.bank_verification_required_from() to authenticated, service_role;

-- For the screens (the warning on Settings and the draft invoice).
create function public.bank_verification_required_from()
returns date
language sql
stable
security invoker
set search_path = ''
as $$
  select private.bank_verification_required_from()
$$;

revoke all on function public.bank_verification_required_from() from public, anon;
grant execute on function public.bank_verification_required_from() to authenticated, service_role;

-- Sets or clears the date. The database owner only (no grants): Metalira sets it on the owner's word.
create function private.set_bank_verification_required_from(p_from date)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_from is null then
    delete from private.settings s where s.key = 'bank_verification_required_from';
  else
    insert into private.settings (key, value)
    values ('bank_verification_required_from', to_char(p_from, 'YYYY-MM-DD'))
    on conflict (key) do update set value = excluded.value;
  end if;
end;
$$;

revoke all on function private.set_bank_verification_required_from(date) from public, anon, authenticated, service_role;

alter table public.invoices
  add column bank_trust text
    constraint invoices_bank_trust_value check (bank_trust in ('verified', 'unverified', 'withheld')),
  add column bank_verification_id uuid,
  add column bank_verified_at timestamptz,
  add column bank_trust_business_type text
    constraint invoices_bank_trust_business_type_value check (
      bank_trust_business_type in ('registered', 'unregistered')
    ),
  add column bank_name_checked boolean,
  add constraint invoices_bank_verification_fkey foreign key (organisation_id, bank_verification_id)
    references public.bank_verifications (organisation_id, id),
  add constraint invoices_bank_trust_shape check (
    (bank_trust is null or lifecycle = 'posted')
    and ((bank_trust = 'verified') = (bank_verification_id is not null))
    and ((bank_trust = 'verified') = (bank_verified_at is not null))
    and ((bank_trust = 'verified') = (bank_trust_business_type is not null))
    and ((bank_trust = 'verified') = (bank_name_checked is not null))
  );

comment on column public.invoices.bank_trust is
  'Slice 9.5: what the invoice prints about the company bank account, fixed at posting: verified (the line on what was checked), unverified (the account with "Metalira Ops doesn''t check bank details"), withheld (no account; verification was required). Null on invoices posted before 9.5: unverified.';

-- What an invoice posted at p_at for account p_account prints: verified (with the verification),
-- withheld (not verified, on or after the required date), or unverified. Takes the account's
-- verification lock, so a cancel by link or a decision in flight finishes first.
create function private.invoice_bank_trust(p_organisation_id uuid, p_account_id uuid, p_at timestamptz)
returns table (
  kind text,
  verification_id uuid,
  verified_at timestamptz,
  business_type text,
  bank_name_checked boolean
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  b record;
  v_from date := private.bank_verification_required_from();
begin
  perform pg_advisory_xact_lock(hashtextextended('bank_verification:' || p_account_id::text, 0));
  select * into b
  from private.bank_account_verification(p_organisation_id, p_account_id, p_at) x
  where x.status = 'verified';
  if found then
    return query select 'verified'::text, b.verification_id, b.verified_at, b.business_type,
      (b.lookup_status = 'checked' and b.lookup_source = 'bank' and b.document_match = 'match');
    return;
  end if;
  if v_from is not null and (p_at at time zone 'Africa/Lagos')::date >= v_from then
    return query select 'withheld'::text, null::uuid, null::timestamptz, null::text, null::boolean;
    return;
  end if;
  return query select 'unverified'::text, null::uuid, null::timestamptz, null::text, null::boolean;
end;
$$;

revoke all on function private.invoice_bank_trust(uuid, uuid, timestamptz) from public, anon, authenticated;

-- post_invoice, restated from its latest definition (slice 8.5, 20261211150000, which kept FP.3's
-- lock, clock and replaced-account lines, AC.1, AC.2, FP.5 and 7.4), every line kept, with the
-- three places marked "Slice 9.5 (review fix M5)" and the one marked "re-review fix L-1" added.
CREATE OR REPLACE FUNCTION private.post_invoice(p_organisation_id uuid, p_actor uuid, p_invoice_id uuid, p_issue_date date, p_inputs_sha256 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_inv public.invoices%rowtype;
  v_org public.organisations%rowtype;
  v_client public.clients%rowtype;
  v_contract public.contracts%rowtype;
  v_today date;
  v_latest date;
  v_number text;
  v_value bigint;
  v_terms integer;
  v_bank uuid;
  v_vat_id uuid;
  v_vat_bps integer;
  v_bad integer;
  -- FP.3: when it is posted (the clock, after the bank account lock), and the moment the bank
  -- account is read at (that, or the end of a backdated issue day).
  v_posted_at timestamptz;
  v_at timestamptz;
  v_bank_now uuid;
  v_bank_changed timestamptz;
  -- FP.5: deposits.
  v_ded record;
  v_facts record;
  v_fig record;
  v_credit public.bank_statement_lines%rowtype;
  v_tax_on date;
  -- Slice 9.5 (review fix M5): what the invoice prints about the account, fixed at posting.
  v_trust record;
begin
  perform private.invoice_server_actor(
    p_organisation_id, p_actor, array['owner', 'finance'],
    'Only an owner or Finance posts invoices.'
  );
  select i.* into v_inv from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id
  for update;
  if not found then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_inv.lifecycle <> 'draft' then
    raise exception 'This invoice is already %.', v_inv.lifecycle using errcode = 'MLINF';
  end if;
  -- The contract row first, then the advisory lock, in the order add_rate_card_version takes them
  -- (contract FOR UPDATE, then the lock): one posting or backdated rate change at a time.
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = v_inv.contract_id
  for share;
  perform pg_advisory_xact_lock(hashtextextended('invoice_contract:' || v_inv.contract_id::text, 0));
  if p_inputs_sha256 is null or p_inputs_sha256 <> v_inv.inputs_sha256 then
    raise exception 'Something changed since this draft was made: refresh it.' using errcode = 'MLIN9';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_issue_date is null or p_issue_date > v_today or p_issue_date < v_today - 7 then
    raise exception 'The issue date is today or up to 7 days back.' using errcode = 'MLINA';
  end if;
  if p_issue_date < v_inv.period_to then
    raise exception 'The issue date can''t be before the period ends (%).',
      to_char(v_inv.period_to, 'FMDD Mon YYYY') using errcode = 'MLINA';
  end if;

  select cl.* into v_client from public.clients cl
  where cl.organisation_id = p_organisation_id and cl.id = v_inv.client_id
  for share;

  -- The sources, under row locks: still approved billable work, with the minutes billed, each
  -- day still under the line's rate card version. A reopen waits for this posting, then refuses.
  perform 1 from public.work_units u
  where u.organisation_id = p_organisation_id
    and u.id in (
      select s.work_unit_id from public.invoice_line_sources s
      where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
        and s.kind = 'work_unit'
    )
  order by u.id
  for share of u;
  select count(*) into v_bad
  from public.invoice_line_sources s
  join public.invoice_lines l on l.organisation_id = s.organisation_id and l.id = s.line_id
  join public.rate_cards rc on rc.organisation_id = l.organisation_id and rc.id = l.rate_card_id
  left join public.work_units u on u.organisation_id = s.organisation_id and u.id = s.work_unit_id
  where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
    and (
      (s.kind = 'work_unit' and (
        u.status <> 'approved' or not u.billable
        or (s.part = 'normal' and s.minutes <> u.quantity_minutes)
        or (s.part = 'overtime' and s.ot_minutes <> u.ot_minutes)
        or rc.effective_from > u.work_date
        or (rc.effective_to is not null and rc.effective_to < u.work_date)
        or (v_contract.end_date is not null and u.work_date > v_contract.end_date)
      ))
      or (s.kind = 'fixed_period' and (
        rc.effective_from > s.period_from
        or (rc.effective_to is not null and rc.effective_to < s.period_to)
        or (v_contract.end_date is not null and s.period_to > v_contract.end_date)
      ))
    );
  if v_bad > 0 then
    raise exception 'Something changed since this draft was made: refresh it.' using errcode = 'MLIN9';
  end if;

  -- 7.4: the rebilled costs are still waiting on this contract in the period at the cost billed
  -- (not reversed, the materials still billed by the contract's terms), with the markup in force
  -- on the issue date. The cost entries are locked first: a reversal's reference to its entry
  -- takes a key-share lock, so it waits for this posting.
  perform 1 from public.cost_entries e
  where e.organisation_id = p_organisation_id
    and e.id in (
      select s.cost_entry_id from public.invoice_line_sources s
      where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
        and s.kind = 'cost_entry'
    )
  order by e.id
  for update of e;
  with ci as materialized (
    select i.* from private.rebillable_cost_items(
      p_organisation_id, v_inv.contract_id, p_invoice_id, v_inv.period_to
    ) i
  ),
  mk as (
    select t.markup_bps
    from private.rebill_terms_on(p_organisation_id, v_inv.contract_id, p_issue_date) t
  )
  select count(*) into v_bad
  from public.invoice_line_sources s
  join public.invoice_lines l on l.organisation_id = s.organisation_id and l.id = s.line_id
  cross join mk
  where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
    and s.kind in ('cost_entry', 'stock_movement')
    and (
      s.markup_bps <> mk.markup_bps
      or not exists (
        select 1 from ci
        where ci.source_kind = s.kind
          and ci.contract_id = v_inv.contract_id
          and ci.cost_entry_id is not distinct from s.cost_entry_id
          and ci.cost_month is not distinct from s.cost_month
          and ci.stock_movement_id is not distinct from s.stock_movement_id
          and ci.cost_kobo = s.cost_kobo
          and ci.description = l.description
          and ci.site_id is not distinct from l.site_id
          and ci.bill_date between v_inv.period_from and v_inv.period_to
      )
    );
  if v_bad > 0 then
    raise exception 'A rebilled cost changed since this draft was made: refresh it.'
      using errcode = 'MLIN9';
  end if;

  -- 8.5: the milestones are still approved, waiting on this contract in the period, at the
  -- amount, service type, WHT rate, description and site billed. The projects are locked first,
  -- as the milestone and review writers take them.
  perform 1 from public.projects pj
  where pj.organisation_id = p_organisation_id
    and pj.id in (
      select r.project_id from public.invoice_line_sources s
      join public.project_phase_reviews r
        on r.organisation_id = s.organisation_id and r.id = s.phase_review_id
      where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
        and s.kind = 'project_milestone'
    )
  order by pj.id
  for update of pj;
  with mi as materialized (
    select i.* from private.billable_milestone_items(
      p_organisation_id, v_inv.contract_id, p_invoice_id, v_inv.period_to
    ) i
  )
  select count(*) into v_bad
  from public.invoice_line_sources s
  join public.invoice_lines l on l.organisation_id = s.organisation_id and l.id = s.line_id
  where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
    and s.kind = 'project_milestone'
    and not exists (
      select 1 from mi
      where mi.review_id = s.phase_review_id
        and mi.contract_id = v_inv.contract_id
        and mi.amount_kobo = l.amount_kobo
        and mi.service_type = l.service_type
        and mi.wht_rate_bps = l.wht_rate_bps
        and mi.description = l.description
        and mi.site_id is not distinct from l.site_id
        and mi.bill_date between v_inv.period_from and v_inv.period_to
    );
  if v_bad > 0 then
    raise exception 'A milestone changed since this draft was made: refresh it.'
      using errcode = 'MLIN9';
  end if;

  -- FP.5: a deposit invoice is a services company's, and one for a statement credit still names
  -- an unmatched credit. A final invoice's deductions are each still within what is left of
  -- their deposit (excluding this invoice), at the same figures, under each deposit's lock taken
  -- in id order.
  if v_inv.kind = 'deposit' then
    if not private.is_services_company(p_organisation_id) then
      raise exception 'Deposit invoices are for services companies.' using errcode = 'MLDP1';
    end if;
    -- Review L5: the credit is read FOR SHARE, so a match or an ignore waits for this posting.
    if v_inv.deposit_statement_line_id is not null then
      select l.* into v_credit from public.bank_statement_lines l
      where l.organisation_id = p_organisation_id and l.id = v_inv.deposit_statement_line_id
      for share;
    end if;
    if v_inv.deposit_statement_line_id is not null and (
      v_credit.id is null or v_credit.direction <> 'credit' or v_credit.status <> 'new'
      or exists (
        select 1 from public.payments p
        where p.organisation_id = p_organisation_id
          and p.statement_line_id = v_inv.deposit_statement_line_id
      )
    ) then
      raise exception 'That statement credit was matched or ignored since this draft was made. Discard the draft.'
        using errcode = 'MLDP6';
    end if;
  end if;
  for v_ded in
    select l.* from public.invoice_lines l
    where l.organisation_id = p_organisation_id and l.invoice_id = p_invoice_id
      and l.kind = 'deposit_deduction'
    order by l.deposit_invoice_id
  loop
    perform private.deposit_lock(v_ded.deposit_invoice_id);
    select f.* into v_facts
    from private.deposit_facts(p_organisation_id, v_ded.deposit_invoice_id, p_invoice_id) f;
    if v_facts.invoice_id is null or v_facts.contract_id <> v_inv.contract_id
      or v_facts.vat_treatment <> v_inv.vat_treatment or v_facts.vat_rate_bps <> v_inv.vat_rate_bps
      or v_facts.client_deducts_wht <> v_inv.client_deducts_wht
      or v_facts.client_withholds_vat <> v_inv.client_withholds_vat
      or v_facts.available_kobo < -v_ded.amount_kobo then
      raise exception 'A deposit this invoice deducts changed since the draft was made: refresh it.'
        using errcode = 'MLIN9';
    end if;
    -- Review M2: only what the client has paid of the deposit is deducted (a payment reversed
    -- since the draft refuses here).
    if v_facts.deductible_kobo < -v_ded.amount_kobo then
      raise exception 'Only what the client has paid of deposit % is deducted. Record its payment in Collections first, or deduct less.',
        v_facts.number using errcode = 'MLDP7';
    end if;
    select g.* into v_fig
    from private.deposit_deduction_figures(
      p_organisation_id, v_ded.deposit_invoice_id, p_invoice_id, -v_ded.amount_kobo
    ) g;
    if v_fig.vat_kobo <> v_ded.deduction_vat_kobo or v_fig.wht_kobo <> v_ded.expected_wht_kobo then
      raise exception 'A deposit this invoice deducts changed since the draft was made: refresh it.'
        using errcode = 'MLIN9';
    end if;
  end loop;

  -- The VAT treatment and rate on the issue date, and the client's tax settings, are the draft's.
  -- FP.5 (review L2): a deposit received by transfer, those on its date of payment (its tax
  -- point; confirm with the accountant).
  v_tax_on := coalesce(v_inv.deposit_paid_on, p_issue_date);
  select r.id, r.rate_bps into v_vat_id, v_vat_bps
  from private.invoice_vat_rate(p_organisation_id, v_tax_on) r;
  if private.invoice_vat_treatment(p_organisation_id, v_inv.contract_id, v_tax_on)
      is distinct from v_inv.vat_treatment
    or v_vat_bps is distinct from v_inv.vat_rate_bps
    or v_client.deducts_wht <> v_inv.client_deducts_wht
    or v_client.withholds_vat <> v_inv.client_withholds_vat
    or (v_inv.vat_treatment in ('exempt', 'zero_rated')
        and v_contract.vat_reference is distinct from v_inv.vat_reference) then
    raise exception 'The VAT or the client''s tax settings on that issue date aren''t the draft''s: refresh it.'
      using errcode = 'MLIN9';
  end if;

  select o.* into v_org from public.organisations o where o.id = p_organisation_id;
  if v_org.tin is null then
    raise exception 'Add your company''s TIN in Settings > Company first: every invoice prints it.'
      using errcode = 'MLINC';
  end if;
  if not exists (
    select 1 from public.client_contacts cc
    where cc.organisation_id = p_organisation_id and cc.client_id = v_inv.client_id
      and cc.status = 'active' and cc.role in ('billing', 'ops')
  ) then
    raise exception 'Add a billing contact for this client first.' using errcode = 'MLIND';
  end if;
  -- FP.3 (security review, medium): lock the company's bank account rows that can change state
  -- (on hold or in use) before reading which one is in force, so a cancel or an activation in
  -- flight finishes first; then read at the clock, not the transaction's start, so an account
  -- whose hold ended while this waited is read as it now stands. posted_at is that clock moment,
  -- so the PDF, which reads at least(posted_at, end of the issue day), reads the same account
  -- (private.invoice_document_bank_at). Rows on hold are locked before the one in use, the order
  -- private.apply_due_org_bank_accounts takes them in, so the two never deadlock.
  perform 1
  from public.organisation_bank_accounts a
  where a.organisation_id = p_organisation_id
    and a.status in ('approved', 'active')
  order by a.status = 'active', a.id
  for share;
  -- Slice 9.5 (re-review fix L-1): each such account's verification lock too, in id order,
  -- before the clock is read, so a cancel by link or a decision in flight commits first and the
  -- trust stored below is the one in force at posted_at.
  perform pg_advisory_xact_lock(hashtextextended('bank_verification:' || x.id::text, 0))
  from (
    select a.id
    from public.organisation_bank_accounts a
    where a.organisation_id = p_organisation_id
      and a.status in ('approved', 'active')
    order by a.id
  ) x;
  -- posted_at is the clock moment read after the lock above (money review L3), not now(): the
  -- PDF reads the account in force at posted_at, so it reads the one this posting checked.
  v_posted_at := clock_timestamp();
  v_at := least(
    v_posted_at,
    ((p_issue_date + 1)::timestamp at time zone coalesce(v_org.timezone, 'Africa/Lagos'))
      - interval '1 microsecond'
  );
  select a.id into v_bank
  from private.org_bank_account_in_force(p_organisation_id, v_at) a;
  if v_bank is null then
    raise exception 'Your company has no bank account in force on that day. Add it in Settings first.'
      using errcode = 'MLINE';
  end if;
  -- FP.3 (money review M3): a backdated issue date must not print an account that another has
  -- since replaced (clients would pay into an account the company has moved off). The account
  -- in force on the issue day must still be the one in force now, at the same clock.
  select a.id, a.applies_after into v_bank_now, v_bank_changed
  from private.org_bank_account_in_force(p_organisation_id, v_posted_at) a;
  if v_bank_now is distinct from v_bank then
    raise exception 'Your company bank account changed on %, after this issue date. Use today''s date, or % or later, so the invoice shows the account in use.',
      to_char(v_bank_changed at time zone coalesce(v_org.timezone, 'Africa/Lagos'), 'FMDD Mon YYYY'),
      to_char(v_bank_changed at time zone coalesce(v_org.timezone, 'Africa/Lagos'), 'FMDD Mon YYYY')
      using errcode = 'MLINO';
  end if;
  -- Slice 9.5 (review fix M5): whether that account was verified at this clock moment, and so
  -- what the PDF, the email and every reminder print about it, worked out once here under the
  -- account's verification lock and stored on the invoice (rule 5: never recomputed).
  select * into v_trust from private.invoice_bank_trust(p_organisation_id, v_bank, v_posted_at);

  -- The number, inside this transaction: the sequence row stays locked until commit, so postings
  -- are one at a time and a refusal after this point gives the number back.
  v_number := private.next_billing_number(p_organisation_id, 'invoice');
  v_value := substring(v_number from '[0-9]+$')::bigint;
  select max(i.issue_date) into v_latest
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.lifecycle = 'posted';
  if v_latest is not null and p_issue_date < v_latest then
    raise exception 'The issue date can''t be before the latest posted invoice''s (%).',
      to_char(v_latest, 'FMDD Mon YYYY') using errcode = 'MLINA';
  end if;
  v_terms := coalesce(v_contract.billing_terms_days, v_client.billing_terms_days, v_org.payment_terms_days);

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.invoice_write', 'on', true);
  update public.invoices i
  set lifecycle = 'posted',
      number = v_number,
      number_value = v_value,
      issue_date = p_issue_date,
      terms_days = v_terms,
      due_date = p_issue_date + v_terms,
      organisation_bank_account_id = v_bank,
      bank_trust = v_trust.kind,
      bank_verification_id = v_trust.verification_id,
      bank_verified_at = v_trust.verified_at,
      bank_trust_business_type = v_trust.business_type,
      bank_name_checked = v_trust.bank_name_checked,
      -- The version in force on the issue date (the rate is the draft's, checked above).
      vat_rate_id = v_vat_id,
      supplier_legal_name = coalesce(v_org.legal_name, v_org.name),
      supplier_trading_name = v_org.trading_name,
      supplier_rc_number = v_org.rc_number,
      supplier_tin = v_org.tin,
      supplier_address = v_org.address,
      client_legal_name = coalesce(v_client.legal_name, v_client.name),
      client_address = v_client.billing_address,
      client_tin = v_client.tin,
      contract_reference = v_contract.reference,
      contract_name = v_contract.name,
      posted_by = p_actor,
      posted_at = v_posted_at
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  perform set_config('metalira.invoice_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'invoice.posted', 'invoices', p_invoice_id,
    jsonb_build_object('lifecycle', 'draft'),
    jsonb_build_object(
      'lifecycle', 'posted', 'number', v_number, 'issue_date', p_issue_date,
      'due_date', p_issue_date + v_terms, 'total_kobo', v_inv.total_kobo::text,
      'inputs_sha256', v_inv.inputs_sha256, 'kind', v_inv.kind
    )
  );
  return jsonb_build_object(
    'invoice_id', p_invoice_id, 'number', v_number, 'issue_date', p_issue_date,
    'due_date', p_issue_date + v_terms, 'total_kobo', v_inv.total_kobo::text
  );
end;
$function$;

-- ---------------------------------------------------------------------------------------------
-- 14. Review fix L3: the verification's name check is counted by the existing lookup limits.
--     begin_bank_account_lookup restated from its latest definition (CR.1, 20261204180100), every
--     line kept, with the company_bank roles widened as marked.
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.begin_bank_account_lookup(p_organisation_id uuid, p_user_id uuid, p_purpose bank_lookup_purpose, p_worker_id uuid, p_bank_code text, p_bank_account_digest text, p_bank_account_last4 text, p_client_ip text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_roles text[];
  v_allowed boolean;
  v_in_setup boolean;
  v_worker_enc_md5 text;
  v_id uuid;
  v_ip text := nullif(left(btrim(p_client_ip), 64), '');
begin
  if auth.uid() is not null then
    raise exception 'Only the server can look up bank accounts.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_user_id is null or p_purpose is null then
    raise exception 'A lookup needs a company, a user and a purpose.' using errcode = '22023';
  end if;

  v_roles := case p_purpose
    -- Slice 9.5 (review fix L3): the verification's name check counts against these limits as
    -- the person who sends the documents, who may be a super admin or an ops manager too. The
    -- screens that add or change the account still offer the check to owner, super admin,
    -- admin and Finance only.
    when 'company_bank' then array['owner', 'super_admin', 'admin', 'finance', 'ops_manager']
    else array['owner', 'admin', 'hr']
  end;
  select exists (
    select 1
    from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_user_id
      and (
        m.packs::text[] && v_roles
        -- A worker checks only their own new bank details (slice 1.10).
        or (
          p_purpose = 'worker_bank'
          and m.role = 'worker'
          and p_worker_id is not null
          and m.worker_id = p_worker_id
        )
      )
  ) into v_allowed;
  if not v_allowed then
    raise exception 'Your role can''t check this bank account.' using errcode = '42501';
  end if;

  if p_worker_id is not null then
    select md5(w.bank_account_enc) into v_worker_enc_md5
    from public.workers w
    where w.id = p_worker_id and w.organisation_id = p_organisation_id;
    if not found then
      raise exception 'That employee wasn''t found.' using errcode = 'P0002';
    end if;
  end if;

  select o.setup_completed_at is null into v_in_setup
  from public.organisations o
  where o.id = p_organisation_id;

  -- One lock for all lookups, so parallel lookups can't pass a limit together. The network
  -- call happens after this returns, so the lock is held only for the counts.
  perform pg_advisory_xact_lock(hashtextextended('bank_account_lookups', 0));
  if (
    select count(*) from public.bank_account_lookups l
    where l.requested_by = p_user_id and l.created_at > now() - interval '1 hour'
  ) >= 30 then
    raise exception 'You have checked 30 bank accounts in the last hour. Try again later.'
      using errcode = 'MLBL1';
  end if;
  if v_ip is not null and (
    select count(*) from public.bank_account_lookups l
    where l.client_ip = v_ip and l.created_at > now() - interval '1 hour'
  ) >= 60 then
    raise exception 'Too many bank account checks from your network in the last hour. Try again later.'
      using errcode = 'MLBL1';
  end if;
  if p_purpose = 'company_bank' and (
    select count(*) from public.bank_account_lookups l
    where l.organisation_id = p_organisation_id and l.purpose = 'company_bank'
      and l.created_at > now() - interval '1 hour'
  ) >= 20 then
    raise exception 'Your company has checked its own account 20 times in the last hour. Try again later.'
      using errcode = 'MLBL2';
  end if;
  if p_purpose <> 'company_bank' and (
    select count(*) from public.bank_account_lookups l
    where l.organisation_id = p_organisation_id and l.purpose <> 'company_bank'
      and l.created_at > now() - interval '1 hour'
  ) >= 100 then
    raise exception 'Your company has checked 100 employee bank accounts in the last hour. Try again later.'
      using errcode = 'MLBL2';
  end if;
  if v_in_setup and (
    select count(*) from public.bank_account_lookups l
    where l.organisation_id = p_organisation_id and l.created_at > now() - interval '24 hours'
  ) >= 10 then
    raise exception 'Your company can check 10 bank accounts a day until setup is finished.'
      using errcode = 'MLBL2';
  end if;
  if (
    select count(*) from public.bank_account_lookups l
    where l.created_at > now() - interval '1 hour'
  ) >= 2000 or (
    v_in_setup and (
      select count(*)
      from public.bank_account_lookups l
      join public.organisations o on o.id = l.organisation_id
      where o.setup_completed_at is null and l.created_at > now() - interval '1 hour'
    ) >= 200
  ) then
    raise exception 'Bank account checks are busy right now. Try again in a few minutes.'
      using errcode = 'MLBL9';
  end if;

  insert into public.bank_account_lookups (
    organisation_id, requested_by, purpose, worker_id, bank_code, bank_account_digest,
    bank_account_last4, client_ip, worker_enc_md5
  )
  values (
    p_organisation_id, p_user_id, p_purpose, p_worker_id, p_bank_code, p_bank_account_digest,
    p_bank_account_last4, v_ip,
    case when p_purpose = 'worker_check' then v_worker_enc_md5 end
  )
  returning id into v_id;
  return v_id;
end;
$function$;
