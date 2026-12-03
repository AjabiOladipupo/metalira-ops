import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { formatDocumentNumber, MAX_DOCUMENT_NUMBER } from "@/lib/billing/numbers";
import { normaliseReminderWording, reminderWordingProblem } from "@/lib/billing/reminder-text";
import {
  loadReminderFacts,
  NOT_POSTED,
  reminderPinOf,
  reminderTextSpec,
  type CopiedReminder,
} from "@/server/business/collections/reminder-text";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import {
  findNudgeTarget,
  loadNudgeBoard,
  nudgeNoShowSpec,
  nudgeRefusal,
  nudgeSentMessage,
  type NudgeSent,
} from "@/server/workforce/no-show-nudge";

import type { CardConfig } from "./cards";

/**
 * Lira's message cards (slice L2.8; docs/LIRA.md stage 2 decisions 34 and 38). Each runs its
 * capability's own `mutate()` spec as the person, after their click.
 *
 * - **No-show nudge (34).** One fixed message to one of the person's own reportees who hasn't
 *   clocked in: inbox and email, at most one a shift (the database's unique index). The model
 *   names the worker as the person did; the server finds the shift on the person's own live
 *   board. The model writes no words of the message and gets back no name.
 * - **Payment reminder text (38).** The model drafts only a short opening with no numbers and no
 *   late-fee wording. The card shows the whole message with the account masked; its button says
 *   Copy, and only then does the server add the account in full, for owner and Finance, audited
 *   `pii.reveal`. The full text goes to the person's panel to copy, never to the model. Lira and
 *   Metalira never send it.
 */

type Raw = Record<string, unknown>;
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;
type Ctx = Omit<MutationContext, "role"> & { role: string };

const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

const MAX_NAME = 200;

/** A text value the model sent, trimmed; cut one past `max` so an over-long one is refused. */
function text(raw: Raw, key: string, max = MAX_NAME): string {
  const value = Object.hasOwn(raw, key) ? raw[key] : undefined;
  return typeof value === "string" ? value.trim().slice(0, max + 1) : "";
}

