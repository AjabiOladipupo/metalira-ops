/**
 * Slice L2.18: probation dates, at 390px and 1440px (docs/LIRA.md "What L2.18 built").
 * - The owner sets preset A on Settings > Probation; the note that the employment lawyer confirmed it shows.
 * - A probation ending within 14 days shows as a badge on People and under "To decide" on the
 *   Probation page; the owner confirms it on the employee's page.
 * - Lira: "propose probation.confirm" makes a card naming the employee and their dates; Confirm
 *   records the decision as the owner, audited `lira`.
 * The model is the scripted test model (src/server/lira/test-model.ts); nothing calls a live model.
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
  const policy = await admin.from("probation_policies").insert({
    organisation_id: org,
    preset: "three_months",
    months: 3,
    effective_from: addDays(today, -200),
  });
  expect(policy.error).toBeNull();
  // Started 80 days ago: the probation ends within the next 14 days.
  const w = await admin
    .from("workers")
    .insert({
      organisation_id: org,
      staff_id: "EMP-0001",
      first_name: "Bisi",
      last_name: "Ade",
      employment_type: "permanent",
      job_title: "Guard",
      start_date: addDays(today, -80),
    } as never)
    .select("id")
    .single();
  expect(w.error).toBeNull();
  const probation = await admin
    .from("worker_probations")
    .select("id")
    .eq("worker_id", w.data!.id)
    .single();
  expect(probation.error).toBeNull();
  return { admin, owner, org, workerId: w.data!.id, probationId: probation.data!.id };
}

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("settings, the badge, the Probation page and confirming on the employee's page", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { admin, owner, workerId, probationId } = await seed("probation-screen");
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  await page.goto("/app/settings/probation");
  await expect(page.getByRole("heading", { name: "Probation", level: 1 })).toBeVisible();
  await expect(page.getByTestId("probation-adviser-note")).toContainText(
    "confirmed by the employment lawyer",
  );
  await expect(page.getByRole("table", { name: "Preset versions" })).toContainText("In force");
  await noSideScroll(page);

  await page.goto("/app/people");
  await expect(page.getByTestId("probation-due-badge")).toHaveText("1 probation to decide");
  await page.getByTestId("probation-due-badge").click();
  await expect(page).toHaveURL(/\/app\/people\/probation$/);
  await expect(page.getByTestId("probation-due")).toContainText("Bisi Ade");
  await noSideScroll(page);

  await page.goto(`/app/people/${workerId}`);
  await expect(page.getByTestId("probation-status")).toHaveText("Due for a decision");
  const form = page.getByRole("form", { name: "Confirm after probation" });
  await form.getByLabel("Note").fill("Settled in well");
  await form.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByTestId("probation-status")).toHaveText("Confirmed", { timeout: 15_000 });
  await noSideScroll(page);

  const { data: decisions } = await admin
    .from("probation_decisions")
    .select("decision, note, decided_by")
    .eq("probation_id", probationId);
  expect(decisions).toEqual([
    { decision: "confirmed", note: "Settled in well", decided_by: owner.userId },
  ]);
});

test("Lira's probation.confirm card confirms one employee, audited lira", async ({ page }) => {
  test.setTimeout(180_000);
  const { admin, owner, org, probationId } = await seed("probation-lira");
  await page.context().addCookies([{ name: "metalira-lira-test-model", value: "1", url: BASE }]);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  await page.getByRole("button", { name: "Ask Lira" }).click();
  const panel = page.getByTestId("lira-panel");
  await panel
    .getByRole("textbox", { name: "Your question" })
    .fill('propose probation.confirm {"person": "Bisi Ade"}');
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  const card = panel.getByTestId("lira-card");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText("Confirm after probation");
  await expect(card).toContainText("Confirms Bisi Ade (EMP-0001) after probation.");
  await noSideScroll(page);

  // Nothing is recorded before Confirm.
  const decisions = async () =>
    (await admin.from("probation_decisions").select("id, decision").eq("probation_id", probationId))
      .data ?? [];
  expect(await decisions()).toEqual([]);

  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(card).toContainText("Confirmed. The decision is kept on their record.", {
    timeout: 30_000,
  });
  const after = await decisions();
  expect(after).toHaveLength(1);
  expect(after[0]!.decision).toBe("confirmed");

  const { data: audit } = await admin
    .from("audit_log")
    .select("channel, actor_id")
    .eq("organisation_id", org)
    .eq("entity_id", after[0]!.id);
  expect(audit!.length).toBeGreaterThanOrEqual(1);
  for (const row of audit!) {
    expect(row.channel).toBe("lira");
    expect(row.actor_id).toBe(owner.userId);
  }
});
