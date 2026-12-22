import { expect, test, type Page } from "@playwright/test";

import { adminClient } from "../rls/helpers/supabase";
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

/**
 * Slice 12.6: on a phone, an owner puts Warehouse under Operations in Settings > Departments; the
 * People filter for Operations then shows the people in both, each with department and site side by
 * side, on a phone and on a desktop.
 */
test("a department sits under another and its filter includes everyone underneath", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const suffix = uniqueSuffix();
  const owner = await createOwner("dept-levels", `Levels ${suffix}`);
  const admin = adminClient();
  const departments = await admin
    .from("departments")
    .insert(
      ["Operations", "Warehouse", "Dispatch", "Accounts"].map((name) => ({
        organisation_id: owner.orgId,
        name,
      })),
    )
    .select("id, name");
  expect(departments.error).toBeNull();
  const idOf = (name: string) => departments.data!.find((d) => d.name === name)!.id;
  const nested = await admin
    .from("departments")
    .update({ parent_id: idOf("Warehouse") })
    .eq("id", idOf("Dispatch"));
  expect(nested.error).toBeNull();
  const workers = await admin.from("workers").insert(
    ["Operations", "Warehouse", "Dispatch", "Accounts"].map((name, i) => ({
      organisation_id: owner.orgId,
      staff_id: `DL-${i + 1}-${suffix.slice(0, 4)}`,
      first_name: "Ada",
      last_name: `${name}${suffix}`,
      department_id: idOf(name),
      employment_type: "permanent" as const,
      start_date: "2025-01-06",
    })),
  );
  expect(workers.error).toBeNull();

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, NAV);
  await page.goto("/app/settings/departments");
  const warehouse = page.getByRole("form", { name: "Department Warehouse" });
  const under = warehouse.getByLabel("Sits under", { exact: true });
  await expect(under).toBeVisible(NAV);
  await expectNoHorizontalScroll(page);
  // Never itself or one under it.
  await expect(under.getByRole("option", { includeHidden: true })).toHaveText([
    "Nothing, it's at the top",
    "Accounts",
    "Operations",
  ]);
  await under.selectOption({ label: "Operations" });
  await warehouse.getByRole("button", { name: "Save" }).click();
  await expect(warehouse.getByRole("status")).toHaveText("Saved", NAV);
  // The tree is now 3 levels deep, and Operations counts everyone underneath.
  await expect(page.getByRole("form", { name: "Department Operations" })).toContainText(
    "1 employee · 3 employees with those under it",
    NAV,
  );
  const inTree = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("form", { name: /^Department / }) });
  await expect(inTree).toHaveCount(4);
  for (const [i, [name, level]] of [
    ["Accounts", "1"],
    ["Operations", "1"],
    ["Warehouse", "2"],
    ["Dispatch", "3"],
  ].entries()) {
    const item = inTree.nth(i);
    await expect(item).toHaveAttribute("data-level", level!);
    await expect(item.getByRole("form", { name: `Department ${name}` })).toBeVisible();
  }
  await expectNoHorizontalScroll(page);

  await page.goto(`/app/people?dept=${idOf("Operations")}`);
  const table = page.getByRole("table", { name: "Employees" });
  await expect(table.locator("tbody tr")).toHaveCount(3, NAV);
  await expect(table).not.toContainText(`Accounts${suffix}`);
  await expect(table.getByRole("row", { name: new RegExp(`Dispatch${suffix}`) })).toContainText(
    "Operations > Warehouse",
  );
  await expectNoHorizontalScroll(page);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/app/people?dept=${idOf("Warehouse")}`);
  await expect(table.locator("tbody tr")).toHaveCount(2, NAV);
  const headers = table.getByRole("columnheader");
  await expect(headers.nth(2)).toHaveText("Department");
  await expect(headers.nth(3)).toHaveText("Site");
  await expectNoHorizontalScroll(page);
});
