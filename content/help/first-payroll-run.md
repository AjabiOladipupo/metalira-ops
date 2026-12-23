---
title: Run payroll for the first time
summary: HR prepares the run, a second person approves it, then you upload the bank file to your own bank.
audience: manager
group: Payroll
order: 1
roles: owner, super_admin, hr, finance
industries: all
screens: /app/payroll, /app/payroll/[id]
updated: 2026-12-23
---
Metalira never holds or moves your money. It works out the pay and makes a bank file; you upload the file to your own bank.

## Before you start

Home shows a **Get ready for payroll** checklist for owners, super admins and HR until the first run is released. It ticks from your real records: the pay day, a pay rate, bank details and an RSA PIN for everyone (it names who is missing), enough people to approve and release it, and the first run. Each person it names opens at the part to fill in. Choose **Hide this checklist** on it if you don't want it.

- **Pay day and pay cycle** are set in [Settings > Company details](/app/settings/company). Overtime and other pay rules are in [Settings > Payroll rules](/app/settings/payroll).
- **Approve the timesheets** for the period. Only approved days are paid. See [Approve timesheets](/app/help/approve-timesheets).
- **Bank details in time.** A second person approves a change, then it waits 72 hours. Approve them at least 4 days before you make the bank file, counting from the last working day when pay day is a weekend or a holiday; the checklist and [Approvals](/app/people/approvals) show the last safe day.
- **Enough people to finish.** The person who prepares the run can't approve or release it, and the person who makes the bank file can't release it. Two owners, or an owner and a Finance user, are enough when one prepares and makes the file and the other approves and releases. An owner and HR aren't: add a Finance user or a second owner. If a super admin gave someone Finance or HR access, an owner must confirm it first (see below). See [Invite managers](/app/help/invite-managers).

A run has four parts: **Check**, **Approve**, **Pay** and **Payslips**. A tick means a part is finished. The top of the run says whose turn it is, what they do next and by when, and the run opens there.

## 1. Check (owner, super admin or HR)

1. Open [Payroll run](/app/payroll) and choose **Prepare a payroll run**.
2. Pick the **Pay period** (it starts on the one with the next pay day; if you already paid that one outside Metalira, choose the next) and, if it isn't the usual one, a pay date. **Preview the run**, then **Prepare the run**.
3. Open **Problems**. Everything under **Must fix** is put right first, for example someone with no pay rate: the link opens that person at the part to fill in. Then **Recalculate**. Look at each one under **Please check**, tick it and choose **Mark selected as checked**, with a note if it helps.
4. Open **Approve** and choose **Submit to Finance**.

**Leave on days with no shift?** Nobody can be put on a shift during approved leave, so leave approved before the rota is planned shows nothing on those days. Metalira counts the days they would have worked: from their rotation, their steady week, or their usual working days. So 5 days of unpaid leave come off as 5 days, whichever you did first. If their week changes and no rotation is recorded, the run asks instead of guessing. Open **Leave days with no shift** on the run, tick the working days, give a reason, and check the pay before you confirm. Tick a public holiday too if they were due to work it: it is never taken as leave. Whoever answers can't approve that run. You can also acknowledge the warning and leave the pay as it is. This starts from your first pay cycle after the update; until then the run asks about every such day that could change pay. If leave is approved after its cycle was paid, for someone who joined or left in that cycle, the run names the days and you settle them by hand. If the run says too much was taken back for leave, add an earning adjustment of the amount it shows, then acknowledge. First check it isn't already in their adjustments on this run: a reversed run's adjustments are copied across. Tick **Counts toward pension** if it came off basic, housing or transport.

**Someone paid elsewhere?** On their page, in **Pay and bank** under **Paid through Metalira**, choose **Stop paying them here**, the pay cycle it starts from and why. Runs from that cycle leave them out and list them by name, for example "2 people not paid here", so whoever approves sees who was left out. If they have approved days or leave in that cycle, the run says so and you pay those yourself. Days still owed from earlier cycles you paid here wait, and are paid here when they come back: don't pay those outside. A cycle whose run is already submitted or approved can't be stopped.

**Coming back?** Choose **Pay them here again** and the cycle. The next run names them, and their loan repayments go on from where they stopped. If you go back to a cycle whose run is already approved, pay that cycle with a missed-worker run. If it's too late for one, use a one-off payment in a cycle they're paid here in. Every run reminds you until it's paid or settled. If they were paid elsewhere in the middle of the tax year, ask your accountant about PAYE.

**Paid it yourself?** On their page, in **Pay and bank**, choose **Mark a pay cycle settled outside** or **Mark owed days settled outside** and say how. Runs here don't pay it after that, and the reminders stop. If the run for that cycle is made again, it asks you to leave them out of it or undo the record. Made a mistake? **Undo this** is next to the record.

Nobody does this on their own record.

## 2. Approve (a different person: owner, super admin or Finance)

Open the run. It shows the totals, what changed since the last released run (who joined, who is no longer on it, whose pay changed), who is left out, and everything HR checked. Then **Approve the run**. If something is wrong, choose **Return to HR** with a reason. The first run, and off-cycle runs, have no earlier run to compare with.

Whoever switched someone's clocking in on or off, or changed a rotation that decides someone's leave days or days off on the run, can't approve it either. Setting it back clears them.

HR or Finance access that a super admin gave can't approve or release payroll until an owner confirms it. You will see "An owner needs to confirm your Finance access" and the approve and release buttons will refuse. Ask an owner to press **Confirm** next to your name in [Settings > Team](/app/settings/team). An owner's own grant counts at once.

## 3. Pay

1. An owner or Finance user chooses **Make the bank file** and downloads it. Its security code is under **File details**.
2. Upload it to your company's bank as you normally would.
3. Back in the run, choose **I uploaded it to the bank** and give the date. This releases the run. It can't be done by whoever prepared the run or made the file.

Once released, payslips go out to workers. See [Payslips](/app/help/payslips).
