import { formatDate } from "@/lib/dates";
import { QUERY_LIMITS, queryTextProblem, type QueryKind } from "@/lib/queries";

/**
 * Query drafts Lira prepares (slice L2.15; owner decision 45 and answer 3 of 3 Dec 2026). Pure
 * and browser-safe: the placeholders, the words a draft may never use, the parts it must have,
 * and filling it in. Only HR and the owner may ask for a draft (line managers ask HR); Lira never
 * raises the query: the person opens the New query form prefilled, edits it and sends it.
 *
 * The model writes neutral text with placeholders and never sees the employee's details or the
 * dates: the server fills the placeholders from the attendance record when the person opens the
 * form (`fillQueryDraft`). tests/unit/lira/query-draft.test.ts holds the cases.
 */

/**
 * The draft link's fragment name (slice L2.20, security review L3): `#query-draft=<draft>.<exp>.
 * <sig>` on the employee's page. A fragment is never sent to the server, so the wording is in no
 * request log; the page reads it in the browser and posts it to a Server Action.
 */
export const QUERY_DRAFT_FRAGMENT = "query-draft=";

/** The kinds Lira drafts: the ones the attendance record gives facts for. */
export const DRAFT_KINDS = [
  "lateness",
  "absence_without_leave",
] as const satisfies readonly QueryKind[];
export type DraftKind = (typeof DRAFT_KINDS)[number];

/** The only placeholders a draft may use; the server fills each. */
export const QUERY_PLACEHOLDERS = ["worker_first_name", "dates", "site", "reply_by"] as const;
export type QueryPlaceholder = (typeof QUERY_PLACEHOLDERS)[number];

/**
 * Words and phrases of accusation or outcome a draft may never use (decision 45: neutral text;
 * a person decides any outcome after the employee's reply). Whole words, any case; phrases with
 * any spacing.
 */
export const REFUSED_DRAFT_WORDS: readonly string[] = [
  // Accusation.
  "theft",
  "thief",
  "steal",
  "stealing",
  "stole",
  "stolen",
  "fraud",
  "fraudulent",
  "dishonest",
  "dishonesty",
  "liar",
  "lied",
  "lying",
  "cheat",
  "cheated",
  "cheating",
  "guilty",
  "guilt",
  "misconduct",
  "gross misconduct",
  "negligence",
  "negligent",
  "lazy",
  "incompetent",
  "useless",
  "criminal",
  "crime",
  "deliberately",
  "intentionally",
  "deliberate",
  "habitual",
  "unacceptable behaviour",
  "unacceptable behavior",
  // Outcome.
  "dismiss",
  "dismissed",
  "dismissal",
  "sack",
  "sacked",
  "sacking",
  "terminate",
  "terminated",
  "termination",
  "fired",
  "firing",
  "suspend",
  "suspended",
  "suspension",
  "demote",
  "demoted",
  "demotion",
  "punish",
  "punished",
  "punishment",
  "penalty",
  "penalties",
  "penalise",
  "penalised",
  "penalize",
  "penalized",
  "fined",
  "deduct",
  "deducted",
  "deduction",
  "final warning",
  "last warning",
  "disciplinary action",
  "lose your job",
  "loss of employment",
  "consequences",
  "police",
  "arrest",
  // Everyday phrases of outcome (L2.15 review M1).
  "may lead to",
  "will lead to",
  "without pay",
  "loss of pay",
  "salary",
];

/**
 * Word roots refused with any ending (L2.15 review M1): "dismissing", "terminates", "suspends",
 * "penalising", "sanctions" and the like. Each is a regular expression for one whole word, in
 * lower case. The list and REFUSED_DRAFT_WORDS are Claude's, to confirm with an adviser (the
 * employment lawyer; docs/LIRA.md "What L2.15 built").
 */
export const REFUSED_DRAFT_ROOTS: readonly string[] = [
  "dismiss\\p{L}*",
  "terminat\\p{L}*",
  "suspen[ds]\\p{L}*",
  "deduct\\p{L}*",
  "penal\\p{L}*",
  "punish\\p{L}*",
  "disciplin\\p{L}*",
  "warning\\p{L}*",
  "sanction\\p{L}*",
  "sack(?:ed|ing|s)?",
  "ste(?:al|als|aling|ole|olen)",
  "fraud\\p{L}*",
  "cheat\\p{L}*",
  "negligen\\p{L}*",
  "abscond\\p{L}*",
  "insubordinat\\p{L}*",
  "li(?:e|es|ed|ar|ars|ing)",
];

