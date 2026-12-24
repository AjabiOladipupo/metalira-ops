"use client";

import { useState } from "react";

/** "Open": the server checks, then gives a link that works for 60 seconds, for this login only. */
export function OpenDocumentButton({
  documentId,
  name,
  open,
}: {
  documentId: string;
  /** The type, for a screen reader: "Open ID copy". */
  name: string;
  open: (input: {
    documentId: string;
  }) => Promise<{ ok: true; url: string } | { ok: false; message: string }>;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col gap-1">
      <button
        type="button"
        disabled={busy}
        aria-label={`Open ${name}`}
        className="inline-flex min-h-11 cursor-pointer items-center self-start border-0 bg-transparent p-0 text-sm font-semibold text-signal underline-offset-2 hover:underline disabled:opacity-60"
        onClick={async () => {
          setBusy(true);
          setMessage(null);
          try {
            const result = await open({ documentId });
            if (result.ok) window.location.assign(result.url);
            else setMessage(result.message);
          } catch {
            setMessage("That didn't open. Check your connection and try again.");
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Opening…" : "Open"}
      </button>
      {message ? (
        <span role="alert" className="text-xs font-medium">
          {message}
        </span>
      ) : null}
    </span>
  );
}
