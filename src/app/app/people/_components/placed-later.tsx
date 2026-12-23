import Link from "next/link";

import { mappingHref } from "@/lib/people";
import { pageSay } from "@/server/identity/company-words";
import type { WorkerProfile } from "@/server/people/people-data";

/**
 * Slice 13.5: someone was added with a site, and saving the site was refused after the record was
 * made. Said once at the top of their page, with the way to place them; gone once they are placed.
 */
export async function PlacedLater({
  worker,
  reason,
  canEdit,
}: {
  worker: WorkerProfile;
  /** `?place=` as the Add form left it: "clocking", or "refused" for anything else. */
  reason: string | string[] | undefined;
  canEdit: boolean;
}) {
  if ((reason !== "clocking" && reason !== "refused") || !canEdit) return null;
  if (worker.status !== "active" || !worker.missing.includes("site")) return null;
  const say = await pageSay();
  return (
    <p
      role="status"
      className="m-0 rounded-xl bg-surface px-4 py-3 text-sm"
      data-testid="place-later"
    >
      {reason === "clocking"
        ? say(
            "Added, but not put at {a site}: people there don't clock in, and someone paid by the day or hour is paid from their clock-ins.",
          )
        : say("Added, but not put at {a site}: that couldn't be saved.")}{" "}
      <Link href={mappingHref(worker.id, ["site"])} className="font-medium">
        {say("Choose {a site}")}
      </Link>
    </p>
  );
}
