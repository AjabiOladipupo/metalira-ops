/**
 * Slice 13.6 in the browser, at 390px and 1440px through the Playwright projects: one checklist
 * open at a time on Home, payments to match, one "New invoice" button, a draft contract that leads
 * with its next part and keeps its rarer fields under "More", Settings > Company as four pages, and
 * the offer to turn Lira on.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { seedPostedGoldenInvoices } from "../rls/helpers/payments";
import { adminClient, pgClient } from "../rls/helpers/supabase";
import { seedGoldenUnbilled } from "../rls/helpers/unbilled";
import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
  type TestAccount,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 30_000 };
const BASE = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;
const seen = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true });

async function expectNoHorizontalScroll(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
}

async function signIn(page: Page, who: TestAccount) {
  await page.context().clearCookies();
  await signInViaUi(page, who.email, who.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
}

async function sql(run: (db: Awaited<ReturnType<typeof pgClient>>) => Promise<unknown>) {
  const db = await pgClient();
  try {
    await run(db);
  } finally {
    await db.end();
  }
}

/** The menu opens once React has the page, so press until it is there. */
async function openNewInvoice(page: Page) {
  const menu = page.getByRole("menu", { name: "New invoice" });
  await expect(async () => {
    await seen(page, "new-invoice").click({ timeout: 2_000 });
    await expect(menu).toBeVisible({ timeout: 2_000 });
  }).toPass(NAV);
  return menu;
}

test("Home opens one checklist at a time and keeps the others to a line", async ({ page }) => {
  test.setTimeout(150_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("hs-lists", `Checklists ${suffix}`);
  await sql((db) =>
    db.query(
      `insert into public.company_setup_answers
         (organisation_id, industry, staff_band, sends_invoices, runs_payroll, created_by)
       values ($1, 'security', '11_50', true, true, $2)`,
      [owner.orgId, owner.userId],
    ),
  );
  const admin = adminClient();
  const client = await admin.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: `Coastline ${suffix}`,
    p_contact_email: "accounts@coastline.example",
  });
  expect(client.error).toBeNull();
  const worker = await admin.from("workers").insert({
    organisation_id: owner.orgId,
    staff_id: "HS-001",
    first_name: "Musa",
    last_name: "Ibrahim",
    employment_type: "permanent",
    start_date: "2025-01-06",
  });
  expect(worker.error).toBeNull();
  const rate = await admin.from("pay_rates").insert({
    organisation_id: owner.orgId,
    worker_id: (
      await admin.from("workers").select("id").eq("organisation_id", owner.orgId).single()
    ).data!.id,
    pay_type: "monthly",
    basic_kobo: 150_000_00,
    housing_kobo: 0,
    transport_kobo: 0,
    other_allowances_kobo: 0,
    effective_from: "2025-01-06",
  });
  expect(rate.error).toBeNull();

  await signIn(page, owner);
  await page.goto("/app");
  const [setup, bill, payroll] = [
    seen(page, "setup-checklist"),
    seen(page, "bill-checklist"),
    seen(page, "payroll-checklist"),
  ];
  await expect(payroll).toBeVisible(NAV);
  // The first is open; the others say their name and how far they are, and nothing else.
  await expect(setup.getByTestId("setup-item-company")).toBeVisible();
  await expect(bill.getByRole("heading", { name: "Get ready to bill" })).toBeVisible();
  await expect(bill.getByTestId("bill-checklist-count")).toHaveText("2 of 5 done");
  await expect(bill.getByTestId("bill-item-bank")).toBeHidden();
  await expect(payroll.getByTestId("payroll-checklist-count")).toHaveText(/^\d of \d done$/);
  await expect(payroll.getByTestId("payroll-item-run")).toBeHidden();
  await expectNoHorizontalScroll(page);

  // Opening one closes the one before it.
  await bill.locator("summary").click();
  await expect(bill.getByTestId("bill-item-bank")).toBeVisible();
  await expect(setup.getByTestId("setup-item-company")).toBeHidden();
  await payroll.locator("summary").click();
  await expect(payroll.getByTestId("payroll-item-run")).toBeVisible();
  await expect(bill.getByTestId("bill-item-bank")).toBeHidden();
  await expectNoHorizontalScroll(page);

  // Hiding the first opens the next one Home has.
  await setup.locator("summary").click();
  await setup.getByRole("button", { name: "Hide this checklist" }).click();
  await expect(setup).toHaveCount(0, NAV);
  await page.reload();
  await expect(bill.getByTestId("bill-item-bank")).toBeVisible(NAV);
  await expect(payroll.getByTestId("payroll-item-run")).toBeHidden();
});

