/**
 * Slice 9.1, backup and restore drill: the small command-line tool the PowerShell scripts call
 * (docs/OPERATIONS.md). Run through the repo's tsx: `pnpm exec tsx scripts/restore-drill/drill.ts`.
 *
 *   filter schema|data|roles <in> <out>   edit a pg_dump file as `supabase db dump` does
 *   pg-args schema|data                   the pg_dump exclusions, one JSON array
 *   guard-db                              refuse a restore aimed at production (reads the env)
 *   guard-storage                         refuse a Storage copy aimed at production (reads the env)
 *   describe-db <ENV_NAME>                host and project ref of a connection string, no password
 *   check-dir <dir> <repoRoot>            refuse a dump folder inside the repository
 *   compare <before> <after> <copy>       the side-by-side counts table
 *   duration <seconds>                    "3 min 04 s"
 *
 * It never prints a connection string, password or key.
 */
import { createReadStream, createWriteStream, readFileSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createInterface } from "node:readline";

import {
  DATA_EXCLUDED_SCHEMAS,
  DATA_EXCLUDED_TABLES,
  SCHEMA_EXCLUDED_SCHEMAS,
  compareCounts,
  excludeSchemaArgs,
  excludeTableDataArgs,
  filterDataLine,
  filterRolesLines,
  filterSchemaLine,
  formatComparison,
  formatDuration,
  isInside,
  parseCounts,
  parseDbUrl,
  restoreTargetProblem,
  storageTargetProblem,
} from "./lib";

function fail(message: string): never {
  process.stderr.write(`REFUSED: ${message}\n`);
  process.exit(1);
}

async function filterStream(
  input: string,
  output: string,
  edit: (line: string) => string,
): Promise<number> {
  const out = createWriteStream(output, { encoding: "utf8" });
  const lines = createInterface({
    input: createReadStream(input, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  let count = 0;
  for await (const line of lines) {
    if (!out.write(`${edit(line)}\n`)) await once(out, "drain");
    count += 1;
  }
  out.end();
  await once(out, "finish");
  return count;
}

async function main(argv: string[]): Promise<void> {
  const [command, ...args] = argv;
  switch (command) {
    case "filter": {
      const [kind, input, output] = args;
      if (!kind || !input || !output) fail("usage: filter schema|data|roles <in> <out>");
      if (kind === "roles") {
        const lines = readFileSync(input, "utf8").split(/\r?\n/);
        writeFileSync(output, `${filterRolesLines(lines).join("\n")}\n`, "utf8");
      } else if (kind === "schema" || kind === "data") {
        await filterStream(input, output, kind === "schema" ? filterSchemaLine : filterDataLine);
      } else {
        fail(`unknown filter "${kind}"`);
      }
      return;
    }
    case "pg-args": {
      const [kind] = args;
      if (kind === "schema") {
        process.stdout.write(JSON.stringify(excludeSchemaArgs(SCHEMA_EXCLUDED_SCHEMAS)));
      } else if (kind === "data") {
        process.stdout.write(
          JSON.stringify([
            ...excludeSchemaArgs(DATA_EXCLUDED_SCHEMAS),
            ...excludeTableDataArgs(DATA_EXCLUDED_TABLES),
          ]),
        );
      } else {
        fail("usage: pg-args schema|data");
      }
      return;
    }
    case "guard-db": {
      const prod = process.env.PROD_DB_URL ?? "";
      const restore = process.env.RESTORE_DB_URL ?? "";
      if (!prod) fail("PROD_DB_URL is not set in this PowerShell window.");
      if (!restore) fail("RESTORE_DB_URL is not set in this PowerShell window.");
      const problem = restoreTargetProblem(prod, restore);
      if (problem) fail(problem);
      process.stdout.write("ok\n");
      return;
    }
    case "guard-storage": {
      const problem = storageTargetProblem(
        process.env.PROD_API_URL ?? "",
        process.env.RESTORE_API_URL ?? "",
      );
      if (problem) fail(problem);
      process.stdout.write("ok\n");
      return;
    }
    case "describe-db": {
      const [name] = args;
      if (!name) fail("usage: describe-db <ENV_NAME>");
      const target = parseDbUrl(process.env[name] ?? "");
      if (!target) fail(`${name} is not set or is not a postgresql:// connection string.`);
      process.stdout.write(
        `host ${target.host}, port ${target.port}, project ${target.projectRef ?? "(unknown)"}\n`,
      );
      return;
    }
    case "check-dir": {
      const [dir, root] = args;
      if (!dir || !root) fail("usage: check-dir <dir> <repoRoot>");
      if (isInside(dir, root)) {
        fail(
          "The drill folder is inside the repository. Keep the dump in a private folder outside it.",
        );
      }
      process.stdout.write("ok\n");
      return;
    }
    case "compare": {
      const [before, after, copy] = args;
      if (!before || !after || !copy) fail("usage: compare <before> <after> <copy>");
      const rows = compareCounts(
        parseCounts(readFileSync(before, "utf8")),
        parseCounts(readFileSync(after, "utf8")),
        parseCounts(readFileSync(copy, "utf8")),
      );
      process.stdout.write(`${formatComparison(rows)}\n`);
      if (rows.some((row) => row.status === "DIFFERENT" || row.status === "MISSING")) {
        process.exitCode = 2;
      }
      return;
    }
    case "duration": {
      process.stdout.write(`${formatDuration(Number(args[0] ?? 0))}\n`);
      return;
    }
    default:
      fail(`unknown command "${command ?? ""}"`);
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
