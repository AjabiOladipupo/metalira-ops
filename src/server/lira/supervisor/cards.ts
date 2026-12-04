import "server-only";

import { randomUUID } from "node:crypto";

import { liraLocationContextSchema, type LiraLocationContext } from "@/lib/lira";
import {
  approvePlanPin,
  approvePreviewOf,
  clockInPin,
  clockInSelection,
  crewDayPin,
  crewLeavePin,
  findCrewDay,
  findCrewLeave,
  liraClockInSpec,
  liraClockInToolInput,
  loadCrewRoster,
  planApproveDays,
  rejectDayToolInput,
  decideLeaveToolInput,
  approveDaysSpec,
  writeApproveDays,
  type ApproveDaysResult,
  type ApprovePlan,
  type BoundLocation,
  type LiraClockInInput,
  type LiraClockInResult,
} from "@/server/capabilities/crew-card-previews";
import type { StepResult } from "@/server/people/leave-requests";
import { notifyLeaveDeciders, notifyWorkerOfLeave } from "@/server/people/leave-notices";
import type { CardStore } from "@/server/supabase/lira-cards";
import {
  crewLeaveStep1Spec,
  crewRejectSpec,
  loadCrewQueueWith,
  readCrewLeave,
} from "@/server/workforce/crew-team";

import { checkCardConfigs, type CardConfig, type CardPlan, type CardTable } from "../cards";
import { loadCrewToday } from "./reads";
import { isSupervisorCardCapability } from "./tools";

/**
 * A crew supervisor's cards (slice L2.21 S.2): the same card path as a manager's (../cards.ts
 * `proposeWith` and `confirmWith`) over this table, with the supervisor's own store, so a
 * supervisor's card is never taken as a manager's and the reverse (MLLC1). Each card runs the
 * worker app's own spec as the supervisor, under their own row-level security; the database
 * narrows every change to their own crew. The model names people and days; the server finds
 * the ids, which never reach the model, and pins what each card depends on.
 */

type Raw = Record<string, unknown>;

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : null;

const TEAM_PAGES = [{ path: "/m/team" }, { path: "/m" }] as const;
const CREW_PAGES = [{ path: "/m/crew" }, { path: "/m" }] as const;
const TEAM_LINK = { href: "/m/team", label: "My team" } as const;

const APPROVE_PLAN: CardPlan<ApprovePlan> = {
  make: (ctx, data) => planApproveDays(ctx, data),
  preview: async (_ctx, _data, plan) => approvePreviewOf(plan),
  pin: approvePlanPin,
  write: (ctx, plan) => writeApproveDays(ctx, plan),
};

/** What Confirm binds into the clock-in input, from the phone's fix (checked by its schema). */
export function bindLocation(input: Raw, context: LiraLocationContext): Raw {
  const location: BoundLocation = {
    lat: context.lat,
    lng: context.lng,
    accuracyM: context.accuracyM,
    deviceTime: context.deviceTime,
  };
  return { ...input, location };
}

