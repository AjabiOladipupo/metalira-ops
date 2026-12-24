/**
 * Slice 2.2a: letters, at 390px and 1440px.
 * - Letters is off until the owner turns it on; then Settings > Letter templates, People > Letters, the
 *   person's page and the worker's My letters appear.
 * - The owner writes a contract with blanks from an outline, sees a real person's letter filled in, is
 *   told who lacks a detail, and sends to the others.
 * - The person reads it on a phone: a wrong PIN is refused in words, the right one signs. The PDF they read
 *   has the fingerprint on the letter's page, and the signed copy lands in their Documents.
 * - A policy to everybody is read, not signed; somebody else says they don't agree, and Home says so.
 */
import { createHash } from "node:crypto";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { adminClient, anonClient, pgClient } from "../rls/helpers/supabase";
import { signIn, turnOn } from "../rls/helpers/two-step";
import {
  createOwner,
  NEEDS_SUPABASE,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
  type TestOwner,
} from "./helpers/auth";
import { linkedHr } from "./helpers/linked-manager";
import { totpCode } from "./helpers/totp";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 20_000 };
const SHOTS = process.env.LETTER_SHOTS;
const PIN = "482913";

async function check(page: Page, name: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (SHOTS) {
    const width = page.viewportSize()!.width;
    await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: true });
  }
}

async function phoneOf(
  browser: Browser,
  baseURL: string | undefined,
  owner: TestOwner,
  id: string,
) {
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const invite = await client.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [id],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();
  const phone = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const w = await phone.newPage();
  await w.goto(`/m/invite/${invite.data![0]!.token}`);
  await w.getByLabel("New PIN").fill(PIN);
  await w.getByLabel("Type the PIN again").fill(PIN);
  await w.getByRole("checkbox", { name: /I have read this/ }).check();
  await w.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(w).toHaveURL(/\/m$/, NAV);
  return { phone, w };
}

