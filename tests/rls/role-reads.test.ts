/**
 * Slice CR.1: what a manager may do is read from their packs, never their kind. This fails when
 * a live function body reads a membership's `role` (other than to ask "is this a worker") outside
 * the allow-list below: a new function that checks `m.role in ('owner', 'finance')` would leave
 * super admins (CR.2) and custom roles (CR.3) out without anyone noticing. Use packs
 * (`m.packs && array[...]`, private.has_role, private.manager_packs()) instead, or add the
 * function here with the reason it must read the kind.
 *
 * It finds the aliases of public.memberships in each sql or plpgsql function in schemas public
 * and private (and new/old in trigger functions on memberships), then every `<alias>.role` that
 * is not compared with 'worker'.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pgClient } from "./helpers/supabase";

/** Functions that read the kind on purpose, each with why. */
const ALLOWED: Record<string, string> = {
  // The strict owner (rule 10 and the owner machinery stay on the kind).
  "private.is_owner": "the strict owner check itself",
  "private.owner_count": "counts owners",
  "private.owner_change_check": "owner changes",
  "private.owner_change_apply": "owner changes",
  "private.owner_invite_usable": "owner changes",
  "private.owner_changes_before_insert": "owner changes",
  "private.owner_changes_before_update": "owner changes",
  "private.decide_owner_change_unguarded": "owner changes",
  "private.memberships_keep_owner": "a company always keeps an owner",
  "private.memberships_owner_not_service_role": "only the owner machinery makes owners",
  "private.memberships_owner_not_worker": "an owner is never a worker login",
  "private.issue_solo_bank_cancel_token": "the solo bank path is owner-only",
  "private.solo_bank_change_blocker": "the solo bank path's 'am I the owner' is owner-only",
  "private.bank_verification_solo_blocker":
    "9.5's solo verification path reuses FP.3's owner-only 'am I the owner' check",
  "private.issue_bank_verification_cancel_token":
    "9.5's cancel links go to the company's owners only, as FP.3's do",
  // The packs machinery reads the kind to set the packs, and records it.
  "private.memberships_packs": "sets packs from the kind",
  "private.memberships_record_approver_departure": "records the kind that left",
  "private.team_members_impl": "returns the kind for the team page",
  // Team management: the owner and super admin kinds are levels of their own (CR.2), and an
  // existing member's kind is read only to say "already a member" or "a worker's sign-in".
  "private.accept_membership_invite_impl":
    "the inviter re-check: owner and super admin by kind, the admin pack by packs",
  "private.create_membership_invite_impl": "whether the address is already a member or a worker",
  // The member being changed: their kind (owner, a team role, a worker) decides what may happen.
  "private.team_target": "the target's kind sets who may change them",
  "private.change_member_role_unguarded": "the target's old and new kind",
  "private.remove_member_unguarded": "the target's kind",
  "private.memberships_payroll_confirm": "a strict owner's grant of finance counts as confirmed",
  // Slice MC.1 (security review M2): an owner's or super admin's login is linked and unlinked by
  // a strict owner only, every strict owner is emailed, and only those kinds get an employee
  // record outside a link's trigger checks.
  "private.start_manager_clock_link": "an owner's or super admin's login needs an owner",
  "private.accept_manager_clock_link": "an owner's or super admin's login needs an owner starter",
  "private.unlink_manager_clock_link": "an owner's or super admin's login needs an owner",
  "private.memberships_manager_worker_link": "owner and super admin kinds are never test set-up",
  "private.manager_clock_link_owner_notice": "the linked kind, and the strict owners emailed",
  // Slice MC.3: the one-step link is for the company's only strict owner, counted by kind as
  // FP.3's solo path does (a super admin or custom role never counts as the owner).
  "private.link_own_clock_record_sole_owner": "the caller is the only strict owner",
  // Slice 9.4: the Services plan's 3 manager logins count every sign-in but a worker's or a
  // client approver's, by kind (a new row's packs aren't set yet when the guard runs).
  "private.subscription_write_guard": "counts manager logins for the Services plan's limit",
  "private.choose_subscription_plan": "counts manager logins for the Services plan's limit",
  "private.platform_admin_set_plan":
    "counts manager logins for the Services plan's limit (AP.3, 9.4's check for Metalira support)",
  "private.sole_owner_clock_link_option": "the caller is the only strict owner",
  "private.member_is_owner":
    "only an owner may see a job offer to an address of their own (slice 2.2b)",
  "private.sole_owner_link_closure": "the strict owner's own start date, as FP.3's solo path",
  // Slice 2.6a: who may reset is read from packs; only what is about being the owner reads the kind.
  "private.two_step_reset_refusal":
    "an owner's two-step sign-in is reset by another strict owner only",
  "private.two_step_people": "every strict owner of the person's companies is emailed",
  "private.two_step_owner_emails": "every strict owner is emailed when the rule asks fewer people",
  // Slice 14.0: the row before and after a change goes to private.chat_login_ok with its packs.
  // That asks only "is this a worker's sign-in" of the kind, and decides managers by their packs.
  "private.memberships_end_chat_stays": "hands the kind on to tell a worker's sign-in apart",
  // Slice 4.3b: only the built-in operations manager can be limited to branches (owner decision
  // 16). Its packs are exactly ops_manager. A custom role with that pack is never limited, since
  // it may hold other powers, and a limited member can't change role (and holds no packs at all,
  // so packs couldn't answer this).
  "private.memberships_branch_guard": "a limited member stays a built-in operations manager",
  "private.set_branch_limit": "only the built-in operations manager can be limited",
};

