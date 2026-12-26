import Link from "next/link";

import { formatDate } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { BILL_STATUS_LABELS, possibleRepeats, sameSupplierName } from "@/lib/suppliers/bills";
import type { BillView } from "@/server/revenue/bills";

/** The repeats of one bill, matched by supplier or by a supplier with the same name. */
export function repeatsOf(bill: BillView, all: readonly BillView[]) {
  const names = new Map(all.map((b) => [b.supplierId, b.payeeName]));
  return possibleRepeats(
    bill,
    all,
    (a, b) => a === b || sameSupplierName(names.get(a) ?? "", names.get(b) ?? ""),
  );
}

export function BillList({ bills, all }: { bills: readonly BillView[]; all: readonly BillView[] }) {
  return (
    <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
      {bills.map((bill) => (
        <li key={bill.id}>
          <Link
            href={`/app/costs/bills/${bill.id}`}
            className="flex min-h-11 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2"
          >
            <span className="flex flex-col">
              <span className="text-sm font-medium">{bill.payeeName}</span>
              <span className="text-sm">
                Invoice {bill.invoiceNumber} · due {formatDate(bill.dueDate)} ·{" "}
                {BILL_STATUS_LABELS[bill.status]}
              </span>
              {bill.vatToRemitKobo > 0n ? (
                <span className="text-sm">
                  VAT to pay to the tax authority: {formatNaira(bill.vatToRemitKobo)}
                </span>
              ) : null}
              {repeatsOf(bill, all).length > 0 ? (
                <span className="text-sm font-semibold">May be entered twice</span>
              ) : null}
            </span>
            <span className="text-sm font-semibold tabular-nums">
              {formatNaira(bill.totalKobo)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
