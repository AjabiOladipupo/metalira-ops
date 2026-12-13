import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import NotFound, { metadata } from "@/app/not-found";

describe("page not found (404)", () => {
  const markup = renderToStaticMarkup(<NotFound />);

  it("says the page wasn't found in the product voice", () => {
    expect(markup).toContain("<h1");
    expect(markup).toContain("Page not found");
    expect(markup).toContain("The link may be old, or the page has moved.");
    expect(markup).not.toMatch(/!|\p{Extended_Pictographic}/u);
  });

  it("links to the dashboard and the home page", () => {
    expect(markup).toMatch(/<a [^>]*href="\/app"[^>]*>Go to the dashboard<\/a>/);
    expect(markup).toMatch(/<a [^>]*href="\/"[^>]*>Go to the home page<\/a>/);
  });

  it("shows the not-found scene at the onboarding size", () => {
    expect(markup).toContain('data-illustration="not-found"');
    expect(markup).toContain('height="240"');
  });

  it("is titled and kept out of search results", () => {
    expect(metadata.title).toBe("Page not found");
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});
