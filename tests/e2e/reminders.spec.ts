/**
 * Ready-made reminders in the browser (slice 4.5), at 390px and 1440px: an owner switches one on
 * and its row shows on Home. Who sees what is tests/rls/ready-made-reminders.test.ts.
 */
import { expect, test } from "@playwright/test";

import { addDays, lagosToday } from "../../src/lib/dates";
import { pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

test("switches a reminder on and sees it on Home", async ({ page }) => {
  test.setTimeout(120_000);
  const owner = await createOwner("remind", `Remind Co ${uniqueSuffix()}`);
  const db = await pgClient();
  try {
    const client = (
      await db.query<{ id: string }>(
        "insert into public.clients (organisation_id, name) values ($1, 'Harbour') returning id",
        [owner.orgId],
      )
    ).rows[0]!.id;
    const contract = (
      await db.query<{ id: string }>(
        `insert into public.contracts (organisation_id, client_id, name, type, start_date, end_date)
         values ($1, $2, 'Guards', 'manned_post', $3, $4) returning id`,
        [owner.orgId, client, addDays(lagosToday(), -100), addDays(lagosToday(), 20)],
      )
    ).rows[0]!.id;
    await db.query("update public.contracts set status = 'active' where id = $1", [contract]);
  } finally {
    await db.end();
  }

  await signInViaUi(page, owner.email, owner.password);
  await page.waitForURL(/\/app/, { timeout: 90_000 });
  await page.goto("/app/settings/app");
  const box = page.getByTestId("reminder-contract_ending").filter({ visible: true });
  await expect(box).not.toBeChecked();
  await box.click();
  await expect(page.getByTestId("reminders-saved").filter({ visible: true })).toContainText(
    ": on.",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);

  await page.goto("/app");
  await expect(
    page.getByText("1 client contract ends in the next 30 days.").filter({ visible: true }).first(),
  ).toBeVisible({ timeout: 30_000 });
});
