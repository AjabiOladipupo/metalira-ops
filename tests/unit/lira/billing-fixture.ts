/**
 * Fixed rows for Lira's billing cards (slice L2.13, src/server/lira/billing-cards.ts): a client
 * with two live per job contracts (so Lira asks which), a client with a live guarding contract
 * and its posts, and a draft ready to go live. All names are made up. They sit beside the ops
 * fixture's rows (./ops-fixture.ts) without touching them.
 */
import { planActivation } from "@/lib/activation";
import type { HeadcountLine } from "@/lib/headcount";
import type { PostSite } from "@/lib/live-changes";
import type { RateCardVersion, RateLine } from "@/lib/rate-cards";
import { toRequirement, type PostRow } from "@/server/business/activation-data";
import type { ContractDetail, ContractRow } from "@/server/business/contracts-data";
import type { RecordedJob } from "@/server/business/invoicing/jobs-data";
import type { AddPostContext, PostDetail } from "@/server/business/live-changes-data";
import type { ClientRef, SiteRef } from "@/server/capabilities/ops-card-data";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

export const BILL = {
  kestrel: id(0xb01),
  harbour: id(0xb02),
  brand: id(0xb11),
  website: id(0xb12),
  guarding: id(0xb13),
  dayDraft: id(0xb14),
  vBrand: id(0xb21),
  vWebsite: id(0xb22),
  vGuarding: id(0xb23),
  vDraft: id(0xb24),
  tinCanGate: id(0xb31),
  tinCanYard: id(0xb32),
  kestrelStudio: id(0xb33),
  postNight: id(0xb41),
  postDay: id(0xb42),
  reqNight: id(0xb51),
  reqDay: id(0xb52),
  headcount: id(0xb61),
  job1: id(0xb71),
} as const;

export const BILL_TODAY = "2026-12-04";
export const BILL_FLOOR = "2026-12-05";

function line(over: Partial<RateLine> & Pick<RateLine, "role" | "unit" | "rateKobo">): RateLine {
  return {
    band: "standard",
    currency: "NGN",
    otRateKobo: null,
    otMultiplierBps: null,
    serviceType: "services",
    whtRateBps: 0,
    ...over,
  };
}

function versionsOf(contractId: string): RateCardVersion[] {
  switch (contractId) {
    case BILL.brand:
      return [
        {
          id: BILL.vBrand,
          effectiveFrom: "2026-09-01",
          effectiveTo: null,
          note: null,
          lines: [
            line({ role: "Logo design", unit: "job", rateKobo: 2_500_000n, whtRateBps: 500 }),
            line({ role: "Social media post", unit: "job", rateKobo: 1_500_000n, whtRateBps: 500 }),
          ],
        },
      ];
    case BILL.website:
      return [
        {
          id: BILL.vWebsite,
          effectiveFrom: "2026-10-01",
          effectiveTo: null,
          note: null,
          lines: [line({ role: "Site update", unit: "job", rateKobo: 1_000_000n })],
        },
      ];
    case BILL.guarding:
      return [
        {
          id: BILL.vGuarding,
          effectiveFrom: "2026-07-01",
          effectiveTo: null,
          note: null,
          lines: [
            line({
              role: "Guard",
              band: "Night",
              unit: "shift",
              rateKobo: 1_500_000n,
              otRateKobo: 200_000n,
            }),
            line({
              role: "Supervisor",
              unit: "hour",
              rateKobo: 250_000n,
              otRateKobo: 375_000n,
              otMultiplierBps: 15_000,
            }),
          ],
        },
      ];
    case BILL.dayDraft:
      return [
        {
          id: BILL.vDraft,
          effectiveFrom: "2027-01-01",
          effectiveTo: null,
          note: null,
          lines: [line({ role: "Guard", band: "Day", unit: "shift", rateKobo: 1_200_000n })],
        },
      ];
    default:
      return [];
  }
}

export function billingClients(): ClientRef[] {
  return [
    { id: BILL.kestrel, name: "Kestrel Media", status: "active" },
    { id: BILL.harbour, name: "Harbour Freight", status: "active" },
  ];
}

export function billingSites(): SiteRef[] {
  return [
    {
      id: BILL.tinCanGate,
      name: "Tin Can Gate",
      clientId: BILL.harbour,
      clientName: "Harbour Freight",
      status: "active",
    },
    {
      id: BILL.tinCanYard,
      name: "Tin Can Yard",
      clientId: BILL.harbour,
      clientName: "Harbour Freight",
      status: "active",
    },
    {
      id: BILL.kestrelStudio,
      name: "Kestrel Studio",
      clientId: BILL.kestrel,
      clientName: "Kestrel Media",
      status: "active",
    },
  ];
}

