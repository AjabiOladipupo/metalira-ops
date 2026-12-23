/** Slice 14.5: a person's own phone alerts, as the screens and the server pass them. */
export interface AlertsState {
  manager: boolean;
  /** On for the device that asked. */
  here: boolean;
  /** On how many devices in all, in this company. */
  devices: number;
  showNames: boolean;
  /** A manager's hours, "07:00", and the ISO days they begin on. The same time twice is all day. */
  from: string;
  to: string;
  days: number[];
  /** Tells them when their morning brief is ready (slice ML.2). */
  brief: boolean;
  /** They have one at all: the company has it on and they haven't stopped it. */
  hasBrief: boolean;
}

export type AlertsReply<T> = { ok: true; data: T } | { ok: false; message: string };
