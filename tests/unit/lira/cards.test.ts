/**
 * Lira's confirmation cards (slice L2.2, docs/LIRA.md "How a card works"): which capabilities
 * may be cards, the propose path (role, module, schema, preview, stored card) and the confirm
 * path (a tampered, unknown, expired or reused card is refused; the stored input runs once).
 * The database side of single use and the `lira` channel is in tests/rls/lira-cards.test.ts.
 */
import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { LIRA_CARD_TOKEN } from "@/lib/lira";
import { ALL_MODULES_ON } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import { CAPABILITIES, findCapability } from "@/server/capabilities/registry";
import { MutationError } from "@/server/identity/mutate";
import {
  LIRA_CARDS,
  canonicalJson,
  cardCapabilities,
  confirmCard,
  createProposeTools,
  formStyle,
  isCardCapability,
  proposeCard,
  proposeToolName,
  sha256Hex,
} from "@/server/lira/cards";
import type { LiraToolContext } from "@/server/lira/tools";
import type { CardStore } from "@/server/supabase/lira-cards";

import { sourceFiles } from "../helpers/source-files";

vi.setConfig({ testTimeout: 60_000 });

const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000001";
const CARD = "00000000-0000-4000-8000-0000000000cc";

function ctx(role: ManagerRole, supabase: unknown = null): LiraToolContext {
  return {
    supabase: supabase as LiraToolContext["supabase"],
    userId: USER,
    organisationId: ORG,
    role,
    modules: ALL_MODULES_ON,
    businessType: "workforce",
  };
}

function fakeStore(overrides: Partial<CardStore> = {}) {
  const calls: { op: string; args: unknown }[] = [];
  const store: CardStore = {
    issue: async (card) => {
      calls.push({ op: "issue", args: card });
      return { ok: true, id: CARD };
    },
    take: async (claim) => {
      calls.push({ op: "take", args: claim });
      return { ok: false, reason: "not_found" };
    },
    finish: async (cardId, outcome) => {
      calls.push({ op: "finish", args: { cardId, outcome } });
    },
    ...overrides,
  };
  return { store, calls };
}

const QUICK_ADD = {
  name: "Coastline Logistics",
  billingEmail: "accounts@coastline.ng",
  siteName: "Apapa Warehouse 3",
};

describe("which capabilities can be cards", () => {
  it("are exactly the first cards for decisions 4, 11 and 42", () => {
    expect(
      cardCapabilities()
        .map((c) => c.name)
        .sort(),
    ).toEqual(
      [
        "clients.create",
        "clients.quick_add",
        "clients.update",
        "company.set_modules",
        "contacts.add",
        "invoices.draft_from_unbilled",
        "invoices.refresh_draft",
        "sites.create",
      ].sort(),
    );
  });

  it("only agent writes of kind write with a preview, never money, and the spec the registry names", () => {
    for (const name of Object.keys(LIRA_CARDS)) {
      const c = findCapability(name)!;
      expect(c, name).toBeDefined();
      expect(c.agent, name).toBe(true);
      expect(c.kind, name).toBe("write");
      expect(typeof c.preview, name).toBe("function");
      expect(c.input, name).toBe(LIRA_CARDS[name]!.spec.schema);
      expect(c.roles, name).toEqual(
        LIRA_CARDS[name]!.spec.roles.filter((r: string) => r !== "worker"),
      );
    }
    for (const c of CAPABILITIES) {
      if (c.kind === "money" || !c.agent || c.kind === "read")
        expect(isCardCapability(c), c.name).toBe(false);
    }
  });

  it("refuses a capability whose agent flag is off, even with a spec listed", () => {
    const c = findCapability("clients.quick_add")!;
    expect(isCardCapability({ ...c, agent: false })).toBe(false);
    expect(isCardCapability({ ...c, kind: "money" })).toBe(false);
    expect(isCardCapability({ ...c, preview: undefined })).toBe(false);
  });
});

