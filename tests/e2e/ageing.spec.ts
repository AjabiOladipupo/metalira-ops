/**
 * Slice 6.8 in the browser: the golden October invoices (INV-0412, INV-0413, INV-0414, issued
 * 31 Oct 2026 and due 30 Nov 2026) on the Collections ageing tiles and the Ageing page, the
 * Overdue invoices tile on Home, and Finance pausing reminders for Greenfield with a reason.
 * The server's clock is the real one, so the expected bucket and days past due are worked out
 * here with the same pure code (on 15 Dec 2026: 15 days past due, in 1–30; the fixed-clock
 * figures, INV-0413's ₦249,350 balance after the part payment included, are in
 * tests/unit/billing/ageing.test.ts and tests/rls/reminders.test.ts). Run at 1440px and 390px,
 * with no horizontal scroll.
 */
import { expect, test, type Page } from "@playwright/test";

import {
  AGEING_BUCKET_LABEL,
  bucketOf,
  daysPastDue,
  daysPastDueLabel,
} from "../../src/lib/billing/ageing";
import { lagosToday } from "../../src/lib/dates";
import { formatNaira } from "../../src/lib/money";
import { seedPostedGoldenInvoices } from "../rls/helpers/payments";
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
const DUE = "2026-11-30";
const ALL = 64_231_250n + 44_935_000n + 42_570_000n;

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("the ageing tiles show the golden invoices by days past due; Finance pauses Greenfield", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await createOwner("age-owner", `Adebayo Facility ${uniqueSuffix()}`);
  const finance = await createAccount("age-fin", "Kemi Adeyemi");
  await addMembership(owner.orgId, finance.userId, "finance");
  const seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.userId } });
  await seedPostedGoldenInvoices(owner.orgId, seed, owner.userId, "2026-10-31");

  const today = lagosToday();
  const days = daysPastDue(DUE, today);
  const bucket = bucketOf(days);

  await signInViaUi(page, finance.email, finance.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);

  // Home: the Overdue invoices row of "Needs you today".
  await page.goto("/app");
  const overdue = page.getByTestId("today-overdue");
  if (bucket === "not_due") {
    // Slice 11.1: rows at zero don't show on Home.
    await expect(page.getByTestId("needs-you-today")).toBeVisible(NAV);
    await expect(overdue).toHaveCount(0);
  } else {
    await expect(overdue).toBeVisible(NAV);
    await expect(overdue).toContainText(
      `${formatNaira(ALL, { whole: true })} · 3 invoices · oldest ${AGEING_BUCKET_LABEL[bucket]}`,
    );
  }

  // Collections: the four overdue tiles, then Not due yet and the outstanding total.
  await page.goto("/app/collections");
  await expect(page.getByRole("heading", { level: 1, name: "Collections" })).toBeVisible(NAV);
  await expect(page.getByTestId("tile-outstanding")).toContainText("3 invoices");
  for (const b of ["d1_30", "d31_60", "d61_90", "over_90"] as const) {
    await expect(page.getByTestId(`tile-${b}`)).toContainText(
      b === bucket ? "3 invoices" : "0 invoices",
    );
  }
  if (bucket !== "not_due") {
    await expect(page.getByTestId(`tile-${bucket}`)).toContainText(
      formatNaira(ALL, { whole: true }),
    );
  }
  await expect(page.getByTestId("tile-not-due")).toContainText(
    bucket === "not_due" ? "3 invoices" : "0 invoices",
  );
  await expectNoHorizontalScroll(page);

  // Ageing by client, with the drill-down to INV-0413.
  await page.getByRole("link", { name: "Ageing by client" }).click();
  await expect(page).toHaveURL(/\/app\/collections\/ageing$/, NAV);
  await expect(page.getByRole("heading", { level: 1, name: "Ageing" })).toBeVisible(NAV);
  const clients = page.getByTestId("ageing-client");
  await expect(clients).toHaveCount(3);
  const marina = clients.filter({ hasText: "Marina" });
  await marina.locator("summary").click();
  const row = marina.getByTestId("ageing-invoice").filter({ hasText: "INV-0413" });
  await expect(row.getByTestId("ageing-outstanding")).toHaveText("₦449,350.00");
  await expect(row.getByTestId("ageing-days")).toContainText(
    `Due 30 Nov 2026 · ${daysPastDueLabel(days)} · ${AGEING_BUCKET_LABEL[bucket]}`,
  );
  await expectNoHorizontalScroll(page);

  // Pause Greenfield's reminders with a reason, on its Invoices tab.
  await page.goto(`/app/clients/${seed.greenfield.clientId}?tab=invoices`);
  const reminders = page.getByTestId("client-reminders");
  await expect(reminders).toContainText("Reminders are on", NAV);
  await reminders.getByText("Pause reminders", { exact: true }).first().click();
  const form = page.getByRole("form", { name: "Pause reminders" });
  await form.getByLabel("Why pause them").fill("In dispute");
  await form.getByRole("button", { name: "Pause reminders" }).click();
  // The tab re-renders with the new state (the form gives way to Resume reminders).
  const pausedText =
    "Reminders paused: In dispute. No reminder goes to this client until you resume them.";
  await expect(page.getByTestId("client-reminders-state")).toHaveText(pausedText, NAV);
  await expect(reminders.getByText("Resume reminders", { exact: true }).first()).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("client-reminders-state")).toHaveText(pausedText, NAV);
  await expectNoHorizontalScroll(page);

  // The ageing page marks Greenfield as paused.
  await page.goto("/app/collections/ageing");
  await expect(clients.filter({ hasText: "Greenfield" })).toContainText("Reminders paused", NAV);
});
