import { refusalText } from "@/lib/refusals";

/**
 * Slice 11.13 (R18): a screen where a person fixes a mistake opens with three plain lines before
 * its form: what happened (the state now, in words), what this changes (amounts first, who is
 * affected, what stays as it is) and the one next step (the button). `notes` lists the refusals
 * the page already knows can come ("Likely to be refused when ..."), worded by 11.0's map.
 *
 * The builders in this folder are pure. They take figures the page has already loaded from the
 * existing queries and engines and only put them into words: they work out no money of their
 * own, so what a line says is what the action uses.
 */
export interface CorrectionExplainer {
  /** The current state, in words. */
  happened: string;
  /** Amounts first, who is affected, what stays as it is: one sentence each. */
  changes: readonly string[];
  /** The one next step, naming the button. */
  next: string;
  /** Refusals the page already knows can happen, from the central map. Often empty. */
  notes?: readonly string[];
}

/**
 * The refusal words for a code, from 11.0's map. Throws for a code the map doesn't know, so a
 * typo fails a unit test instead of printing nothing.
 */
export function refusalNote(code: string): string {
  const text = refusalText(code);
  if (!text) throw new Error(`No refusal text for ${code}.`);
  return text;
}
