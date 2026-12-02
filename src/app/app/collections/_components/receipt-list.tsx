import { formatDateTime } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { receiptStatusText, type ReceiptView } from "@/server/business/collections/receipts-data";

import { DownloadReceiptButton, SendReceiptForm } from "./receipt-forms";

/**
 * A payment's or an invoice's receipts (slice 6.6): "Receipt RCT-0001 emailed", a cancelled one
 * with its reason, and, for the owner and Finance, Download PDF and Send again.
 */
export function ReceiptList({
  receipts,
  canAct,
  showAmount = false,
}: {
  receipts: readonly ReceiptView[];
  canAct: boolean;
  showAmount?: boolean;
}) {
  if (receipts.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="receipts">
      {receipts.map((r) => (
        <li
          key={r.id}
          className="flex min-w-0 flex-col gap-2 rounded-lg border border-line p-3"
          data-testid="receipt"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <span className="font-medium" data-testid="receipt-status">
              {receiptStatusText(r)}
            </span>
            {showAmount ? (
              <span className="tabular-nums">{formatNaira(r.amountKobo)}</span>
            ) : null}
          </div>
          <span className="text-xs text-fg-muted">
            Issued {formatDateTime(r.issuedAt)}
            {r.replacesNumber ? ` · replaces ${r.replacesNumber}` : ""}
            {r.cancelled && r.cancelReason ? ` · cancelled: ${r.cancelReason}` : ""}
          </span>
          {canAct ? (
            <div className="flex flex-wrap items-start gap-3">
              <DownloadReceiptButton receiptId={r.id} number={r.number} />
              {!r.cancelled && r.paysInvoices ? (
                <SendReceiptForm receiptId={r.id} number={r.number} />
              ) : null}
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
