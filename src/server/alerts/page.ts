import "server-only";

import { cache } from "react";

import { createServerSupabase } from "@/lib/supabase/server";
import { managerPageBrief, workerPageBrief, type PageBrief } from "@/server/brief/page";
import type { ChatContext } from "@/server/chat/context";
import { managerPageChat, workerPageChat, type PageChat } from "@/server/chat/page";

import { loadAlertsState } from "./http";
import { alertKey, type AlertKey } from "./keys";

/**
 * Render only: who can set phone alerts here now (slices 14.5 and ML.2), and what they would be told
 * about. Null while the server has no key, or when there is neither chat nor a brief to tell about and
 * no device of theirs has alerts on: with one, they can still turn it off.
 */
export interface PageAlerts {
  ctx: ChatContext;
  key: AlertKey;
  /** What the page says alerts are for. */
  about: string;
  /** What they have now; with neither there is nothing to turn on. */
  chat: boolean;
  brief: boolean;
}

async function alertsFor(
  readChat: () => Promise<PageChat | null>,
  readBrief: () => Promise<PageBrief | null>,
): Promise<PageAlerts | null> {
  const key = alertKey();
  if (!key) return null;
  const [mine, morning] = await Promise.all([readChat(), readBrief()]);
  const chat = mine?.state.canRead ?? false;
  const brief = morning?.state.state === "on" && !morning.state.stopped;
  const who = mine?.ctx ?? morning;
  if (!who) return null;
  const { organisationId, userId } = who;
  const ctx = mine?.ctx ?? { supabase: await createServerSupabase(), organisationId, userId };
  if (!chat && !brief && !((await loadAlertsState(ctx, key))?.devices ?? 0)) return null;
  const things = [
    ...(chat ? ["someone writes to you in Chat"] : []),
    ...(brief ? ["your morning brief is ready"] : []),
  ].join(", or ");
  const about = things
    ? `Know when ${things} while the app is closed.`
    : "There is nothing to tell you about now: you have no Chat and no morning brief.";
  return { ctx, key, about, chat, brief };
}

export const managerPageAlerts = cache(() => alertsFor(managerPageChat, managerPageBrief));
export const workerPageAlerts = cache(() => alertsFor(workerPageChat, workerPageBrief));
