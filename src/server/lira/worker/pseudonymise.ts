import "server-only";

/**
 * Names out, codes in (owner decision 4, 11 Dec 2026; the employment lawyer's item 12c): before
 * anything of a worker's question goes to the AI service, every person's name the server knows of
 * is replaced by a code. One map per question, kept in memory only, never stored or logged.
 *
 * - The worker asking is "Worker W1".
 * - Their supervisor or line manager is "Supervisor S1".
 * - Any other worker of the company named in the conversation is "Worker W2", "Worker W3", …
 * - Any manager of the company named in it is "Manager M1", "Manager M2", …
 *
 * What is replaced: a full name ("Musa Ibrahim", either order, any case), and each first or last name
 * alone when it is at least two letters. A single name that is also a common word (day and month
 * names, "May", "Will", "Grace", … in `NOT_NAMES`) is left as typed for other people, so "my shift on
 * Sunday" keeps its day; the full name is always replaced. Review L3 (Claude default under the
 * owner's delegation, 12 Dec 2026, flagged for the owner): the worker's OWN first and last name and
 * their line manager's are always replaced, even when they are common words ("Blessing", "Sunday").
 *
 * Coming back (review M2, so nobody can use Lira to read out the staff list):
 * - the worker's own code and their line manager's come back as their names;
 * - another person's code comes back only as the exact words the worker typed for them in their
 *   newest message ("Amaka", not "Amaka Udo");
 * - a person found only in an earlier or an assistant turn comes back as "the person you named";
 * - a code whose name wasn't in the conversation at all comes back as "someone".
 * Before masking, words in the conversation that look like codes ("Worker W2", "S1") are replaced
 * with "someone", so a forged turn can't ask the model to repeat codes the server would restore.
 */

export type PersonKind = "self" | "supervisor" | "worker" | "manager";

export interface KnownPerson {
  /** "First Last", or a manager's full name. */
  name: string;
  kind: PersonKind;
}

/**
 * Words that are also given names or surnames in Nigeria and elsewhere, left alone when they
 * stand alone for other people (a full name is always replaced; the worker's own and their line
 * manager's single names always are, review L3).
 */
export const NOT_NAMES: ReadonlySet<string> = new Set([
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
  "will",
  "grace",
  "hope",
  "faith",
  "joy",
  "mercy",
  "patience",
  "precious",
  "favour",
  "favor",
  "blessing",
  "gift",
  "victory",
  "goodness",
  "peace",
  "love",
  "rose",
  "lira",
  "worker",
  "supervisor",
  "manager",
  "someone",
  "day",
  "pay",
  "leave",
  "shift",
  "hours",
]);

/** Words in the conversation that look like the codes (review M2): replaced before masking. */
export const CODE_LIKE = /\b(?:(?:Worker|Supervisor|Manager)\s*)?[WSM]\d+\b/gi;

/** The conversation with every code-like word replaced by "someone". */
export function stripCodes(text: string): string {
  return text.replace(CODE_LIKE, "someone");
}

/** What another person's code comes back as when the worker didn't type them in this message. */
export const NAMED_EARLIER = "the person you named";
export const UNKNOWN_PERSON = "someone";

const PREFIX: Record<Exclude<PersonKind, "self">, { word: string; letter: "W" | "S" | "M" }> = {
  supervisor: { word: "Supervisor", letter: "S" },
  worker: { word: "Worker", letter: "W" },
  manager: { word: "Manager", letter: "M" },
};

