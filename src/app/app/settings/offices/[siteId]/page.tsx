import { pageSay, titleInWords } from "@/server/identity/company-words";
import Link from "next/link";
import { notFound } from "next/navigation";

import { billingOff, hasAnyPack, hasOnlyPacks } from "@/lib/access";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/dates";
import { RADIUS_DEFAULT_M, formatArea, formatLatLng } from "@/lib/geofence";
import {
  canEditOfficePosts,
  loadOfficePosts,
  officePostVersions,
} from "@/server/sites/office-posts";
import { loadOfficeSite, type SiteDetail } from "@/server/sites/sites-data";

import { RouteGate } from "../../../_shell/slots";
import { clientsPageContext } from "../../../clients/_components/context";
import { GeofenceEditor } from "../../../clients/_components/geofence-editor";
import { PatrolRoundsSection } from "../../../clients/_components/patrol-rounds-section";
import { SiteIncidentsSection } from "../../../clients/_components/site-incidents-section";
import {
  AddCheckpointForm,
  CheckpointRow,
  SiteDetailsForm,
} from "../../../clients/_components/site-forms";
import { DetailList, Section, plural } from "../../../people/_components/display";
import { OfficePaySection } from "../_components/office-pay-section";
import { OfficePosts } from "../_components/office-posts";

export const generateMetadata = titleInWords("{Office}");

function geofenceText(site: SiteDetail): string | null {
  if (site.geofence === null) return null;
  const area = site.areaM2 === null ? "" : ` · ${formatArea(site.areaM2)}`;
  if (site.geofence === "outline") {
    return `Drawn outline · ${plural(site.outline?.length ?? 0, "corner", "corners")}${area}`;
  }
  return `${site.radiusM.toLocaleString("en-NG")} m circle around ${
    site.centre ? formatLatLng(site.centre) : "the pin"
  }${area}`;
}

/**
 * One of the company's own offices (slice 6.11): Head office or a branch. Its address, geofence
 * and checkpoints are set as a client's site's are (the same forms and actions, owner, admin and
 * ops_manager). Staff mapped here clock in against this geofence; their pay is overhead.
 *
 * Slice HO.2: an office can have non-billable posts ("Front desk"), set up here by owner, admin,
 * ops_manager and HR, and rostered on the Roster screen. Without a post, staff clock in with the
 * no-shift clock-in as before. An office never has contracts, and its shifts are never billed.
 * HR opens this page for the Posts section; the rest is read-only to HR.
 */
