/**
 * Slice L2.16: certificates and licences, at 390px and 1440px.
 * - The owner opens People > Certificates: a guard licence expiring in 5 days is listed by name,
 *   and Remind to renew sends the reminder once.
 * - The roster warns, and never blocks, when a post whose role needs the licence is staffed by
 *   someone with none on file.
 * - Settings > Certificates lists the type with the role that needs it.
 * - The worker uploads a renewal from the worker app (390px); it waits for a check and the
 *   expiring one stays in use (owner decision, 4 Dec 2026).
 * Seeded with the secret key; the worker signs in through a printed invite and a PIN.
 */
import { expect, test, type Page } from "@playwright/test";

import { addDays, lagosToday } from "../../src/lib/dates";
import { mondayOf } from "../../src/lib/roster";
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
const today = lagosToday();
const shiftDay = addDays(today, 1);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n", "utf8");

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/**
 * A live contract at Apapa Warehouse 3 with one Guard post, a "Guard licence" type the Guard role
 * needs, Yusuf Bello holding one that expires in 5 days, and Musa Ibrahim rostered tomorrow on
 * the Guard post with no licence on file.
 */
async function seed(label: string) {
  const admin = adminClient();
  const owner = await createOwner(label, `Kola Guarding ${uniqueSuffix()}`);
  const org = owner.orgId;
  const { data: clientId, error } = await admin.rpc("create_client", {
    p_organisation_id: org,
    p_name: "Coastline Logistics",
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@coastline.example",
  });
  expect(error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({ organisation_id: org, client_id: clientId!, name: "Apapa Warehouse 3" } as never)
    .select("id")
    .single();
  expect(site.error).toBeNull();
  const apapa = site.data!.id;
  const contract = await admin
    .from("contracts")
    .insert({
      organisation_id: org,
      client_id: clientId!,
      reference: "",
      name: "Coastline guarding",
      type: "manned_post",
      start_date: today,
    } as never)
    .select("id")
    .single();
  expect(contract.error).toBeNull();
  const contractId = contract.data!.id;
  expect(
    (
      await admin
        .from("contract_sites")
        .insert({ organisation_id: org, contract_id: contractId, site_id: apapa })
    ).error,
  ).toBeNull();
  expect(
    (
      await admin
        .from("contracts")
        .update({
          status: "active",
          go_live_date: today,
          activated_at: new Date().toISOString(),
        } as never)
        .eq("id", contractId)
    ).error,
  ).toBeNull();
  const post = await admin
    .from("posts")
    .insert({
      organisation_id: org,
      contract_id: contractId,
      site_id: apapa,
      name: "Gate A · Day",
      role: "Guard",
      band: "Day",
      unit: "shift",
      opened_on: today,
    })
    .select("id")
    .single();
  expect(post.error).toBeNull();
  expect(
    (
      await admin.from("roster_requirements").insert({
        organisation_id: org,
        post_id: post.data!.id,
        contract_id: contractId,
        site_id: apapa,
        effective_from: today,
        days_of_week: [1, 2, 3, 4, 5, 6, 7],
        start_time: "06:00",
        end_time: "18:00",
        required_count: 1,
      })
    ).error,
  ).toBeNull();

  const workers: Record<string, string> = {};
  for (const [i, [first, last]] of [
    ["Musa", "Ibrahim"],
    ["Yusuf", "Bello"],
  ].entries()) {
    const w = await admin
      .from("workers")
      .insert({
        organisation_id: org,
        staff_id: `EMP-000${i + 1}`,
        first_name: first!,
        last_name: last!,
        employment_type: "permanent",
        start_date: "2025-01-06",
      })
      .select("id")
      .single();
    expect(w.error).toBeNull();
    workers[first!] = w.data!.id;
    expect(
      (
        await admin.from("worker_assignments").insert({
          organisation_id: org,
          worker_id: w.data!.id,
          site_id: apapa,
          effective_from: "2025-01-06",
        })
      ).error,
    ).toBeNull();
  }

  const type = await admin
    .from("certificate_types")
    .insert({ organisation_id: org, name: "Guard licence", sector: "security", needs_file: false })
    .select("id")
    .single();
  expect(type.error).toBeNull();
  expect(
    (
      await admin.from("certificate_role_requirements").insert({
        organisation_id: org,
        certificate_type_id: type.data!.id,
        role_label: "Guard",
      })
    ).error,
  ).toBeNull();
  expect(
    (
      await admin.from("worker_certificates").insert({
        id: crypto.randomUUID(),
        organisation_id: org,
        worker_id: workers.Yusuf!,
        certificate_type_id: type.data!.id,
        expires_on: addDays(today, 5),
        source: "manager",
        created_by: owner.userId,
      })
    ).error,
  ).toBeNull();

  // Musa on the Guard post tomorrow (the guards still check the assignment).
  const shift = await admin
    .from("shifts")
    .insert({
      organisation_id: org,
      post_id: post.data!.id,
      contract_id: contractId,
      site_id: apapa,
      shift_date: shiftDay,
      starts_at: new Date().toISOString(),
      ends_at: new Date(Date.now() + 60_000).toISOString(),
      required_count: 1,
    })
    .select("id")
    .single();
  expect(shift.error).toBeNull();
  expect(
    (
      await admin.from("shift_assignments").insert({
        organisation_id: org,
        shift_id: shift.data!.id,
        site_id: apapa,
        shift_date: shiftDay,
        worker_id: workers.Musa!,
        starts_at: new Date().toISOString(),
        ends_at: new Date(Date.now() + 60_000).toISOString(),
      })
    ).error,
  ).toBeNull();
  return { owner, apapa, workers };
}

test.describe("certificates and licences", () => {
  test("lists an expiring licence, reminds once, and warns on the roster", async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const { owner, apapa } = await seed(`certs-${testInfo.project.name}`);
    await signInViaUi(page, owner.email, owner.password);
    await expect(page).toHaveURL(/\/app/, NAV);

    // It opens on this month, which 5 days from now is only in until the month's last days.
    await page.goto("/app/people/certificates");
    await page.getByRole("link", { name: "Next 90 days" }).click();
    await expect(page).toHaveURL(/window=90/, NAV);
    const list = page.getByTestId("expiring-certificates");
    await expect(list).toBeVisible(NAV);
    const row = list.getByRole("listitem").filter({ hasText: "Yusuf Bello" });
    await expect(row).toContainText("Guard licence");
    await expect(row).toContainText("Expires");
    await expect(list).not.toContainText("Musa Ibrahim");
    await expectNoHorizontalScroll(page);
    await row.getByRole("button", { name: "Remind to renew" }).click();
    await expect(row.getByTestId("remind-status")).toHaveText("Reminded 1", NAV);
    await row.getByRole("button", { name: "Remind to renew" }).click();
    await expect(row.getByTestId("remind-status")).toContainText(
      "already reminded in the last 7 days",
      NAV,
    );

    await page.goto(`/app/roster?site=${apapa}&week=${mondayOf(shiftDay)}`);
    // Below lg the day view shows one day (today's by default): choose the shift's day first, so
    // this passes on any day of the week. The 1440px week grid shows every day.
    if (!testInfo.project.name.includes("1440")) {
      const index = Math.round(
        (Date.parse(`${shiftDay}T00:00:00Z`) - Date.parse(`${mondayOf(shiftDay)}T00:00:00Z`)) /
          86_400_000,
      );
      const tab = page.getByTestId("roster-day-view").getByRole("tab").nth(index);
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
    }
    // The week grid (1440px) and the day view (390px) both render; count the one on screen.
    const warning = page.getByTestId("certificate-warning").filter({ visible: true });
    await expect(warning).toHaveCount(1, NAV);
    await expect(warning).toHaveText("No Guard licence on file");
    await expectNoHorizontalScroll(page);

    await page.goto("/app/settings/certificates");
    const card = page.getByTestId("certificate-type").filter({ hasText: "Guard licence" });
    await expect(card).toBeVisible(NAV);
    await expect(card).toContainText("Guard");
    await expectNoHorizontalScroll(page);
  });

  test("a worker uploads a renewal from the worker app", async ({ browser, baseURL }, testInfo) => {
    test.skip(testInfo.project.name.includes("1440"), "The worker app is a phone screen.");
    test.setTimeout(120_000);
    const { owner, workers } = await seed(`certs-worker-${testInfo.project.name}`);
    const ownerClient = anonClient();
    await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });
    const invite = await ownerClient.rpc("create_worker_invites", {
      p_organisation_id: owner.orgId,
      p_worker_ids: [workers.Yusuf!],
      p_sent_via: "print",
    });
    expect(invite.error).toBeNull();

    const phone = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
    const w = await phone.newPage();
    await w.goto(`/m/invite/${invite.data![0]!.token}`);
    await w.getByLabel("New PIN").fill(PIN);
    await w.getByLabel("Type the PIN again").fill(PIN);
    await w.getByRole("checkbox", { name: /I have read this/ }).check();
    await w.getByRole("button", { name: "Set PIN and sign in" }).click();
    await expect(w).toHaveURL(/\/m$/, NAV);

    await w.goto("/m/me");
    await w.getByTestId("me-certificates-link").click();
    await expect(w).toHaveURL(/\/m\/me\/certificates$/, NAV);
    const mine = w.getByTestId("my-certificates");
    await expect(mine).toContainText("Guard licence");
    await expect(mine).toContainText("Expires");
    await expectNoHorizontalScroll(w);

    const form = w.getByTestId("certificate-form");
    await form.getByLabel("Number (optional)").fill("NSCDC/PG/2026/7781");
    await form.getByLabel("Expires on").fill(addDays(today, 365));
    await form
      .getByLabel("Copy (optional)")
      .setInputFiles({ name: "licence.pdf", mimeType: "application/pdf", buffer: PDF });
    await form.getByRole("button", { name: "Upload" }).click();
    await expect(form.getByTestId("certificate-saved")).toBeVisible(NAV);
    await expect(form.getByTestId("certificate-saved")).toContainText("sent for a check");
    await w.reload();
    // Owner decision (4 Dec 2026): the upload waits for a check; the one before stays in use.
    const waiting = w.getByTestId("my-certificates-waiting");
    await expect(waiting).toContainText("Waiting for a check", NAV);
    await expect(waiting).toContainText("••••7781");
    await expect(waiting).not.toContainText("NSCDC/PG/2026/7781");
    await expect(mine).toContainText("Expires");
    await expectNoHorizontalScroll(w);
    await phone.close();
  });
});
