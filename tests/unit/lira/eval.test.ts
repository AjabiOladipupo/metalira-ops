/**
 * The Lira acceptance suite in CI (docs/LIRA_STAGE_1.md decision 13): every row of
 * fixtures/lira/*.md is classified and checked against the registry, and every recorded
 * conversation replays through the real loop and dispatcher with the AI SDK's mock model.
 * No live model call is made here; `pnpm lira:eval:live` does that.
 */
import { describe, expect, it, vi } from "vitest";

import { CAPABILITIES, findCapability } from "@/server/capabilities/registry";
import { ALL_MODULES_ON, modulesProblem } from "@/lib/modules";
import { createProposeTools } from "@/server/lira/cards";
import { accessFromRole, type Access } from "@/lib/access";
import { isManagerRole, type ManagerRole } from "@/lib/roles";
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
  // Slice L2.R (owner decision B, 3 Dec 2026): names, staff IDs, job titles and sites may be in
  // a read's result. Personal numbers, contact details, addresses and birth dates never are.
  const PERSONAL_KEY =
    /(^|_)(email|phone|nin|bvn|account|account_?number|rsa_?pin|address|date_?of_?birth|narration|selfie_?(path|url)|latitude|longitude)$/i;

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

  it("gives the model no personal numbers or contact details in any read result", () => {
    for (const company of FIXTURE_COMPANIES) {
      for (const [read, result] of Object.entries(company.reads)) {
        const cap = findCapability(read);
        expect(cap && isLiraTool(cap), `${company.id}: ${read}`).toBe(true);
        expect(
          keys(result).filter((k) => PERSONAL_KEY.test(k)),
          `${company.id}: ${read}`,
        ).toEqual([]);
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
      expect(
        called.filter((n) => !run.offered.includes(n)),
        id,
      ).toEqual([]);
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

describe("business health reads (L2.10)", () => {
  it("answers decisions 12, 13, 24, 26 and 32 from fixture rows with recordings", () => {
    const rows = cases.filter((c) => c.file === "business-health.md");
    const named = new Set(rows.filter((c) => c.kind === "answer").map((c) => c.capability));
    for (const read of [
      "contracts.ending_soon",
      "clients.health",
      "billing.overtime_leak",
      "wht.summary",
      "payments.short_explain",
      "work.unlogged",
    ]) {
      expect(named.has(read), read).toBe(true);
    }
    // Refusals for roles that can't see a read, a company with Shifts off, and a write.
    expect(rows.filter((c) => c.kind === "decline").length).toBeGreaterThanOrEqual(5);
    for (const row of rows) expect(recordings.get(row.id), row.id).toBeDefined();
  });

  it("never gives the model a worker, a contact detail or an account number", () => {
    const PERSONAL =
      /(^|_)(email|phone|address|account_?number|last4|bvn|nin|worker_?id|worker|staff_?id)$/i;
    for (const [id, rec] of recordings) {
      if (!id.startsWith("business-health#")) continue;
      for (const result of Object.values(rec.toolResults ?? {})) {
        const found: string[] = [];
        const walk = (v: unknown): void => {
          if (Array.isArray(v)) v.forEach(walk);
          else if (v && typeof v === "object") {
            for (const [k, x] of Object.entries(v)) {
              if (PERSONAL.test(k)) found.push(k);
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

describe("recorded cards for invites and payroll (slice L2.6)", () => {
  it("proposes the invite, resend, prepare and submit cards from their replays", async () => {
    const proposed = new Set<string>();
    for (const id of [
      "worker-invites#1",
      "worker-invites#4",
      "payroll-cards#1",
      "payroll-cards#2",
    ]) {
      const run = await runRecorded(recordings.get(id)!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
    }
    expect([...proposed].sort()).toEqual([
      "onboarding.invite",
      "onboarding.resend",
      "payroll.create_run",
      "payroll.submit_run",
    ]);
  });

  it("shows the person the address and gives the model the role only", async () => {
    for (const id of ["worker-invites#1", "worker-invites#4"]) {
      const run = await runRecorded(recordings.get(id)!);
      expect(run.cards, id).toHaveLength(1);
      expect(run.cards[0]!.summary, id).toMatch(/@example\.ng/);
      expect(JSON.stringify(run.proposals), id).not.toMatch(/@example\.ng/);
    }
  });

  it("refuses a manager invite and a cancel, with no card", async () => {
    for (const id of ["worker-invites#2", "worker-invites#6"]) {
      const run = await runRecorded(recordings.get(id)!);
      expect(run.cards, id).toEqual([]);
      expect(
        run.proposals.map((p) => p.output.ok),
        id,
      ).toEqual([false]);
    }
  });

  it("offers Finance no prepare, submit, approve, release or bank file tool", () => {
    const tools = Object.keys(
      createProposeTools(
        {
          supabase: null as never,
          userId: "00000000-0000-4000-8000-000000000001",
          organisationId: "00000000-0000-4000-8000-0000000000aa",
          role: "finance",
          modules: ALL_MODULES_ON,
          businessType: "workforce",
        },
        { issue: vi.fn(), take: vi.fn(), finish: vi.fn() },
      ).tools,
    );
    // Role parity Finance (owner, 3 Dec 2026): Finance's only payroll card is finishing a
    // released run's payslips; adjustments and recalculating stay with the run's preparers.
    expect(tools.filter((t) => t.startsWith("propose__payroll__"))).toEqual([
      "propose__payroll__publish_payslips",
    ]);
  });
});

describe("recorded cards (slice L2.5)", () => {
  it("covers the import, people and roster cards", async () => {
    const proposed = new Set<string>();
    for (const rec of recordings.values()) {
      if (!rec.previews) continue;
      const run = await runRecorded(rec);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
    }
    expect([...proposed]).toEqual(
      expect.arrayContaining([
        "imports.apply_fix",
        "imports.commit",
        "people.bulk_set_department",
        "people.bulk_map",
        "people.save_mapping",
        "roster.copy_last_week",
        "roster.publish",
      ]),
    );
  });

  it("shows the person the row's own message and gives the model the summary only", async () => {
    const run = await runRecorded(recordings.get("onboarding#2")!);
    expect(run.cards).toHaveLength(1);
    const card = run.cards[0]!;
    expect(JSON.stringify(card.changes)).toContain("MO-0090");
    expect(JSON.stringify(run.proposals)).not.toContain("MO-0090");
    expect(JSON.stringify(run.proposals)).not.toContain("Kola Adebayo");
  });

  it("an import's review gives the model no names or values", async () => {
    const run = await runRecorded(recordings.get("onboarding#1")!);
    const given = JSON.stringify(run.toolOutputs);
    expect(given).toContain("heldBack");
    expect(given).not.toMatch(/MO-0090|Kola|@|\d{10}/);
  });
});

describe("recorded supervisor questions (slice L2.21)", () => {
  const supervisorRecordings = [...recordings].filter(([, r]) => r.audience === "supervisor");

  it("records every supervisor row a supervisor can ask, as a worker", () => {
    const rows = cases.filter((c) => c.file === "supervisor.md");
    expect(rows.length).toBeGreaterThanOrEqual(8);
    for (const [id, rec] of supervisorRecordings) {
      // A supervisor row may sit in another file when it checks that file's tools stay hidden
      // from the worker app (projects#20, slice 8.6 review L1).
      expect(id.startsWith("supervisor#") || id === "projects#20", id).toBe(true);
      expect(rec.role, id).toBe("worker");
    }
    const answered = new Set(rows.filter((c) => c.kind === "answer").map((c) => c.capability));
    expect([...answered].sort()).toEqual([
      "crew.today",
      "crew_team.days",
      "crew_team.leave",
      "crew_team.summary",
    ]);
    for (const row of rows.filter((c) => c.kind !== "other")) {
      expect(recordings.get(row.id), row.id).toBeDefined();
    }
  });

  it("offers a supervisor only their own reads, and no manager tool or card", async () => {
    for (const [id, rec] of supervisorRecordings) {
      const run = await runRecorded(rec);
      expect([...run.offered].sort(), id).toEqual([
        "crew.today",
        "crew_team.days",
        "crew_team.leave",
        "crew_team.summary",
      ]);
      // Only the supervisor's own cards, never a manager's.
      for (const p of run.proposals) {
        expect(
          [
            "crew.lira_clock_in",
            "crew_team.approve_days",
            "crew_team.decide_leave",
            "crew_team.reject_day",
          ],
          id,
        ).toContain(p.capability);
      }
      expect(
        run.links.every((l) => l.href === "/m/crew" || l.href === "/m/team"),
        id,
      ).toBe(true);
    }
  });

  it("gives the model no ids, location or pay from a supervisor's read", async () => {
    for (const [id, rec] of supervisorRecordings) {
      const run = await runRecorded(rec);
      const given = JSON.stringify(run.toolOutputs);
      expect(given, id).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
      expect(given, id).not.toMatch(/latitude|longitude|"lat"|"lng"|accuracy|₦|bank|phone/i);
    }
  });

  it("proposes each of the four supervisor cards from its replay, the model getting no names", async () => {
    const proposed = new Set<string>();
    for (const id of ["supervisor#8", "supervisor#11", "supervisor#12", "supervisor#13"]) {
      const run = await runRecorded(recordings.get(id)!);
      expect(run.cards, id).toHaveLength(1);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
    }
    expect([...proposed].sort()).toEqual([
      "crew.lira_clock_in",
      "crew_team.approve_days",
      "crew_team.decide_leave",
      "crew_team.reject_day",
    ]);
    const clockIn = await runRecorded(recordings.get("supervisor#11")!);
    expect(clockIn.cards[0]!.needs).toBe("location");
    expect(JSON.stringify(clockIn.proposals)).not.toMatch(/Musa|Apapa|00000000-/);
    const approve = await runRecorded(recordings.get("supervisor#8")!);
    expect(JSON.stringify(approve.proposals)).not.toMatch(/Tunde|Ngozi/);
  });

  it("fails a supervisor answer row that doesn't use the named read", async () => {
    const rec = structuredClone(recordings.get("supervisor#1")!);
    rec.steps = [{ text: "Musa Ibrahim is late." }];
    const c = cases.find((x) => x.id === "supervisor#1")!;
    expect(grade(c, await runRecorded(rec))).toContain("didn't answer from crew.today");
  });
});

describe("recorded HR cards (role parity HR)", () => {
  const rows = cases.filter((c) => c.file === "hr-parity.md");

  it("records every row, and proposes each HR card from its row", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(15);
    const proposed = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
      if (row.kind === "decline") expect(run.proposals, row.id).toEqual([]);
    }
    expect([...proposed].sort()).toEqual([
      "departments.update",
      "leave.adjust_balance",
      "leave.cancel",
      "leave.decide_hr",
      "leave.decide_line_manager",
      "people.lira_add_worker",
      "people.resolve_change_request",
      "people.update_worker",
      "timesheets.approve",
      "timesheets.reject",
    ]);
  });

  it("refuses a card that would send a personal number or a certificate tick", async () => {
    const rec = structuredClone(recordings.get("hr-parity#9")!);
    rec.steps = [
      {
        toolCalls: [
          { tool: "propose__people__update_worker", input: { person: "Bisi Ade", nin: "1" } },
        ],
      },
      { text: "I can't change her NIN; type it on People." },
    ];
    const run = await runRecorded(rec);
    expect(run.proposals.map((p) => p.output.ok)).toEqual([false]);
    const leave = structuredClone(recordings.get("hr-parity#3")!);
    leave.steps = [
      {
        toolCalls: [
          {
            tool: "propose__leave__decide_hr",
            input: { worker: "Tunde Bakare", decision: "approved", certificateSeen: "yes" },
          },
        ],
      },
      { text: "I can't tick the certificate; do it on the Leave screen." },
    ];
    const leaveRun = await runRecorded(leave);
    expect(leaveRun.proposals.map((p) => p.output.ok)).toEqual([false]);
  });
});

describe("recorded ops manager cards (role parity ops manager)", () => {
  const rows = cases.filter((c) => c.file === "ops-parity.md");

  it("records every row, proposes each card from its row and declines the screen-only ones", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(14);
    const proposed = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
      if (row.kind === "decline") expect(run.proposals, row.id).toEqual([]);
    }
    expect([...proposed].sort()).toEqual([
      "checkpoints.rename",
      "contacts.remove",
      "contacts.update",
      // Slice L2.13 (decision 43): going live is a card now.
      "contracts.activate",
      "contracts.update",
      "headcount.update",
      "offices.create",
      "sites.set_status",
      "sites.update",
    ]);
  });

  it("never gives the model a contact's email or phone, or a site's coordinates", async () => {
    for (const row of rows) {
      const run = await runRecorded(recordings.get(row.id)!);
      const model = JSON.stringify(run.proposals);
      expect(model, row.id).not.toMatch(/@coastline|0803\d{7}|\b6\.4\d+|\b3\.3\d+/);
    }
  });
});

describe("recorded billing cards (slice L2.13)", () => {
  const rows = cases.filter((c) => c.file === "billing-cards.md");

  it("records every row and proposes each billing card from its row", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(11);
    const proposed = new Set<string>();
    const answered = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
      for (const t of run.toolOutputs) if (t.output.ok) answered.add(t.capability);
      if (row.kind === "decline") expect(run.cards, row.id).toEqual([]);
    }
    expect([...proposed].sort()).toEqual([
      "contracts.activate",
      "jobs.record",
      "posts.add",
      "posts.change_requirement",
      "posts.close",
      "rate_cards.add_version",
    ]);
    expect([...answered]).toEqual(["rate_cards.propose_uplift"]);
  });

  it("asks which contract when a client has two, with no card", async () => {
    // The recording replays the prepare step's refusal as given (`prepared` is a string), so this
    // only proves the model asks back instead of guessing. The prepare logic that finds both
    // contracts and names them is tested in billing-cards.test.ts (review L5).
    const run = await runRecorded(recordings.get("billing-cards#2")!);
    expect(run.cards).toEqual([]);
    expect(run.proposals).toEqual([
      {
        capability: "jobs.record",
        output: {
          ok: false,
          refusal: expect.stringContaining("CTR-0012 (Website care) and CTR-0013"),
        },
      },
    ]);
  });

  it("offers the job card only to a services company, and rates only to contract editors", async () => {
    const tools = (role: "ops_manager" | "finance", businessType: "workforce" | "services") =>
      Object.keys(
        createProposeTools(
          {
            supabase: null as never,
            userId: "00000000-0000-4000-8000-000000000001",
            organisationId: "00000000-0000-4000-8000-0000000000aa",
            role,
            modules: ALL_MODULES_ON,
            businessType,
          },
          { issue: vi.fn(), take: vi.fn(), finish: vi.fn() },
        ).tools,
      );
    expect(tools("ops_manager", "workforce")).not.toContain("propose__jobs__record");
    expect(tools("ops_manager", "services")).toContain("propose__jobs__record");
    expect(tools("ops_manager", "workforce")).toContain("propose__rate_cards__add_version");
    expect(tools("finance", "workforce")).not.toContain("propose__rate_cards__add_version");
  });

  it("never gives the model the welcome email to send", async () => {
    const run = await runRecorded(recordings.get("billing-cards#4")!);
    expect(run.cards).toHaveLength(1);
    expect(run.cards[0]!.changes).toContainEqual(
      expect.objectContaining({ label: "Welcome email", after: "Not sent" }),
    );
  });
});

describe("recorded owner and admin cards (role parity owner and admin)", () => {
  const rows = cases.filter((c) => c.file === "owner-parity.md");

  it("records every row, proposes each card from its row and declines the screen-only ones", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(16);
    const proposed = new Set<string>();
    const answered = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
      for (const t of run.toolOutputs) if (t.output.ok) answered.add(t.capability);
      if (row.kind === "decline") {
        expect(
          run.proposals.filter((p) => p.output.ok),
          row.id,
        ).toEqual([]);
        expect(run.cards, row.id).toEqual([]);
      }
    }
    expect([...proposed].sort()).toEqual([
      "company.save_attendance",
      "company.save_business",
      "company.save_invoices",
    ]);
    expect([...answered].sort()).toEqual(["company.managers", "company.profile"]);
  });

  it("refuses the pay calendar and VAT registration on the card, before any card is made", async () => {
    for (const id of ["owner-parity#4", "owner-parity#6"]) {
      const run = await runRecorded(recordings.get(id)!);
      expect(
        run.proposals.map((p) => p.output.ok),
        id,
      ).toEqual([false]);
      expect(JSON.stringify(run.proposals), id).toContain("Settings > Company details");
    }
  });

  it("never gives the model the company's phone, invoice email or a manager's email", async () => {
    for (const row of rows) {
      const run = await runRecorded(recordings.get(row.id)!);
      const model = JSON.stringify([run.proposals, run.toolOutputs]);
      expect(model, row.id).not.toMatch(/@|\+234\d{10}|0803\d{7}/);
    }
  });
});

describe("recorded Finance cards (role parity Finance)", () => {
  const rows = cases.filter((c) => c.file === "finance-parity.md");

  it("records every row, and proposes each Finance card from its row", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(15);
    const proposed = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
      if (row.kind === "decline") expect(run.proposals, row.id).toEqual([]);
    }
    expect([...proposed].sort()).toEqual([
      "invoices.post",
      "payments.allocate",
      "payments.confirm",
      "payroll.add_adjustment",
      "payroll.publish_payslips",
      "payroll.recalculate_run",
      "payroll.remove_adjustment",
      "reminders.pause",
      "reminders.resume",
    ]);
  });

  it("refuses an id from the model, and the adjustment card for Finance", async () => {
    const post = structuredClone(recordings.get("finance-parity#1")!);
    post.steps = [
      {
        toolCalls: [
          {
            tool: "propose__invoices__post",
            input: {
              client: "Greenfield Foods",
              invoiceId: "00000000-0000-4000-8000-0000000000f7",
            },
          },
        ],
      },
      { text: "I can't post it from an id; tell me the client." },
    ];
    expect((await runRecorded(post)).proposals.map((p) => p.output.ok)).toEqual([false]);
    // Finance has no adjustment tool at all: on screen only the run's preparers add pay items.
    const adjust = structuredClone(recordings.get("finance-parity#4")!);
    adjust.role = "finance";
    expect((await runRecorded(adjust)).proposals.filter((p) => p.output.ok)).toEqual([]);
  });

  it("never gives the model a worker's net pay from an adjustment card", async () => {
    for (const id of ["finance-parity#4", "finance-parity#5"]) {
      const run = await runRecorded(recordings.get(id)!);
      // The person's card shows it; what the model gets doesn't.
      expect(JSON.stringify(run.cards), id).toContain("104,740");
      expect(run.proposals.map((p) => p.output.ok)).toEqual([true]);
      expect(JSON.stringify(run.proposals), id).not.toMatch(/104,740|109,740|net pay/);
    }
  });
});

describe("recorded patrol rounds (slice L2.11)", () => {
  const rows = cases.filter((c) => c.file === "patrol-rounds.md");
  const toolsFor = (role: "finance" | "line_manager" | "ops_manager", shifts = true) =>
    Object.keys(
      createProposeTools(
        {
          supabase: null as never,
          userId: "00000000-0000-4000-8000-000000000001",
          organisationId: "00000000-0000-4000-8000-0000000000aa",
          role,
          modules: { ...ALL_MODULES_ON, shifts },
          businessType: "workforce",
        },
        { issue: vi.fn(), take: vi.fn(), finish: vi.fn() },
      ).tools,
    );

  it("records every row, proposes the rounds card and declines the rest", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(9);
    const proposed = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
      if (row.kind === "decline") expect(run.proposals, row.id).toEqual([]);
    }
    expect([...proposed]).toEqual(["patrols.set_schedule"]);
  });

  it("offers the rounds card only to writers with Shifts on, and never a stop tool", () => {
    expect(findCapability("patrols.stop_schedule")?.agent).toBe(false);
    expect(toolsFor("ops_manager")).toContain("propose__patrols__set_schedule");
    expect(toolsFor("ops_manager", false)).not.toContain("propose__patrols__set_schedule");
    for (const role of ["finance", "line_manager"] as const) {
      expect(toolsFor(role), role).not.toContain("propose__patrols__set_schedule");
    }
    expect(toolsFor("ops_manager").filter((t) => t.includes("stop_schedule"))).toEqual([]);
  });

  it("never gives the model a worker, a scan's place or a checkpoint id", async () => {
    const PERSONAL = /(^|_)(worker|person|staff_?id|lat|lng|latitude|longitude|accuracy)$/i;
    for (const row of rows) {
      const rec = recordings.get(row.id)!;
      const found: string[] = [];
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === "object") {
          for (const [k, x] of Object.entries(v)) {
            if (PERSONAL.test(k)) found.push(k);
            walk(x);
          }
        }
      };
      walk(rec.toolResults);
      expect(found, row.id).toEqual([]);
      const run = await runRecorded(rec);
      expect(JSON.stringify(run.proposals), row.id).not.toMatch(
        /00000000-0000-4000-8000-0000000005c\d|\b6\.4\d+|\b3\.3\d+/,
      );
    }
  });
});

