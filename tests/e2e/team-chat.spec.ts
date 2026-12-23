/**
 * Slice 14.1, the chat screens (docs/PHASE_14.md "14.1 screens"), with two people in two browsers:
 * a manager at 390px and 1440px, and a worker in the worker app or a second manager.
 */
import { expect, test, type Browser, type Page } from "@playwright/test";

import { adminClient, anonClient, pgClient } from "../rls/helpers/supabase";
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

const PIN = "482916";
const NAV = { timeout: 20_000 };
/** Less than the 15 seconds a page waits when it has no live channel: the signal brought it. */
const LIVE = { timeout: 10_000 };

const seen = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });
const message = (page: Page, text: string) =>
  seen(page, "chat-message").filter({ hasText: text }).last();

async function expectFits(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** A company with team chat on for everyone. */
async function chatCompany(): Promise<TestOwner> {
  const owner = await createOwner("chat-owner", `Chat Co ${uniqueSuffix()}`);
  const db = await pgClient();
  try {
    await db.query("update public.organisations set chat_mode = 'everyone' where id = $1", [
      owner.orgId,
    ]);
  } finally {
    await db.end();
  }
  return owner;
}

async function openChat(page: Page, path: string) {
  await page.goto(path);
  const notice = seen(page, "chat-notice");
  await expect(notice).toContainText("can see that you have read it", NAV);
  await expect(async () => {
    await notice.getByRole("button", { name: "I have read this" }).click({ timeout: 2_000 });
    await expect(seen(page, "chat-search")).toBeVisible({ timeout: 3_000 });
  }).toPass(NAV);
}

async function send(page: Page, text: string) {
  await seen(page, "chat-box").fill(text);
  await seen(page, "chat-send").click();
}

/** A second person's browser at the test's own screen size. */
async function secondManager(browser: Browser, baseURL: string | undefined, owner: TestOwner) {
  const account = await createAccount("chat-second", "Bola Adeyemi");
  await addMembership(owner.orgId, account.userId, "ops_manager");
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await signInViaUi(page, account.email, account.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  return { context, page };
}

test("a manager and a worker message each other", async ({ page, browser, baseURL }) => {
  test.setTimeout(240_000);
  const owner = await chatCompany();
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const worker = await adminClient()
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      employment_type: "permanent",
      start_date: "2024-03-03",
      staff_id: `CH-${uniqueSuffix().slice(0, 4)}`,
      first_name: "Peter",
      last_name: "Ade",
    })
    .select("id")
    .single();
  expect(worker.error).toBeNull();
  const invite = await client.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [worker.data!.id],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const phone = await context.newPage();
  await phone.goto(`/m/invite/${invite.data![0]!.token}`);
  await phone.getByLabel("New PIN").fill(PIN);
  await phone.getByLabel("Type the PIN again").fill(PIN);
  await phone.getByRole("checkbox", { name: /I have read this/ }).check();
  await phone.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(phone).toHaveURL(/\/m$/, NAV);

  // The manager starts the chat, and a worker who has no chats sees it.
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await openChat(page, "/app/chat");
  await expectFits(page);
  await seen(page, "chat-new").click();
  await seen(page, "chat-find-person").fill("peter");
  await seen(page, "chat-person").filter({ hasText: "Peter Ade" }).click();
  await expect(page).toHaveURL(/\/app\/chat\?c=/, NAV);
  await send(page, "Please open the gate at 6");
  await expect(message(page, "open the gate at 6")).toBeVisible(NAV);
  await expect(seen(page, "chat-status")).toHaveText("Sent", NAV);
  await expectFits(page);
  // The whole box is on screen without scrolling the page.
  await expect(seen(page, "chat-voice-record")).toBeInViewport({ ratio: 1 });

  await phone.goto("/m");
  await expect(seen(phone, "chat-home-row")).toContainText("1", NAV);
  await openChat(phone, "/m/chat");
  await seen(phone, "chat-row").filter({ hasText: "Test Owner" }).click();
  await expect(message(phone, "open the gate at 6")).toBeVisible(NAV);
  await expectFits(phone);

  // An answer arrives by itself.
  await send(phone, "Yes, I will");
  await expect(message(page, "Yes, I will")).toBeVisible(LIVE);

  // The warning, then a change of mind.
  await send(page, "Use account 0123456789");
  await expect(seen(page, "chat-number-warning")).toContainText("bank account number");
  await expect(message(page, "0123456789")).toHaveCount(0);
  await page.getByRole("button", { name: "Change it" }).filter({ visible: true }).click();
  await send(page, "Come to the ofice after");
  await expect(message(phone, "ofice after")).toBeVisible(LIVE);
  await expect(seen(page, "chat-status")).toHaveText("Read", { timeout: 60_000 });

  // Edit, then remove: both show to the other.
  await seen(page, "chat-options").last().click();
  await page.getByRole("button", { name: "Edit", exact: true }).filter({ visible: true }).click();
  await expect(seen(page, "chat-box")).toHaveValue("Come to the ofice after");
  await send(page, "Come to the office after");
  await expect(message(phone, "the office after")).toContainText("Edited", LIVE);
  await seen(page, "chat-options").last().click();
  const remove = page.getByRole("button", { name: "Remove", exact: true }).filter({
    visible: true,
  });
  await remove.click();
  await expect(page.getByText("Remove this message?").filter({ visible: true })).toBeVisible();
  await remove.click();
  await expect(message(phone, "Message removed")).toBeVisible(LIVE);
  await expect(message(phone, "the office after")).toHaveCount(0);

  // No network: it waits, says so, and goes by itself, once.
  await phone.context().setOffline(true);
  await send(phone, "On my way now");
  await expect(seen(phone, "chat-status")).toContainText("Waiting for network", NAV);
  await phone.context().setOffline(false);
  await expect(message(page, "On my way now")).toBeVisible(NAV);
  await expect(seen(phone, "chat-status")).toHaveText(/Sent|Read/, NAV);
  await expect(seen(page, "chat-message").filter({ hasText: "On my way now" })).toHaveCount(1);

  // The thread fills a phone; Back goes to the list, then the chat has nothing unread.
  if (page.viewportSize()!.width < 1024) await seen(page, "chat-back").click();
  await expect(seen(page, "chat-row")).toContainText("On my way now", NAV);
  await expect(seen(page, "chat-row").getByTestId("chat-unread")).toHaveCount(0);

  // After signing out, Back shows none of it, in either app.
  await page.getByRole("button", { name: "Account menu" }).filter({ visible: true }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in/, NAV);
  await phone.goto("/m/chat");
  await seen(phone, "chat-row").click();
  await expect(message(phone, "On my way now")).toBeVisible(NAV);
  await seen(phone, "chat-back").click();
  await phone.getByRole("link", { name: "Back to Home" }).filter({ visible: true }).click();
  await expect(phone).toHaveURL(/\/m$/, NAV);
  await phone.getByRole("link", { name: "Me", exact: true }).filter({ visible: true }).click();
  await phone.getByRole("button", { name: "Sign out" }).filter({ visible: true }).click();
  await expect(phone).toHaveURL(/\/m\/sign-in/, NAV);
  for (const signedOut of [page, phone]) {
    for (let i = 0; i < 4; i += 1) {
      await signedOut.goBack().catch(() => null);
      await expect(seen(signedOut, "chat-row")).toHaveCount(0);
      await expect(signedOut.getByText("On my way now").filter({ visible: true })).toHaveCount(0);
    }
  }
  await context.close();
});

