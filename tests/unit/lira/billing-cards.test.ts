/**
 * Slice L2.13 (Lira decisions 39, 43 and 47; docs/LIRA.md "What L2.13 built"): the billing cards'
 * prepare steps (names to ids, defaults, "which contract?"), who is offered them, the tamper
 * checks (an id or a field Lira works out, set by the model) and Confirm (the pin, the business
 * type checked again, the screen's own database function). The wider card path is tested in
 * cards.test.ts; the database checks every change again when the screen's spec runs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as fixture from "./billing-fixture";

const { BILL } = fixture;

const { loaders, proxy } = vi.hoisted(() => {
  const loaders = { current: {} as Record<string, unknown> };
  const proxy = (names: readonly string[], actual: Record<string, unknown>) => {
    const out: Record<string, unknown> = { ...actual };
    for (const name of names) {
      out[name] = (...args: unknown[]) =>
        (loaders.current[name] as (...a: unknown[]) => unknown)(...args);
    }
    return out;
  };
  return { loaders, proxy };
});
vi.mock("@/server/capabilities/ops-card-data", async (original) =>
  proxy(
    ["loadClientRefs", "loadSiteRefs", "loadContractRefs", "loadContractById"],
    await original<typeof import("@/server/capabilities/ops-card-data")>(),
  ),
);
vi.mock("@/server/capabilities/billing-card-data", async (original) =>
  proxy(
    [
      "loadBusinessType",
      "loadToday",
      "loadRateFloor",
      "loadCompanySetup",
      "loadApprovedJobsOn",
      "loadActivationFor",
      "loadPostsFor",
      "loadPostDetailFor",
      "loadAddPostFor",
    ],
    await original<typeof import("@/server/capabilities/billing-card-data")>(),
  ),
);
vi.mock("@/server/business/contracts-data", async (original) => {
  const real = await original<typeof import("@/server/business/contracts-data")>();
  const f = await import("./billing-fixture");
  return {
    ...real,
    organisationToday: async () => f.BILL_TODAY,
    rateCardFloor: async () => f.BILL_FLOOR,
    loadRateCardVersions: async (_s: unknown, _o: unknown, contractId: string) => {
      const c = (
        loaders.current.loadContractById as (
          a: unknown,
          b: string,
        ) => Promise<ReturnType<typeof f.billingContract>>
      )(null, contractId);
      const detail = await c;
      return detail
        ? {
            contract: {
              status: detail.status,
              startDate: detail.startDate,
              endDate: detail.endDate,
            },
            versions: detail.versions,
          }
        : { contract: null, versions: [] };
    },
  };
});
vi.mock("@/server/business/activation-data", async (original) => {
  const real = await original<typeof import("@/server/business/activation-data")>();
  return {
    ...real,
    loadActivationPlan: async (
      _s: unknown,
      _o: unknown,
      contractId: string,
      options: { goLiveDate?: string | null } = {},
    ) =>
      (loaders.current.loadActivationFor as (a: unknown, b: string, c: string | null) => unknown)(
        null,
        contractId,
        options.goLiveDate ?? null,
      ),
  };
});
vi.mock("@/server/business/live-changes-data", async (original) => {
  const real = await original<typeof import("@/server/business/live-changes-data")>();
  return {
    ...real,
    loadPostDetail: async (_s: unknown, _o: unknown, postId: string) =>
      (loaders.current.loadPostDetailFor as (a: unknown, b: string) => unknown)(null, postId),
    loadAddPostContext: async (_s: unknown, _o: unknown, contractId: string) =>
      (loaders.current.loadAddPostFor as (a: unknown, b: string) => unknown)(null, contractId),
  };
});

import { ALL_MODULES_ON, type BusinessType, type Modules } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import { upliftSummary } from "@/server/capabilities/billing-card-data";
import { findCapability } from "@/server/capabilities/registry";
import { BILLING_CARDS } from "@/server/lira/billing-cards";
import {
  canonicalJson,
  confirmCard,
  isCardCapability,
  LIRA_CARDS,
  LIRA_MONEY_CARDS,
  proposeCard,
  sha256Hex,
  type ConfirmDeps,
} from "@/server/lira/cards";
import type { LiraToolContext } from "@/server/lira/tools";
import type { CardStore } from "@/server/supabase/lira-cards";

vi.setConfig({ testTimeout: 60_000 });

const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000001";
const CARD = "00000000-0000-4000-8000-0000000000cc";
const TOKEN = `${CARD}.${"A".repeat(43)}`;

type Row = Record<string, unknown>;

function loadersFor(over: Record<string, unknown> = {}) {
  return { ...fixture.billingOpsLoaders(), ...fixture.billingDataLoaders(), ...over };
}

beforeEach(() => {
  loaders.current = loadersFor();
});

/** A database stand-in that records each function call and answers it. */
function fakeDb(answers: Record<string, unknown> = {}) {
  const calls: { fn: string; args: Row }[] = [];
  return {
    calls,
    rpc: async (fn: string, args: Row) => {
      calls.push({ fn, args });
      return { data: answers[fn] ?? null, error: null };
    },
  };
}

