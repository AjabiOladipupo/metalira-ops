import { HELP_SCREENS } from "./screens.generated";

/**
 * The help page that explains the manager screen at `pathname` (slice 11.4), or null. A screen
 * pattern matches a path with the same number of segments, `[name]` matching any one segment;
 * a fixed segment wins over `[name]` (`/app/invoices/new-deposit` before `/app/invoices/[id]`).
 * Only these small rows ship to the browser, never the pages' text.
 */
export function helpForPath(pathname: string): { slug: string; title: string } | null {
  const path = pathname.split("/").filter(Boolean);
  let best: { slug: string; title: string; fixed: number } | null = null;
  for (const row of HELP_SCREENS) {
    const pattern = row.screen.split("/").filter(Boolean);
    if (pattern.length !== path.length) continue;
    let fixed = 0;
    const ok = pattern.every((part, i) => {
      if (/^\[[a-zA-Z]+\]$/.test(part)) return (path[i] ?? "") !== "";
      fixed += 1;
      return part === path[i];
    });
    if (ok && (!best || fixed > best.fixed)) best = { slug: row.slug, title: row.title, fixed };
  }
  return best ? { slug: best.slug, title: best.title } : null;
}

/**
 * The title of the manager help page `slug`, or null when no page by that name explains a screen
 * (slice 11.3). Reads only the small screens file, so a client component may call it without
 * shipping the pages' text.
 */
export function helpTitleForSlug(slug: string): string | null {
  return HELP_SCREENS.find((row) => row.slug === slug)?.title ?? null;
}
