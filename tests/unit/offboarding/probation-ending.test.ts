/**
 * Slice L2.20, money review L1: a final pay after an ending through the probation decision warns
 * that notice in lieu was not pre-filled. Warn, never block.
 */
import { describe, expect, it } from "vitest";

import {
  PROBATION_NOTICE_WARNING,
  endedInProbation,
  probationNoticeWarning,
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

describe("probationNoticeWarning", () => {
  it("warns when a probation ending has no notice recorded and no notice item", () => {
    expect(
      probationNoticeWarning({
        endedInProbation: true,
        noticeRecorded: false,
        hasNoticeItem: false,
      }),
    ).toBe("Ended during probation: notice in lieu not pre-filled. Check the notice days.");
    expect(PROBATION_NOTICE_WARNING).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("says nothing once notice is recorded or paid in lieu, or for any other ending", () => {
    for (const facts of [
      { endedInProbation: true, noticeRecorded: true, hasNoticeItem: false },
      { endedInProbation: true, noticeRecorded: false, hasNoticeItem: true },
      { endedInProbation: false, noticeRecorded: false, hasNoticeItem: false },
    ]) {
      expect(probationNoticeWarning(facts)).toBeNull();
    }
  });
});
