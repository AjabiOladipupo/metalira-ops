-- Slice 5.1b: review rounds (docs/PHASE_12_WAVE_5.md "5.1b Review rounds").
--
-- A form the company builds, a self-review, the manager's review, and a sign-off the person can comment
-- on. Off for every company until an owner or an admin turns Reviews on: its own switch, apart from
-- Goals, because what a manager writes about somebody is more sensitive than a goal, and turning Goals on
-- must not turn it on. Nothing here touches pay, and nothing is scored automatically.
--
-- Who: owner, super admin and HR build forms, start rounds and read every review. A line manager reads
-- and writes their own team's. The person reads their own: the manager's part only once it is shared for
-- sign-off. Admins, Finance, ops managers (unless they line-manage), limited branch managers, Metalira
-- support and Lira: none. Nobody writes the manager's review of themselves, shares, closes, cancels or
-- corrects their own, for any writer (triggers). A signed review is never changed: a correction is a new
-- note with a reason.
--
-- The words (answers, comments, notes) are kept apart from the review's row, so the change log says who
-- saved and when without what was written.
--
-- Error codes: MLRW0 never through Lira; MLRW1 not there; MLRW2 something entered that can't be used;
-- MLRW3 the step doesn't follow, and a signed review is never changed; MLRW4 one's own; MLRW5 limits.

set local lock_timeout = '5s';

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