test("letters: written, filled in, sent, signed on a phone, and followed", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(300_000);
  const small = testInfo.project.name.includes("390");
  const admin = adminClient();
  const owner = await createOwner(
    `letters-${testInfo.project.name}`,
    `Palmgrove Foods ${uniqueSuffix()}`,
  );
  const db = await pgClient();
  const people: Record<string, string> = {};
  try {
    await db.query(
      "update public.organisations set address = '12 Marina Road, Lagos' where id = $1",
      [owner.orgId],
    );
    const department = await db.query<{ id: string }>(
      "insert into public.departments (organisation_id, name) values ($1, 'Bakery') returning id",
      [owner.orgId],
    );
    for (const [i, [first, last, job]] of [
      ["Musa", "Ibrahim", "Baker"],
      ["Chidi", "Okafor", "Driver"],
      ["Ngozi", "Eze", null],
    ].entries()) {
      const w = await admin
        .from("workers")
        .insert({
          organisation_id: owner.orgId,
          staff_id: `PF-000${i + 1}`,
          first_name: first!,
          last_name: last!,
          job_title: job,
          department_id: department.rows[0]!.id,
          employment_type: "permanent",
          start_date: "2025-01-06",
        })
        .select("id")
        .single();
      expect(w.error).toBeNull();
      people[first!] = w.data!.id;
    }
    await db.query(
      `insert into public.pay_rates (organisation_id, worker_id, pay_type, basic_kobo, housing_kobo, transport_kobo,
         other_allowances_kobo, effective_from)
       select organisation_id, id, 'monthly', 15000000, 0, 0, 0, '2025-01-06' from public.workers where organisation_id = $1`,
      [owner.orgId],
    );
  } finally {
    await db.end();
  }

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/people/letters");
  await expect(page.getByText("This part is switched off")).toBeVisible(NAV);
  for (const part of ["letters", "documents"]) {
    // The switch is drawn before the page is live, so a first click may be lost.
    await expect(async () => {
      await page.goto("/app/settings/app#personal-files");
      const box = page.getByTestId(`staff-part-${part}`);
      if (await box.isChecked()) return;
      await box.click();
      await expect(page.getByTestId("staff-parts-saved")).toContainText(": on.", {
        timeout: 5_000,
      });
    }).toPass({ timeout: 40_000 });
  }

  // Written from the outline. A part still to write keeps it from being sent.
  await page.goto("/app/settings/letter-templates");
  await page.getByRole("button", { name: "Employment contract" }).click();
  const write = page.getByRole("form", { name: "Write a letter" });
  await expect(write.getByLabel("The letter")).toHaveValue(
    /\[Write the notice each side gives\]/,
    NAV,
  );
  await check(page, "1-outline");
  await write
    .getByLabel("The letter")
    .fill(
      "Dear {{full_name}},\n\n# Your job\nYou work as {{job_title}} in {{department}} from {{start_date}}.\n\n# Your pay\nYour pay is {{pay}} before tax.\n\n# Notice\n- You give one month\n- We give one month\n\n" +
        "This paragraph makes the letter longer than one screen of a small phone. ".repeat(12),
    );
  await write.getByRole("button", { name: "Save the letter" }).click();
  const templates = page.getByTestId("letter-templates");
  await expect(templates).toContainText("Employment contract", NAV);
  await expect(templates).toContainText("Private");
  await page.getByRole("button", { name: "Policy", exact: true }).click();
  await write.getByLabel("Name", { exact: true }).fill("Leave policy");
  await write.getByLabel("The letter").fill("# Leave\nAsk for leave 14 days before.");
  await write.getByRole("button", { name: "Save the letter" }).click();
  await expect(templates).toContainText("Leave policy", NAV);
  await check(page, "2-templates");

  // Everybody chosen: Ngozi has no job title.
  await templates.getByRole("link", { name: "Send Employment contract" }).click();
  await expect(page).toHaveURL(/letters\/send/, NAV);
  await page.getByRole("button", { name: "Choose all 3" }).click();
  await page.getByRole("button", { name: "Look at it first" }).click();
  const preview = page.getByTestId("letter-preview");
  await expect(preview).toContainText("2 people will get it", NAV);
  await expect(preview.getByTestId("letter-missing")).toContainText("Ngozi Eze: no job title");
  await expect(preview.getByTestId("letter-no-login")).toContainText(
    "2 people have no app sign-in",
  );
  await expect(preview.getByTestId("letter-example")).toContainText("₦150,000 a month");
  await expect(preview.getByTestId("letter-figures")).toHaveCount(0);
  await check(page, "3-preview");
  await preview.getByRole("button", { name: "Send to the other 2" }).click();
  await expect(page.getByTestId("letter-sent")).toContainText("Sent to 2 people.", NAV);

  await page.goto("/app/people/letters/send");
  await page
    .getByLabel("Letter", { exact: true })
    .selectOption({ label: "Leave policy (to read)" });
  await page.getByLabel("Who gets it").selectOption("everyone");
  await page.getByLabel(/People who join later get it too/).check();
  await page.getByRole("button", { name: "Look at it first" }).click();
  await page.getByRole("button", { name: "Send to 3 people" }).click();
  await expect(page.getByTestId("letter-sent")).toContainText("Sent to 3 people.", NAV);
  await page.getByRole("link", { name: "See who has answered" }).click();
  await expect(page.getByTestId("letters-list").getByRole("listitem")).toHaveCount(5, NAV);
  await expect(page.getByTestId("letter-sends")).toContainText("Goes to people who join");
  await check(page, "4-letters");

  // Musa, on a small phone.
  const { phone, w } = await phoneOf(browser, baseURL, owner, people.Musa!);
  await expect(w.getByTestId("letters-row")).toContainText("1 letter to sign, 1 to read", NAV);
  if (small) await check(w, "5-worker-home");
  await w.getByTestId("letters-row").click();
  await w
    .getByTestId("my-letters")
    .getByRole("link", { name: /Employment contract/ })
    .click();
  await expect(w.getByRole("heading", { name: "Employment contract" })).toBeVisible(NAV);
  await expect(w.getByText("Your pay is ₦150,000 a month before tax.")).toBeVisible();
  const signIt = w.getByRole("button", { name: "Sign it" });
  await expect(signIt).toBeDisabled();
  await w.getByTestId("letter-end").scrollIntoViewIfNeeded();
  await expect(signIt).toBeEnabled();
  if (small) await check(w, "6-worker-letter");
  const readPdf = w.waitForEvent("download");
  await w.getByRole("link", { name: "Download it as a PDF" }).click();
  const readBytes = await (
    await import("node:fs/promises")
  ).readFile((await (await readPdf).path())!);
  expect(readBytes.subarray(0, 5).toString()).toBe("%PDF-");
  await signIt.click();
  const sign = w.getByRole("form", { name: "Sign the letter" });
  await sign.getByLabel("Your full name").fill("musa ibrahim");
  await sign.getByLabel("I agree to this letter").check();
  await sign.getByLabel("Your PIN again").fill("111112");
  await sign.getByRole("button", { name: "Sign the letter" }).click();
  await expect(sign.getByRole("alert")).toContainText("That PIN isn't right", NAV);
  await expect(sign.getByRole("alert")).toContainText("you can't clock in until then");
  if (small) await check(w, "7-worker-sign");
  await sign.getByLabel("Your PIN again").fill(PIN);
  await sign.getByRole("button", { name: "Sign the letter" }).click();
  await expect(w.getByTestId("my-letter-answer")).toContainText(
    "Signed electronically as musa ibrahim",
    NAV,
  );
  if (small) await check(w, "8-worker-signed");
  await w.goto("/m/letters");
  await w.getByRole("link", { name: /Leave policy/ }).click();
  await w.getByTestId("letter-end").scrollIntoViewIfNeeded();
  await w.getByRole("button", { name: "I have read this" }).click();
  await expect(w.getByTestId("my-letter-answer")).toContainText("You said you have read it", NAV);
  await phone.close();

  // The letter's page: the fingerprint is of the file he read, and the signed copy is on his file.
  await page.goto("/app/people/letters?list=answered");
  const answered = page.getByTestId("letters-list");
  await expect(answered.getByRole("listitem")).toHaveCount(2, NAV);
  await answered
    .getByRole("listitem")
    .filter({ hasText: "Employment contract" })
    .getByRole("link", { name: "Musa Ibrahim" })
    .click();
  const print = page.getByTestId("pdf-fingerprint");
  await expect(print).toBeVisible(NAV);
  expect((await print.innerText()).replace(/\s/g, "")).toBe(
    createHash("sha256").update(readBytes).digest("hex"),
  );
  await check(page, "9-letter");
  const again = page.waitForEvent("download");
  await page.getByRole("link", { name: "The PDF as sent" }).click();
  const theirs = await (await import("node:fs/promises")).readFile((await (await again).path())!);
  expect(theirs.equals(readBytes)).toBe(true);
  await page.goto(`/app/people/${people.Musa}?tab=documents`);
  await expect(page.getByTestId("signed-contract")).toContainText("Contract signed", NAV);
  await expect
    .poll(
      async () => {
        await page.reload();
        return page
          .getByTestId("documents-on-file")
          .innerText()
          .catch(() => "");
      },
      { timeout: 30_000 },
    )
    .toContain("Signed letters");
  await expect(page.getByTestId("person-letters")).toContainText("Leave policy");
  await check(page, "10-person");

  // Chidi doesn't agree.
  const chidi = await phoneOf(browser, baseURL, owner, people.Chidi!);
  await chidi.w.goto("/m/letters");
  await chidi.w.getByRole("link", { name: /Employment contract/ }).click();
  await chidi.w.getByTestId("letter-end").scrollIntoViewIfNeeded();
  await chidi.w.getByRole("button", { name: "I don't agree" }).click();
  await chidi.w.getByLabel("Why don't you agree?").fill("The notice is too long");
  await chidi.w.getByRole("button", { name: "Send my answer" }).click();
  await expect(chidi.w.getByTestId("my-letter-answer")).toContainText("You didn't agree", NAV);
  await chidi.phone.close();
  await page.goto("/app");
  await expect(page.getByText("1 person doesn't agree to a letter.").first()).toBeVisible(NAV);
  await page.goto("/app/people/letters?list=declined");
  await page.getByTestId("letters-list").getByRole("link", { name: "Chidi Okafor" }).click();
  await expect(page.getByText("The notice is too long")).toBeVisible(NAV);

  // Ngozi has no app sign-in: her policy is taken back, with a reason.
  await page.goto("/app/people/letters");
  await expect(page.getByTestId("letters-list")).toContainText("on paper only", NAV);
  await page.getByTestId("letters-list").getByRole("link", { name: "Ngozi Eze" }).click();
  await page.getByRole("button", { name: "Withdraw", exact: true }).click();
  const back = page.getByRole("form", { name: "Withdraw the letter" });
  await back.getByLabel("Why", { exact: true }).fill("Sent on paper instead");
  await check(page, "11-withdraw");
  await back.getByRole("button", { name: "Withdraw the letter" }).click();
  await expect(page.getByTestId("letter-status")).toContainText("Withdrawn", NAV);
});

