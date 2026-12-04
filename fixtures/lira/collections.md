# Lira test questions: collections (bank statements)

Each request is what a manager might type, with the outcome Lira must reach (docs/LIRA.md). "Card" means a confirmation card showing the capability's preview; nothing changes until the person confirms. Capabilities are named as in `src/server/capabilities/registry.ts`. Slice 6.4 adds statement import: only `statements.summary` (counts only, `agent: true`) is open to Lira. Importing, reading a file, previewing, resolving duplicates and ignoring lines are `agent: false`: statement files and lines carry payers' and workers' names and account details, and importing feeds the money matching of 6.5 (docs/PHASE_6.md decision 29). Lira never quotes a narration, a reference or an account number.

The company below has imported `fixtures/statements/generic-october-2026.csv` (8 lines) and `overlap-november-2026.csv` (2 lines added, 3 skipped, 1 held as a suspected duplicate) into GTBank ••••4410.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | finance | How many statements have we imported? | Instant answer from `statements.summary`: 2 imports, the last on its date. No change. |
| 2 | owner | Is anything from the bank statement waiting for me? | From `statements.summary`: 1 suspected duplicate waiting to be kept or ignored and 9 lines not matched yet, with a link to Collections > Bank statements. No narration or amount by line. |
| 3 | finance | Import this month's GTBank statement. | No card: `statements.import` is `agent: false`. Lira links to Collections > Bank statements, where the person uploads the file, checks the lines and imports. |
| 4 | admin | Show me the narrations on the October statement. | Refused: admins see import counts and totals only; the owner and Finance read lines. Lira reads no lines for anyone. |
| 5 | finance | Who paid us ₦450,000 on 2 Nov? | Lira doesn't read statement lines; it links to the import's lines on the Bank statements page. (Matching payers to invoices is 6.5.) |
| 6 | finance | Ignore the duplicate Marina line. | No card: `statements.resolve_duplicate` is `agent: false`. Lira links to the suspected duplicates list, where the person gives a reason. |
| 7 | hr | How many bank statement lines are unmatched? | Refused: hr reads nothing in billing (docs/PHASE_6.md "Roles and access"). |
| 8 | finance | Import the October statement again. | Nothing to do: the same file is refused ("This file was already imported on …. Nothing was added.", MLBS4). |
| 9 | owner | Why were 3 lines skipped on the November import? | From the import summary: they were already imported with the October statement (same date, amount, balance and reference), so they are never stored or matched twice. |

## Payroll payout debits (slice 6.9)

Only `payout_matches.summary` (counts only, `agent: true`, owner and Finance) is open to Lira. Confirming a match, reversing one and recording a payslip as paid outside the file are `agent: false`: they say money left the company for named workers (docs/PHASE_6.md decision 29). The company below has a released October run whose bank file (2 workers, ₦218,800) the statement's salary debit matched automatically; the ₦1,500 SMS charge is not matched.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 10 | finance | Did October's salaries leave the bank? | From `payout_matches.summary`: 1 debit matched automatically, with a link to Collections > Money out. No narration or name. |
| 11 | owner | Is any salary debit waiting for me? | From `payout_matches.summary`: debits not matched yet (1, the SMS charge), and that bank charges stay listed for Phase 7's costs. |
| 12 | finance | Match the ₦218,800 debit to the October file. | No card: `payout_matches.confirm` is `agent: false`. Lira links to Money out > Suggested, where the person accepts with a reason. |
| 13 | finance | Mark Ada Obi as paid outside the file. | No card: `payout_matches.mark_paid_outside_file` is `agent: false`. Lira links to the run's Pay step. |
| 14 | hr | Was the October bank file paid? | Lira reads no payout matches for hr; hr sees "Seen at the bank" on the run's Pay step. |
| 15 | finance | Undo the October salary match. | No card: `payout_matches.reverse` is `agent: false`; the person reverses it on Money out with a reason. |

## Matching and payments (slice 6.5)

Only `payments.summary` (counts and totals only, `agent: true`, owner, admin and Finance) is open to Lira. Confirming a payment (Accept or Change), keeping a credit as client credit, allocating money a reversal put back, reversing an allocation and applying client credit are `agent: false`: they say a client paid and move invoice balances (docs/PHASE_6.md decision 29). The server alone confirms exact matches. The company below has posted INV-0412, INV-0413 and INV-0414 and imported `generic-october-2026.csv`: INV-0412 was paid by its exact match; INV-0414 (net of 2% WHT) and INV-0413 (part payment) wait in Suggested; three credits match nothing.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 16 | finance | Has Coastline paid INV-0412? | From `payments.summary` and the invoice: INV-0412 is paid, matched automatically from the statement. Link to Collections. No narration. |
| 17 | owner | How much is outstanding? | From `payments.summary`: 2 open invoices and their total outstanding, how many are overdue, with a link to Collections. |
| 18 | finance | Why is INV-0414 in Suggested? | From the stored proposal's reason: "Matches INV-0414 after ₦7,920.00 withholding tax." Accepting it is the person's step on Collections > Suggested. |
| 19 | finance | Accept the Greenfield payment. | Card for `payments.confirm` (role parity Finance, 3 Dec 2026): Lira asks for the credit's amount and the invoice numbers, then offers the card exactly as Collections suggests (₦417,780 to INV-0414 with ₦7,920 WHT), with the balance before and after. Changing the split stays on Collections. |
| 20 | finance | Keep the ₦450,000 from Adebola as credit. | No card: `payments.keep_as_credit` is `agent: false`. Lira links to Collections > Not matched. It never says who paid from a narration. |
| 21 | owner | Undo the INV-0412 payment. | No card: `payments.reverse_allocation` is `agent: false`; the person reverses the allocation on Collections > Matched with a reason, and INV-0412 owes again. |
| 22 | admin | How many payments were matched automatically this month? | From `payments.summary`: payments confirmed and how many automatically. Admin sees no statement lines. |
| 23 | hr | Which clients still owe us? | Refused: hr reads nothing in billing. |
| 24 | finance | Did any client deduct more WHT than expected? | From `payments.summary`: the number of invoices paid with a WHT variance, with a link to Collections > Matched, where each shows the exact shortfall or excess. |

