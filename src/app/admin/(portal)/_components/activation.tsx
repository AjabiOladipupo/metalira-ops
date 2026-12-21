/**
 * Slice 11.15: the activation blocks of the admin portal. The funnel on the overview (companies by
 * sign-up month and how many reached each first step within 7, 14 and 30 days) and, on a customer's
 * page, the days from sign-up to each first step. Dates and counts only; nothing about a person.
 */
import { DataTable } from "@/components/data-table";
import {
  companyActivation,
  daysLabel,
  funnel,
  lagosDate,
  MILESTONES,
  type CohortInput,
  type CompanyActivationInput,
  type FunnelMonth,
  type FunnelWindow,
} from "@/lib/admin/activation";
import { adminMonthLabel } from "@/lib/admin/labels";
import { formatDate } from "@/lib/dates";

function Section({
  title,
  description,
  testId,
  children,
}: {
  title: string;
  description: string;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3" data-testid={testId}>
      <div className="flex flex-col gap-1">
        <h2 className="m-0 type-h3">{title}</h2>
        <p className="m-0 text-sm text-fg-muted">{description}</p>
      </div>
      {children}
    </section>
  );
}

function windowTable(months: FunnelMonth[], total: FunnelMonth, window: FunnelWindow) {
  const rows = [...months, total];
  const at = (m: FunnelMonth) => m.windows.find((w) => w.window === window)!;
  return (
    <DataTable
      caption={`Reached within ${window} days`}
      rows={rows}
      getRowId={(m) => m.month}
      maxHeight="24rem"
      columns={[
        {
          key: "month",
          header: `Within ${window} days`,
          cell: (m) => (m.month === "total" ? "All months" : adminMonthLabel(m.month)),
        },
        {
          key: "eligible",
          header: `Old enough`,
          kind: "number",
          cell: (m) => at(m).eligible,
        },
        ...MILESTONES.map((k) => ({
          key: k.key,
          header: k.short,
          kind: "number" as const,
          cell: (m: FunnelMonth) => {
            const cell = at(m).cells[k.key];
            return cell.percent === null ? "None yet" : `${cell.reached} (${cell.percent}%)`;
          },
        })),
      ]}
    />
  );
}

export function ActivationFunnel({ cohorts }: { cohorts: CohortInput[] }) {
  const { months, total } = funnel(cohorts);
  return (
    <Section
      title="First days"
      description="Companies by sign-up month, and how many reached each first step within 7, 14 and 30 days. A company counts in a window once it is that many days old. Test accounts are left out. Counts only."
      testId="admin-activation"
    >
      <DataTable
        caption="Companies that reached each first step at any time"
        rows={[...months, total]}
        getRowId={(m) => m.month}
        maxHeight="24rem"
        columns={[
          {
            key: "month",
            header: "Signed up",
            cell: (m) => (m.month === "total" ? "All months" : adminMonthLabel(m.month)),
          },
          { key: "signed", header: "Companies", kind: "number", cell: (m) => m.signedUp },
          ...MILESTONES.map((k) => ({
            key: k.key,
            header: k.short,
            kind: "number" as const,
            cell: (m: FunnelMonth) => m.ever[k.key],
          })),
        ]}
      />
      {windowTable(months, total, 7)}
      {windowTable(months, total, 14)}
      {windowTable(months, total, 30)}
    </Section>
  );
}

export function CompanyActivation({ input }: { input: CompanyActivationInput }) {
  const a = companyActivation(input);
  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-line p-4 sm:p-5"
      data-testid="admin-customer-activation"
    >
      <h2 className="m-0 type-h3">First days</h2>
      <p className="m-0 text-sm text-fg-muted">
        {a.reached} of {MILESTONES.length} first steps done, {a.ageDays}{" "}
        {a.ageDays === 1 ? "day" : "days"} after sign-up.
        {a.next ? ` Next: ${a.next.label.toLowerCase()}.` : ""}
      </p>
      <DataTable
        caption="Days from sign-up to each first step"
        rows={a.rows}
        getRowId={(r) => r.key}
        columns={[
          { key: "step", header: "First step", cell: (r) => r.label },
          {
            key: "when",
            header: "On",
            cell: (r) => (r.at ? formatDate(lagosDate(r.at)) : "Not yet"),
          },
          { key: "days", header: "After sign-up", cell: (r) => daysLabel(r.days) },
        ]}
      />
    </section>
  );
}
