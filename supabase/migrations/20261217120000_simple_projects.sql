-- Slice PJ.S: simple projects (owner, 17 Dec 2026: "Simplify the Projects module, build and
-- merge"; asked what feels too complex, the number of sections, the wording, the setup steps or
-- the approvals: "YES to all"; "The UI/UX should be easy to use."). docs/PHASE_8.md "What PJ.S
-- built". Claude defaults under the owner's delegation, 17 Dec 2026, are listed there.
--
-- No migration in production is edited and no existing function is restated. No new table.
--
-- 1. public.organisations.project_tools: 'simple' (the default) or 'advanced'. Simple hides KPIs
--    and readings, risks and issues, the scope statement and its change requests, budget lines and
--    their approvals, the two-person stage check (8.5's phase review) with its client accept link,
--    task dependencies and checklists. Advanced shows everything as before. Nothing is deleted
--    when it changes, and switching back shows it all again. Changed only by an owner or a super
--    admin whose role shows Settings, on screen (never Lira), through public.set_project_tools,
--    audited as company.project_tools_changed. Companies that already have a row in any advanced
--    feature start on Advanced (backfill below); every other company starts on Simple.
-- 2. private.projects_simple(org): whether the company uses Simple project tools.
-- 3. private.projects_simple_guard: a BEFORE INSERT OR UPDATE trigger on every advanced table.
--    While the company is Simple, a signed-in member's write is refused (MLJS1), by any path (the
--    screens' functions, Lira's cards, the Data API). Reads are unchanged: people who could read
--    advanced records still read them. Writes with no signed-in user (migrations, the secret key's
--    test set-up) pass, as the area guards do, except a client accepting a stage check by link,
--    which is refused while Simple too.
-- 4. public.mark_project_stage_done (Simple only, MLJS2): one person, the project's manager, an
--    owner, a super admin or an operations manager (MLJS4), marks a stage done. In one step it
--    records 8.5's phase review and its approval (route 'manager'), so the stage's amount (8.5's
--    milestone) goes to Unbilled exactly once through the same rows 8.5 bills from:
--    private.billable_milestone_items, the invoice_line_sources_phase_review_once index, the same
--    line kind, VAT and WHT, and 8.7's "Don't bill again" stop. The invoice still goes through the
--    usual drafting and posting. Advanced keeps 8.5's two people (MLMS9). Never on a cancelled
--    project (MLMS2), a stage done already or with a check waiting (MLJS3), or a stage amount set
--    under another contract than the project's (MLMSF). Never through Lira (MLJS0). Audited as
--    project_stage.marked_done, beside the rows' own audit.
--
-- Refusals (SQLSTATE is five characters, so the family is MLJS, "pro-J-ect S-imple"):
--   MLJS0 through Lira   MLJS1 an Advanced project tool while the company uses Simple
--   MLJS2 "Mark done" is for Simple; Advanced uses the stage check   MLJS3 the stage is done
--   already, or a stage check waits   MLJS4 only the project's manager, an owner, a super admin or
--   an operations manager marks a stage done   42501 the wrong role; MLAR1 Settings or Projects
--   hidden; 22023 a value that isn't simple or advanced; MLMS2, MLMS7, MLMSF as in 8.5.
--
-- Review fixes (17 Dec 2026, edited in place before production): money M1 add_project_stage (a stage
-- and its amount in one transaction); L1 stage amounts in the backfill; L2 the company row FOR
-- SHARE in mark_project_stage_done; L3 project_stage_billing (unbilled, drafted, billed, returned,
-- stopped); security L1 checklist ticks (done stamp only) stay allowed while Simple.

-- ---------------------------------------------------------------------------------------------
-- 1. The setting
-- ---------------------------------------------------------------------------------------------

alter table public.organisations
  add column project_tools text not null default 'simple'
    constraint organisations_project_tools_value check (project_tools in ('simple', 'advanced'));

comment on column public.organisations.project_tools is
  'Slice PJ.S: Simple (default) or Advanced project tools. Simple hides KPIs, risks and issues, scope and its changes, budgets and their approvals, the two-person stage check with its client link, task dependencies and checklists; nothing is deleted. Changed only by an owner or a super admin through set_project_tools.';