function ctx(
  role: ManagerRole,
  over: { businessType?: BusinessType; modules?: Modules } = {},
): LiraToolContext {
  return {
    supabase: fakeDb() as unknown as LiraToolContext["supabase"],
    userId: USER,
    organisationId: ORG,
    role,
    modules: over.modules ?? ALL_MODULES_ON,
    businessType: over.businessType ?? "services",
  };
}

function fakeStore(overrides: Partial<CardStore> = {}) {
  const issued: Row[] = [];
  const store: CardStore = {
    issue: async (card) => {
      issued.push(card as unknown as Row);
      return { ok: true, id: CARD };
    },
    take: async () => ({ ok: false, reason: "not_found" }),
    finish: async () => {},
    ...overrides,
  };
  return { store, issued };
}

async function propose(
  name: string,
  input: Row,
  role: ManagerRole = "owner",
  over: { businessType?: BusinessType; modules?: Modules } = {},
) {
  const { store, issued } = fakeStore();
  const out = await proposeCard(ctx(role, over), findCapability(name)!, input, store);
  return { out, stored: issued[0]?.input as Row | undefined };
}

function takes(capability: string, input: Row) {
  return fakeStore({
    take: async () => ({
      ok: true,
      capability,
      input,
      inputSha256: sha256Hex(canonicalJson(input)),
    }),
  });
}

function runAs(role: ManagerRole, supabase: unknown): ConfirmDeps["run"] {
  return async (spec, input) =>
    spec.run({
      supabase,
      userId: USER,
      organisationId: ORG,
      role,
      data: spec.schema.parse(input),
    } as never);
}

const session = (role: ManagerRole) => ({ userId: USER, organisationId: ORG, role });

const cardText = (out: Awaited<ReturnType<typeof proposeCard>>) =>
  out.ok
    ? [
        out.card.summary,
        ...out.card.changes.flatMap((c) => [c.label, c.before ?? "", c.after]),
      ].join("\n")
    : "";

const JOB = {
  client: "Kestrel Media",
  contract: "CTR-0201",
  day: "2026-12-03",
  rate: "Logo design",
};

describe("slice L2.13: the billing cards", () => {
  it("are manager cards on the screen's own specs, each a capability with a preview", () => {
    expect(Object.keys(BILLING_CARDS).sort()).toEqual([
      "contracts.activate",
      "jobs.record",
      "posts.add",
      "posts.change_requirement",
      "posts.close",
      "rate_cards.add_version",
    ]);
    for (const name of Object.keys(BILLING_CARDS)) {
      const c = findCapability(name)!;
      expect(isCardCapability(c), name).toBe(true);
      expect(LIRA_CARDS[name], name).toBe(BILLING_CARDS[name]);
    }
    // Money: a job adds billable work, a rate change moves what every later invoice bills.
    expect(LIRA_MONEY_CARDS.has("jobs.record")).toBe(true);
    expect(LIRA_MONEY_CARDS.has("rate_cards.add_version")).toBe(true);
  });

  it("never asks the model for an id", () => {
    for (const [name, config] of Object.entries(BILLING_CARDS)) {
      const keys = Object.keys((config.toolInput as unknown as { shape: object }).shape);
      for (const key of keys) expect(key, name).not.toMatch(/Id$|^id$|Ids$/);
    }
  });

  it("keeps ending a contract and cancelling a headcount change on the screen", () => {
    expect(LIRA_CARDS["contracts.end"]).toBeUndefined();
    expect(LIRA_CARDS["posts.cancel_requirement_change"]).toBeUndefined();
    expect(findCapability("contracts.end")?.agent).toBe(false);
    expect(findCapability("posts.cancel_requirement_change")?.agent).toBe(false);
  });
});

