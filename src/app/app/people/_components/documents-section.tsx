import Link from "next/link";

import { DocumentUploadForm, type UploadType } from "@/components/documents/document-upload";
import { OpenDocumentButton } from "@/components/documents/open-document";
import { Status, type StatusTone } from "@/components/status";
import { canSeeArea, hasAnyPack } from "@/lib/access";
import { certificateState, expiryLabel } from "@/lib/certificates/expiry";
import { formatDate, formatDateTime, lagosToday } from "@/lib/dates";
import {
  STAFF_DOCUMENT_KEEPERS,
  STAFF_DOCUMENT_READERS,
  WRONG_KIND_LABELS,
  type PersonDocument,
} from "@/lib/staff-documents";
import { getStaffParts } from "@/server/identity/staff-parts";
import type { PeoplePageContext } from "@/server/people/page-context";
import {
  addStaffDocumentAction,
  openStaffDocumentAction,
  startStaffDocumentUploadAction,
} from "@/server/people/staff-document-actions";
import { loadPersonDocuments } from "@/server/people/staff-documents-data";

import { Section } from "./display";
import {
  AskForDocumentButton,
  CancelRequestButton,
  CheckDocumentForm,
  CorrectDocumentForm,
} from "./document-row-forms";

const day = (at: string) => formatDate(lagosToday(new Date(at)));

function tone(d: PersonDocument, today: string): StatusTone {
  const { state } = certificateState(d.expires_on, d.warn_days, today);
  return state === "expired" ? "action" : state === "expiring" ? "partial" : "done";
}

const paperLabel = (d: PersonDocument) =>
  `${d.type}${d.expires_on ? `, expires ${formatDate(d.expires_on)}` : d.created_at ? `, added ${day(d.created_at)}` : ""}`;

/**
 * The person page's Documents list (slice 2.1): what is on file, what waits for a check, what is missing,
 * and the history. The database says what this viewer sees: an admin or an ops manager gets a restricted
 * paper's type and expiry only, a line manager their team's papers of the types that allow it.
 */
