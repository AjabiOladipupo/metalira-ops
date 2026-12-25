/**
 * The manager inbox in the browser (slice 4.1b), at 390px and 1440px: from Home to the inbox,
 * approve leave and an expense claim without leaving it, and open a bank change on its own page.
 * Who sees what is tests/rls/inbox.test.ts.
 */
import { randomBytes, randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { addDays, lagosToday } from "../../src/lib/dates";
import { adminClient, anonClient, pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 30_000 };

const noSidewaysScroll = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);

test("approves leave and a claim from the inbox", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const admin = adminClient();
  const suffix = uniqueSuffix();
  const owner = await createOwner("inbox", `Inbox Co ${suffix}`);
  const ownerClient = anonClient();
  await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });
  expect(
    (
      await ownerClient.rpc("apply_leave_preset", {
        p_organisation_id: owner.orgId,
        p_preset: "B",
      })
    ).error,
  ).toBeNull();
  expect(
    (
      await ownerClient.rpc("set_expense_settings", {
        p_organisation_id: owner.orgId,
        p_enabled: true,
        p_finance_limit_kobo: 5_000_000,
      })
    ).error,
  ).toBeNull();
  const annual = (
    await admin.from("leave_types").select("id, code").eq("organisation_id", owner.orgId)
  ).data!.find((t) => t.code === "annual")!.id;
  const worker = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `IN-${suffix.slice(0, 4)}`,
      first_name: "Amina",
      last_name: "Bello",
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(worker.error).toBeNull();
  const login = await createAccount("inbox-worker");
  expect(
    (
      await admin.from("memberships").insert({
        organisation_id: owner.orgId,
        user_id: login.userId,
        role: "worker",
        worker_id: worker.data!.id,
      })
    ).error,
  ).toBeNull();

  const receipt = randomUUID();
  // This year, so the year's balance is there to take from.
  const start = `${lagosToday().slice(0, 4)}-06-01`;
  const db = await pgClient();
  try {
    await db.query(
      `insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year,
         start_date, end_date, days, created_at)
       values ($1, $2, $3, $4, $5, $6, 3, now() - interval '2 days')`,
      [owner.orgId, worker.data!.id, annual, Number(start.slice(0, 4)), start, addDays(start, 4)],
    );
    await db.query(
      `insert into storage.objects (bucket_id, name, metadata)
       values ('expense-receipts', $1, '{"size": 100, "mimetype": "image/jpeg"}'::jsonb)`,
      [`${owner.orgId}/${receipt}.jpg`],
    );
  } finally {
    await db.end();
  }
  const claim = await admin.rpc("submit_expense_claim", {
    p_actor: login.userId,
    p_organisation_id: owner.orgId,
    p_category: "transport",
    p_amount_kobo: "450000",
    p_spent_on: lagosToday(),
    p_note: "Bus to the Apapa site",
    p_receipt_id: receipt,
    p_mime_type: "image/jpeg",
    p_size_bytes: 100,
    p_sha256: randomBytes(32).toString("hex"),
  });
  expect(claim.error).toBeNull();

  await signInViaUi(page, owner.email, owner.password);
  await page.getByRole("link", { name: "See each one in your inbox" }).click(NAV);
  await expect(page).toHaveURL(/\/app\/inbox$/, NAV);
  const seen = (id: string) => page.getByTestId(id).filter({ visible: true });
  const leave = seen("inbox-leave");
  await expect(leave).toContainText("Amina Bello", NAV);
  await expect(seen("inbox-expense_claims")).toContainText("Bus to the Apapa site");
  await noSidewaysScroll(page);
  await page.screenshot({ path: testInfo.outputPath("inbox.png"), fullPage: true });

  // The leave page's own two steps, without leaving the list.
  await leave.getByText("Decide (line manager)").click();
  await leave.getByRole("button", { name: "Approve, send to HR" }).click();
  await expect(leave.getByText("Decide (HR approval)")).toBeVisible(NAV);
  await leave.getByText("Decide (HR approval)").click();
  await expect(leave.getByTestId("hr-preview")).toBeVisible(NAV);
  await page.screenshot({ path: testInfo.outputPath("inbox-hr.png"), fullPage: true });
  await leave.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(leave).toHaveCount(0, NAV);

  const card = seen("inbox-expense_claims");
  await card.getByRole("checkbox").first().check();
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(card).toHaveCount(0, NAV);
  await expect(page.getByText("Nothing is waiting for your approval.")).toBeVisible(NAV);
  await expect(page).toHaveURL(/\/app\/inbox$/);

  const { data } = await admin
    .from("leave_requests")
    .select("status")
    .eq("organisation_id", owner.orgId);
  expect(data).toEqual([{ status: "approved" }]);
});
