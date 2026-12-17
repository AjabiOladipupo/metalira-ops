/**
 * Slice 8.5 in the browser: an owner sets a ₦1,500,000 milestone on a client project's phase in
 * Plan, the project's manager (an ops manager) asks for sign-off, and the owner signs it off on
 * the project page. The milestone then shows on Unbilled work as its own line (done-when 1). The
 * owner also makes a client link for a second phase, and the signed-out accept page shows the
 * phase and amount and accepts it once. At 1440px, then 390px with no horizontal scroll. (The SQL
 * rules, roles, billing once and credit notes are in tests/rls/project-milestones.test.ts.)
 */
import { expect, test, type Page } from "@playwright/test";

import { seedGoldenUnbilled } from "../rls/helpers/unbilled";
import { anonClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
  useAdvancedProjectTools,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 15_000 };

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("a signed-off phase's milestone shows on Unbilled work", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const owner = await createOwner("ms-owner", `Fit Out Works ${uniqueSuffix()}`);
  // Slice PJ.S: these tools are Advanced.
  await useAdvancedProjectTools(owner.orgId);
  const seed = await seedGoldenUnbilled(owner.orgId);
  const ops = await createAccount("ms-ops", "Tunde Ops");
  await addMembership(owner.orgId, ops.userId, "ops_manager");

  // The ops manager adds the project and its phases, so they are its manager.
  const opsClient = anonClient();
  expect(
    (await opsClient.auth.signInWithPassword({ email: ops.email, password: ops.password })).error,
  ).toBeNull();
  const saved = await opsClient.rpc("save_project", {
    p_organisation_id: owner.orgId,
    p_name: "Warehouse fit-out",
    p_project_type: "client",
    p_client_id: seed.coastline.clientId,
    p_kind: "physical",
    p_contract_id: seed.coastline.contractId,
    p_site_id: seed.coastline.siteId,
    p_status: "active",
  });
  expect(saved.error).toBeNull();
  const projectId = String((saved.data as { id: string }).id);
  const phaseIds: string[] = [];
  for (const name of ["Phase 1 strip-out", "Phase 2 build"]) {
    const phase = await opsClient.rpc("save_project_phase", {
      p_organisation_id: owner.orgId,
      p_project_id: projectId,
      p_name: name,
    });
    expect(phase.error).toBeNull();
    phaseIds.push(String((phase.data as { id: string }).id));
  }

  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  const projectPath = `/app/projects/${projectId}`;
  await page.goto(projectPath);

  // The owner sets both phases' milestones in Plan.
  for (const [index, amount] of [
    [0, "1,500,000"],
    [1, "400000"],
  ] as const) {
    const panel = page.getByTestId("phase-review-panel").nth(index);
    await panel.locator("summary", { hasText: "Set an amount" }).click();
    const form = panel.getByRole("form", { name: "Set an amount" });
    await form.getByLabel("Amount before VAT (₦)").fill(amount);
    await form.getByRole("button", { name: "Set amount" }).click();
    await expect(async () => {
      await page.reload();
      await expect(page.getByTestId("phase-milestone").nth(index)).toContainText(
        index === 0 ? "₦1,500,000.00" : "₦400,000.00",
      );
    }).toPass(NAV);
  }
  await expectNoHorizontalScroll(page);

  // The manager asks for sign-off on both (a different person from the one who decides).
  for (const phaseId of phaseIds) {
    const asked = await opsClient.rpc("request_project_phase_review", {
      p_organisation_id: owner.orgId,
      p_project_id: projectId,
      p_phase_id: phaseId,
      p_note: "Snag list closed",
    });
    expect(asked.error).toBeNull();
  }

  // The owner signs off the first phase.
  await page.reload();
  const first = page.getByTestId("phase-review-panel").nth(0);
  await first
    .getByRole("form", { name: "Decide the stage check" })
    .getByRole("button", {
      name: "Approve",
    })
    .click();
  await expect(async () => {
    await page.reload();
    await expect(
      page.getByTestId("phase-review-panel").nth(0).getByTestId("phase-review-decision"),
    ).toContainText("Signed off");
  }).toPass(NAV);

  // And makes a client link for the second.
  const second = page.getByTestId("phase-review-panel").nth(1);
  await second.getByRole("button", { name: "Make a client link" }).click();
  let link = "";
  await expect(async () => {
    await page.reload();
    link = await page
      .getByTestId("phase-review-panel")
      .nth(1)
      .getByTestId("review-accept-link")
      .inputValue();
    expect(link).toMatch(/\/phase-review\/accept\/[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
  }).toPass(NAV);
  await expectNoHorizontalScroll(page);

  // Unbilled work: the signed-off milestone, billed to today.
  await page.goto("/app/unbilled?upTo=today&reason=Phase%201%20signed%20off");
  const card = page.getByTestId("unbilled-client-Coastline Logistics");
  await expect(card).toContainText("Milestone: Phase 1 strip-out, Warehouse fit-out", NAV);
  await expect(card).toContainText("Phase signed off, approved");
  await expect(card).not.toContainText("Phase 2 build");
  await expectNoHorizontalScroll(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(card).toContainText("Milestone: Phase 1 strip-out", NAV);
  await expectNoHorizontalScroll(page);
  await page.goto(projectPath);
  await expect(page.getByTestId("phase-reviews")).toBeVisible(NAV);
  await expectNoHorizontalScroll(page);

  // The client opens the link signed out: the phase and amount, then accepts it once.
  const signedOut = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const client = await signedOut.newPage();
  const path = new URL(link).pathname;
  await client.goto(path);
  await expect(client.getByText("Phase 2 build")).toBeVisible(NAV);
  await expect(client.getByText("₦400,000.00")).toBeVisible();
  await expectNoHorizontalScroll(client);
  await client.getByRole("button", { name: "Accept this phase" }).click();
  await expect(client.getByRole("status")).toContainText("Accepted", NAV);
  await client.goto(path);
  await expect(client.getByRole("button", { name: "Accept this phase" })).toHaveCount(0, NAV);
  await signedOut.close();

  await page.goto("/app/unbilled?upTo=today&reason=Phase%202%20accepted");
  await expect(card).toContainText("Milestone: Phase 2 build, Warehouse fit-out", NAV);
  await expect(card).toContainText("Phase signed off, accepted by the client");
});
