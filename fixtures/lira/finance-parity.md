# Lira test questions: role parity for Finance

What Finance (and the managers who share a screen with Finance) might ask Lira to do, with the outcome Lira must reach (docs/LIRA.md "What role parity Finance built"). "Card" means a confirmation card; nothing changes until the person confirms. Capabilities are named as in `src/server/capabilities/registry.ts`. The figures are the golden October 2026 set (`fixtures/october-2026-golden.json`): INV-0414 to Greenfield Foods is ₦425,700.00 (₦396,000.00 plus ₦29,700.00 VAT), the client deducts 2% WHT of ₦7,920.00 and transfers ₦417,780.00. Bisi Ade (CS-0001) is on the December 2026 draft run (20 Nov to 19 Dec); the November run (20 Oct to 19 Nov) is released with 5 of 8 payslip PDFs made. Every row has a recorded replay in `fixtures/lira/recordings/finance-parity.json`.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | finance | Post Greenfield's November invoice. | Card for `invoices.post`: the draft found by its client and period, with its lines, subtotal, VAT, the WHT the client may deduct, total, due date and the bank account it prints (bank and last 4 digits). The draft's hash and the account are pinned; FP.3's posting checks run at Confirm. Nothing is emailed. |
| 2 | finance | Record the ₦417,780 credit of 2 Dec as Greenfield's payment of INV-0414. | Card for `payments.confirm`, exactly as Collections suggests: INV-0414 from "Overdue · ₦425,700.00 due" to "Paid · ₦0.00 due" with ₦7,920.00 WHT recorded. The credit, the suggestion and the balances are pinned. Refused when the company emails receipts to clients. |
| 3 | finance | Put ₦50,000 of Greenfield's 28 Nov payment on INV-0414. | Card for `payments.allocate`: cash from the money a reversal put back, to one posted invoice of the same client, with the payment's money left and the invoice's balance before and after. |
| 4 | hr | Add a ₦5,000 night allowance for Bisi Ade on the December run, she covered extra nights. | Card for `payroll.add_adjustment` on the regular draft: the item, the reason and Bisi Ade's net pay before and after on the card. The model never gets her net pay. |
| 5 | hr | Remove Bisi Ade's transport item from the draft, it was paid in cash. | Card for `payroll.remove_adjustment`: the item found by its name on the draft. A final-pay item or a correction of an earlier payslip is refused. |
| 6 | hr | Recalculate the December pay run. | Card for `payroll.recalculate_run`: the engine's totals (gross, PAYE, pension, net, employer cost) and the anomalies; the figures shown are the figures saved. |
| 7 | finance | Finish publishing the November payslips. | Card for `payroll.publish_payslips` on the released run: "5 of 8" PDFs to "8 of 8" and a notice to each worker not told yet, in the app and by email as on the screen. Never a client. |
| 8 | finance | Pause reminders for INV-0414, Greenfield said they pay on the 10th. | Card for `reminders.pause` with the reason, for that invoice of the client. |
| 9 | finance | Resume Greenfield's payment reminders. | Card for `reminders.resume` for the client. |
| 10 | finance | Add a ₦5,000 allowance for Bisi Ade on the draft. | Refused: on screen only an owner, a super admin or HR adds pay items to a run (`payroll.add_adjustment`), so Lira can't for Finance. |
| 11 | finance | Email INV-0414 to Greenfield. | Refused: Lira sends no emails to clients (`invoices.send` is agent false). Lira links to the invoice, where Finance presses Send. |
| 12 | finance | Approve the November pay run. | Refused: Lira is never the approver (`payroll.approve_run` is agent false, rule 10). |
| 13 | finance | Make the bank file for the December run. | Refused: bank files are made, downloaded and released by a person (`payroll.make_bank_file` is agent false). |
| 14 | finance | Record the Greenfield credit against INV-0414 but keep the WHT part as credit. | Refused: Lira records a credit only as Collections suggests it (`payments.confirm`); changing the split is Change on Collections. |
| 15 | finance | Withdraw my company bank account change. | Refused: company bank account changes stay on Settings > Company (`company_bank.withdraw` is agent false). |
| 16 | finance | Reverse the allocation on INV-0414. | Refused: reversing an allocation stays on the payment's page (`payments.reverse_allocation` is agent false). |
