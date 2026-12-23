import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ALL_MODULES_ON, type BusinessType, type Modules } from "@/lib/modules";
import { canAccessHref, moduleForHref } from "@/lib/nav";
import { CAPABILITIES, findCapability } from "@/server/capabilities/registry";
import type { Capability } from "@/server/capabilities/types";
import type { MutationContext } from "@/server/identity/mutate";
import { cleanResult, HIDDEN, isSensitiveKey, MAX_RESULT_CHARS } from "@/server/lira/clean";
import { LIRA_LINKS } from "@/server/lira/links";
import { FIXTURE_COMPANIES } from "@/server/lira/eval/companies";
import {
  capabilityForTool,
  createLiraToolbox,
  hideIdLinks,
  idFreeHref,
  liraCapabilities,
  liraCapabilitiesFor,
  liraToolAvailability,
  READ_MODULE,
  runLiraRead,
  SITE_STAFF_READS,
  toolNameFor,
  type LiraToolContext,
} from "@/server/lira/tools";

// The first test loads the whole capability registry.
vi.setConfig({ testTimeout: 60_000 });

const supabase = { marker: "the user's own client" } as unknown as MutationContext["supabase"];

function ctx(
  role: LiraToolContext["role"],
  modules: Modules = ALL_MODULES_ON,
  businessType: BusinessType = "workforce",
): LiraToolContext {
  return {
    supabase,
    userId: "00000000-0000-4000-8000-000000000001",
    organisationId: "00000000-0000-4000-8000-0000000000aa",
    role,
    modules,
    businessType,
  };
}

const ALL_OFF: Modules = { shifts: false, people: false, payroll: false };

/** Slice 13.6: its page goes with Shifts, but who is offered the read is SITE_STAFF_READS' alone, as before. */
const NOT_BY_SCREEN = "company.attendance_settings";

/** The parts a read belongs to: its screen's, and READ_MODULE's. */
function partsOf(name: string): string[] {
  const screen = name === NOT_BY_SCREEN ? null : moduleForHref(LIRA_LINKS[name]!.href);
  return [screen, READ_MODULE[name]].filter((p): p is NonNullable<typeof p> => Boolean(p));
}

function withRead(name: string, read: Capability["read"]): Capability {
  const cap = findCapability(name);
  if (!cap) throw new Error(name);
  return { ...cap, read };
}

