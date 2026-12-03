import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { jsonSchema, tool, type ToolSet } from "ai";
import { z } from "zod";

import { LIRA_CARD_TOKEN, LIRA_COPY, type LiraCard, type LiraLink } from "@/lib/lira";
import { ROLE_LABELS, type ManagerRole } from "@/lib/roles";
import {
  createClientSpec,
  addContactSpec,
  quickAddClientSpec,
  updateClientSpec,
} from "@/server/business/clients";
import {
  createDraftsSpec,
  planDrafts,
  refreshDraftSpec,
  refreshPlan,
} from "@/server/business/invoicing/invoices";
import { CAPABILITIES, findCapability } from "@/server/capabilities/registry";
import type { Capability, CapabilityPreview } from "@/server/capabilities/types";
import { setModulesSpec } from "@/server/identity/company-mutations";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { createSiteSpec } from "@/server/sites/sites";
import type { CardRefusal, CardStore } from "@/server/supabase/lira-cards";

import type { LiraToolContext, ToolOutput } from "./tools";

/**
 * Lira's confirmation cards (docs/LIRA.md "How a card works", slice L2.2).
 *
 * Propose: the model calls `propose__<capability>`. The card path checks what a read checks (the
 * capability may be offered, the person's role is in its `roles`, its part of the app is on, the
 * input passes its own Zod schema), runs the capability's own `preview` with the person's own
 * client, and stores the card on the server: the capability name and the exact input, bound to the
 * person and company, for 10 minutes. The panel gets the preview and an opaque token; the model
 * gets the summary only. Nothing has changed.
 *
 * Confirm: only the person's click on the card's Confirm button (a Server Action). The card is
 * taken once, for the same person and company, and the stored input runs through the same
 * `mutate()` spec the screen uses, as the person, under their own row-level security, with the
 * card's arm token on every request so the audit rows say `lira`. The model has no confirm tool.
 *
 * Only writes the registry marks `agent: true`, of kind `write` (never `money`), for managers,
 * with a preview and a spec listed below. Card inputs are never logged.
 */

/** Cards Lira may offer in one answer. */
export const MAX_CARDS_PER_ANSWER = 3;
/** How long a card can be confirmed (the database's own limit is the one that counts). */
export const CARD_MINUTES = 10;
/** The largest input a card carries (JSON characters). */
const MAX_INPUT_CHARS = 8000;
/** Preview rows on a card, and characters per value. */
const MAX_ROWS = 30;
const MAX_VALUE = 200;
/** Characters of the preview's sentence on a card (the rows carry the values in full). */
const MAX_SUMMARY = 400;

type Raw = Record<string, unknown>;
type Ctx = Omit<MutationContext, "role"> & { role: ManagerRole };
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

/**
 * The key under which a card keeps what its change depended on when it was made (`pin` below).
 * The model can't set it (it isn't in any card's `fields`), and the screens' schemas drop it.
 */
export const PIN_KEY = "liraPin";

// The specs' own types differ per capability; the card path only passes input through mutate().
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySpec = MutationSpec<any, any>;

