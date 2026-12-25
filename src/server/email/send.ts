import "server-only";

import { isValidElement, type ReactElement } from "react";
import { Resend } from "resend";
import { z } from "zod";
import { emailClosedTo, isAccountEmail } from "./branch-closed";
import { DEFAULT_EMAIL_FROM, isProductionEmailEnv } from "./config";
import { renderEmail } from "./render";

/** Thrown when sending is impossible because configuration is missing (production only). */
export class EmailConfigError extends Error {
  override name = "EmailConfigError";
}

/** Thrown when Resend rejects or fails a send. Never carries the recipient or body. */
export class EmailSendError extends Error {
  override name = "EmailSendError";
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number | null,
  ) {
    super(message);
  }
}

// Resend tag names and values: ASCII letters, numbers, underscores or dashes, at most 256.
const tagPart = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+$/);

export const sendEmailSchema = z.object({
  to: z.email(),
  // No CR, LF or other control characters: the subject can carry user text (an organisation
  // name), so header and log injection must be impossible whatever Resend does.
  subject: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\p{Cc}]*$/u, "Subject must not contain control characters"),
  react: z.custom<ReactElement>((value) => isValidElement(value), {
    message: "Expected a React Email element",
  }),
  text: z.string().min(1).optional(),
  replyTo: z.email().optional(),
  tags: z
    .array(z.object({ name: tagPart, value: tagPart }))
    .max(10)
    .optional(),
  /** Resend drops a repeat send with the same key within 24 hours. */
  idempotencyKey: z.string().min(1).max(256).optional(),
  /** The Playwright build may read this one in its local inbox (testEmailSink). Nowhere else. */
  testInbox: z.boolean().optional(),
});

export type SendEmailInput = z.input<typeof sendEmailSchema> & {
  /**
   * Slice 4.3c: the one message about a company that a manager limited to branches gets. Set only
   * for an address public.branch_leave_deciders answered (the worker is at their branches).
   */
  branchDecider?: boolean;
};

export type SendEmailResult =
  | { status: "sent"; id: string }
  /** `branch_limit`: the address is a manager limited to branches (slice 4.3b). */
  | { status: "skipped"; reason: "no_api_key" | "branch_limit" };

/** "ada@example.com" becomes "a***@example.com". Logs never carry a full address. */
export function maskEmail(address: string): string {
  const at = address.lastIndexOf("@");
  if (at < 1) return "***";
  return `${address[0]}***${address.slice(at)}`;
}

let cached: { key: string; client: Resend } | undefined;

function resendClient(key: string): Resend {
  if (cached?.key !== key) cached = { key, client: new Resend(key) };
  return cached.client;
}

/**
 * True when this deployment can send email (RESEND_API_KEY is set). For a change that should not
 * happen unless its email goes out (slice U.2's bulk invite resend).
 */
export function emailIsConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

/**
 * Sends one email through Resend. Every outbound message goes through here.
 *
 * Without RESEND_API_KEY it throws EmailConfigError in production and, everywhere else
 * (development, tests, Vercel previews), logs a masked line and returns `skipped`.
 */
export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const email = sendEmailSchema.parse(input);
  const apiKey = process.env.RESEND_API_KEY?.trim();

  // Slice 4.3b: nothing about the company reaches a manager limited to branches.
  const type = email.tags?.find((tag) => tag.name === "type")?.value;
  if (!isAccountEmail(type) && !(input.branchDecider && type === "leave_line_manager")) {
    if (await emailClosedTo(email.to)) return { status: "skipped", reason: "branch_limit" };
  }

  if (!apiKey) {
    const sink = email.testInbox ? testEmailSink() : null;
    if (sink) {
      const { html, text } = await renderEmail(email.react);
      const from = { name: "Metalira Ops", address: senderAddress(DEFAULT_EMAIL_FROM) };
      const sent = await sendToSink(
        sink,
        from,
        { ...email, to: [email.to], companyName: null },
        html,
        text,
      );
      if (sent.status === "sent") return sent;
    }
    if (isProductionEmailEnv()) {
      throw new EmailConfigError("RESEND_API_KEY is not set");
    }
    // Log the template tag, never the subject: the subject can carry user-chosen text.
    console.warn(
      `[email] RESEND_API_KEY not set, skipped: type=${type ?? "untagged"} to ${maskEmail(email.to)}`,
    );
    return { status: "skipped", reason: "no_api_key" };
  }

  const rendered = await renderEmail(email.react);
  const html = rendered.html;
  const text = email.text ?? rendered.text;
  const from = process.env.EMAIL_FROM?.trim() || DEFAULT_EMAIL_FROM;

  const { data, error } = await resendClient(apiKey).emails.send(
    {
      from,
      to: email.to,
      subject: email.subject,
      html,
      text,
      ...(email.replyTo ? { replyTo: email.replyTo } : {}),
      ...(email.tags ? { tags: email.tags } : {}),
    },
    email.idempotencyKey ? { idempotencyKey: email.idempotencyKey } : undefined,
  );

  if (error) {
    throw new EmailSendError(
      `Resend rejected the email: ${error.message}`,
      error.name,
      error.statusCode,
    );
  }
  return { status: "sent", id: data.id };
}

