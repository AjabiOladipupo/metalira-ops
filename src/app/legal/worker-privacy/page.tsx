import { WORKER_PRIVACY_NOTICE } from "@/lib/legal/documents";

import { LegalPage, legalMetadata } from "../legal-page";

export const metadata = legalMetadata(WORKER_PRIVACY_NOTICE);

export default function WorkerPrivacyPage() {
  return <LegalPage doc={WORKER_PRIVACY_NOTICE} />;
}
