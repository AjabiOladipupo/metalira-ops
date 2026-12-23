/**
 * Slice 12.5: your own words (docs/PHASE_12.md "12.5"). A company picks what it calls its premises
 * and its people in Settings > App and features > Words, from fixed lists (never free text: the words reach
 * every screen and Lira's instructions). Null keeps each screen's own words.
 *
 * Screens write the sentence they show today, with the words that may change in braces, and pass it
 * through `say` (src/server/identity/company-words.ts on the server, `useSay` in a client component):
 *
 *   say("Add your first {branch}")        "Add your first outlet"
 *   say`${name} is {an office}`           "Ikeja is a plant"
 *   say("{Workers} clock in here")        "Employees clock in here"
 *   say("{an employee|adj} record")       "a staff record" (the word describes the next one)
 *
 * With no word chosen the braces come off and nothing else changes, so today's screens stay exactly
 * as they are. Only the sentence's own text is read, never a value put into it.
 *
 * Which words change:
 * - office, branch: always the company's own premises, so they follow the premises word.
 * - site: the general word for a place of work. A company that works for clients keeps it (its sites
 *   are the clients' premises). A company with Clients and billing off has no client sites, so
 *   there it follows the premises word too.
 * - worker, employee, staff: follow the people word.
 * "Worker app", "staff ID" and "Head office" are names, and stay (KEPT_PHRASES).
 *
 * To add another word (slice 13.3), add its forms to FORMS; the covered-screen test
 * (tests/unit/words/covered-screens.test.ts) reads FORMS and KEPT_PHRASES.
 */

export const PLACE_WORDS = ["office", "branch", "outlet", "plant", "facility"] as const;
export type PlaceWord = (typeof PLACE_WORDS)[number];

export const PEOPLE_WORDS = ["employees", "staff", "workers"] as const;
export type PeopleWord = (typeof PEOPLE_WORDS)[number];

export interface CompanyWords {
  /** What the company calls its own premises; null keeps the app's words. */
  place: PlaceWord | null;
  /** What it calls its people; null keeps the app's words. */
  people: PeopleWord | null;
  /** Whether it has client sites (Clients and billing is on): "site" then stays. */
  clientSites: boolean;
}

/** The app's own words: every company that hasn't chosen, and every page with no company. */
export const DEFAULT_WORDS: CompanyWords = { place: null, people: null, clientSites: true };

export function isPlaceWord(value: unknown): value is PlaceWord {
  return typeof value === "string" && (PLACE_WORDS as readonly string[]).includes(value);
}

export function isPeopleWord(value: unknown): value is PeopleWord {
  return typeof value === "string" && (PEOPLE_WORDS as readonly string[]).includes(value);
}

type Form = "one" | "many" | "adj";
type Forms = Readonly<Record<Form, string>>;

const PLACE_FORMS: Readonly<Record<PlaceWord, Forms>> = {
  office: { one: "office", many: "offices", adj: "office" },
  branch: { one: "branch", many: "branches", adj: "branch" },
  outlet: { one: "outlet", many: "outlets", adj: "outlet" },
  plant: { one: "plant", many: "plants", adj: "plant" },
  facility: { one: "facility", many: "facilities", adj: "facility" },
};

const PEOPLE_FORMS: Readonly<Record<PeopleWord, Forms>> = {
  employees: { one: "employee", many: "employees", adj: "employee" },
  staff: { one: "staff member", many: "staff", adj: "staff" },
  workers: { one: "worker", many: "workers", adj: "worker" },
};

/** The words a screen may write in braces: what each stands for, and its form. */
export const FORMS: Readonly<
  Record<string, { kind: "own" | "site" | "either" | "people"; form: "one" | "many" }>
> = {
  office: { kind: "own", form: "one" },
  offices: { kind: "own", form: "many" },
  branch: { kind: "own", form: "one" },
  branches: { kind: "own", form: "many" },
  "branch office": { kind: "own", form: "one" },
  "branches and offices": { kind: "own", form: "many" },
  // A client's site or the company's own place: one word where there are no client sites.
  "site or office": { kind: "either", form: "one" },
  site: { kind: "site", form: "one" },
  sites: { kind: "site", form: "many" },
  worker: { kind: "people", form: "one" },
  workers: { kind: "people", form: "many" },
  employee: { kind: "people", form: "one" },
  employees: { kind: "people", form: "many" },
  staff: { kind: "people", form: "many" },
  "staff member": { kind: "people", form: "one" },
  "staff members": { kind: "people", form: "many" },
};

