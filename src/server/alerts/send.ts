import "server-only";

import { createHash } from "node:crypto";
import type { Agent } from "node:http";

import { suppressTracing } from "@sentry/nextjs";

import {
  chatAlert,
  plainAlert,
  type Alert,
  type AlertApp,
  type ChatAlertAbout,
} from "@/lib/alerts/alert";
import { pushAddressOk } from "@/lib/alerts/push-hosts";
import { errorSummary } from "@/lib/observability/scrub";
import { configuredAppOrigin } from "@/server/identity/origin";
import { createAdminSupabase } from "@/server/supabase/admin";

import { alertKey, type AlertKey } from "./keys";
import { postOnce, pushAgent, type Answer } from "./post";
import { encryptPush, pushKeysOk, vapidHeader } from "./web-push";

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

/** No send begins with less left: it would be cut off, and count as no answer. */
const LEAST_MS = 1_000;
/** After this many times one push service didn't answer or connect, it isn't asked again in this run. */
const SILENT_MOST = 10;

interface Target {
  deviceId: string;
  userId: string;
  /** The company, for a brief: one person can have one in each of theirs. */
  organisationId?: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  alert: Alert;
}

/**
 * `unclear`: the push service was asked and didn't say, so the alert may have arrived. It counts as
 * sent and is never sent again: one missed is better than two. Something urgent is the exception, once
 * (runTurns). `unreached`: it was never asked, so nothing can have arrived; as `failed`. `skipped`:
 * not begun, for want of time or because its push service had stopped answering.
 */
type Outcome = "sent" | "gone" | "failed" | "unreached" | "skipped" | "unclear";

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
  { key, contact, agent }: Run,
  timeoutMs: number,
): Promise<Outcome> {
  // A device nothing can be encrypted for is as good as gone.
  if (!pushAddressOk(target.endpoint) || !pushKeysOk(target)) return "gone";
  let answer: Answer;
  try {
    const body = encryptPush(JSON.stringify(target.alert), target, PAD_TO);
    const headers = {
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
    };
    // Out of traces: a span would hold the address.
    answer = await suppressTracing(() =>
      postOnce(sendTo(target.endpoint), { headers, body, timeoutMs, agent }),
    );
  } catch {
    // Before anything was sent.
    return "failed";
  }
  if (typeof answer === "string") return answer === "silent" ? "unclear" : "unreached";
  if (answer >= 200 && answer < 300) return "sent";
  if (answer === 404 || answer === 410) return "gone";
  // A gateway that gave up says nothing about what became of it.
  return answer === 502 || answer === 504 ? "unclear" : "failed";
}

/** What the sends of one run share. */
interface Run {
  key: AlertKey;
  contact: string;
  until: number;
  /** Its own connections: one kept from an earlier run may have gone stale while the server slept. */
  agent: Agent;
}

/**
 * Sends to each, some at once. Whatever hasn't begun when the time is up is skipped, and so is
 * whatever is for a push service that stopped answering (`silent` counts, by host): a slow one never
 * takes the time of the others.
 */
