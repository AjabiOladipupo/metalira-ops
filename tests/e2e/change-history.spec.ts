/**
 * Slice 2.6b: Settings > Change history at 390px and 1440px: a change reads in plain words, the filters and
 * the person's own link narrow it, the download is a CSV that lands in the history itself, and an admin
 * sees no pay.
 */
import { readFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";

import { adminClient, anonClient } from "../rls/helpers/supabase";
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

const NAV = { timeout: 20_000 };
const lines = (page: Page) => page.getByTestId("history-line").filter({ visible: true });

test("an owner finds a change, opens it for one person and downloads the list; an admin sees no pay", async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.setTimeout(150_000);
  const picture = async (on: Page, name: string) => {
    const folder = process.env.PICTURES;
    if (folder)
      await on.screenshot({ path: `${folder}/${name}-${info.project.name}.png`, fullPage: true });
  };
  const owner = await createOwner("history", `History ${uniqueSuffix()}`);
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const one = async <T>(ask: PromiseLike<{ data: T; error: unknown }>): Promise<NonNullable<T>> => {
    const { data, error } = await ask;
    expect(error).toBeNull();
    return data!;
  };
  const org = owner.orgId;
  const department = (name: string) =>
    one(client.from("departments").insert({ organisation_id: org, name }).select("id").single());
  const night = await department("Night team");
  const day = await department("Day team");
  // Added by the secret key ("The app"), changed by the owner.
  const add = (first: string) =>
    one(
      adminClient()
        .from("workers")
        .insert({
          organisation_id: org,
          employment_type: "permanent",
          start_date: "2024-03-04",
          staff_id: `CH-${uniqueSuffix().slice(0, 5)}`,
          first_name: first,
          last_name: "Bello",
          department_id: night.id,
        })
        .select("id")
        .single(),
    );
  const musa = await add("Musa");
  await add("Chidi");
  const change = (values: { department_id: string } | { phone: string }) =>
    one(client.from("workers").update(values).eq("id", musa.id).select("id"));
  await change({ department_id: day.id });
  await change({ phone: "08031234567" });
  await one(
    client
      .from("pay_rates")
      .insert({
        organisation_id: org,
        worker_id: musa.id,
        pay_type: "monthly",
        effective_from: "2024-03-04",
        basic_kobo: 12_345_600,
        housing_kobo: 0,
        transport_kobo: 0,
        other_allowances_kobo: 0,
      })
      .select("id"),
  );

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/settings");
  await page.getByRole("link", { name: /Change history/ }).click();
  await expect(page).toHaveURL(/\/app\/settings\/history$/, NAV);
  await expect(
    lines(page).filter({ hasText: "Musa Bello's department from Night team to Day team" }),
  ).toHaveCount(1, NAV);
  // A private detail is named, never shown.
  await expect(lines(page).filter({ hasText: /Phone:\s*changed/ })).toHaveCount(1);
  await expect(page.locator("body")).not.toContainText("08031234567");
  await expect(lines(page).filter({ hasText: "set someone's pay" })).toContainText("₦123,456.00");
  // The page never scrolls sideways.
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await picture(page, "history");

  // From the person's page.
  await page.goto(`/app/people/${musa.id}?tab=more`);
  const link = page.getByRole("link", { name: "History", exact: true }).filter({ visible: true });
  await expect(link).toBeVisible(NAV);
  await picture(page, "person-more");
  await link.click();
  await expect(page).toHaveURL(new RegExp(`person=${musa.id}`), NAV);
  await expect(lines(page).filter({ hasText: "Musa" }).first()).toBeVisible(NAV);
  await expect(lines(page).filter({ hasText: "Chidi" })).toHaveCount(0);
  await picture(page, "one-person");

  // A name typed that is one person's opens theirs; one that fits two asks which.
  await page.goto("/app/settings/history?q=chidi");
  await expect(page).toHaveURL(/person=/, NAV);
  await page.goto("/app/settings/history?q=bello");
  await expect(page.getByRole("heading", { name: "Which person?" })).toBeVisible(NAV);
  await picture(page, "which-person");

  // By kind, then the file.
  await page.goto("/app/settings/history?kind=payroll");
  await expect(lines(page)).toHaveCount(1, NAV);
  await expect(async () => {
    const [file] = await Promise.all([
      page.waitForEvent("download", { timeout: 5_000 }),
      page.getByRole("button", { name: "Download CSV" }).click({ timeout: 3_000 }),
    ]);
    const csv = await readFile((await file.path())!, "utf8");
    expect(csv).toContain("When,Who,How,What they did");
    expect(csv).toContain("set someone's pay");
    expect(csv).not.toContain("department");
  }).toPass(NAV);
  await page.goto("/app/settings/history?kind=files");
  await expect(lines(page).first()).toContainText("downloaded the change history", NAV);

  // An admin: the same change, no pay.
  const admin = await createAccount("history-admin", "Ada Obi");
  await addMembership(org, admin.userId, "admin");
  const context = await browser.newContext({
    baseURL,
    viewport: page.viewportSize() ?? undefined,
  });
  try {
    const ada = await context.newPage();
    await signInViaUi(ada, admin.email, admin.password);
    await expect(ada).toHaveURL(/\/app/, NAV);
    await ada.goto("/app/settings/history");
    await expect(lines(ada).filter({ hasText: "from Night team to Day team" })).toHaveCount(1, NAV);
    await expect(ada.locator("body")).not.toContainText("₦123,456.00");
    await expect(lines(ada).filter({ hasText: "set someone's pay" })).toHaveCount(0);
    await picture(ada, "admin");
    await ada.goto("/app/settings/history?kind=payroll");
    await expect(ada.getByText("No changes fit these filters.")).toBeVisible(NAV);
    await picture(ada, "none");
  } finally {
    await context.close();
  }
});
