import type { BankChangeViewer } from "@/server/people/bank-changes";
import type { PeoplePageContext } from "@/server/people/page-context";
import type { WorkerProfile } from "@/server/people/people-data";

/** What every tab of the person page gets (slice 13.5); each reads the rest itself when shown. */
export interface PersonTabProps {
  ctx: PeoplePageContext;
  worker: WorkerProfile;
  /** Who is looking, with their own employee records (nobody decides about themselves). */
  viewer: BankChangeViewer;
}
