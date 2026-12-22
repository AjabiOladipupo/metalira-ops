import { hiddenInSimple, type AppMode } from "@/lib/app-mode";

import { HELP_GROUPS, HELP_ROLE_LABELS, isHelpRole, type HelpIndustry } from "./pages";
import type { HelpPage } from "./types";

/**
 * Finds the help pages that answer a plain question (slice 11.9, Lira's `help.search`). A small
 * deterministic scorer over each page's title, headings, summary and text: no embeddings, no
 * model and no network, so the same question always gives the same pages in the same order. Pure:
 * the caller passes the pages, the person's packs and the company's industry.
 *
 * Words are folded (case, accents), common question words dropped, endings trimmed ("invites",
 * "inviting" to "invit"), and a few everyday words mapped onto the words the pages use ("rota" to
 * "roster", "salary" to "payroll"). A word in the title counts most, then a heading, then the
 * summary, then the text (capped, so a long page doesn't win by length).
 */

export const HELP_SEARCH_LIMIT = 5;

/** Weights: where a question word was found. */
const W_TITLE = 6;
const W_HEADING = 3;
const W_SUMMARY = 2;
const W_BODY = 0.5;
/** A page's text counts a word at most this many times. */
const BODY_CAP = 3;
/** A page scoring under this share of the best page's score is left out. */
const MIN_SHARE_OF_BEST = 0.3;
/** The whole question (minus question words) written in the title. */
const W_PHRASE = 4;

const STOP = new Set([
  "a",
  "about",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "be",
  "but",
  "can",
  "could",
  "do",
  "does",
  "first",
  "for",
  "from",
  "get",
  "have",
  "help",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "just",
  "me",
  "my",
  "need",
  "new",
  "no",
  "not",
  "nothing",
  "of",
  "on",
  "or",
  "our",
  "please",
  "set",
  "should",
  "so",
  "some",
  "start",
  "that",
  "the",
  "then",
  "there",
  "to",
  "up",
  "us",
  "use",
  "using",
  "want",
  "we",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "with",
  "would",
  "yet",
  "you",
  "your",
]);

/** Everyday words and the word the pages use for the same thing (stemmed on both sides). */
const SYNONYMS: Record<string, string> = {
  rota: "roster",
  rotas: "roster",
  rosters: "roster",
  schedule: "roster",
  rostering: "roster",
  // Slice 13.3: the words the app used before still find the page.
  punch: "clock",
  punches: "clock",
  unbilled: "invoice",
  collection: "money",
  collections: "money",
  staff: "people",
  employee: "people",
  employees: "people",
  person: "people",
  salary: "payroll",
  salaries: "payroll",
  wage: "payroll",
  wages: "payroll",
  paye: "payroll",
  bill: "invoice",
  billing: "invoice",
  bills: "invoice",
  customer: "client",
  customers: "client",
  clockin: "clock",
  attendance: "clock",
  holiday: "leave",
  holidays: "leave",
  vacation: "leave",
  login: "sign",
  password: "sign",
  geofence: "site",
  location: "site",
  office: "site",
};

/** Case- and accent-insensitive lower case. */
function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** A word with its ending trimmed, so "invites" and "inviting" meet "invite". */
export function stemWord(word: string): string {
  let w = word;
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

function words(text: string): string[] {
  return fold(text)
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean);
}

/** The question's words that carry meaning, mapped and stemmed, without repeats. */
export function questionTerms(question: string): string[] {
  const out: string[] = [];
  for (const raw of words(question.slice(0, 300))) {
    if (STOP.has(raw) || raw.length < 2) continue;
    const mapped = SYNONYMS[raw] ?? raw;
    const term = stemWord(mapped);
    if (term.length >= 2 && !out.includes(term)) out.push(term);
  }
  return out;
}

/** The stemmed words of a text, as a set. */
function stems(text: string): Set<string> {
  return new Set(words(text).map((w) => stemWord(SYNONYMS[w] ?? w)));
}