export function billingContracts(): ContractRow[] {
  const row = (
    contractId: string,
    clientId: string,
    reference: string,
    name: string,
    type: ContractRow["type"],
    status: ContractRow["status"],
    startDate: string,
  ): ContractRow => ({
    id: contractId,
    clientId,
    reference,
    name,
    type,
    status,
    startDate,
    endDate: null,
    siteCount: 1,
    versions: versionsOf(contractId),
  });
  return [
    row(BILL.brand, BILL.kestrel, "CTR-0201", "Brand retainer", "per_job", "active", "2026-09-01"),
    row(BILL.website, BILL.kestrel, "CTR-0202", "Website care", "per_job", "active", "2026-10-01"),
    row(
      BILL.guarding,
      BILL.harbour,
      "CTR-0203",
      "Night guarding",
      "manned_post",
      "active",
      "2026-07-01",
    ),
    row(
      BILL.dayDraft,
      BILL.harbour,
      "CTR-0204",
      "Day guarding",
      "manned_post",
      "draft",
      "2027-01-01",
    ),
  ];
}

export function billingContract(contractId: string): ContractDetail | null {
  const row = billingContracts().find((c) => c.id === contractId);
  if (!row) return null;
  const kestrel = row.clientId === BILL.kestrel;
  return {
    id: row.id,
    clientId: row.clientId,
    clientName: kestrel ? "Kestrel Media" : "Harbour Freight",
    reference: row.reference,
    name: row.name,
    type: row.type,
    status: row.status,
    startDate: row.startDate,
    endDate: row.endDate,
    goLiveDate: row.status === "active" ? row.startDate : null,
    startedWithoutRates: false,
    endReason: null,
    billingFrequency: "monthly",
    billingTermsDays: 30,
    vatApplies: true,
    vatTreatment: "standard",
    vatReference: null,
    vatOffBasis: null,
    vatOffNote: null,
    sla: {},
    createdAt: "2026-06-01T09:00:00Z",
    sites: kestrel
      ? [{ id: BILL.kestrelStudio, name: "Kestrel Studio" }]
      : [{ id: BILL.tinCanGate, name: "Tin Can Gate" }],
    versions: row.versions,
  };
}

/** A job already recorded on CTR-0201 (for the "Already recorded that day" row). */
export function billingJobs(contractId: string): RecordedJob[] {
  if (contractId !== BILL.brand) return [];
  return [
    {
      id: BILL.job1,
      workDate: "2026-12-01",
      siteId: BILL.kestrelStudio,
      role: "Logo design",
      band: "standard",
      quantity: 1,
      description: "Logo for the spring campaign",
      status: "approved",
      cancelReason: null,
    },
  ];
}

function headcount(): HeadcountLine[] {
  return [
    {
      id: BILL.headcount,
      siteId: BILL.tinCanGate,
      postName: "Gate B",
      role: "Guard",
      band: "Day",
      unit: "shift",
      daysOfWeek: [1, 2, 3, 4, 5],
      startTime: "06:00",
      endTime: "18:00",
      requiredCount: 2,
      notes: null,
    },
  ];
}

/** The activation plan for the draft CTR-0204, as the Activate page works it out. */
export function billingActivation(
  contractId: string,
  goLiveDate: string | null,
  options: { hasBillingContact?: boolean } = {},
) {
  const detail = billingContract(contractId);
  if (!detail) return null;
  const sites = detail.sites.map((s) => ({ ...s, archived: false, hasGeofence: true }));
  const context = {
    contract: {
      id: detail.id,
      clientId: detail.clientId,
      name: detail.name,
      reference: detail.reference,
      status: detail.status,
      type: detail.type,
      startDate: detail.startDate,
      endDate: detail.endDate,
      goLiveDate: detail.goLiveDate,
      endReason: detail.endReason,
    },
    clientName: detail.clientName,
    clientArchived: false,
    hasBillingContact: options.hasBillingContact ?? true,
    sites,
    noFixedSite: false,
  };
  const plan = planActivation({
    contract: detail,
    today: BILL_TODAY,
    goLiveDate,
    clientArchived: false,
    hasBillingContact: context.hasBillingContact,
    sites,
    versions: detail.versions,
    headcount: contractId === BILL.dayDraft ? headcount() : [],
  });
  return { context, plan };
}

