/**
 * Slice L2.14: offboarding preset A, at 390px and 1440px (docs/LIRA.md "What L2.14 built").
 * - Settings > Leavers shows preset A's bands and the adviser line; the employee page's End
 *   employment pre-fills preset A's notice from the length of service and records the leaving
 *   reason and notice (worker_offboardings).
 * - Lira: "propose people.end_employment" makes one card for two people with preset A's row and
 *   the adviser line; Confirm ends both as the owner, audited `lira`.
 * The model is the scripted test model (src/server/lira/test-model.ts); nothing calls a live model.
 * The final-pay card is tested with recorded replays (tests/unit/lira/eval.test.ts) and unit tests.
 */
import { expect, test, type Page } from "@playwright/test";

import { addDays, lagosToday } from "../../src/lib/dates";
import { adminClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const PORT = Number(process.env.PORT ?? 3000);
const BASE = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${PORT}`;
const today = lagosToday();

async function seed(label: string) {
  const admin = adminClient();
  const owner = await createOwner(label, `Kola Guarding ${uniqueSuffix()}`);
  const org = owner.orgId;
  await admin.from("organisations").update({ lira_enabled: true }).eq("id", org);
  const ids: string[] = [];
  for (const [n, first, last] of [
    [1, "Bisi", "Ade"],
    [2, "Tunde", "Bakare"],
  ] as const) {
    // 13 months of service: preset A gives 1 week (5 working days).
    const w = await admin
      .from("workers")
      .insert({
        organisation_id: org,
        staff_id: `EMP-000${n}`,
        first_name: first,
        last_name: last,
        employment_type: "permanent",
        job_title: "Guard",
        start_date: addDays(today, -400),
      } as never)
      .select("id")
      .single();
    expect(w.error).toBeNull();
    ids.push(w.data!.id);
  }
  return { admin, owner, org, ids };
}

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("Settings > Leavers and ending employment with preset A's notice", async ({ page }) => {
  test.setTimeout(180_000);
  const { admin, owner, ids } = await seed("offboarding-screen");
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  await page.goto("/app/settings/leavers");
  await expect(page.getByRole("heading", { name: "Leavers", level: 1 })).toBeVisible();
  await expect(page.getByTestId("offboarding-adviser-note")).toContainText(
    "Confirm with an adviser",
  );
  await expect(page.getByRole("table", { name: "Notice by length of service" })).toContainText(
    "1 week",
  );
  await noSideScroll(page);

  await page.goto(`/app/people/${ids[0]}?tab=more`);
  const form = page.getByRole("form", { name: "End employment" });
  await expect(form).toContainText("preset A gives notice of 1 week, 5 days");
  await form.getByLabel("Why they leave").selectOption("end_of_season");
  await form.getByLabel("Reason", { exact: true }).fill("Season over at the site");
  await noSideScroll(page);
  await form.getByRole("button", { name: "End employment" }).click();

  const offboardings = async () =>
    (
      await admin
        .from("worker_offboardings")
        .select("category, preset_notice_days, notice_days, notice_outcome, created_by")
        .eq("worker_id", ids[0]!)
    ).data ?? [];
  await expect.poll(async () => (await offboardings()).length, { timeout: 15_000 }).toBe(1);
  expect(await offboardings()).toEqual([
    {
      category: "end_of_season",
      preset_notice_days: 5,
      notice_days: 5,
      notice_outcome: "worked",
      created_by: owner.userId,
    },
  ]);
});

test("Lira's people.end_employment card ends two people, audited lira", async ({ page }) => {
  test.setTimeout(180_000);
  const { admin, owner, org, ids } = await seed("offboarding-lira");
  await page.context().addCookies([{ name: "metalira-lira-test-model", value: "1", url: BASE }]);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  const endDate = addDays(today, 30);
  await page.getByRole("button", { name: "Ask Lira" }).click();
  const panel = page.getByTestId("lira-panel");
  await panel
    .getByRole("textbox", { name: "Your question" })
    .fill(
      `propose people.end_employment {"people": "Bisi Ade, Tunde Bakare", "endDate": "${endDate}", "category": "end_of_season", "reason": "Season over at the site"}`,
    );
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  const card = panel.getByTestId("lira-card");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText("End employment");
  await expect(card).toContainText("Labour Act minimum notice. Confirm with an adviser.");
  await expect(card).toContainText("Bisi Ade · EMP-0001");
  await expect(card).toContainText("Tunde Bakare · EMP-0002");
  await noSideScroll(page);

  // Nothing changes before Confirm.
  const rows = async () =>
    (await admin.from("worker_offboardings").select("id, worker_id").in("worker_id", ids)).data ??
    [];
  expect(await rows()).toEqual([]);

  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(card).toContainText("Employment ended for 2 people", { timeout: 30_000 });
  const after = await rows();
  expect(after).toHaveLength(2);
  const { data: workers } = await admin.from("workers").select("end_date").in("id", ids);
  for (const w of workers!) expect(w.end_date).toBe(endDate);

  const { data: audit } = await admin
    .from("audit_log")
    .select("channel, actor_id")
    .eq("organisation_id", org)
    .in(
      "entity_id",
      after.map((r) => r.id),
    );
  expect(audit!.length).toBe(2);
  for (const row of audit!) {
    expect(row.channel).toBe("lira");
    expect(row.actor_id).toBe(owner.userId);
  }
});
