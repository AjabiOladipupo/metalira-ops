-- Profile pictures (docs/PROFILE_PICTURES.md).
--
-- 1. public.profile_photos: one row per picture a person starts to add, for their own login. The
--    row comes first and names the file (a random id in the company's folder), so every file in
--    the bucket has a row and the daily job finds the ones to delete here, never by listing the
--    bucket. Rows only move forward: started, current, then replaced, removed or expired.
-- 2. public.profile_photo_notices: who read the notice, which version and when. Insert-only.
-- 3. private.profile_photo_faces(): whose picture is whose, for the caller's companies. A login
--    linked to an employee record and that record's worker login are one person with one picture.
--    Someone whose record has ended, or whose login was taken out of the company, has none.
-- 4. Who sees it: the person, and anyone who already reads that person: the policy asks
--    public.workers and public.memberships under the reader's own row-level security.
-- 5. read_profile_photo_notice, begin_profile_photo, finish_profile_photo,
--    remove_my_profile_photo: the person's own only, and never through a Lira card (MLPH0).
--    remove_profile_photo: owner, super admin, admin or HR, with a reason. Nobody adds a picture
--    for somebody else.
-- 6. The daily job (secret key): sweep_profile_photos and profile_photo_files_deleted. A picture
--    not shown for 30 days (the person left) is deleted.
-- 7. A person's copy of their data carries their picture; the company's export leaves pictures
--    out, as clock-in selfies.
--
-- Refusals: MLPH0 through Lira; MLPH1 the history is kept; MLPH2 not an employee here now; MLPH3
-- the notice first; MLPH4 too many today; MLPH5 the reason; MLPH6 the file didn't arrive; MLPH7 no
-- picture; MLPH8 not a JPEG, PNG or WebP; MLPH9 a notice reading is kept.

-- ---------------------------------------------------------------------------------------------
-- 1. The tables
-- ---------------------------------------------------------------------------------------------

create table public.profile_photos (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  -- The login it belongs to: always the person who added it.
  user_id uuid not null,
  -- Their employee record when they added it, if they have one.
  worker_id uuid,
  file_ext text not null
    constraint profile_photos_file_ext check (file_ext in ('jpg', 'png', 'webp')),
  storage_path text not null constraint profile_photos_storage_path_key unique,
  size_bytes integer constraint profile_photos_size check (size_bytes between 1 and 102400),
  notice_version text not null,
  status text not null default 'started'
    constraint profile_photos_status
    check (status in ('started', 'current', 'replaced', 'removed', 'expired')),
  created_at timestamptz not null default now(),
  shown_at timestamptz,
  ended_at timestamptz,
  ended_by uuid,
  ended_reason text,
  -- Since when nobody sees it, because the person left. Set and cleared by the daily job.
  hidden_since timestamptz,
  file_deleted_at timestamptz,
  constraint profile_photos_path_shape check (
    storage_path = organisation_id::text || '/' || id::text || '.' || file_ext
  ),
  constraint profile_photos_stage check (
    (status = 'started' and shown_at is null and ended_at is null)
    or (status = 'current' and shown_at is not null and ended_at is null and size_bytes is not null)
    or (status in ('replaced', 'removed', 'expired') and ended_at is not null)
  ),
  constraint profile_photos_file_gone check (file_deleted_at is null or ended_at is not null),
  constraint profile_photos_organisation_id_id_key unique (organisation_id, id),
  constraint profile_photos_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id)
);

create unique index profile_photos_one_current
  on public.profile_photos (organisation_id, user_id) where status = 'current';
create index profile_photos_person_idx on public.profile_photos (user_id, created_at);
create index profile_photos_worker_idx on public.profile_photos (organisation_id, worker_id)
  where worker_id is not null;
create index profile_photos_files_idx on public.profile_photos (created_at)
  where file_deleted_at is null and status <> 'current';

comment on table public.profile_photos is
  'Profile pictures people add for themselves. Written only by the profile photo functions; rows move forward and are kept, files are deleted when a picture is replaced, removed or expired. Never used for clock-in checks or any decision.';

create table public.profile_photo_notices (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  user_id uuid not null,
  worker_id uuid,
  notice_version text not null,
  read_at timestamptz not null default now(),
  constraint profile_photo_notices_once unique (organisation_id, user_id, notice_version),
  constraint profile_photo_notices_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id)
);

