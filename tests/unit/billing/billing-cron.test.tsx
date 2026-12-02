/**
 * Slice 6.8: the daily reminders route and the reminder email. The route opens only for Vercel
 * Cron's bearer secret and answers with counts only; a failed run answers 500 with no detail. The
 * email states each invoice's balance and due date, the bank account in full and the invoice
 * number as the narration (open question 13's default wording), with no emoji.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { reminderLine, reminderPayLine } from "@/lib/billing/reminders";
import { renderEmail } from "@/server/email/render";
import { ReminderEmail } from "@/server/email/templates/reminder";

const run = vi.hoisted(() =>
  vi.fn(async () => ({
    companies: 1,
    invoicesDue: 1,
    emails: { sent: 1, refused: 0, failed: 0, notConfigured: 0, skipped: 0 },
  })),
);

const retry = vi.hoisted(() => vi.fn(async () => ({ checked: 2, delivered: 1 })));

vi.mock("@/server/business/collections/reminders", () => ({ runBillingReminders: run }));
vi.mock("@/server/business/collections/receipts", () => ({ retryReceipts: retry }));

import { GET } from "@/app/api/cron/billing/route";

const SECRET = "a-cron-secret-of-enough-length";
const EMOJI = /\p{Extended_Pictographic}/u;

afterEach(() => {
  vi.unstubAllEnvs();
  run.mockClear();
  retry.mockClear();
});

describe("GET /api/cron/billing", () => {
  const call = (authorization?: string) =>
    GET(
      new Request("http://localhost/api/cron/billing", {
        headers: authorization ? { authorization } : {},
      }),
    );

  it("runs the reminders for Vercel Cron and answers with counts", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      companies: 1,
      invoicesDue: 1,
      emails: { sent: 1, refused: 0, failed: 0, notConfigured: 0, skipped: 0 },
      clientReceiptsDelivered: 1,
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("is an empty 404 without the secret, with the wrong one, or with none configured", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    for (const auth of [undefined, "Bearer wrong-secret-of-enough-length", SECRET]) {
      const response = await call(auth);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
    }
    vi.stubEnv("CRON_SECRET", "");
    expect((await call(`Bearer ${SECRET}`)).status).toBe(404);
    expect(run).not.toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
  });

  it("answers 500 with no detail when the run fails, logging the error's name only", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    run.mockRejectedValueOnce(new TypeError("INV-0413 for 0123454410 at a@b.example"));
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, clientReceiptsDelivered: 1 });
    expect(error.mock.calls.flat().join(" ")).toBe("billing.reminders_failed: TypeError");
    error.mockRestore();
  });
});

describe("the reminder email", () => {
  it("carries the balance, the due date, the account in full and the narration", async () => {
    const bank = {
      bankName: "GTBank",
      accountName: "Adebayo Facility Services Ltd",
      accountNumber: "0123454410",
    };
    const { text } = await renderEmail(
      <ReminderEmail
        appUrl="https://ops.metaliratech.com"
        companyName="Adebayo Facility Services"
        clientName="Marina Holdings Ltd"
        lines={[
          reminderLine(
            {
              number: "INV-0413",
              outstandingKobo: 24_935_000n,
              totalKobo: 44_935_000n,
              dueDate: "2026-11-30",
            },
            "2026-12-15",
          ),
        ]}
        accounts={[
          { ...bank, numbers: ["INV-0413"], payLine: reminderPayLine(bank, ["INV-0413"]) },
        ]}
        attached
      />,
    );
    expect(text).toContain("Dear Marina Holdings Ltd,");
    expect(text).toContain(
      "INV-0413 for ₦249,350.00 (still owed of ₦449,350.00 invoiced) was due on 30 Nov 2026.",
    );
    expect(text).toContain(
      "If you have paid, thank you and please ignore this. Otherwise please pay into GTBank 0123454410 (Adebayo Facility Services Ltd) with INV-0413 as the narration.",
    );
    expect(text).toContain("0123454410");
    expect(text).toContain("The invoice is attached again for your records.");
    expect(text).not.toMatch(EMOJI);
  });
});