describe("propose", () => {
  it("offers only the cards the person's role could make", () => {
    const { store } = fakeStore();
    const ops = Object.keys(createProposeTools(ctx("ops_manager"), store).tools);
    const finance = Object.keys(createProposeTools(ctx("finance"), store).tools);
    expect(ops).toContain(proposeToolName("clients.quick_add"));
    expect(finance).not.toContain(proposeToolName("clients.quick_add"));
    expect(finance).toContain(proposeToolName("contacts.add"));
    // No confirm tool exists, for any role.
    for (const role of [
      "owner",
      "admin",
      "hr",
      "finance",
      "ops_manager",
      "line_manager",
    ] as const) {
      const names = Object.keys(createProposeTools(ctx(role), store).tools);
      expect(
        names.every((n) => n.startsWith("propose__")),
        role,
      ).toBe(true);
    }
  });

  it("previews and stores the card, bound to person and company, with the input's hash", async () => {
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("ops_manager"),
      findCapability("clients.quick_add")!,
      QUICK_ADD,
      store,
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.summary).toBe("Adds Coastline Logistics with 1 contact and 1 site.");
    expect(out.card.title).toBe("Add a client");
    expect(out.card.token).toMatch(LIRA_CARD_TOKEN);
    expect(out.card.token.startsWith(`${CARD}.`)).toBe(true);
    const issued = calls[0]!.args as Record<string, unknown>;
    expect(issued).toMatchObject({
      organisationId: ORG,
      userId: USER,
      capability: "clients.quick_add",
      input: QUICK_ADD,
      inputSha256: sha256Hex(canonicalJson(QUICK_ADD)),
    });
    // Only the hash of the token's secret is stored.
    const secret = out.card.token.split(".")[1]!;
    expect(issued.tokenSha256).toBe(createHash("sha256").update(secret, "utf8").digest("hex"));
  });

  it("refuses a role outside the capability's roles before any preview or card", async () => {
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("finance"),
      findCapability("clients.quick_add")!,
      QUICK_ADD,
      store,
    );
    expect(out).toMatchObject({ ok: false });
    expect(!out.ok && out.refusal).toContain("can't make this change");
    expect(calls).toEqual([]);
  });

  it("refuses input its schema refuses, and money capabilities", async () => {
    const { store, calls } = fakeStore();
    const bad = await proposeCard(
      ctx("ops_manager"),
      findCapability("clients.quick_add")!,
      { name: "", billingEmail: "not-an-email" },
      store,
    );
    expect(bad.ok).toBe(false);
    const money = await proposeCard(
      ctx("owner"),
      findCapability("invoices.add_manual_line")!,
      {},
      store,
    );
    expect(money).toEqual({ ok: false, refusal: "Lira can't offer that change." });
    expect(calls).toEqual([]);
  });

  it("caps the cards in one answer and tells the model nothing changed", async () => {
    const { store } = fakeStore();
    const proposals = createProposeTools(ctx("ops_manager"), store);
    const t = proposals.tools[proposeToolName("clients.quick_add")]!;
    const run = (input: unknown) =>
      t.execute!(input as never, { toolCallId: "x", messages: [] } as never) as Promise<unknown>;
    const first = (await run(QUICK_ADD)) as { ok: boolean; data: Record<string, unknown> };
    expect(first.ok).toBe(true);
    expect(JSON.stringify(first.data)).not.toContain("accounts@coastline.ng");
    expect(first.data.note).toContain("Nothing has changed");
    await run({ ...QUICK_ADD, name: "Two" });
    await run({ ...QUICK_ADD, name: "Three" });
    expect(await run({ ...QUICK_ADD, name: "Four" })).toMatchObject({ ok: false });
    expect(proposals.cards()).toHaveLength(3);
  });

  it("turns parts of the app on only, keeping the switches not mentioned", async () => {
    const supabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { shifts_enabled: true, people_enabled: false, payroll_enabled: false },
              error: null,
            }),
          }),
        }),
      }),
    };
    const { store, calls } = fakeStore();
    const cap = findCapability("company.set_modules")!;
    const on = await proposeCard(
      ctx("owner", supabase),
      cap,
      { people: true, payroll: true },
      store,
    );
    expect(on.ok).toBe(true);
    expect((calls[0]!.args as { input: unknown }).input).toEqual({
      shifts: "on",
      people: "on",
      payroll: "on",
    });
    const off = await proposeCard(ctx("owner", supabase), cap, { shifts: false }, store);
    expect(off).toMatchObject({ ok: false });
    expect(!off.ok && off.refusal).toContain("only turn parts of the app on");
  });

  it("writes form-style input the screens' schemas read", () => {
    expect(formStyle({ a: true, b: false, c: 30, d: ["x", "y"], e: null, f: "t" })).toEqual({
      a: "on",
      b: "",
      c: "30",
      d: "x,y",
      f: "t",
    });
  });
});

