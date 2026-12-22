-- Slice 13.13 (docs/PHASE_13.md "13.13 design: Projects"): the Projects dashboard's figures for
-- every project of a company at once. Read only: no table, no write, and project_budget (8.8,
-- 20261212120000) is untouched.
--
-- Each project's money is what project_budget answers for it this month, with the same maths and
-- the same rules on who sees which part: approved versions only, costs and materials to the end of
-- this month from the project's first day, labour from released payslips. project_budget works out
-- the whole company's paid days on every call; here they are worked out once and each payslip is
-- split once over all its projects. tests/rls holds the two equal, project by project and role by
-- role (tests/rls/helpers/project-totals.ts).
--
-- WARNING: who sees costs, materials and labour is copied here from private.project_budget. A
-- change to one, to its checks or to how it counts, must be made to the other in the same
-- migration.
--
-- Task counts and targets off track are a second function, project_task_totals: they stay quick
-- whatever the company's size, so a money read that is slow or fails (signed-in reads stop at 8
-- seconds) hides only the money. The API returns at most 1,000 rows a request and a company may
-- have more tasks than that; each answers one JSON document, so that cap never cuts it.

create function private.project_totals(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_today date;
  v_as_of date;
  v_end date;
  v_costs_seen boolean;
  v_materials_seen boolean;
  v_labour_seen boolean;
  v_rows jsonb;
begin
  perform private.assert_project_reader(p_organisation_id, v_uid);
  v_today := private.org_today(p_organisation_id);
  v_as_of := date_trunc('month', v_today)::date;
  v_end := (v_as_of + interval '1 month')::date - 1;

  -- Who sees which part: project_budget's own three checks.
  v_costs_seen := exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.packs::text[] && (private.cost_writer_packs() || array['admin'])
  ) and not private.member_area_hidden(p_organisation_id, v_uid, 'costs');
  v_materials_seen := v_costs_seen and exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.packs::text[] && array['owner', 'super_admin', 'admin', 'finance', 'ops_manager']
  ) and not private.member_area_hidden(p_organisation_id, v_uid, 'stores');
  -- Owner decision (11 Dec 2026, "Actual cost, accept risk"). Never in own-pay estimate mode (PE.1).
  v_labour_seen := coalesce(current_setting('metalira.own_pay_estimate', true), '') = '' and exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.packs::text[] && array['owner', 'super_admin', 'finance', 'ops_manager', 'projects']
  );

  with versions as (
    select l.project_id, l.amount_kobo, l.removed, l.version, d.decision,
      l.version = max(l.version) over w as latest,
      max(l.version) filter (where d.decision = 'approved') over w as approved_version
    from public.project_budget_lines l
    left join public.project_budget_line_decisions d on d.budget_line_id = l.id
    where l.organisation_id = p_organisation_id
    window w as (partition by l.line_id)
  ),
  budget as (
    select v.project_id,
      coalesce(sum(v.amount_kobo) filter (where v.version = v.approved_version and not v.removed), 0)
        as kobo,
      count(*) filter (where v.version = v.approved_version and not v.removed) as lines,
      count(*) filter (where v.latest and v.decision is null) as waiting
    from versions v
    group by v.project_id
  ),
  costs as (
    select e.project_id,
      sum(private.cost_entry_to_month(e.amount_kobo, e.schedule, e.start_month, e.end_month,
        e.spread_months, v_as_of)) as kobo
    from public.cost_entries e
    where v_costs_seen and e.organisation_id = p_organisation_id and e.project_id is not null
    group by e.project_id
  ),
  materials as (
    select s.project_id, -sum(s.value_kobo) as kobo
    from public.stock_movements s
    where v_materials_seen
      and s.organisation_id = p_organisation_id and s.project_id is not null
      and s.kind in ('issue', 'return')
      and s.movement_date <= v_end
      and (
        s.cost_entry_id is null
        or exists (
          select 1 from public.cost_entries r
          where r.organisation_id = s.organisation_id and r.reverses_id = s.cost_entry_id
            and r.start_month <= v_as_of
        )
      )
    group by s.project_id
  ),
  pd as materialized (
    select * from private.payslip_paid_days(p_organisation_id, v_end)
  ),
  own as materialized (
    select distinct pd.line_id from pd where pd.basis = 'own'
  ),
  tagged as (
    select distinct wu.project_id, l.id, (l.worked_minutes + l.ot_minutes)::bigint as m
    from public.work_units wu
    join public.timesheet_lines l
      on l.organisation_id = wu.organisation_id and l.id = wu.timesheet_line_id
    where wu.organisation_id = p_organisation_id and wu.project_id is not null
      and wu.status = 'approved'
      and l.status = 'approved'
      and l.worked_minutes + l.ot_minutes > 0
      and l.work_date <= v_end
  ),
  minutes as (
    select t.project_id, sum(t.m) as total, coalesce(sum(t.m) filter (where o.line_id is null), 0) as waiting
    from tagged t
    left join own o on o.line_id = t.id
    group by t.project_id
  ),
  by_project as (
    select pd.payslip_id as sid, pd.project_id as pid, min(pd.cost_kobo) as cost,
      sum(pd.minutes)::bigint as m
    from pd
    where v_labour_seen
    group by pd.payslip_id, pd.project_id
  ),
  -- Each payslip split once, exactly as project_budget splits it (8.4 review M1).
  labour as (
    select u.pid as project_id, sum(u.part) as kobo
    from (
      select b.sid, min(b.cost) as cost,
        array_agg(b.pid order by b.pid is null, b.pid::text collate "C") as pids,
        array_agg(b.m order by b.pid is null, b.pid::text collate "C") as ms
      from by_project b
      group by b.sid
      having bool_or(b.pid is not null)
    ) a
    cross join lateral unnest(a.pids, private.allocate_kobo(a.cost, a.ms)) as u(pid, part)
    where u.pid is not null
    group by u.pid
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'project_id', p.id,
    'budget_kobo', coalesce(b.kobo, 0)::text,
    'budget_lines', coalesce(b.lines, 0),
    'budget_waiting', coalesce(b.waiting, 0),
    'costs_kobo', case when v_costs_seen then coalesce(c.kobo, 0)::text end,
    'materials_kobo', case when v_materials_seen then coalesce(m.kobo, 0)::text end,
    'labour_kobo', case when v_labour_seen then coalesce(l.kobo, 0)::text end,
    'labour_minutes', coalesce(mi.total, 0),
    'labour_minutes_waiting', coalesce(mi.waiting, 0)
  ) order by p.id), '[]'::jsonb)
  into v_rows
  from public.projects p
  left join budget b on b.project_id = p.id
  left join costs c on c.project_id = p.id
  left join materials m on m.project_id = p.id
  left join labour l on l.project_id = p.id
  left join minutes mi on mi.project_id = p.id
  where p.organisation_id = p_organisation_id;

  return jsonb_build_object(
    'currency', 'NGN',
    'today', v_today,
    'as_of', v_as_of,
    'seen', jsonb_build_object('costs', v_costs_seen, 'materials', v_materials_seen,
      'labour', v_labour_seen),
    'projects', v_rows
  );
