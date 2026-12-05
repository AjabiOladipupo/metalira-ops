/**
 * Slice L2.20, money review L1: a final pay after an ending through the probation decision warns
 * that notice in lieu was not pre-filled. Warn, never block.
 */
import { describe, expect, it } from "vitest";

import {
  NOTICE_NOT_PREFILLED_WARNING,
  PROBATION_NOTICE_WARNING,
  endedInProbation,
  noticeInLieuWarning,
  noticeItemStands,
} from "@/lib/offboarding/probation-ending";

describe("endedInProbation", () => {
  it("counts an ended decision of the current employment only", () => {
    expect(endedInProbation("2026-10-01", [{ decision: "ended", decidedOn: "2026-11-20" }])).toBe(
      true,
    );
    expect(endedInProbation("2026-10-01", [{ decision: "ended", decidedOn: "2026-10-01" }])).toBe(
      true,
    );
    // An earlier employment's ending, before a re-employment started.
    expect(endedInProbation("2026-10-01", [{ decision: "ended", decidedOn: "2026-03-02" }])).toBe(
      false,
    );
    expect(
      endedInProbation("2026-10-01", [{ decision: "confirmed", decidedOn: "2026-12-01" }]),
    ).toBe(false);
    expect(endedInProbation("2026-10-01", [])).toBe(false);
    expect(endedInProbation(null, [{ decision: "ended", decidedOn: "2026-12-01" }])).toBe(true);
  });
});

describe("noticeInLieuWarning", () => {
  it("uses the probation wording for a probation ending, the neutral one otherwise", () => {
    expect(
      noticeInLieuWarning({ endedInProbation: true, noticeRecorded: false, hasNoticeItem: false }),
    ).toBe("Ended during probation: notice in lieu not pre-filled. Check the notice days.");
    expect(
      noticeInLieuWarning({ endedInProbation: false, noticeRecorded: false, hasNoticeItem: false }),
    ).toBe("Notice in lieu not pre-filled. Check the notice days.");
    for (const w of [PROBATION_NOTICE_WARNING, NOTICE_NOT_PREFILLED_WARNING]) {
      expect(w).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });

  it("says nothing once notice is recorded or pay in lieu stands", () => {
    for (const facts of [
      { endedInProbation: true, noticeRecorded: true, hasNoticeItem: false },
      { endedInProbation: true, noticeRecorded: false, hasNoticeItem: true },
      { endedInProbation: false, noticeRecorded: true, hasNoticeItem: false },
      { endedInProbation: false, noticeRecorded: false, hasNoticeItem: true },
    ]) {
      expect(noticeInLieuWarning(facts)).toBeNull();
    }
  });
});

describe("noticeItemStands", () => {
  const run = { status: "draft", kind: "off_cycle", discardedAt: null, periodEnd: "2026-12-19" };
  it("counts a standing run of the current employment only", () => {
    expect(noticeItemStands(run, "2026-10-01")).toBe(true);
    expect(noticeItemStands({ ...run, periodEnd: "2026-10-01" }, "2026-10-01")).toBe(true);
    expect(noticeItemStands({ ...run, periodEnd: "2026-04-19" }, "2026-10-01")).toBe(false);
    expect(noticeItemStands({ ...run, status: "reversed" }, "2026-10-01")).toBe(false);
    expect(noticeItemStands({ ...run, kind: "reversal" }, "2026-10-01")).toBe(false);
    expect(noticeItemStands({ ...run, discardedAt: "2026-11-30T10:00:00Z" }, "2026-10-01")).toBe(
      false,
    );
    expect(noticeItemStands(null, "2026-10-01")).toBe(false);
    expect(noticeItemStands(run, null)).toBe(true);
  });
});
