import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { STANDARD_PENSION_COLUMNS } from "@/lib/payroll/pension-layout";
import { cn } from "@/lib/utils";
import { loadPensionAuthorities } from "@/server/payroll/pension-layouts";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { PensionLayoutForm } from "./layout-form";

export const metadata: Metadata = { title: "Pension file columns" };

const PATH = "/app/payroll/pension-files";

async function Files({
  searchParams,
}: {
  searchParams: PageProps<"/app/payroll/pension-files">["searchParams"];
}) {
  const { pfa } = await searchParams;
  const { supabase, organisationId } = await peoplePageContext();
  const authorities = await loadPensionAuthorities(supabase, organisationId);
  const chosen = authorities.find((a) => a.key === pfa) ?? authorities[0];
  if (!chosen) {
    return (
      <EmptyState
        message="No pension fund administrator is on anyone's record yet."
        action={
          <Link href="/app/people" className="inline-flex min-h-11 items-center underline">
            Open People
          </Link>
        }
        help="pension-files"
      />
    );
  }
  return (
    <>
      <nav aria-label="Pension fund administrators" className="flex flex-wrap gap-2">
        {authorities.map((a) => (
          <Link
            key={a.key}
            href={`${PATH}?pfa=${encodeURIComponent(a.key)}`}
            aria-current={a.key === chosen.key ? "page" : undefined}
            className={cn(
              "inline-flex min-h-11 items-center rounded-lg border border-line px-3 text-sm",
              a.key === chosen.key && "border-foreground font-semibold",
            )}
          >
            {a.name}
            {a.layout ? " (your columns)" : ""}
          </Link>
        ))}
      </nav>
      <PensionLayoutForm
        key={chosen.key}
        pfaName={chosen.name}
        columns={chosen.layout?.columns ?? STANDARD_PENSION_COLUMNS}
        totalsRow={chosen.layout?.totalsRow ?? true}
        custom={chosen.layout !== null}
      />
    </>
  );
}

/** Payroll > Pension file columns (slice 3.8). */
export default function Page({ searchParams }: PageProps<"/app/payroll/pension-files">) {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/payroll/remittances", label: "Statutory remittances" }}
          eyebrow="Payroll"
          title="Pension file columns"
          description="Choose and order the columns of each administrator's schedule. Check the file against what they ask for before you send it."
        />
        <Files searchParams={searchParams} />
      </div>
    </RouteGate>
  );
}
