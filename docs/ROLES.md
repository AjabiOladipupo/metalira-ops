# Custom roles and super admin

The plan for custom roles and a super admin, the owner's decisions, and what each slice built.
Slices: CR.1 role packs (no change in behaviour), CR.2 super admin, CR.3 custom roles and
assignment, CR.4 areas, CR.5 Lira per role.

## Owner's decisions (3 Dec 2026, all approved as suggested)

**Approach A: role packs.** A member's `role` is their kind; what they may do comes from their
packs, the built-in roles they hold. Merge each slice when it is ready; never merge 14 to 17 Dec
(pilot payroll week). "Build now and merge now" is the merge approval.

**Super admin.** Does everything an owner can, except these, which stay strictly owner-only:

- adding, removing or changing owners and super admins;
- the solo company-bank path (CLAUDE.md rule 10);
- `set_company_lira` (the company Lira switch);
- the subscription plan (Phase 9: use `private.is_owner`);
- the first bank account added during setup;
- the owner's single-approver import path.

Super admins:

- count as a possible second approver for payroll and the company bank account, which closes the
  solo path;
- can be made by any single owner alone, with every owner emailed;
- can't change other super admins or themselves;
- can record the tax adviser's and the accountant's confirmations;
- see the whole audit log.

**Owner's answers on super admins (3 Dec 2026):**

1. A super admin is made only through the app, by an owner. The secret key can't write a
   membership whose role is owner or super_admin (insert, update to or from, or delete); only
   the owner-approved definer paths grant it.
2. A super admin can approve company bank-account changes and sees personal details unmasked,
   as built. The solo path stays owner-only, and the two-person rule needs two different people.

**Custom roles** (CR.3 to CR.5; the schema is in CR.1):

- A name plus packs (admin, hr, finance, ops_manager, line_manager), areas, and `lira_enabled`,
  on by default. At most 20 per company.
- Only owners and super admins create or assign them. A super admin may assign roles that include
  hr, finance or admin.
- Owners only (not super admins) are emailed about every sensitive grant: someone gaining admin,
  hr or finance, including through a role edit, or becoming a super admin.
- Admins may still assign the built-in ops_manager and line_manager roles, but not custom roles.
- A finance pack with the payroll area hidden cannot approve payroll, but still counts for closing
  the solo bank path.
- A role edit that would leave a payroll run in review with no approver other than the preparer
  is refused.
- Self-onboarding invites, and area or Lira switches for built-in roles, are later.

**Two-person rule.** Every same-person check stays. One person holding both prepare and approve
still needs a different approver.

**Finance a super admin gives (owner, 3 Dec 2026).** When a super admin gives someone the
finance pack (an invite, a role change or a self-onboarding approval), that person can't approve
or release payroll until an owner confirms the grant. Once an owner confirms, they can at once,
with no 7-day wait. Finance an owner gives counts as confirmed at once. Payroll only: the company
bank account keeps its 7-day new-approver hold. Owners and super admins are not affected.

## Packs

| Kind (`memberships.role`) | Packs (`memberships.packs`) |
| --- | --- |
| owner | owner |
| admin, hr, finance, ops_manager, line_manager | the role itself |
| super_admin | super_admin, admin, hr, finance, ops_manager, line_manager |
| custom | the packs of its `custom_roles` row (slice 8.0: may include `projects`, beside at least one other pack) |
| worker, client_approver | the role itself (not a manager) |

The **Projects** pack (slice 8.0, docs/PHASE_8.md "What 8.0 built") runs projects. It is a pack only, never a
membership kind, and a custom role holds it beside at least one of admin, HR, Finance, ops manager or line manager.
It is not owner-only: owners and super admins add it.

The `memberships_packs` trigger sets packs on every insert and update; nothing else writes them. A
custom role's packs follow to every member holding it (`custom_roles_propagate_packs`).

Rules for code:

- Database: read packs (`m.packs && array[...]`, `private.has_role`, `private.role_org_ids`,
  `private.manager_packs()`). The strict owner is `private.is_owner(org)` (role = 'owner');
  owner-or-super-admin is `private.acts_as_owner(org)`. `tests/rls/role-reads.test.ts` fails when
  a live function reads a manager's kind outside its allow-list.
- App: `src/lib/access.ts` (`hasAnyPack`, `hasOnlyPacks`, `isOwner`, `actsAsOwner`,
  `canSeeArea`, `roleLabel`). ESLint refuses `x.role === "<manager role>"` elsewhere; a comparison
  about someone else's role (an invite, a target) disables it with the reason.
- Super admin fails closed: it is admitted only where `super_admin` is listed on purpose, or
  through a pack it holds. An owner-only list (`["owner"]`, `has_role(org, array['owner'])`) does
  not admit it.

## What CR.1 built

No change in behaviour: nothing can make a super admin or custom member yet, so every member's
packs equal their role.

- Migrations `20261204180000_membership_kinds_enum.sql` (only the two enum values, its own
  transaction) and `20261204180100_membership_packs.sql`.
- `memberships.packs` (backfilled `array[role]` in the same transaction, with the user triggers
  off so no audit rows or approver stamps change), `memberships.custom_role_id` (composite foreign
  key, check `(role = 'custom') = (custom_role_id is not null)`), the `memberships_packs` trigger.
  It is named to sort before `memberships_set_approver_since` (triggers fire in name order), which
  keeps its name because tests switch it by name. It refuses an archived custom role (MLCR9).
- `public.custom_roles`, empty: name 1 to 60 characters, unique per company ignoring case among
  roles not archived; packs at least one, within admin, hr, finance, ops_manager, line_manager
  (written out, so super_admin never becomes a custom pack); areas within `private.app_areas()`;
  `lira_enabled` on by default; RLS select for the company's managers; no write grants (not even
  the secret key); the audit trigger; in the isolation registry
  (`tests/rls/tables/custom_roles.ts`).
- Helpers: `private.has_role` and `private.role_org_ids` match packs (still sql, stable, definer,
  no joins); `private.manager_packs()`, `private.super_admin_packs()`,
  `private.company_bank_approver_packs()` (owner, super_admin, finance), `private.app_areas()`,
  `private.is_owner(org)`, `private.acts_as_owner(org)`.
