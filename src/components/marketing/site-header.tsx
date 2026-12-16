import Link from "next/link";

import { Logo, LogoMark } from "@/components/logo";
import { ThemeButton } from "@/components/theme/theme-button";
import { cn } from "@/lib/utils";

import { ForMenu } from "./for-menu";
import { MobileMenu } from "./mobile-menu";
import { CtaLink, navLinkClass, SECTION_LINKS } from "./primitives";
import { ROLES } from "./roles";

const roleLinks = ROLES.map(({ href, nav }) => ({ href, nav }));

/**
 * Landing header (docs/design/prototype/Landing.dc.html): logo, section links, the "For" menu,
 * Sign in and Start setup. Below 1024px the links fold into the menu button. Sticky and frosted
 * (slice LP.1: white, black and grey glass; solid where the browser can't blur).
 */
export function SiteHeader() {
  return (
    <header className="glass-header sticky top-0 z-40 border-b border-line">
      <div className="mx-auto flex max-w-[1200px] items-center gap-3 px-4 py-4 lg:gap-6 lg:px-6">
        <Link href="/" aria-label="Metalira Ops home" className="shrink-0 no-underline">
          {/* Below 400px the wordmark leaves no room for Start setup, theme and menu. */}
          <LogoMark size={28} className="text-foreground min-[400px]:hidden" />
          <Logo size={28} className="max-[399px]:hidden" />
        </Link>
        <nav aria-label="Site" className="hidden flex-1 items-center gap-6 lg:flex">
          {SECTION_LINKS.map((link) => (
            <Link key={link.href} href={link.href} className={navLinkClass}>
              {link.label}
            </Link>
          ))}
          <ForMenu roles={roleLinks} />
        </nav>
        <div className="ml-auto flex items-center gap-2 lg:ml-0 lg:gap-6">
          <Link href="/sign-in" className={cn(navLinkClass, "hidden lg:inline")}>
            Sign in
          </Link>
          <CtaLink href="/sign-up" className="h-11 px-3 sm:px-4">
            Start setup
          </CtaLink>
          <span className="flex items-center lg:-mx-3">
            <ThemeButton />
            <MobileMenu roles={roleLinks} className="lg:hidden" />
          </span>
        </div>
      </div>
    </header>
  );
}