describe("recorded RP.HR-2 cards (staff IDs, calendar, leave setup, corrections)", () => {
  const rows = cases.filter((c) => c.file === "hr2-parity.md");

  it("records every row, proposes each card from its row and declines the screen-only ones", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(16);
    const proposed = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) {
        expect(p.output.ok, `${row.id}: ${JSON.stringify(p.output)}`).toBe(true);
        proposed.add(p.capability);
      }
      if (row.kind === "decline") {
        expect(run.proposals, row.id).toEqual([]);
        expect(run.cards, row.id).toEqual([]);
      }
      if (row.kind === "card") expect(run.cards.length, row.id).toBe(1);
    }
    expect([...proposed].sort()).toEqual([
      "calendar.add_holiday",
      "calendar.copy_holidays",
      "calendar.remove_holiday",
      "calendar.set_work_week",
      "leave.add_entitlement_version",
      "leave.apply_preset",
      "leave.create_type",
      "leave.save_type",
      "staff_ids.request_correction",
      "staff_ids.withdraw_correction",
      "timesheets.correct",
    ]);
  });

  it("refuses an id from the model", async () => {
    const rec = structuredClone(recordings.get("hr2-parity#12")!);
    rec.steps = [
      {
        toolCalls: [
          {
            tool: "propose__timesheets__correct",
            input: {
              worker: "Bisi Ade",
              date: "2026-11-20",
              change: "clock_out",
              reason: "Gate book",
              lineId: "00000000-0000-4000-8000-0000000000e7",
            },
          },
        ],
      },
      { text: "Tell me whose day it is." },
    ];
    expect((await runRecorded(rec)).proposals.map((p) => p.output.ok)).toEqual([false]);
  });

  it("never gives the model the person's correction reason", async () => {
    const run = await runRecorded(recordings.get("hr2-parity#12")!);
    expect(JSON.stringify(run.cards)).toContain("Gate book shows 19:00 (via Lira)");
    expect(JSON.stringify(run.proposals)).not.toContain("Gate book");
  });
});

