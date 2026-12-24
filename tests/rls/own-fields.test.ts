/**
 * Slice 2.5: your own fields (docs/PHASE_12_WAVE_2.md "2.5").
 *
 * - Information only: no function, view or policy outside the slice names the two tables, and a run
 *   through the real engine is the same to the kobo with every person filled in and without.
 * - A NIN, BVN, bank account or pension number is refused in a value of every kind, in a choice and in
 *   a name, for the owner and for the secret key alike.
 * - HR-only: the field and its values reach the owner, a super admin and HR alone: not an admin, an
 *   operations manager, a line manager, Finance, the person, the change log or Lira's read.
 * - Nobody fills in their own, an owner included; nothing through a Lira card; a line manager reads
 *   their own people's open fields; another company reads nothing.
 * - History is kept: a kind is fixed once used, a value is never edited or removed.
 * - The people import writes them with the people, or not at all.
 */
import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMutation } from "@/server/identity/mutate";
import { createRunSpec, recalculateRunSpec } from "@/server/payroll/runs";
import { exportPeopleSpec } from "@/server/people/bulk";
import {
  checkOwnFieldFileSpec,
  fillOwnFieldsSpec,
  hasHrOnlyAnswers,
  loadOwnFieldAnswers,
  loadOwnFields,
  saveOwnFieldFileSpec,
  saveOwnFieldSpec,
} from "@/server/people/own-fields";
import { loadPeopleDirectory } from "@/server/people/people-data";
import { loadTeamPeople } from "@/server/people/people-scope";
import type { Database, Json } from "@/types/db";

import { giveRuleSetV1 } from "./helpers/payroll";
import { linkToWorker } from "./helpers/payroll-seats";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  insertMembershipAsOwner,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];
type Staff = "super_admin" | "admin" | "hr" | "finance" | "ops_manager" | "line_manager";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<Staff, TestUser>;
/** Reports to the line manager. */
let musa: string;
/** Reports to nobody. */
let bisi: string;
/** The HR person's own employee record. */
let hrSelf: string;
let size: string;
let note: string;

const ctxOf = (user: TestUser, role: Role, orgId = owner.orgId) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: orgId,
  role,
});

async function addWorker(
  first: string,
  extra: Partial<Database["public"]["Tables"]["workers"]["Insert"]> = {},
  orgId = owner.orgId,
): Promise<string> {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `OF-${randomUUID().slice(0, 8)}`,
      first_name: first,
      last_name: "Field",
      employment_type: "permanent",
      start_date: "2025-01-06",
      tax_state: "Lagos",
      ...extra,
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id;
}

type FieldArgs = {
  id?: string;
  kind?: string;
  choices?: string[];
  visibility?: string;
  filter?: boolean;
  archived?: boolean;
};

const saveField = (by: Client, name: string, args: FieldArgs = {}, orgId = owner.orgId) =>
  by.rpc("save_person_field", {
    p_organisation_id: orgId,
    p_field_id: (args.id ?? null) as unknown as string,
    p_name: name,
    p_kind: args.kind ?? "text",
    p_choices: args.choices ?? [],
    p_visibility: args.visibility ?? "open",
    p_is_filter: args.filter ?? false,
    p_archived: args.archived ?? false,
  });

async function field(name: string, args: FieldArgs = {}, orgId = owner.orgId, by = owner.client) {
  const { data, error } = await saveField(by, name, args, orgId);
  if (error) throw new Error(`${error.code} ${error.message}`);
  return data;
}

const fill = (
  by: Client,
  rows: {
    worker_id: string | null;
    values: Record<string, string | null>;
    was?: Record<string, string | null>;
  }[],
  dryRun = false,
  orgId = owner.orgId,
) =>
  by.rpc("save_person_field_values", {
    p_organisation_id: orgId,
    p_rows: rows as unknown as Json,
    p_dry_run: dryRun,
  });

async function answers(by: Client, worker: string): Promise<Record<string, string>> {
  const { data, error } = await by.rpc("person_field_current", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [worker],
  });
  if (error) throw new Error(error.message);
  return (data as Record<string, Record<string, string>>)[worker] ?? {};
}

