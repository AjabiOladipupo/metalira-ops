/**
 * Slice 12.8 (docs/PHASE_12.md "12.8"): a charity, a shop and a factory, none with clients, each go
 * from the first-day screen to a worker's clock-in and a draft pay run through the screens alone, in
 * the order their example guide gives. Each walk has one thing of its own: the charity's volunteer
 * isn't paid here, the shop imports a file and picks its word, the factory's accounts team doesn't
 * clock in. Sign-up itself is in auth.spec.ts.
 */
import { expect, test, type Browser, type Page } from "@playwright/test";

import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";
import { pickStartAnswer, startFormReady } from "./helpers/setup";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 20_000 };
const PIN = "482913";
const CENTRE = { latitude: 6.5244, longitude: 3.3792 };

test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  },
  permissions: ["geolocation"],
  geolocation: { ...CENTRE, accuracy: 10 },
});

const main = (page: Page) => page.getByRole("main").filter({ visible: true });
const button = (page: Page, name: string | RegExp, exact = true) =>
  main(page).getByRole("button", { name, exact }).filter({ visible: true });
const heading = (page: Page) => page.getByRole("heading", { level: 1 }).filter({ visible: true });

/** No sideways scroll, and nothing about clients on a screen of a company that has none. */
async function reads(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  expect(await main(page).innerText()).not.toMatch(/\b(clients?|contracts?|overhead)\b/i);
}

/** Sign-in to Home, with the first-day questions answered on the way. */
async function firstDay(page: Page, label: string, name: string, kind: RegExp, guide: string) {
  const owner = await createOwner(label, `${name} ${uniqueSuffix()}`, { setupDone: false });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app\/setup\/start$/, NAV);
  await startFormReady(page);
  await page.getByRole("combobox", { name: "Head office state" }).selectOption("Lagos");
  await pickStartAnswer(page, kind);
  await pickStartAnswer(page, "11 to 50");
  await pickStartAnswer(page, /^No/, { group: "Do you do work for other organisations?" });
  await pickStartAnswer(page, "Yes", { group: "Do you run payroll here?" });
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  const checklist = page.getByTestId("setup-checklist").filter({ visible: true });
  await expect(checklist.getByTestId("setup-guide").getByRole("link")).toHaveText(guide, NAV);
  await reads(page);
}

/** A place with its geofence and one post, open all day so somebody can clock in at any hour. */
async function place(page: Page, word: string, name: string, post: string) {
  await main(page)
    .getByRole("link", { name: `Start Add your first ${word}` })
    .click();
  await expect(page).toHaveURL(/\/settings\/offices\/new$/, NAV);
  await reads(page);
  await page
    .getByLabel(/ name$/)
    .filter({ visible: true })
    .fill(name);
  await page.getByLabel("Address").fill("12 Example Street");
  await page.getByLabel("State").selectOption("Lagos");
  await button(page, /^Add /, false).click();
  await expect(heading(page)).toHaveText(name, NAV);
  await expect(async () => {
    await button(page, "Use my location").click({ timeout: 2_000 });
    await expect(page.getByLabel("Latitude")).toHaveValue(/^6\.52/, { timeout: 2_000 });
  }).toPass(NAV);
  await button(page, "Save geofence").click();
  await expect(main(page).getByText("Geofence saved")).toBeVisible(NAV);

  const add = page.getByTestId("office-post-add");
  await add.getByText("Add a post", { exact: true }).click();
  await add.getByLabel("Post", { exact: true }).fill(post);
  for (const day of ["Saturday", "Sunday"]) await add.getByLabel(day).check();
  await add.getByLabel("Starts", { exact: true }).fill("00:00");
  // Refused once: the days ticked stay ticked, so putting the time right is all there is to do.
  await add.getByLabel("Ends", { exact: true }).fill("23:59");
  await add.getByRole("button", { name: "Add post" }).click();
  await expect(add.getByText(/on the quarter hour/)).toBeVisible(NAV);
  for (const day of ["Saturday", "Sunday"]) await expect(add.getByLabel(day)).toBeChecked();
  await add.getByLabel("Ends", { exact: true }).fill("23:45");
  await add.getByRole("button", { name: "Add post" }).click();
  await expect(page.getByTestId("office-post-row")).toContainText(`Every day 00:00–23:45`, NAV);
  await expect(
    main(page).getByRole("link", { name: "Next: put people on the rota" }),
  ).toBeVisible();
  await reads(page);
}

