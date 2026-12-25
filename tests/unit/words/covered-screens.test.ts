/**
 * Slice 12.5: a covered screen never writes "site", "office", "branch", "worker", "employee" or
 * "staff" as plain text; it puts the word in braces and passes the sentence through `say`
 * (src/lib/words.ts), so the company's own word shows. This test reads the source (nothing is
 * rendered) and fails with the file, the line and the sentence.
 *
 * A new screen under COVERED is covered from the start. To write a word that must stay, add the
 * phrase to KEPT_PHRASES (a name used across the app) or a row to STAYS here with its reason.
 * Another word (slice 13.3) needs only its forms in FORMS.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { LABEL_TEMPLATES } from "@/lib/label-words";
import { workerMessages, workerMessagesIn } from "@/lib/messages/worker";
import {
  DEFAULT_WORDS,
  FORMS,
  KEPT_PHRASES,
  PEOPLE_WORDS,
  PLACE_WORDS,
  plainSay,
  sayWith,
} from "@/lib/words";

import { textsIn as read, type Found } from "../helpers/shown-text";
import { sourceFiles } from "../helpers/source-files";

/** Screens whose words follow the company. */
const COVERED: readonly RegExp[] = [
  /^src\/app\/app\//,
  /^src\/app\/m\/\(app\)\//,
  /^src\/app\/m\/_components\//,
  /^src\/components\/(home|shell)\//,
  /^src\/components\/people-filters-form\.tsx$/,
  /^src\/lib\/setup\/checklist\.ts$/,
  /^src\/lib\/home\/today\.ts$/,
];

/** Files under COVERED that keep the app's words in the first version, and why. */
const NOT_YET: Readonly<Record<string, string>> = {
  "src/app/app/_company/data-protection.tsx": "A legal notice: the Data Processing Agreement.",
  "src/app/app/settings/documents/_components/document-preview.tsx":
    "A picture of the PDFs, and PDFs keep the app's words.",
  "src/app/app/settings/subscription/page.tsx":
    "What Metalira charges for: the plan's own terms count active workers.",
  "src/app/app/settings/subscription/_components/subscription-forms.tsx":
    "What Metalira charges for: the plan's own terms count active workers.",
  "src/app/app/settings/payroll/page.tsx": "Tax and pension rules in the law's own words.",
  "src/app/app/settings/payroll/_components/payroll-rules-forms.tsx":
    "Tax and pension rules in the law's own words.",
  "src/app/app/settings/payroll/_components/holiday-pay-section.tsx":
    "Tax and pension rules in the law's own words.",
  "src/app/app/setup/_components/start-form.tsx":
    "The first-day screen, before a company has chosen its words.",
  "src/app/app/setup/_components/steps.tsx":
    "The first setup's steps, before a company has chosen its words.",
  "src/app/app/setup/_components/quick-add-client.tsx":
    "The first setup's steps, before a company has chosen its words.",
  "src/app/app/setup/employees/page.tsx":
    "The first setup's steps, before a company has chosen its words.",
  "src/app/m/_components/incident/incident-report.tsx":
    "Works with no network, from a shell that knows no company.",
  "src/app/m/_components/checkpoint/checkpoint-scan.tsx":
    "Works with no network, from a shell that knows no company.",
};

/**
 * Pages about a client and its sites. A client's site is a site whatever the company calls its own
 * places, and these pages are closed while Clients and billing is off, so "site" may stay plain
 * here. Its people still follow the company's word.
 */
const CLIENT_SITES = /^src\/app\/app\/clients\//;

