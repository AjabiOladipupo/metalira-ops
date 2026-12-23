import { describe, expect, it, vi } from "vitest";

/** Slice 13.5: who has which tab on a person's page, where each section is, and old links. */

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));

import { accessFromRole, type Access, type AppArea } from "@/lib/access";
import { CERTIFICATE_READERS } from "@/lib/certificates/presets";
import { WORKER_EXPORTERS } from "@/lib/data-export";
import { MANAGER_ROLES, type ManagerRole, type Role } from "@/lib/roles";
import {
  PERSON_SECTIONS,
  PERSON_TABS,
  parsePersonTab,
  personHref,
  personTabsFor,
  sectionFromHash,
  type PersonTabsFor,
} from "@/lib/person-tabs";
import { ATTENDANCE_READERS } from "@/server/people/attendance";
import { ID_CARD_READERS } from "@/server/people/id-cards";
import { MANAGER_CLOCK_LINK_STARTERS } from "@/server/people/manager-clock-links";
import { HR_FILE_READERS } from "@/server/people/queries";
import { SIGN_IN_UNLOCKERS } from "@/server/people/sign-in-status";
import { PEOPLE_EDITORS } from "@/server/people/workers";
import { ROTATION_READERS } from "@/server/workforce/rotations-read";

import { sourceFiles } from "../helpers/source-files";

const tabs = (who: Role | Access, more: Partial<Omit<PersonTabsFor, "access">> = {}) =>
  personTabsFor({
    access: typeof who === "string" ? accessFromRole(who) : who,
    shiftsOn: true,
    active: true,
    leaveReadable: true,
    ...more,
  });
/** A custom role holding these packs and showing only these areas. */
const custom = (packs: Role[], areas: AppArea[]): Access =>
  accessFromRole("custom", { role: { id: "r-1", name: "Desk" }, packs, areas });

describe("tabs on the person page", () => {
  it("shows the owner and HR all five, in order", () => {
    for (const role of ["owner", "super_admin", "admin", "hr"] as const) {
      expect(tabs(role)).toEqual([...PERSON_TABS]);
    }
  });

  it("gives a line manager no pay or bank tab", () => {
    expect(tabs("line_manager")).toEqual(["overview", "time", "documents", "more"]);
  });

  it("gives an operations manager no More: nothing in it is theirs", () => {
    expect(tabs("ops_manager", { leaveReadable: false })).toEqual([
      "overview",
      "pay",
      "time",
      "documents",
    ]);
  });

  it("never offers a tab with nothing in it", () => {
    // Shifts off: an operations manager has no clocking in or rotation to see.
    expect(tabs("ops_manager", { shiftsOn: false, leaveReadable: false })).not.toContain("time");
    // Shifts off: HR still has leave and a manager's own clock-in.
    expect(tabs("hr", { shiftsOn: false, leaveReadable: false })).toContain("time");
    // A line manager whose role hides Leave has nothing on the tab for someone off their team.
    expect(tabs("line_manager", { leaveReadable: false })).not.toContain("time");
    // A role that hides People sees no certificates.
    expect(tabs(custom(["hr"], ["team"]))).not.toContain("documents");
    expect(tabs(custom(["finance"], ["people", "payroll"]), { leaveReadable: false })).toEqual([
      "overview",
      "pay",
    ]);
  });

  it("keeps More for HR on someone who has left: their file, sign-in and data", () => {
    expect(tabs("hr", { active: false })).toContain("more");
  });

  it("uses the roles the sections check themselves", () => {
    const sorted = (roles: readonly string[]) => [...roles].sort();
    const having = (tab: string, more: Partial<Omit<PersonTabsFor, "access">>) =>
      sorted(MANAGER_ROLES.filter((r) => (tabs(r, more) as string[]).includes(tab)));
    const union = (...lists: (readonly ManagerRole[])[]) => sorted([...new Set(lists.flat())]);
    expect(having("documents", {})).toEqual(union(CERTIFICATE_READERS, ID_CARD_READERS));
    expect(having("time", { leaveReadable: false })).toEqual(
      union(ATTENDANCE_READERS, ROTATION_READERS, MANAGER_CLOCK_LINK_STARTERS),
    );
    expect(having("time", { shiftsOn: false, leaveReadable: false })).toEqual(
      sorted(MANAGER_CLOCK_LINK_STARTERS),
    );
    expect(having("time", { shiftsOn: false })).toEqual(
      union(HR_FILE_READERS, MANAGER_CLOCK_LINK_STARTERS),
    );
    expect(having("more", { active: false })).toEqual(
      union(HR_FILE_READERS, SIGN_IN_UNLOCKERS, WORKER_EXPORTERS),
    );
    expect(having("more", {})).toEqual(union(HR_FILE_READERS, SIGN_IN_UNLOCKERS, PEOPLE_EDITORS));
  });

  it("opens Overview for a tab that isn't there or isn't theirs", () => {
    expect(parsePersonTab("pay", ["overview", "pay"])).toBe("pay");
    expect(parsePersonTab(["more", "pay"], ["overview", "more"])).toBe("more");
    expect(parsePersonTab("pay", ["overview", "time"])).toBe("overview");
    expect(parsePersonTab("nonsense", PERSON_TABS)).toBe("overview");
    expect(parsePersonTab(undefined, PERSON_TABS)).toBe("overview");
  });
});

describe("links to a section", () => {
  it("writes the tab into the address, and nothing for Overview", () => {
    expect(personHref("w-1")).toBe("/app/people/w-1");
    expect(personHref("w-1", "bank")).toBe("/app/people/w-1?tab=pay#bank");
    expect(personHref("w-1", "contact")).toBe("/app/people/w-1#contact");
    expect(personHref("w-1", { tab: "more" })).toBe("/app/people/w-1?tab=more");
  });

  it("finds the section of a link from before the tabs, Lira's query draft included", () => {
    expect(sectionFromHash("#bank")).toBe("bank");
    expect(sectionFromHash("#query-draft=abc.1796380000.sig")).toBe("hr-file");
    for (const hash of ["", "#", "#nothing-here", "#toString", "#__proto__"]) {
      expect(sectionFromHash(hash)).toBeNull();
    }
  });

  it("has a tab for every section of the page", () => {
    const ids = new Set<string>();
    for (const { file, text } of sourceFiles()) {
      if (!file.startsWith("src/app/app/people/_components/")) continue;
      for (const [, id] of text.matchAll(/<Section\s+id="([a-z-]+)"/g)) ids.add(id!);
    }
    expect([...ids].sort()).toEqual(Object.keys(PERSON_SECTIONS).sort());
  });

  it("no link in the app names a section the page hasn't got", () => {
    for (const { file, text } of sourceFiles()) {
      for (const [, id] of text.matchAll(/app\/people\/\$\{[^}]+\}(?:\?tab=[a-z]+)?#([a-z-]+)/g)) {
        expect(Object.keys(PERSON_SECTIONS), `${file}: #${id}`).toContain(id);
      }
    }
  });
});
