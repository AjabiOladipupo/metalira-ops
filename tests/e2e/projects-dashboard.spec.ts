/**
 * Slice 13.13: the Projects dashboard. With Simple tools it shows cost so far and never mentions a
 * budget; with Advanced tools the same projects show budget used, how many are over, and budget
 * against spend. The filters are in the address and narrow the cards and the list together. Works
 * at 1440px and 390px.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { pgClient, useAdvancedProjectTools } from "../rls/helpers/supabase";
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

/** Two open projects (one over its approved budget, one late with an overdue task) and a done one. */
async function seed(orgId: string, userId: string) {
  const db = await pgClient();
  const [refit, move, old, category] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.projects (id, organisation_id, name, project_type, kind, status, target_date)
       select v.id::uuid, $1, v.name, 'internal', 'digital', v.status, private.org_today($1) + v.due
       from (values ($2, 'Store refit', 'active', 30), ($3, 'Head office move', 'planning', -3),
         ($4, 'Old launch', 'done', -90)) v(id, name, status, due)`,
      [orgId, refit, move, old],
    );
    await db.query(
      `insert into public.cost_categories (id, organisation_id, name, kind) values ($1, $2, 'Transport', 'direct')`,
      [category, orgId],
    );
    await db.query(
      `insert into public.cost_entries (organisation_id, category_id, amount_kobo, entry_date,
         schedule, start_month, tag_kind, description, created_by, project_id)
       select $1, $2, v.kobo, private.org_today($1), 'one_off',
         date_trunc('month', private.org_today($1))::date, 'overhead', 'Van hire', $3, v.p::uuid
       from (values (15000000, $4), (2000000, $5)) v(kobo, p)`,
      [orgId, category, userId, refit, old],
    );
    for (const [p, kobo] of [
      [refit, 10_000_000],
      [move, 90_000_000],
    ] as const) {
      const line = randomUUID();
      await db.query(
        `insert into public.project_budget_lines (id, organisation_id, project_id, line_id, version,
           category, description, amount_kobo, created_by)
         values ($1, $2, $3, $1, 1, 'labour', 'The whole job', $4, $5)`,
        // Entered by a colleague, approved by the owner: nobody approves their own.
        [line, orgId, p, kobo, randomUUID()],
      );
      await db.query(
        `insert into public.project_budget_line_decisions (organisation_id, project_id,
           budget_line_id, decision, decided_by) values ($1, $2, $3, 'approved', $4)`,
        [orgId, p, line, userId],
      );
    }
    await db.query(
      `insert into public.project_tasks (organisation_id, project_id, title, status, due_date)
       select $1, v.p::uuid, v.title, v.status, private.org_today($1) + v.due
       from (values ($2, 'Order the shelves', 'done', -5), ($2, 'Paint the front', 'in_progress', 4),
         ($3, 'Book the movers', 'todo', -1)) v(p, title, status, due)`,
      [orgId, refit, move],
    );
    await db.query("commit");
  } finally {
    await db.end();
  }
}

/** Only what is on screen: the money streams in after the tasks, hidden until it takes its place. */
const seen = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true });

test("the projects dashboard, with Simple and then Advanced tools", async ({ page }) => {
  const owner = await createOwner("projects-dash", `Tidy Spaces ${uniqueSuffix()}`);
  await seed(owner.orgId, owner.userId);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/projects");
  const main = page.getByRole("main");
  await expect(seen(page, "card-open")).toContainText("2");
  await expect(seen(page, "card-open")).toContainText("1 active, 1 planning");
  await expect(page.getByTestId("project-row").first()).toContainText("No manager");
  await expect(seen(page, "card-overdue-tasks")).toContainText("1");
  await expect(seen(page, "card-off-track")).toContainText("Past the end date");
  await expect(seen(page, "card-cost-so-far")).toContainText("₦150,000.00");
  await expect(seen(page, "chart-cost")).toContainText("Store refit");
  await expect(seen(page, "chart-tasks")).toContainText("In progress");
  await expect(page.getByTestId("project-row")).toHaveCount(3);
  // Simple tools have no budgets or targets, whatever an earlier Advanced period left behind.
  await expect(main).not.toContainText(/budget|target/i);
  await expectNoHorizontalScroll(page);

  await useAdvancedProjectTools(owner.orgId);
  await page.reload();
  const used = seen(page, "card-budget-used");
  await expect(used).toContainText("15%");
  await expect(used).toContainText("₦150,000.00 of ₦1,000,000.00");
  await expect(used).toContainText("1 project is over budget");
  await expect(seen(page, "chart-legend")).toContainText("Budget");
  await expect(seen(page, "chart-legend")).toContainText("Spent");
  await expect(seen(page, "chart-budget")).toContainText("▼ Over by ₦50,000");
  await seen(page, "chart-budget").getByText("Show as a table").click();
  await expect(seen(page, "chart-budget").getByRole("row", { name: /Store refit/ })).toContainText(
    "₦100,000.00",
  );

  // The filters are in the address, and the cards and the list follow them together.
  await page.getByTestId("filter-status").click();
  await page.getByRole("menuitem", { name: "Done" }).click();
  await expect(page).toHaveURL(/[?&]status=done/);
  await expect(page.getByTestId("project-row")).toHaveCount(1);
  await expect(seen(page, "card-open")).toContainText("Only open projects count");
  await expect(seen(page, "card-budget-used")).toContainText("No budgets yet");
  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page.getByTestId("project-row")).toHaveCount(3);

  // The list's old links still work.
  await page.goto("/app/projects?show=active");
  await expect(page.getByTestId("project-row")).toHaveCount(2);
  await page.goto("/app/projects?show=overdue");
  await expect(page.getByTestId("project-row")).toHaveCount(1);
  await expect(page.getByTestId("project-row")).toContainText("Head office move");
  await expect(seen(page, "card-open")).toContainText("1");

  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/app/projects");
  await expect(seen(page, "chart-budget")).toBeVisible();
  await seen(page, "full-breakdown").locator("summary").click();
  await expect(seen(page, "breakdown-list")).toContainText("Costs ₦150,000.00");
  await expect(seen(page, "breakdown-list")).toContainText("Total, open projects");
  await expectNoHorizontalScroll(page);
  const bar = page.getByTestId("filter-bar");
  await expect(bar.getByTestId("filter-show")).toBeHidden();
  await bar.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(bar.getByTestId("filter-show")).toBeVisible();
  await expectNoHorizontalScroll(page);
});
