/**
 * Slice 13.2 (docs/PHASE_13.md "13.2"): whose turn a real run is, read by each member under their
 * own row-level security, next to what the database then lets them do. Every status, kind and team
 * shape is in tests/unit/payroll/run-turn.test.ts; this file proves the facts behind it are read
 * right by owner, HR and Finance, and that nobody else reads them.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";

import { loadRunComparison } from "@/server/payroll/run-compare";
import { loadRunDetail } from "@/server/payroll/run-data";
import { loadRunTurn } from "@/server/payroll/run-turn";

import { noError } from "./helpers/no-error";
import { addPayrollWorker, resultsFor, saveResults, seedPayrollRun, SHA } from "./helpers/payroll";
import {
  approveRun,
  download,
  makeBatch,
  NET,
  release,
  releaseThroughBankFile,
  seedSubmittedRun,
} from "./helpers/payout";
import { joinSeat, linkToWorker } from "./helpers/payroll-seats";
import { verifyRelief } from "./helpers/reliefs";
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

const TODAY = "2026-10-20";

let admin: Client;
let db: pg.Client;

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});
afterAll(async () => {
  await db?.end();
});

/** A run prepared and submitted by the owner for people already added. */
async function submitFor(owner: TenantUser, w: { workerId: string; payRateId: string }) {
  const created = await owner.client.rpc("create_payroll_run", {
    p_organisation_id: owner.orgId,
    p_period_start: "2026-09-20",
  });
  noError(created.error, "created");
  const runId = created.data!;
  const saved = await saveResults(
    admin,
    owner,
    runId,
    resultsFor({ ...w, adjustmentId: null }, { anomalies: [] }),
  );
  noError(saved.error, "saved");
  const sent = await owner.client.rpc("submit_payroll_run", {
    p_organisation_id: owner.orgId,
    p_run_id: runId,
  });
  noError(sent.error, "submitted");
  return runId;
}

const approve = (user: TestUser, orgId: string, runId: string) =>
  user.client.rpc("approve_payroll_run", { p_organisation_id: orgId, p_run_id: runId });

async function join(owner: TenantUser, role: "owner" | "hr" | "finance" | "ops_manager") {
  const user = await createTestUser(`rturn-${role}`);
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role,
  });
  noError(error, "joined");
  return user;
}

async function turnFor(user: TestUser, orgId: string, runId: string) {
  const d = await loadRunDetail(user.client, orgId, runId);
  expect(d).not.toBeNull();
  const result = await loadRunTurn(user.client, orgId, d!, user.id, TODAY);
  expect(result).not.toBeNull();
  return result!;
}

