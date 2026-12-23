import { useState, type FormEvent } from "react";

/**
 * What a person typed or ticked stays after a refusal (slice 12.8, docs/PHASE_12.md "What a refused
 * form keeps").
 *
 * React resets a form once its action is done, refused or not. A reset puts every box back to how it
 * was first drawn, so a Saturday ticked, a branch chosen or a tick taken off was gone on screen, and the
 * next save sent the old choice. React's own state still held the new one, so nothing said so.
 *
 *   const [state, action] = useActionState(saveThing, null);
 *   <form action={action} onReset={keepForm(state)}>
 *
 * - Refused, or only a preview to confirm: nothing is reset. A password is cleared, as before.
 * - Saved: the form is reset, except the choices a component holds in its own state. Those are marked
 *   `data-kept` (Field and SelectField do it themselves when given `value`), and stay as drawn.
 *
 * - A form drawn again by a `key` made from its answer would lose what the answer doesn't hold (a list of
 *   ticks holds only its last). `useFormKey` keeps the key still until something is saved.
 *
 * tests/unit/keep-form.test.ts fails for a form or a held choice without them.
 */

/** What an action gave back: any of the app's form states. One with no `ok` only ever says no. */
export type FormAnswer = { ok?: boolean; formError?: string } | null | undefined;

/** Refused, or a first press that only shows what would change (`preview`, or attendance's `effect`). */
function keepsAll(answer: FormAnswer): boolean {
  if (!answer) return false;
  if (!answer.ok) return true;
  const { preview, effect } = answer as { preview?: unknown; effect?: unknown };
  return Boolean(preview ?? effect);
}

/** The `onReset` of a form whose action gave back `answer`. */
export function keepForm(answer: FormAnswer) {
  return (event: FormEvent<HTMLFormElement>): void => {
    const form = event.currentTarget;
    if (event.target !== form) return;
    const keepAll = keepsAll(answer);
    if (keepAll) event.preventDefault();
    for (const el of Array.from(form.elements)) {
      if (keepAll) {
        if (el instanceof HTMLInputElement && el.type === "password") el.value = el.defaultValue;
      } else if (el instanceof HTMLElement && el.dataset.kept !== undefined) {
        asDrawn(el);
      }
    }
  };
}

type HeldKey = { key: string; saves: number; kept: boolean };

/** What `useFormKey` holds next. The same object when nothing changes. */
export function nextFormKey(held: HeldKey, answer: FormAnswer, key: string): HeldKey {
  if (keepsAll(answer)) return held.kept ? held : { ...held, kept: true };
  if (held.kept) return { key, saves: held.saves + 1, kept: false };
  return held.key === key ? held : { ...held, key };
}

/**
 * The `key` of a form (or the part of one) that is drawn afresh from saved values: `key` follows the
 * saved values, stays still while a refusal or a preview is on screen, and moves on once saved.
 */
export function useFormKey(answer: FormAnswer, key: string): string {
  const [held, setHeld] = useState<HeldKey>({ key, saves: 0, kept: false });
  const next = nextFormKey(held, answer, key);
  if (next !== held) setHeld(next);
  return `${next.saves}:${next.key}`;
}

/** Makes what a control shows now what a reset puts back. */
function asDrawn(el: HTMLElement): void {
  if (el instanceof HTMLSelectElement) {
    for (const option of Array.from(el.options)) option.defaultSelected = option.selected;
  } else if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
    el.defaultChecked = el.checked;
  } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    el.defaultValue = el.value;
  }
}
