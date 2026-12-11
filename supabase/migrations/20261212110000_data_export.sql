-- Slice 9.2: data export, data requests and account closure (docs/PHASE_9.md "What 9.2 built").
--
-- 1. public.data_exports: one insert-only row per export built (who, when, which kind, which
--    worker, with or without files). Written only by private.data_export_begin, which checks the
--    role, the area, Lira, one's own record and the rate limits, so the row is also the limit's
--    count and the record of who built a worker's export (NDPA data request).
-- 2. public.worker_data_requests: a worker asks for a copy of their data from the worker app; the
--    next export HR (or an owner or super admin) builds for them answers it. Open, then fulfilled;
--    never deleted.
-- 3. public.company_closures: an owner closes the company's account after typing their password
--    (FP.3's fresh sign-in); its data is due for deletion 3 months later (owner decision 13). An
--    owner may reopen it until then. Never deleted while the company exists.
-- 4. The export's reads: the catalog of tables and columns, the Storage objects of a company
--    export, and for a worker's export their files, audit rows, punch locations and the count of
--    incident reports that name them (left out, FU.1). Each takes an export id the caller began in
--    the last 20 minutes, so a read is never wider than a begun, rate-limited, audited export.
-- 5. The closure's daily job (service role only): notices due, the deletion report and plan, and
--    private.delete_company_data, which the server calls only when the server-only flag
--    COMPANY_DELETION_ENABLED is set (off by default; waiting for the lawyer and accountant on
--    statutory retention, docs/RULES_NIGERIA.md).
--
-- Error codes: MLDX0 through Lira, MLDX1 not signed in, MLDX2 worker not found, MLDX3 one's own
-- record, MLDX4 company export limit, MLDX5 worker export limit, MLDX6 export link expired or not
-- yours, MLDR1 a request already open, MLDR2 too many requests, MLDR3 request rows are forward
-- only, MLDE1 exports are insert-only, MLCL1 owner only, MLCL2 password needed, MLCL3 already
-- closed, MLCL4 nothing to reopen, MLCL5 past the deletion date, MLCL6 closure rows forward only,
-- MLCL7 not due for deletion, MLCL8 deletion confirmation missing.

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

create table public.data_exports (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  kind text not null constraint data_exports_kind_value check (kind in ('company', 'worker')),
  worker_id uuid,
  request_id uuid,
  with_files boolean not null default true,
  built_by uuid not null,
  built_at timestamptz not null default now(),
  constraint data_exports_organisation_id_id_key unique (organisation_id, id),
  constraint data_exports_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint data_exports_kind_worker check ((kind = 'worker') = (worker_id is not null))
);

create index data_exports_org_kind_at_idx on public.data_exports (organisation_id, kind, built_at);
create index data_exports_builder_at_idx on public.data_exports (built_by, built_at);

comment on table public.data_exports is
  'Slice 9.2: each company or worker export built (who, when, which worker). Insert-only, written by private.data_export_begin; the file itself is never stored.';

create table public.worker_data_requests (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  requested_by uuid not null,
  requested_at timestamptz not null default now(),
  status text not null default 'open'
    constraint worker_data_requests_status_value check (status in ('open', 'fulfilled')),
  export_id uuid,
  fulfilled_by uuid,
  fulfilled_at timestamptz,
  constraint worker_data_requests_organisation_id_id_key unique (organisation_id, id),
  constraint worker_data_requests_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint worker_data_requests_export_fkey foreign key (organisation_id, export_id)
    references public.data_exports (organisation_id, id),
  constraint worker_data_requests_fulfilled check (
    (status = 'fulfilled')
    = (export_id is not null and fulfilled_by is not null and fulfilled_at is not null)
  )
);

create unique index worker_data_requests_one_open
  on public.worker_data_requests (organisation_id, worker_id) where status = 'open';
create index worker_data_requests_worker_at_idx
  on public.worker_data_requests (organisation_id, worker_id, requested_at);

comment on table public.worker_data_requests is
  'Slice 9.2: a worker asked for a copy of their data (NDPA). Open until an export for them is built; never deleted.';

alter table public.data_exports
  add constraint data_exports_request_fkey foreign key (organisation_id, request_id)
    references public.worker_data_requests (organisation_id, id);

create table public.company_closures (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  closed_by uuid not null,
  closed_at timestamptz not null default now(),
  closed_on date not null,
  deletion_due_on date not null,
  cancelled_by uuid,
  cancelled_at timestamptz,
  constraint company_closures_organisation_id_id_key unique (organisation_id, id),
  constraint company_closures_three_months check (
    deletion_due_on = (closed_on + interval '3 months')::date
  ),
  constraint company_closures_cancelled check ((cancelled_by is null) = (cancelled_at is null))
);

create unique index company_closures_one_active
  on public.company_closures (organisation_id) where cancelled_at is null;

comment on table public.company_closures is
  'Slice 9.2: the company account closed by an owner; data due for deletion 3 months later (owner decision 13, confirm with an adviser). Reopened by an owner before then.';

-- The daily job's own bookkeeping: one notice of each kind per closure, and each deletion.
create table private.company_closure_notices (
  closure_id uuid not null,
  kind text not null check (kind in ('closed', 'reminder_14', 'reminder_1', 'reopened')),
  sent_at timestamptz not null default now(),
  primary key (closure_id, kind)
);
revoke all on table private.company_closure_notices from public, anon, authenticated, service_role;

create table private.company_deletions (
  organisation_id uuid primary key,
  closure_id uuid not null,
  deleted_at timestamptz not null default now(),
  rows_deleted jsonb not null,
  storage_cleared_at timestamptz
);
revoke all on table private.company_deletions from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. Guards: exports insert-only; requests and closures forward only; no truncate
-- ---------------------------------------------------------------------------------------------

create function private.data_exports_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'An export record is kept as it was made.' using errcode = 'MLDE1';
end;
$$;

create function private.worker_data_requests_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A data request is kept.' using errcode = 'MLDR3';
  end if;
  if old.status <> 'open'
    or new.status <> 'fulfilled'
    or new.id is distinct from old.id
    or new.organisation_id is distinct from old.organisation_id
    or new.worker_id is distinct from old.worker_id
    or new.requested_by is distinct from old.requested_by
    or new.requested_at is distinct from old.requested_at then
    raise exception 'A data request only moves from open to fulfilled.' using errcode = 'MLDR3';
  end if;
  return new;
end;
$$;

create function private.company_closures_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A closure is kept.' using errcode = 'MLCL6';
  end if;
  if old.cancelled_at is not null
    or new.cancelled_at is null
    or new.id is distinct from old.id
    or new.organisation_id is distinct from old.organisation_id
    or new.closed_by is distinct from old.closed_by
    or new.closed_at is distinct from old.closed_at
    or new.closed_on is distinct from old.closed_on
    or new.deletion_due_on is distinct from old.deletion_due_on then
    raise exception 'A closure is only ever reopened, once.' using errcode = 'MLCL6';
  end if;
  return new;
end;
$$;

revoke all on function private.data_exports_guard() from public, anon, authenticated;
revoke all on function private.worker_data_requests_guard() from public, anon, authenticated;
revoke all on function private.company_closures_guard() from public, anon, authenticated;

create trigger data_exports_guard before update or delete on public.data_exports
  for each row execute function private.data_exports_guard();
create trigger data_exports_no_truncate before truncate on public.data_exports
  for each statement execute function private.append_only_no_truncate();
create trigger worker_data_requests_guard before update or delete on public.worker_data_requests
  for each row execute function private.worker_data_requests_guard();
create trigger worker_data_requests_no_truncate before truncate on public.worker_data_requests
  for each statement execute function private.append_only_no_truncate();
create trigger company_closures_guard before update or delete on public.company_closures
  for each row execute function private.company_closures_guard();
create trigger company_closures_no_truncate before truncate on public.company_closures
  for each statement execute function private.append_only_no_truncate();

alter table public.data_exports enable always trigger data_exports_guard;
alter table public.data_exports enable always trigger data_exports_no_truncate;
alter table public.worker_data_requests enable always trigger worker_data_requests_guard;
alter table public.worker_data_requests enable always trigger worker_data_requests_no_truncate;
alter table public.company_closures enable always trigger company_closures_guard;
alter table public.company_closures enable always trigger company_closures_no_truncate;

create trigger data_exports_audit after insert on public.data_exports
  for each row execute function private.audit_row_change();
create trigger worker_data_requests_audit after insert or update on public.worker_data_requests
  for each row execute function private.audit_row_change();
create trigger company_closures_audit after insert or update on public.company_closures
  for each row execute function private.audit_row_change();

-- ---------------------------------------------------------------------------------------------
-- 3. Row-level security. Members never write these tables: only the definers below do.
-- ---------------------------------------------------------------------------------------------

alter table public.data_exports enable row level security;
alter table public.worker_data_requests enable row level security;
alter table public.company_closures enable row level security;

revoke all on table public.data_exports from anon, authenticated, service_role;
revoke all on table public.worker_data_requests from anon, authenticated, service_role;
revoke all on table public.company_closures from anon, authenticated, service_role;
revoke truncate on table public.data_exports from public;
revoke truncate on table public.worker_data_requests from public;
revoke truncate on table public.company_closures from public;
grant select on table public.data_exports to authenticated, service_role;
grant select on table public.worker_data_requests to authenticated, service_role;
grant select on table public.company_closures to authenticated, service_role;

-- Company exports: owner and super admin. A worker's exports: also HR.
create policy data_exports_select on public.data_exports for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'super_admin']))
    or (
      kind = 'worker'
      and organisation_id in (select private.role_org_ids(array['hr']))
    )
  );