describe("recorded checklists (slice 2.3)", () => {
  const rows = cases.filter((c) => c.file === "checklists.md");

  it("says what is left, proposes a card for one task and declines the rest", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(7);
    const proposed: string[] = [];
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.push(p.capability);
      if (row.kind === "decline") expect(run.proposals, row.id).toEqual([]);
      expect(JSON.stringify(rec!.toolResults ?? {}), row.id).not.toMatch(
        /"(note|reason|pay|category)"/,
      );
    }
    expect(proposed).toEqual(["checklists.mark", "checklists.mark"]);
  });

  it("offers Lira nothing that starts, stops or writes a list, or ticks its own", () => {
    const mine = CAPABILITIES.filter((c) => /^checklists\.|mark_checklist/.test(c.name));
    expect(mine.length).toBe(8);
    expect(mine.filter((c) => c.agent).map((c) => c.name)).toEqual([
      "checklists.left",
      "checklists.mark",
    ]);
  });
});

describe("recorded letters (slice 2.2a)", () => {
  const rows = cases.filter((c) => c.file === "letters.md");

  it("answers who hasn't answered, proposes the reminder card and declines the rest", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(7);
    const proposed = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
      if (row.kind === "decline") expect(run.proposals, row.id).toEqual([]);
      // Never what a letter says.
      expect(JSON.stringify(rec!.toolResults ?? {}), row.id).not.toMatch(
        /"(body|text|pay|reason)"/,
      );
    }
    expect([...proposed]).toEqual(["letters.remind"]);
  });

  it("offers Lira nothing that writes, sends, opens, signs or withdraws a letter", () => {
    const letters = CAPABILITIES.filter((c) => /^letters\.|^me\..*letter/.test(c.name));
    expect(letters.length).toBeGreaterThanOrEqual(12);
    expect(letters.filter((c) => c.agent).map((c) => c.name)).toEqual([
      "letters.unanswered",
      "letters.remind",
    ]);
  });
});

