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

## Packs

| Kind (`memberships.role`) | Packs (`memberships.packs`) |
| --- | --- |
| owner | owner |
| admin, hr, finance, ops_manager, line_manager | the role itself |
| super_admin | super_admin, admin, hr, finance, ops_manager, line_manager |
| custom | the packs of its `custom_roles` row |
| worker, client_approver | the role itself (not a manager) |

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

Left for later slices: the People filter's app roles, `canSeePii` (a super admin sees masked
values until CR.2), notice recipients chosen by kind (`.in("role", ...)`), which read packs from
CR.3.
