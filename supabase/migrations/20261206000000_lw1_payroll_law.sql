-- Slice LW.1: the employment lawyer's answers of 4 Dec 2026, payroll law fixes (database part).
--
-- 1. payroll_annual_working_days: the company's annual working days, a dated payroll setting
--    (default 260), owner or HR. Leave in lieu = unused days ÷ annual working days × annual basic
--    (basic × 12), rounded half up once (lawyer, answer 7). Notice pay stays days × basic ÷ the
--    company's divisor (20).
-- 2. payroll_final_pay_items.annual_working_days, its shape check, the pre-fill and
--    add_final_pay_item: a new leave-in-lieu item stores the annual working days it was worked
--    out on (old items keep their divisor; nothing posted changes).
-- 3. The 3-month overpayment window (Labour Act s.5(5), lawyer answer 4) is measured from the
--    overpaid payslip's pay date back from the deducting run's pay date, not today, in
--    add_payroll_correction and again at approval (MLYA1). The engine rechecks carried
--    remainders and writes off what is past the window (anomaly `overpayment_window_passed`).
-- 4. Set-off on a leaver's final pay (lawyer answer 5): loans, advances and company property
--    come off a final payslip only against a recorded written agreement.
--    - set_off_agreement_files: a scan in the private `set-off-agreements` bucket, recorded by the
--      server with the secret key after its magic-byte check; opened by short signed URLs.
--    - worker_set_off_agreements: insert-only, dated, per worker (loan, advance or property), the
--      date signed, what it covers, an optional scan; owner or HR attests; audited.
--    - worker_set_off_agreement_voids: a void with a reason, insert-only, one per agreement.
--    - payroll_adjustments.set_off_agreement_id, set_off_series_id, set_off_instalments.
--    - add_final_set_off: on a final-pay run (a draft), a loan's or advance's remaining
--      instalments in one deduction (exactly what is left of the series), or a property amount,
--      each pointing at a live agreement of the same worker and kind (MLSO1 to MLSO5).
--    - approve_payroll_run rechecks: the agreement is still live (MLSO6) and the series isn't
--      deducted twice (MLSO7).
--
-- Errors: MLSO1 not a final-pay draft or the worker isn't on it; MLSO2 the agreement isn't this
-- worker's, is voided or is the wrong kind; MLSO3 the series isn't this worker's loan or advance,
-- or nothing is left; MLSO4 the amount is out of date; MLSO5 already set off on a standing run;
-- MLSO6 / MLSO7 at approval; MLSOF the scan (as MLCF7 and MLCF8 for certificates).

-- ---------------------------------------------------------------------------------------------
-- 1. Annual working days (a dated payroll setting)
-- ---------------------------------------------------------------------------------------------

create table public.payroll_annual_working_days (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  days integer not null
    constraint payroll_annual_working_days_range check (days between 200 and 366),
  effective_from date not null
    constraint payroll_annual_working_days_from check (effective_from between '2000-01-01' and '2100-12-31'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint payroll_annual_working_days_organisation_id_id_key unique (organisation_id, id)
);

create index payroll_annual_working_days_org_idx
  on public.payroll_annual_working_days (organisation_id, effective_from desc, created_at desc);

comment on table public.payroll_annual_working_days is
  'The company''s annual working days from a date (slice LW.1, employment lawyer 4 Dec 2026, answer 7): leave in lieu = unused days ÷ these days × annual basic. 260 when none is set. Insert-only; the latest row in force on the worker''s last day counts. Owner or HR, audited.';

create function private.payroll_annual_working_days_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'These payroll records are kept as written. Add a new one instead.'
      using errcode = 'MLYA5';
  end if;
  new.created_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function private.payroll_annual_working_days_guard() from public, anon, authenticated;

create trigger payroll_annual_working_days_guard before insert or update or delete
  on public.payroll_annual_working_days
  for each row execute function private.payroll_annual_working_days_guard();
alter table public.payroll_annual_working_days enable always trigger payroll_annual_working_days_guard;
create trigger payroll_annual_working_days_no_truncate before truncate
  on public.payroll_annual_working_days
  for each statement execute function private.payroll_tax_records_no_truncate();
alter table public.payroll_annual_working_days enable always trigger payroll_annual_working_days_no_truncate;

alter table public.payroll_annual_working_days enable row level security;
create policy payroll_annual_working_days_select on public.payroll_annual_working_days
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'hr', 'finance'])));
revoke all on table public.payroll_annual_working_days from anon, authenticated, service_role;
grant select on table public.payroll_annual_working_days to authenticated, service_role;

-- The days in force on a date (the latest row from that date or before); 260 when none. No role
-- check: only definers call it.
create function private.annual_working_days_on(p_organisation_id uuid, p_on date)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select a.days from public.payroll_annual_working_days a
    where a.organisation_id = p_organisation_id and a.effective_from <= p_on
    order by a.effective_from desc, a.created_at desc
    limit 1
  ), 260)
$$;

revoke all on function private.annual_working_days_on(uuid, date) from public, anon, authenticated;

-- Sets the days from a date, today or later (a past version is never changed: rule 3). Owner or
-- HR with Payroll shown, audited.
create function private.set_annual_working_days(
  p_organisation_id uuid,
  p_days integer,
  p_effective_from date
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payroll_tax_writer(p_organisation_id);
  v_before integer;
  v_id uuid;
begin
  if p_days is null or p_days not between 200 and 366 then
    raise exception 'Enter the annual working days, 200 to 366.' using errcode = '22023';
  end if;
  if p_effective_from is null or p_effective_from not between '2000-01-01' and '2100-12-31' then
    raise exception 'Choose the date the days apply from.' using errcode = '22023';
  end if;
  if p_effective_from < private.org_today(p_organisation_id) then
    raise exception 'The days apply from today or later. An earlier final pay keeps the days it was worked out on.'
      using errcode = '22023';
  end if;
  perform private.payroll_tax_org_lock(p_organisation_id, false);
  v_before := private.annual_working_days_on(p_organisation_id, p_effective_from);
  insert into public.payroll_annual_working_days (organisation_id, days, effective_from, created_by)
  values (p_organisation_id, p_days, p_effective_from, v_uid)
  returning id into v_id;
  perform private.log_audit_impl(
    p_organisation_id, 'payroll.annual_working_days_set', 'payroll_annual_working_days', v_id,
    jsonb_build_object('days', v_before),
    jsonb_build_object('days', p_days, 'effective_from', p_effective_from),
    null
  );
  return v_id;
end;
$$;

revoke all on function private.set_annual_working_days(uuid, integer, date) from public, anon;
grant execute on function private.set_annual_working_days(uuid, integer, date) to authenticated;

create function public.set_annual_working_days(
  p_organisation_id uuid,
  p_days integer,
  p_effective_from date
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_annual_working_days(p_organisation_id, p_days, p_effective_from)
$$;

revoke all on function public.set_annual_working_days(uuid, integer, date) from public, anon;
grant execute on function public.set_annual_working_days(uuid, integer, date) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Set-off agreements: the scan, the agreement, its void
-- ---------------------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'set-off-agreements',
  'set-off-agreements',
  false,
  10485760,
  array['application/pdf', 'image/png', 'image/jpeg']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create table public.set_off_agreement_files (
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  file_name text not null
    constraint set_off_agreement_files_file_name_text check (
      file_name = btrim(file_name)
      and char_length(file_name) between 1 and 120
      and file_name !~ '[\x01-\x1f\x7f-\x9f<>"\\/:*?|]'
      and file_name !~ '^\.'
    ),
  file_ext text not null
    constraint set_off_agreement_files_file_ext_value check (file_ext in ('pdf', 'png', 'jpg')),
  mime_type text not null
    constraint set_off_agreement_files_mime_type_value check (
      (file_ext = 'pdf' and mime_type = 'application/pdf')
      or (file_ext = 'png' and mime_type = 'image/png')
      or (file_ext = 'jpg' and mime_type = 'image/jpeg')
    ),
  storage_path text not null
    constraint set_off_agreement_files_storage_path_key unique,
  size_bytes bigint not null
    constraint set_off_agreement_files_size_range check (size_bytes between 1 and 10485760),
  sha256 text not null
    constraint set_off_agreement_files_sha256_format check (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by uuid not null,
  created_at timestamptz not null default now(),
  constraint set_off_agreement_files_organisation_id_id_key unique (organisation_id, id),
  constraint set_off_agreement_files_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint set_off_agreement_files_storage_path_shape check (
    storage_path = organisation_id::text || '/' || worker_id::text || '/' || id::text || '.' || file_ext
  )
);

create index set_off_agreement_files_uploader_idx
  on public.set_off_agreement_files (uploaded_by, created_at);

comment on table public.set_off_agreement_files is
  'Scans of written set-off agreements in the private set-off-agreements bucket (slice LW.1), recorded by the server after its magic-byte check. Insert-only. Opened by 60-second signed URLs scoped to the company.';

create function private.set_off_agreement_files_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Agreement scans are never edited or deleted.' using errcode = 'MLYA5';
end;
$$;

revoke all on function private.set_off_agreement_files_guard() from public, anon, authenticated;

create trigger set_off_agreement_files_guard before update or delete on public.set_off_agreement_files
  for each row execute function private.set_off_agreement_files_guard();
alter table public.set_off_agreement_files enable always trigger set_off_agreement_files_guard;
create trigger set_off_agreement_files_no_truncate before truncate on public.set_off_agreement_files
  for each statement execute function private.payroll_tax_records_no_truncate();
alter table public.set_off_agreement_files enable always trigger set_off_agreement_files_no_truncate;
-- Audited by record_set_off_agreement_file as a payroll.* event (not the row-change trigger),
-- so the audit log's admin branch hides it like every other payroll row.

alter table public.set_off_agreement_files enable row level security;
-- Payroll readers only (owner, HR, Finance), while they still are one.
create policy set_off_agreement_files_select on public.set_off_agreement_files
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'hr', 'finance'])));
revoke all on table public.set_off_agreement_files from anon, authenticated, service_role;
grant select on table public.set_off_agreement_files to authenticated, service_role;

-- A scan opens only for someone who may read its row now (the subquery runs under the caller's own
-- RLS). No insert, update or delete policies: uploads go through a signed upload token the server
-- makes for one exact path, and nobody signed in removes a file.
create policy set_off_agreements_select on storage.objects for select to authenticated
  using (
    bucket_id = 'set-off-agreements'
    and exists (select 1 from public.set_off_agreement_files f where f.storage_path = objects.name)
  );

