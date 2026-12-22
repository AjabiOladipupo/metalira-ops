import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { SwitchedOffPage } from "@/components/shell/switched-off-page";
import { billingOff, companyOffBy, hasAnyPack, projectsOff } from "@/lib/access";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Switched off" };

/**
 * Slice 12.0: where a page of a part the company switched off (Clients and billing, or Projects)
 * sends its readers. It says who turns the part back on; when the part is on again, Home.
 */
async function SwitchedOff({
  searchParams,
}: {
  searchParams: PageProps<"/app/switched-off">["searchParams"];
}) {
  const [session, query] = await Promise.all([getPageSession(), searchParams]);
  const access = session?.active?.access;
  const part = query.part === "projects" ? "projects" : "billing";
  if (
    !access ||
    !(part === "projects" ? projectsOff(access) : billingOff(access)) ||
    companyOffBy(access, part) !== "company"
  ) {
    redirect("/app");
  }
  return (
    <SwitchedOffPage
      module={part}
      canManage={hasAnyPack(access, ["owner", "super_admin", "admin"])}
    />
  );
}

export default function Page({ searchParams }: PageProps<"/app/switched-off">) {
  return (
    <RouteGate href="/app/switched-off">
      <SwitchedOff searchParams={searchParams} />
    </RouteGate>
  );
}
