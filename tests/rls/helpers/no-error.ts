/**
 * Throws when a Supabase call failed. Used by seeding helpers shared with Playwright, which
 * can't import Vitest's `expect` (slice 6.9).
 */
export function noError(error: { code?: string; message: string } | null, what: string): void {
  if (error) throw new Error(`${what}: ${error.code ?? ""} ${error.message}`);
}
