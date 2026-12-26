-- Slice 5.4b: the public application page (docs/PHASE_12_WAVE_5.md "5.4b Public application page").
--
-- A link, /apply/<code>, on which somebody with no sign-in applies for one opening. LOCKED until the
-- owner's lawyer approves the applicant notice (decision 11): private.applicant_notice_version() is null
-- today, and while it is, no link can be made and no link opens or takes anything, for any writer. The
-- migration that records the approval restates that one function with the approved version, in the same
-- pull request as the approved text (docs/legal/applicant-notice.md). The server also needs
-- LEGAL_DOCS_APPROVED. No company setting reaches either.
--
-- Nothing here is callable signed out: the server calls with the secret key after checking the request.
--
-- Error code added: MLHG6 the application page is locked until the notice is approved.

set local lock_timeout = '5s';

-- The approved applicant notice. None yet. The approval migration makes it, for example, select '1.0'.
create function private.applicant_notice_version()
returns text
language sql
immutable
set search_path = ''
as $$ select null::text $$;

alter table public.job_openings
  add column public_code text
    constraint job_openings_public_code_format check (public_code ~ '^[A-Za-z0-9_-]{22}$'),
  add column privacy_email text
    constraint job_openings_privacy_email_format check (
      privacy_email = lower(privacy_email) and char_length(privacy_email) between 6 and 254
      and privacy_email ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  add column privacy_url text
    constraint job_openings_privacy_url_format check (
      char_length(privacy_url) <= 300 and privacy_url ~ '^https://[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+(/[^\s<>"''\\]*)?$'),
  add constraint job_openings_public_needs_contact check (
    public_code is null or (privacy_email is not null and status = 'open')),
  add constraint job_openings_public_code_key unique (public_code);
comment on column public.job_openings.public_code is
  'Slice 5.4b: the code of the public application link, null while there is none. Not a secret: the company shares it. Written only by set_opening_public; cleared when the opening closes.';

-- A closed opening has no link, whoever closes it. Reopening doesn't bring the old one back.
create function private.job_openings_unpublish()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status <> 'open' then
    new.public_code := null;
  end if;
  return new;
end;
$$;
create trigger job_openings_unpublish before insert or update on public.job_openings
  for each row execute function private.job_openings_unpublish();
alter table public.job_openings enable always trigger job_openings_unpublish;

-- Tries on the public page: by the opening, its company and a hashed network address. Kept a day.
create table private.applicant_tries (
  id bigint generated always as identity primary key,
  opening_id uuid not null,
  organisation_id uuid not null,
  address text not null constraint applicant_tries_address_length check (char_length(address) between 16 and 128),
  at timestamptz not null default now()
);
create index applicant_tries_address_idx on private.applicant_tries (address, at);
create index applicant_tries_org_idx on private.applicant_tries (organisation_id, at);
create index applicant_tries_at_idx on private.applicant_tries (at);
alter table private.applicant_tries enable row level security;
revoke all on table private.applicant_tries from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- The company's side
-- ---------------------------------------------------------------------------------------------

-- Turns an opening's link on or off. Off always works; on needs the approved notice. The link stays the
-- same while it is on, and turning it off ends it for good.
create function private.set_opening_public(
  p_organisation_id uuid, p_opening_id uuid, p_on boolean, p_privacy_email text, p_privacy_url text
)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.job_openings;
  v_email text := nullif(lower(btrim(p_privacy_email)), '');
  v_code text;
begin
  perform private.hiring_caller(p_organisation_id);
  select o.* into v_row from public.job_openings o
  where o.organisation_id = p_organisation_id and o.id = p_opening_id for update;
  if v_row.id is null then
    raise exception 'That opening wasn''t found.' using errcode = 'MLHG1';
  end if;
  if not coalesce(p_on, false) then
    update public.job_openings o set public_code = null where o.id = v_row.id;
    return null;
  end if;
  if private.applicant_notice_version() is null then
    raise exception 'The public application page is locked until the applicant notice is approved.'
      using errcode = 'MLHG6';
  end if;
  if v_row.status <> 'open' then
    raise exception 'Open the opening again first.' using errcode = 'MLHG3';
  end if;
  if v_email is null then
    raise exception 'Add the email address applicants write to about their details.' using errcode = 'MLHG2';
  end if;
  -- 16 random bytes: 22 characters that can go in an address.
  v_code := coalesce(v_row.public_code,
    rtrim(translate(encode(extensions.gen_random_bytes(16), 'base64'), '+/', '-_'), '='));
  update public.job_openings o
  set public_code = v_code, privacy_email = v_email, privacy_url = nullif(btrim(p_privacy_url), '')
  where o.id = v_row.id;
  return v_code;
end;
$$;

create function public.set_opening_public(
  p_organisation_id uuid, p_opening_id uuid, p_on boolean, p_privacy_email text default null,
  p_privacy_url text default null
)
returns text language sql set search_path = ''
as $$ select private.set_opening_public(p_organisation_id, p_opening_id, p_on, p_privacy_email, p_privacy_url) $$;

-- For the screen: whether links can be made at all.
create function private.applicant_page_notice()
returns text
language sql
stable
security definer
set search_path = ''
as $$ select private.applicant_notice_version() $$;
create function public.applicant_page_notice()
returns text language sql stable set search_path = ''
as $$ select private.applicant_page_notice() $$;

-- ---------------------------------------------------------------------------------------------
-- The signed-out page (the secret key only)
-- ---------------------------------------------------------------------------------------------

create function private.applicant_server_only()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server takes public applications.' using errcode = '42501';
  end if;
end;
$$;

-- The one rule for "this link takes applications". An empty row for every reason it doesn't.
create function private.public_opening(p_code text)
returns public.job_openings
language sql
stable
security definer
set search_path = ''
as $$
  select o.*
  from public.job_openings o
  join public.organisations g on g.id = o.organisation_id
  where o.public_code = p_code and o.status = 'open'
    and private.applicant_notice_version() is not null
    and g.hiring_enabled and g.people_enabled
    and private.company_hold(g.id) is null
    and not exists (select 1 from public.company_subscriptions s where s.organisation_id = g.id and s.status = 'read_only')
    and not exists (select 1 from public.company_closures c where c.organisation_id = g.id and c.cancelled_at is null)
$$;

create function private.public_job_opening(p_code text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.job_openings;
begin
  perform private.applicant_server_only();
  select * into v_row from private.public_opening(p_code);
  if v_row.id is null then
    return null;
  end if;
  -- Nothing about places or departments: a site's name can name the company's client.
  return (
    select jsonb_build_object('title', v_row.title, 'description', v_row.description, 'company_name', g.name,
      'privacy_email', v_row.privacy_email, 'privacy_url', v_row.privacy_url,
      'notice_version', private.applicant_notice_version())
    from public.organisations g where g.id = v_row.organisation_id
  );
end;
$$;

-- Room for one more CV of 4 MB from strangers: 100 MB of them a company, 300 MB for everyone, because
-- file storage is shared (docs/OPERATIONS.md).
create function private.applicant_cv_room(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum((o.metadata ->> 'size')::bigint), 0) <= 300 * 1048576
    and coalesce(sum((o.metadata ->> 'size')::bigint)
      filter (where o.name like p_organisation_id::text || '/%'), 0) <= 100 * 1048576
  from storage.objects o where o.bucket_id = 'applicant-cvs'
$$;

-- Counted before anything is stored. Null: not taking it (closed, locked or too many tries; the page
-- says the same for each). Otherwise the company, for the CV's path.
-- An hour: 5 an address. A day: 15 an address, 100 an opening or company, 1,000 in all.
create function private.claim_public_application(p_code text, p_address text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.job_openings;
begin
  perform private.applicant_server_only();
  if p_address is null or char_length(p_address) not between 16 and 128 then
    return null;
  end if;
  -- One at a time, so that tries sent together are each counted.
  perform pg_advisory_xact_lock(hashtextextended('applicant_tries', 0));
  delete from private.applicant_tries t where t.at < now() - interval '1 day';
  select * into v_row from private.public_opening(p_code);
  if v_row.id is null
    or (select count(*) from private.applicant_tries t where t.address = p_address and t.at > now() - interval '1 hour') >= 5
    or (select count(*) from private.applicant_tries t where t.address = p_address) >= 15
    or (select count(*) from private.applicant_tries t where t.organisation_id = v_row.organisation_id) >= 100
    or (select count(*) from private.applicant_tries t) >= 1000
    or not private.applicant_cv_room(v_row.organisation_id) then
    return null;
  end if;
  insert into private.applicant_tries (opening_id, organisation_id, address)
  values (v_row.id, v_row.organisation_id, p_address);
  return v_row.organisation_id;
end;
$$;

-- 'added'; 'kept' when that address is on the opening already (the first stands, and the page says the
-- same); 'closed' when the link no longer takes it.
create function private.record_public_application(
  p_code text, p_notice_version text, p_first_name text, p_last_name text, p_email text, p_phone text,
  p_summary text, p_file_id uuid, p_file_name text, p_size_bytes integer, p_sha256 text
)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.job_openings;
  v_email text := nullif(lower(btrim(p_email)), '');
  v_phone text := nullif(btrim(p_phone), '');
  v_path text;
  v_size bigint;
  v_type text;
begin
  perform private.applicant_server_only();
  select * into v_row from private.public_opening(p_code);
  if v_row.id is null or p_notice_version is distinct from private.applicant_notice_version() then
    return 'closed';
  end if;
  -- The lock an opening's closing and HR's own adding take.
  perform 1 from public.job_openings o where o.id = v_row.id and o.public_code = p_code for update;
  if not found then
    return 'closed';
  end if;
  if v_email is null and v_phone is null then
    raise exception 'Add an email address or a phone number.' using errcode = 'MLHG2';
  end if;
  if (select count(*) from public.job_applicants a where a.opening_id = v_row.id) >= 2000 then
    return 'closed';
  end if;
  if exists (
    select 1 from public.job_applicants a where a.opening_id = v_row.id
      and (a.email = v_email or (v_email is null and a.email is null and a.phone = v_phone))
  ) then
    return 'kept';
  end if;
  if p_file_id is not null then
    v_path := v_row.organisation_id::text || '/' || p_file_id::text || '.pdf';
    select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype' into v_size, v_type
    from storage.objects o
    where o.bucket_id = 'applicant-cvs' and o.name = v_path and o.created_at > now() - interval '10 minutes';
    if not found or v_size is distinct from p_size_bytes or v_type is distinct from 'application/pdf'
      or p_size_bytes > 4194304 then
      raise exception 'The upload doesn''t match the file chosen. Choose it again.' using errcode = 'MLHG2';
    end if;
  end if;
  -- Nobody signed in: the log says the system did it.
  perform set_config('metalira.audit_channel', 'system', true);
  insert into public.job_applicants (
    organisation_id, opening_id, first_name, last_name, email, phone, summary, source, notice_version,
    cv_path, cv_file_name, cv_size_bytes, cv_sha256, cv_added_at
  ) values (
    v_row.organisation_id, v_row.id, btrim(p_first_name), btrim(p_last_name), v_email, v_phone,
    nullif(btrim(p_summary), ''), 'public', p_notice_version,
    v_path, case when v_path is not null then p_file_name end, case when v_path is not null then p_size_bytes end,
    case when v_path is not null then p_sha256 end, case when v_path is not null then now() end
  );
  return 'added';
end;
$$;

create function public.public_job_opening(p_code text)
returns jsonb language sql set search_path = ''
as $$ select private.public_job_opening(p_code) $$;
create function public.claim_public_application(p_code text, p_address text)
returns uuid language sql set search_path = ''
as $$ select private.claim_public_application(p_code, p_address) $$;
create function public.record_public_application(
  p_code text, p_notice_version text, p_first_name text, p_last_name text, p_email text default null,
  p_phone text default null, p_summary text default null, p_file_id uuid default null,
  p_file_name text default null, p_size_bytes integer default null, p_sha256 text default null
)
returns text language sql set search_path = ''
as $$ select private.record_public_application(p_code, p_notice_version, p_first_name, p_last_name, p_email,
  p_phone, p_summary, p_file_id, p_file_name, p_size_bytes, p_sha256) $$;

do $grants$
declare
  v_fn regprocedure;
  v_open constant text[] := array['set_opening_public', 'applicant_page_notice'];
  v_server constant text[] := array['public_job_opening', 'claim_public_application', 'record_public_application'];
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public')
      and (p.proname = any (v_open) or p.proname = any (v_server) or p.proname in (
        'applicant_notice_version', 'job_openings_unpublish', 'applicant_server_only', 'public_opening',
        'applicant_cv_room'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_open)
  loop
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_server)
  loop
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end;
$grants$;