describe("a run prepared by the owner, with HR and Finance", () => {
  let owner: TenantUser;
  let hr: TestUser;
  let finance: TestUser;
  let runId: string;
  let worker: { workerId: string; payRateId: string };

  beforeAll(async () => {
    owner = await createTenantUser("rturn-owner", "Harbour Guard Services");
    hr = await join(owner, "hr");
    finance = await join(owner, "finance");
    const seeded = await seedSubmittedRun(admin, owner);
    runId = seeded.runId;
    worker = seeded.workers[0]!;
  });

  it("in review: Finance's turn, as the database allows", async () => {
    expect((await turnFor(finance, owner.orgId, runId)).turn).toMatchObject({
      who: "you",
      step: "submit",
    });
    const o = await turnFor(owner, owner.orgId, runId);
    expect(o.turn).toMatchObject({ who: "others", title: "Waiting for Finance to approve" });
    expect(o.progress.stages).toMatchObject({ check: "done", approve: "todo" });
    expect((await turnFor(hr, owner.orgId, runId)).turn.who).toBe("others");
    const refused = await owner.client.rpc("approve_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: runId,
    });
    expect(refused.error?.code).toBe("MLPRE");
  });

  it("an approval check that found other inputs: return it, then recalculate it", async () => {
    const clock = await admin.rpc("payroll_clock");
    const check = await admin.rpc("record_payroll_approval_check", {
      p_organisation_id: owner.orgId,
      p_run_id: runId,
      p_actor: finance.id,
      p_inputs_sha256: "b".repeat(64),
      p_read_started_at: clock.data!,
    });
    noError(check.error, "check");
    const refused = await finance.client.rpc("approve_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: runId,
    });
    expect(refused.error?.code).toBe("MLPRF");

    const f = await turnFor(finance, owner.orgId, runId);
    expect(f.turn.title).toBe("Your turn: return this run to be recalculated");
    expect(f.progress.stages.check).toBe("todo");
    expect((await turnFor(hr, owner.orgId, runId)).turn.title).toContain("to return it");

    const back = await finance.client.rpc("return_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: runId,
      p_reason: "Who clocks in changed",
    });
    noError(back.error, "returned");
    const o = await turnFor(owner, owner.orgId, runId);
    expect(o.turn).toMatchObject({ who: "you", title: "Your turn: recalculate this run" });
    expect(o.turn.detail).toContain("Who clocks in changed");

    const saved = await saveResults(
      admin,
      owner,
      runId,
      resultsFor({ ...worker, adjustmentId: null }, { anomalies: [] }),
    );
    noError(saved.error, "recalculated");
    expect((await turnFor(owner, owner.orgId, runId)).turn.title).toBe(
      "Your turn: submit it for approval",
    );
    const again = await owner.client.rpc("submit_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: runId,
    });
    noError(again.error, "submitted");
    expect((await turnFor(finance, owner.orgId, runId)).turn.title).toBe(
      "Your turn: approve or return this run",
    );
  });

  it("approved: the owner makes and downloads the file, and only Finance releases", async () => {
    await approveRun(admin, owner.orgId, runId, finance);
    expect((await turnFor(owner, owner.orgId, runId)).turn.title).toBe(
      "Your turn: make the bank file",
    );
    const made = await makeBatch(admin, owner.client, owner.orgId, runId);
    noError(made.error, "file");
    expect((await turnFor(owner, owner.orgId, runId)).turn.title).toContain("download");
    noError((await download(owner.client, owner.orgId, made.batchId)).error, "download");

    expect((await turnFor(finance, owner.orgId, runId)).turn.title).toBe(
      "Your turn: release this run",
    );
    const o = await turnFor(owner, owner.orgId, runId);
    expect(o.turn).toMatchObject({ who: "others", title: "Waiting for Finance to release" });
    expect(o.progress.stages.pay).toBe("todo");
    const refused = await release(owner.client, owner.orgId, runId, made.batchId);
    expect(refused.error).not.toBeNull();
    noError((await release(finance.client, owner.orgId, runId, made.batchId)).error, "released");

    const f = await turnFor(finance, owner.orgId, runId);
    // The database releases; the app makes the payslip PDFs after, so one is still to make here.
    expect(f.turn.title).toBe("Your turn: make 1 payslip PDF");
    expect(f.progress.stages).toEqual({
      check: "done",
      approve: "done",
      pay: "done",
      payslips: "todo",
    });
  });

  it("nobody outside payroll, or outside the company, reads the run", async () => {
    const ops = await join(owner, "ops_manager");
    const stranger = await createTenantUser("rturn-other", "Another Company");
    expect(await loadRunDetail(ops.client, owner.orgId, runId)).toBeNull();
    expect(await loadRunDetail(stranger.client, owner.orgId, runId)).toBeNull();
  });
});

describe("a run nobody can finish", () => {
  it("one owner alone: says so, as payroll_run_finishable does", async () => {
    const owner = await createTenantUser("rturn-alone", "Solo Cleaning");
    const { runId } = await seedPayrollRun(admin, owner);
    const draft = await turnFor(owner, owner.orgId, runId);
    expect(draft.turn.who).toBe("you");
    expect(draft.finishable).toBe("no_approver");
    expect(draft.team.ready).toBe(false);
  });

  it("an owner checked a worker's tax record: told someone else decides", async () => {
    const owner = await createTenantUser("rturn-tax", "Delta Facilities");
    const finance = await join(owner, "finance");
    const second = await join(owner, "owner");
    const w = await addPayrollWorker(admin, owner.orgId);
    await verifyRelief(
      admin,
      { client: owner.client, userId: owner.id },
      { client: second.client, userId: second.id },
      owner.orgId,
      w.workerId,
      "rent",
      50_000_000n,
    );
    const runId = await submitFor(owner, w);
    const s = await turnFor(second, owner.orgId, runId);
    expect(s.turn.who).toBe("others");
    expect(s.turn.detail).toContain("tax records");
    expect(s.viewerBarred).toBe(true);
    expect((await turnFor(finance, owner.orgId, runId)).turn.who).toBe("you");
    const refused = await approve(second, owner.orgId, runId);
    expect(refused.error?.code).toBe("MLPRE");
  });
});