/** The page's `## ` headings: the nearest thing the pages have to tags. */
function headingsOf(body: string): string {
  return body
    .split("\n")
    .filter((line) => /^#{2,3}\s/.test(line))
    .map((line) => line.replace(/^#+\s*/, ""))
    .join(" ");
}

export interface HelpSearchHit {
  page: HelpPage;
  score: number;
  /** The page is mainly for the person's role and the company's industry. */
  forYou: boolean;
}

export interface HelpSearchOptions {
  /** The person's packs (roles). */
  packs: ReadonlySet<string> | readonly string[];
  /** The company's industry for the pages that are for one only; null when not known. */
  industry: HelpIndustry | null;
  /** Simple mode leaves a page out when every screen it explains is one Simple hides. */
  mode?: AppMode;
  limit?: number;
}

export interface HelpSearchResult {
  hits: HelpSearchHit[];
  /** `for_you`: pages for the person's role. `other_roles`: a page mainly for other roles matched much better, so the best pages come back marked. */
  kind: "for_you" | "other_roles" | "none";
}

/**
 * The score of one page for the question's terms. A page counts only when a word is in its title,
 * a heading or its summary (a word met only in passing in the text never makes a match); the text
 * then adds a little to rank pages that matched.
 */
export function scorePage(page: HelpPage, terms: readonly string[], phrase: string): number {
  if (terms.length === 0) return 0;
  const title = stems(page.title);
  const headings = stems(headingsOf(page.body));
  const summary = stems(page.summary);
  const bodyWords = words(page.body).map((w) => stemWord(SYNONYMS[w] ?? w));
  let primary = 0;
  let body = 0;
  for (const term of terms) {
    if (title.has(term)) primary += W_TITLE;
    else if (headings.has(term)) primary += W_HEADING;
    else if (summary.has(term)) primary += W_SUMMARY;
    body += Math.min(BODY_CAP, bodyWords.filter((w) => w === term).length) * W_BODY;
  }
  if (phrase.length >= 4 && fold(page.title).includes(phrase)) primary += W_PHRASE;
  return primary > 0 ? primary + body : 0;
}

function isForYou(page: HelpPage, packs: ReadonlySet<string>, industry: HelpIndustry | null) {
  const roleOk = page.roles.some((r) => packs.has(r));
  const industryOk =
    industry === null || page.industries.includes("all") || page.industries.includes(industry);
  return roleOk && industryOk;
}

/** Simple mode: a page about screens Simple leaves out isn't offered. */
function shownInMode(page: HelpPage, mode: AppMode): boolean {
  if (mode === "full" || page.screens.length === 0) return true;
  return !page.screens.every((screen) => hiddenInSimple(screen));
}

const GROUP_INDEX: ReadonlyMap<string, number> = new Map(HELP_GROUPS.map((g, i) => [g, i]));

/**
 * The best pages (at most `limit`, default 5) for `question`, manager pages only. Pages for the
 * person's role and industry come first and are all that is returned when any match; when only
 * pages mainly for other roles match, those are returned marked `forYou: false` so Lira can say
 * who they are for. The order is by score, then the index's own order, then the slug.
 */
export function searchHelpPages(
  pages: readonly HelpPage[],
  question: string,
  options: HelpSearchOptions,
): HelpSearchResult {
  const terms = questionTerms(question);
  const phrase =
    terms.length > 0
      ? fold(
          words(question)
            .filter((w) => !STOP.has(w))
            .join(" "),
        )
      : "";
  const packs = options.packs instanceof Set ? options.packs : new Set(options.packs);
  const limit = Math.max(1, options.limit ?? HELP_SEARCH_LIMIT);
  const mode = options.mode ?? "full";

  const scored: HelpSearchHit[] = pages
    .filter((p) => p.audience === "manager" && shownInMode(p, mode))
    .map((page) => ({
      page,
      score: scorePage(page, terms, phrase),
      forYou: isForYou(page, packs, options.industry),
    }))
    .filter((h) => h.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        (GROUP_INDEX.get(a.page.group) ?? 99) - (GROUP_INDEX.get(b.page.group) ?? 99) ||
        a.page.order - b.page.order ||
        a.page.slug.localeCompare(b.page.slug),
    );

  // Pages for the person's role and industry are all that is returned while they match about as
  // well as the best page; when a page mainly for other roles matches much better, the best pages
  // come back marked `forYou: false` so Lira can say who they are for.
  const best = scored[0]?.score ?? 0;
  // A page that matched far worse than the best is noise.
  scored.splice(0, scored.length, ...scored.filter((h) => h.score >= best * MIN_SHARE_OF_BEST));
  const mine = scored.filter((h) => h.forYou);
  if (mine.length > 0 && mine[0]!.score * 2 >= best) {
    return { hits: mine.slice(0, limit), kind: "for_you" };
  }
  if (scored.length > 0) return { hits: scored.slice(0, limit), kind: "other_roles" };
  return { hits: [], kind: "none" };
}

/** "Owners, HR and Finance": who a page is mainly for, in the help index's own words. */
export function helpRolesText(page: Pick<HelpPage, "roles">): string {
  const labels = page.roles
    .filter(isHelpRole)
    .filter((r) => r !== "worker" && r !== "supervisor")
    .map((r) => HELP_ROLE_LABELS[r]);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}
