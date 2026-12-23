/**
 * Slice PJ.S, simple projects (owner, 17 Dec 2026; docs/PHASE_8.md "What PJ.S built"): an owner
 * creates a client project in one step (the client's only live contract is picked), adds a stage
 * with its amount and tasks from the "+ Add task" row, changes a task's status in place, opens a
 * task in the side panel, marks the stage done and bills it in one step, and sees it on Unbilled.
 * Then Settings, App and features switches to Advanced and everything shows again; back on Simple it hides.
 * At 1440px and 390px with no sideways scroll.
 */
import { expect, test, type Page } from "@playwright/test";

import { seedGoldenUnbilled } from "../rls/helpers/unbilled";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 15_000 };

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("a simple client project: one-step setup, tasks, a stage billed in one step", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await createOwner("pjs-owner", `Simple Works ${uniqueSuffix()}`);
  await seedGoldenUnbilled(owner.orgId);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);

  // One step: a name and the client.
  await page.goto("/app/projects/new");
  const form = page.getByRole("form", { name: "Add a project" });
  await form.getByLabel("Name").fill("Warehouse repaint");
  await form.getByLabel("Client").selectOption({ label: "Coastline Logistics" });
  await form.getByRole("button", { name: "Add project" }).click();
  await expect(page).toHaveURL(/\/app\/projects\/[0-9a-f-]{36}(\?new=1)?$/, NAV);
  const projectUrl = page.url().split("?")[0]!;
  await expect(page.getByRole("heading", { level: 1, name: "Warehouse repaint" })).toBeVisible();
  // The contract picked for the client is named (money review L4).
  await expect(page.getByTestId("project-added")).toContainText("Its stages bill under");
  // Simple: no targets, risks, budget or stage checks.
  await expect(page.getByRole("heading", { name: "Targets" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Budget" })).toHaveCount(0);

  // A stage with its amount (the contract was picked, so it bills).
  const stage = page.getByRole("form", { name: "Add a stage" });
  await stage.getByLabel("Stage").fill("Site survey");
  await stage.getByLabel("Amount before VAT (₦)").fill("250,000");
  await stage.getByRole("button", { name: "Add stage" }).click();
  await expect(page.getByTestId("stage-row").filter({ hasText: "Site survey" })).toContainText(
    "₦250,000.00",
    NAV,
  );

  // A stage with no amount: set it later, or mark it done without billing, with a warning.
  await page.locator("summary", { hasText: "Add a stage" }).click();
  await stage.getByLabel("Stage").fill("Handover");
  await stage.getByRole("button", { name: "Add stage" }).click();
  const handover = page.getByTestId("stage-row").filter({ hasText: "Handover" });
  await expect(handover).toContainText("No amount", NAV);
  await expect(handover.locator("summary", { hasText: "Set amount" })).toBeVisible();
  await handover.getByRole("button", { name: "Mark done without billing: Handover" }).click();
  await expect(handover.getByTestId("stage-done-confirm")).toHaveText(
    "This stage has no amount. Marking it done means it can't be billed later.",
  );
  await handover.getByRole("button", { name: "Cancel" }).click();

  // Tasks from the "+ Add task" row: Enter saves, the field stays for the next.
  const todo = page.locator('[data-testid="task-group"][data-group="todo"]');
  await todo.getByTestId("add-task-row").click();
  const input = todo.getByTestId("add-task-input");
  for (const title of ["Measure the walls", "Buy paint"]) {
    await input.fill(title);
    await input.press("Enter");
    await expect(input).toHaveValue("", NAV);
  }
  await input.press("Escape");
  await expect(todo.getByTestId("task-row")).toHaveCount(2, NAV);

  // Status in place: the word and its dot, from a menu.
  const row = page.getByTestId("task-row").filter({ hasText: "Measure the walls" });
  await row.getByTestId("task-status-control").click();
  await page.getByRole("menuitemradio", { name: "Done" }).click();
  const done = page.locator('[data-testid="task-group"][data-group="done"]');
  await expect(done.getByTestId("task-row").filter({ hasText: "Measure the walls" })).toBeVisible(
    NAV,
  );
  await expect(page.getByTestId("task-notice")).toHaveText("");

  // The side panel keeps the task in the address; Escape closes it.
  await page
    .getByTestId("task-row")
    .filter({ hasText: "Buy paint" })
    .getByRole("button", { name: "Buy paint", exact: true })
    .click();
  await expect(page).toHaveURL(/[?&]task=[0-9a-f-]{36}/);
  await expect(page.getByTestId("task-panel")).toBeVisible();
  await expect(page.getByTestId("task-panel")).not.toContainText("Checklist");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("task-panel")).toHaveCount(0);

  // Mark done and bill: one person, then it is in Ready to bill.
  await page.getByRole("button", { name: "Mark done and bill: Site survey" }).click();
  await page.getByRole("button", { name: "Yes, bill ₦250,000.00" }).click();
  // The page refreshes: the stage is done and its amount waits on Unbilled.
  const doneStage = page.getByTestId("stage-row").filter({ hasText: "Site survey" });
  await expect(doneStage).toContainText("In Ready to bill", NAV);
  await expect(doneStage).toContainText("Done");
  await expect(doneStage.getByRole("button", { name: /Mark done/ })).toHaveCount(0);
  await page.goto("/app/unbilled?upTo=today&reason=Stage%20done");
  await expect(page.getByTestId("unbilled-client-Coastline Logistics")).toContainText(
    "Site survey, Warehouse repaint",
    NAV,
  );

  // 390px: the list stacks and the panel is a bottom sheet.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(projectUrl);
  await expect(page.getByTestId("task-list")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.goto(`${projectUrl}?view=board`);
  await expect(page.getByTestId("task-board")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.goto("/app/projects");
  await expect(
    page.getByTestId("project-row").filter({ hasText: "Warehouse repaint" }),
  ).toContainText("1 of 2 done");
  await expectNoHorizontalScroll(page);

  // Settings: Advanced shows everything again; Simple hides it, nothing lost.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/app/settings/app");
  await page.getByTestId("project-tools-advanced").click();
  await expect(page.getByTestId("project-tools-saved")).toContainText("Advanced", NAV);
  await page.goto(projectUrl);
  await expect(page.getByRole("heading", { name: "Targets" })).toBeVisible(NAV);
  await expect(page.getByTestId("phase-reviews")).toBeVisible();
  await page.goto("/app/settings/app");
  await page.getByTestId("project-tools-simple").click();
  await expect(page.getByTestId("project-tools-saved")).toContainText("Simple", NAV);
  await page.goto(projectUrl);
  await expect(page.getByRole("heading", { name: "Targets" })).toHaveCount(0);
  await expect(page.getByTestId("stage-row").filter({ hasText: "Site survey" })).toBeVisible();
});
