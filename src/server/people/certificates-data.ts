import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { SIGNED_URL_SECONDS } from "@/lib/contract-documents";
import {
  certificateGaps,
  certificateState,
  gapNote,
  type CertificateState,
  type RequiredType,
} from "@/lib/certificates/expiry";
import { CERTIFICATES_BUCKET, type CertificateSector } from "@/lib/certificates/presets";
import type { Database } from "@/types/db";

/**
 * Reads for certificates and licences (slice L2.16), always with the person's own client, so RLS
 * decides who sees what: editors every worker's, line managers their reportees', a worker their
 * own. Numbers are never decrypted here: lists carry the last four characters only.
 */

type Client = SupabaseClient<Database>;

export interface CertificateTypeView {
  id: string;
  name: string;
  sector: CertificateSector;
  needsNumber: boolean;
  needsFile: boolean;
  warnDays: number;
  status: "active" | "archived";
  roles: { id: string; label: string }[];
}

export async function loadCertificateTypes(
  supabase: Client,
  organisationId: string,
): Promise<CertificateTypeView[]> {
  const [types, reqs] = await Promise.all([
    supabase
      .from("certificate_types")
      .select("id, name, sector, needs_number, needs_file, warn_days, status")
      .eq("organisation_id", organisationId)
      .order("name"),
    supabase
      .from("certificate_role_requirements")
      .select("id, certificate_type_id, role_label")
      .eq("organisation_id", organisationId)
      .order("role_label"),
  ]);
  if (types.error) throw new Error(`Could not read certificate types (${types.error.code})`);
  if (reqs.error) throw new Error(`Could not read requirements (${reqs.error.code})`);
  return (types.data ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    sector: t.sector as CertificateSector,
    needsNumber: t.needs_number,
    needsFile: t.needs_file,
    warnDays: t.warn_days,
    status: t.status as "active" | "archived",
    roles: (reqs.data ?? [])
      .filter((r) => r.certificate_type_id === t.id)
      .map((r) => ({ id: r.id, label: r.role_label })),
  }));
}

export interface CertificateView {
  id: string;
  workerId: string;
  typeId: string;
  typeName: string;
  warnDays: number;
  numberLast4: string | null;
  issuedOn: string | null;
  expiresOn: string | null;
  hasFile: boolean;
  status: "pending" | "active" | "replaced" | "removed" | "rejected";
  source: "manager" | "worker";
  createdAt: string;
  removedReason: string | null;
  /** Why a worker's own upload wasn't accepted. */
  rejectedReason: string | null;
  /** When a pending upload was confirmed or rejected. */
  checkedAt: string | null;
  state: CertificateState;
  daysLeft: number | null;
}

const CERT_COLUMNS =
  "id, worker_id, certificate_type_id, number_last4, issued_on, expires_on, file_id, status, source, created_at, removed_reason, rejected_reason, checked_at, certificate_types ( name, warn_days )";

type CertRow = {
  id: string;
  worker_id: string;
  certificate_type_id: string;
  number_last4: string | null;
  issued_on: string | null;
  expires_on: string | null;
  file_id: string | null;
  status: string;
  source: string;
  created_at: string;
  removed_reason: string | null;
  rejected_reason: string | null;
  checked_at: string | null;
  certificate_types: { name: string; warn_days: number } | null;
};

function toView(r: CertRow, today: string): CertificateView {
  const warnDays = r.certificate_types?.warn_days ?? 30;
  const { state, daysLeft } = certificateState(r.expires_on, warnDays, today);
  return {
    id: r.id,
    workerId: r.worker_id,
    typeId: r.certificate_type_id,
    typeName: r.certificate_types?.name ?? "Certificate",
    warnDays,
    numberLast4: r.number_last4,
    issuedOn: r.issued_on,
    expiresOn: r.expires_on,
    hasFile: r.file_id !== null,
    status: r.status as CertificateView["status"],
    source: r.source as CertificateView["source"],
    createdAt: r.created_at,
    removedReason: r.removed_reason,
    rejectedReason: r.rejected_reason,
    checkedAt: r.checked_at,
    state,
    daysLeft,
  };
}

/**
 * One worker's certificates: the current ones, their own uploads waiting for a check (owner,
 * 4 Dec 2026: these replace nothing until an editor confirms them), then the history (newest
 * first).
 */
