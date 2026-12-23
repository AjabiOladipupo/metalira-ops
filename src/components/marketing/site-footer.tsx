import Link from "next/link";

import { Logo } from "@/components/logo";
import { ThemeToggle } from "@/components/theme/theme-toggle";

import { Container } from "./primitives";
import { ROLES } from "./roles";

/** The public legal pages (owner, 12 Dec 2026: privacy links in the footer). */
export const LEGAL_LINKS = [
  { href: "/legal/worker-privacy", label: "Worker privacy notice" },
  { href: "/legal/dpa", label: "Data processing agreement" },
] as const;

/** The product links: the header's own routes. */
export const PRODUCT_LINKS = [
  { href: "/#lira", label: "Lira" },
  { href: "/sign-in", label: "Sign in" },
  { href: "/sign-up", label: "Start setup" },
] as const;

/** Footer columns, in order (slice LP.1). */
export const FOOTER_COLUMNS = [
  { title: "Who it's for", links: ROLES.map((role) => ({ href: role.href, label: role.nav })) },
  { title: "Product", links: PRODUCT_LINKS },
  { title: "Legal", links: LEGAL_LINKS },
] as const;

const linkClass =
  "inline-flex min-h-11 items-center rounded-md text-[15px] text-fg-muted no-underline underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:text-foreground";

/**
 * Columns on desktop, stacked on phones (slice LP.1): who it's for, product, legal, and the brand
 * block with the company line and the theme choice. Every link is a 44px tap target.
 */
export function SiteFooter() {
  return (
    <footer data-sticky-start-hide className="border-t border-line bg-surface/60">
      <Container className="grid gap-10 py-12 lg:grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(0,1fr))] lg:gap-8 lg:py-16">
        <div className="flex flex-col items-start gap-4">
          <Link
            href="/"
            aria-label="Metalira Ops home"
            className="inline-flex min-h-11 items-center no-underline"
          >
            <Logo size={28} />
          </Link>
          <p className="m-0 max-w-[320px] text-[15px] leading-normal text-fg-muted">
            Metalira Ops is a product of Meta Lira Technology LTD, Lagos.
          </p>
          <ThemeToggle />
        </div>
        <div className="grid gap-8 sm:grid-cols-3 lg:contents">
          {FOOTER_COLUMNS.map((column) => (
            <nav
              key={column.title}
              aria-label={column.title}
              data-testid="footer-column"
              className="flex flex-col gap-2"
            >
              <h2 className="m-0 mb-1 text-[15px] font-semibold">{column.title}</h2>
              <ul className="m-0 flex list-none flex-col p-0">
                {column.links.map((link) => (
                  <li key={link.href}>
                    <Link href={link.href} className={linkClass}>
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </Container>
    </footer>
  );
}