create index profile_photo_notices_worker_idx
  on public.profile_photo_notices (organisation_id, worker_id) where worker_id is not null;

comment on table public.profile_photo_notices is
  'Who read the profile picture notice, which version and when: a record of reading, never consent. Insert-only.';

-- Which versions of the notice the app may record. 0.x is a draft waiting for the lawyer.
create function private.profile_photo_notice_known(p_version text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_version in ('0.1'), false)
$$;

revoke all on function private.profile_photo_notice_known(text) from public, anon, authenticated;

create function private.profile_photos_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and (to_jsonb(new) - '{status,size_bytes,shown_at,ended_at,ended_by,ended_reason,hidden_since,file_deleted_at}'::text[])
      = (to_jsonb(old) - '{status,size_bytes,shown_at,ended_at,ended_by,ended_reason,hidden_since,file_deleted_at}'::text[])
    and (
      (old.status = new.status and old.file_deleted_at is null
        and (to_jsonb(new) - '{hidden_since,file_deleted_at}'::text[])
          = (to_jsonb(old) - '{hidden_since,file_deleted_at}'::text[]))
      or (old.status = 'started' and new.status in ('current', 'expired'))
      or (old.status = 'current' and new.status in ('replaced', 'removed', 'expired'))
    ) then
    return new;
  end if;
  raise exception 'The record of a profile picture is kept as it was written.' using errcode = 'MLPH1';
end;
$$;

create function private.profile_photo_notices_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'A notice reading is kept as it was written.' using errcode = 'MLPH9';
end;
$$;

revoke all on function private.profile_photos_guard() from public, anon, authenticated;
revoke all on function private.profile_photo_notices_guard() from public, anon, authenticated;

create trigger profile_photos_forward before update on public.profile_photos
  for each row execute function private.profile_photos_guard();
create trigger profile_photos_kept before delete on public.profile_photos
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.profile_photos_guard();
create trigger profile_photos_no_truncate before truncate on public.profile_photos
  for each statement execute function private.append_only_no_truncate();
create trigger profile_photo_notices_forward before update on public.profile_photo_notices
  for each row execute function private.profile_photo_notices_guard();
create trigger profile_photo_notices_kept before delete on public.profile_photo_notices
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.profile_photo_notices_guard();
create trigger profile_photo_notices_no_truncate before truncate on public.profile_photo_notices
  for each statement execute function private.append_only_no_truncate();
alter table public.profile_photos enable always trigger profile_photos_forward;
alter table public.profile_photos enable always trigger profile_photos_kept;
alter table public.profile_photos enable always trigger profile_photos_no_truncate;
alter table public.profile_photo_notices enable always trigger profile_photo_notices_forward;
alter table public.profile_photo_notices enable always trigger profile_photo_notices_kept;
alter table public.profile_photo_notices enable always trigger profile_photo_notices_no_truncate;

-- Slice 9.4 and AP.3: no new picture while the company is read-only or paused by Metalira
-- support. Removing one always works.
create trigger profile_photos_subscription before insert on public.profile_photos
  for each row execute function private.subscription_write_guard();

-- What happened to a picture, without its file's path.
create function private.profile_photos_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = old.status then
    return null;
  end if;
  insert into public.audit_log
    (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    new.organisation_id, auth.uid(),
    'people.profile_photo_' || case new.status when 'current' then 'added' else new.status end,
    'profile_photos', new.id,
    jsonb_build_object('status', old.status),
    jsonb_build_object('status', new.status, 'user_id', new.user_id, 'worker_id', new.worker_id),
    new.ended_reason
  );
  return null;
end;
$$;

revoke all on function private.profile_photos_audit() from public, anon, authenticated;

create trigger profile_photos_audit after update on public.profile_photos
  for each row execute function private.profile_photos_audit();
create trigger profile_photo_notices_audit after insert on public.profile_photo_notices
  for each row execute function private.audit_row_change();

-- ---------------------------------------------------------------------------------------------
-- 2. Whose picture is whose, and who sees it
-- ---------------------------------------------------------------------------------------------

