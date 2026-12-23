import { Effects } from "@/components/effects/effects";
import { Intro } from "@/components/effects/intro";
import { SiteFooter } from "@/components/marketing/site-footer";
import { SiteHeader } from "@/components/marketing/site-header";

import "./marketing.css";

/**
 * Public marketing pages: the landing page and the role pages. Static, no session. `mkt` scopes
 * the landing's own look (slice LP.4, marketing.css); the shared look (glass, soft shadows, the
 * pointer layer), which the role pages still use, is src/app/effects.css and `Effects` (slice
 * LP.2). The loading screen is a layer over the server-rendered page.
 */
export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mkt flex min-h-dvh flex-col bg-background text-foreground">
      <Intro />
      <SiteHeader />
      <main className="flex flex-1 flex-col">{children}</main>
      <SiteFooter />
      <Effects />
    </div>
  );
}
