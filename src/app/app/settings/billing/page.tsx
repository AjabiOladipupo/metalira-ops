import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { hasAnyPack } from "@/lib/access";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { BILLING_SEQUENCE_LABELS } from "@/lib/billing/numbers";
import {
  SMALL_BUSINESS_NOT_MET,
  declarationAnswers,
  declarationQualifies,
  smallBusinessChecks,
} from "@/lib/billing/small-business";
import {
  ACCOUNTANT_LINE,
  SMALL_BUSINESS_FOOTER,
  formatVatRate,
  isVatRegisteredOn,
  type VatRateVersion,
} from "@/lib/billing/vat";
import { addDays, formatDate, formatDateTime } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { SoloBankChangeBanner } from "@/components/solo-bank-change-banner";
import { createServerSupabase } from "@/lib/supabase/server";
import {
  canConfirmAccountant,
  canEditBillingSettings,
} from "@/server/business/invoicing/billing-settings";
import { loadBillingSettings } from "@/server/business/invoicing/billing-settings-data";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../../_shell/slots";
import {
  AddVatVersionForm,
  ConfirmAccountantForm,
  RemindersForm,
  SmallBusinessDeclarationForm,
} from "./_components/billing-forms";

export const metadata: Metadata = { title: "Invoice settings" };

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function dates(v: Pick<VatRateVersion, "effectiveFrom" | "effectiveTo">): string {
  return v.effectiveTo
    ? `${formatDate(v.effectiveFrom)} to ${formatDate(v.effectiveTo)}`
    : `From ${formatDate(v.effectiveFrom)}`;
}

/** "7.5" for the form's starting value. */
function percentInput(bps: number): string {
  return formatVatRate(bps).replace("%", "");
}

function reminderCadence(r: {
  daysBeforeDue: number;
  daysAfterDue: number[];
  repeatDays: number;
  cap: number;
}) {
  const before =
    r.daysBeforeDue > 0
      ? `${r.daysBeforeDue} days before the due date (terms of 14 days or more), `
      : "";
  const after = r.daysAfterDue.join(", ").replace(/, (\d+)$/, " and $1");
  return `${before}then ${after} days after it, then every ${r.repeatDays} days, at most ${r.cap} per invoice.`;
}

