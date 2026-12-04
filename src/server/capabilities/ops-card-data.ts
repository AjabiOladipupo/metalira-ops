import "server-only";

import {
  listContractDocuments,
  type ContractDocument,
} from "@/server/business/contract-documents-data";
import {
  listContracts,
  loadContract,
  organisationToday,
  type ContractDetail,
  type ContractRow,
} from "@/server/business/contracts-data";
import { loadHeadcountContext } from "@/server/business/headcount-data";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import { loadOfficeSite, loadSite, type SiteDetail } from "@/server/sites/sites-data";

/**
 * What the role-parity ops manager cards read (docs/LIRA.md "What role parity ops manager
 * built"), each with the person's own client, under their own row-level security, never the
 * secret key. The previews (./ops-card-previews.ts) and the cards' prepare steps and pins
 * (src/server/lira/ops-cards.ts) read through these functions only, so a unit test can stand in
 * for the database in one place.
 *
 * None of them selects a checkpoint's QR token, a worker's location, a phone or an email of a
 * worker. A client contact's email and phone are read for the contact cards, which show them to
 * the person on the card (as the contact add card does) and never in the model's sentence.
 */

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

const LIMIT = 5000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function failed(what: string, cause: unknown): never {
  throw new MutationError("failed", `Could not read ${what}.`, {}, { cause });
}

// ---------------------------------------------------------------------------------------------
// Clients and sites, by name
// ---------------------------------------------------------------------------------------------

export interface ClientRef {
  id: string;
  name: string;
  status: string;
}

export interface SiteRef {
  id: string;
  name: string;
  /** Null for one of the company's own offices. */
  clientId: string | null;
  clientName: string | null;
  status: string;
}

/** Every client the person can read, archived ones too (a restore names an archived client). */
export async function loadClientRefs(ctx: ReadCtx): Promise<ClientRef[]> {
  const { data, error } = await ctx.supabase
    .from("clients")
    .select("id, name, status")
    .eq("organisation_id", ctx.organisationId)
    .limit(LIMIT);
  if (error) failed("the clients", error);
  return (data ?? []).map((c) => ({ id: c.id, name: c.name, status: c.status }));
}

/** Every site and office the person can read, with its client's name, archived ones too. */
export async function loadSiteRefs(ctx: ReadCtx): Promise<SiteRef[]> {
  const [sites, clients] = await Promise.all([
    ctx.supabase
      .from("sites")
      .select("id, name, client_id, status")
      .eq("organisation_id", ctx.organisationId)
      .limit(LIMIT),
    loadClientRefs(ctx),
  ]);
  if (sites.error) failed("the sites", sites.error);
  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  return (sites.data ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    clientId: s.client_id,
    clientName: s.client_id ? (clientName.get(s.client_id) ?? null) : null,
    status: s.status,
  }));
}

/**
 * One site or office with its address, geofence and active checkpoints (in round order), as the
 * site page shows them to the person, or null. Never the checkpoints' QR tokens.
 */
export async function loadSiteDetailById(ctx: ReadCtx, siteId: string): Promise<SiteDetail | null> {
  if (!UUID.test(siteId)) return null;
  const { data: row, error } = await ctx.supabase
    .from("sites")
    .select("client_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", siteId)
    .maybeSingle();
  if (error) failed("the site", error);
  if (!row) return null;
  try {
    return row.client_id
      ? await loadSite(ctx.supabase, ctx.organisationId, row.client_id, siteId)
      : await loadOfficeSite(ctx.supabase, ctx.organisationId, siteId);
  } catch (cause) {
    failed("the site", cause);
  }
}

/**
 * What archiving a site touches (money review M2): the live contracts that cover it, and the
 * shifts with someone assigned there from the company's today on (published or not).
 */
export interface SiteUse {
  liveContracts: number;
  shiftsFromToday: number;
}

