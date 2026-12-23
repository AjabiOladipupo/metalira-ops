import { randomBytes, randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { adminClient } from "../rls/helpers/supabase";
import { pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";
import { pickStartAnswer, startFormReady } from "./helpers/setup";

/**
 * Slice 11.5 (docs/PHASE_11.md "11.5"): the first-day questions after sign-up, then a five-step
 * checklist on Home whose ticks come from real rows. The older six-step wizard is in
 * company-setup.spec.ts.
 *
 * Slice 12.1 (docs/PHASE_12.md "12.1"): a shop that works for no other organisation gets no
 * billing and no Projects, and reaches its first branch without reading the word "client".
 */

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

const cont = (page: Page) => page.getByRole("button", { name: "Continue", exact: true });
/** The answers a company would have given: a rostered security company that runs payroll. */
async function seedAnswers(orgId: string, userId: string) {
  const db = await pgClient();
  try {
    await db.query(
      `insert into public.company_setup_answers
         (organisation_id, industry, staff_band, sends_invoices, runs_payroll, created_by)
       values ($1, 'security', '11_50', true, true, $2)`,
      [orgId, userId],
    );
  } finally {
    await db.end();
  }
}

test("a new owner answers the questions and lands on Home with a five-step checklist", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("start", `Start Co ${suffix}`, { setupDone: false });
  await signInViaUi(page, owner.email, owner.password);

  // One short screen, not the six-step wizard.
  await expect(page).toHaveURL(/\/app\/setup\/start$/, { timeout: 15_000 });
  await startFormReady(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Set up your company");
  await expect(page.getByRole("textbox", { name: "Company name" })).toHaveValue(
    `Start Co ${suffix}`,
  );
  await expect(page.getByText(/₦/)).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await expect(page.getByTestId("setup-plan-summary")).toHaveText(
    "Answer the questions above to see what gets switched on.",
  );

  // Nothing answered: each question says so, and nothing is saved.
  await cont(page).click();
  await expect(page.getByText("Choose what kind of organisation you are")).toBeVisible();
  await expect(page.getByText("Choose how many staff you have")).toBeVisible();
  await expect(page.getByText("Choose the head office state")).toBeVisible();
  await expect(page).toHaveURL(/\/app\/setup\/start$/);

  await page.getByRole("combobox", { name: "Head office state" }).selectOption("Lagos");
  await pickStartAnswer(page, /^Security/);
  await pickStartAnswer(page, "11 to 50");
  await pickStartAnswer(page, /^Yes, and we invoice them from Metalira/);
  await pickStartAnswer(page, "Yes", { group: "Do you run payroll here?" });
  await expect(page.getByTestId("setup-plan-summary")).toHaveText(
    "This turns on 3 parts: Shifts, People and Payroll. Your company is set up as a workforce business.",
  );
  await expectNoHorizontalScroll(page);
  await cont(page).click();

  // Home, with the checklist above what needs the owner today.
  await expect(page).toHaveURL(/\/app$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Home", { timeout: 15_000 });
  const checklist = page.getByTestId("setup-checklist");
  await expect(checklist.getByTestId("setup-checklist-count")).toHaveText("1 of 7 done");
  await expect(checklist.getByTestId("setup-item-company")).toHaveAttribute("data-done", "true");
  for (const key of ["site", "people", "needs", "roster", "app", "clock_in"]) {
    await expect(checklist.getByTestId(`setup-item-${key}`)).toHaveAttribute("data-done", "false");
  }
  await expect(checklist.getByRole("link", { name: "Start Add your first site" })).toHaveAttribute(
    "href",
    "/app/clients/new",
  );
  await expect(checklist.getByRole("link", { name: "Add an office instead" })).toHaveAttribute(
    "href",
    "/app/settings/offices/new",
  );
  await expect(checklist.getByRole("link", { name: "Add one person" })).toHaveAttribute(
    "href",
    "/app/people/new",
  );
  await expect(checklist.getByRole("link", { name: "Open Add your people" })).toHaveAttribute(
    "href",
    "/app/people/import",
  );
  await expectNoHorizontalScroll(page);

  // The step opens the real form.
  await checklist.getByRole("link", { name: "Start Add your first site" }).click();
  await expect(page).toHaveURL(/\/app\/clients\/new$/);

  // The questions are asked once: the screen now goes to Home.
  await page.goto("/app/setup/start");
  await expect(page).toHaveURL(/\/app$/);

  // The answers, the parts switched on and the audit trail.
  const admin = adminClient();
  const answers = await admin
    .from("company_setup_answers")
    .select("industry, staff_band, has_clients, sends_invoices, runs_payroll, created_by")
    .eq("organisation_id", owner.orgId);
  expect(answers.data).toEqual([
    {
      industry: "security",
      staff_band: "11_50",
      has_clients: true,
      sends_invoices: true,
      runs_payroll: true,
      created_by: owner.userId,
    },
  ]);
  const org = await admin
    .from("organisations")
    .select(
      "business_type, industry, head_office_state, shifts_enabled, people_enabled, payroll_enabled, billing_enabled, projects_enabled, setup_step",
    )
    .eq("id", owner.orgId)
    .single();
  expect(org.data).toMatchObject({
    business_type: "workforce",
    industry: "security_facility",
    head_office_state: "Lagos",
    shifts_enabled: true,
    people_enabled: true,
    payroll_enabled: true,
    billing_enabled: true,
    projects_enabled: true,
    setup_step: 6,
  });
  const audit = await admin
    .from("audit_log")
    .select("action, actor_id")
    .eq("organisation_id", owner.orgId)
    .eq("action", "company.setup_answers_saved");
  expect(audit.data).toEqual([{ action: "company.setup_answers_saved", actor_id: owner.userId }]);
});

test("ticks come from real rows, and hiding the checklist stays hidden", async ({ page }) => {
  test.setTimeout(120_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("ticks", `Ticks Co ${suffix}`);
  await seedAnswers(owner.orgId, owner.userId);
  const companyAdmin = await createAccount("ticks-admin", "Company Admin");
  await addMembership(owner.orgId, companyAdmin.userId, "admin");

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  const checklist = page.getByTestId("setup-checklist");
  await expect(checklist.getByTestId("setup-checklist-count")).toHaveText("1 of 7 done");

  // A site and a person, added with the secret key: the card follows the data, not a click.
  const admin = adminClient();
  const { data: clientId, error } = await admin.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: "Coastline Logistics",
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@coastline.example",
  });
  expect(error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({
      organisation_id: owner.orgId,
      client_id: clientId!,
      name: "Apapa Warehouse 3",
    } as never)
    .select("id")
    .single();
  expect(site.error).toBeNull();
  await page.reload();
  await expect(checklist.getByTestId("setup-checklist-count")).toHaveText("2 of 7 done");
  await expect(checklist.getByTestId("setup-item-site")).toHaveAttribute("data-done", "true");
  await expect(checklist.getByTestId("setup-item-people")).toHaveAttribute("data-done", "false");

  const worker = await admin.from("workers").insert({
    id: randomUUID(),
    organisation_id: owner.orgId,
    staff_id: "MO-0114",
    first_name: "Musa",
    last_name: `Ibrahim ${suffix}`,
    employment_type: "permanent",
    start_date: "2024-03-03",
    bank_name: "Access Bank",
    account_name: "Musa Ibrahim",
    bank_account_enc: `\\x${randomBytes(48).toString("hex")}`,
    bank_account_last4: "1234",
  });
  expect(worker.error).toBeNull();
  await page.reload();
  await expect(checklist.getByTestId("setup-checklist-count")).toHaveText("3 of 7 done");
  await expect(checklist.getByTestId("setup-item-people")).toHaveAttribute("data-done", "true");
  // Slice 13.1: what comes between the site and the roster, opening the client's contract form,
  // and how many people are not on the worker app yet.
  await expect(
    checklist.getByRole("link", { name: "Start Say who you need and what you charge" }),
  ).toHaveAttribute("href", `/app/clients/${clientId}/contracts/new`);
  await expect(checklist.getByTestId("setup-item-app")).toContainText(
    "1 person hasn't been invited to the worker app",
  );
  await expect(
    checklist.getByRole("link", { name: "Open Get workers onto the app" }),
  ).toHaveAttribute("href", "/app/people/invites");

  // Hide it: gone now, and still gone after a reload.
  await checklist.getByRole("button", { name: "Hide this checklist" }).click();
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0, { timeout: 15_000 });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Home");
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
  const hidden = await admin
    .from("setup_checklist_dismissals")
    .select("user_id")
    .eq("organisation_id", owner.orgId);
  expect(hidden.data).toEqual([{ user_id: owner.userId }]);

  // Hiding is the owner's own: the admin still sees theirs. An admin can't open the people
  // import (owner, super admin and HR only), so "Add your people" is left out of their card
  // and the count is out of 6: company details and the site are done.
  await page.context().clearCookies();
  await signInViaUi(page, companyAdmin.email, companyAdmin.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  const adminChecklist = page.getByTestId("setup-checklist");
  await expect(adminChecklist.getByTestId("setup-checklist-count")).toHaveText("2 of 6 done");
  await expect(adminChecklist.getByTestId("setup-item-people")).toHaveCount(0);
  await expect(adminChecklist.getByTestId("setup-item-site")).toHaveAttribute("data-done", "true");
});

test("a company with no staff starts from clients, and HR never sees the checklist", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("nostaff", `Studio ${suffix}`);
  const db = await pgClient();
  try {
    await db.query(
      `insert into public.company_setup_answers
         (organisation_id, industry, staff_band, sends_invoices, runs_payroll, created_by)
       values ($1, 'other', 'none', true, false, $2)`,
      [owner.orgId, owner.userId],
    );
    await db.query(
      "update public.organisations set shifts_enabled = false, payroll_enabled = false, people_enabled = false where id = $1",
      [owner.orgId],
    );
  } finally {
    await db.end();
  }
  const hr = await createAccount("nostaff-hr", "Hauwa Bello");
  await addMembership(owner.orgId, hr.userId, "hr");

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  const checklist = page.getByTestId("setup-checklist");
  await expect(checklist.getByTestId("setup-checklist-count")).toHaveText("1 of 4 done");
  for (const key of ["company", "client", "contract", "invoice"]) {
    await expect(checklist.getByTestId(`setup-item-${key}`)).toBeVisible();
  }
  await expect(checklist.getByTestId("setup-item-roster")).toHaveCount(0);
  await expect(checklist.getByTestId("setup-item-site")).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  await page.context().clearCookies();
  await signInViaUi(page, hr.email, hr.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Home");
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
});

test("a shop answers no, reaches its first branch without the word client, and can turn billing on", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const NAV = { timeout: 20_000 };
  const CLIENT = /\bclients?\b/i;
  const suffix = uniqueSuffix();
  const owner = await createOwner("shop", `Suya Kitchens ${suffix}`, { setupDone: false });
  // The whole visible page each time, menu and side panel included, not only its main part.
  const noClientWord = () =>
    expect(page.getByText(CLIENT).filter({ visible: true })).toHaveCount(0);
  const menu = page.getByRole("navigation", { name: "Main" }).filter({ visible: true });

  await page.goto("/sign-up");
  await expect(page.getByRole("heading", { level: 1, name: "Create an account" })).toBeVisible(NAV);
  await noClientWord();
  await expect(page.getByText(/service compan/i).filter({ visible: true })).toHaveCount(0);

  await signInViaUi(page, owner.email, owner.password);

  await expect(page).toHaveURL(/\/app\/setup\/start$/, { timeout: 15_000 });
  await startFormReady(page);
  await expect(
    page.getByRole("group", { name: "What kind of organisation are you?" }),
  ).toBeVisible();
  await expect(
    page.getByRole("group", { name: "What kind of organisation are you?" }).getByRole("radio"),
  ).toHaveCount(8);
  await noClientWord();
  // Wide screens show the menu beside it, without the parts the screen still asks about.
  const wide = (page.viewportSize()?.width ?? 0) >= 1024;
  if (wide) {
    await expect(menu.getByRole("link", { name: "Settings" })).toBeVisible(NAV);
    await expect(menu.getByRole("link", { name: "Projects" })).toHaveCount(0);
  }
  await page.getByRole("combobox", { name: "Head office state" }).selectOption("Lagos");
  await pickStartAnswer(page, /^Shop or retail/);
  await pickStartAnswer(page, "11 to 50");
  await pickStartAnswer(page, /^No/, { group: "Do you do work for other organisations?" });
  await pickStartAnswer(page, "Yes", { group: "Do you run payroll here?" });
  // The screen says what stays off, and where to turn it on.
  await expect(page.getByTestId("setup-plan-summary")).toHaveText(
    "This turns on 3 parts: Shifts, People and Payroll. Billing and Projects are left off your menu. Turn them on any time in Settings, App and features, under Modules.",
  );
  await noClientWord();
  await expectNoHorizontalScroll(page);
  await cont(page).click();

  // Home: the first step is a branch.
  await expect(page).toHaveURL(/\/app$/, { timeout: 30_000 });
  const checklist = page.getByTestId("setup-checklist").filter({ visible: true });
  await expect(checklist.getByTestId("setup-checklist-count")).toHaveText("1 of 7 done", NAV);
  await noClientWord();
  await expect(checklist.getByTestId("setup-way-back")).toContainText(
    "Billing and Projects are off. To invoice other organisations, open Modules",
  );
  await checklist.getByRole("link", { name: "Start Add your first branch" }).click();
  await expect(page).toHaveURL(/\/app\/settings\/offices\/new$/, NAV);
  const name = page.getByRole("textbox", { name: "Office name" });
  await expect(name).toBeVisible(NAV);
  await noClientWord();
  await name.fill("Yaba branch");
  await page
    .getByRole("button", { name: /^(Add|Save|Create)/ })
    .filter({ visible: true })
    .click();
  await expect(page).toHaveURL(/\/app\/settings\/offices\/[0-9a-f-]{36}/, NAV);
  await expect(
    page.getByRole("heading", { level: 1, name: "Yaba branch" }).filter({ visible: true }),
  ).toBeVisible(NAV);
  await noClientWord();

  const sections = async () =>
    (
      await adminClient()
        .from("organisations")
        .select("industry, billing_enabled, projects_enabled")
        .eq("id", owner.orgId)
        .single()
    ).data;
  expect(await sections()).toEqual({
    industry: "retail",
    billing_enabled: false,
    projects_enabled: false,
  });

  // The way back is where the first-day screen said it is.
  await page.goto("/app/settings/app");
  const form = page.getByTestId("sections-form").filter({ visible: true });
  await expect(form).toBeVisible(NAV);
  const save = form.getByRole("button", { name: "Save parts of the app" });
  await expect(async () => {
    await form.getByRole("checkbox", { name: /^Clients and billing/ }).check();
    await expect(save).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await save.click();
  await expect
    .poll(sections, NAV)
    .toEqual({ industry: "retail", billing_enabled: true, projects_enabled: false });
});

test("a menu link to Clients is back once the first-day screen is left or answered yes", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const NAV = { timeout: 20_000 };
  test.skip((page.viewportSize()?.width ?? 0) < 1024, "The menu is behind a button on phones");
  const owner = await createOwner("firm", `Harbour Guards ${uniqueSuffix()}`, { setupDone: false });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app\/setup\/start$/, { timeout: 15_000 });
  await startFormReady(page);
  const clients = page
    .getByRole("navigation", { name: "Main" })
    .filter({ visible: true })
    .getByRole("link", { name: "Clients and billing" });
  await expect(clients).toHaveCount(0);
  // The page itself is not closed: only the link was left out.
  await page.goto("/app/clients");
  await expect(page.getByRole("heading", { level: 1, name: "Clients" })).toBeVisible(NAV);
  await expect(clients).toBeVisible(NAV);

  await page.goto("/app/setup/start");
  await startFormReady(page);
  await page.getByRole("combobox", { name: "Head office state" }).selectOption("Lagos");
  await pickStartAnswer(page, /^Security/);
  await pickStartAnswer(page, "11 to 50");
  await pickStartAnswer(page, /^Yes, and we invoice them from Metalira/);
  await pickStartAnswer(page, "Yes", { group: "Do you run payroll here?" });
  await cont(page).click();
  await expect(page).toHaveURL(/\/app$/, { timeout: 30_000 });
  await expect(clients).toBeVisible(NAV);
});
