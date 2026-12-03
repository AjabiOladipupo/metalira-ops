/**
 * Lira's confirmation cards (slice L2.2, docs/LIRA.md "How a card works"): which capabilities
 * may be cards, the propose path (role, module, schema, preview, stored card) and the confirm
 * path (a tampered, unknown, expired or reused card is refused; the stored input runs once).
 * The database side of single use and the `lira` channel is in tests/rls/lira-cards.test.ts.
 */
import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

// The figures a draft card pins (slice L2.2 money review): planned and re-priced by the invoice
// module's own tested functions, replaced here so the card path's checks can be tested alone.
const plans = vi.hoisted(() => ({ planDrafts: vi.fn(), refreshPlan: vi.fn() }));
vi.mock("@/server/business/invoicing/invoices", async (original) => ({
  ...(await original<typeof import("@/server/business/invoicing/invoices")>()),
  planDrafts: plans.planDrafts,
  refreshPlan: plans.refreshPlan,
}));

import { LIRA_CARD_TOKEN } from "@/lib/lira";
import { ALL_MODULES_ON } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import { CAPABILITIES, findCapability } from "@/server/capabilities/registry";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { MutationError } from "@/server/identity/mutate";
import {
  LIRA_CARDS,
  PIN_KEY,
  type ConfirmDeps,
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

const SHA_STORED = "a".repeat(64);
const SHA_MODEL = "b".repeat(64);
const PIN_1 = "c".repeat(64);
const PIN_2 = "d".repeat(64);
const INVOICE = "00000000-0000-4000-8000-0000000000ee";
const CLIENT_ID = "00000000-0000-4000-8000-0000000000c1";

/** A capability with its preview replaced (the card path's own checks still run). */
function withPreview(name: string, preview: CapabilityPreview) {
  return { ...findCapability(name)!, preview: async () => preview };
}

/** A Supabase stand-in that answers one `maybeSingle()` read. */
function oneRow(data: unknown, error: unknown = null) {
  const builder: Record<string, unknown> = {};
  for (const m of ["select", "eq"]) builder[m] = () => builder;
  builder.maybeSingle = async () => ({ data, error });
  return { from: () => builder };
}

/** Runs the spec Confirm hands over, as mutate() would after its own checks. */
function runSpec(supabase: unknown = {}): ConfirmDeps["run"] {
  return async (spec, input) =>
    spec.run({
      supabase,
      userId: USER,
      organisationId: ORG,
      role: "owner",
      data: spec.schema.parse(input),
    } as never);
}

function takes(capability: string, input: Record<string, unknown>) {
  return fakeStore({
    take: async () => ({
      ok: true,
      capability,
      input,
      inputSha256: sha256Hex(canonicalJson(input)),
    }),
  });
}

const DRAFTS_PREVIEW: CapabilityPreview = {
  summary: "Drafts 1 invoice for ₦642,312.50 including VAT. Nothing is posted or sent.",
  changes: [{ label: "Total", after: "₦642,312.50" }],
};

describe("what a card shows is what Confirm writes", () => {
  beforeEach(() => {
    plans.planDrafts.mockReset();
    plans.refreshPlan.mockReset();
  });

  it("refuses a field the card doesn't show: an injected billingTermsDays on a quick add", async () => {
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("ops_manager"),
      findCapability("clients.quick_add")!,
      { ...QUICK_ADD, billingTermsDays: 90 },
      store,
    );
    expect(out).toEqual({
      ok: false,
      refusal: 'Lira can\'t set "billingTermsDays" on this card. Make that change on the screen.',
    });
    expect(calls).toEqual([]);
  });

  it("adds a row for every set field its preview leaves out (new client terms, contact phone)", async () => {
    const { store } = fakeStore();
    const client = await proposeCard(
      ctx("ops_manager"),
      findCapability("clients.create")!,
      { name: "Coastline Logistics", billingTermsDays: 90, tin: "12345678-0001" },
      store,
    );
    expect(client.ok && client.card.changes).toEqual(
      expect.arrayContaining([
        { label: "Payment terms (days)", after: "90" },
        { label: "TIN", after: "12345678-0001" },
      ]),
    );
    const contact = await proposeCard(
      ctx("ops_manager"),
      withPreview("contacts.add", {
        summary: "Adds Kemi Lawal as the primary approver contact.",
        changes: [{ label: "Approver contact", after: "Kemi Lawal (kemi@greenfield.ng), primary" }],
      }),
      {
        clientId: CLIENT_ID,
        name: "Kemi Lawal",
        email: "kemi@greenfield.ng",
        phone: "0803 555 0101",
        role: "approver",
      },
      store,
    );
    expect(contact.ok && contact.card.changes.at(-1)).toEqual({
      label: "Phone",
      after: "0803 555 0101",
    });
  });

  it("never shortens a value: a value too long to show refuses the card", async () => {
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("ops_manager"),
      withPreview("clients.quick_add", {
        summary: "Adds a client.",
        changes: [{ label: "Client", after: "x".repeat(201) }],
      }),
      QUICK_ADD,
      store,
    );
    expect(out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("too long to show in full"),
    });
    expect(calls).toEqual([]);
  });

  it("refuses more rows than a card holds, except invoice drafts, which say how many more", async () => {
    const rows = Array.from({ length: 35 }, (_, i) => ({ label: `Row ${i}`, after: "₦1.00" }));
    const { store } = fakeStore();
    const client = await proposeCard(
      ctx("ops_manager"),
      withPreview("clients.quick_add", { summary: "Adds a client.", changes: rows }),
      QUICK_ADD,
      store,
    );
    expect(client).toMatchObject({ ok: false, refusal: expect.stringContaining("too many rows") });

    plans.planDrafts.mockResolvedValue({ drafts: [{ inputsSha256: PIN_1 }] });
    const drafts = await proposeCard(
      ctx("finance"),
      withPreview("invoices.draft_from_unbilled", {
        summary: "Drafts 35 invoices.",
        changes: rows,
      }),
      { upTo: "2026-10-31", clientIds: [CLIENT_ID] },
      store,
    );
    expect(drafts.ok).toBe(true);
    if (!drafts.ok) return;
    expect(drafts.card.changes).toHaveLength(30);
    expect(drafts.card.changes.at(-1)).toEqual({ label: "And 6 more invoices", after: "" });
  });
});

