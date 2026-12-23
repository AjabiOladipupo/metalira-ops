"use client";

import { BellRing, SendHorizontal } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  CHAT_LIMITS,
  PRIVATE_NUMBER_WARNINGS,
  privateNumberIn,
  URGENT_LIMITS,
  type PrivateNumberKind,
} from "@/lib/chat";
import { PHOTOS_AT_ONCE } from "@/lib/chat-files";
import { EVERYONE, matchNames, stillNamed, typedName } from "@/lib/chat-extras";
import type { ChatFileSpace, ChatQuote } from "@/lib/chat-types";
import type { OutgoingFile } from "@/lib/chat-view";

import {
  AttachButton,
  AttachMenu,
  ChosenFiles,
  readyFiles,
  TOO_MANY,
  type Chosen,
} from "./chat-attach";
import { NameList, ReplyBar, type NameChoice } from "./chat-extras";
import type { DraftBeside } from "./chat-session";
import { useVoiceRecorder, VoiceButton, VoicePanel, VoiceProblemNote } from "./chat-voice";
import { voicePlayer } from "./voice-player";

const MAX_HEIGHT = 132;

/**
 * The box. The warning about a BVN, NIN, account number or pension PIN takes the button's place
 * until the person sends anyway or changes the words. On a computer Enter sends and Shift+Enter
 * starts a line; on a phone Enter starts a line, as its keyboard says.
 *
 * Slice 14.4a: the paper clip adds photos or a document, shown above the box before they go; with
 * nothing written, the send button's place is the microphone's.
 *
 * Slice 14.4b: the message being answered shows above the box, and "@" in a group offers its people.
 * Only a name chosen from that list names someone; typed by hand it is words.
 */