describe("decision 39: log a finished job", () => {
  it("logs a job at the rate in force that day, with the amount the invoice will carry", async () => {
    const { out, stored } = await propose("jobs.record", {
      ...JOB,
      quantity: "2",
      site: "Kestrel Studio",
      description: "Two logo options",
    });
    expect(out).toMatchObject({ ok: true });
    expect(stored).toMatchObject({
      contractId: BILL.brand,
      siteId: BILL.kestrelStudio,
      workDate: "2026-12-03",
      rateKey: "Logo design\t",
      quantity: "2",
      description: "Two logo options",
    });
    const text = cardText(out);
    expect(text).toContain("CTR-0201 · Brand retainer · Kestrel Media");
    expect(text).toContain("Logo design · ₦25,000 a job");
    expect(text).toContain("₦50,000.00 before VAT");
    expect(text).toContain("Nothing is posted or sent.");
  });

  it("defaults to one job, no fixed site and the rate's name as the description", async () => {
    const { out, stored } = await propose("jobs.record", JOB);
    expect(out).toMatchObject({ ok: true });
    expect(stored).toMatchObject({ siteId: "", quantity: "1", description: "Logo design" });
    const text = cardText(out);
    expect(text).toContain("No fixed site");
    expect(text).toContain("₦25,000.00 before VAT");
  });

  it("warns about a job on the same rate already recorded that day", async () => {
    const { out } = await propose("jobs.record", { ...JOB, day: "2026-12-01" });
    expect(cardText(out)).toContain("Already recorded that day");
    const { out: other } = await propose("jobs.record", JOB);
    expect(cardText(other)).not.toContain("Already recorded that day");
  });

  it("finds a backdated job on that day however many newer jobs there are (review L3)", async () => {
    const asked: [string, string][] = [];
    loaders.current = loadersFor({
      loadApprovedJobsOn: async (_c: unknown, contractId: string, workDate: string) => {
        asked.push([contractId, workDate]);
        // Only the day's own query finds it: a newest-200 list would have missed it.
        return workDate === "2026-09-15"
          ? [{ ...fixture.billingJobs(BILL.brand)[0]!, workDate: "2026-09-15" }]
          : [];
      },
    });
    const { out } = await propose("jobs.record", { ...JOB, day: "2026-09-15" });
    expect(cardText(out)).toContain("Already recorded that day");
    expect(asked).toContainEqual([BILL.brand, "2026-09-15"]);
  });

  it("reads that day's approved jobs with no limit (review L3)", async () => {
    const real = await vi.importActual<typeof import("@/server/capabilities/billing-card-data")>(
      "@/server/capabilities/billing-card-data",
    );
    const calls: [string, unknown[]][] = [];
    const rows = [
      {
        id: BILL.job1,
        work_date: "2026-09-15",
        site_id: BILL.kestrelStudio,
        rate_role: "Logo design",
        rate_band: null,
        quantity: 2,
        description: "Old job",
        status: "approved",
      },
    ];
    const builder: Record<string, unknown> = {};
    for (const m of ["from", "select", "eq", "order", "limit", "range"]) {
      builder[m] = (...args: unknown[]) => {
        calls.push([m, args]);
        return builder;
      };
    }
    builder.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null });
    const jobs = await real.loadApprovedJobsOn(
      { supabase: builder as never, organisationId: ORG },
      BILL.brand,
      "2026-09-15",
    );
    expect(jobs).toEqual([
      expect.objectContaining({ id: BILL.job1, band: "standard", quantity: 2, status: "approved" }),
    ]);
    expect(calls).toEqual(
      expect.arrayContaining([
        ["from", ["work_units"]],
        ["eq", ["organisation_id", ORG]],
        ["eq", ["contract_id", BILL.brand]],
        ["eq", ["kind", "job"]],
        ["eq", ["status", "approved"]],
        ["eq", ["work_date", "2026-09-15"]],
      ]),
    );
    expect(calls.map(([m]) => m)).not.toContain("limit");
    expect(calls.map(([m]) => m)).not.toContain("range");
  });

  it("asks which contract when the client has two live per job contracts", async () => {
    const { out } = await propose("jobs.record", { client: "Kestrel Media", day: "2026-12-03" });
    expect(out).toMatchObject({
      ok: false,
      refusal:
        "Kestrel Media has 2 live per job contracts: CTR-0201 (Brand retainer) and CTR-0202 (Website care). Ask the person which one.",
    });
    const { out: named } = await propose("jobs.record", {
      client: "Kestrel Media",
      contract: "Website care",
      day: "2026-12-03",
    });
    expect(named).toMatchObject({ ok: true });
  });

  it("asks which job rate when the contract has two and none was said", async () => {
    const { out } = await propose("jobs.record", { contract: "CTR-0201", day: "2026-12-03" });
    expect(out).toMatchObject({
      ok: false,
      refusal:
        "CTR-0201 has 2 job rates: Logo design, Social media post. Ask the person which one.",
    });
    const { out: wrong } = await propose("jobs.record", { ...JOB, rate: "Video" });
    expect(wrong).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("no job rate called Video"),
    });
  });

  it("refuses a day still to come, a day before go-live and a contract that isn't per job", async () => {
    expect((await propose("jobs.record", { ...JOB, day: "2026-12-05" })).out).toMatchObject({
      ok: false,
      refusal: "A job is logged once it is done: today or earlier.",
    });
    expect((await propose("jobs.record", { ...JOB, day: "2026-08-31" })).out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("went live on 2026-09-01"),
    });
    expect((await propose("jobs.record", { ...JOB, day: "3 Dec" })).out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("like 2026-12-03"),
    });
    expect(
      (await propose("jobs.record", { contract: "CTR-0203", day: "2026-12-03" })).out,
    ).toMatchObject({ ok: false, refusal: "CTR-0203 isn't a live per job contract." });
    expect((await propose("jobs.record", { ...JOB, quantity: "two" })).out).toMatchObject({
      ok: false,
      refusal: "Say how many as a whole number, like 2.",
    });
    expect((await propose("jobs.record", { ...JOB, site: "Tin Can Gate" })).out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("isn't one of CTR-0201's sites"),
    });
  });

  it("is offered only to a company that delivers services or projects", async () => {
    const { out } = await propose("jobs.record", JOB, "owner", { businessType: "workforce" });
    expect(out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("services or projects"),
    });
    // The company's own setting decides at prepare too, never the model's word for it.
    loaders.current = loadersFor({ loadBusinessType: async () => "workforce" });
    const { out: stale } = await propose("jobs.record", JOB);
    expect(stale).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("services or projects"),
    });
  });

  it("keeps the recorders' roles: never HR", async () => {
    const { out } = await propose("jobs.record", JOB, "hr");
    expect(out).toMatchObject({ ok: false });
    const { out: finance } = await propose("jobs.record", JOB, "finance");
    expect(finance).toMatchObject({ ok: true });
  });

  it("refuses an id, a rate key, a person or a date field set by the model", async () => {
    for (const [key, value] of [
      ["contractId", BILL.brand],
      ["siteId", BILL.kestrelStudio],
      ["rateKey", "Logo design\t"],
      ["workDate", "2026-12-03"],
      ["workerId", "00000000-0000-4000-8000-000000000999"],
    ] as const) {
      const { out } = await propose("jobs.record", { ...JOB, [key]: value });
      expect(out, key).toMatchObject({ ok: false });
    }
  });

  it("Confirm records the job as the person, and checks the business type again", async () => {
    const { stored } = await propose("jobs.record", JOB);
    const db = fakeDb({ record_job: { work_unit_id: BILL.job1 } });
    const done = await confirmCard(session("owner"), TOKEN, {
      store: takes("jobs.record", stored!).store,
      run: runAs("owner", db),
    });
    expect(done).toMatchObject({ ok: true, link: { href: "/app/unbilled" } });
    expect(db.calls.find((c) => c.fn === "record_job")?.args).toMatchObject({
      p_organisation_id: ORG,
      p_contract_id: BILL.brand,
      p_site_id: null,
      p_work_date: "2026-12-03",
      p_role: "Logo design",
      p_band: "standard",
      p_quantity: 1,
      p_description: "Logo design",
    });

    loaders.current = loadersFor({ loadBusinessType: async () => "workforce" });
    const switched = fakeDb();
    const refused = await confirmCard(session("owner"), TOKEN, {
      store: takes("jobs.record", stored!).store,
      run: runAs("owner", switched),
    });
    expect(refused).toMatchObject({ ok: false });
    expect(switched.calls).toEqual([]);
  });

  it("Confirm refuses when the rates or that day's jobs moved since the card", async () => {
    const { stored } = await propose("jobs.record", JOB);
    loaders.current = loadersFor({
      loadApprovedJobsOn: async () => [
        { ...fixture.billingJobs(BILL.brand)[0]!, id: BILL.job1, workDate: "2026-12-03" },
      ],
    });
    const db = fakeDb();
    const refused = await confirmCard(session("owner"), TOKEN, {
      store: takes("jobs.record", stored!).store,
      run: runAs("owner", db),
    });
    expect(refused).toMatchObject({ ok: false, message: expect.stringContaining("changed since") });
    expect(db.calls).toEqual([]);

    // A tampered stored id never reaches the database either.
    const tampered = { ...stored!, contractId: BILL.website };
    const db2 = fakeDb();
    const out = await confirmCard(session("owner"), TOKEN, {
      store: takes("jobs.record", tampered).store,
      run: runAs("owner", db2),
    });
    expect(out).toMatchObject({ ok: false });
    expect(db2.calls).toEqual([]);
  });
});

