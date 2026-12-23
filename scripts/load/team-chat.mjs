/**
 * Slice 14.7: the load test for team chat, phone alerts and the morning brief (docs/PHASE_14.md "14.7").
 *
 *   node scripts/load/team-chat.mjs seed | reads | busy | jobs | tidy
 *
 * LOCAL ONLY: it fills the local Supabase database with made-up people and a year of messages, and refuses
 * any other host. Run `supabase db reset` before `seed`, and again when done.
 *
 * One company of 1,000 people (100 managers, 60 supervisors, 840 guards at 20 sites, all in one department,
 * so one group of 1,000) and 50 companies of 40.
 */
import { randomUUID } from "node:crypto";

import pg from "pg";

const URL_ = process.env.LOAD_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
if (!["127.0.0.1", "localhost"].includes(new URL(URL_).hostname)) {
  throw new Error("The load test runs on the local database only.");
}
const KEY = "loadtestloadtest";
const BIG = "00000000-0000-4000-8000-0000000000aa";

const client = async () => {
  const c = new pg.Client({ connectionString: URL_ });
  await c.connect();
  return c;
};
const db = await client();
const ms = (n) => (n >= 100 ? Math.round(n) : Math.round(n * 10) / 10);
const at = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
const line = (name, times, extra = "") => {
  const sorted = [...times].sort((a, b) => a - b);
  console.log(
    `${name.padEnd(46)} n ${String(times.length).padStart(5)}  p50 ${String(ms(at(sorted, 0.5))).padStart(6)}  p95 ${String(ms(at(sorted, 0.95))).padStart(6)}  max ${String(ms(sorted.at(-1))).padStart(6)} ms ${extra}`,
  );
};
const clock = async (name, work) => {
  const begun = performance.now();
  const result = await work();
  console.log(`${name.padEnd(46)} ${ms(performance.now() - begun)} ms`);
  return result;
};

