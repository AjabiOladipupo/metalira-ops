import { roleMetadata } from "@/components/marketing/role-page";
import { roleBySlug } from "@/components/marketing/roles";
import { OperationsPage } from "@/components/marketing/role-pages/operations";

export const metadata = roleMetadata("operations");

export default function ForOperationsPage() {
  return <OperationsPage role={roleBySlug("operations")} />;
}