/** The first whole word in `text` that a root matches, or null. */
function rootMatch(text: string, root: string): string | null {
  const m = new RegExp(`(?:^|[^\\p{L}\\p{N}])(${root})(?=$|[^\\p{L}\\p{N}])`, "u").exec(text);
  return m?.[1] ?? null;
}

export type DraftProblem =
  | { kind: "placeholder"; name: string }
  | { kind: "word"; word: string }
  | { kind: "missing"; part: "facts" | "rule" | "explain" | "reply_by" }
  | { kind: "text"; message: string }
  | { kind: "name" };

const INVISIBLE = /[­​-‏‪-‮⁠-⁤﻿]/gu;

/** The text as the checks read it: NFKC, invisible characters out, spaces collapsed, lower case. */
function normal(text: string): string {
  return text.normalize("NFKC").replace(INVISIBLE, "").replace(/\s+/g, " ").toLowerCase();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function hasWord(text: string, word: string): boolean {
  const pattern = word.split(" ").map(escape).join("\\s+");
  return new RegExp(`(^|[^\\p{L}\\p{N}])${pattern}($|[^\\p{L}\\p{N}])`, "u").test(text);
}

/** Every `{name}` in the text, and any brace left over. */
function placeholdersIn(text: string): { names: string[]; stray: boolean } {
  const names = [...text.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1] ?? "");
  const stray = /[{}]/.test(text.replace(/\{[^{}]*\}/g, ""));
  return { names, stray };
}

const RULE =
  /(^|[^\p{L}])(expected|expectation|expects|required|requires|requirement|rule|rules|policy|policies|must|should|handbook|contract|standard)($|[^\p{L}])/u;
const EXPLAIN =
  /(^|[^\p{L}])(explain|explanation|explaining|reason|reasons|account for|tell us why|let us know why|why)($|[^\p{L}])/u;

/**
 * What is wrong with a draft (subject and text with placeholders), or [] when it may be offered.
 * `names` are the employee's own names: the draft must use {worker_first_name} instead, so the
 * model never writes them.
 */
export function checkQueryDraft(
  draft: { subject: string; body: string },
  names: readonly string[] = [],
): DraftProblem[] {
  const problems: DraftProblem[] = [];
  const both = `${draft.subject}\n${draft.body}`;
  for (const part of [draft.subject, draft.body]) {
    const { names: found, stray } = placeholdersIn(part);
    for (const name of found) {
      if (!(QUERY_PLACEHOLDERS as readonly string[]).includes(name)) {
        problems.push({ kind: "placeholder", name });
      }
    }
    if (stray) problems.push({ kind: "placeholder", name: "{" });
  }
  const text = normal(both);
  for (const word of REFUSED_DRAFT_WORDS) {
    if (hasWord(text, word)) problems.push({ kind: "word", word });
  }
  for (const root of REFUSED_DRAFT_ROOTS) {
    const word = rootMatch(text, root);
    if (word && !problems.some((p) => p.kind === "word" && p.word === word)) {
      problems.push({ kind: "word", word });
    }
  }
  const body = normal(draft.body);
  if (!body.includes("{dates}")) problems.push({ kind: "missing", part: "facts" });
  if (!RULE.test(body)) problems.push({ kind: "missing", part: "rule" });
  if (!EXPLAIN.test(body)) problems.push({ kind: "missing", part: "explain" });
  if (!body.includes("{reply_by}")) problems.push({ kind: "missing", part: "reply_by" });
  // Personal details never come from the model: no names, numbers, web or email addresses.
  if (/@/.test(both)) problems.push({ kind: "text", message: "Leave email addresses out." });
  for (const name of names) {
    const n = normal(name).trim();
    if (n.length >= 2 && hasWord(text, n)) {
      problems.push({ kind: "name" });
      break;
    }
  }
  const subjectProblem = queryTextProblem(draft.subject.trim(), QUERY_LIMITS.subject, false);
  if (subjectProblem && subjectProblem !== "length") {
    problems.push({ kind: "text", message: "The subject must be plain text without numbers." });
  }
  const bodyProblem = queryTextProblem(draft.body.trim(), QUERY_LIMITS.body, true);
  if (bodyProblem && bodyProblem !== "length") {
    problems.push({
      kind: "text",
      message: "The text must be plain, without long numbers or web addresses.",
    });
  }
  return problems;
}

