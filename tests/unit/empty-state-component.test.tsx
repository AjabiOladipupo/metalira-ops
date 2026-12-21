// Slice 11.3: the empty-screen component draws its sentence, its buttons and a Help link, and
// draws nothing for a help page that does not exist.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { EmptyState } from "@/components/empty-state";

describe("EmptyState", () => {
  it("keeps working with only a message", () => {
    const html = renderToStaticMarkup(<EmptyState message="No people yet." />);
    expect(html).toContain("No people yet.");
    expect(html).not.toContain("empty-state-actions");
    expect(html).not.toContain("empty-state-help");
  });

  it("draws the main button, the second button and the Help link in that order", () => {
    const html = renderToStaticMarkup(
      <EmptyState
        message="No people yet."
        action={<button type="button">Add an employee</button>}
        secondary={<button type="button">Import a file</button>}
        help="add-people"
      />,
    );
    const order = ["Add an employee", "Import a file", ">Help<"].map((s) => html.indexOf(s));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('href="/app/help/add-people"');
    expect(html).toContain('data-testid="empty-state-help"');
  });

  it("draws no Help link for a page nobody wrote, and never draws the reason", () => {
    const html = renderToStaticMarkup(
      <EmptyState
        message="Nothing here."
        help="no-such-page"
        noAction="Because there is nothing to do."
      />,
    );
    expect(html).not.toContain("empty-state-help");
    expect(html).not.toContain("Because there is nothing to do.");
  });
});