describe("this run against the last released one", () => {
  it("is the same for owner, HR and Finance, to the kobo, and never a run still in review", async () => {
    const owner = await createTenantUser("rturn-cmp", "Lagoon Security");
    const hr = await join(owner, "hr");
    const finance = await join(owner, "finance");
    const PERIOD = { start: "2026-08-20", end: "2026-09-19" };
    const musa = await addPayrollWorker(admin, owner.orgId);
    const created = await owner.client.rpc("create_payroll_run", {
      p_organisation_id: owner.orgId,
      p_period_start: PERIOD.start,
    });
    noError(created.error, "created");
    const sept = created.data!;
    const saved = await saveResults(
      admin,
      owner,
      sept,
      resultsFor({ ...musa, adjustmentId: null }, { anomalies: [], period: PERIOD }),
    );
    noError(saved.error, "saved");
    const sent = await owner.client.rpc("submit_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: sept,
    });
    noError(sent.error, "submitted");
    // October pays someone else, so Musa is gone from it and they joined.
    const oct = (await seedSubmittedRun(admin, owner)).runId;

    const compare = async (user: TestUser, runId: string) => {
      const d = await loadRunDetail(user.client, owner.orgId, runId);
      return loadRunComparison(user.client, owner.orgId, d!.run);
    };
    // September isn't released yet: October has nothing to be compared with.
    expect(await compare(finance, oct)).toEqual({ kind: "first", skipped: [] });

    await approveRun(admin, owner.orgId, sept, finance);
    // Approved but not released: still not used, and the screen says so.
    expect(await compare(finance, oct)).toEqual({ kind: "first", skipped: [PERIOD.end] });
    await releaseThroughBankFile(admin, owner, sept, finance);
    for (const user of [owner, hr, finance]) {
      const c = await compare(user, oct);
      if (c?.kind !== "compared") throw new Error(`not compared: ${c?.kind}`);
      expect(c.previous.id).toBe(sept);
      expect(c.comparison.joined.map((j) => j.netKobo)).toEqual([BigInt(NET)]);
      expect(c.comparison.gone.map((g) => g.netKobo)).toEqual([BigInt(NET)]);
      expect(c.comparison.gone[0]!.workerId).toBe(musa.workerId);
    }
    expect(await compare(finance, sept)).toEqual({ kind: "first", skipped: [] });
    const ops = await join(owner, "ops_manager");
    const d = await loadRunDetail(finance.client, owner.orgId, oct);
    expect(await loadRunComparison(ops.client, owner.orgId, d!.run)).toEqual({
      kind: "first",
      skipped: [],
    });
  }, 60_000);
});

describe("each kind of member on a run in review", () => {
  let owner: TenantUser;
  let worker: { workerId: string; payRateId: string };
  let runId: string;

  beforeAll(async () => {
    owner = await createTenantUser("rturn-seats", "Benin Guards");
    worker = await addPayrollWorker(admin, owner.orgId);
    runId = await submitFor(owner, worker);
  });

  it("a role hiding Payroll reads no run", async () => {
    const hiding = await joinSeat(admin, db, owner, "finance hiding payroll");
    expect(await loadRunDetail(hiding.client, owner.orgId, runId)).toBeNull();
    expect((await approve(hiding, owner.orgId, runId)).error?.code).toBe("MLAR1");
  });

  it("an unconfirmed Finance person isn't told it is their turn, and nobody is told why", async () => {
    const waiting = await joinSeat(admin, db, owner, "unconfirmed finance");
    const w = await turnFor(waiting, owner.orgId, runId);
    expect(w.turn.who).toBe("nobody");
    expect(w.turn.detail).toBe("Your team can't take a run to release yet.");
    expect((await turnFor(owner, owner.orgId, runId)).turn.detail).toContain("confirm");
    const hr = await join(owner, "hr");
    expect(JSON.stringify((await turnFor(hr, owner.orgId, runId)).turn)).not.toMatch(/confirm/i);
    expect((await approve(waiting, owner.orgId, runId)).error?.code).toBe("MLCR6");
  });

  it("a Finance role hiding People still sees whose turn it is", async () => {
    const f = await joinSeat(admin, db, owner, "finance hiding people");
    expect((await turnFor(f, owner.orgId, runId)).turn).toMatchObject({
      who: "you",
      step: "submit",
    });
  });

  it("a linked manager whose own pay is on the run: their turn, once they tick it", async () => {
    const linked = await join(owner, "finance");
    await linkToWorker(db, owner, linked, worker.workerId);
    expect((await turnFor(linked, owner.orgId, runId)).turn.who).toBe("you");
    const clock = await admin.rpc("payroll_clock");
    const check = await admin.rpc("record_payroll_approval_check", {
      p_organisation_id: owner.orgId,
      p_run_id: runId,
      p_actor: linked.id,
      p_inputs_sha256: SHA,
      p_read_started_at: clock.data!,
    });
    noError(check.error, "check");
    expect((await approve(linked, owner.orgId, runId)).error?.code).toBe("MLPOA");
  });
});
