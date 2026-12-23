import type { AlertApp } from "./alert";

/**
 * Slice 14.5: whose phone this is now, for alerts, where both the pages and the service workers can
 * read it. One entry for each app, in a cache of its own that nothing else fills or clears. It holds
 * a login's id and a random mark, nothing else.
 */
export interface AlertOwner {
  /** The login that turned alerts on here. */
  userId: string;
  /** The mark each of their alerts carries. */
  mark: string;
}

const CACHE = "phone-alerts";
const at = (app: AlertApp) => `/phone-alerts/${app}`;

export async function readAlertOwner(app: AlertApp): Promise<AlertOwner | null> {
  try {
    if (!(await caches.has(CACHE))) return null;
    const kept = await (await caches.open(CACHE)).match(at(app));
    const owner = kept ? ((await kept.json()) as Partial<AlertOwner> | null) : null;
    return typeof owner?.userId === "string" && typeof owner.mark === "string"
      ? { userId: owner.userId, mark: owner.mark }
      : null;
  } catch {
    return null;
  }
}

/** Rejects when the browser can't keep it: alerts then can't be on here. */
export async function keepAlertOwner(app: AlertApp, owner: AlertOwner): Promise<void> {
  await (await caches.open(CACHE)).put(at(app), Response.json(owner));
}

export async function dropAlertOwner(app: AlertApp): Promise<void> {
  try {
    if (await caches.has(CACHE)) await (await caches.open(CACHE)).delete(at(app));
  } catch {
    // No cache in this browser: nothing was kept.
  }
}
