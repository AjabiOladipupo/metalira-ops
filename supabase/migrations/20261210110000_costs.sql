-- Slice 7.1: costs (docs/PHASE_7.md "7.1 Costs" and "What 7.1 built"; CLAUDE.md rules 1, 2, 4
-- and 9). Every function here is new; no migration in production is edited.
--
-- 1. cost_categories: what a cost is for, direct (charged to a site, contract, client or worker)
--    or overhead. Suggested names per sector (the company's industry) are added on request by
--    seed_cost_categories; a company adds its own with save_cost_category, renames them and
--    archives them (never deletes). A category's kind changes only while no entry uses it.
-- 2. cost_evidence_files: a receipt or invoice in the private `cost-evidence` bucket, recorded by
--    the server after its magic-byte check (record_cost_entry_with_evidence, the secret key only,
--    naming the person it verified), together with its entry in one transaction. Insert-only.
--    No storage policy: the server signs a 60-second link after reading the row under the
--    person's own RLS and writing the audit row.
-- 3. cost_entries: insert-only. Integer kobo and a currency (rule 1). A schedule: one_off (the
--    whole amount in the date's month), recurring_monthly (the amount every month from the date's
--    month to an optional end month) or spread (the amount shared over 1 to 60 months from the
--    date's month, largest remainder, worked out on read in src/lib/revenue/costs.ts). Exactly one
--    tag: a site, contract, client or worker of the company, or overhead (no id). Rebillable never
--    on overhead. A reversal is a new row (reverses_id, a reason, the amount negated, every other
--    field copied), so every month nets to zero; an entry is reversed at most once and a reversal
--    is never reversed.
--
-- Writers: owner, super admin, Finance and the operations manager, with Costs shown (owner
-- question 1, default: no approval step; every entry audited and reversible). Readers: the same
-- plus admin. Written only by the definer functions below (each checks the role and the area), so
-- no CR.4 write guard; reads are hidden from a role that hides Costs.
--
-- A new CR.4 area `costs` (the Costs page; each sidebar item is its own area): private.app_areas()
-- gains it after `revenue`, and custom roles that show Revenue are backfilled to show Costs too
-- (one audit row per company, as CR.4's backfill); other custom roles keep it hidden until an
-- owner ticks it.
--
-- Refusals (SQLSTATE), mapped in src/server/revenue/costs.ts:
--   MLCS1 an entry or evidence file is kept as written   MLCS2 the category (missing, archived,
--   name taken, kind of a used one)   MLCS3 the tag   MLCS4 the date or schedule
--   MLCS5 already reversed   MLCS6 a reversal is never reversed   MLCS7 the evidence file
--   MLCS8 rebillable overhead   MLCS9 20 evidence uploads started a person a day
--   MLCSA the category's kind doesn't fit the tag (overhead only on overhead, direct never)
--   42501 the wrong role; MLAR1 Costs hidden; 22023 an invalid amount or text

-- ---------------------------------------------------------------------------------------------
-- 0. The `costs` area
-- ---------------------------------------------------------------------------------------------

create or replace function private.app_areas()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'roster', 'attendance', 'timesheets', 'people', 'team', 'leave', 'payroll', 'clients',
    'projects', 'unbilled', 'invoices', 'collections', 'revenue', 'costs', 'settings'
  ]
$$;

alter table public.custom_roles disable trigger custom_roles_audit;
with changed as (
  update public.custom_roles r
  set areas = (
    select array_agg(a.area order by a.ord)
    from unnest(private.app_areas()) with ordinality as a(area, ord)
    where a.area = any (r.areas) or a.area = 'costs'
  )
  where 'revenue' = any (r.areas) and not ('costs' = any (r.areas))
  returning r.organisation_id, r.id
)
insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after,
  reason)
select c.organisation_id, null, 'custom_roles.areas_backfilled', 'custom_roles', null,
  null,
  jsonb_build_object('role_ids', jsonb_agg(c.id order by c.id), 'added', '["costs"]'::jsonb),
  'Roles that show Revenue show the new Costs page too (slice 7.1)'
from changed c
group by c.organisation_id;
alter table public.custom_roles enable trigger custom_roles_audit;

-- ---------------------------------------------------------------------------------------------
-- 1. cost_categories
-- ---------------------------------------------------------------------------------------------

create table public.cost_categories (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null
    constraint cost_categories_name_text check (
      name = btrim(name)
      and char_length(name) between 2 and 80
      and name !~ '[\x01-\x1f\x7f-\x9f<>]'
      and name !~* '(://|www\.)'
    ),
  kind text not null
    constraint cost_categories_kind_value check (kind in ('direct', 'overhead')),
  -- The preset list it came from ('common' or the company's industry); null when the company
  -- added it.
  sector text
    constraint cost_categories_sector_value check (
      sector is null
      or sector in ('common', 'security_facility', 'cleaning', 'staffing', 'field_sales', 'logistics')
    ),
  status text not null default 'active'
    constraint cost_categories_status_value check (status in ('active', 'archived')),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cost_categories_organisation_id_id_key unique (organisation_id, id)
);

create unique index cost_categories_name_key
  on public.cost_categories (organisation_id, lower(name));

comment on table public.cost_categories is
  'Cost categories (slice 7.1): direct or overhead. Suggested per sector on request, or added by the company; renamed or archived, never deleted. Written only through save_cost_category and seed_cost_categories.';

create function private.cost_categories_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'A cost category is archived, never deleted.' using errcode = 'MLCS2';
end;
$$;

revoke all on function private.cost_categories_guard() from public, anon, authenticated;

create trigger cost_categories_guard before delete on public.cost_categories
  for each row execute function private.cost_categories_guard();
create trigger cost_categories_no_truncate before truncate on public.cost_categories
  for each statement execute function private.cost_categories_guard();
alter table public.cost_categories enable always trigger cost_categories_guard;
alter table public.cost_categories enable always trigger cost_categories_no_truncate;

create trigger cost_categories_audit after insert or update on public.cost_categories
  for each row execute function private.audit_row_change();

alter table public.cost_categories enable row level security;

create policy cost_categories_select on public.cost_categories for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager'])
  ));

