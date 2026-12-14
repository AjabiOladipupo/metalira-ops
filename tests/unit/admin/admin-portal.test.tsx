import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ADMIN_REFUSALS, adminRefusalMessage, ADMIN_SOMETHING_WRONG } from "@/lib/admin/refusals";
import {
  ADMIN_ACTION_LABELS,
  ADMIN_CAPABILITIES,
  ADMIN_ROLES,
  adminActionLabel,
  adminCan,
  isAdminRole,
} from "@/lib/admin/roles";
import { proxyDecision } from "@/lib/auth/routes";
import robots from "@/app/robots";
import {
  adminInviteTokenHash,
  cleanAdminInviteToken,
  newAdminInviteToken,
} from "@/server/admin/invites";
import { renderEmail } from "@/server/email/render";
import { AdminInviteEmail, adminInviteSubject } from "@/server/email/templates/admin-invite";
import { AdminMfaLockedEmail } from "@/server/email/templates/admin-mfa-locked";
import { NextRequest } from "next/server";
import { GET as joinLink } from "@/app/admin/(entry)/join/[token]/route";

/**
 * Slice AP.1, the admin portal's pure parts: the role table, the refusal lines, the invite token,
 * the invite email, robots and the proxy. The database side is tests/rls/platform-admins.test.ts.
 */

const MIGRATION = readFileSync(
  join(process.cwd(), "supabase", "migrations", "20261213100000_platform_admins.sql"),
  "utf8",
);

describe("roles", () => {
  it("owners can do everything; support and billing are siblings; read only reads", () => {
    for (const c of ADMIN_CAPABILITIES) expect(adminCan("owner", c)).toBe(true);
    expect(adminCan("support", "support")).toBe(true);
    expect(adminCan("support", "billing")).toBe(false);
    expect(adminCan("billing", "billing")).toBe(true);
    expect(adminCan("billing", "support")).toBe(false);
    expect(adminCan("read_only", "read")).toBe(true);
    expect(adminCan("read_only", "confirm")).toBe(true);
    for (const r of ADMIN_ROLES.filter((x) => x !== "owner")) {
      expect(adminCan(r, "manage_admins"), r).toBe(false);
      expect(adminCan(r, "suspend"), r).toBe(false);
    }
    expect(adminCan(null, "read")).toBe(false);
  });

  it("knows only the four roles", () => {
    expect(isAdminRole("owner")).toBe(true);
    expect(isAdminRole("super_admin")).toBe(false);
    expect(isAdminRole(null)).toBe(false);
  });

  it("labels every action the migration logs", () => {
    const logged = new Set(
      [...MIGRATION.matchAll(/'((?:admin|admin_invite|admin_request|session)\.[a-z_]+)'/g)].map(
        (m) => m[1]!,
      ),
    );
    // Built with || in SQL: 'admin_request.' || outcome.
    logged.add("admin_request.withdrawn");
    logged.add("admin_request.declined");
    logged.delete("admin_request.");
    for (const action of logged) expect(ADMIN_ACTION_LABELS, action).toHaveProperty(action);
    expect(adminActionLabel("something.else")).toBe("something.else");
  });
});

describe("refusals", () => {
  it("has a line for every MLPA code the migrations raise, and nothing else", () => {
    // AP.2 adds MLPAI (no such company) in its own migration.
    const overview = readFileSync(
      join(process.cwd(), "supabase", "migrations", "20261213110000_admin_overview.sql"),
      "utf8",
    );
    // AP.3 adds MLPAJ to MLPAV (actions on a company).
    const actions = readFileSync(
      join(process.cwd(), "supabase", "migrations", "20261213120000_admin_customer_actions.sql"),
      "utf8",
    );
    // AP.4 adds MLPAX to MLPAZ and, the MLPA range being full, MLPX1 to MLPX3.
    const platform = readFileSync(
      join(process.cwd(), "supabase", "migrations", "20261213130000_admin_platform.sql"),
      "utf8",
    );
    // AP.5 adds MLPX4 to MLPXA (the support desk).
    const support = readFileSync(
      join(process.cwd(), "supabase", "migrations", "20261214090000_admin_support_desk.sql"),
      "utf8",
    );
    const raised = new Set(
      [
        ...`${MIGRATION}\n${overview}\n${actions}\n${platform}\n${support}`.matchAll(
          /errcode = '(MLP(?:A[0-9A-Z]|X[0-9A-Z]))'/g,
        ),
      ].map((m) => m[1]!),
    );
    // MLPAD and MLPAE are the history guards: never reached from the portal's own forms.
    raised.delete("MLPAD");
    raised.delete("MLPAE");
    expect([...raised].sort()).toEqual(Object.keys(ADMIN_REFUSALS).sort());
  });

  it("never shows a raw error", () => {
    expect(adminRefusalMessage("42501")).toBe(ADMIN_SOMETHING_WRONG);
    expect(adminRefusalMessage(undefined)).toBe(ADMIN_SOMETHING_WRONG);
    expect(adminRefusalMessage("MLPA5")).toContain("last owner");
  });
});

