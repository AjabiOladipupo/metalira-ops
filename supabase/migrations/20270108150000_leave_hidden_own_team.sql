-- A role that hides Leave: its own reportees' leave only (owner, 23 Dec 2026, asked "Shall I limit
-- leave decisions to a person's own team when their role hides Leave?": "Yes limit"; docs/ROLES.md
-- "Roles that hide Leave").
--
-- A custom role holding Owner-like, Admin, HR or Operations work with Leave hidden could still decide,
-- cancel and read the whole company's leave through the database. Built-in roles, and custom roles that
-- show Leave, are not touched by any line here.
--
-- 1. Who decides: private.leave_can_decide_step1 and _step2, which the two decisions, the cancel, the
--    list, the bulk approval and Lira's cards all ask.
-- 2. bulk_approve_leave, adjust_leave_balance, leave_balances and the morning email's count.
-- 3. The tables: one restrictive policy each on leave_requests, leave_decisions, leave_ledger and
--    leave_request_pay.
-- 4. leave_dates and leave_change_counts: what Timesheets, Payroll and Settings read from leave, with no
--    type, reason or note.
-- 5. Row-level security on Phase 14's private tables that missed it.

-- ---------------------------------------------------------------------------------------------
-- 1. Who decides
-- ---------------------------------------------------------------------------------------------