- Every live function that read a manager's kind now reads packs: `manages_member`,
  `managed_user_ids`, `my_line_manager_keys`, `is_line_manager_for`, `line_manager_site_ids`,
  `leave_has_line_manager`, `staff_query_manager_role` (highest-ranked pack), `record_crew_punch`
  and `my_crew_context` (a manager supervises a crew with the line_manager pack),
  `workers_before_write`, `import_manager_directory`, `bulk_set_line_manager`,
  `create_self_onboarding_invite`, `begin_bank_account_lookup`, `lock_pending_contract_document`,
  `invoice_server_actor`, `record_payroll_approval_check`, `save_payroll_results`,
  `record_payroll_relief_proof`, `record_statutory_receipt`, `claim_billing_email`,
  `record_statement_import`, `lira_card_issue`, `lira_card_take`,
  `organisation_bank_accounts_before_update`, `company_bank_approver_count`,
  `solo_bank_change_blocker` (any other owner, super admin or finance pack closes the path; "am I
  the owner" stays strict), `memberships_set_approver_since` (approver packs gained),
  `memberships_record_approver_departure` (all approver packs lost; `old_packs` recorded, the
  `old_role` check widened to owner, super_admin, finance, custom), `memberships_solo_bank_revert`.
  The approver triggers now also fire on a change of `packs`.
- `team_members` and `team_members_impl` dropped and recreated with the same grants, returning
  `custom_role_id`, `role_name` and `packs` too.
- The owner machinery stays on the strict kind: `owner_count`, owner changes,
  `owner_invite_usable`, `memberships_keep_owner`, `issue_solo_bank_cancel_token`. Worker reads
  (`m.role = 'worker'`) are unchanged.
- App: `src/lib/access.ts`; `mutate()`, `navForRole`, `canAccessHref`, the registry's
  `ReadViewer` and the Lira tool and card role checks use `hasAnyPack`. The session's access is
  built from `role` alone: `packs` is not selected until CR.3, so production never asks for a
  column before it exists. `super_admin` is in `MANAGER_ROLES` and `ROLE_LABELS` ("Super admin");
  `custom` is labelled "Custom role" and is not a manager kind until CR.3 reads its packs.
- Codemod: `"super_admin"` added to every role list that holds `"owner"`, except the strict
  owner-only sites (owner changes, the solo bank path and its owner emails, the Lira switch,
  approvals' owner-change row, the People filter's app roles). The viewer checks that compared a
  kind became `hasAnyPack`, `hasOnlyPacks`, `isOwner` or `actsAsOwner`; the strict ones
  (`company-bank-actions.ts`, the bank account page, `lib/company-bank.ts`, the import
  workspace, `lib/owners.ts`, the company page's Lira switch, `lib/lira.ts`, the owners section of
  the team page) use `isOwner`.
- Review fixes (3 Dec 2026):
  - The backfill pauses only `memberships_audit`; `memberships_packs`, `memberships_set_approver_since`,
    `memberships_record_approver_departure` and `memberships_solo_bank_revert` are ENABLE ALWAYS
    (tested through `pg_trigger.tgenabled`).
  - The departure and solo-revert triggers also fire on `custom_role_id`, so moving a member
    between custom roles (packs change in the BEFORE trigger) records the departure and the
    approver clock.
  - **Owner decision (3 Dec 2026, answer 1 above):** the secret key can't add, make, change or remove a super admin
    (`memberships_owner_not_service_role`, as for owners), and no worker sign-in can be one
    (`memberships_owner_not_worker`). The definer functions that grant it run as their owner,
    never as `service_role`, so they pass without a flag; called with the secret key they have no
    signed-in user and refuse. Tests seed super admins as the table owner.
  - `set_company_lira`, `assert_team_manager(needs_owner)` and `approve_self_onboarding` name the
    strict owner with `private.is_owner`.
  - `role-reads.test.ts` also finds `%rowtype` and `select * into` reads of memberships, and
    scans every policy.
  - `lira_card_take` restates lira-sup S.1's final version (20261204170000) with its manager-card
    check (`audience`), reading packs instead of kinds. Lira cards' role check
    (`managerCardTable.roleAllowed`) uses packs too. HO.2's new lists (`ROSTER_EDITORS`,
    `OFFICE_POST_EDITORS`) and `SIGN_IN_NAME_READERS` include super_admin.
- Tests: `tests/rls/packs-equivalence.test.ts` (has_role and role_org_ids answer as the kind did
  for every membership, single roles and pairs; the custom role constraints and propagation),
  `tests/rls/role-reads.test.ts`, `tests/unit/access.test.ts`. Unit tests that list a role set
  exactly now include `super_admin` where the codemod added it.

Left for later slices: the People filter's app roles, `canSeePii` (done in CR.2), notice
recipients chosen by kind (`.in("role", ...)`), which read packs from CR.3.

## What CR.2 built

Super admins exist from here: an owner makes one from Settings > Team.

- Migration `20261204180200_super_admin.sql`.
  - `private.team_roles()` includes `super_admin`. Team management has three levels,
    `private.assert_team_level(org, level)`: **team** (owner, super admin or admin: open the team,
    give ops_manager and line_manager), **sensitive** (owner or super admin: admin, hr, finance and
    custom roles, `private.sensitive_grant(kind, custom_role_id)`, which replaces
    `private.owner_only_role`) and **owner** (`private.is_owner`: super admins, and owner invites).
    `private.grant_level(kind)` names the level a grant needs; `private.assert_team_manager` maps
    onto it.
  - `create_membership_invite` and `change_member_role` (and their `_impl`s) were dropped and
    recreated with `p_custom_role_id uuid default null` and the same grants, so today's calls
    still resolve. A custom role must be one of the company's roles, not archived
    (`private.assert_custom_role_grantable`). `membership_invites.custom_role_id` (composite
    foreign key, check `(role = 'custom') = (custom_role_id is not null)`); the
    `membership_invites_manager_role` check admits super_admin and custom.
  - Resend and `team_target` (change, remove) ask the level of the invite's or member's kind, so
    a super admin can't change, remove or resend for another super admin; nobody changes
    themselves (MLTM6, as before). Cancelling an owner or super admin invite needs an owner.
    Accepting re-checks the inviter: an owner anything, a super admin anything but owner and super
    admin, the admin pack only ops_manager and line_manager.
  - Admitted for a super admin: the tax adviser's confirmation (`confirm_tax_rule_set`), the
    accountant's (`confirm_billing_accountant`), manager self-onboarding (create, resend,
    approve), and the whole audit log (`audit_log_select`; admins keep the non-payroll part).
    Everything else an owner does a super admin already reached through their packs.
  - Strictly owner-only, unchanged: owner changes (`private.assert_owner`), the first company
    bank account during setup, `set_company_lira`, `private.import_single_approver`, and the solo
    company-bank path. A super admin counts as another approver
    (`private.company_bank_approver_packs()`), so their presence closes the solo path.
- App.
  - `src/lib/team.ts`: `TEAM_ROLES` ends with `super_admin`; `grantableRoles` gives an owner
    everything, a super admin everything but super admin, an admin ops_manager and line_manager;
    refusals `owner_only_super_admin` and `super_admin_protected`; `grantRefusal` and
    `canManageInvite` mirror the database's levels.
  - Team page: the role picker lists the built-in roles, then Owner and Super admin (owners
    only); member rows explain why a super admin can't be changed.
  - `owner-notices.ts`: every owner (only owners) is emailed when someone becomes a super admin,
    as for admin, hr and finance; key `role-given/<eventId>/<pack>/<recipient>`.
  - `pii-access.ts`: a super admin sees personal data unmasked, as an owner does.
