/**
 * Slice 6.2, purchase requests, against the real database (docs/PHASE_12_WAVE_6.md "6.2"):
 * - off until an owner or admin switches Buying on; only an owner picks the first approver;
 * - the first approver, then an owner; the owner's own goes to the first approver alone; a sole
 *   owner who is also first approver is recorded and marked "no second approver"; nobody else
 *   approves their own;
 * - a change to an approved request starts again; a no needs a reason; history is kept;
 * - others see only their own; another company sees nothing; no amounts for admins in the log.
 */
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const needed = addDays(lagosToday(), 14);
let admin: Client;
let owner: TenantUser;
let solo: TenantUser;
let other: TenantUser;
const staff = {} as Record<
  "lineManager" | "other" | "finance" | "ops" | "admin" | "hr" | "owner2",
  TestUser
>;

async function member(org: string, role: string) {
  const user = await createTestUser(`pr-${role}`);
  const { error } = await insertMembership(admin, {
    organisation_id: org,
    user_id: user.id,
    role: role as never,
  });
  expect(error).toBeNull();
  return user;
}

type Who = { client: Client };

function save(who: Who, org: string, fields: Partial<Record<string, unknown>> = {}) {
  return who.client.rpc("save_purchase_request", {
    p_organisation_id: org,
    p_title: "20 pairs of boots",
    p_reason: "For the new guards",
    p_amount_kobo: "30000000" as never,
    p_needed_by: needed,
    ...fields,
  } as never);
}

async function raise(who: Who, org = owner.orgId, fields: Partial<Record<string, unknown>> = {}) {
  const { data, error } = await save(who, org, fields);
  expect(error).toBeNull();
  return data as { id: string; status: string; no_second_approver: boolean };
}

function decide(
  who: Who,
  id: string,
  approve = true,
  version = 1,
  reason?: string,
  org = owner.orgId,
) {
  return who.client.rpc("decide_purchase_request", {
    p_organisation_id: org,
    p_request_id: id,
    p_version: version,
    p_approve: approve,
    p_reason: reason,
  });
}

async function list(who: Who, org = owner.orgId, filter = "all") {
  const { data, error } = await who.client.rpc("purchase_list", {
    p_organisation_id: org,
    p_filter: filter,
    p_limit: 200,
  });
  expect(error).toBeNull();
  return data as {
    id: string;
    status: string;
    turn: string | null;
    history: { step: string; no_second_approver: boolean }[];
  }[];
}

const pick = (who: Who, org: string, userId: string) =>
  who.client.rpc("set_purchase_first_approver", { p_organisation_id: org, p_user_id: userId });

const switchOn = (who: Who, org: string) =>
  who.client.rpc("set_buying", { p_organisation_id: org, p_enabled: true });

beforeAll(async () => {
  admin = adminClient();
  owner = await createTenantUser("pr-owner", "Buying Ltd");
  solo = await createTenantUser("pr-solo", "Solo Buying Ltd");
  other = await createTenantUser("pr-other", "Another Ltd");
  staff.lineManager = await member(owner.orgId, "line_manager");
  staff.other = await member(owner.orgId, "line_manager");
  staff.finance = await member(owner.orgId, "finance");
  staff.ops = await member(owner.orgId, "ops_manager");
  staff.admin = await member(owner.orgId, "admin");
  staff.hr = await member(owner.orgId, "hr");
});

describe("the switch and the first approver", () => {
  it("is off until an owner or admin switches it on", async () => {
    expect((await save(staff.lineManager, owner.orgId)).error?.code).toBe("MLBY2");
    for (const who of [staff.finance, staff.ops, other]) {
      expect((await switchOn(who, owner.orgId)).error?.code).toBe("42501");
    }
    expect((await switchOn(staff.admin, owner.orgId)).error).toBeNull();
    expect((await switchOn(solo, solo.orgId)).error).toBeNull();
    const direct = await staff.admin.client
      .from("organisations")
      .update({ purchase_first_approver_id: staff.admin.id } as never)
      .eq("id", owner.orgId);
    expect(direct.error).not.toBeNull();
  });

  it("lets only an owner pick, and only an allowed person", async () => {
    expect((await save(staff.lineManager, owner.orgId)).error?.code).toBe("MLBY6");
    expect((await pick(staff.admin, owner.orgId, staff.admin.id)).error?.code).toBe("42501");
    for (const id of [staff.hr.id, staff.lineManager.id, other.id]) {
      expect((await pick(owner, owner.orgId, id)).error?.code).toBe("MLBY6");
    }
    expect((await pick(owner, owner.orgId, staff.finance.id)).error).toBeNull();
  });
});