export async function loadSiteUse(ctx: ReadCtx, siteId: string): Promise<SiteUse> {
  if (!UUID.test(siteId)) return { liveContracts: 0, shiftsFromToday: 0 };
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  const [links, shifts] = await Promise.all([
    ctx.supabase
      .from("contract_sites")
      .select("contract_id")
      .eq("organisation_id", ctx.organisationId)
      .eq("site_id", siteId)
      .limit(LIMIT),
    ctx.supabase
      .from("shift_assignments")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", ctx.organisationId)
      .eq("site_id", siteId)
      .eq("status", "assigned")
      .gte("shift_date", today),
  ]);
  if (links.error) failed("the site's contracts", links.error);
  if (shifts.error) failed("the site's shifts", shifts.error);
  const ids = [...new Set((links.data ?? []).map((l) => l.contract_id))];
  let liveContracts = 0;
  if (ids.length > 0) {
    const { data, error } = await ctx.supabase
      .from("contracts")
      .select("id")
      .eq("organisation_id", ctx.organisationId)
      .eq("status", "active")
      .in("id", ids)
      .limit(LIMIT);
    if (error) failed("the site's contracts", error);
    liveContracts = (data ?? []).length;
  }
  return { liveContracts, shiftsFromToday: shifts.count ?? 0 };
}

/** The site a checkpoint belongs to, or null. */
export async function loadCheckpointSiteId(
  ctx: ReadCtx,
  checkpointId: string,
): Promise<string | null> {
  if (!UUID.test(checkpointId)) return null;
  const { data, error } = await ctx.supabase
    .from("site_checkpoints")
    .select("site_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", checkpointId)
    .maybeSingle();
  if (error) failed("the checkpoint", error);
  return data?.site_id ?? null;
}

/**
 * What a contract card says about VAT and payment terms, as the contract pages do: whether the
 * company is VAT registered (a new contract's VAT box starts from it), the company's payment
 * terms and the client's own (read through `client_billing`, as the billing columns aren't
 * granted on `clients`).
 */