// ---------------------------------------------------------------------------------------------------
async function seed() {
  const { rows } = await db.query("select count(*)::int as n from public.organisations");
  if (rows[0].n > 5) throw new Error("Reset the local database first.");
  await db.query("begin");
  await db.query("set local synchronous_commit = off");
  await db.query("set local work_mem = '128MB'");
  // The guards that always fire, aside for the seed.
  const { rows: always } = await db.query(
    `select tgrelid::regclass::text as t, quote_ident(tgname) as g from pg_trigger
     where tgenabled = 'A' and not tgisinternal and tgrelid = any (array['public.chat_messages', 'public.chat_members',
       'public.chat_conversations', 'public.chat_reads', 'private.chat_files', 'public.memberships', 'public.workers']::regclass[])`,
  );
  for (const { t, g } of always) await db.query(`alter table ${t} disable trigger ${g}`);
  const step = (name, sql, params = []) => clock(`  ${name}`, () => db.query(sql, params));

  await step(
    "companies",
    `insert into public.organisations (id, name, chat_mode, chat_groups, brief_mode, brief_time)
     select case when n = 0 then $1::uuid else gen_random_uuid() end, case when n = 0 then 'Big Co' else 'Company ' || n end,
       'everyone', '{"team":"everyone","site":"everyone","department":"everyone"}', 'everyone', '07:00'
     from generate_series(0, 50) n`,
    [BIG],
  );
  await db.query(
    "update public.company_subscriptions set status = 'active', plan_code = 'complete'",
  );
  await db.query("set local session_replication_role = replica");
  await db.query(`create temp table p on commit drop as
    select o.id as org, g, gen_random_uuid() as uid, gen_random_uuid() as worker, gen_random_uuid() as member,
      case when o.id = '${BIG}' then 100 else 4 end as managers, case when o.id = '${BIG}' then 160 else 8 end as bosses,
      case when o.id = '${BIG}' then 1000 else 40 end as people, gen_random_uuid() as dept_unused
    from public.organisations o cross join lateral generate_series(1, case when o.id = '${BIG}' then 1000 else 40 end) g`);
  await db.query("create index on p (org, g)");
  await db.query("analyze p");
  await db.query(`create temp table s on commit drop as
    select o.id as org, n, gen_random_uuid() as id, gen_random_uuid() as post, gen_random_uuid() as dept
    from public.organisations o cross join lateral generate_series(0, case when o.id = '${BIG}' then 19 else 1 end) n`);
  await step(
    "logins",
    `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at, raw_app_meta_data, created_at, updated_at)
     select uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', uid || '@example.test', now(),
       jsonb_build_object('password_set_at', now() + interval '1 second'), now(), now() from p`,
  );
  await db.query(
    "insert into auth.sessions (id, user_id, created_at, updated_at) select uid, uid, now(), now() from p",
  );
  await db.query(
    "insert into public.departments (id, organisation_id, name) select dept, org, 'Everyone' from s where n = 0",
  );
  await db.query(
    "insert into public.sites (id, organisation_id, name, kind) select id, org, 'Site ' || n, 'office' from s",
  );
  await step(
    "employees and logins' roles",
    `insert into public.workers (id, organisation_id, staff_id, first_name, last_name, employment_type, start_date, status,
       department_id, line_manager_worker_id, line_manager_membership_id)
     select p.worker, p.org, 'LT-' || p.g, 'Worker', 'No ' || p.g, 'permanent', '2025-01-06', 'active', s.dept,
       case when p.g > p.bosses then b.worker end, case when p.g <= p.bosses then b.member end
     from p join s on s.org = p.org and s.n = 0
     join p b on b.org = p.org and b.g = case when p.g > p.bosses then p.managers + 1 + p.g % (p.bosses - p.managers)
       else 1 + p.g % p.managers end
     where p.g > p.managers`,
  );
  await db.query(
    `insert into public.memberships (id, organisation_id, user_id, role, packs, worker_id)
     select member, org, uid, k::public.membership_role, array[k]::public.membership_role[], case when g > managers then worker end
     from (select *, case when g > managers then 'worker' when g = 1 then 'owner' when g = 2 then 'hr' else 'line_manager' end as k from p) p`,
  );
  await db.query(
    `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
     select p.org, p.worker, s.id, '2025-01-06' from p
     join s on s.org = p.org and s.n = p.g % (select count(*) from s x where x.org = p.org) where p.g > p.managers`,
  );
  await db.query(
    `insert into private.phone_alert_devices (organisation_id, user_id, session_id, app, endpoint, endpoint_hash, p256dh, auth, owner_mark, key_id)
     select org, uid, uid, case when g > managers then 'm' else 'app' end, 'https://fcm.googleapis.com/fcm/send/' || uid,
       extensions.digest(uid::text, 'sha256'), repeat('A', 87), repeat('B', 22), gen_random_uuid(), $1 from p`,
    [KEY],
  );
  // Rotas: 5 days on and 2 off for 5 weeks, published for each site and week.
  await db.query(
    `insert into public.posts (id, organisation_id, site_id, name, role, unit, opened_on)
     select post, org, id, 'Gate', 'guard', 'shift', '2025-01-06' from s`,
  );
  await db.query(`create temp table r on commit drop as
    select s.org, s.id as site, s.post, d::date as day, gen_random_uuid() as id
    from (select * from s where org = '${BIG}' or org in (select id from public.organisations order by id desc limit 10)) s
    cross join generate_series(date_trunc('week', now())::date - 14, date_trunc('week', now())::date + 20, interval '1 day') d`);
  await db.query("analyze s, r, public.worker_assignments, public.workers");
  await step(
    "rotas",
    `with shift as (
       insert into public.shifts (id, organisation_id, post_id, site_id, shift_date, starts_at, ends_at, required_count)
       select id, org, post, site, day, day + time '06:00', day + time '18:00', 40 from r returning 1),
     given as (
       insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at)
       select r.org, r.id, r.site, r.day, a.worker_id, r.day + time '06:00', r.day + time '18:00'
       from r join public.worker_assignments a on a.site_id = r.site
       join p on p.worker = a.worker_id and (p.g + extract(doy from r.day)::int) % 7 < 5
       returning id, organisation_id, site_id, shift_date)
     insert into public.roster_publications (organisation_id, site_id, week_start, version, snapshot)
     select organisation_id, site_id, date_trunc('week', shift_date)::date, 1,
       jsonb_agg(jsonb_build_object('a', id::text, 'w', gen_random_uuid(), 's', gen_random_uuid()))
     from given group by 1, 2, 3`,
  );
  // One to one: each person with 8 others. Groups people made: one for every 10.
  await db.query(`create temp table c on commit drop as
    select gen_random_uuid() as id, org, least(a, b) as low, greatest(a, b) as high, null::text as title, 45 as count, n
    from (select distinct on (p.org, least(p.uid, q.uid), greatest(p.uid, q.uid)) p.org, p.uid as a, q.uid as b, k as n
      from p cross join generate_series(1, 8) k join p q on q.org = p.org and q.g = 1 + (p.g + k * 37) % p.people
      where q.uid <> p.uid) x
    union all
    select gen_random_uuid(), org, null, null, 'Group ' || g, 600, g from p where g <= people / 10`);
  await db.query("analyze c");
  await step(
    "chats",
    `insert into public.chat_conversations (id, organisation_id, kind, user_low, user_high, title, created_by, created_at, last_seq, active_at)
     select id, org, case when title is null then 'direct' else 'group' end, low, high, title, null, now() - interval '400 days', count,
       now() - random() * interval '20 hours' from c`,
  );
  await db.query(
    `insert into public.chat_members (organisation_id, conversation_id, user_id, from_seq, joined_at)
     select org, id, u, 1, now() - interval '400 days' from c, unnest(array[low, high]) u where title is null
     union
     select c.org, c.id, p.uid, 1, now() - interval '400 days' from c join p on p.org = c.org
       and (p.g = c.n or p.g % (p.people / 10) = c.n - 1 or p.g % 7 = c.n % 7 and p.g <= p.bosses) where c.title is not null`,
  );
  await db.query("analyze public.chat_members");
  // Written over the last 366 days: the oldest day is over 12 months, the nightly job's.
  await step(
    "a year of messages",
    `insert into public.chat_messages (organisation_id, conversation_id, seq, sender_user_id, client_key, body, created_at)
     select c.org, c.id, i, m.users[1 + i % array_length(m.users, 1)], gen_random_uuid(),
       left('Please check the gate at the north side before the night shift starts, thank you ' || i, 20 + i % 60),
       now() - (366.0 * (c.count - i) / c.count) * interval '1 day' - interval '1 minute'
     from c
     join lateral (select array_agg(s.user_id) as users from public.chat_members s where s.conversation_id = c.id) m on true
     cross join lateral generate_series(1, c.count) i`,
  );
  await step(
    "read marks",
    `insert into public.chat_reads (organisation_id, conversation_id, user_id, read_seq)
     select s.organisation_id, s.conversation_id, s.user_id, greatest(0, c.last_seq - (random() * 4)::int)
     from public.chat_members s join public.chat_conversations c on c.id = s.conversation_id`,
  );
  for (const { t, g } of always) await db.query(`alter table ${t} enable always trigger ${g}`);
  await db.query("commit");
  await clock("  analyze", () => db.query("analyze"));

  await db.query("select private.chat_ask_all_groups()");
  await clock("the groups made for all 51 companies", async () => {
    for (let i = 0; i < 8; i += 1) await db.query("call private.chat_catch_up_groups(20)");
  });
  // The group of 1,000: 100 newest messages with answers, names, reactions and files.
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  for (const { t, g } of always) await db.query(`alter table ${t} disable trigger ${g}`);
  await db.query(
    `create temp table big on commit drop as select id from public.chat_conversations where organisation_id = $1 and kind = 'department'`,
    [BIG],
  );
  await db.query(
    `create temp table f on commit drop as select n, gen_random_uuid() as id from generate_series(19600, 20000) n where n % 10 = 0`,
  );
  await db.query(
    `insert into private.chat_files (id, organisation_id, conversation_id, uploader_user_id, kind, file_ext, declared_bytes, size_bytes,
       small_bytes, small_key, width, height, ready_at, sent_at, holding_cleared_at)
     select f.id, $1, big.id, gen_random_uuid(), 'photo', 'jpg', 200000, 200000, 4000, gen_random_uuid(), 800, 600, now(), now(), now() from f, big`,
    [BIG],
  );
  await step(
    "20,000 messages in the group of 1,000",
    `insert into public.chat_messages (organisation_id, conversation_id, seq, sender_user_id, client_key, body, file_id, reply_to_seq, created_at)
     select $1, big.id, i, m.users[1 + i % array_length(m.users, 1)], gen_random_uuid(),
       case when i % 5 = 0 then '@Worker No ' || (200 + i % 700) || ' please look' else 'Handover done at the north gate ' || i end,
       f.id, case when i % 8 = 0 then i - 3 end, now() - (20000 - i) * interval '15 minutes'
     from big
     join lateral (select array_agg(s.user_id) as users from public.chat_members s where s.conversation_id = big.id) m on true
     cross join generate_series(1, 20000) i left join f on f.n = i`,
    [BIG],
  );
  await db.query(
    "update public.chat_conversations set last_seq = 20000, active_at = now() where id = (select id from big)",
  );
  await db.query(
    `insert into private.chat_reactions (organisation_id, message_id, user_id, kind)
     select $1, m.id, s.user_id, (array['ok', 'done', 'thanks'])[1 + abs(hashtext(s.user_id::text)) % 3]
     from big join public.chat_messages m on m.conversation_id = big.id and m.seq > 19800
     join lateral (select user_id from public.chat_members where conversation_id = big.id order by hashtext(user_id::text || m.seq) limit
       case when m.seq % 20 = 0 then 300 else 10 end) s on true`,
    [BIG],
  );
  await db.query(
    `insert into private.chat_mentions (organisation_id, message_id, user_id, made_by)
     select $1, m.id, x.user_id, m.sender_user_id from big join public.chat_messages m on m.conversation_id = big.id and m.seq > 19000 and m.seq % 5 = 0
     join public.workers w on w.organisation_id = $1 and w.last_name = 'No ' || (200 + m.seq % 700)
     join public.memberships x on x.worker_id = w.id`,
    [BIG],
  );
  await db.query(
    `insert into public.chat_reads (organisation_id, conversation_id, user_id, read_seq)
     select $1, big.id, s.user_id, 19990 from big join public.chat_members s on s.conversation_id = big.id on conflict do nothing`,
    [BIG],
  );
  for (const { t, g } of always) await db.query(`alter table ${t} enable always trigger ${g}`);
  await db.query("commit");
  await db.query("vacuum analyze");
  const { rows: sizes } = await db.query(
    `select (select count(*) from public.chat_messages)::int as messages, (select count(*) from public.chat_conversations)::int as chats,
       (select count(*) from public.chat_members)::int as places, pg_size_pretty(pg_database_size(current_database())) as size,
       pg_size_pretty(pg_total_relation_size('public.chat_messages')) as messages_size`,
  );
  console.log(sizes[0]);
}