describe("approval", () => {
  it("goes to the first approver, then the owner", async () => {
    const r = await raise(staff.lineManager);
    expect(r.status).toBe("waiting");
    expect((await decide(staff.lineManager, r.id)).error?.code).toBe("MLBY4");
    expect((await decide(owner, r.id)).error?.code).toBe("MLBY5");
    expect((await decide(staff.ops, r.id)).error?.code).toBe("MLBY5");
    expect((await decide(staff.other, r.id)).error?.code).toBe("MLBY1");
    const count = (who: Who) =>
      who.client.rpc("purchases_to_decide", { p_organisation_id: owner.orgId });
    expect((await count(staff.finance)).data).toBe(1);
    expect((await count(owner)).data).toBe(0);
    expect(await list(staff.finance, owner.orgId, "to_decide")).toMatchObject([
      { id: r.id, turn: "first" },
    ]);
    expect((await decide(staff.finance, r.id)).data).toMatchObject({ status: "waiting" });
    expect((await decide(staff.finance, r.id)).error?.code).toBe("MLBY5");
    expect((await decide(owner, r.id)).data).toMatchObject({ status: "approved" });
    expect((await decide(owner, r.id)).error?.code).toBe("MLBY5");
  });

  it("starts again when an approved request changes, and keeps the history", async () => {
    const r = await raise(staff.lineManager);
    await decide(staff.finance, r.id);
    await decide(owner, r.id);
    const change = { p_request_id: r.id, p_version: 1, p_amount_kobo: "40000000" };
    expect((await save(staff.other, owner.orgId, change)).error?.code).toBe("MLBY1");
    expect(
      (await save(staff.lineManager, owner.orgId, { p_request_id: r.id, p_version: 1 })).error
        ?.code,
    ).toBe("MLBY3");
    expect((await raise(staff.lineManager, owner.orgId, change)).status).toBe("waiting");
    expect((await decide(staff.finance, r.id, true, 1)).error?.code).toBe("MLBY5");
    expect((await decide(owner, r.id, true, 2)).error?.code).toBe("MLBY5");
    expect((await decide(staff.finance, r.id, true, 2)).error).toBeNull();
    const [row] = (await list(owner)).filter((x) => x.id === r.id);
    expect(row?.history).toHaveLength(3);
  });

  it("needs a reason for a no, and lets the requester take one back", async () => {
    const r = await raise(staff.lineManager);
    expect((await decide(staff.finance, r.id, false)).error?.code).toBe("MLBY3");
    expect((await decide(staff.finance, r.id, false, 1, "Too dear")).data).toMatchObject({
      status: "rejected",
    });
    const second = await raise(staff.lineManager);
    const take = (who: Who) =>
      who.client.rpc("withdraw_purchase_request", {
        p_organisation_id: owner.orgId,
        p_request_id: second.id,
      });
    expect((await take(owner)).error?.code).toBe("MLBY1");
    expect((await take(staff.lineManager)).error).toBeNull();
    expect((await decide(staff.finance, second.id)).error?.code).toBe("MLBY5");
  });

  it("sends the owner's own to the first approver alone", async () => {
    const r = await raise(owner);
    expect(r.status).toBe("waiting");
    expect((await decide(owner, r.id)).error?.code).toBe("MLBY4");
    expect((await decide(staff.finance, r.id)).data).toMatchObject({ status: "approved" });
  });

  it("goes straight to the owner when the first approver asks", async () => {
    const r = await raise(staff.finance);
    expect((await decide(staff.finance, r.id)).error?.code).toBe("MLBY4");
    expect((await decide(owner, r.id)).data).toMatchObject({ status: "approved", step: "final" });
  });

  it("moves waiting requests to a new first approver", async () => {
    const r = await raise(staff.lineManager);
    expect((await pick(owner, owner.orgId, staff.ops.id)).error).toBeNull();
    expect((await decide(staff.finance, r.id)).error?.code).toBe("MLBY5");
    expect((await decide(staff.ops, r.id)).error).toBeNull();
    await pick(owner, owner.orgId, staff.finance.id);
  });

  it("marks a sole owner who is also the first approver", async () => {
    expect((await pick(solo, solo.orgId, solo.id)).error).toBeNull();
    const own = await raise(solo, solo.orgId);
    expect(own).toMatchObject({ status: "approved", no_second_approver: true });
    const [row] = await list(solo, solo.orgId);
    expect(row?.history).toMatchObject([{ step: "final", no_second_approver: true }]);
  });

  it("asks another owner when an owner is their own first approver", async () => {
    staff.owner2 = await createTestUser("pr-owner2");
    const added = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff.owner2.id,
      role: "owner",
    });
    expect(added.error).toBeNull();
    await pick(owner, owner.orgId, owner.id);
    const r = await raise(owner);
    expect(r.status).toBe("waiting");
    expect((await decide(owner, r.id)).error?.code).toBe("MLBY4");
    expect((await decide(staff.owner2, r.id)).data).toMatchObject({ status: "approved" });
    // And a manager's request then needs both owners.
    const m = await raise(staff.lineManager);
    expect((await decide(owner, m.id)).data).toMatchObject({ status: "waiting" });
    expect((await decide(owner, m.id)).error?.code).toBe("MLBY5");
    expect((await decide(staff.owner2, m.id)).data).toMatchObject({ status: "approved" });
    await pick(owner, owner.orgId, staff.finance.id);
  });
});

