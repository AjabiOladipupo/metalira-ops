"use client";

import { FileText, ImageIcon, Paperclip, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  chatFileLabel,
  checkChosenDocument,
  DOCUMENT_ACCEPT,
  nameExt,
  PHOTO_ACCEPT,
  PHOTO_BYTES,
  PHOTO_SIDE,
  PHOTOS_AT_ONCE,
  SMALL_PHOTO_BYTES,
  SMALL_PHOTO_SIDE,
} from "@/lib/chat-files";
import type { ChatFileSpace } from "@/lib/chat-types";
import type { OutgoingFile } from "@/lib/chat-view";
import { formatFileSize } from "@/lib/contract-documents";
import { openPhoto, shrinkPhoto } from "@/lib/shrink-photo";

/** A file chosen and not yet sent. */
export interface Chosen {
  key: string;
  file: OutgoingFile;
}

const PICTURE = new Set(["jpg", "jpeg", "png", "webp", "heic", "heif"]);
const CANT_OPEN = "This device can't open that picture. Send a screenshot of it instead.";

/** A photo as it is sent: smaller, with a small one beside it, and nothing else the camera wrote. */
async function photoOf(file: File): Promise<OutgoingFile | null> {
  const bitmap = await openPhoto(file);
  if (!bitmap) return null;
  try {
    const photo =
      (await shrinkPhoto(bitmap, PHOTO_SIDE, PHOTO_BYTES, [0.8, 0.65, 0.5, 0.35])) ??
      (await shrinkPhoto(bitmap, PHOTO_SIDE * 0.75, PHOTO_BYTES * 2));
    if (!photo) return null;
    const small = await shrinkPhoto(bitmap, SMALL_PHOTO_SIDE, SMALL_PHOTO_BYTES, [0.6, 0.4, 0.2]);
    return {
      kind: "photo",
      ext: photo.ext,
      name: null,
      blob: photo.blob,
      ...(small ? { small: small.blob } : {}),
      width: photo.width,
      height: photo.height,
      durationMs: null,
    };
  } finally {
    bitmap.close();
  }
}

/** Files as they were chosen, made ready to send one after the other, or why one can't be. */
export async function readyFiles(
  files: readonly File[],
): Promise<{ chosen: Chosen[]; problem: string | null }> {
  const chosen: Chosen[] = [];
  let problem: string | null = null;
  for (const file of files) {
    let ready: OutgoingFile | null = null;
    // A picture chosen as a document goes as a photo, so where it was taken stays on the device.
    if (file.type.startsWith("image/") || PICTURE.has(nameExt(file.name))) {
      if (/svg/i.test(file.type) || nameExt(file.name) === "svg") problem = CANT_OPEN;
      else ready = await photoOf(file).catch(() => null);
      if (!ready) problem = CANT_OPEN;
    } else {
      const checked = checkChosenDocument(file);
      if (!checked.ok) problem = checked.message;
      else {
        ready = {
          kind: "document",
          ext: checked.ext,
          name: checked.name,
          blob: file,
          width: null,
          height: null,
          durationMs: null,
        };
      }
    }
    if (ready) chosen.push({ key: crypto.randomUUID(), file: ready });
  }
  return { chosen, problem };
}

/**
 * The paper clip and what it opens. Each item is one button in the row, so another kind (14.4b) is one
 * more. A manager sees how full the company's files are once they are getting full.
 */