// ---------------------------------------------------------------------------------------------------
const people = async (org, from, to, limit = 1000) =>
  (
    await db.query(
      `select m.user_id::text as id from public.memberships m where m.organisation_id = $1 and (m.role = 'worker') = $2
       order by hashtext(m.user_id::text) offset $3 limit $4`,
      [org, from === "worker", to, limit],
    )
  ).rows.map((r) => r.id);
const claims = (uid) => JSON.stringify({ sub: uid, role: "authenticated", session_id: uid });
/** One request as PostgREST makes it: its own transaction, the person's claims, their role. */
async function ask(c, uid, sql, params) {
  const begun = performance.now();
  await c.query("begin");
  await c.query(
    "select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)",
    [claims(uid)],
  );
  const result = await c.query({ text: sql, values: params, name: sql.slice(0, 40) });
  await c.query("commit");
  return { took: performance.now() - begun, rows: result.rows };
}
const LIST = "select * from public.chat_list($1, null, null, 30)";
const PAGE = "select * from public.chat_messages_page($1, $2, null, $3, $4)";
const CHAT = "select public.chat_conversation($1, $2)";
const READ = "select public.chat_mark_read($1, $2, $3)";
const SEND = "select public.chat_send($1, $2, $3, $4)";
const bigGroup = async () =>
  (
    await db.query(
      "select id::text, last_seq::int as seq from public.chat_conversations where organisation_id = $1 and kind = 'department'",
      [BIG],
    )
  ).rows[0];

