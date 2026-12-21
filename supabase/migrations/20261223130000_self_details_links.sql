-- Slice 11.11: workers fill in their own details by link (owner, 21 Dec 2026; docs/PHASE_11.md
-- "11.11"). Every object here is new; no migration in production is edited and no function of
-- U.4 (self-onboarding invites, 20261122300000) is restated.
--
-- Why a sibling of U.4 and not a change to it: a U.4 invite is made before the person exists and
-- creates the employee when it is approved, and it needs an email address (the address is how the
-- invitee proves who they are). Here the employee already exists (added with name, phone and
-- pay), may have no email address, and may already have some details. So a "details link" belongs
-- to one existing employee, asks for only some sections of the form, and changes nothing until
-- the owner, a super admin or HR reviews what came back.
--
-- 1. public.worker_detail_links: one row for each link. At most one open link a person (a new
--    request replaces the old link: new token, old one stops). A token is 256 random bits made
--    here, shown to the person who asked for it once (to email or to copy), and only its SHA-256 is
--    stored. A link works once, for 7 days, and only for a person who also types something the
--    company already holds about them (their phone number, or their staff ID when the phone is
--    shared or missing). Five wrong answers cancel the link. What the person sends is kept on the
--    row, personal numbers encrypted for that row, until it is applied or cancelled, and is then
--    cleared (a check constraint holds data only while status is 'submitted').
-- 2. Functions (definer, empty search_path, public invoker wrappers):
--      create_worker_details_link   owner, super admin, HR with People shown; trusted session
--      cancel_worker_details_link   the same people
--      apply_worker_details         the same people; never one's own record
--      worker_details_lookup        secret key only (the public page)
--      submit_worker_details        secret key only (the public page)
--      expire_worker_detail_links   secret key only (the daily job)
-- 3. Bank details the person gives never take effect here: applying raises an ordinary pending
--    bank-detail request raised by the person who applied, and a second person approves it, 72
--    hours later it applies (rule 10, unchanged). Applying is refused while another bank change
--    for that person is waiting. Security review (PR #257), so a link can't be used to get round
--    the two-person rule:
--      * M1: the issuer, the reviewer who applies and the approver of a bank change that came from
--        a details link are three different people. Whoever holds a copied link can open it as the
--        employee (the check is a phone number the company's managers can read), so the issuer
--        never applies the bank section (MLWDA) and never approves the change it led to (MLWDB: a
--        BEFORE UPDATE trigger on bank_detail_changes, enabled always, reading the provenance
--        row in bank_change_link_origins). The approval screen shows who asked, who applied and
--        the name the employee typed against the employee's name.
--      * M2: the reviewer checks the account name with the bank before applying (the same lookup
--        an ordinary bank change needs, bound to the reviewer, the employee and the number); the
--        request carries the lookup and its `match` or `near` result (near with a reason of 10
--        characters or more). Without a lookup the bank section can't be applied (MLWDC); the
--        reviewer may apply everything else and leave the bank out (p_skip_bank), which keeps no
--        bank details at all.
-- 4. Pausing self-onboarding for a company (admin portal, AP.4) also pauses new links, new
--    submissions and a link made again, through the same guard U.4 uses. Metalira support's
--    suspension and the 9.4 read-only pause (MLSU1) pause them too, through 9.4's own guard
--    function, as for a new worker: a new link, a submission and an apply are refused; cancelling
--    never is.
--
-- Audit rows (entity worker_detail_links, ids, sections and delivery only; never a value):
-- onboarding.details_requested, onboarding.details_submitted, onboarding.details_applied,
-- onboarding.details_cancelled, onboarding.details_locked, onboarding.details_expired. The
-- `onboarding.%` names are refused to public.log_audit, so only these functions write them.
--
-- Refusals:
--   MLWD0 through Lira (links are made and applied on screen)
--   MLWD1 not owner, super admin or HR
--   MLWD2 this person's details are already waiting for review
--   MLWD3 this person has left
--   MLWD4 too many links today (100 a company, 5 a person)
--   MLWD5 a link that can't be used (unknown, used, expired, cancelled, locked)
--   MLWD6 nothing is waiting for review (already applied, cancelled or changed)
--   MLWD7 one's own record
--   MLWD8 a link is kept as written (never deleted, identity fixed, forward only)
--   MLWD9 the numbers sent don't match what was reviewed
--   MLWDA the person who asked for the details can't apply their bank account
--   MLWDB the person who asked for the details can't approve the bank change they led to
--   MLWDC the bank account name must be checked with the bank before it is applied
--   22023 bad input; P0002 not found in this company

-- ---------------------------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------------------------

create table public.worker_detail_links (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  -- What is asked: personal (date of birth, home address, next of kin), tax (NIN, tax state,
  -- National Housing Fund), pension (PFA, RSA PIN), bank (bank and account).
  sections text[] not null
    constraint worker_detail_links_sections_value check (
      cardinality(sections) between 1 and 4
      and sections <@ array['personal', 'tax', 'pension', 'bank']::text[]
    ),
  -- What the person types to show the link is theirs: the phone number the company holds, or the
  -- staff ID. Decided here when the link is made; the answer is compared in the database.
  check_kind text not null
    constraint worker_detail_links_check_kind_value check (check_kind in ('phone', 'staff_id')),
  -- How the issuer passes it on: emailed by Metalira, or copied by the issuer (no SMS, no
  -- WhatsApp from Metalira, rule 8). Informational: the token is in neither place afterwards.
  delivery text not null
    constraint worker_detail_links_delivery_value check (delivery in ('email', 'copy')),
  token_hash text not null
    constraint worker_detail_links_token_hash_format check (token_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'sent'
    constraint worker_detail_links_status_value check (
      status in ('sent', 'submitted', 'applied', 'cancelled')
    ),
  failed_checks integer not null default 0
    constraint worker_detail_links_failed_checks_range check (failed_checks between 0 and 5),
  issued_at timestamptz not null default now(),
  issued_by uuid not null,
  expires_at timestamptz not null default now() + interval '7 days',
  submitted_at timestamptz,
  decided_at timestamptz,
  decided_by uuid,
  created_by uuid not null,
  created_at timestamptz not null default now(),

  -- What the person sent (only while status is 'submitted').
  date_of_birth date
    constraint worker_detail_links_date_of_birth_range check (date_of_birth between '1900-01-01' and '2100-12-31'),
  home_address text
    constraint worker_detail_links_home_address_text check (private.onboarding_text_ok(home_address, 300)),
  next_of_kin_name text
    constraint worker_detail_links_next_of_kin_name_text check (private.onboarding_text_ok(next_of_kin_name, 200)),
  next_of_kin_phone text
    constraint worker_detail_links_next_of_kin_phone_format check (next_of_kin_phone ~ '^0(70|80|81|90|91)[0-9]{8}$'),
  nin_enc bytea,
  nin_last4 text constraint worker_detail_links_nin_last4 check (nin_last4 ~ '^[0-9]{4}$'),
  tax_state text constraint worker_detail_links_tax_state_text check (private.onboarding_text_ok(tax_state, 100)),
  nhf_opt_in boolean,
  pfa_name text constraint worker_detail_links_pfa_name_text check (private.onboarding_text_ok(pfa_name, 200)),
  rsa_pin_enc bytea,
  rsa_pin_last4 text constraint worker_detail_links_rsa_pin_last4 check (rsa_pin_last4 ~ '^[A-Z0-9]{1,4}$'),
  bank_code text constraint worker_detail_links_bank_code_format check (bank_code ~ '^[0-9A-Za-z]{3,10}$'),
  bank_name text constraint worker_detail_links_bank_name_text check (private.onboarding_text_ok(bank_name, 100)),
  account_name text constraint worker_detail_links_account_name_text check (private.onboarding_text_ok(account_name, 200)),
  bank_account_enc bytea,
  bank_account_last4 text constraint worker_detail_links_bank_last4 check (bank_account_last4 ~ '^[0-9]{4}$'),
  -- HMAC of the account number keyed from the personal data key, bound to the company and bank
  -- (src/server/billing/bank-lookup.ts bankAccountDigest): applying proves the number it
  -- re-encrypts is the one the person sent.
  bank_account_digest text constraint worker_detail_links_bank_digest check (bank_account_digest ~ '^[0-9a-f]{64}$'),

  constraint worker_detail_links_organisation_id_id_key unique (organisation_id, id),
  constraint worker_detail_links_token_hash_key unique (token_hash),
  constraint worker_detail_links_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint worker_detail_links_pii_pairs check (
    (nin_enc is null) = (nin_last4 is null)
    and (rsa_pin_enc is null) = (rsa_pin_last4 is null)
    and (bank_account_enc is null) = (bank_account_last4 is null)
    and (bank_account_enc is null) = (bank_account_digest is null)
    and (bank_account_enc is null) = (bank_code is null)
    and (bank_account_enc is null) = (bank_name is null)
    and (bank_account_enc is null) = (account_name is null)
  ),
  -- What a person sent exists only while it waits for review.
  constraint worker_detail_links_data_only_when_submitted check (
    status = 'submitted'
    or num_nonnulls(
      date_of_birth, home_address, next_of_kin_name, next_of_kin_phone, nin_enc, nin_last4,
      tax_state, nhf_opt_in, pfa_name, rsa_pin_enc, rsa_pin_last4, bank_code, bank_name,
      account_name, bank_account_enc, bank_account_last4, bank_account_digest
    ) = 0
  ),
  constraint worker_detail_links_submitted_at check (
    (status = 'sent') = (submitted_at is null) or status in ('applied', 'cancelled')
  )
);

-- At most one link a person is open: waiting to be used, or waiting for review.
create unique index worker_detail_links_one_open_key
  on public.worker_detail_links (worker_id)
  where status in ('sent', 'submitted');
create index worker_detail_links_org_idx
  on public.worker_detail_links (organisation_id, issued_at desc);

comment on table public.worker_detail_links is
  'Details links (slice 11.11): an existing employee fills in some sections of their own details. Written only by the worker_details functions; personal data encrypted per row and cleared when applied or cancelled. token_hash is SHA-256 (hex) of the token; the token itself is never stored.';

-- Never deleted (except with the whole company, 9.2) or truncated. The row's identity never
-- changes. The status moves forward only: sent to sent (a new link replaces the old one: new
-- token, expiry, sections and delivery; or one wrong answer more), sent to submitted, sent to
-- cancelled, submitted to applied or cancelled. Applied and cancelled are final. For every
-- role, the secret key and the database owner too.
create function private.worker_detail_links_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'sent' or new.submitted_at is not null or new.decided_at is not null
      or new.failed_checks <> 0 then
      raise exception 'A details link is kept as written: it is never deleted, and it only moves forward.' using errcode = 'MLWD8';
    end if;
    new.created_at := now();
    return new;
  end if;
  if (new.id, new.organisation_id, new.worker_id, new.created_by, new.created_at)
    is distinct from
     (old.id, old.organisation_id, old.worker_id, old.created_by, old.created_at) then
    raise exception 'A details link is kept as written: it is never deleted, and it only moves forward.' using errcode = 'MLWD8';
  end if;
  if old.status in ('applied', 'cancelled') then
    raise exception 'A details link is kept as written: it is never deleted, and it only moves forward.' using errcode = 'MLWD8';
  end if;
  if not (
    (old.status = 'sent' and new.status in ('sent', 'submitted', 'cancelled'))
    or (old.status = 'submitted' and new.status in ('applied', 'cancelled'))
  ) then
    raise exception 'A details link is kept as written: it is never deleted, and it only moves forward.' using errcode = 'MLWD8';
  end if;
  -- Once a person has sent their details, the link itself stays as it was.
  if old.status = 'submitted'
    and (new.token_hash, new.sections, new.check_kind, new.delivery, new.expires_at, new.issued_at, new.issued_by)
      is distinct from
        (old.token_hash, old.sections, old.check_kind, old.delivery, old.expires_at, old.issued_at, old.issued_by) then
    raise exception 'A details link is kept as written: it is never deleted, and it only moves forward.' using errcode = 'MLWD8';
  end if;
  return new;
end;
$$;

revoke all on function private.worker_detail_links_guard() from public, anon, authenticated;

create trigger worker_detail_links_guard
  before insert or update on public.worker_detail_links
  for each row execute function private.worker_detail_links_guard();
alter table public.worker_detail_links enable always trigger worker_detail_links_guard;

create function private.worker_detail_links_no_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'A details link is kept as written: it is never deleted, and it only moves forward.' using errcode = 'MLWD8';
end;
$$;

revoke all on function private.worker_detail_links_no_delete() from public, anon, authenticated;

-- 9.2's deletion bypass, written by hand: the guard stands aside only for the deleting company's
-- own rows inside delete_company_data's transaction.
create trigger worker_detail_links_no_delete before delete
  on public.worker_detail_links
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.worker_detail_links_no_delete();
create trigger worker_detail_links_no_truncate before truncate
  on public.worker_detail_links
  for each statement execute function private.append_only_no_truncate();
alter table public.worker_detail_links enable always trigger worker_detail_links_no_delete;
alter table public.worker_detail_links enable always trigger worker_detail_links_no_truncate;

-- Pausing self-onboarding for a company (AP.4) pauses these links too: a new one, a submission,
-- and a link made again.
create trigger worker_detail_links_feature_kill before insert on public.worker_detail_links
  for each row execute function private.feature_kill_guard('self_onboarding');
create trigger worker_detail_links_feature_kill_submit before update of status on public.worker_detail_links
  for each row
  when (new.status = 'submitted' and old.status is distinct from new.status)
  execute function private.feature_kill_guard('self_onboarding');
create trigger worker_detail_links_feature_kill_resend before update of token_hash on public.worker_detail_links
  for each row
  when (old.token_hash is distinct from new.token_hash)
  execute function private.feature_kill_guard('self_onboarding');

-- Suspended by Metalira support (AP.3) or read-only for an unpaid subscription (9.4): the same
-- guard that pauses a new worker pauses a new link, a link made again, a submission and an apply
-- (review L3). It fires only on those writes, so cancelling, expiring and the failed-answer count
-- go on. The functions check the same first (worker_details_paused), for a plain refusal.
create trigger worker_detail_links_subscription before insert on public.worker_detail_links
  for each row execute function private.subscription_write_guard();
create trigger worker_detail_links_subscription_resend before update of token_hash on public.worker_detail_links
  for each row
  when (old.token_hash is distinct from new.token_hash)
  execute function private.subscription_write_guard();
create trigger worker_detail_links_subscription_step before update of status on public.worker_detail_links
  for each row
  when (new.status in ('submitted', 'applied') and old.status is distinct from new.status)
  execute function private.subscription_write_guard();

-- No row audit trigger: it would copy personal data. The functions write the audit rows.

alter table public.worker_detail_links enable row level security;

revoke all on table public.worker_detail_links from anon, authenticated, service_role;
revoke truncate on table public.worker_detail_links from public;
grant select on table public.worker_detail_links to authenticated, service_role;

-- Owner, super admin and HR read the company's links (never the token, which isn't stored).
create policy worker_detail_links_select on public.worker_detail_links
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'hr'])));

