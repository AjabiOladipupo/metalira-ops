import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import {
  MAX_SCOPE_PART,
  SCOPE_PARTS,
  SCOPE_PART_LABELS,
  hasAmount,
  normaliseScopeText,
  scopeTextProblem,
  type ScopePart,
  type ScopeStatement,
} from "@/lib/project-scope";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import { MutationError, type MutationContext } from "@/server/identity/mutate";

import { SCOPE_PART_WORDS, findPlanProject } from "./lira-plan";
import { loadProjects, type ProjectView } from "./projects";
import { loadProjectScope, raiseScopeChangeSchema, type ScopeHistory } from "./scope";

/**
 * Lira drafts a scope change request (slice 8.8, owner answer 5, 11 Dec 2026; docs/PHASE_8.md
 * "What 8.8 built"): once a project has a scope statement, the person asks Lira to change it and
 * Lira drafts the request as a card on the screen's own spec (`raiseScopeChangeSpec`, 8.2's
 * "Raise a change request" form). Confirm raises it as the person; the project's manager recorded
 * at the request, an owner or a super admin decides it on the project page, never the person who
 * raised it and never Lira.
 *
 * - The model names the project (and the client only when two share a name), says what changes,
 *   why and the impact, and gives lines to add to or remove from each part of the statement. The
 *   server builds the whole proposed statement from the version in force, as the screen's form
 *   is pre-filled with it. Ids never come from the model.
 * - No amounts: the screen's form has none, and any text holding one (the scope's own rules) is
 *   refused with the reason.
 * - Only while the project has a scope in force (the first statement is the plan card's); a
 *   cancelled or done project is refused as on the plan card.
 * - Pinned on the project's status and the version in force: Confirm refuses if either moved.
 */

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

export const SCOPE_CHANGE_NO_AMOUNTS =
  "Lira never puts amounts in a scope change. Costing goes on the project's budget, entered by a person.";

const modelText = (max: number) => z.string().trim().min(1).max(max);

const lineSchema = z
  .object({
    part: z.string().describe("deliverable, in scope, out of scope or acceptance (criteria)"),
    text: modelText(200).describe("One line, no amounts."),
  })
  .strict();

/** What the model may say (strict: any other key is refused by name). */
export const SCOPE_CHANGE_INPUT = z
  .object({
    project: modelText(120).describe("The project's name, as the person said it."),
    client: modelText(120)
      .optional()
      .describe("The project's client, only when two projects share a name."),
    summary: modelText(500).describe("What changes, in one short sentence."),
    reason: modelText(1000).describe("Why it changes, in the person's words."),
    impact: modelText(1000).describe(
      "The impact on the work, dates or people, in words. Never an amount.",
    ),
    add: z
      .array(lineSchema)
      .max(20)
      .optional()
      .describe("Lines to add to the scope in force, each with its part."),
    remove: z
      .array(lineSchema)
      .max(20)
      .optional()
      .describe("Lines to take out of the scope in force, worded as they stand."),
  })
  .strict();

export type ScopeChangeModelInput = z.output<typeof SCOPE_CHANGE_INPUT>;
export type ScopeChangeInput = z.input<typeof raiseScopeChangeSchema>;

export interface ScopeChangeDeps {
  projects?: (ctx: ReadCtx) => Promise<ProjectView[]>;
  scope?: (ctx: ReadCtx, projectId: string) => Promise<ScopeHistory | null>;
}

const fold = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

const loadScope = (ctx: ReadCtx, projectId: string) =>
  loadProjectScope(ctx.supabase, ctx.organisationId, projectId);

