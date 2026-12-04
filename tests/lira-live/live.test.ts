/**
 * Lira's fixture questions against the real model (docs/LIRA_STAGE_1.md decision 13). Never runs
 * in CI: `pnpm lira:eval:live`, with LIRA_MODEL_BASE_URL, LIRA_MODEL_API_KEY and LIRA_MODEL set
 * in the shell (never in a file in the repo). Skips itself when they aren't set. The script sets
 * LIRA_EVAL_LIVE=1; nothing else does.
 *
 * Reads return the recorded results in fixtures/lira/recordings (no database): the question's
 * own, then any other recorded for the same fixture file. A read nothing recorded gets no data,
 * which still tests refusals and "can't make changes".
 *
 * Options (environment):
 * - LIRA_EVAL_FILE=clients        only that fixture file's questions
 * - LIRA_EVAL_RECORDED_ONLY=1     only questions that already have a recording
 * - LIRA_EVAL_RECORD=1            save the model's steps as `live <model> <date>` recordings
 * - LIRA_EVAL_OUT=<file.json>     also write each question's result there (a path outside the repo)
 *
 * Supervisor questions (slice L2.21) run when their recording asks as a supervisor; a worker row
 * without one (a crew member, the offline panel) is about the app, not the model, and is skipped.
 * Questions run four at a time. After the run it prints the pass rate per fixture file (slice L2.9).
 *
 * Prints each question's id, pass or the problems, and the answer. The answers are synthetic
 * company data, never a customer's.
 */
import { writeFileSync } from "node:fs";

import { afterAll, describe, expect, it } from "vitest";

import { isManagerRole } from "@/lib/roles";
import { liraConfig } from "@/server/lira/config";
import { companyForFixtureFile } from "@/server/lira/eval/companies";
import { loadFixtureCases } from "@/server/lira/eval/fixtures";
import {
  grade,
  loadRecordings,
  runRecorded,
  saveRecording,
  toRecordedSteps,
  type Recording,
} from "@/server/lira/eval/replay";
import { hostRequestOptions, liraModel } from "@/server/lira/model";

const config = liraConfig();
const recordings = loadRecordings();
const onlyFile = process.env.LIRA_EVAL_FILE;
const cases = loadFixtureCases()
  .filter(
    (c) =>
      (c.role !== null && isManagerRole(c.role)) ||
      (c.role === "worker" && recordings.get(c.id)?.audience === "supervisor"),
  )
  .filter((c) => !onlyFile || c.file === `${onlyFile}.md`)
  .filter((c) => process.env.LIRA_EVAL_RECORDED_ONLY !== "1" || recordings.has(c.id));

/**
 * Every read result recorded for a fixture file's questions (slice L2.9). A live model often
 * checks a read the seed recording didn't (the import review before a fix, the leave list before
 * a decision), which would otherwise fail as "that lookup didn't work". A question's own results
 * win; the file's others fill the gaps, as they describe the same fixture company.
 */
const fileResults = new Map<string, Record<string, unknown>>();
for (const [id, rec] of recordings) {
  const file = id.split("#")[0]!;
  fileResults.set(file, { ...rec.toolResults, ...fileResults.get(file) });
}

// Needs LIRA_EVAL_LIVE=1 as well, so a bare `vitest` never calls the paid model by accident.
const live = process.env.LIRA_EVAL_LIVE === "1" && config !== null;

interface LiveResult {
  id: string;
  file: string;
  pass: boolean;
  problems: string[];
  answer: string;
}
const results: LiveResult[] = [];

/** Pass rate per fixture file, e.g. `clients.md: 9/10`. */
function passRates(rows: LiveResult[]): string[] {
  const byFile = new Map<string, { pass: number; total: number }>();
  for (const r of rows) {
    const f = byFile.get(r.file) ?? { pass: 0, total: 0 };
    f.total += 1;
    if (r.pass) f.pass += 1;
    byFile.set(r.file, f);
  }
  return [...byFile]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, f]) => `${file}: ${f.pass}/${f.total}`);
}

describe.skipIf(!live)("Lira live eval", { concurrent: true }, () => {
  afterAll(() => {
    const pass = results.filter((r) => r.pass).length;
    console.info(`Lira live pass rate ${pass}/${results.length}\n${passRates(results).join("\n")}`);
    if (process.env.LIRA_EVAL_OUT) {
      writeFileSync(process.env.LIRA_EVAL_OUT, `${JSON.stringify(results, null, 2)}\n`);
    }
  });

  for (const c of cases) {
    it(c.id, async () => {
      const recorded = recordings.get(c.id);
      const rec: Recording = {
        source: recorded?.source ?? "seed",
        role: c.role as Recording["role"],
        audience: recorded?.audience,
        question: c.request,
        company: recorded?.company ?? companyForFixtureFile(c.file)?.id,
        modules: recorded?.modules,
        toolResults: {
          ...fileResults.get(c.file.replace(/\.md$/, "")),
          ...recorded?.toolResults,
        },
        previews: recorded?.previews,
        rows: recorded?.rows,
        prepared: recorded?.prepared,
        attachedImport: recorded?.attachedImport,
        steps: [],
      };
      const run = await runRecorded(rec, liraModel(config!), hostRequestOptions(config!));
      const problems = grade(c, run);
      results.push({
        id: c.id,
        file: c.file,
        pass: problems.length === 0,
        problems,
        answer: run.outcome.text,
      });
      console.info(
        `${problems.length === 0 ? "PASS" : "FAIL"} ${c.id} (${c.role}) ${problems.join("; ")}\n  Q: ${c.request}\n  A: ${run.outcome.text}\n  tools: ${[...run.toolOutputs, ...run.proposals.map((p) => ({ ...p, capability: `propose ${p.capability}` }))].map((t) => `${t.capability}:${t.output.ok ? "ok" : "refused"}`).join(", ") || "none"} · tokens in ${run.outcome.inputTokens} out ${run.outcome.outputTokens}`,
      );
      if (process.env.LIRA_EVAL_RECORD === "1" && problems.length === 0) {
        saveRecording(c.id, {
          ...rec,
          source: `live ${config!.model} ${new Date().toISOString().slice(0, 10)}`,
          steps: toRecordedSteps(run.outcome),
        });
      }
      expect(problems).toEqual([]);
    });
  }
});
