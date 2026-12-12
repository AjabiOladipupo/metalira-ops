/**
 * Slice TS.3: bulk reopen of approved and rejected timesheet days (rejected days too: owner,
 * 12 Dec 2026).
 *
 * - Skip codes map to plain words; an unknown code falls back to "not found".
 * - The preview's digest counts the days by worker and by site (most first, then by name), the
 *   Work Units cancelled, the days in a draft run (the "recalculate the run" line) and the days
 *   approved and rejected before the reopen ("12 approved, 3 rejected").
 * - The preview's signature covers the reason and each day's pin, so a confirm with another
 *   reason or another state of a day is refused as changed.
 * - The database's answer is parsed safely, and the chunks are sent in order, 100 at a time.
 */
import { beforeAll, describe, expect, it } from "vitest";

import {
  REOPEN_SKIP_TEXT,
  daysText,
  decidedText,
  reopenDigest,
  reopenSkipCode,
} from "@/lib/timesheets/reopen";
import { ListChanged, confirmPlan, idSet, previewedSet } from "@/server/identity/bulk-selection";
import { MutationError } from "@/server/identity/mutate";
import { fromApprovalDbError } from "@/server/workforce/timesheet-approval";
import {
  REOPEN_CHUNK,
  bulkReopenSchema,
  parseBulkReopen,
  previewBulkReopenSchema,
  reopenInChunks,
  reopenScope,
} from "@/server/workforce/timesheet-reopen";

const A = "a0000000-0000-4000-8000-000000000001";
const B = "b0000000-0000-4000-8000-000000000002";
const PIN_A = "c0000000-0000-4000-8000-000000000003";
const PIN_B = "c0000000-0000-4000-8000-000000000004";
const USER = "d0000000-0000-4000-8000-000000000004";
const ORG = "e0000000-0000-4000-8000-000000000005";

describe("skip codes", () => {
  it("has words for every code, and falls back to not found", () => {
    for (const code of Object.keys(REOPEN_SKIP_TEXT)) {
      expect(reopenSkipCode(code)).toBe(code);
      expect(REOPEN_SKIP_TEXT[reopenSkipCode(code)].length).toBeGreaterThan(0);
    }
    expect(reopenSkipCode("decided")).toBe("not_found");
    expect(reopenSkipCode(null)).toBe("not_found");
    // The old code is gone: rejected days are reopened too.
    expect(reopenSkipCode("not_approved")).toBe("not_found");
    expect(REOPEN_SKIP_TEXT.not_decided).toBe(
      "Not decided yet: only approved or rejected days are reopened",
    );
    expect(Object.keys(REOPEN_SKIP_TEXT).sort()).toEqual(
      [
        "billed",
        "changed",
        "in_run",
        "not_decided",
        "not_found",
        "not_yours",
        "own",
        "posted",
      ].sort(),
    );
  });
});

describe("the preview's digest", () => {
  const day = (
    workerName: string | null,
    siteName: string | null,
    workUnit = true,
    runInDraft = false,
    was: "approved" | "rejected" = "approved",
  ) => ({ workerName, siteName, workUnit, runInDraft, was });

  it("counts days by worker and by site, most first, then by name", () => {
    const digest = reopenDigest([
      day("Musa Bello", "Apapa Warehouse 1"),
      day("Ada Obi", "Lekki Gate"),
      day("Musa Bello", "Lekki Gate", false),
      day("Musa Bello", "Lekki Gate", true, true),
      day(null, null, false, true),
    ]);
    expect(digest.byWorker).toEqual([
      { label: "Musa Bello", days: 3 },
      { label: "Ada Obi", days: 1 },
      { label: "Unnamed", days: 1 },
    ]);
    expect(digest.bySite).toEqual([
      { label: "Lekki Gate", days: 3 },
      { label: "Apapa Warehouse 1", days: 1 },
      { label: "No site", days: 1 },
    ]);
    expect(digest.workUnits).toBe(3);
    expect(digest.inDraftRun).toBe(2);
    expect(digest.approved).toBe(5);
    expect(digest.rejected).toBe(0);
  });

  it("counts approved and rejected days apart", () => {
    const days = [
      ...Array.from({ length: 12 }, () => day("Musa Bello", "Lekki Gate")),
      ...Array.from({ length: 3 }, () => day("Ada Obi", "Lekki Gate", false, false, "rejected")),
    ];
    const digest = reopenDigest(days);
    expect(digest.approved).toBe(12);
    expect(digest.rejected).toBe(3);
    // A rejected day has no Work Unit: only the approved ones are cancelled.
    expect(digest.workUnits).toBe(12);
    expect(decidedText(digest)).toBe("12 approved, 3 rejected");
    expect(decidedText(reopenDigest(days.slice(0, 4)))).toBe("4 approved");
    expect(decidedText(reopenDigest(days.slice(12)))).toBe("3 rejected");
    expect(decidedText({ approved: 1200, rejected: 1 })).toBe("1,200 approved, 1 rejected");
    expect(decidedText({ approved: 0, rejected: 0 })).toBe("");
  });

  it("is empty with no days", () => {
    expect(reopenDigest([])).toEqual({
      approved: 0,
      rejected: 0,
      byWorker: [],
      bySite: [],
      workUnits: 0,
      inDraftRun: 0,
    });
  });

  it("says days in words", () => {
    expect(daysText(1)).toBe("1 day");
    expect(daysText(0)).toBe("0 days");
    expect(daysText(1200)).toBe("1,200 days");
  });
});

