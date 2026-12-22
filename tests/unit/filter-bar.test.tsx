/**
 * Slice 13.12: one "Filters" button on a phone, whatever a page has behind it. The pills after the
 * second and the page's own form open together; a wider screen has "More filters" for the form.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { FilterBar, type DashboardFilter } from "@/components/dashboard/filter-bar";

const pill = (id: string, on = false): DashboardFilter => ({
  id,
  label: id,
  value: "",
  on,
  options: [{ value: "", label: `All ${id}`, href: "/" }],
});
const html = (props: Partial<Parameters<typeof FilterBar>[0]>) =>
  renderToStaticMarkup(
    <FilterBar label="Filter" filters={[pill("month", true), pill("site")]} {...props} />,
  );
const count = (text: string, part: string) => text.split(part).length - 1;

describe("FilterBar", () => {
  it("has no Filters button while everything is in view", () => {
    expect(html({})).not.toContain("Filters");
  });

  it("counts the pills and the form behind one button", () => {
    const more = { active: 2, form: <form aria-label="The rest" /> };
    const out = html({
      filters: [pill("month", true), pill("site"), pill("department", true)],
      more,
    });
    expect(count(out, ">Filters (3)<")).toBe(1);
    expect(count(out, ">More filters (2)<")).toBe(1);
    // The phone's button is hidden from sm up, the other below it: never both at once.
    expect(out).toMatch(/class="[^"]*sm:hidden[^"]*"[^>]*>(?:(?!<button).)*Filters \(3\)/);
    expect(out).toMatch(/class="[^"]*max-sm:hidden[^"]*"[^>]*>(?:(?!<button).)*More filters \(2\)/);
    expect(count(out, 'aria-label="The rest"')).toBe(1);
    expect(out).toMatch(/hidden=""[^>]*><form/);
  });

  it("keeps the old button for a page with only pills", () => {
    const out = html({ filters: [pill("a"), pill("b"), pill("c")] });
    expect(count(out, ">Filters<")).toBe(1);
    expect(out).not.toContain("More filters");
  });
});
