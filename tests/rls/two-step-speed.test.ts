/**
 * Slice 2.6a: what the two-step check costs. Every statement of every signed-in person runs it, and the
 * guards of some tables run it once a row, so the work is measured with the check in and, in the same
 * transaction with the take-out file run, without it.
 *
 * The limits are loose on purpose (a busy machine); the figures are printed for docs/PHASE_12_WAVE_2.md.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";

import { createTenantUser, pgClient, type TenantUser } from "./helpers/supabase";
import { inside, makeLogin, member, TAKE_OUT, withClaims, type Login } from "./helpers/two-step";

let db: pg.Client;
let co: TenantUser;
let ruled: TenantUser;
let hr: Login;
const SITE = randomUUID();
/** A shift takes 200 people at most, so three posts. */
const POSTS = [randomUUID(), randomUUID(), randomUUID()];
const DAY = addDays(lagosToday(), -3);
const NEXT = addDays(lagosToday(), 3);
const PEOPLE = 500;
/** Everybody of a company ($1) spread over a day's ($2) shifts. */
const ON_SHIFTS = `from (select x.*, row_number() over (order by x.post_id) - 1 as n from public.shifts x
       where x.organisation_id = $1 and x.shift_date = $2) s
     join (select w.id, w.organisation_id, row_number() over (order by w.id) % 3 as n from public.workers w
       where w.organisation_id = $1) w on w.n = s.n`;

const claims = (id: string, aal = "aal1") => ({
  sub: id,
  role: "authenticated",
  aal,
  amr: [
    { method: "password", timestamp: Math.floor(Date.now() / 1000) },
    ...(aal === "aal2" ? [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) }] : []),
  ],
});

async function millis(run: () => Promise<unknown>): Promise<number> {
  const start = performance.now();
  await run();
  return performance.now() - start;
}

/** The middle of `times` runs, each undone, with the check and without it. */
async function compare(
  who: string,
  run: () => Promise<unknown>,
  times = 5,
  role = "authenticated",
) {
  const middle = async (without: boolean) => {
    const all: number[] = [];
    for (let i = 0; i < times; i += 1) {
      await withClaims(db, claims(who), async () => {
        if (without) await db.query(inside(TAKE_OUT));
        await db.query(`set local role ${role}`);
        await db.query("savepoint once");
        await run(); // warms the connection's plans, as a busy pool's are
        await db.query("rollback to once");
        all.push(await millis(run));
      });
    }
    return all.sort((a, b) => a - b)[Math.floor(times / 2)]!;
  };
  return { without: await middle(true), with: await middle(false) };
}

