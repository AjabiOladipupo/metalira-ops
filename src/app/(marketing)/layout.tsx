import { Effects } from "@/components/effects/effects";
import { Intro } from "@/components/effects/intro";
import { SiteFooter } from "@/components/marketing/site-footer";
import { SiteHeader } from "@/components/marketing/site-header";

import "./marketing.css";

/**
 * Public marketing pages: the landing page and the role pages. Static, no session. `mkt` scopes
 * the landing's own motion (slice LP.1, marketing.css); the shared look (glass, soft shadows,
 * shaded figures, the pointer layer) is src/app/effects.css and `Effects` (slice LP.2). The
 * loading screen is a layer over the server-rendered page; each page mounts `MarketingEffects`
 * last, so it only touches the page once the page has hydrated.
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
