/**
 * Slice 14.4a: photos, documents and voice notes in team chat, against the real database and Storage
 * (docs/PHASE_14.md "What 14.4a built").
 * - The way in: only for someone who may send in that chat; only what the server read and checked; the
 *   upload address works once and leads to a name nobody opens; a file goes with one message, once.
 * - Nobody signed in reads the table or the bucket. Opening asks every time: in the chat now, from the
 *   moment one joined, not removed. Another company's, a leaver's and a removed one open for nobody.
 * - Off, held, paused, Services, read-only, managers only and Lira all count for files too.
 * - Limits by person, company and all customers, and Storage's own 10 MB and types.
 * - Clearing up, company deletion, the company export, and the admin portal's counts.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { CHAT_FILE_TYPES, CHAT_FILES_BUCKET } from "@/lib/chat-files";
import { openReport, openReportFiles } from "@/server/chat/reports";
import { cancelFile, fileSpace, finishFile, openFiles, startFile } from "@/server/chat/files";
import { dropFile, runChatFileSweep } from "@/server/chat/file-storage";
import { sendMessageAction } from "@/server/chat/actions";
import type { ChatContext } from "@/server/chat/context";

import { jpeg, sound, webp } from "../unit/fixtures/chat-files";
import {
  adminClient,
  createTestUser,
  insertMembership,
  liveClaims,
  loadLocalEnv,
  pgClient,
  type Client,
  type TestUser,
} from "./helpers/supabase";

let db: pg.Client;
let admin: Client;
let org: string;
let otherOrg: string;
let chat: string;
const who = {} as Record<"owner" | "hr" | "line" | "guard" | "outsider" | "stranger", TestUser>;
const text = (words: string) => new Uint8Array(Buffer.from(words));

const as = (name: keyof typeof who, organisationId = org): ChatContext => ({
  supabase: who[name].client,
  organisationId,
  userId: who[name].id,
});
const codeOf = async (work: PromiseLike<unknown>) => {
  try {
    const result = (await work) as { error?: { code?: string } | null } | undefined;
    return result?.error?.code ?? "none";
  } catch (error) {
    return (error as { code?: string }).code ?? "no code";
  }
};

type Kind = "photo" | "document" | "voice";
const begin = (
  name: keyof typeof who,
  over: Partial<Parameters<typeof startFile>[1]> = {},
  ctx = as(name),
) =>
  startFile(ctx, {
    conversationId: chat,
    fileId: randomUUID(),
    kind: "document" as Kind,
    ext: "txt",
    name: "Notes.txt",
    bytes: 5,
    ...over,
  });
const put = (url: string, body: Uint8Array, mime: string) =>
  fetch(url, { method: "PUT", body: Buffer.from(body), headers: { "content-type": mime } });

/** Sends a file as the screens do: its message's id is `key`. */
async function sendFile(
  name: keyof typeof who,
  {
    kind = "document",
    ext = "txt",
    body = text("hello"),
    words = "",
    key = randomUUID(),
    title = "Notes.txt",
    urgent = false,
  }: {
    kind?: Kind;
    ext?: string;
    body?: Uint8Array;
    words?: string;
    key?: string;
    title?: string;
    urgent?: boolean;
  } = {},
) {
  const ctx = as(name);
  const started = await begin(name, {
    fileId: key,
    kind,
    ext,
    bytes: body.length,
    name: kind === "document" ? title : undefined,
  });
  if (started.state !== "started") throw new Error(started.state);
  const mime = (CHAT_FILE_TYPES[kind] as Record<string, string>)[ext]!;
  expect((await put(started.url, body, mime)).ok).toBe(true);
  await finishFile(ctx, {
    fileId: key,
    small: kind === "photo" ? Buffer.from(webp).toString("base64") : undefined,
    durationMs: kind === "voice" ? 300 : undefined,
  });
  const sent = await sendMessageAction(
    { conversationId: chat, clientKey: key, body: words, withFile: true, urgent },
    ctx,
  );
  if (!sent.ok) throw new Error(sent.code);
  return { key, url: started.url, ...sent.data };
}

const page = async (name: keyof typeof who) =>
  (
    await who[name].client.rpc("chat_messages_page", {
      p_organisation_id: org,
      p_conversation_id: chat,
    })
  ).data ?? [];

/** Setup as the table owner, with triggers aside. */
async function aside(sql: string, params: unknown[] = []) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query("set local role postgres");
    for (const table of ["chat_files"])
      await db.query(`alter table private.${table} disable trigger user`);
    await db.query(sql, params);
    for (const table of ["chat_files"]) {
      await db.query(`alter table private.${table} enable always trigger chat_files_guard_update`);
      await db.query(`alter table private.${table} enable always trigger chat_files_guard_delete`);
      await db.query(`alter table private.${table} enable always trigger chat_files_no_truncate`);
    }
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** The company past its trial, or in it: a trial has less room. */
const subscribe = (status: "active" | "trialing") =>
  aside(
    "update public.company_subscriptions set status = $2, plan_code = 'complete' where organisation_id = $1",
    [org, status],
  );

const row = async (id: string) =>
  (await db.query("select * from private.chat_files where id = $1", [id])).rows[0] as
    (Record<string, unknown> & { storage_key: string }) | undefined;
