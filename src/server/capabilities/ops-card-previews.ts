import "server-only";

import { CONTRACT_VAT_TREATMENT_LABELS, type ContractVatTreatment } from "@/lib/billing/vat";
import { inheritedTermsLabel, paymentTermsLabel } from "@/lib/company";
import { formatDate } from "@/lib/dates";
import { circleAreaM2, formatArea, formatLatLng, polygonAreaM2, type LatLng } from "@/lib/geofence";
import {
  BILLING_FREQUENCY_LABELS,
  CONTRACT_TYPE_LABELS,
  type ContractType,
  type createContractSchema,
  type updateContractSchema,
} from "@/server/business/contract-schemas";
import type { ContractDetail } from "@/server/business/contracts-data";
import {
  CONTACT_ROLE_LABELS,
  type ContactRole,
  type contactIdSchema,
  type setClientStatusSchema,
  type updateContactSchema,
} from "@/server/business/schemas";
import type {
  addCheckpointSchema,
  checkpointIdSchema,
  createOfficeSchema,
  GeofenceShape,
  moveCheckpointSchema,
  renameCheckpointSchema,
  setGeofenceSchema,
  setSiteStatusSchema,
  updateSiteSchema,
} from "@/server/sites/schemas";
import type { MutationContext } from "@/server/identity/mutate";
import type { SiteDetail } from "@/server/sites/sites-data";

import {
  loadCheckpointSiteId,
  loadClientContacts,
  loadClientRefs,
  loadContactClientId,
  loadContractById,
  loadContractRefs,
  loadContractSetting,
  loadSiteDetailById,
  loadSiteRefs,
  loadSiteUse,
  type SiteUse,
  type ContactRow,
} from "./ops-card-data";
import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * Previews for the role-parity ops manager cards (docs/LIRA.md "What role parity ops manager
 * built"): clients archived or restored, client contacts changed or removed, offices added,
 * sites changed, geofences set, sites archived, checkpoints added, renamed or retired, and draft
 * contracts added or changed. Each reads with the caller's own client (./ops-card-data.ts), so a
 * preview never shows what the caller couldn't see, and names what changes before and after.
 *
 * A geofence's coordinates are on the card's rows, never in its sentence: the model gets the
 * sentence only. No preview names a checkpoint's QR token.
 */

const NONE = "None";

type Changes = CapabilityPreview["changes"];

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-NG")} ${n === 1 ? one : many}`;
}

const roleLabel = (role: string) => CONTACT_ROLE_LABELS[role as ContactRole] ?? role;

/** A site as the card names it: "Apapa Warehouse 1 · Greenfield Foods", or "· Your office". */
export function siteLabel(site: Pick<SiteDetail, "name" | "kind" | "clientName">): string {
  return site.kind === "office"
    ? `${site.name} · Your office`
    : site.clientName
      ? `${site.name} · ${site.clientName}`
      : site.name;
}

// ---------------------------------------------------------------------------------------------
// Clients and contacts
// ---------------------------------------------------------------------------------------------

/** Archive or restore a client: the contracts it keeps, which archiving doesn't end. */
export const previewSetClientStatus: PreviewFn<typeof setClientStatusSchema> = async (ctx) => {
  const client = (await loadClientRefs(ctx)).find((c) => c.id === ctx.data.clientId);
  if (!client) return { summary: "That client wasn't found.", changes: [] };
  const live = (await loadContractRefs(ctx)).filter(
    (c) => c.clientId === client.id && c.status === "active",
  ).length;
  return describeClientStatus(client, ctx.data.status, live);
};

export function describeClientStatus(
  client: { name: string; status: string },
  status: "active" | "archived",
  liveContracts: number,
): CapabilityPreview {
  if (client.status === status) {
    return {
      summary: `${client.name} is already ${status === "archived" ? "archived" : "active"}.`,
      changes: [],
    };
  }
  const archive = status === "archived";
  const changes: Changes = [
    {
      label: "Client",
      before: archive ? "Active" : "Archived",
      after: archive ? "Archived" : "Active",
    },
    { label: "Sites, contracts and invoices", after: "Stay as they are" },
  ];
  if (archive) {
    changes.push({
      label: "Until restored",
      after: "No new mappings, live post changes or activations",
    });
  }
  if (archive && liveContracts > 0) {
    changes.push({
      label: "Live contracts",
      after: `${plural(liveContracts, "contract stays", "contracts stay")} live and billed. End a contract on its page to stop its rotas and billing.`,
    });
  }
  return {
    summary: archive
      ? `Archives ${client.name}: it leaves the active list and can be restored.`
      : `Restores ${client.name} to the active list.`,
    changes,
  };
}

