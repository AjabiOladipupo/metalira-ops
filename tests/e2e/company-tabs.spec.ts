/**
 * Slices 13.14 and 13.15 in the browser: one person, two companies, two tabs. The tab that wasn't
 * switched never mixes the two, and nothing pressed on it is saved, whether the page or only the
 * server stops it. (The rules: tests/unit/company-tab.test.ts and company-check.test.ts.)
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
import { hideOpenCompany } from "./helpers/company-tab";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const switcher = (page: Page) => page.getByTestId("org-switcher").filter({ visible: true });
const note = (page: Page) => page.getByTestId("company-note").filter({ visible: true });

/** Two tabs on company A; the second then switches to B. */
async function twoTabs(
  page: Page,
  first = "/app/settings/departments",
): Promise<{ a: TestOwner; b: TestOwner; second: Page }> {
  const s = uniqueSuffix();
  const a = await createOwner("tabs-a", `Alpha Guards ${s}`);
  const b = await createOwner("tabs-b", `Beta Clean ${s}`);
  await addMembership(b.orgId, a.userId, "owner");
  await signInViaUi(page, a.email, a.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await expect(switcher(page)).toContainText(a.orgName);
  await page.goto(first);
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

const newDepartment = (page: Page) =>
  page.getByRole("textbox", { name: "New department" }).filter({ visible: true }).first();
const save = (page: Page) => page.getByRole("button", { name: "Add department" }).click();
const stop = (page: Page) => page.getByTestId("company-stop");

test("a form on the tab left behind is stopped, keeps what was typed, and saves nothing by itself", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { a, b, second } = await twoTabs(page);
  const name = `Night patrol ${uniqueSuffix()}`;
  await newDepartment(page).fill(name);
  await use(page);
  await expect(note(page)).toContainText(`This page is for ${a.orgName}`);
  await expect(note(page)).toContainText(`You're now in ${b.orgName}`);

  // The bell would read the other company's list, or draw this page again for it: it asks nothing.
  const asked: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/app/today") asked.push(r.url());
  });
  await page.getByTestId("today-bell").click();
  await expect(page.getByTestId("bell-panel")).toContainText("Try again");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("bell-panel")).toHaveCount(0);
  await expect(switcher(page)).toContainText(a.orgName);
  expect(asked).toEqual([]);

  await save(page);
  await expect(stop(page)).toContainText("Nothing was saved");
  await stop(page)
    .getByRole("button", { name: `Switch back to ${a.orgName}` })
    .click();
  await expect(stop(page)).toBeHidden();
  await expect(note(page)).toContainText("Nothing was saved yet: check it and press save again.");
  await expect(newDepartment(page)).toHaveValue(name);
  expect(await departmentsNamed(name)).toEqual([]);

  await save(page);
  await expect.poll(() => departmentsNamed(name)).toEqual([a.orgId]);

  // Now the other tab is the one behind.
  await use(second);
  await expect(note(second)).toContainText(`This page is for ${b.orgName}`);
  await second.getByRole("button", { name: `Go to ${a.orgName}` }).click();
  await expect(switcher(second)).toContainText(a.orgName, { timeout: 15_000 });
  await expect(note(second)).toHaveCount(0);
});

test("a button's action is refused by the server, and Sign out still works", async ({ page }) => {
  test.setTimeout(90_000);
  const { a, b } = await twoTabs(page, "/app/settings/company");
  const modes = async () => {
    const { data } = await adminClient()
      .from("organisations")
      .select("app_mode")
      .in("id", [a.orgId, b.orgId]);
    return (data ?? []).map((o) => o.app_mode);
  };
  expect(await modes()).toEqual(["full", "full"]);
  await page.getByTestId("app-mode-simple").click();
  await expect(stop(page)).toContainText("Nothing was saved");
  await page.keyboard.press("Escape");
  await expect(stop(page)).toBeHidden();
  await expect(page.getByText("This page is for another company")).toBeVisible();
  await expect(page.getByTestId("app-mode-full")).toHaveAttribute("aria-checked", "true");
  expect(await modes()).toEqual(["full", "full"]);

  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in/, { timeout: 15_000 });
});

test("the server alone refuses when the page can't tell", async ({ page }) => {
  test.setTimeout(90_000);
  await hideOpenCompany(page);
  await twoTabs(page);
  const name = `Server stop ${uniqueSuffix()}`;
  await newDepartment(page).fill(name);
  await save(page);
  await expect(page.getByText("This page is for another company")).toBeVisible();
  await expect(stop(page)).toHaveCount(0);
  expect(await departmentsNamed(name)).toEqual([]);
});

test("a company joined in another tab counts as another company", async ({ page }) => {
  test.setTimeout(90_000);
  const { a, second } = await twoTabs(page);
  const c = await createOwner("tabs-c", `Coastal Care ${uniqueSuffix()}`);
  await addMembership(c.orgId, a.userId, "owner");
  await second.reload();
  await switchTo(second, c);
  // This tab has never heard of C: it is drawn again once, for C, and says so.
  await use(page);
  await expect(switcher(page)).toContainText(c.orgName, { timeout: 15_000 });
  await expect(note(page)).toContainText(`You switched to ${c.orgName}`);
});

test("following a link, then Back, then two quick switches never mix the companies", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { a, b, second } = await twoTabs(page);
  await page.locator('main a[href="/app/settings"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/app\/settings$/);
  await expect(switcher(page)).toContainText(b.orgName, { timeout: 15_000 });
  await expect(note(page)).toContainText(`You switched to ${b.orgName}`);
  await page.goBack();
  await expect(page).toHaveURL(/\/app\/settings\/departments$/);
  await expect(switcher(page)).toContainText(b.orgName, { timeout: 15_000 });
  await expect(page.locator("main")).not.toContainText(`This page is for ${a.orgName}`);

  // The other tab goes to A and straight back to B: this tab is right again, and saves to B.
  await switchTo(second, a);
  await use(page);
  await expect(note(page)).toContainText(`This page is for ${b.orgName}`);
  await switchTo(second, b);
  await use(page);
  await expect(page.locator("main")).not.toContainText("nothing can be saved here");
  const name = `Quick switch ${uniqueSuffix()}`;
  await newDepartment(page).fill(name);
  await save(page);
  await expect.poll(() => departmentsNamed(name)).toEqual([b.orgId]);
});