async function sendAll(
  targets: readonly Target[],
  run: Run,
  silent: Map<string, number>,
): Promise<Map<Target, Outcome>> {
  const outcomes = new Map<Target, Outcome>();
  const queue = [...targets];
  const atOnce = targets.some((t) => t.alert.urgent) ? URGENT_SENDS_AT_ONCE : SENDS_AT_ONCE;
  await Promise.all(
    Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const left = run.until - Date.now();
        const host = new URL(next.endpoint).host;
        const skip = left < LEAST_MS || (silent.get(host) ?? 0) >= SILENT_MOST;
        const outcome = skip
          ? "skipped"
          : await sendOne(next, run, Math.min(left, SEND_TIMEOUT_MS));
        if (outcome === "unclear" || outcome === "unreached")
          silent.set(host, (silent.get(host) ?? 0) + 1);
        outcomes.set(next, outcome);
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

/** Who wasn't reached, given back to the database: for a message, or each in their company. */
type GiveBack = (failed: readonly Target[]) => { p_message_id: string } | { p_failed_in: string[] };

const personOf = (t: Target) => `${t.organisationId ?? ""}:${t.userId}`;

/**
 * Claims and sends until the database finds nobody more or the time is up. Whoever failed is given
 * back once, at the end: earlier, the next turn would find them again and send another copy.
 */
async function runTurns(
  what: string,
  until: number,
  claim: (admin: Admin, key: AlertKey) => Promise<Target[]>,
  giveBack: GiveBack,
): Promise<number> {
  const key = alertKey();
  if (!key) return 0;
  const admin = createAdminSupabase();
  const run: Run = { key, contact: pushContact(), until, agent: pushAgent() };
  const silent = new Map<string, number>();
  const outcomes = new Map<Target, Outcome>();
  let reached = new Set<string>();
  let finished = false;
  try {
    while (until - Date.now() >= LEAST_MS) {
      const targets = await claim(admin, key);
      if (targets.length === 0) {
        finished = true;
        break;
      }
      for (const [target, outcome] of await sendAll(targets, run, silent)) {
        outcomes.set(target, outcome);
      }
    }
    // Something urgent is worth a second try, once everyone has had their first: with no answer (the
    // same tag, so at worst a second ring), never reached, or skipped.
    const again = [...outcomes].filter(
      ([target, outcome]) =>
        target.alert.urgent && ["unclear", "unreached", "skipped"].includes(outcome),
    );
    if (again.length > 0) {
      const second = await sendAll(
        again.map(([target]) => target),
        run,
        new Map(),
      );
      for (const [target, outcome] of second) {
        // What may have arrived the first time still may have.
        const settled = outcome === "sent" || outcome === "gone" || outcome === "unclear";
        if (settled || outcomes.get(target) !== "unclear") outcomes.set(target, outcome);
      }
    }
  } finally {
    run.agent.destroy();
    // Also when a claim failed: those already claimed are given back all the same.
    const of = (...which: Outcome[]) =>
      [...outcomes].filter(([, outcome]) => which.includes(outcome)).map(([target]) => target);
    const failed = of("failed", "unreached", "skipped");
    const unclear = of("unclear").length;
    const gone = of("gone").map((t) => t.deviceId);
    reached = new Set(of("sent", "unclear").map(personOf));
    if (failed.length > 0) {
      console.warn(`phone_alerts.${what}_not_sent: ${failed.length} of ${outcomes.size}`);
    }
    if (unclear > 0) console.warn(`phone_alerts.${what}_no_answer: ${unclear} of ${outcomes.size}`);
    if (!finished && until - Date.now() < LEAST_MS) {
      console.warn(`phone_alerts.${what}_stopped_early: ${reached.size} people reached`);
    }
    // Each person once, however many of their devices failed.
    const missed = new Map(failed.map((t) => [personOf(t), t]));
    const people = [...missed].filter(([person]) => !reached.has(person)).map(([, t]) => t);
    if (gone.length > 0 || people.length > 0) {
      const { error } = await admin.rpc("phone_alert_result", {
        p_gone: gone,
        p_failed: people.map((t) => t.userId),
        ...giveBack(people),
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
    const claim = async (admin: Admin, key: AlertKey): Promise<Target[]> => {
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
          about: row.about as ChatAlertAbout | null,
          companyName: row.company_name,
        }),
      }));
    };
    await runTurns("chat", until, claim, () => ({ p_message_id: messageId }));
  } catch (error) {
    console.error("phone_alerts.chat_failed:", errorSummary(error));
  }
}

/**
 * Slice ML.2, every 30 minutes: tells people their morning brief is ready, once a day each. The
 * database finds them, one from each company in turn; someone outside their hours, or whom nothing
 * reached, is found again at the next run. Returns how many were told; throws when it couldn't ask,
 * so the job's record says so.
 */
export async function sendBriefAlerts({ stopAfter = STOP_AFTER_MS } = {}): Promise<number> {
  const claim = async (admin: Admin, key: AlertKey): Promise<Target[]> => {
    const { data, error } = await admin.rpc("phone_alert_claim_briefs", {
      p_key_id: key.id,
      p_people: PEOPLE_AT_ONCE,
    });
    if (error) throw new Error(`Could not claim brief alerts (${error.code})`);
    return data.map((row) => ({
      deviceId: row.device_id,
      userId: row.user_id,
      organisationId: row.organisation_id,
      endpoint: row.endpoint,
      p256dh: row.p256dh,
      auth: row.auth,
      alert: plainAlert("morning_brief", {
        owner: row.owner_mark,
        app: row.app as AlertApp,
        companyName: row.company_name,
      }),
    }));
  };
  return runTurns("brief", Date.now() + stopAfter, claim, (failed) => ({
    p_failed_in: failed.map((t) => t.organisationId!),
  }));
}

/** Daily, from the clean-up cron: devices of people who are signed out, gone or long away. */
export async function tidyPhoneAlerts(): Promise<number> {
  const { data, error } = await createAdminSupabase().rpc("phone_alert_tidy");
  if (error) throw new Error(`tidy failed (${error.code})`);
  return data;
}
