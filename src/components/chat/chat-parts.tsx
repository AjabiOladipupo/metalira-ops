"use client";

import { Building2, ChevronLeft, FolderKanban, MapPin, Users } from "lucide-react";
import { useEffect, useRef } from "react";

import { PhotoFace } from "@/components/profile-photo";
import type { ChatKind, ChatPerson } from "@/lib/chat-types";
import { chatInitials } from "@/lib/chat-view";
import { cn } from "@/lib/utils";

import { useFace } from "./chat-faces";

const MARKS: Partial<Record<ChatKind, typeof Users>> = {
  site: MapPin,
  department: Building2,
  project: FolderKanban,
};

/**
 * A person's picture when the reader may see it, else their initials; the people mark for a group.
 * The name is always beside it.
 */
export function ChatFace({
  name,
  kind = "direct",
  userId,
}: {
  name: string;
  kind?: ChatKind;
  userId?: string | null;
}) {
  const photo = useFace(kind === "direct" ? userId : null);
  const Mark = MARKS[kind] ?? Users;
  if (photo) return <PhotoFace src={photo} size={44} className="border border-line" />;
  return (
    <span
      aria-hidden
      className="flex size-11 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-sm font-semibold text-foreground"
    >
      {kind === "direct" ? (
        chatInitials(name)
      ) : (
        <Mark strokeWidth={1.75} className="size-5" aria-hidden />
      )}
    </span>
  );
}

/** Under a person's name: whether it is a manager's login, as another person may share the name. */
export function personDetail(person: {
  isManager: boolean;
  leads?: boolean;
  jobTitle: string | null;
}): string {
  return [person.isManager ? "Manager" : person.leads ? "Supervisor" : null, person.jobTitle]
    .filter(Boolean)
    .join(" · ");
}

/**
 * One chat, New chat or the people of a group. On a phone it fills the part of the screen the
 * keyboard leaves free, over the app's own bars; from lg up it is the right-hand column. On iPhones
 * the page doesn't shrink for the keyboard, so the height is read from the visible part.
 */
export function ChatPanel({
  children,
  label,
  testId,
  worker,
}: {
  children: React.ReactNode;
  label: string;
  testId: string;
  worker: boolean;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = ref.current;
    const view = window.visualViewport;
    if (!element || !view) return;
    const fit = () => {
      element.style.setProperty("--chat-h", `${view.height}px`);
      element.style.setProperty("--chat-top", `${view.offsetTop}px`);
    };
    fit();
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    return () => {
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
    };
  }, []);
  return (
    <section
      ref={ref}
      aria-label={label}
      data-testid={testId}
      className={cn(
        "fixed inset-x-0 top-[var(--chat-top,0px)] z-50 mx-auto flex h-[var(--chat-h,100dvh)] min-w-0 flex-col bg-background text-foreground",
        worker ? "max-w-[430px]" : "lg:static lg:z-auto lg:mx-0 lg:h-full lg:flex-1",
      )}
    >
      {children}
    </section>
  );
}

export function PanelBar({
  title,
  detail,
  onBack,
  backLabel,
  hideBackOnDesktop = false,
  children,
}: {
  title: string;
  detail?: string;
  onBack: () => void;
  backLabel: string;
  /** From lg up the list is beside it, so there is nowhere to go back to. */
  hideBackOnDesktop?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <header className="flex min-h-16 shrink-0 items-center gap-1 border-b border-line px-2 pt-[env(safe-area-inset-top)]">
      <button
        type="button"
        onClick={onBack}
        aria-label={backLabel}
        data-testid="chat-back"
        className={cn(
          "flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-surface",
          hideBackOnDesktop && "lg:hidden",
        )}
      >
        <ChevronLeft strokeWidth={1.75} className="size-[22px]" aria-hidden />
      </button>
      <div className="flex min-w-0 flex-1 flex-col px-1 lg:pl-3">
        <h2 className="m-0 truncate font-display text-lg leading-tight font-bold">
          <bdi>{title}</bdi>
        </h2>
        {/* The bar's height is fixed, so only the name moves when the words arrive. */}
        {detail ? (
          <span className="h-5 truncate type-caption text-fg-muted" data-testid="chat-detail">
            <bdi>{detail}</bdi>
          </span>
        ) : null}
      </div>
      {children}
    </header>
  );
}

/** A person in a list to choose from. */
export function PersonRow({
  person,
  onChoose,
  chosen,
  disabled,
}: {
  person: ChatPerson;
  onChoose: () => void;
  /** Set where several are chosen at once. */
  chosen?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onChoose}
      disabled={disabled}
      aria-pressed={chosen}
      data-testid="chat-person"
      className="flex min-h-16 w-full items-center gap-3 px-4 text-left hover:bg-surface disabled:opacity-60"
    >
      <ChatFace name={person.name} userId={person.userId} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[15px] font-medium">
          <bdi>{person.name}</bdi>
        </span>
        {personDetail(person) ? (
          <span className="truncate type-caption text-fg-muted">
            <bdi>{personDetail(person)}</bdi>
          </span>
        ) : null}
      </span>
      {chosen === undefined ? null : (
        <span
          aria-hidden
          className={cn(
            "size-5 shrink-0 rounded-full border-[1.5px] border-foreground",
            chosen && "border-[6px] border-signal",
          )}
        />
      )}
    </button>
  );
}

export function PanelNote({ children, alert }: { children: React.ReactNode; alert?: boolean }) {
  return (
    <p role={alert ? "alert" : undefined} className="m-0 px-4 py-6 text-[15px] text-fg-muted">
      {children}
    </p>
  );
}

export const FIELD =
  "h-11 w-full min-w-0 rounded-lg border border-line bg-background px-3 text-base text-foreground placeholder:text-fg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal lg:text-sm";
