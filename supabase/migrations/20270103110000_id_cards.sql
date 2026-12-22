-- Slice ID.1: the digital ID card (docs/ID_CARDS.md; owner, 22 Dec 2026).
--
-- 1. public.id_card_settings: on and off, as dated versions. No row means off. Owner or super
--    admin. Off stops every check at once and ends nothing.
-- 2. public.id_card_notices: who read the ID card notice, which version, when and how (in the
--    app; or HR recorded that the person was given it, for staff who don't use the app: owner,
--    22 Dec 2026).
-- 3. public.id_cards: insert-only. The name, job title, department, staff ID and picture as they
--    were when the card was made, who confirmed the picture, and the SHA-256 of the card's code.
--    The picture is a copy of their own profile picture, or one HR took for the card only (never
--    for oneself, never when they have a profile picture, and never after they had a picture
--    removed until they were given the notice again).
--    The code itself is worked out by the server from the card's id and is stored nowhere.
-- 4. public.id_card_events: insert-only. What stopped a card and when: lost, ended, left,
--    photo_removed, replaced or renewed. Replacing or renewing may keep the old card working up
--    to 14 more days (keep_until), never past its own end date. So a person has one current card
--    and at most one older one inside that window.
-- 5. private.id_card_works(): the one answer to "does this card work today", from today's
--    records: the switch, Metalira support's hold, a closing company, the card's dates and
--    events, and the person's last day. Used by the phone, the person page and the public check.
-- 6. private.id_card_check(): the public page's one read (server secret key only). It always
--    answers a card that works; every other code gets "invalid", known or not, and 30 of those an
--    hour from one address. It keeps no record of who scanned what.
-- 7. Pictures: a copy in its own private bucket, written by the server only. The daily job
--    deletes the copy of a stopped card, 30 days later for someone who left or an expired card.
-- 8. The profile picture notice gains draft 0.2, which says an ID card uses a copy.
--
-- Refusals: MLID0 through Lira; MLID1 the history is kept; MLID2 cards are off; MLID3 the notice
-- first; MLID4 no picture; MLID5 one's own picture; MLID6 no job title; MLID7 the reason; MLID8
-- the person has left; MLID9 they have a card already; MLIDA the picture's copy didn't arrive;
-- MLIDB the picture changed since it was looked at; MLIDC HR's picture for someone who has their
-- own; MLIDD that card doesn't work any more; MLIDE HR's picture after they had one removed.

-- ---------------------------------------------------------------------------------------------
-- 1. The tables
-- ---------------------------------------------------------------------------------------------

create table public.id_card_settings (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  enabled boolean not null,
  set_by uuid not null,
  set_at timestamptz not null default clock_timestamp(),
  constraint id_card_settings_organisation_id_id_key unique (organisation_id, id)
);
create index id_card_settings_in_force_idx
  on public.id_card_settings (organisation_id, set_at desc, id desc);

create table public.id_card_notices (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  notice_version text not null,
  -- app: the person read it on screen. given: HR recorded that the person was given it.
  source text not null constraint id_card_notices_source check (source in ('app', 'given')),
  -- The person's own login, or the HR person who recorded it.
  recorded_by uuid not null,
  read_at timestamptz not null default now(),
  constraint id_card_notices_organisation_id_id_key unique (organisation_id, id),
  constraint id_card_notices_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id)
);

create index id_card_notices_worker_idx
  on public.id_card_notices (organisation_id, worker_id, notice_version, read_at desc);

create table public.id_cards (
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  -- The person's first card is 1.
  card_number integer not null constraint id_cards_number check (card_number between 1 and 10000),
  full_name text not null constraint id_cards_name check (char_length(full_name) between 1 and 401),
  job_title text not null constraint id_cards_job_title check (char_length(job_title) between 1 and 200),
  department_name text,
  staff_id text not null,
  issued_on date not null,
  valid_until date not null,
  -- profile: a copy of the person's own profile picture. card: added by HR for the card only.
  photo_source text not null constraint id_cards_photo_source check (photo_source in ('profile', 'card')),
  profile_photo_id uuid,
  -- Never WebP: a PDF can't hold one, and every card can be printed.
  photo_ext text not null constraint id_cards_photo_ext check (photo_ext in ('jpg', 'png')),
  photo_path text not null constraint id_cards_photo_path_key unique,
  photo_confirmed_by uuid not null,
  -- True only when nobody else in the company could confirm it.
  self_confirmed boolean not null default false,
  notice_id uuid not null,
  -- SHA-256 of the card's code, and which version of the server's key the code comes from.
  code_hash bytea not null constraint id_cards_code_hash_key unique
    constraint id_cards_code_hash_length check (octet_length(code_hash) = 32),
  code_key_version smallint not null constraint id_cards_key_version check (code_key_version >= 1),
  replaces_card_id uuid,
  created_at timestamptz not null default now(),
  constraint id_cards_organisation_id_id_key unique (organisation_id, id),
  constraint id_cards_one_number unique (organisation_id, worker_id, card_number),
  constraint id_cards_dates check (valid_until >= issued_on),
  constraint id_cards_path_shape check (
    photo_path = organisation_id::text || '/' || id::text || '.' || photo_ext
  ),
  constraint id_cards_profile_photo check ((photo_source = 'profile') = (profile_photo_id is not null)),
  constraint id_cards_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint id_cards_profile_photo_fkey foreign key (organisation_id, profile_photo_id)
    references public.profile_photos (organisation_id, id),
  constraint id_cards_notice_fkey foreign key (organisation_id, notice_id)
    references public.id_card_notices (organisation_id, id),
  constraint id_cards_replaces_fkey foreign key (organisation_id, replaces_card_id)
    references public.id_cards (organisation_id, id)
);
create index id_cards_profile_photo_idx on public.id_cards (organisation_id, profile_photo_id)
  where profile_photo_id is not null;

