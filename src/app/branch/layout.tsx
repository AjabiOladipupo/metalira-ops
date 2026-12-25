import type { Metadata } from "next";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { BRANCH_HOME_PATH } from "@/lib/auth/routes";
import { signOut } from "@/server/identity/actions";

export const metadata: Metadata = { title: "Your branches" };

/**
 * The pages of a manager limited to branches (slice 4.3b). Outside /app on purpose: no menu,
 * search, chat, Lira or anything else that reads the whole company.
 */
export default function BranchLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6">
      <header className="flex items-center justify-between gap-3">
        <span className="type-label text-fg-muted">Metalira Ops</span>
        <form action={signOut}>
          <Button type="submit" variant="outline" className="h-11 rounded-lg">
            Sign out
          </Button>
        </form>
      </header>
      <nav aria-label="Your branches" className="flex flex-wrap gap-2">
        {[
          ["", "Staff"],
          ["/today", "Today"],
          ["/rota", "Rota"],
          ["/hours", "Hours"],
          ["/leave", "Leave"],
        ].map(([path, label]) => (
          <Link
            key={label}
            href={`${BRANCH_HOME_PATH}${path}`}
            className="flex min-h-11 items-center rounded-lg border px-3 text-sm"
          >
            {label}
          </Link>
        ))}
      </nav>
      <main className="flex flex-col gap-4">{children}</main>
    </div>
  );
}