/** The same login with the header every request from a Lira card's Confirm carries. */
async function throughLira(user: TestUser): Promise<Client> {
  const { data } = await user.client.auth.getSession();
  const env = loadLocalEnv();
  return createClient<Database>(env.apiUrl, env.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      headers: {
        Authorization: `Bearer ${data.session!.access_token}`,
        "x-metalira-lira-card": randomUUID(),
      },
    },
  });
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("own-f-owner", "Own Fields Org");
  other = await createTenantUser("own-f-other", "Other Fields Org");
  hrSelf = await addWorker("Halima");
  for (const role of [
    "super_admin",
    "admin",
    "hr",
    "finance",
    "ops_manager",
    "line_manager",
  ] as const) {
    staff[role] = await createTestUser(`own-f-${role}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[role].id,
      role,
      worker_id: role === "hr" ? hrSelf : null,
    });
    expect(error).toBeNull();
  }
  const { data } = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("user_id", staff.line_manager.id)
    .single();
  musa = await addWorker("Musa", { line_manager_membership_id: data!.id });
  bisi = await addWorker("Bisi");
  size = await field("Uniform size", {
    kind: "choice",
    choices: ["Small", "Medium", "Large"],
    filter: true,
  });
  note = await field("Welfare note", { visibility: "hr" });
  const saved = await fill(staff.hr.client, [
    { worker_id: musa, values: { [size]: "large", [note]: "Prefers mornings" } },
    { worker_id: bisi, values: { [size]: "Small", [note]: "Moving house" } },
  ]);
  expect(saved.error).toBeNull();
  expect(saved.data).toMatchObject({ people: 2, changes: 4 });
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("information only", () => {
  it("is read by nothing in the database but the slice itself", async () => {
    const { rows } = await db.query<{ name: string }>(
      `select n.nspname || '.' || p.proname as name from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private') and p.prosrc ~* 'person_field'
       union
       select 'view ' || viewname from pg_views
       where schemaname in ('public', 'private') and definition ~* 'person_field'
       union
       select 'policy ' || tablename from pg_policies
       where tablename not in ('person_fields', 'person_field_values')
         and coalesce(qual, '') || coalesce(with_check, '') ~* 'person_field'
       order by 1`,
    );
    expect(rows.map((r) => r.name)).toEqual([
      "private.audit_part", // which rule a line of the change log falls under (2.6b)
      "private.my_person_fields",
      "private.open_person_field_ids",
      "private.person_field_choices_ok",
      "private.person_field_has_number",
      "private.person_field_name_ok",
      "private.person_field_parse",
      "private.person_fields_guard",
      "private.save_person_field",
      "private.save_person_field_values",
      "private.set_person_field_order",
      "public.commit_import_batch", // hands a file's answers over with the new people
      "public.my_person_fields",
      "public.person_field_current",
      "public.person_open_fields",
      "public.save_person_field",
      "public.save_person_field_values",
      "public.set_person_field_order",
    ]);
  });

  it("changes no kobo of a pay run, whatever people's fields say", async () => {
    const company = await createTenantUser("own-f-pay", "Own Fields Payroll Org");
    const org = company.orgId;
    await giveRuleSetV1(admin, org);
    const hrUser = await createTestUser("own-f-pay-hr");
    expect(
      (await insertMembership(admin, { organisation_id: org, user_id: hrUser.id, role: "hr" }))
        .error,
    ).toBeNull();
    const hr = ctxOf(hrUser, "hr", org);
    const ids: string[] = [];
    for (const [first, type, rate] of [
      ["Ada", "permanent", 12_000_000],
      ["Kola", "contract", 9_111_111],
      ["Uche", "permanent", 4_000_003],
    ] as const) {
      const id = await addWorker(first, { employment_type: type }, org);
      ids.push(id);
      const basic = Math.floor(rate / 2);
      const made = await admin.from("pay_rates").insert({
        organisation_id: org,
        worker_id: id,
        effective_from: "2025-01-06",
        pay_type: "monthly",
        basic_kobo: basic,
        housing_kobo: 0,
        transport_kobo: rate - basic,
        other_allowances_kobo: 0,
      } as never);
      expect(made.error).toBeNull();
    }
    const run = await runMutation(hr, createRunSpec, { periodStart: "2026-10-20" });
    expect(run.calculated).toBe(true);
    await runMutation(hr, recalculateRunSpec, { runId: run.runId });
    const before = await snapshot(run.runId);
    expect(before.slips).toHaveLength(3);
    // Names and answers that look as much like pay as a field can.
    const fields = await Promise.all([
      field("Daily rate agreed", { kind: "number" }, org, company.client),
      field("Tax exempt", { kind: "yes_no" }, org, company.client),
      field("End of contract", { kind: "date" }, org, company.client),
      field("Allowance group", { kind: "choice", choices: ["A", "B"] }, org, company.client),
      field("Paid elsewhere", { visibility: "hr" }, org, company.client),
    ]);
    const saved = await fill(
      hrUser.client,
      ids.map((id) => ({
        worker_id: id,
        values: Object.fromEntries(
          fields.map((f, i) => [f, ["999999", "Yes", "2026-10-25", "B", "Yes, do not pay"][i]!]),
        ),
      })),
      false,
      org,
    );
    expect(saved.error).toBeNull();
    expect(saved.data).toMatchObject({ people: 3, changes: 15 });
    await runMutation(hr, recalculateRunSpec, { runId: run.runId });
    expect(await snapshot(run.runId)).toEqual(before);
  }, 240_000);
});

/** Everything the run holds, inputs' fingerprint included, without the row ids and times. */
async function snapshot(runId: string) {
  const { rows: slips } = await db.query<Record<string, unknown>>(
    `select to_jsonb(p) - 'id' - 'created_at' - 'updated_at' as slip,
       (select jsonb_agg(to_jsonb(l) - 'id' - 'payslip_id' - 'created_at'
          order by l.kind, l.code, l.label, l.amount_kobo)
        from public.payslip_lines l where l.payslip_id = p.id) as lines
     from public.payslips p where p.run_id = $1 order by p.worker_id`,
    [runId],
  );
  const { rows: run } = await db.query<Record<string, unknown>>(
    `select to_jsonb(r) - 'calculated_at' - 'updated_at' as run
     from public.payroll_runs r where id = $1`,
    [runId],
  );
  return { slips, run: run[0] };
}

const NUMBERS = {
  NIN: "12345678901",
  "BVN with spaces": "222 3344 5566",
  "bank account": "0123456789",
  "RSA PIN": "PEN100200300400",
  "full-width digits": "１２３４５６７８９０１",
  "Bengali digits": "১২৩৪৫৬৭৮৯০১",
  "Adlam digits":
    "\u{1E951}\u{1E952}\u{1E953}\u{1E954}\u{1E955}\u{1E956}\u{1E957}\u{1E958}\u{1E959}\u{1E950}\u{1E951}",
  "N'Ko digits": "\u07C1\u07C2\u07C3\u07C4\u07C5\u07C6\u07C7\u07C8\u07C9\u07C0\u07C1",
  "digits split by marks": "12-34/56.78_90",
};

describe("personal numbers", () => {
  it("are refused in a value of every kind", async () => {
    const kinds = {
      text: await field("Anything"),
      number: await field("How many", { kind: "number" }),
      date: await field("When", { kind: "date" }),
      yes_no: await field("Whether", { kind: "yes_no" }),
      choice: size,
    };
    for (const [kind, id] of Object.entries(kinds)) {
      for (const [what, number] of Object.entries(NUMBERS)) {
        for (const typed of [number, `ref ${number}`]) {
          const { error } = await fill(owner.client, [
            { worker_id: bisi, values: { [id]: typed } },
          ]);
          expect(error?.code, `${what} in ${kind}`).toBe("MLOF5");
          // Never said back.
          expect(error!.message).not.toContain(number);
        }
      }
    }
    // The largest number a number field takes has 9 digits.
    expect(
      (await fill(owner.client, [{ worker_id: bisi, values: { [kinds.number]: "999,999,999" } }]))
        .error,
    ).toBeNull();
    for (const f of [kinds.text, kinds.number, kinds.date, kinds.yes_no]) {
      const { data } = await admin.from("person_fields").select("name, kind").eq("id", f).single();
      await field(data!.name, { id: f, kind: data!.kind, archived: true });
    }
  });

  it("are refused in a choice, and in a field's name by number or by word", async () => {
    for (const number of Object.values(NUMBERS)) {
      const choice = await saveField(owner.client, "Card", { kind: "choice", choices: [number] });
      expect(choice.error?.code).toBe("MLOF3");
      expect((await saveField(owner.client, `Ref ${number}`)).error?.code).toBe("MLOF2");
    }
    for (const name of [
      "NIN",
      "nin number",
      "N.I.N",
      "N I N",
      "N1N",
      "Ｎｉｎ",
      "NÍN",
      "\u0412VN", // a Cyrillic letter for the B
      "BVN",
      "Employee's BVN",
      "Bank",
      "Bank account",
      "Account number",
      "Acct no",
      "NUBAN",
      "Pension number",
      "RSA PIN",
      "PenCom PIN",
      "National ID",
      "National identity number",
      "Email password",
      "staffBVN",
      "myNIN",
      "Account",
      "Acct",
      "Salary account",
      "Bank of hours BVN",
      "NIN pin badge",
      "Benin NIN",
      "BeninNIN",
    ]) {
      expect((await saveField(owner.client, name)).error?.code, name).toBe("MLOF2");
    }
    const { data } = await admin
      .from("person_fields")
      .select("name")
      .eq("organisation_id", owner.orgId)
      .is("archived_at", null);
    expect(data!.map((f) => f.name).sort()).toEqual(["Uniform size", "Welfare note"]);
    // Ordinary names that only look close.
    for (const name of [
      "Training",
      "Banksman card",
      "Suspension notes",
      "Union branch",
      "Pin badge",
      "Food bank",
      "Power bank",
      "Bank of hours",
      "Account manager",
      "Benin",
      "Benin office",
      "From Benin City",
      "Melanin",
    ]) {
      const id = await field(name);
      await field(name, { id, archived: true });
    }
  });

  it("are not mistaken for a date with a time", async () => {
    const text = await field("Induction");
    const date = await field("Induction day", { kind: "date" });
    const saved = await fill(owner.client, [
      { worker_id: bisi, values: { [text]: "2026-12-23 10:30", [date]: "2026-12-23 00:00:00" } },
    ]);
    expect(saved.error).toBeNull();
    expect(await answers(owner.client, bisi)).toMatchObject({
      [text]: "2026-12-23 10:30",
      [date]: "2026-12-23",
    });
    const beside = await fill(owner.client, [
      { worker_id: bisi, values: { [text]: "2026-12-23 10:30, 12345678901" } },
    ]);
    expect(beside.error?.code).toBe("MLOF5");
    await field("Induction", { id: text, archived: true });
    await field("Induction day", { id: date, kind: "date", archived: true });
  });

  it("are refused for the database owner too, and the secret key writes nothing", async () => {
    const insert = (value: string) =>
      db.query(
        `insert into public.person_field_values
           (organisation_id, worker_id, field_id, value, created_by) values ($1, $2, $3, $4, $5)`,
        [owner.orgId, bisi, size, value, owner.id],
      );
    for (const number of Object.values(NUMBERS)) {
      await expect(insert(number)).rejects.toMatchObject({ code: "23514" });
    }
    await expect(
      db.query(
        `insert into public.person_fields (organisation_id, name, kind, visibility, created_by)
         values ($1, 'BVN', 'text', 'open', $2)`,
        [owner.orgId, owner.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    const secret = await admin.from("person_field_values").insert({
      organisation_id: owner.orgId,
      worker_id: bisi,
      field_id: size,
      value: "Small",
      created_by: owner.id,
    });
    expect(secret.error?.code).toBe("42501");
  });
});

describe("who reads what", () => {
  it("shows an HR-only field and its value to the owner, a super admin and HR alone", async () => {
    for (const user of [owner, staff.super_admin, staff.hr]) {
      const fields = await loadOwnFields(user.client, owner.orgId);
      expect(fields.map((f) => f.name)).toEqual(["Uniform size", "Welfare note"]);
      expect(await answers(user.client, musa)).toEqual({
        [size]: "Large",
        [note]: "Prefers mornings",
      });
    }
    for (const role of ["admin", "ops_manager", "line_manager"] as const) {
      const fields = await loadOwnFields(staff[role].client, owner.orgId, { archived: true });
      expect(fields.map((f) => f.name)).toContain("Uniform size");
      expect(fields.some((f) => f.visibility === "hr" || f.name === "Welfare note")).toBe(false);
      expect(await answers(staff[role].client, musa)).toEqual({ [size]: "Large" });
      const rows = await staff[role].client
        .from("person_field_values")
        .select("id")
        .eq("field_id", note);
      expect(rows.data).toEqual([]);
    }
    for (const user of [staff.finance, other]) {
      expect(await loadOwnFields(user.client, owner.orgId)).toEqual([]);
      expect(await answers(user.client, musa)).toEqual({});
    }
  });

  it("shows a line manager their own people only", async () => {
    expect(await answers(staff.line_manager.client, bisi)).toEqual({});
    const all = await loadOwnFieldAnswers(staff.line_manager.client, owner.orgId, [
      { id: size },
      { id: note },
    ]);
    expect(Object.keys(all)).toEqual([musa]);
  });

  it("never gives Lira an HR-only field, whoever asks", async () => {
    for (const user of [owner, staff.hr, staff.admin, staff.line_manager]) {
      const { data, error } = await user.client.rpc("person_open_fields", {
        p_organisation_id: owner.orgId,
        p_worker_id: musa,
      });
      expect(error).toBeNull();
      expect(data).toEqual([{ name: "Uniform size", value: "Large" }]);
    }
  });

  it("shows the person their own open fields in the worker app, and nothing else", async () => {
    const login = await createTestUser("own-f-worker");
    expect(
      (
        await insertMembership(admin, {
          organisation_id: owner.orgId,
          user_id: login.id,
          role: "worker",
          worker_id: musa,
        })
      ).error,
    ).toBeNull();
    const mine = await login.client.rpc("my_person_fields", { p_organisation_id: owner.orgId });
    expect(mine.data).toEqual([{ name: "Uniform size", kind: "choice", value: "Large" }]);
    expect(await loadOwnFields(login.client, owner.orgId)).toEqual([]);
    expect((await login.client.from("person_field_values").select("id")).data).toEqual([]);
    const write = await fill(login.client, [{ worker_id: musa, values: { [size]: "Small" } }]);
    expect(write.error?.code).toBe("42501");
  });

  it("keeps an HR person from what HR wrote about them, unless they own the company", async () => {
    const saved = await fill(owner.client, [
      { worker_id: hrSelf, values: { [size]: "Medium", [note]: "Promotion in May" } },
    ]);
    expect(saved.error).toBeNull();
    expect(await answers(staff.hr.client, hrSelf)).toEqual({ [size]: "Medium" });
    expect(await answers(staff.super_admin.client, hrSelf)).toHaveProperty(note);
  });

  it("has no value in the change log, and no name of an HR-only field", async () => {
    const { data, error } = await staff.admin.client
      .from("audit_log")
      .select("action, entity, before, after, reason")
      .eq("organisation_id", owner.orgId)
      .like("action", "person_fields.%");
    expect(error).toBeNull();
    expect(data!.length).toBeGreaterThan(3);
    const text = JSON.stringify(data);
    for (const secret of ["Welfare", "Prefers", "Moving", "Promotion", "Large", "Medium"]) {
      expect(text).not.toContain(secret);
    }
    expect(data!.map((r) => r.after)).toContainEqual({
      people: 2,
      changes: 2,
      fields: ["Uniform size"],
    });
  });

  it("tells an owner that an HR-only answer was written, and never about whom; an admin nothing", async () => {
    const id = await addWorker("Private");
    const log = async (client: Client = owner.client) =>
      (
        await client
          .from("audit_log")
          .select("action, entity, entity_id, before, after, reason")
          .eq("organisation_id", owner.orgId)
          .like("action", "person_fields.%")
          .order("at")
          .order("id")
      ).data!;
    const before = (await log()).length;
    const hrOnly = {
      action: "person_fields.hr_only_filled_in",
      entity: "person_field_values",
      entity_id: null,
      before: null,
      after: null,
      reason: null,
    };
    // Only HR-only: only its own row, whatever is saved with it.
    await fill(staff.hr.client, [{ worker_id: id, values: { [note]: "One" } }]);
    expect((await log()).slice(before)).toEqual([hrOnly]);
    // Both at once: the open row counts the open answer alone.
    await fill(staff.hr.client, [{ worker_id: id, values: { [size]: "Small", [note]: "Two" } }]);
    const both = (await log()).slice(before + 1);
    expect(both).toHaveLength(2);
    expect(both).toContainEqual(hrOnly);
    expect(both).toContainEqual({
      action: "person_fields.filled_in",
      entity: "workers",
      entity_id: id,
      before: null,
      after: { people: 1, changes: 1, fields: ["Uniform size"] },
      reason: null,
    });
    // Only open: nothing else is written.
    await fill(staff.hr.client, [{ worker_id: id, values: { [size]: "Medium" } }]);
    expect((await log()).length).toBe(before + 4);
    // Set-up of an HR-only field names neither it nor its choices.
    const secret = await field("Case type", {
      kind: "choice",
      choices: ["Grievance", "Appeal"],
      visibility: "hr",
    });
    const setUp = (await log()).filter((r) => r.entity_id === secret);
    expect(setUp).toHaveLength(1);
    expect(setUp[0]!.after).toEqual({ visibility: "hr", archived: false });
    await field("Case type", {
      id: secret,
      kind: "choice",
      choices: ["Grievance", "Appeal"],
      visibility: "hr",
      archived: true,
    });
    // Slice 2.6b: an admin reads the open answers' rows alone, not even that an HR-only one exists.
    const admins = await log(staff.admin.client);
    expect(admins.map((r) => r.action)).not.toContain("person_fields.hr_only_filled_in");
    expect(admins.some((r) => r.entity_id === secret)).toBe(false);
    expect(JSON.stringify(admins)).not.toContain('"hr"');
    expect(admins.filter((r) => r.entity_id === id)).toHaveLength(2);
    // The history itself still says who and when, to those who may read the answer.
    const kept = await staff.hr.client
      .from("person_field_values")
      .select("value, created_by")
      .eq("worker_id", id)
      .eq("field_id", note)
      .order("seq");
    expect(kept.data).toEqual([
      { value: "One", created_by: staff.hr.id },
      { value: "Two", created_by: staff.hr.id },
    ]);
  });

  it("puts HR-only answers in the person's copy, and tells its maker unless it is about them", async () => {
    expect(await hasHrOnlyAnswers(staff.hr.client, owner.orgId, musa)).toBe(true);
    expect(await hasHrOnlyAnswers(staff.hr.client, owner.orgId, await addWorker("Plain"))).toBe(
      false,
    );
    // The owner wrote one about the HR person: they aren't told there is one.
    expect(await hasHrOnlyAnswers(owner.client, owner.orgId, hrSelf)).toBe(true);
    expect(await hasHrOnlyAnswers(staff.hr.client, owner.orgId, hrSelf)).toBe(false);
  });

  it("exports an HR-only column only to those who may read it", async () => {
    const csv = async (user: TestUser, role: Role) =>
      (
        await runMutation(ctxOf(user, role), exportPeopleSpec, {
          selection: { kind: "ids", ids: [musa] },
        })
      ).csv;
    expect(await csv(staff.hr, "hr")).toMatch(
      /,Uniform size,Welfare note\r\n.*,Large,Prefers mornings/,
    );
    for (const role of ["admin", "ops_manager", "line_manager"] as const) {
      const text = await csv(staff[role], role);
      expect(text).toContain(",Uniform size\r\n");
      expect(text).not.toMatch(/Welfare|Prefers/);
    }
  });

  it("filters nobody by a field that isn't offered, so a bulk change is never wider", async () => {
    const pick = (user: TestUser, role: Role, own: string, value: string) =>
      runMutation(ctxOf(user, role), exportPeopleSpec, {
        selection: { kind: "filters", filters: { [`own_${own}`]: value } },
      });
    expect((await pick(staff.admin, "admin", size, "Large")).count).toBe(1);
    for (const value of ["Moving house", "none"]) {
      await expect(pick(staff.admin, "admin", note, value)).rejects.toThrow(/Nobody/);
      await expect(pick(staff.hr, "hr", note, value)).rejects.toThrow(/Nobody/);
    }
  });

  it("offers no filter on an HR-only field to anyone, and takes it off when a field becomes one", async () => {
    // Refused at set-up, for a new field and an old one, and by the table for every other writer.
    const refused = await saveField(owner.client, "Welfare note", {
      id: note,
      visibility: "hr",
      filter: true,
    });
    expect(refused.error?.code).toBe("MLOF3");
    const fresh = await saveField(owner.client, "Hidden", { visibility: "hr", filter: true });
    expect(fresh.error?.code).toBe("MLOF3");
    await expect(
      db.query("update public.person_fields set is_filter = true where id = $1", [note]),
    ).rejects.toMatchObject({ code: "23514" });
    const list = (user: TestUser, own: Record<string, string>) =>
      loadPeopleDirectory(user.client, owner.orgId, "2026-12-23", { own });
    const turned = await field("Shift preference", { filter: true });
    expect((await list(staff.hr, {})).filterOptions.own!.map((o) => o.label)).toEqual([
      "Uniform size",
      "Shift preference",
    ]);
    // The form still sends the old tick: it is dropped, not refused.
    await field("Shift preference", { id: turned, visibility: "hr", filter: true });
    const { data: now } = await admin
      .from("person_fields")
      .select("is_filter")
      .eq("id", turned)
      .single();
    expect(now!.is_filter).toBe(false);
    // An address that names one does nothing, for those who may read it as for those who may not.
    for (const role of ["hr", "admin", "ops_manager"] as const) {
      const shared = await list(staff[role], { [note]: "Moving house", [turned]: "Nights" });
      const plain = await list(staff[role], {});
      expect(shared.filterOptions.own!.map((o) => o.label)).toEqual(["Uniform size"]);
      expect(shared.rows.map((r) => r.id)).toEqual(plain.rows.map((r) => r.id));
      expect(shared.rows.length).toBeGreaterThan(2);
      expect(JSON.stringify(shared)).not.toMatch(/Welfare|Moving/);
    }
    const team = await loadTeamPeople(staff.line_manager.client, owner.orgId, true);
    expect(team.own!.options.map((o) => o.label)).toEqual(["Uniform size"]);
    expect(JSON.stringify(team.people)).not.toMatch(/Welfare|Prefers/);
    await field("Shift preference", { id: turned, visibility: "hr", archived: true });
  });
});

describe("who changes what", () => {
  it("lets an admin fill in open fields, and refuses them an HR-only one without naming it", async () => {
    const id = await addWorker("Chidi");
    const open = await fill(staff.admin.client, [{ worker_id: id, values: { [size]: "small" } }]);
    expect(open.error).toBeNull();
    const hidden = await fill(staff.admin.client, [{ worker_id: id, values: { [note]: "x" } }]);
    const nothing = await fill(staff.admin.client, [
      { worker_id: id, values: { [randomUUID()]: "x" } },
    ]);
    expect(hidden.error).toMatchObject({ code: "MLOF7" });
    expect(hidden.error!.message).toBe(nothing.error!.message);
    expect((await saveField(staff.admin.client, "X", { id: note })).error?.code).toBe("MLOF7");
    expect((await saveField(staff.admin.client, "Y", { visibility: "hr" })).error?.code).toBe(
      "42501",
    );
    const order = await staff.admin.client.rpc("set_person_field_order", {
      p_organisation_id: owner.orgId,
      p_field_ids: [size, note],
    });
    expect(order.error?.code).toBe("MLOF7");
  });

  it("refuses everyone else, and another company", async () => {
    for (const user of [staff.finance, staff.ops_manager, staff.line_manager, other]) {
      const write = await fill(user.client, [{ worker_id: musa, values: { [size]: "Small" } }]);
      expect(write.error?.code).toBe("42501");
      expect((await saveField(user.client, "Theirs")).error?.code).toBe("42501");
    }
    // One company's field or person in another's call.
    const theirs = await field("Their field", {}, other.orgId, other.client);
    const mixed = await fill(owner.client, [{ worker_id: musa, values: { [theirs]: "x" } }]);
    expect(mixed.error?.code).toBe("MLOF7");
    const stranger = await addWorker("Stranger", {}, other.orgId);
    expect(
      (await fill(owner.client, [{ worker_id: stranger, values: { [size]: "Small" } }])).error,
    ).not.toBeNull();
    expect(await answers(owner.client, musa)).toMatchObject({ [size]: "Large" });
  });

  it("refuses one's own record, alone or in a list, an owner's too", async () => {
    const alone = await fill(staff.hr.client, [{ worker_id: hrSelf, values: { [size]: "Large" } }]);
    expect(alone.error?.code).toBe("MLOF6");
    const list = await fill(staff.hr.client, [
      { worker_id: bisi, values: { [size]: "Medium" } },
      { worker_id: hrSelf, values: { [size]: "Large" } },
    ]);
    expect(list.error?.code).toBe("MLOF6");
    expect(await answers(owner.client, bisi)).toMatchObject({ [size]: "Small" });
    const boss = await createTenantUser("own-f-boss", "Own Fields Boss Org");
    const self = await addWorker("Boss", {}, boss.orgId);
    const second = await createTestUser("own-f-second-owner");
    await insertMembershipAsOwner(boss.orgId, second.id, "owner");
    await linkToWorker(db, boss, second, self);
    const hat = await field("Hat", {}, boss.orgId, boss.client);
    const own = await fill(
      second.client,
      [{ worker_id: self, values: { [hat]: "7" } }],
      false,
      boss.orgId,
    );
    expect(own.error?.code).toBe("MLOF6");
  });

  it("refuses anything carrying a Lira card, set-up and answers alike", async () => {
    const lira = await throughLira(owner);
    expect((await saveField(lira, "Through Lira")).error?.code).toBe("MLOF0");
    expect((await fill(lira, [{ worker_id: musa, values: { [size]: "Small" } }])).error?.code).toBe(
      "MLOF0",
    );
  });

  it("refuses a custom role that hides People", async () => {
    const role = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "HR without People",
      p_packs: ["hr"],
      p_areas: ["leave", "settings"],
    } as never);
    expect(role.error).toBeNull();
    const user = await createTestUser("own-f-hidden");
    await db.query(
      `insert into public.memberships (organisation_id, user_id, role, custom_role_id)
       values ($1, $2, 'custom', $3)`,
      [owner.orgId, user.id, role.data],
    );
    expect(await loadOwnFields(user.client, owner.orgId)).toEqual([]);
    expect(await answers(user.client, musa)).toEqual({});
    expect(
      (await fill(user.client, [{ worker_id: musa, values: { [size]: "Small" } }])).error?.code,
    ).toBe("MLAR1");
    const chart = await user.client.rpc("org_chart", { p_organisation_id: owner.orgId });
    expect(chart.error?.code).toBe("MLAR1");
  });
});

describe("history", () => {
  it("adds a row a change, keeps the old ones, and writes nothing when nothing changes", async () => {
    const id = await addWorker("Dayo");
    const values = async () =>
      (
        await db.query<{ value: string | null }>(
          "select value from public.person_field_values where worker_id = $1 order by seq",
          [id],
        )
      ).rows.map((r) => r.value);
    for (const typed of ["Small", " small ", "Medium", ""]) {
      expect(
        (await fill(staff.hr.client, [{ worker_id: id, values: { [size]: typed } }])).error,
      ).toBeNull();
    }
    expect(await values()).toEqual(["Small", "Medium", null]);
    expect(await answers(owner.client, id)).toEqual({});
    for (const sql of [
      "update public.person_field_values set value = 'Large' where worker_id = $1",
      "delete from public.person_field_values where worker_id = $1",
    ]) {
      await expect(db.query(sql, [id])).rejects.toMatchObject({ code: "MLOF1" });
    }
    await expect(
      db.query("delete from public.person_fields where id = $1", [size]),
    ).rejects.toMatchObject({ code: "MLOF1" });
  });

  it("fixes a used field's kind, keeps a used choice, and never opens HR-only answers", async () => {
    expect((await saveField(owner.client, "Uniform size", { id: size })).error?.code).toBe("MLOF4");
    const fewer = await saveField(owner.client, "Uniform size", {
      id: size,
      kind: "choice",
      choices: ["Small", "Medium"],
      filter: true,
    });
    expect(fewer.error).toMatchObject({ code: "MLOF9" });
    expect((await saveField(owner.client, "Welfare note", { id: note })).error?.code).toBe("MLOF8");
    // Unused, both may change. Once open, making it HR only again hides it at once.
    const fresh = await field("Fresh", { visibility: "hr" });
    await field("Fresh", { id: fresh, kind: "number" });
    expect((await loadOwnFields(staff.admin.client, owner.orgId)).some((f) => f.id === fresh)).toBe(
      true,
    );
    await fill(owner.client, [{ worker_id: musa, values: { [fresh]: "5" } }]);
    await field("Fresh", { id: fresh, kind: "number", visibility: "hr" });
    expect(await answers(staff.admin.client, musa)).not.toHaveProperty(fresh);
    await field("Fresh", { id: fresh, kind: "number", visibility: "hr", archived: true });
    expect(
      (await fill(owner.client, [{ worker_id: musa, values: { [fresh]: "6" } }])).error?.code,
    ).toBe("MLOF7");
  });

  it("gives away nothing about an HR person's own answer when a choice is taken off", async () => {
    const plan = await field("Leaving plan", {
      kind: "choice",
      choices: ["Stay", "Redundant"],
      visibility: "hr",
    });
    await fill(owner.client, [{ worker_id: hrSelf, values: { [plan]: "Redundant" } }]);
    const drop = (by: Client) =>
      saveField(by, "Leaving plan", {
        id: plan,
        kind: "choice",
        choices: ["Stay"],
        visibility: "hr",
      });
    // An owner may see it, so they are told. The HR person's try goes the same way as if there were
    // nothing, and the answer stays as it was written.
    expect((await drop(owner.client)).error?.code).toBe("MLOF9");
    expect((await drop(staff.hr.client)).error).toBeNull();
    expect(await answers(owner.client, hrSelf)).toMatchObject({ [plan]: "Redundant" });
    // Somebody else's is counted without theirs.
    await field("Leaving plan", {
      id: plan,
      kind: "choice",
      choices: ["Stay", "Redundant"],
      visibility: "hr",
    });
    await fill(owner.client, [{ worker_id: bisi, values: { [plan]: "Redundant" } }]);
    const told = await drop(staff.hr.client);
    expect(told.error).toMatchObject({ code: "MLOF9" });
    expect(told.error!.message).toMatch(/^1 person has/);
    await field("Leaving plan", {
      id: plan,
      kind: "choice",
      choices: ["Stay", "Redundant"],
      visibility: "hr",
      archived: true,
    });
  });

  it("refuses an answer somebody else changed meanwhile, and writes none of the rest", async () => {
    const id = await addWorker("Stale");
    const save = (value: string, was: string | null) =>
      fill(staff.hr.client, [
        { worker_id: id, values: { [size]: value }, was: { [size]: was } },
        { worker_id: bisi, values: { [size]: value }, was: { [size]: "Small" } },
      ]);
    expect((await save("Large", null)).error).toBeNull();
    await fill(owner.client, [{ worker_id: bisi, values: { [size]: "Small" } }]);
    const late = await save("Medium", "");
    expect(late.error?.code).toBe("MLOFA");
    expect(await answers(owner.client, id)).toEqual({ [size]: "Large" });
    expect(await answers(owner.client, bisi)).toMatchObject({ [size]: "Small" });
    await expect(
      runMutation(ctxOf(staff.hr, "hr"), fillOwnFieldsSpec, {
        workerId: id,
        values: { [size]: "Small" },
        was: { [size]: "Medium" },
      }),
    ).rejects.toThrow(/Somebody else changed this/);
  });

  it("keeps to 30 fields, 5 filters and one of each name", async () => {
    const company = await createTenantUser("own-f-many", "Many Fields Org");
    const made: string[] = [];
    for (let i = 0; i < 30; i += 1) {
      made.push(await field(`Field ${i + 1}`, { filter: i < 5 }, company.orgId, company.client));
    }
    const add = (name: string, args?: FieldArgs) =>
      saveField(company.client, name, args, company.orgId);
    expect((await add("One more")).error?.code).toBe("MLOF3");
    expect((await add("Field 30", { id: made[29], filter: true })).error?.code).toBe("MLOF3");
    expect((await add("field-2", { id: made[29] })).error?.code).toBe("MLOF2");
    await field("Field 30", { id: made[29], archived: true }, company.orgId, company.client);
    expect((await add("One more")).error).toBeNull();
  }, 60_000);
});

describe("a file", () => {
  const file = (text: string) => new File([text], "people.csv", { type: "text/csv" });

  it("goes out and comes back the same, and only own fields change", async () => {
    const id = await addWorker("Efe");
    const { data: before } = await admin.from("workers").select("*").eq("id", id).single();
    const hr = ctxOf(staff.hr, "hr");
    const out = await runMutation(hr, exportPeopleSpec, { selection: { kind: "ids", ids: [id] } });
    const unchanged = await runMutation(hr, checkOwnFieldFileSpec, { file: file(out.csv) });
    expect(unchanged).toMatchObject({ people: 0, changes: 0, problems: [] });
    expect(unchanged.ignored).toContain("Name");

    const line = out.csv.trimEnd().split("\r\n");
    const edited = [
      line[0],
      line[1]!.replace("Efe Field", "Someone Else").replace(/,,$/, ",large,'=1+1"),
    ].join("\r\n");
    const preview = await runMutation(hr, checkOwnFieldFileSpec, { file: file(edited) });
    expect(preview).toMatchObject({
      people: 1,
      changes: 2,
      columns: ["Uniform size", "Welfare note"],
    });
    expect(preview.shown[0]).toMatchObject({
      name: "Efe Field",
      field: "Uniform size",
      was: null,
      becomes: "Large",
    });
    await expect(
      runMutation(hr, saveOwnFieldFileSpec, { file: file(edited), digest: "0".repeat(64) }),
    ).rejects.toMatchObject({ code: "invalid" });
    const saved = await runMutation(hr, saveOwnFieldFileSpec, {
      file: file(edited),
      digest: preview.digest,
    });
    expect(saved).toEqual({ people: 1, changes: 2 });
    expect(await answers(owner.client, id)).toEqual({ [size]: "Large", [note]: "=1+1" });
    const { data: after } = await admin.from("workers").select("*").eq("id", id).single();
    expect(after).toEqual(before);

    // And out again: the same file changes nothing.
    const again = await runMutation(hr, exportPeopleSpec, {
      selection: { kind: "ids", ids: [id] },
    });
    expect(await runMutation(hr, checkOwnFieldFileSpec, { file: file(again.csv) })).toMatchObject({
      changes: 0,
      problems: [],
    });
  });

  it("lists what it leaves out: a bad answer, a number, a stranger, a repeat, oneself", async () => {
    const id = await addWorker("Femi", { staff_id: "OF-FEMI" });
    await db.query("update public.workers set staff_id = 'OF-HALIMA' where id = $1", [hrSelf]);
    const text = [
      "Staff ID,Uniform size,Welfare note,Bank account",
      "OF-FEMI,Huge,12345678901,0123456789",
      "of-femi,Small,,",
      "OF-HALIMA,Large,,",
      "OF-FEMI,Small,,",
      ",Small,,",
    ].join("\n");
    const plan = await runMutation(ctxOf(staff.hr, "hr"), checkOwnFieldFileSpec, {
      file: file(text),
    });
    expect(plan.changes).toBe(0);
    expect(plan.ignored).toEqual(["Bank account"]);
    expect(plan.problems.map((p) => p.row)).toEqual([2, 2, 3, 4, 5, 6]);
    expect(JSON.stringify(plan)).not.toMatch(/12345678901|0123456789/);
    expect(await answers(owner.client, id)).toEqual({});
    // An admin's file: the HR-only column is just another column they can't use.
    const asAdmin = await runMutation(ctxOf(staff.admin, "admin"), checkOwnFieldFileSpec, {
      file: file("Staff ID,Uniform size,Welfare note\nOF-FEMI,Small,x"),
    });
    expect(asAdmin).toMatchObject({ changes: 1, ignored: ["Welfare note"], problems: [] });
    // An empty cell changes nothing, and one row is logged for a file, however many people it has.
    const both = "Staff ID,Uniform size\nOF-FEMI,Small\nOF-HALIMA,\n";
    const p = await runMutation(ctxOf(owner, "owner"), checkOwnFieldFileSpec, { file: file(both) });
    expect(p).toMatchObject({ people: 1, changes: 1, problems: [] });
  });

  it("saves one person's answers from their page", async () => {
    const id = await addWorker("Gbenga");
    const hr = ctxOf(staff.hr, "hr");
    expect(
      await runMutation(hr, fillOwnFieldsSpec, {
        workerId: id,
        values: { [size]: "Large" },
        was: { [size]: "" },
      }),
    ).toEqual({ changes: 1 });
    await expect(
      runMutation(hr, fillOwnFieldsSpec, {
        workerId: id,
        values: { [note]: "0123456789" },
        was: { [note]: "" },
      }),
    ).rejects.toThrow(/protected place/);
    await expect(
      runMutation(hr, saveOwnFieldSpec, { name: "Email", kind: "text", visibility: "open" }),
    ).rejects.toMatchObject({ fieldErrors: { name: expect.stringContaining("already keeps") } });
  });

  it("comes in with new people through the import, or nobody does", async () => {
    const batch = randomUUID();
    const rows = [randomUUID(), randomUUID()];
    const hr = staff.hr.client;
    expect(
      (
        await hr.from("import_batches").insert({
          id: batch,
          organisation_id: owner.orgId,
          file_name: "employees.csv",
          file_format: "csv",
          file_path: `${owner.orgId}/${batch}.csv`,
        })
      ).error,
    ).toBeNull();
    const check = await hr.rpc("save_import_check", {
      p_organisation_id: owner.orgId,
      p_batch_id: batch,
      p_check: { columns: ["employee_id"], file_notes: [], summary: {}, rows_expected: 2 },
      p_rows: rows.map((id, i) => ({
        id,
        row_number: i + 2,
        raw: { first_name: "New", last_name: String(i) },
        status: "ready",
      })),
      p_final: true,
    });
    expect(check.error).toBeNull();
    const people = [randomUUID(), randomUUID()];
    const item = (i: number, own: Record<string, string>) => ({
      row_id: rows[i],
      worker: {
        id: people[i],
        staff_id: `OF-NEW-${people[i]!.slice(0, 6)}`,
        first_name: "New",
        last_name: String(i),
        phone: `0803${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`,
        job_title: "Guard",
        employment_type: "permanent",
        start_date: "2026-11-02",
        nhf_opt_in: false,
        supervisor_clock_in: false,
      },
      pay_rate: null,
      department: { name: "Own fields" },
      line_manager: null,
      client: null,
      site: null,
      project: null,
      own_fields: own,
    });
    const commit = (by: Client, second: Record<string, string>) =>
      by.rpc("commit_import_batch", {
        p_organisation_id: owner.orgId,
        p_batch_id: batch,
        p_rows: [item(0, { [size]: "Large" }), item(1, second)] as unknown as Json,
      });
    expect((await commit(hr, { [note]: "12345678901" })).error?.code).toBe("MLOF5");
    expect((await commit(await throughLira(staff.hr), {})).error?.code).toBe("MLOF0");
    expect((await admin.from("workers").select("id").in("id", people)).data).toEqual([]);
    const done = await commit(hr, { [note]: "Referred by Musa" });
    expect(done.error).toBeNull();
    expect(done.data).toMatchObject({ created: 2 });
    expect(await answers(owner.client, people[0]!)).toEqual({ [size]: "Large" });
    expect(await answers(owner.client, people[1]!)).toEqual({ [note]: "Referred by Musa" });
  });
});

describe("speed and copies", () => {
  it("takes 2,000 people with 5 fields each in one save", async () => {
    const company = await createTenantUser("own-f-big", "Big Fields Org");
    await db.query(
      `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
       select $1, 'B' || n, 'Person', n::text, 'permanent', '2025-01-06' from generate_series(1, 2000) n`,
      [company.orgId],
    );
    const fields = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => field(`Detail ${n}`, {}, company.orgId, company.client)),
    );
    const { rows } = await db.query<{ id: string }>(
      "select id from public.workers where organisation_id = $1",
      [company.orgId],
    );
    const list = rows.map((r, i) => ({
      worker_id: r.id,
      values: Object.fromEntries(fields.map((f, j) => [f, `answer ${i} ${j}`])),
    }));
    const started = Date.now();
    const saved = await fill(company.client, list, false, company.orgId);
    expect(saved.error).toBeNull();
    expect(saved.data).toMatchObject({ people: 2000, changes: 10_000 });
    expect(Date.now() - started).toBeLessThan(7_000);
    const read = Date.now();
    const all = await loadOwnFieldAnswers(
      company.client,
      company.orgId,
      fields.map((id) => ({ id })),
    );
    expect(Object.keys(all)).toHaveLength(2000);
    expect(Date.now() - read).toBeLessThan(3_000);
  }, 120_000);

  it("is in the company's copy and the person's copy", async () => {
    const { rows } = await db.query<{ table_name: string; worker_columns: string[] }>(
      `select table_name, worker_columns from private.data_export_tables()
       where table_name like 'person_field%' order by 1`,
    );
    expect(rows).toEqual([
      { table_name: "person_field_values", worker_columns: ["worker_id"] },
      { table_name: "person_fields", worker_columns: [] },
    ]);
  });
});
