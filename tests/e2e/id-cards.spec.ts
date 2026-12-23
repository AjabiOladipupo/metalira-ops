/**
 * Digital ID cards (docs/ID_CARDS.md) at 390px and 1440px, with drawn faces only:
 * - An owner turns cards on. A worker reads the notice and adds a picture, HR looks at it and makes
 *   the card, and it shows on the phone, with no network too.
 * - A stranger scans it: valid with the picture; once it is stopped, one answer that names nobody.
 * - Somebody who doesn't use the app: the owner records giving the notice and takes the picture.
 */
import { readFile } from "node:fs/promises";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { drawnFace } from "../helpers/images";
import { pathSquares, readQr } from "../helpers/qr";
import { adminClient, anonClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 20_000 };
const PIN = "482913";
const face = (colour: [number, number, number]) => ({
  name: "face.png",
  mimeType: "image/png",
  buffer: Buffer.from(drawnFace(320, colour)),
});

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

const shown = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true });

async function addWorker(orgId: string, first: string, last: string, staffId: string) {
  const made = await adminClient()
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: staffId,
      first_name: first,
      last_name: last,
      job_title: "Security guard",
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(made.error).toBeNull();
  return made.data!.id;
}

/** What a phone's camera reads from the code on this card: the path it opens. */
async function scan(card: Locator): Promise<string> {
  const code = card.getByTestId("id-card-code").filter({ visible: true });
  await expect(code).toBeVisible(NAV);
  const size = Number((await code.getAttribute("viewBox"))!.split(" ")[2]) - 2;
  const path = (await code.locator("path").getAttribute("d"))!;
  return new URL(readQr(pathSquares(path, size), size)).pathname;
}

