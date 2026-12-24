/**
 * Slice 13.5 in the browser: the one "Add or invite" menu, adding someone at their site, "Not set:
 * site, line manager" opening the right box, the person page's tabs, and every link from before the
 * tabs. At 390px and 1440px.
 */
import { expect, test, type Page } from "@playwright/test";

import { addDays, formatDate, lagosToday } from "@/lib/dates";
import { PERSON_SECTIONS, PERSON_TAB_LABELS } from "@/lib/person-tabs";

import { adminClient, anonClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
  type TestOwner,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 20_000 };
const seen = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });
const tab = (page: Page, name: string) =>
  seen(page, "person-tabs").getByRole("link", { name, exact: true });

const lagosDay = (days: number) => addDays(lagosToday(), days);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function addWorker(owner: TestOwner, more: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await adminClient()
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `PT-${uniqueSuffix().slice(0, 6)}`,
      first_name: "Musa",
      last_name: "Ibrahim",
      job_title: "Store keeper",
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...more,
    } as never)
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return (data as { id: string }).id;
}

async function addOffice(owner: TestOwner, name: string): Promise<string> {
  const { data, error } = await adminClient()
    .from("sites")
    .insert({ organisation_id: owner.orgId, name, kind: "office" })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id;
}

async function signIn(page: Page, who: { email: string; password: string }) {
  await signInViaUi(page, who.email, who.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
}

async function openAddMenu(page: Page) {
  await expect(async () => {
    await seen(page, "add-or-invite").click({ timeout: 2_000 });
    await expect(page.getByRole("menu")).toBeVisible({ timeout: 2_000 });
  }).toPass(NAV);
  return page.getByRole("menu");
}

test("one menu for every way to bring people in, each role seeing its own", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const owner = await createOwner("tabs-menu", `Corner Shop ${uniqueSuffix()}`);
  await addWorker(owner);
  await signIn(page, owner);
  await page.goto("/app/people");
  const menu = await openAddMenu(page);
  await expect(menu.getByRole("menuitem")).toHaveText([
    /^Add one person/,
    /^Import a list/,
    /^Onboard someone new/,
    /^Ask for missing details/,
    /^Invite to the worker app/,
    /^Invite a manager/,
  ]);
  await expectNoHorizontalScroll(page);
  await menu.getByRole("menuitem", { name: /^Ask for missing details/ }).click();
  await expect(page).toHaveURL(/\/app\/people\/details$/, NAV);
  // The other buttons are gone; certificates keep theirs.
  await page.goto("/app/people");
  await expect(
    page.getByRole("link", { name: "Certificates" }).filter({ visible: true }),
  ).toBeVisible(NAV);
  for (const name of ["Onboard", "Details", "Invite", "Import", "Add employee"]) {
    await expect(page.getByRole("link", { name, exact: true })).toHaveCount(0);
  }

  // An admin doesn't see pay, so no import and no links for bank details.
  const admin = await createAccount("tabs-admin", "Sade Bello");
  await addMembership(owner.orgId, admin.userId, "admin");
  const context = await browser.newContext({ baseURL, viewport: page.viewportSize() ?? undefined });
  try {
    const theirs = await context.newPage();
    await signIn(theirs, admin);
    await theirs.goto("/app/people");
    await expect((await openAddMenu(theirs)).getByRole("menuitem")).toHaveText([
      /^Add one person/,
      /^Invite to the worker app/,
      /^Invite a manager/,
    ]);
  } finally {
    await context.close();
  }
});

