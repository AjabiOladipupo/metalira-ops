/**
 * Slice 6.7 accept line, in the browser: Finance drafts and posts the three golden October
 * invoices, credits INV-0412's day shifts with "bill again" (the balance falls by ₦275,000 plus
 * its ₦20,625 VAT, and Coastline's work is back in the unbilled queue), imports the October
 * statement, accepts INV-0414 with ₦7,920 WHT, and sees that WHT awaiting a credit note on the
 * WHT tracker until it records one. Run at 1440px and 390px (the two projects), with no
 * horizontal scroll. (Figures and refusals are in tests/unit/billing/credit-notes.test.ts and
 * tests/rls/credit-notes.test.ts.)
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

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

async function postInvoice(page: Page, client: string, number: string) {
  await page.goto("/app/invoices?filter=draft");
  await page.getByTestId("invoice-row").filter({ hasText: client }).getByRole("link").click();
  const post = page.getByRole("form", { name: "Post invoice" });
  await post.getByRole("button", { name: "Post invoice" }).click();
  await expect(post.getByTestId("invoice-preview")).toContainText(
    `${number} will be issued today`,
    NAV,
  );
  await post.getByRole("button", { name: "Post it" }).click();
  await expect(page.getByTestId("posted-notice")).toContainText(`${number} is posted`, NAV);
}

test("crediting a Coastline line bills its work again; Greenfield's WHT awaits its credit note", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const owner = await createOwner("cn-owner", `Adebayo Facility ${uniqueSuffix()}`);
  const finance = await createAccount("cn-fin", "Kemi Adeyemi");
  await addMembership(owner.orgId, finance.userId, "finance");
  await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.userId } });

  await signInViaUi(page, finance.email, finance.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  await page.goto("/app/unbilled?upTo=2026-10-31");
  await expect(page.getByTestId("summary-count")).toHaveText("3", NAV);
  await page.getByRole("button", { name: "Draft 3 invoices" }).click();
  await expect(page.getByTestId("draft-preview")).toContainText("Drafts 3 invoices", NAV);
  await page.getByRole("button", { name: "Confirm: draft 3 invoices" }).click();
  await expect(page).toHaveURL(/\/app\/invoices\?drafted=3/, NAV);
  await postInvoice(page, "Coastline Logistics", "INV-0412");
  const coastlineUrl = page.url().split("?")[0]!;
  await postInvoice(page, "Marina", "INV-0413");
  await postInvoice(page, "Greenfield", "INV-0414");

  // Credit Coastline's day shifts with "bill again".
  await page.goto(coastlineUrl);
  await expect(page.getByTestId("invoice-outstanding")).toHaveText("₦642,312.50", NAV);
  await page.getByTestId("credit-invoice").getByText("Credit this invoice").click();
  // Slice 11.13: what happened, what this changes and the next step, before the form.
  const explainer = page.getByTestId("credit-invoice").getByTestId("correction-explainer");
  await expect(explainer.getByTestId("correction-happened")).toContainText(
    "INV-0412 is posted for ₦642,312.50.",
  );
  await expect(explainer.getByTestId("correction-happened")).toContainText(
    "and still owes ₦642,312.50",
  );
  await expect(explainer.getByTestId("correction-changes")).toContainText(
    "A credit note leaves INV-0412 unchanged and takes what you credit off what",
  );
  await expect(explainer.getByTestId("correction-next")).toContainText("Preview credit note");
  const form = page.getByRole("form", { name: "Credit this invoice" });
  const day = form.getByTestId("credit-line").filter({ hasText: "₦275,000.00 left" });
  await day.getByRole("checkbox", { name: /^Credit line/ }).check();
  await day.getByRole("checkbox", { name: /^Bill line .* again$/ }).check();
  await form.getByLabel("Reason").fill("Day shifts billed at the wrong post");
  await form.getByRole("button", { name: "Preview credit note" }).click();
  const preview = form.getByTestId("credit-preview");
  await expect(preview).toContainText("₦295,625.00", NAV);
  await expect(preview).toContainText("₦346,687.50");
  await expect(preview).toContainText("back to the unbilled queue");
  await form.getByRole("button", { name: "Post credit note" }).click();
  await expect(form.getByTestId("credit-posted")).toHaveText("Credit note posted.", NAV);
  await page.reload();
  await expect(page.getByTestId("invoice-outstanding")).toHaveText("₦346,687.50", NAV);
  await expect(page.getByTestId("invoice-credited")).toHaveText("-₦295,625.00");
  const note = page.getByTestId("credit-note");
  await expect(note).toContainText("CN-0001");
  await expect(note.getByTestId("credit-note-total")).toHaveText("-₦295,625.00");
  await expectNoHorizontalScroll(page);

  // Coastline's day shifts are back in the unbilled queue.
  await page.goto("/app/unbilled?upTo=2026-10-31");
  await expect(page.getByTestId("unbilled-client-Coastline Logistics")).toBeVisible(NAV);

  // Import the October statement and accept INV-0414 with ₦7,920 WHT.
  await page.goto("/app/collections/statements");
  const upload = page.getByRole("form", { name: "Import bank statement" });
  await upload.getByLabel("Statement file").setInputFiles({
    name: "generic-october-2026.csv",
    mimeType: "text/csv",
    buffer: readFileSync(
      path.join(process.cwd(), "fixtures", "statements", "generic-october-2026.csv"),
    ),
  });
  await upload.getByRole("button", { name: "Upload and read" }).click();
  await expect(page.getByRole("heading", { name: "Map the columns" })).toBeVisible(NAV);
  await page.getByRole("button", { name: "Check the lines" }).click();
  await expect(page.getByTestId("statement-preview")).toBeVisible(NAV);
  await page.getByRole("button", { name: "Import 8 lines" }).click();
  await expect(page.getByTestId("payments-matched")).toBeVisible(NAV);
  await page.goto("/app/collections?tab=suggested");
  const greenfield = page
    .getByTestId("suggested-credit")
    .filter({ hasText: "GREENFIELD ESTATES LTD INV 0414 OCT" });
  await greenfield.getByRole("button", { name: "Accept match" }).click();
  await expect(
    page.getByTestId("suggested-credit").filter({ hasText: "GREENFIELD ESTATES LTD INV 0414 OCT" }),
  ).toHaveCount(0, NAV);

  // The WHT tracker: ₦7,920 awaiting Greenfield's credit note, until it is recorded.
  await page.goto("/app/collections/wht");
  await expect(page.getByRole("heading", { level: 1, name: "WHT credit notes" })).toBeVisible(NAV);
  const awaited = page.getByTestId("wht-awaited").filter({ hasText: "INV-0414" });
  await expect(awaited).toContainText("₦7,920.00");
  await expect(awaited).toContainText("Awaiting WHT credit note");
  await expect(page.getByTestId("wht-tile-awaited")).toContainText("₦7,920.00");
  await expectNoHorizontalScroll(page);
  const client = page.getByTestId("wht-client").filter({ hasText: "Greenfield" });
  await client.getByText("Record a WHT credit note").click();
  const record = client.getByRole("form", { name: /Record a WHT credit note/ });
  await record.getByLabel("Credit note number").fill("GEL/WHT/2026/118");
  await record.getByLabel("Date on it").fill(new Date().toISOString().slice(0, 10));
  await record.getByLabel("Amount").fill("7,920.00");
  await record.getByRole("button", { name: "Record WHT credit note" }).click();
  await expect(record.getByTestId("wht-preview")).toContainText("GEL/WHT/2026/118", NAV);
  await record.getByRole("button", { name: "Record it" }).click();
  await expect(page.getByTestId("wht-awaited")).toHaveCount(0, NAV);
  await expect(page.getByTestId("wht-note")).toContainText("WHT credit note received");
  await expect(page.getByTestId("wht-tile-awaited")).toContainText("₦0.00");
  await expectNoHorizontalScroll(page);
});
