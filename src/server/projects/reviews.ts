import "server-only";

import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { parseNairaToKobo, toKobo, type Kobo } from "@/lib/money";
import { PERSONAL_NUMBER_MESSAGE, hasPersonalNumber } from "@/lib/personal-number";
import {
  MAX_MILESTONE_KOBO,
  MILESTONE_SERVICE_TYPES,
  type ReviewDecision,
} from "@/lib/project-milestones";
import { PROJECT_RUNNERS } from "@/lib/projects";
import type { Role } from "@/lib/roles";
import { parsePercentBps, type ServiceType } from "@/lib/rate-cards";
import { refusalText } from "@/lib/refusals";
import { derivePiiSubkey } from "@/server/crypto/pii";
import { emailAppUrl } from "@/server/email/config";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { simpleRefusal } from "@/server/projects/simple-refusal";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

/**
 * Slice 8.5: phase review and milestone billing (docs/PHASE_8.md "What 8.5 built"; migration
 * 20261211150000_project_milestones.sql).
 *
 * - A phase's milestone is entered by a person only (an amount in kobo, what it pays for and its
 *   WHT rate); insert-only versions (`set_project_milestone`, `remove_project_milestone`). Lira
 *   never sets it (`agent: false`).
 * - A review asks for a phase to be signed off; the project's manager when it was asked for, an
 *   owner or a super admin approves or returns it (never the person who asked); the person who
 *   asked may withdraw it. Or the client accepts through a link that works signed out.
 * - An approval puts the milestone in unbilled work once (`billable_milestone_inputs`); a full
 *   credit note returns it.
 *
 * The client link is `<origin>/phase-review/accept/<id>.<secret>`. The secret is
 * HMAC-SHA256(subkey "project-review-accept", id), so the project page can show the same link
 * again to the people who decide the review; the database keeps only sha256(secret). The page
 * compares hashes in constant time before it shows anything, and the database checks again when
 * the client accepts (single use: the review's one decision; 14 days; the latest link only).
 * Tokens and links are never logged.
 */

type Client = SupabaseClient<Database>;

const NO_CONTROL = /^[^\p{Cc}<>]*$/u;
const NO_CONTROL_MULTILINE = /^[^\x00-\x09\x0b-\x1f\x7f-\x9f<>]*$/u;
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

const plainText = (min: number, max: number, what: string) =>
  z
    .string()
    .transform((v) => v.replace(/\s+/g, " ").trim())
    .pipe(
      z
        .string()
        .min(min, `Say ${what}`)
        .max(max, `Keep it to ${max.toLocaleString("en-NG")} characters`)
        .regex(NO_CONTROL, "Remove the special characters")
        .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave out web addresses")
        .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE),
    );

/** Text that keeps its line breaks (what was handed over). */
const longText = (min: number, max: number, what: string) =>
  z
    .string()
    .transform((v) =>
      v
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((l) => l.replace(/[^\S\n]+/g, " ").trim())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim(),
    )
    .pipe(
      z
        .string()
        .min(min, `Say ${what}`)
        .max(max, `Keep it to ${max.toLocaleString("en-NG")} characters`)
        .regex(NO_CONTROL_MULTILINE, "Remove the special characters")
        .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave out web addresses")
        .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE),
    );

/** Naira as typed ("1,500,000" or "1500000.50") to whole kobo (exported for slice PJ.S). */
export const naira = z
  .string()
  .trim()
  .transform((v, ctx): Kobo => {
    try {
      const k = parseNairaToKobo(v);
      if (k <= 0n || k > MAX_MILESTONE_KOBO) throw new RangeError("range");
      return k;
    } catch {
      ctx.addIssue({
        code: "custom",
        message: "Enter an amount above ₦0 and at most ₦10,000,000,000",
      });
      return z.NEVER;
    }
  });

