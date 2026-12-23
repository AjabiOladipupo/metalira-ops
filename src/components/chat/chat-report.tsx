"use client";

import { useEffect, useId, useState } from "react";

import { SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { REPORT_NOTE_CHARS, REPORT_REASON_LABELS, REPORT_REASONS } from "@/lib/chat";
import type { ChatMessage, ChatResult, LeftGroup } from "@/lib/chat-types";

import { chatCall, type ChatMe } from "./chat-client";
import { FIELD, PanelBar, PanelNote } from "./chat-parts";

const REASONS = REPORT_REASONS.map((value) => ({ value, label: REPORT_REASON_LABELS[value] }));

/** Someone reported on may be the only owner or HR person: said before sending, and never why. */
const NOBODY =
  "Nobody in your company can look at this report yet. It is kept, and someone can look once there is another owner or HR person. If you need help now, talk to someone you trust outside the company.";

const Nobody = () => (
  <p className="m-0 rounded-lg bg-surface p-3 text-sm" data-testid="chat-report-nobody">
    {NOBODY}
  </p>
);

interface Words {
  reason: string;
  note: string;
  around: boolean;
}

function ReportForm({
  aroundLabel,
  onSend,
  onCancel,
  children,
}: {
  aroundLabel: string;
  onSend: (words: Words) => Promise<ChatResult<unknown>>;
  onCancel: () => void;
  children?: React.ReactNode;
}) {
  const id = useId();
  const [words, setWords] = useState<Words>({ reason: "", note: "", around: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex w-full max-w-xl flex-col gap-3"
      data-testid="chat-report-form"
      // Changes in the fields bubble here: what was wrong is being put right.
      onChange={() => setError(null)}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (!words.reason) return setError("Choose what is wrong.");
        setBusy(true);
        setError(null);
        void onSend(words).then((result) => {
          setBusy(false);
          if (!result.ok) setError(result.message);
        });
      }}
    >
      {children}
      <SelectField
        label="What is wrong?"
        name="reason"
        value={words.reason}
        placeholder="Choose one"
        options={REASONS}
        onChange={(event) => setWords({ ...words, reason: event.target.value })}
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-[13px] font-medium">
          Anything to add? You can leave this empty
        </label>
        <textarea
          data-kept
          id={id}
          value={words.note}
          maxLength={REPORT_NOTE_CHARS}
          rows={3}
          onChange={(event) => setWords({ ...words, note: event.target.value })}
          className={`${FIELD} h-auto py-2`}
        />
      </div>
      <label className="flex min-h-11 items-start gap-3 text-sm">
        <input
          data-kept
          type="checkbox"
          checked={words.around}
          onChange={(event) => setWords({ ...words, around: event.target.checked })}
          className="mt-1 size-5 shrink-0 accent-[var(--fg)]"
        />
        <span>{aroundLabel}</span>
      </label>
      {error ? (
        <p role="alert" className="m-0 text-sm font-medium">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11" disabled={busy}>
          {busy ? "Sending…" : "Send report"}
        </Button>
        <Button type="button" variant="outline" className="h-11" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Under someone's message: what a report does, then the form (slice 14.6). */
export function ReportMessage({
  base,
  me,
  message,
  onDone,
  onClose,
}: {
  base: string;
  me: ChatMe;
  message: ChatMessage;
  onDone: () => void;
  onClose: () => void;
}) {
  const [someone, setSomeone] = useState<boolean | null>(null);
  const { organisationId, userId } = me;
  useEffect(() => {
    let left = false;
    void chatCall<{ someone: boolean }>(base, { organisationId, userId }, "report-check", {
      messageId: message.id,
    }).then((result) => {
      if (!left && result.ok) setSomeone(result.data.someone);
    });
    return () => {
      left = true;
    };
  }, [base, organisationId, userId, message.id]);
  return (
    <div
      role="group"
      aria-label="Report this message"
      className="my-2 rounded-xl border border-line p-4"
      data-testid="chat-report"
    >
      <ReportForm
        aroundLabel="Also send up to 5 messages before and after it, with their files. They can be other people's."
        onCancel={onClose}
        onSend={async (words) => {
          const result = await chatCall<unknown>(base, me, "report", {
            messageId: message.id,
            ...words,
          });
          if (result.ok) onDone();
          return result;
        }}
      >
        <p className="m-0 text-sm">
          Owners and HR see this message and its file, what it said before any change, and your
          name. <bdi>{message.senderName}</bdi> isn&apos;t told.
        </p>
        {someone === false ? <Nobody /> : null}
      </ReportForm>
    </div>
  );
}

/** Someone taken out of a group can still say what happened there, for 7 days (slice 14.6). */
export function ReportLeft({ base, me, onBack }: { base: string; me: ChatMe; onBack: () => void }) {
  const [groups, setGroups] = useState<LeftGroup[] | null>(null);
  const [chosen, setChosen] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const { organisationId, userId } = me;
  useEffect(() => {
    let left = false;
    void chatCall<LeftGroup[]>(base, { organisationId, userId }, "left", {}).then((result) => {
      if (left) return;
      if (result.ok) setGroups(result.data);
      else setProblem(result.message);
    });
    return () => {
      left = true;
    };
  }, [base, organisationId, userId]);
  const people = (groups ?? []).flatMap((group) =>
    group.writers.map((writer) => ({
      value: `${group.id} ${writer.userId}`,
      label: `${writer.name}, ${group.title === null ? "one to one" : `in ${group.title}`}`,
      someone: writer.someone,
    })),
  );
  return (
    <>
      <PanelBar title="Report someone" onBack={onBack} backLabel="Back to chats" />
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {sent ? (
          <p role="status" className="m-0 text-[15px]" data-testid="chat-report-sent">
            Your report was sent. Owners and HR can see it. The person it is about isn&apos;t told.
          </p>
        ) : problem ? (
          <PanelNote alert>{problem}</PanelNote>
        ) : groups === null ? (
          <PanelNote>Reading…</PanelNote>
        ) : people.length === 0 ? (
          <PanelNote>Nobody wrote in the groups you left in the last 7 days.</PanelNote>
        ) : (
          <ReportForm
            aroundLabel="Also send what other people wrote there. Without this, owners and HR see only that another person wrote."
            onCancel={onBack}
            onSend={async (words) => {
              const [conversationId, aboutUserId] = chosen.split(" ");
              if (!conversationId || !aboutUserId) {
                return { ok: false, code: "invalid", message: "Choose a person." };
              }
              const result = await chatCall<unknown>(base, me, "report-left", {
                conversationId,
                aboutUserId,
                ...words,
              });
              if (result.ok) setSent(true);
              return result;
            }}
          >
            <p className="m-0 text-sm">
              Owners and HR see what this person wrote among the last 20 messages you could read
              there each time, with their files, and your name. The person isn&apos;t told.
            </p>
            <SelectField
              label="Who is it about?"
              name="about"
              value={chosen}
              placeholder="Choose a person"
              options={people.map(({ value, label }) => ({ value, label }))}
              onChange={(event) => setChosen(event.target.value)}
            />
            {people.find((p) => p.value === chosen)?.someone === false ? <Nobody /> : null}
          </ReportForm>
        )}
      </div>
    </>
  );
}

/** On the page that says chat is off: what happened before can still be reported, for 7 days (slice 14.6). */
export function ReportAfterOff({ base, me }: { base: string; me: ChatMe }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button
        variant="outline"
        className="h-11 w-fit"
        onClick={() => setOpen(true)}
        data-testid="chat-report-after-off"
      >
        Report someone who wrote to you
      </Button>
    );
  }
  return (
    <div
      className="flex max-w-xl flex-col rounded-xl border border-line"
      data-testid="chat-report-left"
    >
      <ReportLeft base={base} me={me} onBack={() => setOpen(false)} />
    </div>
  );
}