-- The employee record a membership speaks for: a worker login's own, or a manager login's
-- accepted link (slice MC.1). A manager whose linked record has ended still works here as a
-- manager, so the record no longer counts for them: their picture is their login's alone.
create function private.membership_record(p_membership_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.worker_id from public.memberships m
  where m.id = p_membership_id and m.worker_id is not null
    and private.membership_may_clock(m.id, m.role = 'worker')
    and (m.role = 'worker' or exists (
      select 1 from public.workers w
      where w.organisation_id = m.organisation_id and w.id = m.worker_id and w.status <> 'ended'
    ))
$$;

revoke all on function private.membership_record(uuid) from public, anon, authenticated;

-- Each picture on show in these companies (null: every company), once for every login of its
-- person. Two logins that each had a picture before they were linked: the newest. With p_user_id,
-- only the pictures that could be that person's. Both steps are materialized: written inline,
-- the record would be looked up again for every picture against every membership.
create function private.profile_photo_faces_in(
  p_organisation_ids uuid[], p_user_id uuid default null
)
returns table (
  photo_id uuid, organisation_id uuid, membership_id uuid, user_id uuid, worker_id uuid,
  manager boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  with shown as materialized (
    select p.id, p.organisation_id, p.user_id, p.shown_at, private.membership_record(m.id) as record
    from public.profile_photos p
    join public.memberships m
      on m.organisation_id = p.organisation_id and m.user_id = p.user_id
    where p.status = 'current'
      and (p_organisation_ids is null or p.organisation_id = any (p_organisation_ids))
      and (p_user_id is null or p.user_id = p_user_id or m.worker_id in (
        select own.worker_id from public.memberships own
        where own.organisation_id = p.organisation_id and own.user_id = p_user_id
      ))
  ),
  working as materialized (
    select s.* from shown s
    left join public.workers w on w.organisation_id = s.organisation_id and w.id = s.record
    where s.record is null or w.status <> 'ended'
  )
  select distinct on (m.id)
    s.id, s.organisation_id, m.id, m.user_id, s.record, m.role::text <> 'worker'
  from working s
  join public.memberships m
    on m.organisation_id = s.organisation_id
    and (
      m.user_id = s.user_id
      or (s.record is not null and m.worker_id = s.record
        and private.membership_record(m.id) = s.record)
    )
  order by m.id, s.shown_at desc, s.id
$$;

revoke all on function private.profile_photo_faces_in(uuid[], uuid) from public, anon, authenticated;

create function private.profile_photo_faces()
returns table (
  photo_id uuid, organisation_id uuid, membership_id uuid, user_id uuid, worker_id uuid,
  manager boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select * from private.profile_photo_faces_in(array(select private.user_org_ids()))
$$;

revoke all on function private.profile_photo_faces() from public, anon;
grant execute on function private.profile_photo_faces() to authenticated;

alter table public.profile_photos enable row level security;
alter table public.profile_photo_notices enable row level security;

-- The person themselves, or whoever already reads them: their employee record (public.workers
-- under the reader's own policies, or a line manager's own team), or, for a manager, their place
-- in the team (public.memberships under the reader's own policies).
create policy profile_photos_select on public.profile_photos for select to authenticated
  using (
    status = 'current'
    and id in (
      select f.photo_id from private.profile_photo_faces() f
      where f.user_id = (select private.session_uid())
        or f.worker_id in (select w.id from public.workers w)
        or f.worker_id in (select private.my_reportee_ids())
        or (f.manager and f.membership_id in (select m.id from public.memberships m))
    )
  );
create policy profile_photo_notices_select on public.profile_photo_notices for select
  to authenticated
  using (
    user_id = (select private.session_uid())
    or organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr']))
  );

-- CR.4: every part of the app that shows people (as public.workers), and Settings for the team.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('profile_photos',
   '{people,roster,attendance,timesheets,team,leave,payroll,projects,unbilled,revenue,settings}',
   null, null, false, null),
  ('profile_photo_notices', '{people}', null, null, false, null);

create policy profile_photos_area on public.profile_photos as restrictive for select
  to authenticated
  using (
    organisation_id not in (select private.hidden_all_area_org_ids(array[
      'people', 'roster', 'attendance', 'timesheets', 'team', 'leave', 'payroll', 'projects',
      'unbilled', 'revenue', 'settings'
    ]))
    or id in (
      select f.photo_id from private.profile_photo_faces() f
      where f.user_id = (select private.session_uid())
    )
  );
create policy profile_photo_notices_area on public.profile_photo_notices as restrictive for select
  to authenticated
  using (
    organisation_id not in (select private.hidden_all_area_org_ids(array['people']))
    or user_id = (select private.session_uid())
  );

revoke all on table public.profile_photos from anon, authenticated, service_role;
revoke all on table public.profile_photo_notices from anon, authenticated, service_role;
grant select on table public.profile_photos to authenticated, service_role;
grant select on table public.profile_photo_notices to authenticated, service_role;

-- The bucket: private, small still pictures only. Members get no insert, update or delete policy:
-- only the server writes, after checking the bytes.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('profile-photos', 'profile-photos', false, 102400,
        array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy profile_photos_read on storage.objects for select to authenticated
  using (
    bucket_id = 'profile-photos'
    and name in (select p.storage_path from public.profile_photos p)
  );

-- The files to show for these people, asked once for a whole page. Runs as the caller, so the
-- policies above decide.
create function public.people_photos(
  p_organisation_id uuid,
  p_worker_ids uuid[] default null,
  p_membership_ids uuid[] default null
)
returns table (worker_id uuid, membership_id uuid, storage_path text)
language sql
stable
security invoker
set search_path = ''
as $$
  select distinct
    case when f.worker_id = any (p_worker_ids) then f.worker_id end,
    case when f.membership_id = any (p_membership_ids) then f.membership_id end,
    p.storage_path
  from private.profile_photo_faces() f
  join public.profile_photos p on p.id = f.photo_id
  where f.organisation_id = p_organisation_id
    and (f.worker_id = any (p_worker_ids) or f.membership_id = any (p_membership_ids))
$$;

revoke all on function public.people_photos(uuid, uuid[], uuid[]) from public, anon;
grant execute on function public.people_photos(uuid, uuid[], uuid[]) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. The person's own picture
-- ---------------------------------------------------------------------------------------------

-- The caller's place in the company, locked by person so two taps never race.
create function private.my_photo_place(
  p_organisation_id uuid, out membership_id uuid, out user_id uuid, out worker_id uuid,
  out has_left boolean
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if private.from_lira_card() then
    raise exception 'A profile picture is changed on screen, not through Lira.' using errcode = 'MLPH0';
  end if;
  select m.id, m.user_id, private.membership_record(m.id)
  into membership_id, user_id, worker_id
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = private.session_uid()
    -- A worker or supervisor with a record, or anyone holding a manager's pack.
    and (m.packs && private.manager_packs() or (m.role::text = 'worker' and m.worker_id is not null));
  if membership_id is null then
    raise exception 'Only someone in this company can do this, for themselves.' using errcode = '42501';
  end if;
  has_left := exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = my_photo_place.worker_id
      and w.status = 'ended'
  );
  perform pg_advisory_xact_lock(hashtextextended(
    'profile_photo:' || p_organisation_id::text || ':' || coalesce(worker_id, user_id)::text, 0));
end;
$$;

revoke all on function private.my_photo_place(uuid) from public, anon, authenticated;

create function private.read_profile_photo_notice(p_organisation_id uuid, p_version text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me record;
begin
  select * into v_me from private.my_photo_place(p_organisation_id);
  if not private.profile_photo_notice_known(p_version) then
    raise exception 'Read the notice on screen first.' using errcode = 'MLPH3';
  end if;
  insert into public.profile_photo_notices (organisation_id, user_id, worker_id, notice_version)
  values (p_organisation_id, v_me.user_id, v_me.worker_id, p_version)
  on conflict (organisation_id, user_id, notice_version) do nothing;
end;
$$;

-- Starts one picture and says where the server puts its file.
create function private.begin_profile_photo(p_organisation_id uuid, p_file_ext text, p_version text)
returns table (photo_id uuid, storage_path text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_me record;
  v_id uuid := gen_random_uuid();
  v_path text := p_organisation_id::text || '/' || v_id::text || '.' || p_file_ext;
begin
  select * into v_me from private.my_photo_place(p_organisation_id);
  if v_me.has_left then
    raise exception 'You have left this company.' using errcode = 'MLPH2';
  end if;
  if p_file_ext is null or p_file_ext not in ('jpg', 'png', 'webp') then
    raise exception 'Choose a JPEG, PNG or WebP picture.' using errcode = 'MLPH8';
  end if;
  if not private.profile_photo_notice_known(p_version) or not exists (
    select 1 from public.profile_photo_notices n
    where n.organisation_id = p_organisation_id and n.user_id = v_me.user_id
      and n.notice_version = p_version
  ) then
    raise exception 'Read the notice about profile pictures first.' using errcode = 'MLPH3';
  end if;
  if (
    select count(*) from public.profile_photos p
    where p.user_id = v_me.user_id and p.created_at > now() - interval '1 day'
  ) >= 10 then
    raise exception 'That''s 10 pictures today. Try again tomorrow.' using errcode = 'MLPH4';
  end if;
  insert into public.profile_photos
    (id, organisation_id, user_id, worker_id, file_ext, storage_path, notice_version)
  values (v_id, p_organisation_id, v_me.user_id, v_me.worker_id, p_file_ext, v_path, p_version);
  return query select v_id, v_path;
end;
$$;

-- Ends every picture of the caller's or this person's; returns their files for the server to
-- delete now (the daily job deletes any it couldn't).
create function private.end_profile_photos(
  p_organisation_id uuid, p_user_id uuid, p_worker_id uuid, p_status text, p_reason text
)
returns setof uuid
language sql
volatile
security definer
set search_path = ''
as $$
  update public.profile_photos p
  set status = p_status, ended_at = now(), ended_by = auth.uid(), ended_reason = p_reason
  where p.organisation_id = p_organisation_id
    and p.status = 'current'
    and (
      p.user_id = p_user_id
      or (p_worker_id is not null and p.user_id in (
        select m.user_id from public.memberships m
        where m.organisation_id = p_organisation_id and m.worker_id = p_worker_id
          and private.membership_record(m.id) = p_worker_id
      ))
    )
  returning p.id
$$;

revoke all on function private.end_profile_photos(uuid, uuid, uuid, text, text)
  from public, anon, authenticated;

-- Shows a started picture once its file is there, in place of the one before it. Only the server
-- writes to the bucket, after checking the bytes, so a file at this path has been checked.
create function private.finish_profile_photo(p_organisation_id uuid, p_photo_id uuid)
returns table (photo_id uuid, storage_path text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_me record;
  v_photo public.profile_photos%rowtype;
  v_size bigint;
  v_type text;
  v_ended uuid[];
begin
  select * into v_me from private.my_photo_place(p_organisation_id);
  if v_me.has_left then
    raise exception 'You have left this company.' using errcode = 'MLPH2';
  end if;
  select * into v_photo from public.profile_photos p
  where p.organisation_id = p_organisation_id and p.id = p_photo_id and p.user_id = v_me.user_id
    and p.status = 'started' and p.created_at > now() - interval '15 minutes'
  for update;
  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype' into v_size, v_type
  from storage.objects o
  where o.bucket_id = 'profile-photos' and o.name = v_photo.storage_path;
  if v_photo.id is null or v_size is null or v_size not between 1 and 102400
    or v_type is distinct from
      (case v_photo.file_ext when 'jpg' then 'image/jpeg' else 'image/' || v_photo.file_ext end) then
    raise exception 'That picture didn''t arrive. Choose it again.' using errcode = 'MLPH6';
  end if;
  v_ended := array(
    select private.end_profile_photos(
      p_organisation_id, v_me.user_id, v_me.worker_id, 'replaced', null)
  );
  update public.profile_photos p
  set status = 'current', shown_at = now(), size_bytes = v_size
  where p.id = v_photo.id;
  return query select p.id, p.storage_path from public.profile_photos p where p.id = any (v_ended);
end;
$$;

create function private.remove_my_profile_photo(p_organisation_id uuid)
returns table (photo_id uuid, storage_path text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_me record;
  v_ended uuid[];
begin
  select * into v_me from private.my_photo_place(p_organisation_id);
  v_ended := array(
    select private.end_profile_photos(
      p_organisation_id, v_me.user_id, v_me.worker_id, 'removed', null)
  );
  return query select p.id, p.storage_path from public.profile_photos p where p.id = any (v_ended);
end;
$$;

-- The caller's own picture, whether the notice was read, and why the last one was taken down if
-- the company did it.
create function private.my_profile_photo(p_organisation_id uuid, p_version text)
returns table (
  storage_path text, notice_read_at timestamptz, removed_by_company_at timestamptz,
  removed_reason text
)
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select m.id, m.user_id, private.membership_record(m.id) as record
    from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = private.session_uid()
  ),
  last as (
    select p.* from public.profile_photos p join me on me.user_id = p.user_id
    where p.organisation_id = p_organisation_id and p.status <> 'started'
    order by p.shown_at desc nulls last, p.id
    limit 1
  )
  select
    (select p.storage_path
     from private.profile_photo_faces_in(array[p_organisation_id], me.user_id) f
     join public.profile_photos p on p.id = f.photo_id
     where f.membership_id = me.id),
    (select n.read_at from public.profile_photo_notices n
     where n.organisation_id = p_organisation_id and n.user_id = me.user_id
       and n.notice_version = p_version),
    case when last.status = 'removed' and last.ended_by is distinct from me.user_id
      and last.ended_reason is not null then last.ended_at end,
    case when last.status = 'removed' and last.ended_by is distinct from me.user_id
      then last.ended_reason end
  from me left join last on true
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Somebody else's picture: removed with a reason, never added
-- ---------------------------------------------------------------------------------------------

create function private.remove_profile_photo(
  p_organisation_id uuid, p_worker_id uuid, p_membership_id uuid, p_reason text
)
returns table (photo_id uuid, storage_path text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_face record;
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
  v_ended uuid[];
begin
  if private.from_lira_card() then
    raise exception 'A profile picture is changed on screen, not through Lira.' using errcode = 'MLPH0';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'hr'])
    or (p_worker_id is null) = (p_membership_id is null) then
    raise exception 'Only an owner, a super admin, an admin or HR removes someone''s picture.'
      using errcode = '42501';
  end if;
  perform private.assert_area_visible(
    p_organisation_id, case when p_worker_id is null then 'settings' else 'people' end);
  if v_reason is null or char_length(v_reason) not between 3 and 200
    or v_reason ~ '[\x01-\x1f\x7f-\x9f<>]' or v_reason ~* '(://|www\.)'
    or private.has_personal_number(v_reason) then
    raise exception 'Say why in 3 to 200 characters of plain words.' using errcode = 'MLPH5';
  end if;
  select f.user_id, f.worker_id into v_face
  from private.profile_photo_faces_in(array[p_organisation_id]) f
  where f.worker_id = p_worker_id or (f.membership_id = p_membership_id and f.manager)
  limit 1;
  if v_face.user_id is null then
    raise exception 'There''s no picture to remove.' using errcode = 'MLPH7';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'profile_photo:' || p_organisation_id::text || ':'
      || coalesce(v_face.worker_id, v_face.user_id)::text, 0));
  v_ended := array(
    select private.end_profile_photos(
      p_organisation_id, v_face.user_id, v_face.worker_id, 'removed', v_reason)
  );
  return query select p.id, p.storage_path from public.profile_photos p where p.id = any (v_ended);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. The daily job (secret key)
-- ---------------------------------------------------------------------------------------------

-- Marks pictures nobody sees any more, ends those not seen for 30 days and uploads never
-- finished within an hour, and returns every file waiting to be deleted.
create function private.sweep_profile_photos(p_limit integer)
returns table (photo_id uuid, storage_path text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server does this.' using errcode = '42501';
  end if;
  with seen as (
    select distinct f.photo_id from private.profile_photo_faces_in(null) f
  )
  update public.profile_photos p
  set hidden_since = case when s.photo_id is null then now() end
  from public.profile_photos q left join seen s on s.photo_id = q.id
  where q.id = p.id and p.status = 'current'
    and (s.photo_id is null) <> (p.hidden_since is not null);
  update public.profile_photos p
  set status = 'expired', ended_at = now()
  where (p.status = 'current' and p.hidden_since < now() - interval '30 days')
    or (p.status = 'started' and p.created_at < now() - interval '1 hour');
  return query
  select p.id, p.storage_path from public.profile_photos p
  where p.file_deleted_at is null and p.status in ('replaced', 'removed', 'expired')
  order by p.ended_at, p.id
  limit least(greatest(coalesce(p_limit, 500), 1), 500);
end;
$$;

create function private.profile_photo_files_deleted(p_photo_ids uuid[])
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server does this.' using errcode = '42501';
  end if;
  update public.profile_photos p set file_deleted_at = now()
  where p.id = any (p_photo_ids) and p.file_deleted_at is null and p.ended_at is not null
    and not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'profile-photos' and o.name = p.storage_path
    );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. The public wrappers
-- ---------------------------------------------------------------------------------------------

create function public.read_profile_photo_notice(p_organisation_id uuid, p_version text)
returns void language sql volatile security invoker set search_path = '' as $$
  select private.read_profile_photo_notice(p_organisation_id, p_version)
$$;

create function public.begin_profile_photo(p_organisation_id uuid, p_file_ext text, p_version text)
returns table (photo_id uuid, storage_path text)
language sql volatile security invoker set search_path = '' as $$
  select * from private.begin_profile_photo(p_organisation_id, p_file_ext, p_version)
$$;

create function public.finish_profile_photo(p_organisation_id uuid, p_photo_id uuid)
returns table (photo_id uuid, storage_path text)
language sql volatile security invoker set search_path = '' as $$
  select * from private.finish_profile_photo(p_organisation_id, p_photo_id)
$$;

create function public.remove_my_profile_photo(p_organisation_id uuid)
returns table (photo_id uuid, storage_path text)
language sql volatile security invoker set search_path = '' as $$
  select * from private.remove_my_profile_photo(p_organisation_id)
$$;

create function public.my_profile_photo(p_organisation_id uuid, p_version text)
returns table (
  storage_path text, notice_read_at timestamptz, removed_by_company_at timestamptz,
  removed_reason text
)
language sql stable security invoker set search_path = '' as $$
  select * from private.my_profile_photo(p_organisation_id, p_version)
$$;

create function public.remove_profile_photo(
  p_organisation_id uuid, p_reason text, p_worker_id uuid default null,
  p_membership_id uuid default null
)
returns table (photo_id uuid, storage_path text)
language sql volatile security invoker set search_path = '' as $$
  select * from private.remove_profile_photo(
    p_organisation_id, p_worker_id, p_membership_id, p_reason)
$$;

create function public.sweep_profile_photos(p_limit integer default 500)
returns table (photo_id uuid, storage_path text)
language sql volatile security invoker set search_path = '' as $$
  select * from private.sweep_profile_photos(p_limit)
$$;

create function public.profile_photo_files_deleted(p_photo_ids uuid[])
returns void language sql volatile security invoker set search_path = '' as $$
  select private.profile_photo_files_deleted(p_photo_ids)
$$;

do $$
declare
  v_f record;
begin
  for v_f in
    select p.oid::regprocedure as f, p.proname in ('sweep_profile_photos', 'profile_photo_files_deleted') as job
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.proname in (
      'read_profile_photo_notice', 'begin_profile_photo', 'finish_profile_photo',
      'remove_my_profile_photo', 'my_profile_photo', 'remove_profile_photo',
      'sweep_profile_photos', 'profile_photo_files_deleted'
    )
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_f.f);
    execute format('grant execute on function %s to %I', v_f.f,
      case when v_f.job then 'service_role' else 'authenticated' end);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. A person's copy of their data (9.2): two definitions patched, nothing else in them changed
-- ---------------------------------------------------------------------------------------------

do $$
declare
  v_def text;
  v_old text;
begin
  v_def := pg_get_functiondef('private.data_export_bucket_area(text)'::regprocedure);
  v_old := 'when ''punch-photos'' then ''timesheets''';
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'private.data_export_bucket_area is not the definition expected';
  end if;
  execute replace(v_def, v_old, v_old || E'\n    when ''profile-photos'' then ''people''');

  v_def := pg_get_functiondef('private.data_export_worker_files(uuid)'::regprocedure);
  v_old := E'  ) f\n  where private.data_export_name_ok(v_org, f.name)';
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'private.data_export_worker_files is not the definition expected';
  end if;
  execute replace(v_def, v_old, $new$    union all
    -- Their profile picture: added by a login that speaks for this record now, or by one since
    -- taken out of the company (a manager unlinked from the record keeps theirs to themselves).
    select 'profile-photos', pp.storage_path, pp.size_bytes::bigint, 'profile_photo', null
    from public.profile_photos pp
    where pp.organisation_id = v_org and pp.status = 'current'
      and (
        pp.user_id in (
          select m.user_id from public.memberships m
          where m.organisation_id = v_org and m.worker_id = v_worker
            and private.membership_record(m.id) = v_worker
        )
        or (
          pp.worker_id = v_worker
          and not exists (
            select 1 from public.memberships m
            where m.organisation_id = v_org and m.user_id = pp.user_id
          )
          -- Their last link to this record, if any, ended because they left, not by an unlink.
          and coalesce((
            select l.close_reason from public.manager_clock_links l
            where l.organisation_id = v_org and l.worker_id = v_worker
              and l.manager_user_id = pp.user_id and l.accepted_at is not null
            order by l.accepted_at desc, l.id desc limit 1
          ), 'membership_removed') = 'membership_removed'
        )
      )
$new$ || v_old);
end;
$$;
