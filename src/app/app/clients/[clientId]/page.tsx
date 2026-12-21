import { hasAnyPack } from "@/lib/access";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { ListSelectionBar } from "@/components/list-export";
import { PageHeader } from "@/components/page-header";
import { OrTooManyRows } from "@/app/app/_components/too-many-rows";
import {
  RowCheckbox,
  RowSelection,
  SelectAllCheckbox,
  selectableRowClass,
} from "@/components/row-selection";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { paymentTermsLabel } from "@/lib/company";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/dates";
import { formatRateSummary } from "@/lib/rate-cards";
import { loadClient, type ClientDetail } from "@/server/business/clients-data";
import { CONTRACT_TYPE_LABELS } from "@/server/business/contract-schemas";
import {
  currentOrNextVersion,
  listContracts,
  type ContractRow,
} from "@/server/business/contracts-data";
import { CONTACT_ROLE_HINTS, CONTACT_ROLE_LABELS, CONTACT_ROLES } from "@/server/business/schemas";
import { getActiveCompany } from "@/server/identity/company-data";
import { listClientSites, summariseSites, type SiteRow } from "@/server/sites/sites-data";

import { RouteGate } from "../../_shell/slots";
import { DetailList, Section, plural } from "../../people/_components/display";
import { AddContactForm, ClientStatusForm, ContactRowForm } from "../_components/contact-forms";
import { clientsPageContext, type ClientsPageContext } from "../_components/context";
import { ClientNextStep } from "../_components/client-next-step";
import { ContractStatusChip } from "../_components/contract-status";
import { CLIENT_INVOICE_READERS, ClientInvoicesTab } from "../_components/invoices-tab";
import { TaxSettingsForm } from "../_components/tax-settings-form";

export const metadata: Metadata = { title: "Client" };

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "sites", label: "Sites" },
  { id: "contracts", label: "Contracts" },
  { id: "contacts", label: "Contacts" },
  { id: "invoices", label: "Invoices" },
] as const;
type TabId = (typeof TABS)[number]["id"];

function parseTab(value: string | string[] | undefined): TabId {
  const raw = Array.isArray(value) ? value[0] : value;
  return TABS.find((t) => t.id === raw)?.id ?? "overview";
}

