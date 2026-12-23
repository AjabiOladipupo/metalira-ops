---
title: Record money in from bank statements
summary: Upload the statement from your own bank; payments are matched to the invoices they pay.
audience: manager
group: Clients and billing
order: 3
roles: owner, super_admin, admin, finance
industries: all
screens: /app/collections, /app/collections/statements
updated: 2026-12-23
---
Clients pay by transfer into your own bank account. Metalira never sees your bank login: you export a statement from your bank and upload it.

## The figures at the top

[Money in](/app/collections) and [Invoices](/app/invoices) start with the same four figures:

- **Owed to you** and **Overdue**: what is left to pay today on your posted invoices, after payments, credit notes and tax the client deducted. Choose a month to count only the invoices issued in it.
- **Received**: payments matched to a client, in the month your bank dates them. Credits still waiting in **Suggested** or **Not matched** aren't counted until you match them. Money you paid back to a client isn't taken off.
- **Not yet billed**: approved work waiting in [Ready to bill](/app/unbilled) up to the last month end, before VAT. The month you choose doesn't change it. Drafts you haven't posted are in neither figure, and a line under the cards says what else is left out, such as a contract with no monthly rate.

Choose a month or a client to narrow the figures. A figure your role can't see says **Not shown**.

## Upload a statement

1. Export the statement from your bank as CSV or Excel.
2. Open [Bank statements](/app/collections/statements) and import it.
3. The first time, say which column holds each value (date, amount, narration). The mapping is saved for this account, so next time it is quicker.
4. Check the lines, then import. Every line is read and kept. Lines already imported are skipped.

## Matching

On [Money in](/app/collections), below the figures:

- An exact match of amount and invoice number is recorded for you.
- Everything else waits in **Suggested** for you to decide. Choose the client and the invoice, then **Record the payment**. What isn't allocated becomes the client's credit.

Recording a payment issues a receipt. If the client deducted withholding tax or VAT, enter it on the payment so the invoice is settled correctly.

## Paid, but not on a statement yet

When a client has paid and your statement doesn't show it yet, open the invoice and choose **Mark as paid**: the date (up to 60 days back), the amount, and whether it was a bank transfer, a cheque or cash. Before you confirm, you see what the client will still owe and whether reminders stop. It only records what you were told; no money moves.

- The invoice reads "Paid, entered by hand, not yet seen on a statement". The money has its own figure, **Entered by hand**, and is not in **Received**.
- When the statement comes in, Money in asks about a bank credit that may be the same money. **It's the same payment** links the two, so it is counted once. If the bank shows another amount, use the bank's figures instead. If it is another payment, say so and match it as usual.
- Cash gets a receipt at once. A transfer or cheque gets one when your bank shows it.
- **Entered by hand** on Money in lists these payments. Some ask for a look: cash someone else should check, a payment no statement has shown after 7 days, one the statement for its day doesn't show, and one entered again after being reversed. Home shows how many.
- Entered by mistake? Reverse it there with a reason. The invoice owes it again.

An owner, a super admin or Finance does this. If you run the company alone, you can do all of it yourself.

## Who owes you what

**Owed by age** shows how late the unpaid money is. **Ageing** lists it by client and invoice.

## Got it wrong?

A recorded payment is never edited. Use **Reverse it** on the payment, then record it again.
