import { expect, type Page } from "@playwright/test";

/**
 * Wait until the first-day form (slice 11.5) has hydrated. The form is server-rendered and React
 * resets radio state while it hydrates, so an answer clicked earlier can be undone (the 390px run
 * hydrates slowest). `data-ready` turns "true" once the page is interactive.
 */
export async function startFormReady(page: Page): Promise<void> {
  await expect(page.getByTestId("start-form")).toHaveAttribute("data-ready", "true", {
    timeout: 30_000,
  });
}

/**
 * Choose a radio answer on the first-day form by clicking its visible card, then check it took.
 * The inputs are visually hidden, so the card (the label) is what a person clicks; Playwright
 * scrolls it into view and waits until nothing covers it. Retried as a block so a click lost to a
 * late re-render is tried again.
 */
export async function pickStartAnswer(
  page: Page,
  answer: string | RegExp,
  within?: { group: string },
): Promise<void> {
  const scope = within ? page.getByRole("group", { name: within.group }) : page;
  const radio = scope.getByRole("radio", { name: answer });
  // A `has` locator is queried from inside each label, so it must not repeat the group: use a bare
  // radio locator there (the label is already inside the scope).
  const insideLabel = page.getByRole("radio", { name: answer });
  await expect(async () => {
    await scope.locator("label").filter({ has: insideLabel }).click({ timeout: 5_000 });
    await expect(radio).toBeChecked({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}
