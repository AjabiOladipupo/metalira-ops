import { roleMetadata } from "@/components/marketing/role-page";
import { roleBySlug } from "@/components/marketing/roles";
import { OwnersPage } from "@/components/marketing/role-pages/owners";

export const metadata = roleMetadata("owners");

export default function ForOwnersPage() {
  return <OwnersPage role={roleBySlug("owners")} />;
}
