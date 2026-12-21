import type { AppMode } from "@/lib/app-mode";

/**
 * Business as one chain (slice 11.10): Clients, Ready to bill, Invoices, Money in, with a count
 * on each step and a "next" button at the end of each screen. Pure: the pages read the counts
 * (under the person's own RLS) and the person's access, this file only decides what the chain
 * says. It never works out an amount and never says an invoice is sent or paid: a count is how
 * many things wait in that step, and each phrase says what they are.
 */

export type ChainKey = "clients" | "ready" | "invoices" | "money_in";

/**
 * Where the step sits against the screen the person is on: the screen itself, a step before it,
 * a step after it. Styling only: "done" is never a tick or a claim that the step is finished.
 */
export type ChainState = "current" | "done" | "next";

export const CHAIN_HREFS: Record<ChainKey, string> = {
  clients: "/app/clients",
  ready: "/app/unbilled",
  invoices: "/app/invoices",
  money_in: "/app/collections",
};

const LABELS: Record<ChainKey, string> = {
  clients: "Clients",
  ready: "Ready to bill",
  invoices: "Invoices",
  money_in: "Money in",
};

const ORDER: readonly ChainKey[] = ["clients", "ready", "invoices", "money_in"];

/** Each count is null when the person's role can't read it or the read failed: never shown as 0. */
export interface ChainCounts {
  /** Active clients (the Clients screen's heading). */
  clients: number | null;
  /** Invoices the Ready to bill screen would draft now (its "Draft N invoices" button). */
  toDraft: number | null;
  /** Draft invoices (the Invoices screen's Drafts filter). */
  drafts: number | null;
  /** Posted invoices with something still owing (each has an Outstanding amount on Invoices). */
  open: number | null;
  /** Bank credits waiting for a decision (Money in: Suggested plus Not matched). */
  waiting: number | null;
}

export interface ChainStep {
  key: ChainKey;
  label: string;
  href: string;
  /** How many wait in this step; null shows no number at all. */
  count: number | null;
  /** The words after the number ("invoices to draft"); empty when `count` is null. */
  hint: string;
  state: ChainState;
}

export interface ChainInput {
  /** The screen the chain sits on; Ready to bill counts as Invoices when Simple folds it in. */
  current: ChainKey | null;
  appMode: AppMode;
  /** Whether the person may open each screen (canAccessHref); a step they can't open is left out. */
  canOpen: Record<ChainKey, boolean>;
  counts: ChainCounts;
}

export function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-NG")} ${n === 1 ? one : many}`;
}

/** Simple mode keeps Ready to bill inside Invoices, as the menu does (slice 11.8), for anyone who can open both. */
export function chainFolded(
  appMode: AppMode,
  canOpen: Pick<Record<ChainKey, boolean>, "ready" | "invoices">,
): boolean {
  return appMode === "simple" && canOpen.ready && canOpen.invoices;
}

function invoicesPart(counts: ChainCounts, folded: boolean): Pick<ChainStep, "count" | "hint"> {
  const { toDraft, drafts, open } = counts;
  if (drafts === null || open === null || (folded && toDraft === null)) {
    return { count: null, hint: "" };
  }
  const ready = folded ? (toDraft ?? 0) : 0;
  const count = ready + drafts + open;
  const parts = [
    folded && ready > 0 ? `${ready.toLocaleString("en-NG")} to draft` : "",
    drafts > 0 ? plural(drafts, "draft", "drafts") : "",
    open > 0 ? `${open.toLocaleString("en-NG")} unpaid` : "",
  ].filter(Boolean);
  return { count, hint: parts.length > 0 ? parts.join(", ") : "none open" };
}

function stepCount(
  key: ChainKey,
  counts: ChainCounts,
  folded: boolean,
): Pick<ChainStep, "count" | "hint"> {
  switch (key) {
    case "clients":
      return counts.clients === null
        ? { count: null, hint: "" }
        : {
            count: counts.clients,
            hint: counts.clients === 1 ? "active client" : "active clients",
          };
    case "ready":
      return counts.toDraft === null
        ? { count: null, hint: "" }
        : {
            count: counts.toDraft,
            hint: counts.toDraft === 1 ? "invoice to draft" : "invoices to draft",
          };
    case "invoices":
      return invoicesPart(counts, folded);
    case "money_in":
      return counts.waiting === null
        ? { count: null, hint: "" }
        : {
            count: counts.waiting,
            hint: counts.waiting === 1 ? "payment to match" : "payments to match",
          };
  }
}

/**
 * The chain for one person: only steps they may open, in order, Ready to bill folded into
 * Invoices in Simple mode. With no `current` (or a current that isn't among the steps) no step is
 * current and every step reads as "next".
 */
export function buildChain(input: ChainInput): ChainStep[] {
  const folded = chainFolded(input.appMode, input.canOpen);
  const keys = ORDER.filter((key) => input.canOpen[key] && !(folded && key === "ready"));
  const current: ChainKey | null = folded && input.current === "ready" ? "invoices" : input.current;
  const at = current ? keys.indexOf(current) : -1;
  return keys.map((key, i): ChainStep => {
    const state: ChainState = at < 0 ? "next" : i === at ? "current" : i < at ? "done" : "next";
    return {
      key,
      label: LABELS[key],
      href: CHAIN_HREFS[key],
      ...stepCount(key, input.counts, folded),
      state,
    };
  });
}

// ---------------------------------------------------------------------------
// Next buttons
// ---------------------------------------------------------------------------

