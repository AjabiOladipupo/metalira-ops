/**
 * Slice 13.2 in the browser: a run opened without a step opens at the part whose turn it is. HR
 * checks October, Finance sees it against the released September run (who joined, who is gone, whose
 * pay changed), returns it with a reason, HR puts it right, Finance approves, the owner makes the
 * file and Finance releases. A tick shows only once a part is finished. At 1440px and at 390px, with
 * no sideways scroll. (Every status, kind and team shape: tests/unit/payroll/run-turn.test.ts; the
 * figures to the kobo: tests/unit/payroll/run-compare.test.ts.)
 */
import { createCipheriv, randomBytes } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { addPayrollWorker, resultsFor, saveResults } from "../rls/helpers/payroll";
import { approveRun, releaseThroughBankFile } from "../rls/helpers/payout";
import { giveRuleSetV1 } from "../rls/helpers/rule-sets";
import { adminClient, anonClient, type TenantUser } from "../rls/helpers/supabase";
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
test.skip(
  !process.env.PII_ENCRYPTION_KEY,
  "Needs PII_ENCRYPTION_KEY set for the app under test (any throwaway 32-byte base64 key)",
);

const SEPT = { start: "2026-08-20", end: "2026-09-19" };

/** Names what sticks out when something does. */
async function expectNoHorizontalScroll(page: Page) {
  const wide = await page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    if (scrollWidth <= clientWidth) return [];
    return [...document.querySelectorAll("body *")]
      .filter((e) => e.getBoundingClientRect().right > clientWidth)
      .slice(0, 12)
      .map((e) => `${e.tagName} ${e.className} ${e.textContent?.slice(0, 40)}`);
  });
  expect(wide).toEqual([]);
}

/** An account number as src/server/crypto/pii.ts stores it. */
function encryptAccount(number: string, orgId: string, workerId: string): string {
  const key = Buffer.from(process.env.PII_ENCRYPTION_KEY!, "base64");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(
    Buffer.concat([
      Buffer.from([1]),
      Buffer.from(`${orgId}|workers|bank_account_enc|${workerId}`, "utf8"),
    ]),
  );
  const body = Buffer.concat([cipher.update(number, "utf8"), cipher.final()]);
  return `\\x${Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), body]).toString("hex")}`;
}

async function asUser(account: TestAccount): Promise<TenantUser["client"]> {
  const client = anonClient();
  const { error } = await client.auth.signInWithPassword({
    email: account.email,
    password: account.password,
  });
  if (error) throw new Error(error.message);
  return client;
}

/** September, released, for Musa and Grace: ₦109,400 each. */
async function seedSeptember(orgId: string, owner: TenantUser, finance: TestAccount) {
  const admin = adminClient();
  const musa = await addPayrollWorker(admin, orgId);
  const grace = await addPayrollWorker(admin, orgId, { first_name: "Grace", last_name: "Edet" });
  const created = await owner.client.rpc("create_payroll_run", {
    p_organisation_id: orgId,
    p_period_start: SEPT.start,
  });
  if (created.error) throw new Error(created.error.message);
  const runId = created.data!;
  type Doc = { payslips: unknown[]; totals: Record<string, string | number> };
  const [doc, more] = [musa, grace].map(
    (w) =>
      resultsFor({ ...w, adjustmentId: null }, { anomalies: [], period: SEPT }) as unknown as Doc,
  ) as [Doc, Doc];
  doc.payslips.push(...more.payslips);
  for (const [k, v] of Object.entries(more.totals)) {
    const mine = doc.totals[k]!;
    doc.totals[k] = typeof v === "number" ? Number(mine) + v : String(BigInt(mine) + BigInt(v));
  }
  const saved = await saveResults(admin, owner, runId, doc as unknown as Record<string, unknown>);
  if (saved.error) throw new Error(saved.error.message);
  const submitted = await owner.client.rpc("submit_payroll_run", {
    p_organisation_id: orgId,
    p_run_id: runId,
  });
  if (submitted.error) throw new Error(submitted.error.message);
  const approver = { id: finance.userId, email: finance.email, client: await asUser(finance) };
  await approveRun(admin, orgId, runId, approver as Parameters<typeof approveRun>[3]);
  await releaseThroughBankFile(
    admin,
    owner,
    runId,
    approver as Parameters<typeof releaseThroughBankFile>[3],
  );
  return { runId, musa: musa.workerId, grace: grace.workerId };
}

const turn = (page: Page) => page.getByTestId("run-turn").filter({ visible: true });
const stage = (page: Page, id: string) =>
  page.getByTestId("run-stages").filter({ visible: true }).locator(`[data-stage="${id}"]`);

async function submitRun(page: Page) {
  const submit = page.getByRole("form", { name: "Submit to Finance" });
  await submit.getByRole("button", { name: "Submit to Finance" }).click();
  await submit.getByRole("button", { name: "Confirm and submit" }).click();
  await expect(turn(page)).toContainText("Waiting for", { timeout: 20_000 });
}