/** Managers in the group of 1,000: those someone in it reports to. */
const itsManagers = async (big, limit) =>
  (
    await db.query(
      `select m.user_id::text as id from public.memberships m join public.chat_members s on s.user_id = m.user_id
       where s.conversation_id = $1 and m.role <> 'worker' order by hashtext(m.user_id::text) limit $2`,
      [big.id, limit],
    )
  ).rows.map((r) => r.id);

async function reads() {
  const big = await bigGroup();
  const workers = await people(BIG, "worker", 0, 40);
  const managers = await itsManagers(big, 20);
  const small = (
    await db.query(
      "select organisation_id::text as org, user_id::text as id from public.memberships where organisation_id <> $1 order by hashtext(user_id::text) limit 40",
      [BIG],
    )
  ).rows;
  const each = async (name, who, sql, params) => {
    const times = [];
    for (let turn = 0; turn < 3; turn += 1) {
      for (const uid of who) times.push((await ask(db, uid, sql, params)).took);
    }
    line(name, times);
  };
  await each("list, worker of 1,000", workers, LIST, [BIG]);
  await each("list, manager of 1,000", managers, LIST, [BIG]);
  const times = [];
  for (const { org, id } of small) times.push((await ask(db, id, LIST, [org])).took);
  line("list, company of 40", times);
  await each("what one can do (chat_state), worker", workers, "select public.chat_state($1)", [
    BIG,
  ]);
  await each("100 messages of the group of 1,000, worker", workers, PAGE, [BIG, big.id, null, 100]);
  await each("100 messages of the group of 1,000, manager", managers, PAGE, [
    BIG,
    big.id,
    null,
    100,
  ]);
  await each("1 new message of it", workers, PAGE, [BIG, big.id, big.seq - 1, 50]);
  await each("the group of 1,000 itself, worker", workers, CHAT, [BIG, big.id]);
  await each("the group of 1,000 itself, manager", managers, CHAT, [BIG, big.id]);
  await each("mark it read", workers, READ, [BIG, big.id, big.seq]);
  await each(
    "people to write to, manager",
    managers,
    "select * from public.chat_contacts($1, null, null, null, 50)",
    [BIG],
  );
  await each(
    "people to write to, worker",
    workers,
    "select * from public.chat_contacts($1, null, null, null, 50)",
    [BIG],
  );
  await each(
    "the morning brief's state, worker",
    workers,
    "select public.morning_brief_state($1)",
    [BIG],
  );
  await each(
    "what the brief reads: my days",
    workers,
    "select * from public.my_timesheet_days($1, current_date - 40, current_date - 1)",
    [BIG],
  );
  // The plans of what is slow, statement by statement inside the functions.
  if (process.argv[3] === "plans") await plans(workers[0], managers[0], big);
}