describe("decision 43: go live", () => {
  it("activates the client's draft with its posts, never sending the welcome email", async () => {
    const { out, stored } = await propose("contracts.activate", {
      client: "Harbour Freight",
      goLiveDate: "2027-01-04",
    });
    expect(out).toMatchObject({ ok: true });
    expect(stored).toMatchObject({
      contractId: BILL.dayDraft,
      goLiveDate: "2027-01-04",
      sendWelcome: "",
    });
    const text = cardText(out);
    expect(text).toContain("Active from 4 Jan 2027");
    expect(text).toContain("Gate B · Day at Tin Can Gate");
    expect(text).toContain("Mon–Fri · 06:00–18:00 · 2 required");
    expect(text).toMatch(/Welcome email\n\nNot sent/);
  });

  it("refuses the welcome email and an id from the model", async () => {
    for (const [key, value] of [
      ["sendWelcome", "on"],
      ["contractId", BILL.dayDraft],
    ] as const) {
      const { out } = await propose("contracts.activate", {
        client: "Harbour Freight",
        [key]: value,
      });
      expect(out, key).toMatchObject({ ok: false });
    }
    const { out } = await propose("contracts.activate", {
      client: "Harbour Freight",
      sendWelcome: "on",
    });
    expect(out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("never emails clients"),
    });
  });

  it("lists what blocks going live instead of a card", async () => {
    loaders.current = loadersFor({
      loadActivationFor: async (_c: unknown, contractId: string, goLive: string | null) =>
        fixture.billingActivation(contractId, goLive, { hasBillingContact: false }),
    });
    const { out } = await propose("contracts.activate", { client: "Harbour Freight" });
    expect(out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining(
        "CTR-0204 can't go live yet: The client has no billing contact.",
      ),
    });
  });

  it("refuses a contract that is already live", async () => {
    const { out } = await propose("contracts.activate", { contract: "CTR-0203" });
    expect(out).toMatchObject({ ok: false, refusal: "CTR-0203 isn't a draft contract." });
  });

  it("Confirm activates without the welcome email, and refuses a moved checklist", async () => {
    const { stored } = await propose("contracts.activate", { client: "Harbour Freight" });
    const db = fakeDb({ activate_contract: { status: "active", posts: 1, requirements: 1 } });
    const done = await confirmCard(session("ops_manager"), TOKEN, {
      store: takes("contracts.activate", stored!).store,
      run: runAs("ops_manager", db),
    });
    expect(done).toMatchObject({ ok: true, message: expect.stringContaining("No welcome email") });
    expect(db.calls.find((c) => c.fn === "activate_contract")?.args).toMatchObject({
      p_contract_id: BILL.dayDraft,
      p_send_welcome: false,
    });

    loaders.current = loadersFor({
      loadActivationFor: async (_c: unknown, contractId: string, goLive: string | null) =>
        fixture.billingActivation(contractId, goLive, { hasBillingContact: false }),
    });
    const db2 = fakeDb();
    const refused = await confirmCard(session("ops_manager"), TOKEN, {
      store: takes("contracts.activate", stored!).store,
      run: runAs("ops_manager", db2),
    });
    expect(refused).toMatchObject({ ok: false });
    expect(db2.calls).toEqual([]);
  });
});

