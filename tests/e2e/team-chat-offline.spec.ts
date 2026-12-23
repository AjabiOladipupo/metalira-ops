/**
 * Slice 14.2, team chat on the worker's phone (docs/PHASE_14.md "14.2 worker app chat"): read with no
 * network, a message that outlives closing the app, someone taken out while offline, and one phone
 * used by two people. Against the production build, where the service worker runs.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { adminClient, anonClient, pgClient } from "../rls/helpers/supabase";
import { jpeg } from "../unit/fixtures/chat-files";
import {
  NEEDS_SUPABASE,
  createOwner,
  supabaseReady,
  uniqueSuffix,
  type TestOwner,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390", "The worker app is phone-first.");
  test.setTimeout(180_000);
});

const PIN = "482916";
const NAV = { timeout: 20_000 };
const seen = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });

async function company() {
  const owner = await createOwner("chat-phone", `Phone Co ${uniqueSuffix()}`);
  const db = await pgClient();
  await db.query("update public.organisations set chat_mode = 'everyone' where id = $1", [
    owner.orgId,
  ]);
  await db.end();
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  return { owner, client };
}
type Client = Awaited<ReturnType<typeof company>>["client"];

/** A worker's invite link; opening it signs them in on this phone. */
async function invite(owner: TestOwner, client: Client, first: string, last: string) {
  const worker = await adminClient()
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      employment_type: "permanent",
      start_date: "2024-03-03",
      staff_id: `CP-${uniqueSuffix().slice(0, 4)}`,
      first_name: first,
      last_name: last,
    })
    .select("id")
    .single();
  const link = await client.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [worker.data!.id],
    p_sent_via: "print",
  });
  expect(link.error).toBeNull();
  return { workerId: worker.data!.id, token: link.data![0]!.token as string };
}

async function signIn(page: Page, token: string) {
  await page.goto(`/m/invite/${token}`);
  await page.getByLabel("New PIN").fill(PIN);
  await page.getByLabel("Type the PIN again").fill(PIN);
  await page.getByRole("checkbox", { name: /I have read this/ }).check();
  await page.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(page).toHaveURL(/\/m$/, NAV);
}

async function userOf(workerId: string): Promise<string> {
  const row = await adminClient()
    .from("memberships")
    .select("user_id")
    .eq("worker_id", workerId)
    .single();
  return row.data!.user_id;
}

async function openChat(page: Page) {
  await page.goto("/m/chat");
  const notice = seen(page, "chat-notice");
  await expect(notice).toContainText("kept on this phone for up to 3 days", NAV);
  // Nothing is saved before it is read.
  await page.waitForTimeout(1_000);
  expect(await savedThreads(page)).toBe("[]");
  await expect(async () => {
    await notice.getByRole("button", { name: "I have read this" }).click({ timeout: 2_000 });
    await expect(seen(page, "chat-search")).toBeVisible({ timeout: 3_000 });
  }).toPass(NAV);
}

/** The messages of every chat this phone keeps, as text. */
const savedThreads = (page: Page) =>
  page.evaluate(async () => {
    const found: unknown[] = [];
    for (const { name } of await indexedDB.databases()) {
      if (!name?.startsWith("metalira-chat")) continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const ask = indexedDB.open(name);
        ask.onsuccess = () => resolve(ask.result);
        ask.onerror = () => reject(ask.error);
      });
      if (db.objectStoreNames.contains("chats")) {
        const all = db.transaction("chats").objectStore("chats").getAll();
        await new Promise((resolve) => (all.onsuccess = resolve));
        found.push(...(all.result as { thread: unknown }[]).map((row) => row.thread));
      }
      db.close();
    }
    return JSON.stringify(found);
  });

/** Waits until the phone has the chat's messages (its row in the list has the newest alone), then takes its network away. */
async function goOffline(context: BrowserContext, page: Page, words: string) {
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  // A page opened before the service worker was ready gets it at the next load.
  if (!(await page.evaluate(() => navigator.serviceWorker.controller !== null))) {
    await page.reload();
  }
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, NAV);
  await expect.poll(() => savedThreads(page), NAV).toContain(`"body":"${words}"`);
  await context.setOffline(true);
}

/**
 * Closes the app while the network stays away. The browser ends its pretended "offline" for a page
 * that is closing, a moment before it is gone, and what waits there would still go, rightly, as its
 * writer. So that page loses its own way out first.
 */
async function closeApp(page: Page) {
  await page.evaluate(() => {
    window.fetch = () => Promise.reject(new TypeError("No network"));
  });
  await page.goto("about:blank");
  await page.close();
}

/** How often the message is on the server. Anyone but its writer having sent it is a failure. */
const sentCount = async (body: string, writerId: string) => {
  const db = await pgClient();
  try {
    const { rows } = await db.query<{ sender_user_id: string }>(
      "select sender_user_id from public.chat_messages where body = $1",
      [body],
    );
    for (const row of rows) expect(row.sender_user_id).toBe(writerId);
    return rows.length;
  } finally {
    await db.end();
  }
};

