import { expect, test, type Page } from "@playwright/test";

import { adminClient, pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

/**
 * Slice 11.6 (docs/PHASE_11.md "11.6"): the industry starter kits are guidance only. Home's
 * checklist offers the company's one-page example setup in Help; nothing is added to the company.
 */

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function seedAnswers(orgId: string, userId: string, industry: string) {
  const db = await pgClient();
  try {
    await db.query(
      `insert into public.company_setup_answers
         (organisation_id, industry, staff_band, sends_invoices, runs_payroll, created_by)
       values ($1, $2, '11_50', true, true, $3)`,
      [orgId, industry, userId],
    );
  } finally {
    await db.end();
  }
}

const KITS = [
  {
    industry: "security",
    title: "Set up a security company",
    slug: "set-up-a-security-company",
    example: "Gate A night",
  },
  {
    industry: "cleaning",
    title: "Set up a cleaning company",
    slug: "set-up-a-cleaning-company",
    example: "Washrooms evening",
  },
  {
    industry: "facility",
    title: "Set up a facility management company",
    slug: "set-up-a-facility-management-company",
    example: "Generator and plant check",
  },
  {
    industry: "charity",
    title: "Set up a charity or NGO",
    slug: "set-up-a-charity",
    example: "Food parcels",
  },
  { industry: "retail", title: "Set up a shop", slug: "set-up-a-shop", example: "Till afternoon" },
  {
    industry: "factory",
    title: "Set up a factory",
    slug: "set-up-a-factory",
    example: "Packing line night",
  },
] as const;

for (const kit of KITS) {
  test(`a ${kit.industry} company is offered its example setup and nothing is added`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const owner = await createOwner(`kit-${kit.industry}`, `Kit Co ${uniqueSuffix()}`);
    await seedAnswers(owner.orgId, owner.userId, kit.industry);
    await signInViaUi(page, owner.email, owner.password);
    await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

    const checklist = page.getByTestId("setup-checklist");
    await expect(checklist.getByTestId("setup-checklist-count")).toHaveText("1 of 7 done");
    const guide = checklist.getByTestId("setup-guide");
    await expect(guide).toContainText("An example setup for your company");
    await expectNoHorizontalScroll(page);

    await guide.getByRole("link", { name: kit.title }).click();
    await expect(page).toHaveURL(new RegExp(`/app/help/${kit.slug}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(kit.title);
    await expect(page.getByText(kit.example, { exact: false }).first()).toBeVisible();
    await expectNoHorizontalScroll(page);

    // Guidance only: no site, post, shift, client or cost category was made by it.
    const admin = adminClient();
    for (const table of ["sites", "clients", "posts", "shifts", "cost_categories"] as const) {
      const rows = await admin
        .from(table)
        .select("id", { count: "exact", head: true })
        .eq("organisation_id", owner.orgId);
      expect(rows.error, table).toBeNull();
      if (table === "sites") {
        // Only a Head office or office the company already had, never an example name.
        const names = await admin.from("sites").select("name").eq("organisation_id", owner.orgId);
        for (const row of names.data ?? []) {
          expect([
            "Apapa Warehouse",
            "Ikoyi Office Block",
            "Lekki Gardens Estate",
            "Surulere centre",
            "Abeokuta branch",
            "Sagamu plant",
          ]).not.toContain(row.name);
        }
      } else {
        expect(rows.count, table).toBe(0);
      }
    }
  });
}

test("an Other company is offered no example setup", async ({ page }) => {
  test.setTimeout(120_000);
  const owner = await createOwner("kit-other", `Kit Other ${uniqueSuffix()}`);
  await seedAnswers(owner.orgId, owner.userId, "other");
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  await expect(page.getByTestId("setup-checklist")).toBeVisible();
  await expect(page.getByTestId("setup-guide")).toHaveCount(0);
});