export function AttachButton({
  open,
  onOpen,
  disabled,
}: {
  open: boolean;
  onOpen: (open: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      className="size-11"
      aria-expanded={open}
      aria-label={open ? "Close adding a file" : "Add a photo or a file"}
      onClick={() => onOpen(!open)}
      disabled={disabled}
      data-testid="chat-attach"
    >
      {open ? (
        <X strokeWidth={1.75} className="size-5" aria-hidden />
      ) : (
        <Paperclip strokeWidth={1.75} className="size-5" aria-hidden />
      )}
    </Button>
  );
}

const ITEM =
  "flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-2 rounded-lg border border-line px-3 text-sm font-medium has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-signal";

export function AttachMenu({
  onFiles,
  loadSpace,
}: {
  onFiles: (files: File[]) => void;
  /** Managers only. */
  loadSpace?: () => Promise<ChatFileSpace | null>;
}) {
  const [space, setSpace] = useState<ChatFileSpace | null>(null);
  const ask = useRef(loadSpace);
  useEffect(() => {
    let left = false;
    void ask.current?.().then((s) => {
      if (!left) setSpace(s);
    });
    return () => {
      left = true;
    };
  }, []);
  const item = (
    label: string,
    icon: React.ReactNode,
    accept: string,
    multiple: boolean,
    testId: string,
  ) => (
    <label className={ITEM}>
      {icon}
      {label}
      <input
        type="file"
        accept={accept}
        multiple={multiple}
        className="sr-only"
        data-testid={testId}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // The same file can be chosen again.
          event.target.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
    </label>
  );
  const nearlyFull = space && space.keptBytes >= space.mostBytes * 0.8;
  return (
    <div className="flex flex-col gap-2" data-testid="chat-attach-menu">
      <div className="flex gap-2">
        {item(
          "Photo",
          <ImageIcon strokeWidth={1.75} className="size-5" aria-hidden />,
          PHOTO_ACCEPT,
          true,
          "chat-photo-input",
        )}
        {item(
          "Document",
          <FileText strokeWidth={1.75} className="size-5" aria-hidden />,
          DOCUMENT_ACCEPT,
          false,
          "chat-document-input",
        )}
      </div>
      <p className="m-0 type-caption text-fg-muted">
        Up to 10 MB each. Photos are made smaller and lose where they were taken.
        {nearlyFull
          ? ` Your company keeps ${formatFileSize(space.keptBytes)} of ${formatFileSize(space.mostBytes)} of chat files.`
          : ""}
      </p>
    </div>
  );
}

/** What was chosen, above the box: a look at it before it goes. */
export function ChosenFiles({
  chosen,
  onRemove,
}: {
  chosen: readonly Chosen[];
  onRemove: (key: string) => void;
}) {
  return (
    <ul
      className="m-0 flex list-none gap-2 overflow-x-auto p-0 pb-1"
      aria-label="To send"
      data-testid="chat-chosen"
    >
      {chosen.map(({ key, file }) => (
        <li
          key={key}
          className="flex min-h-14 max-w-[15rem] shrink-0 items-center gap-2 rounded-lg border border-line py-1 pr-0 pl-1"
        >
          {file.kind === "photo" ? (
            <Thumb blob={file.small ?? file.blob} />
          ) : (
            <FileText strokeWidth={1.75} className="ml-2 size-5 shrink-0" aria-hidden />
          )}
          <span className="flex min-w-0 flex-col text-sm">
            <span className="truncate font-medium">
              <bdi>{file.name ?? chatFileLabel(file)}</bdi>
            </span>
            <span className="text-xs text-fg-muted">{formatFileSize(file.blob.size)}</span>
          </span>
          <button
            type="button"
            onClick={() => onRemove(key)}
            aria-label={`Take out this ${file.kind}`}
            className="flex size-11 shrink-0 items-center justify-center"
          >
            <X strokeWidth={1.75} className="size-4" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}

function Thumb({ blob }: { blob: Blob }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const made = URL.createObjectURL(blob);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the browser's own, let go with the row
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [blob]);
  // eslint-disable-next-line @next/next/no-img-element -- a picture on this device
  return url ? (
    <img src={url} alt="" className="size-12 shrink-0 rounded-md object-cover" />
  ) : (
    <span className="size-12 shrink-0 rounded-md bg-surface" />
  );
}

export const TOO_MANY = `Choose up to ${PHOTOS_AT_ONCE} photos at a time.`;
