import "server-only";

import type { updateClientSchema } from "@/server/business/schemas";
import type { createSiteSchema } from "@/server/sites/schemas";

import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * One-row previews for Lira's cards (slice L2.2): changing a client and adding a site. Each reads
 * with the caller's own client, so it never shows what the caller couldn't see.
 */

const NONE = "None";

function termsLabel(days: number | null): string {
  if (days === null) return "Company terms";
  return days === 0 ? "Due on receipt" : `${days} days`;
}

/** Every field that will change, before and after, including fields that will be cleared. */
export const previewUpdateClient: PreviewFn<typeof updateClientSchema> = async ({
  supabase,
  organisationId,
  data,
}) => {
  const { data: row, error } = await supabase
    .from("clients")
    .select("name, legal_name, rc_number, tin, billing_address, state, billing_terms_days, notes")
    .eq("organisation_id", organisationId)
    .eq("id", data.clientId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the client: ${error.code}`);
  if (!row) return { summary: "That client wasn't found.", changes: [] };

  const fields: { label: string; before: string | null; after: string | null }[] = [
    { label: "Name", before: row.name, after: data.name },
    { label: "Registered name", before: row.legal_name, after: data.legalName },
    { label: "RC number", before: row.rc_number, after: data.rcNumber },
    { label: "TIN", before: row.tin, after: data.tin },
    { label: "Billing address", before: row.billing_address, after: data.billingAddress },
    { label: "State", before: row.state, after: data.state },
    {
      label: "Payment terms",
      before: termsLabel(row.billing_terms_days),
      after: termsLabel(data.billingTermsDays),
    },
    { label: "Notes", before: row.notes, after: data.notes },
  ];
  const changes: CapabilityPreview["changes"] = fields
    .filter((f) => (f.before ?? "") !== (f.after ?? ""))
    .map((f) => ({ label: f.label, before: f.before || NONE, after: f.after || NONE }));
  const n = changes.length;
  return {
    summary:
      n === 0
        ? `Nothing changes on ${row.name}.`
        : `Changes ${n} ${n === 1 ? "detail" : "details"} on ${row.name}.`,
    changes,
  };
};

/** Names the client the new site belongs to. */
export const previewCreateSite: PreviewFn<typeof createSiteSchema> = async ({
  supabase,
  organisationId,
  data,
}) => {
  const { data: client, error } = await supabase
    .from("clients")
    .select("name")
    .eq("organisation_id", organisationId)
    .eq("id", data.clientId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the client: ${error.code}`);
  if (!client) return { summary: "That client wasn't found.", changes: [] };
  const changes: CapabilityPreview["changes"] = [{ label: "Site", after: data.name }];
  if (data.address) changes.push({ label: "Address", after: data.address });
  if (data.state) changes.push({ label: "State", after: data.state });
  if (data.landmark) changes.push({ label: "Landmark", after: data.landmark });
  return { summary: `Adds the site ${data.name} to ${client.name}.`, changes };
};
