import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { rateCardInForce, normaliseKeyPart, STANDARD_BAND } from "@/lib/rate-cards";
import { NO_FIXED_SITE_NAME } from "@/lib/no-fixed-site";
import type { BusinessType, Modules } from "@/lib/modules";
import { activateContractSpec } from "@/server/business/activation";
import { addRateCardVersionSpec } from "@/server/business/contracts";
import type { ContractRow } from "@/server/business/contracts-data";
import { recordJobSpec } from "@/server/business/invoicing/jobs";
import { addPostSpec, changeRequirementSpec, closePostSpec } from "@/server/business/live-changes";
import {
  findContractFor,
  loadActivationFor,
  loadAddPostFor,
  loadApprovedJobsOn,
  loadBusinessType,
  loadCompanySetup,
  loadContractDetail,
  loadPostDetailFor,
  loadPostsFor,
  loadRateFloor,
  loadToday,
  planUplift,
  upliftNote,
  type ContractWords,
} from "@/server/capabilities/billing-card-data";
import { jobRateLabel } from "@/server/capabilities/billing-card-previews";
import { nameKey } from "@/server/capabilities/ops-card-data";
import {
  overtimeBelowRate,
  overtimeBelowRateWarning,
  upliftDateRefusal,
  upliftedLinesInput,
} from "@/lib/billing/uplift";
import { MutationError, type MutationContext } from "@/server/identity/mutate";

import type { CardConfig, CardContext } from "./cards";
import { isNone, text } from "./onboarding-cards";
import { parseDays } from "./ops-cards";

/**
 * Lira's billing cards (slice L2.13; owner decisions 39, 43 and 47; docs/LIRA.md "What L2.13
 * built"). Each runs the screen's own `mutate()` spec as the person (cards.ts), so roles, areas,
 * Zod, the database's own checks and the `lira` audit channel all apply:
 *
 * - `jobs.record` (decision 39): log one finished job on a live per job contract, priced by the
 *   invoice drafts' own pricing. Offered only to a company that delivers services or projects.
 * - `contracts.activate` (decision 43): a draft goes live once its checklist is clear. Lira never
 *   emails the client: the welcome email is sent from the Activate page.
 * - `posts.change_requirement`, `posts.add`, `posts.close` (decision 43): a live contract's
 *   headcount, one post a card, from a date.
 * - `rate_cards.add_version` (decision 47): every line moved by a percent from a day that hasn't
 *   started, as a new dated version; the one before closes the day before (rule 3).
 *
 * The model names clients, contracts, sites, posts and job rates as the person did. The prepare
 * step finds them as the person and refuses a name that fits nobody or more than one; a client
 * with two contracts that fit is refused with both named, so Lira asks which. Ids, rate lines and
 * amounts never come from the model. Every card pins what it showed and Confirm refuses if it
 * moved. `contracts.end` and `posts.cancel_requirement_change` stay on the screen.
 */

type Raw = Record<string, unknown>;
type Ctx = Parameters<NonNullable<CardConfig["prepare"]>>[0];
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const sha = (value: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify(value ?? null, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v)),
      "utf8",
    )
    .digest("hex");

const CLIENTS_PAGES = [{ path: "/app/clients", type: "layout" }] as const;
const CLIENTS_LINK = { href: "/app/clients", label: "Open clients" };

function words(raw: Raw): ContractWords {
  return { contract: text(raw, "contract"), client: text(raw, "client") };
}

const CONTRACT_INPUT = {
  contract: z
    .string()
    .optional()
    .describe("The contract, by its reference (CTR-0002) or its name, as the person said it."),
  client: z
    .string()
    .optional()
    .describe(
      "The client, by name. With no contract named, Lira uses the client's only contract that fits and asks which when there are two.",
    ),
};

const CONTRACT_ID = "Name the contract or its client; Lira finds it.";

