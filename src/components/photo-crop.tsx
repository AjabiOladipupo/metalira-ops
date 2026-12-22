"use client";

import { useEffect, useId, useRef } from "react";

import { Button } from "@/components/ui/button";
import {
  MAX_PHOTO_BYTES,
  MAX_ZOOM,
  PHOTO_SIDE,
  SOURCE_MAX_BYTES,
  SOURCE_MIN_SIDE,
  clampCrop,
  cropRect,
  dragCrop,
  type Crop,
} from "@/lib/profile-photos";
import { cn } from "@/lib/utils";

/**
 * Choosing a picture and placing it in a square, for one's own profile picture and for the picture
 * HR takes for an ID card. The square is made in the browser, so the picture as taken never leaves
 * the device.
 */

export type OpenedPicture = { ok: true; image: ImageBitmap } | { ok: false; message: string };

/** Opens a chosen file, or says why it can't be used. */
export async function openPicture(file: File): Promise<OpenedPicture> {
  if (file.size > SOURCE_MAX_BYTES) return { ok: false, message: "Choose a picture under 25 MB." };
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(file);
  } catch {
    return {
      ok: false,
      message: "That file isn't a picture we can use. Choose a JPEG, PNG or WebP.",
    };
  }
  if (Math.min(image.width, image.height) < SOURCE_MIN_SIDE) {
    image.close();
    return {
      ok: false,
      message: `Choose a larger picture, at least ${SOURCE_MIN_SIDE} pixels each way.`,
    };
  }
  return { ok: true, image };
}

/** A button that opens the files, or with `camera` the phone's front or back camera. */
export function PicturePicker({
  label,
  camera,
  onPick,
}: {
  label: string;
  camera: "user" | "environment" | null;
  onPick: (file: File | undefined) => void | Promise<void>;
}) {
  return (
    <Button
      asChild
      variant={camera ? "outline" : "default"}
      className={cn(
        "h-11 cursor-pointer rounded-lg px-5",
        camera && "hidden pointer-coarse:inline-flex",
      )}
    >
      <label className="has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-signal">
        {label}
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture={camera ?? undefined}
          className="sr-only"
          onChange={(e) => {
            void onPick(e.target.files?.[0]);
            // The same file can be chosen again.
            e.target.value = "";
          }}
        />
      </label>
    </Button>
  );
}

function draw(canvas: HTMLCanvasElement, image: ImageBitmap, crop: Crop): boolean {
  const context = canvas.getContext("2d");
  if (!context) return false;
  const { x, y, side } = cropRect(image, crop);
  // A see-through picture gets a white background, not black (JPEG has no transparency).
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = "high";
  context.drawImage(image, x, y, side, side, 0, 0, canvas.width, canvas.height);
  return true;
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

/** The chosen square, small: WebP, or JPEG where the browser can't make WebP. */
export async function makeSquare(image: ImageBitmap, crop: Crop): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  canvas.width = PHOTO_SIDE;
  canvas.height = PHOTO_SIDE;
  if (!draw(canvas, image, crop)) return null;
  for (const quality of [0.85, 0.7, 0.5]) {
    let blob = await toBlob(canvas, "image/webp", quality);
    if (blob?.type !== "image/webp") blob = await toBlob(canvas, "image/jpeg", quality);
    if (blob && blob.size <= MAX_PHOTO_BYTES) return blob;
  }
  return null;
}

/** Drag, arrow keys or the slider to choose the square; the circle is what people see. */
export function CropFrame({
  image,
  crop,
  onChange,
  disabled,
}: {
  image: ImageBitmap;
  crop: Crop;
  onChange: (next: Crop) => void;
  disabled: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const zoomId = useId();
  useEffect(() => {
    if (canvas.current) draw(canvas.current, image, crop);
  }, [image, crop]);
  useEffect(() => frame.current?.focus(), []);
  const move = (dx: number, dy: number) =>
    onChange(dragCrop(image, crop, dx, dy, frame.current?.clientWidth || PHOTO_SIDE));
  const KEYS: Record<string, [number, number]> = {
    ArrowLeft: [12, 0],
    ArrowRight: [-12, 0],
    ArrowUp: [0, 12],
    ArrowDown: [0, -12],
  };
  return (
    <div className="flex w-64 max-w-full flex-col gap-3">
      <div
        ref={frame}
        role="group"
        tabIndex={0}
        aria-label="Your picture. Drag it, or use the arrow keys, to choose what shows in the circle."
        data-testid="photo-crop"
        className="relative aspect-square w-full cursor-move touch-none overflow-hidden rounded-xl border border-line bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
        onPointerDown={(e) => {
          if (disabled) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          last.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          if (!last.current) return;
          const from = last.current;
          last.current = { x: e.clientX, y: e.clientY };
          move(e.clientX - from.x, e.clientY - from.y);
        }}
        onPointerUp={() => (last.current = null)}
        onPointerCancel={() => (last.current = null)}
        onKeyDown={(e) => {
          const by = KEYS[e.key];
          if (!by || disabled) return;
          e.preventDefault();
          move(...by);
        }}
      >
        <canvas
          ref={canvas}
          width={PHOTO_SIDE * 2}
          height={PHOTO_SIDE * 2}
          aria-hidden
          className="size-full"
        />
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_999px_rgb(0_0_0/0.45)] ring-2 ring-white"
        />
      </div>
      <label htmlFor={zoomId} className="flex min-h-11 items-center gap-3 text-[13px] font-medium">
        Zoom
        <input
          id={zoomId}
          type="range"
          min={1}
          max={MAX_ZOOM}
          step={0.05}
          value={crop.zoom}
          disabled={disabled}
          onChange={(e) => onChange(clampCrop(image, { ...crop, zoom: Number(e.target.value) }))}
          className="h-11 min-w-0 flex-1 accent-foreground"
        />
      </label>
    </div>
  );
}