-- Areas (CR.4): People. Written only through the definers, which check the area.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('worker_detail_links', '{people}', null, null, false, null);

create policy worker_detail_links_area on public.worker_detail_links as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['people'])));

-- ---------------------------------------------------------------------------------------------
-- 1b. Where a bank change came from (review M1)
-- ---------------------------------------------------------------------------------------------

-- One row for each bank-detail change raised by applying a details link: who asked for the
-- details (the issuer, who may hold the copied link), who applied them (the reviewer, who is the
-- change's requester) and the name on the account as the employee typed it. Written only by
-- apply_worker_details; insert-only. The approval screen shows it, and a trigger on
-- bank_detail_changes refuses the issuer's approval, so the issuer, the reviewer and the approver
-- are three different people.
create table public.bank_change_link_origins (
  change_id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  link_id uuid not null,
  issued_by uuid not null,
  reviewed_by uuid not null,
  -- The name on the account as the employee typed it (the bank's own name is on the change).
  typed_account_name text,
  created_at timestamptz not null default now(),
  constraint bank_change_link_origins_change_fkey foreign key (organisation_id, change_id)
    references public.bank_detail_changes (organisation_id, id),
  constraint bank_change_link_origins_link_fkey foreign key (organisation_id, link_id)
    references public.worker_detail_links (organisation_id, id),
  constraint bank_change_link_origins_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint bank_change_link_origins_people_differ check (issued_by <> reviewed_by)
);

create index bank_change_link_origins_org_idx on public.bank_change_link_origins (organisation_id);

comment on table public.bank_change_link_origins is
  'Provenance of a bank-detail change that came from a details link (slice 11.11, review M1): who asked for the details, who applied them, and the account name the employee typed. Insert-only, written by apply_worker_details. The issuer can''t approve the change (MLWDB).';

create function private.bank_change_link_origins_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'A details link is kept as written: it is never deleted, and it only moves forward.' using errcode = 'MLWD8';
end;
$$;

revoke all on function private.bank_change_link_origins_guard() from public, anon, authenticated;

create trigger bank_change_link_origins_no_update before update on public.bank_change_link_origins
  for each row execute function private.bank_change_link_origins_guard();
-- 9.2's deletion bypass, written by hand, as for the links.
create trigger bank_change_link_origins_no_delete before delete on public.bank_change_link_origins
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.bank_change_link_origins_guard();
create trigger bank_change_link_origins_no_truncate before truncate on public.bank_change_link_origins
  for each statement execute function private.append_only_no_truncate();
alter table public.bank_change_link_origins enable always trigger bank_change_link_origins_no_update;
alter table public.bank_change_link_origins enable always trigger bank_change_link_origins_no_delete;
alter table public.bank_change_link_origins enable always trigger bank_change_link_origins_no_truncate;

alter table public.bank_change_link_origins enable row level security;

revoke all on table public.bank_change_link_origins from anon, authenticated, service_role;
revoke truncate on table public.bank_change_link_origins from public;
grant select on table public.bank_change_link_origins to authenticated, service_role;

-- The people who see the approvals list (bank_detail_changes_select), within People.
create policy bank_change_link_origins_select on public.bank_change_link_origins
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr', 'finance'])));

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('bank_change_link_origins', '{people}', null, null, false, null);

create policy bank_change_link_origins_area on public.bank_change_link_origins as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['people'])));