function linesOf(text: string | null): string[] {
  return (text ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

function partOf(raw: string): ScopePart | null {
  return SCOPE_PART_WORDS[fold(raw).replace(/[^a-z ]/g, "")] ?? null;
}

function textProblem(text: string): string | null {
  if (hasAmount(text)) return SCOPE_CHANGE_NO_AMOUNTS;
  const problem = scopeTextProblem(text);
  return problem ? `That change needs different wording: ${problem.toLowerCase()}.` : null;
}

/** The model's change, checked and turned into the screen form's input; or the refusal. */
export async function prepareScopeChange(
  ctx: ReadCtx,
  raw: Record<string, unknown>,
  deps: ScopeChangeDeps = {},
): Promise<ScopeChangeInput | string> {
  const parsed = SCOPE_CHANGE_INPUT.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue?.code === "unrecognized_keys") {
      return `Lira can't set "${issue.keys[0] ?? ""}" on a scope change. Make that change on the project page.`;
    }
    const where = issue?.path.length ? ` (${issue.path.join(" ")})` : "";
    return `That scope change needs different input${where}${issue ? `: ${issue.message}` : ""}.`;
  }
  const input = parsed.data;
  const project = await findPlanProject(
    ctx,
    input.project,
    input.client ?? "",
    deps.projects ?? ((c) => loadProjects(c.supabase, c.organisationId)),
  );
  if (typeof project === "string") return project;
  const scope = await (deps.scope ?? loadScope)(ctx, project.id);
  if (!scope) return `You can't read the scope of ${project.name}.`;
  const current = scope.versions[0];
  if (!current) {
    return `${project.name} has no scope statement yet. Lira drafts the first one on a project plan card; a change request needs a scope in force.`;
  }
  const adds = input.add ?? [];
  const removes = input.remove ?? [];
  if (adds.length + removes.length === 0) {
    return "Say which lines to add to or take out of the scope.";
  }
  for (const text of [
    input.summary,
    input.reason,
    input.impact,
    ...adds.map((l) => l.text),
    ...removes.map((l) => l.text),
  ]) {
    const problem = textProblem(text);
    if (problem) return problem;
  }

  const parts: Record<ScopePart, string[]> = {
    deliverables: linesOf(current.deliverables),
    inScope: linesOf(current.inScope),
    outOfScope: linesOf(current.outOfScope),
    acceptanceCriteria: linesOf(current.acceptanceCriteria),
  };
  for (const line of removes) {
    const part = partOf(line.part);
    if (!part)
      return `"${line.part}" isn't a part of a scope: say deliverable, in scope, out of scope or acceptance.`;
    const at = parts[part].findIndex((l) => fold(l) === fold(line.text));
    if (at < 0) return `"${line.text}" isn't in ${SCOPE_PART_LABELS[part]} now.`;
    parts[part].splice(at, 1);
  }
  for (const line of adds) {
    const part = partOf(line.part);
    if (!part)
      return `"${line.part}" isn't a part of a scope: say deliverable, in scope, out of scope or acceptance.`;
    const text = normaliseScopeText(line.text).replace(/\n/g, " ");
    if (parts[part].some((l) => fold(l) === fold(text))) {
      return `"${text}" is already in ${SCOPE_PART_LABELS[part]}.`;
    }
    parts[part].push(text);
  }
  if (parts.deliverables.length === 0) return "The scope needs at least one deliverable.";
  const joined = (p: ScopePart) => (parts[p].length > 0 ? parts[p].join("\n") : null);
  const proposed: ScopeStatement = {
    deliverables: parts.deliverables.join("\n"),
    inScope: joined("inScope"),
    outOfScope: joined("outOfScope"),
    acceptanceCriteria: joined("acceptanceCriteria"),
  };
  if (SCOPE_PARTS.some((p) => (proposed[p]?.length ?? 0) > MAX_SCOPE_PART)) {
    return `Each part of a scope is at most ${MAX_SCOPE_PART.toLocaleString("en-NG")} characters.`;
  }
  const same = SCOPE_PARTS.every(
    (p) => normaliseScopeText(proposed[p] ?? "") === normaliseScopeText(current[p] ?? ""),
  );
  if (same) return "That's the scope in force already. Say what changes.";

  const out: ScopeChangeInput = {
    projectId: project.id,
    baseVersionId: current.id,
    summary: input.summary,
    reason: input.reason,
    impact: input.impact,
    deliverables: proposed.deliverables,
    ...(proposed.inScope ? { inScope: proposed.inScope } : {}),
    ...(proposed.outOfScope ? { outOfScope: proposed.outOfScope } : {}),
    ...(proposed.acceptanceCriteria ? { acceptanceCriteria: proposed.acceptanceCriteria } : {}),
  };
  const checked = raiseScopeChangeSchema.safeParse(out);
  if (!checked.success) {
    return `That scope change needs different wording: ${checked.error.issues[0]?.message ?? "check the text"}.`;
  }
  return out;
}

const sha = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(value ?? null), "utf8")
    .digest("hex");

/** The card's pin: the project's status and the scope version in force. */
export async function scopeChangePin(
  ctx: ReadCtx,
  data: { projectId: string },
  deps: ScopeChangeDeps = {},
): Promise<string> {
  const [projects, scope] = await Promise.all([
    (deps.projects ?? ((c: ReadCtx) => loadProjects(c.supabase, c.organisationId)))(ctx),
    (deps.scope ?? loadScope)(ctx, data.projectId),
  ]);
  const project = projects.find((p) => p.id === data.projectId);
  return sha({
    status: project?.status ?? null,
    version: scope?.versions[0]?.id ?? null,
  });
}

const clip = (text: string | null) => {
  if (!text) return "None";
  const one = text.replace(/\n/g, "; ");
  return one.length > 300 ? `${one.slice(0, 299)}…` : one;
};

/** The card: the project, the version it changes, the request and each part that changes. */
export async function scopeChangePreviewOf(
  ctx: ReadCtx,
  data: z.output<typeof raiseScopeChangeSchema>,
  deps: ScopeChangeDeps = {},
): Promise<CapabilityPreview> {
  const [projects, scope] = await Promise.all([
    (deps.projects ?? ((c: ReadCtx) => loadProjects(c.supabase, c.organisationId)))(ctx),
    (deps.scope ?? loadScope)(ctx, data.projectId),
  ]);
  const project = projects.find((p) => p.id === data.projectId);
  const current = scope?.versions[0];
  if (!project || !current) {
    throw new MutationError("invalid", "That project can't be read any more. Open it on Projects.");
  }
  if (current.id !== data.baseVersionId) {
    throw new MutationError(
      "invalid",
      "The scope changed since the card was made. Ask Lira again.",
    );
  }
  const changed = SCOPE_PARTS.filter(
    (p) => normaliseScopeText(data[p] ?? "") !== normaliseScopeText(current[p] ?? ""),
  );
  return {
    summary: `Raises a scope change request on ${project.name} against version ${current.version}. Nothing changes until a different person approves it on the project page.`,
    changes: [
      { label: "Project", after: project.name },
      { label: "Scope in force", after: `Version ${current.version}` },
      { label: "What changes", after: data.summary },
      { label: "Why", after: data.reason },
      { label: "Impact", after: data.impact },
      ...changed.map((p) => ({
        label: SCOPE_PART_LABELS[p],
        before: clip(current[p]),
        after: clip(data[p]),
      })),
      {
        label: "Who decides",
        after:
          "The project's manager, an owner or a super admin on the project page, never you and never Lira.",
      },
    ],
  };
}

export const previewScopeChange: PreviewFn<typeof raiseScopeChangeSchema> = (ctx) =>
  scopeChangePreviewOf(ctx, ctx.data);
