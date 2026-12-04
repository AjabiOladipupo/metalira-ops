import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { windowFrom } from "@/lib/certificates/expiry";
import { lagosToday } from "@/lib/dates";
import { nameKey } from "@/server/capabilities/ops-card-data";
import {
  loadCertificateTypes,
  loadExpiringCertificates,
  loadWaitingCertificates,
  type ExpiringRow,
} from "@/server/people/certificates-data";
import type { Database } from "@/types/db";

/**
 * Lira's `credentials.expiring` (slice L2.16, extended decision "certificate and licence
 * expiry"): who has a certificate or licence expiring in a window, as the person reads it under
 * RLS. Counts per type and per site, then up to 30 people by name with the certificate's type
 * and expiry date, soonest first. Never a certificate number, never a file: the read selects
 * neither (the rows carry only the masked last four, which this drops too). Workers' own uploads
 * waiting for a check are left out of the counts and the list (owner, 4 Dec 2026) and counted
 * on their own (`waitingForCheck`).
 */

type Client = SupabaseClient<Database>;

export const MAX_LISTED_CERTIFICATES = 30;

export const credentialsExpiringInput = z.object({
  window: z
    .string()
    .max(40)
    .optional()
    .describe(
      'When: "this month" (default), "next month", "this week", "30 days", "3 months" or "expired".',
    ),
  type: z
    .string()
    .max(80)
    .optional()
    .describe("One certificate or licence type, by name. Default: every type."),
});

export interface ExpiringCertificatesAnswer {
  today: string;
  window: string;
  type: string | null;
  totals: { expired: number; expiring: number; later: number };
  byType: { type: string; expired: number; expiring: number; later: number }[];
  bySite: { site: string; count: number }[];
  people: {
    name: string;
    staffId: string | null;
    certificate: string;
    expiresOn: string;
    state: "expired" | "expiring" | "valid";
    lastReminded: string | null;
  }[];
  more: number;
  /**
   * Workers' own uploads waiting for a manager's check (owner, 4 Dec 2026), of the named type if
   * one was named. They aren't in the counts or the list above: until one is confirmed, the
   * certificate before it is the one that counts.
   */
  waitingForCheck: number;
  note?: string;
}

/** The type the person named among the company's active types, or a sentence. */
export async function findCertificateType(
  supabase: Client,
  organisationId: string,
  name: string,
): Promise<{ id: string; name: string } | string> {
  const types = (await loadCertificateTypes(supabase, organisationId)).filter(
    (t) => t.status === "active",
  );
  const found = types.filter((t) => nameKey(t.name) === nameKey(name));
  if (found.length === 1) return { id: found[0]!.id, name: found[0]!.name };
  const partial = types.filter((t) => nameKey(t.name).includes(nameKey(name)));
  if (partial.length === 1) return { id: partial[0]!.id, name: partial[0]!.name };
  if (partial.length > 1) {
    return `More than one type matches ${name}: ${partial
      .slice(0, 5)
      .map((t) => t.name)
      .join(", ")}.`;
  }
  return `No active certificate type is called ${name}.`;
}

/** The rows a window and an optional type name select, as the person, or a sentence. */
export async function selectExpiring(
  supabase: Client,
  organisationId: string,
  today: string,
  input: { window?: string | undefined; type?: string | undefined },
): Promise<
  { rows: ExpiringRow[]; label: string; type: string | null; typeId: string | null } | string
> {
  const window = windowFrom(input.window, today);
  if (!window) {
    return 'Say the window as "this month", "next month", "30 days", "3 months" or "expired".';
  }
  let typeId: string | null = null;
  let typeName: string | null = null;
  if (input.type?.trim()) {
    const found = await findCertificateType(supabase, organisationId, input.type.trim());
    if (typeof found === "string") return found;
    typeId = found.id;
    typeName = found.name;
  }
  const rows = await loadExpiringCertificates(supabase, organisationId, today, {
    to: window.to,
    expiredOnly: window.expiredOnly,
    typeId,
  });
  return { rows, label: window.label, type: typeName, typeId };
}

export async function loadExpiringForLira(
  supabase: Client,
  organisationId: string,
  input: z.output<typeof credentialsExpiringInput>,
  today: string = lagosToday(),
): Promise<ExpiringCertificatesAnswer> {
  const empty = (note: string): ExpiringCertificatesAnswer => ({
    today,
    window: input.window ?? "this month",
    type: input.type ?? null,
    totals: { expired: 0, expiring: 0, later: 0 },
    byType: [],
    bySite: [],
    people: [],
    more: 0,
    waitingForCheck: 0,
    note,
  });
  const selected = await selectExpiring(supabase, organisationId, today, input);
  if (typeof selected === "string") return empty(selected);
  const { rows } = selected;
  const waiting = await loadWaitingCertificates(supabase, organisationId, selected.typeId);

  const bucket = (r: ExpiringRow) =>
    r.state === "expired" ? "expired" : r.state === "expiring" ? "expiring" : "later";
  const totals = { expired: 0, expiring: 0, later: 0 };
  const types = new Map<string, { expired: number; expiring: number; later: number }>();
  const sites = new Map<string, number>();
  for (const r of rows) {
    const b = bucket(r);
    totals[b] += 1;
    const t = types.get(r.typeName) ?? { expired: 0, expiring: 0, later: 0 };
    t[b] += 1;
    types.set(r.typeName, t);
    for (const site of r.sites.length > 0 ? r.sites : ["Not mapped to a site"]) {
      sites.set(site, (sites.get(site) ?? 0) + 1);
    }
  }
  const listed = rows.slice(0, MAX_LISTED_CERTIFICATES);
  return {
    today,
    window: selected.label,
    type: selected.type,
    totals,
    byType: [...types.entries()]
      .map(([type, c]) => ({ type, ...c }))
      .sort((a, b) => b.expired + b.expiring - (a.expired + a.expiring)),
    bySite: [...sites.entries()]
      .map(([site, count]) => ({ site, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 15),
    people: listed.map((r) => ({
      name: r.workerName,
      staffId: r.staffId,
      certificate: r.typeName,
      expiresOn: r.expiresOn!,
      state: r.state === "expired" ? "expired" : r.state === "expiring" ? "expiring" : "valid",
      lastReminded: r.lastRemindedAt ? r.lastRemindedAt.slice(0, 10) : null,
    })),
    more: Math.max(0, rows.length - listed.length),
    waitingForCheck: waiting.total,
    ...(rows.length === 0 ? { note: "No certificate on file expires in that window." } : {}),
  };
}
