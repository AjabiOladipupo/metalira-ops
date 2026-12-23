/**
 * A pretend push service for tests (slice 14.5). The page gets a push subscription whose keys the
 * test holds; the server sends alerts for it here instead of to Google
 * (PHONE_ALERTS_TEST_PUSH, server-env.ts), and `alerts` holds them as the browser would read them.
 * `deliver` hands one to the page's real service worker, as the browser does.
 */
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

import type { BrowserContext, Page } from "@playwright/test";

export interface SentAlert {
  title: string;
  body?: string;
  owner: string;
  tag: string;
  path: string;
  urgent?: boolean;
}

export async function startPushService() {
  const alerts: SentAlert[] = [];
  /** What it answers; 410 is a phone that is gone. */
  const answer = { status: 201 };
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);

  const read = (body: Buffer): SentAlert => {
    const salt = body.subarray(0, 16);
    const theirs = body.subarray(21, 86);
    const derive = (secret: Buffer, by: Buffer, info: Buffer, length: number) =>
      Buffer.from(hkdfSync("sha256", secret, by, info, length));
    const about = Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), theirs]);
    const ikm = derive(ecdh.computeSecret(theirs), auth, about, 32);
    const key = derive(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
    const nonce = derive(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
    const decipher = createDecipheriv("aes-128-gcm", key, nonce);
    decipher.setAuthTag(body.subarray(-16));
    const plain = Buffer.concat([decipher.update(body.subarray(86, -16)), decipher.final()]);
    return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString()) as SentAlert;
  };

  const server = http.createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", () => {
      alerts.push(read(Buffer.concat(parts)));
      response.writeHead(answer.status).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    alerts,
    answer,
    /** This browser may show alerts, and its subscriptions come from here. */
    async use(context: BrowserContext) {
      await context.grantPermissions(["notifications"]);
      await context.addInitScript(
        ({ port, p256dh, auth }) => {
          const bytes = (text: string) =>
            Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;
          const at = (manager: PushManager) =>
            `test-push ${(manager as unknown as { scope: string }).scope}`;
          const made = (manager: PushManager) => {
            const kept = localStorage.getItem(at(manager));
            if (!kept) return null;
            const { id, key } = JSON.parse(kept) as { id: string; key: string };
            return {
              endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${port}-${id}`,
              options: { userVisibleOnly: true, applicationServerKey: bytes(key) },
              getKey: (name: string) => bytes(name === "auth" ? auth : p256dh),
              unsubscribe: async () => {
                localStorage.removeItem(at(manager));
                return true;
              },
            } as unknown as PushSubscription;
          };
          const manager = Object.getOwnPropertyDescriptor(
            ServiceWorkerRegistration.prototype,
            "pushManager",
          )!;
          Object.defineProperty(ServiceWorkerRegistration.prototype, "pushManager", {
            configurable: true,
            get(this: ServiceWorkerRegistration) {
              const own = manager.get!.call(this) as PushManager & { scope?: string };
              own.scope = this.scope;
              return own;
            },
          });
          PushManager.prototype.getSubscription = async function () {
            return made(this);
          };
          PushManager.prototype.subscribe = async function (options) {
            const key = new Uint8Array(options!.applicationServerKey as ArrayBuffer);
            localStorage.setItem(
              at(this),
              JSON.stringify({
                id: crypto.randomUUID(),
                key: btoa(String.fromCharCode(...key)),
              }),
            );
            return made(this)!;
          };
        },
        {
          port,
          p256dh: ecdh.getPublicKey("base64"),
          auth: auth.toString("base64"),
        },
      );
    },
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Hands an alert to the service worker with this scope, and waits until it has been dealt with. */
export async function deliver(page: Page, scope: "/m" | "/app/", alert: SentAlert): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const origin = new URL(page.url()).origin;
  const found = new Promise<string>((resolve) => {
    cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
      const ours = registrations.find((r) => r.scopeURL === `${origin}${scope}` && !r.isDeleted);
      if (ours) resolve(ours.registrationId);
    });
  });
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.deliverPushMessage", {
    origin,
    registrationId: await found,
    data: JSON.stringify(alert),
  });
  await page.waitForTimeout(700);
  await cdp.detach();
}

/** What stands on the lock screen from the service worker with this scope. */
export const shown = (page: Page, scope: "/m" | "/app/") =>
  page.evaluate(async (scope) => {
    const registration = await navigator.serviceWorker.getRegistration(scope);
    return ((await registration?.getNotifications()) ?? []).map((n) => n.title);
  }, scope);
