-- Slice L2.17 (docs/LIRA.md "L2.17 Incident and occurrence log"): guards and supervisors log
-- incidents and occurrences from the phone (offline too); managers review them, add notes, close
-- them and share them with the client; Lira counts them and offers a card to log one.
--
-- 1. `incident_kinds`: per company, editable (owner, admin, ops_manager). Six kinds are seeded
--    for every company (Security, Safety, Property, Access, Client request, Other). A kind is
--    archived, never deleted; at most 30 a company; the last active kind can't be archived; a
--    kind any incident or correction uses keeps its name (MLINQ), so a report never changes
--    meaning after it was filed.
-- 2. `incidents`: one report (site, occurred_at, kind, severity, title, description, who reported
--    it and from where, the phone's client_event_id). The reported facts are never edited
--    (rule 4). The current kind and severity, the status (open, closed), whether it is shared
--    with the client and the client's summary are a cache kept only by `incident_notes` (and the
--    photo count by `incident_photos`), inside their own functions: nobody updates the row.
-- 3. `incident_notes`: insert-only. A note, a correction (with a reason: a new severity or kind,
--    or corrected text), closed, reopened (with a reason), shared (the summary the client sees,
--    written by the person sharing) and unshared (with a reason). Each is a new row with its
--    actor; nothing is edited or deleted.
-- 4. `incident_photos`: at most 4 per incident, in the private `incident-photos` bucket at
--    {organisation}/{incident}/{position}.{jpg|webp}. The server uploads the checked bytes with
--    the secret key, then the caller's own session attaches them (`attach_incident_photo`), which
--    checks the object, the path and the count again. Read by a signed URL made with the reader's
--    own session: Storage lets a member open a photo only when they can read its row.
-- 5. Who (RLS, packs): owner, admin (super admins hold it) and ops_manager read every incident
--    and close or reopen; a line manager reads the incidents at their team's sites
--    (private.line_manager_site_ids) and adds notes there. Workers never read the table: the
--    worker app reads through public.my_worker_incidents, a worker's own reports by title and,
--    for a crew supervisor (a worker with a crew), the reports workers sent from the app at their
--    crew's sites in the same company, with the words and photos (owner, 4 Dec 2026). Incidents
--    a manager logged stay hidden from supervisors. Sharing with the client is owner and ops_manager (owner's
--    answer 12, 3 Dec 2026; super admins hold the ops_manager pack). Notes are read by managers
--    who read the incident, never by workers. Areas (CR.4): Live attendance.
-- 6. `report_incident` (the worker app, idempotent by client_event_id) and `log_incident` (the
--    manager screen and Lira's card, which never sets client_visible: there is no such input).
--    Text is plain (line breaks only in the description), with no phone, account or ID numbers
--    (10 or more digits) in it, so third parties' personal numbers stay out (rule 9).
-- 7. Audit: every insert and every header change by private.audit_row_change, in the same
--    transaction; the worker app's rows carry the `worker_app` channel and a confirmed Lira
--    card's the `lira` channel.
--
-- Error codes: MLIN1 incidents, notes and photos are never edited or deleted; MLIN3 a site
-- that isn't one of yours, archived or a placeholder; MLIN4 a kind that isn't active (or the last
-- active kind archived, or 30 kinds); MLIN5 too many reports in 24 hours; MLIN6 text that isn't
-- plain or holds a long number; MLIN7 a status change that doesn't fit (closing a closed
-- incident); MLIN8 a photo that doesn't fit (5th photo, wrong path, no file); MLIN9 a time out
-- of range; MLINA a worker's photo without the photo notice; MLINP sharing an office's incident
-- with a client; MLINQ renaming a kind that incidents use. The worker app's session errors
-- reuse the punch codes (MLPU1 not a worker, MLPU2 a different report under the same id, MLPU3 left, MLPU4 Shifts off, MLPU5 incomplete, MLPU9
-- another login's queue).

-- ---------------------------------------------------------------------------------------------
-- 0. Helpers
-- ---------------------------------------------------------------------------------------------

-- Plain text for incidents: trimmed, 1..p_max characters, line breaks only where allowed, no
-- other control characters, no < or >, and no run of 10 or more digits (a phone, account, NIN or
-- BVN number). The digit check reads the text after NFKC (fullwidth and styled digits become
-- 0-9) and counts the other scripts' decimal digits (Arabic-Indic, Devanagari, Thai, Myanmar and
-- the rest of the BMP's) as digits too. Between digits it lets through any run of joiners:
-- spaces of every width, line breaks, tabs, . / ( ), every kind of hyphen, dash or minus, and the
-- invisible zero-width characters (security review L6). Times and dates keep a colon or a word
-- between them, so "22:30 on 4/12/2026" stays allowed. src/lib/incidents.ts `hasLongNumber`
-- checks the same before a report is queued.
create function private.incident_long_number_pattern()
returns text
language sql
immutable
set search_path = ''
as $$
  select d || '(' || j || '*' || d || '){9,}'
  from (select
    '[0-9\u0660-\u0669\u06f0-\u06f9\u07c0-\u07c9\u0966-\u096f\u09e6-\u09ef'
    || '\u0a66-\u0a6f\u0ae6-\u0aef\u0b66-\u0b6f\u0be6-\u0bef\u0c66-\u0c6f\u0ce6-\u0cef'
    || '\u0d66-\u0d6f\u0de6-\u0def\u0e50-\u0e59\u0ed0-\u0ed9\u0f20-\u0f29\u1040-\u1049'
    || '\u1090-\u1099\u17e0-\u17e9\u1810-\u1819\u1946-\u194f\u19d0-\u19d9\u1a80-\u1a89'
    || '\u1a90-\u1a99\u1b50-\u1b59\u1bb0-\u1bb9\u1c40-\u1c49\u1c50-\u1c59\ua620-\ua629'
    || '\ua8d0-\ua8d9\ua900-\ua909\ua9d0-\ua9d9\ua9f0-\ua9f9\uaa50-\uaa59\uabf0-\uabf9'
    || '\uff10-\uff19]'::text as d,
    '[ \t\n\r\u000b\u000c./()\u00a0\u00ad\u1680\u2000-\u200d\u2010-\u2015\u2028\u2029'
    || '\u202f\u205f\u2060\u2212\u3000\ufe58\ufe63\uff0d\ufeff-]'::text as j
  ) x
$$;

revoke all on function private.incident_long_number_pattern() from public, anon;
grant execute on function private.incident_long_number_pattern() to authenticated, service_role;

create function private.incident_text_ok(p_text text, p_max integer, p_multiline boolean)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text is not null
    and p_text = btrim(p_text)
    and char_length(p_text) between 1 and p_max
    and case when p_multiline
      then p_text !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]'
      else p_text !~ '[\x01-\x1f\x7f-\x9f<>]' end
    and normalize(p_text, NFKC) !~ private.incident_long_number_pattern()
$$;

revoke all on function private.incident_text_ok(text, integer, boolean) from public, anon;
grant execute on function private.incident_text_ok(text, integer, boolean)
  to authenticated, service_role;

