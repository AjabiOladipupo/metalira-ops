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
  const add = async (name: string, title: string, manager?: string) => {
    const [first = "", last = ""] = name.split(" ");
    const { data, error } = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: `${first.toUpperCase()}-${suffix.slice(0, 4)}`,
        first_name: first,
        last_name: last,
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
  const musa = await add("Musa Bello", "Guard");
  const ada = await add("Ada Obi", "Cleaner");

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
  // Making an open field HR only doesn't take its name out of older history, and says so (2.6b).
  const uniform = page.getByRole("article", { name: "Uniform size" });
  const older = uniform.getByText("Admins can still see this name in older history.");
  await uniform.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(uniform.getByLabel("Who sees it")).toBeVisible(NAV);
  await expect(older).toHaveCount(0);
  await uniform.getByLabel("Who sees it").selectOption("hr");
  await expect(older).toBeVisible();
  await uniform.getByLabel("Who sees it").selectOption("open");
  await expect(older).toHaveCount(0);
  await page.reload();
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
    `${ada.staffId},Ada Obi,small,1`,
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
  await expect(preview.getByRole("list", { name: "What changes" })).toContainText("Ada Obi");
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
  await expect(table).toContainText("Ada Obi");

  // No filter on an HR-only field, and an address that names one does nothing, even for an owner.
  await page.goto("/app/settings/own-fields");
  const welfare = page.getByRole("article", { name: "Welfare note" });
  await welfare.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(welfare.getByText(/can't be filtered by an HR-only field/)).toBeVisible();
  await expect(welfare.getByRole("checkbox")).toHaveCount(0);
  await look(page, "1-settings-edit");
  const { data: note } = await adminClient()
    .from("person_fields")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("name", "Welfare note")
    .single();
  const shared = `/app/people?own_${note!.id}=Prefers+mornings`;
  await page.goto(shared);
  await expect(table.locator("tbody tr")).toHaveCount(2, NAV);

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

/** Presses Tab until something is focused, as somebody without a mouse would. */
async function tabTo(page: Page, name: RegExp) {
  for (let i = 0; i < 60; i += 1) {
    await page.keyboard.press("Tab");
    const at = page.getByRole("button", { name });
    if (await at.evaluate((el) => el === document.activeElement).catch(() => false)) return at;
  }
  throw new Error(`Tab never reached ${name}`);
}

test("the org chart shows who reports to whom, finds a person, and shows a line manager only their part", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const wide = page.viewportSize()!.width >= 1024;
  const { owner, admin, add } = await company("Org Chart Co");
  const boss = await add("Ngozi Okafor", "Managing director");
  const lead = await add("Kola Adebayo", "Operations lead", boss.id);
  await add("Musa Ibrahim", "Guard", lead.id);
  await add("Ada Obi", "Cleaner", lead.id);
  const finance = await add("Tunde Bakare", "Accountant", boss.id);
  const clerk = await add("Bisi Lawal", "Clerk", finance.id);
  await add("Efe Oghene", "Trainee", clerk.id);
  await add("Hauwa Sani", "Driver");

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, NAV);
  await page.goto("/app/people");
  await page.getByRole("link", { name: "Org chart" }).click();
  await expect(page).toHaveURL(/\/app\/people\/org-chart$/, NAV);
  const chart = page.getByRole("list", { name: "Org chart", exact: true });
  const canvas = page.getByRole("region", { name: /^Org chart, scrolls/ });
  await expect(chart.getByTestId("chart-person").first()).toContainText("Ngozi Okafor", NAV);
  // A phone has the list, and no choice to make; a desktop starts with the chart.
  await expect(canvas).toHaveCount(wide ? 1 : 0);
  await expect(page.getByRole("group", { name: "Show as" })).toBeVisible({ visible: wide });
  await expect(chart).toContainText("Managing director");
  await expect(chart).toContainText("6 people");
  await expect(page.getByRole("region", { name: /No line manager · 1/ })).toContainText(
    "Hauwa Sani",
  );
  if (wide) {
    // Three levels are drawn; what is under them isn't there until it is opened.
    await expect(chart.getByTestId("chart-person")).toHaveCount(6);
    await expect(chart).not.toContainText("Efe Oghene");
  }
  await look(page, "6-org-chart");
  if (process.env.SHOTS && wide) {
    await page.pdf({ path: `${process.env.SHOTS}/org-chart.pdf`, preferCSSPageSize: true });
  }

  await page.getByRole("button", { name: "Close all" }).click();
  await expect(chart.getByTestId("chart-person")).toHaveCount(1);
  await page.getByLabel("Find a person").fill("efe");
  await page.getByRole("list", { name: "Matches" }).getByRole("button", { name: /Efe/ }).click();
  await expect(chart.getByRole("link", { name: "Efe Oghene" })).toBeInViewport();
  await expect(chart.getByTestId("chart-person").filter({ hasText: "Efe Oghene" })).toHaveClass(
    /outline-signal/,
  );
  await expect(chart.getByRole("link", { name: "Musa Ibrahim" })).toHaveCount(0);

  // By keyboard alone.
  await page.getByRole("button", { name: "Close all" }).click();
  await expect(chart.getByTestId("chart-person")).toHaveCount(1);
  await page.getByLabel("Find a person").focus();
  const top = await tabTo(page, /Ngozi Okafor's team/);
  await expect(top).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(top).toHaveAttribute("aria-expanded", "true");
  await expect(top).toBeFocused();
  await tabTo(page, /Tunde Bakare's team/);
  await page.keyboard.press("Space");
  await expect(chart.getByRole("link", { name: "Bisi Lawal" })).toBeVisible();

  if (wide) {
    await page.getByRole("button", { name: "List", exact: true }).click();
    await expect(page).toHaveURL(/\?view=list$/);
    await expect(canvas).toHaveCount(0);
    await look(page, "6-org-chart-list");
    await page.reload();
    await expect(chart.getByTestId("chart-person").first()).toBeVisible(NAV);
    await expect(canvas).toHaveCount(0);
    await page.getByRole("button", { name: "Chart", exact: true }).click();
    await expect(page).toHaveURL(/\/org-chart$/);
    await expect(canvas).toBeVisible();
  } else {
    // A link made on a desktop shows a phone the list all the same.
    await page.goto("/app/people/org-chart?view=chart");
    await expect(chart.getByTestId("chart-person").first()).toBeVisible(NAV);
    await expect(canvas).toHaveCount(0);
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
  const own = theirs.getByRole("list", { name: "Org chart", exact: true });
  await expect(own).toContainText("Kola Adebayo (you)", NAV);
  await expect(own.getByTestId("chart-person")).toHaveCount(4);
  // By name alone, and only their own count: they don't see everyone under the people above them.
  const above = own.getByTestId("chart-person").first();
  await expect(above).toContainText("Ngozi Okafor");
  await expect(above).not.toContainText(/Managing|Operations|people/);
  await expect(own).not.toContainText("Managing director");
  await expect(theirs.locator("body")).not.toContainText("Tunde");
  await look(theirs, "7-line-manager");
});

const FIRST = ["Amina", "Chidi", "Funke", "Ibrahim", "Joy", "Sade", "Uche", "Yemi"];
const LAST = [
  "Abubakar",
  "Balogun",
  "Chukwu",
  "Danjuma",
  "Eze",
  "Fashola",
  "Gambo",
  "Hassan",
  "Idris",
];

test("a team of 40 stays inside its own area, and 2,000 people are drawn only as they are opened", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const wide = page.viewportSize()!.width >= 1024;
  const { owner, admin, add } = await company("Wide Team Co");
  const boss = await add("Ngozi Okafor", "Managing director");
  const { data: leads, error } = await admin
    .from("workers")
    .insert(
      Array.from({ length: 40 }, (_, i) => ({
        organisation_id: owner.orgId,
        staff_id: `LEAD-${i}`,
        first_name: FIRST[i % FIRST.length]!,
        last_name: LAST[i % LAST.length]!,
        job_title: i % 3 ? "Site supervisor" : "Cleaning supervisor",
        line_manager_worker_id: boss.id,
        employment_type: "permanent" as const,
        start_date: "2025-01-06",
      })),
    )
    .select("id");
  expect(error).toBeNull();
  for (let from = 0; from < 1960; from += 490) {
    const made = await admin.from("workers").insert(
      Array.from({ length: 490 }, (_, i) => ({
        organisation_id: owner.orgId,
        staff_id: `P-${from + i}`,
        first_name: FIRST[(from + i) % FIRST.length]!,
        last_name: `${LAST[(from + i) % LAST.length]!} ${from + i}`,
        job_title: "Guard",
        line_manager_worker_id: leads![(from + i) % 40]!.id,
        employment_type: "permanent" as const,
        start_date: "2025-01-06",
      })),
    );
    expect(made.error).toBeNull();
  }
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, NAV);
  await page.goto("/app/people/org-chart");
  const chart = page.getByRole("list", { name: "Org chart", exact: true });
  const boxes = chart.getByTestId("chart-person");
  await expect(boxes.first()).toContainText("Ngozi Okafor", NAV);
  await expect(page.getByText("2,001 people.")).toBeVisible();
  await expect(boxes).toHaveCount(41);
  await look(page, "8-forty");
  if (wide) {
    // In rows under their manager: about as wide as the page, not 40 boxes of it.
    const width = await chart.evaluate((el) => el.scrollWidth);
    expect(width).toBeLessThan(1300);
  }
  const team = chart.getByRole("button", { name: /^Open .*'s team/ }).nth(12);
  const started = Date.now();
  await team.click();
  await expect(boxes).toHaveCount(41 + 49);
  expect(Date.now() - started).toBeLessThan(3_000);
  // What was opened is still in view, though the chart around it moved.
  await expect(chart.getByRole("button", { name: /^Close .*'s team/ }).nth(1)).toBeInViewport();
  await look(page, "9-forty-open");

  // Somebody deep in a closed team is found, and brought into view.
  await page.getByLabel("Find a person").fill("1959");
  await page.getByRole("list", { name: "Matches" }).getByRole("button").first().click();
  await expect(chart.getByRole("link", { name: /1959$/ })).toBeInViewport();
});