async function plans(worker, manager, big) {
  await db.query("load 'auto_explain'").catch((e) => console.log("no auto_explain:", e.message));
  await db.query("set auto_explain.log_min_duration = 0.3");
  await db.query("set auto_explain.log_analyze = on");
  await db.query("set auto_explain.log_nested_statements = on");
  await db.query("set client_min_messages = log");
  const seen = [];
  db.on("notice", (n) => seen.push(n.message));
  for (const [uid, sql, params] of [
    [worker, LIST, [BIG]],
    [manager, LIST, [BIG]],
    [worker, PAGE, [BIG, big.id, null, 100]],
    [worker, CHAT, [BIG, big.id]],
  ])
    await ask(db, uid, sql, params);
  await db.query("reset client_min_messages");
  for (const text of seen) console.log(text.slice(0, 3000), "\n-----");
}

/**
 * busy [open 1000] [now|before] [seconds 30] [connections 8] [a minute 20]
 *
 * `perMinute` messages in the group of 1,000 while `open` of its people have chat open: one in five looks at
 * that group, everyone has a list. `before`: every signal read the list, and the open group with its
 * people, as in 14.1 to 14.6. `now`: the open group reads the new message alone, the list is read at most once
 * in 10 seconds with some spread. Beside it, 50 other companies write 5 messages a second.
 */
