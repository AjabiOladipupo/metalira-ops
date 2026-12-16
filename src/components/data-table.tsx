import { cn } from "@/lib/utils";

/**
 * Plain, server-renderable table.
 * - `align: "right"` (or `kind: "money" | "number"`) right-aligns with tabular figures.
 * - Selected rows are marked with the signal colour.
 * - Scrolls inside its own frame: sideways on narrow screens, and down once it is taller than the
 *   viewport, so the header row stays frozen while scrolling a long list. (A sticky header cannot
 *   follow the page scroll from inside a sideways-scrolling box, so the frame is the scroller.)
 *   The frame is at most the viewport height less 6rem for the page's own controls and less the
 *   app's sticky top bar (`--app-bar-h`, lg and up, slice LP.2); `maxHeight` overrides it.
 * - Slice LP.2: a solid frame with a soft shadow and a row highlight under the pointer; it never
 *   tilts or blurs, so figures stay sharp (src/app/effects.css).
 * - Row select (slice U.1): pass `header` a `<SelectAllCheckbox />` and a cell with a
 *   `<RowCheckbox />` (src/components/row-selection.tsx); a row whose box is ticked takes the
 *   signal edge, like `selectedIds`.
 */
export type Column<Row> = {
  key: string;
  /** Usually text; a node for a header control such as the select-all box. */
  header: React.ReactNode;
  kind?: "text" | "money" | "number";
  align?: "left" | "right";
  cell: (row: Row) => React.ReactNode;
  className?: string;
};

type DataTableProps<Row> = {
  columns: Column<Row>[];
  rows: Row[];
  getRowId: (row: Row) => string;
  selectedIds?: readonly string[];
  caption?: string;
  /** e.g. "24rem". Overrides the default frame height. */
  maxHeight?: string;
  empty?: React.ReactNode;
  className?: string;
};

function isRight<Row>(col: Column<Row>) {
  return col.align === "right" || col.kind === "money" || col.kind === "number";
}

export function DataTable<Row>({
  columns,
  rows,
  getRowId,
  selectedIds = [],
  caption,
  maxHeight,
  empty,
  className,
}: DataTableProps<Row>) {
  return (
    // The frame scrolls, so it is a named, focusable region: keyboard users can reach it and
    // scroll it with the arrow keys. The height goes through a CSS variable rather than an inline
    // max-height so the print styles can still lift it.
    <div
      data-slot="data-table"
      role="region"
      aria-label={caption ? `${caption} table` : "Table"}
      tabIndex={0}
      className={cn(
        "max-h-[var(--table-max-h,max(20rem,calc(100dvh-6rem-var(--app-bar-h,0px))))] overflow-auto rounded-lg border border-line focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal print:max-h-none print:overflow-visible",
        className,
      )}
      style={maxHeight ? ({ "--table-max-h": maxHeight } as React.CSSProperties) : undefined}
    >
      <table className="w-full border-collapse text-sm text-foreground">
        {caption ? <caption className="sr-only">{caption}</caption> : null}
        {/* The rule under the header is an inset line, not a border: collapsed borders stay
            behind when the header row sticks. */}
        <thead className="sticky top-0 z-10 bg-background shadow-[inset_0_-1px_0_var(--line)]">
          <tr>
            {columns.map((col) => (
              <th
                key={col.key}
                scope="col"
                className={cn(
                  "px-3 py-2.5 font-semibold whitespace-nowrap",
                  isRight(col) ? "text-right tabular-nums" : "text-left",
                  col.className,
                )}
              >
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && empty ? (
            <tr>
              <td colSpan={columns.length} className="p-0">
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((row) => {
              const id = getRowId(row);
              const selected = selectedIds.includes(id);
              return (
                <tr
                  key={id}
                  aria-selected={selectedIds.length > 0 ? selected : undefined}
                  className={cn(
                    "border-b border-line last:border-b-0",
                    "has-[input[data-row-select]:checked]:bg-surface has-[input[data-row-select]:checked]:shadow-[inset_3px_0_0_var(--signal)]",
                    selected && "bg-surface shadow-[inset_3px_0_0_var(--signal)]",
                  )}
                >
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className={cn(
                        "px-3 py-3 whitespace-nowrap",
                        isRight(col) && "text-right tabular-nums",
                        col.className,
                      )}
                    >
                      {col.cell(row)}
                    </td>
                  ))}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
