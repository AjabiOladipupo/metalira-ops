import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The `lira` audit channel (docs/LIRA.md "Audit channel", slice L2.2). While a confirmed Lira
 * card runs, every Supabase client the server makes (the person's own and, for invoice drafts,
 * the secret-key one) sends the card's arm token in this header, and the database labels the
 * audit rows `lira` while that card is armed (private.audit_log_set_channel). The arm token is
 * made on the server for each Confirm and never sent to the browser.
 *
 * A label only: it never decides a permission.
 */
export const LIRA_CARD_HEADER = "x-metalira-lira-card";

const scope = new AsyncLocalStorage<string>();

/** Runs `fn` with the card's arm token on every Supabase request it makes. */
export function runWithLiraCard<T>(armToken: string, fn: () => Promise<T>): Promise<T> {
  return scope.run(armToken, fn);
}

/** The header for the running card, or nothing outside one. */
export function liraCardHeaders(): Record<string, string> {
  const token = scope.getStore();
  return token ? { [LIRA_CARD_HEADER]: token } : {};
}
