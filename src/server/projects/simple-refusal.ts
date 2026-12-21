import { refusalText } from "@/lib/refusals";
import { MutationError } from "@/server/identity/mutate";

/**
 * Slice PJ.S: the MLJS refusals in plain English, for every project error mapper (an Advanced
 * write while the company uses Simple is refused in the database, MLJS1). Its own module, so the
 * mappers and src/server/projects/simple.ts don't import each other.
 * Slice 11.0: the words are in src/lib/refusals.ts.
 */

export const SIMPLE_REFUSAL = refusalText("MLJS1") ?? "This is part of Advanced project tools.";

/** Throws the plain refusal for an MLJS code; returns for any other code. */
export function simpleRefusal(error: { code: string; message: string }): void {
  const plain = refusalText(error.code);
  if (!plain) return;
  if (error.code === "MLJS1" || error.code === "MLJS0" || error.code === "MLJS4") {
    throw new MutationError("forbidden", plain);
  }
  if (error.code === "MLJS2" || error.code === "MLJS3") {
    throw new MutationError("invalid", plain);
  }
}
