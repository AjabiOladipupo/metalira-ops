import { canSeeAreas, hasAnyPack } from "@/lib/access";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { MoreFields } from "@/components/more-fields";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { draftNextPart, type DraftNextPart } from "@/lib/activation";
import { paymentTermsLabel } from "@/lib/company";
import { DOCUMENT_KIND_LABELS, formatFileSize } from "@/lib/contract-documents";
import { formatDate, formatDateTime } from "@/lib/dates";
import {
  formatLineRate,
  formatOvertime,
  formatPercentBps,
  formatRateKey,
  formatRateSummary,
  SERVICE_TYPE_LABELS,
  versionState,
  type RateCardVersion,
} from "@/lib/rate-cards";
import { cn } from "@/lib/utils";
import { CONTRACT_VAT_TREATMENT_LABELS } from "@/lib/billing/vat";
import {
  canSetContractVat,
  canSetContractVatOff,
} from "@/server/business/invoicing/billing-settings";
import { loadClient } from "@/server/business/clients-data";
import {
  listContractDocuments,
  type ContractDocument,
} from "@/server/business/contract-documents-data";
import { BILLING_FREQUENCY_LABELS, CONTRACT_TYPE_LABELS } from "@/server/business/contract-schemas";
import { loadContract, type ContractDetail } from "@/server/business/contracts-data";
import { loadHeadcount } from "@/server/business/headcount-data";
import { loadActivationPlan, loadPosts, type PostRow } from "@/server/business/activation-data";
import { JOB_RECORDERS } from "@/server/business/invoicing/jobs";
import {
  canReadRebillTerms,
  canSetRebillTerms,
  loadRebillTerms,
  type RebillTermsRow,
} from "@/server/business/invoicing/rebill-terms";
import { markupInForce } from "@/lib/billing/rebill";
import { loadContractJobs, type RecordedJob } from "@/server/business/invoicing/jobs-data";
import { getActiveCompany } from "@/server/identity/company-data";

import { RouteGate } from "../../../../_shell/slots";
import { DetailList, Section } from "../../../../people/_components/display";
import { inheritedTermsLabel } from "../../../_components/contract-options";
import { clientsPageContext } from "../../../_components/context";
import { ContractStatusChip } from "../../../_components/contract-status";
import { DocumentUploadForm, RemoveDocumentForm } from "../../../_components/document-forms";
import { CancelJobForm } from "../../../_components/job-forms";
import { HeadcountTab } from "../../../_components/headcount-tab";
import { ContractVatForm } from "../../../_components/contract-vat-form";
import { ContractVatOffForm } from "../../../_components/contract-vat-off-form";
import { ContractRebillForm } from "../../../_components/contract-rebill-form";
import { CancelVersionButton } from "../../../_components/rate-forms";
import { WaitingSection } from "../../../_components/waiting-section";

export const metadata: Metadata = { title: "Contract" };

const TABS = [
  { id: "details", label: "Details" },
  { id: "rates", label: "Rate card" },
  { id: "headcount", label: "Headcount" },
  { id: "posts", label: "Posts" },
  { id: "jobs", label: "Jobs" },
  { id: "documents", label: "Documents" },
] as const;
type TabId = (typeof TABS)[number]["id"];

function parseTab(value: string | string[] | undefined): TabId {
  const raw = Array.isArray(value) ? value[0] : value;
  return TABS.find((t) => t.id === raw)?.id ?? "details";
}

function TabLinks({
  base,
  current,
  live,
  jobs,
}: {
  base: string;
  current: TabId;
  /** Posts exist once the contract is live (slice 2.7). */
  live: boolean;
  /** Recorded jobs belong to live per_job contracts (slice 6.1). */
  jobs: boolean;
}) {
  return (
    <nav aria-label="Contract sections" className="-mx-1 overflow-x-auto border-b border-line">
      <ul className="m-0 flex list-none gap-1 p-0 px-1">
        {TABS.filter((tab) => (live || tab.id !== "posts") && (jobs || tab.id !== "jobs")).map(
          (tab) => {
            const active = tab.id === current;
            return (
              <li key={tab.id}>
                <Link
                  href={tab.id === "details" ? base : `${base}?tab=${tab.id}`}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "-mb-px inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-medium whitespace-nowrap no-underline",
                    active
                      ? "border-foreground text-foreground"
                      : "border-transparent text-fg-muted hover:text-foreground",
                  )}
                >
                  {tab.label}
                </Link>
              </li>
            );
          },
        )}
      </ul>
    </nav>
  );
}

