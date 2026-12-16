/**
 * Slice GS.1, Sign in with Google (docs/GOOGLE_SIGN_IN.md). Google is never called: the specs check
 * the button and its link target only.
 * - Switch off (the default build): no "Continue with Google" anywhere, and the start route refuses;
 *   the callback (slice GS.2, our own Google step) refuses a return without its flow cookie.
 * - Switch on (the test cookie, CI only, as the maintenance page's spec): the button on sign-in,
 *   sign-up and the team invite page, never on the worker app's or the admin portal's sign-in;
 *   Settings > Your account lists the ways in.
 */
import { expect, test } from "@playwright/test";

import { anonClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueEmail,
  uniqueSuffix,
} from "./helpers/auth";

const GOOGLE_COOKIE = "ml_google_test";
const google = (page: import("@playwright/test").Page) =>
  page.getByRole("link", { name: "Continue with Google" });

test.describe("switch off", () => {
  test("no Google button on any sign-in page, and the start route refuses", async ({ page }) => {
    for (const path of ["/sign-in", "/sign-up", "/m/sign-in", "/admin/sign-in"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await expect(google(page)).toHaveCount(0);
    }
    await page.goto("/auth/google?intent=sign-in");
    await expect(page).toHaveURL(/\/sign-in\?error=google_off$/);
    await expect(page.getByText("Sign in with Google isn't available.")).toBeVisible();
  });

  test("the callback refuses a return with no flow cookie (slice GS.2)", async ({ page }) => {
    await page.goto(`/auth/google/callback?state=${"A".repeat(43)}&code=not-a-code`);
    await expect(page).toHaveURL(/\/sign-in\?error=google_failed$/);
    await expect(page.getByText("Google sign-in didn't finish.")).toBeVisible();
  });
});

test.describe("switch on", () => {
  test.skip(process.env.CI !== "true", "The test cookie works only on CI (CI=true).");
  test.skip(!supabaseReady, NEEDS_SUPABASE);

  test.beforeEach(async ({ context, baseURL }) => {
    await context.addCookies([
      { name: GOOGLE_COOKIE, value: "on", domain: new URL(baseURL!).hostname, path: "/" },
    ]);
  });

  test("the start route still refuses without the server-only OAuth client (slice GS.2)", async ({
    page,
  }) => {
    // The test build has no GOOGLE_OAUTH_CLIENT_* values, so Google is never called.
    await page.goto("/auth/google?intent=sign-in");
    await expect(page).toHaveURL(/\/sign-in\?error=google_off$/);
  });

  test("sign-in, sign-up and a team invite offer Google; the worker app and admin portal don't", async ({
    page,
  }) => {
    await page.goto("/sign-in");
    await expect(google(page)).toHaveAttribute("href", "/auth/google?intent=sign-in");
    await page.goto(`/sign-in?next=${encodeURIComponent("/app/people")}`);
    await expect(google(page)).toHaveAttribute(
      "href",
      `/auth/google?intent=sign-in&next=${encodeURIComponent("/app/people")}`,
    );
    await page.goto("/sign-up");
    await expect(google(page)).toHaveAttribute("href", "/auth/google?intent=sign-up");
    for (const path of ["/m/sign-in", "/admin/sign-in"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await expect(google(page)).toHaveCount(0);
    }

    const owner = await createOwner("gs1-owner", `GS1 Guards ${uniqueSuffix()}`);
    const client = anonClient();
    await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
    const { data: token, error } = await client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: uniqueEmail("gs1-invitee"),
      p_role: "admin",
    });
    expect(error).toBeNull();
    const join = `/join/${token}`;
    await page.goto(join);
    await expect(google(page)).toHaveAttribute(
      "href",
      `/auth/google?intent=join&next=${encodeURIComponent(join)}`,
    );
    // A Google sign-in with another address comes back here, signed out, with the reason.
    await page.goto(`${join}?error=google_email`);
    await expect(page.getByText("This invite is for a different email address")).toBeVisible();
  });

  test("Settings > Your account lists password, Google and email link", async ({ page }) => {
    test.setTimeout(90_000);
    const owner = await createOwner("gs1-account", `GS1 Account ${uniqueSuffix()}`);
    await signInViaUi(page, owner.email, owner.password);
    await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Your account" }).click();
    await expect(page).toHaveURL(/\/app\/settings\/account$/);
    await expect(page.getByRole("heading", { name: "Ways you sign in" })).toBeVisible();
    await expect(page.getByTestId("sign-in-way-password")).toContainText("Set.");
    await expect(page.getByRole("textbox", { name: "Current password" })).toBeVisible();
    await expect(page.getByTestId("sign-in-way-google")).toContainText("Not linked");
    // Manual linking is off (independent review L1): linking is a Google sign-in, explained here.
    await expect(page.getByTestId("sign-in-way-google")).toContainText(
      "choose Continue with Google once",
    );
    await expect(page.getByRole("button", { name: "Link Google" })).toHaveCount(0);
    await expect(page.getByTestId("sign-in-way-email-link")).toContainText("Always on");
  });
});
