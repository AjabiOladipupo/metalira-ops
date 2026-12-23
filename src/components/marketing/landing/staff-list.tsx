import { cn } from "@/lib/utils";

/**
 * The staff template as an open spreadsheet, running off the edge of the page beside the closing
 * line (slice LP.4). The column names are the template's own (src/server/people/import/columns.ts);
 * the people are made up. Decorative: the heading says it.
 */
const COLUMNS = [
  "employee_id",
  "first_name",
  "last_name",
  "job_title",
  "department",
  "start_date",
  "site",
  "basic_monthly",
] as const;
const ROWS = [
  ["PGS-0031", "Tunde", "Adeyemi", "Loader", "Operations", "2025-02-03", "Apapa Warehouse", "58000"],
  ["PGS-0058", "Amina", "Yusuf", "Merchandiser", "Field sales", "2025-06-16", "Ikeja Retail Park", "64000"],
  ["PGS-0072", "Ngozi", "Eze", "Weighbridge clerk", "Operations", "2024-11-04", "Tin Can Yard", "61000"],
  ["PGS-0090", "Halima", "Sani", "Receptionist", "Head office", "2023-08-21", "Yaba office", "70000"],
  ["PGS-0114", "Ibrahim", "Musa", "Security guard", "Security", "2024-03-01", "Apapa Warehouse", "60000"],
  ["PGS-0121", "Emeka", "Nwosu", "Security guard", "Security", "2024-05-13", "Apapa Warehouse", "60000"],
  ["PGS-0126", "Kunle", "Bamidele", "Cleaner", "Facilities", "2026-01-12", "Lekki Estate", "52000"],
  ["PGS-0133", "Grace", "Udo", "Store keeper", "Operations", "2026-04-07", "Yaba office", "66000"],
  ["PGS-0135", "Yusuf", "Lawal", "Gate officer", "Head office", "2026-04-07", "Yaba office", "60000"],
  ["PGS-0138", "Ada", "Okoro", "Receptionist", "Head office", "2026-05-11", "Yaba office", "68000"],
  ["PGS-0140", "Chinedu", "Okafor", "Cashier", "Field sales", "2026-07-01", "Ikeja Retail Park", "62000"],
  ["PGS-0141", "Aisha", "Bello", "Stock keeper", "Operations", "2026-09-14", "Tin Can Yard", "59000"],
  ["PGS-0142", "Sunday", "Akpan", "Gate officer", "Head office", "2026-10-26", "Yaba office", "60000"],
] as const;

export function StaffList() {
  return (
    <div aria-hidden="true" className="staff-list">
      <table className="border-collapse text-left text-[13px] whitespace-nowrap">
        <thead>
          <tr className="text-center text-[11px] text-fg-muted">
            <th className="w-10" />
            {COLUMNS.map((column, i) => (
              <th key={column} className="font-normal">
                {String.fromCharCode(65 + i)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr className="font-semibold">
            <td className="text-center text-[11px] font-normal text-fg-muted">1</td>
            {COLUMNS.map((column) => (
              <td key={column}>{column}</td>
            ))}
          </tr>
          {ROWS.map((row, i) => (
            <tr key={row[0]}>
              <td className="text-center text-[11px] text-fg-muted">{i + 2}</td>
              {row.map((value, c) => (
                <td
                  key={COLUMNS[c]}
                  className={cn(
                    "tabular-nums",
                    row[0] === "PGS-0114" && c === 1 && "outline-2 -outline-offset-1 outline-signal",
                  )}
                >
                  {value}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
