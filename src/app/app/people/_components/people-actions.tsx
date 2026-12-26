import {
  BadgeCheck,
  FileSpreadsheet,
  FileText,
  IdCard,
  GraduationCap,
  ClipboardList,
  Target,
  UserSearch,
  KeyRound,
  ListChecks,
  Mail,
  Flag,
  Network,
  Users,
} from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";

import { addPeopleWays } from "@/lib/add-people";

import { AddPeopleMenu } from "./add-people-menu";

/** Who reports to whom (slice 2.5): every role that opens People, a line manager's own team included. */
export function OrgChartLink() {
  return (
    <Button asChild variant="outline" className="h-10 rounded-lg">
      <Link href="/app/people/org-chart">
        <Network strokeWidth={1.75} aria-hidden />
        Org chart
      </Link>
    </Button>
  );
}

/**
 * The People header actions: ID cards (slice ID.1), the org chart (slice 2.5), Certificates (slice L2.16) and one "Add or
 * invite" menu (slice 13.5) over the ways to bring people in, each offered only to roles that may
 * open its page. The pages and their actions check the role again.
 */
export function PeopleActions({
  canEdit,
  canImport,
  canInvite,
  canOnboard,
  canDetails,
  canInviteManagers,
  canCertificates,
  canIdCards,
  canDocuments,
  canLetters,
  canHeadcount,
  canEquipment,
  canTraining,
  canGoals,
  canHiring,
  canReviews,
  canChecklists,
  canExpenses,
  canGroups,
  canReports,
}: {
  canEdit: boolean;
  /** Owner and HR only: the file carries pay (owner decision, 23 Nov 2026). */
  canImport: boolean;
  canInvite: boolean;
  canOnboard: boolean;
  canDetails: boolean;
  canInviteManagers: boolean;
  /** Slice 4.3a: saved groups, for those who make them. */
  canGroups: boolean;
  /** Slice 4.4a: build a report of people and time. */
  canReports: boolean;
  canCertificates: boolean;
  canIdCards: boolean;
  /** Slice 2.1: once the company has Documents on. */
  canDocuments: boolean;
  /** Slice 2.2a: once the company has Letters on. */
  canLetters: boolean;
  /** Slice 5.3a: owner and HR, once the company has Headcount plan on. */
  canHeadcount: boolean;
  /** Slice 2.4: once the company has Equipment on. */
  canEquipment: boolean;
  /** Slice 5.2: once the company has Training on. */
  canTraining: boolean;
  /** Slice 5.1a: once the company has Goals on. */
  canGoals: boolean;
  /** Slice 5.4a: once the company has Hiring on; owner, super admin and HR. */
  canHiring: boolean;
  /** Slice 5.1b: once the company has Review rounds on. */
  canReviews: boolean;
  /** Slice 2.3: once the company has Checklists on. */
  canChecklists: boolean;
  /** Slice 3.2: once the company takes expense claims. */
  canExpenses: boolean;
}) {
  const ways = addPeopleWays({
    canEdit,
    canImport,
    canInvite,
    canOnboard,
    canDetails,
    canInviteManagers,
  });
  return (
    <>
      <OrgChartLink />
      {canIdCards ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/id-cards">
            <IdCard strokeWidth={1.75} aria-hidden />
            ID cards
          </Link>
        </Button>
      ) : null}
      {canDocuments ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/documents">
            <FileText strokeWidth={1.75} aria-hidden />
            Documents
          </Link>
        </Button>
      ) : null}
      {canLetters ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/letters">
            <Mail strokeWidth={1.75} aria-hidden />
            Letters
          </Link>
        </Button>
      ) : null}
      {canHeadcount ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/headcount">
            <Target strokeWidth={1.75} aria-hidden />
            Headcount plan
          </Link>
        </Button>
      ) : null}
      {canEquipment ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/equipment">
            <KeyRound strokeWidth={1.75} aria-hidden />
            Equipment
          </Link>
        </Button>
      ) : null}
      {canHiring ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/hiring">
            <UserSearch strokeWidth={1.75} aria-hidden />
            Hiring
          </Link>
        </Button>
      ) : null}
      {canTraining ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/training">
            <GraduationCap strokeWidth={1.75} aria-hidden />
            Training
          </Link>
        </Button>
      ) : null}
      {canGoals ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/goals">
            <Flag strokeWidth={1.75} aria-hidden />
            Goals
          </Link>
        </Button>
      ) : null}
      {canReviews ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/reviews">
            <ClipboardList strokeWidth={1.75} aria-hidden />
            Reviews
          </Link>
        </Button>
      ) : null}
      {canChecklists ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/checklists">
            <ListChecks strokeWidth={1.75} aria-hidden />
            Joining and leaving
          </Link>
        </Button>
      ) : null}
      {canExpenses ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/expenses">Expense claims</Link>
        </Button>
      ) : null}
      {canGroups ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/people/groups">
            <Users strokeWidth={1.75} aria-hidden />
            Groups
          </Link>
        </Button>
      ) : null}
      {canReports ? (
        <Button asChild variant="outline" className="h-10 rounded-lg">
          <Link href="/app/reports/build">
            <FileSpreadsheet strokeWidth={1.75} aria-hidden />
            Build a report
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
      {ways.length > 0 ? <AddPeopleMenu ways={ways} /> : null}
    </>
  );
}