async function busy() {
  const [openCount, mode, seconds, connections, perMinute] = [
    Number(process.argv[3] ?? 1000),
    process.argv[4] ?? "now",
    Number(process.argv[5] ?? 30),
    Number(process.argv[6] ?? 8),
    Number(process.argv[7] ?? 20),
  ];
  const before = mode === "before";
  const alone = process.argv[8] === "alone";
  const big = await bigGroup();
  const managers = await itsManagers(big, 100);
  const open = [...managers, ...(await people(BIG, "worker", 0))].slice(0, openCount);
  const others = (
    await db.query(
      `select s.organisation_id::text as org, s.user_id::text as uid, s.conversation_id::text as chat
       from public.chat_members s join public.chat_conversations c on c.id = s.conversation_id and c.kind = 'direct'
       where s.organisation_id <> $1 order by random() limit 4000`,
      [BIG],
    )
  ).rows;
  const pool = await Promise.all(Array.from({ length: connections }, client));
  const free = [...pool];
  const queue = [];
  let times = {};
  const lag = [];
  const pump = () => {
    while (free.length && queue.length) {
      const c = free.pop();
      const job = queue.shift();
      ask(c, job.uid, job.sql, job.params)
        .then(({ rows }) => {
          (times[job.name] ??= []).push(performance.now() - job.asked);
          job.resolve(rows);
        })
        .catch(async (error) => {
          (times[`refused ${error.code}`] ??= []).push(performance.now() - job.asked);
          await c.query("rollback").catch(() => {});
          job.resolve(null);
        })
        .finally(() => {
          free.push(c);
          pump();
        });
    }
  };
  const put = (name, uid, sql, params) =>
    new Promise((resolve) => {
      queue.push({ name, uid, sql, params, asked: performance.now(), resolve });
      pump();
    });
  const idle = async () => {
    while (queue.length || free.length < pool.length) await new Promise((r) => setTimeout(r, 20));
  };
  // Everyone opens chat first: not part of what is measured, but timed.
  let begun = performance.now();
  await Promise.all(open.map((uid) => put("open", uid, LIST, [BIG])));
  console.log(`${open.length} people opened their list in ${ms(performance.now() - begun)} ms`);
  times = {};
  const signals = async () =>
    (
      await db
        .query("select count(*)::int as n from realtime.messages")
        .catch(() => ({ rows: [{ n: 0 }] }))
    ).rows[0].n;
  const signalsBefore = await signals();
  const cpuBefore = await cpu();

  let seq = big.seq;
  let turn = 0;
  const lists = new Map();
  begun = performance.now();
  const until = begun + seconds * 1000;
  const every = (gap, work) => {
    work();
    const timer = setInterval(() => {
      if (performance.now() < until) work();
      else clearInterval(timer);
    }, gap);
  };
  const waiting = [];
  every(60_000 / perMinute, () =>
    waiting.push(
      (async () => {
        const uid = managers[turn % managers.length];
        turn += 1;
        const asked = performance.now();
        const sent = await put("send to 1,000", uid, SEND, [
          BIG,
          big.id,
          randomUUID(),
          `Message ${turn} to all`,
        ]);
        if (!sent) return;
        seq += 1;
        const after = seq - 1;
        await Promise.all(
          open.map(async (reader, i) => {
            const jobs = [];
            // Signals reach the screens over about a second.
            await new Promise((r) => setTimeout(r, Math.random() * 1000));
            if (i % 5 === 0) {
              jobs.push(
                (async () => {
                  await Promise.all([
                    put("new messages, group open", reader, PAGE, [BIG, big.id, after, 50]),
                    ...(before ? [put("the chat, group open", reader, CHAT, [BIG, big.id])] : []),
                  ]);
                  await put("read mark", reader, READ, [BIG, big.id, after + 1]);
                  lag.push(performance.now() - asked);
                })(),
              );
            }
            if (before) jobs.push(put("list after a signal", reader, LIST, [BIG]));
            else if (!lists.has(reader)) {
              const wait = Math.max(
                0,
                (lists.get(`${reader} last`) ?? -1e9) + 10_000 - performance.now(),
              );
              lists.set(reader, true);
              jobs.push(
                (async () => {
                  await new Promise((r) => setTimeout(r, wait + Math.random() * 5_000));
                  lists.delete(reader);
                  lists.set(`${reader} last`, performance.now());
                  await put("list after a signal", reader, LIST, [BIG]);
                })(),
              );
            }
            await Promise.all(jobs);
          }),
        );
      })(),
    ),
  );
  if (!alone) {
    every(200, async () => {
      const o = others[Math.floor(Math.random() * others.length)];
      await put("send, chat of two", o.uid, SEND, [o.org, o.chat, randomUUID(), "On my way"]);
      await put("list, other companies", o.uid, LIST, [o.org]);
    });
  }
  await new Promise((r) => setTimeout(r, seconds * 1000));
  const left = queue.length;
  await Promise.all(waiting);
  await idle();
  const lasted = (performance.now() - begun) / 1000;
  const used = (await cpu()) - cpuBefore;
  console.log(
    `${mode}: ${open.length} open, ${perMinute} messages a minute to 1,000, ${connections} connections, ${seconds} s${alone ? ", nothing else" : ""}`,
  );
  for (const [name, list] of Object.entries(times)) line(name, list);
  if (lag.length) line("until those looking at it had it", lag);
  const total = Object.values(times).reduce((n, list) => n + list.length, 0);
  console.log(
    `${turn} messages, ${total} requests, ${Math.round(total / lasted)} a second over ${Math.round(lasted)} s; waiting at ${seconds} s: ${left}; signals ${(await signals()) - signalsBefore}`,
  );
  console.log(`processor ${ms(used)} ms in all, ${ms(used / turn)} ms a message to the group`);
  await Promise.all(pool.map((c) => c.end()));
}

