/**
 * The reusable pick card's rows (decision 28; security review M1): two pick cards open in the
 * panel at once never share a checkbox id, and each row's label points at its own card's box, so
 * unticking a row on one card can never tick or untick the other.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LiraCardPick } from "@/components/lira/lira-card-pick";
import type { LiraPick } from "@/lib/lira";

const PICK: LiraPick = {
  label: "Shifts to fill",
  rows: [
    { key: "r1", label: "Gate A · Day", after: "Daniel Okafor (EMP-0001)" },
    { key: "r2", label: "Gate A · Night", after: "Musa Ibrahim (EMP-0002)" },
  ],
};

function twoCards(): string {
  return renderToStaticMarkup(
    <div>
      <LiraCardPick
        pick={PICK}
        ticked={new Set(["r1", "r2"])}
        onToggle={() => {}}
        disabled={false}
      />
      <LiraCardPick pick={PICK} ticked={new Set(["r2"])} onToggle={() => {}} disabled={false} />
    </div>,
  );
}

describe("LiraCardPick with two cards open", () => {
  const markup = twoCards();
  const cards = markup.split('data-testid="lira-card-pick"').slice(1);

  it("gives every checkbox a unique id", () => {
    const ids = [...markup.matchAll(/<input[^>]*\sid="([^"]+)"/g)].map((m) => m[1]!);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
  });

  it("points each row's label at the checkbox inside the same card", () => {
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      const fors = [...card.matchAll(/<label[^>]*\sfor="([^"]+)"/g)].map((m) => m[1]!);
      const ids = [...card.matchAll(/<input[^>]*\sid="([^"]+)"/g)].map((m) => m[1]!);
      expect(fors).toEqual(ids);
    }
    const [first, second] = cards.map((card) =>
      [...card.matchAll(/<input[^>]*\sid="([^"]+)"/g)].map((m) => m[1]!),
    );
    for (const id of first!) expect(second).not.toContain(id);
  });

  it("keeps each card's own ticks", () => {
    const counts = [
      ...markup.matchAll(/data-testid="lira-card-pick-count">([^<]*(?:<!-- -->[^<]*)*)</g),
    ].map((m) => m[1]!.replace(/<!-- -->/g, ""));
    expect(counts).toEqual(["2 of 2 ticked", "1 of 2 ticked"]);
    const checked = cards.map((card) => (card.match(/<input[^>]*checked=""/g) ?? []).length);
    expect(checked).toEqual([2, 1]);
  });
});
