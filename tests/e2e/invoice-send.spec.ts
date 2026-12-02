/**
 * Slice 6.3 accept line, in the browser: Finance drafts the golden October invoices, then "Post
 * and send" on Coastline posts INV-0412 and emails it from one preview. The test inbox (the local
 * stack's Mailpit) receives one email to Coastline's billing contact with a copy to the company's
 * invoice email and INV-0412.pdf attached; the email carries the amount, the account number and
 * the narration. "Download PDF" downloads INV-0412.pdf. Past the client's daily cap, "Send again"
 * is refused with "Daily email limit reached. Download the PDF or send tomorrow." and the refusal
 * is listed. At 1440px, then the posted invoice at 390px with no horizontal scroll.
 */
import { expect, test, type Page } from "@playwright/test";

import { seedGoldenUnbilled } from "../rls/helpers/unbilled";
import { pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);
test.skip(
  !process.env.PII_ENCRYPTION_KEY,
  "Needs PII_ENCRYPTION_KEY set for the app under test (any throwaway 32-byte base64 key)",
);

const NAV = { timeout: 20_000 };
const ACCOUNT = "0123454410";

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

function mailpitBase(): string {
  return process.env.SUPABASE_MAILPIT_URL ?? "http://127.0.0.1:54324";
}

interface MailpitMessage {
  Subject: string;
  Text?: string;
  To: { Address: string }[];
  Cc: { Address: string }[] | null;
  ReplyTo: { Address: string }[] | null;
  From: { Name: string; Address: string };
  Attachments: { FileName: string; ContentType: string; Size: number }[];
}

