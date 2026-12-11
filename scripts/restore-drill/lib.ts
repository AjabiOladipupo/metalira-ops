/**
 * Slice 9.1, backup and restore drill (docs/OPERATIONS.md). Pure helpers shared by the drill's
 * command-line tool (`drill.ts`) and its unit tests (`tests/unit/restore-drill/`).
 *
 * The dump filters repeat what `supabase db dump` does around `pg_dump` (Supabase CLI 3.1.0, the
 * version in package.json): the same excluded schemas, reserved roles and line edits. The CLI
 * needs Docker; the drill runs PostgreSQL 17's own `pg_dump` on Windows instead, so these filters
 * give the same files without it.
 *
 * Nothing here reads a secret, opens a connection or prints a connection string.
 */

// ------------------------------------------------------------------------------------------------
// Schemas, tables and roles (Supabase CLI 3.1.0, `supabase db dump`)
// ------------------------------------------------------------------------------------------------

/**
 * Schemas left out of the schema dump: Supabase manages them, and a new project already has
 * them. App objects inside `auth` and `storage` (our triggers on `auth.users`, our policies on
 * `storage.objects`) are dumped apart by `sql/extras.sql`.
 */
export const SCHEMA_EXCLUDED_SCHEMAS: readonly string[] = [
  "information_schema",
  "pg_*",
  "_analytics",
  "_realtime",
  "_supavisor",
  "auth",
  "etl",
  "extensions",
  "pgbouncer",
  "realtime",
  "storage",
  "supabase_functions",
  "supabase_migrations",
  "cron",
  "dbdev",
  "graphql",
  "graphql_public",
  "net",
  "pgmq",
  "pgsodium",
  "pgsodium_masks",
  "pgtle",
  "repack",
  "tiger",
  "tiger_data",
  "timescaledb_*",
  "_timescaledb_*",
  "topology",
  "vault",
];

/**
 * Schemas left out of the data dump. The CLI's list, plus three of the drill's own:
 * `net` and `supabase_functions` (queued outbound HTTP calls and database-webhook history must
 * never be replayed from a copy, and a new project may not have those schemas at all) and
 * `cron` (Supabase gives the `postgres` role only SELECT on `cron.job`, so its rows cannot be
 * loaded; 1-dump.ps1 writes `cron-restore.sql` instead, which schedules each job again through
 * pg_cron's own functions and turns it off in the same transaction).
 */
export const DATA_EXCLUDED_SCHEMAS: readonly string[] = [
  "information_schema",
  "pg_*",
  "graphql",
  "graphql_public",
  "pgsodium",
  "pgsodium_masks",
  "pgtle",
  "repack",
  "tiger",
  "tiger_data",
  "timescaledb_*",
  "_timescaledb_*",
  "topology",
  "vault",
  "etl",
  "extensions",
  "pgbouncer",
  "realtime",
  "supabase_migrations",
  "_analytics",
  "_realtime",
  "_supavisor",
  "net",
  "supabase_functions",
  "cron",
];

/**
 * Tables whose rows stay out of the data dump. The first five are the CLI's and Supabase's
 * documented ones. The rest are the drill's: signed-in sessions, refresh
 * tokens, sign-in links and the sign-in log, so that no production token, link or address is
 * copied. People sign in again on a restored project with their password or an emailed link.
 */
export const DATA_EXCLUDED_TABLES: readonly string[] = [
  "auth.schema_migrations",
  "storage.migrations",
  "supabase_functions.migrations",
  "storage.buckets_vectors",
  "storage.vector_indexes",
  "auth.sessions",
  "auth.refresh_tokens",
  "auth.mfa_amr_claims",
  "auth.mfa_challenges",
  "auth.one_time_tokens",
  "auth.flow_state",
  "auth.audit_log_entries",
];

/** Roles Supabase creates and owns on every project; the roles dump never creates or alters them. */
export const RESERVED_ROLES: readonly string[] = [
  "anon",
  "authenticated",
  "authenticator",
  "cli_login_.*",
  "dashboard_user",
  "pgbouncer",
  "postgres",
  "service_role",
  "supabase_.*",
  "pgsodium_keyholder",
  "pgsodium_keymaker",
  "pgsodium_keyiduser",
  "pgtle_admin",
];

/** Role settings the roles dump may still set on a reserved role. */
export const ALLOWED_ROLE_CONFIGS: readonly string[] = [
  "pgaudit.*",
  "pgrst.*",
  "session_replication_role",
  "statement_timeout",
  "track_io_timing",
];

/** The app's own schemas (supabase/migrations): every table in them is counted by `counts.sql`. */
export const APP_SCHEMAS: readonly string[] = ["public", "private"];

