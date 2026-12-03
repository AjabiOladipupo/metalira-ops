/**
 * Freelancer pack FP.1 and FP.2 against the real database (migration
 * 20261202100000_freelancer_no_site):
 * - FP.1: a rate line of service type 'consultancy' saved with no WHT rate gets 5%; one typed
 *   keeps its rate; an invoice line may carry the type.
 * - FP.2 done-when: a services company adds a client with no sites, makes a per job contract,
 *   activates it (no site, no geofence), records a job without a site and drafts its invoice; the
 *   invoice line names no site and the amounts are exact. The placeholder appears in no site list
 *   or contract site list (RLS), can't be changed, unlinked, mapped to, rostered or clocked in
 *   at; a workforce company's job without a site is still refused (MLJB4).
 * - Security review M1 (20261203120000_freelancer_no_site_client): another client's placeholder
 *   can't be linked to a contract (MLCO2) or take a job on it (MLJB4).
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import { createDraftsSpec } from "@/server/business/invoicing/invoices";
import { runMutation } from "@/server/identity/mutate";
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

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let workforce: TenantUser;
let hr: TestUser;
let clientId: string;
let contractId: string;
let placeholderId: string;
const today = lagosToday();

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

async function newClient(orgId: string, name: string): Promise<string> {
  const { data, error } = await admin
    .from("clients")
    .insert({ organisation_id: orgId, name })
    .select("id")
    .single();
  expect(error).toBeNull();
  const contact = await admin.from("client_contacts").insert({
    organisation_id: orgId,
    client_id: data!.id,
    name: "Accounts",
    email: `accounts+${data!.id.slice(0, 8)}@example.com`,
    role: "billing",
    is_primary: true,
  } as never);
  expect(contact.error).toBeNull();
  return data!.id;
}

async function perJobContract(user: TenantUser, client: string, siteIds: string[] = []) {
  const { data: id, error } = await user.client.rpc("create_contract", {
    p_organisation_id: user.orgId,
    p_contract: {
      client_id: client,
      name: "Brand strategy",
      type: "per_job",
      start_date: today,
      end_date: null,
      billing_frequency: "on_completion",
    } as Json,
    p_site_ids: siteIds,
  });
  expect(error).toBeNull();
  const card = await user.client.rpc("save_draft_rate_card", {
    p_organisation_id: user.orgId,
    p_contract_id: id!,
    p_effective_from: today,
    p_lines: [
      {
        role: "Strategy session",
        band: "standard",
        unit: "job",
        rate_kobo: "25000000",
        service_type: "consultancy",
      },
      {
        role: "Workshop",
        band: "standard",
        unit: "job",
        rate_kobo: "10000000",
        service_type: "consultancy",
        wht_rate_bps: 200,
      },
    ] as Json,
  });
  expect(card.error).toBeNull();
  return id!;
}

function recordJob(user: TenantUser, contract: string, site: string | null) {
  return user.client.rpc("record_job", {
    p_organisation_id: user.orgId,
    p_contract_id: contract,
    p_site_id: site as string,
    p_work_date: today,
    p_role: "Strategy session",
    p_band: "",
    p_quantity: 2,
    p_description: "Brand strategy sessions",
  });
}

async function placeholderOf(orgId: string, client: string): Promise<string | undefined> {
  const { rows } = await db.query<{ id: string }>(
    `select id::text from public.sites
     where organisation_id = $1 and client_id = $2 and is_placeholder`,
    [orgId, client],
  );
  return rows[0]?.id;
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("fp-owner", "Adaeze Consulting");
  workforce = await createTenantUser("fp-wf", "Guarding Co");
  hr = await createTestUser("fp-hr");
  const member = await admin
    .from("memberships")
    .insert({ organisation_id: owner.orgId, user_id: hr.id, role: "hr" });
  expect(member.error).toBeNull();
  await setServices(owner.orgId);
  clientId = await newClient(owner.orgId, "Kola Foods");
  contractId = await perJobContract(owner, clientId);
  placeholderId = (await placeholderOf(owner.orgId, clientId))!;
});

afterAll(async () => {
  await db?.end();
});

describe("FP.1 consultancy WHT default", () => {
  it("gives a consultancy line with no WHT rate 5%, and keeps a typed rate", async () => {
    const { rows } = await db.query<{ role: string; service_type: string; wht: number }>(
      `select l.role, l.service_type, l.wht_rate_bps as wht
       from public.rate_card_lines l join public.rate_cards r on r.id = l.rate_card_id
       where r.contract_id = $1 order by l.role`,
      [contractId],
    );
    expect(rows).toEqual([
      { role: "Strategy session", service_type: "consultancy", wht: 500 },
      { role: "Workshop", service_type: "consultancy", wht: 200 },
    ]);
    const { rows: fn } = await db.query<{ bps: number }>(
      "select private.default_wht_rate_bps('consultancy') as bps",
    );
    expect(fn[0]!.bps).toBe(500);
  });
});

describe("FP.2 a services company's job without a site", () => {
  it("links the client's hidden placeholder to the new contract", async () => {
    expect(placeholderId).toBeDefined();
    const { rows } = await db.query<{ name: string; kind: string; geofence: string | null }>(
      "select name, kind, geofence::text from public.sites where id = $1",
      [placeholderId],
    );
    expect(rows[0]).toEqual({ name: "No fixed site", kind: "client", geofence: null });
    const { rows: links } = await db.query<{ is_placeholder: boolean }>(
      "select is_placeholder from public.contract_sites where contract_id = $1",
      [contractId],
    );
    expect(links).toEqual([{ is_placeholder: true }]);
  });

  it("activates with no site or geofence, records a job and drafts its invoice", async () => {
    const live = await owner.client.rpc("activate_contract", {
      p_organisation_id: owner.orgId,
      p_contract_id: contractId,
      p_send_welcome: false,
    });
    expect(live.error).toBeNull();

    const job = await recordJob(owner, contractId, null);
    expect(job.error).toBeNull();
    const unitId = (job.data as { work_unit_id: string }).work_unit_id;
    const { rows } = await db.query<{ site_id: string }>(
      "select site_id::text from public.work_units where id = $1",
      [unitId],
    );
    expect(rows[0]!.site_id).toBe(placeholderId);

    await runMutation(
      { supabase: owner.client, userId: owner.id, organisationId: owner.orgId, role: "owner" },
      createDraftsSpec,
      { upTo: today, clientIds: clientId },
    );
    const { rows: lines } = await db.query<{
      description: string;
      amount: string;
      wht: string;
      service_type: string;
      site_id: string;
    }>(
      `select l.description, l.amount_kobo::text as amount, l.expected_wht_kobo::text as wht,
         l.service_type, l.site_id::text
       from public.invoice_lines l join public.invoices i on i.id = l.invoice_id
       where i.organisation_id = $1 and i.contract_id = $2 and i.lifecycle = 'draft'`,
      [owner.orgId, contractId],
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]!.description).not.toMatch(/No fixed site/);
    expect(lines[0]!.amount).toBe("50000000");
    expect(lines[0]!.wht).toBe("2500000");
    expect(lines[0]!.service_type).toBe("consultancy");
    expect(lines[0]!.site_id).toBe(placeholderId);
  });

  it("hides the placeholder from every site and contract site list", async () => {
    for (const user of [owner, hr]) {
      const sites = await user.client.from("sites").select("id").eq("organisation_id", owner.orgId);
      expect(sites.error).toBeNull();
      expect((sites.data ?? []).map((s) => s.id)).not.toContain(placeholderId);
    }
    const links = await owner.client
      .from("contract_sites")
      .select("site_id")
      .eq("contract_id", contractId);
    expect(links.error).toBeNull();
    expect(links.data).toEqual([]);
    const fences = await owner.client.rpc("site_geofences", { p_organisation_id: owner.orgId });
    expect((fences.data ?? []).map((f) => f.site_id)).not.toContain(placeholderId);
  });

  it("can't be renamed, given a geofence or taken off its contract", async () => {
    const rename = await owner.client
      .from("sites")
      .update({ name: "Somewhere" })
      .eq("id", placeholderId)
      .select("id");
    expect(rename.data ?? []).toEqual([]);
    await expect(
      db.query("update public.sites set name = 'Somewhere' where id = $1", [placeholderId]),
    ).rejects.toMatchObject({ code: "MLNS1" });
    // A live contract's sites never come off (MLCO3, slice 2.8); on a draft, where sites may be
    // taken off, the placeholder link still stays (MLNS1).
    await expect(
      db.query("delete from public.contract_sites where contract_id = $1 and site_id = $2", [
        contractId,
        placeholderId,
      ]),
    ).rejects.toMatchObject({ code: "MLCO3" });
    const draft = await perJobContract(owner, clientId);
    await expect(
      db.query("delete from public.contract_sites where contract_id = $1 and site_id = $2", [
        draft,
        placeholderId,
      ]),
    ).rejects.toMatchObject({ code: "MLNS1" });
    await expect(
      db.query(
        "insert into public.sites (organisation_id, client_id, name) values ($1, $2, 'no fixed site')",
        [owner.orgId, clientId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("takes no checkpoints (MLNS2), like posts, people and clock-ins", async () => {
    await expect(
      db.query(
        `insert into public.site_checkpoints (organisation_id, site_id, name) values ($1, $2, 'Gate')`,
        [owner.orgId, placeholderId],
      ),
    ).rejects.toMatchObject({ code: "MLNS2" });
  });

  it("still takes a real site when one is named", async () => {
    const site = await admin
      .from("sites")
      .insert({ organisation_id: owner.orgId, client_id: clientId, name: "Kola HQ" })
      .select("id")
      .single();
    expect(site.error).toBeNull();
    // Not on the contract: refused as before.
    const job = await recordJob(owner, contractId, site.data!.id);
    expect(job.error?.code).toBe("MLJB4");
  });
});

describe("FP.2 a placeholder stays with its own client (security review M1)", () => {
  let otherClient: string;
  let otherPlaceholder: string;
  let draft: string;

  beforeAll(async () => {
    otherClient = await newClient(owner.orgId, "Oando Retail");
    await perJobContract(owner, otherClient);
    otherPlaceholder = (await placeholderOf(owner.orgId, otherClient))!;
    draft = await perJobContract(owner, clientId);
  });

  it("refuses linking another client's placeholder to a contract, for every writer (MLCO2)", async () => {
    expect(otherPlaceholder).toBeDefined();
    expect(otherPlaceholder).not.toBe(placeholderId);
    const signedIn = await owner.client
      .from("contract_sites")
      .insert({ organisation_id: owner.orgId, contract_id: draft, site_id: otherPlaceholder });
    expect(signedIn.error?.code).toBe("MLCO2");
    const secret = await admin
      .from("contract_sites")
      .insert({ organisation_id: owner.orgId, contract_id: draft, site_id: otherPlaceholder });
    expect(secret.error?.code).toBe("MLCO2");
    await expect(
      db.query(
        "insert into public.contract_sites (organisation_id, contract_id, site_id) values ($1, $2, $3)",
        [owner.orgId, draft, otherPlaceholder],
      ),
    ).rejects.toMatchObject({ code: "MLCO2" });
    const { rows } = await db.query<{ site_id: string }>(
      "select site_id::text from public.contract_sites where contract_id = $1",
      [draft],
    );
    expect(rows.map((r) => r.site_id)).toEqual([placeholderId]);
  });

  it("refuses a job on another client's placeholder (MLJB4), even if a link existed", async () => {
    const unlinked = await recordJob(owner, contractId, otherPlaceholder);
    expect(unlinked.error?.code).toBe("MLJB4");
    // Force the link the triggers now refuse, to prove record_job checks the client itself.
    await db.query("begin");
    try {
      await db.query("alter table public.contract_sites disable trigger contract_sites_guard");
      await db.query(
        "alter table public.contract_sites disable trigger contract_sites_placeholder_flag",
      );
      await db.query(
        `insert into public.contract_sites (organisation_id, contract_id, site_id, is_placeholder)
         values ($1, $2, $3, true)`,
        [owner.orgId, contractId, otherPlaceholder],
      );
      await db.query("alter table public.contract_sites enable trigger contract_sites_guard");
      await db.query(
        "alter table public.contract_sites enable always trigger contract_sites_placeholder_flag",
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
    const linked = await recordJob(owner, contractId, otherPlaceholder);
    expect(linked.error?.code).toBe("MLJB4");
  });

  it("still links the contract's own client's placeholder", async () => {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.contract_sites
       where contract_id = $1 and site_id = $2 and is_placeholder`,
      [draft, placeholderId],
    );
    expect(rows[0]!.n).toBe(1);
  });
});

describe("FP.2 workforce companies are unchanged", () => {
  let wfClient: string;
  let wfContract: string;

  beforeAll(async () => {
    wfClient = await newClient(workforce.orgId, "Marina Towers");
    const site = await admin
      .from("sites")
      .insert({
        organisation_id: workforce.orgId,
        client_id: wfClient,
        name: "Tower A",
        centre: "SRID=4326;POINT(3.4219 6.4281)",
        radius_m: 100,
      } as never)
      .select("id")
      .single();
    expect(site.error).toBeNull();
    wfContract = await perJobContract(workforce, wfClient, [site.data!.id]);
    const live = await workforce.client.rpc("activate_contract", {
      p_organisation_id: workforce.orgId,
      p_contract_id: wfContract,
      p_send_welcome: false,
    });
    expect(live.error).toBeNull();
  });

  it("makes no placeholder for a workforce contract", async () => {
    expect(await placeholderOf(workforce.orgId, wfClient)).toBeUndefined();
  });

  it("refuses a workforce job without a site (MLJB4)", async () => {
    const job = await recordJob(workforce, wfContract, null);
    expect(job.error?.code).toBe("MLJB4");
  });

  it("refuses a workforce contract with no sites at activation (MLCT3)", async () => {
    const bare = await perJobContract(workforce, wfClient);
    const live = await workforce.client.rpc("activate_contract", {
      p_organisation_id: workforce.orgId,
      p_contract_id: bare,
      p_send_welcome: false,
    });
    expect(live.error?.code).toBe("MLCT3");
  });
});