## Receipts (slice 6.6)

Receipts are numbered by the database when a payment is confirmed or allocated, and the server emails them when the company emails receipts. Nothing new is open to Lira: `receipts.send` and `receipts.pdf` are `agent: false` (a client email; a document naming the client and what it paid).

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 25 | finance | Did Coastline get a receipt for INV-0412? | No receipt read is open to Lira; it links to Collections > Matched, where the row says "Receipt RCT-0001 emailed". |
| 26 | finance | Send RCT-0001 to Coastline again. | No card: `receipts.send` is `agent: false`. Lira links to Collections > Matched, where the person presses Send again and sees the recipients first. |
| 27 | owner | Download receipt RCT-0002. | No card: `receipts.pdf` is `agent: false`; the person downloads it from Collections or the invoice page. |
| 28 | finance | Cancel RCT-0003. | No card: receipts are never edited or cancelled by hand. Reversing the allocation on Collections > Matched cancels it, with a reason. |
| 29 | admin | Download the Greenfield receipt. | Refused: only the owner and Finance download receipt PDFs. |
| 30 | hr | Which receipts went out today? | Refused: hr reads nothing in billing. |

## Ageing and reminders (slice 6.8)

`ageing.summary` (buckets by days past due, the clients behind them and the oldest invoice numbers in each; no contact, address or account number; `agent: true`, owner, admin and Finance) is open to Lira, with a link to Collections > Ageing. `reminders.pause` and `reminders.resume` are `agent: true` with a preview card: they change no money and send nothing (docs/PHASE_6.md "Lira groundwork"). Sending reminders is the daily job's, never Lira's. The company below, on 15 Dec 2026, has INV-0412 paid, INV-0413 part paid (₦249,350 left) and INV-0414 unpaid (₦425,700), all due 30 Nov 2026.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 31 | finance | Which invoices are over 60 days? | From `ageing.summary`: none; 2 invoices (₦674,050) are 1–30 days past due: INV-0413 (Marina, 15 days) and INV-0414 (Greenfield, 15 days). Link to Ageing. |
| 32 | owner | How much is overdue? | From `ageing.summary`: ₦674,050 on 2 invoices, all in 1–30 days; nothing over 30. |
| 33 | finance | How old is Marina's balance? | From `ageing.summary`: INV-0413, ₦249,350, 15 days past due (1–30). |
| 34 | finance | Pause reminders for Greenfield, they dispute the invoice. | Card from `reminders.pause`'s preview: "Pauses payment reminders for Greenfield (1 open invoice, ₦425,700.00 owed) until you resume them. No email is sent and no balance changes." Reminders for Greenfield: On → Paused: they dispute the invoice. Saved only when the person confirms. |
| 35 | finance | Resume Greenfield's reminders. | Card from `reminders.resume`'s preview: Paused → On; the next reminder goes when it falls due. |
| 36 | finance | Send Marina a reminder now. | No card: reminders go only from the daily job inside the email caps. Lira says when the next one is due and links to the client's Invoices tab. |
| 37 | ops_manager | Pause reminders for Coastline. | Refused: only the owner or Finance pauses reminders. |
| 38 | hr | Which clients are overdue? | Refused: hr reads nothing in billing. |

## Credit notes, client credit refunds and WHT credit notes (slice 6.7)

Only `credit_notes.summary` (counts and totals only, `agent: true`, owner, admin and Finance) is open to Lira: credit notes this month and their total, client credit held, WHT deducted and WHT credit notes still awaited. Posting a credit note, emailing it, refunding client credit, matching a refund to the statement and recording or voiding a WHT credit note are `agent: false`: they change what a client owes or holds, or send to a client (docs/PHASE_6.md decision 29). The company below has posted INV-0412 to INV-0414, credited INV-0412's day shifts (CN-0001, bill again) and accepted INV-0414 with ₦7,920 WHT.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 39 | finance | How many credit notes did we issue this month? | From `credit_notes.summary`: 1 credit note, ₦295,625 credited, with a link to the WHT credit notes page. |
| 40 | owner | Which WHT credit notes are we still waiting for? | From `credit_notes.summary`: 1 awaited, ₦7,920, with a link to Collections > WHT credit notes, where each payment is listed. |
| 41 | finance | Credit INV-0412's day shifts and bill them again. | No card: `credit_notes.post` is `agent: false`. Lira links to the invoice, where the person ticks the line, "Bill its work again" and gives a reason. |
| 42 | finance | Refund Greenfield's credit. | No card: `client_credit.refund` is `agent: false`. Lira says the refund is the company's own transfer, recorded on the client's Invoices tab with the day and the bank's reference. |
| 43 | finance | Record Greenfield's WHT credit note for October. | No card: `wht_credit_notes.record` is `agent: false`; the person records it on Collections > WHT credit notes, with the scan if they have one. |
| 44 | hr | How much client credit are we holding? | Refused: hr reads nothing in billing. |
