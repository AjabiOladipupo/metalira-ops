/**
 * Slice AP.5, the support desk's pure parts: who may use it, what a query is, the refusal lines,
 * the log labels, the registry entries, and the result shapes (strict: a field the database
 * shouldn't return, such as a phone number, fails to parse).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ADMIN_REFUSALS } from "@/lib/admin/refusals";
import { ADMIN_ACTION_LABELS, ADMIN_ROLES, adminCan } from "@/lib/admin/roles";
import {
  SUPPORT_INVITE_KEYS,
  SUPPORT_MANAGER_KEYS,
  SUPPORT_PROBLEM_KEYS,
  SUPPORT_RESULT_KEYS,
  SUPPORT_STUCK_KEYS,
  SUPPORT_STUCK_LABELS,
  SUPPORT_PASSWORD_LINK_CONFIRM,
  SUPPORT_WORKER_KEYS,
  supportInviteMessage,
  supportQueryKind,
  type SupportInviteOutcome,
} from "@/lib/admin/support";
import { SupportNoticeEmail, supportNoticeSubject } from "@/server/email/templates/support-notice";
import { renderToStaticMarkup } from "react-dom/server";
import { CAPABILITIES } from "@/server/capabilities/registry";
import {
  supportFindSchema,
  supportInviteResultSchema,
  supportManagerSchema,
  supportPersonSchema,
  supportProblemsSchema,
  supportWorkerResultSchema,
} from "@/server/admin/support-schemas";

const MIGRATION = readFileSync(
  join(process.cwd(), "supabase", "migrations", "20261214090000_admin_support_desk.sql"),
  "utf8",
);

const AT = "2026-12-14T09:00:00+00:00";

const manager = {
  user_id: "11111111-1111-4111-8111-111111111111",
  roles: ["hr"],
  custom_role: null,
  areas: null,
  status: "signed_up",
  member_since: AT,
  last_sign_in_at: AT,
  sign_in_locked_until: null,
  failed_sign_ins_15m: 0,
};

const worker = {
  worker_id: "22222222-2222-4222-8222-222222222222",
  staff_id: "W-1",
  status: "active",
  login_user_id: null,
  pin_set: false,
  pin_set_at: null,
  pin_locked_until: null,
  pin_held: false,
  failed_pins: 0,
  last_app_sign_in_at: null,
  last_clock_in_at: null,
  last_clock_in_site: null,
  invite: { state: "pending", sent_at: AT, expires_at: AT },
  can_resend_invite: true,
  notices: [{ kind: "app_notice", version: "2.0", read_at: AT, withdrawn_at: null }],
  lockouts_7d: 0,
  recent_flags: [{ at: AT, kind: "in", flags: ["late"] }],
};

describe("who may use it", () => {
  it("is owner and support admins only", () => {
    expect(ADMIN_ROLES.filter((r) => adminCan(r, "support"))).toEqual(["owner", "support"]);
  });

  it("every action is in the registry, never for Lira", () => {
    const entries = CAPABILITIES.filter((c) => c.name.startsWith("admin.support_"));
    expect(entries.map((c) => c.name).sort()).toEqual([
      "admin.support_find",
      "admin.support_password_link",
      "admin.support_resend_invite",
      "admin.support_resend_worker_invite",
      "admin.support_sign_out",
      "admin.support_two_step_reset",
      "admin.support_unlock_pin",
      "admin.support_unlock_sign_in",
    ]);
    for (const e of entries) expect(e.agent, e.name).toBe(false);
  });
});

describe("the query", () => {
  it("is an exact email address or a staff ID, nothing else", () => {
    expect(supportQueryKind("ada@example.test")).toBe("email");
    expect(supportQueryKind("  ADA@Example.Test ")).toBe("email");
    expect(supportQueryKind("AP5-W1")).toBe("staff_id");
    expect(supportQueryKind("ops/12.3")).toBe("staff_id");
    for (const bad of ["", "@example.test", "ada@", "a b", "a%", "-x", "x".repeat(41), "a@b"]) {
      expect(supportQueryKind(bad), bad).toBeNull();
    }
    expect(
      supportFindSchema.safeParse({ organisationId: manager.user_id, query: "a%" }).success,
    ).toBe(false);
    expect(
      supportFindSchema.safeParse({ organisationId: manager.user_id, query: "AP5-W1" }).success,
    ).toBe(true);
  });
});

describe("refusals and labels", () => {
  it("has a line for MLPX4 to MLPXA", () => {
    for (const c of ["MLPX4", "MLPX5", "MLPX6", "MLPX7", "MLPX8", "MLPX9", "MLPXA"]) {
      expect(ADMIN_REFUSALS[c], c).toBeTruthy();
    }
  });

  it("labels every action the migration logs", () => {
    const logged = new Set([...MIGRATION.matchAll(/'(support\.[a-z_]+)'/g)].map((m) => m[1]!));
    expect(logged.size).toBeGreaterThanOrEqual(7);
    for (const action of logged) expect(ADMIN_ACTION_LABELS, action).toHaveProperty(action);
  });

  it("names every stuck item", () => {
    expect(Object.keys(SUPPORT_STUCK_LABELS).sort()).toEqual([...SUPPORT_STUCK_KEYS].sort());
  });
});

describe("result shapes", () => {
  it("the schemas hold exactly the pinned keys", () => {
    expect(Object.keys(supportPersonSchema.shape).sort()).toEqual([...SUPPORT_RESULT_KEYS].sort());
    expect(Object.keys(supportManagerSchema.shape).sort()).toEqual(
      [...SUPPORT_MANAGER_KEYS].sort(),
    );
    expect(Object.keys(supportInviteResultSchema.shape).sort()).toEqual(
      [...SUPPORT_INVITE_KEYS].sort(),
    );
    expect(Object.keys(supportWorkerResultSchema.shape).sort()).toEqual(
      [...SUPPORT_WORKER_KEYS].sort(),
    );
    expect(Object.keys(supportProblemsSchema.shape).sort()).toEqual(
      [...SUPPORT_PROBLEM_KEYS].sort(),
    );
  });

  it("a person parses, and any extra field is refused", () => {
    const person = {
      found: true,
      by: "staff_id",
      refused: null,
      name: "Ngozi Eze",
      email: "ngozi@example.test",
      manager,
      invite: null,
      worker,
    };
    expect(supportPersonSchema.safeParse(person).success).toBe(true);
    expect(supportPersonSchema.safeParse({ ...person, phone: "08031234567" }).success).toBe(false);
    expect(
      supportPersonSchema.safeParse({
        ...person,
        worker: { ...worker, bank_account_last4: "1234" },
      }).success,
    ).toBe(false);
    expect(
      supportPersonSchema.safeParse({ ...person, manager: { ...manager, mfa: true } }).success,
    ).toBe(false);
  });

  it("nothing in the migration's lookup names a personal field", () => {
    const lookup = MIGRATION.slice(
      MIGRATION.indexOf("create function private.platform_support_manager_section"),
      MIGRATION.indexOf("-- 4. Fixes"),
    );
    for (const word of [
      "phone",
      "bank_account",
      "nin_enc",
      "bvn",
      "rsa_pin",
      "selfie_path",
      "location",
      "date_of_birth",
      "home_address",
      "_kobo",
    ]) {
      expect(lookup, word).not.toContain(word);
    }
  });
});

describe("review fixes (AP.5)", () => {
  it("L3: each invite outcome has its own line; only a sent one is ok", () => {
    const outcomes: SupportInviteOutcome[] = [
      "sent",
      "skipped",
      "issue_failed",
      "email_failed",
      "commit_failed",
    ];
    for (const kind of ["manager", "worker"] as const) {
      const lines = outcomes.map((o) => supportInviteMessage(o, kind));
      expect(new Set(lines.map((l) => l.message)).size).toBe(outcomes.length);
      expect(lines.map((l) => l.ok)).toEqual([true, false, false, false, false]);
    }
    expect(supportInviteMessage("email_failed", "worker").message).toContain("try again tomorrow");
    expect(supportInviteMessage("issue_failed", "manager").message).toContain("couldn't be made");
    expect(supportInviteMessage("email_failed", "manager").message).toContain("didn't go");
    expect(supportInviteMessage("email_failed", "manager").message).toContain(
      "old link still works",
    );
  });

  it("L1: the password link's confirm says the solo paths close for 14 days", () => {
    expect(SUPPORT_PASSWORD_LINK_CONFIRM).toContain("14 days");
    expect(SUPPORT_PASSWORD_LINK_CONFIRM).toContain("solo");
  });

  it("M1: the resend rule names expiry and the company-only roles", () => {
    const rule = MIGRATION.slice(
      MIGRATION.indexOf("create function private.platform_support_invite_resendable"),
      MIGRATION.indexOf("revoke all on function private.platform_support_invite_resendable"),
    );
    expect(rule).toContain("expires_at > now()");
    expect(rule).toContain("'super_admin'");
    expect(rule).toContain("custom_role_owner_packs()");
  });

  it("M2, L7: the notices tell the person what happened and what to do", () => {
    for (const kind of ["sign_in_unlocked", "signed_out"] as const) {
      const html = renderToStaticMarkup(
        SupportNoticeEmail({
          kind,
          organisationName: "Acme Guards",
          appUrl: "https://example.test",
        }),
      );
      expect(html).toContain("Metalira support");
      expect(html).toContain("change your password");
      expect(supportNoticeSubject(kind)).toContain("Metalira support");
    }
  });
});
