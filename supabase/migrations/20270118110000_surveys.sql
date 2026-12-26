-- Slice 5.5: surveys (docs/PHASE_12_WAVE_5.md). Short surveys to everyone or a saved group, ANONYMOUS
-- ALWAYS. Off for every company until it turns Surveys on (set_staff_part).
--
-- HOW NOTHING LINKS AN ANSWER TO A PERSON
--   * There is no row per answer or per respondent answer. While a survey is open the answers are only
--     running counts (and written answers, shuffled on every write) in ONE row per survey
--     (private.survey_box), together with a sorted list of who has answered, so nobody answers twice.
--   * No time, date, address, device, login or staff number is stored with an answer, and answering
--     writes nothing else: no audit row, no notice, no other table.
--   * A saved group needs 10 people asked (everyone needs 5); only logins that have signed in count, and
--     logins sharing an email are one person. While open, the runner sees the count only in steps of 5.
--   * Nobody can read the box: no grant, no policy, no function returns it. Results are written once, when
--     the survey is closed, and only for a question with at least 5 answers. Fewer are destroyed unread.
--     Closing destroys the box and the list of who was asked, and a closed survey never reopens.
--   * No breakdown of any kind.
--   * Written answers are deleted 12 months after closing (pg_cron); the counts stay.
--
-- Error codes: MLQS0 never through Lira; MLQS1 the survey's wording; MLQS2 not found; MLQS3 not the right
-- state; MLQS4 already answered; MLQS5 the answers; MLQS6 fewer than 5 people; MLQS7 a long number in a
-- written answer; MLQS8 a limit; MLQS9 the plan.
-- None of this stops somebody who knows or controls the other answers from working one out.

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

-- ---------------------------------------------------------------------------------------------
-- 1. The switch: one more of the staff file's parts
-- ---------------------------------------------------------------------------------------------

alter table public.organisations add column surveys_enabled boolean not null default false;
comment on column public.organisations.surveys_enabled is
  'Slice 5.5: Surveys. Off until an owner or an admin turns it on (set_staff_part). Off deletes nothing.';

-- The lists of parts in check constraints: add one value to whatever is there.
do $constraints$
declare
  c record;
  v_def text;