const MEMBERSHIP_ALIAS = /\bpublic\.memberships\s+(?:as\s+)?([a-z_][a-z0-9_]*)/g;
/** Policies are deparsed with the search path's schema left off. */
const POLICY_ALIAS = /\b(?:public\.)?memberships\s+(?:as\s+)?([a-z_][a-z0-9_]*)/g;
/** A variable holding a whole membership row: `target public.memberships%rowtype`. */
const ROWTYPE_VAR = /\b([a-z_][a-z0-9_]*)\s+public\.memberships%rowtype/g;
/** A whole membership row read into a variable: `select * into v from public.memberships`. */
const SELECT_STAR_INTO =
  /\bselect\s+(?:[a-z_][a-z0-9_]*\.)?\*\s+into\s+(?:strict\s+)?([a-z_][a-z0-9_]*)\s+from\s+public\.memberships\b/g;
const NOT_ALIAS = new Set([
  "where",
  "on",
  "set",
  "using",
  "for",
  "join",
  "left",
  "cross",
  "values",
]);

function kindReads(src: string, onMemberships: boolean, policy = false): string[] {
  const code = src.replace(/--[^\n]*/g, "");
  const aliases = new Set<string>();
  const patterns = policy ? [POLICY_ALIAS] : [MEMBERSHIP_ALIAS, ROWTYPE_VAR, SELECT_STAR_INTO];
  for (const pattern of patterns) {
    for (const m of code.matchAll(pattern)) {
      if (m[1] && !NOT_ALIAS.has(m[1])) aliases.add(m[1]);
    }
  }
  if (onMemberships) {
    aliases.add("new");
    aliases.add("old");
  }
  const reads: string[] = [];
  for (const alias of aliases) {
    const read = new RegExp(
      `\\b${alias}\\.role\\b(?!\\s*\\()(?:::text)?(?:\\s*(?:=|<>|!=)\\s*'(\\w+)')?`,
      "g",
    );
    for (const m of code.matchAll(read)) {
      if (m[1] !== "worker") reads.push(m[0]);
    }
  }
  return reads;
}

let db: pg.Client;

beforeAll(async () => {
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

describe("manager checks read packs, not the kind (CR.1)", () => {
  it("no live function reads a manager's kind outside the allow-list", async () => {
    const { rows } = await db.query<{ name: string; src: string; on_memberships: boolean }>(
      `select n.nspname || '.' || p.proname as name, p.prosrc as src,
         exists (
           select 1 from pg_trigger t
           where t.tgfoid = p.oid and t.tgrelid = 'public.memberships'::regclass
         ) as on_memberships
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       join pg_language l on l.oid = p.prolang
       where n.nspname in ('public', 'private') and l.lanname in ('sql', 'plpgsql')`,
    );
    expect(rows.length).toBeGreaterThan(500);
    const offenders: Record<string, string[]> = {};
    for (const row of rows) {
      const reads = kindReads(row.src, row.on_memberships);
      if (reads.length > 0 && !(row.name in ALLOWED)) offenders[row.name] = reads;
    }
    expect(offenders).toEqual({});
  });

  it("no policy reads a manager's kind", async () => {
    const { rows } = await db.query<{ name: string; src: string }>(
      `select schemaname || '.' || tablename || '.' || policyname as name,
         coalesce(qual, '') || ' ' || coalesce(with_check, '') as src
       from pg_policies where schemaname in ('public', 'private', 'storage')`,
    );
    expect(rows.length).toBeGreaterThan(100);
    const offenders: Record<string, string[]> = {};
    for (const row of rows) {
      const reads = kindReads(row.src, false, true);
      if (reads.length > 0) offenders[row.name] = reads;
    }
    expect(offenders).toEqual({});
  });

  it("finds a kind read when there is one", () => {
    expect(
      kindReads(
        "select 1 from public.memberships m where m.role in ('owner', 'finance') and x",
        false,
      ),
    ).toEqual(["m.role"]);
    expect(kindReads("select 1 from public.memberships me where me.role = 'owner'", false)).toEqual(
      ["me.role = 'owner'"],
    );
    expect(kindReads("if new.role::text not in ('owner') then", true)).toEqual(["new.role::text"]);
    expect(kindReads("select 1 from public.memberships m where m.role = 'worker'", false)).toEqual(
      [],
    );
    expect(kindReads("if coalesce(auth.role(), '') <> 'service_role'", false)).toEqual([]);
    expect(
      kindReads("declare target public.memberships%rowtype; begin if target.role = 'hr'", false),
    ).toEqual(["target.role = 'hr'"]);
    expect(
      kindReads("select * into me from public.memberships where x; if me.role in ('owner')", false),
    ).toEqual(["me.role"]);
    expect(
      kindReads(
        "(EXISTS ( SELECT 1 FROM memberships m WHERE (m.role = 'finance'::membership_role)))",
        false,
        true,
      ),
    ).toEqual(["m.role = 'finance'"]);
  });
});
