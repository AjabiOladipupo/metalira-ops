"use client";

import { InWords } from "@/components/words";
import { useSay } from "@/components/words";
import { useActionState, useState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { APP_AREAS, AREA_LABELS, type AppArea } from "@/lib/access";
import { areaOpenedBy } from "@/lib/nav";
import { ROLE_LABELS } from "@/lib/roles";
import {
  CUSTOM_ROLE_CAP,
  CUSTOM_ROLE_PACK_HINTS,
  CUSTOM_ROLE_PACKS,
  customRolePackList,
  OWNER_ONLY_PACKS,
  type CustomRolePack,
} from "@/lib/team";
import type { CustomRoleRow } from "@/server/identity/custom-roles";
import {
  archiveCustomRoleAction,
  createCustomRoleAction,
  updateCustomRoleAction,
} from "@/server/identity/team-actions";
import type { TeamActionState } from "@/server/identity/team-state";
import { plural } from "@/lib/worker-invites";

/**
 * Settings, Team: the company's own roles (slice CR.3). Owners and super admins see this; only
 * an owner ticks Admin, HR or Finance on (owner decision 2, 3 Dec 2026). The database checks
 * every rule again.
 */

const ROW =
  "flex flex-col gap-3 border-t border-line py-4 first:border-t-0 lg:grid lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1.4fr)_minmax(0,2fr)] lg:items-start lg:gap-6";

const isOwnerOnlyPack = (p: CustomRolePack) => (OWNER_ONLY_PACKS as readonly string[]).includes(p);

function Outcome({ state }: { state: TeamActionState }) {
  if (!state) return null;
  if (!state.ok) return <FormAlert message={state.formError ?? "That was not saved."} />;
  return (
    <p role="status" className="m-0 text-sm text-fg-muted">
      {state.message}
    </p>
  );
}

/** The pack tick boxes. Packs the viewer may not add stay as they are, with the reason. */
function PackChoices({
  idPrefix,
  current,
  isOwner,
  error,
}: {
  idPrefix: string;
  current: readonly CustomRolePack[];
  isOwner: boolean;
  error?: string;
}) {
  const locked = !isOwner;
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-1 text-[13px] font-medium">What the role can do</legend>
      {CUSTOM_ROLE_PACKS.map((pack) => {
        const held = current.includes(pack);
        // A super admin can take Admin, HR or Finance off, never put it on.
        const disabled = locked && isOwnerOnlyPack(pack) && !held;
        const id = `${idPrefix}-${pack}`;
        return (
          <div key={pack} className="flex items-start gap-2 text-sm">
            <input
              id={id}
              type="checkbox"
              name="packs"
              value={pack}
              defaultChecked={held}
              disabled={disabled}
              aria-describedby={`${id}-hint`}
              className="mt-0.5 size-4 shrink-0 accent-foreground"
            />
            <span className="flex flex-col">
              <label htmlFor={id} className="font-medium">
                {ROLE_LABELS[pack]}
              </label>
              <span id={`${id}-hint`} className="text-xs text-fg-muted">
                <InWords text={CUSTOM_ROLE_PACK_HINTS[pack]} />
                {disabled ? " Only an owner can add this." : ""}
              </span>
            </span>
          </div>
        );
      })}
      {error ? <p className="m-0 text-xs font-medium">{error}</p> : null}
    </fieldset>
  );
}

/**
 * The parts of the app the role shows (CR.4). Every part is ticked for a new role; untick one to
 * hide it. A part none of the ticked packs opens says so: showing it adds nothing.
 */
