import { KpiTile } from "@/components/kpi-tile";
import { cn } from "@/lib/utils";

/**
 * A dashboard's number cards (slice 13.4): up to four (five on Money in
 * when payments were entered by hand), the first one filled with ink because it is
 * the answer. On a phone the first and the last take the whole width and the two between them share
 * a row. Cards hold the exact figure, so a set that is a sum can be checked by eye.
 */
export type NumberCard = {
  id: string;
  label: string;
  value: string;
  /** Context in words, e.g. "Estimate" or "21% of what you billed". */
  note?: string;
};

export function NumberCards({ cards, label }: { cards: readonly NumberCard[]; label: string }) {
  const longest = Math.max(...cards.map((c) => c.value.length));
  return (
    <ul
      aria-label={label}
      data-testid="number-cards"
      className={cn(
        "m-0 grid min-w-0 list-none grid-cols-2 gap-3 p-0",
        cards.length === 5 ? "xl:grid-cols-5" : "xl:grid-cols-4",
      )}
    >
      {cards.map((c, i) => (
        <li
          key={c.id}
          data-testid={`card-${c.id}`}
          className={cn(
            "grid min-w-0",
            (i === 0 || (i === cards.length - 1 && cards.length % 2 === 0)) && "max-sm:col-span-2",
          )}
        >
          <KpiTile
            label={c.label}
            value={c.value}
            note={c.note}
            fit={longest}
            variant={i === 0 ? "ink" : "plain"}
          />
        </li>
      ))}
    </ul>
  );
}