test("reads with no network, and a message written then goes once the app is opened again", async ({
  browser,
}, testInfo) => {
  const { owner, client } = await company();
  const peter = await invite(owner, client, "Peter", "Ade");
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 390, height: 844 },
  });
  let page = await context.newPage();
  await signIn(page, peter.token);
  const peterId = await userOf(peter.workerId);
  const direct = await client.rpc("chat_start_direct", {
    p_organisation_id: owner.orgId,
    p_user_id: peterId,
  });
  const words = `Open the gate at 6 ${randomUUID().slice(0, 8)}`;
  await client.rpc("chat_send", {
    p_organisation_id: owner.orgId,
    p_conversation_id: direct.data!,
    p_client_key: randomUUID(),
    p_body: words,
  });

  // The chat is never opened with a network: it is on the phone all the same, and still unread.
  await openChat(page);
  await expect(seen(page, "chat-row")).toContainText("Test Owner", NAV);
  await goOffline(context, page, words);

  await page.goto("/m");
  await page.getByRole("link", { name: "Read your chats" }).click();
  await expect(seen(page, "chat-saved")).toContainText("saved on this phone", NAV);
  await expect(seen(page, "chat-row").getByTestId("chat-unread")).toContainText("1");
  await seen(page, "chat-row").click();
  await expect(seen(page, "chat-message")).toContainText(words);
  await expect(seen(page, "chat-detail")).toContainText("No network. Saved today");

  // Written, then the app is closed and opened again, still with no network.
  const answer = `On my way ${randomUUID().slice(0, 8)}`;
  await seen(page, "chat-box").fill(answer);
  await seen(page, "chat-send").click();
  await expect(seen(page, "chat-status")).toContainText("It is saved on this phone", NAV);
  await closeApp(page);
  page = await context.newPage();
  await page.goto("/m/chat");
  await seen(page, "chat-row").click();
  await expect(seen(page, "chat-outgoing")).toContainText(answer, NAV);
  await closeApp(page);
  expect(await sentCount(answer, peterId)).toBe(0);

  // Any page of the app sends it.
  await context.setOffline(false);
  page = await context.newPage();
  await page.goto("/m");
  await expect.poll(() => sentCount(answer, peterId), NAV).toBe(1);
  await page.goto("/m/chat");
  await seen(page, "chat-row").click();
  await expect(seen(page, "chat-message").filter({ hasText: answer })).toHaveCount(1, NAV);
  await expect(seen(page, "chat-outgoing")).toHaveCount(0);
  await expect(seen(page, "chat-saved")).toHaveCount(0);

  // The company closes chat: any page of the app takes the saved chats away, Chat never opened.
  expect(await savedThreads(page)).toContain(words);
  const db = await pgClient();
  await db.query("update public.organisations set chat_mode = 'off' where id = $1", [owner.orgId]);
  await db.end();
  await page.goto("/m");
  await expect.poll(() => savedThreads(page), NAV).toBe("[]");
  await context.close();
});

/** Slice 14.4a: a small photo waits as words do; a document only while the app is open. */
test("a photo taken with no network waits on the phone and goes later, a document doesn't wait", async ({
  browser,
}, testInfo) => {
  const { owner, client } = await company();
  const peter = await invite(owner, client, "Peter", "Ade");
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 390, height: 844 },
  });
  let page = await context.newPage();
  await signIn(page, peter.token);
  const direct = await client.rpc("chat_start_direct", {
    p_organisation_id: owner.orgId,
    p_user_id: await userOf(peter.workerId),
  });
  const words = `Send me the gate ${randomUUID().slice(0, 8)}`;
  await client.rpc("chat_send", {
    p_organisation_id: owner.orgId,
    p_conversation_id: direct.data!,
    p_client_key: randomUUID(),
    p_body: words,
  });
  await openChat(page);
  await goOffline(context, page, words);
  await page.goto("/m/chat");
  await seen(page, "chat-row").click();
  const attach = async (input: string, file: Parameters<Page["setInputFiles"]>[1]) => {
    await seen(page, "chat-attach").click();
    await page.getByTestId(input).setInputFiles(file);
    await expect(seen(page, "chat-chosen")).toBeVisible(NAV);
    await seen(page, "chat-send").click();
  };
  await attach("chat-photo-input", {
    name: "gate.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from(jpeg),
  });
  const waiting = seen(page, "chat-outgoing");
  await expect(waiting).toContainText("It is saved on this phone", NAV);
  await attach("chat-document-input", {
    name: "Rota.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Ada, Sunday"),
  });
  await expect(waiting.filter({ hasText: "Rota.txt" })).toContainText("Keep the app open", NAV);
  await waiting.filter({ hasText: "Rota.txt" }).getByTestId("chat-file-stop").click();
  await expect(waiting).toHaveCount(1);
  await closeApp(page);

  await context.setOffline(false);
  page = await context.newPage();
  await page.goto("/m");
  const sent = async () => {
    const db = await pgClient();
    const { rows } = await db.query<{ kind: string }>(
      "select kind from private.chat_files where organisation_id = $1 and sent_at is not null",
      [owner.orgId],
    );
    await db.end();
    return rows.map((r) => r.kind);
  };
  await expect.poll(sent, NAV).toEqual(["photo"]);
  await page.goto("/m/chat");
  await seen(page, "chat-row").click();
  await expect(seen(page, "chat-photo")).toHaveAttribute("data-loaded", "true", NAV);
  await expect(seen(page, "chat-outgoing")).toHaveCount(0);
  await context.close();
});

