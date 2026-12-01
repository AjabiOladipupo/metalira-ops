/**
 * Seeds the golden October 2026 work for slice 6.1's tests (the RLS suite and the Playwright
 * spec): three clients on live monthly manned_post contracts with VAT, their rate cards, posts
 * and approved Work Units, so that "Up to 31 October" prices Coastline ₦597,500, Marina ₦418,000
 * and Greenfield ₦396,000 before VAT, with Greenfield's 2 night shifts (no rate line) held out.
 * Optionally a live per_job contract with a "Deep clean" job rate, and one pending Coastline
 * night (₦15,000 at today's rates) for the estimate.
 *
 * Inserted as the database owner with ordinary triggers off for the transaction
 * (session_replication_role = replica), so a Work Unit can name a shift, timesheet day and
 * decision without building a whole roster (as tests/rls/tables/timesheet_approval.ts does). The
 * ENABLE ALWAYS guards (office sites) still run. Test-only.
 */
import { randomUUID } from "node:crypto";

import { pgClient } from "./supabase";

export interface GoldenUnbilled {
  coastline: { clientId: string; contractId: string; siteId: string; nightPostId: string };
  marina: { clientId: string; contractId: string; siteId: string };
  greenfield: { clientId: string; contractId: string; siteId: string };
  jobs?: { clientId: string; contractId: string; siteId: string; officeId: string };
}

interface Line {
  role: string;
  band: string;
  unit: "shift" | "hour" | "job";
  rate: number;
  ot?: number;
}

