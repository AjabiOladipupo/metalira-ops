/**
 * Slice 13.1 (docs/PHASE_13.md "13.1"): the answer Home and Payroll give to "can this team take a
 * payroll run to release?" (`payrollTeam`, src/lib/setup/readiness.ts) equals what the database's
 * own functions allow. For each team, every member is tried in every seat: prepare (create, save,
 * acknowledge, submit), approve, make and download the bank file, release. Nothing is assumed
 * from the checker: the truth is whether any real run reached "released", and every refusal on the
 * way must be one of the payroll rules' own codes, never an accident of the test.
 *
 * The checker's facts are read by each member under their own row-level security, so a role can't
 * see a different answer on Home from another's.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";

import { payrollTeam, type PayrollTeam } from "@/lib/setup/readiness";
import { loadPayrollMembers } from "@/server/setup/readiness";

import { addPayrollWorker, resultsFor, saveResults, seedPayrollRun, SHA } from "./helpers/payroll";
import { verifyRelief } from "./helpers/reliefs";
import {
  approveRun,
  download,
  giveBankDetails,
  makeBatch,
  release,
  seedSubmittedRun,
} from "./helpers/payout";
import {
  adminClient,
  anonClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Seat =
  | "owner"
  | "super admin"
  | "hr"
  | "finance"
  | "unconfirmed finance"
  | "finance hiding payroll"
  | "hr and finance role"
  | "finance paid by the run";

const TEAMS: {
  name: string;
  extra: Seat[];
  expected: PayrollTeam;
  /** The owner declares the worker's rent relief and the added person verifies it. */
  relief?: true;
}[] = [
  {
    name: "one owner",
    extra: [],
    expected: {
      ready: false,
      gap: "add_person",
      preparerMakesFile: false,
      approverKeepsOffTax: false,
    },
  },
  {
    name: "owner and HR",
    extra: ["hr"],
    expected: {
      ready: false,
      gap: "add_person",
      preparerMakesFile: false,
      approverKeepsOffTax: false,
    },
  },
  {
    name: "two owners",
    extra: ["owner"],
    expected: { ready: true, gap: null, preparerMakesFile: true, approverKeepsOffTax: true },
  },
  {
    name: "owner and Finance",
    extra: ["finance"],
    expected: { ready: true, gap: null, preparerMakesFile: true, approverKeepsOffTax: false },
  },
  {
    name: "owner, HR and Finance",
    extra: ["hr", "finance"],
    expected: { ready: true, gap: null, preparerMakesFile: false, approverKeepsOffTax: false },
  },
  {
    name: "owner and unconfirmed Finance",
    extra: ["unconfirmed finance"],
    expected: {
      ready: false,
      gap: "confirm_finance",
      preparerMakesFile: false,
      approverKeepsOffTax: false,
    },
  },
  // Beyond the plan's list: the two cases a simpler rule would get wrong.
  {
    name: "owner, HR and unconfirmed Finance",
    extra: ["hr", "unconfirmed finance"],
    expected: { ready: true, gap: null, preparerMakesFile: false, approverKeepsOffTax: true },
  },
  {
    name: "owner and a Finance role that hides Payroll",
    extra: ["finance hiding payroll"],
    expected: {
      ready: false,
      gap: "show_payroll",
      preparerMakesFile: false,
      approverKeepsOffTax: false,
    },
  },
  {
    name: "owner and super admin",
    extra: ["super admin"],
    expected: { ready: true, gap: null, preparerMakesFile: true, approverKeepsOffTax: true },
  },
  {
    name: "owner and a custom role holding HR and Finance",
    extra: ["hr and finance role"],
    expected: { ready: true, gap: null, preparerMakesFile: true, approverKeepsOffTax: true },
  },
  {
    name: "owner and a Finance person whose own pay is in the run",
    extra: ["finance paid by the run"],
    expected: { ready: true, gap: null, preparerMakesFile: true, approverKeepsOffTax: false },
  },
  // Before a run is saved nobody can know who touched its workers' tax records: the team can, and
  // the screens say who must keep off them (`approverKeepsOffTax`). Once saved, the run itself is
  // asked (`payroll_run_finishable`), and the answer is no.
  {
    name: "two owners, a relief declared by one and verified by the other",
    extra: ["owner"],
    expected: { ready: true, gap: null, preparerMakesFile: true, approverKeepsOffTax: true },
    relief: true,
  },
];

