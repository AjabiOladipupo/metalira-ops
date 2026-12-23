/**
 * Slice 12.8 (docs/PHASE_12.md "What a refused form keeps"): a refusal used to put ticks and choices
 * back to how the form was first drawn, and the next save sent those. Two of the worst: a contract got
 * every site back, and a role that hid Payroll showed it again. The posts form and a person's branch
 * are in own-premises-walks.spec.ts; the helper and the rule for every form in
 * tests/unit/keep-form.test.ts.
 */
import { expect, test } from "@playwright/test";

import { adminClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 20_000 };

test("a refused contract keeps its sites, type and billing as chosen", async ({ page }) => {
  test.setTimeout(120_000);
  const admin = adminClient();
  const owner = await createOwner("kept-contract", `Kola Guarding ${uniqueSuffix()}`);
  const { data: clientId, error } = await admin.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: "Coastline Logistics",
    p_contact_email: "accounts@coastline.example",
    p_site_name: "Apapa Warehouse 3",
  });
  expect(error).toBeNull();
  const second = await admin
    .from("sites")
    .insert({ organisation_id: owner.orgId, client_id: clientId!, name: "Tin Can Yard" } as never);
  expect(second.error).toBeNull();
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  await page.goto(`/app/clients/${clientId}/contracts/new`);

  const form = page.getByRole("form", { name: "Add contract" });
  const yard = form.getByRole("checkbox", { name: "Tin Can Yard" });
  const warehouse = form.getByRole("checkbox", { name: "Apapa Warehouse 3" });
  const often = form.getByLabel("Invoice", { exact: true });
  await warehouse.check();
  await yard.uncheck();
  const chosen = await often.locator("option").last().getAttribute("value");
  await often.selectOption(chosen!);
  await form.getByRole("button", { name: "Add contract" }).click();
  await expect(form.getByRole("textbox", { name: "Contract name" })).toHaveAttribute(
    "aria-invalid",
    "true",
    NAV,
  );
  await expect(yard).not.toBeChecked();
  await expect(warehouse).toBeChecked();
  await expect(often).toHaveValue(chosen!);

  await form.getByRole("textbox", { name: "Contract name" }).fill("Coastline guarding");
  await form.getByRole("button", { name: "Add contract" }).click();
  await expect(page).toHaveURL(/\/contracts\/[0-9a-f-]{36}\?tab=rates$/, NAV);
  const saved = await admin
    .from("contracts")
    .select("billing_frequency, contract_sites(sites(name))")
    .eq("organisation_id", owner.orgId)
    .single();
  expect(saved.error).toBeNull();
  expect(saved.data).toMatchObject({
    billing_frequency: chosen,
    contract_sites: [{ sites: { name: "Apapa Warehouse 3" } }],
  });
});

test("a refused role keeps what it can do and the parts it hides", async ({ page }) => {
  test.setTimeout(120_000);
  const owner = await createOwner("kept-role", `Kept Roles ${uniqueSuffix()}`);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  await page.goto("/app/settings/team");
  const form = page.getByRole("form", { name: "Create a role" });
  const finance = form.getByRole("checkbox", { name: "Finance", exact: true });
  const payroll = form.getByRole("checkbox", { name: "Payroll", exact: true });
  // A built-in role's name is refused.
  await form.getByLabel("Role name").fill("Finance");
  await finance.check();
  await payroll.uncheck();
  await form.getByRole("button", { name: "Create role" }).click();
  await expect(form.getByLabel("Role name")).toHaveAttribute("aria-invalid", "true", NAV);
  await expect(finance).toBeChecked();
  await expect(payroll).not.toBeChecked();

  await form.getByLabel("Role name").fill("Invoice clerk");
  await form.getByRole("button", { name: "Create role" }).click();
  await expect(form.getByRole("status")).toBeVisible(NAV);
  const role = await adminClient()
    .from("custom_roles")
    .select("packs, areas")
    .eq("organisation_id", owner.orgId)
    .single();
  expect(role.data!.packs).toEqual(["finance"]);
  expect(role.data!.areas).not.toContain("payroll");
  // Made: the form starts again.
  await expect(finance).not.toBeChecked();
  await expect(payroll).toBeChecked();
});