/** A contact's fields before and after, and the primary it makes or keeps. */
export const previewUpdateContact: PreviewFn<typeof updateContactSchema> = async (ctx) => {
  const clientId = await loadContactClientId(ctx, ctx.data.contactId);
  const contacts = clientId ? await loadClientContacts(ctx, clientId) : [];
  return describeContactUpdate(contacts, ctx.data);
};

export function describeContactUpdate(
  contacts: readonly ContactRow[],
  data: {
    contactId: string;
    name: string;
    email: string;
    phone: string | null;
    isPrimary: boolean;
  },
): CapabilityPreview {
  const contact = contacts.find((c) => c.id === data.contactId);
  if (!contact) return { summary: "That contact wasn't found.", changes: [] };
  const role = roleLabel(contact.role);
  const changes: Changes = [];
  const fields: [string, string | null, string | null][] = [
    ["Name", contact.name, data.name],
    ["Email", contact.email, data.email],
    ["Phone", contact.phone, data.phone],
  ];
  for (const [label, before, after] of fields) {
    if ((before ?? "") !== (after ?? "")) {
      changes.push({ label, before: before || NONE, after: after || NONE });
    }
  }
  if (data.isPrimary && !contact.isPrimary) {
    const current = contacts.find((c) => c.role === contact.role && c.isPrimary);
    changes.push({
      label: `Primary ${role.toLowerCase()} contact`,
      before: current?.name ?? NONE,
      after: data.name,
    });
  }
  return {
    summary:
      changes.length === 0
        ? `Nothing changes on ${contact.name}.`
        : `Changes ${plural(changes.length, "detail", "details")} on ${contact.name}, ${role.toLowerCase()} contact.`,
    changes,
  };
}

/** Removing a contact: when it is the primary, who the database makes primary next. */
export const previewRemoveContact: PreviewFn<typeof contactIdSchema> = async (ctx) => {
  const clientId = await loadContactClientId(ctx, ctx.data.contactId);
  const contacts = clientId ? await loadClientContacts(ctx, clientId) : [];
  return describeContactRemoval(contacts, ctx.data.contactId);
};

export function describeContactRemoval(
  contacts: readonly ContactRow[],
  contactId: string,
): CapabilityPreview {
  const contact = contacts.find((c) => c.id === contactId);
  if (!contact) return { summary: "That contact wasn't found.", changes: [] };
  const role = roleLabel(contact.role);
  const changes: Changes = [
    { label: `${role} contact`, before: contact.name, after: "Removed (kept in the history)" },
  ];
  if (contact.isPrimary) {
    // As private.client_contacts_after_remove: the longest-standing other active contact of the
    // same role (contacts arrive oldest first).
    const next = contacts.find((c) => c.role === contact.role && c.id !== contact.id);
    changes.push({
      label: `Primary ${role.toLowerCase()} contact`,
      before: contact.name,
      after: next ? next.name : `None: the client has no ${role.toLowerCase()} contact left`,
    });
  }
  return {
    summary: `Removes ${contact.name} as a ${role.toLowerCase()} contact.`,
    changes,
  };
}

// ---------------------------------------------------------------------------------------------
// Offices and sites
// ---------------------------------------------------------------------------------------------

export const previewCreateOffice: PreviewFn<typeof createOfficeSchema> = ({ data }) => {
  const changes: Changes = [{ label: "Office", after: data.name }];
  if (data.address) changes.push({ label: "Address", after: data.address });
  if (data.state) changes.push({ label: "State", after: data.state });
  if (data.landmark) changes.push({ label: "Landmark", after: data.landmark });
  changes.push({ label: "Billing", after: "Never billed: an office has no client" });
  return { summary: `Adds the office ${data.name} beside Head office.`, changes };
};

export const previewUpdateSite: PreviewFn<typeof updateSiteSchema> = async (ctx) =>
  describeSiteUpdate(await loadSiteDetailById(ctx, ctx.data.siteId), ctx.data);

