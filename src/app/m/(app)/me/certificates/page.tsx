import type { Metadata } from "next";
import { Suspense } from "react";

import { CertificateFileButton, CertificateForm } from "@/components/certificates/certificate-form";
import { Illustration } from "@/components/illustration";
import { Status, type StatusTone } from "@/components/status";
import { addDays, formatDate, lagosToday } from "@/lib/dates";
import {
  expiryLabel,
  maskCertificateNumber,
  type CertificateState,
} from "@/lib/certificates/expiry";
import { workerMessages } from "@/lib/messages/worker";
import { createServerSupabase } from "@/lib/supabase/server";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import {
  addOwnCertificateAction,
  ownCertificateFileLinkAction,
  startOwnCertificateUploadAction,
} from "@/server/people/own-certificate-actions";
import { loadCertificateTypes, loadWorkerCertificates } from "@/server/people/certificates-data";

import { WorkerTopBar } from "../../../_components/worker-top-bar";

export const metadata: Metadata = { title: "Certificates" };

const TONE: Record<CertificateState, StatusTone> = {
  expired: "action",
  expiring: "partial",
  valid: "done",
  no_expiry: "done",
};

async function Certificates() {
  const session = await requireWorkerPageSession();
  const supabase = await createServerSupabase();
  const today = lagosToday();
  const [types, mine] = await Promise.all([
    loadCertificateTypes(supabase, session.organisationId),
    loadWorkerCertificates(supabase, session.organisationId, session.workerId, today),
  ]);
  const active = types.filter((t) => t.status === "active");
  const firstDue = mine.current.find((c) => c.state === "expired" || c.state === "expiring");
  // Uploads not accepted in the last 30 days, with the reason, unless a newer one is waiting or
  // was accepted since.
  const cutoff = addDays(today, -30);
  const rejected = mine.history.filter(
    (c) =>
      c.status === "rejected" &&
      c.checkedAt !== null &&
      c.checkedAt.slice(0, 10) >= cutoff &&
      ![...mine.waiting, ...mine.current].some(
        (n) => n.typeId === c.typeId && n.createdAt > c.createdAt,
      ),
  );

  return (
    <>
      {mine.current.length === 0 && mine.waiting.length === 0 ? (
        <section
          data-testid="my-certificates-empty"
          className="flex items-center gap-3 rounded-xl border border-dashed border-line px-4 py-3"
        >
          <p className="m-0 min-w-0 flex-1 text-sm text-fg-muted">
            No certificates on file yet. Upload your licence or training certificate below.
          </p>
          <Illustration name="worker-profile" size="worker" decorative />
        </section>
      ) : mine.current.length === 0 ? null : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="my-certificates">
          {mine.current.map((c) => (
            <li key={c.id} className="flex flex-col gap-1 rounded-xl border border-line px-4 py-3">
              <span className="text-[15px] font-semibold">{c.typeName}</span>
              <Status tone={TONE[c.state]}>{expiryLabel(c.expiresOn, c.warnDays, today)}</Status>
              <span className="text-sm text-fg-muted">
                {[
                  c.numberLast4 ? `No. ${maskCertificateNumber(c.numberLast4)}` : null,
                  c.issuedOn ? `Issued ${formatDate(c.issuedOn)}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "Added " + formatDate(c.createdAt.slice(0, 10))}
              </span>
              {c.hasFile ? (
                <CertificateFileButton certificateId={c.id} open={ownCertificateFileLinkAction} />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {mine.waiting.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="my-certificates-waiting">
          {mine.waiting.map((c) => (
            <li
              key={c.id}
              className="flex flex-col gap-1 rounded-xl border border-dashed border-line px-4 py-3"
            >
              <span className="text-[15px] font-semibold">{c.typeName}</span>
              <Status tone="pending">Waiting for a check</Status>
              <span className="text-sm text-fg-muted">
                {[
                  `Uploaded ${formatDate(c.createdAt.slice(0, 10))}`,
                  c.numberLast4 ? `No. ${maskCertificateNumber(c.numberLast4)}` : null,
                  c.expiresOn ? `Expiry ${formatDate(c.expiresOn)}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {c.hasFile ? (
                <CertificateFileButton certificateId={c.id} open={ownCertificateFileLinkAction} />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {rejected.length > 0 ? (
        <ul
          className="m-0 flex list-none flex-col gap-2 p-0"
          data-testid="my-certificates-rejected"
        >
          {rejected.map((c) => (
            <li key={c.id} className="flex flex-col gap-1 rounded-xl border border-line px-4 py-3">
              <span className="text-[15px] font-semibold">{c.typeName}</span>
              <Status tone="action">Not accepted</Status>
              <span className="text-sm">{c.rejectedReason}</span>
              <span className="text-sm text-fg-muted">Upload it again below.</span>
            </li>
          ))}
        </ul>
      ) : null}
      <section aria-labelledby="upload-renewal" className="flex flex-col gap-3">
        <h2 id="upload-renewal" className="m-0 font-display text-lg font-bold">
          Upload a renewal
        </h2>
        <p className="m-0 text-sm text-fg-muted">
          Your company checks each upload first. Until then, the one you have of the same type stays
          in use.
        </p>
        <CertificateForm
          types={active}
          start={startOwnCertificateUploadAction}
          add={addOwnCertificateAction}
          workerId={session.workerId}
          today={today}
          large
          submitLabel="Upload"
          savedNote="sent for a check"
          defaultTypeId={firstDue?.typeId}
        />
      </section>
    </>
  );
}

/** The worker's own certificates and licences, and "Upload a renewal" (slice L2.16). */
export default function MyCertificatesPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/me", label: workerMessages.back.me }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">Certificates</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-5 px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Certificates />
        </Suspense>
      </div>
    </main>
  );
}