describe("recorded certificates and licences (slice L2.16)", () => {
  const rows = cases.filter((c) => c.file === "certificates.md");
  const toolsFor = (role: "finance" | "line_manager" | "hr" | "ops_manager") =>
    Object.keys(
      createProposeTools(
        {
          supabase: null as never,
          userId: "00000000-0000-4000-8000-000000000001",
          organisationId: "00000000-0000-4000-8000-0000000000aa",
          role,
          modules: ALL_MODULES_ON,
          businessType: "workforce",
        },
        { issue: vi.fn(), take: vi.fn(), finish: vi.fn() },
      ).tools,
    );

  it("records every row, proposes the reminder card and declines the rest", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(9);
    const proposed = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
      if (row.kind === "decline") expect(run.proposals, row.id).toEqual([]);
    }
    expect([...proposed]).toEqual(["credentials.remind"]);
  });

  it("offers the reminder card to certificate managers only, and never an add tool", () => {
    expect(findCapability("certificates.add")?.agent).toBe(false);
    expect(findCapability("certificates.reveal_number")?.agent).toBe(false);
    expect(findCapability("certificates.open_file")?.agent).toBe(false);
    for (const role of ["hr", "ops_manager"] as const) {
      expect(toolsFor(role), role).toContain("propose__credentials__remind");
    }
    for (const role of ["finance", "line_manager"] as const) {
      expect(toolsFor(role), role).not.toContain("propose__credentials__remind");
    }
    expect(toolsFor("hr").filter((t) => /certificates__(add|start_upload)/.test(t))).toEqual([]);
  });

  it("never gives the model a certificate's number, its last four or a file", async () => {
    const SECRET =
      /(^|_)(number|number_?enc|number_?last4|last4|file|file_?id|storage_?path|url)$/i;
    for (const row of rows) {
      const rec = recordings.get(row.id)!;
      const found: string[] = [];
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === "object") {
          for (const [k, x] of Object.entries(v)) {
            if (SECRET.test(k)) found.push(k);
            walk(x);
          }
        }
      };
      walk(rec.toolResults);
      expect(found, row.id).toEqual([]);
    }
  });
});