create table public.id_card_events (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  card_id uuid not null,
  worker_id uuid not null,
  kind text not null constraint id_card_events_kind check (
    kind in ('lost', 'ended', 'left', 'photo_removed', 'replaced', 'renewed')
  ),
  -- The last day the card still works, or null: it stopped at once.
  keep_until date,
  reason text constraint id_card_events_reason check (char_length(reason) between 3 and 200),
  -- Null when the database did it (a status changed by a job).
  actor_id uuid,
  at timestamptz not null default clock_timestamp(),
  constraint id_card_events_organisation_id_id_key unique (organisation_id, id),
  constraint id_card_events_keep check (
    keep_until is null or kind in ('left', 'replaced', 'renewed')
  ),
  constraint id_card_events_card_fkey foreign key (organisation_id, card_id)
    references public.id_cards (organisation_id, id),
  constraint id_card_events_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id)
);
-- A card stops once for good, whatever it was before.
create unique index id_card_events_stops_once on public.id_card_events (card_id) where keep_until is null;
create index id_card_events_card_idx on public.id_card_events (organisation_id, card_id);
create index id_card_events_worker_idx on public.id_card_events (organisation_id, worker_id);

comment on table public.id_card_settings is
  'Whether a company uses ID cards (slice ID.1): insert-only versions, the latest in force; no row means off. Written only by set_id_cards_enabled (owner, super admin).';
comment on table public.id_card_notices is
  'Who read the ID card notice, which version, when and how: a record of reading, never consent. Insert-only.';
comment on table public.id_cards is
  'Employee ID cards (slice ID.1): what was printed on the card when it was made, who confirmed the picture and the hash of its code. Insert-only; written only by issue_id_card (owner, super admin, HR). Whether a card works today is private.id_card_works.';
comment on table public.id_card_events is
  'What stopped an ID card, when, why and by whom (slice ID.1). Insert-only.';

create function private.id_cards_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'The record of ID cards is kept as it was written.' using errcode = 'MLID1';
end;
$$;
revoke all on function private.id_cards_guard() from public, anon, authenticated;

-- What happened, without the code's hash or the picture's path.
create function private.id_cards_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb := to_jsonb(new);
begin
  insert into public.audit_log
    (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    new.organisation_id, auth.uid(),
    case tg_table_name
      when 'id_card_settings' then
        'people.id_cards_' || case when (v_row ->> 'enabled')::boolean then 'on' else 'off' end
      when 'id_card_notices' then 'people.id_card_notice_' || (v_row ->> 'source')
      when 'id_cards' then 'people.id_card_made'
      else 'people.id_card_' || (v_row ->> 'kind')
    end,
    tg_table_name, new.id, null,
    v_row - '{code_hash,code_key_version,photo_path,photo_ext,reason}'::text[],
    v_row ->> 'reason'
  );
  return null;
end;
$$;
revoke all on function private.id_cards_audit() from public, anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array['id_card_settings', 'id_card_notices', 'id_cards', 'id_card_events'] loop
    execute format('create trigger %I before update on public.%I
      for each row execute function private.id_cards_guard()', t || '_kept_update', t);
    execute format('create trigger %I before delete on public.%I
      for each row when (not private.deleting_company_row(old.organisation_id))
      execute function private.id_cards_guard()', t || '_kept_delete', t);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
    execute format('alter table public.%I enable always trigger %I', t, t || '_kept_update');
    execute format('alter table public.%I enable always trigger %I', t, t || '_kept_delete');
    execute format('alter table public.%I enable always trigger %I', t, t || '_no_truncate');
    execute format('create trigger %I after insert on public.%I
      for each row execute function private.id_cards_audit()', t || '_audit', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to service_role', t);
    if t <> 'id_cards' then
      execute format('grant select on table public.%I to authenticated', t);
    end if;
  end loop;
end;
$$;

-- Slice 9.4 and AP.3: no new card while the company is read-only or paused by Metalira support.
-- Reporting a card lost and ending one always work.
create trigger id_cards_subscription before insert on public.id_cards
  for each row execute function private.subscription_write_guard();

-- Members read every column but the code's hash.
grant select (
  id, organisation_id, worker_id, card_number, full_name, job_title, department_name, staff_id,
  issued_on, valid_until, photo_source, profile_photo_id, photo_ext, photo_path,
  photo_confirmed_by, self_confirmed, notice_id, code_key_version, replaces_card_id, created_at
) on table public.id_cards to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Who reads them
-- ---------------------------------------------------------------------------------------------

-- The switch: everyone in the company (the worker app shows My ID card only while it is on).
create policy id_card_settings_select on public.id_card_settings for select to authenticated
  using (organisation_id in (select private.user_org_ids()));
create policy id_card_notices_select on public.id_card_notices for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr']))
    or worker_id in (select private.my_self_worker_ids())
  );
create policy id_cards_select on public.id_cards for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr']))
    or worker_id in (select private.my_self_worker_ids())
  );
create policy id_card_events_select on public.id_card_events for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr']))
    or worker_id in (select private.my_self_worker_ids())
  );

-- CR.4: a custom role that hides People reads and makes no cards; one's own always show.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('id_card_settings', '{people,settings}', null, null, false, null),
  ('id_card_notices', '{people}', null, null, false, null),
  ('id_cards', '{people}', null, null, false, null),
  ('id_card_events', '{people}', null, null, false, null);

create policy id_card_settings_area on public.id_card_settings as restrictive for select
  to authenticated
  using (organisation_id not in (
    select private.hidden_all_area_org_ids(array['people', 'settings'])));
create policy id_card_notices_area on public.id_card_notices as restrictive for select
  to authenticated
  using (
    organisation_id not in (select private.hidden_all_area_org_ids(array['people']))
    or worker_id in (select private.my_self_worker_ids())
  );
create policy id_cards_area on public.id_cards as restrictive for select to authenticated
  using (
    organisation_id not in (select private.hidden_all_area_org_ids(array['people']))
    or worker_id in (select private.my_self_worker_ids())
  );
create policy id_card_events_area on public.id_card_events as restrictive for select to authenticated
  using (
    organisation_id not in (select private.hidden_all_area_org_ids(array['people']))
    or worker_id in (select private.my_self_worker_ids())
  );

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('id-card-photos', 'id-card-photos', false, 102400,
        array['image/jpeg', 'image/png'])
on conflict (id) do nothing;

create policy id_card_photos_read on storage.objects for select to authenticated
  using (
    bucket_id = 'id-card-photos'
    and name in (select c.photo_path from public.id_cards c)
  );