describe("decision 43: a live contract's posts", () => {
  it("changes only what was said, from a date", async () => {
    const { out, stored } = await propose(
      "posts.change_requirement",
      { client: "Harbour Freight", post: "Gate A · Night", from: "2026-12-15", people: "3" },
      "ops_manager",
      { businessType: "workforce" },
    );
    expect(out).toMatchObject({ ok: true });
    expect(stored).toMatchObject({
      postId: BILL.postNight,
      from: "2026-12-15",
      days: ["1", "2", "3", "4", "5", "6", "7"],
      startTime: "18:00",
      endTime: "06:00",
      requiredCount: "3",
    });
    expect(cardText(out)).toContain("Gate A · Night at Tin Can Gate");
  });

  it("finds a post by its role and band, and asks which when two match", async () => {
    const { out } = await propose(
      "posts.close",
      { client: "Harbour Freight", post: "Guard", lastDay: "2026-12-31", reason: "Cover ends" },
      "owner",
      { businessType: "workforce" },
    );
    expect(out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("2 open posts on CTR-0203 match Guard"),
    });
    const { stored } = await propose(
      "posts.close",
      {
        client: "Harbour Freight",
        post: "Guard · Day",
        lastDay: "2026-12-31",
        reason: "Cover ends",
      },
      "owner",
      { businessType: "workforce" },
    );
    expect(stored).toMatchObject({
      postId: BILL.postDay,
      lastDay: "2026-12-31",
      reason: "Cover ends",
    });
  });

  it("adds a post at a client site, saying the site joins the contract", async () => {
    const { out, stored } = await propose(
      "posts.add",
      {
        client: "Harbour Freight",
        site: "Tin Can Yard",
        role: "Guard",
        band: "Night",
        from: "2026-12-20",
        days: "every day",
        startTime: "18:00",
        endTime: "06:00",
        people: "2",
      },
      "owner",
      { businessType: "workforce" },
    );
    expect(out).toMatchObject({ ok: true });
    expect(stored).toMatchObject({
      contractId: BILL.guarding,
      siteId: BILL.tinCanYard,
      addSite: "on",
      unit: "shift",
    });
    expect(cardText(out)).toContain("Adds Tin Can Yard");
  });

  it("refuses an id or the add-site switch from the model", async () => {
    const { out } = await propose(
      "posts.close",
      {
        client: "Harbour Freight",
        postId: BILL.postDay,
        post: "Gate A · Day",
        lastDay: "2026-12-31",
        reason: "x",
      },
      "owner",
      { businessType: "workforce" },
    );
    expect(out).toMatchObject({ ok: false });
    const { out: add } = await propose(
      "posts.add",
      {
        client: "Harbour Freight",
        site: "Tin Can Yard",
        addSite: "on",
        role: "Guard",
        from: "2026-12-20",
        days: "every day",
        startTime: "18:00",
        endTime: "06:00",
      },
      "owner",
      { businessType: "workforce" },
    );
    expect(add).toMatchObject({ ok: false });
  });

  it("is offered to a services company only with Shifts on", async () => {
    const input = {
      client: "Harbour Freight",
      post: "Gate A · Night",
      from: "2026-12-15",
      people: "3",
    };
    const off = await propose("posts.change_requirement", input, "owner", {
      businessType: "services",
      modules: { ...ALL_MODULES_ON, shifts: false },
    });
    expect(off.out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("Turn on Shifts"),
    });
    const on = await propose("posts.change_requirement", input, "owner", {
      businessType: "services",
    });
    expect(on.out).toMatchObject({ ok: true });
  });

  it("Confirm checks Shifts and the business type again, for all three cards (review L2)", async () => {
    const cards = [
      [
        "posts.change_requirement",
        { client: "Harbour Freight", post: "Gate A · Night", from: "2026-12-15", people: "3" },
      ],
      [
        "posts.add",
        {
          client: "Harbour Freight",
          site: "Tin Can Yard",
          role: "Guard",
          band: "Night",
          from: "2026-12-20",
          days: "every day",
          startTime: "18:00",
          endTime: "06:00",
          people: "2",
        },
      ],
      [
        "posts.close",
        { client: "Harbour Freight", post: "Gate A · Day", lastDay: "2026-12-31", reason: "Ends" },
      ],
    ] as const;
    for (const [name, input] of cards) {
      loaders.current = loadersFor();
      const { out, stored } = await propose(name, input, "owner", { businessType: "services" });
      expect(out, name).toMatchObject({ ok: true });
      // Shifts switched off between the card and the click: refused before any write.
      loaders.current = loadersFor({
        loadCompanySetup: async () => ({
          businessType: "services",
          modules: { ...ALL_MODULES_ON, shifts: false },
        }),
      });
      const db = fakeDb();
      const refused = await confirmCard(session("owner"), TOKEN, {
        store: takes(name, stored!).store,
        run: runAs("owner", db),
      });
      expect(refused, name).toMatchObject({
        ok: false,
        message: expect.stringContaining("Turn on Shifts"),
      });
      expect(db.calls, name).toEqual([]);

      // A company row the person can't read counts as off too.
      loaders.current = loadersFor({
        loadCompanySetup: async () => ({
          businessType: undefined,
          modules: { shifts: false, people: false, payroll: false },
        }),
      });
      const unread = fakeDb();
      const refusedToo = await confirmCard(session("owner"), TOKEN, {
        store: takes(name, stored!).store,
        run: runAs("owner", unread),
      });
      expect(refusedToo, name).toMatchObject({ ok: false });
      expect(unread.calls, name).toEqual([]);
    }

    // A workforce company runs staff at sites whatever the switch says: it passes the check.
    loaders.current = loadersFor({
      loadCompanySetup: async () => ({
        businessType: "workforce",
        modules: { ...ALL_MODULES_ON, shifts: false },
      }),
    });
    const [name, input] = cards[2];
    const { stored } = await propose(name, input, "owner", { businessType: "workforce" });
    const db = fakeDb({ close_post: null });
    const out = await confirmCard(session("owner"), TOKEN, {
      store: takes(name, stored!).store,
      run: runAs("owner", db),
    });
    expect(out).not.toMatchObject({ message: expect.stringContaining("Turn on Shifts") });
    expect(db.calls.length).toBeGreaterThan(0);
  });

  it("Confirm refuses when the post changed since the card", async () => {
    const { stored } = await propose(
      "posts.close",
      {
        client: "Harbour Freight",
        post: "Gate A · Day",
        lastDay: "2026-12-31",
        reason: "Cover ends",
      },
      "owner",
      { businessType: "workforce" },
    );
    loaders.current = loadersFor({
      loadPostDetailFor: async (_c: unknown, postId: string) => {
        const d = fixture.billingPostDetail(postId);
        return d && { ...d, post: { ...d.post, closedOn: "2026-12-20" } };
      },
    });
    const db = fakeDb();
    const refused = await confirmCard(session("owner"), TOKEN, {
      store: takes("posts.close", stored!).store,
      run: runAs("owner", db),
    });
    expect(refused).toMatchObject({ ok: false, message: expect.stringContaining("changed since") });
    expect(db.calls).toEqual([]);
  });
});