/** The payroll rules' own refusals: wrong role or area, not confirmed, or already in another seat. */
const RULE_CODES = new Set([
  "MLPOA", // their own pay is in the run: refused once, then ticked, as on the screen
  "42501",
  "MLAR1",
  "MLAR2",
  "MLCR6",
  "MLPRE",
  "MLBF8",
  "MLBFA",
]);

let admin: Client;
let db: pg.Client;

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

let counter = 0;

const finishable = (client: Client, orgId: string, runId: string) =>
  client.rpc("payroll_run_finishable", { p_organisation_id: orgId, p_run_id: runId });

async function join(owner: TenantUser, seat: Seat): Promise<TestUser> {
  const user = await createTestUser(`pteam-${++counter}`);
  const packs =
    seat === "super admin" ? "super_admin" : seat === "owner" || seat === "hr" ? seat : "finance";
  if (seat === "finance hiding payroll" || seat === "hr and finance role") {
    const hides = seat === "finance hiding payroll";
    const role = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: `Accounts ${counter}`,
      p_packs: hides ? ["finance"] : ["hr", "finance"],
      p_areas: hides ? ["invoices", "collections"] : ["people", "payroll", "settings"],
    });
    expect(role.error).toBeNull();
    const invite = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: user.email,
      p_role: "custom",
      p_custom_role_id: role.data!,
    });
    expect(invite.error).toBeNull();
    const joined = await user.client.rpc("accept_membership_invite", { p_token: invite.data! });
    expect(joined.error).toBeNull();
    return user;
  }
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role: packs,
  });
  expect(error).toBeNull();
  if (seat === "unconfirmed finance") {
    // As when a super admin gave the access and no owner has confirmed it.
    await db.query(
      `update public.memberships
       set payroll_approver_confirmed_at = null, payroll_approver_confirmed_by = null
       where organisation_id = $1 and user_id = $2`,
      [owner.orgId, user.id],
    );
  }
  return user;
}

/** Links a manager's login to the employee record a run pays (slice MC.1). */
async function linkToWorker(owner: TenantUser, manager: TestUser, workerId: string) {
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  await db.query("update public.workers set email = $1 where id = $2", [manager.email, workerId]);
  // A record added in the last 7 days can't be linked (MLMCB): age its insert row.
  await db.query(
    `update public.audit_log set at = now() - interval '8 days'
     where entity = 'workers' and entity_id = $1 and action = 'workers.insert'`,
    [workerId],
  );
  await db.query("commit");
  const started = await owner.client.rpc("start_manager_clock_link", {
    p_organisation_id: owner.orgId,
    p_worker_id: workerId,
  });
  expect(started.error).toBeNull();
  const accepted = await manager.client.rpc("accept_manager_clock_link", {
    p_link_id: (started.data as { link_id: string }).link_id,
  });
  expect(accepted.error).toBeNull();
}

interface Outcome {
  /** `payroll_run_finishable` for each submitted run, by who prepared it. */
  finishable: { preparer: string; answer: string | null }[];
  /** Seats that took a run all the way: preparer, approver, file maker, releaser. */
  released: { preparer: string; approver: string; maker: string; releaser: string }[];
  refusals: { step: string; code: string | undefined; message: string }[];
}

