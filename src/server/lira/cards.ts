import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { jsonSchema, tool, type ToolSet } from "ai";
import { z } from "zod";

import { formatDate } from "@/lib/dates";
import {
  LIRA_CARD_TOKEN,
  LIRA_COPY,
  LIRA_MAX_PICK_ROWS,
  LIRA_PICK_KEY,
  type LiraCard,
  type LiraLink,
} from "@/lib/lira";
import { areaHiddenMessage, hasAnyPack, type Access, type AppArea } from "@/lib/access";
import type { BusinessType, Modules } from "@/lib/modules";
import { isManagerRole, ROLE_LABELS, type ManagerRole, type Role } from "@/lib/roles";
import {
  createClientSpec,
  addContactSpec,
  quickAddClientSpec,
  updateClientSpec,
} from "@/server/business/clients";
import {
  createDraftsSpec,
  discardDraftSpec,
  draftsPreviewOf,
  planDrafts,
  refreshDraftSpec,
  refreshPlan,
  refreshPreviewOf,
  writeDrafts,
  writeRefresh,
  type DraftPlan,
} from "@/server/business/invoicing/invoices";
import { readClientDetails } from "@/server/capabilities/client-site-previews";
import { CAPABILITIES, findCapability } from "@/server/capabilities/registry";
import {
  capabilityPacks,
  type Capability,
  type CapabilityPreview,
} from "@/server/capabilities/types";
import { setModulesSpec } from "@/server/identity/company-mutations";
import {
  accessOf,
  MutationError,
  type MutationContext,
  type MutationSpec,
} from "@/server/identity/mutate";
import { createSiteSpec } from "@/server/sites/sites";
import type { CardRefusal, CardStore } from "@/server/supabase/lira-cards";

import { hiddenCardConfigArea, modelRoleSubject } from "./areas";
import { BILLING_CARDS } from "./billing-cards";
import { cleanModelText } from "./clean";
import { FINANCE_CARDS } from "./finance-cards";
import { HR_CARDS } from "./hr-cards";
import { PROJECT_CARDS } from "./project-cards";
import { REVENUE_CARDS } from "./revenue-cards";
import { OFFBOARDING_CARDS } from "./offboarding-cards";
import { HR2_CARDS } from "./hr2-cards";
import { OPS_CARDS } from "./ops-cards";
import { OWNER_CARDS } from "./owner-cards";
import { INCIDENT_CARDS } from "./incident-cards";
import { PATROL_CARDS } from "./patrol-cards";
import { CERTIFICATE_CARDS } from "./certificate-cards";
import { CHECKLIST_CARDS } from "./checklist-cards";
import { LETTER_CARDS } from "./letter-cards";
import { PROBATION_CARDS } from "./probation-cards";
import { ROSTER_TIMESHEET_CARDS } from "./roster-timesheet-cards";
import { INVITE_PAYROLL_CARDS } from "./invite-payroll-cards";
import { MESSAGE_CARDS } from "./message-cards";
import { ONBOARDING_CARDS } from "./onboarding-cards";
import { SHOWN_KEY } from "./shown";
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
 * Only writes the registry marks `agent: true`, of kind `write`, for managers, with a preview and
 * a spec listed below. Never `money`, except those the owner named (`LIRA_MONEY_CARDS`):
 * committing an import (decision 1), preparing a regular run and submitting a draft for approval
 * (decision 6), and the role parity Finance cards (3 Dec 2026). Card inputs are never logged.
 */

/** Cards Lira may offer in one answer. */
export const MAX_CARDS_PER_ANSWER = 3;
/** How long a card can be confirmed (the database's own limit is the one that counts). */
export const CARD_MINUTES = 10;
/** The largest input a card carries (JSON characters). */
const MAX_INPUT_CHARS = 8000;
/** Preview rows on a card, and characters per value. */
const MAX_ROWS = 30;
/** No card has more rows than this, whatever its `maxRows`. */
const MAX_ROWS_EVER = 40;
const MAX_VALUE = 200;
/** Characters of the preview's sentence on a card (the rows carry the values in full). */
const MAX_SUMMARY = 400;

type Raw = Record<string, unknown>;
type Ctx<R extends Role = ManagerRole> = Omit<MutationContext, "role"> & { role: R };
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

/**
 * The key under which a card keeps what its change depended on when it was made (`pin` below).
 * The model can't set it (it isn't in any card's `fields`), and the screens' schemas drop it.
 */
export const PIN_KEY = "liraPin";

// The specs' own types differ per capability; the card path only passes input through mutate().
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySpec = MutationSpec<any, any>;

/**
 * What a pinned card's spec gets at Confirm besides its mutation context: the pin made with the
 * card, so a spec can check it again in the same step as its write (the company settings cards).
 */
export interface PinnedContext {
  pinned?: unknown;
}

