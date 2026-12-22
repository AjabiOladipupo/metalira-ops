import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import golden from "../../fixtures/october-2026-golden.json";
import { signedInClient, verifyDeclaredRents } from "../rls/helpers/reliefs";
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

/**
 * Lira stage 2, slice L2.6 (docs/LIRA.md decisions 5 and 6): HR asks Lira to invite a cashier and
 * to prepare the October run; each is a card, and only the person's Confirm makes the change,
 * through the screen's own spec, audited with channel `lira`. A manager invite gets no card, and
 * Finance has no tool to approve, release or make a bank file. The model is the scripted test
 * model (src/server/lira/test-model.ts), as in tests/e2e/lira-cards.spec.ts.
 */

test.skip(!supabaseReady, NEEDS_SUPABASE);

const PORT = Number(process.env.PORT ?? 3000);
const BASE = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${PORT}`;

async function useTestModel(page: Page) {
  await page.context().addCookies([{ name: "metalira-lira-test-model", value: "1", url: BASE }]);
}

async function turnLiraOn(orgId: string) {
  const { error } = await adminClient()
    .from("organisations")
    .update({ lira_enabled: true })
    .eq("id", orgId);
  if (error) throw new Error(error.message);
}

async function ask(page: Page, question: string) {
  const panel = page.getByTestId("lira-panel");
  if (!(await panel.isVisible())) await page.getByRole("button", { name: "Ask Lira" }).click();
  await panel.getByRole("textbox", { name: "Your question" }).fill(question);
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  return panel;
}

/** The six golden workers (fixtures/october-2026-golden.json), as tests/e2e/payroll-run.spec.ts. */
async function seedGoldenWorkers(orgId: string): Promise<void> {
  const admin = adminClient();
  for (const w of golden.workers) {
    const [first, last] = w.name.split(" ");
    const { data, error } = await admin
      .from("workers")
      .insert({
        organisation_id: orgId,
        staff_id: `GW-${randomUUID().slice(0, 6)}`,
        first_name: first!,
        last_name: last!,
        employment_type: "permanent",
        start_date: "2025-01-06",
        tax_state: "Lagos",
        annual_rent_declared_kobo: w.annual_rent * 100,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    const gross = w.gross * 100;
    const basic = gross / 2;
    const housing = (gross * 3) / 10;
    const rate = await admin.from("pay_rates").insert({
      organisation_id: orgId,
      worker_id: data.id,
      pay_type: "monthly",
      basic_kobo: basic,
      housing_kobo: housing,
      transport_kobo: gross - basic - housing,
      other_allowances_kobo: 0,
      effective_from: "2025-01-06",
    });
    if (rate.error) throw new Error(rate.error.message);
  }
}

test("HR invites a cashier through a card; a manager invite gets no card", async ({ page }) => {
  test.setTimeout(120_000);
  const owner = await createOwner("lira-invite", `Lira Invite Co ${uniqueSuffix()}`);
  const hr = await createAccount("lira-invite-hr", "Test HR");
  await addMembership(owner.orgId, hr.userId, "hr");
  await turnLiraOn(owner.orgId);
  await useTestModel(page);
  await signInViaUi(page, hr.email, hr.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  // A manager role: refused before any card, and nothing is written.
  const managerEmail = `kemi-${uniqueSuffix()}@example.com`;
  const panel = await ask(
    page,
    `propose onboarding.invite ${JSON.stringify({ email: managerEmail, role: "finance" })}`,
  );
  await expect(panel.getByText("Lira invites people to the phone app only.")).toBeVisible({
    timeout: 20_000,
  });
  await expect(panel.getByTestId("lira-card")).toHaveCount(0);

  const email = `bisi-${uniqueSuffix()}@example.com`;
  await ask(
    page,
    `propose onboarding.invite ${JSON.stringify({ email, role: "staff", jobTitle: "Cashier" })}`,
  );
  const card = panel.getByTestId("lira-card");
  await expect(card).toContainText(
    `Emails ${email} a link to fill in their details as Cashier (phone app).`,
    {
      timeout: 20_000,
    },
  );
  await expect(card).toContainText("Role (fixed)");

  const admin = adminClient();
  const before = await admin
    .from("onboarding_invites")
    .select("id")
    .eq("organisation_id", owner.orgId);
  expect(before.data).toEqual([]);

  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(card.getByTestId("lira-card-state")).toContainText("as Cashier (phone app)", {
    timeout: 20_000,
  });

  const { data: invites } = await admin
    .from("onboarding_invites")
    .select("id, email, role, job_title")
    .eq("organisation_id", owner.orgId);
  expect(invites).toHaveLength(1);
  expect(invites![0]).toMatchObject({ email, role: "staff", job_title: "Cashier" });

  const { data: audit } = await admin
    .from("audit_log")
    .select("action, channel, actor_id")
    .eq("organisation_id", owner.orgId)
    .eq("entity", "onboarding_invites")
    .eq("entity_id", invites![0]!.id);
  expect(audit!.length).toBeGreaterThan(0);
  for (const row of audit!) {
    expect(row.channel, row.action).toBe("lira");
    expect(row.actor_id, row.action).toBe(hr.userId);
  }
});

test("HR prepares the October run through a card; Finance has no approve, release or bank file tool", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await createOwner("lira-prun", `Lira Payroll Co ${uniqueSuffix()}`);
  const hr = await createAccount("lira-prun-hr", "Test HR");
  await addMembership(owner.orgId, hr.userId, "hr");
  await seedGoldenWorkers(owner.orgId);
  await verifyDeclaredRents(
    adminClient(),
    { client: await signedInClient(owner.email, owner.password), userId: owner.userId },
    owner.orgId,
  );
  await turnLiraOn(owner.orgId);
  await useTestModel(page);
  await signInViaUi(page, hr.email, hr.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  const panel = await ask(
    page,
    `propose payroll.create_run ${JSON.stringify({ periodStart: "2026-09-20" })}`,
  );
  const card = panel.getByTestId("lira-card");
  // The payroll engine's own figures (the golden accept line of slice 5.2).
  await expect(card).toContainText(
    "Prepares 20 Sep to 19 Oct 2026 for 6 workers, paid 25 Oct 2026",
    { timeout: 60_000 },
  );
  await expect(card).toContainText("₦745,250");

  const admin = adminClient();
  const none = await admin.from("payroll_runs").select("id").eq("organisation_id", owner.orgId);
  expect(none.data).toEqual([]);

  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(card.getByTestId("lira-card-state")).toHaveText(
    "Pay run prepared as a draft. Nothing is submitted, approved or paid.",
    { timeout: 60_000 },
  );

  const { data: runs } = await admin
    .from("payroll_runs")
    .select("id, status")
    .eq("organisation_id", owner.orgId);
  expect(runs).toHaveLength(1);
  expect(runs![0]!.status).toBe("draft");
  const { data: audit } = await admin
    .from("audit_log")
    .select("action, channel, actor_id")
    .eq("organisation_id", owner.orgId)
    .eq("entity", "payroll_runs")
    .eq("entity_id", runs![0]!.id);
  expect(audit!.map((r) => r.action)).toContain("payroll.run_created");
  // Every row of the change is lira, including the results saved inside the secret-key function
  // the screen uses too; the run's creation names HR.
  for (const row of audit!) expect(row.channel, row.action).toBe("lira");
  expect(audit!.find((r) => r.action === "payroll.run_created")!.actor_id).toBe(hr.userId);

  // Finance: no propose tool for approving, releasing or the bank file, so no card.
  const finance = await createAccount("lira-prun-fin", "Test Finance");
  await addMembership(owner.orgId, finance.userId, "finance");
  await page.context().clearCookies();
  await useTestModel(page);
  await signInViaUi(page, finance.email, finance.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  for (const capability of [
    "payroll.approve_run",
    "payroll.release_run",
    "payroll.make_bank_file",
  ]) {
    const finPanel = await ask(
      page,
      `propose ${capability} ${JSON.stringify({ runId: runs![0]!.id })}`,
    );
    await expect(
      finPanel.getByText("Test model: that change isn't offered to you.").last(),
    ).toBeVisible({
      timeout: 20_000,
    });
    await expect(finPanel.getByTestId("lira-card")).toHaveCount(0);
  }
  const { data: still } = await admin
    .from("payroll_runs")
    .select("status")
    .eq("id", runs![0]!.id)
    .single();
  expect(still!.status).toBe("draft");
});
