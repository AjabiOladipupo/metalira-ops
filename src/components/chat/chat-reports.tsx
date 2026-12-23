"use client";

import { useCallback, useEffect, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { REPORT_NOTE_CHARS, REPORT_REASON_LABELS, type ReportReason } from "@/lib/chat";
import type { ChatReport, ChatReportRow } from "@/lib/chat-types";
import { formatDateTime } from "@/lib/dates";

import { chatCall, type ChatMe } from "./chat-client";
import { MessageFile } from "./chat-file";
import { chatFileStore, FilesContext } from "./chat-file-store";
import { FIELD } from "./chat-parts";

const BASE = "/app/chat";
const reasonOf = (reason: string) =>
  REPORT_REASON_LABELS[reason as ReportReason] ?? REPORT_REASON_LABELS.other;

const DID: Record<string, string> = {
  opened: "opened it",
  note: "wrote a note",
  message_removed: "removed a message for everyone",
  closed: "closed it",
};

/**
 * Slice 14.6: the reports waiting, those closed, and one of them. A report is read only when the person
 * presses Open, because each opening is recorded.
 */
export function ChatReports({ me }: { me: ChatMe }) {
  const { organisationId, userId } = me;
  const [closed, setClosed] = useState(false);
  const [rows, setRows] = useState<ChatReportRow[] | null>(null);
  const [report, setReport] = useState<ChatReport | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const call = useCallback(
    <T,>(op: string, input: unknown) => chatCall<T>(BASE, { organisationId, userId }, op, input),
    [organisationId, userId],
  );
  const load = useCallback(
    async (which: boolean) => {
      const result = await call<ChatReportRow[]>("reports", { closed: which });
      if (result.ok) setRows(result.data);
      else setError(result.message);
    },
    [call],
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once, then on each change
    void load(closed);
  }, [load, closed]);

  async function open(id: string) {
    setBusy(id);
    setError(null);
    const result = await call<ChatReport>("report-open", { reportId: id });
    setBusy(null);
    if (result.ok) setReport(result.data);
    else setError(result.message);
  }

  const alert = error ? (
    <p role="alert" className="m-0 text-sm font-medium">
      {error}
    </p>
  ) : null;

  if (report) {
    return (
      <OneReport
        key={`${report.id}:${report.events.length}`}
        me={me}
        report={report}
        call={call}
        onChanged={(next) => {
          if (next) return setReport(next);
          setReport(null);
          setRows(null);
          void load(closed);
        }}
        onBack={() => {
          setReport(null);
          void load(closed);
        }}
      />
    );
  }
  return (
    <div className="flex flex-col gap-4" data-testid="chat-reports">
      <div role="group" aria-label="Which reports" className="flex gap-2">
        {[false, true].map((which) => (
          <Button
            key={String(which)}
            variant={closed === which ? "default" : "outline"}
            aria-pressed={closed === which}
            className="h-11"
            onClick={() => {
              if (which === closed) return;
              setRows(null);
              setError(null);
              setClosed(which);
            }}
          >
            {which ? "Closed" : "Waiting"}
          </Button>
        ))}
      </div>
      {alert}
      {rows === null ? (
        error ? null : (
          <div aria-hidden className="h-24 rounded-xl bg-surface" />
        )
      ) : rows.length === 0 ? (
        <p className="m-0 text-[15px] text-fg-muted">
          {closed ? "No closed reports." : "No reports are waiting."}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-line rounded-xl border border-line p-0">
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex flex-wrap items-center gap-3 p-4"
              data-testid="chat-report-row"
            >
              <span className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
                <span className="text-[15px] font-medium">
                  {reasonOf(row.reason)}: <bdi>{row.aboutName}</bdi>
                </span>
                <span className="text-sm text-fg-muted">
                  {formatDateTime(row.closedAt ?? row.createdAt)}
                  {row.kind === "direct" ? ", one to one" : ", in a group"}
                  {row.opened || row.closedAt ? "" : ", not opened yet"}
                </span>
              </span>
              <Button
                variant="outline"
                className="h-11"
                disabled={busy !== null}
                onClick={() => void open(row.id)}
              >
                {busy === row.id ? "Opening…" : "Open"}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function OneReport({
  me,
  report,
  call,
  onChanged,
  onBack,
}: {
  me: ChatMe;
  report: ChatReport;
  call: <T>(op: string, input: unknown) => ReturnType<typeof chatCall<T>>;
  /** The report read again, or null once it is closed. */
  onChanged: (next: ChatReport | null) => void;
  onBack: () => void;
}) {
  const id = useId();
  // Held while this report is open, and let go with it.
  const [files] = useState(() => chatFileStore(BASE, me, report.id));
  useEffect(() => () => files.clear(), [files]);
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function act(action: "note" | "remove" | "close", messageId?: string) {
    if (busy) return;
    if (action !== "remove" && !note.trim()) return setError("Write a note first.");
    setBusy(true);
    setError(null);
    const result = await call<{ done: boolean }>("report-act", {
      reportId: report.id,
      action,
      ...(action === "remove" ? { messageId } : { note: note.trim() }),
    });
    if (!result.ok) {
      setBusy(false);
      return setError(result.message);
    }
    if (action === "close") return onChanged(null);
    const next = await call<ChatReport>("report-open", { reportId: report.id });
    setBusy(false);
    if (next.ok) onChanged(next.data);
    else setError(next.message);
  }

  return (
    <article className="flex max-w-3xl flex-col gap-5" data-testid="chat-report-detail">
      <Button variant="outline" className="h-11 w-fit" onClick={onBack}>
        Back to reports
      </Button>
      <div className="flex flex-col gap-1">
        <h2 className="m-0 type-h3">
          {reasonOf(report.reason)}: <bdi>{report.aboutName}</bdi>
        </h2>
        <p className="m-0 text-sm text-fg-muted">
          Reported by <bdi>{report.reporterName}</bdi>, {formatDateTime(report.createdAt)}
          {report.kind === "direct" ? ", one to one" : ", in a group"}
          {report.closedAt ? `. Closed ${formatDateTime(report.closedAt)}` : ""}
        </p>
        {report.note ? (
          <p className="m-0 text-[15px] [overflow-wrap:anywhere] whitespace-pre-wrap">
            <bdi>{report.note}</bdi>
          </p>
        ) : null}
      </div>
      <FilesContext.Provider value={files}>
        <ol className="m-0 flex list-none flex-col gap-3 p-0" aria-label="What was reported">
          {report.messages.map((m) => (
            <li
              key={m.seq}
              data-testid="chat-report-message"
              className={`flex flex-col gap-1 rounded-lg border p-3 text-[15px] ${
                m.reported ? "border-foreground" : "border-line text-fg-muted"
              }`}
            >
              <span className="text-xs text-fg-muted">
                {m.senderName === null ? "Another person" : <bdi>{m.senderName}</bdi>},{" "}
                {formatDateTime(m.sentAt)}
                {m.reported ? ", reported" : ""}
                {m.removedAt ? ", removed before the report" : ""}
              </span>
              {m.versions.map((v) => (
                <span
                  key={v.at}
                  className="[overflow-wrap:anywhere] whitespace-pre-wrap text-fg-muted"
                >
                  Before {formatDateTime(v.at)}: <bdi>{v.body}</bdi>
                </span>
              ))}
              <span className="[overflow-wrap:anywhere] whitespace-pre-wrap">
                {m.senderName === null ? (
                  "Another person wrote here. The reporter didn't add the words."
                ) : (
                  <bdi>{m.body}</bdi>
                )}
              </span>
              {m.fileGone ? (
                <span className="text-fg-muted">It had a file, which is deleted now.</span>
              ) : m.file ? (
                <span className="w-fit max-w-full rounded-lg bg-surface p-2 text-foreground">
                  <MessageFile
                    file={m.file}
                    mine={false}
                    sender={m.senderName ?? "Someone who left"}
                    at={m.sentAt}
                  />
                </span>
              ) : null}
              {!m.canRemove || report.closedAt ? null : asking === m.id ? (
                <span className="flex flex-col gap-2 pt-1">
                  <span className="text-sm" data-testid="chat-report-remove-ask">
                    {report.kind === "direct" ? (
                      <>
                        Only the two of them are in this chat, so <bdi>{report.aboutName}</bdi> will
                        know that <bdi>{report.reporterName}</bdi> reported it. Talk to{" "}
                        <bdi>{report.reporterName}</bdi> first.
                      </>
                    ) : (
                      <>
                        <bdi>{report.aboutName}</bdi> sees “Removed by your company” and may guess
                        who reported it.
                      </>
                    )}{" "}
                    Everyone in the chat stops seeing the message. Its words and file stay in this
                    report.
                  </span>
                  <span className="flex flex-wrap gap-2">
                    <Button
                      className="h-11"
                      disabled={busy}
                      onClick={() => void act("remove", m.id)}
                    >
                      Remove it
                    </Button>
                    <Button variant="outline" className="h-11" onClick={() => setAsking(null)}>
                      Cancel
                    </Button>
                  </span>
                </span>
              ) : (
                <Button
                  variant="outline"
                  className="mt-1 h-11 w-fit"
                  disabled={busy}
                  onClick={() => setAsking(m.id)}
                >
                  Remove this message
                </Button>
              )}
            </li>
          ))}
        </ol>
      </FilesContext.Provider>
      {report.closedAt ? null : (
        <div className="flex flex-col gap-3 rounded-xl border border-line p-4">
          <label htmlFor={id} className="text-[13px] font-medium">
            Your note. The reporter and the person it is about don&apos;t see it
          </label>
          <textarea
            data-kept
            id={id}
            value={note}
            rows={3}
            maxLength={REPORT_NOTE_CHARS}
            onChange={(event) => setNote(event.target.value)}
            className={`${FIELD} h-auto py-2`}
          />
          {error ? (
            <p role="alert" className="m-0 text-sm font-medium">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {report.canClose ? (
              <Button className="h-11" disabled={busy} onClick={() => void act("close")}>
                Close with this note
              </Button>
            ) : null}
            <Button
              variant="outline"
              className="h-11"
              disabled={busy}
              onClick={() => void act("note")}
            >
              Save note
            </Button>
          </div>
          {report.canClose ? null : (
            <p className="m-0 text-sm text-fg-muted">
              You made this report, so another owner or HR person closes it and removes messages.
            </p>
          )}
        </div>
      )}
      <section aria-label="What was done" className="flex flex-col gap-1 text-sm">
        <h3 className="m-0 text-[15px] font-semibold">What was done</h3>
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-fg-muted">
          {report.events.map((e, i) => (
            <li key={i}>
              {formatDateTime(e.at)}: <bdi>{e.actorName}</bdi> {DID[e.action] ?? e.action}
              {e.note ? (
                <>
                  . <bdi>{e.note}</bdi>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
    </article>
  );
}
