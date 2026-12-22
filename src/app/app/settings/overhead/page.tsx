import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { DataTable, type Column } from "@/components/data-table";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { lagosToday } from "@/lib/dates";
import { monthLabel } from "@/lib/revenue/costs";
import {
  DEFAULT_OVERHEAD_BASIS,
  OVERHEAD_BASIS_LABELS,
  OVERHEAD_WRITERS,
  basisOn,
  ruleOn,
  type OverheadRule,
} from "@/lib/revenue/overhead";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadCostCategories } from "@/server/revenue/costs";
import { loadOverheadRules } from "@/server/revenue/overhead";

import { RouteGate } from "../../_shell/slots";
import { OverheadRuleForm } from "./overhead-form";

export const metadata: Metadata = { title: "Overhead" };

/**
 * Settings > Overhead (slice 7.3; docs/PHASE_7.md "What 7.3 built"): how each month's overhead is
 * shared across client sites, as dated versions of whole months. A company default, plus optional
 * rules for single overhead cost categories. Owner, super admin and Finance change them; admins
 * and operations managers read.
 */
async function OverheadSettings() {
  const say = await pageSay();
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  const [rules, categories] = await Promise.all([
    loadOverheadRules(supabase, organisationId),
    loadCostCategories(supabase, organisationId),
  ]);
  const thisMonth = `${lagosToday().slice(0, 7)}-01`;
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const current = basisOn(rules, null, thisMonth);
  const canEdit = hasAnyPack(access, OVERHEAD_WRITERS);
  const appliesTo = (r: OverheadRule) =>
    r.categoryId === null ? "All overhead" : (categoryName.get(r.categoryId) ?? "A cost category");
  const columns: Column<OverheadRule>[] = [
    { key: "for", header: "Applies to", cell: appliesTo },
    { key: "basis", header: "Share by", cell: (r) => OVERHEAD_BASIS_LABELS[r.basis] },
    { key: "from", header: "From", cell: (r) => monthLabel(r.effectiveFrom) },
    {
      key: "to",
      header: "To",
      cell: (r) => (r.effectiveTo ? monthLabel(`${r.effectiveTo.slice(0, 7)}-01`) : "Open"),
    },
    {
      key: "state",
      header: "Status",
      cell: (r) =>
        ruleOn(rules, r.categoryId, thisMonth)?.id === r.id ? (
          <Status tone="done">In force</Status>
        ) : r.effectiveFrom > thisMonth ? (
          <Status tone="pending">Scheduled</Status>
        ) : (
          <Status tone="partial">Ended</Status>
        ),
    },
  ];
  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Overhead"
        description={`Overhead is shared across client sites by ${OVERHEAD_BASIS_LABELS[current].toLowerCase()} this month.`}
      />
      <p className="m-0 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm">
        {say(
          "Overhead is your overhead costs plus {office} {staff|adj} pay. Each month it is shared across client sites by approved hours, headcount (people with approved days there) or revenue (posted invoices less credit notes, before VAT). With no rule, it is",
        )}{" "}
        {OVERHEAD_BASIS_LABELS[DEFAULT_OVERHEAD_BASIS].toLowerCase()}. A category&apos;s own rule
        wins over the company default.{" "}
        <Link href="/app/revenue/overhead">{say("See the shares by {site}")}</Link>
      </p>
      {canEdit ? (
        <OverheadRuleForm
          thisMonth={thisMonth.slice(0, 7)}
          categories={categories
            .filter((c) => c.kind === "overhead" && c.status === "active")
            .map((c) => ({ value: c.id, label: c.name }))}
        />
      ) : null}
      <p className="m-0 text-sm text-fg-muted">
        A new version starts on the first of a month and closes the one before. Months already
        started keep their rule.
      </p>
      {rules.length > 0 ? (
        <DataTable
          caption="Overhead rule versions"
          columns={columns}
          rows={rules}
          getRowId={(r) => r.id}
        />
      ) : (
        <p className="m-0 text-sm text-fg-muted" data-testid="overhead-no-rules">
          No rules yet. Overhead is shared by approved hours.
        </p>
      )}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/overhead">
      <OverheadSettings />
    </RouteGate>
  );
}
