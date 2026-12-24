"use client";

import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { READY_STAFF_PARTS, type StaffPartId, type StaffParts } from "@/lib/staff-parts";
import { setStaffPartAction } from "@/server/identity/staff-parts-actions";

/**
 * Settings > App and features > Personal files (slice 2.1): each part on or off, one at a time. Off until an
 * owner or an admin turns it on. Turning one off asks first.
 */
export function StaffPartsForm({
  parts,
  canSwitch,
  locked,
  peopleOn,
}: {
  parts: StaffParts;
  canSwitch: boolean;
  /** Parts Metalira support took away. */
  locked: readonly string[];
  peopleOn: boolean;
}) {
  const [now, setNow] = useState(parts);
  const [asking, setAsking] = useState<StaffPartId | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save(id: StaffPartId, name: string, on: boolean) {
    setAsking(null);
    setError(undefined);
    setSaved(null);
    startTransition(async () => {
      const result = await setStaffPartAction({ part: id, on });
      if (result.ok) {
        setNow((current) => ({ ...current, [id]: on }));
        setSaved(`${name}: ${on ? "on" : "off"}.`);
      } else setError(result.message);
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {READY_STAFF_PARTS.map((p) => {
          const taken = locked.includes(p.id);
          return (
            <li key={p.id} className="flex flex-col gap-3 rounded-xl border border-line p-4">
              <label className="flex cursor-pointer items-start gap-3">
                <input
                  data-kept
                  type="checkbox"
                  checked={now[p.id]}
                  disabled={!canSwitch || pending || taken || !peopleOn}
                  onChange={(e) => (e.target.checked ? save(p.id, p.name, true) : setAsking(p.id))}
                  className="mt-0.5 size-[18px] shrink-0 accent-foreground"
                  data-testid={`staff-part-${p.id}`}
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-base font-semibold">{p.name}</span>
                  <span className="text-sm text-fg-muted">{p.body}</span>
                  {taken ? (
                    <span className="text-sm font-medium">
                      Turned off by Metalira support. Contact support to turn it back on.
                    </span>
                  ) : null}
                </span>
              </label>
              {asking === p.id ? (
                <div
                  role="alertdialog"
                  aria-label={`Turn ${p.name} off`}
                  className="flex flex-col gap-3 rounded-xl bg-surface p-4"
                >
                  <p className="m-0 text-sm">
                    {p.name} leaves the menu, Home, emails and the phone app for everyone. Nothing
                    is deleted, and turning it back on shows everything again.
                  </p>
                  <div className="flex flex-wrap gap-3">
                    <Button type="button" onClick={() => save(p.id, p.name, false)}>
                      Turn {p.name} off
                    </Button>
                    <Button type="button" variant="outline" onClick={() => setAsking(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className="m-0 text-sm text-fg-muted">
        Keep your own copy of signed papers. Our daily backup covers the app&apos;s records, not the
        files people upload, so a lost file can&apos;t be brought back from it. You can download
        every file in Settings, Data and export.
      </p>
      {peopleOn ? null : (
        <p className="m-0 text-sm font-medium">People is off. Turn it on in Modules first.</p>
      )}
      {canSwitch ? null : (
        <p className="m-0 text-sm text-fg-muted">Only an owner or an admin can change this.</p>
      )}
      <p role="status" className="m-0 text-sm font-medium" data-testid="staff-parts-saved">
        {saved}
      </p>
      <FormAlert message={error} />
    </div>
  );
}