describe("invite tokens", () => {
  it("are 32 random bytes and only their sha256 is stored", () => {
    const a = newAdminInviteToken();
    const b = newAdminInviteToken();
    expect(a).not.toBe(b);
    expect(cleanAdminInviteToken(a)).toBe(a);
    expect(adminInviteTokenHash(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(adminInviteTokenHash(a)).not.toContain(a);
  });

  it("refuses anything else as a link", () => {
    for (const bad of ["", "abc", `${newAdminInviteToken()}x`, "../../etc", null, 42]) {
      expect(cleanAdminInviteToken(bad)).toBeNull();
    }
  });
});

describe("the invite email", () => {
  const element = (
    <AdminInviteEmail
      roleLabel="Support"
      joinUrl="https://ops.metaliratech.com/admin/join/abc"
      expires="20 Dec 2026, 10:00"
      appUrl="https://ops.metaliratech.com"
    />
  );

  it("links to the join page and says how long it works", async () => {
    const { html, text } = await renderEmail(element);
    expect(html).toContain('href="https://ops.metaliratech.com/admin/join/abc"');
    expect(text).toContain("Support role");
    expect(text).toContain("until 20 Dec 2026, 10:00");
    expect(adminInviteSubject).toContain("admin portal");
  });

  it("follows the voice: no emoji, no exclamation marks", async () => {
    const { text } = await renderEmail(element);
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(text).not.toMatch(/\w!/);
  });
});

describe("crawlers and the proxy", () => {
  it("robots.txt keeps crawlers out of the portal", () => {
    const rules = robots().rules;
    const disallow = (Array.isArray(rules) ? rules[0] : rules)?.disallow;
    expect(disallow).toEqual(expect.arrayContaining(["/admin$", "/admin/"]));
  });

  it("the proxy lets the portal's own layout decide", () => {
    expect(proxyDecision("/admin", "", false)).toEqual({ type: "next" });
    expect(proxyDecision("/admin/sign-in", "", true)).toEqual({ type: "next" });
  });
});

describe("the join link (security review M1)", () => {
  it("moves the token into an httpOnly cookie and out of the address bar", async () => {
    const token = newAdminInviteToken();
    const response = await joinLink(
      new NextRequest(`https://ops.example.com/admin/join/${token}`),
      {
        params: Promise.resolve({ token }),
      },
    );
    expect(response.status).toBe(303);
    const location = response.headers.get("location") ?? "";
    expect(location).toBe("https://ops.example.com/admin/join");
    expect(location).not.toContain(token);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`ml_admin_join=${token}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Path=\/admin/);
    expect(cookie).toMatch(/SameSite=lax/i);
  });

  it("sets nothing for a malformed link", async () => {
    const response = await joinLink(new NextRequest("https://ops.example.com/admin/join/x"), {
      params: Promise.resolve({ token: "x" }),
    });
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});

describe("the lock email (security review M2)", () => {
  it("names the login and when the lock ends", async () => {
    const { text } = await renderEmail(
      <AdminMfaLockedEmail
        lockedEmail="staff@example.test"
        until="20 Dec 2026, 10:15"
        appUrl="https://ops.metaliratech.com"
      />,
    );
    expect(text).toContain("5 wrong authenticator codes for staff@example.test");
    expect(text).toContain("until 20 Dec 2026, 10:15");
    expect(text).not.toMatch(/\w!/);
  });
});
