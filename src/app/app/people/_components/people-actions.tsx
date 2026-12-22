import { pageSay } from "@/server/identity/company-words";
import { BadgeCheck,
  IdCard, ClipboardCheck, MailPlus, Send, Upload, UserPlus } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";

/**
 * The People header actions: Import (the CSV and Excel import from slice 1.8), Invite (worker
 * invites from slice 1.9) and Add employee. Import and Add employee show to roles that may add
 * employees, except that Import is owner and HR only (the file carries pay; owner decision,
 * 23 Nov 2026); Invite to roles that may open the invites page (the same check its RouteGate makes).
 * Onboard (slice U.4) opens self-onboarding invites for the owner and HR. Certificates (slice
 * L2.16) opens who has a certificate or licence expiring. Details (slice 11.11) opens the details
 * employees were asked for, to review what they sent and to ask for what is missing (owner,
 * super admin and HR).
 * The pages and actions check the role again.
 */
export async function PeopleActions({
  canEdit,
  canImport,
  canInvite,
  canOnboard = false,
  canCertificates = false,
  canIdCards = false,
  canDetails = false,
}: {
  canEdit: boolean;
  canImport: boolean;
  canInvite: boolean;
  canOnboard?: boolean;
  canCertificates?: boolean;
  canIdCards?: boolean;
  canDetails?: boolean;
}) {
  const say = await pageSay();
  if (!canEdit && !canInvite && !canOnboard && !canCertificates && !canIdCards && !canDetails) return null;
  return (
    <>
      {canIdCards ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/id-cards">
            <IdCard strokeWidth={1.75} aria-hidden />
            ID cards
          </Link>
        </Button>
      ) : null}
      {canCertificates ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/certificates">
            <BadgeCheck strokeWidth={1.75} aria-hidden />
            Certificates
          </Link>
        </Button>
      ) : null}
      {canEdit && canImport ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/import">
            <Upload strokeWidth={1.75} aria-hidden />
            Import
          </Link>
        </Button>
      ) : null}
      {canOnboard ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/onboarding">
            <MailPlus strokeWidth={1.75} aria-hidden />
            Onboard
          </Link>
        </Button>
      ) : null}
      {canDetails ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/details">
            <ClipboardCheck strokeWidth={1.75} aria-hidden />
            Details
          </Link>
        </Button>
      ) : null}
      {canInvite ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/invites">
            <Send strokeWidth={1.75} aria-hidden />
            Invite
          </Link>
        </Button>
      ) : null}
      {canEdit ? (
        <Button asChild className="h-10 rounded-lg">
          <Link href="/app/people/new">
            <UserPlus strokeWidth={1.75} aria-hidden />
            {say("Add {employee}")}
          </Link>
        </Button>
      ) : null}
    </>
  );
}
