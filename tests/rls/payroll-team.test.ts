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

import { addPayrollWorker, resultsFor, saveResults, SHA } from "./helpers/payroll";
import { download, giveBankDetails, makeBatch, release } from "./helpers/payout";
import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Seat = "owner" | "hr" | "finance" | "unconfirmed finance" | "finance hiding payroll";

const TEAMS: { name: string; extra: Seat[]; expected: PayrollTeam }[] = [
  {
    name: "one owner",
    extra: [],
    expected: { ready: false, gap: "add_person", preparerMakesFile: false },
  },
  {
    name: "owner and HR",
    extra: ["hr"],
    expected: { ready: false, gap: "add_person", preparerMakesFile: false },
  },
  {
    name: "two owners",
    extra: ["owner"],
    expected: { ready: true, gap: null, preparerMakesFile: true },
  },
  {
    name: "owner and Finance",
    extra: ["finance"],
    expected: { ready: true, gap: null, preparerMakesFile: true },
  },
  {
    name: "owner, HR and Finance",
    extra: ["hr", "finance"],
    expected: { ready: true, gap: null, preparerMakesFile: false },
  },
  {
    name: "owner and unconfirmed Finance",
    extra: ["unconfirmed finance"],
    expected: { ready: false, gap: "confirm_finance", preparerMakesFile: false },
  },
  // Beyond the plan's list: the two cases a simpler rule would get wrong.
  {
    name: "owner, HR and unconfirmed Finance",
    extra: ["hr", "unconfirmed finance"],
    expected: { ready: true, gap: null, preparerMakesFile: false },
  },
  {
    name: "owner and a Finance role that hides Payroll",
    extra: ["finance hiding payroll"],
    expected: { ready: false, gap: "show_payroll", preparerMakesFile: false },
  },
];

/** The payroll rules' own refusals: wrong role or area, not confirmed, or already in another seat. */
const RULE_CODES = new Set([
  "42501",
  "MLAR1",
  "MLAR2",
  "MLCR6",
  "MLPRA",
  "MLPRB",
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

async function join(owner: TenantUser, seat: Seat): Promise<TestUser> {
  const user = await createTestUser(`pteam-${++counter}`);
  const packs = seat === "owner" || seat === "hr" ? seat : "finance";
  if (seat === "finance hiding payroll") {
    const role = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: `Accounts ${counter}`,
      p_packs: ["finance"],
      p_areas: ["invoices", "collections"],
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

interface Outcome {
  /** Seats that took a run all the way: preparer, approver, file maker, releaser. */
  released: { preparer: string; approver: string; maker: string; releaser: string }[];
  refusals: { step: string; code: string | undefined; message: string }[];
}

/** Drives real runs with every member in every seat; a fresh pay period for each try. */
async function drive(owner: TenantUser, people: { name: string; user: TestUser }[]) {
  const out: Outcome = { released: [], refusals: [] };
  const { orgId } = owner;
  const worker = await addPayrollWorker(admin, orgId);
  await giveBankDetails(admin, orgId, worker.workerId);
  const refuse = (step: string, error: { code?: string; message: string }) => {
    out.refusals.push({ step, code: error.code, message: error.message });
    return null;
  };

  let month = 0;
  /** A run prepared and submitted by `by`, or null when the rules refuse them. */
  const prepare = async (by: TestUser): Promise<string | null> => {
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
    const submitted = await by.client.rpc("submit_payroll_run", {
      p_organisation_id: orgId,
      p_run_id: runId,
    });
    return submitted.error ? refuse("submit", submitted.error) : runId;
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
    const approved = await by.client.rpc("approve_payroll_run", {
      p_organisation_id: orgId,
      p_run_id: runId,
    });
    return approved.error ? refuse("approve", approved.error) : true;
  };

  for (const preparer of people) {
    let runId = await prepare(preparer.user);
    if (!runId) continue;
    for (const approver of people) {
      runId ??= await prepare(preparer.user);
      if (!(await approve(approver.user, runId!))) continue;
      for (const maker of people) {
        if (!runId) {
          runId = await prepare(preparer.user);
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
          const done = await release(releaser.user.client, orgId, runId!, file.batchId);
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
  it.each(TEAMS)("$name", { timeout: 180_000 }, async ({ extra, expected }) => {
    const owner = await createTenantUser(`pteam-owner-${++counter}`, `Team Co ${counter}`);
    const people: { name: string; user: TestUser }[] = [{ name: "owner", user: owner }];
    for (const seat of extra) people.push({ name: `added ${seat}`, user: await join(owner, seat) });

    // The screens' answer, as each member's own session reads it.
    for (const { name, user } of people) {
      const seen = payrollTeam(await loadPayrollMembers(user.client, owner.orgId));
      expect(seen, `as ${name} reads it`).toEqual(expected);
    }

    const { released, refusals } = await drive(owner, people);
    expect(released.length > 0, JSON.stringify({ released, refusals })).toBe(expected.ready);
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
