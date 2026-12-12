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
  -- solo_approved only: when it counts (7 days), when its email with the cancel link went, and
  -- when its reminder went.
  hold_ends_at timestamptz,
  notified_at timestamptz,
  reminded_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  constraint bank_verification_decisions_organisation_id_id_key unique (organisation_id, id),
  constraint bank_verification_decisions_verification_fkey foreign key (organisation_id, verification_id)
    references public.bank_verifications (organisation_id, id),
  constraint bank_verification_decisions_shape check (
    ((decision = 'solo_approved') = (hold_ends_at is not null))
    and (decision = 'solo_approved' or (notified_at is null and reminded_at is null))
    and ((decision = 'reverted') = (decided_by is null))
    and (decision <> 'rejected' or note is not null)
  )
);

create index bank_verification_decisions_verification_idx
  on public.bank_verification_decisions (verification_id, created_at desc);
create index bank_verification_decisions_hold_idx
  on public.bank_verification_decisions (hold_ends_at)
  where decision = 'solo_approved';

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
    and old.decision = 'solo_approved'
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
create policy bank_verification_files_select on public.bank_verification_files for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'finance'])
  ));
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
--   pending (none yet, or reverted), on_hold (solo, hold running), verified (approved; or solo
--   with the hold ended and its email sent), lapsed (solo, hold ended, its email never went:
--   waiting again), rejected, withdrawn, cancelled.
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
      when l.decision = 'approved' then 'verified'
      when l.decision = 'solo_approved' then
        case
          when l.hold_ends_at > p_at then 'on_hold'
          when l.notified_at is not null and l.notified_at <= p_at then 'verified'
          else 'lapsed'
        end
      else l.decision
    end,
    case
      when l.decision = 'approved' then l.created_at
      when l.decision = 'solo_approved' and l.hold_ends_at <= p_at
        and l.notified_at is not null and l.notified_at <= p_at then l.hold_ends_at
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

  perform pg_advisory_xact_lock(hashtextextended('bank_verification:' || p_account_id::text, 0));
  select a.id, a.status, a.bank_name, a.account_name, a.bank_account_last4 into v_account
  from public.organisation_bank_accounts a
  where a.organisation_id = p_organisation_id and a.id = p_account_id;
  if not found or v_account.status not in ('approved', 'active') then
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

  insert into public.bank_verification_decisions (organisation_id, verification_id, decision, decided_by, note)
  values (p_organisation_id, v.id, case p_decision when 'approve' then 'approved' else 'rejected' end, v_actor, v_note)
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

-- Why p_user_id can't confirm their own verification alone, or null when they may: FP.3's
-- blocker (an owner; no other owner, super admin or Finance; none removed or demoted in 30 days;
-- an owner for 7 days; no email change, recovery, emailed sign-in link or new password in 14 days;
-- no change cancelled by link in 30 days), without its two account-change reasons (an account in
-- force, and no solo account change in 30 days: verifying the account just changed is the point),
-- and with the ops manager as a possible second approver too (owner decision 3).
create function private.bank_verification_solo_blocker(p_organisation_id uuid, p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v text := private.solo_bank_change_blocker(p_organisation_id, p_user_id);
begin
  if v in ('no_account', 'recent_solo_change') then
    v := null;
  end if;
  if v is null and exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id <> p_user_id
      and m.packs && private.bank_verification_approver_packs()
  ) then
    v := 'other_approver';
  end if;
  return v;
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
  perform 1 from public.organisations o where o.id = p_organisation_id for update;
  select * into v from private.bank_verification_for_decision(p_organisation_id, p_verification_id);
  if v.submitted_by is distinct from v_actor then
    raise exception 'The solo path confirms only your own documents.' using errcode = 'MLBV4';
  end if;
  if v.status not in ('pending', 'lapsed') then
    raise exception 'This verification isn''t waiting for a decision.' using errcode = 'MLBV6';
  end if;
  v_blocker := private.bank_verification_solo_blocker(p_organisation_id, v_actor);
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
  insert into public.bank_verification_decisions (organisation_id, verification_id, decision, decided_by)
  select v.organisation_id, v.id, 'reverted', null
  from public.bank_verifications v
  cross join lateral private.bank_verification_state(v.id, clock_timestamp()) s
  join public.bank_verification_decisions d on d.id = s.decision_id
  where v.organisation_id = new.organisation_id
    and s.status = 'on_hold'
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
  select d.id, d.organisation_id, v.id, d.hold_ends_at, d.decided_by, v.bank_name, v.account_last4, o.name
  from public.bank_verification_decisions d
  join public.bank_verifications v on v.organisation_id = d.organisation_id and v.id = d.verification_id
  join public.organisations o on o.id = d.organisation_id
  cross join lateral private.bank_verification_state(v.id, clock_timestamp()) s
  where d.decision = 'solo_approved'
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
    and d.decision = 'solo_approved'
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
  select d.id, d.organisation_id, v.id, d.hold_ends_at, v.bank_name, v.account_last4, o.name
  from public.bank_verification_decisions d
  join public.bank_verifications v on v.organisation_id = d.organisation_id and v.id = d.verification_id
  join public.organisations o on o.id = d.organisation_id
  cross join lateral private.bank_verification_state(v.id, clock_timestamp()) s
  where d.decision = 'solo_approved'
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
    and d.decision = 'solo_approved'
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
    and x.decision = 'solo_approved'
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

