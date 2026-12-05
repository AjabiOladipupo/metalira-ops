import "server-only";

import { isBusinessType, type BusinessType, type Modules } from "@/lib/modules";
import { formatDate } from "@/lib/dates";
import {
  formatLineRate,
  formatOvertime,
  formatRateKey,
  planNewVersion,
  STANDARD_BAND,
  type RateCardVersion,
} from "@/lib/rate-cards";
import {
  formatUpliftPercent,
  overtimeBelowRate,
  overtimeBelowRateWarning,
  parseUpliftPercent,
  upliftDateRefusal,
  upliftRateLines,
  type UpliftedLine,
} from "@/lib/billing/uplift";
import { loadActivationPlan, loadPosts, type PostRow } from "@/server/business/activation-data";
import {
  organisationToday,
  rateCardFloor,
  type ContractDetail,
  type ContractRow,
} from "@/server/business/contracts-data";
import type { RecordedJob } from "@/server/business/invoicing/jobs-data";
import {
  loadAddPostContext,
  loadPostDetail,
  type AddPostContext,
  type PostDetail,
} from "@/server/business/live-changes-data";
import { MutationError, type MutationContext } from "@/server/identity/mutate";

import {
  findClientRef,
  loadClientRefs,
  loadContractById,
  loadContractRefs,
  nameKey,
} from "./ops-card-data";

/**
 * What Lira's billing cards read (slice L2.13, docs/LIRA.md "What L2.13 built"): logging a job,
 * going live, a live contract's posts and a rate change. Every read uses the person's own client
 * under their own row-level security, never the secret key. The cards
 * (src/server/lira/billing-cards.ts), their preview (./billing-card-previews.ts) and the
 * `rate_cards.propose_uplift` read go through these functions only, so a unit test can stand in
 * for the database in one place.
 */

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

function failed(what: string, cause: unknown): never {
  throw new MutationError("failed", `Could not read ${what}.`, {}, { cause });
}

/** The company's business type, as the person reads it; null when it can't be read. */
export async function loadBusinessType(ctx: ReadCtx): Promise<BusinessType | null> {
  const { data, error } = await ctx.supabase
    .from("organisations")
    .select("business_type")
    .eq("id", ctx.organisationId)
    .maybeSingle();
  if (error) failed("the company", error);
  return isBusinessType(data?.business_type) ? data.business_type : null;
}

/** The company's calendar day. */
export async function loadToday(ctx: ReadCtx): Promise<string> {
  return organisationToday(ctx.supabase, ctx.organisationId);
}

/** The earliest day a live contract's new rates may start (the database's floor, slice 6.10). */
export async function loadRateFloor(
  ctx: ReadCtx,
  contractId: string,
  today: string,
): Promise<string> {
  return rateCardFloor(ctx.supabase, ctx.organisationId, contractId, today);
}

/**
 * What decides whether a company has posts at Confirm (the card's `applies` at propose): its
 * business type and its modules, as the person reads them. A row the person can't read gives no
 * type and every module off, so the card refuses.
 */
export async function loadCompanySetup(
  ctx: ReadCtx,
): Promise<{ businessType: BusinessType | undefined; modules: Modules }> {
  const { data, error } = await ctx.supabase
    .from("organisations")
    .select("business_type, shifts_enabled, people_enabled, payroll_enabled")
    .eq("id", ctx.organisationId)
    .maybeSingle();
  if (error) failed("the company", error);
  return {
    businessType: isBusinessType(data?.business_type) ? data.business_type : undefined,
    modules: {
      shifts: data?.shifts_enabled === true,
      people: data?.people_enabled === true,
      payroll: data?.payroll_enabled === true,
    },
  };
}

/**
 * The contract's approved jobs on one day, every one (no limit, so a backdated day is never
 * missed: L2.13 review L3), for the duplicate row and the card's pin.
 */
export async function loadApprovedJobsOn(
  ctx: ReadCtx,
  contractId: string,
  workDate: string,
): Promise<RecordedJob[]> {
  const { data, error } = await ctx.supabase
    .from("work_units")
    .select("id, work_date, site_id, rate_role, rate_band, quantity, description, status")
    .eq("organisation_id", ctx.organisationId)
    .eq("contract_id", contractId)
    .eq("kind", "job")
    .eq("status", "approved")
    .eq("work_date", workDate)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (error) failed("the contract's jobs", error);
  return (data ?? []).map((row) => ({
    id: row.id,
    workDate: row.work_date,
    siteId: row.site_id,
    role: row.rate_role ?? "",
    band: row.rate_band ?? STANDARD_BAND,
    quantity: row.quantity ?? 0,
    description: row.description ?? "",
    status: "approved",
    cancelReason: null,
  }));
}