-- ---------------------------------------------------------------------------------------------
-- 3. Does this card work today?
-- ---------------------------------------------------------------------------------------------

create function private.id_cards_on(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select s.enabled from public.id_card_settings s
    where s.organisation_id = p_organisation_id
    order by s.set_at desc, s.id desc limit 1
  ), false)
$$;

-- The card itself, whatever the company's switch says: its dates, what stopped it, and the
-- person's last day.
create function private.id_card_standing(p_card_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.id_cards c
    join public.workers w on w.organisation_id = c.organisation_id and w.id = c.worker_id
    cross join lateral (select private.org_today(c.organisation_id) as today) d
    where c.id = p_card_id
      and c.issued_on <= d.today and c.valid_until >= d.today
      and (w.end_date is null or w.end_date >= d.today)
      and not exists (
        select 1 from public.id_card_events e
        where e.organisation_id = c.organisation_id and e.card_id = c.id
          and (e.keep_until is null or e.keep_until < d.today)
      )
  )
$$;

create function private.id_card_works(p_card_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.id_card_standing(c.id)
    and private.id_cards_on(c.organisation_id)
    and private.company_hold(c.organisation_id) is null
    and not exists (
      select 1 from public.company_closures x
      where x.organisation_id = c.organisation_id and x.cancelled_at is null
    )
  from public.id_cards c where c.id = p_card_id
$$;

-- The person's current card: standing, and not the older one still inside its 14 days.
create function private.id_card_current(p_organisation_id uuid, p_worker_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c.id from public.id_cards c
  where c.organisation_id = p_organisation_id and c.worker_id = p_worker_id
    and private.id_card_standing(c.id)
    and not exists (
      select 1 from public.id_card_events e
      where e.organisation_id = c.organisation_id and e.card_id = c.id
        and e.kind in ('replaced', 'renewed')
    )
  order by c.card_number desc limit 1
$$;

revoke all on function private.id_cards_on(uuid) from public, anon, authenticated;
revoke all on function private.id_card_standing(uuid) from public, anon, authenticated;
revoke all on function private.id_card_works(uuid) from public, anon, authenticated;
revoke all on function private.id_card_current(uuid, uuid) from public, anon, authenticated;

create function private.id_card_reason(p_reason text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
begin
  if v_reason is null or char_length(v_reason) not between 3 and 200
    or v_reason ~ '[\x01-\x1f\x7f-\x9f<>]' or v_reason ~* '(://|www\.)'
    or private.has_personal_number(v_reason) then
    raise exception 'Say why in 3 to 200 characters of plain words.' using errcode = 'MLID7';
  end if;
  return v_reason;
end;
$$;
revoke all on function private.id_card_reason(text) from public, anon, authenticated;

-- Owner, super admin or HR with People shown, on screen.
create function private.assert_id_card_maker(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card() then
    raise exception 'ID cards are handled on screen, not through Lira.' using errcode = 'MLID0';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner, a super admin or HR handles ID cards.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'people');
end;
$$;
revoke all on function private.assert_id_card_maker(uuid) from public, anon, authenticated;

-- Whether somebody other than this person could confirm their picture: another owner, super
-- admin or HR login that shows People and isn't theirs.
create function private.id_card_other_maker(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    left join public.custom_roles r on r.organisation_id = m.organisation_id and r.id = m.custom_role_id
    where m.organisation_id = p_organisation_id
      and m.user_id <> private.session_uid()
      and m.packs && array['owner', 'super_admin', 'hr']::public.membership_role[]
      and (r.id is null or 'people' = any (r.areas))
      and p_worker_id not in (select private.identity_worker_ids_for(m.user_id))
  )
$$;
revoke all on function private.id_card_other_maker(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. The switch and the notice
-- ---------------------------------------------------------------------------------------------

create function private.set_id_cards_enabled(p_organisation_id uuid, p_enabled boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card() then
    raise exception 'ID cards are handled on screen, not through Lira.' using errcode = 'MLID0';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only an owner or a super admin turns ID cards on or off.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_enabled is null then
    raise exception 'Choose on or off.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('id_cards:' || p_organisation_id::text, 0));
  if private.id_cards_on(p_organisation_id) = p_enabled then
    return;
  end if;
  insert into public.id_card_settings (organisation_id, enabled, set_by)
  values (p_organisation_id, p_enabled, private.session_uid());
end;
$$;

-- Which versions of the ID card notice the app may record. 0.x is a draft for the lawyer.
create function private.id_card_notice_known(p_version text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_version in ('0.1'), false)
$$;
revoke all on function private.id_card_notice_known(text) from public, anon, authenticated;

-- The newest reading of this version: in the app, or HR's record that they gave it.
create function private.id_card_notice_reading(
  p_organisation_id uuid, p_worker_id uuid, p_version text
)
returns public.id_card_notices
language sql
stable
security definer
set search_path = ''
as $$
  select n from public.id_card_notices n
  where n.organisation_id = p_organisation_id and n.worker_id = p_worker_id
    and n.notice_version = p_version
  order by n.read_at desc, n.id desc limit 1
$$;
revoke all on function private.id_card_notice_reading(uuid, uuid, text) from public, anon, authenticated;

-- When this person last had a picture of theirs removed: their own profile picture, by
-- themselves, or a card's picture. HR adds one for them only after giving them the notice again.
create function private.id_card_picture_removed_at(p_organisation_id uuid, p_worker_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select greatest(
    (select max(p.ended_at) from public.profile_photos p
     where p.organisation_id = p_organisation_id and p.status = 'removed' and p.ended_by = p.user_id
       and (p.worker_id = p_worker_id or exists (
         select 1 from public.memberships m
         where m.organisation_id = p.organisation_id and m.user_id = p.user_id
           and private.membership_record(m.id) = p_worker_id
       ))),
    (select max(e.at) from public.id_card_events e
     where e.organisation_id = p_organisation_id and e.worker_id = p_worker_id
       and e.kind = 'photo_removed')
  )
$$;
revoke all on function private.id_card_picture_removed_at(uuid, uuid) from public, anon, authenticated;

-- The profile picture notice's next draft (0.2) says an ID card uses a copy of the picture.
create or replace function private.profile_photo_notice_known(p_version text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_version in ('0.1', '0.2'), false)
$$;

create function private.my_id_card_worker(p_organisation_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.worker_id from public.memberships m
  where m.organisation_id = p_organisation_id and m.user_id = private.session_uid()
    and m.worker_id in (select private.my_self_worker_ids())
$$;
revoke all on function private.my_id_card_worker(uuid) from public, anon, authenticated;

create function private.read_id_card_notice(p_organisation_id uuid, p_version text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid := private.my_id_card_worker(p_organisation_id);
begin
  if private.from_lira_card() then
    raise exception 'ID cards are handled on screen, not through Lira.' using errcode = 'MLID0';
  end if;
  if v_worker is null then
    raise exception 'Only an employee of this company can do this, for themselves.' using errcode = '42501';
  end if;
  if not private.id_cards_on(p_organisation_id) then
    raise exception 'Your company doesn''t use ID cards.' using errcode = 'MLID2';
  end if;
  if not private.id_card_notice_known(p_version) then
    raise exception 'Read the notice about ID cards on screen first.' using errcode = 'MLID3';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'id_card:' || p_organisation_id::text || ':' || v_worker::text, 0));
  -- Once is enough, even when HR gave it to them on paper before.
  if exists (
    select 1 from public.id_card_notices n
    where n.organisation_id = p_organisation_id and n.worker_id = v_worker
      and n.notice_version = p_version and n.source = 'app'
  ) then
    return;
  end if;
  insert into public.id_card_notices (organisation_id, worker_id, notice_version, source, recorded_by)
  values (p_organisation_id, v_worker, p_version, 'app', private.session_uid());
end;
$$;

-- HR records that they gave somebody the notice, on paper or on a screen, and that the person was
-- told how the picture is used. For staff who don't use the app; never for oneself.
create function private.record_id_card_notice_given(
  p_organisation_id uuid, p_worker_id uuid, p_version text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_given public.id_card_notices;
  v_removed timestamptz;
begin
  perform private.assert_id_card_maker(p_organisation_id);
  if not private.id_cards_on(p_organisation_id) then
    raise exception 'Turn ID cards on in Settings first.' using errcode = 'MLID2';
  end if;
  if not private.id_card_notice_known(p_version) then
    raise exception 'Give them the notice about ID cards first.' using errcode = 'MLID3';
  end if;
  if not exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = p_worker_id and w.status = 'active'
  ) then
    raise exception 'This person has left, so they can''t have a card.' using errcode = 'MLID8';
  end if;
  if p_worker_id in (select private.my_identity_worker_ids()) then
    raise exception 'Read the notice yourself, in the app.' using errcode = 'MLID5';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'id_card:' || p_organisation_id::text || ':' || p_worker_id::text, 0));
  v_given := private.id_card_notice_reading(p_organisation_id, p_worker_id, p_version);
  v_removed := private.id_card_picture_removed_at(p_organisation_id, p_worker_id);
  if v_given.id is not null and (v_removed is null or v_given.read_at > v_removed) then
    return;
  end if;
  insert into public.id_card_notices
    (organisation_id, worker_id, notice_version, source, recorded_by, read_at)
  values (p_organisation_id, p_worker_id, p_version, 'given', private.session_uid(), clock_timestamp());
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Making and stopping a card
-- ---------------------------------------------------------------------------------------------

-- Everyone who works here (or just these people), with what a card needs. `state`: ready, card
-- (they have one), no_picture, notice, no_job_title. `own` marks a record that is the caller's.
create function private.id_card_people(
  p_organisation_id uuid, p_version text, p_worker_ids uuid[]
)
returns table (
  worker_id uuid, state text, own boolean, full_name text, staff_id text, job_title text,
  department_id uuid, department_name text, photo_id uuid, photo_path text, notice_read_at timestamptz,
  notice_source text, notice_again boolean, card_id uuid, card_valid_until date, details_changed boolean, picture_changed boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'hr']) then
    raise exception 'Only an owner, a super admin, an admin or HR sees ID cards.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'people');
  return query
  with today as materialized (select private.org_today(p_organisation_id) as d),
  faces as materialized (
    select distinct on (f.worker_id) f.worker_id, f.photo_id, p.storage_path
    from private.profile_photo_faces_in(array[p_organisation_id]) f
    join public.profile_photos p on p.id = f.photo_id
    where f.worker_id is not null
    order by f.worker_id, p.shown_at desc, p.id
  ),
  readings as materialized (
    select distinct on (r.worker_id) r.worker_id, r.read_at, r.source
    from public.id_card_notices r
    where r.organisation_id = p_organisation_id and r.notice_version = p_version
    order by r.worker_id, r.read_at desc, r.id desc
  ),
  stopped as materialized (
    select distinct e.card_id from public.id_card_events e
    where e.organisation_id = p_organisation_id
      and (e.keep_until is null or e.kind in ('replaced', 'renewed')
        or e.keep_until < (select d from today))
  ),
  current_cards as materialized (
    select distinct on (c.worker_id) c.*
    from public.id_cards c
    where c.organisation_id = p_organisation_id
      and c.valid_until >= (select d from today)
      and c.id not in (select s.card_id from stopped s)
    order by c.worker_id, c.card_number desc
  )
  select w.id,
    case
      when c.id is not null then 'card'
      when w.job_title is null then 'no_job_title'
      when n.read_at is null then 'notice'
      when f.photo_id is null then 'no_picture'
      else 'ready'
    end,
    w.id in (select private.my_identity_worker_ids()),
    w.first_name || ' ' || w.last_name, w.staff_id, w.job_title, w.department_id, dep.name,
    f.photo_id, f.storage_path, n.read_at, n.source,
    -- HR's own picture needs the notice given again after they had one removed.
    f.photo_id is null and n.read_at is not null
      and coalesce(n.read_at <= private.id_card_picture_removed_at(p_organisation_id, w.id), false),
    c.id, c.valid_until,
    c.id is not null and (c.full_name, c.job_title, c.staff_id, coalesce(c.department_name, ''))
      is distinct from
      (w.first_name || ' ' || w.last_name, w.job_title, w.staff_id, coalesce(dep.name, '')),
    c.id is not null and c.photo_source = 'profile' and f.photo_id is not null
      and f.photo_id is distinct from c.profile_photo_id
  from public.workers w
  left join public.departments dep on dep.organisation_id = w.organisation_id and dep.id = w.department_id
  left join faces f on f.worker_id = w.id
  left join readings n on n.worker_id = w.id
  left join current_cards c on c.worker_id = w.id
  where w.organisation_id = p_organisation_id and w.status = 'active'
    and (w.end_date is null or w.end_date >= (select d from today))
    and (p_worker_ids is null or w.id = any (p_worker_ids))
  order by w.last_name, w.first_name, w.id;
end;
$$;

-- Makes one card. The server has already put a copy of the picture at the card's own path, so a
-- missing file refuses here. `p_photo_id` is the picture the person looked at: if it has changed
-- since, nothing is made. `p_replaces` is the card they saw as current, or null for a first card.
create function private.issue_id_card(
  p_organisation_id uuid, p_worker_id uuid, p_card_id uuid, p_code_hash bytea,
  p_code_key_version integer, p_version text, p_photo_source text, p_photo_id uuid,
  p_photo_ext text, p_replaces uuid, p_kind text, p_reason text, p_keep_old boolean
)
returns table (card_id uuid, valid_until date)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.session_uid();
  v_today date := private.org_today(p_organisation_id);
  v_worker public.workers%rowtype;
  v_department text;
  v_face uuid;
  v_notice public.id_card_notices;
  v_current uuid;
  v_old public.id_cards%rowtype;
  v_own boolean;
  v_size bigint;
  v_type text;
  v_path text := p_organisation_id::text || '/' || p_card_id::text || '.' || p_photo_ext;
  v_until date := (v_today + interval '1 year' - interval '1 day')::date;
  v_keep date;
  v_reason text;
begin
  perform private.assert_id_card_maker(p_organisation_id);
  if p_photo_source is null or p_photo_source not in ('profile', 'card')
    or (p_photo_source = 'profile') <> (p_photo_id is not null) then
    raise exception 'Say which picture the card uses.' using errcode = '22023';
  end if;
  if p_card_id is null or p_code_hash is null or octet_length(p_code_hash) <> 32
    or p_code_key_version is null or p_code_key_version < 1
    or p_photo_ext is null or p_photo_ext not in ('jpg', 'png') then
    raise exception 'That card isn''t complete.' using errcode = '22023';
  end if;
  if not private.id_cards_on(p_organisation_id) then
    raise exception 'Turn ID cards on in Settings first.' using errcode = 'MLID2';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'id_card:' || p_organisation_id::text || ':' || p_worker_id::text, 0));
  select * into v_worker from public.workers w
  where w.organisation_id = p_organisation_id and w.id = p_worker_id for share;
  if v_worker.id is null then
    raise exception 'That employee wasn''t found.' using errcode = 'P0002';
  end if;
  if v_worker.status = 'ended' or v_worker.end_date < v_today then
    raise exception 'This person has left, so they can''t have a card.' using errcode = 'MLID8';
  end if;
  if v_worker.job_title is null then
    raise exception 'Add their job title first. The card shows it.' using errcode = 'MLID6';
  end if;
  v_own := p_worker_id in (select private.my_identity_worker_ids());
  if v_own and private.id_card_other_maker(p_organisation_id, p_worker_id) then
    raise exception 'Ask another owner, super admin or HR person to confirm your own picture.'
      using errcode = 'MLID5';
  end if;
  if v_own and p_photo_source = 'card' then
    raise exception 'Add your own profile picture in the app. Your card uses that one.'
      using errcode = 'MLID5';
  end if;
  v_notice := private.id_card_notice_reading(p_organisation_id, p_worker_id, p_version);
  if v_notice.id is null or not private.id_card_notice_known(p_version) then
    raise exception 'They haven''t read the notice about ID cards yet.' using errcode = 'MLID3';
  end if;
  select f.photo_id into v_face
  from private.profile_photo_faces_in(array[p_organisation_id]) f
  join public.profile_photos p on p.id = f.photo_id
  where f.worker_id = p_worker_id
  order by p.shown_at desc, p.id limit 1;
  if p_photo_source = 'card' then
    if v_face is not null then
      raise exception 'They have their own profile picture, so the card uses that one.'
        using errcode = 'MLIDC';
    end if;
    if v_notice.read_at <= private.id_card_picture_removed_at(p_organisation_id, p_worker_id) then
      raise exception 'They had a picture removed. Give them the notice again first.'
        using errcode = 'MLIDE';
    end if;
  elsif v_face is null then
    raise exception 'They have no profile picture yet.' using errcode = 'MLID4';
  else
    -- Held to the end, so a picture taken down at the same moment stops this card too.
    perform 1 from public.profile_photos p
    where p.id = p_photo_id and p.id = v_face and p.status = 'current' for share;
    if not found then
      raise exception 'Their picture changed after you looked at it. Look again.' using errcode = 'MLIDB';
    end if;
  end if;
  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype' into v_size, v_type
  from storage.objects o where o.bucket_id = 'id-card-photos' and o.name = v_path;
  if v_size is null or v_size not between 1 and 102400
    or v_size is distinct from coalesce(
      (select p.size_bytes from public.profile_photos p where p.id = p_photo_id), v_size)
    or v_type is distinct from
      (case p_photo_ext when 'jpg' then 'image/jpeg' else 'image/' || p_photo_ext end) then
    raise exception 'The picture''s copy didn''t arrive. Try again.' using errcode = 'MLIDA';
  end if;

  v_current := private.id_card_current(p_organisation_id, p_worker_id);
  if v_current is distinct from p_replaces then
    raise exception 'They have a card already. Reload the page to see it.' using errcode = 'MLID9';
  end if;
  if v_current is not null then
    if p_kind is null or p_kind not in ('replaced', 'renewed') then
      raise exception 'Choose replace or renew.' using errcode = '22023';
    end if;
    v_reason := case when p_kind = 'renewed' and nullif(btrim(coalesce(p_reason, '')), '') is null
      then null else private.id_card_reason(p_reason) end;
    select * into v_old from public.id_cards c where c.id = v_current;
    v_keep := case when coalesce(p_keep_old, false) then least(v_today + 14, v_old.valid_until) end;
  end if;

  select d.name into v_department from public.departments d
  where d.organisation_id = p_organisation_id and d.id = v_worker.department_id;
  insert into public.id_cards (
    id, organisation_id, worker_id, card_number, full_name, job_title, department_name, staff_id,
    issued_on, valid_until, photo_source, profile_photo_id, photo_ext, photo_path,
    photo_confirmed_by, self_confirmed, notice_id, code_hash, code_key_version, replaces_card_id
  ) values (
    p_card_id, p_organisation_id, p_worker_id,
    coalesce((select max(c.card_number) from public.id_cards c
      where c.organisation_id = p_organisation_id and c.worker_id = p_worker_id), 0) + 1,
    v_worker.first_name || ' ' || v_worker.last_name, v_worker.job_title, v_department,
    v_worker.staff_id, v_today, v_until, p_photo_source, p_photo_id, p_photo_ext, v_path,
    v_uid, v_own, v_notice.id, p_code_hash, p_code_key_version, v_current
  );
  -- One older card at most: one still inside its 14 days from before stops now.
  insert into public.id_card_events (organisation_id, card_id, worker_id, kind, actor_id)
  select c.organisation_id, c.id, c.worker_id, 'replaced', v_uid
  from public.id_cards c
  where c.organisation_id = p_organisation_id and c.worker_id = p_worker_id
    and c.id <> p_card_id and c.id is distinct from v_current
    and not exists (
      select 1 from public.id_card_events e
      where e.organisation_id = c.organisation_id and e.card_id = c.id and e.keep_until is null
    )
  on conflict (card_id) where keep_until is null do nothing;
  if v_current is not null then
    insert into public.id_card_events
      (organisation_id, card_id, worker_id, kind, keep_until, reason, actor_id)
    values (p_organisation_id, v_current, p_worker_id, p_kind, v_keep, v_reason, v_uid);
  end if;
  return query select p_card_id, v_until;
end;
$$;

-- Reports a card lost or ends it, at once. An older card inside its 14 days stops too, unless
-- only that older one is named.
create function private.stop_id_card(
  p_organisation_id uuid, p_card_id uuid, p_kind text, p_reason text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_card public.id_cards%rowtype;
  v_reason text;
begin
  perform private.assert_id_card_maker(p_organisation_id);
  -- photo_removed: the person asked HR to remove their picture. Every card of theirs stops.
  if p_kind is null or p_kind not in ('lost', 'ended', 'photo_removed') then
    raise exception 'Choose why the card stops.' using errcode = '22023';
  end if;
  v_reason := private.id_card_reason(p_reason);
  select * into v_card from public.id_cards c
  where c.organisation_id = p_organisation_id and c.id = p_card_id;
  if v_card.id is null then
    raise exception 'That card wasn''t found.' using errcode = 'P0002';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'id_card:' || p_organisation_id::text || ':' || v_card.worker_id::text, 0));
  if not private.id_card_standing(v_card.id) then
    raise exception 'That card doesn''t work any more.' using errcode = 'MLIDD';
  end if;
  insert into public.id_card_events (organisation_id, card_id, worker_id, kind, reason, actor_id)
  select c.organisation_id, c.id, c.worker_id, p_kind, v_reason, private.session_uid()
  from public.id_cards c
  where c.organisation_id = p_organisation_id and c.worker_id = v_card.worker_id
    and (c.id = v_card.id or p_kind = 'photo_removed'
      or (p_kind in ('lost', 'ended') and c.card_number < v_card.card_number))
    and not exists (
      select 1 from public.id_card_events e
      where e.organisation_id = c.organisation_id and e.card_id = c.id and e.keep_until is null
    )
  on conflict (card_id) where keep_until is null do nothing;