-- Records a scan the server checked (the secret key only), as record_certificate_file: the object
-- must be at the file's own path, fresh, with that size and type. The actor is an owner or HR of
-- the company with Payroll shown. At most 20 a person in 24 hours.
create function private.record_set_off_agreement_file(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_file_id uuid,
  p_actor uuid,
  p_file_ext text,
  p_file_name text,
  p_size_bytes bigint,
  p_sha256 text
)
returns uuid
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
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only the server records agreement scans.' using errcode = '42501';
  end if;
  if p_actor is null or p_organisation_id is null or p_worker_id is null or p_file_id is null
    or not exists (
      select 1 from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = p_actor
        and m.packs::text[] && array['owner', 'hr']
    ) then
    raise exception 'Only an owner or HR can record a set-off agreement.' using errcode = '42501';
  end if;
  if private.member_area_hidden(p_organisation_id, p_actor, 'payroll') then
    raise exception 'This part of the app is hidden for your role (payroll).' using errcode = 'MLAR1';
  end if;
  if not exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = p_worker_id
  ) then
    raise exception 'That person wasn''t found.' using errcode = 'MLSO2';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('set_off_agreement_files:' || p_actor::text, 0));
  if (
    select count(*) from public.set_off_agreement_files f
    where f.uploaded_by = p_actor and f.created_at > now() - interval '24 hours'
  ) >= 20 then
    raise exception 'That''s 20 agreement scans today. Try again tomorrow.' using errcode = 'MLSOF';
  end if;

  v_mime := case p_file_ext
    when 'pdf' then 'application/pdf'
    when 'png' then 'image/png'
    when 'jpg' then 'image/jpeg'
  end;
  if v_mime is null then
    raise exception 'Upload a PDF, PNG or JPEG.' using errcode = 'MLSOF';
  end if;
  v_path := p_organisation_id::text || '/' || p_worker_id::text || '/' || p_file_id::text || '.'
    || p_file_ext;

  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype', o.created_at
  into v_size, v_type, v_uploaded_at
  from storage.objects o
  where o.bucket_id = 'set-off-agreements' and o.name = v_path;
  if not found then
    raise exception 'The file didn''t arrive. Choose it again.' using errcode = 'MLSOF';
  end if;
  if v_uploaded_at is null or v_uploaded_at <= now() - interval '90 minutes' then
    raise exception 'That upload is too old. Choose it again.' using errcode = 'MLSOF';
  end if;
  if v_size is distinct from p_size_bytes or v_type is distinct from v_mime then
    raise exception 'The upload doesn''t match the file chosen. Choose it again.'
      using errcode = 'MLSOF';
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  insert into public.set_off_agreement_files (
    id, organisation_id, worker_id, file_name, file_ext, mime_type, storage_path, size_bytes,
    sha256, uploaded_by
  ) values (
    p_file_id, p_organisation_id, p_worker_id, p_file_name, p_file_ext, v_mime, v_path,
    p_size_bytes, p_sha256, p_actor
  );
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after, channel)
  values (
    p_organisation_id, p_actor, 'payroll.set_off_scan_recorded', 'set_off_agreement_files', p_file_id,
    jsonb_build_object(
      'worker_id', p_worker_id, 'file_ext', p_file_ext, 'size_bytes', p_size_bytes,
      'sha256', p_sha256
    ),
    'web'
  );
  return p_file_id;
end;
$$;

revoke all on function private.record_set_off_agreement_file(uuid, uuid, uuid, uuid, text, text, bigint, text)
  from public, anon, authenticated;
grant execute on function private.record_set_off_agreement_file(uuid, uuid, uuid, uuid, text, text, bigint, text)
  to service_role;

create function public.record_set_off_agreement_file(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_file_id uuid,
  p_actor uuid,
  p_file_ext text,
  p_file_name text,
  p_size_bytes bigint,
  p_sha256 text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_set_off_agreement_file(
    p_organisation_id, p_worker_id, p_file_id, p_actor, p_file_ext, p_file_name, p_size_bytes,
    p_sha256
  )
$$;

revoke all on function public.record_set_off_agreement_file(uuid, uuid, uuid, uuid, text, text, bigint, text)
  from public, anon, authenticated;
grant execute on function public.record_set_off_agreement_file(uuid, uuid, uuid, uuid, text, text, bigint, text)
  to service_role;

-- Uploads that never became a scan: objects in `set-off-agreements` at least
-- p_older_than_minutes old that no set_off_agreement_files row names. The secret key only;
-- src/server/payroll/set-off-sweep.ts deletes them from the existing daily cron.
create function private.orphan_set_off_agreement_objects(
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
    raise exception 'Only the server sweeps agreement uploads.' using errcode = '42501';
  end if;
  if p_older_than_minutes is null or p_older_than_minutes < 60
    or p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'Sweep uploads at least an hour old, up to 1000 at a time.' using errcode = '22023';
  end if;
  return query
    select o.name
    from storage.objects o
    where o.bucket_id = 'set-off-agreements'
      and o.created_at < now() - make_interval(mins => p_older_than_minutes)
      and not exists (
        select 1 from public.set_off_agreement_files f where f.storage_path = o.name
      )
    order by o.created_at
    limit p_limit;
end;
$$;

revoke all on function private.orphan_set_off_agreement_objects(integer, integer) from public, anon, authenticated;
grant execute on function private.orphan_set_off_agreement_objects(integer, integer) to service_role;

create function public.orphan_set_off_agreement_objects(
  p_older_than_minutes integer default 120,
  p_limit integer default 500
)
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select private.orphan_set_off_agreement_objects(p_older_than_minutes, p_limit)
$$;

revoke all on function public.orphan_set_off_agreement_objects(integer, integer) from public, anon, authenticated;
grant execute on function public.orphan_set_off_agreement_objects(integer, integer) to service_role;

create table public.worker_set_off_agreements (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  kind text not null
    constraint worker_set_off_agreements_kind_value check (kind in ('loan', 'advance', 'property')),
  signed_on date not null
    constraint worker_set_off_agreements_signed_range check (signed_on between '2000-01-01' and '2100-12-31'),
  -- What it covers, in the company's words ("Salary advance of March 2026; balance off final pay").
  description text not null
    constraint worker_set_off_agreements_description_text check (
      description = btrim(description) and char_length(description) between 1 and 200
      and description !~ '[\x01-\x1f\x7f-\x9f<>]' and description !~* '(://|www\.)'
      and not private.has_personal_number(description)
    ),
  file_id uuid
    constraint worker_set_off_agreements_file_once unique,
  -- The owner or HR who attests that the worker signed it.
  attested_by uuid not null,
  created_at timestamptz not null default now(),
  constraint worker_set_off_agreements_organisation_id_id_key unique (organisation_id, id),
  constraint worker_set_off_agreements_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint worker_set_off_agreements_file_fkey foreign key (organisation_id, file_id)
    references public.set_off_agreement_files (organisation_id, id)
);

create index worker_set_off_agreements_worker_idx
  on public.worker_set_off_agreements (organisation_id, worker_id, created_at);

comment on table public.worker_set_off_agreements is
  'A worker''s written agreement that a loan, advance or company property may be set off against their final pay (slice LW.1, employment lawyer 4 Dec 2026, answer 5). Insert-only, dated; voided by a worker_set_off_agreement_voids row. Owner or HR attests, audited.';

create table public.worker_set_off_agreement_voids (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  agreement_id uuid not null
    constraint worker_set_off_agreement_voids_once unique,
  reason text not null
    constraint worker_set_off_agreement_voids_reason_text check (
      reason = btrim(reason) and char_length(reason) between 1 and 500
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]' and reason !~* '(://|www\.)'
      and not private.has_personal_number(reason)
    ),
  voided_by uuid not null,
  created_at timestamptz not null default now(),
  constraint worker_set_off_agreement_voids_organisation_id_id_key unique (organisation_id, id),
  constraint worker_set_off_agreement_voids_agreement_fkey foreign key (organisation_id, agreement_id)
    references public.worker_set_off_agreements (organisation_id, id)
);

comment on table public.worker_set_off_agreement_voids is
  'A set-off agreement voided, with the reason (slice LW.1). Insert-only. A voided agreement backs no new set-off, and a draft run''s set-off against it is refused at approval.';

create function private.set_off_agreements_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'Set-off agreements are kept as written. Void one and record a new one.'
      using errcode = 'MLYA5';
  end if;
  new.created_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function private.set_off_agreements_guard() from public, anon, authenticated;

create trigger worker_set_off_agreements_guard before insert or update or delete
  on public.worker_set_off_agreements
  for each row execute function private.set_off_agreements_guard();
alter table public.worker_set_off_agreements enable always trigger worker_set_off_agreements_guard;
create trigger worker_set_off_agreements_no_truncate before truncate on public.worker_set_off_agreements
  for each statement execute function private.payroll_tax_records_no_truncate();
alter table public.worker_set_off_agreements enable always trigger worker_set_off_agreements_no_truncate;
create trigger worker_set_off_agreement_voids_guard before insert or update or delete
  on public.worker_set_off_agreement_voids
  for each row execute function private.set_off_agreements_guard();
alter table public.worker_set_off_agreement_voids enable always trigger worker_set_off_agreement_voids_guard;
create trigger worker_set_off_agreement_voids_no_truncate before truncate
  on public.worker_set_off_agreement_voids
  for each statement execute function private.payroll_tax_records_no_truncate();
alter table public.worker_set_off_agreement_voids enable always trigger worker_set_off_agreement_voids_no_truncate;

alter table public.worker_set_off_agreements enable row level security;
alter table public.worker_set_off_agreement_voids enable row level security;
create policy worker_set_off_agreements_select on public.worker_set_off_agreements
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'hr', 'finance'])));
create policy worker_set_off_agreement_voids_select on public.worker_set_off_agreement_voids
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'hr', 'finance'])));
revoke all on table public.worker_set_off_agreements from anon, authenticated, service_role;
revoke all on table public.worker_set_off_agreement_voids from anon, authenticated, service_role;
grant select on table public.worker_set_off_agreements to authenticated, service_role;
grant select on table public.worker_set_off_agreement_voids to authenticated, service_role;

-- CR.4: the four tables are Payroll's (read and write).
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('payroll_annual_working_days', '{payroll}', '{payroll}', null, false, null),
  ('set_off_agreement_files', '{payroll}', '{payroll}', null, false, null),
  ('worker_set_off_agreements', '{payroll}', '{payroll}', null, false, null),
  ('worker_set_off_agreement_voids', '{payroll}', '{payroll}', null, false, null);

do $$
declare
  t text;
begin
  foreach t in array array[
    'payroll_annual_working_days', 'set_off_agreement_files', 'worker_set_off_agreements',
    'worker_set_off_agreement_voids'
  ] loop
    execute format(
      'create trigger %I after insert on public.%I referencing new table as new_rows '
      'for each statement execute function private.area_write_guard()',
      t || '_area_ins', t);
    execute format(
      'create trigger %I after update on public.%I '
      'referencing old table as old_rows new table as new_rows '
      'for each statement execute function private.area_write_guard()',
      t || '_area_upd', t);
    execute format(
      'create trigger %I after delete on public.%I referencing old table as old_rows '
      'for each statement execute function private.area_write_guard()',
      t || '_area_del', t);
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_ins');
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_upd');
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_del');
    execute format(
      'create policy %I on public.%I as restrictive for select to authenticated '
      'using (organisation_id not in (select private.hidden_all_area_org_ids(array[''payroll''])))',
      t || '_area', t);
  end loop;
