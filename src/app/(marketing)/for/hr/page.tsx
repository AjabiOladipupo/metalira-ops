import { roleMetadata } from "@/components/marketing/role-page";
import { roleBySlug } from "@/components/marketing/roles";
import { HrPage } from "@/components/marketing/role-pages/hr";

export const metadata = roleMetadata("hr");

export default function ForHrPage() {
  return <HrPage role={roleBySlug("hr")} />;
}
