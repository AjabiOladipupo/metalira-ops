import { pageSay } from "@/server/identity/company-words";
import Link from "next/link";

import { CertificateFileButton, CertificateForm } from "@/components/certificates/certificate-form";
import { Status, type StatusTone } from "@/components/status";
import { hasAnyPack, canSeeArea } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import {
  expiryLabel,
  maskCertificateNumber,
  type CertificateState,
} from "@/lib/certificates/expiry";
import { CERTIFICATE_EDITORS, CERTIFICATE_READERS } from "@/lib/certificates/presets";
import {
  addCertificateAction,
  certificateFileLinkAction,
  startCertificateUploadAction,
} from "@/server/people/certificate-actions";
import { loadCertificateTypes, loadWorkerCertificates } from "@/server/people/certificates-data";
import type { PeoplePageContext } from "@/server/people/page-context";
import { canSeePii } from "@/server/people/pii-access";

import {
  ConfirmCertificateForm,
  RejectCertificateForm,
  RemindButton,
  RemoveCertificateForm,
} from "./certificate-row-forms";
import { RevealValue } from "./reveal-value";
import { Section } from "./display";

const TONE: Record<CertificateState, StatusTone> = {
  expired: "action",
  expiring: "partial",
  valid: "done",
  no_expiry: "done",
};

/** A pending upload that would expire before the certificate of its type in use now. */
function expiresEarlier(
  pending: { typeId: string; expiresOn: string | null },
  current: readonly { typeId: string; expiresOn: string | null }[],
): boolean {
  const active = current.find((a) => a.typeId === pending.typeId);
  if (!active || pending.expiresOn === null) return false;
  return active.expiresOn === null || pending.expiresOn < active.expiresOn;
}

/**
 * The person page's Certificates section (slice L2.16): current certificates with their expiry,
 * the masked number (Show for owner, super admin and HR, audited), the file, Remind and Remove for
 * editors, the add form, and the history. Line managers read their reportees' (RLS decides).
 */