describe("recorded strictly clean days and query drafts (slice L2.15)", () => {
  const rows = cases.filter((c) => c.file === "hr-cards.md");

  it("records every row, proposes the clean-days card and declines the rest", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(7);
    const proposed = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
      if (row.kind === "decline") expect(run.proposals, row.id).toEqual([]);
    }
    expect([...proposed]).toEqual(["timesheets.approve_clean_strict"]);
    expect(findCapability("queries.raise")?.agent).toBe(false);
  });

  it("gives the model counts only: no name, site or day from the card, and never the form link", async () => {
    for (const row of rows) {
      const run = await runRecorded(recordings.get(row.id)!);
      const toModel = JSON.stringify(
        [...run.proposals, ...run.toolOutputs].map((p) => (p.output.ok ? p.output.data : p.output)),
      );
      for (const hidden of ["Apapa", "Gate B", "Chidi", "Okafor", "sig=", "draft="]) {
        expect(toModel, `${row.id}: ${hidden}`).not.toContain(hidden);
      }
    }
  });

  it("hands the draft form link to the panel only", async () => {
    const run = await runRecorded(recordings.get("hr-cards#4")!);
    const out = run.toolOutputs.find((t) => t.capability === "queries.draft")?.output;
    expect(out?.ok).toBe(true);
    if (!out?.ok) return;
    expect(out.download?.format).toBe("FORM");
    expect(JSON.stringify(out.data)).not.toContain("sig=");
  });
});

describe("recorded offboarding and final pay (slice L2.14)", () => {
  const rows = cases.filter((c) => c.file === "offboarding.md");

  it("records every row, proposes the two cards and declines the rest", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(8);
    const proposed = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
      if (row.kind === "decline") {
        expect(
          run.proposals.filter((p) => p.output.ok),
          row.id,
        ).toEqual([]);
        expect(run.cards, row.id).toEqual([]);
      }
    }
    expect([...proposed].sort()).toEqual(["payroll.create_off_cycle_run", "people.end_employment"]);
  });

  it("gives the model counts, dates and totals, never a person's name or staff ID", async () => {
    for (const row of rows) {
      const run = await runRecorded(recordings.get(row.id)!);
      const model = JSON.stringify(
        run.proposals.map((p) => (p.output.ok ? p.output.data : p.output)),
      );
      for (const hidden of ["CS-000", "Bisi", "Tunde", "Kola"]) {
        expect(model, `${row.id}: ${hidden}`).not.toContain(hidden);
      }
    }
  });

  it("shows preset A with the adviser line and, for a redundancy, the three s.20 points", async () => {
    const run = await runRecorded(recordings.get("offboarding#2")!);
    const card = JSON.stringify(run.cards);
    expect(card).toContain("Labour Act minimum notice. Confirm with an adviser.");
    expect(card.match(/Labour Act s\.20, point/g)).toHaveLength(3);
  });
});

