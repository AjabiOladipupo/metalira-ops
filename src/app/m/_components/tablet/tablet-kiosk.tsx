"use client";

import { liveQuery } from "dexie";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { CONSENT_NOTICES } from "@/lib/messages/consent";
import { captureDeviceElapsed, countPending, enqueue, newClientEventId } from "@/lib/offline/queue";
import { SyncEngine } from "@/lib/offline/sync-engine";
import { housekeepQueues } from "@/lib/offline/retention";
import { requestPersistentStorage } from "@/lib/offline/storage";
import { sealForServer } from "@/lib/tablet/envelope";
import {
  formatCode,
  normaliseCode,
  personTag,
  TABLET_MESSAGES,
  type TabletAnswer,
  type TabletInfo,
  type TabletKind,
} from "@/lib/tablet/shared";

import { SelfieCamera } from "../clock/selfie-camera";
import {
  forgetTablet,
  readTabletInfo,
  saveTabletInfo,
  tabletFetch,
  tabletQueue,
  tabletSender,
} from "./tablet-store";

/**
 * The shared clock-in tablet's screen (slice 3.4): staff ID and PIN, the notice, a photo, done. It
 * shows nobody's data, keeps no staff ID or PIN in the clear, and goes back to the start by itself.
 */

const STATUS_EVERY_MS = 5 * 60_000;
/** A half-filled screen is cleared after this long, and a result after the shorter time. */
const IDLE_MS = 45_000;
const RESULT_MS = 8_000;
const WAIT_FOR_SERVER_MS = 12_000;

type Screen =
  | { name: "loading" }
  | { name: "register"; problem?: string }
  | { name: "switched_off" }
  | { name: "ready"; problem?: string }
  | { name: "notice"; who: Who }
  | { name: "photo"; who: Who }
  | { name: "sending" }
  | { name: "result"; text: string; good: boolean };

interface Who {
  staffId: string;
  pin: string;
  kind: TabletKind;
}

interface Point {
  lat: number;
  lng: number;
  accuracy: number;
}

/** The tablet's own position, if it can tell within a few seconds. */
function locate(): Promise<Point | null> {
  return new Promise((resolve) => {
    if (!("geolocation" in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) =>
        resolve({
          lat: p.coords.latitude,
          lng: p.coords.longitude,
          accuracy: Math.max(0, Math.round(p.coords.accuracy)),
        }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 6_000, maximumAge: 5 * 60_000 },
    );
  });
}

const clockTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