describe("decision 47: a rate change by percent", () => {
  const RISE = { client: "Harbour Freight", percent: "+12%", from: "2027-01-01" };

  it("moves every line from a future day as a new version, overtime too", async () => {
    const { out, stored } = await propose("rate_cards.add_version", RISE);
    expect(out).toMatchObject({ ok: true });
    expect(stored).toMatchObject({
      contractId: BILL.guarding,
      effectiveFrom: "2027-01-01",
      note: "+12% on every line, overtime too (via Lira)",
    });
    const lines = JSON.parse(String(stored!.lines)) as Row[];
    expect(lines).toEqual([
      expect.objectContaining({ role: "Guard", band: "Night", rate: "16800", otRate: "2240" }),
      expect.objectContaining({
        role: "Supervisor",
        rate: "2800",
        otRate: "4200",
        otMultiplier: "1.5",
      }),
    ]);
  });

  it("leaves overtime as it is when the person says so", async () => {
    const { stored } = await propose("rate_cards.add_version", { ...RISE, overtime: "no" });
    const lines = JSON.parse(String(stored!.lines)) as Row[];
    expect(lines).toEqual([
      expect.objectContaining({ rate: "16800", otRate: "2000" }),
      expect.objectContaining({ rate: "2800", otRate: "3750", otMultiplier: "" }),
    ]);
    expect(stored!.note).toBe("+12% on every line, overtime unchanged (via Lira)");
    // At +12% every hourly overtime is still above its rate: no warning row.
    expect(
      cardText((await propose("rate_cards.add_version", { ...RISE, overtime: "no" })).out),
    ).not.toContain("overtime below the normal rate");
  });

  it("warns, never blocks, when an hourly line's overtime would fall below its rate (review L4)", async () => {
    const { out, stored } = await propose("rate_cards.add_version", {
      ...RISE,
      percent: "+100%",
      overtime: "no",
    });
    expect(out).toMatchObject({ ok: true });
    expect(stored).toMatchObject({ contractId: BILL.guarding, effectiveFrom: "2027-01-01" });
    const text = cardText(out);
    expect(text).toContain("Check");
    expect(text).toContain("1 line would pay overtime below the normal rate: Supervisor (hour).");
    // The Guard line is a shift line: its overtime an hour is meant to be below its shift rate.
    expect(text).not.toMatch(/normal rate: [^.]*Guard/);

    const read = await upliftSummary(
      { supabase: fakeDb() as never, organisationId: ORG },
      {
        contract: "",
        client: "Harbour Freight",
        percent: "100",
        from: "2027-01-01",
        overtime: "no",
      },
    );
    expect(read.warning).toContain("Supervisor (hour)");
  });

  it("Confirm refuses once the start day has come, in the company's time zone (review L1)", async () => {
    const { stored } = await propose("rate_cards.add_version", RISE);
    expect(stored).toMatchObject({ effectiveFrom: "2027-01-01" });
    for (const today of ["2027-01-01", "2027-01-02"]) {
      loaders.current = loadersFor({ loadToday: async () => today });
      const db = fakeDb({ add_rate_card_version: BILL.vDraft });
      const refused = await confirmCard(session("owner"), TOKEN, {
        store: takes("rate_cards.add_version", stored!).store,
        run: runAs("owner", db),
      });
      expect(refused, today).toMatchObject({
        ok: false,
        message: expect.stringContaining("hasn't started"),
      });
      expect(db.calls, today).toEqual([]);
    }
    // The day before the start still saves.
    loaders.current = loadersFor({ loadToday: async () => "2026-12-31" });
    const db = fakeDb({ add_rate_card_version: BILL.vDraft });
    const done = await confirmCard(session("owner"), TOKEN, {
      store: takes("rate_cards.add_version", stored!).store,
      run: runAs("owner", db),
    });
    expect(done).toMatchObject({ ok: true });
    expect(db.calls.map((c) => c.fn)).toContain("add_rate_card_version");
  });

  it("refuses today, the past, a percent out of range and a draft contract", async () => {
    for (const [over, text] of [
      [{ from: "2026-12-04" }, "hasn't started"],
      [{ from: "2026-11-01" }, "hasn't started"],
      [{ percent: "150%" }, "-50% to +100%"],
      [{ percent: "0" }, "-50% to +100%"],
      [{ client: "", contract: "CTR-0204" }, "CTR-0204 isn't a live contract."],
    ] as const) {
      const { out } = await propose("rate_cards.add_version", { ...RISE, ...over });
      expect(out, JSON.stringify(over)).toMatchObject({
        ok: false,
        refusal: expect.stringContaining(text),
      });
    }
  });

  it("asks which contract when the client has two live ones", async () => {
    const { out } = await propose("rate_cards.add_version", { ...RISE, client: "Kestrel Media" });
    expect(out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining(
        "Kestrel Media has 2 live contracts: CTR-0201 (Brand retainer) and CTR-0202 (Website care)",
      ),
    });
  });

  it("refuses lines, a start date, a note or an id set by the model", async () => {
    for (const [key, value] of [
      ["lines", "[]"],
      ["effectiveFrom", "2027-01-01"],
      ["note", "Agreed"],
      ["contractId", BILL.guarding],
    ] as const) {
      const { out } = await propose("rate_cards.add_version", { ...RISE, [key]: value });
      expect(out, key).toMatchObject({ ok: false });
    }
  });

  it("is a contract editor's card: never Finance or HR", async () => {
    expect((await propose("rate_cards.add_version", RISE, "finance")).out).toMatchObject({
      ok: false,
    });
    expect((await propose("rate_cards.add_version", RISE, "hr")).out).toMatchObject({ ok: false });
    expect((await propose("rate_cards.add_version", RISE, "ops_manager")).out).toMatchObject({
      ok: true,
    });
  });

  it("Confirm adds the version as the person, and refuses when the rate card moved", async () => {
    const { stored } = await propose("rate_cards.add_version", RISE);
    const db = fakeDb({ add_rate_card_version: BILL.vDraft });
    const done = await confirmCard(session("owner"), TOKEN, {
      store: takes("rate_cards.add_version", stored!).store,
      run: runAs("owner", db),
    });
    expect(done).toMatchObject({ ok: true });
    const call = db.calls.find((c) => c.fn === "add_rate_card_version");
    expect(call?.args).toMatchObject({
      p_contract_id: BILL.guarding,
      p_effective_from: "2027-01-01",
      p_note: "+12% on every line, overtime too (via Lira)",
    });
    expect(call?.args.p_lines).toEqual([
      expect.objectContaining({
        role: "Guard",
        band: "Night",
        rate_kobo: "1680000",
        ot_rate_kobo: "224000",
      }),
      expect.objectContaining({ role: "Supervisor", rate_kobo: "280000", ot_rate_kobo: "420000" }),
    ]);

    const moved = fixture.billingContract(BILL.guarding)!;
    loaders.current = loadersFor({
      loadContractById: async (_c: unknown, id: string) =>
        id === BILL.guarding
          ? {
              ...moved,
              versions: [
                { ...moved.versions[0]!, effectiveTo: "2026-12-31" },
                { ...moved.versions[0]!, id: BILL.vDraft, effectiveFrom: "2027-01-01" },
              ],
            }
          : fixture.billingContract(id),
    });
    const db2 = fakeDb();
    const refused = await confirmCard(session("owner"), TOKEN, {
      store: takes("rate_cards.add_version", stored!).store,
      run: runAs("owner", db2),
    });
    expect(refused).toMatchObject({ ok: false, message: expect.stringContaining("changed since") });
    expect(db2.calls).toEqual([]);
  });

  it("the read works the change out line by line and changes nothing", async () => {
    const out = await upliftSummary(
      { supabase: fakeDb() as never, organisationId: ORG },
      { contract: "", client: "Harbour Freight", percent: "12", from: "2027-01-01", overtime: "" },
    );
    expect(out).toMatchObject({
      contract: "CTR-0203 · Night guarding",
      change: "+12%",
      overtime: "moves too",
      newRatesFrom: "1 Jan 2027",
      currentRatesFrom: "1 Jul 2026",
    });
    expect(out.lines[0]).toMatchObject({
      rateBefore: expect.stringContaining("15,000"),
      rateAfter: expect.stringContaining("16,800"),
    });
    await expect(
      upliftSummary(
        { supabase: fakeDb() as never, organisationId: ORG },
        { contract: "CTR-0203", client: "", percent: "+12%", from: "2026-12-01", overtime: "" },
      ),
    ).rejects.toThrow("hasn't started");
  });
});
