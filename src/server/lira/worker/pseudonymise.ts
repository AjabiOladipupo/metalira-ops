import "server-only";

/**
 * Names out, codes in (owner decision 4, 11 Dec 2026; the employment lawyer's item 12c): before
 * anything of a worker's question goes to the AI service, every person's name the server knows of
 * is replaced by a code, and the codes in Lira's answer are put back on screen. One map per question,
 * kept in memory only, never stored or logged.
 *
 * - The worker asking is "Worker W1".
 * - Their supervisor or line manager is "Supervisor S1".
 * - Any other worker of the company named in the conversation is "Worker W2", "Worker W3", …
 * - Any manager of the company named in it is "Manager M1", "Manager M2", …
 *
 * What is replaced: a full name ("Musa Ibrahim", either order, any case), and each first or last name
 * alone when it is at least two letters and not a common word that is also a name (day and month
 * names, "May", "Will", "Grace", … in `NOT_NAMES`). Claude default under the owner's delegation,
 * 12 Dec 2026: a single name that is also such a word is left as typed, since "my shift on Sunday"
 * must keep its day; the full name is always replaced.
 *
 * Applied to: the conversation sent (every message, the worker's earlier turns and Lira's earlier
 * answers, which the browser holds with real names), every tool result and card summary returned
 * to the model, and nothing else is sent. Tool inputs and Lira's answer are mapped back.
 */

export type PersonKind = "self" | "supervisor" | "worker" | "manager";

export interface KnownPerson {
  /** "First Last", or a manager's full name. */
  name: string;
  kind: PersonKind;
}

/**
 * Words that are also given names or surnames in Nigeria and elsewhere, left alone when they
 * stand alone (a full name is always replaced).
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
  "day",
  "pay",
  "leave",
  "shift",
  "hours",
]);

const PREFIX: Record<Exclude<PersonKind, "self">, { word: string; letter: string }> = {
  supervisor: { word: "Supervisor", letter: "S" },
  worker: { word: "Worker", letter: "W" },
  manager: { word: "Manager", letter: "M" },
};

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
  return `(?<![\\p{L}\\p{M}-])${word
    .split(" ")
    .map(escape)
    .join("\\s+")}(?![\\p{L}\\p{M}-])`;
}

interface Entry {
  code: string;
  name: string;
  kind: PersonKind;
}

export class Pseudonymiser {
  private readonly entries: Entry[] = [];
  private readonly forward: { pattern: RegExp; code: string }[] = [];
  private readonly back: { pattern: RegExp; name: string }[] = [];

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
        counters[letter as "W" | "S" | "M"] += 1;
        code = `${word} ${letter}${counters[letter as "W" | "S" | "M"]}`;
      }
      const entry = { code, name, kind: person.kind };
      seen.set(key, entry);
      this.entries.push(entry);
    }

    // Full names (and the reversed order) before single words, longest first.
    const phrases: { text: string; code: string }[] = [];
    const singles = new Map<string, string>();
    for (const e of this.entries) {
      const parts = e.name.split(" ").filter(Boolean);
      phrases.push({ text: e.name, code: e.code });
      if (parts.length >= 2) phrases.push({ text: [...parts].reverse().join(" "), code: e.code });
      for (const part of parts) {
        const lower = part.toLowerCase();
        if (part.length < 2 || NOT_NAMES.has(lower)) continue;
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
    for (const e of [...this.entries].sort((a, b) => b.code.length - a.code.length)) {
      const short = e.code.split(" ")[1]!;
      // "Worker W2", "W2" and "W2's" come back as the name.
      this.back.push({
        pattern: new RegExp(`\\b(?:${escape(e.code)}|${escape(short)})\\b`, "g"),
        name: e.name,
      });
    }
  }

  /** The codes in use, for the instructions ("You are talking to Worker W1"). */
  codes(): { code: string; kind: PersonKind }[] {
    return this.entries.map((e) => ({ code: e.code, kind: e.kind }));
  }

  /** The text with every known name replaced by its code. */
  mask(text: string): string {
    let out = text.normalize("NFKC");
    for (const { pattern, code } of this.forward) out = out.replace(pattern, code);
    return out;
  }

  /** The text with every code put back as the name. */
  unmask(text: string): string {
    let out = text;
    for (const { pattern, name } of this.back) out = out.replace(pattern, name);
    return out;
  }

  /** Every string inside a value masked (object keys are left as they are). */
  maskDeep<T>(value: T): T {
    return mapStrings(value, (s) => this.mask(s)) as T;
  }

  unmaskDeep<T>(value: T): T {
    return mapStrings(value, (s) => this.unmask(s)) as T;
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

/** Whether any known name is still in a text (for tests and a last check before sending). */
export function containsName(text: string, people: readonly KnownPerson[]): boolean {
  const lower = text.normalize("NFKC").toLowerCase();
  return people.some((p) => {
    const name = clean(p.name).toLowerCase();
    if (name.length < 2) return false;
    if (new RegExp(wordPattern(name), "iu").test(lower)) return true;
    return name
      .split(" ")
      .filter((part) => part.length >= 2 && !NOT_NAMES.has(part))
      .some((part) => new RegExp(wordPattern(part), "iu").test(lower));
  });
}
