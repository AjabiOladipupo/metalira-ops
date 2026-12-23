/**
 * Slice 14.4b (docs/PHASE_14.md "What 14.4b built"), two managers in a group at 390px and 1440px: a
 * reply with its quote, by the menu and by a swipe, a name chosen from the list, and reactions.
 */
import { expect, test, type Page } from "@playwright/test";

import { pgClient } from "../rls/helpers/supabase";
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

const NAV = { timeout: 20_000 };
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

async function openChat(page: Page) {
  await page.goto("/app/chat");
  const notice = seen(page, "chat-notice");
  await expect(async () => {
    await notice.getByRole("button", { name: "I have read this" }).click({ timeout: 2_000 });
    await expect(seen(page, "chat-search")).toBeVisible({ timeout: 3_000 });
  }).toPass(NAV);
}

async function send(page: Page, text: string) {
  await seen(page, "chat-box").fill(text);
  await seen(page, "chat-send").click();
  await expect(message(page, text)).toBeVisible(NAV);
}

/** The message itself, not an answer that quotes it. */
const original = (page: Page, text: string) =>
  seen(page, "chat-message").filter({ hasText: text }).first();

/** A finger to the right on a message. */
async function swipe(page: Page, text: string) {
  const row = original(page, text);
  const box = (await row.boundingBox())!;
  const at = (x: number) => [{ identifier: 1, clientX: box.x + x, clientY: box.y + 10 }];
  await row.dispatchEvent("touchstart", { touches: at(30) });
  for (const x of [50, 70, 95, 100]) await row.dispatchEvent("touchmove", { touches: at(x) });
  await row.dispatchEvent("touchend", { touches: [] });
}

