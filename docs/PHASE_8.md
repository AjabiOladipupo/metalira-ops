# Phase 8: Projects

Owner brief (10 Dec 2026): "a standard and proper project manager module that can be used for a wide range of project
operations and business operation tasks, both digital projects and physical projects", with Lira as a project management
assistant: "the user can discuss scope of a project, and Lira can provide a plan, scope, KPI, metric etc. Costing where
needed is added physically by the project manager or operations manager."

Status: **plan agreed by the owner (10 Dec 2026)** with the four decisions below; **merge approval given 11 Dec 2026**
(owner: "Start Phase 8, merge approved"). Slice 8.0 is built (below).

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

## Not in Phase 8

The special-project overtime multiplier in `docs/DATA_MODEL.md` (`pay_ot_multiplier_bps`) changes worker pay and waits
for a rule in `docs/RULES_NIGERIA.md` and the owner's yes. Client portals beyond the accept link, time tracking by the
minute, and file versioning are later.
