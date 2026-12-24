import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { moduleName, sectionLabel, type ModuleId, type SectionId } from "@/lib/modules";
import { isStaffPart, staffPartName, type StaffPartId } from "@/lib/staff-parts";

/** Where owners and admins turn parts of the app on and off (slice 3.0). */
export const MODULES_SETTINGS_HREF = "/app/settings/app#modules";

/**
 * Shown in place of a page whose module the company has switched off (slice 3.0), whether it was
 * reached from an old link or a typed URL. Nothing is deleted while a part is off. Owners and
 * admins get a link to the switches; other roles are told who can turn it on.
 */
export function SwitchedOffPage({
  module,
  canManage,
}: {
  /** A module (slice 3.0), Clients and billing or Projects (12.0), or a part of the staff file (2.1). */
  module: ModuleId | SectionId | StaffPartId;
  canManage: boolean;
}) {
  const name =
    module === "billing" || module === "projects"
      ? sectionLabel(module)
      : isStaffPart(module)
        ? staffPartName(module)
        : moduleName(module);
  const place = isStaffPart(module) ? "Personal files" : "Modules";
  return (
    <>
      <PageHeader
        back={{ href: "/app", label: "dashboard" }}
        eyebrow={name}
        title="This part is switched off"
        description={`${name} is off for your company. Nothing was deleted: turning it back on shows everything again.`}
      />
      <EmptyState
        message={
          canManage
            ? `Turn ${name} on under Settings, App and features, ${place}.`
            : `Ask an owner or an admin to turn ${name} on.`
        }
        action={
          canManage ? (
            <Button asChild className="h-11 rounded-lg px-5">
              <Link
                href={
                  isStaffPart(module) ? "/app/settings/app#personal-files" : MODULES_SETTINGS_HREF
                }
              >
                Open {place}
              </Link>
            </Button>
          ) : undefined
        }
      />
    </>
  );
}