export async function loadContractSetting(
  ctx: ReadCtx,
  clientId: string,
): Promise<{ vatRegistered: boolean; companyTermsDays: number; clientTermsDays: number | null }> {
  const [company, billing] = await Promise.all([
    ctx.supabase
      .from("organisations")
      .select("vat_registered, payment_terms_days")
      .eq("id", ctx.organisationId)
      .maybeSingle(),
    UUID.test(clientId)
      ? ctx.supabase.rpc("client_billing", {
          p_organisation_id: ctx.organisationId,
          p_client_id: clientId,
        })
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (company.error) failed("the company", company.error);
  if (billing.error) failed("the client's terms", billing.error);
  const row = (billing.data ?? [])[0] as { billing_terms_days?: number | null } | undefined;
  return {
    vatRegistered: company.data?.vat_registered ?? false,
    companyTermsDays: company.data?.payment_terms_days ?? 30,
    clientTermsDays: row?.billing_terms_days ?? null,
  };
}

// ---------------------------------------------------------------------------------------------
// Client contacts
// ---------------------------------------------------------------------------------------------

export interface ContactRow {
  id: string;
  clientId: string;
  name: string;
  email: string;
  phone: string | null;
  role: string;
  isPrimary: boolean;
}

/**
 * A client's active contacts, oldest first (the order the database promotes a new primary in
 * when the primary is removed: created_at, then id).
 */
export async function loadClientContacts(ctx: ReadCtx, clientId: string): Promise<ContactRow[]> {
  if (!UUID.test(clientId)) return [];
  const { data, error } = await ctx.supabase
    .from("client_contacts")
    .select("id, client_id, name, email, phone, role, is_primary, created_at")
    .eq("organisation_id", ctx.organisationId)
    .eq("client_id", clientId)
    .eq("status", "active")
    .order("created_at")
    .order("id")
    .limit(500);
  if (error) failed("the client's contacts", error);
  return (data ?? []).map((c) => ({
    id: c.id,
    clientId: c.client_id,
    name: c.name,
    email: c.email,
    phone: c.phone,
    role: c.role,
    isPrimary: c.is_primary,
  }));
}

/** The client a contact belongs to, or null. */
export async function loadContactClientId(ctx: ReadCtx, contactId: string): Promise<string | null> {
  if (!UUID.test(contactId)) return null;
  const { data, error } = await ctx.supabase
    .from("client_contacts")
    .select("client_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", contactId)
    .eq("status", "active")
    .maybeSingle();
  if (error) failed("the contact", error);
  return data?.client_id ?? null;
}

// ---------------------------------------------------------------------------------------------
// Contracts, their documents and headcount
// ---------------------------------------------------------------------------------------------

/** Every contract the person can read, newest first. */
export async function loadContractRefs(ctx: ReadCtx): Promise<ContractRow[]> {
  try {
    return await listContracts(ctx.supabase, ctx.organisationId);
  } catch (cause) {
    failed("the contracts", cause);
  }
}

/** One contract with its terms and sites, or null. */
export async function loadContractById(
  ctx: ReadCtx,
  contractId: string,
): Promise<ContractDetail | null> {
  if (!UUID.test(contractId)) return null;
  const { data: row, error } = await ctx.supabase
    .from("contracts")
    .select("client_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", contractId)
    .maybeSingle();
  if (error) failed("the contract", error);
  if (!row) return null;
  try {
    return await loadContract(ctx.supabase, ctx.organisationId, row.client_id, contractId);
  } catch (cause) {
    failed("the contract", cause);
  }
}

/** A contract's documents: titles, kinds and status (never a link to the file). */
export async function loadContractDocs(
  ctx: ReadCtx,
  contractId: string,
): Promise<ContractDocument[]> {
  try {
    return await listContractDocuments(ctx.supabase, ctx.organisationId, contractId);
  } catch (cause) {
    failed("the contract's documents", cause);
  }
}

/** The contract a document belongs to, or null. */
export async function loadDocumentContractId(
  ctx: ReadCtx,
  documentId: string,
): Promise<string | null> {
  if (!UUID.test(documentId)) return null;
  const { data, error } = await ctx.supabase
    .from("contract_documents")
    .select("contract_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", documentId)
    .maybeSingle();
  if (error) failed("the document", error);
  return data?.contract_id ?? null;
}

// ---------------------------------------------------------------------------------------------
// Finding clients and sites by the names the person used
// ---------------------------------------------------------------------------------------------

const MAX_NAME = 200;

/** Case, spacing and width folded, to compare names the way a person reads them. */
export function nameKey(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** "office", "head office", "our office": a client named so means one of the company's offices. */
const OFFICE_WORDS = new Set(["office", "head office", "our office", "your office", "the office"]);

export function isOfficeWord(value: string): boolean {
  return OFFICE_WORDS.has(nameKey(value));
}

/**
 * One client by its name, as the person said it. Client names are unique per company ignoring
 * case, so more than one match can only be a name that differs in spacing: never guessed.
 */
export function findClientRef(
  clients: readonly ClientRef[],
  value: string,
  options: { archived?: boolean } = {},
): ClientRef | string {
  if (!value.trim()) return "Say which client.";
  if (value.length > MAX_NAME) return "That name is too long.";
  const same = clients.filter((c) => nameKey(c.name) === nameKey(value));
  const found = same.filter((c) => options.archived || c.status !== "archived");
  if (found.length === 1) return found[0]!;
  if (found.length > 1) {
    return `More than one client is called ${value}. Make that change on the screen.`;
  }
  return same.length > 0
    ? `${same[0]!.name} is archived. Restore the client first.`
    : `No client called ${value} was found.`;
}

/**
 * One site or office by its name and, when two clients share the name, its client ("office"
 * for the company's own). Archived sites only when asked (a restore). Never guessed.
 */
export function findSiteRef(
  sites: readonly SiteRef[],
  site: string,
  client: string,
  options: { archived?: boolean } = {},
): SiteRef | string {
  if (!site.trim()) return "Say which site.";
  if (site.length > MAX_NAME || client.length > MAX_NAME) return "That name is too long.";
  let found = sites.filter(
    (s) => nameKey(s.name) === nameKey(site) && (options.archived || s.status !== "archived"),
  );
  if (client) {
    found = isOfficeWord(client)
      ? found.filter((s) => s.clientId === null)
      : found.filter((s) => nameKey(s.clientName ?? "") === nameKey(client));
  }
  if (found.length === 1) return found[0]!;
  if (found.length > 1) {
    return `${found.length} sites are called ${site}. Say which client's site it is, or "office" for your own office.`;
  }
  const open = options.archived ? "" : "open ";
  return client
    ? `No ${open}site called ${site} was found for ${client}.`
    : `No ${open}site called ${site} was found.`;
}

/** A contract's headcount rows, its status and pricing, as the Headcount tab reads them. */
export async function loadHeadcountFor(ctx: ReadCtx, contractId: string) {
  try {
    return await loadHeadcountContext(ctx.supabase, ctx.organisationId, contractId);
  } catch (cause) {
    failed("the contract's headcount", cause);
  }
}