-- Review M1: the person who asked for the details can't approve the bank change they led to. The
-- issuer may hold the copied link and open it as the employee (the check is a phone number the
-- company's managers can read), so without this the issuer, one unwitting reviewer and the issuer
-- again as "the second person" would defeat rule 10. Fires only on a move from pending to
-- approved, for every role (enabled always); the original approval trigger is not touched.
create function private.bank_detail_changes_link_origin_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status = 'pending' and new.status = 'approved' and exists (
    select 1 from public.bank_change_link_origins o
    where o.change_id = old.id and o.issued_by = auth.uid()
  ) then
    raise exception 'You asked for these details, so someone else must approve the bank change they led to.'
      using errcode = 'MLWDB';
  end if;
  return new;
end;
$$;

revoke all on function private.bank_detail_changes_link_origin_guard() from public, anon, authenticated;

create trigger bank_detail_changes_link_origin_guard
  before update on public.bank_detail_changes
  for each row
  when (old.status = 'pending' and new.status = 'approved')
  execute function private.bank_detail_changes_link_origin_guard();
alter table public.bank_detail_changes enable always trigger bank_detail_changes_link_origin_guard;

-- ---------------------------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------------------------

-- The people allowed to ask for, cancel and apply details: owner, super admin, HR with People
-- shown, in a trusted session, never through Lira. Returns the caller's id.
create function private.worker_details_assert_staff(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Details are asked for and applied on screen, not through Lira.'
      using errcode = 'MLWD0';
  end if;
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only the owner, a super admin or HR can ask for an employee''s details.'
      using errcode = 'MLWD1';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'people');
  return v_uid;
end;
$$;

revoke all on function private.worker_details_assert_staff(uuid) from public, anon, authenticated;

-- A phone number as ten digits after a leading 0: spaces, dashes and +234 or 234 written first.
create function private.worker_details_norm_phone(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when s.d ~ '^234[0-9]{10}$' then '0' || substr(s.d, 4) else s.d end
  from (select regexp_replace(coalesce(p_text, ''), '[^0-9]', '', 'g') as d) s
$$;

revoke all on function private.worker_details_norm_phone(text) from public, anon, authenticated;

-- Whether the company is paused: suspended or banned by Metalira support (AP.3), or read-only for
-- an unpaid subscription (9.4). The same two things 9.4's guard checks for a new worker.
create function private.worker_details_paused(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.company_hold(p_organisation_id) is not null
    or exists (
      select 1 from public.company_subscriptions cs
      where cs.organisation_id = p_organisation_id and cs.status = 'read_only'
    )
$$;

revoke all on function private.worker_details_paused(uuid) from public, anon, authenticated;

-- Audit row: ids, sections and delivery only, never a value.
create function private.worker_details_audit(
  p_organisation_id uuid,
  p_actor uuid,
  p_action text,
  p_link_id uuid,
  p_after jsonb
)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
  values (p_organisation_id, p_actor, p_action, 'worker_detail_links', p_link_id, p_after)
$$;

revoke all on function private.worker_details_audit(uuid, uuid, text, uuid, jsonb) from public, anon, authenticated;

-- Closes a link in one step: its new status (applied or cancelled), who and when, and what the
-- person sent cleared (the row keeps its ids and times). One update, so the guard never sees a
-- submitted link with its data gone.
create function private.worker_details_close(p_link_id uuid, p_status text, p_by uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.worker_detail_links l
  set status = p_status, decided_at = now(), decided_by = p_by,
      date_of_birth = null, home_address = null, next_of_kin_name = null,
      next_of_kin_phone = null, nin_enc = null, nin_last4 = null, tax_state = null,
      nhf_opt_in = null, pfa_name = null, rsa_pin_enc = null, rsa_pin_last4 = null,
      bank_code = null, bank_name = null, account_name = null, bank_account_enc = null,
      bank_account_last4 = null, bank_account_digest = null
  where l.id = p_link_id
$$;

revoke all on function private.worker_details_close(uuid, text, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Ask for details (make or replace the link)
-- ---------------------------------------------------------------------------------------------

create function private.create_worker_details_link(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_sections text[],
  p_delivery text
)
returns table (link_id uuid, token text, link_expires_at timestamptz, replaced boolean, link_check_kind text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.worker_details_assert_staff(p_organisation_id);
  v_w public.workers%rowtype;
  v_sections text[];
  v_kind text;
  v_open public.worker_detail_links%rowtype;
  v_token text;
  v_hash text;
  v_id uuid;
  v_exp timestamptz;
  v_replaced boolean := false;
begin
  if private.worker_details_paused(p_organisation_id) then
    raise exception 'Paused until the subscription is paid, or paused by Metalira support. Clock-in, approvals, payroll already approved and exports keep working.'
      using errcode = 'MLSU1';
  end if;
  select coalesce(array_agg(distinct s order by s), '{}'::text[]) into v_sections
  from unnest(coalesce(p_sections, '{}'::text[])) s;
  if cardinality(v_sections) = 0
    or not (v_sections <@ array['personal', 'tax', 'pension', 'bank']::text[]) then
    raise exception 'Choose what to ask for.' using errcode = '22023';
  end if;
  if p_delivery is null or p_delivery not in ('email', 'copy') then
    raise exception 'Choose how the link is passed on.' using errcode = '22023';
  end if;

  select w.* into v_w
  from public.workers w
  where w.organisation_id = p_organisation_id and w.id = p_worker_id;
  if not found then
    raise exception 'That employee wasn''t found.' using errcode = 'P0002';
  end if;
  if v_w.status = 'ended' then
    raise exception 'This employee has left.' using errcode = 'MLWD3';
  end if;
  if p_worker_id = any (array(select private.my_identity_worker_ids())) then
    raise exception 'This is your own record, so someone else asks for your details.'
      using errcode = 'MLWD7';
  end if;
  if p_delivery = 'email' and nullif(btrim(coalesce(v_w.email, '')), '') is null then
    raise exception 'This employee has no email address on file. Copy the link instead.'
      using errcode = '22023';
  end if;

  -- The phone number is the check when it is theirs alone; a shared or missing phone falls back
  -- to the staff ID.
  v_kind := case
    when private.worker_details_norm_phone(v_w.phone) ~ '^0[0-9]{10}$'
      and not v_w.supervisor_clock_in
      and not exists (
        select 1 from public.workers o
        where o.organisation_id = p_organisation_id and o.id <> v_w.id and o.status = 'active'
          and private.worker_details_norm_phone(o.phone) = private.worker_details_norm_phone(v_w.phone)
      ) then 'phone'
    else 'staff_id'
  end;

  -- One company's requests queue here, so the daily counts hold. Each request, new or replacing,
  -- leaves an audit row, and those rows are what is counted.
  perform pg_advisory_xact_lock(hashtextextended('worker_detail_links:' || p_organisation_id::text, 0));
  if (
    select count(*) from public.audit_log a
    where a.organisation_id = p_organisation_id and a.action = 'onboarding.details_requested'
      and a.at > now() - interval '24 hours'
  ) >= 100 or (
    select count(*) from public.audit_log a
    where a.organisation_id = p_organisation_id and a.action = 'onboarding.details_requested'
      and a.at > now() - interval '24 hours'
      and a.after ->> 'worker_id' = p_worker_id::text
  ) >= 5 then
    raise exception 'Too many links asked for today.' using errcode = 'MLWD4';
  end if;

  select l.* into v_open
  from public.worker_detail_links l
  where l.worker_id = p_worker_id and l.status in ('sent', 'submitted')
  for update;
  if found and v_open.status = 'submitted' then
    raise exception 'This employee''s details are already waiting for review.' using errcode = 'MLWD2';
  end if;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_hash := encode(extensions.digest(v_token, 'sha256'), 'hex');
  if found then
    -- The old link stops working: new token, a fresh 7 days, the new sections.
    update public.worker_detail_links l
    set token_hash = v_hash, sections = v_sections, check_kind = v_kind, delivery = p_delivery,
        failed_checks = 0, issued_at = now(), issued_by = v_uid,
        expires_at = now() + interval '7 days'
    where l.id = v_open.id
    returning l.id, l.expires_at into v_id, v_exp;
    v_replaced := true;
  else
    insert into public.worker_detail_links (
      organisation_id, worker_id, sections, check_kind, delivery, token_hash, issued_by, created_by
    )
    values (p_organisation_id, p_worker_id, v_sections, v_kind, p_delivery, v_hash, v_uid, v_uid)
    returning id, expires_at into v_id, v_exp;
  end if;

  perform private.worker_details_audit(
    p_organisation_id, v_uid, 'onboarding.details_requested', v_id,
    jsonb_build_object(
      'worker_id', p_worker_id, 'sections', to_jsonb(v_sections), 'delivery', p_delivery,
      'replaced', v_replaced
    )
  );
  return query select v_id, v_token, v_exp, v_replaced, v_kind;
end;
$$;

revoke all on function private.create_worker_details_link(uuid, uuid, text[], text) from public, anon;
grant execute on function private.create_worker_details_link(uuid, uuid, text[], text) to authenticated;

create function public.create_worker_details_link(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_sections text[],
  p_delivery text
)
returns table (link_id uuid, token text, link_expires_at timestamptz, replaced boolean, link_check_kind text)
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.create_worker_details_link(p_organisation_id, p_worker_id, p_sections, p_delivery)
$$;

revoke all on function public.create_worker_details_link(uuid, uuid, text[], text) from public, anon;
grant execute on function public.create_worker_details_link(uuid, uuid, text[], text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Cancel
-- ---------------------------------------------------------------------------------------------

create function private.cancel_worker_details_link(p_organisation_id uuid, p_link_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.worker_details_assert_staff(p_organisation_id);
  v_l public.worker_detail_links%rowtype;
begin
  select l.* into v_l
  from public.worker_detail_links l
  where l.organisation_id = p_organisation_id and l.id = p_link_id
  for update;
  if not found then
    raise exception 'That link wasn''t found.' using errcode = 'P0002';
  end if;
  if v_l.status not in ('sent', 'submitted') then
    raise exception 'Nothing is waiting on this link.' using errcode = 'MLWD6';
  end if;
  perform private.worker_details_close(v_l.id, 'cancelled', v_uid);
  perform private.worker_details_audit(
    p_organisation_id, v_uid, 'onboarding.details_cancelled', v_l.id,
    jsonb_build_object('worker_id', v_l.worker_id, 'was', v_l.status)
  );
end;
$$;

revoke all on function private.cancel_worker_details_link(uuid, uuid) from public, anon;
grant execute on function private.cancel_worker_details_link(uuid, uuid) to authenticated;

create function public.cancel_worker_details_link(p_organisation_id uuid, p_link_id uuid)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.cancel_worker_details_link(p_organisation_id, p_link_id)
$$;

revoke all on function public.cancel_worker_details_link(uuid, uuid) from public, anon;
grant execute on function public.cancel_worker_details_link(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. The public page: look up and submit (secret key only)
-- ---------------------------------------------------------------------------------------------

-- What a visitor holding the token may see: the company's name, what is asked and what to type.
-- Not the person's name, phone, staff ID or anything on file.
create function private.worker_details_lookup(p_token text)
returns table (
  link_id uuid,
  organisation_id uuid,
  organisation_name text,
  sections text[],
  check_kind text,
  state text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_l public.worker_detail_links%rowtype;
  v_state text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    return;
  end if;
  select l.* into v_l
  from public.worker_detail_links l
  where l.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  -- A paused company (suspended, banned or read-only) shows the same as an unknown link.
  if not found or private.worker_details_paused(v_l.organisation_id) then
    return;
  end if;
  v_state := case
    when v_l.status = 'sent' and (
      v_l.expires_at <= now()
      or exists (
        select 1 from public.workers w
        where w.organisation_id = v_l.organisation_id and w.id = v_l.worker_id and w.status = 'ended'
      )
    ) then 'expired'
    when v_l.status = 'sent' then 'pending'
    else v_l.status
  end;
  return query
  select v_l.id, v_l.organisation_id, o.name, v_l.sections, v_l.check_kind, v_state
  from public.organisations o
  where o.id = v_l.organisation_id;
end;
$$;

revoke all on function private.worker_details_lookup(text) from public, anon, authenticated;
grant execute on function private.worker_details_lookup(text) to service_role;

create function public.worker_details_lookup(p_token text)
returns table (
  link_id uuid,
  organisation_id uuid,
  organisation_name text,
  sections text[],
  check_kind text,
  state text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.worker_details_lookup(p_token)
$$;

revoke all on function public.worker_details_lookup(text) from public, anon, authenticated;
grant execute on function public.worker_details_lookup(text) to service_role;

-- The person sends their details. Returns 'ok', 'wrong_check' (the typed phone number or staff ID
-- isn't the one on file; the fifth wrong answer cancels the link: 'locked') and raises for a link
-- that can't be used. The answer is compared here and never returned. Sections not asked for are
-- dropped. The role, the name, the phone and the pay are not part of this at all.
create function private.submit_worker_details(p_token text, p_check text, p_details jsonb)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_l public.worker_detail_links%rowtype;
  v_w public.workers%rowtype;
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_ok boolean;
  v_personal boolean;
  v_tax boolean;
  v_pension boolean;
  v_bank boolean;
  v_given integer;
  v_dob date;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' or jsonb_typeof(d) <> 'object' then
    raise exception 'This link can''t be used.' using errcode = 'MLWD5';
  end if;
  select l.* into v_l
  from public.worker_detail_links l
  where l.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
  for update;
  if not found or private.worker_details_paused(v_l.organisation_id) then
    raise exception 'This link can''t be used.' using errcode = 'MLWD5';
  end if;
  if v_l.status <> 'sent' or v_l.expires_at <= now() then
    raise exception 'This link can''t be used.' using errcode = 'MLWD5';
  end if;
  select w.* into v_w
  from public.workers w
  where w.organisation_id = v_l.organisation_id and w.id = v_l.worker_id;
  if not found or v_w.status = 'ended' then
    raise exception 'This link can''t be used.' using errcode = 'MLWD5';
  end if;

  v_ok := case v_l.check_kind
    when 'phone' then
      private.worker_details_norm_phone(p_check) ~ '^0[0-9]{10}$'
      and private.worker_details_norm_phone(p_check) = private.worker_details_norm_phone(v_w.phone)
    else
      nullif(btrim(coalesce(p_check, '')), '') is not null
      and upper(btrim(p_check)) = upper(btrim(v_w.staff_id))
  end;
  if not coalesce(v_ok, false) then
    if v_l.failed_checks + 1 >= 5 then
      update public.worker_detail_links l
      set failed_checks = 5, status = 'cancelled', decided_at = now(), decided_by = null
      where l.id = v_l.id;
      perform private.worker_details_audit(
        v_l.organisation_id, null, 'onboarding.details_locked', v_l.id,
        jsonb_build_object('worker_id', v_l.worker_id)
      );
      return 'locked';
    end if;
    update public.worker_detail_links l
    set failed_checks = v_l.failed_checks + 1
    where l.id = v_l.id;
    return 'wrong_check';
  end if;

  v_personal := 'personal' = any (v_l.sections);
  v_tax := 'tax' = any (v_l.sections);
  v_pension := 'pension' = any (v_l.sections);
  v_bank := 'bank' = any (v_l.sections);

  begin
    v_dob := case when v_personal then nullif(d ->> 'date_of_birth', '')::date end;
  exception when others then
    raise exception 'Enter a valid date of birth.' using errcode = '22023';
  end;
  -- A bank is all or nothing: the bank, the name on the account and the number with its checks.
  if v_bank and num_nonnulls(
       nullif(d ->> 'bank_code', ''), nullif(btrim(d ->> 'bank_name'), ''),
       nullif(btrim(d ->> 'account_name'), ''), nullif(d ->> 'bank_account_enc', ''),
       nullif(d ->> 'bank_account_last4', ''), nullif(d ->> 'bank_account_digest', '')
     ) not in (0, 6) then
    raise exception 'Give the bank, the name on the account and the account number together.'
      using errcode = '22023';
  end if;

  v_given := (case when v_dob is not null then 1 else 0 end)
    + num_nonnulls(
        case when v_personal then nullif(btrim(d ->> 'home_address'), '') end,
        case when v_personal then nullif(btrim(d ->> 'next_of_kin_name'), '') end,
        case when v_personal then nullif(btrim(d ->> 'next_of_kin_phone'), '') end,
        case when v_tax then nullif(d ->> 'nin_enc', '') end,
        case when v_tax then nullif(btrim(d ->> 'tax_state'), '') end,
        case when v_tax and coalesce((d ->> 'nhf_opt_in')::boolean, false) then 'yes' end,
        case when v_pension then nullif(btrim(d ->> 'pfa_name'), '') end,
        case when v_pension then nullif(d ->> 'rsa_pin_enc', '') end,
        case when v_bank then nullif(d ->> 'bank_account_enc', '') end
      );
  if v_given = 0 then
    raise exception 'Fill in at least one thing that was asked for.' using errcode = '22023';
  end if;

  update public.worker_detail_links l
  set status = 'submitted',
      submitted_at = now(),
      date_of_birth = v_dob,
      home_address = case when v_personal then nullif(btrim(d ->> 'home_address'), '') end,
      next_of_kin_name = case when v_personal then nullif(btrim(d ->> 'next_of_kin_name'), '') end,
      next_of_kin_phone = case when v_personal then nullif(btrim(d ->> 'next_of_kin_phone'), '') end,
      nin_enc = case when v_tax then nullif(d ->> 'nin_enc', '')::bytea end,
      nin_last4 = case when v_tax then nullif(d ->> 'nin_last4', '') end,
      tax_state = case when v_tax then nullif(btrim(d ->> 'tax_state'), '') end,
      nhf_opt_in = case when v_tax and coalesce((d ->> 'nhf_opt_in')::boolean, false) then true end,
      pfa_name = case when v_pension then nullif(btrim(d ->> 'pfa_name'), '') end,
      rsa_pin_enc = case when v_pension then nullif(d ->> 'rsa_pin_enc', '')::bytea end,
      rsa_pin_last4 = case when v_pension then nullif(d ->> 'rsa_pin_last4', '') end,
      bank_code = case when v_bank then nullif(d ->> 'bank_code', '') end,
      bank_name = case when v_bank then nullif(btrim(d ->> 'bank_name'), '') end,
      account_name = case when v_bank then nullif(btrim(d ->> 'account_name'), '') end,
      bank_account_enc = case when v_bank then nullif(d ->> 'bank_account_enc', '')::bytea end,
      bank_account_last4 = case when v_bank then nullif(d ->> 'bank_account_last4', '') end,
      bank_account_digest = case when v_bank then nullif(d ->> 'bank_account_digest', '') end
  where l.id = v_l.id;

  perform private.worker_details_audit(
    v_l.organisation_id, null, 'onboarding.details_submitted', v_l.id,
    jsonb_build_object('worker_id', v_l.worker_id, 'sections', to_jsonb(v_l.sections))
  );
  return 'ok';
end;
$$;

revoke all on function private.submit_worker_details(text, text, jsonb) from public, anon, authenticated;
grant execute on function private.submit_worker_details(text, text, jsonb) to service_role;

create function public.submit_worker_details(p_token text, p_check text, p_details jsonb)
returns text
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.submit_worker_details(p_token, p_check, p_details)
$$;

revoke all on function public.submit_worker_details(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.submit_worker_details(text, text, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 6. Apply what came back
-- ---------------------------------------------------------------------------------------------

-- The reviewer applies what the person sent to the employee's record: the sections asked for, the
-- things they gave (a blank leaves what is on file). The personal numbers come in encrypted again
-- for the worker's row (the server decrypts them from this row and encrypts them for the
-- employee); the database sees them only as bytes and checks they match what was sent. Trust note
-- (review L2): the database can't read the ciphertext, so the server is trusted to hand back the
-- same number encrypted for the employee's row; only the last four digits and the bank's keyed
-- digest are checked here, and a reviewer who could write other bytes could do the same with the
-- employee's ordinary edit form.
--
-- The bank details become an ordinary pending bank-detail request raised by the reviewer, so a
-- second person approves it (rule 10), with the three-person rule of review M1 and the bank's
-- account name check of review M2:
--   * the person who asked for the details (issued_by) never applies the bank section (MLWDA);
--     they may apply everything else with p_skip_bank, which keeps no bank details at all;
--   * the request names the reviewer's own bank lookup (made on the server before this call, bound
--     to the reviewer, the employee, the bank and the number) and its result `match` or `near`
--     (near with a reason of 10 characters or more); without one the bank section isn't applied
--     (MLWDC). The server compared the bank's name with the employee's name; the database takes
--     the account name from the lookup, as for any bank change (bank_detail_changes_lookup);
--   * a provenance row records the issuer, the reviewer and the name the employee typed, and the
--     issuer can't approve the change (MLWDB, the trigger above).
-- One transaction: a refusal anywhere leaves everything as it was.
create function private.apply_worker_details(
  p_organisation_id uuid,
  p_link_id uuid,
  p_nin_enc bytea default null,
  p_rsa_pin_enc bytea default null,
  p_bank_account_enc bytea default null,
  p_bank_account_digest text default null,
  p_bank_lookup_id uuid default null,
  p_name_check text default null,
  p_name_check_reason text default null,
  p_skip_bank boolean default false
)
returns table (applied_worker_id uuid, bank_pending boolean)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.worker_details_assert_staff(p_organisation_id);
  v_l public.worker_detail_links%rowtype;
  v_w public.workers%rowtype;
  v_bank boolean;
  v_reason text := nullif(btrim(coalesce(p_name_check_reason, '')), '');
  v_change uuid;
begin
  select l.* into v_l
  from public.worker_detail_links l
  where l.organisation_id = p_organisation_id and l.id = p_link_id
  for update;
  if not found then
    raise exception 'That link wasn''t found.' using errcode = 'P0002';
  end if;
  if v_l.status <> 'submitted' then
    raise exception 'Nothing is waiting for review on this link.' using errcode = 'MLWD6';
  end if;
  select w.* into v_w
  from public.workers w
  where w.organisation_id = p_organisation_id and w.id = v_l.worker_id
  for update;
  if not found then
    raise exception 'That employee wasn''t found.' using errcode = 'P0002';
  end if;
  if v_w.status = 'ended' then
    raise exception 'This employee has left.' using errcode = 'MLWD3';
  end if;
  if v_w.id = any (array(select private.my_identity_worker_ids())) then
    raise exception 'This is your own record, so someone else reviews your details.'
      using errcode = 'MLWD7';
  end if;
  if private.worker_details_paused(p_organisation_id) then
    raise exception 'Paused until the subscription is paid, or paused by Metalira support. Clock-in, approvals, payroll already approved and exports keep working.'
      using errcode = 'MLSU1';
  end if;

  -- The bank section is applied unless the reviewer leaves it out.
  v_bank := v_l.bank_account_enc is not null and not coalesce(p_skip_bank, false);
  if v_bank and v_uid = v_l.issued_by then
    raise exception 'You asked for these details, so someone else applies the bank account. Ask another owner, super admin or HR, or apply the rest without the bank account.'
      using errcode = 'MLWDA';
  end if;
  if (v_l.nin_enc is null) <> (p_nin_enc is null)
    or (v_l.rsa_pin_enc is null) <> (p_rsa_pin_enc is null)
    or v_bank <> (p_bank_account_enc is not null)
    or (v_bank and p_bank_account_digest is distinct from v_l.bank_account_digest) then
    raise exception 'The personal numbers sent don''t match what was reviewed. Reload and try again.'
      using errcode = 'MLWD9';
  end if;
  if v_bank and (
    p_bank_lookup_id is null
    or p_name_check is null or p_name_check not in ('match', 'near')
    or (p_name_check = 'near' and (v_reason is null or char_length(v_reason) < 10))
  ) then
    raise exception 'Check the account name with the bank before applying. The bank''s name must match the employee''s, or be close with a reason.'
      using errcode = 'MLWDC';
  end if;

  -- The employee's own columns, only what was given. A row audit trigger on workers records which
  -- personal data fields changed, never their values.
  update public.workers w
  set date_of_birth = coalesce(v_l.date_of_birth, w.date_of_birth),
      home_address = coalesce(v_l.home_address, w.home_address),
      next_of_kin_name = coalesce(v_l.next_of_kin_name, w.next_of_kin_name),
      next_of_kin_phone = coalesce(v_l.next_of_kin_phone, w.next_of_kin_phone),
      nin_enc = coalesce(p_nin_enc, w.nin_enc),
      tax_state = coalesce(v_l.tax_state, w.tax_state),
      nhf_opt_in = coalesce(v_l.nhf_opt_in, w.nhf_opt_in),
      pfa_name = coalesce(v_l.pfa_name, w.pfa_name),
      rsa_pin_enc = coalesce(p_rsa_pin_enc, w.rsa_pin_enc),
      rsa_pin_last4 = case when p_rsa_pin_enc is not null then v_l.rsa_pin_last4 else w.rsa_pin_last4 end
  where w.organisation_id = p_organisation_id and w.id = v_w.id;

  -- Rule 10: a pending request raised by the reviewer (the bank-detail trigger sets it from the
  -- session), checked with the bank, so a second person, never the one who asked for the details,
  -- decides it.
  if v_bank then
    insert into public.bank_detail_changes (
      organisation_id, worker_id, bank_name, account_name, bank_account_enc,
      bank_account_last4, reason, bank_code, bank_lookup_id, bank_account_digest, name_check,
      name_check_reason
    )
    values (
      p_organisation_id, v_w.id, v_l.bank_name, v_l.account_name, p_bank_account_enc,
      v_l.bank_account_last4, 'Bank details the employee gave through a details link', v_l.bank_code,
      p_bank_lookup_id, v_l.bank_account_digest, p_name_check::public.bank_name_check,
      case when p_name_check = 'near' then v_reason end
    )
    returning id into v_change;
    insert into public.bank_change_link_origins (
      change_id, organisation_id, worker_id, link_id, issued_by, reviewed_by, typed_account_name
    )
    values (
      v_change, p_organisation_id, v_w.id, v_l.id, v_l.issued_by, v_uid, v_l.account_name
    );
  end if;

  perform private.worker_details_close(v_l.id, 'applied', v_uid);

  perform private.worker_details_audit(
    p_organisation_id, v_uid, 'onboarding.details_applied', v_l.id,
    jsonb_build_object(
      'worker_id', v_w.id, 'sections', to_jsonb(v_l.sections),
      'bank_pending', v_bank,
      'bank_left_out', v_l.bank_account_enc is not null and not v_bank,
      'change_id', v_change
    )
  );
  return query select v_w.id, v_bank;
end;
$$;

revoke all on function private.apply_worker_details(uuid, uuid, bytea, bytea, bytea, text, uuid, text, text, boolean) from public, anon;
grant execute on function private.apply_worker_details(uuid, uuid, bytea, bytea, bytea, text, uuid, text, text, boolean) to authenticated;

create function public.apply_worker_details(
  p_organisation_id uuid,
  p_link_id uuid,
  p_nin_enc bytea default null,
  p_rsa_pin_enc bytea default null,
  p_bank_account_enc bytea default null,
  p_bank_account_digest text default null,
  p_bank_lookup_id uuid default null,
  p_name_check text default null,
  p_name_check_reason text default null,
  p_skip_bank boolean default false
)
returns table (applied_worker_id uuid, bank_pending boolean)
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.apply_worker_details(
    p_organisation_id, p_link_id, p_nin_enc, p_rsa_pin_enc, p_bank_account_enc, p_bank_account_digest,
    p_bank_lookup_id, p_name_check, p_name_check_reason, p_skip_bank
  )
$$;

revoke all on function public.apply_worker_details(uuid, uuid, bytea, bytea, bytea, text, uuid, text, text, boolean) from public, anon;
grant execute on function public.apply_worker_details(uuid, uuid, bytea, bytea, bytea, text, uuid, text, text, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. The daily sweep
-- ---------------------------------------------------------------------------------------------

-- Details nobody reviewed within 14 days are cancelled and cleared (as U.4's submissions are).
-- Secret key only: the daily job calls it. Returns how many it closed.
create function private.expire_worker_detail_links()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_l record;
  v_count integer := 0;
begin
  for v_l in
    select l.id, l.organisation_id, l.worker_id
    from public.worker_detail_links l
    where l.status = 'submitted' and l.submitted_at < now() - interval '14 days'
    order by l.id
    for update skip locked
  loop
    perform private.worker_details_close(v_l.id, 'cancelled', null);
    perform private.worker_details_audit(
      v_l.organisation_id, null, 'onboarding.details_expired', v_l.id,
      jsonb_build_object('worker_id', v_l.worker_id)
    );
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke all on function private.expire_worker_detail_links() from public, anon, authenticated;
grant execute on function private.expire_worker_detail_links() to service_role;

create function public.expire_worker_detail_links()
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.expire_worker_detail_links()
$$;

revoke all on function public.expire_worker_detail_links() from public, anon, authenticated;
grant execute on function public.expire_worker_detail_links() to service_role;