function AreaChoices({
  idPrefix,
  current,
  packs,
  error,
}: {
  idPrefix: string;
  current: readonly AppArea[];
  packs: readonly string[];
  error?: string;
}) {
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-1 text-[13px] font-medium">Parts of the app it shows</legend>
      <p className="m-0 text-xs text-fg-muted">
        Untick a part to hide it from everyone with this role. Hiding never adds anything; what they
        can do still comes from the ticks above.
      </p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {APP_AREAS.map((area) => {
          const id = `${idPrefix}-area-${area}`;
          const opened = areaOpenedBy(area).some((r) => packs.includes(r));
          return (
            <div key={area} className="flex items-start gap-2 text-sm">
              <input
                id={id}
                type="checkbox"
                name="areas"
                value={area}
                defaultChecked={current.includes(area)}
                aria-describedby={opened ? undefined : `${id}-hint`}
                className="mt-0.5 size-4 shrink-0 accent-foreground"
              />
              <span className="flex flex-col">
                <label htmlFor={id} className="font-medium">
                  {AREA_LABELS[area]}
                </label>
                {opened ? null : (
                  <span id={`${id}-hint`} className="text-xs text-fg-muted">
                    Not opened by these ticks.
                  </span>
                )}
              </span>
            </div>
          );
        })}
      </div>
      {error ? <p className="m-0 text-xs font-medium">{error}</p> : null}
    </fieldset>
  );
}

/**
 * The role's "Ask Lira" switch (CR.5), on for a new role. With it on, and Lira on for the
 * company, holders ask Lira about the parts of the app the role shows, with what its ticks allow.
 */
function LiraChoice({ idPrefix, current }: { idPrefix: string; current: boolean }) {
  const id = `${idPrefix}-lira`;
  return (
    <div className="flex items-start gap-2 text-sm">
      <input
        id={id}
        type="checkbox"
        role="switch"
        name="liraEnabled"
        value="on"
        defaultChecked={current}
        aria-describedby={`${id}-hint`}
        data-testid="custom-role-lira"
        className="mt-0.5 size-4 shrink-0 accent-foreground"
      />
      <span className="flex flex-col">
        <label htmlFor={id} className="font-medium">
          Ask Lira
        </label>
        <span id={`${id}-hint`} className="text-xs text-fg-muted">
          People with this role can ask Lira about the parts of the app it shows, while Lira is on
          for the company. Lira never approves, releases payroll or moves money.
        </span>
      </span>
    </div>
  );
}

/** The packs ticked in `form` now, so the area list can say which parts they open. */
function tickedPacks(form: HTMLFormElement): string[] {
  return new FormData(form).getAll("packs").map(String);
}

/** "Hides Payroll and Revenue" or "Shows every part": a role's areas on its row. */
function hiddenAreasLine(areas: readonly AppArea[]): string {
  const hidden = APP_AREAS.filter((a) => !areas.includes(a)).map((a) => AREA_LABELS[a]);
  if (hidden.length === 0) return "Shows every part of the app.";
  const list =
    hidden.length === 1
      ? hidden[0]
      : `${hidden.slice(0, -1).join(", ")} and ${hidden[hidden.length - 1]}`;
  return `Hides ${list}.`;
}

/** Create a role: a name and at least one pack. */
export function CreateCustomRoleForm({ isOwner, count }: { isOwner: boolean; count: number }) {
  const say = useSay();
  const [state, action] = useActionState(createCustomRoleAction, null);
  const [packs, setPacks] = useState<string[]>([]);
  const failed = state && !state.ok ? state : null;
  const full = count >= CUSTOM_ROLE_CAP;
  if (full) {
    return (
      <p className="m-0 text-sm text-fg-muted">
        {CUSTOM_ROLE_CAP} of {CUSTOM_ROLE_CAP} roles in use. Archive one nobody holds to add
        another.
      </p>
    );
  }
  return (
    <form
      key={state?.ok ? state.message : "create-role"}
      action={action}
      noValidate
      aria-label="Create a role"
      onChange={(e) => setPacks(tickedPacks(e.currentTarget))}
      className="flex flex-col gap-4 rounded-xl bg-surface p-4 sm:p-5"
    >
      <Field
        label="Role name"
        name="name"
        autoComplete="off"
        maxLength={60}
        placeholder={say("{Site} supervisor")}
        required
        defaultValue={failed?.values?.name ?? ""}
        error={failed?.fieldErrors?.name}
      />
      <PackChoices
        idPrefix="new-role"
        current={[]}
        isOwner={isOwner}
        error={failed?.fieldErrors?.packs}
      />
      <AreaChoices
        idPrefix="new-role"
        current={APP_AREAS}
        packs={packs}
        error={failed?.fieldErrors?.areas}
      />
      <LiraChoice idPrefix="new-role" current />
      <FormAlert message={failed?.formError} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Creating…" className="w-auto px-5">
          Create role
        </SubmitButton>
        {state?.ok ? (
          <p role="status" className="m-0 text-sm text-fg-muted">
            {state.message}
          </p>
        ) : null}
      </div>
    </form>
  );
}

