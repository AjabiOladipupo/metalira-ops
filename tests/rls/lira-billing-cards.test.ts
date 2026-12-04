/**
 * Slice L2.13 (docs/LIRA.md "What L2.13 built") against the real database: Lira's billing cards
 * read as the person under their own row-level security (prepare, preview and pin), and Confirm
 * runs the screen's own spec and database function as the person, so the database's checks hold
 * on the card path too. A services company logs a job, makes a draft live (no welcome email) and
 * raises its rates by a percent from tomorrow as a new dated version; HR, another company and a
 * card whose rates moved since it was shown are refused, and nothing is written.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import { ALL_MODULES_ON } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import { findCapability } from "@/server/capabilities/registry";
import { runMutation } from "@/server/identity/mutate";
import { canonicalJson, confirmCard, proposeCard, sha256Hex } from "@/server/lira/cards";
import type { LiraToolContext } from "@/server/lira/tools";
import type { CardStore } from "@/server/supabase/lira-cards";
import type { Json } from "@/types/db";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const CARD = "00000000-0000-4000-8000-0000000000cc";
const TOKEN = `${CARD}.${"A".repeat(43)}`;

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let contractId: string;
const today = lagosToday();

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
const tomorrow = addDays(today, 1);

type Row = Record<string, unknown>;

function ctx(user: TestUser, orgId: string, role: ManagerRole): LiraToolContext {
  return {
    supabase: user.client as LiraToolContext["supabase"],
    userId: user.id,
    organisationId: orgId,
    role,
    modules: ALL_MODULES_ON,
    businessType: "services",
  };
}

async function propose(user: TestUser, orgId: string, role: ManagerRole, name: string, input: Row) {
  let stored: Row | undefined;
  const store: CardStore = {
    issue: async (card) => {
      stored = (card as unknown as { input: Row }).input;
      return { ok: true, id: CARD };
    },
    take: async () => ({ ok: false, reason: "not_found" }),
    finish: async () => {},
  };
  const out = await proposeCard(ctx(user, orgId, role), findCapability(name)!, input, store);
  return { out, stored };
}

async function confirm(
  user: TestUser,
  orgId: string,
  role: ManagerRole,
  name: string,
  stored: Row,
) {
  const store: CardStore = {
    issue: async () => ({ ok: false, reason: "failed" }) as never,
    take: async () => ({
      ok: true,
      capability: name,
      input: stored,
      inputSha256: sha256Hex(canonicalJson(stored)),
    }),
    finish: async () => {},
  };
  return confirmCard({ userId: user.id, organisationId: orgId, role }, TOKEN, {
    store,
    run: (spec, input) =>
      runMutation(
        { supabase: user.client, userId: user.id, organisationId: orgId, role },
        spec,
        input,
      ),
  });
}

async function setServices(orgId: string) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query("update public.organisations set business_type = 'services' where id = $1", [
      orgId,
    ]);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function jobCount(): Promise<number> {
  const { rows } = await db.query<{ n: string }>(
    "select count(*)::text as n from public.work_units where contract_id = $1",
    [contractId],
  );
  return Number(rows[0]!.n);
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("l213-owner", "Kestrel Studio");
  other = await createTenantUser("l213-other", "Another Studio");
  hr = await createTestUser("l213-hr");
  const member = await admin
    .from("memberships")
    .insert({ organisation_id: owner.orgId, user_id: hr.id, role: "hr" });
  expect(member.error).toBeNull();
  await setServices(owner.orgId);
  await setServices(other.orgId);

  const { data: client, error } = await admin
    .from("clients")
    .insert({ organisation_id: owner.orgId, name: "Bloom Skincare" })
    .select("id")
    .single();
  expect(error).toBeNull();
  const contact = await admin.from("client_contacts").insert({
    organisation_id: owner.orgId,
    client_id: client!.id,
    name: "Accounts",
    email: `accounts+${client!.id.slice(0, 8)}@example.com`,
    role: "billing",
    is_primary: true,
  } as never);
  expect(contact.error).toBeNull();
  const { data: id, error: contractError } = await owner.client.rpc("create_contract", {
    p_organisation_id: owner.orgId,
    p_contract: {
      client_id: client!.id,
      name: "Brand retainer",
      type: "per_job",
      start_date: today,
      end_date: null,
      billing_frequency: "on_completion",
    } as Json,
    p_site_ids: [],
  });
  expect(contractError).toBeNull();
  contractId = id!;
  const card = await owner.client.rpc("save_draft_rate_card", {
    p_organisation_id: owner.orgId,
    p_contract_id: contractId,
    p_effective_from: today,
    p_lines: [
      {
        role: "Logo design",
        band: "standard",
        unit: "job",
        rate_kobo: "25000001",
        service_type: "services",
      },
    ] as Json,
  });
  expect(card.error).toBeNull();
});

afterAll(async () => {
  await db?.end();
});

describe("L2.13 billing cards on the real database", () => {
  it("makes the draft live through the card, never sending the welcome email", async () => {
    const { out, stored } = await propose(owner, owner.orgId, "owner", "contracts.activate", {
      client: "Bloom Skincare",
    });
    expect(out).toMatchObject({ ok: true });
    expect(stored).toMatchObject({ contractId, sendWelcome: "" });
    const done = await confirm(owner, owner.orgId, "owner", "contracts.activate", stored!);
    expect(done).toMatchObject({ ok: true });
    const { rows } = await db.query<{ status: string }>(
      "select status from public.contracts where id = $1",
      [contractId],
    );
    expect(rows[0]!.status).toBe("active");
    const { rows: sent } = await db.query<{ n: string }>(
      `select count(*)::text as n from public.audit_log
       where organisation_id = $1 and action = 'contract.welcome_sent'`,
      [owner.orgId],
    );
    expect(sent[0]!.n).toBe("0");
  });

  it("logs a job through the card at the rate card's amount, with no fixed site", async () => {
    const { out, stored } = await propose(owner, owner.orgId, "owner", "jobs.record", {
      client: "Bloom Skincare",
      day: today,
      quantity: "2",
    });
    expect(out).toMatchObject({ ok: true });
    expect(out.ok && out.card.changes).toContainEqual(
      expect.objectContaining({ label: "Amount", after: "₦500,000.02 before VAT" }),
    );
    const before = await jobCount();
    const done = await confirm(owner, owner.orgId, "owner", "jobs.record", stored!);
    expect(done).toMatchObject({ ok: true });
    expect(await jobCount()).toBe(before + 1);
  });

  it("refuses HR, and another company, on the card path; nothing is written", async () => {
    const { out } = await propose(hr, owner.orgId, "hr", "jobs.record", {
      client: "Bloom Skincare",
      day: today,
    });
    expect(out).toMatchObject({ ok: false });

    const { out: elsewhere } = await propose(other, other.orgId, "owner", "jobs.record", {
      client: "Bloom Skincare",
      day: today,
    });
    expect(elsewhere).toMatchObject({
      ok: false,
      refusal: expect.stringMatching(/Bloom Skincare/),
    });

    // A card made in one company and confirmed in another never reaches the function.
    const { stored } = await propose(owner, owner.orgId, "owner", "jobs.record", {
      client: "Bloom Skincare",
      day: today,
    });
    const before = await jobCount();
    const crossed = await confirm(other, other.orgId, "owner", "jobs.record", stored!);
    expect(crossed).toMatchObject({ ok: false });
    expect(await jobCount()).toBe(before);
  });

  it("raises every rate by a percent from tomorrow as a new version, the old one closing today", async () => {
    const { out, stored } = await propose(owner, owner.orgId, "owner", "rate_cards.add_version", {
      client: "Bloom Skincare",
      percent: "+12%",
      from: tomorrow,
    });
    expect(out).toMatchObject({ ok: true });
    const done = await confirm(owner, owner.orgId, "owner", "rate_cards.add_version", stored!);
    expect(done).toMatchObject({ ok: true });
    const { rows } = await db.query<{
      from: string;
      to: string | null;
      rate: string;
      note: string | null;
    }>(
      `select r.effective_from::text as from, r.effective_to::text as to, l.rate_kobo::text as rate, r.note
       from public.rate_cards r join public.rate_card_lines l on l.rate_card_id = r.id
       where r.contract_id = $1 order by r.effective_from`,
      [contractId],
    );
    // 25,000,001 × 1.12 = 28,000,001.12 → 28,000,001 kobo, rounded half up once.
    expect(rows).toEqual([
      { from: today, to: today, rate: "25000001", note: null },
      {
        from: tomorrow,
        to: null,
        rate: "28000001",
        note: "+12% on every line, overtime too (via Lira)",
      },
    ]);
  });

  it("refuses at Confirm a rate card that moved since the card was shown", async () => {
    const dayAfter = addDays(today, 2);
    const { stored } = await propose(owner, owner.orgId, "owner", "rate_cards.add_version", {
      client: "Bloom Skincare",
      percent: "-5%",
      from: dayAfter,
    });
    expect(stored).toBeDefined();
    // Someone adds a version on the screen in between.
    const screen = await owner.client.rpc("add_rate_card_version", {
      p_organisation_id: owner.orgId,
      p_contract_id: contractId,
      p_effective_from: addDays(today, 3),
      p_lines: [
        {
          role: "Logo design",
          band: "standard",
          unit: "job",
          rate_kobo: "30000000",
          service_type: "services",
        },
      ] as Json,
    });
    expect(screen.error).toBeNull();
    const refused = await confirm(owner, owner.orgId, "owner", "rate_cards.add_version", stored!);
    expect(refused).toMatchObject({ ok: false, message: expect.stringContaining("changed since") });
    const { rows } = await db.query<{ n: string }>(
      "select count(*)::text as n from public.rate_cards where contract_id = $1 and effective_from = $2",
      [contractId, dayAfter],
    );
    expect(rows[0]!.n).toBe("0");
  });
});
