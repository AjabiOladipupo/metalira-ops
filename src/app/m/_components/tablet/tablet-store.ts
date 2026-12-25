import { deleteQueueDb, queueDb, type QueueDb } from "@/lib/offline/db";
import type { QueueSender, SendResult } from "@/lib/offline/types";
import {
  TABLET_HEADER,
  type TabletAnswer,
  type TabletInfo,
  type TabletPayload,
  type TabletKind,
} from "@/lib/tablet/shared";

/**
 * What the tablet keeps (slice 3.4): who it is (no secret: that is an HttpOnly cookie) and the queue of
 * punches waiting for the network. Both are removed when the tablet is switched off.
 */

const INFO_KEY = "metalira.tablet";

export function readTabletInfo(): TabletInfo | null {
  try {
    const value = JSON.parse(localStorage.getItem(INFO_KEY) ?? "null") as TabletInfo | null;
    return value && typeof value.deviceId === "string" && typeof value.publicKey === "string"
      ? value
      : null;
  } catch {
    return null;
  }
}

export function saveTabletInfo(info: TabletInfo): void {
  localStorage.setItem(INFO_KEY, JSON.stringify(info));
}

/** The tablet's queue: the punch queue of the worker app, owned by the tablet itself. */
export function tabletQueue(info: TabletInfo): QueueDb {
  return queueDb({ organisationId: info.organisationId, workerId: info.deviceId });
}

export async function forgetTablet(info: TabletInfo | null): Promise<void> {
  if (info) {
    await deleteQueueDb({ organisationId: info.organisationId, workerId: info.deviceId }).catch(
      () => {},
    );
  }
  try {
    localStorage.removeItem(INFO_KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

export async function tabletFetch(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`/api/tablet/${path}`, {
    ...init,
    headers: { ...init.headers, [TABLET_HEADER]: "1" },
    cache: "no-store",
    credentials: "same-origin",
    signal: AbortSignal.timeout(20_000),
  });
}

/** Sends one queued punch. `onAnswer` tells the screen, if the worker is still there. */
export function tabletSender(
  onAnswer: (eventId: string, answer: TabletAnswer) => void,
): QueueSender {
  return {
    groupOf: (item) => (item.kind === "tablet_punch" ? (item.payload as TabletPayload).who : null),
    async send(item, timing): Promise<SendResult> {
      if (item.kind !== "tablet_punch") return { ok: false, retryable: false, error: "invalid" };
      const payload = item.payload as TabletPayload & { kind: TabletKind };
      const form = new FormData();
      const fields: Record<string, string> = {
        client_event_id: item.client_event_id,
        kind: payload.kind,
        device_time: String(item.device_time),
        sent_device_time: String(timing.sent_device_time),
        elapsed_ms: timing.elapsed_since_event_ms?.toString() ?? "",
        latitude: payload.latitude?.toString() ?? "",
        longitude: payload.longitude?.toString() ?? "",
        accuracy_m: payload.accuracy_m?.toString() ?? "",
        location_notice: payload.location_notice,
        selfie_notice: payload.selfie_notice,
        envelope: JSON.stringify(payload.envelope),
      };
      for (const [key, value] of Object.entries(fields)) form.set(key, value);
      if (item.photo) form.set("photo", item.photo, "photo");
      const response = await tabletFetch("punch", { method: "POST", body: form });
      // The server failed on this one: the others still go. Anything else stops the run.
      const own = { ok: false, retryable: true, error: "server_error", skip: true } as const;
      if (response.status === 500) return own;
      if (response.status === 400 || response.status === 413) {
        return { ok: false, retryable: false, error: "invalid" };
      }
      if (!response.ok) return { ok: false, retryable: true, error: "server_error" };
      const answer = (await response.json().catch(() => null)) as TabletAnswer | null;
      if (!answer) return own;
      onAnswer(item.client_event_id, answer);
      if (answer.result === "recorded") return { ok: true };
      if (answer.result === "refused") return { ok: false, retryable: false, error: "rejected" };
      // Switched off or not recognised: stop here, and leave the punch where it is.
      if (answer.result === "off" || answer.result === "unknown") {
        return { ok: false, wrongSession: true };
      }
      return {
        ok: false,
        retryable: true,
        error: "rate_limited",
        ...(answer.reason === "too_many" ? { skip: true as const } : {}),
      };
    },
  };
}
