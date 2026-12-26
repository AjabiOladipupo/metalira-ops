---
title: Supplier bills
summary: Record what you owe suppliers, with the invoice and the withholding tax.
audience: manager
group: Clients and billing
order: 30
roles: owner, super_admin, finance, ops_manager
industries: all
screens: /app/costs/bills, /app/costs/suppliers
updated: 2026-12-26
---
Supplier bills show when buying is switched on for your company. Nothing is approved or paid here yet.

## Add a supplier

1. Open [Suppliers](/app/costs/suppliers) and select **Add a supplier**. Suppliers and contractors are one list, so a bank account is checked once.
2. An owner or Finance opens the supplier and adds the bank account. A second person approves it, and it can be paid 72 hours later. An operations manager never sees account numbers.

## Record a bill

1. Open [Supplier bills](/app/costs/bills) and select **Record a bill**.
2. Choose the supplier and enter the invoice number, dates, the amount before VAT and the VAT on the invoice. Choose what the bill is for, and attach the invoice.
3. If the bill is for an approved [purchase request](/app/purchases), choose it. An owner or admin can make this required for every bill in Settings > Buying.
4. Metalira Ops works out the withholding tax. It is taken when the bill is paid. Without a tax number (TIN) it is doubled, up to 20%.
5. If one invoice covers design or consultancy and construction, enter two bills with the same invoice number, one for each part.
6. No tax is taken on goods from a supplier who doesn't live in Nigeria. If they have a taxable presence in Nigeria, or the contract includes installation or support, enter the service part as a separate bill.

A bill is never edited. If it is wrong, open it, select **Entered wrongly?**, say why and cancel it. "May be entered twice" means the same supplier has a bill with the same invoice number, or the same total on the same date.

## Upload a list of suppliers to be paid

1. Open [Supplier bills](/app/costs/bills) and select **Upload a list of suppliers to be paid**. Choose an Excel (.xlsx) or CSV file with column titles, up to 500 rows. The file is read and not kept.
2. Match your columns: supplier, amount before VAT and invoice number are needed. The choice is remembered.
3. Select **Check the rows**. Each row shows as ready, needs fixing or a possible repeat. Where the file doesn't say what a bill is for, or about a new supplier, choose it there. Metalira Ops never guesses a tax rate.
4. Tick the rows you want and save. Nothing is saved before this.

An account number in the file is never applied by the upload. A new or different account goes to a second person to approve, then waits 72 hours. Only an owner or Finance's upload saves accounts.

## A supplier who isn't resident in Nigeria

Don't pay them the VAT. The bill shows it as VAT to pay to the tax authority, by the 21st of the month after you pay the supplier. If their invoice shows no VAT, your company may still need to work it out and pay it. Ask your accountant.

## VAT you can claim

If your company is VAT registered and the invoice is dated 2026 or later, each bill records whether its VAT can be claimed. It starts as yes when the invoice is attached. Untick it for purchases used for VAT-exempt sales or not allowed by law. Metalira Ops doesn't share VAT between taxable and exempt work, and takes nothing off your VAT report. Confirm with your accountant.
