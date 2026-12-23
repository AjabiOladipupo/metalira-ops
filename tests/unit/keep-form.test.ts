/**
 * Slice 12.8 (docs/PHASE_12.md "What a refused form keeps"). React resets a form after its action, so
 * ticks and choices were lost on screen, and from the next save, once a form was refused.
 * - The helper: a refusal or a preview keeps everything but a password; a save resets the form but for
 *   the choices a component holds itself.
 * - Every form in the app: one whose action answers through useActionState has the helper, and every
 *   choice held in state is marked for it.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import type { FormEvent } from "react";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { keepForm, nextFormKey, type FormAnswer } from "@/lib/keep-form";

class Control {
  dataset: Record<string, string> = {};
}
class Input extends Control {
  constructor(
    public type: string,
    public value: string,
    public defaultValue: string,
    public checked = false,
    public defaultChecked = false,
    kept = false,
  ) {
    super();
    if (kept) this.dataset.kept = "";
  }
}
class Select extends Control {
  constructor(
    public options: { selected: boolean; defaultSelected: boolean }[],
    kept: boolean,
  ) {
    super();
    if (kept) this.dataset.kept = "";
  }
}

beforeEach(() => {
  vi.stubGlobal("HTMLElement", Control);
  vi.stubGlobal("HTMLInputElement", Input);
  vi.stubGlobal("HTMLSelectElement", Select);
  vi.stubGlobal("HTMLTextAreaElement", class extends Control {});
});
afterEach(() => vi.unstubAllGlobals());

/** Runs the handler as React's reset does; true when the reset was stopped. */
function reset(answer: FormAnswer, elements: Control[], inner = false): boolean {
  const form = { elements };
  const preventDefault = vi.fn();
  keepForm(answer)({
    currentTarget: form,
    target: inner ? {} : form,
    preventDefault,
  } as unknown as FormEvent<HTMLFormElement>);
  return preventDefault.mock.calls.length > 0;
}

describe("keepForm", () => {
  it("keeps everything after a refusal, and clears a password", () => {
    const tick = new Input("checkbox", "6", "6", true, false);
    const secret = new Input("password", "typed", "");
    expect(reset({ ok: false }, [tick, secret])).toBe(true);
    expect(tick).toMatchObject({ checked: true, defaultChecked: false });
    expect(secret.value).toBe("");
    // An answer with no `ok` only ever says no.
    expect(reset({ formError: "Choose a site." }, [])).toBe(true);
  });

  it("keeps everything while a preview waits to be confirmed", () => {
    expect(reset({ ok: true, preview: { summary: "3 people" } } as FormAnswer, [])).toBe(true);
    expect(reset({ ok: true, effect: {} } as FormAnswer, [])).toBe(true);
    expect(reset({ ok: true, preview: undefined } as FormAnswer, [])).toBe(false);
  });

  it("resets once saved, but for the choices a component holds", () => {
    const held = new Input("checkbox", "on", "on", true, false, true);
    const loose = new Input("checkbox", "on", "on", true, false);
    const text = new Input("number", "12", "8", false, false, true);
    const select = new Select(
      [
        { selected: false, defaultSelected: true },
        { selected: true, defaultSelected: false },
      ],
      true,
    );
    expect(reset({ ok: true }, [held, loose, text, select])).toBe(false);
    expect(held.defaultChecked).toBe(true);
    expect(loose.defaultChecked).toBe(false);
    expect(text.defaultValue).toBe("12");
    expect(select.options.map((o) => o.defaultSelected)).toEqual([false, true]);
  });

  it("leaves a form inside another alone", () => {
    expect(reset({ ok: false }, [], true)).toBe(false);
  });
});

describe("nextFormKey", () => {
  it("follows saved values, stays still through refusals, and moves once saved", () => {
    const start = { key: "a", saves: 0, kept: false };
    expect(nextFormKey(start, null, "a")).toBe(start);
    expect(nextFormKey(start, null, "b").key).toBe("b");
    const refused = nextFormKey(start, { ok: false }, "typed");
    expect(refused).toEqual({ key: "a", saves: 0, kept: true });
    expect(nextFormKey(refused, { ok: false }, "typed again")).toBe(refused);
    expect(nextFormKey(refused, { ok: true }, "a")).toEqual({ key: "a", saves: 1, kept: false });
  });
});

const ROOT = join(__dirname, "..", "..");

/** Forms whose action answers elsewhere: a button or a removal with nothing to choose. */
const NOTHING_TO_KEEP = new Set([
  // One button each; the answer shows on the board, and the sheet closes or stays as it was.
  "src/app/app/roster/_components/roster-board.tsx",
]);

function tsxFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((f) =>
    f.isDirectory()
      ? tsxFiles(`${dir}/${f.name}`)
      : f.name.endsWith(".tsx")
        ? [`${dir}/${f.name}`]
        : [],
  );
}

describe("every form in the app", () => {
  const bareForms: string[] = [];
  const bareChoices: string[] = [];
  const movingKeys: string[] = [];
  let forms = 0;
  for (const file of tsxFiles("src")) {
    const source = readFileSync(join(ROOT, file), "utf8");
    if (!/<(form|input|select|textarea)\b/.test(source)) continue;
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const answers = /useActionState/.test(source);
    const visit = (node: ts.Node): void => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText();
        const attr = new Map(
          node.attributes.properties
            .filter(ts.isJsxAttribute)
            .map((a) => [a.name.getText(), a.initializer?.getText() ?? ""] as const),
        );
        const at = `${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
        const action = attr.get("action");
        if (tag === "form" && answers && action?.startsWith("{") && !NOTHING_TO_KEEP.has(file)) {
          forms += 1;
          const plainButton = /^\{(signOut|adminSignOut)/.test(action);
          if (!plainButton && !attr.get("onReset")?.includes("keepForm(")) bareForms.push(at);
        }
        const held =
          (tag === "input" && attr.has("checked")) ||
          (tag === "select" && attr.has("value")) ||
          ((tag === "input" || tag === "textarea") && attr.has("value") && attr.has("onChange"));
        if (held && !attr.has("data-kept")) bareChoices.push(at);
        const key = attr.get("key") ?? "";
        if (
          answers &&
          /^(form|div)$/.test(tag) &&
          /JSON\.stringify\((state|typed|defaults)\b/.test(key)
        )
          movingKeys.push(at);
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }

  it("keeps what was entered after a refusal", () => {
    expect(forms).toBeGreaterThan(250);
    expect(bareForms, "add onReset={keepForm(state)}").toEqual([]);
  });

  it("marks each choice a component holds", () => {
    expect(bareChoices, "add data-kept").toEqual([]);
  });

  it("isn't drawn again by a refusal", () => {
    expect(movingKeys, "use useFormKey(state, …)").toEqual([]);
  });
});