const PART_TEXT: Record<"facts" | "rule" | "explain" | "reply_by", string> = {
  facts: "the facts ({dates})",
  rule: "the rule or what is expected",
  explain: "a request to explain",
  reply_by: "the reply-by date ({reply_by})",
};

/** The problems in one sentence, for the model to rewrite the draft. */
export function draftProblemText(problems: readonly DraftProblem[]): string {
  const words = [...new Set(problems.flatMap((p) => (p.kind === "word" ? [p.word] : [])))];
  const missing = problems.flatMap((p) => (p.kind === "missing" ? [PART_TEXT[p.part]] : []));
  const placeholders = [
    ...new Set(problems.flatMap((p) => (p.kind === "placeholder" ? [p.name] : []))),
  ];
  const parts: string[] = [];
  if (words.length > 0) {
    parts.push(
      `It uses words of accusation or outcome (${words.join(", ")}): keep to neutral facts and leave any outcome to the person.`,
    );
  }
  if (missing.length > 0) parts.push(`It needs ${missing.join(", ")}.`);
  if (placeholders.length > 0) {
    parts.push(
      `Use only the placeholders {worker_first_name}, {dates}, {site} and {reply_by}; not ${placeholders.join(", ")}.`,
    );
  }
  if (problems.some((p) => p.kind === "name")) {
    parts.push("Write {worker_first_name} instead of the employee's name.");
  }
  for (const p of problems) if (p.kind === "text") parts.push(p.message);
  return `That draft can't be offered. ${parts.join(" ")}`.trim();
}

export interface DraftFacts {
  firstName: string;
  /** The days (YYYY-MM-DD) the query is about, oldest first. */
  dates: readonly string[];
  /** The sites of those days, by name. */
  sites: readonly string[];
  replyBy: string;
}

/** At most this many dates are written out; more are summarised. */
export const MAX_DRAFT_DATES = 15;

function list(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** "3 Nov 2026, 5 Nov 2026 and 9 Nov 2026", or "18 days from 1 Nov 2026 to 30 Nov 2026". */
export function draftDates(dates: readonly string[]): string {
  const sorted = [...new Set(dates)].sort();
  if (sorted.length > MAX_DRAFT_DATES) {
    return `${sorted.length} days from ${formatDate(sorted[0]!)} to ${formatDate(sorted.at(-1)!)}`;
  }
  return list(sorted.map((d) => formatDate(d)));
}

/** "Apapa Warehouse 3", "Gate A and Gate B", or "Gate A, Gate B and 2 other sites". */
export function draftSites(sites: readonly string[]): string {
  const unique = [...new Set(sites.filter((s) => s.trim() !== ""))].sort();
  if (unique.length === 0) return "your site";
  if (unique.length > 3)
    return `${unique.slice(0, 2).join(", ")} and ${unique.length - 2} other sites`;
  return list(unique);
}

/**
 * The draft with its placeholders filled, on the server only, from the attendance record read
 * as the person. Placeholders that aren't on the list are left as they are (checkQueryDraft
 * refuses them first).
 */
export function fillQueryDraft(text: string, facts: DraftFacts): string {
  const values: Record<QueryPlaceholder, string> = {
    worker_first_name: facts.firstName,
    dates: draftDates(facts.dates),
    site: draftSites(facts.sites),
    reply_by: formatDate(facts.replyBy),
  };
  return text.replace(/\{([a-z_]+)\}/g, (whole, name: string) =>
    (QUERY_PLACEHOLDERS as readonly string[]).includes(name)
      ? values[name as QueryPlaceholder]
      : whole,
  );
}