- CLAUDE.md rule 10 names the super admin as a possible second approver; the solo path stays
  owner-only.
- Tests: `tests/rls/super-admin.test.ts`, super admin cases in `owner-only-roles`,
  `company-bank` and `payroll-approval`, `tests/e2e/super-admin.spec.ts`, and unit tests for the
  team rules and the notice.

Review fixes (3 Dec 2026):

- **Owners hear about every sensitive grant, whatever path made it.** A trigger on memberships
  (`memberships_role_grant_notice`, ENABLE ALWAYS) writes `public.role_grant_notices` in the same
  transaction when someone becomes a super admin or gains admin, hr or finance (by kind, or by a
  custom role's packs from CR.3). A trigger rather than lines in each function, so a direct RPC,
  `accept_membership_invite`, `change_member_role`, `approve_self_onboarding` and later paths all
  write it. Owners can read the rows; nobody signed in writes them. The server sends each row
  once (`sendRoleGrantNotices`, idempotency key `role-given/<row id>/<pack>/<owner>`), from the
  team and onboarding actions and the daily bank-detail-changes cron, and marks it sent; a
  failed send is retried for 7 days.
- An owner change can't make someone a super admin: the demote choices are the built-in roles
  (`OWNER_DEMOTE_ROLES`); the database's list is unchanged.
- `approve_self_onboarding`: a super admin can't approve a manager they invited themselves
  (MLSOA); an owner or another super admin does. An owner who invited still approves alone, as
  before, so a company with one owner can onboard its managers.
- CLAUDE.md rule 10 counts super admins in the new-approver hold and the 30-day closure.
- Tests: the 7-day hold when an admin is made a super admin and approves at once; the solo path
  closing when a super admin is removed; a super admin refused releasing a payout for a run they
  prepared; the grant notices written by a direct RPC.

Finance a super admin gives waits for an owner (owner decision, 3 Dec 2026; resolves money
review L1, no longer a trade-off):

- `memberships.payroll_approver_confirmed_at` and `_by`. A BEFORE trigger
  (`memberships_payroll_confirm`, ENABLE ALWAYS, after `memberships_packs`) sets them when
  finance is gained from a strict owner (the signed-in user for a change; for a new membership
  its `created_by`, the inviter re-checked at accept or the self-onboarding approver), leaves them
  null when anyone else gave it, clears them when finance is lost, and keeps them while finance
  is kept. The secret key never confirms (second review, M1): it is found from the request's JWT
  role claim, which a security definer call such as `custom_roles_propagate_packs` keeps, and a
  membership's `created_by` is ignored when the secret key writes it. With no request at all (no
  JWT role, nobody signed in, and the session user owns `public.memberships`: migrations and
  test setup) it counts as confirmed. Any other write with no signed-in actor is unconfirmed. The
  signed-in actor is `private.session_uid()`, as for `private.is_owner`. The secret key can't set
  the columns. Members holding finance before CR.2 were given it by an owner and are backfilled
  as confirmed.
- `private.require_payroll_approver` (approve, return, reverse, approve a reversal) refuses an
  unconfirmed finance member with MLCR6: "An owner needs to confirm your Finance access before you
  can approve, return, reverse or release payroll, or confirm a bank file went to the bank." The
  approved, released, returned and reversed rows of `payroll_run_decisions` and a
  supplementary file's confirmation are checked by triggers too, because release and the
  supplementary file go through `require_payout_maker`, which also lets Finance make and download
  bank files (still allowed while unconfirmed).
- `public.confirm_payroll_approver(org, membership)`: strict owners only (42501 otherwise, super
  admins included); MLCR7 when nothing is waiting; repeat calls return the first confirmation.
  Audited by the memberships audit trigger. Settings > Team shows owners a "Confirm Finance
  access" button on the member's row; the capability `team.confirm_payroll_approver` is
  `agent: false`.
- The owners' grant email (the `role_grant_notices` outbox, new column
  `needs_payroll_confirmation`) says an owner must confirm before payroll. Notices now name the
  inviter, not the person accepting, as who gave the role.
- Tests (`tests/rls/super-admin.test.ts`): a super admin's grant refused approval and release;
  an owner confirms and approval and release work; an owner's grant works at once; a super admin,
  the member themselves and the secret key can't confirm; giving finance again resets it.

Second review fixes (3 Dec 2026):

- M1: secret-key and actorless writes are unconfirmed, as above. Test setup that makes owners,
  super admins or Finance members now inserts as the table owner
  (`insertMembership` in `tests/rls/helpers/supabase.ts`, `insertMembershipAsOwner` in e2e), so
  no test was weakened.
- `role_grant_notices`: no cascade delete on `organisation_id` (the guard is always on, as for
  the other append-only tables). New `sent_to uuid[]`: the server records each owner once emailed
  (`mark_role_grant_notice_recipient`, secret key only), skips them on a retry, and marks the row
  sent only when every owner was sent. An Auth lookup error or a company read error counts as a
  failed send; only an owner with no confirmed email is skipped.
