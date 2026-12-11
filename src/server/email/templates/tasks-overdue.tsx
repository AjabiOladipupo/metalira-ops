import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type TasksOverdueEmailProps = {
  organisationName: string | null;
  /** The person's overdue tasks: title, project name and deadline ("4 Dec 2026"). */
  tasks: { title: string; project: string; due: string }[];
  /** Absolute URL of My tasks. */
  myTasksUrl: string;
  appUrl: string;
};

const tasksWord = (n: number) => `${n} ${n === 1 ? "task" : "tasks"}`;

export function tasksOverdueSubject(count: number): string {
  return `${tasksWord(count)} past the deadline`;
}

/**
 * The overdue-task reminder to a manager the tasks are for (slice 8.1): from the daily job, the
 * day after a deadline and then once a week while the task stays open. Task titles, project names
 * and deadlines only: no amounts, no other people.
 */
export function TasksOverdueEmail({
  organisationName,
  tasks,
  myTasksUrl,
  appUrl,
}: TasksOverdueEmailProps) {
  const company = organisationName ?? "your company";
  const summary = `${tasksWord(tasks.length)} for you ${tasks.length === 1 ? "is" : "are"} past the deadline.`;
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={summary}
      reason={`You received this email because a project task at ${company} in ${APP_NAME} is yours.`}
    >
      <EmailHeading>Tasks past the deadline</EmailHeading>
      <EmailText>{summary}</EmailText>
      {tasks.map((t, i) => (
        <EmailText key={`${t.title}-${i}`}>
          {t.title} ({t.project}): due {t.due}.
        </EmailText>
      ))}
      <EmailText muted>
        Mark each one done, or ask the project manager to move the deadline.
      </EmailText>
      <EmailButton href={myTasksUrl}>Open my tasks</EmailButton>
    </EmailLayout>
  );
}

export default TasksOverdueEmail;
