/**
 * The worker app notice (security review M2, 4 Dec 2026) with the employment lawyer's wording
 * (owner, 4 Dec 2026): the cross-border AI line ships without the Standard Contractual Clauses
 * phrase until the owner confirms the agreement is signed; the notice shown again to workers who
 * joined before it is the lawyer's text with "I acknowledge", never consent wording; a reading
 * counts from the current major version.
 */
import { describe, expect, it } from "vitest";

import {
  APP_NOTICE,
  APP_NOTICE_KIND,
  CONSENT_KINDS,
  LIRA_TRANSFER_NEVER,
  LIRA_TRANSFER_NOTICE,
  LIRA_TRANSFER_SCC_CONFIRMED,
  appNoticeReadingCurrent,
} from "@/lib/messages/consent";
import { workerMessages } from "@/lib/messages/worker";

describe("the worker app notice", () => {
  it("carries the lawyer's cross-border line, without the SCC phrase until the owner confirms", () => {
    expect(LIRA_TRANSFER_SCC_CONFIRMED).toBe(false);
    expect(LIRA_TRANSFER_NOTICE).toBe(
      "To generate operational summaries and shift insights, your name and work activity details are securely transmitted to our external AI processor (OpenRouter) hosted outside Nigeria under strict zero-retention data protection terms.",
    );
    expect(LIRA_TRANSFER_NOTICE).not.toMatch(/Standard Contractual Clauses/);
    const words = APP_NOTICE.body.join(" ");
    expect(words).toContain(LIRA_TRANSFER_NOTICE);
    // What is never sent follows it.
    expect(words.indexOf(LIRA_TRANSFER_NEVER)).toBeGreaterThan(words.indexOf(LIRA_TRANSFER_NOTICE));
    expect(LIRA_TRANSFER_NEVER).toMatch(/bank, NIN, BVN, pension numbers, phone, email, photos/);
  });

  it("asks workers who joined before it to acknowledge the lawyer's update, never to consent", () => {
    expect(APP_NOTICE.updated).toBe(
      "We have updated our Worker Privacy Notice to explain how workplace records, incident photos, and shift data are processed—including secure cross-border AI processing outside Nigeria—under the Nigeria Data Protection Act 2023. Please review the updated notice before continuing.",
    );
    expect(APP_NOTICE.acknowledge).toBe("I acknowledge");
    expect(`${APP_NOTICE.acknowledge} ${APP_NOTICE.updated}`).not.toMatch(/consent|agree/i);
    expect((CONSENT_KINDS as readonly string[]).includes(APP_NOTICE_KIND)).toBe(false);
    // The invite screen shows the same notice.
    expect(workerMessages.invite.notice).toBe(APP_NOTICE.body.join(" "));
  });

  it("counts a reading of the current major version or later, never none or an older one", () => {
    expect(APP_NOTICE.version).toBe("2.0");
    expect(appNoticeReadingCurrent(null)).toBe(false);
    expect(appNoticeReadingCurrent("1.0")).toBe(false);
    expect(appNoticeReadingCurrent("2.0")).toBe(true);
    expect(appNoticeReadingCurrent("2.1")).toBe(true);
    expect(appNoticeReadingCurrent("3.0")).toBe(true);
    expect(appNoticeReadingCurrent("x")).toBe(false);
  });
});
