import "server-only";

import { createHash } from "node:crypto";

import { formatDate } from "@/lib/dates";
import { PROBATION_STATE_LABELS, probationCountdown, writtenStatementDue } from "@/lib/probation";
import { organisationToday } from "@/server/business/contracts-data";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import { loadWorkerProbation, type confirmProbationSchema } from "@/server/people/probation";

import type { PreviewFn } from "./types";

/**
 * The preview and pin of confirming one employee's probation (slice L2.18, `probation.confirm`),
 * read as the person. The card names the employee, their dates and where the probation stands,
 * so the person confirms exactly who and what. Never pay, contact details or personal numbers.
 * The pin is the probation's dates, the employee's name and status, and that it is undecided:
 * Confirm refuses if any moved.
 */

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

const sha = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(value ?? null), "utf8")
    .digest("hex");

export async function probationConfirmPin(
  ctx: ReadCtx,
  data: { workerId: string },
): Promise<string> {
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  const probation = await loadWorkerProbation(
    ctx.supabase,
    ctx.organisationId,
    data.workerId,
    today,
  );
  return sha(
    probation && {
      id: probation.id,
      name: probation.name,
      staffId: probation.staffId,
      startsOn: probation.startsOn,
      endsOn: probation.endsOn,
      active: probation.workerActive,
      decided: probation.decision?.decision ?? null,
    },
  );
}

export const previewConfirmProbation: PreviewFn<typeof confirmProbationSchema> = async (ctx) => {
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  const probation = await loadWorkerProbation(
    ctx.supabase,
    ctx.organisationId,
    ctx.data.workerId,
    today,
  );
  if (!probation) throw new MutationError("invalid", "That employee has no probation on record.");
  if (probation.decision) {
    throw new MutationError(
      "invalid",
      `${probation.name}'s probation was already decided: ${PROBATION_STATE_LABELS[probation.state].toLowerCase()}.`,
    );
  }
  if (!probation.workerActive) {
    throw new MutationError("invalid", `${probation.name} no longer works here.`);
  }
  const countdown = probationCountdown(probation.endsOn, today);
  return {
    summary: `Confirms ${probation.name} (${probation.staffId}) after probation. ${countdown}.`,
    changes: [
      { label: "Employee", after: `${probation.name} · ${probation.staffId}` },
      ...(probation.jobTitle ? [{ label: "Job title", after: probation.jobTitle }] : []),
      { label: "Started", after: formatDate(probation.startsOn) },
      { label: "Probation ends", after: `${formatDate(probation.endsOn)} (${countdown})` },
      {
        label: "Status",
        before: PROBATION_STATE_LABELS[probation.state],
        after: PROBATION_STATE_LABELS.confirmed,
      },
      { label: "Note", after: ctx.data.note ?? "None" },
      {
        label: "Written statement of terms",
        after: `Due by ${formatDate(writtenStatementDue(probation.startsOn))} (Labour Act s.7), if not given yet`,
      },
    ],
  };
};