function dateRange(from: string, to: string | null): string {
  return to ? `${formatDate(from)} to ${formatDate(to)}` : `From ${formatDate(from)}`;
}

const STATE_LABEL = { scheduled: "Scheduled", in_force: "In force", ended: "Ended" } as const;

/** One version: its dates, state and lines. */
function VersionCard({
  version,
  today,
  contract,
  canEdit,
}: {
  version: RateCardVersion;
  today: string;
  contract: ContractDetail;
  canEdit: boolean;
}) {
  const state = versionState(version, today);
  const isLatest = contract.versions[contract.versions.length - 1]?.id === version.id;
  const cancellable =
    canEdit &&
    isLatest &&
    contract.status !== "ended" &&
    (contract.status === "draft" ? contract.versions.length > 1 : state === "scheduled");
  return (
    <li
      className="flex flex-col gap-3 rounded-xl border border-line p-4"
      data-testid={`rate-version-${version.effectiveFrom}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">
            {dateRange(version.effectiveFrom, version.effectiveTo)}
          </span>
          {version.note ? <span className="text-sm text-fg-muted">{version.note}</span> : null}
        </div>
        <div className="flex items-center gap-3">
          <Status
            tone={state === "in_force" ? "done" : state === "scheduled" ? "pending" : "partial"}
          >
            {contract.status === "draft" && state !== "scheduled" ? "Draft" : STATE_LABEL[state]}
          </Status>
          {cancellable ? (
            <CancelVersionButton
              id={version.id}
              clientId={contract.clientId}
              label={`Cancel the rates from ${formatDate(version.effectiveFrom)}`}
            />
          ) : null}
        </div>
      </div>
      <p className="m-0 text-sm text-fg-muted">{formatRateSummary(version.lines)}</p>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">Rates from {formatDate(version.effectiveFrom)}</caption>
          <thead>
            <tr className="border-b border-line text-left">
              <th scope="col" className="py-2 pr-3 font-semibold">
                Role · band
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-semibold">
                Rate
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-semibold">
                Overtime
              </th>
              <th scope="col" className="py-2 text-right font-semibold">
                Service · WHT
              </th>
            </tr>
          </thead>
          <tbody>
            {version.lines.map((line) => (
              <tr key={formatRateKey(line)} className="border-b border-line last:border-0">
                <td className="py-2 pr-3">{formatRateKey(line)}</td>
                <td className="py-2 pr-3 text-right whitespace-nowrap tabular-nums">
                  {formatLineRate(line)}
                </td>
                <td className="py-2 pr-3 text-right whitespace-nowrap tabular-nums">
                  {formatOvertime(line)}
                </td>
                <td className="py-2 text-right whitespace-nowrap tabular-nums">
                  {SERVICE_TYPE_LABELS[line.serviceType]} · {formatPercentBps(line.whtRateBps)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </li>
  );
}

function RatesTab({
  contract,
  today,
  canEdit,
}: {
  contract: ContractDetail;
  today: string;
  canEdit: boolean;
}) {
  const base = `/app/clients/${contract.clientId}/contracts/${contract.id}/rates`;
  const editable = canEdit && contract.status !== "ended";
  const draftSingle = contract.status === "draft" && contract.versions.length <= 1;
  const actions = editable ? (
    <div className="flex flex-wrap gap-2">
      {draftSingle ? (
        <Button
          asChild
          variant={contract.versions.length === 0 ? "default" : "outline"}
          className="h-11 px-4"
        >
          <Link href={base}>
            {contract.versions.length === 0 ? "Add rate card" : "Edit rate card"}
          </Link>
        </Button>
      ) : null}
      {contract.versions.length > 0 ? (
        <Button asChild variant={draftSingle ? "outline" : "default"} className="h-11 px-4">
          <Link href={`${base}?mode=change`}>Change rates from</Link>
        </Button>
      ) : null}
    </div>
  ) : null;

  if (contract.versions.length === 0) {
    return (
      <EmptyState
        message="No rate card yet. Add what the client pays per shift, hour, visit, month or job."
        action={actions}
        noAction="Roles that may not edit contracts see the sentence only."
        help="clients-and-contracts"
      />
    );
  }
  const newestFirst = [...contract.versions].reverse();
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="m-0 text-sm text-fg-muted">
          Rates are without VAT. A change is a new version from a date; versions in force stay as
          they were.
        </p>
        {actions}
      </div>
      <ol className="m-0 flex list-none flex-col gap-3 p-0" aria-label="Rate card versions">
        {newestFirst.map((version) => (
          <VersionCard
            key={version.id}
            version={version}
            today={today}
            contract={contract}
            canEdit={canEdit}
          />
        ))}
      </ol>
    </div>
  );
}

/**
 * Slice 7.4: rebillable costs and materials. Costs marked rebillable and tagged to this contract
 * (or to its client or one of its sites) wait in the unbilled queue as their own invoice lines,
 * at cost plus the markup in force on the invoice's issue date.
 */
function RebillSection({
  contract,
  rebill,
  today,
}: {
  contract: ContractDetail;
  rebill: { terms: RebillTermsRow[]; canSet: boolean };
  today: string;
}) {
  const nowBps = markupInForce(rebill.terms, contract.id, today);
  const now = [...rebill.terms]
    .filter((t) => t.effectiveFrom <= today)
    .sort((a, b) =>
      a.effectiveFrom === b.effectiveFrom
        ? a.seq - b.seq
        : a.effectiveFrom.localeCompare(b.effectiveFrom),
    )
    .at(-1);
  const materialsNow = now?.rebillMaterials ?? false;
  const history = [...rebill.terms].reverse();
  return (
    <Section
      id="rebill"
      title="Rebilled costs"
      description="Costs marked rebillable on this contract, its client or its sites go on its invoices as their own lines, at cost plus the markup in force on the issue date, with VAT. Materials issued to its sites are billed only when turned on here."
    >
      <DetailList
        items={[
          {
            label: "Markup now",
            value: nowBps === 0 ? "None (at cost)" : formatPercentBps(nowBps),
            testId: "rebill-markup",
          },
          {
            label: "Materials issued",
            value: materialsNow ? "Billed to the client" : "Not billed",
            testId: "rebill-materials",
          },
        ]}
      />
      {history.length > 0 ? (
        <ul
          className="m-0 flex list-none flex-col gap-1.5 p-0 text-[13px]"
          aria-label="Rebill terms history"
        >
          {history.map((t) => (
            <li key={t.id} className="min-w-0 break-words">
              <span className="font-medium">From {formatDate(t.effectiveFrom)}:</span>{" "}
              {t.markupBps === 0 ? "at cost" : `${formatPercentBps(t.markupBps)} markup`},{" "}
              {t.rebillMaterials ? "materials billed" : "materials not billed"}
              <span className="text-fg-muted"> · {t.reason}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {rebill.canSet && contract.status !== "ended" ? (
        <ContractRebillForm
          contractId={contract.id}
          today={today}
          markup={(nowBps / 100).toString()}
          materials={materialsNow}
        />
      ) : null}
    </Section>
  );
}

/** The contract's VAT as invoices will treat it (slice 6.0). */
function vatLabel(contract: ContractDetail): string {
  if (contract.vatTreatment !== "standard") {
    return `${CONTRACT_VAT_TREATMENT_LABELS[contract.vatTreatment]} · ref. ${contract.vatReference ?? ""}`;
  }
  return contract.vatApplies ? "Standard, 7.5%" : "Not charged on this contract";
}

function DetailsTab({
  contract,
  termsLabel,
  canSetVat,
  canSetVatOff,
  rebill,
  today,
  vatRegistered,
}: {
  contract: ContractDetail;
  /** The company's own VAT status, which a new contract starts from. */
  vatRegistered: boolean;
  termsLabel: string;
  canSetVat: boolean;
  /** Slice 7.4: the contract's rebill terms (null: not read by this role), and who sets them. */
  rebill: { terms: RebillTermsRow[]; canSet: boolean } | null;
  today: string;
  /** AC.1 security review M1(c): owner, super admin and Finance, with Settings and Clients shown. */
  canSetVatOff: boolean;
}) {
  const sla = contract.sla;
  // Slice 13.6: on a draft these sit closed under "More" unless one of them is set.
  const more = (
    <>
      <Section
        id="vat"
        title="VAT treatment"
        description="Standard 7.5% unless the client is a diplomatic mission (exempt) or the work is for a donor-funded humanitarian project (zero-rated), each with its reference number on the invoice. A company that isn't VAT registered charges no VAT on any contract."
      >
        {!contract.vatApplies && contract.vatTreatment === "standard" ? (
          <p className="m-0 text-sm text-fg-muted">
            This contract was set up not to charge VAT. Your accountant says these services are
            standard-rated: choose exempt or zero-rated with a reference if that applies.
          </p>
        ) : null}
        {!contract.vatApplies &&
        contract.vatTreatment === "standard" &&
        canSetVatOff &&
        contract.status !== "ended" ? (
          <ContractVatOffForm
            contractId={contract.id}
            basis={contract.vatOffBasis}
            note={contract.vatOffNote}
          />
        ) : null}
        {canSetVat && contract.status !== "ended" ? (
          <ContractVatForm
            contractId={contract.id}
            treatment={contract.vatTreatment}
            reference={contract.vatReference}
          />
        ) : null}
      </Section>
      <Section
        id="wht"
        title="Withholding tax"
        description="Set on each rate line by service type: 2% on services, 5% on a management fee or a recruitment fee, 10% on rent or hire, 0% on reimbursed costs. Whether the client deducts it, and whether it pays the VAT to the tax authority itself, are set on the client."
      >
        <p className="m-0 text-sm text-fg-muted">
          See the Rate card tab for each line&apos;s WHT. It is worked out per invoice line on the
          amount before VAT.
        </p>
      </Section>
      {rebill ? <RebillSection contract={contract} rebill={rebill} today={today} /> : null}
      <Section id="sla" title="Service level">
        <DetailList
          items={[
            {
              label: "Coverage target",
              value:
                sla.coverage_target_bps === undefined
                  ? null
                  : formatPercentBps(sla.coverage_target_bps),
            },
            {
              label: "Response time",
              value: sla.response_minutes === undefined ? null : `${sla.response_minutes} minutes`,
            },
            { label: "Notes", value: sla.notes ?? null },
          ]}
        />
      </Section>
    </>
  );
  return (
    <div className="flex flex-col gap-8">
      <Section id="terms" title="Terms">
        <DetailList
          items={[
            { label: "Reference", value: contract.reference, testId: "contract-reference" },
            { label: "Type", value: CONTRACT_TYPE_LABELS[contract.type] },
            {
              label: "Dates",
              value:
                dateRange(contract.startDate, contract.endDate) +
                (contract.endDate ? "" : " (rolling)"),
            },
            {
              label: "Go-live",
              value: contract.goLiveDate ? formatDate(contract.goLiveDate) : "At activation",
            },
            { label: "Invoice", value: BILLING_FREQUENCY_LABELS[contract.billingFrequency] },
            {
              label: "Payment terms",
              value:
                contract.billingTermsDays === null
                  ? termsLabel
                  : paymentTermsLabel(contract.billingTermsDays),
            },
            { label: "VAT", value: vatLabel(contract), testId: "contract-vat" },
            {
              label: "Sites",
              value: contract.sites.length ? contract.sites.map((s) => s.name).join(", ") : null,
            },
          ]}
        />
      </Section>
      {contract.status === "draft" ? (
        <MoreFields
          open={
            contract.vatTreatment !== "standard" ||
            contract.vatApplies !== vatRegistered ||
            (rebill?.terms.length ?? 0) > 0 ||
            Object.values(sla).some((v) => v !== undefined && v !== "")
          }
          summary="VAT treatment, withholding tax, rebilled costs and service level"
        >
          {more}
        </MoreFields>
      ) : (
        more
      )}
    </div>
  );
}

/** The live contract's posts with the requirement in force (slice 2.7). */
function PostsTab({
  contract,
  posts,
  today,
  canEdit,
}: {
  contract: ContractDetail;
  posts: PostRow[];
  today: string;
  canEdit: boolean;
}) {
  const base = `/app/clients/${contract.clientId}/contracts/${contract.id}`;
  // Slice 2.8: a live contract whose last day hasn't passed takes changes.
  const changeable =
    canEdit &&
    contract.status === "active" &&
    (contract.endDate === null || contract.endDate >= today);
  const addPost = changeable ? (
    <Button asChild className="h-11 px-4">
      <Link href={`${base}/posts/new`}>Add post</Link>
    </Button>
  ) : null;
  if (posts.length === 0) {
    return (
      <EmptyState
        message="No posts. Activation creates one post per headcount row."
        action={addPost}
        noAction="Roles that may not add posts, or a contract that is not live, see the sentence only."
        help="clients-and-contracts"
      />
    );
  }
  const open = posts.filter((p) => p.status === "open").length;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="m-0 text-sm text-fg-muted" data-testid="posts-summary">
          {open} open {open === 1 ? "post" : "posts"}
          {contract.goLiveDate ? ` · live from ${formatDate(contract.goLiveDate)}` : ""}
          {contract.endReason && contract.endDate
            ? ` · ends ${formatDate(contract.endDate)} (${contract.endReason})`
            : ""}
        </p>
        {addPost}
      </div>
      {changeable ? (
        <p className="m-0 text-sm text-fg-muted">
          Open a post to see its history, change its headcount from a date or close it.
        </p>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm" data-testid="posts-table">
          <caption className="sr-only">Posts</caption>
          <thead>
            <tr className="border-b border-line text-left">
              <th scope="col" className="py-2 pr-3 font-semibold">
                Post
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                Site
              </th>
              <th scope="col" className="hidden py-2 pr-3 font-semibold sm:table-cell">
                Days
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                Hours
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-semibold">
                Required
              </th>
              <th scope="col" className="hidden py-2 font-semibold sm:table-cell">
                From
              </th>
            </tr>
          </thead>
          <tbody>
            {posts.map((post) => (
              <tr
                key={post.id}
                className="border-b border-line last:border-0"
                data-testid="post-row"
                aria-label={`${post.name} at ${post.siteName}`}
              >
                <td className="py-2 pr-3">
                  <Link
                    href={`${base}/posts/${post.id}`}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {post.name}
                  </Link>
                  {post.status === "closed" && post.closedOn ? (
                    <span className="block text-xs text-fg-muted">
                      Closes after {formatDate(post.closedOn)}
                    </span>
                  ) : null}
                </td>
                <td className="py-2 pr-3">{post.siteName}</td>
                <td className="hidden py-2 pr-3 sm:table-cell">{post.current?.days ?? ""}</td>
                <td className="py-2 pr-3 whitespace-nowrap tabular-nums">
                  {post.current?.hours ?? ""}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums">
                  {post.current?.requiredCount ?? ""}
                </td>
                <td className="hidden py-2 whitespace-nowrap sm:table-cell">
                  {post.current ? formatDate(post.current.effectiveFrom) : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function uploadedLine(doc: ContractDocument): string {
  const parts = [doc.fileName];
  if (doc.sizeBytes !== null) parts.push(formatFileSize(doc.sizeBytes));
  if (doc.uploadedAt) {
    parts.push(
      `uploaded ${formatDateTime(doc.uploadedAt)}${doc.uploadedByName ? ` by ${doc.uploadedByName}` : ""}`,
    );
  }
  return parts.join(" · ");
}

function DocumentsTab({
  contract,
  documents,
  canEdit,
}: {
  contract: ContractDetail;
  documents: ContractDocument[];
  canEdit: boolean;
}) {
  const active = documents.filter((d) => d.status === "active");
  const removed = documents.filter((d) => d.status === "removed");
  const hasSigned = active.some((d) => d.kind === "signed_contract");
  const base = `/app/clients/${contract.clientId}/contracts/${contract.id}/documents`;
  return (
    <div className="flex flex-col gap-6">
      {active.length === 0 ? (
        <EmptyState
          message="No documents yet. Upload the signed contract, the SLA and anything else agreed with the client."
          noAction="The upload form is on this tab, below."
          help="clients-and-contracts"
        />
      ) : (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-sm text-fg-muted" data-testid="documents-count">
            {active.length} {active.length === 1 ? "document" : "documents"} on file
            {hasSigned ? "" : " · no signed contract yet"}
          </p>
          <ul className="m-0 flex list-none flex-col gap-3 p-0" aria-label="Documents">
            {active.map((doc) => (
              <li
                key={doc.id}
                className="flex flex-col gap-3 rounded-xl border border-line p-4"
                data-testid="contract-document"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs font-medium tracking-wide text-fg-muted uppercase">
                      {DOCUMENT_KIND_LABELS[doc.kind]}
                    </span>
                    <span className="font-medium break-words">{doc.title}</span>
                    <span className="text-sm break-words text-fg-muted">{uploadedLine(doc)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button asChild className="h-11 px-4">
                      <a
                        href={`${base}/${doc.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open ${doc.title}`}
                      >
                        Open
                      </a>
                    </Button>
                    <Button asChild variant="outline" className="h-11 px-4">
                      <a
                        href={`${base}/${doc.id}?download=1`}
                        rel="noopener noreferrer"
                        aria-label={`Download ${doc.title}`}
                      >
                        Download
                      </a>
                    </Button>
                  </div>
                </div>
                {canEdit ? (
                  <RemoveDocumentForm
                    clientId={contract.clientId}
                    contractId={contract.id}
                    documentId={doc.id}
                    title={doc.title}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}
      {canEdit ? (
        <DocumentUploadForm
          clientId={contract.clientId}
          contractId={contract.id}
          defaultKind={hasSigned ? "other" : "signed_contract"}
        />
      ) : null}
      {removed.length ? (
        <Section
          id="removed-documents"
          title="Removed"
          description="Kept on record. Their files can't be opened and are deleted 30 days after removal."
        >
          <ul
            className="m-0 flex list-none flex-col divide-y divide-line rounded-xl border border-line p-0"
            aria-label="Removed documents"
          >
            {removed.map((doc) => (
              <li
                key={doc.id}
                className="flex flex-col gap-1 px-4 py-3"
                data-testid="removed-document"
              >
                <span className="font-medium break-words">
                  {doc.title}{" "}
                  <span className="text-sm font-normal text-fg-muted">
                    · {DOCUMENT_KIND_LABELS[doc.kind]}
                  </span>
                </span>
                <span className="text-sm break-words text-fg-muted">
                  Removed {doc.removedAt ? formatDateTime(doc.removedAt) : ""}
                  {doc.removedByName ? ` by ${doc.removedByName}` : ""}
                  {doc.removedReason ? `: ${doc.removedReason}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}

/** A live per_job contract's recorded jobs (slice 6.1): each is billable at once. */
function JobsTab({
  contract,
  jobs,
  today,
  canRecord,
}: {
  contract: ContractDetail;
  jobs: RecordedJob[];
  today: string;
  canRecord: boolean;
}) {
  const base = `/app/clients/${contract.clientId}/contracts/${contract.id}`;
  const recordable =
    canRecord &&
    contract.status !== "draft" &&
    contract.goLiveDate !== null &&
    contract.goLiveDate <= today;
  const record = recordable ? (
    <Button asChild className="h-11 px-4">
      <Link href={`${base}/jobs/new`}>Record a completed job</Link>
    </Button>
  ) : null;
  const siteName = new Map(contract.sites.map((s) => [s.id, s.name]));
  if (jobs.length === 0) {
    return (
      <EmptyState
        message="No jobs recorded yet. A recorded job is billable at once, at the job rate in force on the day it was done."
        action={record}
        noAction="Only services companies with a live contract may record jobs."
        help="clients-and-contracts"
      />
    );
  }
  const active = jobs.filter((j) => j.status === "approved").length;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="m-0 text-sm text-fg-muted" data-testid="jobs-summary">
          {active} {active === 1 ? "job" : "jobs"} recorded
          {jobs.length > active ? ` · ${jobs.length - active} cancelled` : ""}. Jobs not billed yet
          show on Ready to bill.
        </p>
        {record}
      </div>
      <ul className="m-0 flex list-none flex-col gap-3 p-0" aria-label="Recorded jobs">
        {jobs.map((job) => {
          const label = `${job.description} on ${formatDate(job.workDate)}`;
          return (
            <li
              key={job.id}
              className="flex flex-col gap-2 rounded-xl border border-line p-4"
              data-testid="recorded-job"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium break-words">{job.description}</span>
                  <span className="text-sm text-fg-muted">
                    {/* A job on the hidden "No fixed site" (FP.2) has no visible site: none shown. */}
                    {formatDate(job.workDate)} ·{" "}
                    {siteName.has(job.siteId) ? `${siteName.get(job.siteId)} · ` : ""}
                    {job.quantity} ×{" "}
                    {formatRateKey({ role: job.role, band: job.band, unit: "job" })}
                  </span>
                  {job.status === "cancelled" ? (
                    <span className="text-sm text-fg-muted">
                      Cancelled{job.cancelReason ? `: ${job.cancelReason}` : ""}
                    </span>
                  ) : null}
                </div>
                <Status tone={job.status === "approved" ? "done" : "pending"}>
                  {job.status === "approved" ? "Billable" : "Cancelled"}
                </Status>
              </div>
              {canRecord && job.status === "approved" ? (
                <CancelJobForm
                  clientId={contract.clientId}
                  contractId={contract.id}
                  workUnitId={job.id}
                  label={label}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** What a draft contract still needs, first part first, and one button (slice 13.6). */
function NextPart({ next, activateHref }: { next: DraftNextPart; activateHref: string }) {
  const ready = next.button.href === activateHref;
  return (
    <section
      aria-label="Next step"
      data-testid="contract-next-part"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-4"
    >
      <div className="flex min-w-0 flex-[1_1_18rem] flex-col gap-1">
        <p className="m-0 font-semibold">{next.text}</p>
        <p className="m-0 text-sm text-fg-muted tabular-nums">
          {next.done} of {next.total} ready to activate
          {ready ? null : (
            <>
              {" · "}
              <Link href={activateHref}>See the whole list</Link>
            </>
          )}
        </p>
      </div>
      <Button asChild className="h-11 max-w-full rounded-lg px-5">
        <Link href={next.button.href} data-testid="contract-next-button">
          <span className="min-w-0 truncate">{next.button.label}</span>
        </Link>
      </Button>
    </section>
  );
}

async function ContractPage({
  params,
  searchParams,
}: {
  params: PageProps<"/app/clients/[clientId]/contracts/[contractId]">["params"];
  searchParams: PageProps<"/app/clients/[clientId]/contracts/[contractId]">["searchParams"];
}) {
  const [{ clientId, contractId }, query] = await Promise.all([params, searchParams]);
  const tab = parseTab(query.tab);
  const ctx = await clientsPageContext();
  const readsRebill =
    tab === "details" &&
    /^[0-9a-f-]{36}$/i.test(contractId) &&
    canReadRebillTerms(ctx.access) &&
    canSeeAreas(ctx.access, ["clients"]);
  const [contract, client, company, headcount, posts, documents, jobs, rebillTerms] =
    await Promise.all([
      loadContract(ctx.supabase, ctx.organisationId, clientId, contractId),
      loadClient(ctx.supabase, ctx.organisationId, clientId),
      getActiveCompany(),
      tab === "headcount" ? loadHeadcount(ctx.supabase, ctx.organisationId, contractId) : null,
      tab === "posts" ? loadPosts(ctx.supabase, ctx.organisationId, contractId, ctx.today) : null,
      tab === "documents" && /^[0-9a-f-]{36}$/i.test(contractId)
        ? listContractDocuments(ctx.supabase, ctx.organisationId, contractId)
        : Promise.resolve([]),
      tab === "jobs" && /^[0-9a-f-]{36}$/i.test(contractId)
        ? loadContractJobs(ctx.supabase, ctx.organisationId, contractId)
        : Promise.resolve([]),
      readsRebill ? loadRebillTerms(ctx.supabase, ctx.organisationId, contractId) : null,
    ]);
  if (!contract || !client) notFound();
  const today = ctx.today;
  const base = `/app/clients/${clientId}/contracts/${contract.id}`;
  // Slice 13.6: a draft leads with its next unfinished part, from the activate page's own checks.
  const loaded =
    ctx.canEditContracts && contract.status === "draft"
      ? await loadActivationPlan(ctx.supabase, ctx.organisationId, contract.id, { today })
      : null;
  const next = loaded
    ? draftNextPart({
        plan: loaded.plan,
        clientId,
        contractId: contract.id,
        versions: contract.versions.length,
        headcount: loaded.plan.posts.length,
        sites: loaded.context.sites,
        clientHasSites: client.sites.length > 0,
      })
    : null;

  return (
    <>
      <PageHeader
        back={{ href: `/app/clients/${clientId}?tab=contracts`, label: contract.clientName }}
        eyebrow={`${contract.clientName} · ${contract.reference}`}
        title={contract.name}
        description={`${CONTRACT_TYPE_LABELS[contract.type]} · ${dateRange(contract.startDate, contract.endDate)} · ${contract.sites.length} ${contract.sites.length === 1 ? "site" : "sites"}`}
        actions={
          <>
            <ContractStatusChip status={contract.status} />
            {ctx.canEditContracts && contract.status === "draft" ? (
              <Button asChild variant="outline" className="h-11 px-4">
                <Link href={`${base}/edit`}>Edit contract</Link>
              </Button>
            ) : null}
            {ctx.canEditContracts && contract.status === "active" && !contract.endReason ? (
              <Button asChild variant="outline" className="h-11 px-4">
                <Link href={`${base}/end`}>End contract</Link>
              </Button>
            ) : null}
          </>
        }
      />
      {next && !next.unfinishedTabs.some((t) => t === tab) ? (
        <NextPart next={next} activateHref={`${base}/activate`} />
      ) : null}
      <TabLinks
        base={base}
        current={tab}
        live={contract.status !== "draft"}
        jobs={contract.status !== "draft" && contract.type === "per_job"}
      />
      {tab === "details" ? (
        <DetailsTab
          contract={contract}
          termsLabel={inheritedTermsLabel(client.billingTermsDays, company?.paymentTermsDays ?? 30)}
          canSetVat={canSetContractVat(ctx.access)}
          canSetVatOff={
            canSetContractVatOff(ctx.access) && canSeeAreas(ctx.access, ["settings", "clients"])
          }
          rebill={
            rebillTerms
              ? {
                  terms: rebillTerms,
                  canSet:
                    canSetRebillTerms(ctx.access) &&
                    canSeeAreas(ctx.access, ["clients", "invoices"]),
                }
              : null
          }
          today={today}
          vatRegistered={company?.vatRegistered ?? false}
        />
      ) : null}
      {tab === "rates" ? (
        <>
          {contract.startedWithoutRates ? <WaitingSection ctx={ctx} contract={contract} /> : null}
          {contract.startedWithoutRates && contract.versions.length === 0 ? null : (
            <RatesTab contract={contract} today={today} canEdit={ctx.canEditContracts} />
          )}
        </>
      ) : null}
      {tab === "headcount" ? (
        <HeadcountTab
          contract={contract}
          lines={headcount ?? []}
          today={today}
          canEdit={ctx.canEditContracts}
        />
      ) : null}
      {tab === "posts" ? (
        <PostsTab
          contract={contract}
          posts={posts ?? []}
          today={today}
          canEdit={ctx.canEditContracts}
        />
      ) : null}
      {tab === "jobs" && contract.type === "per_job" && contract.status !== "draft" ? (
        <JobsTab
          contract={contract}
          jobs={jobs}
          today={today}
          canRecord={hasAnyPack(ctx.access, JOB_RECORDERS)}
        />
      ) : null}
      {tab === "documents" ? (
        <DocumentsTab contract={contract} documents={documents} canEdit={ctx.canEditContracts} />
      ) : null}
    </>
  );
}

export default function Page({
  params,
  searchParams,
}: PageProps<"/app/clients/[clientId]/contracts/[contractId]">) {
  return (
    <RouteGate href="/app/clients/[id]/contracts/[id]">
      <ContractPage params={params} searchParams={searchParams} />
    </RouteGate>
  );
}
