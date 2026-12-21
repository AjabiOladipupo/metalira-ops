import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import type { Modules } from "@/lib/modules";
import { NAV, findNavItem, homeCopy } from "@/lib/nav";

/**
 * Holding page for a route whose feature arrives in a later phase. Copy lives in src/lib/nav.ts.
 * Home passes the company's `modules`, so its copy never points at a part that is switched off.
 * On Home the header sits on a glass panel with roster dots under a cursor glow (slice LP.2).
 */
export function PlaceholderPage({
  href,
  modules,
  billing = true,
  showEmpty = true,
}: {
  href: string;
  modules?: Modules;
  /** Home: false when the company has Clients and billing off (slice 12.0). */
  billing?: boolean;
  /** False on Home, which shows its own "Needs you today" list below the header (slice 11.1). */
  showEmpty?: boolean;
}) {
  const navItem = findNavItem(href);
  const item = href === "/app" && modules ? { ...navItem, ...homeCopy(modules, billing) } : navItem;
  const group = NAV.find((g) => g.items.includes(navItem))?.label ?? undefined;

  const header = (
    <PageHeader
      // The dashboard is home: no arrow there.
      back={href === "/app" ? undefined : { href: "/app", label: "dashboard" }}
      eyebrow={group && group !== item.label ? group : undefined}
      title={item.label}
      description={item.description}
    />
  );

  return (
    <>
      {href === "/app" ? (
        <div
          data-glow
          data-no-fx
          data-testid="home-header"
          className="fx-frost relative isolate overflow-hidden rounded-xl border border-line px-5 py-6 md:px-8 md:py-8"
        >
          <div aria-hidden="true" className="cursor-glow -z-10">
            <div className="dot-field absolute inset-0" />
          </div>
          <div aria-hidden="true" className="dot-field absolute inset-0 -z-20 opacity-60" />
          {header}
        </div>
      ) : (
        header
      )}
      {showEmpty ? <EmptyState message={item.empty} /> : null}
    </>
  );
}