export function TabletKiosk() {
  const [info, setInfo] = useState<TabletInfo | null>(null);
  const [screen, setScreen] = useState<Screen>({ name: "loading" });
  const [paused, setPaused] = useState(false);
  const [pending, setPending] = useState(0);
  const [busy, setBusy] = useState(false);
  const engine = useRef<SyncEngine | null>(null);
  const waiting = useRef<{ id: string; resolve: (a: TabletAnswer) => void } | null>(null);
  const position = useRef<Promise<Point | null>>(Promise.resolve(null));

  const switchOff = useCallback((old: TabletInfo | null) => {
    engine.current?.stop();
    engine.current = null;
    setInfo(null);
    setPending(0);
    setScreen({ name: "switched_off" });
    void forgetTablet(old);
  }, []);

  // Not recognised (no cookie, or the server has no such tablet): the queue stays, a code is asked for.
  const unrecognised = useCallback(() => {
    engine.current?.stop();
    setScreen({
      name: "register",
      problem:
        "This tablet isn't recognised. Tell your supervisor about any clock-ins still waiting, then enter a new code.",
    });
  }, []);

  const checkStatus = useCallback(
    async (current: TabletInfo) => {
      try {
        const response = await tabletFetch("status");
        if (!response.ok) return;
        const body = (await response.json()) as { state: string; info?: TabletInfo };
        if (body.state === "off") return switchOff(current);
        if (body.state === "unknown") return unrecognised();
        setPaused(body.state === "paused");
        if (body.info) saveTabletInfo(body.info);
      } catch {
        // No network: carry on with what the tablet knows.
      }
    },
    [switchOff, unrecognised],
  );

  useEffect(() => {
    queueMicrotask(() => {
      const saved = readTabletInfo();
      setInfo(saved);
      setScreen(saved ? { name: "ready" } : { name: "register" });
    });
    void requestPersistentStorage();
  }, []);

  // The queue: sent when the network allows; what the server refused is removed at once.
  useEffect(() => {
    if (!info) return;
    const db = tabletQueue(info);
    const sender = tabletSender((id, answer) => {
      if (answer.result === "off") switchOff(info);
      if (answer.result === "unknown") unrecognised();
      if (waiting.current?.id === id) waiting.current.resolve(answer);
    });
    const running = new SyncEngine({ db, getSender: () => sender });
    engine.current = running;
    // Old punches go by age even with no network, an earlier tablet's included.
    void housekeepQueues(db.owner, Date.now()).catch(() => {});
    running.start();
    // A query watched for changes can only read: what was refused is deleted outside it.
    const watch = liveQuery(async () => ({
      waiting: await countPending(db),
      refused: await db.punchQueue.where("status").equals("failed_permanent").count(),
    })).subscribe({
      next: ({ waiting: count, refused }) => {
        setPending(count);
        if (refused > 0) void db.punchQueue.where("status").equals("failed_permanent").delete();
      },
      error: () => {},
    });
    queueMicrotask(() => void checkStatus(info));
    const timer = setInterval(() => void checkStatus(info), STATUS_EVERY_MS);
    const onOnline = () => void checkStatus(info);
    window.addEventListener("online", onOnline);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", onOnline);
      watch.unsubscribe();
      running.stop();
    };
  }, [info, checkStatus, switchOff, unrecognised]);

  // Nothing a worker typed stays on the screen.
  useEffect(() => {
    if (screen.name === "notice" || screen.name === "photo") {
      const timer = setTimeout(() => setScreen({ name: "ready" }), IDLE_MS);
      return () => clearTimeout(timer);
    }
    if (screen.name === "result") {
      const timer = setTimeout(() => setScreen({ name: "ready" }), RESULT_MS);
      return () => clearTimeout(timer);
    }
  }, [screen]);

  async function register(code: string) {
    setBusy(true);
    try {
      const response = await tabletFetch("register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const body = (await response.json()) as { info?: TabletInfo; error?: string };
      if (response.ok && body.info) {
        saveTabletInfo(body.info);
        setInfo(body.info);
        setScreen({ name: "ready" });
        return;
      }
      setScreen({
        name: "register",
        problem:
          body.error === "too_many"
            ? "Too many tries. Wait 15 minutes."
            : "That code didn't work. Ask a manager for a new one.",
      });
    } catch {
      setScreen({ name: "register", problem: "No network. Connect to set this tablet up." });
    } finally {
      setBusy(false);
    }
  }

  async function record(who: Who, photo: Blob | null) {
    if (!info) return;
    setScreen({ name: "sending" });
    try {
      const at = captureDeviceElapsed();
      const id = newClientEventId();
      const point = await position.current;
      const envelope = await sealForServer(info.publicKey, info.deviceId, {
        s: who.staffId,
        p: who.pin,
        i: id,
        k: who.kind,
        t: at.wall_ms,
      });
      const answered = new Promise<TabletAnswer | null>((resolve) => {
        waiting.current = { id, resolve };
        setTimeout(() => resolve(null), navigator.onLine ? WAIT_FOR_SERVER_MS : 0);
      });
      await enqueue(
        tabletQueue(info),
        {
          kind: "tablet_punch",
          clientEventId: id,
          payload: {
            kind: who.kind,
            envelope,
            who: await personTag(info.deviceId, who.staffId),
            location_notice: CONSENT_NOTICES.location.version,
            selfie_notice: CONSENT_NOTICES.selfie.version,
            latitude: point?.lat ?? null,
            longitude: point?.lng ?? null,
            accuracy_m: point?.accuracy ?? null,
          },
          ...(photo ? { photo } : {}),
        },
        {
          now: () => at.wall_ms,
          monotonic: () => at.monotonic_ms,
          timeOrigin: () => at.time_origin_ms,
        },
      );
      void engine.current?.sync("manual");
      const answer = await answered;
      waiting.current = null;
      const word = who.kind === "clock_in" ? "in" : "out";
      if (answer?.result === "recorded") {
        setScreen({
          name: "result",
          good: true,
          text: `Clocked ${word} at ${clockTime(answer.recordedAt)}.`,
        });
      } else if (answer?.result === "refused" || answer?.result === "later") {
        setScreen({
          name: "result",
          good: answer.result === "later",
          text: TABLET_MESSAGES[answer.reason],
        });
      } else if (!answer) {
        setScreen({
          name: "result",
          good: true,
          text: `Saved: clock ${word} at ${clockTime(new Date(at.wall_ms).toISOString())}. It is sent when the network is back, and your PIN is checked then.`,
        });
      }
    } catch {
      setScreen({ name: "ready", problem: "That was not saved. Try again." });
    }
  }

  if (screen.name === "loading") return <p className="m-0 text-sm text-fg-muted">Opening…</p>;
  if (screen.name === "switched_off") {
    return (
      <Centre title="This tablet is switched off">
        <p className="m-0 text-fg-muted">Ask a manager to add it again.</p>
        <Button className="h-12 rounded-lg" onClick={() => setScreen({ name: "register" })}>
          Enter a new code
        </Button>
      </Centre>
    );
  }
  if (screen.name === "register" || !info) {
    return (
      <RegisterForm
        busy={busy}
        problem={screen.name === "register" ? screen.problem : undefined}
        onCode={(code) => void register(code)}
      />
    );
  }

  return (
    <div className="flex flex-1 flex-col gap-4">
      <header className="flex flex-col">
        <p className="m-0 font-display text-xl font-bold">{info.siteName}</p>
        <p className="m-0 text-sm text-fg-muted">
          {info.organisationName}, {info.deviceName}
        </p>
      </header>
      {paused ? (
        <p role="status" className="m-0 rounded-lg border border-line p-3 text-sm">
          Tablet clock-in is switched off for your company.
        </p>
      ) : null}
      {pending > 0 ? (
        <p role="status" data-testid="tablet-waiting" className="m-0 text-sm text-fg-muted">
          {pending} waiting to be sent.
        </p>
      ) : null}

      {screen.name === "ready" ? (
        <WhoForm
          problem={screen.problem}
          onSubmit={(who) => {
            setScreen({ name: "notice", who });
          }}
        />
      ) : screen.name === "notice" ? (
        <Notice
          kind={screen.who.kind}
          onBack={() => setScreen({ name: "ready" })}
          onRead={() => {
            // The position is asked for only once the notice has been read.
            position.current = locate();
            if (screen.who.kind === "clock_in") setScreen({ name: "photo", who: screen.who });
            else void record(screen.who, null);
          }}
        />
      ) : screen.name === "photo" ? (
        <SelfieCamera
          busy={false}
          captureLabel="Take my photo and clock in"
          skipLabel={null}
          liveOnly
          onPhoto={(photo) => void record(screen.who, photo)}
          onSkip={() => void record(screen.who, null)}
        />
      ) : screen.name === "sending" ? (
        <p role="status" className="m-0 py-10 text-center text-lg">
          Sending…
        </p>
      ) : screen.name === "result" ? (
        <div className="flex flex-col gap-4 py-8 text-center">
          <p
            role={screen.good ? "status" : "alert"}
            className="m-0 font-display text-2xl leading-snug font-bold"
          >
            {screen.text}
          </p>
          <Button className="h-14 rounded-xl text-lg" onClick={() => setScreen({ name: "ready" })}>
            Next person
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Centre({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col justify-center gap-4 text-center">
      <h1 className="m-0 font-display text-2xl font-bold">{title}</h1>
      {children}
    </div>
  );
}

const field = "h-14 rounded-xl border border-line bg-background px-4 text-center text-2xl";

function RegisterForm({
  busy,
  problem,
  onCode,
}: {
  busy: boolean;
  problem?: string | undefined;
  onCode: (code: string) => void;
}) {
  const [code, setCode] = useState("");
  return (
    <Centre title="Set up this tablet">
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          onCode(normaliseCode(code));
        }}
      >
        <label className="flex flex-col gap-1 text-sm font-medium">
          Code from your manager
          <input
            name="code"
            data-kept
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            required
            value={code}
            onChange={(e) => {
              const next = normaliseCode(e.target.value).slice(0, 8);
              setCode(next.length > 4 ? formatCode(next) : next);
            }}
            className={field}
          />
        </label>
        <Button type="submit" disabled={busy} className="h-14 rounded-xl text-lg">
          {busy ? "Setting up…" : "Set up"}
        </Button>
        {problem ? (
          <p role="alert" className="m-0 text-sm">
            {problem}
          </p>
        ) : null}
      </form>
    </Centre>
  );
}

function WhoForm({
  problem,
  onSubmit,
}: {
  problem?: string | undefined;
  onSubmit: (who: Who) => void;
}) {
  const [staffId, setStaffId] = useState("");
  const [pin, setPin] = useState("");
  const ready = staffId.trim().length > 0 && /^\d{6}$/.test(pin);

  // Someone who walks away leaves nothing typed.
  useEffect(() => {
    if (!staffId && !pin) return;
    const timer = setTimeout(() => {
      setStaffId("");
      setPin("");
    }, IDLE_MS);
    return () => clearTimeout(timer);
  }, [staffId, pin]);

  const go = (kind: TabletKind) => onSubmit({ staffId: staffId.trim(), pin, kind });

  return (
    <form
      className="flex flex-col gap-3"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) go("clock_in");
      }}
    >
      <label className="flex flex-col gap-1 text-sm font-medium">
        Staff ID
        <input
          name="staffId"
          data-kept
          value={staffId}
          onChange={(e) => setStaffId(e.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={64}
          className={field}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        PIN
        <input
          name="tablet-pin"
          data-kept
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
          type="password"
          inputMode="numeric"
          autoComplete="one-time-code"
          className={field}
        />
      </label>
      {problem ? (
        <p role="alert" className="m-0 text-sm">
          {problem}
        </p>
      ) : null}
      <Button type="submit" disabled={!ready} className="h-16 rounded-xl text-xl font-bold">
        Clock in
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={!ready}
        onClick={() => go("clock_out")}
        className="h-16 rounded-xl text-xl font-bold"
      >
        Clock out
      </Button>
    </form>
  );
}

function Notice({
  kind,
  onRead,
  onBack,
}: {
  kind: TabletKind;
  onRead: () => void;
  onBack: () => void;
}) {
  const notices =
    kind === "clock_in"
      ? [CONSENT_NOTICES.location, CONSENT_NOTICES.selfie]
      : [CONSENT_NOTICES.location];
  return (
    <div className="flex flex-col gap-3">
      <h2 className="m-0 font-display text-xl font-bold">
        Before you clock {kind === "clock_in" ? "in" : "out"}
      </h2>
      <p className="m-0">
        {kind === "clock_in"
          ? "Your company records the time, where this tablet is and a photo of you, to check who clocked in."
          : "Your company records the time and where this tablet is."}
      </p>
      <details className="rounded-lg border border-line p-3">
        <summary className="cursor-pointer font-semibold">Read the full notice</summary>
        {notices.map((notice) => (
          <div key={notice.title} className="flex flex-col gap-2 pt-3 text-sm">
            <p className="m-0 font-semibold">{notice.title}</p>
            {notice.body.map((line) => (
              <p key={line} className="m-0">
                {line}
              </p>
            ))}
          </div>
        ))}
      </details>
      <Button className="h-16 rounded-xl text-lg font-bold" onClick={onRead}>
        {kind === "clock_in" ? "I have read this. Take my photo" : "I have read this. Clock out"}
      </Button>
      <Button variant="ghost" className="h-11" onClick={onBack}>
        Cancel
      </Button>
    </div>
  );
}
