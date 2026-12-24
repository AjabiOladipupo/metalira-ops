import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { accessFromRole } from "@/lib/access";
import {
  approvalsLeftWithoutApprover,
  leaveLeftText,
  ownersLeftForLeave,
  ownersLeftWithout,
  type ApproverCandidate,
  type WaitingBankApproval,
} from "@/lib/area-approvers";

vi.mock("server-only", () => ({}));

const { recipientsSeeingArea } = await import("@/server/identity/area-members");
const { leaveRecipients } = await import("@/server/people/leave-notices");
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
        select: () => ({
          eq: () =>
            Object.assign(Promise.resolve({ data, error: null }), {
              // Members with a custom role of the company's own.
              not: async () => ({ data: memberships.filter((m) => m.custom_role_id), error: null }),
            }),
        }),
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

describe("roles that hide Leave (owner, 23 Dec 2026)", () => {
  const member = (
    userId: string,
    packs: string[],
    role: string | null,
    areas: string[] | null,
  ) => ({
    userId,
    customRoleId: role,
    packs,
    confirmed: true,
    areas,
  });
  const owner = member("owner", ["owner"], null, null);
  const desk = member("d", ["hr"], "desk", ["people", "leave"]);

  it("ownersLeftForLeave: null while someone else in HR decides, else how many owners there are", () => {
    expect(ownersLeftForLeave("desk", [owner, desk])).toBe(1);
    const second = member("s", ["super_admin", "admin", "hr"], null, null);
    expect(ownersLeftForLeave("desk", [owner, second, desk])).toBe(2);
    expect(ownersLeftForLeave("desk", [owner, desk, member("h", ["hr"], null, null)])).toBeNull();
    const books = member("b", ["hr"], "books", ["people"]);
    expect(ownersLeftForLeave("desk", [owner, desk, books])).toBe(1);
    expect(ownersLeftForLeave("desk", [owner, desk, member("f", ["finance"], null, null)])).toBe(1);
  });

  it("ownersLeftWithout: only when the last person in HR who decides leave goes", () => {
    const hr = member("h", ["hr"], null, null);
    const top = member("s", ["super_admin", "admin", "hr"], null, null);
    const books = member("b", ["hr"], "books", ["people"]);
    expect(ownersLeftWithout("h", [owner, hr])).toBe(1);
    expect(ownersLeftWithout("h", [owner, top, hr])).toBe(2);
    expect(ownersLeftWithout("h", [owner, hr, desk])).toBeNull();
    // Someone who never decided it, and someone not there.
    expect(ownersLeftWithout("b", [owner, books])).toBeNull();
    expect(ownersLeftWithout("x", [owner, hr])).toBeNull();
    // The second of two owners or super admins, with nobody else in HR.
    expect(ownersLeftWithout("s", [owner, top])).toBe(1);
    expect(ownersLeftWithout("s", [owner, top, hr])).toBeNull();
    expect(leaveLeftText(1)).toContain("nobody could decide the owner's own");
    expect(leaveLeftText(2)).not.toContain("own.");
  });

  it("aren't emailed about a request for HR, and an owner is when they were the only ones", async () => {
    const rows = {
      memberships: [
        { id: "mo", user_id: "owner", packs: ["owner"], worker_id: null, custom_role_id: null },
        { id: "md", user_id: "desk", packs: ["hr"], worker_id: null, custom_role_id: "r" },
      ],
      custom_roles: [{ id: "r", areas: ["people", "team"] }],
    };
    const client = (tables: Record<string, unknown[]>) =>
      ({
        from: (table: string) => {
          const answer = { data: tables[table], error: null };
          const query = {
            select: () => query,
            eq: () => result,
            overlaps: () => answer,
            not: () => answer,
          };
          const result = Object.assign(Promise.resolve(answer), query);
          return query;
        },
      }) as never;
    const facts = (manager: string | null) =>
      ({ workerId: "w", lineManagerMembershipId: manager, lineManagerWorkerId: null }) as never;
    const told = async (tables: typeof rows, step: "hr" | "line_manager", manager: string | null) =>
      (await leaveRecipients(client(tables), "org", facts(manager), step)).users;
    expect(await told(rows, "hr", null)).toEqual(["owner"]);
    // Their own reportee's first step is still theirs.
    expect(await told(rows, "line_manager", "md")).toEqual(["desk"]);
    const shows = { ...rows, custom_roles: [{ id: "r", areas: ["people", "leave"] }] };
    expect(await told(shows, "hr", null)).toEqual(["desk"]);
  });
});
