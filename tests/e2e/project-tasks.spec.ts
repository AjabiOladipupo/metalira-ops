/**
 * Slice 8.1: an owner starts a project's plan from a template, adds a task for themselves with a
 * checklist item, sees the list, board and timeline, and finds the task on My tasks. Works at
 * 1440px and 390px with no sideways scroll.
 */
import { expect, test, type Page } from "@playwright/test";

import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/**
 * Opens a plan section. On an empty plan "Add a task" and "Start from a template" start open, so
 * clicking their summary would close them: click only when the section is closed.
 */
async function openSection(page: Page, name: string) {
  const details = page
    .locator("details")
    .filter({ has: page.locator("summary", { hasText: name }) })
    .first();
  if ((await details.getAttribute("open")) === null) {
    await details.locator("summary").first().click();
  }
  await expect(details).toHaveAttribute("open", "");
}

test("an owner plans a project from a template and works a task", async ({ page }) => {
  test.setTimeout(120_000);
  const owner = await createOwner("tasks-owner", `Bright Desks ${uniqueSuffix()}`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/projects");
  const form = page.getByRole("form", { name: "Add a project" });
  await form.getByLabel("Name").fill("Head office move");
  await form.getByLabel("For").selectOption("internal");
  await form.getByLabel("Office (optional)").selectOption({ index: 1 });
  await form.getByLabel("Start date (optional)").fill("2026-11-02");
  await form.getByRole("button", { name: "Add project" }).click();
  await expect(page).toHaveURL(/\/app\/projects\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  const projectUrl = page.url();

  // A sector template gives the starting phases and tasks.
  await openSection(page, "Start from a template");
  const template = page.getByRole("form", { name: "Start from a template" });
  await template.getByLabel("Template").selectOption("office_move");
  await template.getByRole("button", { name: "Add the template" }).click();
  // Adding the template revalidates the page: the plan is no longer empty, so the
  // template form re-renders without its "Added" note. Wait for the phases instead.
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("plan-phase").first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });

  // A task for the owner (the project manager), overdue, with a checklist item.
  await openSection(page, "Add a task");
  const add = page.getByRole("form", { name: "Add a task" });
  await add.getByLabel("Task", { exact: true }).fill("Book the removal van");
  await add.getByLabel("For", { exact: true }).selectOption({ index: 1 });
  await add.getByLabel("Deadline (optional)").fill("2026-11-05");
  await add.getByRole("button", { name: "Add task" }).click();
  await expect(add.getByTestId("task-added")).toHaveText("Task added", { timeout: 15_000 });
  await page.reload();
  const row = page.getByTestId("task-row").filter({ hasText: "Book the removal van" });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.getByRole("link", { name: "Book the removal van" }).click();
  await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  const checklist = page.getByRole("form", { name: "Add to the checklist" });
  await checklist.getByLabel("Checklist item").fill("Two quotes");
  await checklist.getByRole("button").click();
  await expect(checklist.getByTestId("checklist-saved")).toBeVisible({ timeout: 15_000 });

  // List, board and timeline, then 390px.
  await page.goto(`${projectUrl}?view=board#plan`);
  await expect(page.getByTestId("plan-board")).toBeVisible();
  await expect(page.getByTestId("board-card").first()).toBeVisible();
  await page.goto(`${projectUrl}?view=timeline#plan`);
  await expect(page.getByTestId("plan-timeline")).toBeVisible();
  await expect(page.getByTestId("timeline-row").first()).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByTestId("plan-timeline")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.goto(`${projectUrl}?view=list#plan`);
  await expect(page.getByTestId("plan-list")).toBeVisible();
  await expectNoHorizontalScroll(page);

  // My tasks lists the owner's own task as overdue and lets them mark it done.
  await page.goto("/app/my-tasks");
  await expect(page.getByRole("heading", { level: 1, name: "My tasks" })).toBeVisible();
  const mine = page.getByTestId("my-task").filter({ hasText: "Book the removal van" });
  await expect(mine).toBeVisible();
  await expectNoHorizontalScroll(page);
  const status = mine.getByTestId("task-status-form");
  await status.getByLabel("Status").selectOption("done");
  await status.getByRole("button").click();
  // Saving revalidates My tasks and re-renders the row, so wait for the row's new status.
  await expect(async () => {
    await page.reload();
    await expect(
      page.getByTestId("my-task").filter({ hasText: "Book the removal van" }),
    ).toContainText("Done", { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
});
