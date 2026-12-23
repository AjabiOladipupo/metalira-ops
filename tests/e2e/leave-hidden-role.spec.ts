/**
 * A custom HR role that hides Leave (docs/ROLES.md "Roles that hide Leave"), at 390px and 1440px: a
 * person's page shows the Leave part for the holder's own team only, and the role's form says who is
 * left to decide leave.
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient, anonClient } from "../rls/helpers/supabase";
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

const NAV = { timeout: 20_000 };
const seen = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });

test("a role that hides Leave sees its own team's leave on a person's page, and nobody else's", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const owner = await createOwner("hide-leave", `Hide Leave ${uniqueSuffix()}`);
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const role = await client.rpc("create_custom_role", {
    p_organisation_id: owner.orgId,
    p_name: "People desk",
    p_packs: ["hr"],
    p_areas: ["people", "team", "settings"],
  });
  expect(role.error).toBeNull();
  const desk = await createAccount("hide-leave-desk", "Bola Adeyemi");
  await addMembership(owner.orgId, desk.userId, "hr");
  const membership = await adminClient()
    .from("memberships")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("user_id", desk.userId)
    .single();
  const moved = await client.rpc("change_member_role", {
    p_organisation_id: owner.orgId,
    p_membership_id: membership.data!.id,
    p_role: "custom",
    p_custom_role_id: role.data!,
  });
  expect(moved.error).toBeNull();
  const worker = async (first: string, manager: string | null) => {
    const { data, error } = await adminClient()
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        employment_type: "permanent",
        start_date: "2024-03-03",
        staff_id: `HL-${uniqueSuffix().slice(0, 5)}`,
        first_name: first,
        last_name: "Ade",
        line_manager_membership_id: manager,
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    return data!.id;
  };
  const [mine, other] = [await worker("Musa", membership.data!.id), await worker("Chidi", null)];

  await signInViaUi(page, desk.email, desk.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto(`/app/people/${mine}?tab=time`);
  await expect(seen(page, "hr-file-leave")).toBeVisible(NAV);
  await page.goto(`/app/people/${other}?tab=time`);
  await expect(page.getByRole("heading", { name: /Chidi/ }).first()).toBeVisible(NAV);
  await expect(seen(page, "person-tab-time")).toBeVisible(NAV);
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("hr-file-leave")).toHaveCount(0);
  await page.goto(`/app/people/${other}?tab=more`);
  await expect(page.getByRole("region", { name: "HR file" })).toBeVisible(NAV);
  await expect(page.getByTestId("hr-file-leave")).toHaveCount(0);

  const context = await browser.newContext({ baseURL, viewport: page.viewportSize() ?? undefined });
  try {
    const owners = await context.newPage();
    await signInViaUi(owners, owner.email, owner.password);
    await expect(owners).toHaveURL(/\/app/, NAV);
    await owners.goto("/app/settings/team");
    const row = seen(owners, "custom-role").filter({ hasText: "People desk" });
    await expect(async () => {
      await row.getByRole("button", { name: "Edit" }).click({ timeout: 2_000 });
      await expect(seen(owners, "custom-role-stranded")).toContainText(
        "decides only its own team's leave",
        { timeout: 3_000 },
      );
    }).toPass(NAV);
    await expect(seen(owners, "custom-role-stranded")).toContainText(
      "nobody could decide the owner's own",
    );
    // Another person in HR who decides leave: removing them says who is left, and stops nothing.
    const second = await createAccount("hide-leave-hr", "Ngozi Eze");
    await addMembership(owner.orgId, second.userId, "hr");
    await owners.goto("/app/settings/team");
    const ngozi = owners.getByRole("listitem", { name: "Ngozi Eze" }).filter({ visible: true });
    await expect(ngozi).toBeVisible(NAV);
    await expect(ngozi.getByTestId("team-leave-left")).toHaveCount(0);
    await expect(async () => {
      await ngozi
        .getByLabel("Role", { exact: true })
        .selectOption({ label: "People desk" }, { timeout: 2_000 });
      await expect(ngozi.getByTestId("team-leave-left")).toContainText(
        "Nobody else in HR is left",
        { timeout: 2_000 },
      );
    }).toPass(NAV);
    await ngozi.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(
      ngozi.getByRole("form", { name: "Remove Ngozi Eze" }).getByTestId("team-leave-left"),
    ).toContainText("the owner decides it");
    const overflow = await owners.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  } finally {
    await context.close();
  }
});
