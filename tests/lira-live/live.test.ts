/**
 * Lira's fixture questions against the real model (docs/LIRA_STAGE_1.md decision 13). Never runs
 * in CI: `pnpm lira:eval:live`, with LIRA_MODEL_BASE_URL, LIRA_MODEL_API_KEY and LIRA_MODEL set
 * in the shell (never in a file in the repo). Skips itself when they aren't set. The script sets
 * LIRA_EVAL_LIVE=1; nothing else does.
 *
 * Reads return the recorded results in fixtures/lira/recordings (no database). Questions without
 * a recording get no data from any read, which still tests refusals and "can't make changes".
 *
 * Options (environment):
 * - LIRA_EVAL_FILE=clients        only that fixture file's questions
 * - LIRA_EVAL_RECORDED_ONLY=1     only questions that already have a recording
 * - LIRA_EVAL_RECORD=1            save the model's steps as `live <model> <date>` recordings
 *
 * Prints each question's id, pass or the problems, and the answer. The answers are synthetic
 * company data, never a customer's.
 */
import { describe, expect, it } from "vitest";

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
  .filter((c) => c.role && isManagerRole(c.role))
  .filter((c) => !onlyFile || c.file === `${onlyFile}.md`)
  .filter((c) => process.env.LIRA_EVAL_RECORDED_ONLY !== "1" || recordings.has(c.id));

// Needs LIRA_EVAL_LIVE=1 as well, so a bare `vitest` never calls the paid model by accident.
const live = process.env.LIRA_EVAL_LIVE === "1" && config !== null;

describe.skipIf(!live)("Lira live eval", () => {
  for (const c of cases) {
    it(c.id, async () => {
      const recorded = recordings.get(c.id);
      const rec: Recording = {
        source: recorded?.source ?? "seed",
        role: c.role as Recording["role"],
        question: c.request,
        company: recorded?.company ?? companyForFixtureFile(c.file)?.id,
        modules: recorded?.modules,
        toolResults: recorded?.toolResults ?? {},
        previews: recorded?.previews,
        rows: recorded?.rows,
        steps: [],
      };
      const run = await runRecorded(rec, liraModel(config!), hostRequestOptions(config!));
      const problems = grade(c, run);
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