/** Sentences that keep a word, and why. */
const STAYS: readonly { file: string; text: string; why: string }[] = [
  {
    file: "src/app/app/clients/_components/headcount-tab.tsx",
    text: "add posts if you staff it on a plan",
    why: "The verb: to put people on.",
  },
  {
    file: "src/app/app/people/import/_components/import-workspace.tsx",
    text: "client, project, site, shift, pay, bank, tax, pension, next of kin and an optional staff category",
    why: "The file's own column names, which the import looks for.",
  },
  {
    file: "src/app/app/people/import/_components/import-workspace.tsx",
    text: "Leave the client, project and site columns empty",
    why: "The file's own column names, which the import looks for.",
  },
  {
    file: "src/app/app/clients/[clientId]/contracts/[contractId]/posts/new/page.tsx",
    text: "A new place to staff on",
    why: "The verb: to put people on.",
  },
  {
    file: "src/app/app/payroll/_components/final-pay-form.tsx",
    text: "loss-of-office settlement",
    why: "The tax law's name for the payment.",
  },
  {
    file: "src/app/app/my-time/my-clock.tsx",
    text: "Location is blocked for this site in your browser.",
    why: "The website in the browser, not a place of work.",
  },
  {
    file: "src/app/app/settings/bank-account/verification/page.tsx",
    text: "Metalira staff never see them.",
    why: "Metalira's own staff, not the company's people.",
  },
  {
    file: "src/app/app/settings/app/page.tsx",
    text: "A client's site is still called a site.",
    why: "Says which word doesn't change.",
  },
  {
    file: "src/components/home/setup-checklist.tsx",
    text: "Branch, outlet or plant?",
    why: "Examples of words to choose, shown before any is chosen.",
  },
];

/** Shared labels in src/lib that covered screens print in the app's words, and why. */
const LABELS_STAY: Readonly<Record<string, string>> = {
  PENSION_COLUMN_HEADINGS: "A pension file's own headings, shown as the file writes them.",
  APP_ROLE_LABELS: "The name of a sign-in role, as Settings, Team shows it.",
  ROLE_LABELS: "The name of a sign-in role, as Settings, Team shows it.",
  ONBOARDING_ROLE_LABELS: "The name of a sign-in role.",
  APPROVER_TAX_NOTE: "Tax rules in the law's own words.",
  FINAL_PAY_ITEMS: "Tax rules in the law's own words.",
  REDUNDANCY_CHECKS: "The Labour Act's own words.",
  BUSINESS_TYPES: "Kinds of business to choose from, before a company has chosen its words.",
  INDUSTRIES: "Kinds of business to choose from, before a company has chosen its words.",
  HELP_INDUSTRY_LABELS: "Help pages keep the app's words.",
  HELP_ROLE_LABELS: "Help pages keep the app's words.",
  CONSENT_NOTICES: "A notice people read and acknowledge: its wording is versioned.",
  WORKER_LIRA_NOTICE: "A notice people read and acknowledge: its wording is versioned.",
  NAV: "Said by navItemInWords and homeCopy (src/lib/nav.ts), which own-words tests cover.",
  NO_FIXED_SITE_NAME: "Compared with a site's name, never printed.",
  PROJECT_TEMPLATES:
    "Fills in the tasks saved on the project, which are then the company's own text.",
  REBILL_WAITING_LABELS: "A client's site, on a page closed while Clients and billing is off.",
};

