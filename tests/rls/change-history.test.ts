/**
 * Slice 2.6b: Change history (docs/PHASE_12_WAVE_2.md "2.6b", migration 20270112120000).
 * - Who reads the log: owners and super admins as before (also a table with no rule), an admin and a custom
 *   role with the Admin pack only the parts their screens show, nobody else.
 * - Every audited table and every event a database function writes has its rule and its words.
 * - The paged read: filters, pages, limits, and no scan of the whole log.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { APP_AREAS } from "@/lib/access";
import {
  EVENTS,
  HISTORY_FIELDS,
  HISTORY_KINDS,
  PARTS,
  WRITTEN_BY_APP,
} from "@/lib/change-history/words";

import { liveClaims, pgClient } from "./helpers/supabase";

/** Read on screen by admins through functions, not the table: a chat's own log, and ordinary staff documents. */
const ADMINS_READ_OTHERWISE = new Set([
  "chat_conversations",
  "worker_documents",
  "worker_document_requests",
  "person_field_values",
  "worker_checklist_events:open",
]);

let db: pg.Client;
const org = randomUUID();
const other = randomUUID();
const worker = randomUUID();
const incident = randomUUID();
const ordinaryType = randomUUID();
const U: Record<string, string> = {};
interface Rule {
  scope: string;
  name: string;
  areas: string[];
  admin_reads: boolean;
  kind: string;
  background: boolean;
}
let rules: Rule[];

async function addMember(
  name: string,
  role: string,
  customRole: string | null = null,
  company = org,
) {
  const id = randomUUID();
  await db.query(
    `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at,
       raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
     values ($1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'hist-' || $1::text || '@example.test', now(),
       jsonb_build_object('password_set_at', now() + interval '1 second'),
       jsonb_build_object('full_name', $2::text), now(), now())`,
    [id, name],
  );
  U[name] = id;
  await db.query(
    `insert into public.memberships (organisation_id, user_id, role, custom_role_id)
     values ($1, $2, $3::public.membership_role, $4)`,
    [company, id, role, customRole],
  );
}