describe("invoice draft cards", () => {
  beforeEach(() => {
    plans.planDrafts.mockReset();
    plans.refreshPlan.mockReset();
  });

  it("refuses billing a running period early: the reason is the person's own, on the screen", async () => {
    const { store, calls } = fakeStore();
    for (const extra of [{ billToToday: true }, { reason: "Client asked for it" }]) {
      const out = await proposeCard(
        ctx("finance"),
        withPreview("invoices.draft_from_unbilled", DRAFTS_PREVIEW),
        { upTo: "2026-10-31", clientIds: [CLIENT_ID], ...extra },
        store,
      );
      expect(out).toMatchObject({
        ok: false,
        refusal: expect.stringContaining("Lira can't bill a period that is still running"),
      });
    }
    expect(calls).toEqual([]);
  });

  it("pins the drafts' priced inputs; Confirm refuses when the figures changed", async () => {
    plans.planDrafts.mockResolvedValue({
      drafts: [{ inputsSha256: PIN_2 }, { inputsSha256: PIN_1 }],
    });
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("finance"),
      withPreview("invoices.draft_from_unbilled", DRAFTS_PREVIEW),
      { upTo: "2026-10-31", clientIds: [CLIENT_ID] },
      store,
    );
    expect(out.ok).toBe(true);
    const input = (calls[0]!.args as { input: Record<string, unknown> }).input;
    expect(input).toEqual({
      upTo: "2026-10-31",
      clientIds: CLIENT_ID,
      [PIN_KEY]: sha256Hex(`${PIN_1},${PIN_2}`),
    });

    // More work was approved before the click: the plan's inputs differ.
    plans.planDrafts.mockResolvedValue({ drafts: [{ inputsSha256: PIN_1 }] });
    const taken = takes("invoices.draft_from_unbilled", input);
    const run = runSpec();
    const confirm = await confirmCard(
      { userId: USER, organisationId: ORG, role: "finance" },
      `${CARD}.${"s".repeat(43)}`,
      { store: taken.store, run },
    );
    expect(confirm).toEqual({ ok: false, message: "The figures changed. Ask Lira again." });
    expect(taken.calls.at(-1)).toEqual({
      op: "finish",
      args: { cardId: CARD, outcome: "refused" },
    });
  });

  it("refresh: drops a hash the model sent and pins the stored draft's", async () => {
    plans.refreshPlan.mockResolvedValue({ priced: { inputsSha256: PIN_1 } });
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("ops_manager", oneRow({ inputs_sha256: SHA_STORED })),
      withPreview("invoices.refresh_draft", DRAFTS_PREVIEW),
      { invoiceId: INVOICE, expectedSha: SHA_MODEL },
      store,
    );
    expect(out.ok).toBe(true);
    expect((calls[0]!.args as { input: unknown }).input).toEqual({
      invoiceId: INVOICE,
      expectedSha: SHA_STORED,
      [PIN_KEY]: PIN_1,
    });
    expect(plans.refreshPlan).toHaveBeenCalledWith(expect.anything(), INVOICE, SHA_STORED);
  });

  it("refresh: refuses a posted or discarded invoice, or a failed read, before any card", async () => {
    const { store, calls } = fakeStore();
    const gone = await proposeCard(
      ctx("ops_manager", oneRow(null)),
      withPreview("invoices.refresh_draft", DRAFTS_PREVIEW),
      { invoiceId: INVOICE },
      store,
    );
    expect(gone).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("posted or discarded"),
    });
    const failed = await proposeCard(
      ctx("ops_manager", oneRow(null, { code: "XX000" })),
      withPreview("invoices.refresh_draft", DRAFTS_PREVIEW),
      { invoiceId: INVOICE },
      store,
    );
    expect(failed).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("couldn't be read"),
    });
    expect(calls).toEqual([]);
    expect(plans.refreshPlan).not.toHaveBeenCalled();
  });

  it("refresh: Confirm refuses a draft changed, posted or discarded after the card was made", async () => {
    const input = { invoiceId: INVOICE, expectedSha: SHA_STORED, [PIN_KEY]: PIN_1 };
    for (const message of [
      "Someone changed this draft while you were looking at it. Reload it and check again.",
      "This invoice is posted and never changes. Credit it instead.",
      "This draft was discarded.",
    ]) {
      // The invoice module's draftHead refuses these (tested with the invoice module).
      plans.refreshPlan.mockRejectedValueOnce(new MutationError("invalid", message));
      const taken = takes("invoices.refresh_draft", input);
      const run = runSpec();
      const out = await confirmCard(
        { userId: USER, organisationId: ORG, role: "owner" },
        `${CARD}.${"s".repeat(43)}`,
        { store: taken.store, run },
      );
      expect(out).toEqual({ ok: false, message });
      expect(plans.refreshPlan).toHaveBeenLastCalledWith(expect.anything(), INVOICE, SHA_STORED);
    }
    // Re-priced differently since the card: refused too.
    plans.refreshPlan.mockResolvedValueOnce({ priced: { inputsSha256: PIN_2 } });
    const taken = takes("invoices.refresh_draft", input);
    const out = await confirmCard(
      { userId: USER, organisationId: ORG, role: "owner" },
      `${CARD}.${"s".repeat(43)}`,
      { store: taken.store, run: runSpec() },
    );
    expect(out).toEqual({ ok: false, message: "The figures changed. Ask Lira again." });
  });

  it("refuses a pinned card whose stored pin is missing", async () => {
    const taken = takes("invoices.refresh_draft", { invoiceId: INVOICE, expectedSha: SHA_STORED });
    const run = vi.fn();
    const out = await confirmCard(
      { userId: USER, organisationId: ORG, role: "owner" },
      `${CARD}.${"s".repeat(43)}`,
      { store: taken.store, run },
    );
    expect(out.ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("client update cards", () => {
  it("Confirm refuses when the client changed after the card was made", async () => {
    const row = { name: "Coastline", legal_name: null, tin: null, status: "active" };
    const input = {
      clientId: CLIENT_ID,
      name: "Coastline Logistics",
      [PIN_KEY]: sha256Hex(canonicalJson(row)),
    };
    const taken = takes("clients.update", input);
    const out = await confirmCard(
      { userId: USER, organisationId: ORG, role: "owner" },
      `${CARD}.${"s".repeat(43)}`,
      { store: taken.store, run: runSpec(oneRow({ ...row, tin: "12345678-0001" })) },
    );
    expect(out).toEqual({
      ok: false,
      message: "That client changed since the card was made. Ask Lira again.",
    });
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
