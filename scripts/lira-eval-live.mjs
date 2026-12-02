// `pnpm lira:eval:live`: runs Lira's fixture questions against the real model (never in CI).
// Sets LIRA_EVAL_LIVE=1, which tests/lira-live/live.test.ts needs besides the three
// LIRA_MODEL_* variables, so a bare `vitest` never calls the paid model by accident.
// Pass vitest options after `--`, for example `pnpm lira:eval:live -- -t clients`.
import { spawnSync } from "node:child_process";

const result = spawnSync(
  "pnpm",
  ["exec", "vitest", "run", "--project", "lira-live", ...process.argv.slice(2)],
  {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, LIRA_EVAL_LIVE: "1" },
  },
);
process.exit(result.status ?? 1);