export interface CardConfig<R extends Role = ManagerRole> {
  spec: AnySpec;
  /**
   * Slice L2.11: for a card whose spec names no area because it checks the area per record (a
   * site's: Clients for a client's site, Settings for an office, `assertSiteArea`), the areas of
   * which the role must show at least one to be offered it. The prepare step checks the record's
   * own area and the spec checks it again at Confirm.
   */
  anyArea?: readonly AppArea[];
  /**
   * Slice L2.13: whether the person's company is offered this card at all, from its business type
   * and switches (a job card only for a services or project business; posts only for a company
   * running staff at sites). A string is why not: the card is not offered, and is refused if
   * proposed anyway. A context without a business type fails closed.
   */
  applies?: (company: { businessType?: BusinessType; modules: Modules }) => string | null;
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
  /**
   * For changes priced from live figures (invoice drafts): one plan gives the card's preview, its
   * pin and, at Confirm, the write. Confirm plans again as the person, refuses if that plan's pin
   * differs, and writes that same plan, so what was shown, pinned and written is one set of
   * figures. In place of the capability's own preview and of `pin`.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  plan?: CardPlan<any>;
  /**
   * Rows the card puts before the preview's, read on the server: which client the change is
   * for, when the preview doesn't name it. `note` is added to the card's sentence.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  context?: (ctx: ReadCtx, data: any) => Promise<CardContext>;
  /** The row that says how many preview rows a long card leaves off. Without it, refused. */
  more?: (n: number) => string;
  /**
   * More rows than the usual 30, up to 40, for a card that must show every person it changes
   * (slice L2.21: up to 30 people plus the site, who is left out and how it is recorded).
   */
  maxRows?: number;
  /**
   * Fills what the model may not choose or may leave out, before the schema and the preview see
   * the input: an update keeps the fields it doesn't mention, and so on. A string is a refusal.
   */
  prepare?: (ctx: Ctx<R>, raw: Raw) => Promise<Raw | string>;
  /**
   * The sentence the model gets in place of the card's, when the card's names a person's contact
   * details or lists people (worker invites): the person sees the card in full, the model the
   * role or the counts. `who` is the person asking (their role and packs), for a sentence that
   * leaves out what their role doesn't see on screen (pay totals, role parity Finance L3).
   */
  forModel?: (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    data: any,
    shown: CapabilityPreview,
    who: { role: R; access?: Access },
  ) => string;
  /**
   * The tool description the model gets for this card, when the capability's own describes more
   * than the card does (the resend-only chase card).
   */
  toolDescription?: string;
  /**
   * The input the model sees, when it isn't the spec's own schema: the card's `prepare` step turns
   * it into the spec's input on the server (names found as the person, a selection's digest, an
   * import's count). Its keys are the card's `fields`.
   */
  toolInput?: z.ZodType;
  /**
   * What the screen's own action does after its change is saved: the notices to the people it
   * affects (slice L2.5), telling Finance a run was submitted (slice L2.6). Runs only after the
   * change succeeded and the card is finished, never otherwise. A sentence it returns is added to
   * the message; a failure never undoes or fails the change and is logged by name only.
   */
  follow?: (
    result: unknown,
    session: ConfirmSession<R>,
  ) => Promise<string | null | void> | string | null | void;
  /**
   * The card's button, when it isn't "Confirm": "Copy" for a message the person sends
   * themselves (slice L2.8, the payment reminder). Pressing it is still the one Confirm click.
   */
  confirmLabel?: LiraCard["confirmLabel"];
  /**
   * Text the panel copies for the person once the change has run (slice L2.8): the payment
   * reminder with the bank account in full. Only the person's panel gets it; never the model,
   * never a log.
   */
  copy?: (result: unknown) => string | null;
  /** A screen to look at before confirming, from the card's own input (the import review). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  look?: (data: any) => LiraLink;
  /**
   * Something the person's phone adds at Confirm, never at propose (slice L2.21: the supervisor's
   * location for a crew clock-in). Checked with `schema` before the card is taken; refused on a
   * card without it; required where set; bound into the stored input with `bind` only after the
   * pin check, as the change runs. Never stored, hashed, logged or sent to the model.
   */
  confirmContext?: {
    schema: z.ZodType;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    bind: (input: any, context: any) => Raw;
  };
  /** What the panel must collect at Confirm: "location" (slice L2.21). */
  needs?: LiraCard["needs"];
  /**
   * A card whose rows the person may untick (decision 28, the reusable pick card). `keys` gives
   * the stored input's row keys in order; the preview must return a `pick` with exactly those
   * keys, so what is shown is what is stored. At Confirm the panel sends the keys still ticked:
   * at least one, each a key of this card (anything else refuses the card), and they reach the
   * spec as `selected` beside the stored input. The spec changes only those rows and checks each
   * again. A `pin` or `plan` on a pick card must ignore `selected`.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pick?: { keys: (data: any) => string[] };
  /**
   * What the panel says once the change is made, and the screen to open. `rows` (pick cards) say
   * what happened to each ticked row.
   */
  done: (
    result: unknown,
    input: Raw,
  ) => { message: string; link: LiraLink | null; rows?: { label: string; after: string }[] };
  /** Pages the screen's own action refreshes after this change. */
  revalidate: readonly { path: string; type?: "layout" | "page" }[];
}

export interface CardContext {
  rows: LiraCard["changes"];
  note?: string;
}