export interface CardConfig {
  spec: AnySpec;
  /** The card's heading. */
  title: string;
  /**
   * The input keys the model may set, so that everything Confirm writes is on the card: `null`
   * when the preview already shows the value, else the label of a row the card adds for it. A
   * card with any other key set is refused.
   */
  fields: Readonly<Record<string, string | null>>;
  /** Keys the model may never set on this card, with the plain reason. */
  refuse?: Readonly<Record<string, string>>;
  /**
   * What the change depends on now, as a hash: worked out when the card is made and again at
   * Confirm, which refuses with `pinMessage` if it differs.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pin?: (ctx: ReadCtx, data: any) => Promise<string>;
  pinMessage?: string;
  /** The row that says how many preview rows a long card leaves off. Without it, refused. */
  more?: (n: number) => string;
  /**
   * Fills what the model may not choose or may leave out, before the schema and the preview see
   * the input: an update keeps the fields it doesn't mention, and so on. A string is a refusal.
   */
  prepare?: (ctx: Ctx, raw: Raw) => Promise<Raw | string>;
  /** What the panel says once the change is made, and the screen to open. */
  done: (result: unknown, input: Raw) => { message: string; link: LiraLink | null };
  /** Pages the screen's own action refreshes after this change. */
  revalidate: readonly { path: string; type?: "layout" | "page" }[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function idOf(result: unknown, key = "id"): string | null {
  const value = typeof result === "object" && result !== null ? (result as Raw)[key] : undefined;
  return typeof value === "string" && UUID.test(value) ? value : null;
}

function clientLink(id: string | null): LiraLink | null {
  return id ? { href: `/app/clients/${id}`, label: "Open the client" } : null;
}

const CLIENTS_PAGES = [{ path: "/app/clients", type: "layout" }] as const;

/** Client fields the client form always sends: an update keeps those the model leaves out. */
async function keepClientFields(ctx: Ctx, raw: Raw): Promise<Raw> {
  const clientId = typeof raw.clientId === "string" ? raw.clientId : "";
  if (!UUID.test(clientId)) return raw;
  const { data: row } = await ctx.supabase
    .from("clients")
    .select("name, legal_name, rc_number, tin, billing_address, state, billing_terms_days, notes")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", clientId)
    .maybeSingle();
  if (!row) return raw;
  const current: Raw = {
    name: row.name,
    legalName: row.legal_name ?? "",
    rcNumber: row.rc_number ?? "",
    tin: row.tin ?? "",
    billingAddress: row.billing_address ?? "",
    state: row.state ?? "",
    billingTermsDays: row.billing_terms_days === null ? "" : String(row.billing_terms_days),
    notes: row.notes ?? "",
  };
  const out: Raw = { clientId };
  for (const [key, value] of Object.entries(current)) out[key] = key in raw ? raw[key] : value;
  return out;
}

/** Lira only turns parts of the app on; the switches it doesn't mention stay as they are. */
async function modulesOnOnly(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const { data: row } = await ctx.supabase
    .from("organisations")
    .select("shifts_enabled, people_enabled, payroll_enabled")
    .eq("id", ctx.organisationId)
    .maybeSingle();
  if (!row) return "That company wasn't found.";
  const current = {
    shifts: row.shifts_enabled,
    people: row.people_enabled,
    payroll: row.payroll_enabled,
  };
  const out: Raw = {};
  for (const id of ["shifts", "people", "payroll"] as const) {
    const next = id in raw ? ["on", "true", "yes"].includes(String(raw[id])) : current[id];
    if (current[id] && !next) {
      return "Lira can only turn parts of the app on. Turn a part off in Settings > Company > Modules.";
    }
    out[id] = next ? "on" : "";
  }
  // Never `confirmed`: that is the screen's confirm step for turning a part off.
  return out;
}

const DRAFT_GONE = "That draft wasn't found. It may be posted or discarded: open it on Invoices.";

/**
 * The draft as it is now (never a hash the model sent): confirming refuses a draft someone
 * changed after the card was made. No card without that hash.
 */
async function pinDraft(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const invoiceId = typeof raw.invoiceId === "string" ? raw.invoiceId : "";
  if (!UUID.test(invoiceId)) return DRAFT_GONE;
  const { data: row, error } = await ctx.supabase
    .from("invoices")
    .select("inputs_sha256")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", invoiceId)
    .eq("lifecycle", "draft")
    .maybeSingle();
  if (error) return "That draft couldn't be read just now. Try again in a minute.";
  if (!row || typeof row.inputs_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(row.inputs_sha256)) {
    return DRAFT_GONE;
  }
  return { invoiceId, expectedSha: row.inputs_sha256 };
}

/** Every draft's priced inputs, as the preview priced them. */
async function pinDrafts(ctx: ReadCtx, data: unknown): Promise<string> {
  const plan = await planDrafts(ctx, data as Parameters<typeof planDrafts>[1]);
  return sha256Hex(
    plan.drafts
      .map((d) => d.inputsSha256)
      .sort()
      .join(","),
  );
}

/** The draft's inputs re-priced today, as the preview priced them. */
async function pinRefresh(ctx: ReadCtx, data: unknown): Promise<string> {
  const { invoiceId, expectedSha } = data as { invoiceId: string; expectedSha?: string };
  const { priced } = await refreshPlan(ctx, invoiceId, expectedSha);
  return priced.inputsSha256;
}

/** The client's details as the preview compared them. */
async function pinClient(ctx: ReadCtx, data: unknown): Promise<string> {
  const { clientId } = data as { clientId: string };
  const { data: row, error } = await ctx.supabase
    .from("clients")
    .select(
      "name, legal_name, rc_number, tin, billing_address, state, billing_terms_days, notes, status",
    )
    .eq("organisation_id", ctx.organisationId)
    .eq("id", clientId)
    .maybeSingle();
  if (error) throw new MutationError("failed", "Could not read the client.", {}, { cause: error });
  if (!row) throw new MutationError("invalid", "That client wasn't found.");
  return sha256Hex(canonicalJson(row));
}

const CLIENT_FIELDS = {
  name: null,
  legalName: "Registered name",
  rcNumber: "RC number",
  tin: "TIN",
  billingAddress: "Billing address",
  state: "State",
  billingTermsDays: "Payment terms (days)",
  notes: "Notes",
} as const;

const FIGURES_CHANGED = "The figures changed. Ask Lira again.";

/** Billing a running period early needs the person's own reason, on the screen. */
const BILL_EARLY =
  "Lira can't bill a period that is still running. Use Bill to today on the Unbilled screen and give the reason in your own words.";

export const LIRA_CARDS: Readonly<Record<string, CardConfig>> = {
  "clients.create": {
    spec: createClientSpec,
    title: "Add a client",
    fields: {
      ...CLIENT_FIELDS,
      contactName: null,
      contactEmail: null,
      contactPhone: "Billing contact phone",
    },
    done: (result) => ({ message: "Client added.", link: clientLink(idOf(result)) }),
    revalidate: CLIENTS_PAGES,
  },
  "clients.quick_add": {
    spec: quickAddClientSpec,
    title: "Add a client",
    fields: { name: null, billingEmail: null, siteName: null },
    done: (result) => ({ message: "Client added.", link: clientLink(idOf(result)) }),
    revalidate: [...CLIENTS_PAGES, { path: "/app/setup/clients" }],
  },
  "clients.update": {
    spec: updateClientSpec,
    title: "Change a client",
    // The preview compares every field with the client as it is now.
    fields: {
      clientId: null,
      ...Object.fromEntries(Object.keys(CLIENT_FIELDS).map((k) => [k, null])),
    },
    prepare: keepClientFields,
    pin: pinClient,
    pinMessage: "That client changed since the card was made. Ask Lira again.",
    done: (result) => ({ message: "Client saved.", link: clientLink(idOf(result)) }),
    revalidate: CLIENTS_PAGES,
  },
  "contacts.add": {
    spec: addContactSpec,
    title: "Add a contact",
    fields: {
      clientId: null,
      name: null,
      email: null,
      role: null,
      isPrimary: null,
      phone: "Phone",
    },
    done: (_result, input) => ({
      message: "Contact added.",
      link: clientLink(
        typeof input.clientId === "string" && UUID.test(input.clientId) ? input.clientId : null,
      ),
    }),
    revalidate: CLIENTS_PAGES,
  },
  "sites.create": {
    spec: createSiteSpec,
    title: "Add a site",
    fields: { clientId: null, name: null, address: null, state: null, landmark: null },
    done: (result) => {
      const id = idOf(result);
      const clientId = idOf(result, "clientId");
      return {
        message: "Site added.",
        link:
          id && clientId
            ? { href: `/app/clients/${clientId}/sites/${id}`, label: "Open the site" }
            : null,
      };
    },
    revalidate: [...CLIENTS_PAGES, { path: "/app/settings", type: "layout" }],
  },
  "company.set_modules": {
    spec: setModulesSpec,
    title: "Turn on parts of the app",
    fields: { shifts: null, people: null, payroll: null },
    prepare: modulesOnOnly,
    done: () => ({
      message: "Saved. The menu now shows the parts that are on.",
      link: { href: "/app/settings/company", label: "Open company settings" },
    }),
    revalidate: [{ path: "/app", type: "layout" }],
  },
  "invoices.draft_from_unbilled": {
    spec: createDraftsSpec,
    title: "Draft invoices",
    fields: { upTo: null, clientIds: null },
    refuse: { billToToday: BILL_EARLY, reason: BILL_EARLY },
    pin: pinDrafts,
    pinMessage: FIGURES_CHANGED,
    more: (n) => `And ${n} more ${n === 1 ? "invoice" : "invoices"}`,
    done: (result) => {
      const ids =
        typeof result === "object" && result !== null && Array.isArray((result as Raw).invoiceIds)
          ? ((result as Raw).invoiceIds as unknown[])
          : [];
      const n = ids.length;
      return {
        message: `${n} draft ${n === 1 ? "invoice" : "invoices"} made. Nothing is posted or sent.`,
        link: { href: "/app/invoices", label: "Open invoices" },
      };
    },
    revalidate: [{ path: "/app/unbilled" }, { path: "/app/invoices" }],
  },
  "invoices.refresh_draft": {
    spec: refreshDraftSpec,
    title: "Refresh a draft invoice",
    // A hash the model sends is replaced by the stored one (pinDraft).
    fields: { invoiceId: null, expectedSha: null },
    prepare: pinDraft,
    pin: pinRefresh,
    pinMessage: FIGURES_CHANGED,
    done: (result) => {
      const id = idOf(result, "invoiceId");
      return {
        message: "Draft refreshed. Nothing is posted or sent.",
        link: id ? { href: `/app/invoices/${id}`, label: "Open the draft" } : null,
      };
    },
    revalidate: [{ path: "/app/invoices", type: "layout" }],
  },
};

/** Whether Lira may ever offer this capability as a card. */
export function isCardCapability(c: Capability): boolean {
  const config = LIRA_CARDS[c.name];
  return (
    config !== undefined &&
    c.agent &&
    c.kind === "write" &&
    c.audience === "manager" &&
    c.action !== null &&
    typeof c.preview === "function" &&
    // The card runs the very spec whose schema the registry names.
    c.input === config.spec.schema
  );
}

let cached: readonly Capability[] | null = null;

/** The capabilities Lira may offer as cards (read on first use: the registry imports Lira). */
export function cardCapabilities(): readonly Capability[] {
  cached ??= CAPABILITIES.filter(isCardCapability);
  return cached;
}

export function proposeToolName(capabilityName: string): string {
  return `propose__${capabilityName.replace(/\./g, "__")}`;
}

// ---------------------------------------------------------------------------
// Tokens and hashes
// ---------------------------------------------------------------------------

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** JSON with object keys sorted, so the stored input hashes the same after a round trip. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Raw)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** Form-style input: the screens' schemas read strings (checkboxes "on", lists comma-separated). */
export function formStyle(raw: Raw): Raw {
  const out: Raw = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === null || value === undefined) continue;
    if (typeof value === "boolean") out[key] = value ? "on" : "";
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = String(value);
    else if (Array.isArray(value) && value.every((v) => typeof v === "string")) {
      out[key] = value.join(",");
    } else out[key] = value;
  }
  return out;
}

