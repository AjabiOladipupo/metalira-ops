"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { DOCUMENT_ACCEPT, DOCUMENT_TYPE_HINT, checkChosenFile } from "@/lib/contract-documents";
import { openPhoto, shrinkPhoto } from "@/lib/shrink-photo";
import { STAFF_DOCUMENTS_BUCKET } from "@/lib/staff-documents";
import { createBrowserSupabase } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

type Started =
  | { ok: true; fileId: string; path: string; token: string; fileExt: string; contentType: string }
  | { ok: false; message: string };
type Done = { ok: true } | { ok: false; message: string };

/** A phone photo above this is drawn smaller first. Small print on an ID stays readable at this size. */
const SHRINK_ABOVE = 1024 * 1024;
const LONGEST_SIDE = 2400;

/** The file to send: a big photo made smaller on the device, which also drops where it was taken. */
async function lighter(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.size <= SHRINK_ABOVE) return file;
  const bitmap = await openPhoto(file);
  if (!bitmap) return file;
  try {
    const small = await shrinkPhoto(
      bitmap,
      LONGEST_SIDE,
      3 * SHRINK_ABOVE,
      [0.85, 0.75, 0.6],
      true,
    );
    return small && small.blob.size < file.size
      ? new File([small.blob], "photo.jpg", { type: "image/jpeg" })
      : file;
  } finally {
    bitmap.close();
  }
}

export interface UploadType {
  id: string;
  name: string;
  needsExpiry: boolean;
  /** Said beside the type once it is chosen: who will be able to open it. */
  note?: string;
  /** Current papers of this type a new one could take the place of. */
  current?: readonly { id: string; label: string }[];
}

/**
 * Adds a document (slice 2.1), on a person's page and on one's own My documents. The file goes straight
 * to the private store at the place the server gave; the server then checks it and puts it on the record.
 */
export function DocumentUploadForm({
  types,
  workerId,
  start,
  add,
  today,
  own = false,
}: {
  types: readonly UploadType[];
  workerId: string;
  start: (input: unknown) => Promise<Started>;
  add: (input: unknown) => Promise<Done>;
  today: string;
  /** One's own upload: bigger fields, and it waits for a check. */
  own?: boolean;
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [typeId, setTypeId] = useState(types.length === 1 ? types[0]!.id : "");
  const [phase, setPhase] = useState<"idle" | "sending" | "checking">("idle");
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const type = types.find((t) => t.id === typeId);
  const size = own ? ("lg" as const) : ("md" as const);
  const fieldError = (name: string) => (error?.field === name ? error.message : undefined);

  async function send(data: FormData) {
    setError(null);
    setDone(null);
    if (!type) return setError({ message: "Choose the type.", field: "typeId" });
    const chosen = data.get("file");
    if (!(chosen instanceof File) || !chosen.name || chosen.size === 0) {
      return setError({ message: "Choose the file.", field: "file" });
    }
    const expiresOn = String(data.get("expiresOn") ?? "");
    if (type.needsExpiry && !expiresOn) {
      return setError({ message: `${type.name} needs an expiry date.`, field: "expiresOn" });
    }
    setPhase("sending");
    try {
      const file = await lighter(chosen);
      const ok = checkChosenFile(file);
      if (!ok.ok) return setError({ message: ok.message, field: "file" });
      const started = await start({ workerId, typeId, fileName: file.name, size: file.size });
      if (!started.ok) return setError({ message: started.message });
      const put = await createBrowserSupabase()
        .storage.from(STAFF_DOCUMENTS_BUCKET)
        .uploadToSignedUrl(started.path, started.token, file, { contentType: started.contentType });
      if (put.error) {
        return setError({
          message: "The upload didn't finish. Check your connection and try again.",
          field: "file",
        });
      }
      setPhase("checking");
      const added = await add({
        workerId,
        typeId,
        fileId: started.fileId,
        fileExt: started.fileExt,
        issuedOn: String(data.get("issuedOn") ?? ""),
        expiresOn,
        replaces: String(data.get("replaces") ?? ""),
      });
      if (!added.ok) return setError({ message: added.message });
      form.current?.reset();
      setDone(own ? `${type.name} sent. Your company checks it next.` : `${type.name} added.`);
      startTransition(() => router.refresh());
    } catch {
      setError({ message: "That didn't go through. Check your connection and try again." });
    } finally {
      setPhase("idle");
    }
  }

  return (
    <form
      ref={form}
      noValidate
      aria-label={own ? "Send a document" : "Add a document"}
      className="flex flex-col gap-4"
      data-testid="document-upload"
      onSubmit={(event) => {
        event.preventDefault();
        void send(new FormData(event.currentTarget));
      }}
    >
      <div
        className={cn(
          "grid items-start gap-4",
          own ? "grid-cols-1" : "grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]",
        )}
      >
        <SelectField
          label="Type"
          name="typeId"
          value={typeId}
          onChange={(e) => setTypeId(e.target.value)}
          placeholder="Choose the type"
          options={types.map((t) => ({ value: t.id, label: t.name }))}
          error={fieldError("typeId")}
          hint={type?.note}
        />
        <Field
          label="File"
          name="file"
          type="file"
          accept={DOCUMENT_ACCEPT}
          className={own ? "[&_input]:py-3" : "[&_input]:py-2.5"}
          inputSize={size}
          error={fieldError("file")}
          hint={own ? `Take a photo or choose a file. ${DOCUMENT_TYPE_HINT}` : DOCUMENT_TYPE_HINT}
        />
        <Field
          label="Issued on (optional)"
          name="issuedOn"
          type="date"
          max={today}
          inputSize={size}
        />
        <Field
          label={type?.needsExpiry ? "Expires on" : "Expires on (optional)"}
          name="expiresOn"
          type="date"
          inputSize={size}
          error={fieldError("expiresOn")}
          hint={type?.needsExpiry ? undefined : "Leave empty if it doesn't expire."}
        />
        {!own && type?.current && type.current.length > 0 ? (
          <SelectField
            key={type.id}
            label="Takes the place of"
            name="replaces"
            defaultValue={type.current[0]!.id}
            options={[
              ...type.current.map((c) => ({ value: c.id, label: c.label })),
              { value: "", label: "Nothing. Keep both" },
            ]}
          />
        ) : null}
      </div>
      {error && !error.field ? <FormAlert message={error.message} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          disabled={phase !== "idle"}
          className={own ? "h-[52px] w-full rounded-xl text-base" : undefined}
        >
          {phase === "sending"
            ? "Sending…"
            : phase === "checking"
              ? "Checking…"
              : own
                ? "Send"
                : "Add document"}
        </Button>
        <p role="status" className="m-0 text-sm font-medium" data-testid="document-saved">
          {done}
        </p>
      </div>
    </form>
  );
}
