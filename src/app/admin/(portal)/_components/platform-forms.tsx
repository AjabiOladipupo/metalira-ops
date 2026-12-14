"use client";

import { useState } from "react";

import { Field, SelectField } from "@/components/form";
import { FEATURE_EFFECTS, FEATURE_LABELS, type PlatformFeature } from "@/lib/admin/features";
import {
  postAnnouncementAction,
  setFeatureAction,
  setMaintenanceAction,
  withdrawAnnouncementAction,
} from "@/server/admin/platform-actions";

import { ActionForm, HiddenButton, ReasonField } from "../customers/[id]/customer-actions";

/** Slice AP.4: the platform tools' forms. The database checks every rule again. */

const TEXTAREA =
  "min-h-24 rounded-lg border border-line bg-background px-3 py-2 text-[15px] font-normal";

export function AnnouncementForm({
  companies,
  defaultEnd,
}: {
  companies: { id: string; name: string }[];
  defaultEnd: string;
}) {
  const [audience, setAudience] = useState<"all" | "companies">("all");
  return (
    <ActionForm
      action={postAnnouncementAction}
      submit="Post the announcement"
      pending="Posting…"
      confirm="Post this announcement? Managers in the chosen companies see it from its start time."
      testId="admin-announcement-form"
    >
      <Field label="Title" name="title" required minLength={3} maxLength={80} autoComplete="off" />
      <label className="flex flex-col gap-1.5 text-[13px] font-medium">
        Message
        <textarea
          name="body"
          required
          minLength={1}
          maxLength={500}
          rows={3}
          className={TEXTAREA}
        />
        <span className="text-xs font-normal text-fg-muted">
          Up to 500 characters. Plain text: no links or ID numbers.
        </span>
      </label>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-3">
        <SelectField
          label="Level"
          name="level"
          defaultValue="info"
          options={[
            { value: "info", label: "Info" },
            { value: "warning", label: "Warning" },
          ]}
        />
        <SelectField
          label="Who sees it"
          name="audience"
          value={audience}
          onChange={(e) => setAudience(e.target.value === "companies" ? "companies" : "all")}
          options={[
            { value: "all", label: "Managers in every company" },
            { value: "companies", label: "Managers in chosen companies" },
          ]}
        />
        <Field label="Starts (Lagos time, empty for now)" name="startsAt" type="datetime-local" />
        <Field
          label="Ends (Lagos time)"
          name="endsAt"
          type="datetime-local"
          required
          defaultValue={defaultEnd}
        />
      </div>
      {audience === "companies" ? (
        <label className="flex flex-col gap-1.5 text-[13px] font-medium">
          Companies (up to 50)
          <select
            name="companies"
            multiple
            required
            size={Math.min(8, Math.max(3, companies.length))}
            className="rounded-lg border border-line bg-background px-2 py-1 text-[15px] font-normal"
          >
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </ActionForm>
  );
}

export function WithdrawAnnouncementButton({ id }: { id: string }) {
  return (
    <HiddenButton
      action={withdrawAnnouncementAction}
      fields={{ announcementId: id }}
      label="Withdraw"
      pendingLabel="Withdrawing…"
    />
  );
}

/** One feature's switch for a company, or for every company (no organisationId). */
export function FeatureSwitch({
  organisationId,
  feature,
  paused,
  scopeName,
}: {
  organisationId?: string;
  feature: PlatformFeature;
  paused: boolean;
  scopeName: string;
}) {
  const label = FEATURE_LABELS[feature];
  return (
    <ActionForm
      action={setFeatureAction}
      organisationId={organisationId}
      submit={paused ? `Resume ${label}` : `Pause ${label}`}
      pending={paused ? "Resuming…" : "Pausing…"}
      confirm={
        paused
          ? `Resume ${label} for ${scopeName}?`
          : `Pause ${label} for ${scopeName}? ${FEATURE_EFFECTS[feature]}`
      }
      testId={`admin-feature-${feature}`}
    >
      <input type="hidden" name="scope" value={organisationId ? "company" : "all"} />
      <input type="hidden" name="feature" value={feature} />
      <input type="hidden" name="paused" value={paused ? "false" : "true"} />
      <ReasonField />
    </ActionForm>
  );
}

export function MaintenanceForm({ active }: { active: boolean }) {
  return (
    <div className="flex flex-col gap-4">
      <ActionForm
        action={setMaintenanceAction}
        submit={active ? "Change the message" : "Turn the maintenance page on"}
        pending="Saving…"
        confirm={
          active
            ? "Change the message managers and workers see?"
            : "Turn the maintenance page on? Managers and workers can't use the app or sign in until it is off or its end time passes. The admin portal stays up."
        }
        testId="admin-maintenance-on"
      >
        <input type="hidden" name="active" value="true" />
        <Field
          label="Message"
          name="message"
          required
          minLength={3}
          maxLength={300}
          defaultValue="We're making Metalira Ops better. We'll be back shortly."
        />
        <Field label="Ends (Lagos time, optional)" name="endsAt" type="datetime-local" />
      </ActionForm>
      {active ? (
        <ActionForm
          action={setMaintenanceAction}
          submit="Turn the maintenance page off"
          pending="Saving…"
          testId="admin-maintenance-off"
        >
          <input type="hidden" name="active" value="false" />
        </ActionForm>
      ) : null}
    </div>
  );
}