/** Empty means the service type's own rate; else "5", "7.5" or "7.5%". */
const whtRate = z.preprocess(
  blankToNull,
  z
    .string()
    .trim()
    .transform((v, ctx): number => {
      const bps = parsePercentBps(v);
      if (bps === null) {
        ctx.addIssue({ code: "custom", message: "Enter a WHT rate from 0% to 20%" });
        return z.NEVER;
      }
      return bps;
    })
    .nullable()
    .default(null),
);

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

const FIELD_OF: Readonly<Record<string, string>> = {
  MLMS4: "amount",
  MLMSC: "reason",
  MLMSG: "serviceType",
  MLMSI: "whtRate",
};

/** Database refusals in plain English. */
export function fromReviewDbError(error: { code: string; message: string }): never {
  // Slice PJ.S: an Advanced project tool while the company uses Simple (MLJS1).
  simpleRefusal(error);
  if (/^MLMS[1-8BCDFGHI]$/.test(error.code) || error.code === "22023" || error.code === "P0002") {
    const field = FIELD_OF[error.code];
    throw new MutationError("invalid", error.message, field ? { [field]: error.message } : {});
  }
  if (error.code === "MLMS9" || error.code === "MLMSA" || error.code === "MLAR1") {
    throw new MutationError("forbidden", error.message);
  }
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Only an owner, a super admin, an admin, an operations manager or someone with Projects works on a project's milestones and reviews.",
    );
  }
  if (error.code === "23505") {
    throw new MutationError("invalid", "That was already saved. Refresh the page.");
  }
  // Slice 11.0: any other refusal of ours says why in the central map (src/lib/refusals.ts).
  const plain = refusalText(error.code);
  if (plain) throw new MutationError("invalid", plain);
  throw new Error(`Project review write failed (${error.code})`);
}

// ---------------------------------------------------------------------------
// Milestones
// ---------------------------------------------------------------------------

export const setMilestoneSchema = z
  .object({
    projectId: z.uuid("Choose the project."),
    phaseId: z.uuid("Choose the phase."),
    /** The version the person saw; empty for a first milestone (or one set again). */
    baseVersion: z.preprocess(
      blankToNull,
      z.coerce.number().int().min(1).max(1000).nullable().default(null),
    ),
    amount: naira,
    serviceType: z.enum(MILESTONE_SERVICE_TYPES, "Choose what the milestone pays for"),
    whtRate,
    reason: z.preprocess(blankToNull, plainText(3, 500, "why").nullable().default(null)),
  })
  .superRefine((v, ctx) => {
    if (v.baseVersion !== null && v.reason === null) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: "Say why the milestone changes." });
    }
  });

export const setMilestoneSpec: MutationSpec<
  typeof setMilestoneSchema,
  { id: string; version: number }
> = {
  area: "projects",
  schema: setMilestoneSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("set_project_milestone", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_phase_id: data.phaseId,
      // Whole kobo as text: no number ever holds kobo.
      p_amount_kobo: data.amount.toString(),
      p_service_type: data.serviceType,
      p_wht_rate_bps: data.whtRate ?? undefined,
      p_base_version: data.baseVersion ?? undefined,
      p_reason: data.reason ?? undefined,
    });
    if (error) fromReviewDbError(error);
    const row = (saved ?? {}) as { id?: string; version?: number };
    return { id: String(row.id ?? ""), version: Number(row.version ?? 1) };
  },
};

export const removeMilestoneSchema = z.object({
  projectId: z.uuid("Choose the project."),
  phaseId: z.uuid("Choose the phase."),
  baseVersion: z.coerce.number("Refresh the page and try again.").int().min(1).max(1000),
  reason: plainText(3, 500, "why the milestone is removed"),
});

export const removeMilestoneSpec: MutationSpec<
  typeof removeMilestoneSchema,
  { id: string; version: number }
> = {
  area: "projects",
  schema: removeMilestoneSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("remove_project_milestone", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_phase_id: data.phaseId,
      p_base_version: data.baseVersion,
      p_reason: data.reason,
    });
    if (error) fromReviewDbError(error);
    const row = (saved ?? {}) as { id?: string; version?: number };
    return { id: String(row.id ?? ""), version: Number(row.version ?? 0) };
  },
};