const WORD = new RegExp(
  `\\b(${Object.keys(FORMS)
    .sort((a, b) => b.length - a.length)
    .join("|")})\\b`,
  "i",
);
const TOKEN = /\{(?:an? )?([a-z][a-z ]*?)(?:\|adj)?\}/gi;
const KEPT = new RegExp(KEPT_PHRASES.map((p) => p.replace(/['’]/g, "['’]")).join("|"), "gi");

const textsIn = (file: string, source: string) => read(file, source, WORD);

const SAID = /<InWords\s+text=|labelInWords\(/;

/**
 * Whether the parts of a list or a map of objects are said where this use of it (the nth, imports
 * left out) prints them: in the same expression or statement, or wherever the name it was put in is
 * read. One label said elsewhere in the file is not enough. `fields` are the parts that hold a
 * company's word: `MODES[m].label` needs no `say` when only the hints do.
 */
function saidPart(
  screen: { file: string; text: string },
  name: string,
  nth: number,
  fields: ReadonlySet<string>,
): boolean {
  const sf = ts.createSourceFile(screen.file, screen.text, ts.ScriptTarget.Latest, true);
  const uses: ts.Identifier[] = [];
  const find = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isIdentifier(node) && node.text === name) uses.push(node);
    ts.forEachChild(node, find);
  };
  find(sf);
  let at: ts.Node | undefined = uses[nth];
  const entry = at?.parent;
  if (entry && ts.isElementAccessExpression(entry) && ts.isPropertyAccessExpression(entry.parent))
    if (!fields.has(entry.parent.name.text)) return true;
  // `MODULES.some(…)` and `SECTIONS.filter(…)` compare or narrow; what they give is checked below.
  const narrows =
    entry && ts.isPropertyAccessExpression(entry) && /^(some|every|filter)$/.test(entry.name.text);
  while (at && !ts.isStatement(at) && !ts.isJsxExpression(at)) at = at.parent;
  if (!at) return false;
  if (SAID.test(at.getText())) return true;
  if (!ts.isVariableStatement(at)) return false;
  // `const stage = STAGES.find(…)`: every place `stage.label` is printed says it.
  const held = at.declarationList.declarations.map((d) => d.name.getText()).join("|");
  const reads = [
    ...screen.text.matchAll(
      new RegExp(`(.{0,40})\\b(?:${held})\\??\\.(?:${[...fields].join("|")})\\b`, "gs"),
    ),
  ];
  return (
    (reads.length > 0 || narrows === true) &&
    reads.every((r) => /(labelInWords\(|<InWords\s+text=\{)\s*$/.test(r[1]!))
  );
}

const covered = sourceFiles().filter(
  ({ file }) => COVERED.some((re) => re.test(file)) && !(file in NOT_YET),
);
const found = covered.flatMap(({ file, text }) => textsIn(file, text));

const stays = (f: Found) => STAYS.some((s) => s.file === f.file && f.text.includes(s.text));
const show = (f: Found) => `${f.file}:${f.line} ${f.text}`;

/** Uses of a changing message that keep the app's words, and why. */
const FIXED_MESSAGES: Readonly<Record<string, string>> = {
  "src/app/m/(app)/page.tsx home.unlinked":
    "A sign-in with no employee record: there is no company to take words from.",
};

/** The phone app's messages that change with the words: "me.site", "clock.distance". */
function changing(): Set<string> {
  const out = new Set<string>();
  const said = workerMessagesIn(
    sayWith({ place: "outlet", people: "employees", clientSites: false }),
  );
  const text = (v: unknown): string => (typeof v === "function" ? String(v("1", "1")) : String(v));
  const walk = (a: unknown, b: unknown, path: string) => {
    if (a !== null && typeof a === "object") {
      for (const key of Object.keys(a))
        walk(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key],
          path ? `${path}.${key}` : key,
        );
    } else if (text(a) !== text(b)) out.add(path);
  };
  walk(workerMessages, said, "");
  return out;
}

describe("your own words on covered screens (slice 12.5)", () => {
  it("takes the phone app's messages in the company's words where they change", () => {
    const keys = [...changing()];
    expect(keys).toContain("me.site");
    expect(keys).toContain("clock.distance");
    const fixed: string[] = [];
    for (const { file, text } of sourceFiles()) {
      if (file === "src/lib/messages/worker.ts") continue;
      for (const [, path] of text.matchAll(/\bworkerMessages\.([\w.]+)/g)) {
        const hit = keys.filter((k) => k === path || path!.startsWith(`${k}.`));
        // A whole section by another name: `const copy = workerMessages.me`, then `copy.site`.
        const alias = / (\w+)$/.exec(text.split(` = workerMessages.${path};`)[0]!)?.[1];
        if (alias && text.includes(` = workerMessages.${path};`))
          hit.push(
            ...keys.filter(
              (k) =>
                k.startsWith(`${path}.`) &&
                text.split(/[^\w.]+/).includes(`${alias}.${k.slice(path!.length + 1)}`),
            ),
          );
        for (const k of hit) fixed.push(`${file} ${k}`);
      }
    }
    expect([...new Set(fixed)].filter((f) => !(f in FIXED_MESSAGES))).toEqual([]);
  });

  it("never uses an awaited call as a template tag, which the build breaks", () => {
    // `(await f())\`…\`` is printed as `await f()\`…\`` by the minifier, and throws only in production.
    const broken: string[] = [];
    for (const { file, text } of sourceFiles()) {
      if (!/^src\/.*\.tsx?$/.test(file) || !text.includes("await")) continue;
      const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const walk = (node: ts.Node): void => {
        if (
          ts.isTaggedTemplateExpression(node) &&
          ts.isParenthesizedExpression(node.tag) &&
          ts.isAwaitExpression(node.tag.expression)
        )
          broken.push(`${file}: ${node.getText().slice(0, 60)}`);
        node.forEachChild(walk);
      };
      walk(sf);
    }
    expect(broken).toEqual([]);
  });

  it("reads the screens", () => {
    expect(covered.length).toBeGreaterThan(150);
    expect(found.filter((f) => f.said).length).toBeGreaterThan(300);
    const sample = textsIn(
      "x.tsx",
      'const a = <p title="A site">No sites {say("No {sites}")} {say`${n} {sites} of ${"a worker"}`}</p>;',
    );
    expect(sample.map((s) => [s.text, s.said])).toEqual([
      ["A site", false],
      ["No sites", false],
      ["No {sites}", true],
      ["· {sites} of ·", true],
      ["a worker", false],
    ]);
  });

  it("reads one word on its own, and text beside a bracket", () => {
    const sample = textsIn(
      "x.tsx",
      `const a = <p aria-label={n === 1 ? "site" : "sites"} kind={n ? "worker" : "x"}>
        {n} {n === 1 ? "worker" : "workers"} {say(n === 1 ? "{site}" : "{sites}")}
        {\`\${n} \${n === 1 ? "office" : "offices"}\`} {"Pick site(s) to open"}
      </p>;`,
    );
    expect(sample.filter((s) => /\w/.test(s.text)).map((s) => [s.text, s.said])).toEqual([
      ["site", false],
      ["sites", false],
      ["worker", false],
      ["workers", false],
      ["{site}", true],
      ["{sites}", true],
      ["office", false],
      ["offices", false],
      ["Pick site(s) to open", false],
    ]);
  });

  it("writes none of the company's words directly", () => {
    const bare = found
      .filter((f) => !stays(f))
      .filter((f) => {
        let text = (f.said ? f.text.replace(TOKEN, "") : f.text).replace(KEPT, "");
        if (CLIENT_SITES.test(f.file)) text = text.replace(/\bsites?\b/gi, "");
        return WORD.test(text);
      })
      .map(show);
    expect(bare).toEqual([]);
  });

  it("prints a shared label with the company's words in it through labelInWords", () => {
    const screens = sourceFiles().filter(
      ({ file }) => COVERED.some((c) => c.test(file)) && !(file in NOT_YET),
    );
    const plain = new Set(LABEL_TEMPLATES.map((t) => plainSay(t)));
    const missing: string[] = [];
    let maps = 0;
    for (const { file, text } of sourceFiles()) {
      if (!file.startsWith("src/lib/") || COVERED.some((c) => c.test(file))) continue;
      if (/^src\/lib\/(words|label-words|messages\/worker)\.ts$/.test(file)) continue;
      const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      for (const statement of sf.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        for (const { name, initializer } of statement.declarationList.declarations) {
          if (!ts.isIdentifier(name) || !/^[A-Z][A-Z0-9_]+$/.test(name.text) || !initializer)
            continue;
          const labels: string[] = [];
          const fields = new Set<string>();
          const walk = (node: ts.Node): void => {
            const isKey = ts.isPropertyAssignment(node.parent) && node.parent.name === node;
            if (ts.isStringLiteralLike(node) && !isKey && /[A-Z ]/.test(node.text)) {
              if (WORD.test(node.text.replace(KEPT, ""))) {
                labels.push(node.text);
                let held: ts.Node | undefined = node.parent;
                while (held && held !== initializer && !ts.isPropertyAssignment(held))
                  held = held.parent;
                if (held && ts.isPropertyAssignment(held)) fields.add(held.name.getText(sf));
              }
            }
            node.forEachChild(walk);
          };
          walk(initializer);
          if (labels.length === 0) continue;
          const nested = !(
            ts.isObjectLiteralExpression(initializer) &&
            initializer.properties.every(
              (p) => ts.isPropertyAssignment(p) && ts.isStringLiteralLike(p.initializer),
            )
          );
          for (const screen of screens) {
            // Each place the map is used, without the import that names it.
            const uses = screen.text
              .replace(/^import [^;]*;/gm, "")
              .split(new RegExp(`\\b${name.text}\\b`));
            if (uses.length === 1) continue;
            maps += 1;
            if (name.text in LABELS_STAY) continue;
            for (const label of labels)
              if (!plain.has(label)) missing.push(`${file} ${name.text}: ${label}`);
            uses.slice(1).forEach((_, i) => {
              const said = /(labelInWords\(|<InWords\s+text=\{)\s*$/.test(uses[i]!);
              // A map of plain strings is said where it is read; a list, or a map of objects,
              // where each part is printed.
              if (!said && !(nested && saidPart(screen, name.text, i, fields)))
                missing.push(`${screen.file} prints ${name.text} without labelInWords`);
            });
          }
        }
      }
    }
    expect(maps).toBeGreaterThan(15);
    expect([...new Set(missing)]).toEqual([]);
  });

  it("uses only words `say` knows, and never braces a sentence it doesn't pass", () => {
    const wrong = found
      .filter((f) =>
        f.said
          ? [...f.text.matchAll(TOKEN)].some((m) => !(m[1]!.toLowerCase() in FORMS))
          : [...f.text.matchAll(TOKEN)].some((m) => m[1]!.toLowerCase() in FORMS),
      )
      .map(show);
    expect(wrong).toEqual([]);
  });

  it("never says the same word twice, whatever the company chose", () => {
    const twice = new Set<string>();
    for (const f of found.filter((x) => x.said))
      for (const place of PLACE_WORDS)
        for (const people of PEOPLE_WORDS)
          for (const clientSites of [true, false]) {
            const text = sayWith({ place, people, clientSites })(f.text);
            if (/\b(\w{4,}),? (?:or|and)(?: their)? (?:an? |the |your |its )?\1\b/i.test(text))
              twice.add(`${show(f)} => ${text}`);
          }
    expect([...twice]).toEqual([]);
  });

  it("changes nothing for a company that hasn't chosen", () => {
    const plain = sayWith(DEFAULT_WORDS);
    for (const f of found.filter((x) => x.said))
      expect(plain(f.text)).toBe(f.text.replace(/\|adj\}/g, "}").replace(/[{}]/g, ""));
  });

  it("gives a reason for each exception, and none is out of date", () => {
    const paths = new Set(sourceFiles().map((f) => f.file));
    for (const [file, why] of Object.entries(NOT_YET)) {
      expect(paths.has(file), file).toBe(true);
      expect(why.length, file).toBeGreaterThan(20);
    }
    for (const s of STAYS) {
      expect(s.why.length, s.text).toBeGreaterThan(10);
      expect(
        found.some((f) => f.file === s.file && f.text.includes(s.text)),
        `${s.file} no longer says "${s.text}": drop the row`,
      ).toBe(true);
    }
  });
});
