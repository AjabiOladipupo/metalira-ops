"use client";

import { useActionState, useState, useTransition } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { TWO_STEP_TEXT } from "@/lib/auth/two-step";
import { keepForm } from "@/lib/keep-form";
import {
  finishDeviceAction,
  startDeviceAction,
  type DeviceSetUp,
} from "@/server/identity/two-step-actions";

import { CodeField } from "./code-again-field";

/**
 * Slice 2.6a: sets a phone app up. The picture and the key come from Supabase Auth for this moment only;
 * the app never keeps them. On the phone itself there is nothing to scan with, so a link opens the phone app.
 */
export function SetUpDevice({
  start,
  finish,
  next,
}: {
  /** The button that starts it, for example "Set up my phone". */
  start: string;
  finish: string;
  /** Where to go after, for someone who has to set it up before the app opens. */
  next?: string;
}) {
  const [device, setDevice] = useState<DeviceSetUp | null>(null);
  const [failed, setFailed] = useState<string | undefined>();
  const [starting, begin] = useTransition();
  const [state, action] = useActionState(finishDeviceAction, null);

  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-[15px] font-medium">
        {state.message}
      </p>
    );
  }
  if (!device) {
    return (
      <div className="flex flex-col gap-3">
        <Button
          type="button"
          className="h-11 self-start rounded-lg px-5"
          disabled={starting}
          onClick={() =>
            begin(async () => {
              const made = await startDeviceAction();
              if ("error" in made) setFailed(made.error);
              else setDevice(made);
            })
          }
        >
          {starting ? "One moment…" : start}
        </Button>
        <FormAlert message={failed} />
      </div>
    );
  }
  return (
    <div className="flex max-w-md flex-col gap-5" data-testid="two-step-set-up">
      <ol className="m-0 flex list-decimal flex-col gap-4 pl-5 text-sm">
        <li>
          <span className="font-medium">
            Get a code app on your phone, if you don&apos;t have one.
          </span>{" "}
          <span className="text-fg-muted">{TWO_STEP_TEXT.apps}</span>
        </li>
        <li className="flex-col gap-3">
          <span className="font-medium">Add Metalira Ops to it.</span>{" "}
          <span className="text-fg-muted">
            In the code app, choose to add an account and point the camera at this picture.
          </span>
          <div className="mt-3 flex justify-center rounded-xl border border-line bg-white p-4">
            {/* An SVG data URL from Supabase Auth; next/image adds nothing here. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={device.qrCode}
              alt="Picture to scan with your code app"
              width={180}
              height={180}
              data-testid="two-step-qr"
            />
          </div>
          <p className="mt-3 mb-0 text-fg-muted">
            Reading this on that phone?{" "}
            <a href={device.link} className="font-medium text-foreground underline">
              Open the code app
            </a>
            , or copy this key into it:
          </p>
          <code
            className="mt-2 block rounded-lg bg-surface px-3 py-2 text-sm break-all select-all"
            data-testid="two-step-key"
          >
            {device.secret}
          </code>
        </li>
        <li className="font-medium">Type the 6-digit code it shows.</li>
      </ol>
      <form action={action} onReset={keepForm(state)} className="flex flex-col gap-4" noValidate>
        <input type="hidden" name="factorId" value={device.factorId} />
        {next !== undefined ? <input type="hidden" name="next" value={next} /> : null}
        <CodeField error={undefined} />
        <FormAlert message={state?.formError} />
        <SubmitButton pendingLabel="Checking…">{finish}</SubmitButton>
      </form>
    </div>
  );
}
