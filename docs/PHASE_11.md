# Phase 11: Simple by default

Plan, 21 Dec 2026. **Approved by the owner the same day with every recommended answer and merge approval** ("Yes to all your recommendations, build and merge").

**Why:** the owner's concern (21 Dec 2026) that the app feels bulky, and new customers will get stuck and need him to walk them through it. The research report
"Simple UX in workforce apps" (21 Dec 2026) studied Connecteam, Deputy, Homebase, Gusto and Jobber. Their common finding:
they feel simple because they **show less at once**, not because they do less. The report ends with 21 recommendations.
This plan turns all 21 into 16 slices in three waves.

**Not changing:** no rule in CLAUDE.md is changed by this phase. Two-person approvals, holds, money rules and Lira's safety rules stay exactly as they are.
Simple mode hides screens; it never removes a check. Every URL that exists today keeps working.

## Where the app stands today (checked in the code, 21 Dec 2026)

| Area | Today |
|---|---|
| Home | Up to 3 tiles (overdue invoices, my tasks, clock in crew), then a fixed sentence. No to-do list. |
| Menu | An owner sees 16 items in 6 groups (20 with "Me"). Settings has 18 cards over 28 pages. Reports isn't in the menu at all. |
| Sign-up | Name, company, email, then a 6-step wizard: plan, business details (12 fields), invoices and payments, clients, employees, ready. |
| After setup | No checklist. "What's ready for payroll" and "what blocks an invoice" are worked out, but only Lira shows them. |
| Refusals | About 638 database refusal codes. 24 files translate some of them; the rest show "The change was not saved." |
| Empty screens | 46 pages use the empty-screen component; few have a button or a next step. |
| Help | No help pages for managers. Workers' Help is Lira. |
| Bell | The bell in the top bar does nothing. |
| Emails | About 40 kinds of manager email, sent one per event. No daily summary. |
| Payroll page | Says "Pay cycle 20th to 19th, paid on the 25th" for every company, whatever they set. |
| Activation | Nothing measures how long a new company takes to its first roster, clock-in or invoice. |
| Subscription | No "cancel my plan"; only "Close the account" under Data and export. |

## The slices

Recommendation numbers (R1 to R21) are the report's. Every recommendation is covered at least once.

### Wave 1: what every customer sees (no or small migrations)