export async function DocumentsSection({
  ctx,
  workerId,
  workerActive,
  of,
}: {
  ctx: PeoplePageContext;
  workerId: string;
  workerActive: boolean;
  /** Whose they are, where the page isn't theirs (My team). */
  of?: string;
}) {
  if (!hasAnyPack(ctx.access, STAFF_DOCUMENT_READERS) || !canSeeArea(ctx.access, "people")) {
    return null;
  }
  if (!(await getStaffParts(ctx.organisationId)).documents) return null;
  const file = await loadPersonDocuments(ctx.supabase, ctx.organisationId, workerId);
  if (!file) return null;
  const { documents, types, missing, requests } = file;
  const active = documents.filter((d) => d.status === "active");
  const waiting = documents.filter((d) => d.status === "waiting");
  const past = documents.filter((d) => !["active", "waiting"].includes(d.status));
  const keeper = hasAnyPack(ctx.access, STAFF_DOCUMENT_KEEPERS) && !file.own;
  const askedTypes = new Set(requests.map((r) => r.type_id));
  const toAsk = missing.filter((m) => m.can_ask && !askedTypes.has(m.type_id));
  const currentOf = (typeId: string) =>
    active
      .filter((d) => d.type_id === typeId && d.opens)
      .map((d) => ({ id: d.id, label: paperLabel(d) }));
  const uploadTypes: UploadType[] = types.map((t) => ({
    id: t.id,
    name: t.name,
    needsExpiry: t.needs_expiry,
    note: t.hr_only
      ? "HR only: the person can't see it in the app, but it is in a copy of their own data if they ask for one."
      : t.restricted
        ? "Opened by the owner, super admins, HR and the person."
        : "Opened by admins and operations managers too, and by the person.",
    current: currentOf(t.id),
  }));
  const parts = [
    active.length > 0 ? `${active.length} on file` : "None on file",
    waiting.length > 0 ? `${waiting.length} waiting for a check` : null,
    missing.length > 0 ? `${missing.length} missing` : null,
  ].filter(Boolean);

  if (file.own && documents.length === 0 && types.length === 0) {
    return (
      <Section id="documents" title="Documents" description="This is your own record.">
        <p className="m-0 text-sm">
          Somebody else keeps your file. Yours are in{" "}
          <Link href="/app/my-documents">My documents</Link>.
        </p>
      </Section>
    );
  }

  return (
    <Section
      id="documents"
      title={of ? `Documents of ${of}` : "Documents"}
      description={`${parts.join(" · ")}.`}
    >
      {file.own ? (
        <p className="m-0 text-sm text-fg-muted">
          This is your own record: somebody else adds to it, checks it and corrects it.
        </p>
      ) : null}
      {waiting.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="documents-waiting">
          {waiting.map((d) => (
            <li
              key={d.id}
              className="flex flex-col gap-2 rounded-xl border border-dashed border-line px-4 py-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="text-[15px] font-semibold">{d.type}</span>
                  <Status tone="pending">Waiting for a check</Status>
                  <span className="text-sm text-fg-muted">
                    Sent by the person{d.created_at ? ` ${day(d.created_at)}` : ""}
                    {d.expires_on ? ` · expires ${formatDate(d.expires_on)}` : ""}
                  </span>
                </div>
                {d.opens ? (
                  <OpenDocumentButton
                    documentId={d.id}
                    name={d.type}
                    open={openStaffDocumentAction}
                  />
                ) : null}
              </div>
              {file.own || d.mine || types.length === 0 ? (
                <p className="m-0 text-sm text-fg-muted">Somebody else checks this one.</p>
              ) : (
                <>
                  <p className="m-0 text-sm">Open it first. Is it theirs, and can you read it?</p>
                  <CheckDocumentForm
                    documentId={d.id}
                    typeName={d.type}
                    needsExpiry={types.find((t) => t.id === d.type_id)?.needs_expiry ?? false}
                    issuedOn={d.issued_on}
                    expiresOn={d.expires_on}
                    current={currentOf(d.type_id)}
                    today={ctx.today}
                  />
                </>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {active.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="documents-on-file">
          {active.map((d) => (
            <li key={d.id} className="flex flex-col gap-1 rounded-xl border border-line px-4 py-3">
              <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="text-[15px] font-semibold">{d.type}</span>
                  <Status tone={tone(d, ctx.today)}>
                    {expiryLabel(d.expires_on, d.warn_days, ctx.today)}
                  </Status>
                  <span className="text-sm text-fg-muted">
                    {d.opens
                      ? [
                          d.issued_on ? `Issued ${formatDate(d.issued_on)}` : null,
                          d.created_at ? `Added ${day(d.created_at)}` : null,
                          d.source === "worker" ? "Sent by the person" : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : "On file. HR can open it."}
                  </span>
                </div>
                {d.opens ? (
                  <OpenDocumentButton
                    documentId={d.id}
                    name={d.type}
                    open={openStaffDocumentAction}
                  />
                ) : null}
              </div>
              {keeper && d.source !== "letter" ? (
                <CorrectDocumentForm
                  documentId={d.id}
                  typeId={d.type_id}
                  typeName={d.type}
                  types={types}
                  issuedOn={d.issued_on}
                  expiresOn={d.expires_on}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {missing.length > 0 || requests.length > 0 ? (
        <div
          className="flex flex-col gap-3 rounded-xl bg-surface p-4"
          data-testid="documents-missing"
        >
          {missing.length > 0 ? (
            <p className="m-0 text-[15px]">
              <strong>Missing:</strong> {missing.map((m) => m.type).join(", ")}.
            </p>
          ) : null}
          {requests.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <span>
                Asked for {r.type} on {day(r.asked_on)}
              </span>
              {r.can_cancel ? <CancelRequestButton requestId={r.id} name={r.type} /> : null}
            </div>
          ))}
          {workerActive && toAsk.length > 0 ? (
            <AskForDocumentButton
              workerIds={[workerId]}
              typeIds={toAsk.slice(0, 10).map((m) => m.type_id)}
              label={toAsk.length === 1 ? `Ask for ${toAsk[0]!.type}` : `Ask for ${toAsk.length}`}
            />
          ) : null}
        </div>
      ) : null}

      {uploadTypes.length > 0 ? (
        <details className="rounded-xl border border-line px-4 py-3" open={documents.length === 0}>
          <summary className="cursor-pointer py-1.5 text-sm font-semibold">Add a document</summary>
          <div className="pt-4">
            <DocumentUploadForm
              types={uploadTypes}
              workerId={workerId}
              start={startStaffDocumentUploadAction}
              add={addStaffDocumentAction}
              today={ctx.today}
            />
          </div>
        </details>
      ) : keeper ? (
        <p className="m-0 text-sm text-fg-muted">
          No document types yet.{" "}
          <Link href="/app/settings/document-types">Set them up in Settings</Link>.
        </p>
      ) : null}

      {past.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer py-3 font-medium text-fg-muted">
            History · {past.length}
          </summary>
          <ul
            className="m-0 mt-1 flex list-none flex-col gap-2 p-0"
            data-testid="documents-history"
          >
            {past.map((d) => (
              <li
                key={d.id}
                className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 border-b border-line pb-2"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium">{d.type}</span>
                  <span className="text-fg-muted">
                    {d.status === "withdrawn"
                      ? `${WRONG_KIND_LABELS[d.withdrawn_kind ?? "wrong_file"]}. ${d.ended_by ?? "A manager"}, ${d.ended_at ? formatDateTime(d.ended_at) : ""}: ${d.reason ?? ""}`
                      : d.status === "rejected"
                        ? `Not accepted: ${d.reason ?? ""}`
                        : `Replaced${d.ended_at ? ` ${day(d.ended_at)}` : ""}`}
                  </span>
                </span>
                {d.opens ? (
                  <OpenDocumentButton
                    documentId={d.id}
                    name={`old ${d.type}`}
                    open={openStaffDocumentAction}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Section>
  );
}
