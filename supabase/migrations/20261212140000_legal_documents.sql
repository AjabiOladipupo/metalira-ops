-- Slice 9.3: privacy notices, the customer DPA and the DPIA (docs/PHASE_9.md "What 9.3 built";
-- owner decisions 11 and 12, 11 Dec 2026; CLAUDE.md rules 2, 4 and 9). Every function here is new
-- or restates a function whose whole body is in this file; no migration in production is edited.
--
-- 1. Notice versions (src/lib/messages/consent.ts). The location and selfie notices move to
--    notice wording ("I have read this") as version 1.1, and the worker app notice gains 2.1 (a
--    link to the draft Worker Privacy Notice, notice wording for location), all minor versions.
--    Version 3.0 (the lawyer's update line) is NOT known yet (review L8): the approval migration
--    adds it with the notice's version 1.0, so the database holds the approval. consent_notice_major
--    is unchanged (location 1, selfie 1, incident photo 2, app
--    notice 2), so no reading stops counting and nobody is locked out of clock-in, whichever way
--    the switch is set. The kinds and refusal codes (MLCN3, MLPU6, MLINA) are unchanged.
-- 2. private.legal_document_known: the APPROVED legal document versions only (review M1). Today
--    none: both texts are 0.1 drafts for the lawyer. The approval migration restates it with
--    ('customer_dpa', '1.0') and ('worker_privacy', '1.0'), so the approval lives in the database
--    and no draft acceptance can be recorded by any path.
-- 3. public.dpa_acceptances: a company's acceptance of a version of the customer DPA (owner, time,
--    version). Insert-only (MLLG3), truncate guard (9.0), audited, RLS (owner, super admin, admin
--    read), CR.4 area Settings (read-only entry: only the definer writes). One row per company and
--    version: a second owner accepting the same version gets the first row back.
-- 4. accept_customer_dpa(org, version): owners only (MLLG1), never through Lira (MLLG0), never a
--    0.x draft and only an approved version (MLLG2), the Settings area (MLAR1). The server also
--    calls it only while LEGAL_DOCS_APPROVED is on and the DPA isn't a draft.
--
-- 9.2's deletion bypass: the one trigger here that fires on DELETE (dpa_acceptances_guard) carries
-- WHEN (NOT private.deleting_company_row(old.organisation_id)), as tests/rls/data-export.test.ts
-- requires of every such trigger.
--
-- Refusals: MLLG0 through Lira; MLLG1 not an owner of the company; MLLG2 an unknown document
-- version; MLLG3 an acceptance is kept as made; MLAR1 a part of the app the role hides.

-- ---------------------------------------------------------------------------------------------
-- 1. Notice versions
-- ---------------------------------------------------------------------------------------------

