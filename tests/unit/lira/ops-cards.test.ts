/**
 * Role parity ops manager (docs/LIRA.md "What role parity ops manager built"): each card's
 * prepare step (names to ids, defaults, refusals), its pin (Confirm refuses when the row moved)
 * and the previews' wording. The card path itself (role, area, schema, stored card, Confirm) is
 * tested in cards.test.ts; the database checks each change again when the screen's spec runs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { OPS, opsContacts, opsContract, opsSite, opsLoaders } from "./ops-fixture";

const loaders = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@/server/capabilities/ops-card-data", async (original) => {
  const actual = await original<typeof import("@/server/capabilities/ops-card-data")>();
  const proxied: Record<string, unknown> = { ...actual };
  for (const name of [
    "loadClientRefs",
    "loadSiteRefs",
    "loadSiteDetailById",
    "loadCheckpointSiteId",
    "loadContractSetting",
    "loadClientContacts",
    "loadContactClientId",
    "loadContractRefs",
    "loadContractById",
    "loadContractDocs",
    "loadDocumentContractId",
    "loadHeadcountFor",
    "loadSiteUse",
  ]) {
    proxied[name] = (...args: unknown[]) =>
      (loaders.current[name] as (...a: unknown[]) => unknown)(...args);
  }
  return proxied;
});

import { accessFromRole, areaHiddenMessage } from "@/lib/access";
import { findCapability } from "@/server/capabilities/registry";
import {
  describeClientStatus,
  describeContactRemoval,
  describeContactUpdate,
  contractVatLabel,
  type ContractSetting,
  describeCreateContract,
  describeGeofenceChange,
  describeMoveCheckpoint,
  describeSiteStatus,
  describeUpdateContract,
} from "@/server/capabilities/ops-card-previews";
import { findClientRef, findSiteRef } from "@/server/capabilities/ops-card-data";
import { isCardCapability, LIRA_CARDS, type CardConfig } from "@/server/lira/cards";
import { OPS_CARDS, parseDays } from "@/server/lira/ops-cards";

const ORG = "00000000-0000-4000-8000-000000000001";
const ctx = { supabase: {}, organisationId: ORG, userId: "u1", role: "ops_manager" } as never;
const SETTING: ContractSetting = {
  vatRegistered: true,
  vatTreatment: "standard",
  vatReference: null,
  clientTermsDays: null,
  companyTermsDays: 30,
};
const card = (name: string): CardConfig => OPS_CARDS[name]!;
const prepare = (name: string, raw: Record<string, unknown>) => card(name).prepare!(ctx, raw);
const pin = (name: string, data: unknown) => card(name).pin!(ctx, data as never);

beforeEach(() => {
  loaders.current = opsLoaders();
});

describe("role parity ops manager: the cards", () => {
  it("are manager write cards on the screen's own specs, each a capability with a preview", () => {
    for (const name of Object.keys(OPS_CARDS)) {
      const c = findCapability(name)!;
      expect(c, name).toBeDefined();
      expect(isCardCapability(c), name).toBe(true);
      expect(LIRA_CARDS[name], name).toBe(OPS_CARDS[name]);
      expect(c.roles, name).toContain("ops_manager");
    }
  });

  it("never asks the model for an id", () => {
    for (const [name, config] of Object.entries(OPS_CARDS)) {
      const keys = config.toolInput
        ? Object.keys((config.toolInput as unknown as { shape: object }).shape)
        : Object.keys(config.fields);
      for (const key of keys) expect(key, name).not.toMatch(/Id$|^id$|Ids$/);
    }
  });

  it("keeps the screen-only actions off cards", () => {
    for (const name of ["checkpoints.rotate_qr", "contracts.end", "office_posts.add"]) {
      expect(OPS_CARDS[name], name).toBeUndefined();
      expect(LIRA_CARDS[name], name).toBeUndefined();
    }
    // Going live, rates and jobs are slice L2.13's own cards (src/server/lira/billing-cards.ts),
    // not role parity's.
    for (const name of ["contracts.activate", "rate_cards.add_version", "jobs.record"]) {
      expect(OPS_CARDS[name], name).toBeUndefined();
      expect(LIRA_CARDS[name], name).toBeDefined();
    }
  });
});

describe("finding clients and sites by name", () => {
  it("refuses a site name two clients share until the client is said", async () => {
    const sites = await opsLoaders().loadSiteRefs();
    expect(findSiteRef(sites, "Apapa Warehouse 1", "")).toBe(
      '2 sites are called Apapa Warehouse 1. Say which client\'s site it is, or "office" for your own office.',
    );
    expect(findSiteRef(sites, "apapa  warehouse 1", "marina vi tower")).toMatchObject({
      id: OPS.apapaM,
    });
    expect(findSiteRef(sites, "Head office", "office")).toMatchObject({ id: OPS.office });
    expect(findSiteRef(sites, "Ikeja Depot", "")).toBe(
      "No open site called Ikeja Depot was found.",
    );
    expect(findSiteRef(sites, "Ikeja Depot", "", { archived: true })).toMatchObject({
      id: OPS.oldSite,
    });
  });

  it("refuses an archived client except for a restore", async () => {
    const clients = await opsLoaders().loadClientRefs();
    expect(findClientRef(clients, "Old Mutual Estates")).toBe(
      "Old Mutual Estates is archived. Restore the client first.",
    );
    expect(findClientRef(clients, "Old Mutual Estates", { archived: true })).toMatchObject({
      id: OPS.archived,
    });
    expect(findClientRef(clients, "Nobody Ltd")).toBe("No client called Nobody Ltd was found.");
  });
});

describe("clients and contacts", () => {
  it("archives by name and pins the client and its live contracts", async () => {
    expect(
      await prepare("clients.set_status", { client: "Marina VI Tower", status: "archived" }),
    ).toEqual({ clientId: OPS.marina, status: "archived" });
    const before = await pin("clients.set_status", { clientId: OPS.marina });
    loaders.current = {
      ...opsLoaders(),
      loadContractRefs: async () => [],
    };
    expect(await pin("clients.set_status", { clientId: OPS.marina })).not.toBe(before);
  });

  it("says live contracts stay billed when a client is archived", () => {
    const preview = describeClientStatus(
      { name: "Marina VI Tower", status: "active" },
      "archived",
      1,
    );
    expect(preview.changes.map((c) => c.after)).toContain(
      "1 contract stays live and billed. End a contract on its page to stop its rotas and billing.",
    );
    expect(describeClientStatus({ name: "X", status: "archived" }, "archived", 0).changes).toEqual(
      [],
    );
  });

  it("keeps a contact's other fields and refuses two contacts with the same name", async () => {
    expect(
      await prepare("contacts.update", {
        client: "Coastline Logistics",
        contact: "Chi Eze",
        name: "Chiamaka Eze",
      }),
    ).toEqual({
      contactId: OPS.chi,
      name: "Chiamaka Eze",
      email: "chi@coastline.example",
      phone: "",
      isPrimary: "on",
    });
    loaders.current = {
      ...opsLoaders(),
      loadClientContacts: async () => [
        ...opsContacts(OPS.coastline),
        { ...opsContacts(OPS.coastline)[2]!, id: OPS.bayo, name: "Ada Obi", role: "ops" },
      ],
    };
    expect(
      await prepare("contacts.remove", { client: "Coastline Logistics", contact: "Ada Obi" }),
    ).toBe("Coastline Logistics has 2 contacts called Ada Obi. Say their role.");
    expect(
      await prepare("contacts.remove", {
        client: "Coastline Logistics",
        contact: "Ada Obi",
        role: "billing",
      }),
    ).toEqual({ contactId: OPS.ada });
  });

  it("refuses to take a role's primary away without another", async () => {
    expect(
      await prepare("contacts.update", {
        client: "Coastline Logistics",
        contact: "Ada Obi",
        makePrimary: "no",
      }),
    ).toBe("A role always keeps a primary contact. Make another contact primary instead.");
  });

  it("names the contact the database makes primary next", () => {
    const preview = describeContactRemoval(opsContacts(OPS.coastline), OPS.ada);
    expect(preview.changes[1]).toEqual({
      label: "Primary billing contact",
      before: "Ada Obi",
      after: "Bayo Ade",
    });
    const update = describeContactUpdate(opsContacts(OPS.coastline), {
      contactId: OPS.bayo,
      name: "Bayo Ade",
      email: "bayo@coastline.example",
      phone: null,
      isPrimary: true,
    });
    expect(update.changes).toEqual([
      { label: "Primary billing contact", before: "Ada Obi", after: "Bayo Ade" },
    ]);
  });

  it("pins the client's contacts", async () => {
    const before = await pin("contacts.remove", { contactId: OPS.ada });
    loaders.current = {
      ...opsLoaders(),
      loadClientContacts: async (_c: unknown, id: string) => opsContacts(id).slice(1),
    };
    expect(await pin("contacts.remove", { contactId: OPS.ada })).not.toBe(before);
  });
});

describe("sites, geofences and checkpoints", () => {
  it("keeps what the person didn't mention and clears a field said as none", async () => {
    expect(
      await prepare("sites.update", {
        site: "Lekki Yard",
        state: "Ogun",
        address: "none",
      }),
    ).toEqual({
      siteId: OPS.lekki,
      name: "Lekki Yard",
      address: "",
      state: "Ogun",
      landmark: "",
    });
  });

  it("sets a circle only, keeping the site's radius when none is said", async () => {
    expect(
      await prepare("sites.set_geofence", {
        site: "Apapa Warehouse 1",
        client: "Marina VI Tower",
        lat: "6.45",
        lng: "3.37",
      }),
    ).toEqual({ siteId: OPS.apapaM, mode: "circle", lat: "6.45", lng: "3.37", radiusM: "150" });
    expect(await prepare("sites.set_geofence", { site: "Lekki Yard", lat: "", lng: "" })).toMatch(
      /^Give the centre as latitude and longitude/,
    );
  });

  it("keeps the coordinates out of the model's sentence", () => {
    const preview = describeGeofenceChange(opsSite(OPS.apapaC), {
      kind: "circle",
      centre: { lat: 6.45, lng: 3.37 },
      radiusM: 200,
    });
    expect(preview.summary).toBe("Sets Apapa Warehouse 1's geofence to a 200 m circle.");
    expect(preview.summary).not.toMatch(/6\.4|3\.3/);
    expect(preview.changes[0]!.after).toContain("6.45");
  });

  it("finds an archived site for a restore and names the office", async () => {
    expect(await prepare("sites.set_status", { site: "Ikeja Depot", status: "active" })).toEqual({
      siteId: OPS.oldSite,
      status: "active",
    });
    expect(
      describeSiteStatus(opsSite(OPS.office), "archived", { liveContracts: 0, shiftsFromToday: 0 })
        .summary,
    ).toContain("Archives the office Head office.");
  });

  it("finds a checkpoint by name at the named site", async () => {
    expect(
      await prepare("checkpoints.move", {
        site: "Apapa Warehouse 1",
        client: "Coastline Logistics",
        checkpoint: "back fence",
        direction: "up",
      }),
    ).toEqual({ checkpointId: OPS.fence, direction: "up" });
    expect(
      await prepare("checkpoints.retire", {
        site: "Apapa Warehouse 1",
        client: "Coastline Logistics",
        checkpoint: "Front door",
      }),
    ).toBe("Apapa Warehouse 1 has no active checkpoint called Front door.");
    expect(describeMoveCheckpoint(opsSite(OPS.apapaC), OPS.gate, "up").changes).toEqual([]);
  });

  it("pins the site's checkpoints in order", async () => {
    const before = await pin("checkpoints.rename", { checkpointId: OPS.gate });
    loaders.current = {
      ...opsLoaders(),
      loadSiteDetailById: async (_c: unknown, id: string) => {
        const site = opsSite(id);
        return site && { ...site, checkpoints: [...site.checkpoints].reverse() };
      },
    };
    expect(await pin("checkpoints.rename", { checkpointId: OPS.gate })).not.toBe(before);
  });
});

describe("draft contracts and documents", () => {
  it("starts a contract from the screen's defaults", async () => {
    expect(
      await prepare("contracts.create", {
        client: "Coastline Logistics",
        name: "Lekki patrols",
        startDate: "2027-02-01",
      }),
    ).toEqual({
      clientId: OPS.coastline,
      name: "Lekki patrols",
      type: "manned_post",
      startDate: "2027-02-01",
      endDate: "",
      billingFrequency: "monthly",
      billingTermsDays: "",
      vatApplies: "on",
      coverageTargetBps: "",
      responseMinutes: "",
      slaNotes: "",
      siteIds: [OPS.apapaC, OPS.lekki],
    });
    expect(
      await prepare("contracts.create", {
        client: "Old Mutual Estates",
        name: "X",
        startDate: "2027-01-01",
      }),
    ).toBe("Old Mutual Estates is archived. Restore the client first.");
    expect(
      await prepare("contracts.create", {
        client: "Coastline Logistics",
        name: "X",
        startDate: "2027-01-01",
        sites: "Ikeja Depot",
      }),
    ).toBe("The client has no open site called Ikeja Depot.");
  });

  it("says nothing is billed until the contract goes live", () => {
    const preview = describeCreateContract(
      {
        name: "Lekki patrols",
        type: "manned_post",
        startDate: "2027-02-01",
        endDate: null,
        billingFrequency: "monthly",
        billingTermsDays: null,
        vatApplies: true,
        coverageTargetBps: null,
        responseMinutes: null,
        slaNotes: null,
        reference: null,
      },
      ["Lekki Yard"],
      SETTING,
    );
    expect(preview.changes.find((c) => c.label === "Reference")!.after).toBe("The next CTR number");
    expect(preview.changes.at(-1)!.label).toBe("Billing");
    expect(preview.summary).toContain("Nothing is billed until it goes live.");
  });

  it("changes a draft only, keeping its terms, and refuses a live one", async () => {
    expect(
      await prepare("contracts.update", { contract: "CTR-0002", responseMinutes: "30" }),
    ).toEqual({
      contractId: OPS.draft,
      name: "Apapa guarding",
      type: "manned_post",
      startDate: "2027-01-01",
      endDate: "",
      billingFrequency: "monthly",
      billingTermsDays: "30",
      vatApplies: "on",
      coverageTargetBps: "98",
      responseMinutes: "30",
      slaNotes: "",
      siteIds: [OPS.apapaC],
    });
    expect(await prepare("contracts.update", { contract: "Tower cleaning", name: "X" })).toBe(
      "CTR-0001 is live, so its terms can't change. Its rates change from a date on its Rate card tab.",
    );
    expect(await prepare("contracts.update", { contract: "CTR-0002" })).toMatch(
      /^Say what to change/,
    );
    expect(describeUpdateContract(opsContract(OPS.live), {} as never, [], SETTING).changes).toEqual(
      [],
    );
  });

  it("refuses two contracts with the same name until the reference is said", async () => {
    loaders.current = {
      ...opsLoaders(),
      loadContractRefs: async () =>
        opsLoaders()
          .loadContractRefs()
          .then((rows) => rows.map((r) => ({ ...r, name: "Guarding" }))),
    };
    expect(await prepare("contracts.update", { contract: "Guarding", name: "Y" })).toBe(
      "2 contracts are called Guarding. Say its reference (CTR-…).",
    );
  });

  it("pins the draft's terms", async () => {
    const before = await pin("contracts.update", { contractId: OPS.draft });
    loaders.current = {
      ...opsLoaders(),
      loadContractById: async (_c: unknown, id: string) => {
        const c = opsContract(id);
        return c && { ...c, status: "active" as const };
      },
    };
    expect(await pin("contracts.update", { contractId: OPS.draft })).not.toBe(before);
  });

  it("removes a document by title or kind, with a reason", async () => {
    expect(
      await prepare("contract_documents.remove", {
        contract: "CTR-0002",
        document: "insurance",
        reason: "Wrong contract",
      }),
    ).toEqual({ documentId: OPS.insurance, reason: "Wrong contract" });
    expect(
      await prepare("contract_documents.remove", { contract: "CTR-0002", document: "insurance" }),
    ).toBe("Say why the document is removed; the reason is kept with it.");
  });
});

describe("headcount", () => {
  it("reads days the way people say them", () => {
    expect(parseDays("Mon-Fri")).toEqual(["1", "2", "3", "4", "5"]);
    expect(parseDays("weekdays")).toEqual(["1", "2", "3", "4", "5"]);
    expect(parseDays("Sat, Sun")).toEqual(["6", "7"]);
    expect(parseDays("Fri to Mon")).toEqual(["1", "5", "6", "7"]);
    expect(parseDays("every day")).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
    expect(parseDays("someday")).toBeNull();
  });

  it("adds a row at the contract's only site", async () => {
    expect(
      await prepare("headcount.add", {
        contract: "CTR-0002",
        role: "Cleaner",
        days: "weekdays",
        startTime: "08:00",
        endTime: "16:00",
      }),
    ).toEqual({
      contractId: OPS.draft,
      siteId: OPS.apapaC,
      postName: "",
      role: "Cleaner",
      band: "",
      unit: "shift",
      days: ["1", "2", "3", "4", "5"],
      startTime: "08:00",
      endTime: "16:00",
      requiredCount: "1",
      notes: "",
    });
  });

  it("refuses a post that names two rows, and a live contract", async () => {
    expect(await prepare("headcount.remove", { contract: "CTR-0002", post: "Gate A" })).toBe(
      "2 headcount rows match Gate A. Say the site and the band, like Gate A · Night at Apapa Warehouse 3.",
    );
    expect(
      await prepare("headcount.remove", { contract: "CTR-0002", post: "Gate A · Night" }),
    ).toEqual({ contractId: OPS.draft, headcountId: OPS.row1 });
    expect(await prepare("headcount.remove", { contract: "CTR-0001", post: "Gate A" })).toBe(
      "CTR-0001 is live, so its headcount is frozen. Live posts change on the contract page.",
    );
  });

  it("changes only what was said", async () => {
    expect(
      await prepare("headcount.update", {
        contract: "CTR-0002",
        post: "Gate A · Day",
        people: "2",
      }),
    ).toEqual({
      contractId: OPS.draft,
      headcountId: OPS.row2,
      siteId: OPS.apapaC,
      postName: "Gate A",
      role: "Guard",
      band: "Day",
      unit: "shift",
      days: ["1", "2", "3", "4", "5"],
      startTime: "06:00",
      endTime: "18:00",
      requiredCount: "2",
      notes: "",
    });
  });

  it("pins the rows", async () => {
    const before = await pin("headcount.remove", { contractId: OPS.draft });
    loaders.current = {
      ...opsLoaders(),
      loadHeadcountFor: async (_c: unknown, id: string) => {
        const hc = await opsLoaders().loadHeadcountFor(_c, id);
        return { ...hc, lines: hc.lines.slice(1) };
      },
    };
    expect(await pin("headcount.remove", { contractId: OPS.draft })).not.toBe(before);
  });
});

describe("review fixes (money and security reviews of PR #149)", () => {
  it("M1: says VAT as invoices will treat it", () => {
    expect(contractVatLabel(true, SETTING)).toBe("Standard, 7.5%");
    expect(contractVatLabel(false, SETTING)).toBe("Not charged on this contract");
    expect(contractVatLabel(true, { ...SETTING, vatRegistered: false })).toBe(
      "Not charged: the company isn't VAT registered",
    );
    expect(
      contractVatLabel(true, { ...SETTING, vatTreatment: "exempt", vatReference: "MSN-1" }),
    ).toBe("Exempt (diplomatic mission) · ref. MSN-1");
  });

  it("M1: pins the contract's VAT treatment", async () => {
    const before = await pin("contracts.update", { contractId: OPS.draft });
    loaders.current = {
      ...opsLoaders(),
      loadContractById: async (_c: unknown, id: string) => {
        const c = opsContract(id);
        return c && { ...c, vatTreatment: "zero_rated" as const, vatReference: "HUM-1" };
      },
    };
    expect(await pin("contracts.update", { contractId: OPS.draft })).not.toBe(before);
  });

  it("L3: an unsaid payment term is the client's, or the company's", () => {
    const base = {
      name: "Lekki patrols",
      type: "manned_post" as const,
      startDate: "2027-02-01",
      endDate: null,
      billingFrequency: "monthly" as const,
      billingTermsDays: null,
      vatApplies: true,
      coverageTargetBps: null,
      responseMinutes: null,
      slaNotes: null,
      reference: null,
    };
    const terms = (s: ContractSetting) =>
      describeCreateContract(base, [], s).changes.find((c) => c.label === "Payment terms")!.after;
    expect(terms(SETTING)).toBe("Company terms (30 days)");
    expect(terms({ ...SETTING, clientTermsDays: 45 })).toBe("Client terms (45 days)");
  });

  it("M2: refuses to archive a site with shifts rostered from today", async () => {
    loaders.current = {
      ...opsLoaders(),
      loadSiteUse: async () => ({ liveContracts: 1, shiftsFromToday: 3 }),
    };
    expect(await prepare("sites.set_status", { site: "Lekki Yard", status: "archived" })).toBe(
      "3 shifts are on the rota here from today. Archive it on the site page after moving or cancelling them.",
    );
    // A restore isn't refused.
    expect(await prepare("sites.set_status", { site: "Ikeja Depot", status: "active" })).toEqual({
      siteId: OPS.oldSite,
      status: "active",
    });
    expect(
      describeSiteStatus(opsSite(OPS.lekki), "archived", { liveContracts: 0, shiftsFromToday: 2 })
        .changes,
    ).toEqual([]);
  });

  it("M2: says what archiving does to clock-in and pins the counts", async () => {
    const preview = describeSiteStatus(opsSite(OPS.apapaM), "archived", {
      liveContracts: 1,
      shiftsFromToday: 0,
    });
    expect(preview.changes.at(-1)).toEqual({
      label: "Clock-in and contracts",
      after:
        "1 live contract covers this site and stays live; workers can't clock in here while it is archived",
    });
    const before = await pin("sites.set_status", { siteId: OPS.apapaM });
    loaders.current = {
      ...opsLoaders(),
      loadSiteUse: async () => ({ liveContracts: 2, shiftsFromToday: 0 }),
    };
    expect(await pin("sites.set_status", { siteId: OPS.apapaM })).not.toBe(before);
  });

  it("L1: says what an archived client can't have until restored", () => {
    const preview = describeClientStatus(
      { name: "Marina VI Tower", status: "active" },
      "archived",
      0,
    );
    expect(preview.changes).toContainEqual({
      label: "Until restored",
      after: "No new mappings, live post changes or activations",
    });
  });

  it("L2: pins the rates the weekly total is priced at", async () => {
    const version = (rate: bigint) => ({
      id: "00000000-0000-4000-8000-0000000000f1",
      effectiveFrom: "2027-01-01",
      effectiveTo: null,
      note: null,
      lines: [
        {
          role: "Guard",
          band: "Night",
          unit: "shift" as const,
          rateKobo: rate,
          currency: "NGN" as const,
          otRateKobo: null,
          otMultiplierBps: null,
          serviceType: "security" as never,
          whtRateBps: 500,
        },
      ],
    });
    const at = (rate: bigint) => async (_c: unknown, id: string) => {
      const hc = await opsLoaders().loadHeadcountFor(_c, id);
      return { ...hc, contract: hc.contract && { ...hc.contract, versions: [version(rate)] } };
    };
    loaders.current = { ...opsLoaders(), loadHeadcountFor: at(1_500_000n) };
    const before = await pin("headcount.remove", { contractId: OPS.draft });
    loaders.current = { ...opsLoaders(), loadHeadcountFor: at(1_600_000n) };
    expect(await pin("headcount.remove", { contractId: OPS.draft })).not.toBe(before);
  });

  it("L5: words an ended contract as ended", async () => {
    loaders.current = {
      ...opsLoaders(),
      loadContractRefs: async () =>
        (await opsLoaders().loadContractRefs()).map((c) => ({ ...c, status: "ended" as const })),
      loadContractById: async (_c: unknown, id: string) => {
        const c = opsContract(id);
        return c && { ...c, status: "ended" as const };
      },
    };
    expect(await prepare("contracts.update", { contract: "CTR-0002", name: "X" })).toBe(
      "CTR-0002 has ended, so its terms can't change.",
    );
    expect(await prepare("headcount.remove", { contract: "CTR-0002", post: "Gate A · Day" })).toBe(
      "CTR-0002 has ended, so its headcount can't change.",
    );
  });

  it("Security L1: refuses an office before the card for a role that can't see Settings", async () => {
    const noSettings = {
      ...(ctx as object),
      access: { ...accessFromRole("ops_manager"), areas: new Set(["clients"]) },
    } as never;
    const result = await card("sites.update").prepare!(noSettings, {
      site: "Head office",
      client: "office",
      state: "Ogun",
    });
    expect(result).toBe(areaHiddenMessage("settings"));
    expect(
      await card("checkpoints.add").prepare!(noSettings, {
        site: "Head office",
        client: "office",
        name: "Front desk",
      }),
    ).toBe(areaHiddenMessage("settings"));
    // A client's site is still found for that role.
    expect(
      await card("sites.update").prepare!(noSettings, { site: "Lekki Yard", state: "Ogun" }),
    ).toMatchObject({ siteId: OPS.lekki });
  });

  it("Security L2: matches contacts by name and role, never by email", async () => {
    expect(
      await prepare("contacts.remove", {
        client: "Coastline Logistics",
        contact: "ada@coastline.example",
      }),
    ).toBe("Coastline Logistics has no active contact called ada@coastline.example.");
    loaders.current = {
      ...opsLoaders(),
      loadClientContacts: async () => [
        ...opsContacts(OPS.coastline),
        { ...opsContacts(OPS.coastline)[1]!, id: OPS.chi, name: "Ada Obi" },
      ],
    };
    expect(
      await prepare("contacts.remove", {
        client: "Coastline Logistics",
        contact: "Ada Obi",
        role: "billing",
      }),
    ).toBe(
      "Coastline Logistics has 2 billing contacts called Ada Obi. Make that change on the client page.",
    );
  });

  it("Security L3: keeps old and new emails and phones out of the model's sentence", () => {
    const contacts = opsContacts(OPS.coastline);
    const update = describeContactUpdate(contacts, {
      contactId: OPS.ada,
      name: "Ada Obi",
      email: "ada.new@coastline.example",
      phone: "08039999999",
      isPrimary: true,
    });
    const removal = describeContactRemoval(contacts, OPS.ada);
    for (const preview of [update, removal]) {
      for (const value of [
        "ada@coastline.example",
        "ada.new@coastline.example",
        "08030000001",
        "08039999999",
      ]) {
        expect(preview.summary).not.toContain(value);
      }
    }
    // The card shows them to the person.
    expect(update.changes).toContainEqual({
      label: "Email",
      before: "ada@coastline.example",
      after: "ada.new@coastline.example",
    });
    // The model gets the preview's summary: no card replaces it with its own sentence.
    expect(OPS_CARDS["contacts.update"]!.forModel).toBeUndefined();
    expect(OPS_CARDS["contacts.remove"]!.forModel).toBeUndefined();
  });
});