/** `pg_dump` arguments for one list of schema patterns, as `--exclude-schema=<pattern>` each. */
export function excludeSchemaArgs(schemas: readonly string[]): string[] {
  return schemas.map((schema) => `--exclude-schema=${schema}`);
}

/**
 * `pg_dump` arguments for the tables whose rows stay out of the data dump. Every name is
 * lowercase, so no quotes are needed (Windows PowerShell 5.1 mangles quotes in native arguments).
 */
export function excludeTableDataArgs(tables: readonly string[]): string[] {
  return tables.map((table) => `--exclude-table-data=${table}`);
}

// ------------------------------------------------------------------------------------------------
// Line filters (the CLI's sed and awk steps)
// ------------------------------------------------------------------------------------------------

const comment = (line: string) => `-- ${line}`;

/** psql 17.6+ writes `\restrict <key>` and `\unrestrict <key>` lines; the drill comments them out. */
const RESTRICT = /^\\(un)?restrict /;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The CLI's excluded-schema list as a regex alternation (`pg_*` becomes `pg_.*`). */
function schemaAlternation(schemas: readonly string[]): string {
  return schemas.map((schema) => escapeRegExp(schema).replace(/\\\*/g, ".*")).join("|");
}

const EXCLUDED_ACL = new RegExp(
  `^(GRANT|REVOKE) (.+) ON (.+) "(${schemaAlternation(SCHEMA_EXCLUDED_SCHEMAS)})"`,
);

/**
 * One line of the schema dump, edited as `supabase db dump` does: psql meta commands off,
 * `IF NOT EXISTS` and `OR REPLACE` where a new project may already hold the object, no event
 * triggers, no `supabase_realtime` publication, no grants on Supabase's schemas, no cron
 * policies or cron table changes, no Postgres 17-only `transaction_timeout`. The drill adds one
 * edit from Supabase's troubleshooting notes: objects stay owned by `postgres` rather than
 * `supabase_admin`, which the `postgres` role cannot give ownership to.
 */
