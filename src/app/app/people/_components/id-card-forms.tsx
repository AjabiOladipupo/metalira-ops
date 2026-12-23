"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useState, useTransition } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { CropFrame, PicturePicker, makeSquare, openPicture } from "@/components/photo-crop";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { IdCardActionState } from "@/lib/id-card-state";
import { KEEP_OLD_CARD_DAYS } from "@/lib/id-cards";
import { keepForm } from "@/lib/keep-form";
import { startCrop, type Crop } from "@/lib/profile-photos";
import {
  giveIdCardNoticeAction,
  makeIdCardAction,
  replaceIdCardAction,
  stopIdCardAction,
} from "@/server/people/id-card-actions";

const SUMMARY =
  "flex min-h-11 w-fit cursor-pointer items-center text-sm font-medium underline underline-offset-4";
const TICK = "flex min-h-11 items-start gap-3 py-2 text-sm";
const BOX = "mt-0.5 size-5 shrink-0 accent-foreground";

/** HR says they gave the notice, on paper or on a screen. */
export function GiveNoticeForm({
  workerId,
  name,
  again,
}: {
  workerId: string;
  name: string;
  again: boolean;
}) {
  const [state, submit] = useActionState(giveIdCardNoticeAction, null);
  return (
    <form
      action={submit}
      onReset={keepForm(state)}
      className="flex max-w-xl flex-col gap-2"
      data-testid="give-id-card-notice"
    >
      <input type="hidden" name="workerId" value={workerId} />
      <p className="m-0 text-sm">
        {again
          ? `${name} had a picture removed. Give them the notice again before you add one for the card.`
          : `${name} hasn't read the notice about ID cards. They can read it in the app. If they don't use the app, show it to them or print it.`}
      </p>
      <Link href="/app/people/id-cards/notice" className="w-fit py-2 text-sm">
        Open the notice to show or print
      </Link>
      <label className={TICK}>
        <input type="checkbox" name="given" required className={BOX} />
        <span>
          I gave {name} this notice, and told them how the picture will be used. This is recorded
          with my name and today&apos;s date.
        </span>
      </label>
      <FormAlert message={state?.ok === false ? state.message : undefined} />
      <SubmitButton pendingLabel="Saving…" className="w-auto self-start px-5">
        Record that I gave it
      </SubmitButton>
    </form>
  );
}

export interface CardToReplace {
  id: string;
  /** HR took its picture for the card only, so it can be used again. */
  picture: string | null;
}

/**
 * Looks at the picture, ticks that it is them, and makes the card. With no profile picture, HR
 * takes one for the card only.
 */
