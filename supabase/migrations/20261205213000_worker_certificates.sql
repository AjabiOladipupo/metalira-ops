-- Slice L2.16 (docs/LIRA.md "L2.16 Certificates and licences"): each worker's certificates and
-- licences with expiry dates, the roles that need them, and renewal reminders.
--
-- 1. `certificate_types`: the company's own list (guard training, driver's licence, nursing
--    licence, offshore safety training ...): name, sector, whether a number and a file are
--    needed, and how many days before expiry it warns (default 30). Set per company; the app
--    offers a starter list per sector (src/lib/certificates/presets.ts), which is a product
--    starting point, not a legal list. Never deleted: archived.
-- 2. `certificate_role_requirements`: which post roles need a type ("Guard" needs "Guard
--    training"), matched to `posts.role` without case. Warn only (owner answer 11, 3 Dec 2026:
--    a missing or expired certificate warns, never blocks a roster assignment), so there is no
--    mode column and assign_worker_to_shift is unchanged.
-- 3. `certificate_files`: a file in the private `certificates` bucket at
--    {organisation_id}/{worker_id}/{file_id}.{pdf,png,jpg}. Recorded only by the server with the
--    secret key (`record_certificate_file`), after it read the object back, checked its magic
--    bytes and size and worked out its sha256 (the 2.6 / 5.6 pattern), naming the signed-in
--    person it verified. Insert-only.
-- 4. `worker_certificates`: one row per certificate as recorded: worker, type, the number sealed by
--    src/server/crypto/pii.ts (`number_enc`, bound to this row) with its last four characters in
--    clear, issued and expiry dates, the file. Insert-only history: a new one for the same worker
--    and type replaces the active one (status `replaced`), a wrong one is `removed` with a
--    reason; nothing else ever changes. Written only through `add_worker_certificate` and
--    `remove_worker_certificate` (definers behind invoker wrappers).
-- 5. `certificate_reminders`: "please upload a renewal", one fixed inbox message (and the email the
--    server sends after) per certificate, at most once in 7 days, enforced here
--    (`remind_certificate_renewals`).
-- 6. RLS: owner, admin (and super admin through the admin pack), hr and ops_manager write and read
--    every row; line managers read their reportees' certificates; a worker reads their own and
--    adds their own (no consent needed: no location or selfie). Types are read by every member
--    (a worker picks one in the app). Areas (CR.4): People.
-- 7. Audit: every row change through private.audit_row_change (which drops *_enc columns).
--
-- Error codes: MLCF1 never edited or deleted; MLCF2 not found or not active any more; MLCF3 a
-- worker who has left, or a type that is archived or another company's; MLCF4 a number or file
-- the type needs is missing; MLCF5 dates that don't fit; MLCF6 the file isn't yours or is used;
-- MLCF7 too many uploads; MLCF8 the upload isn't in Storage as stated; MLCF9 too many types;
-- MLCFA a person checking their own certificate.
--
-- Owner decision (4 Dec 2026, security review L3): a certificate a worker uploads for themselves
-- is `pending` ("Waiting for a check"). It replaces nothing and counts nowhere (roster notes, the
-- digest's expiry counts, Lira's expiry read, reminders) until an editor confirms it
-- (`confirm_worker_certificate`: pending -> active, replacing the active one of the type) or
-- rejects it with a reason (`reject_worker_certificate`: pending -> rejected). Rows stay
-- insert-only (rule 4): only the status and who checked it ever change.

-- ---------------------------------------------------------------------------------------------
-- 1. certificate_types
-- ---------------------------------------------------------------------------------------------

create table public.certificate_types (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null
    constraint certificate_types_name_text check (
      name = btrim(name)
      and char_length(name) between 1 and 80
      and name !~ '[\x01-\x1f\x7f-\x9f<>]'
      and name !~* '(://|www\.)'
      and name !~* '\m[a-z0-9-]+\.(com|ng|net|org|io|co|info|biz|xyz|app)\M'
    ),
  sector text not null default 'other'
    constraint certificate_types_sector_value check (
      sector in ('security', 'healthcare', 'transport', 'oil_gas', 'facility', 'other')
    ),
  needs_number boolean not null default false,
  needs_file boolean not null default true,
  warn_days integer not null default 30
    constraint certificate_types_warn_days_range check (warn_days between 1 and 180),
  status text not null default 'active'
    constraint certificate_types_status_value check (status in ('active', 'archived')),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  constraint certificate_types_organisation_id_id_key unique (organisation_id, id)
);

create unique index certificate_types_active_name_key
  on public.certificate_types (organisation_id, lower(name))
  where status = 'active';

comment on table public.certificate_types is
  'Certificate and licence types a company tracks (L2.16). Never deleted: archived.';

-- BEFORE INSERT/UPDATE/DELETE: never deleted; who made it never changes; at most 50 active.
create function private.certificate_types_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Certificate types are never deleted. Archive the type instead.'
      using errcode = 'MLCF1';
  end if;
  if tg_op = 'UPDATE' and (new.id, new.organisation_id, new.created_at, new.created_by)
    is distinct from (old.id, old.organisation_id, old.created_at, old.created_by) then
    raise exception 'That can''t change.' using errcode = 'MLCF1';
  end if;
  -- The role first, as the insert policy would, so another company's member learns nothing
  -- about this company's count from the check below.
  if tg_op = 'INSERT' and coalesce(auth.role(), '') <> 'service_role'
    and not private.has_role(new.organisation_id, array['owner', 'admin', 'hr', 'ops_manager']) then
    raise exception 'new row violates row-level security policy for table "certificate_types"'
      using errcode = '42501';
  end if;
  if new.status = 'active' and (tg_op = 'INSERT' or old.status <> 'active') then
    perform pg_advisory_xact_lock(
      hashtextextended('certificate_types:' || new.organisation_id::text, 0));
    if (
      select count(*) from public.certificate_types t
      where t.organisation_id = new.organisation_id and t.status = 'active' and t.id <> new.id
    ) >= 50 then
      raise exception 'A company keeps at most 50 certificate types. Archive one first.'
        using errcode = 'MLCF9';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.certificate_types_guard() from public, anon, authenticated;

create trigger certificate_types_guard
  before insert or update or delete on public.certificate_types
  for each row execute function private.certificate_types_guard();
create trigger certificate_types_set_updated_at before update on public.certificate_types
  for each row execute function private.set_updated_at();
create trigger certificate_types_audit after insert or update or delete on public.certificate_types
  for each row execute function private.audit_row_change();

alter table public.certificate_types enable row level security;

create policy certificate_types_select on public.certificate_types for select to authenticated
  using (organisation_id in (select private.user_org_ids()));
create policy certificate_types_insert on public.certificate_types for insert to authenticated
  with check (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager'])
  ));
