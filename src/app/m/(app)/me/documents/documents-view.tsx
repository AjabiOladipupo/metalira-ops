import { DocumentUploadForm } from "@/components/documents/document-upload";
import { OpenDocumentButton } from "@/components/documents/open-document";
import { Status, type StatusTone } from "@/components/status";
import { certificateState, expiryLabel } from "@/lib/certificates/expiry";
import { addDays, formatDate, lagosToday } from "@/lib/dates";
import type { MyDocuments } from "@/lib/staff-documents";
import {
  addOwnDocumentAction,
  openOwnDocumentAction,
  startOwnDocumentUploadAction,
} from "@/server/people/own-document-actions";

const day = (at: string) => formatDate(lagosToday(new Date(at)));

function tone(expiresOn: string | null, warnDays: number, today: string): StatusTone {
  const { state } = certificateState(expiresOn, warnDays, today);
  return state === "expired" ? "action" : state === "expiring" ? "partial" : "done";
}

/**
 * One's own documents (slice 2.1), in the worker app and for a manager linked to their own record: what
 * the company asks for, sending it, and what is on file. An upload counts once somebody else checked it.
 */
export function MyDocumentsView({ mine, today }: { mine: MyDocuments; today: string }) {
  const toSend = mine.asked.filter((a) => !a.waiting);
  const current = mine.documents.filter((d) => d.status === "active");
  const waiting = mine.documents.filter((d) => d.status === "waiting");
  // Turned down in the last 30 days, unless a newer one of the type went in since.
  const since = addDays(today, -30);
  const rejected = mine.documents.filter(
    (d) =>
      d.status === "rejected" &&
      d.ended_at !== null &&
      lagosToday(new Date(d.ended_at)) >= since &&
      !mine.documents.some((n) => n.type_id === d.type_id && n.created_at > d.created_at),
  );
  return (
    <div className="flex flex-col gap-6">
      {rejected.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="my-documents-rejected">
          {rejected.map((d) => (
            <li
              key={d.id}
              className="flex flex-col gap-1 rounded-xl border border-foreground px-4 py-3"
            >
              <span className="text-[15px] font-semibold">{d.type}</span>
              <Status tone="action">Not accepted</Status>
              <span className="text-sm break-words">{d.reason}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {toSend.length > 0 ? (
        <section aria-labelledby="send-document" className="flex flex-col gap-3">
          <h2 id="send-document" className="m-0 font-display text-lg font-bold">
            {toSend.length === 1
              ? "Your company needs 1 document"
              : `Your company needs ${toSend.length} documents`}
          </h2>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-[15px]">
            {toSend.map((a) => (
              <li key={a.type_id}>{a.type}</li>
            ))}
          </ul>
          <p className="m-0 text-sm text-fg-muted">
            Lay it flat in good light, with all four corners in the photo. Your company checks each
            one before it counts.
          </p>
          <DocumentUploadForm
            own
            types={toSend.map((a) => ({
              id: a.type_id,
              name: a.type,
              needsExpiry: a.needs_expiry,
            }))}
            workerId={mine.worker_id}
            start={startOwnDocumentUploadAction}
            add={addOwnDocumentAction}
            today={today}
          />
        </section>
      ) : null}

      {waiting.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="my-documents-waiting">
          {waiting.map((d) => (
            <li
              key={d.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-line px-4 py-3"
            >
              <span className="flex min-w-0 flex-col gap-1">
                <span className="text-[15px] font-semibold">{d.type}</span>
                <Status tone="pending">Waiting for a check</Status>
                <span className="text-sm text-fg-muted">Sent {day(d.created_at)}</span>
              </span>
              <OpenDocumentButton documentId={d.id} name={d.type} open={openOwnDocumentAction} />
            </li>
          ))}
        </ul>
      ) : null}

      <section aria-labelledby="on-file" className="flex flex-col gap-3">
        <h2 id="on-file" className="m-0 font-display text-lg font-bold">
          On file
        </h2>
        {current.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">
            Nothing yet. Your company adds papers here, such as your contract.
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="my-documents">
            {current.map((d) => (
              <li
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line px-4 py-3"
              >
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="text-[15px] font-semibold">{d.type}</span>
                  <Status tone={tone(d.expires_on, d.warn_days, today)}>
                    {expiryLabel(d.expires_on, d.warn_days, today)}
                  </Status>
                  <span className="text-sm text-fg-muted">Added {day(d.created_at)}</span>
                </span>
                <OpenDocumentButton documentId={d.id} name={d.type} open={openOwnDocumentAction} />
              </li>
            ))}
          </ul>
        )}
        <p className="m-0 text-sm text-fg-muted">
          Something here isn&apos;t yours, or is wrong? Tell HR. On a phone others use, delete a
          document you opened from its downloads.
        </p>
      </section>
    </div>
  );
}
