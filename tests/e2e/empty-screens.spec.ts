/**
 * Slice 11.3: a list page with nothing on it says what goes there, offers the obvious first step
 * to a role that may take it (and says who can to one that may not), and links to its help page.
 * Runs at 390px and 1440px through the Playwright projects. Uses auto-waiting assertions only.
 */
import { expect, test, type Page } from "@playwright/test";

import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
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

test("a new company's empty People and Clients pages offer a first step and a Help link", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const owner = await createOwner("empty-owner", `Kola Guarding ${uniqueSuffix()}`);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/people");
  const people = page.getByTestId("empty-state-actions");
  await expect(
    page.getByText("No people yet. Import a staff list to add your team."),
  ).toBeVisible();
  await expect(people.getByRole("link", { name: "Add an employee" })).toHaveAttribute(
    "href",
    "/app/people/new",
  );
  await expect(people.getByRole("link", { name: "Import a file" })).toHaveAttribute(
    "href",
    "/app/people/import",
  );
  await expect(page.getByTestId("empty-state-help")).toHaveAttribute(
    "href",
    "/app/help/add-people",
  );
  await expectNoHorizontalScroll(page);

  await page.goto("/app/clients");
  await expect(page.getByText("No clients yet.")).toBeVisible();
  await expect(
    page.getByTestId("empty-state-actions").getByRole("link", { name: "Add client" }),
  ).toBeVisible();
  await expect(page.getByTestId("empty-state-help")).toHaveAttribute(
    "href",
    "/app/help/clients-and-contracts",
  );
  await expectNoHorizontalScroll(page);

  // The Help link opens the page it names.
  await page.getByTestId("empty-state-help").click();
  await expect(page).toHaveURL(/\/app\/help\/clients-and-contracts$/);
});

test("a role that may not add people is told who can, with no button", async ({ browser }) => {
  test.setTimeout(120_000);
  const owner = await createOwner("empty-owner2", `Kola Guarding ${uniqueSuffix()}`);
  const ops = await createAccount("empty-ops", "Obinna Okafor");
  await addMembership(owner.orgId, ops.userId, "ops_manager");

  const page = await (await browser.newContext()).newPage();
  await signInViaUi(page, ops.email, ops.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/people");
  await expect(page.getByText("Ask an owner or HR to add people.")).toBeVisible();
  await expect(page.getByTestId("empty-state-actions")).toHaveCount(0);
  await expect(page.getByTestId("empty-state-help")).toHaveAttribute(
    "href",
    "/app/help/add-people",
  );
  await expectNoHorizontalScroll(page);
});
