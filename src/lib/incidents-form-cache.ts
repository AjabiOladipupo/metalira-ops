import type { QueueOwner } from "@/lib/offline/types";

/**
 * The incident form's choices kept on the phone (slice L2.17): the site and kind names the
 * signed-in worker last saw, and whether they agreed to the photo notice, so a report can be
 * written with no network. Never the report itself: that lives only in the offline queue.
 *
 * Signing out of the worker app clears every worker's choices on the phone (security review L7):
 * the next person on a shared phone must not see where the last one works. Browser only; every
 * storage call is guarded (private mode, blocked storage).
 */

const PREFIX = "metalira.incidentForm.";

export interface IncidentFormChoice {
  id: string;
  name: string;
}

export interface IncidentFormChoices {
  sites: IncidentFormChoice[];
  kinds: IncidentFormChoice[];
  photoConsent?: boolean;
  /** The company's name, for the photo notice offline. */
  companyName?: string;
}

export const incidentFormKey = (owner: QueueOwner) =>
  `${PREFIX}${owner.organisationId.toLowerCase()}.${owner.workerId.toLowerCase()}`;

function isChoices(value: unknown): value is IncidentFormChoices {
  if (!value || typeof value !== "object") return false;
  const v = value as {
    sites?: unknown;
    kinds?: unknown;
    photoConsent?: unknown;
    companyName?: unknown;
  };
  if (v.photoConsent !== undefined && typeof v.photoConsent !== "boolean") return false;
  if (v.companyName !== undefined && typeof v.companyName !== "string") return false;
  const list = (x: unknown) =>
    Array.isArray(x) &&
    x.every(
      (c) =>
        c &&
        typeof c === "object" &&
        typeof (c as IncidentFormChoice).id === "string" &&
        typeof (c as IncidentFormChoice).name === "string",
    );
  return list(v.sites) && list(v.kinds);
}

export function readIncidentFormChoices(owner: QueueOwner): IncidentFormChoices | null {
  try {
    const raw = localStorage.getItem(incidentFormKey(owner));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    return isChoices(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeIncidentFormChoices(owner: QueueOwner, choices: IncidentFormChoices): void {
  try {
    localStorage.setItem(incidentFormKey(owner), JSON.stringify(choices));
  } catch {
    // Storage blocked: an offline report then needs the network first.
  }
}

/** Removes every worker's cached incident choices from the phone (at sign-out). */
export function clearIncidentFormChoices(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Storage blocked: nothing was cached either.
  }
}
