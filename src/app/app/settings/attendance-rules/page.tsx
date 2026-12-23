import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { loadAttendanceSettings } from "@/server/identity/attendance-settings";
import { getActiveCompany } from "@/server/identity/company-data";

import { AttendanceForm } from "../../_company/attendance-form";
import { canOpenPages } from "../../_shell/can-open";
import { RouteGate } from "../../_shell/slots";
import { CompanyTabs } from "../_components/company-tabs";
import { GoToPart } from "../_components/go-to-part";
import { Section } from "../_components/section";

export const metadata: Metadata = { title: "Attendance settings" };

/**
 * Settings > Attendance (slice 13.6, split from Company): the late and no-show minutes, for the
 * same people as before, and only while Shifts is on (slice 3.0). Who clocks in at all has its
 * own page with its own readers (/app/settings/attendance, slice 12.9), linked from here.
 */
async function AttendanceRules() {
  const company = await getActiveCompany();
  if (!company) redirect("/no-access");
  const [attendance, opens] = await Promise.all([
    loadAttendanceSettings(company.id),
    canOpenPages("/app/settings/attendance"),
  ]);
  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Attendance"
        description="When a clock-in counts as late, and who clocks in."
      />
      <CompanyTabs current="/app/settings/attendance-rules" />
      <Section
        id="attendance"
        title="Late and no-show"
        description="When a clock-in counts as late, and when a missing one counts as a no-show."
      >
        {attendance ? (
          <AttendanceForm settings={attendance} />
        ) : (
          <p className="m-0 text-sm text-fg-muted">
            These settings couldn&apos;t be read just now. Reload the page to try again.
          </p>
        )}
      </Section>
      {opens["/app/settings/attendance"] ? (
        <Section
          id="who-clocks-in"
          title="Who clocks in"
          description="Everyone does, unless you say otherwise for a department, a group or one person."
        >
          <p className="m-0 text-sm">
            <Link href="/app/settings/attendance" className="text-signal">
              Choose who clocks in
            </Link>
          </p>
        </Section>
      ) : null}
      <GoToPart />
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/attendance-rules">
      <AttendanceRules />
    </RouteGate>
  );
}