async function addCustom(name: string, packs: string[], areas: readonly string[]) {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.custom_roles (organisation_id, name, packs, areas)
     values ($1, $2, $3::public.membership_role[], $4) returning id::text`,
    [org, name.slice(0, 40), packs, areas],
  );
  await addMember(name, "custom", rows[0]!.id);
}

/** Runs `work` as a signed-in person and undoes everything it did. */
async function as<T>(name: string, work: () => Promise<T>, setup?: string): Promise<T> {
  await db.query("begin");
  try {
    if (setup) await db.query(setup);
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      await liveClaims(db, { sub: U[name], role: "authenticated" }),
    ]);
    await db.query("set local role authenticated");
    return await work();
  } finally {
    await db.query("rollback");
  }
}

const key = (r: Rule) => `${r.scope} ${r.name}`;

/** One line in the log for each rule, which says whose it is. Each was given a reason. */
async function seedEveryRule() {
  for (const r of rules) {
    const event = r.scope === "action";
    const [table, split] = event ? ["workers", null] : r.name.split(":");
    const doc =
      split && table === "sites"
        ? { kind: split === "office" ? "office" : "client" }
        : split
          ? table === "person_fields"
            ? { visibility: split }
            : table === "worker_checklist_events"
              ? { about: split }
              : /^(letter|polic)/.test(table!)
                ? { private: split === "private" }
                : table === "manager_emails"
                  ? { kind: "letter_declined" }
                  : { contract_id: split === "office" ? null : randomUUID() }
          : // 2.1's own policy on the log lets an admin read an ordinary type's rows only.
            /document/.test(r.name)
            ? { restricted: "false", document_type_id: ordinaryType }
            : {};
    await db.query(
      `insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after, reason)
       values ($1, $2, $3, $4, $5, $6, 'A reason')`,
      [
        org,
        U.owner,
        event ? r.name : `${table}.delete`,
        table,
        randomUUID(),
        { ...doc, incident_id: randomUUID(), rule: key(r) },
      ],
    );
  }
}

/** The rules whose line this person reads straight from the table. */
const reads = (name: string, setup?: string) =>
  as(
    name,
    async () => {
      const { rows } = await db.query<{ rule: string }>(
        "select after ->> 'rule' as rule from public.audit_log where organisation_id = $1 and after ? 'rule'",
        [org],
      );
      return new Set(rows.map((r) => r.rule));
    },
    setup,
  );

interface Row {
  id: string;
  at: string;
  action: string;
  entity: string;
  actor_id: string | null;
}
const page = async (args: Record<string, unknown> = {}) => {
  const all: Record<string, unknown> = {
    p_organisation_id: org,
    p_from: null,
    p_to: null,
    // The whole log, not the first 50 lines: the seed writes a line for every rule, and there are more
    // rules than a page holds.
    p_limit: 1000,
    ...args,
  };
  const dates = { p_from: "current_date - 89", p_to: "current_date + 1" } as Record<string, string>;
  const names = Object.keys(all);
  const values = names.filter((n) => !(n in dates && all[n] === null)).map((n) => all[n]);
  let i = 0;
  const text = names
    .map((n) => `${n} => ${n in dates && all[n] === null ? dates[n] : `$${(i += 1)}`}`)
    .join(", ");
  return (
    await db.query<Row>(
      `select id, at::text, action, entity, actor_id from public.change_history(${text})`,
      values,
    )
  ).rows;
};
const code = async (work: Promise<unknown>) =>
  work.then(
    () => "no refusal",
    (e: { code?: string }) => e.code,
  );

beforeAll(async () => {
  db = await pgClient();
  rules = (
    await db.query<Rule>(
      "select scope, name, areas, admin_reads, kind, background from private.audit_rules",
    )
  ).rows;
  for (const [id, name] of [
    [org, "History Co"],
    [other, "Other Co"],
  ] as const) {
    await db.query(
      `insert into public.organisations (id, name, company_code) values ($1, $2, (
         select string_agg(substr('23456789ABCDEFGHJKMNPQRSTUVWXYZ', 1 + floor(random() * 31)::int, 1), '')
         from generate_series(1, 6)))`,
      [id, name],
    );
  }
  await addMember("owner", "owner");
  await addMember("superAdmin", "super_admin");
  for (const role of ["admin", "hr", "finance", "ops_manager", "line_manager"])
    await addMember(role, role);
  await addMember("stranger", "owner", null, other);
  for (const area of APP_AREAS) {
    await addCustom(
      `hides ${area}`,
      ["admin"],
      APP_AREAS.filter((a) => a !== area),
    );
  }
  await addCustom("everything", ["admin"], APP_AREAS);
  await addCustom("admin and HR", ["admin", "hr"], APP_AREAS);
  await addCustom("not admin", ["hr", "finance"], APP_AREAS);
  await db.query(
    `insert into public.workers (id, organisation_id, staff_id, first_name, last_name, employment_type, start_date)
     values ($1, $2, 'H-1', 'Musa', 'Bello', 'permanent', '2026-01-05')`,
    [worker, org],
  );
  await db.query(
    `update public.organisations
     set documents_enabled = true, letters_enabled = true, equipment_enabled = true, checklists_enabled = true where id = $1`,
    [org],
  );
  await db.query(
    `insert into public.document_types (id, organisation_id, name, restricted, created_by)
     values ($1, $2, 'Reference letter', false, $3)`,
    [ordinaryType, org, U.owner],
  );
  await seedEveryRule();
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("complete: a new audited table or event needs a rule and words", () => {
  it("has a rule and words for every table with an audit trigger", async () => {
    const { rows } = await db.query<{ name: string }>(
      `select distinct c.relname as name
       from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid
       where not t.tgisinternal and c.relnamespace = 'public'::regnamespace
         and p.prosrc ~* 'insert\\s+into\\s+public\\.audit_log' and c.relname <> 'audit_log'`,
    );
    expect(rows.length).toBeGreaterThan(130);
    const ruled = new Set(rules.filter((r) => r.scope === "part").map((r) => r.name.split(":")[0]));
    const missing = rows.map((r) => r.name).filter((n) => !ruled.has(n) || !(n in PARTS));
    expect(
      missing,
      "Add a row to private.audit_rules in your migration and an entry to PARTS in src/lib/change-history/words.ts",
    ).toEqual([]);
  });

  it("has words for every rule, and a rule's part for every word", () => {
    const parts = rules.filter((r) => r.scope === "part");
    expect(parts.map((r) => r.name).filter((n) => !(n.split(":")[0]! in PARTS))).toEqual([]);
    const names = new Set(parts.flatMap((r) => [r.name, r.name.split(":")[0]!]));
    expect(Object.keys(PARTS).filter((n) => !names.has(n))).toEqual([]);
    const events = rules.filter(
      (r) => r.scope === "action" && !/\.(insert|update|delete)$/.test(r.name),
    );
    expect(events.map((r) => r.name).filter((n) => !(n in EVENTS))).toEqual([]);
    expect(new Set(rules.map((r) => r.kind))).toEqual(new Set(Object.keys(HISTORY_KINDS)));
  });

  it("has words for every event a database function writes", async () => {
    const { rows } = await db.query<{ name: string; src: string }>(
      `select p.proname as name, p.prosrc as src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private')`,
    );
    expect(rows.length).toBeGreaterThan(150);
    // Every body is read: a name may be handed to a helper that writes it. Not events: settings, tables and
    // columns, and Metalira's own platform log.
    const NOT_EVENTS =
      /^([a-z]|request|metalira|support|feature|payment|public|admin|admin_invite|admin_request|announcement|company_request|customer|customers|maintenance|mfa|session)\./;
    const PLATFORM_LOG = new Set([
      "company.ban_lifted",
      "company.banned",
      "company.credit_note_issued",
      "company.discount_set",
      "company.module_added",
      "company.module_removed",
      "company.owner_invite_resent",
      "company.plan_chosen",
      "company.provisioned",
      "company.suspended",
      "company.suspension_lifted",
      "company.trial_extended",
      "company.label_added",
      "company.label_removed",
      "company.note_added",
    ]);
    // An event whose last word is worked out: every value it can take.
    const ENDINGS: Readonly<Record<string, readonly string[]>> = {
      // Slice 2.4: the kinds of a line of the equipment register.
      "equipment.": [
        "given",
        "returned",
        "moved",
        "lost",
        "found",
        "damaged",
        "retired",
        "corrected",
      ],
      "bank_verification.": [
        "approved",
        "rejected",
        "withdrawn",
        "solo_approved",
        "cancelled",
        "reverted",
      ],
      "chat.report_": ["opened", "note", "message_removed", "closed"],
      "billing.hand_payment_": ["linked", "unlinked", "different", "checked", "reversed"],
      "people.id_card_": ["lost", "ended", "left", "photo_removed", "replaced", "renewed"],
      "people.id_card_notice_": ["app", "given"],
      "people.id_cards_": ["on", "off"],
      "two_step.device_": ["added", "removed"],
      "people.profile_photo_": ["added", "replaced", "removed", "expired"],
      "punches.": ["insert", "update"],
      "invoice.draft_": [
        "refreshed",
        "manual_line_added",
        "manual_line_removed",
        "deposit_deducted",
        "deposit_deduction_removed",
      ],
      "payroll.relief_": ["verified", "rejected"],
      "letter.": [
        "sent",
        "signed",
        "confirmed",
        "declined",
        "withdrawn",
        "replaced",
        "cancelled",
        "signed_on_paper",
        "paper_withdrawn",
      ],
      "letter_template.": ["added", "changed", "archived", "brought_back"],
      "letter_policy.": ["sent", "stopped"],
      "offer.": ["sent", "accepted", "declined", "withdrawn", "closed", "wrong_address", "filed"],
      "checklist.": [
        "started",
        "moved",
        "closed",
        "cancelled",
        "reopened",
        "ticked",
        "tick_taken_back",
        "skipped",
        "skip_taken_back",
      ],
      "checklist_template.": ["added", "changed", "archived", "brought_back"],
      "worker_document_request.": ["asked", "answered", "cancelled", "opened_again"],
    };
    const found = new Set<string>();
    const unknownEndings: string[] = [];
    for (const { name, src } of rows) {
      for (const [, open, joined] of src.matchAll(/'([a-z][a-z0-9_]*\.[a-z0-9_.]*)'(\s*\|\|)?/g)) {
        if (NOT_EVENTS.test(open!) || PLATFORM_LOG.has(open!)) continue;
        if (!joined) {
          // Not a word cut out of a sentence ("the company's.").
          if (!open!.endsWith(".") && !/\.(insert|update|delete)$/.test(open!)) found.add(open!);
        } else if (open! in ENDINGS) ENDINGS[open!]!.forEach((end) => found.add(`${open}${end}`));
        else unknownEndings.push(`${name}: ${open}`);
      }
    }
    expect(unknownEndings, "Add what it can end with to ENDINGS here").toEqual([]);
    expect(found.size).toBeGreaterThan(200);
    expect(
      [...found].filter((action) => !(action in EVENTS)).sort(),
      "Add it to EVENTS in src/lib/change-history/words.ts",
    ).toEqual([]);
  });

  it("keeps every event a database function writes out of a manager's own hands", async () => {
    const { rows } = await db.query<{ name: string }>(
      "select name from private.audit_database_events",
    );
    const reserved = new Set(rows.map((r) => r.name));
    const byDatabase = Object.keys(EVENTS).filter(
      (e) => !(e in WRITTEN_BY_APP) && !/\.(insert|update|delete)$/.test(e),
    );
    expect(
      byDatabase.filter((e) => !reserved.has(e)),
      "Add it to private.audit_database_events in your migration, or to WRITTEN_BY_APP if the app writes it",
    ).toEqual([]);
    expect([...reserved].filter((e) => !byDatabase.includes(e))).toEqual([]);
    const app = await db.query<{ name: string }>("select name from private.audit_app_events");
    expect(
      new Set(app.rows.map((r) => r.name)),
      "WRITTEN_BY_APP and private.audit_app_events are the same list",
    ).toEqual(new Set(Object.keys(WRITTEN_BY_APP)));
    // What the page shows in full of the app's own events is what the log files under "files".
    const files = new Set(
      rules.filter((r) => r.scope === "action" && r.kind === "files").map((r) => r.name),
    );
    for (const [event, how] of Object.entries(WRITTEN_BY_APP)) {
      expect(how, event).toBe(files.has(event) ? "own" : "said");
    }
    for (const event of [
      "payroll.run_approved",
      "invoice.posted",
      "worker_auth.unlocked",
      "chat.report_opened",
    ]) {
      expect(
        await code(
          as("line_manager", () =>
            db.query("select public.log_audit($1, $2, 'workers')", [org, event]),
          ),
        ),
        event,
      ).toBe("42501");
    }
    expect(
      await code(
        as("line_manager", () =>
          db.query("select public.log_audit($1, 'people.exported', 'workers')", [org]),
        ),
      ),
    ).toBe("no refusal");
  });

  it("never gives an admin a table their screens refuse, or a part wider than the table's own", async () => {
    const { rows } = await db.query<{ name: string; areas: string[] | null; admin: boolean }>(
      `select c.relname as name, a.read_areas as areas, coalesce(bool_or(
           pg_get_expr(p.polqual, p.polrelid) ~ '''(admin)''::text|user_org_ids|supervisor_incident|my_staff_query_ids|profile_photo_faces|my_chat_ids|managed_user_ids'), false) as admin
       from pg_class c
       left join pg_policy p on p.polrelid = c.oid and p.polpermissive and p.polcmd in ('r', '*')
       left join private.area_tables a on a.table_name = c.relname
       where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
       group by c.relname, a.read_areas`,
    );
    const tables = new Map(rows.map((r) => [r.name, r]));
    for (const rule of rules.filter((r) => r.scope === "part")) {
      const table = tables.get(rule.name.split(":")[0]!);
      if (!table) continue;
      if (rule.admin_reads && !ADMINS_READ_OTHERWISE.has(rule.name)) {
        expect(table.admin, `${rule.name}: admins can't read this table`).toBe(true);
      }
      if (table.areas && rule.areas.length > 0) {
        expect(
          rule.areas.filter((a) => !table.areas!.includes(a)),
          `${rule.name}: wider than area_tables`,
        ).toEqual([]);
      }
    }
  });

  it("shows no value of a column nobody signed in may select", async () => {
    const { rows } = await db.query<{ name: string }>(
      `select c.relname || '.' || a.attname as name
       from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
       where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
         and not has_column_privilege('authenticated', c.oid, a.attnum, 'select')`,
    );
    const closed = new Set(rows.map((r) => r.name));
    const shown = Object.entries(PARTS).flatMap(([name, words]) =>
      (words.fields ? words.fields.split(" ") : []).map((f) => `${name.split(":")[0]}.${f}`),
    );
    expect(shown.filter((f) => closed.has(f))).toEqual([]);
    for (const [name, words] of [...Object.entries(PARTS), ...Object.entries(EVENTS)]) {
      for (const field of words.fields?.split(" ").filter(Boolean) ?? []) {
        expect(field in HISTORY_FIELDS, `${name}: ${field} has no label in HISTORY_FIELDS`).toBe(
          true,
        );
      }
    }
  });
});

