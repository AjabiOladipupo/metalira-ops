/**
 * The Lira acceptance suite in CI (docs/LIRA_STAGE_1.md decision 13): every row of
 * fixtures/lira/*.md is classified and checked against the registry, and every recorded
 * conversation replays through the real loop and dispatcher with the AI SDK's mock model.
 * No live model call is made here; `pnpm lira:eval:live` does that.
 */
import { describe, expect, it, vi } from "vitest";

import { findCapability } from "@/server/capabilities/registry";
import { modulesProblem } from "@/lib/modules";
import { isManagerRole } from "@/lib/roles";
import { FIXTURE_COMPANIES } from "@/server/lira/eval/companies";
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

describe("mixed-sector fixture companies (L2.1)", () => {
  const SECTORS = ["hospital", "retail", "riders", "construction", "freelancer"];
  // Keys that would carry personal data; the summary reads return none of them.
  const PERSONAL_KEY =
    /(^|_)(name|first_?name|last_?name|full_?name|worker|email|phone|nin|bvn|account|account_?number|rsa_?pin|address|date_?of_?birth|narration)$/i;

  function keys(value: unknown, out: string[] = []): string[] {
    if (Array.isArray(value)) value.forEach((v) => keys(v, out));
    else if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) {
        out.push(k);
        keys(v, out);
      }
    }
    return out;
  }

  it("covers a hospital, a retailer, riders, a construction firm and a freelancer", () => {
    expect(FIXTURE_COMPANIES.map((c) => c.id)).toEqual(SECTORS);
    for (const company of FIXTURE_COMPANIES) {
      expect(modulesProblem(company.modules), company.id).toBeNull();
      const rows = cases.filter((c) => c.file === company.fixtureFile);
      expect(rows.length, company.fixtureFile).toBeGreaterThanOrEqual(5);
      for (const row of rows) {
        const rec = recordings.get(row.id);
        expect(rec, `${row.id} has a recorded replay`).toBeDefined();
        expect(rec!.company, row.id).toBe(company.id);
      }
    }
  });

  it("gives the model aggregates only: no personal keys in any read result", () => {
    for (const company of FIXTURE_COMPANIES) {
      for (const [read, result] of Object.entries(company.reads)) {
        const cap = findCapability(read);
        expect(cap && isLiraTool(cap), `${company.id}: ${read}`).toBe(true);
        expect(keys(result).filter((k) => PERSONAL_KEY.test(k)), `${company.id}: ${read}`).toEqual(
          [],
        );
      }
    }
  });

  it("answers decisions 17, 25, 33, 37 and 40 and payroll.inputs from the sector rows", () => {
    const named = new Set(
      cases
        .filter((c) => c.file.startsWith("sector-") && c.kind === "answer")
        .map((c) => c.capability),
    );
    for (const read of [
      "payroll.remittances_summary",
      "payments.summary",
      "statements.summary",
      "team.board_summary",
      "team.summary",
      "attendance.today_summary",
      "ageing.summary",
      "invoices.summary",
      "payroll.inputs",
    ]) {
      expect(named.has(read), read).toBe(true);
    }
  });

  it("never calls a tool the company wasn't offered", async () => {
    for (const [id, rec] of recordings) {
      if (!rec.company) continue;
      const run = await runRecorded(rec);
      const called = run.toolOutputs.map((t) => t.capability);
      expect(called.filter((n) => !run.offered.includes(n)), id).toEqual([]);
    }
  });
});

describe("composite reads (L2.3)", () => {
  it("answers decisions 7, 8, 9, 10, 20, 22, 27 and 40 from fixture rows with recordings", () => {
    const rows = cases.filter((c) => c.file === "composite.md");
    const named = new Set(rows.filter((c) => c.kind === "answer").map((c) => c.capability));
    for (const read of [
      "lira.brief",
      "lira.approvals_waiting",
      "billing.cash_pipeline",
      "billing.readiness",
      "invoices.readiness",
      "collections.call_list",
      "coverage.vs_contract",
    ]) {
      expect(named.has(read), read).toBe(true);
    }
    // Refusals for a role that can't see a part, and for contact details.
    expect(rows.filter((c) => c.kind === "decline").length).toBeGreaterThanOrEqual(4);
    for (const row of rows) expect(recordings.get(row.id), row.id).toBeDefined();
  });

  it("never gives the model a contact detail or an account number from a composite read", () => {
    const CONTACT = /(^|_)(email|phone|address|account_?number|last4|bvn|nin)$/i;
    for (const [id, rec] of recordings) {
      if (!id.startsWith("composite#")) continue;
      for (const result of Object.values(rec.toolResults ?? {})) {
        const found: string[] = [];
        const walk = (v: unknown): void => {
          if (Array.isArray(v)) v.forEach(walk);
          else if (v && typeof v === "object") {
            for (const [k, x] of Object.entries(v)) {
              if (CONTACT.test(k)) found.push(k);
              walk(x);
            }
          }
        };
        walk(result);
        expect(found, id).toEqual([]);
      }
    }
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
