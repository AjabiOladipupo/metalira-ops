# Phase 8: Projects

Owner brief (10 Dec 2026): "a standard and proper project manager module that can be used for a wide range of project
operations and business operation tasks, both digital projects and physical projects", with Lira as a project management
assistant: "the user can discuss scope of a project, and Lira can provide a plan, scope, KPI, metric etc. Costing where
needed is added physically by the project manager or operations manager."

Status: **plan agreed by the owner (10 Dec 2026)** with the four decisions below; **merge approval given 11 Dec 2026**
(owner: "Start Phase 8, merge approved"). Slices 8.0 to 8.6 are merged (PRs #192 to #198); 8.7 sign-off is below, with
the whole-phase money and security review's fixes added as they land (PR #199, merged). 8.8 builds the owner's answers
to the Phase 8 open questions (11 Dec 2026), below.

Scope from `docs/BUILD_PLAN.md` (Phase 8: projects, phases, sub-jobs, KPIs, phase review and approval, milestone
billing), `docs/PRODUCT.md` item 10 and `docs/DATA_MODEL.md` "Projects (Phase 8)", widened by the owner's brief.

## Done when

1. Approving a phase review adds its milestone to unbilled work (BUILD_PLAN).
2. A Lira conversation about a project's scope ends in a plan card; confirming it creates exactly the ticked scope
   items, phases, tasks, KPIs, metrics and risks, with no amounts (fixture `fixtures/lira/projects.md` with replays).
3. A project's budget versus actual adds up, to the kobo, to its budget lines and to the costs, materials and labour
   tagged to it.

## Owner decisions (10 Dec 2026)

1. **Who runs projects:** a new **Projects** role pack (CR.1 packs), given to anyone (for example a project manager
   custom role), plus owner, super admin, admin and ops manager. Finance reads budgets.
2. **Worker tasks:** workers see their own project tasks in the worker app from the start (slice 8.1): view and mark
   done.
3. **Phase sign-off:** the project manager approves a phase review; optionally the client accepts online through a
   signed-out link, as quotes do (FP). Either way the milestone goes to unbilled work.
4. **Timing:** after Phase 7.

## What a project is

- **Physical** (sites, crews, materials, shifts) or **digital** (deliverables, no site); a client project (billable)
  or **internal** (a business operations task, an office move). Client, contract and site are optional.
- Sector templates give a starting set of phases and tasks; everything is editable.
- Costing is entered by a person (project manager or ops manager). Lira never sets costs, budgets or milestone amounts.

## Slices

| Slice | What it builds |
|---|---|
| 8.0 Projects core | `projects` (kind physical or digital, client, contract and site optional, owner, dates, status), project members, the Projects pack, the CR.4 area, a `project` tag on costs (7.1), materials (7.2) and work units. Replaces the placeholder `/app/projects`. |
| 8.1 Phases and tasks | Phases, tasks (assignee: a member or a worker, deadline, priority, status, dependencies, checklist); list, board and timeline views; "My tasks" for managers and, in the worker app, for workers (view, mark done); overdue reminders by email and inbox. |
| 8.2 Scope and change control | A scope statement (deliverables, in and out of scope, acceptance criteria) as dated versions; scope changes are requests the project manager or owner approves; nothing edited after the fact. |
| 8.3 KPIs, metrics, risks | KPIs (target, unit, direction), insert-only measurements with a red, amber or green status; a risks and issues log. |
| 8.4 Budget and costing | Budget lines entered by the project manager or ops manager; actuals from costs, materials and labour (7.0); variance by line and phase. |
| 8.5 Phase review and milestone billing | A phase review with sign-off and the optional client accept link; approval adds the milestone to unbilled work. |
| 8.6 Lira project assistant | Discuss a project; Lira drafts scope, phases, tasks, KPIs, metrics, risks and a status report as a pick card (tick what to keep; nothing created until Confirm); reads for overdue tasks, off-track KPIs and budget versus actual (pay hidden as on screen). Never amounts. Tests use recorded replays only. |
| 8.7 Sign-off | Whole-phase money and security review, done-when fixtures, phase check. |
| 8.8 Owner follow-ups | The owner's answers of 11 Dec 2026: notices for scope changes and off-track KPIs, budget approval by a second person, who sees project labour, Lira drafting a scope change request, and the accountant's answer on VAT for stage payments. |

## What 8.0 built

Branch `slice/8-0-projects-core`. Migrations `20261211090000_projects_pack_enum.sql` (the `projects` enum value
only: a new enum value can't be used in the transaction that adds it, as CR.1's) and
`20261211100000_projects_core.sql`.

- **The Projects pack** (owner decision 1): `projects` is a pack on custom roles, never a membership kind
  (`memberships_role_not_projects`). A role adds it beside at least one of the five other packs
  (`custom_role_clean_packs`, 22023; the same check in `customRolePacksRefusal`), so its holders stay managers
  (Home, Team, Lira unchanged). Runners are `private.project_runner_packs()` = owner, super admin, admin, ops
  manager and Projects (`PROJECT_RUNNERS`); readers add Finance (`PROJECT_READERS`). The CR.4 area `projects`
  already existed; the Projects nav item now opens to the readers.
- **`projects`** (the table 1.3 made for mapping, widened): `project_type` client or internal (a client project
  has a client, an internal one none), `kind` physical or digital, optional `contract_id` and `site_id` (the
  client's own, never a "No fixed site" placeholder; an office for an internal project; none for a digital
  one), `manager_membership_id`, `description`, `start_date`, `target_date` and `status` (planning, active, on
  hold, done, cancelled; existing rows became active). A trigger (`projects_before_write`, ENABLE ALWAYS) keeps
  the client and type as first set (MLPJ1) and checks the contract (MLPJ2) and site (MLPJ3) for every writer.
  Internal project names are unique in the company (MLPJ7); client project names per client, as before.
- **`project_members`**: managers of the company working on a project, added once and removed once
  (`removed_at`, `removed_by`), never edited or deleted (MLPJA, ENABLE ALWAYS), audited, at most 50 at a time
  (MLPJ5). RLS read as projects; no write grants; isolation registry row.
- **Project tags**: a nullable `project_id` on `cost_entries` (a reversal copies its original's), on
  `stock_movements` (issues and returns only, MLSK7) and on `work_units` (which already had the column).
  `log_cost_entry`, `record_cost_entry_with_evidence` and `record_stock_movement` take `p_project_id` (restated
  whole); a project tag is refused on a missing or cancelled project (MLPJ8) or for a role hiding Projects
  (MLAR1). Work Units are tagged by `set_project_work`: the approved units at the project's site (or under its
  contract when it has no site) in a date range of up to a year ending today, only untagged ones, at most
  5,000 (MLPJ9); untag takes back only this project's. The Work Unit guard (`work_units_guard`, restated whole)
  lets only that function change only `project_id`, through a transaction-local setting.
- **Writes** through definers granted to signed-in members: `save_project`, `set_project_member`,
  `set_project_work`; reads `project_people` (managers by name, no contact details) and `project_work_summary`
  (days, people, minutes, overtime and jobs, never pay). Every row change is audited by the row triggers.
- **Pages**: `/app/projects` lists projects with tiles (projects, open, past target date, done), a status
  filter and the Add a project form; `/app/projects/[id]` shows the overview and edit form, members, the work
  tagged (with Tag work), and the costs and materials tagged to it as Costs and Stores show them (only for
  roles that read those pages). The Costs form and the Stores issue and return form offer an optional project.
- **Lira**: none until 8.6. Registry entries `projects.create`, `projects.update`, `projects.set_member` and
  `projects.set_work` are `agent: false`. The `costs.log` and `stock.issue` cards refuse a project tag.
- **Tests**: `tests/unit/projects/projects.test.ts`, `tests/rls/projects.test.ts`, the isolation registry
  (`tests/rls/tables/zzzzzzzzzzzzzzzz_projects.ts`), nav, custom role and Lira card tests updated.

**Review fixes (11 Dec 2026)** (same migration, not yet in production):

- L1: `set_project_work` checks the tag condition again on each row it updates (`project_id is null` to tag,
  `= this project` to untag) and returns the rows it changed, so two calls for different projects at one site
  never overwrite each other (two-connection RLS test).
- L2: untag takes back this project's work in the date range wherever it is, so tags left after the project's
  site or contract changed can be removed (RLS test).
- L3: workers no longer read the `projects` table (its worker branch is gone from `projects_select`); they read
  their own projects' id, name and client through `my_project_names`, which the worker app's Me page uses.
- L4: members lose the direct rename grant (`update (name)`) and `projects_update`; renames go through
  `save_project`. The column insert grant (owner, admin, HR) stays because the people import
  (`commit_import_batch`, security invoker) adds the file's new client projects as the person committing it.
  `projects_before_write` now gives every new or renamed project save_project's name rule (2 to 120 characters,
  plain text, no personal numbers, 22023), and the import holds back a row whose new project name breaks it.
- The `project_members` isolation registry attacks with a real project id.

**Claude defaults under the owner's delegation, 11 Dec 2026** (for the owner to confirm or change):

1. The Projects pack is not owner-only: owners and super admins add it to a custom role.
2. The Projects pack only sits beside another pack (most likely line manager), so its holders stay managers.
3. Projects-pack holders run every project in the company, not only the ones they manage or are members of.
4. HR and line managers keep reading the projects list for mapping, as before 8.0; Finance reads projects.
5. Members are managers of the company (any manager pack or Projects); workers come with tasks in 8.1.
6. A project's client and type are set once and never change; a new project is made instead.
7. Any status change is allowed (a cancelled project can be reopened), and each is audited.
8. A cancelled project takes no new costs, stock or work; done ones still do (late invoices and returns).
9. Stock names a project on issues and returns only.
10. Work is tagged by date range at the project's site, or under its contract when it has no site; work already
    on another project stays there.
11. A project has no placeholder site; a digital project has no site; an internal project's site is an office.
12. Mapping pickers (people, imports, Lira onboarding) offer only client projects; internal projects are never
    mapped.
13. The manager defaults to the person who adds the project.

## What 8.2 built

Branch `slice/8-2-scope`. Migration `20261211120000_project_scope.sql`. No amounts anywhere.

- **`project_scope_versions`**: a project's scope statement (deliverables, in scope, out of scope, acceptance
  criteria) as numbered, dated versions. Version 1 is the first statement, written directly by someone who runs
  projects (`set_project_scope`, once: MLSC2); every later version comes from an approved change request, and only
  from one (the table checks `(version = 1) = (change_id is null)`).
- **`project_scope_changes`**: a change request raised by a runner (`raise_project_scope_change`) against the
  version in force (MLSC7): what changes, the reason, an impact note and the whole proposed statement, which must
  differ from the base (MLSC8).
- **`project_scope_decisions`**: one decision per request (`decide_project_scope_change`, MLSC6): approved or
  rejected by the project's manager, an owner or a super admin (MLSC5), never by the person who raised it (MLSC4);
  or withdrawn by the person who raised it (MLSCA). Approval inserts the next version from the request in the same
  transaction, only while the request's base is still the version in force (MLSC7).
- All three tables are insert-only for every writer, the table owner included (`project_scope_guard`, ENABLE
  ALWAYS, MLSC1), audited by the row trigger, read under RLS by the project readers (owner, super admin, admin, ops
  manager, Projects, Finance) with the CR.4 restrictive Projects policy and `area_tables` rows. Members hold no
  write grants; the definers check the runner role and the Projects area (42501, MLAR1). Scope text keeps line
  breaks and refuses markup, web addresses and personal numbers (22023) and amounts (MLSC9).
- **Read**: `project_scope_history` (project readers): versions and requests newest first, with names only (no
  contact details), whether the reader raised each request, and whether the reader decides this project's
  requests.
- **Page**: a Scope section on `/app/projects/[id]` (`src/app/app/projects/_components/scope-section.tsx`): the
  statement in force, the first-statement form, "Raise a change request" (pre-filled with the statement in force),
  change requests (waiting first) with Approve, Reject (reason needed) or Withdraw, and earlier versions.
- **Server**: `src/server/projects/scope.ts` (specs through `mutate()`, Zod, the read) and `scope-actions.ts`;
  pure helpers in `src/lib/project-scope.ts`. Registry entries `projects.set_scope`,
  `projects.raise_scope_change` and `projects.decide_scope_change` are `agent: false` (Lira's assistant is 8.6;
  Lira is never the second approver).
- **Tests**: `tests/rls/project-scope.test.ts`, the isolation registry
  (`tests/rls/tables/zzzzzzzzzzzzzzzzz_project_scope.ts`), `tests/unit/projects/scope.test.ts`,
  `tests/e2e/project-scope.spec.ts` (set, raise, withdraw at 1440px and 390px).

**Claude defaults under the owner's delegation, 11 Dec 2026** (for the owner to confirm or change):

1. Any runner writes the first statement directly as version 1; after that the scope changes only through an
   approved request, also while the project is still in planning.
2. Deciders are the project's manager (as recorded when the request was raised, review M1), an owner or a super admin (super admins as elsewhere in CR.2). Admins, ops
   managers and Projects holders who aren't the project's manager raise but don't decide. A project with no
   manager is decided by an owner or a super admin.
3. Nobody decides their own request: the manager's own request goes to an owner or a super admin. A manager who
   loses the runner packs or whose role hides Projects no longer decides.
4. Only the person who raised a request withdraws it, while it waits.
5. A rejection needs a reason; an approval or a withdrawal may give one.
6. A request carries the whole proposed statement, copied as is into the next version on approval. Several
   requests may wait at once (up to 20 a project), but only one raised against the version in force can be
   approved; the others are rejected or withdrawn and raised again.