describe("staff documents and own fields (2.1, 2.5)", () => {
  const log = (rows: string) =>
    `insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after) values ${rows}`;
  const count = (who: string, action: string, setup: string) =>
    as(who, async () => (await page()).filter((r) => r.action === action).length, setup);

  it("never widens 2.1's own rule: a restricted type and one's own record stay closed", async () => {
    const strict = randomUUID();
    const setup = `insert into public.document_types (id, organisation_id, name, restricted, created_by)
        values ('${strict}', '${org}', 'ID copy', true, '${U.owner}');
      insert into public.audit_log (organisation_id, action, entity, entity_id, after, reason) values
        ('${org}', 'worker_document.withdrawn', 'worker_documents', gen_random_uuid(),
          '{"worker_id": "${worker}", "document_type_id": "${strict}", "restricted": true}', 'Reason kept with the paper.'),
        ('${org}', 'worker_document.withdrawn', 'worker_documents', gen_random_uuid(),
          '{"worker_id": "${worker}", "document_type_id": "${ordinaryType}", "restricted": false}', 'Wrong date')`;
    expect(await count("owner", "worker_document.withdrawn", setup)).toBe(2);
    expect(await count("superAdmin", "worker_document.withdrawn", setup)).toBe(2);
    expect(await count("admin", "worker_document.withdrawn", setup)).toBe(1);
    expect(await count("hides people", "worker_document.withdrawn", setup)).toBe(0);
    // Their own record, by a manager's link to it.
    for (const who of ["superAdmin", "admin", "owner"]) {
      const own = `set local session_replication_role = replica;
        insert into public.manager_clock_links (organisation_id, worker_id, manager_user_id, membership_id, requested_by, status, expires_at)
          select organisation_id, '${worker}', user_id, id, user_id, 'pending', now() + interval '7 days' from public.memberships
          where organisation_id = '${org}' and user_id = '${U[who]}';
        update public.manager_clock_links set status = 'accepted', accepted_at = now() where worker_id = '${worker}';
        update public.memberships set worker_id = '${worker}' where organisation_id = '${org}' and user_id = '${U[who]}';
        set local session_replication_role = origin; ${setup}`;
      expect(await count(who, "worker_document.withdrawn", own), who).toBe(who === "owner" ? 2 : 0);
    }
  });

  it("closes the documents' history to admins while the part is off, never to owners", async () => {
    const setup = `update public.organisations set documents_enabled = false where id = '${org}';
      ${log(`('${org}', '${U.owner}', 'worker_document.opened', 'worker_documents', gen_random_uuid(),
        '{"worker_id": "${worker}", "document_type_id": "${ordinaryType}", "restricted": false}')`)}`;
    expect(await count("owner", "worker_document.opened", setup)).toBe(2);
    expect(await count("superAdmin", "worker_document.opened", setup)).toBe(2);
    expect(await count("admin", "worker_document.opened", setup)).toBe(0);
  });

  it("a private letter's lines: owners, super admins, and an admin who holds HR; none while Letters is off", async () => {
    const setup = log(`
      ('${org}', '${U.owner}', 'letter.sent', 'letters', gen_random_uuid(), '{"worker_id": "${worker}", "private": true}'),
      ('${org}', '${U.owner}', 'letter.sent', 'letters', gen_random_uuid(), '{"worker_id": "${worker}", "private": false, "name": "Leave policy"}'),
      ('${org}', '${U.owner}', 'letter.opened', 'letters', gen_random_uuid(), '{"worker_id": "${worker}"}')`);
    for (const [who, sent, unmarked] of [
      ["owner", 2, 1],
      ["superAdmin", 2, 1],
      ["admin and HR", 2, 1],
      ["admin", 1, 0],
      ["everything", 1, 0],
      ["hides people", 0, 0],
      ["hr", 0, 0],
    ] as const) {
      if (who === "hr") {
        expect(await reads("hr", setup)).toEqual(new Set());
        continue;
      }
      expect(await count(who, "letter.sent", setup), who).toBe(sent);
      expect(await count(who, "letter.opened", setup), who).toBe(unmarked);
    }
    const off = `update public.organisations set letters_enabled = false where id = '${org}'; ${setup}`;
    expect(await count("admin", "letter.sent", off)).toBe(0);
    expect(await count("owner", "letter.sent", off)).toBe(2);
  });

  it("keeps the starting types of switching Documents on behind the box, not one added later", async () => {
    // The real switch, on a company that hasn't used it.
    const setup = `update public.organisations set documents_enabled = false where id = '${other}'`;
    await as(
      "stranger",
      async () => {
        await db.query("select public.set_staff_part($1, 'documents', true)", [other]);
        const types = async (background: boolean) =>
          (await page({ p_organisation_id: other, p_background: background })).filter(
            (r) => r.action === "document_types.insert",
          ).length;
        expect(await types(true)).toBe(4);
        expect(await types(false)).toBe(0);
        await db.query("reset role");
        await db.query(
          `insert into public.audit_log (organisation_id, action, entity, entity_id, after, at)
           values ($1, 'document_types.insert', 'document_types', gen_random_uuid(), '{}', now() - interval '1 second')`,
          [other],
        );
        await db.query("set local role authenticated");
        expect(await types(false)).toBe(1);
      },
      setup,
    );
  });

  it("shows open own fields to admins, and what is HR only to those who hold HR", async () => {
    const setup = log(`
      ('${org}', '${U.owner}', 'person_fields.set_up', 'person_fields', gen_random_uuid(), '{"name": "Uniform size", "visibility": "open"}'),
      ('${org}', '${U.owner}', 'person_fields.set_up', 'person_fields', gen_random_uuid(), '{"visibility": "hr"}'),
      ('${org}', '${U.owner}', 'person_fields.filled_in', 'workers', '${worker}', '{"people": 1, "fields": ["Uniform size"]}'),
      ('${org}', '${U.owner}', 'person_fields.hr_only_filled_in', 'person_field_values', null, null)`);
    for (const [who, setUp, hrOnly] of [
      ["owner", 2, 2],
      ["superAdmin", 2, 2],
      ["admin and HR", 2, 2],
      ["admin", 1, 0],
      ["everything", 1, 0],
      ["hides people", 0, 0],
    ] as const) {
      expect(await count(who, "person_fields.set_up", setup), who).toBe(setUp);
      expect(await count(who, "person_fields.filled_in", setup), who).toBe(setUp > 0 ? 1 : 0);
      // One is the seeded line.
      expect(await count(who, "person_fields.hr_only_filled_in", setup), who).toBe(hrOnly);
    }
    // On the person's own history: the open answers, by field name, and nothing of the HR-only one.
    const about = await as("owner", () => page({ p_worker_id: worker }), setup);
    expect(about.map((r) => r.action).filter((a) => a.startsWith("person_fields"))).toEqual([
      "person_fields.filled_in",
    ]);
  });
});