export async function loadWorkerCertificates(
  supabase: Client,
  organisationId: string,
  workerId: string,
  today: string,
): Promise<{ current: CertificateView[]; waiting: CertificateView[]; history: CertificateView[] }> {
  const { data, error } = await supabase
    .from("worker_certificates")
    .select(CERT_COLUMNS)
    .eq("organisation_id", organisationId)
    .eq("worker_id", workerId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(`Could not read certificates (${error.code})`);
  const rows = ((data ?? []) as unknown as CertRow[]).map((r) => toView(r, today));
  return {
    current: rows
      .filter((r) => r.status === "active")
      .sort((a, b) => a.typeName.localeCompare(b.typeName)),
    waiting: rows.filter((r) => r.status === "pending"),
    history: rows.filter((r) => r.status !== "active" && r.status !== "pending"),
  };
}

export interface WaitingRow {
  id: string;
  workerId: string;
  workerName: string;
  staffId: string | null;
  typeName: string;
  expiresOn: string | null;
  createdAt: string;
}

/**
 * Workers' own uploads waiting for a check, oldest first, as the person reads them (RLS), for
 * People > Certificates and Lira's count. At most 200 listed; `total` counts them all.
 */
export async function loadWaitingCertificates(
  supabase: Client,
  organisationId: string,
  typeId: string | null = null,
): Promise<{ rows: WaitingRow[]; total: number }> {
  let query = supabase
    .from("worker_certificates")
    .select("id, worker_id, expires_on, created_at, certificate_types ( name )", {
      count: "exact",
    })
    .eq("organisation_id", organisationId)
    .eq("status", "pending")
    .order("created_at")
    .limit(200);
  if (typeId) query = query.eq("certificate_type_id", typeId);
  const { data, error, count } = await query;
  if (error) throw new Error(`Could not read certificates (${error.code})`);
  const raw = (data ?? []) as unknown as {
    id: string;
    worker_id: string;
    expires_on: string | null;
    created_at: string;
    certificate_types: { name: string } | null;
  }[];
  if (raw.length === 0) return { rows: [], total: count ?? 0 };
  const workers = await supabase
    .from("workers")
    .select("id, first_name, last_name, staff_id, status")
    .eq("organisation_id", organisationId)
    .in("id", [...new Set(raw.map((r) => r.worker_id))]);
  if (workers.error) throw new Error(`Could not read people (${workers.error.code})`);
  const byWorker = new Map((workers.data ?? []).map((w) => [w.id, w]));
  const rows = raw.flatMap((r) => {
    const w = byWorker.get(r.worker_id);
    if (!w || w.status === "ended") return [];
    return [
      {
        id: r.id,
        workerId: r.worker_id,
        workerName: `${w.first_name} ${w.last_name}`.trim(),
        staffId: w.staff_id,
        typeName: r.certificate_types?.name ?? "Certificate",
        expiresOn: r.expires_on,
        createdAt: r.created_at,
      },
    ];
  });
  return { rows, total: count ?? rows.length };
}

export interface ExpiringRow extends CertificateView {
  workerName: string;
  staffId: string | null;
  sites: string[];
  lastRemindedAt: string | null;
}

export interface ExpiringFilter {
  /** Last expiry date included. */
  to: string;
  /** Only certificates already expired. */
  expiredOnly?: boolean;
  /** One type, by id. */
  typeId?: string | null;
}

/**
 * Active certificates that expire by `to` (expired ones included), soonest first, for the
 * Certificates list and Lira. With each worker's name, staff ID, the sites they're mapped to
 * today and when they were last reminded (editors only see reminders). At most 500 rows.
 */
export async function loadExpiringCertificates(
  supabase: Client,
  organisationId: string,
  today: string,
  filter: ExpiringFilter,
): Promise<ExpiringRow[]> {
  let query = supabase
    .from("worker_certificates")
    .select(CERT_COLUMNS)
    .eq("organisation_id", organisationId)
    .eq("status", "active")
    .not("expires_on", "is", null)
    .lte("expires_on", filter.expiredOnly ? today : filter.to)
    .order("expires_on")
    .limit(500);
  if (filter.expiredOnly) query = query.lt("expires_on", today);
  if (filter.typeId) query = query.eq("certificate_type_id", filter.typeId);
  const { data, error } = await query;
  if (error) throw new Error(`Could not read certificates (${error.code})`);
  const rows = ((data ?? []) as unknown as CertRow[]).map((r) => toView(r, today));
  if (rows.length === 0) return [];

  const workerIds = [...new Set(rows.map((r) => r.workerId))];
  const certIds = rows.map((r) => r.id);
  const [workers, maps, reminders] = await Promise.all([
    supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id, status")
      .eq("organisation_id", organisationId)
      .in("id", workerIds),
    supabase
      .from("worker_assignments")
      .select("worker_id, effective_from, effective_to, sites ( name )")
      .eq("organisation_id", organisationId)
      .in("worker_id", workerIds)
      .lte("effective_from", today),
    supabase
      .from("certificate_reminders")
      .select("certificate_id, created_at")
      .eq("organisation_id", organisationId)
      .in("certificate_id", certIds)
      .order("created_at", { ascending: false }),
  ]);
  if (workers.error) throw new Error(`Could not read people (${workers.error.code})`);
  const byWorker = new Map((workers.data ?? []).map((w) => [w.id, w]));
  const sitesOf = new Map<string, string[]>();
  for (const m of (maps.data ?? []) as unknown as {
    worker_id: string;
    effective_to: string | null;
    sites: { name: string } | null;
  }[]) {
    if (m.effective_to !== null && m.effective_to < today) continue;
    if (!m.sites?.name) continue;
    const list = sitesOf.get(m.worker_id) ?? [];
    if (!list.includes(m.sites.name)) list.push(m.sites.name);
    sitesOf.set(m.worker_id, list);
  }
  const lastReminded = new Map<string, string>();
  for (const r of reminders.data ?? []) {
    if (!lastReminded.has(r.certificate_id)) lastReminded.set(r.certificate_id, r.created_at);
  }
  return rows.flatMap((r) => {
    const w = byWorker.get(r.workerId);
    if (!w || w.status === "ended") return [];
    return [
      {
        ...r,
        workerName: `${w.first_name} ${w.last_name}`.trim(),
        staffId: w.staff_id,
        sites: sitesOf.get(r.workerId) ?? [],
        lastRemindedAt: lastReminded.get(r.id) ?? null,
      },
    ];
  });
}

/**
 * Roster warnings (L2.16): for each assignment whose post's role needs certificates, the worker's
 * gap on the shift's date ("Guard training certificate expires 12 Jan"). Warn only. Read as the
 * person: a worker whose certificates they can't read (a line manager outside their team) gets no
 * note rather than a false "missing".
 */
export async function loadRosterCertificateNotes(
  supabase: Client,
  organisationId: string,
  today: string,
  assignments: readonly { id: string; postId: string; workerId: string; date: string }[],
): Promise<Record<string, string>> {
  if (assignments.length === 0) return {};
  const postIds = [...new Set(assignments.map((a) => a.postId))];
  const [posts, reqs] = await Promise.all([
    supabase
      .from("posts")
      .select("id, role")
      .eq("organisation_id", organisationId)
      .in("id", postIds),
    supabase
      .from("certificate_role_requirements")
      .select("role_key, certificate_type_id, certificate_types ( name, warn_days, status )")
      .eq("organisation_id", organisationId),
  ]);
  if (posts.error || reqs.error || !reqs.data || reqs.data.length === 0) return {};
  const needs = new Map<string, RequiredType[]>();
  for (const r of reqs.data as unknown as {
    role_key: string;
    certificate_type_id: string;
    certificate_types: { name: string; warn_days: number; status: string } | null;
  }[]) {
    if (!r.certificate_types || r.certificate_types.status !== "active") continue;
    const list = needs.get(r.role_key) ?? [];
    list.push({
      certificateTypeId: r.certificate_type_id,
      name: r.certificate_types.name,
      warnDays: r.certificate_types.warn_days,
    });
    needs.set(r.role_key, list);
  }
  const roleOf = new Map((posts.data ?? []).map((p) => [p.id, p.role.trim().toLowerCase()]));
  const relevant = assignments.filter((a) => needs.has(roleOf.get(a.postId) ?? ""));
  if (relevant.length === 0) return {};
  const workerIds = [...new Set(relevant.map((a) => a.workerId))];

  const [held, visible] = await Promise.all([
    supabase
      .from("worker_certificates")
      .select("worker_id, certificate_type_id, expires_on")
      .eq("organisation_id", organisationId)
      .eq("status", "active")
      .in("worker_id", workerIds),
    // Which of these workers' certificates the person may read at all: RLS on the workers'
    // certificate rows is the same as on certificate_files' readers, so ask the table itself.
    supabase.rpc("certificate_readable_workers", {
      p_organisation_id: organisationId,
      p_worker_ids: workerIds,
    }),
  ]);
  if (held.error || visible.error) return {};
  const readable = new Set((visible.data ?? []) as string[]);
  const heldBy = new Map<string, { certificateTypeId: string; expiresOn: string | null }[]>();
  for (const h of held.data ?? []) {
    const list = heldBy.get(h.worker_id) ?? [];
    list.push({ certificateTypeId: h.certificate_type_id, expiresOn: h.expires_on });
    heldBy.set(h.worker_id, list);
  }
  const notes: Record<string, string> = {};
  for (const a of relevant) {
    if (!readable.has(a.workerId)) continue;
    const required = needs.get(roleOf.get(a.postId) ?? "") ?? [];
    const note = gapNote(certificateGaps(required, heldBy.get(a.workerId) ?? [], a.date), today);
    if (note) notes[a.id] = note;
  }
  return notes;
}

/** A 60-second link to a certificate's file, made as the person (the bucket's policy decides). */
export async function certificateFileLink(
  supabase: Client,
  organisationId: string,
  certificateId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("worker_certificates")
    .select("file_id, certificate_files ( storage_path, file_name )")
    .eq("organisation_id", organisationId)
    .eq("id", certificateId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the certificate (${error.code})`);
  const file = (
    data as unknown as {
      certificate_files: { storage_path: string; file_name: string } | null;
    } | null
  )?.certificate_files;
  if (!file) return null;
  const signed = await supabase.storage
    .from(CERTIFICATES_BUCKET)
    .createSignedUrl(file.storage_path, SIGNED_URL_SECONDS, { download: file.file_name });
  if (signed.error || !signed.data) return null;
  return signed.data.signedUrl;
}
