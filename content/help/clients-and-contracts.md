---
title: Clients and contracts
summary: A client, its sites, and a contract with a rate card. Activating the contract makes the posts you put on the rota.
audience: manager
group: Clients and billing
order: 1
roles: owner, super_admin, admin, ops_manager, finance
industries: all
screens: /app/clients, /app/clients/new, /app/clients/[clientId], /app/clients/[clientId]/edit, /app/clients/[clientId]/contracts/new, /app/clients/[clientId]/contracts/[contractId], /app/clients/[clientId]/contracts/[contractId]/rates, /app/clients/[clientId]/contracts/[contractId]/activate, /app/clients/[clientId]/contracts/[contractId]/agree
updated: 2026-12-23
---
## Add a client

Open [Clients](/app/clients) and choose **Add client**. Only the name is needed now. Before you invoice them, add a billing address and a billing contact on the client's page.

Owners, super admins, admins and operations managers add and change clients and contracts.

## Add a contract

1. On the client's page, choose **Add contract**. It is saved as a draft.
2. Add the **rate card**: what the client pays per shift, hour, visit, month or job, without VAT.
3. Add the **headcount**: each post the client wants staffed, where, which role, which days and hours, and how many people.
4. The draft shows what is still missing, one thing at a time, with a button to it. When nothing is left, choose **Activate contract**. The page lists anything still missing, such as a billing contact. Activation turns the headcount into posts, ready for the rota.

Nothing is billed until the contract is active.

## Work before rates are agreed

If the client hasn't agreed a price, choose **Start without rates** on the Activate page, or **Start a client's rota** on the rota. The work goes on and staff are paid. Its days wait as **No rate agreed yet** on the contract and in [Ready to bill](/app/unbilled), and are never put on an invoice.

When the price is agreed, open the contract's **Rate card** and choose **Agree rates**:

1. Check how the client pays: a month, a shift, an hour or a visit. **Change it** if it's different from what you chose at the start. The days already worked follow it.
2. Enter the price and the date it starts. If the price changed on a later date, **Add a price from another date**. Each day takes the price for its own date.
3. **See what it comes to** shows the days, each price and the total. Check it, then confirm. No invoice is made: the days move to Ready to bill.

One contract is priced all together. If one post's price isn't agreed, close that post and mark its days **Won't be billed**, or wait until every price is agreed.

**A wrong price?** Choose **Take these rates back** on the Rate card, until a draft or an invoice has used them. After that, add a line by hand to the draft if the price was too low, or post it and issue a [credit note](/app/help/credit-notes) if it was too high.

**The client won't pay for some days?** An owner, a super admin or Finance marks them **Won't be billed** on the Rate card, with a reason. They leave Ready to bill, staff are still paid, and the days can be put back.

## Changing rates later

Rates can change freely until the contract is active. After that, **Change rates from** a date adds a new version; the old rates stay on record and end the day before. Past invoices never change.

## Tax on the contract

The contract page shows its VAT treatment and the withholding tax rate on each rate line. Whether the client deducts WHT is set on the client. If you aren't sure which applies, ask your accountant; the app doesn't decide this for you.

## Next

[Bill approved work](/app/help/bill-approved-work).
