/**
 * Slice 12.5, your own words (docs/PHASE_12.md "12.5"), at 390px and 1440px: a shop picks "outlet"
 * and "staff" in Settings and its menu, Home, the checklist, the People and premises pages and the
 * phone app follow. A security company that picks nothing reads what it read before, and one
 * company's words never reach another.
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient, anonClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  addMembership,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";
import { pickStartAnswer, startFormReady } from "./helpers/setup";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 20_000 };
const PIN = "482913";

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

const heading = (page: Page) =>
  page.getByRole("heading", { level: 1 }).filter({ visible: true }).first();

/** The top bar's search says the company's words too (it sits outside every page). */
const search = (page: Page) => page.getByRole("searchbox", { name: "Search" });

/** The menu: the sidebar on desktop, the menu sheet on a phone. */
async function inMenu(page: Page, check: (menu: ReturnType<Page["getByRole"]>) => Promise<void>) {
  if ((page.viewportSize()?.width ?? 0) < 1024) {
    const dialog = page.getByRole("dialog", { name: "Menu" });
    await expect(async () => {
      await page.getByRole("button", { name: "Open menu" }).click({ timeout: 2_000 });
      await expect(dialog).toBeVisible({ timeout: 2_000 });
    }).toPass(NAV);
    await check(dialog.getByRole("navigation", { name: "Main" }));
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    return;
  }
  await check(page.getByRole("navigation", { name: "Main" }).filter({ visible: true }));
}

test("a shop picks outlet and staff, and its screens and phone app say so", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("words-shop", `Suya Kitchens ${suffix}`, { setupDone: false });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app\/setup\/start$/, NAV);
  await startFormReady(page);
  await page.getByRole("combobox", { name: "Head office state" }).selectOption("Lagos");
  await pickStartAnswer(page, /^Shop or retail/);
  await pickStartAnswer(page, "11 to 50");
  await pickStartAnswer(page, /^No/, { group: "Do you do work for other organisations?" });
  await pickStartAnswer(page, "Yes", { group: "Do you run payroll here?" });
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/app$/, { timeout: 30_000 });

  // Before: the app's own words, and one link to choose others.
  const checklist = page.getByTestId("setup-checklist").filter({ visible: true });
  await expect(checklist.getByTestId("setup-item-site")).toContainText(
    "Add your first branch",
    NAV,
  );
  await checklist.getByTestId("setup-words").getByRole("link").click();
  await expect(page).toHaveURL(/\/app\/settings\/company/, NAV);

  // Settings offers the pair for a shop; nothing is chosen until the owner says so.
  const form = page.getByTestId("words-form").filter({ visible: true });
  await expect(form.getByTestId("place-word-default")).toHaveAttribute("aria-checked", "true", NAV);
  await expect(async () => {
    await form.getByTestId("words-use-suggestion").click({ timeout: 2_000 });
    await expect(form.getByTestId("place-word-outlet")).toHaveAttribute("aria-checked", "true", {
      timeout: 2_000,
    });
  }).toPass(NAV);
  await expect(form.getByTestId("words-saved")).toContainText("Saved.", NAV);
  await expect(form.getByTestId("people-word-staff")).toHaveAttribute("aria-checked", "true");
  await expectNoHorizontalScroll(page);

  // Home and its checklist.
  await page.goto("/app");
  await expect(checklist.getByTestId("setup-item-site")).toContainText(
    "Add your first outlet",
    NAV,
  );
  await expect(checklist.getByTestId("setup-words")).toHaveCount(0);
  await expect(search(page)).toHaveAttribute("placeholder", "Search staff, outlets, invoices", NAV);
  await expect(checklist.getByText(/\bbranch/i).filter({ visible: true })).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  // The premises page, its title, form and button.
  await checklist.getByRole("link", { name: "Start Add your first outlet" }).click();
  await expect(page).toHaveURL(/\/app\/settings\/offices\/new$/, NAV);
  await expect(heading(page)).toHaveText("Add an outlet", NAV);
  await expect(page).toHaveTitle(/^Add an outlet/);
  await page.getByRole("textbox", { name: "Outlet name" }).fill("Yaba");
  await page.getByRole("button", { name: "Add outlet" }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/app\/settings\/offices\/[0-9a-f-]{36}/, NAV);
  const siteId = /offices\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.goto("/app/settings/offices");
  await expect(heading(page)).toHaveText("Your outlets", NAV);
  await expectNoHorizontalScroll(page);

  // The people word.
  await page.goto("/app/people/new");
  await expect(heading(page)).toHaveText("Add staff member", NAV);
  await expectNoHorizontalScroll(page);

  // The phone app, for one of the shop's people.
  const admin = adminClient();
  const worker = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `BA-${suffix.slice(0, 4)}`,
      first_name: "Bisi",
      last_name: "Ade",
      employment_type: "permanent",
      start_date: "2024-03-03",
    })
    .select("id")
    .single();
  if (worker.error) throw new Error(worker.error.message);
  const assigned = await admin.from("worker_assignments").insert({
    organisation_id: owner.orgId,
    worker_id: worker.data.id,
    site_id: siteId,
    effective_from: "2024-03-03",
  });
  if (assigned.error) throw new Error(assigned.error.message);
  const ownerClient = anonClient();
  await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const invite = await ownerClient.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [worker.data.id],
    p_sent_via: "print",
  });
  if (invite.error) throw new Error(invite.error.message);
  const phone = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 390, height: 844 },
  });
  const w = await phone.newPage();
  await w.goto(`/m/invite/${invite.data![0]!.token}`);
  await w.getByLabel("New PIN").fill(PIN);
  await w.getByLabel("Type the PIN again").fill(PIN);
  await w.getByRole("checkbox", { name: /I have read this/ }).check();
  await w.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(w).toHaveURL(/\/m$/, NAV);
  await w.goto("/m/me");
  await expect(w.getByTestId("me-site")).toHaveText(/^Yaba/, NAV);
  await expect(w.getByText("Outlet", { exact: true })).toBeVisible();
  await expect(w.getByText("Site", { exact: true })).toHaveCount(0);
  await expectNoHorizontalScroll(w);
  await phone.close();

  // Back to the app's own words: the screens read as before.
  await page.goto("/app/settings/company");
  await expect(async () => {
    await form.getByTestId("place-word-default").click({ timeout: 2_000 });
    await expect(form.getByTestId("place-word-default")).toHaveAttribute("aria-checked", "true", {
      timeout: 2_000,
    });
  }).toPass(NAV);
  await expect(form.getByTestId("words-saved")).toContainText("Saved.", NAV);
  await page.goto("/app/settings/offices");
  await expect(heading(page)).toHaveText("Your offices", NAV);
});

