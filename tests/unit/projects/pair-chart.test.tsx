import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PairChart } from "@/components/dashboard/pair-chart";

describe("PairChart (slice 13.13)", () => {
  const html = renderToStaticMarkup(
    <PairChart
      label="Budget against spend by project"
      names={["Budget", "Spent"]}
      rows={[
        { key: "a", label: "Refit", first: 100_00n, second: 150_00n, flag: "▼ Over by ₦50" },
        { key: "b", label: "Move", first: 90_00n, second: null, flag: null },
      ]}
    />,
  );
  const [refit, move] = html.split("<li").slice(1);

  it("names both series in a key and beside every amount", () => {
    expect(html).toContain('data-testid="chart-legend"');
    expect(refit).toContain("Budget: ₦100.00");
    expect(refit).toContain("Spent: ₦150.00");
  });

  it("says an overrun in words, not by colour alone", () => {
    expect(refit).toContain("▼ Over by ₦50");
    expect(move).not.toContain("▼");
  });

  it("draws no bar and no ₦0 for a hidden amount", () => {
    expect(move).toContain("Spent: Not shown");
    expect(move).not.toContain("₦0");
    expect(move!.match(/width:/g)).toHaveLength(1);
  });
});