test("a run opens at the step whose turn it is, from Check to Payslips", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(300_000);
  const owner = await createOwner("pturn-owner", `Coastline Security ${uniqueSuffix()}`);
  const hr = await createAccount("pturn-hr", "Oluwaseun Adeyemi");
  const finance = await createAccount("pturn-fin", "Adaeze Okafor");
  await addMembership(owner.orgId, hr.userId, "hr");
  await addMembership(owner.orgId, finance.userId, "finance");
  await giveRuleSetV1(adminClient(), owner.orgId);
  const admin = adminClient();
  const ownerUser = {
    id: owner.userId,
    email: owner.email,
    orgId: owner.orgId,
    client: await asUser(owner),
  } as unknown as TenantUser;
  const seeded = await seedSeptember(owner.orgId, ownerUser, finance);

  // Grace left on the last day of September; Ibrahim joined for October.
  const left = await admin
    .from("workers")
    .update({ status: "ended", end_date: SEPT.end })
    .eq("id", seeded.grace);
  expect(left.error).toBeNull();
  const joined = "2026-09-21";
  const sani = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `PR-${uniqueSuffix()}`,
      first_name: "Ibrahim",
      last_name: "Sani",
      employment_type: "permanent",
      start_date: joined,
      tax_state: "Lagos",
    })
    .select("id")
    .single();
  expect(sani.error).toBeNull();
  const saniPay = await admin.from("pay_rates").insert({
    organisation_id: owner.orgId,
    worker_id: sani.data!.id,
    pay_type: "monthly",
    basic_kobo: 6_000_000,
    housing_kobo: 3_600_000,
    transport_kobo: 2_400_000,
    other_allowances_kobo: 0,
    effective_from: joined,
  });
  expect(saniPay.error).toBeNull();
  for (const [i, id] of [seeded.musa, sani.data!.id].entries()) {
    const number = `012345678${i}`;
    const bank = await admin
      .from("workers")
      .update({
        bank_name: "GTBank",
        bank_code: "058",
        account_name: i === 0 ? "MUSA IBRAHIM" : "IBRAHIM SANI",
        bank_account_enc: encryptAccount(number, owner.orgId, id),
        bank_account_last4: number.slice(-4),
      })
      .eq("id", id);
    expect(bank.error).toBeNull();
  }

  const size =
    info.project.name === "mobile-390"
      ? { width: 390, height: 844 }
      : { width: 1440, height: 1000 };
  await page.setViewportSize(size);
  await signInViaUi(page, hr.email, hr.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await page.goto("/app/payroll");
  const create = page.getByRole("form", { name: "Prepare a payroll run" });
  await create.getByLabel("Pay period").selectOption("2026-09-20");
  await create.getByRole("button", { name: "Preview the run" }).click();
  await expect(create.getByTestId("run-preview")).toContainText("for 2 workers", {
    timeout: 30_000,
  });
  await create.getByRole("button", { name: "Prepare the run" }).click();
  await expect(page).toHaveURL(/step=gross-to-net/, { timeout: 30_000 });
  const runPath = new URL(page.url()).pathname;

  // Check: the plain link opens at the problems, and the address then says so.
  await page.goto(runPath);
  await expect(turn(page)).toContainText(/Your turn: check \d+ things?/);
  await expect(turn(page).getByTestId("run-turn-by")).toBeVisible();
  await expect(page).toHaveURL(/step=anomalies/);
  await expect(stage(page, "check")).toHaveAttribute("data-state", "todo");
  await expect(page.getByRole("heading", { level: 2, name: /to check$/ })).toBeVisible();
  // Looking at a step doesn't tick it.
  await page.goto(`${runPath}?step=pay`);
  await expect(turn(page).getByTestId("run-turn-action")).toHaveText("Check them");
  await expect(stage(page, "check")).toHaveAttribute("data-state", "todo");
  await expectNoHorizontalScroll(page);
  await turn(page).getByTestId("run-turn-action").click();
  await expect(page).toHaveURL(/step=anomalies/);

  const mark = page.getByRole("form", { name: "Mark as checked" }).filter({ visible: true });
  // Each problem opens the person at the part it is about.
  await expect(mark.getByRole("link", { name: "Open their pay" }).first()).toHaveAttribute(
    "href",
    /\/app\/people\/[0-9a-f-]+\?tab=pay#pay$/,
  );
  await expectNoHorizontalScroll(page);
  await mark.getByRole("button", { name: /^Select all shown/ }).click();
  await mark.getByRole("button", { name: /^Mark selected as checked/ }).click();
  await expect(turn(page)).toContainText("Your turn: submit it for approval", { timeout: 20_000 });
  await turn(page).getByTestId("run-turn-action").click();
  await expect(page).toHaveURL(/step=submit/);
  await submitRun(page);
  await expect(turn(page)).toContainText("Waiting for Finance or an owner to approve");
  await expect(stage(page, "check")).toHaveAttribute("data-state", "done");
  await expect(stage(page, "check")).toContainText("Finished:");
  await expect(stage(page, "approve")).toHaveAttribute("data-state", "todo");

  // Approve: Finance lands on the comparison with September.
  const fin = await browser.newPage();
  await fin.setViewportSize(size);
  await signInViaUi(fin, finance.email, finance.password);
  await expect(fin).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await fin.goto(runPath);
  await expect(turn(fin)).toContainText("Your turn: approve or return this run");
  await expect(fin).toHaveURL(/step=submit/);
  const compare = fin.getByTestId("run-compare");
  await expect(compare).toContainText("Compared with September 2026");
  await expect(compare.getByTestId("compare-before")).toHaveText("₦218,800.00");
  await expect(compare.getByTestId("compare-joined")).toContainText("Ibrahim Sani");
  await expect(compare.getByTestId("compare-joined")).toContainText("Started 21 Sep 2026");
  await expect(compare.getByTestId("compare-gone")).toContainText("Grace Edet");
  await expect(compare.getByTestId("compare-gone")).toContainText("−₦109,400.00");
  await expect(compare.getByTestId("compare-gone")).toContainText("Last day 19 Sep 2026");
  await expectNoHorizontalScroll(fin);

  // Returned: HR's turn again, with the reason.
  const back = fin.getByTestId("approval-panel");
  await back.getByText("Return to HR instead").click();
  const returned = back.getByRole("form", { name: "Return to HR" });
  await returned.getByLabel("Reason").fill("Check Ibrahim's start date");
  await returned.getByRole("button", { name: "Return to HR" }).click();
  await returned.getByRole("button", { name: "Confirm and return" }).click();
  await expect(turn(fin)).toContainText("Waiting for HR to finish checking", { timeout: 20_000 });

  await page.goto(runPath);
  await expect(turn(page)).toContainText("Your turn: put this run right");
  await expect(turn(page)).toContainText("Check Ibrahim's start date");
  await expect(page).toHaveURL(/step=period/);
  await expect(stage(page, "check")).toHaveAttribute("data-state", "todo");
  await expectNoHorizontalScroll(page);
  await page.goto(`${runPath}?step=submit`);
  await submitRun(page);

  await fin.goto(`${runPath}?step=submit`);
  const approval = fin.getByRole("form", { name: "Approve the run" });
  await approval.getByRole("button", { name: "Check and approve" }).click();
  await approval.getByRole("button", { name: "Confirm and approve" }).click({ timeout: 30_000 });
  await expect(turn(fin)).toContainText("Your turn: make the bank file", { timeout: 30_000 });
  await expect(stage(fin, "approve")).toHaveAttribute("data-state", "done");

  // Pay: the owner makes the file, so Finance can release it.
  const boss = await browser.newPage();
  await boss.setViewportSize(size);
  await signInViaUi(boss, owner.email, owner.password);
  await expect(boss).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await boss.goto(runPath);
  await expect(boss).toHaveURL(/step=pay/);
  const make = boss.getByRole("form", { name: "Make the bank file" });
  await make.getByRole("button", { name: "Preview the file" }).click();
  await make.getByRole("button", { name: "Make the file" }).click({ timeout: 30_000 });
  await expect(turn(boss)).toContainText("download the bank file", { timeout: 30_000 });
  // The control totals stay in view; the security code is one click away.
  await expect(boss.getByTestId("bank-file-total")).toBeVisible();
  await expect(boss.getByTestId("bank-file-sha")).toBeHidden();
  await boss.getByText("File details").click();
  await expect(boss.getByTestId("bank-file-sha")).toHaveText(/^[0-9a-f]{64}$/);
  await expectNoHorizontalScroll(boss);
  await Promise.all([
    boss.waitForEvent("download"),
    boss.getByRole("button", { name: "Download the file" }).click(),
  ]);
  await boss.goto(runPath);
  await expect(turn(boss)).toContainText("Waiting for Finance to release");

  await fin.goto(runPath);
  await expect(turn(fin)).toContainText("Your turn: release this run");
  const release = fin.getByRole("form", { name: "Release the run" });
  await release.getByRole("button", { name: "I uploaded it to the bank" }).click();
  await release.getByRole("button", { name: "Confirm and release" }).click({ timeout: 30_000 });
  await expect(stage(fin, "pay")).toHaveAttribute("data-state", "done", { timeout: 30_000 });

  // Payslips is the run's fourth part, with the same top.
  await fin.goto(`${runPath}/payslips`);
  await expect(stage(fin, "payslips").getByRole("link")).toHaveAttribute("aria-current", "step");
  await expect(turn(fin)).toContainText(/This run is finished|payslip PDF/);
  await expectNoHorizontalScroll(fin);

  // The first released run has nothing before it to be compared with.
  await fin.goto(`/app/payroll/${seeded.runId}?step=submit`);
  await expect(fin.getByTestId("run-compare-none")).toContainText(
    "No earlier run has been released",
  );
  await expectNoHorizontalScroll(fin);
  await boss.close();
  await fin.close();
});
