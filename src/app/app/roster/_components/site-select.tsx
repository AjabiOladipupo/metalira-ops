"use client";

import { useSay } from "@/components/words";
import { useRouter } from "next/navigation";

/**
 * The site picker in the roster header: changing it opens that site's roster for the week. Offices
 * and clients' sites are grouped (slice HO.2) when both are listed.
 */
export function SiteSelect({
  groups,
  value,
  week,
}: {
  groups: { label: string; sites: { id: string; label: string }[] }[];
  value: string;
  week: string;
}) {
  const say = useSay();
  const router = useRouter();
  const grouped = groups.length > 1;
  return (
    <label className="flex max-w-full min-w-0">
      <span className="sr-only">{say("{Site}")}</span>
      <select
        data-kept
        value={value}
        onChange={(e) => router.push(`/app/roster?site=${e.target.value}&week=${week}`)}
        className="h-10 max-w-full min-w-0 rounded-lg border border-line bg-background px-3 text-sm font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
      >
        {groups.map((group) =>
          grouped ? (
            <optgroup key={group.label} label={group.label}>
              {group.sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </optgroup>
          ) : (
            group.sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))
          ),
        )}
      </select>
    </label>
  );
}
