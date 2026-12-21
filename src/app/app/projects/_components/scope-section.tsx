import { EmptyState } from "@/components/empty-state";
import { Status, type StatusTone } from "@/components/status";
import { formatDate } from "@/lib/dates";
import {
  SCOPE_DECISION_LABELS,
  SCOPE_PARTS,
  SCOPE_PART_LABELS,
  changedScopeParts,
  type ScopeStatement,
} from "@/lib/project-scope";
import type { ScopeChangeView, ScopeHistory } from "@/server/projects/scope";

import { Section, plural } from "../../people/_components/display";
import {
  ScopeChangeForm,
  ScopeDecisionForm,
  ScopeForm,
  WithdrawScopeChangeButton,
} from "./scope-forms";

/**
 * A project's Scope section (slice 8.2, docs/PHASE_8.md "What 8.2 built"): the statement in force,
 * change requests (waiting first) with their decisions, and earlier versions. Runners set the first
 * statement and raise requests; the project's manager, an owner or a super admin decides (never
 * their own); Finance reads. Nothing here is ever edited after the fact.
 */

const DECISION_TONES: Record<NonNullable<ScopeChangeView["decision"]> | "waiting", StatusTone> = {
  waiting: "action",
  approved: "done",
  rejected: "pending",
  withdrawn: "pending",
};

function Statement({ scope, parts }: { scope: ScopeStatement; parts?: readonly string[] }) {
  return (
    <dl className="m-0 grid gap-3">
      {SCOPE_PARTS.filter((p) => !parts || parts.includes(p)).map((part) => (
        <div key={part} className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-[13px] font-medium text-fg-muted">{SCOPE_PART_LABELS[part]}</dt>
          <dd className="m-0 break-words whitespace-pre-line">
            {scope[part] ?? <span className="text-fg-muted">Not set</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const when = (iso: string | null) => (iso ? formatDate(iso.slice(0, 10)) : "");

export function ProjectScopeSection({
  projectId,
  scope,
  canRun,
  cancelled,
}: {
  projectId: string;
  /** Null when the reader's role doesn't read scope. */
  scope: ScopeHistory | null;
  canRun: boolean;
  cancelled: boolean;
}) {
  if (scope === null) {
    return (
      <Section id="scope" title="The work">
        <p className="m-0 text-sm text-fg-muted">Scope isn&apos;t shown to your role.</p>
      </Section>
    );
  }
  const current = scope.versions[0];
  const earlier = scope.versions.slice(1);
  const baseOf = new Map(scope.versions.map((v) => [v.version, v]));
  const waiting = scope.changes.filter((c) => c.decision === null);
  const decided = scope.changes.filter((c) => c.decision !== null);

  return (
    <Section
      id="scope"
      title="The work"
      description={
        current
          ? `Version ${current.version}, from ${when(current.createdAt)} by ${current.createdByName}. ${plural(waiting.length, "change to the work", "changes to the work")} waiting.`
          : "What will be delivered, what is in and out, and how the client accepts it."
      }
    >
      {current ? (
        <div data-testid="project-scope" className="rounded-lg border border-line px-4 py-3">
          <Statement scope={current} />
        </div>
      ) : canRun && !cancelled ? (
        <ScopeForm projectId={projectId} />
      ) : (
        <EmptyState
          message="The work isn't written down yet."
          noAction="Shown only to roles that cannot write the scope."
        />
      )}

      {current && canRun && !cancelled ? (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">
            Ask for a change to the work
          </summary>
          <div className="pt-3">
            <ScopeChangeForm
              projectId={projectId}
              baseVersionId={current.id}
              baseVersion={current.version}
              current={current}
            />
          </div>
        </details>
      ) : null}

      {scope.changes.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 className="m-0 text-sm font-semibold">Change requests</h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="scope-changes">
            {[...waiting, ...decided].map((c) => {
              const base = baseOf.get(c.baseVersion);
              const parts = base ? changedScopeParts(base, c) : [...SCOPE_PARTS];
              const state = c.decision ?? "waiting";
              return (
                <li
                  key={c.id}
                  className="flex min-w-0 flex-col gap-2 rounded-lg border border-line px-4 py-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <span className="min-w-0 font-medium break-words whitespace-pre-line">
                      {c.summary}
                    </span>
                    <Status tone={DECISION_TONES[state]}>{SCOPE_DECISION_LABELS[state]}</Status>
                  </div>
                  <p className="m-0 text-sm text-fg-muted">
                    Raised by {c.raisedByYou ? "you" : c.raisedByName} on {when(c.raisedAt)},
                    against version {c.baseVersion}
                    {c.decision
                      ? `. ${SCOPE_DECISION_LABELS[c.decision]} by ${c.decidedByName ?? "a team member"} on ${when(c.decidedAt)}${c.newVersion ? `, making version ${c.newVersion}` : ""}.`
                      : "."}
                  </p>
                  <dl className="m-0 grid gap-2 text-sm">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <dt className="font-medium text-fg-muted">Reason</dt>
                      <dd className="m-0 break-words whitespace-pre-line">{c.reason}</dd>
                    </div>
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <dt className="font-medium text-fg-muted">Impact</dt>
                      <dd className="m-0 break-words whitespace-pre-line">{c.impact}</dd>
                    </div>
                    {c.decisionReason ? (
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <dt className="font-medium text-fg-muted">Decision note</dt>
                        <dd className="m-0 break-words whitespace-pre-line">{c.decisionReason}</dd>
                      </div>
                    ) : null}
                  </dl>
                  <details>
                    <summary className="cursor-pointer text-sm font-semibold">
                      Proposed {parts.map((p) => SCOPE_PART_LABELS[p].toLowerCase()).join(", ")}
                    </summary>
                    <div className="pt-2 text-sm">
                      <Statement scope={c} parts={parts} />
                    </div>
                  </details>
                  {c.decision === null && canRun ? (
                    c.raisedByYou ? (
                      <div className="flex flex-col gap-1">
                        <p className="m-0 text-sm text-fg-muted">
                          Someone else decides your own request.
                        </p>
                        <WithdrawScopeChangeButton projectId={projectId} changeId={c.id} />
                      </div>
                    ) : c.youDecide ? (
                      <ScopeDecisionForm projectId={projectId} changeId={c.id} />
                    ) : (
                      <p className="m-0 text-sm text-fg-muted">
                        The project&apos;s manager when it was raised, an owner or a super admin
                        decides it.
                      </p>
                    )
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {earlier.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">
            Earlier versions ({earlier.length.toLocaleString("en-NG")})
          </summary>
          <ul className="m-0 flex list-none flex-col gap-2 p-0 pt-3" data-testid="scope-versions">
            {earlier.map((v) => (
              <li
                key={v.id}
                className="flex min-w-0 flex-col gap-2 rounded-lg border border-line px-4 py-3"
              >
                <p className="m-0 text-sm font-medium">
                  Version {v.version} · {when(v.createdAt)} · {v.createdByName}
                </p>
                <div className="text-sm">
                  <Statement scope={v} />
                </div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Section>
  );
}
