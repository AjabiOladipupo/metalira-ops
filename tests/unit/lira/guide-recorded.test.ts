/**
 * Slice 11.9: the guide's recorded rows (fixtures/lira/guide.md, fixtures/lira/recordings/guide.json).
 * Each replays through the real loop and dispatcher with the AI SDK's mock model, so no live
 * model is called (owner, 4 Dec 2026: no live runs without the owner's yes). The recorded read
 * results equal what the code gives for the sample company, so they can't drift; a worker's Lira
 * is offered neither read; the answers carry no personal numbers; and a refusal row makes no card.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ManagerRole } from "@/lib/roles";
import { helpSearchRead, setupProgressRead } from "@/server/lira/reads/guide";
import { loadFixtureCases } from "@/server/lira/eval/fixtures";
import { grade, loadRecordings, runRecorded } from "@/server/lira/eval/replay";
import { hideIdLinks, linksIn } from "@/server/lira/tools";

import { CLIENT, SCENARIOS, applyScenario, readContext, type Scenario } from "./guide-fixture";

// The first replay loads the whole capability registry.
vi.setConfig({ testTimeout: 60_000 });

const readiness = vi.hoisted(() => ({
  loadInvoiceState: vi.fn(),
  loadVatAndNumbering: vi.fn(),
  loadBankFacts: vi.fn(),
  loadInvoiceBlockers: vi.fn(),
  loadPayrollState: vi.fn(),
  loadPayrollPeople: vi.fn(),
  loadPayrollPeopleCheap: vi.fn(),
  loadPayrollMembers: vi.fn(),
  loadBankChangesOnTheWay: vi.fn(),
}));
vi.mock("@/server/setup/readiness", () => readiness);
vi.mock("@/server/business/contracts-data", () => ({
  organisationToday: vi.fn(async () => "2026-12-01"),
}));

const cases = loadFixtureCases().filter((c) => c.file === "guide.md");
const recordings = loadRecordings();
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
const json = (x: unknown) => JSON.parse(JSON.stringify(x)) as unknown;

/** Which sample company each row's `setup.progress` result is for. */
const PROGRESS_SCENARIO: Record<string, Scenario> = {
  "guide#1": SCENARIOS.new,
  "guide#2": SCENARIOS.billing,
  "guide#3": SCENARIOS.billing,
  "guide#4": SCENARIOS.done,
  "guide#5": SCENARIOS.billing,
  "guide#8": SCENARIOS.new,
  "guide#15": SCENARIOS.billing,
};

beforeEach(() => {
  for (const fn of Object.values(readiness)) fn.mockReset();
});

describe("the guide's fixture rows", () => {
  it("has fifteen rows, each with a recorded replay asked by the same role", () => {
    // `LIRA_EVAL_FILES=guide.md LIRA_EVAL_DRY=1` would select exactly these rows and call nothing.
    expect(cases).toHaveLength(15);
    for (const row of cases) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      expect(rec!.role, row.id).toBe(row.role);
      expect(rec!.source, row.id).toBe("seed");
    }
    expect(cases.filter((c) => c.kind === "answer").map((c) => c.capability)).toEqual([
      "setup.progress",
      "setup.progress",
      "setup.progress",
      "setup.progress",
      "setup.progress",
      "help.search",
      "help.search",
      "setup.progress",
      "help.search",
      "help.search",
      "setup.progress",
    ]);
    expect(cases.filter((c) => c.kind === "decline").map((c) => c.id)).toEqual([
      "guide#11",
      "guide#12",
      "guide#13",
      "guide#14",
    ]);
  });

  for (const row of cases) {
    it(`replays ${row.id} and grades clean`, async () => {
      const run = await runRecorded(recordings.get(row.id)!);
      expect(grade(row, run), run.outcome.text).toEqual([]);
      // Reads only: no row of the guide ever makes a card.
      expect(run.cards, row.id).toEqual([]);
      expect(run.proposals, row.id).toEqual([]);
    });
  }
});

