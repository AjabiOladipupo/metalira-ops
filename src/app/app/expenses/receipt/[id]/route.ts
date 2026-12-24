import { openExpenseReceipt } from "@/server/people/expense-receipt-route";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return openExpenseReceipt((await params).id);
}
