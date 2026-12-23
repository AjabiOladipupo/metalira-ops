"use client";

import { liveQuery } from "dexie";
import { ArrowDownToLine, Check, ImagePlus, ShieldAlert, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import {
  DESCRIPTION_MAX,
  INCIDENT_SEVERITIES,
  MAX_INCIDENT_PHOTOS,
  SEVERITY_LABELS,
  TEXT_PROBLEM_MESSAGES,
  TITLE_MAX,
  WORKER_BACKDATE_DAYS,
  incidentTextProblem,
  normaliseIncidentText,
  type IncidentErrorCode,
  type IncidentReportPayload,
  type IncidentSeverity,
} from "@/lib/incidents";
import { readIncidentFormChoices, writeIncidentFormChoices } from "@/lib/incidents-form-cache";
import { compressIncidentPhoto } from "@/lib/incidents-photo";
import { incidentRefusal, subscribeIncidentRefusals } from "@/lib/incidents-sender";
import { INCIDENT_PHOTO_NOTICE, incidentPhotoNotice } from "@/lib/messages/consent";
import { workerMessages } from "@/lib/messages/worker";
import { getActiveQueue, lastQueueOwner, queueEvent } from "@/lib/offline/active-queue";
import { queueDb, type QueueDb } from "@/lib/offline/db";
import { enqueue } from "@/lib/offline/queue";
import type { QueueOwner, QueueStatus } from "@/lib/offline/types";
import {
  acceptIncidentPhotoConsentAction,
  workerIncidentPhotoLinkAction,
  incidentReportContextAction,
  type IncidentReportContext,
} from "@/server/workforce/incident-actions";

import { useOnline } from "../offline/hooks";
import { QueueOwnerSync } from "../offline/queue-owner";

const copy = workerMessages.incident;

const FIELD =
  "h-12 w-full min-w-0 rounded-xl border border-line bg-background px-3 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal aria-invalid:border-foreground";
const TEXTAREA =
  "w-full min-w-0 rounded-xl border border-line bg-background px-3 py-2.5 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal aria-invalid:border-foreground";

type Choice = { id: string; name: string };
type Recent = Extract<IncidentReportContext, { ok: true }>["recent"];

interface FormContext {
  owner: QueueOwner;
  /** The verified login, when the server answered; null offline (the phone's last worker). */
  userId: string | null;
  sites: Choice[];
  kinds: Choice[];
  /** The worker agreed to the photo notice (owner, 4 Dec 2026); the database checks it again. */
  photoConsent: boolean;
  /** The company's name for the photo notice; empty offline before the server first answered. */
  companyName: string;
  recent: Recent | null;
}

type Phase =
  | { name: "starting" }
  | { name: "blocked"; message: string; action?: { href: string; label: string } }
  | { name: "form"; context: FormContext }
  | { name: "done"; context: FormContext; id: string; db: QueueDb; live: boolean };

// The phone keeps the last form's choices (site and kind names only) per worker, so a report
// can be written with no network; signing out clears them (src/lib/incidents-form-cache.ts).
const readChoices = readIncidentFormChoices;
const writeChoices = writeIncidentFormChoices;

const sameOwner = (a: QueueOwner, b: QueueOwner) =>
  a.organisationId.toLowerCase() === b.organisationId.toLowerCase() &&
  a.workerId.toLowerCase() === b.workerId.toLowerCase();

/** In the open queue when it is this worker's (it sends at once), else the owner's queue. */
async function saveReport(
  owner: QueueOwner,
  payload: IncidentReportPayload,
  photos: Blob[],
): Promise<{ id: string; db: QueueDb }> {
  const input = { kind: "incident_report" as const, payload, ...(photos.length ? { photos } : {}) };
  const active = getActiveQueue();
  if (active && sameOwner(active.owner, owner)) {
    const item = await queueEvent(input);
    return { id: item.client_event_id, db: active.db };
  }
  const db = queueDb(owner);
  const item = await enqueue(db, input);
  return { id: item.client_event_id, db };
}

/** The phone's local time as a datetime-local value. */
function localNow(now = new Date()): string {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function useReportStatus(db: QueueDb, id: string): QueueStatus | "gone" | "loading" {
  const [status, setStatus] = useState<QueueStatus | "gone" | "loading">("loading");
  useEffect(() => {
    const subscription = liveQuery(() => db.punchQueue.get(id)).subscribe({
      next: (item) => setStatus(item?.status ?? "gone"),
      error: () => setStatus("loading"),
    });
    return () => subscription.unsubscribe();
  }, [db, id]);
  return status;
}

function refusalLine(code: IncidentErrorCode | null): string {
  const refused = copy.refused as Record<string, string>;
  return (code && refused[code]) || copy.refused.other;
}

function DoneScreen({
  phase,
  onAnother,
}: {
  phase: Extract<Phase, { name: "done" }>;
  onAnother: () => void;
}) {
  const online = useOnline();
  const status = useReportStatus(phase.db, phase.id);
  const refusal = useSyncExternalStore(
    subscribeIncidentRefusals,
    () => incidentRefusal(phase.id),
    () => null,
  );
  const refused = status === "failed_permanent";
  let line: string;
  if (status === "gone") line = copy.sent;
  else if (refused) line = refusalLine(refusal);
  else if (!phase.live) line = copy.savedForLater;
  else if (!online || status === "loading") line = copy.savedOffline;
  else line = copy.sending;

  return (
    <div
      className="flex flex-1 flex-col justify-center gap-4 px-4 pb-6"
      data-testid="incident-done"
    >
      <span className="flex size-[72px] items-center justify-center rounded-full bg-foreground text-background">
        {refused ? (
          <ShieldAlert strokeWidth={2} className="size-9" aria-hidden />
        ) : (
          <Check strokeWidth={2} className="size-9" aria-hidden />
        )}
      </span>
      <h1 className="m-0 font-display text-[34px] leading-[1.1] font-bold">{copy.savedTitle}</h1>
      <p
        role="status"
        data-testid="incident-status"
        data-status={status}
        className="m-0 flex items-center gap-2 text-base"
      >
        <ArrowDownToLine strokeWidth={1.75} className="size-5 shrink-0" aria-hidden />
        {line}
      </p>
      <Button variant="outline" className="mt-3 h-[52px] rounded-xl text-base" onClick={onAnother}>
        {copy.another}
      </Button>
      <Link
        href="/m"
        className="flex h-[52px] items-center justify-center rounded-xl border border-foreground text-base font-semibold text-foreground no-underline hover:bg-surface hover:text-foreground"
      >
        {copy.backHome}
      </Link>
    </div>
  );
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (!message) return null;
  return (
    <span id={id} className="text-[13px] font-semibold text-foreground">
      {message}
    </span>
  );
}

type Errors = Partial<Record<"site" | "when" | "kind" | "title" | "description" | "form", string>>;

function ReportForm({
  context,
  onSaved,
}: {
  context: FormContext;
  onSaved: (saved: { id: string; db: QueueDb }) => void;
}) {
  const uid = useId();
  const online = useOnline();
  const [siteId, setSiteId] = useState(context.sites.length === 1 ? context.sites[0]!.id : "");
  const [when, setWhen] = useState(localNow);
  const [kindId, setKindId] = useState("");
  const [severity, setSeverity] = useState<IncidentSeverity>("medium");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [aboutSupervisor, setAboutSupervisor] = useState(false);
  const [photos, setPhotos] = useState<{ blob: Blob; url: string }[]>([]);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [photoConsent, setPhotoConsent] = useState(context.photoConsent);
  const [agreeing, setAgreeing] = useState(false);
  const [noticeError, setNoticeError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const urls = useRef<string[]>([]);

  useEffect(() => {
    const list = urls.current;
    return () => list.forEach((u) => URL.revokeObjectURL(u));
  }, []);

  async function addPhotos(files: FileList | null) {
    setPhotoError(null);
    for (const file of Array.from(files ?? [])) {
      if (photos.length >= MAX_INCIDENT_PHOTOS) break;
      const blob = await compressIncidentPhoto(file);
      if (!blob) {
        setPhotoError(copy.photoFailed);
        continue;
      }
      const url = URL.createObjectURL(blob);
      urls.current.push(url);
      setPhotos((list) => (list.length >= MAX_INCIDENT_PHOTOS ? list : [...list, { blob, url }]));
    }
    if (fileInput.current) fileInput.current.value = "";
  }

  async function agreeToPhotos() {
    setNoticeError(null);
    setAgreeing(true);
    try {
      const result = await acceptIncidentPhotoConsentAction();
      if (result.ok) {
        setPhotoConsent(true);
        writeChoices(context.owner, {
          sites: context.sites,
          kinds: context.kinds,
          photoConsent: true,
        });
      } else {
        setNoticeError(result.code === "left" ? copy.photoNoticeLeft : copy.photoNoticeFailed);
      }
    } catch {
      setNoticeError(copy.photoNoticeFailed);
    } finally {
      setAgreeing(false);
    }
  }

  function removePhoto(index: number) {
    setPhotos((list) => list.filter((_, i) => i !== index));
  }

  function check(): { payload: IncidentReportPayload } | { errors: Errors } {
    const found: Errors = {};
    if (!context.sites.some((s) => s.id === siteId)) found.site = copy.chooseSite;
    if (!context.kinds.some((k) => k.id === kindId)) found.kind = copy.chooseKind;
    const at = new Date(when).getTime();
    if (!when || Number.isNaN(at)) found.when = copy.when;
    else if (at > Date.now() + 5 * 60_000) found.when = copy.future;
    else if (at < Date.now() - WORKER_BACKDATE_DAYS * 24 * 60 * 60_000) found.when = copy.tooOld;
    const titleProblem = incidentTextProblem(title, TITLE_MAX, false);
    if (titleProblem) found.title = TEXT_PROBLEM_MESSAGES[titleProblem](TITLE_MAX);
    const bodyProblem = incidentTextProblem(description, DESCRIPTION_MAX, true);
    if (bodyProblem) found.description = TEXT_PROBLEM_MESSAGES[bodyProblem](DESCRIPTION_MAX);
    if (Object.keys(found).length > 0) return { errors: found };
    return {
      payload: {
        site_id: siteId,
        occurred_at: Math.min(at, Date.now()),
        kind_id: kindId,
        severity,
        title: normaliseIncidentText(title),
        description: normaliseIncidentText(description),
        ...(aboutSupervisor ? { about_supervisor: true } : {}),
      },
    };
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const result = check();
    if ("errors" in result) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    setSaving(true);
    try {
      onSaved(
        await saveReport(
          context.owner,
          result.payload,
          photoConsent ? photos.map((p) => p.blob) : [],
        ),
      );
    } catch {
      setErrors({ form: copy.noQueue });
      setSaving(false);
    }
  }

  const id = (name: string) => `${uid}-${name}`;
  return (
    <form
      noValidate
      onSubmit={(e) => void submit(e)}
      className="flex flex-col gap-4 px-4 pt-2 pb-8"
      data-testid="incident-form"
    >
      {!online ? (
        <p role="status" className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]">
          {copy.offlineNote}
        </p>
      ) : null}

      <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
        {copy.site}
        <select
          data-kept
          name="site"
          value={siteId}
          onChange={(e) => setSiteId(e.target.value)}
          aria-invalid={Boolean(errors.site)}
          aria-describedby={errors.site ? id("site-error") : undefined}
          className={FIELD}
        >
          {context.sites.length !== 1 ? <option value="">{copy.chooseSite}</option> : null}
          {context.sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <FieldError id={id("site-error")} message={errors.site} />
      </label>

      <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
        {copy.when}
        <input
          data-kept
          type="datetime-local"
          name="when"
          value={when}
          max={localNow()}
          onChange={(e) => setWhen(e.target.value)}
          aria-invalid={Boolean(errors.when)}
          aria-describedby={errors.when ? id("when-error") : undefined}
          className={FIELD}
        />
        <FieldError id={id("when-error")} message={errors.when} />
      </label>

      <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
        {copy.kind}
        <select
          data-kept
          name="kind"
          value={kindId}
          onChange={(e) => setKindId(e.target.value)}
          aria-invalid={Boolean(errors.kind)}
          aria-describedby={errors.kind ? id("kind-error") : undefined}
          className={FIELD}
        >
          <option value="">{copy.chooseKind}</option>
          {context.kinds.map((k) => (
            <option key={k.id} value={k.id}>
              {k.name}
            </option>
          ))}
        </select>
        <FieldError id={id("kind-error")} message={errors.kind} />
      </label>

      <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
        <legend className="mb-1.5 p-0 text-[15px] font-semibold">{copy.severity}</legend>
        <div className="grid grid-cols-3 gap-2">
          {INCIDENT_SEVERITIES.map((s) => (
            <label
              key={s}
              className={`flex h-12 cursor-pointer items-center justify-center rounded-xl border text-base font-semibold ${
                severity === s
                  ? "border-foreground bg-foreground text-background"
                  : "border-line text-foreground"
              }`}
            >
              <input
                data-kept
                type="radio"
                name="severity"
                value={s}
                checked={severity === s}
                onChange={() => setSeverity(s)}
                className="sr-only"
              />
              {SEVERITY_LABELS[s]}
            </label>
          ))}
        </div>
        <span className="text-[13px] text-fg-muted">{copy.severityHint}</span>
      </fieldset>

      <label className="flex items-start gap-3 text-[15px] font-semibold">
        <input
          data-kept
          type="checkbox"
          name="about_supervisor"
          checked={aboutSupervisor}
          onChange={(e) => setAboutSupervisor(e.target.checked)}
          aria-describedby={id("about-hint")}
          className="mt-0.5 size-6 shrink-0 accent-foreground"
          data-testid="incident-about-supervisor"
        />
        <span className="flex flex-col gap-1">
          {copy.aboutSupervisor}
          <span id={id("about-hint")} className="text-[13px] font-normal text-fg-muted">
            {copy.aboutSupervisorHint}
          </span>
        </span>
      </label>

      <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
        {copy.titleLabel}
        <input
          data-kept
          name="title"
          value={title}
          maxLength={TITLE_MAX}
          onChange={(e) => setTitle(e.target.value)}
          aria-invalid={Boolean(errors.title)}
          aria-describedby={id("title-hint")}
          className={FIELD}
        />
        <span id={id("title-hint")} className="text-[13px] font-normal text-fg-muted">
          {copy.titleHint}
        </span>
        <FieldError id={id("title-error")} message={errors.title} />
      </label>

      <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
        {copy.description}
        <textarea
          data-kept
          name="description"
          value={description}
          rows={5}
          maxLength={DESCRIPTION_MAX}
          onChange={(e) => setDescription(e.target.value)}
          aria-invalid={Boolean(errors.description)}
          aria-describedby={id("description-hint")}
          className={TEXTAREA}
        />
        <span id={id("description-hint")} className="text-[13px] font-normal text-fg-muted">
          {copy.descriptionHint}
        </span>
        <FieldError id={id("description-error")} message={errors.description} />
      </label>

      <div className="flex flex-col gap-2">
        <span className="text-[15px] font-semibold">
          {copy.photos(photos.length, MAX_INCIDENT_PHOTOS)}
        </span>
        <div className="grid grid-cols-4 gap-2">
          {photos.map((p, i) => (
            <div
              key={p.url}
              className="relative aspect-square overflow-hidden rounded-lg bg-surface"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- a local blob preview */}
              <img src={p.url} alt="" className="size-full object-cover" />
              <button
                type="button"
                onClick={() => removePhoto(i)}
                aria-label={copy.removePhoto}
                className="absolute top-1 right-1 flex size-7 items-center justify-center rounded-full bg-foreground text-background"
              >
                <X strokeWidth={2} className="size-4" aria-hidden />
              </button>
            </div>
          ))}
        </div>
        {!photoConsent ? (
          <section
            aria-labelledby={id("photo-notice")}
            className="flex flex-col gap-2 rounded-xl border border-line px-4 py-3"
            data-testid="incident-photo-notice"
          >
            <h2 id={id("photo-notice")} className="m-0 text-[15px] font-semibold">
              {INCIDENT_PHOTO_NOTICE.title}
            </h2>
            {incidentPhotoNotice(context.companyName || copy.photoNoticeCompany).body.map(
              (line) => (
                <p key={line} className="m-0 text-[15px]">
                  {line}
                </p>
              ),
            )}
            {online ? (
              <Button
                type="button"
                variant="outline"
                disabled={agreeing}
                aria-disabled={agreeing}
                onClick={() => void agreeToPhotos()}
                className="h-12 rounded-xl text-base"
              >
                {agreeing ? copy.photoNoticeAgreeing : INCIDENT_PHOTO_NOTICE.agree}
              </Button>
            ) : (
              <p className="m-0 text-[13px] text-fg-muted">{copy.photoNoticeOffline}</p>
            )}
            {noticeError ? (
              <span role="alert" className="text-[13px] font-semibold">
                {noticeError}
              </span>
            ) : null}
          </section>
        ) : photos.length < MAX_INCIDENT_PHOTOS ? (
          <label className="flex h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border border-line text-base font-semibold">
            <ImagePlus strokeWidth={1.75} className="size-5" aria-hidden />
            {copy.addPhoto}
            <input
              ref={fileInput}
              type="file"
              accept="image/*"
              capture="environment"
              multiple
              className="sr-only"
              data-testid="incident-photo-input"
              onChange={(e) => void addPhotos(e.target.files)}
            />
          </label>
        ) : null}
        {photoError ? <span className="text-[13px] font-semibold">{photoError}</span> : null}
        <span className="text-[13px] text-fg-muted">{copy.photosHint}</span>
      </div>

      {errors.form ? (
        <p role="alert" className="m-0 text-[15px] font-semibold">
          {errors.form}
        </p>
      ) : null}

      <Button type="submit" disabled={saving} className="h-[52px] rounded-xl text-base">
        {saving ? copy.saving : copy.send}
      </Button>

      {context.recent ? <RecentList recent={context.recent} /> : null}
    </form>
  );
}

function formatWhen(at: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(new Date(at))
    .replace(" at ", ", ");
}

/**
 * A crew supervisor's view of a worker's report at their crew's sites (owner, 4 Dec 2026): what
 * happened and the photos, each opened by a 60-second link made with the supervisor's session.
 */
function CrewReportDetails({ report }: { report: Recent[number] }) {
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  async function openPhoto(photoId: string) {
    setError(null);
    setOpening(photoId);
    // Opened before the await so the phone's browser doesn't block it as a pop-up.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    try {
      const link = await workerIncidentPhotoLinkAction({ photoId });
      if (link.ok) {
        if (tab) tab.location.href = link.url;
        else window.location.assign(link.url);
      } else {
        tab?.close();
        setError(copy.photoUnavailable);
      }
    } catch {
      tab?.close();
      setError(copy.photoUnavailable);
    } finally {
      setOpening(null);
    }
  }

  return (
    <details className="pt-1">
      <summary className="cursor-pointer text-[15px] font-semibold">{copy.crewDetails}</summary>
      <p className="m-0 pt-2 text-[15px] break-words whitespace-pre-line">{report.description}</p>
      {report.photos.length > 0 ? (
        <div className="flex flex-wrap gap-2 pt-2">
          {report.photos.map((p) => (
            <Button
              key={p.id}
              type="button"
              variant="outline"
              className="h-11 rounded-lg"
              disabled={opening !== null}
              onClick={() => void openPhoto(p.id)}
            >
              {copy.photoN(p.position)}
            </Button>
          ))}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 pt-2 text-[13px] font-semibold">
          {error}
        </p>
      ) : null}
    </details>
  );
}

function RecentList({ recent }: { recent: Recent }) {
  return (
    <section aria-labelledby="incident-recent" className="flex flex-col gap-2 pt-4">
      <h2 id="incident-recent" className="m-0 font-display text-lg font-bold">
        {copy.recentTitle}
      </h2>
      {recent.length === 0 ? (
        <p className="m-0 text-[15px] text-fg-muted">{copy.recentEmpty}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="incident-recent">
          {recent.map((r) => (
            <li
              key={r.id}
              className="flex flex-col gap-0.5 rounded-xl border border-line px-4 py-3"
            >
              <span className="text-[15px] font-semibold break-words">{r.title}</span>
              <span className="text-[13px] text-fg-muted">
                {[
                  formatWhen(r.occurredAt),
                  r.siteName,
                  `${SEVERITY_LABELS[r.severity]} · ${r.kindName}`,
                  r.status === "closed" ? copy.closed : copy.open,
                  r.mine ? copy.yours : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {r.description !== null ? <CrewReportDetails report={r} /> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * The worker's incident report (slice L2.17), on a static page the service worker precaches. It
 * asks the server who is signed in and which sites and kinds they may report (or, with no network,
 * uses the phone's last signed-in worker and the choices it last saw), then saves the report and
 * its photos in that worker's offline queue. The server decides what counts: the site, the time,
 * the kind, the daily cap. No location is read.
 */
export function IncidentReport() {
  const [phase, setPhase] = useState<Phase>({ name: "starting" });
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      let context: IncidentReportContext | null = null;
      try {
        context = await incidentReportContextAction();
      } catch {
        context = null;
      }

      if (context === null) {
        const last = lastQueueOwner();
        if (!last) {
          setPhase({ name: "blocked", message: copy.offlineNoOwner });
          return;
        }
        const choices = readChoices(last);
        if (!choices || choices.sites.length === 0 || choices.kinds.length === 0) {
          setPhase({ name: "blocked", message: copy.offlineNoForm });
          return;
        }
        setPhase({
          name: "form",
          context: {
            owner: last,
            userId: null,
            sites: choices.sites,
            kinds: choices.kinds,
            photoConsent: choices.photoConsent === true,
            companyName: choices.companyName ?? "",
            recent: null,
          },
        });
        return;
      }

      if (!context.ok) {
        if (context.code === "signed_out") {
          setPhase({
            name: "blocked",
            message: copy.signedOut,
            action: { href: "/m/sign-in", label: copy.signIn },
          });
        } else {
          setPhase({
            name: "blocked",
            message: context.code === "not_worker" ? copy.notWorker : copy.failed,
          });
        }
        return;
      }
      const owner = { organisationId: context.organisationId, workerId: context.workerId };
      writeChoices(owner, {
        sites: context.sites,
        kinds: context.kinds,
        photoConsent: context.photoConsent,
        companyName: context.companyName,
      });
      if (context.left) {
        setPhase({ name: "blocked", message: copy.left });
        return;
      }
      if (!context.shiftsEnabled) {
        setPhase({ name: "blocked", message: copy.shiftsOff });
        return;
      }
      if (context.sites.length === 0) {
        setPhase({ name: "blocked", message: copy.noSites });
        return;
      }
      setPhase({
        name: "form",
        context: {
          owner,
          userId: context.userId,
          sites: context.sites,
          kinds: context.kinds,
          photoConsent: context.photoConsent,
          companyName: context.companyName,
          recent: context.recent,
        },
      });
    })();
  }, []);

  const context = phase.name === "form" || phase.name === "done" ? phase.context : null;
  return (
    <div className="flex flex-1 flex-col" data-testid="incident-report" data-phase={phase.name}>
      {context?.userId ? (
        <QueueOwnerSync
          organisationId={context.owner.organisationId}
          workerId={context.owner.workerId}
          userId={context.userId}
        />
      ) : null}

      {phase.name === "starting" ? (
        <div className="flex flex-1 flex-col justify-center gap-3 px-4 pb-6" role="status">
          <span
            aria-hidden
            className="size-12 animate-spin rounded-full border-4 border-line border-t-foreground motion-reduce:animate-none"
          />
          <h1 className="m-0 font-display text-[25px] leading-tight font-bold">{copy.checking}</h1>
        </div>
      ) : null}

      {phase.name === "blocked" ? (
        <div className="flex flex-1 flex-col justify-center gap-4 px-4 pb-6">
          <p className="m-0 text-base" data-testid="incident-blocked">
            {phase.message}
          </p>
          {phase.action ? (
            <Button asChild className="h-12 rounded-xl text-base">
              <Link href={phase.action.href} prefetch={false}>
                {phase.action.label}
              </Link>
            </Button>
          ) : null}
          <Link href="/m" className="text-[15px]">
            {copy.backHome}
          </Link>
        </div>
      ) : null}

      {phase.name === "form" ? (
        <ReportForm
          context={phase.context}
          onSaved={(saved) =>
            setPhase({
              name: "done",
              context: phase.context,
              ...saved,
              live: phase.context.userId !== null,
            })
          }
        />
      ) : null}

      {phase.name === "done" ? (
        <DoneScreen
          phase={phase}
          onAnother={() => setPhase({ name: "form", context: phase.context })}
        />
      ) : null}
    </div>
  );
}
