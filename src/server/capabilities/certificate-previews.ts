import "server-only";

import { createHash } from "node:crypto";

import { expiryLabel } from "@/lib/certificates/expiry";
import { lagosToday } from "@/lib/dates";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import type { remindCertificatesSchema } from "@/server/people/certificates";

import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * Previews for renewal reminders (slice L2.16): who `credentials.remind` will remind, read as the
 * person under RLS. Names, the certificate's type and its expiry only; never its number or file.
 * The pin is each certificate's status, expiry and last reminder as the card showed them: Confirm
 * refuses if any moved (replaced, removed, renewed or reminded meanwhile).
 */

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

const sha = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(value ?? null), "utf8")
    .digest("hex");

interface ReminderRow {
  id: string;
  status: string;
  expiresOn: string | null;
  workerId: string;
  workerName: string;
  workerActive: boolean;
  typeName: string;
  warnDays: number;
  lastReminded: string | null;
}

async function loadReminderRows(ctx: ReadCtx, ids: readonly string[]): Promise<ReminderRow[]> {
  if (ids.length === 0) return [];
  const [certs, reminders] = await Promise.all([
    ctx.supabase
      .from("worker_certificates")
      .select(
        "id, status, expires_on, worker_id, certificate_types ( name, warn_days ), workers ( first_name, last_name, status )",
      )
      .eq("organisation_id", ctx.organisationId)
      .in("id", [...ids]),
    ctx.supabase
      .from("certificate_reminders")
      .select("certificate_id, created_at")
      .eq("organisation_id", ctx.organisationId)
      .in("certificate_id", [...ids])
      .order("created_at", { ascending: false }),
  ]);
  if (certs.error) throw new Error(`Could not read certificates (${certs.error.code})`);
  const last = new Map<string, string>();
  for (const r of reminders.data ?? []) {
    if (!last.has(r.certificate_id)) last.set(r.certificate_id, r.created_at);
  }
  const byId = new Map(
    (
      (certs.data ?? []) as unknown as {
        id: string;
        status: string;
        expires_on: string | null;
        worker_id: string;
        certificate_types: { name: string; warn_days: number } | null;
        workers: { first_name: string; last_name: string; status: string } | null;
      }[]
    ).map((c) => [c.id, c]),
  );
  // In the order asked, so the card's rows follow the soonest-first order prepare chose.
  return ids.flatMap((id) => {
    const c = byId.get(id);
    if (!c) return [];
    return [
      {
        id: c.id,
        status: c.status,
        expiresOn: c.expires_on,
        workerId: c.worker_id,
        workerName: c.workers ? `${c.workers.first_name} ${c.workers.last_name}`.trim() : "Someone",
        workerActive: c.workers?.status === "active",
        typeName: c.certificate_types?.name ?? "Certificate",
        warnDays: c.certificate_types?.warn_days ?? 30,
        lastReminded: last.get(c.id) ?? null,
      },
    ];
  });
}

/** Each certificate's status, expiry and last reminder as the card showed them. */
export async function remindCertificatesPin(
  ctx: ReadCtx,
  data: { certificateIds: readonly string[] },
): Promise<string> {
  const rows = await loadReminderRows(ctx, data.certificateIds);
  return sha(
    rows.map((r) => [r.id, r.status, r.expiresOn, r.workerId, r.workerActive, r.lastReminded]),
  );
}

export const previewRemindCertificates: PreviewFn<typeof remindCertificatesSchema> = async (ctx) =>
  describeRemind(ctx, ctx.data.certificateIds);

async function describeRemind(ctx: ReadCtx, ids: readonly string[]): Promise<CapabilityPreview> {
  const rows = await loadReminderRows(ctx, ids);
  if (rows.length !== ids.length) {
    throw new MutationError("invalid", "A certificate on this card wasn't found.");
  }
  const today = lagosToday();
  const people = new Set(rows.map((r) => r.workerId)).size;
  return {
    summary: `Reminds ${people} ${people === 1 ? "person" : "people"} to renew ${rows.length} ${
      rows.length === 1 ? "certificate" : "certificates"
    }: one inbox message and an email each, with a fixed text. Anyone reminded in the last 7 days is skipped.`,
    changes: rows.map((r) => ({
      label: r.workerName,
      after: `${r.typeName} · ${expiryLabel(r.expiresOn, r.warnDays, today)}`,
    })),
  };
}
