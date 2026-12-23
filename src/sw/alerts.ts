/// <reference lib="webworker" />
import { readAlert, whatToDo, ownPath, type AlertApp } from "../lib/alerts/alert";
import { dropAlertOwner, readAlertOwner } from "../lib/alerts/owner";
import { OPEN_ALERT_MESSAGE } from "../lib/alerts/messages";

/**
 * Slice 14.5: phone alerts in a service worker. The worker app's own (sw.ts) and the manager app's
 * small one (manager-alerts.ts) both call this. An alert is checked against whose phone this is now
 * before it is shown, so one meant for the last person never is.
 */
export function listenForAlerts(self: ServiceWorkerGlobalScope, app: AlertApp): void {
  const icon = "/icons/worker-192.png";

  const appWindows = async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    return windows.filter((w) => {
      const { pathname } = new URL(w.url);
      return pathname === `/${app}` || pathname.startsWith(`/${app}/`);
    });
  };

  self.addEventListener("push", (event) => {
    event.waitUntil(
      (async () => {
        const alert = readAlert(event.data?.text() ?? "", app);
        const owner = await readAlertOwner(app);
        const onScreen = (await appWindows()).some((w) => w.visibilityState === "visible");
        const { userAgent } = self.navigator;
        const safari = /AppleWebKit/.test(userAgent) && !/Chrome|Chromium|Edg/.test(userAgent);
        const act = whatToDo(alert, owner?.mark ?? null, onScreen, safari);
        if (act === "stop" || !alert) {
          // Someone else's, or nobody's: this phone asks for no more.
          for (const n of await self.registration.getNotifications()) n.close();
          await (await self.registration.pushManager.getSubscription())?.unsubscribe();
          await dropAlertOwner(app);
          return;
        }
        if (act === "nothing") return;
        await self.registration.showNotification(alert.title, {
          body: alert.body,
          tag: alert.tag,
          // A new one in the same chat rings again only when it is urgent.
          ...{ renotify: alert.urgent === true },
          silent: act === "flash",
          icon,
          badge: icon,
          data: { path: alert.path, owner: alert.owner },
        });
        if (act === "flash") {
          for (const n of await self.registration.getNotifications({ tag: alert.tag })) n.close();
        }
      })(),
    );
  });

  self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const data = event.notification.data as { path?: unknown; owner?: unknown } | null;
    event.waitUntil(
      (async () => {
        // The phone changed hands while it was on the screen: the app opens, not the chat.
        const theirs = (await readAlertOwner(app))?.mark === data?.owner;
        const path = ownPath(theirs ? data?.path : null, app);
        const [open] = await appWindows();
        if (!open) return void (await self.clients.openWindow(path));
        await open.focus();
        // The page moves itself, so nothing being written on it is lost.
        open.postMessage({ type: OPEN_ALERT_MESSAGE, path });
      })(),
    );
  });
}