export function MakeCardForm({
  workerId,
  name,
  photo,
  replace,
}: {
  workerId: string;
  name: string;
  /** Their own profile picture. */
  photo: { id: string; url: string } | null;
  replace?: CardToReplace;
}) {
  const router = useRouter();
  const [image, setImage] = useState<ImageBitmap | null>(null);
  const [crop, setCrop] = useState<Crop | null>(null);
  const [another, setAnother] = useState(false);
  const [kind, setKind] = useState<"renewed" | "replaced">("renewed");
  const [answer, setAnswer] = useState<IdCardActionState | null>(null);
  const [pending, start] = useTransition();
  const reasonId = useId();
  useEffect(() => () => image?.close(), [image]);

  async function pick(file: File | undefined) {
    setAnswer(null);
    if (!file) return;
    const opened = await openPicture(file);
    if (!opened.ok) return setAnswer(opened);
    setCrop(startCrop(opened.image));
    setImage(opened.image);
  }

  const same = !photo && !another ? (replace?.picture ?? null) : null;
  const shown = photo?.url ?? same;
  const ready = Boolean(shown || (image && crop));

  function send(form: FormData) {
    setAnswer(null);
    start(async () => {
      if (!photo && image && crop) {
        const square = await makeSquare(image, crop);
        if (!square) {
          setAnswer({ ok: false, message: "That picture can't be used. Choose another." });
          return;
        }
        form.set("photo", square, "photo");
      }
      const state = await (replace ? replaceIdCardAction : makeIdCardAction)(null, form).catch(
        () => ({ ok: false, message: "That didn't go through. Check your connection." }),
      );
      setAnswer(state);
      if (state.ok) router.refresh();
    });
  }

  return (
    <form
      className="flex max-w-xl flex-col gap-3"
      data-testid={replace ? "replace-id-card" : "make-id-card"}
      onSubmit={(event) => {
        // Not a form action: React would clear the ticks when the server refuses.
        event.preventDefault();
        send(new FormData(event.currentTarget));
      }}
    >
      <input type="hidden" name="workerId" value={workerId} />
      {photo ? <input type="hidden" name="photoId" value={photo.id} /> : null}
      {replace ? <input type="hidden" name="cardId" value={replace.id} /> : null}
      {shown ? (
        <div className="flex flex-wrap items-end gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link */}
          <img
            src={shown}
            alt={`${name}'s picture`}
            width={144}
            height={144}
            className="size-36 rounded-2xl border border-line object-cover"
          />
          {same ? (
            <Button
              type="button"
              variant="outline"
              className="h-11 rounded-lg px-5"
              onClick={() => setAnother(true)}
            >
              Take a new picture
            </Button>
          ) : null}
        </div>
      ) : (
        <>
          <p className="m-0 text-sm">
            {name} has no profile picture. Take one for the card only. It never becomes their
            profile picture.
          </p>
          {image && crop ? (
            <CropFrame image={image} crop={crop} onChange={setCrop} disabled={pending} />
          ) : null}
          <div className="flex flex-wrap gap-3">
            <PicturePicker
              label={image ? "Choose another" : "Choose a picture"}
              camera={null}
              onPick={pick}
            />
            <PicturePicker label="Take a photo" camera="environment" onPick={pick} />
          </div>
        </>
      )}
      {replace ? (
        <>
          <fieldset className="m-0 flex flex-col gap-1 border-0 p-0 text-sm">
            <legend className="mb-1 p-0 text-[13px] font-medium">Why a new card?</legend>
            {(
              [
                ["renewed", "Renew it for another year"],
                ["replaced", "It's worn, or the details changed"],
              ] as const
            ).map(([value, text]) => (
              <label key={value} className="flex min-h-11 items-center gap-3">
                <input
                  data-kept
                  type="radio"
                  name="kind"
                  value={value}
                  checked={kind === value}
                  onChange={() => setKind(value)}
                  className="size-5 accent-foreground"
                />
                {text}
              </label>
            ))}
          </fieldset>
          {kind === "replaced" ? (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={reasonId} className="text-[13px] font-medium">
                Say what happened
              </label>
              <Input
                id={reasonId}
                name="reason"
                required
                minLength={3}
                maxLength={200}
                className="h-11 rounded-lg"
              />
            </div>
          ) : null}
          <label className={TICK}>
            <input type="checkbox" name="keepOld" className={BOX} />
            <span>
              Keep the old card working for {KEEP_OLD_CARD_DAYS} days, while you hand over the new
              one
            </span>
          </label>
        </>
      ) : null}
      <label className={TICK}>
        <input type="checkbox" name="confirmed" required className={BOX} />
        <span>This is {name}, and the face is clear enough to recognise.</span>
      </label>
      <FormAlert message={answer?.ok === false ? answer.message : undefined} />
      <Button
        type="submit"
        className="h-11 self-start rounded-lg px-5"
        disabled={pending || !ready}
      >
        {pending ? "Making the card…" : replace ? "Make the new card" : "Make the card"}
      </Button>
    </form>
  );
}

export function StopCardForm({
  cardId,
  name,
  older,
}: {
  cardId: string;
  name: string;
  /** Their older card still works, for up to 14 days. */
  older: boolean;
}) {
  const [state, submit] = useActionState(stopIdCardAction, null);
  const reasonId = useId();
  return (
    <details data-testid="stop-id-card">
      <summary className={SUMMARY}>Lost, or stop this card</summary>
      <form action={submit} onReset={keepForm(state)} className="flex max-w-xl flex-col gap-3 pt-1">
        <input type="hidden" name="cardId" value={cardId} />
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0 text-sm">
          <legend className="sr-only">What happened</legend>
          {(
            [
              ["lost", "It's lost or stolen"],
              ["ended", "They shouldn't have a card now"],
              ["photo_removed", `${name} asked for the picture to be removed`],
            ] as const
          ).map(([value, text]) => (
            <label key={value} className="flex min-h-11 items-center gap-3">
              <input
                type="radio"
                name="kind"
                value={value}
                required
                className="size-5 accent-foreground"
              />
              {text}
            </label>
          ))}
        </fieldset>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={reasonId} className="text-[13px] font-medium">
            Why?
          </label>
          <Input
            id={reasonId}
            name="reason"
            required
            minLength={3}
            maxLength={200}
            className="h-11 rounded-lg"
          />
        </div>
        <p className="m-0 text-sm text-fg-muted">
          {older
            ? "This card and their older one, which still works, both stop at once. The pictures are deleted. You can make a new card."
            : "The card stops working at once and its picture is deleted. You can make a new one."}
        </p>
        <FormAlert message={state?.ok === false ? state.message : undefined} />
        <SubmitButton pendingLabel="Stopping…" className="w-auto self-start px-5">
          Stop this card
        </SubmitButton>
      </form>
    </details>
  );
}
