import { describe, expect, it } from "vitest";

import {
  stopCompanyBankChangeExplainer,
  stopWorkerBankChangeExplainer,
  withdrawCompanyBankChangeExplainer,
  withdrawWorkerBankChangeExplainer,
} from "@/lib/corrections/bank-changes";
import { refusalNote, type CorrectionExplainer } from "@/lib/corrections/explainer";
import { creditNoteExplainer } from "@/lib/corrections/invoices";
import {
  approveReversalExplainer,
  correctPayslipExplainer,
  returnRunExplainer,
  reverseRunExplainer,
} from "@/lib/corrections/payroll";
import { reverseAllocationExplainer } from "@/lib/corrections/payments";
import { adjustDayExplainer, reopenDayExplainer } from "@/lib/corrections/timesheets";
import { toKobo } from "@/lib/money";
import { refusalText } from "@/lib/refusals";

const k = (n: number | string) => toKobo(n);

/** Every line of an explainer, for the shape checks. */
function lines(e: CorrectionExplainer): string[] {
  return [e.happened, ...e.changes, e.next, ...(e.notes ?? [])];
}

describe("refusalNote", () => {
  it("is the central map's words", () => {
    expect(refusalNote("MLRV5")).toBe(refusalText("MLRV5"));
    expect(refusalNote("MLRV5")).toContain("wasn't uploaded");
  });
  it("throws for a code the map doesn't know", () => {
    expect(() => refusalNote("MLZZZ")).toThrow("No refusal text");
  });
});

