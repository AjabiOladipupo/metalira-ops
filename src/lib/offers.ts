import { z } from "zod";

/**
 * Job offers to people not in the app yet (slice 2.2b): the words for where one stands, and the shapes the
 * database answers in. Isomorphic. Who sees what is the database's decision (migration 20270112200000).
 */

/** The public page. The part after it is a secret: src/lib/observability/scrub.ts takes it out of reports. */
export const OFFER_LINK_PATH = "/letter";
export const OFFERS_PATH = "/app/people/letters/offers";
export const OFFER_LINK_DAYS = 14;
export const OFFER_LINKS = 5;
export const MAX_OFFER_REASON = 300;

export const OFFER_STATES = [
  "sent",
  "opened",
  "not_sent",
  "no_answer",
  "locked",
  "accepted",
  "joining",
  "joined",
  "declined",
  "withdrawn",
  "closed",
  "wrong_address",
] as const;
export type OfferState = (typeof OFFER_STATES)[number];

/** "Accepted by link", never "signed": nobody signed in. */
export const OFFER_STATE_LABELS: Record<OfferState, string> = {
  sent: "Sent, not opened yet",
  opened: "Opened, not answered yet",
  not_sent: "The email didn't go",
  no_answer: "No answer, and the link has ended",
  locked: "The link closed after 5 wrong addresses",
  accepted: "Accepted by link",
  joining: "Accepted. Waiting for them to sign in the app",
  joined: "Accepted, then signed in the app",
  declined: "Declined",
  withdrawn: "Withdrawn",
  closed: "Accepted, but not joining",
  wrong_address: "Answered by somebody else: it went to the wrong address",
};
export const OFFER_STATE_TONES: Record<OfferState, "done" | "pending" | "partial" | "action"> = {
  sent: "pending",
  opened: "partial",
  not_sent: "action",
  no_answer: "action",
  locked: "action",
  accepted: "action",
  joining: "partial",
  joined: "done",
  declined: "pending",
  withdrawn: "pending",
  closed: "pending",
  wrong_address: "pending",
};

export const OFFER_LISTS = ["waiting", "todo", "answered", "all"] as const;
export type OfferList = (typeof OFFER_LISTS)[number];
export const OFFER_LIST_LABELS: Record<OfferList, string> = {
  waiting: "Waiting",
  todo: "Accepted, to do",
  answered: "Finished",
  all: "All",
};

/** Said wherever an acceptance shows: on screen, on the PDF and in the help. */
export const LINK_ACCEPTANCE =
  "Accepted from a link sent to this address. Nobody signed in, so this is weaker than signing in the app: whoever reads that mailbox could have accepted.";

const optional = <T extends z.ZodType>(schema: T) => schema.nullish().transform((v) => v ?? null);

export const offerPreviewSchema = z.object({
  version_id: z.uuid(),
  name: z.string(),
  email: z.string(),
  person: z.string(),
  body: z.string(),
  company_name: z.string(),
  company_address: optional(z.string()),
  signer_name: z.string(),
  signer_role: z.string(),
  missing: z.array(z.string()),
  address: optional(z.enum(["here", "waiting", "left"])),
  same_name: z.boolean(),
  left_today: z.number(),
  emails_left: z.number(),
});
export type OfferPreview = z.output<typeof offerPreviewSchema>;

export const offersListSchema = z.object({
  counts: z.object({
    waiting: z.number(),
    todo: z.number(),
    answered: z.number(),
    all: z.number(),
  }),
  total: z.number(),
  rows: z.array(
    z.object({
      id: z.uuid(),
      person: z.string(),
      email: z.string(),
      name: z.string(),
      sent_at: z.string(),
      answered_at: optional(z.string()),
      state: z.enum(OFFER_STATES),
    }),
  ),
});
export type OffersList = z.output<typeof offersListSchema>;

export const offerFactsSchema = z.object({
  id: z.uuid(),
  person: z.string(),
  email: z.string(),
  name: z.string(),
  template_id: z.uuid(),
  version: z.number(),
  job_title: optional(z.string()),
  start_date: optional(z.string()),
  status: z.enum(["sent", "accepted", "declined", "withdrawn"]),
  state: z.enum(OFFER_STATES),
  sent_at: z.string(),
  signer_name: z.string(),
  signer_role: z.string(),
  answered_at: optional(z.string()),
  reason: optional(z.string()),
  withdrawn_kind: optional(z.enum(["taken_back", "wrong_address"])),
  withdrawn_by: optional(z.string()),
  closed_at: optional(z.string()),
  closed_note: optional(z.string()),
  closed_by: optional(z.string()),
  misdirected_at: optional(z.string()),
  misdirected_note: optional(z.string()),
  misdirected_by: optional(z.string()),
  links: z.array(
    z.object({
      sent_at: z.string(),
      expires_at: z.string(),
      delivery: z.enum(["sent", "failed", "limit", "off"]),
      opened_at: optional(z.string()),
      failed_checks: z.number(),
      ended: z.boolean(),
    }),
  ),
  links_left: z.number(),
  answer: optional(
    z.object({
      answer: z.enum(["accepted", "declined"]),
      typed_name: optional(z.string()),
      reason: optional(z.string()),
      at: z.string(),
      email: z.string(),
      link_sent_at: z.string(),
      pdf_sha256: optional(z.string()),
    }),
  ),
  letter: optional(
    z.object({ id: z.uuid(), status: z.string(), worker_id: z.uuid(), person: z.string() }),
  ),
  people: z.array(
    z.object({
      worker_id: z.uuid(),
      name: z.string(),
      staff_id: z.string(),
      proven: z.boolean(),
      signs_in: z.boolean(),
      same_name: z.boolean(),
    }),
  ),
  invited: z.boolean(),
});
export type OfferFacts = z.output<typeof offerFactsSchema>;

/** Beside the opened letter. Anybody can send one from Metalira, so a stranger is warned plainly. */
export const NEVER_PAY = "Never pay anybody for a job. Metalira doesn't check this company.";

/** What the public page shows once the address is right. */
export type OpenedOffer =
  | { state: "withdrawn" }
  | {
      state: "sent" | "accepted" | "declined";
      name: string;
      companyName: string;
      personName: string;
      signerName: string;
      signerRole: string;
      body: string;
      bodySha256: string;
      pdfSha256: string;
      typedName: string | null;
      declineReason: string | null;
      answeredAt: string | null;
    };