create policy certificate_types_update on public.certificate_types for update to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager'])
  ))
  with check (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager'])
  ));

revoke all on table public.certificate_types from anon, authenticated;
grant select on table public.certificate_types to authenticated;
grant insert (organisation_id, name, sector, needs_number, needs_file, warn_days)
  on table public.certificate_types to authenticated;
grant update (name, sector, needs_number, needs_file, warn_days, status)
  on table public.certificate_types to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. certificate_role_requirements
-- ---------------------------------------------------------------------------------------------

create table public.certificate_role_requirements (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  certificate_type_id uuid not null,
  -- The post role as typed ("Guard"); matched to posts.role by role_key.
  role_label text not null
    constraint certificate_role_requirements_role_text check (
      role_label = btrim(role_label)
      and char_length(role_label) between 1 and 80
      and role_label !~ '[\x01-\x1f\x7f-\x9f<>]'
    ),
  role_key text generated always as (lower(role_label)) stored,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  constraint certificate_role_requirements_organisation_id_id_key unique (organisation_id, id),
  constraint certificate_role_requirements_type_fkey foreign key (organisation_id, certificate_type_id)
    references public.certificate_types (organisation_id, id),
  constraint certificate_role_requirements_once unique (organisation_id, certificate_type_id, role_key)
);

create index certificate_role_requirements_role_idx
  on public.certificate_role_requirements (organisation_id, role_key);

comment on table public.certificate_role_requirements is
  'Which post roles need a certificate type (L2.16). Warn only: never blocks an assignment (owner, 3 Dec 2026).';

-- Insert and delete only: a requirement is added or taken away, never edited. At most 200.
create function private.certificate_role_requirements_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'A requirement is never edited. Remove it and add it again.'
      using errcode = 'MLCF1';
  end if;
  if tg_op = 'INSERT' then
    -- The role first, as the insert policy would, so another company's member learns nothing
    -- about this company's types or counts from the checks below.
    if coalesce(auth.role(), '') <> 'service_role'
      and not private.has_role(new.organisation_id, array['owner', 'admin', 'hr', 'ops_manager']) then
      raise exception 'new row violates row-level security policy for table "certificate_role_requirements"'
        using errcode = '42501';
    end if;
    perform pg_advisory_xact_lock(
      hashtextextended('certificate_role_requirements:' || new.organisation_id::text, 0));
    if (
      select count(*) from public.certificate_role_requirements r
      where r.organisation_id = new.organisation_id
    ) >= 200 then
      raise exception 'A company keeps at most 200 role requirements.' using errcode = 'MLCF9';
    end if;
    if not exists (
      select 1 from public.certificate_types t
      where t.organisation_id = new.organisation_id and t.id = new.certificate_type_id
        and t.status = 'active'
    ) then
      raise exception 'Choose an active certificate type.' using errcode = 'MLCF3';
    end if;
    return new;
  end if;
  return old;
end;
$$;

revoke all on function private.certificate_role_requirements_guard() from public, anon, authenticated;

create trigger certificate_role_requirements_guard
  before insert or update or delete on public.certificate_role_requirements
  for each row execute function private.certificate_role_requirements_guard();
create trigger certificate_role_requirements_audit
  after insert or update or delete on public.certificate_role_requirements
  for each row execute function private.audit_row_change();

alter table public.certificate_role_requirements enable row level security;

create policy certificate_role_requirements_select on public.certificate_role_requirements
  for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager', 'line_manager'])
  ));
create policy certificate_role_requirements_insert on public.certificate_role_requirements
  for insert to authenticated
  with check (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager'])
  ));
create policy certificate_role_requirements_delete on public.certificate_role_requirements
  for delete to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager'])
  ));

revoke all on table public.certificate_role_requirements from anon, authenticated;
grant select, delete on table public.certificate_role_requirements to authenticated;
grant insert (organisation_id, certificate_type_id, role_label)
  on table public.certificate_role_requirements to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Files: the private bucket and certificate_files
-- ---------------------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'certificates',
  'certificates',
  false,
  10485760,
  array['application/pdf', 'image/png', 'image/jpeg']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create table public.certificate_files (
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  file_name text not null
    constraint certificate_files_file_name_text check (
      file_name = btrim(file_name)
      and char_length(file_name) between 1 and 120
      and file_name !~ '[\x01-\x1f\x7f-\x9f<>"\\/:*?|]'
      and file_name !~ '^\.'
    ),
  file_ext text not null
    constraint certificate_files_file_ext_value check (file_ext in ('pdf', 'png', 'jpg')),
  mime_type text not null
    constraint certificate_files_mime_type_value check (
      (file_ext = 'pdf' and mime_type = 'application/pdf')
      or (file_ext = 'png' and mime_type = 'image/png')
      or (file_ext = 'jpg' and mime_type = 'image/jpeg')
    ),
  storage_path text not null
    constraint certificate_files_storage_path_key unique,
  size_bytes bigint not null
    constraint certificate_files_size_range check (size_bytes between 1 and 10485760),
  sha256 text not null
    constraint certificate_files_sha256_format check (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by uuid not null,
  created_at timestamptz not null default now(),
  constraint certificate_files_organisation_id_id_key unique (organisation_id, id),
  constraint certificate_files_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint certificate_files_storage_path_shape check (
    storage_path = organisation_id::text || '/' || worker_id::text || '/' || id::text || '.' || file_ext
  )
);

create index certificate_files_uploader_idx on public.certificate_files (uploaded_by, created_at);

comment on table public.certificate_files is
  'Certificate files in the private certificates bucket (L2.16), recorded by the server after its magic-byte check. Insert-only. Opened by 60-second signed URLs.';

create function private.certificate_files_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Certificate files are never edited or deleted.' using errcode = 'MLCF1';
end;
$$;

revoke all on function private.certificate_files_guard() from public, anon, authenticated;

create trigger certificate_files_guard before update or delete on public.certificate_files
  for each row execute function private.certificate_files_guard();
create trigger certificate_files_audit after insert on public.certificate_files
  for each row execute function private.audit_row_change();

alter table public.certificate_files enable row level security;

-- Readers of the file: the certificate's readers (below), and only while they still are one.
-- Having uploaded a file gives no access of its own (security review M1): someone removed from
-- the company, or moved to a role without access, can't list or open their old uploads. Writers
-- are covered by role_org_ids and the worker by my_worker_ids.
create policy certificate_files_select on public.certificate_files for select to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager'])
    )
    or worker_id in (select private.my_reportee_ids())
    or worker_id in (select private.my_worker_ids())
  );

revoke all on table public.certificate_files from anon, authenticated, service_role;
grant select on table public.certificate_files to authenticated, service_role;

