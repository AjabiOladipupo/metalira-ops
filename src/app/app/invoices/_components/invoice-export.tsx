"use client";

import { useState } from "react";

import { ExportSelectedButton } from "@/components/list-export";

/** "Export CSV" of the invoices shown (slice 6.2, the U.2 export route). */
export function InvoiceExportButton({ ids }: { ids: string[] }) {
  const [message, setMessage] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <ExportSelectedButton
        params={{ list: "invoices" }}
        ids={ids}
        noun={{ one: "invoice", many: "invoices" }}
        onDone={setMessage}
      />
      {message ? (
        <p role="status" className="m-0 text-sm">
          {message}
        </p>
      ) : null}
    </div>
  );
}
