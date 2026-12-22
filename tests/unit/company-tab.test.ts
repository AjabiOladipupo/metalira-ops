import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LEFT_WITHIN_MS,
  answersForItself,
  companyTab,
  mightSave,
  readOpenCompany,
  tabState,
  twinToSet,
} from "@/lib/company-tab";

const IDS = {
  a: "11111111-1111-4111-8111-111111111111",
  b: "22222222-2222-4222-8222-222222222222",
  c: "33333333-3333-4333-8333-333333333333",
};
const A = { id: "a", name: "Alpha Guards" };
const B = { id: "b", name: "Beta Clean" };
const both = { companies: [A, B] };

describe("which company a tab shows (slice 13.14)", () => {
  it("is the same while everything agrees, or nothing was drawn or chosen yet", () => {
    for (const marks of [
      { shell: "a", page: "a", current: "a" },
      { shell: "a", page: "a", current: null },
      { shell: "a", page: null, current: "b" },
      { shell: null, page: "a", current: "b" },
    ])
      expect(tabState({ ...marks, ...both })).toEqual({ kind: "same" });
  });

  it("is mixed when the top bar and the page differ, whichever is behind", () => {
    expect(tabState({ shell: "a", page: "b", current: "b", ...both }).kind).toBe("mixed");
    expect(tabState({ shell: "b", page: "a", current: "b", ...both }).kind).toBe("mixed");
  });

  it("is stale when the browser has moved on", () => {
    expect(tabState({ shell: "a", page: "a", current: "b", ...both })).toEqual({
      kind: "stale",
      key: "a>b",
      shows: A,
      now: B,
    });
  });

  it("is stale for a company this tab doesn't know: joined since, or no longer theirs", () => {
    expect(tabState({ shell: "a", page: "a", current: "c", ...both })).toEqual({
      kind: "stale",
      key: "a>c",
      shows: A,
      now: null,
    });
  });

  it("reads the readable cookie only, and only a company id", () => {
    expect(readOpenCompany(`x=1; mo_org_open=${IDS.b}; y=2`)).toBe(IDS.b);
    expect(readOpenCompany(`mo_org=${IDS.b}; other_mo_org_open=${IDS.c}`)).toBeNull();
    for (const bad of ["%", "%E0%A4%A", "b", `${IDS.b}x`, ""]) {
      expect(readOpenCompany(`mo_org_open=${bad}`)).toBeNull();
    }
  });

  it("counts whatever could save here, never a read or another site", () => {
    const here = "https://ops.example.com";
    expect(mightSave("POST", "/app/costs", here)).toBe(true);
    expect(mightSave("post", `${here}/app/export`, here)).toBe(true);
    expect(mightSave("GET", "/app/today", here)).toBe(false);
    expect(mightSave("POST", "https://files.example.net/upload", here)).toBe(false);
  });

  it("covers every page: each /app page goes through RouteGate, which marks its company", () => {
    const pages = readdirSync("src/app/app", { recursive: true, encoding: "utf8" }).filter(
      (f) => path.basename(f) === "page.tsx",
    );
    expect(pages.length).toBeGreaterThan(50);
    const missing = pages.filter(
      (f) => !readFileSync(path.join("src/app/app", f), "utf8").includes("<RouteGate"),
    );
    expect(missing).toEqual([]);
  });

  it("sets and removes the two cookies only together", () => {
    const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((f) =>
      /\.tsx?$/.test(f),
    );
    const users = files.filter((f) =>
      /\((ACTIVE_ORG_COOKIE|OPEN_COMPANY_COOKIE)[,)]/.test(
        readFileSync(path.join("src", f), "utf8"),
      ),
    );
    expect(users.sort()).toEqual([
      // Keeps the readable copy equal to the choice (twinToSet); it never changes the choice.
      "proxy.ts",
      "server/identity/company-choice.ts",
      "server/identity/session.ts",
    ]);
  });
});

describe("the readable copy", () => {
  it("always becomes what the choice says, and only ever a company id", () => {
    expect(twinToSet(IDS.a, undefined)).toBe(IDS.a);
    expect(twinToSet(IDS.a, IDS.b)).toBe(IDS.a);
    expect(twinToSet(IDS.a, "%")).toBe(IDS.a);
    expect(twinToSet(IDS.a, IDS.a)).toBeUndefined();
    expect(twinToSet(undefined, undefined)).toBeUndefined();
    expect(twinToSet(undefined, IDS.a)).toBeNull();
    expect(twinToSet("not-an-id; Path=/", undefined)).toBeUndefined();
  });
});

describe("the page's company, as sent with a save", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const open = (id: string | null) =>
    vi.stubGlobal("document", { cookie: id ? `mo_org_open=${id}` : "" });
  const companies = [
    { id: IDS.a, name: "Alpha Guards" },
    { id: IDS.b, name: "Beta Clean" },
  ];

  it("is the page's, whatever the browser is in, and none while leaving", async () => {
    open(IDS.b);
    companyTab.mark("shell", IDS.a, companies);
    companyTab.mark("page", IDS.a);
    expect(companyTab.madeFor()).toBe(IDS.a);
    expect(companyTab.state().kind).toBe("stale");
    await companyTab.leave(async () => {
      expect(companyTab.madeFor()).toBe("none");
      expect(companyTab.state().kind).toBe("same");
      open(null);
    });
    // Signed out: the page is on its way out.
    expect(companyTab.madeFor()).toBe("none");
    companyTab.mark("page", IDS.a);
  });

  it("counts again when a switch or a sign-out failed", async () => {
    open(IDS.b);
    await expect(
      companyTab.leave(async () => {
        throw new Error("offline");
      }),
    ).rejects.toThrow("offline");
    // Another tab chose C meanwhile: that doesn't keep this page out for good.
    open(IDS.c);
    vi.advanceTimersByTime(LEFT_WITHIN_MS);
    expect(companyTab.madeFor()).toBe(IDS.a);
    expect(companyTab.state().kind).toBe("stale");
  });

  it("follows two quick switches: only the last choice counts", () => {
    open(IDS.b);
    expect(companyTab.state().kind).toBe("stale");
    open(IDS.a);
    expect(companyTab.state().kind).toBe("same");
    open(IDS.c);
    expect(companyTab.state()).toMatchObject({ kind: "stale", now: null });
  });
});

it("doesn't take chat's background reads for a save being stopped", () => {
  const at = "https://ops.example.com";
  expect(answersForItself("/app/chat/api/list", at)).toBe(true);
  expect(answersForItself("/app/chat", at)).toBe(false);
  expect(answersForItself("/app/settings/company", at)).toBe(false);
});
