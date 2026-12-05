/**
 * Slice L2.17: the incident log, against the production build.
 * - 390px: a guard reports an incident from the worker app (Report incident tile), with the site
 *   chosen for them; offline, the precached report page saves the next one on the phone, and
 *   back online opening the app sends it.
 * - 1440px: the owner sees the open high-severity banner, opens the incident, adds a note,
 *   shares a summary with the client and closes it; every change is a note with who and why.
 */
import { expect, test, type Browser, type Page } from "@playwright/test";

import { adminClient, anonClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

const PIN = "583104";

interface Setup {
  orgId: string;
  email: string;
  password: string;
  siteId: string;
  workerId: string;
  invite: string;
  kindId: string;
}

/** A company with one client site and a guard mapped to it. */
async function setUp(label: string): Promise<Setup> {
  const suffix = uniqueSuffix();
  const admin = adminClient();
  const owner = await createOwner(label, `Incident Co ${suffix}`);
  const ownerClient = anonClient();
  await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const client = await ownerClient.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: "Coastline Logistics",
    p_contact_name: "Ngozi Eze",
    p_contact_email: `ops-${suffix}@coastline.example`,
  });
  if (client.error) throw new Error(client.error.message);
  const site = await admin
    .from("sites")
    .insert({ organisation_id: owner.orgId, client_id: client.data, name: "Apapa Warehouse 3" })
    .select("id")
    .single();
  if (site.error) throw new Error(site.error.message);
  const worker = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      employment_type: "permanent",
      start_date: "2024-03-03",
      staff_id: `IN-${suffix.slice(0, 4)}`,
      first_name: "Peter",
      last_name: "Ade",
    })
    .select("id")
    .single();
  if (worker.error) throw new Error(worker.error.message);
  const map = await admin.from("worker_assignments").insert({
    organisation_id: owner.orgId,
    worker_id: worker.data.id,
    site_id: site.data.id,
    effective_from: "2024-03-03",
  });
  if (map.error) throw new Error(map.error.message);
  const invite = await ownerClient.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [worker.data.id],
    p_sent_via: "print",
  });
  if (invite.error) throw new Error(invite.error.message);
  const kind = await admin
    .from("incident_kinds")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("name", "Security")
    .single();
  if (kind.error) throw new Error(kind.error.message);
  return {
    orgId: owner.orgId,
    email: owner.email,
    password: owner.password,
    siteId: site.data.id,
    workerId: worker.data.id,
    invite: invite.data![0]!.token,
    kindId: kind.data.id,
  };
}

async function incidentsOf(workerId: string) {
  const { data, error } = await adminClient()
    .from("incidents")
    .select("id, title, severity, source, status")
    .eq("reporter_worker_id", workerId)
    .order("created_at");
  if (error) throw new Error(error.message);
  return data;
}

async function phone(browser: Browser, baseURL: string | undefined) {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  return { context, page: await context.newPage() };
}

async function signIn(page: Page, invite: string) {
  await page.goto(`/m/invite/${invite}`);
  await page.getByLabel("New PIN").fill(PIN);
  await page.getByLabel("Type the PIN again").fill(PIN);
  await page.getByRole("checkbox", { name: /I have read this/ }).check();
  await page.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(page).toHaveURL(/\/m$/, { timeout: 15_000 });
}

async function fillReport(page: Page, title: string, severity: "Low" | "Medium" | "High") {
  await expect(page.getByTestId("incident-form")).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Kind").selectOption({ label: "Security" });
  await page.getByText(severity, { exact: true }).click();
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("What happened").fill("The side gate chain was cut. Nothing was taken.");
  await page.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByTestId("incident-done")).toBeVisible({ timeout: 30_000 });
}

