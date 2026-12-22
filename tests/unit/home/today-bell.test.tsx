import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { TodayBellFallback } from "@/components/shell/today-bell";

describe("today bell", () => {
  it("the Suspense fallback is the plain bell link and reads no path", () => {
    const html = renderToStaticMarkup(<TodayBellFallback />);
    expect(html).toContain('href="/app#today"');
    expect(html).toContain('data-testid="today-bell"');
    expect(html).not.toContain("today-bell-count");
    expect(html.toLowerCase()).not.toContain("nothing waiting");
  });

  it("BellSlot renders TodayBell (which reads usePathname) for the shell's company, inside Suspense with the plain fallback", () => {
    const source = readFileSync("src/app/app/_shell/slots.tsx", "utf8");
    const slot = source.slice(source.indexOf("export function BellSlot"));
    const body = slot.slice(0, slot.indexOf("\n}\n"));
    expect(body).toMatch(/<Suspense fallback=\{<TodayBellFallback \/>\}>\s*<BellInner \/>\s*<\/Suspense>/);
    expect(source.match(/<TodayBell /g)).toHaveLength(1);
    expect(source).toMatch(
      /<TodayBell key=\{active\.organisationId\} organisationId=\{active\.organisationId\} \/>/,
    );
  });
});
