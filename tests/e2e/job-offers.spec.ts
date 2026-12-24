/**
 * Slice 2.2b: a job offer to somebody with no sign-in, at 390px and 1440px.
 * - The owner fills an offer in, sees it, and sends it. The email names the company and the sender, and says
 *   neither the job nor the pay. Nobody is shown the link on a screen.
 * - The page behind the link is the same for every link until the address is typed; a wrong address and a link
 *   that never was give one answer.
 * - The person accepts with their name; the page, the PDF and the offer's page call it accepted by link, never
 *   signed. The owner invites them with the address filled in, and, once their address is proven, sends the
 *   same letter to sign in the app.
 * - An admin isn't told there are offers.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import { adminClient, anonClient, pgClient } from "../rls/helpers/supabase";
import { pdfPages } from "../unit/pdf/extract";
import {
  addMembership,
  createAccount,
  createOwner,
  latestEmailTo,
  NEEDS_SUPABASE,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 20_000 };
const SHOTS = process.env.OFFER_SHOTS;
const NOT_OPENED = /That didn't open a letter/;

async function check(page: Page, name: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (SHOTS) {
    // The page's opening animation, over.
    await page.waitForTimeout(1_500);
    await page.screenshot({
      path: `${SHOTS}/${name}-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
  }
}

test("a job offer: sent, opened from the email, accepted, then signed for in the app", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(240_000);
  const owner = await createOwner(
    `offers-${testInfo.project.name}`,
    `Palmgrove Foods ${uniqueSuffix().replace(/\d/g, "")}`,
  );
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const org = { p_organisation_id: owner.orgId };
  for (const p_part of ["letters", "documents"]) {
    const on = await client.rpc("set_staff_part", { ...org, p_part, p_enabled: true });
    expect(on.error).toBeNull();
  }
  const wording = await client.rpc("save_letter_template", {
    ...org,
    p_name: "Offer of work",
    p_kind: "sign",
    p_private: true,
    p_is_contract: true,
    p_body:
      "Dear {{full_name}},\n\n# The job\nWe offer you work as {{job_title}} from {{start_date}}.\n\n# The pay\nYour pay would be {{pay}} before tax.",
  });
  expect(wording.error).toBeNull();
  const address = `adebayo-${uniqueSuffix()}@example.test`;

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/people/letters");
  await page.getByRole("link", { name: "Job offers" }).click();
  await expect(page.getByText("No offer is waiting for an answer.")).toBeVisible(NAV);
  await page.getByRole("link", { name: "Send an offer" }).first().click();
  const form = page.getByRole("form", { name: "Send a job offer" });
  await form.getByLabel("First name").fill("Adébáyọ̀");
  await form.getByLabel("Last name").fill("Ọkẹkẹ́");
  await form.getByLabel("Their email address").fill(address.toUpperCase());
  await form.getByLabel("Job title").fill("Baker");
  await form.getByRole("button", { name: "See it filled in" }).click();
  const preview = page.getByTestId("offer-preview");
  await expect(preview).toContainText("The letter gives a pay rate and a start date", NAV);
  await expect(preview.getByRole("button", { name: "Send the offer" })).toBeDisabled();
  await form.getByLabel("Start date").fill("2027-02-01");
  await form.getByLabel("Pay before tax (₦)").fill("150,000");
  await form.getByRole("button", { name: "See it filled in" }).click();
  await expect(preview).toContainText("₦150,000 a month", NAV);
  await expect(preview).toContainText("Baker from 1 February 2027");
  await check(page, "1-new-offer");
  await preview.getByRole("button", { name: "Send the offer" }).click();
  await expect(page.getByTestId("offer-state")).toContainText("Sent, not opened yet", NAV);
  await expect(page.getByTestId("offer-links")).toContainText("works until");
  expect(await page.content()).not.toContain("/letter/");
  await check(page, "2-offer-sent");
  const offerPage = page.url();

  // The email: who it is from and what is asked, and nothing of the job, the pay or the person.
  const email = await latestEmailTo(address);
  expect(email.subject).toContain("Palmgrove Foods");
  expect(email.text).toContain("sent you a letter");
  expect(email.text).toContain(address);
  expect(`${email.subject} ${email.text} ${email.html}`).not.toMatch(
    /Baker|150,000|Okeke|Ọkẹkẹ|offer/i,
  );
  const link = /https?:\/\/[^\s"'<>)]+(\/letter\/[^\s"'<>)]+)/.exec(email.html)?.[1];
  expect(link).toMatch(/^\/letter\/[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);

  // Somebody with no sign-in, on a phone.
  const phone = await browser.newContext({
    baseURL,
    viewport: { width: testInfo.project.name.includes("390") ? 390 : 1440, height: 844 },
    // A network address of their own for the tries: every run here is the same machine.
    extraHTTPHeaders: { "x-real-ip": `10.9.${Date.now() % 250}.${testInfo.workerIndex + 1}` },
  });
  const guest = await phone.newPage();
  const first = await guest.goto(link!);
  expect(first!.headers()["x-robots-tag"]).toContain("noindex");
  expect(first!.headers()["referrer-policy"]).toBe("no-referrer");
  expect(first!.headers()["cache-control"]).toContain("no-store");
  await expect(guest.getByRole("heading", { name: "Open your letter" })).toBeVisible(NAV);
  await expect(guest.getByText("Palmgrove")).toHaveCount(0);
  await check(guest, "3-guest-link");
  const openWith = async (typed: string) => {
    const box = guest.getByLabel("Your email address");
    await expect(async () => {
      await box.fill(typed);
      await expect(guest.getByRole("button", { name: "Open the letter" })).toBeEnabled({
        timeout: 1_000,
      });
    }).toPass(NAV);
    await guest.getByRole("button", { name: "Open the letter" }).click();
  };
  await openWith("somebody@example.test");
  await expect(guest.getByRole("alert").filter({ hasText: NOT_OPENED })).toBeVisible(NAV);
  await check(guest, "4-guest-refused");
  // A link that never was gives the same page and the same answer.
  await guest.goto(`/letter/${"0".repeat(8)}-0000-4000-8000-${"0".repeat(12)}.${"A".repeat(43)}`);
  await expect(guest.getByRole("heading", { name: "Open your letter" })).toBeVisible(NAV);
  await openWith(address);
  await expect(guest.getByRole("alert").filter({ hasText: NOT_OPENED })).toBeVisible(NAV);

  await guest.goto(link!);
  await openWith(` ${address.toUpperCase()} `);
  const opened = guest.getByTestId("opened-offer");
  await expect(opened).toContainText("Your pay would be ₦150,000 a month before tax.", NAV);
  expect(guest.url()).not.toContain("example.test");
  await expect(opened.getByTestId("never-pay")).toHaveText(
    "Never pay anybody for a job. Metalira doesn't check this company.",
  );
  await guest.getByTestId("letter-end").scrollIntoViewIfNeeded();
  await check(guest, "5-guest-letter");
  const sent = guest.waitForEvent("download");
  await opened.getByRole("button", { name: "Download it as a PDF" }).click();
  const asSent = readFileSync(await (await sent).path());
  await opened.getByRole("button", { name: "I accept", exact: true }).click();
  const accept = guest.getByRole("form", { name: "Accept the letter" });
  await accept.getByLabel("Your full name").fill("Somebody Else");
  await accept.getByLabel("I accept this offer").check();
  await accept.getByRole("button", { name: "Accept the offer" }).click();
  await expect(accept.getByText("Type your full name as the letter has it")).toBeVisible(NAV);
  await accept.getByLabel("Your full name").fill("adebayo okeke");
  await check(guest, "6-guest-accept");
  await accept.getByRole("button", { name: "Accept the offer" }).click();
  await expect(guest.getByTestId("offer-answer")).toContainText("You accepted this letter", NAV);
  await check(guest, "7-guest-accepted");
  const kept = guest.waitForEvent("download");
  await opened.getByRole("button", { name: "Download the accepted copy" }).click();
  const facts = (await pdfPages(new Uint8Array(readFileSync(await (await kept).path())))).at(-1)!;
  expect(facts).toContain("Accepted from an emailed link");
  expect(facts).toContain("Nobody signed in");
  expect(facts).not.toContain("Signed electronically");
  await phone.close();

  // The owner's side: accepted by link, with the fingerprint of the PDF as sent.
  await page.goto(offerPage);
  await expect(page.getByTestId("offer-state")).toContainText("Accepted by link", NAV);
  await expect(
    page.getByText("whoever reads that mailbox could have accepted").first(),
  ).toBeVisible();
  const fingerprint = (await page.getByTestId("pdf-fingerprint").innerText()).replace(/\s/g, "");
  expect(fingerprint).toBe(createHash("sha256").update(asSent).digest("hex"));
  await check(page, "8-offer-accepted");
  await page.goto("/app");
  await expect(page.getByText("1 accepted job offer to act on.").first()).toBeVisible(NAV);

  // A copy for them, once the owner says who is asking was checked.
  await page.goto(offerPage);
  await expect(page.getByRole("button", { name: "Download the copy" })).toBeDisabled(NAV);
  await expect(async () => {
    await page.getByLabel("I checked that whoever is asking is this person").check();
    await expect(page.getByRole("button", { name: "Download the copy" })).toBeEnabled({
      timeout: 1_000,
    });
  }).toPass(NAV);
  const zip = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download the copy" }).click();
  expect((await zip).suggestedFilename()).toBe("job-offers-copy.zip");

  // The invite, with the address and the job filled in, and neither in the page's address.
  await page.getByRole("link", { name: "Invite them to fill in their details" }).click();
  await expect(page.locator('input[name="email"]')).toHaveValue(address, NAV);
  await expect(page.getByLabel("Job title")).toHaveValue("Baker");
  expect(page.url()).not.toContain("example.test");
  await check(page, "9-invite");

  // They join: added with that address, which proves nothing until they used an invite emailed to it.
  const worker = await adminClient()
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: "PF-0001",
      first_name: "Adebayo",
      last_name: "Okeke",
      email: address,
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(worker.error).toBeNull();
  await page.goto(offerPage);
  await expect(page.getByTestId("offer-people")).toContainText("only typed on their record", NAV);
  const db = await pgClient();
  try {
    await db.query(
      "alter table public.onboarding_invites disable trigger onboarding_invites_guard",
    );
    await db.query(
      `insert into public.onboarding_invites (organisation_id, email, role, job_title, on_payroll, token_hash, status, created_by, worker_id, submitted_at, decided_at, decided_by)
       values ($1, $2, 'staff', 'Baker', true, encode(extensions.gen_random_bytes(32), 'hex'), 'approved', $3, $4, now(), now(), $3)`,
      [owner.orgId, address, owner.userId, worker.data!.id],
    );
  } finally {
    await db.query(
      "alter table public.onboarding_invites enable always trigger onboarding_invites_guard",
    );
    await db.end();
  }
  await page.reload();
  await check(page, "10-this-is-them");
  await page.getByRole("button", { name: "This is them: send it to sign" }).click();
  await expect(page.getByTestId("offer-state")).toContainText("Waiting for them to sign", NAV);
  await page.goto("/app/people/letters/offers?list=all");
  await expect(page.getByTestId("offers-list")).toContainText("Adébáyọ̀ Ọkẹkẹ́", NAV);
  await check(page, "11-offers");
});

test("an admin isn't told that there are job offers", async ({ page }, testInfo) => {
  const owner = await createOwner(`offers-admin-${testInfo.project.name}`, `Own ${uniqueSuffix()}`);
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  await client.rpc("set_staff_part", {
    p_organisation_id: owner.orgId,
    p_part: "letters",
    p_enabled: true,
  });
  const admin = await createAccount(`offers-adm-${testInfo.project.name}`, "Ngozi Eze");
  await addMembership(owner.orgId, admin.userId, "admin");
  await signInViaUi(page, admin.email, admin.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/people/letters");
  await expect(page.getByRole("heading", { name: "Letters", exact: true })).toBeVisible(NAV);
  await expect(page.getByRole("link", { name: "Job offers" })).toHaveCount(0);
  await page.goto("/app/people/letters/offers");
  await expect(page.getByRole("link", { name: "Send an offer" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Job offers" })).toHaveCount(0);
});