// ---------------------------------------------------------------------------
// Client billing email (slice 6.3; docs/PHASE_6.md decisions 19 and 20)
// ---------------------------------------------------------------------------

/** Letters that pass for one of "metalira": Cyrillic, Greek, small capitals and digits; i, l, y, 1 and | look alike. */
const LOOKS_LIKE: Record<string, string> = {
  а: "a",
  ɑ: "a",
  α: "a",
  "4": "a",
  "@": "a",
  е: "e",
  ε: "e",
  є: "e",
  "3": "e",
  і: "i",
  ı: "i",
  ι: "i",
  l: "i",
  ӏ: "i",
  ⅼ: "i",
  ł: "i",
  "1": "i",
  "|": "i",
  "!": "i",
  м: "m",
  μ: "m",
  т: "t",
  τ: "t",
  "7": "t",
  г: "r",
  ř: "r",
  y: "i",
  у: "i",
  ᴍ: "m",
  ᴇ: "e",
  ᴛ: "t",
  ᴀ: "a",
  ʟ: "i",
  ɪ: "i",
  ʀ: "r",
};

const ONE_WORD = /m+e+t+a+i{2,}r+a+/;
const META = /^m+e+t+a+$/;
const LIRA = /^i{2,}r+a+/;

/**
 * Whether a name says Metalira, or something that reads like it: "Meta Lira", "METAL1RA", "Metallira",
 * "Меtаlirа". Word by word, so "Metal Iran Ltd" and "Kemet Alira" are left alone.
 */
export function namesMetalira(name: string | null): boolean {
  const plain = (name ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  const read = [...plain.replace(/rn/g, "m")].map((c) => LOOKS_LIKE[c] ?? c).join("");
  const words = read
    // Spelled out, letter by letter: "M.e.t.a.l.i.r.a".
    .replace(/(?<![a-z])[a-z](?:[^a-z]+[a-z](?![a-z]))+/g, (m) => m.replace(/[^a-z]/g, ""))
    .split(/[^a-z]+/)
    .filter(Boolean);
  return words.some(
    (word, i) => ONE_WORD.test(word) || (META.test(word) && LIRA.test(words[i + 1] ?? "")),
  );
}

/**
 * "Adebayo Facility Services via Metalira Ops": letters, numbers and plain punctuation only. A
 * company name that names Metalira is never used as a sender (security review M2): the email
 * goes out as "Invoice via Metalira Ops" instead.
 */
export function clientSenderName(companyName: string | null): string {
  const clean = (companyName ?? "")
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9 &.'()-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64)
    .trim();
  if (namesMetalira(companyName)) {
    return "Invoice via Metalira Ops";
  }
  return clean ? `${clean} via Metalira Ops` : "Metalira Ops";
}

/** The address part of EMAIL_FROM ("Metalira Ops <dipo@metaliratech.com>" gives the address). */
export function senderAddress(from: string): string {
  const inBrackets = /<([^<>\s]+@[^<>\s]+)>\s*$/.exec(from)?.[1];
  const address = inBrackets ?? from.trim();
  return z.email().parse(address);
}

const attachmentSchema = z.object({
  filename: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.pdf$/),
  content: z.custom<Uint8Array>(
    (b) => b instanceof Uint8Array && b.length > 0 && b.length <= 5 * 1024 * 1024,
    { message: "Attach a PDF of 5 MB or less" },
  ),
  contentType: z.literal("application/pdf"),
});

export const clientEmailSchema = z.object({
  to: z.array(z.email()).min(1).max(10),
  cc: z.array(z.email()).max(1).optional(),
  replyTo: z.email().optional(),
  /** The company sending, so only its own limited managers are refused. */
  organisationId: z.uuid().optional(),
  /** The company sending, shown as "<name> via Metalira Ops". */
  companyName: z.string().max(300).nullable(),
  subject: sendEmailSchema.shape.subject,
  react: sendEmailSchema.shape.react,
  text: z.string().min(1).optional(),
  attachments: z.array(attachmentSchema).max(2).optional(),
  tags: sendEmailSchema.shape.tags,
  idempotencyKey: sendEmailSchema.shape.idempotencyKey,
});

