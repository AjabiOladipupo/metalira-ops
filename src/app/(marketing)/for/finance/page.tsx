import { roleMetadata } from "@/components/marketing/role-page";
import { roleBySlug } from "@/components/marketing/roles";
import { FinancePage } from "@/components/marketing/role-pages/finance";

export const metadata = roleMetadata("finance");

export default function ForFinancePage() {
  return <FinancePage role={roleBySlug("finance")} />;
}