beforeAll(async () => {
  db = await pgClient();
  co = await createTenantUser("two-step-speed", "Speed Co");
  ruled = await createTenantUser("two-step-speed-rule", "Ruled Co");
  hr = await member(ruled.orgId, await makeLogin("speed-hr"), "hr");
  await db.query(
    "insert into public.two_step_rules (organisation_id, who, created_by) values ($1, 'everyone', $2)",
    [ruled.orgId, ruled.id],
  );
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  await db.query(
    `insert into public.sites (id, organisation_id, name, kind) values ($1, $2, 'Speed office', 'office')`,
    [SITE, co.orgId],
  );
  await db.query(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
     select $1, 'SP-' || g, 'Speed', 'Worker ' || g, 'permanent', '2025-01-06' from generate_series(1, $2) g`,
    [co.orgId, PEOPLE],
  );
  for (const post of POSTS) {
    await db.query(
      `insert into public.posts (id, organisation_id, site_id, name, role, unit, opened_on)
       values ($1::uuid, $2, $3, 'Desk ' || left(($1::uuid)::text, 4), 'Guard', 'shift', '2025-01-06')`,
      [post, co.orgId, SITE],
    );
    await db.query(
      `insert into public.roster_requirements (organisation_id, post_id, site_id, effective_from, days_of_week, start_time, end_time, required_count)
       values ($1, $2, $3, '2025-01-06', '{1,2,3,4,5,6,7}', '07:00', '19:00', 200)`,
      [co.orgId, post, SITE],
    );
    for (const day of [NEXT, DAY]) {
      await db.query(
        `insert into public.shifts (organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
         values ($1, $2, null, $3, $4, ($4::date + time '07:00') at time zone 'Africa/Lagos',
           ($4::date + time '19:00') at time zone 'Africa/Lagos', 200)`,
        [co.orgId, post, SITE, day],
      );
    }
  }
  await db.query(
    `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status)
     select s.organisation_id, s.id, s.site_id, s.shift_date, w.id, s.starts_at, s.ends_at, 'assigned'
     ${ON_SHIFTS}`,
    [co.orgId, DAY],
  );
  await db.query(
    `insert into public.punches (organisation_id, worker_id, kind, recorded_by_user, client_event_id,
       shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source, clock_drift_seconds,
       geofence_result, distance_m, flags, payload_hash)
     select a.organisation_id, a.worker_id, k.kind, gen_random_uuid(), gen_random_uuid(), a.id, a.site_id,
       k.at, k.at, k.at, 'elapsed', 0, 'inside', 18, '{}', md5(gen_random_uuid()::text)
     from public.shift_assignments a
     cross join lateral (values ('in', a.starts_at), ('out', a.ends_at)) k (kind, at)
     where a.organisation_id = $1 and a.shift_date = $2`,
    [co.orgId, DAY],
  );
  await db.query("commit");
  await db.query("select private.timesheet_refresh($1, $2, $3, null)", [co.orgId, DAY, DAY]);
  await db.query("analyze public.workers, public.shift_assignments, public.timesheet_lines");
}, 120_000);
afterAll(async () => {
  await db?.end();
});

const report: string[] = [];
function note(name: string, t: { without: number; with: number }) {
  report.push(`${name}: ${t.without.toFixed(1)} ms without, ${t.with.toFixed(1)} ms with`);
}
afterAll(() => {
  process.stdout.write(`\n${report.join("\n")}\n`);
});

describe("the cost of the two-step check", () => {
  it("one question adds little, for a login with nothing on, one asked by a rule, and one with it on", async () => {
    const asks = (n: number) => () =>
      db.query("select count(private.session_uid()) from generate_series(1, $1) g where g > 0", [
        n,
      ]);
    for (const [name, id] of [
      ["1,000 questions, nothing on", co.id],
      ["1,000 questions, a rule asks", hr.id],
    ] as const) {
      const t = await compare(id, asks(1000));
      note(name, t);
      expect(t.with - t.without).toBeLessThan(600); // 0.6 ms each
    }
  }, 120_000);

  it("a list of 500 workers, 500 shifts saved, and 500 days approved together", async () => {
    const list = await compare(co.id, () => db.query("select id, first_name from public.workers"));
    note("500 workers read", list);
    expect(list.with - list.without).toBeLessThan(50);

    // As the rota's own functions write them: the table's guards ask who the person is, row by row.
    const rota = await compare(
      co.id,
      async () => {
        const done = await db.query(
          `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status)
         select s.organisation_id, s.id, s.site_id, s.shift_date, w.id, s.starts_at, s.ends_at, 'assigned'
         ${ON_SHIFTS}`,
          [co.orgId, NEXT],
        );
        expect(done.rowCount).toBe(PEOPLE);
      },
      5,
      "postgres",
    );
    note("500 shifts saved", rota);
    expect(rota.with).toBeLessThan(rota.without * 1.5 + 200);

    const { rows } = await db.query<{ id: string }>(
      "select id from public.timesheet_lines where organisation_id = $1 and work_date = $2",
      [co.orgId, DAY],
    );
    expect(rows).toHaveLength(PEOPLE);
    const approve = await compare(
      co.id,
      async () => {
        const { rows: done } = await db.query<{ r: { approved?: number } }>(
          "select to_jsonb(public.approve_clean_timesheet_lines(p_organisation_id => $1, p_line_ids => $2)) as r",
          [co.orgId, rows.map((r) => r.id)],
        );
        expect(JSON.stringify(done[0]!.r)).toContain(String(PEOPLE));
      },
      3,
    );
    note("500 days approved", approve);
    expect(approve.with).toBeLessThan(approve.without * 1.5 + 300);
  }, 120_000);
});