end;
$$;

-- Records an agreement (owner or HR with Payroll shown), with the scan the server recorded, if
-- any: the same worker's and not used by another agreement. Signed today or before. Audited.
create function private.add_set_off_agreement(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_kind text,
  p_signed_on date,
  p_description text,
  p_file_id uuid default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_description text := private.tax_clean_text(p_description, 200);
  v_id uuid := gen_random_uuid();
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner or HR can record a set-off agreement.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['payroll']);
  if p_kind is null or p_kind not in ('loan', 'advance', 'property') then
    raise exception 'Choose a loan, an advance or company property.' using errcode = '22023';
  end if;
  if p_signed_on is null or p_signed_on < '2000-01-01'
    or p_signed_on > private.org_today(p_organisation_id) then
    raise exception 'Enter the date the worker signed it, today or earlier.' using errcode = '22023';
  end if;
  if v_description is null or private.has_personal_number(v_description) then
    raise exception 'Say what it covers in up to 200 characters, with no web addresses or personal numbers.'
      using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = p_worker_id
  ) then
    raise exception 'That person wasn''t found.' using errcode = 'MLSO2';
  end if;
  if p_file_id is not null and not exists (
    select 1 from public.set_off_agreement_files f
    where f.organisation_id = p_organisation_id and f.id = p_file_id and f.worker_id = p_worker_id
  ) then
    raise exception 'That scan isn''t this worker''s. Choose it again.' using errcode = 'MLSOF';
  end if;
  if p_file_id is not null and exists (
    select 1 from public.worker_set_off_agreements a where a.file_id = p_file_id
  ) then
    raise exception 'That scan is already on another agreement. Choose it again.' using errcode = 'MLSOF';
  end if;
  perform set_config('metalira.audit_channel', 'web', true);
  insert into public.worker_set_off_agreements (
    id, organisation_id, worker_id, kind, signed_on, description, file_id, attested_by
  ) values (
    v_id, p_organisation_id, p_worker_id, p_kind, p_signed_on, v_description, p_file_id, v_uid
  );
  perform private.log_audit_impl(
    p_organisation_id, 'payroll.set_off_agreement_added', 'worker_set_off_agreements', v_id, null,
    jsonb_build_object(
      'worker_id', p_worker_id, 'kind', p_kind, 'signed_on', p_signed_on,
      'description', v_description, 'file_id', p_file_id
    ),
    null
  );
  return v_id;
end;
$$;

revoke all on function private.add_set_off_agreement(uuid, uuid, text, date, text, uuid) from public, anon;
grant execute on function private.add_set_off_agreement(uuid, uuid, text, date, text, uuid) to authenticated;

create function public.add_set_off_agreement(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_kind text,
  p_signed_on date,
  p_description text,
  p_file_id uuid default null
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.add_set_off_agreement(
    p_organisation_id, p_worker_id, p_kind, p_signed_on, p_description, p_file_id
  )
$$;

revoke all on function public.add_set_off_agreement(uuid, uuid, text, date, text, uuid) from public, anon;
grant execute on function public.add_set_off_agreement(uuid, uuid, text, date, text, uuid) to authenticated;

-- Voids an agreement with a reason (owner or HR with Payroll shown). Posted payslips that set off
-- against it stay as they are; a draft's set-off against it is refused at approval (MLSO6).
create function private.void_set_off_agreement(
  p_organisation_id uuid,
  p_agreement_id uuid,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_reason text := private.tax_clean_text(p_reason, 500);
  v_agreement public.worker_set_off_agreements%rowtype;
  v_id uuid := gen_random_uuid();
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner or HR can void a set-off agreement.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['payroll']);
  if v_reason is null or private.has_personal_number(v_reason) then
    raise exception 'Give a reason of up to 500 characters, with no web addresses or personal numbers.'
      using errcode = '22023';
  end if;
  select a.* into v_agreement from public.worker_set_off_agreements a
  where a.organisation_id = p_organisation_id and a.id = p_agreement_id
  for update;
  if v_agreement.id is null then
    raise exception 'That agreement wasn''t found.' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.worker_set_off_agreement_voids v where v.agreement_id = p_agreement_id
  ) then
    raise exception 'That agreement is already voided.' using errcode = 'MLSO2';
  end if;
  perform set_config('metalira.audit_channel', 'web', true);
  insert into public.worker_set_off_agreement_voids (id, organisation_id, agreement_id, reason, voided_by)
  values (v_id, p_organisation_id, p_agreement_id, v_reason, v_uid);
  perform private.log_audit_impl(
    p_organisation_id, 'payroll.set_off_agreement_voided', 'worker_set_off_agreements',
    p_agreement_id, null,
    jsonb_build_object('worker_id', v_agreement.worker_id, 'kind', v_agreement.kind),
    v_reason
  );
  return v_id;
end;
$$;

revoke all on function private.void_set_off_agreement(uuid, uuid, text) from public, anon;
grant execute on function private.void_set_off_agreement(uuid, uuid, text) to authenticated;

