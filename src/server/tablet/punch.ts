import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { CONSENT_NOTICES } from "@/lib/messages/consent";
import { codeFromSqlState } from "@/lib/punches/codes";
import type { TabletAnswer, TabletReason } from "@/lib/tablet/shared";
import { loginBlockedById } from "@/server/identity/login-blocked";
import { pinSchema } from "@/server/identity/pin";
import { checkWorkerPin, ipKey, type WorkerSignInStore } from "@/server/identity/worker-sign-in";
import { runUploadSelfie } from "@/server/workforce/punches";
import type { Database } from "@/types/db";

import { openEnvelope } from "./keys";

/**
 * One clock-in or clock-out from a shared tablet (slice 3.4). The tablet has proved it is a registered
 * tablet; the worker proves who they are with their staff ID and PIN, counted and locked exactly as in
 * the worker app. The punch is then made by the worker app's own function (public.record_tablet_punch
 * calls private.record_punch). No session is ever opened for the worker.
 */

type Admin = SupabaseClient<Database>;

export interface TabletDevice {
  deviceId: string;
  secretHash: string;
  organisationId: string;
  companyCode: string;
}

const envelopeSchema = z.object({
  e: z.string().max(128),
  n: z.string().max(32),
  c: z.string().max(2000),
});

const sealedSchema = z.object({
  s: z.string().trim().min(1).max(64),
  p: pinSchema,
  i: z.uuid(),
  k: z.enum(["clock_in", "clock_out"]),
  t: z.number().int(),
});

const epochMs = z.coerce
  .number()
  .int()
  .min(Date.UTC(2020, 0, 1))
  .max(Date.UTC(2100, 0, 1));

const optionalNumber = (min: number, max: number) =>
  z.preprocess(
    (v) => (v === "" || v === undefined ? null : v),
    z.coerce.number().min(min).max(max).nullable(),
  );

export const tabletPunchSchema = z.object({
  client_event_id: z.uuid(),
  kind: z.enum(["clock_in", "clock_out"]),
  device_time: epochMs,
  sent_device_time: epochMs,
  elapsed_ms: z.preprocess(
    (v) => (v === "" || v === undefined ? null : v),
    z.coerce.number().int().min(-1e12).max(1e12).nullable(),
  ),
  latitude: optionalNumber(-90, 90),
  longitude: optionalNumber(-180, 180),
  accuracy_m: optionalNumber(0, 1_000_000),
  location_notice: z.string().max(16),
  selfie_notice: z.string().max(16),
  envelope: z
    .string()
    .max(3000)
    .transform((s, ctx) => {
      try {
        return envelopeSchema.parse(JSON.parse(s));
      } catch {
        ctx.addIssue({ code: "custom", message: "envelope" });
        return z.NEVER;
      }
    }),
});

const refused = (reason: TabletReason): TabletAnswer => ({ result: "refused", reason });
const later = (reason: TabletReason): TabletAnswer => ({ result: "later", reason });