/** Case, spacing and width folded, to compare names as a person reads them. */
function fold(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------------------------
// No-show nudge (decision 34)
// ---------------------------------------------------------------------------------------------

const NUDGE_INPUT = z.object({
  worker: z
    .string()
    .describe("The worker to nudge, by name or staff ID, as the person said it."),
  site: z
    .string()
    .optional()
    .describe("The site, only when the worker has missed more than one shift now."),
});

/** The shift to nudge about, found on the person's own board: never an id from the model. */
async function prepareNudge(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const who = text(raw, "worker");
  if (!who) return "Say which worker to nudge, by name or staff ID.";
  if (who.length > MAX_NAME) return "That name is too long.";
  const site = text(raw, "site");
  const board = await loadNudgeBoard(ctx);
  const key = fold(who);
  let rows = board.rows.filter(
    (r) => fold(r.workerName) === key || (r.staffId !== null && fold(r.staffId) === key),
  );
  if (site) rows = rows.filter((r) => fold(r.siteName) === fold(site));
  if (rows.length === 0) {
    return `Nobody called ${who} is on your team's live board now. Lira nudges your own reportees only, on a shift that has started.`;
  }
  const workers = new Set(rows.map((r) => r.workerId));
  if (workers.size > 1) {
    return `${workers.size} people on your team are called ${who}. Name them by staff ID.`;
  }
  const open = rows.filter((r) => nudgeRefusal(r, board.at) === null);
  if (open.length === 0) return nudgeRefusal(rows[0]!, board.at)!;
  if (open.length > 1) return "That worker has missed more than one shift now. Say which site.";
  return { assignmentId: open[0]!.assignmentId };
}

/** What the message depends on: the shift, its worker, site and start, as the card showed them. */
async function pinNudge(ctx: ReadCtx, data: { assignmentId: string }): Promise<string> {
  const target = await findNudgeTarget(ctx, data.assignmentId);
  if (typeof target === "string") throw new MutationError("invalid", target);
  const { row, timeZone } = target;
  return sha256Hex(
    JSON.stringify([
      row.assignmentId,
      row.workerId,
      row.siteName,
      row.postName,
      row.startsAt,
      timeZone,
    ]),
  );
}

const NUDGE_CARD: CardConfig = {
  spec: nudgeNoShowSpec,
  title: "Nudge a no-show",
  toolInput: NUDGE_INPUT,
  fields: { worker: null, site: null },
  refuse: {
    assignmentId: "Name the worker as the person did; Lira finds the shift on their board.",
    message: "The nudge's words are fixed. Lira can't change them.",
    body: "The nudge's words are fixed. Lira can't change them.",
  },
  prepare: prepareNudge,
  pin: pinNudge,
  pinMessage: "That shift changed since the card was made. Ask Lira again.",
  // The person sees the worker, the site and the words; the model only that a nudge is ready.
  forModel: () =>
    "Sends the worker the fixed no-show message in the worker app and by email once the person presses Confirm. At most one nudge a shift.",
  toolDescription:
    "Sends one of the person's own reportees who hasn't clocked in a fixed message: \"You were due at {site} at {time}. Clock in or tell your line manager.\" In the worker app and by email, at most one a shift. The words can't be changed.",
  done: (result) => {
    const r = result as Partial<NudgeSent> | null;
    return {
      message: nudgeSentMessage(r?.email),
      link: { href: "/app/team", label: "Open My team" },
    };
  },
  revalidate: [{ path: "/app/team" }],
};

// ---------------------------------------------------------------------------------------------
// Payment reminder text (decision 38)
// ---------------------------------------------------------------------------------------------

const REMINDER_INPUT = z.object({
  invoiceNumber: z.string().describe("The posted invoice's number, such as INV-0412."),
  wording: z
    .string()
    .describe(
      "A short polite opening, 10 to 200 characters, one line, in plain English letters and simple punctuation. No numbers (in figures or words), amounts, dates, bank or account words, bank names, links, fees, charges, interest, penalties or legal threats: the server adds the invoice line and the pay line.",
    ),
});

/** "INV-0412", "inv 412", "INV0412": the invoice number as the database writes it. */
export function invoiceNumberOf(value: string): string | null {
  const match = /^INV[\s/-]*0*(\d{1,9})$/i.exec(value.trim());
  const n = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(n) && n >= 1 && n <= MAX_DOCUMENT_NUMBER
    ? formatDocumentNumber("invoice", n)
    : null;
}

/** The posted invoice by its number, read as the person; the opening checked before any card. */
async function prepareReminder(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const number = invoiceNumberOf(text(raw, "invoiceNumber"));
  if (!number) return "Say which posted invoice, by its number (such as INV-0412).";
  const wording = normaliseReminderWording(text(raw, "wording", 400));
  const problem = reminderWordingProblem(wording);
  if (problem) return problem;
  const { data, error } = await ctx.supabase
    .from("invoices")
    .select("id, lifecycle")
    .eq("organisation_id", ctx.organisationId)
    .eq("number", number)
    .maybeSingle();
  if (error) return "That invoice couldn't be read just now. Try again in a minute.";
  if (!data || data.lifecycle !== "posted" || !UUID.test(data.id)) return NOT_POSTED;
  return { invoiceId: data.id, wording };
}

/** What the copied text depends on: the invoice, what is owed, the due date and the account. */
async function pinReminder(ctx: ReadCtx, data: { invoiceId: string }): Promise<string> {
  return sha256Hex(reminderPinOf(await loadReminderFacts(ctx, data.invoiceId)));
}

const REMINDER_CARD: CardConfig = {
  spec: reminderTextSpec,
  title: "Payment reminder to send yourself",
  toolInput: REMINDER_INPUT,
  fields: { invoiceNumber: null, wording: null },
  refuse: {
    invoiceId: "Name the invoice by its number.",
    accountNumber: "Lira never handles the account number. Copy adds it.",
    bankAccount: "Lira never handles the account number. Copy adds it.",
  },
  prepare: prepareReminder,
  pin: pinReminder,
  pinMessage: "What is owed or the bank account changed since the card was made. Ask Lira again.",
  confirmLabel: "Copy",
  forModel: (_data: unknown, shown: CapabilityPreview) => {
    const number = shown.changes.find((c) => c.label === "Invoice")?.after ?? "the invoice";
    return `The reminder for ${number} is on the card. When the person presses Copy, the server adds the bank account and they send it themselves; Metalira doesn't send it.`;
  },
  toolDescription:
    "Drafts a payment reminder for one posted invoice that the person copies and sends themselves (email or WhatsApp). You write only a short polite opening; the server adds the invoice number, what is still owed, the due date and the bank account. Never sends anything.",
  copy: (result) => {
    const r = result as Partial<CopiedReminder> | null;
    return typeof r?.text === "string" && r.text ? r.text : null;
  },
  done: (result) => {
    const r = result as Partial<CopiedReminder> | null;
    const id = typeof r?.invoiceId === "string" && UUID.test(r.invoiceId) ? r.invoiceId : null;
    return {
      message:
        "The reminder is ready with the bank account in full. Send it yourself; Metalira doesn't send it.",
      link: id ? { href: `/app/invoices/${id}`, label: "Open the invoice" } : null,
    };
  },
  revalidate: [],
};

/** The L2.8 message cards, added to LIRA_CARDS (cards.ts). */
export const MESSAGE_CARDS: Readonly<Record<string, CardConfig>> = {
  "team.nudge_no_show": NUDGE_CARD,
  "invoices.reminder_text": REMINDER_CARD,
};
