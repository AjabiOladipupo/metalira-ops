import { runContractDocumentSweep } from "@/server/business/contract-document-sweep";
import { runPurchaseQuoteSweep } from "@/server/business/purchase-quote-sweep";
import { runStatementUploadSweep } from "@/server/business/collections/statement-sweep";
import { runPayrollFileSweep } from "@/server/payroll/payout-sweep";
import { runReceiptSweep } from "@/server/payroll/receipt-sweep";
import { runReliefProofSweep } from "@/server/payroll/relief-proof-sweep";
import { runSetOffUploadSweep } from "@/server/payroll/set-off-sweep";
import { runCostEvidenceSweep } from "@/server/revenue/cost-sweep";
import { runBillFileSweep } from "@/server/revenue/bill-sweep";
import { runBankVerificationSweep } from "@/server/billing/bank-verification-sweep";
import { runExpenseReceiptSweep } from "@/server/people/expense-receipt-sweep";
import { runCertificateUploadSweep } from "@/server/people/certificate-sweep";
import { runStaffDocumentSweep } from "@/server/people/staff-document-sweep";
import { runIdCardPhotoSweep } from "@/server/people/id-card-photos";
import { runApplicantRetention } from "@/server/people/hiring-retention";
import { runProfilePhotoSweep } from "@/server/people/profile-photos";
import { tidyPhoneAlerts } from "@/server/alerts/send";
import { isCronRequest } from "@/server/people/imports/sweep";
import { cronRoute } from "@/server/ops/cron-runs";

// Daily Vercel Cron job (vercel.json): deletes contract-document files that are no longer kept
// (uploads never confirmed, refused uploads, and documents removed 30 days ago), and remittance
// receipt uploads that never became a receipt (slice 5.6), and payroll bank files no batch names
// or whose batch was voided 7 days ago (slice 5.4); no new cron on Hobby. Vercel sends
// `Authorization: Bearer <CRON_SECRET>`; without a configured secret, or with the wrong one,
// every request gets an empty 404, so the route is not revealed.

function notFound() {
  return new Response(null, { status: 404 });
}

async function handle(request: Request): Promise<Response> {
  if (!isCronRequest(request.headers.get("authorization"))) {
    return notFound();
  }
  const result = await runContractDocumentSweep();
  const receipts = await runReceiptSweep();
  let bankFilesDeleted: number | null = null;
  try {
    bankFilesDeleted = (await runPayrollFileSweep()).removed;
  } catch (error) {
    // By name only: a message could carry a path.
    console.error(
      "payroll.bank_file_sweep_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Slice 5.9a (security review M1): relief-proof uploads that never became a proof.
  let proofUploadsDeleted: number | null = null;
  try {
    proofUploadsDeleted = (await runReliefProofSweep()).deleted;
  } catch (error) {
    console.error(
      "payroll.relief_proof_sweep_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Slice 6.4: bank statement uploads that never became an import.
  let statementUploadsDeleted: number | null = null;
  try {
    statementUploadsDeleted = (await runStatementUploadSweep()).deleted;
  } catch (error) {
    console.error(
      "bank_statements.upload_sweep_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Slice L2.16 (security review M2): certificate uploads that never became a file.
  let certificateUploadsDeleted: number | null = null;
  try {
    certificateUploadsDeleted = (await runCertificateUploadSweep()).deleted;
  } catch (error) {
    console.error(
      "people.certificate_upload_sweep_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Slice 2.1: staff document uploads that never became a file.
  let staffDocumentUploadsDeleted: number | null = null;
  try {
    staffDocumentUploadsDeleted = (await runStaffDocumentSweep()).deleted;
  } catch (error) {
    console.error(
      "people.staff_document_sweep_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Slice LW.1: set-off agreement uploads that never became a scan.
  let setOffUploadsDeleted: number | null = null;
  try {
    setOffUploadsDeleted = (await runSetOffUploadSweep()).deleted;
  } catch (error) {
    console.error(
      "payroll.set_off_upload_sweep_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Slice 7.1 (security review M1): cost evidence uploads that never became a file.
  let costUploadsDeleted: number | null = null;
  try {
    costUploadsDeleted = (await runCostEvidenceSweep()).deleted;
  } catch (error) {
    console.error(
      "costs.evidence_sweep_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Slice 6.3a: invoice uploads that no supplier bill used.
  let billUploadsDeleted: number | null = null;
  try {
    billUploadsDeleted = (await runBillFileSweep()).deleted;
  } catch (error) {
    console.error(
      "bills.file_sweep_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Slice 3.2: receipt photos that never got a claim.
  let receiptPhotosDeleted: number | null = null;
  try {
    receiptPhotosDeleted = (await runExpenseReceiptSweep()).deleted;
  } catch (error) {
    console.error(
      "expenses.receipt_sweep_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Slice 6.2: purchase quotes that no request carries.
  let purchaseQuotesDeleted: number | null = null;
  try {
    purchaseQuotesDeleted = (await runPurchaseQuoteSweep()).deleted;
  } catch (error) {
    console.error(
      "purchases.quote_sweep_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Slice 9.5: bank verification uploads that never became a document.
  let verificationUploadsDeleted: number | null = null;
  try {
    verificationUploadsDeleted = (await runBankVerificationSweep()).deleted;
  } catch (error) {
    console.error(
      "billing.verification_sweep_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Profile pictures: replaced, removed and never finished ones, and a leaver's after 30 days.
  let profilePhotosDeleted: number | null = null;
  try {
    profilePhotosDeleted = (await runProfilePhotoSweep()).deleted;
  } catch (error) {
    console.error(
      "people.profile_photo_sweep_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Slice ID.1: ID card pictures of stopped cards, and of leavers and expired cards after 30 days.
  let idCardPhotosDeleted: number | null = null;
  try {
    idCardPhotosDeleted = (await runIdCardPhotoSweep()).deleted;
  } catch (error) {
    console.error(
      "people.id_card_sweep_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Slice 14.5: phone alert devices of people who are signed out, gone or long away.
  let alertDevicesDeleted: number | null = null;
  try {
    alertDevicesDeleted = await tidyPhoneAlerts();
  } catch (error) {
    console.error(
      "phone_alerts.tidy_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Slice 5.4a: unsuccessful job applications 6 months from the decision, and their CVs.
  let applicantsDeleted: number | null = null;
  try {
    applicantsDeleted = (await runApplicantRetention()).deleted;
  } catch (error) {
    console.error(
      "people.applicant_retention_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  // Client receipts are retried by /api/cron/billing (slice 6.8 moved 6.6's step there).
  return Response.json({
    ...result,
    receiptUploadsDeleted: receipts.deleted,
    bankFilesDeleted,
    proofUploadsDeleted,
    statementUploadsDeleted,
    certificateUploadsDeleted,
    staffDocumentUploadsDeleted,
    setOffUploadsDeleted,
    costUploadsDeleted,
    billUploadsDeleted,
    receiptPhotosDeleted,
    purchaseQuotesDeleted,
    verificationUploadsDeleted,
    profilePhotosDeleted,
    idCardPhotosDeleted,
    alertDevicesDeleted,
    applicantsDeleted,
  });
}

/** Slice AP.4: the run is recorded for the admin portal's system health page. */
export const GET = cronRoute("contract-documents", handle);