begin
  for c in
    select x.conname, x.conrelid::regclass as tbl, pg_get_constraintdef(x.oid) as def
    from pg_constraint x
    where x.conname in ('organisations_staff_parts_used_value', 'organisations_modules_locked_value',
      'section_tables_sections_check')
  loop
    v_def := replace(c.def, '''equipment''::text', '''equipment''::text, ''surveys''::text');
    if v_def = c.def then
      raise exception '%: no list of parts found', c.conname;
    end if;
    execute format('alter table %s drop constraint %I', c.tbl, c.conname);
    execute format('alter table %s add constraint %I %s', c.tbl, c.conname, v_def);
  end loop;
end;
$constraints$;

-- Plans: Workforce, Operations and Complete (and the trial of one of them). Not Services.
create function private.surveys_plan_ok(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (
    select 1 from public.company_subscriptions s
    where s.organisation_id = p_organisation_id and (
      (s.status = 'trialing' and s.chosen_plan_code = 'services')
      or (s.status <> 'trialing' and s.plan_code = 'services'
        and coalesce(s.chosen_plan_code, 'services') = 'services')))
$$;
revoke all on function private.surveys_plan_ok(uuid) from public, anon, authenticated, service_role;

do $patch$
declare
  v_admin constant regprocedure := 'private.platform_admin_set_module(uuid, text, boolean, text)'::regprocedure;
  v_set constant regprocedure := 'private.set_staff_part(uuid, text, boolean)'::regprocedure;
begin
  perform private.patch_once('private.staff_parts()'::regprocedure, $l$'equipment'$l$, $l$'equipment', 'surveys'$l$);
  perform private.patch_once('private.staff_part_on(public.organisations, text)'::regprocedure,
    $l$when 'equipment' then p_org.equipment_enabled$l$,
    $l$when 'equipment' then p_org.equipment_enabled
    when 'surveys' then p_org.surveys_enabled -- 5.5$l$);
  perform private.patch_once('private.section_off_org_ids(text[])'::regprocedure,
    $l$or (not (o.equipment_enabled and o.people_enabled) and 'equipment' = any (p_sections))$l$,
    $l$or (not (o.equipment_enabled and o.people_enabled) and 'equipment' = any (p_sections))
      or (not (o.surveys_enabled and o.people_enabled) and 'surveys' = any (p_sections)) /* 5.5 */$l$);

  perform private.patch_once(v_set, $l$v_was := case p_part$l$,
    $l$if p_part = 'surveys' and p_enabled and not private.surveys_plan_ok(p_organisation_id) then -- 5.5
    raise exception 'Surveys come with the Workforce, Operations and Complete plans.' using errcode = 'MLQS9';
  end if;
  v_was := case p_part$l$);
  perform private.patch_once(v_set, $l$when 'documents' then v_org.documents_enabled$l$,
    $l$when 'surveys' then v_org.surveys_enabled when 'documents' then v_org.documents_enabled$l$);
  perform private.patch_once(v_set, $l$set documents_enabled = case$l$,
    $l$set surveys_enabled = case when p_part = 'surveys' then p_enabled else o.surveys_enabled end,
      documents_enabled = case$l$);

  perform private.patch_once(v_admin, $l$when 'documents' then v_org.documents_enabled$l$,
    $l$when 'surveys' then v_org.surveys_enabled when 'documents' then v_org.documents_enabled$l$);
  perform private.patch_once(v_admin, $l$documents_enabled = o.documents_enabled and not ($l$,
    $l$surveys_enabled = o.surveys_enabled and not (p_module = 'surveys' and not p_enabled),
      documents_enabled = o.documents_enabled and not ($l$);
  perform private.patch_once('private.platform_admin_customer(uuid)'::regprocedure,
    $l$'documents', v_org.documents_enabled,$l$,
    $l$'surveys', v_org.surveys_enabled, 'documents', v_org.documents_enabled,$l$);
end;
$patch$;

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

create function private.survey_text_ok(p_text text, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text = btrim(p_text) and char_length(p_text) between 1 and p_max
    and p_text !~ '[\x01-\x1f\x7f-\x9f<>]' and p_text !~* '(://|www\.)'
    and p_text !~ '[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\U000E0000-\U000E0FFF]'
$$;

create table public.surveys (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  title text not null
    constraint surveys_title_text check (private.survey_text_ok(title, 100) and not private.has_personal_number(title)),
  intro text
    constraint surveys_intro_text check (private.survey_text_ok(intro, 500) and not private.has_personal_number(intro)),
  status text not null default 'draft'
    constraint surveys_status_value check (status in ('draft', 'open', 'closed')),
  audience text not null default 'everyone'
    constraint surveys_audience_value check (audience in ('everyone', 'group')),
  group_id uuid,
  people_asked integer,
  -- The saved group's name as it was at opening, shown to whoever answers.
  group_name text,
  -- Set once, at closing, and only from 5. While open the count lives in the box.
  answers integer constraint surveys_answers_five check (answers >= 5),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  opened_at timestamptz,
  closed_at timestamptz,
  constraint surveys_organisation_id_id_key unique (organisation_id, id),
  constraint surveys_group_shape check ((audience = 'group') = (group_id is not null))
);
create index surveys_org_idx on public.surveys (organisation_id, created_at desc);
comment on table public.surveys is 'Slice 5.5: anonymous surveys. Written only by the survey functions.';

create table public.survey_questions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  survey_id uuid not null,
  position integer not null constraint survey_questions_position_range check (position between 1 and 10),
  kind text not null constraint survey_questions_kind_value check (kind in ('scale', 'yesno', 'choice', 'text')),
  prompt text not null
    constraint survey_questions_prompt_text check (private.survey_text_ok(prompt, 200) and not private.has_personal_number(prompt)),
  options text[] not null default '{}',
  constraint survey_questions_options_shape check (
    case when kind = 'choice' then cardinality(options) between 2 and 8 and array_position(options, null) is null
      else cardinality(options) = 0 end),
  constraint survey_questions_organisation_id_id_key unique (organisation_id, id),
  constraint survey_questions_position_key unique (survey_id, position),
  constraint survey_questions_survey_fkey foreign key (organisation_id, survey_id)
    references public.surveys (organisation_id, id) on delete cascade
);
create index survey_questions_survey_idx on public.survey_questions (organisation_id, survey_id);

-- Written once, at closing, only for questions 5 or more people answered.
create table public.survey_results (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  survey_id uuid not null,
  question_id uuid not null,
  answers integer not null constraint survey_results_five check (answers >= 5),
  counts jsonb not null default '{}',
  -- Written answers, in random order. Emptied 12 months after closing.
  texts text[] not null default '{}',
  constraint survey_results_question_key unique (question_id),
  constraint survey_results_survey_fkey foreign key (organisation_id, survey_id)
    references public.surveys (organisation_id, id),
  constraint survey_results_question_fkey foreign key (organisation_id, question_id)
    references public.survey_questions (organisation_id, id)
);
create index survey_results_survey_idx on public.survey_results (organisation_id, survey_id);
comment on table public.survey_results is
  'Slice 5.5: the results of a closed survey. Totals and shuffled written answers, never anything per person.';

-- Who was asked, while the survey is open. "person" is the employee record where the login has one, so
-- somebody with two logins answers once. Deleted at closing.
create table private.survey_invites (
  organisation_id uuid not null references public.organisations (id),
  survey_id uuid not null,
  user_id uuid not null,
  person uuid not null,
  primary key (survey_id, user_id),
  constraint survey_invites_survey_fkey foreign key (organisation_id, survey_id)
    references public.surveys (organisation_id, id)
);
create index survey_invites_user_idx on private.survey_invites (user_id, organisation_id);

-- One row per open survey: never one per answer. "answered" is kept sorted, so it says who, never when or
-- in what order. Deleted at closing.
create table private.survey_box (
  survey_id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  answered uuid[] not null default '{}',
  tally jsonb not null default '{}',
  constraint survey_box_survey_fkey foreign key (organisation_id, survey_id)
    references public.surveys (organisation_id, id)
);
alter table private.survey_invites enable row level security;
alter table private.survey_box enable row level security;
revoke all on private.survey_invites, private.survey_box from public, anon, authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('surveys', '{people}', '{people}', null, false),
  ('survey_questions', '{people}', '{people}', null, false),
  ('survey_results', '{people}', '{people}', null, false);
insert into private.section_tables (table_name, sections)
select t, array['surveys'] from unnest(array['surveys', 'survey_questions', 'survey_results']) t;

do $guards$
declare
  t record;
begin
  for t in
    select unnest(array['surveys', 'survey_questions', 'survey_results']) as table_name
  loop
    execute format('alter table public.%I enable row level security', t.table_name);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t.table_name);
    execute format('grant select on table public.%I to authenticated, service_role', t.table_name);
    execute format('create trigger %I after insert on public.%I referencing new table as new_rows
      for each statement when (current_setting(''metalira.survey_closing'', true) is distinct from ''on'')
      execute function private.area_write_guard()', t.table_name || '_area_ins', t.table_name);
    execute format('create trigger %I after update on public.%I referencing old table as old_rows new table as new_rows
      for each statement when (current_setting(''metalira.survey_closing'', true) is distinct from ''on'')
      execute function private.area_write_guard()', t.table_name || '_area_upd', t.table_name);
    execute format('create trigger %I after delete on public.%I referencing old table as old_rows
      for each statement when (not private.deleting_company()) execute function private.area_write_guard()',
      t.table_name || '_area_del', t.table_name);
    execute format('create trigger %I before insert on public.%I
      for each row when (current_setting(''metalira.survey_closing'', true) is distinct from ''on'')
      execute function private.section_new_row_guard(''surveys'')',
      t.table_name || '_section_new', t.table_name);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()',
      t.table_name || '_no_truncate', t.table_name);
    execute (
      select string_agg(format('alter table public.%I enable always trigger %I;', t.table_name, g), ' ')
      from unnest(array[
        t.table_name || '_area_ins', t.table_name || '_area_upd', t.table_name || '_area_del',
        t.table_name || '_section_new', t.table_name || '_no_truncate'
      ]) g
    );
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_area_org_ids(array[''people''])))',
      t.table_name || '_area', t.table_name);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.section_off_org_ids(array[''surveys''])))',
      t.table_name || '_section', t.table_name);
    -- Owner, super admin and HR. Whoever answers reads through my_surveys.
    execute format('create policy %I on public.%I for select to authenticated using (
      organisation_id in (select private.role_org_ids(array[''owner'', ''hr''])))',
      t.table_name || '_select', t.table_name);
  end loop;