revoke all on table public.cost_categories from anon, authenticated, service_role;
grant select on table public.cost_categories to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. cost_evidence_files and the bucket
-- ---------------------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'cost-evidence',
  'cost-evidence',
  false,
  10485760,
  array['application/pdf', 'image/png', 'image/jpeg']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create table public.cost_evidence_files (
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  file_name text not null
    constraint cost_evidence_files_file_name_text check (
      file_name = btrim(file_name)
      and char_length(file_name) between 1 and 120
      and file_name !~ '[\x01-\x1f\x7f-\x9f<>"\\/:*?|]'
      and file_name !~ '^\.'
    ),
  file_ext text not null
    constraint cost_evidence_files_file_ext_value check (file_ext in ('pdf', 'png', 'jpg')),
  mime_type text not null
    constraint cost_evidence_files_mime_type_value check (
      (file_ext = 'pdf' and mime_type = 'application/pdf')
      or (file_ext = 'png' and mime_type = 'image/png')
      or (file_ext = 'jpg' and mime_type = 'image/jpeg')
    ),
  storage_path text not null
    constraint cost_evidence_files_storage_path_key unique,
  size_bytes bigint not null
    constraint cost_evidence_files_size_range check (size_bytes between 1 and 10485760),
  sha256 text not null
    constraint cost_evidence_files_sha256_format check (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by uuid not null,
  created_at timestamptz not null default now(),
  constraint cost_evidence_files_organisation_id_id_key unique (organisation_id, id),
  constraint cost_evidence_files_storage_path_shape check (
    storage_path = organisation_id::text || '/' || id::text || '.' || file_ext
  )
);

create index cost_evidence_files_uploader_idx
  on public.cost_evidence_files (uploaded_by, created_at);

comment on table public.cost_evidence_files is
  'Receipts and invoices behind costs in the private cost-evidence bucket (slice 7.1), recorded by the server after its magic-byte check, with their entry. Insert-only. Opened by 60-second signed URLs.';

-- ---------------------------------------------------------------------------------------------
-- 3. cost_entries
-- ---------------------------------------------------------------------------------------------

create table public.cost_entries (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  category_id uuid not null,
  -- Kobo: the whole one-off cost, the cost each month of a recurring one, or the total a spread
  -- shares. Negative only on a reversal.
  amount_kobo bigint not null,
  currency text not null default 'NGN'
    constraint cost_entries_currency_value check (currency = 'NGN'),
  entry_date date not null,
  schedule text not null
    constraint cost_entries_schedule_value check (
      schedule in ('one_off', 'recurring_monthly', 'spread')
    ),
  -- The first month it counts in: always the entry date's month.
  start_month date not null,
  -- recurring_monthly only: the last month it counts in, or null while it runs on.
  end_month date,
  -- spread only: how many months share it, 1 to 60.
  spread_months integer,
  tag_kind text not null
    constraint cost_entries_tag_kind_value check (
      tag_kind in ('site', 'contract', 'client', 'worker', 'overhead')
    ),
  site_id uuid,
  contract_id uuid,
  client_id uuid,
  worker_id uuid,
  rebillable boolean not null default false,
  description text not null
    constraint cost_entries_description_text check (
      description = btrim(description)
      and char_length(description) between 3 and 200
      and description !~ '[\x01-\x1f\x7f-\x9f<>]'
      and description !~* '(://|www\.)'
    ),
  evidence_file_id uuid
    constraint cost_entries_evidence_file_id_key unique,
  reverses_id uuid
    constraint cost_entries_reverses_id_key unique,
  reason text
    constraint cost_entries_reason_text check (
      reason is null
      or (
        reason = btrim(reason)
        and char_length(reason) between 3 and 500
        and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
        and reason !~* '(://|www\.)'
      )
    ),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint cost_entries_organisation_id_id_key unique (organisation_id, id),
  constraint cost_entries_category_fkey foreign key (organisation_id, category_id)
    references public.cost_categories (organisation_id, id),
  constraint cost_entries_client_fkey foreign key (organisation_id, client_id)
    references public.clients (organisation_id, id),
  constraint cost_entries_contract_fkey foreign key (organisation_id, contract_id)
    references public.contracts (organisation_id, id),
  constraint cost_entries_evidence_fkey foreign key (organisation_id, evidence_file_id)
    references public.cost_evidence_files (organisation_id, id),
  constraint cost_entries_reverses_fkey foreign key (organisation_id, reverses_id)
    references public.cost_entries (organisation_id, id),
  constraint cost_entries_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id),
  constraint cost_entries_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint cost_entries_amount_sign check (
    (reverses_id is null and amount_kobo between 1 and 1000000000000 and reason is null)
    or (reverses_id is not null and amount_kobo between -1000000000000 and -1
      and reason is not null and evidence_file_id is null)
  ),
  constraint cost_entries_schedule_shape check (
    start_month = entry_date - (extract(day from entry_date)::integer - 1)
    and (
      (schedule = 'one_off' and end_month is null and spread_months is null)
      or (schedule = 'recurring_monthly' and spread_months is null
        and (end_month is null
          or (extract(day from end_month) = 1 and end_month >= start_month)))
      or (schedule = 'spread' and end_month is null and spread_months between 1 and 60)
    )
  ),
  constraint cost_entries_tag_shape check (
    (tag_kind = 'site' and site_id is not null
      and num_nonnulls(contract_id, client_id, worker_id) = 0)
    or (tag_kind = 'contract' and contract_id is not null
      and num_nonnulls(site_id, client_id, worker_id) = 0)
    or (tag_kind = 'client' and client_id is not null
      and num_nonnulls(site_id, contract_id, worker_id) = 0)
    or (tag_kind = 'worker' and worker_id is not null
      and num_nonnulls(site_id, contract_id, client_id) = 0)
    or (tag_kind = 'overhead' and num_nonnulls(site_id, contract_id, client_id, worker_id) = 0)
  ),
  constraint cost_entries_rebillable_tag check (not (rebillable and tag_kind = 'overhead'))
);