// ---------------------------------------------------------------------------
// Reviews
// ---------------------------------------------------------------------------

export const requestReviewSchema = z.object({
  projectId: z.uuid("Choose the project."),
  phaseId: z.uuid("Choose the phase."),
  note: longText(3, 1000, "what was handed over"),
});

export const requestReviewSpec: MutationSpec<
  typeof requestReviewSchema,
  { id: string; milestoneId: string | null }
> = {
  area: "projects",
  schema: requestReviewSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("request_project_phase_review", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_phase_id: data.phaseId,
      p_note: data.note,
    });
    if (error) fromReviewDbError(error);
    const row = (saved ?? {}) as { id?: string; milestone_id?: string | null };
    return { id: String(row.id ?? ""), milestoneId: row.milestone_id ?? null };
  },
};

export const decideReviewSchema = z
  .object({
    projectId: z.uuid("Choose the project."),
    reviewId: z.uuid("Choose the review."),
    decision: z.enum(["approved", "returned", "withdrawn"], "Choose approve, return or withdraw"),
    reason: z.preprocess(blankToNull, longText(3, 1000, "why").nullable().default(null)),
  })
  .superRefine((v, ctx) => {
    if (v.decision === "returned" && v.reason === null) {
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: "Say why the review is returned.",
      });
    }
  });

export const decideReviewSpec: MutationSpec<
  typeof decideReviewSchema,
  { decision: ReviewDecision }
> = {
  area: "projects",
  schema: decideReviewSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("decide_project_phase_review", {
      p_organisation_id: organisationId,
      p_review_id: data.reviewId,
      p_decision: data.decision,
      p_reason: data.reason ?? undefined,
    });
    if (error) fromReviewDbError(error);
    return { decision: data.decision };
  },
};

// ---------------------------------------------------------------------------
// Don't bill a returned milestone again (slice 8.7, review L1)
// ---------------------------------------------------------------------------

/**
 * Who keeps a returned milestone off invoices: an owner, a super admin or Finance (the
 * database's stop_project_milestone_billing checks the same, and Unbilled or Invoices shown).
 */
export const MILESTONE_BILLING_STOPPERS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly Role[];

/**
 * Who may give a milestone a WHT rate other than its service type's usual one (review L2; the
 * database's project_milestones_wht_rate, MLMSI).
 */
export const MILESTONE_WHT_SETTERS = MILESTONE_BILLING_STOPPERS;

export const stopMilestoneBillingSchema = z.object({
  reviewId: z.uuid("Choose the milestone."),
  reason: plainText(3, 500, "why it isn't billed again"),
});

/**
 * "Don't bill again": a signed-off milestone whose invoice line was credited in full stays off
 * every later invoice, with a reason (insert-only, audited). MLMSH when it isn't returned or was
 * already stopped.
 */
export const stopMilestoneBillingSpec: MutationSpec<
  typeof stopMilestoneBillingSchema,
  { id: string }
> = {
  area: "unbilled",
  schema: stopMilestoneBillingSchema,
  roles: MILESTONE_BILLING_STOPPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("stop_project_milestone_billing", {
      p_organisation_id: organisationId,
      p_review_id: data.reviewId,
      p_reason: data.reason,
    });
    if (error) {
      if (error.code === "42501") {
        throw new MutationError(
          "forbidden",
          "Only an owner, a super admin or Finance keeps a milestone off invoices.",
        );
      }
      fromReviewDbError(error);
    }
    return { id: String((saved as { id?: string } | null)?.id ?? "") };
  },
};

// ---------------------------------------------------------------------------
// The client accept link
// ---------------------------------------------------------------------------

const HMAC_PURPOSE = "project-review-accept";

/** The secret half of an accept link, derived from its id. */
function secretFor(linkId: string): string {
  return createHmac("sha256", derivePiiSubkey(HMAC_PURPOSE)).update(linkId).digest("base64url");
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

const byteaHex = (value: Buffer) => `\\x${value.toString("hex")}`;

/** Reads a PostgREST bytea (`\x…` hex) into bytes, or null. */
function fromBytea(value: unknown): Buffer | null {
  if (typeof value !== "string" || !/^\\x([0-9a-f]{2})+$/i.test(value)) return null;
  return Buffer.from(value.slice(2), "hex");
}

const tokenSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/);