-- From 20261206110000 (as patched there), with the lines marked "own team" only.
create or replace function private.leave_can_decide_step1(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.session_uid() is not null
    and p_worker_id not in (select private.my_identity_worker_ids())
    and case
      when private.leave_has_line_manager(p_organisation_id, p_worker_id)
        then private.leave_is_my_reportee(p_organisation_id, p_worker_id)
          or (
            private.has_role(p_organisation_id, array['worker'])
            and p_worker_id in (select private.my_supervised_crew_ids())
          )
      else private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager'])
        and not private.member_area_hidden(p_organisation_id, private.session_uid(), 'leave') -- own team
    end
$$;

create or replace function private.leave_can_decide_step2(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.session_uid() is not null
    and p_worker_id not in (select private.my_identity_worker_ids())
    and private.has_role(p_organisation_id, array['owner', 'admin', 'hr'])
    and ( -- own team
      not private.member_area_hidden(p_organisation_id, private.session_uid(), 'leave')
      or p_worker_id in (select private.my_reportee_ids())
    )
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. The functions with a rule of their own
-- ---------------------------------------------------------------------------------------------

create function private.leave_own_team_patch(p_function regprocedure, p_line text, p_new text)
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
declare
  v_bulk constant regprocedure := 'private.bulk_approve_leave(uuid, uuid[], boolean)'::regprocedure;
  v_adjust constant regprocedure := 'private.adjust_leave_balance(uuid, uuid, uuid, integer, integer, text)'::regprocedure;
  v_balances constant regprocedure := 'private.leave_balances(uuid, integer, uuid[])'::regprocedure;
  v_digest constant regprocedure := 'private.daily_digest_facts(uuid, uuid, text[], boolean, date, date, date, date, uuid[])'::regprocedure;
begin
  -- A request outside one's own team is "not found": no name, type or dates, in a dry run too.
  perform private.leave_own_team_patch(v_bulk,
    '  v_ids := private.list_bulk_ids(p_request_ids);',
    '  -- Own team: refused when neither part shows, as the single decisions are.
  perform private.assert_any_area_visible(p_organisation_id, array[''leave'', ''team'']);
  v_ids := private.list_bulk_ids(p_request_ids);');
  perform private.leave_own_team_patch(v_bulk,
    '  v_reader := private.has_role(p_organisation_id, array[''owner'', ''admin'', ''hr'', ''ops_manager'']);',
    '  v_reader := private.has_role(p_organisation_id, array[''owner'', ''admin'', ''hr'', ''ops_manager''])
    and not private.member_area_hidden(p_organisation_id, private.session_uid(), ''leave''); -- own team');

  perform private.leave_own_team_patch(v_adjust,
    '  if p_worker_id in (select private.my_identity_worker_ids()) then',
    '  -- Own team.
  if private.member_area_hidden(p_organisation_id, private.session_uid(), ''leave'')
    and p_worker_id not in (select private.my_reportee_ids()) then
    raise exception ''Your role doesn''''t show Leave, so you change only your own team''''s balances.''
      using errcode = ''42501'';
  end if;
  if p_worker_id in (select private.my_identity_worker_ids()) then');

  -- Such a role reads balances as a line manager does.
  perform private.leave_own_team_patch(v_balances,
    '  elsif private.has_role(p_organisation_id, array[''owner'', ''admin'', ''hr'']) then',
    '  elsif private.has_role(p_organisation_id, array[''owner'', ''admin'', ''hr''])
    and not private.member_area_hidden(p_organisation_id, private.session_uid(), ''leave'') then -- own team');

  -- The morning email counts what My team lets such a role decide: its own reportees'' step 1.
  perform private.leave_own_team_patch(v_digest,
    '            else v_m.packs::text[] && array[''owner'', ''admin'', ''ops_manager'']',
    '            else v_m.packs::text[] && array[''owner'', ''admin'', ''ops_manager'']
              and not (select private.member_area_hidden(p_organisation_id, p_user_id, ''leave'')) -- own team');
  perform private.leave_own_team_patch(v_digest,
    '          and v_m.packs::text[] && array[''owner'', ''admin'', ''hr'']
        )',
    '          and v_m.packs::text[] && array[''owner'', ''admin'', ''hr'']
          and not (select private.member_area_hidden(p_organisation_id, p_user_id, ''leave'')) -- own team
        )');
end;
$patch$;

drop function private.leave_own_team_patch(regprocedure, text, text);

-- ---------------------------------------------------------------------------------------------
-- 3. The tables
-- ---------------------------------------------------------------------------------------------

-- Restrictive: they only take rows away, and only where the reader's own custom role hides Leave. The
-- first line is read once a statement and is empty for everyone else, so nothing after it runs.
create policy leave_requests_own_team on public.leave_requests as restrictive
  for select to authenticated
  using (
    not (organisation_id in (select private.hidden_area_org_ids(array['leave'])))
    or worker_id in (select private.my_reportee_ids())
    or worker_id in (select private.my_worker_ids())
  );
create policy leave_decisions_own_team on public.leave_decisions as restrictive
  for select to authenticated
  using (
    not (organisation_id in (select private.hidden_area_org_ids(array['leave'])))
    or worker_id in (select private.my_reportee_ids())
    or worker_id in (select private.my_worker_ids())
  );
create policy leave_ledger_own_team on public.leave_ledger as restrictive
  for select to authenticated
  using (
    not (organisation_id in (select private.hidden_area_org_ids(array['leave'])))
    or worker_id in (select private.my_reportee_ids())
    or worker_id in (select private.my_worker_ids())
  );
-- No worker_id: the request says whose it is.
create policy leave_request_pay_own_team on public.leave_request_pay as restrictive
  for select to authenticated
  using (
    not (organisation_id in (select private.hidden_area_org_ids(array['leave'])))
    or request_id in (
      select r.id from public.leave_requests r
      where r.worker_id in (select private.my_reportee_ids())
    )
  );

-- ---------------------------------------------------------------------------------------------
-- 4. What other parts of the app read from leave
-- ---------------------------------------------------------------------------------------------

-- Whose leave, and its first and last day. Never the type, the reason, a note or the days it cost.
--   * p_worker_ids with dates: approved leave touching them, for Timesheets ("on leave, not missing");
--   * p_request_id: that request's, for Payroll's preview of an answer about its days.
-- Everyone's for an owner, admin or HR; anyone else, their reportees' and their own: what the table's
-- own policy gives the built-in roles.
create function private.leave_dates(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_to date, p_request_id uuid
)
returns table (worker_id uuid, start_date date, end_date date)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_all boolean;
begin
  if private.session_uid() is null or p_organisation_id is null then
    raise exception 'Sign in to see leave dates.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(
    p_organisation_id, case when p_request_id is null then 'timesheets' else 'payroll' end
  );
  if p_request_id is null
    and (p_worker_ids is null or p_from is null or p_to is null or cardinality(p_worker_ids) > 1000) then
    raise exception 'Name the people and the days.' using errcode = '22023';
  end if;
  v_all := private.has_role(p_organisation_id, array['owner', 'admin', 'hr']);
  return query
  select r.worker_id, r.start_date, r.end_date
  from public.leave_requests r
  where r.organisation_id = p_organisation_id
    and case when p_request_id is not null then r.id = p_request_id
      else r.status = 'approved' and r.worker_id = any (p_worker_ids)
        and r.start_date <= p_to and r.end_date >= p_from end
    and (
      v_all
      or r.worker_id in (select private.my_reportee_ids())
      or r.worker_id in (select private.my_worker_ids())
    )
  order by r.id;
end;
$$;

-- How many leave requests a change in Settings touches. Numbers only.
--   * p_leave_type_id: requests of that type waiting, and approved ones ending on or after p_from;
--   * p_dates: waiting or approved requests counted in working days that cover any of those days;
--   * otherwise p_from to p_to: the same, of active people with no usual days of their own.
create function private.leave_change_counts(
  p_organisation_id uuid, p_leave_type_id uuid, p_dates date[], p_from date, p_to date
)
returns table (waiting integer, approved integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'hr']) then
    raise exception 'Only an owner, an admin or HR can change leave settings.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  return query
  select (count(*) filter (where r.status <> 'approved'))::integer,
    (count(*) filter (where r.status = 'approved'))::integer
  from public.leave_requests r
  join public.leave_types t on t.organisation_id = r.organisation_id and t.id = r.leave_type_id
  join public.workers w on w.organisation_id = r.organisation_id and w.id = r.worker_id
  where r.organisation_id = p_organisation_id
    and r.status in ('pending_line_manager', 'pending_hr', 'approved')
    and case
      when p_leave_type_id is not null then r.leave_type_id = p_leave_type_id
        and (r.status <> 'approved' or r.end_date >= p_from)
      when p_dates is not null then t.counting = 'working_days'
        and exists (select 1 from unnest(p_dates) d where d between r.start_date and r.end_date)
      else t.counting = 'working_days' and r.start_date <= p_to and r.end_date >= p_from
        and w.status = 'active' and coalesce(cardinality(w.usual_work_days), 0) = 0
    end;
end;
$$;

create function public.leave_dates(
  p_organisation_id uuid, p_worker_ids uuid[] default null, p_from date default null,
  p_to date default null, p_request_id uuid default null
)
returns table (worker_id uuid, start_date date, end_date date)
language sql stable security invoker set search_path = ''
as $$ select * from private.leave_dates(p_organisation_id, p_worker_ids, p_from, p_to, p_request_id) $$;

create function public.leave_change_counts(
  p_organisation_id uuid, p_leave_type_id uuid default null, p_dates date[] default null,
  p_from date default null, p_to date default null
)
returns table (waiting integer, approved integer)
language sql stable security invoker set search_path = ''
as $$
  select * from private.leave_change_counts(p_organisation_id, p_leave_type_id, p_dates, p_from, p_to)
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'leave_dates(uuid, uuid[], date, date, uuid)', 'leave_change_counts(uuid, uuid, date[], date, date)'
  ] loop
    execute format('revoke all on function private.%s from public, anon, service_role', v_fn);
    execute format('revoke all on function public.%s from public, anon, service_role', v_fn);
    execute format('grant execute on function private.%s to authenticated', v_fn);
    execute format('grant execute on function public.%s to authenticated', v_fn);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Row-level security on Phase 14's private tables
-- ---------------------------------------------------------------------------------------------

-- Nobody has a grant on these, so nothing was open. The project's rule is row-level security on every
-- table with a company's records, as 14.5's have it. With no policy nobody reads a row; the functions
-- that use them, and the minute job, run as the tables' owner, whom it doesn't hold back.
alter table private.chat_message_history enable row level security;
alter table private.chat_group_work enable row level security;
alter table private.chat_group_problems enable row level security;
alter table private.morning_brief_people enable row level security;
