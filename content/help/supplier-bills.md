---
title: Supplier bills
summary: Record what you owe suppliers, with the invoice and the withholding tax.
audience: manager
group: Clients and billing
order: 30
roles: owner, super_admin, finance, ops_manager
industries: all
screens: /app/costs/bills, /app/costs/suppliers, /app/costs/bills/pay, /app/costs/bills/tax
updated: 2026-12-26
---
Supplier bills show when buying is switched on for your company.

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
3. Select **Check the rows**. Each row shows as ready, needs fixing or a possible repeat, which also covers a contractor payment to the supplier with the same amount before VAT or invoice number, if your role can see contractor payments. Where the file doesn't say what a bill is for, or about a new supplier, choose it there. Metalira Ops never guesses a tax rate.
4. Tick the rows you want and save. Nothing is saved before this.

An account number in the file is never applied by the upload. A new or different account goes to a second person to approve, then waits 72 hours. Only an owner or Finance's upload saves accounts.

## Approve a bill

An owner, or a Finance person an owner has confirmed, whose role shows Payroll, opens the bill and selects **Approve for payment** or **Reject**. You can't approve a bill you recorded or changed. A bill can't be approved while the supplier's details differ from the bill, its purchase request isn't approved any more, the tax rate has changed, or no bank account is ready. You are warned, but not stopped, when the bills on a purchase request come to more than its estimate, or the supplier also has contractor payments.

## Pay approved bills

1. Open [Pay approved bills](/app/costs/bills/pay). This needs the Payroll part of your role, because bank accounts are kept there.
2. Tick the bills. To pay part of one, change the amount. Tax is taken in proportion.
3. Select **Make the bank file**. Someone who recorded or changed a bill can't put it in a file.
4. Download the file, upload it to your own bank, then select **Mark as paid**. If you didn't upload it, void it.
5. If the bank didn't pay one, open the bill and select **The bank didn't pay this**. The bill then needs approving again, and whoever said it wasn't paid can't approve it or make its next file.

If part of a bill is paid and it can't be paid as it stands, stop it and record only the unpaid part. Never enter the whole invoice again.

Each payment shows in Costs as "Supplier bill paid" on the day you paid it, including any VAT you can't claim. It can only be undone from the bill.

Don't log the bill on [Costs](/app/costs) as well. If you also receive what you bought into Stores and issue it to a site, it is counted a second time.

## Tax to send

[Tax to send and VAT paid](/app/costs/bills/tax) shows, by the month you paid, the withholding tax to send to each tax authority and the VAT on non-resident bills, due by the 21st of the next month. You send it yourself. Download the VAT paid to suppliers, with whether each can be claimed, for your accountant.

## A supplier who isn't resident in Nigeria

Don't pay them the VAT; the bank file leaves it out. The bill shows it as VAT to pay to the tax authority, by the 21st of the month after you pay the supplier. If their invoice shows no VAT, your company may still need to work it out and pay it. Ask your accountant.

## VAT you can claim

If your company is VAT registered and the invoice is dated 2026 or later, each bill records whether its VAT can be claimed. It starts as yes when the invoice is attached. Untick it for purchases used for VAT-exempt sales or not allowed by law. Metalira Ops doesn't share VAT between taxable and exempt work, and takes nothing off your VAT report. Confirm with your accountant.
