// Slice 11.3: every empty screen says what goes here, offers the obvious first step (or says why
// there is none), and points to its help page. The test reads the source, finds every
// <EmptyState ...> element and checks its props; nothing is rendered.
import { describe, expect, it } from "vitest";

import { helpTitleForSlug } from "@/lib/help/screens";
import { sourceFiles } from "./helpers/source-files";

type Use = {
  file: string;
  line: number;
  /** The opening tag as written. */
  raw: string;
  /** The tag with the insides of strings and braces blanked out, so only top-level props remain. */
  top: string;
};

/** Files whose empty screens are not list pages, each with why they need no button. */
const NO_ACTION_ALLOWED: Record<string, string> = {
  "src/components/shell/placeholder-page.tsx":
    "Draws the nav item's own `empty` sentence on a page not built yet; owned by the menu slice (11.2).",
};

/** List pages that must point to their help page from the empty screen. */
const MUST_HAVE_HELP = [
  "src/app/app/people/page.tsx",
  "src/app/app/clients/page.tsx",
  "src/app/app/invoices/page.tsx",
  "src/app/app/collections/page.tsx",
  "src/app/app/payroll/page.tsx",
  "src/app/app/projects/page.tsx",
  "src/app/app/roster/page.tsx",
  "src/app/app/unbilled/_components/unbilled-board.tsx",
  "src/app/app/timesheets/_components/timesheet-board.tsx",
  "src/app/app/incidents/page.tsx",
  "src/app/app/leave/page.tsx",
  "src/app/app/my-tasks/page.tsx",
];

/**
 * List pages whose first empty screen is "no records yet": it must carry a main button (`action`),
 * not just a stated reason. Where a role cannot take the step the button is `undefined` for that
 * role, which still counts: the page has said what the step is. The first use in the file is the
 * first-step screen on each of these.
 */
const FIRST_STEP_PAGES = [
  "src/app/app/people/page.tsx",
  "src/app/app/clients/page.tsx",
  "src/app/app/invoices/page.tsx",
  "src/app/app/unbilled/_components/unbilled-board.tsx",
  "src/app/app/collections/page.tsx",
  "src/app/app/payroll/page.tsx",
  "src/app/app/projects/page.tsx",
  "src/app/app/roster/page.tsx",
  "src/app/app/timesheets/_components/timesheet-board.tsx",
  "src/app/app/leave/page.tsx",
  "src/app/app/costs/page.tsx",
  "src/app/app/stores/page.tsx",
];

/** The index just past a quoted string starting at `i` (one line), or i + 1 when it is not one. */
function skipQuoted(text: string, i: number): number {
  const quote = text[i]!;
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j]!;
    if (c === "\n") return i + 1; // an apostrophe in JSX text, not a string
    if (c === "\\") j++;
    else if (c === quote) return j + 1;
  }
  return i + 1;
}

/** The index just past a template literal starting at `i` (the backtick). */
function skipTemplate(text: string, i: number): number {
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j]!;
    if (c === "\\") j++;
    else if (c === "`") return j + 1;
    else if (c === "$" && text[j + 1] === "{") {
      let depth = 1;
      j += 2;
      while (j < text.length && depth > 0) {
        const d = text[j]!;
        if (d === "`") j = skipTemplate(text, j) - 1;
        else if (d === "{") depth++;
        else if (d === "}") depth--;
        j++;
      }
      j--;
    }
  }
  return text.length;
}

/**
 * Every string literal inside the `message` prop of an opening tag: the plain string, or each
 * quoted or template string inside a `{...}` expression (ternaries, templates). Template
 * placeholders are dropped. Empty when the tag has no `message=`.
 */
function messageLiterals(raw: string): string[] {
  const at = /\bmessage=/.exec(raw);
  if (!at) return [];
  let i = at.index + at[0].length;
  const out: string[] = [];
  const literal = (from: number): number => {
    const c = raw[from]!;
    if (c === "`") {
      const next = skipTemplate(raw, from);
      out.push(raw.slice(from + 1, next - 1).replace(/\$\{[^}]*\}/g, ""));
      return next;
    }
    const next = skipQuoted(raw, from);
    if (next > from + 1) out.push(raw.slice(from + 1, next - 1));
    return next;
  };
  const first = raw[i]!;
  if (first === '"' || first === "'") {
    literal(i);
    return out;
  }
  if (first !== "{") return out;
  let depth = 0;
  while (i < raw.length) {
    const c = raw[i]!;
    if (c === '"' || c === "'" || c === "`") {
      i = literal(i);
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) break;
    }
    i++;
  }
  return out;
}

