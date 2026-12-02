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