async function OfficePage({
  params,
}: {
  params: PageProps<"/app/settings/offices/[siteId]">["params"];
}) {
  const say = await pageSay();
  const { siteId } = await params;
  const ctx = await clientsPageContext();
  const site = await loadOfficeSite(ctx.supabase, ctx.organisationId, siteId);
  if (!site) notFound();
  const posts = await loadOfficePosts(ctx.supabase, ctx.organisationId, site.id, ctx.today);
  const canEditPosts = canEditOfficePosts(ctx.access) && site.status === "active";
  const canEdit = ctx.canEdit && site.status === "active";
  const geofence = geofenceText(site);
  const missing = [!site.address && "an address", site.geofence === null && "a geofence"].filter(
    Boolean,
  );
  const back = hasAnyPack(ctx.access, ["owner", "super_admin", "admin"])
    ? { href: "/app/settings/company#head-office", label: "Company details" }
    : hasOnlyPacks(ctx.access, ["hr"])
      ? { href: "/app/roster", label: "Rota" }
      : { href: "/app/settings/offices", label: say("Your {offices}") };

  return (
    <>
      <PageHeader
        back={back}
        eyebrow={say("Your {office}")}
        title={site.name}
        description={say`${geofence ?? "No geofence"} · ${plural(
          site.checkpoints.length,
          "checkpoint",
          "checkpoints",
        )}${billingOff(ctx.access) ? "" : say(" · {staff} here are overhead")}`}
        actions={
          site.status === "archived" ? (
            <Status tone="pending">Archived</Status>
          ) : site.needsDetails ? (
            <Status tone="action">Needs details</Status>
          ) : (
            <Status tone="done">Ready</Status>
          )
        }
      />

      {site.status === "active" && missing.length > 0 ? (
        <p
          className="m-0 rounded-lg border border-line bg-surface px-4 py-3 text-sm"
          data-testid="site-needs-details"
        >
          Add {missing.join(" and ")} {say("before your {office} {staff} clock in here.")}
        </p>
      ) : null}

      <Section id="site-details" title="Details">
        {canEdit ? (
          <SiteDetailsForm mode="edit" office site={site} />
        ) : (
          <DetailList
            items={[
              {
                label: "Address",
                value: site.address ? (
                  <span className="whitespace-pre-line">{site.address}</span>
                ) : null,
              },
              { label: "State", value: site.state },
              { label: "Landmark", value: site.landmark },
            ]}
          />
        )}
      </Section>

      <Section
        id="geofence"
        title="Geofence"
        description={
          geofence
            ? `${geofence}. Set ${site.geofenceSetAt ? formatDateTime(site.geofenceSetAt) : ""}.`
            : say(
                "The area {office} {staff} clock in against. Stand at the {office} and use your location, or type the coordinates.",
              )
        }
      >
        {canEdit ? (
          <GeofenceEditor
            siteId={site.id}
            initial={{
              mode: site.geofence === "outline" ? "outline" : "circle",
              centre: site.centre,
              radiusM: site.radiusM || RADIUS_DEFAULT_M,
              outline: site.outline,
            }}
          />
        ) : geofence ? null : (
          <p className="m-0 text-sm text-fg-muted">No geofence yet.</p>
        )}
      </Section>

      <Section
        id="posts"
        title="Posts"
        description={`Desks and roles staffed here, with their days and hours. Put them on the rota like any post${billingOff(ctx.access) ? "." : say("; {office} shifts are never billed.")}`}
      >
        <OfficePosts
          siteId={site.id}
          today={ctx.today}
          canEdit={canEditPosts}
          billing={!billingOff(ctx.access)}
          posts={posts.map((post) => ({
            id: post.id,
            name: post.name,
            status: post.status,
            openedOn: post.openedOn,
            closedOn: post.closedOn,
            ...officePostVersions(post, ctx.today),
          }))}
        />
      </Section>

      <OfficePaySection ctx={ctx} siteId={site.id} active={site.status === "active"} />

      <Section
        id="checkpoints"
        title="QR checkpoints"
        description={say(
          "Points a guard scans on patrol, in round order. Most {offices} need none.",
        )}
        actions={
          ctx.canEdit && site.checkpoints.length > 0 ? (
            <Button asChild variant="outline" className="h-11 px-4">
              <Link href={`/app/settings/offices/${site.id}/checkpoints/print`}>
                Print QR sheet
              </Link>
            </Button>
          ) : null
        }
      >
        {site.checkpoints.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">No checkpoints yet.</p>
        ) : canEdit ? (
          <ol className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {site.checkpoints.map((c, i) => (
              <CheckpointRow
                key={c.id}
                checkpoint={c}
                isFirst={i === 0}
                isLast={i === site.checkpoints.length - 1}
                rotatedLabel={
                  c.qrRotatedAt ? `Code renewed ${formatDateTime(c.qrRotatedAt)}` : null
                }
              />
            ))}
          </ol>
        ) : (
          <ol className="m-0 flex flex-col gap-1 pl-5 text-[15px]">
            {site.checkpoints.map((c) => (
              <li key={c.id}>{c.name}</li>
            ))}
          </ol>
        )}
        {canEdit ? <AddCheckpointForm siteId={site.id} /> : null}
        {site.retiredCheckpointCount > 0 ? (
          <p className="m-0 text-xs text-fg-muted">
            {plural(site.retiredCheckpointCount, "retired checkpoint", "retired checkpoints")} kept
            for patrol history.
          </p>
        ) : null}
      </Section>

      <PatrolRoundsSection ctx={ctx} site={site} />

      <SiteIncidentsSection ctx={ctx} site={site} />
    </>
  );
}

export default function Page({ params }: PageProps<"/app/settings/offices/[siteId]">) {
  return (
    <RouteGate href="/app/settings/offices/[id]">
      <OfficePage params={params} />
    </RouteGate>
  );
}
