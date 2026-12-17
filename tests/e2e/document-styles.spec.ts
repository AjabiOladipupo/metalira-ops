/**
 * Slice PDF.1 (owner, 17 Dec 2026): Settings > Documents and PDFs, at 390px and 1440px.
 * - The owner picks Bold header and a Main colour, sees the preview change, sees a colour that
 *   can't be read refused with a suggested shade, saves, and opens a real sample invoice PDF in
 *   the chosen style; "Reset to Metalira defaults" goes back to Classic.
 * - An admin of the same company sees the style read-only (no form, no Save).
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient, pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("the owner changes the style and colours, sees the preview and a sample PDF", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const owner = await createOwner("pdf-style-owner", `Adebayo FS ${uniqueSuffix()}`);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  await page.goto("/app/settings");
  await page.getByRole("link", { name: /Documents and PDFs/ }).click();
  await expect(page.getByRole("heading", { name: "Documents and PDFs", level: 1 })).toBeVisible();
  const form = page.getByTestId("document-style-form");
  await expect(form).toBeVisible();
  // Classic and Metalira's colours until someone picks.
  await expect(page.getByRole("radio", { name: /Classic/ })).toBeChecked();
  const main = page.getByRole("textbox", { name: "Main", exact: true });
  await expect(main).toHaveValue("#0A0A0A");
  const preview = page.getByRole("img", { name: /Sample invoice in Classic/ });
  await expect(preview).toBeVisible();
  await noSideScroll(page);

  // Bold header, a teal Main.
  await page.getByText("Bold header", { exact: true }).click();
  await expect(page.getByRole("radio", { name: /Bold header/ })).toBeChecked();
  await main.fill("#0F4C5C");
  await expect(
    page.getByRole("img", { name: /Sample invoice in Bold header with Main #0F4C5C/ }),
  ).toBeVisible();
  await expect(page.getByText(/White text on it, \d+\.\d to 1/).first()).toBeVisible();

  // An Accent too light for the total is refused, with a shade to use instead.
  const accent = page.getByRole("textbox", { name: "Accent", exact: true });
  await accent.fill("#FFFF00");
  await expect(page.getByText(/too light to read there/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.getByRole("button", { name: /^Use #/ }).click();
  await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();
  await accent.fill("#C2410C");

  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Saved. New PDFs use Bold header");
  await noSideScroll(page);

  // Stored as a version for the company.
  const admin = adminClient();
  const { data } = await admin
    .from("company_document_styles")
    .select("style, main_colour, accent_colour")
    .eq("organisation_id", owner.orgId);
  expect(data).toEqual([{ style: "bold", main_colour: "#0F4C5C", accent_colour: "#C2410C" }]);

  // The real sample PDF, made on the server in the chosen style.
  const href = await page
    .getByRole("link", { name: "Open a sample invoice PDF" })
    .getAttribute("href");
  expect(href).toContain("style=bold");
  const response = await page.request.get(href!);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("application/pdf");
  expect((await response.body()).subarray(0, 5).toString("latin1")).toBe("%PDF-");

  // Back to Metalira's defaults.
  await page.reload();
  await expect(page.getByRole("radio", { name: /Bold header/ })).toBeChecked();
  await page.getByRole("button", { name: "Reset to Metalira defaults" }).click();
  await expect(page.getByRole("status")).toContainText("Reset.");
  await page.reload();
  await expect(page.getByRole("radio", { name: /Classic/ })).toBeChecked();
  await expect(main).toHaveValue("#0A0A0A");
});

test("an admin sees the company's PDF style read-only", async ({ page }) => {
  test.setTimeout(120_000);
  const owner = await createOwner("pdf-style-owner2", `Kola Guarding ${uniqueSuffix()}`);
  // Only set_company_document_style writes the table; seed the owner's choice as the table owner.
  const db = await pgClient();
  try {
    await db.query(
      `insert into public.company_document_styles
         (organisation_id, style, main_colour, accent_colour, soft_colour, set_by)
       values ($1, 'minimal', '#0F4C5C', '#C2410C', '#EEF6F4', $2)`,
      [owner.orgId, owner.userId],
    );
  } finally {
    await db.end();
  }
  const companyAdmin = await createAccount("pdf-style-admin");
  await addMembership(owner.orgId, companyAdmin.userId, "admin");
  await signInViaUi(page, companyAdmin.email, companyAdmin.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  await page.goto("/app/settings/documents");
  await expect(page.getByRole("heading", { name: "Documents and PDFs", level: 1 })).toBeVisible();
  const view = page.getByTestId("document-style-readonly");
  await expect(view).toBeVisible();
  await expect(view).toContainText("Modern minimal");
  await expect(view).toContainText("#0F4C5C");
  await expect(view).toContainText("Only an owner or a super admin can change");
  await expect(page.getByTestId("document-style-form")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
  await noSideScroll(page);
});
