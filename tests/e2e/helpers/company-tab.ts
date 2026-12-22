import type { Page } from "@playwright/test";

/**
 * The browser part of slice 13.14 bypassed: this tab never sees the readable copy of the company
 * choice, so it can't tell that it is on another company. What the server does alone is left.
 */
export function hideOpenCompany(page: Page): Promise<unknown> {
  return page.addInitScript(() => {
    const own = Object.getOwnPropertyDescriptor(Document.prototype, "cookie")!;
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get: () =>
        (own.get!.call(document) as string)
          .split("; ")
          .filter((c) => !c.startsWith("mo_org_open="))
          .join("; "),
      set: (value: string) => own.set!.call(document, value),
    });
  });
}
