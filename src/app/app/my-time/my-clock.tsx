"use client";

import { useWorkerMessages } from "@/app/m/_components/worker-words";
import type { Say } from "@/lib/words";
import { useSay } from "@/components/words";
import { Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { workerMessages } from "@/lib/messages/worker";
import type { PunchErrorCode } from "@/lib/punches/codes";
import {
  NOTE_MAX,
  OUTSIDE_REASONS,
  OUTSIDE_REASON_LABELS,
  formatDistance,
  noteProblem,
  pickSite,
  previewSite,
  type ClockSite,
  type OutsideReason,
  type PunchPayload,
} from "@/lib/punches/clock";
import { timeIn } from "@/lib/roster";
import { cn } from "@/lib/utils";
import { recordMyPunchAction, uploadMySelfieAction } from "@/server/workforce/my-time-actions";

import { SelfieCamera } from "../../m/_components/clock/selfie-camera";

/** What My time read on the server for the linked record (public.my_clock_context). */
export interface MyClockProps {
  organisationId: string;
  workerId: string;
  timeZone: string;
  /** Whether the next punch is a clock-out (a clock-in in the last 20 hours). */
  clockedIn: boolean;
  /** Clock-in takes a selfie (the selfie notice was read). */
  withSelfie: boolean;
  sites: ClockSite[];
  /** The site of the shift a punch now would belong to, if any. */
  shiftSiteId: string | null;
  lastSiteId: string | null;
}

interface Fix {
  lat: number;
  lng: number;
  accuracy: number;
}

type Stage =
  | { name: "idle" }
  | { name: "locating" }
  | { name: "located"; fix: Fix | null; failure: "denied" | "timeout" | null }
  | { name: "selfie" }
  | { name: "done"; at: number; kind: "in" | "out"; note: string };

/** The fixed refusal codes as sentences for a manager at a computer or phone, online. */
export const myClockRefusals = (say: Say): Partial<Record<PunchErrorCode, string>> => ({
  not_worker: say("Your login isn't linked to {an employee|adj} record any more. Ask HR."),
  left: workerMessages.clock.left,
  shifts_off: "Clock-in is switched off for your company.",
  attendance_off: "You don't need to clock in. Clocking in is switched off for you.",
  no_consent: "Read the location notice above before you clock in.",
  rate_limited: "Too many tries in a short time. Wait a few minutes and try again.",
  invalid: "That couldn't be checked. Refresh the page and try again.",
  bad_site: say("That {site} can't take a clock-in. Refresh the page and try again."),
  conflict: "That was already recorded.",
  wrong_session: "You signed in to another company. Refresh the page.",
  signed_out: "Sign in again, then clock in.",
});

function locate(): Promise<{ fix: Fix } | { failure: "denied" | "timeout" }> {
  return new Promise((resolve) => {
    if (!("geolocation" in navigator)) {
      resolve({ failure: "denied" });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          fix: {
            lat: position.coords.latitude,
            lng: position.coords.longitude,
            accuracy: Math.max(0, Math.round(position.coords.accuracy)),
          },
        }),
      (error) =>
        resolve({ failure: error.code === error.PERMISSION_DENIED ? "denied" : "timeout" }),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  });
}

/**
 * Clock in or out from My time (slice MC.1): the worker app's steps (location, then a selfie on a
 * clock-in, with a reason when outside the site), sent straight to the server. Online only: a
 * punch that can't be sent is not kept, and the person tries again. The server decides inside or
 * outside, the time and the flags; this screen only previews.
 */
