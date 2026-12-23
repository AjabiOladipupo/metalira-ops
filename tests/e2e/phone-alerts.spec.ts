/**
 * Slice 14.5, phone alerts (docs/PHASE_14.md "What 14.5 built"): turned on by the person, sent when
 * someone writes and the chat isn't open, shown by the real service worker, and never on a phone
 * that someone else uses now. The push service is a pretend one (helpers/push-service.ts).
 */
import { expect, test, type Page } from "@playwright/test";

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
import { TEST_CRON_SECRET } from "./helpers/server-env";
import { deliver, shown, startPushService } from "./helpers/push-service";

test.skip(!supabaseReady, NEEDS_SUPABASE);
test.setTimeout(120_000);
// The full browser: the small one other tests use can't show a notification.
test.use({ channel: "chromium" });

const PIN = "482916";
const NAV = { timeout: 20_000 };
/** The 4 seconds the server waits for the chat to be read, and some. */
const SENT = { timeout: 15_000 };
const SECRET = "the gate code is under the mat";

const seen = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });

async function company(): Promise<TestOwner> {
  const owner = await createOwner("alerts", `Alert Co ${uniqueSuffix()}`);
  const db = await pgClient();
  // Whatever the time and day the test runs, it is inside everyone's hours.
  await db.query(
    `update public.organisations set chat_mode = 'everyone', default_work_days = '{1,2,3,4,5,6,7}',
       alert_work_from = '00:00', alert_work_to = '23:59' where id = $1`,
    [owner.orgId],
  );
  await db.query(
    `insert into private.phone_alert_settings (organisation_id, user_id, hours_from, hours_to)
     values ($1, $2, '00:00', '00:00')`,
    [owner.orgId, owner.userId],
  );
  await db.end();
  return owner;
}

/** A worker's invite link; opening it signs them in on this phone. */
async function invite(owner: TestOwner, first: string, last: string) {
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const worker = await adminClient()
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      employment_type: "permanent",
      start_date: "2024-03-03",
      staff_id: `AL-${uniqueSuffix().slice(0, 4)}`,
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
  return link.data![0]!.token as string;
}

async function acceptInvite(page: Page, token: string) {
  await page.goto(`/m/invite/${token}`);
  await page.getByLabel("New PIN").fill(PIN);
  await page.getByLabel("Type the PIN again").fill(PIN);
  await page.getByRole("checkbox", { name: /I have read this/ }).check();
  await page.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(page).toHaveURL(/\/m$/, NAV);
}

async function openChat(page: Page, path: string) {
  await page.goto(path);
  const notice = seen(page, "chat-notice");
  await expect(async () => {
    if (await notice.isVisible()) {
      await notice.getByRole("button", { name: "I have read this" }).click({ timeout: 2_000 });
    }
    await expect(seen(page, "chat-search")).toBeVisible({ timeout: 3_000 });
  }).toPass(NAV);
}

async function writeTo(page: Page, person: string, text: string) {
  await openChat(page, "/app/chat");
  await seen(page, "chat-new").click();
  await seen(page, "chat-find-person").fill(person);
  await seen(page, "chat-person").filter({ hasText: person }).click();
  await expect(page).toHaveURL(/\/app\/chat\?c=/, NAV);
  await write(page, text);
}
async function write(page: Page, text: string) {
  await seen(page, "chat-box").fill(text);
  await seen(page, "chat-send").click();
  await expect(seen(page, "chat-message").filter({ hasText: text }).last()).toBeVisible(NAV);
}