describe("input", () => {
  it("needs a plain reason, at least one day and at most 500", () => {
    const ok = previewBulkReopenSchema.safeParse({
      period: "2026-11-20",
      lineIds: [A],
      reason: "  Hours  were wrong ",
    });
    expect(ok.success && ok.data.reason).toBe("Hours were wrong");
    for (const bad of [
      { period: "2026-11-20", lineIds: [A], reason: "" },
      { period: "2026-11-20", lineIds: [A], reason: "see https://x.example" },
      { period: "2026-11-20", lineIds: [], reason: "Wrong" },
      { period: "2026-11-20", lineIds: ["nope"], reason: "Wrong" },
      { period: "junk", lineIds: [A], reason: "Wrong" },
    ]) {
      expect(previewBulkReopenSchema.safeParse(bad).success).toBe(false);
    }
    const many = Array.from(
      { length: 501 },
      (_, n) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    );
    expect(
      previewBulkReopenSchema.safeParse({ period: "2026-11-20", lineIds: many, reason: "x" })
        .success,
    ).toBe(false);
  });

  it("the confirm needs the digest and pins that are ids", () => {
    const base = { period: "2026-11-20", lineIds: [A], reason: "Wrong", actIds: [A] };
    const digest = `${Date.now()}.${"0".repeat(64)}`;
    expect(
      bulkReopenSchema.safeParse({ ...base, expectedDigest: digest, pins: { [A]: PIN_A } }).success,
    ).toBe(true);
    expect(bulkReopenSchema.safeParse({ ...base, pins: { [A]: PIN_A } }).success).toBe(false);
    expect(
      bulkReopenSchema.safeParse({ ...base, expectedDigest: digest, pins: { [A]: "x" } }).success,
    ).toBe(false);
  });
});

describe("the signature", () => {
  beforeAll(() => {
    // A throwaway 32-byte key: the digest is keyed with a subkey of the personal data key.
    process.env.PII_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
  });

  it("signs the reason and the pins: another reason or another state is refused", () => {
    const pins = { [A]: PIN_A };
    const scope = reopenScope(USER, ORG, "Wrong hours", pins);
    const preview = previewedSet(scope, [A, B], [A]);
    const visible = idSet([A, B]);
    expect(confirmPlan(scope, [A, B], visible, preview.act, preview.digest)).toEqual({
      ids: [A, B],
      act: [A],
      rest: [B],
    });
    // The pins' order and case don't matter.
    expect(() =>
      confirmPlan(
        reopenScope(USER, ORG, "Wrong hours", { [A.toUpperCase()]: PIN_A.toUpperCase() }),
        [A, B],
        visible,
        preview.act,
        preview.digest,
      ),
    ).not.toThrow();
    for (const other of [
      reopenScope(USER, ORG, "Other reason", pins),
      reopenScope(USER, ORG, "Wrong hours", { [A]: PIN_B }),
      reopenScope(USER, ORG, "Wrong hours", { [A]: PIN_A, [B]: PIN_B }),
      reopenScope(USER, ORG, "Wrong hours", {}),
    ]) {
      expect(() => confirmPlan(other, [A, B], visible, preview.act, preview.digest)).toThrow(
        ListChanged,
      );
    }
  });
});