/** Which contract: reference, name and client, as a row and in the card's sentence. */
async function contractContext(ctx: ReadCtx, contractId: string): Promise<CardContext> {
  const contract = await loadContractDetail(ctx, contractId);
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

/** The versions of a rate card as pinned: dates and every line's rate key and kobo. */
function versionsPin(contract: Pick<ContractRow, "versions">) {
  return contract.versions.map((v) => ({
    id: v.id,
    from: v.effectiveFrom,
    to: v.effectiveTo,
    lines: v.lines.map((l) => [
      l.role,
      l.band,
      l.unit,
      l.rateKobo,
      l.otRateKobo,
      l.otMultiplierBps,
      l.serviceType,
      l.whtRateBps,
    ]),
  }));
}

/** Posts are site staff's: a company that runs staff at sites, or one with Shifts on. */
function siteStaffOnly(company: { businessType?: BusinessType; modules: Modules }): string | null {
  return company.businessType === "workforce" || company.modules.shifts
    ? null
    : "That company doesn't run staff at sites, so it has no posts. Turn on Shifts first.";
}

/**
 * A posts spec with `siteStaffOnly` checked again at Confirm, from the company's current
 * business type and modules as the person reads them (L2.13 review L2): Shifts may have been
 * switched off between the card and the click. The screen's own spec runs unchanged after.
 */
function siteStaffAtConfirm<T extends { run: (mctx: never) => unknown }>(spec: T): T {
  return {
    ...spec,
    run: (async (mctx: MutationContext) => {
      const refusal = siteStaffOnly(await loadCompanySetup(mctx));
      if (refusal) throw new MutationError("invalid", refusal);
      return (spec.run as (m: MutationContext) => unknown)(mctx);
    }) as T["run"],
  };
}

const changeRequirementCardSpec = siteStaffAtConfirm(changeRequirementSpec);
const addPostCardSpec = siteStaffAtConfirm(addPostSpec);
const closePostCardSpec = siteStaffAtConfirm(closePostSpec);

// ---------------------------------------------------------------------------------------------
// Decision 39: log a finished job
// ---------------------------------------------------------------------------------------------

const SERVICES_ONLY =
  "Lira logs jobs only for a company that delivers services or projects. Record it on the contract's Jobs tab.";

function servicesOnly(company: { businessType?: BusinessType }): string | null {
  return company.businessType === "services" ? null : SERVICES_ONLY;
}

const LIVE_PER_JOB = {
  test: (c: ContractRow) => c.type === "per_job" && c.status === "active",
  what: "a live per job contract",
};

const JOB_INPUT = z.object({
  ...CONTRACT_INPUT,
  day: z.string().describe("The day the job was done, YYYY-MM-DD (today or earlier)."),
  rate: z
    .string()
    .optional()
    .describe(
      "The job rate on the rate card, like Logo design. Leave it out only when the contract has one job rate.",
    ),
  quantity: z.string().optional().describe("How many, a whole number; 1 if not said."),
  description: z.string().optional().describe("What the job was, in the person's words."),
  site: z
    .string()
    .optional()
    .describe('A site of the contract by name; leave it out (or "none") for no fixed site.'),
});

/** The job rate lines of a version, each as "role · band". */
function jobLines(version: { lines: { role: string; band: string; unit: string }[] } | null) {
  return (version?.lines ?? []).filter((l) => l.unit === "job");
}

function lineMatches(line: { role: string; band: string }, said: string): boolean {
  const k = nameKey(said);
  const label = nameKey(jobRateLabel(line.role, line.band));
  const role = nameKey(line.role);
  return k === label || k === role || k === nameKey(`${line.role} ${line.band}`);
}

async function prepareRecordJob(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  // The company's own setting, as the person reads it: never the model's word for it.
  if ((await loadBusinessType(ctx)) !== "services") return SERVICES_ONLY;
  const found = await findContractFor(ctx, words(raw), LIVE_PER_JOB);
  if (typeof found === "string") return found;
  const contract = await loadContractDetail(ctx, found.contract.id);
  if (!contract) return "That contract wasn't found.";
  const day = text(raw, "day");
  if (!ISO_DATE.test(day)) return "Say the day the job was done, like 2026-12-03.";
  const today = await loadToday(ctx);
  if (day > today) return "A job is logged once it is done: today or earlier.";
  if (contract.goLiveDate && day < contract.goLiveDate) {
    return `${contract.reference} went live on ${contract.goLiveDate}. Choose a day from then.`;
  }
  if (contract.endDate && day > contract.endDate) {
    return `${contract.reference} ended on ${contract.endDate}. Choose a day before then.`;
  }
  const version = rateCardInForce(contract.versions, day, contract.endDate);
  const lines = jobLines(version);
  if (lines.length === 0) {
    return `${contract.reference} has no job rate on the rate card in force on ${day}. Add one on the Rate card tab.`;
  }
  const options = lines.map((l) => jobRateLabel(l.role, l.band)).join(", ");
  const said = text(raw, "rate");
  let picked = said ? lines.filter((l) => lineMatches(l, said)) : lines;
  // "Logo" for the one line "Logo design · Rush" and "Logo design" is still unclear: ask.
  if (said && picked.length > 1) {
    picked = picked.filter((l) => nameKey(jobRateLabel(l.role, l.band)) === nameKey(said));
  }
  if (picked.length !== 1) {
    return said && picked.length === 0
      ? `${contract.reference} has no job rate called ${said}. Its job rates are: ${options}. Ask the person which one.`
      : `${contract.reference} has ${lines.length} job rates: ${options}. Ask the person which one.`;
  }
  const line = picked[0]!;
  const quantityText = text(raw, "quantity") || "1";
  if (!/^\d{1,5}$/.test(quantityText)) return "Say how many as a whole number, like 2.";
  const siteSaid = text(raw, "site");
  let siteId = "";
  if (siteSaid && !isNone(siteSaid) && nameKey(siteSaid) !== nameKey(NO_FIXED_SITE_NAME)) {
    const sites = contract.sites.filter(
      (s) => s.name !== NO_FIXED_SITE_NAME && nameKey(s.name) === nameKey(siteSaid),
    );
    if (sites.length !== 1) {
      return sites.length === 0
        ? `${siteSaid} isn't one of ${contract.reference}'s sites. Leave the site out for no fixed site.`
        : `More than one of ${contract.reference}'s sites is called ${siteSaid}.`;
    }
    siteId = sites[0]!.id;
  }
  const band = normaliseKeyPart(line.band) === STANDARD_BAND ? "" : line.band;
  return {
    contractId: contract.id,
    siteId,
    workDate: day,
    rateKey: `${line.role}\t${band}`,
    quantity: quantityText,
    // Claude default under the owner's delegation, 4 Dec 2026: the job rate's name when the
    // person gave no description; the card shows it either way.
    description: text(raw, "description", 300) || jobRateLabel(line.role, line.band),
  };
}

/** What the job's amount and the duplicate row depend on: the contract, its rates and jobs. */
async function jobPin(
  ctx: ReadCtx,
  data: { contractId: string; workDate: string; rateKey: { role: string; band: string } },
): Promise<string> {
  const [contract, jobs] = await Promise.all([
    loadContractDetail(ctx, data.contractId),
    loadApprovedJobsOn(ctx, data.contractId, data.workDate),
  ]);
  return sha(
    contract && {
      status: contract.status,
      type: contract.type,
      goLive: contract.goLiveDate,
      end: contract.endDate,
      sites: contract.sites.map((s) => [s.id, s.name]),
      versions: versionsPin(contract),
      sameDay: jobs.map((j) => [j.id, j.role, j.band, j.quantity]).sort(),
    },
  );
}

/**
 * The screen's own spec, with the business type checked again at Confirm as the person (the
 * card is offered only to a services or project business; the screen records jobs for all).
 */
const recordJobCardSpec: typeof recordJobSpec = {
  ...recordJobSpec,
  run: async (mctx) => {
    if ((await loadBusinessType(mctx)) !== "services") {
      throw new MutationError("invalid", SERVICES_ONLY);
    }
    return recordJobSpec.run(mctx);
  },
};

// ---------------------------------------------------------------------------------------------
// Decision 43: go live
// ---------------------------------------------------------------------------------------------

const DRAFT = { test: (c: ContractRow) => c.status === "draft", what: "a draft contract" };

async function prepareActivate(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const found = await findContractFor(ctx, words(raw), DRAFT);
  if (typeof found === "string") return found;
  const goLive = text(raw, "goLiveDate");
  if (goLive && !ISO_DATE.test(goLive)) return "Say the go-live date like 2027-01-04.";
  const loaded = await loadActivationFor(ctx, found.contract.id, goLive || null);
  if (!loaded) return "That contract wasn't found.";
  if (!loaded.plan.ready) {
    const issues = loaded.plan.issues.map((i) => i.message).join(" ");
    return `${found.contract.reference} can't go live yet: ${issues} Fix these on the contract's Activate page.`;
  }
  // Lira never emails a client: the welcome email is sent from the Activate page.
  return { contractId: found.contract.id, goLiveDate: goLive, sendWelcome: "" };
}

async function activationPin(
  ctx: ReadCtx,
  data: { contractId: string; goLiveDate: string | null },
): Promise<string> {
  const loaded = await loadActivationFor(ctx, data.contractId, data.goLiveDate);
  return sha(
    loaded && {
      status: loaded.context.contract.status,
      ready: loaded.plan.ready,
      goLive: loaded.plan.goLiveDate,
      posts: loaded.plan.posts,
      issues: loaded.plan.issues.map((i) => i.code),
    },
  );
}

// ---------------------------------------------------------------------------------------------
// Decision 43: a live contract's posts
// ---------------------------------------------------------------------------------------------

const LIVE = { test: (c: ContractRow) => c.status === "active", what: "a live contract" };

const POST_INPUT = {
  ...CONTRACT_INPUT,
  post: z.string().describe('The post, by name, like "Gate A · Night".'),
  site: z.string().optional().describe("The post's site, when two sites have a post of that name."),
};

const POST_ID = "Name the contract and the post; Lira finds it.";

/** One open post of a live contract by its name (and site when two sites have it). */
async function findPost(
  ctx: Ctx,
  raw: Raw,
): Promise<{ postId: string; contractId: string } | string> {
  const found = await findContractFor(ctx, words(raw), LIVE);
  if (typeof found === "string") return found;
  const said = text(raw, "post");
  if (!said) return "Say which post, like Gate A · Night.";
  const posts = (await loadPostsFor(ctx, found.contract.id)).filter((p) => p.status === "open");
  const k = nameKey(said);
  let matches = posts.filter((p) => nameKey(p.name) === k);
  if (matches.length === 0) {
    matches = posts.filter(
      (p) => nameKey(p.role) === k || nameKey(jobRateLabel(p.role, p.band)) === k,
    );
  }
  const site = text(raw, "site");
  if (site) matches = matches.filter((p) => nameKey(p.siteName) === nameKey(site));
  if (matches.length === 1) return { postId: matches[0]!.id, contractId: found.contract.id };
  if (matches.length > 1) {
    return `${matches.length} open posts on ${found.contract.reference} match ${said}: ${matches
      .map((p) => `${p.name} at ${p.siteName}`)
      .join(", ")}. Ask the person which one.`;
  }
  return `${found.contract.reference} has no open post called ${said}${site ? ` at ${site}` : ""}.`;
}

/** The post's name and site, then its contract, as rows and in the card's sentence. */
async function postContext(ctx: ReadCtx, data: { postId: string }): Promise<CardContext> {
  const detail = await loadPostDetailFor(ctx, data.postId);
  if (!detail) throw new MutationError("invalid", "That post wasn't found.");
  const contract = await contractContext(ctx, detail.post.contractId);
  return {
    rows: [
      ...contract.rows,
      { label: "Post", after: `${detail.post.name} at ${detail.post.siteName}` },
    ],
    note: `${contract.note ?? ""} Post: ${detail.post.name} at ${detail.post.siteName}.`.trim(),
  };
}

/** A post as the card showed it: status, days staffed and every requirement version. */
async function postPin(ctx: ReadCtx, data: { postId: string }): Promise<string> {
  const detail = await loadPostDetailFor(ctx, data.postId);
  return sha(
    detail && {
      contract: [detail.contract.status, detail.contract.endDate, detail.contract.clientArchived],
      post: [detail.post.status, detail.post.openedOn, detail.post.closedOn],
      versions: detail.versions.map((v) => [
        v.id,
        v.effectiveFrom,
        v.effectiveTo,
        v.daysOfWeek,
        v.startTime,
        v.endTime,
        v.requiredCount,
      ]),
    },
  );
}

const REQUIREMENT_INPUT = {
  from: z.string().describe("YYYY-MM-DD, tomorrow or later."),
  days: z.string().optional().describe('The days, like "Mon-Fri", "weekdays" or "every day".'),
  startTime: z.string().optional().describe("HH:MM."),
  endTime: z.string().optional().describe("HH:MM; at or before the start means the next day."),
  people: z.string().optional().describe("How many people at the post at once."),
  note: z.string().optional().describe("A note kept on the change log, in the person's words."),
};

async function prepareChangeRequirement(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const post = await findPost(ctx, raw);
  if (typeof post === "string") return post;
  const from = text(raw, "from");
  if (!ISO_DATE.test(from)) return "Say the day the change starts, like 2026-12-15.";
  if (!["days", "startTime", "endTime", "people"].some((k) => text(raw, k))) {
    return "Say what changes: the people, the days or the hours.";
  }
  const detail = await loadPostDetailFor(ctx, post.postId);
  if (!detail) return "That post wasn't found.";
  const row = (await loadPostsFor(ctx, post.contractId)).find((p) => p.id === post.postId);
  const current = row?.current ?? null;
  if (!current) return "That post has no requirement to change. Change it on the post's page.";
  let days = current.daysOfWeek.map(String);
  const saidDays = text(raw, "days");
  if (saidDays) {
    const parsed = parseDays(saidDays);
    if (!parsed) return 'Say the days like "Mon-Fri", "weekdays" or "every day".';
    days = parsed;
  }
  return {
    postId: post.postId,
    from,
    days,
    startTime: text(raw, "startTime") || current.startTime,
    endTime: text(raw, "endTime") || current.endTime,
    requiredCount: text(raw, "people") || String(current.requiredCount),
    note: text(raw, "note", 500),
  };
}

async function prepareClosePost(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const post = await findPost(ctx, raw);
  if (typeof post === "string") return post;
  const lastDay = text(raw, "lastDay");
  if (!ISO_DATE.test(lastDay)) return "Say the post's last day staffed, like 2026-12-31.";
  const reason = text(raw, "reason", 500);
  if (!reason) return "Say why the post is closing, in the person's own words.";
  return { postId: post.postId, lastDay, reason };
}

async function prepareAddPost(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const found = await findContractFor(ctx, words(raw), LIVE);
  if (typeof found === "string") return found;
  const context = await loadAddPostFor(ctx, found.contract.id);
  if (!context) return "That contract wasn't found.";
  const siteSaid = text(raw, "site");
  const open = context.sites.filter((s) => !s.archived && s.name !== NO_FIXED_SITE_NAME);
  const onContract = open.filter((s) => s.onContract);
  let site;
  if (siteSaid) {
    const matches = open.filter((s) => nameKey(s.name) === nameKey(siteSaid));
    if (matches.length !== 1) {
      return matches.length === 0
        ? `${found.clientName} has no open site called ${siteSaid}. Add the site first.`
        : `${found.clientName} has more than one site called ${siteSaid}.`;
    }
    site = matches[0]!;
  } else if (onContract.length === 1) {
    site = onContract[0]!;
  } else {
    return "Say which site the post is at.";
  }
  if (!text(raw, "role")) return "Say the post's role, like Guard.";
  if (!text(raw, "days") || !text(raw, "startTime") || !text(raw, "endTime")) {
    return "Say the post's days and hours, like every day 18:00 to 06:00.";
  }
  const from = text(raw, "from");
  if (!ISO_DATE.test(from)) return "Say the day the post opens, like 2026-12-15.";
  const days = parseDays(text(raw, "days"));
  if (!days) return 'Say the days like "Mon-Fri", "weekdays" or "every day".';
  return {
    contractId: found.contract.id,
    siteId: site.id,
    postName: text(raw, "post"),
    role: text(raw, "role"),
    band: text(raw, "band"),
    unit: text(raw, "unit") || "shift",
    from,
    days,
    startTime: text(raw, "startTime"),
    endTime: text(raw, "endTime"),
    requiredCount: text(raw, "people") || "1",
    // The card shows "Contract sites: Adds …" when the site isn't on the contract yet.
    addSite: site.onContract ? "" : "on",
    note: text(raw, "note", 500),
  };
}

/** What adding a post depends on: the contract, its sites, posts at each site and the rates. */
async function addPostPin(ctx: ReadCtx, data: { contractId: string }): Promise<string> {
  const context = await loadAddPostFor(ctx, data.contractId);
  return sha(
    context && {
      contract: [
        context.contract.status,
        context.contract.endDate,
        context.contract.clientArchived,
      ],
      sites: context.sites,
      posts: context.sitePosts,
      rates: context.rates.map((v) => [v.id, v.effectiveFrom, v.effectiveTo, v.lines.length]),
    },
  );
}

// ---------------------------------------------------------------------------------------------
// Decision 47: a rate change by percent
// ---------------------------------------------------------------------------------------------

const RATE_INPUT = z.object({
  ...CONTRACT_INPUT,
  percent: z.string().describe("The change, like +12% or -5%: from -50% to +100%."),
  from: z.string().describe("The day the new rates start, YYYY-MM-DD, after today."),
  overtime: z
    .string()
    .optional()
    .describe('"no" to leave overtime rates as they are; otherwise they move too.'),
});

async function prepareUplift(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const plan = await planUplift(ctx, {
    ...words(raw),
    percent: text(raw, "percent"),
    from: text(raw, "from"),
    overtime: text(raw, "overtime"),
  });
  if (typeof plan === "string") return plan;
  return {
    contractId: plan.contract.id,
    effectiveFrom: plan.from,
    lines: JSON.stringify(upliftedLinesInput(plan.lines)),
    note: upliftNote(plan),
  };
}

/** What the new version replaces: the contract's dates, every version and the database's floor. */
async function ratePin(ctx: ReadCtx, data: { contractId: string }): Promise<string> {
  const contract = await loadContractDetail(ctx, data.contractId);
  const floor = contract ? await loadRateFloor(ctx, data.contractId, await loadToday(ctx)) : null;
  return sha(
    contract && {
      status: contract.status,
      start: contract.startDate,
      end: contract.endDate,
      floor,
      versions: versionsPin(contract),
    },
  );
}

/**
 * The screen's own spec, with "the new rates start after today" checked again at Confirm in the
 * company's time zone (L2.13 review L1): a card made yesterday for today is refused, never saved
 * from a day that has started.
 */
const addRateVersionCardSpec: typeof addRateCardVersionSpec = {
  ...addRateCardVersionSpec,
  run: async (mctx) => {
    const refusal = upliftDateRefusal(mctx.data.effectiveFrom, await loadToday(mctx));
    if (refusal) throw new MutationError("invalid", `${refusal} Ask Lira again with a later day.`);
    return addRateCardVersionSpec.run(mctx);
  },
};

// ---------------------------------------------------------------------------------------------
// The cards
// ---------------------------------------------------------------------------------------------

export const BILLING_CARDS: Readonly<Record<string, CardConfig>> = {
  "jobs.record": {
    spec: recordJobCardSpec,
    title: "Log a finished job",
    applies: servicesOnly,
    toolInput: JOB_INPUT,
    toolDescription:
      "Logs one finished job on a client's live per job contract: the day, the job rate, how many and what it was. The card shows the amount from the rate card. Name the client (and the contract when it has two); a site only when the job was at one. Nothing is posted or sent.",
    fields: {
      contract: null,
      client: null,
      day: null,
      rate: null,
      quantity: null,
      description: null,
      site: null,
    },
    refuse: {
      contractId: CONTRACT_ID,
      siteId: "Name the site; Lira finds it.",
      rateKey: "Name the job rate; Lira finds it on the rate card.",
      workDate: "Say the day; Lira checks it.",
      workerId:
        "Lira logs the job without naming who did it. Add the person on the contract's Jobs tab.",
    },
    prepare: prepareRecordJob,
    context: (ctx, data: { contractId: string }) => contractContext(ctx, data.contractId),
    pin: jobPin,
    pinMessage: "That contract's rates or jobs changed since the card was made. Ask Lira again.",
    done: () => ({
      message:
        "Job logged. It is on the unbilled queue for the next draft invoice; nothing is posted or sent.",
      link: { href: "/app/unbilled", label: "Open unbilled work" },
    }),
    revalidate: [...CLIENTS_PAGES, { path: "/app/unbilled" }],
  },
  "contracts.activate": {
    spec: activateContractSpec,
    title: "Go live with a contract",
    toolInput: z.object({
      ...CONTRACT_INPUT,
      goLiveDate: z
        .string()
        .optional()
        .describe("YYYY-MM-DD; the later of the contract's start and today if not said."),
    }),
    fields: { contract: null, client: null, goLiveDate: null },
    refuse: {
      contractId: CONTRACT_ID,
      sendWelcome:
        "Lira never emails clients. Send the welcome email from the contract's Activate page.",
    },
    prepare: prepareActivate,
    context: (ctx, data: { contractId: string }) => contractContext(ctx, data.contractId),
    pin: activationPin,
    pinMessage:
      "That contract's checklist or posts changed since the card was made. Ask Lira again.",
    done: (result) => {
      const r = (result ?? {}) as Raw;
      return {
        message: `Contract live: ${String(r.posts ?? 0)} posts and ${String(r.requirements ?? 0)} roster requirements opened. No welcome email was sent; send it from the contract's page if you want one.`,
        link: CLIENTS_LINK,
      };
    },
    revalidate: [...CLIENTS_PAGES, { path: "/app/roster", type: "layout" }],
  },
  "posts.change_requirement": {
    spec: changeRequirementCardSpec,
    title: "Change a post's headcount",
    applies: siteStaffOnly,
    toolInput: z.object({ ...POST_INPUT, ...REQUIREMENT_INPUT }),
    fields: {
      contract: null,
      client: null,
      post: null,
      site: null,
      from: null,
      days: null,
      startTime: null,
      endTime: null,
      people: null,
      note: "Note",
    },
    refuse: { postId: POST_ID },
    prepare: prepareChangeRequirement,
    context: postContext,
    pin: postPin,
    pinMessage: "That post changed since the card was made. Ask Lira again.",
    done: () => ({
      message: "Headcount changed from that date. Rosters and billing follow the new requirement.",
      link: CLIENTS_LINK,
    }),
    revalidate: [...CLIENTS_PAGES, { path: "/app/roster", type: "layout" }],
  },
  "posts.add": {
    spec: addPostCardSpec,
    title: "Add a post to a live contract",
    applies: siteStaffOnly,
    toolInput: z.object({
      ...CONTRACT_INPUT,
      site: z.string().optional().describe("The client's site, by name."),
      post: z
        .string()
        .optional()
        .describe('The post\'s name, like "Gate C"; the role names it if empty.'),
      role: z.string().describe("The role, as on the rate card, like Guard."),
      band: z.string().optional().describe('The rate band, like Night, or "standard".'),
      unit: z
        .enum(["shift", "hour", "visit"])
        .optional()
        .describe("Billed per shift, hour or visit."),
      ...REQUIREMENT_INPUT,
      from: z.string().describe("The day the post opens, YYYY-MM-DD, tomorrow or later."),
    }),
    fields: {
      contract: null,
      client: null,
      site: null,
      post: null,
      role: "Role",
      band: "Band",
      unit: "Billed per",
      from: null,
      days: null,
      startTime: null,
      endTime: null,
      people: null,
      note: "Note",
    },
    refuse: {
      contractId: CONTRACT_ID,
      siteId: "Name the site; Lira finds it.",
      addSite: "Lira adds the site to the contract when it isn't on it; the card says so.",
    },
    prepare: prepareAddPost,
    context: (ctx, data: { contractId: string }) => contractContext(ctx, data.contractId),
    pin: addPostPin,
    pinMessage:
      "That contract's sites, posts or rates changed since the card was made. Ask Lira again.",
    done: () => ({
      message: "Post added from that date. Rosters and billing follow it.",
      link: CLIENTS_LINK,
    }),
    revalidate: [...CLIENTS_PAGES, { path: "/app/roster", type: "layout" }],
  },
  "posts.close": {
    spec: closePostCardSpec,
    title: "Close a post",
    applies: siteStaffOnly,
    toolInput: z.object({
      ...POST_INPUT,
      lastDay: z.string().describe("The post's last day staffed, YYYY-MM-DD."),
      reason: z
        .string()
        .describe("Why it closes, in the person's own words; kept on the change log."),
    }),
    fields: {
      contract: null,
      client: null,
      post: null,
      site: null,
      lastDay: null,
      reason: "Reason",
    },
    refuse: { postId: POST_ID },
    prepare: prepareClosePost,
    context: postContext,
    pin: postPin,
    pinMessage: "That post changed since the card was made. Ask Lira again.",
    done: () => ({
      message: "Post closed after its last day. Shifts after that day are no longer required.",
      link: CLIENTS_LINK,
    }),
    revalidate: [...CLIENTS_PAGES, { path: "/app/roster", type: "layout" }],
  },
  "rate_cards.add_version": {
    spec: addRateVersionCardSpec,
    title: "Change a contract's rates",
    toolInput: RATE_INPUT,
    toolDescription:
      "Moves every rate on a live contract's rate card by a percent (from -50% to +100%) from a day that hasn't started, as a new dated version; the current rates end the day before and are never edited. Overtime rates move too unless the person says not. Name the contract or its client.",
    fields: { contract: null, client: null, percent: null, from: null, overtime: null },
    refuse: {
      contractId: CONTRACT_ID,
      lines:
        "Lira works out every line from the percent. Change single rates on the Rate card tab.",
      effectiveFrom: 'Say the start day as "from".',
      note: "Lira writes the note itself.",
    },
    prepare: prepareUplift,
    context: async (
      ctx,
      data: {
        contractId: string;
        note: string | null;
        lines: Parameters<typeof overtimeBelowRate>[0];
      },
    ) => {
      const contract = await contractContext(ctx, data.contractId);
      // A warning, never a block (L2.13 review L4, Claude default under the owner's delegation).
      const warning = overtimeBelowRateWarning(overtimeBelowRate(data.lines));
      const said = [contract.note ?? "", data.note ? `Change: ${data.note}.` : "", warning ?? ""];
      return {
        rows: [
          ...contract.rows,
          { label: "Change", after: data.note ?? "" },
          ...(warning ? [{ label: "Check", after: warning }] : []),
        ],
        // The model hears the change too, so it can say it back ("+12% on every line ..."),
        // and the warning, so it can point to it.
        note: said.filter(Boolean).join(" ") || contract.note,
      };
    },
    pin: ratePin,
    pinMessage: "That contract's rate card changed since the card was made. Ask Lira again.",
    done: () => ({
      message:
        "New rates saved from that date. The current rates end the day before; nothing past was changed.",
      link: CLIENTS_LINK,
    }),
    revalidate: CLIENTS_PAGES,
  },
};
