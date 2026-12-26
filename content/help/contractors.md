---
title: Contractor payments
summary: Pay people and businesses who aren't employees, with withholding tax.
audience: manager
group: Payroll
order: 15
roles: owner, super_admin, hr, finance
industries: all
screens: /app/payroll/contractors, /app/settings/contractors
updated: 2026-12-26
---
Contractor payments are off until an owner or Finance switches them on in [Settings > Contractor payments](/app/settings/contractors). Contractors are kept apart from employees and are never in a pay run.

## Add a contractor and their account

1. Open [Contractor payments](/app/payroll/contractors).
2. Select **Add a contractor**. Choose **A person, business name or partnership** (tax goes to their State) or **A limited company** (tax goes to the Nigeria Revenue Service), whether they are resident in Nigeria, the State and the TIN.
3. Open the contractor and select **Add an account**. A second person, an owner or Finance, approves it. It can be paid 72 hours after approval. Changing the name or kind means the account must be entered and approved again.

## Pay them

1. Under **Add a payment**, enter the amount before VAT and after any discount, the VAT on their invoice and the kind of work. Metalira Ops works out the withholding tax.
   - Choose **Supply of goods or materials, not by the manufacturer** for goods: 2% for a resident, none for a non-resident.
   - If a foreign supplier has a taxable presence in Nigeria, or the contract includes installation or support, enter the service part as a separate payment under a service choice.
   - Goods bought from the manufacturer have no withholding tax, and no choice here takes none. Don't enter them here; pay them outside contractor payments.
2. A second person approves the payment. Nobody approves their own.
3. An owner or Finance ticks approved payments and selects **Make the bank file**. Download it and upload it to your own bank. Metalira never moves money.
4. When the bank has paid, select **Mark as paid** (only after the file was downloaded). Void the file instead if you never uploaded it.
5. If the bank didn't pay one of them, open it under **Finished**, select **The bank didn't pay this** and say what happened. It leaves the tax list, and you can enter it again.

## Withholding tax

The rate depends on the kind of work and on whether the contractor lives in Nigeria. It doubles without a TIN, up to 20%. [Withholding tax to send](/app/payroll/contractors/tax) lists what you withheld each month and by authority: the State where a person lives, or the Nigeria Revenue Service for a limited company or a non-resident. Pay it by the 21st of the next month. Each paid payment with tax withheld has a certificate to give the contractor. A payment with no tax has no certificate and is not on the list. Confirm the rates and the certificate with your accountant.
