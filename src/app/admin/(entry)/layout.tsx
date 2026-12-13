import { LogoMark } from "@/components/logo";
import { ThemeButton } from "@/components/theme/theme-button";

/** Slice AP.1: sign-in, code and join pages of the admin portal: one narrow column. */
export default function AdminEntryLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-dvh flex-col items-center bg-background px-4 pt-10 pb-14 text-foreground sm:pt-16">
      <ThemeButton className="absolute top-3 right-3 sm:top-4 sm:right-4" />
      <div className="flex w-full max-w-[420px] flex-col gap-6">
        <div className="flex items-center gap-2.5">
          <LogoMark />
          <span className="type-label text-fg-muted">Metalira admin</span>
        </div>
        {children}
      </div>
    </div>
  );
}