export interface NextAction {
  /** What the person can press; null when there is only the sentence. */
  label: string | null;
  href: string | null;
  /** One plain sentence about where things stand. */
  text: string;
}

export interface ClientNextInput {
  archived: boolean;
  needsDetails: boolean;
  activeContracts: number;
  /** Invoices Ready to bill would draft for this client; null when unknown. */
  toDraft: number | null;
  clientId: string;
  canEditClient: boolean;
  canEditContracts: boolean;
  canOpenReadyToBill: boolean;
}

/**
 * What comes next on a client: billing details, a contract, then Ready to bill. Null for an
 * archived client (nothing is due) and when the person can do none of it.
 */
export function clientNextStep(input: ClientNextInput): NextAction | null {
  if (input.archived) return null;
  if (input.needsDetails) {
    return input.canEditClient
      ? {
          label: "Add billing details",
          href: `/app/clients/${input.clientId}/edit`,
          text: "This client needs a billing address and a billing contact before it can be invoiced.",
        }
      : {
          label: null,
          href: null,
          text: "This client needs billing details before it can be invoiced. Ask an owner or an operations manager to add them.",
        };
  }
  if (input.activeContracts === 0) {
    return input.canEditContracts
      ? {
          label: "Add a contract",
          href: `/app/clients/${input.clientId}/contracts/new`,
          text: "No active contract yet. A contract says what you do for this client and what you charge.",
        }
      : {
          label: null,
          href: null,
          text: "No active contract yet. Ask an owner or an operations manager to add one.",
        };
  }
  if (!input.canOpenReadyToBill) return null;
  if (input.toDraft !== null && input.toDraft > 0) {
    return {
      label: "Create invoice",
      href: CHAIN_HREFS.ready,
      text: `${plural(input.toDraft, "invoice is", "invoices are")} ready to draft for this client. Drafts stay editable until you post them.`,
    };
  }
  return {
    label: "Ready to bill",
    href: CHAIN_HREFS.ready,
    text:
      input.toDraft === 0
        ? "Nothing is ready to bill for this client yet. Approved work shows in Ready to bill."
        : "See what is ready to bill for this client in Ready to bill.",
  };
}

export type InvoiceSendState = "not_sent" | "sending" | "sent" | "failed" | "unknown";

/** The state of the invoice email from its send rows (kind invoice only). */
export function invoiceSendState(
  sends: readonly { kind: string; status: string }[] | null,
): InvoiceSendState {
  if (sends === null) return "unknown";
  const mine = sends.filter((s) => s.kind === "invoice");
  if (mine.some((s) => s.status === "sent")) return "sent";
  if (mine.some((s) => s.status === "pending")) return "sending";
  if (mine.length > 0) return "failed";
  return "not_sent";
}

export interface PostedInvoiceNextInput {
  /** Something is still owing on it (outstanding above ₦0). A settled invoice has no next step. */
  owing: boolean;
  sendState: InvoiceSendState;
  /** The person may send it (owner, super admin, Finance). */
  canSend: boolean;
  /** The client has a contact it would go to. */
  hasRecipient: boolean;
  /** The person may upload and import a bank statement and open Money in. */
  canUploadStatement: boolean;
}

export interface PostedInvoiceNext {
  /** Where the invoice stands as an email, in plain words; "" when unknown. */
  sendText: string;
  /** "Send to the client" (or "Send again"), pointing at the Send section on the page. */
  send: { label: string; href: string } | null;
  /** The plain line about the bank statement with its button; null when the person can't. */
  statement: { text: string; label: string; href: string } | null;
}

export const SEND_ANCHOR = "#send-heading";
export const STATEMENTS_HREF = "/app/collections/statements";

/**
 * What follows a posted invoice. The email line says only what is recorded (never "delivered" or
 * "read"), and nothing here says the client has paid: the statement line is shown only while
 * something is still owing, and payment appears when a bank statement credit is matched.
 */
export function postedInvoiceNext(input: PostedInvoiceNextInput): PostedInvoiceNext | null {
  if (!input.owing) return null;
  const sendText =
    input.sendState === "sent"
      ? "Emailed to the client."
      : input.sendState === "sending"
        ? "The email to the client is being sent."
        : input.sendState === "failed"
          ? "The email to the client didn't go."
          : input.sendState === "not_sent"
            ? "Not emailed to the client yet."
            : "";
  const canSendNow = input.canSend && input.hasRecipient;
  const send =
    canSendNow && (input.sendState === "not_sent" || input.sendState === "failed")
      ? {
          label: input.sendState === "failed" ? "Send again" : "Send to the client",
          href: SEND_ANCHOR,
        }
      : null;
  const statement = input.canUploadStatement
    ? {
        text: "When the client pays, upload your bank statement. The payment is matched to this invoice from it.",
        label: "Upload bank statement",
        href: STATEMENTS_HREF,
      }
    : null;
  return { sendText, send, statement };
}

/**
 * After a statement import: the credits it left waiting in Suggested. Null when none, or when
 * the person can't open Money in. The count is this statement's alone (the Suggested tab lists
 * every credit still waiting, this statement's among them); the sentence says nothing is paid yet.
 */
export function importNextStep(input: {
  suggested: number;
  canOpenMoneyIn: boolean;
}): NextAction | null {
  if (input.suggested <= 0 || !input.canOpenMoneyIn) return null;
  return {
    label: `${plural(input.suggested, "payment", "payments")} suggested: review ${input.suggested === 1 ? "it" : "them"}`,
    href: `${CHAIN_HREFS.money_in}?tab=suggested`,
    text: "A suggested match is not recorded as paid until you accept it.",
  };
}
