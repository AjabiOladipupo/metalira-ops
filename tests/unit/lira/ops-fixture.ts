/**
 * Fixed rows for the role-parity ops manager cards (src/server/lira/ops-cards.ts): two clients
 * that each have a site called "Apapa Warehouse 1" (as in the simulated pilot), an office, a
 * draft and a live contract, their documents and headcount. All names are made up.
 */
import type { HeadcountLine } from "@/lib/headcount";
import type { ContractDocument } from "@/server/business/contract-documents-data";
import type { ContractDetail, ContractRow } from "@/server/business/contracts-data";
import type { ContactRow, ClientRef, SiteRef } from "@/server/capabilities/ops-card-data";
import type { SiteDetail } from "@/server/sites/sites-data";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

export const OPS = {
  coastline: id(0xc1),
  marina: id(0xc2),
  archived: id(0xc3),
  apapaC: id(0x51),
  apapaM: id(0x52),
  lekki: id(0x53),
  office: id(0x54),
  oldSite: id(0x55),
  gate: id(0x61),
  store: id(0x62),
  fence: id(0x63),
  ada: id(0x71),
  bayo: id(0x72),
  chi: id(0x73),
  draft: id(0x81),
  live: id(0x82),
  signed: id(0x91),
  insurance: id(0x92),
  row1: id(0xa1),
  row2: id(0xa2),
} as const;

export function opsClients(): ClientRef[] {
  return [
    { id: OPS.coastline, name: "Coastline Logistics", status: "active" },
    { id: OPS.marina, name: "Marina VI Tower", status: "active" },
    { id: OPS.archived, name: "Old Mutual Estates", status: "archived" },
  ];
}

export function opsSites(): SiteRef[] {
  return [
    {
      id: OPS.apapaC,
      name: "Apapa Warehouse 1",
      clientId: OPS.coastline,
      clientName: "Coastline Logistics",
      status: "active",
    },
    {
      id: OPS.apapaM,
      name: "Apapa Warehouse 1",
      clientId: OPS.marina,
      clientName: "Marina VI Tower",
      status: "active",
    },
    {
      id: OPS.lekki,
      name: "Lekki Yard",
      clientId: OPS.coastline,
      clientName: "Coastline Logistics",
      status: "active",
    },
    { id: OPS.office, name: "Head office", clientId: null, clientName: null, status: "active" },
    {
      id: OPS.oldSite,
      name: "Ikeja Depot",
      clientId: OPS.coastline,
      clientName: "Coastline Logistics",
      status: "archived",
    },
  ];
}

export function opsSite(siteId: string): SiteDetail | null {
  const ref = opsSites().find((s) => s.id === siteId);
  if (!ref) return null;
  const office = ref.clientId === null;
  return {
    id: ref.id,
    clientId: ref.clientId,
    kind: office ? "office" : "client",
    name: ref.name,
    address: "12 Wharf Road",
    state: "Lagos",
    status: ref.status as SiteDetail["status"],
    geofence: "circle",
    radiusM: 150,
    checkpointCount: siteId === OPS.apapaC ? 3 : 0,
    needsDetails: false,
    clientName: ref.clientName ?? "",
    clientStatus: "active",
    landmark: null,
    centre: { lat: 6.4474, lng: 3.3611 },
    outline: null,
    areaM2: 70_686,
    geofenceSetAt: "2026-11-20T09:00:00Z",
    checkpoints:
      siteId === OPS.apapaC
        ? [
            { id: OPS.gate, name: "Main gate", position: 1, qrRotatedAt: null },
            { id: OPS.store, name: "Store room", position: 2, qrRotatedAt: null },
            { id: OPS.fence, name: "Back fence", position: 3, qrRotatedAt: null },
          ]
        : [],
    retiredCheckpointCount: 1,
  };
}

export function opsContacts(clientId: string): ContactRow[] {
  if (clientId !== OPS.coastline) return [];
  return [
    {
      id: OPS.ada,
      clientId,
      name: "Ada Obi",
      email: "ada@coastline.example",
      phone: "08030000001",
      role: "billing",
      isPrimary: true,
    },
    {
      id: OPS.bayo,
      clientId,
      name: "Bayo Ade",
      email: "bayo@coastline.example",
      phone: null,
      role: "billing",
      isPrimary: false,
    },
    {
      id: OPS.chi,
      clientId,
      name: "Chi Eze",
      email: "chi@coastline.example",
      phone: null,
      role: "ops",
      isPrimary: true,
    },
  ];
}

export function opsContracts(): ContractRow[] {
  return [
    {
      id: OPS.draft,
      clientId: OPS.coastline,
      reference: "CTR-0002",
      name: "Apapa guarding",
      type: "manned_post",
      status: "draft",
      startDate: "2027-01-01",
      endDate: null,
      siteCount: 1,
      versions: [],
    },
    {
      id: OPS.live,
      clientId: OPS.marina,
      reference: "CTR-0001",
      name: "Tower cleaning",
      type: "manned_post",
      status: "active",
      startDate: "2026-06-01",
      endDate: null,
      siteCount: 1,
      versions: [],
    },
  ];
}