-- A file opens only for someone who may read its row now (the policy's subquery runs under the
-- caller's own RLS on certificate_files, so a removed or demoted uploader can't sign it). No
-- insert, update or delete policies: uploads go through a signed upload token the server makes
-- for one exact path, and nobody signed in removes a file.
create policy certificates_select on storage.objects for select to authenticated
  using (
    bucket_id = 'certificates'
    and exists (select 1 from public.certificate_files f where f.storage_path = objects.name)
  );

-- Records a file the server checked (the secret key only): it read the object back from the
-- bucket, checked its type from its magic bytes and its size, and worked out its sha256. The
-- actor is the signed-in person the server verified: a writer of the company or the worker
-- themselves. The object must be in the bucket at the file's own path with that size and type.
-- At most 20 files a person in 24 hours.
create function private.record_certificate_file(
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
    raise exception 'Only the server records certificate files.' using errcode = '42501';
  end if;
  if p_actor is null or p_organisation_id is null or p_worker_id is null or p_file_id is null then
    raise exception 'Your role can''t add certificates for this person.' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_actor
      and (
        m.packs::text[] && array['owner', 'admin', 'hr', 'ops_manager']
        or m.worker_id = p_worker_id
      )
  ) then
    raise exception 'Your role can''t add certificates for this person.' using errcode = '42501';
  end if;
  -- CR.4: the actor's role must show People, unless the file is their own.
  if private.member_area_hidden(p_organisation_id, p_actor, 'people') and not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
      and m.worker_id = p_worker_id
  ) then
    raise exception 'This part of the app is hidden for your role (people).' using errcode = 'MLAR1';
  end if;
  if not exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = p_worker_id and w.status <> 'ended'
  ) then
    raise exception 'That person has left or wasn''t found.' using errcode = 'MLCF3';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('certificate_files:' || p_actor::text, 0));
  if (
    select count(*) from public.certificate_files f
    where f.uploaded_by = p_actor and f.created_at > now() - interval '24 hours'
  ) >= 20 then
    raise exception 'That''s 20 certificate files today. Try again tomorrow.' using errcode = 'MLCF7';
  end if;

  v_mime := case p_file_ext
    when 'pdf' then 'application/pdf'
    when 'png' then 'image/png'
    when 'jpg' then 'image/jpeg'
  end;
  if v_mime is null then
    raise exception 'Upload a PDF, PNG or JPEG.' using errcode = 'MLCF8';
  end if;
  v_path := p_organisation_id::text || '/' || p_worker_id::text || '/' || p_file_id::text || '.'
    || p_file_ext;

  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype', o.created_at
  into v_size, v_type, v_uploaded_at
  from storage.objects o
  where o.bucket_id = 'certificates' and o.name = v_path;
  if not found then
    raise exception 'The file didn''t arrive. Choose it again.' using errcode = 'MLCF8';
  end if;
  -- A fresh upload only (re-review Low 1): an object older than 90 minutes may be about to go in
  -- the daily sweep (120 minutes), so it is never recorded.
  if v_uploaded_at is null or v_uploaded_at <= now() - interval '90 minutes' then
    raise exception 'That upload is too old. Choose it again.' using errcode = 'MLCF8';
  end if;
  if v_size is distinct from p_size_bytes or v_type is distinct from v_mime then
    raise exception 'The upload doesn''t match the file chosen. Choose it again.'
      using errcode = 'MLCF8';
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  insert into public.certificate_files (
    id, organisation_id, worker_id, file_name, file_ext, mime_type, storage_path, size_bytes,
    sha256, uploaded_by
  ) values (
    p_file_id, p_organisation_id, p_worker_id, p_file_name, p_file_ext, v_mime, v_path,
    p_size_bytes, p_sha256, p_actor
  );
  return p_file_id;
end;
$$;

revoke all on function private.record_certificate_file(uuid, uuid, uuid, uuid, text, text, bigint, text)
  from public, anon, authenticated;
grant execute on function private.record_certificate_file(uuid, uuid, uuid, uuid, text, text, bigint, text)
  to service_role;