export function describeSiteUpdate(
  site: SiteDetail | null,
  data: { name: string; address: string | null; state: string | null; landmark: string | null },
): CapabilityPreview {
  if (!site) return { summary: "That site wasn't found.", changes: [] };
  const fields: [string, string | null, string | null][] = [
    ["Name", site.name, data.name],
    ["Address", site.address, data.address],
    ["State", site.state, data.state],
    ["Landmark", site.landmark, data.landmark],
  ];
  const changes: Changes = fields
    .filter(([, before, after]) => (before ?? "") !== (after ?? ""))
    .map(([label, before, after]) => ({ label, before: before || NONE, after: after || NONE }));
  return {
    summary:
      changes.length === 0
        ? `Nothing changes on ${site.name}.`
        : `Changes ${plural(changes.length, "detail", "details")} on ${site.name}.`,
    changes,
  };
}

/** "Circle, 150 m around 6.4474, 3.3611 (7.1 ha)" or "Outline, 5 corners (2.1 ha)". */
export function describeGeofence(
  shape:
    { kind: "circle"; centre: LatLng; radiusM: number } | { kind: "outline"; points: LatLng[] },
): string {
  if (shape.kind === "circle") {
    return `Circle, ${shape.radiusM.toLocaleString("en-NG")} m around ${formatLatLng(shape.centre)} (${formatArea(circleAreaM2(shape.radiusM))})`;
  }
  const first = shape.points[0];
  return `Outline, ${plural(shape.points.length, "corner", "corners")}${first ? ` from ${formatLatLng(first)}` : ""} (${formatArea(polygonAreaM2(shape.points))})`;
}

function currentGeofence(site: SiteDetail): string {
  if (site.geofence === "outline" && site.outline) {
    return describeGeofence({ kind: "outline", points: site.outline });
  }
  if (site.geofence === "circle" && site.centre) {
    return describeGeofence({ kind: "circle", centre: site.centre, radiusM: site.radiusM });
  }
  return "None set";
}

/**
 * The geofence before and after. The sentence names the shape and size only: the coordinates
 * are on the rows the person reads, never in the sentence the model gets.
 */
export const previewSetGeofence: PreviewFn<typeof setGeofenceSchema> = async (ctx) =>
  describeGeofenceChange(await loadSiteDetailById(ctx, ctx.data.siteId), ctx.data.shape);

export function describeGeofenceChange(
  site: SiteDetail | null,
  shape: GeofenceShape,
): CapabilityPreview {
  if (!site) return { summary: "That site wasn't found.", changes: [] };
  const after = describeGeofence(shape);
  const before = currentGeofence(site);
  if (before === after) return { summary: `${site.name}'s geofence is already that.`, changes: [] };
  const size =
    shape.kind === "circle"
      ? `a ${shape.radiusM.toLocaleString("en-NG")} m circle`
      : `an outline with ${plural(shape.points.length, "corner", "corners")}`;
  return {
    summary: `Sets ${site.name}'s geofence to ${size}.`,
    changes: [
      { label: "Geofence", before, after },
      {
        label: "Clock-in",
        after: "Clock-ins from now on are checked against the new geofence",
      },
    ],
  };
}

export const previewSetSiteStatus: PreviewFn<typeof setSiteStatusSchema> = async (ctx) => {
  const [site, use] = await Promise.all([
    loadSiteDetailById(ctx, ctx.data.siteId),
    ctx.data.status === "archived" ? loadSiteUse(ctx, ctx.data.siteId) : null,
  ]);
  return describeSiteStatus(site, ctx.data.status, use);
};

/** "3 shifts are on the rota here from today. Archive it on the site page after ...", or null. */
export function siteArchiveRefusal(use: SiteUse): string | null {
  if (use.shiftsFromToday === 0) return null;
  return `${plural(use.shiftsFromToday, "shift is", "shifts are")} on the rota here from today. Archive it on the site page after moving or cancelling them.`;
}