/** Drives real runs with every member in every seat; a fresh pay period for each try. */
async function drive(
  owner: TenantUser,
  people: { name: string; user: TestUser }[],
  options: { paid?: TestUser; relief?: TestUser } = {},
) {
  const out: Outcome = { finishable: [], released: [], refusals: [] };
  const { orgId } = owner;
  const worker = await addPayrollWorker(admin, orgId);
  await giveBankDetails(admin, orgId, worker.workerId);
  if (options.paid) await linkToWorker(owner, options.paid, worker.workerId);
  if (options.relief) {
    await verifyRelief(
      admin,
      { client: owner.client, userId: owner.id },
      { client: options.relief.client, userId: options.relief.id },
      orgId,
      worker.workerId,
      "rent",
      50_000_000n,
    );
  }
  const refuse = (step: string, error: { code?: string; message: string }) => {
    out.refusals.push({ step, code: error.code, message: error.message });
    return null;
  };

  let month = 0;
  /** A run prepared and submitted by `by`, or null when the rules refuse them. */
  const prepare = async ({
    name,
    user: by,
  }: {
    name: string;
    user: TestUser;
  }): Promise<string | null> => {
    const m = ++month; // 20 January 2026 onwards, one period a try
    const pad = (n: number) => String(n).padStart(2, "0");
    const period = { start: `2026-${pad(m)}-20`, end: `2026-${pad(m + 1)}-19` };
    const created = await by.client.rpc("create_payroll_run", {
      p_organisation_id: orgId,
      p_period_start: period.start,
    });
    if (created.error) {
      month -= 1;
      return refuse("prepare", created.error);
    }
    const runId = created.data!;
    const doc = resultsFor({ ...worker, adjustmentId: null }, { period });
    const saved = await saveResults(admin, owner, runId, doc, by.id);
    expect(saved.error).toBeNull();
    const { data: anomalies } = await admin
      .from("payroll_anomalies")
      .select("id")
      .eq("run_id", runId);
    const ack = await by.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: orgId,
      p_run_id: runId,
      p_anomaly_ids: (anomalies ?? []).map((a) => a.id),
    });
    expect(ack.error).toBeNull();
    const draft = await finishable(by.client, orgId, runId);
    expect(draft.error).toBeNull();
    const submitted = await by.client.rpc("submit_payroll_run", {
      p_organisation_id: orgId,
      p_run_id: runId,
    });
    if (submitted.error) return refuse("submit", submitted.error);
    const after = await finishable(by.client, orgId, runId);
    expect(after.error).toBeNull();
    // Submitting adds nobody new here, so the draft's answer stood.
    expect(after.data).toBe(draft.data);
    out.finishable.push({ preparer: name, answer: after.data });
    return runId;
  };

  const approve = async (by: TestUser, runId: string): Promise<true | null> => {
    const clock = await admin.rpc("payroll_clock");
    expect(clock.error).toBeNull();
    const check = await admin.rpc("record_payroll_approval_check", {
      p_organisation_id: orgId,
      p_run_id: runId,
      p_actor: by.id,
      p_inputs_sha256: SHA,
      p_read_started_at: clock.data!,
    });
    if (check.error) return refuse("approval check", check.error);
    const args = { p_organisation_id: orgId, p_run_id: runId };
    let approved = await by.client.rpc("approve_payroll_run", args);
    if (approved.error?.code === "MLPOA") {
      refuse("approve", approved.error);
      approved = await by.client.rpc("approve_payroll_run_own_pay", args);
    }
    return approved.error ? refuse("approve", approved.error) : true;
  };

  for (const preparer of people) {
    let runId = await prepare(preparer);
    if (!runId) continue;
    for (const approver of people) {
      runId ??= await prepare(preparer);
      if (!(await approve(approver.user, runId!))) continue;
      for (const maker of people) {
        if (!runId) {
          runId = await prepare(preparer);
          expect(await approve(approver.user, runId!)).toBe(true);
        }
        const file = await makeBatch(admin, maker.user.client, orgId, runId!);
        if (file.error) {
          refuse("bank file", file.error);
          continue;
        }
        const got = await download(maker.user.client, orgId, file.batchId);
        expect(got.error).toBeNull();
        for (const releaser of people) {
          let done = await release(releaser.user.client, orgId, runId!, file.batchId);
          if (done.error?.code === "MLPOA") {
            refuse("release", done.error);
            done = await releaser.user.client.rpc("release_payroll_run_own_pay", {
              p_organisation_id: orgId,
              p_run_id: runId!,
              p_batch_id: file.batchId,
              p_file_sha256: "c".repeat(64),
            });
          }
          if (done.error) {
            refuse("release", done.error);
            continue;
          }
          out.released.push({
            preparer: preparer.name,
            approver: approver.name,
            maker: maker.name,
            releaser: releaser.name,
          });
          break;
        }
        runId = null; // this run is spent: the next file maker needs a new one
      }
      runId = null;
    }
  }
  return out;
}

