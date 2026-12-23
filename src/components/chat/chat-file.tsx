"use client";

import { Download, FileText, ImageIcon, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useContext, useEffect, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { chatFileLabel, fileSize } from "@/lib/chat-files";
import type { ChatFile } from "@/lib/chat-types";
import type { OutgoingFile } from "@/lib/chat-view";
import { cn } from "@/lib/utils";

import { FilesContext, type FileProblem } from "./chat-file-store";
import { VoiceBar } from "./chat-voice";

const PROBLEMS: Record<FileProblem, string> = {
  gone: "This file isn't there for you any more.",
  too_much: "You've opened 300 MB of chat files today, the most in a day. Try again tomorrow.",
  no_answer: "Couldn't load it. Check your network and try again.",
};

const isProblem = (answer: unknown): answer is FileProblem =>
  typeof answer === "string" && Object.hasOwn(PROBLEMS, answer);

/** Data saving is on in the phone: nothing loads by itself. */
const savingData = () =>
  (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;

const never = () => () => {};

/** Hands a file to the device to keep. It is saved, never opened inside the app. */
function saveFrom(url: string, name: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener noreferrer";
  document.body.append(link);
  link.click();
  link.remove();
}

const DAY = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Lagos",
  day: "numeric",
  month: "short",
  year: "numeric",
});
const saveName = (file: ChatFile, at: string) =>
  file.name ??
  `${file.kind === "photo" ? "Photo" : "Voice note"} ${DAY.format(new Date(at))}.${file.ext}`;

/** What a message holds beside its words: a photo, a document or a voice note (slice 14.4a). */
export function MessageFile({
  file,
  mine,
  sender,
  at,
}: {
  file: ChatFile;
  mine: boolean;
  /** Whose it is, for the question before a document is opened. */
  sender: string;
  at: string;
}) {
  if (file.kind === "photo") return <Photo file={file} at={at} />;
  if (file.kind === "voice") return <Voice file={file} at={at} mine={mine} />;
  return <DocumentRow file={file} mine={mine} sender={sender} />;
}

/** The photo's place, in its own shape before it has loaded, so nothing moves when it does. */
function photoBox(width: number | null, height: number | null) {
  const ratio = Math.min(2.2, Math.max(0.6, (width || 1) / (height || 1)));
  return {
    aspectRatio: String(ratio),
    width: ratio >= 1 ? "min(16rem, 62vw)" : "min(12rem, 48vw)",
  };
}