export interface CardPlan<P> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  make: (ctx: ReadCtx, data: any) => Promise<P>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  preview: (ctx: ReadCtx, data: any, plan: P) => Promise<CapabilityPreview>;
  pin: (plan: P) => string;
  write: (ctx: MutationContext, plan: P) => Promise<unknown>;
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
async function keepClientFields(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const clientId = typeof raw.clientId === "string" ? raw.clientId : "";
  if (!UUID.test(clientId)) return raw;
  const row = await readClientDetails(ctx, clientId);
  if (!row) return raw;
  // Without the billing fields, the ones the model left out would be written as blanks.
  if (!row.billingVisible)
    return "That client's billing details can't be read here. Make that change on the screen.";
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
      return "Lira can only turn parts of the app on. Turn a part off in Settings > App and features > Modules.";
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

/** Every draft's priced inputs, in a stable order. */
function draftsPin(plan: DraftPlan): string {
  return sha256Hex(
    plan.drafts
      .map((d) => d.inputsSha256)
      .sort()
      .join(","),
  );
}

const DRAFTS_PLAN: CardPlan<DraftPlan> = {
  make: (ctx, data) => planDrafts(ctx, data),
  preview: async (_ctx, data: { upTo: string }, plan) => {
    const preview = draftsPreviewOf(plan);
    return {
      summary: preview.summary,
      changes: [{ label: "Work up to", after: formatDate(data.upTo) }, ...preview.changes],
    };
  },
  pin: draftsPin,
  write: (ctx, plan) => writeDrafts(ctx, plan),
};

type RefreshPlan = Awaited<ReturnType<typeof refreshPlan>>;

/**
 * FP.5 (security review L4): Lira never refreshes a deposit invoice's draft or a draft that
 * deducts a deposit; those stay on the screen, where the person sees the deposit's figures.
 */
export function liraRefreshRefusal(draft: {
  deposit?: unknown;
  deductions?: readonly unknown[];
}): string | null {
  if (draft.deposit) {
    return "Lira doesn't refresh a deposit invoice's draft. Refresh it on Invoices.";
  }
  if (draft.deductions && draft.deductions.length > 0) {
    return "Lira doesn't refresh a draft that deducts a deposit. Refresh it on Invoices.";
  }
  return null;
}

const REFRESH_PLAN: CardPlan<RefreshPlan> = {
  // The draft as stored and re-priced carries its deposit and deductions: checked when the card
  // is made and again at Confirm (the plan is made again then).
  make: async (ctx, data: { invoiceId: string; expectedSha?: string }) => {
    const plan = await refreshPlan(ctx, data.invoiceId, data.expectedSha);
    const refusal = liraRefreshRefusal(plan.priced.draft);
    if (refusal) throw new MutationError("invalid", refusal);
    return plan;
  },
  // Which draft: its client and period (a draft has no number until it is posted).
  preview: async (ctx, _data, plan) => {
    const preview = refreshPreviewOf(plan);
    return {
      summary: preview.summary,
      changes: [
        await clientRow(ctx, plan.head.clientId),
        {
          label: "Period",
          after: `${formatDate(plan.head.periodFrom)} to ${formatDate(plan.head.periodTo)}`,
        },
        { label: "Invoice", after: "Draft, no number yet" },
        ...preview.changes,
      ],
    };
  },
  pin: (plan) => plan.priced.inputsSha256,
  write: (ctx, plan) => writeRefresh(ctx, plan.head, plan.priced, "refreshed"),
};

/** A name with case, spacing and punctuation dropped, to spot clients whose names look alike. */
function nameKey(name: string): string {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * The card's "Client" row, read as the person. Names are unique per company (ignoring case),
 * but two can still look alike ("Coastline Logistics", "Coastline-Logistics"): then the row adds
 * the client's TIN, else its state, else its billing address, so the person can tell them apart
 * (for roles shown the billing details; others see the name only).
 */
async function clientRow(
  ctx: ReadCtx,
  clientId: string,
): Promise<LiraCard["changes"][number] & { name: string }> {
  const row = await readClientDetails(ctx, clientId);
  if (!row) throw new MutationError("invalid", "That client wasn't found.");
  const { data: all, error: listError } = await ctx.supabase
    .from("clients")
    .select("id, name")
    .eq("organisation_id", ctx.organisationId)
    .limit(5000);
  if (listError) {
    throw new MutationError("failed", "Could not read the clients.", {}, { cause: listError });
  }
  const key = nameKey(row.name);
  const alike = (all ?? []).some((c) => c.id !== row.id && nameKey(c.name) === key);
  const address = row.billing_address?.split(/[,\n]/)[0]?.trim();
  const detail = !alike
    ? null
    : row.tin
      ? `TIN ${row.tin}`
      : row.state
        ? row.state
        : address || null;
  return { label: "Client", after: detail ? `${row.name} (${detail})` : row.name, name: row.name };
}

/** The client a change is for, as a row and in the card's sentence. */
async function clientContext(ctx: ReadCtx, data: { clientId: string }): Promise<CardContext> {
  const { name, ...row } = await clientRow(ctx, data.clientId);
  // The note goes to the model: the name only. The TIN, state or address that tells look-alike
  // clients apart stays in the row the person sees.
  return { rows: [row], note: `Client: ${name}.` };
}

/** The client's current primary contact for the role, which a new primary would replace. */
async function pinContact(ctx: ReadCtx, data: unknown): Promise<string> {
  const { clientId, role } = data as { clientId: string; role: string };
  const { data: row, error } = await ctx.supabase
    .from("client_contacts")
    .select("id, name, email")
    .eq("organisation_id", ctx.organisationId)
    .eq("client_id", clientId)
    .eq("role", role)
    .eq("status", "active")
    .eq("is_primary", true)
    .maybeSingle();
  if (error) throw new MutationError("failed", "Could not read contacts.", {}, { cause: error });
  return sha256Hex(canonicalJson(row ?? null));
}

/** The client's details as the preview compared them. */
async function pinClient(ctx: ReadCtx, data: unknown): Promise<string> {
  const { clientId } = data as { clientId: string };
  const row = await readClientDetails(ctx, clientId);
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
  "Lira can't bill a period that is still running. Use Bill to today on the Ready to bill screen and give the reason in your own words.";

/** The draft to discard, found on the server: by its id, or as the client's only draft. */
const DISCARD_INPUT = z.object({
  client: z
    .string()
    .describe("The draft's client, by name, as the person said it. A draft has no number yet."),
  reason: z
    .string()
    .describe("Why it is discarded, in the person's own words (3 to 500 characters)."),
});

/** A draft has no number: Lira finds it by its client, and only when there is one. */
async function prepareDiscard(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const reason = typeof raw.reason === "string" ? raw.reason : "";
  if (!reason.trim()) return "Say why the draft is discarded, in the person's own words.";
  // By the client the person named only (L2.8 review): never an id from the model, so the draft
  // discarded is always the named client's.
  const name = typeof raw.client === "string" ? raw.client.trim() : "";
  if (!name) return "Say which client's draft to discard.";
  const { data: clients, error } = await ctx.supabase
    .from("clients")
    .select("id, name")
    .eq("organisation_id", ctx.organisationId)
    .limit(5000);
  if (error) return "The clients couldn't be read just now. Try again in a minute.";
  const key = nameKey(name);
  const found = (clients ?? []).filter((c) => nameKey(c.name) === key);
  if (found.length !== 1) {
    return found.length === 0
      ? `No client called ${name} was found.`
      : `More than one client is called ${name}. Discard the draft on Invoices.`;
  }
  const client = found[0]!;
  const { data: drafts, error: draftError } = await ctx.supabase
    .from("invoices")
    .select("id")
    .eq("organisation_id", ctx.organisationId)
    .eq("client_id", client.id)
    .eq("lifecycle", "draft")
    .limit(50);
  if (draftError) return "The drafts couldn't be read just now. Try again in a minute.";
  if (!drafts || drafts.length === 0) return `${client.name} has no draft invoice.`;
  if (drafts.length > 1) {
    return `${client.name} has ${drafts.length} draft invoices. Discard the one you mean on Invoices.`;
  }
  const pinned = await pinDraft(ctx, { invoiceId: drafts[0]!.id });
  if (typeof pinned === "string") return pinned;
  return { ...pinned, reason };
}

/** Which draft: its client and period, as on the refresh card. */
async function draftContext(ctx: ReadCtx, data: { invoiceId: string }): Promise<CardContext> {
  const { data: row, error } = await ctx.supabase
    .from("invoices")
    .select("client_id, period_from, period_to")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", data.invoiceId)
    .eq("lifecycle", "draft")
    .maybeSingle();
  if (error || !row) throw new MutationError("invalid", DRAFT_GONE);
  const { name, ...client } = await clientRow(ctx, row.client_id);
  return {
    rows: [
      client,
      { label: "Period", after: `${formatDate(row.period_from)} to ${formatDate(row.period_to)}` },
      { label: "Invoice", after: "Draft, no number yet" },
    ],
    note: `Client: ${name}.`,
  };
}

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
    context: clientContext,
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
    context: clientContext,
    // A new primary replaces the one the card names.
    pin: pinContact,
    pinMessage: "That client's contacts changed since the card was made. Ask Lira again.",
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
    context: clientContext,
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
      link: { href: "/app/settings/app", label: "Open App and features" },
    }),
    revalidate: [{ path: "/app", type: "layout" }],
  },
  "invoices.draft_from_unbilled": {
    spec: createDraftsSpec,
    title: "Draft invoices",
    fields: { upTo: null, clientIds: null },
    refuse: { billToToday: BILL_EARLY, reason: BILL_EARLY },
    plan: DRAFTS_PLAN,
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
    // The draft's hash is the stored one (pinDraft): the model can't set it.
    fields: { invoiceId: null },
    refuse: { expectedSha: "Lira reads the draft as it is now. Ask again without a hash." },
    prepare: pinDraft,
    plan: REFRESH_PLAN,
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
  // Slice L2.8 (decision 21): discard a draft, with the person's reason. Drafts only: a posted
  // invoice is never discarded (the database refuses it, and draftHead does before).
  "invoices.discard_draft": {
    spec: discardDraftSpec,
    title: "Discard a draft invoice",
    toolInput: DISCARD_INPUT,
    fields: { client: null, invoiceId: null, reason: "Reason" },
    // The draft's hash is the stored one (pinDraft): the model can't set it, and the spec
    // refuses a draft changed since the card was made.
    refuse: {
      expectedSha: "Lira reads the draft as it is now. Ask again without a hash.",
      invoiceId: "Name the draft by its client; Lira finds it.",
    },
    prepare: prepareDiscard,
    context: draftContext,
    toolDescription:
      "Discards one draft invoice (no number yet) with the person's own reason; its work goes back to Ready to bill. Name the draft by its client; a client with several drafts is refused. Never a posted invoice.",
    done: () => ({
      message: "Draft discarded. Its work is back in Ready to bill; no number was used.",
      link: { href: "/app/invoices", label: "Open invoices" },
    }),
    revalidate: [{ path: "/app/invoices", type: "layout" }, { path: "/app/unbilled" }],
  },
  // Slice L2.8 (decisions 34 and 38): the no-show nudge and the payment reminder text.
  ...MESSAGE_CARDS,
  // Roster, team, leave and timesheet cards (slice L2.7).
  ...ROSTER_TIMESHEET_CARDS,
  // Slice L2.5 (decisions 1 to 3): CSV onboarding, mapping and bulk people, roster copy and publish.
  ...ONBOARDING_CARDS,
  // Worker invites and payroll prepare and submit (slice L2.6).
  ...INVITE_PAYROLL_CARDS,
  // Role parity HR (owner's decisions of 3 Dec 2026): decisions, employees, departments, leave.
  ...HR_CARDS,
  // Role parity Finance (owner's decisions of 3 Dec 2026): post, payments, payroll adjustments,
  // recalculate, publish payslips, and the reminder pause and resume cards.
  ...FINANCE_CARDS,
  // Role parity ops manager: clients, contacts, sites, checkpoints, draft contracts, headcount.
  ...OPS_CARDS,
  // Role parity owner and admin: company details, invoice settings and attendance minutes.
  ...OWNER_CARDS,
  // Slice L2.11 (decision 30): a site's patrol rounds.
  ...PATROL_CARDS,
  // Slice L2.16: renewal reminders for certificates and licences.
  ...CERTIFICATE_CARDS,
  ...LETTER_CARDS,
  ...CHECKLIST_CARDS,
  // Slice L2.18: confirm one employee after probation.
  ...PROBATION_CARDS,
  // Slice L2.17: log an incident.
  ...INCIDENT_CARDS,
  // Role parity RP.HR-2: staff ID requests, the calendar, leave setup and timesheet corrections.
  ...HR2_CARDS,
  // Slice L2.14: end employment with preset A's notice, and prepare the leavers' final pay.
  ...OFFBOARDING_CARDS,
  // Slice L2.13 (decisions 39, 43 and 47): log a job, go live, a live contract's posts, rates.
  ...BILLING_CARDS,
  ...REVENUE_CARDS,
  // Slice 8.6: Lira's project assistant, one plan pick card (never amounts, people or approvals).
  ...PROJECT_CARDS,
};

