"use client";

import { usePathname, useRouter } from "next/navigation";
import { AlertDialog } from "radix-ui";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";

import { Button } from "@/components/ui/button";
import {
  COMPANY_ASK_SESSION_HEADER,
  COMPANY_HEADER,
  COMPANY_NOW_HEADER,
} from "@/lib/company-check";
import { companyTab, mightSave, type TabCompany } from "@/lib/company-tab";

/** Says which company a part of the page was drawn for. Draws nothing. */
export function CompanyMark({
  part,
  company,
  companies,
}: {
  part: "shell" | "page";
  company: string;
  companies?: TabCompany[];
}) {
  useEffect(() => {
    companyTab.mark(part, company, companies);
    return () => companyTab.unmark(part, company);
  }, [part, company, companies]);
  return null;
}

/** How long after pressing save it may still go on by itself, once back in the company. */
const SEND_WITHIN_MS = 3 * 60 * 1000;

/** A search or filter form only opens an address, like a link: it saves nothing. */
function onlyOpensAPage(form: HTMLFormElement): boolean {
  return form.method === "get" && (form.getAttribute("action") ?? "").startsWith("/");
}

/**
 * One company per tab (slice 13.14). In the /app layout, so it covers every page:
 * - the top bar and the page drawn for different companies: both are drawn again, once;
 * - the tab shows a company the browser has left: a note, and nothing is saved until the person
 *   chooses. A save pressed there is stopped, so what was typed stays; it goes on once they switch
 *   back, if that is within a few minutes, and otherwise they press it again.
 */
