/**
 * Finding one client by the name the person typed (L2.10 reads that take a client). Names are
 * compared as typed (case and outer spaces aside) first, then with case, spacing and punctuation
 * dropped (as Lira's cards do). An exact match wins;
 * otherwise one client whose name contains what was typed; otherwise nothing, with the names it
 * could be so Lira can ask which. Never an id from the model.
 */

/** A name with case, spacing and punctuation dropped. */
export function nameKey(name: string): string {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export type ClientMatch =
  | { status: "found"; id: string; name: string }
  | { status: "none" }
  | { status: "several"; names: string[] };

/** At most this many look-alike names are offered back. */
export const MATCH_NAMES = 5;

export function matchClient(
  typed: string,
  clients: readonly { id: string; name: string }[],
): ClientMatch {
  const key = nameKey(typed);
  if (key.length === 0) return { status: "none" };
  // First the name exactly as typed (case and outer spaces aside): "A.B.C Ltd" picks itself even
  // when "ABC Ltd" folds to the same key.
  const plain = typed.trim().toLowerCase();
  const same = clients.filter((c) => c.name.trim().toLowerCase() === plain);
  if (same.length === 1) return { status: "found", id: same[0]!.id, name: same[0]!.name };
  const exact = clients.filter((c) => nameKey(c.name) === key);
  if (exact.length === 1) return { status: "found", id: exact[0]!.id, name: exact[0]!.name };
  if (exact.length > 1) {
    return { status: "several", names: exact.slice(0, MATCH_NAMES).map((c) => c.name) };
  }
  // At least 3 characters before a partial match ("Coastline" for "Coastline Logistics").
  if (key.length < 3) return { status: "none" };
  const partial = clients.filter((c) => nameKey(c.name).includes(key));
  if (partial.length === 1) return { status: "found", id: partial[0]!.id, name: partial[0]!.name };
  if (partial.length > 1) {
    return {
      status: "several",
      names: partial
        .map((c) => c.name)
        .sort((a, b) => a.localeCompare(b, "en"))
        .slice(0, MATCH_NAMES),
    };
  }
  return { status: "none" };
}