export type ClientEmailInput = z.input<typeof clientEmailSchema>;

export type ClientEmailResult = { status: "sent"; id: string } | { status: "not_configured" };

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The local test inbox (Mailpit, the local Supabase stack's) the Playwright build sends client
 * emails to, so a spec can read the email and its attachment. Only from METALIRA_TEST_EMAIL_SINK
 * together with METALIRA_E2E=1 (both set only by tests/e2e/helpers/server-env.ts), only at a
 * loopback address, and never on Vercel.
 */
export function testEmailSink(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const raw = env.METALIRA_TEST_EMAIL_SINK?.trim();
  if (!raw || env.VERCEL || env.METALIRA_E2E !== "1") return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

async function sendToSink(
  sink: string,
  from: { name: string; address: string },
  email: z.output<typeof clientEmailSchema>,
  html: string,
  text: string,
): Promise<ClientEmailResult> {
  const res = await fetch(`${sink}/api/v1/send`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      From: { Email: from.address, Name: from.name },
      To: email.to.map((Email) => ({ Email })),
      Cc: (email.cc ?? []).map((Email) => ({ Email })),
      ReplyTo: email.replyTo ? [{ Email: email.replyTo }] : [],
      Subject: email.subject,
      HTML: html,
      Text: text,
      Attachments: (email.attachments ?? []).map((a) => ({
        Content: Buffer.from(a.content).toString("base64"),
        Filename: a.filename,
        ContentType: a.contentType,
      })),
    }),
  });
  if (!res.ok) throw new EmailSendError("The test inbox refused the email", "sink", res.status);
  const body = (await res.json().catch(() => ({}))) as { ID?: unknown };
  return { status: "sent", id: typeof body.ID === "string" ? body.ID : "sink" };
}

/**
 * Sends one client billing email (invoice now; credit notes, receipts and reminders from 6.6 to
 * 6.8): from Metalira's verified sending domain with the company's name as the sender name,
 * `Reply-To` the company's invoice email, a copy to it, and the PDF attached. The caller claims it
 * under the billing caps first (claim_billing_email) and records the outcome; nothing here logs
 * an address, the subject, the body or the attachment.
 *
 * Without RESEND_API_KEY it throws EmailConfigError in production and otherwise returns
 * `not_configured`, except in the Playwright build, which sends to the local test inbox.
 */
export async function sendClientEmail(input: ClientEmailInput): Promise<ClientEmailResult> {
  const email = clientEmailSchema.parse(input);
  // Slice 4.3c: client documents (money) never reach a manager of this company who is limited to
  // branches. The billing senders leave them out before claiming the send (loadRecipients), so
  // this only refuses whole what slipped through: nobody dropped is ever recorded as sent.
  for (const address of [...email.to, ...(email.cc ?? [])]) {
    if (await emailClosedTo(address, email.organisationId)) {
      throw new EmailSendError(
        "A recipient is a manager limited to branches",
        "branch_limit",
        null,
      );
    }
  }
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const fromRaw = process.env.EMAIL_FROM?.trim() || DEFAULT_EMAIL_FROM;
  const from = { name: clientSenderName(email.companyName), address: senderAddress(fromRaw) };

  if (!apiKey) {
    const sink = testEmailSink();
    if (sink) {
      const rendered = await renderEmail(email.react);
      return sendToSink(sink, from, email, rendered.html, email.text ?? rendered.text);
    }
    if (isProductionEmailEnv()) throw new EmailConfigError("RESEND_API_KEY is not set");
    const type = email.tags?.find((tag) => tag.name === "type")?.value ?? "untagged";
    console.warn(`[email] RESEND_API_KEY not set, skipped: type=${type}`);
    return { status: "not_configured" };
  }

  const rendered = await renderEmail(email.react);
  const { data, error } = await resendClient(apiKey).emails.send(
    {
      from: `"${from.name}" <${from.address}>`,
      to: email.to,
      ...(email.cc && email.cc.length > 0 ? { cc: email.cc } : {}),
      subject: email.subject,
      html: rendered.html,
      text: email.text ?? rendered.text,
      ...(email.replyTo ? { replyTo: email.replyTo } : {}),
      ...(email.attachments
        ? {
            attachments: email.attachments.map((a) => ({
              filename: a.filename,
              content: Buffer.from(a.content),
              contentType: a.contentType,
            })),
          }
        : {}),
      ...(email.tags ? { tags: email.tags } : {}),
    },
    email.idempotencyKey ? { idempotencyKey: email.idempotencyKey } : undefined,
  );
  if (error) {
    throw new EmailSendError(
      `Resend rejected the email: ${error.message}`,
      error.name,
      error.statusCode,
    );
  }
  return { status: "sent", id: data.id };
}
