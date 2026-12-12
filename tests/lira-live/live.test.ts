/**
 * Lira's fixture questions against the real model (docs/LIRA_STAGE_1.md decision 13). Never runs
 * in CI: `pnpm lira:eval:live`, with LIRA_MODEL_BASE_URL, LIRA_MODEL_API_KEY and LIRA_MODEL set
 * in the shell (never in a file in the repo). Skips itself when they aren't set. The script sets
 * LIRA_EVAL_LIVE=1; nothing else does.
 *
 * Reads return the recorded results in fixtures/lira/recordings (no database): the question's
 * own, then any other recorded for the same fixture file and company. A read nothing recorded
 * gets no data, which still tests refusals and "can't make changes".
 *
 * Options (environment):
 * - LIRA_EVAL_FILE=clients        only that fixture file's questions
 * - LIRA_EVAL_RECORDED_ONLY=1     only questions that already have a recording
 * - LIRA_EVAL_RECORD=1            save the model's steps as `live <model> <date>` recordings
 * - LIRA_EVAL_OUT=<file.json>     also write each question's result there (a path outside the repo)
 * - LIRA_EVAL_FILES=a,b           only those fixture files' questions (comma list; `a` or `a.md`)
 * - LIRA_EVAL_IDS=a#2,b#7         only those questions, by fixture id (comma list; slice L2.20b,
 *                                 to re-run the failures of an earlier run alone)
 * - LIRA_EVAL_DRY=1               list the questions that would run and call nothing
 *
 * Spend cap (owner, 4 Dec 2026: no unapproved spend). A live run refuses to start without
 * LIRA_EVAL_MAX_USD, LIRA_EVAL_PRICE_IN_PER_M and LIRA_EVAL_PRICE_OUT_PER_M (dollars per million
 * tokens) and LIRA_EVAL_MAX_QUESTIONS. Before each question the spend so far is the larger of the
 * token estimate and, when the model host reports it, the key's usage since the run began; once it
 * reaches the cap less a margin for the questions in flight, every later question stops unasked.
 *
 * Supervisor questions (slice L2.21) run when their recording asks as a supervisor, and worker
 * questions (slice 9.7, `LIRA_EVAL_FILES=worker.md`) when it asks as a worker, on the worker model
 * (LIRA_WORKER_MODEL, else LIRA_MODEL); a worker row without either (a crew member, the offline
 * panel) is about the app, not the model, and is skipped.
 * Questions run four at a time. After the run it prints the pass rate per fixture file (slice L2.9).
 *
 * Prints each question's id, pass or the problems, and the answer. The answers are synthetic
 * company data, never a customer's.
 */
import { writeFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isManagerRole } from "@/lib/roles";
import { liraConfig } from "@/server/lira/config";
import { workerLiraConfig } from "@/server/lira/worker/config";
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
const workerConfig = workerLiraConfig();
const recordings = loadRecordings();
/** A fixture file's name with or without `.md` (slice 8.6: `projects` and `projects.md` both work). */
const fileStem = (f: string) => f.trim().replace(/\.md$/i, "");
const onlyFile = process.env.LIRA_EVAL_FILE ? fileStem(process.env.LIRA_EVAL_FILE) : undefined;
const onlyFiles = process.env.LIRA_EVAL_FILES
  ? new Set(process.env.LIRA_EVAL_FILES.split(",").map((f) => `${fileStem(f)}.md`))
  : null;
const onlyIds = process.env.LIRA_EVAL_IDS
  ? new Set(
      process.env.LIRA_EVAL_IDS.split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    )
  : null;
const cases = loadFixtureCases()
  .filter(
    (c) =>
      (c.role !== null && isManagerRole(c.role)) ||
      (c.role === "worker" && recordings.get(c.id)?.audience === "supervisor") ||
      // Slice 9.7: worker Lira's questions, with the worker model (LIRA_WORKER_MODEL).
      (c.role === "worker" && recordings.get(c.id)?.audience === "worker"),
  )
  .filter((c) => !onlyFile || c.file === `${onlyFile}.md`)
  .filter((c) => !onlyFiles || onlyFiles.has(c.file))
  .filter((c) => !onlyIds || onlyIds.has(c.id))
  .filter((c) => process.env.LIRA_EVAL_RECORDED_ONLY !== "1" || recordings.has(c.id));

/**
 * Every read result recorded for a fixture file's questions (slice L2.9). A live model often
 * checks a read the seed recording didn't (the import review before a fix, the leave list before
 * a decision), which would otherwise fail as "that lookup didn't work". A question's own results
 * win; the file's others fill the gaps when they describe the same fixture company (slice
 * L2.20b: a file can ask at two companies, and one's clients must not stand in for the other's,
 * nor hide that company's own reads in ./companies.ts).
 */
const resultsKey = (file: string, company: string | undefined) => `${file}|${company ?? ""}`;
const fileResults = new Map<string, Record<string, unknown>>();
for (const [id, rec] of recordings) {
  const file = id.split("#")[0]!;
  const key = resultsKey(file, rec.company ?? companyForFixtureFile(`${file}.md`)?.id);
  fileResults.set(key, { ...rec.toolResults, ...fileResults.get(key) });
}