create function public.record_certificate_file(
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
  select private.record_certificate_file(
    p_organisation_id, p_worker_id, p_file_id, p_actor, p_file_ext, p_file_name, p_size_bytes,
    p_sha256
  )
$$;

revoke all on function public.record_certificate_file(uuid, uuid, uuid, uuid, text, text, bigint, text)
  from public, anon, authenticated;
grant execute on function public.record_certificate_file(uuid, uuid, uuid, uuid, text, text, bigint, text)
  to service_role;

-- Uploads that never became a file (security review M2): objects in `certificates` at least
-- p_older_than_minutes old that no certificate_files row names (the tab closed between the upload
-- and Add, or a refused file whose immediate delete failed). The secret key only;
-- src/server/people/certificate-sweep.ts deletes them through the Storage API from the existing
-- daily cron (/api/cron/contract-documents), as the relief-proof sweep does.
create function private.orphan_certificate_objects(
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
    raise exception 'Only the server sweeps certificate uploads.' using errcode = '42501';
  end if;
  if p_older_than_minutes is null or p_older_than_minutes < 60
    or p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'Sweep uploads at least an hour old, up to 1000 at a time.' using errcode = '22023';
  end if;
  return query
    select o.name
    from storage.objects o
    where o.bucket_id = 'certificates'
      and o.created_at < now() - make_interval(mins => p_older_than_minutes)
      and not exists (
        select 1 from public.certificate_files f where f.storage_path = o.name
      )
    order by o.created_at
    limit p_limit;
end;
$$;

revoke all on function private.orphan_certificate_objects(integer, integer) from public, anon, authenticated;
grant execute on function private.orphan_certificate_objects(integer, integer) to service_role;

create function public.orphan_certificate_objects(
  p_older_than_minutes integer default 120,
  p_limit integer default 500
)
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select private.orphan_certificate_objects(p_older_than_minutes, p_limit)
$$;

revoke all on function public.orphan_certificate_objects(integer, integer) from public, anon, authenticated;
grant execute on function public.orphan_certificate_objects(integer, integer) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. worker_certificates
-- ---------------------------------------------------------------------------------------------

create table public.worker_certificates (
  -- Made by the server before the insert: the number is sealed for this row id.
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  certificate_type_id uuid not null,
  -- AES-256-GCM ciphertext (src/server/crypto/pii.ts), bound to this row's number_enc.
  number_enc bytea,
  -- The last four letters or digits, upper case, for the masked display.
  number_last4 text
    constraint worker_certificates_number_last4_format check (number_last4 ~ '^[A-Z0-9]{1,4}$'),
  issued_on date,
  -- Null: it doesn't expire.
  expires_on date,
  file_id uuid,
  source text not null
    constraint worker_certificates_source_value check (source in ('manager', 'worker')),
  -- pending: a worker's own upload waiting for an editor's check (owner, 4 Dec 2026); it replaces
  -- nothing until it is confirmed (active) or rejected with a reason.
  status text not null default 'active'
    constraint worker_certificates_status_value check (
      status in ('pending', 'active', 'replaced', 'removed', 'rejected')
    ),
  -- The certificate that replaced this one.
  replaced_by uuid,
  ended_at timestamptz,
  ended_by uuid,
  removed_reason text
    constraint worker_certificates_removed_reason_text check (
      removed_reason = btrim(removed_reason)
      and char_length(removed_reason) between 1 and 500
      and removed_reason !~ '[\x01-\x1f\x7f-\x9f<>]'
    ),
  -- Who confirmed or rejected a pending upload, and when.
  checked_by uuid,
  checked_at timestamptz,
  rejected_reason text
    constraint worker_certificates_rejected_reason_text check (
      rejected_reason = btrim(rejected_reason)
      and char_length(rejected_reason) between 1 and 500
      and rejected_reason !~ '[\x01-\x1f\x7f-\x9f<>]'
    ),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint worker_certificates_organisation_id_id_key unique (organisation_id, id),
  constraint worker_certificates_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint worker_certificates_type_fkey foreign key (organisation_id, certificate_type_id)
    references public.certificate_types (organisation_id, id),
  constraint worker_certificates_file_fkey foreign key (organisation_id, file_id)
    references public.certificate_files (organisation_id, id),
  constraint worker_certificates_replaced_fkey foreign key (organisation_id, replaced_by)
    references public.worker_certificates (organisation_id, id) deferrable initially deferred,
  constraint worker_certificates_file_once unique (file_id),
  constraint worker_certificates_number_pair check ((number_enc is null) = (number_last4 is null)),
  constraint worker_certificates_dates check (
    expires_on is null or issued_on is null or expires_on >= issued_on
  ),
  constraint worker_certificates_checked_pair check ((checked_by is null) = (checked_at is null)),
  constraint worker_certificates_state check (
    (status = 'pending' and replaced_by is null and ended_at is null and ended_by is null
      and removed_reason is null and checked_by is null and rejected_reason is null)
    or (status = 'active' and replaced_by is null and ended_at is null and ended_by is null
      and removed_reason is null and rejected_reason is null)
    or (status = 'replaced' and replaced_by is not null and ended_at is not null
      and removed_reason is null and rejected_reason is null)
    or (status = 'removed' and replaced_by is null and ended_at is not null
      and ended_by is not null and removed_reason is not null and rejected_reason is null)
    or (status = 'rejected' and replaced_by is null and ended_at is not null
      and ended_by is not null and checked_by is not null and removed_reason is null
      and rejected_reason is not null)
  )
);

create unique index worker_certificates_one_active
  on public.worker_certificates (organisation_id, worker_id, certificate_type_id)
  where status = 'active';
-- One upload waiting for a check per worker and type: a newer one replaces it.
create unique index worker_certificates_one_pending
  on public.worker_certificates (organisation_id, worker_id, certificate_type_id)
  where status = 'pending';
create index worker_certificates_pending_idx
  on public.worker_certificates (organisation_id, created_at)
  where status = 'pending';
create index worker_certificates_expiry_idx
  on public.worker_certificates (organisation_id, expires_on)
  where status = 'active';
create index worker_certificates_worker_idx
  on public.worker_certificates (organisation_id, worker_id, created_at);

comment on table public.worker_certificates is
  'Workers'' certificates and licences (L2.16). Insert-only history: a worker''s own upload waits for a check (pending), then active or rejected; replaced or removed, never edited. number_enc is sealed by the app; number_last4 is the masked display.';

-- BEFORE UPDATE/DELETE: never deleted; nothing that describes the certificate ever changes; the
-- only moves are active -> replaced or removed, pending -> active or rejected (checked by
-- someone), and pending -> replaced (a newer upload of the same type).
create function private.worker_certificates_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Certificates are never deleted. Remove it with a reason instead.'
      using errcode = 'MLCF1';
  end if;
  if (
    new.id, new.organisation_id, new.worker_id, new.certificate_type_id, new.number_enc,
    new.number_last4, new.issued_on, new.expires_on, new.file_id, new.source, new.created_by,
    new.created_at
  ) is distinct from (
    old.id, old.organisation_id, old.worker_id, old.certificate_type_id, old.number_enc,
    old.number_last4, old.issued_on, old.expires_on, old.file_id, old.source, old.created_by,
    old.created_at
  ) then
    raise exception 'A certificate is never edited. Add the new one and it replaces this.'
      using errcode = 'MLCF1';
  end if;
  if old.status = 'active' and new.status in ('replaced', 'removed')
    and (new.checked_by, new.checked_at, new.rejected_reason)
      is not distinct from (old.checked_by, old.checked_at, old.rejected_reason) then
    return new;
  end if;
  if old.status = 'pending' and new.status = 'replaced'
    and new.checked_by is null and new.checked_at is null and new.rejected_reason is null then
    return new;
  end if;
  if old.status = 'pending' and new.status in ('active', 'rejected')
    and new.checked_by is not null and new.checked_at is not null then
    return new;
  end if;
  raise exception 'This certificate can''t change.' using errcode = 'MLCF2';
end;
$$;

revoke all on function private.worker_certificates_guard() from public, anon, authenticated;

create trigger worker_certificates_guard before update or delete on public.worker_certificates
  for each row execute function private.worker_certificates_guard();
create trigger worker_certificates_set_updated_at before update on public.worker_certificates
  for each row execute function private.set_updated_at();
create trigger worker_certificates_audit after insert or update or delete on public.worker_certificates
  for each row execute function private.audit_row_change();

alter table public.worker_certificates enable row level security;

create policy worker_certificates_select on public.worker_certificates for select to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager'])
    )
    or worker_id in (select private.my_reportee_ids())
    or worker_id in (select private.my_worker_ids())
  );

revoke all on table public.worker_certificates from anon, authenticated;
grant select on table public.worker_certificates to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. certificate_reminders
-- ---------------------------------------------------------------------------------------------

create table public.certificate_reminders (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  certificate_id uuid not null,
  worker_id uuid not null,
  inbox_item_id uuid not null,
  sent_by uuid not null,
  created_at timestamptz not null default now(),
  constraint certificate_reminders_organisation_id_id_key unique (organisation_id, id),
  constraint certificate_reminders_certificate_fkey foreign key (organisation_id, certificate_id)
    references public.worker_certificates (organisation_id, id),
  constraint certificate_reminders_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint certificate_reminders_item_fkey foreign key (inbox_item_id)
    references public.inbox_items (id)
);