/** Every `<EmptyState` opening tag in `text`. */
function findUses(file: string, text: string): Use[] {
  const uses: Use[] = [];
  const start = /<EmptyState(?=[\s/>])/g;
  for (let m = start.exec(text); m; m = start.exec(text)) {
    let i = m.index + m[0].length;
    let depth = 0;
    let top = "";
    let end = -1;
    while (i < text.length) {
      const c = text[i]!;
      if (depth === 0 && c === "/" && text[i + 1] === ">") {
        end = i + 2;
        break;
      }
      if (depth === 0 && c === ">") {
        end = i + 1;
        break;
      }
      if (c === '"' || c === "'") {
        const next = skipQuoted(text, i);
        if (next > i + 1) {
          if (depth === 0) top += '""';
          i = next;
          continue;
        }
      } else if (c === "`") {
        const next = skipTemplate(text, i);
        if (depth === 0) top += '""';
        i = next;
        continue;
      } else if (c === "{") {
        if (depth === 0) top += "{";
        depth++;
        i++;
        continue;
      } else if (c === "}") {
        depth--;
        if (depth === 0) top += "}";
        i++;
        continue;
      }
      if (depth === 0) top += c;
      i++;
    }
    if (end < 0) throw new Error(`${file}: an <EmptyState> tag never ends`);
    uses.push({
      file,
      line: text.slice(0, m.index).split("\n").length,
      raw: text.slice(m.index, end),
      top,
    });
  }
  return uses;
}

const files = sourceFiles().filter(
  ({ file, text }) => file !== "src/components/empty-state.tsx" && /<EmptyState[\s/>]/.test(text),
);
const uses = files.flatMap(({ file, text }) => findUses(file, text));

describe("empty screens (slice 11.3)", () => {
  it("finds the screens that use the component", () => {
    // A guard for the reader below: the app has dozens of them.
    expect(files.length).toBeGreaterThan(30);
    expect(uses.length).toBeGreaterThan(50);
    const sample = findUses(
      "x.tsx",
      '<EmptyState message={a ? "can\'t" : `n ${b}`} action={<Button>Go</Button>} help="leave" />',
    );
    expect(sample).toHaveLength(1);
    expect(sample[0]!.top).toMatch(/\baction=\{\}/);
    expect(sample[0]!.top).toMatch(/\bhelp=""/);
  });

  it("gives every empty screen a main button or a stated reason for none", () => {
    const bare = uses
      .filter((u) => !(u.file in NO_ACTION_ALLOWED))
      .filter((u) => !/\baction=/.test(u.top) && !/\bnoAction=(""|\{\})/.test(u.top))
      .map((u) => `${u.file}:${u.line}`);
    expect(bare).toEqual([]);
  });

  it("keeps each stated reason a real sentence", () => {
    const short = uses
      .filter((u) => /\bnoAction=/.test(u.top))
      .filter((u) => {
        // A plain sentence, or one in the company's words (slice 12.5): noAction={say("…")}.
        const found = /noAction=(?:"([^"]*)"|\{\s*say\(\s*"([^"]*)",?\s*\)\s*\})/.exec(u.raw);
        const reason = found?.[1] ?? found?.[2] ?? "";
        return reason.trim().length < 20;
      })
      .map((u) => `${u.file}:${u.line}`);
    expect(short).toEqual([]);
  });

  it("names a help page that exists, as a plain string", () => {
    const bad: string[] = [];
    for (const u of uses) {
      if (!/\bhelp=/.test(u.top)) continue;
      const slug = /\bhelp="([a-z0-9-]+)"/.exec(u.raw)?.[1];
      if (!slug || helpTitleForSlug(slug) === null) bad.push(`${u.file}:${u.line}`);
    }
    expect(bad).toEqual([]);
  });

  it("points the main list pages to their help page", () => {
    const missing = MUST_HAVE_HELP.filter(
      (file) => !uses.some((u) => u.file === file && /\bhelp=/.test(u.top)),
    );
    expect(missing).toEqual([]);
  });

  it("lets only the listed files go without a button, and they still need to", () => {
    for (const file of Object.keys(NO_ACTION_ALLOWED)) {
      const here = uses.filter((u) => u.file === file);
      expect(
        here.length,
        `${file} no longer uses EmptyState: drop it from the list`,
      ).toBeGreaterThan(0);
      expect(
        here.some((u) => !/\baction=/.test(u.top) && !/\bnoAction=/.test(u.top)),
        `${file} now has a button or a reason: drop it from the list`,
      ).toBe(true);
    }
  });

  it("gives the first-step list pages a main button, not only a reason", () => {
    const missing: string[] = [];
    for (const file of FIRST_STEP_PAGES) {
      const first = uses.find((u) => u.file === file);
      if (!first) missing.push(`${file}: no EmptyState`);
      else if (!/\baction=/.test(first.top)) missing.push(`${file}:${first.line}`);
    }
    expect(missing).toEqual([]);
  });

  it("reads the message expressions, ternaries and templates included", () => {
    const [a] = findUses(
      "x.tsx",
      '<EmptyState message={ok ? "No rows yet." : `Nothing for ${who}!`} action={<B>Go</B>} />',
    );
    expect(messageLiterals(a!.raw)).toEqual(["No rows yet.", "Nothing for !"]);
    const [b] = findUses("x.tsx", '<EmptyState message="Plain sentence." noAction="Because x." />');
    expect(messageLiterals(b!.raw)).toEqual(["Plain sentence."]);
  });

  it("keeps the sentences plain: no emoji, no exclamation marks", () => {
    const loud = uses
      .filter((u) => messageLiterals(u.raw).some((t) => /!|\p{Extended_Pictographic}/u.test(t)))
      .map((u) => `${u.file}:${u.line}`);
    expect(loud).toEqual([]);
  });
});