/** Every email to `to`, newest first, with its attachments. */
async function emailsTo(base: string, to: string): Promise<MailpitMessage[]> {
  const res = await fetch(`${base}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
  if (!res.ok) return [];
  const body = (await res.json()) as { messages?: { ID: string }[] };
  return Promise.all(
    (body.messages ?? []).map(async (m) => {
      const r = await fetch(`${base}/api/v1/message/${m.ID}`);
      return (await r.json()) as MailpitMessage;
    }),
  );
}

async function mailpitUrl(): Promise<string> {
  if (process.env.SUPABASE_MAILPIT_URL) return process.env.SUPABASE_MAILPIT_URL;
  const { execFileSync } = await import("node:child_process");
  const path = await import("node:path");
  try {
    const cli = path.join(process.cwd(), "node_modules", "supabase", "dist", "supabase.js");
    const out = execFileSync(process.execPath, [cli, "status", "-o", "json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const status = JSON.parse(out.slice(out.indexOf("{"))) as Record<string, string | undefined>;
    return status.MAILPIT_URL ?? status.INBUCKET_URL ?? mailpitBase();
  } catch {
    return mailpitBase();
  }
}

test("Finance posts and sends INV-0412 with its PDF; an over-cap send is refused", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("send-owner", `Adebayo Facility ${suffix}`);
  const finance = await createAccount("send-fin", "Kemi Adeyemi");
  await addMembership(owner.orgId, finance.userId, "finance");
  const invoiceEmail = `invoices+${suffix}@adebayo.example`;
  const seed = await seedGoldenUnbilled(owner.orgId, {
    forPosting: { ownerId: owner.userId, accountNumber: ACCOUNT, invoiceEmail },
  });
  const db = await pgClient();
  let billingEmail: string;
  try {
    const { rows } = await db.query<{ email: string }>(
      "select email from public.client_contacts where client_id = $1 and role = 'billing'",
      [seed.coastline.clientId],
    );
    billingEmail = rows[0]!.email;
  } finally {
    await db.end();
  }

  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, finance.email, finance.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  await page.goto("/app/unbilled?upTo=2026-10-31");
  await page.getByRole("button", { name: "Draft 3 invoices" }).click();
  await page.getByRole("button", { name: "Confirm: draft 3 invoices" }).click();
  await expect(page).toHaveURL(/\/app\/invoices\?drafted=3/, NAV);
  await page
    .getByTestId("invoice-row")
    .filter({ hasText: "Coastline Logistics" })
    .getByRole("link")
    .click();
  await expect(page.getByTestId("invoice-total")).toHaveText("₦642,312.50", NAV);

  // One preview for both: the number, dates and total, then who it goes to.
  const form = page.getByRole("form", { name: "Post and send" });
  await form.getByRole("button", { name: "Post and send" }).click();
  const preview = form.getByTestId("invoice-preview");
  await expect(preview).toContainText("INV-0412 will be issued today", NAV);
  await expect(preview).toContainText("₦642,312.50");
  await expect(preview).toContainText("1 billing contact");
  await expect(preview).toContainText("Your invoice email");
  await form.getByRole("button", { name: "Post and send it" }).click();
  await expect(page.getByTestId("posted-notice")).toContainText("INV-0412 is posted and sent", NAV);
  await expect(page.getByTestId("invoice-send")).toHaveCount(1);
  await expect(page.getByTestId("invoice-send").first()).toContainText("Sent");
  await expect(page.getByTestId("invoice-send").first()).toContainText(
    "1 billing contact, copy to your invoice email",
  );

  // The test inbox holds one email to the billing contact, copied to the invoice email.
  const base = await mailpitUrl();
  let emails: MailpitMessage[] = [];
  await expect
    .poll(
      async () => {
        emails = await emailsTo(base, billingEmail);
        return emails.length;
      },
      { timeout: 30_000, message: "the invoice email" },
    )
    .toBe(1);
  const email = emails[0]!;
  expect(email.Subject).toContain("INV-0412");
  expect(email.Subject).toContain("₦642,312.50");
  expect(email.From.Name).toContain("via Metalira Ops");
  expect((email.Cc ?? []).map((c) => c.Address)).toEqual([invoiceEmail]);
  expect((email.ReplyTo ?? []).map((c) => c.Address)).toEqual([invoiceEmail]);
  expect(email.Attachments.map((a) => [a.FileName, a.ContentType])).toEqual([
    ["INV-0412.pdf", "application/pdf"],
  ]);
  expect(email.Text ?? "").toContain("0123 454 410");
  expect(email.Text ?? "").toMatch(/INV-0412\s+as the transfer narration/);

  // Download the PDF (a 60-second link, audited).
  const download = page.waitForEvent("download");
  await page.getByTestId("invoice-pdf").click();
  expect((await download).suggestedFilename()).toBe("INV-0412.pdf");

  // Use up Coastline's daily cap (20 addresses), then "Send again" is refused, never dropped.
  const capDb = await pgClient();
  try {
    const { rows } = await capDb.query<{ id: string; contact: string }>(
      `select i.id::text, c.id::text as contact from public.invoices i
       join public.client_contacts c on c.client_id = i.client_id and c.role = 'billing'
       where i.organisation_id = $1 and i.number = 'INV-0412'`,
      [owner.orgId],
    );
    for (let n = 0; n < 9; n += 1) {
      await capDb.query(
        `insert into public.invoice_sends (organisation_id, invoice_id, client_id, kind,
           contact_ids, cc_invoice_email, recipients, status, sent_by)
         values ($1, $2, $3, 'invoice', array[$4::uuid], true, 2, 'pending', $5)`,
        [owner.orgId, rows[0]!.id, seed.coastline.clientId, rows[0]!.contact, finance.userId],
      );
    }
  } finally {
    await capDb.end();
  }
  await page.reload();
  const send = page.getByRole("form", { name: "Send invoice" });
  await send.getByRole("button", { name: "Send again" }).click();
  await expect(send.getByTestId("invoice-preview")).toContainText("Sends INV-0412", NAV);
  await send.getByRole("button", { name: "Send it" }).click();
  await expect(send.getByRole("alert")).toContainText(
    "Daily email limit reached. Download the PDF or send tomorrow.",
    NAV,
  );
  await page.reload();
  await expect(page.getByTestId("invoice-sends")).toContainText("Refused: daily email limit", NAV);
  expect(await emailsTo(base, billingEmail)).toHaveLength(1);
  await expectNoHorizontalScroll(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByTestId("invoice-total")).toHaveText("₦642,312.50", NAV);
  await expect(page.getByTestId("invoice-pdf")).toBeVisible();
  await expectNoHorizontalScroll(page);
});
