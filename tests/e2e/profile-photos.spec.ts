/**
 * Profile pictures (docs/PROFILE_PICTURES.md) at 390px and 1440px, with drawn faces only:
 * - An owner reads the notice once, adds a picture of their own, sees it in the top bar, changes
 *   it (the notice doesn't come back) and removes it.
 * - A worker does the same in the worker app; the owner sees it in People and on their page and
 *   takes it down with a reason, which the worker reads.
 * - A file that isn't a picture is refused in plain words.
 */
import { expect, test, type Page } from "@playwright/test";

import { drawnFace } from "../helpers/images";
import { adminClient, anonClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 15_000 };
const PIN = "482913";
const face = (name: string, colour: [number, number, number]) => ({
  name,
  mimeType: "image/png",
  buffer: Buffer.from(drawnFace(320, colour)),
});

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** The editor, once its buttons work. */
async function editor(page: Page) {
  const box = page.getByTestId("profile-photo").filter({ visible: true });
  await expect(box).toHaveAttribute("data-ready", "true", NAV);
  return box;
}

/** The picture's own pixels have arrived, through its short-lived link. */
async function expectPicture(page: Page, within: ReturnType<Page["locator"]>) {
  const picture = within.locator("img[data-photo]").filter({ visible: true }).first();
  await expect(picture).toBeVisible(NAV);
  await expect
    .poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth), NAV)
    .toBe(256);
  return (await picture.getAttribute("src"))!.split("?")[0]!;
}

async function choose(page: Page, file: ReturnType<typeof face>) {
  const box = await editor(page);
  await box.getByLabel("Choose a picture").setInputFiles(file);
  await expect(box.getByTestId("photo-crop")).toBeVisible(NAV);
  // Zoomed and moved with the keyboard, as well as by dragging.
  await box.getByLabel("Zoom").fill("1.5");
  await box.getByTestId("photo-crop").press("ArrowLeft");
  await expectNoHorizontalScroll(page);
  await box.getByRole("button", { name: "Save picture" }).click();
  await expect(box.getByRole("status")).toBeVisible(NAV);
}

async function addFirst(page: Page, file: ReturnType<typeof face>) {
  const box = await editor(page);
  await box.getByRole("button", { name: "Add a picture" }).click();
  await expect(box.getByTestId("photo-notice")).toContainText("You don't have to add one");
  await expectNoHorizontalScroll(page);
  await box.getByRole("button", { name: "I have read this" }).click();
  await expect(box.getByTestId("photo-notice")).toHaveCount(0, NAV);
  await choose(page, file);
}

async function changeThenRemove(page: Page) {
  const box = await editor(page);
  const before = await expectPicture(page, box);
  await box.getByRole("button", { name: "Change picture" }).click();
  await expect(box.getByTestId("photo-notice")).toHaveCount(0);
  await choose(page, face("second.png", [196, 92, 60]));
  await expect
    .poll(
      async () => (await box.locator("img[data-photo]").getAttribute("src"))?.split("?")[0],
      NAV,
    )
    .not.toBe(before);
  await expectPicture(page, box);
  await box.getByRole("button", { name: "Remove picture" }).click();
  await expect(box.getByRole("button", { name: "Add a picture" })).toBeVisible(NAV);
  await expect(box.locator("img[data-photo]")).toHaveCount(0);
}

test("an owner adds, changes and removes their own picture", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const owner = await createOwner(
    `photo-${testInfo.project.name}`,
    `Picture Guarding ${uniqueSuffix()}`,
  );
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/settings/account");

  const box = await editor(page);
  await addFirst(page, face("first.png", [60, 120, 180]));
  await expectPicture(page, box);
  await expectPicture(page, page.getByRole("button", { name: "Account menu" }));

  // It follows them to the next page, and to their row in the team.
  await page.goto("/app/settings/team");
  await expectPicture(page, page.getByRole("button", { name: "Account menu" }));
  await expectPicture(page, page.getByRole("main"));
  await expectNoHorizontalScroll(page);

  await page.goto("/app/settings/account");
  const again = await editor(page);
  await again.getByRole("button", { name: "Change picture" }).click();
  await again.getByLabel("Choose a picture").setInputFiles({
    name: "face.png",
    mimeType: "image/png",
    buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"),
  });
  await expect(again).toContainText("That file isn't a picture we can use", NAV);
  await again.getByRole("button", { name: "Cancel" }).click();

  await changeThenRemove(page);
  await expect(
    page.getByRole("button", { name: "Account menu" }).locator("img[data-photo]"),
  ).toHaveCount(0, NAV);
});

test("a worker's picture reaches their company, which can take it down with a reason", async ({
  browser,
  page,
  baseURL,
}, testInfo) => {
  test.setTimeout(150_000);
  const owner = await createOwner(
    `photo-worker-${testInfo.project.name}`,
    `Picture Cleaning ${uniqueSuffix()}`,
  );
  const made = await adminClient()
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: "EMP-0001",
      first_name: "Yusuf",
      last_name: "Bello",
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(made.error).toBeNull();
  const workerId = made.data!.id;
  const asOwner = anonClient();
  await asOwner.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const invite = await asOwner.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [workerId],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();

  const phone = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  const w = await phone.newPage();
  await w.goto(`/m/invite/${invite.data![0]!.token}`);
  await w.getByLabel("New PIN").fill(PIN);
  await w.getByLabel("Type the PIN again").fill(PIN);
  await w.getByRole("checkbox", { name: /I have read this/ }).check();
  await w.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(w).toHaveURL(/\/m$/, NAV);

  await w.goto("/m/me");
  await addFirst(w, face("first.png", [40, 140, 100]));
  await changeThenRemove(w);
  const box = await editor(w);
  await box.getByRole("button", { name: "Add a picture" }).click();
  await choose(w, face("third.png", [120, 90, 190]));
  await expectPicture(w, box);
  await w.goto("/m");
  await expectPicture(w, w.locator("body"));
  await expectNoHorizontalScroll(w);

  // The owner sees it in the list and on the page, and removes it, saying why.
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/people");
  await expectPicture(page, page.getByRole("main"));
  await page.goto(`/app/people/${workerId}`);
  await expectPicture(page, page.getByRole("main"));
  const remove = page.getByTestId("remove-photo").filter({ visible: true });
  await remove.locator("summary").click();
  await remove.getByLabel("Why? They will see this.").fill("It shows a cartoon, not you");
  await expectNoHorizontalScroll(page);
  await remove.getByRole("button", { name: "Remove picture" }).click();
  await expect(page.getByRole("main").locator("img[data-photo]")).toHaveCount(0, NAV);

  await w.goto("/m/me");
  await expect(w.getByTestId("photo-removed-note").filter({ visible: true })).toContainText(
    "It shows a cartoon, not you",
    NAV,
  );
  await phone.close();
});
