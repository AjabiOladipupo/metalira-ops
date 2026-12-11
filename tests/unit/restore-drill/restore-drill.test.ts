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
  compareCounts,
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

const DIR = path.join(process.cwd(), "scripts", "restore-drill");
const read = (file: string) => readFileSync(path.join(DIR, file), "utf8");

// Made-up refs and passwords: never a real project.
const REF_A = "aaaaaaaaaaaaaaaaaaaa";
const REF_B = "bbbbbbbbbbbbbbbbbbbb";
const pooler = (ref: string, region = "eu-west-1") =>
  `postgresql://postgres.${ref}:not-a-password@aws-0-${region}.pooler.supabase.com:5432/postgres`;
const direct = (ref: string) =>
  `postgresql://postgres:not-a-password@db.${ref}.supabase.co:5432/postgres`;

describe("restore guard (RESTORE_DB_URL must not be production)", () => {
  it("refuses the same host", () => {
    expect(restoreTargetProblem(direct(REF_A), direct(REF_A))).toMatch(
      /production project|same host/,
    );
    expect(
      restoreTargetProblem(
        "postgresql://postgres:x@example.com:5432/postgres",
        "postgresql://postgres:y@EXAMPLE.com:6543/postgres",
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
        "postgresql://postgres:x@aws-0-eu-west-1.pooler.supabase.com:5432/postgres",
      ),
    ).toMatch(/same host/);
  });

  it("accepts two projects in different regions", () => {
    expect(restoreTargetProblem(pooler(REF_A), pooler(REF_B, "eu-central-1"))).toBeNull();
  });

  it("refuses strings that are not postgres URLs", () => {
    expect(restoreTargetProblem("", pooler(REF_B))).toMatch(/PROD_DB_URL/);
    expect(restoreTargetProblem(pooler(REF_A), "https://example.com")).toMatch(/RESTORE_DB_URL/);
  });

  it("reads the project ref and never returns the password", () => {
    const target = parseDbUrl(pooler(REF_A));
    expect(target).toMatchObject({
      projectRef: REF_A,
      host: "aws-0-eu-west-1.pooler.supabase.com",
    });
    expect(JSON.stringify(target)).not.toContain("not-a-password");
    expect(parseDbUrl(direct(REF_B))?.projectRef).toBe(REF_B);
  });
});

describe("storage guard", () => {
  it("refuses the production URL as the target", () => {
    const prod = `https://${REF_A}.supabase.co`;
    expect(storageTargetProblem(prod, prod)).toMatch(/production/);
    expect(storageTargetProblem(prod, `${prod}/`)).toMatch(/production/);
    expect(storageTargetProblem(prod, `https://${REF_B}.supabase.co`)).toBeNull();
    expect(storageTargetProblem("", `https://${REF_B}.supabase.co`)).toMatch(/PROD_API_URL/);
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
    const firstConnect = text.indexOf("& psql");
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
    for (const m of dump.matchAll(/Invoke-SqlToFile '([A-Z_]+)' (.+)$/gm)) {
      expect(m[1]).toBe("PROD_DB_URL");
      expect(m[2]).toMatch(/^(\$counts|\(Join-Path \$sqlDir)/);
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
      "Invoke-SqlToFile 'RESTORE_DB_URL' (Join-Path (Join-Path $PSScriptRoot 'sql') 'isolation-probe.sql')",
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

  it("names no real project ref", () => {
    for (const file of [...ps1, "drill.ts", "storage-copy.ts", "lib.ts", "verify-key.ts"]) {
      expect(read(file), file).not.toMatch(
        /postgres\.[a-z0-9]{20}\b|https:\/\/[a-z0-9]{20}\.supabase\.co/,
      );
    }
  });
});