- Payroll screens: an unconfirmed Finance member sees a note ("Ask an owner to confirm it in
  Settings, Team") in place of the approve, return, reverse, release and supplementary-file
  confirm buttons (`payrollConfirmationPending`).
- Invites and resends of Finance say whether it counts as confirmed on acceptance (an owner sent
  it) or waits for an owner (`financeInviteNote`). A resend makes the resender the inviter.
- Tests added: secret-key insert, with a faked `created_by`, and hr to finance; a custom role
  gaining finance through `custom_roles.packs` (secret key, super admin, owner); MLCR6 on return,
  reverse, approving a reversal and confirming a supplementary file; a super admin giving a custom
  role with finance; a confirmed member moved to a custom role stays confirmed; resent invites;
  self-onboarded Finance approved by an owner or a super admin; an owner demoting a super admin to
  Finance; confirming leaves `approver_since` alone. The backfill is checked against production
  by the coordinator, not in the rls suite (the migration has already run there).

Bank approvals wait for the owner's confirmation too (owner decision, 3 Dec 2026, second):

- HR or Finance a super admin gave can't approve a worker's bank-detail change or a company
  bank-account change until an owner confirms it on Settings > Team. Roles an owner gave work at
  once. Rejecting stays open to them.
- One confirmation per member: `memberships_payroll_confirm` asks who gave it again whenever the
  member gains hr or finance, and clears it when they hold neither. Taking one of them away (the
  other kept) or changing another pack keeps it (re-review L-1). The columns keep their
  `payroll_approver_confirmed_` names; members holding hr or finance before CR.2 are backfilled
  as confirmed. `confirm_payroll_approver` accepts hr or finance (MLCR7 otherwise). It leaves
  `approver_since` and the 7-day hold alone.
- `private.bank_approver_confirmed(org, user)`: an owner, a super admin, or hr or finance with
  the confirmation. AFTER INSERT OR UPDATE triggers on `bank_detail_changes` and
  `organisation_bank_accounts` (ENABLE ALWAYS) refuse a move into approved whose `approved_by`
  isn't confirmed, with MLCR8: "An owner needs to confirm your access before you can approve bank
  changes." So the RLS update policy, `decide_org_bank_account` and any later path are covered.
  The app maps MLCR8 to the same words plus "Ask an owner to confirm it in Settings, Team."
- An unconfirmed member still counts as a second person: the approver count and the solo-path
  "other approver" check are unchanged, so an owner confirms them (or another approver approves).
- App: the Team page's button reads "Confirm access" and shows for HR as well; invite notes and
  the owners' email name HR as well as Finance.
- A role given as the table owner counts as confirmed: migrations, and the Supabase SQL editor or
  `execute_sql`, which run as postgres with no request. Only someone with database access can do
  that; the secret key and the Data API never can.
- Re-review fixes (3 Dec 2026): the grant-notice trigger detects the secret key the same way and
  names no giver for it (its `created_by` is ignored), so the owners' email never names a faked
  giver (L-2); a send skipped for want of an email key counts as failed, so the sweep retries
  within its 7 days, while an owner with no confirmed address is still skipped (L-3);
  `confirm_payroll_approver` refuses in the database whenever an `x-metalira-lira-card` header is
  present or unreadable, as `private.import_single_approver` does (L-4).
- Test setup seeds HR as the table owner too (`insertMembership`, e2e `addMembership`), and the
  bank tests use it. Tests: `bank-changes` (HR and Finance a super admin gave refused, then
  approve once confirmed; an owner's HR at once; the secret key and a super admin can't
  confirm), `company-bank` (the same for Finance; an owner's Finance at once), `super-admin`
  (custom-role moves that add hr ask again).

Left for CR.3 to CR.5:

- The session reads `packs` and the custom role (`accessFromRole(kind, custom)`), so custom
  members get their packs in the app; until then a `custom` kind has no packs in the app.
- Creating, editing and archiving custom roles (owners and super admins), the 20-role cap, the
  owners' emails on sensitive packs gained through a role edit, and refusing an edit that leaves
  a payroll run in review with no approver other than the preparer.
- Resend, cancel and accept carry the invite's `custom_role_id` already; the app passes
  `p_custom_role_id` from CR.3.
- Notice recipients still chosen by kind (`.in("role", ...)`), the People filter's app roles.
- Areas (CR.4, including "finance with the payroll area hidden can't approve payroll") and Lira
  per role (CR.5).
- **Owner decision (3 Dec 2026)** (built in CR.1): the secret key can't add, make, change or
  remove a super admin; only an owner makes one, through the app.
- Carried forward from the reviews (3 Dec 2026), for CR.3:
  - **Must fix in CR.3 (re-review L-A, a latent medium):** an owner's pending invite to a custom
    role picks up finance that a super admin adds to the role later, and the member arrives
    already confirmed. Store the role's packs on the invite when it is sent, and at acceptance
    leave the member unconfirmed if the role's packs gained hr or finance since.
  - approver and notice emails chosen by packs (`.overlaps("packs", ...)`), not kind;
  - owners' emails for custom-role grants come from packs gained (the trigger already records
    them; the edit path must not bypass it).
- **Owner decisions for CR.3 (3 Dec 2026), to build in CR.3:**
  1. Archiving a custom role is refused while anyone holds it. An owner or super admin moves
     those members to another role first.
  2. Only owners may add the HR, Finance or Admin packs to a custom role. A super admin can
     create and edit custom roles without those packs.
  3. The Admin pack in a custom role makes its holders team managers (invite and manage staff),
     as the built-in Admin role does. Adding it is owner-only (follows from 2).

## What CR.3 built

Migration `20261205090000_custom_roles.sql` and the app.

- **Create, edit, archive** (`public.create_custom_role`, `update_custom_role`,
  `archive_custom_role`; owners and super admins at the sensitive team level, never from a
  Lira card). Names are 1 to 60 characters with spaces collapsed, unique per company among
  active roles (MLCU1). At most 20 active roles per company, checked under a per-company lock
  (MLCU2). Adding Admin, HR or Finance is owner-only (MLCU4, decision 2); a super admin may
  keep, rename or take away packs a role already holds. Archiving is refused while anyone holds
  the role (MLCU3, decision 1) and cancels its pending invites. An archived role can't be
  edited (MLCU6) or given (MLCR9). Every change is audited.
- **Payroll in review keeps an approver:** an edit that would leave a payroll run in review
  with no owner, super admin or confirmed Finance user other than the people who prepared or
  changed it is refused (MLCU5). It applies to custom-role edits only.
- **Invites store the role's packs (re-review L-A):** `membership_invites.custom_role_packs` is
  written when a custom-role invite is sent and refreshed on resend. At acceptance, if the role
  gained HR or Finance since, the member arrives unconfirmed and an owner confirms them on
  Settings, Team, as for a super admin's grant.
- **Session and app:** the session reads `packs` and the custom role's name, so a custom
  member's access is their role's packs (`accessFromRole("custom", ...)`). Every page and action
  check reads packs (`hasAnyPack(access, ...)`); a bare `custom` kind with no packs opens nothing.
  Lira is off for custom roles until CR.5 (built in CR.5, below).
- **Notices by packs:** approver and notice recipients are chosen with
  `.overlaps("packs", ...)` (sign-in alerts, payroll run notices, company bank account and
  worker bank-detail approvers, staff ID corrections, leave). Owners' emails for packs gained
  through a role edit come from the `role_grant_notices` trigger and go out after the save.
- **Settings, Team:** owners and super admins see "Your roles" (N of 20 in use, packs, holders
  and pending invites, edit, archive with a second click), and custom roles in the invite and
  change-role pickers. A super admin sees Admin, HR and Finance greyed out unless the role holds
  them. The join page and the invite email name the custom role.
- **Tests:** `tests/rls/custom-roles.test.ts` (who manages, audit, cap, names, archive, edit
  propagation and grant notices, MLCU5, L-A), `tests/unit/custom-roles.test.ts`.

Defaults built pending the owner (CR.3):

1. A super admin may take Admin, HR or Finance off a role, and rename a role that holds them;
   only adding them is owner-only.
2. Archiving a role cancels its pending invites (rather than refusing the archive).
3. ~~The "payroll in review keeps an approver" check (MLCU5) applies to custom-role edits only.~~
   Replaced by the review default below: MLCU5 covers role changes and removals too.
4. A custom role with the HR pack sees personal data as HR does (by packs).
5. Lira stays off for custom-role members until CR.5 (built in CR.5, below).
6. Approving self-onboarding stays with owners (`canOnboardRole` is owner-only), not packs.

### CR.3 review fixes (3 Dec 2026)

The money and security reviews of PR #142, fixed in the same migration (not yet on `main`).

Claude defaults under the owner's delegation, 3 Dec 2026:

- **MLCU5 means what it says (security M1, money L1).** No change of roles may leave a payroll
  run in review, or approved and waiting for release, with nobody left to take it forward but
  the people who prepared it. One per-company lock (`custom_roles:<company>`) is taken before the
  before-and-after check in a custom-role edit, a member's role change and a removal, so two at
  once can't each pass alone. Approvers are owners, super admins and confirmed Finance who
  didn't prepare or change the run; for an approved run, the maker of its active bank file is
  left out too. Refused with "Approve, release or return it first, or keep Finance with someone
  else."
- **Built-in names are reserved (security L2).** A custom role can't be called Owner, Super
  admin, Admin, HR, Finance, Operations manager, Ops manager, Line manager, Supervisor, Crew
  supervisor, Worker, Client approver, Custom role, Guard or Cleaner, in any case after trimming
  (MLCU7), and names refuse invisible format characters (Unicode Cf: bidi and zero-width
  marks). The app list `RESERVED_ROLE_NAMES` and `private.reserved_role_names()` are compared by
  a unit test.
- **An owner's role edit confirms nobody who was waiting (security L3).** A holder whose HR or
  Finance still waits for an owner's confirmation stays unconfirmed after an owner edits their
  role; a confirmed holder keeps it only when the edit gives them nothing new. The edit form
  lists the holders still waiting, by name.

Other fixes:

- **Pack checks read access, never the kind (security M2).** The person page ("Viewing as"
  shows the custom role's name), bulk people actions, bulk mapping and its preview, the people
  scope and directory, exports, self-onboarding and the Team page pass the caller's packs, so a
  custom HR holder sees pay columns and the personal-data reveal, and a custom line manager sees
  their reportees. An ESLint rule refuses the caller's own role (`ctx.role`,
  `session.active.role`, `viewer.role`, `actor.role` or a bare `role`) as the first argument of
  `hasAnyPack`, `hasOnlyPacks`, `isOwner`, `actsAsOwner` or any `can*` helper. Lira keeps its
  built-in roles through an explicit `accessFromRole` until CR.5.
- **Resend locks the role (security L1):** resending a custom-role invite locks the role `for
  share` before the invite row, so an archive can't slip between.
- **The join page reads the role's name from the lookup (security L4):**
  `membership_invite_lookup` returns `custom_role_name`; the second secret-key read is gone.
- **Payroll emails (money L2):** "Run submitted" goes only to confirmed approvers who didn't
  prepare, change or submit the run (`public.payroll_run_notice_approvers`, server only, owners
  first, then super admins, at most 5). The approved and returned emails still go to the
  preparer and the submitter (the people the decision is about), if still in the company.
- **Bank-approval emails (money L3):** a worker's bank-detail change and the company bank
  account email only owners, super admins and HR or Finance an owner confirmed
  (`isConfirmedBankApprover`, as `private.bank_approver_confirmed`).
- **Tests:** `tests/rls/custom-roles-approvers.test.ts` (MLCU5 on edit, change and removal,
  with a reversal in review and an approved run, the bank file maker; a custom Finance pair
  approves, makes the file, releases and marks paid; an HR and Finance custom preparer refused
  on approve and release; a super admin's move into a Finance role meets MLCR6; the lookup's
  name; the notice approvers), `tests/unit/custom-roles-review.test.ts`,
  `tests/unit/payroll/notice-recipients.test.ts`.

### CR.3 re-review fixes (3 Dec 2026)

- **Owner changes keep an approver (M1):** removing or demoting an owner, by request or approval,
  runs inside the same per-company lock and before-and-after check as a role change (MLCU5).
  `request_owner_change_impl` and `decide_owner_change_impl` are guarded wrappers around the
  20261118120000 functions, renamed `*_unguarded`; the lock comes before `lock_owners` and any
  row lock.
- **Lock order (L1):** creating or editing a custom role checks membership through
  `private.user_org_ids()`, then takes the `custom_roles:<company>` lock, then checks the manager
  (which locks the caller's membership).
- **Types (L3):** `hasOnlyPacks` and `canSeeArea` take only an `Access`, so a bare kind can't
  decide a narrowed view. The ESLint rule also catches `ctx.viewer.role` and optional chaining
  (`ctx?.role`).
- **Names (L4):** compared after Unicode NFKC and with every whitespace run, Unicode spaces
  included, as one space, in the database and the app (`normaliseRoleName`). Cross-script
  look-alikes (a Cyrillic letter for a Latin one) are accepted: Claude default under the owner's
  delegation, 3 Dec 2026.
- **Run-submitted emails:** a failed approver lookup is logged with its error code.
- Not done here: refusing a submission when nobody else could approve it (re-review L2) comes with
  CR.4, by area.

## What CR.4 built

Areas: the parts of the app a custom role shows. Migration `20261205100000_custom_role_areas.sql`
and the app. A role is now a name, packs (what its holders may do) and areas (which parts of the
app they see). Areas only narrow what the packs give: showing an area never opens a page or a
change the packs don't. Built-in roles, owners and super admins see every area.

- **The areas** are the 14 sidebar items after Home (`APP_AREAS` in `src/lib/access.ts`, the same
  list as `private.app_areas()`): Roster, Live attendance, Timesheets, People, My team, Leave,
  Payroll, Clients, Projects, Unbilled work, Invoices, Collections, Revenue, Settings.
- **Storage:** `custom_roles.areas` holds the areas the role shows, at least one
  (`custom_roles_areas_some`), in `app_areas()` order. Roles made before CR.4 held `{}` and were
  backfilled to every area, so nobody lost anything; the column defaults to every area.
- **Writing:** `create_custom_role` and `update_custom_role` take `p_areas text[] default null`
  (null: every area on create, unchanged on update), owners and super admins, never a Lira card
  (`private.assert_custom_role_manager`). MLCU8: no area, or an unknown one. Audited by
  `custom_roles_audit`. The edit keeps CR.3's per-company approver guard (MLCU5).
- **Payroll in the database** (owner decision: a Finance pack with payroll hidden can't approve
  payroll but still counts for closing the solo bank path):
  - `private.payroll_approver_confirmed` is false for a member whose role hides payroll, so
    approve, return, reverse, approve a reversal, release and a supplementary file's
    confirmation refuse them; `require_payroll_approver`, `require_payroll_preparer`,
    `require_payout_maker`, `require_payroll_reader` (after its secret-key early return) and the
    decision-row trigger refuse them first with **MLAR1** ("This part of the app is hidden for
    your role"). So do the definers that return payslip, run-worker, statutory or payout rows
    (`open_payslip_document` except one's own payslip, `payout_file_downloads`,
    `payout_supplement_downloads`, `payroll_final_pay_prefill`,
    `payroll_instalments_not_carried`, `statutory_schedule_check`), and the reads
    `payroll_inputs`, `payroll_run_inputs`, `payroll_tax_context`, `payroll_leave_corrections`,
    `payroll_reversal_blocker`, `lira_run_sign_in_counts`, `lira_run_never_signed_in`.
    `payout_match_candidates` returns no rows for them.
  - CR.3's `private.runs_without_approver` (MLCU5) and `payroll_run_notice_approvers` read
    `payroll_approver_confirmed`, so they agree (CR.3 re-review note 3): hiding payroll from a
    run's last approver is refused, and notices skip roles that hide it.
  - Submitting a run nobody else could approve because their roles hide Payroll is refused with
    **MLAR2** (`private.payroll_submit_has_approver`, before insert on the submitted decision),
    naming the owners who can show Payroll again.
- **Every area in the database** (security review H1): `private.area_tables` maps each table
  that belongs to areas to its read areas and write areas, and one loop gives each table:
  - a statement-level write guard (`private.area_write_guard`, AFTER insert, update and delete
    with transition tables, ENABLE ALWAYS) refusing any write naming a signed-in member
    (`private.session_uid()`, else `auth.uid()`) whose role shows none of the write areas in the
    row's company (MLAR1), whatever function makes it. The secret key, cron jobs and migrations
    (no signed-in user) pass. The guard reads the row's areas from the map, so a site is
    Clients (or People, whose imports add a client's new sites, as they add clients and
    projects) or Settings by its kind (`private.area_row_write_areas`). A member's own rows pass
    only on the tables the worker app writes (`own_write`: leave requests and decisions,
    bank-detail changes and their lookups, change requests), so a manager who is also a worker
    asks for and cancels leave, changes their bank details and asks for record changes whatever
    their role shows (money re-review M1); their own worker record, pay rates and site mapping
    stay People's like anyone's, so an HR role that hides People can't give itself a rise (fix
    check M). On an update both the old and the new rows must pass (fix check L1);
  - a restrictive select policy `<table>_area` hiding the rows from a role that shows none of
    the read areas (`private.hidden_area_org_ids` for one area, `hidden_all_area_org_ids` for
    several, once per statement), except a member's own rows on worker-app tables. Read areas
    are wide where other parts show the rows (a client's name on an invoice), write areas
    narrow. Entries with no write areas are read-only (`staff_queries`, `inbox_items`).
  - The map: Payroll (34 payroll, payslip, statutory and payout tables and `tax_rule_sets`);
    Clients (clients, contacts, contracts and their sites, changes and documents, rate cards and
    lines; plus the contract-docs storage policy); Invoices (invoices, lines and sources,
    documents, sends; credit notes are written by Collections); Collections (payments,
    allocations, statement imports, lines, formats and proposals, receipts, WHT credit notes,
    client credits, refunds, reminder pauses); Leave (requests, decisions, pay, entitlements,
    with Team for line managers); People (workers, pay rates, bank-detail changes, imports,
    invites, bank lookups, worker assignments, change requests, staff ID corrections; pay
    rates are read by People and Payroll only, so Revenue and Unbilled never read raw pay rates,
    and no screen of theirs does today); Settings (the company bank account, billing settings,
    leave types); departments (People or Settings); projects (Projects, or People's imports);
    sites and checkpoints (a client's site is Clients, an office Settings; an office is read by
    the parts that show its people and shifts, a client's site by every part but Settings alone;
    a checkpoint is read with its site). Staff queries are read by People and My team; another
    worker's inbox by People; a member's own queries and inbox stay visible (security re-review
    M2). Storage: contract documents follow Clients; selfies and crew photos need Timesheets or
    Live attendance; removing an import's file needs People.
  - Definer functions check their area before any lookup (`private.assert_any_area_visible`, in
    the `require_*` helpers: billing settings, credits, jobs, leave setup, live changes, office
    posts, payments, payroll rules and tax, remittances, rosters, statements; and wrappers on
    `discard_invoice_draft`, `decide_leave_hr`, `decide_leave_line_manager`,
    `bulk_set_department`). `post_invoice`, the company bank-account functions and the worker
    bank-change approval are guarded through their tables' write guard.
  - Shared tables are guarded through the functions that write them, not by a table rule:
    punches, shifts and shift assignments, timesheet lines and days, Work Units, posts, and the
    leave ledger (a timesheet feeds payroll and invoices). Sites and checkpoints are in the map.
  - Moving a Finance member from a role that hides Payroll to one that shows it (built-in
    Finance or another Finance custom role) counts as gaining Finance (security re-review M1),
    and an HR member from a role that hides People to one that shows it counts as gaining HR
    (worker bank-detail approval is People's; fix check L2): their confirmation is cleared
    unless an owner made the move, and the owners get the grant notice
    (`private.membership_approver_area_shown`, in `memberships_payroll_confirm` and
    `memberships_role_grant_notice`).
  - A reversal takes the role lock first, as a submit does, since it inserts a submitted
    decision that MLAR2 checks (money re-review L1). The areas backfill writes one summary audit
    row per company (`custom_roles.areas_backfilled`, no actor; money re-review L2).
- **The app, for every area:**
  - The session reads the role's areas (`Access.areas`; null for built-in roles), and
    `canSeeArea`, `canSeeAreas` and `areaHiddenMessage` live in `src/lib/access.ts`.
  - Sidebar and pages: each nav item names its `area` (Home none); `EXTRA_PAGES` may name
    `areas` (Settings > Payroll rules is Settings and Payroll; the setup wizard is Settings;
    `/app/export` is none, its specs check). `navForRole` drops a hidden item, and
    `canAccessHref` sends every page of a hidden area to no-access (`areasForHref`).
  - Changes: `MutationSpec.area` is required (`AppArea | null`), and `runMutation()` refuses a
    hidden area before validating ("Payroll is hidden for your role. Ask an owner to show it in
    Settings, Team."). Every spec names its area; site and checkpoint specs check per site in
    `run()` (a client's site is Clients, an office is Settings). Downloads go through specs, so
    they follow too. List exports use their list's area (`LIST_EXPORT_AREAS`).
  - Entry points outside `mutate()` check their area too: revealing a worker's or a bank
    change's personal data (People) and the company account (Settings), the contract document
    route (Clients), the import problems CSV and bank lookups (People), selfie links
    (Timesheets), the company bank lookup (Settings) and the attendance board (Live
    attendance). `tests/unit/server-entry-areas.test.ts` lists every "use server" export and
    route handler and fails on one with no area check unless it is on its allow-list (sign-in,
    joining a company, owner-only, signed-out pages, the worker app). It also fails on a spec
    with `area: null` unless it is listed (the worker app, Lira's ask, and the site specs, which
    must call `assertSiteArea`; security re-review L5).
  - An import's salary debits are matched automatically only when the importer's role shows
    Payroll (`shouldAutoMatchPayouts`); otherwise they wait for a Payroll user (security
    re-review L4).
  - Home's "Overdue invoices" tile needs Collections. Notices go through one shared filter,
    `recipientsSeeingArea` (`src/server/identity/area-members.ts`): payroll run emails skip
    members whose role hides Payroll (run submitted: the database's
    `payroll_run_notice_approvers`), worker bank-change emails those hiding People, the company
    bank account's emails those hiding Settings.
  - Settings, Team warns when an edit would leave a waiting bank change with no approver who
    sees its part (`approvalsLeftWithoutApprover`, `data-testid="custom-role-stranded"`).
  - Settings, Team: "Parts of the app it shows" tick boxes on create and edit, every part ticked
    for a new role; a part none of the ticked packs opens says "Not opened by these ticks." Each
    role's row says "Hides Payroll." or "Shows every part of the app."
- **Tests:** `tests/rls/custom-role-areas-db.test.ts` (every mapped table has its guard and
  policy; per area a hidden member's read and a definer refused; the write guard on delete and on
  tax rule sets; every payroll read and action refused with Payroll hidden; no payout
  candidates; MLAR2; MLCU5 through a role change, for an approved run whose remaining approver
  made the file, and Low 1; notices and the guard agree; showing Payroll owner-only with its
  notice; sites by kind; departments and projects; raw pay rates; the move to a role that shows
  Payroll by a super admin and by an owner; a manager-worker's own leave, bank and change
  requests; the reversal's lock), `tests/unit/area-recipients.test.ts`, `tests/unit/server-entry-areas.test.ts`,
  `tests/rls/custom-role-areas.test.ts` (writing areas, defaults, order, MLCU8,
  audit, a super admin, no direct write; Finance with payroll hidden refused approval (MLAR1),
  reads no runs or payslips, the write guard by any path, shown again approves; still counted
  for the solo path; HR with payroll hidden can't prepare; MLCU5 when hiding payroll from the
  only approver; the backfill), `tests/unit/custom-role-areas.test.ts` (access, sidebar, page
  gate, mutate, exports), `tests/e2e/custom-role-areas.spec.ts`.

Claude defaults under the owner's delegation, 3 Dec 2026 (CR.4; the owner may change any):

1. `areas` stores the parts a role shows (not the parts it hides); a new role shows every part
   and the owner unticks what to hide. A role shows at least one part.
2. Owners and super admins may show or hide any area. Showing Payroll again on a role holding
   Finance is owner-only (MLCU4, as adding the Finance pack is) and sends the owners' grant
   notice for its holders. Other area changes send no email; they are audited.
3. (Replaced after the security review.) Every area is enforced in the database: the write guard
   and read policies of `private.area_tables`, and area checks in the definer functions. Shared
   tables (punches, shifts, timesheets, Work Units, sites, the leave ledger) are guarded through
   the functions that write them. Secret-key server paths (such as drafting invoices) rely on
   their `mutate()` spec's areas.
4. Bank-detail approvals (`/app/people/approvals`) are part of People: a Finance role that hides
   People can't approve worker bank changes there. The company bank account is part of Settings.
5. Areas govern the manager app. The worker app (clock-in, payslips, leave requests, crew
   clock-in and a supervisor's crew decisions) is unaffected by areas, and Lira (off for custom
   roles until CR.5) is unchanged; CR.5 must filter Lira's reads and cards by the role's areas.
6. (Replaced after the money review.) Paying payslips needs Collections and Payroll:
   `mark_paid_outside_file`, `confirm_payout_match` and `reverse_payout_match` check both, in
   their specs and in the database; the payout tables are back under the Payroll write guard,
   and `payout_match_candidates` drops payroll rows for a role hiding Payroll.
7. Hiding Payroll from a run's last approver is refused (MLCU5), as taking Finance away is.
8. Bank approvals: worker bank-change emails skip members hiding People, the company bank
   account's emails skip those hiding Settings. A Finance member hiding Settings still counts for
   closing the solo bank path (as for Payroll). The role form warns, without blocking, when an
   edit would leave a waiting bank change with nobody who sees its part.
9. MLAR2 refuses a submit only when the reason nobody else could approve is a role hiding
   Payroll, so a company that submits before inviting its approver still can (as before CR.4).
10. Selfie links belong to Timesheets.
11. Drafting invoices from unbilled work needs Invoices; the Unbilled page needs Unbilled.
12. CR.3 money re-review, folded in: an approved run with no active bank file also needs someone
    other than its releaser, holding the owner or Finance pack and seeing Payroll, to make the
    file (a preparer or approver is fine); with an active file the rule is unchanged (Low 1). A
    submit takes the per-company role lock first (`private.lock_custom_roles`), so it and a role
    edit run one after the other (Low 2). The guard and the notices' approvers agree (note 3).
13. The audit log stays readable by every Admin holder whatever their areas
    (`audit_log_select`): it is an owner and admin tool, and filtering it by area is a later
    slice (security re-review L2). **Closed in Phase 12 slice 2.6b:** an Admin holder reads only the
    parts their role shows (`private.audit_rules`, docs/PHASE_12_WAVE_2.md "What 2.6b built").
14. A member's own inbox and staff queries stay visible whatever their role shows; another
    worker's inbox is People, staff queries People or My team (a line manager raises them).
15. Departments may be written from People or Settings (Settings > Departments, and People's
    imports); projects from Projects or People's imports; a client's sites from Clients or
    People's imports (imports never add offices, which stay Settings).
16. Exact salary debits an import skips because the importer's role hides Payroll stay as
    suggestions for a Payroll user to confirm (Collections > the statement's payroll debits);
    nothing is matched for them later on its own.
17. Why a contract charges no VAT (slice AC.1, security review L1) needs both Settings and Clients:
    `set_contract_vat_off_reason` checks each area explicitly (MLAR1, mapped to "forbidden" with
    the area's message) before the contracts write guard, which is Clients, and
    `setContractVatOffSpec` lists both, so a role hiding either is refused the same way on screen
    and by a direct call. Writers are owner, super admin and the Finance pack (not Admin).

## Roles that hide Leave

Owner, 23 Dec 2026, asked "Shall I limit leave decisions to a person's own team when their role hides Leave?": **"Yes limit"**.
Built on `slice/leave-hidden-role`, migration `20270108150000_leave_hidden_own_team.sql`. Found by ML.1's security review: hiding Leave
took its pages away, while a role with Admin, HR or Operations work still reached everyone's leave through the database.

- **The rule.** A custom role that hides Leave decides, cancels, changes balances for and reads the leave of the people who report to its
  holder, and nobody else's. Built-in roles, and custom roles that show Leave, are exactly as before.
- **Deciding.** `private.leave_can_decide_step1` and `_step2` hold it, so both decisions, cancelling, the leave list, the bulk approval, My team
  and Lira's cards all follow. The first step for someone with no line manager stays with those who see Leave. `adjust_leave_balance` and
  `leave_balances` have the same rule. A bulk approval, its dry run too, answers "not found" for anyone else's request, with no name,
  type or dates, and is refused when My team is hidden as well.
- **Reading.** One restrictive policy each on `leave_requests`, `leave_decisions`, `leave_ledger` and `leave_request_pay`. Each asks once a
  statement whether the reader's role hides Leave; for everyone else the answer is no and nothing more runs. Exports and a person's
  data copy read under the same policies, and their README already says that Leave isn't in them.
- **What other parts still need.** `leave_dates` gives Timesheets who is on approved leave and when, and Payroll whose request an answer is
  about; `leave_change_counts` gives Settings how many requests a change touches. Neither gives a type, a reason or a note, and each checks
  the part of the app that asks. The rota keeps showing who is away, from its own function, without the type.
- **A person's page** leaves the Leave part out for anyone outside the holder's team.
- **Emails.** Someone whose role hides Leave isn't emailed about a request waiting for HR, or for a person with no line manager; if that
  leaves nobody in HR, an admin or owner is. The morning email counts only their own team's first step.
- **Who is left.** The role's form says so when hiding Leave leaves only owners and super admins for HR's decision, and that with a
  single one nobody could decide that person's own leave. It doesn't stop the change: an owner always sees Leave.
- **Still visible, on purpose.** With Payroll shown, leave deductions and leave pay on payslips and runs stay: that is pay.

**Follow-up**, 23 Dec 2026 (`slice/leave-hidden-role-2`, migration `20270109115000_leave_hidden_followup.sql`), from the security review of #303 (no High,
1 Medium, 4 Low; no company had a custom role yet):

- **M1.** Counts by type and by day, put beside `leave_dates`, told whose leave was of which type. `leave_change_counts` gives a role that
  hides Leave no row, and Lira's holiday, working week and leave type cards say "Your role doesn't show Leave" in place of the number.
- **L1.** `leave_dates` answers for at most 62 days a call, and by a request's id only when it is approved. **L2.** `leave_request_pay` keeps
  one's own rows. **L3.** `leave_day_count` follows the own-team rule.
- **L4.** Settings, Team says who is left to decide leave before the last person in HR who does is removed or given a role that doesn't.
- **The activity log.** An Admin role that hides Leave no longer reads its rows about leave requests, decisions, balances, leave pay and answers about leave days: they
  carry reasons and notes, and most don't say whose they are, so they are left out whole, the role's own team's too. The rows stay in the
  log for everyone else. A person's data copy built by an HR role that hides Leave leaves the same rows out.

## CR.5 (Lira per role)

Lira for custom roles. Migration `20261205110000_custom_role_lira.sql` and the app. Built-in roles,
owners and super admins are unchanged (their areas and Lira switches are later); so are the
supervisor's Lira in the worker app and the worker app itself.

- **The switch.** A custom role has `lira_enabled` (CR.1's column), on by default. Settings, Team,
  "Your roles": the create and edit forms have an "Ask Lira" switch (owners and super admins),
  and each role's row says "Can ask Lira." or "Lira is off for this role." Saving goes through
  `update_custom_role` (and `create_custom_role`), which take `p_lira_enabled boolean default
  null` (null: on for a new role, unchanged on an edit). The CR.4 functions make every other
  check and run unchanged; `private.set_custom_role_lira` then sets the switch in the same
  transaction, checking again under the per-company role lock (`private.lock_custom_roles`,
  security review L1): a member, owner or super admin at the sensitive level, never a Lira card,
  the role not archived. Audited by `custom_roles_audit`. Nothing writes the column
  directly, not even the secret key.
- **Who asks Lira.** A custom-role member whose role has Lira on, while the company's Lira switch
  is on (`canUseLira` in `src/lib/access.ts`; the session reads the role's switch). In the
  database, `private.lira_role_allows` makes `lira_begin_question`, `lira_card_issue` and
  `lira_card_take` refuse a member whose custom role has Lira off (42501), so turning it off stops
  questions and cards at once, a card already shown included.
- **What Lira offers them.** Lira runs as the signed-in person with the session's access (packs,
  areas), never the secret key:
  - Reads: each Lira read names its areas (`LIRA_READ_AREAS` in `src/server/lira/areas.ts`: every
    area its screen is, plus the parts whose data it shows). A read in an area the role hides is
    not offered to the model and is refused if called ("Payroll is hidden for your role. Ask an
    owner to show it in Settings, Team."). Home's two composite reads (`lira.brief`,
    `lira.approvals_waiting`) are the only area-free reads (`AREA_FREE_LIRA_READS`); their
    sections, and the other composite reads' sections, each check the area of the read they
    reuse, and the links under an answer follow `canAccessHref`, which checks areas.
  - Role checks read the member's packs (`hasAnyPack`), as on the screens. A refusal the model
    gets never carries a custom role's typed name (security review M1): it says "Your role can't
    see this. HR and Finance can." (`modelRoleSubject`); built-in roles keep their label.
  - Cards: a card's area is its `mutate()` spec's `area` (required since CR.4). A card in a
    hidden area is not offered, is refused at propose before any preview, and is refused at
    Confirm (the card is finished as refused); `runMutation()` checks the spec's area once more.
  - Pay next to names only for a role that sees pay on screen (`canReadPay`) and shows Payroll
    (`viewerSeesPay`). Who never signed in is named by packs (owner, super admin, HR, Finance).
  - The panel's file attach needs an importer's packs and the People area.
  - The instructions name a custom role as "a custom role that works as HR and Line manager" (its
    packs), never by the name a company typed, and list the parts it hides.
  - The database's area checks (CR.4: MLAR1, the write guard and the restrictive select
    policies) stay the backstop for every read and card.
- **Safety rules unchanged:** never the second approver; never releases payroll or moves money;
  every write is a card the person clicks; no personal numbers or contact details; pay only for
  `canReadPay` roles that also see Payroll.
- **Tests:** `tests/unit/lira/role-access.test.ts` (every read tagged or area-free, tags cover the
  linked screen's areas, every card has an area; who may use Lira, the button and the ask spec;
  reads, cards, Confirm, composite sections, pay and the instructions for a custom role),
  `tests/rls/custom-role-lira.test.ts` (the switch's default, writes, audit, who may change it,
  no direct write; questions, card issue and take refused once off; built-in roles unchanged).

Claude defaults under the owner's delegation, 3 Dec 2026 (CR.5; the owner may change any):

1. A read whose packs don't allow it stays offered, so Lira can say which roles can (stage 1
   decision 10, as for built-in roles); a read or card in a hidden area is never offered.
2. A read needs every area it names (all, not any), and names every area of the screen it links
   to: a read never shows more than its screen.
3. `payout_matches.summary` needs Collections and Payroll, as paying payslips does (CR.4
   default 6); `payroll.minimum_wage_check` and `payroll.rules_summary` need Settings and Payroll
   (their screen, Settings > Payroll rules).
4. Owners and super admins both switch a role's Lira on or off, with no owners' email (it grants
   nothing the packs and areas don't). The company's Lira switch stays owner-only.
5. Turning a role's Lira off also refuses its holders' cards already shown (at Confirm).
6. A custom member whose role can't be read (a bare `custom` kind) gets no Lira (fail closed).
7. Nothing sent to the model carries a custom role's own name (a company types it): the
   instructions name its packs, and refusals say "Your role" (changed after the security review,
   M1). Only text built for the panel may use the name.
