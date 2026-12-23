import { roleMetadata } from "@/components/marketing/role-page";
import { roleBySlug } from "@/components/marketing/roles";
import { FreelancersPage } from "@/components/marketing/role-pages/freelancers";

export const metadata = roleMetadata("freelancers");

export default function ForFreelancersPage() {
  return <FreelancersPage role={roleBySlug("freelancers")} />;
}