-- The same for a check constraint, from the definition in force, so two slices can each add a name.
create function private.add_part_to_check(p_table regclass, p_constraint text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_def text;
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into v_def
  from pg_catalog.pg_constraint c where c.conrelid = p_table and c.conname = p_constraint;
  if v_def is null or length(v_def) - length(replace(v_def, '''equipment''::text', '')) <> length('''equipment''::text') then
    raise exception '% is not as expected', p_constraint;
  end if;
  execute format('alter table %s drop constraint %I', p_table, p_constraint);
  execute format('alter table %s add constraint %I %s', p_table, p_constraint,
    replace(v_def, '''equipment''::text', '''equipment''::text, ''reviews''::text'));
end;
$$;

-- =============================================================================================
-- 1. The switch
-- =============================================================================================

alter table public.organisations add column reviews_enabled boolean not null default false;
comment on column public.organisations.reviews_enabled is
  'Slice 5.1b: Review rounds. Off until an owner or an admin turns it on (set_staff_part). Off deletes nothing.';

select private.add_part_to_check('public.organisations', 'organisations_staff_parts_used_value');
select private.add_part_to_check('public.organisations', 'organisations_modules_locked_value');
select private.add_part_to_check('private.section_tables', 'section_tables_sections_check');

do $patch$
declare
  v_set constant regprocedure := 'private.set_staff_part(uuid, text, boolean)'::regprocedure;
  v_admin constant regprocedure := 'private.platform_admin_set_module(uuid, text, boolean, text)'::regprocedure;
begin
  perform private.patch_once('private.staff_parts()'::regprocedure, $l$']$l$, $l$', 'reviews']$l$);
  perform private.patch_once('private.staff_part_on(public.organisations, text)'::regprocedure,
    $l$    when 'equipment' then p_org.equipment_enabled$l$,
    $l$    when 'equipment' then p_org.equipment_enabled
    when 'reviews' then p_org.reviews_enabled -- 5.1b$l$);
  perform private.patch_once('private.section_off_org_ids(text[])'::regprocedure,
    $l$      or (not (o.equipment_enabled and o.people_enabled) and 'equipment' = any (p_sections))$l$,
    $l$      or (not (o.equipment_enabled and o.people_enabled) and 'equipment' = any (p_sections))
      or (not (o.reviews_enabled and o.people_enabled) and 'reviews' = any (p_sections)) /* 5.1b */$l$);
  perform private.patch_once('private.areas_off_message(uuid, text[])'::regprocedure,
    $l$when 'equipment' then 'Equipment is' $l$,
    $l$when 'reviews' then 'Review rounds are' when 'equipment' then 'Equipment is' $l$);
  perform private.patch_once('private.areas_off_message(uuid, text[])'::regprocedure,
    $l$when 'equipment' then 'it' $l$,
    $l$when 'reviews' then 'them' when 'equipment' then 'it' $l$);
  perform private.patch_once(v_set,
    $l$when 'checklists' then v_org.checklists_enabled $l$,
    $l$when 'reviews' then v_org.reviews_enabled when 'checklists' then v_org.checklists_enabled $l$);
  perform private.patch_once(v_set,
    $l$      staff_parts_used = case$l$,
    $l$      reviews_enabled = case when p_part = 'reviews' then p_enabled else o.reviews_enabled end, -- 5.1b
      staff_parts_used = case$l$);
  perform private.patch_once(v_admin,
    $l$when 'documents' then v_org.documents_enabled $l$,
    $l$when 'reviews' then v_org.reviews_enabled when 'documents' then v_org.documents_enabled $l$);
  perform private.patch_once(v_admin,
    $l$      equipment_enabled = o.equipment_enabled and not (p_module = 'equipment' and not p_enabled),$l$,
    $l$      equipment_enabled = o.equipment_enabled and not (p_module = 'equipment' and not p_enabled),
      reviews_enabled = o.reviews_enabled and not (p_module = 'reviews' and not p_enabled), -- 5.1b$l$);
  perform private.patch_once('private.platform_admin_customer(uuid)'::regprocedure,
    $l$'equipment', v_org.equipment_enabled$l$,
    $l$'equipment', v_org.equipment_enabled, 'reviews', v_org.reviews_enabled$l$);
end;
$patch$;

-- =============================================================================================
-- 2. Tables
-- =============================================================================================

-- A question's words, a heading or a label: one line, no phone, account or ID numbers.
create function private.review_line_ok(p_text text, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text is not null and p_text = btrim(p_text) and char_length(p_text) between 1 and p_max
    and p_text !~ '[\x01-\x1f\x7f-\x9f<>]' and not private.has_personal_number(p_text)
$$;

-- A longer answer: new lines allowed.
create function private.review_text_ok(p_text text, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text = btrim(p_text) and char_length(p_text) between 1 and p_max
    and p_text !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]' and not private.has_personal_number(p_text)
$$;

create table public.review_forms (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null constraint review_forms_name_text check (private.review_line_ok(name, 100)),
  -- [{"id": "q1", "text": "...", "scored": true}]
  questions jsonb not null
    constraint review_forms_questions check (
      jsonb_typeof(questions) = 'array' and jsonb_array_length(questions) between 1 and 20
    ),
  -- The company's own name for its scale and its steps, lowest first. Empty: no scores.
  scale_name text
    constraint review_forms_scale_name check (scale_name is null or private.review_line_ok(scale_name, 60)),
  scale text[] not null default '{}'
    constraint review_forms_scale check (cardinality(scale) = 0 or cardinality(scale) between 2 and 7),
  archived boolean not null default false,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint review_forms_organisation_id_id_key unique (organisation_id, id)
);
create index review_forms_org_idx on public.review_forms (organisation_id, archived, name);
comment on table public.review_forms is
  'Slice 5.1b: the review forms a company builds. A round keeps its own copy, so changing a form changes no round.';

create table public.review_rounds (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  form_id uuid not null,
  name text not null constraint review_rounds_name_text check (private.review_line_ok(name, 100)),
  questions jsonb not null,
  scale_name text,
  scale text[] not null default '{}',
  self_due_on date not null,
  due_on date not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint review_rounds_organisation_id_id_key unique (organisation_id, id),
  constraint review_rounds_form_fkey foreign key (organisation_id, form_id)
    references public.review_forms (organisation_id, id),
  constraint review_rounds_dates check (self_due_on <= due_on)
);
create index review_rounds_org_idx on public.review_rounds (organisation_id, created_at desc);
comment on table public.review_rounds is
  'Slice 5.1b: one review round, with its own copy of the form. Never deleted.';

create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  round_id uuid not null,
  worker_id uuid not null,
  status text not null default 'open'
    constraint reviews_status_value check (status in ('open', 'shared', 'signed', 'cancelled')),
  self_saved_at timestamptz,
  self_submitted_at timestamptz,
  manager_saved_at timestamptz,
  manager_saved_by uuid,
  shared_at timestamptz,
  shared_by uuid,
  signed_at timestamptz,
  -- True when the company closed it because the person couldn't or wouldn't sign.
  closed_without_signature boolean not null default false,
  signed_by uuid,
  cancelled_at timestamptz,
  cancelled_by uuid,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint reviews_organisation_id_id_worker_key unique (organisation_id, id, worker_id),
  constraint reviews_round_fkey foreign key (organisation_id, round_id)
    references public.review_rounds (organisation_id, id),
  constraint reviews_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint reviews_state check (
    (status not in ('shared', 'signed') or (shared_at is not null and shared_by is not null))
    and (status <> 'signed' or (signed_at is not null and signed_by is not null))
    and (status <> 'cancelled' or (cancelled_at is not null and cancelled_by is not null))
  )
);
create unique index reviews_one_each on public.reviews (round_id, worker_id) where status <> 'cancelled';
create index reviews_round_idx on public.reviews (organisation_id, round_id, status);
create index reviews_worker_idx on public.reviews (organisation_id, worker_id);
comment on table public.reviews is
  'Slice 5.1b: one person''s review in a round: where it has got to, never what was written. A signed or cancelled one never changes.';

create table public.review_words (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  review_id uuid not null,
  worker_id uuid not null,
  kind text not null constraint review_words_kind check (kind in ('self', 'manager', 'comment')),
  -- {"q1": {"words": "...", "score": 2}}
  answers jsonb not null default '{}',
  summary text constraint review_words_summary check (private.review_text_ok(summary, 2000)),
  saved_by uuid not null,
  saved_at timestamptz not null default clock_timestamp(),
  constraint review_words_one unique (review_id, kind),
  constraint review_words_review_fkey foreign key (organisation_id, review_id, worker_id)
    references public.reviews (organisation_id, id, worker_id),
  -- The export finds a person's rows by the key to workers.
  constraint review_words_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id)
);
create index review_words_worker_idx on public.review_words (organisation_id, worker_id);
comment on table public.review_words is
  'Slice 5.1b: the self-review, the manager''s review and the person''s comment. Frozen once submitted, shared or signed. Not in the change log.';

create table public.review_notes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  review_id uuid not null,
  worker_id uuid not null,
  kind text not null constraint review_notes_kind check (kind in ('correction', 'closed', 'cancelled')),
  note text constraint review_notes_note check (private.review_text_ok(note, 1000)),
  reason text not null constraint review_notes_reason check (private.review_line_ok(reason, 500)),
  written_by uuid not null,
  written_at timestamptz not null default clock_timestamp(),
  constraint review_notes_correction check (kind <> 'correction' or note is not null),
  constraint review_notes_review_fkey foreign key (organisation_id, review_id, worker_id)
    references public.reviews (organisation_id, id, worker_id),
  -- The export finds a person's rows by the key to workers.
  constraint review_notes_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id)
);
create index review_notes_review_idx on public.review_notes (review_id, written_at);
create index review_notes_worker_idx on public.review_notes (organisation_id, worker_id);
comment on table public.review_notes is
  'Slice 5.1b: corrections to a signed review, and why one was closed or cancelled. Insert-only.';

-- Whoever writes: the status only moves forward, whose review it is never changes, a signed or
-- cancelled one never changes, and nobody is recorded as doing the company's part of their own.
create function private.reviews_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Reviews are never deleted. Cancel it with a reason instead.' using errcode = 'MLRW3';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'open' or new.manager_saved_at is not null or new.shared_at is not null then
      raise exception 'A review starts open and empty.' using errcode = 'MLRW3';
    end if;
    return new;
  end if;
  if old.status = 'signed' then
    raise exception 'A signed review is never changed. Add a note with a reason.' using errcode = 'MLRW3';
  end if;
  if old.status = 'cancelled' then
    raise exception 'This review was cancelled.' using errcode = 'MLRW3';
  end if;
  if (new.id, new.organisation_id, new.round_id, new.worker_id, new.created_by, new.created_at)
    is distinct from
    (old.id, old.organisation_id, old.round_id, old.worker_id, old.created_by, old.created_at) then
    raise exception 'That can''t change.' using errcode = 'MLRW3';
  end if;
  -- Once shared, what the person was asked to sign stays as it is.
  if old.status = 'shared' and (new.status not in ('signed', 'cancelled')
    or (new.self_saved_at, new.self_submitted_at, new.manager_saved_at, new.manager_saved_by,
        new.shared_at, new.shared_by)
      is distinct from
      (old.self_saved_at, old.self_submitted_at, old.manager_saved_at, old.manager_saved_by,
        old.shared_at, old.shared_by)) then
    raise exception 'This has been shared for sign-off and can''t change.' using errcode = 'MLRW3';
  end if;
  if old.status = 'open' and new.status = 'signed' then
    raise exception 'A review is shared before it is signed.' using errcode = 'MLRW3';
  end if;
  if (new.manager_saved_at is distinct from old.manager_saved_at
      and new.worker_id in (select private.identity_worker_ids_for(new.manager_saved_by)))
    or (new.status = 'shared' and old.status = 'open'
      and new.worker_id in (select private.identity_worker_ids_for(new.shared_by)))
    or (new.status = 'cancelled'
      and new.worker_id in (select private.identity_worker_ids_for(new.cancelled_by)))
    or (new.status = 'signed' and new.closed_without_signature
      and new.worker_id in (select private.identity_worker_ids_for(new.signed_by))) then
    raise exception 'Somebody else does that for your own review.' using errcode = 'MLRW4';
  end if;
  -- A signature is the person's own.
  if new.status = 'signed' and not new.closed_without_signature
    and new.worker_id not in (select private.identity_worker_ids_for(new.signed_by)) then
    raise exception 'Only the person signs their review.' using errcode = 'MLRW4';
  end if;
  return new;
end;
$$;

create function private.review_words_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_review public.reviews;
  v_own boolean;
begin
  if tg_op = 'DELETE' then
    raise exception 'What was written in a review is never deleted.' using errcode = 'MLRW3';
  end if;
  if tg_op = 'UPDATE' and (new.id, new.organisation_id, new.review_id, new.worker_id, new.kind)
    is distinct from (old.id, old.organisation_id, old.review_id, old.worker_id, old.kind) then
    raise exception 'That can''t change.' using errcode = 'MLRW3';
  end if;
  select r.* into v_review from public.reviews r where r.id = new.review_id for share;
  if not coalesce(case new.kind
      when 'self' then v_review.status = 'open' and v_review.self_submitted_at is null
      when 'manager' then v_review.status = 'open'
      else v_review.status = 'shared' end, false) then
    raise exception 'This part of the review can''t change now.' using errcode = 'MLRW3';
  end if;
  v_own := new.worker_id in (select private.identity_worker_ids_for(new.saved_by));
  if v_own <> (new.kind <> 'manager') then
    raise exception 'That part of a review is somebody else''s to write.' using errcode = 'MLRW4';
  end if;
  return new;
end;
$$;

create function private.review_notes_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if tg_op <> 'INSERT' then
    raise exception 'Notes are never changed or deleted.' using errcode = 'MLRW3';
  end if;
  select r.status into v_status from public.reviews r where r.id = new.review_id for share;
  if v_status is distinct from (case new.kind when 'cancelled' then 'cancelled' else 'signed' end) then
    raise exception 'A note goes on a signed review.' using errcode = 'MLRW3';
  end if;
  if new.worker_id in (select private.identity_worker_ids_for(new.written_by)) then
    raise exception 'Somebody else does that for your own review.' using errcode = 'MLRW4';
  end if;
  return new;
end;
$$;

create function private.review_rounds_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'A round is never changed or deleted.' using errcode = 'MLRW3';
end;
$$;

create trigger review_rounds_guard before update on public.review_rounds
  for each row execute function private.review_rounds_guard();
create trigger review_rounds_guard_delete before delete on public.review_rounds
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.review_rounds_guard();
create trigger reviews_guard before insert or update on public.reviews
  for each row execute function private.reviews_guard();
create trigger reviews_guard_delete before delete on public.reviews
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.reviews_guard();
create trigger review_words_guard before insert or update on public.review_words
  for each row execute function private.review_words_guard();
create trigger review_words_guard_delete before delete on public.review_words
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.review_words_guard();
create trigger review_notes_guard before insert or update on public.review_notes
  for each row execute function private.review_notes_guard();
create trigger review_notes_guard_delete before delete on public.review_notes
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.review_notes_guard();
create trigger review_forms_set_updated_at before update on public.review_forms
  for each row execute function private.set_updated_at();
create trigger reviews_set_updated_at before update on public.reviews
  for each row execute function private.set_updated_at();
create trigger review_forms_audit after insert or update on public.review_forms
  for each row execute function private.audit_row_change();
create trigger review_rounds_audit after insert on public.review_rounds
  for each row execute function private.audit_row_change();
create trigger reviews_audit after insert or update on public.reviews
  for each row execute function private.audit_row_change();
-- Corrections and reasons are logged like any reason; what was written in a review never is.
create trigger review_notes_audit after insert on public.review_notes
  for each row execute function private.audit_row_change();

alter table public.review_rounds enable always trigger review_rounds_guard;
alter table public.reviews enable always trigger reviews_guard;
alter table public.review_words enable always trigger review_words_guard;
alter table public.review_notes enable always trigger review_notes_guard;

-- =============================================================================================
-- 3. Parts, areas and who reads the tables
-- =============================================================================================

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('review_forms', '{people}', '{people}', null, false),
  ('review_rounds', '{people}', '{people}', null, false),
  -- The person's own self-review and signature go in whatever their role shows.
  ('reviews', '{people}', '{people}', 'worker_id', true),
  ('review_words', '{people}', '{people}', 'worker_id', true),
  ('review_notes', '{people}', '{people}', 'worker_id', false);
insert into private.section_tables (table_name, sections) values
  ('review_forms', '{reviews}'), ('review_rounds', '{reviews}'), ('reviews', '{reviews}'),
  ('review_words', '{reviews}'), ('review_notes', '{reviews}');

do $guards$
declare
  t text;
begin
  foreach t in array array['review_forms', 'review_rounds', 'reviews', 'review_words', 'review_notes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to authenticated, service_role', t);
    execute format('create trigger %I after insert on public.%I referencing new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_ins', t);
    execute format('create trigger %I after update on public.%I referencing old table as old_rows new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_upd', t);
    execute format('create trigger %I after delete on public.%I referencing old table as old_rows
      for each statement when (not private.deleting_company()) execute function private.area_write_guard()',
      t || '_area_del', t);
    execute format('create trigger %I before insert on public.%I
      for each row execute function private.section_new_row_guard(''reviews'')', t || '_section_new', t);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
    execute (
      select string_agg(format('alter table public.%I enable always trigger %I;', t, g), ' ')
      from unnest(array[t || '_area_ins', t || '_area_upd', t || '_area_del', t || '_section_new', t || '_no_truncate']) g
    );
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.section_off_org_ids(array[''reviews''])))', t || '_section', t);
  end loop;
  foreach t in array array['reviews', 'review_words', 'review_notes'] loop
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_area_org_ids(array[''people'']))
      or worker_id in (select private.my_self_worker_ids()))', t || '_area', t);
  end loop;
  -- With People hidden: no form, and only the rounds that hold one's own review.
  create policy review_forms_area on public.review_forms as restrictive for select to authenticated using (
    organisation_id not in (select private.hidden_area_org_ids(array['people'])));
  create policy review_rounds_area on public.review_rounds as restrictive for select to authenticated using (
    organisation_id not in (select private.hidden_area_org_ids(array['people']))
    or id in (select r.round_id from public.reviews r
      where r.worker_id in (select private.my_self_worker_ids())));