test("payments to match show on Home for those who match them, and New invoice for those who draft", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("hs-money", `Tidy Spaces ${suffix}`);
  const finance = await createAccount("hs-finance", "Folake Ade");
  const ops = await createAccount("hs-ops", "Tunde Bello");
  const manager = await createAccount("hs-admin", "Bola Ade");
  await addMembership(owner.orgId, finance.userId, "finance");
  await addMembership(owner.orgId, ops.userId, "ops_manager");
  await addMembership(owner.orgId, manager.userId, "admin");
  const seed = await seedGoldenUnbilled(owner.orgId, {
    withJobs: true,
    forPosting: { ownerId: owner.userId },
  });
  await seedPostedGoldenInvoices(owner.orgId, seed, owner.userId);

  // Finance imports the October statement: one credit pays its invoice exactly, the rest wait.
  await signIn(page, finance);
  await page.goto("/app/collections/statements");
  const upload = page.getByRole("form", { name: "Import bank statement" });
  const name = "generic-october-2026.csv";
  await upload.getByLabel("Statement file").setInputFiles({
    name,
    mimeType: "text/csv",
    buffer: readFileSync(path.join(process.cwd(), "fixtures", "statements", name)),
  });
  await upload.getByRole("button", { name: "Upload and read" }).click();
  await page.getByRole("button", { name: "Check the lines" }).click(NAV);
  await page.getByRole("button", { name: "Import 8 lines" }).click(NAV);
  await expect(page.getByTestId("payments-matched")).toContainText("2 credits waiting", NAV);
  const admin = adminClient();
  const credits = await admin
    .from("bank_statement_lines")
    .select("id, amount_kobo::text")
    .eq("organisation_id", owner.orgId)
    .eq("direction", "credit")
    .eq("status", "new");
  const count = credits.data!.length;
  expect(count).toBe(5);
  const naira = Math.round(
    credits.data!.reduce((sum, l) => sum + Number(l.amount_kobo), 0) / 100,
  ).toLocaleString("en-NG");

  await page.goto("/app");
  const row = seen(page, "today-payments_to_match");
  await expect(row).toContainText(
    `₦${naira} · ${count} payments into your bank account to match to invoices.`,
    NAV,
  );
  await expectNoHorizontalScroll(page);
  // The button opens the tab that holds them, and Money in counts the same ones.
  await row.getByRole("link", { name: "Match payments" }).click();
  await expect(page).toHaveURL(/\/app\/collections\?tab=suggested$/, NAV);
  const tab = async (id: string) =>
    Number((await seen(page, id).textContent())!.replace(/^.* · /, ""));
  await expect(seen(page, "tab-suggested")).toBeVisible(NAV);
  expect((await tab("tab-suggested")) + (await tab("tab-unmatched"))).toBe(count);

  // Finance drafts, but runs no projects. This company isn't a services one: no deposit.
  await page.goto("/app/invoices");
  let menu = await openNewInvoice(page);
  await expect(menu.getByRole("menuitem")).toHaveCount(3);
  await expect(menu.getByTestId("new-invoice-work")).toContainText("This is the usual way.");
  await expect(menu.getByTestId("new-invoice-cost")).toContainText("Rebill to the client");
  await expectNoHorizontalScroll(page);
  await menu.getByTestId("new-invoice-job").click();
  await expect(page).toHaveURL(/\/contracts\/[0-9a-f-]{36}\/jobs\/new$/, NAV);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Record a completed job", NAV);

  // An operations manager and an admin open Money in, but its lines are not shown to them.
  await signIn(page, ops);
  await page.goto("/app");
  await expect(seen(page, "needs-you-today")).toBeVisible(NAV);
  await expect(page.getByTestId("today-payments_to_match")).toHaveCount(0);
  await signIn(page, manager);
  await page.goto("/app");
  await expect(seen(page, "needs-you-today")).toBeVisible(NAV);
  await expect(page.getByTestId("today-payments_to_match")).toHaveCount(0);
  // The admin reads invoices and drafts none: no button that would refuse them.
  await page.goto("/app/invoices");
  await expect(page.getByRole("heading", { level: 1, name: "Invoices" })).toBeVisible(NAV);
  await expect(page.getByRole("link", { name: "See Ready to bill" })).toHaveAttribute(
    "href",
    "/app/unbilled",
  );
  await expect(page.getByTestId("new-invoice")).toHaveCount(0);

  // A services company bills deposits; Simple mode leaves Costs out here as it does in the menu.
  await sql(async (db) => {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      "update public.organisations set business_type = 'services', app_mode = 'simple' where id = $1",
      [owner.orgId],
    );
    await db.query("commit");
  });
  await signIn(page, owner);
  await page.goto("/app/invoices");
  menu = await openNewInvoice(page);
  await expect(menu.getByTestId("new-invoice-cost")).toHaveCount(0);
  await expect(menu.getByTestId("new-invoice-final")).toHaveCount(0);
  await menu.getByTestId("new-invoice-deposit").click();
  await expect(page).toHaveURL(/\/app\/invoices\/new-deposit$/, NAV);
});

