import { describe, expect, it, vi } from "vitest";

import { ALL_MODULES_ON } from "@/lib/modules";
import { liraInstructions } from "@/server/lira/prompt";
import type { MutationContext } from "@/server/identity/mutate";
import { createLiraToolbox, toolNameFor, type LiraToolContext } from "@/server/lira/tools";

// The first test loads the whole capability registry.
vi.setConfig({ testTimeout: 60_000 });

/**
 * Slice 11.8: in Simple mode the links under Lira's answers leave out the screens the menu hides
 * (Costs, Stores, Overhead), and the prompt says not to suggest them. Only the offer changes: the
 * reads stay allowed by role and area, and Full mode is exactly as before.
 */

const supabase = { marker: "the user's own client" } as unknown as MutationContext["supabase"];

function ctx(appMode?: "simple" | "full"): LiraToolContext {
  return {
    supabase,
    userId: "00000000-0000-4000-8000-000000000001",
    organisationId: "00000000-0000-4000-8000-0000000000aa",
    role: "owner",
    modules: ALL_MODULES_ON,
    businessType: "workforce",
    ...(appMode ? { appMode } : {}),
  };
}

async function linksAfter(context: LiraToolContext, reads: string[]) {
  const toolbox = createLiraToolbox(context, async () => ({ ok: true, data: {} }));
  for (const name of reads) {
    const t = toolbox.tools[toolNameFor(name)] as unknown as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    expect(t, name).toBeDefined();
    await t.execute({}, { toolCallId: "x", messages: [] });
  }
  return toolbox.links();
}

describe("Lira's links in Simple mode", () => {
  const READS = ["clients.summary", "revenue.margins", "stock.low"];

  it("leave out Costs and Stores but keep the rest, Money overview included", async () => {
    expect(await linksAfter(ctx("simple"), READS)).toEqual([
      { href: "/app/clients", label: "Clients" },
      { href: "/app/revenue", label: "Money overview" },
    ]);
  });

  it("are unchanged in Full mode and when the mode isn't given", async () => {
    const expected = [
      { href: "/app/clients", label: "Clients" },
      { href: "/app/revenue", label: "Money overview" },
      { href: "/app/stores", label: "Stores" },
    ];
    expect(await linksAfter(ctx("full"), READS)).toEqual(expected);
    expect(await linksAfter(ctx(), READS)).toEqual(expected);
  });

  it("still offers the read itself (the tool list is by role and area, not by mode)", () => {
    const simple = Object.keys(createLiraToolbox(ctx("simple")).tools).sort();
    const full = Object.keys(createLiraToolbox(ctx("full")).tools).sort();
    expect(simple).toEqual(full);
    expect(simple).toContain(toolNameFor("revenue.margins"));
  });
});

describe("Lira's prompt in Simple mode", () => {
  const base = { role: "owner" as const, companyName: "Acme", today: "2026-12-21" };

  it("adds one line only for Simple", () => {
    const full = liraInstructions({ ...base, appMode: "full" });
    const none = liraInstructions(base);
    const simple = liraInstructions({ ...base, appMode: "simple" });
    expect(none).toBe(full);
    expect(simple).not.toBe(full);
    expect(simple.split("\n")).toHaveLength(full.split("\n").length + 1);
    expect(simple).toContain("keeps its menu simple");
    expect(simple).toContain("never say they are switched off");
    expect(full).not.toContain("keeps its menu simple");
  });
});