create index cost_entries_org_month_idx on public.cost_entries (organisation_id, start_month);
create index cost_entries_category_idx on public.cost_entries (organisation_id, category_id);

comment on table public.cost_entries is
  'Costs (slice 7.1): insert-only, integer kobo. One-off, recurring monthly (start to optional end) or spread over 1 to 60 months; monthly amounts are worked out on read (largest remainder for spreads). Exactly one tag: site, contract, client, worker or overhead. A reversal is a new row with the amount negated and a reason; at most one per entry, never reversed itself.';

-- Audit rows for inserts into the cost tables: the signed-in caller, or, on the server's
-- secret-key evidence path, the person it verified (metalira.audit_actor, as punches do).
create function private.cost_audit_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    new.organisation_id,
    coalesce(auth.uid(), nullif(current_setting('metalira.audit_actor', true), '')::uuid),
    tg_table_name || '.insert',
    tg_table_name,
    new.id,
    null,
    private.audit_redact(to_jsonb(new))
  );
  return null;
end;
$$;

revoke all on function private.cost_audit_insert() from public, anon, authenticated;

-- Entries and evidence files are never edited or deleted, by anyone (rule 4).
create function private.cost_entries_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'A cost is kept as written. Reverse it with a reason instead.' using errcode = 'MLCS1';
end;
$$;

revoke all on function private.cost_entries_guard() from public, anon, authenticated;

create trigger cost_entries_guard before update or delete on public.cost_entries
  for each row execute function private.cost_entries_guard();
create trigger cost_entries_no_truncate before truncate on public.cost_entries
  for each statement execute function private.cost_entries_guard();
alter table public.cost_entries enable always trigger cost_entries_guard;
alter table public.cost_entries enable always trigger cost_entries_no_truncate;
create trigger cost_entries_audit after insert on public.cost_entries
  for each row execute function private.cost_audit_insert();

create trigger cost_evidence_files_guard before update or delete on public.cost_evidence_files
  for each row execute function private.cost_entries_guard();
create trigger cost_evidence_files_no_truncate before truncate on public.cost_evidence_files
  for each statement execute function private.cost_entries_guard();
alter table public.cost_evidence_files enable always trigger cost_evidence_files_guard;
alter table public.cost_evidence_files enable always trigger cost_evidence_files_no_truncate;
create trigger cost_evidence_files_audit after insert on public.cost_evidence_files
  for each row execute function private.cost_audit_insert();

-- Started uploads (security review M1, as L2.16's): every signed upload link the server hands out
-- is a row here first, so the daily cap counts what was started, not only what was recorded, and
-- only the person who started an upload can record (or have refused and deleted) it (L1).
-- Insert-only, except the secret-key sweep removing rows more than a day old.
create table public.cost_evidence_uploads (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  uploaded_by uuid not null,
  file_ext text not null
    constraint cost_evidence_uploads_file_ext_value check (file_ext in ('pdf', 'png', 'jpg')),
  storage_path text not null
    constraint cost_evidence_uploads_storage_path_key unique,
  created_at timestamptz not null default now(),
  constraint cost_evidence_uploads_storage_path_shape check (
    storage_path = organisation_id::text || '/' || id::text || '.' || file_ext
  )
);

create index cost_evidence_uploads_uploader_idx
  on public.cost_evidence_uploads (uploaded_by, created_at);

comment on table public.cost_evidence_uploads is
  'Cost evidence uploads started (slice 7.1, security review M1): one row per signed upload link, counted for the 20-a-day cap and checked so only the person who started an upload records it. Insert-only; the secret-key sweep removes rows over a day old.';

create function private.cost_evidence_uploads_guard()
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
  raise exception 'A started upload is kept as written.' using errcode = 'MLCS1';
end;
$$;

revoke all on function private.cost_evidence_uploads_guard() from public, anon, authenticated;

create trigger cost_evidence_uploads_guard before update or delete on public.cost_evidence_uploads
  for each row execute function private.cost_evidence_uploads_guard();
create trigger cost_evidence_uploads_no_truncate before truncate on public.cost_evidence_uploads
  for each statement execute function private.cost_entries_guard();
alter table public.cost_evidence_uploads enable always trigger cost_evidence_uploads_guard;
alter table public.cost_evidence_uploads enable always trigger cost_evidence_uploads_no_truncate;
create trigger cost_evidence_uploads_audit after insert on public.cost_evidence_uploads
  for each row execute function private.cost_audit_insert();

alter table public.cost_evidence_uploads enable row level security;

-- A person reads only the uploads they started.
create policy cost_evidence_uploads_select on public.cost_evidence_uploads for select
  to authenticated
  using (
    uploaded_by = (select auth.uid())
    and organisation_id in (
      select private.role_org_ids(array['owner', 'finance', 'ops_manager'])
    )
  );

revoke all on table public.cost_evidence_uploads from anon, authenticated, service_role;
grant select on table public.cost_evidence_uploads to authenticated, service_role;

alter table public.cost_entries enable row level security;
alter table public.cost_evidence_files enable row level security;

create policy cost_entries_select on public.cost_entries for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager'])
  ));
create policy cost_evidence_files_select on public.cost_evidence_files for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager'])
  ));