/** One person from the Add form; resolves to their page's address. */
async function addPerson(
  page: Page,
  name: [string, string],
  job: string,
  more: Record<string, string>,
) {
  await page.goto("/app/people/new");
  await page.getByLabel("First name").fill(name[0]);
  await page.getByLabel("Last name").fill(name[1]);
  await page
    .getByLabel("Phone", { exact: true })
    .fill(`080${Math.random().toString().slice(2, 10)}`);
  await page.getByLabel("Job title").fill(job);
  await page.getByLabel("Start date").fill("2025-03-03");
  for (const [label, value] of Object.entries(more)) {
    const field = page.getByLabel(label, { exact: true });
    if (label === "Basic monthly") await field.fill(value);
    else await field.selectOption({ label: value });
  }
  await button(page, "Add employee").click();
  await expect(page).toHaveURL(/\/app\/people\/[0-9a-f-]{36}$/, NAV);
  await expect(heading(page)).toHaveText(name.join(" "), NAV);
  return new URL(page.url()).pathname;
}

/** From the person's page to the mapping panel: puts them at the place and keeps it on screen. */
async function putAt(page: Page, person: string, word: string, name: string) {
  await page.goto(person);
  await main(page)
    .getByRole("link", { name: `Change department, line manager or ${word}` })
    .click();
  const form = page.getByTestId("mapping-form").filter({ visible: true });
  const at = form.getByLabel(word.charAt(0).toUpperCase() + word.slice(1), { exact: true });
  await expect(async () => {
    await at.selectOption({ label: name }, { timeout: 2_000 });
    await form.getByRole("button", { name: "Save mapping" }).click({ timeout: 2_000 });
    await expect(form.getByRole("status")).toContainText("Saved", { timeout: 5_000 });
  }).toPass(NAV);
  // It said "Not set" once saved, and a second save then took them off it.
  await expect(at.locator("option:checked")).toHaveText(name);
}

