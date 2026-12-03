import { expect, test, type Page } from "@playwright/test";

import { adminClient } from "../rls/helpers/supabase";

import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

/**
 * Lira stage 2, slice L2.5 (docs/LIRA.md, owner decision 2): HR names the people and the
 * department as they would say them; the card's prepare step finds them on the server, as HR, and
 * the card shows each person before and after. Only the Confirm click moves them, through the
 * People screen's own bulk spec, audited with channel `lira`. A name that fits two people is
 * refused before any card. The scripted test model (src/server/lira/test-model.ts), switched on
 * by a cookie for this browser only, understands "propose <capability> <JSON input>".
 */

test.skip(!supabaseReady, NEEDS_SUPABASE);

const PORT = Number(process.env.PORT ?? 3000);
const BASE = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${PORT}`;

async function useTestModel(page: Page) {
  await page.context().addCookies([{ name: "metalira-lira-test-model", value: "1", url: BASE }]);
}

async function ask(page: Page, question: string) {
  const panel = page.getByTestId("lira-panel");
  if (!(await panel.isVisible())) await page.getByRole("button", { name: "Ask Lira" }).click();
  await panel.getByRole("textbox", { name: "Your question" }).fill(question);
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  return panel;
}

test("HR moves two people to a department through a card, audited as lira", async ({ page }) => {
  test.setTimeout(150_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("lira-onb", `Lira Onboarding Co ${suffix}`);
  const admin = adminClient();
  const on = await admin.from("organisations").update({ lira_enabled: true }).eq("id", owner.orgId);
  if (on.error) throw new Error(on.error.message);
  const hr = await createAccount("lira-onb-hr", "Test HR");
  await addMembership(owner.orgId, hr.userId, "hr");

  const department = await admin
    .from("departments")
    .insert({ organisation_id: owner.orgId, name: "Security services" })
    .select("id")
    .single();
  if (department.error) throw new Error(department.error.message);
  const tag = suffix.slice(0, 4).toUpperCase();
  const people = [
    { first: "Bisi", last: "Ade", staff: `LO-1-${tag}` },
    { first: "Tunde", last: "Bakare", staff: `LO-2-${tag}` },
    // Same name as the first: naming "Bisi Ade" alone is refused.
    { first: "Bisi", last: "Ade", staff: `LO-3-${tag}` },
  ];
  const ids: string[] = [];
  for (const p of people) {
    const w = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: p.staff,
        first_name: p.first,
        last_name: p.last,
        employment_type: "permanent",
        start_date: "2025-01-06",
      })
      .select("id")
      .single();
    if (w.error) throw new Error(w.error.message);
    ids.push(w.data.id);
  }

  await useTestModel(page);
  await signInViaUi(page, hr.email, hr.password);
  await expect(page).toHaveURL(/\/app/, { timeout: 15_000 });

  // Two employees are called Bisi Ade: no card, and nothing changes.
  let panel = await ask(
    page,
    `propose people.bulk_set_department ${JSON.stringify({
      people: "Bisi Ade, Tunde Bakare",
      department: "Security services",
    })}`,
  );
  await expect(panel).toContainText("2 employees are called Bisi Ade. Name them by staff ID.", {
    timeout: 20_000,
  });
  await expect(panel.getByTestId("lira-card")).toHaveCount(0);

  // By staff ID and name: a card with each person before and after.
  panel = await ask(
    page,
    `propose people.bulk_set_department ${JSON.stringify({
      people: `${people[0]!.staff}, Tunde Bakare`,
      department: "Security services",
    })}`,
  );
  const card = panel.getByTestId("lira-card");
  await expect(card).toContainText("Sets the department of 2 people to Security services.", {
    timeout: 20_000,
  });
  await expect(card).toContainText(`Bisi Ade · ${people[0]!.staff}`);
  await expect(card).toContainText(`Tunde Bakare · ${people[1]!.staff}`);

  const before = await admin.from("workers").select("id, department_id").in("id", ids);
  expect(before.data!.every((w) => w.department_id === null)).toBe(true);

  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(card.getByTestId("lira-card-state")).toHaveText("Department changed for 2 people.", {
    timeout: 20_000,
  });

  const after = await admin.from("workers").select("id, department_id").in("id", ids);
  const moved = Object.fromEntries(after.data!.map((w) => [w.id, w.department_id]));
  expect(moved[ids[0]!]).toBe(department.data.id);
  expect(moved[ids[1]!]).toBe(department.data.id);
  // The other Bisi Ade was never named: unchanged.
  expect(moved[ids[2]!]).toBeNull();

  const { data: audit } = await admin
    .from("audit_log")
    .select("entity_id, channel, actor_id")
    .eq("organisation_id", owner.orgId)
    .eq("action", "people.department_changed");
  expect(audit!.map((r) => r.entity_id).sort()).toEqual([ids[0], ids[1]].sort());
  for (const row of audit!) {
    expect(row.channel).toBe("lira");
    expect(row.actor_id).toBe(hr.userId);
  }
});