/** Splits a token into its id and secret, or null when it isn't one. */
export function parseReviewLinkToken(raw: unknown): { id: string; secret: string } | null {
  const parsed = tokenSchema.safeParse(raw);
  if (!parsed.success) return null;
  const [id, secret] = parsed.data.split(".") as [string, string];
  return { id, secret };
}

export function reviewAcceptPath(linkId: string): string {
  return `/phase-review/accept/${linkId}.${secretFor(linkId)}`;
}

/** The full link for a link id (shown again to the people who decide the review). */
export function reviewAcceptUrl(linkId: string): string {
  return `${emailAppUrl()}${reviewAcceptPath(linkId)}`;
}

export const issueReviewLinkSchema = z.object({
  projectId: z.uuid("Choose the project."),
  reviewId: z.uuid("Choose the review."),
});

export const issueReviewLinkSpec: MutationSpec<
  typeof issueReviewLinkSchema,
  { linkId: string; expiresAt: string }
> = {
  area: "projects",
  schema: issueReviewLinkSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const linkId = randomUUID();
    const { data: saved, error } = await supabase.rpc("issue_project_review_link", {
      p_organisation_id: organisationId,
      p_review_id: data.reviewId,
      p_link_id: linkId,
      p_token_hash: byteaHex(sha256(secretFor(linkId))),
    });
    if (error) fromReviewDbError(error);
    const row = (saved ?? {}) as { expires_at?: string };
    return { linkId, expiresAt: String(row.expires_at ?? "") };
  },
};

export type ReviewLinkLookup =
  | { state: "invalid" }
  | { state: "unavailable" }
  | { state: "limited" }
  | {
      state: "ready";
      organisationName: string;
      projectName: string;
      phaseName: string;
      note: string;
      amountKobo: Kobo | null;
    };

/** A hashed rate-limit key (nothing the visitor typed is stored). */
function limitKey(prefix: "view" | "ip" | "token", value: string): string {
  return `${prefix}:${createHash("sha256").update(`project-review:${prefix}:${value}`).digest("hex")}`;
}

/**
 * Counts one try against the limits (server, secret key) and says whether it may go ahead. Fails
 * closed.
 */
