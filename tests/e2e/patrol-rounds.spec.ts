/**
 * Slice L2.11: patrol rounds, at 390px and 1440px.
 * - An owner opens a site whose rounds started three nights ago (every 2 hours, 22:00 to 06:00),
 *   sets new rounds (every hour) from tomorrow on the site page, and sees the rounds now end
 *   today with the new ones planned.
 * - Patrols for the night two days ago marks each round missed (nobody scanned) and names the
 *   checkpoints not scanned.
 * The checkpoints are seeded as the database owner with a past created_at (a round counts a
 * checkpoint only if it existed when the round started); the started version with the secret
 * key (a signed-in member never starts rounds in the past).
 */
import { expect, test, type Page } from "@playwright/test";

import { addDays, lagosToday } from "../../src/lib/dates";
import { adminClient, pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 15_000 };
const today = lagosToday();

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function seedSite(label: string) {
  const admin = adminClient();
  const owner = await createOwner(label, `Patrol Rounds ${uniqueSuffix()}`);
  const client = await admin
    .from("clients")
    .insert({ organisation_id: owner.orgId, name: "Coastline Logistics" })
    .select("id")
    .single();
  expect(client.error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({
      organisation_id: owner.orgId,
      client_id: client.data!.id,
      name: "Apapa Warehouse 3",
      address: "12 Wharf Road, Apapa",
      state: "Lagos",
    })
    .select("id")
    .single();
  expect(site.error).toBeNull();
  const db = await pgClient();
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    for (const [i, name] of ["Gate A", "Water tower"].entries()) {
      await db.query(
        `insert into public.site_checkpoints (organisation_id, site_id, name, sort_order, created_at)
         values ($1, $2, $3, $4, now() - interval '30 days')`,
        [owner.orgId, site.data!.id, name, i + 1],
      );
    }
    await db.query("commit");
  } finally {
    await db.end();
  }
  const rounds = await admin.from("patrol_schedules").insert({
    organisation_id: owner.orgId,
    site_id: site.data!.id,
    effective_from: addDays(today, -3),
    days_of_week: [1, 2, 3, 4, 5, 6, 7],
    start_time: "22:00",
    end_time: "06:00",
    every_minutes: 120,
    grace_minutes: 15,
  });
  expect(rounds.error).toBeNull();
  return { owner, clientId: client.data!.id, siteId: site.data!.id };
}

test.describe("patrol rounds", () => {
  test("sets rounds on a site and sees a missed round", async ({ page }, testInfo) => {
    const { owner, clientId, siteId } = await seedSite(`patrol-rounds-${testInfo.project.name}`);
    await signInViaUi(page, owner.email, owner.password);
    await expect(page).toHaveURL(/\/app/, NAV);

    await page.goto(`/app/clients/${clientId}/sites/${siteId}`);
    const section = page.getByRole("region", { name: "Patrol rounds" });
    await expect(section).toBeVisible(NAV);
    await expect(section.getByTestId("patrol-rounds-now")).toContainText(
      "Every 2 hours, 22:00 to 06:00, every day, all checkpoints (4 rounds a night)",
    );
    await expectNoHorizontalScroll(page);

    const form = section.getByRole("form", { name: "Set patrol rounds" });
    await form.getByLabel("A round").selectOption("60");
    await form.getByRole("button", { name: "Save rounds" }).click();
    await expect(form.getByRole("status")).toHaveText("Patrol rounds saved", NAV);
    const now = section.getByTestId("patrol-rounds-now");
    await expect(now).toContainText("Planned", NAV);
    await expect(now).toContainText("Every hour, 22:00 to 06:00, every day, all checkpoints");
    await expect(section.getByRole("link", { name: "See last night's rounds" })).toBeVisible();
    await expectNoHorizontalScroll(page);

    // Two nights ago: every round is over, and nobody scanned.
    const night = addDays(today, -2);
    await page.goto(`/app/attendance/patrols?site=${siteId}&day=${night}`);
    const rounds = page.getByTestId("patrol-rounds");
    await expect(rounds).toBeVisible(NAV);
    await expect(rounds).toContainText("0 of 4 rounds done · 4 missed");
    const missed = rounds.locator('[data-testid="patrol-round"][data-status="missed"]');
    await expect(missed).toHaveCount(4);
    await expect(missed.first()).toContainText("22:00 to 00:00");
    await expect(missed.first()).toContainText("Missed");
    await expect(missed.first()).toContainText("Not scanned: Gate A, Water tower");
    await expectNoHorizontalScroll(page);
  });
});