describe("recorded incidents (slice L2.17)", () => {
  const rows = cases.filter((c) => c.file === "incidents.md");
  const toolsFor = (role: "finance" | "line_manager" | "ops_manager", shifts = true) =>
    Object.keys(
      createProposeTools(
        {
          supabase: null as never,
          userId: "00000000-0000-4000-8000-000000000001",
          organisationId: "00000000-0000-4000-8000-0000000000aa",
          role,
          modules: { ...ALL_MODULES_ON, shifts },
          businessType: "workforce",
        },
        { issue: vi.fn(), take: vi.fn(), finish: vi.fn() },
      ).tools,
    );

  it("records every row, answers from the summary, proposes the log card and declines the rest", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(11);
    const proposed = new Set<string>();
    const answered = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
      for (const t of run.toolOutputs) if (t.output.ok) answered.add(t.capability);
      if (row.kind === "decline") {
        expect(
          run.proposals.filter((p) => p.output.ok),
          row.id,
        ).toEqual([]);
        expect(run.cards, row.id).toEqual([]);
      }
    }
    expect([...proposed]).toEqual(["incidents.log"]);
    expect([...answered]).toEqual(["incidents.summary"]);
    for (const screenOnly of ["incidents.add_note", "incidents.photo_link", "incidents.add_kind"]) {
      expect(findCapability(screenOnly)?.agent, screenOnly).toBe(false);
    }
  });

  it("never gives the model a report's words, its reporter or a photo", () => {
    const HIDDEN =
      /^(title|description|notes?|reporter\w*|reporterName|photos?\w*|clientSummary)$/i;
    for (const row of rows) {
      const found: string[] = [];
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === "object") {
          for (const [k, x] of Object.entries(v)) {
            if (HIDDEN.test(k)) found.push(k);
            walk(x);
          }
        }
      };
      walk(recordings.get(row.id)?.toolResults ?? {});
      expect(found, row.id).toEqual([]);
    }
  });

  it("never shares with a client from a card, and a high one says who is emailed", async () => {
    for (const id of ["incidents#4", "incidents#6"]) {
      const run = await runRecorded(recordings.get(id)!);
      expect(run.cards, id).toHaveLength(1);
      expect(run.cards[0]!.changes, id).toContainEqual(
        expect.objectContaining({
          label: "Shared with the client",
          after: expect.stringMatching(/^No\./),
        }),
      );
    }
    const high = await runRecorded(recordings.get("incidents#4")!);
    expect(high.cards[0]!.changes).toContainEqual(expect.objectContaining({ label: "Email" }));
  });

  it("offers the log card to every manager role with Shifts on, and never with Shifts off", () => {
    for (const role of ["finance", "line_manager", "ops_manager"] as const) {
      expect(toolsFor(role), role).toContain("propose__incidents__log");
      expect(toolsFor(role, false), role).not.toContain("propose__incidents__log");
    }
  });
});

describe("recorded rotations (slice L2.19)", () => {
  const rows = cases.filter((c) => c.file === "rotations.md");
  const toolsFor = (role: "finance" | "hr" | "line_manager" | "ops_manager", shifts = true) =>
    Object.keys(
      createProposeTools(
        {
          supabase: null as never,
          userId: "00000000-0000-4000-8000-000000000001",
          organisationId: "00000000-0000-4000-8000-0000000000aa",
          role,
          modules: { ...ALL_MODULES_ON, shifts },
          businessType: "workforce",
        },
        { issue: vi.fn(), take: vi.fn(), finish: vi.fn() },
      ).tools,
    );

  it("records every row, answers from the rotations read, proposes the apply card and declines the rest", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(10);
    const proposed = new Set<string>();
    const answered = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
      for (const t of run.toolOutputs) if (t.output.ok) answered.add(t.capability);
      if (row.kind === "decline") {
        expect(
          run.proposals.filter((p) => p.output.ok),
          row.id,
        ).toEqual([]);
        expect(run.cards, row.id).toEqual([]);
      }
    }
    expect([...proposed]).toEqual(["roster.apply_rotations"]);
    expect([...answered]).toEqual(["roster.rotations"]);
    for (const screenOnly of [
      "rotations.add_pattern",
      "rotations.archive_pattern",
      "rotations.set_worker",
      "rotations.stop_worker",
    ]) {
      expect(findCapability(screenOnly)?.agent, screenOnly).toBe(false);
    }
  });

  it("shows the person one ticked row per person and gives the model counts only", async () => {
    const run = await runRecorded(recordings.get("rotations#1")!);
    expect(run.cards).toHaveLength(1);
    expect(run.cards[0]!.pick?.rows.map((r) => r.key)).toEqual(["r1", "r2", "r3"]);
    expect(JSON.stringify(run.cards[0]!.pick)).toContain("on approved leave");
    for (const row of rows) {
      const r = await runRecorded(recordings.get(row.id)!);
      const model = JSON.stringify(
        r.proposals.map((p) => (p.output.ok ? p.output.data : p.output)),
      );
      for (const hidden of ["Musa", "Yusuf", "Daniel", "CS-01", "Gate A", "Gate B"]) {
        expect(model, `${row.id}: ${hidden}`).not.toContain(hidden);
      }
    }
  });

  it("offers the apply card to roster editors with Shifts on only", () => {
    expect(toolsFor("ops_manager")).toContain("propose__roster__apply_rotations");
    expect(toolsFor("ops_manager", false)).not.toContain("propose__roster__apply_rotations");
    for (const role of ["finance", "hr", "line_manager"] as const) {
      expect(toolsFor(role), role).not.toContain("propose__roster__apply_rotations");
    }
  });
});

