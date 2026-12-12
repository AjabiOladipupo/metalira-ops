/**
 * Slice 9.1, backup and restore drill (docs/OPERATIONS.md, scripts/restore-drill/). The scripts
 * run on the owner's PC against hosted projects, so CI checks their logic offline: the dump
 * filters, the "never production" guards, the counts comparison, and the scripts' text (the
 * host guard comes before any connection, cron jobs and HTTP triggers are turned off, the SQL
 * run on production is read-only, and no secret is ever printed).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  DATA_EXCLUDED_SCHEMAS,
  DATA_EXCLUDED_TABLES,
  SCHEMA_EXCLUDED_SCHEMAS,
  MARKER_BUCKET,
  MARKER_SCHEMA,
  compareCounts,
  drillDirProblem,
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
} from "../../../scripts/restore-drill/lib";
import { markerProblem, type ReadOnlyStorage } from "../../../scripts/restore-drill/storage-copy";

const DIR = path.join(process.cwd(), "scripts", "restore-drill");
const read = (file: string) => readFileSync(path.join(DIR, file), "utf8");

// Made-up refs: never a real project. Connection strings hold no password (0-set-variables.ps1).
const REF_A = "aaaaaaaaaaaaaaaaaaaa";
const REF_B = "bbbbbbbbbbbbbbbbbbbb";
const REF_C = "cccccccccccccccccccc";
const pooler = (ref: string, region = "eu-west-1") =>
  `postgresql://postgres.${ref}@aws-0-${region}.pooler.supabase.com:5432/postgres`;
const direct = (ref: string) => `postgresql://postgres@db.${ref}.supabase.co:5432/postgres`;
const api = (ref: string) => `https://${ref}.supabase.co`;

describe("restore guard (RESTORE_DB_URL must not be production)", () => {
  it("refuses the same host", () => {
    expect(restoreTargetProblem(direct(REF_A), direct(REF_A))).toMatch(/production project/);
    expect(
      restoreTargetProblem(
        "postgresql://postgres.aaaaaaaaaaaaaaaaaaaa@example.com:5432/postgres",
        "postgresql://postgres.bbbbbbbbbbbbbbbbbbbb@EXAMPLE.com:6543/postgres",
      ),
    ).toMatch(/same host/);
  });

  it("refuses the same project ref, whatever the host", () => {
    expect(restoreTargetProblem(pooler(REF_A), direct(REF_A))).toMatch(/production project/);
    expect(restoreTargetProblem(pooler(REF_A), pooler(REF_A, "eu-central-1"))).toMatch(
      /production project/,
    );
  });

  it("accepts two projects on the same shared pooler host only with two different refs", () => {
    expect(restoreTargetProblem(pooler(REF_A), pooler(REF_B))).toBeNull();
    expect(
      restoreTargetProblem(
        pooler(REF_A),
        "postgresql://postgres@aws-0-eu-west-1.pooler.supabase.com:5432/postgres",
      ),
    ).toMatch(/names no Supabase project/);
  });

  it("accepts two projects in different regions", () => {
    expect(restoreTargetProblem(pooler(REF_A), pooler(REF_B, "eu-central-1"))).toBeNull();
  });

  it("refuses a restore side with no project, or refs that disagree or match production", () => {
    expect(
      restoreTargetProblem(pooler(REF_A), "postgresql://postgres@example.com:5432/postgres"),
    ).toMatch(/names no Supabase project/);
    // User ref and host ref disagree on either side.
    const mixed = (user: string, host: string) =>
      `postgresql://postgres.${user}@db.${host}.supabase.co:5432/postgres`;
    expect(restoreTargetProblem(pooler(REF_A), mixed(REF_B, REF_C))).toMatch(
      /two different projects/,
    );
    expect(restoreTargetProblem(mixed(REF_A, REF_C), pooler(REF_B))).toMatch(
      /two different projects/,
    );
    // Any restore ref equal to any production ref.
    expect(restoreTargetProblem(direct(REF_A), mixed(REF_A, REF_A))).toMatch(/production project/);
  });

  it("refuses a connection string that still holds a password", () => {
    const withPassword = `postgresql://postgres.${REF_B}:secret@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`;
    expect(restoreTargetProblem(pooler(REF_A), withPassword)).toMatch(/still holds the password/);
    expect(restoreTargetProblem(withPassword.replace(REF_B, REF_C), pooler(REF_B))).toMatch(
      /still holds the password/,
    );
  });

  it("accepts two local rehearsal stacks only on different ports", () => {
    const local = (port: number) => `postgresql://postgres@127.0.0.1:${port}/postgres`;
    expect(restoreTargetProblem(local(57322), local(56322))).toBeNull();
    expect(restoreTargetProblem(local(57322), local(57322))).toMatch(/production project/);
  });

  it("refuses strings that are not postgres URLs", () => {
    expect(restoreTargetProblem("", pooler(REF_B))).toMatch(/PROD_DB_URL/);
    expect(restoreTargetProblem(pooler(REF_A), "https://example.com")).toMatch(/RESTORE_DB_URL/);
  });

  it("reads the refs and the region, never a password", () => {
    const target = parseDbUrl(pooler(REF_A, "eu-central-1"));
    expect(target).toMatchObject({
      projectRef: REF_A,
      userRef: REF_A,
      hostRef: null,
      region: "eu-central-1",
      hasPassword: false,
    });
    expect(parseDbUrl(direct(REF_B))).toMatchObject({ projectRef: REF_B, region: "direct" });
    const withPassword = parseDbUrl(pooler(REF_A).replace(`${REF_A}@`, `${REF_A}:not-a-password@`));
    expect(withPassword?.hasPassword).toBe(true);
    expect(JSON.stringify(withPassword)).not.toContain("not-a-password");
  });
});

describe("storage guard", () => {
  const ok = {
    prodApiUrl: api(REF_A),
    restoreApiUrl: api(REF_B),
    prodDbUrl: pooler(REF_A),
    restoreDbUrl: pooler(REF_B, "eu-central-1"),
  };

  it("accepts each project URL with its own database", () => {
    expect(storageTargetProblem(ok)).toBeNull();
  });

  it("refuses swapped project URLs", () => {
    expect(
      storageTargetProblem({ ...ok, prodApiUrl: ok.restoreApiUrl, restoreApiUrl: ok.prodApiUrl }),
    ).toMatch(/swapped/);
    expect(storageTargetProblem({ ...ok, restoreApiUrl: api(REF_C) })).toMatch(/swapped/);
  });

  it("refuses swapped or equal database strings", () => {
    expect(
      storageTargetProblem({ ...ok, prodDbUrl: ok.restoreDbUrl, restoreDbUrl: ok.prodDbUrl }),
    ).toMatch(/swapped/);
    expect(storageTargetProblem({ ...ok, restoreDbUrl: ok.prodDbUrl })).toMatch(/production/);
  });

  it("refuses the production URL as the target", () => {
    expect(storageTargetProblem({ ...ok, restoreApiUrl: api(REF_A) })).toMatch(/production/);
    expect(storageTargetProblem({ ...ok, restoreApiUrl: `${api(REF_A)}/` })).toMatch(/production/);
    expect(storageTargetProblem({ ...ok, prodApiUrl: "" })).toMatch(/PROD_API_URL/);
  });

  it("allows local project URLs only with local databases", () => {
    expect(
      storageTargetProblem({
        prodApiUrl: "http://127.0.0.1:57321",
        restoreApiUrl: "http://127.0.0.1:56321",
        prodDbUrl: "postgresql://postgres@127.0.0.1:57322/postgres",
        restoreDbUrl: "postgresql://postgres@127.0.0.1:56322/postgres",
      }),
    ).toBeNull();
    expect(
      storageTargetProblem({
        ...ok,
        prodApiUrl: "http://127.0.0.1:57321",
        restoreApiUrl: "http://127.0.0.1:56321",
      }),
    ).toMatch(/local/i);
  });
});

describe("storage marker", () => {
  const storage = (buckets: string[]): ReadOnlyStorage => ({
    listBuckets: () => Promise.resolve([]),
    hasBucket: (id) => Promise.resolve(buckets.includes(id)),
    listFiles: () => Promise.resolve([]),
    download: () => Promise.reject(new Error("not used")),
  });

  it("copies only into the marked copy, from an unmarked source", async () => {
    expect(await markerProblem(storage([]), storage([MARKER_BUCKET]))).toBeNull();
    expect(await markerProblem(storage([MARKER_BUCKET]), storage([]))).toMatch(/swapped/);
    expect(await markerProblem(storage([]), storage([]))).toMatch(/no restore-drill marker/);
    expect(await markerProblem(storage([MARKER_BUCKET]), storage([MARKER_BUCKET]))).toMatch(
      /source has the restore-drill marker/,
    );
  });

  it("is made on the copy in the restore transaction and never counted", () => {
    const marker = read("sql/marker.sql");
    expect(marker).toContain(`'${MARKER_BUCKET}'`);
    expect(marker).toContain(`create schema if not exists ${MARKER_SCHEMA}`);
    expect(read("counts.sql")).toContain(`id <> '${MARKER_BUCKET}'`);
    expect(read("counts.sql")).not.toMatch(/restore_drill/);
  });
});

describe("dump folder", () => {
  it("is never inside the repository", () => {
    expect(isInside("C:\\Users\\me\\metalira-ops\\dump", "C:\\Users\\me\\metalira-ops")).toBe(true);
    expect(isInside("C:/Users/me/METALIRA-OPS", "C:\\Users\\me\\metalira-ops\\")).toBe(true);
    expect(isInside("C:\\Users\\me\\metalira-drill", "C:\\Users\\me\\metalira-ops")).toBe(false);
    expect(isInside("C:\\Users\\me\\metalira-ops-drill", "C:\\Users\\me\\metalira-ops")).toBe(
      false,
    );
  });

  it("is never inside OneDrive", () => {
    const repo = "C:\\Users\\me\\metalira-ops";
    const oneDrive = "C:\\Users\\me\\OneDrive";
    expect(drillDirProblem("C:\\Users\\me\\OneDrive\\drill", repo, [oneDrive, undefined])).toMatch(
      /OneDrive/,
    );
    expect(
      drillDirProblem("D:\\Work\\OneDrive - Company\\drill", repo, [
        undefined,
        "D:\\Work\\OneDrive - Company",
      ]),
    ).toMatch(/OneDrive/);
    expect(drillDirProblem("C:\\Users\\me\\metalira-drill", repo, [oneDrive, ""])).toBeNull();
    expect(drillDirProblem(`${repo}\\drill`, repo, [])).toMatch(/repository/);
  });
});

describe("dump filters (as supabase db dump)", () => {
  it("makes the schema restorable into a new project", () => {
    expect(filterSchemaLine('CREATE SCHEMA "private";')).toBe(
      'CREATE SCHEMA IF NOT EXISTS "private";',
    );
    expect(filterSchemaLine('CREATE TABLE "public"."workers" (')).toBe(
      'CREATE TABLE IF NOT EXISTS "public"."workers" (',
    );
    expect(filterSchemaLine('CREATE FUNCTION "private"."f"() RETURNS void')).toBe(
      'CREATE OR REPLACE FUNCTION "private"."f"() RETURNS void',
    );
    for (const line of [
      "\\restrict abc",
      'CREATE EVENT TRIGGER "pgrst_ddl_watch" ON "ddl_command_end"',
      "         WHEN TAG IN ('CREATE EXTENSION')",
      '   EXECUTE FUNCTION "extensions"."grant_pg_cron_access"();',
      'ALTER EVENT TRIGGER "pgrst_ddl_watch" OWNER TO "supabase_admin";',
      "CREATE PUBLICATION \"supabase_realtime\" WITH (publish = 'insert');",
      'GRANT USAGE ON SCHEMA "auth" TO "postgres";',
      'REVOKE ALL ON FUNCTION "extensions"."f"() FROM PUBLIC;',
      "SET transaction_timeout = 0;",
      'ALTER FUNCTION "public"."f"() OWNER TO "supabase_admin";',
      "COMMENT ON EXTENSION \"pg_cron\" IS 'x';",
    ]) {
      expect(filterSchemaLine(line)).toBe(`-- ${line}`);
    }
    // App grants and owners stay.
    expect(filterSchemaLine('GRANT ALL ON TABLE "public"."workers" TO "authenticated";')).toBe(
      'GRANT ALL ON TABLE "public"."workers" TO "authenticated";',
    );
    expect(filterSchemaLine('ALTER TABLE "public"."workers" OWNER TO "postgres";')).toBe(
      'ALTER TABLE "public"."workers" OWNER TO "postgres";',
    );
  });

  it("changes only psql restrict lines in the data", () => {
    expect(filterDataLine("\\restrict key")).toBe("-- \\restrict key");
    expect(filterDataLine("\\unrestrict key")).toBe("-- \\unrestrict key");
    expect(filterDataLine("1\tSome\\tvalue")).toBe("1\tSome\\tvalue");
    expect(filterDataLine("\\.")).toBe("\\.");
  });

  it("never creates or alters Supabase's reserved roles", () => {
    const out = filterRolesLines([
      'CREATE ROLE "anon";',
      'ALTER ROLE "anon" WITH NOSUPERUSER INHERIT NOCREATEROLE;',
      'ALTER ROLE "authenticated" SET "statement_timeout" TO \'8s\';',
      'CREATE ROLE "supabase_storage_admin";',
      'CREATE ROLE "report_reader";',
      'ALTER ROLE "report_reader" WITH NOSUPERUSER INHERIT NOREPLICATION LOGIN;',
      'GRANT "postgres" TO "cli_login_postgres" WITH INHERIT FALSE GRANTED BY "supabase_admin";',
      'GRANT SET ON PARAMETER "session_replication_role" TO "postgres";',
      'GRANT SET ON PARAMETER "session_replication_role" TO "postgres";',
    ]);
    expect(out).toEqual([
      '-- CREATE ROLE "anon";',
      '-- ALTER ROLE "anon" WITH INHERIT NOCREATEROLE;',
      'ALTER ROLE "authenticated" SET "statement_timeout" TO \'8s\';',
      '-- CREATE ROLE "supabase_storage_admin";',
      'CREATE ROLE "report_reader";',
      'ALTER ROLE "report_reader" WITH INHERIT LOGIN;',
      '-- GRANT "postgres" TO "cli_login_postgres" WITH INHERIT FALSE GRANTED BY "supabase_admin";',
      '-- GRANT SET ON PARAMETER "session_replication_role" TO "postgres";',
    ]);
  });

  it("leaves Supabase's schemas out of the schema and replays no HTTP or cron rows", () => {
    for (const schema of ["auth", "storage", "cron", "extensions", "supabase_migrations"]) {
      expect(SCHEMA_EXCLUDED_SCHEMAS).toContain(schema);
    }
    for (const schema of ["net", "supabase_functions", "cron", "supabase_migrations"]) {
      expect(DATA_EXCLUDED_SCHEMAS).toContain(schema);
    }
    expect(DATA_EXCLUDED_SCHEMAS).not.toContain("auth");
    expect(DATA_EXCLUDED_SCHEMAS).not.toContain("storage");
    for (const table of [
      "auth.sessions",
      "auth.refresh_tokens",
      "auth.one_time_tokens",
      "storage.migrations",
    ]) {
      expect(DATA_EXCLUDED_TABLES).toContain(table);
    }
    expect(DATA_EXCLUDED_TABLES).not.toContain("auth.users");
    expect(DATA_EXCLUDED_TABLES).not.toContain("auth.identities");
  });

  it("passes table exclusions without quotes (Windows PowerShell 5.1 mangles them)", () => {
    expect(excludeTableDataArgs(["auth.sessions"])).toEqual(["--exclude-table-data=auth.sessions"]);
    expect(excludeTableDataArgs(DATA_EXCLUDED_TABLES).join(" ")).not.toContain('"');
  });
});

describe("counts comparison", () => {
  const before = parseCounts(
    "table.public.workers|10\nmigrations.latest|20261212090000\ncron.active|7\n",
  );
  const after = parseCounts(
    "table.public.workers|12\nmigrations.latest|20261212090000\ncron.active|7\n",
  );

  it("marks same, within, expected, different and missing", () => {
    const copy = parseCounts(
      "table.public.workers|11\nmigrations.latest|20261212090000\ncron.active|0\nauth.users|3\n",
    );
    const rows = compareCounts(before, after, copy);
    const status = Object.fromEntries(rows.map((row) => [row.key, row.status]));
    expect(status).toEqual({
      "auth.users": "MISSING",
      "cron.active": "expected",
      "migrations.latest": "same",
      "table.public.workers": "within",
    });
    expect(compareCounts(before, after, parseCounts("table.public.workers|13"))[2]?.status).toBe(
      "DIFFERENT",
    );
    expect(compareCounts(before, after, parseCounts("cron.active|1"))[0]?.status).toBe("DIFFERENT");
  });

  it("prints a verdict", () => {
    const ok = formatComparison(
      compareCounts(
        before,
        before,
        parseCounts("table.public.workers|10\nmigrations.latest|20261212090000\ncron.active|0"),
      ),
    );
    expect(ok).toContain("Result: all 3 counts agree");
    const bad = formatComparison(
      compareCounts(before, before, parseCounts("table.public.workers|9")),
    );
    expect(bad).toContain("DO NOT agree");
  });

  it("formats durations", () => {
    expect(formatDuration(12)).toBe("12 s");
    expect(formatDuration(184)).toBe("3 min 04 s");
    expect(formatDuration(3725)).toBe("1 h 02 min 05 s");
  });
});

describe("the drill scripts", () => {
  const ps1 = readdirSync(DIR).filter((file) => file.endsWith(".ps1"));

  it("has the variables step and the four numbered steps", () => {
    expect(ps1.sort()).toEqual([
      "0-set-variables.ps1",
      "1-dump.ps1",
      "2-restore.ps1",
      "3-storage-copy.ps1",
      "4-check.ps1",
      "5-verify-key.ps1",
      "common.ps1",
    ]);
  });

  it("runs the host guard and the empty check before the restore writes anything", () => {
    const text = read("2-restore.ps1");
    const guard = text.indexOf("Invoke-DrillTool @('guard-db')");
    const firstConnect = text.indexOf("Invoke-SqlValue 'RESTORE'");
    const restore = text.indexOf("'--single-transaction'");
    expect(guard).toBeGreaterThan(0);
    expect(firstConnect).toBeGreaterThan(guard);
    expect(text.indexOf("to_regclass('public.organisations')")).toBeLessThan(restore);
    expect(text.indexOf("Read-Host")).toBeLessThan(restore);
    // The restore connects only with RESTORE_DB_URL.
    expect(text).toContain("$url = $env:RESTORE_DB_URL");
    expect(text).not.toMatch(/--dbname=\$env:PROD_DB_URL/);
  });

  it("turns off every cron job and HTTP trigger inside the restore transaction", () => {
    const text = read("2-restore.ps1");
    const order = [
      "Join-Path $sql 'always-triggers-off.sql'",
      "Join-Path $dir 'data.sql'",
      "Join-Path $sql 'always-triggers-on.sql'",
      "Join-Path $sql 'marker.sql'",
      "Join-Path $dir 'cron-restore.sql'",
      "'-f', $disable",
    ].map((needle) => text.indexOf(needle));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).toContain("select count(*) from cron.job where active");

    const disable = read("sql/disable-side-effects.sql");
    expect(disable).toMatch(/cron\.alter_job\(job_id := r\.jobid, active := false\)/);
    expect(disable).toMatch(/disable trigger/);
    expect(disable).toMatch(/net\\\.http_/);
    expect(read("sql/cron-restore.sql")).toMatch(
      /cron\.alter_job\(job_id := cron\.schedule\(.*active := false\)/,
    );
  });

  it("runs only read-only SQL on production", () => {
    const dump = read("1-dump.ps1");
    expect(dump).not.toMatch(/\$env:RESTORE_|Invoke-SqlToFile .RESTORE/);
    const sqlFiles = [...dump.matchAll(/\$sqlDir '([a-z-]+\.sql)'/g)].map((m) => m[1]);
    expect(new Set(sqlFiles)).toEqual(new Set(["extras.sql", "cron-jobs.sql", "cron-restore.sql"]));
    // Every psql call on production goes through Invoke-SqlToFile with one of those or counts.sql.
    for (const m of dump.matchAll(/Invoke-(?:SqlToFile|SqlValue|Pg) '([A-Z_]+)' (.+)$/gm)) {
      expect(m[1]).toBe("PROD");
      expect(m[2]).toMatch(/^(\$counts|\(Join-Path \$sqlDir)|'pg_dump|'pg_dumpall/);
    }
    expect(dump).not.toMatch(/& psql|Invoke-Native 'psql'/);
    for (const file of [
      "counts.sql",
      "sql/extras.sql",
      "sql/cron-jobs.sql",
      "sql/cron-restore.sql",
    ]) {
      const text = read(file);
      expect(text, file).toContain("set session characteristics as transaction read only;");
      expect(text, file).toContain("begin read only;");
      expect(text.trimEnd().endsWith("rollback;"), file).toBe(true);
      expect(text, file).not.toMatch(
        /^\s*(commit|insert|update|delete|create|alter|drop|truncate)\b/im,
      );
    }
    expect(read("sql/isolation-probe.sql").trimEnd().endsWith("rollback;")).toBe(true);
    expect(read("4-check.ps1")).toContain(
      "Invoke-SqlToFile 'RESTORE' (Join-Path (Join-Path $PSScriptRoot 'sql') 'isolation-probe.sql')",
    );
  });

  it("never prints, logs or stores a connection string or key", () => {
    const secrets = /\$env:(PROD|RESTORE)_(DB_URL|SECRET_KEY|API_URL)|\$url\b/;
    const output =
      /Write-(Host|Note|Done|Step|Output|Verbose|Warning)|Stop-Drill|Out-File|Add-Content|Set-Content|Start-Transcript|\becho\b/;
    for (const file of ps1) {
      read(file)
        .split(/\r?\n/)
        .forEach((line, i) => {
          if (output.test(line)) expect(secrets.test(line), `${file}:${i + 1}`).toBe(false);
        });
      expect(read(file)).not.toContain("Start-Transcript");
    }
    for (const file of ["drill.ts", "storage-copy.ts", "lib.ts", "verify-key.ts"]) {
      const text = read(file);
      expect(text, file).not.toMatch(/console\./);
      text.split(/\r?\n/).forEach((line, i) => {
        if (/stdout\.write|stderr\.write/.test(line)) {
          expect(line, `${file}:${i + 1}`).not.toMatch(/process\.env|Key\b|prodUrl|restoreUrl/);
        }
      });
    }
  });

  it("always guards production and checks the marker before the probe (review M2)", () => {
    const check = read("4-check.ps1");
    expect(check).toContain("Assert-Env @('PROD_DB_URL', 'RESTORE_DB_URL', 'RESTORE_DB_PASSWORD')");
    const guard = check.indexOf("Invoke-DrillTool @('guard-db')");
    const marker = check.indexOf("Test-Marker 'RESTORE'");
    const probe = check.indexOf("'isolation-probe.sql'");
    expect(guard).toBeGreaterThan(0);
    expect(check).not.toMatch(/if \(\$env:PROD_DB_URL\)/);
    expect(marker).toBeGreaterThan(guard);
    expect(probe).toBeGreaterThan(marker);
    expect(read("sql/isolation-probe.sql")).toContain(
      "to_regclass('restore_drill.marker') is null",
    );
  });

  it("keeps database passwords off command lines (review M3)", () => {
    const common = read("common.ps1");
    expect(common).toMatch(/\$env:PGPASSWORD = \$password\s+try \{/);
    expect(common).toMatch(/finally \{\s+Remove-Item Env:PGPASSWORD/);
    for (const file of ps1) {
      const text = read(file);
      expect(text, file).not.toMatch(/& (psql|pg_dump|pg_dumpall) [^\n]*--dbname/);
      expect(text, file).not.toMatch(/--dbname=\$env:/);
    }
    const setVars = read("0-set-variables.ps1");
    // The stored string is scheme + user + host only: whatever sat between ':' and '@'
    // (a placeholder or a pasted real password) is never kept.
    expect(setVars).toContain('$url = "$scheme$user@$rest"');
    expect(setVars).toContain("[Environment]::SetEnvironmentVariable($Name, $url, 'Process')");
    expect(setVars).not.toMatch(/SetEnvironmentVariable\(\$Name, \$template/);
    // The Direct connection (IPv6) is refused with a pointer to the Session pooler.
    expect(setVars).toContain("^db\\.[a-z0-9]+\\.supabase\\.co");
    expect(setVars).toContain(
      "[Environment]::SetEnvironmentVariable($PasswordName, $password, 'Process')",
    );
    // Every pg tool call goes through Invoke-Pg.
    for (const file of ["1-dump.ps1", "2-restore.ps1"]) {
      expect(read(file), file).not.toMatch(/Invoke-Native/);
    }
  });

  it("runs psql with terse errors on the copy and production (review L1)", () => {
    expect(read("2-restore.ps1")).toContain("'-v', 'VERBOSITY=terse', '-v', 'SHOW_CONTEXT=never'");
    expect(read("common.ps1")).toContain("'-v', 'VERBOSITY=terse', '-v', 'SHOW_CONTEXT=never'");
  });

  it("blanks auth tokens and pauses replica triggers on the copy (review L2, L9)", () => {
    const disable = read("sql/disable-side-effects.sql");
    for (const column of [
      "confirmation_token",
      "recovery_token",
      "email_change_token_new",
      "email_change_token_current",
      "reauthentication_token",
      "phone_change_token",
    ]) {
      expect(disable).toContain(`'${column}'`);
    }
    expect(disable).toMatch(/for v_round in 1\.\.5 loop/);
    expect(read("sql/always-triggers-off.sql")).toContain("t.tgenabled in ('A', 'R')");
    expect(read("sql/always-triggers-on.sql")).toContain("when 'R' then 'replica'");
    expect(read("sql/isolation-probe.sql")).toContain("isolation.table.%s|own %s, seen %s");
  });

  it("verifies TLS with Supabase's CA (review L3)", () => {
    expect(read("common.ps1")).toContain("$env:PGSSLMODE = 'verify-full'");
    expect(read("verify-key.ts")).toContain("rejectUnauthorized: true");
    expect(read("verify-key.ts")).not.toContain("rejectUnauthorized: false");
    expect(read("drill.ts")).toContain('if (mode !== "verify-full") fail(');
  });

  it("keeps the project ref out of the report (review L6)", () => {
    expect(read("4-check.ps1")).toContain(
      "\"Copy: restore project, $(Invoke-DrillTool @('describe-db', 'RESTORE_DB_URL'))\"",
    );
    expect(read("drill.ts")).toContain("process.stdout.write(`region ${target.region}\\n`);");
  });

  it("names no real project ref", () => {
    for (const file of [...ps1, "drill.ts", "storage-copy.ts", "lib.ts", "verify-key.ts"]) {
      expect(read(file), file).not.toMatch(
        /postgres\.[a-z0-9]{20}\b|https:\/\/[a-z0-9]{20}\.supabase\.co/,
      );
    }
  });
});