describe("who reads what", () => {
  it("gives owners and super admins every line, as before", async () => {
    const all = new Set(rules.map(key));
    expect(await reads("owner")).toEqual(all);
    expect(await reads("superAdmin")).toEqual(all);
  });

  it("gives nobody else but admins a line", async () => {
    for (const who of ["hr", "finance", "ops_manager", "line_manager", "not admin", "stranger"]) {
      expect((await reads(who)).size, who).toBe(0);
    }
  });

  const adminMay = (r: Rule, hidden: readonly string[]) =>
    r.admin_reads &&
    (r.areas.length === 0 || r.areas.some((a) => !hidden.includes(a))) &&
    // The rules from before this slice still hold.
    !/^(payroll_|payslip|payout_|statutory_)/.test(r.scope === "part" ? r.name : "") &&
    !/^(payroll|statutory)\./.test(r.scope === "action" ? r.name : "");

  it("gives an admin, and a role that shows everything, what admins read on screen", async () => {
    const expected = new Set(rules.filter((r) => adminMay(r, [])).map(key));
    expect(await reads("admin")).toEqual(expected);
    expect(await reads("everything")).toEqual(expected);
    for (const name of [
      "pay_rates",
      "payroll_runs",
      "subscription_invoices",
      "import_batches",
      "worker_offboardings",
    ]) {
      expect(expected.has(`part ${name}`), name).toBe(false);
    }
  });

  it.each(APP_AREAS)("a role that hides %s reads none of its lines", async (area) => {
    const expected = new Set(rules.filter((r) => adminMay(r, [area])).map(key));
    const seen = await reads(`hides ${area}`);
    expect(seen).toEqual(expected);
    if (area === "clients") {
      for (const part of [
        "clients",
        "contracts",
        "rate_cards",
        "rate_card_lines",
        "sites:client",
      ]) {
        expect(seen.has(`part ${part}`), part).toBe(false);
      }
      expect(seen.has("action rate_card.version_added")).toBe(false);
      expect(seen.has("part sites:office")).toBe(true);
    }
  });

  it("hides a switched-off part from admins, never from owners", async () => {
    const off = `update public.organisations set stores_enabled = false, projects_enabled = false where id = '${org}'`;
    const hidden = ["stores", "projects"];
    expect(await reads("admin", off)).toEqual(
      new Set(rules.filter((r) => adminMay(r, hidden)).map(key)),
    );
    expect((await reads("owner", off)).size).toBe(rules.length);
  });

  it("a table with no rule: owners and super admins still have it, admins don't until it gets one", async () => {
    const setup = `insert into public.audit_log (organisation_id, action, entity, after)
      values ('${org}', 'brand_new.insert', 'brand_new', '{"salary_kobo": 1}')`;
    const seen = (who: string) =>
      as(who, async () => (await page()).filter((r) => r.entity === "brand_new").length, setup);
    expect(await seen("owner")).toBe(1);
    expect(await seen("superAdmin")).toBe(1);
    expect(await seen("admin")).toBe(0);
    expect(await seen("everything")).toBe(0);
  });

  it("keeps why someone left, and an ended probation, from admins", async () => {
    const setup = `insert into public.audit_log (organisation_id, action, entity, entity_id, after, reason)
      values ('${org}', 'people.employment_ended', 'workers', '${worker}', '{}', 'Found asleep'),
             ('${org}', 'people.employment_ended', 'workers', '${worker}', '{"note": 1}', null)`;
    const seen = (who: string) =>
      as(
        who,
        async () => (await page()).filter((r) => r.action === "people.employment_ended").length,
        setup,
      );
    expect(await seen("owner")).toBe(2);
    expect(await seen("admin")).toBe(1);
  });

  it("keeps reports about oneself from a super admin and an admin", async () => {
    for (const who of ["superAdmin", "admin"]) {
      const setup = `
        insert into public.sites (id, organisation_id, name, kind) values ('${incident}', '${org}', 'Gate', 'office');
        insert into public.incident_kinds (id, organisation_id, name) values ('${incident}', '${org}', 'Other thing');
        set local session_replication_role = replica;
        insert into public.incidents (id, organisation_id, site_id, kind_id, current_kind_id, severity, current_severity,
          title, description, occurred_at, reported_by, source, about_supervisor, about_user_id, reporter_worker_id, client_event_id)
        values ('${incident}', '${org}', '${incident}', '${incident}', '${incident}', 'low', 'low', 'T', 'Something', now(),
          '${U.owner}', 'worker_app', true, '${U[who]}', '${worker}', gen_random_uuid());
        insert into public.audit_log (organisation_id, action, entity, entity_id, after)
        values ('${org}', 'incidents.insert', 'incidents', '${incident}', '{}'),
          ('${org}', 'incident_notes.insert', 'incident_notes', gen_random_uuid(), '{"incident_id": "${incident}"}');
        set local session_replication_role = origin;`;
      const seen = (reader: string) =>
        as(
          reader,
          async () =>
            (await page({ p_kind: "rota", p_limit: 1000 })).filter(
              (r) => r.entity.startsWith("incident_note") || r.entity === "incidents",
            ).length,
          setup,
        );
      // The two seeded lines are about nobody.
      expect(await seen(who), who).toBe(2);
      expect(await seen("owner")).toBe(4);
    }
  });
});