/** Processor time the database container has used, in ms; 0 where Docker can't say. */
async function cpu() {
  const { execFileSync } = await import("node:child_process");
  try {
    const out = execFileSync(
      "docker",
      [
        "exec",
        process.env.LOAD_DB_CONTAINER ?? "supabase_db_metalira-ops",
        "cat",
        "/sys/fs/cgroup/cpuacct/cpuacct.usage",
      ],
      { encoding: "utf8" },
    );
    return Number(out) / 1e6;
  } catch {
    return 0;
  }
}

/** A server's own request: the secret key's role. */
async function server(name, sql, params, times = 1) {
  const took = [];
  let rows = [];
  for (let i = 0; i < times; i += 1) {
    const begun = performance.now();
    await db.query("begin");
    await db.query(
      `select set_config('request.jwt.claims', '{"role":"service_role"}', true), set_config('role', 'service_role', true)`,
    );
    rows = (await db.query(sql, params)).rows;
    await db.query("commit");
    took.push(performance.now() - begun);
  }
  line(name, took, `rows ${rows.length}`);
  return rows;
}

async function jobs() {
  await clock("hourly: ask every company's groups", () =>
    db.query("select private.chat_ask_all_groups()"),
  );
  for (let i = 1; i <= 4; i += 1) {
    await clock(`every minute: groups, run ${i}`, () =>
      db.query("call private.chat_catch_up_groups(20)"),
    );
  }
  const { rows } = await db.query("select count(*)::int as n from private.chat_group_work");
  console.log("companies still waiting:", rows[0].n);
  const big = await bigGroup();
  const [boss] = await itsManagers(big, 1);
  const sent = await ask(db, boss, SEND, [BIG, big.id, randomUUID(), "Alert this"]);
  const message = sent.rows[0].chat_send.id;
  for (let i = 1; i <= 3; i += 1) {
    await server(
      `alerts for a message to 1,000, 100 people, ${i}`,
      "select * from public.phone_alert_claim_chat($1, $2, 100)",
      [message, KEY],
    );
  }
  await server(
    "the brief's alerts at 07:30, 100 people",
    "select * from private.phone_alert_claim_briefs($1, 100, (current_date + time '07:30') at time zone 'Africa/Lagos')",
    [KEY],
    1,
  ).catch(async (e) => {
    await db.query("rollback");
    console.log("as the server:", e.message);
  });
  const morning = "date_trunc('week', now())::date + 2";
  const everyone = "array(select w.id from public.workers w where w.organisation_id = $1)";
  await clock("  of it: published shifts of 900", () =>
    db.query(
      `select * from private.brief_shift_days($1, ${everyone}, ${morning} - 14, ${morning} + 14)`,
      [BIG],
    ),
  );
  await clock("  of it: who works today", () =>
    db.query(`select * from private.brief_working_days($1, ${everyone}, ${morning}, ${morning})`, [
      BIG,
    ]),
  );
  await clock("  of it: whose brief is ready", () =>
    db.query(`select * from private.briefs_ready_on($1, ${morning})`, [BIG]),
  );
  await clock("  of it: who may be rung now", () =>
    db.query(
      `select * from private.phone_alert_awake($1, array(select user_id from public.memberships where organisation_id = $1), (${morning} + time '07:30') at time zone 'Africa/Lagos')`,
      [BIG],
    ),
  );
  for (let i = 1; i <= 3; i += 1) {
    await clock(`the brief's alerts at 07:30, 100 people, ${i}`, () =>
      db.query(
        "select * from private.phone_alert_claim_briefs($1, 100, (date_trunc('week', now())::date + 2 + time '07:30') at time zone 'Africa/Lagos')",
        [KEY],
      ),
    );
  }
  await clock("  every round, until nobody is left", async () => {
    let told = 0;
    let rounds = 0;
    for (let more = 1; more > 0; rounds += 1) {
      more = (
        await db.query(
          `select * from private.phone_alert_claim_briefs($1, 100, (${morning} + time '07:30') at time zone 'Africa/Lagos')`,
          [KEY],
        )
      ).rowCount;
      told += more;
    }
    console.log(`  ${told} more people in ${rounds} rounds`);
  });
  await server("hourly: chat files", "select * from public.chat_files_to_sweep(300)", [], 3);
  await server(
    "hourly: reports nobody was told of",
    "select * from public.claim_chat_report_catch_up()",
    [],
    3,
  );
  await clock("daily: phone alerts' tidy", () => db.query("select private.phone_alert_tidy()"));
  if (process.argv[3] !== "plans") return;
  for (const [name, sql, params] of [
    [
      "published shifts of a company",
      `select * from private.brief_shift_days($1, ${everyone}, ${morning} - 14, ${morning} + 14)`,
      [BIG],
    ],
    [
      "the brief's alerts, a round",
      `select * from private.phone_alert_claim_briefs($1, 100, (${morning} + 7 + time '07:30') at time zone 'Africa/Lagos')`,
      [KEY],
    ],
  ]) {
    const seen = [];
    const keep = (n) => seen.push(n.message);
    await db.query("set auto_explain.log_min_duration = 20");
    await db.query("set auto_explain.log_analyze = on");
    await db.query("set auto_explain.log_nested_statements = on");
    await db.query("set client_min_messages = log");
    db.on("notice", keep);
    await db.query(sql, params);
    db.off("notice", keep);
    await db.query("reset client_min_messages");
    console.log(`plans: ${name}`);
    for (const text of seen) console.log(text.slice(0, 5000), "\n-----");
  }
}