create index certificate_reminders_certificate_idx
  on public.certificate_reminders (certificate_id, created_at);
create index certificate_reminders_worker_idx
  on public.certificate_reminders (organisation_id, worker_id, created_at);

comment on table public.certificate_reminders is
  'Renewal reminders sent to workers (L2.16): at most one per certificate in 7 days and 3 per worker in 24 hours. Insert-only.';

-- Its own guard, with its own message (security review L5).
create function private.certificate_reminders_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Renewal reminders are never edited or deleted.' using errcode = 'MLCF1';
end;
$$;

revoke all on function private.certificate_reminders_guard() from public, anon, authenticated;

create trigger certificate_reminders_guard before update or delete on public.certificate_reminders
  for each row execute function private.certificate_reminders_guard();
create trigger certificate_reminders_audit after insert on public.certificate_reminders
  for each row execute function private.audit_row_change();

alter table public.certificate_reminders enable row level security;

create policy certificate_reminders_select on public.certificate_reminders for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager'])
  ));

revoke all on table public.certificate_reminders from anon, authenticated;
grant select on table public.certificate_reminders to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. Areas (CR.4): People
-- ---------------------------------------------------------------------------------------------

insert into private.area_tables (table_name, read_areas, write_areas, own_column, split) values
  ('certificate_types', '{people,settings,roster,team}', '{people,settings}', null, null),
  ('certificate_role_requirements', '{people,settings,roster}', '{people,settings}', null, null),
  ('certificate_files', '{people,team}', null, 'worker_id', null),
  ('worker_certificates', '{people,team,roster}', '{people}', 'worker_id', null),
  ('certificate_reminders', '{people}', '{people}', null, null);

update private.area_tables set own_write = true where table_name = 'worker_certificates';

do $$
declare
  t record;
  v_reads text;
  v_hidden text;
begin
  for t in
    select * from private.area_tables
    where table_name in ('certificate_types', 'certificate_role_requirements', 'certificate_files',
      'worker_certificates', 'certificate_reminders')
    order by table_name
  loop
    if t.write_areas is not null then
      execute format(
        'create trigger %I after insert on public.%I referencing new table as new_rows '
        'for each statement execute function private.area_write_guard()',
        t.table_name || '_area_ins', t.table_name);
      execute format(
        'create trigger %I after update on public.%I '
        'referencing old table as old_rows new table as new_rows '
        'for each statement execute function private.area_write_guard()',
        t.table_name || '_area_upd', t.table_name);
      execute format(
        'create trigger %I after delete on public.%I referencing old table as old_rows '
        'for each statement execute function private.area_write_guard()',
        t.table_name || '_area_del', t.table_name);
      execute format('alter table public.%I enable always trigger %I',
        t.table_name, t.table_name || '_area_ins');
      execute format('alter table public.%I enable always trigger %I',
        t.table_name, t.table_name || '_area_upd');
      execute format('alter table public.%I enable always trigger %I',
        t.table_name, t.table_name || '_area_del');
    end if;
    v_reads := (select string_agg(quote_literal(a), ', ') from unnest(t.read_areas) a);
    v_hidden := format('organisation_id not in (select private.%s(array[%s]))',
      case when cardinality(t.read_areas) = 1 then 'hidden_area_org_ids'
        else 'hidden_all_area_org_ids' end,
      v_reads);
    if t.own_column is not null then
      v_hidden := format('%s or %I in (select private.my_worker_ids())', v_hidden, t.own_column);
    end if;
    execute format(
      'create policy %I on public.%I as restrictive for select to authenticated using (%s)',
      t.table_name || '_area', t.table_name, v_hidden);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. Writes, as the person (definers behind invoker wrappers)
-- ---------------------------------------------------------------------------------------------

