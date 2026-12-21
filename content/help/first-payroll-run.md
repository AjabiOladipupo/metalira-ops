---
title: Run payroll for the first time
summary: HR prepares the run, a second person approves it, then you upload the bank file to your own bank.
audience: manager
group: Payroll
order: 1
roles: owner, super_admin, hr, finance
industries: all
screens: /app/payroll, /app/payroll/[id]
updated: 2026-12-21
---
Metalira never holds or moves your money. It works out the pay and makes a bank file; you upload the file to your own bank.

## Before you start

Home shows a **Get ready for payroll** checklist for owners, super admins and HR until the first run is released. It ticks from your real records: the pay day, a pay rate, bank details and an RSA PIN for everyone (it names who is missing), a second person to approve, and the first run. Choose **Hide this checklist** on it if you don't want it.

- **Pay day and pay cycle** are set in [Settings > Company](/app/settings/company). Overtime and other pay rules are in [Settings > Payroll rules](/app/settings/payroll).
- **Approve the timesheets** for the period. Only approved days are paid. See [Approve timesheets](/app/help/approve-timesheets).
- **A second person.** The person who prepares the run can't approve it. You need another owner, super admin or Finance user. If a super admin gave someone Finance or HR access, an owner must confirm it first (see below). See [Invite managers](/app/help/invite-managers).

## 1. Prepare (owner, super admin or HR)

1. Open [Payroll run](/app/payroll) and choose **Prepare a payroll run**.
2. Pick the **Pay period** and, if it isn't the usual one, a pay date. **Preview the run**, then **Prepare the run**.
3. Check the **anomalies**. Blocking ones must be fixed first, for example a worker with no bank details. Acknowledge the others with a note.
4. Choose **Submit to Finance**.

## 2. Approve (a different person: owner, super admin or Finance)

Open the run, check the totals, then **Approve the run**. If something is wrong, choose **Return to HR** with a reason.

HR or Finance access that a super admin gave can't approve or release payroll until an owner confirms it. You will see "An owner needs to confirm your Finance access" and the approve and release buttons will refuse. Ask an owner to press **Confirm** next to your name in [Settings > Team](/app/settings/team). An owner's own grant counts at once.

## 3. Pay

1. An owner or Finance user chooses **Make the bank file** and downloads it.
2. Upload it to your company's bank as you normally would.
3. Back in the run, choose **I uploaded it to the bank** and give the date. This releases the run. It can't be done by whoever prepared the run or made the file.

Once released, payslips go out to workers. See [Payslips](/app/help/payslips).
