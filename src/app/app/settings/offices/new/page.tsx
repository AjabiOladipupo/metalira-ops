import { pageSay, titleInWords } from "@/server/identity/company-words";

import { PageHeader } from "@/components/page-header";

import { RouteGate } from "../../../_shell/slots";
import { SiteDetailsForm } from "../../../clients/_components/site-forms";

export const generateMetadata = titleInWords("Add {a branch office}");

/** A branch beside Head office (slice 6.11): owner, admin and ops_manager. */
async function NewOffice() {
  const say = await pageSay();
  return (
    <>
      <PageHeader
        back={{ href: "/app/settings/company#head-office", label: "Company" }}
        eyebrow={say("Your {offices}")}
        title={say("Add {a branch office}")}
        description={say(
          "Name the {office} and where it is. Set its geofence on the next page. {Staff} mapped to it are overhead, like Head office.",
        )}
      />
      <SiteDetailsForm mode="create" office />
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/offices/new">
      <NewOffice />
    </RouteGate>
  );
}
