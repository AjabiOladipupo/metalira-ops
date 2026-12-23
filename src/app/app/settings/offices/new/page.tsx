import { sayWith } from "@/lib/words";
import { pageWords, titleInWords } from "@/server/identity/company-words";

import { PageHeader } from "@/components/page-header";

import { RouteGate } from "../../../_shell/slots";
import { SiteDetailsForm } from "../../../clients/_components/site-forms";

export const generateMetadata = titleInWords("Add {a branch office}");

/** A branch beside Head office (slice 6.11): owner, admin and ops_manager. */
async function NewOffice() {
  const words = await pageWords();
  const { clientSites } = words;
  const say = sayWith(words);
  return (
    <>
      <PageHeader
        back={{ href: "/app/settings/company#head-office", label: "Company details" }}
        eyebrow={say("Your {offices}")}
        title={say("Add {a branch office}")}
        description={
          clientSites
            ? say(
                "Name the {office} and where it is. Set its geofence on the next page. {Staff} mapped to it are overhead, like Head office.",
              )
            : say(
                "Name the {office} and where it is. Next, set its geofence and add the posts to fill there.",
              )
        }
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
