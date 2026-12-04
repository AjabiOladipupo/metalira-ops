import "server-only";

import { z } from "zod";

import { loadOwnWorkerIds } from "@/server/capabilities/hr-card-data";
import { probationConfirmPin } from "@/server/capabilities/probation-previews";
import { organisationToday } from "@/server/business/contracts-data";
import { confirmProbationSpec, loadWorkerProbation } from "@/server/people/probation";

import type { CardConfig } from "./cards";
import { findWorker, loadIndex, text } from "./onboarding-cards";

/**
 * Slice L2.18 (docs/LIRA.md "What L2.18 built"): confirm one employee's probation as a card,
 * "confirm Bisi Ade's probation". The card runs the employee page's own `mutate()` spec
 * (`confirmProbationSpec`) as the person through cards.ts, so the roles (owner and HR; super
 * admins hold the hr pack), the People module and area, Zod, the database's guard (once, never
 * one's own, the employee still working here) and the `lira` audit channel all apply.
 *
 * - One person per card. The model names them by name or staff ID; the prepare step finds them
 *   as the person. Ids never come from the model.
 * - The card shows who, their start and end dates and the status before and after.
 * - The pin covers the probation's dates, the name, whether they still work here and that it is
 *   undecided: Confirm refuses if any moved.
 * - Lira never proposes ending employment: that stays a person's action on the employee's page.
 */

type Raw = Record<string, unknown>;
type Ctx = Parameters<NonNullable<CardConfig["prepare"]>>[0];

const CONFIRM_INPUT = z.object({
  person: z.string().describe("The employee, by full name or staff ID. One person per card."),
  note: z
    .string()
    .optional()
    .describe("An optional note in the person's own words, up to 500 characters. Plain text."),
});

async function prepareConfirm(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const index = await loadIndex(ctx);
  const person = findWorker(index, text(raw, "person"));
  if (typeof person === "string") return person;
  if ((await loadOwnWorkerIds(ctx)).has(person.id)) {
    return "Someone else decides your own probation.";
  }
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  const probation = await loadWorkerProbation(ctx.supabase, ctx.organisationId, person.id, today);
  if (!probation) return `${person.name} has no probation on record.`;
  if (probation.decision) return `${person.name}'s probation was already decided.`;
  const note = text(raw, "note", 600);
  return note ? { workerId: person.id, note } : { workerId: person.id };
}

export const PROBATION_CARDS: Readonly<Record<string, CardConfig>> = {
  "probation.confirm": {
    spec: confirmProbationSpec,
    title: "Confirm after probation",
    toolInput: CONFIRM_INPUT,
    fields: { person: null, note: null },
    refuse: {
      workerId: "Name the employee; Lira finds them.",
      endDate: "Ending employment is done on the employee's page.",
      reason: "Ending employment is done on the employee's page.",
    },
    prepare: prepareConfirm,
    pin: probationConfirmPin,
    pinMessage: "This probation changed since the card was made. Ask Lira again.",
    toolDescription:
      "Confirms one employee after probation, with an optional note. Name the employee by name or staff ID. Never ends employment and never extends a probation.",
    done: (result) => {
      const saved = result as { workerId: string };
      return {
        message: "Confirmed. The decision is kept on their record.",
        link: { href: `/app/people/${saved.workerId}`, label: "Open their page" },
      };
    },
    revalidate: [{ path: "/app/people", type: "layout" }],
  },
};
