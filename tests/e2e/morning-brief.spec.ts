/**
 * Slice ML.1, Lira's morning brief (docs/PHASE_14.md "What ML.1 built"), at 390px and 1440px: an
 * owner turns it on, a manager and someone on the phone app find it on Home, read it, dismiss it and
 * stop it, and its line is on top of the chat list. The company's clock is put to its own midday and
 * every day is a working day, so the test says the same whenever it runs.
 */
import { expect, test, type Browser, type Page } from "@playwright/test";

import { adminClient, anonClient, pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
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

async function expectFits(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** A zone where it is between 11:00 and 12:00 now (POSIX names have the sign turned round). */
function middayZone(): string {
  const ahead = 11 - new Date().getUTCHours();
  return ahead === 0 ? "Etc/GMT" : `Etc/GMT${ahead > 0 ? "-" : "+"}${Math.abs(ahead)}`;
}

async function sql(text: string, params: unknown[]) {
  const db = await pgClient();
  try {
    await db.query(text, params);
  } finally {
    await db.end();
  }
}

async function company(mode: "off" | "everyone"): Promise<TestOwner> {
  const owner = await createOwner("brief-owner", `Brief Co ${uniqueSuffix()}`);
  await sql(
    `update public.organisations
     set timezone = $2, default_work_days = '{1,2,3,4,5,6,7}', brief_mode = $3, chat_mode = 'everyone'
     where id = $1`,
    [owner.orgId, middayZone(), mode],
  );
  return owner;
}

/** Someone on the phone app, signed in, in their own browser at 390px. */
async function phoneOf(browser: Browser, baseURL: string | undefined, owner: TestOwner) {
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const worker = await adminClient()
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      employment_type: "permanent",
      start_date: "2024-03-03",
      staff_id: `MB-${uniqueSuffix().slice(0, 4)}`,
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
  return { context, phone, workerId: worker.data!.id };
}

/** A press that may come before the page is ready for it. */
async function pressUntil(press: () => Promise<void>, done: () => Promise<void>) {
  await expect(async () => {
    await press();
    await done();
  }).toPass(NAV);
}

test("an owner turns it on; the brief is on Home until it is read, and each person can stop theirs", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await company("off");
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const invite = await client.rpc("create_membership_invite", {
    p_organisation_id: owner.orgId,
    p_email: `brief-${uniqueSuffix()}@example.com`,
    p_role: "hr",
  });
  expect(invite.error).toBeNull();
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app");
  await expect(seen(page, "needs-you-today")).toBeVisible(NAV);
  await expect(seen(page, "brief-card")).toHaveCount(0);
  await page.goto("/app/brief");
  await expect(seen(page, "brief-none")).toContainText("The morning brief is off.", NAV);

  await page.goto("/app/settings/company");
  await expect(seen(page, "brief-mode-off")).toHaveAttribute("aria-checked", "true", NAV);
  await pressUntil(
    () => seen(page, "brief-mode-managers").click({ timeout: 2_000 }),
    () =>
      expect(seen(page, "brief-saved")).toHaveText("The morning brief is on for managers.", {
        timeout: 5_000,
      }),
  );
  await seen(page, "brief-time").selectOption("06:30");
  await expect(seen(page, "brief-saved")).toContainText("Ready at 06:30", NAV);
  await expectFits(page);

  await page.goto("/app");
  const card = seen(page, "brief-card");
  await expect(card).toContainText("Good morning", NAV);
  await expect(card).toContainText("Your brief for today is ready.");
  await expectFits(page);
  await card.getByRole("link", { name: "Read it" }).click();
  await expect(page).toHaveURL(/\/app\/brief$/, NAV);
  await expect(seen(page, "brief-headline")).toHaveText("1 thing needs you today.", NAV);
  await expect(seen(page, "brief-need_manager_invites")).toContainText(
    "1 manager invited hasn't joined yet.",
  );
  await expect(seen(page, "brief")).toContainText("No AI writes it");
  // Nobody can write to Lira here.
  await expect(seen(page, "brief").getByRole("textbox")).toHaveCount(0);
  await expectFits(page);

  // Read once, it doesn't come back.
  await expect(async () => {
    await page.goto("/app");
    await expect(seen(page, "needs-you-today")).toBeVisible({ timeout: 5_000 });
    await expect(seen(page, "brief-card")).toHaveCount(0, { timeout: 1_000 });
  }).toPass(NAV);

  await page.goto("/app/brief");
  await pressUntil(
    () => seen(page, "brief-switch").click({ timeout: 2_000 }),
    () =>
      expect(seen(page, "brief-none")).toContainText("You stopped your morning brief", {
        timeout: 5_000,
      }),
  );
  await expect(seen(page, "brief-switch")).toHaveText("Start my morning brief");
  await page.goto("/app/settings/account");
  await expect(
    page.getByTestId("sign-in-way-morning-brief").filter({ visible: true }),
  ).toContainText("Stopped.", NAV);
});

test("someone on the phone app reads their shift, dismisses the card, and finds Lira above the chats", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const owner = await company("everyone");
  const { context, phone, workerId } = await phoneOf(browser, baseURL, owner);
  try {
    // Two unread notices, and nothing else waiting.
    await sql(
      `insert into public.inbox_items (organisation_id, worker_id, kind, title, body)
       select $1, $2, 'roster_published', 'Your shifts', 'Your rota is out.' from generate_series(1, 2)`,
      [owner.orgId, workerId],
    );
    await phone.goto("/m");
    const card = seen(phone, "brief-card");
    await expect(card).toContainText("Good morning, Peter.", NAV);
    await expectFits(phone);
    await pressUntil(
      async () => {
        if (await card.isVisible()) await seen(phone, "brief-dismiss").click({ timeout: 2_000 });
      },
      () => expect(card).toHaveCount(0, { timeout: 3_000 }),
    );
    await expect(async () => {
      await phone.reload();
      await expect(phone.getByTestId("chat-home-row").filter({ visible: true })).toBeVisible({
        timeout: 5_000,
      });
      await expect(card).toHaveCount(0, { timeout: 1_000 });
    }).toPass(NAV);

    // Still there to read, on top of the chats.
    await phone.goto("/m/chat");
    const notice = seen(phone, "chat-notice");
    await pressUntil(
      async () => {
        if (await notice.isVisible()) {
          await notice.getByRole("button", { name: "I have read this" }).click({ timeout: 2_000 });
        }
      },
      () => expect(seen(phone, "chat-search")).toBeVisible({ timeout: 3_000 }),
    );
    const row = seen(phone, "brief-row");
    await expect(row).toContainText("Lira's morning brief", NAV);
    await expectFits(phone);
    await row.click();
    await expect(phone).toHaveURL(/\/m\/brief$/, NAV);
    await expect(seen(phone, "brief-unread")).toContainText("2 unread notices.", NAV);
    await expect(seen(phone, "brief-unchecked")).toHaveCount(0);
    await expectFits(phone);
    await expect(seen(phone, "brief")).toContainText("shows in your company's activity log");
    await pressUntil(
      () => seen(phone, "brief-switch").click({ timeout: 2_000 }),
      () =>
        expect(seen(phone, "brief-none")).toContainText("You stopped your morning brief", {
          timeout: 5_000,
        }),
    );
  } finally {
    await context.close();
  }
});
