/** How a contract is charged, as the "How the client pays" choice names it (slice 13.7). */
export function payWayOf(
  type: string,
  posts: readonly { unit: string }[],
): "month" | "shift" | "hour" | "visit" | "mixed" {
  if (type === "fixed_monthly") return "month";
  const units = new Set(posts.map((p) => p.unit));
  const [only] = units;
  if (units.size !== 1) return "mixed";
  return only === "hour" || only === "visit" ? only : "shift";
}
