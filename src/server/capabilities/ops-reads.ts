import "server-only";

import { z } from "zod";

import { CONTACT_ROLE_LABELS, type ContactRole } from "@/server/business/schemas";

import {
  findClientRef,
  findSiteRef,
  loadClientContacts,
  loadClientRefs,
  loadSiteDetailById,
  loadSiteRefs,
} from "./ops-card-data";
import type { ReadContext } from "./types";

/**
 * Reads for role parity ops manager (docs/LIRA.md "What role parity ops manager built"): what the
 * site page and the client page show, so Lira can answer about a site's patrol round and a
 * client's contacts before it offers a card for them. Names only: never a checkpoint's QR token
 * or position on the map, never a contact's email or phone.
 */

export const siteNameInput = z.object({
  site: z.string().max(200).describe("The site or office, by name."),
  client: z
    .string()
    .max(200)
    .optional()
    .describe('The site\'s client, when two clients have a site with that name, or "office".'),
});

/** A site's active checkpoints in round order, by name, with how many are retired. */
export async function checkpointsForSite(ctx: ReadContext, input: unknown) {
  const { site, client } = siteNameInput.parse(input ?? {});
  const found = findSiteRef(await loadSiteRefs(ctx), site, client ?? "", { archived: true });
  if (typeof found === "string") return { found: false, message: found };
  const detail = await loadSiteDetailById(ctx, found.id);
  if (!detail) return { found: false, message: `No site called ${site} was found.` };
  return {
    found: true,
    site: detail.name,
    client: detail.kind === "office" ? "Your office" : detail.clientName,
    status: detail.status,
    geofence: detail.geofence ?? "none",
    checkpoints: detail.checkpoints.map((c) => ({ place: c.position, name: c.name })),
    retired: detail.retiredCheckpointCount,
  };
}

export const clientNameInput = z.object({
  client: z.string().max(200).describe("The client, by name."),
});

/** A client's active contacts by role: names and which is primary, never email or phone. */
export async function contactsForClient(ctx: ReadContext, input: unknown) {
  const { client } = clientNameInput.parse(input ?? {});
  const found = findClientRef(await loadClientRefs(ctx), client, { archived: true });
  if (typeof found === "string") return { found: false, message: found };
  const contacts = await loadClientContacts(ctx, found.id);
  return {
    found: true,
    client: found.name,
    contacts: contacts.map((c) => ({
      name: c.name,
      role: CONTACT_ROLE_LABELS[c.role as ContactRole] ?? c.role,
      primary: c.isPrimary,
    })),
  };
}
