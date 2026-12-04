import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { accessFromRole } from "@/lib/access";
import {
  approvalsLeftWithoutApprover,
  type ApproverCandidate,
  type WaitingBankApproval,
} from "@/lib/area-approvers";

vi.mock("server-only", () => ({}));

const { recipientsSeeingArea } = await import("@/server/identity/area-members");
const { shouldAutoMatchPayouts } = await import("@/server/business/collections/statements");

describe("matching salary debits after an import (security re-review L4)", () => {
  const books = (areas: string[]) =>
    accessFromRole("custom", { role: { id: "r", name: "Books" }, packs: ["finance"], areas });

  it("runs for built-in roles and roles that show Payroll", () => {
    expect(shouldAutoMatchPayouts(accessFromRole("finance"))).toBe(true);
    expect(shouldAutoMatchPayouts(accessFromRole("owner"))).toBe(true);
    expect(shouldAutoMatchPayouts(books(["collections", "payroll"]))).toBe(true);
  });

  it("is skipped when the importer's role hides Payroll, leaving the debits for a person", () => {
    expect(shouldAutoMatchPayouts(books(["collections", "invoices"]))).toBe(false);
    const source = readFileSync(
      path.join(process.cwd(), "src/server/business/collections/statements.ts"),
      "utf8",
    );
    expect(source).toMatch(
      /shouldAutoMatchPayouts\(access \?\? toAccess\(role\)\)\s*\?\s*await autoMatchPayoutDebits\(/,
    );
  });
});

/** A fake client answering the two plain reads the helper makes. */
function fakeClient(
  memberships: { user_id: string; custom_role_id: string | null }[],
  roles: { id: string; areas: string[] }[],
) {
  const reads: string[] = [];
  const client = {
    from(table: string) {
      reads.push(table);
      const data = table === "memberships" ? memberships : roles;
      return {
        select: () => ({ eq: async () => ({ data, error: null }) }),
      };
    },
  };
  return { client: client as never, reads };
}

describe("recipientsSeeingArea (one shared filter for every notice)", () => {
  const members = [
    { user_id: "owner", custom_role_id: null },
    { user_id: "fin-built-in", custom_role_id: null },
    { user_id: "fin-books", custom_role_id: "books" },
    { user_id: "fin-pay", custom_role_id: "pay" },
  ];
  const roles = [
    { id: "books", areas: ["invoices", "collections", "people"] },
    { id: "pay", areas: ["payroll", "settings"] },
  ];

  it("drops members whose custom role hides the area, keeping order", async () => {
    const { client } = fakeClient(members, roles);
    expect(
      await recipientsSeeingArea(client, "org", "payroll", [
        "fin-books",
        "owner",
        "fin-pay",
        "fin-built-in",
      ]),
    ).toEqual(["owner", "fin-pay", "fin-built-in"]);
  });

  it("filters worker bank emails by People and company bank emails by Settings", async () => {
    const ids = ["owner", "fin-books", "fin-pay"];
    expect(
      await recipientsSeeingArea(fakeClient(members, roles).client, "org", "people", ids),
    ).toEqual(["owner", "fin-books"]);
    expect(
      await recipientsSeeingArea(fakeClient(members, roles).client, "org", "settings", ids),
    ).toEqual(["owner", "fin-pay"]);
  });

  it("reads nothing when there is nobody to notify", async () => {
    const { client, reads } = fakeClient(members, roles);
    expect(await recipientsSeeingArea(client, "org", "payroll", [])).toEqual([]);
    expect(reads).toEqual([]);
  });

  it("skips the roles read when nobody holds a custom role", async () => {
    const { client, reads } = fakeClient([{ user_id: "owner", custom_role_id: null }], roles);
    expect(await recipientsSeeingArea(client, "org", "payroll", ["owner"])).toEqual(["owner"]);
    expect(reads).toEqual(["memberships"]);
  });
});

describe("approvalsLeftWithoutApprover (the role form's warning)", () => {
  const owner: ApproverCandidate = {
    userId: "owner",
    customRoleId: null,
    packs: ["owner"],
    confirmed: true,
    areas: null,
  };
  const fin = (userId: string, customRoleId: string | null, areas: string[] | null) => ({
    userId,
    customRoleId,
    packs: ["finance"],
    confirmed: true,
    areas,
  });

  it("counts a company bank change the owner asked for when the only Finance role hides Settings", () => {
    const waiting: WaitingBankApproval[] = [{ area: "settings", requestedBy: "owner" }];
    const members = [owner, fin("f", "books", ["settings", "payroll"])];
    expect(approvalsLeftWithoutApprover("books", "settings", waiting, members)).toBe(1);
    // Another Finance member who sees Settings is enough.
    expect(
      approvalsLeftWithoutApprover("books", "settings", waiting, [
        ...members,
        fin("g", null, null),
      ]),
    ).toBe(0);
  });

  it("ignores the other area, and an owner who didn't ask still approves", () => {
    const waiting: WaitingBankApproval[] = [
      { area: "people", requestedBy: "hr" },
      { area: "settings", requestedBy: "f" },
    ];
    const members = [owner, fin("f", "books", ["people"])];
    expect(approvalsLeftWithoutApprover("books", "people", waiting, members)).toBe(0);
  });

  it("never counts the worker themselves or an unconfirmed member", () => {
    const waiting: WaitingBankApproval[] = [
      { area: "people", requestedBy: "owner", workerUserId: "g" },
    ];
    const members = [
      owner,
      fin("f", "books", ["people"]),
      fin("g", null, null),
      { ...fin("h", null, null), confirmed: false },
    ];
    expect(approvalsLeftWithoutApprover("books", "people", waiting, members)).toBe(1);
  });
});
