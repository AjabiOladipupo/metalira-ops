"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { useSay } from "@/components/words";
import { keepForm } from "@/lib/keep-form";
import { punchSelfieLinkAction } from "@/server/workforce/punch-actions";
import {
  addTabletAction,
  saveTabletSwitchAction,
  switchOffTabletAction,
} from "@/server/tablet/manage-actions";

const select = "h-11 rounded-lg border border-line bg-background px-3 text-base";

export function TabletSwitchForm({ enabled }: { enabled: boolean }) {
  const [state, action] = useActionState(saveTabletSwitchAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base font-semibold">
        <input
          type="checkbox"
          name="enabled"
          defaultChecked={enabled}
          className="size-[18px] accent-foreground"
        />
        Let people clock in on a shared tablet
      </label>
      <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
      {state?.ok ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : (
        <FormAlert message={state?.formError} />
      )}
    </form>
  );
}

export function AddTabletForm({ sites }: { sites: { id: string; name: string }[] }) {
  const say = useSay();
  const [state, action] = useActionState(addTabletAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm font-medium">
        {say("{Site}")}
        <select name="siteId" required defaultValue="" className={select}>
          <option value="" disabled>
            {say("Choose a {site}")}
          </option>
          {sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Tablet name
        <input name="name" required maxLength={60} placeholder="Gate tablet" className={select} />
      </label>
      <SubmitButton pendingLabel="Adding…">Add tablet</SubmitButton>
      {state?.ok ? (
        <div role="status" className="rounded-lg border border-line p-3">
          <p className="m-0 text-sm">
            Type this code on the tablet within 30 minutes. It works once.
          </p>
          <p data-testid="tablet-code" className="m-0 font-mono text-3xl font-bold tracking-widest">
            {state.message}
          </p>
          <p className="m-0 text-sm">
            On the tablet, open this app&apos;s address ending in <strong>/m/tablet</strong>.
          </p>
        </div>
      ) : (
        <FormAlert message={state?.formError ?? Object.values(state?.fieldErrors ?? {})[0]} />
      )}
    </form>
  );
}

export function SwitchOffForm({ deviceId, name }: { deviceId: string; name: string }) {
  const [state, action] = useActionState(switchOffTabletAction, null);
  return (
    <details>
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm underline">
        Switch off
      </summary>
      <form action={action} onReset={keepForm(state)} className="flex max-w-xs flex-col gap-2 pb-2">
        <input type="hidden" name="deviceId" value={deviceId} />
        <p className="m-0 text-sm text-fg-muted">
          {name} stops at once. Clock-ins still waiting on it are lost. To use it again, add it
          again.
        </p>
        <SubmitButton pendingLabel="Switching off…">Switch this tablet off</SubmitButton>
        <FormAlert message={state && !state.ok ? state.formError : undefined} />
      </form>
    </details>
  );
}

export function PhotoLink({ punchId }: { punchId: string }) {
  return (
    <button
      type="button"
      className="min-h-11 text-sm underline"
      onClick={async () => {
        const result = await punchSelfieLinkAction({ punchId });
        if (result.ok) window.open(result.url, "_blank", "noopener,noreferrer");
      }}
    >
      Open photo
    </button>
  );
}
