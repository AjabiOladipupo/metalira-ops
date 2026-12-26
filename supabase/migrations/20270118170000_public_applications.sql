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
    public_code is null or (privacy_email is not null and privacy_url is not null and status = 'open')),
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

-- Public CVs are named p-<id>.pdf, so that only they count toward what strangers may store.
alter table public.job_applicants drop constraint job_applicants_cv_path_shape,
  add constraint job_applicants_cv_path_shape check (
    cv_path ~ ('^' || organisation_id::text || '/(p-)?[0-9a-f-]{36}\.pdf$'));

-- Hiring switched off, by the company or by Metalira support (which may lock it), ends every link.
create function private.organisations_unpublish_openings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.job_openings o set public_code = null
  where o.organisation_id = new.id and o.public_code is not null;
  return null;
end;
$$;
create trigger organisations_unpublish_openings after update of hiring_enabled, people_enabled
  on public.organisations for each row
  when (old.hiring_enabled and old.people_enabled and not (new.hiring_enabled and new.people_enabled))
  execute function private.organisations_unpublish_openings();
alter table public.organisations enable always trigger organisations_unpublish_openings;

-- Taking a link away (and nothing else) is allowed whatever is switched off or hidden.
do $patch$
declare
  v_def text := pg_catalog.pg_get_functiondef('private.area_write_guard()'::regprocedure);
  v_anchor constant text := 'if not exists (
    select 1 from public.memberships m
    where m.user_id = v_uid and m.custom_role_id is not null';
