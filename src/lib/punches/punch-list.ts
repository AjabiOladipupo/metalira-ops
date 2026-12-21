import type { QueueStatus } from "@/lib/offline/types";

/**
 * One line of the Clock screen's punch list (slice 11.3): a punch and where it is.
 * - `saved`: on the phone only (queued, or being sent). It reaches the company when there is network.
 * - `sent`: the company has it. The phone deletes a punch once the server acknowledges it, so
 *   these come from the server's last punch, not from the queue.
 * - `refused`: the server did not accept it (a refusal that no retry changes).
 */
export type PunchState = "saved" | "sent" | "refused";

export interface PunchListRow {
  key: string;
  kind: "in" | "out";
  /** When it happened: the phone's clock for a punch still on the phone, the server's for a sent one. */
  at: number;
  state: PunchState;
}

/** The queue statuses a punch row can have. */
const STATE_OF_STATUS: Record<QueueStatus, PunchState> = {
  queued: "saved",
  sending: "saved",
  failed_permanent: "refused",
};

export const PUNCH_LIST_MAX = 5;

/**
 * The punches to list, newest first: those still on the phone (any status), then the last one the
 * server has. The phone deletes a punch once the server acknowledges it, and the screen refreshes
 * the server's last punch then, so a punch is listed once.
 */
export function punchListRows(
  onPhone: readonly { id: string; kind: "in" | "out"; at: number; status: QueueStatus }[],
  server: { kind: "in" | "out"; recordedAt: string } | null,
): PunchListRow[] {
  const rows: PunchListRow[] = onPhone.map((p) => ({
    key: p.id,
    kind: p.kind,
    at: p.at,
    state: STATE_OF_STATUS[p.status],
  }));
  const serverAt = server ? Date.parse(server.recordedAt) : Number.NaN;
  if (server && Number.isFinite(serverAt)) {
    rows.push({
      key: `server:${server.recordedAt}`,
      kind: server.kind,
      at: serverAt,
      state: "sent",
    });
  }
  return rows.sort((a, b) => b.at - a.at).slice(0, PUNCH_LIST_MAX);
}
