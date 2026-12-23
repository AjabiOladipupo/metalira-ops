"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import {
  useActionState,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { CropFrame, PicturePicker, makeSquare, openPicture } from "@/components/photo-crop";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PROFILE_PHOTO_NOTICE } from "@/lib/profile-photo-notice";
import type { PhotoActionState } from "@/lib/profile-photo-state";
import { REMOVAL_REASON_MAX, startCrop, type Crop } from "@/lib/profile-photos";
import { cn } from "@/lib/utils";
import { keepForm } from "@/lib/keep-form";

/** A round profile picture. The name is beside it, so it is decorative. */
export function PhotoFace({
  src,
  size,
  className,
}: {
  src: string;
  size: number;
  className?: string;
}) {
  return (
    <Image
      src={src}
      alt=""
      width={size}
      height={size}
      unoptimized
      data-photo=""
      className={cn("shrink-0 rounded-full object-cover", className)}
      style={{ width: size, height: size }}
    />
  );
}

export interface PhotoActions {
  readNotice: () => Promise<PhotoActionState>;
  save: (form: FormData) => Promise<PhotoActionState>;
  remove: () => Promise<PhotoActionState>;
}

const BUTTON = "h-11 rounded-lg px-5";

/**
 * One's own profile picture (docs/PROFILE_PICTURES.md): read the notice once, choose or take a
 * picture, place it in the square, save. The square is made in the browser, so the picture as
 * taken never leaves the phone. The same component serves Your account and the worker app's Me.
 */