end;
$guards$;

create policy review_forms_select on public.review_forms for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'hr']))
);
-- A round: the keepers, and whoever can read a review in it.
create policy review_rounds_select on public.review_rounds for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'hr']))
  or id in (select r.round_id from public.reviews r)
);
-- The company's side never includes one's own review, so a manager or HR reads theirs as the person.
create policy reviews_select on public.reviews for select to authenticated using (
  worker_id in (select private.my_self_worker_ids())
  or ((organisation_id in (select private.role_org_ids(array['owner', 'hr']))
      or worker_id in (select private.my_reportee_ids()))
    and worker_id not in (select private.my_identity_worker_ids()))
);
create policy review_words_select on public.review_words for select to authenticated using (
  (worker_id in (select private.my_self_worker_ids())
    and (kind <> 'manager' or review_id in (select r.id from public.reviews r where r.shared_at is not null)))
  or ((organisation_id in (select private.role_org_ids(array['owner', 'hr']))
      or worker_id in (select private.my_reportee_ids()))
    and worker_id not in (select private.my_identity_worker_ids())
    -- A self-review is the person's draft until they send it.
    and (kind <> 'self' or review_id in (select r.id from public.reviews r where r.self_submitted_at is not null)))
);
create policy review_notes_select on public.review_notes for select to authenticated using (
  worker_id in (select private.my_self_worker_ids())
  or ((organisation_id in (select private.role_org_ids(array['owner', 'hr']))
      or worker_id in (select private.my_reportee_ids()))
    and worker_id not in (select private.my_identity_worker_ids()))
);

