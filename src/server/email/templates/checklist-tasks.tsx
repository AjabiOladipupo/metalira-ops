import { APP_NAME } from "@/lib/app";

import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type ChecklistTasksEmailProps = {
  organisationName: string | null;
  tasks: number;
  people: number;
  /** Absolute URL of People > Joining and leaving, the ones that are theirs. */
  listUrl: string;
  appUrl: string;
};

const taskWords = (n: number) => `${n.toLocaleString("en-NG")} ${n === 1 ? "task" : "tasks"}`;

export function checklistTasksSubject(tasks: number): string {
  return `You have ${taskWords(tasks)} for people joining or leaving`;
}

/**
 * To a manager named on a joiner or leaver list, once a morning for all the new ones (slice 2.3). Counts
 * only: no name, no task and not whether somebody is joining or leaving.
 */
export function ChecklistTasksEmail({
  organisationName,
  tasks,
  people,
  listUrl,
  appUrl,
}: ChecklistTasksEmailProps) {
  const company = organisationName ?? "your company";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview="Open the list to see what to do and by when."
      reason={`You received this email because a checklist at ${company} gives you tasks in ${APP_NAME}.`}
    >
      <EmailHeading>{checklistTasksSubject(tasks)}</EmailHeading>
      <EmailText>
        {taskWords(tasks)} for {people.toLocaleString("en-NG")} {people === 1 ? "person" : "people"}{" "}
        at {company}. Open the list to see what to do and by when.
      </EmailText>
      <EmailButton href={listUrl}>See my tasks</EmailButton>
    </EmailLayout>
  );
}

export default ChecklistTasksEmail;
