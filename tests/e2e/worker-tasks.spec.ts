/**
 * Slice 8.1 in the worker app, checked for PJ.S (security review L1): on a company using Simple
 * project tools, a worker sees their own project task, ticks a checklist item left from Advanced
 * (ticks stay allowed) and marks the task done. At 390px with no sideways scroll.
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient, anonClient, pgClient } from "../rls/helpers/supabase";
import { NEEDS_SUPABASE, createOwner, supabaseReady, uniqueSuffix } from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const PIN = "482916";
const NAV = { timeout: 15_000 };

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("a worker ticks a checklist item and marks their task done on Simple", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const suffix = uniqueSuffix();
  const admin = adminClient();
  const owner = await createOwner("wt-owner", `Worker Tasks Co ${suffix}`);
  const ownerClient = anonClient();
  await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const worker = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      employment_type: "permanent",
      start_date: "2024-03-03",
      staff_id: `WT-${suffix.slice(0, 4)}`,
      first_name: "Peter",
      last_name: "Ade",
    })
    .select("id")
    .single();
  expect(worker.error).toBeNull();
  const project = await ownerClient.rpc("save_project", {
    p_organisation_id: owner.orgId,
    p_name: "Store clean-up",
    p_project_type: "internal",
    p_kind: "physical",
    p_status: "active",
  });
  expect(project.error).toBeNull();
  const projectId = String((project.data as { id: string }).id);
  const task = await ownerClient.rpc("save_project_task", {
    p_organisation_id: owner.orgId,
    p_project_id: projectId,
    p_title: "Sort the shelves",
    p_assignee_worker_id: worker.data!.id,
  });
  expect(task.error).toBeNull();
  const taskId = String((task.data as { id: string }).id);
  // A checklist item left from Advanced (written by the table owner, as set-up).
  const db = await pgClient();
  try {
    await db.query(
      `insert into public.project_task_checklist_items (organisation_id, project_id, task_id, label, position)
       values ($1, $2, $3, 'Bin the broken boxes', 1)`,
      [owner.orgId, projectId, taskId],
    );
  } finally {
    await db.end();
  }
  const invite = await ownerClient.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [worker.data!.id],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();

  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto(`/m/invite/${invite.data![0]!.token}`);
  await page.getByLabel("New PIN").fill(PIN);
  await page.getByLabel("Type the PIN again").fill(PIN);
  await page.getByRole("checkbox", { name: /I have read this/ }).check();
  await page.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(page).toHaveURL(/\/m$/, NAV);

  await page.goto("/m/tasks");
  const card = page.getByTestId("worker-task").filter({ hasText: "Sort the shelves" });
  await expect(card).toContainText("No due date", NAV);
  await expectNoHorizontalScroll(page);
  await card.getByRole("button", { name: /Bin the broken boxes: not done, tick/ }).click();
  await expect(
    card.getByRole("button", { name: /Bin the broken boxes: done, untick/ }),
  ).toBeVisible(NAV);
  await card.getByTestId("my-task-done").click();
  await expect(async () => {
    await page.reload();
    await expect(
      page.getByTestId("worker-task").filter({ hasText: "Sort the shelves" }),
    ).toContainText("Done", { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await context.close();
});
