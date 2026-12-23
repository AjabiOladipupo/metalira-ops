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
}

export type AlertsReply<T> = { ok: true; data: T } | { ok: false; message: string };
