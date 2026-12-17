import { MutationError } from "@/server/identity/mutate";

/**
 * Slice PJ.S: the MLJS refusals in plain English, for every project error mapper (an Advanced
 * write while the company uses Simple is refused in the database, MLJS1). Its own module, so the
 * mappers and src/server/projects/simple.ts don't import each other.
 */

export const SIMPLE_REFUSAL =
  "This is part of Advanced project tools. An owner or a super admin can turn them on in Settings, Company.";

/** Throws the plain refusal for an MLJS code; returns for any other code. */
export function simpleRefusal(error: { code: string; message: string }): void {
  if (error.code === "MLJS1") throw new MutationError("forbidden", SIMPLE_REFUSAL);
  if (error.code === "MLJS0" || error.code === "MLJS4") {
    throw new MutationError("forbidden", error.message);
  }
  if (error.code === "MLJS2" || error.code === "MLJS3") {
    throw new MutationError("invalid", error.message);
  }
}
