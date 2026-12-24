import { Download } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { personHref } from "@/lib/person-tabs";
import { canSeeArea, companyOffParts, hasAnyPack, isOwner } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import {
  COMPANY_EXPORTERS,
  COMPANY_EXPORTS_PER_DAY,
  COMPANY_EXPORTS_PER_HOUR,
  EXPORT_FILE_BYTES_CAP,
  EXPORT_FILE_COUNT_CAP,
  RETENTION_MONTHS,
  WORKER_EXPORTERS,
  addMonthsIso,
  formatBytes,
} from "@/lib/data-export";
import { formatDate, lagosToday, todayIn } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadClosure } from "@/server/data-export/closure";
import { LEFT_OUT_BUCKETS, loadStorageSummary } from "@/server/data-export/company-export";
import { loadFileParts } from "@/server/data-export/file-parts";
import { EXPORT_LINK_SECONDS, signedExportLink } from "@/server/data-export/links";
import { loadOpenDataRequests } from "@/server/data-export/requests";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../../_shell/slots";
import { CloseAccountForm, ReopenAccountForm } from "./closure-forms";

export const metadata: Metadata = { title: "Data and export" };

function Section({
  id,
  title,
  description,
  children,
  testId,
}: {
  id: string;
  title: string;
  description?: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-4 border-t border-line pt-7"
      data-testid={testId}
    >
      <div className="flex flex-col gap-1">
        <h2 id={id} className="m-0 type-h2">
          {title}
        </h2>
        {description ? <p className="m-0 max-w-2xl text-sm text-fg-muted">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * Settings > Data and export (slice 9.2): the company's full export (owner and super admin), the
 * people's data requests waiting (also HR), and closing the account (owners). Each export link is
 * signed for the viewer at render and works for 15 minutes; the download checks everything again.
 */
async function DataSettings() {
  const session = await getPageSession();
  const active = session?.active;
  if (!session || !active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = active;
  const supabase = await createServerSupabase();
  const { data: org } = await supabase
    .from("organisations")
    .select("timezone")
    .eq("id", organisationId)
    .maybeSingle();
  const today = todayIn(org?.timezone ?? "Africa/Lagos");
  const offParts = companyOffParts(access);
  const exportsCompany = hasAnyPack(access, COMPANY_EXPORTERS) && canSeeArea(access, "settings");
  const seesRequests = hasAnyPack(access, WORKER_EXPORTERS) && canSeeArea(access, "people");
  const owner = isOwner(access);

  const [closure, summary, requests] = await Promise.all([
    loadClosure(supabase, organisationId),
    exportsCompany ? loadStorageSummary(supabase, organisationId) : Promise.resolve(null),
    seesRequests ? loadOpenDataRequests(supabase, organisationId) : Promise.resolve([]),
  ]);
  // Only a company whose files don't fit in one download needs them in parts (slice 2.1).
  const parts =
    exportsCompany && summary && !summary.fits
      ? ((await loadFileParts(supabase, organisationId)) ?? [])
      : [];
  const linkOwner = { organisationId, userId: session.user.id };
  const withFiles =
    exportsCompany && summary?.fits
      ? signedExportLink({ kind: "company", withFiles: true }, linkOwner)
      : null;
  const withoutFiles = exportsCompany
    ? signedExportLink({ kind: "company", withFiles: false }, linkOwner)
    : null;

  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Data and export"
        description="Download everything the company holds, answer a person's request for their data, or close the account."
      />

      {closure ? (
        <div
          role="status"
          data-testid="closure-banner"
          className="flex flex-col gap-1 rounded-xl border border-foreground bg-surface p-4 text-sm"
        >
          <span className="text-base font-semibold">
            Account closed on {formatDate(closure.closedOn)}
          </span>
          <span>
            The company&apos;s data is due for deletion on{" "}
            <strong data-testid="deletion-date">{formatDate(closure.deletionDueOn)}</strong>.
            Download the full export before then.
          </span>
        </div>
      ) : null}

      {exportsCompany ? (
        <Section
          id="company-export"
          title="Company export"
          description="A ZIP of every table the company holds, one CSV each, with the documents and photos kept for it and a README that explains each file. Built when you click, never stored or emailed."
          testId="company-export"
        >
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm">
            <li>
              Files:{" "}
              {summary
                ? `${summary.files} files, ${formatBytes(summary.sizeBytes)}`
                : "not counted"}
              .
            </li>
            <li>
              Personal numbers (NIN, bank account, RSA PIN) stay encrypted. A person&apos;s own
              export, from their page, has theirs in full.
            </li>
            <li>
              Included even when switched off: parts of the app turned off for your company
              {offParts.length > 0 ? ` (now ${offParts.join(", ")})` : ""}, with their records and
              files. Parts your own role hides are left out, and the README names them.
            </li>
            <li>
              Left out: {LEFT_OUT_BUCKETS.map((b) => b.split(" (")[0]!.toLowerCase()).join(", ")}.
            </li>
            <li>
              At most {COMPANY_EXPORTS_PER_HOUR} exports an hour and {COMPANY_EXPORTS_PER_DAY} a
              day. A large export can take a few minutes.
            </li>
          </ul>
          {summary && !summary.fits ? (
            <p
              className="m-0 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm"
              role="note"
            >
              The files are more than one export carries ({EXPORT_FILE_COUNT_CAP} files,{" "}
              {formatBytes(EXPORT_FILE_BYTES_CAP)}). Download the data without files, then each part
              of the files below.
            </p>
          ) : null}
          <div className="flex flex-col gap-3 rounded-xl bg-surface p-4 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-[13px] text-fg-muted">
              The links work for {EXPORT_LINK_SECONDS / 60} minutes, for you only. Reload the page
              for new ones.
            </span>
            <div className="flex flex-col gap-2 sm:flex-row">
              {withFiles ? (
                <Button asChild>
                  <a href={withFiles.href} download data-testid="export-with-files">
                    <Download strokeWidth={1.75} aria-hidden />
                    Download with files
                  </a>
                </Button>
              ) : null}
              {withoutFiles ? (
                <Button asChild variant={withFiles ? "outline" : "default"}>
                  <a href={withoutFiles.href} download data-testid="export-without-files">
                    <Download strokeWidth={1.75} aria-hidden />
                    Download without files
                  </a>
                </Button>
              ) : null}
            </div>
          </div>
          {parts.length > 0 ? (
            <div className="flex flex-col gap-2" data-testid="file-parts">
              <h3 className="m-0 text-base font-semibold">Files in parts</h3>
              <p className="m-0 max-w-2xl text-sm text-fg-muted">
                By the year each file was stored. Unzip every part into one folder to have them all.
                Files added later go at the end, so a part you already have stays the same. The same
                person should download every part: an owner&apos;s parts hold a few files a super
                admin&apos;s don&apos;t.
              </p>
              <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-2 p-0">
                {parts.map((p) => (
                  <li key={p.part}>
                    <a
                      href={signedExportLink({ kind: "files", part: p.part }, linkOwner).href}
                      download
                      className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface"
                    >
                      <span className="flex flex-col">
                        <span className="text-[15px] font-semibold">{p.label}</span>
                        <span className="text-sm text-fg-muted tabular-nums">
                          {p.files} {p.files === 1 ? "file" : "files"}, {formatBytes(p.sizeBytes)}
                        </span>
                      </span>
                      <Download strokeWidth={1.75} className="size-4 shrink-0" aria-hidden />
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Section>
      ) : null}

      {seesRequests ? (
        <Section
          id="data-requests"
          title="Data requests"
          description="People who asked for a copy of their data from the worker app. Make the copy from their page and give it to them; it holds their personal numbers in full."
          testId="data-requests"
        >
          {requests.length === 0 ? (
            <p className="m-0 text-sm text-fg-muted">No one is waiting.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {requests.map((r) => (
                <li
                  key={r.id}
                  className="flex flex-col gap-1 rounded-xl border border-line px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                  data-testid="data-request-row"
                >
                  <span className="text-[15px] font-medium">
                    {r.name}{" "}
                    {r.staffId ? <span className="text-fg-muted">({r.staffId})</span> : null}
                  </span>
                  <span className="flex flex-wrap items-center gap-3 text-sm">
                    <span className="text-fg-muted">
                      Asked {formatDate(lagosToday(new Date(r.requestedAt)))}
                    </span>
                    <Link href={personHref(r.workerId, "data-request")} className="text-signal">
                      Open their page
                    </Link>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      ) : null}

      <Section
        id="close-account"
        title="Close the account"
        description={`When a company leaves, its data is kept for ${RETENTION_MONTHS} months and then deleted. An owner closes the account; any owner can reopen it until the deletion date.`}
        testId="close-account"
      >
        {!owner ? (
          <p className="m-0 text-sm text-fg-muted">
            {closure
              ? "Only an owner can reopen the account."
              : "Only an owner can close the account."}
          </p>
        ) : closure ? (
          <ReopenAccountForm />
        ) : (
          <CloseAccountForm deletionDue={formatDate(addMonthsIso(today, RETENTION_MONTHS))} />
        )}
      </Section>
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/data">
      <DataSettings />
    </RouteGate>
  );
}