-- Only the setter writes it (members never update it over the Data API).
revoke update (project_tools) on table public.organisations from anon, authenticated;

-- Companies already using an advanced feature keep seeing it (money review L1: a stage amount set
-- on 8.5's screens counts too).
update public.organisations o
set project_tools = 'advanced'
where exists (select 1 from public.project_kpis x where x.organisation_id = o.id)
  or exists (select 1 from public.project_kpi_measurements x where x.organisation_id = o.id)
  or exists (select 1 from public.project_risks x where x.organisation_id = o.id)
  or exists (select 1 from public.project_risk_updates x where x.organisation_id = o.id)
  or exists (select 1 from public.project_scope_versions x where x.organisation_id = o.id)
  or exists (select 1 from public.project_scope_changes x where x.organisation_id = o.id)
  or exists (select 1 from public.project_scope_decisions x where x.organisation_id = o.id)
  or exists (select 1 from public.project_budget_lines x where x.organisation_id = o.id)
  or exists (select 1 from public.project_budget_line_decisions x where x.organisation_id = o.id)
  or exists (select 1 from public.project_milestones x where x.organisation_id = o.id)
  or exists (select 1 from public.project_phase_reviews x where x.organisation_id = o.id)
  or exists (select 1 from public.project_phase_review_decisions x where x.organisation_id = o.id)
  or exists (select 1 from public.project_review_links x where x.organisation_id = o.id)
  or exists (select 1 from public.project_task_dependencies x where x.organisation_id = o.id)
  or exists (select 1 from public.project_task_checklist_items x where x.organisation_id = o.id);

-- Whether the company uses Simple project tools (true for an unknown company: the stricter side).
create function private.projects_simple(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select o.project_tools = 'simple' from public.organisations o where o.id = p_organisation_id
  ), true)
$$;

revoke all on function private.projects_simple(uuid) from public, anon;
grant execute on function private.projects_simple(uuid) to authenticated, service_role;

-- Sets Simple or Advanced project tools: an owner or a super admin whose role shows Settings, on
-- screen only. Audited as company.project_tools_changed; nothing else changes.
create function private.set_project_tools(p_organisation_id uuid, p_mode text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_before text;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Project tools are changed in Settings, not through Lira.' using errcode = 'MLJS0';
  end if;
  if v_uid is null or p_organisation_id is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.packs::text[] && array['owner', 'super_admin']
  ) then
    raise exception 'Only an owner or a super admin changes project tools.' using errcode = '42501';
  end if;
  if private.member_area_hidden(p_organisation_id, v_uid, 'settings') then
    raise exception 'This part of the app is hidden for your role (settings). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
  if p_mode is null or p_mode not in ('simple', 'advanced') then
    raise exception 'Choose Simple or Advanced.' using errcode = '22023';
  end if;

  select o.project_tools into v_before
  from public.organisations o
  where o.id = p_organisation_id
  for update;

  if v_before = p_mode then
    return jsonb_build_object('project_tools', p_mode, 'changed', false);
  end if;

  update public.organisations o set project_tools = p_mode where o.id = p_organisation_id;

  perform private.log_audit_impl(
    p_organisation_id, 'company.project_tools_changed', 'organisations', p_organisation_id,
    jsonb_build_object('project_tools', v_before), jsonb_build_object('project_tools', p_mode),
    null
  );
  return jsonb_build_object('project_tools', p_mode, 'changed', true);
end;
$$;

revoke all on function private.set_project_tools(uuid, text) from public, anon;
grant execute on function private.set_project_tools(uuid, text) to authenticated;

create function public.set_project_tools(p_organisation_id uuid, p_mode text)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_project_tools(p_organisation_id, p_mode)
$$;

