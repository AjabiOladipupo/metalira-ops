import { DataTable, type Column } from "@/components/data-table";

/**
 * A dashboard's full table (slice 13.10, first in 13.4): a table on a desktop, and on a phone a
 * list of the same rows, so nothing scrolls sideways. `item` says how a row reads in the list: its
 * name, its main figure at the right, and the other figures in words under them.
 */
export type DetailItem = {
  title: React.ReactNode;
  value: React.ReactNode;
  detail?: React.ReactNode;
};

export function DetailTable<Row>({
  caption,
  columns,
  rows,
  getRowId,
  item,
  listTestId,
}: {
  caption: string;
  columns: Column<Row>[];
  /** The rows of both, a total last. */
  rows: Row[];
  getRowId: (row: Row) => string;
  item: (row: Row) => DetailItem;
  listTestId?: string;
}) {
  return (
    <>
      <DataTable
        className="max-sm:hidden"
        caption={caption}
        columns={columns}
        rows={rows}
        getRowId={getRowId}
      />
      <ul
        aria-label={caption}
        data-testid={listTestId}
        className="m-0 flex list-none flex-col rounded-lg border border-line p-0 sm:hidden"
      >
        {rows.map((row) => {
          const { title, value, detail } = item(row);
          return (
            <li
              key={getRowId(row)}
              className="flex flex-col gap-1 border-b border-line px-4 py-3 last:border-b-0"
            >
              <span className="flex items-start justify-between gap-3">
                <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{title}</span>
                <span className="shrink-0">{value}</span>
              </span>
              {detail ? <span className="type-caption text-fg-muted">{detail}</span> : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}
