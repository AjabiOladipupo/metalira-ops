/**
 * Lira stage 1, slice L1.1 (docs/LIRA_STAGE_1.md): the company switch and the usage ledger.
 * Only an owner switches Lira, audited; nobody updates the column directly; questions begin only
 * for a manager of a company with Lira on, within the caps; a question finishes once, on the
 * asker's own row; managers read their own rows and owner and admin the company's.
 */
import { createHash } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let a: TenantUser;
let b: TenantUser;
const members: Record<string, TestUser> = {};

function setLira(client: Client, orgId: string, enabled: boolean) {
  return client.rpc("set_company_lira", { p_organisation_id: orgId, p_enabled: enabled });
}

/** The app server's finish token for a question (kept server-side; only its hash is stored). */
const TOKEN = "server-held-finish-token";
const hash = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

function begin(client: Client, orgId: string, token = TOKEN) {
  return client.rpc("lira_begin_question", {
    p_organisation_id: orgId,
    p_model: "test/model",
    p_finish_hash: hash(token),
  });
}

async function sql(text: string, params: unknown[] = []) {
  const db = await pgClient();
  try {
    return await db.query(text, params);
  } finally {
    await db.end();
  }
}

beforeAll(async () => {
  admin = adminClient();
  a = await createTenantUser("lira-a", "Lira A");
  b = await createTenantUser("lira-b", "Lira B");
  const rows = [];
  for (const role of ["admin", "hr", "finance", "line_manager", "worker"] as const) {
    members[role] = await createTestUser(`lira-${role}`);
    rows.push({ organisation_id: a.orgId, user_id: members[role]!.id, role });
  }
  const { error } = await admin.from("memberships").insert(rows as never);
  if (error) throw new Error(error.message);
});

afterAll(async () => {
  await sql("delete from public.lira_usage where organisation_id = any($1::uuid[])", [
    [a.orgId, b.orgId],
  ]);
});

describe("set_company_lira", () => {
  it("is off by default", async () => {
    const { data } = await admin.from("organisations").select("lira_enabled").eq("id", a.orgId);
    expect(data).toEqual([{ lira_enabled: false }]);
  });

  it("refuses every role but owner, and another company's owner", async () => {
    for (const role of ["admin", "hr", "finance", "line_manager", "worker"]) {
      const { error } = await setLira(members[role]!.client, a.orgId, true);
      expect(error?.code, role).toBe("42501");
    }
    expect((await setLira(b.client, a.orgId, true)).error?.code).toBe("42501");
  });

  it("lets the owner switch it, audited once per change", async () => {
    const on = await setLira(a.client, a.orgId, true);
    expect(on.error).toBeNull();
    expect(on.data).toMatchObject({ lira_enabled: true, changed: true });
    const again = await setLira(a.client, a.orgId, true);
    expect(again.data).toMatchObject({ changed: false });
    const { rows } = await sql(
      "select before, after from public.audit_log where organisation_id = $1 and action = 'company.lira_changed'",
      [a.orgId],
    );
    expect(rows).toEqual([{ before: { lira_enabled: false }, after: { lira_enabled: true } }]);
  });

  it("can't be updated directly, by the owner either", async () => {
    const { error } = await a.client
      .from("organisations")
      .update({ lira_enabled: false })
      .eq("id", a.orgId);
    expect(error?.code).toBe("42501");
  });
});