-- A notice says a review exists, so it and its change-history row are for the person, the owner and HR.
create policy inbox_items_reviews on public.inbox_items as restrictive for select to authenticated using (
  kind <> 'review'
  or worker_id in (select private.my_worker_ids())
  or worker_id in (select private.my_self_worker_ids())
  or (organisation_id in (select private.role_org_ids(array['owner', 'hr']))
    and organisation_id not in (select private.hidden_area_org_ids(array['people'])))
);
create policy audit_log_review_notices on public.audit_log as restrictive for select to authenticated using (
  entity <> 'inbox_items'
  or coalesce(after ->> 'kind', before ->> 'kind', '') <> 'review'
  or (organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'hr']))
    and organisation_id not in (select private.hidden_area_org_ids(array['people'])))
);

-- =============================================================================================
-- 4. Writing, as the person (definers behind invoker wrappers)
-- =============================================================================================

create function private.reviews_not_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Reviews are written on screen, not through Lira.' using errcode = 'MLRW0';
  end if;
end;
$$;

-- 'all' (owner, super admin, HR) or 'team' (a line manager), with the part on and People shown.
create function private.review_scope(p_organisation_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_scope text;
begin
  perform private.reviews_not_lira();
  if private.session_uid() is not null and p_organisation_id is not null then
    v_scope := case
      when private.has_role(p_organisation_id, array['owner', 'hr']) then 'all'
      when private.is_line_manager_in(p_organisation_id) then 'team' end;
  end if;
  if v_scope is null then
    raise exception 'Your role can''t do this with reviews.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'reviews');
  perform private.assert_area_visible(p_organisation_id, 'people');
  return v_scope;
end;
$$;

create function private.review_keeper(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.review_scope(p_organisation_id) <> 'all' then
    raise exception 'Only an owner or HR does this.' using errcode = '42501';
  end if;
end;
$$;

-- Somebody else's review, locked, for the company's side. Another team's reads as not there.
create function private.review_of_someone(p_organisation_id uuid, p_review_id uuid)
returns public.reviews
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_scope text := private.review_scope(p_organisation_id);
  v_row public.reviews;
begin
  select r.* into v_row from public.reviews r
  where r.organisation_id = p_organisation_id and r.id = p_review_id for update;
  if v_row.id is null or (v_scope <> 'all' and v_row.worker_id not in (select private.my_reportee_ids())) then
    raise exception 'That review wasn''t found.' using errcode = 'MLRW1';
  end if;
  if v_row.worker_id in (select private.my_identity_worker_ids()) then
    raise exception 'Somebody else does that for your own review.' using errcode = 'MLRW4';
  end if;
  return v_row;
end;
$$;

-- One's own review, locked.
create function private.review_of_mine(p_organisation_id uuid, p_review_id uuid)
returns public.reviews
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_row public.reviews;
begin
  perform private.reviews_not_lira();
  -- MLCN1 when the login isn't the employee's own, MLCN2 when they have left.
  v_worker := private.my_worker_in(p_organisation_id);
  perform private.assert_section_on(p_organisation_id, 'reviews');
  select r.* into v_row from public.reviews r
  where r.organisation_id = p_organisation_id and r.id = p_review_id and r.worker_id = v_worker for update;
  if v_row.id is null then
    raise exception 'That review wasn''t found.' using errcode = 'MLRW1';
  end if;
  return v_row;
end;
$$;

-- The answers as kept: only the form's questions, words trimmed, a score only where the question takes
-- one and only on the round's scale. p_complete: every question has words or a score.
create function private.review_answers(
  p_questions jsonb, p_scale text[], p_answers jsonb, p_complete boolean
)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_out jsonb := '{}';
  q jsonb;
  a jsonb;
  v_words text;
  v_score integer;
begin
  if p_answers is null or jsonb_typeof(p_answers) <> 'object' then
    raise exception 'Fill in the review.' using errcode = 'MLRW2';
  end if;
  if exists (select 1 from jsonb_object_keys(p_answers) k
      where k not in (select x ->> 'id' from jsonb_array_elements(p_questions) x)) then
    raise exception 'The form has changed. Reload the page.' using errcode = 'MLRW2';
  end if;
  for q in select * from jsonb_array_elements(p_questions) loop
    a := p_answers -> (q ->> 'id');
    v_words := nullif(btrim(replace(coalesce(a ->> 'words', ''), chr(13), '')), '');
    if v_words is not null and not private.review_text_ok(v_words, 2000) then
      raise exception 'Keep each answer to 2,000 characters, with no phone, account or ID numbers.'
        using errcode = 'MLRW2';
    end if;
    v_score := null;
    if nullif(a ->> 'score', '') is not null then
      if not (q ->> 'scored')::boolean or (a ->> 'score') !~ '^[1-7]$'
        or (a ->> 'score')::integer > cardinality(p_scale) then
        raise exception 'Choose a score from the list.' using errcode = 'MLRW2';
      end if;
      v_score := (a ->> 'score')::integer;
    end if;
    if v_words is null and v_score is null then
      if p_complete then
        raise exception 'Answer every question before sending.' using errcode = 'MLRW2';
      end if;
      continue;
    end if;
    v_out := v_out || jsonb_build_object(q ->> 'id',
      jsonb_strip_nulls(jsonb_build_object('words', v_words, 'score', v_score)));
  end loop;
  return v_out;
end;
$$;

create function private.review_tell(p_organisation_id uuid, p_worker_ids uuid[], p_title text, p_body text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.inbox_items (organisation_id, worker_id, kind, title, body, link_path)
  select p_organisation_id, w, 'review', p_title, p_body, '/m/me/reviews' from unnest(p_worker_ids) w
$$;

create function private.save_review_form(
  p_organisation_id uuid, p_form_id uuid, p_name text, p_questions jsonb, p_scale_name text, p_scale text[]
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_scale text[] := coalesce((select array_agg(btrim(x) order by n)
    from unnest(p_scale) with ordinality s(x, n) where btrim(x) <> ''), '{}');
  v_name text := btrim(p_name);
  v_scale_name text;
  v_questions jsonb := '[]';
  v_id uuid := p_form_id;
  q jsonb;
  v_text text;
begin
  perform private.review_keeper(p_organisation_id);
  if not coalesce(private.review_line_ok(v_name, 100), false) then
    raise exception 'Give the form a name of up to 100 characters.' using errcode = 'MLRW2';
  end if;
  if cardinality(v_scale) = 1 or cardinality(v_scale) > 7
    or exists (select 1 from unnest(v_scale) x where not private.review_line_ok(x, 40))
    or (select count(distinct lower(x)) from unnest(v_scale) x) <> cardinality(v_scale) then
    raise exception 'A scale has 2 to 7 different steps of up to 40 characters each. Leave it empty for no scores.'
      using errcode = 'MLRW2';
  end if;
  if cardinality(v_scale) > 0 then
    v_scale_name := nullif(btrim(p_scale_name), '');
    if not coalesce(private.review_line_ok(v_scale_name, 60), false) then
      raise exception 'Name the scale.' using errcode = 'MLRW2';
    end if;
  end if;
  if p_questions is null or jsonb_typeof(p_questions) <> 'array'
    or jsonb_array_length(p_questions) not between 1 and 20 then
    raise exception 'A form has 1 to 20 questions.' using errcode = 'MLRW2';
  end if;
  for q in select * from jsonb_array_elements(p_questions) loop
    v_text := btrim(q ->> 'text');
    if not coalesce(private.review_line_ok(v_text, 300), false) then
      raise exception 'Each question is up to 300 characters, with no phone or ID numbers.'
        using errcode = 'MLRW2';
    end if;
    v_questions := v_questions || jsonb_build_array(jsonb_build_object(
      'id', 'q' || (jsonb_array_length(v_questions) + 1),
      'text', v_text,
      'scored', cardinality(v_scale) > 0 and coalesce((q ->> 'scored')::boolean, false)));
  end loop;
  perform pg_advisory_xact_lock(hashtextextended('review-forms:' || p_organisation_id::text, 0));
  if v_id is null then
    if (select count(*) from public.review_forms f
        where f.organisation_id = p_organisation_id and not f.archived) >= 50 then
      raise exception 'A company has at most 50 review forms. Archive one first.' using errcode = 'MLRW5';
    end if;
    insert into public.review_forms (organisation_id, name, questions, scale_name, scale, created_by)
    values (p_organisation_id, v_name, v_questions, v_scale_name, v_scale, private.session_uid())
    returning id into v_id;
  else
    update public.review_forms f
    set name = v_name, questions = v_questions, scale_name = v_scale_name, scale = v_scale
    where f.organisation_id = p_organisation_id and f.id = v_id and not f.archived;
    if not found then
      raise exception 'That form wasn''t found.' using errcode = 'MLRW1';
    end if;
  end if;
  return v_id;
end;
$$;

create function private.archive_review_form(p_organisation_id uuid, p_form_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.review_keeper(p_organisation_id);
  update public.review_forms f set archived = true
  where f.organisation_id = p_organisation_id and f.id = p_form_id and not f.archived;
  if not found then
    raise exception 'That form wasn''t found.' using errcode = 'MLRW1';
  end if;
end;
$$;

-- Adds reviews to a round for chosen people, everyone or a saved group. Whoever has left or already has
-- one is counted, not refused.
create function private.review_add(
  p_round public.review_rounds, p_audience text, p_worker_ids uuid[], p_group_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
  v_added uuid[];
begin
  if p_audience = 'people' then
    v_ids := array(select distinct u from unnest(p_worker_ids) u where u is not null);
  elsif p_audience = 'everyone' then
    v_ids := array(select w.id from public.workers w
      where w.organisation_id = p_round.organisation_id and w.status <> 'ended');
  elsif p_audience = 'group' then
    if not exists (select 1 from public.people_groups g
        where g.organisation_id = p_round.organisation_id and g.id = p_group_id) then
      raise exception 'That group wasn''t found.' using errcode = 'MLRW1';
    end if;
    v_ids := array(select private.group_worker_ids(p_round.organisation_id, p_group_id));
  else
    raise exception 'Choose who.' using errcode = 'MLRW2';
  end if;
  if coalesce(cardinality(v_ids), 0) = 0 then
    raise exception 'Choose at least one person.' using errcode = 'MLRW2';
  end if;
  if cardinality(v_ids) > 2000 then
    raise exception 'Add at most 2,000 people at a time. Choose a group.' using errcode = 'MLRW5';
  end if;
  with added as (
    insert into public.reviews (organisation_id, round_id, worker_id, created_by)
    select p_round.organisation_id, p_round.id, w.id, private.session_uid()
    from public.workers w
    where w.organisation_id = p_round.organisation_id and w.id = any (v_ids) and w.status <> 'ended'
    order by w.id
    on conflict (round_id, worker_id) where status <> 'cancelled' do nothing
    returning worker_id
  )
  select coalesce(array_agg(worker_id), '{}') into v_added from added;
  perform private.review_tell(p_round.organisation_id, v_added, 'A review for you',
    p_round.name || '. Write your part by ' || to_char(p_round.self_due_on, 'FMDD Mon YYYY') || '.');
  return jsonb_build_object('roundId', p_round.id, 'added', cardinality(v_added),
    'skipped', cardinality(v_ids) - cardinality(v_added));
end;
$$;

create function private.start_review_round(
  p_organisation_id uuid, p_form_id uuid, p_name text, p_self_due_on date, p_due_on date,
  p_audience text, p_worker_ids uuid[], p_group_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_form public.review_forms;
  v_round public.review_rounds;
  v_today date;
begin
  perform private.review_keeper(p_organisation_id);
  v_today := private.org_today(p_organisation_id);
  select f.* into v_form from public.review_forms f
  where f.organisation_id = p_organisation_id and f.id = p_form_id and not f.archived;
  if v_form.id is null then
    raise exception 'Choose a form.' using errcode = 'MLRW1';
  end if;
  if not coalesce(private.review_line_ok(btrim(p_name), 100), false) then
    raise exception 'Give the round a name of up to 100 characters.' using errcode = 'MLRW2';
  end if;
  if p_self_due_on is null or p_due_on is null or p_self_due_on < v_today or p_due_on < p_self_due_on
    or p_due_on > v_today + 400 then
    raise exception 'Choose dates from today, within a year, the self-review date first.'
      using errcode = 'MLRW2';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('review-rounds:' || p_organisation_id::text, 0));
  if (select count(*) from public.review_rounds r
      where r.organisation_id = p_organisation_id and r.created_at > now() - interval '1 day') >= 20 then
    raise exception 'A company starts at most 20 rounds a day.' using errcode = 'MLRW5';
  end if;
  insert into public.review_rounds (organisation_id, form_id, name, questions, scale_name, scale,
    self_due_on, due_on, created_by)
  values (p_organisation_id, v_form.id, btrim(p_name), v_form.questions, v_form.scale_name, v_form.scale,
    p_self_due_on, p_due_on, private.session_uid())
  returning * into v_round;
  return private.review_add(v_round, p_audience, p_worker_ids, p_group_id);
end;
$$;

create function private.add_review_people(
  p_organisation_id uuid, p_round_id uuid, p_audience text, p_worker_ids uuid[], p_group_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_round public.review_rounds;
begin
  perform private.review_keeper(p_organisation_id);
  select r.* into v_round from public.review_rounds r
  where r.organisation_id = p_organisation_id and r.id = p_round_id;
  if v_round.id is null then
    raise exception 'That round wasn''t found.' using errcode = 'MLRW1';
  end if;
  return private.review_add(v_round, p_audience, p_worker_ids, p_group_id);
end;
$$;

create function private.save_self_review(
  p_organisation_id uuid, p_review_id uuid, p_answers jsonb, p_submit boolean
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.reviews := private.review_of_mine(p_organisation_id, p_review_id);
  v_round public.review_rounds;
  v_answers jsonb;
begin
  if v_row.status <> 'open' or v_row.self_submitted_at is not null then
    raise exception 'Your self-review can''t change now. Reload the page.' using errcode = 'MLRW3';
  end if;
  select r.* into v_round from public.review_rounds r where r.id = v_row.round_id;
  v_answers := private.review_answers(v_round.questions, v_round.scale, p_answers, coalesce(p_submit, false));
  insert into public.review_words (organisation_id, review_id, worker_id, kind, answers, saved_by)
  values (p_organisation_id, v_row.id, v_row.worker_id, 'self', v_answers, private.session_uid())
  on conflict (review_id, kind) do update
    set answers = excluded.answers, saved_by = excluded.saved_by, saved_at = clock_timestamp();
  update public.reviews r
  set self_saved_at = clock_timestamp(),
      self_submitted_at = case when p_submit then clock_timestamp() end
  where r.id = v_row.id;
end;
$$;

-- The manager's review, saved as a draft or saved and shared for sign-off. p_seen is when the draft on
-- the screen was saved, so nobody writes over a colleague's unseen.
create function private.save_manager_review(
  p_organisation_id uuid, p_review_id uuid, p_answers jsonb, p_summary text, p_share boolean,
  p_seen timestamptz
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.reviews := private.review_of_someone(p_organisation_id, p_review_id);
  v_round public.review_rounds;
  v_answers jsonb;
  v_summary text := nullif(btrim(replace(coalesce(p_summary, ''), chr(13), '')), '');
begin
  if v_row.status <> 'open' or v_row.manager_saved_at is distinct from p_seen then
    raise exception 'This has moved on. Reload the page.' using errcode = 'MLRW3';
  end if;
  if v_summary is not null and not private.review_text_ok(v_summary, 2000) then
    raise exception 'Keep the summary to 2,000 characters, with no phone, account or ID numbers.'
      using errcode = 'MLRW2';
  end if;
  select r.* into v_round from public.review_rounds r where r.id = v_row.round_id;
  v_answers := private.review_answers(v_round.questions, v_round.scale, p_answers, coalesce(p_share, false));
  insert into public.review_words (organisation_id, review_id, worker_id, kind, answers, summary, saved_by)
  values (p_organisation_id, v_row.id, v_row.worker_id, 'manager', v_answers, v_summary, private.session_uid())
  on conflict (review_id, kind) do update set answers = excluded.answers, summary = excluded.summary,
    saved_by = excluded.saved_by, saved_at = clock_timestamp();
  update public.reviews r
  set manager_saved_at = clock_timestamp(), manager_saved_by = private.session_uid(),
      status = case when p_share then 'shared' else r.status end,
      shared_at = case when p_share then clock_timestamp() end,
      shared_by = case when p_share then private.session_uid() end
  where r.id = v_row.id;
  if p_share then
    perform private.review_tell(p_organisation_id, array[v_row.worker_id], 'Your review is ready to sign',
      v_round.name || '. Read it, add a comment if you like, and sign it.');
  end if;
end;
$$;

create function private.sign_review(p_organisation_id uuid, p_review_id uuid, p_comment text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.reviews := private.review_of_mine(p_organisation_id, p_review_id);
  v_comment text := nullif(btrim(replace(coalesce(p_comment, ''), chr(13), '')), '');
begin
  if v_row.status <> 'shared' then
    raise exception 'This review isn''t waiting for you to sign. Reload the page.' using errcode = 'MLRW3';
  end if;
  if v_comment is not null then
    if not private.review_text_ok(v_comment, 2000) then
      raise exception 'Keep your comment to 2,000 characters, with no phone, account or ID numbers.'
        using errcode = 'MLRW2';
    end if;
    insert into public.review_words (organisation_id, review_id, worker_id, kind, summary, saved_by)
    values (p_organisation_id, v_row.id, v_row.worker_id, 'comment', v_comment, private.session_uid());
  end if;
  update public.reviews r
  set status = 'signed', signed_at = clock_timestamp(), signed_by = private.session_uid()
  where r.id = v_row.id;
end;
$$;

-- What an owner or HR does to end somebody else's review: close it unsigned (the person can't or won't
-- sign), cancel it, or add a correcting note to a signed one (a line manager may add a note too).
create function private.review_note(
  p_organisation_id uuid, p_review_id uuid, p_step text, p_note text, p_reason text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.reviews;
  v_note text := nullif(btrim(replace(coalesce(p_note, ''), chr(13), '')), '');
  v_reason text := nullif(btrim(p_reason), '');
begin
  if p_step is distinct from 'correction' then
    perform private.review_keeper(p_organisation_id);
  end if;
  v_row := private.review_of_someone(p_organisation_id, p_review_id);
  if not coalesce(case p_step
      when 'correction' then v_row.status = 'signed'
      when 'closed' then v_row.status = 'shared'
      when 'cancelled' then v_row.status in ('open', 'shared') end, false) then
    raise exception 'This has moved on. Reload the page.' using errcode = 'MLRW3';
  end if;
  if not coalesce(private.review_line_ok(v_reason, 500), false) then
    raise exception 'Say why, in up to 500 characters, with no phone or ID numbers.' using errcode = 'MLRW2';
  end if;
  if p_step = 'correction' then
    if not coalesce(private.review_text_ok(v_note, 1000), false) then
      raise exception 'Write the note, in up to 1,000 characters, with no phone or ID numbers.'
        using errcode = 'MLRW2';
    end if;
    if (select count(*) from public.review_notes n where n.review_id = v_row.id) >= 20 then
      raise exception 'A review takes at most 20 notes.' using errcode = 'MLRW5';
    end if;
  else
    v_note := null;
    update public.reviews r
    set status = case p_step when 'closed' then 'signed' else 'cancelled' end,
        closed_without_signature = p_step = 'closed',
        signed_at = case when p_step = 'closed' then clock_timestamp() end,
        signed_by = case when p_step = 'closed' then private.session_uid() end,
        cancelled_at = case when p_step = 'cancelled' then clock_timestamp() end,
        cancelled_by = case when p_step = 'cancelled' then private.session_uid() end
    where r.id = v_row.id;
  end if;
  insert into public.review_notes (organisation_id, review_id, worker_id, kind, note, reason, written_by)
  values (p_organisation_id, v_row.id, v_row.worker_id, p_step, v_note, v_reason, private.session_uid());
  perform private.review_tell(p_organisation_id, array[v_row.worker_id],
    case p_step when 'correction' then 'A note was added to your review'
      when 'closed' then 'Your review was closed' else 'Your review was cancelled' end,
    'Open it to see why.');
end;
$$;

create function public.save_review_form(
  p_organisation_id uuid, p_name text, p_questions jsonb, p_form_id uuid default null,
  p_scale_name text default null, p_scale text[] default '{}'
)
returns uuid language sql set search_path = ''
as $$ select private.save_review_form(p_organisation_id, p_form_id, p_name, p_questions, p_scale_name, p_scale) $$;

create function public.archive_review_form(p_organisation_id uuid, p_form_id uuid)
returns void language sql set search_path = ''
as $$ select private.archive_review_form(p_organisation_id, p_form_id) $$;

create function public.start_review_round(
  p_organisation_id uuid, p_form_id uuid, p_name text, p_self_due_on date, p_due_on date,
  p_audience text, p_worker_ids uuid[] default '{}', p_group_id uuid default null
)
returns jsonb language sql set search_path = ''
as $$ select private.start_review_round(p_organisation_id, p_form_id, p_name, p_self_due_on, p_due_on,
  p_audience, p_worker_ids, p_group_id) $$;

create function public.add_review_people(
  p_organisation_id uuid, p_round_id uuid, p_audience text, p_worker_ids uuid[] default '{}',
  p_group_id uuid default null
)
returns jsonb language sql set search_path = ''
as $$ select private.add_review_people(p_organisation_id, p_round_id, p_audience, p_worker_ids, p_group_id) $$;

create function public.save_self_review(
  p_organisation_id uuid, p_review_id uuid, p_answers jsonb, p_submit boolean default false
)
returns void language sql set search_path = ''
as $$ select private.save_self_review(p_organisation_id, p_review_id, p_answers, p_submit) $$;

create function public.save_manager_review(
  p_organisation_id uuid, p_review_id uuid, p_answers jsonb, p_summary text default null,
  p_share boolean default false, p_seen timestamptz default null
)
returns void language sql set search_path = ''
as $$ select private.save_manager_review(p_organisation_id, p_review_id, p_answers, p_summary, p_share, p_seen) $$;

create function public.sign_review(p_organisation_id uuid, p_review_id uuid, p_comment text default null)
returns void language sql set search_path = ''
as $$ select private.sign_review(p_organisation_id, p_review_id, p_comment) $$;

create function public.review_note(
  p_organisation_id uuid, p_review_id uuid, p_step text, p_reason text, p_note text default null
)
returns void language sql set search_path = ''
as $$ select private.review_note(p_organisation_id, p_review_id, p_step, p_note, p_reason) $$;

do $grants$
declare
  v_fn regprocedure;
  v_open constant text[] := array['save_review_form', 'archive_review_form', 'start_review_round',
    'add_review_people', 'save_self_review', 'save_manager_review', 'sign_review', 'review_note'];
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public')
      and (p.proname = any (v_open) or p.proname in ('review_scope', 'review_keeper', 'reviews_not_lira',
        'review_of_someone', 'review_of_mine', 'review_answers', 'review_tell', 'review_add', 'reviews_guard',
        'review_words_guard', 'review_notes_guard', 'review_rounds_guard'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_open)
  loop
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
end;
$grants$;

-- The table checks run as whoever writes.
revoke all on function private.review_line_ok(text, integer), private.review_text_ok(text, integer)
  from public, anon;
grant execute on function private.review_line_ok(text, integer), private.review_text_ok(text, integer)
  to authenticated, service_role;

-- =============================================================================================
-- 5. Change history
-- =============================================================================================

insert into private.audit_rules (scope, name, areas, admin_reads, kind, staff_part) values
  ('part', 'review_forms', '{people}', false, 'people', 'reviews'),
  ('part', 'review_rounds', '{people}', false, 'people', 'reviews'),
  ('part', 'reviews', '{people}', false, 'people', 'reviews'),
  ('part', 'review_notes', '{people}', false, 'people', 'reviews');

-- =============================================================================================
-- 6. Exports while Reviews is switched off
-- =============================================================================================

-- A switched-off part's rows are read past their policies, so the words keep review_words_select's rule
-- here: a self-review only once sent; the manager's review of the exporter, or of the person whose copy it
-- is, only once shared.
do $patch$
begin
  perform private.patch_once(
    'private.data_export_rows(uuid, text, text, text, uuid, integer, integer)'::regprocedure,
    $l$      when p_table in ('worker_checklists', 'worker_checklist_tasks', 'worker_checklist_events') -- 2.3$l$,
    $l$      when p_table = 'review_words' then -- 5.1b
        'and (t.kind <> ''self'' or t.review_id in (select r.id from public.reviews r
            where r.organisation_id = $1 and r.self_submitted_at is not null))
          and (t.kind <> ''manager'' or t.review_id in (select r.id from public.reviews r
            where r.organisation_id = $1 and r.shared_at is not null)'
        || case when p_kind = 'worker' then ')'
          else ' or t.worker_id not in (select private.my_identity_worker_ids()))' end
      when p_table in ('worker_checklists', 'worker_checklist_tasks', 'worker_checklist_events') -- 2.3$l$);
end;
$patch$;

drop function private.add_part_to_check(regclass, text);
drop function private.patch_once(regprocedure, text, text);