create function public.void_set_off_agreement(
  p_organisation_id uuid,
  p_agreement_id uuid,
  p_reason text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.void_set_off_agreement(p_organisation_id, p_agreement_id, p_reason)
$$;

revoke all on function public.void_set_off_agreement(uuid, uuid, text) from public, anon;
grant execute on function public.void_set_off_agreement(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. A set-off on a final payslip
-- ---------------------------------------------------------------------------------------------

alter table public.payroll_adjustments
  add column set_off_agreement_id uuid,
  add column set_off_series_id uuid,
  add column set_off_instalments integer
    constraint payroll_adjustments_set_off_instalments_range check (set_off_instalments between 1 and 60),
  add constraint payroll_adjustments_set_off_agreement_fkey foreign key (organisation_id, set_off_agreement_id)
    references public.worker_set_off_agreements (organisation_id, id),
  add constraint payroll_adjustments_set_off_shape check (
    (set_off_series_id is null) = (set_off_instalments is null)
    and (set_off_series_id is null or set_off_agreement_id is not null)
    and (set_off_agreement_id is null or (kind = 'deduction' and instalment_count = 1))
  );

comment on column public.payroll_adjustments.set_off_agreement_id is
  'Slice LW.1: the written agreement a final payslip''s set-off deduction relies on (loan, advance or company property).';
comment on column public.payroll_adjustments.set_off_series_id is
  'Slice LW.1: the loan''s or advance''s recurring deduction series whose remaining instalments this one deduction sets off.';

-- What is left of a recurring deduction series: the instalments not on a standing run (not
-- reversed, not discarded) and not already set off. No role check: only definers call it.
create function private.set_off_series_left(p_organisation_id uuid, p_series_id uuid, p_skip_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with standing as (
    select a.*
    from public.payroll_adjustments a
    join public.payroll_runs r on r.organisation_id = a.organisation_id and r.id = a.run_id
    where a.organisation_id = p_organisation_id
      and r.status <> 'reversed' and r.kind <> 'reversal' and r.discarded_at is null
      and a.id is distinct from p_skip_id
  ),
  series as (
    select s.* from standing s where s.series_id = p_series_id and s.set_off_agreement_id is null
  ),
  last as (
    select s.* from series s order by s.instalment_number desc, s.created_at desc limit 1
  )
  select jsonb_build_object(
    'worker_id', l.worker_id,
    'kind', l.kind,
    'label', l.label,
    'instalment_kobo', l.amount_kobo::text,
    'instalment_count', l.instalment_count,
    'on_runs', (select count(distinct s.instalment_number) from series s),
    'set_off', coalesce((
      select sum(s.set_off_instalments) from standing s where s.set_off_series_id = p_series_id
    ), 0),
    'left', greatest(
      l.instalment_count
      - (select count(distinct s.instalment_number) from series s)
      - coalesce((
        select sum(s.set_off_instalments) from standing s where s.set_off_series_id = p_series_id
      ), 0),
      0
    )
  )
  from last l
$$;

revoke all on function private.set_off_series_left(uuid, uuid, uuid) from public, anon, authenticated;

-- Adds a set-off to a leaver's final pay (payroll preparer, a final-pay run that is a draft, the
-- worker on it), against a live agreement of the same worker:
-- - loan or advance: p_series_id names the worker's recurring deduction series; the deduction is
--   the instalments left × the last instalment's amount, and p_amount_kobo must equal it (MLSO4);
-- - property: p_amount_kobo and p_label as entered, no series.
create function private.add_final_set_off(
  p_organisation_id uuid,
  p_run_id uuid,
  p_worker_id uuid,
  p_agreement_id uuid,
  p_series_id uuid,
  p_amount_kobo text,
  p_label text,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payroll_preparer(p_organisation_id);
  v_run public.payroll_runs%rowtype;
  v_agreement public.worker_set_off_agreements%rowtype;
  v_reason text := private.tax_clean_text(p_reason, 500);
  v_label text;
  v_amount bigint;
  v_left jsonb;
  v_count integer;
  v_id uuid := gen_random_uuid();
begin
  if p_amount_kobo is null or p_amount_kobo !~ '^[0-9]{1,12}$' then
    raise exception 'The amount is whole kobo, above ₦0 and at most ₦1,000,000,000.' using errcode = '22023';
  end if;
  v_amount := p_amount_kobo::bigint;
  if v_amount <= 0 or v_amount > 100000000000 then
    raise exception 'The amount is above ₦0 and at most ₦1,000,000,000.' using errcode = '22023';
  end if;
  if v_reason is null or private.has_personal_number(v_reason) then
    raise exception 'Give a reason of up to 500 characters, with no web addresses or personal numbers.'
      using errcode = '22023';
  end if;

  v_run := private.payroll_lock_run(p_organisation_id, p_run_id);
  if v_run.kind <> 'off_cycle' or v_run.off_cycle_reason is distinct from 'final_pay'
    or v_run.status <> 'draft' or v_run.discarded_at is not null then
    raise exception 'A set-off goes only on a final-pay run that is a draft.' using errcode = 'MLSO1';
  end if;
  if not private.payroll_run_has_worker(p_organisation_id, p_run_id, p_worker_id) then
    raise exception 'That worker isn''t on this final-pay run.' using errcode = 'MLSO1';
  end if;

  select a.* into v_agreement from public.worker_set_off_agreements a
  where a.organisation_id = p_organisation_id and a.id = p_agreement_id;
  if v_agreement.id is null or v_agreement.worker_id <> p_worker_id or exists (
    select 1 from public.worker_set_off_agreement_voids v where v.agreement_id = p_agreement_id
  ) then
    raise exception 'That agreement isn''t this worker''s, or it was voided.' using errcode = 'MLSO2';
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  if v_agreement.kind in ('loan', 'advance') then
    if p_series_id is null then
      raise exception 'Choose the loan or advance being repaid.' using errcode = 'MLSO3';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('payroll_series:' || p_series_id::text, 0));
    v_left := private.set_off_series_left(p_organisation_id, p_series_id, null);
    if v_left is null or (v_left ->> 'worker_id')::uuid <> p_worker_id
      or v_left ->> 'kind' <> 'deduction' or (v_left ->> 'instalment_count')::integer < 2 then
      raise exception 'That isn''t one of this worker''s recurring deductions.' using errcode = 'MLSO3';
    end if;
    if (v_left ->> 'set_off')::integer > 0 then
      raise exception 'This loan or advance is already set off on another run.' using errcode = 'MLSO5';
    end if;
    v_count := (v_left ->> 'left')::integer;
    if v_count < 1 then
      raise exception 'Nothing is left of that loan or advance.' using errcode = 'MLSO3';
    end if;
    if v_amount <> v_count * (v_left ->> 'instalment_kobo')::bigint then
      raise exception 'The amount left is out of date. Reload the page and try again.'
        using errcode = 'MLSO4';
    end if;
    v_label := left(
      'Set-off: ' || (v_left ->> 'label') || ', ' || v_count
        || case when v_count = 1 then ' instalment left' else ' instalments left' end,
      80
    );
    insert into public.payroll_adjustments (
      id, organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable, taxable,
      series_id, instalment_number, instalment_count, reason, created_by,
      set_off_agreement_id, set_off_series_id, set_off_instalments
    ) values (
      v_id, p_organisation_id, p_run_id, p_worker_id, 'deduction', v_label, v_amount, false, false,
      v_id, 1, 1, v_reason, v_uid, p_agreement_id, p_series_id, v_count
    );
  else
    if p_series_id is not null then
      raise exception 'A property set-off is one amount, not a recurring deduction.' using errcode = 'MLSO3';
    end if;
    v_label := private.tax_clean_text(p_label, 70);
    if v_label is null then
      raise exception 'Name the property in up to 70 characters, with no web addresses.' using errcode = '22023';
    end if;
    v_label := 'Set-off: ' || v_label;
    insert into public.payroll_adjustments (
      id, organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable, taxable,
      series_id, instalment_number, instalment_count, reason, created_by, set_off_agreement_id
    ) values (
      v_id, p_organisation_id, p_run_id, p_worker_id, 'deduction', v_label, v_amount, false, false,
      v_id, 1, 1, v_reason, v_uid, p_agreement_id
    );
  end if;

  update public.payroll_runs r set needs_recalculation = true where r.id = p_run_id;
  perform private.log_audit_impl(
    p_organisation_id, 'payroll.set_off_added', 'payroll_runs', p_run_id, null,
    jsonb_build_object(
      'adjustment_id', v_id, 'worker_id', p_worker_id, 'agreement_id', p_agreement_id,
      'kind', v_agreement.kind, 'series_id', p_series_id, 'instalments', v_count,
      'amount_kobo', v_amount::text, 'label', v_label
    ),
    v_reason
  );
  return v_id;
end;
$$;

revoke all on function private.add_final_set_off(uuid, uuid, uuid, uuid, uuid, text, text, text) from public, anon;
grant execute on function private.add_final_set_off(uuid, uuid, uuid, uuid, uuid, text, text, text) to authenticated;

create function public.add_final_set_off(
  p_organisation_id uuid,
  p_run_id uuid,
  p_worker_id uuid,
  p_agreement_id uuid,
  p_series_id uuid,
  p_amount_kobo text,
  p_label text,
  p_reason text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.add_final_set_off(
    p_organisation_id, p_run_id, p_worker_id, p_agreement_id, p_series_id, p_amount_kobo,
    p_label, p_reason
  )
$$;

revoke all on function public.add_final_set_off(uuid, uuid, uuid, uuid, uuid, text, text, text) from public, anon;
grant execute on function public.add_final_set_off(uuid, uuid, uuid, uuid, uuid, text, text, text) to authenticated;

-- A carried instalment of a series already set off is refused (MLSO5): the rest of the loan is
-- on the final payslip. Under the series' lock (payroll_adjustments_series_once takes it first).
create function private.payroll_adjustments_set_off_series_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.set_off_agreement_id is null and new.instalment_count > 1 and exists (
    select 1
    from public.payroll_adjustments a
    join public.payroll_runs r on r.organisation_id = a.organisation_id and r.id = a.run_id
    where a.organisation_id = new.organisation_id and a.set_off_series_id = new.series_id
      and r.status <> 'reversed' and r.kind <> 'reversal' and r.discarded_at is null
  ) then
    raise exception 'The rest of this loan or advance is set off on a final payslip.' using errcode = 'MLSO5';
  end if;
  return new;
end;
$$;

revoke all on function private.payroll_adjustments_set_off_series_check() from public, anon, authenticated;

create trigger payroll_adjustments_set_off_series_check before insert on public.payroll_adjustments
  for each row execute function private.payroll_adjustments_set_off_series_check();
alter table public.payroll_adjustments enable always trigger payroll_adjustments_set_off_series_check;

-- ---------------------------------------------------------------------------------------------
-- 4. Leave in lieu on the annual working days
-- ---------------------------------------------------------------------------------------------

alter table public.payroll_final_pay_items
  add column annual_working_days integer
    constraint payroll_final_pay_items_annual_days_range check (annual_working_days between 200 and 366);

comment on column public.payroll_final_pay_items.annual_working_days is
  'Slice LW.1: leave in lieu on a monthly basic, the annual working days it was worked out on (days × basic × 12 ÷ these days, half up). Items before LW.1 keep divisor_days instead.';

-- A leave item with a basic has either the divisor (before LW.1) or the annual working days; a
-- notice item has the divisor; other items neither.
alter table public.payroll_final_pay_items drop constraint payroll_final_pay_items_shape;
alter table public.payroll_final_pay_items add constraint payroll_final_pay_items_shape check (
  (item_type in ('leave_in_lieu', 'notice_in_lieu')) = (days is not null)
  and (item_type = 'leave_in_lieu' or prefill_days is null)
  and (item_type in ('leave_in_lieu', 'notice_in_lieu')
    or (basic_monthly_kobo is null and divisor_days is null and computed_kobo is null))
  and ((basic_monthly_kobo is null) = (computed_kobo is null))
  and (item_type = 'leave_in_lieu' or annual_working_days is null)
  and (
    case when item_type = 'leave_in_lieu' then
      (basic_monthly_kobo is null) = (divisor_days is null and annual_working_days is null)
      and (divisor_days is null or annual_working_days is null)
    else (basic_monthly_kobo is null) = (divisor_days is null) end
  )
  and (item_type = 'notice_in_lieu' or not part_of_settlement)
  and (
    (item_type = 'loss_of_office' or part_of_settlement)
      = (exempt_cap_kobo is not null and exempt_used_kobo is not null)
  )
  and (item_type = 'loss_of_office' or part_of_settlement or exempt_kobo = 0)
);


-- 20261122280000_payroll_fixup2.sql's private.payroll_leave_in_lieu (its latest version), without
-- the 6-month bar (marked "Slice LW.1"). The grants stand.
create or replace function private.payroll_leave_in_lieu(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_start date,
  p_end date,
  p_run_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_type uuid;
  v_year integer := extract(year from p_end)::integer;
  v_entitlement integer;
  v_months integer;
  v_service integer;
  v_taken integer;
  v_elsewhere integer;
  v_days integer;
begin
  select t.id into v_type from public.leave_types t
  where t.organisation_id = p_organisation_id and t.code = 'annual' and t.status = 'active';
  if v_type is null then
    return null;
  end if;
  select e.days_per_year into v_entitlement
  from public.leave_entitlements e
  where e.organisation_id = p_organisation_id and e.leave_type_id = v_type
    and e.effective_from <= p_end and (e.effective_to is null or e.effective_to >= p_end)
  order by e.effective_from desc
  limit 1;
  v_entitlement := coalesce(v_entitlement, 0);
  v_service := private.payroll_complete_months(p_start, p_end);
  v_months := private.payroll_complete_months(greatest(p_start, make_date(v_year, 1, 1)), p_end);
  select greatest(-coalesce(sum(l.days), 0), 0)::integer into v_taken
  from public.leave_ledger l
  where l.organisation_id = p_organisation_id and l.worker_id = p_worker_id
    and l.leave_type_id = v_type and l.leave_year = v_year
    and l.kind in ('taken', 'returned');
  -- Slice 5.10: leave in lieu already on another standing final-pay run.
  select coalesce(sum(i.days), 0)::integer into v_elsewhere
  from public.payroll_final_pay_items i
  join public.payroll_runs ir on ir.organisation_id = i.organisation_id and ir.id = i.run_id
  where i.organisation_id = p_organisation_id and i.worker_id = p_worker_id
    and i.item_type = 'leave_in_lieu'
    and ir.id is distinct from p_run_id
    and ir.status <> 'reversed' and ir.kind <> 'reversal' and ir.discarded_at is null
    -- The same leave year: a run whose period ends in it (money review round 2, L-B).
    and extract(year from ir.period_end)::integer = v_year;
  -- Slice LW.1 (the employment lawyer's follow-up answer 7, 4 Dec 2026): no 6-month bar. Under
  -- Labour Act s.18(1) and s.18(4) a leaver before 12 months is paid strictly pro rata, whatever
  -- the length of service. service_months stays in the result for the form.
  v_days := greatest(floor(v_entitlement * v_months / 12.0)::integer - v_taken - v_elsewhere, 0);
  return jsonb_build_object(
    'entitlement_days', v_entitlement, 'months_in_year', v_months, 'taken_days', v_taken,
    'service_months', v_service, 'paid_elsewhere_days', v_elsewhere, 'days', v_days,
    'year', v_year
  );
end;
$$;


-- 20261122280000_payroll_fixup2.sql's private.payroll_final_pay_prefill (its latest version), with
-- annual_working_days added (marked "Slice LW.1"). The grants and the public wrapper stand.
create or replace function private.payroll_final_pay_prefill(p_organisation_id uuid, p_run_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_run public.payroll_runs%rowtype;
  v_out jsonb;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr', 'finance']) then
    raise exception 'Only an owner, HR or Finance can read payroll.' using errcode = '42501';
  end if;
  select r.* into v_run from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.id = p_run_id;
  if v_run.id is null then
    raise exception 'That payroll run wasn''t found.' using errcode = 'P0002';
  end if;
  select coalesce(jsonb_agg(x.doc order by x.worker_id), '[]'::jsonb) into v_out
  from (
    select w.id as worker_id, jsonb_build_object(
      'worker_id', w.id,
      'start_date', w.start_date,
      'end_date', coalesce(w.end_date, v_run.period_end),
      'basic_monthly_kobo', (
        select case when pr.pay_type = 'monthly' then pr.basic_kobo::text end
        from public.pay_rates pr
        where pr.organisation_id = p_organisation_id and pr.worker_id = w.id
          and pr.effective_from <= coalesce(w.end_date, v_run.period_end)
          and (pr.effective_to is null or pr.effective_to >= coalesce(w.end_date, v_run.period_end))
        order by pr.effective_from desc
        limit 1
      ),
      'divisor_days', o.hourly_rate_divisor_days,
      -- Slice LW.1: leave in lieu is worked out on the annual working days in force on the last day.
      'annual_working_days', private.annual_working_days_on(
        p_organisation_id, coalesce(w.end_date, v_run.period_end)
      ),
      -- Slice 5.10: less leave in lieu on other standing runs.
      'leave', private.payroll_leave_in_lieu(
        p_organisation_id, w.id, w.start_date, coalesce(w.end_date, v_run.period_end), p_run_id
      ),
      'exempt_cap_kobo', private.payroll_exempt_cap(p_organisation_id, v_run)::text,
      'exempt_used_kobo', (
        select coalesce(sum(i.exempt_kobo), 0)::text
        from public.payroll_final_pay_items i
        join public.payroll_runs ir on ir.organisation_id = i.organisation_id and ir.id = i.run_id
        where i.organisation_id = p_organisation_id and i.worker_id = w.id
          and ir.status <> 'reversed' and ir.kind <> 'reversal' and ir.discarded_at is null
      ),
      -- Slice 5.10: the item types already on another standing run.
      'other_run_item_types', coalesce((
        select jsonb_agg(distinct i.item_type)
        from public.payroll_final_pay_items i
        join public.payroll_runs ir on ir.organisation_id = i.organisation_id and ir.id = i.run_id
        where i.organisation_id = p_organisation_id and i.worker_id = w.id
          and ir.id <> p_run_id
          and ir.status <> 'reversed' and ir.kind <> 'reversal' and ir.discarded_at is null
      ), '[]'::jsonb)
    ) as doc
    from public.payroll_run_workers rw
    join public.workers w on w.organisation_id = rw.organisation_id and w.id = rw.worker_id
    join public.organisations o on o.id = p_organisation_id
    where rw.organisation_id = p_organisation_id and rw.run_id = p_run_id
  ) x;
  return v_out;
end;
$$;


-- 20261122280000_payroll_fixup2.sql's private.add_final_pay_item (its latest version), with leave
-- in lieu worked out on the annual working days (marked "Slice LW.1"): days × basic × 12 ÷ the
-- days, rounded half up once, the days stored on the item. Notice pay is unchanged. The grants
-- and the public wrapper stand.
create or replace function private.add_final_pay_item(
  p_organisation_id uuid,
  p_run_id uuid,
  p_worker_id uuid,
  p_item_type text,
  p_amount_kobo text,
  p_reason text,
  p_days integer default null,
  p_computed_kobo text default null,
  p_exempt_kobo text default null,
  p_part_of_settlement boolean default false,
  p_change_reason text default null,
  p_further_reason text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payroll_preparer(p_organisation_id);
  v_run public.payroll_runs%rowtype;
  v_reason text := private.tax_clean_text(p_reason, 500);
  v_change text;
  v_further text;
  v_amount bigint;
  v_end date;
  v_basic bigint;
  v_divisor integer;
  v_annual integer;
  v_computed bigint;
  v_balance integer;
  v_leave jsonb;
  v_settlement boolean := coalesce(p_part_of_settlement, false) and p_item_type = 'notice_in_lieu';
  v_exempting boolean;
  v_cap bigint;
  v_used bigint;
  v_room bigint;
  v_exempt bigint := 0;
  v_id uuid := gen_random_uuid();
  v_adj uuid;
  v_base text;
begin
  if p_item_type is null
    or p_item_type not in ('leave_in_lieu', 'notice_in_lieu', 'gratuity', 'loss_of_office') then
    raise exception 'Choose the kind of final-pay item.' using errcode = '22023';
  end if;
  if p_amount_kobo is null or p_amount_kobo !~ '^[0-9]{1,12}$' then
    raise exception 'The amount is whole kobo, above ₦0 and at most ₦1,000,000,000.' using errcode = '22023';
  end if;
  v_amount := p_amount_kobo::bigint;
  if v_amount <= 0 or v_amount > 100000000000 then
    raise exception 'The amount is above ₦0 and at most ₦1,000,000,000.' using errcode = '22023';
  end if;
  if v_reason is null or private.has_personal_number(v_reason) then
    raise exception 'Give a reason of up to 500 characters, with no web addresses or personal numbers.'
      using errcode = '22023';
  end if;
  if p_change_reason is not null and btrim(p_change_reason) <> '' then
    v_change := private.tax_clean_text(p_change_reason, 500);
    if v_change is null or private.has_personal_number(v_change) then
      raise exception 'Give the reason for the change in up to 500 characters, with no web addresses or personal numbers.'
        using errcode = '22023';
    end if;
  end if;
  -- Slice 5.10: why a further item of the same type.
  if p_further_reason is not null and btrim(p_further_reason) <> '' then
    v_further := private.tax_clean_text(p_further_reason, 500);
    if v_further is null or private.has_personal_number(v_further) then
      raise exception 'Say why this is a further item in up to 500 characters, with no web addresses or personal numbers.'
        using errcode = '22023';
    end if;
  end if;
  if p_item_type in ('leave_in_lieu', 'notice_in_lieu') then
    if p_days is null or p_days not between 1 and 366 then
      raise exception 'Enter the days, 1 to 366.' using errcode = '22023';
    end if;
  elsif p_days is not null then
    raise exception 'Days are only for leave and notice pay.' using errcode = '22023';
  end if;

  v_run := private.payroll_lock_run(p_organisation_id, p_run_id);
  if v_run.kind <> 'off_cycle' or v_run.off_cycle_reason is distinct from 'final_pay'
    or v_run.status <> 'draft' or v_run.discarded_at is not null then
    raise exception 'Final-pay items go only on a final-pay run that is a draft.' using errcode = 'MLTB1';
  end if;
  select coalesce(w.end_date, v_run.period_end) into v_end
  from public.payroll_run_workers rw
  join public.workers w on w.organisation_id = rw.organisation_id and w.id = rw.worker_id
  where rw.organisation_id = p_organisation_id and rw.run_id = p_run_id
    and rw.worker_id = p_worker_id;
  if v_end is null then
    raise exception 'That worker isn''t on this final-pay run.' using errcode = 'MLTB2';
  end if;
  perform set_config('metalira.audit_channel', 'web', true);
  -- One worker's exemption at a time, across runs.
  perform pg_advisory_xact_lock(
    hashtextextended('payroll_final_pay:' || p_organisation_id::text || ':' || p_worker_id::text, 0)
  );

  -- Slice 5.10 (money review round 2, M1): under the worker's lock, so two runs can't both pass.
  if v_further is null and exists (
    select 1
    from public.payroll_final_pay_items i
    join public.payroll_runs ir on ir.organisation_id = i.organisation_id and ir.id = i.run_id
    where i.organisation_id = p_organisation_id and i.worker_id = p_worker_id
      and i.item_type = p_item_type and ir.id <> p_run_id
      and ir.status <> 'reversed' and ir.kind <> 'reversal' and ir.discarded_at is null
  ) then
    raise exception 'This worker already has this kind of final-pay item on another run. If this is a further item, not the same one again, say why.'
      using errcode = 'MLFZ1';
  end if;

  if p_item_type in ('leave_in_lieu', 'notice_in_lieu') then
    select case when pr.pay_type = 'monthly' then pr.basic_kobo end into v_basic
    from public.pay_rates pr
    where pr.organisation_id = p_organisation_id and pr.worker_id = p_worker_id
      and pr.effective_from <= v_end and (pr.effective_to is null or pr.effective_to >= v_end)
    order by pr.effective_from desc
    limit 1;
    if v_basic is not null then
      if p_item_type = 'leave_in_lieu' then
        -- Slice LW.1 (employment lawyer, answer 7): unused days ÷ annual working days × annual
        -- basic (basic × 12), rounded half up once.
        v_annual := private.annual_working_days_on(p_organisation_id, v_end);
        v_computed := (2 * p_days::bigint * v_basic * 12 + v_annual) / (2 * v_annual);
      else
        select o.hourly_rate_divisor_days into v_divisor
        from public.organisations o where o.id = p_organisation_id;
        -- The check of the server's figure: days x basic ÷ divisor, rounded half up once.
        v_computed := (2 * p_days::bigint * v_basic + v_divisor) / (2 * v_divisor);
      end if;
      if p_computed_kobo is distinct from v_computed::text then
        raise exception 'The pre-filled amount is out of date. Reload the page and try again.'
          using errcode = 'MLTB5';
      end if;
    elsif p_computed_kobo is not null then
      raise exception 'The pre-filled amount is out of date. Reload the page and try again.'
        using errcode = 'MLTB5';
    end if;
    if p_item_type = 'leave_in_lieu' then
      -- Slice 5.10: the pre-fill net of leave in lieu on other standing runs.
      select private.payroll_leave_in_lieu(p_organisation_id, w.id, w.start_date, v_end, p_run_id)
      into v_leave
      from public.workers w
      where w.organisation_id = p_organisation_id and w.id = p_worker_id;
      v_balance := (v_leave ->> 'days')::integer;
    end if;
    if v_change is null and (
      v_computed is null or v_amount <> v_computed
      or (p_item_type = 'leave_in_lieu' and (v_balance is null or p_days <> v_balance))
    ) then
      raise exception 'The days or amount differ from the pre-filled figure. Give the reason for the change.'
        using errcode = 'MLTB4';
    end if;
  elsif p_computed_kobo is not null then
    raise exception 'Only leave and notice pay are pre-filled.' using errcode = '22023';
  end if;

  v_exempting := p_item_type = 'loss_of_office' or v_settlement;
  if v_exempting then
    v_cap := private.payroll_exempt_cap(p_organisation_id, v_run);
    select coalesce(sum(i.exempt_kobo), 0) into v_used
    from public.payroll_final_pay_items i
    join public.payroll_runs ir on ir.organisation_id = i.organisation_id and ir.id = i.run_id
    where i.organisation_id = p_organisation_id and i.worker_id = p_worker_id
      and ir.status <> 'reversed' and ir.kind <> 'reversal' and ir.discarded_at is null;
    v_room := greatest(v_cap - v_used, 0);
    v_exempt := least(v_amount, v_room);
    if p_exempt_kobo is distinct from v_exempt::text then
      raise exception 'The exempt part is out of date. Reload the page and try again.'
        using errcode = 'MLTB5';
    end if;
  elsif p_exempt_kobo is not null and p_exempt_kobo <> '0' then
    raise exception 'Only a loss-of-office payment has an exempt part.' using errcode = '22023';
  end if;

  insert into public.payroll_final_pay_items (
    id, organisation_id, run_id, worker_id, item_type, days, prefill_days, basic_monthly_kobo,
    divisor_days, computed_kobo, amount_kobo, exempt_kobo, exempt_cap_kobo, exempt_used_kobo,
    part_of_settlement, reason, change_reason, created_by, further_reason, annual_working_days
  )
  values (
    v_id, p_organisation_id, p_run_id, p_worker_id, p_item_type, p_days,
    case when p_item_type = 'leave_in_lieu' then v_balance end,
    v_basic, v_divisor, v_computed, v_amount, v_exempt,
    case when v_exempting then v_cap end, case when v_exempting then v_used end,
    v_settlement, v_reason, v_change, v_uid, v_further, v_annual
  );

  -- The label the screen shows (src/lib/payroll/final-pay.ts finalPayLabel).
  v_base := case p_item_type
    when 'leave_in_lieu' then 'Pay in lieu of untaken leave, ' || p_days
      || case when p_days = 1 then ' day' else ' days' end
    when 'notice_in_lieu' then 'Pay in lieu of notice, ' || p_days
      || case when p_days = 1 then ' day' else ' days' end
    when 'gratuity' then 'Gratuity'
    else 'Redundancy or loss-of-office compensation'
  end;
  if not v_exempting then
    v_adj := gen_random_uuid();
    insert into public.payroll_adjustments (
      id, organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable, taxable,
      series_id, instalment_number, instalment_count, reason, created_by, final_pay_item_id
    )
    values (
      v_adj, p_organisation_id, p_run_id, p_worker_id, 'earning', v_base, v_amount, false, true,
      v_adj, 1, 1, v_reason, v_uid, v_id
    );
  else
    if v_exempt > 0 then
      v_adj := gen_random_uuid();
      insert into public.payroll_adjustments (
        id, organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable, taxable,
        series_id, instalment_number, instalment_count, reason, created_by, final_pay_item_id
      )
      values (
        v_adj, p_organisation_id, p_run_id, p_worker_id, 'earning', v_base || ', exempt part',
        v_exempt, false, false, v_adj, 1, 1, v_reason, v_uid, v_id
      );
    end if;
    if v_amount > v_exempt then
      v_adj := gen_random_uuid();
      insert into public.payroll_adjustments (
        id, organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable, taxable,
        series_id, instalment_number, instalment_count, reason, created_by, final_pay_item_id
      )
      values (
        v_adj, p_organisation_id, p_run_id, p_worker_id, 'earning', v_base || ', taxable part',
        v_amount - v_exempt, false, true, v_adj, 1, 1, v_reason, v_uid, v_id
      );
    end if;
  end if;

  update public.payroll_runs r set needs_recalculation = true where r.id = p_run_id;
  perform private.log_audit_impl(
    p_organisation_id, 'payroll.final_pay_item_added', 'payroll_runs', p_run_id, null,
    jsonb_build_object(
      'item_id', v_id, 'worker_id', p_worker_id, 'item_type', p_item_type, 'days', p_days,
      'amount_kobo', v_amount::text, 'exempt_kobo', v_exempt::text,
      'computed_kobo', v_computed::text, 'prefill_days', v_balance,
      'part_of_settlement', v_settlement, 'change_reason', v_change,
      'further_reason', v_further, 'annual_working_days', v_annual, 'divisor_days', v_divisor
    ),
    v_reason
  );
  return v_id;
end;
$$;


-- ---------------------------------------------------------------------------------------------
-- 5. The overpayment window, measured back from the deducting run's pay date
-- ---------------------------------------------------------------------------------------------

-- 20261122230000_payroll_adviser_engine.sql's private.add_payroll_correction (its latest
-- version), with the window measured from this run's pay date (marked "Slice LW.1"). The grants
-- and the public wrapper stand.
create or replace function private.add_payroll_correction(
  p_organisation_id uuid,
  p_run_id uuid,
  p_payslip_id uuid,
  p_kind text,
  p_label text,
  p_amount_kobo text,
  p_pensionable boolean,
  p_reason text,
  p_repeat boolean default false
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payroll_preparer(p_organisation_id);
  v_run public.payroll_runs%rowtype;
  v_label text := private.tax_clean_text(p_label, 80);
  v_reason text := private.tax_clean_text(p_reason, 500);
  v_id uuid := gen_random_uuid();
  v_amount bigint;
  v_worker uuid;
  v_paid_on date;
  v_max_months integer;
begin
  if p_amount_kobo is null or p_amount_kobo !~ '^[0-9]{1,12}$' then
    raise exception 'The amount is whole kobo, above ₦0 and at most ₦1,000,000,000.' using errcode = '22023';
  end if;
  v_amount := p_amount_kobo::bigint;
  if p_kind is null or p_kind not in ('earning', 'deduction') then
    raise exception 'Choose an earning or a deduction.' using errcode = '22023';
  end if;
  if v_label is null then
    raise exception 'Name the item in up to 80 characters, with no web addresses.' using errcode = '22023';
  end if;
  if v_reason is null then
    raise exception 'Give a reason of up to 500 characters, with no web addresses.' using errcode = '22023';
  end if;
  if v_amount <= 0 or v_amount > 100000000000 then
    raise exception 'The amount is above ₦0 and at most ₦1,000,000,000.' using errcode = '22023';
  end if;
  v_run := private.payroll_lock_run(p_organisation_id, p_run_id);
  if v_run.status <> 'draft' then
    raise exception 'Adjustments change only while the run is a draft.' using errcode = 'MLPRD';
  end if;
  select s.worker_id, r.pay_date into v_worker, v_paid_on
  from public.payslips s
  join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
  where s.organisation_id = p_organisation_id and s.id = p_payslip_id;
  if v_worker is null then
    raise exception 'That payslip wasn''t found.' using errcode = 'P0002';
  end if;
  -- Slice 5.9a (Labour Act s.5(5), tax adviser): an overpayment older than the rule set's limit
  -- (3 months) can't be deducted from wages; it needs a manual route. Slice LW.1 (employment
  -- lawyer, answer 4): measured back from this run's pay date, not today.
  select (t.rules #>> '{adviser,clawback,max_age_months}')::integer into v_max_months
  from public.tax_rule_sets t
  where t.organisation_id = p_organisation_id and t.id = v_run.rule_set_id
    and (t.rules #>> '{adviser,clawback,max_age_months}') ~ '^[0-9]{1,3}$';
  if p_kind = 'deduction' and v_max_months is not null
    and v_paid_on < (v_run.pay_date - make_interval(months => v_max_months))::date then
    raise exception 'This overpayment was paid more than % months before this run''s pay date, so it can''t be deducted from wages (Labour Act s.5(5)). Recover it another way, outside payroll.',
      v_max_months using errcode = 'MLYA1';
  end if;
  if not exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = v_worker
      and w.start_date <= v_run.period_end
      and (w.end_date is null or w.end_date >= v_run.period_start)
  ) then
    raise exception 'That worker isn''t employed in this pay period.' using errcode = '22023';
  end if;
  -- Money review M4a: a payslip already corrected in another run that stands needs the explicit
  -- statement that this is a further correction, not the same one twice.
  if not coalesce(p_repeat, false) and exists (
    select 1
    from public.payroll_adjustments a
    join public.payroll_runs r on r.organisation_id = a.organisation_id and r.id = a.run_id
    where a.organisation_id = p_organisation_id and a.corrects_payslip_id = p_payslip_id
      and a.run_id <> p_run_id and r.status <> 'reversed'
  ) then
    raise exception 'That payslip was already corrected in another run. Confirm this is a further correction.'
      using errcode = 'MLRVC';
  end if;

  -- Slice 5.9a (money review M6): a pensionable deduction claws back pensionable pay, so it is at
  -- most the corrected payslip's pensionable earnings.
  if p_kind = 'deduction' and coalesce(p_pensionable, false) and v_amount > coalesce((
    select sum(l.amount_kobo) from public.payslip_lines l
    where l.organisation_id = p_organisation_id and l.payslip_id = p_payslip_id
      and l.kind = 'earning' and l.pensionable
  ), 0) then
    raise exception 'A pensionable correction is at most the pensionable pay that payslip paid.'
      using errcode = '22023';
  end if;
  -- Slice 5.9a: a deduction keeps the pensionable flag (payroll_adjustments_deduction_flags allows
  -- it on corrections only).
  insert into public.payroll_adjustments (
    id, organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable, taxable,
    series_id, instalment_number, instalment_count, reason, created_by, corrects_payslip_id
  )
  values (
    v_id, p_organisation_id, p_run_id, v_worker, p_kind, v_label, v_amount,
    coalesce(p_pensionable, false), p_kind = 'earning',
    v_id, 1, 1, v_reason, v_uid, p_payslip_id
  );
  update public.payroll_runs r set needs_recalculation = true where r.id = p_run_id;
  perform private.log_audit_impl(
    p_organisation_id, 'payroll.correction_added', 'payroll_runs', p_run_id, null,
    jsonb_build_object(
      'adjustment_id', v_id, 'worker_id', v_worker, 'kind', p_kind, 'label', v_label,
      'amount_kobo', v_amount::text, 'corrects_payslip_id', p_payslip_id,
      'further_correction', coalesce(p_repeat, false)
    ),
    v_reason
  );
  return v_id;
end;
$$;


-- 20261205223000_rotations.sql's private.approve_payroll_run (its latest version), copied exactly
-- except for the overpayment window (from this run's pay date) and the set-off checks, marked
-- "Slice LW.1". The grants stand.
create or replace function private.approve_payroll_run(p_organisation_id uuid, p_run_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payroll_approver(p_organisation_id);
  v_run public.payroll_runs%rowtype;
  v_check public.payroll_approval_checks%rowtype;
  v_blocking integer;
  v_open integer;
  v_acked integer;
  v_totals record;
  v_id uuid;
  v_worker uuid;
  v_month_start date;
  v_month_end date;
  v_year_start date;
  v_year_end date;
begin
  v_run := private.payroll_lock_run(p_organisation_id, p_run_id);
  if v_run.status <> 'review' then
    raise exception 'Only a run waiting for approval is approved.' using errcode = 'MLPRD';
  end if;
  if v_uid = any (private.payroll_run_touchers(p_organisation_id, p_run_id)) then
    raise exception 'You prepared or changed this run, so a different person must approve it.'
      using errcode = 'MLPRE';
  end if;
  -- Slice 5.9a (security review M3): whoever recorded an opening balance in force, or verified a
  -- relief in force, for one of the run's workers in its tax year changed what the run pays.
  if exists (
    select 1
    from public.payslips s
    cross join lateral private.payroll_opening_in_force(
      p_organisation_id, s.worker_id, extract(year from v_run.pay_date)::integer
    ) b
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id and b.created_by = v_uid
  ) or exists (
    select 1
    from public.payslips s
    cross join lateral private.payroll_verified_reliefs(
      p_organisation_id, s.worker_id, extract(year from v_run.pay_date)::integer
    ) r
    join public.payroll_relief_verifications v
      on v.organisation_id = p_organisation_id and v.declaration_id = r.id
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      and v.created_by = v_uid
  ) then
    raise exception 'You prepared or changed this run, so a different person must approve it.'
      using errcode = 'MLPRE';
  end if;
  if v_run.needs_recalculation or v_run.calculated_at is null or v_run.inputs_sha256 is null then
    raise exception 'The run needs recalculating. Return it to HR.' using errcode = 'MLPRD';
  end if;
  -- Slice 5.10 (money review round 2, L2): worked out before the engine changed.
  if v_run.calculated_at < private.payroll_fixup2_at() then
    raise exception 'The run was worked out before the payroll engine changed on 25 Nov 2026. Return it to HR to recalculate.'
      using errcode = 'MLPRD';
  end if;

  -- Decision 7: the approver's own server check, after the latest submission, read in the last
  -- 2 minutes, must have found the inputs the run was worked out from.
  select c.* into v_check
  from public.payroll_approval_checks c
  where c.organisation_id = p_organisation_id and c.run_id = p_run_id and c.actor_id = v_uid
    and c.created_at >= v_run.submitted_at
  order by c.created_at desc, c.id desc
  limit 1;
  if v_check.id is null or v_check.read_started_at < now() - interval '2 minutes' then
    raise exception 'The run''s inputs must be checked again just before approving. Try again.'
      using errcode = 'MLPRF';
  end if;
  if not v_check.matches or v_check.inputs_sha256 <> v_run.inputs_sha256 then
    raise exception 'Something this run was worked out from has changed since (a timesheet day, a pay rate, leave or bank details). Return it to HR to recalculate.'
      using errcode = 'MLPRF';
  end if;

  -- Money review M1: the server's read and this approval are separate transactions, so hold what
  -- the run pays still (the workers' leave locks, as 4.4 takes them, in a fixed order; FOR SHARE on
  -- the paid timesheet days, leave and pay versions, so a reopen, dispute, cancellation or pay
  -- change waits for this transaction), refuse if a paid source isn't approved or there any more,
  -- and refuse if anything in the run's scope was written after the read began.
  for v_worker in
    select distinct s.worker_id from public.payslips s
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    order by s.worker_id
  loop
    perform pg_advisory_xact_lock(hashtextextended('leave_requests:' || v_worker::text, 0));
  end loop;

  -- Slice 5.9a: cumulative year-to-date PAYE (tax adviser) reads every standing payslip of the
  -- worker in the tax year (the calendar year of the pay date), the opening balance in force and
  -- the verified reliefs; it replaces 5.7b's month aggregate, so 5.8's month lock becomes a tax
  -- year lock. Approvals take one lock per (company, worker, tax year), in worker order, after
  -- the leave locks; writers of a worker's opening balance or reliefs take the same lock (one
  -- each, so no cycle). Then this approval is refused if another run's payslip for one of its
  -- workers in the year was approved after the read began, or if the year's standing payslips,
  -- the opening balance in force or the verified reliefs aren't the ones each payslip's PAYE
  -- counted (its trace's year_to_date step, by the server's rule: with an opening balance, only
  -- payslips paid after its as-of month count). That also covers a write whose transaction began
  -- before the read and committed after it, which a timestamp can't show.
  v_year_start := date_trunc('year', v_run.pay_date)::date;
  v_year_end := (v_year_start + interval '1 year')::date;
  -- Shared with writers of NHF numbers and the ITF switch, who take it exclusively (money L1).
  perform private.payroll_tax_org_lock(p_organisation_id, true);
  for v_worker in
    select distinct s.worker_id from public.payslips s
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    order by s.worker_id
  loop
    perform private.payroll_year_lock(
      p_organisation_id, v_worker, extract(year from v_run.pay_date)::integer
    );
  end loop;
  if exists (
    select 1
    from public.payslips o
    join public.payroll_runs x on x.organisation_id = o.organisation_id and x.id = o.run_id
    where o.organisation_id = p_organisation_id and o.run_id <> p_run_id
      and o.worker_id in (
        select s.worker_id from public.payslips s
        where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      )
      and x.kind <> 'reversal' and x.status in ('approved', 'released')
      and x.pay_date >= v_year_start and x.pay_date < v_year_end
      and x.approved_at > v_check.read_started_at
  ) or exists (
    with mine as (
      select s.worker_id,
        (
          select st from jsonb_array_elements(
            case when jsonb_typeof(s.trace -> 'steps') = 'array' then s.trace -> 'steps'
              else '[]'::jsonb end
          ) st
          where st ->> 'step' = 'year_to_date'
          limit 1
        ) as ytd
      from public.payslips s
      where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    )
    select 1
    from mine m
    left join lateral (
      select b.id, b.as_of_month
      from private.payroll_opening_in_force(
        p_organisation_id, m.worker_id, extract(year from v_run.pay_date)::integer
      ) b
      where b.id is not null
    ) ob on true
    -- Only payslips the bands ran on (an exempt daily worker's under NTA 2025 v1 has no step).
    where m.ytd is not null and (
      coalesce(m.ytd -> 'inputs' ->> 'opening_balance_id', '') <> coalesce(ob.id::text, '')
      or coalesce(m.ytd -> 'inputs' ->> 'relief_ids', '')
        <> private.payroll_verified_relief_ids(
          p_organisation_id, m.worker_id, extract(year from v_run.pay_date)::integer
        )
      -- Slice 5.10 (money review round 2, M2): and the months elapsed it counted (from the
      -- worker's first in-app pay month without an opening balance), by the server's rule.
      or coalesce(m.ytd -> 'inputs' ->> 'months', '')
        <> private.payroll_ytd_months(p_organisation_id, m.worker_id, v_run.pay_date, p_run_id)::text
      or (case when (m.ytd -> 'inputs' ->> 'payslips') ~ '^[0-9]{1,4}$'
          then (m.ytd -> 'inputs' ->> 'payslips')::integer else -1 end)
        <> (
          select count(*)::integer
          from public.payslips o
          join public.payroll_runs x on x.organisation_id = o.organisation_id and x.id = o.run_id
          where o.organisation_id = p_organisation_id and o.worker_id = m.worker_id
            and o.run_id <> p_run_id
            and x.kind <> 'reversal' and x.status in ('approved', 'released')
            and x.pay_date >= v_year_start and x.pay_date < v_year_end
            and (ob.as_of_month is null
              or x.pay_date >= (ob.as_of_month + interval '1 month')::date)
            -- A daily worker's payslip under a rule set that exempted them isn't in the year (the
            -- server's rule: a later rule set never taxes months a dated rule exempted).
            and not (o.employment_type = 'daily' and exists (
              select 1 from public.tax_rule_sets t
              where t.organisation_id = x.organisation_id and t.id = x.rule_set_id
                and t.rules ->> 'daily_workers_exempt' = 'true'
            ))
        )
    )
  ) then
    raise exception 'Something changed while you were approving. Try again.'
      using errcode = 'MLPRF';
  end if;
  -- Slice 5.9a (money review M5): an opening balance covering the pay date's month would count it
  -- twice.
  if exists (
    select 1
    from public.payslips s
    cross join lateral private.payroll_opening_in_force(
      p_organisation_id, s.worker_id, extract(year from v_run.pay_date)::integer
    ) b
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      and b.as_of_month >= date_trunc('month', v_run.pay_date)::date
  ) then
    raise exception 'An opening balance covers this run''s pay-date month. Correct it to an earlier month, then recalculate.'
      using errcode = 'MLYA6';
  end if;
  -- Slice 5.10 (money review round 2, L5): the overpayment window again at approval, measured as
  -- add_payroll_correction measures it (slice LW.1: the corrected payslip's pay date against this
  -- run's pay date less the rule set's months), so a correction whose run moved past it isn't
  -- approved.
  if exists (
    select 1
    from public.payroll_adjustments a
    join public.payslips cs
      on cs.organisation_id = a.organisation_id and cs.id = a.corrects_payslip_id
    join public.payroll_runs cr on cr.organisation_id = cs.organisation_id and cr.id = cs.run_id
    join public.tax_rule_sets t
      on t.organisation_id = p_organisation_id and t.id = v_run.rule_set_id
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id and a.kind = 'deduction'
      and (t.rules #>> '{adviser,clawback,max_age_months}') ~ '^[0-9]{1,3}$'
      and cr.pay_date < (
        v_run.pay_date
        - make_interval(months => (t.rules #>> '{adviser,clawback,max_age_months}')::integer)
      )::date
  ) then
    raise exception 'An overpayment this run deducts was paid longer ago than the rule set''s overpayment window, so it can''t be deducted from wages (Labour Act s.5(5)). Remove it and recover it another way, outside payroll.'
      using errcode = 'MLYA1';
  end if;
  -- Slice LW.1 (employment lawyer, answer 5): a set-off relies on an agreement of the same worker
  -- that is still live (MLSO6), and a loan's instalments aren't deducted twice (MLSO7).
  if exists (
    select 1
    from public.payroll_adjustments a
    left join public.worker_set_off_agreements g
      on g.organisation_id = a.organisation_id and g.id = a.set_off_agreement_id
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
      and a.set_off_agreement_id is not null
      and (
        g.id is null or g.worker_id <> a.worker_id
        or exists (select 1 from public.worker_set_off_agreement_voids v where v.agreement_id = g.id)
      )
  ) then
    raise exception 'A set-off in this run relies on an agreement that was voided. Remove it, or record the new agreement and add it again.'
      using errcode = 'MLSO6';
  end if;
  if exists (
    select 1
    from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
      and a.set_off_series_id is not null
      and (
        (private.set_off_series_left(p_organisation_id, a.set_off_series_id, a.id) ->> 'left')::integer
          < a.set_off_instalments
        or (private.set_off_series_left(p_organisation_id, a.set_off_series_id, a.id) ->> 'set_off')::integer > 0
      )
  ) then
    raise exception 'A loan or advance set off in this run is also deducted elsewhere. Remove the set-off and add it again.'
      using errcode = 'MLSO7';
  end if;
  -- Slice 5.10 (money review round 2, L3): the clawbacks of a corrected payslip, this run's and
  -- other standing runs' together, are at most what its taxable earnings paid (save checks it
  -- too; this catches a run saved at the same moment as another).
  if exists (
    select 1
    from (
      select a.corrects_payslip_id as slip, -sum(l.amount_kobo) as taken
      from public.payroll_adjustments a
      join public.payslip_sources o
        on o.organisation_id = a.organisation_id and o.source_kind = 'adjustment'
          and o.source_id = a.id and o.run_id = p_run_id
      join public.payslip_lines l
        on l.organisation_id = o.organisation_id and l.payslip_id = o.payslip_id
          and l.position = any (o.line_positions) and l.code = 'clawback'
      where a.organisation_id = p_organisation_id and a.run_id = p_run_id
        and a.kind = 'deduction' and a.corrects_payslip_id is not null
      group by a.corrects_payslip_id
    ) c
    where c.taken + private.payroll_clawed_back_kobo(p_organisation_id, c.slip, p_run_id)
      > coalesce((
        select sum(cl.amount_kobo) from public.payslip_lines cl
        where cl.organisation_id = p_organisation_id and cl.payslip_id = c.slip
          and cl.kind = 'earning' and cl.taxable
      ), 0)
  ) then
    raise exception 'Something changed while you were approving. Try again.'
      using errcode = 'MLPRF';
  end if;
  -- Slice 5.9a (money review L1, security review M4): the engine's other inputs written after the
  -- read began: an NHF number of one of the run's workers, the ITF switch, or any worker of the
  -- company (headcount, start and end dates, declared rent).
  if exists (
    select 1 from public.payroll_nhf_numbers n
    where n.organisation_id = p_organisation_id and n.created_at > v_check.read_started_at
      and n.worker_id in (
        select s.worker_id from public.payslips s
        where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      )
  ) or exists (
    select 1 from public.payroll_itf_turnover t
    where t.organisation_id = p_organisation_id and t.created_at > v_check.read_started_at
  ) or exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.updated_at > v_check.read_started_at
  ) then
    raise exception 'Something changed while you were approving. Try again.'
      using errcode = 'MLPRF';
  end if;
  perform 1
  from public.pay_rates r
  join public.payslip_sources s
    on s.organisation_id = r.organisation_id and s.source_id = r.id
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    and s.source_kind = 'pay_rate'
  for share of r;
  perform 1
  from public.timesheet_lines l
  join public.payslip_sources s
    on s.organisation_id = l.organisation_id and s.source_id = l.id
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    and s.source_kind = 'timesheet_line'
  for share of l;
  perform 1
  from public.leave_requests q
  join public.payslip_sources s
    on s.organisation_id = q.organisation_id and s.source_id = q.id
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    and s.source_kind = 'leave_request'
  for share of q;
  if exists (
    select 1
    from public.payslip_sources s
    left join public.timesheet_lines l
      on s.source_kind = 'timesheet_line' and l.organisation_id = s.organisation_id
        and l.id = s.source_id
    left join public.leave_requests q
      on s.source_kind = 'leave_request' and q.organisation_id = s.organisation_id
        and q.id = s.source_id
    left join public.pay_rates r
      on s.source_kind = 'pay_rate' and r.organisation_id = s.organisation_id
        and r.id = s.source_id
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      and (
        (s.source_kind = 'timesheet_line' and l.status is distinct from 'approved')
        or (s.source_kind = 'leave_request' and q.status is distinct from 'approved')
        or (s.source_kind = 'pay_rate' and (
          r.id is null or r.worker_id <> s.worker_id
          or r.effective_from > s.from_date
          or (r.effective_to is not null and r.effective_to < s.to_date)
          or greatest(r.created_at, r.updated_at) > v_check.read_started_at
        ))
      )
  ) then
    raise exception 'Something changed while you were approving. Try again.'
      using errcode = 'MLPRF';
  end if;
  if exists (
    with scope as (
      select s.worker_id from public.payslips s
      where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      union
      select a.worker_id from public.payroll_adjustments a
      where a.organisation_id = p_organisation_id and a.run_id = p_run_id
    )
    select 1
    from public.timesheet_decisions d
    join public.timesheet_lines l
      on l.organisation_id = d.organisation_id and l.id = d.line_id
    where d.organisation_id = p_organisation_id
      and d.worker_id in (select worker_id from scope)
      and l.work_date between v_run.period_start - 400 and v_run.period_end
      and d.created_at > v_check.read_started_at
    union all
    select 1
    from public.leave_decisions d
    join public.leave_requests q on q.organisation_id = d.organisation_id and q.id = d.request_id
    where d.organisation_id = p_organisation_id
      and d.worker_id in (select worker_id from scope)
      and q.start_date <= v_run.period_end and q.end_date >= v_run.period_start
      and d.created_at > v_check.read_started_at
    union all
    select 1
    from public.pay_rates r
    where r.organisation_id = p_organisation_id
      and r.worker_id in (select worker_id from scope)
      and greatest(r.created_at, r.updated_at) > v_check.read_started_at
    union all
    select 1
    from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
      and a.created_at > v_check.read_started_at
    -- Slice L2.19 (review L2): a rotation set, stopped or closed since the run was read.
    union all
    select 1
    from public.worker_rotations w
    where w.organisation_id = p_organisation_id
      and w.worker_id in (select worker_id from scope)
      and greatest(w.created_at, w.updated_at) > v_check.read_started_at
    -- The contract clause confirmed or withdrawn since the run was read.
    union all
    select 1
    from public.payroll_rotation_clause c
    where c.organisation_id = p_organisation_id
      and c.created_at > v_check.read_started_at
  ) then
    raise exception 'Something changed while you were approving. Try again.'
      using errcode = 'MLPRF';
  end if;

  select count(*) filter (where a.severity = 'blocking'),
         count(*) filter (where a.severity = 'warning' and a.acknowledged_at is null),
         count(*) filter (where a.acknowledged_at is not null)
  into v_blocking, v_open, v_acked
  from public.payroll_anomalies a
  where a.organisation_id = p_organisation_id and a.run_id = p_run_id;
  if v_blocking > 0 or v_open > 0 then
    raise exception 'Anomalies on this run block it or aren''t acknowledged. Return it to HR.'
      using errcode = 'MLPR4';
  end if;

  select
    coalesce(sum(s.gross_kobo), 0) as gross, coalesce(sum(s.paye_kobo), 0) as paye,
    coalesce(sum(s.pension_employee_kobo), 0) as pee, coalesce(sum(s.pension_employer_kobo), 0) as per,
    coalesce(sum(s.nhf_kobo), 0) as nhf, coalesce(sum(s.other_deductions_kobo), 0) as other,
    coalesce(sum(s.net_kobo), 0) as net, coalesce(sum(s.nsitf_kobo), 0) as nsitf,
    coalesce(sum(s.itf_kobo), 0) as itf, coalesce(sum(s.employer_cost_kobo), 0) as cost,
    coalesce(sum(s.carried_forward_kobo), 0) as carried, count(*)::integer as n
  into v_totals
  from public.payslips s
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id;
  if v_totals.n = 0
    or (v_totals.gross, v_totals.paye, v_totals.pee, v_totals.per, v_totals.nhf, v_totals.other,
        v_totals.net, v_totals.nsitf, v_totals.itf, v_totals.cost, v_totals.carried, v_totals.n)
    is distinct from
       (v_run.gross_kobo, v_run.paye_kobo, v_run.pension_employee_kobo, v_run.pension_employer_kobo,
        v_run.nhf_kobo, v_run.other_deductions_kobo, v_run.net_kobo, v_run.nsitf_kobo,
        v_run.itf_kobo, v_run.employer_cost_kobo, v_run.carried_forward_kobo, v_run.worker_count) then
    raise exception 'The run''s totals don''t reconcile with its payslips.' using errcode = 'MLPR6';
  end if;

  update public.payroll_runs r
  set status = 'approved', approved_at = now(), approved_by = v_uid
  where r.id = p_run_id;
  insert into public.payroll_run_decisions (
    organisation_id, run_id, decision, actor_id, inputs_sha256, gross_kobo, net_kobo, worker_count
  )
  values (
    p_organisation_id, p_run_id, 'approved', v_uid, v_run.inputs_sha256, v_run.gross_kobo,
    v_run.net_kobo, v_run.worker_count
  )
  returning id into v_id;
  perform private.log_audit_impl(
    p_organisation_id, 'payroll.run_approved', 'payroll_runs', p_run_id, null,
    jsonb_build_object(
      'decision_id', v_id, 'check_id', v_check.id, 'inputs_sha256', v_run.inputs_sha256,
      'gross_kobo', v_run.gross_kobo::text, 'net_kobo', v_run.net_kobo::text,
      'worker_count', v_run.worker_count, 'anomalies_acknowledged', v_acked,
      'period_start', v_run.period_start, 'period_end', v_run.period_end
    ),
    null
  );
  return v_id;
end;
$$;


-- ---------------------------------------------------------------------------------------------
-- 6. The run's new warning: part of a carried overpayment is past the window
-- ---------------------------------------------------------------------------------------------

-- Its latest definition (20261205223000_rotations.sql) plus `overpayment_window_passed`.
create or replace function private.payroll_anomaly_severity(p_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_code in (
      'no_pay_rate', 'no_rostered_days', 'no_tax_state', 'calculation_failed',
      'previous_not_posted'
    ) then 'blocking'
    when p_code in (
      'roster_pattern_unknown', 'leave_pay_missing', 'open_timesheet_days', 'no_show_days',
      'bank_missing', 'bank_in_hold', 'bank_not_checked', 'bank_unreadable', 'bank_shared',
      'bank_shared_unchecked', 'first_pay', 'final_pay', 'net_change', 'deduction_cut',
      'no_pension_details', 'recurring_not_carried', 'on_off_cycle_run',
      'leave_correction_pending', 'carry_settled_later', 'refund_uncollected_carry',
      'deduction_capped', 'paye_overwithheld', 'nhf_not_deducted', 'rent_relief_unverified',
      'paye_not_withheld', 'recovery_carried',
      -- Slice 5.10 (money review round 2, M2 and M3).
      'no_opening_balance', 'leaver_carry_unrecoverable',
      -- Slice L2.19 (owner decision 13): a rotation worker's unapproved days off, deducted, or
      -- not deducted without the contract clause; an arrears day worked on a deducted day; leave
      -- waiting over a deducted day.
      'rotation_days_deducted', 'rotation_days_not_deducted', 'rotation_day_worked_later',
      'rotation_leave_refused',
      -- Slice LW.1 (employment lawyer, answer 4): a carried overpayment past the window, written off.
      'overpayment_window_passed'
    ) then 'warning'
  end
$$;

revoke all on function private.payroll_anomaly_severity(text) from public, anon, authenticated;
