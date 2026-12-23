"use client";

import type { Say } from "@/lib/words";
import { useSay } from "@/components/words";
import { Download, Ellipsis, FilePen, Paperclip, SendHorizontal, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";

import { LiraAvatar } from "@/components/lira-avatar";
import { LiraMarkdown } from "@/components/lira-markdown";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  isLiraDownloadHref,
  isLiraFormHref,
  isSafeLiraHref,
  LIRA_COPY,
  LIRA_MAX_CHARS,
  LIRA_MAX_TURNS,
  type LiraCard,
  type LiraDownload,
  type LiraLink,
  type LiraStatus,
} from "@/lib/lira";
import { IMPORTS_BUCKET } from "@/lib/people-import";
import { createBrowserSupabase } from "@/lib/supabase/client";
import { ASK_LIRA_EVENT } from "@/components/lira/ask-lira-button";
import { LiraCardView } from "@/components/lira/lira-card";
import { askLiraAction, confirmLiraCardAction } from "@/server/lira/actions";
import { checkImportUpload, startImportUpload } from "@/server/people/imports/actions";

import { LiraFab, useLiraPosition } from "./lira-fab";

/**
 * The "Ask Lira" panel in the manager shell (docs/LIRA_STAGE_1.md), opened from Lira's floating
 * avatar button (slice L1.3), which starts bottom-left and can be dragged to either edge (slice
 * L1.4, ./lira-fab.tsx). On wide screens the panel slides in from the side the button is on; on a
 * phone it fills the screen. The header's menu moves the button back to its corner. The
 * conversation lives only in this component's memory:
 * nothing is stored on the server, and a reload starts afresh. Lira's answers are read as a small,
 * safe Markdown (lists, bold, short tables; no HTML, no images, links only to `/app/` screens,
 * src/components/lira-markdown.tsx, slice L2.R); the person's words and the app's notices stay
 * plain text. Lira's proposed changes show as confirmation cards (src/components/lira/lira-card.tsx, slice L2.2): nothing
 * changes until the person presses Confirm on one. The links under an answer come from the server
 * (the screens behind the tools Lira used); a link inside the answer's own text is drawn only when
 * it is exactly one of those, with no query string, and any other target shows as its label.
 *
 * Slice L2.5: an owner or HR can attach an employee file (CSV or Excel). It goes to private Storage
 * and is checked on the server by the People import's own actions, exactly as on the import
 * screen; Lira gets only the import's id and reads counts and row problems, never the file. The
 * file's name stays in this panel.
 */

interface Message {
  role: "user" | "assistant";
  content: string;
  links?: LiraLink[];
  /** Files Lira made for the person to download (slice L2.12). */
  downloads?: LiraDownload[];
  /** Confirmation cards Lira proposed with this answer (slice L2.2). */
  cards?: LiraCard[];
  /** A refusal or error from the app, not an answer: not sent back as context. */
  notice?: boolean;
}

/** Matches the import's cap (src/server/people/import/limits.ts); the server checks again. */
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

interface Attached {
  batchId: string;
  name: string;
}

const examples = (say: Say) => [
  "How many clients still need billing details?",
  say("Which {sites} have no geofence?"),
  "How many people are clocked in today?",
];

/** Slice 12.0: nothing about clients while the company has Clients and billing off. */
const examplesWithoutBilling = (say: Say) => [
  say("Which {offices} have no geofence?"),
  "How many people are clocked in today?",
  "What is left before payroll?",
];

