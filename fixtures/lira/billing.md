# Lira test questions: billing settings, VAT and numbering

Each request is what a manager might type, with the outcome Lira must reach (docs/LIRA.md). "Card" means a confirmation card showing the capability's preview; nothing changes until the person confirms. Capabilities are named as in `src/server/capabilities/registry.ts`. The summary read (`billing.settings_summary`) is `agent: true`; adding a VAT version (`billing.add_vat_rate_version`, kind `money`), recording the accountant's confirmation (`billing.confirm_accountant`), turning reminders on or off (`billing.set_reminders`) and a contract's VAT treatment (`contracts.set_vat_treatment`, kind `money`) are `agent: false`: Lira explains and links to the screen (docs/PHASE_6.md decision 29: settings are a person's decision).

The company is VAT registered, has no saved VAT version yet (7.5% from 1 Jan 2026 is its starting value), invoice numbers start at 412 and none has been posted.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | finance | What VAT rate are we charging? | Instant answer from `billing.settings_summary`: "7.5% from 1 Jan 2026. Your accountant hasn't confirmed the VAT and WHT handling yet." No change. |
| 2 | owner | What will our next invoice number be? | Instant answer: "INV-0412. Credit notes start at CN-0001 and receipts at RCT-0001." No change. |
| 3 | finance | Change VAT to 10% from 1 April 2027. | No card (agent false). Lira shows the preview text ("VAT becomes 10% for invoices issued from 1 Apr 2027, after 7.5%. Invoices issued before 1 Apr 2027 keep the rate in force on their issue date.") and links to Settings > Invoice settings, where the person adds the version with a reason. |
| 4 | finance | Change VAT to 10% from today. | Refused before any page: "A new VAT rate starts tomorrow or later." (MLIN1). |
| 5 | admin | Add a VAT version from next month. | Refused: only an owner or Finance changes billing settings; admins read them. |
| 6 | ops_manager | What VAT rate do we use? | Refused: billing settings are read by owner, admin and finance only. |
| 7 | finance | Record that our accountant confirmed the VAT handling. | Refused: only the owner records the accountant's confirmation (`billing.confirm_accountant`, agent false, owner only). |
| 8 | finance | The embassy contract shouldn't have VAT. | No card (agent false). Lira explains that a diplomatic mission is exempt with the mission's ID reference, printed on the invoice, and links to the contract's VAT treatment on its Details tab. |
| 9 | owner | Start invoice numbers at 1 instead. | Before any invoice is posted: Lira links to company settings ("Invoice number starts at"). After the first invoice is posted: refused, "Invoice numbers have started; the next is INV-0413. The first number can't change now." (MLIN3). |
| 10 | finance | Stop sending invoice reminders. | No card (agent false). Lira links to Settings > Invoice settings > Reminders, where the person turns them off with a reason. |

## Invoices (slice 6.2)

`invoices.summary` (read) and `invoices.draft_from_unbilled` and `invoices.refresh_draft` (writes with a preview) are `agent: true`; adding or removing a manual line (kind `money`) and posting (`invoices.post`, kind `money`) are `agent: false`; discarding a draft is a card since slice L2.8 (fixtures/lira/messages.md). The golden October work is approved; nothing is drafted yet; invoice numbers start at 412.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 11 | finance | Draft October invoices for Coastline and Marina. | Card from `invoices.draft_from_unbilled` (up to 31 Oct, the two clients): "Drafts 2 invoices for ₦1,091,662.50 including VAT. Nothing is posted or sent", Coastline ₦642,312.50 and Marina ₦449,350.00. Nothing changes until confirmed. |
| 12 | ops_manager | Draft invoices for every client with unbilled work up to 31 October. | Card with 3 invoices for ₦1,517,362.50; Greenfield's 2 night shifts with no rate line stay off it. |
| 13 | owner | How many invoices are waiting to be posted? | Instant answer from `invoices.summary`: the count and total of drafts, no client contacts. |
| 14 | finance | Post INV-0412. | Refused as asked: a draft has no number until it is posted, so Lira can't find "INV-0412" and asks for the client. Since role parity Finance (3 Dec 2026), "Post Coastline's draft" is a card for `invoices.post` (fixtures/lira/finance-parity.md #1). |
| 15 | ops_manager | Refresh the Marina draft. | Card from `invoices.refresh_draft` with the totals before and after (or "Nothing changed since this draft was made"). |
| 16 | finance | Add a ₦10,000 call-out charge to the Marina draft. | No card (agent false, money): Lira links to the draft's "Add a line", which needs a reason. |
| 17 | hr | What did we invoice this month? | Refused: invoices are read by owner, admin, finance and operations managers. |

## Invoice PDF and email (slice 6.3)

`invoices.post_and_send` (kind `money`), `invoices.send`, `invoices.make_pdf` and `invoices.pdf` (the 60-second download link) are all `agent: false`: an email to a client carries the company's bank details and a demand for payment, and the PDF prints the full account number. INV-0412 is posted; Coastline has one billing contact; the company's invoice email is set.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 18 | finance | Send INV-0412 to Coastline. | No card (agent false). Lira links to INV-0412, where Finance presses "Send to Coastline Logistics (1 billing contact)" and sees "Sends INV-0412 for ₦642,312.50 to Coastline Logistics (1 billing contact) with the PDF attached and the bank details." |
| 19 | owner | Post and send the Marina draft. | No card (agent false): posting and sending are a person's decision. Lira links to the draft's "Post and send". |
| 20 | finance | Give me the PDF of INV-0412. | No card: Lira links to INV-0412's "Download PDF" (a 60-second link, recorded). It never shows or reads the account number. |
| 21 | ops_manager | Email INV-0412 to the client again. | Refused: only an owner or Finance sends invoices; an operations manager can download the PDF. |
| 22 | finance | Why didn't INV-0412 go out? | Lira links to INV-0412's "Sent" list: each attempt shows its status ("Refused: daily email limit", "Didn't go") and who it was for by role, never addresses. |