describe("people who change role, and Buying off", () => {
  const approved = async (id: string) => {
    const db = await pgClient();
    try {
      const { rows } = await db.query<{ ok: boolean }>(
        "select private.purchase_request_is_approved($1, $2) as ok",
        [owner.orgId, id],
      );
      return rows[0]!.ok;
    } finally {
      await db.end();
    }
  };
  const setRole = async (userId: string, role: string) => {
    const { error } = await admin
      .from("memberships")
      .update({ role: role as never })
      .eq("organisation_id", owner.orgId)
      .eq("user_id", userId);
    expect(error).toBeNull();
  };
  const remove = async (userId: string) => {
    const { error } = await admin
      .from("memberships")
      .delete()
      .eq("organisation_id", owner.orgId)
      .eq("user_id", userId);
    expect(error).toBeNull();
  };

  it("gives no turn once the requester has left, and nothing while off", async () => {
    const leaver = await member(owner.orgId, "line_manager");
    const done = await raise({ client: leaver.client });
    await decide(staff.finance, done.id);
    await decide(owner, done.id);
    expect(await approved(done.id)).toBe(true);
    const r = await raise({ client: leaver.client });
    await switchOn(owner, owner.orgId);
    const off = await owner.client.rpc("set_buying", {
      p_organisation_id: owner.orgId,
      p_enabled: false,
    });
    expect(off.error).toBeNull();
    expect(await list(staff.finance, owner.orgId, "to_decide")).toEqual([]);
    await switchOn(owner, owner.orgId);
    await remove(leaver.id);
    expect((await decide(staff.finance, r.id)).error?.code).toBe("MLBY5");
    expect(await approved(done.id)).toBe(false);
  });

  it("lets an owner only turn down a request whose requester has left", async () => {
    const leaver = await member(owner.orgId, "line_manager");
    const r = await raise({ client: leaver.client });
    await remove(leaver.id);
    expect((await list(staff.finance)).find((x) => x.id === r.id)?.turn).toBeNull();
    expect((await list(owner, owner.orgId, "to_decide")).find((x) => x.id === r.id)?.turn).toBe(
      "reject_only",
    );
    expect((await decide(owner, r.id)).error?.code).toBe("MLBY5");
    expect((await decide(owner, r.id, false)).error?.code).toBe("MLBY3");
    expect((await decide(owner, r.id, false, 1, "They have left")).error).toBeNull();
    expect((await list(owner)).find((x) => x.id === r.id)?.status).toBe("rejected");
  });

  it("treats a former owner's request as ordinary", async () => {
    const former = await member(owner.orgId, "owner");
    const done = await raise({ client: former.client });
    await decide(staff.finance, done.id);
    expect(await approved(done.id)).toBe(true);
    const r = await raise({ client: former.client });
    // An owner is changed only by owners; the database owner stands in for that here.
    const db = await pgClient();
    await db.query(
      "update public.memberships set role = 'line_manager' where organisation_id = $1 and user_id = $2",
      [owner.orgId, former.id],
    );
    await db.end();
    expect(await approved(done.id)).toBe(false);
    expect((await decide(staff.finance, r.id)).data).toMatchObject({ status: "waiting" });
    expect((await decide(owner, r.id)).data).toMatchObject({ status: "approved" });
  });

  it("forgets a first approver whose role no longer qualifies", async () => {
    const chosen = await member(owner.orgId, "finance");
    const current = async () =>
      (
        await admin
          .from("organisations")
          .select("purchase_first_approver_id" as "id")
          .eq("id", owner.orgId)
          .single()
      ).data;
    for (const change of [() => setRole(chosen.id, "line_manager"), () => remove(chosen.id)]) {
      await setRole(chosen.id, "finance");
      expect((await pick(owner, owner.orgId, chosen.id)).error).toBeNull();
      await change();
      expect(await current()).toEqual({ purchase_first_approver_id: null });
    }
    await pick(owner, owner.orgId, staff.finance.id);
  });
});

