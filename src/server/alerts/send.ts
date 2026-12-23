import "server-only";

import { createHash } from "node:crypto";

import { suppressTracing } from "@sentry/nextjs";

import {
  chatAlert,
  plainAlert,
  type Alert,
  type AlertApp,
  type PlainAlertKind,
} from "@/lib/alerts/alert";
import { pushAddressOk } from "@/lib/alerts/push-hosts";
import { errorSummary } from "@/lib/observability/scrub";
import { configuredAppOrigin } from "@/server/identity/origin";
import { createAdminSupabase } from "@/server/supabase/admin";

import { alertKey, type AlertKey } from "./keys";
import { encryptPush, vapidHeader } from "./web-push";

/**
 * Slice 14.5: sends phone alerts. Runs after the answer has gone (`after()`), so a message is never
 * slower and never fails because of one; an alert that is lost is lost. The database claims who gets
 * one (private.chat_alert_claim), a few people at a time and a moment before each is sent, so nobody
 * gets two and nobody who can't read the chat any more gets any. Logs hold counts only: a device's
 * address is as good as a key to it.
 */

/** Someone with the chat open reads it in this time, and then gets no alert. */
const READ_FIRST_MS = 4_000;
const PEOPLE_AT_ONCE = 25;
const SENDS_AT_ONCE = 10;
/** A group has at most 100 people; one more turn finds nobody left. */
const MOST_TURNS = 5;
const STOP_AFTER_MS = 40_000;
const SEND_TIMEOUT_MS = 5_000;
/** A phone that is off for longer gets none: by then it may be outside their hours. */
const KEEP_SECONDS = 30 * 60;
/** Every alert is this long before it is encrypted, so its size says nothing. */
const PAD_TO = 700;

interface Target {
  deviceId: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  alert: Alert;
}

type Outcome = "sent" | "gone" | "failed";

/**
 * The browser tests' own push service on this machine, only in the test build
 * (tests/e2e/helpers/server-env.ts) and never on Vercel.
 */
function sendTo(endpoint: string): string {
  if (process.env.PHONE_ALERTS_TEST_PUSH !== "1" || process.env.VERCEL) return endpoint;
  const test = /^https:\/\/fcm\.googleapis\.com\/fcm\/send\/e2e-(\d{4,5})-([\w-]+)$/.exec(endpoint);
  return test ? `http://127.0.0.1:${test[1]}/${test[2]}` : endpoint;
}

async function sendOne(target: Target, key: AlertKey, contact: string): Promise<Outcome> {
  if (!pushAddressOk(target.endpoint)) return "gone";
  try {
    const body = encryptPush(JSON.stringify(target.alert), target, PAD_TO);
    // Out of traces: a span would hold the address.
    const response = await suppressTracing(() =>
      fetch(sendTo(target.endpoint), {
        method: "POST",
        headers: {
          authorization: vapidHeader(key, target.endpoint, contact),
          "content-encoding": "aes128gcm",
          "content-type": "application/octet-stream",
          ttl: String(KEEP_SECONDS),
          urgency: target.alert.urgent ? "high" : "normal",
          // While a phone is off, a chat's newer alert takes the older one's place.
          topic: createHash("sha256")
            .update(`${target.deviceId}:${target.alert.tag}`)
            .digest("base64url")
            .slice(0, 32),
        },
        body: new Uint8Array(body),
        cache: "no-store",
        // Never followed: only the four push services are ever asked (push-hosts.ts).
        redirect: "manual",
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      }),
    );
    void response.body?.cancel().catch(() => {});
    if (response.status >= 200 && response.status < 300) return "sent";
    return response.status === 404 || response.status === 410 ? "gone" : "failed";
  } catch {
    return "failed";
  }
}

/** Sends to each, a few at once, and says what came of it. */
async function sendAll(
  targets: readonly Target[],
  key: AlertKey,
  contact: string,
): Promise<{ gone: string[]; failedPeople: string[]; failed: number }> {
  const outcomes = new Map<Target, Outcome>();
  const queue = [...targets];
  await Promise.all(
    Array.from({ length: Math.min(SENDS_AT_ONCE, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        outcomes.set(next, await sendOne(next, key, contact));
      }
    }),
  );
  const reached = new Set<string>();
  for (const [target, outcome] of outcomes) if (outcome === "sent") reached.add(target.userId);
  const failed = [...outcomes].filter(([, outcome]) => outcome === "failed");
  return {
    gone: [...outcomes].filter(([, outcome]) => outcome === "gone").map(([t]) => t.deviceId),
    failedPeople: [...new Set(failed.map(([t]) => t.userId))].filter((id) => !reached.has(id)),
    failed: failed.length,
  };
}