describe("payroll", () => {
  const reverse = {
    month: "October 2026",
    period: "20 Sep to 19 Oct 2026",
    netKobo: k("1234567890"),
    workerCount: 12,
    fileDownloaded: false,
  };

  it("reverse: amounts to the kobo, negated once, and the second approver stated", () => {
    const e = reverseRunExplainer(reverse);
    expect(e.happened).toBe(
      "The October 2026 payroll is approved but not released: ₦12,345,678.90 net to 12 workers.",
    );
    expect(e.changes[0]).toContain("12 payslips as negatives (net -₦12,345,678.90)");
    expect(e.changes[0]).toContain("second person in Finance must approve");
    expect(e.changes[1]).toContain("20 Sep to 19 Oct 2026 opens again");
    expect(e.changes[1]).toContain("payslips stay on record");
    expect(e.next).toContain("Ask for the reversal");
    expect(e.notes).toEqual(["Whoever asks can't also approve it."]);
  });

  it("reverse: a downloaded bank file adds the upload warning from the map", () => {
    const e = reverseRunExplainer({ ...reverse, fileDownloaded: true });
    expect(e.notes).toEqual(["Whoever asks can't also approve it.", refusalNote("MLRV5")]);
  });

  it("reverse: one payslip is singular", () => {
    const e = reverseRunExplainer({ ...reverse, workerCount: 1, netKobo: k(100) });
    expect(e.happened).toContain("₦1.00 net to 1 worker.");
    expect(e.changes[0]).toContain("copies 1 payslip as negatives (net -₦1.00)");
  });

  it("reverse: a ₦0 net prints ₦0.00, never -₦0.00", () => {
    const e = reverseRunExplainer({ ...reverse, workerCount: 1, netKobo: k(0) });
    expect(e.changes[0]).toContain("(net ₦0.00)");
    expect(e.changes[0]).not.toContain("-₦0.00");
  });

  it("approve reversal: names who asked and why, shows the negative net, keeps decline harmless", () => {
    const e = approveReversalExplainer({
      month: "October 2026",
      requester: "Amaka Obi",
      reason: "Overtime at Apapa was approved twice",
      netKobo: k("50000050"),
      workerCount: 3,
      fileDownloaded: false,
      ownPay: false,
      viewerTouched: false,
    });
    expect(e.happened).toBe(
      'Amaka Obi asked to reverse the October 2026 payroll: "Overtime at Apapa was approved twice". The reversal is waiting for a decision: net -₦500,000.50 across 3 payslips.',
    );
    expect(e.changes[0]).toContain("takes ₦500,000.50 off October 2026");
    expect(e.changes[1]).toContain("Declining changes nothing");
    expect(e.notes).toEqual([]);
    expect(e.next).toContain("Choose Check and approve");
  });

  it("approve reversal: the person who asked is told a different person approves", () => {
    const e = approveReversalExplainer({
      month: "October 2026",
      requester: "Amaka Obi",
      reason: null,
      netKobo: k("50000050"),
      workerCount: 3,
      fileDownloaded: false,
      ownPay: false,
      viewerTouched: true,
    });
    expect(e.next).toContain("A different person approves this");
    expect(e.next).not.toContain("Check and approve");
    expect(e.notes).toEqual([refusalNote("MLRV4")]);
  });

  it("approve reversal: a ₦0 net prints ₦0.00", () => {
    const e = approveReversalExplainer({
      month: "m",
      requester: "A",
      reason: null,
      netKobo: k(0),
      workerCount: 0,
      fileDownloaded: false,
      ownPay: false,
      viewerTouched: false,
    });
    expect(e.happened).toContain("net ₦0.00 across");
    expect(e.happened).not.toContain("-₦0.00");
  });

  it("approve reversal: no reason, own pay and a downloaded file add notes", () => {
    const e = approveReversalExplainer({
      month: "October 2026",
      requester: "Amaka Obi",
      reason: null,
      netKobo: k(0),
      workerCount: 0,
      fileDownloaded: true,
      ownPay: true,
      viewerTouched: false,
    });
    expect(e.happened).toContain("October 2026 payroll. The reversal");
    expect(e.notes).toEqual([refusalNote("MLRV5"), refusalNote("MLPOA")]);
  });

  it("return: net first, who is told, nothing posted", () => {
    const e = returnRunExplainer({
      month: "October 2026",
      netKobo: k("987654321"),
      workerCount: 2,
      preparer: "Ngozi Eze",
      submittedOn: "3 Nov 2026, 09:15",
    });
    expect(e.happened).toBe(
      "The October 2026 payroll is waiting for approval: ₦9,876,543.21 net to 2 workers, prepared by Ngozi Eze, submitted 3 Nov 2026, 09:15.",
    );
    expect(e.changes[0]).toContain("Ngozi Eze is told by email");
    expect(e.changes[1]).toContain("Nothing is posted or paid");
    expect(
      returnRunExplainer({
        month: "m",
        netKobo: k(0),
        workerCount: 1,
        preparer: "P",
        submittedOn: null,
      }).happened,
    ).not.toContain("submitted");
  });

  it("correct a payslip: count, newest and the unchanged released payslip", () => {
    const e = correctPayslipExplainer({
      count: 4,
      newest: { workerName: "Musa Ibrahim", month: "September 2026", netKobo: k("15000000") },
    });
    expect(e.happened).toBe(
      "4 released payslips from earlier periods can be corrected in this draft. For example, you can correct Musa Ibrahim's September 2026 payslip (net ₦150,000.00).",
    );
    expect(e.changes[1]).toContain("stays exactly as it was");
    expect(correctPayslipExplainer({ count: 1, newest: null }).happened).toBe(
      "1 released payslip from earlier periods can be corrected in this draft.",
    );
  });
});