/**
 * The money writes Lira may offer as a card, each by name with its authority (docs/LIRA.md
 * "Safety rules"). Every other `money` capability is never a card.
 * - `imports.commit`: owner decision 1 (3 Dec 2026), "committing the import is a confirmation
 *   card". It creates employees and their first dated pay rates; it pays nothing and moves no
 *   money, and its bank details always wait for a second approver (migration 20261204120000).
 *   Any change to commit_import_batch's pay behaviour needs a money review.
 * - `payroll.create_run` and `payroll.submit_run`: owner decision 6, preparing a regular pay run
 *   and submitting a draft for approval. Lira never approves, releases or marks a run paid.
 */
export const LIRA_MONEY_CARDS: ReadonlySet<string> = new Set([
  "imports.commit",
  "payroll.create_run",
  "payroll.submit_run",
  // Role parity Finance (owner, 3 Dec 2026): "post an invoice; record client payments from
  // statements and allocate them to invoices; payroll adjustments, recalculate a run". Each is
  // planned as the person and pinned; posting keeps FP.3's post_invoice checks; payments go only
  // to posted invoices, exactly as the Money in page suggests, and never when receipts are emailed;
  // payroll changes only the regular draft. Lira never approves, returns, reverses or releases a
  // run, makes a bank file, marks pay paid or emails a client.
  "invoices.post",
  "payments.confirm",
  "payments.allocate",
  "payroll.add_adjustment",
  "payroll.remove_adjustment",
  "payroll.recalculate_run",
  // Slice L2.14 (owner, 3 Dec 2026, answer 9: "Lira prepares the final-pay run as a second
  // card"): a final-pay off-cycle draft for named leavers only, prepared as the person (owner,
  // super admin, HR). Lira never approves, returns, releases it, makes its bank file or marks it
  // paid; a different person approves it (rule 10).
  "payroll.create_off_cycle_run",
  // Slice L2.13 (owner decisions 39 and 47, 3 Dec 2026): "log a finished job, a card, only for
  // services or project businesses" and "a rate increase draft: a card that adds a new dated
  // rate-card version". The job is priced by the invoice drafts' own pricing and goes on the
  // unbilled queue (nothing posted or sent); the rate change is a new dated version from a day
  // that hasn't started, the one before closing the day before (rule 3, never edited).
  "jobs.record",
  "rate_cards.add_version",
  // Slice 7.6 (owner approved Phase 7, docs/PHASE_7.md 7.6): "cards `costs.log` and
  // `stock.issue` (one row each, pinned, refusing at Confirm if anything changed)". A cost is
  // logged as the Costs page's form logs it (no receipt, never a person's cost, never edited or
  // reversed); stock is issued to a site at the store's weighted average, never below what is
  // on hand (no override). Nothing is paid, bought, sold or billed.
  "costs.log",
  "stock.issue",
]);

/** Whether Lira may ever offer this capability as a card. */