/** The preview's sentence on one line. Only the summary is ever shortened; values never are. */
function clip(text: string): string {
  const one = oneLine(text);
  return one.length > MAX_SUMMARY ? `${one.slice(0, MAX_SUMMARY - 1)}…` : one;
}

/** One line, control characters as spaces. Never shortened: a value too long refuses the card. */
function oneLine(text: string): string {
  return text.replace(/[\p{Cc}]+/gu, " ").trim();
}

const TOO_LONG =
  "A value in that change is too long to show in full on a card. Make that change on the screen.";
const TOO_MANY = "That change has too many rows to show on a card. Make it on the screen.";

/**
 * The card's rows: the preview's, then a row for each value the card adds (`fields` labels).
 * Nothing is shortened: a value over MAX_VALUE refuses the card, and so do more than MAX_ROWS
 * rows, unless the card has a `more` row (invoice drafts, whose totals cover every row).
 */
function cardChanges(
  preview: CapabilityPreview,
  extra: LiraCard["changes"],
  more: CardConfig["more"],
): LiraCard["changes"] | string {
  const rows = [...preview.changes, ...extra].map((c) => ({
    label: oneLine(c.label),
    ...(c.before !== undefined ? { before: oneLine(c.before) } : {}),
    after: oneLine(c.after),
  }));
  if (rows.some((r) => [r.label, r.before ?? "", r.after].some((v) => v.length > MAX_VALUE))) {
    return TOO_LONG;
  }
  if (rows.length <= MAX_ROWS) return rows;
  if (!more || extra.length > 0) return TOO_MANY;
  const kept = rows.slice(0, MAX_ROWS - 1);
  return [...kept, { label: more(rows.length - kept.length), after: "" }];
}

