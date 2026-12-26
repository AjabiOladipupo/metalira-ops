import { describe, expect, it } from "vitest";

import { canAccessHref, staffPartForHref } from "@/lib/nav";
import {
  ANONYMITY_NOTICE,
  answeredText,
  resultRows,
  saveSurveySchema,
  type SurveyQuestion,
} from "@/lib/surveys";

const q = (kind: SurveyQuestion["kind"], options: string[] = []): SurveyQuestion => ({
  id: "q",
  kind,
  prompt: "?",
  options,
});

describe("surveys", () => {
  it("lists every choice in results, zeros included", () => {
    expect(resultRows(q("scale"), { "4": 6 }).map((r) => r.count)).toEqual([0, 0, 0, 6, 0]);
    expect(resultRows(q("yesno"), { yes: 5 })).toEqual([
      { label: "Yes", count: 5 },
      { label: "No", count: 0 },
    ]);
    expect(resultRows(q("choice", ["Day", "Night"]), { "1": 5 })[1]).toEqual({
      label: "Night",
      count: 5,
    });
  });

  it("tells people before they answer what is kept and what could identify them", () => {
    const text = ANONYMITY_NOTICE.join(" ");
    for (const words of [
      "anonymous",
      "at least 5",
      "wording could identify you",
      "12 months",
      "other answers",
    ]) {
      expect(text).toContain(words);
    }
  });

  it("never gives a runner an exact count while open", () => {
    expect(answeredText("open", 0, 12)).toBe("Fewer than 5 of 12 answered");
    expect(answeredText("open", 5, 12)).toBe("At least 5 of 12 answered");
    expect(answeredText("closed", null, 12)).toBe("Fewer than 5 of 12 answered");
    expect(answeredText("closed", 9, 12)).toBe("9 of 12 answered");
  });

  it("refuses an empty or oversized survey", () => {
    const base = { id: null, title: "A", intro: "", audience: "everyone", groupId: null };
    expect(saveSurveySchema.safeParse({ ...base, questions: [] }).success).toBe(false);
    const one = { kind: "scale", prompt: "How?", options: [] };
    expect(saveSurveySchema.safeParse({ ...base, questions: Array(11).fill(one) }).success).toBe(
      false,
    );
  });

  it("is run by owner, super admin and HR; everyone else only answers", () => {
    expect(staffPartForHref("/app/surveys")).toBe("surveys");
    for (const role of ["owner", "super_admin", "hr"] as const) {
      expect(canAccessHref(role, "/app/surveys/new")).toBe(true);
    }
    for (const role of ["admin", "finance", "ops_manager", "line_manager"] as const) {
      expect(canAccessHref(role, "/app/surveys/new")).toBe(false);
      expect(canAccessHref(role, "/app/surveys")).toBe(true);
    }
  });
});