/** `tidy [many]`: also a night with this many messages due, as after a job that didn't run for weeks. */
async function tidy() {
  const old = async () =>
    (
      await db.query(
        "select count(*)::int as n from public.chat_messages where created_at < now() - interval '12 months'",
      )
    ).rows[0].n;
  console.log("messages over 12 months old:", await old());
  await clock("nightly: 12 months, an ordinary night", () => db.query("call private.chat_tidy()"));
  console.log("left:", await old());
  await clock("nightly: again, nothing to do", () => db.query("call private.chat_tidy()"));
  const many = Number(process.argv[3] ?? 0);
  if (!many) return;
  await db.query("begin");
  const { rows: always } = await db.query(
    "select quote_ident(tgname) as g from pg_trigger where tgrelid = 'public.chat_messages'::regclass and tgenabled = 'A'",
  );
  await db.query("alter table public.chat_messages disable trigger user");
  await db.query(
    `update public.chat_messages set created_at = now() - interval '13 months' where id in (
       select id from public.chat_messages order by created_at limit $1)`,
    [many],
  );
  await db.query("alter table public.chat_messages enable trigger user");
  for (const { g } of always)
    await db.query(`alter table public.chat_messages enable always trigger ${g}`);
  await db.query("commit");
  await clock(`nightly: ${await old()} messages due`, () => db.query("call private.chat_tidy()"));
  console.log("left:", await old());
}

const work = { seed, reads, busy, jobs, tidy }[process.argv[2]];
if (!work) throw new Error("seed, reads, busy, jobs or tidy");
try {
  await work();
} finally {
  await db.end();
}
