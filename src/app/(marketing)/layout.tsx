import { MarketingEffects } from "@/components/marketing/effects";
import { Intro } from "@/components/marketing/intro";
import { SiteFooter } from "@/components/marketing/site-footer";
import { SiteHeader } from "@/components/marketing/site-header";

import "./marketing.css";

/**
 * Public marketing pages: the landing page and the role pages. Static, no session. `mkt` scopes
 * the marketing-only look (slice LP.1, marketing.css): glass, soft shadows, shaded figures and
 * motion. The loading screen and the pointer effects are layers over the server-rendered page.
 */
export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mkt flex min-h-dvh flex-col bg-background text-foreground">
      <Intro />
      <SiteHeader />
      <main className="flex flex-1 flex-col">{children}</main>
      <SiteFooter />
      <MarketingEffects />
    </div>
  );
}
