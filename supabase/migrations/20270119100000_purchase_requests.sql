-- Slice 6.2: purchase requests (docs/PHASE_12_WAVE_6.md "6.2 Purchase requests" and "What 6.2 built").
--
-- A manager says what they want to buy, why, about how much and by when, with a quote if they like.
-- The person the owner picked approves first, then an owner. The owner's own request is decided by
-- that first approver alone. Nobody approves their own, except a sole owner who is also the first
-- approver, whose request is kept and marked "no second approver". No money moves.
--
-- Wave 6 is one part of the app, "Buying": organisations.buying_enabled, off until an owner or an
-- admin turns it on, in the Costs area. Later slices (6.3) use private.assert_buying_on.
--
-- 1. purchase_requests: the request and where it stands. Its words live in the versions.
-- 2. purchase_request_versions: insert-only; every change to a request is the next version and
--    starts the approvals again.
-- 3. purchase_request_decisions: insert-only; each approval or no, on one version.
-- 4. purchase_quotes: a PDF or photo in the private `purchase-quotes` bucket, checked by the
--    server from its bytes before a request may carry it.
--
-- Error codes: MLBY0 never through Lira; MLBY1 a request that isn't there; MLBY2 Buying isn't on;
-- MLBY3 something entered or a quote that can't be used; MLBY4 one's own; MLBY5 it isn't waiting
-- for that; MLBY6 the first approver; MLBY7 a daily limit; MLBY8 history is kept as written.

set local lock_timeout = '5s';

-- =============================================================================================
-- 1. The switch and the first approver (no grant of update: only the functions below write them)
-- =============================================================================================

alter table public.organisations add column buying_enabled boolean not null default false;
alter table public.organisations add column purchase_first_approver_id uuid;
comment on column public.organisations.buying_enabled is
  'Wave 6: Buying (purchase requests, then suppliers and bills). Off until an owner or an admin turns it on (set_buying). Off deletes nothing.';
comment on column public.organisations.purchase_first_approver_id is
  'Slice 6.2: the login the owner picked to approve purchase requests first (set_purchase_first_approver).';

create function private.purchase_not_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Purchase requests are sent and approved on screen, not through Lira.'
      using errcode = 'MLBY0';
  end if;
end;
$$;

create function private.buying_on(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select o.buying_enabled from public.organisations o where o.id = p_organisation_id), false)
$$;

create function private.assert_buying_on(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.buying_on(p_organisation_id) then
    raise exception 'Buying isn''t switched on for your company.' using errcode = 'MLBY2';
  end if;
end;
$$;

-- =============================================================================================
-- 2. Tables
-- =============================================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'purchase-quotes', 'purchase-quotes', false, 10485760,
  array['application/pdf', 'image/png', 'image/jpeg']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create table public.purchase_quotes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  file_ext text not null
    constraint purchase_quotes_ext_value check (file_ext in ('pdf', 'png', 'jpg')),
  storage_path text not null constraint purchase_quotes_storage_path_key unique,
  size_bytes bigint
    constraint purchase_quotes_size_range check (size_bytes between 1 and 10485760),
  sha256 text constraint purchase_quotes_sha256_format check (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by uuid not null,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint purchase_quotes_organisation_id_id_key unique (organisation_id, id),
  constraint purchase_quotes_path_shape check (
    storage_path = organisation_id::text || '/' || id::text || '.' || file_ext
  ),
  constraint purchase_quotes_confirmed_shape check (
    (confirmed_at is null) = (sha256 is null) and (confirmed_at is null) = (size_bytes is null)
  )
);
create index purchase_quotes_uploader_idx on public.purchase_quotes (uploaded_by, created_at);
comment on table public.purchase_quotes is
  'Slice 6.2: quotes in the private purchase-quotes bucket. A row is made before the upload and confirmed by the server after checking the bytes.';

create table public.purchase_requests (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  requested_by uuid not null,
  version integer not null default 1,
  status text not null default 'waiting'
    constraint purchase_requests_status_value check (
      status in ('waiting', 'approved', 'rejected', 'withdrawn')
    ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint purchase_requests_organisation_id_id_key unique (organisation_id, id)
);
create index purchase_requests_org_idx on public.purchase_requests (organisation_id, created_at desc, id);
create index purchase_requests_waiting_idx on public.purchase_requests (organisation_id)
  where status = 'waiting';
comment on table public.purchase_requests is
  'Slice 6.2: purchase requests and where each stands. Written only by the functions; never deleted.';

create table public.purchase_request_versions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  request_id uuid not null,
  version integer not null,
  title text not null
    constraint purchase_request_versions_title_text check (
      title = btrim(title) and char_length(title) between 3 and 120
      and title !~ '[\x01-\x1f\x7f-\x9f<>]' and title !~* '(://|www\.)'
      and not private.has_personal_number(title)
    ),
  reason text not null
    constraint purchase_request_versions_reason_text check (
      reason = btrim(reason) and char_length(reason) between 3 and 500
      and reason !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]' and reason !~* '(://|www\.)'
      and not private.has_personal_number(reason)
    ),
  amount_kobo bigint not null
    constraint purchase_request_versions_amount_range check (amount_kobo between 1 and 100000000000),
  currency text not null default 'NGN'
    constraint purchase_request_versions_currency check (currency = 'NGN'),
  needed_by date not null,
  quote_id uuid,
  -- Was the requester an owner when they sent it: it decides who approves.
  by_owner boolean not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint purchase_request_versions_key unique (request_id, version),
  constraint purchase_request_versions_request_fkey foreign key (organisation_id, request_id)
    references public.purchase_requests (organisation_id, id),
  constraint purchase_request_versions_quote_fkey foreign key (organisation_id, quote_id)
    references public.purchase_quotes (organisation_id, id)
);
create index purchase_request_versions_quote_idx on public.purchase_request_versions (quote_id);
comment on table public.purchase_request_versions is
  'Slice 6.2: what was asked, one row for each version. Insert-only.';

create table public.purchase_request_decisions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  request_id uuid not null,
  version integer not null,
  step text not null
    constraint purchase_request_decisions_step_value check (step in ('first', 'final')),
  decision text not null
    constraint purchase_request_decisions_value check (decision in ('approved', 'rejected')),
  reason text
    constraint purchase_request_decisions_reason_text check (
      reason = btrim(reason) and char_length(reason) between 3 and 300
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]' and reason !~* '(://|www\.)'
      and not private.has_personal_number(reason)
    ),
  no_second_approver boolean not null default false,
  decided_by uuid not null,
  created_at timestamptz not null default now(),
  constraint purchase_request_decisions_step_key unique (request_id, version, step),
  constraint purchase_request_decisions_version_fkey foreign key (request_id, version)
    references public.purchase_request_versions (request_id, version),
  constraint purchase_request_decisions_request_fkey foreign key (organisation_id, request_id)
    references public.purchase_requests (organisation_id, id),
  constraint purchase_request_decisions_no_needs_reason check (decision <> 'rejected' or reason is not null)
);
create index purchase_request_decisions_by_idx on public.purchase_request_decisions (decided_by);
comment on table public.purchase_request_decisions is
  'Slice 6.2: each approval or no, on one version of a request. Insert-only.';

