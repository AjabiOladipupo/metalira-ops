import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { StatusDot } from "@/components/status";
import { Button } from "@/components/ui/button";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { todayIn } from "@/lib/dates";
import {
  claimStatusLine,
  extraLine,
  OFFER_KIND_LABEL,
  shiftLine,
  type BoardOffer,
  type ExtraShift,
} from "@/lib/shift-swaps";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadRosterSettings, loadRosterSites } from "@/server/workforce/roster-data";
import { canSetShiftSwaps, extraShiftCosts, loadSwapBoard } from "@/server/workforce/shift-swaps";

import { RouteGate } from "../../_shell/slots";
import { DecideForm, PostOpenShiftForm, SwapSettingsForm, TakeDownForm } from "./swap-forms";

export const metadata: Metadata = { title: "Swaps and open shifts" };

function ExtraNote({
  extra,
  costs,
}: {
  extra: readonly ExtraShift[];
  costs: Record<string, string>;
}) {
  return extra.map((e) => {
    const key = "neutral" in e ? "neutral" : `${e.w}:${e.date}`;
    return (
      <p key={key} className="m-0 flex items-start gap-2 text-sm font-medium">
        <StatusDot tone="action" className="mt-1.5" />
        <span>{extraLine(e, costs[key])}</span>
      </p>
    );
  });
}

function Offer({
  offer,
  timeZone,
  costs,
}: {
  offer: BoardOffer;
  timeZone: string;
  costs: Record<string, string>;
}) {
  return (
    <li className="flex flex-col gap-3 rounded-xl border border-line p-4" data-testid="swap-offer">
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-semibold">
          {offer.from_name
            ? `${offer.from_name} · ${OFFER_KIND_LABEL[offer.kind]}`
            : OFFER_KIND_LABEL[offer.kind]}
        </span>
        <span className="text-[15px] break-words">{shiftLine(offer.shift, timeZone)}</span>
      </div>
      {offer.claims.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">Nobody has asked yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {offer.claims.map((c) => (
            <li key={c.id} className="flex flex-col gap-2 border-t border-line pt-3">
              <span className="text-[15px] font-medium">{c.worker_name} asked</span>
              {c.swap ? (
                <span className="text-sm break-words text-fg-muted">
                  In return for {shiftLine(c.swap, timeZone)}
                </span>
              ) : null}
              {c.status === "proposed" ? (
                <span className="text-sm text-fg-muted">{claimStatusLine(c)}</span>
              ) : !c.can_decide ? (
                <span className="text-sm text-fg-muted">
                  Someone who can change that rota for both people decides this.
                </span>
              ) : c.check?.problem ? (
                <>
                  <p className="m-0 text-sm font-medium">
                    Can&apos;t be approved: {c.check.problem}
                  </p>
                  <DecideForm claimId={c.id} name={c.worker_name} />
                </>
              ) : (
                <>
                  <ExtraNote extra={c.check?.extra ?? []} costs={costs} />
                  <DecideForm claimId={c.id} name={c.worker_name} />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {offer.kind === "open" ? <TakeDownForm offerId={offer.id} /> : null}
    </li>
  );
}

async function Swaps() {
  const say = await pageSay();
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  const [board, settings] = await Promise.all([
    loadSwapBoard(supabase, organisationId),
    loadRosterSettings(supabase, organisationId),
  ]);
  const canSet = canSetShiftSwaps(access);
  const posts = board.enabled ? await postOptions(organisationId) : [];
  const costs = board.enabled
    ? await extraShiftCosts(
        supabase,
        organisationId,
        access,
        board.offers.flatMap((o) => o.claims.flatMap((c) => c.check?.extra ?? [])),
      )
    : {};
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="outline">
          <Link href="/app/roster">Back to the rota</Link>
        </Button>
      </div>
      <PageHeader
        title="Swaps and open shifts"
        description={say(
          "{Workers} ask; you approve before the shift starts. Pay and billing follow who clocks in; for monthly pay the rota's days also count, as for any rota change.",
        )}
      />
      {canSet ? (
        <section aria-label="Settings" className="rounded-xl border border-line p-4">
          <SwapSettingsForm enabled={board.enabled} noticeHours={board.notice_hours} />
        </section>
      ) : null}
      {!board.enabled ? (
        <p className="m-0 text-[15px] text-fg-muted" data-testid="swaps-off">
          {canSet
            ? say("Off. Switch it on and {workers} can offer their shifts in the worker app.")
            : "Your company hasn't switched shift swaps on. An owner or operations manager can."}
        </p>
      ) : (
        <>
          <section aria-labelledby="swap-requests" className="flex flex-col gap-3">
            <h2 id="swap-requests" className="m-0 type-h3">
              Offered and open
            </h2>
            {board.offers.length === 0 ? (
              <p className="m-0 text-[15px] text-fg-muted" data-testid="swaps-empty">
                {say("Nothing is offered or open. Requests from {workers} show here.")}
              </p>
            ) : (
              <ul className="m-0 grid list-none gap-3 p-0 lg:grid-cols-2">
                {board.offers.map((o) => (
                  <Offer key={o.id} offer={o} timeZone={board.time_zone} costs={costs} />
                ))}
              </ul>
            )}
          </section>
          {posts.length > 0 ? (
            <section aria-labelledby="swap-post" className="flex flex-col gap-3">
              <h2 id="swap-post" className="m-0 type-h3">
                Post an open shift
              </h2>
              <PostOpenShiftForm posts={posts} today={todayIn(settings.timeZone)} />
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}

/** The posts at the sites this person rosters. The database checks again when one is posted. */
async function postOptions(organisationId: string): Promise<{ value: string; label: string }[]> {
  const supabase = await createServerSupabase();
  const sites = (await loadRosterSites(supabase, organisationId)).filter((s) => !s.archived);
  if (sites.length === 0) return [];
  const { data, error } = await supabase
    .from("posts")
    .select("id, name, site_id, closed_on")
    .eq("organisation_id", organisationId)
    .in(
      "site_id",
      sites.map((s) => s.id),
    )
    .is("closed_on", null)
    .order("name")
    .limit(500);
  if (error) throw new Error(`Could not read posts (${error.code})`);
  const siteName = new Map(sites.map((s) => [s.id, s.name]));
  return (data ?? [])
    .map((p) => ({ value: p.id, label: `${siteName.get(p.site_id)} · ${p.name}` }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Rota > Swaps and open shifts (slice 3.1). */
export default function SwapsPage() {
  return (
    <RouteGate href="/app/roster/swaps">
      <Swaps />
    </RouteGate>
  );
}