describe("the payroll team check equals the release functions", () => {
  it.each(TEAMS)("$name", { timeout: 180_000 }, async ({ extra, expected, relief }) => {
    const owner = await createTenantUser(`pteam-owner-${++counter}`, `Team Co ${counter}`);
    const people: { name: string; user: TestUser }[] = [{ name: "owner", user: owner }];
    for (const seat of extra) people.push({ name: `added ${seat}`, user: await join(owner, seat) });

    // The screens' answer, as each member's own session reads it.
    for (const { name, user } of people) {
      const seen = payrollTeam(await loadPayrollMembers(user.client, owner.orgId));
      expect(seen, `as ${name} reads it`).toEqual(expected);
    }

    const paid = extra.indexOf("finance paid by the run");
    const {
      finishable: answers,
      released,
      refusals,
    } = await drive(owner, people, {
      paid: paid < 0 ? undefined : people[paid + 1]!.user,
      relief: relief ? people[1]!.user : undefined,
    });
    expect(released.length > 0, JSON.stringify({ released, refusals })).toBe(
      expected.ready && !relief,
    );
    // The saved run's own answer is what then happened to that person's runs.
    for (const { preparer, answer } of answers) {
      expect(answer === "yes", `${preparer}'s run: ${answer}`).toBe(
        released.some((r) => r.preparer === preparer),
      );
    }
    if (relief) {
      expect(answers.length).toBeGreaterThan(0);
      expect(answers.every((a) => a.answer === "no_approver")).toBe(true);
      expect(refusals.map((r) => r.code)).toContain("MLPRE");
    }
    if (paid >= 0) expect(refusals.map((r) => r.code)).toContain("MLPOA");
    for (const r of refusals) expect(RULE_CODES, `${r.step}: ${r.message}`).toContain(r.code);

    // What the screen then tells them to do is true of every run that got through.
    if (expected.preparerMakesFile) {
      expect(released.every((r) => r.maker === r.preparer)).toBe(true);
    } else if (expected.ready) {
      expect(released.some((r) => r.maker !== r.preparer)).toBe(true);
    }
    // The two-person rule itself: nobody who prepared a run or made its file released it.
    for (const r of released) {
      expect(r.approver).not.toBe(r.preparer);
      expect([r.preparer, r.maker]).not.toContain(r.releaser);
    }
  });
});

describe("payroll_run_finishable", () => {
  let owner: TenantUser;
  let second: TestUser;
  let runId: string;

  beforeAll(async () => {
    owner = await createTenantUser("pfin-owner", "Finishable Co");
    second = await join(owner, "owner");
    runId = (await seedSubmittedRun(admin, owner)).runId;
  });

  it("is only for the company's own payroll readers whose role shows Payroll", async () => {
    const hr = await join(owner, "hr");
    const finance = await join(owner, "finance");
    for (const reader of [owner, second, hr, finance]) {
      const seen = await finishable(reader.client, owner.orgId, runId);
      expect(seen.error).toBeNull();
      expect(seen.data).toBe("yes");
    }
    const lineManager = await createTestUser("pfin-lm");
    await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: lineManager.id,
      role: "line_manager",
    });
    const hiding = await join(owner, "finance hiding payroll");
    const other = await createTenantUser("pfin-other", "Finishable Elsewhere");
    for (const [who, client, code] of [
      ["a line manager", lineManager.client, "42501"],
      ["Finance hiding Payroll", hiding.client, "MLAR1"],
      ["another company's owner", other.client, "42501"],
      ["the signed-out key", anonClient(), "42501"],
      ["the secret key", admin, "42501"],
    ] as const) {
      const refused = await finishable(client, owner.orgId, runId);
      expect(refused.data, who).toBeNull();
      expect(["42501", code], `${who}: ${refused.error?.message}`).toContain(refused.error?.code);
    }
    // A run of another company, asked for through one's own.
    const crossed = await finishable(other.client, other.orgId, runId);
    expect(crossed.error?.code).toBe("42501");
  });

  it("says when the only releaser made the file, and nothing once the run is released", async () => {
    const boss = await createTenantUser("pfin-boss", "Finishable File Co");
    const approver = await join(boss, "owner");
    const seeded = await seedSubmittedRun(admin, boss);
    await approveRun(admin, boss.orgId, seeded.runId, approver);
    const answer = async () => (await finishable(boss.client, boss.orgId, seeded.runId)).data;
    expect(await answer()).toBe("yes");
    const file = await makeBatch(admin, approver.client, boss.orgId, seeded.runId);
    expect(file.error).toBeNull();
    expect(await answer()).toBe("no_releaser");
    const again = await makeBatch(admin, boss.client, boss.orgId, seeded.runId, {
      voidReason: "Made by someone else",
      notUploaded: true,
    });
    expect(again.error).toBeNull();
    expect(await answer()).toBe("yes");
    expect((await download(boss.client, boss.orgId, again.batchId)).error).toBeNull();
    const done = await release(approver.client, boss.orgId, seeded.runId, again.batchId);
    expect(done.error).toBeNull();
    expect(await answer()).toBeNull();
  });
});

