import { roleMetadata } from "@/components/marketing/role-page";
import { roleBySlug } from "@/components/marketing/roles";
import { WorkersPage } from "@/components/marketing/role-pages/workers";

export const metadata = roleMetadata("workers");

export default function ForWorkersPage() {
  return <WorkersPage role={roleBySlug("workers")} />;
}