/** Underlined tab links, as on the worker profile board. Each tab is its own URL. */
function TabLinks({ clientId, current }: { clientId: string; current: TabId }) {
  return (
    <nav aria-label="Client sections" className="-mx-1 overflow-x-auto border-b border-line">
      <ul className="m-0 flex list-none gap-1 p-0 px-1">
        {TABS.map((tab) => {
          const active = tab.id === current;
          return (
            <li key={tab.id}>
              <Link
                href={
                  tab.id === "overview"
                    ? `/app/clients/${clientId}`
                    : `/app/clients/${clientId}?tab=${tab.id}`
                }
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
        })}
      </ul>
    </nav>
  );
}

function Overview({
  client,
  companyTermsDays,
  canEdit,
  canEditTax,
}: {
  client: ClientDetail;
  companyTermsDays: number;
  canEdit: boolean;
  canEditTax: boolean;
}) {
  const billing = client.contacts.find((c) => c.role === "billing" && c.isPrimary);
  return (
    <div className="flex flex-col gap-8">
      {client.needsDetails && client.status === "active" ? (
        <p
          className="m-0 rounded-lg border border-line bg-surface px-4 py-3 text-sm"
          data-testid="needs-details"
        >
          Add{" "}
          {[!client.billingAddress && "a billing address", !billing && "a billing contact"]
            .filter(Boolean)
            .join(" and ")}{" "}
          before invoicing {client.name}.
        </p>
      ) : null}
      <Section
        id="billing"
        title="Billing details"
        actions={
          canEdit ? (
            <Button asChild variant="outline" className="h-11 px-4">
              <Link href={`/app/clients/${client.id}/edit`}>Edit details</Link>
            </Button>
          ) : null
        }
      >
        <DetailList
          items={[
            { label: "Registered name", value: client.legalName },
            { label: "CAC RC number", value: client.rcNumber },
            { label: "Tax ID (TIN)", value: client.tin },
            {
              label: "Billing address",
              value: client.billingAddress ? (
                <span className="whitespace-pre-line">{client.billingAddress}</span>
              ) : null,
            },
            { label: "State", value: client.state },
            {
              label: "Payment terms",
              value:
                client.billingTermsDays === null
                  ? `Company terms (${paymentTermsLabel(companyTermsDays)})`
                  : paymentTermsLabel(client.billingTermsDays),
            },
            {
              label: "Primary billing contact",
              value: billing ? `${billing.name} · ${billing.email}` : null,
              testId: "primary-billing",
            },
          ]}
        />
      </Section>
      {client.notes ? (
        <Section id="notes" title="Notes" description="For your team only.">
          <p className="m-0 text-[15px] whitespace-pre-line">{client.notes}</p>
        </Section>
      ) : null}
      <Section
        id="tax"
        title="Tax"
        description="The WHT rate is set on each contract's rate lines by service type. These say how this client pays."
      >
        <DetailList
          items={[
            {
              label: "Withholding tax",
              value:
                client.deductsWht === "expected"
                  ? "Deducts WHT from payments"
                  : "Doesn't deduct WHT",
              testId: "client-deducts-wht",
            },
            {
              label: "VAT",
              value: client.withholdsVat
                ? "Pays the VAT to the tax authority itself"
                : "Pays the VAT with each payment",
              testId: "client-withholds-vat",
            },
          ]}
        />
        {canEditTax ? (
          <TaxSettingsForm
            clientId={client.id}
            deductsWht={client.deductsWht}
            withholdsVat={client.withholdsVat}
          />
        ) : null}
      </Section>
      {canEdit ? (
        <Section
          id="status"
          title={client.status === "active" ? "Archive" : "Archived"}
          description={
            client.status === "active"
              ? "Archived clients leave the list but keep their sites, contracts and invoices. You can restore them."
              : "This client is archived. Restore it to work for it again."
          }
        >
          <ClientStatusForm clientId={client.id} status={client.status} />
        </Section>
      ) : null}
    </div>
  );
}

function SiteState({ site }: { site: SiteRow }) {
  if (site.status === "archived") return <Status tone="pending">Archived</Status>;
  if (site.needsDetails) return <Status tone="action">Needs details</Status>;
  return <Status tone="done">Ready</Status>;
}

function firstLine(text: string | null): string | null {
  return text ? (text.split(/\r?\n/)[0] ?? null) : null;
}

function geofenceLabel(site: SiteRow): string {
  if (site.geofence === "outline") return "Drawn outline";
  if (site.geofence === "circle") return `${site.radiusM.toLocaleString("en-NG")} m circle`;
  return "No geofence";
}

async function Sites({
  client,
  canEdit,
  supabase,
  organisationId,
}: {
  client: ClientDetail;
  canEdit: boolean;
  supabase: ClientsPageContext["supabase"];
  organisationId: string;
}) {
  const sites = await listClientSites(supabase, organisationId, client.id);
  const addSite =
    canEdit && client.status === "active" ? (
      <Button asChild className="h-11 px-5">
        <Link href={`/app/clients/${client.id}/sites/new`}>Add site</Link>
      </Button>
    ) : null;
  if (sites.length === 0) {
    return (
      <EmptyState
        message={
          addSite
            ? "No sites yet. Add the places your people work."
            : "No sites yet. Ask an owner or an operations manager to add the places your people work."
        }
        action={addSite}
        noAction="Roles that may not add sites are told who can."
        help="add-a-site"
      />
    );
  }
  const summary = summariseSites(sites);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 text-sm text-fg-muted" data-testid="sites-summary">
          {plural(summary.active, "active site", "active sites")}
          {summary.withoutGeofence
            ? ` · ${summary.withoutGeofence.toLocaleString("en-NG")} without a geofence`
            : " · all with a geofence"}
          {summary.checkpoints
            ? ` · ${plural(summary.checkpoints, "checkpoint", "checkpoints")}`
            : ""}
        </p>
        {addSite}
      </div>
      {/* Slice U.2: tick sites to export them. */}
      <RowSelection
        rowIds={sites.map((site) => site.id)}
        matchingCount={sites.length}
        noun={{ one: "site", many: "sites" }}
      >
        <div className="flex items-center gap-2 px-1">
          <SelectAllCheckbox label="Select all sites" />
          <span aria-hidden className="text-sm text-fg-muted">
            Select all
          </span>
        </div>
        <ListSelectionBar
          params={{ list: "sites", clientId: client.id }}
          noun={{ one: "site", many: "sites" }}
        />
        <ul className="m-0 flex list-none flex-col divide-y divide-line rounded-xl border border-line p-0">
          {sites.map((site) => (
            <li key={site.id} className={cn("flex items-center pl-3", selectableRowClass)}>
              <RowCheckbox rowId={site.id} label={`Select ${site.name}`} />
              <Link
                href={`/app/clients/${client.id}/sites/${site.id}`}
                className="flex min-h-14 min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 text-foreground no-underline hover:bg-surface"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="font-semibold">{site.name}</span>
                  <span className="text-xs text-fg-muted">
                    {[firstLine(site.address), site.state].filter(Boolean).join(", ") ||
                      "No address"}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-3 text-sm">
                  <span className="text-fg-muted" data-testid="site-geofence">
                    {geofenceLabel(site)}
                  </span>
                  <span className="text-fg-muted tabular-nums">
                    {plural(site.checkpointCount, "checkpoint", "checkpoints")}
                  </span>
                  <SiteState site={site} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </RowSelection>
    </div>
  );
}

function Contacts({ client, canEdit }: { client: ClientDetail; canEdit: boolean }) {
  return (
    <div className="flex flex-col gap-8">
      {CONTACT_ROLES.map((role) => {
        const contacts = client.contacts.filter((c) => c.role === role);
        return (
          <Section
            key={role}
            id={`contacts-${role}`}
            title={`${CONTACT_ROLE_LABELS[role]} contacts`}
            description={CONTACT_ROLE_HINTS[role]}
          >
            {contacts.length === 0 ? (
              <p className="m-0 text-sm text-fg-muted">None yet.</p>
            ) : canEdit ? (
              contacts.map((c) => (
                <div key={c.id} className="flex flex-col gap-1">
                  {c.isPrimary ? <Status tone="done">Primary</Status> : null}
                  <ContactRowForm contact={c} roleLabel={CONTACT_ROLE_LABELS[role]} />
                </div>
              ))
            ) : (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {contacts.map((c) => (
                  <li key={c.id} className="text-[15px]">
                    <span className="font-medium">{c.name}</span> · {c.email}
                    {c.isPrimary ? " · Primary" : ""}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        );
      })}
      {canEdit ? (
        <Section id="add-contact" title="Add contact">
          <AddContactForm clientId={client.id} />
        </Section>
      ) : null}
    </div>
  );
}

function Contracts({
  client,
  contracts,
  canEdit,
  today,
}: {
  client: ClientDetail;
  contracts: ContractRow[];
  canEdit: boolean;
  today: string;
}) {
  const add = canEdit ? (
    <Button asChild className="h-11 px-4">
      <Link href={`/app/clients/${client.id}/contracts/new`}>Add contract</Link>
    </Button>
  ) : null;
  if (contracts.length === 0) {
    return (
      <EmptyState
        message={
          add
            ? "No contracts yet. Add what you do for this client and on what terms."
            : "No contracts yet. Ask an owner or an operations manager to add what you do for this client."
        }
        action={add}
        noAction="Roles that may not add contracts are told who can."
        help="clients-and-contracts"
      />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {add ? <div className="flex justify-end">{add}</div> : null}
      <ul
        aria-label="Contracts"
        className="m-0 flex list-none flex-col divide-y divide-line rounded-xl border border-line p-0"
      >
        {contracts.map((contract) => {
          const version = currentOrNextVersion(contract.versions, today);
          return (
            <li key={contract.id}>
              <Link
                href={`/app/clients/${client.id}/contracts/${contract.id}`}
                className="flex flex-col gap-1 px-4 py-3 no-underline hover:bg-surface"
              >
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    {contract.name}{" "}
                    <span className="text-sm font-normal text-fg-muted">{contract.reference}</span>
                  </span>
                  <ContractStatusChip status={contract.status} />
                </span>
                <span className="text-sm text-fg-muted">
                  {CONTRACT_TYPE_LABELS[contract.type]} · from {formatDate(contract.startDate)}
                  {contract.endDate ? ` to ${formatDate(contract.endDate)}` : ""} ·{" "}
                  {contract.siteCount} {contract.siteCount === 1 ? "site" : "sites"}
                </span>
                <span className="text-sm text-foreground" data-testid="contract-rates">
                  {version ? formatRateSummary(version.lines) : "No rate card yet"}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

async function ClientPage({
  params,
  searchParams,
}: {
  params: PageProps<"/app/clients/[clientId]">["params"];
  searchParams: PageProps<"/app/clients/[clientId]">["searchParams"];
}) {
  const [{ clientId }, query] = await Promise.all([params, searchParams]);
  const tab = parseTab(query.tab);
  const ctx = await clientsPageContext();
  const [client, company, contracts] = await Promise.all([
    loadClient(ctx.supabase, ctx.organisationId, clientId),
    getActiveCompany(),
    listContracts(ctx.supabase, ctx.organisationId, { clientId }),
  ]);
  if (!client) notFound();
  const activeContracts = contracts.filter((c) => c.status === "active").length;
  const draftList = contracts.filter((c) => c.status === "draft");

  const activeSites = client.sites.filter((s) => s.status === "active").length;
  const status =
    client.status === "archived" ? (
      <Status tone="pending">Archived</Status>
    ) : client.needsDetails ? (
      <Status tone="action">Needs details</Status>
    ) : (
      <Status tone="done">Active</Status>
    );

  return (
    <>
      <PageHeader
        back={{ href: "/app/clients", label: "Clients" }}
        eyebrow="Client"
        title={client.name}
        description={`${activeSites.toLocaleString("en-NG")} ${
          activeSites === 1 ? "site" : "sites"
        } · ${client.contacts.length.toLocaleString("en-NG")} ${
          client.contacts.length === 1 ? "contact" : "contacts"
        } · ${
          contracts.length === 0
            ? "no contracts yet"
            : `${contracts.length.toLocaleString("en-NG")} ${contracts.length === 1 ? "contract" : "contracts"}, ${activeContracts.toLocaleString("en-NG")} active`
        }`}
        actions={status}
      />
      {/* The overview already says what billing details are missing, beside its Edit button. */}
      {client.status === "active" && !(tab === "overview" && client.needsDetails) ? (
        <ClientNextStep
          ctx={ctx}
          client={{ id: client.id, name: client.name, needsDetails: client.needsDetails }}
          activeContracts={activeContracts}
          draftContracts={draftList.length}
          draftContractId={draftList.length === 1 ? (draftList[0]?.id ?? null) : null}
        />
      ) : null}
      <TabLinks clientId={client.id} current={tab} />
      {tab === "overview" ? (
        <Overview
          client={client}
          companyTermsDays={company?.paymentTermsDays ?? 30}
          canEdit={ctx.canEdit}
          canEditTax={ctx.canEditClientTax}
        />
      ) : null}
      {tab === "sites" ? (
        <Sites
          client={client}
          canEdit={ctx.canEdit}
          supabase={ctx.supabase}
          organisationId={ctx.organisationId}
        />
      ) : null}
      {tab === "contracts" ? (
        <Contracts
          client={client}
          contracts={contracts}
          canEdit={ctx.canEditContracts}
          today={ctx.today}
        />
      ) : null}
      {tab === "contacts" ? <Contacts client={client} canEdit={ctx.canEditContacts} /> : null}
      {tab === "invoices" ? (
        hasAnyPack(ctx.access, CLIENT_INVOICE_READERS) ? (
          <OrTooManyRows
            render={() =>
              ClientInvoicesTab({ ctx, clientId: client.id, deductsWht: client.deductsWht })
            }
          />
        ) : (
          <p className="m-0 text-sm text-fg-muted">
            Invoices are for the owner, admins, Finance and operations managers.
          </p>
        )
      ) : null}
    </>
  );
}

export default function Page({ params, searchParams }: PageProps<"/app/clients/[clientId]">) {
  return (
    <RouteGate href="/app/clients/[id]">
      <ClientPage params={params} searchParams={searchParams} />
    </RouteGate>
  );
}
