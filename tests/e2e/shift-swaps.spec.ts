/**
 * Slice 3.1: shift swaps, against the production build. A manager switches them on, one worker offers a
 * shift in the worker app, another asks for it, the owner approves, and both rotas change. 390 and 1440.
 */
import { expect, test, type Browser, type Page } from "@playwright/test";

import { adminClient, anonClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

const PIN = "583104";
const SHOTS = process.env.SHIFT_SWAP_SHOTS;

/** The Monday after next in Lagos. */
function monday(): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 15 - (date.getUTCDay() || 7));
  return date.toISOString().slice(0, 10);
}

async function setUp() {
  const suffix = uniqueSuffix();
  const admin = adminClient();
  const owner = await createOwner("swaps", `Swap Co ${suffix}`);
  const ownerClient = anonClient();
  await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const ok = <T>(result: { data: T; error: { message: string } | null }): NonNullable<T> => {
    if (result.error) throw new Error(result.error.message);
    return result.data as NonNullable<T>;
  };
  const clientId = ok(
    await ownerClient.rpc("create_client", {
      p_organisation_id: owner.orgId,
      p_name: "Coastline Logistics",
      p_contact_name: "Ngozi Eze",
      p_contact_email: `ops-${suffix}@coastline.example`,
    }),
  );
  const site = ok(
    await admin
      .from("sites")
      .insert({
        organisation_id: owner.orgId,
        client_id: clientId,
        name: "Apapa Warehouse",
        centre: "SRID=4326;POINT(3.3611 6.4474)",
        radius_m: 100,
      } as never)
      .select("id")
      .single(),
  );
  const workers: { id: string; invite: string }[] = [];
  for (const [i, [first, last]] of [
    ["Ibrahim", "Sani"],
    ["Musa", "Bello"],
  ].entries()) {
    const worker = ok(
      await admin
        .from("workers")
        .insert({
          organisation_id: owner.orgId,
          employment_type: "permanent",
          start_date: "2024-03-03",
          staff_id: `SW-${i}${suffix.slice(0, 3)}`,
          first_name: first!,
          last_name: last!,
        })
        .select("id")
        .single(),
    );
    ok(
      await admin
        .from("worker_assignments")
        .insert({
          organisation_id: owner.orgId,
          worker_id: worker.id,
          site_id: site.id,
          effective_from: "2024-03-03",
        })
        .select("id"),
    );
    const invite = ok(
      await ownerClient.rpc("create_worker_invites", {
        p_organisation_id: owner.orgId,
        p_worker_ids: [worker.id],
        p_sent_via: "print",
      }),
    );
    workers.push({ id: worker.id, invite: invite[0]!.token });
  }
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
  const contractId = ok(
    await ownerClient.rpc("create_contract", {
      p_organisation_id: owner.orgId,
      p_contract: {
        client_id: clientId,
        name: "Guarding",
        type: "manned_post",
        start_date: today,
      },
      p_site_ids: [site.id],
    }),
  );
  ok(
    await ownerClient.rpc("save_draft_rate_card", {
      p_organisation_id: owner.orgId,
      p_contract_id: contractId,
      p_effective_from: today,
      p_lines: [{ role: "Guard", band: "Day", unit: "shift", rate_kobo: "1250000" }],
    }),
  );
  ok(
    await ownerClient
      .from("headcount_requirements")
      .insert({
        organisation_id: owner.orgId,
        contract_id: contractId,
        site_id: site.id,
        role: "Guard",
        unit: "shift",
        days_of_week: [1, 2, 3, 4, 5, 6, 7],
        required_count: 1,
        post_name: "Gate A",
        band: "Day",
        start_time: "06:00",
        end_time: "18:00",
      } as never)
      .select("id"),
  );
  ok(
    await ownerClient.rpc("activate_contract", {
      p_organisation_id: owner.orgId,
      p_contract_id: contractId,
      p_send_welcome: false,
    }),
  );
  const post = ok(await admin.from("posts").select("id").eq("contract_id", contractId).single());
  ok(
    await ownerClient.rpc("assign_worker_to_shift", {
      p_organisation_id: owner.orgId,
      p_post_id: post.id,
      p_shift_date: monday(),
      p_worker_id: workers[0]!.id,
    }),
  );
  // A second shift each, the next two days, for the swap.
  for (const [i, days] of [
    [0, 1],
    [1, 2],
  ] as const) {
    const day = new Date(`${monday()}T12:00:00Z`);
    day.setUTCDate(day.getUTCDate() + days);
    ok(
      await ownerClient.rpc("assign_worker_to_shift", {
        p_organisation_id: owner.orgId,
        p_post_id: post.id,
        p_shift_date: day.toISOString().slice(0, 10),
        p_worker_id: workers[i]!.id,
      }),
    );
  }
  ok(
    await ownerClient.rpc("publish_roster", {
      p_organisation_id: owner.orgId,
      p_site_id: site.id,
      p_week_start: monday(),
    }),
  );
  const open = new Date(`${monday()}T12:00:00Z`);
  open.setUTCDate(open.getUTCDate() + 3);
  return { owner, workers, openDay: open.toISOString().slice(0, 10) };
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.screenshot({
    path: `${SHOTS}/${name}-${page.viewportSize()!.width}.png`,
    fullPage: true,
  });
}