describe("the page", () => {
  it("opens for owners, super admins and admins whose role shows Settings", async () => {
    for (const who of ["owner", "superAdmin", "admin", "everything", "hides clients"]) {
      expect(await code(as(who, () => page())), who).toBe("no refusal");
    }
    for (const who of [
      "hr",
      "finance",
      "ops_manager",
      "line_manager",
      "not admin",
      "stranger",
      "hides settings",
    ]) {
      expect(await code(as(who, () => page())), who).toBe("42501");
      expect(
        await code(
          as(who, () => db.query("select * from public.change_history_managers($1)", [org])),
        ),
        who,
      ).toBe("42501");
      expect(
        await code(
          as(who, () =>
            db.query("select * from public.change_history_people($1, $2)", [org, [U.owner]]),
          ),
        ),
        who,
      ).toBe("42501");
      expect(
        await code(
          as(who, () => db.query("select public.begin_change_history_download($1, '{}')", [org])),
        ),
        who,
      ).toBe("42501");
    }
  });

  it("never through Lira", async () => {
    const lira = "select set_config('request.headers', '{\"x-metalira-lira-card\":\"x\"}', true)";
    expect(await code(as("owner", () => page(), lira))).toBe("MLHI0");
    expect(
      await code(
        as(
          "owner",
          () => db.query("select public.begin_change_history_download($1, '{}')", [org]),
          lira,
        ),
      ),
    ).toBe("MLHI0");
  });

  it("lists each kind's own lines, the background ones only when asked for", async () => {
    await as("owner", async () => {
      for (const kind of Object.keys(HISTORY_KINDS)) {
        for (const background of [false, true]) {
          const rows = await page({ p_kind: kind, p_background: background, p_limit: 1000 });
          const mine = rules.filter((r) => r.kind === kind && (background || !r.background)).length;
          // The beforeAll itself wrote memberships, roles, a company and a worker.
          const seeded = await db.query<{ n: number }>(
            `select count(*)::int as n from public.change_history($1, current_date - 1, current_date + 1,
               p_kind => $2, p_background => $3, p_limit => 1000) where after ? 'rule'`,
            [org, kind, background],
          );
          expect(seeded.rows[0]!.n, `${kind} ${background}`).toBe(mine);
          expect(rows.length).toBeGreaterThanOrEqual(mine);
        }
      }
    });
  });

  it("pages without losing or repeating a line, also many at one moment", async () => {
    await as("owner", async () => {
      const all = await page({ p_background: true, p_limit: 1000 });
      expect(all.length).toBeGreaterThan(rules.length);
      const seen: string[] = [];
      let last: Row | undefined;
      for (;;) {
        const rows = await page({
          p_background: true,
          p_limit: 37,
          ...(last ? { p_before_at: last.at, p_before_id: last.id } : {}),
        });
        if (rows.length === 0) break;
        seen.push(...rows.map((r) => r.id));
        last = rows.at(-1);
      }
      expect(seen).toEqual(all.map((r) => r.id));
    });
  });

  it("finds a person by their record and by lines that name them, and a manager by who did it", async () => {
    const setup = `insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
      values ('${org}', '${U.admin}', 'workers.update', 'workers', '${worker}', '{}', '{}'),
             ('${org}', '${U.admin}', 'worker_assignments.delete', 'worker_assignments', gen_random_uuid(), '{"worker_id": "${worker}"}', null),
             ('${org}', '${U.owner}', 'worker_assignments.insert', 'worker_assignments', gen_random_uuid(), null, '{"worker_id": "${worker}"}'),
             ('${other}', '${U.stranger}', 'workers.update', 'workers', '${worker}', '{}', '{}')`;
    await as(
      "owner",
      async () => {
        const about = await page({ p_worker_id: worker });
        // With the line for adding them.
        expect(about.map((r) => r.action).sort()).toEqual([
          "worker_assignments.delete",
          "worker_assignments.insert",
          "workers.insert",
          "workers.update",
        ]);
        const byAdmin = await page({ p_actor_id: U.admin });
        expect(byAdmin.map((r) => r.action).sort()).toEqual([
          "worker_assignments.delete",
          "workers.update",
        ]);
        expect(await page({ p_channel: "lira" })).toEqual([]);
      },
      setup,
    );
    // The ids alone say nothing past the policy.
    expect(await as("hides people", () => page({ p_worker_id: worker }), setup)).toEqual([]);
  });

  it("keeps the lists the app made with the company behind the box", async () => {
    // As sign-up makes one: everything in one transaction, so at one moment.
    const at = "select created_at from public.organisations where id = '" + org + "'";
    const setup = `insert into public.audit_log (organisation_id, action, entity, at) values
      ('${org}', 'incident_kinds.insert', 'incident_kinds', (${at})),
      ('${org}', 'memberships.insert', 'memberships', (${at})),
      ('${org}', 'incident_kinds.insert', 'incident_kinds', (${at}) + interval '1 second')`;
    const kinds = (rows: Row[], entity: string) => rows.filter((r) => r.entity === entity).length;
    await as(
      "owner",
      async () => {
        const plain = await page({ p_limit: 1000 });
        const all = await page({ p_limit: 1000, p_background: true });
        // The kinds the app really added with this company, and the one above.
        const { rows } = await db.query<{ n: number }>(
          `select count(*)::int as n from public.audit_log where organisation_id = $1
             and entity = 'incident_kinds' and at = (${at})`,
          [org],
        );
        expect(rows[0]!.n).toBeGreaterThan(1);
        expect(kinds(all, "incident_kinds") - kinds(plain, "incident_kinds")).toBe(rows[0]!.n);
        expect(kinds(plain, "incident_kinds")).toBeGreaterThan(0);
        expect(kinds(all, "memberships")).toBe(kinds(plain, "memberships"));
      },
      setup,
    );
  });

  it("shows at most 12 months and 1,001 lines at a time", async () => {
    const day = (iso: string) => iso;
    expect(
      await code(as("owner", () => page({ p_from: day("2025-01-01"), p_to: day("2026-01-02") }))),
    ).toBe("MLHI2");
    expect(
      await code(as("owner", () => page({ p_from: day("2025-01-01"), p_to: day("2026-01-01") }))),
    ).toBe("no refusal");
    expect(
      await code(as("owner", () => page({ p_from: day("2026-01-02"), p_to: day("2026-01-01") }))),
    ).toBe("MLHI2");
    expect(await code(as("owner", () => page({ p_limit: 1002 })))).toBe("MLHI2");
  });

  it("names people who left, and never a login that wasn't the company's", async () => {
    const setup = `
      insert into public.audit_log (organisation_id, actor_id, action, entity) values ('${org}', '${U.stranger}', 'organisations.update', 'organisations');
      delete from public.memberships where organisation_id = '${org}' and user_id = '${U.hr}'`;
    await as(
      "admin",
      async () => {
        const { rows } = await db.query<{ user_id: string; full_name: string | null }>(
          "select user_id, full_name from public.change_history_people($1, $2)",
          [org, [U.hr, U.owner, U.stranger]],
        );
        const names = new Map(rows.map((r) => [r.user_id, r.full_name]));
        expect(names.get(U.hr!)).toBe("hr");
        expect(names.get(U.owner!)).toBe("owner");
        expect(names.get(U.stranger!)).toBeNull();
        const managers = await db.query<{ full_name: string; left_company: boolean }>(
          "select full_name, left_company from public.change_history_managers($1)",
          [org],
        );
        expect(managers.rows).toContainEqual({ full_name: "hr", left_company: true });
        expect(managers.rows).toContainEqual({ full_name: "owner", left_company: false });
        expect(managers.rows.map((m) => m.full_name)).not.toContain("stranger");
      },
      setup,
    );
  });

  it("believes no event a manager wrote by hand about a login or a person", async () => {
    const forge = `insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after) values
      ('${org}', '${U.admin}', 'team.note', 'memberships', null, '{"user_id": "${U.stranger}"}'),
      ('${org}', '${U.admin}', 'team.note', 'workers', '${worker}', '{"worker_id": "${worker}"}'),
      ('${org}', '${U.admin}', 'people.employment_ended', 'workers', '${worker}', '{"worker_id": "${worker}"}'),
      ('${org}', '${U.admin}', 'pii.reveal', 'workers', '${worker}', '{"field": "nin"}')`;
    // As log_audit itself takes it.
    expect(
      await code(
        as("admin", () =>
          db.query("select public.log_audit($1, 'team.note', 'memberships', null, null, $2)", [
            org,
            { user_id: U.stranger },
          ]),
        ),
      ),
    ).toBe("no refusal");
    await as(
      "admin",
      async () => {
        const { rows } = await db.query("select * from public.change_history_people($1, $2)", [
          org,
          [U.stranger],
        ]);
        expect(rows).toEqual([]);
        const about = (await page({ p_worker_id: worker })).map((r) => r.action).sort();
        expect(about).toEqual(["pii.reveal", "workers.insert"]);
      },
      forge,
    );
  });

  it("gives a person's data copy no words a manager could have typed about them", async () => {
    const setup = `insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason) values
      ('${org}', '${U.admin}', 'data_export.worker_finished', 'workers', '${worker}', null, '{"note": "Forged words"}', 'Forged words'),
      ('${org}', '${U.admin}', 'people.employment_ended', 'workers', '${worker}', '{"x": "Forged words"}', '{"note": "Forged words"}', 'Forged words'),
      ('${org}', '${U.admin}', 'team.note', 'workers', '${worker}', null, '{"worker_id": "${worker}"}', 'Forged words'),
      ('${org}', '${U.admin}', 'pii.reveal', 'workers', '${worker}', null, '{"field": "nin", "note": "Forged words"}', 'Tax form'),
      ('${org}', '${U.admin}', 'workers.update', 'workers', '${worker}', '{"job_title": "Guard"}', '{"job_title": "Lead"}', null)`;
    await as(
      "hr",
      async () => {
        const begun = await db.query<{ id: string }>(
          "select public.begin_data_export($1, 'worker', $2)::text as id",
          [org, worker],
        );
        const { rows } = await db.query<{
          action: string;
          before: unknown;
          after: unknown;
          reason: string | null;
        }>("select action, before, after, reason from public.data_export_worker_audit($1)", [
          begun.rows[0]!.id,
        ]);
        expect(JSON.stringify(rows)).not.toContain("Forged words");
        const of = (action: string) => rows.filter((r) => r.action === action);
        expect(of("team.note")).toEqual([]);
        // What happened stays, without its words.
        const blank = { before: null, after: null, reason: null };
        expect(of("people.employment_ended")).toMatchObject([blank]);
        expect(of("data_export.worker_finished")).toMatchObject([blank]);
        expect(of("pii.reveal")).toMatchObject([{ after: { field: "nin" }, reason: null }]);
        expect(JSON.stringify(rows)).not.toContain("Tax form");
        expect(of("workers.update")).toMatchObject([{ after: { job_title: "Lead" } }]);
      },
      setup,
    );
  });

  it("gives a rule for HR's own fields to owners and to admins who hold HR", async () => {
    const setup = `insert into private.audit_rules (scope, name, areas, admin_reads, with_hr, kind)
        values ('part', 'hr_fields', '{people}', false, true, 'people');
      insert into public.audit_log (organisation_id, action, entity) values ('${org}', 'hr_fields.update', 'hr_fields')`;
    const seen = (who: string) =>
      as(who, async () => (await page()).filter((r) => r.entity === "hr_fields").length, setup);
    expect(await seen("owner")).toBe(1);
    expect(await seen("superAdmin")).toBe(1);
    expect(await seen("admin and HR")).toBe(1);
    expect(await seen("admin")).toBe(0);
    expect(await seen("everything")).toBe(0);
  });

  it("allows 5 downloads an hour a person, each on the record, which nobody writes by hand", async () => {
    await as("admin", async () => {
      const sent = {
        from: "2026-12-01",
        to: "soon",
        kind: "payroll",
        by: "lira",
        worker_id: worker,
        background: true,
        note: "Musa took the money",
      };
      const begin = () =>
        db.query("select public.begin_change_history_download($1, $2)", [org, sent]);
      for (let i = 0; i < 5; i += 1) await begin();
      const rows = await page({ p_kind: "files", p_actor_id: U.admin });
      expect(rows.map((r) => r.action)).toEqual(Array(5).fill("change_history.downloaded"));
      const kept = await db.query<{ after: unknown }>(
        "select after from public.audit_log where id = $1",
        [rows[0]!.id],
      );
      // Only the filters it knows, each in its own shape.
      expect(kept.rows[0]!.after).toEqual({
        from: "2026-12-01",
        kind: "payroll",
        by: "lira",
        worker_id: worker,
        background: true,
      });
      expect(await code(begin())).toBe("MLHI1");
    });
    expect(
      await code(
        as("owner", () =>
          db.query("select public.log_audit($1, 'change_history.downloaded', 'audit_log')", [org]),
        ),
      ),
    ).toBe("42501");
  });

  it("nobody signed in, or the secret key, reads the rules", async () => {
    expect(await code(as("owner", () => db.query("select 1 from private.audit_rules")))).toBe(
      "42501",
    );
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from unnest(array['anon', 'authenticated', 'service_role']) r
       where has_table_privilege(r, 'private.audit_rules', 'select, insert, update, delete')`,
    );
    expect(rows[0]!.n).toBe(0);
  });

  it("reads the first page of a long log by its index, not by going through it", async () => {
    await db.query("begin");
    try {
      await db.query("set local track_functions = 'all'");
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.audit_log (organisation_id, actor_id, action, entity, after, at)
         select $1, $2, 'shift_assignments.insert', 'shift_assignments', '{}', now() - g * interval '1 minute'
         from generate_series(1, 60000) g`,
        [org, U.owner],
      );
      await db.query("set local session_replication_role = origin");
      for (const who of ["owner", "admin", "hides clients"]) {
        await db.query("select set_config('request.jwt.claims', $1, true)", [
          await liveClaims(db, { sub: U[who], role: "authenticated" }),
        ]);
        await db.query("set local role authenticated");
        const calls = async () => {
          await db.query("reset role");
          const { rows } = await db.query<{ n: string }>(
            "select coalesce(pg_stat_get_xact_function_calls('private.session_trusted()'::regprocedure), 0) as n",
          );
          await db.query("set local role authenticated");
          return Number(rows[0]!.n);
        };
        const was = await calls();
        const began = performance.now();
        expect((await page({ p_limit: 51 })).length, who).toBe(51);
        // About 0.05 seconds on a million lines; far from what a scan with a check a line would take.
        expect(performance.now() - began, who).toBeLessThan(1500);
        expect((await calls()) - was, who).toBeLessThan(40);
        await db.query("reset role");
      }
    } finally {
      await db.query("rollback");
    }
  }, 60_000);
});
