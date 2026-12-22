import "server-only";

import { z } from "zod";

import { departmentOptionsOf } from "@/lib/departments";
import {
  CARDS_A_FILE,
  PRINT_LAYOUTS,
  type IdCardFace,
  type IdCardState,
  type PrintLayout,
} from "@/lib/id-cards";
import { refusalText } from "@/lib/refusals";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";

import { renderIdCardsPdf } from "./id-card-pdf";
import { ID_CARD_MAKERS, loadCardFaces, loadCardPeople } from "./id-cards";
import type { PeoplePageContext } from "./page-context";
import { loadPeopleDirectory } from "./people-data";

/**
 * Printing ID cards (slice ID.2, docs/ID_CARDS.md "Printing"): one file of up to 90 cards, built
 * on request from the cards named and never stored. The page names every card in every file, so
 * nobody is left out because a list moved; a card that can't be printed is counted, never dropped
 * without a word.
 */

/** One person on the print page: enough to choose by department, site or name. */
export interface PrintPerson {
  workerId: string;
  name: string;
  staffId: string;
  /** Null: no card to print, for `state`'s reason. */
  cardId: string | null;
  state: IdCardState;
  departments: string[];
  sites: string[];
}

export async function loadPrintPeople(ctx: PeoplePageContext): Promise<{
  people: PrintPerson[];
  departments: { value: string; label: string }[];
  sites: { value: string; label: string }[];
}> {
  const { supabase, organisationId, today } = ctx;
  const [cards, directory] = await Promise.all([
    loadCardPeople(supabase, organisationId),
    loadPeopleDirectory(supabase, organisationId, today),
  ]);
  const rows = new Map(directory.everyone.map((p) => [p.id, p]));
  const people = cards.map((c): PrintPerson => {
    const row = rows.get(c.workerId);
    return {
      workerId: c.workerId,
      name: c.name,
      staffId: c.staffId,
      cardId: c.cardId,
      state: c.state,
      departments: row?.departmentPath.map((d) => d.id) ?? [],
      sites: row?.siteIds ?? [],
    };
  });
  return {
    people: people.sort((a, b) => a.name.localeCompare(b.name) || a.staffId.localeCompare(b.staffId)),
    departments: departmentOptionsOf(directory.everyone),
    sites: directory.filterOptions.sites,
  };
}

export const printIdCardsSchema = z.object({
  cardIds: z
    .array(z.uuid())
    .min(1, "Choose who to print cards for.")
    .max(CARDS_A_FILE, `One file holds up to ${CARDS_A_FILE} cards.`)
    .refine((ids) => new Set(ids).size === ids.length, "Choose each card once."),
  layout: z.enum(PRINT_LAYOUTS),
});

export interface PrintedCards {
  bytes: Uint8Array;
  layout: PrintLayout;
  printed: number;
  /** Stopped since the page was opened, or their code can't be drawn again. */
  left: number;
}

export const LIMITED = "You've made 60 files in the last hour. Try again in an hour.";

export const printIdCardsSpec = {
  area: "people",
  schema: printIdCardsSchema,
  roles: ID_CARD_MAKERS,
  run: async ({ supabase, organisationId, data }): Promise<PrintedCards> => {
    const allowed = await supabase.rpc("id_card_download_allowed", {
      p_organisation_id: organisationId,
    });
    if (allowed.error) {
      throw new Error(`Could not check the print limit (${allowed.error.code})`, {
        cause: allowed.error,
      });
    }
    if (!allowed.data) throw new MutationError("invalid", LIMITED);
    const working = await supabase.rpc("id_cards_working", {
      p_organisation_id: organisationId,
      p_card_ids: data.cardIds,
    });
    if (working.error) {
      throw new Error(`Could not read the cards (${working.error.code})`, { cause: working.error });
    }
    const works = new Set(working.data.flatMap((c) => (c.works ? [c.card_id] : [])));
    const cards = await loadCardFaces(
      supabase,
      organisationId,
      data.cardIds.filter((id) => works.has(id)),
    );
    const faces: IdCardFace[] = cards.map((c) => c.face).filter((face) => face.code !== null);
    if (faces.length === 0) throw new MutationError("invalid", refusalText("MLIDD") ?? "");
    // Never a card with an empty picture.
    if (faces.some((face) => !face.photo)) {
      throw new MutationError("invalid", "A picture didn't load. Try again in a minute.");
    }
    return {
      bytes: await renderIdCardsPdf(faces, data.layout),
      layout: data.layout,
      printed: faces.length,
      left: data.cardIds.length - faces.length,
    };
  },
  event: ({ result }) => ({
    action: "people.id_cards_downloaded",
    entity: "id_cards",
    entityId: null,
    after: { cards: result.printed, layout: result.layout },
  }),
} satisfies MutationSpec<typeof printIdCardsSchema, PrintedCards>;
