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

/**
 * Slice 2.5: your own fields and the org chart. SHOTS=<folder> also saves pictures at 390 and 1440.
 */
test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 15_000 };
const PIN = "482913";

async function look(page: Page, name: string) {
  const width = page.viewportSize()!.width;
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${name} at ${width}`).toBeLessThanOrEqual(0);
  const folder = process.env.SHOTS;
  if (folder) await page.screenshot({ path: `${folder}/${name}-${width}.png`, fullPage: true });
}

async function company(label: string) {
  const suffix = uniqueSuffix();
  const owner = await createOwner(label.toLowerCase().replaceAll(" ", "-"), `${label} ${suffix}`);
  const admin = adminClient();
  const { data: department } = await admin
    .from("departments")
    .insert({ organisation_id: owner.orgId, name: "Operations" })
    .select("id")
    .single();
  const add = async (first: string, title: string, manager?: string) => {
    const { data, error } = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: `${first.toUpperCase()}-${suffix.slice(0, 4)}`,
        first_name: first,
        last_name: "Bello",
        job_title: title,
        department_id: department!.id,
        line_manager_worker_id: manager ?? null,
        phone: `0803${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`,
        employment_type: "permanent",
        start_date: "2025-01-06",
      })
      .select("id, staff_id")
      .single();
    if (error) throw new Error(error.message);
    return { id: data.id, staffId: data.staff_id };
  };
  return { owner, admin, add };
}

test("an owner adds fields, fills them in one by one and from a file, and the worker reads the open ones", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const { owner, add } = await company("Own Fields Co");
  const musa = await add("Musa", "Guard");
  const ada = await add("Ada", "Cleaner");

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, NAV);
  await page.goto("/app/settings/own-fields");
  const form = page.getByRole("form", { name: "Add a field" });
  await expect(page.getByText("No fields yet.")).toBeVisible(NAV);

  // A personal number has no place here, by its name.
  await form.getByLabel("Name", { exact: true }).fill("BVN");
  await form.getByRole("button", { name: "Add field" }).click();
  await expect(form.getByText(/own protected place/)).toBeVisible(NAV);

  await form.getByLabel("Name", { exact: true }).fill("Uniform size");
  await form.getByLabel("Kind").selectOption("choice");
  await form.getByLabel("Choices, one on each line").fill("Small\nMedium\nLarge");
  await form.getByRole("checkbox", { name: /Filter the People list/ }).check();
  await form.getByRole("button", { name: "Add field" }).click();
  await expect(page.getByRole("article", { name: "Uniform size" })).toContainText(
    "Choose from a list: Small, Medium, Large · Managers, and the person · Filter",
    NAV,
  );
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue("");
  await form.getByLabel("Name", { exact: true }).fill("Welfare note");
  await form.getByLabel("Who sees it").selectOption("hr");
  await form.getByRole("button", { name: "Add field" }).click();
  await expect(page.getByRole("article", { name: "Welfare note" })).toContainText("HR only", NAV);
  await page.getByRole("button", { name: "Move Welfare note up" }).click();
  await expect(page.getByTestId("own-field").first()).toContainText("Welfare note", NAV);
  await look(page, "1-settings");

  // One person.
  await page.goto(`/app/people/${musa.id}`);
  const section = page.getByRole("region", { name: "More details" });
  await expect(section).toContainText("Welfare note (HR only)", NAV);
  await section.getByText("Change these details").click();
  await section.getByRole("combobox", { name: "Uniform size" }).selectOption("Large");
  await section.getByRole("textbox", { name: "Welfare note (HR only)" }).fill("12345678901");
  await section.getByRole("button", { name: "Save details" }).click();
  await expect(section.getByRole("alert")).toContainText("looks like a personal number", NAV);
  await expect(section.getByRole("combobox", { name: "Uniform size" })).toHaveValue("Large");
  await section.getByRole("textbox", { name: "Welfare note (HR only)" }).fill("Prefers mornings");
  await section.getByRole("button", { name: "Save details" }).click();
  await expect(section.getByRole("definition").filter({ hasText: "Prefers mornings" })).toBeVisible(
    NAV,
  );
  await section.scrollIntoViewIfNeeded();
  await look(page, "2-person");

  // Many people: one answer changes, one row can't be read, one column isn't theirs.
  await page.goto("/app/people/own-fields");
  const csv = [
    "Staff ID,Name,Uniform size,Salary",
    `${musa.staffId},Musa Bello,Large,1`,
    `${ada.staffId},Ada Bello,small,1`,
    "NOBODY-1,No One,Small,1",
  ].join("\n");
  const upload = page.getByRole("form", { name: "Fill in from a file" });
  await upload
    .getByLabel(/CSV or Excel/)
    .setInputFiles({ name: "people.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await upload.getByRole("button", { name: "Check the file" }).click();
  const preview = page.getByTestId("own-field-preview");
  await expect(preview).toContainText("1 answer changes for 1 person", NAV);
  await expect(preview).toContainText("Ignored: Name, Salary.");
  await expect(preview).toContainText("Row 4: Nobody has this staff ID");
  await expect(preview.getByRole("list", { name: "What changes" })).toContainText("Ada Bello");
  await look(page, "3-file");
  await upload.getByRole("button", { name: "Save 1 answer" }).click();
  await expect(upload.getByText("1 answer saved for 1 person.")).toBeVisible(NAV);

  // The list filters by it.
  await page.goto("/app/people");
  const filters = page.getByRole("form", { name: "Filter employees" });
  // Open from the start on a wide screen, once the page has loaded; closed on a phone.
  const wide = page.viewportSize()!.width >= 1024;
  const toggle = page.getByRole("button", { name: "Filters", exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", String(wide), NAV);
  if (!wide) await toggle.click();
  await filters.getByLabel("Uniform size").selectOption("Small");
  await look(page, "4-filter");
  await filters.getByRole("button", { name: "Apply filters" }).click();
  const table = page.getByRole("table", { name: "Employees" });
  await expect(table.locator("tbody tr")).toHaveCount(1, NAV);
  await expect(table).toContainText("Ada Bello");

  // The HR-only field as a filter, for an owner; the link is shared below.
  await page.goto("/app/settings/own-fields");
  const welfare = page.getByRole("article", { name: "Welfare note" });
  await welfare.getByText("Edit", { exact: true }).click();
  await welfare.getByRole("checkbox", { name: /Filter the People list/ }).check();
  await welfare.getByRole("button", { name: "Save", exact: true }).click();
  await expect(welfare).toContainText("HR only · Filter", NAV);
  const { data: note } = await adminClient()
    .from("person_fields")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("name", "Welfare note")
    .single();
  const shared = `/app/people?own_${note!.id}=Prefers+mornings`;
  await page.goto(shared);
  await expect(table.locator("tbody tr")).toHaveCount(1, NAV);

  // An admin has the open field and no sign of the other.
  const boss = await createAccount("own-fields-admin");
  await addMembership(owner.orgId, boss.userId, "admin");
  const adminPage = await (
    await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      viewport: page.viewportSize()!,
    })
  ).newPage();
  await signInViaUi(adminPage, boss.email, boss.password);
  await expect(adminPage).toHaveURL(/\/app/, NAV);
  await adminPage.goto(`/app/people/${musa.id}`);
  const theirs = adminPage.getByRole("region", { name: "More details" });
  await expect(theirs).toContainText("Large", NAV);
  await expect(adminPage.locator("body")).not.toContainText("Welfare");
  // The shared link does nothing for them: everyone is listed, and nothing says why it was sent.
  await adminPage.goto(shared);
  await expect(adminPage.getByRole("table", { name: "Employees" }).locator("tbody tr")).toHaveCount(
    2,
    NAV,
  );
  await expect(adminPage.locator("main")).not.toContainText(/Welfare|Prefers/);
  await adminPage.goto("/app/settings/own-fields");
  await expect(adminPage.getByTestId("own-field")).toHaveCount(1, NAV);
  await expect(adminPage.getByLabel("Who sees it")).toHaveCount(0);

  // The worker reads their own open one.
  const ownerClient = anonClient();
  await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const invite = await ownerClient.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [musa.id],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();
  const phone = await (
    await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      viewport: { width: 390, height: 844 },
    })
  ).newPage();
  await phone.goto(`/m/invite/${invite.data![0]!.token}`);
  await phone.getByLabel("New PIN").fill(PIN);
  await phone.getByLabel("Type the PIN again").fill(PIN);
  await phone.getByRole("checkbox", { name: /I have read this/ }).check();
  await phone.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(phone).toHaveURL(/\/m$/, NAV);
  await phone.goto("/m/me");
  const mine = phone.getByRole("region", { name: "More details" });
  await expect(mine).toContainText("Uniform size", NAV);
  await expect(mine).toContainText("Large");
  await expect(phone.locator("body")).not.toContainText("Welfare");
  await mine.scrollIntoViewIfNeeded();
  if (testInfo.project.name === "mobile-390") await look(phone, "5-worker");
});

test("the org chart shows who reports to whom, finds a person, and shows a line manager only their part", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const { owner, admin, add } = await company("Org Chart Co");
  const boss = await add("Ngozi", "Managing director");
  const lead = await add("Kola", "Operations lead", boss.id);
  await add("Musa", "Guard", lead.id);
  await add("Ada", "Cleaner", lead.id);
  const finance = await add("Tunde", "Accountant", boss.id);
  await add("Bisi", "Clerk", finance.id);
  await add("Alone", "Driver");

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, NAV);
  await page.goto("/app/people");
  await page.getByRole("link", { name: "Org chart" }).click();
  await expect(page).toHaveURL(/\/app\/people\/org-chart$/, NAV);
  const chart = page.getByRole("list", { name: "Org chart" });
  await expect(chart.getByTestId("chart-person").first()).toContainText("Ngozi Bello", NAV);
  await expect(chart).toContainText("Managing director · Operations · 5 people");
  await expect(page.getByRole("region", { name: /No line manager · 1/ })).toContainText(
    "Alone Bello",
  );
  await look(page, "6-org-chart");

  await page.getByRole("button", { name: "Close all" }).click();
  await expect(chart.getByTestId("chart-person")).toHaveCount(1);
  await page.getByLabel("Find a person").fill("musa");
  await page.getByRole("list", { name: "Matches" }).getByRole("button", { name: /Musa/ }).click();
  await expect(chart.getByRole("link", { name: "Musa Bello" })).toBeInViewport();
  await expect(chart.getByRole("link", { name: "Bisi Bello" })).toHaveCount(0);
  await page.getByRole("button", { name: "Open Tunde Bello's team" }).click();
  await expect(chart.getByRole("link", { name: "Bisi Bello" })).toBeVisible();
  if (process.env.SHOTS && page.viewportSize()!.width > 1000) {
    await page.pdf({ path: `${process.env.SHOTS}/org-chart.pdf` });
  }

  const account = await createAccount("chart-line-manager");
  const { error } = await admin.from("memberships").insert({
    organisation_id: owner.orgId,
    user_id: account.userId,
    role: "line_manager",
    worker_id: lead.id,
  });
  expect(error).toBeNull();
  const theirs = await (
    await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      viewport: page.viewportSize()!,
    })
  ).newPage();
  await signInViaUi(theirs, account.email, account.password);
  await expect(theirs).toHaveURL(/\/app/, NAV);
  await theirs.goto("/app/people/org-chart");
  const own = theirs.getByRole("list", { name: "Org chart" });
  await expect(own).toContainText("Kola Bello (you)", NAV);
  await expect(own.getByTestId("chart-person")).toHaveCount(4);
  await expect(own).toContainText("Ngozi Bello");
  await expect(own).not.toContainText("Managing director");
  // Only their own count: they don't see everyone under the people above them.
  await expect(own.getByTestId("chart-person").first()).toHaveText(/^NBNgozi Bello$/);
  await expect(theirs.locator("body")).not.toContainText("Tunde");
  await look(theirs, "7-line-manager");
});