test("a draft contract leads with its next part, and More keeps what most leave alone", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("hs-contract", `Kola Guarding ${suffix}`);
  const admin = adminClient();
  const { data: clientId, error } = await admin.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: "Coastline Logistics",
    p_contact_email: "accounts@coastline.example",
    p_site_name: "Apapa Warehouse 3",
  });
  expect(error).toBeNull();
  await signIn(page, owner);

  // A refused field under More opens it, and what the other fields held is still there.
  await page.goto(`/app/clients/${clientId}/contracts/new`);
  const form = page.getByRole("form", { name: "Add contract" });
  const more = form.getByTestId("more-fields");
  const coverage = form.getByRole("textbox", { name: "Coverage target (%)" });
  await expect(more).toBeVisible(NAV);
  await expect(more.locator("summary")).toContainText("payment terms, Company terms (");
  await expect(coverage).toBeHidden();
  await form.getByRole("textbox", { name: "Contract name" }).fill("Coastline guarding");
  await more.locator("summary").click();
  await coverage.fill("400");
  await form.getByRole("textbox", { name: "SLA notes" }).fill("Relief within 2 hours");
  await more.locator("summary").click();
  await expect(coverage).toBeHidden();
  await expectNoHorizontalScroll(page);
  await form.getByRole("button", { name: "Add contract" }).click();
  await expect(coverage).toBeVisible(NAV);
  await expect(coverage).toHaveValue("400");
  await expect(coverage).toHaveAttribute("aria-invalid", "true");

  // Closed with the mistake still in it, the next refusal opens it again.
  await more.locator("summary").click();
  await expect(coverage).toBeHidden();
  await form.getByRole("button", { name: "Add contract" }).click();
  await expect(coverage).toBeVisible(NAV);

  // Closed again, everything in it is sent as before.
  await coverage.fill("98");
  await more.locator("summary").click();
  await expect(coverage).toBeHidden();
  await form.getByRole("button", { name: "Add contract" }).click();
  await expect(page).toHaveURL(/\/contracts\/[0-9a-f-]{36}\?tab=rates$/, NAV);
  const base = page.url().replace(/\?.*$/, "");
  const contractId = base.split("/").at(-1)!;
  const saved = await admin
    .from("contracts")
    .select("sla, billing_terms_days, reference, vat_applies")
    .eq("id", contractId)
    .single();
  expect(saved.data).toMatchObject({
    sla: { coverage_target_bps: 9800, notes: "Relief within 2 hours" },
    billing_terms_days: null,
    reference: "CTR-0001",
    vat_applies: false,
  });

  // The contract: what is left first, one button to the form that does it.
  const next = seen(page, "contract-next-part");
  await page.goto(base);
  await expect(next).toContainText("Add the posts first.", NAV);
  await expect(seen(page, "contract-next-button")).toHaveAttribute(
    "href",
    new RegExp(`/contracts/${contractId}/headcount/new$`),
  );
  await expect(next.getByRole("link", { name: "See the whole list" })).toHaveAttribute(
    "href",
    new RegExp(`/contracts/${contractId}/activate$`),
  );
  // Its service level is filled in, so More is open on the contract.
  await expect(page.getByText("Relief within 2 hours")).toBeVisible();
  await expectNoHorizontalScroll(page);

  // The rate card: a wrong WHT rate is under More, and closing it doesn't hide the mistake.
  await page.goto(`${base}/rates`);
  const line = page.getByRole("listitem", { name: "Rate line 1" });
  const wht = line.getByRole("textbox", { name: "WHT (%)" });
  await expect(line.getByTestId("more-fields")).toContainText("More: Services, WHT 2%", NAV);
  await expect(wht).toBeHidden();
  await line.getByRole("textbox", { name: "Role" }).fill("Guard");
  await line.getByRole("textbox", { name: "Rate (₦)", exact: true }).fill("12,500");
  await line.locator("summary").click();
  await wht.fill("250");
  await line.locator("summary").click();
  await expect(wht).toBeHidden();
  await page.getByRole("button", { name: "Review" }).click();
  await expect(wht).toBeVisible();
  // Left blank it saves the usual rate, and the closed line says so.
  await wht.fill("");
  await expect(line.locator("summary")).toContainText("WHT 2% (usual)");
  await line.locator("summary").click();
  await page.getByRole("button", { name: "Review" }).click();
  await expect(page.getByTestId("rate-preview-summary")).toContainText("Adds the rate card from");
  await page.getByRole("button", { name: "Save rate card" }).click();
  await expect(page.getByRole("list", { name: "Rate card versions" })).toContainText(
    "Services · 2%",
    NAV,
  );

  // Finance reads the contract and changes none of it: no button to press.
  const finance = await createAccount("hs-contract-fin", "Folake Ade");
  await addMembership(owner.orgId, finance.userId, "finance");
  await signIn(page, finance);
  await page.goto(base);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Coastline guarding", NAV);
  await expect(page.getByTestId("contract-next-part")).toHaveCount(0);
});

