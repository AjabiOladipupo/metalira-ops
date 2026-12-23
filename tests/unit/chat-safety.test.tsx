/** Slice 14.6: what the app itself decides about reports, group names and what an email says. */
import { render } from "@react-email/render";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { groupNameOk } from "@/lib/chat";
import { readExtras, sameExtras } from "@/lib/chat-extras";
import { actOnReportSchema } from "@/server/chat/schemas";
import { CHAT_REPORT_SUBJECT, ChatReportEmail } from "@/server/email/templates/chat-report";

describe("a group's name", () => {
  it("has something to see and nothing hidden", () => {
    for (const ok of ["Gate team", "Ẹgbẹ́ 1", "Night 🌙", "O'Neil & co"]) {
      expect(groupNameOk(ok), ok).toBe(true);
    }
    for (const bad of ["Gate\u200bteam", "\u202eabc", "\u3164", "\u2800", "a\u0000b", "<b>"]) {
      expect(groupNameOk(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("handling a report", () => {
  const reportId = "0f8fad5b-d9cb-469f-a165-70867728950e";
  it("removes one message at a time, and closes with a note", () => {
    expect(actOnReportSchema.safeParse({ reportId, action: "remove" }).success).toBe(false);
    expect(
      actOnReportSchema.safeParse({ reportId, action: "remove", messageId: reportId }).success,
    ).toBe(true);
    expect(actOnReportSchema.safeParse({ reportId, action: "close", note: "  " }).success).toBe(
      false,
    );
  });

  it("a message the company removed reads so on every copy of it", () => {
    expect(readExtras({ by_company: true })).toEqual({ byCompany: true });
    expect(readExtras(null)).toEqual({});
    expect(sameExtras({ byCompany: true }, {})).toBe(false);
  });
});

it("the email about a report says only that one waits", async () => {
  const html = await render(
    createElement(ChatReportEmail, {
      organisationName: "Harbour Services",
      reportsUrl: "https://example.test/app/chat/reports",
      appUrl: "https://example.test",
    }),
  );
  expect(html).toContain("https://example.test/app/chat/reports");
  expect(CHAT_REPORT_SUBJECT).not.toMatch(/bully|threat|by |about /i);
});