end;
$guards$;

create trigger surveys_audit after insert or update on public.surveys
  for each row execute function private.audit_row_change();
create trigger surveys_audit_delete after delete on public.surveys
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.audit_row_change();

insert into private.audit_rules (scope, name, areas, admin_reads, with_hr, kind, staff_part) values
  ('part', 'surveys', '{people}', false, true, 'people', 'surveys');

-- ---------------------------------------------------------------------------------------------
-- 3. Running a survey: owner, super admin, HR
-- ---------------------------------------------------------------------------------------------

create function private.survey_run_check(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Surveys are run on screen, not through Lira.' using errcode = 'MLQS0';
  end if;
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner, a super admin or HR run surveys.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'people');
  perform private.assert_section_on(p_organisation_id, 'surveys');
end;
$$;

create function private.save_survey(
  p_organisation_id uuid, p_survey_id uuid, p_title text, p_intro text, p_audience text, p_group_id uuid,
  p_questions jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := p_survey_id;
  q jsonb;
  i integer := 0;
  v_options text[];
begin
  perform private.survey_run_check(p_organisation_id);
  if p_questions is null or jsonb_typeof(p_questions) <> 'array'
    or jsonb_array_length(p_questions) not between 1 and 10 then
    raise exception 'A survey has 1 to 10 questions.' using errcode = 'MLQS1';
  end if;
  if p_audience is null or p_audience not in ('everyone', 'group')
    or (p_audience = 'group' and not exists (
      select 1 from public.people_groups g where g.organisation_id = p_organisation_id and g.id = p_group_id)) then
    raise exception 'Choose who is asked.' using errcode = 'MLQS1';
  end if;
  if v_id is null then
    perform pg_advisory_xact_lock(hashtextextended('surveys:' || p_organisation_id::text, 0));
    if (select count(*) from public.surveys s where s.organisation_id = p_organisation_id and s.status = 'draft') >= 50 then
      raise exception 'Keep at most 50 drafts. Delete one first.' using errcode = 'MLQS8';
    end if;
    insert into public.surveys (organisation_id, title, intro, audience, group_id, created_by)
    values (p_organisation_id, btrim(p_title), nullif(btrim(p_intro), ''), p_audience,
      case when p_audience = 'group' then p_group_id end, private.session_uid())
    returning id into v_id;
  else
    update public.surveys s set title = btrim(p_title), intro = nullif(btrim(p_intro), ''), audience = p_audience,
      group_id = case when p_audience = 'group' then p_group_id end
    where s.organisation_id = p_organisation_id and s.id = v_id and s.status = 'draft';
    if not found then
      raise exception 'Only a draft can be changed.' using errcode = 'MLQS3';
    end if;
    delete from public.survey_questions sq where sq.organisation_id = p_organisation_id and sq.survey_id = v_id;
  end if;
  for q in select value from jsonb_array_elements(p_questions) loop
    i := i + 1;
    v_options := array(select btrim(o) from jsonb_array_elements_text(
      case when q ->> 'kind' = 'choice' and jsonb_typeof(q -> 'options') = 'array' then q -> 'options' else '[]' end) o
      where btrim(o) <> '');
    if exists (select 1 from unnest(v_options) o where not private.survey_text_ok(o, 80) or private.has_personal_number(o))
      or cardinality(v_options) <> (select count(distinct lower(o)) from unnest(v_options) o)
      or (q ->> 'kind' = 'choice' and cardinality(v_options) not between 2 and 8) then
      raise exception 'A choice question has 2 to 8 different answers.' using errcode = 'MLQS1';
    end if;
    insert into public.survey_questions (organisation_id, survey_id, position, kind, prompt, options)
    values (p_organisation_id, v_id, i, q ->> 'kind', btrim(q ->> 'prompt'), v_options);
  end loop;
  return v_id;
end;
$$;

create function private.delete_survey_draft(p_organisation_id uuid, p_survey_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.survey_run_check(p_organisation_id);
  delete from public.surveys s
  where s.organisation_id = p_organisation_id and s.id = p_survey_id and s.status = 'draft';
  if not found then
    raise exception 'Only a draft can be deleted.' using errcode = 'MLQS3';
  end if;
end;
$$;

-- Who is asked is fixed here: everyone who can sign in today, or those of them in the group.
create function private.open_survey(p_organisation_id uuid, p_survey_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_survey public.surveys%rowtype;
  v_people integer;
begin
  perform private.survey_run_check(p_organisation_id);
  select s.* into v_survey from public.surveys s
  where s.organisation_id = p_organisation_id and s.id = p_survey_id for update;
  if not found then
    raise exception 'Survey not found.' using errcode = 'MLQS2';
  end if;
  if v_survey.status <> 'draft' then
    raise exception 'This survey has been opened already.' using errcode = 'MLQS3';
  end if;
  if not private.surveys_plan_ok(p_organisation_id) then
    raise exception 'Surveys come with the Workforce, Operations and Complete plans.' using errcode = 'MLQS9';
  end if;
  if v_survey.audience = 'group' and not exists (
    select 1 from public.people_groups g where g.organisation_id = p_organisation_id and g.id = v_survey.group_id) then
    raise exception 'The group was deleted. Choose who is asked again.' using errcode = 'MLQS1';
  end if;

  -- Only logins that have signed in. One person is one: the same employee record, or the same confirmed
  -- login email (or that email on the only employee record that carries it).
  with m as (
    select m.user_id, m.worker_id, coalesce(m.worker_id, m.user_id)::text as key,
      case when u.email_confirmed_at is not null and u.email not ilike '%@workers.metalira.invalid'
        then lower(btrim(u.email)) end as login_email,
      case when (select count(*) from public.workers x
          where x.organisation_id = p_organisation_id and lower(btrim(x.email)) = lower(btrim(w.email))) = 1
        then lower(btrim(w.email)) end as record_email
    from public.memberships m
    join auth.users u on u.id = m.user_id and u.last_sign_in_at is not null
    left join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
    where m.organisation_id = p_organisation_id and not coalesce(m.branch_limited, false)
      and (w.id is null or w.status = 'active')
      and (v_survey.audience = 'everyone'
        or m.worker_id in (select private.group_worker_ids(p_organisation_id, v_survey.group_id)))
  ), e as (
    select key, login_email as email, true as verified from m where login_email is not null
    union select key, record_email, false from m where record_email is not null
  ), same as (
    select a.key, min(b.key) as other from e a
    join e b on b.email = a.email and (a.verified or b.verified)
    group by a.key
  )
  insert into private.survey_invites (organisation_id, survey_id, user_id, person)
  select p_organisation_id, p_survey_id, m.user_id, least(coalesce(same.other, m.key), m.key)::uuid
  from m left join same on same.key = m.key;

  select count(distinct i.person) into v_people from private.survey_invites i where i.survey_id = p_survey_id;
  if v_people < (case when v_survey.audience = 'group' then 10 else 5 end) then
    raise exception 'A survey needs at least 5 people who have signed in, or 10 in a saved group.'
      using errcode = 'MLQS6';
  end if;
  insert into private.survey_box (survey_id, organisation_id) values (p_survey_id, p_organisation_id);
  update public.surveys s set status = 'open', opened_at = now(), people_asked = v_people,
    group_name = (select g.name from public.people_groups g
      where g.organisation_id = p_organisation_id and g.id = s.group_id)
  where s.id = p_survey_id;
  -- No notice is written: an inbox row would record who was asked and when each read it.
  return v_people;
end;
$$;

-- Closing is final. Results are written only now, only for a question 5 or more people answered; the box,
-- with everything else in it, and the list of who was asked are destroyed. No check of who is asking: the
-- two callers below are the only ones.
create function private.finish_survey(p_organisation_id uuid, p_survey_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_box private.survey_box%rowtype;
  v_answers integer;
begin
  select s.status into v_status from public.surveys s
  where s.organisation_id = p_organisation_id and s.id = p_survey_id for update;
  if not found then
    raise exception 'Survey not found.' using errcode = 'MLQS2';
  end if;
  if v_status <> 'open' then
    raise exception 'This survey isn''t open.' using errcode = 'MLQS3';
  end if;
  select b.* into v_box from private.survey_box b where b.survey_id = p_survey_id for update;
  v_answers := cardinality(v_box.answered);
  -- Surveys may be switched off by now: closing must still work, so the private row never stays.
  perform set_config('metalira.survey_closing', 'on', true);
  if v_answers >= 5 then
    insert into public.survey_results (organisation_id, survey_id, question_id, answers, counts, texts)
    select p_organisation_id, p_survey_id, q.id, (t.v ->> 'n')::integer, coalesce(t.v -> 'counts', '{}'),
      array(select x from jsonb_array_elements_text(coalesce(t.v -> 'texts', '[]')) x order by random())
    from public.survey_questions q
    cross join lateral (select v_box.tally -> q.id::text as v) t
    where q.survey_id = p_survey_id and coalesce((t.v ->> 'n')::integer, 0) >= 5;
  else
    v_answers := null;
  end if;
  delete from private.survey_box b where b.survey_id = p_survey_id;
  delete from private.survey_invites i where i.survey_id = p_survey_id;
  update public.surveys s set status = 'closed', closed_at = now(), answers = v_answers where s.id = p_survey_id;
  perform set_config('metalira.survey_closing', '', true);
  return jsonb_build_object('answers', v_answers);
end;
$$;
revoke all on function private.finish_survey(uuid, uuid) from public, anon, authenticated, service_role;

create function private.close_survey(p_organisation_id uuid, p_survey_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Surveys are run on screen, not through Lira.' using errcode = 'MLQS0';
  end if;
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner, a super admin or HR run surveys.' using errcode = '42501';
  end if;
  -- Allowed while Surveys or People is off or locked.
  if not private.section_off(p_organisation_id, 'surveys') then
    perform private.assert_area_visible(p_organisation_id, 'people');
  end if;
  return private.finish_survey(p_organisation_id, p_survey_id);
end;
$$;

-- Nightly: a company that switched Surveys or People off (or was locked) has its open surveys closed.
create function private.close_switched_off_surveys()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  for r in
    select s.organisation_id, s.id from public.surveys s
    where s.status = 'open' and private.section_off(s.organisation_id, 'surveys')
  loop
    perform private.finish_survey(r.organisation_id, r.id);
  end loop;
end;
$$;
revoke all on function private.close_switched_off_surveys() from public, anon, authenticated, service_role;
select cron.schedule('survey-switched-off', '23 2 * * *', $$select private.close_switched_off_surveys()$$);

-- How many have answered each open survey, in steps of 5 (0 means fewer than 5): an exact live count
-- could be watched to tell when one person answered. A number, never who.
create function private.survey_progress(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.survey_run_check(p_organisation_id);
  return coalesce((select jsonb_object_agg(b.survey_id, cardinality(b.answered) / 5 * 5)
    from private.survey_box b where b.organisation_id = p_organisation_id), '{}'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Answering
-- ---------------------------------------------------------------------------------------------

-- The open surveys the caller was asked: whether they have answered, never what.
create function private.my_surveys(p_organisation_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'title', s.title, 'intro', s.intro, 'answered', i.person = any (b.answered),
      'asked', s.people_asked, 'group', s.group_name,
      'questions', case when i.person = any (b.answered) then '[]'::jsonb else (
        select jsonb_agg(jsonb_build_object('id', q.id, 'kind', q.kind, 'prompt', q.prompt, 'options', q.options)
          order by q.position)
        from public.survey_questions q where q.survey_id = s.id) end
    ) order by s.opened_at desc, s.id), '[]'::jsonb)
  from private.survey_invites i
  join public.surveys s on s.id = i.survey_id and s.organisation_id = i.organisation_id and s.status = 'open'
  join private.survey_box b on b.survey_id = s.id
  where i.user_id = auth.uid() and i.organisation_id = p_organisation_id
    and p_organisation_id in (select private.user_org_ids())
    and not private.section_off(p_organisation_id, 'surveys')
    and private.surveys_plan_ok(p_organisation_id)
$$;

-- No error here ever repeats what was answered: errors reach server logs.
create function private.submit_survey(p_organisation_id uuid, p_survey_id uuid, p_answers jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person uuid;
  v_box private.survey_box%rowtype;
  v_tally jsonb;
  v_given integer := 0;
  v_q public.survey_questions%rowtype;
  v_a jsonb;
  v_slot jsonb;
  v_key text;
  v_text text;
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Surveys are answered on screen, not through Lira.' using errcode = 'MLQS0';
  end if;
  if private.session_uid() is null or p_organisation_id is null
    or p_organisation_id not in (select private.user_org_ids()) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'surveys');
  if not private.surveys_plan_ok(p_organisation_id) then
    raise exception 'Surveys come with the Workforce, Operations and Complete plans.' using errcode = 'MLQS9';
  end if;
  select i.person into v_person from private.survey_invites i
  join public.memberships m on m.organisation_id = i.organisation_id and m.user_id = i.user_id
  left join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  where i.survey_id = p_survey_id and i.organisation_id = p_organisation_id and i.user_id = private.session_uid()
    and not coalesce(m.branch_limited, false) and (w.id is null or w.status = 'active');
  -- A closed survey has no invites left, so both say the same.
  if v_person is null then
    raise exception 'This survey is closed, or it isn''t for you.' using errcode = 'MLQS2';
  end if;
  select b.* into v_box from private.survey_box b
  where b.survey_id = p_survey_id and b.organisation_id = p_organisation_id for update;
  if not found then
    raise exception 'This survey is closed, or it isn''t for you.' using errcode = 'MLQS2';
  end if;
  if v_person = any (v_box.answered) then
    raise exception 'You''ve answered this survey already.' using errcode = 'MLQS4';
  end if;
  if p_answers is null or jsonb_typeof(p_answers) <> 'object' or pg_column_size(p_answers) > 20000 then
    raise exception 'Check your answers.' using errcode = 'MLQS5';
  end if;

  v_tally := v_box.tally;
  for v_q in select * from public.survey_questions q where q.survey_id = p_survey_id order by q.position loop
    v_a := p_answers -> v_q.id::text;
    if v_a is null or v_a = 'null'::jsonb then
      continue;
    end if;
    v_slot := coalesce(v_tally -> v_q.id::text, '{"n": 0, "counts": {}, "texts": []}'::jsonb);
    v_key := null;
    v_text := v_a #>> '{}';
    if v_q.kind = 'scale' and jsonb_typeof(v_a) = 'number' and v_text in ('1', '2', '3', '4', '5') then
      v_key := v_text;
    elsif v_q.kind = 'yesno' and jsonb_typeof(v_a) = 'boolean' then
      v_key := case v_text when 'true' then 'yes' else 'no' end;
    elsif v_q.kind = 'choice' and jsonb_typeof(v_a) = 'number' and v_text in (
      select n::text from generate_series(0, cardinality(v_q.options) - 1) n) then
      v_key := v_text;
    elsif v_q.kind = 'text' and jsonb_typeof(v_a) = 'string' then
      v_text := btrim(regexp_replace(v_text, '[\x01-\x1f\x7f-\x9f]+', ' ', 'g'));
      if v_text = '' then
        continue;
      end if;
      if char_length(v_text) > 500 then
        raise exception 'Keep a written answer to 500 characters.' using errcode = 'MLQS5';
      end if;
      if private.has_personal_number(v_text) then
        raise exception 'Leave phone, account and ID numbers out of your answer.' using errcode = 'MLQS7';
      end if;
      -- Shuffled on every write: the order says nothing about who wrote first.
      v_slot := jsonb_set(v_slot, '{texts}', (
        select jsonb_agg(x order by random())
        from jsonb_array_elements((v_slot -> 'texts') || to_jsonb(v_text)) x));
    else
      raise exception 'Check your answers.' using errcode = 'MLQS5';
    end if;
    if v_key is not null then
      v_slot := jsonb_set(v_slot, array['counts', v_key], to_jsonb(coalesce((v_slot -> 'counts' ->> v_key)::integer, 0) + 1));
    end if;
    v_slot := jsonb_set(v_slot, '{n}', to_jsonb((v_slot ->> 'n')::integer + 1));
    v_tally := jsonb_set(v_tally, array[v_q.id::text], v_slot);
    v_given := v_given + 1;
  end loop;
  if v_given = 0 then
    raise exception 'Answer at least one question.' using errcode = 'MLQS5';
  end if;

  -- One write, to one row. Nothing else: no audit row, no time, no other table.
  update private.survey_box b
  set answered = array(select x from unnest(b.answered || v_person) x order by x), tally = v_tally
  where b.survey_id = p_survey_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Written answers go after 12 months; counts stay
-- ---------------------------------------------------------------------------------------------

create function private.purge_survey_texts()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.survey_results r set texts = '{}'
  from public.surveys s
  where s.id = r.survey_id and s.status = 'closed' and s.closed_at < now() - interval '12 months'
    and cardinality(r.texts) > 0
$$;
revoke all on function private.purge_survey_texts() from public, anon, authenticated, service_role;
select cron.schedule('survey-texts', '17 2 * * *', $$select private.purge_survey_texts()$$);

-- ---------------------------------------------------------------------------------------------
-- 6. The doors
-- ---------------------------------------------------------------------------------------------

create function public.save_survey(
  p_organisation_id uuid, p_title text, p_questions jsonb, p_survey_id uuid default null, p_intro text default null,
  p_audience text default 'everyone', p_group_id uuid default null
)
returns uuid language sql set search_path = ''
as $$ select private.save_survey(p_organisation_id, p_survey_id, p_title, p_intro, p_audience, p_group_id, p_questions) $$;
create function public.delete_survey_draft(p_organisation_id uuid, p_survey_id uuid)
returns void language sql set search_path = ''
as $$ select private.delete_survey_draft(p_organisation_id, p_survey_id) $$;
create function public.open_survey(p_organisation_id uuid, p_survey_id uuid)
returns integer language sql set search_path = ''
as $$ select private.open_survey(p_organisation_id, p_survey_id) $$;
create function public.close_survey(p_organisation_id uuid, p_survey_id uuid)
returns jsonb language sql set search_path = ''
as $$ select private.close_survey(p_organisation_id, p_survey_id) $$;
create function public.survey_progress(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.survey_progress(p_organisation_id) $$;
create function public.my_surveys(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.my_surveys(p_organisation_id) $$;
create function public.submit_survey(p_organisation_id uuid, p_survey_id uuid, p_answers jsonb)
returns void language sql set search_path = ''
as $$ select private.submit_survey(p_organisation_id, p_survey_id, p_answers) $$;

do $grants$
declare
  v_fn regprocedure;
  v_open constant text[] := array[
    'save_survey', 'delete_survey_draft', 'open_survey', 'close_survey', 'survey_progress', 'my_surveys', 'submit_survey'
  ];
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and (p.proname = any (v_open) or p.proname in ('survey_run_check', 'survey_text_ok'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
  revoke all on function private.survey_run_check(uuid) from authenticated;
end;
$grants$;

drop function private.patch_once(regprocedure, text, text);
