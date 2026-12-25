import { z } from "zod";

import type { ManagerRole } from "@/lib/roles";

/**
 * Letters and policies (slice 2.2a): names, limits, how a letter's text is read, and the shapes the
 * database answers in. Isomorphic. Who sees what is the database's decision (migration 20270112140000);
 * the lists here only choose which buttons a screen shows.
 */

export const LETTERS_BUCKET = "staff-letters";

/** Send what people read and follow it. One to sign, or a private one: LETTER_KEEPERS. */
export const LETTER_MANAGERS = [
  "owner",
  "super_admin",
  "hr",
  "admin",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

/** Write the wording, send letters to sign, and open them. */
export const LETTER_KEEPERS = [
  "owner",
  "super_admin",
  "hr",
] as const satisfies readonly ManagerRole[];

export const MAX_LETTER_CHARACTERS = 20_000;
export const MAX_LETTER_PEOPLE = 500;
export const MAX_LETTER_REASON = 300;
export const MAX_DECLINE_REASON = 500;
export const LETTERS_PAGE_SIZE = 50;

export const LETTER_KINDS = ["sign", "confirm"] as const;
export type LetterKind = (typeof LETTER_KINDS)[number];
export const LETTER_KIND_LABELS: Record<LetterKind, string> = {
  sign: "To sign",
  confirm: "To read",
};

export const LETTER_STATUSES = [
  "sent",
  "signed",
  "confirmed",
  "declined",
  "paper",
  "replaced",
  "withdrawn",
  "cancelled",
] as const;
export type LetterStatus = (typeof LETTER_STATUSES)[number];

export function letterStatusLabel(status: LetterStatus, kind: LetterKind): string {
  switch (status) {
    case "sent":
      return kind === "sign" ? "Not signed yet" : "Not read yet";
    case "signed":
      return "Signed";
    case "confirmed":
      return "Read";
    case "declined":
      return "Doesn't agree";
    case "paper":
      return "Signed on paper";
    case "replaced":
      return "Signed, then replaced by a newer one";
    case "withdrawn":
      return "Withdrawn";
    case "cancelled":
      return "Closed: they left first";
  }
}

export const LETTER_LISTS = ["waiting", "late", "declined", "answered", "all"] as const;
export type LetterList = (typeof LETTER_LISTS)[number];
export const LETTER_LIST_LABELS: Record<LetterList, string> = {
  waiting: "Waiting",
  late: "Late",
  declined: "Don't agree",
  answered: "Signed or read",
  all: "All",
};

export const LETTER_AUDIENCES = [
  "people",
  "everyone",
  "departments",
  "categories",
  "offices",
  // A saved group (slice 4.3a).
  "group",
] as const;
export type LetterAudience = (typeof LETTER_AUDIENCES)[number];
export const LETTER_AUDIENCE_LABELS: Record<LetterAudience, string> = {
  people: "People I choose",
  everyone: "Everyone",
  departments: "Departments",
  categories: "Categories",
  offices: "Offices",
  group: "A saved group",
};

/** The blanks a letter can have. `policy`: nobody can be missing it, so a letter to read may have it. */
export const LETTER_BLANKS = [
  { key: "full_name", label: "Full name", policy: true },
  { key: "first_name", label: "First name", policy: true },
  { key: "staff_id", label: "Staff ID", policy: true },
  { key: "company_name", label: "Company name", policy: true },
  { key: "letter_date", label: "Date it is sent", policy: true },
  { key: "signed_by", label: "Who sends it", policy: true },
  { key: "job_title", label: "Job title", policy: false },
  { key: "department", label: "Department", policy: false },
  { key: "start_date", label: "Start date", policy: false },
  { key: "line_manager", label: "Line manager", policy: false },
  { key: "pay", label: "Pay rate", policy: false },
  { key: "company_address", label: "Company address", policy: false },
] as const;

export function blanksFor(kind: LetterKind) {
  return LETTER_BLANKS.filter((b) => kind === "sign" || b.policy);
}

// ---------------------------------------------------------------------------
// The text
// ---------------------------------------------------------------------------

export type LetterBlock =
  | { type: "heading"; text: string }
  | { type: "paragraph"; text: string }
  | { type: "bullets"; items: string[] };

/**
 * Reads a letter's text: a line starting "# " is a heading, lines starting "- " are bullets, an empty
 * line ends a paragraph, and a single new line stays a new line. Nothing else has a meaning, so what the
 * person sees in the app and in the PDF are the same words in the same order.
 */
export function letterBlocks(body: string): LetterBlock[] {
  const blocks: LetterBlock[] = [];
  let lines: string[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (lines.length > 0) blocks.push({ type: "paragraph", text: lines.join("\n") });
    if (bullets.length > 0) blocks.push({ type: "bullets", items: bullets });
    lines = [];
    bullets = [];
  };
  for (const raw of body.split("\n")) {
    const line = raw.trimEnd();
    if (line.trim() === "") flush();
    else if (/^#+ +\S/.test(line)) {
      flush();
      blocks.push({ type: "heading", text: line.replace(/^#+ +/, "") });
    } else if (/^- +\S/.test(line)) {
      if (lines.length > 0) flush();
      bullets.push(line.replace(/^- +/, ""));
    } else {
      if (bullets.length > 0) flush();
      lines.push(line);
    }
  }
  flush();
  return blocks;
}

const FIGURE =
  /(?:₦|\bNGN|\bnaira)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)|([0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]{1,2})?)|([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:naira|NGN)\b/gi;

/** The amounts in a text, as they are written, without their currency. */
export function figuresIn(text: string): string[] {
  return [...text.matchAll(FIGURE)].map((m) => (m[1] ?? m[2] ?? m[3] ?? "").replace(/,+$/, ""));
}

const plain = (figure: string) => figure.replace(/,/g, "").replace(/\.0+$/, "");

/**
 * Amounts in a filled-in letter that aren't the person's pay rate ("₦150,000 a month"), for the warning
 * before it is sent. A letter never changes a pay rate, whatever it says.
 */
export function figuresNotTheirPay(body: string, pay: string | null): string[] {
  const theirs = new Set(pay ? figuresIn(pay).map(plain) : []);
  return [...new Set(figuresIn(body))].filter((f) => !theirs.has(plain(f)));
}

/** Still to write, in an outline: "[Write the notice each side gives]". Such a letter can't be sent. */
export const TO_WRITE = /\[write[^\]]*\]/i;

/**
 * Outlines to start from. Layout and blanks only (owner's decision 4, 22 Dec 2026): no contract terms, and
 * nothing about what the law asks for. Each part marked [Write …] is the company's own to fill, and its
 * lawyer's to check.
 */
export const LETTER_OUTLINES: readonly {
  id: string;
  name: string;
  kind: LetterKind;
  isPrivate: boolean;
  contract: boolean;
  body: string;
}[] = [
  {
    id: "offer",
    name: "Job offer",
    kind: "sign",
    isPrivate: true,
    contract: false,
    body: `{{letter_date}}

Dear {{full_name}},

{{company_name}} offers you a job.

# The job
You would work as {{job_title}} in {{department}}. Your line manager would be {{line_manager}}. You would start on {{start_date}}.

[Write where they would work, their hours and their days off]

# The pay
Your pay would be {{pay}} before tax.

[Write what else they get, and what the offer depends on, such as references]

# Your answer
[Write by when you need an answer, and what happens next]

{{signed_by}}
{{company_name}}`,
  },
  {
    id: "contract",
    name: "Employment contract",
    kind: "sign",
    isPrivate: true,
    contract: true,
    body: `{{letter_date}}

Dear {{full_name}},

This is the contract between you and {{company_name}}, {{company_address}}.

# Your job
You work as {{job_title}} in {{department}}. Your line manager is {{line_manager}}. You start on {{start_date}}.

[Write where they work, their hours and their days off]

# Your pay
Your pay is {{pay}} before tax.

[Write when and how you pay, and what else they get]

# Leave
[Write the leave they get]

# Ending the contract
[Write the notice each side gives]

# Other terms
[Write anything else you agree, or take this part out]

{{signed_by}}
for {{company_name}}`,
  },
  {
    id: "confirmation",
    name: "Confirmation letter",
    kind: "sign",
    isPrivate: true,
    contract: false,
    body: `{{letter_date}}

Dear {{full_name}},

Your probation as {{job_title}} at {{company_name}} is over, and your job is confirmed.

[Write from which date, and what changes now]

{{signed_by}}
for {{company_name}}`,
  },
  {
    id: "warning",
    name: "Warning letter",
    kind: "sign",
    isPrivate: true,
    contract: false,
    body: `{{letter_date}}

Dear {{full_name}},

[Write what happened, and when]

[Write what must change, and by when]

[Write what happens if it doesn't]

You can answer this letter in the app.

{{signed_by}}
for {{company_name}}`,
  },
  {
    id: "policy",
    name: "Policy",
    kind: "confirm",
    isPrivate: false,
    contract: false,
    body: `# What this is about
[Write it in two or three sentences]

# What we ask of you
- [Write the first rule]
- [Write the second rule]

# Who to ask
[Write who answers questions]`,
  },
];

export const OUTLINE_NOTE =
  "An outline holds a layout and blanks, not legal wording. Check with your lawyer what a contract or a warning has to say before you send one.";

// ---------------------------------------------------------------------------
// What the database answers
// ---------------------------------------------------------------------------

const optional = <T extends z.ZodType>(schema: T) => schema.nullish().transform((v) => v ?? null);
const person = z.object({ worker_id: z.uuid(), name: z.string(), staff_id: optional(z.string()) });

export const letterPreviewSchema = z.object({
  version_id: z.uuid(),
  version: z.number(),
  name: z.string(),
  kind: z.enum(LETTER_KINDS),
  private: z.boolean(),
  contains_pay: z.boolean(),
  signer_name: z.string(),
  signer_role: z.string(),
  send: z.number(),
  own: z.number(),
  left: z.number(),
  waiting: z.number(),
  has: z.number(),
  missing: z.number(),
  missing_people: z.array(person.extend({ missing: z.array(z.string()) })),
  no_login: z.number(),
  no_login_people: z.array(person),
  example: optional(
    z.object({
      worker_id: z.uuid(),
      name: z.string(),
      body: z.string(),
      company_name: z.string(),
      company_address: optional(z.string()),
      missing: z.array(z.string()),
      pay: optional(z.string()),
    }),
  ),
});
export type LetterPreview = z.output<typeof letterPreviewSchema>;

export const letterRowSchema = z.object({
  id: z.uuid(),
  worker_id: z.uuid(),
  person: z.string(),
  staff_id: optional(z.string()),
  name: z.string(),
  template_id: z.uuid(),
  kind: z.enum(LETTER_KINDS),
  private: z.boolean(),
  is_contract: z.boolean(),
  status: z.enum(LETTER_STATUSES),
  sent_at: z.string(),
  due_on: optional(z.string()),
  late: z.boolean(),
  answered_at: optional(z.string()),
  reminded_at: optional(z.string()),
  document_id: optional(z.uuid()),
  can_sign_in: z.boolean(),
});
export type LetterRow = z.output<typeof letterRowSchema>;

export const lettersListSchema = z.object({
  counts: z.object({
    waiting: z.number(),
    late: z.number(),
    answered: z.number(),
    declined: z.number(),
    all: z.number(),
    unfiled: z.number(),
  }),
  total: z.number(),
  rows: z.array(letterRowSchema),
});
export type LettersList = z.output<typeof lettersListSchema>;

export const lettersByTemplateSchema = z.array(
  z.object({
    template_id: z.uuid(),
    name: z.string(),
    kind: z.enum(LETTER_KINDS),
    private: z.boolean(),
    sent: z.number(),
    waiting: z.number(),
    answered: z.number(),
    declined: z.number(),
    last_sent: z.string(),
  }),
);
export type LetterProgress = z.output<typeof lettersByTemplateSchema>[number];

export const letterFactsSchema = letterRowSchema.omit({ late: true }).extend({
  working: z.boolean(),
  contains_pay: z.boolean(),
  version: z.number(),
  signer_name: z.string(),
  signer_role: z.string(),
  signer_email: optional(z.string()),
  withdrawn_kind: optional(z.enum(["mistake", "wrong_person"])),
  ended_by: optional(z.string()),
  reason: optional(z.string()),
  replaces: optional(z.uuid()),
  replaced_by: optional(z.uuid()),
  opens: z.boolean(),
  handles: z.boolean(),
  signature: optional(
    z.object({
      answer: z.enum(["signed", "confirmed", "declined"]),
      typed_name: optional(z.string()),
      reason: optional(z.string()),
      at: z.string(),
      checked_with: optional(z.enum(["pin", "password"])),
      signed_in_with: optional(z.string()),
      pdf_sha256: optional(z.string()),
      body_sha256: z.string(),
      pin_set_at: optional(z.string()),
      invite_sent_at: optional(z.string()),
      invite_sent_by: optional(z.string()),
      invite_by_sender: optional(z.boolean()),
    }),
  ),
  signed_copy: optional(z.string()),
  scans: z.array(z.object({ id: z.uuid(), type: z.string(), added_at: z.string() })),
});
export type LetterFacts = z.output<typeof letterFactsSchema>;

export const letterSendsSchema = z.array(
  z.object({
    id: z.uuid(),
    template_id: z.uuid(),
    name: z.string(),
    people: z.number(),
    sent_at: z.string(),
    new_joiners: z.boolean(),
    stopped: z.boolean(),
    signer_name: z.string(),
    /** Whoever sent it has left or lost the role, so people who join get no more of it. */
    paused: z.boolean(),
  }),
);
export type LetterSend = z.output<typeof letterSendsSchema>[number];

export const myLettersSchema = z.array(
  z.object({
    id: z.uuid(),
    name: z.string(),
    kind: z.enum(LETTER_KINDS),
    status: z.enum(LETTER_STATUSES),
    sent_at: z.string(),
    due_on: optional(z.string()),
    answered_at: optional(z.string()),
    reason: optional(z.string()),
    /** Who withdrew it. */
    taken_back_by: optional(z.string()),
  }),
);
export type MyLetterRow = z.output<typeof myLettersSchema>[number];

/** "1 letter to sign", "2 letters to read": what waits for this person, and where it opens. Null for none. */
export function lettersWaiting(
  letters: readonly Pick<MyLetterRow, "id" | "kind" | "status">[],
  base = "/m/letters",
): { text: string; href: string } | null {
  const open = letters.filter((l) => l.status === "sent");
  const [only] = open;
  if (!only) return null;
  const sign = open.filter((l) => l.kind === "sign").length;
  const read = open.length - sign;
  const count = (n: number, what: string) => `${n} ${n === 1 ? "letter" : "letters"} to ${what}`;
  return {
    text:
      sign > 0 && read > 0
        ? `${count(sign, "sign")}, ${read} to read`
        : sign > 0
          ? count(sign, "sign")
          : count(read, "read"),
    href: open.length === 1 ? `${base}/${only.id}` : base,
  };
}

export const myLetterSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: z.enum(LETTER_KINDS),
  status: z.enum(LETTER_STATUSES),
  sent_at: z.string(),
  due_on: optional(z.string()),
  answered_at: optional(z.string()),
  reason: optional(z.string()),
  /** Who withdrew it. */
  taken_back_by: optional(z.string()),
  signer_name: z.string(),
  signer_role: z.string(),
  company_name: z.string(),
  person_name: z.string(),
  body: optional(z.string()),
  body_sha256: z.string(),
  pdf_sha256: optional(z.string()),
  signed_copy: z.boolean(),
  typed_name: optional(z.string()),
  decline_reason: optional(z.string()),
});
export type MyLetter = z.output<typeof myLetterSchema>;

/** Whether a letter can be reminded of now: at most once in 3 days (the database's own rule). */
export function canRemindNow(
  letter: { sent_at: string; reminded_at: string | null },
  now: number = Date.now(),
): boolean {
  return now - new Date(letter.reminded_at ?? letter.sent_at).getTime() >= 3 * 86_400_000;
}

/** Of the stored PDF. Opening it is the person's choice: what they read is the text on screen. */
export const PDF_FINGERPRINT = "Fingerprint of this letter's PDF, stored before they signed";

/** Said beside a signature when one person sent both the letter and the invite the PIN was set from. */
export const SENDER_SENT_INVITE =
  "The person who sent this letter also sent the sign-in invite the PIN was set from.";

/** "How they signed", in words. */
export function checkedWithWords(checked: "pin" | "password" | null): string {
  return checked === "pin"
    ? "signed in to the worker app, and typed their PIN again"
    : checked === "password"
      ? "signed in to the manager app, and typed their password again"
      : "signed in to the app";
}
