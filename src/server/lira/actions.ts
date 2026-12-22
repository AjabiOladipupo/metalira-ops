"use server";

import { WRONG_COMPANY } from "@/lib/company-check";
import { revalidatePath } from "next/cache";

import { createServerSupabase } from "@/lib/supabase/server";
import { subscriptionReadOnly } from "@/server/billing/subscription-status";

import { runWithLiraCard } from "@/lib/lira-card-scope";
import {
  confirmLiraCardSchema,
  LIRA_COPY,
  type AskLiraResult,
  type ConfirmLiraCardResult,
} from "@/lib/lira";
import { canUseLira } from "@/lib/access";
import { isManagerRole } from "@/lib/roles";
import { MutationError, mutate } from "@/server/identity/mutate";
import { getSession } from "@/server/identity/session";
import { liraCardStore } from "@/server/supabase/lira-cards";

import { confirmCard } from "./cards";
import { makeAskLiraSpec, setLiraSpec } from "./specs";
import { liraTestDeps } from "./test-model";

/**
 * Lira's Server Actions (docs/LIRA_STAGE_1.md, docs/LIRA.md stage 2). Each goes through
 * `mutate()`: role check, Zod parse, the user's own client. None logs the question, the answer or
 * a card's input.
 */

export type SetLiraResult = { ok: true; enabled: boolean } | { ok: false; message: string };

/** Settings > Company > Lira: the owner turns Lira on or off for the company. */
export async function setCompanyLiraAction(input: unknown): Promise<SetLiraResult> {
  try {
    const { enabled } = await mutate(setLiraSpec, input);
    revalidatePath("/app", "layout");
    return { ok: true, enabled };
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      return {
        ok: false,
        message: error.code === "unauthenticated" ? "Sign in again to change this." : error.message,
      };
    }
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
}

/** The Lira panel: one question, with the conversation so far as context. */
export async function askLiraAction(input: unknown): Promise<AskLiraResult> {
  try {
    return await mutate(makeAskLiraSpec(await liraTestDeps()), input);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.message === WRONG_COMPANY) {
        return { ok: false, code: "forbidden", message: WRONG_COMPANY };
      }
      if (error.code === "invalid") {
        return {
          ok: false,
          code: "invalid",
          message: "Type a question of up to 2,000 characters.",
        };
      }
      if (error.code === "forbidden" || error.code === "unauthenticated") {
        return { ok: false, code: "forbidden", message: "Only managers can ask Lira." };
      }
    }
    return { ok: false, code: "failed", message: LIRA_COPY.failed };
  }
}

/**
 * The Confirm button on one of Lira's cards (slice L2.2): the only way a card's change runs. The
 * card is taken once, for this person and company, and its stored input runs through the screen's
 * own `mutate()` spec as the person, with the card's arm token so the audit rows say `lira`.
 */
export async function confirmLiraCardAction(input: unknown): Promise<ConfirmLiraCardResult> {
  const parsed = confirmLiraCardSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: "That card can't be confirmed. Ask Lira again." };
  }
  const session = await getSession();
  if (!session) return { ok: false, message: "Sign in again to confirm this." };
  const active = session.active;
  // CR.5 (docs/ROLES.md): a custom role confirms Lira's cards only while its Lira switch is on;
  // the database checks it again when the card is taken (lira_card_take).
  if (!active || !isManagerRole(active.role) || !canUseLira(active.access)) {
    return {
      ok: false,
      message:
        active && !active.access.lira
          ? "Lira is off for your role. Ask an owner to turn it on in Settings, Team."
          : "Only managers can use Lira.",
    };
  }
  try {
    const outcome = await confirmCard(
      {
        userId: session.user.id,
        organisationId: active.organisationId,
        role: active.role,
        // CR.5: the card's role and area checks read the session's packs and areas.
        access: active.access,
      },
      parsed.data.token,
      {
        store: liraCardStore,
        run: (spec, cardInput, armToken) =>
          runWithLiraCard(armToken, () => mutate(spec, cardInput)),
        // Slice 9.4 (review L2): paused cards are refused while read-only.
        readOnly: async () =>
          subscriptionReadOnly(await createServerSupabase(), active.organisationId),
      },
      parsed.data.selected,
    );
    if (!outcome.ok) return outcome;
    for (const page of outcome.revalidate) revalidatePath(page.path, page.type);
    return {
      ok: true,
      message: outcome.message,
      link: outcome.link,
      ...(outcome.copy ? { copy: outcome.copy } : {}),
      ...(outcome.rows ? { rows: outcome.rows } : {}),
    };
  } catch {
    // Never log the error: it may carry the card's input.
    return { ok: false, message: "That wasn't saved. Try again in a minute." };
  }
}
