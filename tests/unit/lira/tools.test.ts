import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ALL_MODULES_ON } from "@/lib/modules";
import { canAccessHref } from "@/lib/nav";
import { CAPABILITIES, findCapability } from "@/server/capabilities/registry";
import type { Capability } from "@/server/capabilities/types";
import type { MutationContext } from "@/server/identity/mutate";
import { cleanResult, HIDDEN, isSensitiveKey, MAX_RESULT_CHARS } from "@/server/lira/clean";
import { LIRA_LINKS } from "@/server/lira/links";
import {
  capabilityForTool,
  createLiraToolbox,
  liraCapabilities,
  runLiraRead,
  toolNameFor,
  type LiraToolContext,
} from "@/server/lira/tools";

// The first test loads the whole capability registry.
vi.setConfig({ testTimeout: 60_000 });

const supabase = { marker: "the user's own client" } as unknown as MutationContext["supabase"];

function ctx(role: LiraToolContext["role"], modules = ALL_MODULES_ON): LiraToolContext {
  return {
    supabase,
    userId: "00000000-0000-4000-8000-000000000001",
    organisationId: "00000000-0000-4000-8000-0000000000aa",
    role,
    modules,
  };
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
