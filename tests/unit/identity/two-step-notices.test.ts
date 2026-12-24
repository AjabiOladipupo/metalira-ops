/** Slice 2.6a (review N2 and N7): who hears, who gets the link, and an honest answer when the email failed. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => ({
  emails: [] as { to: string; toPerson: boolean; link?: string }[],
  fail: "" as string,
  skipped: false,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/server/email/two-step", () => ({
  sendTwoStepEmail: async (email: { to: string; toPerson: boolean; link?: string }) => {
    if (email.to === sent.fail) throw new Error("Resend said no");
    sent.emails.push({
      to: email.to,
      toPerson: email.toPerson,
      ...(email.link ? { link: email.link } : {}),
    });
    return sent.skipped ? { status: "skipped", reason: "no_api_key" } : { status: "sent", id: "1" };
  },
}));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async () => ({
      data: [
        { email: "musa@co.test", is_person: true, person_name: "Musa Bello" },
        { email: "owner@co.test", is_person: false, person_name: "Musa Bello" },
      ],
      error: null,
    }),
  }),
}));

import { notifyTwoStep } from "@/server/identity/two-step-notices";

const LINK = "https://ops.example.test/two-step/reset/x";

beforeEach(() => {
  sent.emails = [];
  sent.fail = "";
  sent.skipped = false;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("who hears about two-step sign-in", () => {
  it("the person alone, or the owners too; the link is only ever the person's", async () => {
    expect(await notifyTwoStep("on", "u", "e")).toBe(true);
    expect(sent.emails.map((e) => e.to)).toEqual(["musa@co.test"]);
    sent.emails = [];
    await notifyTwoStep("support_waiting", "u", "e", { owners: true, link: LINK });
    expect(sent.emails).toEqual([
      { to: "musa@co.test", toPerson: true, link: LINK },
      { to: "owner@co.test", toPerson: false },
    ]);
  });

  it("says so when the person's own email didn't go, and still tells the owners", async () => {
    sent.fail = "musa@co.test";
    expect(await notifyTwoStep("support_waiting", "u", "e", { owners: true })).toBe(false);
    expect(sent.emails.map((e) => e.to)).toEqual(["owner@co.test"]);
    sent.fail = "owner@co.test";
    expect(await notifyTwoStep("support_waiting", "u", "e", { owners: true })).toBe(true);
    sent.fail = "";
    sent.skipped = true;
    expect(await notifyTwoStep("support_confirm", "u", "e")).toBe(false);
  });
});
