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

## Not in Phase 8

The special-project overtime multiplier in `docs/DATA_MODEL.md` (`pay_ot_multiplier_bps`) changes worker pay and waits
for a rule in `docs/RULES_NIGERIA.md` and the owner's yes. Client portals beyond the accept link, time tracking by the
minute, and file versioning are later.
