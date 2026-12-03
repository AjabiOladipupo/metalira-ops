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
import { createCipheriv, randomBytes, randomUUID } from "node:crypto";

import { pgClient } from "./supabase";

/**
 * An account number as src/server/crypto/pii.ts stores it for organisation_bank_accounts.
 * bank_account_enc of that row (version 1, IV, tag, ciphertext; the place bound in the AAD), with
 * PII_ENCRYPTION_KEY. Slice 6.3's PDF and email decrypt it.
 */
export function encryptCompanyAccount(number: string, orgId: string, accountId: string): string {
  const key = Buffer.from(process.env.PII_ENCRYPTION_KEY!, "base64");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(
    Buffer.concat([
      Buffer.from([1]),
      Buffer.from(`${orgId}|organisation_bank_accounts|bank_account_enc|${accountId}`, "utf8"),
    ]),
  );
  const body = Buffer.concat([cipher.update(number, "utf8"), cipher.final()]);
  return `\\x${Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), body]).toString("hex")}`;
}

export interface GoldenUnbilled {
  coastline: {
    clientId: string;
    contractId: string;
    siteId: string;
    nightPostId: string;
    /** With `forPosting`: an approved timesheet day behind one of Coastline's Work Units. */
    timesheetLineId?: string;
    workUnitId?: string;
  };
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
  options: {
    withJobs?: boolean;
    withPending?: boolean;
    suffix?: string;
    /**
     * Slice 6.2: what posting needs. Invoice numbers start at 412, the company has a TIN, RC,
     * address and an active GTBank ••••4410 account (set up alone at setup, in force since 1 Jan
     * 2026), each client has a billing contact, and one Coastline day Work Unit has a real
     * approved timesheet day (to show reopening it is refused once billed). `ownerId` names who
     * set up the account.
     */
    forPosting?: {
      ownerId: string;
      /**
       * Slice 6.3: the account's real number, stored encrypted with PII_ENCRYPTION_KEY (which
       * must be set), and the company's invoice email. Without it the ciphertext is a dummy.
       */
      accountNumber?: string;
      invoiceEmail?: string;
    };
  } = {},
): Promise<GoldenUnbilled> {
  const db = await pgClient();
  const tag = options.suffix ?? randomUUID().slice(0, 6);
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    // VAT registered, so the queue shows VAT 7.5% (slice 6.0: no VAT for an unregistered company).
    await db.query("update public.organisations set vat_registered = true where id = $1", [orgId]);
    if (options.forPosting) {
      await db.query(
        `update public.organisations
         set invoice_number_start = 412, legal_name = 'Adebayo Facility Services Ltd',
           rc_number = '1234567', tin = '12345678-0001',
           address = '12 Admiralty Way, Lekki Phase 1, Lagos', payment_terms_days = 30
         where id = $1`,
        [orgId],
      );
      const accountId = randomUUID();
      const number = options.forPosting.accountNumber;
      await db.query(
        `insert into public.organisation_bank_accounts (
           id, organisation_id, requested_by, bank_name, account_name, bank_account_enc,
           bank_account_last4, single_approver, status, decided_at, applies_after, activated_at
         ) values ($1, $2, $3, 'GTBank', 'Adebayo Facility Services Ltd',
           ${number ? "$5::text::bytea" : "decode('00', 'hex')"}, $4,
           true, 'active', '2026-01-01', '2026-01-01', '2026-01-01')`,
        [
          accountId,
          orgId,
          options.forPosting.ownerId,
          number ? number.slice(-4) : "4410",
          ...(number ? [encryptCompanyAccount(number, orgId, accountId)] : []),
        ],
      );
      if (options.forPosting.invoiceEmail) {
        await db.query("update public.organisations set invoice_email = $2 where id = $1", [
          orgId,
          options.forPosting.invoiceEmail,
        ]);
      }
    }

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
      if (options.forPosting) {
        await db.query(
          `insert into public.client_contacts (organisation_id, client_id, name, email, role, is_primary)
           values ($1, $2, 'Billing Desk', $3, 'billing', true)`,
          [orgId, clientId, `billing+${tag}-${name.slice(0, 3).toLowerCase()}@example.com`],
        );
      }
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
         ) values ($1, $2, $3, $4, $5, $6, '2026-09-01', '2026-09-01', $7, true, 'draft', now())`,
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
      // The rate card guard runs even in replica mode (slice 6.10): the past-dated card goes on
      // while the contract is a draft, then the contract goes live.
      await db.query(`update public.contracts set status = 'active' where id = $1`, [contractId]);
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
    let timesheetLineId: string | undefined;
    let workUnitId: string | undefined;
    if (options.forPosting) {
      // The 1 Oct day unit gets a real approved timesheet day (the golden total is unchanged).
      const { rows } = await db.query<{ id: string; post_id: string }>(
        `select id::text, post_id::text from public.work_units
         where organisation_id = $1 and post_id = $2 and work_date = '2026-10-01' limit 1`,
        [orgId, cDay],
      );
      workUnitId = rows[0]!.id;
      timesheetLineId = randomUUID();
      await db.query(
        `insert into public.timesheet_lines (
           id, organisation_id, timesheet_id, worker_id, work_date, shift_assignment_id, shift_id,
           post_id, site_id, scheduled_minutes, worked_minutes, status, work_unit_id
         ) values ($1, $2, $3, $4, '2026-10-01', $5, $6, $7, $8, 720, 720, 'approved', $9)`,
        [
          timesheetLineId,
          orgId,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          cDay,
          c.siteId,
          workUnitId,
        ],
      );
      await db.query("update public.work_units set timesheet_line_id = $2 where id = $1", [
        workUnitId,
        timesheetLineId,
      ]);
    }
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
      coastline: {
        ...c,
        contractId: cContract,
        nightPostId: cNight,
        ...(timesheetLineId ? { timesheetLineId, workUnitId } : {}),
      },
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