describe("credit note", () => {
  const base = {
    number: "INV-12",
    clientName: "Harbour Freight",
    balance: {
      totalKobo: k("107500000"),
      paidKobo: k("40000000"),
      withheldKobo: k(0),
      creditedKobo: k(0),
      outstandingKobo: k("67500000"),
    },
    openLineCount: 3,
    leftKobo: k("100000000"),
    canBillAgain: true,
    hasCostOrMilestone: false,
  };

  it("leaves the invoice unchanged and takes the credit off what the client owes", () => {
    const e = creditNoteExplainer(base);
    expect(e.happened).toBe(
      "INV-12 is posted for ₦1,075,000.00. Harbour Freight has paid ₦400,000.00 and still owes ₦675,000.00.",
    );
    expect(e.changes[0]).toBe(
      "A credit note leaves INV-12 unchanged and takes what you credit off what Harbour Freight owes, reversing each line with its VAT and any expected WHT. Up to ₦1,000,000.00 before VAT is left to credit, on 3 lines.",
    );
    expect(e.changes[1]).toContain("lowers the ₦675,000.00 still owed");
    expect(e.changes[1]).toContain("WHT it already deducted is kept");
    expect(e.changes[2]).toContain("Bill its work again goes back to Ready to bill");
    expect(e.changes[2]).not.toContain("cost or milestone");
    expect(e.next).toContain("Preview credit note");
  });

  it("withholding is shown apart from paid", () => {
    const e = creditNoteExplainer({
      ...base,
      balance: { ...base.balance, withheldKobo: k("5000000") },
    });
    expect(e.happened).toContain(
      "has paid ₦400,000.00 (not counting ₦50,000.00 it withheld as WHT or VAT) and still owes",
    );
  });

  it("cost and milestone lines return to Ready to bill on their own", () => {
    const e = creditNoteExplainer({ ...base, canBillAgain: false, hasCostOrMilestone: true });
    expect(e.changes[2]).toBe(
      "A cost or milestone line credited in full goes back to Ready to bill on its own.",
    );
  });

  it("says what earlier credit notes took", () => {
    const e = creditNoteExplainer({
      ...base,
      balance: { ...base.balance, creditedKobo: k("5000050") },
    });
    expect(e.happened).toContain("earlier credit notes took ₦50,000.50 off it");
  });

  it("a fully paid invoice sends the credit to the client's credit", () => {
    const e = creditNoteExplainer({
      ...base,
      openLineCount: 1,
      canBillAgain: false,
      balance: { ...base.balance, outstandingKobo: k(0), paidKobo: base.balance.totalKobo },
    });
    expect(e.changes[0]).toContain("on 1 line.");
    expect(e.changes[1]).toContain("owes nothing on it now");
    expect(e.changes).toHaveLength(2);
  });

  it("a deposit invoice states no total left to credit", () => {
    const e = creditNoteExplainer({ ...base, leftKobo: null });
    expect(e.changes[0]).toBe(
      "A credit note leaves INV-12 unchanged and takes what you credit off what Harbour Freight owes, reversing each line with its VAT and any expected WHT.",
    );
  });

  it("without a readable balance it leaves the figures out and never guesses", () => {
    const e = creditNoteExplainer({ ...base, balance: null, canBillAgain: false });
    expect(e.happened).toBe(
      "INV-12 is posted, so it can't be edited. Mistakes on it are corrected with a credit note.",
    );
    expect(e.changes).toHaveLength(1);
  });
});

describe("reverse an allocation", () => {
  const f = {
    invoiceNumber: "INV-7",
    paymentKobo: k("200000000"),
    amountKobo: k("90000000"),
    whtKobo: k("4500000"),
    vatWithheldKobo: k(0),
    invoice: { paidInFull: true, outstandingKobo: k(0) },
  };

  it("uses the allocation's own amounts and says the invoice owes that much again", () => {
    const e = reverseAllocationExplainer(f);
    expect(e.happened).toBe(
      "₦900,000.00 (with ₦45,000.00 WHT) of this ₦2,000,000.00 payment was allocated to INV-7. INV-7 is paid in full.",
    );
    expect(e.changes[0]).toContain("puts ₦900,000.00 back on the payment");
    expect(e.changes[0]).toContain("with its ₦45,000.00 WHT");
    expect(e.changes[0]).toContain("INV-7 owes that much more again");
    expect(e.changes[1]).toContain("marked Reversed");
  });

  it("names the VAT withheld too and an invoice still due", () => {
    const e = reverseAllocationExplainer({
      ...f,
      vatWithheldKobo: k("750000"),
      invoice: { paidInFull: false, outstandingKobo: k("1000099") },
    });
    expect(e.happened).toContain("(with ₦45,000.00 WHT and ₦7,500.00 VAT withheld)");
    expect(e.happened).toContain("INV-7 still has ₦10,000.99 due.");
  });

  it("plain allocation: no parenthesis, no balance claim without the invoice", () => {
    const e = reverseAllocationExplainer({ ...f, whtKobo: k(0), invoice: null });
    expect(e.happened).toBe("₦900,000.00 of this ₦2,000,000.00 payment was allocated to INV-7.");
    expect(e.changes[0]).not.toContain("with its");
  });
});