-- The sites a crew supervisor (an active worker someone in the same company reports to) reads
-- worker reports at: where they and their active crew are mapped today, in that company only.
-- A mapping that starts tomorrow grants nothing yet. Empty for anyone without a crew. (Security
-- review M1: supervising a crew in one company never reaches another.)
create function private.my_supervisor_site_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with sup as (
    select m.organisation_id, m.worker_id, private.org_today(m.organisation_id) as today
    from public.memberships m
    join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
    where m.user_id = (select private.session_uid())
      and m.role = 'worker'
      and m.worker_id is not null
      and w.status = 'active'
      and (w.end_date is null or w.end_date >= private.org_today(m.organisation_id))
      and exists (
        select 1 from public.workers c
        where c.organisation_id = m.organisation_id
          and c.line_manager_worker_id = m.worker_id
          and c.id <> m.worker_id
          and c.status = 'active'
      )
  )
  select distinct wa.site_id
  from sup
  join public.worker_assignments wa on wa.organisation_id = sup.organisation_id
  where wa.site_id is not null
    and wa.effective_from <= sup.today
    and (wa.effective_to is null or wa.effective_to >= sup.today)
    and (
      wa.worker_id = sup.worker_id
      or exists (
        select 1 from public.workers c
        where c.organisation_id = sup.organisation_id
          and c.id = wa.worker_id
          and c.line_manager_worker_id = sup.worker_id
          and c.status = 'active'
      )
    )
$$;

revoke all on function private.my_supervisor_site_ids() from public, anon;
grant execute on function private.my_supervisor_site_ids() to authenticated, service_role;

-- The sites a worker may report an incident at: their mapping today, a shift of theirs from
-- yesterday to tomorrow, and (a supervisor) their crew's mapping. Active, real sites only.
create function private.worker_incident_site_ids(p_organisation_id uuid, p_worker_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with today as (select private.org_today(p_organisation_id) as d),
  ids as (
    select wa.site_id
    from public.worker_assignments wa, today
    where wa.organisation_id = p_organisation_id
      and wa.worker_id = p_worker_id
      and wa.site_id is not null
      and wa.effective_from <= today.d
      and (wa.effective_to is null or wa.effective_to >= today.d)
    union
    select sa.site_id
    from public.shift_assignments sa, today
    where sa.organisation_id = p_organisation_id
      and sa.worker_id = p_worker_id
      and sa.status = 'assigned'
      and sa.shift_date between today.d - 1 and today.d + 1
    union
    select wa.site_id
    from public.workers crew
    join public.worker_assignments wa
      on wa.organisation_id = crew.organisation_id and wa.worker_id = crew.id
    cross join today
    where crew.organisation_id = p_organisation_id
      and crew.line_manager_worker_id = p_worker_id
      and crew.status = 'active'
      and wa.site_id is not null
      and wa.effective_from <= today.d
      and (wa.effective_to is null or wa.effective_to >= today.d)
  )
  select s.id
  from public.sites s
  where s.organisation_id = p_organisation_id
    and s.id in (select ids.site_id from ids)
    and s.status = 'active'
    and not s.is_placeholder
$$;

revoke all on function private.worker_incident_site_ids(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 1. incident_kinds
-- ---------------------------------------------------------------------------------------------

create table public.incident_kinds (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null
    constraint incident_kinds_name_text check (private.incident_text_ok(name, 40, false)),
  status text not null default 'active'
    constraint incident_kinds_status_value check (status in ('active', 'archived')),
  sort_order smallint not null default 100
    constraint incident_kinds_sort_range check (sort_order between 0 and 1000),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  constraint incident_kinds_organisation_id_id_key unique (organisation_id, id)
);

create unique index incident_kinds_name_key
  on public.incident_kinds (organisation_id, lower(name));

comment on table public.incident_kinds is
  'Incident kinds per company (L2.17): editable names, archived rather than deleted.';

-- BEFORE INSERT/UPDATE/DELETE: kinds are archived, never deleted; at most 30 a company; the last
-- active kind stays active.
create function private.incident_kinds_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Incident kinds are archived, never deleted.' using errcode = 'MLIN1';
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('incident_kinds:' || new.organisation_id, 0));
    if (select count(*) from public.incident_kinds k
        where k.organisation_id = new.organisation_id) >= 30 then
      raise exception 'A company has at most 30 incident kinds. Rename or archive one instead.'
        using errcode = 'MLIN4';
    end if;
    return new;
  end if;
  if (new.id, new.organisation_id, new.created_at, new.created_by)
    is distinct from (old.id, old.organisation_id, old.created_at, old.created_by) then
    raise exception 'Only a kind''s name, order and status change.' using errcode = 'MLIN1';
  end if;
  -- A kind's name is part of every incident filed under it (security review L2): once any
  -- incident or correction uses the kind, its name stays. Archive it and add a new one instead.
  if new.name is distinct from old.name and (
    exists (
      select 1 from public.incidents i
      where i.organisation_id = old.organisation_id
        and (i.kind_id = old.id or i.current_kind_id = old.id)
    )
    or exists (
      select 1 from public.incident_notes n
      where n.organisation_id = old.organisation_id and n.new_kind_id = old.id
    )
  ) then
    raise exception 'This kind is on incidents already, so its name stays. Archive it and add a new one.'
      using errcode = 'MLINQ';
  end if;
  if old.status = 'active' and new.status = 'archived' then
    perform pg_advisory_xact_lock(hashtextextended('incident_kinds:' || new.organisation_id, 0));
    if not exists (
      select 1 from public.incident_kinds k
      where k.organisation_id = new.organisation_id and k.status = 'active' and k.id <> new.id
    ) then
      raise exception 'Keep at least one incident kind active.' using errcode = 'MLIN4';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.incident_kinds_guard() from public, anon, authenticated;

create trigger incident_kinds_guard
  before insert or update or delete on public.incident_kinds
  for each row execute function private.incident_kinds_guard();
create trigger incident_kinds_set_updated_at before update on public.incident_kinds
  for each row execute function private.set_updated_at();
create trigger incident_kinds_audit
  after insert or update on public.incident_kinds
  for each row execute function private.audit_row_change();

-- Six kinds for every company, now and at sign-up.
create function private.seed_incident_kinds(p_organisation_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.incident_kinds (organisation_id, name, sort_order, created_by)
  select p_organisation_id, k.name, k.sort_order, null
  from (values
    ('Security', 10), ('Safety', 20), ('Property', 30), ('Access', 40),
    ('Client request', 50), ('Other', 60)
  ) as k (name, sort_order)
  where not exists (
    select 1 from public.incident_kinds x where x.organisation_id = p_organisation_id
  )
$$;

revoke all on function private.seed_incident_kinds(uuid) from public, anon, authenticated;

create function private.organisations_seed_incident_kinds()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.seed_incident_kinds(new.id);
  return null;
end;
$$;

revoke all on function private.organisations_seed_incident_kinds()
  from public, anon, authenticated;

create trigger organisations_seed_incident_kinds after insert on public.organisations
  for each row execute function private.organisations_seed_incident_kinds();

select private.seed_incident_kinds(o.id) from public.organisations o;

alter table public.incident_kinds enable row level security;

-- Every member reads the names (the worker app's picker); owner, admin and ops_manager edit.
create policy incident_kinds_select on public.incident_kinds for select to authenticated
  using (organisation_id in (select private.user_org_ids()));
create policy incident_kinds_insert on public.incident_kinds for insert to authenticated
  with check (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager'])
  ));
create policy incident_kinds_update on public.incident_kinds for update to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager'])
  ))
  with check (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'ops_manager'])
  ));

revoke all on table public.incident_kinds from anon, authenticated;
grant select on table public.incident_kinds to authenticated;
grant insert (organisation_id, name, sort_order) on table public.incident_kinds to authenticated;
grant update (name, status, sort_order) on table public.incident_kinds to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. incidents
-- ---------------------------------------------------------------------------------------------

