/**
 * Plain refusals (slice 11.0, docs/PHASE_11.md): every refusal code the database raises
 * (MLxxx, the SQLSTATE of a `raise exception ... using errcode`) says three things in plain words:
 * why it was refused, who can do it (when anyone can) and what to do next.
 *
 * This is the one map. The per-area maps (team, owners, admin portal, sites, rotations and the
 * rest) read from it. `mutate()` uses it instead of "The change was not saved." when the code is
 * known; a code that isn't here keeps the generic sentence. A unit test reads every code raised in
 * `supabase/migrations` and fails when one has no entry, so a new refusal can't ship without words.
 *
 * Wording rules (docs/DESIGN_SYSTEM.md voice): sentence case, plain words, no emoji, no name or
 * number of a record, and nothing that says whether a record the person can't see exists. Where a
 * code is deliberately generic in the database (a link that can't be used, "no company with that
 * link"), the words stay generic too.
 */

import { AR_BV } from "./refusal-text/ar-bv";
import { CC_DX } from "./refusal-text/cc-dx";
import { FK_KP } from "./refusal-text/fk-kp";
import { LB_OW } from "./refusal-text/lb-ow";
import { PA_PX } from "./refusal-text/pa-px";
import { QY_SX } from "./refusal-text/qy-sx";
import { TA_YA } from "./refusal-text/ta-ya";
import type { RefusalEntries, RefusalEntry } from "./refusal-text/types";

export type { RefusalEntry } from "./refusal-text/types";

/** The parts of one refusal. `who` is empty when no one in particular can do it. */
export interface PlainRefusal {
  readonly why: string;
  readonly who: string;
  readonly next: string;
}

/** The sentence a screen shows when a refusal has no entry. */
export const GENERIC_REFUSAL = "The change was not saved.";

const CODE_PATTERN = /^ML[A-Z0-9]{3}$/;

function merge(...parts: RefusalEntries[]): Readonly<Record<string, RefusalEntry>> {
  const out: Record<string, RefusalEntry> = {};
  for (const part of parts) {
    for (const [code, entry] of Object.entries(part)) {
      if (code in out) throw new Error(`Refusal ${code} is written twice.`);
      out[code] = entry;
    }
  }
  return out;
}

/** Every known refusal code with its three parts: why, who can do it, what to do next. */
export const REFUSALS: Readonly<Record<string, RefusalEntry>> = merge(
  AR_BV,
  CC_DX,
  FK_KP,
  LB_OW,
  PA_PX,
  QY_SX,
  TA_YA,
);

/**
 * Codes raised for a reason that never reaches a person's screen as a refusal of their own
 * action (they guard rows that only the database writes, or are shown by their own screen).
 * Kept explicit: the unit test allows no entry for these and for nothing else.
 */
export const REFUSALS_NEVER_SHOWN: Readonly<Record<string, string>> = {};

/**
 * Refusals that are about who may act, not about the state of a record: a role or area the person
 * doesn't have, a hold or a confirmation they still need, or the two-person rule (their own
 * request, run or record). `mutate()` throws these as `forbidden` (so a route that answers 403 on
 * `forbidden` keeps doing so) and every other known refusal as `invalid`; the words are the same.
 * A permission code missing here only changes the status a caller sees, never the refusal.
 */
export const PERMISSION_REFUSALS: ReadonlySet<string> = new Set([
  "MLAR1",
  "MLAR8",
  "MLAR9",
  "MLBF8",
  "MLBFA",
  "MLBGB",
  "MLWR1",
  "MLBK1",
  "MLBK2",
  "MLBV4",
  "MLBH1",
  "MLBVA",
  "MLCFA",
  "MLCH1",
  "MLCHB",
  "MLCL1",
  "MLCR6",
  "MLCR8",
  "MLCU4",
  "MLDS1",
  "MLDX3",
  "MLEM1",
  "MLEQ6",
  "MLEX8",
  "MLEX7",
  "MLEX0",
  "MLBY0",
  "MLBY4",
  "MLXA0",
  "MLXA2",
  "MLSN0",
  "MLSN5",
  "MLEQ7",
  "MLFK1",
  "MLPI0",
  "MLPG0",
  "MLPG4",
  "MLPV0",
  "MLPV4",
  "MLFZ2",
  "MLGP3",
  "MLJL6",
  "MLJL8",
  "MLJS4",
  "MLLG1",
  "MLLQ6",
  "MLMC1",
  "MLMC6",
  "MLMCC",
  "MLMCE",
  "MLMO5",
  "MLMS9",
  "MLMSA",
  "MLMSB",
  "MLMSI",
  "MLOF0",
  "MLOF6",
  "MLOR0",
  "MLOR5",
  "MLOR7",
  "MLOS2",
  "MLOW1",
  "MLOW2",
  "MLSD7",
  "MLLTA",
  "MLPA1",
  "MLPA4",
  "MLPAA",
  "MLPAC",
  "MLPB7",
  "MLPN3",
  "MLPOW",
  "MLCHU",
  "MLPRE",
  "MLTG0",
  "MLTG5",
  "MLTG6",
  "MLTG7",
  "MLQY2",
  "MLQY4",
  "MLRV4",
  "MLSC4",
  "MLSC5",
  "MLSCA",
  "MLSI1",
  "MLSI2",
  "MLSK4",
  "MLSOA",
  "MLSQ1",
  "MLSQA",
  "MLSX8",
  "MLTA1",
  "MLTM6",
  "MLTM7",
  "MLTS1",
  "MLWD1",
  "MLWD7",
  "MLWDA",
  "MLWDB",
  "MLWLA",
  "MLYA7",
]);