const turnOn = async (page: Page) => {
  await seen(page, "alerts-turn-on").click(NAV);
  await expect(seen(page, "alerts-on")).toBeVisible(NAV);
};
const fits = async (page: Page) => {
  const panel = await seen(page, "phone-alerts").boundingBox();
  expect(panel!.x).toBeGreaterThanOrEqual(0);
  expect(panel!.x + panel!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
};
/** Whose alerts this browser takes, by app. */
const kept = (page: Page) =>
  page.evaluate(async () => {
    const cache = await caches.open("phone-alerts");
    return (await cache.keys()).map((r) => new URL(r.url).pathname).sort();
  });
const scopes = (page: Page) =>
  page.evaluate(async () =>
    (await navigator.serviceWorker.getRegistrations()).map((r) => new URL(r.scope).pathname).sort(),
  );

test("a worker is told who wrote, once, and only on their own phone", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390", "The worker app is phone-first.");
  const owner = await company();
  const push = await startPushService();
  await push.use(page.context());
  await acceptInvite(page, await invite(owner, "Peter", "Ade"));

  // Nothing is asked before the button is pressed.
  await openChat(page, "/m/chat");
  await seen(page, "chat-alerts-link").click();
  await expect(page).toHaveURL(/\/m\/me\/alerts$/, NAV);
  await expect(page.getByText("30 minutes before your shift")).toBeVisible(NAV);
  await turnOn(page);
  await fits(page);
  expect(await kept(page)).toEqual(["/phone-alerts/m"]);
  // The worker app is put away: a page of the site that isn't the app.
  await page.goto("/legal/worker-privacy");

  const other = await browser.newContext({ baseURL });
  const manager = await other.newPage();
  await signInViaUi(manager, owner.email, owner.password);
  await expect(manager).toHaveURL(/\/app/, NAV);
  await writeTo(manager, "Peter Ade", SECRET);
  await expect.poll(() => push.alerts.length, SENT).toBe(1);
  const [first] = push.alerts;
  expect(first!.title).toMatch(/ sent you a message$/);
  expect(JSON.stringify(first)).not.toContain("gate code");

  // One alert until it is read; an urgent one comes anyway.
  await write(manager, "Are you there?");
  await seen(manager, "chat-urgent").click();
  await expect(seen(manager, "chat-urgent-on")).toBeVisible();
  await write(manager, "The alarm is ringing");
  await expect(seen(manager, "chat-urgent-label")).toHaveText("Urgent");
  await expect.poll(() => push.alerts.length, SENT).toBe(2);
  expect(push.alerts[1]).toMatchObject({ urgent: true, tag: first!.tag });

  // The real service worker shows it, and a press leads to that chat.
  await deliver(page, "/m", first!);
  expect(await shown(page, "/m")).toEqual([first!.title]);
  await page.goto(first!.path);
  await expect(seen(page, "chat-urgent-label")).toContainText("Urgent from", NAV);
  // Read here, so nothing of it stays on the lock screen.
  await expect.poll(() => shown(page, "/m"), NAV).toEqual([]);

  // The app is on screen: nothing more is shown.
  await deliver(page, "/m", first!);
  expect(await shown(page, "/m")).toEqual([]);

  // One stands on the lock screen when Peter signs out: it goes with him.
  await page.goto("/legal/worker-privacy");
  await deliver(page, "/m", first!);
  expect(await shown(page, "/m")).toEqual([first!.title]);

  // Signing out: whatever still arrives for Peter shows nothing, nor for the next person.
  await page.goto("/m/me");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/m\/sign-in/, NAV);
  await expect.poll(() => kept(page), NAV).toEqual([]);
  expect(await shown(page, "/m")).toEqual([]);
  await acceptInvite(page, await invite(owner, "Tunde", "Bello"));
  await page.goto("/legal/worker-privacy");
  await deliver(page, "/m", first!);
  expect(await shown(page, "/m")).toEqual([]);
  // Peter is signed out, so the server sends him none at all.
  await write(manager, "Good night");
  await manager.waitForTimeout(6_000);
  expect(push.alerts).toHaveLength(2);
  await other.close();
  await push.stop();
});

