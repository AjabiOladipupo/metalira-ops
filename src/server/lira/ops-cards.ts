import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { areaHiddenMessage, canSeeArea } from "@/lib/access";
import { postLabel, type HeadcountLine } from "@/lib/headcount";
import {
  removeContactSpec,
  setClientStatusSpec,
  updateContactSpec,
} from "@/server/business/clients";
import { removeContractDocumentSpec } from "@/server/business/contract-documents";
import { BILLING_FREQUENCIES, CONTRACT_TYPES } from "@/server/business/contract-schemas";
import { createContractSpec, updateContractSpec } from "@/server/business/contracts";
import type { ContractDetail, ContractRow } from "@/server/business/contracts-data";
import {
  addHeadcountSpec,
  removeHeadcountSpec,
  updateHeadcountSpec,
} from "@/server/business/headcount";
import { CONTACT_ROLES, CONTACT_ROLE_LABELS, type ContactRole } from "@/server/business/schemas";
import {
  findClientRef,
  findSiteRef,
  loadCheckpointSiteId,
  loadClientContacts,
  loadClientRefs,
  loadContactClientId,
  loadContractById,
  loadContractDocs,
  loadContractRefs,
  loadDocumentContractId,
  loadHeadcountFor,
  loadSiteDetailById,
  loadSiteRefs,
  loadSiteUse,
  loadContractSetting,
  nameKey,
  type ClientRef,
  type ContactRow,
} from "@/server/capabilities/ops-card-data";
import { siteArchiveRefusal, siteLabel } from "@/server/capabilities/ops-card-previews";
import { accessOf, MutationError, type MutationContext } from "@/server/identity/mutate";
import {
  addCheckpointSpec,
  createOfficeSpec,
  moveCheckpointSpec,
  renameCheckpointSpec,
  retireCheckpointSpec,
  setGeofenceSpec,
  setSiteStatusSpec,
  updateSiteSpec,
} from "@/server/sites/sites";
import type { SiteDetail } from "@/server/sites/sites-data";

import type { CardConfig, CardContext } from "./cards";
import { isNone, text } from "./onboarding-cards";

/**
 * Role parity for the operations manager (owner's role-parity decisions, 3 Dec 2026;
 * docs/LIRA.md "What role parity ops manager built"): what the ops manager does on the Clients
 * screens, as cards the person confirms. Each runs the screen's own `mutate()` spec as the person
 * (cards.ts), so roles, areas (a client's site is Clients, an office is Settings, checked by the
 * spec itself), Zod, the database's own checks and the `lira` audit channel all apply.
 *
 * - **Clients**: archive or restore; change or remove a contact.
 * - **Offices and sites**: add an office; change a site's details; set its geofence (a circle);
 *   archive or restore it. Office post setup stays on the screen (owner decision 9).
 * - **Checkpoints**: add, rename, move one place, retire. A new QR code stays on the screen.
 * - **Draft contracts**: add, change terms and sites; remove a document with a reason;
 *   headcount rows added, changed or removed. Going live, live posts, rates and jobs are L2.13.
 *
 * The model names clients, sites, checkpoints, contacts, contracts, documents and headcount rows
 * as the person did; the card's prepare step finds them as the person and refuses a name that
 * fits nobody or more than one. Ids never come from the model. Each card that changes an
 * existing row pins what it showed, and Confirm refuses if it moved.
 */

type Raw = Record<string, unknown>;
type Ctx = Parameters<NonNullable<CardConfig["prepare"]>>[0];
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sha = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(value ?? null), "utf8")
    .digest("hex");

function idOf(result: unknown, field = "id"): string | null {
  const v = typeof result === "object" && result !== null ? (result as Raw)[field] : undefined;
  return typeof v === "string" && UUID.test(v) ? v : null;
}

const CLIENTS_PAGES = [{ path: "/app/clients", type: "layout" }] as const;
const SITE_PAGES = [
  { path: "/app/clients", type: "layout" },
  { path: "/app/settings", type: "layout" },
] as const;
const CLIENTS_LINK = { href: "/app/clients", label: "Open clients" };

function clientLink(clientId: string | null | undefined) {
  return clientId && UUID.test(clientId)
    ? { href: `/app/clients/${clientId}`, label: "Open the client" }
    : CLIENTS_LINK;
}

function siteLink(site: { id: string; clientId: string | null } | null) {
  if (!site || !UUID.test(site.id)) return CLIENTS_LINK;
  return site.clientId
    ? { href: `/app/clients/${site.clientId}/sites/${site.id}`, label: "Open the site" }
    : { href: `/app/settings/offices/${site.id}`, label: "Open the office" };
}

function contractLink(contract: { id: string; clientId: string } | null) {
  return contract
    ? {
        href: `/app/clients/${contract.clientId}/contracts/${contract.id}`,
        label: "Open the contract",
      }
    : CLIENTS_LINK;
}

