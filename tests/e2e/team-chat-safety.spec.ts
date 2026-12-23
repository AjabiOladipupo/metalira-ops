/**
 * Slice 14.6, team chat's safety and records (docs/PHASE_14.md "14.6 design"), at 390px and 1440px: a
 * worker reports a message, HR opens and closes the report, the reporter is told only that someone
 * looked; blocking one to one; one's own messages to download; a screen that closes at once.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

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
const seen = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });

async function signedIn(account: { email: string; password: string }) {
  const client = anonClient();
  await client.auth.signInWithPassword(account);
  return client;
}
type Client = Awaited<ReturnType<typeof signedIn>>;

async function onPhone(
  browser: Browser,
  baseURL: string | undefined,
  owner: TestOwner,
  client: Client,
  first: string,
) {
  const worker = await adminClient()
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      employment_type: "permanent",
      start_date: "2024-03-03",
      staff_id: `CS-${uniqueSuffix().slice(0, 4)}`,
      first_name: first,
      last_name: "Ade",
    })
    .select("id")
    .single();
  const invite = await client.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [worker.data!.id],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto(`/m/invite/${invite.data![0]!.token}`);
  await page.getByLabel("New PIN").fill(PIN);
  await page.getByLabel("Type the PIN again").fill(PIN);
  await page.getByRole("checkbox", { name: /I have read this/ }).check();
  await page.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(page).toHaveURL(/\/m$/, NAV);
  const { data } = await adminClient()
    .from("memberships")
    .select("user_id")
    .eq("worker_id", worker.data!.id)
    .single();
  return { page, context, userId: data!.user_id };
}

async function openChat(page: Page, path: string) {
  await page.goto(path);
  const notice = seen(page, "chat-notice");
  await expect(notice).toContainText("not end to end", NAV);
  await expect(async () => {
    await notice.getByRole("button", { name: "I have read this" }).click({ timeout: 2_000 });
    await expect(seen(page, "chat-search")).toBeVisible({ timeout: 3_000 });
  }).toPass(NAV);
}

test("a report, a block and one's own messages", async ({ page, browser, baseURL }) => {
  test.setTimeout(240_000);
  const owner = await createOwner("chat-safety", `Safety Co ${uniqueSuffix()}`);
  const db = await pgClient();
  await db.query("update public.organisations set chat_mode = 'everyone' where id = $1", [
    owner.orgId,
  ]);
  const client = await signedIn(owner);
  const rude = await createAccount("chat-safety-fin", "Bola Adeyemi");
  // Not one of those a worker can't block.
  await addMembership(owner.orgId, rude.userId, "finance");
  const hr = await createAccount("chat-safety-hr", "Chika Obi");
  await addMembership(owner.orgId, hr.userId, "hr");
  const peter = await onPhone(browser, baseURL, owner, client, "Peter");
  const phone = peter.page;
  const theirs = await signedIn(rude);
  const chat = await theirs.rpc("chat_start_direct", {
    p_organisation_id: owner.orgId,
    p_user_id: peter.userId,
  });
  const words = `You are useless ${randomUUID().slice(0, 8)}`;
  await theirs.rpc("chat_send", {
    p_organisation_id: owner.orgId,
    p_conversation_id: chat.data!,
    p_client_key: randomUUID(),
    p_body: words,
  });

  // Peter reads the notice, once: on record, so another device doesn't ask again.
  await openChat(phone, "/m/chat");
  await expect
    .poll(
      async () =>
        (
          await db.query(
            "select notice_version from private.chat_notice_readings where user_id = $1",
            [peter.userId],
          )
        ).rows,
      NAV,
    )
    .toEqual([{ notice_version: "0.4" }]);
  await phone.evaluate(() => localStorage.removeItem("metalira.chat-notice"));
  await phone.goto("/m/chat");
  await expect(seen(phone, "chat-search")).toBeVisible(NAV);

  // He reports it.
  await seen(phone, "chat-row").click();
  await expect(seen(phone, "chat-message").filter({ hasText: words })).toHaveCount(1, NAV);
  await seen(phone, "chat-options").click();
  await seen(phone, "chat-report-open").click();
  const form = seen(phone, "chat-report");
  await expect(form).toContainText("Bola Adeyemi isn't told", NAV);
  await form.getByRole("button", { name: "Send report" }).click();
  await expect(form.getByRole("alert")).toHaveText("Choose what is wrong.");
  await form.getByLabel("What is wrong?").selectOption("bullying");
  await expect(form.getByRole("alert")).toHaveCount(0);
  await form.getByLabel(/Anything to add/).fill("Every morning");
  await form.getByRole("button", { name: "Send report" }).click();
  await expect(seen(phone, "chat-reported")).toContainText("You reported this", NAV);

  // HR finds it on Home, opens it and closes it. Nothing of it shows before Open.
  await signInViaUi(page, hr.email, hr.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await expect(
    page
      .getByText("1 chat message reported, waiting for you to look.")
      .filter({ visible: true })
      .first(),
  ).toBeVisible(NAV);
  await page.goto("/app/chat/reports");
  const row = seen(page, "chat-report-row");
  await expect(row).toContainText("Bullying or insults: Bola Adeyemi", NAV);
  await expect(page.getByText(words)).toHaveCount(0);
  await row.getByRole("button", { name: "Open" }).click();
  const detail = seen(page, "chat-report-detail");
  await expect(detail).toContainText(words, NAV);
  await expect(detail).toContainText("Every morning");
  await expect(detail).toContainText("Reported by Peter Ade");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await detail.getByRole("button", { name: "Remove this message" }).click();
  await expect(detail.getByTestId("chat-report-remove-ask")).toContainText("Only the two of them");
  await detail.getByRole("button", { name: "Remove it" }).click();
  await expect(detail).toContainText("Chika Obi removed a message for everyone", NAV);
  await detail.getByLabel(/Your note/).fill("Spoke to Bola");
  await detail.getByRole("button", { name: "Close with this note" }).click();
  await expect(page.getByText("No reports are waiting.").filter({ visible: true })).toBeVisible(
    NAV,
  );

  // Peter is told that someone looked, without a reload, and the words are gone.
  await expect(seen(phone, "chat-reported")).toHaveText("Someone has looked at your report.", NAV);
  await expect(phone.getByText(words)).toHaveCount(0);
  await expect(seen(phone, "chat-message").first()).toContainText("Removed by your company");

  // He blocks the sender: neither writes, and the sender's side says no more than that.
  await seen(phone, "chat-open-people").click();
  // A mute holds in a chat of two, whoever is quoted.
  await expect(seen(phone, "chat-mute")).toBeVisible(NAV);
  await expect(phone.getByText("You still get an alert")).toHaveCount(0);
  await seen(phone, "chat-block").getByRole("button", { name: "Block this person" }).click();
  await seen(phone, "chat-block").getByRole("button", { name: "Block", exact: true }).click();
  await expect(
    seen(phone, "chat-block").getByRole("button", { name: "Unblock this person" }),
  ).toBeVisible(NAV);
  await seen(phone, "chat-back").click();
  await expect(seen(phone, "chat-closed")).toContainText("You blocked this person", NAV);
  const refused = await theirs.rpc("chat_send", {
    p_organisation_id: owner.orgId,
    p_conversation_id: chat.data!,
    p_client_key: randomUUID(),
    p_body: "Hello?",
  });
  expect(refused.error?.code).toBe("MLCHF");
  await seen(phone, "chat-open-people").click();
  await seen(phone, "chat-block").getByRole("button", { name: "Unblock this person" }).click();
  await expect(
    seen(phone, "chat-block").getByRole("button", { name: "Block this person" }),
  ).toBeVisible(NAV);
  await seen(phone, "chat-back").click();

  // What he wrote, and only that, is his to keep.
  const own = `I will tell HR ${randomUUID().slice(0, 8)}`;
  await seen(phone, "chat-box").fill(own);
  await seen(phone, "chat-send").click();
  await expect(seen(phone, "chat-message").filter({ hasText: own })).toHaveCount(1, NAV);
  await phone.goto("/m/chat");
  const download = phone.waitForEvent("download");
  await seen(phone, "chat-my-messages").click();
  const file = await readFile(await (await download).path(), "utf8");
  expect(file).toContain(own);
  expect(file).toContain("One to one");
  expect(file).not.toContain("Bola");
  expect(file).not.toContain("useless");

  // Chat switched off: his open screen closes at once.
  await seen(phone, "chat-row").click();
  await expect(seen(phone, "chat-message").filter({ hasText: own })).toHaveCount(1, NAV);
  const off = await client.rpc("set_company_chat", {
    p_organisation_id: owner.orgId,
    p_mode: "off",
  });
  expect(off.error).toBeNull();
  await expect(phone.getByText(own)).toHaveCount(0, { timeout: 10_000 });
  // What was written before can still be reported.
  await phone.goto("/m/chat");
  await expect(seen(phone, "chat-off")).toBeVisible(NAV);
  await seen(phone, "chat-report-after-off").click();
  const after = seen(phone, "chat-report-left");
  await after.getByLabel("Who is it about?").selectOption({ label: "Bola Adeyemi, one to one" });
  await after.getByLabel("What is wrong?").selectOption("threat");
  await after.getByRole("button", { name: "Send report" }).click();
  await expect(seen(phone, "chat-report-sent")).toBeVisible(NAV);
  await db.end();
  await peter.context.close();
});

test("someone taken out of a group can still say who hurt them", async ({
  browser,
  baseURL,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390", "The worker app is phone-first.");
  test.setTimeout(180_000);
  const owner = await createOwner("chat-left", `Left Co ${uniqueSuffix()}`);
  const db = await pgClient();
  await db.query("update public.organisations set chat_mode = 'everyone' where id = $1", [
    owner.orgId,
  ]);
  const client = await signedIn(owner);
  const rude = await createAccount("chat-left-ops", "Tunde Bello");
  await addMembership(owner.orgId, rude.userId, "ops_manager");
  const peter = await onPhone(browser, baseURL, owner, client, "Peter");
  const phone = peter.page;
  const theirs = await signedIn(rude);
  const group = await theirs.rpc("chat_create_group", {
    p_organisation_id: owner.orgId,
    p_title: "Gate team",
    p_user_ids: [peter.userId],
  });
  const words = `Nobody likes you ${randomUUID().slice(0, 8)}`;
  await theirs.rpc("chat_send", {
    p_organisation_id: owner.orgId,
    p_conversation_id: group.data!,
    p_client_key: randomUUID(),
    p_body: words,
  });
  await theirs.rpc("chat_remove_member", {
    p_organisation_id: owner.orgId,
    p_conversation_id: group.data!,
    p_user_id: peter.userId,
  });
  await openChat(phone, "/m/chat");
  await seen(phone, "chat-left-groups").click();
  const panel = seen(phone, "chat-report-left");
  await expect(panel.getByLabel("Who is it about?")).toBeVisible(NAV);
  await panel.getByLabel("Who is it about?").selectOption({ label: "Tunde Bello, in Gate team" });
  await panel.getByLabel("What is wrong?").selectOption("bullying");
  await expect(panel).not.toContainText(words);
  await panel.getByRole("button", { name: "Send report" }).click();
  await expect(seen(phone, "chat-report-sent")).toBeVisible(NAV);
  const { rows } = await db.query(
    "select body, reported from private.chat_report_copies where organisation_id = $1",
    [owner.orgId],
  );
  expect(rows).toEqual([{ body: words, reported: true }]);

  // Employment ends while a chat is open: what is on the screen goes, by itself.
  const last = await theirs.rpc("chat_start_direct", {
    p_organisation_id: owner.orgId,
    p_user_id: peter.userId,
  });
  const lastWords = `Hand in your keys ${randomUUID().slice(0, 8)}`;
  await theirs.rpc("chat_send", {
    p_organisation_id: owner.orgId,
    p_conversation_id: last.data!,
    p_client_key: randomUUID(),
    p_body: lastWords,
  });
  await phone.goto(`/m/chat?c=${last.data}`);
  await expect(seen(phone, "chat-message").filter({ hasText: lastWords })).toHaveCount(1, NAV);
  // The live channel joins a moment after the page is drawn.
  await phone.waitForTimeout(3_000);
  await db.query(
    "update public.workers set end_date = private.org_today($1) - 1 where organisation_id = $1",
    [owner.orgId],
  );
  await expect(phone.getByText(lastWords)).toHaveCount(0, { timeout: 10_000 });
  await db.end();
  await peter.context.close();
});