-- Adds a certificate: by a writer of the company for anyone who hasn't left, or by the worker
-- for themselves. The number arrives sealed for this row id (p_certificate_id) by the server; the
-- file is one the same person uploaded for this worker and nothing uses yet. A writer's replaces
-- the active one of the same type; one's own waits for a check (pending) and replaces only an
-- older pending one. A worker adds at most 10 a day. Returns the id.
create function private.add_worker_certificate(
  p_organisation_id uuid,
  p_certificate_id uuid,
  p_worker_id uuid,
  p_certificate_type_id uuid,
  p_number_enc bytea,
  p_number_last4 text,
  p_issued_on date,
  p_expires_on date,
  p_file_id uuid
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_writer boolean;
  v_own boolean;
  v_pending boolean;
  v_type public.certificate_types;
  v_today date;
begin
  if v_uid is null or p_organisation_id is null or p_worker_id is null then
    raise exception 'Your role can''t add certificates for this person.' using errcode = '42501';
  end if;
  v_writer := private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']);
  v_own := exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.worker_id = p_worker_id
  );
  if not v_writer and not v_own then
    raise exception 'Your role can''t add certificates for this person.' using errcode = '42501';
  end if;
  -- One's own certificate always waits for someone else's check, an editor's too.
  v_pending := v_own or not v_writer;
  -- CR.4: a manager whose role hides People adds only their own.
  if not v_own then
    perform private.assert_area_visible(p_organisation_id, 'people');
  end if;
  if p_certificate_id is null then
    raise exception 'The certificate needs an id.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = p_worker_id and w.status <> 'ended'
  ) then
    raise exception 'That person has left or wasn''t found.' using errcode = 'MLCF3';
  end if;
  select t.* into v_type
  from public.certificate_types t
  where t.organisation_id = p_organisation_id and t.id = p_certificate_type_id;
  if v_type.id is null or v_type.status <> 'active' then
    raise exception 'Choose one of the company''s certificate types.' using errcode = 'MLCF3';
  end if;
  if v_type.needs_number and p_number_enc is null then
    raise exception '% needs its number.', v_type.name using errcode = 'MLCF4';
  end if;
  -- The number as src/server/crypto/pii.ts seals it (security review L2): key version 1, a
  -- 12-byte IV and a 16-byte tag, then the 3 to 40 characters of CERTIFICATE_NUMBER. Junk bytes,
  -- or a last four without a number (or the other way round), are refused. A key rotation adds
  -- its version byte here.
  if (p_number_enc is null) <> (p_number_last4 is null) then
    raise exception 'Enter the number again.' using errcode = '22023';
  end if;
  if p_number_enc is not null and (
    case when octet_length(p_number_enc) between 32 and 69
      then get_byte(p_number_enc, 0) <> 1 else true end
    or p_number_last4 !~ '^[A-Za-z0-9]{1,4}$'
  ) then
    raise exception 'Enter the number again.' using errcode = '22023';
  end if;
  if v_type.needs_file and p_file_id is null then
    raise exception '% needs a copy of the certificate.', v_type.name using errcode = 'MLCF4';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_issued_on is not null and p_issued_on > v_today then
    raise exception 'The issue date can''t be in the future.' using errcode = 'MLCF5';
  end if;
  if p_expires_on is not null and p_issued_on is not null and p_expires_on < p_issued_on then
    raise exception 'It can''t expire before it was issued.' using errcode = 'MLCF5';
  end if;
  if p_expires_on is not null and p_expires_on > v_today + 3653 then
    raise exception 'Check the expiry date: it is more than 10 years away.' using errcode = 'MLCF5';
  end if;
  if p_file_id is not null and not exists (
    select 1 from public.certificate_files f
    where f.organisation_id = p_organisation_id and f.id = p_file_id
      and f.worker_id = p_worker_id and f.uploaded_by = v_uid
      and f.created_at > now() - interval '1 day'
  ) then
    raise exception 'That file isn''t yours to use here. Upload it again.' using errcode = 'MLCF6';
  end if;
  if p_file_id is not null and exists (
    select 1 from public.worker_certificates c where c.file_id = p_file_id
  ) then
    raise exception 'That file is already on a certificate. Upload it again.' using errcode = 'MLCF6';
  end if;

  -- One lock per worker (security review L1), so two uploads of different types can't both pass
  -- the daily cap; confirm_worker_certificate takes the same lock.
  perform pg_advisory_xact_lock(hashtextextended('worker_certificates:' || p_worker_id::text, 0));
  if v_pending then
    if (
      select count(*) from public.worker_certificates c
      where c.organisation_id = p_organisation_id and c.worker_id = p_worker_id
        and c.source = 'worker' and c.created_at > now() - interval '24 hours'
    ) >= 10 then
      raise exception 'That''s 10 certificates today. Try again tomorrow.' using errcode = 'MLCF7';
    end if;
    -- A worker's own upload waits for a check (owner, 4 Dec 2026): it replaces only an older
    -- upload of the same type that is still waiting, never the active one.
    update public.worker_certificates c
    set status = 'replaced', replaced_by = p_certificate_id, ended_at = now(), ended_by = v_uid
    where c.organisation_id = p_organisation_id and c.worker_id = p_worker_id
      and c.certificate_type_id = p_certificate_type_id and c.status = 'pending';
  else
    update public.worker_certificates c
    set status = 'replaced', replaced_by = p_certificate_id, ended_at = now(), ended_by = v_uid
    where c.organisation_id = p_organisation_id and c.worker_id = p_worker_id
      and c.certificate_type_id = p_certificate_type_id and c.status = 'active';
  end if;

  insert into public.worker_certificates (
    id, organisation_id, worker_id, certificate_type_id, number_enc, number_last4, issued_on,
    expires_on, file_id, source, status, created_by
  ) values (
    p_certificate_id, p_organisation_id, p_worker_id, p_certificate_type_id, p_number_enc,
    case when p_number_enc is null then null else upper(p_number_last4) end, p_issued_on,
    p_expires_on, p_file_id, case when v_pending then 'worker' else 'manager' end,
    case when v_pending then 'pending' else 'active' end, v_uid
  );
  return p_certificate_id;
end;
$$;

-- Removes a certificate recorded in error, with the reason. Writers only.
create function private.remove_worker_certificate(
  p_organisation_id uuid,
  p_certificate_id uuid,
  p_reason text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
  v_status text;
begin
  if private.session_uid() is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']) then
    raise exception 'Your role can''t remove certificates.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'people');
  if char_length(v_reason) not between 1 and 500 then
    raise exception 'Say why the certificate is being removed.' using errcode = '22023';
  end if;
  select c.status into v_status
  from public.worker_certificates c
  where c.organisation_id = p_organisation_id and c.id = p_certificate_id
  for update;
  if v_status is null then
    raise exception 'That certificate wasn''t found.' using errcode = 'MLCF2';
  end if;
  if v_status <> 'active' then
    raise exception 'That certificate is no longer current.' using errcode = 'MLCF2';
  end if;
  update public.worker_certificates c
  set status = 'removed', ended_at = now(), ended_by = private.session_uid(),
      removed_reason = v_reason
  where c.organisation_id = p_organisation_id and c.id = p_certificate_id;
end;
$$;

-- The pending upload, locked under its worker's lock, for a check by someone else (L3, owner
-- 4 Dec 2026): writers only, People shown, still pending, not the checker's own certificate.
create function private.certificate_for_check(
  p_organisation_id uuid,
  p_certificate_id uuid
)
returns public.worker_certificates
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_worker uuid;
  v_row public.worker_certificates;
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']) then
    raise exception 'Your role can''t check certificates.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'people');
  select c.worker_id into v_worker
  from public.worker_certificates c
  where c.organisation_id = p_organisation_id and c.id = p_certificate_id;
  if v_worker is null then
    raise exception 'That certificate wasn''t found.' using errcode = 'MLCF2';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('worker_certificates:' || v_worker::text, 0));
  select c.* into v_row
  from public.worker_certificates c
  where c.organisation_id = p_organisation_id and c.id = p_certificate_id
  for update;
  if v_row.status <> 'pending' then
    raise exception 'That upload isn''t waiting for a check any more.' using errcode = 'MLCF2';
  end if;
  if v_row.created_by = v_uid or exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.worker_id = v_row.worker_id
  ) then
    raise exception 'Someone else checks your own certificate.' using errcode = 'MLCFA';
  end if;
  return v_row;
end;
$$;

revoke all on function private.certificate_for_check(uuid, uuid) from public, anon, authenticated;

-- Confirms a worker's own upload after looking at it: it becomes the active certificate of its
-- type and replaces the one before (which stayed active until now).
create function private.confirm_worker_certificate(
  p_organisation_id uuid,
  p_certificate_id uuid
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_row public.worker_certificates;
begin
  v_row := private.certificate_for_check(p_organisation_id, p_certificate_id);
  if not exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = v_row.worker_id and w.status <> 'ended'
  ) then
    raise exception 'That person has left.' using errcode = 'MLCF3';
  end if;
  -- The type must still be in use (re-review Low 2): an archived type's upload is rejected
  -- instead, or the type brought back first.
  if not exists (
    select 1 from public.certificate_types t
    where t.organisation_id = p_organisation_id and t.id = v_row.certificate_type_id
      and t.status = 'active'
  ) then
    raise exception 'That type is archived. Bring it back in Settings or reject the upload.'
      using errcode = 'MLCF3';
  end if;
  update public.worker_certificates c
  set status = 'replaced', replaced_by = v_row.id, ended_at = now(), ended_by = v_uid
  where c.organisation_id = p_organisation_id and c.worker_id = v_row.worker_id
    and c.certificate_type_id = v_row.certificate_type_id and c.status = 'active';
  update public.worker_certificates c
  set status = 'active', checked_by = v_uid, checked_at = now()
  where c.organisation_id = p_organisation_id and c.id = v_row.id;
