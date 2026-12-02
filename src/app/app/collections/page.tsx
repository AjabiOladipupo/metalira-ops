import type { Metadata } from "next";
import Link from "next/link";

import { PlaceholderPage } from "@/components/shell/placeholder-page";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Collections" };

export default function Page() {
  return (
    <RouteGate href="/app/collections">
      <PlaceholderPage href="/app/collections" />
      {/* Slice 6.4: statements are imported before matching (6.5) fills this page. */}
      <Link
        href="/app/collections/statements"
        className="flex flex-col gap-1 self-start rounded-xl border border-line p-4 text-foreground no-underline hover:border-foreground"
      >
        <span className="text-base font-semibold">Bank statements</span>
        <span className="text-sm text-fg-muted">
          Import your bank statement and see every line read.
        </span>
      </Link>
      {/* Slice 6.9: salary debits matched to payroll bank files. */}
      <Link
        href="/app/collections/money-out"
        className="flex flex-col gap-1 self-start rounded-xl border border-line p-4 text-foreground no-underline hover:border-foreground"
      >
        <span className="text-base font-semibold">Money out</span>
        <span className="text-sm text-fg-muted">
          Salary debits matched to the payroll bank files they paid.
        </span>
      </Link>
    </RouteGate>
  );
}