/** The activation checklist and the posts it would open, as the Activate page shows them. */
export async function loadActivationFor(
  ctx: ReadCtx,
  contractId: string,
  goLiveDate: string | null,
) {
  try {
    return await loadActivationPlan(ctx.supabase, ctx.organisationId, contractId, { goLiveDate });
  } catch (cause) {
    failed("the contract", cause);
  }
}

/** A contract's posts with the requirement in force today (or next). */
export async function loadPostsFor(ctx: ReadCtx, contractId: string): Promise<PostRow[]> {
  try {
    return await loadPosts(ctx.supabase, ctx.organisationId, contractId, await loadToday(ctx));
  } catch (cause) {
    failed("the contract's posts", cause);
  }
}

/** One post with every requirement version, or null. */
export async function loadPostDetailFor(ctx: ReadCtx, postId: string): Promise<PostDetail | null> {
  try {
    return await loadPostDetail(ctx.supabase, ctx.organisationId, postId);
  } catch (cause) {
    failed("the post", cause);
  }
}

/** What "Add post" needs: the contract, its sites and the client's other sites, posts, rates. */
export async function loadAddPostFor(
  ctx: ReadCtx,
  contractId: string,
): Promise<AddPostContext | null> {
  try {
    return await loadAddPostContext(ctx.supabase, ctx.organisationId, contractId);
  } catch (cause) {
    failed("the contract", cause);
  }
}

// ---------------------------------------------------------------------------------------------
// Finding a contract by the names the person used
// ---------------------------------------------------------------------------------------------

export interface ContractWords {
  /** The contract's reference (CTR-0002) or name, if said. */
  contract: string;
  /** The client's name, if said. */
  client: string;
}

export interface FoundContract {
  contract: ContractRow;
  clientName: string;
}

