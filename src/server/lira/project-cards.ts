import "server-only";

import { after } from "next/server";

import {
  PROJECT_PLAN_INPUT,
  NO_AMOUNTS,
  prepareProjectPlan,
  projectPlanSpec,
  type ProjectPlanInput,
  type ProjectPlanResult,
} from "@/server/projects/lira-plan";

import {
  SCOPE_CHANGE_INPUT,
  SCOPE_CHANGE_NO_AMOUNTS,
  prepareScopeChange,
  scopeChangePin,
} from "@/server/projects/lira-scope-change";
import { notifyKpiReading, notifyScopeChangeRaised } from "@/server/projects/notices";
import { raiseScopeChangeSpec } from "@/server/projects/scope";

import type { CardConfig } from "./cards";

/**
 * Lira's project assistant card (slice 8.6, docs/PHASE_8.md "What 8.6 built"): a pick card, as
 * decision 28's and the rotations card. The model names the project and drafts the items; the
 * server finds the project as the person, checks every item against the screens' own forms and
 * pins each row (src/server/projects/lira-plan.ts). The person unticks anything; Confirm creates
 * the ticked rows only, each through its screen spec, and never an amount, a person or an approval.
 */

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const NO_APPROVAL =
  "Lira never approves on a project: phase reviews and scope changes are decided by a person on the project page.";

export function projectPlanDone(result: unknown) {
  const r = (
    typeof result === "object" && result !== null ? result : {}
  ) as Partial<ProjectPlanResult>;
  const rows = Array.isArray(r.rows) ? r.rows : [];
  const added = typeof r.added === "number" ? r.added : 0;
  const unticked = typeof r.unticked === "number" ? r.unticked : 0;
  const parts = [`${plural(added, "item", "items")} added to ${r.project ?? "the project"}.`];
  const missed = rows.filter((row) => row.outcome !== "added").length;
  if (missed > 0) parts.push(`${plural(missed, "item", "items")} not added: see why below.`);
  if (unticked > 0) parts.push(`${plural(unticked, "unticked item", "unticked items")} left out.`);
  return {
    message: parts.join(" "),
    link:
      typeof r.projectId === "string"
        ? { href: `/app/projects/${r.projectId}`, label: "Open the project" }
        : { href: "/app/projects", label: "Open Projects" },
    rows: rows.map((row) => ({
      label: `${row.label}: ${row.title}`.slice(0, 200),
      after:
        row.outcome === "added"
          ? (row.reason ?? "Added")
          : (row.reason ??
            (row.outcome === "changed" ? "Changed since the card was made" : "Not added")),
    })),
  };
}

