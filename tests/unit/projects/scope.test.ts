import { describe, expect, it } from "vitest";

import {
  SCOPE_AMOUNT_MESSAGE,
  changedScopeParts,
  normaliseScopeText,
  sameScope,
  scopeTextProblem,
} from "@/lib/project-scope";
import {
  decideScopeChangeSchema,
  raiseScopeChangeSchema,
  setProjectScopeSchema,
  toScopeHistory,
} from "@/server/projects/scope";

import { ALLOWED_CASES, AMOUNT_CASES, NUMBER_CASES } from "./scope-text-cases";

/** Slice 8.2: scope text, the specs' schemas and the history parser (docs/PHASE_8.md). */

const PROJECT = "7b0f1f8e-6a43-4a4e-9e83-2a7a3c0f1d11";
const VERSION = "0e7c1d3a-1b2c-4d5e-8f90-a1b2c3d4e5f6";

describe("normaliseScopeText", () => {
  it("keeps line breaks, at most one blank line, and one space between words", () => {
    expect(normaliseScopeText("  Fence\r\n\r\n\r\n\tGate   and  posts \n")).toBe(
      "Fence\n\nGate and posts",
    );
    expect(normaliseScopeText(" \n \n")).toBe("");
  });
});

describe("scopeTextProblem", () => {
  it("refuses amounts, web addresses, personal numbers and markup", () => {
    for (const text of ["₦2,000,000 for design", "NGN 50k", "500 naira", "20 kobo", "$300"]) {
      expect(scopeTextProblem(text)).toBe(SCOPE_AMOUNT_MESSAGE);
    }
    expect(scopeTextProblem("See www.example.com")).toBe("Leave out web addresses");
    expect(scopeTextProblem("Call 08031234567")).toMatch(/personal numbers/);
    expect(scopeTextProblem("<b>bold</b>")).toBe("Remove the special characters");
    expect(scopeTextProblem("3 gates\n2 fences by 15 January")).toBeNull();
    // Words that only contain the letters stay fine.
    expect(scopeTextProblem("Kobokobo street sign, Nairaland forum link text")).toBeNull();
  });

  it("review L1 and L2: the shared cases, as the database decides them", () => {
    for (const text of AMOUNT_CASES)
      expect(scopeTextProblem(text), text).toBe(SCOPE_AMOUNT_MESSAGE);
    for (const text of NUMBER_CASES)
      expect(scopeTextProblem(text), text).toMatch(/personal numbers/);
    for (const text of ALLOWED_CASES) expect(scopeTextProblem(text), text).toBeNull();
  });

  it("normalises with NFKC before checking and saving", () => {
    expect(normaliseScopeText("Ｆｅｎｃｅ\u00a0and gate")).toBe("Fence and gate");
  });
});

describe("comparing statements", () => {
  const a = { deliverables: "Fence", inScope: null, outOfScope: "Gate", acceptanceCriteria: null };
  it("lists the parts that differ", () => {
    expect(sameScope(a, { ...a })).toBe(true);
    expect(changedScopeParts(a, { ...a, inScope: "Posts", outOfScope: null })).toEqual([
      "inScope",
      "outOfScope",
    ]);
  });
});

describe("the schemas", () => {
  it("normalises the first statement and leaves blank parts out", () => {
    const parsed = setProjectScopeSchema.parse({
      projectId: PROJECT,
      deliverables: " Fence \r\n Gate ",
      inScope: "  ",
      outOfScope: "",
    });
    expect(parsed).toEqual({
      projectId: PROJECT,
      deliverables: "Fence\nGate",
      inScope: null,
      outOfScope: null,
      acceptanceCriteria: null,
    });
    expect(setProjectScopeSchema.safeParse({ projectId: PROJECT, deliverables: " " }).success).toBe(
      false,
    );
  });

  it("needs what, why and impact on a request, with no amounts", () => {
    const base = {
      projectId: PROJECT,
      baseVersionId: VERSION,
      summary: "Add a gate",
      reason: "Client asked",
      impact: "Two more days",
      deliverables: "Fence\nGate",
    };
    expect(raiseScopeChangeSchema.safeParse(base).success).toBe(true);
    expect(raiseScopeChangeSchema.safeParse({ ...base, impact: "" }).success).toBe(false);
    const priced = raiseScopeChangeSchema.safeParse({ ...base, impact: "₦40,000 more" });
    expect(priced.success).toBe(false);
    expect(priced.error?.issues[0]?.message).toBe(SCOPE_AMOUNT_MESSAGE);
  });

  it("needs a reason to reject, not to approve or withdraw", () => {
    const base = { projectId: PROJECT, changeId: VERSION };
    expect(decideScopeChangeSchema.safeParse({ ...base, decision: "rejected" }).success).toBe(
      false,
    );
    expect(
      decideScopeChangeSchema.safeParse({ ...base, decision: "rejected", reason: "Out of budget" })
        .success,
    ).toBe(true);
    expect(
      decideScopeChangeSchema.parse({ ...base, decision: "approved", reason: "" }).reason,
    ).toBe(null);
    expect(decideScopeChangeSchema.safeParse({ ...base, decision: "withdrawn" }).success).toBe(
      true,
    );
    expect(decideScopeChangeSchema.safeParse({ ...base, decision: "edited" }).success).toBe(false);
  });
});

describe("toScopeHistory", () => {
  it("parses the read, waiting requests with no decision", () => {
    const history = toScopeHistory({
      versions: [
        {
          id: VERSION,
          version: 1,
          deliverables: "Fence",
          in_scope: null,
          out_of_scope: null,
          acceptance_criteria: "Owner signs off",
          change_id: null,
          created_at: "2026-12-11T09:00:00Z",
          created_by_name: "Ada",
        },
      ],
      changes: [
        {
          id: PROJECT,
          base_version: 1,
          summary: "Add a gate",
          reason: "Client asked",
          impact: "Two days",
          deliverables: "Fence\nGate",
          in_scope: null,
          out_of_scope: null,
          acceptance_criteria: "Owner signs off",
          raised_at: "2026-12-11T10:00:00Z",
          raised_by_name: "Bola",
          raised_by_you: true,
          you_decide: false,
          decision: null,
          decision_reason: null,
          decided_at: null,
          decided_by_name: null,
          new_version: null,
        },
      ],
      you_decide: false,
    });
    expect(history.versions[0]).toMatchObject({
      version: 1,
      acceptanceCriteria: "Owner signs off",
    });
    expect(history.changes[0]).toMatchObject({
      decision: null,
      raisedByYou: true,
      baseVersion: 1,
      deliverables: "Fence\nGate",
    });
    expect(history.youDecide).toBe(false);
    expect(toScopeHistory(null)).toEqual({ versions: [], changes: [], youDecide: false });
  });
});
