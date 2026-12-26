/**
 * Slice 5.5: surveys are anonymous. Nothing per answer is stored, results appear only after closing and
 * only for 5 or more answers, and answering writes nothing that could say who said what.
 */
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  markPasswordTrusted,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let finance: TestUser;
const workers: Client[] = [];
let org: string;

const code = async (q: PromiseLike<{ error: { code?: string } | null }>) =>
  (await q).error?.code ?? null;

async function workerLogin(n: number): Promise<Client> {
  const worker = await admin
    .from("workers")
    .insert({
      organisation_id: org,
      staff_id: `SV-${String(n).padStart(5, "0")}`,
      first_name: "Person",
      last_name: `Number ${n}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
    } as never)
    .select("id")
    .single();
  expect(worker.error).toBeNull();
  const email = `rls-sv-${randomUUID()}@example.test`;
  const password = `${randomUUID()}a1`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  const membership = await admin.from("memberships").insert({
    organisation_id: org,
    user_id: created.data.user!.id,
    role: "worker",
    worker_id: worker.data!.id,
  });
  expect(membership.error).toBeNull();
  await markPasswordTrusted(created.data.user!.id);
  const client = anonClient();
  expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();
  return client;
}

const questions = [
  { kind: "scale", prompt: "How is the new rota?" },
  { kind: "yesno", prompt: "Would you keep it?" },
  { kind: "choice", prompt: "Which shift?", options: ["Day", "Night"] },
  { kind: "text", prompt: "Anything else?" },
];

async function make(as: Client = hr.client): Promise<{ id: string; q: string[] }> {
  const saved = await as.rpc("save_survey", {
    p_organisation_id: org,
    p_title: "New rota",
    p_questions: questions,
  });
  expect(saved.error).toBeNull();
  const rows = await db.query<{ id: string }>(
    "select id from public.survey_questions where survey_id = $1 order by position",
    [saved.data],
  );
  return { id: saved.data!, q: rows.rows.map((r) => r.id) };
}

const open = (id: string) =>
  hr.client.rpc("open_survey", { p_organisation_id: org, p_survey_id: id });
const close = (id: string) =>
  hr.client.rpc("close_survey", { p_organisation_id: org, p_survey_id: id });
const submit = (as: Client, id: string, answers: Record<string, unknown>) =>
  as.rpc("submit_survey", {
    p_organisation_id: org,
    p_survey_id: id,
    p_answers: answers as never,
  });
const counts = async (sql: string, params: unknown[] = []) =>
  Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("sv-owner", "Survey Org");
  other = await createTenantUser("sv-other", "Other Survey Org");
  org = owner.orgId;
  hr = await createTestUser("sv-hr");
  finance = await createTestUser("sv-fin");
  for (const [user, role] of [
    [hr, "hr"],
    [finance, "finance"],
  ] as const) {
    const { error } = await insertMembership(admin, {
      organisation_id: org,
      user_id: user.id,
      role,
    });
    expect(error).toBeNull();
  }
  for (let n = 1; n <= 6; n += 1) workers.push(await workerLogin(n));
});

afterAll(async () => {
  await db?.end();
});

describe("surveys", () => {
  it("are off until the company turns them on, and only owner, super admin and HR run them", async () => {
    const save = (as: Client) =>
      as.rpc("save_survey", { p_organisation_id: org, p_title: "A", p_questions: questions });
    expect(await code(save(hr.client))).toBe("MLAR1");
    const on = await owner.client.rpc("set_staff_part", {
      p_organisation_id: org,
      p_part: "surveys",
      p_enabled: true,
    });
    expect(on.error).toBeNull();
    expect(await code(save(finance.client))).toBe("42501");
    expect(await code(save(workers[0]!))).toBe("42501");
    expect(await code(save(other.client))).toBe("42501");
  });

  it("need 5 people who can sign in", async () => {
    const saved = await other.client.rpc("save_survey", {
      p_organisation_id: other.orgId,
      p_title: "A",
      p_questions: questions,
    });
    expect(saved.error?.code).toBe("MLAR1");
    await db.query("update public.organisations set surveys_enabled = true where id = $1", [
      other.orgId,
    ]);
    const small = await owner.client.rpc("save_survey", {
      p_organisation_id: org,
      p_title: "Kept as a draft",
      p_questions: questions,
    });
    expect(small.error).toBeNull();
    const theirs = await other.client.rpc("save_survey", {
      p_organisation_id: other.orgId,
      p_title: "A",
      p_questions: questions,
    });
    expect(
      await code(
        other.client.rpc("open_survey", {
          p_organisation_id: other.orgId,
          p_survey_id: theirs.data!,
        }),
      ),
    ).toBe("MLQS6");
  });

  it("show nothing while open, and after closing only totals: nothing says who said what", async () => {
    const { id, q } = await make();
    expect((await open(id)).data).toBe(9);
    const before = await counts(
      "select count(*) as n from public.audit_log where organisation_id = $1",
      [org],
    );
    for (const [n, w] of workers.entries()) {
      const answers: Record<string, unknown> = { [q[0]!]: 4, [q[1]!]: true, [q[2]!]: n % 2 };
      // Only 4 write something: fewer than 5, so never shown.
      if (n < 4) answers[q[3]!] = `Secret words ${"abcdef"[n]}`;
      expect((await submit(w, id, answers)).error).toBeNull();
    }
    expect(await code(submit(workers[0]!, id, { [q[1]!]: false }))).toBe("MLQS4");
    expect(await code(submit(other.client, id, { [q[1]!]: false }))).toBe("42501");

    // Answering writes one row, in one table no one can read: no log, no notice, no time, no login.
    expect(
      await counts("select count(*) as n from public.audit_log where organisation_id = $1", [org]),
    ).toBe(before);
    const columns = await db.query<{ c: string }>(
      `select column_name as c from information_schema.columns
       where table_schema = 'private' and table_name = 'survey_box' order by 1`,
    );
    expect(columns.rows.map((r) => r.c)).toEqual([
      "answered",
      "organisation_id",
      "survey_id",
      "tally",
    ]);
    for (const client of [owner.client, hr.client]) {
      expect((await client.from("survey_results").select("*").eq("survey_id", id)).data).toEqual(
        [],
      );
    }
    const progress = await hr.client.rpc("survey_progress", { p_organisation_id: org });
    expect(progress.data).toEqual({ [id]: 6 });
    expect(await code(finance.client.rpc("survey_progress", { p_organisation_id: org }))).toBe(
      "42501",
    );

    expect((await close(id)).data).toEqual({ answers: 6 });
    const results = await hr.client
      .from("survey_results")
      .select("question_id, answers, counts, texts")
      .eq("survey_id", id);
    const by = new Map(results.data!.map((r) => [r.question_id, r]));
    expect(by.get(q[0]!)).toMatchObject({ answers: 6, counts: { "4": 6 }, texts: [] });
    expect(by.get(q[2]!)).toMatchObject({ counts: { "0": 3, "1": 3 } });
    expect(by.has(q[3]!)).toBe(false);
    for (const table of ["survey_box", "survey_invites"]) {
      expect(
        await counts(`select count(*) as n from private.${table} where survey_id = $1`, [id]),
      ).toBe(0);
    }
    expect(
      await counts(
        "select count(*) as n from public.audit_log where after::text like '%Secret words%'",
      ),
    ).toBe(0);
    expect((await finance.client.from("survey_results").select("*")).data).toEqual([]);
    expect(
      (await other.client.from("survey_results").select("*").eq("survey_id", id)).data,
    ).toEqual([]);
    expect(await code(submit(workers[0]!, id, { [q[1]!]: false }))).toBe("MLQS2");
    expect(await code(open(id))).toBe("MLQS3");
    expect(await code(close(id))).toBe("MLQS3");
  });

  it("destroy fewer than 5 answers unread when closed", async () => {
    const { id, q } = await make();
    await open(id);
    for (const w of workers.slice(0, 4)) await submit(w, id, { [q[1]!]: true });
    expect((await close(id)).data).toEqual({ answers: 4 });
    expect(
      await counts("select count(*) as n from public.survey_results where survey_id = $1", [id]),
    ).toBe(0);
    expect(
      await counts("select count(*) as n from private.survey_box where survey_id = $1", [id]),
    ).toBe(0);
  });

  it("show written answers only from 5, refuse long numbers without repeating them, and drop words after a year", async () => {
    const { id, q } = await make();
    await open(id);
    const refused = await submit(workers[0]!, id, { [q[3]!]: "Call 08031234567" });
    expect(refused.error?.code).toBe("MLQS7");
    expect(JSON.stringify(refused.error)).not.toContain("0803");
    for (const [a, b] of [
      [q[0]!, 9],
      [q[2]!, 2],
      [q[1]!, "true"],
    ] as const) {
      expect(await code(submit(workers[0]!, id, { [a]: b }))).toBe("MLQS5");
    }
    for (const [n, w] of workers.slice(0, 5).entries()) {
      await submit(w, id, { [q[3]!]: `Words ${"abcde"[n]}` });
    }
    await close(id);
    const texts = async () =>
      (
        await db.query("select answers, texts from public.survey_results where survey_id = $1", [
          id,
        ])
      ).rows[0] as { answers: number; texts: string[] };
    expect([...(await texts()).texts].sort()).toEqual(
      ["a", "b", "c", "d", "e"].map((x) => `Words ${x}`),
    );
    await db.query("select private.purge_survey_texts()");
    expect((await texts()).texts).toHaveLength(5);
    await db.query(
      "update public.surveys set closed_at = now() - interval '13 months' where id = $1",
      [id],
    );
    await db.query("select private.purge_survey_texts()");
    expect(await texts()).toEqual({ answers: 5, texts: [] });
  });

  it("list a person's open surveys, without their answers", async () => {
    const { id, q } = await make();
    await open(id);
    const mine = async () =>
      (await workers[5]!.rpc("my_surveys", { p_organisation_id: org })).data as {
        id: string;
        answered: boolean;
        questions: unknown[];
      }[];
    expect((await mine()).find((s) => s.id === id)).toMatchObject({ answered: false });
    await submit(workers[5]!, id, { [q[0]!]: 1 });
    expect((await mine()).find((s) => s.id === id)).toMatchObject({
      answered: true,
      questions: [],
    });
    await close(id);
    expect(await mine()).not.toContainEqual(expect.objectContaining({ id }));
  });
});
