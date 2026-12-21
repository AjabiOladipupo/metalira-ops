/**
 * Slice 11.11: workers fill in their own details by link. The owner opens an employee, asks for
 * their missing details and copies the link (Metalira sends no SMS or WhatsApp); the employee
 * opens it on a phone (390px), must type the phone number the company holds, and sends their RSA
 * PIN and bank account; the owner reviews them masked and applies them; the bank account becomes a
 * pending request raised by the owner for a second person to approve. The add-employee screen
 * points at this instead of asking for everything.
 *
 * The e2e build runs as production without a Resend key; "Copy a link" never needs one.
 */
import { expect, test, type Browser, type Page } from "@playwright/test";

import { adminClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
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

test("owner asks for missing details and copies the link; the employee sends them; the owner applies", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("sd-owner", `Lekki Details ${suffix}`);
  const phoneOnFile = "08035550142";
  const lastName = `Bello ${suffix}`;
  const { data: worker, error } = await adminClient()
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `SD-${suffix}`.slice(0, 20),
      first_name: "Chidi",
      last_name: lastName,
      phone: phoneOnFile,
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(error).toBeNull();

  // --- The owner opens the person: what is missing starts ticked ---------------------------
  const ownerPage = await signedInPage(browser, owner);
  await ownerPage.goto(`/app/people/${worker!.id}`);
  const section = ownerPage.getByRole("region", { name: "Ask for their details" });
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
  const link = await linkBox.inputValue();
  const path = new URL(link).pathname;
  await expect(section.getByRole("status")).toContainText("can't be shown again");

  // The link is not stored: the database holds only its hash.
  const { data: rows } = await adminClient()
    .from("worker_detail_links")
    .select("token_hash, status, sections")
    .eq("worker_id", worker!.id);
  expect(rows).toHaveLength(1);
  expect(rows![0]!.token_hash).not.toBe(path.split("/").at(-1));
  expect(rows![0]!.status).toBe("sent");

  // --- The employee, signed out, on a 390px phone ------------------------------------------
  const phone = await (
    await browser.newContext({ viewport: { width: 390, height: 844 } })
  ).newPage();
  await phone.goto(path);
  await expect(phone.getByRole("heading", { level: 1 })).toHaveText(owner.orgName);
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
  await sheet.getByLabel("Your phone number").fill("0803 555 0142");
  await sheet.getByLabel("RSA PIN").fill("PEN100012344421");
  await sheet.getByLabel("Pension fund (PFA)").fill("Stanbic IBTC Pension");
  await sheet
    .getByLabel("Bank", { exact: true })
    .selectOption({ label: "GTBank (Guaranty Trust Bank)" });
  await sheet.getByLabel("Account number").fill("0123456789");
  await sheet.getByLabel("Name on the account").fill(`Chidi ${lastName}`);
  await sheet.getByRole("button", { name: "Send my details" }).click();
  await expect(phone.getByRole("status")).toContainText("Your details were sent", {
    timeout: 15_000,
  });
  await expectNoHorizontalScroll(phone);

  // Nothing is on the record yet.
  const before = await adminClient()
    .from("workers")
    .select("rsa_pin_last4, bank_account_enc")
    .eq("id", worker!.id)
    .single();
  expect(before.data).toEqual({ rsa_pin_last4: null, bank_account_enc: null });

  // The link was single use.
  await phone.goto(path);
  await expect(phone.getByRole("status")).toContainText("Your details were sent");

  // --- The owner reviews it masked, and applies it -----------------------------------------
  await ownerPage.goto("/app/people/details");
  const waiting = ownerPage.getByTestId("details-review-row").filter({ hasText: lastName });
  await expect(waiting).toBeVisible();
  await waiting.getByRole("link", { name: "Review" }).click();
  await expect(ownerPage.getByRole("heading", { level: 1 })).toHaveText(`Chidi ${lastName}`);
  await expect(ownerPage.getByText("•••• 4421")).toBeVisible();
  await expect(ownerPage.getByText("•••• 6789")).toBeVisible();
  await expect(ownerPage.getByText("0123456789")).toHaveCount(0);
  await expect(ownerPage.getByText("PEN100012344421")).toHaveCount(0);
  await ownerPage.getByRole("button", { name: "Apply details" }).click();
  await expect(ownerPage.getByRole("status").filter({ hasText: "Details applied." })).toContainText(
    "second person",
    { timeout: 20_000 },
  );

  const after = await adminClient()
    .from("workers")
    .select("rsa_pin_last4, pfa_name, bank_account_enc")
    .eq("id", worker!.id)
    .single();
  // The RSA PIN is on the record; the bank account waits for a second person.
  expect(after.data).toMatchObject({ rsa_pin_last4: "4421", pfa_name: "Stanbic IBTC Pension" });
  expect(after.data!.bank_account_enc).toBeNull();
  const { data: change } = await adminClient()
    .from("bank_detail_changes")
    .select("status, requested_by, bank_account_last4")
    .eq("worker_id", worker!.id)
    .single();
  expect(change).toMatchObject({
    status: "pending",
    requested_by: owner.userId,
    bank_account_last4: "6789",
  });
  const { data: spent } = await adminClient()
    .from("worker_detail_links")
    .select("status, rsa_pin_enc, bank_account_enc")
    .eq("worker_id", worker!.id)
    .single();
  expect(spent).toEqual({ status: "applied", rsa_pin_enc: null, bank_account_enc: null });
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