describe("timesheets", () => {
  const day = {
    workerName: "Musa Ibrahim",
    dateLabel: "Mon 3 Nov",
    workedMinutes: 480,
    otMinutes: 90,
  };

  it("reopen an approved day with a Work Unit", () => {
    const e = reopenDayExplainer({ ...day, status: "approved", hasWorkUnit: true });
    expect(e.happened).toBe(
      "Musa Ibrahim's day on Mon 3 Nov is approved: 8 h worked + 1 h 30 min overtime.",
    );
    expect(e.changes[0]).toContain("no hours change");
    expect(e.changes[1]).toContain("approved work is cancelled");
    expect(e.notes).toEqual([
      "If this day is already in a payroll run, reopening is refused; Finance can return the run.",
    ]);
    expect(lines(e).join(" ")).not.toContain("posted");
  });

  it("reopen without a Work Unit, and a rejected day", () => {
    expect(
      reopenDayExplainer({ ...day, status: "approved", hasWorkUnit: false }).changes[1],
    ).toContain("stops counting toward pay");
    const rej = reopenDayExplainer({
      ...day,
      otMinutes: 0,
      status: "rejected",
      hasWorkUnit: false,
    });
    expect(rej.happened).toBe("Musa Ibrahim's day on Mon 3 Nov is rejected: 8 h worked.");
    expect(rej.changes[1]).toContain("isn't paid");
  });

  it("adjust a day: shows the punches as they are and says the originals stay", () => {
    const e = adjustDayExplainer({ ...day, clockIn: "08:02", clockOut: null });
    expect(e.happened).toBe(
      "Musa Ibrahim's day on Mon 3 Nov shows 8 h worked + 1 h 30 min overtime. Clock-in 08:02, clock-out none.",
    );
    expect(e.changes[1]).toContain("stay on record");
    expect(e.next).toContain("Save correction");
  });
});

describe("bank changes", () => {
  const worker = {
    workerName: "Musa Ibrahim",
    newAccount: "GTBank ••••4410",
    currentAccount: "Access ••••9876",
    approvedBy: "Amaka Obi",
    takesEffectOn: "6 Nov 2026, 10:00",
  };

  it("withdraw: payouts keep using the current account", () => {
    const e = withdrawWorkerBankChangeExplainer(worker);
    expect(e.happened).toContain("GTBank ••••4410 is waiting for someone else");
    expect(e.changes[0]).toContain("payouts keep using Access ••••9876");
    expect(e.changes[0]).toContain("Nothing is paid to GTBank ••••4410");
    expect(e.changes[1]).toContain("needs a second approver again");
  });

  it("withdraw with no account on file says so", () => {
    const e = withdrawWorkerBankChangeExplainer({ ...worker, currentAccount: null });
    expect(e.changes[0]).toContain("still has no account on file");
  });

  it("stop: says who approved, when it would have taken effect, and that the new account is never used", () => {
    const e = stopWorkerBankChangeExplainer(worker);
    expect(e.happened).toBe(
      "Amaka Obi approved moving Musa Ibrahim's pay to GTBank ••••4410. It is on hold until 6 Nov 2026, 10:00; until then payouts use Access ••••9876.",
    );
    expect(e.changes[0]).toContain("GTBank ••••4410 is never used");
  });

  it("company: withdraw and stop name what invoices show", () => {
    const c = {
      newAccount: "GTBank ••••4410",
      currentAccount: "Access ••••9876",
      approvedBy: null,
      takesEffectOn: null,
    };
    expect(withdrawCompanyBankChangeExplainer(c).changes[0]).toContain(
      "Invoices keep asking clients to pay into Access ••••9876",
    );
    const stop = stopCompanyBankChangeExplainer(c);
    expect(stop.happened).toBe(
      "An approver approved changing where clients pay to GTBank ••••4410. It is on hold; until then invoices show Access ••••9876.",
    );
    expect(stop.changes[0]).toContain("GTBank ••••4410 is never shown");
    expect(withdrawCompanyBankChangeExplainer({ ...c, currentAccount: null }).changes[0]).toContain(
      "no account for invoices to show",
    );
  });
});

