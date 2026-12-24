import "server-only";

import { createHash } from "node:crypto";

import { after } from "next/server";
import { z } from "zod";

import { bulkSummary } from "@/lib/bulk-approve";
import type { RunTotals } from "@/lib/payroll/run";
import { isManagerRole } from "@/lib/roles";
import {
  isOnboardingRole,
  onboardingApp,
  onboardingLabel,
  onboardingPath,
  onboardingSentenceLabel,
} from "@/lib/self-onboarding";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { LIST_BULK_LIMIT } from "@/server/identity/bulk-selection";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import { appOrigin } from "@/server/identity/origin";
import { getSession } from "@/server/identity/session";
import {
  inviteBulkSpec,
  previewInviteBulkSpec,
  type InviteBulkPreview,
} from "@/server/identity/worker-invite-bulk";
import { finishResends } from "@/server/identity/worker-invite-bulk-send";
import { loadRun } from "@/server/payroll/run-data";
import { notifyRunSubmitted } from "@/server/payroll/run-notices";
import {
  createRunSpec,
  planCreateRun,
  previewSubmit,
  submitRunSpec,
  type CreatedRun,
} from "@/server/payroll/runs";
import {
  emailOnboardingInvite,
  inviteOnboardingSpec,
  resendOnboardingSpec,
  type IssuedOnboardingInvite,
} from "@/server/people/self-onboarding";
import { readAllById } from "@/server/supabase/read-all";

import type { CardConfig, CardContext, CardPlan } from "./cards";

/**
 * Lira's cards for worker invites and payroll (slice L2.6; docs/LIRA.md stage 2 decisions 5, 6
 * and 18). Each runs the screen's own `mutate()` spec as the person, after their Confirm click.
 *
 * - **Invites (5, 18)** are for the phone app only (a job title the person says, or crew
 *   supervisor; slice 12.2), never a manager role: checked when the card is made and again inside the change at Confirm. The model never
 *   gets an email address it wasn't given: the sentence it sees names the role only. The chase
 *   card resends to every active worker who isn't a manager (a worker record linked to a
 *   manager membership), whatever the job title (owner decision, 3 Dec 2026).
 * - **Payroll (6)**: Lira may prepare a regular run and submit a draft for approval, nothing
 *   else. Approving, the bank file, release and mark-paid stay `agent: false` and have no card.
 *   Every figure comes from the payroll engine's own tested functions (`planCreateRun`,
 *   `previewSubmit`); the card pins them with the inputs' hash, and Confirm refuses if they moved.
 *   A run that needs recalculating is never submitted, and the submit notice goes out only
 *   after the change is saved.
 */

type Raw = Record<string, unknown>;
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

/** The roles Lira may invite (owner decision 5): phone-app roles, never a manager role. */
export const LIRA_INVITE_ROLES = ["staff", "supervisor"] as const;

/** The roles Lira may send again: those, and the two only invites from before slice 12.2 have. */
export const LIRA_RESEND_ROLES = [...LIRA_INVITE_ROLES, "guard", "cleaner"] as const;

export function isLiraInviteRole(role: unknown): boolean {
  return typeof role === "string" && (LIRA_INVITE_ROLES as readonly string[]).includes(role.trim());
}

function isLiraResendRole(role: unknown): boolean {
  return typeof role === "string" && (LIRA_RESEND_ROLES as readonly string[]).includes(role);
}

export const WORKERS_ONLY =
  "Lira invites people to the phone app only. Invite managers on People > Onboard.";
const RESEND_WORKERS_ONLY =
  "Lira resends phone app invites only. Resend this one on People > Onboard.";
const NO_DETAILS =
  "Lira doesn't set the department, line manager or payroll on an invite. Use People > Onboard for that.";
const INVITE_GONE =
  "That invite wasn't found, or it can't be sent again (details already sent, approved or cancelled).";