describe("lira_begin_question and lira_finish_question", () => {
  it("refuses a company with Lira off, a worker and an outsider", async () => {
    expect((await begin(b.client, b.orgId)).error?.code).toBe("MLLI1");
    expect((await begin(members.worker!.client, a.orgId)).error?.code).toBe("42501");
    expect((await begin(b.client, a.orgId)).error?.code).toBe("42501");
  });

  it("begins for a manager, finishes once on their own row, and audits both", async () => {
    const started = await begin(members.finance!.client, a.orgId);
    expect(started.error).toBeNull();
    const id = started.data!;

    // Another manager can't finish it.
    const stolen = await members.hr!.client.rpc("lira_finish_question", {
      p_usage_id: id,
      p_finish_token: TOKEN,
      p_status: "answered",
      p_input_tokens: 1,
      p_output_tokens: 1,
      p_tool_calls: 0,
    });
    expect(stolen.error?.code).toBe("MLLI5");

    // Its own asker can't overwrite the counts without the server's token (review M2).
    const forged = await members.finance!.client.rpc("lira_finish_question", {
      p_usage_id: id,
      p_finish_token: "guessed",
      p_status: "answered",
      p_input_tokens: 0,
      p_output_tokens: 0,
      p_tool_calls: 0,
    });
    expect(forged.error?.code).toBe("MLLI5");

    const finish = () =>
      members.finance!.client.rpc("lira_finish_question", {
        p_usage_id: id,
        p_finish_token: TOKEN,
        p_status: "answered",
        p_input_tokens: 1200,
        p_output_tokens: 80,
        p_tool_calls: 2,
      });
    expect((await finish()).error).toBeNull();
    expect((await finish()).error?.code).toBe("MLLI5");

    const { rows } = await sql(
      "select status, input_tokens, output_tokens, tool_calls from public.lira_usage where id = $1",
      [id],
    );
    expect(rows).toEqual([
      { status: "answered", input_tokens: 1200, output_tokens: 80, tool_calls: 2 },
    ]);
    const audit = await sql(
      "select action from public.audit_log where entity_id = $1 order by at, action",
      [id],
    );
    expect(audit.rows.map((r) => r.action).sort()).toEqual([
      "lira_usage.insert",
      "lira_usage.update",
    ]);
  });

  it("refuses bad counts and outcomes", async () => {
    const { data: id } = await begin(members.finance!.client, a.orgId);
    for (const args of [
      { p_status: "pending", p_input_tokens: 1, p_output_tokens: 1, p_tool_calls: 0 },
      { p_status: "answered", p_input_tokens: -1, p_output_tokens: 1, p_tool_calls: 0 },
      { p_status: "answered", p_input_tokens: 1, p_output_tokens: 1, p_tool_calls: 51 },
    ]) {
      const { error } = await members.finance!.client.rpc("lira_finish_question", {
        p_usage_id: id!,
        p_finish_token: TOKEN,
        ...args,
      });
      expect(error?.code, JSON.stringify(args)).toBe("22023");
    }
  });

  it("refuses a bad model name or finish hash", async () => {
    const badModel = await members.finance!.client.rpc("lira_begin_question", {
      p_organisation_id: a.orgId,
      p_model: "x'; drop table",
      p_finish_hash: hash(TOKEN),
    });
    expect(badModel.error?.code).toBe("22023");
    const badHash = await members.finance!.client.rpc("lira_begin_question", {
      p_organisation_id: a.orgId,
      p_model: "test/model",
      p_finish_hash: "not-a-hash",
    });
    expect(badHash.error?.code).toBe("22023");
  });

  it("can't be written directly", async () => {
    const insert = await members
      .finance!.client.from("lira_usage")
      .insert({ organisation_id: a.orgId, user_id: members.finance!.id });
    expect(insert.error?.code).toBe("42501");
    const { data: rows } = await members
      .finance!.client.from("lira_usage")
      .update({ input_tokens: 0 })
      .eq("organisation_id", a.orgId)
      .select("id");
    expect(rows ?? []).toEqual([]);
  });

  it("shows a manager their own rows, and owner and admin the company's", async () => {
    await begin(members.hr!.client, a.orgId);
    const own = await members.hr!.client.from("lira_usage").select("user_id");
    expect(new Set(own.data?.map((r) => r.user_id))).toEqual(new Set([members.hr!.id]));
    for (const client of [a.client, members.admin!.client]) {
      const all = await client.from("lira_usage").select("user_id");
      const users = new Set(all.data?.map((r) => r.user_id));
      expect(users.has(members.hr!.id) && users.has(members.finance!.id)).toBe(true);
    }
    const outsider = await b.client.from("lira_usage").select("id").eq("organisation_id", a.orgId);
    expect(outsider.data).toEqual([]);
  });

  it("stops a user at 20 questions an hour", async () => {
    const user = members.line_manager!;
    await sql(
      "insert into public.lira_usage (organisation_id, user_id, status) select $1, $2, 'answered' from generate_series(1, 20)",
      [a.orgId, user.id],
    );
    expect((await begin(user.client, a.orgId)).error?.code).toBe("MLLI2");
  });

  it("stops a user at 60 questions a day", async () => {
    const user = members.hr!;
    await sql(
      "insert into public.lira_usage (organisation_id, user_id, status, created_at) select $1, $2, 'answered', now() - interval '3 hours' from generate_series(1, 60)",
      [a.orgId, user.id],
    );
    expect((await begin(user.client, a.orgId)).error?.code).toBe("MLLI3");
  });

  it("stops a company at 300 questions a day", async () => {
    await sql(
      "insert into public.lira_usage (organisation_id, user_id, status, created_at) select $1, $2, 'answered', now() - interval '2 hours' from generate_series(1, 300)",
      [a.orgId, members.admin!.id],
    );
    expect((await begin(members.finance!.client, a.orgId)).error?.code).toBe("MLLI4");
  });
});
