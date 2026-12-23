"use client";

import { keepForm } from "@/lib/keep-form";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { DOCUMENT_ACCEPT, DOCUMENT_TYPE_HINT, checkChosenFile } from "@/lib/contract-documents";
import { CERTIFICATES_BUCKET } from "@/lib/certificates/presets";
import { createBrowserSupabase } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

export interface CertificateTypeOption {
  id: string;
  name: string;
  needsNumber: boolean;
  needsFile: boolean;
}

type Started =
  | { ok: true; fileId: string; path: string; token: string; fileExt: string; contentType: string }
  | { ok: false; message: string };
type Added = { ok: true } | { ok: false; message: string };

/**
 * Add a certificate or upload a renewal (slice L2.16), on the person page and in the worker app
 * (/m/me/certificates). The file goes straight to the private bucket at the path the server gave;
 * the server then checks it from its bytes and adds the certificate, which replaces the current
 * one of the same type. The number is sent to the server only, which seals it.
 */
export function CertificateForm({
  types,
  start,
  add,
  workerId,
  today,
  large = false,
  submitLabel = "Add certificate",
  defaultTypeId,
  savedNote = "saved",
}: {
  types: readonly CertificateTypeOption[];
  start: (input: { workerId: string; fileName: string; size: number }) => Promise<Started>;
  add: (input: Record<string, unknown>) => Promise<Added>;
  /** The person's id on the manager screens; ignored by the worker app's actions. */
  workerId: string;
  today: string;
  /** The worker app's bigger fields. */
  large?: boolean;
  submitLabel?: string;
  defaultTypeId?: string;
  /** After the type's name once added: "saved", or the worker app's "sent for a check". */
  savedNote?: string;
}) {
  const router = useRouter();
  const [typeId, setTypeId] = useState(defaultTypeId ?? types[0]?.id ?? "");
  const [phase, setPhase] = useState<"idle" | "uploading" | "checking">("idle");
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const type = types.find((t) => t.id === typeId);
  const busy = phase !== "idle";
  const size = large ? ("lg" as const) : ("md" as const);

  async function submit(form: HTMLFormElement) {
    setError(null);
    setDone(null);
    if (!type) {
      setError({ message: "Choose the certificate.", field: "typeId" });
      return;
    }
    const data = new FormData(form);
    const file = data.get("file");
    const hasFile = file instanceof File && file.size > 0 && Boolean(file.name);
    if (type.needsFile && !hasFile) {
      setError({ message: `${type.name} needs a copy. Choose the file.`, field: "file" });
      return;
    }
    const number = String(data.get("number") ?? "").trim();
    if (type.needsNumber && !number) {
      setError({ message: `${type.name} needs its number.`, field: "number" });
      return;
    }
    let upload: { fileId: string; fileExt: string; fileName: string } | null = null;
    if (hasFile) {
      const chosen = checkChosenFile(file);
      if (!chosen.ok) {
        setError({ message: chosen.message, field: "file" });
        return;
      }
      setPhase("uploading");
      const started = await start({ workerId, fileName: file.name, size: file.size });
      if (!started.ok) {
        setPhase("idle");
        setError({ message: started.message, field: "file" });
        return;
      }
      const { error: uploadError } = await createBrowserSupabase()
        .storage.from(CERTIFICATES_BUCKET)
        .uploadToSignedUrl(started.path, started.token, file, {
          contentType: started.contentType,
        });
      if (uploadError) {
        setPhase("idle");
        setError({
          message: "The upload didn't finish. Check your connection and try again.",
          field: "file",
        });
        return;
      }
      upload = { fileId: started.fileId, fileExt: started.fileExt, fileName: file.name };
    }
    setPhase("checking");
    const added = await add({
      workerId,
      typeId,
      number,
      issuedOn: String(data.get("issuedOn") ?? ""),
      expiresOn: String(data.get("expiresOn") ?? ""),
      fileId: upload?.fileId ?? null,
      fileExt: upload?.fileExt ?? null,
      fileName: upload?.fileName ?? null,
    });
    setPhase("idle");
    if (!added.ok) {
      setError({ message: added.message });
      return;
    }
    form.reset();
    setDone(`${type.name} ${savedNote}`);
    startTransition(() => router.refresh());
  }

  if (types.length === 0) {
    return (
      <p className="m-0 text-sm text-fg-muted">
        No certificate types are set up yet. They are added in Settings, Certificates.
      </p>
    );
  }

  const fieldError = (name: string) => (error?.field === name ? error.message : undefined);

  return (
    <form
      noValidate
      aria-label={submitLabel}
      data-testid="certificate-form"
      className="flex flex-col gap-4"
      // Emptied by submit() once added; the certificate chosen above stays chosen.
      onReset={keepForm({ ok: true })}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      <div
        className={cn(
          "grid items-start gap-4",
          large ? "grid-cols-1" : "grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]",
        )}
      >
        <SelectField
          label="Certificate"
          name="typeId"
          value={typeId}
          onChange={(e) => setTypeId(e.target.value)}
          options={types.map((t) => ({ value: t.id, label: t.name }))}
          error={fieldError("typeId")}
        />
        <Field
          label={type?.needsNumber ? "Number" : "Number (optional)"}
          name="number"
          autoComplete="off"
          inputMode="text"
          maxLength={40}
          inputSize={size}
          error={fieldError("number")}
          hint="As printed. Only the last 4 characters are shown afterwards."
        />
        <Field
          label="Issued on (optional)"
          name="issuedOn"
          type="date"
          max={today}
          inputSize={size}
        />
        <Field
          label="Expires on"
          name="expiresOn"
          type="date"
          inputSize={size}
          hint="Leave empty if it doesn't expire."
        />
        <Field
          label={type?.needsFile ? "Copy of the certificate" : "Copy (optional)"}
          name="file"
          type="file"
          accept={DOCUMENT_ACCEPT}
          inputSize={size}
          error={fieldError("file")}
          hint={DOCUMENT_TYPE_HINT}
        />
      </div>
      {error && !error.field ? <FormAlert message={error.message} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          disabled={busy}
          className={large ? "h-[52px] w-full rounded-xl text-base" : undefined}
        >
          {phase === "uploading" ? "Uploading…" : phase === "checking" ? "Checking…" : submitLabel}
        </Button>
        {done ? (
          <p role="status" className="m-0 text-sm font-medium" data-testid="certificate-saved">
            {done}
          </p>
        ) : null}
      </div>
    </form>
  );
}

/** "View file": opens a 60-second link made on the server. */
export function CertificateFileButton({
  certificateId,
  open,
}: {
  certificateId: string;
  open: (input: {
    certificateId: string;
  }) => Promise<{ ok: true; url: string } | { ok: false; message: string }>;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col gap-1">
      <button
        type="button"
        disabled={busy}
        className="cursor-pointer self-start border-0 bg-transparent p-0 text-sm font-semibold text-signal underline-offset-2 hover:underline disabled:opacity-60"
        onClick={async () => {
          setBusy(true);
          setMessage(null);
          const result = await open({ certificateId });
          setBusy(false);
          if (!result.ok) setMessage(result.message);
          else window.location.assign(result.url);
        }}
      >
        {busy ? "Opening…" : "View file"}
      </button>
      {message ? (
        <span role="alert" className="text-xs font-medium">
          {message}
        </span>
      ) : null}
    </span>
  );
}