const objects = async (key: string) =>
  (
    await db.query<{ name: string; size: number }>(
      "select replace(name, $2 || '/', '') as name, (metadata ->> 'size')::int as size from storage.objects where bucket_id = 'chat-files' and name like '%' || $1 || '%'",
      [key, org],
    )
  ).rows
    .map((o): [string, number] => [o.name.replace(key, "key"), o.size])
    // The database's own order depends on its language.
    .sort(([a], [b]) => (a < b ? -1 : 1));

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  db = await pgClient();
  admin = adminClient();
  org = randomUUID();
  otherOrg = randomUUID();
  await db.query(
    "insert into public.organisations (id, name) values ($1, 'Chat Files Ltd'), ($2, 'Other Files Ltd')",
    [org, otherOrg],
  );
  await db.query("update public.organisations set chat_mode = 'everyone' where id = any ($1)", [
    [org, otherOrg],
  ]);
  await subscribe("active");
  const names = ["owner", "hr", "line", "guard", "outsider", "stranger"] as const;
  for (const name of names) who[name] = await createTestUser(`files-${name}`, `${name} Person`);
  const member = async (
    name: (typeof names)[number],
    role: string,
    workerId?: string,
    inOrg = org,
  ) => {
    const { error } = await insertMembership(admin, {
      organisation_id: inOrg,
      user_id: who[name].id,
      role,
      ...(workerId ? { worker_id: workerId } : {}),
    } as never);
    expect(error).toBeNull();
  };
  await member("owner", "owner");
  await member("hr", "hr");
  await member("line", "line_manager");
  await member("outsider", "finance");
  await member("stranger", "owner", undefined, otherOrg);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
     values ($1, 'CF-1', 'Guard', 'Person', 'permanent', '2025-01-06') returning id::text`,
    [org],
  );
  await member("guard", "worker", rows[0]!.id);
  const made = await who.owner.client.rpc("chat_create_group", {
    p_organisation_id: org,
    p_title: "Night team",
    p_user_ids: [who.hr.id, who.guard.id],
  });
  expect(made.error).toBeNull();
  chat = made.data!;
}, 60_000);

afterAll(async () => {
  await db.query("delete from private.settings where key like 'chat_files%'");
  await db.end();
});

describe("sending a file", () => {
  it("a document: checked, sent once, and opened by the others under its own name", async () => {
    const sent = await sendFile("guard", {
      words: "Please read",
      title: "C:\\x\\Rota \u202Eé.txt",
    });
    expect(sent.file).toMatchObject({
      id: sent.key,
      kind: "document",
      name: "Rota é.txt",
      bytes: 5,
    });
    const [message] = (await page("owner")).filter((m) => m.id === sent.id);
    expect(message).toMatchObject({ body: "Please read", file: { name: "Rota é.txt" } });

    const links = await openFiles(as("owner"), { fileIds: [sent.key], small: false });
    const file = await fetch(links[sent.key]!);
    expect(await file.text()).toBe("hello");
    expect(file.headers.get("content-disposition")).toContain("attachment");
    // Its name isn't in the address, which ends up in logs: the page saves it under its name.
    expect(links[sent.key]).not.toMatch(/Rota/);

    // Sent again with the same key, it is the same message.
    const again = await sendMessageAction(
      { conversationId: chat, clientKey: sent.key, body: "Please read", withFile: true },
      as("guard"),
    );
    expect(again).toMatchObject({
      ok: true,
      data: { id: sent.id, repeated: true, file: { id: sent.key } },
    });
  });

  it("a manager's may be urgent; a worker's is refused, and still goes without", async () => {
    const marked = (key: string) =>
      db.query(
        "select 1 from private.chat_urgent where message_id = (select id from public.chat_messages where file_id = $1)",
        [key],
      );
    const sent = await sendFile("owner", { urgent: true });
    expect(sent.file).toMatchObject({ id: sent.key });
    expect((await marked(sent.key)).rowCount).toBe(1);

    const key = randomUUID();
    await expect(sendFile("guard", { key, urgent: true })).rejects.toThrow("MLAL3");
    const plain = await sendMessageAction(
      { conversationId: chat, clientKey: key, body: "", withFile: true },
      as("guard"),
    );
    expect(plain).toMatchObject({ ok: true, data: { repeated: false, file: { id: key } } });
    expect((await marked(key)).rowCount).toBe(0);
  });

  it("the upload address works once, and never reaches what people open", async () => {
    const sent = await sendFile("guard");
    const { storage_key } = (await row(sent.key))!;
    // The place it was uploaded to is empty, and still taken.
    expect(await objects(storage_key)).toEqual([
      ["in/key", 0],
      ["key", 5],
    ]);
    expect((await put(sent.url, text("evil"), "text/plain")).ok).toBe(false);
    const forced = await fetch(sent.url, {
      method: "PUT",
      body: "evil",
      headers: { "content-type": "text/plain", "x-upsert": "true" },
    });
    expect(forced.ok).toBe(false);
    const links = await openFiles(as("owner"), { fileIds: [sent.key], small: false });
    expect(await (await fetch(links[sent.key]!)).text()).toBe("hello");
  });

  it("a photo keeps its shape and small one, and loses its place", async () => {
    const exif = Buffer.concat([
      Buffer.from([0xff, 0xe1, 0, 16]),
      Buffer.from("Exif\0\0GPS 6.5N"),
      jpeg.subarray(2),
    ]);
    const sent = await sendFile("guard", {
      kind: "photo",
      ext: "jpg",
      body: new Uint8Array(Buffer.concat([jpeg.subarray(0, 2), exif])),
    });
    expect(sent.file).toMatchObject({ width: 32, height: 24, smallBytes: webp.length, name: null });
    const full = await openFiles(as("hr"), { fileIds: [sent.key], small: false });
    const small = await openFiles(as("hr"), { fileIds: [sent.key], small: true });
    expect(Buffer.from(await (await fetch(full[sent.key]!)).arrayBuffer()).includes("GPS")).toBe(
      false,
    );
    expect((await fetch(small[sent.key]!)).headers.get("content-type")).toBe("image/webp");
  });

  it("a voice note keeps its length", async () => {
    const sent = await sendFile("guard", { kind: "voice", ext: "webm", body: sound.webm });
    expect(sent.file).toMatchObject({ kind: "voice", durationMs: 300 });
    const { data } = await who.owner.client.rpc("chat_list", { p_organisation_id: org });
    expect(data?.[0]).toMatchObject({
      last_body: null,
      last_file: { kind: "voice", duration_ms: 300 },
    });
  });

  it("what isn't what it says is refused, and is gone at once", async () => {
    const fileId = randomUUID();
    const started = await begin("guard", { fileId, ext: "pdf", name: "Rota.pdf", bytes: 20 });
    if (started.state !== "started") throw new Error();
    await put(started.url, text("<script>1</script>"), "application/pdf");
    expect(await codeOf(finishFile(as("guard"), { fileId }))).toBe("file_refused");
    expect(await objects((await row(fileId))!.storage_key)).toEqual([["in/key", 0]]);
    const sent = await sendMessageAction(
      { conversationId: chat, clientKey: fileId, body: "", withFile: true },
      as("guard"),
    );
    expect(sent).toMatchObject({ ok: false, code: "MLFI6" });
    expect(await codeOf(begin("guard", { fileId, ext: "pdf", name: "Rota.pdf" }))).toBe("MLFI6");
  });

  it("nothing is sent before it is checked, nor by another person, nor in another chat", async () => {
    const fileId = randomUUID();
    const started = await begin("guard", { fileId });
    const send = (name: keyof typeof who, conversationId = chat) =>
      sendMessageAction({ conversationId, clientKey: fileId, body: "", withFile: true }, as(name));
    expect(await send("guard")).toMatchObject({ code: "MLFI6" });
    expect(await codeOf(finishFile(as("guard"), { fileId }))).toBe("file_missing");
    if (started.state !== "started") throw new Error();
    await put(started.url, text("hello"), "text/plain");
    // Its answer was lost: asked again, it is there and only needs checking.
    expect((await begin("guard", { fileId })).state).toBe("uploaded");
    expect(await codeOf(finishFile(as("owner"), { fileId }))).toBe("MLFI6");
    await finishFile(as("guard"), { fileId });
    await finishFile(as("guard"), { fileId });
    expect((await begin("guard", { fileId })).state).toBe("ready");
    expect(await send("owner")).toMatchObject({ code: "MLFI6" });
    const direct = await who.owner.client.rpc("chat_start_direct", {
      p_organisation_id: org,
      p_user_id: who.guard.id,
    });
    expect(await send("guard", direct.data!)).toMatchObject({ code: "MLFI6" });
    expect(await codeOf(begin("owner", { fileId }))).toBe("MLFI6");
    expect(await send("guard")).toMatchObject({ ok: true });
  });

  it("given up, its bytes go and it can't be sent", async () => {
    const fileId = randomUUID();
    const started = await begin("guard", { fileId });
    if (started.state !== "started") throw new Error();
    await put(started.url, text("hello"), "text/plain");
    await finishFile(as("guard"), { fileId });
    expect(await cancelFile(as("guard"), { fileId })).toEqual({ cancelled: true });
    expect(await objects((await row(fileId))!.storage_key)).toEqual([["in/key", 0]]);
    expect(
      await sendMessageAction(
        { conversationId: chat, clientKey: fileId, body: "", withFile: true },
        as("guard"),
      ),
    ).toMatchObject({ code: "MLFI6" });
  });

  it("only in a chat one is in, of kinds and names that are allowed", async () => {
    expect(await codeOf(begin("outsider"))).toBe("MLCH4");
    expect(await codeOf(begin("stranger"))).toBe("MLCH1");
    expect(await codeOf(begin("stranger", {}, as("stranger", otherOrg)))).toBe("MLCH4");
    const raw = (over: Record<string, unknown>) =>
      codeOf(
        who.guard.client.rpc("chat_file_start", {
          p_organisation_id: org,
          p_conversation_id: chat,
          p_file_id: randomUUID(),
          p_kind: "document",
          p_ext: "txt",
          p_name: "a.txt",
          p_bytes: 5,
          ...over,
        } as never),
      );
    expect(await raw({ p_ext: "html", p_name: "a.html" })).toBe("MLFI1");
    expect(await raw({ p_kind: "photo", p_ext: "svg", p_name: null })).toBe("MLFI1");
    expect(await raw({ p_name: "a.txt.exe" })).toBe("MLFI1");
    expect(await raw({ p_name: "\u202Etxt.txt" })).toBe("MLFI1");
    expect(await raw({ p_name: "../a.txt" })).toBe("MLFI1");
    expect(await raw({ p_name: null })).toBe("MLFI1");
    expect(await raw({ p_bytes: 10 * 1024 * 1024 + 1 })).toBe("MLFI2");
  });
});

describe("who opens a file", () => {
  const opens = async (name: keyof typeof who, id: string, ctx = as(name)) =>
    Object.keys(await openFiles(ctx, { fileIds: [id], small: false })).length === 1;

  it("only the people in the chat now, from the moment they joined", async () => {
    const { key } = await sendFile("guard");
    expect(await opens("owner", key)).toBe(true);
    expect(await opens("outsider", key)).toBe(false);
    expect(await opens("stranger", key, as("stranger", otherOrg))).toBe(false);
    expect(await codeOf(openFiles(as("stranger"), { fileIds: [key], small: false }))).toBe("MLCH1");

    // Someone who joins later opens what comes after, not what came before.
    const add = { p_organisation_id: org, p_conversation_id: chat, p_user_ids: [who.line.id] };
    expect((await who.owner.client.rpc("chat_add_members", add)).error).toBeNull();
    expect(await opens("line", key)).toBe(false);
    const later = await sendFile("guard");
    expect(await opens("line", later.key)).toBe(true);
    await who.owner.client.rpc("chat_remove_member", {
      p_organisation_id: org,
      p_conversation_id: chat,
      p_user_id: who.line.id,
    });
    expect(await opens("line", later.key)).toBe(false);
  });

  it("in a group the app made (14.3), only while they belong there, before any job has run", async () => {
    const { rows } = await db.query<{ id: string }>(
      "insert into public.departments (organisation_id, name) values ($1, 'Night') returning id::text",
      [org],
    );
    const move = (id: string | null) =>
      db.query("update public.workers set department_id = $2 where organisation_id = $1", [
        org,
        id,
      ]);
    // Whoever they report to is in the group with them.
    await db.query(
      `update public.workers set line_manager_membership_id =
         (select id from public.memberships where organisation_id = $1 and user_id = $2)
       where organisation_id = $1`,
      [org, who.hr.id],
    );
    await move(rows[0]!.id);
    const on = await who.owner.client.rpc("set_company_chat_groups", {
      p_organisation_id: org,
      p_groups: { department: "everyone" },
    });
    expect(on.error).toBeNull();
    await db.query("select private.chat_sync_groups($1)", [org]);
    const group = await db.query<{ id: string }>(
      "select id::text from public.chat_conversations where organisation_id = $1 and kind = 'department'",
      [org],
    );
    const before = chat;
    chat = group.rows[0]!.id;
    try {
      const { key } = await sendFile("hr");
      expect(await opens("guard", key)).toBe(true);
      await move(null);
      expect(await opens("guard", key)).toBe(false);
      expect(await codeOf(begin("guard"))).toBe("MLCH4");
    } finally {
      chat = before;
    }
  });

  it("nobody signed in reads the table or the bucket", async () => {
    const { key } = await sendFile("guard");
    const { storage_key } = (await row(key))!;
    for (const name of ["owner", "guard", "stranger"] as const) {
      const files = who[name].client.storage.from(CHAT_FILES_BUCKET);
      expect((await files.list(org)).data ?? []).toEqual([]);
      expect((await files.download(`${org}/${storage_key}`)).data).toBeNull();
      expect((await files.createSignedUrl(`${org}/${storage_key}`, 60)).data).toBeNull();
      expect(
        (await files.upload(`${org}/mine`, "x", { contentType: "text/plain" })).error,
      ).not.toBeNull();
      expect((await files.createSignedUploadUrl(`${org}/mine`)).data).toBeNull();
      expect((await files.remove([`${org}/${storage_key}`])).data ?? []).toEqual([]);
    }
    const { rows } = await db.query(
      `select has_table_privilege(r, 'private.chat_files', 'select, insert, update, delete, truncate') as any, r
       from unnest(array['anon', 'authenticated', 'service_role']) r`,
    );
    expect(rows.map((r) => r.any)).toEqual([false, false, false]);
    const { rows: policies } = await db.query(
      "select policyname from pg_policies where schemaname = 'storage' and (coalesce(qual, '') || coalesce(with_check, '')) like '%chat-files%'",
    );
    expect(policies).toEqual([]);
  });

  it("only the server's key says a file is checked, dropped or swept", async () => {
    const id = randomUUID();
    const args = { p_actor: who.guard.id, p_organisation_id: org, p_file_id: id };
    expect(await codeOf(who.guard.client.rpc("chat_file_ready", { ...args, p_bytes: 1 }))).toBe(
      "42501",
    );
    expect(await codeOf(who.guard.client.rpc("chat_file_dropped", args))).toBe("42501");
    expect(await codeOf(who.owner.client.rpc("chat_files_to_sweep"))).toBe("42501");
    expect(
      await codeOf(
        who.owner.client.rpc("chat_files_swept", { p_file_ids: [id], p_what: "delete" }),
      ),
    ).toBe("42501");
  });

  it("a removed message closes its file to everyone at once, its bytes kept 7 days", async () => {
    const sent = await sendFile("guard", { words: "Oops", title: "Secret.txt" });
    const removed = await who.guard.client.rpc("chat_remove_message", {
      p_organisation_id: org,
      p_message_id: sent.id,
    });
    expect(removed.data).toBe(true);
    for (const name of ["owner", "guard"] as const) expect(await opens(name, sent.key)).toBe(false);
    expect((await page("owner")).find((m) => m.id === sent.id)).toMatchObject({
      body: null,
      file: null,
    });
    const kept = (await row(sent.key))!;
    expect(kept.file_name).toBeNull();
    expect(await objects(kept.storage_key)).toContainEqual(["key", 5]);
    // The name goes with the words, where nobody signed in reads it.
    const history = await db.query(
      "select body, file_name from private.chat_message_history where message_id = $1",
      [sent.id],
    );
    expect(history.rows).toEqual([{ body: "Oops", file_name: "Secret.txt" }]);
    // The audit log says that a message was removed, and nothing of the file.
    const audit = await db.query(
      "select count(*)::int as n from public.audit_log where organisation_id = $1 and to_jsonb(audit_log)::text ~ 'Secret|chat_files'",
      [org],
    );
    expect(audit.rows[0]).toEqual({ n: 0 });
  });

  it("a file with no words can be removed too, and a caption can be changed", async () => {
    const bare = await sendFile("guard");
    expect(
      (
        await who.guard.client.rpc("chat_remove_message", {
          p_organisation_id: org,
          p_message_id: bare.id,
        })
      ).data,
    ).toBe(true);
    const said = await sendFile("guard", { words: "On" });
    const edit = await who.guard.client.rpc("chat_edit_message", {
      p_organisation_id: org,
      p_message_id: said.id,
      p_body: "One",
    });
    expect(edit.data).toBe(true);
    expect((await page("owner")).find((m) => m.id === said.id)).toMatchObject({
      body: "One",
      file: { id: said.key },
    });
  });
});

describe("the company's own switches", () => {
  const start = () => codeOf(begin("guard"));
  const open = async (key: string) =>
    codeOf(openFiles(as("guard"), { fileIds: [key], small: false }));

  it("off, managers only, held, paused, Services and read-only", async () => {
    const { key } = await sendFile("guard");
    const mode = (m: string) =>
      db.query("update public.organisations set chat_mode = $2 where id = $1", [org, m]);
    const plan = (sql: string) =>
      aside(`update public.company_subscriptions set ${sql} where organisation_id = $1`, [org]);
    try {
      for (const m of ["off", "managers"]) {
        await mode(m);
        expect([await start(), await open(key)], m).toEqual(["MLCH1", "MLCH1"]);
      }
      await mode("everyone");
      await plan("status = 'trialing', chosen_plan_code = 'services', chosen_cycle = 'monthly'");
      expect([await start(), await open(key)]).toEqual(["MLCH2", "MLCH2"]);
      await plan("chosen_plan_code = null, chosen_cycle = null");
      await plan("status = 'read_only'");
      expect([await start(), await open(key)]).toEqual(["MLSU1", "none"]);
      await plan("status = 'trialing'");
    } finally {
      await mode("everyone");
      await plan("chosen_plan_code = null, chosen_cycle = null, status = 'trialing'");
      await subscribe("active");
    }
    expect([await start(), await open(key)]).toEqual(["none", "none"]);
  });

  it("never through a Lira card", async () => {
    await db.query("begin");
    try {
      const claims = await liveClaims(db, { sub: who.owner.id, role: "authenticated" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query(`select set_config('request.headers', '{"x-metalira-lira-card":"1"}', true)`);
      await db.query("set local role authenticated");
      for (const [sql, params] of [
        [
          "select public.chat_file_start($1, $2, gen_random_uuid(), 'document', 'txt', 5, 'a.txt')",
          [org, chat],
        ],
        ["select * from public.chat_files_open($1, array[gen_random_uuid()])", [org]],
      ] as const) {
        await db.query("savepoint one");
        expect(await codeOf(db.query(sql, [...params]))).toBe("MLCH0");
        await db.query("rollback to savepoint one");
      }
    } finally {
      await db.query("rollback");
    }
  });
});

describe("limits", () => {
  /** Rows as if sent today, without their bytes. */
  const seed = (count: number, bytes: number, user = who.guard.id) =>
    aside(
      `insert into private.chat_files (id, organisation_id, conversation_id, uploader_user_id, kind, file_ext, declared_bytes, size_bytes, ready_at, width, height)
       select gen_random_uuid(), $1, $2, $3, 'photo', 'jpg', $5::int, $5::int, now(), 1, 1 from generate_series(1, $4::int)`,
      [org, chat, user, count, bytes],
    );
  const unseed = () =>
    aside("delete from private.chat_files where organisation_id = $1 and sent_at is null", [org]);
  const limits = (...mb: [number, number, number, number]) =>
    db.query("select private.set_chat_file_limits($1, $2, $3, $4)", mb);
  const MB = 1024 * 1024;

  it("a person's day, by count and by size", async () => {
    try {
      await seed(100, 10);
      expect(await codeOf(begin("guard"))).toBe("MLFI3");
      expect(await codeOf(begin("owner"))).toBe("none");
      await unseed();
      await seed(5, 10 * 1024 * 1024);
      expect(await codeOf(begin("guard"))).toBe("MLFI3");
    } finally {
      await unseed();
    }
  });

  it("10 on their way at a time", async () => {
    try {
      for (let i = 0; i < 10; i += 1) await begin("guard");
      expect(await codeOf(begin("guard"))).toBe("MLFI8");
    } finally {
      await unseed();
    }
  });

  it("the company's day", async () => {
    try {
      await seed(1000, 1, who.hr.id);
      expect(await codeOf(begin("guard"))).toBe("MLFI9");
    } finally {
      await unseed();
    }
  });

  /** Begun and never uploaded, by nobody in particular. */
  const going = (count: number, orgId = org) =>
    aside(
      `insert into private.chat_files (id, organisation_id, conversation_id, uploader_user_id, kind, file_ext, declared_bytes)
       select gen_random_uuid(), $1, $2, gen_random_uuid(), 'photo', 'jpg', 1 from generate_series(1, $3::int)`,
      [orgId, chat, count],
    );
  const clear = async () => {
    await db.query("delete from private.settings where key like 'chat_files%'");
    await aside("delete from private.chat_files where organisation_id = $1", [otherOrg]);
    await unseed();
  };

  it("the company's space: 25 MB in its trial, 100 MB after", async () => {
    try {
      await subscribe("trialing");
      expect(await fileSpace(as("owner"))).toMatchObject({ mostBytes: 25 * MB });
      expect(await codeOf(fileSpace(as("guard")))).toBe("42501");
      await seed(3, 8 * MB, who.hr.id);
      expect((await fileSpace(as("owner"))).keptBytes).toBeGreaterThan(24 * MB);
      expect(await codeOf(begin("guard", { bytes: 2 * MB }))).toBe("MLFI4");
      await subscribe("active");
      expect(await fileSpace(as("owner"))).toMatchObject({ mostBytes: 100 * MB });
      expect(await codeOf(begin("guard", { bytes: 2 * MB }))).toBe("none");
      await limits(300, 20, 750, 5);
      expect(await codeOf(begin("guard"))).toBe("MLFI4");
      expect(await codeOf(limits(10, 20, 30, 5))).toBe("22023");
      expect(await codeOf(limits(300, 20, 750, 25))).toBe("22023");
    } finally {
      await subscribe("active");
      await clear();
    }
  });

  it("all customers' space and every file of the app: one on its way counts as 10 MB, whatever it said", async () => {
    try {
      await clear();
      const kept = Number((await db.query("select private.chat_file_bytes(null) as n")).rows[0]!.n);
      const room = Math.ceil(kept / MB) + 30;
      await limits(room, 20, 750, 20);
      // Another company has two on their way, each "1 byte": 20 MB of the 30.
      await going(2, otherOrg);
      expect(await codeOf(begin("guard", { bytes: 1 }))).toBe("none");
      expect(await codeOf(begin("guard", { bytes: 1 }))).toBe("MLFI5");
      await clear();
      const all = Number((await db.query("select private.all_file_bytes() as n")).rows[0]!.n);
      await limits(20, 20, Math.ceil(all / MB) + 25, 20);
      expect(await codeOf(begin("guard"))).toBe("none");
      expect(await codeOf(begin("guard"))).toBe("MLFI5");
      // Messages still go.
      const words = await sendMessageAction(
        { conversationId: chat, clientKey: randomUUID(), body: "Still here" },
        as("guard"),
      );
      expect(words.ok).toBe(true);
    } finally {
      await clear();
    }
  });

  it("20 on their way in a company, 40 everywhere, whoever began them", async () => {
    try {
      await clear();
      await db.query("select private.set_chat_file_limits(2000, 100, 9000, 25)");
      await going(20);
      expect(await codeOf(begin("guard"))).toBe("MLFIA");
      await clear();
      await db.query("select private.set_chat_file_limits(2000, 100, 9000, 25)");
      await going(40, otherOrg);
      expect(await codeOf(begin("guard"))).toBe("MLFIA");
    } finally {
      await clear();
    }
  });

  it("5 on their way in a trial, and touching one doesn't keep its place", async () => {
    try {
      await clear();
      await subscribe("trialing");
      const first = randomUUID();
      await begin("guard", { fileId: first });
      await going(4);
      expect(await codeOf(begin("hr"))).toBe("MLFIA");
      await aside(
        "update private.chat_files set begun_at = now() - interval '4 hours' where id = $1",
        [first],
      );
      await begin("guard", { fileId: first });
      await runChatFileSweep();
      expect((await row(first))!.expired_at).not.toBeNull();
      expect(await codeOf(begin("hr"))).toBe("none");
      // Begun again it needs a place like any other.
      expect(await codeOf(begin("guard", { fileId: first }))).toBe("MLFIA");
    } finally {
      await subscribe("active");
      await clear();
    }
  });

  it("more than its sender said is refused, and gone", async () => {
    const fileId = randomUUID();
    const started = await begin("guard", { fileId, bytes: 5 });
    if (started.state !== "started") throw new Error();
    await put(started.url, text("hello, and more"), "text/plain");
    expect(await codeOf(finishFile(as("guard"), { fileId }))).toBe("file_refused");
    expect(await objects((await row(fileId))!.storage_key)).toEqual([["in/key", 0]]);
  });

  it("counts what is really there, not only what was said", async () => {
    const fileId = randomUUID();
    const started = await begin("guard", { fileId, bytes: 1 });
    if (started.state !== "started") throw new Error();
    const before = (await fileSpace(as("owner"))).keptBytes;
    await put(started.url, new Uint8Array(200_000).fill(65), "text/plain");
    expect((await fileSpace(as("owner"))).keptBytes - before).toBe(199_999);
    await cancelFile(as("guard"), { fileId });
    expect((await fileSpace(as("owner"))).keptBytes).toBe(before - 1);
  });

  it("Storage itself refuses more than 10 MB, and any other type", async () => {
    const started = await begin("guard");
    if (started.state !== "started") throw new Error();
    expect((await put(started.url, new Uint8Array(10 * 1024 * 1024 + 1), "text/plain")).ok).toBe(
      false,
    );
    for (const mime of [
      "text/html",
      "image/svg+xml",
      "application/zip",
      "application/octet-stream",
    ]) {
      expect((await put(started.url, text("x"), mime)).ok, mime).toBe(false);
    }
    const { rows } = await db.query(
      "select public, file_size_limit::int as most, allowed_mime_types as types from storage.buckets where id = 'chat-files'",
    );
    expect(rows[0]).toEqual({
      public: false,
      most: 10 * 1024 * 1024,
      types: expect.arrayContaining(
        Object.values(CHAT_FILE_TYPES).flatMap((t) => Object.values(t)),
      ),
    });
  });

  it("the app and the database name the same types", async () => {
    for (const [kind, types] of Object.entries(CHAT_FILE_TYPES)) {
      for (const [ext, mime] of Object.entries(types)) {
        const { rows } = await db.query("select private.chat_file_mime($1, $2) as mime", [
          kind,
          ext,
        ]);
        expect(rows[0]).toEqual({ mime });
      }
    }
  });
});

describe("kept as it was, then cleared up", () => {
  it("nothing about a file changes twice, and a sent one is never deleted", async () => {
    const { key } = await sendFile("guard");
    for (const sql of [
      "update private.chat_files set size_bytes = 1 where id = $1",
      "update private.chat_files set sent_at = null where id = $1",
      "update private.chat_files set file_name = 'b.txt' where id = $1",
      "update private.chat_files set uploader_user_id = gen_random_uuid() where id = $1",
      "delete from private.chat_files where id = $1",
    ]) {
      expect(await codeOf(db.query(sql, [key])), sql).toBe("MLFI7");
    }
  });

  it("the daily job forgets what was never sent, deletes after 7 days, and leaves the rest", async () => {
    const live = await sendFile("hr");
    const gone = await sendFile("hr");
    const fresh = await sendFile("hr");
    for (const m of [gone, fresh]) {
      await who.hr.client.rpc("chat_remove_message", {
        p_organisation_id: org,
        p_message_id: m.id,
      });
    }
    const unsent = randomUUID();
    const started = await begin("hr", { fileId: unsent });
    if (started.state !== "started") throw new Error();
    await put(started.url, text("hello"), "text/plain");
    const keys = new Map<string, string>();
    for (const id of [live.key, gone.key, fresh.key, unsent])
      keys.set(id, (await row(id))!.storage_key);
    const of = (id: string) => objects(keys.get(id)!);

    await aside(
      "update private.chat_files set removed_at = now() - interval '8 days' where id = $1",
      [gone.key],
    );
    await aside(
      "update private.chat_files set touched_at = now() - interval '26 hours', begun_at = now() - interval '26 hours' where id = any ($1)",
      [[unsent, live.key]],
    );
    await runChatFileSweep();

    expect(await of(live.key)).toEqual([["key", 5]]);
    expect(await of(gone.key)).toEqual([["in/key", 0]]);
    expect((await row(gone.key))!.file_deleted_at).not.toBeNull();
    expect(await of(fresh.key)).toEqual([
      ["in/key", 0],
      ["key", 5],
    ]);
    expect(await of(unsent)).toEqual([]);
    expect(await row(unsent)).toBeUndefined();
    const links = await openFiles(as("owner"), { fileIds: [live.key], small: false });
    expect((await fetch(links[live.key]!)).ok).toBe(true);
  });

  it("3 hours after it was begun, touched since or not, its room is given back; begun again it still goes", async () => {
    const fileId = randomUUID();
    const started = await begin("hr", { fileId });
    if (started.state !== "started") throw new Error();
    await put(started.url, text("hello"), "text/plain");
    await finishFile(as("hr"), { fileId });
    const before = (await fileSpace(as("owner"))).keptBytes;
    const key = (await row(fileId))!.storage_key;
    await aside(
      "update private.chat_files set begun_at = now() - interval '4 hours' where id = $1",
      [fileId],
    );
    await runChatFileSweep();
    expect(await objects(key)).toEqual([]);
    expect(before - (await fileSpace(as("owner"))).keptBytes).toBe(5);
    // Let go, it can't be sent as it was.
    const send = () =>
      sendMessageAction(
        { conversationId: chat, clientKey: fileId, body: "", withFile: true },
        as("hr"),
      );
    expect(await send()).toMatchObject({ code: "MLFI6" });
    expect(await codeOf(finishFile(as("hr"), { fileId }))).toBe("MLFI6");
    // A phone that was away sends it from its own copy, and it counts once.
    const again = await begin("hr", { fileId });
    if (again.state !== "started") throw new Error(again.state);
    expect((await put(again.url, text("hello"), "text/plain")).ok).toBe(true);
    await finishFile(as("hr"), { fileId });
    expect(await send()).toMatchObject({ ok: true });
  });

  it("what is put there after it was let go counts, and goes too; the small photo's name stays until it is gone", async () => {
    const fileId = randomUUID();
    const started = await begin("hr", { fileId });
    if (started.state !== "started") throw new Error();
    const key = (await row(fileId))!.storage_key;
    const age = (column: string, hours: number) =>
      aside(
        `update private.chat_files set ${column} = now() - make_interval(hours => $2) where id = $1`,
        [fileId, hours],
      );
    await age("begun_at", 4);
    await runChatFileSweep();
    const before = (await fileSpace(as("owner"))).keptBytes;
    expect((await put(started.url, text("late"), "text/plain")).ok).toBe(true);
    expect((await fileSpace(as("owner"))).keptBytes - before).toBe(4);
    await age("expired_at", 3);
    await age("touched_at", 4);
    await runChatFileSweep();
    expect(await objects(key)).toEqual([]);

    // A small photo that couldn't be deleted: its name is still known, and the next hour finds it.
    const small = randomUUID();
    await admin.storage
      .from(CHAT_FILES_BUCKET)
      .upload(`${org}/${key}-${small}`, webp, { contentType: "image/webp" });
    await aside("update private.chat_files set small_key = $2 where id = $1", [fileId, small]);
    expect(await codeOf(begin("hr", { fileId }))).toBe("MLFIA");
    await runChatFileSweep();
    expect(await objects(key)).toEqual([]);
    expect((await begin("hr", { fileId })).state).toBe("started");
  });

  it("given up a moment after a message took it: it keeps its bytes", async () => {
    const { key } = await sendFile("hr");
    const own = await db.query("select storage_key from private.chat_files where id = $1", [key]);
    const dropped = await dropFile({
      organisationId: org,
      userId: who.hr.id,
      fileId: key,
      kind: "document",
      ext: "txt",
      key: own.rows[0]!.storage_key,
      smallKey: null,
    });
    expect(dropped).toBe(false);
    const links = await openFiles(as("owner"), { fileIds: [key], small: false });
    expect(await (await fetch(links[key]!)).text()).toBe("hello");
  });

  it("two tries at once keep one small photo, the first's", async () => {
    const fileId = randomUUID();
    const started = await begin("hr", {
      fileId,
      kind: "photo",
      ext: "jpg",
      name: undefined,
      bytes: jpeg.length,
    });
    if (started.state !== "started") throw new Error();
    await put(started.url, jpeg, "image/jpeg");
    const small = Buffer.from(webp).toString("base64");
    await Promise.all([
      finishFile(as("hr"), { fileId, small }),
      finishFile(as("hr"), { fileId, small }),
    ]);
    const kept = (await row(fileId))!;
    expect(await objects(kept.storage_key)).toEqual([
      ["in/key", 0],
      ["key", expect.any(Number)],
      [`key-${kept.small_key as string}`, webp.length],
    ]);
  });

  it("the admin portal's counts", async () => {
    const { rows } = await db.query<{ h: Record<string, number> }>(
      "select private.chat_files_health() as h",
    );
    expect(rows[0]!.h).toMatchObject({
      most_bytes: 300 * 1024 * 1024,
      all_stop_bytes: 750 * 1024 * 1024,
    });
    expect(rows[0]!.h.files).toBeGreaterThan(0);
    expect(rows[0]!.h.all_bytes).toBeGreaterThan(0);
    const { error } = await who.owner.client.rpc("platform_admin_chat_files");
    expect(error?.code).toMatch(/^MLPA/);
  });

  it("a company export leaves them out", async () => {
    const { rows } = await db.query(
      "select 'chat-files' = any (private.data_export_buckets()) as inside",
    );
    expect(rows[0]).toEqual({ inside: false });
    const tables = await db.query(
      "select count(*)::int as n from private.data_export_tables() t where t.table_name ~ 'chat'",
    );
    expect(tables.rows[0]).toEqual({ n: 0 });
  });

  it("deleting the company deletes them, its Storage folder too", async () => {
    const { rows } = await db.query(
      "select (select count(*)::int from private.company_tables() t where t.schema_name = 'private' and t.table_name = 'chat_files') as listed",
    );
    expect(rows[0]).toEqual({ listed: 1 });
    await db.query("begin");
    try {
      await db.query(
        "insert into private.company_deletion_runs (xact, company_id) values (pg_current_xact_id(), $1)",
        [org],
      );
      await db.query("select set_config('metalira.deleting_org', $1, true)", [org]);
      for (const table of [
        "private.chat_message_history",
        "private.chat_urgent",
        "public.chat_messages",
        "private.chat_files",
      ]) {
        await db.query(`delete from ${table} where organisation_id = $1`, [org]);
      }
      const left = await db.query(
        "select count(*)::int as n from private.chat_files where organisation_id = $1",
        [org],
      );
      expect(left.rows[0]).toEqual({ n: 0 });
    } finally {
      await db.query("rollback");
    }
  });
});

describe("a file in a report, and after 12 months (slice 14.6)", () => {
  /** Setup as the table owner, with the guards that always run aside too. */
  async function dated(...steps: [string, unknown[]][]) {
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      const { rows } = await db.query<{ t: string; g: string }>(
        `select tgrelid::regclass::text as t, quote_ident(tgname) as g from pg_trigger
         where tgenabled = 'A' and tgrelid = any ($1::regclass[])`,
        [["private.chat_files", "public.chat_messages", "private.chat_reports"]],
      );
      for (const { t, g } of rows) await db.query(`alter table ${t} disable trigger ${g}`);
      for (const [sql, params] of steps) await db.query(sql, params);
      for (const { t, g } of rows) await db.query(`alter table ${t} enable always trigger ${g}`);
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
  }
  // The tests above sent as many as one person may in a minute.
  beforeEach(() =>
    dated([
      "update public.chat_messages set created_at = created_at - interval '2 minutes' where organisation_id = $1",
      [org],
    ]),
  );
  const report = async (name: keyof typeof who, messageId: string, around = false) => {
    const { data, error } = await who[name].client.rpc("chat_report", {
      p_organisation_id: org,
      p_message_id: messageId,
      p_reason: "sexual",
      p_around: around,
    });
    if (error) throw new Error(error.code);
    return data;
  };
  const act = async (
    name: keyof typeof who,
    id: string,
    action: string,
    note?: string,
    messageId?: string,
  ) => {
    const { error } = await who[name].client.rpc("chat_report_act", {
      p_organisation_id: org,
      p_report_id: id,
      p_action: action,
      p_note: note,
      p_message_id: messageId,
    });
    expect(error).toBeNull();
  };
  const opened = async (name: keyof typeof who, reportId: string, fileId: string) =>
    (await openReportFiles(as(name), { reportId, fileIds: [fileId], small: false }))[fileId];

  it("is kept and opened as long as the report, whatever happens to the message", async () => {
    const other = await sendFile("guard", { title: "Other.txt" });
    const sent = await sendFile("guard", { title: "Rude.txt", body: text("rude") });
    const id = await report("hr", sent.id);
    const seen = await openReport(as("owner"), { reportId: id });
    expect(seen.messages).toMatchObject([
      { body: null, file: { id: sent.key, name: "Rude.txt", kind: "document" }, fileGone: false },
    ]);
    expect(await (await fetch((await opened("owner", id, sent.key))!)).text()).toBe("rude");
    // Only what is in it, and only for those who read reports.
    expect(await opened("owner", id, other.key)).toBeUndefined();
    for (const name of ["guard", "line", "stranger"] as const) {
      await expect(opened(name, id, sent.key)).rejects.toThrow();
    }

    await act("owner", id, "remove", undefined, sent.id);
    expect((await page("guard")).find((m) => m.id === sent.id)).toMatchObject({
      body: null,
      file: null,
      extras: { by_company: true },
    });
    expect(await openFiles(as("hr"), { fileIds: [sent.key], small: false })).toEqual({});
    await dated([
      "update private.chat_files set removed_at = removed_at - interval '8 days' where id = $1",
      [sent.key],
    ]);
    await runChatFileSweep();
    expect((await row(sent.key))!.file_deleted_at).toBeNull();
    expect(await opened("owner", id, sent.key)).toBeTruthy();

    // A year after it is closed the report goes, and the file with it.
    await act("owner", id, "close", "Spoke to him");
    await dated([
      "update private.chat_reports set created_at = created_at - interval '13 months', closed_at = closed_at - interval '13 months' where id = $1",
      [id],
    ]);
    await db.query("call private.chat_tidy()");
    await runChatFileSweep();
    expect((await row(sent.key))!.file_deleted_at).not.toBeNull();
    expect(await objects((await row(sent.key))!.storage_key)).not.toContainEqual(["key", 4]);
  });

  it("one its sender removed is still in a report for 7 days, then only that it was there", async () => {
    const [soon, late] = [
      await sendFile("guard", { title: "Soon.txt" }),
      await sendFile("guard", { title: "Late.txt" }),
    ];
    for (const { id } of [soon, late]) {
      const { error } = await who.guard.client.rpc("chat_remove_message", {
        p_organisation_id: org,
        p_message_id: id,
      });
      expect(error).toBeNull();
    }
    await dated([
      "update private.chat_files set removed_at = removed_at - interval '8 days' where id = $1",
      [late.key],
    ]);
    // Removed by the one who wrote it: it doesn't say the company did.
    expect((await page("guard")).find((m) => m.id === soon.id)!.extras).toBeNull();
    const first = await report("hr", soon.id);
    expect((await openReport(as("owner"), { reportId: first })).messages).toMatchObject([
      { file: { name: "Soon.txt" }, fileGone: false },
    ]);
    expect(await opened("owner", first, soon.key)).toBeTruthy();
    const second = await report("hr", late.id);
    expect((await openReport(as("owner"), { reportId: second })).messages).toMatchObject([
      { fileGone: true },
    ]);
    expect(await opened("owner", second, late.key)).toBeUndefined();
  });

  it("goes with its message after 12 months, and one in a report stays", async () => {
    const [gone, held] = [await sendFile("guard"), await sendFile("guard")];
    const id = await report("hr", held.id);
    const keys = [gone.key, held.key];
    await dated(
      [
        "update public.chat_messages set created_at = created_at - interval '13 months' where file_id = any ($1)",
        [keys],
      ],
      [
        "update private.chat_files set created_at = created_at - interval '13 months', touched_at = touched_at - interval '13 months', begun_at = begun_at - interval '13 months' where id = any ($1)",
        [keys],
      ],
    );
    await db.query("call private.chat_tidy()");
    expect((await page("hr")).some((m) => m.id === gone.id || m.id === held.id)).toBe(false);
    await runChatFileSweep();
    expect(await objects((await row(gone.key))!.storage_key)).toEqual([]);
    expect(await opened("owner", id, held.key)).toBeTruthy();
    // The next night its record goes too; the reported one's stays.
    await db.query("call private.chat_tidy()");
    expect(await row(gone.key)).toBeUndefined();
    expect(await row(held.key)).toMatchObject({ file_deleted_at: null });
  });

  it("my messages: a file by its name", async () => {
    const mine = await sendFile("guard", { title: "Mine.txt", words: "Here it is" });
    const { data } = await who.guard.client.rpc("chat_my_messages", { p_organisation_id: org });
    expect(data!.find((m) => m.id === mine.id)).toMatchObject({
      body: "Here it is",
      file: "Mine.txt",
    });
  });
});
