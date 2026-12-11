/**
 * Slice 8.8, the Phase 8 owner follow-ups (owner, 11 Dec 2026): the pure parts.
 * - Budget approval: `linesInForce` counts only approved versions; the read's parser; the decide
 *   form's schema; Lira never approves (registry `agent: false`).
 * - Notices: the facts parser (5 people at most, ids only), the subjects and the email (names and
 *   project and KPI names only, no amounts).
 * - Lira's scope change request card: prepare builds the whole statement from the scope in force,
 *   refuses amounts, unknown lines, no scope yet, no change; preview and pin.
 */
import { describe, expect, it } from "vitest";

import { linesInForce, type BudgetLineVersion } from "@/lib/project-budget";
import { CAPABILITIES } from "@/server/capabilities/registry";
import { renderEmail } from "@/server/email/render";
import { ProjectNoticeEmail, projectNoticeSubject } from "@/server/email/templates/project-notice";
import { LIRA_CARDS } from "@/server/lira/cards";
import {
  decideBudgetLineSchema,
  decideBudgetLineSpec,
  toProjectBudget,
} from "@/server/projects/budget";
import {
  SCOPE_CHANGE_NO_AMOUNTS,
  prepareScopeChange,
  scopeChangePin,
  scopeChangePreviewOf,
} from "@/server/projects/lira-scope-change";
import { safeName, toNoticeFacts } from "@/server/projects/notices";
import { raiseScopeChangeSchema } from "@/server/projects/scope";

import { AJAH, IKOYI, LEKKI, SCOPE_DEPS, scopeHistory } from "../lira/projects-fixture";

const ctx = { supabase: null as never, organisationId: "00000000-0000-4000-8000-0000000000aa" };
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const version = (
  lineId: string,
  v: number,
  amount: bigint,
  extra: Partial<BudgetLineVersion> = {},
): BudgetLineVersion => ({
  id: `${lineId}-${v}`,
  lineId,
  version: v,
  category: "labour",
  costCategoryId: null,
  phaseId: null,
  description: "Fitters",
  amountKobo: amount,
  removed: false,
  ...extra,
});

describe("budget approval", () => {
  it("keeps the last approved version in force while a newer one waits", () => {
    const lines = linesInForce([
      version("a", 1, 100n),
      version("a", 2, 200n, { approved: false }),
      version("b", 1, 50n, { approved: false }),
      version("c", 1, 70n),
      version("c", 2, 70n, { removed: true }),
      version("d", 1, 10n),
      version("d", 2, 10n, { removed: true, approved: false }),
    ]);
    expect(lines.map((l) => [l.lineId, l.amountKobo])).toEqual([
      ["a", 100n],
      ["d", 10n],
    ]);
  });

  it("parses the waiting versions, the labour view and each decision", () => {
    const view = toProjectBudget({
      as_of: "2026-10-01",
      lines: [
        {
          id: uuid(1),
          line_id: uuid(1),
          version: 1,
          category: "labour",
          description: "Fitters",
          amount_kobo: "100",
          approved_by_name: "Ada",
          before_approvals: false,
        },
      ],
      waiting: [
        {
          id: uuid(2),
          line_id: uuid(1),
          version: 2,
          category: "labour",
          description: "Fitters",
          amount_kobo: "200",
          removed: false,
          entered_by_you: true,
          you_approve: false,
          someone_else_approves: false,
        },
      ],
      history: [{ id: uuid(3), version: 1, decision: "rejected", decision_reason: "Too much" }],
      labour_view: "total",
      labour_reason: "dominant",
      labour_partial: false,
      actual: { labour_kobo: null },
      totals: { budget_kobo: "100" },
      you_approve: true,
    });
    expect(view.lines[0]).toMatchObject({ approvedByName: "Ada", beforeApprovals: false });
    expect(view.waiting[0]).toMatchObject({
      version: 2,
      amountKobo: 200n,
      enteredByYou: true,
      someoneElseApproves: false,
    });
    expect(view.history[0]).toMatchObject({ decision: "rejected", decisionReason: "Too much" });
    expect(view.labourView).toBe("total");
    expect(view.labourReason).toBe("dominant");
    expect(view.actual.labourKobo).toBeNull();
    expect(view.youApprove).toBe(true);
    // Anything unknown fails closed.
    const odd = toProjectBudget({ labour_view: "everything", labour_reason: "because" });
    expect(odd.labourView).toBe("none");
    expect(odd.labourReason).toBeNull();
    expect(odd.waiting).toEqual([]);
  });

  it("needs a reason to reject", () => {
    const base = { projectId: uuid(1), versionId: uuid(2) };
    expect(decideBudgetLineSchema.safeParse({ ...base, decision: "approved" }).success).toBe(true);
    expect(decideBudgetLineSchema.safeParse({ ...base, decision: "rejected" }).success).toBe(false);
    expect(
      decideBudgetLineSchema.safeParse({ ...base, decision: "rejected", reason: "Too high" })
        .success,
    ).toBe(true);
    expect(decideBudgetLineSchema.safeParse({ ...base, decision: "withdrawn" }).success).toBe(
      false,
    );
  });

  it("is never Lira's: the approval is agent false, the second approver's", () => {
    const decide = CAPABILITIES.find((c) => c.name === "projects.decide_budget_line");
    expect(decide?.agent).toBe(false);
    expect(decideBudgetLineSpec.roles).toEqual([
      "owner",
      "super_admin",
      "finance",
      "ops_manager",
      "projects",
    ]);
    expect(decide?.roles).not.toContain("admin");
    expect(LIRA_CARDS["projects.decide_budget_line"]).toBeUndefined();
    expect(CAPABILITIES.find((c) => c.name === "projects.decide_scope_change")?.agent).toBe(false);
  });
});