async function BillingSettingsPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/settings/billing">["searchParams"];
}) {
  const [session, query] = await Promise.all([getPageSession(), searchParams]);
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  const s = await loadBillingSettings(supabase, organisationId);
  const canEdit = canEditBillingSettings(access);
  const canConfirm = canConfirmAccountant(access);
  const added = first(query.added);
  const v = s.vat.inForce;
  const registeredToday = isVatRegisteredOn(s.registration, s.today);
  const confirmed = s.accountant.confirmedAt !== null;
  // AC.2: the small-business test, only for a company not VAT registered today.
  const declaration = s.smallBusiness.declaration;
  const qualifies = declarationQualifies(declaration);
  const smallBusiness = registeredToday
    ? []
    : smallBusinessChecks({
        registered: false,
        declaration,
        invoicedLast12MonthsKobo: s.smallBusiness.invoicedLast12MonthsKobo,
      });
  const turnoverCheck = smallBusiness.find((c) => c.code === "small_business_turnover");

  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Invoice settings"
        description={`${v ? `VAT ${formatVatRate(v.rateBps)} from ${formatDate(v.effectiveFrom)}.` : "No VAT rate in force today."} An invoice uses the rate in force on its issue date; a change is a new version from tomorrow or later.`}
      />
      <SoloBankChangeBanner organisationId={organisationId} />
      {!registeredToday && declaration === null ? (
        <p
          role="status"
          className="m-0 rounded-lg border border-signal px-3 py-2.5 text-sm"
          data-testid="small-business-banner"
        >
          Not VAT registered: confirm the small-business conditions below, or register for VAT.
          Until then invoices print no exemption wording.
        </p>
      ) : null}
      {added ? (
        <p role="status" className="m-0 rounded-lg border border-line px-3 py-2.5 text-sm">
          Version saved · starts {added}. Invoices issued before then keep the rate in force on
          their issue date.
        </p>
      ) : null}

      <div
        data-testid="accountant-line"
        className="flex flex-col gap-1 rounded-xl border border-foreground bg-surface px-4 py-3"
      >
        {confirmed ? (
          <>
            <Status tone="done">Confirmed by your accountant</Status>
            <p className="m-0 text-sm">
              Recorded {formatDateTime(s.accountant.confirmedAt!)}: {s.accountant.note}
            </p>
          </>
        ) : (
          <>
            <p className="m-0 text-[15px] font-semibold">{ACCOUNTANT_LINE}</p>
            <p className="m-0 text-sm text-fg-muted">
              The VAT and WHT figures are Metalira&apos;s starting values from your
              accountant&apos;s answers of 1 Dec 2026. They are not tax advice.
            </p>
          </>
        )}
      </div>

      <section aria-labelledby="vat" className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="vat" className="m-0 type-h2">
            VAT
          </h2>
          <p className="m-0 text-sm text-fg-muted" data-testid="vat-registration">
            {registeredToday
              ? `VAT registered${s.registration.registeredFrom ? ` since ${formatDate(s.registration.registeredFrom)}` : ""}. Invoices show VAT as its own line.`
              : s.registration.registered && s.registration.registeredFrom
                ? `VAT registered from ${formatDate(s.registration.registeredFrom)}. Invoices issued before then show no VAT line.`
                : qualifies
                  ? `Not VAT registered. Invoices show no VAT line and say: "${SMALL_BUSINESS_FOOTER}"`
                  : declaration
                    ? "Not VAT registered. Invoices show no VAT line and no exemption wording: the latest declaration doesn't meet every small-business condition."
                    : "Not VAT registered. Invoices show no VAT line and no exemption wording until the small-business conditions are confirmed below."}{" "}
            {hasAnyPack(access, ["owner", "super_admin", "admin"]) ? (
              <Link href="/app/settings/company" className="text-signal">
                Change in company details
              </Link>
            ) : null}
          </p>
        </div>

        <div
          className="flex flex-col gap-1 rounded-xl border border-line p-4"
          data-testid="vat-in-force"
        >
          <span className="text-[15px] font-semibold">
            {v ? `${formatVatRate(v.rateBps)} · ${dates(v)}` : "No VAT rate in force today"}
          </span>
          <span className="text-[13px] text-fg-muted">
            {v?.sourceLabel ? `Source: ${v.sourceLabel}.` : null}
            {v?.reason && s.vat.stored ? ` Reason: ${v.reason}.` : null}
            {!s.vat.stored
              ? " Saved as your first version when you add a version or draft your first invoice."
              : null}
          </span>
        </div>

        {s.vat.scheduled.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Scheduled VAT versions">
            {s.vat.scheduled.map((x) => (
              <li
                key={x.id ?? x.effectiveFrom}
                className="flex flex-col gap-0.5 rounded-lg border border-line p-3"
              >
                <span className="text-sm font-semibold">
                  {formatVatRate(x.rateBps)} · from {formatDate(x.effectiveFrom)}
                </span>
                {x.reason ? (
                  <span className="text-[13px] text-fg-muted">Reason: {x.reason}</span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}

        {s.vat.earlier.length > 0 ? (
          <details className="rounded-lg border border-line p-3">
            <summary className="cursor-pointer text-sm font-semibold">
              {s.vat.earlier.length} earlier {s.vat.earlier.length === 1 ? "version" : "versions"}
            </summary>
            <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0">
              {s.vat.earlier.map((x) => (
                <li key={x.id ?? x.effectiveFrom} className="text-sm text-fg-muted">
                  {formatVatRate(x.rateBps)} · {dates(x)}
                </li>
              ))}
            </ul>
          </details>
        ) : null}

        {canEdit ? (
          <details className="rounded-xl border border-line p-4">
            <summary className="cursor-pointer text-[15px] font-semibold">Add a version</summary>
            <div className="mt-4">
              <AddVatVersionForm
                minDate={addDays(s.today, 1)}
                currentRate={percentInput(v?.rateBps ?? 750)}
                accountantLine={ACCOUNTANT_LINE}
              />
            </div>
          </details>
        ) : null}
        <p className="m-0 text-[13px] text-fg-muted">
          A contract can be exempt (a diplomatic mission) or zero-rated (a humanitarian project)
          with a reference number; set it on the contract&apos;s page.
        </p>
      </section>

      {!registeredToday ? (
        <section
          aria-labelledby="small-business"
          className="flex flex-col gap-3"
          data-testid="small-business"
        >
          <div className="flex flex-col gap-1">
            <h2 id="small-business" className="m-0 type-h2">
              Small-business VAT exemption
            </h2>
            <p className="m-0 text-sm text-fg-muted">
              Under the Nigeria Tax Act 2025 a business is exempt from VAT registration, charging
              and filing only if all three hold: annual gross turnover of ₦100m or less, total fixed
              assets of ₦250m or less, and no professional services. Professional service providers
              are never exempt.
            </p>
          </div>
          {declaration ? (
            <div
              className="flex flex-col gap-2 rounded-xl border border-line p-4"
              data-testid="small-business-declaration"
            >
              <span className="text-[15px] font-semibold">
                {qualifies ? "Meets all three conditions" : "Doesn't meet every condition"} ·
                recorded {formatDateTime(declaration.declaredAt)}
              </span>
              <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
                {declarationAnswers(declaration).map((a) => (
                  <li key={a.label} className="flex flex-wrap gap-x-2">
                    <span className="font-medium">{a.yes ? "Yes" : "No"}</span>
                    <span className="min-w-0 break-words">{a.label}</span>
                  </li>
                ))}
              </ul>
              {!qualifies ? <p className="m-0 text-sm">{SMALL_BUSINESS_NOT_MET}</p> : null}
            </div>
          ) : null}
          {turnoverCheck ? (
            <p
              className="m-0 rounded-lg border border-signal px-3 py-2.5 text-sm"
              data-testid="small-business-turnover"
            >
              {turnoverCheck.message} Speak to your accountant about VAT registration.
            </p>
          ) : s.smallBusiness.invoicedLast12MonthsKobo !== null ? (
            <p className="m-0 text-[13px] text-fg-muted" data-testid="small-business-invoiced">
              Invoiced in the last 12 months, before VAT and net of credit notes:{" "}
              {formatNaira(s.smallBusiness.invoicedLast12MonthsKobo)}. Fixed assets aren&apos;t
              known to Metalira, so they stay your declaration.
            </p>
          ) : null}
          {canEdit ? (
            <details className="rounded-xl border border-line p-4" open={declaration === null}>
              <summary className="cursor-pointer text-[15px] font-semibold">
                {declaration ? "Record a new declaration" : "Confirm the conditions"}
              </summary>
              <div className="mt-4">
                <SmallBusinessDeclarationForm />
              </div>
            </details>
          ) : declaration === null ? (
            <p className="m-0 text-[13px] text-fg-muted">
              The owner, a super admin or Finance records the declaration.
            </p>
          ) : null}
        </section>
      ) : null}

      <section aria-labelledby="numbering" className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="numbering" className="m-0 type-h2">
            Numbering
          </h2>
          <p className="m-0 text-sm text-fg-muted">
            One continuous sequence each, never reset. A number is given when a document is posted,
            so a draft has none and no number is skipped.
          </p>
        </div>
        <dl className="m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-2 rounded-xl border border-line p-4 text-sm">
          {s.numbering.map((n) => (
            <div key={n.kind} className="contents" data-testid={`next-${n.kind}`}>
              <dt>{BILLING_SEQUENCE_LABELS[n.kind]}: next</dt>
              <dd className="m-0 text-right font-medium tabular-nums">{n.next}</dd>
            </div>
          ))}
        </dl>
        <p className="m-0 text-[13px] text-fg-muted">
          {s.numbering[0]?.started
            ? "Invoice numbers have started, so the first number is kept as it is."
            : hasAnyPack(access, ["owner", "super_admin", "admin"])
              ? "Set where invoice numbers start in company details, until the first invoice is posted."
              : "Where invoice numbers start is set in company details, until the first invoice is posted."}
        </p>
      </section>

      <section aria-labelledby="reminders" className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="reminders" className="m-0 type-h2">
            Reminders
          </h2>
          <p className="m-0 text-sm text-fg-muted" data-testid="reminder-policy">
            {s.reminders.enabled ? "On." : "Off."} Unpaid invoices are emailed to the client&apos;s
            billing contacts {reminderCadence(s.reminders)} Never on a paid, credited or paused
            invoice, and never more than one email per contact a day.
          </p>
        </div>
        {canEdit ? <RemindersForm enabled={s.reminders.enabled} /> : null}
      </section>

      {canConfirm && !confirmed ? (
        <section
          aria-labelledby="confirm"
          className="flex flex-col gap-3 rounded-xl border border-line p-5"
        >
          <div className="flex flex-col gap-1">
            <h2 id="confirm" className="m-0 type-h3">
              Your accountant&apos;s confirmation
            </h2>
            <p className="m-0 text-sm text-fg-muted">
              Record it once your accountant has checked the VAT and WHT handling, including the
              points still to check in their answers. It is kept with who recorded it and when.
            </p>
          </div>
          <ConfirmAccountantForm />
        </section>
      ) : null}

      {s.tin === null ? (
        <p className="m-0 rounded-lg border border-signal px-3 py-2.5 text-sm" data-testid="no-tin">
          Add your company&apos;s TIN in company details. Every invoice must show it, and invoices
          can&apos;t be posted without it.
        </p>
      ) : null}
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/settings/billing">) {
  return (
    <RouteGate href="/app/settings/billing">
      <BillingSettingsPage searchParams={searchParams} />
    </RouteGate>
  );
}
