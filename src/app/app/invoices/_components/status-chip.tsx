import { cn } from "@/lib/utils";
import type { InvoiceStatus } from "@/server/business/invoicing/invoices-data";

/** The status word and its dot (DESIGN_SYSTEM "Status"): never colour alone. */
export function StatusChip({ status }: { status: InvoiceStatus }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] whitespace-nowrap">
      <span
        aria-hidden="true"
        className={cn(
          "inline-block size-2 rounded-full border-[1.5px]",
          status === "Overdue"
            ? "border-signal bg-signal"
            : status === "Unpaid" || status === "Part paid"
              ? "border-foreground bg-foreground"
              : "border-foreground bg-transparent",
        )}
      />
      {status}
    </span>
  );
}
