/**
 * The worker app notice (security review M2, 4 Dec 2026) with the employment lawyer's wording
 * (owner, 4 Dec 2026): the cross-border AI line ships without the Standard Contractual Clauses
 * phrase until the owner confirms the agreement is signed; the notice shown again to workers who
 * joined before it is the lawyer's text with "I acknowledge", never consent wording; a reading
 * counts from the current major version.
 */
import { describe, expect, it, vi } from "vitest";

import {
  APP_NOTICE,
  APP_NOTICE_APPROVED,
  APP_NOTICE_KIND,
  CONSENT_KINDS,
  LIRA_TRANSFER_NEVER,
  LIRA_TRANSFER_NOTICE,
  LIRA_TRANSFER_SCC_CONFIRMED,
  appNoticeFor,
  appNoticeReadingCurrent,
} from "@/lib/messages/consent";
import { workerMessages } from "@/lib/messages/worker";

describe("the worker app notice", () => {
  it("carries the lawyer's cross-border line, without the SCC phrase until the owner confirms", () => {
    expect(LIRA_TRANSFER_SCC_CONFIRMED).toBe(false);
    expect(LIRA_TRANSFER_NOTICE).toBe(
      "To generate operational summaries and shift insights, your name and work activity details, and, when your employer's payroll team asks, your pay figures, are securely transmitted to our external AI processor (OpenRouter) hosted outside Nigeria under strict zero-retention data protection terms.",
    );
    expect(LIRA_TRANSFER_NOTICE).not.toMatch(/Standard Contractual Clauses/);
    const words = APP_NOTICE.body.join(" ");
    expect(words).toContain(LIRA_TRANSFER_NOTICE);
    // What is never sent follows it.
    expect(words.indexOf(LIRA_TRANSFER_NEVER)).toBeGreaterThan(words.indexOf(LIRA_TRANSFER_NOTICE));
    expect(LIRA_TRANSFER_NEVER).toMatch(/bank, NIN, BVN, pension numbers, phone, email, photos/);
  });

  it("asks workers who joined before it to acknowledge the update, never to consent", () => {
    // Softened until the full Worker Privacy Notice exists (security re-review L-4).
    expect(APP_NOTICE.updated).toBe(
      "We have updated this notice to explain how workplace records, incident photos and shift data are processed, including secure cross-border AI processing outside Nigeria, under the Nigeria Data Protection Act 2023. Please read it before continuing.",
    );
    // The notice covers what the update names: incident photos among them.
    expect(APP_NOTICE.body.join(" ")).toMatch(/incident report/);
    expect(APP_NOTICE.acknowledge).toBe("I acknowledge");
    expect(`${APP_NOTICE.acknowledge} ${APP_NOTICE.updated}`).not.toMatch(/consent|agree/i);
    expect((CONSENT_KINDS as readonly string[]).includes(APP_NOTICE_KIND)).toBe(false);
    // The invite screen shows the same notice.
    expect(workerMessages.invite.notice).toBe(APP_NOTICE.body.join(" "));
  });

  it("counts a reading of the current major version or later, never none or an older one", () => {
    // Slice 9.3: 2.1 (a minor version) while the Worker Privacy Notice is a draft.
    expect(APP_NOTICE.version).toBe("2.1");
    expect(appNoticeReadingCurrent(null)).toBe(false);
    expect(appNoticeReadingCurrent("1.0")).toBe(false);
    expect(appNoticeReadingCurrent("2.0")).toBe(true);
    expect(appNoticeReadingCurrent("2.1")).toBe(true);
    expect(appNoticeReadingCurrent("3.0")).toBe(true);
    expect(appNoticeReadingCurrent("x")).toBe(false);
  });

  it("is 2.1 while the Worker Privacy Notice is a draft, and 3.0 once the lawyer approves it", () => {
    expect(appNoticeFor(false)).toBe(APP_NOTICE);
    expect(appNoticeFor(true)).toBe(APP_NOTICE_APPROVED);
    expect(APP_NOTICE_APPROVED.version).toBe("3.0");
    // While a draft, nobody who read 2.0 is asked again (recording a reading of a draft could
    // mislead); once approved, every 2.x reading is out of date and the notice shows once.
    expect(appNoticeReadingCurrent("2.0", appNoticeFor(false))).toBe(true);
    expect(appNoticeReadingCurrent("2.0", appNoticeFor(true))).toBe(false);
    expect(appNoticeReadingCurrent("2.1", appNoticeFor(true))).toBe(false);
    expect(appNoticeReadingCurrent("3.0", appNoticeFor(true))).toBe(true);
    // Both link to the full notice; only the draft's link says so.
    expect(APP_NOTICE.fullNotice).toEqual({
      label: "Read the full Worker Privacy Notice (draft)",
      href: "/legal/worker-privacy",
    });
    expect(APP_NOTICE_APPROVED.fullNotice.href).toBe("/legal/worker-privacy");
    expect(APP_NOTICE_APPROVED.fullNotice.label).not.toMatch(/draft/i);
    // The approved notice names the Worker Privacy Notice in its update line; the body is the same.
    expect(APP_NOTICE_APPROVED.updated).toMatch(/Worker Privacy Notice/);
    expect(APP_NOTICE_APPROVED.body).toEqual(APP_NOTICE.body);
    for (const notice of [APP_NOTICE, APP_NOTICE_APPROVED]) {
      expect(`${notice.body.join(" ")} ${notice.updated} ${notice.acknowledge}`).not.toMatch(
        /consent|agree/i,
      );
    }
  });
});

describe("a failed notice check (security re-review L-3)", () => {
  it("goes to Sentry with the error's name and code only", async () => {
    const captureMessage = vi.fn();
    vi.doMock("@sentry/nextjs", () => ({ captureMessage }));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { AppNoticeCheckError, reportAppNoticeCheckFailure } =
      await import("@/server/workforce/app-notice");
    reportAppNoticeCheckFailure(new AppNoticeCheckError("PGRST301"));
    expect(captureMessage).toHaveBeenCalledWith("workforce.app_notice_check_failed", {
      level: "warning",
      tags: { error_name: "AppNoticeCheckError", error_code: "PGRST301" },
    });
    reportAppNoticeCheckFailure(new Error("worker 1234 of Acme Ltd"));
    expect(JSON.stringify(captureMessage.mock.calls[1])).not.toMatch(/1234|Acme/);
    quiet.mockRestore();
    vi.doUnmock("@sentry/nextjs");
  });
});
