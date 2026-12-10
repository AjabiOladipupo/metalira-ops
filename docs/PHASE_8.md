# Phase 8: Projects

Owner brief (10 Dec 2026): "a standard and proper project manager module that can be used for a wide range of project
operations and business operation tasks, both digital projects and physical projects", with Lira as a project management
assistant: "the user can discuss scope of a project, and Lira can provide a plan, scope, KPI, metric etc. Costing where
needed is added physically by the project manager or operations manager."

Status: **plan agreed by the owner (10 Dec 2026)** with the four decisions below. Starts after Phase 7 is signed off.
Merge approval for Phase 8 is not yet given; ask before the first merge.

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

## Not in Phase 8

The special-project overtime multiplier in `docs/DATA_MODEL.md` (`pay_ot_multiplier_bps`) changes worker pay and waits
for a rule in `docs/RULES_NIGERIA.md` and the owner's yes. Client portals beyond the accept link, time tracking by the
minute, and file versioning are later.
