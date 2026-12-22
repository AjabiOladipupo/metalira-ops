import type { Say } from "@/lib/words";
import type { RosterSite } from "@/server/workforce/roster-data";

/**
 * The line above a roster's title: "Apapa Warehouse 1 · Dangote Cement" for a client's site,
 * "Head office · Your office" for one of the company's offices (slice HO.2).
 */
export function rosterEyebrow(
  site: Pick<RosterSite, "name" | "clientName" | "kind">,
  say: Say,
): string {
  if (site.kind === "office") return say`${site.name} · Your {office}`;
  return `${site.name}${site.clientName ? ` · ${site.clientName}` : ""}`;
}

/** The site picker's groups: offices first ("Your office"), then clients' sites. */
export function siteGroups(
  sites: readonly Pick<RosterSite, "id" | "name" | "archived" | "kind">[],
  say: Say,
): { label: string; sites: { id: string; label: string }[] }[] {
  const option = (s: (typeof sites)[number]) => ({
    id: s.id,
    label: `${s.name}${s.archived ? " (archived)" : ""}`,
  });
  const offices = sites.filter((s) => s.kind === "office").map(option);
  const clients = sites.filter((s) => s.kind !== "office").map(option);
  return [
    ...(offices.length
      ? [
          {
            label: offices.length === 1 ? say("Your {office}") : say("Your {offices}"),
            sites: offices,
          },
        ]
      : []),
    ...(clients.length ? [{ label: "Clients' sites", sites: clients }] : []),
  ];
}
