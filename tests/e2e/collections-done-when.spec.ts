/**
 * Phase 6 "done when", in the browser (slice 6.6): Finance of a company with the golden October
 * invoices posted (INV-0412, INV-0413, INV-0414) imports fixtures/statements/generic-october-2026.csv
 * and does nothing else. INV-0412 is paid by its exact match, receipt RCT-0001 is made and the test
 * inbox (the local stack's Mailpit) receives it at Coastline's billing contact with RCT-0001.pdf
 * attached; the Matched row says "Receipt RCT-0001 emailed". INV-0414 (net of WHT) and INV-0413
 * (part payment) wait in Suggested. At 1440px, then the Matched tab at 390px with no horizontal
 * scroll. (The database side is tests/rls/collections-done-when.test.ts.)
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { seedPostedGoldenInvoices } from "../rls/helpers/payments";
import { pgClient } from "../rls/helpers/supabase";
import { seedGoldenUnbilled } from "../rls/helpers/unbilled";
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

const NAV = { timeout: 30_000 };

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

interface MailpitMessage {
  Subject: string;
  To: { Address: string }[];
  Cc: { Address: string }[] | null;
  Attachments: { FileName: string; ContentType: string }[];
}

async function mailpitUrl(): Promise<string> {
  if (process.env.SUPABASE_MAILPIT_URL) return process.env.SUPABASE_MAILPIT_URL;
  const fallback = "http://127.0.0.1:54324";
  const { execFileSync } = await import("node:child_process");
  try {
    const cli = path.join(process.cwd(), "node_modules", "supabase", "dist", "supabase.js");
    const out = execFileSync(process.execPath, [cli, "status", "-o", "json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const status = JSON.parse(out.slice(out.indexOf("{"))) as Record<string, string | undefined>;
    return status.MAILPIT_URL ?? status.INBUCKET_URL ?? fallback;
  } catch {
    return fallback;
  }
}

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

test("the October statement pays INV-0412 and emails RCT-0001 with nobody touching it", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("done-owner", `Adebayo Facility ${suffix}`);
  const finance = await createAccount("done-fin", "Kemi Adeyemi");
  await addMembership(owner.orgId, finance.userId, "finance");
  const invoiceEmail = `invoices+${suffix}@adebayo.example`;
  const seed = await seedGoldenUnbilled(owner.orgId, {
    forPosting: { ownerId: owner.userId, invoiceEmail },
  });
  await seedPostedGoldenInvoices(owner.orgId, seed, owner.userId);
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
  await page.goto("/app/collections/statements");
  const form = page.getByRole("form", { name: "Import bank statement" });
  await form.getByLabel("Statement file").setInputFiles({
    name: "generic-october-2026.csv",
    mimeType: "text/csv",
    buffer: readFileSync(
      path.join(process.cwd(), "fixtures", "statements", "generic-october-2026.csv"),
    ),
  });
  await form.getByRole("button", { name: "Upload and read" }).click();
  await expect(page.getByRole("heading", { name: "Map the columns" })).toBeVisible(NAV);
  await page.getByRole("button", { name: "Check the lines" }).click();
  await expect(page.getByTestId("statement-preview")).toBeVisible(NAV);
  await page.getByRole("button", { name: "Import 8 lines" }).click();
  await expect(page.getByTestId("payments-matched")).toContainText(
    "1 payment matched to its invoice exactly.",
    NAV,
  );

  // Nobody touches anything more: the receipt reaches Coastline's billing contact.
  const base = await mailpitUrl();
  let emails: MailpitMessage[] = [];
  await expect
    .poll(
      async () => {
        emails = (await emailsTo(base, billingEmail)).filter((e) => e.Subject.includes("RCT-0001"));
        return emails.length;
      },
      { timeout: 60_000, message: "the receipt email" },
    )
    .toBe(1);
  const email = emails[0]!;
  expect(email.Subject).toContain("₦642,312.50");
  expect((email.Cc ?? []).map((c) => c.Address)).toEqual([invoiceEmail]);
  expect(email.Attachments.map((a) => [a.FileName, a.ContentType])).toEqual([
    ["RCT-0001.pdf", "application/pdf"],
  ]);

  // Matched says so; the fuzzy matches wait in Suggested.
  await page.goto("/app/collections?tab=matched");
  const coastline = page.getByTestId("matched-payment").filter({ hasText: "INV-0412" });
  await expect(coastline.getByTestId("receipt-status")).toHaveText("Receipt RCT-0001 emailed", NAV);
  await expect(page.getByTestId("tab-suggested")).toHaveText("Suggested · 2");
  await expect(page.getByTestId("tab-matched")).toHaveText("Matched · 1");
  await expectNoHorizontalScroll(page);

  await page.goto("/app/collections");
  const suggested = page.getByTestId("suggested-credit");
  await expect(suggested).toHaveCount(2, NAV);
  await expect(suggested.filter({ hasText: "INV 0414" })).toBeVisible();
  await expect(suggested.filter({ hasText: "INV0413" })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/collections?tab=matched");
  await expect(page.getByTestId("receipt-status").first()).toBeVisible(NAV);
  await expect(page.getByTestId("receipt-pdf").first()).toBeVisible();
  await expectNoHorizontalScroll(page);
});
