/**
 * Slice L2.21 S.1: Lira for crew supervisors in the worker app, at 390px. A worker who
 * supervises a crew, in a company with Lira on, sees Ask Lira on home and on My team and asks a
 * question through the scripted test model (src/server/lira/test-model.ts). Offline the sheet
 * says Lira needs a connection and links to Clock in crew. A crew member who supervises nobody
 * sees no entry, and nor does a supervisor with no model connected.
 *
 * The flag is on by default; LIRA_SUPERVISORS=1 is also set for the test build in playwright.config.ts. The caps,
 * the crew and the card audiences are checked by tests/rls/lira-supervisor.test.ts.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";

import { adminClient, anonClient } from "../rls/helpers/supabase";
import { NEEDS_SUPABASE, createOwner, supabaseReady, uniqueSuffix } from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const PIN = "482913";
const PORT = Number(process.env.PORT ?? 3000);
const BASE = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${PORT}`;

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function setup() {
  const owner = await createOwner("lira-sup", `Lira Supervisor Co ${uniqueSuffix()}`);
  const admin = adminClient();
  const on = await admin.from("organisations").update({ lira_enabled: true }).eq("id", owner.orgId);
  if (on.error) throw new Error(on.error.message);
  const ownerClient = anonClient();
  await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });

  const addWorker = async (first: string, last: string, lineManager: string | null) => {
    const { data, error } = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        employment_type: "permanent",
        start_date: "2024-03-03",
        staff_id: `LS-${randomUUID().slice(0, 6)}`,
        first_name: first,
        last_name: last,
        line_manager_worker_id: lineManager,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return data.id;
  };
  const supervisor = await addWorker("Kola", "Adebayo", null);
  const crew = await addWorker("Musa", "Ibrahim", supervisor);
  const invites = await ownerClient.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [supervisor, crew],
    p_sent_via: "print",
  });
  if (invites.error) throw new Error(invites.error.message);
  const tokenOf = (id: string) => invites.data!.find((i) => i.invite_worker_id === id)!.token;
  return { supervisorToken: tokenOf(supervisor), crewToken: tokenOf(crew) };
}

async function signIn(browser: Browser, testInfo: TestInfo, token: string, testModel: boolean) {
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 390, height: 844 },
  });
  if (testModel) {
    await context.addCookies([{ name: "metalira-lira-test-model", value: "1", url: BASE }]);
  }
  const page = await context.newPage();
  await page.goto(`/m/invite/${token}`);
  await page.getByLabel("New PIN").fill(PIN);
  await page.getByLabel("Type the PIN again").fill(PIN);
  await page.getByRole("checkbox", { name: /I have read this/ }).check();
  await page.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(page).toHaveURL(/\/m$/, { timeout: 15_000 });
  return { context, page };
}

test("a supervisor asks Lira from home and My team, and is told offline needs a connection", async ({
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390", "A phone screen.");
  test.setTimeout(180_000);
  const s = await setup();
  const { context, page } = await signIn(browser, testInfo, s.supervisorToken, true);

  // Home: the Ask Lira row sits above Approvals.
  const row = page.getByTestId("supervisor-lira-row");
  await expect(row).toBeVisible();
  await expect(page.getByTestId("approvals-row")).toBeVisible();
  await expectNoHorizontalScroll(page);

  await row.click();
  const panel = page.getByTestId("supervisor-lira-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Try one of these:")).toBeVisible();
  await panel
    .getByRole("textbox", { name: "Ask about your crew…" })
    .fill("Who is late and not in?");
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(panel.getByTestId("supervisor-lira-question")).toHaveText(
    /Who is late and not in\?/,
  );
  // The scripted model answers in words; nothing changes.
  await expect(panel.getByTestId("supervisor-lira-answer").first()).toContainText("Test model", {
    timeout: 20_000,
  });
  await expectNoHorizontalScroll(page);
  await page.keyboard.press("Escape");

  // My team: the header button opens the same sheet.
  await page.goto("/m/team");
  await expect(page.getByRole("heading", { level: 1, name: "My team" })).toBeVisible();
  await page.getByTestId("supervisor-lira-button").click();
  await expect(page.getByTestId("supervisor-lira-panel")).toBeVisible();
  await page.keyboard.press("Escape");

  // Offline: Lira needs a connection; Clock in crew still works offline. Wait for the app to
  // see it is offline (its black banner) before opening the sheet.
  await expect(page.getByTestId("supervisor-lira-panel")).toHaveCount(0);
  await context.setOffline(true);
  await expect(page.getByTestId("offline-banner")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("supervisor-lira-button").click();
  const offline = page.getByTestId("supervisor-lira-offline");
  await expect(offline).toBeVisible();
  await expect(offline).toContainText("Lira needs a connection.");
  await expect(offline.locator('a[href="/m/crew"]')).toHaveText("Open Clock in crew");
  await expect(page.getByRole("textbox", { name: "Ask about your crew…" })).toHaveCount(0);
  await context.setOffline(false);
  await context.close();
});

test("a crew member who supervises nobody sees no Ask Lira, nor does a supervisor with no model", async ({
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390", "A phone screen.");
  test.setTimeout(180_000);
  const s = await setup();

  const member = await signIn(browser, testInfo, s.crewToken, true);
  await expect(member.page.getByTestId("supervisor-lira-row")).toHaveCount(0);
  await expect(member.page.getByTestId("approvals-row")).toHaveCount(0);
  await member.context.close();

  // No model connected (the test build has no key, and this browser has no test cookie).
  const supervisor = await signIn(browser, testInfo, s.supervisorToken, false);
  await expect(supervisor.page.getByTestId("approvals-row")).toBeVisible();
  await expect(supervisor.page.getByTestId("supervisor-lira-row")).toHaveCount(0);
  await supervisor.context.close();
});