test("taken out of a group while offline: nothing is sent, it says why, and the chat goes", async ({
  browser,
}, testInfo) => {
  const { owner, client } = await company();
  const peter = await invite(owner, client, "Peter", "Ade");
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await signIn(page, peter.token);
  const peterId = await userOf(peter.workerId);
  const group = await client.rpc("chat_create_group", {
    p_organisation_id: owner.orgId,
    p_title: "Night team",
    p_user_ids: [peterId],
  });
  const words = `Gate code changes ${randomUUID().slice(0, 8)}`;
  await client.rpc("chat_send", {
    p_organisation_id: owner.orgId,
    p_conversation_id: group.data!,
    p_client_key: randomUUID(),
    p_body: words,
  });
  await openChat(page);
  await expect(seen(page, "chat-row")).toContainText("Night team", NAV);
  await goOffline(context, page, words);
  await page.goto("/m/chat");
  await seen(page, "chat-row").click();
  const answer = `Noted ${randomUUID().slice(0, 8)}`;
  await seen(page, "chat-box").fill(answer);
  await seen(page, "chat-send").click();
  await expect(seen(page, "chat-status")).toContainText("It is saved on this phone", NAV);

  const out = await client.rpc("chat_remove_member", {
    p_organisation_id: owner.orgId,
    p_conversation_id: group.data!,
    p_user_id: peterId,
  });
  expect(out.error).toBeNull();
  await context.setOffline(false);
  await page.goto("/m/chat");
  const unsent = seen(page, "chat-unsent");
  await expect(unsent).toContainText("Not sent to Night team", NAV);
  await expect(unsent).toContainText(answer);
  await expect(seen(page, "chat-row")).toHaveCount(0);
  await unsent.getByRole("button", { name: "Delete" }).click();
  await expect(unsent).toHaveCount(0);
  expect(await sentCount(answer, peterId)).toBe(0);

  await context.setOffline(true);
  await page.goto("/m/chat");
  await expect(seen(page, "chat-search")).toBeVisible(NAV);
  await expect(page.getByText(words)).toHaveCount(0);
  await expect(seen(page, "chat-row")).toHaveCount(0);
  await context.close();
});

test("one phone, two people: a session that ended and a sign-out leave no chat behind", async ({
  browser,
}, testInfo) => {
  const { owner, client } = await company();
  const peter = await invite(owner, client, "Peter", "Ade");
  const amina = await invite(owner, client, "Amina", "Yusuf");
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await signIn(page, peter.token);
  const peterId = await userOf(peter.workerId);
  const direct = await client.rpc("chat_start_direct", {
    p_organisation_id: owner.orgId,
    p_user_id: peterId,
  });
  const words = `For Peter only ${randomUUID().slice(0, 8)}`;
  await client.rpc("chat_send", {
    p_organisation_id: owner.orgId,
    p_conversation_id: direct.data!,
    p_client_key: randomUUID(),
    p_body: words,
  });
  await openChat(page);
  await goOffline(context, page, words);
  const answer = `Peter's answer ${randomUUID().slice(0, 8)}`;
  await seen(page, "chat-row").click();
  await seen(page, "chat-box").fill(answer);
  await seen(page, "chat-send").click();
  await expect(seen(page, "chat-status")).toContainText("It is saved on this phone", NAV);

  // Peter's session is gone: the app sends him to sign in, and his chats leave the phone.
  await closeApp(page);
  await context.clearCookies();
  await context.setOffline(false);
  const next = await context.newPage();
  await next.goto("/m");
  await expect(next).toHaveURL(/\/m\/sign-in/, NAV);
  await next.waitForTimeout(1_000);
  await context.setOffline(true);
  await next.goto("/m/chat");
  await expect(seen(next, "chat-none-saved")).toBeVisible(NAV);
  await expect(next.getByText(words)).toHaveCount(0);

  // Amina signs in on it: she sees nothing of his, and his message doesn't go under her name.
  await context.setOffline(false);
  await signIn(next, amina.token);
  await openChat(next);
  await expect(next.getByText("No chats yet").filter({ visible: true })).toBeVisible(NAV);
  await expect(seen(next, "chat-unsent")).toHaveCount(0);
  await next.waitForTimeout(2_000);
  expect(await sentCount(answer, peterId)).toBe(0);

  // Her own sign-out: nothing opens with no network.
  await next.goto("/m/me");
  await next.getByRole("button", { name: "Sign out" }).filter({ visible: true }).click();
  await expect(next).toHaveURL(/\/m\/sign-in/, NAV);
  await context.setOffline(true);
  await next.goto("/m/chat");
  await expect(seen(next, "chat-none-saved")).toBeVisible(NAV);
  await context.close();
});