describe("notices", () => {
  it("parses the facts: ids only, at most 5 people, nothing to send without a project", () => {
    const facts = toNoticeFacts({
      project_id: uuid(10),
      project_name: "Lekki Fit-out",
      kpi_name: "Snags closed",
      actor_name: "Tunde",
      recipients: [uuid(1), uuid(1), "not-an-id", uuid(2), uuid(3), uuid(4), uuid(5), uuid(6)],
    })!;
    expect(facts.recipients).toEqual([uuid(1), uuid(2), uuid(3), uuid(4)]);
    expect(facts.kpiName).toBe("Snags closed");
    expect(toNoticeFacts(null)).toBeNull();
    expect(toNoticeFacts({ project_id: "x" })).toBeNull();
  });

  it("leaves out a project or KPI name holding an amount or a long number (review L2)", () => {
    expect(safeName("Lekki Fit-out")).toBe("Lekki Fit-out");
    expect(safeName("Spend under ₦2,000,000")).toBeNull();
    expect(safeName("Budget 2.5 million")).toBeNull();
    expect(safeName("Call 0803 123 4567")).toBeNull();
    expect(safeName(null)).toBeNull();
    // The subject never names the KPI.
    expect(projectNoticeSubject("kpi_red", "Lekki")).not.toMatch(/Snags/);
  });

  it("names the project, the KPI and the person only, with no amounts", async () => {
    expect(projectNoticeSubject("scope_raised", "Lekki")).toBe("Scope change to decide: Lekki");
    expect(projectNoticeSubject("scope_approved", "Lekki")).toBe("Scope change approved: Lekki");
    expect(projectNoticeSubject("scope_rejected", "Lekki")).toBe("Scope change rejected: Lekki");
    expect(projectNoticeSubject("kpi_red", "Lekki")).toBe("KPI off track: Lekki");
    for (const kind of ["scope_raised", "scope_approved", "scope_rejected", "kpi_red"] as const) {
      const { text } = await renderEmail(
        <ProjectNoticeEmail
          kind={kind}
          organisationName="Coastline Security"
          project="Lekki Fit-out"
          kpi="Snags closed"
          actorName="Tunde Bakare"
          projectUrl="https://app.example.test/app/projects/x"
          appUrl="https://app.example.test"
        />,
      );
      expect(text).toContain("Lekki Fit-out");
      expect(text).toContain("Tunde Bakare");
      expect(text).not.toMatch(/₦|NGN|naira/i);
      if (kind === "kpi_red") expect(text).toContain("Snags closed on Lekki Fit-out is off track");
    }
  });
});

