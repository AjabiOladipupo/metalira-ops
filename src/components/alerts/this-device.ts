import type { AlertApp } from "@/lib/alerts/alert";
import { MANAGER_ALERTS_SCOPE, MANAGER_ALERTS_SW } from "@/lib/alerts/messages";
import { dropAlertOwner, keepAlertOwner, readAlertOwner } from "@/lib/alerts/owner";
import type { AlertsReply, AlertsState } from "@/lib/alerts/types";
import { isIosSafari, isStandalone } from "@/lib/offline/install";

/**
 * Slice 14.5: phone alerts on this phone or computer, in the browser. The worker app uses its own
 * service worker; the manager app registers a small one only once alerts are on, and takes it away
 * when they go off.
 */

export interface AlertsMe {
  organisationId: string;
  userId: string;
}

const APPS: readonly AlertApp[] = ["m", "app"];
const SCOPE: Record<AlertApp, string> = { m: "/m", app: MANAGER_ALERTS_SCOPE };

export const NO_ANSWER = "No connection. Check your network and try again.";

export async function alertsCall<T>(
  app: AlertApp,
  me: AlertsMe,
  op: "state" | "save" | "forget" | "choose",
  input: unknown,
): Promise<AlertsReply<T>> {
  try {
    const response = await fetch(`/${app}/alerts/api/${op}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ as: `${me.organisationId}:${me.userId}`, input }),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await response.json()) as AlertsReply<T> | null;
    return body && "ok" in body ? body : { ok: false, message: NO_ANSWER };
  } catch {
    return { ok: false, message: NO_ANSWER };
  }
}

/** What stands in the way of alerts here, before anyone is asked. */
export type Obstacle = "none" | "home_screen" | "unsupported" | "blocked";

export function obstacle(): Obstacle {
  const ready = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (!ready) {
    // On an iPhone only an app opened from the home screen can have them (iOS 16.4 on).
    const phone = isIosSafari(
      navigator.userAgent.replace(/CriOS|FxiOS|EdgiOS/, ""),
      navigator.maxTouchPoints,
    );
    return phone && !isStandalone() ? "home_screen" : "unsupported";
  }
  return Notification.permission === "denied" ? "blocked" : "none";
}

const registrationOf = async (app: AlertApp) =>
  "serviceWorker" in navigator
    ? await navigator.serviceWorker.getRegistration(SCOPE[app])
    : undefined;

async function subscriptionOf(app: AlertApp): Promise<PushSubscription | null> {
  try {
    return (await (await registrationOf(app))?.pushManager?.getSubscription()) ?? null;
  } catch {
    return null;
  }
}

const encoded = (bytes: ArrayBuffer | null) =>
  bytes === null
    ? ""
    : btoa(String.fromCharCode(...new Uint8Array(bytes)))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");

function decoded(text: string): Uint8Array<ArrayBuffer> {
  const plain = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(plain.length);
  for (let i = 0; i < plain.length; i += 1) bytes[i] = plain.charCodeAt(i);
  return bytes;
}

const madeWith = (subscription: PushSubscription) =>
  encoded(subscription.options.applicationServerKey);

/**
 * This device's address while alerts are on here for this person, with the server's present key.
 * Null when they are off, someone else's, or were made with a key that has been changed since.
 */
export async function alertsHere(
  app: AlertApp,
  userId: string,
  publicKey: string,
): Promise<string | null> {
  const owner = await readAlertOwner(app);
  if (owner?.userId !== userId || obstacle() !== "none") return null;
  const subscription = await subscriptionOf(app);
  return subscription && madeWith(subscription) === publicKey ? subscription.endpoint : null;
}

/** Waits until a service worker can take alerts: a new one installs first. */
async function readyRegistration(app: AlertApp): Promise<ServiceWorkerRegistration> {
  const registration =
    app === "app"
      ? await navigator.serviceWorker.register(MANAGER_ALERTS_SW, {
          scope: MANAGER_ALERTS_SCOPE,
          updateViaCache: "none",
        })
      : await registrationOf(app);
  if (!registration) throw new Error("no service worker");
  const worker = registration.active ?? registration.waiting ?? registration.installing;
  if (!registration.active && worker) {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("too slow")), 20_000);
      const look = () => {
        if (!registration.active) return;
        clearTimeout(timer);
        resolve();
      };
      worker.addEventListener("statechange", look);
      look();
    });
  }
  return registration;
}

export type TurnedOn = { ok: true } | { ok: false; message: string | null };

/** From the button only: the browser asks its question now. A null message: the answer was no. */
export async function turnOnAlerts(
  app: AlertApp,
  me: AlertsMe,
  publicKey: string,
): Promise<TurnedOn> {
  if ((await Notification.requestPermission()) !== "granted") return { ok: false, message: null };
  try {
    const { pushManager } = await readyRegistration(app);
    let subscription = await pushManager.getSubscription();
    // Made with an older key, or by someone else on this device: a new address, theirs alone.
    const owner = await readAlertOwner(app);
    if (subscription && (madeWith(subscription) !== publicKey || owner?.userId !== me.userId)) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decoded(publicKey),
    });
    const saved = await alertsCall<{ mark: string }>(app, me, "save", {
      endpoint: subscription.endpoint,
      p256dh: encoded(subscription.getKey("p256dh")),
      auth: encoded(subscription.getKey("auth")),
      key: publicKey,
    });
    if (!saved.ok) {
      await forgetApp(app);
      return saved;
    }
    await keepAlertOwner(app, { userId: me.userId, mark: saved.data.mark });
    return { ok: true };
  } catch {
    await forgetApp(app);
    return {
      ok: false,
      message: "Alerts couldn't be turned on here. Check your network, then try again.",
    };
  }
}

async function forgetApp(app: AlertApp): Promise<void> {
  // The mark first: from here on nothing for the person before is shown.
  await dropAlertOwner(app);
  try {
    const registration = await registrationOf(app);
    // What already stands on the lock screen goes too: the next person would see who wrote.
    for (const alert of (await registration?.getNotifications?.()) ?? []) alert.close();
    await (await subscriptionOf(app))?.unsubscribe();
    if (app === "app") await registration?.unregister();
  } catch {
    // The push service couldn't be told. With no mark here, nothing is shown, and the service
    // worker tries again at the next alert.
  }
}

/** Turns alerts off here, on the server too, and says so when the server couldn't be told. */
export async function turnOffAlerts(
  app: AlertApp,
  me: AlertsMe,
  everywhere: boolean,
): Promise<AlertsReply<unknown>> {
  const endpoint = (await subscriptionOf(app))?.endpoint ?? null;
  // Off here whatever the server answers: an address that is gone is dropped at its next use.
  await forgetApp(app);
  if (!everywhere && endpoint === null) return { ok: true, data: null };
  return alertsCall(app, me, "forget", everywhere ? {} : { endpoint });
}

/**
 * This device is nobody's now, or `except`'s: alerts of anyone else go, in both apps. For signing
 * out, the sign-in pages and every page someone else is signed in on.
 */
export async function forgetOthersAlerts(except: string | null): Promise<void> {
  if (typeof caches === "undefined") return;
  await Promise.all(
    APPS.map(async (app) => {
      const owner = await readAlertOwner(app);
      if (owner ? owner.userId !== except : except === null) await forgetApp(app);
    }),
  );
}

/** Read in the app: what still stands on the lock screen for it goes. */
export async function clearAlert(app: AlertApp, tag: string): Promise<void> {
  try {
    const shown = await (await registrationOf(app))?.getNotifications({ tag });
    for (const alert of shown ?? []) alert.close();
  } catch {
    // Nothing shown.
  }
}

const CHECKED = "metalira.alerts-checked";

/** Once a day, so the server knows this device is still used (it drops one unused for 90 days). */
export async function sayStillHere(app: AlertApp, me: AlertsMe, publicKey: string): Promise<void> {
  const today = `${new Date().toISOString().slice(0, 10)} ${me.organisationId}`;
  try {
    if (localStorage.getItem(CHECKED) === today) return;
    const endpoint = await alertsHere(app, me.userId, publicKey);
    if (!endpoint) return;
    const said = await alertsCall<AlertsState>(app, me, "state", { endpoint });
    if (said.ok) localStorage.setItem(CHECKED, today);
  } catch {
    // Tried again on the next page.
  }
}