export async function CertificatesSection({
  ctx,
  workerId,
  workerActive,
}: {
  ctx: PeoplePageContext;
  workerId: string;
  workerActive: boolean;
}) {
  const say = await pageSay();
  if (!hasAnyPack(ctx.access, CERTIFICATE_READERS) || !canSeeArea(ctx.access, "people"))
    return null;
  const canEdit = hasAnyPack(ctx.access, CERTIFICATE_EDITORS);
  const [types, mine] = await Promise.all([
    loadCertificateTypes(ctx.supabase, ctx.organisationId),
    loadWorkerCertificates(ctx.supabase, ctx.organisationId, workerId, ctx.today),
  ]);
  const canReveal = canSeePii(ctx.access, "certificate_number");
  const due = mine.current.filter((c) => c.state === "expired" || c.state === "expiring");
  const waitingNote =
    mine.waiting.length > 0 ? ` · ${mine.waiting.length} waiting for a check` : "";
  const description =
    mine.current.length === 0
      ? `None on file${waitingNote}.`
      : `${mine.current.length} on file${due.length > 0 ? ` · ${due.length} to renew` : ""}${waitingNote}`;

  return (
    <Section
      id="certificates"
      title="Certificates"
      description={description}
      actions={
        canEdit && workerActive && due.length > 1 ? (
          <RemindButton
            certificateIds={due.map((c) => c.id)}
            workerId={workerId}
            label={`Remind about ${due.length}`}
          />
        ) : null
      }
    >
      {mine.current.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="worker-certificates">
          {mine.current.map((c) => (
            <li
              key={c.id}
              className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 rounded-xl border border-line px-4 py-3"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-[15px] font-semibold">{c.typeName}</span>
                <Status tone={TONE[c.state]}>
                  {expiryLabel(c.expiresOn, c.warnDays, ctx.today)}
                </Status>
                <span className="text-sm text-fg-muted">
                  {c.issuedOn ? `Issued ${formatDate(c.issuedOn)} · ` : ""}
                  {c.source === "worker" ? say("Uploaded by the {worker}") : "Added by a manager"}
                </span>
                {c.numberLast4 ? (
                  <span className="text-sm">
                    No.{" "}
                    <RevealValue
                      workerId={workerId}
                      field="certificate_number"
                      masked={maskCertificateNumber(c.numberLast4)}
                      canReveal={canReveal}
                      certificateId={c.id}
                    />
                  </span>
                ) : null}
              </div>
              <div className="flex flex-col items-start gap-2">
                {c.hasFile ? (
                  <CertificateFileButton certificateId={c.id} open={certificateFileLinkAction} />
                ) : null}
                {canEdit && workerActive && (c.state === "expired" || c.state === "expiring") ? (
                  <RemindButton certificateIds={[c.id]} workerId={workerId} />
                ) : null}
                {canEdit ? (
                  <RemoveCertificateForm
                    certificateId={c.id}
                    workerId={workerId}
                    typeName={c.typeName}
                  />
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {mine.waiting.length > 0 ? (
        <ul
          className="m-0 flex list-none flex-col gap-2 p-0"
          data-testid="worker-certificates-waiting"
        >
          {mine.waiting.map((c) => (
            <li
              key={c.id}
              className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 rounded-xl border border-dashed border-line px-4 py-3"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-[15px] font-semibold">{c.typeName}</span>
                <Status tone="pending">Waiting for a check</Status>
                <span className="text-sm text-fg-muted">
                  {say("Uploaded by the {worker} ")}
                  {formatDate(c.createdAt.slice(0, 10))}
                  {c.expiresOn ? ` · expiry ${formatDate(c.expiresOn)}` : " · no expiry date"}
                  {c.issuedOn ? ` · issued ${formatDate(c.issuedOn)}` : ""}
                </span>
                {c.numberLast4 ? (
                  <span className="text-sm">
                    No.{" "}
                    <RevealValue
                      workerId={workerId}
                      field="certificate_number"
                      masked={maskCertificateNumber(c.numberLast4)}
                      canReveal={canReveal}
                      certificateId={c.id}
                    />
                  </span>
                ) : null}
                <span className="text-sm text-fg-muted">
                  Until it is confirmed, the certificate before stays in use.
                </span>
                {expiresEarlier(c, mine.current) ? (
                  <span className="text-sm font-medium" data-testid="certificate-expires-earlier">
                    This one expires before the {c.typeName} in use now. Check the dates before you
                    confirm.
                  </span>
                ) : null}
              </div>
              <div className="flex flex-col items-start gap-2">
                {c.hasFile ? (
                  <CertificateFileButton certificateId={c.id} open={certificateFileLinkAction} />
                ) : null}
                {canEdit && workerActive ? (
                  <ConfirmCertificateForm
                    certificateId={c.id}
                    workerId={workerId}
                    typeName={c.typeName}
                  />
                ) : null}
                {canEdit ? (
                  <RejectCertificateForm
                    certificateId={c.id}
                    workerId={workerId}
                    typeName={c.typeName}
                  />
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {canEdit && workerActive ? (
        <details
          className="rounded-xl border border-line px-4 py-3"
          open={mine.current.length === 0}
        >
          <summary className="cursor-pointer text-sm font-semibold">Add a certificate</summary>
          <div className="pt-4">
            {types.some((t) => t.status === "active") ? (
              <CertificateForm
                types={types.filter((t) => t.status === "active")}
                start={startCertificateUploadAction}
                add={addCertificateAction}
                workerId={workerId}
                today={ctx.today}
              />
            ) : (
              <p className="m-0 text-sm text-fg-muted">
                No certificate types yet.{" "}
                <Link href="/app/settings/certificates">Set them up in Settings</Link>.
              </p>
            )}
          </div>
        </details>
      ) : null}

      {mine.history.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium text-fg-muted">
            History · {mine.history.length}
          </summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0 text-fg-muted">
            {mine.history.map((c) => (
              <li key={c.id}>
                {c.typeName}
                {c.expiresOn ? ` · expiry ${formatDate(c.expiresOn)}` : ""}
                {c.numberLast4 ? ` · ${maskCertificateNumber(c.numberLast4)}` : ""} ·{" "}
                {c.status === "replaced"
                  ? "replaced"
                  : c.status === "rejected"
                    ? `not accepted: ${c.rejectedReason ?? ""}`
                    : `removed: ${c.removedReason ?? ""}`}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Section>
  );
}