describe("Lira's scope change request card", () => {
  const prepare = (raw: Record<string, unknown>) => prepareScopeChange(ctx, raw, SCOPE_DEPS);
  const ask = {
    project: "Lekki Fit-out",
    summary: "Add the server room fit-out",
    reason: "The client asked for it",
    impact: "About one more week for the fit-out crew",
  };

  it("builds the whole statement from the scope in force, as the screen's form", async () => {
    const out = await prepare({ ...ask, add: [{ part: "in scope", text: "Server room fit-out" }] });
    expect(out).toEqual({
      projectId: LEKKI,
      baseVersionId: scopeHistory(LEKKI)!.versions[0]!.id,
      summary: ask.summary,
      reason: ask.reason,
      impact: ask.impact,
      deliverables: "Open-plan office fitted out\nTwo meeting rooms",
      inScope: "Partitions, ceilings and lighting\nServer room fit-out",
      outOfScope: "Furniture",
      acceptanceCriteria: "Snag list closed and signed by the client",
    });
    expect(raiseScopeChangeSchema.safeParse(out).success).toBe(true);

    const moved = await prepare({
      ...ask,
      summary: "Furniture comes into scope",
      add: [{ part: "in scope", text: "Furniture" }],
      remove: [{ part: "out of scope", text: "furniture" }],
    });
    expect(moved).toMatchObject({ inScope: "Partitions, ceilings and lighting\nFurniture" });
    expect(moved).not.toHaveProperty("outOfScope");
  });

  it("refuses amounts, unknown lines and parts, no change, and a project with no scope", async () => {
    expect(
      await prepare({ ...ask, add: [{ part: "in scope", text: "A ₦2,000,000 generator" }] }),
    ).toBe(SCOPE_CHANGE_NO_AMOUNTS);
    expect(
      await prepare({
        ...ask,
        impact: "About 2.5 million more",
        add: [{ part: "in scope", text: "Generator" }],
      }),
    ).toBe(SCOPE_CHANGE_NO_AMOUNTS);
    expect(await prepare({ ...ask, remove: [{ part: "in scope", text: "Roof" }] })).toMatch(
      /isn't in In scope now/,
    );
    expect(await prepare({ ...ask, add: [{ part: "budget", text: "Roof" }] })).toMatch(
      /isn't a part of a scope/,
    );
    expect(await prepare({ ...ask, add: [{ part: "out of scope", text: "Furniture" }] })).toMatch(
      /already in Out of scope/,
    );
    expect(await prepare(ask)).toMatch(/Say which lines/);
    expect(
      await prepare({
        ...ask,
        remove: [
          { part: "deliverables", text: "Open-plan office fitted out" },
          { part: "deliverables", text: "Two meeting rooms" },
        ],
      }),
    ).toBe("The scope needs at least one deliverable.");
    expect(
      await prepare({
        ...ask,
        project: "Ikoyi CCTV upgrade",
        add: [{ part: "deliverable", text: "Cameras" }],
      }),
    ).toMatch(/has no scope statement yet/);
    expect(
      await prepare({
        ...ask,
        project: "Ajah Guard House",
        add: [{ part: "deliverable", text: "Gate" }],
      }),
    ).toMatch(/cancelled/);
    expect(await prepare({ ...ask, projectId: LEKKI })).toMatch(/can't set "projectId"/);
    expect(await prepare({ ...ask, add: [{ part: "in scope", text: "x", cost: 1 }] })).toMatch(
      /can't set "cost"/,
    );
    void IKOYI;
    void AJAH;
  });

  it("previews the parts that change and who decides, and pins the version in force", async () => {
    const out = await prepare({ ...ask, add: [{ part: "in scope", text: "Server room fit-out" }] });
    if (typeof out === "string") throw new Error(out);
    const data = raiseScopeChangeSchema.parse(out);
    const preview = await scopeChangePreviewOf(ctx, data, SCOPE_DEPS);
    expect(preview.summary).toBe(
      "Raises a scope change request on Lekki Fit-out against version 1. Nothing changes until a different person approves it on the project page.",
    );
    expect(preview.changes.map((c) => c.label)).toEqual([
      "Project",
      "Scope in force",
      "What changes",
      "Why",
      "Impact",
      "In scope",
      "Who decides",
    ]);
    expect(preview.changes[5]).toEqual({
      label: "In scope",
      before: "Partitions, ceilings and lighting",
      after: "Partitions, ceilings and lighting; Server room fit-out",
    });
    const pin = await scopeChangePin(ctx, { projectId: LEKKI }, SCOPE_DEPS);
    expect(pin).toMatch(/^[0-9a-f]{64}$/);
    const moved = await scopeChangePin(
      ctx,
      { projectId: LEKKI },
      {
        ...SCOPE_DEPS,
        scope: async () => ({ versions: [], changes: [], youDecide: true }),
      },
    );
    expect(moved).not.toBe(pin);
    await expect(
      scopeChangePreviewOf(ctx, { ...data, baseVersionId: uuid(99) }, SCOPE_DEPS),
    ).rejects.toThrow(/scope changed since/);
  });

  it("is a card for the project runners and the Projects pack; the decision stays on screen", () => {
    const raise = CAPABILITIES.find((c) => c.name === "projects.raise_scope_change");
    expect(raise?.agent).toBe(true);
    expect(raise?.packs).toEqual(["projects"]);
    const card = LIRA_CARDS["projects.raise_scope_change"]!;
    expect(Object.keys(card.fields).sort()).toEqual(
      ["add", "client", "impact", "project", "reason", "remove", "summary"].sort(),
    );
    expect(Object.entries(card.fields).filter(([, l]) => l !== null)).toEqual([
      ["client", "Client"],
    ]);
    for (const key of ["decision", "approve", "projectId", "baseVersionId", "budget", "amount"]) {
      expect(card.refuse?.[key], key).toBeTruthy();
    }
    expect(card.toolDescription).toMatch(/never the person and never Lira/);
  });
});