export function describeSiteStatus(
  site: SiteDetail | null,
  status: "active" | "archived",
  use: SiteUse | null = null,
): CapabilityPreview {
  if (!site) return { summary: "That site wasn't found.", changes: [] };
  const what = site.kind === "office" ? "office" : "site";
  if (site.status === status) {
    return { summary: `${site.name} is already ${status}.`, changes: [] };
  }
  const archive = status === "archived";
  if (archive) {
    // Claude default under the owner's delegation, 3 Dec 2026 (money review M2).
    const refusal = use ? siteArchiveRefusal(use) : "Could not check the site's shifts.";
    if (refusal) return { summary: refusal, changes: [] };
  }
  const clockIn =
    archive && use
      ? [
          {
            label: "Clock-in and contracts",
            after: `${use.liveContracts > 0 ? `${plural(use.liveContracts, "live contract covers", "live contracts cover")} this site and ${use.liveContracts === 1 ? "stays" : "stay"} live; w` : "W"}orkers can't clock in here while it is archived`,
          },
        ]
      : [];
  return {
    summary: archive
      ? `Archives the ${what} ${site.name}. Its checkpoints, assignments and history stay; it can be restored.`
      : `Restores the ${what} ${site.name}.`,
    changes: [
      {
        label: siteLabel(site),
        before: archive ? "Active" : "Archived",
        after: archive ? "Archived" : "Active",
      },
      ...(archive && site.checkpoints.length > 0
        ? [
            {
              label: "Checkpoints",
              after: `${plural(site.checkpoints.length, "checkpoint stays", "checkpoints stay")}; none can be added while archived`,
            },
          ]
        : []),
      ...clockIn,
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// Checkpoints
// ---------------------------------------------------------------------------------------------

const PRINT = "Print the QR sheet again from the site page";

export const previewAddCheckpoint: PreviewFn<typeof addCheckpointSchema> = async (ctx) =>
  describeAddCheckpoint(await loadSiteDetailById(ctx, ctx.data.siteId), ctx.data.name);

export function describeAddCheckpoint(site: SiteDetail | null, name: string): CapabilityPreview {
  if (!site) return { summary: "That site wasn't found.", changes: [] };
  if (site.status === "archived") {
    return { summary: `${site.name} is archived. Restore it to add checkpoints.`, changes: [] };
  }
  const place = site.checkpoints.length + 1;
  return {
    summary: `Adds the checkpoint ${name} to ${site.name}'s patrol round, at place ${place}.`,
    changes: [
      { label: "Checkpoint", after: name },
      { label: "Place in the round", after: `${place} of ${place}` },
      { label: "QR code", after: `Made by the database. ${PRINT}` },
    ],
  };
}

async function siteOfCheckpoint(
  ctx: Pick<Parameters<PreviewFn<typeof checkpointIdSchema>>[0], "supabase" | "organisationId"> & {
    data: { checkpointId: string };
  },
): Promise<SiteDetail | null> {
  const siteId = await loadCheckpointSiteId(ctx, ctx.data.checkpointId);
  return siteId ? loadSiteDetailById(ctx, siteId) : null;
}

export const previewRenameCheckpoint: PreviewFn<typeof renameCheckpointSchema> = async (ctx) =>
  describeRenameCheckpoint(await siteOfCheckpoint(ctx), ctx.data.checkpointId, ctx.data.name);

export function describeRenameCheckpoint(
  site: SiteDetail | null,
  checkpointId: string,
  name: string,
): CapabilityPreview {
  const checkpoint = site?.checkpoints.find((c) => c.id === checkpointId);
  if (!site || !checkpoint) return { summary: "That checkpoint wasn't found.", changes: [] };
  if (checkpoint.name === name) return { summary: `It is already called ${name}.`, changes: [] };
  return {
    summary: `Renames the checkpoint ${checkpoint.name} at ${site.name} to ${name}.`,
    changes: [
      { label: `Checkpoint, place ${checkpoint.position}`, before: checkpoint.name, after: name },
      {
        label: "QR code",
        after: "Stays the same; the printed sheet shows the old name until reprinted",
      },
    ],
  };
}

/** Names the two checkpoints that swap places in the site's round, or says nothing moves. */
export const previewMoveCheckpoint: PreviewFn<typeof moveCheckpointSchema> = async (ctx) =>
  describeMoveCheckpoint(await siteOfCheckpoint(ctx), ctx.data.checkpointId, ctx.data.direction);

export function describeMoveCheckpoint(
  site: SiteDetail | null,
  checkpointId: string,
  direction: "up" | "down",
): CapabilityPreview {
  const list = site?.checkpoints ?? [];
  const at = list.findIndex((c) => c.id === checkpointId);
  if (!site || at < 0) return { summary: "That checkpoint wasn't found.", changes: [] };
  const to = direction === "up" ? at - 1 : at + 1;
  const moving = list[at]!;
  const other = list[to];
  if (!other) {
    return { summary: "Nothing moves: the checkpoint is already at that end.", changes: [] };
  }
  return {
    summary: `Moves ${moving.name} to place ${to + 1} and ${other.name} to place ${at + 1}.`,
    changes: [
      { label: moving.name, before: `Place ${at + 1}`, after: `Place ${to + 1}` },
      { label: other.name, before: `Place ${to + 1}`, after: `Place ${at + 1}` },
    ],
  };
}

export const previewRetireCheckpoint: PreviewFn<typeof checkpointIdSchema> = async (ctx) =>
  describeRetireCheckpoint(await siteOfCheckpoint(ctx), ctx.data.checkpointId);

export function describeRetireCheckpoint(
  site: SiteDetail | null,
  checkpointId: string,
): CapabilityPreview {
  const checkpoint = site?.checkpoints.find((c) => c.id === checkpointId);
  if (!site || !checkpoint) return { summary: "That checkpoint wasn't found.", changes: [] };
  const after = site.checkpoints.length - 1;
  return {
    summary: `Retires the checkpoint ${checkpoint.name} at ${site.name} for good: its code stops counting and its history stays.`,
    changes: [
      {
        label: `Checkpoint, place ${checkpoint.position}`,
        before: checkpoint.name,
        after: "Retired: can't be scanned or brought back",
      },
      {
        label: "Checkpoints in the round",
        before: String(site.checkpoints.length),
        after: String(after),
      },
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// Draft contracts
// ---------------------------------------------------------------------------------------------

type ContractFields = {
  name: string;
  type: ContractType;
  startDate: string;
  endDate: string | null;
  billingFrequency: keyof typeof BILLING_FREQUENCY_LABELS;
  billingTermsDays: number | null;
  vatApplies: boolean;
  coverageTargetBps: number | null;
  responseMinutes: number | null;
  slaNotes: string | null;
};

/**
 * What a contract card needs besides the contract's own fields: the company's VAT registration
 * and payment terms, the client's terms, and the contract's VAT treatment (set on its page).
 */
export interface ContractSetting {
  vatRegistered: boolean;
  vatTreatment: ContractVatTreatment;
  vatReference: string | null;
  clientTermsDays: number | null;
  companyTermsDays: number;
}

/** A contract's own terms, or the terms it takes from the client or the company, as on screen. */
const terms = (days: number | null, s: ContractSetting) =>
  days === null
    ? inheritedTermsLabel(s.clientTermsDays, s.companyTermsDays)
    : paymentTermsLabel(days);

/** The contract's VAT as invoices will treat it, as the contract page's `vatLabel` says it. */
export function contractVatLabel(vatApplies: boolean, s: ContractSetting): string {
  if (!s.vatRegistered) return "Not charged: the company isn't VAT registered";
  if (s.vatTreatment !== "standard") {
    return `${CONTRACT_VAT_TREATMENT_LABELS[s.vatTreatment]} · ref. ${s.vatReference ?? ""}`;
  }
  return vatApplies ? "Standard, 7.5%" : "Not charged on this contract";
}
const dates = (c: Pick<ContractFields, "startDate" | "endDate">) =>
  `From ${formatDate(c.startDate)}${c.endDate ? ` to ${formatDate(c.endDate)}` : ", rolling"}`;
const coverage = (bps: number | null) =>
  bps === null ? NONE : `${(bps / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}%`;
const response = (m: number | null) =>
  m === null ? NONE : `${m.toLocaleString("en-NG")} ${m === 1 ? "minute" : "minutes"}`;

/** The fields a contract card shows, as label and text, in the screen's order. */
function contractFieldRows(c: ContractFields, s: ContractSetting): [string, string][] {
  return [
    ["Contract", c.name],
    ["Kind", CONTRACT_TYPE_LABELS[c.type]],
    ["Dates", dates(c)],
    ["Invoiced", BILLING_FREQUENCY_LABELS[c.billingFrequency]],
    ["Payment terms", terms(c.billingTermsDays, s)],
    ["VAT", contractVatLabel(c.vatApplies, s)],
    ["Coverage target", coverage(c.coverageTargetBps)],
    ["Response time", response(c.responseMinutes)],
    ["SLA notes", c.slaNotes || NONE],
  ];
}

async function siteNames(ctx: Pick<MutationContext, "supabase" | "organisationId">, ids: string[]) {
  const sites = await loadSiteRefs(ctx);
  const byId = new Map(sites.map((s) => [s.id, s.name]));
  return ids.map((id) => byId.get(id) ?? "a site you can't see").sort((a, b) => a.localeCompare(b));
}

const NOT_BILLED = "Nothing is billed until the contract goes live (activation is on its page)";

/** A draft contract: every term, the sites it covers, and when billing starts. */
export const previewCreateContract: PreviewFn<typeof createContractSchema> = async (ctx) => {
  const { data } = ctx;
  const [names, setting] = await Promise.all([
    siteNames(ctx, data.siteIds),
    loadContractSetting(ctx, data.clientId),
  ]);
  return describeCreateContract(data, names, {
    ...setting,
    vatTreatment: "standard",
    vatReference: null,
  });
};

export function describeCreateContract(
  data: ContractFields & { reference: string | null },
  sites: readonly string[],
  setting: ContractSetting,
): CapabilityPreview {
  const changes: Changes = contractFieldRows(data, setting)
    .filter(([label, value]) => !(value === NONE && label !== "VAT"))
    .map(([label, after]) => ({ label, after }));
  changes.splice(1, 0, { label: "Reference", after: data.reference ?? "The next CTR number" });
  changes.push({ label: "Sites", after: sites.length ? sites.join(", ") : NONE });
  changes.push({ label: "Billing", after: NOT_BILLED });
  return {
    summary: `Adds draft contract ${data.name} (${CONTRACT_TYPE_LABELS[data.type]}) covering ${plural(sites.length, "site", "sites")}. Nothing is billed until it goes live.`,
    changes,
  };
}

/** A draft's terms before and after, and the sites it gains or loses. */
export const previewUpdateContract: PreviewFn<typeof updateContractSchema> = async (ctx) => {
  const contract = await loadContractById(ctx, ctx.data.contractId);
  const [names, setting] = await Promise.all([
    siteNames(ctx, ctx.data.siteIds),
    contract ? loadContractSetting(ctx, contract.clientId) : null,
  ]);
  return describeUpdateContract(
    contract,
    ctx.data,
    names,
    contract && setting
      ? { ...setting, vatTreatment: contract.vatTreatment, vatReference: contract.vatReference }
      : null,
  );
};

export function describeUpdateContract(
  contract: ContractDetail | null,
  data: ContractFields & { siteIds: string[] },
  siteNamesAfter: readonly string[],
  setting: ContractSetting | null,
): CapabilityPreview {
  if (!contract || !setting) return { summary: "That contract wasn't found.", changes: [] };
  if (contract.status !== "draft") {
    return {
      summary:
        contract.status === "active"
          ? `${contract.reference} is live, so its terms can't change. Its rates change from a date on the Rate card tab, its posts on the contract page.`
          : `${contract.reference} has ended, so its terms can't change.`,
      changes: [],
    };
  }
  const before = contractFieldRows(
    {
      name: contract.name,
      type: contract.type,
      startDate: contract.startDate,
      endDate: contract.endDate,
      billingFrequency: contract.billingFrequency,
      billingTermsDays: contract.billingTermsDays,
      vatApplies: contract.vatApplies,
      coverageTargetBps: contract.sla.coverage_target_bps ?? null,
      responseMinutes: contract.sla.response_minutes ?? null,
      slaNotes: contract.sla.notes ?? null,
    },
    setting,
  );
  const after = contractFieldRows(data, setting);
  const changes: Changes = [];
  after.forEach(([label, value], i) => {
    const old = before[i]![1];
    if (old !== value) changes.push({ label, before: old, after: value });
  });
  const beforeSites = contract.sites.map((s) => s.name).sort((a, b) => a.localeCompare(b));
  if (beforeSites.join("\n") !== [...siteNamesAfter].join("\n")) {
    changes.push({
      label: "Sites",
      before: beforeSites.join(", ") || NONE,
      after: siteNamesAfter.join(", ") || NONE,
    });
  }
  return {
    summary:
      changes.length === 0
        ? `Nothing changes on ${contract.reference}.`
        : `Changes ${plural(changes.length, "term", "terms")} on draft ${contract.reference} (${contract.name}). ${NOT_BILLED}.`,
    changes,
  };
}