// Needs LIRA_EVAL_LIVE=1 as well, so a bare `vitest` never calls the paid model by accident.
const dry = process.env.LIRA_EVAL_DRY === "1";
const live = process.env.LIRA_EVAL_LIVE === "1" && config !== null && !dry;

if (process.env.LIRA_EVAL_LIVE === "1" && dry) {
  console.info(
    `Lira live eval dry run: ${cases.length} questions, no model calls\n${cases.map((c) => `${c.id} (${c.role})`).join("\n")}`,
  );
}

/** Spend cap: required for a live run, checked before every question. */
function capSetting(name: string): number {
  const v = Number(process.env[name]);
  if (!Number.isFinite(v) || v <= 0) {
    throw new Error(`${name} must be set to a positive number for a live run (spend cap)`);
  }
  return v;
}
const cap = live
  ? {
      maxUsd: capSetting("LIRA_EVAL_MAX_USD"),
      inPerM: capSetting("LIRA_EVAL_PRICE_IN_PER_M"),
      outPerM: capSetting("LIRA_EVAL_PRICE_OUT_PER_M"),
      maxQuestions: capSetting("LIRA_EVAL_MAX_QUESTIONS"),
    }
  : null;
if (cap && cases.length > cap.maxQuestions) {
  throw new Error(
    `${cases.length} questions selected, more than LIRA_EVAL_MAX_QUESTIONS=${cap.maxQuestions}; narrow the files`,
  );
}
let estimatedUsd = 0;
let baselineUsage: number | null = null;
let capReached = false;
// Up to four questions run at once; keep room for them under the cap.
const IN_FLIGHT_MARGIN_USD = 0.1;

/** The key's usage in dollars as the model host reports it, or null when it doesn't. */
async function hostUsage(): Promise<number | null> {
  try {
    const res = await fetch(`${config!.baseURL.replace(/\/$/, "")}/key`, {
      headers: { Authorization: `Bearer ${config!.apiKey}` },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: { usage?: unknown } };
    return typeof body.data?.usage === "number" ? body.data.usage : null;
  } catch {
    return null;
  }
}

async function spentUsd(): Promise<number> {
  const usage = await hostUsage();
  const reported = usage !== null && baselineUsage !== null ? usage - baselineUsage : 0;
  return Math.max(estimatedUsd, reported);
}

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
  beforeAll(async () => {
    baselineUsage = await hostUsage();
    console.info(
      `Lira live eval: ${cases.length} questions, cap $${cap!.maxUsd}, key usage at start ${baselineUsage ?? "not reported"}`,
    );
  });
  afterAll(async () => {
    const end = await hostUsage();
    console.info(
      `Lira live spend: estimated $${estimatedUsd.toFixed(4)}, reported ${end !== null && baselineUsage !== null ? `$${(end - baselineUsage).toFixed(4)}` : "not reported"}`,
    );
    const pass = results.filter((r) => r.pass).length;
    console.info(`Lira live pass rate ${pass}/${results.length}\n${passRates(results).join("\n")}`);
    if (process.env.LIRA_EVAL_OUT) {
      writeFileSync(process.env.LIRA_EVAL_OUT, `${JSON.stringify(results, null, 2)}\n`);
    }
  });

  for (const c of cases) {
    it(c.id, async () => {
      if (capReached || (await spentUsd()) >= cap!.maxUsd - IN_FLIGHT_MARGIN_USD) {
        capReached = true;
        console.info(`STOP ${c.id}: spend cap reached, not asked`);
        return;
      }
      const recorded = recordings.get(c.id);
      const company = recorded?.company ?? companyForFixtureFile(c.file)?.id;
      const rec: Recording = {
        source: recorded?.source ?? "seed",
        role: c.role as Recording["role"],
        audience: recorded?.audience,
        people: recorded?.people,
        question: c.request,
        company,
        modules: recorded?.modules,
        toolResults: {
          ...fileResults.get(resultsKey(c.file.replace(/\.md$/, ""), company)),
          ...recorded?.toolResults,
        },
        previews: recorded?.previews,
        rows: recorded?.rows,
        prepared: recorded?.prepared,
        cardsByInput: recorded?.cardsByInput,
        attachedImport: recorded?.attachedImport,
        steps: [],
      };
      // Worker questions run on the worker model, as in the app (slice 9.7).
      const runConfig = rec.audience === "worker" ? (workerConfig ?? config!) : config!;
      const run = await runRecorded(rec, liraModel(runConfig), hostRequestOptions(runConfig));
      estimatedUsd +=
        (run.outcome.inputTokens * cap!.inPerM + run.outcome.outputTokens * cap!.outPerM) /
        1_000_000;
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
          source: `live ${runConfig.model} ${new Date().toISOString().slice(0, 10)}`,
          steps: toRecordedSteps(run.outcome),
        });
      }
      expect(problems).toEqual([]);
    });
  }
});
