import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { createServerSupabase } from "@/lib/supabase/server";
import { TABLET_MESSAGES, type TabletReason } from "@/lib/tablet/shared";
import { pageSay } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";
import { SELFIE_READERS } from "@/server/workforce/punch-selfie-link";
import {
  loadTablets,
  TABLET_MANAGERS,
  TABLET_SWITCHERS,
  type TabletEvent,
} from "@/server/tablet/manage";

import { RouteGate } from "../../_shell/slots";
import { AddTabletForm, PhotoLink, SwitchOffForm, TabletSwitchForm } from "./forms";

export const metadata: Metadata = { title: "Clock-in tablets" };

const PATH = "/app/settings/tablets";

const REFUSED: Record<string, string> = {
  wrong_pin: "Wrong staff ID or PIN",
  held: "PIN sign-in held",
  locked: "Locked after wrong PINs",
  limit_reached: "Limit reached: more refusals today are not listed",
  not_here: "Not working there then",
  left: "Has left the company",
  attendance_off: "Clocking in is off for them",
  no_login: "No PIN yet",
  refused: "Not recorded",
};

async function Tablets() {
  const active = (await getPageSession())?.active;
  if (!active) redirect(NO_ACCESS_PATH);
  const data = await loadTablets(await createServerSupabase(), active.organisationId);
  const say = await pageSay();
  const canSwitch = hasAnyPack(active.access, TABLET_SWITCHERS);
  const seesPhotos = hasAnyPack(active.access, SELFIE_READERS);
  const canManage = hasAnyPack(active.access, TABLET_MANAGERS);
  const when = (iso: string) =>
    new Date(iso).toLocaleString("en-GB", {
      timeZone: data.timeZone,
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  const events = (items: TabletEvent[], label: (e: TabletEvent) => string) => (
    <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
      {items.map((e, i) => (
        <li key={i} className="flex flex-wrap items-center gap-x-3 py-2 text-sm">
          <span className="font-medium">{e.who}</span>
          <span>{label(e)}</span>
          <span className="text-fg-muted">
            {when(e.at)}, {e.tablet}
          </span>
          {e.punchId && e.hasPhoto && seesPhotos ? <PhotoLink punchId={e.punchId} /> : null}
        </li>
      ))}
    </ul>
  );
  return (
    <>
      {canSwitch ? (
        <TabletSwitchForm enabled={data.enabled} />
      ) : (
        <p className="m-0 text-sm">
          Tablet clock-in is {data.enabled ? "on" : "off"}. An owner or admin changes it.
        </p>
      )}
      <p className="m-0 max-w-xl text-sm text-fg-muted">
        {say(
          "A tablet belongs to one {site}. People type their staff ID and PIN, and a photo is taken when they clock in. A PIN can be shared, so look at the photos. People set their PIN with the invite link on any phone or computer.",
        )}
      </p>

      {data.enabled && canManage ? (
        <section className="flex flex-col gap-3">
          <h2 className="m-0 font-display text-lg font-bold">Add a tablet</h2>
          {data.sites.length === 0 ? (
            <p className="m-0 text-sm">{say("Add a {site} first.")}</p>
          ) : (
            <AddTabletForm sites={data.sites} />
          )}
        </section>
      ) : null}

      <section className="flex flex-col gap-2">
        <h2 className="m-0 font-display text-lg font-bold">Tablets</h2>
        {data.tablets.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">No tablets yet.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {data.tablets.map((t) => (
              <li key={t.id} data-testid="tablet-row" className="flex flex-col py-2 text-sm">
                <span className="font-medium">
                  {t.name}, {t.siteName}
                </span>
                <span className="text-fg-muted">
                  {t.switchedOffAt
                    ? `Switched off ${when(t.switchedOffAt)}`
                    : t.registeredAt
                      ? `In use. Last seen ${t.lastSeenAt ? when(t.lastSeenAt) : "never"}`
                      : "Waiting for its code to be typed in"}
                </span>
                {!t.switchedOffAt && canManage ? (
                  <SwitchOffForm deviceId={t.id} name={t.name} />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.punches.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="m-0 font-display text-lg font-bold">Latest tablet clock-ins</h2>
          {events(data.punches, (e) => (e.what === "out" ? "Clocked out" : "Clocked in"))}
        </section>
      ) : null}
      {data.refusals.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="m-0 font-display text-lg font-bold">Not recorded</h2>
          {events(
            data.refusals,
            (e) => REFUSED[e.what] ?? TABLET_MESSAGES[e.what as TabletReason] ?? "Not recorded",
          )}
        </section>
      ) : null}
    </>
  );
}

/** Settings > Clock-in tablets (slice 3.4). */
export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-5">
        <PageHeader
          back={{ href: "/app/settings", label: "Settings" }}
          eyebrow="Settings"
          title="Clock-in tablets"
          description="One tablet at the gate for people without a smartphone."
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Tablets />
        </Suspense>
      </div>
    </RouteGate>
  );
}