export function opsContract(contractId: string): ContractDetail | null {
  const row = opsContracts().find((c) => c.id === contractId);
  if (!row) return null;
  const draft = row.id === OPS.draft;
  return {
    id: row.id,
    clientId: row.clientId,
    clientName: draft ? "Coastline Logistics" : "Marina VI Tower",
    reference: row.reference,
    name: row.name,
    type: row.type,
    status: row.status,
    startDate: row.startDate,
    endDate: row.endDate,
    goLiveDate: draft ? null : "2026-06-01",
    startedWithoutRates: false,
    endReason: null,
    billingFrequency: "monthly",
    billingTermsDays: 30,
    vatApplies: true,
    vatTreatment: "standard",
    vatReference: null,
    vatOffBasis: null,
    vatOffNote: null,
    sla: { coverage_target_bps: 9800 },
    createdAt: "2026-11-01T09:00:00Z",
    sites: draft
      ? [{ id: OPS.apapaC, name: "Apapa Warehouse 1" }]
      : [{ id: OPS.apapaM, name: "Apapa Warehouse 1" }],
    versions: [],
  };
}

export function opsDocs(contractId: string): ContractDocument[] {
  if (contractId !== OPS.draft) return [];
  const doc = (n: string, kind: ContractDocument["kind"], title: string): ContractDocument => ({
    id: n,
    kind,
    title,
    fileName: `${kind}.pdf`,
    mimeType: "application/pdf",
    sizeBytes: 1000,
    status: "active",
    uploadedAt: "2026-11-02T09:00:00Z",
    uploadedByName: "Ops",
    removedAt: null,
    removedByName: null,
    removedReason: null,
  });
  return [
    doc(OPS.signed, "signed_contract", "Signed contract 2027"),
    doc(OPS.insurance, "insurance", "Insurance cover"),
  ];
}

export function opsLines(): HeadcountLine[] {
  return [
    {
      id: OPS.row1,
      siteId: OPS.apapaC,
      postName: "Gate A",
      role: "Guard",
      band: "Night",
      unit: "shift",
      daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
      startTime: "18:00",
      endTime: "06:00",
      requiredCount: 2,
      notes: null,
    },
    {
      id: OPS.row2,
      siteId: OPS.apapaC,
      postName: "Gate A",
      role: "Guard",
      band: "Day",
      unit: "shift",
      daysOfWeek: [1, 2, 3, 4, 5],
      startTime: "06:00",
      endTime: "18:00",
      requiredCount: 1,
      notes: null,
    },
  ];
}

export function opsHeadcount(contractId: string) {
  const row = opsContracts().find((c) => c.id === contractId);
  return {
    contract: row
      ? {
          status: row.status,
          type: row.type,
          startDate: row.startDate,
          endDate: row.endDate,
          versions: [],
        }
      : null,
    lines: contractId === OPS.draft ? opsLines() : [],
    siteNames: new Map(
      contractId === OPS.draft
        ? [[OPS.apapaC, "Apapa Warehouse 1"]]
        : [[OPS.apapaM, "Apapa Warehouse 1"]],
    ),
  };
}

/** The loaders of ops-card-data, over these rows. */
export function opsLoaders() {
  return {
    loadClientRefs: async () => opsClients(),
    loadSiteRefs: async () => opsSites(),
    loadSiteDetailById: async (_c: unknown, siteId: string) => opsSite(siteId),
    loadCheckpointSiteId: async (_c: unknown, checkpointId: string) =>
      [OPS.gate, OPS.store, OPS.fence].includes(checkpointId as typeof OPS.gate)
        ? OPS.apapaC
        : null,
    loadContractSetting: async () => ({
      vatRegistered: true,
      companyTermsDays: 30,
      clientTermsDays: null,
    }),
    loadClientContacts: async (_c: unknown, clientId: string) => opsContacts(clientId),
    loadContactClientId: async (_c: unknown, contactId: string) =>
      opsContacts(OPS.coastline).some((c) => c.id === contactId) ? OPS.coastline : null,
    loadContractRefs: async () => opsContracts(),
    loadSiteUse: async (_c: unknown, siteId: string) => ({
      liveContracts: siteId === OPS.apapaC ? 0 : siteId === OPS.apapaM ? 1 : 0,
      shiftsFromToday: 0,
    }),
    loadContractById: async (_c: unknown, contractId: string) => opsContract(contractId),
    loadContractDocs: async (_c: unknown, contractId: string) => opsDocs(contractId),
    loadDocumentContractId: async (_c: unknown, documentId: string) =>
      opsDocs(OPS.draft).some((d) => d.id === documentId) ? OPS.draft : null,
    loadHeadcountFor: async (_c: unknown, contractId: string) => opsHeadcount(contractId),
  };
}
