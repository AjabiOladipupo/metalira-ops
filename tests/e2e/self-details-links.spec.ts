/**
 * Slice 11.11: workers fill in their own details by link. The owner opens an employee, asks for
 * their missing details and copies the link (Metalira sends no SMS or WhatsApp); the employee
 * opens it on a phone (390px), must type the phone number the company holds, and sends their RSA
 * PIN and bank account; the owner reviews them masked. The person who asked for the details never
 * applies the bank account (security review of PR #257): they apply the rest without it. A second
 * person checks the account name with the bank and applies it as a pending request, and a third
 * approves it; the approver sees who asked, who applied and the names side by side. The
 * add-employee screen points at this instead of asking for everything.
 *
 * The e2e build runs as production without a Resend key; "Copy a link" never needs one.
 */
import { expect, test, type Browser, type Page } from "@playwright/test";

import { adminClient } from "../rls/helpers/supabase";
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

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function signedInPage(browser: Browser, account: TestAccount): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signInViaUi(page, account.email, account.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  return page;
}

/** An account number the test resolver answers with the employee's own name (a last digit of 0 to 6). */
const MATCHING_ACCOUNT = "0123456780";

async function addEmployee(orgId: string, suffix: string, phone: string) {
  const lastName = `Bello ${suffix}`;
  const { data: worker, error } = await adminClient()
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `SD-${suffix}`.slice(0, 20),
      first_name: "Chidi",
      last_name: lastName,
      phone,
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return { id: worker!.id, lastName };
}

/** The person opens the employee, asks for the pension and bank sections and copies the link. */
async function askAndCopy(page: Page, workerId: string): Promise<string> {
  await page.goto(`/app/people/${workerId}`);
  const section = page.getByRole("region", { name: "Ask for their details" });
  await expect(section).toBeVisible();
  await expect(section).toContainText("Missing:");
  const form = section.getByRole("form", { name: "Ask for details" });
  await expect(form.getByRole("checkbox", { name: /Bank account/ })).toBeChecked();
  await expect(form.getByRole("checkbox", { name: /Pension/ })).toBeChecked();
  // No email address on file: the email button is off, the copy button works.
  await expect(form.getByRole("button", { name: "Email the link" })).toBeDisabled();
  await form.getByRole("checkbox", { name: /About you/ }).uncheck();
  await form.getByRole("checkbox", { name: /NIN and tax/ }).uncheck();
  await form.getByRole("button", { name: "Copy a link" }).click();
  const linkBox = section.getByTestId("details-link");
  await expect(linkBox).toHaveValue(/\/onboard\/details\/[0-9a-f]{64}$/, { timeout: 15_000 });
  const path = new URL(await linkBox.inputValue()).pathname;
  await expect(section.getByRole("status")).toContainText("can't be shown again");
  return path;
}

/** The employee, signed out, on a 390px phone, sends the RSA PIN, pension and bank account. */
async function employeeSends(
  browser: Browser,
  path: string,
  lastName: string,
  phoneOnFile: string,
  accountNumber: string,
) {
  const phone = await (
    await browser.newContext({ viewport: { width: 390, height: 844 } })
  ).newPage();
  await phone.goto(path);
  await expect(phone.getByRole("heading", { level: 1 })).toBeVisible();
  await expectNoHorizontalScroll(phone);
  const sheet = phone.getByRole("form", { name: "Your details" });
  // Only what was asked for.
  await expect(sheet.getByLabel("Date of birth")).toHaveCount(0);
  await expect(sheet.getByLabel("NIN", { exact: true })).toHaveCount(0);
  // A wrong phone number is refused, and nothing is sent.
  await sheet.getByLabel("Your phone number").fill("08000000000");
  await sheet.getByLabel("RSA PIN").fill("PEN100012344421");
  await sheet.getByRole("button", { name: "Send my details" }).click();
  await expect(
    phone.getByText("That isn't the phone number your employer has for you"),
  ).toBeVisible({ timeout: 15_000 });
  // The right one, written differently, works.
  await sheet
    .getByLabel("Your phone number")
    .fill(phoneOnFile.replace(/^(\d{4})(\d{3})(\d{4})$/, "$1 $2 $3"));
  await sheet.getByLabel("RSA PIN").fill("PEN100012344421");
  await sheet.getByLabel("Pension fund (PFA)").fill("Stanbic IBTC Pension");
  await sheet
    .getByLabel("Bank", { exact: true })
    .selectOption({ label: "GTBank (Guaranty Trust Bank)" });
  await sheet.getByLabel("Account number").fill(accountNumber);
  await sheet.getByLabel("Name on the account").fill(`Chidi ${lastName}`);
  await sheet.getByRole("button", { name: "Send my details" }).click();
  await expect(phone.getByRole("status")).toContainText("Your details were sent", {
    timeout: 15_000,
  });
  await expectNoHorizontalScroll(phone);
  // The link was single use.
  await phone.goto(path);
  await expect(phone.getByRole("status")).toContainText("Your details were sent");
}