describe("payroll_run_finishable has nothing to say (re-review L3)", () => {
  it("about a discarded draft", async () => {
    const owner = await createTenantUser("pfin-discard", "Finishable Discard Co");
    await join(owner, "owner");
    const { runId } = await seedPayrollRun(admin, owner);
    expect((await finishable(owner.client, owner.orgId, runId)).data).toBe("yes");
    const discarded = await owner.client.rpc("discard_regular_run", {
      p_organisation_id: owner.orgId,
      p_run_id: runId,
      p_reason: "Prepared for the wrong period",
    });
    expect(discarded.error).toBeNull();
    const after = await finishable(owner.client, owner.orgId, runId);
    expect(after.error).toBeNull();
    expect(after.data).toBeNull();
  });

  it("about a reversal waiting for approval", async () => {
    const owner = await createTenantUser("pfin-reverse", "Finishable Reversal Co");
    const approver = await join(owner, "owner");
    const { runId } = await seedSubmittedRun(admin, owner);
    await approveRun(admin, owner.orgId, runId, approver);
    const reversed = await owner.client.rpc("reverse_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: runId,
      p_reason: "Wrong rates",
    });
    expect(reversed.error).toBeNull();
    const { data: reversal } = await admin
      .from("payroll_runs")
      .select("id, status")
      .eq("organisation_id", owner.orgId)
      .eq("kind", "reversal")
      .single();
    expect(reversal!.status).toBe("review");
    const after = await finishable(owner.client, owner.orgId, reversal!.id);
    expect(after.error).toBeNull();
    expect(after.data).toBeNull();
  });
});

describe("a company with more members than one read returns (review M4)", () => {
  it("still finds the Finance person who joined after 1,100 workers", async () => {
    const owner = await createTenantUser("pcrowd-owner", "Crowd Co");
    await db.query(
      `with people as (
         insert into auth.users (id, email)
         select g.id, 'crowd-' || g.id || '@example.test'
         from (select gen_random_uuid() as id from generate_series(1, 1100)) g
         returning id
       ), records as (
         insert into public.workers
           (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
         select $1, 'CR-' || row_number() over (), 'Crowd', 'Worker', 'permanent', '2025-01-06'
         from people
         returning id
       )
       insert into public.memberships (organisation_id, user_id, role, worker_id)
       select $1, p.id, 'worker', r.id
       from (select id, row_number() over () as n from people) p
       join (select id, row_number() over () as n from records) r using (n)`,
      [owner.orgId],
    );
    const finance = await join(owner, "finance");
    const members = await loadPayrollMembers(owner.client, owner.orgId);
    expect(members.map((m) => m.userId).sort()).toEqual([owner.id, finance.id].sort());
    expect(payrollTeam(members).ready).toBe(true);
  }, 120_000);
});