test("a lost channel and a broken send still get there, once", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const owner = await chatCompany();
  const second = await secondManager(browser, baseURL, owner);
  // This browser never gets a live channel.
  await page.routeWebSocket(/\/realtime\/v1\//, (ws) => ws.close());
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await openChat(page, "/app/chat");
  await seen(page, "chat-search").fill("bola");
  await seen(page, "chat-person").filter({ hasText: "Bola Adeyemi" }).click();
  await expect(seen(page, "chat-detail")).toHaveText("Reconnecting…", NAV);

  // The first answer is lost after the message was saved: the same key goes again.
  const keys: string[] = [];
  await page.route("**/app/chat/api/send", async (route) => {
    keys.push((route.request().postDataJSON() as { input: { clientKey: string } }).input.clientKey);
    if (keys.length === 1) {
      await route.fetch();
      await route.abort();
    } else await route.continue();
  });
  await send(page, "Shift change at noon");
  await expect(seen(page, "chat-status")).toHaveText("Sent", NAV);
  await openChat(second.page, "/app/chat");
  await seen(second.page, "chat-row").click();
  await expect(message(second.page, "Shift change at noon")).toBeVisible(NAV);
  await expect(seen(second.page, "chat-message")).toHaveCount(1);
  expect(new Set(keys).size).toBe(1);

  // Without a channel the page reads again by itself.
  await send(second.page, "Noted");
  await expect(message(page, "Noted")).toBeVisible({ timeout: 30_000 });

  // A refusal says why, and is there to try again or delete.
  await page.unroute("**/app/chat/api/send");
  await page.route("**/app/chat/api/send", (route) =>
    route.fulfill({ json: { ok: false, code: "MLCH6", message: "Wait a minute." } }),
  );
  await send(page, "Too many");
  const failed = seen(page, "chat-outgoing");
  await expect(failed).toContainText("Not sent. Wait a minute.", NAV);
  await failed.getByRole("button", { name: "Delete" }).click();
  await expect(failed).toHaveCount(0);
  await second.context.close();
});

test("a group: made, read by those in it, and gone for someone taken out", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const owner = await chatCompany();
  const second = await secondManager(browser, baseURL, owner);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await openChat(page, "/app/chat");
  await seen(page, "chat-new").click();
  await page.getByRole("button", { name: "New group" }).filter({ visible: true }).click();
  await page.getByLabel("Group name").filter({ visible: true }).fill("Night team leads");
  await seen(page, "chat-person").filter({ hasText: "Bola Adeyemi" }).click();
  await page.getByRole("button", { name: "Make group" }).filter({ visible: true }).click();
  await expect(seen(page, "chat-detail")).toHaveText("2 people", NAV);
  await send(page, "Welcome");
  await expect(message(page, "Welcome")).toBeVisible(NAV);

  // The menu's number, on another page of the app.
  const other = second.page;
  await other.goto("/app");
  if (other.viewportSize()!.width < 1024) await expect(seen(other, "chat-dot")).toBeVisible(NAV);
  else await expect(seen(other, "chat-unread").first()).toContainText("1", NAV);
  await openChat(other, "/app/chat");
  await seen(other, "chat-row").filter({ hasText: "Night team leads" }).click();
  await expect(message(other, "Welcome")).toContainText("Test Owner", NAV);

  await seen(page, "chat-open-people").click();
  await expect(
    page.getByRole("button", { name: "Leave group" }).filter({ visible: true }),
  ).toBeVisible();
  await seen(page, "chat-member").filter({ hasText: "Bola" }).getByRole("button").click();
  await expectFits(page);
  await page.getByRole("button", { name: "Take out", exact: true }).last().click();
  await expect(seen(page, "chat-member")).toHaveCount(1, NAV);

  // With the chat still open on their screen: what it held goes.
  await expect(seen(other, "chat-message")).toHaveCount(0, { timeout: 30_000 });
  await expect(other.getByText("isn't there for you").filter({ visible: true })).toBeVisible(NAV);
  await second.context.close();
});