describe("the database's answer", () => {
  it("parses days done and skipped, with safe defaults", () => {
    const run = parseBulkReopen({
      dry_run: true,
      done: [
        {
          line_id: A,
          worker_name: "Musa Bello",
          site_name: "Lekki Gate",
          work_date: "2026-12-01",
          was: "approved",
          pin: PIN_A,
          before: { worked_minutes: 720, ot_minutes: 60 },
          after: { worked_minutes: 720, ot_minutes: 60, exceptions: ["late_in"] },
          work_unit: true,
          billable: true,
          run_in_draft: true,
        },
      ],
      skipped: [
        { line_id: B, code: "in_run", worker_name: "Ada Obi", work_date: "2026-12-02" },
        { line_id: A, code: "weird" },
      ],
    });
    expect(run.dryRun).toBe(true);
    expect(run.done[0]).toEqual({
      lineId: A,
      workerName: "Musa Bello",
      siteName: "Lekki Gate",
      workDate: "2026-12-01",
      was: "approved",
      pin: PIN_A,
      before: { workedMinutes: 720, otMinutes: 60 },
      after: { workedMinutes: 720, otMinutes: 60, exceptions: ["late_in"] },
      workUnit: true,
      runInDraft: true,
    });
    expect(run.skipped).toEqual([
      { lineId: B, code: "in_run", workerName: "Ada Obi", workDate: "2026-12-02" },
      { lineId: A, code: "not_found", workerName: null, workDate: null },
    ]);
    expect(parseBulkReopen(null)).toEqual({ dryRun: false, done: [], skipped: [] });
  });

  it("keeps a rejected day's status, and reads anything else as approved", () => {
    const run = parseBulkReopen({
      done: [
        { line_id: A, work_date: "2026-12-01", was: "rejected", pin: PIN_A, work_unit: false },
        { line_id: B, work_date: "2026-12-02", was: "pending", pin: PIN_B },
      ],
    });
    expect(run.done.map((d) => d.was)).toEqual(["rejected", "approved"]);
    expect(run.done[0]?.workUnit).toBe(false);
  });
});

describe("chunks", () => {
  const ids = Array.from({ length: 250 }, (_, n) => `line-${n}`);

  it("sends 100 days a call, in order, and joins the answers", async () => {
    expect(REOPEN_CHUNK).toBe(100);
    const sizes: number[] = [];
    const joined = await reopenInChunks(ids, false, async (chunk) => {
      sizes.push(chunk.length);
      return {
        dryRun: false,
        done: [],
        skipped: chunk.map((lineId) => ({
          lineId,
          code: "not_decided" as const,
          workerName: null,
          workDate: null,
        })),
      };
    });
    expect(sizes).toEqual([100, 100, 50]);
    expect(joined.run.skipped.map((s) => s.lineId)).toEqual(ids);
    expect(joined.notDone).toEqual([]);
    expect(joined.failure).toBeNull();
  });

  it("stops at a failed chunk and returns the days not done", async () => {
    let calls = 0;
    const joined = await reopenInChunks(ids, false, async () => {
      calls += 1;
      if (calls === 2) throw new Error("boom");
      return { dryRun: false, done: [], skipped: [] };
    });
    expect(calls).toBe(2);
    expect(joined.notDone).toEqual(ids.slice(100));
    expect(joined.failure).toBeInstanceOf(Error);
  });
});

describe("the single Reopen's refusal of a day a payroll run holds (MLTA8)", () => {
  it("shows the database's plain message", () => {
    const message =
      "This day is in a payroll run that is in review, approved or released. It can't be reopened.";
    let thrown: unknown;
    try {
      fromApprovalDbError({ code: "MLTA8", message, details: "", hint: "", name: "" } as never);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MutationError);
    expect((thrown as MutationError).code).toBe("invalid");
    expect((thrown as MutationError).message).toBe(message);
  });
});