/** Waiting bank changes nobody else could approve if the role hid People or Settings. */
export interface StrandedIfHidden {
  people: number;
  settings: number;
  /** Owners and super admins left for HR's decision on leave; null when somebody else decides too. */
  leave: number | null;
}

function EditCustomRoleForm({
  role,
  isOwner,
  awaitingConfirmation,
  strandedIfHidden,
  onDone,
}: {
  role: CustomRoleRow;
  isOwner: boolean;
  awaitingConfirmation: readonly string[];
  strandedIfHidden: StrandedIfHidden;
  onDone: () => void;
}) {
  const say = useSay();
  const [state, action] = useActionState(updateCustomRoleAction, null);
  const [packs, setPacks] = useState<string[]>(role.packs);
  const failed = state && !state.ok ? state : null;
  return (
    <form
      action={action}
      noValidate
      aria-label={`Edit ${role.name}`}
      onChange={(e) => setPacks(tickedPacks(e.currentTarget))}
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="customRoleId" value={role.id} />
      <Field
        label="Role name"
        name="name"
        autoComplete="off"
        maxLength={60}
        required
        defaultValue={failed?.values?.name ?? role.name}
        error={failed?.fieldErrors?.name}
      />
      <PackChoices
        idPrefix={`role-${role.id}`}
        current={role.packs}
        isOwner={isOwner}
        error={failed?.fieldErrors?.packs}
      />
      <AreaChoices
        idPrefix={`role-${role.id}`}
        current={role.areas}
        packs={packs}
        error={failed?.fieldErrors?.areas}
      />
      <LiraChoice idPrefix={`role-${role.id}`} current={role.liraEnabled} />
      {strandedIfHidden.people > 0 ||
      strandedIfHidden.settings > 0 ||
      strandedIfHidden.leave !== null ? (
        // CR.4 (money review M1): a warning, not a refusal.
        <div data-testid="custom-role-stranded" className="m-0 text-xs text-fg-muted">
          {strandedIfHidden.people > 0 ? (
            <p className="m-0">
              Hiding People leaves{" "}
              {plural(strandedIfHidden.people, say("{worker|adj} bank change"))} with no one else to
              approve {strandedIfHidden.people === 1 ? "it" : "them"}.
            </p>
          ) : null}
          {strandedIfHidden.settings > 0 ? (
            <p className="m-0">
              Hiding Settings leaves the company bank account change with no one else to approve it.
            </p>
          ) : null}
          {strandedIfHidden.leave !== null ? (
            <p className="m-0">
              {strandedIfHidden.leave > 1
                ? "Without Leave, this role decides only its own team's leave. Nobody else in HR is left for everyone else's, so an owner or super admin decides it."
                : "Without Leave, this role decides only its own team's leave. Nobody else in HR is left for everyone else's, so the owner decides it, and nobody could decide the owner's own."}
            </p>
          ) : null}
        </div>
      ) : null}
      {role.holders > 0 ? (
        <p className="m-0 text-xs text-fg-muted">
          {plural(role.holders, "person", "people")} with this role get the change at once.
        </p>
      ) : null}
      {awaitingConfirmation.length > 0 ? (
        // Security review L3 (CR.3): saving the role never confirms anyone's HR or Finance.
        <div data-testid="custom-role-awaiting" className="m-0 text-xs text-fg-muted">
          <p className="m-0">
            {plural(awaitingConfirmation.length, "person", "people")} with this role still need an
            owner to confirm their HR or Finance access before they can approve payroll or bank
            changes. Saving the role doesn&apos;t confirm it; confirm each person in the team list.
          </p>
          <ul className="m-0 mt-1 list-disc pl-5">
            {awaitingConfirmation.map((name, i) => (
              <li key={`${name}-${i}`}>{name}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <FormAlert message={failed?.formError} />
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton pendingLabel="Saving…" className="w-auto px-4">
          Save role
        </SubmitButton>
        <Button type="button" variant="outline" className="h-11 rounded-lg" onClick={onDone}>
          Close
        </Button>
      </div>
      {state?.ok ? (
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

function ArchiveForm({ role }: { role: CustomRoleRow }) {
  const [state, action] = useActionState(archiveCustomRoleAction, null);
  const [confirming, setConfirming] = useState(false);
  if (role.holders > 0) {
    return (
      <p className="m-0 text-sm text-fg-muted">
        Give {plural(role.holders, "person", "people")} another role before archiving it.
      </p>
    );
  }
  if (!confirming) {
    return (
      <div className="flex flex-col gap-2">
        <Button
          type="button"
          variant="outline"
          className="h-11 self-start rounded-lg"
          onClick={() => setConfirming(true)}
        >
          Archive
        </Button>
        <Outcome state={state} />
      </div>
    );
  }
  return (
    <form action={action} aria-label={`Archive ${role.name}`} className="flex flex-col gap-2">
      <input type="hidden" name="customRoleId" value={role.id} />
      <p className="m-0 text-sm">
        Archive {role.name}?
        {role.pendingInvites > 0
          ? ` ${plural(role.pendingInvites, "pending invite")} with it will be cancelled.`
          : " Nobody can be given it after this."}
      </p>
      <div className="flex flex-wrap gap-2">
        <SubmitButton pendingLabel="Archiving…" className="w-auto px-4">
          Yes, archive
        </SubmitButton>
        <Button
          type="button"
          variant="outline"
          className="h-11 rounded-lg"
          onClick={() => setConfirming(false)}
        >
          Keep
        </Button>
      </div>
      <Outcome state={state} />
    </form>
  );
}

/** One custom role: its name and packs, who holds it, and edit or archive. */
export function CustomRoleRowView({
  role,
  isOwner,
  awaitingConfirmation = [],
  strandedIfHidden = { people: 0, settings: 0, leave: null },
}: {
  role: CustomRoleRow;
  isOwner: boolean;
  /** Holders whose HR or Finance still waits for an owner's confirmation (review L3). */
  awaitingConfirmation?: readonly string[];
  /** Waiting bank changes left without an approver if this role hid the part (CR.4). */
  strandedIfHidden?: StrandedIfHidden;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <li aria-label={role.name} data-testid="custom-role" className={ROW}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-[15px] font-semibold">{role.name}</span>
        <span className="text-sm text-fg-muted">
          {plural(role.holders, "person", "people")}
          {role.pendingInvites > 0 ? ` · ${plural(role.pendingInvites, "pending invite")}` : ""}
        </span>
      </div>
      <div className="flex flex-col gap-0.5 text-sm">
        <span data-testid="custom-role-packs">{customRolePackList(role.packs)}</span>
        <span className="text-fg-muted" data-testid="custom-role-areas">
          {hiddenAreasLine(role.areas)}
        </span>
        <span className="text-fg-muted" data-testid="custom-role-lira-state">
          {role.liraEnabled ? "Can ask Lira." : "Lira is off for this role."}
        </span>
      </div>
      {editing ? (
        <EditCustomRoleForm
          role={role}
          isOwner={isOwner}
          awaitingConfirmation={awaitingConfirmation}
          strandedIfHidden={strandedIfHidden}
          onDone={() => setEditing(false)}
        />
      ) : (
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:gap-4">
          <Button
            type="button"
            variant="outline"
            className="h-11 self-start rounded-lg"
            onClick={() => setEditing(true)}
          >
            Edit
          </Button>
          <ArchiveForm role={role} />
        </div>
      )}
    </li>
  );
}