/** "CTR-0003 (Brand retainer) and CTR-0004 (Website)". */
export function contractList(rows: readonly ContractRow[]): string {
  const names = rows.map((c) => `${c.reference} (${c.name})`);
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * One contract by its reference or name, or the client's only contract that `fits` when only the
 * client is named. When a client has two that fit, the refusal names them so Lira asks which one
 * ("a client with two contracts"). Never guessed; ids never come from the model.
 */
export async function findContractFor(
  ctx: ReadCtx,
  words: ContractWords,
  fits: { test: (c: ContractRow) => boolean; what: string },
): Promise<FoundContract | string> {
  const [contracts, clients] = await Promise.all([loadContractRefs(ctx), loadClientRefs(ctx)]);
  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  const contractWord = words.contract.trim();
  const clientWord = words.client.trim();
  if (contractWord.length > 200 || clientWord.length > 200) return "That name is too long.";
  let clientId: string | null = null;
  if (clientWord) {
    const client = findClientRef(clients, clientWord);
    if (typeof client === "string") return client;
    clientId = client.id;
  }
  if (contractWord) {
    const k = nameKey(contractWord);
    let found = contracts.filter((c) => nameKey(c.reference) === k);
    if (found.length === 0) found = contracts.filter((c) => nameKey(c.name) === k);
    if (clientId) found = found.filter((c) => c.clientId === clientId);
    if (found.length > 1) {
      return `${found.length} contracts are called ${contractWord}. Say its reference (CTR-…).`;
    }
    const one = found[0];
    if (!one) {
      return `No contract called ${contractWord} was found${clientWord ? ` for ${clientWord}` : ""}.`;
    }
    if (!fits.test(one)) return `${one.reference} isn't ${fits.what}.`;
    return { contract: one, clientName: clientName.get(one.clientId) ?? "" };
  }
  if (!clientId) return "Say which contract, by its reference or its client.";
  const name = clientName.get(clientId) ?? clientWord;
  const candidates = contracts.filter((c) => c.clientId === clientId && fits.test(c));
  if (candidates.length === 0) return `${name} has no ${fits.what}.`;
  if (candidates.length > 1) {
    return `${name} has ${candidates.length} ${fits.what.replace(/^an? /, "")}s: ${contractList(candidates)}. Ask the person which one.`;
  }
  return { contract: candidates[0]!, clientName: name };
}

/** One contract with its sites, terms and every rate card version, or null. */
export async function loadContractDetail(
  ctx: ReadCtx,
  contractId: string,
): Promise<ContractDetail | null> {
  return loadContractById(ctx, contractId);
}

// ---------------------------------------------------------------------------------------------
// A rate change by percent (decision 47)
// ---------------------------------------------------------------------------------------------

export interface UpliftRequest extends ContractWords {
  percent: string;
  from: string;
  /** "no" leaves overtime rates as they are; anything else moves them too. */
  overtime: string;
}

export interface UpliftPlan {
  contract: ContractRow;
  clientName: string;
  bps: number;
  overtime: boolean;
  from: string;
  /** The version that closes the day before `from` (the one the lines come from). */
  base: RateCardVersion;
  lines: UpliftedLine[];
}

const LIVE = { test: (c: ContractRow) => c.status === "active", what: "a live contract" };

/** Whether the person said to leave overtime out. */
export function overtimeLeftOut(value: string): boolean {
  return ["no", "false", "off", "n", "exclude", "without", "leave out"].includes(nameKey(value));
}

/**
 * Plans "+12% from January on Coastline": the live contract, the version the new one replaces,
 * and every line moved by the percent (`upliftRateLines`). A string is the refusal, in words the
 * person can act on. Changes nothing.
 */
export async function planUplift(ctx: ReadCtx, req: UpliftRequest): Promise<UpliftPlan | string> {
  const bps = parseUpliftPercent(req.percent);
  if (bps === null) return "Say the change as a percent from -50% to +100%, like +12%.";
  const found = await findContractFor(ctx, req, LIVE);
  if (typeof found === "string") return found;
  const { contract } = found;
  const today = await loadToday(ctx);
  const dateRefusal = upliftDateRefusal(req.from, today);
  if (dateRefusal) return dateRefusal;
  const floor = await loadRateFloor(ctx, contract.id, today);
  const plan = planNewVersion(contract.versions, req.from, floor, contract);
  if (!plan.ok) return plan.reason;
  const base = contract.versions.find((v) => v.id === plan.closes.id);
  if (!base) return "That contract has no rate card yet. Add the first one on the Rate card tab.";
  const overtime = !overtimeLeftOut(req.overtime);
  const moved = upliftRateLines(base.lines, { bps, overtime });
  if (!moved.ok) return moved.reason;
  return {
    contract,
    clientName: found.clientName,
    bps,
    overtime,
    from: req.from,
    base,
    lines: moved.lines,
  };
}

/** The rate card note a Lira rate change carries: "+12% on every line, overtime too (via Lira)". */
export function upliftNote(plan: Pick<UpliftPlan, "bps" | "overtime">): string {
  return `${formatUpliftPercent(plan.bps)} on every line, overtime ${plan.overtime ? "too" : "unchanged"} (via Lira)`;
}

/**
 * The `rate_cards.propose_uplift` read: what the change would do, line by line, before any card.
 * Rates are worked out on the server in kobo and shown as the rate card shows them.
 */
export async function upliftSummary(ctx: ReadCtx, req: UpliftRequest) {
  const plan = await planUplift(ctx, req);
  if (typeof plan === "string") throw new MutationError("invalid", plan);
  return {
    contract: `${plan.contract.reference} · ${plan.contract.name}`,
    client: plan.clientName,
    change: formatUpliftPercent(plan.bps),
    overtime: plan.overtime ? "moves too" : "stays as it is",
    newRatesFrom: formatDate(plan.from),
    currentRatesFrom: formatDate(plan.base.effectiveFrom),
    lines: plan.lines.map((l) => ({
      line: formatRateKey(l.after),
      rateBefore: formatLineRate(l.before),
      rateAfter: formatLineRate(l.after),
      overtimeBefore: formatOvertime(l.before),
      overtimeAfter: formatOvertime(l.after),
    })),
    warning: overtimeBelowRateWarning(overtimeBelowRate(plan.lines.map((l) => l.after))),
    next: "Nothing has changed. To make it, propose rate_cards.add_version with the same contract, percent, from and overtime.",
  };
}