test("a security company sees no change, whatever another company picked", async ({ page }) => {
  test.setTimeout(180_000);
  const suffix = uniqueSuffix();
  const shop = await createOwner("words-other", `Other Shop ${suffix}`);
  const shopClient = anonClient();
  await shopClient.auth.signInWithPassword({ email: shop.email, password: shop.password });
  const chosen = await shopClient.rpc("set_company_words", {
    p_organisation_id: shop.orgId,
    p_place_word: "outlet",
    p_people_word: "employees",
  });
  expect(chosen.error).toBeNull();

  const pages: [path: string, own: string, others: string][] = [
    ["/app/settings/offices", "Your offices", "Your outlets"],
    ["/app/settings/offices/new", "Add a branch office", "Add an outlet"],
    ["/app/people/new", "Add employee", "Add employee"],
  ];

  // The other company's pages first, so a word kept between requests would show below.
  await signInViaUi(page, shop.email, shop.password);
  await expect(page).toHaveURL(/\/app$/, NAV);
  for (const [path, , others] of pages) {
    await page.goto(path);
    await expect(heading(page)).toHaveText(others, NAV);
  }
  await inMenu(page, async (menu) => {
    await expect(menu.getByRole("link", { name: "Pay employees" })).toBeVisible(NAV);
  });
  await page.context().clearCookies();

  const owner = await createOwner("words-guards", `Harbour Guards ${suffix}`);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, NAV);
  await inMenu(page, async (menu) => {
    await expect(menu.getByRole("link", { name: "Pay staff" })).toBeVisible(NAV);
  });
  await expect(search(page)).toHaveAttribute("placeholder", "Search workers, sites, invoices", NAV);
  for (const [path, own] of pages) {
    await page.goto(path);
    await expect(heading(page)).toHaveText(own, NAV);
  }
  await page.goto("/app/settings/company");
  const form = page.getByTestId("words-form").filter({ visible: true });
  await expect(form.getByTestId("place-word-default")).toHaveAttribute("aria-checked", "true", NAV);
  await expect(form.getByTestId("people-word-default")).toHaveAttribute("aria-checked", "true");
  await expect(form.getByTestId("words-use-suggestion")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
});

