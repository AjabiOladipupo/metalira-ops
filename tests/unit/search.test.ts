import { describe, expect, it } from "vitest";

import { accessFromRole } from "@/lib/access";
import { ALL_MODULES_ON } from "@/lib/modules";
import { canAccessHref } from "@/lib/nav";
import { matchesWords, searchText, searchWords, SEARCH_MAX_LENGTH } from "@/lib/search";
import { MANAGER_ROLES } from "@/lib/roles";

describe("search words", () => {
  it("tidies what was typed", () => {
    expect(searchText("  Musa   Ade ")).toBe("Musa Ade");
    expect(searchText(["a", "b"])).toBe("a");
    expect(searchText("\u0000Mu\u0007sa\u0000")).toBe("Musa");
    expect(searchText(undefined)).toBe("");
    expect(searchText("x".repeat(200))).toHaveLength(SEARCH_MAX_LENGTH);
  });

  it("needs two characters and drops pattern and filter characters", () => {
    expect(searchWords("a")).toEqual([]);
    expect(searchWords("%%")).toEqual([]);
    expect(searchWords('mu%sa*"')).toEqual(["mu", "sa"]);
    expect(searchWords("a b c d e f g")).toHaveLength(5);
  });

  it("matches every word against the name and staff ID only", () => {
    const person = { firstName: "Musa", lastName: "Bello", staffId: "MTL-0042" };
    expect(matchesWords(person, searchWords("bello mu"))).toBe(true);
    expect(matchesWords(person, searchWords("0042"))).toBe(true);
    expect(matchesWords(person, searchWords("musa ade"))).toBe(false);
    expect(matchesWords(person, [])).toBe(false);
  });

  it("opens the results page to every manager role", () => {
    for (const role of MANAGER_ROLES.filter((r) => r !== "custom")) {
      expect(canAccessHref(accessFromRole(role), "/app/search", ALL_MODULES_ON)).toBe(true);
    }
    expect(canAccessHref(accessFromRole("worker"), "/app/search")).toBe(false);
  });
});
