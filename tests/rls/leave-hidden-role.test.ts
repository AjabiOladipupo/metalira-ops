/**
 * A custom role that hides Leave decides and reads its own reportees' leave only (owner, 23 Dec 2026:
 * "Yes limit"; docs/ROLES.md "Roles that hide Leave").
 * - Built-in roles: the same decisions and the same rows as before the change. The "built-in" tests
 *   were also run against the database without this migration, with the same results.
 * - The custom role, with each work area, in every combination of the parts that read leave.
 * - leave_dates and leave_change_counts: no type, reason or note, behind their screens' own areas.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";

import { liveClaims, pgClient } from "./helpers/supabase";

const TABLES = ["leave_requests", "leave_decisions", "leave_ledger", "leave_request_pay"] as const;
const STEPS = ["pending_line_manager", "pending_hr", "approved"] as const;
type Who = "mine" | "managed" | "unmanaged";
type Step = (typeof STEPS)[number];

let db: pg.Client;
const org = randomUUID();
const type = randomUUID();
const U: Record<string, string> = {};
const M: Record<string, string> = {};
const W = {} as Record<Who, string>;
const R = {} as Record<Who, Record<Step, string>>;
let day: string;

async function addMember(name: string, role: string, customRole: string | null = null) {
  const id = randomUUID();
  await db.query(
    `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at,
       raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
     values ($1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'hide-' || $1::text || '@example.test', now(),
       jsonb_build_object('password_set_at', now() + interval '1 second'), '{}', now(), now())`,
    [id],
  );
  U[name] = id;
  const { rows } = await db.query<{ id: string }>(
    `insert into public.memberships (organisation_id, user_id, role, custom_role_id)
     values ($1, $2, $3::public.membership_role, $4) returning id::text`,
    [org, id, role, customRole],
  );
  M[name] = rows[0]!.id;
}

/** A custom role with these packs that shows exactly `areas`, and one person holding it. */
async function addCustom(name: string, packs: string[], areas: string[]) {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.custom_roles (organisation_id, name, packs, areas)
     values ($1, $2, $3::public.membership_role[], $4) returning id::text`,
    [org, name, packs, areas],
  );
  await addMember(name, "custom", rows[0]!.id);
}

/** Runs `work` as a signed-in person and undoes everything it did. */
async function as<T>(name: string, work: () => Promise<T>, setup?: string): Promise<T> {
  await db.query("begin");
  try {
    if (setup) await db.query(setup);
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      await liveClaims(db, { sub: U[name], role: "authenticated" }),
    ]);
    await db.query("set local role authenticated");
    return await work();
  } finally {
    await db.query("rollback");
  }
}

/** The refusal's code; anything past the check of who may decide counts as "may". */
async function may(name: string, sql: string, params: unknown[]): Promise<boolean | string> {
  try {
    await as(name, () => db.query(sql, params));
    return true;
  } catch (error) {
    const code = (error as { code?: string }).code ?? "no code";
    return code === "42501" ? false : code === "MLAR1" ? "hidden" : true;
  }
}

const whose: Who[] = ["mine", "managed", "unmanaged"];
const each = async <T>(of: (who: Who) => Promise<T>) =>
  Object.fromEntries(
    await whose.reduce(
      async (sofar, who) => [...(await sofar), [who, await of(who)] as const],
      Promise.resolve([] as (readonly [Who, T])[]),
    ),
  ) as Record<Who, T>;

/** What someone may do with each person's leave. */
const decisions = async (name: string) => ({
  step1: await each((w) =>
    may(name, "select public.decide_leave_line_manager($1, $2, 'approved')", [
      org,
      R[w].pending_line_manager,
    ]),
  ),
  step2: await each((w) =>
    may(name, "select public.decide_leave_hr($1, $2, 'approved', null, false, true)", [
      org,
      R[w].pending_hr,
    ]),
  ),
  cancel: await each((w) =>
    may(name, "select public.cancel_leave_request($1, $2, 'Not needed')", [org, R[w].approved]),
  ),
  adjust: await each((w) =>
    may(name, "select public.adjust_leave_balance($1, $2, $3, $4, 1, 'Correction')", [
      org,
      W[w],
      type,
      Number(day.slice(0, 4)),
    ]),
  ),
});

/** Whose rows someone reads in each table. */
const rowsOf = (name: string, setup?: string) =>
  as(
    name,
    async () => {
      const out: Record<string, Who[]> = {};
      for (const table of TABLES) {
        const { rows } = await db.query<{ r: string }>(
          table === "leave_request_pay"
            ? `select request_id::text as r from public.${table}`
            : `select worker_id::text as r from public.${table}`,
        );
        out[table] = whose.filter((w) =>
          rows.some((x) => x.r === (table === "leave_request_pay" ? R[w].approved : W[w])),
        );
      }
      return out;
    },
    setup,
  );

/** The bulk approval's dry run: what comes back for each person's waiting requests. */
async function bulk(name: string) {
  try {
    return await as(name, async () => {
      const { rows } = await db.query<{ r: { approved: Row[]; skipped: Row[] } }>(
        "select public.bulk_approve_leave($1, $2, true) as r",
        [org, whose.flatMap((w) => [R[w].pending_line_manager, R[w].pending_hr])],
      );
      const all = [...rows[0]!.r.approved, ...rows[0]!.r.skipped];
      return Object.fromEntries(
        whose.map((w) => {
          const own = all.filter((x) => Object.values(R[w]).includes(x.id));
          return [w, own.some((x) => JSON.stringify(x).includes("Leave of")) ? "named" : "nothing"];
        }),
      );
    });
  } catch (error) {
    return (error as { code?: string }).code;
  }
}
type Row = { id: string };

const list = (name: string) =>
  as(name, async () => {
    try {
      const { rows } = await db.query<{ worker_id: string; d: boolean }>(
        `select worker_id::text, can_decide_step1 or can_decide_step2 as d
         from public.leave_request_list($1)`,
        [org],
      );
      return whose.filter((w) => rows.some((r) => r.worker_id === W[w]));
    } catch (error) {
      return (error as { code?: string }).code;
    }
  });

const some = (mine: unknown, managed: unknown, unmanaged: unknown) => ({
  mine,
  managed,
  unmanaged,
});
const nobody = some(false, false, false);
const everyone = some(true, true, true);

beforeAll(async () => {
  db = await pgClient();
  await db.query("insert into public.organisations (id, name) values ($1, 'Hidden Leave Ltd')", [
    org,
  ]);
  const today = (await db.query<{ d: string }>("select private.org_today($1)::text as d", [org]))
    .rows[0]!.d;
  day = addDays(today, 3);
  for (const role of [
    "owner",
    "super_admin",
    "admin",
    "hr",
    "finance",
    "ops_manager",
    "line_manager",
  ]) {
    await addMember(role, role);
  }
  const all = (
    await db.query<{ a: string[] }>("select private.app_areas() as a")
  ).rows[0]!.a.filter((a) => a !== "leave");
  for (const pack of ["hr", "admin", "ops_manager"]) {
    await addCustom(`${pack} hides`, [pack], all);
    await addCustom(`${pack} shows`, [pack], [...all, "leave"]);
  }
  for (const only of ["team", "timesheets", "people", "payroll", "roster", "settings"]) {
    await addCustom(`hr ${only}`, ["hr"], [only]);
  }

  // One person has a line manager, one has none; "mine" is given to whoever a test is about.
  for (const w of whose) {
    const { rows } = await db.query<{ id: string }>(
      `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type,
         start_date, line_manager_membership_id)
       values ($1, $2, 'Leave', $3, 'permanent', '2025-01-06', $4) returning id::text`,
      [org, `HL-${randomUUID().slice(0, 8)}`, `of ${w}`, w === "managed" ? M.line_manager : null],
    );
    W[w] = rows[0]!.id;
    R[w] = { pending_line_manager: randomUUID(), pending_hr: randomUUID(), approved: randomUUID() };
  }
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  await db.query(
    "insert into public.leave_types (id, organisation_id, code, name) values ($1, $2, 'hl', 'Test leave')",
    [type, org],
  );
  for (const w of whose) {
    for (const [i, step] of STEPS.entries()) {
      await db.query(
        `insert into public.leave_requests (id, organisation_id, worker_id, leave_type_id, leave_year,
           start_date, end_date, days, status, reason)
         values ($1, $2, $3, $4, extract(year from $5::date), $5, $5, 1, $6, 'A private reason')`,
        [R[w][step], org, W[w], type, addDays(day, i * 7), step],
      );
    }
    await db.query(
      `insert into public.leave_decisions (organisation_id, request_id, worker_id, step, decision, note, days, actor)
       values ($1, $2, $3, 'hr', 'approved', 'A private note', 1, $4)`,
      [org, R[w].approved, W[w], U.owner],
    );
    await db.query(
      `insert into public.leave_ledger (organisation_id, worker_id, leave_type_id, leave_year, kind, days)
       values ($1, $2, $3, $4, 'grant', 20)`,
      [org, W[w], type, Number(day.slice(0, 4))],
    );
    await db.query(
      "insert into public.leave_request_pay (request_id, organisation_id, pay_percent, pay_below_service) values ($1, $2, 100, false)",
      [R[w].approved, org],
    );
  }
  await db.query("commit");
}, 120_000);

afterAll(async () => {
  await db.end();
});

/** Makes "mine" report to this person. */
const manage = (name: string) =>
  db.query("update public.workers set line_manager_membership_id = $2 where id = $1", [
    W.mine,
    M[name],
  ]);

describe("built-in roles, before and after", () => {
  const top = {
    step1: some(true, false, true),
    step2: everyone,
    cancel: everyone,
    adjust: everyone,
  };
  const own = (step1: unknown) => ({ step1, step2: nobody, cancel: nobody, adjust: nobody });
  const expected: Record<string, object> = {
    owner: top,
    super_admin: top,
    admin: top,
    hr: { ...top, step1: some(true, false, false) },
    finance: own(some(true, false, false)),
    ops_manager: own(some(true, false, true)),
    line_manager: own(some(true, true, false)),
  };
  const table = (who: Who[], pay: Who[]) => ({
    leave_requests: who,
    leave_decisions: who,
    leave_ledger: who,
    leave_request_pay: pay,
  });
  const reads: Record<string, object> = {
    owner: table(whose, whose),
    super_admin: table(whose, whose),
    admin: table(whose, whose),
    hr: table(whose, whose),
    finance: table(["mine"], []),
    ops_manager: table(["mine"], []),
    line_manager: table(["mine", "managed"], []),
  };
  const lists: Record<string, unknown> = {
    finance: ["mine"],
    line_manager: ["mine", "managed"],
  };

  for (const role of Object.keys(expected)) {
    it(`${role} decides, reads and lists what they did`, async () => {
      await manage(role);
      expect(await decisions(role)).toEqual(expected[role]);
      expect(await rowsOf(role)).toEqual(reads[role]);
      expect(await list(role)).toEqual(lists[role] ?? whose);
      const named = (lists[role] as Who[] | undefined) ?? whose;
      expect(await bulk(role)).toEqual(
        Object.fromEntries(whose.map((w) => [w, named.includes(w) ? "named" : "nothing"])),
      );
    });
  }
});

describe("the same rows with the new policies away", () => {
  const away = TABLES.map((t) => `drop policy ${t}_own_team on public.${t};`).join(" ");
  for (const name of [
    "owner",
    "admin",
    "hr",
    "finance",
    "ops_manager",
    "line_manager",
    "hr shows",
  ]) {
    it(name, async () => {
      await manage(name);
      expect(await rowsOf(name)).toEqual(await rowsOf(name, away));
    });
  }

  it("and they are what limits a role that hides Leave", async () => {
    await manage("hr hides");
    expect((await rowsOf("hr hides", away)).leave_requests).toEqual(whose);
  });
});

describe("a custom role that hides Leave", () => {
  it("shows Leave: as the built-in role with that work", async () => {
    for (const pack of ["hr", "admin", "ops_manager"]) {
      await manage(pack);
      const built = [await decisions(pack), await rowsOf(pack), await list(pack), await bulk(pack)];
      await manage(`${pack} shows`);
      const name = `${pack} shows`;
      expect(
        [await decisions(name), await rowsOf(name), await list(name), await bulk(name)],
        pack,
      ).toEqual(built);
    }
  });

  it("decides, cancels and changes balances for its own team only", async () => {
    const team = some(true, false, false);
    for (const pack of ["hr", "admin"]) {
      await manage(`${pack} hides`);
      expect(await decisions(`${pack} hides`), pack).toEqual({
        step1: team,
        step2: team,
        cancel: team,
        adjust: team,
      });
    }
    await manage("ops_manager hides");
    expect(await decisions("ops_manager hides")).toEqual({
      step1: team,
      step2: nobody,
      cancel: nobody,
      adjust: nobody,
    });
    // Without a team, nobody's at all.
    await manage("hr");
    expect(await decisions("hr hides")).toEqual({
      step1: nobody,
      step2: nobody,
      cancel: nobody,
      adjust: nobody,
    });
  });

  it("gets no name, type or dates from a bulk dry run outside its team, and is refused without My team", async () => {
    for (const pack of ["hr", "admin", "ops_manager"]) {
      await manage(`${pack} hides`);
      expect(await bulk(`${pack} hides`), pack).toEqual(some("named", "nothing", "nothing"));
    }
    await manage("hr people");
    expect(await bulk("hr people")).toBe("MLAR1");
    await manage("hr team");
    expect(await bulk("hr team")).toEqual(some("named", "nothing", "nothing"));
  });

  it("reads its own team's rows only, whatever else it shows", async () => {
    // What each part alone let through before, now for the role's own team.
    const seen: Record<string, (typeof TABLES)[number][]> = {
      "hr hides": [...TABLES],
      "admin hides": [...TABLES],
      "hr team": [...TABLES],
      "hr timesheets": ["leave_requests", "leave_ledger"],
      "hr people": ["leave_requests", "leave_ledger"],
      "hr roster": ["leave_requests", "leave_ledger"],
      "hr payroll": ["leave_requests", "leave_ledger", "leave_request_pay"],
      "hr settings": ["leave_ledger"],
    };
    for (const [name, tables] of Object.entries(seen)) {
      await manage(name);
      expect(await rowsOf(name), name).toEqual(
        Object.fromEntries(TABLES.map((t) => [t, tables.includes(t) ? ["mine"] : []])),
      );
    }
  });

  it("reads balances as a line manager does", async () => {
    const balances = (name: string) =>
      as(name, async () => {
        const { rows } = await db.query<{ w: string }>(
          "select distinct worker_id::text as w from public.leave_balances($1, $2)",
          [org, Number(day.slice(0, 4))],
        );
        return whose.filter((w) => rows.some((r) => r.w === W[w]));
      });
    await manage("hr hides");
    expect(await balances("hr hides")).toEqual(["mine"]);
    expect(await balances("hr")).toEqual(whose);
    expect(await balances("hr shows")).toEqual(whose);
  });

  it("the morning email counts its own team's first step, and everyone else's as before", async () => {
    const counted = async (name: string) => {
      await db.query("begin");
      try {
        // The morning job: the secret key, and nobody signed in.
        await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
        const { rows } = await db.query<{ n: number }>(
          `select (private.daily_digest_facts($1, $2, '{leave}', false, $3, $3, $3, $3) ->> 'leave')::integer as n`,
          [org, U[name], day],
        );
        return rows[0]!.n;
      } finally {
        await db.query("rollback");
      }
    };
    await manage("hr hides");
    expect(await counted("hr hides")).toBe(1);
    await manage("admin hides");
    expect(await counted("admin hides")).toBe(1);
    await manage("ops_manager hides");
    expect(await counted("ops_manager hides")).toBe(1);
    // The unmanaged person's step 1 and three at HR's step.
    await manage("line_manager");
    expect(await counted("admin")).toBe(4);
    expect(await counted("hr shows")).toBe(3);
    expect(await counted("ops_manager")).toBe(1);
  });
});

describe("what other parts read from leave", () => {
  const dates = (name: string) =>
    as(name, async () => {
      const { rows } = await db.query("select * from public.leave_dates($1, $2, $3, $4)", [
        org,
        whose.map((w) => W[w]),
        day,
        addDays(day, 30),
      ]);
      return rows;
    });
  const code = async (work: Promise<unknown>) => {
    try {
      await work;
      return "none";
    } catch (error) {
      return (error as { code?: string }).code;
    }
  };

  it("leave_dates: person and dates of approved leave, for who Timesheets shows", async () => {
    await manage("line_manager");
    const rows = await dates("hr timesheets");
    expect(Object.keys(rows[0]!).sort()).toEqual(["end_date", "start_date", "worker_id"]);
    const of = async (name: string) => {
      const got = await dates(name);
      return whose.filter((w) => got.some((r) => r.worker_id === W[w]));
    };
    for (const name of ["hr timesheets", "hr hides", "owner", "admin", "hr"]) {
      expect(await of(name), name).toEqual(whose);
    }
    expect(await of("line_manager")).toEqual(["mine", "managed"]);
    expect(await of("ops_manager")).toEqual([]);
    for (const name of ["hr people", "hr payroll", "hr team"]) {
      expect(await code(dates(name)), name).toBe("MLAR1");
    }
  });

  it("leave_dates by request: whose it is, for who Payroll shows", async () => {
    const one = (name: string) =>
      as(name, async () => {
        const { rows } = await db.query<{ worker_id: string }>(
          "select worker_id::text from public.leave_dates($1, p_request_id => $2)",
          [org, R.managed.approved],
        );
        return rows;
      });
    expect(await one("hr payroll")).toEqual([{ worker_id: W.managed }]);
    expect(await one("finance")).toEqual([]);
    expect(await code(one("hr timesheets"))).toBe("MLAR1");
  });

  it("leave_dates: 62 days at most, and never a request that isn't approved", async () => {
    const of = (days: number) =>
      code(
        as("hr", () =>
          db.query("select * from public.leave_dates($1, $2, $3, $4)", [
            org,
            [W.mine],
            day,
            addDays(day, days),
          ]),
        ),
      );
    expect(await of(61)).toBe("none");
    expect(await of(62)).toBe("22023");
    for (const step of ["pending_line_manager", "pending_hr"] as const) {
      const rows = await as("hr", async () => {
        const got = await db.query("select * from public.leave_dates($1, p_request_id => $2)", [
          org,
          R.managed[step],
        ]);
        return got.rows;
      });
      expect(rows, step).toEqual([]);
    }
  });

  it("leave_day_count: one's own team, for a role that hides Leave", async () => {
    const counts = (name: string) =>
      each((w) =>
        may(name, "select * from public.leave_day_count($1, $2, $3, $4, $4)", [
          org,
          W[w],
          type,
          day,
        ]),
      );
    for (const pack of ["hr", "admin", "ops_manager"]) {
      await manage(`${pack} hides`);
      expect(await counts(`${pack} hides`), pack).toEqual(some(true, false, false));
      expect(await counts(pack), pack).toEqual(everyone);
      expect(await counts(`${pack} shows`), pack).toEqual(everyone);
    }
  });

  it("the activity log leaves leave out for an Admin role that hides Leave, and for nobody else", async () => {
    // Undone each time: a decision's note, a reason somebody gave, and a row that isn't about leave.
    const setup = `insert into public.audit_log (organisation_id, action, entity, reason, after) values
      ('${org}', 'leave.decided_hr', 'leave_requests', 'A private note', '{}'),
      ('${org}', 'leave_decisions.insert', 'leave_decisions', null, '{"note": "A private note"}'),
      ('${org}', 'leave.balance_adjusted', 'leave_ledger', 'A private reason', '{}'),
      ('${org}', 'leave_request_pay.insert', 'leave_request_pay', null, '{}'),
      ('${org}', 'leave_day_answers.insert', 'leave_day_answers', 'A private reason', '{}'),
      ('${org}', 'leave_types.update', 'leave_types', null, '{}'),
      ('${org}', 'company.updated', 'organisations', null, '{}')`;
    const read = (name: string) =>
      as(
        name,
        async () => {
          const { rows } = await db.query<{ entity: string }>(
            `select distinct entity from public.audit_log
             where entity ~ '^leave_' or entity = 'organisations' order by entity`,
          );
          return rows.map((x) => x.entity);
        },
        setup,
      );
    const all = [
      "leave_day_answers",
      "leave_decisions",
      "leave_ledger",
      "leave_request_pay",
      "leave_requests",
      "leave_types",
      "organisations",
    ];
    for (const name of ["owner", "super_admin"]) expect(await read(name), name).toEqual(all);
    // Slice 2.6b: answers about leave days are Payroll's, which admins don't read on any screen.
    for (const name of ["admin", "admin shows"]) {
      expect(await read(name), name).toEqual(all.filter((x) => x !== "leave_day_answers"));
    }
    await manage("admin hides");
    expect(await read("admin hides")).toEqual(["leave_types", "organisations"]);
    expect(await read("hr")).toEqual([]);
  });

  it("a person's data copy built by a role that hides Leave has none of its history", async () => {
    const history = (name: string) =>
      as(
        name,
        async () => {
          const { rows } = await db.query<{ id: string }>(
            "select public.begin_data_export($1, 'worker', $2)::text as id",
            [org, W.managed],
          );
          const got = await db.query<{ entity: string }>(
            "select distinct entity from public.data_export_worker_audit($1) order by entity",
            [rows[0]!.id],
          );
          return got.rows.map((x) => x.entity);
        },
        `insert into public.audit_log (organisation_id, action, entity, after) values
          ('${org}', 'leave_requests.insert', 'leave_requests', '{"worker_id": "${W.managed}"}'),
          ('${org}', 'payroll.leave_days_answered', 'leave_day_answers', '{"worker_id": "${W.managed}"}'),
          ('${org}', 'worker_assignments.insert', 'worker_assignments', '{"worker_id": "${W.managed}"}')`,
      );
    const hidden = await history("hr hides");
    for (const entity of ["leave_requests", "leave_day_answers"]) {
      expect(hidden).not.toContain(entity);
    }
    expect(hidden).toContain("worker_assignments");
    for (const name of ["hr", "hr shows"]) {
      const shown = await history(name);
      expect(shown, name).toContain("leave_requests");
      expect(shown, name).toContain("leave_day_answers");
    }
  });

  it("leave_change_counts: numbers only, for who changes leave settings", async () => {
    const count = (name: string, args: string, params: unknown[]) =>
      as(name, async () => {
        const { rows } = await db.query(`select * from public.leave_change_counts($1, ${args})`, [
          org,
          ...params,
        ]);
        return rows[0];
      });
    for (const name of ["hr", "hr shows", "owner"]) {
      expect(await count(name, "p_leave_type_id => $2, p_from => $3", [type, day]), name).toEqual({
        waiting: 6,
        approved: 3,
      });
      expect(await count(name, "p_dates => $2", [[day]]), name).toEqual({
        waiting: 3,
        approved: 0,
      });
      expect(await count(name, "p_from => $2, p_to => $2", [addDays(day, 14)]), name).toEqual({
        waiting: 0,
        approved: 3,
      });
    }
    // Beside leave_dates the numbers would tell whose leave is of which type: none for these.
    for (const name of ["hr settings", "hr hides", "admin hides"]) {
      expect(await count(name, "p_leave_type_id => $2, p_from => $3", [type, day]), name).toBe(
        undefined,
      );
      expect(await count(name, "p_dates => $2", [[day]]), name).toBeUndefined();
      expect(await count(name, "p_from => $2, p_to => $2", [day]), name).toBeUndefined();
    }
    expect(await code(count("hr team", "p_dates => $2", [[day]]))).toBe("MLAR1");
    expect(await code(count("finance", "p_dates => $2", [[day]]))).toBe("42501");
  });
});