export function ChatComposer({
  draft,
  onDraft,
  onSend,
  editing,
  onCancelEdit,
  busy = false,
  canUrgent = false,
  loadSpace,
  quote,
  beside,
  onBeside,
  names,
  mostNames,
}: {
  draft: string;
  onDraft: (text: string) => void;
  onSend: (text: string, files: readonly OutgoingFile[], urgent: boolean) => void;
  /** Slice 14.5: a manager may mark one message urgent; it goes off again once sent. */
  canUrgent?: boolean;
  /** The message being answered. */
  quote: ChatQuote | null;
  beside: DraftBeside;
  onBeside: (next: DraftBeside) => void;
  /** Whom "@" may name here; nobody in a chat between two people. */
  names: readonly NameChoice[];
  mostNames: number;
  /** Changing a message already sent. */
  editing: boolean;
  onCancelEdit: () => void;
  busy?: boolean;
  /** How full the company's chat files are, for a manager. */
  loadSpace?: () => Promise<ChatFileSpace | null>;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [warning, setWarning] = useState<PrivateNumberKind | null>(null);
  const [menu, setMenu] = useState(false);
  const [chosen, setChosen] = useState<readonly Chosen[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { voice, state: recording } = useVoiceRecorder();
  const [urgent, setUrgent] = useState(false);
  const listId = useId();
  /** The name being typed after "@", and the place in the list. */
  const [typing, setTyping] = useState<{ from: number; typed: string } | null>(null);
  const [at, setAt] = useState(0);
  const full = typing !== null && stillNamed(draft, beside.chosen).length >= mostNames;
  const choices = typing && !full ? matchNames(names, typing.typed) : [];
  const caret = useRef<number | null>(null);
  const text = draft.trim();
  const toEveryone = beside.everyone && text.includes(`@${EVERYONE}`);
  const length = [...text].length;
  const tooLong = length > CHAT_LIMITS.messageChars;

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight + 2, MAX_HEIGHT)}px`;
    // Drawn again after a recording: its height is worked out anew.
  }, [draft, recording.step]);

  const answering = beside.replyTo;
  useEffect(() => {
    if (editing || answering !== null) box.current?.focus();
  }, [editing, answering]);

  // Behind a name just put in, not at the end of the words.
  useLayoutEffect(() => {
    if (caret.current === null) return;
    box.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [draft]);

  function look(element: HTMLTextAreaElement) {
    const next =
      names.length > 0 && element.selectionStart === element.selectionEnd
        ? typedName(element.value, element.selectionStart)
        : null;
    setTyping((before) => {
      if (before?.from !== next?.from || before?.typed !== next?.typed) setAt(0);
      return next;
    });
  }

  function choose(choice: NameChoice) {
    if (!typing) return;
    const put = `@${choice.name} `;
    const rest = draft.slice(typing.from + 1 + typing.typed.length).replace(/^ /, "");
    caret.current = typing.from + put.length;
    onDraft(draft.slice(0, typing.from) + put + rest);
    const { userId, name } = choice;
    onBeside(
      userId === null
        ? { ...beside, everyone: true }
        : {
            ...beside,
            chosen: [...beside.chosen.filter((c) => c.userId !== userId), { userId, name }],
          },
    );
    setTyping(null);
    box.current?.focus();
  }

  const ready = (text !== "" || (chosen.length > 0 && !editing)) && !tooLong && !busy && !preparing;

  function send(anyway = false) {
    if (!ready) return;
    const files = editing ? [] : chosen.map((c) => c.file);
    // A document's name is read by everyone too.
    const words = [text, ...files.map((f) => f.name ?? "")].join("\n");
    const found = anyway ? null : privateNumberIn(words);
    setWarning(found);
    if (found) return;
    onSend(text, files, urgent && !editing);
    if (!editing) setChosen([]);
    setProblem(null);
    setUrgent(false);
    setTyping(null);
    box.current?.focus();
  }

  async function add(files: File[]) {
    setMenu(false);
    setWarning(null);
    const room = PHOTOS_AT_ONCE - chosen.length;
    setPreparing(true);
    const made = await readyFiles(files.slice(0, Math.max(0, room)));
    setPreparing(false);
    setChosen((before) => [...before, ...made.chosen]);
    setProblem(made.problem ?? (files.length > room ? TOO_MANY : null));
  }

  const urgentNote =
    urgent && !editing ? (
      <p role="status" className="m-0 text-sm" data-testid="chat-urgent-on">
        <strong className="font-semibold">Urgent.</strong> It can ring phones outside working hours,
        but may not ring for everyone. You can send {URGENT_LIMITS.anHour} an hour and{" "}
        {URGENT_LIMITS.aDay} a day.
      </p>
    ) : null;

  const replyBar =
    quote && !editing ? (
      <ReplyBar quote={quote} onCancel={() => onBeside({ ...beside, replyTo: null })} />
    ) : null;

  if (recording.step !== "idle") {
    return (
      <div className="flex shrink-0 flex-col gap-2 border-t border-line bg-background px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        {replyBar}
        {urgentNote}
        <VoicePanel
          voice={voice}
          state={recording}
          onSend={(note) => {
            const file: OutgoingFile = {
              kind: "voice",
              ext: note.ext,
              name: null,
              blob: note.blob,
              width: null,
              height: null,
              durationMs: note.ms,
            };
            onSend("", [file], urgent);
            setUrgent(false);
          }}
        />
      </div>
    );
  }

  return (
    <form
      className="flex shrink-0 flex-col gap-2 border-t border-line bg-background px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {warning ? (
        <div
          role="alert"
          data-testid="chat-number-warning"
          className="flex flex-col gap-2 rounded-lg border border-foreground p-3 text-sm"
        >
          {PRIVATE_NUMBER_WARNINGS[warning]}
          <span className="flex gap-2">
            <Button
              variant="outline"
              className="h-11"
              onClick={() => {
                setWarning(null);
                box.current?.focus();
              }}
            >
              Change it
            </Button>
            <Button variant="outline" className="h-11" onClick={() => send(true)}>
              Send anyway
            </Button>
          </span>
        </div>
      ) : null}
      {editing ? (
        <div className="flex min-h-11 items-center justify-between gap-2 text-sm text-fg-muted">
          Changing a message you sent
          <Button variant="ghost" className="h-11" onClick={onCancelEdit}>
            Cancel
          </Button>
        </div>
      ) : null}
      <VoiceProblemNote state={recording} />
      {problem ? (
        <p role="alert" className="m-0 text-sm" data-testid="chat-file-problem">
          {problem}
        </p>
      ) : null}
      {preparing ? (
        <p role="status" className="m-0 text-sm text-fg-muted">
          Getting it ready…
        </p>
      ) : null}
      {chosen.length > 0 && !editing ? (
        <ChosenFiles
          chosen={chosen}
          onRemove={(key) => {
            setWarning(null);
            setChosen((before) => before.filter((c) => c.key !== key));
          }}
        />
      ) : null}
      {menu && !editing ? (
        <AttachMenu onFiles={(files) => void add(files)} loadSpace={loadSpace} />
      ) : null}
      {urgentNote}
      {replyBar}
      {toEveryone ? (
        <p role="status" className="m-0 text-sm" data-testid="chat-everyone-on">
          Everyone in this chat gets an alert inside their hours, also those who muted it.
        </p>
      ) : null}
      {full ? (
        <p role="status" className="m-0 text-sm">
          You can name {mostNames} people in a message.
        </p>
      ) : null}
      {choices.length > 0 ? (
        <NameList id={listId} choices={choices} at={at} onChoose={choose} />
      ) : null}
      <div className="flex items-end gap-1.5">
        {editing ? null : (
          <AttachButton
            open={menu}
            onOpen={setMenu}
            disabled={preparing || chosen.length >= PHOTOS_AT_ONCE}
          />
        )}
        {canUrgent && !editing ? (
          <Button
            variant={urgent ? "default" : "ghost"}
            size="icon"
            className="size-11"
            aria-pressed={urgent}
            aria-label="Urgent"
            title="Urgent"
            data-testid="chat-urgent"
            onClick={() => {
              setUrgent(!urgent);
              box.current?.focus();
            }}
          >
            <BellRing strokeWidth={1.75} className="size-5" aria-hidden />
          </Button>
        ) : null}
        <textarea
          data-kept
          ref={box}
          value={draft}
          onChange={(event) => {
            setWarning(null);
            onDraft(event.target.value);
            look(event.target);
          }}
          onSelect={(event) => look(event.currentTarget)}
          onBlur={() => setTyping(null)}
          onKeyDown={(event) => {
            if (choices.length > 0 && !event.nativeEvent.isComposing) {
              const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
              const chosen = event.key === "Enter" || event.key === "Tab" ? choices[at] : undefined;
              if (step) setAt((at + step + choices.length) % choices.length);
              else if (chosen && !event.shiftKey) choose(chosen);
              else if (event.key === "Escape") setTyping(null);
              else return;
              return event.preventDefault();
            }
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            if (!window.matchMedia("(pointer: fine)").matches) return;
            event.preventDefault();
            send();
          }}
          rows={1}
          aria-autocomplete={names.length > 0 ? "list" : undefined}
          aria-controls={choices.length > 0 ? listId : undefined}
          aria-activedescendant={choices.length > 0 ? `${listId}-${at}` : undefined}
          aria-label={editing ? "Change your message" : "Message"}
          placeholder="Message"
          data-testid="chat-box"
          // 16px: a smaller box makes an iPhone zoom in.
          className="max-h-[132px] min-h-11 min-w-0 flex-1 resize-none rounded-lg border border-line bg-background px-3 py-2.5 text-base leading-[1.35] text-foreground placeholder:text-fg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-signal"
        />
        {text === "" && chosen.length === 0 && !editing && !preparing ? (
          <VoiceButton
            onPress={() => {
              voicePlayer.stop();
              setProblem(null);
              setMenu(false);
              void voice.start();
            }}
          />
        ) : (
          <Button
            type="submit"
            size="icon"
            className="size-11"
            disabled={!ready || warning !== null}
            aria-label={editing ? "Save the change" : "Send"}
            data-testid="chat-send"
            // Keeps the phone's keyboard open.
            onPointerDown={(event) => event.preventDefault()}
          >
            <SendHorizontal strokeWidth={1.75} className="size-5" aria-hidden />
          </Button>
        )}
      </div>
      {length > CHAT_LIMITS.messageChars - 200 ? (
        <span role="status" className="type-caption text-fg-muted tabular-nums">
          {tooLong
            ? `${(length - CHAT_LIMITS.messageChars).toLocaleString("en-NG")} characters too many. Split it in two.`
            : `${(CHAT_LIMITS.messageChars - length).toLocaleString("en-NG")} characters left`}
        </span>
      ) : null}
    </form>
  );
}
