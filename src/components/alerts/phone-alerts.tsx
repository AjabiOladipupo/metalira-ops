"use client";

import { useEffect, useState } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import type { AlertApp } from "@/lib/alerts/alert";
import type { AlertsState } from "@/lib/alerts/types";
import { cn } from "@/lib/utils";

import {
  alertsCall,
  alertsHere,
  obstacle,
  turnOffAlerts,
  turnOnAlerts,
  type AlertsMe,
  type Obstacle,
} from "./this-device";

const SAVED = "Saved.";
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

const FIELD =
  "h-11 rounded-lg border border-line bg-background px-3 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-signal";

/**
 * A person's own phone alerts (slice 14.5): on or off for this device, whether names show, and a
 * manager's hours. Nothing is asked until they press the button.
 */
export function PhoneAlerts({
  app,
  me,
  publicKey,
  initial,
  chat,
  brief,
}: {
  app: AlertApp;
  me: AlertsMe;
  publicKey: string;
  /** What they have now to be told about; with neither, alerts can only be turned off. */
  chat: boolean;
  brief: boolean;
  initial: AlertsState;
}) {
  const { organisationId, userId } = me;
  const [state, setState] = useState(initial);
  /** Null until the browser has been looked at. */
  const [stands, setStands] = useState<Obstacle | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);

  useEffect(() => {
    let left = false;
    void (async () => {
      const endpoint = await alertsHere(app, userId, publicKey);
      const now = endpoint
        ? await alertsCall<AlertsState>(app, { organisationId, userId }, "state", { endpoint })
        : null;
      if (left) return;
      if (now?.ok) setState(now.data);
      setStands(obstacle());
    })();
    return () => {
      left = true;
    };
  }, [app, organisationId, userId, publicKey]);

  async function act(work: () => Promise<{ ok: boolean; message?: string | null }>, done: string) {
    setBusy(true);
    setError(null);
    setSaid(null);
    const result = await work();
    const endpoint = await alertsHere(app, userId, publicKey);
    const now = await alertsCall<AlertsState>(app, me, "state", { endpoint });
    if (now.ok) setState(now.data);
    else setState((before) => ({ ...before, here: endpoint !== null }));
    setStands(obstacle());
    setBusy(false);
    if (result.ok) setSaid(done);
    else setError(result.message ?? null);
  }

  const others = state.devices - (state.here ? 1 : 0);
  return (
    <div className="flex max-w-2xl flex-col gap-5" data-testid="phone-alerts">
      {stands === null ? (
        <span aria-hidden className="h-11 w-56 rounded-lg bg-surface" />
      ) : state.here && stands === "none" ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-4">
          <p className="m-0 text-[15px] font-semibold" data-testid="alerts-on">
            Alerts are on for this device.
          </p>
          <Button
            variant="outline"
            className="h-11"
            disabled={busy}
            onClick={() => void act(() => turnOffAlerts(app, me, false), "Alerts are off here.")}
          >
            Turn off
          </Button>
        </div>
      ) : !chat && !brief ? null : stands === "none" ? (
        <Button
          className="h-12 w-full text-base sm:w-fit sm:px-6"
          disabled={busy}
          data-testid="alerts-turn-on"
          onClick={() => void act(() => turnOnAlerts(app, me, publicKey), "Alerts are on.")}
        >
          {busy ? "Turning on…" : "Turn on alerts on this device"}
        </Button>
      ) : (
        <InTheWay what={stands} />
      )}
      {/* On and off show in the box above; a screen reader hears them here. */}
      <p role="status" className={said === SAVED ? "m-0 text-sm font-medium" : "sr-only"}>
        {said}
      </p>
      <FormAlert message={error ?? undefined} />
      {others > 0 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <span data-testid="alerts-elsewhere">
            {others === 1 ? "On for 1 other device." : `On for ${others} other devices.`}
          </span>
          <Button
            variant="outline"
            className="h-11"
            disabled={busy}
            onClick={() =>
              void act(() => turnOffAlerts(app, me, true), "Alerts are off on every device.")
            }
          >
            Turn off everywhere
          </Button>
        </div>
      ) : null}
      {state.devices > 0 ? (
        <Choices
          key={`${state.showNames}${state.brief}${state.from}${state.to}${state.days.join("")}`}
          state={state}
          busy={busy}
          onSave={(chosen) => void act(() => alertsCall(app, me, "choose", chosen), SAVED)}
        />
      ) : null}
      <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-sm text-fg-muted">
        {chat ? (
          <>
            <li>An alert says who wrote, never what they wrote.</li>
            <li>You get 1 alert for a chat until you read it.</li>
          </>
        ) : (
          <li>
            If you get Chat later, its alerts come here too, on every device with alerts on. They
            show who wrote unless you untick Show who wrote.
          </li>
        )}
        {state.manager ? null : (
          <li>
            {
              "Alerts come from 30 minutes before your shift until 30 minutes after it, and while you're clocked in. If you have no shifts on the rota, they come in your company's working hours."
            }
          </li>
        )}
        {chat ? (
          <li>
            A manager can mark a message Urgent. That can ring at any time, at most 3 times a day
            outside your hours. It is not an emergency alarm.
          </li>
        ) : null}
        <li>
          {state.manager
            ? "Signing out signs you out everywhere, and turns alerts off on all your devices."
            : "Signing out turns alerts off on this device."}
        </li>
      </ul>
    </div>
  );
}

