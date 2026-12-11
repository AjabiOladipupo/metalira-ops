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

## Not in Phase 8

The special-project overtime multiplier in `docs/DATA_MODEL.md` (`pay_ot_multiplier_bps`) changes worker pay and waits
for a rule in `docs/RULES_NIGERIA.md` and the owner's yes. Client portals beyond the accept link, time tracking by the
minute, and file versioning are later.
