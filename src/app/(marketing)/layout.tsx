import { Intro } from "@/components/effects/intro";
import { SiteFooter } from "@/components/marketing/site-footer";
import { SiteHeader } from "@/components/marketing/site-header";

import "./marketing.css";

/**
 * Public marketing pages: the landing page and the role pages. Static, no session. `mkt` scopes
 * their own look (slices LP.4 and LP.5, marketing.css): no glass, tilt or pointer layer, which
 * are the app's (src/app/effects.css). The loading screen is a layer over the server-rendered
 * page.
 */
export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mkt flex min-h-dvh flex-col bg-background text-foreground">
      <Intro />
      <SiteHeader />
      <main className="flex flex-1 flex-col">{children}</main>
      <SiteFooter />
    </div>
  );
}