/** A yes or no the model said, or null when it said neither. */
function yesNo(raw: Raw, key: string): boolean | null {
  const v = text(raw, key).toLowerCase();
  if (["yes", "true", "on", "y"].includes(v)) return true;
  if (["no", "false", "off", "n"].includes(v)) return false;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------------------------

const CLIENT_INPUT = z.string().describe("The client, by name, as the person said it.");

async function prepareClientStatus(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const status = text(raw, "status");
  if (status !== "active" && status !== "archived") return "Say archive or restore.";
  const client = findClientRef(await loadClientRefs(ctx), text(raw, "client"), {
    archived: true,
  });
  if (typeof client === "string") return client;
  return { clientId: client.id, status };
}

async function clientStatusPin(ctx: ReadCtx, data: { clientId: string }): Promise<string> {
  const [clients, contracts] = await Promise.all([loadClientRefs(ctx), loadContractRefs(ctx)]);
  return sha({
    client: clients.find((c) => c.id === data.clientId) ?? null,
    live: contracts
      .filter((c) => c.clientId === data.clientId && c.status === "active")
      .map((c) => c.id)
      .sort(),
  });
}

// ---------------------------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------------------------

const CONTACT_INPUT = {
  client: CLIENT_INPUT,
  contact: z.string().describe("The contact, by name, as the person said it."),
  role: z
    .enum(CONTACT_ROLES)
    .optional()
    .describe("billing, approver or ops: only when the client has two contacts with that name."),
};

function roleOf(value: string): ContactRole | null | "unknown" {
  if (!value) return null;
  const k = nameKey(value);
  for (const role of CONTACT_ROLES) {
    if (k === role || k === nameKey(CONTACT_ROLE_LABELS[role])) return role;
  }
  return "unknown";
}

/**
 * One active contact of one client, by name (and role when two share a name). Never by email:
 * the model doesn't learn a contact's email from a match (security review L2).
 */
async function findContact(
  ctx: Ctx,
  raw: Raw,
): Promise<{ client: ClientRef; contact: ContactRow; contacts: ContactRow[] } | string> {
  const client = findClientRef(await loadClientRefs(ctx), text(raw, "client"));
  if (typeof client === "string") return client;
  const who = text(raw, "contact");
  if (!who) return "Say which contact.";
  const role = roleOf(text(raw, "role"));
  if (role === "unknown") return "Say the contact's role: billing, approver or operations.";
  const contacts = await loadClientContacts(ctx, client.id);
  const k = nameKey(who);
  let found = contacts.filter((c) => nameKey(c.name) === k);
  if (role) found = found.filter((c) => c.role === role);
  if (found.length === 1) return { client, contact: found[0]!, contacts };
  if (found.length > 1) {
    return role
      ? `${client.name} has ${found.length} ${CONTACT_ROLE_LABELS[role].toLowerCase()} contacts called ${who}. Make that change on the client page.`
      : `${client.name} has ${found.length} contacts called ${who}. Say their role.`;
  }
  return `${client.name} has no active contact called ${who}.`;
}

async function prepareUpdateContact(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const found = await findContact(ctx, raw);
  if (typeof found === "string") return found;
  const { contact } = found;
  const phone = text(raw, "phone");
  const primary = yesNo(raw, "makePrimary");
  if (primary === false && contact.isPrimary) {
    return "A role always keeps a primary contact. Make another contact primary instead.";
  }
  // An update keeps what the person didn't mention, as the contact form does.
  const out: Raw = {
    contactId: contact.id,
    name: text(raw, "name") || contact.name,
    email: text(raw, "email") || contact.email,
    phone: phone ? (isNone(phone) ? "" : phone) : (contact.phone ?? ""),
    isPrimary: primary === true || contact.isPrimary ? "on" : "",
  };
  return out;
}

/** The client's contacts as the card showed them: a new primary, or a promotion, depends on all. */
async function contactsPin(ctx: ReadCtx, data: { contactId: string }): Promise<string> {
  const clientId = await loadContactClientId(ctx, data.contactId);
  return sha(clientId ? await loadClientContacts(ctx, clientId) : null);
}

async function contactContext(ctx: ReadCtx, data: { contactId: string }): Promise<CardContext> {
  const clientId = await loadContactClientId(ctx, data.contactId);
  const client = clientId ? (await loadClientRefs(ctx)).find((c) => c.id === clientId) : null;
  if (!client) throw new MutationError("invalid", "That contact wasn't found.");
  return { rows: [{ label: "Client", after: client.name }], note: `Client: ${client.name}.` };
}

const CONTACT_CHANGED = "That client's contacts changed since the card was made. Ask Lira again.";

// ---------------------------------------------------------------------------------------------
// Sites and offices
// ---------------------------------------------------------------------------------------------

const SITE_INPUT = {
  site: z.string().describe("The site or office, by name."),
  client: z
    .string()
    .optional()
    .describe('The site\'s client, when two clients have a site with that name, or "office".'),
};

async function findSite(
  ctx: Ctx,
  raw: Raw,
  options: { archived?: boolean } = {},
): Promise<SiteDetail | string> {
  const ref = findSiteRef(await loadSiteRefs(ctx), text(raw, "site"), text(raw, "client"), options);
  if (typeof ref === "string") return ref;
  // An office belongs to Settings (CR.4): refuse it here, before the card is made, for a role
  // that can't see Settings (security review L1). The spec checks again when it runs.
  if (ref.clientId === null && !canSeeArea(accessOf(ctx), "settings")) {
    return areaHiddenMessage("settings", accessOf(ctx));
  }
  // Slice 12.0: a client's site is out of reach while Clients and billing is off.
  if (ref.clientId !== null && !canSeeArea(accessOf(ctx), "clients")) {
    return areaHiddenMessage("clients", accessOf(ctx));
  }
  const site = await loadSiteDetailById(ctx, ref.id);
  return site ?? `No site called ${ref.name} was found.`;
}

/** Which site, with its client (or "Your office"), as a row and in the card's sentence. */
async function siteContext(
  ctx: ReadCtx,
  data: { siteId?: string; checkpointId?: string },
): Promise<CardContext> {
  const siteId =
    data.siteId ?? (data.checkpointId ? await loadCheckpointSiteId(ctx, data.checkpointId) : null);
  const site = siteId ? await loadSiteDetailById(ctx, siteId) : null;
  if (!site) throw new MutationError("invalid", "That site wasn't found.");
  return {
    rows: [{ label: site.kind === "office" ? "Office" : "Site", after: siteLabel(site) }],
  };
}

/** A site as the card showed it: its details, geofence, status and checkpoints in order. */
async function sitePin(
  ctx: ReadCtx,
  data: { siteId?: string; checkpointId?: string },
): Promise<string> {
  const siteId =
    data.siteId ?? (data.checkpointId ? await loadCheckpointSiteId(ctx, data.checkpointId) : null);
  const site = siteId ? await loadSiteDetailById(ctx, siteId) : null;
  return sha(
    site && {
      id: site.id,
      name: site.name,
      address: site.address,
      state: site.state,
      landmark: site.landmark,
      status: site.status,
      geofence: site.geofence,
      centre: site.centre,
      radius: site.radiusM,
      outline: site.outline,
      checkpoints: site.checkpoints.map((c) => [c.id, c.name]),
    },
  );
}

const SITE_CHANGED = "That site changed since the card was made. Ask Lira again.";
const SITE_ID = "Name the site (and its client if needed); Lira finds it.";

async function prepareUpdateSite(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const site = await findSite(ctx, raw, { archived: true });
  if (typeof site === "string") return site;
  // Keeps what the person didn't mention, as the site form does; "none" clears a field.
  const keep = (key: string, current: string | null) => {
    const v = text(raw, key);
    return v ? (isNone(v) ? "" : v) : (current ?? "");
  };
  const out: Raw = {
    siteId: site.id,
    name: text(raw, "name") || site.name,
    address: keep("address", site.address),
    state: keep("state", site.state),
    landmark: keep("landmark", site.landmark),
  };
  return out;
}

async function prepareGeofence(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const site = await findSite(ctx, raw);
  if (typeof site === "string") return site;
  if (!text(raw, "lat") || !text(raw, "lng")) {
    return "Give the centre as latitude and longitude, like 6.4474, 3.3611. A drawn outline is made on the site page.";
  }
  // Claude default under the owner's delegation: a circle only; outlines are drawn on the map.
  return {
    siteId: site.id,
    mode: "circle",
    lat: text(raw, "lat"),
    lng: text(raw, "lng"),
    // An unsaid radius keeps the site's own, as the form starts from it.
    radiusM: text(raw, "radiusM") || String(site.radiusM),
  };
}

async function prepareSiteStatus(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const status = text(raw, "status");
  if (status !== "active" && status !== "archived") return "Say archive or restore.";
  const site = await findSite(ctx, raw, { archived: true });
  if (typeof site === "string") return site;
  if (status === "archived" && site.status !== "archived") {
    // Claude default under the owner's delegation, 3 Dec 2026 (money review M2).
    const refusal = siteArchiveRefusal(await loadSiteUse(ctx, site.id));
    if (refusal) return refusal;
  }
  return { siteId: site.id, status };
}

/** A site archive's pin: the site, and the live contracts and shifts its card counted. */
async function siteStatusPin(ctx: ReadCtx, data: { siteId: string }): Promise<string> {
  const [site, use] = await Promise.all([sitePin(ctx, data), loadSiteUse(ctx, data.siteId)]);
  return sha({ site, use });
}

// ---------------------------------------------------------------------------------------------
// Checkpoints
// ---------------------------------------------------------------------------------------------

const CHECKPOINT_INPUT = {
  ...SITE_INPUT,
  checkpoint: z.string().describe("The checkpoint, by its name now."),
};

async function findCheckpoint(
  ctx: Ctx,
  raw: Raw,
): Promise<{ site: SiteDetail; checkpointId: string } | string> {
  const site = await findSite(ctx, raw);
  if (typeof site === "string") return site;
  const name = text(raw, "checkpoint");
  if (!name) return "Say which checkpoint.";
  const found = site.checkpoints.filter((c) => nameKey(c.name) === nameKey(name));
  if (found.length !== 1) {
    return found.length === 0
      ? `${site.name} has no active checkpoint called ${name}.`
      : `${site.name} has more than one checkpoint called ${name}. Make that change on the site page.`;
  }
  return { site, checkpointId: found[0]!.id };
}

const CHECKPOINT_ID = "Name the site and the checkpoint; Lira finds it.";

// ---------------------------------------------------------------------------------------------
// Contracts
// ---------------------------------------------------------------------------------------------

const CONTRACT_INPUT = {
  contract: z
    .string()
    .describe("The contract, by its reference (CTR-0002) or its name, as the person said it."),
  client: z.string().optional().describe("The contract's client, when two have that name."),
};

/** One contract by reference or name (and client when two share a name). */
async function findContract(
  ctx: Ctx,
  raw: Raw,
): Promise<{ contract: ContractRow; clientName: string } | string> {
  const value = text(raw, "contract");
  if (!value) return "Say which contract, by its reference or name.";
  const [contracts, clients] = await Promise.all([loadContractRefs(ctx), loadClientRefs(ctx)]);
  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  const k = nameKey(value);
  let found = contracts.filter((c) => nameKey(c.reference) === k);
  if (found.length === 0) found = contracts.filter((c) => nameKey(c.name) === k);
  const client = text(raw, "client");
  if (client)
    found = found.filter((c) => nameKey(clientName.get(c.clientId) ?? "") === nameKey(client));
  if (found.length === 1) {
    return { contract: found[0]!, clientName: clientName.get(found[0]!.clientId) ?? "" };
  }
  if (found.length > 1)
    return `${found.length} contracts are called ${value}. Say its reference (CTR-…).`;
  return `No contract called ${value} was found${client ? ` for ${client}` : ""}.`;
}

/** Which contract: reference, name and client, as a row and in the card's sentence. */
async function contractContext(
  ctx: ReadCtx,
  data: { contractId?: string; documentId?: string },
): Promise<CardContext> {
  const contractId =
    data.contractId ??
    (data.documentId ? await loadDocumentContractId(ctx, data.documentId) : null);
  const contract = contractId ? await loadContractById(ctx, contractId) : null;
  if (!contract) throw new MutationError("invalid", "That contract wasn't found.");
  return {
    rows: [
      {
        label: "Contract",
        after: `${contract.reference} · ${contract.name} · ${contract.clientName}`,
      },
    ],
    note: `Contract: ${contract.reference}, ${contract.clientName}.`,
  };
}

/** Client sites by name for a contract, from a comma-separated list. */
async function contractSites(
  ctx: Ctx,
  clientId: string,
  value: string,
): Promise<string[] | string> {
  const sites = (await loadSiteRefs(ctx)).filter(
    (s) => s.clientId === clientId && s.status !== "archived",
  );
  const names = [
    ...new Set(
      value
        .split(/[,;\n]+/)
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
  if (names.length > 30) return "That is too many sites for a card. Choose them on the screen.";
  const ids: string[] = [];
  for (const name of names) {
    const found = sites.filter((s) => nameKey(s.name) === nameKey(name));
    if (found.length !== 1) return `The client has no open site called ${name}.`;
    ids.push(found[0]!.id);
  }
  return ids;
}

const CONTRACT_FIELDS = {
  name: z.string().optional().describe("The contract's name."),
  type: z
    .enum(CONTRACT_TYPES)
    .optional()
    .describe("manned_post, per_visit, fixed_monthly or per_job."),
  startDate: z.string().optional().describe("YYYY-MM-DD."),
  endDate: z.string().optional().describe('YYYY-MM-DD, or "none" for rolling.'),
  billingFrequency: z
    .enum(BILLING_FREQUENCIES)
    .optional()
    .describe("monthly, fortnightly, weekly or on_completion."),
  billingTermsDays: z
    .string()
    .optional()
    .describe('Payment terms in days (0 to 180), or "none" for the client\'s terms.'),
  vat: z.enum(["yes", "no"]).optional().describe("Whether invoices carry VAT."),
  sites: z.string().optional().describe("The client's sites it covers, by name, comma-separated."),
  coverageTargetBps: z
    .string()
    .optional()
    .describe('Coverage target in percent, like 98, or "none".'),
  responseMinutes: z.string().optional().describe('Response time in minutes, or "none".'),
  slaNotes: z.string().optional().describe('SLA notes, or "none".'),
};

const CONTRACT_FIELD_KEYS = Object.keys(CONTRACT_FIELDS);

function optionalValue(raw: Raw, key: string, current: string | null): string {
  const v = text(raw, key, 1000);
  return v ? (isNone(v) ? "" : v) : (current ?? "");
}

async function prepareCreateContract(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const client = findClientRef(await loadClientRefs(ctx), text(raw, "client"));
  if (typeof client === "string") return client;
  const name = text(raw, "name");
  if (!name) return "Say the contract's name.";
  const startDate = text(raw, "startDate");
  if (!ISO_DATE.test(startDate)) return "Say the contract's start date.";
  const named = text(raw, "sites", 4000);
  let siteIds: string[];
  if (named) {
    const ids = await contractSites(ctx, client.id, named);
    if (typeof ids === "string") return ids;
    siteIds = ids;
  } else {
    // As the screen: every open site of the client is ticked unless the person says otherwise.
    siteIds = (await loadSiteRefs(ctx))
      .filter((s) => s.clientId === client.id && s.status !== "archived")
      .map((s) => s.id);
  }
  const vat = text(raw, "vat");
  const reference = text(raw, "reference");
  const out: Raw = {
    clientId: client.id,
    name,
    // The screen's defaults: manned post, invoiced monthly, VAT as the company's registration.
    type: text(raw, "type") || "manned_post",
    startDate,
    endDate: optionalValue(raw, "endDate", null),
    billingFrequency: text(raw, "billingFrequency") || "monthly",
    billingTermsDays: optionalValue(raw, "billingTermsDays", null),
    vatApplies: (vat ? vat === "yes" : (await loadContractSetting(ctx, client.id)).vatRegistered)
      ? "on"
      : "",
    coverageTargetBps: optionalValue(raw, "coverageTargetBps", null),
    responseMinutes: optionalValue(raw, "responseMinutes", null),
    slaNotes: optionalValue(raw, "slaNotes", null),
    siteIds,
  };
  if (reference) out.reference = reference;
  return out;
}

async function prepareUpdateContract(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const found = await findContract(ctx, raw);
  if (typeof found === "string") return found;
  const contract = await loadContractById(ctx, found.contract.id);
  if (!contract) return "That contract wasn't found.";
  if (contract.status !== "draft") {
    return contract.status === "active"
      ? `${contract.reference} is live, so its terms can't change. Its rates change from a date on its Rate card tab.`
      : `${contract.reference} has ended, so its terms can't change.`;
  }
  if (!CONTRACT_FIELD_KEYS.some((k) => text(raw, k))) {
    return "Say what to change: name, kind, dates, invoicing, payment terms, VAT, sites or the SLA.";
  }
  let siteIds = contract.sites.map((s) => s.id);
  const named = text(raw, "sites", 4000);
  if (named) {
    if (isNone(named)) siteIds = [];
    else {
      const ids = await contractSites(ctx, contract.clientId, named);
      if (typeof ids === "string") return ids;
      siteIds = ids;
    }
  }
  const vat = text(raw, "vat");
  const sla = contract.sla;
  const num = (n: number | undefined) => (n === undefined ? null : String(n));
  return {
    contractId: contract.id,
    name: text(raw, "name") || contract.name,
    type: text(raw, "type") || contract.type,
    startDate: text(raw, "startDate") || contract.startDate,
    endDate: optionalValue(raw, "endDate", contract.endDate),
    billingFrequency: text(raw, "billingFrequency") || contract.billingFrequency,
    billingTermsDays: optionalValue(
      raw,
      "billingTermsDays",
      num(contract.billingTermsDays ?? undefined),
    ),
    vatApplies: (vat ? vat === "yes" : contract.vatApplies) ? "on" : "",
    coverageTargetBps: optionalValue(
      raw,
      "coverageTargetBps",
      sla.coverage_target_bps === undefined ? null : String(sla.coverage_target_bps / 100),
    ),
    responseMinutes: optionalValue(raw, "responseMinutes", num(sla.response_minutes)),
    slaNotes: optionalValue(raw, "slaNotes", sla.notes ?? null),
    siteIds,
  };
}

function contractPinOf(contract: ContractDetail | null) {
  return (
    contract && {
      id: contract.id,
      status: contract.status,
      name: contract.name,
      type: contract.type,
      start: contract.startDate,
      end: contract.endDate,
      frequency: contract.billingFrequency,
      terms: contract.billingTermsDays,
      vat: contract.vatApplies,
      vatTreatment: contract.vatTreatment,
      vatReference: contract.vatReference,
      sla: contract.sla,
      sites: contract.sites.map((s) => s.id).sort(),
    }
  );
}

async function contractPin(ctx: ReadCtx, data: { contractId: string }): Promise<string> {
  const contract = await loadContractById(ctx, data.contractId);
  // The VAT and payment-terms rows read the company's registration and terms and the client's.
  const setting = contract ? await loadContractSetting(ctx, contract.clientId) : null;
  return sha({ contract: contractPinOf(contract), setting });
}

const CONTRACT_CHANGED = "That contract changed since the card was made. Ask Lira again.";
const CONTRACT_ID = "Name the contract by its reference or name; Lira finds it.";

// ---------------------------------------------------------------------------------------------
// Contract documents
// ---------------------------------------------------------------------------------------------

async function prepareRemoveDocument(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const reason = text(raw, "reason", 500);
  if (!reason) return "Say why the document is removed; the reason is kept with it.";
  const found = await findContract(ctx, raw);
  if (typeof found === "string") return found;
  const title = text(raw, "document");
  if (!title) return "Say which document, by its title.";
  const docs = (await loadContractDocs(ctx, found.contract.id)).filter(
    (d) => d.status === "active",
  );
  let matches = docs.filter((d) => nameKey(d.title) === nameKey(title));
  if (matches.length === 0)
    matches = docs.filter((d) => nameKey(d.kind.replace(/_/g, " ")) === nameKey(title));
  if (matches.length === 1) return { documentId: matches[0]!.id, reason };
  if (matches.length > 1) {
    return `${found.contract.reference} has ${matches.length} documents like that. Say the document's title.`;
  }
  return `${found.contract.reference} has no document on file called ${title}.`;
}

async function documentPin(ctx: ReadCtx, data: { documentId: string }): Promise<string> {
  const contractId = await loadDocumentContractId(ctx, data.documentId);
  const doc = contractId
    ? (await loadContractDocs(ctx, contractId)).find((d) => d.id === data.documentId)
    : null;
  return sha(doc && { id: doc.id, title: doc.title, kind: doc.kind, status: doc.status });
}

// ---------------------------------------------------------------------------------------------
// Headcount
// ---------------------------------------------------------------------------------------------

const DAY_NAMES: Record<string, number[]> = {
  mon: [1],
  monday: [1],
  tue: [2],
  tues: [2],
  tuesday: [2],
  wed: [3],
  wednesday: [3],
  thu: [4],
  thur: [4],
  thurs: [4],
  thursday: [4],
  fri: [5],
  friday: [5],
  sat: [6],
  saturday: [6],
  sun: [7],
  sunday: [7],
  weekdays: [1, 2, 3, 4, 5],
  weekends: [6, 7],
  weekend: [6, 7],
  daily: [1, 2, 3, 4, 5, 6, 7],
  "every day": [1, 2, 3, 4, 5, 6, 7],
  everyday: [1, 2, 3, 4, 5, 6, 7],
};

/** "Mon-Fri", "weekdays", "Sat, Sun", "1,2,3": ISO weekdays as the form's strings, or null. */
export function parseDays(value: string): string[] | null {
  const days = new Set<number>();
  for (const part of value.split(/[,;/]+|\s+and\s+/i).map((p) => nameKey(p))) {
    if (!part) continue;
    if (/^[1-7]$/.test(part)) {
      days.add(Number(part));
      continue;
    }
    const range = /^([a-z]+)\s*(?:-|–|to)\s*([a-z]+)$/.exec(part);
    if (range) {
      const from = DAY_NAMES[range[1]!];
      const to = DAY_NAMES[range[2]!];
      if (!from || !to || from.length !== 1 || to.length !== 1) return null;
      for (let d = from[0]!; ; d = (d % 7) + 1) {
        days.add(d);
        if (d === to[0]) break;
      }
      continue;
    }
    const named = DAY_NAMES[part];
    if (!named) return null;
    for (const d of named) days.add(d);
  }
  return days.size ? [...days].sort((a, b) => a - b).map(String) : null;
}

const HEADCOUNT_ROW_INPUT = {
  site: z.string().optional().describe("The site of the post, by name."),
  post: z
    .string()
    .optional()
    .describe('The post\'s name, like "Gate A"; the role names it if empty.'),
  role: z.string().optional().describe("The role, like Guard or Cleaner."),
  band: z.string().optional().describe('The rate band, like Day or Night, or "standard".'),
  unit: z.enum(["shift", "hour", "visit"]).optional().describe("Billed per shift, hour or visit."),
  days: z.string().optional().describe('The days, like "Mon-Fri", "weekdays" or "every day".'),
  startTime: z.string().optional().describe("HH:MM, Lagos time."),
  endTime: z.string().optional().describe("HH:MM; at or before the start means the next day."),
  people: z.string().optional().describe("How many people at the post at once."),
  notes: z.string().optional().describe('Notes for the post, or "none".'),
};

type HeadcountContext = NonNullable<Awaited<ReturnType<typeof loadHeadcountFor>>>;

async function loadDraftHeadcount(
  ctx: Ctx,
  raw: Raw,
): Promise<{ contract: ContractRow; hc: HeadcountContext } | string> {
  const found = await findContract(ctx, raw);
  if (typeof found === "string") return found;
  if (found.contract.status !== "draft") {
    return found.contract.status === "active"
      ? `${found.contract.reference} is live, so its headcount is frozen. Live posts change on the contract page.`
      : `${found.contract.reference} has ended, so its headcount can't change.`;
  }
  const hc = await loadHeadcountFor(ctx, found.contract.id);
  if (!hc.contract) return "That contract wasn't found.";
  return { contract: found.contract, hc };
}

/** One of the contract's sites, by name. */
function contractSiteId(hc: HeadcountContext, name: string): string | string[] {
  const k = nameKey(name);
  const ids = [...hc.siteNames].filter(([, n]) => nameKey(n) === k).map(([id]) => id);
  return ids.length === 1 ? ids[0]! : ids;
}

/** One headcount row by its post label (and site when two sites have that post). */
function findRow(hc: HeadcountContext, post: string, site: string): HeadcountLine | string {
  if (!post) return "Say which post, like Gate A · Night.";
  const k = nameKey(post);
  let found = hc.lines.filter(
    (l) =>
      nameKey(postLabel(l)) === k ||
      nameKey(l.postName ?? "") === k ||
      (!l.postName && nameKey(l.role) === k),
  );
  if (site) {
    const sk = nameKey(site);
    found = found.filter((l) => nameKey(hc.siteNames.get(l.siteId) ?? "") === sk);
  }
  if (found.length === 1) return found[0]!;
  if (found.length > 1) {
    return `${found.length} headcount rows match ${post}. Say the site and the band, like Gate A · Night at Apapa Warehouse 3.`;
  }
  return `No headcount row called ${post} is on this contract.`;
}

/** The row fields the spec takes, from the model's words over the row as it is. */
function rowInput(raw: Raw, hc: HeadcountContext, current: HeadcountLine | null): Raw | string {
  let siteId = current?.siteId ?? "";
  const siteName = text(raw, "site");
  if (siteName && !current) {
    const id = contractSiteId(hc, siteName);
    if (typeof id !== "string") {
      return id.length === 0
        ? `${siteName} isn't on this contract. Add the site to the contract first.`
        : `More than one site on this contract is called ${siteName}.`;
    }
    siteId = id;
  }
  if (!siteId) {
    const only = [...hc.siteNames.keys()];
    if (only.length !== 1) return "Say which of the contract's sites the post is at.";
    siteId = only[0]!;
  }
  let days = current ? current.daysOfWeek.map(String) : [];
  const said = text(raw, "days");
  if (said) {
    const parsed = parseDays(said);
    if (!parsed) return `Say the days like "Mon-Fri", "weekdays" or "every day".`;
    days = parsed;
  }
  const keep = (key: string, value: string | null | undefined) => {
    const v = text(raw, key);
    return v ? (isNone(v) ? "" : v) : (value ?? "");
  };
  const postSaid = text(raw, current ? "newPost" : "post");
  return {
    siteId,
    postName: postSaid ? (isNone(postSaid) ? "" : postSaid) : (current?.postName ?? ""),
    role: keep("role", current?.role),
    band: keep("band", current?.band),
    unit: text(raw, "unit") || current?.unit || "shift",
    days,
    startTime: keep("startTime", current?.startTime),
    endTime: keep("endTime", current?.endTime),
    requiredCount: text(raw, "people") || (current ? String(current.requiredCount) : "1"),
    notes: keep("notes", current?.notes),
  };
}

async function prepareAddHeadcount(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const loaded = await loadDraftHeadcount(ctx, raw);
  if (typeof loaded === "string") return loaded;
  if (!text(raw, "role")) return "Say the post's role, like Guard.";
  if (!text(raw, "days") || !text(raw, "startTime") || !text(raw, "endTime")) {
    return "Say the post's days and hours, like weekdays 08:00 to 17:00.";
  }
  const row = rowInput(raw, loaded.hc, null);
  return typeof row === "string" ? row : { contractId: loaded.contract.id, ...row };
}

async function prepareUpdateHeadcount(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const loaded = await loadDraftHeadcount(ctx, raw);
  if (typeof loaded === "string") return loaded;
  const line = findRow(loaded.hc, text(raw, "post"), text(raw, "site"));
  if (typeof line === "string") return line;
  const changes = [
    "newPost",
    "role",
    "band",
    "unit",
    "days",
    "startTime",
    "endTime",
    "people",
    "notes",
  ];
  if (!changes.some((k) => text(raw, k))) {
    return "Say what to change: the post's name, role, band, days, hours, people or notes.";
  }
  const row = rowInput(raw, loaded.hc, line);
  return typeof row === "string"
    ? row
    : { contractId: loaded.contract.id, headcountId: line.id, ...row };
}

async function prepareRemoveHeadcount(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const loaded = await loadDraftHeadcount(ctx, raw);
  if (typeof loaded === "string") return loaded;
  const line = findRow(loaded.hc, text(raw, "post"), text(raw, "site"));
  if (typeof line === "string") return line;
  return { contractId: loaded.contract.id, headcountId: line.id };
}

/** The contract's status, rows and the rates they are priced at, as the card showed them. */
async function headcountPin(ctx: ReadCtx, data: { contractId: string }): Promise<string> {
  const hc = await loadHeadcountFor(ctx, data.contractId);
  return sha({
    status: hc.contract?.status ?? null,
    lines: hc.lines,
    versions:
      hc.contract?.versions.map((v) => ({
        id: v.id,
        from: v.effectiveFrom,
        to: v.effectiveTo,
        // The weekly total is priced from these lines (money review L2).
        lines: v.lines.map((l) => [l.role, l.band, l.unit, l.rateKobo.toString(), l.currency]),
      })) ?? null,
    sites: [...hc.siteNames].sort(),
  });
}

const HEADCOUNT_CHANGED =
  "That contract's headcount changed since the card was made. Ask Lira again.";
const HEADCOUNT_ID = "Name the contract and the post; Lira finds the row.";

/**
 * The site and checkpoint specs check their area per site (a client's site is Clients, an office
 * Settings) and so carry no area of their own. Every card names one, so these cards also ask for
 * Clients, where Lira's site cards live; an office still needs Settings inside the spec. Claude
 * default under the owner's delegation, 3 Dec 2026.
 */
function inClients<T extends { area: unknown }>(spec: T): T {
  return { ...spec, area: "clients" };
}

// ---------------------------------------------------------------------------------------------
// The cards
// ---------------------------------------------------------------------------------------------

export const OPS_CARDS: Readonly<Record<string, CardConfig>> = {
  "clients.set_status": {
    spec: setClientStatusSpec,
    title: "Archive or restore a client",
    toolInput: z.object({
      client: CLIENT_INPUT,
      status: z.enum(["archived", "active"]).describe("archived to archive, active to restore."),
    }),
    fields: { client: null, status: null },
    refuse: { clientId: "Name the client; Lira finds it." },
    prepare: prepareClientStatus,
    pin: clientStatusPin,
    pinMessage: "That client changed since the card was made. Ask Lira again.",
    done: (result) => ({ message: "Saved.", link: clientLink(idOf(result)) }),
    revalidate: CLIENTS_PAGES,
  },
  "contacts.update": {
    spec: updateContactSpec,
    title: "Change a client contact",
    toolInput: z.object({
      ...CONTACT_INPUT,
      name: z.string().optional().describe("The contact's new name."),
      email: z.string().optional().describe("The contact's new email."),
      phone: z.string().optional().describe('The contact\'s new phone, or "none".'),
      makePrimary: z
        .enum(["yes"])
        .optional()
        .describe("yes to make them the primary contact for their role."),
    }),
    fields: {
      client: null,
      contact: null,
      role: null,
      name: null,
      email: null,
      phone: null,
      makePrimary: null,
    },
    refuse: { contactId: "Name the client and the contact; Lira finds it." },
    prepare: prepareUpdateContact,
    context: contactContext,
    pin: contactsPin,
    pinMessage: CONTACT_CHANGED,
    done: () => ({ message: "Contact saved.", link: CLIENTS_LINK }),
    revalidate: CLIENTS_PAGES,
  },
  "contacts.remove": {
    spec: removeContactSpec,
    title: "Remove a client contact",
    toolInput: z.object(CONTACT_INPUT),
    fields: { client: null, contact: null, role: null },
    refuse: { contactId: "Name the client and the contact; Lira finds it." },
    prepare: async (ctx, raw) => {
      const found = await findContact(ctx, raw);
      return typeof found === "string" ? found : { contactId: found.contact.id };
    },
    context: contactContext,
    pin: contactsPin,
    pinMessage: CONTACT_CHANGED,
    done: () => ({ message: "Contact removed. It stays in the history.", link: CLIENTS_LINK }),
    revalidate: CLIENTS_PAGES,
  },

  "offices.create": {
    spec: createOfficeSpec,
    title: "Add an office",
    fields: { name: null, address: null, state: null, landmark: null },
    done: (result) => ({
      message: "Office added. Set its geofence and posts on its page.",
      link: siteLink({ id: idOf(result) ?? "", clientId: null }),
    }),
    revalidate: SITE_PAGES,
  },
  "sites.update": {
    spec: inClients(updateSiteSpec),
    title: "Change a site",
    toolInput: z.object({
      ...SITE_INPUT,
      name: z.string().optional().describe("Its new name."),
      address: z.string().optional().describe('Its new address, or "none".'),
      state: z.string().optional().describe('Its state, like Lagos, or "none".'),
      landmark: z.string().optional().describe('A landmark, or "none".'),
    }),
    fields: { site: null, client: null, name: null, address: null, state: null, landmark: null },
    refuse: { siteId: SITE_ID },
    prepare: prepareUpdateSite,
    context: siteContext,
    pin: sitePin,
    pinMessage: SITE_CHANGED,
    done: (result) => ({
      message: "Site saved.",
      link: siteLink({ id: idOf(result) ?? "", clientId: idOf(result, "clientId") }),
    }),
    revalidate: SITE_PAGES,
  },
  "sites.set_geofence": {
    spec: inClients(setGeofenceSpec),
    title: "Set a site's geofence",
    toolInput: z.object({
      ...SITE_INPUT,
      lat: z.string().describe("The centre's latitude, like 6.4474, as the person typed it."),
      lng: z.string().describe("The centre's longitude, like 3.3611, as the person typed it."),
      radiusM: z.string().optional().describe("The radius in whole metres, 25 to 2,000."),
    }),
    fields: { site: null, client: null, lat: null, lng: null, radiusM: null },
    refuse: {
      siteId: SITE_ID,
      outline: "A drawn outline is made on the site page's map.",
      mode: "Lira sets a circle; a drawn outline is made on the site page's map.",
    },
    prepare: prepareGeofence,
    context: siteContext,
    pin: sitePin,
    pinMessage: SITE_CHANGED,
    // The coordinates are on the card's rows; the model's sentence names the size only.
    done: (result) => ({
      message: "Geofence saved.",
      link: siteLink({ id: idOf(result) ?? "", clientId: idOf(result, "clientId") }),
    }),
    revalidate: SITE_PAGES,
  },
  "sites.set_status": {
    spec: inClients(setSiteStatusSpec),
    title: "Archive or restore a site",
    toolInput: z.object({
      ...SITE_INPUT,
      status: z.enum(["archived", "active"]).describe("archived to archive, active to restore."),
    }),
    fields: { site: null, client: null, status: null },
    refuse: { siteId: SITE_ID },
    prepare: prepareSiteStatus,
    pin: siteStatusPin,
    pinMessage: SITE_CHANGED,
    done: (result) => ({
      message: "Saved.",
      link: siteLink({ id: idOf(result) ?? "", clientId: idOf(result, "clientId") }),
    }),
    revalidate: SITE_PAGES,
  },

  "checkpoints.add": {
    spec: inClients(addCheckpointSpec),
    title: "Add a checkpoint",
    toolInput: z.object({ ...SITE_INPUT, name: z.string().describe("The new checkpoint's name.") }),
    fields: { site: null, client: null, name: null },
    refuse: { siteId: SITE_ID },
    prepare: async (ctx, raw) => {
      const site = await findSite(ctx, raw);
      if (typeof site === "string") return site;
      const name = text(raw, "name");
      return name ? { siteId: site.id, name } : "Say the checkpoint's name.";
    },
    context: siteContext,
    pin: sitePin,
    pinMessage: SITE_CHANGED,
    done: () => ({
      message: "Checkpoint added. Print the QR sheet again from the site page.",
      link: CLIENTS_LINK,
    }),
    revalidate: SITE_PAGES,
  },
  "checkpoints.rename": {
    spec: inClients(renameCheckpointSpec),
    title: "Rename a checkpoint",
    toolInput: z.object({ ...CHECKPOINT_INPUT, name: z.string().describe("Its new name.") }),
    fields: { site: null, client: null, checkpoint: null, name: null },
    refuse: { checkpointId: CHECKPOINT_ID },
    prepare: async (ctx, raw) => {
      const found = await findCheckpoint(ctx, raw);
      if (typeof found === "string") return found;
      const name = text(raw, "name");
      return name ? { checkpointId: found.checkpointId, name } : "Say the new name.";
    },
    context: siteContext,
    pin: sitePin,
    pinMessage: SITE_CHANGED,
    done: () => ({ message: "Checkpoint renamed.", link: CLIENTS_LINK }),
    revalidate: SITE_PAGES,
  },
  "checkpoints.move": {
    spec: inClients(moveCheckpointSpec),
    title: "Move a checkpoint",
    toolInput: z.object({
      ...CHECKPOINT_INPUT,
      direction: z.enum(["up", "down"]).describe("up for one place earlier, down for later."),
    }),
    fields: { site: null, client: null, checkpoint: null, direction: null },
    refuse: { checkpointId: CHECKPOINT_ID },
    prepare: async (ctx, raw) => {
      const found = await findCheckpoint(ctx, raw);
      if (typeof found === "string") return found;
      const direction = text(raw, "direction");
      return direction === "up" || direction === "down"
        ? { checkpointId: found.checkpointId, direction }
        : "Say up (earlier) or down (later).";
    },
    context: siteContext,
    pin: sitePin,
    pinMessage: SITE_CHANGED,
    done: () => ({ message: "Checkpoint moved.", link: CLIENTS_LINK }),
    revalidate: SITE_PAGES,
  },
  "checkpoints.retire": {
    spec: inClients(retireCheckpointSpec),
    title: "Retire a checkpoint",
    toolInput: z.object(CHECKPOINT_INPUT),
    fields: { site: null, client: null, checkpoint: null },
    refuse: { checkpointId: CHECKPOINT_ID },
    prepare: async (ctx, raw) => {
      const found = await findCheckpoint(ctx, raw);
      return typeof found === "string" ? found : { checkpointId: found.checkpointId };
    },
    context: siteContext,
    pin: sitePin,
    pinMessage: SITE_CHANGED,
    done: () => ({
      message: "Checkpoint retired. Its history stays; its code no longer counts.",
      link: CLIENTS_LINK,
    }),
    revalidate: SITE_PAGES,
  },

  "contracts.create": {
    spec: createContractSpec,
    title: "Add a draft contract",
    toolInput: z.object({
      client: CLIENT_INPUT,
      reference: z
        .string()
        .optional()
        .describe("Its own reference; the next CTR number if not said."),
      ...CONTRACT_FIELDS,
      name: z.string().describe("The contract's name."),
      startDate: z.string().describe("YYYY-MM-DD."),
    }),
    fields: {
      client: null,
      reference: null,
      ...Object.fromEntries(CONTRACT_FIELD_KEYS.map((k) => [k, null])),
    },
    refuse: {
      clientId: "Name the client; Lira finds it.",
      siteIds: "Name the sites; Lira finds them.",
      vatApplies: 'Say vat "yes" or "no".',
    },
    prepare: prepareCreateContract,
    context: async (ctx, data: { clientId: string }) => {
      const client = (await loadClientRefs(ctx)).find((c) => c.id === data.clientId);
      if (!client) throw new MutationError("invalid", "That client wasn't found.");
      return { rows: [{ label: "Client", after: client.name }], note: `Client: ${client.name}.` };
    },
    done: (result) => ({
      message:
        "Draft contract added. Add its rate card and headcount next; nothing is billed until it goes live.",
      link: contractLink(
        idOf(result) && idOf(result, "clientId")
          ? { id: idOf(result)!, clientId: idOf(result, "clientId")! }
          : null,
      ),
    }),
    revalidate: CLIENTS_PAGES,
  },
  "contracts.update": {
    spec: updateContractSpec,
    title: "Change a draft contract",
    toolInput: z.object({ ...CONTRACT_INPUT, ...CONTRACT_FIELDS }),
    fields: {
      contract: null,
      client: null,
      ...Object.fromEntries(CONTRACT_FIELD_KEYS.map((k) => [k, null])),
    },
    refuse: {
      contractId: CONTRACT_ID,
      siteIds: "Name the sites; Lira finds them.",
      vatApplies: 'Say vat "yes" or "no".',
    },
    prepare: prepareUpdateContract,
    context: contractContext,
    pin: contractPin,
    pinMessage: CONTRACT_CHANGED,
    done: () => ({ message: "Draft contract saved.", link: CLIENTS_LINK }),
    revalidate: CLIENTS_PAGES,
  },
  "contract_documents.remove": {
    spec: removeContractDocumentSpec,
    title: "Remove a contract document",
    toolInput: z.object({
      ...CONTRACT_INPUT,
      document: z.string().describe("The document, by its title (or its kind, like insurance)."),
      reason: z.string().describe("Why, in the person's own words; kept with the document."),
    }),
    fields: { contract: null, client: null, document: null, reason: null },
    refuse: { documentId: "Name the contract and the document; Lira finds it." },
    prepare: prepareRemoveDocument,
    context: contractContext,
    pin: documentPin,
    pinMessage: "That document changed since the card was made. Ask Lira again.",
    done: () => ({
      message: "Document removed. It stays on record with your reason and no longer opens.",
      link: CLIENTS_LINK,
    }),
    revalidate: CLIENTS_PAGES,
  },

  "headcount.add": {
    spec: addHeadcountSpec,
    title: "Add a headcount row",
    toolInput: z.object({ ...CONTRACT_INPUT, ...HEADCOUNT_ROW_INPUT }),
    fields: {
      contract: null,
      client: null,
      site: null,
      post: null,
      role: "Role",
      band: "Band",
      unit: "Billed per",
      days: null,
      startTime: null,
      endTime: null,
      people: null,
      notes: "Notes",
    },
    refuse: { contractId: CONTRACT_ID, siteId: "Name the site; Lira finds it." },
    prepare: prepareAddHeadcount,
    context: contractContext,
    pin: headcountPin,
    pinMessage: HEADCOUNT_CHANGED,
    done: () => ({ message: "Headcount row added.", link: CLIENTS_LINK }),
    revalidate: CLIENTS_PAGES,
  },
  "headcount.update": {
    spec: updateHeadcountSpec,
    title: "Change a headcount row",
    toolInput: z.object({
      ...CONTRACT_INPUT,
      ...HEADCOUNT_ROW_INPUT,
      post: z.string().describe("The row's post as it is now, like Gate A · Night."),
      newPost: z.string().optional().describe('The post\'s new name, or "none".'),
    }),
    fields: {
      contract: null,
      client: null,
      site: null,
      // The preview names the row by its new post; the card also shows the row it was.
      post: "Post now",
      newPost: null,
      role: "Role",
      band: "Band",
      unit: "Billed per",
      days: null,
      startTime: null,
      endTime: null,
      people: null,
      notes: "Notes",
    },
    refuse: {
      contractId: CONTRACT_ID,
      headcountId: HEADCOUNT_ID,
      siteId: "A row stays at its site. Remove it and add one at the other site.",
    },
    prepare: prepareUpdateHeadcount,
    context: contractContext,
    pin: headcountPin,
    pinMessage: HEADCOUNT_CHANGED,
    done: () => ({ message: "Headcount row saved.", link: CLIENTS_LINK }),
    revalidate: CLIENTS_PAGES,
  },
  "headcount.remove": {
    spec: removeHeadcountSpec,
    title: "Remove a headcount row",
    toolInput: z.object({
      ...CONTRACT_INPUT,
      site: z.string().optional().describe("The site of the post, when two sites have it."),
      post: z.string().describe("The row's post, like Gate A · Night."),
    }),
    fields: { contract: null, client: null, site: null, post: null },
    refuse: { contractId: CONTRACT_ID, headcountId: HEADCOUNT_ID },
    prepare: prepareRemoveHeadcount,
    context: contractContext,
    pin: headcountPin,
    pinMessage: HEADCOUNT_CHANGED,
    done: () => ({ message: "Headcount row removed.", link: CLIENTS_LINK }),
    revalidate: CLIENTS_PAGES,
  },
};
