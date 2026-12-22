/**
 * Slice 13.14 in the browser: one person, two companies, two tabs. The tab that wasn't switched
 * never mixes the two, and a save pressed on it goes to the company it shows, or nowhere.
 * (The rules: tests/unit/company-tab.test.ts.)
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  addMembership,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
  type TestOwner,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const switcher = (page: Page) => page.getByTestId("org-switcher").filter({ visible: true });
const note = (page: Page) => page.getByTestId("company-note").filter({ visible: true });

/** Two tabs on company A; the second then switches to B. */
async function twoTabs(page: Page): Promise<{ a: TestOwner; b: TestOwner; second: Page }> {
  const s = uniqueSuffix();
  const a = await createOwner("tabs-a", `Alpha Guards ${s}`);
  const b = await createOwner("tabs-b", `Beta Clean ${s}`);
  await addMembership(b.orgId, a.userId, "owner");
  await signInViaUi(page, a.email, a.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await expect(switcher(page)).toContainText(a.orgName);
  await page.goto("/app/settings/departments");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const second = await page.context().newPage();
  await second.goto("/app");
  await switchTo(second, b);
  return { a, b, second };
}

async function switchTo(page: Page, to: TestOwner) {
  await switcher(page).click();
  await page.getByRole("menuitemradio", { name: new RegExp(to.orgName) }).click();
  await expect(switcher(page)).toContainText(to.orgName, { timeout: 15_000 });
}

/** The tab being used again. */
const use = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));

async function departmentsNamed(name: string): Promise<string[]> {
  const { data, error } = await adminClient()
    .from("departments")
    .select("organisation_id")
    .eq("name", name);
  expect(error).toBeNull();
  return (data ?? []).map((d) => d.organisation_id);
}

test("a save on the tab left behind waits, keeps what was typed, and goes to its own company", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { a, b, second } = await twoTabs(page);
  const name = `Night patrol ${uniqueSuffix()}`;
  const field = page.getByRole("textbox", { name: "New department" }).first();
  await field.fill(name);
  await use(page);
  await expect(note(page)).toContainText(`This page is for ${a.orgName}`);
  await expect(note(page)).toContainText(`You're now in ${b.orgName}`);
  await expect(field).toHaveValue(name);

  await page.getByRole("button", { name: "Add department" }).click();
  const stop = page.getByTestId("company-stop");
  await expect(stop).toContainText(`Switch back to ${a.orgName} to save this`);
  expect(await departmentsNamed(name)).toEqual([]);
  await stop.getByRole("button", { name: `Switch back to ${a.orgName}` }).click();
  await expect(stop).toBeHidden();
  await expect.poll(() => departmentsNamed(name)).toEqual([a.orgId]);
  await expect(switcher(page)).toContainText(a.orgName);
  await expect(note(page)).toHaveCount(0);

  // Now the other tab is the one behind.
  await use(second);
  await expect(note(second)).toContainText(`This page is for ${b.orgName}`);
  await second.getByRole("button", { name: `Go to ${a.orgName}` }).click();
  await expect(switcher(second)).toContainText(a.orgName, { timeout: 15_000 });
  await expect(note(second)).toHaveCount(0);
});

test("a choice made before the readable copy existed is covered from the next page", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { b, second } = await twoTabs(page);
  const context = page.context();
  await context.clearCookies({ name: "mo_org_open" });
  await second.goto("/app/settings");
  await expect(switcher(second)).toContainText(b.orgName);
  expect((await context.cookies()).find((c) => c.name === "mo_org_open")?.value).toBe(b.orgId);
  await use(page);
  await expect(note(page)).toContainText(`You're now in ${b.orgName}`);
});

test("a save the person gives up on is never sent", async ({ page }) => {
  test.setTimeout(90_000);
  const { a, b } = await twoTabs(page);
  const name = `Day patrol ${uniqueSuffix()}`;
  await page.getByRole("textbox", { name: "New department" }).first().fill(name);
  await page.getByRole("button", { name: "Add department" }).click();
  const stop = page.getByTestId("company-stop");
  await expect(stop).toContainText(`This page is for ${a.orgName}`);
  await stop.getByRole("button", { name: `Go to ${b.orgName}` }).click();
  await expect(switcher(page)).toContainText(b.orgName, { timeout: 15_000 });
  expect(await departmentsNamed(name)).toEqual([]);
});

test("minutes later, switching back doesn't save by itself", async ({ page }) => {
  test.setTimeout(90_000);
  await page.clock.install();
  const { a } = await twoTabs(page);
  const name = `Late patrol ${uniqueSuffix()}`;
  const field = page.getByRole("textbox", { name: "New department" }).first();
  await field.fill(name);
  await page.getByRole("button", { name: "Add department" }).click();
  const stop = page.getByTestId("company-stop");
  await expect(stop).toBeVisible();
  await page.clock.fastForward("05:00");
  await stop.getByRole("button", { name: `Switch back to ${a.orgName}` }).click();
  await expect(note(page)).toContainText("Not saved yet: press save again.");
  await expect(field).toHaveValue(name);
  expect(await departmentsNamed(name)).toEqual([]);
  await page.getByRole("button", { name: "Add department" }).click();
  await expect.poll(() => departmentsNamed(name)).toEqual([a.orgId]);
});

/** The browser's own check is made blind: its cookie says A while the server has B. */
const blind = (page: Page, a: TestOwner) =>
  page.context().addCookies([{ name: "mo_org_open", value: a.orgId, url: page.url() }]);

test("the server stops it when the tab couldn't tell, and the save goes on once", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { a, b } = await twoTabs(page);
  await blind(page, a);
  const name = `Server stop ${uniqueSuffix()}`;
  await page.getByRole("textbox", { name: "New department" }).first().fill(name);
  await page.getByRole("button", { name: "Add department" }).click();
  const stop = page.getByTestId("company-stop");
  await expect(stop).toContainText(`You're now in ${b.orgName}`);
  expect(await departmentsNamed(name)).toEqual([]);
  await stop.getByRole("button", { name: `Switch back to ${a.orgName}` }).click();
  await expect(stop).toBeHidden();
  await expect.poll(() => departmentsNamed(name)).toEqual([a.orgId]);
});

test("the action itself refuses when neither the tab nor the proxy did", async ({ page }) => {
  test.setTimeout(90_000);
  const { a } = await twoTabs(page);
  await blind(page, a);
  await page.route("**/app/settings/departments", async (route) => {
    const request = route.request();
    await route.continue(
      request.method() === "POST"
        ? { headers: { ...request.headers(), "x-mo-company-ask-session": "1" } }
        : {},
    );
  });
  const name = `Action stop ${uniqueSuffix()}`;
  await page.getByRole("textbox", { name: "New department" }).first().fill(name);
  await page.getByRole("button", { name: "Add department" }).click();
  await expect(page.getByText("Nothing was saved. Reload the page")).toBeVisible();
  expect(await departmentsNamed(name)).toEqual([]);
});

test("following a link, then Back, never mixes the two companies", async ({ page }) => {
  test.setTimeout(90_000);
  const { a, b } = await twoTabs(page);
  const both = async () => {
    await expect(switcher(page)).toContainText(b.orgName, { timeout: 15_000 });
    await expect(page.locator("main")).not.toContainText(`This page is for ${a.orgName}`);
  };
  await page.locator('main a[href="/app/settings"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/app\/settings$/);
  await both();
  await expect(note(page)).toContainText(`You switched to ${b.orgName}`);
  await page.goBack();
  await expect(page).toHaveURL(/\/app\/settings\/departments$/);
  await both();
});
