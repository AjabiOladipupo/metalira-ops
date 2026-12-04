/**
 * Slice 6.3: client billing email (decision 19). Sent from Metalira's verified domain with the
 * company's name as the sender, Reply-To and a copy to the company's invoice email, and the PDF
 * attached; the invoice email carries the amount, due date, bank details and narration. The test
 * inbox (Mailpit) is used only by the Playwright build, at a loopback address, never on Vercel.
 * Nothing about the recipients, subject or body is logged.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const resend = vi.hoisted(() => ({ send: vi.fn() }));

vi.mock("resend", () => ({
  Resend: class {
    emails = { send: resend.send };
  },
}));

const { clientSenderName, senderAddress, sendClientEmail, testEmailSink } =
  await import("@/server/email/send");
const { renderEmail } = await import("@/server/email/render");
const { InvoiceEmail, invoiceEmailSubject } = await import("@/server/email/templates/invoice");

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);

function invoiceEmail() {
  return createElement(InvoiceEmail, {
    appUrl: "https://ops.metaliratech.com",
    companyName: "Adebayo Facility Services",
    clientName: "Coastline Logistics Nigeria Ltd",
    number: "INV-0412",
    amount: "₦642,312.50",
    amountToTransfer: null,
    dueLine: "Due 30 Nov 2026",
    period: "1–31 Oct 2026",
    bankName: "GTBank",
    accountName: "Adebayo Facility Services Ltd",
    accountNumber: "0123 454 410",
  });
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    to: ["billing@coastline.example", "accounts@coastline.example"],
    cc: ["invoices@adebayofs.example"],
    replyTo: "invoices@adebayofs.example",
    companyName: "Adebayo Facility Services",
    subject: invoiceEmailSubject("Adebayo Facility Services", "INV-0412", "₦642,312.50"),
    react: invoiceEmail(),
    attachments: [
      { filename: "INV-0412.pdf", content: PDF, contentType: "application/pdf" as const },
    ],
    tags: [{ name: "type", value: "invoice" }],
    idempotencyKey: "invoice-send/11111111-1111-4111-8111-111111111111",
    ...overrides,
  };
}

beforeEach(() => {
  resend.send.mockReset();
  vi.stubEnv("RESEND_API_KEY", "");
  vi.stubEnv("EMAIL_FROM", "");
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("METALIRA_TEST_EMAIL_SINK", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the sender", () => {
  it("names the company via Metalira Ops, in plain characters", () => {
    expect(clientSenderName("Adebayo Facility Services")).toBe(
      "Adebayo Facility Services via Metalira Ops",
    );
    expect(clientSenderName('Evil "Co" <x@y.z>\r\nBcc: a@b.c')).not.toMatch(/["<>\r\n:@]/);
    expect(clientSenderName(null)).toBe("Metalira Ops");
    // A company named after Metalira never sends as it.
    expect(clientSenderName("Metalira Ops Billing")).toBe("Invoice via Metalira Ops");
    expect(clientSenderName("META-LIRA Payments")).toBe("Invoice via Metalira Ops");
    expect(clientSenderName("x".repeat(200)).length).toBeLessThanOrEqual(64 + 17);
  });

  it("takes the address from EMAIL_FROM", () => {
    expect(senderAddress("Metalira Ops <dipo@metaliratech.com>")).toBe("dipo@metaliratech.com");
    expect(senderAddress("billing@metaliratech.com")).toBe("billing@metaliratech.com");
  });
});

describe("sendClientEmail with Resend", () => {
  it("sends from Metalira's domain as the company, with reply-to, a copy and the PDF", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    resend.send.mockResolvedValue({ data: { id: "msg_1" }, error: null });
    const log = vi.spyOn(console, "log");
    const warn = vi.spyOn(console, "warn");

    const result = await sendClientEmail(input());

    expect(result).toEqual({ status: "sent", id: "msg_1" });
    const [payload, options] = resend.send.mock.calls[0]!;
    expect(payload.from).toBe(
      '"Adebayo Facility Services via Metalira Ops" <dipo@metaliratech.com>',
    );
    expect(payload.to).toEqual(["billing@coastline.example", "accounts@coastline.example"]);
    expect(payload.cc).toEqual(["invoices@adebayofs.example"]);
    expect(payload.replyTo).toBe("invoices@adebayofs.example");
    expect(payload.attachments[0].filename).toBe("INV-0412.pdf");
    expect(payload.attachments[0].contentType).toBe("application/pdf");
    expect(options).toEqual({
      idempotencyKey: "invoice-send/11111111-1111-4111-8111-111111111111",
    });
    // The body carries what the client needs to pay.
    expect(payload.text).toContain("₦642,312.50");
    expect(payload.text).toContain("Due 30 Nov 2026");
    expect(payload.text).toContain("GTBank");
    expect(payload.text).toContain("0123 454 410");
    expect(payload.text).toContain("INV-0412");
    expect(payload.text).toMatch(/use\s+INV-0412\s+as the transfer narration/i);
    // Nothing logged.
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("refuses anything but a small PDF attachment", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    await expect(
      sendClientEmail(
        input({
          attachments: [{ filename: "x.exe", content: PDF, contentType: "application/pdf" }],
        }),
      ),
    ).rejects.toThrow();
    expect(resend.send).not.toHaveBeenCalled();
  });
});

describe("sendClientEmail without an email key", () => {
  it("is not configured outside production, logging no address", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await sendClientEmail(input())).toEqual({ status: "not_configured" });
    expect(warn.mock.calls.flat().join(" ")).not.toMatch(/@|INV-0412|642/);
  });

  it("refuses in production", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    await expect(sendClientEmail(input())).rejects.toMatchObject({ name: "EmailConfigError" });
  });

  it("sends to the local test inbox in the Playwright build", async () => {
    vi.stubEnv("METALIRA_TEST_EMAIL_SINK", "http://127.0.0.1:54324");
    vi.stubEnv("METALIRA_E2E", "1");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ ID: "abc" }), { status: 200 }));
    expect(await sendClientEmail(input())).toEqual({ status: "sent", id: "abc" });
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toBe("http://127.0.0.1:54324/api/v1/send");
    const body = JSON.parse(String((init as RequestInit).body)) as {
      Attachments: { Filename: string; ContentType: string }[];
      Cc: { Email: string }[];
    };
    expect(body.Attachments[0]).toMatchObject({
      Filename: "INV-0412.pdf",
      ContentType: "application/pdf",
    });
    expect(body.Cc).toEqual([{ Email: "invoices@adebayofs.example" }]);
  });

  it("never uses the test inbox on Vercel or away from a loopback address", () => {
    const e2e = { METALIRA_E2E: "1" };
    expect(testEmailSink({ ...e2e, METALIRA_TEST_EMAIL_SINK: "http://127.0.0.1:54324" })).toBe(
      "http://127.0.0.1:54324",
    );
    // Without the Playwright build's flag (a self-hosted production build), never.
    expect(testEmailSink({ METALIRA_TEST_EMAIL_SINK: "http://127.0.0.1:54324" })).toBeNull();
    expect(
      testEmailSink({ ...e2e, METALIRA_TEST_EMAIL_SINK: "http://127.0.0.1:54324", VERCEL: "1" }),
    ).toBeNull();
    expect(
      testEmailSink({ ...e2e, METALIRA_TEST_EMAIL_SINK: "https://mail.example.com" }),
    ).toBeNull();
    expect(testEmailSink({ ...e2e, METALIRA_TEST_EMAIL_SINK: "http://10.0.0.5:8025" })).toBeNull();
    expect(testEmailSink({})).toBeNull();
  });
});

describe("the invoice email", () => {
  it("renders the amount, due date, bank details and narration", async () => {
    const { text } = await renderEmail(invoiceEmail());
    for (const words of [
      "Invoice INV-0412 for ₦642,312.50",
      "Due 30 Nov 2026",
      "GTBank",
      "Adebayo Facility Services Ltd",
      "0123 454 410",
      "The PDF is attached",
    ]) {
      expect(text, words).toContain(words);
    }
    expect(text).not.toContain("VAT Exempt");
  });

  it("prints the VAT wording the PDF prints, the small-business footer among them (AC.2)", async () => {
    const element = invoiceEmail();
    const { text } = await renderEmail(
      createElement(InvoiceEmail, {
        ...(element.props as Parameters<typeof InvoiceEmail>[0]),
        vatNote: "VAT Exempt – Small Business (NTA 2025)",
      }),
    );
    expect(text).toContain("VAT Exempt – Small Business (NTA 2025)");
  });
});