test("switching company shows the other company's words, and saving one word keeps the other", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const suffix = uniqueSuffix();
  // The app opens the first company by name: Amber before Zenith.
  const shop = await createOwner("words-switch", `Amber Shops ${suffix}`);
  const works = await createOwner("words-switch-b", `Zenith Works ${suffix}`);
  await addMembership(works.orgId, shop.userId, "admin");
  for (const [company, place, people] of [
    [shop, "outlet", "staff"],
    [works, "plant", "employees"],
  ] as const) {
    const client = anonClient();
    await client.auth.signInWithPassword({ email: company.email, password: company.password });
    const chosen = await client.rpc("set_company_words", {
      p_organisation_id: company.orgId,
      p_place_word: place,
      p_people_word: people,
    });
    expect(chosen.error).toBeNull();
  }
  const stored = async (orgId: string) =>
    (
      await adminClient()
        .from("organisations")
        .select("place_word, people_word")
        .eq("id", orgId)
        .single()
    ).data;

  const form = page.getByTestId("words-form").filter({ visible: true });
  const picked = (word: string) =>
    expect(form.getByTestId(word)).toHaveAttribute("aria-checked", "true", NAV);
  // Links only, never a reload: the page before is kept and comes back with its state.
  const openCompany = async () => {
    await inMenu(page, async (menu) => {
      await menu.getByRole("link", { name: "Settings", exact: true }).click();
    });
    await expect(page).toHaveURL(/\/app\/settings$/, NAV);
    await page
      .getByRole("main")
      .locator('a[href="/app/settings/company"]')
      .filter({ visible: true })
      .first()
      .click();
    await expect(page).toHaveURL(/\/app\/settings\/company$/, NAV);
  };

  await signInViaUi(page, shop.email, shop.password);
  await expect(page).toHaveURL(/\/app$/, NAV);
  const switcher = page.getByTestId("org-switcher");
  await expect(switcher).toContainText(shop.orgName, NAV);
  await expect(search(page)).toHaveAttribute("placeholder", "Search staff, sites, invoices", NAV);
  await openCompany();
  await picked("place-word-outlet");
  await picked("people-word-staff");

  const menu = page.getByRole("menu");
  await expect(async () => {
    await switcher.click({ timeout: 2_000 });
    await expect(menu).toBeVisible({ timeout: 2_000 });
  }).toPass(NAV);
  await menu.getByRole("menuitemradio", { name: new RegExp(works.orgName) }).click();
  await expect(switcher).toContainText(works.orgName, NAV);
  await expect(search(page)).toHaveAttribute(
    "placeholder",
    // This company bills clients, and a client's site stays a site: only the people word shows.
    "Search employees, sites, invoices",
    NAV,
  );
  await openCompany();
  await picked("place-word-plant");
  await picked("people-word-employees");

  // Another owner changes the people word meanwhile; this page still shows the old one.
  const changed = await adminClient()
    .from("organisations")
    .update({ people_word: "workers" })
    .eq("id", works.orgId);
  expect(changed.error).toBeNull();
  await form.getByTestId("place-word-facility").click();
  await expect(form.getByTestId("words-saved")).toContainText("Saved.", NAV);
  await picked("place-word-facility");
  await picked("people-word-workers");
  expect(await stored(works.orgId)).toEqual({ place_word: "facility", people_word: "workers" });
  expect(await stored(shop.orgId)).toEqual({ place_word: "outlet", people_word: "staff" });
});