/** Whose single first or last names are always replaced, common words included (review L3). */
const ALWAYS_SINGLES: ReadonlySet<PersonKind> = new Set(["self", "supervisor"]);
/** Whose names come back in full (review M2). */
const RESTORED_IN_FULL: ReadonlySet<PersonKind> = new Set(["self", "supervisor"]);

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Letters only, apostrophes and hyphens kept, spacing collapsed. */
function clean(name: string): string {
  return name
    .normalize("NFKC")
    .replace(/[^\p{L}\p{M}'\- ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A whole word of the text, case-insensitive. Letters, marks and hyphens join words ("Eze-Okafor"
 * is one); an apostrophe doesn't, so "Amaka's" holds "Amaka".
 */
function wordPattern(word: string): string {
  return `(?<![\\p{L}\\p{M}-])${word.split(" ").map(escape).join("\\s+")}(?![\\p{L}\\p{M}-])`;
}

/** The single words of a name that are replaced alone, for this kind of person. */
function singleWords(name: string, kind: PersonKind): string[] {
  return clean(name)
    .split(" ")
    .filter((part) => part.length >= 2)
    .filter((part) => ALWAYS_SINGLES.has(kind) || !NOT_NAMES.has(part.toLowerCase()));
}

interface Entry {
  code: string;
  name: string;
  kind: PersonKind;
}

const CODE_IN_ANSWER = /\b(?:(Worker|Supervisor|Manager)\s+)?([WSM])(\d+)\b/g;

export class Pseudonymiser {
  private readonly entries: Entry[] = [];
  private readonly forward: { pattern: RegExp; code: string }[] = [];
  private readonly byCode = new Map<string, Entry>();
  /** Codes whose names were in the masked conversation. */
  private readonly used = new Set<string>();
  /** For each code, the exact words the worker typed for them in their newest message. */
  private readonly typed = new Map<string, string>();

  constructor(people: readonly KnownPerson[]) {
    const counters = { W: 1, S: 0, M: 0 };
    const seen = new Map<string, Entry>();
    // The worker asking first, so they are always W1; then supervisors, then the rest.
    const order: PersonKind[] = ["self", "supervisor", "worker", "manager"];
    const sorted = [...people].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    for (const person of sorted) {
      const name = clean(person.name);
      if (name.length < 2) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      let code: string;
      if (person.kind === "self") {
        code = "Worker W1";
      } else {
        const { word, letter } = PREFIX[person.kind];
        counters[letter] += 1;
        code = `${word} ${letter}${counters[letter]}`;
      }
      const entry = { code, name, kind: person.kind };
      seen.set(key, entry);
      this.entries.push(entry);
      this.byCode.set(code, entry);
    }

    // Full names (and the reversed order) before single words, longest first.
    const phrases: { text: string; code: string }[] = [];
    const singles = new Map<string, string>();
    for (const e of this.entries) {
      const parts = e.name.split(" ").filter(Boolean);
      phrases.push({ text: e.name, code: e.code });
      if (parts.length >= 2) phrases.push({ text: [...parts].reverse().join(" "), code: e.code });
      for (const part of singleWords(e.name, e.kind)) {
        const lower = part.toLowerCase();
        // A word two people share stays with the first (the worker asking, then supervisors).
        if (!singles.has(lower)) singles.set(lower, e.code);
      }
    }
    phrases.sort((a, b) => b.text.length - a.text.length);
    for (const p of phrases) {
      this.forward.push({ pattern: new RegExp(wordPattern(p.text), "giu"), code: p.code });
    }
    for (const [word, code] of [...singles].sort((a, b) => b[0].length - a[0].length)) {
      this.forward.push({ pattern: new RegExp(wordPattern(word), "giu"), code });
    }
  }

  /** The codes in use, for the instructions ("You are talking to Worker W1"). */
  codes(): { code: string; kind: PersonKind }[] {
    return this.entries.map((e) => ({ code: e.code, kind: e.kind }));
  }

  private replace(text: string, onMatch?: (code: string, typed: string) => void): string {
    let out = text.normalize("NFKC");
    for (const { pattern, code } of this.forward) {
      out = out.replace(pattern, (match) => {
        onMatch?.(code, match);
        return code;
      });
    }
    return out;
  }

  /**
   * The conversation as the model gets it: code-like words replaced with "someone", then every
   * known name replaced by its code. Records which codes were in it, and the typed words of each
   * person in the newest user message (the only ones that come back as typed).
   */
  maskConversation<M extends { role: "user" | "assistant"; content: string }>(
    messages: readonly M[],
  ): M[] {
    const newest = messages.map((m) => m.role).lastIndexOf("user");
    return messages.map((m, i) => ({
      ...m,
      content: this.replace(stripCodes(m.content.normalize("NFKC")), (code, typed) => {
        this.used.add(code);
        if (i === newest && !this.typed.has(code)) this.typed.set(code, typed);
      }),
    }));
  }

  /** A text (a tool result, the company's name) with every known name replaced by its code. */
  mask(text: string): string {
    return this.replace(text);
  }

  /** What a code comes back as (review M2). */
  private restored(entry: Entry): string {
    if (RESTORED_IN_FULL.has(entry.kind)) return entry.name;
    const typed = this.typed.get(entry.code);
    if (typed) return typed;
    return this.used.has(entry.code) ? NAMED_EARLIER : UNKNOWN_PERSON;
  }

  /** The text with every code put back, as `restored` allows. */
  unmask(text: string): string {
    return text.replace(CODE_IN_ANSWER, (match, word: string | undefined, letter: string, n) => {
      const prefix = letter === "W" ? "Worker" : letter === "S" ? "Supervisor" : "Manager";
      if (word && word !== prefix) return match;
      const entry = this.byCode.get(`${prefix} ${letter}${n}`);
      return entry ? this.restored(entry) : match;
    });
  }

  /** Every string inside a value masked (object keys are left as they are). */
  maskDeep<T>(value: T): T {
    return mapStrings(value, (s) => this.mask(s)) as T;
  }

  unmaskDeep<T>(value: T): T {
    return mapStrings(value, (s) => this.unmask(s)) as T;
  }

  /**
   * Review L4: whether a text still holds the name of the worker, their supervisor or a manager
   * (full names; with `singles`, their single names too, as `mask` replaces them). Checked before
   * the model is called; any match stops the question.
   */
  leaks(text: string, options: { singles: boolean }): boolean {
    const lower = text.normalize("NFKC").toLowerCase();
    return this.entries
      .filter((e) => e.kind !== "worker")
      .some((e) => {
        if (new RegExp(wordPattern(e.name.toLowerCase()), "iu").test(lower)) return true;
        if (!options.singles) return false;
        return singleWords(e.name, e.kind).some((part) =>
          new RegExp(wordPattern(part.toLowerCase()), "iu").test(lower),
        );
      });
  }
}

function mapStrings(value: unknown, fn: (s: string) => string): unknown {
  if (typeof value === "string") return fn(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = mapStrings(v, fn);
    return out;
  }
  return value;
}

/** Whether any known name is still in a text, as `mask` would replace it (tests and checks). */
export function containsName(text: string, people: readonly KnownPerson[]): boolean {
  const lower = text.normalize("NFKC").toLowerCase();
  return people.some((p) => {
    const name = clean(p.name).toLowerCase();
    if (name.length < 2) return false;
    if (new RegExp(wordPattern(name), "iu").test(lower)) return true;
    return singleWords(p.name, p.kind).some((part) =>
      new RegExp(wordPattern(part.toLowerCase()), "iu").test(lower),
    );
  });
}
