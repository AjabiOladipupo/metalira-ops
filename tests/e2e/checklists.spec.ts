/**
 * Slice 2.3: joiner and leaver checklists, at 390px and 1440px.
 * - Off until the owner turns it on; then two starter lists, an edit of one, and a list by itself for
 *   somebody added with a start date today, whichever way they were added.
 * - A tick by hand, taken back, and a skip with its reason; a tick the app makes when bank details arrive.
 * - The new person's own list on a phone: one thing each with its button, and "I have done this".
 * - An admin sees no contract and no final pay; their fixed sentence is the same whatever is on the list.
 * - An ending starts the leaver list, and the final-pay run only notes it.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { lagosToday } from "@/lib/dates";

import { adminClient, anonClient, pgClient } from "../rls/helpers/supabase";
import {
  addMembership,
  createAccount,
  createOwner,
  NEEDS_SUPABASE,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";
import { linkedHr } from "./helpers/linked-manager";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 20_000 };
const SHOTS = process.env.CHECKLIST_SHOTS;
const PIN = "482913";
const today = lagosToday();

async function check(page: Page, name: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (SHOTS) {
    const width = page.viewportSize()!.width;
    await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: true });
  }
}

const task = (page: Page, title: string) =>
  page.getByTestId("checklist-task").filter({ hasText: title, visible: true });

test("checklists: joining, ticks, one's own list, leaving", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(300_000);
  const admin = adminClient();
  const owner = await createOwner(
    `checklists-${testInfo.project.name}`,
    `Palmgrove Foods ${uniqueSuffix()}`,
  );
  const add = async (first: string, last: string, n: number, start = today) => {
    const w = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: `PF-000${n}`,
        first_name: first,
        last_name: last,
        job_title: "Shop assistant",
        employment_type: "permanent",
        start_date: start,
      })
      .select("id")
      .single();
    expect(w.error).toBeNull();
    return w.data!.id;
  };
  await add("Early", "Bird", 9);

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/people/checklists");
  await expect(page.getByText("This part is switched off")).toBeVisible(NAV);
  for (const part of ["letters", "documents", "equipment", "checklists"]) {
    await expect(async () => {
      await page.goto("/app/settings/app#personal-files");
      const box = page.getByTestId(`staff-part-${part}`);
      if (await box.isChecked()) return;
      await box.click();
      await expect(page.getByTestId("staff-parts-saved")).toContainText(": on.", {
        timeout: 5_000,
      });
    }).toPass({ timeout: 40_000 });
  }

  // Nobody who was here before gets a list.
  await page.goto("/app/people/checklists");
  await expect(page.getByText(/No lists yet/)).toBeVisible(NAV);
  await check(page, "1-empty");

  // Two starter lists; one more task on the first, for the new person.
  await page.goto("/app/settings/checklists");
  await expect(page.getByTestId("checklist-template")).toHaveCount(2, NAV);
  await check(page, "2-settings");
  const form = page.getByRole("form", { name: "Change Joining" });
  await expect(async () => {
    await page.getByRole("button", { name: "Change Joining" }).click();
    await expect(form).toBeVisible({ timeout: 2_000 });
  }).toPass(NAV);
  await form.getByRole("button", { name: "Add a task" }).click();
  await form.getByLabel("What to do").last().fill("Read the shop handbook");
  await form.getByLabel("Who does it").last().selectOption({ label: "The new person" });
  await check(page, "3-settings-form");
  await form.getByRole("button", { name: "Save for new lists" }).click();
  await expect(form).toBeHidden(NAV);
  await expect(page.getByText("Read the shop handbook")).toBeVisible(NAV);

  // A list starts by itself.
  const musa = await add("Musa", "Ibrahim", 1);
  await add("Ngozi", "Eze", 2);
  await page.goto("/app/people/checklists");
  await expect(page.getByTestId("checklists").getByRole("listitem")).toHaveCount(2, NAV);
  await check(page, "4-people");
  await page.getByRole("link", { name: "Musa Ibrahim" }).click();
  await expect(page).toHaveURL(new RegExp(`/app/people/${musa}`), NAV);
  await expect(task(page, "Contract signed")).toContainText("the app ticks it", NAV);

  // Ticked, taken back; skipped with a reason. The app's own have no Done button.
  const tour = task(page, "Show them round");
  await expect(async () => {
    await tour.getByRole("button", { name: /^Mark/ }).click({ timeout: 2_000 });
    await expect(tour).toHaveAttribute("data-state", "done", { timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await tour.getByRole("button", { name: /^Take back/ }).click();
  await expect(tour).toHaveAttribute("data-state", "open", NAV);
  const uniform = task(page, "Get their uniform");
  await uniform.getByRole("button", { name: /doesn't apply/ }).click();
  await uniform.getByLabel("Why it doesn't apply").fill("Works in the office");
  await uniform.getByRole("button", { name: "Save" }).click();
  await expect(uniform).toHaveAttribute("data-state", "skipped", NAV);
  await expect(uniform).toContainText("Works in the office");
  const bank = task(page, "Bank details approved");
  await expect(bank.getByRole("button", { name: /^Mark/ })).toHaveCount(0);
  const db = await pgClient();
  try {
    await db.query(
      "update public.workers set bank_name = 'Access Bank', account_name = 'Musa Ibrahim', bank_account_enc = '\\x01', bank_account_last4 = '1234' where id = $1",
      [musa],
    );
  } finally {
    await db.end();
  }
  await page.reload();
  await expect(bank).toHaveAttribute("data-state", "done", NAV);
  await check(page, "5-person");

  // Musa's phone.
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const invite = await client.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [musa],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();
  const phone = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    const w = await phone.newPage();
    await w.goto(`/m/invite/${invite.data![0]!.token}`);
    await w.getByLabel("New PIN").fill(PIN);
    await w.getByLabel("Type the PIN again").fill(PIN);
    await w.getByRole("checkbox", { name: /I have read this/ }).check();
    await w.getByRole("button", { name: "Set PIN and sign in" }).click();
    await expect(w).toHaveURL(/\/m$/, NAV);
    await expect(w.getByTestId("checklist-row")).toContainText("1 thing to do as you join", NAV);
    await check(w, "6-worker-home");
    await w.getByTestId("checklist-row").click();
    const mine = w.getByTestId("my-checklist").getByRole("listitem");
    await expect(mine).toHaveCount(3, NAV);
    await check(w, "7-worker-list");
    const book = mine.filter({ hasText: "Read the shop handbook" });
    await expect(async () => {
      await book.getByRole("button", { name: /I have done this/ }).click({ timeout: 2_000 });
      await expect(book).toHaveAttribute("data-state", "done", { timeout: 5_000 });
    }).toPass({ timeout: 30_000 });
  } finally {
    await phone.close();
  }
  await page.reload();
  await expect(task(page, "Read the shop handbook")).toContainText(
    "Done by Musa Ibrahim, in the app",
    NAV,
  );
  await expect(task(page, "Joined the worker app")).toHaveAttribute("data-state", "done");

  // An admin: no contract, and the sentence that is always there.
  const ada = await createAccount(`checklists-admin-${uniqueSuffix()}`, "Ada Obi");
  await addMembership(owner.orgId, ada.userId, "admin");
  const theirs = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  try {
    const p = await theirs.newPage();
    await signInViaUi(p, ada.email, ada.password);
    await expect(p).toHaveURL(/\/app/, NAV);
    await p.goto(`/app/people/${musa}`);
    await expect(task(p, "Show them round")).toBeVisible(NAV);
    await expect(task(p, "Contract signed")).toHaveCount(0);
    await expect(p.getByText(/HR follows contracts and final pay apart/)).toBeVisible();
    await check(p, "8-admin");
  } finally {
    await theirs.close();
  }

  // He has a key.
  const kind = await client.rpc("save_equipment_kind", {
    p_organisation_id: owner.orgId,
    p_name: "Till key",
  });
  expect(kind.error).toBeNull();
  const item = await client.rpc("save_equipment_item", {
    p_organisation_id: owner.orgId,
    p_kind_id: kind.data!,
    p_tag: "K-014",
  });
  expect(item.error).toBeNull();
  const move = (action: string, seen: number) =>
    client.rpc("record_equipment", {
      p_organisation_id: owner.orgId,
      p_action: action,
      p_items: [{ item_id: item.data!, seen }],
      p_request_id: randomUUID(),
      p_worker_id: action === "give" ? musa : undefined,
    });
  expect((await move("give", 0)).error).toBeNull();

  // He leaves: the joiner list closes, the leaver list starts.
  const ended = await client.rpc("end_employment", {
    p_organisation_id: owner.orgId,
    p_worker_id: musa,
    p_end_date: today,
  });
  expect(ended.error).toBeNull();
  await page.reload();
  await expect(page.getByTestId("checklist-leaver")).toContainText("Final pay released", NAV);
  await expect(page.getByText("Closed lists · 1")).toBeVisible();
  const back = task(page, "Equipment returned");
  await expect(back).toHaveAttribute("data-state", "open");
  expect((await move("take_back", 1)).error).toBeNull();
  await page.reload();
  await expect(back).toHaveAttribute("data-state", "done", NAV);
  await check(page, "9-leaver");
  await page.goto("/app/people/checklists?kind=leaver");
  await expect(page.getByTestId("checklists")).toContainText("Leaving", NAV);
  await check(page, "10-people-leaving");
});

test("checklists: a linked manager has their own list under Me, and ticks nothing else on it", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const owner = await createOwner(
    `checklists-linked-${testInfo.project.name}`,
    `Palmgrove Foods ${uniqueSuffix()}`,
  );
  const { hr, worker } = await linkedHr(owner);
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const on = await client.rpc("set_staff_part", {
    p_organisation_id: owner.orgId,
    p_part: "checklists",
    p_enabled: true,
  });
  expect(on.error).toBeNull();
  const saved = await client.rpc("save_checklist_template", {
    p_organisation_id: owner.orgId,
    p_kind: "joiner",
    p_name: "Managers joining",
    p_applies_to: "everyone",
    p_tasks: [
      { title: "Read the handbook", who: "person", days: 0 },
      { title: "Order a laptop", who: "hr", days: 0 },
    ],
  });
  expect(saved.error).toBeNull();
  const started = await client.rpc("start_checklist", {
    p_organisation_id: owner.orgId,
    p_worker_id: worker,
    p_template_id: saved.data!,
    p_counts_from: today,
  });
  expect(started.error).toBeNull();

  await signInViaUi(page, hr.email, hr.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/my-checklist");
  await expect(page.getByTestId("my-checklist").getByRole("listitem")).toHaveCount(1, NAV);
  await check(page, "11-my-checklist");
  await page.goto(`/app/people/${worker}`);
  await expect(page.getByText(/Somebody else looks after your own list/)).toBeVisible(NAV);
  await expect(page.getByText("Order a laptop")).toHaveCount(0);
});