export const SUPERVISOR_CARDS: Readonly<Record<string, CardConfig<"worker">>> = {
  // Owner decision 1 (3 Dec 2026): inside the geofence only, accuracy 100 m or better, and a site
  // with no geofence is refused. Online only: the sheet asks nothing offline.
  "crew.lira_clock_in": {
    spec: liraClockInSpec,
    title: "Clock in your crew",
    fields: { site: null },
    toolInput: liraClockInToolInput,
    toolDescription:
      "Clocks in the supervisor's crew at the site of their own shift now: everyone waiting there, not on leave and not already in. Their phone's location is taken at Confirm and must be inside the site.",
    prepare: async (ctx, raw) => {
      const crew = await loadCrewToday(ctx.supabase, ctx.organisationId);
      const chosen = clockInSelection(crew, str(raw.site));
      if (typeof chosen === "string") return chosen;
      // The batch and event ids are made here, on the server: one card is one batch.
      return {
        siteId: chosen.siteId,
        batchId: randomUUID(),
        workerIds: chosen.members.map((m) => m.workerId),
        eventIds: chosen.members.map(() => randomUUID()),
      };
    },
    pin: async (ctx, data: LiraClockInInput) =>
      clockInPin(await loadCrewToday(ctx.supabase, ctx.organisationId), data),
    pinMessage: "Your crew's clock-ins changed since the card was made. Ask Lira again.",
    // The model gets counts only; the names and the site are on the card.
    forModel: (data: LiraClockInInput) =>
      `A card to clock in ${data.workerIds.length} of the crew is ready to check. Confirm takes the phone's location.`,
    confirmContext: { schema: liraLocationContextSchema, bind: bindLocation },
    needs: "location",
    maxRows: 40,
    done: (result) => {
      const n = (result as Partial<LiraClockInResult> | null)?.count ?? 0;
      return {
        message: `${n} clocked in, by supervisor.`,
        link: { href: "/m/crew", label: "Clock in crew" },
      };
    },
    revalidate: CREW_PAGES,
  },

  // Owner decision 4 (3 Dec 2026): disputed, needs-review, running, no-location and outside days
  // stay for the screen. One day per transaction through the screen's own spec.
  "crew_team.approve_days": {
    spec: approveDaysSpec,
    title: "Approve crew days",
    fields: { worker: null, date: null },
    plan: APPROVE_PLAN,
    pinMessage: "Those days changed since the card was made. Ask Lira again.",
    forModel: (_data: unknown, shown) =>
      `${shown.summary} The supervisor sees each day on the card.`,
    maxRows: 40,
    done: (result) => {
      const r = result as Partial<ApproveDaysResult> | null;
      const n = r?.approved ?? 0;
      const approved = `${n} ${n === 1 ? "day" : "days"} approved.`;
      // Partly done is done, with the count and why it stopped (money review L1).
      return { message: r?.stopped ? `${approved} ${r.stopped}` : approved, link: TEAM_LINK };
    },
    revalidate: TEAM_PAGES,
  },

  "crew_team.reject_day": {
    spec: crewRejectSpec,
    title: "Reject a crew day",
    // The day's row and the Reason row show all three.
    fields: { worker: null, date: null, reason: null },
    toolInput: rejectDayToolInput,
    prepare: async (ctx, raw) => {
      const worker = str(raw.worker);
      const reason = str(raw.reason);
      if (!worker) return "Say whose day to reject.";
      if (!reason) return "Say why, so the worker knows.";
      const [queue, roster] = await Promise.all([
        loadCrewQueueWith(ctx.supabase, ctx.organisationId, "worker"),
        loadCrewRoster(ctx),
      ]);
      const day = findCrewDay(queue.days, worker, str(raw.date), roster);
      if (typeof day === "string") return day;
      return { lineId: day.id, reason };
    },
    pin: (ctx, data: { lineId: string }) => crewDayPin(ctx, data),
    pinMessage: "That day changed since the card was made. Ask Lira again.",
    forModel: () => "A card to reject the day, with the reason, is ready to check.",
    done: () => ({ message: "Rejected. The worker is told.", link: TEAM_LINK }),
    revalidate: TEAM_PAGES,
  },

  "crew_team.decide_leave": {
    spec: crewLeaveStep1Spec,
    title: "Decide leave, step 1",
    fields: { worker: null, decision: null, note: null, from: null },
    toolInput: decideLeaveToolInput,
    prepare: async (ctx, raw) => {
      const worker = str(raw.worker);
      const decision =
        raw.decision === "approved" || raw.decision === "declined" ? raw.decision : null;
      const note = str(raw.note);
      if (!worker) return "Say whose leave to decide.";
      if (!decision) return "Say whether to approve or decline.";
      if (decision === "declined" && !note) return "Say why, so the worker knows.";
      const [leave, roster] = await Promise.all([
        readCrewLeave(ctx.supabase, ctx.organisationId),
        loadCrewRoster(ctx),
      ]);
      const request = findCrewLeave(leave, worker, str(raw.from), roster);
      if (typeof request === "string") return request;
      // A certificate is checked by HR at step 2, never through Lira.
      return { requestId: request.id, decision, ...(note ? { note } : {}), certificateSeen: "" };
    },
    pin: (ctx, data: { requestId: string }) => crewLeavePin(ctx, data),
    pinMessage: "That leave request changed since the card was made. Ask Lira again.",
    forModel: (data: { decision: string }) =>
      `A card to ${data.decision === "approved" ? "approve" : "decline"} step 1 of the leave is ready to check.`,
    // As the screen's own action (decideCrewLeaveAction): only after the decision is saved.
    follow: async (result, session) => {
      const r = result as StepResult;
      if (r.status === "pending_hr") {
        await notifyWorkerOfLeave(session.organisationId, r.id, "line_manager_approved");
        await notifyLeaveDeciders(session.organisationId, r.id, "hr");
      } else {
        await notifyWorkerOfLeave(session.organisationId, r.id, "line_manager_declined");
      }
      return null;
    },
    done: (result) => {
      const r = result as Partial<StepResult> | null;
      return {
        message:
          r?.status === "pending_hr"
            ? `Approved. ${r.days ?? 0} ${r.days === 1 ? "day" : "days"} sent to HR.`
            : "Declined. The worker is told.",
        link: TEAM_LINK,
      };
    },
    revalidate: TEAM_PAGES,
  },
};

export function supervisorCardTable(store: CardStore): CardTable<"worker"> {
  return {
    cards: checkCardConfigs(SUPERVISOR_CARDS),
    isCard: (c) =>
      isSupervisorCardCapability(c) &&
      Object.hasOwn(SUPERVISOR_CARDS, c.name) &&
      c.input === SUPERVISOR_CARDS[c.name]!.spec.schema,
    // A worker-audience capability lists no manager roles: the supervisor's own login decides,
    // and the database checks the crew.
    roleAllowed: (_c, role) => role === "worker",
    store,
  };
}
