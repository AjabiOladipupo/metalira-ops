/**
 * Slice L2.17: the incident log's shared rules (src/lib/incidents.ts): the plain-text rules the
 * database also checks, the queue payload, company time, Lira's "when" words and the queue's
 * verdicts for a report and its photos.
 */
import { describe, expect, it } from "vitest";

import {
  DESCRIPTION_MAX,
  TITLE_MAX,
  formatIncidentWhen,
  hasLongNumber,
  incidentCodeFromSqlState,
  incidentPhotoPath,
  incidentReportPayloadSchema,
  incidentSendOutcome,
  incidentTextProblem,
  instantFromLocal,
  localInputValue,
  parseIncidentWhen,
} from "@/lib/incidents";

const LAGOS = "Africa/Lagos";
const SITE = "55555555-5555-4555-8555-555555555555";
const KIND = "66666666-6666-4666-8666-666666666666";

describe("incident text", () => {
  it("takes plain words, times and dates", () => {
    expect(incidentTextProblem("Side gate forced at 22:30 on 4/12/2026", TITLE_MAX, false)).toBe(
      null,
    );
    expect(incidentTextProblem("Two men\nran to the road", DESCRIPTION_MAX, true)).toBe(null);
  });

  it("refuses empty, too long, markup, line breaks in a title and long numbers", () => {
    expect(incidentTextProblem("   ", TITLE_MAX, false)).toBe("required");
    expect(incidentTextProblem("x".repeat(TITLE_MAX + 1), TITLE_MAX, false)).toBe("too_long");
    expect(incidentTextProblem("<b>gate</b>", TITLE_MAX, false)).toBe("not_plain");
    expect(incidentTextProblem("gate\nforced", TITLE_MAX, false)).toBe("not_plain");
    expect(incidentTextProblem("Call 0803 123 4567", DESCRIPTION_MAX, true)).toBe("number");
  });

  it("finds a run of 10 or more digits with spaces or hyphens between", () => {
    expect(hasLongNumber("0803-123-4567")).toBe(true);
    expect(hasLongNumber("12345678901")).toBe(true);
    expect(hasLongNumber("Post 12, gate 3, 22:30")).toBe(false);
    expect(hasLongNumber("123456789")).toBe(false);
  });

  it("joins digits across dots, slashes, brackets, odd spaces and dashes, after NFKC (L6)", () => {
    expect(hasLongNumber("(0803) 123.4567")).toBe(true);
    expect(hasLongNumber("0123/456/789")).toBe(true);
    expect(hasLongNumber("0803 123– 4567")).toBe(true);
    expect(hasLongNumber("0803​1234567")).toBe(true);
    expect(hasLongNumber("0803\n123\n4567")).toBe(true);
    // Fullwidth digits (NFKC) and other scripts' digits count as digits.
    expect(hasLongNumber("０８０３１２３４５６７")).toBe(true);
    expect(hasLongNumber("٠٨٠٣١٢٣٤٥٦٧")).toBe(true);
    expect(hasLongNumber("0803١٢٣٤٥٦٧")).toBe(true);
    // A colon or a word still breaks the run: times and dates stay allowed.
    expect(hasLongNumber("Seen at 22:30 on 4/12/2026")).toBe(false);
    expect(hasLongNumber("04/12/2026 at 22:30")).toBe(false);
    expect(hasLongNumber("Gate 3, post 12, 22:30")).toBe(false);
  });

  it("joins digits across commas and low lines too, fullwidth and small ones included (L-C)", () => {
    expect(hasLongNumber("0803,123,4567")).toBe(true);
    expect(hasLongNumber("0803_123_4567")).toBe(true);
    expect(hasLongNumber("0803, 123_ 4567")).toBe(true);
    expect(hasLongNumber("0803，123，4567")).toBe(true);
    expect(hasLongNumber("0803﹐123﹐4567")).toBe(true);
    expect(hasLongNumber("0803＿123＿4567")).toBe(true);
    expect(hasLongNumber("1,500,000,000 naira")).toBe(true);
    // Fewer than 10 digits, or a colon or a word between, stays allowed.
    expect(hasLongNumber("150,000,000 naira")).toBe(false);
    expect(hasLongNumber("Gate 3, post 12, 22:30")).toBe(false);
    expect(hasLongNumber("Rooms 1, 2 and 3")).toBe(false);
  });
});

describe("the queued report", () => {
  const payload = {
    site_id: SITE,
    occurred_at: Date.UTC(2026, 11, 3, 22, 40),
    kind_id: KIND,
    severity: "high",
    title: "  Side gate forced ",
    description: "Chain cut.\r\nNothing taken.",
  };

  it("normalises the words and keeps no location", () => {
    const parsed = incidentReportPayloadSchema.parse(payload);
    expect(parsed.title).toBe("Side gate forced");
    expect(parsed.description).toBe("Chain cut.\nNothing taken.");
    expect(Object.keys(parsed).sort()).toEqual(
      ["description", "kind_id", "occurred_at", "severity", "site_id", "title"].sort(),
    );
  });

  it("refuses a bad severity, a phone number and an impossible clock", () => {
    expect(incidentReportPayloadSchema.safeParse({ ...payload, severity: "urgent" }).success).toBe(
      false,
    );
    expect(
      incidentReportPayloadSchema.safeParse({ ...payload, description: "Ring 08031234567" })
        .success,
    ).toBe(false);
    expect(incidentReportPayloadSchema.safeParse({ ...payload, occurred_at: 5 }).success).toBe(
      false,
    );
  });

  it("stores photos at {organisation}/{incident}/{position}.{ext}", () => {
    expect(
      incidentPhotoPath({ organisationId: "o", incidentId: "i", position: 2, ext: "webp" }),
    ).toBe("o/i/2.webp");
  });
});