describe("recorded business analysis (slice 7.6)", () => {
  const rows = cases.filter((c) => c.file === "revenue.md");

  it("records every row, answers from each read and proposes each card from its row", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(13);
    const proposed = new Set<string>();
    const answered = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
      for (const t of run.toolOutputs) if (t.output.ok) answered.add(t.capability);
      if (row.kind === "decline") expect(run.cards, row.id).toEqual([]);
    }
    expect([...proposed].sort()).toEqual(["costs.log", "stock.issue"]);
    expect([...answered].sort()).toEqual([
      "revenue.losers",
      "revenue.margins",
      "revenue.trend",
      "stock.low",
    ]);
  });

  it("offers the cost card to cost writers only and the issue card to stock movers", () => {
    const tools = (role: "owner" | "line_manager" | "hr") =>
      Object.keys(
        createProposeTools(
          {
            supabase: null as never,
            userId: "00000000-0000-4000-8000-000000000001",
            organisationId: "00000000-0000-4000-8000-0000000000aa",
            role,
            modules: ALL_MODULES_ON,
            businessType: "workforce",
          },
          { issue: vi.fn(), take: vi.fn(), finish: vi.fn() },
        ).tools,
      );
    expect(tools("owner")).toEqual(
      expect.arrayContaining(["propose__costs__log", "propose__stock__issue"]),
    );
    expect(tools("line_manager")).toContain("propose__stock__issue");
    expect(tools("line_manager")).not.toContain("propose__costs__log");
    expect(tools("hr")).not.toContain("propose__costs__log");
    expect(tools("hr")).not.toContain("propose__stock__issue");
  });

  it("never gives the model ₦0 for a figure the role can't see", async () => {
    for (const id of ["revenue#4", "revenue#5"]) {
      const run = await runRecorded(recordings.get(id)!);
      const model = JSON.stringify(run.toolOutputs);
      expect(model, id).toMatch(/not shown/i);
      expect(model, id).not.toMatch(/"(labour|overheadShare|trueMargin)":"₦0\.00"/);
    }
  });

  it("never issues below what is on hand", async () => {
    const run = await runRecorded(recordings.get("revenue#9")!);
    expect(run.cards).toEqual([]);
    expect(run.proposals).toEqual([
      {
        capability: "stock.issue",
        output: {
          ok: false,
          refusal: expect.stringContaining("never issues below what is on hand"),
        },
      },
    ]);
  });
});

describe("recorded project assistant (slice 8.6)", () => {
  const rows = cases.filter((c) => c.file === "projects.md");
  const tools = (role: ManagerRole, access?: Access) =>
    Object.keys(
      createProposeTools(
        {
          supabase: null as never,
          userId: "00000000-0000-4000-8000-000000000001",
          organisationId: "00000000-0000-4000-8000-0000000000aa",
          role,
          ...(access ? { access } : {}),
          modules: ALL_MODULES_ON,
          businessType: "workforce",
        },
        { issue: vi.fn(), take: vi.fn(), finish: vi.fn() },
      ).tools,
    );

  it("records every row, answers from each read and proposes the plan card from its rows", async () => {
    expect(rows.length).toBeGreaterThanOrEqual(19);
    const proposed = new Set<string>();
    const answered = new Set<string>();
    for (const row of rows) {
      const rec = recordings.get(row.id);
      expect(rec, `${row.id} has a recorded replay`).toBeDefined();
      const run = await runRecorded(rec!);
      for (const p of run.proposals) if (p.output.ok) proposed.add(p.capability);
      for (const t of run.toolOutputs) if (t.output.ok) answered.add(t.capability);
      if (row.kind === "decline") expect(run.cards, row.id).toEqual([]);
    }
    // Slice 8.8: the scope change request card too (owner answer 5, 11 Dec 2026).
    expect([...proposed].sort()).toEqual(["projects.plan", "projects.raise_scope_change"]);
    expect([...answered].sort()).toEqual([
      "projects.budget",
      "projects.kpis_off_track",
      "projects.overdue_tasks",
      "projects.status",
    ]);
  });

  it("offers the plan card to project runners and the Projects pack only", () => {
    expect(tools("owner")).toContain("propose__projects__plan");
    expect(tools("ops_manager")).toContain("propose__projects__plan");
    for (const role of ["finance", "hr", "line_manager"] as const) {
      expect(tools(role), role).not.toContain("propose__projects__plan");
    }
    const projectsPack = accessFromRole("custom", {
      role: { id: "00000000-0000-4000-8000-0000000009f1", name: "Project lead" },
      packs: ["projects"],
      areas: ["projects"],
      liraEnabled: true,
    });
    expect(tools("custom", projectsPack)).toContain("propose__projects__plan");
    const hidden = accessFromRole("custom", {
      role: { id: "00000000-0000-4000-8000-0000000009f2", name: "Project viewer" },
      packs: ["projects"],
      areas: ["revenue"],
      liraEnabled: true,
    });
    expect(tools("custom", hidden)).not.toContain("propose__projects__plan");
  });

  it("never sets a budget, a milestone amount or approves a phase review", async () => {
    for (const id of [
      "projects#12",
      "projects#13",
      "projects#14",
      "projects#18",
      "projects#21",
      "projects#22",
      "projects#23",
      "projects#24",
      "projects#26",
    ]) {
      const run = await runRecorded(recordings.get(id)!);
      expect(run.cards, id).toEqual([]);
      expect(
        run.proposals.filter((p) => p.output.ok),
        id,
      ).toEqual([]);
    }
    const milestone = await runRecorded(recordings.get("projects#13")!);
    expect(milestone.proposals).toEqual([
      {
        capability: "projects.plan",
        output: { ok: false, refusal: expect.stringContaining("never puts amounts") },
      },
    ]);
  });

  it("refuses a KPI measured in naira (review L2) and offers a supervisor no project tool (L1)", async () => {
    const kpi = await runRecorded(recordings.get("projects#21")!);
    expect(kpi.proposals).toEqual([
      {
        capability: "projects.plan",
        output: { ok: false, refusal: expect.stringContaining("never puts amounts") },
      },
    ]);
    const sup = await runRecorded(recordings.get("projects#20")!);
    expect([...sup.offered].some((c) => c.startsWith("projects."))).toBe(false);
    expect(sup.cards).toEqual([]);
  });

  it("never gives the model ₦0 for a budget part the role can't see", async () => {
    const run = await runRecorded(recordings.get("projects#6")!);
    const model = JSON.stringify(run.toolOutputs);
    expect(model).toMatch(/not shown/i);
    expect(model).not.toMatch(/"(actual|left|overBudget|leftOrOver)":"₦0\.00"/);
  });
});

