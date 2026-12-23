/**
 * Slice 14.4a, photos, documents and voice notes in team chat (docs/PHASE_14.md), with two people in
 * two browsers and a made-up microphone: at 390px and 1440px. Against the production build.
 */
import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import { pgClient } from "../rls/helpers/supabase";
import { jpeg } from "../unit/fixtures/chat-files";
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
test.use({
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
});

const NAV = { timeout: 20_000 };
const seen = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });
const message = (page: Page, testId: string) =>
  seen(page, "chat-message")
    .filter({ has: page.getByTestId(testId) })
    .last();

async function expectFits(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function openChat(page: Page, path: string) {
  await page.goto(path);
  const notice = seen(page, "chat-notice");
  await expect(notice).toContainText("A voice note is a recording of your voice", NAV);
  await expect(async () => {
    await notice.getByRole("button", { name: "I have read this" }).click({ timeout: 2_000 });
    await expect(notice).toBeHidden({ timeout: 3_000 });
  }).toPass(NAV);
}

/** The file chooser's own click isn't needed: the input takes files as a person's choice would. */
async function attach(
  page: Page,
  input: string,
  file: { name: string; mimeType: string; buffer: Buffer },
) {
  await seen(page, "chat-attach").click();
  await seen(page, "chat-attach-menu").waitFor();
  await page.getByTestId(input).setInputFiles(file);
}

test("two managers send each other a photo, a document and a voice note", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const owner = await createOwner("chat-files", `Files Co ${uniqueSuffix()}`);
  const second = await createAccount("chat-files-second", "Bola Adeyemi");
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

  await openChat(page, "/app/chat");
  await seen(page, "chat-new").click();
  await seen(page, "chat-find-person").fill("bola");
  await seen(page, "chat-person").filter({ hasText: "Bola Adeyemi" }).click();
  await expect(page).toHaveURL(/\/app\/chat\?c=/, NAV);
  const address = new URL(page.url());

  // A photo, looked at before it goes, with words.
  await attach(page, "chat-photo-input", {
    name: "gate.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from(jpeg),
  });
  await expect(seen(page, "chat-chosen")).toContainText("Photo", NAV);
  await seen(page, "chat-box").fill("The gate this morning");
  await expectFits(page);
  await seen(page, "chat-send").click();
  await expect(message(page, "chat-photo")).toContainText("The gate this morning", NAV);

  await openChat(other, `${address.pathname}${address.search}`);
  const photo = message(other, "chat-photo");
  await expect(photo.getByTestId("chat-photo")).toHaveAttribute("data-loaded", "true", NAV);
  await photo.getByTestId("chat-photo").click();
  await expect(other.getByTestId("chat-photo-view").locator("img")).toHaveAttribute(
    "data-full",
    "true",
    NAV,
  );
  await other.getByRole("button", { name: "Close the photo" }).click();
  await expect(other.getByTestId("chat-photo-view")).toBeHidden();

  // A document: refused by its kind, then one that goes and is downloaded after the question.
  await attach(page, "chat-document-input", {
    name: "old.doc",
    mimeType: "application/msword",
    buffer: Buffer.from("x"),
  });
  await expect(seen(page, "chat-file-problem")).toContainText("save it as .docx");
  await attach(page, "chat-document-input", {
    name: "Site list, north.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Name,Site\nAda,Ikeja\n"),
  });
  await seen(page, "chat-send").click();
  await expect(message(page, "chat-document")).toContainText("Site list, north.csv", NAV);
  await expect(message(other, "chat-document")).toContainText("CSV file", NAV);
  await message(other, "chat-document").getByTestId("chat-document").click();
  await expect(other.getByTestId("chat-document-ask")).toContainText("aren't scanned for viruses");
  await expectFits(other);
  const [download] = await Promise.all([
    other.waitForEvent("download", NAV),
    other.getByTestId("chat-document-download").click(),
  ]);
  expect(download.suggestedFilename()).toBe("Site list, north.csv");
  expect(readFileSync((await download.path())!, "utf8")).toContain("Ada,Ikeja");
  await expect(other.getByTestId("chat-document-ask")).toBeHidden();

  // One whose bytes aren't what its name says: refused by the server, and said so.
  await attach(page, "chat-document-input", {
    name: "Rota.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("<script>1</script>"),
  });
  await seen(page, "chat-send").click();
  const refused = seen(page, "chat-outgoing").filter({ hasText: "Rota.pdf" });
  await expect(refused).toContainText("Not sent. That file isn't what its name says", NAV);
  await refused.getByRole("button", { name: "Delete" }).click();
  await expect(refused).toHaveCount(0);

  // A voice note: recorded, listened to, sent and played by the other person.
  await page.evaluate(() => {
    const media = navigator.mediaDevices;
    const ask = media.getUserMedia.bind(media);
    media.getUserMedia = async (what) => {
      const stream = await ask(what);
      (window as unknown as { heard: MediaStream }).heard = stream;
      return stream;
    };
  });
  // Marked urgent first (14.5): it stays so while it is recorded.
  await seen(page, "chat-urgent").click();
  await expectFits(page);
  await seen(page, "chat-voice-record").click();
  await expect(seen(page, "chat-urgent-on")).toBeVisible();
  await expect(seen(page, "chat-voice-time")).toHaveText("0:02", NAV);
  await expectFits(page);
  await seen(page, "chat-voice-stop").click();
  await expect(seen(page, "chat-voice-review")).toBeVisible(NAV);
  // The microphone is off the moment it stops.
  expect(
    await page.evaluate(() =>
      (window as unknown as { heard: MediaStream }).heard.getTracks().map((t) => t.readyState),
    ),
  ).toEqual(["ended"]);
  await seen(page, "chat-voice-review").getByTestId("chat-voice-play").click();
  await expect(seen(page, "chat-voice-review").getByTestId("chat-voice")).toHaveAttribute(
    "data-state",
    "playing",
    NAV,
  );
  await seen(page, "chat-voice-send").click();
  await expect(message(page, "chat-voice")).toBeVisible(NAV);
  await expect(seen(other, "chat-urgent-label")).toContainText("Urgent from", NAV);
  await expect(seen(page, "chat-urgent-on")).toBeHidden();
  const voice = message(other, "chat-voice").getByTestId("chat-voice");
  await expect(voice).toBeVisible(NAV);
  await voice.getByTestId("chat-voice-play").click();
  await expect(voice).toHaveAttribute("data-state", "playing", NAV);
  await expectFits(other);

  // Cancelled: nothing is left, and the box is back.
  await seen(page, "chat-voice-record").click();
  await seen(page, "chat-voice-cancel").click();
  await expect(seen(page, "chat-box")).toBeVisible();

  // Removed: it goes from the other person's screen, and its file opens for nobody.
  const mine = message(page, "chat-photo");
  await mine.getByTestId("chat-options").click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("deleted after 7 days")).toBeVisible();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(seen(other, "chat-message").filter({ hasText: "Message removed" })).toHaveCount(
    1,
    NAV,
  );
  await expect(other.getByTestId("chat-photo")).toHaveCount(0);

  const { rows } = await db.query<{ sent: number }>(
    "select count(*) filter (where sent_at is not null)::int as sent from private.chat_files where organisation_id = $1",
    [owner.orgId],
  );
  expect(rows[0]!.sent).toBe(3);
  await db.end();
  await context.close();
});

test("the microphone refused is explained, and messages still go", async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const owner = await createOwner("chat-mic", `Mic Co ${uniqueSuffix()}`);
  const second = await createAccount("chat-mic-second", "Bola Adeyemi");
  await addMembership(owner.orgId, second.userId, "ops_manager");
  const db = await pgClient();
  await db.query("update public.organisations set chat_mode = 'everyone' where id = $1", [
    owner.orgId,
  ]);
  await db.end();
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException("no", "NotAllowedError"));
  });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await openChat(page, "/app/chat");
  await seen(page, "chat-new").click();
  await seen(page, "chat-find-person").fill("bola");
  await seen(page, "chat-person").filter({ hasText: "Bola Adeyemi" }).click();
  await seen(page, "chat-voice-record").click();
  await expect(seen(page, "chat-voice-problem")).toContainText(
    "The microphone is off for this app",
  );
  await seen(page, "chat-box").fill("Written instead");
  await seen(page, "chat-send").click();
  await expect(seen(page, "chat-message").filter({ hasText: "Written instead" })).toBeVisible(NAV);
  await context.close();
});
