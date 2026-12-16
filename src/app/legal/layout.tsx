import { ENTRY_FRAME, EntryBackdrop } from "@/components/effects/entry-frame";
import { SiteFooter } from "@/components/marketing/site-footer";
import { SiteHeader } from "@/components/marketing/site-header";

/**
 * The public legal pages (slice 9.3): the Worker Privacy Notice and the DPA. No session. Slice
 * LP.2: the entry pages' backdrop and glow; the text itself stays on the plain page.
 */
export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-glow
      className={`${ENTRY_FRAME} flex min-h-dvh flex-col bg-background text-foreground`}
    >
      <EntryBackdrop />
      <SiteHeader />
      <main className="flex flex-1 flex-col">{children}</main>
      <SiteFooter />
    </div>
  );
}