export function ProfilePhotoEditor({
  url,
  fallback,
  noticeRead,
  removed,
  actions,
}: {
  url: string | null;
  /** What shows with no picture: initials or the drawn face. */
  fallback: React.ReactNode;
  noticeRead: boolean;
  /** Why the company took the last one down, and when. */
  removed: { on: string; reason: string } | null;
  actions: PhotoActions;
}) {
  const router = useRouter();
  const [step, setStep] = useState<"rest" | "notice" | "choose">("rest");
  const [read, setRead] = useState(noticeRead);
  const [image, setImage] = useState<ImageBitmap | null>(null);
  const [crop, setCrop] = useState<Crop | null>(null);
  const [result, setResult] = useState<PhotoActionState | null>(null);
  const [pending, startTransition] = useTransition();
  const noticeTitle = useRef<HTMLParagraphElement>(null);
  const titleId = useId();
  // The buttons work once this has run in the browser (the e2e specs wait for it).
  const ready = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  useEffect(() => () => image?.close(), [image]);
  useEffect(() => {
    if (step === "notice") noticeTitle.current?.focus();
  }, [step]);

  const stop = useCallback(() => {
    setImage(null);
    setCrop(null);
    setStep("rest");
  }, []);

  function run(action: () => Promise<PhotoActionState>, then: () => void) {
    setResult(null);
    startTransition(async () => {
      let answer: PhotoActionState;
      try {
        answer = await action();
      } catch {
        answer = { ok: false, message: "That didn't go through. Check your connection." };
      }
      startTransition(() => {
        setResult(answer.message ? answer : null);
        if (answer.ok) {
          then();
          router.refresh();
        }
      });
    });
  }

  async function choose(file: File | undefined) {
    setResult(null);
    if (!file) return;
    const opened = await openPicture(file);
    if (!opened.ok) return setResult(opened);
    setCrop(startCrop(opened.image));
    setImage(opened.image);
  }

  function save() {
    if (!image || !crop) return;
    run(async () => {
      const square = await makeSquare(image, crop);
      if (!square) return { ok: false, message: "That picture can't be used. Choose another." };
      const form = new FormData();
      form.set("photo", square, "photo");
      return actions.save(form);
    }, stop);
  }

  const picker = (label: string, camera: boolean) => (
    <PicturePicker label={label} camera={camera ? "user" : null} onPick={choose} />
  );

  return (
    <div className="flex flex-col gap-4" data-testid="profile-photo" data-ready={ready}>
      {image && crop ? (
        <div className="flex flex-col gap-4">
          <CropFrame image={image} crop={crop} onChange={setCrop} disabled={pending} />
          <div className="flex flex-wrap gap-3">
            <Button type="button" className={BUTTON} disabled={pending} onClick={save}>
              {pending ? "Saving…" : "Save picture"}
            </Button>
            <Button
              type="button"
              variant="outline"
              className={BUTTON}
              disabled={pending}
              onClick={() => {
                setResult(null);
                stop();
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-4">
          {url ? <PhotoFace src={url} size={80} className="border border-line" /> : fallback}
          {step === "choose" ? (
            <div className="flex flex-wrap gap-3">
              {picker("Choose a picture", false)}
              {picker("Take a photo", true)}
              <Button
                type="button"
                variant="outline"
                className={BUTTON}
                onClick={() => {
                  setResult(null);
                  stop();
                }}
              >
                Cancel
              </Button>
            </div>
          ) : step === "rest" ? (
            <div className="flex flex-wrap gap-3">
              <Button
                type="button"
                className={BUTTON}
                disabled={pending}
                onClick={() => {
                  setResult(null);
                  setStep(read ? "choose" : "notice");
                }}
              >
                {url ? "Change picture" : "Add a picture"}
              </Button>
              {url ? (
                <Button
                  type="button"
                  variant="outline"
                  className={BUTTON}
                  disabled={pending}
                  onClick={() => run(actions.remove, () => undefined)}
                >
                  {pending ? "Removing…" : "Remove picture"}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
      {step === "notice" ? (
        <section
          aria-labelledby={titleId}
          data-testid="photo-notice"
          className="flex max-w-2xl flex-col gap-3 rounded-xl border border-line px-4 py-4"
        >
          <p
            id={titleId}
            ref={noticeTitle}
            tabIndex={-1}
            className="m-0 text-[15px] font-semibold outline-none"
          >
            {PROFILE_PHOTO_NOTICE.title}
          </p>
          <ul className="m-0 flex list-disc flex-col gap-2 pl-5 text-sm">
            {PROFILE_PHOTO_NOTICE.points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-3">
            <Button
              type="button"
              className={BUTTON}
              disabled={pending}
              onClick={() =>
                run(actions.readNotice, () => {
                  setRead(true);
                  setStep("choose");
                })
              }
            >
              {pending ? "Saving…" : PROFILE_PHOTO_NOTICE.confirm}
            </Button>
            <Button
              type="button"
              variant="outline"
              className={BUTTON}
              disabled={pending}
              onClick={stop}
            >
              Not now
            </Button>
          </div>
        </section>
      ) : null}
      {removed && !url && step === "rest" && !result ? (
        <p className="m-0 max-w-2xl text-sm" data-testid="photo-removed-note">
          {`Your company removed your picture on ${removed.on}: ${removed.reason}`}
        </p>
      ) : null}
      {result && !result.ok ? <FormAlert message={result.message} /> : null}
      {result?.ok ? (
        <p role="status" className="m-0 text-sm">
          {result.message}
        </p>
      ) : null}
    </div>
  );
}

/** "Remove picture" on somebody else's: a reason, which they see. */
export function RemovePhotoForm({
  field,
  id,
  name,
  action,
}: {
  field: "workerId" | "membershipId";
  id: string;
  name: string;
  action: (prev: PhotoActionState | null, form: FormData) => Promise<PhotoActionState>;
}) {
  const [state, submit] = useActionState(action, null);
  const inputId = useId();
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm text-fg-muted">
        {state.message}
      </p>
    );
  }
  return (
    <details data-testid="remove-photo" className="text-sm">
      <summary className="flex min-h-11 w-fit cursor-pointer items-center font-medium underline underline-offset-4">
        Remove picture
      </summary>
      <form
        action={submit}
        onReset={keepForm(state)}
        aria-label={`Remove ${name}'s picture`}
        className="flex max-w-md flex-col gap-2 pt-1"
      >
        <input type="hidden" name={field} value={id} />
        <label htmlFor={inputId} className="text-[13px] font-medium">
          Why? They will see this.
        </label>
        <Input
          id={inputId}
          name="reason"
          required
          maxLength={REMOVAL_REASON_MAX}
          className="h-11 rounded-lg text-[15px]"
        />
        <FormAlert message={state?.message} />
        <SubmitButton pendingLabel="Removing…" className="w-auto self-start px-5">
          Remove picture
        </SubmitButton>
      </form>
    </details>
  );
}
