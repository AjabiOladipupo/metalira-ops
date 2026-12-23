import "server-only";

import { cache } from "react";

import { createServerSupabase } from "@/lib/supabase/server";
import { managerPageBrief, workerPageBrief, type PageBrief } from "@/server/brief/page";
import type { ChatContext } from "@/server/chat/context";
import { managerPageChat, workerPageChat, type PageChat } from "@/server/chat/page";

import { alertKey, type AlertKey } from "./keys";

/**
 * Render only: who can set phone alerts here now (slices 14.5 and ML.2), and what they would be told
 * about. Null while the server has no key, or when there is neither chat nor a brief to tell about.
 */
export interface PageAlerts {
  ctx: ChatContext;
  key: AlertKey;
  /** "someone writes to you in Chat, or your morning brief is ready". */
  about: string;
}

async function alertsFor(
  readChat: () => Promise<PageChat | null>,
  readBrief: () => Promise<PageBrief | null>,
): Promise<PageAlerts | null> {
  const key = alertKey();
  if (!key) return null;
  const [chat, brief] = await Promise.all([readChat(), readBrief()]);
  const about = [
    ...(chat?.state.canRead ? ["someone writes to you in Chat"] : []),
    ...(brief?.state.state === "on" && !brief.state.stopped ? ["your morning brief is ready"] : []),
  ].join(", or ");
  if (!about) return null;
  const ctx = chat?.state.canRead
    ? chat.ctx
    : {
        supabase: await createServerSupabase(),
        organisationId: brief!.organisationId,
        userId: brief!.userId,
      };
  return { ctx, key, about };
}

export const managerPageAlerts = cache(() => alertsFor(managerPageChat, managerPageBrief));
export const workerPageAlerts = cache(() => alertsFor(workerPageChat, workerPageBrief));