export async function runTabletPunch(
  admin: Admin,
  device: TabletDevice,
  fields: Record<string, unknown>,
  photo: Blob | null,
  store: WorkerSignInStore,
  onThrottled: (organisationId: string) => void = () => {},
): Promise<TabletAnswer> {
  const parsed = tabletPunchSchema.safeParse(fields);
  if (!parsed.success) return refused("refused");
  const data = parsed.data;

  // A resend of a punch already made needs no PIN again: only its photo may still be wanted.
  const seen = await admin
    .rpc("tablet_punch_seen", {
      p_device_id: device.deviceId,
      p_secret_hash: device.secretHash,
      p_client_event_id: data.client_event_id,
    })
    .maybeSingle();
  if (seen.error) return serverProblem(seen.error.code);
  if (seen.data) {
    if (seen.data.selfie_wanted && photo) {
      await upload(
        admin,
        device,
        seen.data.worker_id,
        seen.data.auth_user_id,
        seen.data.punch_id,
        photo,
      );
    }
    return { result: "recorded", recordedAt: seen.data.recorded_at };
  }

  const opened = openEnvelope(device.deviceId, data.envelope);
  let sealed: z.output<typeof sealedSchema>;
  try {
    sealed = sealedSchema.parse(JSON.parse(opened ?? ""));
  } catch {
    return refused("refused");
  }
  if (
    sealed.i !== data.client_event_id ||
    sealed.k !== data.kind ||
    sealed.t !== data.device_time
  ) {
    return refused("refused");
  }

  // The worker app's own PIN check. The tablet stands in for the network address, so each tablet
  // has its own limit on tries and wrong PINs, beside each person's lock and the company's cap.
  let checked = false;
  let locked = false;
  const counting: WorkerSignInStore = {
    async begin(companyCode, staffId, key) {
      const begun = await store.begin(companyCode, staffId, key);
      checked = begun.outcome === "proceed";
      locked = begun.outcome === "locked";
      return begun;
    },
    finish: store.finish.bind(store),
  };
  const result = await checkWorkerPin(
    counting,
    { companyCode: device.companyCode, staffId: sealed.s, pin: sealed.p },
    ipKey(`tablet:${device.deviceId}`),
  );
  if (result.alertOrganisationId) onThrottled(result.alertOrganisationId);

  const log = async (reason: TabletReason) => {
    const { error } = await admin.rpc("tablet_log_refusal", {
      p_device_id: device.deviceId,
      p_secret_hash: device.secretHash,
      p_client_event_id: data.client_event_id,
      p_staff_id: sealed.s,
      p_reason: reason,
      p_device_time: new Date(data.device_time).toISOString(),
      p_sent_device_time: new Date(data.sent_device_time).toISOString(),
      p_elapsed_ms: data.elapsed_ms as number,
    });
    if (error) console.error("tablet.refusal_not_logged:", error.code ?? "unknown");
    return refused(reason);
  };

  if (result.status === "held") return log("held");
  // Locked before the PIN was looked at: refused, never kept to be tried after the lock.
  if (result.status === "locked" && locked) return log("locked");
  if (result.status !== "signed_in") {
    // A PIN that was checked and was wrong is never tried again. One that wasn't checked waits.
    return checked ? log("wrong_pin") : later("too_many");
  }
  if (result.organisationId !== device.organisationId) return log("wrong_pin");
  if (await loginBlockedById(result.authUserId)) return log("refused");

  const { data: row, error } = await admin.rpc("record_tablet_punch", {
    p_device_id: device.deviceId,
    p_secret_hash: device.secretHash,
    p_worker_id: result.workerId,
    p_auth_user_id: result.authUserId,
    p_location_notice: data.location_notice,
    p_selfie_notice: data.selfie_notice,
    p_client_event_id: data.client_event_id,
    p_kind: data.kind === "clock_in" ? "in" : "out",
    p_device_time: new Date(data.device_time).toISOString(),
    p_sent_device_time: new Date(data.sent_device_time).toISOString(),
    p_elapsed_ms: data.elapsed_ms as number,
    p_latitude: data.latitude as number,
    p_longitude: data.longitude as number,
    p_accuracy_m: data.accuracy_m as number,
    p_has_selfie: data.kind === "clock_in" && photo !== null,
  });
  if (error) {
    if (error.code === "MLKI1") return { result: "off" };
    if (error.code === "MLKI4") return log("not_here");
    // A notice version the database doesn't know: a page from before the notice changed.
    if (error.code === "MLCN3") return log("refused");
    const code = codeFromSqlState(error.code);
    if (code === "rate_limited") return later("too_many");
    if (code === "failed") return serverProblem(error.code);
    if (code === "bad_site") return log("not_here");
    if (code === "left") return log("left");
    if (code === "attendance_off") return log("attendance_off");
    if (code === "shifts_off") return later("paused");
    return log("refused");
  }
  const recorded = z
    .object({ id: z.uuid(), recorded_at: z.string(), selfie_wanted: z.boolean() })
    .safeParse(row);
  if (!recorded.success) return serverProblem("answer");
  if (recorded.data.selfie_wanted && photo) {
    await upload(admin, device, result.workerId, result.authUserId, recorded.data.id, photo);
  }
  return { result: "recorded", recordedAt: recorded.data.recorded_at };
}

/** Thrown so the route answers 500 and the tablet keeps the punch and tries again. */
function serverProblem(code: string | undefined): never {
  throw new Error(`Tablet punch failed (${code ?? "unknown"})`);
}

/**
 * The photo, through the worker app's own upload (type from the bytes, size, the punch's own path).
 * A photo that could not be stored for a passing reason throws, so the tablet sends it again; one the
 * server will never take is dropped, as on the phone.
 */
async function upload(
  admin: Admin,
  device: TabletDevice,
  workerId: string,
  userId: string,
  punchId: string,
  photo: Blob,
): Promise<void> {
  const answer = await runUploadSelfie(
    { supabase: admin, organisationId: device.organisationId, workerId, userId },
    { owner: { organisationId: device.organisationId, workerId }, punchId },
    photo,
  );
  if (!answer.ok && (answer.code === "photo_failed" || answer.code === "rate_limited")) {
    serverProblem("photo");
  }
}

/** The notice versions a tablet shows today. */
export function currentNoticeVersions() {
  return { location: CONSENT_NOTICES.location.version, selfie: CONSENT_NOTICES.selfie.version };
}