/** The rota: today's shift for one person, published; their invite; and their clock-in. */
async function rotaAndClockIn(page: Page, browser: Browser, first: string, place: string) {
  await page.goto("/app/roster");
  await expect(heading(page)).toHaveText("Rota", NAV);
  await expect(main(page).getByText("Relief pool")).toHaveCount(0);
  await reads(page);
  // The first of the uncovered shifts is today's.
  await expect(async () => {
    const suggested = button(page, `Assign ${first}`).first();
    if (await suggested.isVisible()) await suggested.click({ timeout: 2_000 });
    else {
      await button(page, "Someone else").first().click({ timeout: 2_000 });
      await page
        .getByRole("dialog")
        .getByRole("button", { name: `Assign ${first}` })
        .click({
          timeout: 3_000,
        });
    }
    await expect(main(page).getByText(new RegExp(`${first} \\w+ assigned`))).toBeVisible({
      timeout: 5_000,
    });
  }).toPass(NAV);
  await main(page).getByRole("link", { name: "Publish rota" }).click();
  await button(page, "Publish rota").click();
  await expect(main(page).getByText(/1 worker told/)).toBeVisible(NAV);

  await page.goto("/app/people/invites");
  await expect(async () => {
    await button(page, "Choose everyone not signed up").click({ timeout: 2_000 });
    await expect(button(page, /^Print invite sheet \(/)).toBeEnabled({ timeout: 2_000 });
  }).toPass(NAV);
  await button(page, /^Print invite sheet \(/).click();
  const sheet = main(page)
    .locator("li, article, div")
    .filter({ hasText: `${first} ` });
  await expect(sheet.first()).toBeVisible(NAV);
  await expect(
    main(page)
      .getByText(/\/m\/invite\//)
      .first(),
  ).toBeVisible(NAV);
  const text = await main(page).innerText();
  const invite = new RegExp(`${first} \\w+[\\s\\S]*?(/m/invite/[0-9a-f]+)`).exec(text)![1]!;

  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    permissions: ["geolocation", "camera"],
    geolocation: { ...CENTRE, accuracy: 10 },
  });
  const app = await phone.newPage();
  await app.goto(invite);
  await app.getByLabel("New PIN").fill(PIN);
  await app.getByLabel("Type the PIN again").fill(PIN);
  await app.getByRole("checkbox").check();
  await app.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(app.getByText(place).filter({ visible: true }).first()).toBeVisible(NAV);
  await app.goto("/m/clock");
  // The selfie notice first: reading the location one opens the clock-in itself.
  const selfie = app.getByTestId("consent-selfie");
  await selfie.getByRole("button", { name: "I have read this" }).click();
  await expect(selfie).toHaveAttribute("data-agreed", "yes", NAV);
  await app
    .getByTestId("consent-location")
    .getByRole("button", { name: "I have read this" })
    .click();
  await app.getByRole("button", { name: "Take selfie" }).click(NAV);
  await app.getByRole("button", { name: "Capture and clock in" }).click(NAV);
  await expect(app.getByText(/^Clocked in at/)).toBeVisible({ timeout: 30_000 });
  // Their own page names the place, never "overhead".
  await app.goto("/m/me");
  await expect(app.getByText(place, { exact: true })).toBeVisible(NAV);
  await phone.close();

  await page.goto("/app/attendance");
  await expect(main(page).getByText("1 on shift now")).toBeVisible(NAV);
}

/** A draft run, prepared from the Pay staff page as it opens. */
async function draftRun(page: Page, people: string) {
  await page.goto("/app/payroll");
  const create = page.getByRole("form", { name: "Prepare a payroll run" });
  await create.getByRole("button", { name: "Preview the run" }).click();
  await expect(create.getByText(/^Prepares/)).toContainText(`for ${people}`, { timeout: 30_000 });
  await create.getByRole("button", { name: "Prepare the run" }).click();
  await expect(page).toHaveURL(/\/app\/payroll\/[0-9a-f-]{36}/, { timeout: 30_000 });
  await expect(main(page).getByText("Draft", { exact: true }).first()).toBeVisible(NAV);
  await expect(main(page).getByText(new RegExp(`^${people} · net pay`))).toBeVisible(NAV);
}

test("a charity: a centre, a paid officer and a volunteer who isn't paid here", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  await firstDay(page, "walk-charity", "Gida Relief", /^Charity or NGO/, "Set up a charity or NGO");
  await place(page, "branch", "Surulere centre", "Front desk");
  const officer = await addPerson(page, ["Bola", "Adeyemi"], "Programme officer", {
    "Pay type": "Monthly",
    "Basic monthly": "150000",
  });
  await putAt(page, officer, "site", "Surulere centre");
  await addPerson(page, ["Tunde", "Bello"], "Volunteer", { "Category (optional)": "Volunteer" });

  // The volunteer isn't paid here, from the cycle the first run is for.
  await page.goto("/app/payroll");
  const cycle = await page.getByLabel("Pay period").first().inputValue();
  await page.goto("/app/people?q=Tunde");
  await main(page)
    .getByRole("link", { name: /^Tunde Bello/ })
    .click();
  await main(page).getByTestId("person-tabs").getByRole("link", { name: "Pay and bank" }).click();
  await main(page).getByText("Stop paying them here", { exact: true }).click();
  await page.getByLabel("From the pay cycle").selectOption(cycle);
  await main(page)
    .locator("form")
    .filter({ has: page.getByLabel("From the pay cycle") })
    .getByLabel("Reason", { exact: true })
    .fill("A volunteer");
  await button(page, "Check: not paid here").click();
  await button(page, "Confirm and save").click();
  await expect(main(page).getByText("Not paid through Metalira").first()).toBeVisible(NAV);

  await rotaAndClockIn(page, browser, "Bola", "Surulere centre");
  await draftRun(page, "1 worker");
  await expect(main(page).getByText("1 person not paid here").first()).toBeVisible();
});

