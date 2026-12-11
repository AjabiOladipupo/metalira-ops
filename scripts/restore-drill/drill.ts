/**
 * Slice 9.1, backup and restore drill: the small command-line tool the PowerShell scripts call
 * (docs/OPERATIONS.md). Run through the repo's tsx: `pnpm exec tsx scripts/restore-drill/drill.ts`.
 *
 *   filter schema|data|roles <in> <out>   edit a pg_dump file as `supabase db dump` does
 *   pg-args schema|data                   the pg_dump exclusions, one JSON array
 *   guard-db                              refuse a restore aimed at production (reads the env)
 *   guard-prod-db                         refuse an unusable PROD_DB_URL (step 1)
 *   guard-storage                         refuse a Storage copy aimed at production (reads the env)
 *   guard-tls                             require verify-full with Supabase's CA
 *   describe-db <ENV_NAME>                the region of a connection string (never the ref)
 *   ref-of <ENV_NAME>                     the project ref, for step 2's typed confirmation
 *   check-dir <dir> <repoRoot>            refuse a dump folder inside the repo or OneDrive
 *   compare <before> <after> <copy>       the side-by-side counts table
 *   duration <seconds>                    "3 min 04 s"
 *
 * It never prints a connection string, password or key.
 */
import {
  createReadStream,
  createWriteStream,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { createInterface } from "node:readline";

import {
  DATA_EXCLUDED_SCHEMAS,
  DATA_EXCLUDED_TABLES,
  SCHEMA_EXCLUDED_SCHEMAS,
  compareCounts,
  dbUrlProblem,
  drillDirProblem,
  excludeSchemaArgs,
  excludeTableDataArgs,
  filterDataLine,
  filterRolesLines,
  filterSchemaLine,
  formatComparison,
  formatDuration,
  isLoopback,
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
      const problem = restoreTargetProblem(
        process.env.PROD_DB_URL ?? "",
        process.env.RESTORE_DB_URL ?? "",
      );
      if (problem) fail(problem);
      process.stdout.write("ok\n");
      return;
    }
    case "guard-prod-db": {
      // Step 1 needs only production; its string must still be usable and name a project.
      const problem = dbUrlProblem("PROD_DB_URL", process.env.PROD_DB_URL ?? "");
      if (problem) fail(problem);
      if (!parseDbUrl(process.env.PROD_DB_URL ?? "")?.projectRef) {
        fail(
          "PROD_DB_URL names no Supabase project (use the Session pooler string, postgres.<ref>).",
        );
      }
      process.stdout.write("ok\n");
      return;
    }
    case "guard-storage": {
      const problem = storageTargetProblem({
        prodApiUrl: process.env.PROD_API_URL ?? "",
        restoreApiUrl: process.env.RESTORE_API_URL ?? "",
        prodDbUrl: process.env.PROD_DB_URL ?? "",
        restoreDbUrl: process.env.RESTORE_DB_URL ?? "",
      });
      if (problem) fail(problem);
      process.stdout.write("ok\n");
      return;
    }
    case "guard-tls": {
      // verify-full with Supabase's CA, or (local rehearsal only) no TLS on loopback stacks.
      const mode = process.env.PGSSLMODE ?? "";
      const urls = ["PROD_DB_URL", "RESTORE_DB_URL"]
        .map((name) => parseDbUrl(process.env[name] ?? ""))
        .filter((target): target is NonNullable<typeof target> => target !== null);
      if (mode === "disable") {
        if (urls.some((target) => !isLoopback(target.host))) {
          fail(
            "PGSSLMODE=disable is only for a local rehearsal. Close this window and open a new one.",
          );
        }
      } else {
        if (mode !== "verify-full") fail("PGSSLMODE must be verify-full.");
        const ca = process.env.PGSSLROOTCERT ?? "";
        if (!ca || !existsSync(ca) || !/BEGIN CERTIFICATE/.test(readFileSync(ca, "utf8"))) {
          fail(
            "Supabase's CA certificate was not found. Download it (docs/OPERATIONS.md, 'Supabase's certificate') and run 0-set-variables.ps1 again.",
          );
        }
      }
      process.stdout.write("ok\n");
      return;
    }
    case "describe-db": {
      // Region only: never the project ref (the check report is pasted into chat).
      const [name] = args;
      if (!name) fail("usage: describe-db <ENV_NAME>");
      const target = parseDbUrl(process.env[name] ?? "");
      if (!target) fail(`${name} is not set or is not a postgresql:// connection string.`);
      process.stdout.write(`region ${target.region}\n`);
      return;
    }
    case "ref-of": {
      // For the typed confirmation in step 2 only; shown on the owner's screen, never saved.
      const [name] = args;
      if (!name) fail("usage: ref-of <ENV_NAME>");
      const ref = parseDbUrl(process.env[name] ?? "")?.projectRef;
      if (!ref) fail(`${name} names no project.`);
      process.stdout.write(`${ref}\n`);
      return;
    }
    case "check-dir": {
      const [dir, root] = args;
      if (!dir || !root) fail("usage: check-dir <dir> <repoRoot>");
      const problem = drillDirProblem(dir, root, [
        process.env.OneDrive,
        process.env.OneDriveCommercial,
      ]);
      if (problem) fail(problem);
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