create function private.purchase_history()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'A purchase request''s history is kept as written.' using errcode = 'MLBY8';
end;
$$;

create function private.purchase_requests_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.id, new.organisation_id, new.requested_by, new.created_at)
      is distinct from (old.id, old.organisation_id, old.requested_by, old.created_at)
    or new.version < old.version or old.status = 'withdrawn' then
    raise exception 'A purchase request''s history is kept as written.' using errcode = 'MLBY8';
  end if;
  return new;
end;
$$;

create function private.purchase_quotes_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.confirmed_at is not null
    or (new.id, new.organisation_id, new.file_ext, new.storage_path, new.uploaded_by, new.created_at)
      is distinct from (old.id, old.organisation_id, old.file_ext, old.storage_path, old.uploaded_by, old.created_at) then
    raise exception 'A quote is kept as written.' using errcode = 'MLBY8';
  end if;
  return new;
end;
$$;

do $guards$
declare
  t text;
  g text;
begin
  foreach t in array array[
    'purchase_quotes', 'purchase_requests', 'purchase_request_versions', 'purchase_request_decisions'
  ] loop
    g := case t
      when 'purchase_requests' then 'purchase_requests_guard'
      when 'purchase_quotes' then 'purchase_quotes_guard'
      else 'purchase_history' end;
    execute format('create trigger %I before update on public.%I
      for each row execute function private.%I()', t || '_guard_upd', t, g);
    execute format('create trigger %I before delete on public.%I
      for each row when (not private.deleting_company_row(old.organisation_id))
      execute function private.purchase_history()', t || '_guard_del', t);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
    execute format('create trigger %I after insert or update on public.%I
      for each row execute function private.audit_row_change()', t || '_audit', t);
    execute format('alter table public.%I enable always trigger %I', t, t || '_guard_upd');
    execute format('alter table public.%I enable always trigger %I', t, t || '_guard_del');
    execute format('alter table public.%I enable always trigger %I', t, t || '_no_truncate');
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to authenticated, service_role', t);
  end loop;
end;
$guards$;

create trigger purchase_requests_set_updated_at before update on public.purchase_requests
  for each row execute function private.set_updated_at();

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('purchase_quotes', '{costs}', null, null, false, null),
  ('purchase_requests', '{costs}', null, null, false, null),
  ('purchase_request_versions', '{costs}', null, null, false, null),
  ('purchase_request_decisions', '{costs}', null, null, false, null);

-- =============================================================================================
-- 3. Who
-- =============================================================================================

-- Manager-app members of a company (a worker login holds no manager pack).
create function private.purchase_packs()
returns public.membership_role[]
language sql
immutable
set search_path = ''
as $$
  select private.manager_packs() || 'projects'::public.membership_role
$$;

create function private.purchase_is_member(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = private.session_uid()
      and m.packs && private.purchase_packs()
  )
  and not private.member_area_hidden(p_organisation_id, private.session_uid(), 'costs')
$$;

create function private.purchase_is_owner(p_organisation_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_user_id
      and 'owner' = any (m.packs::text[])
  )
$$;

create function private.purchase_owner_count(p_organisation_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(distinct m.user_id)::integer from public.memberships m
  where m.organisation_id = p_organisation_id and 'owner' = any (m.packs::text[])
$$;

-- May this login be the first approver: an operations manager, Finance, admin or owner who sees Costs.
create function private.purchase_can_be_first(p_organisation_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_user_id
      and m.packs && array['owner', 'admin', 'finance', 'ops_manager']::public.membership_role[]
  )
  and not private.member_area_hidden(p_organisation_id, p_user_id, 'costs')
$$;

-- Is this login still a manager of the company (a requester who has left is not).
create function private.purchase_still_manager(p_organisation_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_user_id
      and m.packs && private.purchase_packs()
  )
$$;

-- The first approver while they can still act, else null.
create function private.purchase_first_approver(p_organisation_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select o.purchase_first_approver_id from public.organisations o
  where o.id = p_organisation_id
    and private.purchase_can_be_first(o.id, o.purchase_first_approver_id)
$$;

-- Companies where the caller reads every request: owner, super admin, Finance, operations manager,
-- and the first approver.
create function private.purchase_read_all_org_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select private.role_org_ids(array['owner', 'super_admin', 'finance', 'ops_manager'])
  union
  select o.id from public.organisations o
  where o.purchase_first_approver_id = (select private.session_uid())
    and private.purchase_can_be_first(o.id, o.purchase_first_approver_id)
$$;

-- The caller's own requests, and ones they have decided.
create function private.purchase_my_request_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select r.id from public.purchase_requests r where r.requested_by = (select private.session_uid())
  union
  select d.request_id from public.purchase_request_decisions d
  where d.decided_by = (select private.session_uid())
$$;

create function private.purchase_may_read(p_organisation_id uuid, p_request_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.purchase_is_member(p_organisation_id)
    and (
      p_organisation_id in (select private.purchase_read_all_org_ids())
      or p_request_id in (select private.purchase_my_request_ids())
    )
$$;

-- The one rule of who decides next. No row: the caller may not decide it now.
create function private.purchase_turn(p_request public.purchase_requests)
returns table (step text, no_second boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org uuid := p_request.organisation_id;
  v_me uuid := private.session_uid();
  v_first uuid := private.purchase_first_approver(p_request.organisation_id);
  v_owner boolean;
  v_owners integer;
  v_by_owner boolean;
  v_first_by uuid;
begin
  -- Nothing to decide while Buying is off, or once the requester has left.
  if v_me is null or p_request.status <> 'waiting' or not private.purchase_is_member(v_org)
    or not private.buying_on(v_org)
    or not private.purchase_still_manager(v_org, p_request.requested_by) then
    return;
  end if;
  v_owner := private.purchase_is_owner(v_org, v_me);
  v_owners := private.purchase_owner_count(v_org);
  select v.by_owner into v_by_owner from public.purchase_request_versions v
  where v.request_id = p_request.id and v.version = p_request.version;
  -- Sent as an owner who no longer is one: an ordinary request.
  v_by_owner := v_by_owner and private.purchase_is_owner(v_org, p_request.requested_by);

  if v_by_owner then
    -- The owner's own request: the first approver alone.
    if v_me = p_request.requested_by then
      if v_owner and v_owners = 1 and v_first = v_me then
        return query select 'final'::text, true;
      end if;
    elsif v_first is not null and v_first <> p_request.requested_by then
      if v_me = v_first then
        return query select 'final'::text, false;
      end if;
    elsif v_owner then
      -- The first approver is the requester (or gone): another owner.
      return query select 'final'::text, false;
    end if;
    return;
  end if;

  if v_me = p_request.requested_by then
    return;
  end if;
  select d.decided_by into v_first_by from public.purchase_request_decisions d
  where d.request_id = p_request.id and d.version = p_request.version and d.step = 'first';
  if v_first_by is not null or v_first = p_request.requested_by then
    -- The owner's step. A second owner, when the one who gave the first is not the only one.
    if v_owner and (v_first_by is distinct from v_me or v_owners = 1) then
      return query select 'final'::text, coalesce(v_first_by = v_me, false);
    end if;
  elsif v_me = v_first then
    if v_owner and v_owners = 1 then
      return query select 'final'::text, false;
    else
      return query select 'first'::text, false;
    end if;
  end if;
end;
$$;

-- Asked by the trigger's WHEN, so that only the chosen person's membership queues the deferred
-- check (a queued check blocks a later ALTER TABLE in the same transaction).
create function private.is_purchase_first_approver(p_organisation_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.organisations o
    where o.id = p_organisation_id and o.purchase_first_approver_id = p_user_id
  );
$$;
revoke all on function private.is_purchase_first_approver(uuid, uuid) from public, anon;
grant execute on function private.is_purchase_first_approver(uuid, uuid) to authenticated, service_role;

-- A first approver who is removed, or whose role no longer qualifies, is forgotten, so that
-- coming back later doesn't make them the approver again unasked. Deferred: a role swapped inside
-- one transaction keeps them.
create function private.purchase_first_approver_left()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  update public.organisations o set purchase_first_approver_id = null
  where o.id = old.organisation_id and o.purchase_first_approver_id = old.user_id
    and not private.purchase_can_be_first(o.id, old.user_id);
  return null;
end;
$$;

create constraint trigger memberships_purchase_approver
  after update or delete on public.memberships
  deferrable initially deferred
  for each row when (
    not private.deleting_company_row(old.organisation_id)
    and (private.is_purchase_first_approver(old.organisation_id, old.user_id) is true)
  )
  execute function private.purchase_first_approver_left();

do $policies$
declare
  t text;
begin
  foreach t in array array[
    'purchase_quotes', 'purchase_requests', 'purchase_request_versions', 'purchase_request_decisions'
  ] loop
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_all_area_org_ids(array[''costs''])))', t || '_area', t);
    -- Someone who has left reads nothing, their own requests included.
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id in (select private.role_org_ids(array[''owner'', ''super_admin'', ''admin'',
        ''hr'', ''finance'', ''ops_manager'', ''line_manager'', ''projects''])))', t || '_member', t);
  end loop;
end;
$policies$;

create policy purchase_requests_select on public.purchase_requests for select to authenticated using (
  organisation_id in (select private.purchase_read_all_org_ids())
  or requested_by = (select private.session_uid())
  or id in (select private.purchase_my_request_ids())
);
create policy purchase_request_versions_select on public.purchase_request_versions for select to authenticated using (
  organisation_id in (select private.purchase_read_all_org_ids())
  or request_id in (select private.purchase_my_request_ids())
);
create policy purchase_request_decisions_select on public.purchase_request_decisions for select to authenticated using (
  organisation_id in (select private.purchase_read_all_org_ids())
  or request_id in (select private.purchase_my_request_ids())
);
-- A quote: its uploader, or whoever reads a request that carries it.
create policy purchase_quotes_select on public.purchase_quotes for select to authenticated using (
  organisation_id in (select private.purchase_read_all_org_ids())
  or uploaded_by = (select private.session_uid())
  or id in (
    select v.quote_id from public.purchase_request_versions v
    where v.request_id in (select private.purchase_my_request_ids())
  )
);

-- =============================================================================================
-- 4. The switch and the first approver
-- =============================================================================================

create function private.set_buying(p_organisation_id uuid, p_enabled boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.purchase_not_lira();
  if private.session_uid() is null or p_organisation_id is null or p_enabled is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'admin']) then
    raise exception 'Only an owner or admin switches Buying on or off.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  update public.organisations o set buying_enabled = p_enabled
  where o.id = p_organisation_id and o.buying_enabled is distinct from p_enabled;
end;
$$;

create function private.set_purchase_first_approver(p_organisation_id uuid, p_user_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.purchase_not_lira();
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner chooses who approves first.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_user_id is null or not private.purchase_can_be_first(p_organisation_id, p_user_id) then
    raise exception 'Choose an operations manager, Finance, admin or owner who can see Costs.'
      using errcode = 'MLBY6';
  end if;
  update public.organisations o set purchase_first_approver_id = p_user_id
  where o.id = p_organisation_id and o.purchase_first_approver_id is distinct from p_user_id;
end;
$$;

create function private.purchase_person_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select nullif(btrim(p.full_name), '') from public.profiles p where p.user_id = p_user_id),
    'A manager')
$$;

-- What the screens need to know. Candidates are listed for owners only.
create function private.purchase_state(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_org public.organisations;
  v_owner boolean;
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, private.purchase_packs()::text[]) then
    raise exception 'Sign in to your company first.' using errcode = '42501';
  end if;
  select * into v_org from public.organisations o where o.id = p_organisation_id;
  v_owner := private.has_role(p_organisation_id, array['owner']);
  return jsonb_build_object(
    'enabled', v_org.buying_enabled,
    'can_raise', v_org.buying_enabled and private.purchase_is_member(p_organisation_id),
    'first_approver_id', v_org.purchase_first_approver_id,
    'first_approver_name', case when v_org.purchase_first_approver_id is null then null
      else private.purchase_person_name(v_org.purchase_first_approver_id) end,
    'first_approver_ok', private.purchase_first_approver(p_organisation_id) is not null,
    'can_switch', private.has_role(p_organisation_id, array['owner', 'super_admin', 'admin']),
    'can_choose', v_owner,
    'candidates', case when v_owner then coalesce((
      select jsonb_agg(jsonb_build_object('user_id', c.user_id, 'name', c.name, 'roles', c.roles)
        order by c.name, c.user_id)
      from (
        select m.user_id, private.purchase_person_name(m.user_id) as name,
          array(select p from unnest(m.packs::text[]) p
            where p in ('owner', 'admin', 'finance', 'ops_manager')) as roles
        from public.memberships m
        where m.organisation_id = p_organisation_id
          and private.purchase_can_be_first(p_organisation_id, m.user_id)
      ) c
    ), '[]'::jsonb) else '[]'::jsonb end
  );
end;
$$;

-- =============================================================================================
-- 5. Quotes
-- =============================================================================================

create function private.start_purchase_quote(p_organisation_id uuid, p_file_ext text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_id uuid := gen_random_uuid();
  v_path text;
begin
  perform private.purchase_not_lira();
  if v_uid is null or p_organisation_id is null or not private.purchase_is_member(p_organisation_id) then
    raise exception 'Your role can''t send purchase requests.' using errcode = '42501';
  end if;
  perform private.assert_buying_on(p_organisation_id);
  if p_file_ext is null or p_file_ext not in ('pdf', 'png', 'jpg') then
    raise exception 'Attach a PDF, PNG or JPEG.' using errcode = 'MLBY3';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('purchase_quote:' || v_uid::text, 0));
  if (select count(*) from public.purchase_quotes q
      where q.uploaded_by = v_uid and q.created_at > now() - interval '1 day') >= 30 then
    raise exception 'That is a lot of files for one day. Try again tomorrow.' using errcode = 'MLBY7';
  end if;
  v_path := p_organisation_id::text || '/' || v_id::text || '.' || p_file_ext;
  insert into public.purchase_quotes (id, organisation_id, file_ext, storage_path, uploaded_by)
  values (v_id, p_organisation_id, p_file_ext, v_path, v_uid);
  return jsonb_build_object('id', v_id, 'path', v_path);
end;
$$;

-- The server's word (secret key only) that the bytes are what the row says.
create function private.confirm_purchase_quote(
  p_actor uuid, p_organisation_id uuid, p_quote_id uuid, p_size_bytes bigint, p_sha256 text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_q public.purchase_quotes;
begin
  select * into v_q from public.purchase_quotes q
  where q.organisation_id = p_organisation_id and q.id = p_quote_id and q.uploaded_by = p_actor
  for update;
  if not found then
    raise exception 'Choose the quote again.' using errcode = 'MLBY3';
  end if;
  if v_q.confirmed_at is not null then
    return;
  end if;
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'purchase-quotes' and o.name = v_q.storage_path
  ) then
    raise exception 'The quote didn''t arrive. Choose it again.' using errcode = 'MLBY3';
  end if;
  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.audit_actor', p_actor::text, true);
  update public.purchase_quotes q
  set size_bytes = p_size_bytes, sha256 = p_sha256, confirmed_at = now()
  where q.id = v_q.id;
end;
$$;

-- =============================================================================================
-- 6. Raise, change, withdraw, decide
-- =============================================================================================

-- Sends a new request (p_request_id null) or changes one's own, which starts the approvals again.
create function private.save_purchase_request(
  p_organisation_id uuid,
  p_request_id uuid,
  p_title text,
  p_reason text,
  p_amount_kobo bigint,
  p_needed_by date,
  p_quote_id uuid,
  p_version integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_req public.purchase_requests;
  v_old public.purchase_request_versions;
  v_first uuid;
  v_by_owner boolean;
  v_version integer := 1;
  v_alone boolean;
  v_title text := btrim(p_title);
  v_reason text := btrim(replace(p_reason, E'\r\n', E'\n'));
  v_today date;
begin
  perform private.purchase_not_lira();
  if v_uid is null or p_organisation_id is null or not private.purchase_is_member(p_organisation_id) then
    raise exception 'Your role can''t send purchase requests.' using errcode = '42501';
  end if;
  perform private.assert_buying_on(p_organisation_id);
  select (now() at time zone o.timezone)::date into v_today
  from public.organisations o where o.id = p_organisation_id;
  v_first := private.purchase_first_approver(p_organisation_id);
  if v_first is null then
    raise exception 'An owner must choose who approves first (Settings > Buying).' using errcode = 'MLBY6';
  end if;
  if v_title is null or v_reason is null or p_amount_kobo is null or p_needed_by is null
    or p_amount_kobo not between 1 and 100000000000 then
    raise exception 'Say what, why, about how much and by when.' using errcode = 'MLBY3';
  end if;

  if p_request_id is not null then
    select * into v_req from public.purchase_requests r
    where r.organisation_id = p_organisation_id and r.id = p_request_id for update;
    if not found or v_req.requested_by <> v_uid then
      raise exception 'That request wasn''t found.' using errcode = 'MLBY1';
    end if;
    if v_req.status = 'withdrawn' or p_version is distinct from v_req.version then
      raise exception 'This request has changed. Open it again.' using errcode = 'MLBY5';
    end if;
    select * into v_old from public.purchase_request_versions v
    where v.request_id = v_req.id and v.version = v_req.version;
    if (v_old.title, v_old.reason, v_old.amount_kobo, v_old.needed_by, v_old.quote_id)
        is not distinct from (v_title, v_reason, p_amount_kobo, p_needed_by, p_quote_id) then
      raise exception 'Nothing was changed.' using errcode = 'MLBY3';
    end if;
    v_version := v_req.version + 1;
  end if;

  if p_needed_by < v_today and (v_old.id is null or p_needed_by is distinct from v_old.needed_by) then
    raise exception 'The date needed can''t be in the past.' using errcode = 'MLBY3';
  end if;
  if p_needed_by > v_today + 730 then
    raise exception 'The date needed is too far ahead.' using errcode = 'MLBY3';
  end if;
  -- A quote is one's own, checked, and on this request only.
  if p_quote_id is not null and p_quote_id is distinct from v_old.quote_id and (
    not exists (
      select 1 from public.purchase_quotes q
      where q.organisation_id = p_organisation_id and q.id = p_quote_id
        and q.uploaded_by = v_uid and q.confirmed_at is not null
    )
    or exists (
      select 1 from public.purchase_request_versions v
      where v.quote_id = p_quote_id and v.request_id is distinct from p_request_id
    )
  ) then
    raise exception 'Choose the quote again.' using errcode = 'MLBY3';
  end if;

  if (select count(*) from public.purchase_request_versions v
      where v.organisation_id = p_organisation_id and v.created_by = v_uid
        and v.created_at > now() - interval '1 day') >= 30 then
    raise exception 'That is a lot of requests for one day. Try again tomorrow.' using errcode = 'MLBY7';
  end if;

  v_by_owner := private.purchase_is_owner(p_organisation_id, v_uid);
  -- A sole owner who is also the first approver has nobody else to ask.
  v_alone := v_by_owner and v_first = v_uid and private.purchase_owner_count(p_organisation_id) = 1;

  if p_request_id is null then
    insert into public.purchase_requests (organisation_id, requested_by, status)
    values (p_organisation_id, v_uid, case when v_alone then 'approved' else 'waiting' end)
    returning * into v_req;
  else
    update public.purchase_requests r
    set version = v_version, status = case when v_alone then 'approved' else 'waiting' end
    where r.id = v_req.id
    returning * into v_req;
  end if;
  insert into public.purchase_request_versions
    (organisation_id, request_id, version, title, reason, amount_kobo, needed_by, quote_id, by_owner, created_by)
  values
    (p_organisation_id, v_req.id, v_version, v_title, v_reason, p_amount_kobo, p_needed_by, p_quote_id,
     v_by_owner, v_uid);
  if v_alone then
    insert into public.purchase_request_decisions
      (organisation_id, request_id, version, step, decision, no_second_approver, decided_by)
    values (p_organisation_id, v_req.id, v_version, 'final', 'approved', true, v_uid);
  end if;
  return jsonb_build_object('id', v_req.id, 'status', v_req.status, 'no_second_approver', v_alone);
end;
$$;

create function private.withdraw_purchase_request(p_organisation_id uuid, p_request_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_req public.purchase_requests;
begin
  perform private.purchase_not_lira();
  if v_uid is null or p_organisation_id is null or not private.purchase_is_member(p_organisation_id) then
    raise exception 'Your role can''t change purchase requests.' using errcode = '42501';
  end if;
  perform private.assert_buying_on(p_organisation_id);
  select * into v_req from public.purchase_requests r
  where r.organisation_id = p_organisation_id and r.id = p_request_id for update;
  if not found or v_req.requested_by <> v_uid then
    raise exception 'That request wasn''t found.' using errcode = 'MLBY1';
  end if;
  if v_req.status not in ('waiting', 'approved') then
    raise exception 'This request can''t be taken back now.' using errcode = 'MLBY5';
  end if;
  update public.purchase_requests r set status = 'withdrawn' where r.id = v_req.id;
end;
$$;

create function private.decide_purchase_request(
  p_organisation_id uuid, p_request_id uuid, p_version integer, p_approve boolean, p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_req public.purchase_requests;
  v_turn record;
  v_status text;
  v_reason text := nullif(btrim(p_reason), '');
begin
  perform private.purchase_not_lira();
  if v_uid is null or p_organisation_id is null or p_approve is null
    or not private.purchase_is_member(p_organisation_id) then
    raise exception 'Your role can''t decide purchase requests.' using errcode = '42501';
  end if;
  perform private.assert_buying_on(p_organisation_id);
  select * into v_req from public.purchase_requests r
  where r.organisation_id = p_organisation_id and r.id = p_request_id for update;
  if not found or not private.purchase_may_read(p_organisation_id, p_request_id) then
    raise exception 'That request wasn''t found.' using errcode = 'MLBY1';
  end if;
  if v_req.status <> 'waiting' or p_version is distinct from v_req.version then
    raise exception 'This request has changed or was already decided. Open it again.' using errcode = 'MLBY5';
  end if;
  select t.* into v_turn from private.purchase_turn(v_req) t;
  if not found then
    if v_req.requested_by = v_uid then
      raise exception 'This is your own request. Someone else decides it.' using errcode = 'MLBY4';
    end if;
    raise exception 'It isn''t your turn to decide this request.' using errcode = 'MLBY5';
  end if;
  if not p_approve and v_reason is null then
    raise exception 'Say why not.' using errcode = 'MLBY3';
  end if;
  insert into public.purchase_request_decisions
    (organisation_id, request_id, version, step, decision, reason, no_second_approver, decided_by)
  values
    (p_organisation_id, v_req.id, v_req.version, v_turn.step,
     case when p_approve then 'approved' else 'rejected' end,
     case when p_approve then null else v_reason end, v_turn.no_second, v_uid);
  v_status := case when not p_approve then 'rejected' when v_turn.step = 'final' then 'approved'
    else 'waiting' end;
  if v_status <> 'waiting' then
    update public.purchase_requests r set status = v_status where r.id = v_req.id;
  else
    update public.purchase_requests r set updated_at = now() where r.id = v_req.id;
  end if;
  return jsonb_build_object('status', v_status, 'step', v_turn.step);
end;
$$;

-- For 6.3: an approved request of this company, by the same rule as private.purchase_turn: the
-- requester is still a manager, and one sent as an owner counts only while they still are one.
create function private.purchase_request_is_approved(p_organisation_id uuid, p_request_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.purchase_requests r
    join public.purchase_request_versions v on v.request_id = r.id and v.version = r.version
    where r.organisation_id = p_organisation_id and r.id = p_request_id and r.status = 'approved'
      and private.purchase_still_manager(r.organisation_id, r.requested_by)
      and (not v.by_owner or private.purchase_is_owner(r.organisation_id, r.requested_by))
  )
$$;

-- =============================================================================================
-- 7. Reading
-- =============================================================================================

-- p_filter: 'all' (every one the caller may read, newest first), 'to_decide', 'mine', or one by id.
create function private.purchase_list(
  p_organisation_id uuid, p_filter text, p_request_id uuid, p_limit integer, p_offset integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_all boolean;
begin
  if v_uid is null or p_organisation_id is null or not private.purchase_is_member(p_organisation_id) then
    raise exception 'Your role can''t see purchase requests.' using errcode = '42501';
  end if;
  v_all := p_organisation_id in (select private.purchase_read_all_org_ids());
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id,
      'status', r.status,
      'version', r.version,
      'title', v.title,
      'reason', v.reason,
      'amount_kobo', v.amount_kobo::text,
      'needed_by', v.needed_by,
      'has_quote', v.quote_id is not null,
      'quote_id', v.quote_id,
      'requested_by_name', private.purchase_person_name(r.requested_by),
      'mine', r.requested_by = v_uid,
      'sent_at', v.created_at,
      'turn', r.turn,
      'waiting_step', case when r.status <> 'waiting' then null
        when (v.by_owner and private.purchase_is_owner(p_organisation_id, r.requested_by)) or exists (
          select 1 from public.purchase_request_decisions d
          where d.request_id = r.id and d.version = r.version and d.step = 'first'
        ) or r.requested_by = private.purchase_first_approver(p_organisation_id)
        then 'final' else 'first' end,
      'history', coalesce((
        select jsonb_agg(jsonb_build_object(
          'version', d.version, 'step', d.step, 'decision', d.decision, 'reason', d.reason,
          'no_second_approver', d.no_second_approver,
          'name', private.purchase_person_name(d.decided_by), 'at', d.created_at)
          order by d.created_at, d.id)
        from public.purchase_request_decisions d where d.request_id = r.id
      ), '[]'::jsonb)
    ) order by r.created_at desc, r.id)
    from (
      select q.id, q.status, q.version, q.requested_by, q.created_at, q.turn
      from (
        select p.id, p.status, p.version, p.requested_by, p.created_at,
          case when p.status = 'waiting'
            then (select t.step from private.purchase_turn(p::public.purchase_requests) t) end as turn
        from (
          select * from public.purchase_requests x
          where x.organisation_id = p_organisation_id
            and (p_request_id is null or x.id = p_request_id)
            and (v_all or x.id in (select private.purchase_my_request_ids()))
            and (p_filter <> 'mine' or x.requested_by = v_uid)
            and (p_filter <> 'to_decide' or x.status = 'waiting')
        ) p
      ) q
      where p_filter <> 'to_decide' or q.turn is not null
      order by q.created_at desc, q.id
      limit least(greatest(coalesce(p_limit, 50), 1), 200)
      offset greatest(coalesce(p_offset, 0), 0)
    ) r
    join public.purchase_request_versions v on v.request_id = r.id and v.version = r.version
  ), '[]'::jsonb);
end;
$$;

-- How many wait for the caller now. 0 while Buying is off.
create function private.purchases_to_decide(p_organisation_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when private.buying_on(p_organisation_id) and private.purchase_is_member(p_organisation_id)
    then (
      select count(*)::integer
      from public.purchase_requests r
      cross join lateral private.purchase_turn(r) t
      where r.organisation_id = p_organisation_id and r.status = 'waiting'
    ) else 0 end
$$;

-- The stored path of a request's quote, for whoever may read the request.
create function private.purchase_quote_path(p_organisation_id uuid, p_request_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select q.storage_path
  from public.purchase_requests r
  join public.purchase_request_versions v on v.request_id = r.id and v.version = r.version
  join public.purchase_quotes q on q.id = v.quote_id
  where r.organisation_id = p_organisation_id and r.id = p_request_id
    and private.purchase_may_read(p_organisation_id, p_request_id)
$$;

-- Uploads that no request carries, for the daily sweep.
create function private.orphan_purchase_quote_objects(p_older_than_minutes integer, p_limit integer)
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select o.name from storage.objects o
  where o.bucket_id = 'purchase-quotes'
    and o.created_at < now() - make_interval(mins => greatest(p_older_than_minutes, 60))
    and not exists (
      select 1 from public.purchase_quotes q
      join public.purchase_request_versions v on v.quote_id = q.id
      where q.storage_path = o.name
    )
  order by o.created_at
  limit least(greatest(p_limit, 1), 1000)
$$;

-- =============================================================================================
-- 8. Wrappers and grants
-- =============================================================================================

create function public.set_buying(p_organisation_id uuid, p_enabled boolean)
returns void language sql set search_path = ''
as $$ select private.set_buying(p_organisation_id, p_enabled) $$;

create function public.set_purchase_first_approver(p_organisation_id uuid, p_user_id uuid)
returns void language sql set search_path = ''
as $$ select private.set_purchase_first_approver(p_organisation_id, p_user_id) $$;

create function public.purchase_state(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.purchase_state(p_organisation_id) $$;

create function public.start_purchase_quote(p_organisation_id uuid, p_file_ext text)
returns jsonb language sql set search_path = ''
as $$ select private.start_purchase_quote(p_organisation_id, p_file_ext) $$;

create function public.save_purchase_request(
  p_organisation_id uuid, p_title text, p_reason text, p_amount_kobo bigint, p_needed_by date,
  p_request_id uuid default null, p_quote_id uuid default null, p_version integer default null
)
returns jsonb language sql set search_path = ''
as $$ select private.save_purchase_request(p_organisation_id, p_request_id, p_title, p_reason, p_amount_kobo,
  p_needed_by, p_quote_id, p_version) $$;

create function public.withdraw_purchase_request(p_organisation_id uuid, p_request_id uuid)
returns void language sql set search_path = ''
as $$ select private.withdraw_purchase_request(p_organisation_id, p_request_id) $$;

create function public.decide_purchase_request(
  p_organisation_id uuid, p_request_id uuid, p_version integer, p_approve boolean, p_reason text default null
)
returns jsonb language sql set search_path = ''
as $$ select private.decide_purchase_request(p_organisation_id, p_request_id, p_version, p_approve, p_reason) $$;

create function public.purchase_list(
  p_organisation_id uuid, p_filter text default 'all', p_request_id uuid default null,
  p_limit integer default 50, p_offset integer default 0
)
returns jsonb language sql stable set search_path = ''
as $$ select private.purchase_list(p_organisation_id, p_filter, p_request_id, p_limit, p_offset) $$;

create function public.purchases_to_decide(p_organisation_id uuid)
returns integer language sql stable set search_path = ''
as $$ select private.purchases_to_decide(p_organisation_id) $$;

create function public.purchase_quote_path(p_organisation_id uuid, p_request_id uuid)
returns text language sql stable set search_path = ''
as $$ select private.purchase_quote_path(p_organisation_id, p_request_id) $$;

create function public.confirm_purchase_quote(
  p_actor uuid, p_organisation_id uuid, p_quote_id uuid, p_size_bytes bigint, p_sha256 text
)
returns void language sql set search_path = ''
as $$ select private.confirm_purchase_quote(p_actor, p_organisation_id, p_quote_id, p_size_bytes, p_sha256) $$;

create function public.orphan_purchase_quote_objects(p_older_than_minutes integer, p_limit integer)
returns setof text language sql stable set search_path = ''
as $$ select private.orphan_purchase_quote_objects(p_older_than_minutes, p_limit) $$;

do $grants$
declare
  v_fn regprocedure;
  -- Called by a signed-in person (through the wrappers) or named in a policy.
  v_open constant text[] := array[
    'set_buying', 'set_purchase_first_approver', 'purchase_state', 'start_purchase_quote',
    'save_purchase_request', 'withdraw_purchase_request', 'decide_purchase_request', 'purchase_list',
    'purchases_to_decide', 'purchase_quote_path'
  ];
  v_policy constant text[] := array['purchase_read_all_org_ids', 'purchase_my_request_ids'];
  v_server constant text[] := array['confirm_purchase_quote', 'orphan_purchase_quote_objects'];
  v_closed constant text[] := array[
    'purchase_not_lira', 'buying_on', 'assert_buying_on', 'purchase_history', 'purchase_requests_guard',
    'purchase_quotes_guard', 'purchase_packs', 'purchase_is_member', 'purchase_is_owner',
    'purchase_owner_count', 'purchase_can_be_first', 'purchase_first_approver', 'purchase_may_read',
    'purchase_turn', 'purchase_person_name', 'purchase_request_is_approved', 'purchase_still_manager',
    'purchase_first_approver_left'
  ];
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public')
      and p.proname = any (v_open || v_policy || v_server || v_closed)
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname in ('private', 'public') and p.proname = any (v_open))
      or (n.nspname = 'private' and p.proname = any (v_policy))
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

-- =============================================================================================
-- 9. Exports and change history
-- =============================================================================================

create function private.patch_once(p_function regprocedure, p_line text, p_new text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_def) - length(replace(v_def, p_line, ''))) / length(p_line) <> 1 then
    raise exception '%: expected this exactly once: %', p_function, p_line;
  end if;
  execute replace(v_def, p_line, p_new);
end;
$$;

do $patch$
begin
  perform private.patch_once('private.data_export_buckets()'::regprocedure,
    $l$'expense-receipts'$l$, $l$'expense-receipts', 'purchase-quotes'$l$);
  perform private.patch_once('private.data_export_bucket_area(text)'::regprocedure,
    $l$    when 'expense-receipts' then 'people'$l$,
    $l$    when 'expense-receipts' then 'people'
    when 'purchase-quotes' then 'costs'$l$);
end;
$patch$;

drop function private.patch_once(regprocedure, text, text);

-- Amounts and what is being bought: owners and super admins only in the change log.
insert into private.audit_rules (scope, name, areas, admin_reads, kind) values
  ('part', 'purchase_quotes', '{costs}', false, 'costs'),
  ('part', 'purchase_requests', '{costs}', false, 'costs'),
  ('part', 'purchase_request_versions', '{costs}', false, 'costs'),
  ('part', 'purchase_request_decisions', '{costs}', false, 'costs');