async function workerPage(
  browser: Browser,
  baseURL: string | undefined,
  viewport: { width: number; height: number },
  invite: string,
) {
  const context = await browser.newContext({ baseURL, viewport });
  const page = await context.newPage();
  await page.goto(`/m/invite/${invite}`);
  await page.getByLabel("New PIN").fill(PIN);
  await page.getByLabel("Type the PIN again").fill(PIN);
  await page.getByRole("checkbox", { name: /I have read this/ }).check();
  await page.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(page).toHaveURL(/\/m$/, { timeout: 15_000 });
  return { context, page };
}

test.describe("shift swaps", () => {
  test.skip(!supabaseReady, NEEDS_SUPABASE);

  test("a give away, a swap and an open shift, each approved by the owner", async ({
    browser,
    page,
    baseURL,
    viewport,
  }) => {
    test.setTimeout(240_000);
    const { owner, workers, openDay } = await setUp();

    await signInViaUi(page, owner.email, owner.password);
    await expect(page).toHaveURL(/\/app/, { timeout: 15_000 });
    await page.goto("/app/roster/swaps");
    await expect(page.getByTestId("swaps-off")).toBeVisible();
    await page.getByLabel("Shift swaps and open shifts").selectOption("on");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByTestId("swaps-empty")).toBeVisible();

    const ibrahim = await workerPage(browser, baseURL, viewport!, workers[0]!.invite);
    await ibrahim.page.goto("/m/shifts");
    await ibrahim.page.getByRole("link", { name: "Swaps and open shifts" }).click();
    const mine = ibrahim.page.getByTestId("swaps-mine").getByRole("listitem");
    await mine.first().getByRole("button", { name: "Give it away" }).click();
    await expect(ibrahim.page.getByRole("button", { name: "Take it back" })).toBeVisible();

    const musa = await workerPage(browser, baseURL, viewport!, workers[1]!.invite);
    await musa.page.goto("/m/swaps");
    await musa.page.getByRole("button", { name: "Ask for this shift" }).click();
    await expect(musa.page.getByText("Waiting for a manager")).toBeVisible();
    await shot(musa.page, "worker-asked");
    await ibrahim.page.reload();
    await expect(ibrahim.page.getByText("Musa Bello asked. Waiting for a manager.")).toBeVisible();
    await shot(ibrahim.page, "worker-offered");

    await page.goto("/app/roster/swaps");
    await expect(page.getByText("Musa Bello asked")).toBeVisible();
    await shot(page, "manager-request");
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByTestId("swaps-empty")).toBeVisible();

    // Musa has two shifts now, Ibrahim one. (Read here: My shifts stops two weeks ahead.)
    await musa.page.goto("/m/swaps");
    await expect(musa.page.getByTestId("swaps-mine").getByRole("listitem")).toHaveCount(2);
    await ibrahim.page.goto("/m/swaps");
    await expect(mine).toHaveCount(1);

    // Swap: Ibrahim offers, Musa puts up one of his, Ibrahim accepts.
    await mine.first().getByRole("button", { name: "Swap it" }).click();
    await expect(ibrahim.page.getByRole("button", { name: "Take it back" })).toBeVisible();
    await musa.page.goto("/m/swaps");
    await musa.page.getByRole("link", { name: "Offer a shift in return" }).click();
    await musa.page
      .getByTestId("swaps-available")
      .getByRole("button", { name: /Apapa Warehouse/ })
      .first()
      .click();
    await expect(musa.page.getByText("Waiting for your colleague to say yes")).toBeVisible();
    await ibrahim.page.reload();
    await ibrahim.page.getByRole("button", { name: "Accept" }).click();
    await expect(ibrahim.page.getByText("Waiting for a manager.")).toBeVisible();
    await page.goto("/app/roster/swaps");
    await expect(page.getByText("In return for")).toBeVisible();
    await shot(page, "manager-swap");
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByTestId("swaps-empty")).toBeVisible();

    // Open shift: the owner posts it, Ibrahim asks, the owner approves.
    await page.getByLabel("Post", { exact: true }).selectOption({ index: 1 });
    await page.getByLabel("Day", { exact: true }).fill(openDay);
    await page.getByRole("button", { name: "Post open shift" }).click();
    await expect(page.getByTestId("swap-offer")).toContainText("Open shift");
    await ibrahim.page.goto("/m/swaps");
    await ibrahim.page.getByRole("button", { name: "Ask for this shift" }).click();
    await expect(ibrahim.page.getByText("Waiting for a manager")).toBeVisible();
    await page.reload();
    await shot(page, "manager-open");
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByTestId("swaps-empty")).toBeVisible();
    await ibrahim.page.goto("/m/swaps");
    await expect(mine).toHaveCount(2);

    await ibrahim.context.close();
    await musa.context.close();
  });
});