/** Names and set phrases that keep their words, whatever the company chose. */
export const KEPT_PHRASES: readonly string[] = [
  "worker app",
  "worker-app",
  "worker privacy notice",
  "staff ID",
  "staff IDs",
  "head office",
  "on site",
  "client site",
  "client sites",
  "client's site",
  "client's sites",
  "clients' sites",
];

const TOKEN = /\{(?:(an?) )?([a-z][a-z ]*?)(\|adj)?\}/gi;

const isUpper = (s: string) => s !== s.toLowerCase();
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function replacement(words: CompanyWords, word: string, adj: boolean): string | null {
  const form = FORMS[word.toLowerCase()];
  if (!form) return null;
  const as: Form = adj ? "adj" : form.form;
  if (form.kind === "people") return words.people ? PEOPLE_FORMS[words.people][as] : null;
  if (form.kind === "site" && words.clientSites) return null;
  if (!words.place) return null;
  const own = PLACE_FORMS[words.place][as];
  return form.kind === "either" && words.clientSites ? `site or ${own}` : own;
}

function fill(words: CompanyWords, text: string): string {
  return text.replace(
    TOKEN,
    (_, article: string | undefined, word: string, adj: string | undefined) => {
      const own = replacement(words, word, adj !== undefined);
      if (own === null) return article ? `${article} ${word}` : word;
      const cased = isUpper(word.charAt(0)) ? capital(own) : own;
      if (!article) return cased;
      const an = /^[aeiou]/i.test(own) ? "an" : "a";
      return `${isUpper(article) ? capital(an) : an} ${cased}`;
    },
  );
}

/** Puts the company's words into a sentence. Called on a string, or as a template tag. */
export type Say = {
  (text: string): string;
  (text: TemplateStringsArray, ...values: readonly (string | number)[]): string;
};

/** `say` for a company's words. */
export function sayWith(words: CompanyWords): Say {
  return (text: string | TemplateStringsArray, ...values: readonly (string | number)[]) =>
    typeof text === "string"
      ? fill(words, text)
      : text.map((part, i) => fill(words, part) + String(values[i] ?? "")).join("");
}

/** The app's own words, for a caller with no company. */
export const plainSay: Say = sayWith(DEFAULT_WORDS);

/**
 * For Lira's instructions: what the company calls its places and its people, one and many, or null
 * when it uses the app's words.
 */
export function wordPairs(words: CompanyWords): {
  place: [one: string, many: string] | null;
  people: [one: string, many: string] | null;
} {
  const pair = (forms: Forms): [string, string] => [forms.one, forms.many];
  return {
    place: words.place ? pair(PLACE_FORMS[words.place]) : null,
    people: words.people ? pair(PEOPLE_FORMS[words.people]) : null,
  };
}

/** What the choices read as in Settings: "Outlet, outlets". */
export function placeWordLabel(word: PlaceWord): string {
  return capital(PLACE_FORMS[word].one);
}

export function peopleWordLabel(word: PeopleWord): string {
  return capital(word);
}

/** Roles that change the words (owner decision, 12.5: owner and admin). */
export const WORD_SETTERS = ["owner", "super_admin", "admin"] as const;

/**
 * The words a kind of organisation (organisations.industry) usually says, offered in Settings and
 * never set for it. Null for the companies that work at clients' sites, and where there is no
 * usual word.
 */
export function suggestedWords(
  industry: string | null,
): { place: PlaceWord; people: PeopleWord } | null {
  switch (industry) {
    case "retail":
      return { place: "outlet", people: "staff" };
    case "factory":
      return { place: "plant", people: "workers" };
    case "charity":
    case "professional_services":
      return { place: "office", people: "staff" };
    default:
      return null;
  }
}