test("a new person is added at their site, and what is left is named", async ({ page }) => {
  test.setTimeout(150_000);
  const owner = await createOwner("tabs-add", `Bola Stores ${uniqueSuffix()}`);
  const ikeja = await addOffice(owner, "Ikeja store");
  const yaba = await addOffice(owner, "Yaba store");
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const off = await client.rpc("set_attendance", {
    p_organisation_id: owner.orgId,
    p_scope: "site",
    p_target: yaba,
    p_attendance: "off",
    p_effective_from: lagosDay(0),
  });
  expect(off.error).toBeNull();
  await signIn(page, owner);

  const add = page.getByRole("form", { name: "Add employee" });
  const fill = async (first: string, site: string, more: () => Promise<void> = async () => {}) => {
    await page.goto("/app/people/new");
    await add.getByLabel("First name", { exact: true }).fill(first);
    await add.getByLabel("Last name", { exact: true }).fill("Obi");
    await add.getByLabel("Site", { exact: true }).selectOption(site);
    await more();
    await add.getByRole("button", { name: "Add employee" }).click();
  };
  await fill("Ada", ikeja, async () => {
    // It says the day, which is the mapping's own rule: tomorrow, or a later start date.
    await expect(page.getByText(`from ${formatDate(lagosDay(1))}:`)).toBeVisible();
    await add.getByLabel("Start date", { exact: true }).fill(lagosDay(9));
    await expect(page.getByText(`from ${formatDate(lagosDay(9))}:`)).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
  await expect(page).toHaveURL(/\/app\/people\/[0-9a-f-]{36}$/, NAV);
  const ada = new URL(page.url()).pathname.split("/").at(-1)!;
  const job = page.getByRole("region", { name: "Job and mapping" }).filter({ visible: true });
  await expect(job).toContainText("Ikeja store", NAV);
  const placed = await adminClient()
    .from("worker_assignments")
    .select("site_id, effective_from")
    .eq("worker_id", ada);
  expect(placed.data).toEqual([{ site_id: ikeja, effective_from: lagosDay(9) }]);

  // What is left is named, and the link opens the mapping panel at the first of it.
  await expect(seen(page, "not-set")).toHaveText("Not set: department, line manager");
  await seen(page, "not-set").click();
  await expect(page).toHaveURL(new RegExp(`/app/people\\?map=${ada}&set=department$`), NAV);
  const form = page.getByTestId("mapping-form").filter({ visible: true });
  await expect(form.getByLabel("Department", { exact: true })).toBeFocused(NAV);
  await expect(form.getByLabel("Site", { exact: true })).toHaveValue(ikeja);
  await expectNoHorizontalScroll(page);

  // Paid by the day, at a place where nobody clocks in: added, and told why they aren't there.
  await fill("Tobi", yaba, async () => {
    await add.getByLabel("Pay type", { exact: true }).selectOption("daily");
    await add.getByLabel("Daily rate", { exact: true }).fill("7,000");
  });
  await expect(page).toHaveURL(/\/app\/people\/[0-9a-f-]{36}\?place=clocking$/, NAV);
  await expect(seen(page, "place-later")).toContainText("not put at a site");
  await expect(seen(page, "place-later")).toContainText("paid from their clock-ins");
  await seen(page, "place-later").getByRole("link", { name: "Choose a site" }).click();
  await expect(form.getByLabel("Site", { exact: true })).toBeFocused(NAV);
});

test("each tab holds its sections, and a half-filled form waits for you", async ({ page }) => {
  test.setTimeout(150_000);
  const owner = await createOwner("tabs-person", `Tab House ${uniqueSuffix()}`);
  const musa = await addWorker(owner);
  await signIn(page, owner);
  await page.goto(`/app/people/${musa}`);
  await expect(seen(page, "person-tabs").getByRole("link")).toHaveText(
    Object.values(PERSON_TAB_LABELS),
    NAV,
  );
  const shows: [string, string[]][] = [
    ["Overview", ["Ask for their details", "Job and mapping", "Identity and contact"]],
    ["Pay and bank", ["Pay", "Paid through Metalira", "Bank details", "Tax and pension"]],
    ["Time and leave", [`Leave ${lagosDay(0).slice(0, 4)}`, "Clocks in", "Rotation"]],
    ["Documents", ["Certificates"]],
    ["More", ["HR file", "Phone sign-in", "Their data", "End employment"]],
  ];
  for (const [name, headings] of shows) {
    await tab(page, name).click();
    await expect(tab(page, name)).toHaveAttribute("aria-current", "page", NAV);
    for (const heading of headings) {
      await expect(
        page.getByRole("heading", { level: 2, name: heading, exact: true }),
        `${name}: ${heading}`,
      ).toBeVisible(NAV);
    }
    // Only the open tab shows.
    await expect(
      page.locator('[data-testid^="person-tab-"]').filter({ visible: true }),
    ).toHaveCount(1);
    await expectNoHorizontalScroll(page);
  }

  // Half a query, a look at the pay, and back: it is still there, and it still sends.
  const query = page.getByRole("form", { name: /New query for Musa/ });
  await query.getByLabel("Subject").fill("Late on Monday");
  await query.getByLabel("What happened").fill("Came in at 9:40 for an 8:00 start.");
  await tab(page, "Pay and bank").click();
  await expect(page.getByRole("heading", { name: "Bank details", exact: true })).toBeVisible(NAV);
  await expect(query).toBeHidden();
  await page.goBack();
  await expect(query.getByLabel("Subject")).toHaveValue("Late on Monday", NAV);
  await expect(query.getByLabel("What happened")).toHaveValue("Came in at 9:40 for an 8:00 start.");
  await query.getByRole("button", { name: "Send query" }).click();
  await expect(seen(page, "hr-query")).toContainText("Late on Monday", NAV);
  // Saving leaves you on the tab you were on.
  await expect(tab(page, "More")).toHaveAttribute("aria-current", "page");
});

test("a number someone chose to show is masked again once its tab or page is left", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const NIN = "12345678901";
  const owner = await createOwner("tabs-show", `Shown Once ${uniqueSuffix()}`);
  const musa = await addWorker(owner);
  await signIn(page, owner);
  await page.goto(`/app/people/${musa}/edit`);
  await page.getByLabel("NIN", { exact: true }).fill(NIN);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(new RegExp(`/app/people/${musa}$`), NAV);

  const reveals = async () =>
    (
      await adminClient()
        .from("audit_log")
        .select("id")
        .eq("organisation_id", owner.orgId)
        .eq("action", "pii.reveal")
    ).data?.length;
  const show = page.getByRole("button", { name: "Show NIN" }).filter({ visible: true });
  await tab(page, "Pay and bank").click();
  // Something half typed on the same tab stays, unlike the number.
  await page.getByLabel("Basic monthly").filter({ visible: true }).fill("90,000");
  await show.click();
  await expect(page.getByText(NIN)).toBeVisible(NAV);
  expect(await reveals()).toBe(1);

  await tab(page, "Overview").click();
  await expect(tab(page, "Overview")).toHaveAttribute("aria-current", "page", NAV);
  // Not even hidden on the page.
  await expect(page.getByText(NIN)).toHaveCount(0);
  await tab(page, "Pay and bank").click();
  await expect(show).toBeVisible(NAV);
  await expect(page.getByText(NIN)).toHaveCount(0);
  await expect(page.getByLabel("Basic monthly").filter({ visible: true })).toHaveValue("90,000");

  // Seeing it again is a new row in the log.
  await show.click();
  await expect(page.getByText(NIN)).toBeVisible(NAV);
  expect(await reveals()).toBe(2);
  // Another page, and Back: masked too.
  await page.getByRole("link", { name: "All bank changes" }).click();
  await expect(page).toHaveURL(/\/app\/people\/approvals$/, NAV);
  await page.goBack();
  await expect(show).toBeVisible(NAV);
  await expect(page.getByText(NIN)).toHaveCount(0);
});

test("links from before the tabs open the right one", async ({ page, browser, baseURL }) => {
  test.setTimeout(240_000);
  const owner = await createOwner("tabs-links", `Old Links ${uniqueSuffix()}`);
  const ops = await createAccount("tabs-ops", "Ngozi Eze");
  await addMembership(owner.orgId, ops.userId, "ops_manager");
  // Started this month, so there is a probation too.
  const musa = await addWorker(owner, { start_date: lagosDay(-20) });
  await signIn(page, owner);
  // Not on this person: nothing asked for from the app, and cards and probation as set up here.
  // Documents (2.1), Letters (2.2a), Checklists (2.3) and Equipment (2.4) are off, and there is no field
  // of its own (2.5), until the end of this test.
  const absent = new Set([
    "change-requests",
    "id-card",
    "documents",
    "letters",
    "equipment",
    "checklists",
    "own-fields",
  ]);
  for (const [section, home] of Object.entries(PERSON_SECTIONS)) {
    if (absent.has(section)) continue;
    // A fresh page each time, as from an email.
    await page.goto("about:blank");
    await page.goto(`/app/people/${musa}#${section}`);
    if (section !== "probation") {
      await expect(page.locator(`#${section}`), section).toBeInViewport(NAV);
    }
    await expect(tab(page, PERSON_TAB_LABELS[home]), section).toHaveAttribute(
      "aria-current",
      "page",
      NAV,
    );
    expect(new URL(page.url()).hash).toBe(`#${section}`);
  }

  // A link to their documents or letters opens the tab they live in, with the part off or on.
  const toDocuments = async (part: "documents" | "letters" = "documents") => {
    await page.goto("about:blank");
    await page.goto(`/app/people/${musa}#${part}`);
    await expect(tab(page, "Documents")).toHaveAttribute("aria-current", "page", NAV);
    await expect(
      page.getByRole("heading", { level: 2, name: "Certificates", exact: true }),
    ).toBeVisible(NAV);
  };
  await toDocuments();
  await expect(page.locator("#documents")).toHaveCount(0);
  await toDocuments("letters");
  await expect(page.locator("#letters")).toHaveCount(0);
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const on = await client.rpc("set_staff_part", {
    p_organisation_id: owner.orgId,
    p_part: "documents",
    p_enabled: true,
  });
  expect(on.error).toBeNull();
  await toDocuments();
  await expect(page.locator("#documents")).toBeInViewport(NAV);
  const lettersOn = await client.rpc("set_staff_part", {
    p_organisation_id: owner.orgId,
    p_part: "letters",
    p_enabled: true,
  });
  expect(lettersOn.error).toBeNull();
  await toDocuments("letters");
  await expect(page.locator("#letters")).toBeInViewport(NAV);

  // And their joining list (2.3), in Overview.
  const toChecklists = async () => {
    await page.goto("about:blank");
    await page.goto(`/app/people/${musa}#checklists`);
    await expect(tab(page, "Overview")).toHaveAttribute("aria-current", "page", NAV);
    await expect(
      page.getByRole("heading", { level: 2, name: "Job and mapping", exact: true }),
    ).toBeVisible(NAV);
  };
  await toChecklists();
  await expect(page.locator("#checklists")).toHaveCount(0);
  const checklistsOn = await client.rpc("set_staff_part", {
    p_organisation_id: owner.orgId,
    p_part: "checklists",
    p_enabled: true,
  });
  expect(checklistsOn.error).toBeNull();
  await toChecklists();
  await expect(page.locator("#checklists")).toBeInViewport(NAV);

  // The same for the company's own fields (2.5): before it has one, and once it has.
  const toOwnFields = async () => {
    await page.goto("about:blank");
    await page.goto(`/app/people/${musa}#own-fields`);
    await expect(tab(page, "Overview")).toHaveAttribute("aria-current", "page", NAV);
    await expect(
      page.getByRole("heading", { level: 2, name: "Job and mapping", exact: true }),
    ).toBeVisible(NAV);
  };
  await toOwnFields();
  await expect(page.locator("#own-fields")).toHaveCount(0);
  const field = await client.rpc("save_person_field", {
    p_organisation_id: owner.orgId,
    p_field_id: null as unknown as string,
    p_name: "Uniform size",
    p_kind: "text",
    p_choices: [],
    p_visibility: "open",
    p_is_filter: false,
  });
  expect(field.error).toBeNull();
  await toOwnFields();
  await expect(page.locator("#own-fields")).toBeInViewport(NAV);

  // And for what they hold (2.4), with the part off and on.
  const toEquipment = async () => {
    await page.goto("about:blank");
    await page.goto(`/app/people/${musa}#equipment`);
    await expect(tab(page, "Overview")).toHaveAttribute("aria-current", "page", NAV);
    await expect(
      page.getByRole("heading", { level: 2, name: "Job and mapping", exact: true }),
    ).toBeVisible(NAV);
  };
  await toEquipment();
  await expect(page.locator("#equipment")).toHaveCount(0);
  const equipmentOn = await client.rpc("set_staff_part", {
    p_organisation_id: owner.orgId,
    p_part: "equipment",
    p_enabled: true,
  });
  expect(equipmentOn.error).toBeNull();
  await toEquipment();
  await expect(page.locator("#equipment")).toBeInViewport(NAV);

  // Lira's drafted query rides after the #, so it never reaches the server on its way to More.
  const draft = "eyJhIjoxfQ";
  const asked: string[] = [];
  page.on("request", (r) => asked.push(`${r.url()} ${JSON.stringify(r.headers())}`));
  await page.goto("about:blank");
  await page.goto(`/app/people/${musa}#query-draft=${draft}.1796380000.${"A".repeat(43)}`);
  await expect(seen(page, "hr-query-draft-notice")).toBeVisible(NAV);
  await expect(tab(page, "More")).toHaveAttribute("aria-current", "page");
  expect(new URL(page.url()).hash).toBe("#hr-file");
  // Neither in an address nor in a header (Next sends the page's own address in some).
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.filter((sent) => sent.includes("query-draft") || sent.includes(draft))).toEqual([]);

  // An operations manager has no More: the link opens the page at Overview.
  const context = await browser.newContext({ baseURL, viewport: page.viewportSize() ?? undefined });
  try {
    const theirs = await context.newPage();
    await signIn(theirs, ops);
    await theirs.goto(`/app/people/${musa}?tab=more#end`);
    await expect(seen(theirs, "person-tabs").getByRole("link")).toHaveText(
      ["Overview", "Pay and bank", "Time and leave", "Documents"],
      NAV,
    );
    await expect(tab(theirs, "Overview")).toHaveAttribute("aria-current", "page");
    await expect(theirs.getByRole("heading", { name: "End employment" })).toHaveCount(0);
    // Their bank details stay masked, and nothing on them can be changed.
    await tab(theirs, "Pay and bank").click();
    await expect(theirs.getByRole("heading", { name: "Bank details", exact: true })).toBeVisible(
      NAV,
    );
    await expect(theirs.getByRole("heading", { name: "Pay", exact: true })).toHaveCount(0);
    await expect(theirs.getByRole("form", { name: "Change bank details" })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("someone who has left keeps their page, with nothing to change", async ({ page }) => {
  const owner = await createOwner("tabs-left", `Leavers ${uniqueSuffix()}`);
  const left = await addWorker(owner, { status: "ended", end_date: lagosDay(-3) });
  await signIn(page, owner);
  await page.goto(`/app/people/${left}`);
  await expect(page.getByText(/^Left on /)).toBeVisible(NAV);
  await expect(page.getByText("Not set: department, site, line manager")).toBeVisible();
  await expect(page.getByTestId("not-set")).toHaveCount(0);
  await tab(page, "More").click();
  await expect(page.getByRole("heading", { name: "Their data" })).toBeVisible(NAV);
  await expect(page.getByRole("heading", { name: "End employment" })).toHaveCount(0);
  await tab(page, "Time and leave").click();
  await expect(page.getByRole("heading", { name: /^Leave \d{4}$/ })).toBeVisible(NAV);
  await expect(page.getByText("Change for this person")).toHaveCount(0);
});