/** A company whose HR person is linked to their own record, with a letter waiting for them to sign. */
async function ownLetterWaiting(project: string) {
  const owner = await createOwner(`letters-own-${project}`, `Own ${uniqueSuffix()}`);
  const { hr, worker } = await linkedHr(owner);
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const org = { p_organisation_id: owner.orgId };
  for (const p_part of ["letters", "documents"]) {
    await client.rpc("set_staff_part", { ...org, p_part, p_enabled: true });
  }
  const t = await client.rpc("save_letter_template", {
    ...org,
    p_name: "Confirmation letter",
    p_kind: "sign",
    p_private: true,
    p_is_contract: false,
    p_body: "Dear {{first_name}}, your job is confirmed.",
  });
  expect(t.error).toBeNull();
  const template = t.data as { id: string; version_id: string };
  const sent = await client.rpc("send_letter", {
    ...org,
    p_template_id: template.id,
    p_version_id: template.version_id,
    p_audience: "people",
    p_worker_ids: [worker],
  });
  expect(sent.error).toBeNull();
  return { owner, hr };
}

test("a manager linked to their own record signs with a password, and never sees it from the manager side", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const { hr } = await ownLetterWaiting(testInfo.project.name);

  await signInViaUi(page, hr.email, hr.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/people/letters");
  await expect(page.getByText("No letters sent yet.")).toBeVisible(NAV);
  await page.goto("/app/my-letters");
  await page
    .getByTestId("my-letters")
    .getByRole("link", { name: /Confirmation letter/ })
    .click();
  await page.getByTestId("letter-end").scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "Sign it" }).click();
  const sign = page.getByRole("form", { name: "Sign the letter" });
  await sign.getByLabel("Your full name").fill("Sade Bello");
  await sign.getByLabel("I agree to this letter").check();
  await sign.getByLabel("Your password again").fill("not-it-1a");
  await sign.getByRole("button", { name: "Sign the letter" }).click();
  await expect(sign.getByRole("alert")).toContainText("That password isn't right", NAV);
  await sign.getByLabel("Your password again").fill(hr.password);
  await sign.getByRole("button", { name: "Sign the letter" }).click();
  await expect(page.getByTestId("my-letter-answer")).toContainText("Signed electronically", NAV);
  await check(page, "12-own-letter");
  // The same session goes on: the password check opened none in its place.
  await page.goto("/app/people");
  await expect(page).toHaveURL(/\/app\/people/, NAV);
  // The signed copy is in their own documents, and opens from the manager app (2.1's page).
  await expect
    .poll(
      async () => {
        await page.goto("/app/my-documents");
        return page
          .getByTestId("my-documents")
          .innerText({ timeout: 2_000 })
          .catch(() => "");
      },
      { timeout: 40_000 },
    )
    .toContain("Signed letters");
  const copy = page.waitForEvent("download");
  await page.getByRole("button", { name: "Open Signed letters" }).click();
  expect((await copy).suggestedFilename()).toBe("document.pdf");
  await expect(page).toHaveURL(/my-documents/);
});