export function LiraPanel({
  status,
  canImport = false,
  billing = true,
}: {
  status: LiraStatus;
  /** Owner or HR with People on: may attach an employee file (slice L2.5). */
  canImport?: boolean;
  /** False while the company has Clients and billing off (slice 12.0). */
  billing?: boolean;
}) {
  const say = useSay();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, startTransition] = useTransition();
  const [attached, setAttached] = useState<Attached | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const { position, announcement, place, reset } = useLiraPosition();
  // The panel opens on the side the button is on; on a phone it fills the screen either way.
  const side = position?.edge ?? "left";

  // Slice PJ.S: a page's "Ask Lira" button opens the panel with its question typed in.
  useEffect(() => {
    const onAsk = (event: Event) => {
      const question = (event as CustomEvent<{ question?: unknown }>).detail?.question;
      if (typeof question !== "string") return;
      setDraft(question.slice(0, LIRA_MAX_CHARS));
      setOpen(true);
    };
    window.addEventListener(ASK_LIRA_EVENT, onAsk);
    return () => window.removeEventListener(ASK_LIRA_EVENT, onAsk);
  }, []);

  function ask(question: string, batchId: string | undefined = attached?.batchId) {
    const text = question.trim();
    if (!text || pending) return;
    const next: Message[] = [...messages, { role: "user", content: text }];
    setMessages(next);
    setDraft("");
    const context = next
      .filter((m) => !m.notice)
      .slice(-LIRA_MAX_TURNS)
      .map((m) => ({ role: m.role, content: m.content.slice(0, LIRA_MAX_CHARS) }));
    startTransition(async () => {
      const result = await askLiraAction({
        messages: context,
        ...(batchId ? { importBatchId: batchId } : {}),
      }).catch(() => null);
      setMessages((current) => [
        ...current,
        result?.ok
          ? {
              role: "assistant",
              content: result.answer,
              links: result.links,
              downloads: result.downloads,
              cards: result.cards,
            }
          : { role: "assistant", content: result?.message ?? LIRA_COPY.failed, notice: true },
      ]);
      requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end" }));
    });
  }

  /** The import screen's own steps: start, upload to private Storage, check on the server. */
  async function attach(file: File) {
    const notice = (content: string) =>
      setMessages((current) => [...current, { role: "assistant", content, notice: true }]);
    if (!/\.(csv|xlsx)$/i.test(file.name)) {
      notice(say("Attach a CSV or Excel (.xlsx) {employee|adj} file."));
      return;
    }
    if (file.size > MAX_IMPORT_BYTES) {
      notice("The file is larger than 5 MB. Split it into smaller files and attach each one.");
      return;
    }
    setUploading(file.name);
    try {
      const started = await startImportUpload({ fileName: file.name, size: file.size });
      if (!started.ok) {
        notice(started.message);
        return;
      }
      const { error } = await createBrowserSupabase()
        .storage.from(IMPORTS_BUCKET)
        .upload(started.path, file, { contentType: started.contentType, upsert: false });
      if (error) {
        notice("The upload didn't finish. Check your connection and try again.");
        return;
      }
      const checked = await checkImportUpload(started.batchId);
      if (!checked.ok) {
        notice(checked.message);
        return;
      }
      setAttached({ batchId: checked.batchId, name: file.name });
      // The file's name stays here: Lira is told only that a file is attached.
      ask(say("I attached {an employee|adj} file. What did the check find?"), checked.batchId);
    } catch {
      notice("The upload didn't finish. Try again in a minute.");
    } finally {
      setUploading(null);
    }
  }

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <LiraFab position={position} onPlace={place} />
      {/* Moves of the button, read out by screen readers. A bare live region (no status role), so it never clashes with a page's own status messages. */}
      <span aria-live="polite" aria-atomic="true" className="sr-only" data-testid="lira-fab-status">
        {announcement}
      </span>
      <SheetContent
        side={side}
        className="w-full gap-0 p-0 data-[side=left]:w-full data-[side=right]:w-full data-[side=left]:sm:max-w-md data-[side=right]:sm:max-w-md"
        data-testid="lira-panel"
      >
        <SheetHeader className="flex-row items-center gap-3 border-b border-line px-5 py-4 pr-24">
          <span className="size-10 shrink-0 overflow-hidden rounded-full border border-line">
            <LiraAvatar size={40} className="size-full" />
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <SheetTitle className="font-display text-lg font-semibold">Lira</SheetTitle>
            <SheetDescription className="text-sm text-fg-muted">
              Answers from your company&apos;s records, and changes for you to confirm.
            </SheetDescription>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="More options"
                className="absolute top-3 right-12"
              >
                <Ellipsis strokeWidth={1.75} aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-56 p-1.5">
              <DropdownMenuItem
                className="px-2.5 py-2 text-[15px]"
                onSelect={() => {
                  reset();
                  setOpen(false);
                }}
              >
                Move Lira back to the corner
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SheetHeader>

        {status === "ready" ? (
          <>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
              {messages.length === 0 ? (
                <div className="flex flex-col gap-3">
                  <p className="m-0 text-sm text-fg-muted">Try one of these:</p>
                  <ul className="m-0 flex list-none flex-col gap-2 p-0">
                    {(billing ? examples(say) : examplesWithoutBilling(say)).map((example) => (
                      <li key={example}>
                        <button
                          type="button"
                          onClick={() => ask(example)}
                          className="w-full rounded-lg border border-line px-3 py-2.5 text-left text-sm hover:bg-surface focus-visible:outline-2 focus-visible:outline-signal"
                        >
                          {example}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <ol className="m-0 flex list-none flex-col gap-4 p-0" aria-live="polite">
                {messages.map((m, i) => (
                  <li
                    key={i}
                    className={
                      m.role === "user"
                        ? "ml-8 self-end rounded-xl bg-surface px-3.5 py-2.5"
                        : "mr-4 flex flex-col gap-2"
                    }
                  >
                    <span className="sr-only">{m.role === "user" ? "You:" : "Lira:"}</span>
                    {m.role === "assistant" && !m.notice ? (
                      // Lira's answer, read as safe Markdown: lists, bold, short tables; links
                      // only to the app's own screens (slice L2.R).
                      <LiraMarkdown
                        text={m.content}
                        links={(m.links ?? []).map((link) => link.href)}
                        renderLink={({ href, text, key }) => (
                          <Link
                            key={key}
                            href={href}
                            onClick={() => setOpen(false)}
                            className="font-medium text-signal"
                          >
                            {text}
                          </Link>
                        )}
                      />
                    ) : (
                      // The person's own words and the app's notices stay plain text.
                      <p className="m-0 text-[15px] whitespace-pre-wrap">{m.content}</p>
                    )}
                    {m.links && m.links.length > 0 ? (
                      <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
                        {m.links
                          .filter((link) => isSafeLiraHref(link.href))
                          .map((link) => (
                            <li key={link.href}>
                              <Link
                                href={link.href}
                                onClick={() => setOpen(false)}
                                className="text-sm font-medium text-signal"
                              >
                                {link.label}
                              </Link>
                            </li>
                          ))}
                      </ul>
                    ) : null}
                    {m.downloads
                      ?.filter((d) => d.format === "FORM" && isLiraFormHref(d.href))
                      .map((d) => (
                        // Slice L2.15: a query draft opens the New query form prefilled; the
                        // person edits it and sends it themselves. Lira never raises a query.
                        <div
                          key={d.href}
                          className="flex flex-col gap-2 rounded-xl border border-line p-3 sm:flex-row sm:items-center sm:justify-between"
                          data-testid="lira-form-link"
                        >
                          <div className="flex min-w-0 flex-col">
                            <span className="text-sm font-semibold">{d.label}</span>
                            <span className="text-[13px] text-fg-muted">
                              Works for 15 minutes. Nothing is sent: you check it, edit it and send
                              it yourself.
                            </span>
                          </div>
                          <Button asChild size="sm">
                            {/* A plain link (L2.20): the draft is in the fragment, and on the
                                same page a fragment change must reach the form (hashchange). */}
                            <a href={d.href} onClick={() => setOpen(false)}>
                              <FilePen strokeWidth={1.75} aria-hidden />
                              Open the form
                            </a>
                          </Button>
                        </div>
                      ))}
                    {m.downloads
                      ?.filter((d) => d.format !== "FORM" && isLiraDownloadHref(d.href))
                      .map((d) => (
                        // Slice L2.12: a file made for the person; Lira never emails it.
                        <div
                          key={d.href}
                          className="flex flex-col gap-2 rounded-xl border border-line p-3 sm:flex-row sm:items-center sm:justify-between"
                          data-testid="lira-download"
                        >
                          <div className="flex min-w-0 flex-col">
                            <span className="text-sm font-semibold">{d.label}</span>
                            <span className="text-[13px] text-fg-muted">
                              Works for 15 minutes. Nothing is emailed: you send it on.
                            </span>
                          </div>
                          <Button asChild size="sm">
                            <a href={d.href} download>
                              <Download strokeWidth={1.75} aria-hidden />
                              Download {d.format}
                            </a>
                          </Button>
                        </div>
                      ))}
                    {m.cards?.map((card) => (
                      <LiraCardView
                        key={card.token}
                        card={card}
                        onNavigate={() => setOpen(false)}
                        onConfirm={(c, picked) =>
                          confirmLiraCardAction({ token: c.token, ...picked })
                        }
                      />
                    ))}
                  </li>
                ))}
                {pending ? (
                  <li className="text-sm text-fg-muted" role="status">
                    Lira is looking…
                  </li>
                ) : null}
              </ol>
              <div ref={endRef} />
            </div>
            {attached || uploading ? (
              <div
                className="flex items-center gap-2 border-t border-line px-5 pt-3 text-sm"
                data-testid="lira-attachment"
              >
                <Paperclip strokeWidth={1.75} className="size-4 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 truncate" role="status">
                  {uploading
                    ? `Checking every row of ${uploading}…`
                    : say`{Employee|adj} file attached: ${attached?.name ?? ""}`}
                </span>
                {attached && !uploading ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Remove the attached file"
                    onClick={() => setAttached(null)}
                  >
                    <X strokeWidth={1.75} aria-hidden />
                  </Button>
                ) : null}
              </div>
            ) : null}
            <form
              className="flex items-end gap-2 border-t border-line px-5 py-4"
              onSubmit={(event) => {
                event.preventDefault();
                ask(draft);
              }}
            >
              {canImport ? (
                <label
                  aria-disabled={pending || uploading !== null}
                  className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-line hover:bg-surface has-focus-visible:outline-2 has-focus-visible:outline-signal aria-disabled:pointer-events-none aria-disabled:opacity-50"
                >
                  <Paperclip strokeWidth={1.75} className="size-[18px]" aria-hidden />
                  <span className="sr-only">{say("Attach {an employee|adj} file")}</span>
                  <input
                    ref={fileRef}
                    type="file"
                    name="lira-employees"
                    accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    disabled={pending || uploading !== null}
                    className="sr-only"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      if (fileRef.current) fileRef.current.value = "";
                      if (file) void attach(file);
                    }}
                  />
                </label>
              ) : null}
              <label className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="sr-only">Your question</span>
                <textarea
                  data-kept
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      ask(draft);
                    }
                  }}
                  maxLength={LIRA_MAX_CHARS}
                  rows={2}
                  placeholder={
                    billing
                      ? say("Ask about clients, {sites}, rotas, leave…")
                      : "Ask about people, rotas, leave, payroll…"
                  }
                  className="min-h-11 w-full resize-none rounded-lg border border-line bg-background px-3 py-2.5 text-[15px] outline-none placeholder:text-fg-muted focus-visible:outline-2 focus-visible:outline-signal"
                />
              </label>
              <Button
                type="submit"
                size="icon"
                className="size-11 rounded-lg"
                aria-label="Ask"
                disabled={pending || draft.trim().length === 0}
              >
                <SendHorizontal strokeWidth={1.75} className="size-[18px]" aria-hidden />
              </Button>
            </form>
          </>
        ) : (
          <div className="flex flex-col gap-3 px-5 py-6">
            <p className="m-0 text-[15px] font-semibold" role="status">
              {status === "off" ? LIRA_COPY.off : LIRA_COPY.notConnected}
            </p>
            {status === "off" ? (
              <Link
                href="/app/settings/company#lira"
                onClick={() => setOpen(false)}
                className="text-sm font-medium text-signal"
              >
                Open company settings
              </Link>
            ) : null}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