test("a shop: its own word, and a staff list from a file", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await firstDay(page, "walk-shop", "Kora Stores", /^Shop or retail/, "Set up a shop");
  await page.getByTestId("setup-words").getByRole("link").click();
  const words = page.getByTestId("words-form").filter({ visible: true });
  await expect(async () => {
    await words.getByTestId("place-word-outlet").click({ timeout: 2_000 });
    await expect(words.getByTestId("words-saved")).toContainText("Saved.", { timeout: 3_000 });
  }).toPass(NAV);
  await page.goto("/app");
  await place(page, "outlet", "Abeokuta outlet", "Till");

  await page.goto("/app/people/import");
  const template = await page.request.get("/app/people/import/template");
  const columns = (await template.text()).replace("\uFEFF", "").trim().split(",");
  const row = (over: Record<string, string>) =>
    columns
      .map(
        (c) =>
          ({
            department: "Sales",
            job_title: "Cashier",
            employment_type: "permanent",
            start_date: "2025-02-03",
            pay_type: "monthly",
            basic_monthly: "90000",
            tax_state: "Ogun",
            ...over,
          })[c] ?? "",
      )
      .join(",");
  const csv = [
    columns.join(","),
    row({ first_name: "Sade", last_name: "Alabi", phone: "08030000021" }),
    row({ first_name: "Kunle", last_name: "Ojo", phone: "08030000022" }),
  ].join("\n");
  await main(page)
    .locator('input[type="file"]')
    .setInputFiles({ name: "staff.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(main(page).getByText("New names are added for you")).toBeVisible(NAV);
  await button(page, "Import 2 employees").click();
  await expect(main(page).getByText("2 employees imported from staff.csv")).toBeVisible(NAV);

  // Both to the outlet at once.
  await page.goto("/app/people");
  await expect(async () => {
    for (const box of await main(page)
      .getByRole("checkbox", { name: /Sade|Kunle/ })
      .filter({ visible: true })
      .all())
      await box.check({ timeout: 2_000 });
    await button(page, "Map to an outlet").click({ timeout: 2_000 });
    await expect(page.getByRole("dialog")).toBeVisible({ timeout: 2_000 });
  }).toPass(NAV);
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Outlet", { exact: true }).selectOption({ label: "Abeokuta outlet" });
  await sheet.getByRole("button", { name: "Preview" }).click();
  await sheet.getByRole("button", { name: "Map 2 people" }).click();
  await expect(sheet).toBeHidden(NAV);

  await rotaAndClockIn(page, browser, "Sade", "Abeokuta outlet");
  await draftRun(page, "2 workers");
});

test("a factory: departments, and an accounts team that doesn't clock in", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  await firstDay(page, "walk-factory", "Ojo Foods", /^Factory/, "Set up a factory");
  await place(page, "branch", "Sagamu plant", "Packing line");

  // The way to the first department is on People.
  await page.goto("/app/settings/departments");
  for (const name of ["Production", "Accounts"]) {
    await page.getByLabel("New department").fill(name);
    await button(page, "Add department").click();
    await expect(
      page.getByLabel("Sits under").first().locator("option", { hasText: name }),
    ).toHaveCount(1, NAV);
  }
  const operator = await addPerson(page, ["Musa", "Garba"], "Machine operator", {
    Department: "Production",
    "Pay type": "Monthly",
    "Basic monthly": "120000",
  });
  await putAt(page, operator, "site", "Sagamu plant");
  await addPerson(page, ["Ngozi", "Eze"], "Accountant", {
    Department: "Accounts",
    "Pay type": "Monthly",
    "Basic monthly": "200000",
  });

  await page.goto("/app/settings/attendance");
  const accounts = main(page)
    .getByRole("listitem")
    .filter({ hasText: /^Accounts/ });
  await accounts.getByText("Change", { exact: true }).click();
  await expect(accounts.locator('select[name="attendance"]')).toHaveValue("off");
  await accounts.getByRole("button", { name: "Check" }).click();
  await accounts.getByRole("button", { name: "Confirm and save" }).click();
  await expect(main(page).getByText("Ngozi Eze").first()).toBeVisible(NAV);

  // Its own starting list comes first.
  await page.goto("/app/settings/certificates");
  await expect(page.getByLabel("Starter list").locator("option").first()).toHaveText("Factory");

  await rotaAndClockIn(page, browser, "Musa", "Sagamu plant");
  await draftRun(page, "2 workers");
});