begin
  if (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 then
    raise exception 'area_write_guard is not as expected';
  end if;
  execute replace(v_def, v_anchor, $new$-- 5.4b
  if tg_table_name = 'job_openings' and tg_op = 'UPDATE' then
    if not exists (select 1 from new_rows n where to_jsonb(n) ->> 'public_code' is not null)
      and not exists (
        select to_jsonb(n) - 'public_code' - 'updated_at' from new_rows n
        except select to_jsonb(o) - 'public_code' - 'updated_at' from old_rows o
      ) then
      return null;
    end if;
  end if;
  $new$ || v_anchor);
end;
$patch$;

-- HR's own 200 CVs a day is not used up by strangers.
do $patch$
declare
  v_def text := pg_catalog.pg_get_functiondef(
    'private.set_job_applicant_cv(uuid, uuid, uuid, uuid, text, integer, text)'::regprocedure);
  v_anchor constant text := 'and a.cv_added_at > now() - interval ''24 hours''';
begin
  if (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 then
    raise exception 'set_job_applicant_cv is not as expected';
  end if;
  execute replace(v_def, v_anchor, v_anchor || ' and a.cv_path not like ''%/p-%'' /* 5.4b */');
end;
$patch$;

-- Tries on the public page: by the opening, its company and a keyed hash of the network address, with
-- the CV bytes reserved for one that brings a file. Kept a day.
create table private.applicant_tries (
  id bigint generated always as identity primary key,
  opening_id uuid not null,
  organisation_id uuid not null,
  address text not null constraint applicant_tries_address_length check (char_length(address) between 16 and 128),
  -- The wider network (an IPv6 /56), hashed the same way.
  network text not null default '' constraint applicant_tries_network_length check (char_length(network) <= 128),
  -- Set when room was reserved for a CV.
  file_id uuid,
  cv_bytes integer,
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
  if coalesce(p_on, false) then
    perform private.hiring_caller(p_organisation_id);
  else
    -- Off works while Hiring or People is off.
    perform private.hiring_not_lira();
    if private.session_uid() is null or not private.has_role(p_organisation_id, array['owner', 'hr']) then
      raise exception 'Your role can''t do this with hiring.' using errcode = '42501';
    end if;
  end if;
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
  if nullif(btrim(p_privacy_url), '') is null then
    raise exception 'Add the web address of your full notice for applicants.' using errcode = 'MLHG2';
  end if;
  -- 16 random bytes: 22 characters that can go in an address.
  v_code := coalesce(v_row.public_code,
    rtrim(translate(encode(extensions.gen_random_bytes(16), 'base64'), '+/', '-_'), '='));
  update public.job_openings o
  set public_code = v_code, privacy_email = v_email, privacy_url = btrim(p_privacy_url)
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

-- Whether the public page can still take a CV for this opening, for the screen.
create function private.opening_cv_room(p_organisation_id uuid, p_opening_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.hiring_caller(p_organisation_id);
  if not exists (select 1 from public.job_openings o
    where o.organisation_id = p_organisation_id and o.id = p_opening_id) then
    raise exception 'That opening wasn''t found.' using errcode = 'MLHG1';
  end if;
  return private.applicant_cv_room(p_organisation_id, p_opening_id, 2097152);
end;
$$;
create function public.opening_cv_room(p_organisation_id uuid, p_opening_id uuid)
returns boolean language sql set search_path = ''
as $$ select private.opening_cv_room(p_organisation_id, p_opening_id) $$;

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
      'cv_open', private.applicant_cv_room(v_row.organisation_id, v_row.id, 2097152),
      'notice_version', private.applicant_notice_version())
    from public.organisations g where g.id = v_row.organisation_id
  );
end;
$$;

-- Room for one more public CV of this size: 30 MB of them a company (10 MB in its trial), 300 MB for everyone
-- (file storage is shared, docs/OPERATIONS.md), and 30 an opening a day. Counted: the files strangers sent, and what is
-- reserved for uploads still on their way. HR's own files don't count.
create function private.applicant_cv_room(p_organisation_id uuid, p_opening_id uuid, p_bytes integer)
returns boolean
language sql
volatile
security definer
set search_path = ''
as $$
  with held as (
    select split_part(o.name, '/', 1) as org, coalesce((o.metadata ->> 'size')::bigint, 0) as bytes
    from storage.objects o where o.bucket_id = 'applicant-cvs' and o.name like '%/p-%'
    union all
    select t.organisation_id::text, t.cv_bytes::bigint from private.applicant_tries t
    where t.file_id is not null and t.at > now() - interval '10 minutes'
      and not exists (select 1 from storage.objects o where o.bucket_id = 'applicant-cvs'
        and o.name = t.organisation_id::text || '/p-' || t.file_id::text || '.pdf')
  )
  select coalesce(sum(h.bytes), 0) + p_bytes <= 300 * 1048576
    and coalesce(sum(h.bytes) filter (where h.org = p_organisation_id::text), 0) + p_bytes <= 1048576 * case when exists (
      select 1 from public.company_subscriptions s
      where s.organisation_id = p_organisation_id and s.status = 'trialing') then 10 else 30 end
    and (select count(*) from private.applicant_tries t where t.opening_id = p_opening_id
      and t.file_id is not null and t.at > now() - interval '1 day') < 30
  from held h
$$;

-- Counted before anything is stored, and the CV's bytes reserved under the same lock. Null: not taking it
-- (closed, locked or too many tries; the page says the same for each). Otherwise the company and, when
-- there is room for the CV, the file's id; without room the application is still taken.
-- An hour: 5 an address. A day: 15 an address, 30 a wider network, 3 CVs an address, and 100 a company. Past 1,000 in all a company
-- still has its first 10 of the day.
create function private.claim_public_application(p_code text, p_address text, p_cv_bytes integer, p_network text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.job_openings;
  v_company integer;
  v_file uuid;
  v_network text := coalesce(p_network, p_address);
begin
  perform private.applicant_server_only();
  if p_address is null or char_length(p_address) not between 16 and 128
    or char_length(v_network) not between 16 and 128 then
    return null;
  end if;
  -- One at a time, so that tries sent together are each counted.
  perform pg_advisory_xact_lock(hashtextextended('applicant_tries', 0));
  delete from private.applicant_tries t where t.at < now() - interval '1 day';
  select * into v_row from private.public_opening(p_code);
  if v_row.id is null then
    return null;
  end if;
  select count(*) into v_company from private.applicant_tries t where t.organisation_id = v_row.organisation_id;
  if (select count(*) from private.applicant_tries t where t.address = p_address and t.at > now() - interval '1 hour') >= 5
    or (select count(*) from private.applicant_tries t where t.address = p_address) >= 15
    or (select count(*) from private.applicant_tries t where t.network = v_network) >= 30
    or v_company >= 100
    or (v_company >= 10 and (select count(*) from private.applicant_tries t) >= 1000) then
    return null;
  end if;
  if p_cv_bytes between 1 and 2097152
    and (select count(*) from private.applicant_tries t where t.address = p_address and t.file_id is not null) < 3
    and private.applicant_cv_room(v_row.organisation_id, v_row.id, p_cv_bytes) then
    v_file := gen_random_uuid();
  end if;
  insert into private.applicant_tries (opening_id, organisation_id, address, network, file_id, cv_bytes)
  values (v_row.id, v_row.organisation_id, p_address, v_network, v_file, case when v_file is not null then p_cv_bytes end);
  return jsonb_build_object('organisation_id', v_row.organisation_id, 'file_id', v_file);
end;
$$;

-- The daily job's clean-up, so that nothing stays when nobody sends.
create function private.prune_applicant_tries()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform private.applicant_server_only();
  delete from private.applicant_tries t where t.at < now() - interval '1 day';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- 'added'; 'kept' when that address is on the opening already (the first stands, and the page says the
-- same); 'closed' when the link no longer takes it. Everything is checked, by the table's own rules,
-- BEFORE looking for an earlier application, so that a refusal never says whether there is one.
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
  v_first text := btrim(p_first_name);
  v_last text := btrim(p_last_name);
  v_email text := nullif(lower(btrim(p_email)), '');
  v_phone text := nullif(btrim(p_phone), '');
  v_summary text := nullif(btrim(p_summary), '');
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
  if (select count(*) from public.job_applicants a where a.opening_id = v_row.id) >= 2000 then
    return 'closed';
  end if;
  if v_first is null or v_last is null
    or not private.onboarding_text_ok(v_first, 100) or private.has_personal_number(v_first)
    or not private.onboarding_text_ok(v_last, 100) or private.has_personal_number(v_last)
    or (v_email is null and v_phone is null)
    -- A CV or some words: an empty one would hold the address and swallow a later one.
    or (p_file_id is null and v_summary is null)
    or (v_email is not null and (char_length(v_email) not between 6 and 254
      or v_email !~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'))
    or (v_phone is not null and v_phone !~ '^\+?[0-9][0-9 ()-]{5,18}[0-9]$')
    or (v_summary is not null and (char_length(v_summary) > 2000
      or v_summary ~ '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]' or private.has_personal_number(v_summary))) then
    raise exception 'Check what you typed.' using errcode = 'MLHG2';
  end if;
  if p_file_id is not null then
    v_path := v_row.organisation_id::text || '/p-' || p_file_id::text || '.pdf';
    select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype' into v_size, v_type
    from storage.objects o
    where o.bucket_id = 'applicant-cvs' and o.name = v_path and o.created_at > now() - interval '10 minutes';
    if not found or v_size is distinct from p_size_bytes or v_type is distinct from 'application/pdf'
      or p_size_bytes not between 1 and 2097152
      or p_file_name is null or char_length(p_file_name) not between 1 and 120
      or p_file_name ~ '[\x01-\x1f\x7f-\x9f<>"\\/]'
      or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
      raise exception 'The upload doesn''t match the file chosen. Choose it again.' using errcode = 'MLHG2';
    end if;
  end if;
  if exists (
    select 1 from public.job_applicants a where a.opening_id = v_row.id
      and (a.email = v_email or (v_email is null and a.email is null and a.phone = v_phone))
  ) then
    return 'kept';
  end if;
  -- Nobody signed in: the log says the system did it.
  perform set_config('metalira.audit_channel', 'system', true);
  insert into public.job_applicants (
    organisation_id, opening_id, first_name, last_name, email, phone, summary, source, notice_version,
    cv_path, cv_file_name, cv_size_bytes, cv_sha256, cv_added_at
  ) values (
    v_row.organisation_id, v_row.id, v_first, v_last, v_email, v_phone, v_summary, 'public', p_notice_version,
    v_path, case when v_path is not null then p_file_name end, case when v_path is not null then p_size_bytes end,
    case when v_path is not null then p_sha256 end, case when v_path is not null then now() end
  );
  return 'added';
end;
$$;

create function public.public_job_opening(p_code text)
returns jsonb language sql set search_path = ''
as $$ select private.public_job_opening(p_code) $$;
create function public.claim_public_application(
  p_code text, p_address text, p_cv_bytes integer default 0, p_network text default null)
returns jsonb language sql set search_path = ''
as $$ select private.claim_public_application(p_code, p_address, p_cv_bytes, p_network) $$;
create function public.prune_applicant_tries()
returns integer language sql set search_path = ''
as $$ select private.prune_applicant_tries() $$;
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
  v_open constant text[] := array['set_opening_public', 'applicant_page_notice', 'opening_cv_room'];
  v_server constant text[] := array['public_job_opening', 'claim_public_application', 'record_public_application',
    'prune_applicant_tries'];
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public')
      and (p.proname = any (v_open) or p.proname = any (v_server) or p.proname in (
        'applicant_notice_version', 'job_openings_unpublish', 'applicant_server_only', 'public_opening',
        'applicant_cv_room', 'organisations_unpublish_openings'))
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