revoke all on table public.cost_entries from anon, authenticated, service_role;
revoke all on table public.cost_evidence_files from anon, authenticated, service_role;
grant select on table public.cost_entries to authenticated, service_role;
grant select on table public.cost_evidence_files to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. Areas (CR.4): Costs. Written only by the definers below (each checks the area), so no
--    write guard; a role hiding Costs reads none of it.
-- ---------------------------------------------------------------------------------------------

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('cost_categories', '{costs}', null, null, false, null),
  ('cost_entries', '{costs}', null, null, false, null),
  ('cost_evidence_files', '{costs}', null, null, false, null),
  ('cost_evidence_uploads', '{costs}', null, null, false, null);

create policy cost_categories_area on public.cost_categories as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['costs'])));
create policy cost_entries_area on public.cost_entries as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['costs'])));
create policy cost_evidence_files_area on public.cost_evidence_files as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['costs'])));
create policy cost_evidence_uploads_area on public.cost_evidence_uploads as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['costs'])));

-- ---------------------------------------------------------------------------------------------
-- 5. Helpers
-- ---------------------------------------------------------------------------------------------

-- Who logs and reverses costs and keeps the categories (owner question 1, default).
create function private.cost_writer_packs()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['owner', 'super_admin', 'finance', 'ops_manager']
$$;

revoke all on function private.cost_writer_packs() from public, anon;
grant execute on function private.cost_writer_packs() to authenticated, service_role;

-- Refuses an actor who isn't a cost writer of the company (42501) or whose role hides Revenue
-- (MLAR1, Costs). Takes the actor, so the secret-key path checks the person the server verified.
create function private.assert_cost_writer(p_organisation_id uuid, p_actor uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_actor is null or p_organisation_id is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_actor
      and m.packs::text[] && private.cost_writer_packs()
  ) then
    raise exception 'Your role can''t log or change costs.' using errcode = '42501';
  end if;
  if private.member_area_hidden(p_organisation_id, p_actor, 'costs') then
    raise exception 'This part of the app is hidden for your role (costs). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
end;
$$;

revoke all on function private.assert_cost_writer(uuid, uuid) from public, anon, authenticated;

