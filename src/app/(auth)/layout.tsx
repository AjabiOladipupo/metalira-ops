import Link from "next/link";

import { ENTRY_FRAME, EntryBackdrop } from "@/components/effects/entry-frame";
import { Illustration } from "@/components/illustration";
import { Logo } from "@/components/logo";
import { cn } from "@/lib/utils";
import { ThemeButton } from "@/components/theme/theme-button";

const TOOLS = [
  { name: "Workforce Ops", body: "Rosters, clock-in, timesheets, leave and payroll." },
  { name: "Business Ops", body: "Clients, contracts, invoices and collections." },
  { name: "Revenue Layer", body: "Labour, contribution and true margin on every shift." },
];

/**
 * Split layout from the Setup board: grey aside with the logo, white main with the form.
 * The aside wraps above the form on small screens and keeps only the logo there. The theme
 * switcher sits top right; each page puts its own back arrow above its heading.
 * `content-start` keeps the wrapped logo band to its own height on phones (a wrapping flex row
 * otherwise shares the spare page height between its lines); once the aside and the form fit
 * side by side (260 + 640px) the row stretches again so the aside runs full height.
 *
 * Slice LP.2: the landing's look. Roster dots and a cursor glow behind, the aside as frosted
 * glass with a shaded figure on large screens (it steps aside when the page shows its own
 * scene, as sign-up does), and the form on a glass card.
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-glow
      className={cn(
        ENTRY_FRAME,
        "flex min-h-dvh flex-wrap content-start bg-background text-foreground min-[900px]:content-stretch",
      )}
    >
      <EntryBackdrop />
      <ThemeButton className="absolute top-3 right-3 sm:top-4 sm:right-4" />
      <aside className="glass-header flex flex-[1_1_260px] flex-col gap-6 border-line px-4 py-6 min-[900px]:border-r sm:px-5 lg:max-w-[420px] lg:px-8 lg:py-10">
        <Link
          href="/"
          aria-label="Metalira Ops home"
          className="self-start text-foreground no-underline"
        >
          <Logo />
        </Link>
        <div className="hidden flex-col gap-1 sm:flex">
          <span className="type-label text-fg-muted">Workforce and business operations</span>
          <span className="type-h3 font-bold">Your people, pay and business in one place.</span>
        </div>
        <ul className="m-0 hidden list-none flex-col gap-4 p-0 sm:flex">
          {TOOLS.map((tool) => (
            <li key={tool.name} className="flex flex-col gap-0.5">
              <span className="text-sm font-semibold">{tool.name}</span>
              <span className="text-[13px] text-fg-muted">{tool.body}</span>
            </li>
          ))}
        </ul>
        <div className="mt-auto hidden flex-col gap-6 sm:flex">
          <div className="fx-side-figure hidden justify-center lg:flex">
            <Illustration name="welcome" size="onboarding" variant="shaded" decorative />
          </div>
          <p className="m-0 text-[13px] text-fg-muted">
            Clients pay into accounts you own. Metalira never holds the money.
          </p>
        </div>
      </aside>
      <main className="flex min-w-0 flex-[999_1_640px] flex-col px-4 pt-8 pb-14 sm:px-12 sm:pt-10 lg:justify-center">
        <div className="glass flex w-full max-w-[440px] flex-col gap-6 rounded-xl p-5 sm:p-8 xl:has-[[data-auth-wide]]:max-w-[720px]">
          {children}
        </div>
      </main>
    </div>
  );
}