test("owner asks for missing details and copies the link; the employee sends them; the owner applies all but the bank account", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("sd-owner", `Lekki Details ${suffix}`);
  // Three people can fill a bank account's three steps (ask, apply, approve), so the Bank section
  // starts ticked (review L1).
  const helper = await createAccount("sd-hr", "Ngozi Okoro");
  await addMembership(owner.orgId, helper.userId, "hr");
  const secondOwner = await createAccount("sd-owner2", "Another Owner");
  await addMembership(owner.orgId, secondOwner.userId, "owner");
  const phoneOnFile = "08035550142";
  const { id: workerId, lastName } = await addEmployee(owner.orgId, suffix, phoneOnFile);

  const ownerPage = await signedInPage(browser, owner);
  const path = await askAndCopy(ownerPage, workerId);

  // The link is not stored: the database holds only its hash.
  const { data: rows } = await adminClient()
    .from("worker_detail_links")
    .select("token_hash, status, sections")
    .eq("worker_id", workerId);
  expect(rows).toHaveLength(1);
  expect(rows![0]!.token_hash).not.toBe(path.split("/").at(-1));
  expect(rows![0]!.status).toBe("sent");

  await employeeSends(browser, path, lastName, phoneOnFile, MATCHING_ACCOUNT);

  // Nothing is on the record yet.
  const before = await adminClient()
    .from("workers")
    .select("rsa_pin_last4, bank_account_enc")
    .eq("id", workerId)
    .single();
  expect(before.data).toEqual({ rsa_pin_last4: null, bank_account_enc: null });

  // --- The owner reviews it masked. The owner asked for it, so the bank account is for someone
  // else to apply (a security review rule): the rest applies without it. -----------------------
  await ownerPage.goto("/app/people/details");
  const waiting = ownerPage.getByTestId("details-review-row").filter({ hasText: lastName });
  await expect(waiting).toBeVisible();
  await waiting.getByRole("link", { name: "Review" }).click();
  await expect(ownerPage.getByRole("heading", { level: 1 })).toHaveText(`Chidi ${lastName}`);
  await expect(ownerPage.getByText("•••• 4421")).toBeVisible();
  await expect(ownerPage.getByText("•••• 6780")).toBeVisible();
  await expect(ownerPage.getByText(MATCHING_ACCOUNT)).toHaveCount(0);
  await expect(ownerPage.getByText("PEN100012344421")).toHaveCount(0);
  await expect(ownerPage.getByTestId("details-asked-by-you")).toContainText(
    "You asked for these details, so someone else applies the bank account",
  );
  await expect(ownerPage.getByRole("button", { name: "Check the account name" })).toHaveCount(0);
  await expect(ownerPage.getByRole("button", { name: "Apply details" })).toHaveCount(0);
  await ownerPage.getByRole("button", { name: "Apply without the bank account" }).click();
  await expect(ownerPage.getByRole("status").filter({ hasText: "Details applied" })).toContainText(
    "without the bank account",
    { timeout: 20_000 },
  );

  const after = await adminClient()
    .from("workers")
    .select("rsa_pin_last4, pfa_name, bank_account_enc")
    .eq("id", workerId)
    .single();
  // The RSA PIN and pension are on the record; the bank account was left out altogether.
  expect(after.data).toMatchObject({ rsa_pin_last4: "4421", pfa_name: "Stanbic IBTC Pension" });
  expect(after.data!.bank_account_enc).toBeNull();
  const { data: changes } = await adminClient()
    .from("bank_detail_changes")
    .select("id")
    .eq("worker_id", workerId);
  expect(changes).toEqual([]);
  const { data: spent } = await adminClient()
    .from("worker_detail_links")
    .select("status, rsa_pin_enc, bank_account_enc")
    .eq("worker_id", workerId)
    .single();
  expect(spent).toEqual({ status: "applied", rsa_pin_enc: null, bank_account_enc: null });
});