create or replace function private.consent_notice_known(p_kind text, p_version text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (p_kind, p_version) in (values
    ('location', '1.0'),
    ('location', '1.1'),
    ('selfie', '1.0'),
    ('selfie', '1.1'),
    ('incident_photo', '2.0'),
    ('app_notice', '2.0'),
    ('app_notice', '2.1')
  )
$$;

revoke all on function private.consent_notice_known(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Legal document versions
-- ---------------------------------------------------------------------------------------------

-- The approved versions (review M1). None yet: both documents are 0.1 drafts. The migration that
-- records the lawyer's approval restates this with the approved versions, for example
--   select p_version !~ '^0\.' and (p_document, p_version) in (values
--     ('worker_privacy', '1.0'), ('customer_dpa', '1.0'))
-- in the same pull request as the approved texts (tests/rls/legal-documents.test.ts checks that
-- no 0.x version is ever known).
create function private.legal_document_known(p_document text, p_version text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select false
    and p_document is not null
    and p_version is not null
$$;

revoke all on function private.legal_document_known(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. dpa_acceptances
-- ---------------------------------------------------------------------------------------------

create table public.dpa_acceptances (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  document_version text not null
    constraint dpa_acceptances_version_value check (document_version ~ '^[0-9]{1,3}\.[0-9]{1,3}$'),
  accepted_by uuid not null,
  accepted_at timestamptz not null default now(),
  constraint dpa_acceptances_organisation_id_id_key unique (organisation_id, id),
  constraint dpa_acceptances_version_key unique (organisation_id, document_version)
);

comment on table public.dpa_acceptances is
  'The customer company''s acceptance of a version of Metalira''s Data Processing Agreement (slice 9.3): the version, the owner who accepted it on the company''s behalf and when. Insert-only; one row per company and version; written only by accept_customer_dpa, which the server calls only once the lawyer''s approval switch (LEGAL_DOCS_APPROVED) is on.';

create function private.dpa_acceptances_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'A DPA acceptance is kept as it was made.' using errcode = 'MLLG3';
end;
$$;

revoke all on function private.dpa_acceptances_guard() from public, anon, authenticated;

-- 9.2's deletion bypass, written by hand: the guard stands aside only for the deleting company's
-- own rows inside delete_company_data's transaction.
create trigger dpa_acceptances_guard before update or delete on public.dpa_acceptances
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.dpa_acceptances_guard();
create trigger dpa_acceptances_no_truncate before truncate on public.dpa_acceptances
  for each statement execute function private.append_only_no_truncate();
alter table public.dpa_acceptances enable always trigger dpa_acceptances_guard;
alter table public.dpa_acceptances enable always trigger dpa_acceptances_no_truncate;

create trigger dpa_acceptances_audit after insert on public.dpa_acceptances
  for each row execute function private.audit_row_change();

alter table public.dpa_acceptances enable row level security;

revoke all on table public.dpa_acceptances from anon, authenticated, service_role;
revoke truncate on table public.dpa_acceptances from public;
grant select on table public.dpa_acceptances to authenticated, service_role;

-- The company's owners, super admins and admins (Settings > Company).
create policy dpa_acceptances_select on public.dpa_acceptances for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'admin'])));

-- Areas (CR.4). A read-only entry: written only through the definer, which checks the area.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('dpa_acceptances', '{settings}', null, null, false, null);

create policy dpa_acceptances_area on public.dpa_acceptances as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['settings'])));

-- ---------------------------------------------------------------------------------------------
-- 4. accept_customer_dpa
-- ---------------------------------------------------------------------------------------------

create function private.accept_customer_dpa(p_organisation_id uuid, p_version text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_row public.dpa_acceptances%rowtype;
  v_already boolean := false;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'The DPA is accepted on screen, not through Lira.' using errcode = 'MLLG0';
  end if;
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner can accept the Data Processing Agreement for the company.'
      using errcode = 'MLLG1';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  -- A 0.x version is a draft for the lawyer: never accepted, whatever the known list says.
  if p_version is null or p_version ~ '^0\.'
    or not private.legal_document_known('customer_dpa', p_version) then
    raise exception 'Only an approved version of the Data Processing Agreement can be accepted.'
      using errcode = 'MLLG2';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('dpa_acceptances:' || p_organisation_id::text, 0));

  select a.* into v_row
  from public.dpa_acceptances a
  where a.organisation_id = p_organisation_id and a.document_version = p_version;
  if v_row.id is not null then
    v_already := true;
  else
    insert into public.dpa_acceptances (organisation_id, document_version, accepted_by)
    values (p_organisation_id, p_version, v_uid)
    returning * into v_row;
  end if;
  return jsonb_build_object(
    'id', v_row.id,
    'version', v_row.document_version,
    'accepted_at', v_row.accepted_at,
    'already', v_already
  );
end;
$$;

revoke all on function private.accept_customer_dpa(uuid, text) from public, anon;
grant execute on function private.accept_customer_dpa(uuid, text) to authenticated;

create function public.accept_customer_dpa(p_organisation_id uuid, p_version text)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.accept_customer_dpa(p_organisation_id, p_version)
$$;

revoke all on function public.accept_customer_dpa(uuid, text) from public, anon;
grant execute on function public.accept_customer_dpa(uuid, text) to authenticated;