describe("who sees what", () => {
  it("shows a manager their own only, and another company nothing", async () => {
    const mine = await raise(staff.other);
    expect((await list(staff.other)).map((r) => r.id)).toEqual([mine.id]);
    expect((await staff.other.client.from("purchase_requests").select("id")).data).toEqual([
      { id: mine.id },
    ]);
    for (const who of [staff.hr, staff.admin]) {
      expect(await list(who)).toEqual([]);
      expect((await who.client.from("purchase_request_versions").select("id")).data).toEqual([]);
    }
    expect((await list(staff.ops)).length).toBeGreaterThan(1);
    expect(
      (await other.client.from("purchase_requests").select("id").eq("organisation_id", owner.orgId))
        .data,
    ).toEqual([]);
    expect((await save(other, owner.orgId)).error?.code).toBe("42501");
  });

  it("keeps requests out of an admin's change log", async () => {
    const theirs = await staff.admin.client
      .from("audit_log")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .like("entity", "purchase%");
    expect(theirs.data).toEqual([]);
    const owners = await owner.client
      .from("audit_log")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .like("entity", "purchase%");
    expect((owners.data ?? []).length).toBeGreaterThan(0);
  });

  it("is closed to a direct write", async () => {
    const r = await owner.client.from("purchase_requests").insert({
      organisation_id: owner.orgId,
      requested_by: randomUUID(),
      status: "approved",
    } as never);
    expect(r.error).not.toBeNull();
  });

  it("takes only one's own checked quote", async () => {
    const start = await staff.lineManager.client.rpc("start_purchase_quote", {
      p_organisation_id: owner.orgId,
      p_file_ext: "pdf",
    });
    expect(start.error).toBeNull();
    const { id } = start.data as { id: string };
    // Not confirmed yet.
    expect((await save(staff.lineManager, owner.orgId, { p_quote_id: id })).error?.code).toBe(
      "MLBY3",
    );
    const confirm = await staff.lineManager.client.rpc("confirm_purchase_quote", {
      p_actor: staff.lineManager.id,
      p_organisation_id: owner.orgId,
      p_quote_id: id,
      p_size_bytes: 10,
      p_sha256: "a".repeat(64),
    });
    expect(confirm.error?.code).toBe("42501");
  });
});
