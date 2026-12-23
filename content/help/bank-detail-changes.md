---
title: Bank-detail changes and why two people are needed
summary: A changed account number is the easiest way to steal pay or client payments, so a second person checks every change.
audience: manager
group: People and leave
order: 2
roles: owner, super_admin, admin, hr, finance
industries: all
screens: /app/people/approvals, /app/settings/bank-account
updated: 2026-12-21
---
## Why two people

If one person could change where pay or client payments go, one mistake or one bad actor could send money to the wrong account. So the person who asks for a change can never approve it.

## A worker's bank details

1. On the employee's page, in **Pay and bank**, choose **Change bank details** and say why (for example "Moved to GTBank, letter on file").
2. A second person (an owner, super admin, HR or Finance user) opens [Bank-detail approvals](/app/people/approvals), checks the new account against the employee's own letter or statement, and approves it.
3. The change waits 72 hours before it is used. In that time anyone allowed can **stop** it if the employee didn't ask for it.

Bank details in a people import wait for a second person in the same way.

HR or Finance access that a super admin gave can't approve a worker's bank-detail change until an owner confirms it. Ask an owner to press **Confirm** next to that person in [Settings > Team](/app/settings/team). An owner's own grant counts at once.

## Your company's own account (where clients pay)

Open [Where clients pay](/app/settings/bank-account). Add or change the account and **Send for approval**. A second owner, super admin or Finance user checks it against your bank's own letter or statement and approves it. Finance or HR access a super admin gave can't approve it until an owner confirms that access in [Settings > Team](/app/settings/team). It then waits out 72 hours, or 7 days if someone new was involved, before invoices show it.

If you are the company's only owner and nobody else can approve, the page offers **Confirm on your own**. It asks for your password, waits 7 days, and emails every owner a link to cancel it.

Clients' invoices say the account has been checked once you verify it in [Bank account verification](/app/settings/bank-account/verification).
