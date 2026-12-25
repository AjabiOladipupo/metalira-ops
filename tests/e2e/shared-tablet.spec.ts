/**
 * Slice 3.4: the shared clock-in tablet, against the production build with Chromium's fake camera.
 * - The owner switches it on and adds a tablet; the tablet takes its code.
 * - A worker types their staff ID and PIN, reads the notice, is photographed and is clocked in.
 * - With no network the clock-out is saved, and sent when it returns.
 * - Switched off, the tablet clears itself.
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient, anonClient } from "../rls/helpers/supabase";
import {
  createOwner,
  NEEDS_SUPABASE,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  },
});

const PIN = "583104";
const CENTRE = { latitude: 6.4474, longitude: 3.3611 };
const NAV = { timeout: 20_000 };
const SHOTS = process.env.TABLET_SHOTS;

async function shot(page: Page, name: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (SHOTS) {
    const width = page.viewportSize()!.width;
    await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: true });
  }
}

test("a shared tablet: added, used with and without network, switched off", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(180_000);
  const admin = adminClient();
  const suffix = uniqueSuffix();
  const owner = await createOwner(`tablet-${testInfo.project.name}`, `Gate Co ${suffix}`);
  const api = anonClient();
  await api.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const client = await api.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: "Coastline Logistics",
    p_contact_name: "Ngozi Eze",
    p_contact_email: `ops-${suffix}@coastline.example`,
  });
  expect(client.error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({
      organisation_id: owner.orgId,
      client_id: client.data,
      name: "Factory Gate",
      centre: `SRID=4326;POINT(${CENTRE.longitude} ${CENTRE.latitude})`,
      radius_m: 100,
    } as never)
    .select("id")
    .single();
  expect(site.error).toBeNull();
  const staffId = `TB-${suffix.slice(0, 4)}`;
  const worker = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: staffId,
      first_name: "Amina",
      last_name: "Yusuf",
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(worker.error).toBeNull();
  const map = await admin.from("worker_assignments").insert({
    organisation_id: owner.orgId,
    worker_id: worker.data!.id,
    site_id: site.data!.id,
    effective_from: "2025-01-06",
  });
  expect(map.error).toBeNull();
  const invite = await api.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [worker.data!.id],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();

  // The worker sets their PIN from the invite, on some other phone.
  const phone = await browser.newContext({ baseURL });
  const w = await phone.newPage();
  await w.goto(`/m/invite/${invite.data![0]!.token}`);
  await w.getByLabel("New PIN").fill(PIN);
  await w.getByLabel("Type the PIN again").fill(PIN);
  await w.getByRole("checkbox", { name: /I have read this/ }).check();
  await w.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(w).toHaveURL(/\/m(\/)?$/, NAV);
  await phone.close();

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/settings/tablets");
  await expect(async () => {
    await page.getByLabel("Let people clock in on a shared tablet").check();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible({
      timeout: 4_000,
    });
  }).toPass({ timeout: 30_000 });
  await page.locator('select[name="siteId"]').selectOption({ label: "Factory Gate" });
  await page.getByLabel("Tablet name").fill("Gate tablet");
  await page.getByRole("button", { name: "Add tablet" }).click();
  const code = await page.getByTestId("tablet-code").textContent(NAV);

  const gate = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    geolocation: { ...CENTRE, accuracy: 10 },
    permissions: ["geolocation", "camera"],
  });
  const tablet = await gate.newPage();
  await tablet.goto("/m/tablet");
  await tablet.getByLabel("Code from your manager").fill(code!.trim());
  await tablet.getByRole("button", { name: "Set up", exact: true }).click();
  await expect(tablet.getByText("Factory Gate")).toBeVisible(NAV);

  const who = async () => {
    await tablet.getByLabel("Staff ID").fill(staffId);
    await tablet.getByLabel("PIN", { exact: true }).fill(PIN);
  };
  await who();
  await tablet.getByRole("button", { name: "Clock in" }).click();
  await tablet.getByRole("button", { name: "I have read this. Take my photo" }).click();
  await tablet.getByRole("button", { name: "Take my photo and clock in" }).click(NAV);
  await expect(tablet.getByText(/Clocked in at/)).toBeVisible(NAV);
  await tablet.getByRole("button", { name: "Next person" }).click();

  // The page opens with no network once the service worker has it.
  await tablet.evaluate(async () => void (await navigator.serviceWorker.ready));
  await gate.setOffline(true);
  await tablet.reload();
  await expect(tablet.getByText("Factory Gate")).toBeVisible(NAV);
  await shot(tablet, "tablet");
  await who();
  await tablet.getByRole("button", { name: "Clock out" }).click();
  await tablet.getByRole("button", { name: "I have read this. Clock out" }).click();
  await expect(tablet.getByText(/Saved: clock out/)).toBeVisible(NAV);
  await expect(tablet.getByTestId("tablet-waiting")).toContainText("1 waiting");
  await gate.setOffline(false);
  await expect(tablet.getByTestId("tablet-waiting")).toHaveCount(0, NAV);

  const punches = await admin
    .from("punches")
    .select("kind, selfie_path")
    .eq("worker_id", worker.data!.id)
    .order("recorded_at");
  expect(punches.data?.map((p) => p.kind)).toEqual(["in", "out"]);
  expect(punches.data?.[0]?.selfie_path).not.toBeNull();

  await page.reload();
  await expect(page.getByText("Clocked in", { exact: true })).toBeVisible(NAV);
  await shot(page, "settings");
  await page.getByText("Switch off", { exact: true }).click();
  await page.getByRole("button", { name: "Switch this tablet off" }).click();
  await expect(page.getByText(/^Switched off/)).toBeVisible(NAV);
  await tablet.reload();
  await expect(tablet.getByText("This tablet is switched off")).toBeVisible(NAV);
  await gate.close();
});