test.describe("incident log", () => {
  test.skip(!supabaseReady, NEEDS_SUPABASE);

  test("a guard reports online, then offline, and the report syncs", async ({
    browser,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-390", "The worker app is phone-first.");
    test.setTimeout(180_000);
    const setup = await setUp("incident-guard");
    const { context, page } = await phone(browser, testInfo.project.use.baseURL);
    await signIn(page, setup.invite);

    // From the home tile; the only site is chosen already.
    await page.getByRole("link", { name: "Report incident" }).click();
    await expect(page).toHaveURL(/\/m\/incident$/);
    await expect(page.getByLabel("Site")).toHaveValue(setup.siteId);
    // Long numbers are refused on the phone before anything is saved.
    await page.getByLabel("Kind").selectOption({ label: "Security" });
    await page.getByLabel("Title").fill("Call 08031234567");
    await page.getByLabel("What happened").fill("Gate forced.");
    await page.getByRole("button", { name: "Send report" }).click();
    await expect(page.getByText("Leave out phone, account and ID numbers.")).toBeVisible();
    expect(await incidentsOf(setup.workerId)).toHaveLength(0);

    await page.goto("/m/incident");
    // Photos wait for the one-time photo notice; agreeing shows the photo button.
    const notice = page.getByTestId("incident-photo-notice");
    await expect(notice).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("incident-photo-input")).toHaveCount(0);
    await expect(notice).toContainText("solely for workplace incident documentation");
    await notice.getByRole("button", { name: "I acknowledge" }).click();
    await expect(notice).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId("incident-photo-input")).toBeAttached();
    const consents = await adminClient()
      .from("worker_consents")
      .select("kind, notice_version")
      .eq("worker_id", setup.workerId);
    expect(consents.data).toEqual(
      expect.arrayContaining([{ kind: "incident_photo", notice_version: "2.0" }]),
    );
    await fillReport(page, "Side gate forced", "High");
    await expect(page.getByTestId("incident-status")).toHaveText("Sent to your company.", {
      timeout: 20_000,
    });
    expect(await incidentsOf(setup.workerId)).toMatchObject([
      { title: "Side gate forced", severity: "high", source: "worker_app", status: "open" },
    ]);
    // The form scrolls on a phone without the page scrolling sideways.
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);

    // Offline: the precached page still opens and saves the report on the phone.
    await page.goto("/m");
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await context.setOffline(true);
    await page.goto("/m/incident");
    await fillReport(page, "Fence light out", "Low");
    await expect(page.getByTestId("incident-status")).toHaveText(
      "Saved on phone. It sends the next time you open the app with network.",
    );
    expect(await incidentsOf(setup.workerId)).toHaveLength(1);

    // Back online, opening the app sends it.
    await context.setOffline(false);
    await page.goto("/m");
    await expect
      .poll(async () => (await incidentsOf(setup.workerId)).length, { timeout: 30_000 })
      .toBe(2);
    await context.close();
  });

  test("the owner notes, shares and closes an incident", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-1440", "Checked once, at 1440px.");
    test.setTimeout(120_000);
    const setup = await setUp("incident-owner");
    // Logged by the owner through the manager screen's database function.
    const ownerClient = anonClient();
    await ownerClient.auth.signInWithPassword({ email: setup.email, password: setup.password });
    const seeded = await ownerClient.rpc("log_incident", {
      p_organisation_id: setup.orgId,
      p_site_id: setup.siteId,
      p_occurred_at: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
      p_kind_id: setup.kindId,
      p_severity: "high",
      p_title: "Side gate forced",
      p_description: "The side gate chain was cut. Nothing was taken.",
    });
    if (seeded.error) throw new Error(seeded.error.message);
    const id = seeded.data;

    await signInViaUi(page, setup.email, setup.password);
    await expect(page).toHaveURL(/\/app/, { timeout: 15_000 });
    await page.goto("/app/incidents");
    await expect(page.getByTestId("incidents-high-banner")).toContainText("1 open high-severity");
    await page.getByTestId("incident-row").filter({ hasText: "Side gate forced" }).click();
    await expect(page).toHaveURL(new RegExp(`/app/incidents/${id}$`));
    await expect(page.getByTestId("incident-description")).toHaveText(
      "The side gate chain was cut. Nothing was taken.",
    );

    // A note.
    const noteForm = page.getByTestId("incident-note-form");
    await noteForm.getByLabel("Note").fill("Called the client's facility manager.");
    await noteForm.getByRole("button", { name: "Add note" }).click();
    await expect(page.getByTestId("incident-note")).toHaveCount(1);

    // Share a summary with the client.
    const share = page.getByTestId("incident-shared-form");
    await share.getByLabel("Summary for the client").fill("Gate forced overnight; repaired.");
    await share.getByRole("button", { name: "Share with the client" }).click();
    await expect(page.getByTestId("incident-shared")).toHaveText("Shared with a summary");

    // Close it with a reason.
    const close = page.getByTestId("incident-closed-form");
    await close.getByLabel("Why").fill("Gate repaired and checked.");
    await close.getByRole("button", { name: "Close incident" }).click();
    await expect(page.getByTestId("incident-detail")).toHaveAttribute("data-status", "closed");
    await expect(page.getByTestId("incident-note")).toHaveCount(3);

    const { data } = await adminClient()
      .from("incidents")
      .select("status, client_visible, client_summary, title")
      .eq("id", id)
      .single();
    expect(data).toEqual({
      status: "closed",
      client_visible: true,
      client_summary: "Gate forced overnight; repaired.",
      title: "Side gate forced",
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });
});