test("with two-step sign-in on, signing asks for the code too and leaves no sign-in behind", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const { hr } = await ownLetterWaiting(`two-step-${testInfo.project.name}`);
  const phone = await turnOn(
    await signIn({ id: hr.userId, email: hr.email, password: hr.password }),
  );
  await signInViaUi(page, hr.email, hr.password);
  await expect(page).toHaveURL(/\/two-step$/, NAV);
  await page.getByRole("textbox", { name: "6-digit code" }).fill(totpCode(phone.secret));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/app$/, NAV);
  await page.goto("/app/my-letters");
  await page
    .getByTestId("my-letters")
    .getByRole("link", { name: /Confirmation letter/ })
    .click();
  await page.getByTestId("letter-end").scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "Sign it" }).click();
  const sign = page.getByRole("form", { name: "Sign the letter" });
  const code = sign.getByRole("textbox", { name: "6-digit code" });
  await expect(code).toBeVisible(NAV);
  await sign.getByLabel("Your full name").fill("Sade Bello");
  await sign.getByLabel("I agree to this letter").check();
  await sign.getByLabel("Your password again").fill(hr.password);
  await sign.getByRole("button", { name: "Sign the letter" }).click();
  await expect(sign.getByText("Type the 6-digit code from the app")).toBeVisible(NAV);
  await code.fill("000000");
  await sign.getByRole("button", { name: "Sign the letter" }).click();
  await expect(sign.getByText("That code didn't work.")).toBeVisible(NAV);
  await check(page, "13-own-letter-code");
  await code.fill(totpCode(phone.secret));
  await sign.getByRole("button", { name: "Sign the letter" }).click();
  await expect(page.getByTestId("my-letter-answer")).toContainText("Signed electronically", NAV);
  await page.goto("/app/people");
  await expect(page).toHaveURL(/\/app\/people/, NAV);
  // No sign-in with the password and no code is left, from the wrong code or the right one.
  const db = await pgClient();
  try {
    const { rows } = await db.query(
      "select 1 from auth.sessions where user_id = $1 and aal = 'aal1'",
      [hr.userId],
    );
    expect(rows).toEqual([]);
  } finally {
    await db.end();
  }
});
