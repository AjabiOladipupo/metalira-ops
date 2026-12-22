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
import { COMPANY_HEADER } from "@/lib/company-check";
import {
  companyTab,
  answersForItself,
  mightSave,
  tabIsBehind,
  type TabCompany,
} from "@/lib/company-tab";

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

/** A search or filter form only opens an address, like a link: it saves nothing. */
function onlyOpensAPage(form: HTMLFormElement): boolean {
  return form.method === "get" && (form.getAttribute("action") ?? "").startsWith("/");
}

/**
 * One company per tab (slices 13.14 and 13.15). In the /app layout, so it covers every page:
 * - the top bar and the page drawn for different companies: both are drawn again, once;
 * - the tab shows a company the browser has left: a note, and a form pressed there is stopped
 *   before it starts, so what was typed stays. The person switches back and presses save again;
 *   nothing is kept back and nothing is ever sent by itself;
 * - everything else that saves (a button's action, an export) goes out saying which company the
 *   page is for, and the server refuses it when that isn't the active one.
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
  /** Something was pressed on a page that isn't for the current company. */
  const [askedOn, setAskedOn] = useState<string | null>(null);
  /** The page (address) where a save was stopped and still has to be pressed again. */
  const [again, setAgain] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const plainFetch = useRef<typeof fetch | null>(null);

  const state = mounted ? companyTab.state() : ({ kind: "same" } as const);
  // Drawn again once when the halves differ, or when this tab doesn't know the current company.
  const redraw =
    state.kind === "mixed" || (state.kind === "stale" && state.now === null) ? state.key : null;

  useEffect(() => {
    const mount = setTimeout(() => setMounted(true));
    const look = () => {
      companyTab.look();
      if (!tabIsBehind()) setAskedOn(null);
    };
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

  useEffect(() => {
    const stopped = () => {
      const now = companyTab.state();
      setAskedOn(now.kind === "stale" ? now.key : null);
      setAgain(window.location.pathname);
      companyTab.look();
    };
    const onSubmit = (event: SubmitEvent) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || onlyOpensAPage(form) || !tabIsBehind()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      stopped();
    };
    const original = window.fetch;
    const gate: typeof fetch = (input, init) => {
      const request = input instanceof Request ? input : null;
      const method = init?.method ?? request?.method ?? "GET";
      const url = request?.url ?? String(input);
      if (!mightSave(method, url, window.location.origin)) {
        return original(input, init);
      }
      // Never held: Next sends actions one after another, so a held one would block the rest.
      if (tabIsBehind() && !answersForItself(url, window.location.origin)) stopped();
      const company = companyTab.madeFor();
      if (!company) return original(input, init);
      const headers = new Headers(init?.headers ?? request?.headers);
      headers.set(COMPANY_HEADER, company);
      return original(input, { ...init, headers });
    };
    plainFetch.current = original;
    window.fetch = gate;
    window.addEventListener("submit", onSubmit, { capture: true });
    return () => {
      if (window.fetch === gate) window.fetch = original;
      window.removeEventListener("submit", onSubmit, { capture: true });
    };
  }, []);

  useEffect(() => {
    if (redraw === null || redraw === tried) return;
    const timer = setTimeout(() => {
      setTried(redraw);
      setMovedOn(pathname);
      startRefresh(() => router.refresh());
    });
    return () => clearTimeout(timer);
  }, [redraw, tried, pathname, router]);

  const switchTo = useCallback(async (to: TabCompany) => {
    setSwitching(true);
    setProblem(null);
    try {
      // Taken out first: called on the ref, a browser's own fetch refuses to run.
      const send = plainFetch.current ?? fetch;
      const response = await send("/app/switch-company", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organisationId: to.id }),
        // Signed out, this address answers with the sign-in page: that isn't a switch.
        redirect: "error",
      });
      if (response.status === 204) {
        setAskedOn(null);
        companyTab.look();
        return;
      }
      setProblem(
        response.status === 403
          ? `You can no longer open ${to.name}.`
          : `Couldn't switch back to ${to.name}. Try again.`,
      );
    } catch {
      setProblem(`Couldn't switch back to ${to.name}. Check your connection and try again.`);
    } finally {
      setSwitching(false);
    }
  }, []);

  if (redraw !== null && (redraw !== tried || refreshing)) return null;

  if (state.kind === "mixed") {
    // One try didn't bring them together: the person decides, no loop.
    return (
      <Note>
        <span>
          This page and the top bar show different companies, so nothing can be saved here.
        </span>
        <Button size="sm" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </Note>
    );
  }

  if (state.kind === "stale") {
    const { shows, now } = state;
    const asking = askedOn === state.key;
    const back = now ? `Switch back to ${shows.name}` : `Keep working in ${shows.name}`;
    const elsewhere = now ? (
      <>
        You&apos;re now in <strong>{now.name}</strong>
      </>
    ) : (
      <>Your browser is set to a company you can&apos;t open</>
    );
    const buttons = (
      <>
        <Button disabled={switching} onClick={() => void switchTo(shows)}>
          {switching ? "Switching…" : back}
        </Button>
        {now ? (
          <Button variant="outline" disabled={switching} onClick={goHome}>
            Go to {now.name}
          </Button>
        ) : null}
      </>
    );
    return (
      <>
        <Note>
          <span>
            This page is for <strong>{shows.name}</strong>. {elsewhere}, so nothing can be saved
            here.
          </span>
          {asking ? null : <span className="flex flex-wrap gap-2">{buttons}</span>}
          {problem && !asking ? <span role="alert">{problem}</span> : null}
        </Note>
        <AlertDialog.Root open={asking} onOpenChange={() => setAskedOn(null)}>
          <AlertDialog.Portal>
            <AlertDialog.Overlay className="fixed inset-0 z-[70] bg-black/40" />
            <AlertDialog.Content
              data-testid="company-stop"
              className="fixed top-1/2 left-1/2 z-[70] flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl border border-line bg-popover p-6 text-popover-foreground shadow-lg"
            >
              <AlertDialog.Title className="m-0 type-h3">Nothing was saved</AlertDialog.Title>
              <AlertDialog.Description className="m-0 text-sm text-fg-muted">
                This page is for {shows.name}. {elsewhere}. {back} and press save again.
                {now ? ` What you typed stays, unless you go to ${now.name}.` : null}
              </AlertDialog.Description>
              {problem ? (
                <p role="alert" className="m-0 text-sm font-medium">
                  {problem}
                </p>
              ) : null}
              <div className="flex flex-col gap-2 sm:flex-row">{buttons}</div>
            </AlertDialog.Content>
          </AlertDialog.Portal>
        </AlertDialog.Root>
      </>
    );
  }

  const here = companyTab.shown();
  if (!here || refreshing) return null;
  if (again === pathname) {
    return (
      <Note>
        <span>
          This page is for <strong>{here.name}</strong>. Nothing was saved yet: check it and press
          save again.
        </span>
        <Button size="sm" variant="outline" onClick={() => setAgain(null)}>
          Close
        </Button>
      </Note>
    );
  }
  return movedOn === pathname ? (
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

/** Home, not this address: a record of one company isn't in the other. */
function goHome() {
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load on purpose
  window.location.assign("/app");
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
