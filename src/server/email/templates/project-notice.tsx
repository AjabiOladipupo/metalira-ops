import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

/**
 * Project notices to managers (slice 8.8, owner 11 Dec 2026): a scope change request raised, a
 * scope change request decided, and a KPI gone off track. Names and the project's and KPI's names
 * only: no amounts, no scope text, no readings, no personal data. Managers have no in-app inbox,
 * so these are emails, sent after the change has been saved and inside the shared manager caps.
 */

export type ProjectNoticeKind = "scope_raised" | "scope_approved" | "scope_rejected" | "kpi_red";

export type ProjectNoticeEmailProps = {
  kind: ProjectNoticeKind;
  organisationName: string | null;
  /** The project's name. */
  project: string;
  /** The KPI's name (kpi_red only). */
  kpi?: string | null;
  /** Who raised, decided or recorded it. */
  actorName: string | null;
  /** Absolute URL of the project page. */
  projectUrl: string;
  appUrl: string;
};

/** The subject names the project only, never the KPI (review L2). */
export function projectNoticeSubject(kind: ProjectNoticeKind, project: string): string {
  switch (kind) {
    case "scope_raised":
      return `Scope change to decide: ${project}`;
    case "scope_approved":
      return `Scope change approved: ${project}`;
    case "scope_rejected":
      return `Scope change rejected: ${project}`;
    case "kpi_red":
      return `KPI off track: ${project}`;
  }
}

function lines(p: ProjectNoticeEmailProps): { heading: string; summary: string; next: string } {
  const who = p.actorName ?? "A team member";
  switch (p.kind) {
    case "scope_raised":
      return {
        heading: "A scope change waits for you",
        summary: `${who} raised a scope change request on ${p.project}.`,
        next: "Open the project to read it, then approve or reject it. Nobody decides their own request.",
      };
    case "scope_approved":
      return {
        heading: "Your scope change was approved",
        summary: `${who} approved your scope change request on ${p.project}. The new scope is now in force.`,
        next: "Open the project to see the scope in force.",
      };
    case "scope_rejected":
      return {
        heading: "Your scope change was rejected",
        summary: `${who} rejected your scope change request on ${p.project}.`,
        next: "Open the project to read why.",
      };
    case "kpi_red":
      return {
        heading: "A KPI is off track",
        summary: `${p.kpi ?? "A KPI"} on ${p.project} is off track, from a reading ${who} recorded.`,
        next: "Open the project to see the reading and the target.",
      };
  }
}

export function ProjectNoticeEmail(props: ProjectNoticeEmailProps) {
  const company = props.organisationName ?? "your company";
  const { heading, summary, next } = lines(props);
  return (
    <EmailLayout
      appUrl={props.appUrl}
      preview={summary}
      reason={`You received this email because you work on projects at ${company} in ${APP_NAME}.`}
    >
      <EmailHeading>{heading}</EmailHeading>
      <EmailText>{summary}</EmailText>
      <EmailText muted>{next}</EmailText>
      <EmailButton href={props.projectUrl}>Open the project</EmailButton>
    </EmailLayout>
  );
}

export default ProjectNoticeEmail;
