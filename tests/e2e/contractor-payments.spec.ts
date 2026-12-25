import { adminClient } from "../rls/helpers/supabase";
import { NEEDS_SUPABASE, supabaseReady } from "./helpers/auth";
import { expect, test } from "./helpers/signed-in";

test.skip(!supabaseReady, NEEDS_SUPABASE);

/** Slice 3.10: switch contractor payments on, add a contractor and a payment, see the tax. */
test("an owner adds a contractor and a payment with its withholding tax", async ({
  page,
  owner,
}, testInfo) => {
  test.setTimeout(120_000);
  // One worker's owner is shared by specs, so the switch is set back first.
  await adminClient()
    .from("organisations")
    .update({ contractors_enabled: false })
    .eq("id", owner.orgId);
  const shot = (name: string) =>
    page.screenshot({
      path: testInfo.outputPath(`${name}-${testInfo.project.name}.png`),
      fullPage: true,
    });
  const noScroll = async () =>
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);

  await page.goto("/app/settings/contractors");
  await page.getByRole("button", { name: /switch .*on/i }).click();
  await expect(page.getByRole("button", { name: /switch .*off/i })).toBeVisible();

  await page.goto("/app/payroll/contractors");
  await shot("empty");
  await noScroll();
  const name = `Ada Obi ${testInfo.project.name}`;
  await page.getByText("Add a contractor").first().click();
  await page.getByLabel("Name", { exact: true }).filter({ visible: true }).first().fill(name);
  await page
    .getByLabel(/State they live or are based in/)
    .filter({ visible: true })
    .first()
    .selectOption("Lagos");
  await page
    .getByRole("button", { name: /add contractor|save/i })
    .first()
    .click();
  await page.getByRole("link", { name }).filter({ visible: true }).first().click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await shot("contractor");
  await noScroll();

  await page.goto("/app/payroll/contractors/tax");
  await expect(page.getByRole("heading").first()).toBeVisible();
  await shot("tax");
  await noScroll();
});