export function MyClock(props: MyClockProps) {
  const copy = useWorkerMessages().clock;
  const say = useSay();
  const router = useRouter();
  const kind: "in" | "out" = props.clockedIn ? "out" : "in";
  const withSelfie = kind === "in" && props.withSelfie;
  const [stage, setStage] = useState<Stage>({ name: "idle" });
  const [reason, setReason] = useState<OutsideReason | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const run = useRef(0);
  const located = useRef<{
    fix: Fix | null;
    siteId: string | null;
    away: boolean;
    unknown: boolean;
  }>({ fix: null, siteId: null, away: false, unknown: true });

  const findLocation = useCallback(async () => {
    const attempt = ++run.current;
    setFailed(null);
    setStage({ name: "locating" });
    const result = await locate();
    if (attempt !== run.current) return;
    setStage(
      "fix" in result
        ? { name: "located", fix: result.fix, failure: null }
        : { name: "located", fix: null, failure: result.failure },
    );
  }, []);

  const fix = stage.name === "located" ? stage.fix : null;
  const preferred = props.shiftSiteId ?? (kind === "out" ? props.lastSiteId : null);
  const site = pickSite(props.sites, preferred, fix ? { lat: fix.lat, lng: fix.lng } : null);
  const preview =
    site && fix ? previewSite(site, { lat: fix.lat, lng: fix.lng }, fix.accuracy) : null;
  const away = preview?.result === "outside" || preview?.result === "near";
  const noteError = reason === "other" ? noteProblem(note) : null;

  async function save(photo: Blob | null) {
    const where = located.current;
    const payload: PunchPayload = {
      site_id: where.siteId,
      latitude: where.fix?.lat ?? null,
      longitude: where.fix?.lng ?? null,
      accuracy_m: where.fix?.accuracy ?? null,
      outside_reason: where.away ? reason : null,
      outside_note: where.away && reason === "other" && note.trim() ? note.trim() : null,
      has_selfie: kind === "in" && photo !== null,
    };
    const at = Date.now();
    setBusy(true);
    setFailed(null);
    try {
      const result = await recordMyPunchAction({
        owner: { organisationId: props.organisationId, workerId: props.workerId },
        client_event_id: crypto.randomUUID(),
        kind: kind === "in" ? "clock_in" : "clock_out",
        payload,
        device_time: at,
        timing: { sent_device_time: Date.now(), elapsed_since_event_ms: 0 },
      });
      if (!result.ok) {
        setFailed(myClockRefusals(say)[result.code] ?? copy.failed);
        return;
      }
      let photoNote: string | null = null;
      if (photo && result.selfieWanted) {
        const form = new FormData();
        form.set("owner_org", props.organisationId);
        form.set("owner_worker", props.workerId);
        form.set("punch_id", result.punchId);
        form.set("photo", photo, "selfie");
        const upload = await uploadMySelfieAction(form);
        if (!upload.ok) photoNote = "The selfie wasn't saved, so this is sent for review.";
      }
      let doneNote: string;
      if (photoNote) doneNote = photoNote;
      else if (where.away) {
        doneNote = copy.noteOutside(reason ? OUTSIDE_REASON_LABELS[reason] : null);
      } else if (!where.fix) doneNote = copy.noteNoLocation;
      else if (where.unknown) doneNote = copy.noteNoSite;
      else if (kind === "out") doneNote = copy.noteOut;
      else if (photo) doneNote = copy.noteInsideSelfie;
      else if (withSelfie) doneNote = copy.noteNoSelfie;
      else doneNote = copy.noteInside;
      setStage({ name: "done", at, kind, note: doneNote });
      router.refresh();
    } catch {
      setFailed(copy.failed);
    } finally {
      setBusy(false);
    }
  }

  function next() {
    located.current = {
      fix,
      siteId: site?.id ?? null,
      away,
      unknown: !preview || preview.result === "unknown",
    };
    if (withSelfie) setStage({ name: "selfie" });
    else void save(null);
  }

  const proceedLabel = withSelfie
    ? copy.takeSelfie
    : kind === "in"
      ? copy.clockInNow
      : copy.clockOutNow;
  const big = "h-12 w-full rounded-xl text-base font-semibold sm:w-auto sm:min-w-56";

  return (
    <div className="flex flex-col gap-4" data-testid="my-clock" data-kind={kind}>
      {stage.name === "idle" ? (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-sm text-fg-muted">
            {say("Your device asks for your location once, to check you are at your {site}.")}
          </p>
          <div>
            <Button type="button" onClick={() => void findLocation()} className={big}>
              {kind === "in" ? copy.clockInNow : copy.clockOutNow}
            </Button>
          </div>
        </div>
      ) : null}

      {stage.name === "locating" ? (
        <div className="flex items-center gap-3" role="status">
          <span
            aria-hidden
            className="size-6 animate-spin rounded-full border-2 border-line border-t-foreground"
          />
          <span className="text-sm">
            {copy.locating}. {copy.locatingHint}
          </span>
        </div>
      ) : null}

      {stage.name === "located" && !fix ? (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-base font-semibold">{copy.locationFailedTitle}</p>
          <p className="m-0 text-sm">
            {stage.failure === "denied"
              ? "Location is blocked for this site in your browser. Allow it, then try again."
              : "Your device didn't find a location in 20 seconds. Try again."}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button type="button" onClick={() => void findLocation()} className={big}>
              {copy.tryAgain}
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={next} className={big}>
              {copy.sendWithoutLocation}
            </Button>
          </div>
        </div>
      ) : null}

      {stage.name === "located" && fix && (!site || !preview || preview.result === "unknown") ? (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-base font-semibold">{copy.noSiteTitle}</p>
          <p className="m-0 text-sm">{site ? copy.noGeofenceLine(site.name) : copy.noSiteLine}</p>
          <div>
            <Button type="button" disabled={busy} onClick={next} className={big}>
              {busy ? copy.saving : proceedLabel}
            </Button>
          </div>
        </div>
      ) : null}

      {stage.name === "located" && fix && site && preview?.result === "inside" ? (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-base font-semibold">
            {copy.distance(formatDistance(preview.distanceM ?? 0))}
          </p>
          <p className="m-0 text-sm">
            {copy.insideLine(
              site.name,
              withSelfie ? copy.nextSelfie : kind === "in" ? copy.nextIn : copy.nextOut,
            )}
          </p>
          <div>
            <Button type="button" disabled={busy} onClick={next} className={big}>
              {busy ? copy.saving : proceedLabel}
            </Button>
          </div>
        </div>
      ) : null}

      {stage.name === "located" && fix && site && away ? (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-base font-semibold">
            {copy.distance(formatDistance(preview?.distanceM ?? 0))}
          </p>
          <p className="m-0 text-sm">
            {kind === "in"
              ? "You can still clock in. It is sent for review. Why are you outside?"
              : "You can still clock out. It is sent for review. Why are you outside?"}
          </p>
          <div
            role="group"
            aria-label={copy.reasonGroup}
            className="flex flex-col gap-2 sm:max-w-md"
          >
            {OUTSIDE_REASONS.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={reason === value}
                onClick={() => setReason(value)}
                className={cn(
                  "h-11 rounded-lg border border-line bg-background px-3.5 text-left text-[15px] font-medium text-foreground",
                  reason === value && "border-[1.5px] border-signal font-semibold",
                )}
              >
                {OUTSIDE_REASON_LABELS[value]}
              </button>
            ))}
          </div>
          {reason === "other" ? (
            <label className="flex flex-col gap-1.5 text-sm font-medium sm:max-w-md">
              Tell the reviewer more (optional)
              <textarea
                data-kept
                value={note}
                maxLength={NOTE_MAX}
                rows={2}
                onChange={(event) => setNote(event.target.value)}
                aria-invalid={noteError ? true : undefined}
                className="rounded-lg border border-line bg-background px-3 py-2 text-base font-normal"
              />
              {noteError ? (
                <span role="alert" className="text-sm font-normal">
                  {noteError}
                </span>
              ) : null}
            </label>
          ) : null}
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              type="button"
              disabled={busy || reason === null || noteError !== null}
              onClick={next}
              className={big}
            >
              {busy ? copy.saving : copy.sendAnyway}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void findLocation()}
              className={big}
            >
              {copy.checkAgain}
            </Button>
          </div>
        </div>
      ) : null}

      {stage.name === "selfie" ? (
        <div className="flex max-w-md flex-col gap-3">
          <SelfieCamera
            busy={busy}
            onPhoto={(photo) => void save(photo)}
            onSkip={() => void save(null)}
          />
        </div>
      ) : null}

      {stage.name === "done" ? (
        <div className="flex items-start gap-3" data-testid="my-clock-done" role="status">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
            <Check strokeWidth={2} className="size-5" aria-hidden />
          </span>
          <div className="flex flex-col gap-1">
            <span className="text-base font-semibold">
              {stage.kind === "in"
                ? copy.clockedInAt(timeIn(new Date(stage.at).toISOString(), props.timeZone))
                : copy.clockedOutAt(timeIn(new Date(stage.at).toISOString(), props.timeZone))}
            </span>
            <span className="text-sm text-fg-muted">{stage.note}</span>
          </div>
        </div>
      ) : null}

      {failed ? (
        <p role="alert" className="m-0 text-sm">
          {failed}
        </p>
      ) : null}
    </div>
  );
}
