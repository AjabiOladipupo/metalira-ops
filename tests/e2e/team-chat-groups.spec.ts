/**
 * Slice 14.3, the groups the app makes (docs/PHASE_14.md "14.3 design"), at 390px and 1440px: an owner
 * turns a kind on, people find the group in their chats, someone who moves loses it, only managers
 * and supervisors write when the owner says so, and one person mutes it for themselves.
 */
import { randomUUID } from "node:crypto";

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
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const PIN = "482916";
const NAV = { timeout: 20_000 };
const seen = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });

async function openChat(page: Page, path: string) {
  await page.goto(path);
  const notice = seen(page, "chat-notice");
  await expect(async () => {
    await notice.getByRole("button", { name: "I have read this" }).click({ timeout: 2_000 });
    await expect(seen(page, "chat-search")).toBeVisible({ timeout: 3_000 });
  }).toPass(NAV);
}

test("groups that fill themselves", async ({ page, browser, baseURL }) => {
  test.setTimeout(240_000);
  const owner = await createOwner("chat-groups", `Groups Co ${uniqueSuffix()}`);
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const manager = await createAccount("chat-groups-line", "Tunde Bello");
  await addMembership(owner.orgId, manager.userId, "line_manager");
  const db = await pgClient();
  const one = async (sql: string, params: unknown[]) =>
    (await db.query<{ id: string }>(sql, params)).rows[0]!.id;
  await db.query("update public.organisations set chat_mode = 'everyone' where id = $1", [
    owner.orgId,
  ]);
  const boss = await one(
    "select id::text from public.memberships where organisation_id = $1 and user_id = $2",
    [owner.orgId, manager.userId],
  );
  const site = (name: string) =>
    one(
      "insert into public.sites (organisation_id, name, kind) values ($1, $2, 'office') returning id::text",
      [owner.orgId, name],
    );
  const plant = await site("Ikeja plant");
  const depot = await site("Apapa depot");
  const worker = async (first: string) => {
    const added = await adminClient()
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        employment_type: "permanent",
        start_date: "2024-03-03",
        staff_id: `CG-${uniqueSuffix().slice(0, 4)}`,
        first_name: first,
        last_name: "Ade",
        job_title: "Cleaner",
        line_manager_membership_id: boss,
      })
      .select("id")
      .single();
    expect(added.error).toBeNull();
    await db.query(
      `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
       values ($1, $2, $3, private.org_today($1) - 30)`,
      [owner.orgId, added.data!.id, plant],
    );
    return added.data!.id;
  };
  const peter = await worker("Peter");
  const invite = await client.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [peter],
    p_sent_via: "print",
  });
  const phoneContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const phone = await phoneContext.newPage();
  await phone.goto(`/m/invite/${invite.data![0]!.token}`);
  await phone.getByLabel("New PIN").fill(PIN);
  await phone.getByLabel("Type the PIN again").fill(PIN);
  await phone.getByRole("checkbox", { name: /I have read this/ }).check();
  await phone.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(phone).toHaveURL(/\/m$/, NAV);

  // The owner sees what each kind would hold, and turns one on.
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/settings/company");
  const places = seen(page, "chat-groups-site");
  await expect(places).toContainText("1 group, 2 people. The biggest has 2.", NAV);
  await expect(seen(page, "chat-groups-team")).toContainText("No groups today");
  await places.scrollIntoViewIfNeeded();
  const choose = (value: string) => places.getByRole("combobox").selectOption(value);
  await expect(async () => {
    await choose("everyone");
    await seen(page, "chat-groups-save").click({ timeout: 2_000 });
    await expect(seen(page, "chat-groups-saved")).toContainText("Saved", { timeout: 5_000 });
  }).toPass(NAV);
  await page.reload();
  await expect(places.getByRole("combobox")).toHaveValue("everyone", NAV);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);

  // Their manager finds it, and writes.
  const second = await browser.newContext({ baseURL });
  const desk = await second.newPage();
  await signInViaUi(desk, manager.email, manager.password);
  await expect(desk).toHaveURL(/\/app/, NAV);
  await openChat(desk, "/app/chat");
  await seen(desk, "chat-row").filter({ hasText: "Ikeja plant" }).click();
  const words = `Gate opens at 6 ${randomUUID().slice(0, 8)}`;
  await seen(desk, "chat-box").fill(words);
  await seen(desk, "chat-send").click();
  await expect(seen(desk, "chat-message").filter({ hasText: words })).toHaveCount(1, NAV);
  await seen(desk, "chat-open-people").click();
  await expect(seen(desk, "chat-group-who")).toContainText("Everyone who works there today", NAV);
  await expect(seen(desk, "chat-member")).toHaveCount(2);
  await expect(desk.getByRole("button", { name: "Leave group" })).toHaveCount(0);
  await expect(desk.getByRole("button", { name: "Add people" })).toHaveCount(0);

  // The worker reads it, then mutes it: its messages stop counting on Home.
  await phone.goto("/m");
  await expect(seen(phone, "chat-home-row").getByTestId("chat-unread")).toContainText("1", NAV);
  await openChat(phone, "/m/chat");
  await seen(phone, "chat-row").filter({ hasText: "Ikeja plant" }).click();
  await expect(seen(phone, "chat-message").filter({ hasText: words })).toHaveCount(1, NAV);
  await seen(phone, "chat-open-people").click();
  await expect(seen(phone, "chat-members")).not.toContainText("Cleaner", NAV);
  await seen(phone, "chat-mute").click();
  await expect(seen(phone, "chat-mute")).toHaveText("Unmute this group", NAV);
  await phone.goto("/m");
  await seen(desk, "chat-back").click();
  await seen(desk, "chat-box").fill("Bring gloves");
  await seen(desk, "chat-send").click();
  await expect(seen(desk, "chat-message").filter({ hasText: "Bring gloves" })).toHaveCount(1, NAV);
  await phone.goto("/m");
  await expect(seen(phone, "chat-home-row")).toBeVisible(NAV);
  await expect(seen(phone, "chat-home-row").getByTestId("chat-unread")).toHaveCount(0);

  // Only managers and supervisors write.
  await choose("leaders");
  await seen(page, "chat-groups-save").click();
  await expect(seen(page, "chat-groups-saved")).toContainText("Saved", NAV);
  await phone.goto("/m/chat");
  await seen(phone, "chat-row").filter({ hasText: "Ikeja plant" }).click();
  await expect(seen(phone, "chat-closed")).toHaveText(
    "Only managers and supervisors write in this group.",
    NAV,
  );
  await expect(seen(desk, "chat-box")).toBeVisible();

  // Moved to another place with the group still open: it goes at the next look.
  await db.query(
    "update public.worker_assignments set effective_to = private.org_today($2) - 1 where worker_id = $1",
    [peter, owner.orgId],
  );
  await db.query(
    `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
     values ($1, $2, $3, private.org_today($1))`,
    [owner.orgId, peter, depot],
  );
  await phone.goto("/m/chat");
  await expect(seen(phone, "chat-search")).toBeVisible(NAV);
  await expect(seen(phone, "chat-row").filter({ hasText: "Ikeja plant" })).toHaveCount(0, NAV);
  await expect(phone.getByText(words)).toHaveCount(0);

  // Turning the kind off says what it does first.
  await choose("off");
  await seen(page, "chat-groups-save").click();
  await expect(seen(page, "chat-groups-warning")).toContainText("Places of work", NAV);
  await page.getByRole("button", { name: "Close them" }).filter({ visible: true }).click();
  await expect(seen(page, "chat-groups-saved")).toContainText("Saved", NAV);
  await expect(async () => {
    await desk.goto("/app/chat");
    await expect(seen(desk, "chat-row")).toHaveCount(0, { timeout: 3_000 });
  }).toPass(NAV);
  await db.end();
  await second.close();
  await phoneContext.close();
});
