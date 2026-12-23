/**
 * Reads a source file for the text a person could see (slices 12.5 and 13.3): JSX text, sentences
 * and labels, never codes, class lists, paths or column names. Nothing is rendered.
 */
import ts from "typescript";

export interface Found {
  file: string;
  line: number;
  text: string;
  said: boolean;
}

const isSay = (node: ts.Node | undefined): boolean =>
  node !== undefined && ts.isIdentifier(node) && /^(say|titleInWords)$/.test(node.text);

/**
 * Every piece of text a person could read in a source file, and whether it goes through `say`.
 * `word` finds the words the caller looks for, so one printed on its own is read too.
 */
export function textsIn(file: string, source: string, word: RegExp): Found[] {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out: Found[] = [];
  const add = (node: ts.Node, text: string, said: boolean) => {
    if (text.trim() === "") return;
    const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    out.push({ file, line, text: text.replace(/\s+/g, " ").trim(), said });
  };
  const visit = (node: ts.Node, said: boolean): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    // A plain error reaches the log, never a screen. Nor do these two of the app's own;
    // its other kinds are how a refusal is shown.
    if (
      ts.isNewExpression(node) &&
      /^(Type|Range|LiraRead|AlreadyNotified)?Error$/.test(node.expression.getText())
    )
      return;
    // The reason an empty screen has no button is a note for us; it is never shown.
    if (ts.isJsxAttribute(node) && node.name.getText() === "noAction") return;
    if (ts.isJsxText(node)) add(node, node.text, false);
    else if (ts.isStringLiteralLike(node)) {
      if (readable(node, node.text) || (word.test(node.text) && (said || printed(node))))
        add(node, node.text, said);
    } else if (ts.isTemplateExpression(node)) {
      const text = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join("·");
      if (/\s/.test(text)) add(node, text, said);
      // The values inside are read on their own.
      node.templateSpans.forEach((s) => visit(s.expression, false));
      return;
    }
    if (ts.isCallExpression(node) && isSay(node.expression)) {
      node.arguments.forEach((a) => visit(a, true));
      return;
    }
    if (ts.isTaggedTemplateExpression(node) && isSay(node.tag)) {
      visit(node.template, true);
      return;
    }
    ts.forEachChild(node, (child) => visit(child, said && !ts.isFunctionLike(node)));
  };
  visit(sf, false);
  return out;
}

const SHOWN_IN =
  /^(aria-label|alt|caption|description|eyebrow|header|hint|label|message|placeholder|summary|title)$/;

/**
 * A word printed on its own, whatever its case: `{n === 1 ? "site" : "sites"}` in the page, in a
 * template, or in an attribute a person reads. A code such as `kind={x ? "worker" : "m"}` isn't.
 */
function printed(node: ts.Node): boolean {
  let at = node;
  for (let up = at.parent; up; at = up, up = up.parent) {
    if (ts.isConditionalExpression(up)) {
      if (up.condition === at) return false;
    } else if (ts.isBinaryExpression(up)) {
      if (!/^(\?\?|\|\||&&|\+)$/.test(up.operatorToken.getText())) return false;
    } else if (ts.isTemplateSpan(up)) {
      // A template used as a code (a class list, a key, a path) has no space around the word.
      const text = up.parent.getText();
      return /[A-Za-z}] |\s\$\{/.test(text) && !classList(up.parent);
    } else if (ts.isJsxExpression(up)) {
      return ts.isJsxAttribute(up.parent) ? SHOWN_IN.test(up.parent.name.getText()) : true;
    } else if (!ts.isParenthesizedExpression(up)) return false;
  }
  return false;
}

function classList(node: ts.Node): boolean {
  for (let up: ts.Node | undefined = node.parent; up; up = up.parent)
    if (ts.isJsxAttribute(up)) return !SHOWN_IN.test(up.name.getText());
  return false;
}

/** One lower-case word a person reads: plural(n, "site", "sites") or { one: "site", many: "sites" }. */
function named(node: ts.StringLiteralLike): boolean {
  const p = node.parent;
  if (ts.isCallExpression(p)) return p.expression.getText() === "plural";
  return ts.isPropertyAssignment(p) && /^(one|many)$/.test(p.name.getText());
}

/** A sentence or a label, not a code, a class list, a path or a list of columns. */
function readable(node: ts.StringLiteralLike, text: string): boolean {
  if (named(node)) return true;
  if (!/[A-Z ]/.test(text) || /^\//.test(text)) return false;
  // Columns and table names: "id, site_id", "worker_credentials(pin_set_at)".
  if (/\w_\w|\w\(\w+(, ?\w+)+\)/.test(text)) return false;
  const attr = node.parent;
  if (ts.isJsxAttribute(attr) && /^(className|id|href|d|viewBox)$/.test(attr.name.getText()))
    return false;
  return true;
}
