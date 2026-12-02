import { runContractDocumentSweep } from "@/server/business/contract-document-sweep";
import { retryReceipts } from "@/server/business/collections/receipts";
import { runStatementUploadSweep } from "@/server/business/collections/statement-sweep";
import { runPayrollFileSweep } from "@/server/payroll/payout-sweep";
import { runReceiptSweep } from "@/server/payroll/receipt-sweep";
import { runReliefProofSweep } from "@/server/payroll/relief-proof-sweep";
import { isCronRequest } from "@/server/people/imports/sweep";

// Daily Vercel Cron job (vercel.json): deletes contract-document files that are no longer kept
// (uploads never confirmed, refused uploads, and documents removed 30 days ago), and remittance
// receipt uploads that never became a receipt (slice 5.6), and payroll bank files no batch names
// or whose batch was voided 7 days ago (slice 5.4); no new cron on Hobby. Vercel sends
// `Authorization: Bearer <CRON_SECRET>`; without a configured secret, or with the wrong one,
// every request gets an empty 404, so the route is not revealed.

function notFound() {
  return new Response(null, { status: 404 });
}

export async function GET(request: Request) {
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
  // Slice 6.6: client receipts whose PDF or email didn't go when the payment was confirmed (an
  // email over yesterday's cap goes today). Slice 6.8 may move this to /api/cron/billing.
  let clientReceiptsDelivered: number | null = null;
  try {
    clientReceiptsDelivered = (await retryReceipts()).delivered;
  } catch (error) {
    console.error(
      "receipt.retry_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
  }
  return Response.json({
    ...result,
    receiptUploadsDeleted: receipts.deleted,
    bankFilesDeleted,
    proofUploadsDeleted,
    statementUploadsDeleted,
    clientReceiptsDelivered,
  });
}
