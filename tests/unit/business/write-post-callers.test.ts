/**
 * Role parity Finance, security review L1 (4 Dec 2026): `writePost` posts an invoice and relies on
 * mutate() for the roles, area, module and audit, so it is called only from inside a spec run:
 * `postInvoiceSpec.run` and Lira's post card's plan write (which runs inside `postInvoiceSpec`'s
 * mutate()). This reads every source file and allows only those two call sites.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..", "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

/** Each line that calls `writePost(`, as "file: line", outside its own definition. */
function callSites(): string[] {
  const out: string[] = [];
  for (const file of sourceFiles(join(ROOT, "src"))) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (/\bwritePost\s*\(/.test(line) && !/function writePost\s*\(/.test(line)) {
        out.push(`${relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
      }
    });
  }
  return out;
}

describe("writePost callers", () => {
  it("are only postInvoiceSpec's run and the post card's plan write", () => {
    const sites = callSites();
    expect(sites).toHaveLength(2);
    const [spec, card] = [
      sites.filter((s) => s.startsWith("src/server/business/invoicing/invoices.ts:")),
      sites.filter((s) => s.startsWith("src/server/lira/finance-cards.ts:")),
    ];
    expect(spec).toHaveLength(1);
    expect(spec[0]).toMatch(
      /run: async \(ctx\) => writePost\(ctx, await planPost\(ctx, ctx\.data\)\)/,
    );
    expect(card).toHaveLength(1);
    expect(card[0]).toMatch(
      /const POST_PLAN = planned<PostPlan>\(planPostCard, .*writePost\(ctx, plan\.facts\)/,
    );
  });

  it("the card's plan write belongs to the post card, whose spec is postInvoiceSpec", () => {
    const source = readFileSync(join(ROOT, "src/server/lira/finance-cards.ts"), "utf8");
    const card = source.slice(source.indexOf("const POST_CARD"));
    expect(card).toMatch(/^const POST_CARD: CardConfig = \{\s+spec: postInvoiceSpec,/);
    expect(card.slice(0, card.indexOf("};"))).toContain("plan: POST_PLAN");
    // POST_PLAN is used by that card only.
    expect(source.match(/\bPOST_PLAN\b/g)).toHaveLength(2);
  });
});