test("two managers answer, name and react to each other", async ({ page, browser, baseURL }) => {
  test.setTimeout(240_000);
  const owner = await createOwner("chat-replies", `Replies Co ${uniqueSuffix()}`);
  const second = await createAccount("chat-replies-second", "Bola Adeyemi");
  await addMembership(owner.orgId, second.userId, "ops_manager");
  const db = await pgClient();
  await db.query("update public.organisations set chat_mode = 'everyone' where id = $1", [
    owner.orgId,
  ]);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  const context = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  const other = await context.newPage();
  await signInViaUi(other, second.email, second.password);
  await expect(other).toHaveURL(/\/app/, NAV);

  await openChat(page);
  await seen(page, "chat-new").click();
  await page.getByRole("button", { name: "New group" }).filter({ visible: true }).click();
  await page.getByLabel("Group name").filter({ visible: true }).fill("Night team leads");
  await seen(page, "chat-person").filter({ hasText: "Bola Adeyemi" }).click();
  await page.getByRole("button", { name: "Make group" }).filter({ visible: true }).click();
  await expect(seen(page, "chat-detail")).toHaveText("2 people", NAV);
  await send(page, "The north gate is open");
  await openChat(other);
  await seen(other, "chat-row").filter({ hasText: "Night team leads" }).click();
  await expect(message(other, "north gate")).toBeVisible(NAV);

  // Answered from the menu; the quote is above the box, then above the answer, for both.
  await message(other, "north gate").getByTestId("chat-options").click();
  await expect(seen(other, "chat-options-menu")).toBeVisible();
  await expect(other.getByRole("button", { name: "Remove", exact: true })).toHaveCount(0);
  await expectFits(other);
  await seen(other, "chat-reply").click();
  await expect(seen(other, "chat-replying")).toContainText("The north gate is open");
  await expect(seen(other, "chat-box")).toBeFocused();
  await seen(other, "chat-box").fill("Closing it now");
  await seen(other, "chat-send").click();
  await expect(seen(other, "chat-replying")).toHaveCount(0);
  const answer = message(page, "Closing it now");
  await expect(answer.getByTestId("chat-quote")).toContainText("The north gate is open", LIVE);
  await expect(answer.getByTestId("chat-quote")).toContainText("You");

  // The original is changed: the quote says the new words.
  await original(page, "north gate").getByTestId("chat-options").click();
  await page.getByRole("button", { name: "Edit", exact: true }).filter({ visible: true }).click();
  await seen(page, "chat-box").fill("The south gate is open");
  await seen(page, "chat-send").click();
  await expect(message(other, "Closing it now").getByTestId("chat-quote")).toContainText(
    "The south gate is open",
    LIVE,
  );

  // A swipe begins an answer too, and the X takes it back.
  await swipe(other, "The south gate is open");
  await expect(seen(other, "chat-replying")).toBeVisible();
  await other.getByRole("button", { name: "Don't answer this message" }).click();
  await expect(seen(other, "chat-replying")).toHaveCount(0);

  // A name from the list, by keyboard alone.
  await seen(page, "chat-box").pressSequentially("Ask @bo");
  await expect(seen(page, "chat-names").getByRole("option")).toHaveCount(1);
  await expectFits(page);
  await page.keyboard.press("Enter");
  await expect(seen(page, "chat-box")).toHaveValue("Ask @Bola Adeyemi ");
  await expect(seen(page, "chat-names")).toHaveCount(0);
  await page.keyboard.type("about it");
  await seen(page, "chat-send").click();
  await expect(message(other, "about it").getByTestId("chat-name")).toHaveText(
    "@Bola Adeyemi",
    LIVE,
  );
  // Everyone, with what it does said first.
  await seen(page, "chat-box").pressSequentially("@every");
  await seen(page, "chat-names")
    .getByRole("option", { name: /everyone/ })
    .click();
  await expect(seen(page, "chat-everyone-on")).toBeVisible();
  await page.keyboard.type("meet at 5");
  await seen(page, "chat-send").click();
  await expect(message(other, "meet at 5").getByTestId("chat-name")).toHaveText("@everyone", LIVE);

  // A reaction: at once here, soon there, with who; then changed.
  await message(other, "meet at 5").getByTestId("chat-options").click();
  await seen(other, "chat-react-ok").click();
  await expect(message(other, "meet at 5").getByTestId("chat-reactions")).toContainText("1");
  const chips = message(page, "meet at 5").getByTestId("chat-reactions");
  await expect(chips).toContainText("1", LIVE);
  await chips.click();
  await expect(seen(page, "chat-who-reacted")).toContainText("OK: Bola Adeyemi");
  await expectFits(page);
  await message(other, "meet at 5").getByTestId("chat-options").click();
  await expect(seen(other, "chat-react-ok")).toHaveAttribute("aria-pressed", "true");
  await seen(other, "chat-react-ok").click();
  await expect(message(other, "meet at 5").getByTestId("chat-reactions")).toHaveCount(0);

  // An answer to a message far above: pressed, its quote leads there, reading older ones back.
  await db.query(
    `insert into public.chat_messages
       (organisation_id, conversation_id, seq, sender_user_id, client_key, body, created_at, reply_to_seq)
     select c.organisation_id, c.id, c.last_seq + n, $2, gen_random_uuid(),
       case n when 140 then 'Is it shut?' else 'Round ' || n end, now(), case n when 140 then 1 end
     from public.chat_conversations c, generate_series(1, 140) n where c.organisation_id = $1`,
    [owner.orgId, second.userId],
  );
  await db.query(
    "update public.chat_conversations set last_seq = last_seq + 140 where organisation_id = $1",
    [owner.orgId],
  );
  await db.end();
  await page.reload();
  await expect(message(page, "Is it shut?")).toBeVisible(NAV);
  // Not read yet: only its answers are here, and the first of those is the one with the quote.
  await expect(page.locator('[data-seq="1"]')).toHaveCount(0);
  const first = page.locator('[data-seq="1"]').filter({ visible: true });
  await message(page, "Is it shut?").getByTestId("chat-quote").click();
  await expect(first).toBeInViewport(NAV);
  await expect(first).toBeFocused();
  await expect(first).not.toHaveAttribute("data-marked", "true", NAV);
  await expect(first).toBeInViewport();
  await context.close();
});