/** Whom a push service may contact about this server: the app's own address, never a person's. */
function pushContact(): string {
  const own = configuredAppOrigin();
  if (own?.startsWith("https://")) return own;
  return `https://${process.env.VERCEL_URL ?? "localhost"}`;
}

type Admin = ReturnType<typeof createAdminSupabase>;

async function runTurns(
  what: string,
  messageId: string | null,
  claim: (admin: Admin, key: AlertKey) => Promise<Target[]>,
): Promise<number> {
  const key = alertKey();
  if (!key) return 0;
  const started = Date.now();
  const admin = createAdminSupabase();
  const contact = pushContact();
  let people = 0;
  for (let turn = 0; turn < MOST_TURNS && Date.now() - started < STOP_AFTER_MS; turn += 1) {
    const targets = await claim(admin, key);
    if (targets.length === 0) break;
    people += new Set(targets.map((t) => t.userId)).size;
    const { gone, failedPeople, failed } = await sendAll(targets, key, contact);
    if (failed > 0) console.warn(`phone_alerts.${what}_not_sent: ${failed} of ${targets.length}`);
    if (gone.length > 0 || failedPeople.length > 0) {
      const { error } = await admin.rpc("phone_alert_result", {
        p_gone: gone,
        p_message_id: messageId ?? undefined,
        p_failed: failedPeople,
      });
      if (error) console.error(`phone_alerts.result_failed: ${error.code}`);
    }
  }
  return people;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** After a message is saved: tells the people in its chat who haven't read it. Never throws. */
export async function sendChatAlerts(messageId: string, wait = READ_FIRST_MS): Promise<void> {
  if (!alertKey()) return;
  try {
    await pause(wait);
    await runTurns("chat", messageId, async (admin, key) => {
      const { data, error } = await admin.rpc("chat_alert_claim", {
        p_message_id: messageId,
        p_key_id: key.id,
        p_people: PEOPLE_AT_ONCE,
      });
      // The code only: a database message can hold a row.
      if (error) throw new Error(`claim failed (${error.code})`);
      return data.map((row) => ({
        deviceId: row.device_id,
        userId: row.user_id,
        endpoint: row.endpoint,
        p256dh: row.p256dh,
        auth: row.auth,
        alert: chatAlert({
          owner: row.owner_mark,
          app: row.app as AlertApp,
          conversationId: row.conversation_id,
          direct: row.direct,
          senderName: row.sender_name,
          chatTitle: row.chat_title,
          showNames: row.show_names,
          urgent: row.urgent,
          companyName: row.company_name,
        }),
      }));
    });
  } catch (error) {
    console.error("phone_alerts.chat_failed:", errorSummary(error));
  }
}

/**
 * One alert with fixed words, for another part of the app: `sendPlainAlert("morning_brief", …)`.
 * Only people of that company who turned alerts on, who may still use the app and who are inside
 * their hours get it, once a day each. Someone outside their hours isn't counted, so calling again
 * later the same day reaches them then (a worker: from 30 minutes before their shift). Give at most
 * 100 people a call. Returns how many were alerted; never throws.
 */
export async function sendPlainAlert(
  kind: PlainAlertKind,
  { organisationId, userIds }: { organisationId: string; userIds: readonly string[] },
): Promise<number> {
  if (userIds.length === 0) return 0;
  try {
    return await runTurns(kind, null, async (admin, key) => {
      const { data, error } = await admin.rpc("phone_alert_claim", {
        p_organisation_id: organisationId,
        p_user_ids: [...userIds],
        p_kind: kind,
        p_key_id: key.id,
        p_people: PEOPLE_AT_ONCE,
      });
      if (error) throw new Error(`claim failed (${error.code})`);
      return data.map((row) => ({
        deviceId: row.device_id,
        userId: row.user_id,
        endpoint: row.endpoint,
        p256dh: row.p256dh,
        auth: row.auth,
        alert: plainAlert(kind, {
          owner: row.owner_mark,
          app: row.app as AlertApp,
          companyName: row.company_name,
        }),
      }));
    });
  } catch (error) {
    console.error("phone_alerts.plain_failed:", errorSummary(error));
    return 0;
  }
}

/** Daily, from the clean-up cron: devices of people who are signed out, gone or long away. */
export async function tidyPhoneAlerts(): Promise<number> {
  const { data, error } = await createAdminSupabase().rpc("phone_alert_tidy");
  if (error) throw new Error(`tidy failed (${error.code})`);
  return data;
}
