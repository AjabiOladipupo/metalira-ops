/**
 * Slice L2.12: Reports, at 390px and 1440px.
 * - An owner opens Reports, makes Coastline's service report for last month and downloads the
 *   PDF; then makes this year's accountant pack and downloads the ZIP. No horizontal scroll.
 * - An operations manager sees only the service report; Finance sees only the accountant pack.
 * - A link changed by hand (another month) is refused, and nothing is downloaded.
 */
import { expect, test, type Page } from "@playwright/test";

import { lagosToday } from "../../src/lib/dates";
import { previousMonth } from "../../src/lib/reports/service-report";
import { adminClient } from "../rls/helpers/supabase";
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

const NAV = { timeout: 15_000 };
const today = lagosToday();
const month = previousMonth(today);
const year = today.slice(0, 4);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function seed(label: string) {
  const owner = await createOwner(label, `Reports ${uniqueSuffix()}`);
  const client = await adminClient()
    .from("clients")
    .insert({ organisation_id: owner.orgId, name: "Coastline Logistics" })
    .select("id")
    .single();
  expect(client.error).toBeNull();
  return { owner, clientId: client.data!.id };
}

test.describe("reports", () => {
  test("an owner downloads the service report and the accountant pack", async ({
    page,
  }, testInfo) => {
    const { owner, clientId } = await seed(`reports-${testInfo.project.name}`);
    await signInViaUi(page, owner.email, owner.password);
    await expect(page).toHaveURL(/\/app/, NAV);

    await page.goto("/app/reports");
    await expect(page.getByRole("heading", { name: "Reports", level: 1 })).toBeVisible(NAV);
    const service = page.getByTestId("service-report");
    await expect(service.locator("select[name=client]")).toHaveValue(clientId);
    await expect(service.locator("input[name=month]")).toHaveValue(month);
    await expectNoHorizontalScroll(page);

    await service.getByRole("button", { name: "Make the report" }).click();
    const ready = page.getByTestId("service-report-ready");
    await expect(ready).toContainText("Coastline Logistics", NAV);
    await expect(ready).toContainText("15 minutes");
    await expectNoHorizontalScroll(page);
    const pdf = page.waitForEvent("download");
    await ready.getByRole("link", { name: "Download PDF" }).click();
    expect((await pdf).suggestedFilename()).toBe(`coastline-logistics-service-report-${month}.pdf`);

    const pack = page.getByTestId("accountant-pack");
    await pack.getByRole("button", { name: "Make the pack" }).click();
    const packReady = page.getByTestId("accountant-pack-ready");
    await expect(packReady).toContainText(`Accountant pack, ${year}`, NAV);
    const zip = page.waitForEvent("download");
    await packReady.getByRole("link", { name: "Download ZIP" }).click();
    expect((await zip).suggestedFilename()).toBe(`accountant-pack-${year}.zip`);
    await expectNoHorizontalScroll(page);

    // A signed link edited by hand is refused before anything is made.
    await page.goto(`/app/reports?client=${clientId}&month=${month}`);
    const href = await page
      .getByTestId("service-report-ready")
      .getByRole("link", { name: "Download PDF" })
      .getAttribute("href");
    const [y, m] = month.split("-").map(Number);
    const other = m === 1 ? `${y! - 1}-12` : `${y}-${String(m! - 1).padStart(2, "0")}`;
    const edited = href!.replace(`month=${month}`, `month=${other}`);
    const res = await page.request.get(edited);
    expect(res.status()).toBe(403);
  });

  test("ops managers see the service report only, Finance the pack only", async ({
    page,
  }, testInfo) => {
    const { owner } = await seed(`reports-roles-${testInfo.project.name}`);
    const ops = await createAccount(`reports-ops-${testInfo.project.name}`, "Ops Manager");
    await addMembership(owner.orgId, ops.userId, "ops_manager");
    await signInViaUi(page, ops.email, ops.password);
    await expect(page).toHaveURL(/\/app/, NAV);
    await page.goto("/app/reports");
    await expect(page.getByTestId("service-report")).toBeVisible(NAV);
    await expect(page.getByTestId("accountant-pack")).toHaveCount(0);
    await expectNoHorizontalScroll(page);

    await page.context().clearCookies();
    const finance = await createAccount(`reports-fin-${testInfo.project.name}`, "Finance User");
    await addMembership(owner.orgId, finance.userId, "finance");
    await signInViaUi(page, finance.email, finance.password);
    await expect(page).toHaveURL(/\/app/, NAV);
    await page.goto("/app/reports");
    await expect(page.getByTestId("accountant-pack")).toBeVisible(NAV);
    await expect(page.getByTestId("service-report")).toHaveCount(0);
  });
});
