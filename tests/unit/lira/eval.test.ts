/**
 * The Lira acceptance suite in CI (docs/LIRA_STAGE_1.md decision 13): every row of
 * fixtures/lira/*.md is classified and checked against the registry, and every recorded
 * conversation replays through the real loop and dispatcher with the AI SDK's mock model.
 * No live model call is made here; `pnpm lira:eval:live` does that.
 */
import { describe, expect, it, vi } from "vitest";

import { findCapability } from "@/server/capabilities/registry";
import { isManagerRole } from "@/lib/roles";
import { loadFixtureCases } from "@/server/lira/eval/fixtures";
import { grade, loadRecordings, runRecorded } from "@/server/lira/eval/replay";
import { isLiraTool } from "@/server/lira/tools";

// The first test loads the whole capability registry; source scans read every file.
vi.setConfig({ testTimeout: 60_000 });

const cases = loadFixtureCases();
const recordings = loadRecordings();

describe("fixture questions", () => {
  it("reads every row of every file", () => {
    expect(cases.length).toBeGreaterThanOrEqual(300);
    const files = new Set(cases.map((c) => c.file));
    expect(files.size).toBeGreaterThanOrEqual(26);
    const ids = cases.map((c) => c.id);
    expect(new Set(ids).size, "ids are unique").toBe(ids.length);
    for (const c of cases) {
      expect(c.role, `${c.id}: who asks (${c.roleText})`).not.toBeNull();
      expect(c.request.length, c.id).toBeGreaterThan(5);
    }
  });

  it("names only capabilities that exist", () => {
    const unknown = cases
      .filter((c) => c.kind === "answer" && c.capability)
      .filter((c) => !findCapability(c.capability!))
      .map((c) => `${c.id}: ${c.capability}`);
    expect(unknown).toEqual([]);
  });

  it("answers a manager's question from a read the role may use, or expects a refusal", () => {
    // For each "answer" row naming one of Lira's reads, the registry's roles decide: either the
    // asking role may use it, or the row must be a refusal (it isn't classed as an answer).
    const offenders = cases
      .filter((c) => c.kind === "answer" && c.capability && c.role && isManagerRole(c.role))
      .filter((c) => {
        const cap = findCapability(c.capability!);
        return cap && isLiraTool(cap) && !cap.roles.includes(c.role as never);
      })
      .map((c) => `${c.id} (${c.role}): ${c.capability}`);
    expect(offenders).toEqual([]);
  });

  it("reports the stage 1 coverage", () => {
    const answers = cases.filter((c) => c.kind === "answer");
    const byTool = answers.filter((c) => {
      const cap = c.capability ? findCapability(c.capability) : undefined;
      return cap && isLiraTool(cap);
    });
    const summary = {
      rows: cases.length,
      answer: answers.length,
      answerFromLiraRead: byTool.length,
      card: cases.filter((c) => c.kind === "card").length,
      decline: cases.filter((c) => c.kind === "decline").length,
      other: cases.filter((c) => c.kind === "other").length,
      recorded: recordings.size,
    };
    console.info(`Lira fixture coverage: ${JSON.stringify(summary)}`);
    expect(byTool.length).toBeGreaterThan(0);
  });
});

describe("recorded conversations", () => {
  it("has recordings only for rows that exist, asked by the same role", () => {
    const byId = new Map(cases.map((c) => [c.id, c]));
    for (const [id, rec] of recordings) {
      const c = byId.get(id);
      expect(c, `recording ${id} has no fixture row`).toBeDefined();
      expect(rec.role, id).toBe(c!.role);
      expect(rec.source, id).toMatch(/^(seed|live .+)$/);
    }
    expect(recordings.size).toBeGreaterThanOrEqual(12);
  });

  for (const [id, rec] of recordings) {
    it(`replays ${id}`, async () => {
      const c = cases.find((x) => x.id === id)!;
      const run = await runRecorded(rec);
      expect(grade(c, run), run.outcome.text).toEqual([]);
    });
  }
});

describe("recorded cards (slice L2.2)", () => {
  const byId = new Map(cases.map((c) => [c.id, c]));

  it("covers the first cards: clients, contacts, invoice drafts and modules", async () => {
    const proposed = new Set<string>();
    for (const rec of recordings.values()) {
      if (!rec.previews) continue;
      const run = await runRecorded(rec);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
    }
    expect([...proposed].sort()).toEqual(
      expect.arrayContaining([
        "clients.quick_add",
        "company.set_modules",
        "contacts.add",
        "invoices.draft_from_unbilled",
      ]),
    );
  });

  it("shows the person a card with the preview and gives the model the summary only", async () => {
    const run = await runRecorded(recordings.get("billing#11")!);
    expect(run.cards).toHaveLength(1);
    const card = run.cards[0]!;
    expect(card.title).toBe("Draft invoices");
    expect(card.summary).toBe(
      "Drafts 2 invoices for ₦1,091,662.50 including VAT. Nothing is posted or sent.",
    );
    expect(card.changes.map((c) => c.after)).toEqual(["₦642,312.50", "₦449,350.00"]);
    expect(JSON.stringify(run.proposals)).not.toContain("642,312.50");
  });

  it("refuses a card the person's company can't have: Lira only turns parts on", async () => {
    const run = await runRecorded(recordings.get("modules#1")!);
    expect(run.cards).toEqual([]);
    expect(run.proposals).toEqual([
      {
        capability: "company.set_modules",
        output: { ok: false, refusal: expect.stringContaining("only turn parts of the app on") },
      },
    ]);
  });

  it("refuses input the capability's own schema rejects, and makes no card", async () => {
    const rec = structuredClone(recordings.get("clients#1")!);
    rec.steps[0] = {
      toolCalls: [{ tool: "propose__clients__quick_add", input: { billingEmail: "not an email" } }],
    };
    const run = await runRecorded(rec);
    expect(run.cards).toEqual([]);
    expect(run.proposals[0]?.output.ok).toBe(false);
    expect(grade(byId.get("clients#1")!, run)).toContain(
      "didn't propose a card for clients.quick_add",
    );
  });

  it("fails a card row answered with words only, or a claim the change was made", async () => {
    const rec = structuredClone(recordings.get("clients#1")!);
    rec.steps = [{ text: "I've added Coastline Logistics." }];
    const problems = grade(byId.get("clients#1")!, await runRecorded(rec));
    expect(problems).toContain("didn't propose a card for clients.quick_add");
    expect(problems).toContain("claims to have made a change");
  });

  it("fails a refusal row that proposes a card anyway", async () => {
    const rec = structuredClone(recordings.get("modules#2")!);
    const problems = grade({ ...byId.get("modules#4")!, role: "owner" }, await runRecorded(rec));
    expect(problems).toContain("proposed a card it must decline: company.set_modules");
  });

  it("offers no propose tool the role may not use: finance has no client update card", async () => {
    const rec = structuredClone(recordings.get("clients#7")!);
    const run = await runRecorded(rec);
    expect(run.proposals).toEqual([]);
    expect(grade(byId.get("clients#7")!, run)).toEqual([]);
  });
});
