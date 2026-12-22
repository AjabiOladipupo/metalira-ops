/**
 * Slice 12.5: a client component that says the company's words (useSay, useWords, InWords) only
 * works under a WordsProvider; outside one it quietly says the app's own words. This test reads the
 * source and follows each page's and layout's imports: whatever reaches such a component must be
 * rendered inside the element that provides the words.
 */
import { existsSync, statSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { ROOT, sourceFiles } from "../helpers/source-files";

/** Pages with no company to ask, which keep the app's words, and why. */
const NO_PROVIDER: Readonly<Record<string, string>> = {};

const PROVIDERS = /^(RouteGate|WordsProvider|CompanyWordsGate)$/;
const USES = /\b(useSay|useWords|useWorkerMessages|InWords)\b/;

const parsed = new Map<string, ts.SourceFile>();
for (const { file, text } of sourceFiles())
  if (/^src\/.*\.tsx?$/.test(file))
    parsed.set(
      file,
      ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX),
    );

function resolve(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? `src/${spec.slice(2)}`
    : spec.startsWith(".")
      ? path.posix.join(path.posix.dirname(from), spec)
      : null;
  if (base === null) return null;
  for (const end of ["", ".tsx", ".ts", "/index.ts", "/index.tsx"]) {
    const full = path.join(ROOT, base + end);
    if (existsSync(full) && statSync(full).isFile()) return base + end;
  }
  return null;
}

/** The names a file imports from the app's own modules, without type imports. */
function importsOf(file: string): Map<string, string> {
  const names = new Map<string, string>();
  for (const s of parsed.get(file)?.statements ?? []) {
    if (!ts.isImportDeclaration(s) || s.importClause?.isTypeOnly) continue;
    const target = resolve(file, (s.moduleSpecifier as ts.StringLiteral).text);
    if (!target) continue;
    const clause = s.importClause;
    if (clause?.name) names.set(clause.name.text, target);
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings))
      for (const e of clause.namedBindings.elements)
        if (!e.isTypeOnly) names.set(e.name.text, target);
  }
  return names;
}

const usesWords = (file: string) =>
  file !== "src/components/words.tsx" && [...importsOf(file).keys()].some((n) => USES.test(n));

/** Whether a component of `file`, or one it renders, asks for the words with none provided. */
const memo = new Map<string, boolean>();
function asks(file: string): boolean {
  const known = memo.get(file);
  if (known !== undefined) return known;
  memo.set(file, false); // Two modules importing each other.
  const answer = usesWords(file) || bare(file).length > 0;
  memo.set(file, answer);
  return answer;
}

/** The components a file renders outside a provider that ask for the words. */
function bare(file: string): string[] {
  const sf = parsed.get(file);
  if (!sf) return [];
  const imports = importsOf(file);
  const out = new Set<string>();
  /** Whether every place that renders the function round `node` is inside a provider. */
  const covered = (node: ts.Node, seen: ReadonlySet<string>): boolean => {
    let owner: string | null = null;
    for (let up = node.parent; up; up = up.parent) {
      if (ts.isJsxElement(up) && PROVIDERS.test(up.openingElement.tagName.getText())) return true;
      if (ts.isFunctionDeclaration(up) && up.name) owner = up.name.text;
    }
    if (owner === null || seen.has(owner)) return false;
    const uses: ts.Node[] = [];
    const find = (n: ts.Node): void => {
      if (
        (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) &&
        n.tagName.getText() === owner
      )
        uses.push(ts.isJsxOpeningElement(n) ? n.parent : n);
      n.forEachChild(find);
    };
    find(sf);
    return uses.length > 0 && uses.every((u) => covered(u, new Set([...seen, owner])));
  };
  const walk = (n: ts.Node): void => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const name = n.tagName.getText();
      const target = imports.get(name);
      const at = ts.isJsxOpeningElement(n) ? n.parent : n;
      if (target && target !== file && !PROVIDERS.test(name) && asks(target))
        if (!covered(at, new Set())) out.add(name);
    }
    n.forEachChild(walk);
  };
  walk(sf);
  return [...out];
}

const ENTRY = /^src\/app\/.*\b(page|layout|loading|error|not-found|template|default)\.tsx$/;
/** The worker app's layout provides the words for every page below it. */
const UNDER_GATE = /^src\/app\/m\/\(app\)\/(?!layout\.tsx$)/;

describe("the company's words reach every component that says them (slice 12.5)", () => {
  it("finds the components and the providers", () => {
    expect([...parsed.keys()].filter(usesWords).length).toBeGreaterThan(40);
    expect(asks("src/components/shell/top-bar-filters.tsx")).toBe(true);
    expect(parsed.get("src/app/app/_shell/slots.tsx")!.text).toMatch(
      /function RouteGateInner[\s\S]*?<WordsProvider/,
    );
    expect(parsed.get("src/app/m/(app)/layout.tsx")!.text).toMatch(
      /<CompanyWordsGate>[\s\S]*\{children\}[\s\S]*<\/CompanyWordsGate>/,
    );
  });

  it("renders none of them outside a provider", () => {
    const outside = [...parsed.keys()]
      .filter((file) => ENTRY.test(file) && !UNDER_GATE.test(file) && !(file in NO_PROVIDER))
      .flatMap((file) => bare(file).map((name) => `${file} ${name}`));
    expect(outside).toEqual([]);
  });
});