test("a second person checks the bank's account name and applies the bank account; a third approves it", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("sd2-owner", `Ajah Details ${suffix}`);
  const hr = await createAccount("sd2-hr", "Hauwa Bello");
  await addMembership(owner.orgId, hr.userId, "hr");
  const secondOwner = await createAccount("sd2-owner2", "Second Owner");
  await addMembership(owner.orgId, secondOwner.userId, "owner");
  const phoneOnFile = "08035550177";
  const { id: workerId, lastName } = await addEmployee(owner.orgId, suffix, phoneOnFile);

  // HR asks for the details and passes the link on; the employee sends them.
  const hrPage = await signedInPage(browser, hr);
  const path = await askAndCopy(hrPage, workerId);
  await employeeSends(browser, path, lastName, phoneOnFile, MATCHING_ACCOUNT);

  // --- The owner reviews it: the bank account is for them to apply, after the bank's check -----
  const ownerPage = await signedInPage(browser, owner);
  await ownerPage.goto("/app/people/details");
  const waiting = ownerPage.getByTestId("details-review-row").filter({ hasText: lastName });
  await waiting.getByRole("link", { name: "Review" }).click();
  await expect(ownerPage.getByRole("heading", { level: 1 })).toHaveText(`Chidi ${lastName}`);
  await expect(ownerPage.getByTestId("details-asked-by-you")).toHaveCount(0);
  const apply = ownerPage.getByRole("button", { name: "Apply details", exact: true });
  // Not before the bank has been asked.
  await expect(apply).toBeDisabled();
  await ownerPage.getByRole("button", { name: "Check the account name" }).click();
  const result = ownerPage.getByTestId("details-bank-result");
  await expect(result).toContainText(`BELLO ${suffix.toUpperCase()} CHIDI`, { timeout: 15_000 });
  await expect(result.getByTestId("name-check-status")).toHaveText("Name matches");
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(ownerPage.getByRole("status").filter({ hasText: "Details applied" })).toContainText(
    "second person",
    { timeout: 20_000 },
  );

  // The bank change is the owner's request, checked with the bank, and not on the record yet.
  const { data: change } = await adminClient()
    .from("bank_detail_changes")
    .select("id, status, requested_by, name_check, bank_account_last4")
    .eq("worker_id", workerId)
    .single();
  expect(change).toMatchObject({
    status: "pending",
    requested_by: owner.userId,
    name_check: "match",
  });
  const { data: origin } = await adminClient()
    .from("bank_change_link_origins")
    .select("issued_by, reviewed_by")
    .eq("change_id", change!.id)
    .single();
  expect(origin).toEqual({ issued_by: hr.userId, reviewed_by: owner.userId });

  // --- The approver sees where it came from. The person who asked for the details can't approve
  // it, and the person who applied it can't either; a third person can. ------------------------
  const cardName = `Bank change for Chidi ${lastName}`;
  await hrPage.goto("/app/people/approvals");
  const hrCard = hrPage.getByRole("article", { name: cardName });
  await expect(hrCard.getByTestId("bank-change-origin")).toContainText(
    "Asked for by Hauwa Bello; applied by Test Owner",
  );
  await expect(hrCard.getByTestId("bank-change-origin")).toContainText(
    `The employee typed the account name Chidi ${lastName}`,
  );
  await expect(hrCard).toContainText("You asked for these details, so someone else approves");
  await expect(hrCard.getByRole("button", { name: "Approve" })).toHaveCount(0);

  await ownerPage.goto("/app/people/approvals");
  const ownerCard = ownerPage.getByRole("article", { name: cardName });
  await expect(ownerCard).toContainText("You raised this request, so someone else approves it");
  await expect(ownerCard.getByRole("button", { name: "Approve" })).toHaveCount(0);

  const thirdPage = await signedInPage(browser, secondOwner);
  await thirdPage.goto("/app/people/approvals");
  const thirdCard = thirdPage.getByRole("article", { name: cardName });
  await expect(thirdCard.getByTestId("bank-change-origin")).toContainText("From a details link");
  await expect(thirdCard.getByRole("button", { name: "Approve" })).toBeVisible();
  await expectNoHorizontalScroll(thirdPage);
});

test("adding an employee asks for the ordinary fields and points at the link for the rest", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("sd-add-owner", `Ikoyi Details ${suffix}`);
  const page = await signedInPage(browser, owner);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/people/new");
  const form = page.getByRole("form", { name: "Add employee" });
  await expect(page.getByTestId("ask-details-later")).toContainText("ask them for their bank");
  // The rest is one tap away, and closed until then.
  const rest = page.getByTestId("enter-details-now");
  await expect(form.getByLabel("NIN", { exact: true })).toBeHidden();
  await rest.getByText("Enter bank, tax, pension and next of kin now instead").click();
  await expect(form.getByLabel("NIN", { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test("a company with fewer than three people who could handle a bank account says so and leaves the Bank section off", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("sd3-owner", `Ikoyi Details ${suffix}`);
  const { id: workerId } = await addEmployee(owner.orgId, suffix, "08035550166");
  const page = await signedInPage(browser, owner);
  await page.goto(`/app/people/${workerId}`);
  const form = page
    .getByRole("region", { name: "Ask for their details" })
    .getByRole("form", { name: "Ask for details" });
  await expect(form.getByTestId("details-bank-step-warning")).toContainText(
    "fewer than three people who could ask, apply and approve a bank account",
  );
  await expect(form.getByRole("checkbox", { name: /Bank account/ })).toBeDisabled();
  await expect(form.getByRole("checkbox", { name: /Bank account/ })).not.toBeChecked();
  await expect(form.getByRole("checkbox", { name: /Pension/ })).toBeChecked();
  await expect(form.getByTestId("details-bank-discard-note")).toContainText("discarded");
});
