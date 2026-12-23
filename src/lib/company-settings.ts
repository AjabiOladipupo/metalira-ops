/**
 * Slice 13.6: Settings > Company details became four pages. Isomorphic: the tabs, the Settings cards and
 * the old address read it.
 */
export const COMPANY_SETTINGS = [
  { href: "/app/settings/company", label: "Company details" },
  { href: "/app/settings/app", label: "App and features" },
  { href: "/app/settings/attendance-rules", label: "Attendance" },
  { href: "/app/settings/lira", label: "Lira" },
] as const;

/** Where each #part of the old Company page is now. The parts not listed never moved. */
const MOVED: ReadonlyMap<string, string> = new Map([
  ["modules", "/app/settings/app"],
  ["personal-files", "/app/settings/app"],
  ["words", "/app/settings/app"],
  ["app-mode", "/app/settings/app"],
  ["project-tools", "/app/settings/app"],
  ["team-chat", "/app/settings/app"],
  ["morning-brief", "/app/settings/app"],
  ["attendance", "/app/settings/attendance-rules"],
  ["lira", "/app/settings/lira"],
]);

/**
 * The address `/app/settings/company<hash>` opens now, or null when that part is still there. The
 * browser never sends the part after "#" to the server, so the page itself asks this.
 */
export function movedCompanyPart(hash: string): string | null {
  const part = hash.replace(/^#/, "");
  const page = MOVED.get(part);
  return page ? `${page}#${part}` : null;
}