export function CompanyWatch() {
  const router = useRouter();
  const pathname = usePathname();
  useSyncExternalStore(companyTab.subscribe, companyTab.version, () => 0);
  // The first draw must match the server's, which has no cookie to compare.
  const [mounted, setMounted] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [tried, setTried] = useState<string | null>(null);
  /** The page the "You switched" note belongs to. */
  const [movedOn, setMovedOn] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** The form whose save was stopped before it went anywhere. */
  const stopped = useRef<{ form: HTMLFormElement; by: HTMLElement | null; at: number } | null>(
    null,
  );
  /** Saves that aren't forms (a button's own action), held before they are sent. */
  const waiting = useRef<{ go: () => void; at: number }[]>([]);
  /** A held save waited too long to be sent without the person pressing it again. */
  const [late, setLate] = useState(false);
  /** The company to press save again for, once back in it. */
  const [again, setAgain] = useState<string | null>(null);
  const send = useRef<typeof fetch | null>(null);

  const state = mounted ? companyTab.state() : ({ kind: "same" } as const);
  const mixed = state.kind === "mixed" ? state.key : null;

  useEffect(() => {
    const mount = setTimeout(() => setMounted(true));
    const look = () => companyTab.look();
    // Browsers that tell every tab when a cookie changes; the rest look when the tab is used.
    const store = (window as { cookieStore?: EventTarget }).cookieStore;
    store?.addEventListener("change", look);
    window.addEventListener("focus", look);
    window.addEventListener("pageshow", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearTimeout(mount);
      store?.removeEventListener("change", look);
      window.removeEventListener("focus", look);
      window.removeEventListener("pageshow", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);

  // A form is stopped before it is sent, so it stays as it is and can be pressed again.
  useEffect(() => {
    const stop = (event: SubmitEvent) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || onlyOpensAPage(form)) return;
      if (companyTab.state().kind !== "stale") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      stopped.current = { form, by: event.submitter, at: Date.now() };
      setAsking(true);
      companyTab.look();
    };
    window.addEventListener("submit", stop, { capture: true });
    return () => window.removeEventListener("submit", stop, { capture: true });
  }, []);

  // Everything else that saves goes through fetch (Server Actions, exports): one gate holds it.
  useEffect(() => {
    const original = window.fetch;
    const gate: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : null;
      const url = request?.url ?? String(input);
      const method = init?.method ?? request?.method ?? "GET";
      if (!mightSave(method, url, window.location.origin)) return original(input, init);
      const answered = () =>
        new Promise<void>((resolve) => {
          waiting.current.push({ go: resolve, at: Date.now() });
          setAsking(true);
          companyTab.look();
        });
      if (companyTab.state().kind === "stale") await answered();
      // Slice 13.15: says which company the page is for; the server refuses when it is another.
      const sendIt = (extra?: string) => {
        const headers = new Headers(init?.headers ?? request?.headers);
        const company = companyTab.madeFor();
        if (company) headers.set(COMPANY_HEADER, company);
        if (extra) headers.set(extra, "1");
        // A Request's body can be read once, so a copy goes and the request stays.
        return original(request ? request.clone() : input, { ...init, headers });
      };
      const response = await sendIt();
      const now = response.status === 409 ? response.headers.get(COMPANY_NOW_HEADER) : null;
      // The proxy answered before anything ran, so sending it again can't save it twice.
      if (now === null) return response;
      if (!companyTab.serverSays(now)) return sendIt(COMPANY_ASK_SESSION_HEADER);
      await answered();
      return sendIt();
    };
    send.current = original;
    window.fetch = gate;
    return () => {
      if (window.fetch === gate) window.fetch = original;
    };
  }, []);

  useEffect(() => {
    if (mixed === null || mixed === tried) return;
    const timer = setTimeout(() => {
      setTried(mixed);
      setMovedOn(pathname);
      startRefresh(() => router.refresh());
    });
    return () => clearTimeout(timer);
  }, [mixed, tried, pathname, router]);

  const switchBack = useCallback(async (to: TabCompany) => {
    setSwitching(true);
    setProblem(null);
    try {
      const response = await send.current!("/app/switch-company", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organisationId: to.id }),
      });
      if (!response.ok) {
        setProblem(
          response.status === 403
            ? `You can no longer open ${to.name}.`
            : `Couldn't switch back to ${to.name}. Try again.`,
        );
        return;
      }
      // Only what was pressed just now goes on by itself; after a while the person presses again,
      // so nothing is saved that they have forgotten. A reload drops both lists.
      const fresh = (at: number) => Date.now() - at < SEND_WITHIN_MS;
      if (!waiting.current.every((w) => fresh(w.at))) {
        setLate(true);
        return;
      }
      setAsking(false);
      companyTab.back();
      for (const { go } of waiting.current.splice(0)) go();
      const form = stopped.current;
      stopped.current = null;
      if (form && fresh(form.at) && form.form.isConnected) {
        form.form.requestSubmit(form.by?.isConnected ? form.by : null);
      } else if (form) {
        setAgain(to.name);
      }
    } catch {
      setProblem(`Couldn't switch back to ${to.name}. Check your connection and try again.`);
    } finally {
      setSwitching(false);
    }
  }, []);

  if (state.kind === "mixed") {
    // One try didn't bring them together: the person decides, no loop.
    if (state.key !== tried || refreshing) return null;
    return (
      <Note>
        <span>This page and the top bar show different companies.</span>
        <Button size="sm" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </Note>
    );
  }

  if (state.kind === "stale") {
    const { shows, now } = state;
    const buttons = (
      <>
        <Button disabled={switching} onClick={() => void switchBack(shows)}>
          {switching ? "Switching…" : `Switch back to ${shows.name}`}
        </Button>
        <Button variant="outline" disabled={switching} onClick={goHome}>
          Go to {now.name}
        </Button>
      </>
    );
    return (
      <>
        <Note>
          <span>
            This page is for <strong>{shows.name}</strong>. You&apos;re now in{" "}
            <strong>{now.name}</strong>, so nothing can be saved here.
          </span>
          {asking ? null : <span className="flex flex-wrap gap-2">{buttons}</span>}
          {problem && !asking ? <span role="alert">{problem}</span> : null}
        </Note>
        {asking ? (
          <Stop title={`This page is for ${shows.name}`}>
            <p className="m-0 text-sm text-fg-muted">
              You&apos;re now in {now.name}. Switch back to {shows.name} to save this. What you
              typed is kept, unless you go to {now.name}.
            </p>
            {problem ? (
              <p role="alert" className="m-0 text-sm font-medium">
                {problem}
              </p>
            ) : null}
            <div className="flex flex-col gap-2 sm:flex-row">{buttons}</div>
          </Stop>
        ) : null}
      </>
    );
  }

  if (late) {
    // The held request can't be given back to its button, so the page starts again.
    return (
      <Stop title="Not saved: too much time has passed">
        <p className="m-0 text-sm text-fg-muted">
          You&apos;re back in the right company. Reload this page, then make the change again.
        </p>
        <Button onClick={() => window.location.reload()}>Reload</Button>
      </Stop>
    );
  }

  if (again !== null) {
    return (
      <Note>
        <span>
          You&apos;re back in <strong>{again}</strong>. Not saved yet: press save again.
        </span>
        <Button size="sm" variant="outline" onClick={() => setAgain(null)}>
          Close
        </Button>
      </Note>
    );
  }

  const here = companyTab.shown();
  return movedOn === pathname && !refreshing && here ? (
    <Note>
      <span>
        You switched to <strong>{here.name}</strong>. This page now shows {here.name}.
      </span>
      <Button size="sm" variant="outline" onClick={() => setMovedOn(null)}>
        Close
      </Button>
    </Note>
  ) : null;
}

/**
 * Home, not this address: a record of one company isn't in the other. A full page load on purpose:
 * it drops a save still waiting on this page.
 */
function goHome() {
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- as above
  window.location.assign("/app");
}

/** A save is waiting, so it needs one of the answers: no close button, and Escape does nothing. */
function Stop({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <AlertDialog.Root open>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-[70] bg-black/40" />
        <AlertDialog.Content
          data-testid="company-stop"
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => e.preventDefault()}
          className="fixed top-1/2 left-1/2 z-[70] flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl border border-line bg-popover p-6 text-popover-foreground shadow-lg"
        >
          <AlertDialog.Title className="m-0 type-h3">{title}</AlertDialog.Title>
          {children}
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

/** Stays in view while scrolling, under the sticky top bar. */
function Note({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="status"
      data-testid="company-note"
      className="sticky top-[calc(var(--app-bar-h)+0.5rem)] z-30 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-fg bg-bg p-4 text-sm"
    >
      {children}
    </div>
  );
}
