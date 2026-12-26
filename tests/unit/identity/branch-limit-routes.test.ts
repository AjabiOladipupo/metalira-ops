/**
 * Slice 4.3b: a manager limited to branches. The database and `session.active` (null for them)
 * close the app by default; this keeps it so. A new part of src/app must be classified here, only
 * the files listed may open anything to a limited manager, and every email goes through the one
 * sender that leaves them out.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { isAccountEmail } from "@/server/email/branch-closed";

const ROOT = path.resolve(__dirname, "../../..");
const files = (readdirSync(path.join(ROOT, "src"), { recursive: true }) as string[])
  .map((f) => `src/${f.split(path.sep).join("/")}`)
  .filter((f) => /\.tsx?$/.test(f) && f !== "src/types/db.ts");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const routes = files.filter((f) => /^src\/app\/.*\/?(page|route)\.tsx?$/.test(f));

/** Each part of src/app, and why a limited manager gets nothing from it (or what). */
const AREAS: Record<string, string> = {
  "(auth)": "their own sign-in; anything about a company is behind the database",
  "(marketing)": "public",
  "_two-step": "their own sign-in",
  admin: "admin portal: its database functions are refused to them",
  "api/billing": "provider webhook",
  "api/cron": "the server's own secret",
  "api/debug": "the server's own secret",
  "api/tablet": "a tablet's own token",
  app: "closed: needs session.active, which they don't have",
  auth: "their own sign-in",
  branch: "open: staff, rota, today, hours and leave at their branches",
  "design-system": "public",
  id: "public card check",
  legal: "public",
  m: "worker logins only",
  updating: "public",
  "": "public",
};

describe("branch limit: routes", () => {
  it("classifies every page and route", () => {
    const unknown = routes.filter((file) => {
      const parts = file.slice("src/app/".length).split("/").slice(0, -1);
      const first = parts[0] ?? "";
      const key = first === "api" ? `api/${parts[1]}` : first;
      return !(key in AREAS);
    });
    expect(unknown).toEqual([]);
  });

  it("opens staff records to a limited manager in these files only", () => {
    const opens =
      /\bsession\??\.branch\b|"branch_(staff|places|rota|assign_shift|remove_shift|publish_rota|today|hours|decide_hours|leave|decide_leave)"|"my_branch_companies"|loadBranch(Staff|Places|Rota|Today|Hours|Leave)\b|requireBranch/;
    expect(files.filter((f) => opens.test(read(f))).sort()).toEqual([
      "src/app/(auth)/no-access/page.tsx",
      "src/app/branch/[id]/page.tsx",
      "src/app/branch/hours/page.tsx",
      "src/app/branch/leave/page.tsx",
      "src/app/branch/page.tsx",
      "src/app/branch/rota/page.tsx",
      "src/app/branch/today/page.tsx",
      "src/server/identity/session.ts",
      "src/server/people/branch-actions.ts",
      "src/server/people/branch-staff.ts",
      "src/server/people/branch-work.ts",
    ]);
  });

  it("sends email through one place, which leaves them out", () => {
    expect(files.filter((f) => /from "resend"/.test(read(f)))).toEqual([
      "src/server/email/send.ts",
    ]);
    expect(read("src/server/email/send.ts")).toContain("emailClosedTo(email.to)");
    expect(isAccountEmail("two_step_reset")).toBe(true);
    for (const type of [
      undefined,
      "daily_digest",
      "team_invite",
      "leave_requested",
      "worker_notice",
    ]) {
      expect(isAccountEmail(type), String(type)).toBe(false);
    }
  });
});