create table public.incidents (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  site_id uuid not null,
  occurred_at timestamptz not null,
  reported_at timestamptz not null default now(),
  -- As reported. Never changed: a correction is a note.
  kind_id uuid not null,
  severity text not null
    constraint incidents_severity_value check (severity in ('low', 'medium', 'high')),
  title text not null
    constraint incidents_title_text check (private.incident_text_ok(title, 120, false)),
  description text not null
    constraint incidents_description_text check (private.incident_text_ok(description, 4000, true)),
  -- Where it came from: the worker app, the manager screen, or a Lira card a manager confirmed.
  source text not null
    constraint incidents_source_value check (source in ('worker_app', 'screen', 'lira')),
  reported_by uuid not null,
  -- The worker who reported it from the worker app; null for a manager's log.
  reporter_worker_id uuid,
  -- The phone's id for the report (worker app): a resend is never a second incident.
  client_event_id uuid,
  payload_hash text,
  -- The current state, kept only by incident_notes and incident_photos (see the guard).
  current_kind_id uuid not null,
  current_severity text not null
    constraint incidents_current_severity_value check (
      current_severity in ('low', 'medium', 'high')
    ),
  status text not null default 'open'
    constraint incidents_status_value check (status in ('open', 'closed')),
  client_visible boolean not null default false,
  -- What the client sees when shared: written by the person who shared it, never the report.
  client_summary text
    constraint incidents_client_summary_text check (
      client_summary is null or private.incident_text_ok(client_summary, 1000, true)
    ),
  closed_at timestamptz,
  photo_count smallint not null default 0
    constraint incidents_photo_count_range check (photo_count between 0 and 4),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint incidents_organisation_id_id_key unique (organisation_id, id),
  constraint incidents_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id),
  constraint incidents_kind_fkey foreign key (organisation_id, kind_id)
    references public.incident_kinds (organisation_id, id),
  constraint incidents_current_kind_fkey foreign key (organisation_id, current_kind_id)
    references public.incident_kinds (organisation_id, id),
  constraint incidents_reporter_fkey foreign key (organisation_id, reporter_worker_id)
    references public.workers (organisation_id, id),
  constraint incidents_client_event_key unique (organisation_id, client_event_id),
  constraint incidents_worker_app_fields check (
    (source = 'worker_app') = (reporter_worker_id is not null and client_event_id is not null)
  ),
  constraint incidents_closed_at check ((status = 'closed') = (closed_at is not null)),
  constraint incidents_shared_summary check (not client_visible or client_summary is not null)
);

create index incidents_org_occurred_idx on public.incidents (organisation_id, occurred_at desc);
create index incidents_site_occurred_idx on public.incidents (site_id, occurred_at desc);
create index incidents_reporter_idx on public.incidents (reporter_worker_id, reported_at)
  where reporter_worker_id is not null;
create index incidents_reported_by_idx on public.incidents (reported_by, reported_at);

comment on table public.incidents is
  'Incidents and occurrences (L2.17). The reported facts are never edited; the current kind, severity, status, sharing and photo count are kept by incident_notes and incident_photos only.';

-- BEFORE UPDATE/DELETE: never deleted; the reported facts never change; the cached state
-- changes only inside the note and photo functions (which set metalira.incident_state).
create function private.incidents_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Incidents are never deleted. Close one with a reason instead.'
      using errcode = 'MLIN1';
  end if;
  if coalesce(current_setting('metalira.incident_state', true), '') <> 'on' then
    raise exception 'Incidents are never edited. Add a note or a correction instead.'
      using errcode = 'MLIN1';
  end if;
  if (
    new.id, new.organisation_id, new.site_id, new.occurred_at, new.reported_at, new.kind_id,
    new.severity, new.title, new.description, new.source, new.reported_by,
    new.reporter_worker_id, new.client_event_id, new.payload_hash, new.created_at
  ) is distinct from (
    old.id, old.organisation_id, old.site_id, old.occurred_at, old.reported_at, old.kind_id,
    old.severity, old.title, old.description, old.source, old.reported_by,
    old.reporter_worker_id, old.client_event_id, old.payload_hash, old.created_at
  ) then
    raise exception 'What was reported never changes. Add a correction instead.'
      using errcode = 'MLIN1';
  end if;
  return new;
end;
$$;

revoke all on function private.incidents_guard() from public, anon, authenticated;

create trigger incidents_guard
  before update or delete on public.incidents
  for each row execute function private.incidents_guard();
create trigger incidents_refuse_placeholder before insert on public.incidents
  for each row execute function private.refuse_placeholder_site();
create trigger incidents_set_updated_at before update on public.incidents
  for each row execute function private.set_updated_at();
create trigger incidents_audit
  after insert or update on public.incidents
  for each row execute function private.audit_row_change();

alter table public.incidents enable row level security;

-- The table itself is the managers': every column, every row they may read. Workers (crew
-- supervisors included) never read it directly: the worker app reads through
-- public.my_worker_incidents below, which gives only the columns the owner decided (security
-- review M1).
create policy incidents_select on public.incidents for select to authenticated
  using (
    organisation_id in (select private.user_org_ids())
    and (
      organisation_id in (select private.role_org_ids(array['owner', 'admin', 'ops_manager']))
      or site_id in (select private.line_manager_site_ids())
    )
  );

-- Every write goes through the functions below.
revoke all on table public.incidents from anon, authenticated;
grant select on table public.incidents to authenticated;

-- The incidents a crew supervisor reads (owner, 4 Dec 2026, replacing "every incident"): only
-- reports workers sent from the worker app at their crew's sites (private.my_supervisor_site_ids,
-- same company, mapped today), with the words and photos. Incidents a manager logged on screen or
-- through Lira stay hidden from them, as do the notes and the client's summary. The photo row and
-- Storage policies use this same list, so a supervisor's photo link and Storage agree.
create function private.supervisor_incident_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select i.id
  from public.incidents i
  where i.source = 'worker_app'
    and i.organisation_id in (
      select m.organisation_id from public.memberships m
      where m.user_id = (select private.session_uid()) and m.role = 'worker'
    )
    and i.site_id in (select private.my_supervisor_site_ids())
$$;

revoke all on function private.supervisor_incident_ids() from public, anon;
grant execute on function private.supervisor_incident_ids() to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. incident_notes (insert-only)
-- ---------------------------------------------------------------------------------------------

create table public.incident_notes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  incident_id uuid not null,
  kind text not null
    constraint incident_notes_kind_value check (
      kind in ('note', 'correction', 'closed', 'reopened', 'shared', 'unshared')
    ),
  body text
    constraint incident_notes_body_text check (
      body is null or private.incident_text_ok(body, 2000, true)
    ),
  reason text
    constraint incident_notes_reason_text check (
      reason is null or private.incident_text_ok(reason, 500, true)
    ),
  new_severity text
    constraint incident_notes_new_severity_value check (
      new_severity is null or new_severity in ('low', 'medium', 'high')
    ),
  new_kind_id uuid,
  author_id uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  constraint incident_notes_incident_fkey foreign key (organisation_id, incident_id)
    references public.incidents (organisation_id, id),
  constraint incident_notes_new_kind_fkey foreign key (organisation_id, new_kind_id)
    references public.incident_kinds (organisation_id, id),
  constraint incident_notes_shape check (
    case kind
      when 'note' then body is not null and reason is null
        and new_severity is null and new_kind_id is null
      when 'correction' then reason is not null
        and (body is not null or new_severity is not null or new_kind_id is not null)
      when 'shared' then body is not null and new_severity is null and new_kind_id is null
      else reason is not null and body is null and new_severity is null and new_kind_id is null
    end
  )
);

create index incident_notes_incident_idx on public.incident_notes (incident_id, created_at);