function Photo({ file, at }: { file: ChatFile; at: string }) {
  const store = useContext(FilesContext);
  const small = useSyncExternalStore(
    store?.subscribe ?? never,
    () => store?.smallOf(file.id),
    () => undefined,
  );
  const [open, setOpen] = useState(false);
  const byItself = file.smallBytes > 0;
  useEffect(() => {
    if (byItself && small === undefined && !savingData()) store?.wantSmall(file.id);
  }, [store, file.id, byItself, small]);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Open the photo, ${fileSize(file.bytes)}`}
        data-testid="chat-photo"
        data-loaded={small ? "true" : "false"}
        className="relative block max-w-full overflow-hidden rounded-md bg-surface text-fg-muted"
        style={photoBox(file.width, file.height)}
      >
        {small ? (
          // eslint-disable-next-line @next/next/no-img-element -- a picture held in this page's memory
          <img src={small} alt="" className="absolute inset-0 size-full object-cover" />
        ) : (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-xs">
            <ImageIcon strokeWidth={1.75} className="size-6" aria-hidden />
            {small === null || !byItself
              ? `Tap to open, ${fileSize(file.bytes)}`
              : fileSize(file.bytes)}
          </span>
        )}
      </button>
      <PhotoView
        file={file}
        at={at}
        small={small ?? null}
        open={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

function PhotoView({
  file,
  at,
  small,
  open,
  onClose,
}: {
  file: ChatFile;
  at: string;
  small: string | null;
  open: boolean;
  onClose: () => void;
}) {
  const store = useContext(FilesContext);
  const full = useSyncExternalStore(
    store?.subscribe ?? never,
    () => store?.fullOf(file.id),
    () => undefined,
  );
  const [problem, setProblem] = useState<FileProblem | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!open || !store) return;
    let left = false;
    void store.load(file.id).then((answer) => {
      if (!left) setProblem(isProblem(answer) ? answer : null);
    });
    return () => {
      left = true;
    };
  }, [open, store, file.id, tries]);
  const shown = full ?? small;
  return (
    <Dialog.Root open={open} onOpenChange={(to) => !to && onClose()}>
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          data-testid="chat-photo-view"
          className="fixed inset-0 z-[70] flex flex-col bg-[#0a0a0a] text-white outline-none"
        >
          <div className="flex min-h-16 shrink-0 items-center justify-between gap-2 px-2 pt-[env(safe-area-inset-top)]">
            <Dialog.Close
              className="flex size-11 items-center justify-center rounded-lg"
              aria-label="Close the photo"
            >
              <X strokeWidth={1.75} className="size-6" aria-hidden />
            </Dialog.Close>
            <Dialog.Title className="m-0 text-sm font-medium">Photo</Dialog.Title>
            <button
              type="button"
              disabled={!full}
              onClick={() => full && saveFrom(full, saveName(file, at))}
              className="flex size-11 items-center justify-center rounded-lg disabled:opacity-40"
              aria-label="Save the photo"
            >
              <Download strokeWidth={1.75} className="size-5" aria-hidden />
            </button>
          </div>
          <div className="relative min-h-0 flex-1">
            {shown ? (
              // eslint-disable-next-line @next/next/no-img-element -- a picture held in this page's memory
              <img
                src={shown}
                alt="The photo in this message"
                data-full={full ? "true" : "false"}
                className="absolute inset-0 size-full object-contain"
              />
            ) : null}
          </div>
          <div
            role="status"
            className="flex min-h-14 shrink-0 items-center justify-center gap-3 px-4 pb-[env(safe-area-inset-bottom)] text-center text-sm"
          >
            {problem && !full ? (
              <>
                {PROBLEMS[problem]}
                {problem === "no_answer" ? (
                  <button
                    type="button"
                    className="min-h-11 underline"
                    onClick={() => {
                      setProblem(null);
                      setTries((n) => n + 1);
                    }}
                  >
                    Try again
                  </button>
                ) : null}
              </>
            ) : full ? null : (
              `Loading ${fileSize(file.bytes)}…`
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Voice({ file, at, mine }: { file: ChatFile; at: string; mine: boolean }) {
  const store = useContext(FilesContext);
  return (
    <VoiceBar
      id={file.id}
      ext={file.ext}
      durationMs={file.durationMs ?? 0}
      onInk={mine}
      load={async () => {
        const answer = (await store?.load(file.id)) ?? "no_answer";
        if (isProblem(answer)) throw { what: answer };
        return answer;
      }}
      onSave={() =>
        void store?.load(file.id).then((answer) => {
          if (answer.startsWith("blob:")) saveFrom(answer, saveName(file, at));
        })
      }
    />
  );
}

function FileLine({ name, detail, onInk }: { name: string; detail: string; onInk: boolean }) {
  return (
    <>
      <span
        className={cn(
          "flex size-11 shrink-0 items-center justify-center rounded-md border",
          onInk ? "border-background/40" : "border-foreground/20",
        )}
      >
        <FileText strokeWidth={1.75} className="size-5" aria-hidden />
      </span>
      <span className="flex min-w-0 flex-1 flex-col text-left">
        <span className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere]">
          <bdi>{name}</bdi>
        </span>
        <span className="text-xs opacity-80">{detail}</span>
      </span>
    </>
  );
}

function DocumentRow({ file, mine, sender }: { file: ChatFile; mine: boolean; sender: string }) {
  const store = useContext(FilesContext);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<FileProblem | null>(null);
  const detail = `${chatFileLabel(file)}, ${fileSize(file.bytes)}`;

  async function download() {
    setBusy(true);
    setProblem(null);
    const answer = (await store?.document(file.id)) ?? "no_answer";
    setBusy(false);
    if (typeof answer === "string") return setProblem(answer);
    const url = URL.createObjectURL(answer);
    saveFrom(url, file.name ?? "Document");
    // The device has taken it long before this.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setOpen(false);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setProblem(null);
          setOpen(true);
        }}
        data-testid="chat-document"
        className="flex min-h-11 w-[min(16rem,62vw)] items-center gap-2"
      >
        <FileLine name={file.name ?? "Document"} detail={detail} onInk={mine} />
      </button>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/40" />
          <Dialog.Content
            data-testid="chat-document-ask"
            className="fixed inset-x-4 bottom-4 z-[70] mx-auto flex max-w-md flex-col gap-4 rounded-xl border border-line bg-background p-5 text-foreground outline-none sm:top-1/2 sm:bottom-auto sm:-translate-y-1/2"
          >
            <Dialog.Title className="m-0 text-lg leading-snug font-bold">
              Download this file?
            </Dialog.Title>
            <span className="flex items-center gap-3">
              <FileLine name={file.name ?? "Document"} detail={detail} onInk={false} />
            </span>
            <Dialog.Description className="m-0 text-[15px]">
              {mine ? (
                "You sent this file. "
              ) : (
                <>
                  <bdi>{sender}</bdi> sent it.{" "}
                </>
              )}
              Files in chats aren&apos;t scanned for viruses. Open it only if you know what it is
              and expected it.
            </Dialog.Description>
            {problem ? (
              <p role="alert" className="m-0 text-sm">
                {PROBLEMS[problem]}
              </p>
            ) : null}
            <span className="flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button variant="outline" className="h-11">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button
                className="h-11"
                disabled={busy}
                onClick={() => void download()}
                data-testid="chat-document-download"
              >
                {busy ? "Getting it…" : "Download"}
              </Button>
            </span>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

/** One's own file before it is saved, from the device itself. */
export function OutgoingFileView({ file, id }: { file: OutgoingFile; id: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const picture =
    file.kind === "photo" ? (file.small ?? file.blob) : file.kind === "voice" ? file.blob : null;
  useEffect(() => {
    if (!picture) return;
    const made = URL.createObjectURL(picture);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the browser's own, let go with the row
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [picture]);
  if (file.kind === "voice") {
    return (
      <VoiceBar
        id={`out-${id}`}
        ext={file.ext}
        durationMs={file.durationMs ?? 0}
        load={async () => url ?? Promise.reject({ what: "no_answer" })}
        onInk
      />
    );
  }
  if (file.kind === "photo") {
    return (
      <span
        className="relative block max-w-full overflow-hidden rounded-md bg-surface"
        style={photoBox(file.width, file.height)}
      >
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element -- a picture on this device
          <img src={url} alt="Your photo" className="absolute inset-0 size-full object-cover" />
        ) : null}
      </span>
    );
  }
  return (
    <span className="flex min-h-11 w-[min(16rem,62vw)] items-center gap-2">
      <FileLine
        name={file.name ?? "Document"}
        detail={`${chatFileLabel(file)}, ${fileSize(file.blob.size)}`}
        onInk
      />
    </span>
  );
}
