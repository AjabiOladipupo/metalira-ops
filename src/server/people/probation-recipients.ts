const MAX_RECIPIENTS = 5;

/**
 * Who gets a probation reminder (slice L2.18): the company's HR (members holding the hr pack who
 * aren't super admins), else its owners and super admins; never the employee's own login; at
 * most 5. Pure, so the unit test pins it.
 */
export function pickProbationRecipients(
  members: readonly { userId: string; packs: readonly string[]; workerId: string | null }[],
  workerId: string,
): string[] {
  const others = members.filter((m) => m.workerId !== workerId);
  let users = others.filter((m) => m.packs.includes("hr") && !m.packs.includes("super_admin"));
  if (users.length === 0) {
    users = others.filter((m) => m.packs.includes("owner") || m.packs.includes("super_admin"));
  }
  return [...new Set(users.map((m) => m.userId))].slice(0, MAX_RECIPIENTS);
}
