/**
 * Slice 7.3: an owner logs an overhead cost, sets the company's overhead rule to headcount from
 * this month on Settings > Overhead, sees the version in force, then sees the month's overhead on
 * the Overhead page, not shared because no client site has anyone with approved days yet. Works
 * at 1440px and 390px.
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
  if (overflow > 0) {
    // Name the elements that stick out, so a failure says what to fix.
    const wide = await page.evaluate(() => {
      const root = document.documentElement;
      const over = () => root.scrollWidth - root.clientWidth;
      const found: string[] = [];
      for (const el of Array.from(document.querySelectorAll("body *"))) {
        if (!(el instanceof HTMLElement || el instanceof SVGElement)) continue;
        const before = el.style.display;
        el.style.display = "none";
        const fixed = over() <= 0;
        el.style.display = before;
        if (fixed) {
          const r = el.getBoundingClientRect();
          found.push(
            `${el.tagName.toLowerCase()}.${String(el.getAttribute("class") ?? "").slice(0, 100)} text=${(el.textContent ?? "").slice(0, 40)} left=${Math.round(r.left)} right=${Math.round(r.right)} sw=${el.scrollWidth} cw=${el.clientWidth}`,
          );
        }
      }
      return found.slice(-6);
    });
    console.log(`Overflow ${overflow}px:\n${wide.join("\n")}`);
  }
  expect(overflow).toBeLessThanOrEqual(0);
}

test("an owner sets the overhead rule and sees the month's overhead", async ({ page }) => {
  const owner = await createOwner("overhead-owner", `Bright Halls ${uniqueSuffix()}`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/costs");
  await page.getByRole("button", { name: "Add the suggested categories" }).click();
  const form = page.getByRole("form", { name: "Log a cost" });
  await expect(form.getByLabel("Category")).toBeVisible();
  await form.getByLabel("Category").selectOption({ label: "Utilities (overhead)" });
  await form.getByLabel("Amount (₦)").fill("12,500.50");
  await form.getByLabel("What it was").fill("Diesel for the office generator");
  await form.getByRole("button", { name: "Log the cost" }).click();
  await expect(form.getByTestId("cost-logged")).toBeVisible({ timeout: 15_000 });

  await page.goto("/app/settings");
  await page.getByRole("link", { name: /Overhead/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Overhead" })).toBeVisible();
  await expect(page.getByTestId("overhead-no-rules")).toBeVisible();
  const rule = page.getByRole("form", { name: "Overhead rule" });
  await rule.getByLabel("Share by").selectOption({ label: "Headcount" });
  await rule.getByRole("button", { name: "Save rule" }).click();
  // The save revalidates the page: wait for the version list, not the message.
  const versions = page.getByRole("table");
  await expect(versions).toContainText("Headcount", { timeout: 15_000 });
  await expect(versions).toContainText("In force");
  await expect(page.getByRole("heading", { level: 1, name: "Overhead" })).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.getByRole("link", { name: "See the shares by site" }).click();
  await expect(page).toHaveURL(/\/app\/revenue\/overhead/);
  await expect(page.getByTestId("overhead-unallocated")).toContainText("₦12,500.50 is not shared");
  await expect(
    page.getByText("No client site has approved hours or revenue this month."),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.setViewportSize({ width: 390, height: 900 });
  await page.reload();
  await expect(page.getByTestId("overhead-unallocated")).toBeVisible();
  await expectNoHorizontalScroll(page);
});