describe("company time", () => {
  it("reads a datetime-local value in the company's zone and back", () => {
    const at = instantFromLocal("2026-12-03T23:40", LAGOS);
    expect(at?.toISOString()).toBe("2026-12-03T22:40:00.000Z");
    expect(localInputValue(at!, LAGOS)).toBe("2026-12-03T23:40");
  });

  it("refuses what isn't a time", () => {
    expect(instantFromLocal("2026-13-03T23:40", LAGOS)).toBe(null);
    expect(instantFromLocal("2026-02-30T10:00", LAGOS)).toBe(null);
    expect(instantFromLocal("yesterday", LAGOS)).toBe(null);
  });

  it("formats the screens' time with the weekday", () => {
    expect(formatIncidentWhen("2026-12-03T22:40:00Z", LAGOS)).toBe("Thu, 3 Dec 2026, 23:40");
  });
});

describe("Lira's when words", () => {
  // 4 Dec 2026, 10:15 in Lagos.
  const now = new Date("2026-12-04T09:15:00Z");

  it("takes now, a clock, today, yesterday and a full date", () => {
    expect(parseIncidentWhen("", now, LAGOS)).toBe("2026-12-04T10:15");
    expect(parseIncidentWhen("now", now, LAGOS)).toBe("2026-12-04T10:15");
    expect(parseIncidentWhen("08:30", now, LAGOS)).toBe("2026-12-04T08:30");
    expect(parseIncidentWhen("today 9.05", now, LAGOS)).toBe("2026-12-04T09:05");
    expect(parseIncidentWhen("yesterday 23:40", now, LAGOS)).toBe("2026-12-03T23:40");
    expect(parseIncidentWhen("last night at 23:40", now, LAGOS)).toBe("2026-12-03T23:40");
    expect(parseIncidentWhen("2026-12-01 7:00", now, LAGOS)).toBe("2026-12-01T07:00");
  });

  it("reads a bare clock not yet reached today as yesterday's", () => {
    expect(parseIncidentWhen("22:30", now, LAGOS)).toBe("2026-12-03T22:30");
  });

  it("refuses the future and words it doesn't know", () => {
    expect(parseIncidentWhen("today 22:30", now, LAGOS)).toBe(null);
    expect(parseIncidentWhen("2026-12-05 08:00", now, LAGOS)).toBe(null);
    expect(parseIncidentWhen("last week", now, LAGOS)).toBe(null);
    expect(parseIncidentWhen("25:00", now, LAGOS)).toBe(null);
  });
});

describe("fixed codes", () => {
  it("maps the database's refusals and treats the unknown as worth retrying", () => {
    expect(incidentCodeFromSqlState("MLPU9")).toBe("wrong_session");
    expect(incidentCodeFromSqlState("MLIN3")).toBe("bad_site");
    expect(incidentCodeFromSqlState("MLIN4")).toBe("bad_kind");
    expect(incidentCodeFromSqlState("MLIN5")).toBe("too_many");
    expect(incidentCodeFromSqlState("MLIN9")).toBe("invalid");
    expect(incidentCodeFromSqlState("MLINA")).toBe("photo_consent");
    expect(incidentCodeFromSqlState("42501")).toBe("not_worker");
    expect(incidentCodeFromSqlState("XX000")).toBe("failed");
    expect(incidentCodeFromSqlState(undefined)).toBe("failed");
  });
});

describe("the queue's verdict", () => {
  const saved = { ok: true as const, incidentId: "i", duplicate: false };

  it("keeps a report for its owner on a session mismatch", () => {
    expect(incidentSendOutcome({ ok: false, code: "wrong_session" }, [])).toEqual({
      ok: false,
      wrongSession: true,
    });
  });

  it("retries a failure and drops a refusal", () => {
    expect(incidentSendOutcome({ ok: false, code: "failed" }, [])).toMatchObject({
      retryable: true,
    });
    expect(incidentSendOutcome({ ok: false, code: "bad_site" }, [])).toEqual({
      ok: false,
      retryable: false,
      error: "rejected",
    });
    expect(incidentSendOutcome({ ok: false, code: "invalid" }, [])).toEqual({
      ok: false,
      retryable: false,
      error: "invalid",
    });
  });

  it("is done when the report is saved and the photos went or were refused for good", () => {
    expect(incidentSendOutcome(saved, [])).toEqual({ ok: true });
    expect(
      incidentSendOutcome(saved, [{ ok: true }, { ok: false, code: "photo_invalid" }]),
    ).toEqual({ ok: true });
  });

  it("retries a photo that failed for now", () => {
    expect(incidentSendOutcome(saved, [{ ok: true }, { ok: false, code: "photo_failed" }])).toEqual(
      { ok: false, retryable: true, error: "server_error" },
    );
  });
});