describe("confirm", () => {
  const session = { userId: USER, organisationId: ORG, role: "ops_manager" as const };
  const secret = "s".repeat(43);
  const token = `${CARD}.${secret}`;

  it("refuses a tampered token without asking the store", async () => {
    const { store, calls } = fakeStore();
    const run = vi.fn();
    for (const bad of ["", "abc", `${CARD}.short`, `${CARD}.${secret}x`, `not-a-uuid.${secret}`]) {
      const out = await confirmCard(session, bad, { store, run });
      expect(out, bad).toEqual({
        ok: false,
        message: "That card can't be confirmed. Ask Lira again.",
      });
    }
    expect(calls).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses an unknown, expired or used card, and runs nothing", async () => {
    for (const [reason, message] of [
      ["not_found", "That card can't be confirmed. Ask Lira again."],
      ["expired", "That card has expired. Ask Lira again for a fresh one."],
      ["used", "That card was already used."],
    ] as const) {
      const { store } = fakeStore({ take: async () => ({ ok: false, reason }) });
      const run = vi.fn();
      expect(await confirmCard(session, token, { store, run })).toEqual({ ok: false, message });
      expect(run).not.toHaveBeenCalled();
    }
  });

  it("refuses a stored input that doesn't match its hash", async () => {
    const { store, calls } = fakeStore({
      take: async () => ({
        ok: true,
        capability: "clients.quick_add",
        input: { ...QUICK_ADD, name: "Changed" },
        inputSha256: sha256Hex(canonicalJson(QUICK_ADD)),
      }),
    });
    const run = vi.fn();
    const out = await confirmCard(session, token, { store, run });
    expect(out.ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(calls.at(-1)).toEqual({ op: "finish", args: { cardId: CARD, outcome: "refused" } });
  });

  it("runs the stored input once through the screen's spec, with a server-only arm token", async () => {
    const { store, calls } = fakeStore({
      take: async (claim) => {
        calls.push({ op: "take", args: claim });
        return {
          ok: true,
          capability: "clients.quick_add",
          input: QUICK_ADD,
          inputSha256: sha256Hex(canonicalJson(QUICK_ADD)),
        };
      },
    });
    const run = vi.fn(async () => ({ id: "00000000-0000-4000-8000-0000000000dd" }));
    const out = await confirmCard(session, token, { store, run });
    expect(out).toMatchObject({
      ok: true,
      message: "Client added.",
      link: { href: "/app/clients/00000000-0000-4000-8000-0000000000dd" },
    });
    const claim = calls[0]!.args as Record<string, string>;
    expect(claim).toMatchObject({ cardId: CARD, organisationId: ORG, userId: USER });
    expect(claim.tokenSha256).toBe(sha256Hex(secret));
    expect(run).toHaveBeenCalledTimes(1);
    const [spec, input, arm] = run.mock.calls[0] as unknown as [unknown, unknown, string];
    expect(spec).toBe(LIRA_CARDS["clients.quick_add"]!.spec);
    expect(input).toEqual(QUICK_ADD);
    expect(sha256Hex(arm)).toBe(claim.armSha256);
    expect(arm).not.toContain(secret);
    expect(calls.at(-1)).toEqual({ op: "finish", args: { cardId: CARD, outcome: "done" } });
  });

  it("says why the change was refused, and finishes the card", async () => {
    const { store, calls } = fakeStore({
      take: async () => ({
        ok: true,
        capability: "clients.quick_add",
        input: QUICK_ADD,
        inputSha256: sha256Hex(canonicalJson(QUICK_ADD)),
      }),
    });
    const run = vi.fn(async () => {
      throw new MutationError("invalid", "Check the highlighted fields.", {
        name: "A client with this name already exists.",
      });
    });
    expect(await confirmCard(session, token, { store, run })).toEqual({
      ok: false,
      message: "A client with this name already exists.",
    });
    expect(calls.at(-1)).toEqual({ op: "finish", args: { cardId: CARD, outcome: "refused" } });
  });
});

describe("the card store", () => {
  it("is the one Lira file that reaches the secret key, and calls only the card functions", () => {
    const store = sourceFiles().find(({ file }) => file === "src/server/supabase/lira-cards.ts")!;
    expect(store).toBeDefined();
    expect(store.text).not.toMatch(/\.from\(/);
    const rpcs = [...store.text.matchAll(/\.rpc\("([a-z_]+)"/g)].map((m) => m[1]).sort();
    expect(rpcs).toEqual(["lira_card_finish", "lira_card_issue", "lira_card_take"]);
  });

  it("is never imported by browser code", () => {
    const offenders = sourceFiles()
      .filter(({ text }) => /supabase\/lira-cards/.test(text))
      .map(({ file }) => file)
      .filter((file) => !file.startsWith("src/server/") && !file.startsWith("tests/"));
    expect(offenders).toEqual([]);
  });
});
