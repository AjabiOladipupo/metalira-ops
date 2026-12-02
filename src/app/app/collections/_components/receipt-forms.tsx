"use client";

import { useState, useTransition } from "react";

import { TwoStepForm } from "@/app/app/invoices/_components/invoice-forms";
import {
  downloadReceiptPdfAction,
  sendReceiptAction,
} from "@/server/business/collections/receipt-actions";

/**
 * A receipt's actions (slice 6.6): "Download PDF" (a 60-second link, audited) and "Send again"
 * (preview the recipients, then send). Owner or Finance; the server checks the role again.
 */

export function DownloadReceiptButton({
  receiptId,
  number,
}: {
  receiptId: string;
  number: string;
}) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col gap-1">
      <button
        type="button"
        className="inline-flex h-11 items-center justify-center rounded-lg border border-line px-4 text-sm font-medium text-foreground hover:bg-surface disabled:opacity-60"
        disabled={pending}
        aria-label={`Download ${number} as a PDF`}
        data-testid="receipt-pdf"
        onClick={() =>
          start(async () => {
            setMessage(null);
            const link = await downloadReceiptPdfAction({ receiptId });
            if (link.ok) window.location.assign(link.url);
            else setMessage(link.message);
          })
        }
      >
        {pending ? "Opening…" : "Download PDF"}
      </button>
      {message ? (
        <span role="alert" className="text-xs text-fg-muted">
          {message}
        </span>
      ) : null}
    </span>
  );
}

export function SendReceiptForm({ receiptId, number }: { receiptId: string; number: string }) {
  return (
    <TwoStepForm
      action={sendReceiptAction}
      hidden={{ receiptId }}
      label={`Send ${number} again`}
      previewLabel="Send again"
      confirmLabel="Send it"
      pendingLabel="Sending…"
    />
  );
}
