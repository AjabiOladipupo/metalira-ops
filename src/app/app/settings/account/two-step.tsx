import Link from "next/link";

import { ConfirmEmailFirst } from "@/app/_two-step/confirm-email-first";
import { MAX_DEVICES, TWO_STEP_TEXT, type TwoStepState } from "@/lib/auth/two-step";
import { formatDate, lagosToday } from "@/lib/dates";
import type { Device } from "@/server/identity/two-step";

import { RemoveDeviceForm, SetUpDevicePanel, TurnOffForm, TurnOnForm } from "./two-step-forms";

/** Settings > Your account: the person's own two-step sign-in (slice 2.6a). */
export function TwoStepSection({
  state,
  devices,
  email,
}: {
  state: TwoStepState;
  /** Finished phone apps, or null when they couldn't be read. */
  devices: Device[] | null;
  email: string;
}) {
  const due = state.dueAt ? formatDate(lagosToday(new Date(state.dueAt))) : null;
  return (
    <section
      id="two-step"
      aria-labelledby="two-step-title"
      className="mb-8 flex scroll-mt-24 flex-col gap-4"
      data-testid="two-step-section"
    >
      <div className="flex flex-col gap-1">
        <h2 id="two-step-title" className="m-0 type-h2">
          Two-step sign-in
        </h2>
        <p className="m-0 max-w-2xl text-sm text-fg-muted">
          {state.on
            ? "On. After your password, Google or an email link, you type a 6-digit code from an app on your phone."
            : "Off. Turn it on and a stolen password alone no longer opens the app: after it, you type a 6-digit code from an app on your phone. It is free, and works with no network on the phone."}
        </p>
        {!state.on && due ? (
          <p className="m-0 max-w-2xl text-sm font-medium">
            {`Your company asks for it from ${due}. After that, the app opens only once it is set up.`}
          </p>
        ) : !state.on && state.seesPay ? (
          <p className="m-0 max-w-2xl text-sm font-medium">
            Recommended for you, because you see pay and bank details.
          </p>
        ) : null}
      </div>
      {state.mode === "tryout" ? (
        <p className="m-0 max-w-2xl rounded-lg border border-line bg-surface p-3 text-sm">
          {TWO_STEP_TEXT.tryOut}
        </p>
      ) : null}
      {state.metaliraAdmin ? (
        <p className="m-0 max-w-2xl text-sm" data-testid="two-step-admin-note">
          {TWO_STEP_TEXT.admin}
        </p>
      ) : null}
      {devices === null ? (
        <p className="m-0 text-sm">
          We couldn&apos;t read your phone apps just now. Reload the page.
        </p>
      ) : state.on ? (
        <>
          <ul className="m-0 flex max-w-2xl list-none flex-col gap-2 p-0">
            {devices.map((device) => (
              <li
                key={device.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-line p-3 text-sm"
              >
                <span className="flex flex-col">
                  <span className="font-medium">{device.name}</span>
                  <span className="text-fg-muted">
                    {`Added ${formatDate(lagosToday(new Date(device.addedAt)))}`}
                  </span>
                </span>
                {devices.length > 1 && !state.metaliraAdmin ? (
                  <RemoveDeviceForm factorId={device.id} name={device.name} />
                ) : null}
              </li>
            ))}
          </ul>
          {devices.length === 1 ? (
            <p className="m-0 max-w-2xl text-sm font-medium" data-testid="two-step-spare-advice">
              Add a spare: another phone, a tablet, or a second code app. If this phone is lost and
              there is no spare, an owner has to reset it for you.
            </p>
          ) : null}
          <p className="m-0 max-w-2xl text-sm text-fg-muted">
            We email you when a phone app is added or removed. For 14 days after, this login
            can&apos;t change the company&apos;s bank account alone. A spare added within the hour
            of turning this on doesn&apos;t count.
          </p>
          {devices.length < MAX_DEVICES ? (
            <SetUpDevicePanel start="Add a spare phone app" finish="Add this phone app" />
          ) : null}
          {state.required ? (
            <p className="m-0 max-w-2xl text-sm text-fg-muted">
              Your company requires it, so it can&apos;t be turned off. An owner can change that in{" "}
              <Link href="/app/settings/team" className="underline">
                Settings, Team
              </Link>
              .
            </p>
          ) : (
            <TurnOffForm />
          )}
        </>
      ) : (
        <>
          <p className="m-0 max-w-2xl text-sm text-fg-muted">
            Turning it on signs you out on your other phones and computers. Sign in there again,
            with a code.
          </p>
          <ConfirmEmailFirst needed={state.mode === "live" && !state.emailConfirmed} email={email}>
            {/* Somebody else's could be there: only a Metalira admin's is used as it is. */}
            {devices.length > 0 && state.metaliraAdmin ? (
              <TurnOnForm />
            ) : (
              <SetUpDevicePanel start="Set up my phone" finish="Turn on" />
            )}
          </ConfirmEmailFirst>
        </>
      )}
    </section>
  );
}