describe("voice", () => {
  const all: CorrectionExplainer[] = [
    reverseRunExplainer({
      month: "October 2026",
      period: "p",
      netKobo: k(1),
      workerCount: 2,
      fileDownloaded: true,
    }),
    approveReversalExplainer({
      month: "m",
      requester: "R",
      reason: "x",
      netKobo: k(1),
      workerCount: 2,
      fileDownloaded: true,
      ownPay: true,
      viewerTouched: true,
    }),
    returnRunExplainer({
      month: "m",
      netKobo: k(1),
      workerCount: 2,
      preparer: "P",
      submittedOn: null,
    }),
    correctPayslipExplainer({ count: 2, newest: null }),
    creditNoteExplainer({
      number: "INV-1",
      clientName: "C",
      balance: null,
      openLineCount: 1,
      leftKobo: k(1),
      canBillAgain: true,
      hasCostOrMilestone: true,
    }),
    reverseAllocationExplainer({
      invoiceNumber: "INV-1",
      paymentKobo: k(1),
      amountKobo: k(1),
      whtKobo: k(1),
      vatWithheldKobo: k(1),
      invoice: null,
    }),
    reopenDayExplainer({
      workerName: "W",
      dateLabel: "d",
      workedMinutes: 1,
      otMinutes: 0,
      status: "approved",
      hasWorkUnit: true,
    }),
    adjustDayExplainer({
      workerName: "W",
      dateLabel: "d",
      workedMinutes: 1,
      otMinutes: 0,
      clockIn: null,
      clockOut: null,
    }),
    withdrawWorkerBankChangeExplainer({ workerName: "W", newAccount: "a", currentAccount: null }),
    stopWorkerBankChangeExplainer({ workerName: "W", newAccount: "a", currentAccount: null }),
    withdrawCompanyBankChangeExplainer({ newAccount: "a", currentAccount: null }),
    stopCompanyBankChangeExplainer({ newAccount: "a", currentAccount: null }),
  ];

  it("every explainer has all three parts, no emoji, no placeholder and no leftover token", () => {
    for (const e of all) {
      expect(e.happened.length).toBeGreaterThan(10);
      expect(e.changes.length).toBeGreaterThan(0);
      expect(e.next.length).toBeGreaterThan(10);
      for (const line of lines(e)) {
        expect(line).not.toMatch(/undefined|null|NaN|\[object|\$\{/);
        expect(line).not.toMatch(/\p{Extended_Pictographic}/u);
        expect(line).toMatch(/^[A-Z₦0-9-]/);
        expect(line).toMatch(/[.:]$|[a-z)]$/);
      }
    }
  });

  it("states no figure the caller didn't pass", () => {
    const e = creditNoteExplainer({
      number: "INV-1",
      clientName: "C",
      balance: null,
      openLineCount: 1,
      leftKobo: k("12345"),
      canBillAgain: false,
      hasCostOrMilestone: false,
    });
    const amounts =
      lines(e)
        .join(" ")
        .match(/₦[\d,]+\.\d{2}/g) ?? [];
    expect(amounts).toEqual(["₦123.45"]);
  });
});