/** The model's input keys that are set, checked against the card's `fields` and `refuse`. */
function fieldRefusal(config: CardConfig, raw: Raw): string | null {
  for (const [key, value] of Object.entries(raw)) {
    if (value === "" || value === null || value === undefined) continue;
    const refused = config.refuse?.[key];
    if (refused) return refused;
    if (!Object.hasOwn(config.fields, key)) {
      return `Lira can't set "${key}" on this card. Make that change on the screen.`;
    }
  }
  return null;
}

/** Rows for set values the preview doesn't show, so everything Confirm writes is on the card. */
function extraRows(config: CardConfig, raw: Raw): LiraCard["changes"] {
  const rows: LiraCard["changes"] = [];
  for (const [key, label] of Object.entries(config.fields)) {
    const value = raw[key];
    if (label === null || value === undefined || value === null || value === "") continue;
    rows.push({ label, after: typeof value === "string" ? value : JSON.stringify(value) });
  }
  return rows;
}

function roleList(roles: readonly ManagerRole[]): string {
  const labels = roles.map((r) => ROLE_LABELS[r]);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

// ---------------------------------------------------------------------------
// Propose
// ---------------------------------------------------------------------------

export type ProposeOutcome =
  { ok: true; card: LiraCard; summary: string } | { ok: false; refusal: string };

const CANT = "Lira can't offer that change.";

/** Whether the person could make this change at all: role and part of the app. */
function offerRefusal(ctx: LiraToolContext, capability: Capability): string | null {
  if (!isCardCapability(capability)) return CANT;
  if (!capability.roles.includes(ctx.role)) {
    return `The ${ROLE_LABELS[ctx.role]} role can't make this change. ${roleList(capability.roles)} can.`;
  }
  const part = LIRA_CARDS[capability.name]?.spec.module;
  if (part && !ctx.modules[part]) return "That part of the app is switched off for this company.";
  return null;
}

/** Checks, previews and stores one card. Changes nothing in the company's records. */
export async function proposeCard(
  ctx: LiraToolContext,
  capability: Capability,
  rawInput: unknown,
  store: CardStore,
  /** The eval replay stands in for the database here (`pin` reads live figures). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  options: { pin?: (ctx: ReadCtx, data: any) => Promise<string> } = {},
): Promise<ProposeOutcome> {
  const refusal = offerRefusal(ctx, capability);
  if (refusal) return { ok: false, refusal };
  const config = LIRA_CARDS[capability.name]!;
  if (typeof rawInput !== "object" || rawInput === null || Array.isArray(rawInput)) {
    return { ok: false, refusal: "That change needs different input." };
  }
  const cctx: Ctx = {
    supabase: ctx.supabase,
    userId: ctx.userId,
    organisationId: ctx.organisationId,
    role: ctx.role,
  };
  try {
    let raw = formStyle(rawInput as Raw);
    // Everything Confirm would write must be on the card: only the card's own fields.
    const notShown = fieldRefusal(config, raw);
    if (notShown) return { ok: false, refusal: notShown };
    const extra = extraRows(config, raw);
    if (config.prepare) {
      const prepared = await config.prepare(cctx, raw);
      if (typeof prepared === "string") return { ok: false, refusal: prepared };
      raw = prepared;
    }
    if (canonicalJson(raw).length > MAX_INPUT_CHARS) {
      return { ok: false, refusal: "That change is too long for a card." };
    }
    const parsed = capability.input!.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue?.path[0] !== undefined ? ` (${String(issue.path[0])})` : "";
      return {
        ok: false,
        refusal: `That change needs different input${field}${issue ? `: ${issue.message}` : ""}.`,
      };
    }
    const preview = await capability.preview!({ ...cctx, data: parsed.data });
    if (preview.changes.length === 0) return { ok: false, refusal: preview.summary };
    const changes = cardChanges(preview, extra, config.more);
    if (typeof changes === "string") return { ok: false, refusal: changes };

    // What the change depends on now; Confirm refuses if it has moved since.
    const pin = options.pin ?? config.pin;
    if (config.pin && pin) raw = { ...raw, [PIN_KEY]: await pin(cctx, parsed.data) };
    const json = canonicalJson(raw);

    const secret = newSecret();
    const issued = await store.issue({
      organisationId: ctx.organisationId,
      userId: ctx.userId,
      capability: capability.name,
      input: raw,
      inputSha256: sha256Hex(json),
      tokenSha256: sha256Hex(secret),
    });
    if (!issued.ok) {
      return {
        ok: false,
        refusal: issued.reason === "off" ? LIRA_COPY.off : "That card couldn't be made just now.",
      };
    }
    const summary = clip(preview.summary);
    return {
      ok: true,
      summary,
      card: {
        token: `${issued.id}.${secret}`,
        title: config.title,
        summary,
        changes,
        expiresAt: new Date(Date.now() + CARD_MINUTES * 60_000).toISOString(),
      },
    };
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      return { ok: false, refusal: error.message };
    }
    // Never log the error or the input: either may carry the company's data.
    return { ok: false, refusal: "That preview didn't work just now." };
  }
}

/** Plain JSON Schema for the model, from the schema's input side (form strings). */
function inputJsonSchema(capability: Capability) {
  const schema = z.toJSONSchema(capability.input!, { io: "input", unrepresentable: "any" }) as Raw;
  delete schema.$schema;
  return jsonSchema<Raw>(schema as Parameters<typeof jsonSchema>[0]);
}

export interface ProposeTools {
  tools: ToolSet;
  /** Cards made in this answer, in order. */
  cards: () => LiraCard[];
}

/** One `propose__` tool per card the person could confirm (role and part of the app). */
export function createProposeTools(
  ctx: LiraToolContext,
  store: CardStore,
  propose: (capability: Capability, input: unknown) => Promise<ProposeOutcome> = (c, input) =>
    proposeCard(ctx, c, input, store),
): ProposeTools {
  const cards: LiraCard[] = [];
  const tools: ToolSet = {};
  for (const capability of cardCapabilities()) {
    if (offerRefusal(ctx, capability)) continue;
    tools[proposeToolName(capability.name)] = tool({
      description: `Proposes this change as a card the person confirms: ${capability.description} Nothing changes until they press Confirm.`,
      inputSchema: inputJsonSchema(capability),
      execute: async (input: unknown): Promise<ToolOutput> => {
        if (cards.length >= MAX_CARDS_PER_ANSWER) {
          return {
            ok: false,
            refusal: `Lira offers at most ${MAX_CARDS_PER_ANSWER} cards at a time.`,
          };
        }
        const out = await propose(capability, input);
        if (!out.ok) return out;
        cards.push(out.card);
        return {
          ok: true,
          data: {
            card: "shown to the person",
            summary: out.summary,
            note: "Nothing has changed. The person reviews the card and presses Confirm themselves.",
          },
        };
      },
    });
  }
  return { tools, cards: () => [...cards] };
}

// ---------------------------------------------------------------------------
// Confirm
// ---------------------------------------------------------------------------

export interface ConfirmSession {
  userId: string;
  organisationId: string;
  role: ManagerRole;
}

export type ConfirmOutcome =
  | {
      ok: true;
      message: string;
      link: LiraLink | null;
      revalidate: CardConfig["revalidate"];
    }
  | { ok: false; message: string };

const REFUSALS: Record<CardRefusal, string> = {
  not_found: "That card can't be confirmed. Ask Lira again.",
  expired: "That card has expired. Ask Lira again for a fresh one.",
  used: "That card was already used.",
  off: LIRA_COPY.off,
  forbidden: "Your role can't make this change.",
  failed: "That wasn't saved. Try again in a minute.",
};

export interface ConfirmDeps {
  store: CardStore;
  /** Runs the spec as the person with the card's arm token on every request (mutate()). */
  run: (spec: AnySpec, input: unknown, armToken: string) => Promise<unknown>;
}

/** The person's Confirm click: takes the card once and runs its stored input. */
export async function confirmCard(
  session: ConfirmSession,
  token: string,
  deps: ConfirmDeps,
): Promise<ConfirmOutcome> {
  if (!LIRA_CARD_TOKEN.test(token)) return { ok: false, message: REFUSALS.not_found };
  const [cardId, secret] = token.split(".") as [string, string];
  const armToken = newSecret();
  const taken = await deps.store.take({
    cardId,
    organisationId: session.organisationId,
    userId: session.userId,
    tokenSha256: sha256Hex(secret),
    armSha256: sha256Hex(armToken),
  });
  if (!taken.ok) return { ok: false, message: REFUSALS[taken.reason] };

  const capability = findCapability(taken.capability);
  const config = LIRA_CARDS[taken.capability];
  const input = taken.input;
  if (
    !capability ||
    !config ||
    !isCardCapability(capability) ||
    typeof input !== "object" ||
    input === null ||
    Array.isArray(input) ||
    sha256Hex(canonicalJson(input)) !== taken.inputSha256
  ) {
    await deps.store.finish(cardId, "refused");
    return { ok: false, message: REFUSALS.not_found };
  }
  if (!capability.roles.includes(session.role)) {
    await deps.store.finish(cardId, "refused");
    return { ok: false, message: REFUSALS.forbidden };
  }

  // A pinned card runs only if what it depended on is unchanged (worked out again as the person).
  const { [PIN_KEY]: pinned, ...stored } = input as Raw;
  if (config.pin && typeof pinned !== "string") {
    await deps.store.finish(cardId, "refused");
    return { ok: false, message: REFUSALS.not_found };
  }
  const spec: AnySpec = config.pin
    ? {
        ...config.spec,
        run: async (mctx: MutationContext & { data: unknown }) => {
          if ((await config.pin!(mctx, mctx.data)) !== pinned) {
            throw new MutationError("invalid", config.pinMessage ?? FIGURES_CHANGED);
          }
          return config.spec.run(mctx);
        },
      }
    : config.spec;

  try {
    const result = await deps.run(spec, stored, armToken);
    await deps.store.finish(cardId, "done");
    return { ok: true, ...config.done(result, stored), revalidate: config.revalidate };
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      await deps.store.finish(cardId, "refused");
      const field = Object.values(error.fieldErrors).find(Boolean);
      return {
        ok: false,
        message:
          error.code === "unauthenticated"
            ? "Sign in again to confirm this."
            : error.code === "invalid" && field
              ? field
              : error.message,
      };
    }
    await deps.store.finish(cardId, "failed");
    const cause = error instanceof MutationError ? error.cause : error;
    const code =
      cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "unknown";
    // Codes only: never the card's input.
    console.error(`lira.card_confirm_failed: ${code}`);
    return { ok: false, message: REFUSALS.failed };
  }
}
