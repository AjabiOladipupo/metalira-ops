/**
 * Slice L2.21 S.2: a crew supervisor's Lira cards in the worker app, at 390px, through the
 * scripted test model (src/server/lira/test-model.ts: "propose <capability> <JSON input>").
 * - Clock in the crew: Confirm takes the phone's location; from outside the site the database
 *   refuses it and nothing is recorded; from inside, both crew members are clocked in by
 *   supervisor.
 * - Approve two crew days, reject another with a reason, and approve a leave request at step 1.
 * The checks behind each card are in tests/unit/lira/supervisor-cards.test.ts and
 * tests/rls/lira-supervisor.test.ts.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";

import type { Json } from "@/types/db";

import { adminClient, anonClient, pgClient } from "../rls/helpers/supabase";
import { NEEDS_SUPABASE, createOwner, supabaseReady, uniqueSuffix } from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const PIN = "482913";
const PIN_HASH = `s1$k1$${"A".repeat(22)}$${"B".repeat(43)}`;
const PORT = Number(process.env.PORT ?? 3000);
const BASE = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${PORT}`;
const CENTRE = { latitude: 6.4474, longitude: 3.3611 };
// About 290 m north of the centre: well outside a 100 m fence.
const OUTSIDE = { latitude: 6.45, longitude: 3.3611 };
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

function lagosToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
}

function plus(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function nextMonday(today: string): string {
  const d = new Date(`${today}T00:00:00Z`);
  const dow = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
  d.setUTCDate(d.getUTCDate() + (8 - dow));
  return d.toISOString().slice(0, 10);
}

async function companyWithLira(label: string) {
  const suffix = uniqueSuffix();
  const owner = await createOwner(label, `Lira Crew Co ${suffix}`);
  const admin = adminClient();
  const on = await admin.from("organisations").update({ lira_enabled: true }).eq("id", owner.orgId);
  if (on.error) throw new Error(on.error.message);
  const ownerClient = anonClient();
  await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const client = await ownerClient.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: "Coastline Logistics",
    p_contact_name: "Ngozi Eze",
    p_contact_email: `ops-${suffix}@coastline.example`,
  });
  if (client.error) throw new Error(client.error.message);
  const site = await admin
    .from("sites")
    .insert({
      organisation_id: owner.orgId,
      client_id: client.data,
      name: "Apapa Warehouse 3",
      centre: `SRID=4326;POINT(${CENTRE.longitude} ${CENTRE.latitude})`,
      radius_m: 100,
    } as never)
    .select("id")
    .single();
  if (site.error) throw new Error(site.error.message);
  return { owner, ownerClient, admin, clientId: client.data!, siteId: site.data.id, suffix };
}

async function signIn(
  browser: Browser,
  testInfo: TestInfo,
  token: string,
  where: { latitude: number; longitude: number },
) {
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 390, height: 844 },
    geolocation: { ...where, accuracy: 10 },
    permissions: ["geolocation"],
  });
  await context.addCookies([{ name: "metalira-lira-test-model", value: "1", url: BASE }]);
  const page = await context.newPage();
  await page.goto(`/m/invite/${token}`);
  await page.getByLabel("New PIN").fill(PIN);
  await page.getByLabel("Type the PIN again").fill(PIN);
  await page.getByRole("checkbox", { name: /I have read this/ }).check();
  await page.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(page).toHaveURL(/\/m$/, { timeout: 15_000 });
  return { context, page };
}

/** Opens the sheet from home and asks; returns the newest card. */
async function ask(page: Page, question: string) {
  const panel = page.getByTestId("supervisor-lira-panel");
  if (!(await panel.isVisible())) {
    await page.goto("/m");
    await page.getByTestId("supervisor-lira-row").click();
  }
  await panel.getByRole("textbox", { name: "Ask about your crew…" }).fill(question);
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  const card = panel.getByTestId("lira-card").last();
  await expect(card).toBeVisible({ timeout: 20_000 });
  return card;
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("a supervisor clocks in the crew from inside the site, and is refused from outside", async ({
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390", "A phone screen.");
  test.setTimeout(240_000);
  const c = await companyWithLira("lira-sup-in");
  const today = lagosToday();
  const contract = await c.ownerClient.rpc("create_contract", {
    p_organisation_id: c.owner.orgId,
    p_contract: {
      client_id: c.clientId,
      name: "Crew guarding",
      type: "manned_post",
      start_date: today,
    } as Json,
    p_site_ids: [c.siteId],
  });
  if (contract.error) throw new Error(contract.error.message);
  const card = await c.ownerClient.rpc("save_draft_rate_card", {
    p_organisation_id: c.owner.orgId,
    p_contract_id: contract.data!,
    p_effective_from: today,
    p_lines: [{ role: "Guard", band: "Day", unit: "shift", rate_kobo: "1250000" }] as Json,
  });
  if (card.error) throw new Error(card.error.message);
  const headcount = await c.ownerClient.from("headcount_requirements").insert({
    organisation_id: c.owner.orgId,
    contract_id: contract.data!,
    site_id: c.siteId,
    role: "Guard",
    unit: "shift",
    days_of_week: EVERY_DAY,
    required_count: 3,
    post_name: "Floor crew",
    band: "Day",
    start_time: "00:00",
    end_time: "23:45",
  } as never);
  if (headcount.error) throw new Error(headcount.error.message);
  const live = await c.ownerClient.rpc("activate_contract", {
    p_organisation_id: c.owner.orgId,
    p_contract_id: contract.data!,
    p_send_welcome: false,
  });
  if (live.error) throw new Error(live.error.message);
  const post = await c.admin
    .from("posts")
    .select("id")
    .eq("contract_id", contract.data!)
    .eq("name", "Floor crew · Day")
    .single();
  if (post.error) throw new Error(post.error.message);

  const tag = c.suffix.slice(0, 4);
  const addWorker = async (first: string, last: string, staffId: string, manager?: string) => {
    const worker = await c.admin
      .from("workers")
      .insert({
        organisation_id: c.owner.orgId,
        employment_type: "permanent",
        start_date: "2024-03-03",
        staff_id: staffId,
        first_name: first,
        last_name: last,
        ...(manager ? { line_manager_worker_id: manager, supervisor_clock_in: true } : {}),
      })
      .select("id")
      .single();
    if (worker.error) throw new Error(worker.error.message);
    const assigned = await c.ownerClient.rpc("assign_worker_to_shift", {
      p_organisation_id: c.owner.orgId,
      p_post_id: post.data!.id,
      p_shift_date: today,
      p_worker_id: worker.data.id,
    });
    if (assigned.error) throw new Error(assigned.error.message);
    return worker.data.id;
  };
  const supervisor = await addWorker("Kola", "Adebayo", `SV-${tag}`);
  const crew = [
    await addWorker("Grace", "Okon", `CA-${tag}`, supervisor),
    await addWorker("Sani", "Garba", `CB-${tag}`, supervisor),
  ];
  const invite = await c.ownerClient.rpc("create_worker_invites", {
    p_organisation_id: c.owner.orgId,
    p_worker_ids: [supervisor],
    p_sent_via: "print",
  });
  if (invite.error) throw new Error(invite.error.message);

  const { context, page } = await signIn(browser, testInfo, invite.data![0]!.token, OUTSIDE);
  // The supervisor's own location consent (rule 9), on the clock screen.
  await page.goto("/m/clock");
  await page
    .getByTestId("consent-location")
    .getByRole("button", { name: "I have read this" })
    .click();
  await expect
    .poll(
      async () => {
        const { count } = await c.admin
          .from("worker_consents")
          .select("id", { count: "exact", head: true })
          .eq("worker_id", supervisor)
          .eq("kind", "location")
          .is("withdrawn_at", null);
        return count ?? 0;
      },
      { timeout: 15_000 },
    )
    .toBe(1);

  const outsideCard = await ask(page, "propose crew.lira_clock_in {}");
  await expect(outsideCard).toContainText("Clock in your crew");
  await expect(outsideCard).toContainText("Apapa Warehouse 3 (Coastline Logistics)");
  await expect(outsideCard).toContainText("Grace Okon");
  await expect(outsideCard).toContainText("Sani Garba");
  await expect(outsideCard.getByTestId("lira-card-location")).toHaveText(
    "Confirm takes your location now.",
  );
  await expectNoHorizontalScroll(page);
  await outsideCard.getByRole("button", { name: "Confirm" }).click();
  await expect(outsideCard.getByTestId("lira-card-state")).toHaveText(
    /^You are \d+ m outside the site\. Clock in from inside it\.$/,
    { timeout: 20_000 },
  );
  const none = await c.admin.from("punches").select("id").in("worker_id", crew);
  expect(none.data).toEqual([]);

  // Inside the site: a fresh card, and both are clocked in by supervisor.
  await context.setGeolocation({ ...CENTRE, accuracy: 10 });
  const insideCard = await ask(page, "propose crew.lira_clock_in {}");
  await insideCard.getByRole("button", { name: "Confirm" }).click();
  await expect(insideCard.getByTestId("lira-card-state")).toHaveText(
    "2 clocked in, by supervisor.",
    { timeout: 20_000 },
  );
  const punches = await c.admin
    .from("punches")
    .select("worker_id, kind, source, geofence_result")
    .in("worker_id", crew);
  expect(punches.error).toBeNull();
  expect(punches.data).toHaveLength(2);
  for (const p of punches.data!) {
    expect(p).toMatchObject({ kind: "in", source: "supervisor" });
  }
  await context.close();
});

test("a supervisor approves two crew days, rejects one with a reason and approves leave step 1", async ({
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390", "A phone screen.");
  test.setTimeout(240_000);
  const today = lagosToday();
  test.skip(
    plus(nextMonday(today), 2).slice(0, 4) !== today.slice(0, 4),
    "Leave across the new year is two requests.",
  );
  const c = await companyWithLira("lira-sup-days");
  const preset = await c.ownerClient.rpc("apply_leave_preset", {
    p_organisation_id: c.owner.orgId,
    p_preset: "B",
  });
  if (preset.error) throw new Error(preset.error.message);

  const addWorker = async (first: string, last: string, lineManager: string | null) => {
    const { data, error } = await c.admin
      .from("workers")
      .insert({
        organisation_id: c.owner.orgId,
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
  const musa = await addWorker("Musa", "Ibrahim", supervisor);
  const amaka = await addWorker("Amaka", "Udo", supervisor);
  const invites = await c.ownerClient.rpc("create_worker_invites", {
    p_organisation_id: c.owner.orgId,
    p_worker_ids: [supervisor, amaka],
    p_sent_via: "print",
  });
  if (invites.error) throw new Error(invites.error.message);
  const tokenOf = (id: string) => invites.data!.find((i) => i.invite_worker_id === id)!.token;

  // Amaka asks for 3 days of annual leave from her own session.
  const email = `w-${amaka}@workers.metalira.invalid`;
  const login = await c.admin.auth.admin.createUser({
    email,
    email_confirm: true,
    app_metadata: { login: "worker" },
  });
  if (login.error) throw new Error(login.error.message);
  const accepted = await c.admin.rpc("accept_worker_invite", {
    p_token: tokenOf(amaka),
    p_auth_user_id: login.data.user!.id,
    p_pin_hash: PIN_HASH,
  });
  if (accepted.error) throw new Error(accepted.error.message);
  const link = await c.admin.auth.admin.generateLink({ type: "magiclink", email });
  if (link.error) throw new Error(link.error.message);
  const amakaClient = anonClient();
  const verified = await amakaClient.auth.verifyOtp({
    type: "email",
    token_hash: link.data.properties!.hashed_token,
  });
  if (verified.error) throw new Error(verified.error.message);
  const types = await c.admin
    .from("leave_types")
    .select("id, code")
    .eq("organisation_id", c.owner.orgId);
  const annual = types.data!.find((t) => t.code === "annual")!.id;
  const start = nextMonday(today);
  const leave = await amakaClient.rpc("request_leave", {
    p_organisation_id: c.owner.orgId,
    p_leave_type_id: annual,
    p_start_date: start,
    p_end_date: plus(start, 2),
  });
  if (leave.error) throw new Error(leave.error.message);

  // Finished days, clocked in and out inside the site: Musa on two days, Amaka on one.
  const days = [
    { worker: musa, date: plus(today, -3) },
    { worker: musa, date: plus(today, -2) },
    { worker: amaka, date: plus(today, -2) },
  ];
  const contract = randomUUID();
  const db = await pgClient();
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
       values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
      [contract, c.owner.orgId, c.clientId, `LS-${contract.slice(0, 8)}`],
    );
    const post = randomUUID();
    await db.query(
      `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
       values ($1, $2, $3, $4, 'Gate A · Day', 'Guard', 'Day', 'shift', $5)`,
      [post, c.owner.orgId, contract, c.siteId, plus(today, -3)],
    );
    for (const d of days) {
      const startsAt = new Date(`${d.date}T07:00:00+01:00`);
      const endsAt = new Date(`${d.date}T19:00:00+01:00`);
      const [shift, assignment] = [randomUUID(), randomUUID()];
      await db.query(
        `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 2)
         on conflict do nothing`,
        [shift, c.owner.orgId, post, contract, c.siteId, d.date, startsAt, endsAt],
      );
      const { rows } = await db.query(
        "select id from public.shifts where post_id = $1 and shift_date = $2",
        [post, d.date],
      );
      await db.query(
        `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
        [assignment, c.owner.orgId, rows[0].id, c.siteId, d.date, d.worker, startsAt, endsAt],
      );
      for (const [kind, when] of [
        ["in", startsAt],
        ["out", endsAt],
      ] as const) {
        await db.query(
          `insert into public.punches (id, organisation_id, worker_id, kind, source, recorded_by_user, client_event_id,
             shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
             clock_drift_seconds, geofence_result, flags, payload_hash, created_at)
           values ($1, $2, $3, $4, 'self', $5, $6, $7, $8, $9, $9, $9, 'elapsed', 0, 'inside', '{}',
             md5(gen_random_uuid()::text), $9)`,
          [
            randomUUID(),
            c.owner.orgId,
            d.worker,
            kind,
            randomUUID(),
            randomUUID(),
            assignment,
            c.siteId,
            when,
          ],
        );
      }
    }
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    await db.end();
  }
  const refreshed = await c.ownerClient.rpc("refresh_timesheet_lines", {
    p_organisation_id: c.owner.orgId,
    p_from: plus(today, -3),
    p_to: plus(today, -2),
  });
  if (refreshed.error) throw new Error(refreshed.error.message);

  const { context, page } = await signIn(browser, testInfo, tokenOf(supervisor), CENTRE);

  // Approve Musa's two days.
  const approve = await ask(page, 'propose crew_team.approve_days {"worker":"Musa Ibrahim"}');
  await expect(approve).toContainText("Approve crew days");
  await expect(approve).toContainText("Approves 2 crew days, one at a time.");
  await expect(approve).toContainText("Apapa Warehouse 3 (Coastline Logistics)");
  await expectNoHorizontalScroll(page);
  await approve.getByRole("button", { name: "Confirm" }).click();
  await expect(approve.getByTestId("lira-card-state")).toHaveText("2 days approved.", {
    timeout: 20_000,
  });

  // Reject Amaka's day with a reason.
  const reason = "Left the yard at 15:00 without telling me";
  const reject = await ask(
    page,
    `propose crew_team.reject_day {"worker":"Amaka Udo","reason":"${reason}"}`,
  );
  await expect(reject).toContainText("Reject a crew day");
  await expect(reject).toContainText(reason);
  await reject.getByRole("button", { name: "Confirm" }).click();
  await expect(reject.getByTestId("lira-card-state")).toHaveText("Rejected. The worker is told.", {
    timeout: 20_000,
  });

  // Approve Amaka's leave at step 1: HR decides next.
  const decide = await ask(
    page,
    'propose crew_team.decide_leave {"worker":"Amaka Udo","decision":"approved"}',
  );
  await expect(decide).toContainText("Decide leave, step 1");
  await expect(decide).toContainText("HR decides next");
  await decide.getByRole("button", { name: "Confirm" }).click();
  await expect(decide.getByTestId("lira-card-state")).toHaveText("Approved. 3 days sent to HR.", {
    timeout: 20_000,
  });

  const lines = await c.admin
    .from("timesheet_lines")
    .select("worker_id, status")
    .eq("organisation_id", c.owner.orgId);
  expect(lines.error).toBeNull();
  const status = (worker: string) =>
    lines
      .data!.filter((l) => l.worker_id === worker)
      .map((l) => l.status)
      .sort();
  expect(status(musa)).toEqual(["approved", "approved"]);
  expect(status(amaka)).toEqual(["rejected"]);
  const request = await c.admin
    .from("leave_requests")
    .select("status")
    .eq("worker_id", amaka)
    .single();
  expect(request.data?.status).toBe("pending_hr");
  await context.close();
});