const NIGHT = toRequirement({
  id: BILL.reqNight,
  effective_from: "2026-07-01",
  effective_to: null,
  days_of_week: [1, 2, 3, 4, 5, 6, 7],
  start_time: "18:00:00",
  end_time: "06:00:00",
  required_count: 2,
});

const DAY = toRequirement({
  id: BILL.reqDay,
  effective_from: "2026-07-01",
  effective_to: null,
  days_of_week: [1, 2, 3, 4, 5],
  start_time: "06:00:00",
  end_time: "18:00:00",
  required_count: 1,
});

/** CTR-0203's posts at Tin Can Gate. */
export function billingPosts(contractId: string): PostRow[] {
  if (contractId !== BILL.guarding) return [];
  const post = (postId: string, name: string, band: string, req: typeof NIGHT): PostRow => ({
    id: postId,
    name,
    siteId: BILL.tinCanGate,
    siteName: "Tin Can Gate",
    role: "Guard",
    band,
    unit: "shift",
    status: "open",
    openedOn: "2026-07-01",
    closedOn: null,
    closedReason: null,
    current: req,
    requirements: [req],
  });
  return [
    post(BILL.postNight, "Gate A · Night", "Night", NIGHT),
    post(BILL.postDay, "Gate A · Day", "Day", DAY),
  ];
}

function liveContract(contractId: string) {
  const detail = billingContract(contractId);
  if (!detail) return null;
  return {
    id: detail.id,
    clientId: detail.clientId,
    clientName: detail.clientName,
    clientArchived: false,
    name: detail.name,
    reference: detail.reference,
    status: detail.status,
    type: detail.type,
    goLiveDate: detail.goLiveDate,
    endDate: detail.endDate,
    endReason: detail.endReason,
  };
}

export function billingPostDetail(postId: string): PostDetail | null {
  const row = billingPosts(BILL.guarding).find((p) => p.id === postId);
  const contract = liveContract(BILL.guarding);
  if (!row || !contract) return null;
  return {
    contract,
    post: {
      id: row.id,
      name: row.name,
      status: row.status,
      openedOn: row.openedOn,
      closedOn: row.closedOn,
      contractId: BILL.guarding,
      siteId: row.siteId,
      siteName: row.siteName,
      role: row.role,
      band: row.band,
      unit: row.unit,
    },
    versions: row.requirements,
    changes: [],
  };
}

export function billingAddPost(contractId: string): AddPostContext | null {
  const contract = liveContract(contractId);
  if (!contract || contractId !== BILL.guarding) return null;
  const sites: PostSite[] = [
    {
      id: BILL.tinCanGate,
      name: "Tin Can Gate",
      onContract: true,
      archived: false,
      hasGeofence: true,
    },
    {
      id: BILL.tinCanYard,
      name: "Tin Can Yard",
      onContract: false,
      archived: false,
      hasGeofence: true,
    },
  ];
  return {
    contract,
    sites,
    sitePosts: {
      [BILL.tinCanGate]: [
        { name: "Gate A · Night", closedOn: null },
        { name: "Gate A · Day", closedOn: null },
      ],
    },
    rates: versionsOf(contractId),
  };
}

/** The ops-card-data loaders the billing cards go through, over these rows. */
export function billingOpsLoaders() {
  return {
    loadClientRefs: async () => billingClients(),
    loadSiteRefs: async () => billingSites(),
    loadContractRefs: async () => billingContracts(),
    loadContractById: async (_c: unknown, contractId: string) => billingContract(contractId),
  };
}

/** The billing-card-data loaders that don't go through ops-card-data, over these rows. */
export function billingDataLoaders(businessType: "services" | "workforce" = "services") {
  return {
    loadBusinessType: async () => businessType,
    loadToday: async () => BILL_TODAY,
    loadRateFloor: async () => BILL_FLOOR,
    loadCompanySetup: async () => ({
      businessType,
      modules: { shifts: true, people: true, payroll: true },
    }),
    loadApprovedJobsOn: async (_c: unknown, contractId: string, workDate: string) =>
      billingJobs(contractId).filter((j) => j.status === "approved" && j.workDate === workDate),
    loadActivationFor: async (_c: unknown, contractId: string, goLiveDate: string | null) =>
      billingActivation(contractId, goLiveDate),
    loadPostsFor: async (_c: unknown, contractId: string) => billingPosts(contractId),
    loadPostDetailFor: async (_c: unknown, postId: string) => billingPostDetail(postId),
    loadAddPostFor: async (_c: unknown, contractId: string) => billingAddPost(contractId),
  };
}
