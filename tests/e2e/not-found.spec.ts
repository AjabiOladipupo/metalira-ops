import { expect, test } from "@playwright/test";

/**
 * The 404 page (src/app/not-found.tsx): any unknown URL, signed in or not, answers 404 with the
 * branded page, including unknown paths under /admin. Runs at 390px and 1440px.
 */
for (const path of ["/this-page-does-not-exist", "/admin/this-page-does-not-exist"]) {
  test(`${path} shows the page not found screen`, async ({ page }) => {
    const response = await page.goto(path);
    expect(response?.status()).toBe(404);

    await expect(page).toHaveTitle("Page not found · Metalira Ops");
    await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute("content", /noindex/);
    await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    await expect(page.getByText("The link may be old, or the page has moved.")).toBeVisible();
    await expect(page.locator('svg[data-illustration="not-found"]')).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to the dashboard" })).toHaveAttribute(
      "href",
      "/app",
    );
    await expect(page.getByRole("link", { name: "Go to the home page" })).toHaveAttribute(
      "href",
      "/",
    );

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

test("the home page link leaves the 404 page", async ({ page }) => {
  await page.goto("/this-page-does-not-exist");
  await page.getByRole("link", { name: "Go to the home page" }).click();
  await expect(page).toHaveURL(/\/$/);
});
