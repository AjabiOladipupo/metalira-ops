/**
 * Slice AP.4: the jobs, daily but for the hourly chat files, (vercel.json crons) whose runs the system health page shows. The
 * same list is private.platform_job_names() (migration 20261213130000_admin_platform), pinned by
 * tests/unit/admin/platform.test.ts against vercel.json and by tests/rls/admin-platform.test.ts
 * against the database.
 */

export const JOB_NAMES = [
  "import-uploads",
  "contract-documents",
  "punch-photos",
  "timesheets",
  "leave-year",
  "company-closures",
  "query-reminders",
  "subscriptions",
  "chat-files",
  "bank-detail-changes",
  "billing",
] as const;
export type JobName = (typeof JOB_NAMES)[number];

/** What each job does, in plain words. */
export const JOB_LABELS: Record<JobName, string> = {
  "import-uploads": "Employee file uploads clean-up",
  "contract-documents": "Unused uploads clean-up",
  "punch-photos": "Clock-in selfies clean-up (90 days)",
  timesheets: "Timesheet rebuild (last 7 days)",
  "leave-year": "Leave year and carry-over",
  "company-closures": "Account closures and deletions due",
  "query-reminders": "Reminders and digests to managers",
  subscriptions: "Subscriptions, invoices and notices",
  "bank-detail-changes": "Bank detail changes and their emails",
  billing: "Client receipts and payment reminders",
  "chat-files": "Chat files clean-up, each hour",
};