test("a manager turns alerts on, chooses their hours and turns them off", async ({ page }) => {
  const owner = await company();
  const push = await startPushService();
  await push.use(page.context());
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await openChat(page, "/app/chat");
  expect(await scopes(page)).toEqual([]);
  await seen(page, "chat-alerts-link").click();
  await expect(page).toHaveURL(/settings\/account#phone-alerts/, NAV);
  await turnOn(page);
  await fits(page);
  // Its own service worker, which holds no page back: it never answers for one.
  expect(await scopes(page)).toEqual(["/app/"]);
  const script = await (await page.request.get("/alerts-sw.js")).text();
  expect(script).not.toMatch(/["'`]fetch["'`]|_next/);

  const panel = seen(page, "phone-alerts");
  await panel.getByTestId("alerts-names").uncheck();
  await panel.getByLabel("From").fill("08:30");
  await panel.getByLabel("To", { exact: true }).fill("18:00");
  await panel.getByRole("button", { name: "Sunday" }).click();
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel.getByText("Saved.")).toBeVisible(NAV);
  await page.reload();
  await expect(panel.getByLabel("From")).toHaveValue("08:30", NAV);
  await expect(panel.getByTestId("alerts-names")).not.toBeChecked();
  await expect(panel.getByRole("button", { name: "Sunday" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  await panel.getByRole("button", { name: "Turn off", exact: true }).click();
  await expect(seen(page, "alerts-turn-on")).toBeVisible(NAV);
  expect(await scopes(page)).toEqual([]);
  expect(await kept(page)).toEqual([]);
  await push.stop();
});

test("a manager is told once that their morning brief is ready, and reading it clears the alert (ML.2)", async ({
  page,
}) => {
  const owner = await company();
  const db = await pgClient();
  // Between 11:00 and 12:00 there now, so the brief is ready whenever the test runs.
  const ahead = 11 - new Date().getUTCHours();
  const zone = ahead === 0 ? "Etc/GMT" : `Etc/GMT${ahead > 0 ? "-" : "+"}${Math.abs(ahead)}`;
  // No chat: the brief is reason enough for alerts.
  await db.query(
    `update public.organisations set timezone = $2, brief_mode = 'managers', chat_mode = 'off'
     where id = $1`,
    [owner.orgId, zone],
  );
  await db.end();
  const push = await startPushService();
  await push.use(page.context());
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/settings/account");
  await expect(page.getByText("Know when your morning brief is ready").first()).toBeVisible(NAV);
  await turnOn(page);
  await fits(page);
  const run = async (secret = TEST_CRON_SECRET) =>
    (
      await page.request.get("/api/cron/brief-alerts", {
        headers: { authorization: `Bearer ${secret}` },
      })
    ).status();
  const save = () => seen(page, "phone-alerts").getByRole("button", { name: "Save" }).click();

  // Left out by their own tick, then taken back.
  await seen(page, "alerts-brief").uncheck();
  await save();
  await expect(seen(page, "phone-alerts").getByText("Saved.")).toBeVisible(NAV);
  expect(await run("wrong")).toBe(404);
  expect(await run()).toBe(200);
  expect(push.alerts).toEqual([]);
  await page.reload();
  await expect(seen(page, "alerts-brief")).not.toBeChecked(NAV);
  await seen(page, "alerts-brief").check();
  await save();
  await expect(seen(page, "phone-alerts").getByText("Saved.")).toBeVisible(NAV);

  expect(await run()).toBe(200);
  await expect.poll(() => push.alerts.length, SENT).toBe(1);
  expect(push.alerts[0]).toMatchObject({
    title: "Your morning brief is ready",
    tag: "morning_brief",
    path: "/app/brief",
  });
  expect(await run()).toBe(200);
  expect(push.alerts).toHaveLength(1);
  // Nothing shows on a device where the app is on screen.
  await page.goto("/legal/worker-privacy");
  await deliver(page, "/app/", push.alerts[0]!);
  expect(await shown(page, "/app/")).toEqual(["Your morning brief is ready"]);
  await page.goto("/app/brief");
  await expect(seen(page, "brief-headline")).toBeVisible(NAV);
  await expect(seen(page, "brief-alerts-link")).toBeVisible(NAV);
  await expect.poll(() => shown(page, "/app/"), NAV).toEqual([]);

  // With the brief off too there is nothing to tell them, and the device can still be turned off.
  const later = await pgClient();
  await later.query("update public.organisations set brief_mode = 'off' where id = $1", [
    owner.orgId,
  ]);
  await later.end();
  await page.goto("/app/settings/account");
  await expect(page.getByText("There is nothing to tell you about now").first()).toBeVisible(NAV);
  await seen(page, "phone-alerts").getByRole("button", { name: "Turn off", exact: true }).click();
  await expect(seen(page, "alerts-on")).toHaveCount(0, NAV);
  await expect(seen(page, "alerts-turn-on")).toHaveCount(0);
  await push.stop();
});

test("two people share one browser, a manager in the manager app and then a worker", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390", "The same at any size.");
  const owner = await company();
  const push = await startPushService();
  await push.use(page.context());
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/settings/account");
  await turnOn(page);
  await page.goto("/legal/worker-privacy");

  const colleague = await createAccount("alerts-two", "Bola Adeyemi");
  await addMembership(owner.orgId, colleague.userId, "ops_manager");
  const other = await browser.newContext({ baseURL });
  const second = await other.newPage();
  await signInViaUi(second, colleague.email, colleague.password);
  await expect(second).toHaveURL(/\/app/, NAV);
  await openChat(second, "/app/chat");
  await seen(second, "chat-new").click();
  await seen(second, "chat-person").first().click();
  await write(second, SECRET);
  await expect.poll(() => push.alerts.length, SENT).toBe(1);
  await deliver(page, "/app/", push.alerts[0]!);
  expect(await shown(page, "/app/")).toEqual(["Bola Adeyemi sent you a message"]);

  // The worker signs in over the manager, without anyone signing out.
  await acceptInvite(page, await invite(owner, "Peter", "Ade"));
  await expect.poll(() => scopes(page), NAV).toEqual(["/m"]);
  expect(await kept(page)).toEqual([]);
  expect(await shown(page, "/m")).toEqual([]);
  await other.close();
  await push.stop();
});

test("a device that can't, or was told not to, says what to do", async ({ browser, baseURL }) => {
  const owner = await company();
  const open = async (options: object, before: () => void) => {
    const context = await browser.newContext({ baseURL, ...options });
    await context.addInitScript(before);
    const page = await context.newPage();
    await signInViaUi(page, owner.email, owner.password);
    await expect(page).toHaveURL(/\/app/, NAV);
    await page.goto("/app/settings/account");
    return { context, page };
  };
  const iphone = await open(
    {
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
    },
    () => {
      delete (window as { PushManager?: unknown }).PushManager;
    },
  );
  await expect(seen(iphone.page, "alerts-home_screen")).toContainText("Add to Home Screen", NAV);
  const manifest = await iphone.page.locator('link[rel="manifest"]').getAttribute("href");
  expect(await (await iphone.page.request.get(manifest!)).json()).toMatchObject({
    start_url: "/app",
    display: "standalone",
  });
  await iphone.context.close();
  const blocked = await open({}, () => {
    Object.defineProperty(Notification, "permission", { get: () => "denied" });
  });
  await expect(seen(blocked.page, "alerts-blocked")).toContainText("Only you can allow", NAV);
  await blocked.context.close();
});