-- Requests: the people who answer them, and the worker who asked (their own only).
create policy worker_data_requests_select on public.worker_data_requests for select
  to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'hr']))
    or worker_id in (select private.my_self_worker_ids())
  );

-- The closure is shown to every manager of the company (the deletion date concerns everyone).
create policy company_closures_select on public.company_closures for select to authenticated
  using (organisation_id in (select private.role_org_ids(array[
    'owner', 'super_admin', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager'
  ])));

-- Areas (CR.4). Read-only entries: written only through the definers, which check the area.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('data_exports', '{settings,people}', null, null, false, null),
  ('worker_data_requests', '{people}', null, null, false, null),
  ('company_closures', '{settings}', null, null, false, null);

create policy data_exports_area on public.data_exports as restrictive for select
  to authenticated
  using (organisation_id not in (
    select private.hidden_all_area_org_ids(array['settings', 'people'])
  ));
create policy worker_data_requests_area on public.worker_data_requests as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['people'])));
create policy company_closures_area on public.company_closures as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['settings'])));

-- ---------------------------------------------------------------------------------------------
-- 4. The catalog: which tables and columns an export reads
-- ---------------------------------------------------------------------------------------------

-- Every public table that holds a company's rows (an organisation_id column), with the columns
-- a signed-in member may be granted (never a hash, token, secret or password), each column's
-- type, the table's key for ordering, the CR.4 area it belongs to (the folder in the ZIP) and the
-- columns that point at a worker (for a worker's export). Left out on purpose:
--   worker_credentials  the worker app's PIN logins (hashes only, nothing to give back)
--   import_rows         an import's working rows, as typed in the file (people come out as workers)
create function private.data_export_tables()
returns table (
  table_name text,
  area text,
  columns jsonb,
  key_columns text[],
  worker_columns text[]
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    c.relname::text,
    coalesce(
      (select a.read_areas[1] from private.area_tables a where a.table_name = c.relname::text),
      'company'
    ),
    (
      select jsonb_agg(jsonb_build_object('name', att.attname, 'type', format_type(att.atttypid, att.atttypmod))
             order by att.attnum)
      from pg_attribute att
      where att.attrelid = c.oid
        and att.attnum > 0
        and not att.attisdropped
        and has_column_privilege('authenticated', c.oid, att.attnum, 'select')
        and att.attname !~ '(_hash|token|secret|password)'
        and format_type(att.atttypid, att.atttypmod) not like 'geography%'
        and format_type(att.atttypid, att.atttypmod) not like 'geometry%'
    ),
    coalesce((
      select array_agg(att.attname::text order by array_position(con.conkey, att.attnum))
      from pg_constraint con
      join pg_attribute att on att.attrelid = con.conrelid and att.attnum = any (con.conkey)
      where con.conrelid = c.oid and con.contype = 'p'
    ), '{}'),
    coalesce((
      select array_agg(distinct att.attname::text)
      from pg_constraint con
      join pg_attribute att on att.attrelid = con.conrelid and att.attnum = any (con.conkey)
      where con.conrelid = c.oid
        and con.contype = 'f'
        and con.confrelid = 'public.workers'::regclass
        and att.attname <> 'organisation_id'
    ), '{}')
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and c.relname not in ('worker_credentials', 'import_rows')
    and exists (
      select 1 from pg_attribute o
      where o.attrelid = c.oid and o.attname = 'organisation_id' and not o.attisdropped
    )
  order by c.relname
$$;

revoke all on function private.data_export_tables() from public, anon;
grant execute on function private.data_export_tables() to authenticated, service_role;

create function public.data_export_catalog()
returns table (
  table_name text,
  area text,
  columns jsonb,
  key_columns text[],
  worker_columns text[]
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.data_export_tables()
$$;

revoke all on function public.data_export_catalog() from public, anon;
grant execute on function public.data_export_catalog() to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 5. Beginning an export
-- ---------------------------------------------------------------------------------------------

-- Limits (Claude defaults under the owner's delegation, 11 Dec 2026): a company export at most
-- 2 an hour and 5 a day per company; a worker's export at most 10 an hour per person and 30 a
-- day per company.
create function private.data_export_begin(
  p_organisation_id uuid,
  p_kind text,
  p_worker_id uuid,
  p_with_files boolean
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_id uuid;
  v_request uuid;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Data exports are made on screen, not through Lira.' using errcode = 'MLDX0';
  end if;
  if v_uid is null then
    raise exception 'Sign in to export data.' using errcode = 'MLDX1';
  end if;
  if p_kind not in ('company', 'worker') or p_organisation_id is null then
    raise exception 'Choose what to export.' using errcode = '22023';
  end if;

  if p_kind = 'company' then
    if not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
      raise exception 'Only an owner or a super admin can export the company''s data.'
        using errcode = '42501';
    end if;
    if p_organisation_id in (select private.hidden_all_area_org_ids(array['settings'])) then
      raise exception 'Your role doesn''t show Settings.' using errcode = 'MLAR1';
    end if;
    if p_worker_id is not null then
      raise exception 'A company export names no worker.' using errcode = '22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('data_export:company:' || p_organisation_id::text, 0));
    if (
      select count(*) from public.data_exports e
      where e.organisation_id = p_organisation_id and e.kind = 'company'
        and e.built_at > now() - interval '1 hour'
    ) >= 2
    or (
      select count(*) from public.data_exports e
      where e.organisation_id = p_organisation_id and e.kind = 'company'
        and e.built_at > now() - interval '1 day'
    ) >= 5 then
      raise exception 'The company''s data can be exported at most 2 times an hour and 5 times a day.'
        using errcode = 'MLDX4';
    end if;
  else
    if not private.has_role(p_organisation_id, array['owner', 'super_admin', 'hr']) then
      raise exception 'Only an owner, a super admin or HR can export a person''s data.'
        using errcode = '42501';
    end if;
    if p_organisation_id in (select private.hidden_all_area_org_ids(array['people'])) then
      raise exception 'Your role doesn''t show People.' using errcode = 'MLAR1';
    end if;
    if p_worker_id is null or not exists (
      select 1 from public.workers w
      where w.organisation_id = p_organisation_id and w.id = p_worker_id
    ) then
      raise exception 'That employee wasn''t found.' using errcode = 'MLDX2';
    end if;
    -- One's own record: only an owner (who reads every row of the company anyway). HR and super
    -- admins ask another person, or ask from the worker app.
    if p_worker_id in (select private.my_identity_worker_ids())
      and not private.has_role(p_organisation_id, array['owner']) then
      raise exception 'You can''t export your own record. Ask another HR person or an owner.'
        using errcode = 'MLDX3';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('data_export:worker:' || p_organisation_id::text, 0));
    if (
      select count(*) from public.data_exports e
      where e.built_by = v_uid and e.kind = 'worker'
        and e.built_at > now() - interval '1 hour'
    ) >= 10
    or (
      select count(*) from public.data_exports e
      where e.organisation_id = p_organisation_id and e.kind = 'worker'
        and e.built_at > now() - interval '1 day'
    ) >= 30 then
      raise exception 'You can export at most 10 people''s data an hour, and the company 30 a day.'
        using errcode = 'MLDX5';
    end if;
    select r.id into v_request
    from public.worker_data_requests r
    where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id and r.status = 'open'
    for update;
  end if;

  insert into public.data_exports (organisation_id, kind, worker_id, request_id, with_files, built_by)
  values (
    p_organisation_id, p_kind, p_worker_id, v_request,
    case when p_kind = 'company' then coalesce(p_with_files, true) else true end, v_uid
  )
  returning id into v_id;

  if v_request is not null then
    update public.worker_data_requests
    set status = 'fulfilled', export_id = v_id, fulfilled_by = v_uid, fulfilled_at = now()
    where organisation_id = p_organisation_id and id = v_request;
  end if;
  return v_id;
end;
$$;

revoke all on function private.data_export_begin(uuid, text, uuid, boolean) from public, anon, service_role;
grant execute on function private.data_export_begin(uuid, text, uuid, boolean) to authenticated;

create function public.begin_data_export(
  p_organisation_id uuid,
  p_kind text,
  p_worker_id uuid default null,
  p_with_files boolean default true
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.data_export_begin(p_organisation_id, p_kind, p_worker_id, p_with_files)
$$;

revoke all on function public.begin_data_export(uuid, text, uuid, boolean) from public, anon, service_role;
grant execute on function public.begin_data_export(uuid, text, uuid, boolean) to authenticated;

-- The export the caller began in the last 20 minutes (15-minute link plus building time), of
-- this kind, or MLDX6.
create function private.data_export_mine(p_export_id uuid, p_kind text)
returns public.data_exports
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row public.data_exports;
begin
  select * into v_row from public.data_exports e
  where e.id = p_export_id
    and e.kind = p_kind
    and e.built_by = private.session_uid()
    and e.built_at > now() - interval '20 minutes';
  if not found or v_row.organisation_id not in (select private.user_org_ids()) then
    raise exception 'This export has expired. Start it again.' using errcode = 'MLDX6';
  end if;
  return v_row;
end;
$$;

revoke all on function private.data_export_mine(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. A company export's Storage objects
-- ---------------------------------------------------------------------------------------------

-- The buckets a company export carries (Claude default under the owner's delegation, 11 Dec
-- 2026). Left out: payroll-files (bank files hold account numbers, rule 6), imports (uploaded
-- people files, possibly with personal numbers in the clear), bank-statements (the company has
-- them from its bank; they can hold workers' account numbers) and punch-photos (clock-in selfies:
-- each person's own export carries theirs).
create function private.data_export_buckets()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'org-assets', 'contract-docs', 'cost-evidence', 'billing-evidence', 'invoices', 'payslips',
    'certificates', 'incident-photos', 'set-off-agreements', 'payroll-evidence',
    'payroll-relief-proofs'
  ]
$$;

revoke all on function private.data_export_buckets() from public, anon;
grant execute on function private.data_export_buckets() to authenticated, service_role;

create function private.data_export_storage_objects(
  p_export_id uuid,
  p_after_bucket text,
  p_after_name text,
  p_limit integer
)
returns table (bucket text, name text, size_bytes bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_export public.data_exports := private.data_export_mine(p_export_id, 'company');
begin
  if not v_export.with_files then
    return;
  end if;
  return query
  select o.bucket_id::text, o.name::text, coalesce((o.metadata ->> 'size')::bigint, 0)
  from storage.objects o
  where o.bucket_id = any (private.data_export_buckets())
    and o.name like v_export.organisation_id::text || '/%'
    and (p_after_bucket is null or (o.bucket_id, o.name) > (p_after_bucket, coalesce(p_after_name, '')))
  order by o.bucket_id, o.name
  limit least(greatest(coalesce(p_limit, 1000), 1), 1000);
end;
$$;

revoke all on function private.data_export_storage_objects(uuid, text, text, integer) from public, anon, service_role;
grant execute on function private.data_export_storage_objects(uuid, text, text, integer) to authenticated;

create function public.data_export_storage_objects(
  p_export_id uuid,
  p_after_bucket text default null,
  p_after_name text default null,
  p_limit integer default 1000
)
returns table (bucket text, name text, size_bytes bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.data_export_storage_objects(p_export_id, p_after_bucket, p_after_name, p_limit)
$$;

revoke all on function public.data_export_storage_objects(uuid, text, text, integer) from public, anon, service_role;
grant execute on function public.data_export_storage_objects(uuid, text, text, integer) to authenticated;

-- How many Storage files a company export would carry and their size, for the Data and export
-- page and the size check before an export begins (owner and super admin only).
create function private.data_export_storage_summary(p_organisation_id uuid)
returns table (files bigint, size_bytes bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only an owner or a super admin can export the company''s data.'
      using errcode = '42501';
  end if;
  return query
  select count(*)::bigint, coalesce(sum((o.metadata ->> 'size')::bigint), 0)::bigint
  from storage.objects o
  where o.bucket_id = any (private.data_export_buckets())
    and o.name like p_organisation_id::text || '/%';
end;
$$;

revoke all on function private.data_export_storage_summary(uuid) from public, anon, service_role;
grant execute on function private.data_export_storage_summary(uuid) to authenticated;

create function public.data_export_storage_summary(p_organisation_id uuid)
returns table (files bigint, size_bytes bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.data_export_storage_summary(p_organisation_id)
$$;

revoke all on function public.data_export_storage_summary(uuid) from public, anon, service_role;
grant execute on function public.data_export_storage_summary(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. A worker's export: their files, audit rows, punch locations and withheld reports
-- ---------------------------------------------------------------------------------------------

-- Incident reports that name the worker (FU.1: the person a report names never reads it). Left
-- out of their export and counted in its README.
create function private.data_export_named_incident_ids(p_organisation_id uuid, p_worker_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select i.id from public.incidents i
  where i.organisation_id = p_organisation_id
    and (
      i.about_worker_id = p_worker_id
      or i.about_user_id in (
        select m.user_id from public.memberships m
        where m.organisation_id = p_organisation_id and m.worker_id = p_worker_id
      )
    )
$$;

revoke all on function private.data_export_named_incident_ids(uuid, uuid) from public, anon, authenticated;

create function private.data_export_worker_files(p_export_id uuid)
returns table (bucket text, name text, size_bytes bigint, source text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_export public.data_exports := private.data_export_mine(p_export_id, 'worker');
  v_org uuid := v_export.organisation_id;
  v_worker uuid := v_export.worker_id;
begin
  return query
  select 'certificates'::text, f.storage_path, f.size_bytes::bigint, 'certificate'::text
  from public.certificate_files f
  where f.organisation_id = v_org and f.worker_id = v_worker
  union all
  select 'set-off-agreements', f.storage_path, f.size_bytes::bigint, 'set_off_agreement'
  from public.set_off_agreement_files f
  where f.organisation_id = v_org and f.worker_id = v_worker
  union all
  select 'payroll-relief-proofs', f.storage_path, f.size_bytes::bigint, 'relief_proof'
  from public.payroll_relief_proofs f
  where f.organisation_id = v_org and f.worker_id = v_worker
  union all
  select 'payslips', d.storage_path, d.size_bytes::bigint, 'payslip'
  from public.payslip_documents d
  join public.payslips s on s.organisation_id = d.organisation_id and s.id = d.payslip_id
  where d.organisation_id = v_org and s.worker_id = v_worker
  union all
  select 'punch-photos', p.selfie_path, 0::bigint, 'selfie'
  from public.punches p
  where p.organisation_id = v_org and p.worker_id = v_worker
    and p.selfie_path is not null and p.selfie_deleted_at is null
  union all
  select 'incident-photos', ph.storage_path, ph.size_bytes::bigint, 'incident_photo'
  from public.incident_photos ph
  join public.incidents i on i.organisation_id = ph.organisation_id and i.id = ph.incident_id
  where ph.organisation_id = v_org
    and i.reporter_worker_id = v_worker
    and i.id not in (select private.data_export_named_incident_ids(v_org, v_worker))
    and ph.uploaded_by in (
      select m.user_id from public.memberships m
      where m.organisation_id = v_org and m.worker_id = v_worker
    );
end;
$$;

revoke all on function private.data_export_worker_files(uuid) from public, anon, service_role;
grant execute on function private.data_export_worker_files(uuid) to authenticated;

create function public.data_export_worker_files(p_export_id uuid)
returns table (bucket text, name text, size_bytes bigint, source text)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.data_export_worker_files(p_export_id)
$$;

revoke all on function public.data_export_worker_files(uuid) from public, anon, service_role;
grant execute on function public.data_export_worker_files(uuid) to authenticated;

-- Audit rows about the worker: their own record's rows, and any row whose before or after names
-- them. Incident rows are left out (the incident's own rows carry what they reported; reports that
-- name them are withheld, FU.1). Rows already hide reasons and notes the database hides (FU.1).
create function private.data_export_worker_audit(
  p_export_id uuid,
  p_after_at timestamptz,
  p_after_id uuid,
  p_limit integer
)
returns table (
  id uuid,
  at timestamptz,
  action text,
  entity text,
  entity_id uuid,
  actor_id uuid,
  channel text,
  reason text,
  before jsonb,
  after jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_export public.data_exports := private.data_export_mine(p_export_id, 'worker');
  v_worker text := v_export.worker_id::text;
begin
  return query
  select a.id, a.at, a.action, a.entity, a.entity_id, a.actor_id, a.channel, a.reason,
         a.before, a.after
  from public.audit_log a
  where a.organisation_id = v_export.organisation_id
    and (
      (a.entity = 'workers' and a.entity_id = v_export.worker_id)
      or a.after ->> 'worker_id' = v_worker
      or a.before ->> 'worker_id' = v_worker
    )
    and a.entity not in ('incidents', 'incident_notes', 'incident_photos')
    and (p_after_at is null or (a.at, a.id) > (p_after_at, p_after_id))
  order by a.at, a.id
  limit least(greatest(coalesce(p_limit, 1000), 1), 1000);
end;
$$;

revoke all on function private.data_export_worker_audit(uuid, timestamptz, uuid, integer) from public, anon, service_role;
grant execute on function private.data_export_worker_audit(uuid, timestamptz, uuid, integer) to authenticated;

create function public.data_export_worker_audit(
  p_export_id uuid,
  p_after_at timestamptz default null,
  p_after_id uuid default null,
  p_limit integer default 1000
)
returns table (
  id uuid,
  at timestamptz,
  action text,
  entity text,
  entity_id uuid,
  actor_id uuid,
  channel text,
  reason text,
  before jsonb,
  after jsonb
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.data_export_worker_audit(p_export_id, p_after_at, p_after_id, p_limit)
$$;

revoke all on function public.data_export_worker_audit(uuid, timestamptz, uuid, integer) from public, anon, service_role;
grant execute on function public.data_export_worker_audit(uuid, timestamptz, uuid, integer) to authenticated;

-- The exact place of each of the worker's punches (their own data; members never read it through
-- the Data API), and the incident reports withheld from them (FU.1).
create function private.data_export_worker_extras(p_export_id uuid)
returns table (punch_id uuid, latitude double precision, longitude double precision)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_export public.data_exports := private.data_export_mine(p_export_id, 'worker');
begin
  return query
  select p.id,
         extensions.st_y(p.location::extensions.geometry),
         extensions.st_x(p.location::extensions.geometry)
  from public.punches p
  where p.organisation_id = v_export.organisation_id
    and p.worker_id = v_export.worker_id
    and p.location is not null
  order by p.recorded_at, p.id;
end;
$$;

revoke all on function private.data_export_worker_extras(uuid) from public, anon, service_role;
grant execute on function private.data_export_worker_extras(uuid) to authenticated;

create function public.data_export_worker_locations(p_export_id uuid)
returns table (punch_id uuid, latitude double precision, longitude double precision)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.data_export_worker_extras(p_export_id)
$$;

revoke all on function public.data_export_worker_locations(uuid) from public, anon, service_role;
grant execute on function public.data_export_worker_locations(uuid) to authenticated;

create function private.data_export_worker_withheld(p_export_id uuid)
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_export public.data_exports := private.data_export_mine(p_export_id, 'worker');
begin
  return query
  select private.data_export_named_incident_ids(v_export.organisation_id, v_export.worker_id);
end;
$$;

revoke all on function private.data_export_worker_withheld(uuid) from public, anon, service_role;
grant execute on function private.data_export_worker_withheld(uuid) to authenticated;

create function public.data_export_worker_withheld(p_export_id uuid)
returns setof uuid
language sql
stable
security invoker
set search_path = ''
as $$
  select private.data_export_worker_withheld(p_export_id)
$$;

revoke all on function public.data_export_worker_withheld(uuid) from public, anon, service_role;
grant execute on function public.data_export_worker_withheld(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 8. A worker asks for a copy of their data (worker app)
-- ---------------------------------------------------------------------------------------------

-- One open request at a time, and at most 3 in 30 days (Claude default under the owner's
-- delegation, 11 Dec 2026). The worker app's own login, or a manager's linked record (MC.2).
create function private.request_my_data_copy(p_organisation_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_id uuid;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Ask for your data on screen, not through Lira.' using errcode = 'MLDX0';
  end if;
  v_worker := private.my_worker_in(p_organisation_id);
  perform pg_advisory_xact_lock(hashtextextended('data_request:' || v_worker::text, 0));
  if exists (
    select 1 from public.worker_data_requests r
    where r.organisation_id = p_organisation_id and r.worker_id = v_worker and r.status = 'open'
  ) then
    raise exception 'You''ve already asked. HR is preparing your copy.' using errcode = 'MLDR1';
  end if;
  if (
    select count(*) from public.worker_data_requests r
    where r.organisation_id = p_organisation_id and r.worker_id = v_worker
      and r.requested_at > now() - interval '30 days'
  ) >= 3 then
    raise exception 'You can ask at most 3 times in 30 days.' using errcode = 'MLDR2';
  end if;
  insert into public.worker_data_requests (organisation_id, worker_id, requested_by)
  values (p_organisation_id, v_worker, private.session_uid())
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.request_my_data_copy(uuid) from public, anon, service_role;
grant execute on function private.request_my_data_copy(uuid) to authenticated;

create function public.request_my_data_copy(p_organisation_id uuid)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.request_my_data_copy(p_organisation_id)
$$;

revoke all on function public.request_my_data_copy(uuid) from public, anon, service_role;
grant execute on function public.request_my_data_copy(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 9. Closing and reopening the company's account
-- ---------------------------------------------------------------------------------------------

create function private.assert_closure_owner(p_organisation_id uuid)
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
    raise exception 'The account is closed on screen, not through Lira.' using errcode = 'MLDX0';
  end if;
  if v_uid is null or not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner can close or reopen the company''s account.'
      using errcode = 'MLCL1';
  end if;
  if not private.fresh_password_sign_in(interval '5 minutes') then
    raise exception 'Enter your password again to confirm it''s you.' using errcode = 'MLCL2';
  end if;
  return v_uid;
end;
$$;

revoke all on function private.assert_closure_owner(uuid) from public, anon, authenticated;

create function private.close_company(p_organisation_id uuid)
returns table (closure_id uuid, closed_on date, deletion_due_on date)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.assert_closure_owner(p_organisation_id);
  v_today date;
  v_id uuid;
begin
  perform 1 from public.organisations o where o.id = p_organisation_id for update;
  if exists (
    select 1 from public.company_closures c
    where c.organisation_id = p_organisation_id and c.cancelled_at is null
  ) then
    raise exception 'The account is already closed.' using errcode = 'MLCL3';
  end if;
  select (now() at time zone coalesce(o.timezone, 'Africa/Lagos'))::date into v_today
  from public.organisations o where o.id = p_organisation_id;
  insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on)
  values (p_organisation_id, v_uid, v_today, (v_today + interval '3 months')::date)
  returning id into v_id;
  return query select v_id, v_today, (v_today + interval '3 months')::date;
end;
$$;

revoke all on function private.close_company(uuid) from public, anon, service_role;
grant execute on function private.close_company(uuid) to authenticated;

create function public.close_company(p_organisation_id uuid)
returns table (closure_id uuid, closed_on date, deletion_due_on date)
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.close_company(p_organisation_id)
$$;

revoke all on function public.close_company(uuid) from public, anon, service_role;
grant execute on function public.close_company(uuid) to authenticated;

create function private.reopen_company(p_organisation_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.assert_closure_owner(p_organisation_id);
  v_row public.company_closures;
  v_today date;
begin
  select * into v_row from public.company_closures c
  where c.organisation_id = p_organisation_id and c.cancelled_at is null
  for update;
  if not found then
    raise exception 'The account isn''t closed.' using errcode = 'MLCL4';
  end if;
  select (now() at time zone coalesce(o.timezone, 'Africa/Lagos'))::date into v_today
  from public.organisations o where o.id = p_organisation_id;
  if v_today >= v_row.deletion_due_on then
    raise exception 'The deletion date has passed; the account can''t be reopened here.'
      using errcode = 'MLCL5';
  end if;
  update public.company_closures
  set cancelled_by = v_uid, cancelled_at = now()
  where organisation_id = p_organisation_id and id = v_row.id;
  return v_row.id;
end;
$$;

revoke all on function private.reopen_company(uuid) from public, anon, service_role;
grant execute on function private.reopen_company(uuid) to authenticated;

create function public.reopen_company(p_organisation_id uuid)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.reopen_company(p_organisation_id)
$$;

revoke all on function public.reopen_company(uuid) from public, anon, service_role;
grant execute on function public.reopen_company(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 10. The daily job (service role only)
-- ---------------------------------------------------------------------------------------------

-- Closures whose emails are due: the closure itself, 14 days before and 1 day before the deletion
-- date (in the company's time zone), and a reopening. Each kind once per closure.
create function private.company_closure_notices_due()
returns table (
  closure_id uuid,
  organisation_id uuid,
  kind text,
  closed_on date,
  deletion_due_on date
)
language sql
stable
security definer
set search_path = ''
as $$
  with c as (
    select c.*, (now() at time zone coalesce(o.timezone, 'Africa/Lagos'))::date as today
    from public.company_closures c
    join public.organisations o on o.id = c.organisation_id
  ), due as (
    select c.id, c.organisation_id, 'closed'::text as kind, c.closed_on, c.deletion_due_on
    from c where c.cancelled_at is null
    union all
    select c.id, c.organisation_id, 'reminder_14', c.closed_on, c.deletion_due_on
    from c where c.cancelled_at is null
      and c.today >= c.deletion_due_on - 14 and c.today < c.deletion_due_on - 1
    union all
    select c.id, c.organisation_id, 'reminder_1', c.closed_on, c.deletion_due_on
    from c where c.cancelled_at is null
      and c.today >= c.deletion_due_on - 1 and c.today <= c.deletion_due_on
    union all
    select c.id, c.organisation_id, 'reopened', c.closed_on, c.deletion_due_on
    from c where c.cancelled_at is not null and c.cancelled_at > now() - interval '7 days'
  )
  select d.id, d.organisation_id, d.kind, d.closed_on, d.deletion_due_on
  from due d
  where not exists (
    select 1 from private.company_closure_notices n where n.closure_id = d.id and n.kind = d.kind
  )
  order by d.deletion_due_on, d.id
  limit 200
$$;

revoke all on function private.company_closure_notices_due() from public, anon, authenticated;
grant execute on function private.company_closure_notices_due() to service_role;

create function public.company_closure_notices_due()
returns table (
  closure_id uuid,
  organisation_id uuid,
  kind text,
  closed_on date,
  deletion_due_on date
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.company_closure_notices_due()
$$;

revoke all on function public.company_closure_notices_due() from public, anon, authenticated;
grant execute on function public.company_closure_notices_due() to service_role;

-- Marks a notice sent; false when it already was (two runs at once).
create function private.claim_company_closure_notice(p_closure_id uuid, p_kind text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  insert into private.company_closure_notices (closure_id, kind)
  values (p_closure_id, p_kind)
  on conflict do nothing;
  return found;
end;
$$;

revoke all on function private.claim_company_closure_notice(uuid, text) from public, anon, authenticated;
grant execute on function private.claim_company_closure_notice(uuid, text) to service_role;

create function public.claim_company_closure_notice(p_closure_id uuid, p_kind text)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.claim_company_closure_notice(p_closure_id, p_kind)
$$;

revoke all on function public.claim_company_closure_notice(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_company_closure_notice(uuid, text) to service_role;

-- The deletion report: closed accounts whose deletion date has come (company's time zone).
create function private.company_deletions_due()
returns table (organisation_id uuid, closure_id uuid, deletion_due_on date)
language sql
stable
security definer
set search_path = ''
as $$
  select c.organisation_id, c.id, c.deletion_due_on
  from public.company_closures c
  join public.organisations o on o.id = c.organisation_id
  where c.cancelled_at is null
    and c.deletion_due_on <= (now() at time zone coalesce(o.timezone, 'Africa/Lagos'))::date
  order by c.deletion_due_on, c.organisation_id
$$;

revoke all on function private.company_deletions_due() from public, anon, authenticated;
grant execute on function private.company_deletions_due() to service_role;

create function public.company_deletions_due()
returns table (organisation_id uuid, closure_id uuid, deletion_due_on date)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.company_deletions_due()
$$;

revoke all on function public.company_deletions_due() from public, anon, authenticated;
grant execute on function public.company_deletions_due() to service_role;

-- The tables that hold a company's rows, in public and private (an organisation_id column).
create function private.company_tables()
returns table (schema_name text, table_name text)
language sql
stable
set search_path = ''
as $$
  select n.nspname::text, c.relname::text
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid and a.attname = 'organisation_id' and not a.attisdropped
  where n.nspname in ('public', 'private') and c.relkind = 'r'
  order by 1, 2
$$;

revoke all on function private.company_tables() from public, anon, authenticated;

-- What a deletion would remove: rows per table (the report shows it; nothing is changed).
create function private.company_deletion_plan(p_organisation_id uuid)
returns table (schema_name text, table_name text, row_count bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_t record;
  v_n bigint;
begin
  for v_t in select * from private.company_tables() loop
    execute format('select count(*) from %I.%I where organisation_id = $1', v_t.schema_name, v_t.table_name)
      into v_n using p_organisation_id;
    if v_n > 0 then
      schema_name := v_t.schema_name;
      table_name := v_t.table_name;
      row_count := v_n;
      return next;
    end if;
  end loop;
end;
$$;

revoke all on function private.company_deletion_plan(uuid) from public, anon, authenticated;
grant execute on function private.company_deletion_plan(uuid) to service_role;

create function public.company_deletion_plan(p_organisation_id uuid)
returns table (schema_name text, table_name text, row_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.company_deletion_plan(p_organisation_id)
$$;

revoke all on function public.company_deletion_plan(uuid) from public, anon, authenticated;
grant execute on function public.company_deletion_plan(uuid) to service_role;

-- Deletes every row of a closed company whose deletion date has come, and the company itself, in
-- one transaction. Only the service role, only with the company's own id typed again as the
-- confirmation, and only when the server-only flag COMPANY_DELETION_ENABLED is set (the server
-- never calls it otherwise; off by default, waiting for the lawyer and accountant).
--
-- The company's insert-only and history guards refuse a delete for everyone, as they must while
-- the company exists. Here each table's own triggers are switched off by name inside this
-- transaction, the rows removed and the triggers switched back on exactly as they were (ALWAYS
-- stays ALWAYS). Other sessions never see a table without its guards: the ALTER holds the table
-- until commit, so the deletion should run when the app is quiet, one company at a time. Posted
-- documents are never edited first (rule 5): they are removed with everything else. Tables are
-- retried in passes until their references are gone; Storage files are removed by the server
-- afterwards (private.company_deletions remembers the company until they are).
create function private.delete_company_data(p_organisation_id uuid, p_confirm uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_closure uuid;
  v_left text[];
  v_done jsonb := '{}'::jsonb;
  v_pass integer := 0;
  v_progress boolean;
  v_name text;
  v_schema text;
  v_table text;
  v_n bigint;
  v_trigger record;
  v_triggers jsonb;
  v_error text;
begin
  if p_confirm is null or p_confirm is distinct from p_organisation_id then
    raise exception 'Type the company''s id again to confirm the deletion.' using errcode = 'MLCL8';
  end if;
  select d.closure_id into v_closure
  from private.company_deletions_due() d
  where d.organisation_id = p_organisation_id;
  if v_closure is null then
    raise exception 'This company isn''t due for deletion.' using errcode = 'MLCL7';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('company_deletion', 0));

  select array_agg(t.schema_name || '.' || t.table_name order by t.schema_name, t.table_name)
  into v_left
  from private.company_tables() t;
  v_left := v_left || array['public.organisations'];

  while coalesce(array_length(v_left, 1), 0) > 0 loop
    v_pass := v_pass + 1;
    if v_pass > 40 then
      raise exception 'The deletion couldn''t finish; tables left: %', array_to_string(v_left, ', ')
        using errcode = 'MLCL9';
    end if;
    v_progress := false;
    foreach v_name in array v_left loop
      v_schema := split_part(v_name, '.', 1);
      v_table := split_part(v_name, '.', 2);
      begin
        v_triggers := '[]'::jsonb;
        for v_trigger in
          select t.tgname::text as name, t.tgenabled::text as mode
          from pg_trigger t
          where t.tgrelid = format('%I.%I', v_schema, v_table)::regclass
            and not t.tgisinternal and t.tgenabled <> 'D'
        loop
          v_triggers := v_triggers || jsonb_build_object('name', v_trigger.name, 'mode', v_trigger.mode);
          execute format('alter table %I.%I disable trigger %I', v_schema, v_table, v_trigger.name);
        end loop;
        if v_table = 'organisations' and v_schema = 'public' then
          execute 'delete from public.organisations where id = $1' using p_organisation_id;
        else
          execute format('delete from %I.%I where organisation_id = $1', v_schema, v_table)
            using p_organisation_id;
        end if;
        get diagnostics v_n = row_count;
        for v_trigger in
          select x ->> 'name' as name, x ->> 'mode' as mode from jsonb_array_elements(v_triggers) x
        loop
          execute format(
            'alter table %I.%I enable %s trigger %I',
            v_schema, v_table,
            case v_trigger.mode when 'A' then 'always' when 'R' then 'replica' else '' end,
            v_trigger.name
          );
        end loop;
        if v_n > 0 then
          v_done := v_done || jsonb_build_object(v_name, v_n);
        end if;
        v_left := array_remove(v_left, v_name);
        v_progress := true;
      exception when others then
        -- Rows elsewhere still point here (or a cascade reached a table whose guards are still
        -- on): everything in this block is undone; try again after the others.
        get stacked diagnostics v_error = message_text;
      end;
    end loop;
    if not v_progress then
      raise exception 'The deletion couldn''t finish; tables left: % (%)',
        array_to_string(v_left, ', '), v_error
        using errcode = 'MLCL9';
    end if;
  end loop;

  insert into private.company_deletions (organisation_id, closure_id, rows_deleted)
  values (p_organisation_id, v_closure, v_done);
  return v_done;
end;
$$;

revoke all on function private.delete_company_data(uuid, uuid) from public, anon, authenticated;
grant execute on function private.delete_company_data(uuid, uuid) to service_role;

create function public.delete_company_data(p_organisation_id uuid, p_confirm uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.delete_company_data(p_organisation_id, p_confirm)
$$;

revoke all on function public.delete_company_data(uuid, uuid) from public, anon, authenticated;
grant execute on function public.delete_company_data(uuid, uuid) to service_role;

-- Deleted companies whose Storage files are still to be removed, and marking them done.
create function private.company_storage_to_clear()
returns table (organisation_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select d.organisation_id from private.company_deletions d
  where d.storage_cleared_at is null
  order by d.deleted_at
  limit 20
$$;

revoke all on function private.company_storage_to_clear() from public, anon, authenticated;
grant execute on function private.company_storage_to_clear() to service_role;

create function public.company_storage_to_clear()
returns table (organisation_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.company_storage_to_clear()
$$;

revoke all on function public.company_storage_to_clear() from public, anon, authenticated;
grant execute on function public.company_storage_to_clear() to service_role;

create function private.company_storage_cleared(p_organisation_id uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update private.company_deletions set storage_cleared_at = now()
  where organisation_id = p_organisation_id and storage_cleared_at is null
$$;

revoke all on function private.company_storage_cleared(uuid) from public, anon, authenticated;
grant execute on function private.company_storage_cleared(uuid) to service_role;

create function public.company_storage_cleared(p_organisation_id uuid)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.company_storage_cleared(p_organisation_id)
$$;

revoke all on function public.company_storage_cleared(uuid) from public, anon, authenticated;
grant execute on function public.company_storage_cleared(uuid) to service_role;

-- Every Storage object of a deleted company, in every bucket (the server removes them).
create function private.company_storage_objects(p_organisation_id uuid, p_limit integer default 1000)
returns table (bucket text, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select o.bucket_id::text, o.name::text
  from storage.objects o
  where o.name like p_organisation_id::text || '/%'
    and exists (select 1 from private.company_deletions d where d.organisation_id = p_organisation_id)
  order by o.bucket_id, o.name
  limit least(greatest(coalesce(p_limit, 1000), 1), 1000)
$$;

revoke all on function private.company_storage_objects(uuid, integer) from public, anon, authenticated;
grant execute on function private.company_storage_objects(uuid, integer) to service_role;

create function public.company_storage_objects(p_organisation_id uuid, p_limit integer default 1000)
returns table (bucket text, name text)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.company_storage_objects(p_organisation_id, p_limit)
$$;

revoke all on function public.company_storage_objects(uuid, integer) from public, anon, authenticated;
grant execute on function public.company_storage_objects(uuid, integer) to service_role;
