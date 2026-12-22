import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { mightSave, readOpenCompany, tabState, twinToSet } from "@/lib/company-tab";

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
      shows: A,
      now: B,
    });
  });

  it("ignores a choice the person can't open: the server doesn't use it either", () => {
    expect(tabState({ shell: "a", page: "a", current: "gone", ...both }).kind).toBe("same");
  });

  it("reads the readable cookie only", () => {
    expect(readOpenCompany("x=1; mo_org_open=b; y=2")).toBe("b");
    expect(readOpenCompany("mo_org=b; other_mo_org_open=c")).toBeNull();
  });

  it("holds whatever could save here, never a read or another site", () => {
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
      // Adds a missing readable copy once (twinToSet); it never changes the choice itself.
      "proxy.ts",
      "server/identity/company-choice.ts",
      "server/identity/session.ts",
    ]);
  });
});

describe("the readable copy for a choice made before 13.14", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  it("is set once, and only from a company id", () => {
    expect(twinToSet(A, undefined)).toBe(A);
    expect(twinToSet(A, A)).toBeNull();
    // Never put right here: the page says the two differ, and the person chooses.
    expect(twinToSet(A, B)).toBeNull();
    expect(twinToSet(undefined, undefined)).toBeNull();
    expect(twinToSet("not-an-id; Path=/", undefined)).toBeNull();
  });
});
