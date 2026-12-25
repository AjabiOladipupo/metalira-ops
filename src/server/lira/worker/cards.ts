import "server-only";

import { z } from "zod";

import { formatDate } from "@/lib/dates";
import {
  disputePin,
  findLeaveType,
  findOwnDay,
  leaveRequestPin,
  liraDisputeDaySpec,
  liraRequestLeaveSpec,
  ownWorkerId,
} from "@/server/capabilities/worker-card-previews";
import { loadMyLeave } from "@/server/people/leave-data";
import { notifyLeaveDeciders } from "@/server/people/leave-notices";
import type { RequestLeaveResult } from "@/server/people/leave-requests";
import type { CardStore } from "@/server/supabase/lira-cards";
import { loadCompanyClock } from "@/server/workforce/roster-publish-data";

import { checkCardConfigs, type CardConfig, type CardTable } from "../cards";
import { isWorkerCardCapability } from "./tools";

/**
 * A worker's own cards (slice 9.7): the same card path as everyone's (../cards.ts `proposeWith`
 * and `confirmWith`) over this table and the worker's own store, so a worker's card is never taken
 * as a manager's or a supervisor's and the reverse (MLLC1). Each card runs the worker app's own
 * server code as the worker, under their own row-level security, and only when the worker presses
 * Confirm; the person who decides is always someone else (the line manager, then HR, for leave; the
 * approver, for a day). Never money, never a decision, never anyone else's record.
 *
 * The model names a leave type and dates, or a date; the server finds the ids, which never reach
 * the model, and pins what each card depends on (re-checked at Confirm).
 */

type Raw = Record<string, unknown>;

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : null;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const LEAVE_PAGES = [{ path: "/m/leave" }, { path: "/m" }] as const;
const HOURS_PAGES = [{ path: "/m/hours" }, { path: "/m" }] as const;

export const requestLeaveToolInput = z
  .object({
    leaveType: z.string().min(1).max(80).describe("The leave type's name, as the worker said it."),
    from: z.string().regex(ISO).describe("First day of leave, YYYY-MM-DD."),
    to: z.string().regex(ISO).describe("Last day of leave, YYYY-MM-DD."),
    reason: z.string().max(500).optional().describe("The worker's own reason, if they gave one."),
    half: z
      .enum(["morning", "afternoon"])
      .optional()
      .describe(
        "Only for half a day, where the worker asked for one: which half. From and to are the same day.",
      ),
  })
  .strict();

export const disputeToolInput = z
  .object({
    date: z.string().regex(ISO).describe("The day that is wrong, YYYY-MM-DD."),
    reason: z.string().min(3).max(500).describe("What is wrong, in the worker's own words."),
  })
  .strict();

export const WORKER_CARDS: Readonly<Record<string, CardConfig<"worker">>> = {
  "me.request_leave": {
    spec: liraRequestLeaveSpec,
    title: "Ask for leave",
    fields: { leaveType: null, from: null, to: null, half: null, reason: "Your reason" },
    toolInput: requestLeaveToolInput,
    toolDescription:
      "Gets the worker's own leave request ready as a card: a leave type by name and the first and last day. The worker checks it and presses Confirm; their line manager and then HR decide. Never approves leave.",
    prepare: async (ctx, raw) => {
      const name = str(raw.leaveType);
      const from = str(raw.from);
      const to = str(raw.to);
      if (!name) return "Say which kind of leave.";
      if (!from || !to || !ISO.test(from) || !ISO.test(to)) return "Say the first and last day.";
      if (to < from) return "The last day is before the first.";
      const workerId = await ownWorkerId(ctx);
      const { today } = await loadCompanyClock(ctx.supabase, ctx.organisationId);
      if (from < today) return "Leave starts from today on. For days already past, ask HR.";
      const leave = await loadMyLeave(ctx.supabase, ctx.organisationId, workerId, today);
      const type = findLeaveType(leave, name);
      if (typeof type === "string") return type;
      const half = str(raw.half);
      if (half) {
        if (!leave.halfDays) return "Your company doesn't offer half days. Ask for the whole day.";
        if (from !== to) return "A half day is one date.";
        if (type.counting !== "working_days") return `${type.name} leave has no half days.`;
      }
      const reason = str(raw.reason);
      return {
        ...(half ? { half } : {}),
        leaveTypeId: type.id,
        startDate: from,
        endDate: to,
        ...(reason ? { reason } : {}),
      };
    },
    pin: (ctx, data) =>
      leaveRequestPin({ ...ctx, userId: (ctx as { userId?: string }).userId ?? "" }, data),
    pinMessage: "Your leave or hours changed since the card was made. Ask Lira again.",
    forModel: (data: { startDate: string; endDate: string }, shown) =>
      `A card to ask for leave from ${formatDate(data.startDate)} to ${formatDate(data.endDate)} is ready to check (${shown.changes.find((c) => c.label === "Days")?.after ?? "the days are on the card"}). Nothing is sent until the worker presses Confirm.`,
    // As the screen's own action: the line manager is emailed after the request is saved.
    follow: async (result, session) => {
      const r = result as RequestLeaveResult;
      await notifyLeaveDeciders(session.organisationId, r.id, "line_manager");
      return null;
    },
    done: (result) => {
      const r = result as Partial<RequestLeaveResult> | null;
      const n = r?.days ?? 0;
      return {
        message: `Sent · ${n} ${n === 1 ? "day" : "days"}. You will get a message when it is decided.`,
        link: { href: "/m/leave", label: "My leave" },
      };
    },
    revalidate: LEAVE_PAGES,
  },

  "timesheets.dispute": {
    spec: liraDisputeDaySpec,
    title: "Say a day is wrong",
    fields: { date: null, reason: "What is wrong" },
    toolInput: disputeToolInput,
    toolDescription:
      'Gets the worker\'s own "this day is wrong" message ready as a card: the day and what is wrong. The worker presses Confirm; their manager decides. Never changes hours.',
    prepare: async (ctx, raw) => {
      const date = str(raw.date);
      const reason = str(raw.reason);
      if (!date || !ISO.test(date)) return "Say which day.";
      if (!reason || reason.length < 3) return "Say what is wrong, so your manager knows.";
      const found = await findOwnDay(ctx, date);
      if (typeof found === "string") return found;
      return { lineId: found.id, reason };
    },
    pin: (ctx, data) =>
      disputePin({ ...ctx, userId: (ctx as { userId?: string }).userId ?? "" }, data),
    pinMessage: "That day changed since the card was made. Ask Lira again.",
    forModel: () =>
      "A card to tell the worker's manager the day is wrong, with their reason, is ready to check.",
    done: () => ({
      message: "Sent to your manager. You will see their decision on My hours.",
      link: { href: "/m/hours", label: "My hours" },
    }),
    revalidate: HOURS_PAGES,
  },
};

export function workerCardTable(store: CardStore): CardTable<"worker"> {
  return {
    cards: checkCardConfigs(WORKER_CARDS),
    isCard: (c) =>
      isWorkerCardCapability(c) &&
      Object.hasOwn(WORKER_CARDS, c.name) &&
      c.input === WORKER_CARDS[c.name]!.spec.schema,
    // A worker-audience capability lists no manager roles: the worker's own login decides, and the
    // database checks the record is theirs.
    roleAllowed: (_c, role) => role === "worker",
    store,
  };
}

export type { Raw };
