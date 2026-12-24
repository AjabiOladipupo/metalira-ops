/**
 * Slice 2.6a: two-step sign-in through the screens, at 390 and 1440, with real codes against the local
 * Supabase Auth. Turning it on, signing in with the code, a password step that asks for it too, an owner
 * asking others and past the date, a lost phone, and the only owner through Metalira support's emails.
 */
import { expect, test, type Page } from "@playwright/test";

import { pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  latestEmailTo,
  signInViaUi,
  supabaseReady,
} from "./helpers/auth";
import { msToNextStep, totpCode } from "./helpers/totp";

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function picture(page: Page, name: string): Promise<void> {
  const folder = process.env.PICTURES;
  if (folder) {
    await page.screenshot({
      path: `${folder}/${name}-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
  }
}

async function noSidewaysScroll(page: Page): Promise<void> {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(0);
}

async function sql(text: string, params: unknown[]): Promise<void> {
  const db = await pgClient();
  try {
    await db.query(text, params);
  } finally {
    await db.end();
  }
}

const seen = (page: Page) => page.locator("body").getByRole("heading", { level: 1 }).first();

/** The newest email to `to` whose subject matches. */
async function emailAbout(to: string, subject: RegExp) {
  await expect
    .poll(async () => (await latestEmailTo(to)).subject, { timeout: 30_000 })
    .toMatch(subject);
  return latestEmailTo(to);
}

/** Confirms the email, sets the phone app up, and returns its key. */
async function setUp(page: Page, email: string, finish: string): Promise<string> {
  await page.getByRole("button", { name: "Email me a code" }).click();
  const box = page.getByRole("textbox", { name: "8-digit code from your email" });
  await expect(box).toBeVisible();
  const mail = await emailAbout(email, /code to turn on two-step/);
  const digits = /\b(\d{4}) (\d{4})\b/.exec(mail.text)!;
  await box.fill(`${digits[1]} ${digits[2]}`);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Set up my phone" }).click();
  const secret = (await page.getByTestId("two-step-key").textContent())!.trim();
  expect(secret).toMatch(/^[A-Z2-7]+$/);
  await expect(page.getByRole("link", { name: "Open the code app" })).toHaveAttribute(
    "href",
    /^otpauth:\/\/totp\//,
  );
  await picture(page, "set-up");
  await noSidewaysScroll(page);
  await page.getByRole("textbox", { name: "6-digit code" }).fill(totpCode(secret));
  await page.getByRole("button", { name: finish, exact: true }).click();
  return secret;
}

async function typeCode(page: Page, code: string): Promise<void> {
  await page.getByRole("textbox", { name: "6-digit code" }).fill(code);
  await page.getByRole("button", { name: "Continue" }).click();
}

test("an owner turns it on, signs in with the code, and closing the company asks for it too", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await createOwner("two-step-on", "Codes Co");
  // A password of long ago: closing the company refuses one chosen in the last 14 days.
  await sql(
    `update auth.users set email_confirmed_at = now() - interval '40 days', raw_app_meta_data = raw_app_meta_data
       || jsonb_build_object('password_set_at', to_char(now() - interval '30 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
     where id = $1`,
    [owner.userId],
  );
  await sql("delete from private.password_changes where user_id = $1", [owner.userId]);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  await page.goto("/app/settings/account");
  const section = page.getByTestId("two-step-section");
  await expect(section).toContainText("Recommended for you");
  await picture(page, "account-off");
  const secret = await setUp(page, owner.email, "Turn on");
  await expect(section).toContainText("Add a spare", { timeout: 15_000 });
  await expect(section).toContainText("On. After your password");
  await picture(page, "account-on");
  await noSidewaysScroll(page);

  // A new sign-in: nothing opens before the code, whatever address is typed.
  await page.context().clearCookies();
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/two-step$/, { timeout: 15_000 });
  await page.goto("/app/settings/team");
  await expect(page).toHaveURL(/\/two-step\?next=/);
  await expect(seen(page)).toHaveText("Type your code");
  await picture(page, "code");
  await noSidewaysScroll(page);
  await typeCode(page, "000000");
  await expect(page.getByText("That code didn't work. Type the one")).toBeVisible();
  await typeCode(page, "000000");
  await expect(page.getByText("sets its time automatically")).toBeVisible();
  await typeCode(page, totpCode(secret));
  await expect(page).toHaveURL(/\/app\/settings\/team$/, { timeout: 15_000 });

  // A step that asks for the password again: a wrong code changes nothing and keeps the person signed in.
  await page.goto("/app/settings/data");
  const form = page.getByRole("form", { name: /Close the account/ });
  await expect(form.getByRole("textbox", { name: "6-digit code" })).toBeVisible();
  const close = async (code: string) => {
    await form.getByLabel("Why are you closing the account?").selectOption({ index: 1 });
    await form.getByRole("textbox", { name: "Type CLOSE to confirm" }).fill("CLOSE");
    await form.getByLabel("Your password").fill(owner.password);
    await form.getByRole("textbox", { name: "6-digit code" }).fill(code);
    await form.getByRole("button", { name: "Close the account" }).click();
  };
  await close("000000");
  await expect(form.getByText("That code didn't work.")).toBeVisible({ timeout: 15_000 });
  await picture(page, "close-wrong-code");
  await page.waitForTimeout(msToNextStep());
  await close(totpCode(secret));
  await expect(
    page.getByText(/due for deletion on|The account is closed|Account closed/).first(),
  ).toBeVisible({
    timeout: 15_000,
  });
  await page.goto("/app");
  await expect(page).toHaveURL(/\/app$/);
});

test("an owner asks others: a banner, then the set-up before the app opens; and a lost phone", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await createOwner("two-step-rule", "Rule Co");
  const hr = await createAccount("two-step-hr", "Amina Bello");
  await addMembership(owner.orgId, hr.userId, "hr");

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  await page.goto("/app/settings/team");
  const team = page.getByTestId("team-two-step");
  await expect(team).toContainText("turn it on for yourself first");
  await page.goto("/app/settings/account");
  await setUp(page, owner.email, "Turn on");
  await expect(page.getByTestId("two-step-section")).toContainText("On. After", {
    timeout: 15_000,
  });
  await page.goto("/app/settings/team");
  await team.getByLabel("Who must use it").selectOption("pay");
  await team.getByRole("button", { name: "Save" }).click();
  await expect(team.getByText(/^Saved: everyone who sees pay/)).toBeVisible({ timeout: 15_000 });
  await expect(
    team.getByTestId("two-step-person").filter({ hasText: "Amina Bello" }),
  ).toContainText("Off, needed from");
  await picture(page, "team");
  await noSidewaysScroll(page);

  await page.context().clearCookies();
  await signInViaUi(page, hr.email, hr.password);
  await expect(page.getByTestId("two-step-due")).toContainText("Set up two-step sign-in by", {
    timeout: 15_000,
  });
  await picture(page, "banner");

  // 15 days on: the set-up comes first.
  await sql("alter table public.two_step_rules disable trigger two_step_rules_keep", []);
  try {
    await sql(
      "update public.two_step_rules set created_at = now() - interval '15 days' where organisation_id = $1",
      [owner.orgId],
    );
  } finally {
    await sql("alter table public.two_step_rules enable always trigger two_step_rules_keep", []);
  }
  await sql(
    "update public.memberships set created_at = now() - interval '60 days' where organisation_id = $1",
    [owner.orgId],
  );
  await page.goto("/app/people");
  await expect(page).toHaveURL(/\/two-step\?next=%2Fapp%2Fpeople$/);
  await expect(seen(page)).toHaveText("Set up your phone to go on");
  await picture(page, "past-date");
  await setUp(page, hr.email, "Turn on and continue");
  await expect(page).toHaveURL(/\/app\/people$/, { timeout: 15_000 });
  expect((await emailAbout(owner.email, /turned on two-step/)).text).toContain("Amina Bello");

  // Her phone is lost: the owner takes it off (a session of theirs that passed the code).
  await page.context().clearCookies();
  const other = await createAccount("two-step-second", "Second Owner");
  await addMembership(owner.orgId, other.userId, "owner");
  await sql("update public.memberships set created_at = now() where user_id = $1", [other.userId]);
  await signInViaUi(page, other.email, other.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  await page.goto("/app/settings/team");
  const amina = team.getByTestId("two-step-person").filter({ hasText: "Amina Bello" });
  await amina.getByText("Lost their phone").click();
  await amina.getByRole("textbox", { name: "Reason" }).fill("Left it in a taxi");
  await picture(page, "reset");
  await amina.getByRole("button", { name: "Reset two-step sign-in" }).click();
  await expect(amina).toContainText("Off", { timeout: 15_000 });
  expect((await emailAbout(hr.email, /Your two-step sign-in was reset/)).text).not.toMatch(
    /\b\d{6}\b/,
  );
});

test("the only owner without a phone: support's reset, confirmed and stopped from the emails", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await createOwner("two-step-sole", "Sole Co");
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  await page.goto("/app/settings/account");
  await setUp(page, owner.email, "Turn on");
  await expect(page.getByTestId("two-step-section")).toContainText("On. After", {
    timeout: 15_000,
  });
  await page.context().clearCookies();

  const support = await createAccount("two-step-support", "Support Person");
  await sql("insert into private.platform_admins (user_id, role) values ($1, 'support')", [
    support.userId,
  ]);
  await page.goto("/admin/sign-in");
  await page.getByRole("textbox", { name: "Email" }).fill(support.email);
  await page.getByRole("textbox", { name: "Password" }).fill(support.password);
  await page.getByRole("button", { name: "Continue" }).click();
  const key = (await page.getByTestId("totp-secret").textContent())!.trim();
  await page.getByRole("textbox", { name: "Code" }).fill(totpCode(key));
  await page.getByRole("button", { name: "Turn on and continue" }).click();
  await expect(page).toHaveURL(/\/admin$/, { timeout: 15_000 });
  await page.goto(`/admin/support?org=${owner.orgId}`);
  const search = page.getByTestId("support-search");
  await search.getByRole("textbox", { name: "Email address or staff ID" }).fill(owner.email);
  await search.getByRole("button", { name: "Look up" }).click();
  const fix = page.getByTestId("support-fix-two-step");
  await fix.locator("summary").click();
  await fix.getByRole("textbox", { name: "Reason" }).fill("Phone stolen, called us");
  const label = { name: "Lost phone: reset two-step sign-in", exact: true };
  await fix.locator("form").getByRole("button", label).click();
  await expect(fix.getByRole("alertdialog")).toBeVisible();
  await fix.locator("form").getByRole("button", label).click();
  await expect(page.getByText("We emailed the person a link.")).toBeVisible({ timeout: 15_000 });
  await page.context().clearCookies();

  const linkIn = (mail: { html: string }) =>
    new URL(/href="([^"]*\/two-step\/reset\/[^"]+)"/.exec(mail.html)![1]!).pathname;
  const first = linkIn(await emailAbout(owner.email, /^Confirm: reset/));
  await page.goto(first);
  await expect(seen(page)).toHaveText("Reset your two-step sign-in?");
  await picture(page, "reset-confirm");
  await noSidewaysScroll(page);
  await page.getByRole("button", { name: "Confirm the reset" }).click();
  await expect(page.getByTestId("two-step-reset-done")).toContainText("Confirmed", {
    timeout: 15_000,
  });
  // Nothing opened by it: the code is still asked for, and the page says when that ends.
  await signInViaUi(page, owner.email, owner.password);
  await expect(page.getByTestId("two-step-reset-due")).toContainText("Your reset takes effect on", {
    timeout: 15_000,
  });
  await page.goto(first);
  await expect(seen(page)).toHaveText("This link can't be used");
  await page.goto(linkIn(await emailAbout(owner.email, /reset in 3 days/)));
  await expect(seen(page)).toHaveText("Stop the reset?");
  await page.getByRole("button", { name: "Stop the reset" }).click();
  await expect(page.getByTestId("two-step-reset-done")).toContainText("Stopped", {
    timeout: 15_000,
  });
});
