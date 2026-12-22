import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { TodayBell, TodayBellFallback, TodayBellProvider } from "@/components/shell/today-bell";

vi.mock("next/navigation", () => ({
  usePathname: () => "/app",
  useRouter: () => ({ refresh: () => undefined }),
}));

/** The source of `BellSlot`, which decides what the bell waits for. */
function bellSlot(): string {
  const source = readFileSync("src/app/app/_shell/slots.tsx", "utf8");
  const slot = source.slice(source.indexOf("export function BellSlot"));
  return slot.slice(0, slot.indexOf("\n}\n"));
}

describe("today bell", () => {
  it("the Suspense fallback is the plain bell link and reads no path", () => {
    const html = renderToStaticMarkup(<TodayBellFallback />);
    expect(html).toContain('href="/app#today"');
    expect(html).toContain('data-testid="today-bell"');
    expect(html).not.toContain("today-bell-count");
    expect(html.toLowerCase()).not.toContain("nothing waiting");
  });

  it("BellSlot renders TodayBell (which reads usePathname) inside Suspense with the plain fallback", () => {
    expect(bellSlot()).toMatch(
      /<Suspense fallback=\{<TodayBellFallback \/>\}>\s*<TodayBell \/>\s*<\/Suspense>/,
    );
  });

  it("BellSlot reads the session only beside the bell, so the bell never waits for it", () => {
    expect(bellSlot()).toMatch(
      /<Suspense fallback=\{null\}>\s*<ShellCompanyInner \/>\s*<\/Suspense>/,
    );
    expect(bellSlot()).not.toMatch(/await|getPageSession/);
  });

  it("the bell is the panel's button before its company is known, with no number", () => {
    const html = renderToStaticMarkup(
      <TodayBellProvider>
        <TodayBell />
      </TodayBellProvider>,
    );
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('href="/app#today"');
    expect(html).not.toContain("today-bell-count");
    expect(html.toLowerCase()).not.toContain("nothing waiting");
  });

  it("the provider never changes its context value, which would redraw parts still streaming in", () => {
    const source = readFileSync("src/components/shell/today-bell.tsx", "utf8");
    const from = source.indexOf("export function TodayBellProvider");
    const provider = source.slice(from, source.indexOf("\n}\n", from));
    // One store for the shell's life, with no setter to change it.
    expect(provider).toContain("const [store] = useState(createBellStore);");
    expect(provider).toContain("<BellContext.Provider value={store}>");
    expect(provider.match(/use[A-Z]\w+/g)).toEqual(["useState"]);
  });
});
