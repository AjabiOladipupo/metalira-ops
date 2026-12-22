"use client";

import { Bell } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  type ComponentProps,
  type ReactNode,
} from "react";

import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { OTHER_COMPANY, readToday } from "@/lib/home/read-today";
import { bellState, failedToday, type TodayList } from "@/lib/home/today";
import { cn } from "@/lib/utils";

import { TodayPanel } from "./today-panel";

/** What Home read, and the company it is about. */
interface Published {
  list: TodayList;
  organisationId: string;
}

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
interface BellState {
  published: Published | null;
  /** The company the shell shows, and how often it has changed; no id until it streams in. */
  shell: { id: string | null; changes: number };
}

const NOTHING_YET: BellState = { published: null, shell: { id: null, changes: 0 } };

/**
 * What the page hands the bell, kept outside React state on purpose. The provider wraps the whole
 * page, so a changed context value there reaches every part still streaming in, and React then
 * draws those parts again in the browser instead of using the HTML on its way (for a moment the
 * document holds both). The context value never changes; only the bell listens to the store.
 */
function createBellStore() {
  let state = NOTHING_YET;
  const listeners = new Set<() => void>();
  let arrived: (id: string) => void = () => undefined;
  const set = (next: BellState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    publish: (published: Published | null) => set({ ...state, published }),
    publishCompany(id: string) {
      arrived(id);
      const { shell } = state;
      if (shell.id === id) return;
      set({ ...state, shell: { id, changes: shell.changes + (shell.id === null ? 0 : 1) } });
    },
    /** Answers with the shell's first company, for a tap made before it streamed in. */
    arrival: new Promise<string>((resolve) => (arrived = resolve)),
  };
}

type BellStore = ReturnType<typeof createBellStore>;

const BellContext = createContext<BellStore | null>(null);

/** Wraps the manager shell so Home can reach the bell; draws nothing itself. */
export function TodayBellProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createBellStore);
  return <BellContext.Provider value={store}>{children}</BellContext.Provider>;
}

/**
 * Rendered by the shell once the session is read: hands the bell the company the shell shows. The
 * bell is drawn without waiting for it, so a tap opens the panel from the first moment.
 */
export function ShellCompany({ organisationId }: { organisationId: string }) {
  const publishCompany = useContext(BellContext)?.publishCompany;
  useEffect(() => publishCompany?.(organisationId), [publishCompany, organisationId]);
  return null;
}

/** Rendered by Home with what it read; clears itself when Home goes away. */
export function PublishToday({ list, organisationId }: Published) {
  const context = useContext(BellContext);
  const publish = context?.publish;
  useEffect(() => {
    publish?.({ list, organisationId });
    return () => publish?.(null);
  }, [publish, list, organisationId]);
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

/** Opening the panel again on the same page this soon shows the answer it just had. */
const REUSE_MS = 5_000;

/**
 * The bell and its panel. It reads the path, which cacheComponents requires to sit inside a
 * Suspense boundary on a prerendered route, so render it through `BellSlot`
 * (src/app/app/_shell/slots.tsx), never bare. Keyed by the shell's company changing, so nothing read for one is carried over.
 */
export function TodayBell() {
  const store = useContext(BellContext);
  return store ? <StoreBell store={store} /> : <TodayBellFallback />;
}

function StoreBell({ store }: { store: BellStore }) {
  const state = useSyncExternalStore(store.subscribe, store.get, () => NOTHING_YET);
  return <CompanyBell key={state.shell.changes} {...state} arrival={store.arrival} />;
}

function CompanyBell({ published, shell, arrival }: BellState & { arrival: Promise<string> }) {
  const pathname = usePathname();
  const router = useRouter();
  // Home may have been drawn for a company chosen in another tab, under this shell's older name.
  const fromHome =
    pathname === "/app" && published !== null && published.organisationId === shell.id
      ? published.list
      : null;

  const [open, setOpen] = useState(false);
  const [fetched, setFetched] = useState<TodayList | null>(null);
  const [refreshing, startRefresh] = useTransition();
  const bell = useRef<HTMLAnchorElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  /** The read this page is waiting for (`at` null) or was answered by, for repeated taps. */
  const held = useRef<{ path: string; controller: AbortController; at: number | null } | null>(
    null,
  );
  const panelId = useId();
  const titleId = useId();

  // Any move to another page (a row, Back) closes the panel.
  const [shownOn, setShownOn] = useState(pathname);
  if (shownOn !== pathname) {
    setShownOn(pathname);
    setOpen(false);
  }

  // Nothing is still being read once the shell goes away or shows another company.
  useEffect(() => () => held.current?.controller.abort(), []);

  function read() {
    held.current?.controller.abort();
    const mine: NonNullable<typeof held.current> = {
      path: pathname,
      controller: new AbortController(),
      at: null,
    };
    held.current = mine;
    setFetched(null);
    const timer = setTimeout(() => mine.controller.abort(), READ_TIMEOUT_MS);
    void readToday(shell.id ?? arrival, mine.controller.signal).then((answer) => {
      clearTimeout(timer);
      // An older read, dropped for a newer one, never overwrites it.
      if (held.current !== mine) return;
      if (answer === OTHER_COMPANY) {
        // Draw the page again for the company that is active now. That replaces this bell; if it
        // turns out to be the same company after all, the panel offers to try again.
        held.current = null;
        setFetched(failedToday());
        startRefresh(() => router.refresh());
        return;
      }
      // Only a whole answer is worth showing again.
      if (answer.failed || answer.unavailable.length > 0) held.current = null;
      else mine.at = Date.now();
      setFetched(answer);
    });
  }

  function show() {
    setOpen(true);
    if (fromHome) return;
    // Repeated taps wait for the read already running, or see the answer it gave just now.
    const last = held.current;
    if (last?.path === pathname && (last.at === null || Date.now() - last.at < REUSE_MS)) return;
    read();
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