async function attemptAllowed(keys: string[]): Promise<boolean> {
  try {
    const { data, error } = await createAdminSupabase().rpc("project_review_link_attempt_allowed", {
      p_keys: keys,
    });
    if (error) throw new Error(error.code);
    return data === true;
  } catch (error) {
    console.error(
      "projects.review_link_limit_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return false;
  }
}

/**
 * What the accept page shows for a token. Anything that doesn't match (in constant time), or a
 * link that can no longer be used, is `invalid`, with nothing about the company: one generic
 * refusal. `ip` is the platform's address for the visitor (x-real-ip), or null.
 */
export async function lookupReviewLink(
  raw: unknown,
  ip: string | null,
  options: { count?: boolean } = {},
): Promise<ReviewLinkLookup> {
  // Review L5: without the platform's address for the visitor there is no fair bucket to count
  // in, so the page asks to try later rather than share one bucket among every such visitor.
  const address = limitAddress(ip);
  if (
    options.count !== false &&
    (!address || !(await attemptAllowed([limitKey("view", address)])))
  ) {
    return { state: "limited" };
  }
  const token = parseReviewLinkToken(raw);
  if (!token) return { state: "invalid" };
  let row;
  try {
    const { data, error } = await createAdminSupabase().rpc("project_review_link_lookup", {
      p_token_id: token.id,
    });
    if (error) throw new Error(error.code);
    row = data?.[0];
  } catch (error) {
    console.error(
      "projects.review_link_lookup_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return { state: "unavailable" };
  }
  const stored = fromBytea(row?.token_hash);
  const given = sha256(token.secret);
  if (!row || !stored || stored.length !== given.length || !timingSafeEqual(stored, given)) {
    return { state: "invalid" };
  }
  if (row.state !== "ready") return { state: "invalid" };
  return {
    state: "ready",
    organisationName: row.organisation_name,
    projectName: row.project_name,
    phaseName: row.phase_name,
    note: row.note,
    amountKobo: row.amount_kobo === null ? null : toKobo(row.amount_kobo),
  };
}

export type ReviewAcceptResult = { ok: true } | { ok: false; message: string };

export const REVIEW_LINK_REFUSAL =
  "This link can't be used. It may have been used already, replaced by a newer link or expired. Ask the company for a new one.";
const TRY_LATER = "We couldn't check this link just now. Try again in a minute.";

/**
 * The address to count against. On Vercel x-real-ip is always set, so a missing one is refused
 * (review L5). Off Vercel (local and CI runs, where nothing sets it) every visitor is the same
 * machine, so one local bucket is fair.
 */
function limitAddress(ip: string | null): string | null {
  if (ip) return ip;
  return process.env.VERCEL ? null : "local";
}

/**
 * The client's Accept: limits (10 an hour a link, 30 an hour an address), the constant-time
 * check, then the database checks again and records the approval (route client_link).
 */
export async function acceptReviewByLink(
  raw: unknown,
  ip: string | null,
): Promise<ReviewAcceptResult> {
  const token = parseReviewLinkToken(raw);
  if (!token) return { ok: false, message: REVIEW_LINK_REFUSAL };
  const address = limitAddress(ip);
  if (!address || !(await attemptAllowed([limitKey("token", token.id), limitKey("ip", address)]))) {
    return { ok: false, message: TRY_LATER };
  }
  const found = await lookupReviewLink(raw, ip, { count: false });
  if (found.state === "unavailable" || found.state === "limited") {
    return { ok: false, message: TRY_LATER };
  }
  if (found.state !== "ready") return { ok: false, message: REVIEW_LINK_REFUSAL };
  try {
    const { error } = await createAdminSupabase().rpc("accept_project_review_by_link", {
      p_token_id: token.id,
      p_token_hash: byteaHex(sha256(token.secret)),
    });
    if (error) {
      // Slice PJ.S: a company on Simple project tools takes no client acceptance (MLJS1).
      if (error.code === "MLMSE" || error.code === "MLJS1") {
        return { ok: false, message: REVIEW_LINK_REFUSAL };
      }
      throw new Error(error.code);
    }
  } catch (error) {
    console.error(
      "projects.review_link_accept_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return { ok: false, message: "That didn't work. Try again in a minute." };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// The read
// ---------------------------------------------------------------------------

export interface MilestoneView {
  id: string;
  version: number;
  amountKobo: Kobo;
  serviceType: ServiceType;
  whtRateBps: number;
  createdAt: string;
}

export interface MilestoneVersionView {
  id: string;
  version: number;
  amountKobo: Kobo;
  serviceType: ServiceType;
  whtRateBps: number;
  removed: boolean;
  reason: string | null;
  createdAt: string;
  createdByName: string;
}

export interface PhaseReviewView {
  id: string;
  note: string;
  milestoneId: string | null;
  amountKobo: Kobo | null;
  requestedAt: string;
  requestedByName: string;
  requestedByYou: boolean;
  youDecide: boolean;
  decision: ReviewDecision | null;
  route: "manager" | "client_link" | null;
  reason: string | null;
  decidedOn: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  /** For a client's acceptance: who made the link it used (review L2). */
  linkMadeByName: string | null;
  link: { id: string; expiresAt: string; count: number } | null;
  invoice: { id: string; number: string | null; lifecycle: string } | null;
}

export interface PhaseReviewPhaseView {
  phaseId: string;
  name: string;
  position: number;
  status: string;
  milestone: MilestoneView | null;
  milestoneVersions: MilestoneVersionView[];
  reviews: PhaseReviewView[];
}

export interface PhaseReviewOverview {
  /** A client project with a contract: its milestones are billed. */
  bills: boolean;
  contractId: string | null;
  youRun: boolean;
  servicesCompany: boolean;
  phases: PhaseReviewPhaseView[];
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const strOrNull = (v: unknown) => (typeof v === "string" ? v : null);
const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0) || 0);
const koboOrNull = (v: unknown): Kobo | null =>
  typeof v === "string" || typeof v === "number" ? toKobo(v) : null;
const list = (v: unknown) =>
  (Array.isArray(v) ? v : []).filter(
    (x): x is Record<string, unknown> => typeof x === "object" && x !== null,
  );
const obj = (v: unknown) =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const decision = (v: unknown): ReviewDecision | null =>
  v === "approved" || v === "returned" || v === "withdrawn" ? v : null;

/** Parses `project_phase_review_overview`'s JSON. Pure; exported for tests. */
export function toPhaseReviewOverview(data: unknown): PhaseReviewOverview {
  const root = (data ?? {}) as Record<string, unknown>;
  return {
    bills: root.bills === true,
    contractId: strOrNull(root.contract_id),
    youRun: root.you_run === true,
    servicesCompany: root.services_company === true,
    phases: list(root.phases).map((p) => {
      const m = obj(p.milestone);
      return {
        phaseId: str(p.phase_id),
        name: str(p.name),
        position: num(p.position),
        status: str(p.status),
        milestone: m
          ? {
              id: str(m.id),
              version: num(m.version),
              amountKobo: koboOrNull(m.amount_kobo) ?? 0n,
              serviceType: str(m.service_type) as ServiceType,
              whtRateBps: num(m.wht_rate_bps),
              createdAt: str(m.created_at),
            }
          : null,
        milestoneVersions: list(p.milestone_versions).map((v) => ({
          id: str(v.id),
          version: num(v.version),
          amountKobo: koboOrNull(v.amount_kobo) ?? 0n,
          serviceType: str(v.service_type) as ServiceType,
          whtRateBps: num(v.wht_rate_bps),
          removed: v.removed === true,
          reason: strOrNull(v.reason),
          createdAt: str(v.created_at),
          createdByName: str(v.created_by_name) || "A team member",
        })),
        reviews: list(p.reviews).map((r) => {
          const link = obj(r.link);
          const invoice = obj(r.invoice);
          const route = r.route === "manager" || r.route === "client_link" ? r.route : null;
          return {
            id: str(r.id),
            note: str(r.note),
            milestoneId: strOrNull(r.milestone_id),
            amountKobo: koboOrNull(r.amount_kobo),
            requestedAt: str(r.requested_at),
            requestedByName: str(r.requested_by_name) || "A team member",
            requestedByYou: r.requested_by_you === true,
            youDecide: r.you_decide === true,
            decision: decision(r.decision),
            route,
            reason: strOrNull(r.reason),
            decidedOn: strOrNull(r.decided_on),
            decidedAt: strOrNull(r.decided_at),
            decidedByName: strOrNull(r.decided_by_name),
            linkMadeByName: strOrNull(r.link_made_by_name),
            link: link
              ? { id: str(link.id), expiresAt: str(link.expires_at), count: num(link.count) }
              : null,
            invoice: invoice
              ? {
                  id: str(invoice.id),
                  number: strOrNull(invoice.number),
                  lifecycle: str(invoice.lifecycle),
                }
              : null,
          };
        }),
      };
    }),
  };
}

/** A project's phase reviews and milestones, or null when refused. */
export async function loadPhaseReviews(
  supabase: Client,
  organisationId: string,
  projectId: string,
): Promise<PhaseReviewOverview | null> {
  const { data, error } = await supabase.rpc("project_phase_review_overview", {
    p_organisation_id: organisationId,
    p_project_id: projectId,
  });
  if (error) {
    if (error.code === "42501" || error.code === "MLAR1" || error.code === "P0002") return null;
    throw new Error(`Could not read the project's phase reviews (${error.code})`);
  }
  return toPhaseReviewOverview(data);
}