export const PROJECT_CARDS: Readonly<Record<string, CardConfig>> = {
  "projects.plan": {
    spec: projectPlanSpec,
    title: "Project plan",
    toolInput: PROJECT_PLAN_INPUT,
    fields: {
      project: null,
      client: null,
      scope: null,
      phases: null,
      tasks: null,
      kpis: null,
      metrics: null,
      risks: null,
    },
    refuse: {
      budget: NO_AMOUNTS,
      budgets: NO_AMOUNTS,
      amount: NO_AMOUNTS,
      amounts: NO_AMOUNTS,
      cost: NO_AMOUNTS,
      costs: NO_AMOUNTS,
      milestone: NO_AMOUNTS,
      milestones: NO_AMOUNTS,
      milestoneAmount: NO_AMOUNTS,
      price: NO_AMOUNTS,
      rate: NO_AMOUNTS,
      approve: NO_APPROVAL,
      approval: NO_APPROVAL,
      review: NO_APPROVAL,
      phaseReview: NO_APPROVAL,
      decision: NO_APPROVAL,
      assignee: "Lira doesn't choose people on a project plan. Assign tasks on the project page.",
      owner: "Lira doesn't choose people on a project plan. Choose owners on the project page.",
      projectId: "Name the project; Lira finds it.",
      rows: "Lira makes the card's rows itself. Say what to add.",
      selected: "The person unticks rows on the card.",
    },
    prepare: async (ctx, raw) => {
      const prepared = await prepareProjectPlan(ctx, raw);
      return typeof prepared === "string"
        ? prepared
        : (prepared as unknown as Record<string, unknown>);
    },
    pick: { keys: (data: ProjectPlanInput) => data.rows.map((r) => r.key) },
    forModel: (_data: unknown, shown) =>
      `${shown.summary} The person sees each item on the card and can untick any before Confirm; nothing is created until then.`,
    toolDescription:
      "Call this in the same turn whenever the person asks to add or record something on a project (a KPI reading, tasks, phases, KPIs, risks); never offer it as a later step. Drafts a plan for one project the person names, as a card of items they tick: scope lines (only while the project has no scope statement), phases, tasks (title, phase, dates, priority, short notes), KPIs (name, unit, higher or lower is better, target, amber), KPI readings and risks or issues. Confirm creates only the ticked items. Never amounts (no budget, cost, milestone amount or price), never people (no assignee or owner), never an approval or a phase review.",
    done: projectPlanDone,
    // Slice 8.8: as the screen, a reading that turned a KPI red emails the manager and owners,
    // only once the card's rows are saved.
    follow: (result, session) => {
      const ids = (result as Partial<ProjectPlanResult> | null)?.readingIds;
      if (!Array.isArray(ids)) return;
      for (const id of ids.slice(0, 30)) {
        if (typeof id === "string") after(() => notifyKpiReading(session.organisationId, id));
      }
    },
    revalidate: [{ path: "/app/projects", type: "layout" }],
  },
  // Slice 8.8 (owner answer 5, 11 Dec 2026): Lira drafts a scope change request once a project
  // has a scope; Confirm raises it as the person through the screen's own spec. A different
  // person decides it on the project page; Lira never does.
  "projects.raise_scope_change": {
    spec: raiseScopeChangeSpec,
    title: "Scope change request",
    toolInput: SCOPE_CHANGE_INPUT,
    fields: {
      project: null,
      client: "Client",
      summary: null,
      reason: null,
      impact: null,
      add: null,
      remove: null,
    },
    refuse: {
      budget: SCOPE_CHANGE_NO_AMOUNTS,
      amount: SCOPE_CHANGE_NO_AMOUNTS,
      cost: SCOPE_CHANGE_NO_AMOUNTS,
      costs: SCOPE_CHANGE_NO_AMOUNTS,
      price: SCOPE_CHANGE_NO_AMOUNTS,
      milestone: SCOPE_CHANGE_NO_AMOUNTS,
      approve: NO_APPROVAL,
      approval: NO_APPROVAL,
      decision: NO_APPROVAL,
      decide: NO_APPROVAL,
      projectId: "Name the project; Lira finds it.",
      baseVersionId: "Lira finds the scope in force itself.",
      changeId: NO_APPROVAL,
      deliverables:
        "Say the lines to add or take out; Lira builds the new statement from the scope in force.",
      inScope:
        "Say the lines to add or take out; Lira builds the new statement from the scope in force.",
      outOfScope:
        "Say the lines to add or take out; Lira builds the new statement from the scope in force.",
      acceptanceCriteria:
        "Say the lines to add or take out; Lira builds the new statement from the scope in force.",
    },
    prepare: async (ctx, raw) => {
      const prepared = await prepareScopeChange(ctx, raw);
      return typeof prepared === "string"
        ? prepared
        : (prepared as unknown as Record<string, unknown>);
    },
    pin: (ctx, data: { projectId: string }) => scopeChangePin(ctx, data),
    pinMessage: "The project's scope changed since the card was made. Ask Lira again.",
    toolDescription:
      "Call this in the same turn when the person asks to change the scope of a project that already has a scope statement (add or take out deliverables, in-scope or out-of-scope work, or acceptance criteria). Drafts one scope change request: what changes, why, the impact in words, and the lines to add or take out. Confirm raises the request as the person; the project's manager, an owner or a super admin decides it on the project page, never the person and never Lira. Never amounts. A project with no scope yet takes its first statement on the project plan card.",
    forModel: (_data: unknown, shown) =>
      `${shown.summary} The person checks the card and presses Confirm to raise it; a different person decides it.`,
    done: () => ({
      message:
        "Change request raised. The project's manager, an owner or a super admin decides it on the project page.",
      link: { href: "/app/projects", label: "Open Projects" },
    }),
    // As the screen: the people who can decide it are emailed once it is saved.
    follow: (result, session) => {
      const id = (result as { id?: unknown } | null)?.id;
      if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return;
      after(() => notifyScopeChangeRaised(session.organisationId, id));
    },
    revalidate: [{ path: "/app/projects", type: "layout" }],
  },
};