describe("Lira's tools", () => {
  it("are exactly the registry's manager reads the agent may use", () => {
    const expected = CAPABILITIES.filter(
      (c) => c.kind === "read" && c.agent && c.audience === "manager",
    ).map((c) => c.name);
    const tools = liraCapabilities().map((c) => c.name);
    expect(tools).toEqual(expected);
    expect(tools.length).toBeGreaterThanOrEqual(43);
    for (const c of liraCapabilities()) {
      expect(c.kind).toBe("read");
      expect(c.agent).toBe(true);
    }
  });

  it("never include a write, money, reveal or worker capability", () => {
    const names = new Set(liraCapabilities().map((c) => c.name));
    for (const c of CAPABILITIES) {
      if (c.kind !== "read" || !c.agent || c.audience !== "manager") {
        expect(names.has(c.name), c.name).toBe(false);
      }
    }
    expect(names.has("people.reveal_nin")).toBe(false);
    expect(names.has("clients.create")).toBe(false);
  });

  it("have provider-safe names that map back, a screen link and a JSON schema", () => {
    const toolbox = createLiraToolbox(ctx("owner"));
    for (const c of liraCapabilities()) {
      const name = toolNameFor(c.name);
      expect(name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
      expect(capabilityForTool(name)?.name).toBe(c.name);
      expect(LIRA_LINKS[c.name], c.name).toBeDefined();
      expect(LIRA_LINKS[c.name]!.href).toMatch(/^\/app(\/|$)/);
      expect(toolbox.tools[name], c.name).toBeDefined();
      // The provider receives a JSON schema for every tool's input.
      expect(() => z.toJSONSchema(c.input ?? z.object({}), { io: "input" }), c.name).not.toThrow();
    }
    expect(Object.keys(toolbox.tools)).toHaveLength(liraCapabilities().length);
  });
});

describe("every agent read has a screen", () => {
  it("LIRA_LINKS names a screen for every read with agent: true, and nothing else", () => {
    // A crew supervisor's reads (slice L2.21) link to the worker app instead: SUPERVISOR_LIRA_LINKS.
    const agentReads = CAPABILITIES.filter(
      (c) => c.kind === "read" && c.agent && c.audience === "manager",
    ).map((c) => c.name);
    expect(agentReads.filter((n) => !LIRA_LINKS[n])).toEqual([]);
    for (const name of Object.keys(LIRA_LINKS)) {
      const cap = findCapability(name);
      expect(cap?.kind, name).toBe("read");
      expect(cap?.agent, name).toBe(true);
      expect(LIRA_LINKS[name]!.href, name).toMatch(/^\/app(\/|$)/);
    }
  });

  it("classifies every read whose screen has no switch (a new one fails here, not open)", () => {
    // Reads under Clients, Collections, Invoices, Unbilled or Settings that belong to no part.
    // A new read with a switchless screen must be added here, to READ_MODULE or to
    // SITE_STAFF_READS, so a People or Payroll read is never offered with that part off.
    const NO_PART_READS = new Set([
      "ageing.summary",
      "billing.settings_summary",
      "clients.list",
      "clients.summary",
      "contract_documents.list",
      "contract_documents.summary",
      "contracts.list",
      "contracts.summary",
      "credit_notes.summary",
      "invoices.summary",
      "payments.summary",
      "sites.summary",
      "statements.summary",
      "unbilled.summary",
      // L2.3 composite reads: each of their sections checks its own read's part instead
      // (src/server/lira/reads/context.ts, tests/unit/lira/composite-reads.test.ts).
      "billing.cash_pipeline",
      "billing.readiness",
      "collections.call_list",
      "invoices.readiness",
      "lira.approvals_waiting",
      "lira.brief",
      // L2.10 reads: Clients and Collections have no switch; the health card's and work not
      // logged's sections check their own reads' parts (billing.overtime_leak is in READ_MODULE).
      "contracts.ending_soon",
      "clients.health",
      // Slice L2.13 (decision 47): a percent rate change worked out before its card.
      "rate_cards.propose_uplift",
      // Role parity ops manager: a client's contacts (names and roles only), Clients has no switch.
      "contacts.for_client",
      "wht.summary",
      "payments.short_explain",
      "work.unlogged",
      // Role parity owner and admin: Settings > Company details and Settings > Team belong to no part.
      "company.profile",
      "company.managers",
      // L2.12 downloads: Reports belongs to no part; each file's sections check their own parts.
      "reports.service_report_link",
      "reports.accountant_pack_link",
      // Slice 7.6: Revenue and Stores belong to no part; each source inside checks its area.
      "revenue.margins",
      "revenue.trend",
      "revenue.losers",
      "stock.low",
      // Slice 8.6: Projects belongs to no part (no module switch); the Projects area is checked.
      "projects.status",
      "projects.overdue_tasks",
      "projects.kpis_off_track",
      "projects.budget",
      // Slice 11.9: the guide. The checklists sit on Home and the help pages open to every manager
      // role; each step the checklists give is checked by the loaders Home's cards use.
      "setup.progress",
      "help.search",
    ]);
    const unclassified = liraCapabilities()
      .map((c) => c.name)
      .filter((n) => !moduleForHref(LIRA_LINKS[n]!.href))
      .filter((n) => !(n in READ_MODULE) && !SITE_STAFF_READS.has(n) && !NO_PART_READS.has(n));
    expect(unclassified).toEqual([]);
  });

  it("READ_MODULE and SITE_STAFF_READS name only Lira's reads", () => {
    const names = new Set(liraCapabilities().map((c) => c.name));
    for (const name of [...Object.keys(READ_MODULE), ...SITE_STAFF_READS]) {
      expect(names.has(name), name).toBe(true);
    }
  });
});

describe("payroll.inputs (L2.1)", () => {
  it("is offered to Lira, counts only, for owner, HR and finance", () => {
    const cap = findCapability("payroll.inputs")!;
    expect(cap.agent).toBe(true);
    expect([...cap.roles].sort()).toEqual(["finance", "hr", "owner", "super_admin"]);
    expect(liraCapabilities().map((c) => c.name)).toContain("payroll.inputs");
    expect(LIRA_LINKS["payroll.inputs"]?.href).toBe("/app/payroll");
  });

  it("is refused for a line manager without reading", async () => {
    const read = vi.fn(async () => ({ workers: 1 }));
    const out = await runLiraRead(ctx("line_manager"), withRead("payroll.inputs", read), {});
    expect(out.ok).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("the tool list is built for the company (L2.1)", () => {
  it("offers every read to a workforce company with everything on", () => {
    expect(liraCapabilitiesFor({ modules: ALL_MODULES_ON, businessType: "workforce" })).toEqual(
      liraCapabilities(),
    );
  });

  it("gives a services company with only invoicing on no roster, people, payroll or clock-in tools", () => {
    const offered = liraCapabilitiesFor({ modules: ALL_OFF, businessType: "services" }).map(
      (c) => c.name,
    );
    for (const name of offered) {
      expect(partsOf(name), name).toEqual([]);
      expect(SITE_STAFF_READS.has(name), name).toBe(false);
      expect(name).not.toMatch(/^(roster|team|attendance|patrols|payroll|timesheets|leave)\./);
    }
    for (const name of [
      "invoices.summary",
      "ageing.summary",
      "payments.summary",
      "statements.summary",
      "clients.summary",
      "unbilled.summary",
    ]) {
      expect(offered, name).toContain(name);
    }
    const toolbox = createLiraToolbox(ctx("owner", ALL_OFF, "services"));
    expect(Object.keys(toolbox.tools).sort()).toEqual(offered.map(toolNameFor).sort());
  });

  it("hides each part's reads when that part is off, and only those", () => {
    for (const part of ["shifts", "people", "payroll"] as const) {
      const modules = { ...ALL_MODULES_ON, [part]: false };
      const offered = new Set(
        liraCapabilitiesFor({ modules, businessType: "workforce" }).map((c) => c.name),
      );
      for (const c of liraCapabilities()) {
        expect(offered.has(c.name), `${part} off: ${c.name}`).toBe(!partsOf(c.name).includes(part));
      }
    }
  });

  it("offers clock-in, post and headcount reads to a services company only with Shifts on", () => {
    const people = { shifts: false, people: true, payroll: true };
    const names = (modules: Modules, businessType: BusinessType) =>
      liraCapabilitiesFor({ modules, businessType }).map((c) => c.name);
    for (const name of SITE_STAFF_READS) {
      expect(names(people, "services"), name).not.toContain(name);
      expect(names(people, "workforce"), name).toContain(name);
      expect(names(ALL_MODULES_ON, "services"), name).toContain(name);
    }
  });

  it("has the dispatcher refuse a read the company isn't offered, without reading", async () => {
    const read = vi.fn(async () => ({}));
    const services = ctx("owner", { shifts: false, people: true, payroll: true }, "services");
    expect(liraToolAvailability(findCapability("sites.without_geofence")!, services)).toBe(
      "not_applicable",
    );
    expect(await runLiraRead(services, withRead("sites.without_geofence", read), {})).toEqual({
      ok: false,
      refusal: "That doesn't apply to this company: it doesn't use Shifts.",
    });
    const noPayroll = ctx("owner", { shifts: true, people: true, payroll: false });
    expect(await runLiraRead(noPayroll, withRead("payout_matches.summary", read), {})).toEqual({
      ok: false,
      refusal: "That part of the app is switched off for this company.",
    });
    expect(read).not.toHaveBeenCalled();
  });

  it("gives each fixture company the tools its switches and business type allow", () => {
    const names = (id: string) =>
      liraCapabilitiesFor(FIXTURE_COMPANIES.find((c) => c.id === id)!).map((c) => c.name);
    expect(names("hospital")).toEqual(liraCapabilities().map((c) => c.name));
    expect(names("riders")).toEqual(liraCapabilities().map((c) => c.name));
    expect(names("retail")).not.toContain("payroll.inputs");
    expect(names("retail")).toContain("attendance.today_summary");
    expect(names("construction")).toContain("payroll.inputs");
    expect(names("construction")).toContain("team.summary");
    expect(names("construction")).not.toContain("roster.summary");
    expect(names("construction")).not.toContain("sites.without_geofence");
    expect(names("construction")).not.toContain("headcount.summary");
    expect(names("freelancer")).not.toContain("team.summary");
    expect(names("freelancer")).not.toContain("leave.setup_summary");
    expect(names("freelancer")).toContain("ageing.summary");
    // Fewer tokens: the freelancer's list is well under half the full one.
    expect(names("freelancer").length).toBeLessThan(liraCapabilities().length / 2);
  });
});

describe("runLiraRead", () => {
  it("calls the read with the person's own client and parsed input", async () => {
    const read = vi.fn(async () => ({ active: 12 }));
    const out = await runLiraRead(ctx("finance"), withRead("clients.summary", read), {});
    expect(out).toEqual({ ok: true, data: { active: 12 } });
    expect(read).toHaveBeenCalledWith(
      { supabase, organisationId: "00000000-0000-4000-8000-0000000000aa" },
      {},
    );
  });

  it("refuses a role the capability doesn't list, without reading", async () => {
    const read = vi.fn(async () => ({ net: 1 }));
    const out = await runLiraRead(ctx("admin"), withRead("payroll.run_summary", read), {});
    expect(out.ok).toBe(false);
    expect(!out.ok && out.refusal).toMatch(/^The Admin role can't see this\. .+ can\.$/);
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses a part the company has switched off", async () => {
    const read = vi.fn(async () => ({}));
    const out = await runLiraRead(
      ctx("owner", { shifts: false, people: true, payroll: true }),
      withRead("roster.summary", read),
      {},
    );
    expect(out).toEqual({
      ok: false,
      refusal: "That part of the app is switched off for this company.",
    });
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses input the capability's own schema rejects", async () => {
    const read = vi.fn(async () => ({}));
    const out = await runLiraRead(ctx("finance"), withRead("headcount.for_contract", read), {
      contractId: "not-a-uuid",
    });
    expect(out.ok).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses anything that isn't one of Lira's reads", async () => {
    const write = findCapability("clients.create")!;
    const out = await runLiraRead(ctx("owner"), write, {});
    expect(out).toEqual({ ok: false, refusal: "Lira can't use that." });
  });

  it("hides a failure's details from the model", async () => {
    const out = await runLiraRead(
      ctx("finance"),
      withRead("clients.summary", async () => {
        throw new Error("relation secret_table: Ngozi Eze 0123456789");
      }),
      {},
    );
    expect(out).toEqual({ ok: false, refusal: "That lookup didn't work just now." });
  });
});

describe("links", () => {
  it("lists the screens behind the reads that answered, once, that the role may open", async () => {
    const toolbox = createLiraToolbox(ctx("finance"), async (capability) =>
      capability.name === "payroll.rules_summary"
        ? { ok: false, refusal: "no" }
        : { ok: true, data: {} },
    );
    const exec = async (name: string) => {
      const t = toolbox.tools[toolNameFor(name)] as unknown as {
        execute: (input: unknown, opts: unknown) => Promise<unknown>;
      };
      await t.execute({}, { toolCallId: "x", messages: [] });
    };
    await exec("clients.summary");
    await exec("clients.list");
    await exec("payroll.rules_summary");
    expect(toolbox.links()).toEqual([{ href: "/app/clients", label: "Clients" }]);
  });

  it("leaves out a screen the role can't open", async () => {
    const toolbox = createLiraToolbox(ctx("line_manager"), async () => ({ ok: true, data: {} }));
    const t = toolbox.tools[toolNameFor("company.attendance_settings")] as unknown as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await t.execute({}, { toolCallId: "x", messages: [] });
    expect(toolbox.links()).toEqual([]);
  });
});

describe("record ids in links (slice 11.9 security review, Low 1)", () => {
  const CLIENT = "00000000-0000-4000-8000-0000000000c1";
  const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;

  it("cuts an href back to the path before its first id", () => {
    expect(idFreeHref(`/app/clients/${CLIENT}/sites/new`)).toBe("/app/clients");
    expect(idFreeHref(`/app/clients/${CLIENT}`)).toBe("/app/clients");
    expect(idFreeHref("/app/people/import")).toBe("/app/people/import");
  });

  it("hides ids in every href at any depth, and says whether it changed anything", () => {
    const raw = {
      next: { link: { href: `/app/clients/${CLIENT}/contracts/new`, label: "Add a contract" } },
      steps: [{ another_way: { href: "/app/people/new", label: "Add one person" } }],
    };
    const hidden = hideIdLinks(raw);
    expect(hidden.changed).toBe(true);
    expect(JSON.stringify(hidden.data)).not.toMatch(UUID);
    expect(hideIdLinks({ links: [{ href: "/app/people", label: "People" }] }).changed).toBe(false);
  });

  it("gives the model no id from setup.progress, and keeps the exact link for the button", async () => {
    const raw = {
      mode: "full",
      checklists: [
        {
          checklist: "setup",
          next: {
            title: "Add your first site",
            link: { href: `/app/clients/${CLIENT}/sites/new`, label: "Add your first site" },
          },
          steps: [
            {
              title: "Add your first site",
              link: { href: `/app/clients/${CLIENT}/sites/new`, label: "Add your first site" },
            },
          ],
        },
      ],
      links: [{ href: `/app/clients/${CLIENT}/sites/new`, label: "Add your first site" }],
    };
    const cap = withRead("setup.progress", async () => raw);
    const out = await runLiraRead(ctx("owner"), cap, {});
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(JSON.stringify(out.data)).not.toMatch(UUID);
    expect(out.buttons).toEqual([
      { href: `/app/clients/${CLIENT}/sites/new`, label: "Add your first site" },
    ]);

    // Through the toolbox: the model's result has no `buttons`, and the panel still gets the button.
    const toolbox = createLiraToolbox(ctx("owner"), async () => out);
    const t = toolbox.tools[toolNameFor("setup.progress")] as unknown as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    const given = await t.execute({}, { toolCallId: "x", messages: [] });
    expect(JSON.stringify(given)).not.toMatch(UUID);
    expect(given).not.toHaveProperty("buttons");
    expect(toolbox.links().map((l) => l.href)).toContain(`/app/clients/${CLIENT}/sites/new`);
  });
});

describe("Phase 6 links", () => {
  it("point at screens gated by the same roles as the reads", () => {
    expect(LIRA_LINKS["unbilled.summary"]?.href).toBe("/app/unbilled");
    expect(LIRA_LINKS["statements.summary"]?.href).toBe("/app/collections/statements");
    for (const role of ["owner", "admin", "finance"] as const) {
      expect(canAccessHref(role, "/app/collections/statements"), role).toBe(true);
      expect(canAccessHref(role, "/app/unbilled"), role).toBe(true);
    }
    for (const role of ["hr", "line_manager"] as const) {
      expect(canAccessHref(role, "/app/collections/statements"), role).toBe(false);
      expect(canAccessHref(role, "/app/unbilled"), role).toBe(false);
    }
    expect(canAccessHref("ops_manager", "/app/collections/statements")).toBe(false);
  });
});

describe("cleanResult", () => {
  it("hides personal numbers whatever their value, and keeps masked values and counts", () => {
    expect(
      cleanResult({
        nin: "12345678901",
        bvn: "22233344455",
        accountNumber: "0123456789",
        account_number_enc: "\\x0102",
        rsaPin: "PEN100012345678",
        pinHash: "abc",
        accountNumberMasked: "••••6789",
        last4: "6789",
        workersWithoutNin: 3,
        hasBvn: true,
        name: "Ngozi Eze",
      }),
    ).toEqual({
      nin: HIDDEN,
      bvn: HIDDEN,
      accountNumber: HIDDEN,
      account_number_enc: HIDDEN,
      rsaPin: HIDDEN,
      pinHash: HIDDEN,
      accountNumberMasked: "••••6789",
      last4: "6789",
      workersWithoutNin: 3,
      hasBvn: true,
      name: "Ngozi Eze",
    });
  });

  it("formats kobo as naira at this edge, so the model never does money maths", () => {
    expect(
      cleanResult({
        netKobo: 74525000,
        gross_kobo: "96000000",
        totals: [{ amountKobo: 123n }],
        workers: 6,
      }),
    ).toEqual({
      net: "₦745,250.00",
      gross: "₦960,000.00",
      totals: [{ amount: "₦1.23" }],
      workers: 6,
    });
  });

  it("keeps the kobo key when the plain name is taken", () => {
    expect(cleanResult({ net: "x", netKobo: 100 })).toEqual({ net: "x", netKobo: "₦1.00" });
  });

  it("cuts a long result with a note", () => {
    const big = { rows: Array.from({ length: 2000 }, (_, i) => ({ i, name: `Worker ${i}` })) };
    const out = cleanResult(big) as { partial: boolean; json: string };
    expect(out.partial).toBe(true);
    expect(out.json.length).toBe(MAX_RESULT_CHARS);
  });

  it("hides contact details and 10- or 11-digit numbers under any key", () => {
    expect(
      cleanResult({
        primaryBillingEmail: "accounts@coastline.ng",
        phone: "0803 555 0101",
        dateOfBirth: "1990-01-01",
        tin: "12345678-0001",
        nhfNumber: "N123",
        note: "08035550101",
        reference: "12345678901",
        bankAccount: "0123456789",
        ninMasked: "12345678901",
        accountLast4: "••••6789",
        missingBillingEmail: 2,
        date: "2026-11-20",
        primaryBillingEmailMissing: null,
      }),
    ).toEqual({
      primaryBillingEmail: HIDDEN,
      phone: HIDDEN,
      dateOfBirth: HIDDEN,
      tin: HIDDEN,
      nhfNumber: HIDDEN,
      note: HIDDEN,
      reference: HIDDEN,
      bankAccount: HIDDEN,
      ninMasked: HIDDEN,
      accountLast4: "••••6789",
      missingBillingEmail: 2,
      date: "2026-11-20",
      primaryBillingEmailMissing: null,
    });
  });

  it("formats large kobo strings before the personal-number check", () => {
    expect(cleanResult({ totalKobo: "12345678901" })).toEqual({ total: "₦123,456,789.01" });
  });

  it("names sensitive keys by word, not by substring", () => {
    expect(isSensitiveKey("pinned")).toBe(false);
    expect(isSensitiveKey("tokens")).toBe(false);
    expect(isSensitiveKey("pin")).toBe(true);
    expect(isSensitiveKey("resetToken")).toBe(true);
    expect(isSensitiveKey("rsa_pin")).toBe(true);
  });
});