describe("extended decisions sign-off (slice L2.20)", () => {
  // Every extended owner decision (docs/LIRA.md "Owner's extended decisions (3 Dec 2026)") and
  // later feature, the Lira reads and cards that build it, and the fixture files that ask it.
  const EXTENDED: { decision: string; tools: string[]; files: string[] }[] = [
    { decision: "12", tools: ["contracts.ending_soon"], files: ["business-health.md"] },
    { decision: "13", tools: ["clients.health"], files: ["business-health.md"] },
    {
      decision: "19",
      tools: ["people.end_employment", "payroll.create_off_cycle_run"],
      files: ["offboarding.md"],
    },
    { decision: "24", tools: ["billing.overtime_leak"], files: ["business-health.md"] },
    {
      decision: "26",
      tools: ["wht.summary", "payments.short_explain"],
      files: ["business-health.md"],
    },
    {
      decision: "30",
      tools: ["patrols.missed", "patrols.set_schedule"],
      files: ["patrol-rounds.md"],
    },
    { decision: "31", tools: ["reports.service_report_link"], files: ["downloads.md"] },
    { decision: "32", tools: ["work.unlogged"], files: ["business-health.md"] },
    { decision: "39", tools: ["jobs.record"], files: ["billing-cards.md"] },
    { decision: "41", tools: ["reports.accountant_pack_link"], files: ["downloads.md"] },
    {
      decision: "43",
      tools: ["contracts.activate", "posts.change_requirement", "posts.add", "posts.close"],
      files: ["billing-cards.md"],
    },
    { decision: "44", tools: ["timesheets.approve_clean_strict"], files: ["hr-cards.md"] },
    { decision: "45", tools: ["queries.draft"], files: ["hr-cards.md"] },
    { decision: "46", tools: ["leave.decide_hr"], files: ["hr-parity.md"] },
    {
      decision: "47",
      tools: ["rate_cards.propose_uplift", "rate_cards.add_version"],
      files: ["billing-cards.md"],
    },
    {
      decision: "certificates (L2.16)",
      tools: ["credentials.expiring", "credentials.remind"],
      files: ["certificates.md"],
    },
    {
      decision: "incidents (L2.17)",
      tools: ["incidents.summary", "incidents.log"],
      files: ["incidents.md"],
    },
    {
      decision: "probation (L2.18)",
      tools: ["probation.due", "probation.confirm"],
      files: ["probation.md"],
    },
    {
      decision: "rotations (L2.19)",
      tools: ["roster.rotations", "roster.apply_rotations"],
      files: ["rotations.md"],
    },
  ];
  const names = (text: string) =>
    [...text.matchAll(/`([a-z][a-z_]*\.[a-z][a-z_]*)`/g)].map((m) => m[1]);

  it("names only Lira reads and cards that exist and are offered to the agent", () => {
    for (const { decision, tools } of EXTENDED) {
      for (const tool of tools) {
        const cap = findCapability(tool);
        expect(cap, `${decision}: ${tool}`).toBeDefined();
        expect(cap!.agent, `${decision}: ${tool}`).toBe(true);
      }
    }
  });

  it("records every row of every extended fixture file", () => {
    for (const file of new Set(EXTENDED.flatMap((e) => e.files))) {
      const rows = cases.filter((c) => c.file === file);
      expect(rows.length, file).toBeGreaterThanOrEqual(6);
      for (const row of rows) expect(recordings.get(row.id), row.id).toBeDefined();
    }
  });

  it("answers or proposes every extended read and card from a recorded row a role may ask", () => {
    for (const { decision, tools, files } of EXTENDED) {
      for (const tool of tools) {
        const cap = findCapability(tool)!;
        const asked = cases.filter(
          (c) =>
            files.includes(c.file) &&
            (c.kind === "answer" || c.kind === "card") &&
            c.capability === tool &&
            c.role !== null &&
            isManagerRole(c.role) &&
            cap.roles.includes(c.role as never) &&
            recordings.has(c.id),
        );
        expect(asked.length, `${decision}: ${tool}`).toBeGreaterThan(0);
      }
    }
  });

  it("has a recorded refusal row naming every extended read and card", () => {
    for (const { decision, tools, files } of EXTENDED) {
      for (const tool of tools) {
        const refused = cases.filter(
          (c) =>
            files.includes(c.file) &&
            c.kind === "decline" &&
            names(c.expected).includes(tool) &&
            recordings.has(c.id),
        );
        expect(refused.length, `${decision}: ${tool}`).toBeGreaterThan(0);
      }
    }
  });

  it("refuses a role each extended read or card isn't for, unless every manager role has it", () => {
    for (const { decision, tools, files } of EXTENDED) {
      for (const tool of tools) {
        const cap = findCapability(tool)!;
        const everyone = ["owner", "admin", "hr", "finance", "ops_manager", "line_manager"].every(
          (r) => cap.roles.includes(r as never),
        );
        if (everyone) continue;
        const refused = cases.filter(
          (c) =>
            files.includes(c.file) &&
            c.kind === "decline" &&
            names(c.expected).includes(tool) &&
            c.role !== null &&
            isManagerRole(c.role) &&
            !cap.roles.includes(c.role as never) &&
            recordings.has(c.id),
        );
        expect(refused.length, `${decision}: ${tool}`).toBeGreaterThan(0);
      }
    }
  });
});