test("Settings > Company is four pages, and every old link still arrives", async ({ page }) => {
  test.setTimeout(180_000);
  const owner = await createOwner("hs-settings", `Settings ${uniqueSuffix()}`);
  await signIn(page, owner);

  await page.goto("/app/settings");
  for (const [name, href] of [
    [/^Company details/, "/app/settings/company"],
    [/^App and features/, "/app/settings/app"],
    [/^Attendance/, "/app/settings/attendance-rules"],
    [/^Lira/, "/app/settings/lira"],
    [/^Invoice settings/, "/app/settings/billing"],
    [/^Your Metalira plan/, "/app/settings/subscription"],
  ] as const) {
    await expect(page.getByRole("link", { name }), href).toHaveAttribute("href", href, NAV);
  }

  // The four pages, one from the other.
  await page.getByRole("link", { name: /^Company details/ }).click();
  const tabs = page.getByRole("navigation", { name: "Company settings" }).filter({ visible: true });
  await expect(tabs.getByRole("link")).toHaveText(
    ["Company details", "App and features", "Attendance", "Lira"],
    NAV,
  );
  for (const [tab, region] of [
    ["App and features", "Modules"],
    ["Attendance", "Late and no-show"],
    ["Lira", "Lira for managers"],
    ["Company details", "Business details"],
  ] as const) {
    await tabs.getByRole("link", { name: tab }).click();
    await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true })).toHaveText(
      tab,
      NAV,
    );
    await expect(
      page.getByRole("region", { name: region, exact: true }).filter({ visible: true }),
    ).toBeVisible(NAV);
    await expectNoHorizontalScroll(page);
  }

  // Old addresses, anchor and all, whether typed or followed.
  for (const [hash, to] of [
    ["modules", "app"],
    ["words", "app"],
    ["team-chat", "app"],
    ["attendance", "attendance-rules"],
    ["lira", "lira"],
  ] as const) {
    await page.goto(`/app/settings/company#${hash}`);
    await expect(page).toHaveURL(new RegExp(`/app/settings/${to}#${hash}$`), NAV);
    // And shows the part itself, not only its page.
    await expect(page.locator(`#${hash}`).filter({ visible: true })).toBeInViewport(NAV);
    await page.goto("/app/settings");
  }
  await page.goto("/app/settings/company#data-protection");
  await expect(page.locator("#data-protection")).toBeVisible(NAV);
  await expect(page).toHaveURL(/\/app\/settings\/company#data-protection$/);

  // HR opens none of the four, as before, and still chooses who clocks in.
  const hr = await createAccount("hs-hr", "Hauwa Bello");
  await addMembership(owner.orgId, hr.userId, "hr");
  await signIn(page, hr);
  for (const part of ["company", "app", "attendance-rules", "lira"]) {
    await page.goto(`/app/settings/${part}`);
    await expect(page, part).toHaveURL(/\/no-access$/, NAV);
  }
  await page.goto("/app/settings/attendance");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Who clocks in", NAV);

  // With Shifts off the late minutes go, as they did from the Company page.
  const off = await adminClient()
    .from("organisations")
    .update({ shifts_enabled: false })
    .eq("id", owner.orgId);
  expect(off.error).toBeNull();
  await signIn(page, owner);
  await page.goto("/app/settings/company");
  await expect(tabs.getByRole("link")).toHaveText(
    ["Company details", "App and features", "Lira"],
    NAV,
  );
});