-- Plain text between p_min and p_max characters (spaces collapsed): no control characters, no
-- < or >, no web addresses, no personal numbers (rule 9).
create function private.cost_plain_text(p_text text, p_min integer, p_max integer, p_message text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text := nullif(btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g')), '');
begin
  if v_text is null or char_length(v_text) < p_min or char_length(v_text) > p_max
    or v_text ~ '[\x01-\x1f\x7f-\x9f<>]' or v_text ~* '(://|www\.)'
    or private.has_personal_number(v_text) then
    raise exception '%', p_message using errcode = '22023';
  end if;
  return v_text;
end;
$$;

revoke all on function private.cost_plain_text(text, integer, integer, text) from public, anon, authenticated;

-- Writes one cost entry for p_actor (checked here). The evidence file, if any, must be the
-- actor's own upload in this company in the last 2 hours and not on another entry.
create function private.cost_entry_write(
  p_actor uuid,
  p_organisation_id uuid,
  p_category_id uuid,
  p_amount_kobo text,
  p_entry_date date,
  p_schedule text,
  p_end_month date,
  p_spread_months integer,
  p_tag_kind text,
  p_tag_id uuid,
  p_rebillable boolean,
  p_description text,
  p_evidence_file_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_amount bigint;
  v_description text;
  v_start date;
  v_today date;
  v_category public.cost_categories%rowtype;
  v_id uuid;
begin
  perform private.assert_cost_writer(p_organisation_id, p_actor);

  if p_amount_kobo is null or p_amount_kobo !~ '^[0-9]{1,13}$' then
    raise exception 'Enter an amount above ₦0.' using errcode = '22023';
  end if;
  v_amount := p_amount_kobo::bigint;
  if v_amount < 1 or v_amount > 1000000000000 then
    raise exception 'Enter an amount above ₦0 and up to ₦10,000,000,000.' using errcode = '22023';
  end if;
  v_description := private.cost_plain_text(p_description, 3, 200,
    'Describe the cost in 3 to 200 characters of plain text, without web addresses or personal numbers.');

  select c.* into v_category
  from public.cost_categories c
  where c.organisation_id = p_organisation_id and c.id = p_category_id;
  if v_category.id is null or v_category.status <> 'active' then
    raise exception 'Choose a category in use.' using errcode = 'MLCS2';
  end if;

  v_today := private.org_today(p_organisation_id);
  if p_entry_date is null or p_entry_date < date '2000-01-01' or p_entry_date > v_today + 366 then
    raise exception 'Use a date from 2000 to a year from today.' using errcode = 'MLCS4';
  end if;
  v_start := p_entry_date - (extract(day from p_entry_date)::integer - 1);
  if p_schedule = 'one_off' then
    if p_end_month is not null or p_spread_months is not null then
      raise exception 'A one-off cost has no end month or spread.' using errcode = 'MLCS4';
    end if;
  elsif p_schedule = 'recurring_monthly' then
    if p_spread_months is not null
      or (p_end_month is not null
        and (extract(day from p_end_month) <> 1 or p_end_month < v_start
          or p_end_month > date '2100-12-01')) then
      raise exception 'The end month must be on or after the first month.' using errcode = 'MLCS4';
    end if;
  elsif p_schedule = 'spread' then
    if p_end_month is not null or p_spread_months is null or p_spread_months not between 1 and 60 then
      raise exception 'Spread a cost over 1 to 60 months.' using errcode = 'MLCS4';
    end if;
  else
    raise exception 'Choose one-off, monthly or spread.' using errcode = 'MLCS4';
  end if;

  if p_tag_kind is null or p_tag_kind not in ('site', 'contract', 'client', 'worker', 'overhead')
    or (p_tag_kind = 'overhead') <> (p_tag_id is null) then
    raise exception 'Tag the cost to one site, contract, client or person, or to overhead.'
      using errcode = 'MLCS3';
  end if;
  if (p_tag_kind = 'site' and not exists (
        select 1 from public.sites s where s.organisation_id = p_organisation_id and s.id = p_tag_id))
    or (p_tag_kind = 'contract' and not exists (
        select 1 from public.contracts c
        where c.organisation_id = p_organisation_id and c.id = p_tag_id))
    or (p_tag_kind = 'client' and not exists (
        select 1 from public.clients c
        where c.organisation_id = p_organisation_id and c.id = p_tag_id))
    or (p_tag_kind = 'worker' and not exists (
        select 1 from public.workers w
        where w.organisation_id = p_organisation_id and w.id = p_tag_id)) then
    raise exception 'That % wasn''t found in your company.', replace(p_tag_kind, 'worker', 'person')
      using errcode = 'MLCS3';
  end if;
  if (v_category.kind = 'overhead') <> (p_tag_kind = 'overhead') then
    raise exception '%', case when v_category.kind = 'overhead'
      then 'An overhead category goes on overhead only. Choose a direct category to tag a site, contract, client or person.'
      else 'A direct category is tagged to a site, contract, client or person. Choose an overhead category for overhead.'
      end
      using errcode = 'MLCSA';
  end if;
  if coalesce(p_rebillable, false) and p_tag_kind = 'overhead' then
    raise exception 'An overhead cost can''t be rebilled. Tag it to a site, contract, client or person.'
      using errcode = 'MLCS8';
  end if;

  if p_evidence_file_id is not null and not exists (
    select 1 from public.cost_evidence_files f
    where f.organisation_id = p_organisation_id
      and f.id = p_evidence_file_id
      and f.uploaded_by = p_actor
      and f.created_at > now() - interval '2 hours'
      and not exists (
        select 1 from public.cost_entries e where e.evidence_file_id = f.id
      )
  ) then
    raise exception 'That file can''t be used. Choose it again.' using errcode = 'MLCS7';
  end if;

  insert into public.cost_entries (
    organisation_id, category_id, amount_kobo, entry_date, schedule, start_month, end_month,
    spread_months, tag_kind, site_id, contract_id, client_id, worker_id, rebillable, description,
    evidence_file_id, created_by
  ) values (
    p_organisation_id, p_category_id, v_amount, p_entry_date, p_schedule, v_start,
    case when p_schedule = 'recurring_monthly' then p_end_month end,
    case when p_schedule = 'spread' then p_spread_months end,
    p_tag_kind,
    case when p_tag_kind = 'site' then p_tag_id end,
    case when p_tag_kind = 'contract' then p_tag_id end,
    case when p_tag_kind = 'client' then p_tag_id end,
    case when p_tag_kind = 'worker' then p_tag_id end,
    coalesce(p_rebillable, false), v_description, p_evidence_file_id, p_actor
  )
  returning id into v_id;
  return jsonb_build_object('id', v_id);
end;
$$;

revoke all on function private.cost_entry_write(uuid, uuid, uuid, text, date, text, date, integer, text, uuid, boolean, text, uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. log_cost_entry (as the person) and record_cost_entry_with_evidence (the secret key)
-- ---------------------------------------------------------------------------------------------

create function private.log_cost_entry(
  p_organisation_id uuid,
  p_category_id uuid,
  p_amount_kobo text,
  p_entry_date date,
  p_schedule text,
  p_tag_kind text,
  p_description text,
  p_end_month date default null,
  p_spread_months integer default null,
  p_tag_id uuid default null,
  p_rebillable boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  return private.cost_entry_write(
    private.session_uid(), p_organisation_id, p_category_id, p_amount_kobo, p_entry_date,
    p_schedule, p_end_month, p_spread_months, p_tag_kind, p_tag_id, p_rebillable, p_description,
    null
  );
end;
$$;

revoke all on function private.log_cost_entry(uuid, uuid, text, date, text, text, text, date, integer, uuid, boolean)
  from public, anon;
grant execute on function private.log_cost_entry(uuid, uuid, text, date, text, text, text, date, integer, uuid, boolean)
  to authenticated;

create function public.log_cost_entry(
  p_organisation_id uuid,
  p_category_id uuid,
  p_amount_kobo text,
  p_entry_date date,
  p_schedule text,
  p_tag_kind text,
  p_description text,
  p_end_month date default null,
  p_spread_months integer default null,
  p_tag_id uuid default null,
  p_rebillable boolean default false
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.log_cost_entry(p_organisation_id, p_category_id, p_amount_kobo, p_entry_date,
    p_schedule, p_tag_kind, p_description, p_end_month, p_spread_months, p_tag_id, p_rebillable)
$$;

revoke all on function public.log_cost_entry(uuid, uuid, text, date, text, text, text, date, integer, uuid, boolean)
  from public, anon;
grant execute on function public.log_cost_entry(uuid, uuid, text, date, text, text, text, date, integer, uuid, boolean)
  to authenticated;

-- The server read the object back from the bucket, checked its type from its magic bytes and its
-- size and worked out its sha256; here the file and its entry are recorded together for the
-- person it verified (all or nothing). The object must be at the file's own path, fresh, with that
-- size and type, and the upload one this person started (cost_evidence_uploads).
create function private.record_cost_entry_with_evidence(
  p_actor uuid,
  p_organisation_id uuid,
  p_category_id uuid,
  p_amount_kobo text,
  p_entry_date date,
  p_schedule text,
  p_tag_kind text,
  p_description text,
  p_file_id uuid,
  p_file_ext text,
  p_file_name text,
  p_size_bytes bigint,
  p_sha256 text,
  p_end_month date default null,
  p_spread_months integer default null,
  p_tag_id uuid default null,
  p_rebillable boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_path text;
  v_mime text;
  v_size bigint;
  v_type text;
  v_uploaded_at timestamptz;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server records cost evidence.' using errcode = '42501';
  end if;
  perform private.assert_cost_writer(p_organisation_id, p_actor);
  if p_file_id is null then
    raise exception 'Choose the file again.' using errcode = 'MLCS7';
  end if;

  -- Only an upload this person started here, in the last 90 minutes (L1; the cap is on starts).
  if not exists (
    select 1 from public.cost_evidence_uploads u
    where u.id = p_file_id
      and u.organisation_id = p_organisation_id
      and u.uploaded_by = p_actor
      and u.file_ext = p_file_ext
      and u.created_at > now() - interval '90 minutes'
  ) then
    raise exception 'Choose the file again.' using errcode = 'MLCS7';
  end if;

  v_mime := case p_file_ext
    when 'pdf' then 'application/pdf'
    when 'png' then 'image/png'
    when 'jpg' then 'image/jpeg'
  end;
  if v_mime is null then
    raise exception 'Upload a PDF, PNG or JPEG.' using errcode = 'MLCS7';
  end if;
  v_path := p_organisation_id::text || '/' || p_file_id::text || '.' || p_file_ext;

  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype', o.created_at
  into v_size, v_type, v_uploaded_at
  from storage.objects o
  where o.bucket_id = 'cost-evidence' and o.name = v_path;
  if not found then
    raise exception 'The file didn''t arrive. Choose it again.' using errcode = 'MLCS7';
  end if;
  if v_uploaded_at is null or v_uploaded_at <= now() - interval '90 minutes' then
    raise exception 'That upload is too old. Choose it again.' using errcode = 'MLCS7';
  end if;
  if v_size is distinct from p_size_bytes or v_type is distinct from v_mime then
    raise exception 'The upload doesn''t match the file chosen. Choose it again.'
      using errcode = 'MLCS7';
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  -- The audit rows name the person the server verified (L2).
  perform set_config('metalira.audit_actor', p_actor::text, true);
  insert into public.cost_evidence_files (
    id, organisation_id, file_name, file_ext, mime_type, storage_path, size_bytes, sha256,
    uploaded_by
  ) values (
    p_file_id, p_organisation_id, p_file_name, p_file_ext, v_mime, v_path, p_size_bytes, p_sha256,
    p_actor
  );
  return private.cost_entry_write(
    p_actor, p_organisation_id, p_category_id, p_amount_kobo, p_entry_date, p_schedule,
    p_end_month, p_spread_months, p_tag_kind, p_tag_id, p_rebillable, p_description, p_file_id
  );
end;
$$;

revoke all on function private.record_cost_entry_with_evidence(uuid, uuid, uuid, text, date, text, text, text, uuid, text, text, bigint, text, date, integer, uuid, boolean)
  from public, anon, authenticated;
grant execute on function private.record_cost_entry_with_evidence(uuid, uuid, uuid, text, date, text, text, text, uuid, text, text, bigint, text, date, integer, uuid, boolean)
  to service_role;

create function public.record_cost_entry_with_evidence(
  p_actor uuid,
  p_organisation_id uuid,
  p_category_id uuid,
  p_amount_kobo text,
  p_entry_date date,
  p_schedule text,
  p_tag_kind text,
  p_description text,
  p_file_id uuid,
  p_file_ext text,
  p_file_name text,
  p_size_bytes bigint,
  p_sha256 text,
  p_end_month date default null,
  p_spread_months integer default null,
  p_tag_id uuid default null,
  p_rebillable boolean default false
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_cost_entry_with_evidence(p_actor, p_organisation_id, p_category_id,
    p_amount_kobo, p_entry_date, p_schedule, p_tag_kind, p_description, p_file_id, p_file_ext,
    p_file_name, p_size_bytes, p_sha256, p_end_month, p_spread_months, p_tag_id, p_rebillable)
$$;

revoke all on function public.record_cost_entry_with_evidence(uuid, uuid, uuid, text, date, text, text, text, uuid, text, text, bigint, text, date, integer, uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.record_cost_entry_with_evidence(uuid, uuid, uuid, text, date, text, text, text, uuid, text, text, bigint, text, date, integer, uuid, boolean)
  to service_role;

-- ---------------------------------------------------------------------------------------------
-- 6b. Starting an evidence upload (as the person) and the sweep (the secret key)
-- ---------------------------------------------------------------------------------------------

-- Records an upload the person is about to make and returns its id and path; the server then
-- signs an upload link for that path only. At most 20 started a person in 24 hours (MLCS9).
create function private.start_cost_evidence_upload(p_organisation_id uuid, p_file_ext text)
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
  perform private.assert_cost_writer(p_organisation_id, v_actor);
  if p_file_ext is null or p_file_ext not in ('pdf', 'png', 'jpg') then
    raise exception 'Upload a PDF, PNG or JPEG.' using errcode = 'MLCS7';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('cost_evidence:' || v_actor::text, 0));
  if (
    select count(*) from public.cost_evidence_uploads u
    where u.uploaded_by = v_actor and u.created_at > now() - interval '24 hours'
  ) >= 20 then
    raise exception 'That''s 20 cost files today. Try again tomorrow.' using errcode = 'MLCS9';
  end if;
  v_path := p_organisation_id::text || '/' || v_id::text || '.' || p_file_ext;
  insert into public.cost_evidence_uploads (id, organisation_id, uploaded_by, file_ext, storage_path)
  values (v_id, p_organisation_id, v_actor, p_file_ext, v_path);
  return jsonb_build_object('id', v_id, 'path', v_path);
end;
$$;

revoke all on function private.start_cost_evidence_upload(uuid, text) from public, anon, authenticated;
grant execute on function private.start_cost_evidence_upload(uuid, text) to authenticated;

create function public.start_cost_evidence_upload(p_organisation_id uuid, p_file_ext text)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.start_cost_evidence_upload(p_organisation_id, p_file_ext)
$$;

revoke all on function public.start_cost_evidence_upload(uuid, text) from public, anon;
grant execute on function public.start_cost_evidence_upload(uuid, text) to authenticated;

-- Uploads that never became a file (security review M1): objects in `cost-evidence` at least
-- p_older_than_minutes old (a day by default) that no cost_evidence_files row names. The secret
-- key only; src/server/revenue/cost-sweep.ts deletes them through the Storage API from the daily
-- /api/cron/contract-documents job, as L2.16's certificate sweep does.
create function private.orphan_cost_evidence_objects(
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
    raise exception 'Only the server sweeps cost uploads.' using errcode = '42501';
  end if;
  if p_older_than_minutes is null or p_older_than_minutes < 120
    or p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'Sweep uploads at least 2 hours old, up to 1000 at a time.' using errcode = '22023';
  end if;
  return query
    select o.name
    from storage.objects o
    where o.bucket_id = 'cost-evidence'
      and o.created_at < now() - make_interval(mins => p_older_than_minutes)
      and not exists (
        select 1 from public.cost_evidence_files f where f.storage_path = o.name
      )
    order by o.created_at
    limit p_limit;
end;
$$;

revoke all on function private.orphan_cost_evidence_objects(integer, integer) from public, anon, authenticated;
grant execute on function private.orphan_cost_evidence_objects(integer, integer) to service_role;

create function public.orphan_cost_evidence_objects(
  p_older_than_minutes integer default 1440,
  p_limit integer default 500
)
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select private.orphan_cost_evidence_objects(p_older_than_minutes, p_limit)
$$;

revoke all on function public.orphan_cost_evidence_objects(integer, integer) from public, anon, authenticated;
grant execute on function public.orphan_cost_evidence_objects(integer, integer) to service_role;

-- Forgets started uploads more than a day old (they no longer count for the cap and can no longer
-- be recorded). The secret key only; returns how many went.
create function private.prune_cost_evidence_uploads(p_older_than_minutes integer default 1500)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server sweeps cost uploads.' using errcode = '42501';
  end if;
  if p_older_than_minutes is null or p_older_than_minutes < 1441 then
    raise exception 'Forget uploads more than a day old only.' using errcode = '22023';
  end if;
  delete from public.cost_evidence_uploads u
  where u.created_at < now() - make_interval(mins => p_older_than_minutes);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function private.prune_cost_evidence_uploads(integer) from public, anon, authenticated;
grant execute on function private.prune_cost_evidence_uploads(integer) to service_role;

create function public.prune_cost_evidence_uploads(p_older_than_minutes integer default 1500)
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.prune_cost_evidence_uploads(p_older_than_minutes)
$$;

revoke all on function public.prune_cost_evidence_uploads(integer) from public, anon, authenticated;
grant execute on function public.prune_cost_evidence_uploads(integer) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 7. reverse_cost_entry
-- ---------------------------------------------------------------------------------------------

-- A new row: the original's fields with the amount negated and the reason; every month nets to
-- zero. At most once per entry (MLCS5), never of a reversal (MLCS6).
create function private.reverse_cost_entry(
  p_organisation_id uuid,
  p_entry_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_reason text;
  v_entry public.cost_entries%rowtype;
  v_id uuid;
begin
  perform private.assert_cost_writer(p_organisation_id, v_uid);
  v_reason := private.cost_plain_text(p_reason, 3, 500,
    'Say why in 3 to 500 characters of plain text, without web addresses or personal numbers.');
  select e.* into v_entry
  from public.cost_entries e
  where e.organisation_id = p_organisation_id and e.id = p_entry_id
  for update;
  if v_entry.id is null then
    raise exception 'That cost wasn''t found.' using errcode = 'P0002';
  end if;
  if v_entry.reverses_id is not null then
    raise exception 'A reversal is never reversed. Log the cost again instead.' using errcode = 'MLCS6';
  end if;
  if exists (select 1 from public.cost_entries r where r.reverses_id = v_entry.id) then
    raise exception 'That cost is already reversed.' using errcode = 'MLCS5';
  end if;
  insert into public.cost_entries (
    organisation_id, category_id, amount_kobo, currency, entry_date, schedule, start_month,
    end_month, spread_months, tag_kind, site_id, contract_id, client_id, worker_id, rebillable,
    description, reverses_id, reason, created_by
  ) values (
    v_entry.organisation_id, v_entry.category_id, -v_entry.amount_kobo, v_entry.currency,
    v_entry.entry_date, v_entry.schedule, v_entry.start_month, v_entry.end_month,
    v_entry.spread_months, v_entry.tag_kind, v_entry.site_id, v_entry.contract_id,
    v_entry.client_id, v_entry.worker_id, v_entry.rebillable, v_entry.description, v_entry.id,
    v_reason, v_uid
  )
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'reverses_id', v_entry.id);
end;
$$;

revoke all on function private.reverse_cost_entry(uuid, uuid, text) from public, anon;
grant execute on function private.reverse_cost_entry(uuid, uuid, text) to authenticated;

create function public.reverse_cost_entry(
  p_organisation_id uuid,
  p_entry_id uuid,
  p_reason text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.reverse_cost_entry(p_organisation_id, p_entry_id, p_reason)
$$;

revoke all on function public.reverse_cost_entry(uuid, uuid, text) from public, anon;
grant execute on function public.reverse_cost_entry(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 8. Categories: save one, add the suggested ones
-- ---------------------------------------------------------------------------------------------

-- With no p_category_id: adds a category (name and kind required). With one: renames it, changes
-- its kind (only while no entry uses it) or archives or restores it; a null leaves that part.
create function private.save_cost_category(
  p_organisation_id uuid,
  p_category_id uuid default null,
  p_name text default null,
  p_kind text default null,
  p_archived boolean default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_name text;
  v_row public.cost_categories%rowtype;
begin
  perform private.assert_cost_writer(p_organisation_id, v_uid);
  if p_name is not null then
    v_name := private.cost_plain_text(p_name, 2, 80,
      'Name the category in 2 to 80 characters of plain text.');
  end if;
  if p_kind is not null and p_kind not in ('direct', 'overhead') then
    raise exception 'Choose direct or overhead.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('cost_categories:' || p_organisation_id::text, 0));
  if v_name is not null and exists (
    select 1 from public.cost_categories c
    where c.organisation_id = p_organisation_id and lower(c.name) = lower(v_name)
      and c.id is distinct from p_category_id
  ) then
    raise exception 'A category with that name already exists.' using errcode = 'MLCS2';
  end if;

  if p_category_id is null then
    if v_name is null or p_kind is null then
      raise exception 'Name the category and choose direct or overhead.' using errcode = '22023';
    end if;
    insert into public.cost_categories (organisation_id, name, kind, created_by)
    values (p_organisation_id, v_name, p_kind, v_uid)
    returning * into v_row;
    return jsonb_build_object('id', v_row.id);
  end if;

  select c.* into v_row
  from public.cost_categories c
  where c.organisation_id = p_organisation_id and c.id = p_category_id
  for update;
  if v_row.id is null then
    raise exception 'That category wasn''t found.' using errcode = 'MLCS2';
  end if;
  if p_kind is not null and p_kind <> v_row.kind and exists (
    select 1 from public.cost_entries e
    where e.organisation_id = p_organisation_id and e.category_id = p_category_id
  ) then
    raise exception 'Costs already use this category, so its kind stays. Add a new category instead.'
      using errcode = 'MLCS2';
  end if;
  update public.cost_categories c
  set name = coalesce(v_name, c.name),
      kind = coalesce(p_kind, c.kind),
      status = case
        when p_archived is null then c.status
        when p_archived then 'archived'
        else 'active'
      end,
      updated_at = now()
  where c.id = v_row.id;
  return jsonb_build_object('id', v_row.id);
end;
$$;

revoke all on function private.save_cost_category(uuid, uuid, text, text, boolean) from public, anon;
grant execute on function private.save_cost_category(uuid, uuid, text, text, boolean) to authenticated;

create function public.save_cost_category(
  p_organisation_id uuid,
  p_category_id uuid default null,
  p_name text default null,
  p_kind text default null,
  p_archived boolean default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.save_cost_category(p_organisation_id, p_category_id, p_name, p_kind, p_archived)
$$;

revoke all on function public.save_cost_category(uuid, uuid, text, text, boolean) from public, anon;
grant execute on function public.save_cost_category(uuid, uuid, text, text, boolean) to authenticated;

-- The suggested categories: a common list plus the company's industry's (organisations.industry).
create function private.cost_category_presets(p_industry text)
returns table (sector text, name text, kind text)
language sql
immutable
set search_path = ''
as $$
  select p.sector, p.name, p.kind
  from (values
    ('common', 'Uniforms and kit', 'direct', 1),
    ('common', 'Transport to site', 'direct', 2),
    ('common', 'Subcontractors', 'direct', 3),
    ('common', 'Site equipment', 'direct', 4),
    ('common', 'Office rent', 'overhead', 5),
    ('common', 'Utilities', 'overhead', 6),
    ('common', 'Internet and phone', 'overhead', 7),
    ('common', 'Software', 'overhead', 8),
    ('common', 'Insurance', 'overhead', 9),
    ('common', 'Bank charges', 'overhead', 10),
    ('common', 'Professional fees', 'overhead', 11),
    ('common', 'Office supplies', 'overhead', 12),
    ('security_facility', 'Guard equipment', 'direct', 13),
    ('security_facility', 'Licences and permits', 'direct', 14),
    ('security_facility', 'Maintenance materials', 'direct', 15),
    ('cleaning', 'Cleaning materials', 'direct', 13),
    ('cleaning', 'Cleaning equipment', 'direct', 14),
    ('cleaning', 'Waste disposal', 'direct', 15),
    ('staffing', 'Recruitment and screening', 'direct', 13),
    ('staffing', 'Medical checks', 'direct', 14),
    ('staffing', 'Training', 'direct', 15),
    ('field_sales', 'Samples and merchandise', 'direct', 13),
    ('field_sales', 'Airtime and data for reps', 'direct', 14),
    ('field_sales', 'Field transport', 'direct', 15),
    ('logistics', 'Fuel', 'direct', 13),
    ('logistics', 'Vehicle maintenance', 'direct', 14),
    ('logistics', 'Tolls and parking', 'direct', 15)
  ) as p(sector, name, kind, ord)
  where p.sector = 'common' or p.sector = p_industry
  order by p.ord, p.sector
$$;

revoke all on function private.cost_category_presets(text) from public, anon, authenticated;

-- Adds the suggested categories the company doesn't have yet (by name, any case, archived ones
-- included). Returns how many were added.
create function private.seed_cost_categories(p_organisation_id uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_industry text;
  v_count integer;
begin
  perform private.assert_cost_writer(p_organisation_id, v_uid);
  perform pg_advisory_xact_lock(hashtextextended('cost_categories:' || p_organisation_id::text, 0));
  select o.industry into v_industry from public.organisations o where o.id = p_organisation_id;
  insert into public.cost_categories (organisation_id, name, kind, sector, created_by)
  select p_organisation_id, p.name, p.kind, p.sector, v_uid
  from private.cost_category_presets(v_industry) p
  where not exists (
    select 1 from public.cost_categories c
    where c.organisation_id = p_organisation_id and lower(c.name) = lower(p.name)
  );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function private.seed_cost_categories(uuid) from public, anon;
grant execute on function private.seed_cost_categories(uuid) to authenticated;

create function public.seed_cost_categories(p_organisation_id uuid)
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.seed_cost_categories(p_organisation_id)
$$;

revoke all on function public.seed_cost_categories(uuid) from public, anon;
grant execute on function public.seed_cost_categories(uuid) to authenticated;