end;
$$;

revoke all on function private.project_totals(uuid) from public, anon, service_role;
grant execute on function private.project_totals(uuid) to authenticated;

create function public.project_totals(p_organisation_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.project_totals(p_organisation_id)
$$;

revoke all on function public.project_totals(uuid) from public, anon, service_role;
grant execute on function public.project_totals(uuid) to authenticated;

-- Tasks by status, the next due date, whether the reader has a task there, and targets in use whose
-- latest reading is off track, for every project. Same checks on who reads projects; no money.
create function private.project_task_totals(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_today date;
  v_me uuid;
  v_rows jsonb;
begin
  perform private.assert_project_reader(p_organisation_id, v_uid);
  v_today := private.org_today(p_organisation_id);
  select m.id into v_me from public.memberships m
  where m.organisation_id = p_organisation_id and m.user_id = v_uid
  limit 1;

  with
  -- Targets in use whose reading in force (the newest not corrected since) is off track.
  targets as (
    select k.project_id, count(*) as red
    from public.project_kpis k
    cross join lateral (
      select r.status
      from public.project_kpi_measurements r
      where r.kpi_id = k.id
        and not exists (
          select 1 from public.project_kpi_measurements c where c.corrects_id = r.id
        )
      order by r.measured_on desc, r.recorded_at desc, r.id
      limit 1
    ) latest
    where k.organisation_id = p_organisation_id and k.retired_at is null
      and latest.status = 'red'
    group by k.project_id
  ),
  tasks as (
    select t.project_id,
      count(*) filter (where t.status = 'todo') as todo,
      count(*) filter (where t.status = 'in_progress') as in_progress,
      count(*) filter (where t.status = 'blocked') as blocked,
      count(*) filter (where t.status = 'done') as done,
      count(*) filter (
        where t.status in ('todo', 'in_progress', 'blocked') and t.due_date < v_today
      ) as overdue,
      min(t.due_date) filter (where t.status in ('todo', 'in_progress', 'blocked')) as next_due,
      coalesce(bool_or(t.assignee_membership_id = v_me), false) as mine
    from public.project_tasks t
    where t.organisation_id = p_organisation_id
    group by t.project_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'project_id', p.id,
    'targets_off_track', coalesce(k.red, 0),
    'tasks', jsonb_build_object(
      'todo', coalesce(t.todo, 0),
      'in_progress', coalesce(t.in_progress, 0),
      'blocked', coalesce(t.blocked, 0),
      'done', coalesce(t.done, 0),
      'overdue', coalesce(t.overdue, 0),
      'next_due', t.next_due,
      'mine', coalesce(t.mine, false)
    )
  ) order by p.id), '[]'::jsonb)
  into v_rows
  from public.projects p
  left join targets k on k.project_id = p.id
  left join tasks t on t.project_id = p.id
  where p.organisation_id = p_organisation_id;

  return jsonb_build_object('today', v_today, 'projects', v_rows);
end;
$$;

revoke all on function private.project_task_totals(uuid) from public, anon, service_role;
grant execute on function private.project_task_totals(uuid) to authenticated;

create function public.project_task_totals(p_organisation_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.project_task_totals(p_organisation_id)
$$;

revoke all on function public.project_task_totals(uuid) from public, anon, service_role;
grant execute on function public.project_task_totals(uuid) to authenticated;