revoke all on function public.set_project_tools(uuid, text) from public, anon;
grant execute on function public.set_project_tools(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Advanced writes refused while Simple (MLJS1)
-- ---------------------------------------------------------------------------------------------

-- One BEFORE INSERT OR UPDATE row trigger on each advanced table. "Mark done" (below) writes its
-- review and approval with a transaction-local setting naming that review, which only it sets.
create function private.projects_simple_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_review text;
begin
  if not private.projects_simple(new.organisation_id) then
    return new;
  end if;
  if tg_table_name in ('project_phase_reviews', 'project_phase_review_decisions') then
    -- NEW's fields are read in separate branches: each table has only its own.
    if tg_table_name = 'project_phase_reviews' then
      v_review := new.id::text;
    else
      v_review := new.review_id::text;
    end if;
    if tg_op = 'INSERT'
      and coalesce(current_setting('metalira.simple_stage_review', true), '') = v_review then
      return new;
    end if;
    -- A client accepting a stage check by link has no signed-in user: refused while Simple too.
    if tg_table_name = 'project_phase_review_decisions' then
      if new.route = 'client_link' then
        raise exception 'This link can''t be used.' using errcode = 'MLJS1';
      end if;
    end if;
  end if;
  -- Writes with no signed-in user (migrations, the secret key's set-up) pass, as the area guards.
  if coalesce(private.session_uid(), auth.uid()) is null then
    return new;
  end if;
  -- Security review L1: ticking an item left from Advanced (only its done stamp changes) stays
  -- allowed, so the worker app and My tasks keep working; adding or changing items is refused.
  if tg_table_name = 'project_task_checklist_items' and tg_op = 'UPDATE' then
    if (to_jsonb(new) - array['done_at', 'done_by']) = (to_jsonb(old) - array['done_at', 'done_by']) then
      return new;
    end if;
  end if;
  raise exception 'This is part of Advanced project tools. An owner or a super admin can turn them on in Settings, Company.'
    using errcode = 'MLJS1';
end;
$$;

revoke all on function private.projects_simple_guard() from public, anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array[
    'project_kpis', 'project_kpi_measurements', 'project_risks', 'project_risk_updates',
    'project_scope_versions', 'project_scope_changes', 'project_scope_decisions',
    'project_budget_lines', 'project_budget_line_decisions', 'project_phase_reviews',
    'project_phase_review_decisions', 'project_review_links', 'project_task_dependencies',
    'project_task_checklist_items'
  ] loop
    execute format(
      'create trigger %I before insert or update on public.%I for each row execute function private.projects_simple_guard()',
      t || '_simple_guard', t
    );
    execute format('alter table public.%I enable always trigger %I', t, t || '_simple_guard');
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. mark_project_stage_done (Simple only)
-- ---------------------------------------------------------------------------------------------

-- Marks a stage (8.1's phase) done in one step: 8.5's review and its approval by the same person,
-- so its amount (8.5's milestone in force, if any) goes to Unbilled exactly once. The phase's own
-- status becomes done. p_note is optional (3 to 1,000 characters of plain text when given).
create function private.mark_project_stage_done(
  p_organisation_id uuid,
  p_project_id uuid,
  p_phase_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_project public.projects%rowtype;
  v_state text;
  v_milestone uuid;
  v_amount bigint;
  v_note text;
  v_review uuid := gen_random_uuid();
  v_bill_description text;
  v_bill_site uuid;
  v_membership uuid;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'A stage is marked done on the project page, not through Lira.' using errcode = 'MLJS0';
  end if;
  perform private.assert_project_runner(p_organisation_id, v_uid);
  v_project := private.project_milestone_lock(p_organisation_id, p_project_id);
  -- Money review L2: the company row FOR SHARE, so a switch (set_project_tools locks it FOR
  -- UPDATE) can't interleave with this one-person path.
  perform 1 from public.organisations o where o.id = p_organisation_id for share;
  if not private.projects_simple(p_organisation_id) then
    raise exception 'Your company uses Advanced project tools: ask for a stage check instead.'
      using errcode = 'MLJS2';
  end if;
  if p_phase_id is null or not exists (
    select 1 from public.project_phases ph
    where ph.organisation_id = p_organisation_id and ph.project_id = p_project_id and ph.id = p_phase_id
  ) then
    raise exception 'Choose one of this project''s stages.' using errcode = 'MLMS7';
  end if;
  if not (
    private.project_scope_decider(p_organisation_id, v_project.manager_membership_id, v_uid)
    or exists (
      select 1 from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = v_uid
        and m.packs::text[] && array['ops_manager']
    )
  ) then
    raise exception 'Only the project''s manager, an owner, a super admin or an operations manager marks a stage done.'
      using errcode = 'MLJS4';
  end if;
  v_state := private.project_phase_review_state(p_organisation_id, p_phase_id);
  if v_state = 'approved' then
    raise exception 'This stage is done already.' using errcode = 'MLJS3';
  end if;
  if v_state = 'waiting' then
    raise exception 'A stage check from Advanced project tools waits on this stage. Turn Advanced on in Settings, Company, to decide it.'
      using errcode = 'MLJS3';
  end if;
  if (
    select count(*) from public.project_phase_reviews r
    where r.organisation_id = p_organisation_id and r.phase_id = p_phase_id
  ) >= 50 then
    raise exception 'A stage has at most 50 checks.' using errcode = 'MLMS7';
  end if;
  v_milestone := private.project_milestone_in_force(p_organisation_id, p_phase_id);
  if v_milestone is not null and exists (
    select 1 from public.project_milestones m
    where m.id = v_milestone and m.contract_id is distinct from v_project.contract_id
  ) then
    raise exception 'The project''s contract changed since this stage''s amount was set. Set the amount again.'
      using errcode = 'MLMSF';
  end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null then
    v_note := 'Marked done.';
  else
    v_note := private.project_log_text(p_note, 3, 1000,
      'Say what was done in 3 to 1,000 characters of plain text, without web addresses or personal numbers.',
      true, true);
  end if;
  v_membership := private.project_scope_membership(p_organisation_id, v_uid);

  perform set_config('metalira.simple_stage_review', v_review::text, true);
  insert into public.project_phase_reviews (
    id, organisation_id, project_id, phase_id, milestone_id, note, manager_at_request,
    requested_by, requested_by_membership_id
  ) values (
    v_review, p_organisation_id, p_project_id, p_phase_id, v_milestone, v_note,
    v_project.manager_membership_id, v_uid, v_membership
  );
  select f.description, f.site_id into v_bill_description, v_bill_site
  from private.project_review_bill_facts(p_organisation_id, v_review) f;
  insert into public.project_phase_review_decisions (
    organisation_id, project_id, review_id, decision, route, reason, decided_by,
    decided_by_membership_id, decided_on, bill_description, bill_site_id
  ) values (
    p_organisation_id, p_project_id, v_review, 'approved', 'manager', null, v_uid,
    v_membership, private.org_today(p_organisation_id), v_bill_description, v_bill_site
  );
  perform set_config('metalira.simple_stage_review', '', true);

  update public.project_phases ph set status = 'done'
  where ph.organisation_id = p_organisation_id and ph.id = p_phase_id and ph.status <> 'done';

  select m.amount_kobo into v_amount from public.project_milestones m where m.id = v_milestone;
  perform private.log_audit_impl(
    p_organisation_id, 'project_stage.marked_done', 'project_phases', p_phase_id,
    null,
    jsonb_build_object(
      'project_id', p_project_id, 'review_id', v_review, 'milestone_id', v_milestone,
      'amount_kobo', v_amount::text
    ),
    null
  );
  return jsonb_build_object(
    'review_id', v_review, 'milestone_id', v_milestone, 'billed', v_milestone is not null
  );
end;
$$;

revoke all on function private.mark_project_stage_done(uuid, uuid, uuid, text) from public, anon;
grant execute on function private.mark_project_stage_done(uuid, uuid, uuid, text) to authenticated;

create function public.mark_project_stage_done(
  p_organisation_id uuid,
  p_project_id uuid,
  p_phase_id uuid,
  p_note text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.mark_project_stage_done(p_organisation_id, p_project_id, p_phase_id, p_note)
$$;

revoke all on function public.mark_project_stage_done(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.mark_project_stage_done(uuid, uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. add_project_stage (money review M1): a stage and its amount in one transaction
-- ---------------------------------------------------------------------------------------------

-- Adds a stage (8.1's save_project_phase) and, when an amount is given, its amount (8.5's
-- set_project_milestone, the service type's own WHT rate) in one call: both or neither. Every
-- check is the two functions' own (roles, area, project, MLMS3, MLMS4, MLMSG).
create function private.add_project_stage(
  p_organisation_id uuid,
  p_project_id uuid,
  p_name text,
  p_amount_kobo text default null,
  p_service_type text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_phase uuid;
  v_milestone jsonb;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'A stage''s amount is entered on the project page, not through Lira.' using errcode = 'MLJS0';
  end if;
  v_phase := (private.save_project_phase(p_organisation_id, p_project_id, null, p_name) ->> 'id')::uuid;
  if nullif(btrim(coalesce(p_amount_kobo, '')), '') is not null then
    v_milestone := private.set_project_milestone(p_organisation_id, p_project_id, v_phase,
      p_amount_kobo, coalesce(p_service_type, 'services'));
  end if;
  return jsonb_build_object('id', v_phase, 'milestone_id', v_milestone ->> 'id');
end;
$$;

revoke all on function private.add_project_stage(uuid, uuid, text, text, text) from public, anon;
grant execute on function private.add_project_stage(uuid, uuid, text, text, text) to authenticated;

create function public.add_project_stage(
  p_organisation_id uuid,
  p_project_id uuid,
  p_name text,
  p_amount_kobo text default null,
  p_service_type text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.add_project_stage(p_organisation_id, p_project_id, p_name, p_amount_kobo, p_service_type)
$$;

revoke all on function public.add_project_stage(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.add_project_stage(uuid, uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. project_stage_billing (money review L3): where each done stage's amount stands
-- ---------------------------------------------------------------------------------------------

-- For each approved stage check of the project with an amount: unbilled (waiting on Unbilled),
-- drafted (on a draft invoice), billed (on a posted invoice), returned (credited in full and back
-- on Unbilled, 8.7) or stopped (credited and kept off invoices, 8.7's "Don't bill again"). Project
-- readers only (42501, MLAR1); states only, no amounts or invoice numbers.
create function private.project_stage_billing(p_organisation_id uuid, p_project_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.assert_project_reader(p_organisation_id, private.session_uid());
  return coalesce((
    select jsonb_agg(jsonb_build_object('phase_id', r.phase_id, 'review_id', r.id, 'state',
      case
        when exists (
          select 1 from public.project_milestone_billing_stops b
          where b.organisation_id = r.organisation_id and b.review_id = r.id
        ) then 'stopped'
        when exists (
          select 1 from public.invoice_line_sources s
          join public.invoices i on i.organisation_id = s.organisation_id and i.id = s.invoice_id
          where s.organisation_id = r.organisation_id and s.kind = 'project_milestone'
            and s.phase_review_id = r.id and s.stands and i.lifecycle = 'draft'
        ) then 'drafted'
        when exists (
          select 1 from public.invoice_line_sources s
          where s.organisation_id = r.organisation_id and s.kind = 'project_milestone'
            and s.phase_review_id = r.id and s.stands
        ) then 'billed'
        when private.project_milestone_returned(r.organisation_id, r.id) then 'returned'
        else 'unbilled'
      end))
    from public.project_phase_reviews r
    join public.project_phase_review_decisions d on d.review_id = r.id and d.decision = 'approved'
    join public.project_milestones m on m.organisation_id = r.organisation_id and m.id = r.milestone_id
    where r.organisation_id = p_organisation_id and r.project_id = p_project_id and not m.removed
  ), '[]'::jsonb);
end;
$$;

revoke all on function private.project_stage_billing(uuid, uuid) from public, anon;
grant execute on function private.project_stage_billing(uuid, uuid) to authenticated;

create function public.project_stage_billing(p_organisation_id uuid, p_project_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.project_stage_billing(p_organisation_id, p_project_id)
$$;

revoke all on function public.project_stage_billing(uuid, uuid) from public, anon;
grant execute on function public.project_stage_billing(uuid, uuid) to authenticated;
