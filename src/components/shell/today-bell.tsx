"use client";

import { Bell } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ComponentProps,
  type ReactNode,
} from "react";

import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { readToday } from "@/lib/home/read-today";
import { bellState, type TodayList } from "@/lib/home/today";
import { cn } from "@/lib/utils";

import { TodayPanel } from "./today-panel";

/**
 * The top bar's bell (slice 11.1; its panel, docs/PHASE_11.md "Bell panel"). A tap opens "Needs
 * you today" over the page. On Home the panel shows the list Home already read (`PublishToday`),
 * and the bell carries its number. Everywhere else the list is read when the panel opens, so no
 * page pays for it before that, and the bell itself stays plain: a number that wasn't read just
 * now (the shell is not redrawn after an action, so it would go stale) is worse than none. A list
 * with any read that failed, or none, also leaves it plain, and its label then never says
 * "nothing waiting". Underneath it is a link to Home's list, so it works without script and
 * opens in a new tab like any link.
 */
const BellContext = createContext<{
  published: TodayList | null;
  publish: (value: TodayList | null) => void;
} | null>(null);

/** Wraps the manager shell so Home can reach the bell; draws nothing itself. */
export function TodayBellProvider({ children }: { children: ReactNode }) {
  const [published, setPublished] = useState<TodayList | null>(null);
  const value = useMemo(() => ({ published, publish: setPublished }), [published]);
  return <BellContext.Provider value={value}>{children}</BellContext.Provider>;
}

/** Rendered by Home with what it read; clears itself when Home goes away. */
export function PublishToday({ list }: { list: TodayList }) {
  const context = useContext(BellContext);
  const publish = context?.publish;
  useEffect(() => {
    publish?.(list);
    return () => publish?.(null);
  }, [publish, list]);
  return null;
}

/** The bell's look and link, with no hooks: the Suspense fallback and what `TodayBell` draws. */
export function BellLink({
  label,
  badge,
  ...props
}: { label: string; badge: string | null } & Omit<
  ComponentProps<typeof Link>,
  "href" | "children" | "className"
>) {
  return (
    <Link
      {...props}
      href="/app#today"
      aria-label={label}
      data-testid="today-bell"
      className={cn(
        "relative inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-line bg-background text-foreground no-underline transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal aria-expanded:bg-surface",
      )}
    >
      <Bell strokeWidth={1.75} className="size-[18px]" aria-hidden />
      {badge ? (
        <span
          aria-hidden
          data-testid="today-bell-count"
          className="absolute -top-1.5 -right-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-signal px-1 text-[11px] leading-none font-semibold text-white tabular-nums"
        >
          {badge}
        </span>
      ) : null}
    </Link>
  );
}

/** The plain bell: what the page shows before the client reads the path, and the Suspense fallback. */
export function TodayBellFallback() {
  return <BellLink {...bellState(null)} />;
}

/** A read that hasn't answered by now is one that failed: the panel offers to try again. */
const READ_TIMEOUT_MS = 30_000;

/**
 * The bell and its panel. It reads the path, which cacheComponents requires to sit inside a
 * Suspense boundary on a prerendered route, so render it through `BellSlot`
 * (src/app/app/_shell/slots.tsx), never bare.
 */
export function TodayBell() {
  const pathname = usePathname();
  const router = useRouter();
  const published = useContext(BellContext)?.published ?? null;
  const fromHome = pathname === "/app" ? published : null;

  const [open, setOpen] = useState(false);
  const [fetched, setFetched] = useState<TodayList | null>(null);
  const [refreshing, startRefresh] = useTransition();
  const bell = useRef<HTMLAnchorElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const reading = useRef<AbortController | null>(null);
  const panelId = useId();
  const titleId = useId();

  // Any move to another page (a row, Back) closes the panel.
  const [shownOn, setShownOn] = useState(pathname);
  if (shownOn !== pathname) {
    setShownOn(pathname);
    setOpen(false);
  }

  // Nothing is still being read once the panel is closed or the shell goes away.
  useEffect(() => {
    if (!open) return;
    return () => reading.current?.abort();
  }, [open]);

  function read() {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setFetched(null);
    const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
    void readToday(controller.signal).then((list) => {
      clearTimeout(timer);
      // An older read, dropped for a newer one or a closed panel, never overwrites it.
      if (reading.current === controller) setFetched(list);
    });
  }

  function show() {
    setOpen(true);
    if (!fromHome) read();
  }

  /** On Home the page's own list is read again, so the panel, the badge and the page agree. */
  function retry() {
    if (fromHome) startRefresh(() => router.refresh());
    else read();
  }

  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverAnchor asChild>
        <BellLink
          {...bellState(fromHome)}
          ref={bell}
          role="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={(event) => {
            // A new tab or window is still a link to Home's list.
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            if (open) setOpen(false);
            else show();
          }}
          onKeyDown={(event) => {
            if (event.key !== " ") return;
            event.preventDefault();
            event.currentTarget.click();
          }}
        />
      </PopoverAnchor>
      <PopoverContent
        ref={panel}
        id={panelId}
        aria-labelledby={titleId}
        data-testid="bell-panel"
        tabIndex={-1}
        align="end"
        sideOffset={8}
        collisionPadding={16}
        className="w-[calc(100vw-2rem)] max-w-[26rem] p-2"
        onOpenAutoFocus={(event) => {
          // The panel itself, so its name is read first and nothing is lost as the list arrives.
          event.preventDefault();
          panel.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          bell.current?.focus();
        }}
      >
        <TodayPanel
          list={refreshing ? null : (fromHome ?? fetched)}
          titleId={titleId}
          onRetry={retry}
          onClose={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}
