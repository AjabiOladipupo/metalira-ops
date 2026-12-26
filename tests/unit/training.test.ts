import { describe, expect, it } from "vitest";

import { confirmedWords, countWords, type Confirmed } from "@/lib/training";
import { assignSchema, saveCourseSchema } from "@/server/people/training";

const none: Confirmed = {
  done: 0,
  own: 0,
  not_yours: 0,
  needs_hr: 0,
  moved_on: 0,
  certificates_added: 0,
  certificates_kept: 0,
};

describe("training words (slice 5.2)", () => {
  it("says what was confirmed and why the rest was left", () => {
    expect(confirmedWords({ ...none, done: 2 })).toBe("2 confirmed.");
    expect(confirmedWords({ ...none, own: 1, needs_hr: 3 })).toBe(
      "0 confirmed. Your own was left out. Someone else confirms it. 3 add a certificate, so an owner or HR confirms them.",
    );
  });

  it("counts waiting ones as still to finish", () => {
    expect(countWords({ open: 1, waiting: 2, late: 1, done: 4 })).toBe(
      "3 to finish, 2 to confirm, 1 late, 4 finished",
    );
  });
});

describe("training input", () => {
  it("takes only https web pages", () => {
    const course = { name: "Fire safety" };
    expect(saveCourseSchema.safeParse(course).success).toBe(true);
    for (const link of ["http://example.com", "javascript:alert(1)", "https://a@example.com"]) {
      expect(saveCourseSchema.safeParse({ ...course, link }).success).toBe(false);
    }
  });

  it("needs somebody to give a course to", () => {
    const courseId = "5b0f8f0e-2c1b-4a43-9b0e-6f4c1c2a9d11";
    expect(assignSchema.safeParse({ courseId, to: "people" }).success).toBe(false);
    expect(assignSchema.safeParse({ courseId, to: "group" }).success).toBe(false);
    expect(assignSchema.safeParse({ courseId, to: "everyone" }).success).toBe(true);
  });
});
