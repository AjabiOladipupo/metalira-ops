/**
 * Slice 2.4: the equipment register, at 390px and 1440px.
 * - Off until the owner turns it on; then People > Equipment, the person's page and the worker's My
 *   equipment appear.
 * - The owner adds a radio, gives it with two shirts from the person's page; it says Not confirmed until
 *   the person says so on their phone, or says what is wrong.
 * - It goes straight to somebody else, comes back by Undo, and is marked lost, which says plainly that
 *   nothing is taken from pay.
 * - Somebody who leaves shows as still holding something where their employment ends and on Home.
 * - A file is checked first and says how many people will be asked. A line manager has their own team's.
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient, anonClient } from "../rls/helpers/supabase";
import {
  addMembership,
  createAccount,
  createOwner,
  NEEDS_SUPABASE,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 15_000 };
const SHOTS = process.env.EQUIPMENT_SHOTS;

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

async function seed(label: string) {
  const admin = adminClient();
  const owner = await createOwner(label, `Palmgrove Foods ${uniqueSuffix()}`);
  const people: Record<string, string> = {};
  for (const [i, [first, last]] of [
    ["Musa", "Ibrahim"],
    ["Chidi", "Okafor"],
    ["Ngozi", "Eze"],
  ].entries()) {
    const w = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: `PF-000${i + 1}`,
        first_name: first!,
        last_name: last!,
        employment_type: "permanent",
        start_date: "2025-01-06",
      })
      .select("id")
      .single();
    expect(w.error).toBeNull();
    people[first!] = w.data!.id;
  }
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  return { owner, people, client };
}

test("equipment: turned on, given, confirmed, passed on, undone, lost and not returned", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(300_000);
  const small = testInfo.project.name.includes("390");
  const { owner, people, client } = await seed(`kit-${testInfo.project.name}`);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);

  await page.goto("/app/people/equipment");
  await expect(page.getByText("This part is switched off")).toBeVisible(NAV);
  await page.goto("/app/settings/app#personal-files");
  // A tap before the page is ready does nothing: tap again.
  const toggle = page.getByTestId("staff-part-equipment");
  await expect(async () => {
    if (!(await toggle.isChecked())) await toggle.click();
    await expect(page.getByTestId("staff-parts-saved")).toHaveText("Equipment: on.", {
      timeout: 4_000,
    });
  }).toPass({ timeout: 30_000 });

  // Nothing yet: the page says what to add, and adding keeps the form for the next one.
  await page.goto("/app/people/equipment");
  await page.getByRole("link", { name: "Add the first" }).click();
  const add = page.getByRole("form", { name: "Add equipment" });
  await expect(add).toBeVisible(NAV);
  await add.getByLabel("Kind").selectOption({ label: "Radio" });
  await add.getByLabel("Tag or serial number").fill("R-014");
  await add.getByLabel("What it cost (optional, ₦)").fill("85,000");
  await check(page, "1-add");
  await add.getByRole("button", { name: "Add it" }).click();
  await expect(add.getByRole("status")).toContainText("Radio R-014 added.", NAV);
  await add.getByLabel("Tag or serial number").fill("r-014");
  await add.getByRole("button", { name: "Add it" }).click();
  await expect(add.getByRole("alert")).toContainText("has the tag", NAV);
  await add.getByLabel("Kind").selectOption({ label: "Uniform" });
  await add.getByLabel("Name").fill("Polo shirt");
  await add.getByRole("button", { name: "Add it" }).click();
  await expect(add.getByRole("status")).toContainText("Polo shirt added.", NAV);

  // Given from the person's page, both at once.
  await page.goto(`/app/people/${people.Musa}`);
  const section = page.getByRole("region", { name: "Equipment", exact: true });
  await section.getByRole("button", { name: "Give something" }).click();
  const give = page.getByTestId("give-equipment");
  await give.getByRole("button", { name: /Radio R-014/ }).click();
  await give.getByRole("button", { name: /Polo shirt/ }).click();
  await give.getByLabel("How many Polo shirt").fill("2");
  await check(page, "2-give");
  await give.getByRole("button", { name: "Give 2 things" }).click();
  const held = page.getByTestId("equipment-held");
  await expect(held.getByRole("listitem")).toHaveCount(2, NAV);
  await expect(held).toContainText("2 × Polo shirt");
  await expect(held.getByText("Not confirmed")).toHaveCount(2);
  await check(page, "3-held");

  // On Musa's phone: one is right, one isn't.
  const invite = await client.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [people.Musa!],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();
  const phone = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const w = await phone.newPage();
  await w.goto(`/m/invite/${invite.data![0]!.token}`);
  await w.getByLabel("New PIN").fill("482913");
  await w.getByLabel("Type the PIN again").fill("482913");
  await w.getByRole("checkbox", { name: /I have read this/ }).check();
  await w.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(w).toHaveURL(/\/m$/, NAV);
  await w.goto("/m/me");
  await w.getByTestId("me-equipment-link").click();
  await expect(w).toHaveURL(/\/m\/me\/equipment$/, NAV);
  const toConfirm = w.getByTestId("equipment-to-confirm");
  await expect(toConfirm.getByRole("listitem")).toHaveCount(2, NAV);
  if (small) await check(w, "4-phone");
  await toConfirm.getByRole("button", { name: "I received this: Radio R-014" }).click();
  await expect(w.getByTestId("my-equipment")).toContainText("Radio R-014", NAV);
  await toConfirm.getByRole("button", { name: /^This is wrong/ }).click();
  await w.getByLabel("What is wrong?").selectOption({ label: "The number is wrong" });
  await w.getByLabel("Anything to add? (optional)").fill("I got one");
  if (small) await check(w, "5-phone-wrong");
  await w.getByRole("button", { name: "Send", exact: true }).click();
  await expect(toConfirm).toContainText("You said it's wrong", NAV);
  if (small) await check(w, "6-phone-after");

  // The owner sees both, on Home too.
  await page.goto("/app");
  await expect(page.getByText("1 thing somebody says is wrong.").first()).toBeVisible(NAV);
  await page.goto(`/app/people/${people.Musa}`);
  await expect(held).toContainText("The number is wrong. I got one", NAV);
  await expect(held.getByText("Confirmed", { exact: true })).toHaveCount(1);

  // The radio goes straight to Chidi, by mistake, and comes back.
  await page.goto("/app/people/equipment");
  await expect(page.getByTestId("equipment-list")).toContainText("Radio R-014", NAV);
  await expect(page.getByRole("link", { name: "Radio R-014" })).toBeVisible();
  await check(page, "7-register");
  await page.getByRole("link", { name: "Radio R-014" }).click();
  const now = page.getByTestId("equipment-now");
  await expect(now).toContainText("With Musa Ibrahim", NAV);
  await now.getByText("More", { exact: true }).click();
  await now.getByRole("button", { name: "Give to someone else" }).click();
  await now.getByLabel("Which employee?").fill("Chidi");
  await now.getByRole("button", { name: "Find" }).click();
  await now.getByRole("button", { name: /Chidi Okafor/ }).click();
  await check(page, "8-pass-on");
  await now.getByRole("button", { name: "Give it" }).click();
  await expect(now).toContainText("With Chidi Okafor", NAV);
  await expect(now).toContainText("Not confirmed");
  await now.getByText("More", { exact: true }).click();
  await now.getByRole("button", { name: "That was a mistake" }).click();
  await now.getByLabel("What was wrong").fill("Meant the other radio");
  await now.getByRole("button", { name: "Undo it" }).click();
  await expect(now).toContainText("With Musa Ibrahim", NAV);
  // He confirmed it before, and that stands.
  await expect(now).toContainText("Confirmed");
  await expect(page.getByTestId("equipment-history")).toContainText("Meant the other radio");
  await expect(page.getByTestId("equipment-value")).toContainText("₦85,000");
  await check(page, "9-item");

  // Lost: nothing from pay, said where it is pressed.
  await now.getByText("More", { exact: true }).click();
  await now.getByRole("button", { name: "Lost", exact: true }).click();
  await expect(now).toContainText("This takes nothing from their pay.");
  await expect(now).toContainText("Set-off agreements");
  await check(page, "10-lost");
  await now.getByLabel("What happened").fill("Left on a bus");
  await now.getByRole("button", { name: "Mark it lost" }).click();
  await expect(now.getByText("Lost", { exact: true }).first()).toBeVisible(NAV);
  await now.getByRole("button", { name: /^Found/ }).click();
  await now.getByRole("button", { name: "It's found" }).click();
  await expect(now).toContainText("Not given out", NAV);
  await now.getByRole("button", { name: /^Give/ }).click();
  await now.getByLabel("Which employee?").fill("Ngozi");
  await now.getByRole("button", { name: "Find" }).click();
  await now.getByRole("button", { name: /Ngozi Eze/ }).click();
  await now.getByRole("button", { name: "Give it" }).click();
  await expect(now).toContainText("With Ngozi Eze", NAV);

  // Ngozi leaves with it.
  await page.goto(`/app/people/${people.Ngozi}?tab=more`);
  await expect(page.getByTestId("still-held")).toContainText("Radio R-014", NAV);
  await expect(page.getByTestId("still-held")).toContainText("It never holds final pay back");
  await check(page, "11-leaving");
  const ended = await client.rpc("end_employment", {
    p_organisation_id: owner.orgId,
    p_worker_id: people.Ngozi!,
    p_end_date: new Date().toISOString().slice(0, 10),
  });
  expect(ended.error).toBeNull();
  await page.goto("/app/people/equipment?list=leavers");
  await expect(page.getByTestId("equipment-list")).toContainText("not returned", NAV);
  await expect(page.getByRole("link", { name: "Ngozi Eze" })).toBeVisible();
  await check(page, "12-not-returned");
  await page.getByRole("link", { name: "Ngozi Eze" }).click();
  await expect(held).toContainText("Radio R-014", NAV);
  await held.getByRole("button", { name: /^Take back/ }).click();
  await held.getByRole("button", { name: "Take it back" }).click();
  await expect(held).toHaveCount(0, NAV);
  await phone.close();
});

test("equipment: a file is checked first, and a line manager has their own team's", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const { owner, people, client } = await seed(`kit-file-${testInfo.project.name}`);
  const org = { p_organisation_id: owner.orgId };
  expect(
    (await client.rpc("set_staff_part", { ...org, p_part: "equipment", p_enabled: true })).error,
  ).toBeNull();
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);

  await page.goto("/app/settings/equipment-kinds");
  await expect(page.getByTestId("equipment-kinds")).toContainText("Laptop", NAV);
  const kind = page.getByRole("form", { name: "Add a kind" });
  await kind.getByLabel("Name").fill("Till key");
  await kind.getByRole("button", { name: "Add it" }).click();
  await expect(page.getByTestId("equipment-kinds")).toContainText("Till key", NAV);
  await check(page, "13-kinds");

  await page.goto("/app/people/equipment/import");
  const form = page.getByRole("form", { name: "Import equipment" });
  await form.locator('input[type="file"]').setInputFiles({
    name: "kit.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "Kind,Tag,Name,Staff ID,Place,Quantity\nTill key,TK-1,,PF-0001,,\nLaptop,LT-1,HP 250,PF-0002,,\nUniform,,Polo shirt,PF-0001,,2\nLaptop,LT-2,,,Head office,\nLaptop,LT-1,,,,\nBoat,B-1,,,,\n",
    ),
  });
  await form.getByRole("button", { name: "Check the file" }).click();
  const checked = page.getByTestId("equipment-file-check");
  await expect(checked).toContainText("4 items to add, 3 with people, 1 at a site.", NAV);
  await expect(checked).toContainText("2 people will be asked");
  await expect(checked).toContainText("Nothing is confirmed for them");
  await expect(checked).toContainText("Left out · 2");
  await check(page, "14-import");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(checked).toContainText("Saved: 4 items added", NAV);

  // Musa's line manager: his things and nobody else's.
  const lead = await createAccount("kit-lead", "Sade Bello");
  await addMembership(owner.orgId, lead.userId, "line_manager");
  const admin = adminClient();
  const membership = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("user_id", lead.userId)
    .single();
  await admin
    .from("workers")
    .update({ line_manager_membership_id: membership.data!.id })
    .eq("id", people.Musa!);
  await page.context().clearCookies();
  await signInViaUi(page, lead.email, lead.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/team");
  await page
    .getByRole("link", { name: "Equipment of Musa Ibrahim" })
    .filter({ visible: true })
    .click();
  const held = page.getByTestId("equipment-held");
  await expect(held).toContainText("Till key TK-1", NAV);
  await check(page, "15-my-team");
  await held.getByRole("button", { name: "Take back: Till key TK-1" }).click();
  await held.getByRole("button", { name: "Take it back" }).click();
  await expect(held).not.toContainText("Till key TK-1", NAV);
  await page.goto("/app/people/equipment");
  await expect(page.getByTestId("equipment-list")).toContainText("Polo shirt", NAV);
  await expect(page.getByTestId("equipment-list")).not.toContainText("LT-1");
  await expect(page.getByRole("link", { name: "Add equipment" })).toHaveCount(0);
});