comment on table public.incident_notes is
  'Insert-only notes on an incident (L2.17): notes, corrections with a reason, closed, reopened, shared (the client''s summary) and unshared, each with its actor.';

create function private.incident_notes_immutable()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Incident notes are never edited or deleted. Add a new note instead.'
    using errcode = 'MLIN1';
end;
$$;

revoke all on function private.incident_notes_immutable() from public, anon, authenticated;

create trigger incident_notes_immutable
  before update or delete on public.incident_notes
  for each row execute function private.incident_notes_immutable();
create trigger incident_notes_audit
  after insert on public.incident_notes
  for each row execute function private.audit_row_change();

alter table public.incident_notes enable row level security;

-- Managers who read the incident read its notes; workers (supervisors too) never do.
create policy incident_notes_select on public.incident_notes for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array[
      'owner', 'super_admin', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager'
    ]))
    and incident_id in (select i.id from public.incidents i)
  );

revoke all on table public.incident_notes from anon, authenticated;
grant select on table public.incident_notes to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. incident_photos and their bucket
-- ---------------------------------------------------------------------------------------------

create table public.incident_photos (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  incident_id uuid not null,
  position smallint not null
    constraint incident_photos_position_range check (position between 1 and 4),
  storage_path text not null,
  content_type text not null
    constraint incident_photos_type_value check (content_type in ('image/jpeg', 'image/webp')),
  size_bytes integer not null
    constraint incident_photos_size_range check (size_bytes between 1 and 614400),
  uploaded_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  constraint incident_photos_incident_fkey foreign key (organisation_id, incident_id)
    references public.incidents (organisation_id, id),
  constraint incident_photos_position_key unique (incident_id, position),
  constraint incident_photos_path_key unique (storage_path)
);

comment on table public.incident_photos is
  'Up to 4 photos per incident (L2.17) in the private incident-photos bucket. Insert-only.';

create trigger incident_photos_immutable
  before update or delete on public.incident_photos
  for each row execute function private.incident_notes_immutable();
create trigger incident_photos_audit
  after insert on public.incident_photos
  for each row execute function private.audit_row_change();

alter table public.incident_photos enable row level security;

-- A manager who reads the incident, or a crew supervisor for a worker's report at their crew's
-- sites (private.supervisor_incident_ids).
create policy incident_photos_select on public.incident_photos for select to authenticated
  using (
    organisation_id in (select private.user_org_ids())
    and (
      incident_id in (select i.id from public.incidents i)
      or incident_id in (select private.supervisor_incident_ids())
    )
  );

revoke all on table public.incident_photos from anon, authenticated;
grant select on table public.incident_photos to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('incident-photos', 'incident-photos', false, 614400, array['image/jpeg', 'image/webp'])
on conflict (id) do nothing;

-- A member opens a photo (by a signed URL made with their own session) only when they can read
-- its row: a manager who reads the incident, or a crew supervisor for a worker's report at their
-- crew's sites, exactly as incident_photos_select (so the photo links and Storage agree). No
-- insert, update or delete for anyone signed in: the server uploads with the secret key after
-- checking the bytes and stripping their metadata.
create policy incident_photos_read on storage.objects for select to authenticated
  using (
    bucket_id = 'incident-photos'
    and name in (select p.storage_path from public.incident_photos p)
  );

-- The photo notice (owner, 4 Dec 2026): the first time a worker adds a photo to an incident they
-- agree to a short notice (src/lib/messages/consent.ts INCIDENT_PHOTO_NOTICE). It is recorded
-- like the location and selfie notices, as a worker_consents row of kind 'incident_photo', and
-- attach_incident_photo refuses a worker's photo without it (MLINA). Text-only reports never
-- need it. The worker may withdraw it like the others.
alter table public.worker_consents
  drop constraint worker_consents_kind_value,
  add constraint worker_consents_kind_value
    check (kind in ('location', 'selfie', 'incident_photo'));