7. The impact note is required. No amounts in any scope text: a naira, dollar, pound or euro sign, NGN, naira or
   kobo is refused (costing is the budget's, 8.4); other numbers (quantities, dates) are fine.
8. Finance and the runners read scope; HR and line managers, who read the projects list for mapping, don't.
9. A cancelled project takes no first statement, request or approval; waiting requests can still be rejected or
   withdrawn. A done project still takes changes.
10. Each part of the statement is up to 4,000 characters, deliverables required and the rest optional, with line
    breaks kept; what changes up to 500 characters; reason and impact 3 to 1,000.
11. No email or inbox notice when a request is raised or decided yet (the page shows what waits); a notice could
    follow with 8.1's reminders.

**Review fixes (11 Dec 2026)** (same migration, not yet in production):

- M1: a request records the project's manager when it is raised (`project_scope_changes.manager_at_raise`). A
  manager-based decision is accepted only from that member, so a runner who makes themselves the manager afterwards
  can't decide it (MLSC5, RLS test). Owners and super admins decide either way; a recorded manager who has since lost
  the runner packs or the Projects area no longer decides. The read gives each request its own `you_decide`.
- L1: scope text is read after NFKC. Amounts (MLSC9), the same three rules in `private.project_scope_text` and
  `src/lib/project-scope.ts`: a currency sign or word (₦, $, £, €, NGN, USD, naira, kobo, dollar, dollars); a capital
  N right before digits (N2,500,000, N 2.5m); money shorthand on a number (k written on it, as 50k; million, billion
  or bn on it or after a space). A bare m is a length (3 m of cable), never money; quantities and dates are fine.
  Claude default under the owner's delegation, 11 Dec 2026: "5 million people" is refused too.
- L2: personal numbers also count 10 or more digits joined by spaces, line breaks, dots, slashes, brackets, commas,
  low lines or dashes, after NFKC (incident text's `private.incident_long_number_pattern` and `hasLongNumber`).
  `private.has_personal_number` is not restated here.
- L3: composite keys: a change's base version, a version's change and a decision's change are of the same project,
  and an approval's version is the one made from its change.
- L4: MLSC4, MLSC5 and MLSCA are permission refusals (`forbidden`) in `src/server/projects/scope.ts`.
- L5: two-connection race tests: two approvals of one request (one wins, the other MLSC6) and two requests on one
  base approved at once (one wins, the other MLSC7).
- The app and the database are checked on the same cases (`tests/unit/projects/scope-text-cases.ts`).
## What 8.1 built

Branch `slice/8-1-phases-tasks`. Migration `20261211110000_project_tasks.sql`.

- **Tables** (RLS read as projects: owner, super admin, admin, Finance, ops manager and Projects; reminders
  without Finance; a restrictive CR.4 `projects` area policy and `private.area_tables` rows with the three
  write guards on each; no write grants, every write through a definer; every row audited by the row
  triggers; isolation registry rows):
  - `project_phases`: name, `position` (unique per project), optional dates, status not started, in progress
    or done.
  - `project_tasks`: title, notes, one assignee at most (`assignee_membership_id`, a manager on the project or
    its manager; or `assignee_worker_id`, a worker of the company not ended; MLPT3), start date, deadline,
    priority (low, normal, high, urgent), status (to do, in progress, blocked, done, cancelled), `done_at` and
    `done_by` stamped by the trigger. Never deleted (MLPT2, ENABLE ALWAYS); a task stays on its project.
  - `project_task_dependencies`: "this task waits for that one", same project; never a loop, checked by an
    ENABLE ALWAYS trigger under one lock per project for every writer, the table owner too (MLPT4); added or
    removed, never edited (MLPTA). Done is refused while a task it waits for is open (MLPT5).
  - `project_task_checklist_items`: label, position, ticked by a runner or the task's assignee.
  - `project_task_reminders`: insert-only (MLPTA, ENABLE ALWAYS), unique per task per day.
- **Writes**: `save_project_phase`, `move_project_phase`, `remove_project_phase` (only when it holds no task,
  MLPT1), `save_project_task`, `set_project_task_dependency`, `save_project_checklist_item` and
  `apply_project_template` for project runners (8.0's runner packs; MLAR1 for a role hiding Projects); a
  cancelled project takes no change (MLPT7). `set_project_task_status` and `tick_project_checklist_item` also
  let the task's assignee act (MLPT6): a manager assignee sets to do, in progress, blocked or done, never
  cancelled; a worker assignee sets done or to do only. Limits (MLPT9): 30 phases and 500 tasks a project, 20
  dependencies and 30 checklist items a task; a template adds 1 to 12 phases and up to 60 tasks, all or
  nothing.
- **Reads**: `my_project_tasks` (the caller's own tasks: as a manager unless their role hides Projects, and as
  a worker through `my_self_worker_ids`, so MC.1 linked managers too; the project's name, the phase's name,
  the task's own fields and checklist and how many tasks it still waits for; never the project's description,
  budget or other people), `project_task_workers` (readers' worker picker: name, staff ID, working).
- **Templates** (`src/lib/project-templates.ts`): cleaning contract mobilisation, security site setup, office
  move and digital delivery. Phases, tasks, priorities and checklists, dated from the project's start date;
  everything they add is ordinary and editable. General practice wording, not a legal checklist.
- **Pages**: the project page's Plan section with counts and List, Board and Timeline views (`?view=`; the
  timeline is a date-bar list that fits 390px), Add a task, Add a phase and Start from a template for
  runners; `/app/projects/[id]/tasks/[taskId]` with status, details, checklist and "Waits for"; `/app/my-tasks`
  (a page in the Projects area, linked from Home's tile and the Projects header); the worker app's Tasks
  (`/m/tasks`, from Me): the worker's own tasks, Mark done or Not done yet, checklist ticks.
- **Overdue reminders**: the daily 06:00 job (`/api/cron/query-reminders`) claims open tasks of planning or
  active projects past their deadline in the company's time zone, the day after the deadline and then every
  7 days, never twice a day (`claim_project_task_reminders`, secret key only). Workers get one inbox item and
  email per day through `notifyWorker`; managers get one email per day (`tasks-overdue.tsx`) within the
  shared manager email caps. Names and dates only.
- **Lira**: none until 8.6. Registry entries `projects.save_phase`, `.move_phase`, `.remove_phase`,
  `.save_task`, `.set_task_status`, `.set_dependency`, `.save_checklist_item`, `.tick_checklist_item`,
  `.apply_template`, `me.mark_task` and `me.tick_task_checklist` are `agent: false`. No amounts anywhere.
- **Tests**: `tests/unit/projects/tasks.test.ts` (loops, overdue and reminder cadence, board, timeline,
  templates within the database's limits, schemas, notices), `tests/rls/project-tasks.test.ts`, the isolation
  registry (`tests/rls/tables/zzzzzzzzzzzzzzzzz_project_tasks.ts`), `tests/e2e/project-tasks.spec.ts`.

**Review fixes (11 Dec 2026)** (same migration, not yet in production):

- L1: an ended worker reads no task and can't change one or tick its checklist
  (`private.my_working_worker_ids`, used by the assignee check, the status function and `my_project_tasks`).
- L2: `set_project_task_status` and `tick_project_checklist_item` take the project's lock first, then the task
  `FOR UPDATE`, and only then decide runner or assignee; a caller with no membership in the company is refused
  (42501) before any lock.
- L3: a manager taken off the project (and not its manager) keeps no task of it: they don't see it on My tasks,
  can't change it or tick it, and get no reminder (`private.project_task_manager_ok`, also requiring a manager
  pack and Projects shown). The task keeps naming them until a runner gives it to someone else or they are added
  back.
- L4: `claim_project_task_reminders(p_assignees)` claims whole people (all their due tasks, up to 20) in turns
  across companies (each company's first person, then each company's second), never a person already reminded
  that day, 1 to 100 a call. The job claims 20 people at a time, sends each batch in full before claiming the
  next, and claims nothing 35 seconds after the cron run started; whoever isn't claimed is reminded on the next
  run (`runWithinBudget`, unit tested).
- L5: `private.has_personal_number` (restated whole) and `src/lib/personal-number.ts` normalise the text (NFKC,
  Arabic-Indic digits mapped to 0 to 9) before the earlier rules, so full-width, mathematical and Arabic-Indic
  digits count; SQL and TypeScript compared in the RLS test.
- L6a: a done task can't start waiting for an open one (MLPTB, in the dependency trigger for every writer).
- L6b: the task edit form sends the task's `updated_at`; `save_project_task` refuses an edit when the task changed
  since (MLPTC), so an old page never overwrites the assignee's newer status.

**Claude defaults under the owner's delegation, 11 Dec 2026** (for the owner to confirm or change):

1. Tasks are never deleted; a runner cancels one instead. A phase is removed only when it holds no task.
2. A manager assignee is a current member of the project or its manager; a worker assignee is any worker of
   the company not ended. One assignee a task at most.
3. A worker marks their own task done or not done only; a manager assignee moves it between to do, in
   progress, blocked and done, never cancels it. Neither changes a cancelled task.
4. Done waits for every task it waits for to be done or cancelled.
5. Reminders: the day after the deadline, then every 7 days while open, for planning and active projects only
   (on hold, done and cancelled projects send none).
6. Managers have no inbox yet, so they get the reminder by email only (one a day, all their overdue tasks in
   it), plus the overdue count on My tasks and Home.
7. My tasks is a page in the Projects area, not a menu item, linked from Home and Projects.
8. A worker sees the task's own notes, the project's and phase's names, and nothing else about the project.
9. Templates add no assignees; tasks are dated from the project's start date, or left undated without one.
10. Limits: 30 phases and 500 tasks a project, 20 dependencies and 30 checklist items a task; a template up to
    12 phases and 60 tasks.
11. A cancelled project's plan is read-only.
12. Done tasks stay on My tasks and the worker app for 30 days.
13. A manager taken off a project keeps no task of it (review L3; this reverses the first build, where a
    manager kept their tasks after leaving the project).
14. Email addresses in task, phase and checklist text are left as they are; only personal numbers are refused
    (review L5).

## What 8.3 built

Branch `slice/8-3-kpis`. Migration `20261211130000_project_kpis_risks.sql`. No amounts in a KPI.

- **`project_kpis`**: a project's KPIs: name, unit, direction (higher or lower is better), target and an optional
  amber threshold. Numbers are whole thousandths (`target_milli`, `amber_milli`, as 7.2's stock quantities), never
  floats; typed as text (up to 12 digits and 3 decimals, commas allowed) and read by `private.project_kpi_milli`. The
  table checks that the amber band sits between red and green (below the target when higher is better, above it
  when lower is, MLKP4). Name, target and threshold change through `save_project_kpi`, only as the form showed the
  KPI (`updated_at`, MLKP6) and only when something changes (MLKPB); unit and direction are fixed (MLKP2, also for
  the table owner); one live name a project (MLKPE); no amount in a name or unit (MLKPC, 8.2's three rules); at
  most 30 in use a project (MLKP9). A KPI is retired once (`retire_project_kpi`), never deleted (MLKP1) or
  reopened, and a retired one takes no change or reading (MLKP5). Every change is audited (insert and update).
- **`project_kpi_measurements`**: insert-only readings (MLKP1, ENABLE ALWAYS) through
  `record_project_kpi_measurement`: dated today or earlier in the company's time zone (MLKPD), with the KPI's
  direction, target and threshold copied as they stood and the red, amber or green status. **The status rule** is
  `kpiStatus` in `src/lib/project-kpis.ts` with its SQL twin `private.project_kpi_status`: higher is better, green
  at or above the target, amber at or above the amber threshold, else red; lower is better, green at or below the
  target, amber at or below the threshold, else red; no threshold, no amber. The table checks every row's status
  against the twin (`project_kpi_measurements_status_rule`), and one case list
  (`tests/unit/projects/kpi-status-cases.ts`) runs against both. A wrong reading is corrected by a new one naming
  it (`corrects_id`, same KPI, once, MLKPA) with the reason in its note; the page shows the corrected one struck
  through and the newest reading not corrected as the one in force. At most 2,000 readings a KPI.
- **`project_risks`** and **`project_risk_updates`**: the risks and issues log. A risk or issue (kind, title,
  description) is insert-only; its state is its latest update row, each holding the whole state: status (open,
  being handled, closed), likelihood and impact (a risk) or severity (an issue), low, medium or high (MLKP7, also
  checked by the table, with the kind carried in the foreign key), owner and mitigation. `log_project_risk` writes
  the risk and update 1 (open); `update_project_risk` adds the next update with a reason (required after the
  first), only from the update the form showed (`p_expected_seq`, MLKP6) and only when something changes
  (MLKPB). The owner is a manager on the project or its manager (8.1's `private.project_task_manager_ok`, MLKP8),
  checked when set or changed. At most 200 a project and 500 updates each.
- **Who**: writers are the runners (`private.assert_project_runner`: owner, super admin, admin, ops manager and the
  Projects pack; MLAR1 for a role hiding Projects); readers are the project readers (runners and Finance) under RLS
  with the inline pack list, the CR.4 restrictive Projects policy and `private.area_tables` rows. Members hold no
  write grants; every write is a definer with an audit row from the row triggers. A cancelled project takes no
  KPI, reading, retirement, risk or update (MLKP3). Free text refuses markup, web addresses and personal numbers
  (`private.has_personal_number` and the incident long-number rule) through `private.project_log_text`.
- **Reads**: `project_kpi_overview` (KPIs in use first, each with its latest 24 readings, who recorded them by name,
  and whether each was corrected; numbers as text) and `project_risk_log` (risks and issues newest first, each with
  its latest 50 updates and the owner's name). Names only, no contact details.
- **Page**: on `/app/projects/[id]`, a KPIs section (tiles in `minmax(min(100%,220px),1fr)` with the reading in
  force, its status in words, "On track", "At risk" or "Off track", never colour alone, and the target; an off-track
  tile has the heavier border as in the prototype; per KPI, readings, Record reading, Correct it, Change the KPI
  and Retire KPI; retired KPIs folded away) and a Risks and issues section (open first, then being handled, then
  closed, the most serious first; Update with a reason; History; Log a risk or issue). Components in
  `src/app/app/projects/_components/kpi-section.tsx` and `kpi-forms.tsx`.
- **Server**: `src/server/projects/kpis.ts` (specs through `mutate()`, Zod, the reads) and `kpi-actions.ts`. Registry
  entries `projects.save_kpi`, `.retire_kpi`, `.record_kpi_reading`, `.log_risk` and `.update_risk` are
  `agent: false` (Lira's assistant is 8.6).
- **Tests**: `tests/unit/projects/kpis.test.ts` (the status rule, numbers, text, risk order, schemas, parsers),
  `tests/rls/project-kpis.test.ts` (the rule's SQL twin on the same cases, roles, refusals, cancelled project,
  insert-only for the table owner, audit rows), the isolation registry
  (`tests/rls/tables/zzzzzzzzzzzzzzzzz_project_kpis.ts`), `tests/e2e/project-kpis.spec.ts` (add a KPI, record a
  reading, log and close an issue at 1440px and 390px). The 8.2 race test now marks the losing query handled, so
  Vitest no longer reports an unhandled rejection.

**Claude defaults under the owner's delegation, 11 Dec 2026** (for the owner to confirm or change):

1. Writers are the runners only (as 8.2's first statement). A project member or a risk's owner who doesn't run
   projects records nothing here, and reads it only if their role reads projects (Finance does; HR and line
   managers don't).
2. Status words are "On track" (green), "At risk" (amber) and "Off track" (red), shown as words with the design
   system's dots (done, half-filled, signal), never red or green colour.
3. A reading exactly on the target is green; exactly on the amber threshold is amber. Without a threshold a reading
   is green or red.
4. The amber threshold is optional and must sit strictly between red and green (not equal to the target).
5. A KPI's name, target and threshold may change; each change is audited, and earlier readings keep the target
   they were measured against (copied on the reading). Unit and direction never change: add a new KPI instead.
6. KPIs are retired, never deleted or reopened; a retired KPI's name is free for a new one.
7. A KPI isn't an amount: a currency sign or word in its name or unit is refused (money goes on the budget, 8.4).
   Risk and issue text may mention money.
8. Readings are dated today or earlier (company time zone), from 2000; several readings may share a date, and the
   newest recorded is in force. A correction needs a reason and corrects one reading once.
9. Risk ratings are low, medium or high; a risk's score is likelihood × impact and an issue's severity × 3, used
   only to order the log (never stored).
10. Statuses are open, being handled and closed, in any order (a closed risk can reopen), each change with a reason.
11. The owner is optional, and must be a manager on the project or its manager when set or changed; an owner who
    later leaves the project stays named until someone changes it.
12. Limits: 30 KPIs in use a project, 2,000 readings a KPI, 200 risks and issues a project, 500 updates each; the
    page shows the latest 24 readings a KPI and the latest 50 updates a risk.
13. No notices or emails when a KPI goes off track or a risk is logged; 8.6's reads cover off-track KPIs.

### Review fixes (11 Dec 2026)

Combined money and security review of PR #196: no High. All fixed in the same migration (not yet in production).

- M1: a correction keeps the corrected reading's date, direction, target and amber threshold, so a later target change never re-colours an old month. The definer copies them from the original, a `BEFORE INSERT` trigger (`ENABLE ALWAYS`) refuses any other row (MLKPF), and the correct form shows the date read-only. RLS test included.
- L1: a decimal comma ("97,5") is refused; commas are accepted only as thousands groups, in `parseKpiNumber` and `private.project_kpi_milli` alike, with shared cases.
- L2: `z.iso.date()` and `z.iso.datetime({ offset: true })` at the server boundary; Postgres 22007 and 22008 map to "invalid".
- L3: a `BEFORE INSERT` trigger (`ENABLE ALWAYS`) refuses a reading on a retired KPI even from the table owner (MLKP5).
- L4: a risk owner must be a membership of the same company (MLKPG). A check trigger, not a foreign key, because memberships are deleted when someone leaves and the update rows are insert-only (the first owner stays readable).
- L5: owner options come from `project_risk_owner_ids` (the same `project_task_manager_ok` rule the database applies), and the forms get the company's today (`org_today`).
## What 8.4 built

Branch `slice/8-4-budget`. Migration `20261211140000_project_budget.sql`. Done-when 3 is met on the pure maths and on
the database read: `fixtures/projects/budget.json` adds up, to the kobo, to its budget lines and to the costs,
materials and labour tagged to the project (`tests/unit/projects/budget.test.ts`, `tests/rls/project-budget.test.ts`).

- **`project_budget_lines`**: a project's budget as lines of numbered versions, entered by a person only. A line is
  `labour`, `materials` or `cost` (with a 7.1 cost category of the company), an optional 8.1 phase, a description and
  `amount_kobo` (integer kobo, ₦0.01 to ₦10bn) with `currency` NGN. Insert-only for every writer, the table owner
  included (`project_budget_guard`, ENABLE ALWAYS, MLBG1): a change is the line's next version with a reason; a
  removal is a last version marked `removed` with a reason; version 1's id is the line's `line_id`. The line in force
  is its latest version unless that one is a removal. Audited by the row trigger; RLS read by the project readers
  (owner, super admin, admin, ops manager, Projects, Finance: owner decision 1) with the CR.4 restrictive Projects
  policy and an `area_tables` row; no write grants. Isolation registry row
  (`tests/rls/tables/zzzzzzzzzzzzzzzzzz_project_budget.ts`).
- **Writes** through definers for the project runners (`private.assert_project_runner`, MLAR1 for a role hiding
  Projects): `save_project_budget_line` (add, or change a line naming the version the person saw) and
  `remove_project_budget_line`. Amounts reach the database as whole kobo in text, parsed from naira at the server
  boundary (`parseNairaToKobo`). A phase with budget lines is never removed (`project_phases_budget_guard`, MLPT1, as a
  phase with tasks).
- **Read** `project_budget(organisation, project, as_of)` (project readers): the lines in force, earlier versions and
  removals, the company's active cost categories (names only, for the form) and the actuals to the month read (this
  month in the company's time zone by default; never a later one). Each part only for the roles that see it on screen
  (as 7.5's `marginsSeen`), else null and shown as "Not shown", never ₦0; the actual total and variance are null when
  any part is hidden:
  - **costs** (cost readers with Costs shown): each cost entry tagged to the project, month by month from its start
    month to the month read with 7.1's maths (`private.cost_entry_to_month`, the twin of `costMonthAmounts`: one-off
    in its month, monthly to its end month, a spread by largest remainder with the earlier months taking the extra
    kobo), reversals netted, by cost category;
  - **materials** (cost readers of 7.5's packs with Costs and Stores shown): issues to and returns from the project at
    the ledger's value with its sign turned; an equipment issue that went to costs counts there, once, unless that
    cost is reversed;
  - **labour** (pay readers with Payroll shown, `private.require_payroll_reader`: owner, super admin, Finance): each
    released regular or off-cycle payslip's `employer_cost_kobo` (7.0's actual) split once by approved minutes in the
    run's own period over every project the worker has days on (an approved Work Unit's `project_id`) and the
    untagged days, project id in "C" order and untagged last, largest remainder with ties to the earlier part
    (`private.allocate_kobo`, twin `labourSplit`); this project takes its part. Every reader also gets the approved minutes tagged to the project
    and the minutes no released run has paid yet (hours, never pay).
- **Pure** `src/lib/project-budget.ts`: `linesInForce`, `costToDate`, `costsByCategory`, `materialsActual`,
  `labourSplit`, `labourShare`, `budgetVersusActual` (rows by category with budget, actual and variance; phases with their budget;
  totals) and `projectBudgetFromSources`.
- **Page**: a Budget section on `/app/projects/[id]` (`_components/budget-section.tsx`, `budget-forms.tsx`): Budget,
  Actual and Left (or Over budget) tiles; rows by category, each with its lines and "Change or remove" for runners;
  the budget by phase; hours tagged and not yet paid; Add a budget line; earlier versions and removals. Cards, no
  table, so it fits 390px (`tests/e2e/project-budget.spec.ts` at 1440px and 390px).
- **Server**: `src/server/projects/budget.ts` (specs through `mutate()`, Zod, the read) and `budget-actions.ts`.
  Registry entries `projects.save_budget_line` and `projects.remove_budget_line` are `agent: false`: Lira never sets
  costs, budgets or amounts (8.6 reads budget versus actual only).

Refusal codes: MLBG1 never edited or deleted; MLBG2 a cancelled project; MLBG3 the category (labour, materials, or an
active cost category of the company; a change may keep the archived one it had); MLBG4 the phase isn't this
project's; MLBG5 the line changed since, was removed or wasn't found; MLBG6 the amount; MLBG7 nothing changes; MLBG8
200 lines in force a project; MLBG9 a change or removal needs a reason. 42501 the wrong role, MLAR1 Projects hidden,
22023 text or month, P0002 project not found.

**Claude defaults under the owner's delegation, 11 Dec 2026** (for the owner to confirm or change):

1. Budget categories are labour, materials and the company's own 7.1 cost categories, so each line meets its actual:
   labour against tagged labour, materials against tagged stock, a cost category against the costs logged in it.
   Several lines may share a category; the variance is shown per category with its lines under it.
2. The project runners (owner, super admin, admin, ops manager, the Projects pack) enter budget lines, as they run
   the rest of the project; Finance reads only.
3. A change is a new version with a reason, a removal a last version with a reason; nothing is edited or deleted, and
   earlier versions stay on the page. A change names the version the person saw, so an old page never overwrites a
   newer one.
4. **Variance by phase is budget only.** Costs, stock and work are tagged to a project, not to a phase (8.0), so the
   phase view shows each phase's budget and the variance is by category and in total. A phase tag on actuals would
   be a later slice (owner question below).
5. Costs count month by month to the end of the month read, as Costs shows them: a spread's later months and a
   future-dated cost count when their month comes; an open-ended monthly cost counts each month so far.
6. Labour actual is released pay only (7.0's actual), never an estimate: approved project days not yet in a released
   run show as hours waiting, with no naira, so the figure never changes once shown except when a run is released.
   Since 8.7 (review L4) a day's project tag can't change once its pay is in a released run (MLPJB), and a day approved
   again keeps its tag (review M1).
7. Who sees labour: pay readers with Payroll shown (owner, super admin, Finance). Ops managers, admins and the
   Projects pack see "Not shown" (7.5's ops manager site total is not used: a project's labour can be one or two
   people's pay). Hours tagged are shown to every reader.
8. Who sees costs and materials: as 7.5 (cost readers with Costs shown; materials also need Stores and one of
   owner, super admin, admin, Finance, ops manager). A Projects-pack holder without another such pack sees the budget
   and hours only, so the project manager may set a budget whose actual someone else reads.
9. An actual with no budget line shows as its own row, "Not budgeted", with a ₦0 budget; labour and materials rows
   show only when budgeted or spent.
10. A line is ₦0.01 to ₦10bn (as one cost entry), at most 200 lines in force a project, description 2 to 200
    characters, reason 3 to 500; amounts in descriptions are allowed (unlike scope text).
11. A cancelled project's budget is read-only; done projects still take changes (late costs).
12. A phase that has (or had) budget lines can't be removed: its history keeps naming it.

**Review fixes (11 Dec 2026, same migration; combined money and security review, no High):**

- M1: labour was split [this project, the rest] for each project apart, so a tied kobo could count for two projects.
  Each payslip is now split once over every project the worker has days on in its period and the untagged days
  (project id in "C" order, untagged last), so the parts add up to the payslip exactly; `labourSplit` is the twin.
  7.0's `private.labour_cost_split` was not changed (it splits by month, site and contract, and is in production);
  both use `private.allocate_kobo`. The fixture has three two-project slips and the RLS test checks that both
  projects' shares plus the untagged share equal the payslips.
- L1: every part stops at the end of the month read: costs by month, materials by movement date (an equipment
  issue counts as reversed only once the reversal's month has come), minutes by work date, payslips by period start.
  A payslip's share uses its whole period's minutes, so it doesn't move with the month read (Claude default under
  the owner's delegation, 11 Dec 2026). RLS test reads October, September and August.
- L2: `tests/rls/cost-entry-to-month.test.ts` compares `private.cost_entry_to_month` with `costMonthAmounts` to the
  kobo over about 10,000 generated cases (every schedule, negative amounts, spreads of 1 to 60 months, open and closed
  monthly entries, months before the start and after the end).
- L3: the history returns `history_total`; the page says "Showing the latest 300." when there are more.

**Open for the owner:** a phase tag on costs, stock and work (so phases get their own actual and variance); whether
ops managers or the Projects pack should see project labour; whether a budget should be approved (two people) before
it counts. **The last two answered 11 Dec 2026 and built in 8.8** (default 7 above is replaced: the ops manager and the
Projects pack see a total under 7.5's rule; HR no longer).

## What 8.5 built

Branch `slice/8-5-phase-review`. Migration `20261211150000_project_milestones.sql`. Done-when 1 is met on the database:
approving a phase review adds its milestone to unbilled work (`tests/rls/project-milestones.test.ts`, "done-when 1"),
and in the browser (`tests/e2e/project-milestones.spec.ts`: sign off in Plan, the line on Unbilled work).

- **`project_milestones`**: a phase's milestone as numbered versions, entered by a person only (owner decision 4: Lira
  never sets an amount). `amount_kobo` is integer kobo (₦0.01 to ₦10bn) with `currency` NGN, a `service_type` as on
  invoice lines (never `reimbursed_cost`, MLMSG) and a `wht_rate_bps` (0% to 20%; empty takes the service type's usual
  rate). Only on a client project with a contract (MLMS3); the contract is copied onto the version, and a review is
  refused if the project's contract changed since (MLMSF). A change is the next version, against the version the
  person saw, with a reason (MLMS5, MLMSC); a removal is a last version marked `removed`. Fixed while a review waits or
  once one is approved (MLMS6).
- **`project_phase_reviews`** (a request for sign-off: what was handed over, the milestone version in force, the
  project's manager at the time) and **`project_phase_review_decisions`** (one row a review, unique: `approved`,
  `returned` with a reason, or `withdrawn` by the requester only, MLMSB; route `manager` or `client_link`). One review
  waits at a time and none after approval (MLMS7); decided once (MLMS8); at most 50 reviews a phase. **Two people**:
  nobody decides a review they asked for (MLMS9); only the manager recorded at the request, an owner or a super admin
  decides (MLMSA). A cancelled project takes no review (MLMS2).
- **`project_review_links`**: the client's accept link. `token_hash` is sha256 of an HMAC secret derived on the server
  from the link id (as FP.3's cancel link; the token is never stored), 14 days, at most 5 a review (MLMSD); a newer link
  ends the older one; single use (the decision row is unique). Members read the link's dates, never its hash (column
  grant). Issued only by someone who may decide the review and didn't ask for it.
- All four tables are insert-only for every writer, the table owner included (guard triggers ENABLE ALWAYS, MLMS1),
  audited (row trigger; links by a named `project_review_link.issued` row without the hash), RLS read by the project
  readers (owner, super admin, admin, ops manager, Projects, Finance) with the CR.4 Projects policy and `area_tables`
  rows; no write grants. A phase with a milestone or review is never removed (MLPT1). Isolation registry
  `tests/rls/tables/zzzzzzzzzzzzzzzzzzz_project_milestones.ts`.
- **Functions** (runners through `private.assert_project_runner`): `set_project_milestone`, `remove_project_milestone`,
  `request_project_phase_review`, `decide_project_phase_review`, `issue_project_review_link`, and the read
  `project_phase_review_overview` (each phase's milestone, its last 20 versions, its last 20 reviews with whether the
  reader decides, the link's dates and the invoice it is on). Signed out, through the server's secret key only:
  `project_review_link_lookup`, `accept_project_review_by_link` (one generic refusal, MLMSE, for any link that can't be
  used) and the limiter `project_review_link_attempt_allowed` (fails closed).
- **Billing**: `private.billable_milestone_items` and `billable_milestone_inputs` (owner, admin, Finance, ops manager
  showing Unbilled or Invoices; waiting ones only to roles showing Projects). An approved milestone is one VAT-able
  line, unit `milestone`, quantity 1, at the amount entered, on the project's contract and its site when the site is on
  the contract, dated the approval day kept inside the contract's go-live and end dates; it waits while the contract
  isn't live. VAT and WHT follow the contract's invoice rules (no new tax rule). `invoice_line_sources` gains
  `phase_review_id` and kind `project_milestone` with a unique index (billed once). `write_invoice_draft_lines`,
  `post_invoice` and `post_credit_note` restated from 7.4 keeping every line: the milestone checked against the queue at
  draft (MLIN7, MLIN8) and again at posting (MLIN9); a credit note over the whole line returns it to the queue.
- **App**: Plan on the project page has "Phase sign-off and milestones": per phase the milestone (`formatNaira()`), set,
  change or remove it, its history, ask for sign-off, Sign off or Return, Withdraw, and a client link to copy
  (`/phase-review/accept/<token>`, signed out, no-referrer, noindex; opening it changes nothing, "Accept this phase"
  does). Unbilled work shows milestones as lines and the ones waiting for their contract. A milestone line's credit note
  says it goes back to the queue. Sentry scrubs the link's path. Registry entries `projects.set_milestone`,
  `remove_milestone`, `request_review`, `decide_review`, `issue_review_link` and the public `accept_review_link`, all
  `agent: false`. Pure code: `src/lib/billing/milestones.ts`, `src/lib/project-milestones.ts`; tests
  `tests/unit/billing/milestones.test.ts`, `tests/unit/projects/milestones.test.ts`.

**Claude defaults under the owner's delegation, 11 Dec 2026** (the owner may change any):

1. A phase can be signed off without a milestone; nothing is billed.
2. Sign-off doesn't change the phase's status.
3. The person who set the milestone may sign it off; only the requester may not. Admin counts as a project runner.
4. The public page shows the company's, project's and phase's names, what was handed over and the amount before VAT;
   no person's name, contact or number. No client name is collected on accept.
5. One generic answer for a link that is wrong, used, ended, expired or over a limit.
6. The link is shown only to people who may decide the review, worked out from its id, never stored; 14 days, 5 a
   review; limits 60 page views and 30 accepts an hour an address, 10 tries an hour a link.
7. Bill date: the approval day, kept inside the contract's dates. Description "Milestone: <phase>, <project>".
8. Service type default: consultancy (5% WHT) for a services company, else services (2%), editable.
9. Set, remove and decide are registry kind `money`.

**For the accountant (gap, docs/RULES_NIGERIA.md not changed):** the tax point for stage payments (whether VAT is due
at sign-off, at invoice or at payment) is not confirmed; the app invoices on the normal rules when a person drafts it.
**Answered 11 Dec 2026: VAT is due per stage billed** (docs/RULES_NIGERIA.md "Accountant's answer (11 Dec 2026)"; no
change, see 8.8).
The e2e spec runs in CI only (the worktree's symlinked `node_modules` can't build locally).

### Review fixes (11 Dec 2026)

Combined money and security review of PR #198 (no High), in the same migration:

- **M1**: the queue, the draft check and the posting check filter on the bill date (`coalesce(bill_date, approval
  day) <= up to`), so a milestone approved after its contract ended bills in the contract's last period and posts.
- **M2**: MLMSF is checked again at the approval and when a client link is made; a contract change ends a link already
  sent (the page says "closed", Accept gives the generic MLMSE).
- **L1**: a link works only while the member who made it still signs the review off
  (`private.project_review_link_usable`, used by the page and by Accept).
- **L2**: a client's acceptance names who made the link it used ("through a link made by <name>") on the project page
  and in the invoice line's source note. That note is printed with the line, so the name reaches the client's
  invoice: a member of the company's own staff, never a contact detail.
- **L3**: `project_phase_review_overview` returns the billing invoice's number and state only to owner, super admin,
  admin, Finance and ops manager showing Invoices or Unbilled.
- **L4**: an approval records what it bills (`bill_description`, `bill_site_id` on the decision, worked out by
  `private.project_review_bill_facts`), so a later rename of the project or phase, or a site change, never blocks
  posting.
- **L5**: with no client address from the platform, the page and Accept ask to try later instead of sharing one
  rate-limit bucket. This applies on Vercel, which always sets the address; off Vercel (local and CI runs, where
  nothing sets it) every visitor is the same machine and shares one local bucket.
- **L6**: the link's secret is an HMAC derived from the PII encryption key (`derivePiiSubkey("project-review-accept")`,
  server only), as FP.3's cancel link. Rotating that key ends every open client link; the decider makes a new one.
- **L7**: tests in `tests/rls/project-milestones-fixes.test.ts`: MLMSF at approval, link and Accept; the after-end-date
  case drafted and posted; two drafts at once on two connections bill it once; a part credit keeps it billed and a
  second part credit clearing the line returns it; the link maker demoted; the link maker's name; the invoice hidden
  from a Projects-only role; a rename after approval.
## What 8.6 built

Branch `slice/8-6-lira-projects`. No migration. Done-when 2 is met on recorded replays: `fixtures/lira/projects.md`
(21 questions with answer and refusal rows) and `fixtures/lira/recordings/projects.json` are graded by
`tests/unit/lira/eval.test.ts`; `tests/rls/lira-project-plan.test.ts` shows on the real database that Confirm creates
exactly the ticked items. No live model run was made while building; the main session runs the one live check the
owner approved (`LIRA_EVAL_FILES=projects.md`, `LIRA_EVAL_DRY=1` selects the 21 questions and calls nothing).

- **Card `projects.plan`** (`src/server/projects/lira-plan.ts`, `src/server/lira/project-cards.ts`): a pick card.
  The person names a project (by name; the client only when two share a name) and Lira drafts scope lines, phases,
  tasks, KPIs, KPI readings and risks or issues as rows. Nothing is created until Confirm, and Confirm creates exactly
  the ticked rows, in the order scope, phases, tasks, KPIs, readings, risks, each through the screen's own 8.1, 8.2
  and 8.3 spec as the signed-in person (`mutate()`, Zod, RLS, the database's own refusals, audit rows). The ticked
  scope lines are one `set_project_scope` (version 1). One audit row `projects.lira_plan_run` holds counts only.
  - **No amounts:** the card's input has no money field, any key meaning money (budget, amount, cost, price, rate,
    fee, milestone, pay, invoice and the like), at any depth, is refused with "Lira never puts amounts on a project
    plan. A person enters costs, budgets and milestone amounts on the project page.", and any text holding a naira
    amount is refused too. KPI units are never a currency.
  - **No people, no decisions:** no assignee, owner, member or checklist; any key naming a person, an approval, a
    review or a decision is refused. Lira never approves a phase review or a scope change.
  - **Pins:** each row carries a pin over its own words and what it depends on (the project and its status, the scope
    version, the phase or KPI it names and when that KPI changed). Every pin is checked against one read before any
    write; a row whose pin moved is "changed since the card was made" and not added. The preview refuses when any pin
    moved since prepare.
  - Its registry action always refuses (`src/server/projects/lira-plan-actions.ts`): on screen the items are added
    one at a time on the project page.
- **Reads** (`src/server/lira/reads/projects.ts`, area Projects, link `/app/projects`):
  - `projects.status`: the project list, or one project's facts (phases, task counts, overdue and due in 7 days,
    KPIs, open risks, the scope version, the manager's name). Lira writes the status report in its answer from these;
    nothing is saved.
  - `projects.overdue_tasks`: open tasks past their deadline, latest first, with the phase and who each is for (a
    name).
  - `projects.kpis_off_track`: KPIs judged on their latest reading, red then amber, with counts on track and with no
    reading yet.
  - `projects.budget`: 8.4's budget versus actual for one project through `budgetVersusActual`, each part only as the
    role sees it on screen: hidden parts and totals are "Not shown", never ₦0; labour hours tagged and not yet paid
    for every reader.
- **Who:** the project runners and readers as on screen. `Capability.packs` (new) lets the Projects pack's holders
  see the project tools, filtered by packs, areas and modules as every Lira tool (`capabilityPacks` in
  `src/server/lira/tools.ts` and `cards.ts`). The card for owner, super admin, admin, ops manager and the Projects
  pack; the reads for the project readers (Finance too); HR and line managers are not offered them.
- **Prompt:** one Projects line (offer the plan card; never amounts, people or approvals; the status report from the
  status read, nothing saved).
- **Live harness:** `LIRA_EVAL_FILE` and `LIRA_EVAL_FILES` accept a file name with or without `.md`.
- **Tests:** `tests/unit/lira/projects.test.ts` (registry, reads, prepare refusals, preview and Confirm with fake
  writers), the eval replays, the card table tests in `cards.test.ts` and `tools.test.ts`, and the RLS test above
  (Finance not offered, another company's project not found, unticked items never written, a renamed phase writes
  nothing).

**Claude defaults under the owner's delegation, 11 Dec 2026** (for the owner to confirm or change):

1. The Projects pack's holders get the project reads and the plan card, as they run projects on screen.
2. Scope is drafted only while a project has no scope statement (version 1). After that the card refuses: a change
   is raised on screen and approved by a different person (8.2).
3. No assignees, owners, checklists or "waits for" links on the card: a person sets them on the project page.
4. The status report is an answer, not a stored document.
5. Cancelled and done projects are refused.
6. A KPI reading is for today or earlier, today by default, and has no note.
7. A phase or KPI with the same name as one the project has, or another row on the card, is refused.
8. At most 30 rows a card; task notes and risk descriptions up to 80 characters, a mitigation up to 60, phase and KPI
   names up to 60.
9. A task whose new phase is unticked is added without a phase, with a note; a reading whose new KPI is unticked is
   not added.
10. When one row is refused at Confirm the others still go ahead and the refusal is shown on its row; a failure
    before anything is added stops the card.
11. Reads cover at most 20 projects and 40 rows; budget "Left" reads "None: over budget" when over.

**Review fixes (11 Dec 2026, combined review of PR #197, no High or Medium; no migration):**

- L1: the Projects line is in the manager prompt only, not the crew supervisor's; `projects#20` records a supervisor
  asking for a project task and Lira saying it can't, with no project tool offered.
- L2: an amount could ride in a KPI's target or reading through a money unit. The card now refuses (Lira only; a
  person may still set such a KPI on screen) a KPI whose unit is N, N'000, NGN, naira, kobo, k, m, bn, million or
  thousand, or whose name holds spend, budget, cost, revenue, price, fee or margin, and a reading on an existing KPI
  like that. Unit tests and replay `projects#21`.
- L3: `tests/rls/lira-project-plan.test.ts` adds, through the real card store: a custom role with the Projects pack
  (beside line manager, as 8.0 requires) is offered the card and its Confirm writes; with Projects hidden or its
  Lira switch off it gets nothing; a Confirm with a key the card doesn't have (`p99`) is refused; a card naming
  another company's project writes nothing.

**Live check (owner-approved, 11 Dec 2026, cap $2): 21 questions, 20 passed; projects#11 fixed offline.** The model
read the facts for "Snags closed is at 55% today" and offered the card as a later step without proposing it. The
Projects line in the manager prompt and the card's tool description now say to propose the card in the same turn
whenever the person asks to add or record something on a project, never as a later step (pinned in
`tests/unit/lira/projects.test.ts`). No further live run.

**Open for the owner:** whether Lira may draft a scope change request (for a second person to approve) once a scope
statement exists. **Answered 11 Dec 2026: yes; built in 8.8.**

## 8.7 sign-off

Branch `slice/8-7-signoff` (from `main` after PR #198). Migration `20261211160000_phase_8_signoff_fixes.sql` holds the
whole-phase review's fixes (the merged Phase 8 migrations are in production and are never edited).

**What each slice delivered** (all merged into `main`; migrations `20261211090000` to `20261211150000`):

| Slice | PR | Migration | Delivered |
|---|---|---|---|
| 8.0 Projects core | #192 | `20261211090000_projects_pack_enum.sql`, `20261211100000_projects_core.sql` | The Projects pack (beside another pack), `projects` widened (client or internal, physical or digital, optional contract and site, manager, dates, status), `project_members`, project tags on costs, stock issues and returns and Work Units (`set_project_work`), `/app/projects` and the project page. |
| 8.1 Phases and tasks | #193 | `20261211110000_project_tasks.sql` | Phases, tasks (one assignee, dependencies without loops, checklists), four sector templates, List, Board and Timeline views, My tasks, the worker app's Tasks, daily overdue reminders (worker inbox and email, manager email). |
| 8.2 Scope and change control | #194 | `20261211120000_project_scope.sql` | Scope statement as numbered versions; change requests decided once by the manager recorded at the request, an owner or a super admin, never by the requester; insert-only; no amounts in scope text. |
| 8.3 KPIs, metrics, risks | #196 | `20261211130000_project_kpis_risks.sql` | KPIs in whole thousandths with the red, amber, green rule (`kpiStatus` and its SQL twin on one case list), insert-only readings and corrections, the risks and issues log as insert-only updates. |
| 8.4 Budget and costing | #195 | `20261211140000_project_budget.sql` | Versioned budget lines in kobo, entered by a person; `project_budget` read with costs, materials and released labour to the month read, each part only for roles that see it on screen ("Not shown", never ₦0). |
| 8.5 Phase review and milestone billing | #198 | `20261211150000_project_milestones.sql` | Versioned milestones in kobo, phase reviews decided by a second person or accepted through a signed-out client link (14 days, single use, HMAC, rate limited); an approved milestone is one unbilled line, billed once, `post_invoice` and `post_credit_note` restated keeping every earlier line. |
| 8.6 Lira project assistant | #197 | none | The `projects.plan` pick card (scope, phases, tasks, KPIs, readings, risks; no amounts, no people, no decisions; pinned rows), reads `projects.status`, `projects.overdue_tasks`, `projects.kpis_off_track`, `projects.budget`; fixtures with replays and one owner-approved live check. |

**Done when (checked 11 Dec 2026):**

1. **Met.** `tests/rls/project-milestones.test.ts` "done-when 1: approving a phase review adds its milestone to
   unbilled work" approves a review through `decideReviewSpec` and finds the milestone in `billable_milestone_inputs`
   and as its own priced line (amount and WHT) in `loadUnbilledInputsAndQueue`; the same file shows the client-link
   route reaching the same queue (owner decision 3: "either way"), and the billing tests draft and post it once.
   `tests/rls/project-milestones-fixes.test.ts` covers the after-end-date bill date, two drafts at once and credits.
   In the browser, `tests/e2e/project-milestones.spec.ts` signs off in Plan and finds the line on Unbilled work (CI).
2. **Met.** `fixtures/lira/projects.md` (21 questions with answer and refusal rows) and
   `fixtures/lira/recordings/projects.json` are graded by `tests/unit/lira/eval.test.ts` ("recorded project
   assistant"); the only card proposed is `projects.plan`. On the real database, `tests/rls/lira-project-plan.test.ts`
   "creates exactly the ticked items" leaves rows unticked and finds only the ticked ones written. **Added in 8.7:**
   "done-when 2: ticking every row writes each kind and no amounts" ticks all nine rows of a plan (the reading on its
   new KPI too) and finds one scope version, two phases, two tasks, one KPI with its reading (target, amber and value in
   thousandths, status red), one risk, and no budget line, milestone, cost entry or stock movement on the project.
3. **Met.** `tests/unit/projects/budget.test.ts` loads `fixtures/projects/budget.json` and runs the real code
   (`linesInForce`, `costsByCategory`, `materialsActual`, `labourSplit`, `labourShare`, `projectBudgetFromSources`,
   `budgetVersusActual`): budget, costs by category, materials, labour shares and totals equal the fixture's expected
   figures to the kobo, and each payslip's split adds up to the payslip. The database twin, `tests/rls/project-budget.test.ts`
   "done-when 3: the database read adds up to the kobo", writes the fixture through the functions and finds the same
   figures from `project_budget`, row by row as the library, with the projects' and untagged labour shares adding up
   to the payslips; `tests/rls/cost-entry-to-month.test.ts` compares the month maths over about 10,000 cases.
4. **Phase check** (`.claude/commands/phase-check.md`, run by hand): slices 8.0 to 8.6 merged (PRs #192 to #198),
   each with its migration (8.6 has none), RLS and tests. Every new Phase 8 table (18: `project_members`,
   `project_phases`, `project_tasks`, `project_task_dependencies`, `project_task_checklist_items`,
   `project_task_reminders`, `project_scope_versions`, `project_scope_changes`, `project_scope_decisions`,
   `project_kpis`, `project_kpi_measurements`, `project_risks`, `project_risk_updates`, `project_budget_lines`,
   `project_milestones`, `project_phase_reviews`, `project_phase_review_decisions`, `project_review_links`) has row
   level security enabled, a `private.area_tables` row and an isolation registry entry in `tests/rls/tables/`
   (`*_projects.ts`, `*_project_tasks.ts`, `*_project_scope.ts`, `*_project_kpis.ts`, `*_project_budget.ts`,
   `*_project_milestones.ts`). Every Phase 8 registry entry is `agent: false` except the 8.6 card and reads.
   `pnpm typecheck`, `pnpm lint` and `pnpm test` green on this branch; the rls and e2e suites run in CI (Docker isn't
   available in the build session). The screens at 390px and 1440px are covered by the e2e specs; a look on the
   Vercel preview is a manual check.

**Whole-phase review** (money and security, 11 Dec 2026): no High, one Medium, six Lows.

**Review fixes** (11 Dec 2026, migration `20261211160000_phase_8_signoff_fixes.sql`; restated functions keep every
earlier line):

- **M1, a work tag lost on a day approved again.** Reopening or disputing an approved day cancels its Work Unit, and
  approving it again made a new unit with no project, so the project's labour went missing once the run was released.
  A BEFORE INSERT trigger on `work_units` (`private.work_units_keep_project`, enabled always) copies the project from
  the same day's most recent cancelled unit, only while that project exists, isn't cancelled, and its site (or, with no
  site, its contract) still matches the new unit. Test: `tests/rls/phase-8-signoff-fixes.test.ts` tags a real day,
  disputes it, approves it, reopens it, approves it again, releases the run, and finds the payslip's whole employer
  cost and 720 minutes on the project in `project_budget`; a cancelled project or one at another site isn't copied.
- **L1, a fully credited milestone stuck on Unbilled.** New insert-only, audited table
  `project_milestone_billing_stops` (one a review, a reason of 3 to 500 characters; RLS for project and invoice
  readers; CR.4 areas Projects, Unbilled, Invoices; isolation registry entry) written only through
  `stop_project_milestone_billing` by an owner, a super admin or Finance (42501 otherwise), and only for an approved
  review whose milestone line was credited in full and not billed again (MLMSH; blank reason MLMSC).
  `private.billable_milestone_items` leaves stopped ones out; `billable_milestone_inputs` marks returned ones. Unbilled
  work lists "credited milestones back in the queue" with a "Don't bill again" form for those roles
  (`projects.stop_milestone_billing`, `agent: false`). Tests in `tests/rls/project-milestones-fixes.test.ts` and
  `tests/unit/billing/milestones.test.ts`.
- **L2, any project runner could set any WHT rate.** A BEFORE INSERT trigger on `project_milestones`
  (`private.project_milestones_wht_rate`) refuses a rate other than the service type's usual one (MLMSI, at the rate
  field) unless an owner, a super admin or Finance sets it; a new version that keeps the rate and service type of the
  version before is allowed. The milestone form says who sets another rate, and a draft or post preview with a
  milestone at an unusual rate warns "Check the tax with your accountant before posting" (never blocks).
- **L3, the accept page said the company was told.** Managers have no in-app inbox (inbox items are workers' only), so
  rather than a notice the page now says "Accepted. Thank you."
- **L4, released labour could move between projects.** A BEFORE UPDATE OF `project_id` trigger on `work_units`
  (`private.work_units_tag_unpaid`) refuses a tag change on an approved unit whose day's pay is in a released run
  (a released run's standing source for the day, or a released regular or off-cycle payslip covering the date), with
  MLPJB, whoever writes. M1's copy on insert is unaffected.
- **L5, a return could name any project.** A BEFORE INSERT trigger on `stock_movements`
  (`private.stock_movements_project_return`) refuses a return naming a project unless that project's issues of the
  item to that site, less its returns from there, cover the quantity (MLPJC); returns on one project wait on the
  project row's lock.
- **L6, personal-number checks.** Checked in production by the coordinator: 0 failing rows across all 16 check
  constraints that call `private.has_personal_number`. No change.

**Re-review of the fixes** (11 Dec 2026, commit `38ef4dd`): no High or Medium. Lows fixed in the same migration (not
yet merged or in production):

- **L1, a long range refused for one released day.** `set_project_work` is restated keeping every line, and now leaves
  out approved days whose pay is in a released run (`private.work_day_pay_released`), returning them as `skipped`;
  the project page says how many days were kept as they were. MLPJB stays on the table as the backstop. Test: a range
  over a released and an unreleased day tags only the unreleased one, with 1 skipped.
- **L2, the M1 trigger enabled always.** `work_units_keep_project` fills data rather than guarding it, so it is now
  enabled the default way: a replica or data-only restore never re-tags units.
- **L3, the stop's area.** `stop_project_milestone_billing` now needs the Unbilled area only, as its spec.

**Follow-ups** (recorded, no code change):

- Approving a late pending day in a released period (decision 10 arrears) gives it a Work Unit inside a released
  payslip's period, and 8.4's split then re-divides that payslip over the new minutes, so released labour can still
  shift between projects. **Fixed in 8.8 (review M1):** each payslip is split only over the days it paid (its standing
  `timesheet_line` sources), so a late day waits for the run that pays it as arrears and an old split never moves.
- A "don't bill again" stop can't be undone (insert-only); a reversal row can come later if the owner wants one.

**Claude defaults under the owner's delegation, 11 Dec 2026** (for the owner to confirm or change):

1. L1: "Don't bill again" is for an owner, a super admin or Finance (the roles that post credit notes), with a reason,
   once a review, never undone; it is shown on Unbilled work, not on the project page.
2. L2: keeping the previous version's unusual rate (a change of amount only) is allowed for any project runner; only a
   new unusual rate needs an owner, a super admin or Finance. Finance reaches the milestone form only when its role also
   runs projects.
3. L3: the copy is changed rather than adding a manager notice, since managers have no inbox.
4. L4: a tag or untag call leaves released days out and says how many (re-review L1; it was first refused as a
   whole).
5. M1: the tag follows the day only to a project that still takes work at the same site (or contract).

**Open owner questions** (the Claude defaults under each slice above stand until the owner changes them). The owner
answered most of them on 11 Dec 2026; slice 8.8 builds the answers (below, "What 8.8 built"):

- **8.0:** the 13 defaults (the Projects pack beside another pack and not owner-only; its holders run every project;
  a project's client and type set once; a cancelled project takes no new costs, stock or work). Still open.
- **8.2:** ~~no email or inbox notice when a scope change is raised or decided (default 11)~~. **Answered 11 Dec 2026:
  yes, notices**; built in 8.8 (emails, since managers have no inbox).
- **8.3:** ~~no notice when a KPI goes off track (default 13)~~. **Answered 11 Dec 2026: yes**; built in 8.8 (once,
  when a KPI's reading in force turns red). No notice when a risk is logged (not asked; still default 13).
- **8.4:** a phase tag on costs, stock and work: still open. ~~Whether ops managers or the Projects pack should see
  project labour~~ **answered 11 Dec 2026**: ops manager, Finance, the project manager (Projects pack), owner and super
  admin; HR no longer; totals only, under 7.5's rule, for roles that don't otherwise read pay; built in 8.8.
  ~~Whether a budget needs a second person's approval~~ **answered 11 Dec 2026: yes, a second person**; built in 8.8.
- **8.5:** the defaults 1 to 9 (sign-off without a milestone, the bill date, the service type and WHT default): still
  open. ~~The link maker's name printed in a client-accepted milestone line's source note~~ **answered 11 Dec 2026:
  keep it printed, as built** (no change).
- **8.5, for the accountant:** ~~the tax point for stage payments~~ **answered 11 Dec 2026 (the accountant, as the owner
  reported it): VAT is due per stage billed**; recorded in `docs/RULES_NIGERIA.md` "Accountant's answer (11 Dec 2026)";
  the milestone lines already charge VAT on each stage invoice (checked in 8.8, no change).
- **8.6:** ~~whether Lira may draft a scope change request~~ **answered 11 Dec 2026: yes, once the project has a
  scope**; built in 8.8 (`projects.raise_scope_change`).
- **Not in Phase 8:** the special-project overtime multiplier waits for a rule in `docs/RULES_NIGERIA.md` and the
  owner's yes.

## What 8.8 built

Branch `slice/8-8-followups` (from `main` after PR #199). Migration `20261212120000_phase_8_followups.sql` (the merged
Phase 8 migrations are in production and are never edited; `project_budget` is restated there keeping every earlier
line). Merge approved under the standing Phase 8 approval.

**The owner's answers (11 Dec 2026):**

1. **Notices: yes.** A notice when a scope change request is raised and when it is decided, and when a KPI goes off
   track. Managers have no in-app inbox (inbox items are workers' only), so each is a Resend email with React Email,
   as the other manager emails, inside the shared manager caps.
2. **Budget approval: yes, a second person.** A budget line version entered by one person becomes approved only when a
   different person approves it: an owner, a super admin, Finance, an operations manager or a project runner (the
   Projects pack), never the person who entered it. Until then it shows as "Waiting for approval" and doesn't count in
   the budget or the variance; the last approved version stays in force. Lira never approves.
3. **Who sees labour cost on a project:** the ops manager, Finance, the project manager (the Projects pack), owner and
   super admin. HR is no longer listed. Project labour is a total, never per-worker pay; roles that can't otherwise
   read pay (ops manager, the Projects pack) get totals only under 7.5's small-group rule (`dominant`: at least 3
   workers with pay above ₦0 and none above half), otherwise "Not shown". **Superseded by the owner's decision of 11 Dec
   2026 ("Actual cost, accept risk"): all these roles see the actual cost; see "Third review fixes and owner decision".**
4. **The client-accepted milestone line** keeps the link maker's name printed, as built. No change.
5. **Lira may draft a scope change request** once the project has a scope; the person confirms; it is raised as that
   person; never decided by Lira.
6. **VAT on stage payments** (the accountant, as the owner reported it): VAT is due per stage billed. Recorded in
   `docs/RULES_NIGERIA.md` "Accountant's answer (11 Dec 2026)". The milestone lines already charge VAT on each stage
   invoice (every `milestone` invoice line is `vatable` by the table's own check, at the invoice's treatment and the
   rate on its issue date), so nothing changed.

**Budget approval** (answer 2):

- **`project_budget_line_decisions`**: one decision a budget line version, `approved` or `rejected` (a reason of 3 to
  500 characters needed to reject), with who decided and when. Insert-only for every writer, the table owner included
  (8.4's guard, MLBG1); a BEFORE INSERT trigger (ENABLE ALWAYS) refuses a decider who entered the version, and any row
  that isn't a person's (MLBGB). RLS read by the project readers with the CR.4 restrictive Projects policy and an
  `area_tables` row; no write grants; audited by the row trigger; isolation registry
  `tests/rls/tables/zzzzzzzzzzzzzzzzzzzzz_project_followups.ts`.
- **`decide_project_budget_line`** (definer): owner, super admin, Finance, ops manager or the Projects pack (42501
  otherwise; admins enter lines but don't approve), Projects shown (MLAR1); only a line's latest version (MLBGC), once
  (MLBGD), never one's own (MLBGB), never on a cancelled project (MLBG2).
- **Every version written before 8.8** counts as approved, recorded by the migration as `before_approvals` (no person),
  so budgets already in production don't change. No later row can be one.
- **`project_budget`** (restated): the lines in force are each line's latest approved version (not a removal); a
  `waiting` list holds each line's latest version while undecided (who entered it, whether the reader approves it,
  whether anyone else in the company could); history gives each other version's decision ("Rejected by …", "Replaced
  before anyone approved it", "Counted before approvals were needed"). A change or a removal is a version like any
  other: it waits too, and the line stays as approved until then. `linesInForce` in `src/lib/project-budget.ts` skips a
  version marked `approved: false`.
- **Page**: the Budget section lists "Waiting for approval" with Approve and Reject (reason) for those who may, the
  amount in force beside the one waiting, and, for the person who entered it when nobody else could approve, "A second
  person needs to approve this. Nobody else in the company approves budget lines yet: add an owner, a Finance user, an
  operations manager or someone with Projects in Settings, Team." A change form names the waiting version when there is
  one. Registry `projects.decide_budget_line` is `agent: false` (the second approver, never Lira); Lira's
  `projects.budget` read counts versions waiting and says Lira never approves them.

**Who sees project labour** (answer 3), in `project_budget` (and so on the page and in Lira's `projects.budget`).
**Superseded by the owner's decision of 11 Dec 2026: `labour_view` is now `full` (actual cost, any month) for the owner,
super admins, Finance (Payroll shown or not), the ops manager and the Projects pack, and `none` for admins; there is no
total view. The list below is what 8.8 first built.**

- `labour_view` **full** for owner, super admin and Finance with Payroll shown (8.4's figure, unchanged).
- **total** for the ops manager and the Projects pack (and owner, super admin or Finance with Payroll hidden): this
  project's share of each released payslip, summed per worker, shown only when 3 or more workers have a share above
  ₦0 and none has more than half; otherwise null with `labour_reason` `few_workers` or `dominant`. A correction or
  one-off run's part counts only on the same rule within the run, else it is left out and `labour_partial` says so
  (7.5's review M2). With no released labour at all the figure is ₦0 (it names nobody's pay).
- **none** for everyone else who reads projects (admins): `labour_reason` `not_shown`. HR doesn't read projects.
- Hours tagged and not yet paid stay visible to every reader, as before. The actual total and variance are shown only
  when costs, materials and labour all are.

**Notices** (answer 1), `src/server/projects/notices.ts` and `src/server/email/templates/project-notice.tsx`:

- **Scope change raised** (`project_scope_raised`, once a request): to the people who can decide it, the manager
  recorded on the request first, then owners and super admins (8.2's `private.project_scope_decider`), never the person
  who raised it, at most 5. Only while it still waits.
- **Scope change decided** (`project_scope_decided`, once a decision): to the person who raised it, after an approval
  or a rejection by someone else, while they still read projects. A withdrawal tells nobody.
- **KPI off track** (`project_kpi_red`, once a reading): when a reading becomes the KPI's reading in force (8.3's rule:
  newest date, then newest recorded, among readings not corrected), it is red, and the reading in force just before it
  wasn't red (or there was none). Not on every red reading: a second red reading, or a correction that stays red, sends
  nothing; going green and then red again sends one. To the project's manager and the company's owners who read
  projects, never the person who recorded it, at most 5. Not for a retired KPI or a cancelled project.
- The database decides what to send and to whom (`project_scope_change_notice`, `project_kpi_red_notice`, secret key
  only, read back by id). The server sends after the change has committed, from `after()` in the Server Actions and
  from the Lira cards' `follow` (the plan card's readings and the scope change card), claims each with
  `claim_manager_email` (once a record and kind, inside the shared caps of 30 a company and 80 overall a day; the
  `manager_emails` row is audited), and sends the email. Content: the company's, project's and KPI's names and the
  person who acted; no amounts, no scope text, no readings, no contact details. Logs carry error names only.

**Lira drafts a scope change request** (answer 5): card `projects.raise_scope_change` on the screen's own spec
(`raiseScopeChangeSpec`, 8.2's form), `src/server/projects/lira-scope-change.ts` and
`src/server/lira/project-cards.ts`:

- The model names the project (and its client only when two share a name), what changes, why and the impact in
  words, and the lines to add to or take out of each part. The server finds the project as the person, reads the scope
  in force and builds the whole proposed statement from it, as the screen's form is pre-filled. Ids never come from the
  model.
- Refused: a project with no scope yet (the first statement is the plan card's), a cancelled or done project, an
  amount anywhere (the screen's form has no amount field and scope text refuses amounts), a line to take out that isn't
  there, a line already there, no change, no deliverable left, and any key for a decision, an id or a whole part.
- The card shows the project, the version in force, what changes, why, the impact, each part before and after, and who
  decides. It is pinned on the project's status and the version in force; Confirm raises it as the person (`mutate()`,
  roles, Projects area, the database's own checks, the `lira` audit channel) and its `follow` emails the deciders.
  Registry `projects.raise_scope_change` is now `agent: true` (runners and the Projects pack);
  `projects.decide_scope_change` stays `agent: false`. The manager prompt's Projects line names the card.
- Fixtures: `fixtures/lira/projects.md` row 17 is now this card, and rows 22 to 26 refuse a project with no scope, an
  amount, deciding a scope change, Finance, and approving a budget line; each has a recorded replay
  (`fixtures/lira/recordings/projects.json`), and `tests/unit/lira/projects.test.ts` checks the recorded prepare and
  preview equal the code's. No live model call was made.

**Tests:** `tests/rls/phase-8-followups.test.ts` (approval by a second person, the version in force, MLBGB, MLBGC,
MLBGD, MLBG9, removals, the solo company, insert-only and audited; labour by role (since the owner's decision of 11 Dec
2026: actual cost for every role that sees it, not shown to admins); the notice reads' recipients, the KPI turning red once, secret key only, the claim once a record);
`tests/rls/project-budget.test.ts` now has Finance approve each fixture version (done-when 3 unchanged);
`tests/unit/projects/followups.test.tsx`; `tests/unit/lira/cards.test.ts`, `projects.test.ts` and `eval.test.ts`
updated; `tests/e2e/project-budget.spec.ts` adds the waiting line, the solo message and Finance approving.

**Claude defaults under the owner's delegation, 11 Dec 2026** (for the owner to confirm or change):

1. Approvers are owner, super admin, Finance, ops manager and the Projects pack, with Projects shown. Admins enter
   lines but don't approve (not on the owner's list). An approver who is also the one who entered it never approves it.
2. **No solo path** for budget approval: a company with nobody else who could approve sees that a second person is
   needed, and the version waits. (Rule 10's solo exception covers only the company bank account.)
3. A removal is a version too, so it waits for approval like a change; the line counts until the removal is approved.
4. Only a line's latest version is decided; an older waiting version is "replaced before anyone approved it". A
   rejected version stays rejected; the person enters a new version to try again.
5. Versions entered before 8.8 count as approved ("before approvals were needed"), so production budgets don't change.
6. ~~Finance (or an owner or super admin) whose role hides Payroll sees project labour as a total under the 3-worker
   rule, as the ops manager does. Admins see none. With no released labour at all, ₦0 is shown to the total view.~~
   Superseded by the owner's decision of 11 Dec 2026 (actual cost for Finance with or without Payroll; admins none).
7. ~~Month-to-month differencing of the total view (reading two months to see one slip's share) is the same residual
   risk accepted for 7.5 (owner question 6 in `docs/PHASE_7.md`).~~ Superseded: the owner accepts that these roles can
   work out one person's pay on a small project (11 Dec 2026).
8. "The project's manager and owner" for a KPI notice is read as the project's manager and the company's owners (a
   project has no owner field); super admins aren't emailed. The person who recorded the reading is never emailed.
9. A scope change decision emails the raiser only on approve or reject; a withdrawal (by the raiser) emails nobody.
10. At most 5 people a notice; past the shared caps nothing is sent and the project page still shows it.
11. Lira's scope change card takes lines to add or take out (not whole parts) and refuses a done or cancelled project
    as the plan card does; the person who confirms it isn't emailed about their own request.

### Review fixes (11 Dec 2026)

Combined money and security review of PR #201: 1 High, 3 Medium, 3 Low. All fixed in the same migration,
`20261212120000_phase_8_followups.sql` (not yet merged or in production).

- **H1, the total labour view could be read by difference.** Only the running total was checked, and the month read was
  free, so two readings (around a month or a release) could give one worker's pay. Now every run, whatever its kind,
  counts only when that run alone meets 7.5's rule (3 or more of its workers with a part above ₦0, none above half); a
  run that doesn't is left out and the total is marked partial ("Some pay runs are left out…"). The total view is
  worked out for this month only: an earlier month is "Not shown" to it (`labour_reason` `past_month`). The full view
  (owner, super admin, Finance with Payroll shown) is unchanged. RLS test: a month-two run paying one worker is left
  out, so the total doesn't move by that worker's share, and a past month shows nothing. **Superseded by the owner's decision of 11 Dec 2026 (actual cost; see "Third review fixes and owner decision").**
- **M1, a late day re-divided a released payslip.** Each released payslip is now split only over the days it paid (its
  standing `timesheet_line` sources, as the payroll engine records them), never over days approved after the release;
  a day waits until a released payslip names it. This also fixes the 8.7 follow-up. RLS test: approving a late day in a
  released period leaves every project's split as it was and adds its minutes to "not yet paid". Tests that add days
  after a release name them as the payslip's sources (`tests/rls/helpers/paid-days.ts`); the 8.7 sign-off test now
  shows the day waiting until the payslip pays it.
- **M2, project notices shared the company's manager email cap.** They now have their own claim,
  `claim_project_notice_email` (secret key only): at most 10 emails a company in any 24 hours across the three kinds,
  at most one off-track notice a KPI a day, and only for the company's own record. `emails_sent_24h` leaves them out
  and the shared `claim_manager_email` refuses their kinds (both restated keeping every line), so payslip, leave and
  owner security emails are never crowded out. RLS test.
- **M3, a rejected removal froze a budget line.** `save_project_budget_line` and `remove_project_budget_line` are
  restated keeping every line, except that a line counts as removed only when its removal is approved
  (`private.project_budget_line_removed`); a waiting or rejected removal leaves it open to a change, which is based on
  the latest version; a second removal while one waits is refused (MLBG5); a removal copies the latest version that
  isn't a removal. RLS test: reject a removal, change the line, remove it again, approve, and nothing more is accepted.
- **L1, a second login of one person.** Someone with two logins in a company (an owner who invites their own second
  email as Finance) could approve their own budget lines. Accepted as a residual risk, no code change (Claude default
  under the owner's delegation, 11 Dec 2026): the app knows logins, not people, and CLAUDE.md rule 10 (two-person rule
  for payroll and bank details) doesn't cover budgets; every approval is audited with who decided.
- **L2, free-text names in emails.** The subject names the project only, never the KPI. A project or KPI name holding an
  amount, a long number or a personal number is left out of the email (`safeName`: "a project", "A KPI on <project>").
- **L3, a raised notice on a cancelled project.** `project_scope_change_notice('raised')` now sends nothing for a
  cancelled project, as the KPI notice already did.
- **CI (e2e):** `tests/e2e/project-budget.spec.ts` now checks the approval's outcome (the line in the budget rows and
  the total, nothing waiting) after the form unmounts, instead of the form's own message.

**Claude defaults under the owner's delegation, 11 Dec 2026** (review fixes):

12. ~~The total labour view is shown for this month only; earlier months are "Not shown" to it (H1).~~ Superseded by
    the owner's decision of 11 Dec 2026 (actual cost, any month).
13. ~~A run left out of the total view is left out whole, whatever its kind; the total says some runs are left out
    (H1).~~ Superseded by the owner's decision of 11 Dec 2026 (no total view).
14. Project notices' own cap is 10 emails a company a day, counted as recipients, plus one off-track notice a KPI a
    day; nothing is queued past it (M2).
15. A removal can't be raised while another removal of the line waits; a change can (M3).
16. Two logins of one person are an accepted residual risk for budget approval (L1).
17. A name that fails the amount or number check is dropped from the email, not masked (L2).

### Re-review fixes (11 Dec 2026)

Re-review of commit `3123c4e`: 2 High, 1 Medium, 3 Low. All fixed in the same migration (not yet merged or in production).

- **H-1 (money), the M1 split lost most monthly workers' pay.** The payroll engine names an ordinary rostered day of a
  monthly worker as no `timesheet_line` source (only overtime, off days, holidays, days with no shift and arrears), so
  splitting by sources alone gave such a guard's pay to no project, and one overtime day sent a whole month to one
  project. With no engine change, a payslip's paid days are now (`private.payslip_paid_days`) its standing
  `timesheet_line` sources plus, for a run paying the whole period (regular, final pay, missed worker), the worker's days
  in the run's period that stood approved when the run was approved: the day's latest timesheet decision at or before
  the run's `approved_at` (else `released_at`) is an approval. A day another released payslip sources (arrears) is left
  out. Minutes are the approval decision's snapshot. A day approved after the run's approval still waits for the run that
  pays it (M1). The tests now approve days with real decisions dated before the run's approval
  (`approveDayAt` in `tests/rls/helpers/paid-days.ts`); the 8.7 sign-off test uses the real approval flow with no
  hand-made source; `namePaidDay` is kept only for an arrears day a later run pays. **The timing rule is superseded by
third review H-A (no timing; `approveDayAt` removed).**
- **H-2 (privacy), one worker's pay solvable across projects.** Runners choose tagging fractions, so several projects
  gave equations for each worker's cost. The total view (ops manager, Projects pack) now prices a project's minutes at
  each run's company-wide average: the run's employer cost over all its payslips, divided by all the minutes they paid,
  times this project's minutes, half up once a run. 7.5's rule applies to the whole run (3 or more payslips above ₦0,
  none above half of the run's cost); a run breaking it is left out and the total marked partial. The page and Lira's
  `projects.budget` say "estimated at the company's average labour rate" (`labour_basis` `run_average`). The full view
  (owner, super admin, Finance with Payroll shown) keeps actual cost. RLS test: with workers paid at different rates per
  minute, three projects give only the run's average times their minutes, never a worker's own share. **Superseded by the owner's decision of 11 Dec 2026 (actual cost; see "Third review fixes and owner decision").**
- **M-1, adjustment-only payslips dropped.** A payslip with no paid day of its own (a correction, a one-off or a bonus)
  is shared over the worker's paid days in its run's period, as 7.0 and 7.5 share payslips; in the total view it falls
  under the run rule. RLS test: a correction run for one worker adds that worker's split in the full view and is left
  out (partial) in the total view.
- **L-1:** a removal copies the version in force (the latest approved one that isn't a removal), or for a line never
  approved its latest version that isn't a removal, within the company.
- **L-2:** after a removal (waiting or rejected), "nothing changes" (MLBG7) is checked against the version in force.
- **L-3:** when every run with labour on the project is left out, the reason is the neutral `runs_left_out`, on the page
  and in Lira. `project-budget.test.ts` "hides labour" now asserts each role's reason (`past_month`, `not_shown`). **Superseded by the owner's decision of 11 Dec 2026 (actual cost; see "Third review fixes and owner decision").**

**Claude defaults under the owner's delegation, 11 Dec 2026** (re-review fixes; to be confirmed by the owner):

18. ~~The total view is an estimate at each run's company-wide average employer cost per paid minute, never actual
    project labour (H-2). The full view stays actual.~~ Superseded by the owner's decision of 11 Dec 2026 (actual cost).
19. ~~A whole-period run paid the days that stood approved when it was approved (`approved_at`, else `released_at`); the
    minutes are those approved (H-1).~~ Superseded by third review H-A (no timing).
20. A payslip with no paid day of its own is shared over the worker's paid days in its run's period (M-1).
21. ~~A run's average counts every payslip's cost in the run, including payslips with no paid minutes (as asked).~~ Superseded by the owner's decision of 11 Dec 2026 (no run average).

### Third review fixes and owner decision (11 Dec 2026)

**Owner's decision (11 Dec 2026, in their own words: "Actual cost, accept risk").** The operations manager, the
Projects pack, Finance (whether or not its role shows Payroll), the owner and super admins all see the **actual** project
labour cost, for any month, on the project page and in Lira's `projects.budget`. **The owner accepts the risk** that on a
small project (one or two people, or several projects tagged in chosen fractions) these roles can work out one person's
pay. HR is still refused (it doesn't read projects) and admins still see no labour naira ("Not shown"). This replaces the
total view and its run-average estimate: the 3-worker and "none above half" rules, `past_month`, `runs_left_out`,
`few_workers`, `dominant` and the "estimated at the company's average labour rate" label are removed from the database
read, `src/server/projects/budget.ts`, the page and Lira. Review H1, re-review H-2 and L-3, and Claude defaults 12, 13,
18 and 21 are superseded.

Fixes from the money review of `ae1d9b9` (same migration, now renamed `20261212120000_phase_8_followups.sql` so it sorts
after 9.0's `20261212090000`, which is in production, and after 9.2's `20261212110000_data_export.sql`):

- **H-A (High), a monthly worker's late day was never paid.** The engine pays a monthly worker's rostered day approved
  after posting as arrears at ₦0 with no source, so the timing rule left it waiting for ever. The rule is now
  timing-free (`private.payslip_paid_days`): a payslip's paid days are its standing `timesheet_line` sources plus, for a
  run that pays the whole period (regular, final pay, missed worker), every approved day of the worker in the run's
  period that no **other released** payslip sources. A monthly worker's late day joins that period's payslip (the salary
  covered it). A daily or hourly worker's late day counts in the old payslip until the arrears run that sources it is
  released, and from then in the arrears run (the payroll engine is unchanged). Minutes are the day's approved minutes.
  `approveDayAt` and its timing logic are removed from the tests.
- **L-A:** in the sharing of an adjustment-only payslip, each of a worker's days counts once (distinct on worker and
  day), however many payslips paid it.
- **L-B:** a payslip with no paid day at all, even in its run's period, is one row with no day (`basis` `none`): it is
  **not linked to any day** (Claude default under the owner's delegation, 11 Dec 2026: its own bucket, not counted as
  untagged, since nothing ties it to a day). So the released employer cost always equals tagged plus untagged plus not
  linked, to the kobo; no payslip drops out.
- **L-F:** the paid days are worked out once per budget read (one `materialized` statement for minutes, minutes not yet
  paid and labour), only for runs whose period starts by the end of the month read.
- **Correction and one-off payslips** (M-1, kept) are spread over the worker's paid days in the **paying run's own
  period**, as 7.0 and 7.5 spread a payslip over its run's period.
- **M-C, a test on the real engine.** `tests/rls/project-labour-engine.test.ts` calculates October with the real
  server engine (`createRunSpec` as HR), approves it as Finance (`approveRunSpec`) and releases it through the bank file,
  for a monthly worker (a rostered day the engine names no source for, and a day with no shift), a daily and an hourly
  worker; no source is made by hand. It checks the released employer cost equals tagged + untagged + not linked to the
  kobo and that the page's figure is the project's share; then approves a monthly rostered day and a daily day late,
  checks the invariant, calculates and releases November, and finds the daily day now paid by November's arrears
  source, the monthly day still with October, the invariant holding and nothing waiting. `namePaidDay` stays only for a
  genuine arrears source in `tests/rls/phase-8-followups.test.ts`; `project-budget.test.ts` and the 8.7 test use plain
  approved days.
- `project-budget.test.ts`: the ops manager and Finance with Payroll hidden now see the actual labour; admins
  `not_shown`; the Projects pack sees labour but not costs or stock.

**Claude defaults under the owner's delegation, 11 Dec 2026** (third review):

22. A payslip with no paid day is "not linked to any day", its own bucket, never counted as untagged (L-B).
23. A daily or hourly worker's late day counts in the old payslip until the arrears run that sources it is released
    (H-A, as the coordinator specified).

**9.0 overlap check (11 Dec 2026):** 9.0's migration restates `private.session_trusted`, adds the password sign-in
tables and functions, the `organisations` area guard and column helper, `solo_cancel_link_attempt_allowed`, truncate
guards on 29 tables (none of 8.8's) and two grants. 8.8's migration restates `emails_sent_24h`, `claim_manager_email`,
`save_project_budget_line`, `remove_project_budget_line` and `project_budget`, none of which 9.0 touches, and calls no
`session_*` helper other than `private.session_uid()` (not restated by either). No overlap; nothing of 9.0 is reverted.

**9.2 ordering and overlap (11 Dec 2026):** 9.2 (`20261212110000_data_export.sql`, PR #203) merged first, so this
migration is `20261212120000` and production applies it after 9.2. 9.2 recreated every trigger that fires on DELETE
with a bypass only `delete_company_data` opens; the one such trigger 8.8 creates,
`project_budget_line_decisions_guard` (before update or delete, for each row, a table with `organisation_id`, not on
insert), is written by hand with `WHEN (NOT private.deleting_company_row(old.organisation_id))`, which
`tests/rls/data-export.test.ts` checks. 9.2 restates no function 8.8 restates (it adds new data-export, closure and
deletion functions and recreates triggers only), and 8.8 drops or recreates no trigger 9.2 changed. Nothing of 9.0 or 9.2
is reverted.

**Checks (11 Dec 2026, after merging `main` with 9.1 and 9.2):** `supabase db reset`, `pnpm db:types` (no change),
`pnpm typecheck`, `pnpm lint`, `pnpm test` (303 files, 5,648 tests) and the RLS files project-budget,
phase-8-followups, phase-8-signoff-fixes, margins, labour-cost, isolation, data-export, custom-role-areas-db,
lira-project-plan and project-labour-engine (10 files, 2,328 tests) all pass locally.

**Open for the owner:** a phase tag on costs, stock and work; the 8.0 and 8.5 defaults; a notice when a risk is logged.

### Final review fixes (12 Dec 2026)

Money review of `0c33e9c` (no High, 1 Medium, 4 Low; the kobo invariant, who sees labour and no revert of 9.0 or 9.2
checked out). Fixed in the same migration (not merged, not in production):

- **M1, a daily or hourly worker's late day counted as paid by the old payslip.** `private.payslip_paid_days`'s
  whole-period branch now takes only a **monthly** worker's days: the pay-rate version in force on the day
  (`pay_rates`, `effective_from` to `effective_to`, latest start first) has `pay_type = 'monthly'`. A daily or hourly
  day is always a `timesheet_line` source of the run that pays it (the engine's `addTo`), so a day approved after
  its run was released is paid by no payslip and shows in "not in a released pay run yet" until the arrears run
  that sources it is released; from then it is that run's tagged cost. H-A holds for monthly workers (a late
  rostered day joins its period's payslip). The read's comments and Lira's `projects.budget` note say so.
- **L1, performance.** The budget read groups the paid days once by payslip and project, then splits each payslip
  touching the project in one `GROUP BY` (no lateral re-scan per payslip). Same results to the kobo. The optional
  filter to workers with a Work Unit on the project was not added: `payslip_paid_days` is shared with the
  invariant check and a payslip's split needs all its days, so it would not shrink the work much (Claude default
  under the owner's delegation, 12 Dec 2026).
- **L2, stable earlier months.** "Another released payslip sources it" counts only runs whose period starts by the
  end of the month read, so a later run never changes an earlier month's read. **How a pay period meets the month
  read:** a run is in a month's read when its period starts on or before that month's last day, with all its pay
  and the days it paid. With a 20th-to-19th cycle, October's read holds the runs for 20 September to 19 October and
  20 October to 19 November (Claude default under the owner's delegation, 12 Dec 2026, as 8.8's L-F). The Budget
  section says this under the labour hours line.
- **L3, tests on the real engine** (`tests/rls/project-labour-engine.test.ts`): October is first approved,
  reversed (Finance asks, the owner approves) and run again: while reversed nothing counts and every tagged minute
  waits; the re-run is what counts. A monthly overtime day, a daily day and an hourly day are approved late: the
  overtime day joins October's payslip until November's arrears source it; the daily and hourly days wait (480 + 240
  minutes) before November is released and are November's tagged cost after it; September's read is the same
  before and after November's release. The kobo invariant (released employer cost = tagged + untagged + not linked)
  is asserted at every step. Run with the M1 or L2 change undone, the test fails.
- **L4:** the comment on `decide_project_budget_line` now says MLBG2 comes from `project_budget_lock`.

**Checks (12 Dec 2026):** `supabase db reset`, `pnpm db:types` (no change, no signature changed), `pnpm typecheck`,
`pnpm lint`, `pnpm test` (303 files, 5,648 tests) and the RLS files project-labour-engine, project-budget,
phase-8-followups, phase-8-signoff-fixes, margins, labour-cost, isolation and data-export (8 files, 2,290 tests) pass
locally.

## What PJ.S built (simple projects)

Owner, 17 Dec 2026: "Simplify the Projects module, build and merge". Asked what felt too complex (the number of
sections on a project page, the wording, the setup steps or the approvals) the owner said "YES to all" and "The UI/UX
should be easy to use." The same day the owner added: "also make the UI/UX kind of like the clickup own, but maintain
our design system and colours" (recorded as an owner decision: ClickUp's interaction patterns, never its look,
colours, icons, logo or names). Merge approval given with the request. Migration
`20261217120000_simple_projects.sql`; no existing function restated, no new table.

**Owner decision (17 Dec 2026), the ClickUp-like way of working, in our design system:**
- Tasks are a List grouped by status (To do, In progress, Done) with collapsible group headers and counts, and an
  inline "+ Add task" row at the foot of each group (type a title, Enter saves, Esc cancels, the field keeps focus
  for the next). Each row changes in place: status (a word and its dot, never colour alone), who it's for (a
  worker's avatar or a manager's initials, click to choose) and the due date (overdue said in words with the signal
  dot); the row's open button shows on hover or focus. A Board of the same three columns: drag a card to change its
  status, or use its status menu (the keyboard way). List | Board is in the page header, in Simple and Advanced;
  Timeline stays Advanced.
- A click on a task opens it in a side panel (a drawer on a computer, a bottom sheet on a phone): title, status, who,
  due date, description and, on Advanced only, priority, stage, checklist and "Waits for". The address keeps the
  task (`?task=<id>`) so it can be shared; Back or Esc closes it. "Open as a page" keeps the full task page.
- Projects list: one table-like list (name and client, progress "7 of 12 done" with a thin bar, next due date, the
  manager's initials, status), quick filter chips All, Active, Mine, Overdue, one "New project" button.
- Keyboard: Enter adds, Esc closes, Up and Down move between task rows; every control is a 44px target with the
  signal focus ring. Monochrome plus signal purple for links, focus, selection and the active chip only; 12px radius;
  LP.2 soft shadows on the list, board and panel.
- Status, who and date change at once on screen and roll back with a quiet "Not saved: …" line when the server
  refuses. Every write still goes through the screens' own `mutate()` specs (Zod, roles, area, audit).

**What changed.**
1. **A company setting, Project tools: Simple (default) or Advanced**, in Settings, Company. Owners and super admins
   change it (`set_project_tools`, the Settings area, audited `company.project_tools_changed`, never Lira MLJS0;
   others 42501). Simple hides targets (8.3's KPIs) and their readings, risks and problems, the work statement and
   changes to it (8.2), budget lines and their approval (8.4, 8.8), the two-person stage check with its client link
   (8.5), task dependencies and checklists, the Timeline and the sector templates. Advanced shows all of it as before.
   Nothing is deleted when it changes, and switching back shows it all again. The migration puts every company that
   already has a row in any of those tables on Advanced; every other company, and every new one, starts on Simple.
2. **Hidden in the database too.** While Simple, a signed-in member's write to any Advanced table is refused (MLJS1,
   "This is part of Advanced project tools. An owner or a super admin can turn them on in Settings, Company.") by a
   BEFORE INSERT OR UPDATE trigger on each table, whatever the path (screens, Lira's cards, the Data API). Reads are
   unchanged: whoever could read those records still can. A client's acceptance by link is refused too.
3. **A Simple project page is one screen in three parts**: the header (name, client or Internal, dates, manager,
   status, List | Board, "Ask Lira to set it up" where Lira is on, and one Edit action that opens a side panel with
   the details, the people on it and the shifts it counts), Tasks (filter All, Mine, Overdue) and, for a client
   project, Stages and billing (each stage with its amount, done or not, "Mark done and bill", "Add a stage"). The
   cost so far is one line from 8.4's actuals for the roles that see them; parts a role doesn't see are named as not
   shown. Advanced keeps the same header and tasks, then the stages list and templates, the stage checks, the work,
   targets, risks and problems, the budget, shifts, costs and materials.
4. **New project in one short step** (`/app/projects/new`): name, a client or our own company, optional start and end
   dates. The manager is the person adding it; a new project starts Active; under "More options": kind, contract
   (the client's only live contract is picked, also on the server when none is chosen), site or office, manager.
5. **"Mark done and bill" (Simple only, MLJS2)**: one person, the project's manager, an owner, a super admin or an
   operations manager (MLJS4 for anyone else who runs projects; 42501 for Finance and other companies), marks a stage
   done. `mark_project_stage_done` records 8.5's review and its approval (route `manager`) in one step, under a
   transaction-local marker only it sets, and sets the stage done. The stage's amount then waits on Unbilled through
   8.5's own `billable_milestone_items`, the `invoice_line_sources_phase_review_once` index (billed once), the same
   line kind, VAT and WHT, and 8.7's "Don't bill again". A stage done already, or with an Advanced check waiting, is
   refused (MLJS3); a cancelled project MLMS2; an amount set under another contract MLMSF. Never through Lira.
   Audited `project_stage.marked_done`. The invoice is still drafted and posted as usual: that is the money control.
   Advanced keeps 8.5's two people (MLMS9). CLAUDE.md rule 10 (payroll release, bank details) is untouched.
6. **Lira**: the plan card on a Simple company holds stages and tasks only and says so plainly if asked for targets,
   risks or the work statement; its reads are unchanged. Stage amounts are still entered by a person.
7. **Wording** on every project screen: Phase → Stage, Milestone → Stage amount, Phase review / sign-off → Stage
   check, Scope → The work, Scope change request → Change to the work, KPI → Target, Amber threshold → Warn at,
   Issue → Problem, Mitigation → What is being done, Owner (of a risk) → Looked after by, Target date → End date,
   Deadline → Due date, Work tagging → Shifts on this project. Database refusal texts and the invoice line's
   "Milestone: <stage>, <project>" are unchanged (no function restated). Worker app tasks: behaviour unchanged,
   "No deadline" → "No due date". My tasks: shorter description and empty state.

**Refusals:** MLJS0 through Lira; MLJS1 an Advanced tool while Simple; MLJS2 "Mark done" on Advanced; MLJS3 done
already or a check waiting; MLJS4 not the project's manager, an owner, a super admin or an operations manager. The
family is MLJS because SQLSTATE codes are five characters ("MLPJS" alone would leave no room for a number).

**Claude defaults under the owner's delegation, 17 Dec 2026:**
1. Simple by default for new companies; Advanced for any company with an Advanced row (backfill).
2. Owners and super admins switch it (Settings area); admins see the setting without the switch.
3. Simple hides: targets and readings, risks and problems, the work statement and its changes, budgets and their
   approval, stage checks and client links, dependencies, checklists, Timeline, templates. Members, tagging shifts,
   costs and materials move into Edit (members, shifts) or Advanced (costs and materials lists).
4. The database refuses Advanced writes by signed-in members while Simple; writes with no user (migrations, the
   secret key's test set-up) pass, as the area guards do; a client's link acceptance is refused.
5. Reads of existing Advanced records stay allowed in Simple (nothing breaks, nothing is lost).
6. A stage check left waiting from Advanced blocks "Mark done" with a plain message to switch to Advanced to decide it.
7. "Mark done" without an amount marks the stage done and bills nothing.
8. New projects start Active; the creator is the manager; the client's only live contract is picked.
9. Ask Lira opens the panel with the question typed in; nothing is sent until the person presses Ask.
10. Task panel and quick edits reuse `save_project_task` and `set_project_task_status` (the version check MLPTC
    still applies; a quick edit returns the new version).
11. Workers' avatars are drawn only for workers already on a task; others show initials.
12. Board columns: To do (to do), In progress (in progress and blocked), Done (done and cancelled); a card dropped on
    a column takes that column's first status.

**Tests:** `tests/unit/projects/simple.test.ts` (mode, filters, groups, progress, stages, contract pick, cost line,
words), `tests/rls/simple-projects.test.ts` (setting who and when, backfill, Advanced writes refused and reads kept,
link acceptance refused, mark done roles and once only, the same invoice line as the two-person path, Advanced
unchanged), `tests/e2e/simple-projects.spec.ts`, and the Advanced specs and RLS files switch their company to
Advanced first (`useAdvancedProjectTools`).

### Review fixes (17 Dec 2026)

Money and security reviews of PJ.S at 0b1e4ca (no High), fixed in the same migration (not yet in production):
- **Money M1.** A Simple stage that isn't done takes or changes its amount on its row ("Set amount", "Change amount":
  8.5's form, the service type's own WHT rate). On a project that bills, a stage with no amount offers "Mark done
  without billing" with the warning "This stage has no amount. Marking it done means it can't be billed later."
  Adding a stage with its amount is one transaction (`add_project_stage`, both or neither; never Lira, MLJS0).
- **Money L1.** A company with any stage amount (`project_milestones`) starts on Advanced too.
- **Money L2.** `mark_project_stage_done` reads the company row FOR SHARE, so a switch (which locks it) can't
  interleave with the one-person path.
- **Money L3.** A done stage says where its amount stands, from `project_stage_billing` (project readers): On
  Unbilled, On a draft invoice, Invoiced, Credited and back on Unbilled (8.7 returned), Credited and not billed
  again (8.7 stopped).
- **Money L4.** The page names the contract a project bills under ("Billed under …"), and the create confirmation
  says which contract was picked, or to choose one in Edit.
- **Security L1.** Ticking a checklist item left from Advanced (only its done stamp changes) stays allowed while
  Simple, so the worker app and My tasks keep working; adding or changing items is refused (MLJS1). The worker app
  says MLJS1 in plain words.
- **Security L2.** A "Waits for" left from Advanced shows in the task panel in Simple, read-only with Remove (a
  removal is a delete, never guarded); the waiting refusal (MLPT5) now says what to do, on the screens and in the
  worker app.
- **UI.** An unassigned task shows a person outline in a dashed ring labelled "Assign"; on a phone each project in
  the list is two lines (name and client; progress, due date, manager and status).
- **Tests added** in `tests/rls/simple-projects.test.ts`: Lira refused (MLJS0) for the switch, mark done and add
  stage; MLMSF; a cancelled project (MLMS2); Simple to Advanced to Simple; two calls at once (one wins, MLJS3);
  add stage both or neither; ticks and dependency removal in Simple; drafted, billed, credited (returned) and stopped
  states. `tests/e2e/worker-tasks.spec.ts` (a worker ticks and finishes a task on Simple) and the no-amount warning
  and the contract line in `tests/e2e/simple-projects.spec.ts`.

**Checks (17 Dec 2026):** `supabase db reset`, types regenerated (`--schema public`: the new column and two
functions only), `tsc` after `next typegen`, `eslint`, `prettier` on the changed files, `vitest run tests/unit`
(330 files, 6,030 tests), the full RLS suite with isolation (164 files, 5,085 tests) and the e2e specs projects,
simple-projects, project-tasks (with My tasks), project-kpis, project-scope, project-budget, project-milestones,
unbilled and invoices at 390px and 1440px pass locally.

## Not in Phase 8

The special-project overtime multiplier in `docs/DATA_MODEL.md` (`pay_ot_multiplier_bps`) changes worker pay and waits
for a rule in `docs/RULES_NIGERIA.md` and the owner's yes. Client portals beyond the accept link, time tracking by the
minute, and file versioning are later.