export function isCardCapability(c: Capability): boolean {
  const config = LIRA_CARDS[c.name];
  return (
    config !== undefined &&
    c.agent &&
    (c.kind === "write" || (c.kind === "money" && LIRA_MONEY_CARDS.has(c.name))) &&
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

/**
 * A set of cards and the rules for offering them (slice L2.21): the manager app's (below) or the
 * supervisor's (src/server/lira/supervisor). The card path is the same for both; only the table
 * differs, so a supervisor can never be offered or confirm a manager's card, and the reverse.
 */
export interface CardTable<R extends Role = ManagerRole> {
  cards: Readonly<Record<string, CardConfig<R>>>;
  /** Whether a capability may ever be offered from this table. */
  isCard: (c: Capability) => boolean;
  /**
   * Whether the person's role may make this change: by their kind (the supervisor's table) or by
   * their packs, from the session's `access` (the manager app's, CR.5: custom roles too).
   */
  roleAllowed: (c: Capability, role: R, access: Access) => boolean;
  store: CardStore;
}

/**
 * Refuses a card table with a pick card that also has a `pin` or a `plan` (security review of
 * decision 28, L1): a pick card's rows carry their own pins and are checked again row by row at
 * Confirm, while a whole-card pin or plan would be worked out without the ticked rows. Run
 * whenever a table is built, so such a card can never be offered or confirmed.
 */
export function checkCardConfigs<R extends Role>(
  cards: Readonly<Record<string, CardConfig<R>>>,
): Readonly<Record<string, CardConfig<R>>> {
  for (const [name, config] of Object.entries(cards)) {
    if (config.pick && (config.pin || config.plan)) {
      throw new Error(`Lira card ${name}: a pick card can't also have a pin or a plan.`);
    }
  }
  return cards;
}

/** The manager app's cards: LIRA_CARDS, `isCardCapability` and the capability's `roles`. */
export function managerCardTable(store: CardStore): CardTable {
  return {
    cards: checkCardConfigs(LIRA_CARDS),
    isCard: isCardCapability,
    // By packs (CR.1): a super admin holds every manager pack; a custom role its own (CR.5).
    // Slice 8.6: and the extra packs a capability names (the Projects pack).
    roleAllowed: (c, _role, access) => hasAnyPack(access, capabilityPacks(c)),
    store,
  };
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

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Form-style input: the screens' schemas read strings (checkboxes "on", lists comma-separated). */
export function formStyle(raw: Raw): Raw {
  // No prototype, and never the keys that reach one: the model's JSON can name any key.
  const out: Raw = Object.create(null) as Raw;
  for (const [key, value] of Object.entries(raw)) {
    if (UNSAFE_KEYS.has(key)) continue;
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
const HIDDEN =
  "A value in that change has hidden characters (such as text-direction marks), so it can't be shown as it is. Make that change on the screen.";

/** Format characters (bidi overrides, zero-width marks) that make a value read differently. */
const FORMAT_CHARS = /\p{Cf}/u;

/** Whether the card's text has characters that would make it read differently from what runs. */
export function hasHiddenChars(text: string): boolean {
  return FORMAT_CHARS.test(text);
}

/**
 * The card's rows: the preview's, then a row for each value the card adds (`fields` labels).
 * Nothing is shortened: a value over MAX_VALUE refuses the card, and so do more than MAX_ROWS
 * rows, unless the card has a `more` row (invoice drafts, whose totals cover every row).
 */
function cardChanges(
  preview: CapabilityPreview,
  extra: LiraCard["changes"],
  more: CardConfig["more"],
  maxRows: number = MAX_ROWS,
): LiraCard["changes"] | string {
  const limit = Math.min(Math.max(maxRows, 1), MAX_ROWS_EVER);
  const all = [...preview.changes, ...extra];
  if (
    hasHiddenChars(preview.summary) ||
    all.some((c) => [c.label, c.before ?? "", c.after].some(hasHiddenChars))
  ) {
    return HIDDEN;
  }
  const rows = all.map((c) => ({
    label: oneLine(c.label),
    ...(c.before !== undefined ? { before: oneLine(c.before) } : {}),
    after: oneLine(c.after),
  }));
  if (rows.some((r) => [r.label, r.before ?? "", r.after].some((v) => v.length > MAX_VALUE))) {
    return TOO_LONG;
  }
  if (rows.length <= limit) return rows;
  if (!more || extra.length > 0) return TOO_MANY;
  const kept = rows.slice(0, limit - 1);
  return [...kept, { label: more(rows.length - kept.length), after: "" }];
}

/**
 * A pick card's rows (decision 28): exactly the stored input's keys, in order, each value shown
 * in full and without hidden characters. A string is the refusal.
 */
function pickRows(
  preview: CapabilityPreview,
  keys: readonly string[],
): NonNullable<LiraCard["pick"]> | string {
  const pick = preview.pick;
  if (
    !pick ||
    pick.rows.length === 0 ||
    pick.rows.length !== keys.length ||
    pick.rows.some((r, i) => r.key !== keys[i] || !LIRA_PICK_KEY.test(r.key))
  ) {
    return "That preview didn't work just now.";
  }
  if (pick.rows.length > LIRA_MAX_PICK_ROWS) return TOO_MANY;
  const texts = [pick.label, ...pick.rows.flatMap((r) => [r.label, r.after, r.note ?? ""])];
  if (texts.some(hasHiddenChars)) return HIDDEN;
  const rows = pick.rows.map((r) => ({
    key: r.key,
    label: oneLine(r.label),
    after: oneLine(r.after),
    ...(r.note ? { note: oneLine(r.note) } : {}),
  }));
  if (
    oneLine(pick.label).length > MAX_VALUE ||
    rows.some((r) => [r.label, r.after, r.note ?? ""].some((v) => v.length > MAX_VALUE))
  ) {
    return TOO_LONG;
  }
  return { label: oneLine(pick.label), rows };
}

/** The keys a pick card's Confirm sent: unique, each a key the card holds. */
function pickedKeys(
  selected: unknown,
): { ok: true; keys: string[] | undefined } | { ok: false; message: string } {
  if (selected === undefined) return { ok: true, keys: undefined };
  if (
    !Array.isArray(selected) ||
    selected.length > LIRA_MAX_PICK_ROWS ||
    !selected.every((k) => typeof k === "string" && LIRA_PICK_KEY.test(k)) ||
    new Set(selected).size !== selected.length
  ) {
    return { ok: false, message: REFUSALS.not_found };
  }
  if (selected.length === 0) return { ok: false, message: NONE_TICKED };
  return { ok: true, keys: selected as string[] };
}

const NONE_TICKED = "Tick at least one row to confirm, or press Cancel.";

/** The model's input keys that are set, checked against the card's `fields` and `refuse`. */
function fieldRefusal(
  config: Pick<CardConfig<Role>, "fields" | "refuse">,
  raw: Raw,
): string | null {
  for (const [key, value] of Object.entries(raw)) {
    if (value === "" || value === null || value === undefined) continue;
    const refused =
      config.refuse && Object.hasOwn(config.refuse, key) ? config.refuse[key] : undefined;
    if (refused) return refused;
    if (!Object.hasOwn(config.fields, key)) {
      return `Lira can't set "${key}" on this card. Make that change on the screen.`;
    }
  }
  return null;
}

/** Rows for set values the preview doesn't show, so everything Confirm writes is on the card. */
function extraRows(config: Pick<CardConfig<Role>, "fields">, raw: Raw): LiraCard["changes"] {
  const rows: LiraCard["changes"] = [];
  for (const [key, label] of Object.entries(config.fields)) {
    const value = Object.hasOwn(raw, key) ? raw[key] : undefined;
    if (label === null || value === undefined || value === null || value === "") continue;
    rows.push({ label, after: typeof value === "string" ? value : JSON.stringify(value) });
  }
  return rows;
}

function roleList(roles: readonly ManagerRole[]): string {
  // "Custom role" is a kind, not a pack: it never names who can (CR.5).
  const labels = roles.filter((r) => r !== "custom").map((r) => ROLE_LABELS[r]);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

// ---------------------------------------------------------------------------
// Propose
// ---------------------------------------------------------------------------

export type ProposeOutcome =
  { ok: true; card: LiraCard; summary: string } | { ok: false; refusal: string };

const CANT = "Lira can't offer that change.";

/** Who proposes a card: the person, their company's switches and their role. */
export type ProposeContext<R extends Role = ManagerRole> = Omit<MutationContext, "role"> & {
  role: R;
  modules: Modules;
  /** What the company does (slice L2.13, a card's `applies`); manager contexts always carry it. */
  businessType?: BusinessType;
};

/**
 * Whether the person could make this change at all: role (their packs), the part of the app
 * their custom role shows (CR.5, the card's spec `area`) and the company's switch.
 */
function offerRefusal<R extends Role>(
  table: CardTable<R>,
  ctx: ProposeContext<R>,
  capability: Capability,
): string | null {
  if (!table.isCard(capability) || !Object.hasOwn(table.cards, capability.name)) return CANT;
  const access = accessOf(ctx);
  if (!table.roleAllowed(capability, ctx.role, access)) {
    return isManagerRole(ctx.role)
      ? // Never a custom role's typed name: this goes to the model (security review M1, CR.5).
        `${modelRoleSubject(access)} can't make this change. ${roleList(capability.roles)} can.`
      : "Your role can't make this change.";
  }
  const config = table.cards[capability.name];
  const hidden = config ? hiddenCardConfigArea(config, access) : null;
  if (hidden) return areaHiddenMessage(hidden, access);
  const part = config?.spec.module;
  if (part && !ctx.modules[part]) return "That part of the app is switched off for this company.";
  const notHere = config?.applies?.({ businessType: ctx.businessType, modules: ctx.modules });
  if (notHere) return notHere;
  return null;
}

/** Checks, previews and stores one manager card. Changes nothing in the company's records. */
export async function proposeCard(
  ctx: LiraToolContext,
  capability: Capability,
  rawInput: unknown,
  store: CardStore,
  options: { recorded?: { pin: string; prepared?: Raw | string } } = {},
): Promise<ProposeOutcome> {
  return proposeWith(managerCardTable(store), ctx, capability, rawInput, options);
}

/** Checks, previews and stores one card from `table`. Changes nothing in the company's records. */
export async function proposeWith<R extends Role>(
  table: CardTable<R>,
  ctx: ProposeContext<R>,
  capability: Capability,
  rawInput: unknown,
  /**
   * The eval replay has no database: its recorded preview stands in for the plan and the rows
   * read on the server, and its pin is fixed. `prepared` (L2.5) is what a prepare step that reads
   * more than one row returned, used in place of running it; a string is the refusal it returned
   * (slice L2.13: "which contract?").
   */
  options: { recorded?: { pin: string; prepared?: Raw | string } } = {},
): Promise<ProposeOutcome> {
  const refusal = offerRefusal(table, ctx, capability);
  if (refusal) return { ok: false, refusal };
  const config = table.cards[capability.name]!;
  const store = table.store;
  if (typeof rawInput !== "object" || rawInput === null || Array.isArray(rawInput)) {
    return { ok: false, refusal: "That change needs different input." };
  }
  const cctx: Ctx<R> = {
    supabase: ctx.supabase,
    userId: ctx.userId,
    organisationId: ctx.organisationId,
    role: ctx.role,
    // CR.5: the person's packs and areas, for the card's own role-aware reads.
    access: accessOf(ctx),
  };
  try {
    let raw = formStyle(rawInput as Raw);
    // Everything Confirm would write must be on the card: only the card's own fields.
    const notShown = fieldRefusal(config, raw);
    if (notShown) return { ok: false, refusal: notShown };
    const asked = raw;
    const recordedPrepare = options.recorded?.prepared;
    if (config.prepare && typeof recordedPrepare === "string") {
      return { ok: false, refusal: recordedPrepare };
    } else if (config.prepare && recordedPrepare !== undefined) {
      raw = { ...(recordedPrepare as Raw) };
    } else if (config.prepare) {
      const prepared = await config.prepare(cctx, raw);
      if (typeof prepared === "string") return { ok: false, refusal: prepared };
      raw = prepared;
    }
    // What the prepare step says to show for a value the model gave (slice 12.6), never stored.
    const { [SHOWN_KEY]: shownAs, ...stored } = raw;
    raw = stored;
    const extra = extraRows(config, { ...asked, ...(shownAs as Raw | undefined) });
    if (hasHiddenChars(canonicalJson(raw)) || /[\u2028\u2029]/u.test(canonicalJson(raw))) {
      return { ok: false, refusal: HIDDEN };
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
    // What the change depends on now (Confirm refuses if it has moved since), and the preview,
    // from the same plan when the card has one.
    let preview: CapabilityPreview;
    let pin: string | null = null;
    if (options.recorded) {
      preview = await capability.preview!({ ...cctx, data: parsed.data });
      if (config.plan || config.pin) pin = options.recorded.pin;
    } else if (config.plan) {
      const plan: unknown = await config.plan.make(cctx, parsed.data);
      preview = await config.plan.preview(cctx, parsed.data, plan);
      pin = config.plan.pin(plan);
    } else {
      preview = await capability.preview!({ ...cctx, data: parsed.data });
      if (config.pin) pin = await config.pin(cctx, parsed.data);
    }
    if (preview.cardChanges) preview = { ...preview, changes: preview.cardChanges };
    if (preview.changes.length === 0) return { ok: false, refusal: preview.summary };
    const context =
      config.context && !options.recorded ? await config.context(cctx, parsed.data) : null;
    const shown: CapabilityPreview = context
      ? {
          summary: context.note ? `${preview.summary} ${context.note}` : preview.summary,
          changes: [...context.rows, ...preview.changes],
        }
      : preview;
    const changes = cardChanges(shown, extra, config.more, config.maxRows);
    if (typeof changes === "string") return { ok: false, refusal: changes };
    // A pick card's rows are the stored rows, shown in full (decision 28).
    const pick = config.pick ? pickRows(preview, config.pick.keys(parsed.data)) : null;
    if (typeof pick === "string") return { ok: false, refusal: pick };

    if (pin !== null) raw = { ...raw, [PIN_KEY]: pin };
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
    const summary = clip(shown.summary);
    return {
      ok: true,
      // The model's sentence: the card's, unless it names a person's contact details or people.
      summary: config.forModel ? clip(config.forModel(parsed.data, shown, cctx)) : summary,
      card: {
        token: `${issued.id}.${secret}`,
        title: config.title,
        summary,
        changes,
        ...(config.look ? { link: config.look(parsed.data) } : {}),
        ...(config.confirmLabel ? { confirmLabel: config.confirmLabel } : {}),
        ...(config.needs ? { needs: config.needs } : {}),
        ...(pick ? { pick } : {}),
        expiresAt: new Date(Date.now() + CARD_MINUTES * 60_000).toISOString(),
      },
    };
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      return { ok: false, refusal: error.forModel ?? error.message };
    }
    // Never log the error or the input: either may carry the company's data.
    return { ok: false, refusal: "That preview didn't work just now." };
  }
}

/** Plain JSON Schema for the model, from the schema's input side (form strings). */
function inputJsonSchema<R extends Role>(table: CardTable<R>, capability: Capability) {
  const input = table.cards[capability.name]?.toolInput ?? capability.input!;
  const schema = z.toJSONSchema(input, { io: "input", unrepresentable: "any" }) as Raw;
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
  return createProposeToolsWith(managerCardTable(store), ctx, cardCapabilities(), propose);
}

/** One `propose__` tool per card of `table` among `capabilities` that the person could confirm. */
export function createProposeToolsWith<R extends Role>(
  table: CardTable<R>,
  ctx: ProposeContext<R>,
  capabilities: readonly Capability[],
  propose: (capability: Capability, input: unknown) => Promise<ProposeOutcome> = (c, input) =>
    proposeWith(table, ctx, c, input),
): ProposeTools {
  const cards: LiraCard[] = [];
  const tools: ToolSet = {};
  for (const capability of capabilities) {
    if (offerRefusal(table, ctx, capability)) continue;
    tools[proposeToolName(capability.name)] = tool({
      description: `Proposes this change as a card the person confirms: ${table.cards[capability.name]?.toolDescription ?? capability.description} Nothing changes until they press Confirm.`,
      inputSchema: inputJsonSchema(table, capability),
      execute: async (input: unknown): Promise<ToolOutput> => {
        if (cards.length >= MAX_CARDS_PER_ANSWER) {
          return {
            ok: false,
            refusal: `Lira offers at most ${MAX_CARDS_PER_ANSWER} cards at a time.`,
          };
        }
        const out = await propose(capability, input);
        // L2.20 security review L2: every sentence from a card reaches the model through the
        // reads' in-text filter (the card the person sees keeps its own words).
        if (!out.ok) return { ok: false, refusal: cleanModelText(out.refusal) };
        cards.push(out.card);
        return {
          ok: true,
          data: {
            card: "shown to the person",
            summary: cleanModelText(out.summary),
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

export interface ConfirmSession<R extends Role = ManagerRole> {
  userId: string;
  organisationId: string;
  role: R;
  /** The session's access (CR.5); without it, what the built-in `role` gives. */
  access?: Access;
}

export type ConfirmOutcome =
  | {
      ok: true;
      message: string;
      link: LiraLink | null;
      revalidate: CardConfig["revalidate"];
      /** Text for the person's panel to copy (the payment reminder); never logged. */
      copy?: string;
      /** What happened to each ticked row of a pick card. */
      rows?: { label: string; after: string }[];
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
  /**
   * Slice 9.4 (review L2): whether the company is read-only for its subscription. A card issued
   * before then whose change the subscription pauses is refused at Confirm.
   */
  readOnly?: () => Promise<boolean>;
}

/**
 * Cards whose change a read-only subscription pauses (new regular payroll runs, new or posted
 * invoices, people added, rosters published). The database refuses them too; this says so before
 * the card runs.
 */
export const SUBSCRIPTION_PAUSED_CARDS: ReadonlySet<string> = new Set([
  // New regular payroll runs (final pay, `payroll.create_off_cycle_run`, goes on).
  "payroll.create_run",
  // New invoices, deposits and credit notes, and posting them.
  "invoices.draft_from_unbilled",
  "invoices.create_deposit",
  "invoices.deposit_from_credit",
  "invoices.post",
  "invoices.post_and_send",
  "credit_notes.post",
  // Client emails.
  "invoices.send",
  "credit_notes.send",
  "receipts.send",
  // Adding or importing people, and the invites that make their records.
  "imports.commit",
  "people.create_worker",
  "people.lira_add_worker",
  "onboarding.invite",
  "onboarding.approve",
  // Publishing a roster.
  "roster.publish",
]);

const READ_ONLY_REFUSAL =
  "Paused until the subscription is paid. An owner can pay on Settings > Your Metalira plan.";

/** The person's Confirm click on a manager card: takes the card once and runs its stored input. */
export async function confirmCard(
  session: ConfirmSession,
  token: string,
  deps: ConfirmDeps,
  /** A pick card's keys still ticked (decision 28); refused on any other card. */
  selected?: unknown,
): Promise<ConfirmOutcome> {
  return confirmWith(managerCardTable(deps.store), session, token, deps, undefined, selected);
}

/** What the phone sent with a card that needs it, before anything is taken. */
const NO_CONTEXT = "That card can't be confirmed like this. Ask Lira again.";

/**
 * The card's Confirm context: refused on a card that doesn't use one, required on a card that
 * does, and parsed with the card's own schema. The value is never stored, hashed or logged.
 */
function boundContext(
  config: Pick<CardConfig<Role>, "confirmContext">,
  context: unknown,
): { ok: true; value: unknown } | { ok: false; message: string } {
  if (!config.confirmContext) {
    return context === undefined
      ? { ok: true, value: undefined }
      : { ok: false, message: NO_CONTEXT };
  }
  if (context === undefined) return { ok: false, message: NO_CONTEXT };
  const parsed = config.confirmContext.schema.safeParse(context);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? NO_CONTEXT };
  }
  return { ok: true, value: parsed.data };
}

/**
 * The person's Confirm click on a card of `table`: takes the card once and runs its stored
 * input. `context` is what the phone added at Confirm (a supervisor's location, slice L2.21):
 * checked here before the card is taken, and bound into the input only after the pin check.
 * `selected` is a pick card's keys still ticked (decision 28): checked before the take (none
 * ticked takes nothing), then against the card's own keys, and given to the spec as `selected`.
 */
export async function confirmWith<R extends Role>(
  table: CardTable<R>,
  session: ConfirmSession<R>,
  token: string,
  deps: Pick<ConfirmDeps, "run" | "readOnly">,
  context?: unknown,
  selected?: unknown,
): Promise<ConfirmOutcome> {
  if (!LIRA_CARD_TOKEN.test(token)) return { ok: false, message: REFUSALS.not_found };
  const picked = pickedKeys(selected);
  // Nothing ticked: the card stays open for the person to tick a row or cancel.
  if (!picked.ok) return { ok: false, message: picked.message };
  const [cardId, secret] = token.split(".") as [string, string];
  const armToken = newSecret();
  const store = table.store;
  const taken = await store.take({
    cardId,
    organisationId: session.organisationId,
    userId: session.userId,
    tokenSha256: sha256Hex(secret),
    armSha256: sha256Hex(armToken),
  });
  if (!taken.ok) return { ok: false, message: REFUSALS[taken.reason] };

  const capability = findCapability(taken.capability);
  const config = Object.hasOwn(table.cards, taken.capability)
    ? table.cards[taken.capability]
    : undefined;
  const input = taken.input;
  if (
    !capability ||
    !config ||
    !table.isCard(capability) ||
    typeof input !== "object" ||
    input === null ||
    Array.isArray(input) ||
    sha256Hex(canonicalJson(input)) !== taken.inputSha256
  ) {
    await store.finish(cardId, "refused");
    return { ok: false, message: REFUSALS.not_found };
  }
  const access = accessOf(session);
  if (!table.roleAllowed(capability, session.role, access)) {
    await store.finish(cardId, "refused");
    return { ok: false, message: REFUSALS.forbidden };
  }
  // CR.5: a card in a part of the app the person's role now hides is refused (mutate() checks the
  // spec's area again as it runs).
  const hidden = hiddenCardConfigArea(config, access);
  if (hidden) {
    await store.finish(cardId, "refused");
    return { ok: false, message: areaHiddenMessage(hidden, access) };
  }
  if (SUBSCRIPTION_PAUSED_CARDS.has(taken.capability) && deps.readOnly && (await deps.readOnly())) {
    await store.finish(cardId, "refused");
    return { ok: false, message: READ_ONLY_REFUSAL };
  }
  // The card's own context, as checked before the take (never stored or hashed).
  const bound = boundContext(config, context);
  if (!bound.ok) {
    await store.finish(cardId, "refused");
    return { ok: false, message: bound.message };
  }

  // A pinned card runs only if what it depended on is unchanged (worked out again as the person).
  const { [PIN_KEY]: pinned, ...stored } = input as Raw;
  // A pick card needs the ticked keys, each one of its own; any other card takes none.
  let ticked: string[] | null = null;
  if (config.pick) {
    const own = new Set(config.pick.keys(stored));
    if (!picked.keys || !picked.keys.every((k) => own.has(k))) {
      await store.finish(cardId, "refused");
      return { ok: false, message: NO_CONTEXT };
    }
    ticked = picked.keys;
  } else if (picked.keys !== undefined) {
    await store.finish(cardId, "refused");
    return { ok: false, message: NO_CONTEXT };
  }
  if ((config.pin || config.plan) && typeof pinned !== "string") {
    await store.finish(cardId, "refused");
    return { ok: false, message: REFUSALS.not_found };
  }
  const moved = () => new MutationError("invalid", config.pinMessage ?? FIGURES_CHANGED);
  const { plan, pin } = config;
  const withContext = (data: unknown): unknown =>
    config.confirmContext && bound.value !== undefined
      ? config.confirmContext.bind(data, bound.value)
      : data;
  const spec: AnySpec = plan
    ? {
        ...config.spec,
        // Planned once, as the person: the plan whose pin matches is the plan written.
        run: async (mctx: MutationContext & { data: unknown }) => {
          const now: unknown = await plan.make(mctx, mctx.data);
          if (plan.pin(now) !== pinned) throw moved();
          return plan.write(mctx, now);
        },
      }
    : pin
      ? {
          ...config.spec,
          run: async (mctx: MutationContext & { data: unknown }) => {
            if ((await pin(mctx, mctx.data)) !== pinned) throw moved();
            // Bound only now, after the pin check: the phone's context is never pinned. The pin
            // rides along for a card spec that checks it again inside its own write
            // (`PinnedContext`, the company settings cards); other specs ignore it.
            const runCtx: MutationContext & { data: unknown } & PinnedContext = {
              ...mctx,
              data: withContext(mctx.data),
              pinned,
            };
            return config.spec.run(runCtx);
          },
        }
      : config.confirmContext
        ? {
            ...config.spec,
            run: async (mctx: MutationContext & { data: unknown }) =>
              config.spec.run({ ...mctx, data: withContext(mctx.data) }),
          }
        : config.spec;

  try {
    // The stored input as it was hashed; a pick card's ticked keys ride beside it.
    const runInput = ticked ? { ...stored, selected: ticked } : stored;
    const result = await deps.run(spec, runInput, armToken);
    await store.finish(cardId, "done");
    const done = config.done(result, stored);
    let more: string | null = null;
    if (config.follow) {
      try {
        // Only once the change is saved and the card finished; a failure never undoes it.
        more = (await config.follow(result, session)) ?? null;
      } catch (error) {
        // The change is made; only a notice failed, as on the screens. The name only.
        console.error(
          `lira.card_follow_failed: ${taken.capability} ${error instanceof Error ? error.name : "unknown"}`,
        );
      }
    }
    const copy = config.copy?.(result) ?? null;
    return {
      ok: true,
      ...done,
      message: more ? `${done.message} ${more}` : done.message,
      revalidate: config.revalidate,
      ...(copy ? { copy } : {}),
    };
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      await store.finish(cardId, "refused");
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
    await store.finish(cardId, "failed");
    const cause = error instanceof MutationError ? error.cause : error;
    const code =
      cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "unknown";
    // Codes only: never the card's input.
    console.error(`lira.card_confirm_failed: ${code}`);
    return { ok: false, message: REFUSALS.failed };
  }
}