create or replace function private.consent_notice_known(p_kind text, p_version text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (p_kind, p_version) in (values
    ('location', '1.0'),
    ('selfie', '1.0'),
    ('incident_photo', '1.0')
  )
$$;

create or replace function private.consent_notice_major(p_kind text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_kind when 'location' then 1 when 'selfie' then 1 when 'incident_photo' then 1 end
$$;

revoke all on function private.consent_notice_known(text, text) from public, anon, authenticated;
revoke all on function private.consent_notice_major(text) from public, anon, authenticated;

-- As slice 3.1's, with the photo notice among the kinds a worker may withdraw.
create or replace function private.withdraw_worker_consent(p_organisation_id uuid, p_kind text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_count integer;
begin
  if p_kind is null or p_kind not in ('location', 'selfie', 'incident_photo') then
    raise exception 'Unknown consent.' using errcode = 'MLCN3';
  end if;
  -- A worker who has left may still withdraw: withdrawing only ever narrows what is collected.
  select m.worker_id into v_worker
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = (select private.session_uid())
    and m.role = 'worker'
    and m.worker_id is not null;
  if v_worker is null then
    raise exception 'Only the worker can do this, signed in to the worker app.' using errcode = 'MLCN1';
  end if;
  perform set_config('metalira.audit_channel', 'worker_app', true);
  perform pg_advisory_xact_lock(hashtextextended('worker_consents:' || v_worker::text, 0));

  update public.worker_consents c
  set withdrawn_at = greatest(now(), c.accepted_at)
  where c.worker_id = v_worker and c.kind = p_kind and c.withdrawn_at is null;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

revoke all on function private.withdraw_worker_consent(uuid, text) from public, anon;
grant execute on function private.withdraw_worker_consent(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. Areas (CR.4): Live attendance; a worker's own reports are never hidden or refused.
-- ---------------------------------------------------------------------------------------------

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('incident_kinds', '{attendance}', '{attendance}', null, false, null),
  ('incidents', '{attendance}', '{attendance}', 'reporter_worker_id', true, null),
  ('incident_notes', '{attendance}', '{attendance}', null, false, null),
  ('incident_photos', '{attendance}', '{attendance}', null, false, null);

do $$
declare
  t text;
begin
  foreach t in array array['incident_kinds', 'incidents', 'incident_notes', 'incident_photos']
  loop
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
  end loop;
end;
$$;

-- Kinds stay readable to every member (the worker app's picker is the worker's own); the other
-- three are hidden from a role that hides Live attendance, except a worker's own reports.
create policy incidents_area on public.incidents as restrictive for select to authenticated
  using (
    organisation_id not in (select private.hidden_area_org_ids(array['attendance']))
    or reporter_worker_id in (select private.my_worker_ids())
  );
create policy incident_notes_area on public.incident_notes as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['attendance'])));
create policy incident_photos_area on public.incident_photos as restrictive for select
  to authenticated
  using (
    incident_id in (select i.id from public.incidents i)
    or incident_id in (select private.supervisor_incident_ids())
  );
create policy incident_kinds_area on public.incident_kinds as restrictive for select
  to authenticated
  using (organisation_id in (select private.user_org_ids()));

-- ---------------------------------------------------------------------------------------------
-- 6. Reporting from the worker app
-- ---------------------------------------------------------------------------------------------

-- One report from the phone's queue, for the session's own worker in the queue's company. The
-- same client_event_id again from the same worker with the same content is the same incident
-- (`duplicate`); different content under it is refused (MLPU2). At most 20 reports a worker in
-- 24 hours. Returns {id, duplicate, severity}.
create function private.report_incident(
  p_expected_organisation_id uuid,
  p_expected_worker_id uuid,
  p_client_event_id uuid,
  p_site_id uuid,
  p_occurred_at timestamptz,
  p_kind_id uuid,
  p_severity text,
  p_title text,
  p_description text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_org uuid;
  v_worker uuid;
  v_status public.worker_status;
  v_hash text;
  v_existing public.incidents;
  v_row public.incidents;
begin
  if v_uid is null then
    raise exception 'Sign in to the worker app to report an incident.' using errcode = '42501';
  end if;

  select m.organisation_id, m.worker_id, w.status into v_org, v_worker, v_status
  from public.memberships m
  join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  where m.user_id = v_uid
    and m.role = 'worker'
    and m.worker_id is not null
    and m.organisation_id = p_expected_organisation_id
    and m.worker_id = p_expected_worker_id;
  if v_worker is null then
    if exists (
      select 1 from public.memberships m
      where m.user_id = v_uid and m.role = 'worker' and m.worker_id is not null
    ) then
      raise exception 'This report was saved by someone else on this phone.'
        using errcode = 'MLPU9';
    end if;
    raise exception 'Only a worker reports incidents from the worker app.' using errcode = 'MLPU1';
  end if;

  if p_client_event_id is null or p_site_id is null or p_occurred_at is null
    or p_kind_id is null or p_severity is null or p_title is null or p_description is null then
    raise exception 'This report is incomplete.' using errcode = 'MLPU5';
  end if;

  perform set_config('metalira.audit_channel', 'worker_app', true);
  perform pg_advisory_xact_lock(hashtextextended('incidents:' || v_worker::text, 0));

  -- The resend check's fingerprint: a JSON array keeps every field apart, so no two different
  -- reports share it by moving a separator between fields (security review L3).
  v_hash := encode(sha256(convert_to(jsonb_build_array(
    p_site_id, (extract(epoch from p_occurred_at) * 1000)::bigint, p_kind_id, p_severity,
    p_title, p_description
  )::text, 'UTF8')), 'hex');

  select i.* into v_existing
  from public.incidents i
  where i.organisation_id = v_org and i.client_event_id = p_client_event_id;
  if found then
    if v_existing.reporter_worker_id is distinct from v_worker
      or v_existing.payload_hash is distinct from v_hash then
      raise exception 'A different report was already sent under this id.'
        using errcode = 'MLPU2';
    end if;
    return jsonb_build_object(
      'id', v_existing.id, 'duplicate', true, 'severity', v_existing.severity
    );
  end if;

  if v_status = 'ended' then
    raise exception 'You have left this company, so you can''t report incidents.'
      using errcode = 'MLPU3';
  end if;
  if not private.org_shifts_enabled(v_org) then
    raise exception 'Shifts is switched off for your company.' using errcode = 'MLPU4';
  end if;
  if p_severity not in ('low', 'medium', 'high') then
    raise exception 'Choose low, medium or high.' using errcode = 'MLPU5';
  end if;
  if p_occurred_at < now() - interval '14 days' or p_occurred_at > now() + interval '10 minutes' then
    raise exception 'The time must be in the last 14 days.' using errcode = 'MLIN9';
  end if;
  if not private.incident_text_ok(p_title, 120, false)
    or not private.incident_text_ok(p_description, 4000, true) then
    raise exception 'Use plain words, with no phone or account numbers.' using errcode = 'MLIN6';
  end if;
  if p_site_id not in (select private.worker_incident_site_ids(v_org, v_worker)) then
    raise exception 'Choose one of your sites.' using errcode = 'MLIN3';
  end if;
  if not exists (
    select 1 from public.incident_kinds k
    where k.organisation_id = v_org and k.id = p_kind_id and k.status = 'active'
  ) then
    raise exception 'Choose one of the kinds on the list.' using errcode = 'MLIN4';
  end if;
  if (
    select count(*) from public.incidents i
    where i.reporter_worker_id = v_worker and i.reported_at > now() - interval '24 hours'
  ) >= 20 then
    raise exception 'You have sent 20 reports today. Tell your supervisor directly.'
      using errcode = 'MLIN5';
  end if;

  insert into public.incidents (
    organisation_id, site_id, occurred_at, kind_id, severity, title, description, source,
    reported_by, reporter_worker_id, client_event_id, payload_hash, current_kind_id,
    current_severity
  ) values (
    v_org, p_site_id, p_occurred_at, p_kind_id, p_severity, p_title, p_description,
    'worker_app', v_uid, v_worker, p_client_event_id, v_hash, p_kind_id, p_severity
  )
  returning * into v_row;

  return jsonb_build_object('id', v_row.id, 'duplicate', false, 'severity', v_row.severity);
end;
$$;

revoke all on function private.report_incident(uuid, uuid, uuid, uuid, timestamptz, uuid, text, text, text)
  from public, anon;
grant execute on function private.report_incident(uuid, uuid, uuid, uuid, timestamptz, uuid, text, text, text)
  to authenticated;

create function public.report_incident(
  p_expected_organisation_id uuid,
  p_expected_worker_id uuid,
  p_client_event_id uuid,
  p_site_id uuid,
  p_occurred_at timestamptz,
  p_kind_id uuid,
  p_severity text,
  p_title text,
  p_description text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.report_incident(
    p_expected_organisation_id, p_expected_worker_id, p_client_event_id, p_site_id,
    p_occurred_at, p_kind_id, p_severity, p_title, p_description
  )
$$;

revoke all on function public.report_incident(uuid, uuid, uuid, uuid, timestamptz, uuid, text, text, text)
  from public, anon;
grant execute on function public.report_incident(uuid, uuid, uuid, uuid, timestamptz, uuid, text, text, text)
  to authenticated;

-- What the worker app's report screen needs: the sites the worker may choose and the active
-- kinds. Names only, never a place on the map.
create function private.my_incident_context(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_worker uuid;
  v_status public.worker_status;
begin
  select m.worker_id, w.status into v_worker, v_status
  from public.memberships m
  join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  where m.user_id = v_uid and m.role = 'worker' and m.organisation_id = p_organisation_id;
  if v_worker is null then
    raise exception 'Only a worker reports incidents from the worker app.' using errcode = 'MLPU1';
  end if;
  return jsonb_build_object(
    'worker_id', v_worker,
    'left', v_status = 'ended',
    'shifts_enabled', private.org_shifts_enabled(p_organisation_id),
    'supervisor', exists (select 1 from private.my_supervised_crew_ids()),
    'photo_consent', private.worker_has_consent(p_organisation_id, v_worker, 'incident_photo'),
    'sites', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name)
      from public.sites s
      where s.organisation_id = p_organisation_id
        and s.id in (select private.worker_incident_site_ids(p_organisation_id, v_worker))
    ), '[]'::jsonb),
    'kinds', coalesce((
      select jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name)
        order by k.sort_order, k.name)
      from public.incident_kinds k
      where k.organisation_id = p_organisation_id and k.status = 'active'
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function private.my_incident_context(uuid) from public, anon;
grant execute on function private.my_incident_context(uuid) to authenticated;

create function public.my_incident_context(p_organisation_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.my_incident_context(p_organisation_id)
$$;

revoke all on function public.my_incident_context(uuid) from public, anon;
grant execute on function public.my_incident_context(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. Logging from the manager screen (and Lira's card)
-- ---------------------------------------------------------------------------------------------

-- May the session add notes at this site: owner, admin, ops_manager anywhere; a line manager
-- at their team's sites.
create function private.incident_noter(p_organisation_id uuid, p_site_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.session_uid() is not null
    and (
      private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager'])
      or (
        private.has_role(p_organisation_id, array[
          'owner', 'super_admin', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager'
        ])
        and p_site_id in (select private.line_manager_site_ids())
      )
    )
$$;

revoke all on function private.incident_noter(uuid, uuid) from public, anon, authenticated;

-- A manager logs an incident (the screen, or a Lira card they confirmed: the source says which,
-- from the card's own arm token, never from an input). Never shared with the client here.
create function private.log_incident(
  p_organisation_id uuid,
  p_site_id uuid,
  p_occurred_at timestamptz,
  p_kind_id uuid,
  p_severity text,
  p_title text,
  p_description text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_site record;
  v_source text := 'screen';
  v_card text;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null or p_site_id is null
    or not private.incident_noter(p_organisation_id, p_site_id) then
    raise exception 'Your role can''t log incidents at this site.' using errcode = '42501';
  end if;
  if not private.org_shifts_enabled(p_organisation_id) then
    raise exception 'Shifts is switched off for your company.' using errcode = 'MLPU4';
  end if;
  select s.status, s.is_placeholder into v_site
  from public.sites s
  where s.organisation_id = p_organisation_id and s.id = p_site_id;
  if not found or v_site.status <> 'active' or v_site.is_placeholder then
    raise exception 'Choose an active site.' using errcode = 'MLIN3';
  end if;
  if p_severity is null or p_severity not in ('low', 'medium', 'high') then
    raise exception 'Choose low, medium or high.' using errcode = 'MLIN6';
  end if;
  if p_occurred_at is null or p_occurred_at < now() - interval '31 days'
    or p_occurred_at > now() + interval '10 minutes' then
    raise exception 'The time must be in the last 31 days.' using errcode = 'MLIN9';
  end if;
  if not private.incident_text_ok(p_title, 120, false)
    or not private.incident_text_ok(p_description, 4000, true) then
    raise exception 'Use plain words, with no phone or account numbers.' using errcode = 'MLIN6';
  end if;
  if not exists (
    select 1 from public.incident_kinds k
    where k.organisation_id = p_organisation_id and k.id = p_kind_id and k.status = 'active'
  ) then
    raise exception 'Choose one of the kinds on the list.' using errcode = 'MLIN4';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('incidents:' || v_uid::text, 0));
  if (
    select count(*) from public.incidents i
    where i.reported_by = v_uid and i.reported_at > now() - interval '24 hours'
  ) >= 50 then
    raise exception 'You have logged 50 incidents today.' using errcode = 'MLIN5';
  end if;

  begin
    v_card := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-metalira-lira-card';
    if v_card is not null and private.lira_card_armed(v_card, p_organisation_id) then
      v_source := 'lira';
    end if;
  exception when others then
    v_source := 'screen';
  end;

  insert into public.incidents (
    organisation_id, site_id, occurred_at, kind_id, severity, title, description, source,
    reported_by, current_kind_id, current_severity
  ) values (
    p_organisation_id, p_site_id, p_occurred_at, p_kind_id, p_severity, p_title, p_description,
    v_source, v_uid, p_kind_id, p_severity
  )
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.log_incident(uuid, uuid, timestamptz, uuid, text, text, text)
  from public, anon;
grant execute on function private.log_incident(uuid, uuid, timestamptz, uuid, text, text, text)
  to authenticated;

create function public.log_incident(
  p_organisation_id uuid,
  p_site_id uuid,
  p_occurred_at timestamptz,
  p_kind_id uuid,
  p_severity text,
  p_title text,
  p_description text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.log_incident(
    p_organisation_id, p_site_id, p_occurred_at, p_kind_id, p_severity, p_title, p_description
  )
$$;

revoke all on function public.log_incident(uuid, uuid, timestamptz, uuid, text, text, text)
  from public, anon;
grant execute on function public.log_incident(uuid, uuid, timestamptz, uuid, text, text, text)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 8. Notes, corrections, closing and sharing
-- ---------------------------------------------------------------------------------------------

-- One note of p_kind, and the incident's cached state after it, in one transaction. Who:
-- * note, correction: owner, admin, ops_manager, or a line manager at their team's site;
-- * closed, reopened: owner, admin, ops_manager;
-- * shared, unshared: owner and ops_manager (owner's answer 12; super admins hold ops_manager).
-- Never the reporter's own report from the worker app as a worker: workers have no note path.
create function private.add_incident_note(
  p_organisation_id uuid,
  p_incident_id uuid,
  p_kind text,
  p_body text,
  p_reason text,
  p_new_severity text,
  p_new_kind_id uuid
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_incident public.incidents;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null or p_incident_id is null then
    raise exception 'Your role can''t change incidents.' using errcode = '42501';
  end if;
  select i.* into v_incident
  from public.incidents i
  where i.organisation_id = p_organisation_id and i.id = p_incident_id
  for update;
  if not found or not private.incident_noter(p_organisation_id, v_incident.site_id) then
    raise exception 'Your role can''t change this incident.' using errcode = '42501';
  end if;
  if p_kind in ('closed', 'reopened')
    and not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    raise exception 'Owners, admins and operations managers close incidents.'
      using errcode = '42501';
  end if;
  if p_kind in ('shared', 'unshared')
    and not private.has_role(p_organisation_id, array['owner', 'ops_manager']) then
    raise exception 'Owners and operations managers share incidents with the client.'
      using errcode = '42501';
  end if;

  if p_kind = 'closed' and v_incident.status <> 'open' then
    raise exception 'This incident is already closed.' using errcode = 'MLIN7';
  elsif p_kind = 'reopened' and v_incident.status <> 'closed' then
    raise exception 'This incident is open.' using errcode = 'MLIN7';
  elsif p_kind = 'shared' and exists (
    select 1 from public.sites s
    where s.organisation_id = p_organisation_id and s.id = v_incident.site_id
      and (s.kind = 'office' or s.client_id is null)
  ) then
    -- An office has no client to share with (security review L1).
    raise exception 'An office''s incidents are never shared with a client.' using errcode = 'MLINP';
  elsif p_kind = 'unshared' and not v_incident.client_visible then
    raise exception 'This incident isn''t shared with the client.' using errcode = 'MLIN7';
  elsif p_kind = 'correction'
    and (p_new_severity is null or p_new_severity = v_incident.current_severity)
    and (p_new_kind_id is null or p_new_kind_id = v_incident.current_kind_id)
    and p_body is null then
    raise exception 'A correction changes the severity, the kind or adds the corrected words.'
      using errcode = 'MLIN7';
  end if;
  if p_new_kind_id is not null and not exists (
    select 1 from public.incident_kinds k
    where k.organisation_id = p_organisation_id and k.id = p_new_kind_id and k.status = 'active'
  ) then
    raise exception 'Choose one of the kinds on the list.' using errcode = 'MLIN4';
  end if;
  if (p_body is not null and not private.incident_text_ok(p_body,
        case when p_kind = 'shared' then 1000 else 2000 end, true))
    or (p_reason is not null and not private.incident_text_ok(p_reason, 500, true)) then
    raise exception 'Use plain words, with no phone or account numbers.' using errcode = 'MLIN6';
  end if;

  insert into public.incident_notes (
    organisation_id, incident_id, kind, body, reason, new_severity, new_kind_id, author_id
  ) values (
    p_organisation_id, p_incident_id, p_kind, p_body, p_reason,
    case when p_kind = 'correction' then p_new_severity end,
    case when p_kind = 'correction' then p_new_kind_id end,
    v_uid
  )
  returning id into v_id;

  if p_kind <> 'note' then
    perform set_config('metalira.incident_state', 'on', true);
    update public.incidents i
    set current_severity = case when p_kind = 'correction' and p_new_severity is not null
          then p_new_severity else i.current_severity end,
        current_kind_id = case when p_kind = 'correction' and p_new_kind_id is not null
          then p_new_kind_id else i.current_kind_id end,
        status = case p_kind when 'closed' then 'closed' when 'reopened' then 'open'
          else i.status end,
        closed_at = case p_kind when 'closed' then now() when 'reopened' then null
          else i.closed_at end,
        client_visible = case p_kind when 'shared' then true when 'unshared' then false
          else i.client_visible end,
        client_summary = case p_kind when 'shared' then p_body when 'unshared' then null
          else i.client_summary end
    where i.organisation_id = p_organisation_id and i.id = p_incident_id;
    perform set_config('metalira.incident_state', 'off', true);
  end if;
  return v_id;
end;
$$;

revoke all on function private.add_incident_note(uuid, uuid, text, text, text, text, uuid)
  from public, anon;
grant execute on function private.add_incident_note(uuid, uuid, text, text, text, text, uuid)
  to authenticated;

create function public.add_incident_note(
  p_organisation_id uuid,
  p_incident_id uuid,
  p_kind text,
  p_body text,
  p_reason text,
  p_new_severity text,
  p_new_kind_id uuid
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.add_incident_note(
    p_organisation_id, p_incident_id, p_kind, p_body, p_reason, p_new_severity, p_new_kind_id
  )
$$;

revoke all on function public.add_incident_note(uuid, uuid, text, text, text, text, uuid)
  from public, anon;
grant execute on function public.add_incident_note(uuid, uuid, text, text, text, text, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 9. Attaching a photo the server uploaded
-- ---------------------------------------------------------------------------------------------

-- The photo at {org}/{incident}/{position}.{ext}, uploaded by the server after checking its
-- bytes. The caller must be the worker who reported the incident (signed in to the worker app,
-- still active, the incident open and unshared, within 24 hours of the report) or a manager who
-- may add notes to it; the object must be in the bucket at exactly that path;
-- at most 4. The same path again is the same photo (a resend). Returns the photo's id.
create function private.attach_incident_photo(
  p_organisation_id uuid,
  p_incident_id uuid,
  p_position smallint,
  p_ext text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_incident public.incidents;
  v_path text;
  v_object record;
  v_existing public.incident_photos;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null or p_incident_id is null then
    raise exception 'Sign in to add photos.' using errcode = '42501';
  end if;
  select i.* into v_incident
  from public.incidents i
  where i.organisation_id = p_organisation_id and i.id = p_incident_id
  for update;
  if not found then
    raise exception 'You can''t add photos to this incident.' using errcode = '42501';
  end if;
  if not (
    (v_incident.reporter_worker_id is not null
      and v_incident.reporter_worker_id in (select private.my_worker_ids()))
    or private.incident_noter(p_organisation_id, v_incident.site_id)
  ) then
    raise exception 'You can''t add photos to this incident.' using errcode = '42501';
  end if;
  if v_incident.reporter_worker_id is not null
    and v_incident.reporter_worker_id in (select private.my_worker_ids()) then
    perform set_config('metalira.audit_channel', 'worker_app', true);
    -- The reporter's own path is for the photos that travel with the report (security review
    -- L4): only while they still work here, the incident is open and not shared with the client,
    -- and within 24 hours of the report. A manager who may add notes adds photos at any time.
    if not private.incident_noter(p_organisation_id, v_incident.site_id) and (
      v_incident.status <> 'open'
      or v_incident.client_visible
      or now() > v_incident.reported_at + interval '24 hours'
      or not exists (
        select 1 from public.workers w
        where w.organisation_id = p_organisation_id
          and w.id = v_incident.reporter_worker_id
          and w.status = 'active'
      )
    ) then
      raise exception 'Photos can be added to a report for 24 hours, while it is open.'
        using errcode = '42501';
    end if;
  end if;
  if p_position is null or p_position not between 1 and 4 or p_ext not in ('jpg', 'webp') then
    raise exception 'That photo doesn''t fit.' using errcode = 'MLIN8';
  end if;
  v_path := format('%s/%s/%s.%s', p_organisation_id, p_incident_id, p_position, p_ext);

  select p.* into v_existing
  from public.incident_photos p
  where p.incident_id = p_incident_id and p.position = p_position;
  if found then
    if v_existing.storage_path = v_path then
      return v_existing.id;
    end if;
    raise exception 'That photo doesn''t fit.' using errcode = 'MLIN8';
  end if;
  if v_incident.photo_count >= 4 then
    raise exception 'An incident has at most 4 photos.' using errcode = 'MLIN8';
  end if;
  -- A worker's photo needs their open agreement to the photo notice (owner, 4 Dec 2026).
  if v_incident.reporter_worker_id is not null
    and v_incident.reporter_worker_id in (select private.my_worker_ids())
    and not private.worker_has_consent(
      p_organisation_id, v_incident.reporter_worker_id, 'incident_photo'
    ) then
    raise exception 'Agree to the photo notice before adding photos.' using errcode = 'MLINA';
  end if;

  select o.metadata into v_object
  from storage.objects o
  where o.bucket_id = 'incident-photos' and o.name = v_path;
  if not found then
    raise exception 'That photo wasn''t uploaded.' using errcode = 'MLIN8';
  end if;

  insert into public.incident_photos (
    organisation_id, incident_id, position, storage_path, content_type, size_bytes, uploaded_by
  ) values (
    p_organisation_id, p_incident_id, p_position, v_path,
    case p_ext when 'jpg' then 'image/jpeg' else 'image/webp' end,
    greatest(1, least(614400, coalesce((v_object.metadata ->> 'size')::integer, 1))),
    v_uid
  )
  returning id into v_id;

  perform set_config('metalira.incident_state', 'on', true);
  update public.incidents i
  set photo_count = i.photo_count + 1
  where i.organisation_id = p_organisation_id and i.id = p_incident_id;
  perform set_config('metalira.incident_state', 'off', true);
  return v_id;
end;
$$;

revoke all on function private.attach_incident_photo(uuid, uuid, smallint, text)
  from public, anon;
grant execute on function private.attach_incident_photo(uuid, uuid, smallint, text)
  to authenticated;

create function public.attach_incident_photo(
  p_organisation_id uuid,
  p_incident_id uuid,
  p_position smallint,
  p_ext text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.attach_incident_photo(p_organisation_id, p_incident_id, p_position, p_ext)
$$;

revoke all on function public.attach_incident_photo(uuid, uuid, smallint, text)
  from public, anon;
grant execute on function public.attach_incident_photo(uuid, uuid, smallint, text)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 10. The worker app's reads (security review M1)
-- ---------------------------------------------------------------------------------------------

-- The worker app's list: the worker's own reports (title, site, kind, severity, status only)
-- and, for a crew supervisor, the reports workers sent from the app at their crew's sites in the
-- same company, with the words and the photos' ids (owner, 4 Dec 2026). Never the notes, the
-- client's summary, whether it was shared, or anything a manager logged. The last 14 days,
-- newest first, at most 30.
create function private.my_worker_incidents(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
begin
  select m.worker_id into v_worker
  from public.memberships m
  where m.user_id = (select private.session_uid())
    and m.role = 'worker'
    and m.worker_id is not null
    and m.organisation_id = p_organisation_id;
  if v_worker is null then
    raise exception 'Only a worker reads this.' using errcode = 'MLPU1';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', x.id,
        'site_id', x.site_id,
        'site_name', x.site_name,
        'occurred_at', x.occurred_at,
        'kind_name', x.kind_name,
        'severity', x.current_severity,
        'title', x.title,
        'status', x.status,
        'mine', x.mine,
        'description', case when x.crew then x.description end,
        'photos', case when x.crew then x.photos else '[]'::jsonb end
      ) order by x.occurred_at desc, x.id)
    from (
      select i.id, i.site_id, s.name as site_name, i.occurred_at, k.name as kind_name,
        i.current_severity, i.title, i.status, i.description,
        i.reporter_worker_id = v_worker as mine,
        i.id in (select private.supervisor_incident_ids()) as crew,
        coalesce((
          select jsonb_agg(jsonb_build_object('id', p.id, 'position', p.position)
            order by p.position)
          from public.incident_photos p
          where p.organisation_id = i.organisation_id and p.incident_id = i.id
        ), '[]'::jsonb) as photos
      from public.incidents i
      join public.sites s on s.organisation_id = i.organisation_id and s.id = i.site_id
      join public.incident_kinds k
        on k.organisation_id = i.organisation_id and k.id = i.current_kind_id
      where i.organisation_id = p_organisation_id
        and i.occurred_at >= now() - interval '14 days'
        and (
          i.reporter_worker_id = v_worker
          or i.id in (select private.supervisor_incident_ids())
        )
      order by i.occurred_at desc, i.id
      limit 30
    ) x
  ), '[]'::jsonb);
end;
$$;

revoke all on function private.my_worker_incidents(uuid) from public, anon;
grant execute on function private.my_worker_incidents(uuid) to authenticated;

create function public.my_worker_incidents(p_organisation_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.my_worker_incidents(p_organisation_id)
$$;

revoke all on function public.my_worker_incidents(uuid) from public, anon;
grant execute on function public.my_worker_incidents(uuid) to authenticated;

-- Whether the signed-in worker may still add a photo to their own report (the server asks before
-- it uploads anything): their report, still active, open, unshared, within 24 hours of the report
-- and under 4 photos. attach_incident_photo checks all of it again.
create function private.my_incident_photo_open(p_organisation_id uuid, p_incident_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.incidents i
    join public.memberships m
      on m.organisation_id = i.organisation_id and m.worker_id = i.reporter_worker_id
    join public.workers w on w.organisation_id = i.organisation_id and w.id = i.reporter_worker_id
    where i.organisation_id = p_organisation_id
      and i.id = p_incident_id
      and m.user_id = (select private.session_uid())
      and m.role = 'worker'
      and w.status = 'active'
      and i.status = 'open'
      and not i.client_visible
      and now() <= i.reported_at + interval '24 hours'
      and i.photo_count < 4
  )
$$;

revoke all on function private.my_incident_photo_open(uuid, uuid) from public, anon;
grant execute on function private.my_incident_photo_open(uuid, uuid) to authenticated;

create function public.my_incident_photo_open(p_organisation_id uuid, p_incident_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.my_incident_photo_open(p_organisation_id, p_incident_id)
$$;

revoke all on function public.my_incident_photo_open(uuid, uuid) from public, anon;
grant execute on function public.my_incident_photo_open(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 11. High-severity emails: their own cap (security review M2)
-- ---------------------------------------------------------------------------------------------

-- High-severity incident emails have their own per-company cap: at most 5 incidents a company in
-- any 24 hours are emailed (each to at most 5 managers); after that only the in-app banner and
-- count show. They are kept in manager_emails (kind `incident_high`, one claim per incident) but
-- never count against the shared caps that payroll, leave and worker notices depend on (30 a
-- company and 80 overall a day): private.emails_sent_24h leaves them out.
create or replace function private.emails_sent_24h(p_organisation_id uuid)
returns table (company integer, overall integer)
language sql
stable
security definer
set search_path = ''
as $$
  with sent as (
    select i.organisation_id, 1 as n
    from public.inbox_items i
    where i.emailed_at > now() - interval '24 hours'
    union all
    select e.organisation_id, e.recipients
    from public.manager_emails e
    where e.created_at > now() - interval '24 hours'
      and e.kind <> 'incident_high'
  )
  select
    coalesce(sum(n) filter (where organisation_id = p_organisation_id), 0)::integer,
    coalesce(sum(n), 0)::integer
  from sent
$$;

revoke all on function private.emails_sent_24h(uuid) from public, anon, authenticated;
grant execute on function private.emails_sent_24h(uuid) to service_role;

-- Slice 4.4's shared claim, unchanged except that it refuses the `incident_high` kind, which
-- has its own claim below and never counts against these caps.
create or replace function private.claim_manager_email(
  p_organisation_id uuid,
  p_kind text,
  p_ref_id uuid,
  p_recipients integer,
  p_org_cap integer,
  p_global_cap integer
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_sent record;
begin
  if p_org_cap is null or p_org_cap < 0 or p_global_cap is null or p_global_cap < 0 then
    raise exception 'Caps must be zero or more.' using errcode = '22023';
  end if;
  if p_recipients is null or p_recipients not between 1 and 10 then
    raise exception 'Send to 1 to 10 managers.' using errcode = '22023';
  end if;
  if p_kind = 'incident_high' then
    raise exception 'High-severity incident emails have their own claim.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('inbox_email_cap', 0));
  if exists (select 1 from public.manager_emails e where e.kind = p_kind and e.ref_id = p_ref_id) then
    return false;
  end if;
  select * into v_sent from private.emails_sent_24h(p_organisation_id);
  if v_sent.company + p_recipients > p_org_cap or v_sent.overall + p_recipients > p_global_cap then
    return false;
  end if;
  insert into public.manager_emails (organisation_id, kind, ref_id, recipients)
  values (p_organisation_id, p_kind, p_ref_id, p_recipients);
  return true;
end;
$$;

-- One claim per incident, under the caps' own lock; false when this incident was already emailed
-- or the company has had 5 incident emails in the last 24 hours. The shared claim refuses the
-- kind, so these emails only ever go through here.
create function private.claim_incident_high_email(
  p_organisation_id uuid,
  p_incident_id uuid,
  p_recipients integer
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_organisation_id is null or p_incident_id is null then
    raise exception 'Name the incident.' using errcode = '22023';
  end if;
  if p_recipients is null or p_recipients not between 1 and 5 then
    raise exception 'Send to 1 to 5 managers.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('inbox_email_cap', 0));
  if not exists (
    select 1 from public.incidents i
    where i.organisation_id = p_organisation_id and i.id = p_incident_id
  ) then
    return false;
  end if;
  if exists (
    select 1 from public.manager_emails e
    where e.kind = 'incident_high' and e.ref_id = p_incident_id
  ) then
    return false;
  end if;
  if (
    select count(*) from public.manager_emails e
    where e.organisation_id = p_organisation_id
      and e.kind = 'incident_high'
      and e.created_at > now() - interval '24 hours'
  ) >= 5 then
    return false;
  end if;
  insert into public.manager_emails (organisation_id, kind, ref_id, recipients)
  values (p_organisation_id, 'incident_high', p_incident_id, p_recipients);
  return true;
end;
$$;

revoke all on function private.claim_incident_high_email(uuid, uuid, integer)
  from public, anon, authenticated;
grant execute on function private.claim_incident_high_email(uuid, uuid, integer) to service_role;

create function public.claim_incident_high_email(
  p_organisation_id uuid,
  p_incident_id uuid,
  p_recipients integer
)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.claim_incident_high_email(p_organisation_id, p_incident_id, p_recipients)
$$;

revoke all on function public.claim_incident_high_email(uuid, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.claim_incident_high_email(uuid, uuid, integer) to service_role;
