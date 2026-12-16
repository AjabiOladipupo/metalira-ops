import { ENTRY_FRAME, EntryBackdrop } from "@/components/effects/entry-frame";
import { LogoMark } from "@/components/logo";
import { cn } from "@/lib/utils";
import { ThemeButton } from "@/components/theme/theme-button";

/**
 * Slice AP.1: sign-in, code and join pages of the admin portal: one narrow column. Slice LP.2:
 * roster dots and a cursor glow behind, the column on a glass card.
 */
export default function AdminEntryLayout({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-glow
      className={cn(
        ENTRY_FRAME,
        "flex min-h-dvh flex-col items-center bg-background px-4 pt-10 pb-14 text-foreground sm:pt-16",
      )}
    >
      <EntryBackdrop />
      <ThemeButton className="absolute top-3 right-3 sm:top-4 sm:right-4" />
      <div className="flex w-full max-w-[420px] flex-col gap-6">
        <div className="flex items-center gap-2.5">
          <LogoMark />
          <span className="type-label text-fg-muted">Metalira admin</span>
        </div>
        <div className="glass flex flex-col gap-6 rounded-xl p-5 sm:p-8">{children}</div>
      </div>
    </div>
  );
}
