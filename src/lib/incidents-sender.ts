import {
  incidentSendOutcome,
  isIncidentQueueKind,
  MAX_INCIDENT_PHOTOS,
  type IncidentErrorCode,
  type IncidentPhotoResult,
  type ReportIncidentResult,
} from "@/lib/incidents";
import type {
  AnyQueueItem,
  QueueOwner,
  QueueSender,
  SendResult,
  SendTiming,
} from "@/lib/offline/types";

/**
 * The offline queue's sender for incident reports (slice L2.17), the same contract as the punch
 * sender (src/lib/punches/sender.ts): record the report first, then its photos one by one. The
 * queue's owner goes with every call, so the server records it only for that worker; anything
 * else comes back `wrongSession` and stays queued for its owner. A resend finds the report by its
 * client_event_id and each photo by its position, so nothing is saved twice.
 *
 * Only fixed codes come back. The actions are injected so the mapping is tested without a
 * server.
 */
export interface IncidentActions {
  reportIncident(input: unknown): Promise<ReportIncidentResult>;
  uploadIncidentPhoto(form: FormData): Promise<IncidentPhotoResult>;
}

/**
 * Why the server refused a report sent from this page, by client_event_id, so the done screen can
 * say why. In memory only (the queue keeps only its own fixed codes); a fixed code, never text.
 */
const refusals = new Map<string, IncidentErrorCode>();
const listeners = new Set<() => void>();

export function incidentRefusal(clientEventId: string): IncidentErrorCode | null {
  return refusals.get(clientEventId) ?? null;
}

export function subscribeIncidentRefusals(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function rememberRefusal(clientEventId: string, code: IncidentErrorCode): void {
  refusals.set(clientEventId, code);
  if (refusals.size > 20) {
    const oldest = refusals.keys().next().value;
    if (oldest !== undefined) refusals.delete(oldest);
  }
  for (const listener of listeners) listener();
}

const RETRY_PHOTO = new Set(["failed", "photo_failed", "signed_out", "wrong_session"]);

export function createIncidentSender(
  actions: IncidentActions,
  /** Sends every other kind (punches, crew punches, the test ping), or null. */
  other: QueueSender | null = null,
): QueueSender {
  return {
    async send(item: AnyQueueItem, timing: SendTiming, owner: QueueOwner): Promise<SendResult> {
      if (!isIncidentQueueKind(item.kind)) {
        if (other) return other.send(item, timing, owner);
        return { ok: false, retryable: false, error: "invalid" };
      }
      const report = item as Extract<AnyQueueItem, { kind: "incident_report" }>;
      const ids = { organisationId: report.organisation_id, workerId: report.worker_id };
      const saved = await actions.reportIncident({
        owner: ids,
        client_event_id: report.client_event_id,
        payload: report.payload,
      });
      if (!saved.ok) rememberRefusal(report.client_event_id, saved.code);
      const uploads: IncidentPhotoResult[] = [];
      if (saved.ok) {
        const photos = (report.photos ?? []).slice(0, MAX_INCIDENT_PHOTOS);
        for (const [i, photo] of photos.entries()) {
          const form = new FormData();
          form.set("owner_org", ids.organisationId);
          form.set("owner_worker", ids.workerId);
          form.set("incident_id", saved.incidentId);
          form.set("position", String(i + 1));
          form.set("photo", photo, "photo");
          const result = await actions.uploadIncidentPhoto(form);
          uploads.push(result);
          // Stop at a failure worth retrying: the resend picks up from here.
          if (!result.ok && RETRY_PHOTO.has(result.code)) break;
        }
      }
      return incidentSendOutcome(saved, uploads);
    },
  };
}