end;
$$;

-- Rejects a worker's own upload, with the reason the worker sees. The certificate before stays.
create function private.reject_worker_certificate(
  p_organisation_id uuid,
  p_certificate_id uuid,
  p_reason text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_row public.worker_certificates;
begin
  v_row := private.certificate_for_check(p_organisation_id, p_certificate_id);
  if char_length(v_reason) not between 1 and 500 then
    raise exception 'Say why it isn''t accepted.' using errcode = '22023';
  end if;
  update public.worker_certificates c
  set status = 'rejected', checked_by = v_uid, checked_at = now(), ended_at = now(),
      ended_by = v_uid, rejected_reason = v_reason
  where c.organisation_id = p_organisation_id and c.id = v_row.id;
end;
$$;

-- "Upload your renewal": one fixed inbox message per certificate, at most once in 7 days per
-- certificate and 3 a worker in 24 hours (enforced here, under a lock per worker taken in order
-- before anything is sent). Writers only, for 1 to 30
-- certificates. Each is `sent` (with its item, title and body, so the server can email it),
-- `recent` (reminded in the last 7 days), `capped` (the worker had 3 reminders in 24 hours),
-- `not_current` (pending, replaced, removed, or the worker has left) or `unsendable`. Never
-- raises for one certificate: the rest still go.
create function private.remind_certificate_renewals(
  p_organisation_id uuid,
  p_certificate_ids uuid[]
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_id uuid;
  v_worker uuid;
  v_row record;
  v_title text;
  v_body text;
  v_item uuid;
  v_out jsonb := '[]'::jsonb;
  v_today date;
begin
  if v_uid is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']) then
    raise exception 'Your role can''t send renewal reminders.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'people');
  if p_certificate_ids is null or cardinality(p_certificate_ids) not between 1 and 30 then
    raise exception 'Remind 1 to 30 certificates at a time.' using errcode = '22023';
  end if;
  v_today := private.org_today(p_organisation_id);

  -- Every worker's lock first, in one order, so two lists never wait on each other.
  for v_worker in
    select distinct c.worker_id
    from public.worker_certificates c
    where c.organisation_id = p_organisation_id and c.id = any (p_certificate_ids)
    order by c.worker_id
  loop
    perform pg_advisory_xact_lock(hashtextextended('certificate_reminders:' || v_worker::text, 0));
  end loop;

  for v_id in select distinct u from unnest(p_certificate_ids) u order by u loop
    select c.id, c.worker_id, c.status, c.expires_on, t.name as type_name, w.status as worker_status
    into v_row
    from public.worker_certificates c
    join public.certificate_types t
      on t.organisation_id = c.organisation_id and t.id = c.certificate_type_id
    join public.workers w on w.organisation_id = c.organisation_id and w.id = c.worker_id
    where c.organisation_id = p_organisation_id and c.id = v_id;
    if v_row.id is null then
      raise exception 'That certificate wasn''t found.' using errcode = 'MLCF2';
    end if;
    if v_row.status <> 'active' or v_row.worker_status = 'ended' then
      v_out := v_out || jsonb_build_object('certificate_id', v_id, 'status', 'not_current');
      continue;
    end if;
    if exists (
      select 1 from public.certificate_reminders r
      where r.certificate_id = v_id and r.created_at > now() - interval '7 days'
    ) then
      v_out := v_out || jsonb_build_object('certificate_id', v_id, 'status', 'recent');
      continue;
    end if;
    -- At most 3 inbox reminders a worker in 24 hours (security review L5).
    if (
      select count(*) from public.certificate_reminders r
      where r.organisation_id = p_organisation_id and r.worker_id = v_row.worker_id
        and r.created_at > now() - interval '24 hours'
    ) >= 3 then
      v_out := v_out || jsonb_build_object('certificate_id', v_id, 'status', 'capped');
      continue;
    end if;

    v_title := left('Renew your ' || v_row.type_name, 120);
    v_body := case
      when v_row.expires_on is null then
        format('Please upload your current %s in the app: Me, Certificates.', v_row.type_name)
      when v_row.expires_on < v_today then
        format('Your %s expired on %s. Upload the renewed one in the app: Me, Certificates.',
          v_row.type_name, to_char(v_row.expires_on, 'FMDD Mon YYYY'))
      else
        format('Your %s expires on %s. Upload the renewed one in the app: Me, Certificates.',
          v_row.type_name, to_char(v_row.expires_on, 'FMDD Mon YYYY'))
    end;
    begin
      insert into public.inbox_items (organisation_id, worker_id, kind, title, body, link_path)
      values (p_organisation_id, v_row.worker_id, 'certificate_renewal', v_title, v_body,
        '/m/me/certificates')
      returning id into v_item;
    exception
      when check_violation then
        v_out := v_out || jsonb_build_object('certificate_id', v_id, 'status', 'unsendable');
        continue;
    end;
    insert into public.certificate_reminders (
      organisation_id, certificate_id, worker_id, inbox_item_id, sent_by
    ) values (p_organisation_id, v_id, v_row.worker_id, v_item, v_uid);
    v_out := v_out || jsonb_build_object(
      'certificate_id', v_id, 'status', 'sent', 'worker_id', v_row.worker_id,
      'item_id', v_item, 'title', v_title, 'body', v_body
    );
  end loop;
  return v_out;
end;
$$;

revoke all on function private.add_worker_certificate(uuid, uuid, uuid, uuid, bytea, text, date, date, uuid)
  from public, anon;
revoke all on function private.remove_worker_certificate(uuid, uuid, text) from public, anon;
revoke all on function private.remind_certificate_renewals(uuid, uuid[]) from public, anon;
grant execute on function private.add_worker_certificate(uuid, uuid, uuid, uuid, bytea, text, date, date, uuid)
  to authenticated;
grant execute on function private.remove_worker_certificate(uuid, uuid, text) to authenticated;
grant execute on function private.remind_certificate_renewals(uuid, uuid[]) to authenticated;
revoke all on function private.confirm_worker_certificate(uuid, uuid) from public, anon;
revoke all on function private.reject_worker_certificate(uuid, uuid, text) from public, anon;
grant execute on function private.confirm_worker_certificate(uuid, uuid) to authenticated;
grant execute on function private.reject_worker_certificate(uuid, uuid, text) to authenticated;

create function public.confirm_worker_certificate(
  p_organisation_id uuid,
  p_certificate_id uuid
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.confirm_worker_certificate(p_organisation_id, p_certificate_id)
$$;

create function public.reject_worker_certificate(
  p_organisation_id uuid,
  p_certificate_id uuid,
  p_reason text
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.reject_worker_certificate(p_organisation_id, p_certificate_id, p_reason)
$$;

revoke all on function public.confirm_worker_certificate(uuid, uuid) from public, anon;
revoke all on function public.reject_worker_certificate(uuid, uuid, text) from public, anon;
grant execute on function public.confirm_worker_certificate(uuid, uuid) to authenticated;
grant execute on function public.reject_worker_certificate(uuid, uuid, text) to authenticated;

create function public.add_worker_certificate(
  p_organisation_id uuid,
  p_certificate_id uuid,
  p_worker_id uuid,
  p_certificate_type_id uuid,
  p_number_enc bytea,
  p_number_last4 text,
  p_issued_on date,
  p_expires_on date,
  p_file_id uuid
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.add_worker_certificate(
    p_organisation_id, p_certificate_id, p_worker_id, p_certificate_type_id, p_number_enc,
    p_number_last4, p_issued_on, p_expires_on, p_file_id
  )
$$;

create function public.remove_worker_certificate(
  p_organisation_id uuid,
  p_certificate_id uuid,
  p_reason text
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.remove_worker_certificate(p_organisation_id, p_certificate_id, p_reason)
$$;

create function public.remind_certificate_renewals(
  p_organisation_id uuid,
  p_certificate_ids uuid[]
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.remind_certificate_renewals(p_organisation_id, p_certificate_ids)
$$;

revoke all on function public.add_worker_certificate(uuid, uuid, uuid, uuid, bytea, text, date, date, uuid)
  from public, anon;
revoke all on function public.remove_worker_certificate(uuid, uuid, text) from public, anon;
revoke all on function public.remind_certificate_renewals(uuid, uuid[]) from public, anon;
grant execute on function public.add_worker_certificate(uuid, uuid, uuid, uuid, bytea, text, date, date, uuid)
  to authenticated;
grant execute on function public.remove_worker_certificate(uuid, uuid, text) to authenticated;
grant execute on function public.remind_certificate_renewals(uuid, uuid[]) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 8. Whose certificates the person may read (the roster's warnings)
-- ---------------------------------------------------------------------------------------------

-- Of p_worker_ids, those whose certificates the caller may read under worker_certificates' own
-- rules (editors every worker, line managers their reportees, a worker themselves, and not a
-- custom role hiding People, My team and Roster). The roster says "no licence on file" only for
-- these, never for a worker whose certificates the caller can't see. Invoker: the caller's RLS.
create function public.certificate_readable_workers(
  p_organisation_id uuid,
  p_worker_ids uuid[]
)
returns setof uuid
language sql
stable
security invoker
set search_path = ''
as $$
  select u.id
  from unnest(coalesce(p_worker_ids, '{}')) as u (id)
  where cardinality(p_worker_ids) <= 500
    and p_organisation_id not in (
      select private.hidden_all_area_org_ids(array['people', 'team', 'roster'])
    )
    and (
      -- Editors read the company's workers, so the worker must be one of them.
      (
        p_organisation_id in (
          select private.role_org_ids(array['owner', 'admin', 'hr', 'ops_manager'])
        )
        and exists (
          select 1 from public.workers w
          where w.organisation_id = p_organisation_id and w.id = u.id
        )
      )
      -- Line managers don't read public.workers (slice 4.0b): their reportees in the company.
      or (
        p_organisation_id in (select private.role_org_ids(array['line_manager']))
        and u.id in (select private.my_reportee_ids())
      )
      or (
        p_organisation_id in (select private.user_org_ids())
        and u.id in (select private.my_worker_ids())
      )
    )
$$;

revoke all on function public.certificate_readable_workers(uuid, uuid[]) from public, anon;
grant execute on function public.certificate_readable_workers(uuid, uuid[]) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 9. The managers' daily digest (counts only)
-- ---------------------------------------------------------------------------------------------

-- Per company, on the company's own today: certificates of active workers that entered their
-- warning window today, that expired today (the day after their expiry date), and how many are
-- expiring and expired in all; and workers' own uploads waiting for a check (all of them, and
-- those uploaded in the last 24 hours). Only active certificates count for expiry: an upload
-- waiting for a check changes nothing until it is confirmed (owner, 4 Dec 2026). Only companies
-- with something new today (a warning, an expiry or a new upload to check). Counts only: no
-- names, no numbers. The daily cron job (secret key) reads it; nobody else can.
create function private.certificate_digest_counts()
returns table (
  organisation_id uuid,
  today date,
  entering integer,
  expired_today integer,
  expiring integer,
  expired integer,
  waiting integer,
  waiting_new integer
)
language sql
stable
security definer
set search_path = ''
as $$
  with c as (
    select wc.organisation_id, private.org_today(wc.organisation_id) as today,
      wc.status, wc.expires_on, wc.created_at, t.warn_days
    from public.worker_certificates wc
    join public.certificate_types t
      on t.organisation_id = wc.organisation_id and t.id = wc.certificate_type_id
    join public.workers w on w.organisation_id = wc.organisation_id and w.id = wc.worker_id
    where w.status = 'active'
      and (wc.status = 'pending' or (wc.status = 'active' and wc.expires_on is not null))
  )
  select c.organisation_id, c.today,
    (count(*) filter (where c.status = 'active' and c.expires_on - c.warn_days = c.today))::integer,
    (count(*) filter (where c.status = 'active' and c.expires_on = c.today - 1))::integer,
    (count(*) filter (where c.status = 'active' and c.expires_on >= c.today
      and c.expires_on - c.warn_days <= c.today))::integer,
    (count(*) filter (where c.status = 'active' and c.expires_on < c.today))::integer,
    (count(*) filter (where c.status = 'pending'))::integer,
    (count(*) filter (where c.status = 'pending'
      and c.created_at > now() - interval '24 hours'))::integer
  from c
  group by c.organisation_id, c.today
  having count(*) filter (
    where (c.status = 'active'
        and (c.expires_on - c.warn_days = c.today or c.expires_on = c.today - 1))
      or (c.status = 'pending' and c.created_at > now() - interval '24 hours')
  ) > 0
$$;

revoke all on function private.certificate_digest_counts() from public, anon, authenticated;
grant execute on function private.certificate_digest_counts() to service_role;

create function public.certificate_digest_counts()
returns table (
  organisation_id uuid,
  today date,
  entering integer,
  expired_today integer,
  expiring integer,
  expired integer,
  waiting integer,
  waiting_new integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.certificate_digest_counts()
$$;

revoke all on function public.certificate_digest_counts() from public, anon, authenticated;
grant execute on function public.certificate_digest_counts() to service_role;