export function filterSchemaLine(line: string): string {
  if (RESTRICT.test(line)) return comment(line);
  let out = line
    .replace(/^CREATE SCHEMA "/, 'CREATE SCHEMA IF NOT EXISTS "')
    .replace(/^CREATE TABLE "/, 'CREATE TABLE IF NOT EXISTS "')
    .replace(/^CREATE SEQUENCE "/, 'CREATE SEQUENCE IF NOT EXISTS "')
    .replace(/^CREATE VIEW "/, 'CREATE OR REPLACE VIEW "')
    .replace(/^CREATE FUNCTION "/, 'CREATE OR REPLACE FUNCTION "')
    .replace(/^CREATE TRIGGER "/, 'CREATE OR REPLACE TRIGGER "');
  const commentedOut = [
    /^CREATE PUBLICATION "supabase_realtime/,
    /^CREATE EVENT TRIGGER /,
    /^ {9}WHEN TAG IN /,
    /^ {3}EXECUTE FUNCTION /,
    /^ALTER EVENT TRIGGER /,
    /^ALTER PUBLICATION "supabase_realtime_/,
    /^ALTER FOREIGN DATA WRAPPER (.+) OWNER TO /,
    /^ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin"/,
    /^GRANT ALL ON FOREIGN DATA WRAPPER (.+) TO "postgres" WITH GRANT OPTION/,
    EXCLUDED_ACL,
    /^COMMENT ON EXTENSION /,
    /^CREATE POLICY "cron_job_/,
    /^ALTER TABLE "cron"/,
    /^SET transaction_timeout = 0;/,
    /^ALTER .+ OWNER TO "supabase_admin";$/,
  ];
  if (commentedOut.some((pattern) => pattern.test(out))) return comment(out);
  out = out
    .replace(/^(CREATE EXTENSION IF NOT EXISTS "pg_tle").+/, "$1;")
    .replace(/^(CREATE EXTENSION IF NOT EXISTS "pgsodium").+/, "$1;")
    .replace(/^(CREATE EXTENSION IF NOT EXISTS "pgmq").+/, "$1;");
  return out;
}

/** One line of the data dump: only psql's `\restrict` lines change. */
export function filterDataLine(line: string): string {
  return RESTRICT.test(line) ? comment(line) : line;
}

const RESERVED = RESERVED_ROLES.join("|");
const RESERVED_PARAMETER_GRANT = new RegExp(
  `^GRANT [A-Z ,]+ ON PARAMETER ".*" TO "(${RESERVED})"([ ;]|$)`,
);
const RESERVED_CREATE = new RegExp(`^CREATE ROLE "(${RESERVED})"`);
const RESERVED_ALTER = new RegExp(`^ALTER ROLE "(${RESERVED})"`);
const ALLOWED_SET = new RegExp(`^-- (.* SET "(${ALLOWED_ROLE_CONFIGS.join("|")})" .*)`);
const RESERVED_GRANT = new RegExp(`GRANT ".*" TO "(${RESERVED})"`);

/**
 * The roles dump (`pg_dumpall --roles-only --no-role-passwords`), edited as the CLI does: the
 * reserved roles are never created or altered (except the allowed settings), superuser-only
 * attributes are dropped, grants to reserved roles stay out, and repeated lines go.
 */
export function filterRolesLines(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    let line = RESERVED_PARAMETER_GRANT.test(raw) ? comment(raw) : raw;
    if (RESTRICT.test(line)) line = comment(line);
    if (RESERVED_CREATE.test(line) || RESERVED_ALTER.test(line)) line = comment(line);
    line = line.replace(/ (NOSUPERUSER|NOREPLICATION)/g, "");
    const allowed = ALLOWED_SET.exec(line);
    if (allowed?.[1]) line = allowed[1];
    if (RESERVED_GRANT.test(line) && !line.startsWith("-- ")) line = comment(line);
    if (out.length === 0 || out[out.length - 1] !== line) out.push(line);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// Connection strings and the "never production" guards
// ------------------------------------------------------------------------------------------------

export interface DbTarget {
  host: string;
  port: string;
  user: string;
  database: string;
  /** The Supabase project ref, from `postgres.<ref>` (pooler) or `db.<ref>.supabase.co`. */
  projectRef: string | null;
}

/** Parses a `postgresql://` connection string. Never returns or prints the password. */
export function parseDbUrl(url: string): DbTarget | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") return null;
  const host = parsed.hostname.toLowerCase();
  if (!host) return null;
  const user = decodeURIComponent(parsed.username);
  const fromUser = /^[a-z_]+\.([a-z0-9]{10,40})$/.exec(user)?.[1] ?? null;
  const fromHost = /^db\.([a-z0-9]{10,40})\.supabase\.(co|com)$/.exec(host)?.[1] ?? null;
  return {
    host,
    port: parsed.port || "5432",
    user,
    database: decodeURIComponent(parsed.pathname.replace(/^\//, "")) || "postgres",
    projectRef: fromUser ?? fromHost,
  };
}

/**
 * Why the restore must not run against `restoreUrl`, or null when it may. The restore refuses
 * when the restore database's host equals production's host. One exception: Supabase's shared
 * Session pooler serves every project in a region from one host (a restore project in the same
 * region as production shares it), so the same pooler host is accepted only when both strings
 * name two different project refs (`postgres.<ref>`). Any doubt refuses.
 */
export function restoreTargetProblem(prodUrl: string, restoreUrl: string): string | null {
  const prod = parseDbUrl(prodUrl);
  const restore = parseDbUrl(restoreUrl);
  if (!prod) return "PROD_DB_URL is not a postgresql:// connection string.";
  if (!restore) return "RESTORE_DB_URL is not a postgresql:// connection string.";
  if (prod.projectRef && restore.projectRef && prod.projectRef === restore.projectRef) {
    return "RESTORE_DB_URL points at the production project (same project ref).";
  }
  if (prod.host === restore.host) {
    const twoProjects =
      prod.projectRef !== null &&
      restore.projectRef !== null &&
      prod.projectRef !== restore.projectRef &&
      isSharedPoolerHost(prod.host);
    if (!twoProjects) {
      return "RESTORE_DB_URL has the same host as PROD_DB_URL.";
    }
  }
  return null;
}

/** Supabase's shared Supavisor hosts, e.g. `aws-0-eu-west-1.pooler.supabase.com`. */
export function isSharedPoolerHost(host: string): boolean {
  return /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(host.toLowerCase());
}

/** The project ref of a Supabase API URL (`https://<ref>.supabase.co`), or null. */
export function apiProjectRef(url: string): string | null {
  try {
    const host = new URL(url.trim()).hostname.toLowerCase();
    return /^([a-z0-9]{10,40})\.supabase\.(co|com)$/.exec(host)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Why the Storage copy must not run, or null. Refuses one URL for both sides. */
export function storageTargetProblem(prodApiUrl: string, restoreApiUrl: string): string | null {
  const norm = (url: string) => {
    try {
      const parsed = new URL(url.trim());
      return parsed.protocol === "https:" || parsed.protocol === "http:"
        ? parsed.origin.toLowerCase()
        : null;
    } catch {
      return null;
    }
  };
  const prod = norm(prodApiUrl);
  const restore = norm(restoreApiUrl);
  if (!prod) return "PROD_API_URL is not an https:// project URL.";
  if (!restore) return "RESTORE_API_URL is not an https:// project URL.";
  if (prod === restore) return "RESTORE_API_URL is the production project's URL.";
  const prodRef = apiProjectRef(prod);
  if (prodRef && prodRef === apiProjectRef(restore)) {
    return "RESTORE_API_URL is the production project's URL.";
  }
  return null;
}

/** True when `dir` is the repository or a folder inside it (a dump must never be there). */
export function isInside(dir: string, root: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const d = norm(dir);
  const r = norm(root);
  return d === r || d.startsWith(`${r}/`);
}

// ------------------------------------------------------------------------------------------------
// Counts (counts.sql output) and the side-by-side comparison
// ------------------------------------------------------------------------------------------------

/** `counts.sql` prints one `key|value` line per count; values are whole numbers or a version. */
export function parseCounts(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const bar = line.lastIndexOf("|");
    if (bar <= 0) continue;
    out.set(line.slice(0, bar), line.slice(bar + 1));
  }
  return out;
}

export type CountStatus = "same" | "within" | "expected" | "DIFFERENT" | "MISSING";

export interface CountRow {
  key: string;
  before: string;
  after: string;
  copy: string;
  status: CountStatus;
}

/**
 * Keys that must differ on the copy: the restore turns every cron job off, so `cron.active` is
 * 0 there by design.
 */
const EXPECTED_ON_COPY: Record<string, string> = { "cron.active": "0" };

function isWhole(value: string): boolean {
  return /^\d+$/.test(value);
}

/**
 * Compares the copy with production as it was just before and just after the dump (1-dump.ps1
 * counts both sides of the dump, since production keeps working meanwhile). A count is `same`
 * when all three agree, `within` when the copy lies between before and after, `expected` for
 * the cron switch-off, and `DIFFERENT` or `MISSING` otherwise.
 */
export function compareCounts(
  before: Map<string, string>,
  after: Map<string, string>,
  copy: Map<string, string>,
): CountRow[] {
  const keys = [...new Set([...before.keys(), ...after.keys(), ...copy.keys()])].sort();
  return keys.map((key) => {
    const b = before.get(key) ?? "";
    const a = after.get(key) ?? b;
    const c = copy.get(key) ?? "";
    let status: CountStatus;
    if (key in EXPECTED_ON_COPY) {
      status = c === EXPECTED_ON_COPY[key] ? "expected" : "DIFFERENT";
    } else if (!b || !c) {
      status = "MISSING";
    } else if (b === c && a === c) {
      status = "same";
    } else if (isWhole(b) && isWhole(a) && isWhole(c)) {
      const lo = Math.min(Number(b), Number(a));
      const hi = Math.max(Number(b), Number(a));
      status = Number(c) >= lo && Number(c) <= hi ? "within" : "DIFFERENT";
    } else if (c === b || c === a) {
      status = "within";
    } else {
      status = "DIFFERENT";
    }
    return { key, before: b, after: a, copy: c, status };
  });
}

/** The comparison as a plain-text table, with a one-line verdict at the end. Counts only. */
export function formatComparison(rows: readonly CountRow[]): string {
  const header: [string, string, string, string, string] = [
    "Count",
    "Production (before dump)",
    "Production (after dump)",
    "Copy",
    "Result",
  ];
  const body = rows.map((row) => [row.key, row.before, row.after, row.copy, row.status] as const);
  const widths = header.map((title, i) =>
    Math.max(title.length, ...body.map((cells) => cells[i]?.length ?? 0)),
  );
  const line = (cells: readonly string[]) =>
    cells
      .map((cell, i) => (i === 0 ? cell.padEnd(widths[i] ?? 0) : cell.padStart(widths[i] ?? 0)))
      .join("  ");
  const bad = rows.filter((row) => row.status === "DIFFERENT" || row.status === "MISSING");
  const verdict =
    bad.length === 0
      ? `Result: all ${rows.length} counts agree (${rows.filter((r) => r.status === "within").length} changed on production during the dump, within range).`
      : `Result: ${bad.length} of ${rows.length} counts DO NOT agree: ${bad.map((r) => r.key).join(", ")}.`;
  return [
    line(header),
    line(header.map((_, i) => "-".repeat(widths[i] ?? 0))),
    ...body.map(line),
    "",
    verdict,
  ].join("\n");
}

// ------------------------------------------------------------------------------------------------
// Timings
// ------------------------------------------------------------------------------------------------

/** Seconds as "1 h 02 min 05 s" / "3 min 04 s" / "12 s". */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (h > 0) return `${h} h ${pad(m)} min ${pad(sec)} s`;
  if (m > 0) return `${m} min ${pad(sec)} s`;
  return `${sec} s`;
}
