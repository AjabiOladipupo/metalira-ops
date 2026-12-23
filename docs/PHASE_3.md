# Phase 3: rosters and PWA attendance (about 3 weeks)

Goal: the people a contract needs are rostered, and they clock in from a cheap phone, even with no data. Phase 2's posts and dated roster requirements (`required_shifts(org, from, to)`) become a roster grid per site and week; publishing it tells each worker their shifts; workers clock in and out through the installable worker app, offline if they must, with the location checked against the site's geofence on the server; supervisors clock in a crew that has no phones; managers watch it live. Phase 4 turns these punches into timesheets and Work Units.

Started 20 Nov 2026 ("Fire On"), from a `main` with all of Phase 2 merged (signed off 20 Nov). The screens follow the prototype boards `Roster.dc.html` (Required/Scheduled per post and day, Uncovered chips, the uncovered tray), `Attendance.dc.html` (tiles, list, By site), `WkHome.dc.html` and `WkClock.dc.html` (today's shift, clock-in with location and selfie, offline banner) and `WkShifts.dc.html`.

Parts of those boards that are superseded:
- "Notified by push / by SMS": rule 8 (email and the in-app inbox only).
- The WhatsApp button on the live board: Call only (owner decision 5).
- The worker app's language picker: English only for now (Phase 1 owner decision 16).
- The Payslips tile stays a "coming soon" page until Phase 5.
- Roster cost, billable and labour % columns: Phase 4/7 (owner decision 6).

Builds on: `posts`, `roster_requirements`, `required_shifts` (62-day cap), `private.site_geofence_check` (inside, near, outside), `site_checkpoints`, `workers.supervisor_clock_in`, `worker_credentials.privacy_notice_accepted_at`. The worker routes live in `src/app/m` (Clock and My shifts are "coming soon" pages until 3.3 and 3.5). Serwist and Dexie are not installed yet; Next 16's guide points at Serwist's Turbopack example (`node_modules/next/dist/docs/01-app/02-guides/progressive-web-apps.md`).

## Rules that apply to every slice here (as in Phases 1 and 2)

- Every new table has `organisation_id uuid not null`, RLS through `private.user_org_ids()` / `private.has_role()` (both use `private.session_uid()`, so an untrusted password session reads and writes nothing), composite `(organisation_id, id)` foreign keys, and an entry in `tests/rls/tables/` for the isolation registry.
- Every mutation goes through `mutate()`. Multi-row writes are SQL functions (private security definer behind a public invoker wrapper, `search_path ''`, grants revoked from public and anon), each one transaction, audited with `log_audit` events as well as the row triggers.
- **Punches are append-only** (rule 4): insert-only, no update or delete grants, guards for every role and the database owner. A correction is a new row with a reason and an actor.
- **Time comes from the server.** A punch carries the device's clock and the device's elapsed time since the event; the server works out `recorded_at` from its own clock. Late syncs and clock drift are flagged, never trusted.
- **Location and selfies only with recorded consent** (rule 9). A worker who declines is clocked in by their supervisor (owner decision 8). Location is read only during a clock-in, never tracked.
- Photos go in a private bucket under `{organisation_id}/...`, are read by signed URL (60 s), are checked by their magic bytes, and are deleted after 90 days unless under review (owner decision 2).
- Email only through `src/server/email/send.ts`, plus the in-app inbox (rule 8). Resend Free sends 100 emails a day, so roster emails are batched.
- Code lives in `src/server/workforce/` (rosters, punches, attendance) and `src/app/m` (the worker app). Each slice has its own timestamped migration in its own range. Merge `main` in and regenerate `src/types/db.ts` before the PR. Merge main INTO branches; never rebase or force-push.
- Corners are 12px everywhere a person sees an edge; screens work at 390px and 1440px.
- A page belongs to a module (slice 3.0): Roster and Live attendance to **Shifts**, so a company with Shifts off never sees them, and the worker app hides Clock and My shifts.

## Owner decisions (20 Nov 2026)

The owner said "Fire On" and approved merging every Phase 3 PR after reviews and the labelled full CI run. No changes to the draft, so all eight recommendations apply:

1. **Selfie at clock-in only**, not at clock-out.
2. **Selfies are deleted after 90 days** unless the punch is under review.
3. **Late after 10 minutes, no-show after 60 minutes**, as organisation settings (`late_grace_minutes`, `no_show_after_minutes`).
4. **Crew clock-in by worker-supervisors** (the line manager of the crew) in the worker app, plus `line_manager` logins.
5. **Live board: Call only** (a `tel:` link). No WhatsApp.
6. **Roster cost, billable and labour %** are deferred to Phase 4/7.
7. **Patrol QR scans are in Phase 3** (slice 3.8).
8. **A worker who declines consent** is clocked in by their supervisor.

Also: Supabase Pro is needed before the first pilot (selfie storage).

9. **Freelancers and sole proprietors** (owner request, 20 Nov 2026): the landing page says Metalira Ops is also open to freelancers and sole proprietors, with its own `/for/freelancers` page. Slice 3.0 adds the business type and module switches that make the product fit them.

## Lira groundwork (every slice)

As in Phase 2 (docs/LIRA.md): every new Server Action is registered in `src/server/capabilities/registry.ts` (`tests/unit/capabilities/registry.test.ts` holds the line); each area's main reads get a compact summary; every write that changes several rows or money has a preview, used by the screen's confirm step; new server paths set the audit channel (`worker_app` for the worker app's punches); each slice adds 5–10 manager requests with expected outcomes to `fixtures/lira/<area>.md`. No AI calls and no API keys.

## Roles

| Thing | Read | Write |
| --- | --- | --- |
| Module switches, business type | every member (the company row) | owner, admin, through `set_company_modules` / `set_company_business_type` |
| Shifts, assignments, publications | owner, admin, hr, finance, ops_manager, line_manager (their crews); a worker reads their own published shifts | owner, admin, ops_manager (line_manager assigns within their crews in Phase 4) |
| Punches | owner, admin, hr, ops_manager, line_manager (their crews); a worker reads their own | the worker through `record_punch` (as themselves, organisation from the session); a worker-supervisor for their crew (3.6) |
| Consents | owner, admin, hr; the worker their own | the worker (insert-only) |
| Attendance settings | every manager | owner, admin |

## Slices (one pull request each)

### 3.0 Business type, module switches and landing for freelancers (independent)
- Migration `20261120100000_business_type_modules.sql`: `organisations.business_type` (`workforce` or `services`, default `workforce`), `shifts_enabled`, `people_enabled`, `payroll_enabled` (default true), with checks that payroll needs people and shifts need people. Existing companies stay workforce with everything on. Industries add `digital_services` and `professional_services`.
- `set_company_modules(org, shifts, people, payroll)`: owner or admin in a trusted session, audited, refuses payroll or shifts without people (`MLMO1`, `MLMO2`). Turning a module off never deletes data. A hook for Phase 3: refuse turning shifts off while future published shifts exist (`MLMO3`).
- Setup step 2 asks "What does your business do?": "We run staff at client sites" (workforce; "We run staff on shifts" since slice 12.1) or "We deliver services or projects to clients" (services). Services starts with all three modules off and skips the Employees step and the pay fields.
- `NavItem.module`; `navForRole(role, modules)`; pages in a switched-off module show "This part is switched off" (owners and admins get a link to Settings > Company > Modules). The worker app hides clock-in when Shifts is off. Home's copy never points at a switched-off part.
- Settings > Company > Modules: three switches with one sentence each and a confirm step when turning one off.
- Landing: a section saying Metalira Ops is also open to freelancers and sole proprietors, and a `/for/freelancers` role page (clients, contracts, rate cards, invoices with WHT and VAT, bank-statement matching). No prices.

- **As built (3.0):**
  - Migration `20261120100000_business_type_modules.sql`. The four columns are not granted for direct update (and are explicitly revoked), so no role, owner and admin included, can skip the functions through the Data API; the `organisations_update` policy already limits the granted columns to owner and admin. Check constraints `organisations_payroll_needs_people` and `organisations_shifts_need_people` hold even for the database owner.
  - `set_company_modules(org, shifts, people, payroll)` returns `{shifts_enabled, people_enabled, payroll_enabled, changed}`; the same values again change nothing and write no audit row. Each change is audited as `company.modules_changed` (before and after) plus the row trigger. Refusals: `42501` (not owner or admin, untrusted session, another company), `22023`, `MLMO1`, `MLMO2`.
  - `set_company_business_type(org, type)` (owner or admin, audited `company.business_type_set`): while setup is unfinished a change of type also sets the switches to the type's defaults (services all off, workforce all on); after setup only the type changes and the owner uses the Modules switches. The Business details form saves the other fields first and calls it last, so a refused save never changes the type or the switches (security review L3); a services business's form has no pay fields, and the saved pay days stay.
  - **Shifts guard:** `private.assert_shifts_can_be_switched_off(org)` is called whenever shifts go from on to off (also by a setup change to services). Once 3.2 merged, migration `20261120170000_shifts_switch_guard.sql` filled it: it refuses (`MLMO3`) while the company has `shift_assignments` with status `assigned` on or after its own today (`private.org_today`), naming the count and the first date ("2 assigned shifts are still on the roster from 24 Nov 2026. Remove them before turning Shifts off."). Past and removed assignments never block. The roster actions (assign, remove, copy last week) carry `module: "shifts"`.
  - Pure `src/lib/modules.ts` (business types, `MODULES`, `defaultModules`, `modulesProblem`, `describeModulesChange`) and `src/lib/company.ts` (`setupStepsFor`, `hasSetupStep`, `setupTotal`; `nextSetupStep`, `previousSetupStep`, `setupDoneCount` and `resumeSetupSlug` take the business type). A services wizard is Plan, Business details, Invoices and payments, Clients and contracts, Ready ("N of 4 done"); Continue on Clients finishes setup ("Finish setup"); `/app/setup/employees` sends a services company back to its step. The stored `setup_step` numbers are unchanged.
  - Navigation: `NavItem.module` (Roster and Live attendance: shifts; People, My team, Leave and Timesheets: people; Payroll run: payroll); `navForRole(role, modules)`; `moduleForHref`, `pageAccess` (`allow`, `forbidden`, `switched_off`; the role is checked first, so a role that could never open a page still goes to no-access); `canAccessHref(role, path, modules?)`. `RouteGate` renders `SwitchedOffPage` in place of a page in a switched-off module (pages below a module's item, such as `/app/people/[id]/edit` and `/app/people/import`, included). Home's description and empty state come from `homeCopy(modules)`; Ready offers "Add your clients" instead of "Add your people" when People is off.
  - Worker app: the worker session carries `shiftsEnabled`; with Shifts off the bottom nav drops Clock (four items), Home drops "Your shift today" and the My shifts tile, and `/m/clock` and `/m/shifts` say the company doesn't use clock-in or shifts.
  - `MutationSpec.module` (security review L1): `mutate()` refuses a change tagged with a module the company has off ("This part is switched off", `assertModuleOn`, read under RLS as the caller). Every People action is tagged `people` (workers, pay rates, mapping, the import, bank-detail and staff ID changes, change requests, sign-in unlocks, worker invites); there are no Leave, Payroll or roster actions yet, and each new one must carry its module. A product switch only: the Data API stays governed by RLS, unchanged. Enforcing Shifts on punches is slice 3.5 (L2).
  - Two audit rows per change on purpose (L4): the generic `organisations` row change and the named event; the migration header says why.
  - Settings > Company > Modules (`#modules`): three checkboxes, a live "Payroll needs People" message, and a confirm step ("Turns off 1 part: Shifts. Their pages leave the menu and nothing is deleted…") required by the server (`confirmed=yes`) whenever a part goes off.
  - Landing: section `#freelancers` ("Also open to freelancers and sole proprietors") linking `/for/freelancers`, a new role page in `src/components/marketing/roles.ts` with its own closing line ("Bring your client list. Leave with your first invoice.") and Lira line, listed in the sitemap, header menu and footer. New illustration slot `role-freelancer` (DESIGN_SYSTEM slot table): a freelancer holding up an invoice, a naira sign in a speech bubble as the one accent.
  - Capability `company.set_modules` (write, one row, preview `previewSetModules`, `agent: true`); `company.save_business` and `setup.continue_from_clients` descriptions updated. `fixtures/lira/modules.md`.
  - Tests: unit (nav filtering by module, `pageAccess`, Home copy, setup step skipping, the business schema and the mutations, the worker nav), database (`tests/rls/modules.test.ts`: role checks, untrusted session, cross-company refused, the two checks, direct updates refused for every role, the business type during and after setup, grants), Playwright (`tests/e2e/modules.spec.ts`: a services sign-up skips Employees and has no Roster or Payroll; turning Shifts off hides Roster and shows the switched-off page by URL; `landing.spec.ts`: `/for/freelancers` at 390px and 1440px).

**Accept:** a new company that chooses "We deliver services or projects to clients" finishes setup in four steps and never sees Roster, People or Payroll; an owner turns Shifts off and Roster leaves the menu and shows "This part is switched off" by URL, with nothing deleted; a manager can't change the switches.

### 3.1 Shared pieces
- `session_trusted` evaluated once per statement, with a benchmark on a 100k-row table (carried forward from Phase 1).
- `worker_consents` (location, selfie; notice version; accepted or withdrawn; insert-only).
- Worker `inbox_items` and a `/m` inbox.
- Organisation attendance settings: `late_grace_minutes` (10), `no_show_after_minutes` (60) (owner decision 3).

### 3.2 Roster grid
- `shifts` (one per post and day, made the first time someone is assigned), `shift_assignments` (worker, `starts_at`/`ends_at` copied, GiST exclusion so nobody is double-booked, status assigned or removed, never deleted), `roster_publications`.
- `/app/roster` per site per week: Required and Scheduled per day, Uncovered chips, assign and unassign, Copy last week, and the Uncovered tray with rule-based suggestions (mapped to the site, free, under the weekly standard hours; flags only).
- Refuses ended workers, closed posts and archived sites. Fills the 3.0 hook once published shifts exist (with 3.3).

### 3.3 Publish
- Publish and republish per site and week; changed-since-publish markers; only the workers affected are notified, by email (batched for Resend Free's 100 a day) and the inbox.
- `/m/shifts` and the worker home's "Your shift today".

### 3.4 PWA shell
- Serwist (Turbopack), app-shell caching for `/m`, the Dexie punch queue, an offline banner, sync on reconnect, the install prompt. Playwright offline test.
- **Follow-up, not built (found 23 Dec 2026 in 14.3):** when someone signs in, `housekeepQueues` (`src/lib/offline/retention.ts`) counts another worker's waiting
  items and deletes their queue when there are none. A clock-in that worker saved from a second open tab between the count and the deletion would go
  with it. It takes two people, two tabs and the same few milliseconds; never seen. The fix is to delete only what was counted.

### 3.5 Clock-in and clock-out
- `punches`: insert-only; `client_event_id` unique per organisation; `device_time`; `recorded_at` corrected on the server from the device's elapsed time; location, accuracy, `geofence_result`; `outside_reason`; `selfie_path`; source `self` or `supervisor`; flags `outside`, `near`, `clock_drift`, `late_sync`, `no_selfie`, `by_supervisor`.
- `record_punch` SQL function as the caller, organisation from the session. The consent screen comes first.
- Private `punch-photos` bucket (about 35 KB WebP, magic-byte check, 90-day retention sweep).
- Replaces `private.worker_has_work_records` with a real punches check. Security review.
- As built (migration `20261120190000_punches.sql`):
  - `punches` is unique on (organisation, worker, `client_event_id`) (3.4 review: a duplicate id counts only for the same worker). `record_punch` takes the worker and company from the caller's own worker membership; the queue owner the phone sends is only compared (`MLPU9`, `wrong_session`, the item stays queued). Refusals `MLPU1`-`MLPU9` (`src/lib/punches/codes.ts`), mapped to the queue's fixed codes.
  - Time: `recorded_at` = received - elapsed (monotonic, same page session; `time_source` `elapsed`), else received - (sent - device) (`offset`), else the phone's clock clamped to [received - 7 days, received] (`device`, flagged `time_unverified`). `clock_drift_seconds` = device - recorded. Pure SQL (`private.punch_corrected_time`, `private.punch_flags`) mirrored in `src/lib/punches/time.ts` and `flags.ts`; the RLS suite checks they agree.
  - Flags: `outside`, `near`, `no_location`, `no_shift`, `late`, `early_out`, `no_selfie`, `clock_drift` (over 5 minutes), `delayed` (received over 5 minutes after the time it claims; a delayed clock-in is also `late` when it arrived after the grace period, security review M1), `late_sync` (over 2 hours), plus `time_unverified`, `double_in` and `out_without_in` (sequencing, 20-hour window). `by_supervisor` is `source = 'supervisor'` (3.6), not a flag. Late and early out use the company's grace minutes.
  - Shift: the assigned assignment whose window (start - 2 h to end + 4 h) holds `recorded_at`, nearest start first; a clock-out takes its open clock-in's assignment. Published-only matching waits for 3.3's publication rows. No match: recorded, `no_shift`.
  - Site: the shift's; else one the worker is mapped to or rostered at (`MLPU7` otherwise, another company's included); else, for a clock-out, the clock-in's. Geofence by `private.site_geofence_check` with the session's company; `distance_m` from the centre.
  - Refused: no location consent (`MLPU6`), Shifts off (`MLPU4`, 3.0 review L2), a leaver (`MLPU3`), over 20 punches an hour (`MLPU8`), bad values or a note with a web address or a 10-digit run (`MLPU5`). Without selfie consent a clock-in is recorded with `no_selfie`.
  - Location (rule 9): `location` is not granted to anyone; owner and admin read coordinates through `punch_locations` (audited `punch.location_viewed`); everyone who reads punches sees the result, distance and accuracy. The punches audit trigger leaves the point out.
  - Selfies: the server checks the bytes and uploads with the secret key, then `attach_punch_selfie` (secret key only) checks actor, path, size and type. No storage insert/update/delete for signed-in users. Read by owner, admin, ops_manager, hr (as the selfie notice says) and the line manager (60-second signed URLs, `punchSelfieLinkAction`). Uploads: 30 an hour per login and refused with Shifts off (`begin_punch_selfie_upload`); attach re-checks selfie consent; the audit actor of an attach is the worker (`metalira.audit_actor`). Daily `/api/cron/punch-photos` (one `clear_punch_selfies` call per chunk) deletes selfies after 90 days unless `private.punch_under_review` (false until Phase 4's review table replaces it) and uploads no punch kept.
  - Worker app: `/m/clock` (consent first, location 20 s, distance preview, reason chips, selfie with the oval, camera-app fallback, done screen watching the queue) and the round Clock in / Clock out button with "Your shift today" on home (`public.my_clock_context`).

### 3.6 Supervisor crew clock-in (`/m`)
- Worker-supervisors (the line manager of the crew) on shift at the site: a checklist, mark present, an optional group photo (missing is flagged); each punch `by_supervisor`. Security review.
- As built (migration `20261120230000_crew_punches.sql`):
  - Supervisors: a worker login whose worker record is `line_manager_worker_id` of the crew, on shift at the site (assignment window start - 2 h to end + 4 h); or a `line_manager` login for `private.my_reportee_ids()` (on shift too when linked to a worker record; a line manager with no worker record can't be rostered, so only the crew's shifts are checked). `private.my_crew_ids()` is the set helper.
  - `crew_punch_batches` (insert-only; only the group photo path is set once and cleared once) and `punches.crew_batch_id` (null exactly when `source = 'self'`). `record_crew_punch` (definer, as the caller, `search_path ''`): company and supervisor from the session, the queue owner (company, actor = worker record or membership) only compared (`MLPU9`); each worker in the crew (`MLCR1`), not ended (`MLPU3`), on a shift at that site now (`MLCR3`); supervisor on shift (`MLCR2`); Shifts off `MLPU4`; untrusted session `42501`. All or nothing; idempotent on (company, supervisor login, `client_batch_id`); `client_event_id` stays unique per worker. 30 batches an hour per supervisor, 20 punches an hour per worker. Audited: row triggers plus `crew.clocked_in` / `crew.clocked_out`.
  - Flags reuse 3.5's: no group photo is `no_selfie`, no supervisor location is `no_location`. The supervisor's own location is optional, needs their own location consent (`MLPU6`), and only the geofence result, distance and accuracy are kept, never the point.
  - Group photo (rule 9): offered and accepted only when everyone in the batch agreed to photos (re-checked at attach). Same bucket and path shape as selfies, `begin_punch_selfie_upload` with a punch of the batch, `attach_crew_photo` (secret key), read by owner, admin, ops_manager and hr; `crew_photos_due` / `clear_crew_photos` in the daily sweep; `punch_photo_orphans` skips crew photos.
  - `/m/crew` (in the worker app group; the layout opens a line manager's queue keyed by their membership and hides the worker tabs for them) with a "Clock in crew" card on worker home for supervisors. Line managers open `/m/crew` from the manager login. Queue kinds `crew_in` / `crew_out`, one item per batch.
  - Capabilities `crew.record_punch`, `crew.upload_photo` (worker app, not for the agent) and `attendance.crew_summary` (read). `fixtures/lira/crew.md`.
  - Line managers get a "Clock in crew" card on the manager home linking `/m/crew`. The live board does not show `no_location` as a review flag on supervisor punches (the flag stays on the punch). Patrol scans (3.8) are excluded from every crew read (`kind in ('in', 'out')`).
  - Security review: `my_crew_context` refuses an ended supervisor (`MLPU3`) and Shifts off (`MLPU4`); a supervisor's own worker record is never in their crew (`my_crew_ids`, and `record_crew_punch` refuses it with `MLCR1`); crew mutations pass the caller's real role (`worker` or `line_manager`; `MutationSpec.roles` takes any membership role, the database decides the crew).
  - **Deferred to Phase 4:** a manager viewer for crew group photos (signed URLs like `punchSelfieLinkAction`); the storage read policy is in place.

### 3.7 Live board `/app/attendance`
- Tiles: On site, Late, No-show, Starting in 2 h, Clocked out; the list; By site with the last sync; Call (`tel:`); Send replacement (opens the tray). Worked out on read and polled every 30 s; no cron.
- As built (migration `20261120210000_attendance_board.sql`):
  - `public.attendance_board(org)`: invoker wrapper over a private definer (`search_path ''`), one statement per poll: assignments in the window by `(organisation_id, starts_at)`, their punches by the new `punches_org_assignment_idx`, each site's last sync by `(organisation_id, recorded_at)`. Window: assigned shifts (not cancelled) that end after the company's midnight and start within 2 hours. Nothing while Shifts is off.
  - Roles: owner, admin, hr, ops_manager every row; a line manager their reportees' rows only (their crews); finance, other companies and untrusted sessions get 42501. The nav item gains hr to match the access table. The phone comes back in full only to roles that read it on the people record (all board roles today); the last four digits always, for masking.
  - Status (`private.attendance_status`, mirrored in `src/lib/attendance-board.ts`): latest punch out = clocked out; latest punch in = on site (with "N min late" when the clock-in was after the grace); no clock-in = starting (before the start or within the grace), late (after the grace), no-show (after `no_show_after_minutes`, or once the shift ended). Boundaries as the punches' late flag: exactly at the grace is on time.
  - Screen: tiles filter the list (worker, site · post, shift, last punch, status, flags incl. `delayed`, "By supervisor" and "Not published"), search by name, staff ID or post, a site filter, By site (rostered now, on site, late, no-show, last sync, punches sent late today). Call (`tel:`) and Send replacement on late and no-show rows; Send replacement only for roster editors. Cards below `md`, a table above. Polls by `attendanceBoardAction` every 30 s while the tab is visible.
  - Send replacement opens `/app/roster?site&week&post&date&replace`: "Remove from shift" prefilled "No-show" for that worker, then the assign picker for the same post-day (or the picker at once if the place is open). Past days can't change (MLRS6).
  - Capability `attendance.live_board` (read, `agent: true`, phones stripped for Lira); `fixtures/lira/attendance.md` requests 9 to 14.

### 3.8 QR checkpoint scans (patrols)
- The scan page follows the carried-forward rule below; scans are punches of kind `checkpoint`. Security review.
- As built (migration `20261120220000_checkpoint_scans.sql`):
  - Scan page `/m/checkpoint` (the printed codes' URL, `/m/checkpoint#<token>`): static and session-free like `/m/offline` (the proxy lets it through signed out), precached by the service worker and served for `/m/checkpoint` with no network. It reads the token from `location.hash` once (`parseCheckpointFragment`, `src/lib/punches/checkpoint.ts`), takes it out of the address bar, asks `checkpointScanContextAction` who is signed in (verified session; Shifts, leaver and location consent for the screen), reads the location only when the worker agreed, and saves the scan in that worker's offline queue (kind `checkpoint_scan`, owner binding and `wrong_session` as for punches). Offline it uses the phone's last signed-in worker and a per-worker yes/no consent flag, and the scan sends once that worker's own session is back. Signed out: "Sign in, then scan again" (the token is not kept).
  - `punches.kind` gains `checkpoint` and `checkpoint_id` (composite FK to `site_checkpoints`; a scan has a checkpoint and a site, nothing else does). Insert-only as before.
  - `record_checkpoint_scan` (definer, the worker's own session, `search_path ''`): worker and company from the caller's own worker membership (queue owner only compared, `MLPU9`); untrusted session `42501`; leaver `MLPU3`, Shifts off `MLPU4`, no location consent `MLPU6`, all before the token is read; the token is matched among the session company's active checkpoints only (tokens are stored as printed, per 2.2), and an unknown, another company's, retired or malformed token all get `MLCK1` with one message; not on an assigned shift at that site at the scan's corrected time (30 minutes either side) is `MLCK2`; time, geofence (`site_geofence_check` with the session's company) and flags as for punches; `distance_m` from the checkpoint's pin when it has one; idempotent per worker on `client_event_id` (`MLPU2` for a different event); 120 scans an hour (`MLPU8`). The token is never stored (only its sha256 inside the payload hash) or logged.
  - `record_punch` and `my_clock_context` now look at clock punches only (`kind in ('in','out')`), so a scan is never the punch before a clock-out, never counts toward the 20 clock punches an hour and is never the last punch on the clock screen; `attendance.today_summary` counts clock punches only. Slices replacing either function must keep the filters.
  - Patrol history `/app/attendance/patrols` (under Live attendance: owner, admin, ops_manager, line_manager; module Shifts): per site per day, each checkpoint in round order with who scanned it and when, inside or outside, plus tiles (scanned of active, scans, not scanned, to check). Phase 2 has no expected rounds, so unscanned checkpoints are "not scanned", never "missed". Linked from the site page's checkpoints section.
  - Security review (PR #56): the patrol page sits under Live attendance (`RouteGate`; owner, admin, hr, ops_manager, line_manager; switched off with Shifts; finance refused) and `PATROL_READERS` includes hr. Scans more than 24 hours old (corrected time) are refused (`MLPU5`; clock punches allow 7 days). Scans whose time rests on the phone (`delayed`, `time_unverified`, `clock_drift`) or that were saved with no live session (`queued_offline`, new flag) count as "to check" and show "Sent late", "Time not verified", "Phone clock wrong" or "Saved offline without sign-in". A refused scan's token is wiped from the phone's queue. `attendance_board` (3.7) also ignores scans (`kind in ('in','out')`).
  - Known limits of a static printed QR code (accepted, documented): (1) the token is a shared secret printed on a sticker; anyone who photographs it can scan it later, so a scan proves the code was seen, not that the guard stood there. The server's geofence, shift check and the 24-hour limit narrow this, and a rotated code (`rotate_checkpoint_qr`) stops old photos working. (2) With no network the phone saves a scan under the last signed-in worker without checking the session; the server only records it once that worker's own session sends it, and flags it `queued_offline` for review. Rolling codes or NFC tags would remove both limits and are out of scope for Phase 3.
  - Capabilities `me.checkpoint_scan_context`, `me.record_checkpoint_scan` (worker, `agent: false`), `patrols.day`, `patrols.today_summary` (read, agent). `fixtures/lira/patrol.md`.
  - Tests: `tests/unit/punches/checkpoint.test.ts` (fragment parsing, payload, sender, codes), `tests/unit/patrols.test.ts`, `tests/rls/checkpoint-scans.test.ts`, `tests/e2e/checkpoint.spec.ts` (online scan, foreign code, offline scan synced later, token never in a requested URL).

## Order and parallel work

```
3.0 business type and modules (independent)
3.1 shared pieces ──┐
3.2 roster grid ────┼── 3.3 publish
3.4 PWA shell ──────┴── 3.5 clock-in ──┬── 3.6 crew clock-in
                                       ├── 3.7 live board
                                       └── 3.8 patrol scans
```
Wave 1: 3.0, 3.1, 3.2, then 3.4 (at most three agents at once: 7.8 GB RAM). Wave 2: 3.3 off 3.2; 3.5 off 3.4 and 3.2. Wave 3: 3.6, 3.7 and 3.8 off 3.5. security-reviewer runs on 3.0, 3.1, 3.5, 3.6 and 3.8. No money-reviewer: there is no pay maths in Phase 3.

## Illustrations
- `roster-empty` (160) on an empty roster week and `all-covered` (160) when nothing is uncovered (3.2); `offline` (160) for the worker app's offline state (3.4). All three are already drawn.
- `role-freelancer` (160) on `/for/freelancers` (3.0, new).

## Phase 3 done when
- Offline punches sync later with server-corrected times, and outside-site punches arrive flagged (BUILD_PLAN). Proven in CI (database test and Playwright offline test) and on the Vercel preview.
- A published roster emails only the affected workers and shows on their phones.
- Every Phase 3 table is in the isolation test; punches can't be edited or deleted by anyone.
- Roster, clock-in, crew clock-in and the live board work at 390px and 1440px.
- Every Phase 3 Server Action is in the capability registry, and every multi-row write has a preview.

## Carried forward
From Phases 1 and 2, closed in this phase:
- The QR scan page reads the checkpoint token from the URL fragment and requires a signed-in worker assigned to the site; the organisation for `site_geofence_check` comes from the verified session only (3.8).
- Benchmark and restructure the RLS trust check (`session_trusted`) on large tables before punches arrive (3.1).
- Replace `private.worker_has_work_records` with a real punches check: `tests/rls/work-records-hook.test.ts` moves punches into `WORK_RECORD_TABLES` and assignments and consents into `NOT_WORK_RECORDS` (3.5).

Still open for later phases (from the Phase 2 sign-off): Phase 5 bank code in `worker_bank_details_as_of`; Phase 6 pricing from posts, requirements and Work Units, WHT per line, matching net of WHT and VAT, fixed-monthly billing from go-live; the low hardening follow-ups.

From 3.0: punches (3.5) and roster actions (3.2) carry `module: "shifts"` and `record_punch` refuses when Shifts is off (security review L2).

## Sign-off (21 Nov 2026)

All 12 Phase 3 pull requests are merged. `main` at `49bfdb5` (PR #58) passed CI: `check`, `rls` and `e2e` all green (run 44868806762). Each "done when" item was checked against the code on that commit.

| # | Done when | Verdict | Evidence |
| --- | --- | --- | --- |
| 1 | Offline punches sync later with server-corrected times; outside-site punches arrive flagged | Met with notes | `tests/e2e/clock.spec.ts` "offline with a wrong phone clock: saved on the phone, synced with the server's time and flagged" (phone 10 minutes fast, offline, outside the site: the synced punch is within 15 s of the real tap, `clock_drift_seconds` 585–615, flags `outside` and `clock_drift`, `outside_reason` set). `tests/rls/punches.test.ts` "records an outside punch with the flag, the distance and the reason", "corrects the time from the elapsed time and flags a phone clock 10 minutes fast", "flags a punch sent more than 2 hours after it happened", "backdating over RPC is flagged delayed, and late against when it arrived". Also `tests/e2e/offline.spec.ts` "a queued item survives a reload offline and drains when the network returns". Note: the Vercel preview check is step 7 of the live-site list below; it was not run for this sign-off. |
| 2 | A published roster emails only the affected workers and shows on their phones | Met with notes | `tests/e2e/roster-publish.spec.ts` "ops publishes the week, the worker sees the shift, and a republish tells only who changed" (version 1 tells 2 workers; the worker sees the shift on `/m` and `/m/shifts` and the message in `/m/inbox`; version 2 tells only the 1 worker taken off). `tests/rls/roster-publish.test.ts` "marks changes since publish, then republishes only the workers whose shifts changed", "gives a worker only their own published, still-assigned shifts with post and site names". `tests/unit/workforce/notify.test.ts` "adds the inbox item and emails when the caps allow", "ties a roster notice to its publication, once per worker". Note: the e2e workers have no email address, so the e2e run reports "0 by email"; the email send itself is proven by the unit tests only. |
| 3 | Every Phase 3 table is in the isolation test; punches can't be edited or deleted by anyone | Met with notes | The 7 public tables created by migrations `20261120100000` to `20261120230000` each have a registry entry: `worker_consents`, `inbox_items` (`tests/rls/tables/worker-consents-inbox.ts`), `shifts`, `shift_assignments` (`roster.ts`), `roster_publications` (`roster_publications.ts`), `punches` (`punches.ts`), `crew_punch_batches` (`crew.ts`). Checkpoint scans are `punches` rows (kind `checkpoint`), not a table. `private.punch_selfie_uploads` is in the private schema, outside the registry's scope. `tests/rls/isolation.test.ts` "declares exactly the tables in schema public" fails on any public table without an entry. Insert-only: `tests/rls/punches.test.ts` "nobody updates, deletes or inserts directly, the database owner included" (update, delete and truncate as the owner; update and delete with the secret key; direct insert as the worker), `tests/rls/checkpoint-scans.test.ts` "nobody edits or deletes a scan, the database owner included", `tests/rls/crew.test.ts` "is insert-only for everyone, the database owner included", `tests/rls/roster-publish.test.ts` "keeps publications insert only, even for the database owner". Note: `private.punches_guard` lets exactly 2 changes through, both on the selfie columns only: the server attaching a selfie once, and the 90-day sweep deleting it once. |
| 4 | Roster, clock-in, crew clock-in and the live board work at 390px and 1440px | Met with notes | Playwright projects `mobile-390` and `desktop-1440` (`playwright.config.ts`). Roster: `tests/e2e/roster.spec.ts` (assign and copy run in both projects; "at 390px the roster shows one day at a time" on `mobile-390`) and `tests/e2e/roster-publish.spec.ts` (manager at 1440, worker phone context at 390). Live board: `tests/e2e/attendance.spec.ts` (both tests run in both projects). Clock-in: `tests/e2e/clock.spec.ts`. Crew clock-in: `tests/e2e/crew.spec.ts`. Note: clock-in and crew clock-in skip `desktop-1440` ("The worker app is phone-first"), so they are proven at 390px only; 1440px for `/m/clock` and `/m/crew` is step 12 of the live-site list. |
| 5 | Every Phase 3 Server Action is in the capability registry; every multi-row write has a preview | Met with notes | Phase 3 added 18 Server Actions across 9 `"use server"` modules, and each is in `src/server/capabilities/registry.ts`: `saveModules`, `saveAttendance`, `attendanceBoardAction`, `checkpointScanContextAction`, `recordCheckpointScanAction`, `acceptConsentAction`, `withdrawConsentAction`, `recordCrewPunchAction`, `uploadCrewPhotoAction`, `markInboxReadAction`, `recordPunchAction`, `uploadPunchSelfieAction`, `punchSelfieLinkAction`, `assignShiftAction`, `removeAssignmentAction`, `copyLastWeekAction`, `publishRosterAction`, `resendPublishNoticesAction`. `tests/unit/capabilities/registry.test.ts` "registers every exported Server Action" holds the line. 5 writes are marked `changes: "many"`; 2 have previews (`roster.copy_last_week`: `previewCopyWeek`; `roster.publish`: `previewPublishWeek`). Note: 3 have none, all `agent: false`: `me.mark_inbox_read` (the worker's own read marks), `crew.record_punch` (the crew screen's ticked list and "Mark N present" button is the confirm step) and `roster.resend_notices` (resends to the workers the publish preview already showed). The registry test requires a preview only when the agent may offer the write. |

### Merged pull requests
- #46 slice 3.2 roster grid
- #47 slice 3.1 shared pieces
- #48 CI: every test runs on `main`
- #49 slice 3.0 business type, module switches and freelancers landing
- #50 slice 3.4 PWA shell
- #51 inbox link e2e fix
- #52 slice 3.3 publish
- #53 slice 3.5 clock-in and clock-out
- #55 slice 3.7 live board
- #56 slice 3.8 QR checkpoint scans
- #57 Lira card phone fix on the live board
- #58 slice 3.6 supervisor crew clock-in

### Decisions made overnight (20–21 Nov)
- **Selfies are kept 90 days flat**, then swept, unless the punch is under review.
- **HR reads selfies** by signed URL, as owner, admin and ops_manager do.
- **A `delayed` flag** marks a punch received more than 5 minutes after the time it claims.
- **Checkpoint scans more than 24 hours old are refused.**
- **Line managers see only their reportees** on the live board.
- **The crew group photo is asked for only when the whole crew has agreed to photos.**

### Carried to Phase 4
- `private.punch_under_review` is a stub that returns false; slice 4.2 replaces it with the real review check, so the selfie sweep keeps photos of punches under review.
- A crew group photo viewer for managers.
- Replacing a past-day night shift from the live board.
- `private.roster_affected_workers` should skip leavers (4.5).
- `private.attendance_board` was redefined by 3.7, 3.8 and 3.6; its latest copy lives in `20261120230000_crew_punches.sql`. Start any change from that copy.
- `tests/e2e/offline.spec.ts` flaked once in CI (PR #57). Watch it; fix it if it repeats.
- Supabase Pro is needed before the first pilot (selfie and photo storage).
- Vercel Hobby crons: `vercel.json` has 4 daily crons (`import-uploads`, `contract-documents`, `punch-photos`, `bank-detail-changes`). Check the Hobby plan's cron count and timing limits before Phase 4 adds another.

### Check on the live site
On ops.metaliratech.com: the manager on a laptop, a worker on a phone at `/m`.
1. **3.0** Open `/for/freelancers` on the phone: it fits with no sideways scroll, and the landing says Metalira Ops is open to freelancers.
2. **3.0** As owner, open Settings, Company and switch Shifts off: Roster and Live attendance leave the menu, and the worker app hides Clock and My shifts. Switch it back on.
3. **3.1** Settings, Company, Attendance shows late after 10 minutes and no-show after 60. On the phone, the worker agrees to location and selfies, withdraws one from Me, then agrees again.
4. **3.2** Open Roster for a site and next week: assign a suggested worker to an Uncovered shift, then copy last week after its preview.
5. **3.3** Publish the week: the preview names the affected workers. After publishing, the worker sees the shift on `/m`, in My shifts and in the inbox. Change one shift and republish: only that worker is told.
6. **3.4** On the phone, add the worker app to the home screen, open it, then turn on flight mode: the offline screen shows.
7. **3.5** Clock in at the site with a selfie and clock out. Then, away from the site with flight mode on, clock in with a reason: it says "Saved on phone". Turn the network back on: it sends, and the punch shows flagged outside, at the real time.
8. **3.5** As HR, open that clock-in's selfie: it opens. As finance, it doesn't.
9. **3.7** Open Live attendance on the laptop: the late, on site and starting tiles match, Call opens the dialler, and ops can Send replacement. As HR, the board is read-only.
10. **3.7** As a line manager, open the board: only their reportees show.
11. **3.8** Print a site's checkpoint QR codes and scan one on shift from the phone: it shows under Live attendance, Patrols. Scan another with flight mode on, then reconnect: it sends.
12. **3.6** As a worker-supervisor on the phone, open Crew: mark one person present, then clock them out. Open `/m/clock` and `/m/crew` at laptop width too: the layout holds.

## MC.1 Manager clock-in (5 Dec 2026)

A manager login (owner, super admin, admin, HR, Finance, ops manager, line manager or a custom role) whose
holder is also an employee of the company can clock in and out, and see their own shifts, without a second
worker login.

### Owner decisions (5 Dec 2026)

1. **Linking.** An owner, super admin, HR or admin starts a link on the employee page. It needs a manager
   login in the same company whose email equals the record's email. The manager accepts once from their own
   session, and only then does `memberships.worker_id` get set (by a definer function). Refused when the
   record already has a login, the manager is already linked, the record has ended, or the starter would
   link their own record. Starting or accepting never changes roles or packs. The starters may cancel a
   waiting link; unlinking is owner or super admin only, refused while there are punches today. The manager
   is emailed; start, accept, cancel, decline and unlink are audited.
2. **My time** (`/app/my-time`): today's shifts and clock-ins, Clock in or Clock out (location and selfie,
   online only, the worker app's checks), and published shifts for the next 14 days. The location and selfie
   notices show before the first clock-in and their reading is recorded as the worker app records it.
3. **Database:** `record_punch`, `my_clock_context`, `attach_punch_selfie` and `accept_worker_consent` take
   the record from any membership with `worker_id` set (`private.my_clock_worker_in`); every other check is
   unchanged. A custom role hiding areas never hides a person's own clock-in (no area on the own-clock specs).
4. **Own-day protections:** a linked manager can't approve or correct their own timesheet day (MLTA1, MLTS1)
   or decide their own leave (MLLQ6); tests in `tests/rls/manager-clock-in.test.ts`.
5. **Payslips:** a linked manager reads their own payslips; the tests show nothing else widens.
6. **Own pay (owner, 5 Dec 2026, answer to the money review):** a linked manager MAY approve or release a
   payroll run that holds their own payslip, but only after ticking "This run includes my own pay". The tick
   is required whenever the run holds their pay (a payslip, a run worker or an adjustment for their record),
   is recorded on the decision row (`payroll_run_decisions.own_pay_acknowledged`) and is enforced in the
   database (MLPOA). Changing one's own pay is refused (MLPOW): `pay_rates` insert, update and delete (so
   `add_pay_rate`), `add_payroll_adjustment`, `add_final_pay_item`, `add_payroll_correction`,
   `remove_payroll_adjustment`, and off-cycle and final-pay runs naming oneself; `add_final_set_off` keeps
   its own-record refusal (MLSX). The two-person rule is unchanged: the approver and releaser are still never
   the person who prepared the run or made the bank file.

### Review fixes (5 Dec 2026)

Money and security reviews of PR #178, fixed in the same migration (not yet in production):

- **H1:** the migration's restated `attach_punch_selfie` and `accept_worker_consent` were cut short; both are
  restored in full. Every restated body was diffed against its latest definition on `main`: the only
  changes are the MC.1 lines.
- **Own pay (decision 6 above):** `public.approve_payroll_run_own_pay` and
  `public.release_payroll_run_own_pay` set a transaction-local flag and make the usual decision; a
  `payroll_run_decisions` trigger refuses an approval or release holding the actor's own pay without it
  (MLPOA) and records the tick. The payroll screens show the tick box only when the run holds the viewer's
  pay (`payroll_run_has_own_pay`). A `pay_rates` trigger and the five public payroll wrappers refuse one's
  own pay (MLPOW).
- **Money M2, refusals after an unlink:** `private.my_identity_worker_ids()` is the current record plus every
  record the login was ever linked to (accepted or unlinked). The "never your own" refusals use it (own day,
  correction, leave decisions and cancel, leave balance, bank-detail approval, staff ID requests, probation,
  ending, sign-in unlock, set-off, rosters, bulk approvals, pay); each function is re-created from its live
  definition with only that call changed. Reads keep `private.my_worker_ids()` (the current link only), so an
  unlinked manager no longer reads the record's payslips. TS.1's `private.timesheet_correction_apply`
  (corrections and the clock-times pair) and `private.bulk_adjust_timesheet_lines` are restated exactly as
  `20261206100000_timesheet_bulk_adjust.sql` defines them with only that call changed; TS.1's approve and
  reject go through `private.timesheet_assert_decider`. **Production check:** each of those functions holds
  `private.my_identity_worker_ids()` and no `private.my_worker_ids()`.
- **Security M1:** `line_manager_site_ids()` leaves a linked record out of its own-site branch, and
  `record_crew_punch` treats a linked supervisor as before (no own record there). **Production check:**
  `record_crew_punch` holds `private.membership_clock_linked(m.id)` once.
- **Security M2:** only an owner links or unlinks an owner's or super admin's login (MLMCE), and every owner
  is emailed when such a link is accepted (`manager_clock_link_owner_notice`, up to 10 owners, within the
  shared manager email caps).
- **Security M3:** start and accept are refused while the record's email changed in the last 7 days
  (MLMCB); accept is refused when the starter no longer holds a starter pack (an owner's, for an owner's or
  super admin's login; MLMCC), and a starter's removal or demotion cancels their waiting links; candidate
  emails must be ASCII.
- **Security L1:** the memberships trigger's no-session pass is only for the secret key or the migration
  owner (the JWT role claim), never for a signed-in user's request.
- **Security L2 / money L3:** the clock-in paths (`record_punch`, `my_clock_context`, `attach_punch_selfie`,
  `record_app_notice_reading`) and the session's `linkedWorkerId` accept a manager login only with an
  accepted link row for exactly that membership, record and user (`private.membership_may_clock`); a worker
  login is unchanged.
- **Security L4:** unlink checks the People area. **L6:** at most 3 starts for a record in a day (MLMCA).
  **L7:** start, accept and unlink are refused through Lira (MLMCD).
- **Security L5, notices:** My time shows the worker app notice (`app_notice`, "I acknowledge") before the
  first clock-in and records its reading as the worker app does. Which notice covers what: the worker app
  notice says what the clock-in records and why (location at each punch, selfies, punches, the lawful basis);
  the location notice (`location`) and the selfie notice (`selfie`) are read before the first location or
  selfie is taken, as in the worker app; the incident photo notice covers incident photos only.
- **Money L1:** the "never signed in" checks (`lira_run_sign_in_counts`, `lira_run_never_signed_in`) count a
  linked manager as signed in when their manager login was used or they have a punch they recorded.
- **Money L4 and tests:** `tests/rls/manager-clock-in.test.ts` covers own pay rate, adjustment and off-cycle
  refused, the tick on approve and release, the refusals after an unlink, line-manager reach unchanged,
  MLMCE, MLMCB, a demoted starter, MLMCA, MLMCD, and a linked manager's punch making the shift's timesheet
  line and a billable Work Unit at a client site and a line with no Work Unit at an office.

### Re-review fixes (5 Dec 2026)

The money and security re-reviews (no High) were fixed in the same migration. Each choice below is a
Claude default under the owner's delegation, 5 Dec 2026.

- **Money M1, reversals:** `public.approve_payroll_reversal_own_pay` sets the own-pay flag and approves the
  reversal. A reversal holding the approver's own pay needs "This run includes my own pay" (MLPOA), as
  for approve and release. The reversal form shows the box only when `payroll_run_has_own_pay` is true for
  the reversal run.
- **Money M2:** `public.carry_payroll_instalment` refuses carrying one's own series (MLPOW).
- **Money M3, own tax inputs count as one's own pay (MLPOW):** `record_payroll_opening_balance`,
  `import_payroll_opening_balances` (any row), `verify_payroll_relief` (the declaration's worker) and
  `set_payroll_nhf_number`.
- **Security M-A, reportees:** a manager login's linked record never makes the people it line-manages
  that manager's reportees. `my_line_manager_keys` gives no record for a membership with a clock-in link,
  and `is_line_manager_for` leaves out the worker branch for one. The functions built on them
  (`my_reportee_ids`, `my_reportees`, `leave_is_my_reportee`, the manager branch of `my_crew_ids`,
  `line_manager_site_ids`) follow, so the link gives no new day, leave, roster or crew clock-in reach.
  `incident_crew_supervisor_org_ids` is left as it is: it only hides reports about supervisors.
- **Security M-B:** the rewrites fail loudly. Each patched function must hold exactly the expected number of
  `private.my_worker_ids()` calls, and the crew block its one pattern, or the migration stops. A test reads
  every refusal function and wrapper and fails if one still holds `private.my_worker_ids()` or lacks its
  assert.
- **Money L1 / Security L-B:** the set-off agreement check (MLSX8), the certificate check (MLCFA), the
  roster notice targets and `incidents_about_me`'s record branch refuse by identity: the current record and
  every record the login was ever linked to. Each is a refusal, not a read.
- **Money L2, fail closed:** the own-pay refusals take the identity from `auth.uid()` when
  `session_uid()` is null, so an untrusted session can't skip them.
- **Money L3:** tests cover MLPOW on corrections, adjustment removal and final-pay items, MLSX8 on a set-off,
  MLPOA after an unlink, and a plain approval without own pay recording the tick as off.
- **Security L-A:** `payroll_run_has_own_pay` answers only payroll readers of the company, through the
  private definer `private.payroll_run_has_own_pay_for_reader`.
- **Security L-C:** an employee record added in the last 7 days counts as an email change (MLMCB).
- **Security L-D:** start and accept are refused while the manager login's own email changed, or a change
  was asked for, in the last 7 days (MLMCF).
- **Security L-E:** My time checks that the current version of the worker app notice was read before a
  clock-in. The database also refuses a linked login's punch with no reading of that notice; it reuses
  MLPU6, the notice-first code.

### Follow-ups (not built)

- **Self-service still worker-only (money review L2):** built in MC.2 (below): My hours (refresh and
  dispute), My leave (ask and cancel while waiting), My pay (payslips and "Pay so far this cycle") and the
  notices page with Withdraw. Certificates, change requests ("Ask HR"), bank-detail changes and the incident
  photo notice stay in the worker app (MC.2 "Left out").

### What MC.1 built

- Migration `20261206110000_manager_clock_in.sql`: `manager_clock_links` (status pending, accepted,
  cancelled, declined, unlinked; forward-only, no delete or truncate, audited; RLS lets the starters and the
  named manager read, nobody writes through the Data API; CR.4 area People). Functions
  `start_manager_clock_link`, `accept_manager_clock_link`, `cancel_manager_clock_link` (the named manager's
  decline too), `unlink_manager_clock_link`, `manager_clock_link_state`, `my_manager_clock_links` and the
  server-only `manager_clock_link_email`. Refusals MLMC1 to MLMC9. A memberships trigger lets a manager login
  get an employee record only through an accepted link for exactly that login and record (owner and super
  admin always; writes with no signed-in user, as test set-up makes, pass for other roles), and a removed
  membership closes its link.
- Employee page: a "Manager clock-in" section (start, cancel, unlink, state). Email `manager-clock-link`.
  Accept screen `/app/my-time/link`. My time page and the "Me" menu group (linked logins with Shifts on).
- Registry: `people.start_clock_link`, `people.cancel_clock_link`, `people.unlink_clock_link`,
  `me.accept_clock_link`, `me.decline_clock_link`, `me.record_punch_manager`,
  `me.upload_punch_selfie_manager`, `me.accept_notice_manager`, all `agent: false`.
- Tests: `tests/unit/workforce/manager-clock-in.test.ts`, `tests/rls/manager-clock-in.test.ts`, isolation
  registry `tests/rls/tables/people_clock_links.ts`. No e2e test: a clock-in needs camera and location, and
  the e2e suite has no linked manager fixture yet.

### Claude defaults under the owner's delegation, 5 Dec 2026

1. A waiting link expires after 14 days.
2. A start is refused while a worker invite for the record is open (it counts as a login).
3. Unlink is also refused while a clock-in from the last 20 hours is still open.
4. The punch's audit channel stays `worker_app`.
5. No notice withdrawal on My time (the worker app keeps it). *Reversed by MC.2 (owner, 5 Dec 2026).*
6. No payslip screen for a linked manager yet: the database lets them read their own; the screen is later.
   *Built in MC.2 (My pay).*
7. My time needs both notices (location and selfie) read before the first clock-in; the button says "I have
   read this" and records the notice's current version.
8. A linked line manager keeps the line-manager rules: they never decide their own day.
9. An owner promotion of a linked login is allowed while its link is accepted.
10. `accept_worker_consent` also takes the incident photo notice from a linked login.
11. (Security review M1, 5 Dec 2026) Linking never widens a line manager's reach: the linked record is left
    out of `line_manager_site_ids()`'s own-site branch, so shifts, incidents and office rosters a line
    manager reaches are unchanged; `record_crew_punch` keeps its earlier behaviour for a linked supervisor.
12. (5 Dec 2026) After an unlink the record stays the person's own for every refusal (never reads).
13. (5 Dec 2026) The owners' email for an owner's or super admin's link names the person, the record and
    its staff ID, and links to the employee page.
14. (Re-review, 5 Dec 2026) A linked record's reportees stay out of reach. The crew-supervisor incident
    filter is unchanged.
15. (Re-review, 5 Dec 2026) A new employee record waits 7 days before a link (MLMCB). A manager login whose
    email changed waits 7 days too (MLMCF).
16. (Re-review, 5 Dec 2026) The server checks the worker app notice's current version. The database checks
    that some reading exists and reuses MLPU6.
17. (Re-review, 5 Dec 2026) Reversals, carried instalments and own tax inputs follow the own-pay rule.

### How to check it on the preview

1. As HR, give an employee the same email as a Finance login; open the employee page: "Manager clock-in"
   offers Start. Start it: the Finance user gets an email.
2. As that Finance user, open My time: "1 link is waiting for you". Accept it: Me > My time appears.
3. Read both notices, then Clock in at the site (allow location and camera): the punch shows under Today.
4. As the same Finance user, the day can't be approved by them; as an ops manager it can.
5. As an owner, Unlink: refused today; tomorrow it works.

## MC.2 Manager self-service (5 Dec 2026)

Owner, 5 Dec 2026: "MC.1 follow-ups first: a Pay page under "Me" for linked managers, and ways for them to
do some of this themselves. start and merge". A manager login linked to its own employee record (an accepted
clock-in link, MC.1) gets the worker app's self-service for that one record, under the manager app's "Me"
group. Every refusal the worker app has stays: nobody decides, approves or corrects their own day or leave
(MLTA1, MLTS1, MLLQ6), approved leave is HR's to cancel (MLLQ4), and a login whose link waits or was unlinked
gets nothing.

### What MC.2 built

- Migration `20261206121000_manager_self_service.sql`, functions restated in full:
  - `private.my_worker_in(uuid)` (behind `request_leave` and `my_leave_calendar`): a linked manager login
    counts as the record's own, through MC.1's `private.membership_may_clock`. New wording for MLCN1:
    "Only the employee can do this, signed in to their own login."
  - `private.withdraw_worker_consent(uuid, text)`: the same membership rule.
  - `private.leave_balances(uuid, integer, uuid[])`: a linked manager reads their own record's balances only
    when they ask for exactly that record; their role's other reads are unchanged.
  - `private.refresh_timesheet_lines(uuid, date, date, uuid[])`: a linked login may refresh its own record.
  - `private.cancel_leave_request(uuid, uuid, text)` is patched by a `DO` block against its exact pre-image
    (the own-request branch takes a linked login; the pre-image and `my_identity_worker_ids()` checked once
    each).
  - New helper `private.my_self_worker_ids()`: the caller's records through a worker login or an
    accepted link only. `my_payslips`, `open_payslip_document`, `my_pay_estimate_inputs` (its record
    lookup), `assert_estimate_scope`, `my_timesheet_days` and `dispute_timesheet_line` are patched by a
    `DO` block to read it instead of `private.my_worker_ids()` (each held it exactly once; nothing else
    in them changes). `private.my_worker_ids()` itself is unchanged (review fixes, money L2).
- Pages: `/app/my-hours` (the pay period's days, Refresh, "This is wrong"; Shifts on), `/app/my-leave`
  (days left, waiting requests with Cancel request, Ask for leave, past requests), `/app/my-pay` (released
  payslips with the month switcher and Download PDF, and PE.1's "Pay so far this cycle", "Estimate. Your
  payslip is final.") and `/app/my-time/notices` (location and selfie notices with "I have read this"
  and "Withdraw my reading", linked from My time). The worker app's views are shared with a `manager` variant; the worker app is
  unchanged. A login that isn't linked sees how to get linked.
- The "Me" group: My time and My hours with Shifts on, My leave and My pay always.
- Server: `src/server/workforce/my-self-service.ts` (specs, each checking the link first) and
  `my-self-service-actions.ts`. Registry, all `agent: false`: `me.dispute_day_manager`,
  `me.request_leave_manager`, `me.cancel_leave_manager`, `me.withdraw_notice_manager`,
  `me.agree_notice_manager`, `me.payslip_pdf_manager`.
- Tests: `tests/rls/manager-self-service.test.ts` (linked ops manager, Finance and HR; a waiting link and a
  never-linked login refused throughout; own payslip opens, someone else's doesn't),
  `tests/unit/workforce/manager-self-service.test.ts` (menu, page rules, the link check, own-payslip check),
  the CR.4 area-free list.

### Left out

- **Certificates:** an editor's own upload (owner, HR, ops manager) would count at once, which breaks
  "nobody checks their own" (owner, 4 Dec 2026). Stays in the worker app.
- **Change requests and "Ask HR":** HR could close their own request. Stays in the worker app.
- **Bank-detail changes:** rule 10 and the paid account lookup; not for this slice.
- **Incident photo notice:** managers log incidents on the Incidents page, not from the worker app form.

### Claude defaults under the owner's delegation, 5 Dec 2026

1. No CR.4 area on the pages or specs: a custom role that hides Payroll, Leave or Timesheets still shows its
   member's own pay, leave and days (as the worker app is unaffected by areas).
2. No module, except Shifts for My hours and the dispute; My leave and My pay show with Shifts off.
3. The dispute and leave audit rows keep the channel the database sets (`worker_app`), as MC.1's punch.
4. Download PDF opens only a payslip in the caller's own list, so a payroll reader never opens someone
   else's payslip from My pay.
5. Refresh on My hours rebuilds only the linked record's days; a Finance or line manager's other reads are
   unchanged.
6. Withdrawing a location or selfie notice reading is allowed (reverses MC.1 default 5); My time asks for
   it again before the next clock-in.
7. Known gaps: a custom role showing none of Settings, Leave, People or Team can't read leave types, so its
   Ask for leave list is empty; the company's only owner with no line manager has nobody to decide step 1
   of their own leave (an HR user or second owner can); the RLS leave tests skip in the last days of a year.

### Review fixes (5 Dec 2026)

Money and security reviews of PR #179: no High or Medium. Lows fixed in the same migration (not yet in
production):

- **Security L1, money L1 (tests):** `tests/rls/manager-self-service.test.ts` now covers a link accepted
  then unlinked, a cancelled link and a declined link (every self-service call refused: MLCN1 or 42501
  for the leave and notice calls, MLLQ6 when the old request is the person's own, not found for the
  dispute, payslips and estimate refused, days empty); a linked manager calling with another company's
  ids, and with their own record's id there; and, as a linked Finance user and a linked ops manager, a
  refresh over a posted period leaving an approved day unchanged, the dispute of that day refused (MLTA5)
  and the dispute of an invoiced day refused (MLINB).
- **Security L2:** "This is wrong" and "Cancel request" read the day or request under the caller's own
  RLS first, in the active company, and go on only when it belongs to the linked record; anything else is
  "not found" before the database is asked (unit tests).
- **Security L3:** `withdraw_worker_consent` lets a linked manager login withdraw the location and selfie
  notices only; the incident photo notice is refused (MLCN1) and stays the worker app's.
- **Security L4 (rule 9):** the manager notices page words them as notices read, not consent: "I have
  read this", "Withdraw my reading", "You read this on …", no "your choice". The worker app's own screen
  keeps its consent wording in this slice; the stage W redesign changes it (consent screens become
  notices, owner 4 Dec 2026).
- **Money L2:** the worker app's payslip, estimate and day reads and the dispute find the caller's
  record only through a worker login or an accepted link (`private.my_self_worker_ids()`), never from
  `memberships.worker_id` alone, so a manager membership given a record by the secret key without a link
  gets nothing (RLS test). Production had no such membership (checked 5 Dec 2026), so no data changes.
- **Note (informational):** the dispute, leave and notice audit rows from a linked manager keep the
  `worker_app` channel the database sets; a `manager_self` channel is a later change.

### How to check it on the preview

1. Link a Finance login as in MC.1. The Finance user sees Me > My time, My hours, My leave and My pay.
2. My hours: Refresh, then "This is wrong" on a day with a reason; an ops manager sees it disputed.
3. My leave: ask for 2 days; the record's line manager gets the email; Cancel request works while waiting.
4. My pay: after a released run with the record, the payslip shows and Download PDF opens it.
5. My time > Location and selfie notices: "Withdraw my reading" on location; My time asks for the notice
   again.
6. A manager login that isn't linked sees "Your login isn't linked" on each page.

## MC.3 Sole owner links their own record (5 Dec 2026)

Owner, 5 Dec 2026 ("yes please" to the proposal): a company's only owner couldn't get the "Me" pages,
because MC.1 lets only another owner link an owner's login (MLMCE) and nobody starts a link to their own
login (MLMC6). MC.3 adds an owner-only, one-step way for the sole owner to link their own manager login to
their own employee record. MLMCE and MLMC6 stay for every other case.

### What MC.3 built

- Migration `20261206130000_sole_owner_clock_link.sql`:
  - `private.link_own_clock_record_sole_owner(uuid, uuid)` with the invoker wrapper
    `public.link_own_clock_record_sole_owner`. Owner only (MLMC1), refused through Lira (MLMCD), only
    while the company has exactly one owner membership (MLMCG). It reuses FP.3's checks as they are: a
    password typed in the last 5 minutes in a session that still exists
    (`private.fresh_password_sign_in(interval '5 minutes')`, MLMCH) and none of a password reset or
    change, a recovery link or an emailed sign-in link in the last 14 days
    (`private.solo_recent_recovery`, MLMCI). The record is the one whose email is the owner's sign-in
    email, compared exactly as `start_manager_clock_link` does (`private.manager_clock_candidate`:
    trimmed, any case, confirmed, plain ASCII; MLMC2). Every MC.1 refusal on the record and the login
    still applies: an ended record (MLMC5), a record with a login, an open worker invite or a link of
    its own (MLMC3), a login already linked or with a link waiting (MLMC4), 3 links a day (MLMCA), a new
    record or an email changed in 7 days (MLMCB), a login whose email changed in 7 days (MLMCF). The
    link row is inserted pending (the table's guard), accepted and set on `memberships.worker_id` in the
    same transaction, exactly as `accept_manager_clock_link` does, so the memberships triggers see an
    accepted link. The row triggers audit the link and the membership; a
    `manager_clock_link.sole_owner_self_link` audit row marks it (`solo_self_link: true`).
  - `private.sole_owner_clock_link_option(uuid)` with its wrapper: for an owner only (null otherwise),
    whether the one-step link is open, for which record (name and staff ID), and if not, why
    (`available`, `linked`, `other_owners`, `no_record`, `several`, `ended`, `pending`, `has_login`,
    `record_new`, `email_changed`, `recent_recovery`; after the review fixes also `approver_left`,
    `cancelled_by_link`, `owner_too_new`, and `other_deciders` with a record).
  - `private.manager_clock_link_owner_notice(uuid)` restated in full from
    `20261206110000_manager_clock_in.sql` with new keys `self_linked` (the link's requester is the
    manager; only this path makes such a link), `manager_user_id`, `own_pay_rates` and
    `own_open_adjustments` (review fixes below).
- Server: `linkOwnRecordSoleOwnerSpec` (owner only, no area, as accepting a link) and
  `linkOwnRecordSoleOwnerAction`, which works as FP.3's `confirmSoloCompanyBankAction`: the password
  re-entry is counted first (`soloReauthAllowed`, 5 in 15 minutes, the same counter as the bank path),
  then signs the owner in again on the server, and the link runs with that client, so the database sees
  the fresh password sign-in. The password is never logged or echoed. After the response the owner is
  emailed (`emailOwnersOfLinkedOwner`, every owner, within the shared manager email caps) with the
  self-link wording: "Your login was linked to your employee record", and "If you didn't do this, change
  your password now. Only another owner can unlink it". Registry `me.link_own_record_sole_owner`,
  `agent: false`.
- Screens: My time's "Your login isn't linked" card shows the sole owner "Link my own employee record"
  with the record's name and staff ID, a short explanation and the password field, or why it isn't open.
  The owner's own employee page, "Manager clock-in" section, shows the same form in place of "Another
  owner, HR or admin links it for you". The other "Me" pages tell an owner that the only owner links it
  on My time. 390px and 1440px: the form is one column, the field and button at most `max-w-sm`.
- Review fixes (5 Dec 2026) are listed below; they changed the migration in place (it had not reached
  production).
- Tests: `tests/rls/sole-owner-clock-link.test.ts` (succeeds with a fresh password, audit row and
  notice; refused without a fresh sign-in, after a recovery link, with two owners, for an admin and a
  super admin, for a record with another email, an ended record, a new record, through Lira, twice and
  for another company; MLMC6 on unlink and start unchanged), `tests/unit/workforce/sole-owner-link.test.tsx`
  (roles, refusal wording, the page's answers, registry, the email), the MC.1 refusal list and the CR.4
  area-free list.

### Claude defaults under the owner's delegation, 5 Dec 2026

1. Codes: MLMCG (more than one owner), MLMCH (no password sign-in in 5 minutes), MLMCI (a password reset
   or change, or an emailed link, in 14 days), MLMCJ (an owner, super admin or finance user removed or
   demoted in 30 days), MLMCK (a change cancelled from an emailed link in 30 days), MLMCL (an owner for
   less than 7 days), MLMCM (more than one current record uses the owner's email). A caller who isn't an
   owner gets MLMC1.
2. FP.3's 14-day closure is reused whole (`private.solo_recent_recovery`: a recovery or sign-in link
   sent, a session from a recovery link, a password chosen from an emailed link or changed on any path).
   **Changed by the review (security L3):** FP.3's other solo closures apply too, read from the same
   rows as `private.solo_bank_change_blocker` (`private.company_bank_approver_departures`,
   `private.solo_bank_cancel_tokens.used_at`, `memberships.approver_since`), through
   `private.sole_owner_link_closure`. The record's own 7-day wait (MLMCB) still applies.
3. The password re-entry shares FP.3's counter (5 tries in 15 minutes per person, across both paths).
4. "Exactly one owner" counts owner memberships only; a super admin doesn't count and can't use the
   path (MLMC1). Two or more owners keep MC.1's path: another owner starts the link (MLMCE).
5. Two current records with the owner's email: the page says so and offers nothing (`several`); the
   database refuses any record whose email isn't the owner's.
6. No area on the spec or the functions (owners hide no area; the owner's own record, as accepting a
   link). No module switch: My time itself needs Shifts, as in MC.1.
7. The waiting-link expiry column is filled (14 days) though the link is accepted at once, as the table
   requires.
8. The owner's email uses MC.1's owner notice with the self-link wording; it goes even with one owner, so
   a link they didn't make reaches their mailbox.
9. Nothing changes when a second owner joins later. Unlinking stays owner or super admin, never one's own
   (MLMC6), and an owner's login is unlinked by an owner only (MLMCE): with one owner, nobody can unlink
   it until a second owner is added. The own-pay rules (MLPOA, MLPOW) and "never your own day or leave"
   apply as in MC.1 and MC.2 (known MC.2 gap: with no HR user or line manager, nobody decides the sole
   owner's own leave). The form now says so before the password field (money L2, a warning, never a
   refusal).
10. The pay-affecting columns of one's own record (money M1) are employment type, start and end date,
    usual working days, NHF opt-in, tax state, PFA, the declared rent and its stamp, TIN and currency.
    `status` is left out (ending employment has its own "never your own" check), and bank details keep
    their own two-person flow. The refusal reads the identity as MC.1's own-pay checks do, so it also
    holds after an unlink and for any linked manager, and it applies to a worker-app login's own record.
11. Only the owner who linked gets the "your login" email; every other owner gets MC.1's wording
    naming the manager (security L2). Both copies count the pay items the manager added to the record
    themselves (money L1).

### Owner decisions (5 Dec 2026)

The owner answered "yes to both":

1. Merging MC.3 is approved once CI is green and the review fixes are checked.
2. Nobody can unlink a sole owner's self-link while they are the only owner (default 9). This is
   accepted: an owner's login is unlinked by another owner only (MLMCE), never by oneself (MLMC6).

### Review fixes (5 Dec 2026)

Money and security reviews of PR #180 found no High. Fixed in the same migration:

- **Security M1, money L3:** the link function locks the organisation row before counting owners, in
  the same order as FP.3's solo path and `memberships_solo_bank_revert` (which locks it when an owner,
  super admin or finance member is added). A second owner added at the same moment either waits for the
  link to commit (and joining later undoes nothing) or is counted (MLMCG). Tested with two connections:
  the link waits on the row while an uncommitted owner insert holds it, then refuses.
- **Security L1:** refused (MLMCM) when more than one current record uses the owner's sign-in email
  (`private.records_with_login_email`, compared as `private.manager_clock_candidate`).
- **Security L2:** `private.manager_clock_link_owner_notice` also returns `manager_user_id`; the server
  sends the self-link wording only to that owner (`selfLinkWordingFor`), MC.1's wording to every other.
- **Security L3:** FP.3's other solo closures (MLMCJ, MLMCK, MLMCL; default 2 above), shown on the page
  as `approver_left`, `cancelled_by_link`, `owner_too_new`.
- **Security L4:** more RLS tests: a record with a PIN login, an open invite or another login (MLMC3),
  another company's record (MLMC7), the secret key (42501), a stale password and a deleted session
  (MLMCH).
- **Money M1:** new trigger `workers_not_own_pay` (BEFORE UPDATE on `public.workers`, ENABLE ALWAYS,
  function `private.workers_not_own_pay`): a signed-in person can't change the pay-affecting columns of
  a record that is or was their own (`private.my_identity_worker_ids`, MLPOW; default 10). Anyone
  else's change, the secret key and writes with no signed-in user pass. The People edit form shows
  "This is your own pay, so someone else must change it."
- **Money M2:** RLS tests after a self-link: own pay rate and adjustment refused (MLPOW), own pay
  columns refused while a name change saves and HR's change passes, the run holding their payslip
  approved only with the own-pay tick (MLPOA, approved with `approve_payroll_run_own_pay` when HR
  prepared it), `payroll_run_has_own_pay` true, own timesheet day refused (MLTA1), own leave refused at
  step 1 and step 2 (MLLQ6). A linked HR manager's own pay columns are refused too.
- **Money L1:** `private.own_pay_items_on_record` counts the record's pay rates, and its adjustments in
  runs not released, reversed or discarded, that the manager made themselves (`created_by`). The counts
  are in the audit row, the function's result, the owners' notice and both emails.
- **Money L2:** before the password field the form says who sets the owner's pay, approves their days
  and decides their leave once linked; when no other member holds HR or super admin
  (`other_deciders = 0`) it says so in a highlighted box.
- CI: `tests/rls/role-reads.test.ts` names the three new functions that read the strict owner kind.

**Production checks after merge:** the version `20261206130000` is in `schema_migrations`; the notice
body holds `'manager_user_id'` and `'self_linked'` once each and is otherwise MC.1's; trigger
`workers_not_own_pay` exists with `tgenabled = 'A'`.

### How to check it on the preview

1. As the only owner of a company, add yourself in People with your sign-in email; wait 7 days (or use a
   record that has been there 7 days).
2. Open My time: "Link my own employee record" names the record. Enter a wrong password: "That password
   isn't right." Enter yours: "Linked." The Me pages appear in the menu and an email arrives.
3. Open your own employee page: Manager clock-in says you clock in from My time; there is no Unlink.
4. Add a second owner in Settings > Team, then in another company with two owners open My time: the
   card says to ask another owner.
5. In a company with no HR user or super admin, the form shows "Nobody else in your company is HR or a
   super admin yet" above the password field.
6. Once linked, open your own employee page and change your tax state: "This is your own pay, so
   someone else must change it."
