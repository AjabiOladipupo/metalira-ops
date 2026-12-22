import { useId } from "react";

/**
 * The frame of a dashboard's chart (slice 13.4): a title, one line saying what is measured, the
 * chart, and "Show as a table" with the same figures in full. When nothing in it may be shown, it
 * says why in place of the chart.
 */
export function ChartCard({
  title,
  subtitle,
  notShown,
  table,
  children,
  testId,
}: {
  title: string;
  subtitle: string;
  /** Said instead of the chart and its table, e.g. "Not shown: your role doesn't see wages." */
  notShown?: string | null;
  table: {
    /** The name column, then one or more figures (two for a chart of pairs, slice 13.13). */
    head: readonly [string, string, ...string[]];
    rows: readonly { key: string; cells: readonly [string, string, ...string[]] }[];
  };
  children: React.ReactNode;
  testId: string;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      data-testid={testId}
      className="flex min-w-0 flex-col gap-4 rounded-lg border border-line p-4 sm:p-5"
    >
      <div className="flex flex-col gap-0.5">
        <h2 id={id} className="m-0 type-h3">
          {title}
        </h2>
        <p className="m-0 type-caption text-fg-muted">{subtitle}</p>
      </div>
      {notShown ? (
        <p className="m-0 text-fg-muted">{notShown}</p>
      ) : (
        <>
          {children}
          <details className="mt-auto">
            <summary className="w-fit cursor-pointer type-caption text-fg-muted">
              Show as a table
            </summary>
            <table className="mt-2 w-full border-collapse text-sm">
              <caption className="sr-only">{title}</caption>
              <thead>
                <tr>
                  <th scope="col" className="py-1.5 pr-3 text-left font-semibold">
                    {table.head[0]}
                  </th>
                  {table.head.slice(1).map((h) => (
                    <th key={h} scope="col" className="py-1.5 pl-3 text-right font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((r) => (
                  <tr key={r.key} className="border-t border-line">
                    <th
                      scope="row"
                      className="py-1.5 pr-3 text-left font-normal [overflow-wrap:anywhere]"
                    >
                      {r.cells[0]}
                    </th>
                    {r.cells.slice(1).map((cell, i) => (
                      <td key={table.head[i + 1]} className="py-1.5 pl-3 text-right tabular-nums">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </section>
  );
}