test("Home offers an owner Lira once, says what it reads, and never switches it on", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const owner = await createOwner("hs-lira", `Lira Offer ${uniqueSuffix()}`);
  const superAdmin = await createAccount("hs-lira-super", "Bola Ade");
  await addMembership(owner.orgId, superAdmin.userId, "super_admin");
  const cookie = { name: "metalira-lira-test-model", value: "1", url: BASE };
  const enabled = async () =>
    (
      await adminClient()
        .from("organisations")
        .select("lira_enabled")
        .eq("id", owner.orgId)
        .single()
    ).data!.lira_enabled;

  // Only an owner can turn it on, so only an owner is offered it.
  await signIn(page, superAdmin);
  await page.context().addCookies([cookie]);
  await page.goto("/app");
  await expect(seen(page, "needs-you-today")).toBeVisible(NAV);
  await expect(page.getByTestId("lira-offer")).toHaveCount(0);

  await signIn(page, owner);
  await page.context().addCookies([cookie]);
  await page.goto("/app");
  const offer = seen(page, "lira-offer");
  await expect(offer).toContainText("Lira is off for your company", NAV);
  await expect(offer).toContainText("the same records and screens they can open");
  await expect(offer).toContainText("external AI processor (OpenRouter) hosted outside Nigeria");
  await expect(offer).toContainText("Never your bank, NIN, BVN");
  await expect(offer).toContainText("Crew supervisors can ask about their own crew");
  await expectNoHorizontalScroll(page);

  await offer.getByRole("link", { name: "Open the Lira setting" }).click();
  await expect(page).toHaveURL(/\/app\/settings\/lira$/, NAV);
  await expect(seen(page, "lira-state")).toHaveText("Lira is off", NAV);
  expect(await enabled()).toBe(false);

  await page.goto("/app");
  await offer.getByRole("button", { name: "Not now" }).click(NAV);
  await expect(offer).toHaveCount(0);
  await page.reload();
  await expect(seen(page, "needs-you-today")).toBeVisible(NAV);
  await expect(offer).toHaveCount(0);
  expect(await enabled()).toBe(false);
});