test("a worker's card is made from their picture, shown on the phone and checked by a stranger", async ({
  browser,
  page,
  baseURL,
}, testInfo) => {
  test.setTimeout(240_000);
  const company = `Card Guarding ${uniqueSuffix()}`;
  const owner = await createOwner(`idcard-${testInfo.project.name}`, company);
  const yusuf = await addWorker(owner.orgId, "Yusuf", "Bello", "EMP-0001");
  const asOwner = anonClient();
  await asOwner.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const invite = await asOwner.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [yusuf],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/settings/id-cards");
  await page.getByRole("button", { name: "Turn ID cards on" }).click();
  await expect(page.getByRole("button", { name: "Turn ID cards off" })).toBeVisible(NAV);
  await expectNoHorizontalScroll(page);

  // The worker reads the notice, then adds their picture.
  const phone = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  const w = await phone.newPage();
  await w.goto(`/m/invite/${invite.data![0]!.token}`);
  await w.getByLabel("New PIN").fill(PIN);
  await w.getByLabel("Type the PIN again").fill(PIN);
  await w.getByRole("checkbox", { name: /I have read this/ }).check();
  await w.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(w).toHaveURL(/\/m$/, NAV);
  await w.goto("/m/me");
  await w.getByRole("link", { name: /My ID card/ }).click();
  await expect(w).toHaveURL(/\/m\/me\/id-card$/, NAV);
  await expect(shown(w, "id-card-notice")).toContainText("HR can take a picture of you", NAV);
  await expectNoHorizontalScroll(w);
  await shown(w, "id-card-notice").getByRole("button").click();
  await expect(shown(w, "id-card-notice")).toHaveCount(0, NAV);
  await w.goto("/m/me");
  const editor = shown(w, "profile-photo");
  await expect(editor).toHaveAttribute("data-ready", "true", NAV);
  await editor.getByRole("button", { name: "Add a picture" }).click();
  await editor.getByRole("button", { name: "I have read this" }).click();
  await editor.getByLabel("Choose a picture").setInputFiles(face([40, 140, 100]));
  await expect(editor.getByTestId("photo-crop")).toBeVisible(NAV);
  await editor.getByRole("button", { name: "Save picture" }).click();
  await expect(editor.locator("img[data-photo]")).toBeVisible(NAV);

  // The owner looks at the picture, ticks it and makes the card.
  await page.goto("/app/people/id-cards");
  const many = shown(page, "make-id-cards");
  await expect(many.getByRole("img", { name: "Yusuf Bello's picture" })).toBeVisible(NAV);
  await expect(many.getByRole("button", { name: "Make cards" })).toBeDisabled();
  await many.getByRole("checkbox", { name: /Yusuf Bello/ }).check();
  await expectNoHorizontalScroll(page);
  await many.getByRole("button", { name: "Make 1 card" }).click();
  await expect(many.getByRole("status")).toContainText("1 card made", NAV);
  await page.goto(`/app/people/${yusuf}?tab=documents`);
  await expect(shown(page, "id-card-preview").getByTestId("id-card-front")).toContainText(
    "Yusuf Bello",
    NAV,
  );
  await expectNoHorizontalScroll(page);

  // It is on the phone, both sides, and opens with no network.
  await w.goto("/m/me/id-card");
  const mine = shown(w, "my-id-card");
  await expect(mine).toHaveAttribute("data-ready", "true", NAV);
  await expect(shown(w, "my-id-card-state")).toHaveText("Active");
  await expect(mine.getByTestId("id-card-front")).toContainText("EMP-0001");
  await mine.getByRole("button", { name: "Turn over" }).click();
  await expect(mine.getByTestId("id-card-back")).toContainText(company);
  await mine.getByRole("button", { name: "Bigger code" }).click();
  const path = await scan(mine);
  expect(path).toMatch(/^\/id\/[a-z2-7]{26}$/);
  await expectNoHorizontalScroll(w);
  await phone.setOffline(true);
  await expect(shown(w, "my-id-card-state")).toContainText("Last checked");
  await phone.setOffline(false);

  // A stranger scans it.
  const stranger = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  const s = await stranger.newPage();
  const response = await s.goto(path);
  expect(response!.headers()["referrer-policy"]).toBe("no-referrer");
  expect(response!.headers()["cache-control"]).toContain("no-store");
  expect(response!.headers()["x-robots-tag"]).toContain("noindex");
  await expect(s.getByText("Valid today")).toBeVisible(NAV);
  await expect(s.getByRole("heading", { name: "Yusuf Bello" })).toBeVisible();
  await expect(s.getByText("EMP-0001")).toBeVisible();
  const picture = s.getByRole("img", { name: "Yusuf Bello's picture" });
  expect(await picture.getAttribute("src")).toMatch(/^data:image\//);
  await expectNoHorizontalScroll(s);

  // Lost: the owner stops it, and the same code names nobody.
  await page.reload();
  const stop = shown(page, "stop-id-card");
  await stop.locator("summary").click();
  await stop.getByLabel("It's lost or stolen").check();
  await stop.getByLabel("Why?").fill("Left on a bus");
  await stop.getByRole("button", { name: "Stop this card" }).click();
  await expect(shown(page, "id-card-preview")).toHaveCount(0, NAV);
  await s.reload();
  await expect(s.getByText("Not a valid card")).toBeVisible(NAV);
  const ended = await s.locator("body").innerText();
  await s.goto(`/id/${"a".repeat(26)}`);
  await expect(s.getByText("Not a valid card")).toBeVisible(NAV);
  expect(await s.locator("body").innerText()).toBe(ended);
  for (const word of ["Yusuf", "EMP-0001", company, "lost", "bus"]) {
    expect(ended).not.toContain(word);
  }
  await w.reload();
  await expect(shown(w, "id-card-stopped")).toBeVisible(NAV);
  await expect(shown(w, "my-id-card")).toHaveCount(0);
  await stranger.close();
  await phone.close();
});

test("somebody who doesn't use the app gets a card with a picture taken for it", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const owner = await createOwner(
    `idcard-offline-${testInfo.project.name}`,
    `Card Cleaning ${uniqueSuffix()}`,
  );
  const aisha = await addWorker(owner.orgId, "Aisha", "Danjuma", "EMP-0002");
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/settings/id-cards");
  await page.getByRole("button", { name: "Turn ID cards on" }).click();
  await expect(page.getByRole("button", { name: "Turn ID cards off" })).toBeVisible(NAV);

  await page.goto("/app/people/id-cards/notice");
  await expect(page.getByRole("main")).toContainText("HR can take a picture of you", NAV);
  await expectNoHorizontalScroll(page);

  await page.goto(`/app/people/${aisha}?tab=documents`);
  const give = shown(page, "give-id-card-notice");
  await give.getByRole("checkbox").check();
  await give.getByRole("button", { name: "Record that I gave it" }).click();
  const make = shown(page, "make-id-card");
  await expect(make).toBeVisible(NAV);
  await make.getByLabel("Choose a picture").setInputFiles(face([196, 92, 60]));
  await expect(make.getByTestId("photo-crop")).toBeVisible(NAV);
  await make.getByRole("checkbox", { name: /This is Aisha/ }).check();
  await expectNoHorizontalScroll(page);
  await make.getByRole("button", { name: "Make the card" }).click();
  await expect(shown(page, "id-card-preview")).toBeVisible(NAV);

  // Renewed, with the old one kept while the new one is handed over.
  const renew = shown(page, "new-id-card");
  await renew.locator("summary").first().click();
  await renew.getByRole("checkbox", { name: /Keep the old card working/ }).check();
  await renew.getByRole("checkbox", { name: /This is Aisha/ }).check();
  await renew.getByRole("button", { name: "Make the new card" }).click();
  await expect(page.getByText("Card history (2)")).toBeVisible(NAV);
  await page.getByText("Card history (2)").click();
  await expect(shown(page, "id-card-history")).toContainText("First card", NAV);
  await expectNoHorizontalScroll(page);

  // Slice ID.2: printed alone, and with everybody else, who has no card yet.
  await addWorker(owner.orgId, "Emeka", "Obi", "EMP-0003");
  const one = shown(page, "print-id-card");
  await one.locator("summary").click();
  await expect(one.getByTestId("print-keep-safe")).toContainText("only to your printer");
  const alone = page.waitForEvent("download");
  await one.getByRole("button", { name: "Download PDF" }).click();
  expect((await readFile(await (await alone).path())).subarray(0, 5).toString()).toBe("%PDF-");
  await page.reload();
  await page.getByText("Card history (2)").click();
  await expect(shown(page, "id-card-history")).toContainText("Downloaded to print, last on", NAV);

  await page.goto("/app/people/id-cards");
  await page.getByRole("link", { name: "Print cards" }).click();
  const print = shown(page, "print-id-cards");
  await expect(print.getByTestId("print-count")).toHaveText("1 card in 1 file", NAV);
  await expect(print.getByTestId("print-missing")).toContainText("1 hasn't read the notice");
  await print.getByLabel("People I tick").check();
  await expect(print.getByTestId("print-count")).toHaveText("No cards to print yet");
  await print.getByLabel("Find by name or staff ID").fill("aisha");
  await print.getByRole("checkbox", { name: /Aisha Danjuma/ }).check();
  await print.getByLabel(/A4 sheets/).check();
  await expectNoHorizontalScroll(page);
  const sheet = page.waitForEvent("download");
  await print.getByRole("button", { name: "Download PDF" }).click();
  expect((await sheet).suggestedFilename()).toBe("id-cards.pdf");
  await expect(print.getByRole("status")).toContainText("Downloaded", NAV);
});
