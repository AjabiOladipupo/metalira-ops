/**
 * Slice 8.1, with PJ.S's task list (owner, 17 Dec 2026): on Advanced project tools an owner starts
 * a project from a template, adds a task from the list's "+ Add task" row with Enter, opens it in
 * the side panel (the address keeps ?task=), gives it to themselves with a date, adds a checklist
 * item, sees the board and the timeline, and finds the task on My tasks. Works at 1440px and
 * 390px with no sideways scroll.
 */
import { expect, test, type Page } from "@playwright/test";

import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
  useAdvancedProjectTools,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("an owner plans a project from a template and works a task", async ({ page }) => {
  test.setTimeout(150_000);
  const owner = await createOwner("tasks-owner", `Bright Desks ${uniqueSuffix()}`);
  // Slice PJ.S: templates, checklists and the timeline are Advanced.
  await useAdvancedProjectTools(owner.orgId);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/projects/new");
  const form = page.getByRole("form", { name: "Add a project" });
  await form.getByLabel("Name").fill("Head office move");
  await form.getByLabel("For").selectOption("internal");
  await form.getByLabel("Start date (optional)").fill("2026-11-02");
  await form.getByRole("button", { name: "Add project" }).click();
  await expect(page).toHaveURL(/\/app\/projects\/[0-9a-f-]{36}(\?new=1)?$/, { timeout: 15_000 });
  const projectUrl = page.url().split("?")[0]!;

  // A sector template gives the starting stages and tasks (open on an empty project).
  const template = page.getByRole("form", { name: "Start from a template" });
  await template.getByLabel("Template").selectOption("office_move");
  await template.getByRole("button", { name: "Add the template" }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("plan-phase").first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });

  // "+ Add task" in To do: type, Enter, and the field stays for the next one.
  const todo = page.locator('[data-testid="task-group"][data-group="todo"]');
  await todo.getByTestId("add-task-row").click();
  const input = todo.getByTestId("add-task-input");
  await input.fill("Book the removal van");
  await input.press("Enter");
  await expect(input).toHaveValue("", { timeout: 15_000 });
  await expect(input).toBeFocused();
  await input.press("Escape");
  const row = page.getByTestId("task-row").filter({ hasText: "Book the removal van" });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await page.reload();

  // The side panel: the address keeps the task, Back closes it.
  await page
    .getByTestId("task-row")
    .filter({ hasText: "Book the removal van" })
    .getByRole("button", { name: "Book the removal van", exact: true })
    .click();
  await expect(page).toHaveURL(/[?&]task=[0-9a-f-]{36}/);
  const panel = page.getByTestId("task-panel");
  await expect(panel.getByTestId("task-panel-title")).toHaveValue("Book the removal van");
  await panel.getByTestId("task-assignee-control").click();
  await page.getByRole("menuitem", { name: /Test Owner/ }).click();
  await panel.getByLabel("Due date of Book the removal van").fill("2026-11-05");
  await expect(panel.getByTestId("task-overdue")).toBeVisible({ timeout: 15_000 });
  const checklist = panel.getByRole("form", { name: "Add to the checklist" });
  await checklist.getByLabel("Checklist item").fill("Two quotes");
  await checklist.getByRole("button").click();
  await expect(checklist.getByTestId("checklist-saved")).toBeVisible({ timeout: 15_000 });
  await page.goBack();
  await expect(page.getByTestId("task-panel")).toHaveCount(0);
  await expect(page).not.toHaveURL(/task=/);

  // Board and timeline, then 390px.
  await page.goto(`${projectUrl}?view=board`);
  await expect(page.getByTestId("task-board")).toBeVisible();
  await expect(page.getByTestId("board-card").first()).toBeVisible();
  await page.goto(`${projectUrl}?view=timeline`);
  await expect(page.getByTestId("plan-timeline")).toBeVisible();
  await expect(page.getByTestId("timeline-row").first()).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByTestId("plan-timeline")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.goto(projectUrl);
  await expect(page.getByTestId("task-list")).toBeVisible();
  await expectNoHorizontalScroll(page);

  // My tasks lists the owner's own task as overdue and lets them mark it done.
  await page.goto("/app/my-tasks");
  await expect(page.getByRole("heading", { level: 1, name: "My tasks" })).toBeVisible();
  const mine = page.getByTestId("my-task").filter({ hasText: "Book the removal van" });
  await expect(mine).toBeVisible({ timeout: 15_000 });
  await expectNoHorizontalScroll(page);
  const status = mine.getByTestId("task-status-form");
  await status.getByLabel("Status").selectOption("done");
  await status.getByRole("button").click();
  await expect(async () => {
    await page.reload();
    await expect(
      page.getByTestId("my-task").filter({ hasText: "Book the removal van" }),
    ).toContainText("Done", { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
});