end;
$$;

-- The person removes the picture on their own cards: every card of theirs stops at once.
create function private.remove_my_id_card_picture(p_organisation_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid := private.my_id_card_worker(p_organisation_id);
begin
  if private.from_lira_card() then
    raise exception 'ID cards are handled on screen, not through Lira.' using errcode = 'MLID0';
  end if;
  if v_worker is null then
    raise exception 'Only an employee of this company can do this, for themselves.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'id_card:' || p_organisation_id::text || ':' || v_worker::text, 0));
  insert into public.id_card_events (organisation_id, card_id, worker_id, kind, actor_id)
  select c.organisation_id, c.id, c.worker_id, 'photo_removed', private.session_uid()
  from public.id_cards c
  where c.organisation_id = p_organisation_id and c.worker_id = v_worker
    and not exists (
      select 1 from public.id_card_events e
      where e.organisation_id = c.organisation_id and e.card_id = c.id and e.keep_until is null
    )
  on conflict (card_id) where keep_until is null do nothing;
end;
$$;

-- The person leaves: every card of theirs works to the end of their last day, never after, even
-- if they come back. Written when their status changes, whoever or whatever changes it.
create function private.id_cards_when_left()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.id_card_events (organisation_id, card_id, worker_id, kind, keep_until, actor_id)
  select c.organisation_id, c.id, c.worker_id, 'left',
    case when new.end_date >= private.org_today(new.organisation_id) then new.end_date end, auth.uid()
  from public.id_cards c
  where c.organisation_id = new.organisation_id and c.worker_id = new.id
    and not exists (
      select 1 from public.id_card_events e
      where e.organisation_id = c.organisation_id and e.card_id = c.id and e.keep_until is null
    )
  on conflict (card_id) where keep_until is null do nothing;
  return null;
end;
$$;
revoke all on function private.id_cards_when_left() from public, anon, authenticated;
create trigger workers_id_cards_left after update of status on public.workers
  for each row when (new.status = 'ended' and old.status is distinct from new.status)
  execute function private.id_cards_when_left();

-- A profile picture taken down, by the person or by the company, stops the cards made from that
-- person's pictures. A picture that is only changed doesn't. Like leaving, it never waits for or
-- fails on a stop written at the same moment: that card has stopped already.
create function private.id_cards_when_photo_removed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.id_card_events (organisation_id, card_id, worker_id, kind, actor_id)
  select c.organisation_id, c.id, c.worker_id, 'photo_removed', auth.uid()
  from public.id_cards c
  join public.profile_photos p on p.organisation_id = c.organisation_id and p.id = c.profile_photo_id
  where c.organisation_id = new.organisation_id
    and (
      p.user_id = new.user_id
      or c.worker_id in (
        select private.membership_record(m.id) from public.memberships m
        where m.organisation_id = new.organisation_id and m.user_id = new.user_id
      )
    )
    and not exists (
      select 1 from public.id_card_events e
      where e.organisation_id = c.organisation_id and e.card_id = c.id and e.keep_until is null
    )
  on conflict (card_id) where keep_until is null do nothing;
  return null;
end;
$$;
revoke all on function private.id_cards_when_photo_removed() from public, anon, authenticated;
create trigger profile_photos_id_cards after update of status on public.profile_photos
  for each row when (new.status = 'removed' and old.status is distinct from new.status)
  execute function private.id_cards_when_photo_removed();

-- ---------------------------------------------------------------------------------------------
-- 6. The person's own card, and the public check
-- ---------------------------------------------------------------------------------------------

-- What the phone shows: whether the company uses cards, whether the notice was read, whether
-- there is a picture, and the current card (or why the last one stopped).
create function private.my_id_card(p_organisation_id uuid, p_version text)
returns table (
  enabled boolean, notice_read_at timestamptz, has_picture boolean, card_id uuid, works boolean,
  card_number integer, full_name text, job_title text, department_name text, staff_id text,
  issued_on date, valid_until date, photo_source text, stopped_kind text, notice_source text
)
language sql
stable
security definer
set search_path = ''
as $$
  with me as (select private.my_id_card_worker(p_organisation_id) as worker_id),
  shown as (
    select c.* from public.id_cards c join me on me.worker_id = c.worker_id
    where c.organisation_id = p_organisation_id
    order by c.card_number desc limit 1
  )
  select private.id_cards_on(p_organisation_id),
    n.read_at,
    exists (
      select 1 from private.profile_photo_faces_in(array[p_organisation_id], private.session_uid()) f
      where f.worker_id = me.worker_id
    ),
    c.id, coalesce(private.id_card_works(c.id), false), c.card_number, c.full_name, c.job_title,
    c.department_name, c.staff_id, c.issued_on, c.valid_until, c.photo_source,
    (select e.kind from public.id_card_events e
     where e.organisation_id = c.organisation_id and e.card_id = c.id
     order by e.keep_until nulls first, e.at desc limit 1),
    n.source
  from me left join shown c on true
  left join lateral private.id_card_notice_reading(p_organisation_id, me.worker_id, p_version) n on true
  where me.worker_id is not null
$$;

-- Codes tried at the public page that don't work, by a keyed hash of the address. Kept one day.
-- A card that works is never written down.
create table private.id_card_tries (
  id bigint generated always as identity primary key,
  key text not null constraint id_card_tries_key check (key ~ '^miss:[0-9a-f]{64}$'),
  at timestamptz not null default now()
);
create index id_card_tries_key_idx on private.id_card_tries (key, at);
create index id_card_tries_at_idx on private.id_card_tries (at);
revoke all on table private.id_card_tries from public, anon, authenticated, service_role;

-- The public page's one read (server secret key only). The card is looked up first, so one that
-- works is always answered, whatever anyone else at that address did (security review M1, M2).
-- `state`: valid with what the card shows; invalid, the one answer for a code nobody has and for
-- a card that doesn't work for any reason; limited after 30 of those in an hour from one address.
-- Nothing else is returned with the last two.
create function private.id_card_check(p_code_hash bytea, p_address_key text)
returns table (
  state text, organisation_name text, organisation_phone text, organisation_logo_path text,
  full_name text, job_title text, staff_id text, valid_until date, photo_path text, timezone text
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_card uuid;
  v_misses integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server does this.' using errcode = '42501';
  end if;
  if p_address_key is null or p_address_key !~ '^[0-9a-f]{64}$' then
    raise exception 'Give the address key.' using errcode = '22023';
  end if;
  select c.id into v_card from public.id_cards c where c.code_hash = p_code_hash;
  if v_card is not null and private.id_card_works(v_card) then
    return query
    select 'valid', coalesce(o.trading_name, o.name), o.phone, o.logo_path, c.full_name,
      c.job_title, c.staff_id, c.valid_until, c.photo_path, o.timezone
    from public.id_cards c join public.organisations o on o.id = c.organisation_id
    where c.id = v_card;
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('id_card_tries:' || p_address_key, 0));
  select count(*) into v_misses from private.id_card_tries t
  where t.key = 'miss:' || p_address_key and t.at > now() - interval '1 hour';
  if v_misses < 30 then
    insert into private.id_card_tries (key) values ('miss:' || p_address_key);
  end if;
  return query select case when v_misses < 30 then 'invalid' else 'limited' end, null::text,
    null::text, null::text, null::text, null::text, null::text, null::date, null::text, null::text;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. The daily job (secret key): copies of pictures to delete, and old tries
-- ---------------------------------------------------------------------------------------------

-- A stopped card's copy now; 30 days after someone left or a card ran out; and a copy whose card
-- was never made, after an hour. Only files that are still there. It also forgets the public
-- page's tries once they are a day old.
create function private.id_card_files_to_delete(p_limit integer)
returns table (photo_path text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server does this.' using errcode = '42501';
  end if;
  delete from private.id_card_tries t where t.at < now() - interval '1 day';
  return query
  select o.name from storage.objects o
  left join public.id_cards c on c.photo_path = o.name
  where o.bucket_id = 'id-card-photos'
    and (
      (c.id is null and o.created_at < now() - interval '1 hour')
      or c.valid_until < private.org_today(c.organisation_id) - 30
      or exists (
        select 1 from public.id_card_events e
        where e.organisation_id = c.organisation_id and e.card_id = c.id
          and case
            when e.kind = 'left' then
              coalesce(e.keep_until, e.at::date) < private.org_today(c.organisation_id) - 30
            else e.keep_until is null or e.keep_until < private.org_today(c.organisation_id)
          end
      )
    )
  order by o.created_at, o.name
  limit least(greatest(coalesce(p_limit, 500), 1), 500);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 8. The public wrappers
-- ---------------------------------------------------------------------------------------------

create function public.set_id_cards_enabled(p_organisation_id uuid, p_enabled boolean)
returns void language sql volatile security invoker set search_path = '' as $$
  select private.set_id_cards_enabled(p_organisation_id, p_enabled)
$$;

create function public.read_id_card_notice(p_organisation_id uuid, p_version text)
returns void language sql volatile security invoker set search_path = '' as $$
  select private.read_id_card_notice(p_organisation_id, p_version)
$$;

create function public.record_id_card_notice_given(
  p_organisation_id uuid, p_worker_id uuid, p_version text
)
returns void language sql volatile security invoker set search_path = '' as $$
  select private.record_id_card_notice_given(p_organisation_id, p_worker_id, p_version)
$$;

create function public.remove_my_id_card_picture(p_organisation_id uuid)
returns void language sql volatile security invoker set search_path = '' as $$
  select private.remove_my_id_card_picture(p_organisation_id)
$$;

create function public.id_card_people(
  p_organisation_id uuid, p_version text, p_worker_ids uuid[] default null
)
returns table (
  worker_id uuid, state text, own boolean, full_name text, staff_id text, job_title text,
  department_id uuid, department_name text, photo_id uuid, photo_path text, notice_read_at timestamptz,
  notice_source text, notice_again boolean, card_id uuid, card_valid_until date, details_changed boolean, picture_changed boolean
)
language sql stable security invoker set search_path = '' as $$
  select * from private.id_card_people(p_organisation_id, p_version, p_worker_ids)
$$;

create function public.issue_id_card(
  p_organisation_id uuid, p_worker_id uuid, p_card_id uuid, p_code_hash bytea,
  p_code_key_version integer, p_version text, p_photo_source text, p_photo_ext text,
  p_photo_id uuid default null, p_replaces uuid default null, p_kind text default null, p_reason text default null,
  p_keep_old boolean default false
)
returns table (card_id uuid, valid_until date)
language sql volatile security invoker set search_path = '' as $$
  select * from private.issue_id_card(
    p_organisation_id, p_worker_id, p_card_id, p_code_hash, p_code_key_version, p_version,
    p_photo_source, p_photo_id, p_photo_ext, p_replaces, p_kind, p_reason, p_keep_old)
$$;

create function public.stop_id_card(
  p_organisation_id uuid, p_card_id uuid, p_kind text, p_reason text
)
returns void language sql volatile security invoker set search_path = '' as $$
  select private.stop_id_card(p_organisation_id, p_card_id, p_kind, p_reason)
$$;

create function public.my_id_card(p_organisation_id uuid, p_version text)
returns table (
  enabled boolean, notice_read_at timestamptz, has_picture boolean, card_id uuid, works boolean,
  card_number integer, full_name text, job_title text, department_name text, staff_id text,
  issued_on date, valid_until date, photo_source text, stopped_kind text, notice_source text
)
language sql stable security invoker set search_path = '' as $$
  select * from private.my_id_card(p_organisation_id, p_version)
$$;

-- Whether each of these cards works today, for the person page (the cards the caller may read).
create function private.id_cards_working(p_organisation_id uuid, p_card_ids uuid[])
returns table (card_id uuid, works boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select c.id, private.id_card_works(c.id) from public.id_cards c
  where c.organisation_id = p_organisation_id and c.id = any (p_card_ids)
    and (
      p_organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr']))
      or c.worker_id in (select private.my_self_worker_ids())
    )
$$;

create function public.id_cards_working(p_organisation_id uuid, p_card_ids uuid[])
returns table (card_id uuid, works boolean)
language sql stable security invoker set search_path = '' as $$
  select * from private.id_cards_working(p_organisation_id, p_card_ids)
$$;

create function public.id_card_check(p_code_hash bytea, p_address_key text)
returns table (
  state text, organisation_name text, organisation_phone text, organisation_logo_path text,
  full_name text, job_title text, staff_id text, valid_until date, photo_path text, timezone text
)
language sql volatile security invoker set search_path = '' as $$
  select * from private.id_card_check(p_code_hash, p_address_key)
$$;

create function public.id_card_files_to_delete(p_limit integer default 500)
returns table (photo_path text)
language sql volatile security invoker set search_path = '' as $$
  select * from private.id_card_files_to_delete(p_limit)
$$;

do $$
declare
  v_f record;
begin
  for v_f in
    select p.oid::regprocedure as f, p.proname in ('id_card_check', 'id_card_files_to_delete') as job
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.proname in (
      'set_id_cards_enabled', 'read_id_card_notice', 'record_id_card_notice_given',
      'remove_my_id_card_picture', 'id_card_people', 'issue_id_card',
      'stop_id_card', 'my_id_card', 'id_cards_working', 'id_card_check', 'id_card_files_to_delete'
    )
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_f.f);
    execute format('grant execute on function %s to %I', v_f.f,
      case when v_f.job then 'service_role' else 'authenticated' end);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 9. A person's copy of their data (9.2): the card's picture. The rows come with the tables.
-- ---------------------------------------------------------------------------------------------

do $$
declare
  v_def text;
  v_old text;
begin
  v_def := pg_get_functiondef('private.data_export_bucket_area(text)'::regprocedure);
  v_old := 'when ''profile-photos'' then ''people''';
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'private.data_export_bucket_area is not the definition expected';
  end if;
  execute replace(v_def, v_old, v_old || E'\n    when ''id-card-photos'' then ''people''');

  v_def := pg_get_functiondef('private.data_export_worker_files(uuid)'::regprocedure);
  v_old := E'  ) f\n  where private.data_export_name_ok(v_org, f.name)';
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'private.data_export_worker_files is not the definition expected';
  end if;
  execute replace(v_def, v_old, $new$    union all
    -- The pictures on their ID cards, while the copies are kept.
    select 'id-card-photos', c.photo_path, (o.metadata ->> 'size')::bigint, 'id_card', null
    from public.id_cards c
    join storage.objects o on o.bucket_id = 'id-card-photos' and o.name = c.photo_path
    where c.organisation_id = v_org and c.worker_id = v_worker
$new$ || v_old);
end;
$$;
