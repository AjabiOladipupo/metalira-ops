import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { z } from "zod";

import { personHref } from "@/lib/person-tabs";
import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { formatDate, lagosToday } from "@/lib/dates";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { DataRequestEmail, dataRequestSubject } from "@/server/email/templates/data-request";
import { recipientsSeeingArea } from "@/server/identity/area-members";
import { MutationError } from "@/server/identity/mutate";
import { pickProbationRecipients } from "@/server/people/probation-recipients";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

/**
 * A worker's request for a copy of their data (slice 9.2, NDPA), from the worker app's Me page.
 * One open request at a time, at most 3 in 30 days (the database: MLDR1, MLDR2). The next export
 * HR, an owner or a super admin builds for them answers it. HR (else the owners and super
 * admins), never the worker themself, is emailed once per request inside the shared caps.
 */

export interface MyDataRequest {
  id: string;
  status: "open" | "fulfilled";
  requestedAt: string;
  fulfilledAt: string | null;
}

/** The worker's own latest request, read as them (RLS: their own rows only). */
export async function loadMyDataRequest(
  supabase: SupabaseClient<Database>,
  workerId: string,
): Promise<MyDataRequest | null> {
  const { data, error } = await supabase
    .from("worker_data_requests")
    .select("id, status, requested_at, fulfilled_at")
    .eq("worker_id", workerId)
    .order("requested_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error || !data) return null;
  return {
    id: data.id,
    status: data.status === "fulfilled" ? "fulfilled" : "open",
    requestedAt: data.requested_at,
    fulfilledAt: data.fulfilled_at,
  };
}

/** Raises the request as the worker. Throws MutationError("invalid") with the database's words. */
export async function requestMyDataCopy(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<string> {
  const { data, error } = await supabase.rpc("request_my_data_copy", {
    p_organisation_id: organisationId,
  });
  if (error || !data) {
    if (error?.code === "MLDR1" || error?.code === "MLDR2") {
      throw new MutationError("invalid", error.message);
    }
    if (error?.code === "MLCN1" || error?.code === "MLCN2" || error?.code === "MLDX0") {
      throw new MutationError("forbidden", error.message);
    }
    throw new MutationError("failed", "That wasn't sent.", {}, { cause: error });
  }
  return data;
}

export interface OpenDataRequest {
  id: string;
  workerId: string;
  name: string;
  staffId: string;
  requestedAt: string;
}

/** Open requests in the company, oldest first (owner, super admin and HR; RLS decides). */
export async function loadOpenDataRequests(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<OpenDataRequest[]> {
  const { data, error } = await supabase
    .from("worker_data_requests")
    .select("id, worker_id, requested_at, workers(first_name, last_name, staff_id)")
    .eq("organisation_id", organisationId)
    .eq("status", "open")
    .order("requested_at", { ascending: true })
    .limit(100);
  if (error) return [];
  return (data ?? []).map((r) => {
    const w = (Array.isArray(r.workers) ? r.workers[0] : r.workers) as
      { first_name: string; last_name: string; staff_id: string } | null | undefined;
    return {
      id: r.id,
      workerId: r.worker_id,
      name: w ? `${w.first_name} ${w.last_name}`.trim() : "Employee",
      staffId: w?.staff_id ?? "",
      requestedAt: r.requested_at,
    };
  });
}

export interface WorkerDataRequestView {
  open: { id: string; requestedAt: string } | null;
  exports: { id: string; builtAt: string; builtBy: string; answeredRequest: boolean }[];
}

/** One worker's open request and the exports made for them, newest first (employee page). */
export async function loadWorkerDataRequests(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  workerId: string,
): Promise<WorkerDataRequestView> {
  const [requests, exports] = await Promise.all([
    supabase
      .from("worker_data_requests")
      .select("id, requested_at")
      .eq("organisation_id", organisationId)
      .eq("worker_id", workerId)
      .eq("status", "open")
      .maybeSingle(),
    supabase
      .from("data_exports")
      .select("id, built_at, built_by, request_id")
      .eq("organisation_id", organisationId)
      .eq("kind", "worker")
      .eq("worker_id", workerId)
      .order("built_at", { ascending: false })
      .limit(10),
  ]);
  const rows = exports.data ?? [];
  const ids = [...new Set(rows.map((e) => e.built_by))];
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const { data: profiles } = await supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", ids);
    for (const p of profiles ?? []) if (p.full_name) names.set(p.user_id, p.full_name);
  }
  return {
    open: requests.data ? { id: requests.data.id, requestedAt: requests.data.requested_at } : null,
    exports: rows.map((e) => ({
      id: e.id,
      builtAt: e.built_at,
      builtBy: names.get(e.built_by) ?? "A manager",
      answeredRequest: e.request_id !== null,
    })),
  };
}

/** Emails HR (else owners and super admins) about one new request. Logs error names only. */
export async function emailDataRequest(requestId: string): Promise<number> {
  try {
    z.uuid().parse(requestId);
    const admin = createAdminSupabase({ channel: "system" });
    const { data: request, error } = await admin
      .from("worker_data_requests")
      .select(
        "id, organisation_id, worker_id, requested_at, workers(first_name, last_name, staff_id)",
      )
      .eq("id", requestId)
      .maybeSingle();
    if (error || !request) return 0;
    const { data: members, error: membersError } = await admin
      .from("memberships")
      .select("user_id, packs, worker_id")
      .eq("organisation_id", request.organisation_id)
      .overlaps("packs", ["owner", "super_admin", "hr"]);
    if (membersError) throw new Error(`Could not read managers (${membersError.code})`);
    const list = (members ?? []).map((m) => ({
      userId: m.user_id,
      packs: (m.packs ?? []) as readonly string[],
      workerId: m.worker_id,
    }));
    const seeing = new Set(
      await recipientsSeeingArea(
        admin,
        request.organisation_id,
        "people",
        list.map((m) => m.userId),
      ),
    );
    const users = pickProbationRecipients(
      list.filter((m) => seeing.has(m.userId)),
      request.worker_id,
    );
    const addresses: string[] = [];
    for (const userId of users) {
      const { data: user } = await admin.auth.admin.getUserById(userId);
      const to = user.user?.email;
      if (to && user.user?.email_confirmed_at && z.email().safeParse(to).success) {
        if (!addresses.some((a) => a.toLowerCase() === to.toLowerCase())) addresses.push(to);
      }
    }
    if (addresses.length === 0) return 0;
    const claim = await admin.rpc("claim_manager_email", {
      p_organisation_id: request.organisation_id,
      p_kind: "data_request",
      p_ref_id: request.id,
      p_recipients: addresses.length,
      p_org_cap: INBOX_EMAIL_CAPS.perCompany,
      p_global_cap: INBOX_EMAIL_CAPS.overall,
    });
    if (claim.error) throw new Error(`Could not check the email caps (${claim.error.code})`);
    if (!claim.data) return 0;
    const { data: org } = await admin
      .from("organisations")
      .select("name")
      .eq("id", request.organisation_id)
      .maybeSingle();
    const w = (Array.isArray(request.workers) ? request.workers[0] : request.workers) as
      { first_name: string; last_name: string; staff_id: string } | null | undefined;
    const name =
      emailDisplayName(w ? `${w.first_name} ${w.last_name}`.trim() : null) ?? "An employee";
    const employee = w?.staff_id ? `${name} (${w.staff_id})` : name;
    const appUrl = emailAppUrl();
    let sent = 0;
    for (const [i, to] of addresses.entries()) {
      try {
        await sendEmail({
          to,
          subject: dataRequestSubject(employee),
          react: createElement(DataRequestEmail, {
            organisationName: emailDisplayName(org?.name ?? null),
            employee,
            askedOn: formatDate(lagosToday(new Date(request.requested_at))),
            employeeUrl: `${appUrl}${personHref(request.worker_id, "data-request")}`,
            appUrl,
          }),
          tags: [{ name: "type", value: "data_request" }],
          idempotencyKey: `data-request/${request.id}/${i}`,
        });
        sent += 1;
      } catch (sendError) {
        console.error(
          "data_export.request_email_failed:",
          sendError instanceof Error ? sendError.name : "unknown",
        );
      }
    }
    return sent;
  } catch (error) {
    console.error(
      "data_export.request_notice_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return 0;
  }
}
