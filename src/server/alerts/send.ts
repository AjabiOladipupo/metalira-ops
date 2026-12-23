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
 * one (private.phone_alert_claim_chat), a few people at a time and a moment before each is sent, so nobody
 * gets two and nobody who can't read the chat any more gets any. Logs hold counts only: a device's
 * address is as good as a key to it.
 */

/** Someone with the chat open reads it in this time, and then gets no alert. */
const READ_FIRST_MS = 4_000;
/** The most the database claims at once. */
const PEOPLE_AT_ONCE = 100;
const SENDS_AT_ONCE = 25;
/** Everyone in a big group is told of something urgent within a few seconds. */
const URGENT_SENDS_AT_ONCE = 75;
/** From the first moment, the 4 seconds included: the run itself is ended at 60 (maxDuration). */
const STOP_AFTER_MS = 48_000;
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

async function sendOne(
  target: Target,
  key: AlertKey,
  contact: string,
  timeoutMs: number,
): Promise<Outcome> {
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
        signal: AbortSignal.timeout(timeoutMs),
      }),
    );
    void response.body?.cancel().catch(() => {});
    if (response.status >= 200 && response.status < 300) return "sent";
    return response.status === 404 || response.status === 410 ? "gone" : "failed";
  } catch {
    return "failed";
  }
}

/** Sends to each, some at once. Whatever hasn't begun when the time is up has failed. */
async function sendAll(
  targets: readonly Target[],
  key: AlertKey,
  contact: string,
  until: number,
): Promise<Map<Target, Outcome>> {
  const outcomes = new Map<Target, Outcome>();
  const queue = [...targets];
  const atOnce = targets.some((t) => t.alert.urgent) ? URGENT_SENDS_AT_ONCE : SENDS_AT_ONCE;
  await Promise.all(
    Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const left = until - Date.now();
        outcomes.set(
          next,
          left <= 0 ? "failed" : await sendOne(next, key, contact, Math.min(left, SEND_TIMEOUT_MS)),
        );
      }
    }),
  );
  return outcomes;
}

/** Whom a push service may contact about this server: the app's own address, never a person's. */
function pushContact(): string {
  const own = configuredAppOrigin();
  if (own?.startsWith("https://")) return own;
  return `https://${process.env.VERCEL_URL ?? "localhost"}`;
}

type Admin = ReturnType<typeof createAdminSupabase>;

/** What the run is about, for the database: a message, or a plain alert of a kind in a company. */
type About = { p_message_id: string } | { p_organisation_id: string; p_kind: PlainAlertKind };

/**
 * Claims and sends until the database finds nobody more or the time is up. Whoever failed is given
 * back once, at the end: earlier, the next turn would find them again and send another copy.
 */
async function runTurns(
  what: string,
  about: About,
  until: number,
  claim: (admin: Admin, key: AlertKey) => Promise<Target[]>,
): Promise<number> {
  const key = alertKey();
  if (!key) return 0;
  const admin = createAdminSupabase();
  const contact = pushContact();
  const gone: string[] = [];
  const reached = new Set<string>();
  const missed = new Set<string>();
  let [all, failed] = [0, 0];
  let finished = false;
  try {
    while (Date.now() < until) {
      const targets = await claim(admin, key);
      if (targets.length === 0) {
        finished = true;
        break;
      }
      all += targets.length;
      for (const [target, outcome] of await sendAll(targets, key, contact, until)) {
        if (outcome === "sent") reached.add(target.userId);
        else if (outcome === "gone") gone.push(target.deviceId);
        else {
          failed += 1;
          missed.add(target.userId);
        }
      }
    }
  } finally {
    // Also when a claim failed: those already claimed are given back all the same.
    if (failed > 0) console.warn(`phone_alerts.${what}_not_sent: ${failed} of ${all}`);
    if (!finished && Date.now() >= until) {
      console.warn(`phone_alerts.${what}_stopped_early: ${reached.size} people reached`);
    }
    const failedPeople = [...missed].filter((id) => !reached.has(id));
    if (gone.length > 0 || failedPeople.length > 0) {
      const { error } = await admin.rpc("phone_alert_result", {
        p_gone: gone,
        p_failed: failedPeople,
        ...about,
      });
      if (error) console.error(`phone_alerts.result_failed: ${error.code}`);
    }
  }
  return reached.size;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** After a message is saved: tells the people in its chat who haven't read it. Never throws. */
export async function sendChatAlerts(
  messageId: string,
  { wait = READ_FIRST_MS, stopAfter = STOP_AFTER_MS } = {},
): Promise<void> {
  if (!alertKey()) return;
  const until = Date.now() + stopAfter;
  try {
    await pause(wait);
    await runTurns("chat", { p_message_id: messageId }, until, async (admin, key) => {
      const { data, error } = await admin.rpc("phone_alert_claim_chat", {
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
 * 100 people a call. Someone nothing reached is asked again at the next call. Returns how many
 * were reached; never throws.
 */
export async function sendPlainAlert(
  kind: PlainAlertKind,
  { organisationId, userIds }: { organisationId: string; userIds: readonly string[] },
): Promise<number> {
  if (userIds.length === 0) return 0;
  try {
    const about = { p_organisation_id: organisationId, p_kind: kind };
    return await runTurns(kind, about, Date.now() + STOP_AFTER_MS, async (admin, key) => {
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