const ONBOARD_PAGE = "/app/people/onboarding";
const ONBOARD_LINK = { href: ONBOARD_PAGE, label: "Open Onboard" } as const;

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** For a sentence: a typed title says which app (security review L2). */
function roleLabel(role: unknown, jobTitle?: string | null): string {
  return isOnboardingRole(role) ? onboardingSentenceLabel(role, jobTitle ?? null) : "Worker";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Onboarding invites (decision 5) and resends (decision 18)
// ---------------------------------------------------------------------------

type EmailOutcome = Awaited<ReturnType<typeof emailOnboardingInvite>>;

/** What a confirmed invite card returns: never the link's token. */
export interface SentInvite {
  inviteId: string;
  role: string;
  jobTitle: string | null;
  outcome: EmailOutcome;
}

/** Emails the invite as the Onboard screen does (shared daily caps; never throws). */
async function emailInvite(
  invite: IssuedOnboardingInvite,
  organisationId: string,
): Promise<SentInvite> {
  const session = await getSession();
  // Links in emails use the configured app address, never the request.
  const url = `${(await appOrigin()).replace(/\/+$/, "")}${onboardingPath(invite.token)}`;
  const outcome = await emailOnboardingInvite(
    invite,
    organisationId,
    session?.user.fullName ?? null,
    url,
  );
  return { inviteId: invite.inviteId, role: invite.role, jobTitle: invite.jobTitle, outcome };
}

function inviteDone(result: unknown, verb: "sent" | "sent again"): string {
  const r = (typeof result === "object" && result !== null ? result : {}) as Partial<SentInvite>;
  const role = roleLabel(r.role, r.jobTitle);
  switch (r.outcome) {
    case "sent":
      return `Invite ${verb} as ${role}. The link works for 7 days.`;
    case "capped":
      return `Invite made as ${role}, but today's email limit is reached, so it wasn't emailed. Use Resend tomorrow.`;
    case "skipped":
      return `Invite made as ${role}, but email isn't set up here, so it wasn't sent. Open Onboard to send it.`;
    default:
      return `Invite made as ${role}, but the email couldn't be sent. Use Resend on Onboard to try again.`;
  }
}

type InviteRow = { id: string; role: string; job_title: string | null; status: string };

/** The invite's role, title and status, read as the person. */
async function readInvite(ctx: ReadCtx, inviteId: string): Promise<InviteRow | null> {
  const { data, error } = await ctx.supabase
    .from("onboarding_invites")
    .select("id, role, job_title, status")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", inviteId)
    .maybeSingle();
  if (error) throw new MutationError("failed", "Could not read the invite.", {}, { cause: error });
  return data;
}

/** Only a worker role, when the card is made. */
async function workerInviteOnly(_ctx: unknown, raw: Raw): Promise<Raw | string> {
  return isLiraInviteRole(raw.role) ? raw : WORKERS_ONLY;
}

/**
 * The invite to resend: by its id, or by the address the person gave (the invite still open for
 * it, newest first). A phone app invite only.
 */
async function findWorkerInvite(ctx: ReadCtx, raw: Raw): Promise<Raw | string> {
  const inviteId = typeof raw.inviteId === "string" ? raw.inviteId.trim() : "";
  const email = typeof raw.email === "string" ? raw.email.trim().toLowerCase() : "";
  let row: InviteRow | null;
  if (inviteId) {
    if (!UUID.test(inviteId)) return INVITE_GONE;
    row = await readInvite(ctx, inviteId);
  } else if (email) {
    const { data, error } = await ctx.supabase
      .from("onboarding_invites")
      .select("id, role, job_title, status")
      .eq("organisation_id", ctx.organisationId)
      .eq("email", email)
      .in("status", ["sent", "opened"])
      .order("sent_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) return "That invite couldn't be read just now. Try again in a minute.";
    row = data;
  } else {
    return "Say whose invite to send again: the email address it went to.";
  }
  if (!row || !["sent", "opened"].includes(row.status)) return INVITE_GONE;
  if (!isLiraResendRole(row.role)) return RESEND_WORKERS_ONLY;
  return { inviteId: row.id };
}

/** The invite's fixed role, as a row: the resend preview names the address only. */
async function inviteRoleRow(ctx: ReadCtx, data: { inviteId: string }): Promise<CardContext> {
  const row = await readInvite(ctx, data.inviteId);
  if (!row) throw new MutationError("invalid", INVITE_GONE);
  if (!isOnboardingRole(row.role)) throw new MutationError("invalid", INVITE_GONE);
  return {
    rows: [
      { label: "Role (fixed)", after: onboardingLabel(row.role, row.job_title) },
      { label: "App", after: onboardingApp(row.role) },
    ],
  };
}

const INVITE_CARD: CardConfig = {
  spec: {
    ...inviteOnboardingSpec,
    // Checked again inside the change: the stored input can only ever invite a worker role.
    run: async (ctx: Parameters<typeof inviteOnboardingSpec.run>[0]) => {
      if (!isLiraInviteRole(ctx.data.role)) throw new MutationError("forbidden", WORKERS_ONLY);
      return emailInvite(await inviteOnboardingSpec.run(ctx), ctx.organisationId);
    },
  },
  title: "Invite a worker",
  // The model sees the phone app roles only, never a manager one.
  toolInput: z.object({
    email: z.string().describe("The email address to invite, as the person gave it."),
    role: z
      .enum(LIRA_INVITE_ROLES)
      .describe('"supervisor" for a crew supervisor, "staff" for every other phone app job.'),
    jobTitle: z
      .string()
      .optional()
      .describe(
        'With "staff" only: the job title the person said, like "Cashier" or "Guard". Ask for it if they didn\'t say.',
      ),
  }),
  toolDescription:
    "Emails one person a link to fill in their own details for the phone app, with a job title (or crew supervisor) that is fixed once sent. Never a manager.",
  fields: { email: null, role: null, jobTitle: null },
  refuse: { onPayroll: NO_DETAILS, departmentId: NO_DETAILS, lineManager: NO_DETAILS },
  prepare: workerInviteOnly,
  // The model's sentence names the role, not the address.
  forModel: (data: { role: string; jobTitle: string | null }) =>
    `Emails the address given a link to fill in their details as ${roleLabel(data.role, data.jobTitle)}. It works for 7 days.`,
  done: (result) => ({ message: inviteDone(result, "sent"), link: ONBOARD_LINK }),
  revalidate: [{ path: ONBOARD_PAGE }],
};

const RESEND_CARD: CardConfig = {
  spec: {
    ...resendOnboardingSpec,
    run: async (ctx: Parameters<typeof resendOnboardingSpec.run>[0]) => {
      // Read as the person before anything is sent: a manager's invite is never resent by Lira.
      const row = await readInvite(ctx, ctx.data.inviteId);
      if (!row) throw new MutationError("invalid", INVITE_GONE);
      if (!isLiraResendRole(row.role)) throw new MutationError("forbidden", RESEND_WORKERS_ONLY);
      return emailInvite(await resendOnboardingSpec.run(ctx), ctx.organisationId);
    },
  },
  title: "Send an invite again",
  // `email` finds the invite; the card then shows its address and role. The model gets the
  // address field only (slice L2.9: the spec's own schema named only the id, so the model never
  // knew it could name the invite by its address); an id from the model is refused.
  toolInput: z.object({
    email: z.string().describe("The email address the open invite went to, as the person gave it."),
  }),
  toolDescription:
    "Sends an open phone app onboarding invite again with a new link for 7 days, found by the email address it went to; the old link stops working.",
  fields: { email: null },
  refuse: { inviteId: "Name the invite by the email address it went to; Lira finds it." },
  prepare: findWorkerInvite,
  context: inviteRoleRow,
  forModel: () => "Sends the invite again with a new link for 7 days. The old link stops working.",
  done: (result) => ({ message: inviteDone(result, "sent again"), link: ONBOARD_LINK }),
  revalidate: [{ path: ONBOARD_PAGE }],
};

// ---------------------------------------------------------------------------
// Worker app invites: chase the workers who haven't joined (decision 18)
// ---------------------------------------------------------------------------

const CHASE_SCREEN =
  "To choose people, or to cancel invites, use People > Invites. Lira resends only, to every worker who hasn't joined, managers excepted.";
const MANAGERS_LEFT_OUT =
  "One of those workers is now a manager. Lira never resends a manager's invite: ask Lira again.";

/**
 * The workers who are also managers: their worker record is linked to a membership with a
 * manager role (`memberships.worker_id`). Owner decision (3 Dec 2026): "not a manager" comes from
 * that link, never from the free-text job title.
 */
async function managerWorkerIds(ctx: ReadCtx): Promise<Set<string>> {
  const { data, error } = await ctx.supabase
    .from("memberships")
    .select("worker_id, role")
    .eq("organisation_id", ctx.organisationId)
    .limit(5000);
  if (error) {
    throw new MutationError("failed", "Could not read the managers.", {}, { cause: error });
  }
  return new Set(
    (data ?? [])
      .filter((m) => typeof m.worker_id === "string" && isManagerRole(m.role))
      .map((m) => m.worker_id as string),
  );
}

/** The active workers the person can see who aren't managers. */
async function inviteWorkerIds(ctx: ReadCtx): Promise<string[] | string> {
  const { data, error } = await ctx.supabase
    .from("workers")
    .select("id")
    .eq("organisation_id", ctx.organisationId)
    .eq("status", "active")
    .order("id")
    .limit(5000);
  if (error) return "The workers couldn't be read just now. Try again in a minute.";
  const managers = await managerWorkerIds(ctx);
  const ids = (data ?? []).map((w) => w.id).filter((id) => !managers.has(id));
  if (ids.length === 0) return "No active workers were found.";
  if (ids.length > LIST_BULK_LIMIT) {
    return `More than ${LIST_BULK_LIMIT} workers to check at once. Resend in groups on People > Invites.`;
  }
  return ids;
}

/** Whether the chosen workers are all still active workers who aren't managers (at Confirm too). */
async function stillNotManagers(ctx: ReadCtx, ids: readonly string[]): Promise<boolean> {
  const { data, error } = await ctx.supabase
    .from("workers")
    .select("id, status")
    .eq("organisation_id", ctx.organisationId)
    .in("id", [...ids]);
  if (error) throw new MutationError("failed", "Could not read the workers.", {}, { cause: error });
  const rows = data ?? [];
  const managers = await managerWorkerIds(ctx);
  return (
    rows.length === new Set(ids).size &&
    rows.every((w) => w.status === "active" && !managers.has(w.id))
  );
}

type DryRunCtx = Parameters<typeof previewInviteBulkSpec.run>[0];

/** The person's own context for the screen's dry run: its digest is bound to them. */
function dryRunCtx(ctx: ReadCtx & Partial<MutationContext>, workerIds: string[]): DryRunCtx {
  const { userId, role } = ctx;
  if (!userId || !role) throw new MutationError("unauthenticated", "Sign in again.");
  return {
    supabase: ctx.supabase,
    organisationId: ctx.organisationId,
    userId,
    role,
    data: { action: "resend", workerIds },
  };
}

/**
 * Picks who to chase, on the server: the workers who aren't managers whom the screen's own dry
 * run would email now (not joined, not resent today, under the email caps). The second dry run
 * covers those workers only, so the card lists exactly who is emailed.
 */
async function chaseWhoHasntJoined(ctx: MutationContext, raw: Raw): Promise<Raw | string> {
  if (raw.action !== undefined && raw.action !== "resend") return CHASE_SCREEN;
  const all = await inviteWorkerIds(ctx);
  if (typeof all === "string") return all;
  const first = await previewInviteBulkSpec.run(dryRunCtx(ctx, all));
  const ids = first.done.map((w) => w.workerId);
  if (ids.length === 0) {
    return `Nobody to email: ${bulkSummary(
      0,
      first.skipped.map((s) => s.reason),
      { verb: "emailed" },
    )}`;
  }
  const chosen = await previewInviteBulkSpec.run(dryRunCtx(ctx, ids));
  return {
    action: "resend",
    workerIds: chosen.selection.ids,
    actIds: chosen.selection.act,
    expectedDigest: chosen.selection.digest,
  };
}

interface ChasePlan {
  preview: InviteBulkPreview;
}

const CHASE_PLAN: CardPlan<ChasePlan> = {
  // Made again at Confirm as the person: the same workers, still active and still not managers.
  make: async (ctx, data: { workerIds: string[] }) => {
    if (!(await stillNotManagers(ctx, data.workerIds))) {
      throw new MutationError("invalid", MANAGERS_LEFT_OUT);
    }
    return { preview: await previewInviteBulkSpec.run(dryRunCtx(ctx, data.workerIds)) };
  },
  preview: async (_ctx, _data, plan) => {
    const p = plan.preview;
    return {
      summary: `${bulkSummary(
        p.done.length,
        p.skipped.map((s) => s.reason),
        { verb: "emailed" },
      )} Each gets a fresh worker app link; their old link stops working once it is sent.`,
      changes: [
        ...p.done.map((w) => ({
          label: `${w.name ?? "Unnamed"}${w.staffId ? ` · ${w.staffId}` : ""}`,
          after: "A fresh invite emailed",
        })),
        ...p.skipped.map((w) => ({
          label: `${w.name ?? "Unnamed"}${w.staffId ? ` · ${w.staffId}` : ""}`,
          after: `Skipped: ${w.reason}`,
        })),
      ],
    };
  },
  pin: (plan) =>
    sha256Hex(
      JSON.stringify([
        [...plan.preview.selection.act].sort(),
        plan.preview.skipped.map((s) => `${s.workerId}:${s.code}`).sort(),
      ]),
    ),
  write: async (ctx, plan) => {
    const s = plan.preview.selection;
    const claimed = await inviteBulkSpec.run({
      ...ctx,
      data: { action: "resend", workerIds: s.ids, actIds: s.act, expectedDigest: s.digest },
    });
    return finishResends(ctx.supabase, ctx.organisationId, claimed);
  },
};

const CHASE_CARD: CardConfig = {
  spec: inviteBulkSpec,
  title: "Send worker app invites again",
  fields: { action: null },
  refuse: { workerIds: CHASE_SCREEN, actIds: CHASE_SCREEN, expectedDigest: CHASE_SCREEN },
  prepare: chaseWhoHasntJoined,
  plan: CHASE_PLAN,
  pinMessage: "The list changed since the card was made. Ask Lira again.",
  // Names and staff IDs stay on the card; the model gets the counts.
  forModel: (_data: unknown, shown: CapabilityPreview) => {
    const sent = shown.changes.filter((c) => !c.after.startsWith("Skipped")).length;
    const skipped = shown.changes.length - sent;
    return `${sent} ${sent === 1 ? "worker" : "workers"} will be emailed a fresh worker app link${skipped > 0 ? `, ${skipped} skipped` : ""}. Managers are left out.`;
  },
  // The capability also cancels and takes chosen workers; this card does neither.
  toolDescription:
    "Resends worker app invites to every active worker who hasn't joined, managers excepted; the server picks who. It never cancels invites and takes no list of workers.",
  done: (result) => {
    const r = result as Partial<InviteBulkPreview> | null;
    const done = Array.isArray(r?.done) ? r.done.length : 0;
    const skipped = Array.isArray(r?.skipped) ? r.skipped.map((s) => s.reason) : [];
    return {
      message: bulkSummary(done, skipped, { verb: "emailed", done: true }),
      link: { href: "/app/people/invites", label: "Open invites" },
    };
  },
  revalidate: [{ path: "/app/people/invites" }],
};

// ---------------------------------------------------------------------------
// Payroll: prepare a regular run and submit a draft for approval (decision 6)
// ---------------------------------------------------------------------------

interface PreparePlan {
  data: { periodStart: string; payDate: string | null };
  preview: CapabilityPreview;
  pin: string;
  /** The engine's totals behind the card, compared with the saved run's after the change. */
  totals: RunTotals;
}

/** A prepared run, and whether its saved totals differ from the ones the card showed. */
export interface PreparedRun extends CreatedRun {
  figuresMoved: boolean;
}

/** Whether two sets of engine totals are the same, kobo for kobo. */
function sameTotals(a: RunTotals, b: RunTotals): boolean {
  return (Object.keys(a) as (keyof RunTotals)[]).every((k) => String(a[k]) === String(b[k]));
}

/** The engine's own plan: the figures shown are the figures pinned. */
const PREPARE_PLAN: CardPlan<PreparePlan> = {
  make: async (ctx, data: PreparePlan["data"]) => {
    const { preview, inputsSha256, totals } = await planCreateRun(ctx, data);
    return { data, preview, totals, pin: sha256Hex(JSON.stringify([inputsSha256, preview])) };
  },
  preview: async (_ctx, _data, plan) => plan.preview,
  pin: (plan) => plan.pin,
  // The saved run's inputs hash names the run itself, so it never equals the plan's: the check
  // compares the engine's totals instead. A run that couldn't be worked out says so already.
  write: async (ctx, plan): Promise<PreparedRun> => {
    const created = await createRunSpec.run({ ...ctx, data: plan.data });
    if (!created.calculated) return { ...created, figuresMoved: false };
    const run = await loadRun(ctx.supabase, ctx.organisationId, created.runId);
    return { ...created, figuresMoved: !run || !sameTotals(run.totals, plan.totals) };
  },
};

const PREPARE_CARD: CardConfig = {
  spec: createRunSpec,
  title: "Prepare a pay run",
  fields: { periodStart: null, payDate: null },
  plan: PREPARE_PLAN,
  pinMessage: "The pay figures changed since the card was made. Ask Lira again.",
  done: (result) => {
    const r = result as Partial<PreparedRun> | null;
    const runId = typeof r?.runId === "string" && UUID.test(r.runId) ? r.runId : null;
    return {
      message: !r?.calculated
        ? "The run was made, but it couldn't be worked out yet. Open it and press Recalculate."
        : r.figuresMoved !== false
          ? "The figures moved while the run was made; open it and check before submitting."
          : "Pay run prepared as a draft. Nothing is submitted, approved or paid.",
      link: runId
        ? { href: `/app/payroll/${runId}?step=gross-to-net`, label: "Open the run" }
        : { href: "/app/payroll", label: "Open payroll" },
    };
  },
  revalidate: [{ path: "/app/payroll", type: "layout" }],
};

const NO_DRAFT =
  "There's no draft pay run to submit. Prepare one first, or open Payroll to check its status.";

/** The run to submit: the one named, else the regular draft for the period, else the latest. */
async function draftToSubmit(ctx: ReadCtx, raw: Raw): Promise<Raw | string> {
  const runId = typeof raw.runId === "string" ? raw.runId.trim() : "";
  if (runId) return UUID.test(runId) ? { runId } : NO_DRAFT;
  let query = ctx.supabase
    .from("payroll_runs")
    .select("id")
    .eq("organisation_id", ctx.organisationId)
    .eq("kind", "regular")
    .eq("status", "draft")
    // Slice PR.1: never a discarded draft.
    .is("discarded_at", null);
  if (typeof raw.periodStart === "string" && raw.periodStart) {
    query = query.eq("period_start", raw.periodStart);
  }
  const { data, error } = await query
    .order("period_start", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return "The pay runs couldn't be read just now. Try again in a minute.";
  return data ? { runId: data.id } : NO_DRAFT;
}

interface SubmitPlan {
  runId: string;
  preview: CapabilityPreview;
  pin: string;
}

/** Only a run HR has finished checking: Lira never fixes or acknowledges anomalies. */
async function anomaliesRefusal(ctx: ReadCtx, runId: string): Promise<string | null> {
  const { data, error } = await readAllById(() =>
    ctx.supabase
      .from("payroll_anomalies")
      .select("id, severity, acknowledged_at")
      .eq("organisation_id", ctx.organisationId)
      .eq("run_id", runId),
  );
  if (error) {
    throw new MutationError("failed", "Could not read the run's problems.", {}, { cause: error });
  }
  const all = data;
  const blocking = all.filter((a) => a.severity === "blocking").length;
  if (blocking > 0) {
    return `${blocking} ${blocking === 1 ? "problem needs" : "problems need"} fixing on the run first. Lira can't fix or check them.`;
  }
  const open = all.filter((a) => a.acknowledged_at === null).length;
  if (open > 0) {
    return `${open} ${open === 1 ? "thing isn't" : "things aren't"} checked yet. HR checks each one on the run; Lira can't.`;
  }
  return null;
}

const SUBMIT_PLAN: CardPlan<SubmitPlan> = {
  make: async (ctx, data: { runId: string }) => {
    const run = await loadRun(ctx.supabase, ctx.organisationId, data.runId);
    if (!run || run.status !== "draft" || run.kind !== "regular") {
      throw new MutationError("invalid", NO_DRAFT);
    }
    if (run.needsRecalculation || !run.calculatedAt) {
      throw new MutationError("invalid", "Recalculate the run before submitting it.");
    }
    const refusal = await anomaliesRefusal(ctx, run.id);
    if (refusal) throw new MutationError("invalid", refusal);
    const preview = await previewSubmit(ctx, data);
    return {
      runId: run.id,
      preview,
      pin: sha256Hex(JSON.stringify([run.inputsSha256, run.payDate, preview])),
    };
  },
  preview: async (_ctx, _data, plan) => plan.preview,
  pin: (plan) => plan.pin,
  write: (ctx, plan) => submitRunSpec.run({ ...ctx, data: { runId: plan.runId } }),
};

const SUBMIT_CARD: CardConfig = {
  spec: submitRunSpec,
  title: "Submit a pay run for approval",
  // `periodStart` finds the regular draft; the card names its period. The model gets that field
  // only (slice L2.9: the spec's own schema named only the run's id, so the model never knew it
  // could name the period, and asked for an id it can't have).
  toolInput: z.object({
    periodStart: z
      .string()
      .optional()
      .describe(
        "The first day of the run's pay period, YYYY-MM-DD, when the person names a period. Leave out for the latest regular draft.",
      ),
  }),
  fields: { periodStart: null },
  refuse: {
    runId: "Name the run by its period, or leave it out for the latest draft; Lira finds it.",
  },
  prepare: draftToSubmit,
  plan: SUBMIT_PLAN,
  pinMessage: "The run changed since the card was made. Ask Lira again.",
  done: (result) => {
    const r = result as { runId?: unknown } | null;
    const runId = typeof r?.runId === "string" && UUID.test(r.runId) ? r.runId : null;
    return {
      message:
        "Submitted for approval. Finance has been told; a different person approves it on the payroll screen.",
      link: runId
        ? { href: `/app/payroll/${runId}`, label: "Open the run" }
        : { href: "/app/payroll", label: "Open payroll" },
    };
  },
  // As the screen: Finance and the owners are told, only once the submit is saved.
  follow: (result, session) => {
    const r = result as { decisionId?: unknown } | null;
    if (typeof r?.decisionId !== "string" || !UUID.test(r.decisionId)) return;
    const decisionId = r.decisionId;
    after(() => notifyRunSubmitted(session.organisationId, decisionId));
  },
  revalidate: [{ path: "/app/payroll", type: "layout" }],
};

export const INVITE_PAYROLL_CARDS: Readonly<Record<string, CardConfig>> = {
  "onboarding.invite": INVITE_CARD,
  "onboarding.resend": RESEND_CARD,
  "people.bulk_invites": CHASE_CARD,
  "payroll.create_run": PREPARE_CARD,
  "payroll.submit_run": SUBMIT_CARD,
};