/**
 * Codes the database raises for more than one meaning (a trigger guard, a function and a later
 * feature reusing the same code). Their words are deliberately neutral: they name every cause
 * and never give a time, a person or a next step that fits only one of them. Where a screen
 * knows which cause it hit, its spec keeps its own, more exact sentence. The value says which
 * causes the words cover. A unit test keeps this list honest (each is raised in more than one
 * place) and keeps every other code that differs between places on a reviewed baseline.
 */
export const OVERLOADED_REFUSALS: Readonly<Record<string, string>> = {
  MLBI1:
    "a bill with no approved purchase request where one is needed, or one that isn't approved (slice 6.3a)",
  MLBI2: "something entered for a supplier or bill that can't be used (slice 6.3a)",
  MLBI4: "changing or removing a bill or its file, or a bill that has moved on (slice 6.3a)",
  MLBI5: "an invoice file of the wrong type, not arrived or already used (slice 6.3a)",
  MLBIA:
    "a supplier, account, purchase request or tax rate that no longer fits a bill, at approval or in a file (slice 6.3b)",
  MLBIB:
    "a bill or bank file not ready for that step, or an amount that can't be paid (slice 6.3b)",
  MLRW1: "a review, a form, a round or a saved group not found (slice 5.1b)",
  MLRW4: "doing the company's part of one's own review, or writing the person's part (slice 5.1b)",
  MLRW2: "something entered in a review or its form that can't be used (slice 5.1b)",
  MLRW3: "a step on a review that doesn't follow, or changing a signed one (slice 5.1b)",
  MLRW5: "too many review forms, rounds, people or notes (slice 5.1b)",
  MLGL2: "a goal's details, progress or step that can't be used (slice 5.1a)",
  MLGL3: "a step on a goal that doesn't follow, or changing its history (slice 5.1a)",
  MLGL5: "too many open goals, proposals, updates or people in one go (slice 5.1a)",
  MLTN1: "a course, a person's course or a certificate type not found or not in use (slice 5.2)",
  MLTN2: "a course's or an assignment's details that can't be used (slice 5.2)",
  MLTN3: "a step on a person's course that doesn't follow, or deleting one (slice 5.2)",
  MLTN5: "too many courses in use or people in one go (slice 5.2)",
  MLQS1: "a survey's questions, choices, audience or saved group not usable (slice 5.5)",
  MLQS2: "a survey not found, closed, or not asked of the person (slice 5.5)",
  MLQS3: "a survey not a draft or not open for that step (slice 5.5)",
  MLNH1: "a headcount place, month, number or job title that can't be used (slice 5.3a)",
  MLHG1: "an opening or application not found or not open for that (slice 5.4a)",
  MLHG2: "an application's details or CV that can't be used (slice 5.4a)",
  MLHG3: "a hiring step that doesn't follow, or changing what is kept (slice 5.4a)",
  MLHG5: "too many openings, applicants, notes or CVs (slice 5.4a)",
  MLXA6:
    "approval settings edited in place, or a request's own approval steps changed (slice 4.2a)",
  MLPY4: "a contractor account, payment or bank file that was already decided or used (slice 3.10)",
  MLID2: "cards off, told to a person asking for their own card or to a maker (slice ID.1)",
  MLID5:
    "one's own card notice recorded as a maker, and one's own picture confirmed or taken (slice ID.1)",
  MLNR2:
    "a contract that can't start without rates, and a way of paying that wasn't chosen (slice 13.7)",
  MLNR3:
    "agreeing, taking back or writing off on a contract that isn't waiting for rates (slice 13.7)",
  MLNR9: "write-off days outside the contract, marked already, or not on its posts (slice 13.7)",
  MLGP1: "a saved group's name, job titles, places or departments that can't be used (slice 4.3a)",
  MLPV1: "a raise, a set of people or a decision that can't be used (slice 5.3b)",
  MLPV5: "a start date a pay review can't use, when proposed or approved (slice 5.3b)",
  MLPV6: "pay changed, or somebody chosen who can't be raised (slice 5.3b)",
  MLPV9: "a review already decided, and a row that is kept as written (slice 5.3b)",
  MLPG2: "a bad grade name, step number, amount or allowance list (slice 3.7)",
  MLPG3: "a grade name, a step or a waiting proposal that is already there (slice 3.7)",
  MLPG5: "a date for new amounts or for a person's pay that can't be used (slice 3.7)",
  MLPG7: "a proposal already decided, and a table row that is kept as written (slice 3.7)",
  MLNP2: "a pay cycle that can't be chosen, or a reason that can't be read (slice 12.4)",
  MLSH2: "a shift request that is closed or gone, and one that is never deleted (slice 3.1)",
  MLSH3: "too late to offer, ask, accept or approve (slice 3.1)",
  MLSH4: "why a person can't take a shift or a swap can't be made (slice 3.1)",
  MLSH6: "a shift already offered, posted or asked for (slice 3.1)",
  MLCG1: "a cost split, or a grant's name, that can't be used (slice 3.11)",
  MLCG2: "a person, grant, project or site that isn't there (slice 3.11)",
  MLSH7: "not a published shift of yours, or a week not published (slice 3.1)",
  MLNP3:
    "a run in review or approved, for who is paid here or for pay settled outside (slice 12.4)",
  MLJF2: "an offer that is gone, answered, closed or not to be joined (slice 2.2b)",
  MLJF3: "what was typed for an offer, its wording, a reason or a tick (slice 2.2b)",
  MLJF4: "a detail an offer needs, or one a PDF can't show (slice 2.2b)",
  MLJF7: "an address that belongs to somebody here, or has an offer waiting (slice 2.2b)",
  MLJF9: "the limits on offers, links, copies and openings (slice 2.2b)",
  MLJF1: "an offer is never edited, and its letter says the same (slice 2.2b)",
  MLJL1: "a list, its tasks and what happened to them, none of them edited or deleted (slice 2.3)",
  MLJL2: "a list or a task that is gone, closed or not this person's (slice 2.3)",
  MLJL3: "a list, a task on it, a date, a note or a reason that can't be used (slice 2.3)",
  MLJL4: "a list or a task changed since it was looked at, or a second list of a kind (slice 2.3)",
  MLJL5: "the limits on lists and tasks (slice 2.3)",
  MLLT1:
    "a letter, its text, its answer and its wording, none of them edited or deleted (slice 2.2a)",
  MLLT2: "a letter or wording that is gone, answered, closed or not this person's (slice 2.2a)",
  MLLT3: "wording, a date, people or a scan that can't be used (slice 2.2a)",
  MLLT4: "a detail missing from a person's record or the company's (slice 2.2a)",
  MLLT5: "wording not looked at, or changed since (slice 2.2a)",
  MLLT6: "a PDF not shown yet or not stored (slice 2.2a)",
  MLLT7: "the name, the tick, the reason or the PIN or password (slice 2.2a)",
  MLLT8: "the type and the copies the app keeps signed letters under (slice 2.2a)",
  MLLTA: "one's own letter, and one the sender would answer themselves (slice 2.2a)",
  MLLT9: "the limits on people, letters and openings (slice 2.2a)",
  MLEQ1:
    "a line, an answer, an item, a kind and a value, none of them edited or deleted (slice 2.4)",
  MLEQ2: "an item, a person, a place, a kind or a paper that can't be used here (slice 2.4)",
  MLEQ3:
    "a step that doesn't follow from where the item is, or an answer given already (slice 2.4)",
  MLEQ4: "an item, or the register behind a checked file, that changed meanwhile (slice 2.4)",
  MLEQ8: "the limits on things a person holds, items, kinds and rows of a file (slice 2.4)",
  MLEQ9: "a tag or a name that is taken (slice 2.4)",
  MLBY3: "something entered, a date or a quote that can't be used (slice 6.2)",
  MLBY5: "a request that changed, was decided or isn't at your step (slice 6.2)",
  MLBY6: "no first approver yet, or a person who can't be chosen (slice 6.2)",
  MLBY7: "a daily limit on requests or on quotes (slice 6.2)",
  MLEX5: "an amount, a date or a receipt photo that can't be used (slice 3.2)",
  MLEX6: "a claim that isn't where the step or the change needs it to be (slice 3.2)",
  MLEXA: "a site, client, project or billing tick the cost can't take (slice 3.2)",
  MLSD1:
    "a paper, its file, a request for one and a type, none of them edited or deleted (slice 2.1)",
  MLSD2: "a paper or a request that is gone, moved on, or not the person's to open (slice 2.1)",
  MLSD3: "a type, a person or a department that can't be used (slice 2.1)",
  MLSD4: "a file that didn't arrive, doesn't match, or was used already (slice 2.1)",
  MLSD6: "the limits on papers, files, types and openings (slice 2.1)",
  MLSD7: "one's own record, and an upload the checker sent (slice 2.1)",
  MLAR1:
    "a hidden area (role), a part the company switched off, and a module Metalira support switched off",
  MLAR2: "supplementary bank files, and a run no one else can approve while Payroll is hidden",
  MLCL1: "closing the company's account, and a client's tax settings",
  MLHE5:
    "an entry made by hand, or its receipt or cash check, that isn't open for that any more (slice 13.8)",
  MLMA1:
    "a statement credit that isn't waiting, matched or linked to an entry (slices 6.5 and 13.8)",
  MLIN5: "billing settings and the accountant's confirmation kept once, and incident daily limits",
  MLTWE: "two-step sign-in's rule and its resets, both kept as they were written (slice 2.6a)",
  MLOF1: "a field, or an answer in one, both kept as they were written (slice 2.5)",
  MLOB1: "company bank account requests, and leaver presets and offboarding records",
  MLOB3: "company bank account holds and email, and the redundancy points",
  MLOB4: "company bank account requests, and notice details when ending employment",
  MLOB5: "company bank account requests, and ending one's own employment",
  MLOR1: "a rota setting or a usual-days correction, both kept as they were written (slice 12.7)",
  MLOR2:
    "a place, a pay cycle or switched-off shifts that can't be used for the rota setting (slice 12.7)",
  MLOS2: "the several reasons a company bank account change can't be confirmed alone",
  MLPRD: "every state a payroll run can be in",
  MLPRF:
    "what a payroll run was worked out from changed before the approval, who is paid outside Metalira included",
  MLPU6: "clock-in, checkpoint scans and crew clock-in notices",
  MLSU9: "issuing and paying subscription invoices",
  MLTA5: "reopening, disputing, adding to and leave in a posted pay period",
  MLTM2: "an address that can't be invited as a manager or an owner",
};

function sentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** True for the shape of one of our refusal codes: ML and three letters or digits. */
export function isRefusalCode(code: unknown): code is string {
  return typeof code === "string" && CODE_PATTERN.test(code);
}

/** The three parts for a code, or null when the code isn't known. */
export function plainRefusal(code: string | null | undefined): PlainRefusal | null {
  if (!code) return null;
  const entry = REFUSALS[code];
  if (!entry) return null;
  const [why, who, next] = entry;
  return { why: sentence(why), who: sentence(who), next: sentence(next) };
}

/** The refusal as one message: why, then who can do it, then what to do next. Null when unknown. */
export function refusalText(code: string | null | undefined): string | null {
  const parts = plainRefusal(code);
  if (!parts) return null;
  return [parts.why, parts.who, parts.next].filter(Boolean).join(" ");
}

/** The message for a code, or `fallback` (the generic sentence by default) when unknown. */
export function refusalMessage(
  code: string | null | undefined,
  fallback: string = GENERIC_REFUSAL,
): string {
  return refusalText(code) ?? fallback;
}

/**
 * The refusal code on an error, found on the error or anywhere down its `cause` chain (a spec
 * may wrap the database's error). Null when there isn't one of ours.
 */
export function refusalCodeOf(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === "object"; depth += 1) {
    const { code } = current as { code?: unknown };
    if (isRefusalCode(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * A per-area map's words, read from the central map: `codes` names the refusals the area handles
 * and `overrides` keeps a sentence that is more exact than the shared one for a code several
 * areas raise (MLPT patrol rounds and project tasks, for example). A code that is neither known
 * nor overridden is a mistake in the area's list, so it throws when the module loads.
 */
export function refusalTexts(
  codes: readonly string[],
  overrides: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const code of codes) {
    const text = overrides[code] ?? refusalText(code);
    if (!text) throw new Error(`Refusal ${code} has no plain words in src/lib/refusals.ts.`);
    out[code] = text;
  }
  return out;
}

/** The same for maps that also name the form field a refusal belongs under. */
export function fieldedRefusals(
  fields: Readonly<Record<string, string | null>>,
  overrides: Readonly<Record<string, string>> = {},
): Record<string, { message: string; field?: string }> {
  const out: Record<string, { message: string; field?: string }> = {};
  for (const [code, field] of Object.entries(fields)) {
    const message = overrides[code] ?? refusalText(code);
    if (!message) throw new Error(`Refusal ${code} has no plain words in src/lib/refusals.ts.`);
    out[code] = field ? { message, field } : { message };
  }
  return out;
}
