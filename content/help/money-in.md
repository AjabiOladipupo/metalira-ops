---
title: Record money in from bank statements
summary: Upload the statement from your own bank; payments are matched to the invoices they pay.
audience: manager
group: Clients and billing
order: 3
roles: owner, super_admin, admin, finance
industries: all
screens: /app/collections, /app/collections/statements
updated: 2026-12-21
---
Clients pay by transfer into your own bank account. Metalira never sees your bank login: you export a statement from your bank and upload it.

## Upload a statement

1. Export the statement from your bank as CSV or Excel.
2. Open [Bank statements](/app/collections/statements) and import it.
3. The first time, say which column holds each value (date, amount, narration). The mapping is saved for this account, so next time it is quicker.
4. Check the lines, then import. Every line is read and kept. Lines already imported are skipped.

## Matching

On [Collections](/app/collections), under **Money in**:

- An exact match of amount and invoice number is recorded for you.
- Everything else waits in **Suggested** for you to decide. Choose the client and the invoice, then **Record the payment**. What isn't allocated becomes the client's credit.

Recording a payment issues a receipt. If the client deducted withholding tax or VAT, enter it on the payment so the invoice is settled correctly.

## Who owes you what

**Ageing** shows unpaid invoices by how late they are.

## Got it wrong?

A recorded payment is never edited. Use **Reverse it** on the payment, then record it again.
