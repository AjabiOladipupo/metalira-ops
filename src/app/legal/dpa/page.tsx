import { CUSTOMER_DPA } from "@/lib/legal/documents";

import { LegalPage, legalMetadata } from "../legal-page";

export const metadata = legalMetadata(CUSTOMER_DPA);

export default function DpaPage() {
  return <LegalPage doc={CUSTOMER_DPA} />;
}