export async function seedGoldenUnbilled(
  orgId: string,
  options: { withJobs?: boolean; withPending?: boolean; suffix?: string } = {},
): Promise<GoldenUnbilled> {
  const db = await pgClient();
  const tag = options.suffix ?? randomUUID().slice(0, 6);
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    // VAT registered, so the queue shows VAT 7.5% (slice 6.0: no VAT for an unregistered company).
    await db.query("update public.organisations set vat_registered = true where id = $1", [orgId]);

    async function client(name: string, siteName: string) {
      const clientId = randomUUID();
      const siteId = randomUUID();
      await db.query(
        `insert into public.clients (id, organisation_id, name, legal_name, deducts_wht, withholds_vat)
         values ($1, $2, $3, $3, 'expected', false)`,
        [clientId, orgId, name],
      );
      await db.query(
        `insert into public.sites (id, organisation_id, client_id, kind, name)
         values ($1, $2, $3, 'client', $4)`,
        [siteId, orgId, clientId, siteName],
      );
      return { clientId, siteId };
    }

    async function contract(
      clientId: string,
      siteId: string,
      name: string,
      type: "manned_post" | "per_job",
      frequency: "monthly" | "on_completion",
      lines: Line[],
    ) {
      const contractId = randomUUID();
      await db.query(
        `insert into public.contracts (
           id, organisation_id, client_id, reference, name, type, start_date, go_live_date,
           billing_frequency, vat_applies, status, activated_at
         ) values ($1, $2, $3, $4, $5, $6, '2026-09-01', '2026-09-01', $7, true, 'active', now())`,
        [
          contractId,
          orgId,
          clientId,
          `CTR-${tag}-${name.slice(0, 3).toUpperCase()}`,
          name,
          type,
          frequency,
        ],
      );
      await db.query(
        `insert into public.contract_sites (organisation_id, contract_id, site_id) values ($1, $2, $3)`,
        [orgId, contractId, siteId],
      );
      const cardId = randomUUID();
      await db.query(
        `insert into public.rate_cards (id, organisation_id, contract_id, effective_from)
         values ($1, $2, $3, '2026-09-01')`,
        [cardId, orgId, contractId],
      );
      for (const [i, line] of lines.entries()) {
        await db.query(
          `insert into public.rate_card_lines (
             organisation_id, rate_card_id, role, band, unit, rate_kobo, ot_rate_kobo,
             service_type, wht_rate_bps, sort_order
           ) values ($1, $2, $3, $4, $5, $6, $7, 'services', 200, $8)`,
          [orgId, cardId, line.role, line.band, line.unit, line.rate, line.ot ?? null, i],
        );
      }
      return contractId;
    }

    async function post(
      contractId: string,
      siteId: string,
      role: string,
      band: string,
      unit: "shift" | "hour",
    ) {
      const id = randomUUID();
      await db.query(
        `insert into public.posts (
           id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, '2026-09-01')`,
        [id, orgId, contractId, siteId, `${role} ${band}`, role, band, unit],
      );
      return id;
    }

    async function units(
      contractId: string,
      siteId: string,
      postId: string,
      count: number,
      unit: "shift" | "hour",
      minutes: number,
      ot: (i: number) => number = () => 0,
      firstDay = 1,
    ) {
      for (let i = 0; i < count; i += 1) {
        const day = ((firstDay - 1 + i) % 31) + 1;
        await db.query(
          `insert into public.work_units (
             organisation_id, contract_id, site_id, post_id, shift_id, timesheet_line_id,
             worker_id, kind, work_date, unit, quantity_minutes, ot_minutes, contract_type,
             billable, approved_decision_id
           ) values ($1, $2, $3, $4, $5, $6, $7, 'shift_post', $8, $9, $10, $11, 'manned_post',
             true, $12)`,
          [
            orgId,
            contractId,
            siteId,
            postId,
            randomUUID(),
            randomUUID(),
            randomUUID(),
            `2026-10-${String(day).padStart(2, "0")}`,
            unit,
            minutes,
            ot(i),
            randomUUID(),
          ],
        );
      }
    }

    // Coastline: 22 days + 20 nights (6 with 2 h overtime) = ₦597,500.
    const c = await client("Coastline Logistics", "Apapa Warehouse 3");
    const cContract = await contract(
      c.clientId,
      c.siteId,
      "Coastline guarding",
      "manned_post",
      "monthly",
      [
        { role: "Guard", band: "Day", unit: "shift", rate: 1_250_000 },
        { role: "Guard", band: "Night", unit: "shift", rate: 1_500_000, ot: 187_500 },
      ],
    );
    const cDay = await post(cContract, c.siteId, "Guard", "Day", "shift");
    const cNight = await post(cContract, c.siteId, "Guard", "Night", "shift");
    await units(cContract, c.siteId, cDay, 22, "shift", 720);
    await units(cContract, c.siteId, cNight, 20, "shift", 720, (i) => (i < 6 ? 120 : 0));

    // Marina: 19 days of 8 h at ₦2,750 an hour = ₦418,000.
    const m = await client("Marina Towers", "Marina Tower A");
    const mContract = await contract(
      m.clientId,
      m.siteId,
      "Marina cleaning",
      "manned_post",
      "monthly",
      [{ role: "Cleaner", band: "standard", unit: "hour", rate: 275_000 }],
    );
    const mPost = await post(mContract, m.siteId, "Cleaner", "standard", "hour");
    await units(mContract, m.siteId, mPost, 19, "hour", 480);

    // Greenfield: 33 days × ₦12,000 = ₦396,000, and 2 nights with no rate line.
    const g = await client("Greenfield Estates", "Lekki Estate Gate B");
    const gContract = await contract(
      g.clientId,
      g.siteId,
      "Greenfield guarding",
      "manned_post",
      "monthly",
      [{ role: "Guard", band: "Day", unit: "shift", rate: 1_200_000 }],
    );
    const gDay = await post(gContract, g.siteId, "Guard", "Day", "shift");
    const gNight = await post(gContract, g.siteId, "Guard", "Night", "shift");
    await units(gContract, g.siteId, gDay, 33, "shift", 720);
    await units(gContract, g.siteId, gNight, 2, "shift", 720, () => 0, 14);

    if (options.withPending) {
      await db.query(
        `insert into public.timesheet_lines (
           organisation_id, timesheet_id, worker_id, work_date, shift_assignment_id, shift_id,
           post_id, site_id, scheduled_minutes, worked_minutes, status
         ) values ($1, $2, $3, '2026-10-28', $4, $5, $6, $7, 720, 720, 'pending')`,
        [orgId, randomUUID(), randomUUID(), randomUUID(), randomUUID(), cNight, c.siteId],
      );
    }

    let jobs: GoldenUnbilled["jobs"];
    if (options.withJobs) {
      const h = await client("Hubspace NG", "Yaba Tech Hub");
      const hContract = await contract(
        h.clientId,
        h.siteId,
        "Hubspace cleaning jobs",
        "per_job",
        "on_completion",
        [{ role: "Deep clean", band: "standard", unit: "job", rate: 21_600_000 }],
      );
      const { rows } = await db.query<{ id: string }>(
        `select id::text from public.sites where organisation_id = $1 and kind = 'office' limit 1`,
        [orgId],
      );
      jobs = { ...h, contractId: hContract, officeId: rows[0]?.id ?? "" };
    }

    await db.query("commit");
    return {
      coastline: { ...c, contractId: cContract, nightPostId: cNight },
      marina: { ...m, contractId: mContract },
      greenfield: { ...g, contractId: gContract },
      ...(jobs ? { jobs } : {}),
    };
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    await db.end();
  }
}