#### 11.0 Plain refusals (R5)
- One map, `src/lib/refusals.ts`: every ML code gives three plain parts: **why**, **who can do it**, **what to do next**. Example: "A second person must approve this payroll. Ask an owner or someone in Finance."
- `mutate()` and the server actions use it instead of "The change was not saved." The 24 area maps fold into it.
- A test reads every `MLxxx` code raised in `supabase/migrations` and fails if one has no entry, so new refusals can't ship without plain words.
- No migration. Security review (wording must never reveal data the person can't see).

##### What 11.0 built

- **One map**, `src/lib/refusals.ts` (the data is in `src/lib/refusal-text/*.ts`, split by code range so no file is huge): 788 entries, one for every `MLxxx` code the migrations raise (`errcode = 'MLxxx'`), plus the checklist codes (`MLCT2` to `MLCT9`) and the codes only the server or a comment names (`MLBF1`, `MLBU6`, `MLCL5`, `MLCL9`, `MLHO2`, `MLHO3`, `MLLB3`). Each is `[why, who, next]`; `refusalText(code)` joins them ("A second person must approve this payroll. An owner, a super admin or someone in Finance. Ask them."), `plainRefusal(code)` gives the parts, `refusalCodeOf(error)` finds a code on an error or down its `cause` chain, and `refusalTexts()` / `fieldedRefusals()` let an area map read its words from here.
- **`mutate()`** (`src/server/identity/mutate.ts`): a database error with a known code now says why, who can do it and what to do next (as an `invalid` error, so every form shows it); a spec that wrapped the error in the generic sentence "The change was not saved." with the code on its `cause` gets the plain words too; a spec that wrote its own words keeps them; an unknown code keeps the generic sentence. The subscription codes (`MLSU1` to `MLSU4`, `MLFK1`) keep the database's own sentence, which already names the owner and Settings, Subscription (the map still has an entry for each).
- **Per-area maps folded in:** the admin portal's `ADMIN_REFUSALS` (now derived from the central map; the same key set), the manager clock-in link map, the owner-change messages (`OWNER_DB_MESSAGES`), the no-show nudge, the sites and checkpoints map (with its fields), and the PJ.S simple-tools refusal now read from the central map. The sites, patrol rounds, rotations, incidents, team and every project mapper fall back to the central map for any code they don't list, instead of a generic error. Kept as they were on purpose: maps keyed by the app's own names rather than a database code (`TEAM_REFUSAL_MESSAGES`, `OWNER_REFUSAL_MESSAGES`, `CLEAN_REFUSAL_TEXT`, `MY_CLOCK_REFUSALS`, the contract activation checklist), and the few sentences that say something more exact than the shared one for a code several features raise (the `MLPT` patrol-round sentences, the `MLRT` rotation sentences, the `MLIN` incident sentences, the team invite and accept sentences).
- **Test** (`tests/unit/refusals/`): reads every `ML` code raised in `supabase/migrations` and fails when one has no entry (`REFUSALS_NEVER_SHOWN`, empty, is the explicit allow list: a code there needs a reason), fails on an entry for a code nothing raises, and checks every entry has a why and a next step with no placeholder, emoji, id or lower-case start; plus `mutate()` tests for the known, wrapped, own-words, unknown and subscription cases.
- No migration, no new table.

Claude defaults under the owner's delegation, 21 Dec 2026:
1. A code several features raise (about 130 do: `MLIN`, `MLPT`, `MLPC`, `MLPU`, `MLOB`, `MLPRD` and others) gets one entry that covers every use in neutral words, listing what is allowed ("Check the post's details: at least one day, ..."). An area that knows its own context keeps its more exact sentence as an override.
2. Wording says who by role, never by name or count of a record, and never whether a record the person can't see exists. Deliberately generic refusals stay generic: `MLMSE` ("This link can't be used."), `MLPAI` ("There is no company with that link."), the worker invite codes (`MLWI1` to `MLWI5`), the client accept link.
3. A refusal with no one to ask says so by leaving "who" empty (about half of them).
4. Known codes reach the screen as an `invalid` error (the message is shown), except the permission refusals (role, area, hold, confirmation, two-person rule: `PERMISSION_REFUSALS` in `src/lib/refusals.ts`), which stay `forbidden` so a route that answers 403 on it (the list export) still does. The words are the same either way.
5. Entries for the history guards ("kept as written") say what to do instead (add a new row, reverse, void), since a person only meets them through a screen that tried to edit a kept record.

**11.0 security review (PR #244, no High):** M1 and M2 and the Lows fixed in the same slice, no migration.
- M1: the words for `MLAR1` were wrong and garbled. The database raises it for a hidden area (CR.4, set-offs, certificates, exports, stores, projects, costs) and when Metalira support switched a module off, so the entry now says exactly that and names both next steps.
- M2: codes the database raises for more than one meaning carried the words of one feature. `MLAR2`, `MLOB1`, `MLOB3`, `MLOB4`, `MLOB5`, `MLOS2`, `MLPRD`, `MLPU6`, `MLSU9`, `MLTA5`, `MLCL1`, `MLIN5` and `MLTM2` now name every cause or stay neutral, each next step fits its own cause, and `MLOS2` adds "or wait for the hold or closure period to pass". They are listed in `OVERLOADED_REFUSALS`.
- Lows: `MLTM2` back to the generic sentence (no hint that an address is a worker's sign-in); `MLMC6` says who links and who unlinks; `MLBK1` includes HR; `MLPU6` is worded as a notice, not consent; `MLTA5` no longer sends a manager to "your manager"; `MLBF1` includes the "isn't 10 digits" case; `MLIN5` drops "tell your supervisor"; `MLPAF` has one next step; `MLPRD` one step per cause.
- Status: permission refusals keep `forbidden` through `mutate()`; the admin test pins `MLPAF` to `refusalText("MLPAF")` again.
- Test: every code in `OVERLOADED_REFUSALS` must exist and be raised in more than one place; every code raised from different functions with different messages must be marked overloaded or sit on `tests/unit/refusals/overload-baseline.json` (166 codes nobody has judged yet; the list may only shrink). That is a mechanical guess, not proof: it cannot tell that two messages mean different things, only that they read differently.

How to check: on a preview, as an owner, try to release a payroll run you prepared yourself, or approve your own bank-detail change; the message names who can do it and what to do. `pnpm test tests/unit/refusals`.

#### 11.1 "Needs you today" Home (R1)
- Home becomes a list of what needs this person now, each with a count and one button: timesheet days waiting, leave to decide, bank-detail and payroll approvals waiting for them, people invited but not joined, work ready to bill, overdue invoices, payroll due (with "N people not ready" from the existing payroll readiness check), certificates waiting a check, overdue tasks.
- Only rows the person's role, modules and areas allow; nothing at zero. When nothing is waiting: "All clear. Nothing needs you today."
- The bell shows the same count and opens the same list (it does nothing today). Lira's daily brief reads the same source.
- Fixes the hard-coded pay cycle text on the Payroll page and in the menu.
- No migration (reads under the person's own RLS). Screens at 390px and 1440px; e2e per role.

**What 11.1 built** (branch `slice/11-1-today-home`, no migration).
- `/app` Home is the "Needs you today" list (`src/components/home/needs-you-today.tsx`): each row is a count, a plain sentence and one button; nothing at zero; with nothing waiting, "All clear. Nothing needs you today." with the `all-covered` scene. Rows, in order: payroll to approve, bank-detail changes, company bank account change, timesheet days, leave, certificates waiting a check, payroll due, overdue invoices (the old tile's wording), ready to bill, worker app invites, manager invites, my overdue tasks. The "Clock in crew" link for line managers stays.
- Pure assembly and wording in `src/lib/home/today.ts` (unit tests in `tests/unit/home/today.test.ts`); the reads in `src/server/home/today.ts`: all run as the signed-in person under their own RLS (no secret key), in parallel, counts only (no name, pay figure or personal number is read). `getTodayList()` is a React `cache` and only Home calls it (see the bell, below). A read that fails shows "Couldn't check ..." and is never counted as zero.
- Who sees a row (`todayPlan`): the row's screen must open for them by the same `canAccessHref` the pages use (role pack, module, CR.4 area), plus: approvals only for roles that approve (`PAYROLL_APPROVERS`, `BANK_CHANGE_APPROVERS`, `COMPANY_BANK_APPROVERS`) and not while an owner hasn't confirmed their HR or Finance access (MLCR6 for payroll, MLCR8 for bank changes; `approvalStanding`, fail closed if the membership can't be read); requests the person raised, their own bank details and their own certificates are left out, as Lira's approvals read does (it reuses `countPendingRequests` and `countPayRunsWaiting`); timesheet days only those the person may decide (owner, admin, ops manager: all but their own; others: their reportees, as `private.timesheet_can_decide`).
- The bell in the top bar is a 44px link to `/app#today`. On Home it shows the count (a badge, "9+" past nine; the label says it for a screen reader), taken from the list Home just read (`PublishToday` hands it to the bell through a small client context, `src/components/shell/today-bell.tsx`). Everywhere else it is a plain bell with no number and the label "Needs you today". It never runs the Home reads itself (see 11.1 security review, M2).
- The Payroll page header reads the company's own pay cycle start day and pay day (`payCycleText`); the menu description is now "Prepare, approve and release your pay runs." and Settings > Payroll rules no longer states a fixed cycle. `nav.ts` changed only that one description line.
- `workersNotReady` (`src/lib/payroll/checks.ts`) counts distinct people with open timesheet days, no bank details or no pay rate (the three gaps that stop pay); missing RSA PIN, TIN or line manager don't stop a run, so they aren't counted. `loadPayrollNotReady` shares the readiness read.
- Tests: `tests/unit/home/today.test.ts` and `tests/unit/home/load-today.test.ts`, `tests/e2e/home-today.spec.ts` (owner and line manager, 1440px and 390px, bell, no horizontal scroll); `tests/e2e/ageing.spec.ts` now expects the overdue row `today-overdue` (absent when nothing is overdue).

Claude defaults under the owner's delegation (21 Dec 2026):
1. Payroll due shows from 7 days before pay day (the next pay day by the company's cycle and pay day) to the day itself, only when the coming run has people or a run exists; the readiness read runs only inside that window, so Home stays quick the rest of the month. It hides once the run is released.
2. Timesheet days count only days before today (today's shifts may still be running) in this pay period and the last; the button opens the older period first.
3. The payroll approval count leaves out runs the person prepared, worked out or submitted; the database also refuses anyone who changed the run in review (adjustment authors, anomaly acknowledgers: `private.payroll_run_touchers`), so a rare run may show that they can't approve. The row therefore reads "waiting for approval", not "your approval" (known limit, 11.1 security review L1; Lira's `countPayRunsWaiting` is unchanged).
4. Worker invites count open, unexpired invites for workers with no PIN yet; manager invites count open, unexpired ones.
5. Lira's daily brief is unchanged: it already reads the same registry reads with its own safety rules, and rebuilding it on Home's list would change what it says.
6. The bell links to the list rather than opening a popover (works without script, one source of truth). The number is shown on Home only and is as fresh as Home's last render (Home redraws after any action that refreshes it).

How to check on the preview: as an owner of a new company Home says "All clear" and the bell says nothing waiting; invite a manager from Settings > Team and Home shows "1 manager invited hasn't joined yet." with "See your team", Home's bell shows 1 and, from any other page, the bell opens the list (without a number); sign in as a line manager: only their own rows (leave, timesheet days, tasks) and the crew link; Payroll shows the company's own cycle and pay day.

Review: security review of the diff done (counts under RLS, gates by the page access check, MLCR6/MLCR8, no names): no High.

**11.1 security review** (no High; M1, M2, L2 to L4 fixed, L1 as decided):
- M1 a failed read is never "all clear". Home says "All clear" only when there are no rows and no failed reads (`isAllClear`); with failed reads and no rows it shows only "Couldn't check ...". The bell is plain (no number) and its label never says "nothing waiting" when any read failed (`bellState`). When the membership (standing) read fails, the approval rows this person would otherwise have (payroll to approve, bank-detail changes, company bank account) are not shown as rows (fail closed) and are listed as "couldn't check". A list that can't start (the company's today, the session or company read, creating the client) is `failedToday()`: Home says it couldn't check, and `getTodayList` never throws. Tests: `tests/unit/home/today.test.ts`, `tests/unit/home/load-today.test.ts`.
- M2 the bell no longer runs the 12 Home reads on every /app page. Counting only the cheap exact rows would make the bell disagree with Home's list (the number is one a row), so the number is computed only on Home and handed to the bell; elsewhere the bell is a plain link. Claude default: this was chosen over a cheap partial count because a badge that disagrees with the list is worse than no badge. The shell is not redrawn after an action, which is why a number off Home would go stale.
- L2 certificates: `created_by` null rows are kept (`.or("created_by.is.null,created_by.neq.<id>")`); worker invites count only active workers with an open, unexpired invite and no PIN set (a credentials row without a PIN is not signed up, as People > Worker app invites counts), read in pages with no 2,000-row cut; Payroll due keeps showing a regular run whose pay day has passed and isn't released (draft, review or approved, pay day in the last 60 days) with "Pay day was ..., 3 days ago.". Remaining caps, documented: a reportees list over the API's 1,000 rows (`my_reportees`) is cut at 1,000, as the timesheet screen's own filter is; the ageing and unbilled reads keep their own page limits.
- L3 "Prepare payroll" only for roles that can prepare (owner, super admin, HR with Payroll shown); Finance sees "Payroll is due" linking to the same page.
- L4 Home doesn't crash if a read throws (see M1); the Payroll page's company read failing drops only the cycle text (the old behaviour).
- L1 payroll runs waiting for approval may include a run the person can't approve (`private.payroll_run_touchers` bars adjustment authors and anomaly acknowledgers). There is no cheap exact RPC, so the row is worded "waiting for approval" without "your" (known limit).

#### 11.2 A shorter menu with plain names (R2, R7)
- Aim: 5 to 8 top items per role. Proposed for an owner with everything on:
  Home, Rota and attendance (Roster, Live attendance, Timesheets as tabs), People (with Leave and My team as tabs), Pay staff, Clients and billing (Clients, Ready to bill, Invoices, Money in as tabs), Money overview (Revenue, Costs, Stores, Reports as tabs), Settings.
- Plain names, proposed (owner to choose, see decisions): "Unbilled work" to "Ready to bill"; "Collections" to "Money in"; "Payroll run" to "Pay staff"; "Revenue" to "Money overview"; report names as questions ("What you'll pay staff this month", "Money clients owe you").
- Settings: the 18 cards grouped under 4 headings (Your company, Money and billing, People rules, Your account and data), with the rarely used ones under "More settings".
- Anything switched off disappears completely: menu, Home, Settings, emails (the certificate digest doesn't check today) and Lira.
- URLs don't change; only the menu does. Announced to customers a week before (AP.4 announcements).
- No migration.

**What 11.2 built** (branch `slice/11-2-shorter-menu`; no migration; no access rule changed):
- `src/lib/nav.ts`: `NAV` is seven sections (Home; Rota and attendance; People; Pay staff; Clients and billing; Money overview; Settings). `navForRole` filters exactly as before (packs, module, areas); Reports (`REPORTS_NAV_ITEM`) joins Money overview only where `canAccessHref` lets the viewer open it. `menuEntries` makes the menu: a section with two or more visible pages shows its own name and opens its first visible page; with one it links straight to that page under its own name; with none it is gone. `sectionTabs` and `activeMenuHref` drive the tabs and the lit entry. `pageAccess`, `EXTRA_PAGES` and every server check are untouched.
- `SectionTabs` (`src/components/shell/section-tabs.tsx`, slot in the app layout): the section's pages the viewer may open, as tabs at the top of each tab's own page only (not detail pages, not Home, Pay staff or Settings); one row that scrolls sideways at 390px. The "Me" group for a linked manager works the same way (My time, My hours, My leave, My pay).
- Renames, labels and page titles only (URLs unchanged): Ready to bill, Money in, Pay staff, Money overview, Rota and attendance; page eyebrows, back links, `AREA_LABELS` and the Lira refusal text follow.
- Settings index (`src/lib/settings-sections.ts`): four headings (Your company, Money and billing, People rules, Your account and data) plus a closed "More settings" (Departments, Certificates, Rotation patterns, Probation, Leavers, Overhead). A card shows exactly when its page would open (same `canAccessHref`); an empty heading is gone.
- Switched off disappears completely: the certificate digest (`src/server/people/certificate-digest.ts`) now skips a company with People off (TS caller; no migration needed). Home's copy already follows the modules (`homeCopy`).
- Tests: `tests/unit/menu.test.ts` (menu, tabs and Settings per owner, admin, HR, Finance, ops manager, line manager, a custom role with areas hidden, modules off, linked manager), `tests/unit/nav.test.ts` and `tests/unit/certificates/digest-modules.test.ts`; e2e `shell`, `auth`, `modules`, `custom-role-areas`, `overhead` and others updated to the new names, nothing removed.
- **Claude defaults (owner's delegation, 21 Dec 2026):** the tab row is not shown when one page is left (the menu names that page); Reports is a tab of Money overview for its own readers (owner, super admin, ops manager, Finance); Lira's link labels and daily-brief row names still say "Unbilled work" and "Collections" (they sit in recorded replays; change with the 11.9 Lira slice); report names as questions and the customer announcement a week before are left to the owner's release step.
- Check it on the preview: sign in as an owner (7 items at 1440px and in the 390px drawer), open Clients and billing (five tabs, no page scroll at 390px), turn People off in Settings > Company (People, Rota and attendance's Timesheets and the Settings cards for people rules vanish), sign in as a line manager (4 items).

#### 11.3 Empty screens and worker offline wording (R4, R9)
- Every list page's empty screen gets one sentence (what goes here), one main button, and where it fits "Import a file" or "Ask Lira", plus a help link (from 11.4).
- A test lists every page using the empty-screen component and fails if one has no action.
- Worker app: the Clock screen shows each punch as "Saved on phone" or "Sent", not only the banner. Icon labels already exist and stay.
- No migration.

##### What 11.3 built

- **The component:** `EmptyState` (`src/components/empty-state.tsx`) gained `secondary` (a second button), `help` (the slug of the manager help page, shown as a "Help" link to `/app/help/<slug>`, nothing when no page by that name explains a screen) and `noAction` (the reason there is no main button; never drawn, it is for the code and its test). Callers that pass only `message` still work. The slug is looked up in the small screens file, so client components can use it without shipping the pages' text (`helpTitleForSlug` in `src/lib/help/screens.ts`).
- **List pages:** People, Clients (and a client's sites, contracts, headcount, invoices), Contracts (rate card, posts, jobs), Ready to bill, Invoices, Money in (Collections, Bank statements), Payroll, Projects, Costs, Stores, Roster, Live attendance, Timesheets, Leave, My tasks, Incidents, Patrols, Certificates and Settings > Certificates and Rotation patterns now give one sentence, one main button for a role that may take the step, and the Help link. A role that may not is told who can ("No people yet. Ask an owner or HR to add people.") and sees no button. Every existing sentence an e2e spec reads is kept as the start of the new one.
- **Never a button to a page the person can't open:** `canOpenPages(...hrefs)` (`src/app/app/_shell/can-open.ts`, render only) answers from the session's packs, areas and the company's modules (`canAccessHref`). Used for buttons to another screen (Ready to bill, Timesheets, Roster, Clients, Projects, Invoices, Certificate settings). Buttons that stay on the same page (to the add form below, to clear a filter) check the same flag the form checks.
- **"Import a file" and "Ask Lira":** People shows "Import a file" for roles that may import (owner, super admin, HR), else "Ask Lira to add my people" when Lira is on and the person can use it (`liraReadyForPage`). Money in's main button is "Import a bank statement". Ask Lira is not added elsewhere (Claude default: only where Lira can do the first step today).
- **Filter-only and section empties** (a month with no figures, a tab of a queue, a project's empty section with its form below, an all-clear state) carry `noAction="..."` with the reason. Filtered lists say how to clear: Costs "Show every cost this month", Timesheets "Show every day in this period", Invoices "Show all invoices".
- **Test:** `tests/unit/empty-states.test.ts` reads the source, finds every `<EmptyState` tag, and fails when one has neither `action` nor a written `noAction` reason (the only exception is the placeholder page, owned by the menu slice), when `help` is not a plain slug of a page that exists, when a main list page has no `help`, or when a sentence has an exclamation mark or emoji. `tests/unit/empty-state-component.test.tsx` renders the component.
- **Worker app:** the Clock screen has a "Your recent punches" list (`PunchList`, `src/lib/punches/punch-list.ts`): each punch with its state written out, "Saved on phone" (queued or sending, from the phone's queue), "Sent" (the server's last punch: the phone deletes a punch once the server has it) or "Not accepted" (refused). The offline banner and the done screen's lines are unchanged; icons keep their text labels. At most 5 lines.
- **e2e:** `tests/e2e/empty-screens.spec.ts` (not run locally; CI runs it): a fresh company's People and Clients pages show the sentence, button, "Import a file" and Help link at 390px and 1440px; an operations manager on People sees "Ask an owner or HR to add people." and no button.
- **Claude defaults (owner may change):** the empty screens use the owner-approved menu names ("Ready to bill", "Money in") in their sentences; screens with no help page (Costs, Stores, Certificates, Rotations, Revenue) show no Help link rather than a loosely related one; Ask Lira only on People; the Clock punch list sits under the flow, not inside it, so the main button keeps its place; "sending" counts as "Saved on phone".
- **Security-review checklist run on this diff (no subagent available):** buttons to other screens go through `canOpenPages` or the flag the destination's form uses; messages name roles that can act, never a person or anything the reader can't see; the Help href is built from a literal slug checked against the screens file, never from input; no new action, route, table or query beyond reading the session and company already cached for the page; `can-open.ts` is render only (the page-session boundary test passes); the punch list reads only the signed-in worker's own phone queue and the server's last punch the page already read. No High or Medium found. The coordinator runs the independent review.
- **How to check on the preview:** sign up a new company; open People (sentence, Add an employee, Import a file, Help), Clients, Invoices, Ready to bill, Payroll, Projects; sign in as an operations manager and open People (no button, says who can); in the worker app open Clock after a punch with the network off ("Saved on phone"), then on (it becomes "Sent").

##### 11.3 security review (21 Dec 2026, no High or Medium)

L1, L2, L3 and L6 fixed; L4 and L5 accepted.
- **L1 fixed:** on Stores the "Record a purchase" button shows only when the "Record a movement" section is drawn (a store the person may move stock in and at least one active item). Otherwise a store manager sees "Add an item first" pointing to the Items section, and anyone else is told who adds the items (the Items section is drawn for managers only).
- **L2 fixed:** the empty People screen offers "Ask Lira to add an employee" (one by one, `people.lira_add_worker`) to people editors who cannot import a file (admin, a custom Admin pack without HR). Owner, super admin and HR keep "Import a file".
- **L3 fixed:** Leave's empty screen shows "See leave policies" only to roles that can edit leave setup (`canEditLeaveSetup`); others see the sentence and Help only (a written `noAction` reason).
- **L6 fixed:** `tests/unit/empty-states.test.ts` now requires a main `action` (not only `noAction`) on the first empty screen of People, Clients, Invoices, Ready to bill, Money in, Payroll, Projects, Roster, Timesheets, Leave, Costs and Stores (an `undefined` for a role that cannot act still counts), and runs the no-exclamation-mark and no-emoji check on every string inside a `message` expression (ternaries and templates), not only plain strings.
- **L4 accepted:** the punch list shows times in Africa/Lagos, as the existing clock flow does.
- **L5 accepted:** "Sent" is the server's last punch whoever recorded it (a supervisor's crew punch included); a punch can show twice for a moment (queued and sent), and the list sorts device time with server time mixed.

#### 11.4 Help pages (R19)
- `/app/help` for managers: short task pages ("Publish your first roster", "Run payroll for the first time", "Send your first invoice"), grouped by role and by industry (security, cleaning, facility management). Search by title.
- A "Help" link on each page header opens the page about that screen. Worker app: a few pages beside Ask Lira (clock-in, leave, payslips, offline).
- Pages are files in the repo (`content/help/*.md`), so they change with the app and need no service.
- Working rule from now on: any question the owner answers twice becomes a help page or an empty-screen sentence.
- No migration.

##### What 11.4 built

- **Content:** `content/help/*.md`, 22 manager task pages and 4 worker pages, each with front matter (`title`, `summary`, `audience`, `group`, `order`, `roles`, `industries`, `screens`, `updated`). The text was written from the screens' own code (button names, who may do what, the two-person rules) and links only to `/app/` and `/m/` paths. Nothing is said about tax or law beyond a link to the screen. After editing, run `node scripts/help/sync-help.mjs`: it writes `src/lib/help/pages.generated.ts` (the pages) and `src/lib/help/screens.generated.ts` (only screen to page, small enough to ship to the browser). The unit test fails while they differ from the Markdown.
- **Manager help:** `/app/help` (search by title, filter by role and by industry as plain links so every view is a URL, pages grouped under seven headings) and `/app/help/[slug]`. Readable by every manager role and by a custom role holding only the Projects pack (`EXTRA_PAGES`, no area, no module, so it stays open whatever is switched off). No top-level menu item: Help is in the user menu.
- **Help link:** `HelpLink` (client, `usePathname`) in `PageHeader` beside the title, inside a Suspense boundary; `helpForPath` matches the path against each page's `screens` patterns (`[name]` matches one segment, a fixed segment wins). It shows nothing on a screen no page explains.
- **Worker app:** `/m/help` keeps Ask Lira and every gate unchanged and adds a "Guides" list under it; `/m/help/guide/[slug]` shows a guide. With worker Lira off or unavailable the screen now shows the guides above the plain sentence it always had.
- **Safe reader:** the guides use Lira's reader (`parseLiraMarkdown`, no HTML, images never load). `parseInline` and `parseLiraMarkdown` gained an optional link check (default unchanged) so a help page may link `/m/` paths too: `isSafeHelpHref` accepts only `/app/...` or `/m/...` of lower-case letters, digits and hyphens (no query, host, `..`, `//`); a worker page links only `/m/`. A link must also be written in the page (the allowed list is read from its own text).
- **Tests:** `tests/unit/help/help-pages.test.ts` (front matter, every screen exists as a route in `src/app`, every link is safe and points at a real route or help page, no HTML, images or bare URLs, generated files current, search, filters, grouping, link matching, access) and `tests/e2e/help-pages.spec.ts` (not run locally; CI runs it).
- **Claude defaults (owner may change):** the worker pages are listed on the worker Help screen, not in the manager index; the index search matches title and summary; a page ends with "Open this screen" buttons only for screens with no `[id]`; "Checked against the app on <date>" shows the `updated` date.
- **How to check on the preview:** open the avatar menu and choose Help; search "payroll"; open a page; open Payroll and press Help in its header; open Home (no Help link); open `/m/help` on a phone width and a guide.

##### 11.4 security review

No High or Medium. L1 fixed: `/m/help/guide/[slug]` now checks the worker session on the server (`requireWorkerPageSession()` in a Suspense-wrapped `SessionGate`, as the other worker screens do), with `notFound` unchanged. L2 fixed: the bank-detail, first-payroll and Lira help pages now say that HR or Finance access a super admin gave can't approve worker or company bank-detail changes, or approve or release payroll, until an owner confirms it (Settings > Team, Confirm), list super admin among worker bank-detail approvers, and say a custom role can have Lira switched off. L3 accepted, no change.

CI e2e fix (21 Dec 2026): a full page load of `/app/help/<slug>` failed the production build's prerender ("uncached or runtime data ... outside Suspense", Cache Components) because the page awaited `params` in `generateMetadata` and the page body ahead of any Suspense boundary, after `generateStaticParams`. Both help slug pages now follow the repo's pattern: a synchronous `Page` that hands `params` to an inner async component inside Suspense (the manager one inside `RouteGate`), `generateStaticParams` and `generateMetadata` removed, a static title "Help". Claude default: the per-page browser title is gone; an unknown page shows the not-found screen, and the spec checks the screen, not the 404 status (the status line may be sent before the page reads its slug).

### Wave 2: the first day (migrations)

#### 11.5 Sign-up questions and a setup checklist (R3, R10, R14, R16)
- The wizard shrinks to one short screen after sign-up: company name, industry (Security, Cleaning, Facility management, Other), number of staff, "Do you send invoices to clients from Metalira?", "Do you run payroll here?". Every answer changes something: modules on, Simple mode, the starter kit, the checklist.
- Then Home shows a checklist of 5 items, the first already ticked: Company details (done), Add your first site, Add your people (import a file first, or one by one), Publish a roster, See your first clock-in. Each item opens the real form. It hides itself when done; ticks come from real data, never from a click.
- **The first win is a clock-in, not a payroll run.** VAT, invoice numbers, bank account and payroll rules move out of the first day into two later checklists (11.7).
- Migration: `company_setup_answers` (insert-only, the answers and when), `setup_checklist_dismissals`. RLS, isolation test, audit, 9.2 deletion bypass on any DELETE trigger.
- Existing companies keep their setup; they see the checklist only if they haven't finished it.

#### 11.6 Industry starter kits (R11)
- Chosen at sign-up, applied once, all editable afterwards: a security company gets a guard post example, day and night 12-hour shift patterns, a patrol checkpoint example and its incident kinds; a cleaning company gets morning and evening shifts and a cleaning task checklist; facility management gets a mix. Each kit has a one-page guide in Help.
- Never seeds pay rates, tax or legal settings (no invented Nigerian rules).
- Migration: `apply_starter_kit` (owner, super admin), audited, refused twice.

#### 11.7 "Get ready to bill" and "Get ready for payroll" (R14, R16)
- Two checklists that appear when the company first needs them (first client added; first payroll period nearing): bill: VAT status, invoice numbering, the bank account clients pay into (with its existing verification), first invoice. Payroll: pay day, pay rates, bank details and RSA PINs (who's missing, by name, from the existing readiness check), a second approver, first run.
- They put on screen what only Lira shows today.
- No new tables (built from existing readiness reads and 11.5's dismissals).

#### 11.8 Company Simple mode (R12)
- A company setting, Simple (default for new companies) or Full, switched by owners and super admins, like Project tools today.
- Simple hides: Money overview (Revenue, Costs, Stores, Overhead), Unbilled work as its own item (it becomes the first tab of Invoices), and advanced settings (Rotation patterns, Overhead, Departments, Probation, Leavers, Certificates) under "More settings".
- Hidden means hidden from the menu, Settings and Lira's offers; the data, rules and permissions are untouched, and a direct link still works for those allowed (owner decision below).
- Migration: `organisations.app_mode`, `set_app_mode` (audited).

##### What 11.8 built

Branch `slice/11-8-simple-mode`, migration `20261222110000_simple_mode.sql`. A company is **Simple** (new companies) or **Full** (companies that existed before). It only hides: no screen, rule, check, refusal or permission changes, and nothing is deleted or locked when it changes.

- **Setting and default.** `organisations.app_mode` (`simple` or `full`, a check constraint). The column is added with the default `'full'` (so every company that exists when the migration runs is Full) and the default is then changed to `'simple'`, so every company made afterwards (sign-up, Google sign-up, the admin portal's provisioning) is Simple. Chosen over setting it inside each creating function: no existing function is restated, and a creator added later is Simple too. A company whose row can't be read counts as Full (`appModeOf`), the side that hides nothing.
- **`set_app_mode(p_organisation_id, p_mode)`** (public security-invoker wrapper over `private.set_app_mode`, a definer with an empty search path): owners and super admins only (42501 otherwise, another company too), Settings must be shown to the role (MLAR1), only `simple` or `full` (22023), never through Lira (new code `MLSM0`, plain words in `src/lib/refusal-text/qy-sx.ts`), the same value again changes nothing and writes no audit row, otherwise an audit row `company.app_mode_changed` (who, before, after). Like Project tools it isn't blocked while a company is read-only. Registry `company.set_app_mode`, `agent: false`.
- **Menu.** `navForRole(who, modules, appMode = "full")` (`src/lib/nav.ts`): in Simple it leaves out Money overview's items (Revenue, Costs, Stores; the section is gone), moves **Reports** under Clients and billing (for the roles that may open it, as before), and folds **Ready to bill** into the Invoices tab for anyone who can open both (a role that shows Ready to bill but hides Invoices keeps its own item). `NavItem.covers` makes the Invoices tab light, and show the section's tabs, on `/app/unbilled`. The default argument means every existing caller and test is unchanged.
- **Ready to bill inside Invoices.** A small "Billing steps" row (`BillingTabs`, `billingTabs()`) at the top of `/app/invoices` and `/app/unbilled`: Ready to bill first, then Invoices. Only in Simple, only for someone who may open both pages. Both URLs are unchanged.
- **Settings index.** `visibleSettings(opens, appMode)`: in Simple Overhead is left out (it shares costs across the sites of Money overview, which Simple hides). Departments, Certificates, Rotation patterns, Probation and Leavers were already closed under "More settings" in both modes (11.2) and stay there.
- **Home.** Unchanged by Simple. Simple only changes menus: the certificates row ("certificates uploaded by workers waiting for a check") stays on Home, because it is the only Home prompt for a worker's upload that does nothing until an editor confirms it (owner decision, 4 Dec 2026). Review L1 first hid it; that was reversed and the mechanism (`SIMPLE_HIDDEN_ROWS`, `todayPlan`'s mode argument) removed. Every Home row stays, "Bill the work" included.
- **Lira.** Only the offers change: the links under an answer skip the screens Simple hides (`hiddenInSimple`: `/app/revenue*`, `/app/costs`, `/app/stores*`, `/app/settings/overhead`), and the prompt gets one line ("keeps its menu simple ... answer questions about them when asked, but don't suggest them, never say they are switched off"). The tool list is by role and area exactly as before, so a read still answers.
- **Settings > Company** has a "How much of the app to show" control (Keep it simple / Show everything) beside Project tools; owners and super admins switch it, others read it. Help page `content/help/simple-or-full.md`.
- **Tolerates the migration arriving after the deploy.** The mode is not in the company read's column list (`COLUMNS` is as before this slice). `readAppMode` (`src/server/identity/app-mode-read.ts`) reads `app_mode` in its own select, inside a try/catch: any error (for example "column app_mode does not exist" when Vercel deploys before the production migration), a missing row or an unknown value reads as Full. `getCompany` runs it beside the company select, cached per request and organisation (`cache`), so the 70-odd call sites still make one extra small read at most; Lira's `specs.ts` takes the mode from the same helper. So a deploy that reaches production first only shows everything (Full) until the migration lands, and no page fails. Tests: `tests/unit/identity/company-app-mode.test.ts` and "reading the mode when the column isn't there yet" in `tests/unit/simple-mode.test.ts`.
- **Hidden screens stay reachable.** `pageAccess`, `EXTRA_PAGES`, `RouteGate` and every server check are untouched; direct links to Revenue, Costs, Stores, Overhead and Ready to bill open for anyone allowed.
- **Tests.** `tests/unit/simple-mode.test.ts` (mode value, menu per role in both modes, "never adds a page and every item opens" over roles and module sets, tabs and the lit entry, Billing steps, Settings, Home), `tests/unit/lira/simple-mode.test.ts` (links, tool list, prompt), `tests/rls/simple-mode.test.ts` (default for a new company and the migration's order for existing ones, the roles, another company, audit row and no row for no change, 22023, Data API, MLSM0, the spec's roles, nothing deleted or locked), `tests/e2e/simple-mode.spec.ts` (owner switches in Settings > Company: Money overview leaves the menu, Ready to bill inside Invoices, Overhead out of the index, hidden pages still open, back to Show everything; 1440px and 390px). The e2e helper `createOwner` now puts its company on Full (like the companies that existed before) so the older specs keep their whole menu.

Claude defaults under the owner's delegation, 21 Dec 2026:
1. The default is set by the column, not by each creator (above).
2. Reports stays in the menu under Clients and billing in Simple (not under Money overview), for the roles that open it today.
3. Stores is hidden for everyone in Simple, so a line manager who keeps a store has no menu entry for it (the page still opens by its link; Home and Lira are unchanged). A company that uses Stores chooses Show everything.
4. Overhead leaves the Settings index in Simple; the other five advanced pages were already under "More settings".
5. Home drops no row in Simple (review L1): the certificates row stays so a worker's upload waiting for a check is still prompted.
6. Lira's offers: links and one prompt line only. Reads and cards are not removed, so the answers of a Simple company's owner are the same as before. Lira's daily brief wording is unchanged.
7. A role that can open Ready to bill but not Invoices (a custom role) keeps Ready to bill as its own menu item.
8. Like Project tools, switching isn't blocked while a company is read-only (it changes no data).

11.8 security review (no High; M1 fixed, L1 fixed, L2 L3 accepted):
- **M1 (deploy order), fixed.** See "Tolerates the migration arriving after the deploy" above.
- **L1, fixed.** Simple no longer hides the certificates row on Home (above).
- **L2, accepted.** Lira offers no link to a screen Simple hides, even to someone who asks about it by name; the screen still opens by its address and Lira's reads still answer.
- **L3, accepted.** The header wording of the control ("How much of the app to show") stays as built.

How to check on the preview: sign up a new company (it is Simple: no Money overview in the menu, Clients and billing has Clients, Projects, Invoices, Money in, Reports; open Invoices, Ready to bill is the first of two small tabs; Settings > More settings has no Overhead). Open `/app/revenue` by its address: it still opens. In Settings > Company choose Show everything: the whole menu returns. A company created before this slice is already on Show everything. `pnpm test tests/unit/simple-mode.test.ts tests/unit/lira/simple-mode.test.ts`; the RLS file runs in CI.

#### 11.9 Lira as the "what do I do next" guide (R6)
- Two new reads: `setup.progress` (the checklists' state) and `help.search` (the help pages). Lira answers "what should I do next?" with the next unticked item and a button to the form.
- Unit tests and recorded replays only. No live model calls without the owner's yes.
- Photo of a paper rota read by Lira (R16, optional): **not in this plan unless the owner approves it**, because every photo is a paid model call.

### Wave 3: money, people and running the business

#### 11.10 Business as one chain (R13)
- Clients and billing shows the chain at the top: Clients, Ready to bill, Invoices, Money in, with counts. Each step ends with the next button: after "Draft invoices" comes "Open the drafts"; after posting comes "Send"; a sent invoice shows "When the client pays, upload your bank statement".
- No migration. Money review.

#### 11.11 Workers fill in their own details (R15)
- When adding a person the owner enters only name, phone, site and pay; the rest comes from the person through the existing self-onboarding link (U.4).
- New: "Copy the link" so the owner can share it themselves when there's no email (Metalira still sends no SMS or WhatsApp, rule 8), and "Ask for missing details" for existing workers missing a bank account or RSA PIN.
- Bank details still go to a second approver (rule 10). Security review.

#### 11.12 Money effect before saving pay rules (R17)
- Before saving an overtime, holiday or attendance rule: "If this rule had been in force for the whole of the last released payroll (period), it would have cost ₦X more (N people)", worked out by the payroll engine on the last released period. Only for roles that see pay.
- No migration. Money review.

##### What 11.12 built

- **One line before saving:** "If this rule had been in force for the whole of the last released payroll (20 Sep 2026 to 19 Oct 2026), it would have cost ₦3,750.00 more (1 person)." on Settings > Payroll rules ("Add a version", which covers the overtime rate, off-day minutes and every statutory figure; and Public holiday pay) and Settings > Company > Attendance. It sits with the preview the forms already had, so Save is still the second press. No migration, no new table, nothing written.
- **The payroll engine, twice, in memory.** `previewPayRuleEffect` (`src/server/payroll/rule-effect.ts`) works the company's latest released, not reversed, regular run out with `calculateRun` (the code the run itself uses) under today's rules and again with the proposal, then compares each worker's cost to the company (pay plus employer pension, NSITF and ITF, `employerCostKobo`, integer kobo). `calculateRun` gained one option, `whatIf` (`src/lib/payroll/what-if.ts`): a proposed rule set put over every day of the period, one holiday multiplier, or worked minutes by timesheet line. A what-if never reads bank details (they need the secret key and don't change cost) and is never saved. Both sides use today's records, so a day approved late or a correction is on both sides and cancels; when today's records differ from what was released, a note says so with the amount ("Both sides of this comparison use today's records, so that difference isn't caused by the rule").
- **Who sees what.** Owner, super admin, HR and Finance with Payroll shown get the total, the count and per-person rows (names, before, after, change; 25 at most, then "and N more"). Anyone else gets the sentence "The cost of this change is shown to owners, HR and Finance. Ask an owner, HR or Finance for the cost." and no figure and no name (payroll reads need the pay role in the database, so nothing is worked out for them at all). The effect specs ask for exactly the roles, area and module of the change they preview.
- **No released run:** "No payroll has been released yet, so there is nothing to compare. The cost shows here after your first released run." A failing engine never blocks the preview: it says the cost couldn't be worked out and Save stays possible (the log holds an error name and code only).
- **Attendance (two presses now).** The first press ("Preview the effect") shows what the minutes would have done to the last released period; the second ("Save changes") is the old save, unchanged. Findings from the code, not guesses: approved days are never rebuilt when the setting changes (only waiting days are), a day with no clock-in is a no-show whatever the no-show time says once the day is over, and a late day is flagged, never deducted. So: **the no-show time** is explained ("only decides when a missing clock-in first shows as a no-show on the live board ... never changes a day already worked or its pay") and never counted; **the late grace** is worked out day by day from each day's clock-in minus its rostered start (punches, shifts and corrections read as the signed-in person; days with minutes set by a correction or a voided punch can't be judged and are left out): "3 days would no longer count as late (1 person)", and for pay readers the engine prices the worked minutes that move (only hourly pay follows minutes). When flags move and pay doesn't: "No effect on pay; changes which days are flagged." Anyone who can't read payroll runs sees the flag counts over the last 31 days and no figure.

Claude defaults under the owner's delegation, 21 Dec 2026:
1. The cost measure is the employer cost (pay plus employer pension, NSITF, ITF), the number the run's own total shows, not take-home.
2. "Add a version" previews the whole proposed version (any figure, statutory ones too), not only the overtime and off-day fields, because the engine takes it whole and a partial answer would mislead. The proposal is applied to every day of the last released period as if it had been in force.
3. The holiday preview replaces the company's holiday rates with the proposed multiplier over the whole period; the overtime rate also prices holiday work, so changing it moves holiday pay too (the preview shows both).
4. A worker the engine can't work out on either side is left out of both and counted in a note, never shown as ₦0.
5. The attendance form is two presses everywhere (preview, then save) so the effect is always seen before saving; the minutes are not blocked by a failed preview.
6. A grace change is judged from the days of the last released period (all statuses); a day already approved keeps its stored minutes and flags in reality, so this answers "what would last period have looked like".
7. A non-pay role's attendance days use the last 31 days because they can't read the payroll runs that name the period.

##### 11.12 money review (no High; M1, M2, L1, L3, L4 fixed; L2 accepted)

- **M1 the baseline is today's rules, not the last run's.** Both sides of the comparison now use the rule version in force today (the one the forms are based on): it is put over every day of the period on both sides (`rulesInForceToday`, then a what-if rule set), so a newer version added since the last run, or an older one that applied on some days, never shows up as the rule's effect. The run's own version id is only the fallback when no version is in force today. When the last run used a different version (or another version applied on a day of the period) a note says: "Last payroll used an earlier version of the rules; both figures here use today's rules." and the "records drifted" note is left out (the gap is the rules', not the records'). Engine test: the run's rule set differs from the current one and the answer equals the one for a company on today's rules only (it fails with the old code).
- **M2 bounded reads, a limit, fail closed.** The attendance day reader reads at most 10,000 days: at the cap it throws and the screen says "There are too many days in this period to preview here (over 10,000). You can still save the minutes." (no flag count from part of the days, no truncation). Corrections, clock-ins and shifts are read in slices run four at a time instead of one after another. Each preview takes one place in the existing per-person database limit (`report_download_allowed`: 5 a minute and 30 an hour, any company; the same helper the document-style sample uses, no new migration), taken once per press even though attendance also prices the days; over the limit it says "You've asked for a lot of previews just now. Wait a minute and try again. You can still save the rule." and reads nothing. Claude default: the preview shares that limit with report downloads (a dedicated 10-an-hour limit would need a migration).
- **L1 wording.** The sentence now says what it is: "If this rule had been in force for the whole of the last released payroll (period), it would have cost ₦X more (N people)." (and the "cost the same" variants), in the code, unit tests and here.
- **L3 scope note.** Under the figure: "Regular payroll only (final pay and other off-cycle runs are not included)." Claude default: the lead's wording also named earlier-period arrears, but the regular run does include them (and the what-if prices them), so the note names only what is left out.
- **L4 no timesheets, no false comfort.** A role whose areas hide Timesheets reads no days (row-level security answers with no rows, not an error), so the attendance preview says "You can't see timesheets, so the effect on days can't be shown." and reads nothing, never "No day would change (0 days checked)".
- **L2 accepted.** The figure is the employer cost of the one period. Year-to-date effects (a worker's PAYE and net pay over later months, which the engine does carry) are not shown, only that period's cost to the company; the sentence says "cost".
- **Forged `intent=save` is UX only.** The attendance form's two presses are a convenience: a hand-made request with `intent=save` saves without a preview, exactly as the old form did. Nothing is bypassed: the save is the same specification with its roles, Zod and audit row.

How to check on the Vercel preview: as HR or the owner open Settings > Payroll rules, Add a version, change the overtime rate to 1.5, press Preview changes (a company with no released run says so; one with a released run shows the ₦ line and the people), and Settings > Payroll rules > Public holiday pay, Preview. In Settings > Company > Attendance change "Late after" and press "Preview the effect", then "Save changes". As an admin the attendance preview shows days and "Ask an owner, HR or Finance for the cost", never a figure. Tests: `tests/unit/payroll/rule-effect-engine.test.ts` (the real engine through a stand-in client: the preview equals the engine's answer when the rule is stored, to the kobo, for an overtime multiplier, a holiday multiplier and attendance minutes; no secret key, no bank reads; no released run; a role without pay; drift; a failing engine), `rule-effect-pure.test.ts`, `rule-effect-actions.test.ts`, and `tests/e2e/payroll-rule-effect.spec.ts` (plus lines in `payroll-rules.spec.ts` and `payroll-final-pay.spec.ts`).

#### 11.13 Corrections that explain themselves (R18)
- Payroll reversal, credit note, timesheet reopen and invoice reversal screens open with three lines: what happened, what this changes (amounts first), the one next step. Uses 11.0's map.
- No migration. Money review.

##### What 11.13 built

Branch `slice/11-13-corrections`. No migration, no new read, no write path, no new money maths: the screens already load every figure, and the builders only put them into words.

- **`CorrectionExplainer`** (`src/components/correction-explainer.tsx`): a server-safe block of three labelled lines, "What happened", "What this changes", "The next step", then an optional "Before you start" list of refusals the page already knows about. It stacks at 390px (a `dl`, no table). Test ids: `correction-explainer`, `correction-happened`, `correction-changes`, `correction-next`, `correction-notes`.
- **Pure builders** in `src/lib/corrections/` (`explainer.ts` the shape and `refusalNote(code)`, which reads 11.0's map and throws on an unknown code; `payroll.ts`, `invoices.ts`, `payments.ts`, `timesheets.ts`, `bank-changes.ts`). Each takes figures the page already has and returns `{ happened, changes, next, notes? }`. Amounts go through `formatNaira` to the kobo (no `whole`), so a line says exactly what the screen's own figure says.
- **Where they open**
  - Payroll run (`/app/payroll/[id]`): "Reverse this run" (approved, not released: the run's net, the negative copy, a second person in Finance, what is voided and carried, the period reopening; note: "Whoever asks can't also approve it.", and `MLRV5` when the bank file was downloaded); the second person's "Approve or decline" (who asked and why, net -₦X, what approving voids, that declining changes nothing; notes `MLRV5`, and `MLPOA` when the reversal holds the viewer's own pay; for the person who asked, or anyone else on the run's touchers list, the next step is "A different person approves this" with the `MLRV4` note, using the same `visibleTouchers` check as the approve preview); "Return to HR" in the Period step and inside "Return to HR instead" on the approval panel (net, who prepared it and is told, nothing posted or paid); "Correct a released payslip" (how many, the newest, that the released payslip never changes).
  - Invoice (`/app/invoices/[id]`, "Credit this invoice"): the invoice's total, paid, still owed and earlier credit notes; "a credit note leaves INV-N unchanged and takes what you credit off what the client owes", what is left to credit before VAT, where the part beyond what is owed goes (client credit, WHT kept), bill again. There is no separate invoice reversal screen: a posted invoice is corrected only by a credit note (rule 5).
  - Money in (`/app/collections`): "Reverse" on an allocation (its amount, WHT and VAT withheld as stored, the invoice's state, "owes that much more again", the receipt).
  - Timesheets (day panel): "Reopen" (hours stay; the Work Unit is cancelled; one conditional note about a payroll run, see default 3) and "Adjust hours" (the day's minutes and punches now; originals stay). The bulk adjust and bulk reopen previews (TS.1, TS.3) are unchanged.
  - Bank-detail changes: "Withdraw request" and "Stop" on a worker's change (people card, approvals) and on the company's account (Settings > Where clients pay): the new and the current account (masked), who approved, when it would have taken effect, "payouts / invoices keep using the current account", the history row.
- **Kept as they were:** the long text above each form where it said something the lines don't (the two-person and hold paragraphs on the bank-account page, the approval panel's "check the control totals" paragraph, the reopen form's own note); every refusal, hold, preview and permission. Nothing is hidden or removed.
- **Tests:** `tests/unit/corrections/builders.test.ts` (every builder with amounts to the kobo, singular and plural, the null and empty cases, the refusal notes equal to the map's words, no emoji or placeholder, no figure the caller didn't pass); e2e additions in `tests/e2e/payroll-reversal.spec.ts` (the run's net and the notes before asking, the approver's lines) and `tests/e2e/credit-notes.spec.ts` (the invoice's total and what it owes before the credit form), auto-waiting assertions; not run locally (no Playwright or Docker here).

Claude defaults under the owner's delegation, 21 Dec 2026:
1. The reversal's net is the run's stored net, shown negative once; the explanation never adds, subtracts or estimates (no "the invoice will owe ₦Y"): where a result depends on the data it says "owes that much more again" and leaves the figure to the existing preview.
2. "Before you start" shows only refusals the page can already tell are coming (a downloaded bank file, the viewer's own pay, a day that may sit in a payroll run), worded by the central map; refusals it can't know (a second approver missing, a period already paid) stay with the refusal when it happens.
3. The reopen day's note is conditional ("If this day is already in a payroll run, reopening is refused; Finance can return the run.", the words of `MLTA8`) because the day panel doesn't read whether a run holds the day; `MLTA5` (posted period) is not mentioned because Reopen never shows for a posted period. The timesheet builders carry the plain words and import no refusal map, so the client board's bundle doesn't take `@/lib/refusals`.
4. No explainer on the bulk previews, the discard-draft panel, the credit-note send or the statement-line "ignore": each already shows its own preview, and they correct nothing posted.

##### 11.13 money review (no High; M1 to M3, L1 to L4, L6, L7 fixed; L5 accepted)

- M1: "Credit this invoice" shows no "left to credit" total for a deposit invoice (whatever the deposit read returns) or for a final invoice with any deposit-deduction line: the engine credits only what is left after the deposit there, so the line sum would overstate it.
- M2: the "Approve or decline" explainer no longer sends the person who asked for the reversal to "Check and approve" (the database refuses them, `MLRV4`, rule 10): they see "A different person approves this" and the `MLRV4` note. The ask screen says "Whoever asks can't also approve it."
- M3: the reopen note is conditional (default 3 above); `MLTA5` dropped.
- L1: the timesheet builders import no refusal map, so the client board bundle stays small.
- L3: the credit explainer says again that a credit note reverses a line with its VAT and any expected WHT, that cost and milestone lines return to Ready to bill after a full credit, and shows withholding (WHT, VAT withheld) apart from "paid" so paid plus owes isn't read as the total.
- L4: the correct-a-payslip example reads "For example, you can correct <worker>'s <month> payslip". L6: a company bank change held without notice prints no past "until" date. L7: a ₦0 net reads ₦0.00, not -₦0.00.
- L5 accepted: left as built.

How to check on a preview: as Finance, open an approved, unreleased run, Submit step: the three lines show the run's net and the number of payslips; open a posted invoice, Credit this invoice: the lines show the invoice's total, paid and owed; open a decided timesheet day, Reopen; Money in, Reverse an allocation; a pending bank-detail change you raised, Withdraw request. At 390px the lines stack with no horizontal scroll. `pnpm test tests/unit/corrections`.

#### 11.14 Fewer, better emails (R8)
- One "Today at <company>" email at 06:00 per manager (counts and links, the same list as Home) replaces the separate leave, overdue task, certificate, low-stock and probation emails.
- Stays immediate: anything that needs a second approver, security emails (sign-in lock, Google link, owner changes), incident high severity, and client-facing emails.
- Each manager can switch the daily email off in Settings > Your account.
- Migration: `manager_email_preferences`. Inside the existing email caps.

#### 11.15 Measuring the first days (R20)
- In the admin portal, per company: days from sign-up to first site, first roster published, first clock-in, first invoice posted, first payroll released; a monthly funnel. Worked out from existing data; no tracking service, no personal data.
- Working rule: change the menu rarely, and announce any change a week before.
- Migration: one admin read (`platform_admin_activation`). Security review.

##### What 11.15 built

Branch `slice/11-15-activation`, migration `20261223110000_admin_activation.sql`. Admin portal only: no customer screen, rule, check or permission changes, no new table or column, nothing written. Worked out from data the app already keeps (dates and counts, no tracking service, no personal data, no names beyond the company names an admin already sees).

- **The read.** `public.platform_admin_activation(p_company_id uuid default null, p_months integer default 12)`, a security-invoker wrapper over `private.platform_admin_activation` (a definer with an empty search path, `stable`). It starts with `private.platform_admin_assert('read')`, the capability AP.2's overview, customer list and customer page use, so any active admin at aal2 reads it (owner, billing, support, read-only): a customer, an aal1 session or anyone else is refused (MLPA1) and Lira is refused (MLPA0). No new refusal code.
  - **With a company:** that company's five dates and its sign-up instant (the customer page). Read over `platform_admin_companies_all()` like the customer page (a test-labelled company can be opened); no such company is MLPAI; a company the admin belongs to is MLPAC (`platform_admin_assert_outside`), the same rule as the customer page.
  - **With none:** the funnel by sign-up month for the last `p_months` months (clamped to 1 to 24, default 12), for every company the portal counts, which leaves out companies carrying the **test** label (the AP.2 and AP.3 rule: `platform_admin_companies()`). A funnel is a count over companies, so it needs no own-company refusal.
  - **Not logged separately.** Like the AP.2 overview and customer list, the funnel is not written to the platform log. The customer page's own `customer.viewed` row covers a customer's page; the single-company read returns dates only. (Claude default, below.)
- **The five steps**, from `private.platform_admin_milestones(company)` (closed to every signed-in role; only the definer calls it): first site, first roster published, first clock-in, first invoice posted, first payroll released. Each is one index probe with `limit 1`.
  - **First site:** the first site that is not the company's **Head office** (the earliest office, the one every company gets at sign-up: `private.organisations_add_head_office`) and not a services company's hidden "No fixed site" placeholder. So a second office counts, a client site counts.
  - **First roster published:** the earliest `roster_publications.published_at` (any site, an office too).
  - **First clock-in:** the earliest punch of kind `in` by its server-corrected `recorded_at` (own or crew clock-in).
  - **First invoice posted:** the earliest `posted_at` of an invoice whose lifecycle is `posted` (a draft or discarded invoice is not one; a deposit invoice is).
  - **First payroll released:** the earliest `released_at` of a run not discarded (any kind of run).
  - Two new indexes so these are not table scans: `roster_publications_org_published_idx (organisation_id, published_at)` and the partial `invoices_org_posted_idx (organisation_id, posted_at) where lifecycle = 'posted'`. Punches, payroll runs and sites already have a company-prefixed index.
- **Days.** Whole calendar days in Lagos time (no daylight saving) from the sign-up date (`organisations.created_at`) to the step's date. A step dated before sign-up counts as day 0. The funnel counts a company in a window of N days (7, 14, 30) only once it is N days old (`age >= N`), so a company that signed up yesterday never lowers a "within 7 days" rate. Each month returns: companies signed up, how many reached each step at any time (`ever`), and per window the companies old enough (`eligible`) and how many of those reached each step within it. No unbounded scan: the funnel reads only companies signed up in the last `p_months` months, with a lateral `limit 1` probe per company and step.
- **TypeScript.** `src/lib/admin/activation.ts` (pure, isomorphic): `lagosDate`, `daysBetween`, `daysToMilestone`, `companyActivation` (the days per step, the steps reached, the next one), `funnel` (newest month first, rates in whole percent half up from the counts, an all-months row summed from the counts, never from the percentages), `percentOf`, `daysLabel`. `src/server/admin/activation.ts` parses the two reads with Zod.
- **Screens.** An **Activation** block ("First days") on `/admin`: the companies that reached each step at any time, then three tables, within 7, 14 and 30 days, one row per sign-up month plus "All months", each cell "n (percent)" of the companies old enough, "None yet" for a month nobody is old enough in. On `/admin/customers/<id>`: a "First days" card with the date and the days after sign-up for each step ("Same day", "3 days", "Not yet") and the next step. Tables scroll inside their own frame, so both screens fit 390px.
- **Working rule (recorded).** Change the menu rarely, and announce any menu change a week before (AP.4's announcements, Announcements in the portal, exist for this). Also in `docs/ADMIN_PORTAL.md` "What 11.15 added".
- **Tests.** `tests/unit/admin/activation.test.ts` (Lagos days and the 23:00 UTC edge, whole calendar days, never below 0, the percent rounding half up, the funnel's eligibility and all-months row), `tests/rls/platform-admin-activation.test.ts` (roles: customer, aal1, Lira refused in both modes; anon runs none and the helper is closed; the five dates and nothing else; MLPAC and MLPAI; the funnel for three companies five months back equals a hand-built fixture to the row: ever `[2,1,2,2,1]`, within 7 days site 1 roster 1, within 14 days site 2 roster 1 clock-in 2, within 30 days adds invoice 1, a step on day 31 only in "ever"; Head office, "No fixed site", a clock-out, a draft invoice never count; a test-labelled company counted in nothing until its label is removed; a company made today counted in its month but in no window; months clamped to 1 to 24; nothing written to the platform log; and the TypeScript days and window counts equal the database's), `tests/e2e/admin-activation.spec.ts` (overview funnel, a customer's block, 390px).
- **Verified here.** `tsc`, `eslint`, `prettier`, and the full unit project run locally. Docker is unavailable here, so the RLS and e2e files were not run: CI runs them. The SQL was checked against a scratch PostgreSQL 16 with stub tables (the funnel and the single-company read returned the expected counts for a hand-made fixture).

Claude defaults under the owner's delegation, 23 Dec 2026:
1. "First site" is the first site that is not the Head office and not a "No fixed site" placeholder, so a company that only has its Head office has not reached it. A second office counts.
2. "First clock-in" counts a crew supervisor's clock-in of a worker too (any punch of kind `in`), and "first payroll released" any released run, because both mean the company got to that step.
3. The funnel counts every company signed up in the window including ones now closing, suspended or banned (they did sign up), and leaves out test-labelled companies as the rest of the overview does.
4. Rates are of companies old enough for the window, so recent months show "None yet" instead of a low number.
5. Not logged separately in the platform log (the customer page's `customer.viewed` covers a view of one company; the funnel is a count, like the AP.2 overview and customer list). If the owner wants every activation read logged, add an action `customer.activation_viewed` and make the function volatile.
6. Twelve months by default, at most 24; no per-company list on the overview (so no paging is needed: the result is at most 24 rows).

Security checklist (own review; the independent review runs separately):
- Callable only by an active admin at aal2 (`platform_admin_assert('read')` first, before anything is read), refused for Lira (MLPA0), customers, aal1 and anon (no execute for anon; `platform_admin_milestones` has no grant for any signed-in role).
- Definers are in `private` with `set search_path = ''`, every object schema-qualified; the public function is a security-invoker wrapper (RLS never applies to the admin, as for every AP.2 read).
- Output keys are pinned by a test: company id, sign-up instant and five step instants, or month counts. No worker, manager or owner name or email, no pay, bank, ID number, location, selfie or document, no site names.
- The admin's own company is refused in the single-company mode (MLPAC); an unknown id is MLPAI with the same wording as the customer page.
- No write path: `stable` functions, no table, no grant on a table; the two indexes carry no data of their own. No new DELETE trigger, so no 9.2 deletion bypass is needed; no new table, so no registry, area or truncate-guard entry is needed.
- No raw SQL from input: `p_months` is clamped, `p_company_id` is a uuid; nothing is concatenated.
- Index creation takes a short lock on `roster_publications` and `invoices` when the migration runs (small tables; apply at a quiet time).

**11.15 security review (no High/Medium; fail-soft, placement fixed; logging and index lock accepted).**
- **Fail soft (Low-Medium, fixed).** `loadActivationFunnel` and `loadCompanyActivation` (`src/server/admin/activation.ts`) never throw: any RPC error, an unexpected shape or an exception returns null and logs only the error code. So if Vercel deploys before the migration reaches production (the function is not found), `/admin` shows its other blocks and one line, "First days unavailable.", and the customer page shows no First days card. A refused or unknown company (MLPAC, MLPAI) returns null without a log line. Unit test with a throwing, an erroring and a wrong-shaped rpc double: `tests/unit/admin/activation-load.test.ts`.
- **Placement (Low, fixed).** The customer page's "First days" card now sits in the read-only part of the page (after Activity and before Subscription invoices), not inside the actions, so a read-only admin sees it and it is not under "Actions".
- **Owner, tell them:** the pilot or own company skews the funnel until an admin labels it **test** (Labels on the customer page); test-labelled companies are left out of the funnel.
- **Accepted, no change:** no `customer.activation_viewed` logging (the funnel is aggregate counts and the single-company read returns dates only; `customer.viewed` covers the customer page; reviewer's recommendation accepted). The plain `create index` takes a SHARE lock on `roster_publications` and `invoices` while it builds; acceptable at the current data size (apply at a quiet time).
- **Merge order note:** the migration applies to production when the PR merges; the app now tolerates the gap between the deploy and the migration.

How to check on the preview: sign in to `/admin` (owner or read-only admin), the **First days** block is under the sign-ups table: one row per sign-up month and "All months", five steps across, "None yet" where no company is old enough. Open a customer: the **First days** card lists the date and "n days" for each step. Open your own company's page: the card is not shown (the page refuses it, MLPAC). `pnpm test tests/unit/admin/activation.test.ts`; the RLS and e2e files run in CI.

#### 11.16 Plain billing and cancelling (R21)
- Settings > Subscription: "Cancel my plan" (stops renewal at the end of the paid period; then read-only as today, nothing deleted), a plain trial-end line ("Your trial ends on 12 Jan. Then: read-only until you choose a plan. Nothing is deleted."), and a link to closing the account.
- Migration: a cancel request on `company_subscriptions`. Money and security review.

## Order

| Wave | Slices | Can run in parallel |
|---|---|---|
| 1 | 11.0, 11.1, 11.2, 11.3, 11.4 | Yes, 11.0 first (others use it) |
| 2 | 11.5, 11.6, 11.7, 11.8, 11.9 | 11.5 first; 11.9 after 11.4 and 11.7 |
| 3 | 11.10 to 11.16 | Yes |

Each slice: its own PR, CI green (check, rls, e2e), 390px and 1440px, the money or security review where marked, production check after any migration.

## Owner decisions (answered 21 Dec 2026: the recommended answer to each)

Recommended answer first; the owner chose it in every case.

1. **Merge approval** for Phase 11 (build and merge each slice once CI is green and reviews are addressed)?
2. **Menu names (11.2):** "Ready to bill", "Money in", "Pay staff", "Money overview", "Rota and attendance"? Or keep today's names?
3. **Simple mode for existing companies (11.8):** new companies Simple, existing companies keep Full (recommended); or everyone Simple.
4. **Hidden screens in Simple mode (11.8):** direct links still work for those allowed (recommended), or refused until Full is switched on.
5. **Daily email (11.14):** replace the five per-event emails with the daily one (recommended), or send both.
6. **Cancel my plan (11.16):** stop at the end of the paid period, no refunds for part periods (recommended; confirm with the accountant), or something else.
7. **Photo of a paper rota (11.9):** leave out (recommended), or build it with a per-company cap, as it costs model calls.
8. **Paid setup session** for larger customers (R19): not now (recommended), or offered on a plan.

#### 11.2 security review (21 Dec 2026, no High or Medium)
Compared old and new `navForRole` over 3,920 role, area, module and link combinations: no href lost, no access changed. L1 fixed: Reports shows only to a role that sees Clients or Invoices (no dead-end item). L2 accepted (pre-existing): the certificate digest slices 200 companies before the People-off skip; matters only past 200 companies with certificate activity. Lira's link labels and the daily brief still say "Unbilled work" and "Collections" until 11.9.