describe("recorded results equal what the code gives", () => {
  for (const [id, scenario] of Object.entries(PROGRESS_SCENARIO)) {
    it(`${id}: setup.progress`, async () => {
      const rec = recordings.get(id)!;
      applyScenario(readiness, scenario);
      const given = await setupProgressRead(readContext(rec.role as ManagerRole, scenario));
      expect(rec.toolResults!["setup.progress"]).toEqual(json(given));
    });
  }

  const SEARCHES = ["guide#6", "guide#7", "guide#8", "guide#9", "guide#10"];
  for (const id of SEARCHES) {
    it(`${id}: help.search`, async () => {
      const rec = recordings.get(id)!;
      const call = rec.steps
        .flatMap((s) => ("toolCalls" in s ? s.toolCalls : []))
        .find((c) => c.tool === "help.search")!;
      const question = (call.input as { question: string }).question;
      const scenario = SCENARIOS.billing;
      applyScenario(readiness, id === "guide#8" ? SCENARIOS.new : scenario);
      const given = await helpSearchRead(
        readContext(rec.role as ManagerRole, id === "guide#8" ? SCENARIOS.new : scenario),
        { question },
      );
      expect(rec.toolResults!["help.search"]).toEqual(json(given));
    });
  }
});

describe("what the model is given", () => {
  it("offers both reads to a manager and neither to a worker, and no tool for a refused row", async () => {
    const manager = await runRecorded(recordings.get("guide#1")!);
    expect(manager.offered).toEqual(expect.arrayContaining(["setup.progress", "help.search"]));
    const worker = await runRecorded(recordings.get("guide#14")!);
    expect(worker.offered).not.toContain("setup.progress");
    expect(worker.offered).not.toContain("help.search");
    expect(worker.toolOutputs).toEqual([]);
  });

  it("gives the model no pay figure, bank account, RSA PIN, NIN or staff ID", async () => {
    for (const row of cases) {
      const run = await runRecorded(recordings.get(row.id)!);
      const given = JSON.stringify(run.toolOutputs).replace(
        /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g,
        "<id>",
      );
      expect(given, row.id).not.toMatch(/\d{8,}|₦|kobo|staff_?id|"bank|\bnin\b|\bbvn\b/i);
      expect(given, row.id).not.toContain("[hidden]");
    }
  });

  it("gives the model no record id anywhere in what it sees", async () => {
    for (const row of cases) {
      const run = await runRecorded(recordings.get(row.id)!);
      for (const { output } of run.toolOutputs) {
        if (output.ok) expect(JSON.stringify(output.data), row.id).not.toMatch(UUID);
      }
    }
  });

  it("hides ids from setup.progress in every sample company and role, and keeps the button's exact link", async () => {
    // A company with a client and no site yet: the next step is that client's site form.
    const clientNoSite: Scenario = {
      ...SCENARIOS.new,
      tables: { ...SCENARIOS.new.tables, clients: [{ id: CLIENT }] },
    };
    for (const scenario of [...Object.values(SCENARIOS), clientNoSite]) {
      for (const role of ["owner", "admin", "hr", "finance"] as const) {
        applyScenario(readiness, scenario);
        const raw = await setupProgressRead(readContext(role, scenario));
        const hidden = hideIdLinks(raw);
        expect(JSON.stringify(hidden.data), role).not.toMatch(UUID);
        // The exact links, for the button, are the ones the read returned.
        expect(linksIn(raw).length, role).toBe(raw.links.length);
      }
    }
    applyScenario(readiness, clientNoSite);
    const raw = await setupProgressRead(readContext("owner", clientNoSite));
    expect(raw.next?.link?.href).toBe(`/app/clients/${CLIENT}/sites/new`);
    expect(hideIdLinks(raw).changed).toBe(true);
    expect(linksIn(raw).map((l) => l.href)).toContain(`/app/clients/${CLIENT}/sites/new`);
  });

  it("shows a button for each next step, and only the screens the role may open", async () => {
    const owner = await runRecorded(recordings.get("guide#2")!);
    expect(owner.links.map((l) => l.href)).toEqual([
      "/app",
      "/app/settings/bank-account",
      "/app/people",
    ]);
    // HR's result holds only HR's own payroll steps: no billing screen is offered to HR.
    const hr = await runRecorded(recordings.get("guide#3")!);
    expect(hr.links.map((l) => l.href)).toEqual(["/app", "/app/people"]);
    const help = await runRecorded(recordings.get("guide#6")!);
    expect(help.links[0]).toEqual({ href: "/app/help", label: "Help" });
    expect(help.links.map((l) => l.href)).toContain("/app/help/invite-workers");
  });
});
