"use client";

import { ImageIcon } from "lucide-react";
import { useActionState, useId, useRef } from "react";

import { uploadLogo } from "@/server/identity/company-actions";
import { keepForm } from "@/lib/keep-form";

/**
 * Logo upload, as on the Setup board: preview, the rules, and one button. Choosing a file
 * uploads it straight away. The server checks the bytes (PNG or plain SVG, under 1 MB) whatever
 * the browser says the file is.
 *
 * With `printPreview` (Settings > Company details, slice 6.3) it also shows how the logo prints on
 * invoices and payslips: PDFs print a PNG only, so an SVG logo is left out there and the card
 * says "Upload a PNG to show your logo on invoices".
 */
export function LogoForm({
  logoUrl,
  companyName,
  logoKind = null,
  printPreview,
}: {
  logoUrl: string | null;
  companyName: string;
  /** The stored logo's kind, from its path. */
  logoKind?: "png" | "svg" | null;
  /** The name as it prints on invoices (the legal name). */
  printPreview?: { name: string };
}) {
  const [state, action, pending] = useActionState(uploadLogo, null);
  const formRef = useRef<HTMLFormElement>(null);
  const inputId = useId();
  const noteId = `${inputId}-note`;
  const error = state && !state.ok ? (state.fieldErrors?.logo ?? state.formError) : undefined;
  const note = pending
    ? "Uploading…"
    : (error ?? (state?.ok ? state.message : "PNG or SVG, square works best, under 1 MB."));
  const svgOnly = logoKind === "svg";

  return (
    <form
      ref={formRef}
      action={action}
      onReset={keepForm(state)}
      className="flex flex-wrap items-center gap-5 rounded-xl border border-dashed border-fg-muted p-5"
    >
      {logoUrl ? (
        // A short-lived signed URL from private Storage: next/image would cache it past expiry.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={logoUrl}
          alt={`${companyName} logo`}
          className="size-[88px] rounded-xl border border-line bg-background object-contain"
        />
      ) : (
        <span
          aria-hidden
          className="flex size-[88px] items-center justify-center rounded-xl bg-surface text-fg-muted"
        >
          <ImageIcon strokeWidth={1.75} className="size-7" />
        </span>
      )}
      <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-1.5">
        <span className="text-[15px] font-semibold">Business logo</span>
        <span
          id={noteId}
          role={error ? "alert" : "status"}
          className={error ? "text-xs font-medium text-foreground" : "text-xs text-fg-muted"}
        >
          {note}
        </span>
      </div>
      <label
        htmlFor={inputId}
        aria-disabled={pending}
        className="inline-flex h-11 cursor-pointer items-center justify-center rounded-lg border border-line bg-background px-4 text-sm font-medium hover:bg-surface has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-signal aria-disabled:pointer-events-none aria-disabled:opacity-50"
      >
        {logoUrl ? "Replace logo" : "Upload logo"}
        <input
          id={inputId}
          type="file"
          name="logo"
          accept="image/png,image/svg+xml,.png,.svg"
          aria-describedby={noteId}
          className="sr-only"
          onChange={(event) => {
            if (event.currentTarget.files?.length) formRef.current?.requestSubmit();
          }}
        />
      </label>
      {printPreview ? (
        <div className="flex w-full flex-col gap-2" data-testid="logo-print-preview">
          <span className="text-[13px] font-medium">How it prints on invoices and payslips</span>
          <div className="flex min-w-0 items-center gap-3 rounded-lg border border-line bg-background p-3 text-foreground">
            {logoUrl && !svgOnly ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={logoUrl}
                alt=""
                className="size-11 shrink-0 object-contain"
                data-testid="logo-print-image"
              />
            ) : null}
            <span className="min-w-0 text-sm font-semibold break-words">{printPreview.name}</span>
          </div>
          {svgOnly ? (
            <span className="text-xs font-medium" role="note" data-testid="logo-png-needed">
              Upload a PNG to show your logo on invoices. Invoices and payslips print a PNG only, so
              for now they show your name alone.
            </span>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