function InTheWay({ what }: { what: Obstacle }) {
  return (
    <div
      className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-4 text-[15px]"
      data-testid={`alerts-${what}`}
    >
      {what === "home_screen" ? (
        <>
          <p className="m-0 font-semibold">On an iPhone, add the app to your home screen first.</p>
          <ol className="m-0 flex list-decimal flex-col gap-1.5 pl-5">
            <li>In Safari, press Share, then Add to Home Screen.</li>
            <li>Open Metalira Ops from your home screen and sign in.</li>
            <li>Come back to this page and turn alerts on.</li>
          </ol>
          <p className="m-0 text-sm text-fg-muted">This needs iOS 16.4 or newer.</p>
        </>
      ) : what === "blocked" ? (
        <>
          <p className="m-0 font-semibold">Alerts are blocked for Metalira Ops on this device.</p>
          <p className="m-0">Only you can allow them again, in the device&apos;s own settings:</p>
          <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5">
            <li>
              In a browser: press the icon beside the web address, open the site&apos;s settings and
              set Notifications to Allow.
            </li>
            <li>On an iPhone: Settings, Notifications, Metalira Ops, Allow Notifications.</li>
          </ul>
          <p className="m-0">Then open this page again.</p>
        </>
      ) : (
        <p className="m-0">
          This browser can&apos;t show alerts. Try Chrome, Edge, Firefox or Safari, up to date and
          not in a private window.
        </p>
      )}
    </div>
  );
}

type Chosen = {
  showNames: boolean;
  brief?: boolean;
  hours?: { from: string; to: string; days: number[] };
};

function Choices({
  state,
  busy,
  onSave,
}: {
  state: AlertsState;
  busy: boolean;
  onSave: (chosen: Chosen) => void;
}) {
  const [showNames, setShowNames] = useState(state.showNames);
  const [brief, setBrief] = useState(state.brief);
  const [from, setFrom] = useState(state.from);
  const [to, setTo] = useState(state.to);
  const [days, setDays] = useState(state.days);
  const hours = !state.manager
    ? null
    : days.length === 0
      ? "Choose at least 1 day."
      : from === to
        ? "Alerts come at any time on these days."
        : from > to
          ? `Alerts come from ${from} until ${to} the next morning.`
          : `Alerts come from ${from} to ${to}. What comes in outside these hours waits in Chat.`;
  return (
    <form
      className="flex flex-col gap-4 border-t border-line pt-5"
      onSubmit={(event) => {
        event.preventDefault();
        onSave({
          showNames,
          ...(state.hasBrief ? { brief } : {}),
          ...(state.manager ? { hours: { from, to, days } } : {}),
        });
      }}
    >
      <label className="flex min-h-11 items-start gap-3 text-[15px]">
        <input
          data-kept
          type="checkbox"
          checked={showNames}
          onChange={(event) => setShowNames(event.target.checked)}
          className="mt-0.5 size-5 shrink-0 accent-foreground"
          data-testid="alerts-names"
        />
        <span className="flex flex-col gap-0.5">
          <span className="font-semibold">Show who wrote</span>
          <span className="text-sm text-fg-muted">
            {showNames
              ? "“Ngozi Eze sent you a message”. Anyone who sees your screen can read it."
              : "“You have a new message”, with no name and no group."}
          </span>
        </span>
      </label>
      {state.hasBrief ? (
        <label className="flex min-h-11 items-start gap-3 text-[15px]">
          <input
            data-kept
            type="checkbox"
            checked={brief}
            onChange={(event) => setBrief(event.target.checked)}
            className="mt-0.5 size-5 shrink-0 accent-foreground"
            data-testid="alerts-brief"
          />
          <span className="flex flex-col gap-0.5">
            <span className="font-semibold">Tell me when my morning brief is ready</span>
            <span className="text-sm text-fg-muted">
              {state.manager
                ? "Once a day, inside your hours. It never says what is in the brief."
                : "Once a day, from 30 minutes before you start. It never says what is in the brief."}
            </span>
          </span>
        </label>
      ) : null}
      {state.manager ? (
        <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <legend className="mb-2 p-0 text-[15px] font-semibold">Your hours</legend>
          <div className="flex flex-wrap gap-3">
            <label className="flex flex-col gap-1 text-sm">
              From
              <input
                data-kept
                type="time"
                required
                value={from}
                onChange={(event) => setFrom(event.target.value)}
                className={FIELD}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              To
              <input
                data-kept
                type="time"
                required
                value={to}
                onChange={(event) => setTo(event.target.value)}
                className={FIELD}
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Days">
            {DAYS.map((label, i) => {
              const day = i + 1;
              const on = days.includes(day);
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={on}
                  aria-label={DAY_NAMES[i]}
                  onClick={() =>
                    setDays(on ? days.filter((d) => d !== day) : [...days, day].sort())
                  }
                  className={cn(
                    "h-11 min-w-11 rounded-lg border px-2.5 text-sm font-medium",
                    on
                      ? "border-foreground bg-foreground text-background"
                      : "border-line bg-background text-foreground hover:bg-surface",
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <p className="m-0 text-sm text-fg-muted">{hours}</p>
        </fieldset>
      ) : null}
      <Button
        type="submit"
        variant="outline"
        className="h-11 w-fit"
        disabled={busy || (state.manager && days.length === 0)}
      >
        Save
      </Button>
    </form>
  );
}
