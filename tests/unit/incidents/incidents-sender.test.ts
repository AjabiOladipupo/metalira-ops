/**
 * Slice L2.17: the offline queue's sender for incident reports (src/lib/incidents-sender.ts):
 * the queue's owner on every call, the report before its photos, positions 1 to 4, a stop at a
 * photo worth retrying, other kinds handed on, and the in-memory refusal for the done screen.
 */
import { describe, expect, it, vi } from "vitest";

import type { IncidentPhotoResult, ReportIncidentResult } from "@/lib/incidents";
import { createIncidentSender, incidentRefusal } from "@/lib/incidents-sender";
import type { AnyQueueItem, QueueSender } from "@/lib/offline/types";

const ORG = "11111111-1111-4111-8111-111111111111";
const WORKER = "22222222-2222-4222-8222-222222222222";
const EVENT = "33333333-3333-4333-8333-333333333333";
const INCIDENT = "44444444-4444-4444-8444-444444444444";
const owner = { organisationId: ORG, workerId: WORKER };
const timing = { sent_device_time: 1_800_000_000_000, elapsed_since_event_ms: 5000 };

function report(photos: Blob[] = [], id = EVENT): AnyQueueItem {
  return {
    client_event_id: id,
    organisation_id: ORG,
    worker_id: WORKER,
    kind: "incident_report",
    payload: {
      site_id: "55555555-5555-4555-8555-555555555555",
      occurred_at: 1_800_000_000_000 - 60_000,
      kind_id: "66666666-6666-4666-8666-666666666666",
      severity: "medium",
      title: "Side gate forced",
      description: "Chain cut.",
    },
    device_time: 1_800_000_000_000 - 5000,
    device_elapsed: { monotonic_ms: 1, time_origin_ms: 1, wall_ms: 1 },
    ...(photos.length ? { photos } : {}),
    attempts: 0,
    last_error: null,
    status: "queued",
    created_at: 1,
    next_attempt_at: 1,
    failed_at: null,
  } as AnyQueueItem;
}

const photo = () => new Blob(["x"], { type: "image/webp" });
const saved: ReportIncidentResult = { ok: true, incidentId: INCIDENT, duplicate: false };

describe("incident sender", () => {
  it("sends the report with the queue's owner, then each photo by position", async () => {
    const reportIncident = vi.fn().mockResolvedValue(saved);
    const uploadIncidentPhoto = vi.fn().mockResolvedValue({ ok: true });
    const sender = createIncidentSender({ reportIncident, uploadIncidentPhoto });

    expect(await sender.send(report([photo(), photo()]), timing, owner)).toEqual({ ok: true });
    expect(reportIncident).toHaveBeenCalledWith({
      owner,
      client_event_id: EVENT,
      payload: expect.objectContaining({ title: "Side gate forced" }),
    });
    expect(uploadIncidentPhoto).toHaveBeenCalledTimes(2);
    const forms = uploadIncidentPhoto.mock.calls.map(([f]) => f as FormData);
    expect(forms.map((f) => f.get("position"))).toEqual(["1", "2"]);
    for (const f of forms) {
      expect(f.get("owner_org")).toBe(ORG);
      expect(f.get("owner_worker")).toBe(WORKER);
      expect(f.get("incident_id")).toBe(INCIDENT);
      expect(f.get("photo")).toBeInstanceOf(Blob);
    }
  });

  it("sends no photo when the report was refused, and remembers why for the page", async () => {
    const reportIncident = vi.fn().mockResolvedValue({ ok: false, code: "bad_site" });
    const uploadIncidentPhoto = vi.fn();
    const sender = createIncidentSender({ reportIncident, uploadIncidentPhoto });
    const id = "77777777-7777-4777-8777-777777777777";
    expect(await sender.send(report([photo()], id), timing, owner)).toEqual({
      ok: false,
      retryable: false,
      error: "rejected",
    });
    expect(uploadIncidentPhoto).not.toHaveBeenCalled();
    expect(incidentRefusal(id)).toBe("bad_site");
  });

  it("stops at a photo worth retrying; the resend starts again and nothing is saved twice", async () => {
    const reportIncident = vi
      .fn()
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce({ ...saved, duplicate: true });
    const results: IncidentPhotoResult[] = [
      { ok: true },
      { ok: false, code: "photo_failed" },
      { ok: true },
      { ok: true },
      { ok: true },
    ];
    const uploadIncidentPhoto = vi.fn(async () => results.shift()!);
    const sender = createIncidentSender({ reportIncident, uploadIncidentPhoto });
    const item = report([photo(), photo(), photo()]);

    expect(await sender.send(item, timing, owner)).toEqual({
      ok: false,
      retryable: true,
      error: "server_error",
    });
    expect(uploadIncidentPhoto).toHaveBeenCalledTimes(2);

    expect(await sender.send(item, timing, owner)).toEqual({ ok: true });
    // The same client_event_id both times: the server finds the report it saved.
    expect(reportIncident.mock.calls.map(([i]) => (i as { client_event_id: string }).client_event_id)).toEqual(
      [EVENT, EVENT],
    );
  });

  it("keeps the report and drops photos refused for the photo notice, without retrying", async () => {
    const reportIncident = vi.fn().mockResolvedValue(saved);
    const uploadIncidentPhoto = vi.fn().mockResolvedValue({ ok: false, code: "photo_consent" });
    const sender = createIncidentSender({ reportIncident, uploadIncidentPhoto });
    expect(await sender.send(report([photo(), photo()]), timing, owner)).toEqual({ ok: true });
    expect(uploadIncidentPhoto).toHaveBeenCalledTimes(2);
  });

  it("never sends more than 4 photos", async () => {
    const reportIncident = vi.fn().mockResolvedValue(saved);
    const uploadIncidentPhoto = vi.fn().mockResolvedValue({ ok: true });
    const sender = createIncidentSender({ reportIncident, uploadIncidentPhoto });
    await sender.send(report([photo(), photo(), photo(), photo(), photo()]), timing, owner);
    expect(uploadIncidentPhoto).toHaveBeenCalledTimes(4);
  });

  it("hands every other kind to the next sender", async () => {
    const other: QueueSender = { send: vi.fn().mockResolvedValue({ ok: true }) };
    const reportIncident = vi.fn();
    const sender = createIncidentSender({ reportIncident, uploadIncidentPhoto: vi.fn() }, other);
    const punch = { ...report(), kind: "clock_in" } as AnyQueueItem;
    expect(await sender.send(punch, timing, owner)).toEqual({ ok: true });
    expect(other.send).toHaveBeenCalledWith(punch, timing, owner);
    expect(reportIncident).not.toHaveBeenCalled();
  });

  it("refuses an unknown kind with no next sender", async () => {
    const sender = createIncidentSender({ reportIncident: vi.fn(), uploadIncidentPhoto: vi.fn() });
    const punch = { ...report(), kind: "clock_in" } as AnyQueueItem;
    expect(await sender.send(punch, timing, owner)).toEqual({
      ok: false,
      retryable: false,
      error: "invalid",
    });
  });
});
