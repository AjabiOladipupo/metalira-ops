/**
 * Lira decision 28, "Fill tomorrow's gaps" (docs/LIRA.md "What decision 28 built"): an owner asks;
 * the card lists each open shift tomorrow with the roster's suggestion, every row ticked; the
 * owner unticks one and presses Confirm. Only the ticked row is assigned, through roster.assign's
 * own function, audited `lira`; the unticked shift stays open. Runs at 390 px and 1440 px.
 *
 * Seeded as in tests/e2e/roster.spec.ts: a Coastline contract live at Apapa Warehouse 3 with
 * Gate A · Day (06:00 to 18:00) and Gate A · Night (18:00 to 06:00), one guard each, every day,
 * and three guards mapped to Apapa. The model is the scripted test model
 * (src/server/lira/test-model.ts).
 */
import { expect, test, type Page } from "@playwright/test";

import { addDays, lagosToday } from "../../src/lib/dates";
import { adminClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const PORT = Number(process.env.PORT ?? 3000);
const BASE = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${PORT}`;
const CENTRE = "SRID=4326;POINT(3.3611 6.4474)";
const today = lagosToday();
const tomorrow = addDays(today, 1);

async function seed() {
  const admin = adminClient();
  const owner = await createOwner("lira-gaps", `Kola Guarding ${uniqueSuffix()}`);
  const org = owner.orgId;
  await admin.from("organisations").update({ lira_enabled: true }).eq("id", org);
  const { data: clientId, error } = await admin.rpc("create_client", {
    p_organisation_id: org,
    p_name: "Coastline Logistics",
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@coastline.example",
  });
  expect(error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({
      organisation_id: org,
      client_id: clientId!,
      name: "Apapa Warehouse 3",
      centre: CENTRE,
    } as never)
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
  const live = await admin
    .from("contracts")
    .update({
      status: "active",
      go_live_date: today,
      activated_at: new Date().toISOString(),
    } as never)
    .eq("id", contractId);
  expect(live.error).toBeNull();
  const posts: Record<string, string> = {};
  for (const [band, start, end] of [
    ["Day", "06:00", "18:00"],
    ["Night", "18:00", "06:00"],
  ] as const) {
    const post = await admin
      .from("posts")
      .insert({
        organisation_id: org,
        contract_id: contractId,
        site_id: apapa,
        name: `Gate A · ${band}`,
        role: "Guard",
        band,
        unit: "shift",
        opened_on: today,
      })
      .select("id")
      .single();
    expect(post.error).toBeNull();
    posts[band] = post.data!.id;
    const req = await admin.from("roster_requirements").insert({
      organisation_id: org,
      post_id: post.data!.id,
      contract_id: contractId,
      site_id: apapa,
      effective_from: today,
      days_of_week: [1, 2, 3, 4, 5, 6, 7],
      start_time: start,
      end_time: end,
      required_count: 1,
    });
    expect(req.error).toBeNull();
  }
  const workers: Record<string, string> = {};
  for (const [i, [first, last]] of [
    ["Daniel", "Okafor"],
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
    const map = await admin.from("worker_assignments").insert({
      organisation_id: org,
      worker_id: w.data!.id,
      site_id: apapa,
      effective_from: "2025-01-06",
    });
    expect(map.error).toBeNull();
  }
  return { admin, owner, org, posts, workers };
}

async function ask(page: Page, question: string) {
  await page.getByRole("button", { name: "Ask Lira" }).click();
  const panel = page.getByTestId("lira-panel");
  await panel.getByRole("textbox", { name: "Your question" }).fill(question);
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  return panel;
}

test("fill tomorrow's gaps: untick a row, Confirm assigns only the ticked one, audited lira", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { admin, owner, org, posts, workers } = await seed();
  await page.context().addCookies([{ name: "metalira-lira-test-model", value: "1", url: BASE }]);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  const panel = await ask(page, "propose roster.fill_gaps {}");
  const card = panel.getByTestId("lira-card");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText("Fill open shifts");
  await expect(card).toContainText("Assigns 2 people to open shifts on");
  await expect(card).toContainText("Apapa Warehouse 3 · Coastline Logistics");
  const pick = card.getByTestId("lira-card-pick");
  await expect(pick.getByRole("checkbox")).toHaveCount(2);
  await expect(pick.getByTestId("lira-card-pick-count")).toHaveText("2 of 2 ticked");
  // Day: three free, mapped, 0 h: Daniel first by name. Night: Daniel is on the day on paper, so
  // Musa (0 h) comes first.
  const dayRow = pick.getByRole("listitem").filter({ hasText: "Gate A · Day" });
  const nightRow = pick.getByRole("listitem").filter({ hasText: "Gate A · Night" });
  await expect(dayRow).toContainText("Daniel Okafor (EMP-0001)");
  await expect(nightRow).toContainText("Musa Ibrahim (EMP-0002)");

  // No horizontal scroll at 390 px with the card open.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  // Nothing is assigned before Confirm.
  const assignments = async () =>
    (
      await admin
        .from("shift_assignments")
        .select("id, worker_id, shift_id, status")
        .eq("organisation_id", org)
        .eq("shift_date", tomorrow)
    ).data ?? [];
  expect(await assignments()).toEqual([]);

  // Untick both: Confirm is off. Tick the night again, leave the day unticked.
  await dayRow.getByRole("checkbox").uncheck();
  await nightRow.getByRole("checkbox").uncheck();
  await expect(pick.getByTestId("lira-card-pick-count")).toHaveText("0 of 2 ticked");
  await expect(card.getByRole("button", { name: "Confirm" })).toBeDisabled();
  await nightRow.getByRole("checkbox").check();
  await expect(pick.getByTestId("lira-card-pick-count")).toHaveText("1 of 2 ticked");

  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(card.getByTestId("lira-card-state")).toHaveText(
    "1 of 1 ticked shift assigned. 1 unticked row left open. Nothing is published yet.",
    { timeout: 30_000 },
  );
  await expect(card.getByTestId("lira-card-rows")).toContainText(
    "Musa Ibrahim (EMP-0002): assigned",
  );

  // Only the ticked row: Musa on the night post. The day stays open; Daniel is on nothing.
  const after = await assignments();
  expect(after).toHaveLength(1);
  expect(after[0]).toMatchObject({ worker_id: workers.Musa, status: "assigned" });
  const { data: shift } = await admin
    .from("shifts")
    .select("post_id")
    .eq("id", after[0]!.shift_id)
    .single();
  expect(shift!.post_id).toBe(posts.Night);

  // Audited as lira, as the owner.
  const { data: audit } = await admin
    .from("audit_log")
    .select("entity_id, channel, actor_id")
    .eq("organisation_id", org)
    .eq("entity_id", after[0]!.id);
  expect(audit!.length).toBeGreaterThanOrEqual(1);
  for (const row of audit!) {
    expect(row.channel).toBe("lira");
    expect(row.actor_id).toBe(owner.userId);
  }
});

test("two fill-gaps cards open: unticking a row on one leaves the other unchanged", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { owner } = await seed();
  await page.context().addCookies([{ name: "metalira-lira-test-model", value: "1", url: BASE }]);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  const panel = await ask(page, "propose roster.fill_gaps {}");
  await expect(panel.getByTestId("lira-card")).toHaveCount(1, { timeout: 30_000 });
  await panel.getByRole("textbox", { name: "Your question" }).fill("propose roster.fill_gaps {}");
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(panel.getByTestId("lira-card")).toHaveCount(2, { timeout: 30_000 });

  const first = panel.getByTestId("lira-card").first().getByTestId("lira-card-pick");
  const second = panel.getByTestId("lira-card").last().getByTestId("lira-card-pick");
  await expect(first.getByTestId("lira-card-pick-count")).toHaveText("2 of 2 ticked");
  await expect(second.getByTestId("lira-card-pick-count")).toHaveText("2 of 2 ticked");

  // Click the row's text (inside its label), not the box: it must toggle its own card's box.
  await second
    .getByRole("listitem")
    .filter({ hasText: "Gate A · Night" })
    .getByText("Gate A · Night")
    .click();
  await expect(second.getByTestId("lira-card-pick-count")).toHaveText("1 of 2 ticked");
  await expect(first.getByTestId("lira-card-pick-count")).toHaveText("2 of 2 ticked");
  await expect(first.getByRole("checkbox")).toHaveCount(2);
  for (const box of await first.getByRole("checkbox").all()) await expect(box).toBeChecked();
});
