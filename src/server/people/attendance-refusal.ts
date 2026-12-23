import "server-only";

import { MutationError } from "@/server/identity/mutate";

/**
 * The database's refusals about who clocks in (slice 12.9). They name the people and days, which
 * the shared words (src/lib/refusals.ts) can't, so every route that can meet one shows the
 * database's own sentence (and MLOR7, moving oneself to or from a place on the rota): moving someone, their category, office or pay, a department, an import.
 */
const FORBIDDEN = new Set(["MLTG0", "MLTG5", "MLTG6", "MLTG7", "MLOR7"]);

export function attendanceRefusal(error: {
  code?: string | null;
  message: string;
}): MutationError | null {
  if (!error.code || !/^(MLTG[0-9AB]|MLOR7)$/.test(error.code)) return null;
  return new MutationError(
    FORBIDDEN.has(error.code) ? "forbidden" : "invalid",
    error.message,
    {},
    { cause: error },
  );
}

/** Throws it when it is one; anything else is left to the caller. */
export function throwAttendanceRefusal(error: { code?: string | null; message: string }): void {
  const refusal = attendanceRefusal(error);
  if (refusal) throw refusal;
}
