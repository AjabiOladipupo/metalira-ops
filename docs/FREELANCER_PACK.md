# Freelancer pack (planned 2 Dec 2026)

A set of changes for services companies: agencies, consultants, freelancers and sole proprietors who invoice clients (`organisations.business_type = 'services'`, `src/lib/modules.ts`; the setup path is in docs/PHASE_3.md slice 3.0). Workforce companies (`business_type = 'workforce'`) see no change from anything here.

Status: the owner made the decisions below on 2 Dec 2026 and answered the open questions the same day ("Owner's answers" below); the pack has go-ahead and merge approval. FP.1 and FP.2 are built together in one pull request. Read with docs/PHASE_6.md (invoicing and collections) and docs/RULES_NIGERIA.md.

## Goal

A one-person consultancy can sign up, add a client, send a quote, bill a deposit, invoice the rest and see what it is owed, without a site, a roster or a second manager, and without weakening the safeguards that protect larger companies.

## Owner's decisions (2 Dec 2026)

**a. Solo path to change the company bank account.** Today a change needs a second approver: an owner or Finance user who is not the requester (migration `20261119110000_organisation_bank_accounts.sql`, constraint `approved_by <> requested_by`, refusal MLOB1; CLAUDE.md rule 10). Only the company's first account skips this (`single_approver`, once per company, during setup). A freelancer has nobody else to approve. The owner wants a safe solo path when the company has exactly one eligible approver. Design below, for security review. **This changes CLAUDE.md rule 10 for one narrow case; the rule's text changes only after the security review signs the design off.**

**b. No site or geofence for digital freelancers.** A services company records jobs and invoices them without a site. Today `record_job` needs one of the contract's client sites (`recordJobSchema.siteId` in `src/server/business/invoicing/jobs.ts`, refusal MLJB4 in `20261127110000_unbilled.sql`), and `work_units.site_id` is `not null`. Site-based companies keep today's rule.

**c. Quotes (estimates).** New: create a quote, send it (the person sends it, or the app emails it when they click Send), and when the client accepts, turn it into a contract or a draft invoice.

**d. Deposits and billing in advance, for services companies only.** Phase 6 decision 3 says billing is always in arrears. The owner approves an exception for services companies: a deposit invoice before the work, and a final invoice that deducts it. VAT and WHT follow docs/RULES_NIGERIA.md; the accountant answered the rest on 4 Dec 2026 (section d).

**e. Consultancy WHT default of 5% for freelancers.** The owner's decision (2 Dec 2026, replacing the 2% first planned), consistent with the WHT Regulations 2024 and the accountant's 1 Dec 2026 answer, so nothing is pending. Recorded in docs/RULES_NIGERIA.md under "Owner's decisions (decided)".

**f. Later, not now:** taking cash and POS payments through a POS platform integration.

## Owner's answers (2 Dec 2026)

1. **Hold length** (a, question 1): **7 days**.
2. **Cancel link** (a, question 2): works **without signing in**, and cancelling **signs that user out everywhere** (every session of the requester).
3. **Second approver joins during the hold** (a, question 3): the request goes **back to normal two-person approval** (pending, needing that person's approval, with the normal 72-hour hold after it).
4. **Finance alone** (a, question 4): **no**, the solo path is for an **owner only**.
5. **Metalira support** (a, question 5): **not notified** of solo changes.
6. **Unpaid invoices during a solo change** (a, question 6): **warn, don't block**.
7. **Placeholder or nullable site** (b): the **hidden "No fixed site" placeholder** per client, for services companies only. Freelancers never see or pick it; it has no geofence. Site-based companies are unchanged.
8. **Quotes' client online accept link** (c): **now**, in FP.4 (not later).
9. **Consultancy WHT default** (e): **5%**, editable per rate line, consistent with the accountant (no longer pending).

## a. Solo bank-account change: design for review

### When the solo path is open
- The requester is an owner (not Finance alone, not admin), and is the **only** member of the company with a role that can approve (owner or Finance). Counted in the database, under the organisation row lock, at request time.
- The company already has an account in force (the first account keeps its existing path).
- The requester's sign-in email has not changed in the last 14 days, and their account is at least 7 days old in this company. (A takeover often starts by changing the email.)
- At most one solo change per company in 30 days.
- The path closes by itself: once a second owner or Finance user exists, a new request needs the normal second approver. No setting to turn it on or off.

### Safeguards
1. **Fresh sign-in.** The request needs a re-authentication in the last 5 minutes (Supabase reauthentication code sent to the verified email, or the password again). Checked on the server, not only in the browser.
2. **Email with a cancel link.** On request, an email goes to every owner's verified address: the bank name, account name and last 4 digits only, when it takes effect, and a **Cancel this change** link. The link is single-use, signed, expires when the hold ends, and cancels **without signing in** (an attacker holding the session can't stop the real owner cancelling). Opening the link shows a confirm button, so mail scanners that follow links don't cancel by accident.
3. **Longer hold.** 7 days instead of 72 hours (owner's answer 1). Invoices posted during the hold keep printing the old account (`public.org_bank_account_as_of` already answers by moment).
4. **Banner during the hold.** Invoice previews, drafts, the post screen and Settings > Billing show: "Your bank account on invoices changes to ••••1234 on 9 Dec 2026. Not you? Cancel the change." A reminder email goes 24 hours before it takes effect.
5. **Audit.** A new event `billing.bank_account_solo_change` on request, and `..._cancelled` or `..._applied` after, with the channel. Account numbers never reach `audit_log` in clear (as today).
6. **Lira never involved.** The request, cancel and any reveal stay `agent: false`. Lira may only say a change is on hold and link to Settings.
7. **If a second approver joins during the hold.** The request moves back to `pending` and needs that person's approval, with a fresh 72-hour hold after it (owner's answer 3).
8. **Cancelling signs the requester out everywhere** (owner's answer 2). **Unpaid invoices** under 30 days old give a warning, never a block (owner's answer 6). Metalira support is not told (owner's answer 5).

### Database shape (sketch)
- `organisation_bank_accounts` gains `solo_change boolean not null default false`. The status check allows `approved_by is null` with `applies_after = decided_at + interval '7 days'` only when `solo_change`. The `approved_by <> requested_by` check stays as it is (null passes a check).
- A trigger decides `solo_change` itself (never from the insert), from the conditions above, inside the existing request path (`company_bank.request`). A partial index or a count check enforces one in 30 days.
- A table for cancel tokens (hash only, expiry, used_at), insert-only, readable by nobody but the server.

### Open questions (answered by the owner on 2 Dec 2026: see "Owner's answers" above)
1. Hold length: 7 days, or 5, or 10?
2. Should the cancel link work without signing in (proposed yes), and should cancelling also sign out every session of that user?
3. If a second approver joins during the hold: back to pending (proposed), or let the hold finish?
4. Should Finance alone (a company whose only approver is a Finance user) get the solo path? Proposed no: owner only.
5. If the owner's email itself is compromised, the email safeguards fail. Is a mandatory 7-day hold plus the in-app banner enough, given there is no SMS (CLAUDE.md rule 8)? Should Metalira support be told of every solo change?
6. Should a solo change be blocked while any invoice is unpaid and less than 30 days old (fewer clients paying the wrong account), or only warned?

### As built (FP.3, branch `slice/fp-3-solo-bank`, 3 Dec 2026)

Owner's answers (2 Dec 2026): owner only, and only when no other owner or finance user exists; fresh password sign-in; 7-day hold; emailed cancel link that works signed out and signs that user out everywhere; a second approver joining mid-hold sends it back to normal two-person approval; warn (not block) on unpaid invoices; Metalira support not notified; Lira never involved. **3 Dec 2026: yes to a reminder email about 24 hours before the hold ends, with the cancel link.**

Migration `20261203130000_solo_bank_change.sql` decides and enforces all of it. Fixes from the security review of the first build:

- **H1, fresh password, no recent recovery.** Confirming alone needs a sign-in **with the password** in the last 5 minutes: the access token's `amr` claim must hold a `password` entry that recent and no `recovery` entry, and its session must still exist and have started that recently (`private.fresh_password_sign_in`). An emailed link (otp, magic link, recovery) never counts. The path is closed for 14 days after a recovery or sign-in link was sent (`auth.users.recovery_sent_at`; Supabase sets it for both), a session opened from a recovery link, or a password chosen from an emailed link (`app_metadata.password_set_at`) (`private.solo_recent_recovery`, status `recent_recovery`).
- **H2, an approver removed or demoted.** A trigger on memberships records every owner or finance user removed or given a role that doesn't approve (`private.company_bank_approver_departures`, insert-only). For 30 days after, the solo path is closed in that company (status `approver_left`). When the change leaves one approver or none, the person who left is emailed ("You no longer approve bank account changes … if you didn't expect this, tell the company's owner straight away"), once, from a sweep that runs after team changes, on the bank account page and daily.
- **H3, Sentry.** `/bank-change/cancel/<token>` and bare `<uuid>.<secret>` tokens are scrubbed from every event field, transaction and span names and SDK metadata included (`src/lib/observability/scrub.ts`).
- **Mediums.** The cancel link belongs to one hold (unique per change, owner and hold end; refused once the hold moves). Password re-entry for confirming alone is limited to 5 in 15 minutes per user (`private.solo_reauth_allowed`, counted before the password goes to Supabase Auth). Every write to the company bank account needs a live session (`private.session_live`), so the access token of a user the cancel link signed out stops working there at once. `post_invoice` locks the company's on-hold and in-use bank account rows and reads which is in force at the clock (`clock_timestamp()`), and the cancel checks the hold's end at the clock too, so a cancel and a posting at the very end of a hold can't disagree; `posted_at` is that clock moment, so the PDF (which reads at the earlier of `posted_at` and the end of the issue day) reads the same account. On-hold rows are locked before the in-use one, the order the apply job (pg_cron, every 5 minutes) takes them in, so the two can't deadlock.
- **Reminder.** `private.solo_bank_reminders_due` lists holds ending within 36 hours whose reminder hasn't gone; the daily job always runs 12 to 36 hours before the end, so the email arrives about a day ahead. Sent to every owner with the same cancel link, recorded once per hold (`private.solo_bank_reminders`), retried while the hold runs.

**New member, 7-day hold (owner's answer, 3 Dec 2026).** A normal two-person change gets the solo safeguards instead of the 72-hour hold when the person who asked for it joined the company, **or** the person who approved it became an owner or finance user, less than 7 days before the approval (any role for the requester, so an admin who asks counts too). The database decides it on approval from the requester's `memberships.created_at` and the approver's `memberships.approver_since` (`new_approver_hold`, set by the approve trigger, never by the client). `approver_since` is kept by an ENABLE ALWAYS trigger: the start of the membership for someone who joined as owner or finance, the moment of a role change into owner or finance, cleared for other roles, and never written directly (security re-review M-A: promoting a long-standing supervisor or admin to finance doesn't skip the hold). The solo path's 7-day wait (`too_new`) counts from it too. So: the account waits 7 days, every owner is emailed the cancel link, and the 12–36 hour reminder goes as for a solo change. Finance users get the approved email with the 7-day date. The bank account page says why it waits. A link cancel is audited (`billing.bank_account_new_approver_hold_cancelled`).

Fixes from the second reviews (money and security, 3 Dec 2026):

- **No change takes effect before its email went (security M2).** A solo or new-member change is not in force, and the apply job won't activate it, while `approved_notified_at` is empty. The email sweep marks it only once an owner's cancel-link email was accepted, only with at least 24 hours of the hold left (security re-review L-2: the database refuses a later mark, and the sweep stops sending 10 minutes before that), and never after bad input or a give-up. A change stuck that way shows "Not in use: email not sent" and an approver can stop it.
- **Every password change closes the path for 14 days (security H1).** A trigger on `auth.users` records each change of the password hash in `private.password_changes` (insert-only), whatever path made it (app, Auth API, emailed link); `private.solo_recent_recovery` counts any in the last 14 days. Local `supabase/config.toml` sets `secure_password_change` and `require_current_password`. **The owner must turn on the same two settings (Secure password change, Require current password) in the production Supabase Auth dashboard.** Password-reset requests anyone can trigger for an address keep the path closed: that fails closed (the owner then uses the normal path or waits), accepted. Supabase Auth rewriting a stored hash for its own reasons (hash re-encryption or key rotation, or upgrading an imported non-bcrypt hash at sign-in) also counts as a change and closes the path for 14 days (security re-review L-1): it fails closed, accepted.
- **A cancel by link (security M1)** closes the solo path in that company for 30 days (status `cancelled_by_link`) and clears that user's `password_set_at`.
- **Approver departures (security L6):** the trigger also fires when a membership's user or company changes.
- **Accepted windows (security L2, L5).** A signed-out user's access token can still read for up to its lifetime (the JWT expiry: 15 minutes locally, keep production the same or shorter); every bank-account write already checks `private.session_live`, so we don't add that check to every RLS read. The 5-in-15-minutes password limit covers the app's confirm action; Supabase Auth's own rate limits cover sign-in itself.
- **Follow-up, later (security re-review L-3).** After a cancel by link signs the user out everywhere, their old access token still works for mutations other than the company bank account until it expires (bank-account writes check `private.session_live`). Fix later by checking the live session in `private.session_uid()` or in `mutate()`.
- **Resend click tracking (security L3)** must stay off for the sending domain (it's a domain setting in Resend, not per email), so the cancel link is never rewritten through a tracking host. Owner keeps it off.
- **Revert at the clock (money M1).** A second approver joining mid-hold sends the change back using `clock_timestamp()`, in the trigger and in `memberships_solo_bank_revert`, so a long transaction can't revert a change that has already taken effect.
- **Unpaid invoices (money M2).** The warning now says the outstanding invoices keep showing the current account, so keep it open until they're paid, and new invoices from the date the change takes effect show the new one.
- **Backdated issue dates (money M3).** `post_invoice` refuses (MLINO) an issue date whose account in force has since been replaced, with "Your company bank account changed on <date>, after this issue date. Use today's date, or <date> or later, so the invoice shows the account in use." The draft shows the same blocking warning (`bank_account_replaced`, from `invoice_issue_bank`).
- **Draft hash (money L2).** The draft's hash carries the bank account it would print, so a draft made before the account changed is stale. Drafts made before this deploys become stale once.
- **`posted_at` (money L3)** is `clock_timestamp()` read after the bank-account lock, so the PDF reads the same account (tests in `tests/rls/solo-bank-posting.test.ts`, L4).

### CLAUDE.md rule 10 wording (approved by the owner 3 Dec 2026; applied to CLAUDE.md)

> 10. **Two-person rule**: payroll release and bank-detail changes need a second approver. One exception, for the company's own bank account only: an owner who is the company's only owner or finance user may confirm their own change alone, after typing their password in the last 5 minutes. It then waits 7 days (invoices keep the old account), every owner is emailed a cancel link that works without signing in and a reminder about a day before it applies, and it goes back to two-person approval if a second owner or finance user joins. A change requested by someone who joined the company, or approved by someone who became an owner or finance user, less than 7 days ago gets the same 7-day hold, cancel link and reminder. Cancelling by link closes the solo path for 30 days and asks the owner to set a new password. The path stays closed for 30 days after an owner or finance user is removed or demoted, and for 14 days after a password reset or an emailed sign-in link. Lira is never involved. Worker bank details and payroll release have no exception.

## b. Jobs and invoices without a site

### Chosen: a hidden "No fixed site" site per client (owner's answer 7; built in FP.2)
- When a services company adds a client (or turns a contract's sites empty), the server makes one client site called "No fixed site" (`sites.kind = 'client'`, no geofence, a new flag `sites.is_placeholder = true`) and links it to the client's contracts.
- `record_job` for a services company fills the site with that placeholder when none is given; the screen hides the site picker for services companies with one placeholder site.
- Placeholder sites never show in site lists, Roster, Live attendance, the geofence warnings (`sites.without_geofence`) or the worker app. They can't take posts or punches (a trigger refuses).
- **Why:** `work_units.site_id`, invoice line grouping (`contract_id, site_id, role, band, unit`), the head-office guard (MLHO4) and Phase 7's site P&L all assume a site. A placeholder keeps them all working without a nullable column rippling through each.

### Not chosen: a nullable site for services companies
- `work_units.site_id` nullable only when the company is services and the unit is a job. Every reader that joins on site (unbilled, invoices, PDFs, the Revenue Layer) must handle null. More honest data, more code to change and review. Recommended only if the owner dislikes a hidden site appearing anywhere (for example on the invoice PDF's site column, which would print nothing for a placeholder).

Workforce companies: no change. A workforce `record_job` still needs a real contract site (MLJB4).

## c. Quotes

- **Tables:** `quotes` (client, title, issue date, valid until, status: draft, sent, accepted, declined, expired, converted; totals in kobo with `currency`; VAT treatment as the client's contract would have it) and `quote_lines` (description, quantity, unit price, service type, WHT rate). RLS on both; insert-only history of status changes.
- **Numbering:** `QT-0001`, gap-free, from `private.next_billing_number` with a new kind `quote` (add it to `billing_sequences_kind_value`). A number is given when the quote is **sent**, never to a draft, as invoices get theirs at posting (docs/PHASE_6.md decision 1). A quote is not a tax document, so a separate sequence keeps invoice numbers continuous.
- **Send:** a PDF (the invoice template's layout, titled "Quote"). The person downloads or shares it themselves, or presses **Email to client**, which sends through Resend to the client's billing contact. No sending without a click.
- **Accept:** a person records the client's acceptance (date, who, how: email, signed copy, verbal), or the client accepts through an **online accept link** in the quote email (owner's answer 8: now, in FP.4; signed, single-use, expires with the quote, and needs a confirm click so mail scanners don't accept). Then **Make a contract** (contract plus a dated rate card from the lines) or **Make a draft invoice** (lines copied; posted as usual). Either keeps a link back to the quote.
- **VAT on a quote** is an estimate at the rate in force on the quote date; the invoice applies the rate in force on its own issue date (RULES_NIGERIA "Rate and tax point").
- Lira: `quotes.summary` read and, later, a draft-quote card. Sending stays with people.

## d. Deposits and billing in advance (services only)

- **Deposit invoice:** a posted invoice (normal `INV-` number) of kind `deposit`, for a fixed amount or a percentage of a quote or contract, marked "Advance payment". It follows every posted-document rule: never edited, credited to cancel.
- **Final invoice:** when the work is billed, a line "Less: deposit, INV-0123" deducts the deposit's pre-VAT amount, so VAT and expected WHT on the final invoice are on what is left. A deposit can be deducted once; the database tracks how much of it has been used.
- **Unused deposit** (job cancelled): a credit note on the deposit invoice (needs 6.7), then a refund recorded as 6.7's `record_credit_refund`.
- **Where the rules are clear (docs/RULES_NIGERIA.md):** VAT's tax point is the earliest of invoice issued and payment received (NTA s.146), so the deposit invoice carries VAT at issue. WHT is always on the amount before VAT. A small business shows no VAT line on either invoice. Credit-note handling after WHT was deducted follows "Credit notes" in the accountant's answers.
- **Answered by the accountant (4 Dec 2026)** (docs/RULES_NIGERIA.md "Accountant's answers (4 Dec 2026)", answers 4 to 8; as the owner reported them). The questions as asked, and the answers:
  1. Is VAT on the final invoice worked out on the balance after the deposit, with the deposit's VAT shown as already invoiced? **Yes.** VAT strictly on the remaining balance (total contract value − deposit). The final invoice shows the gross contract sum, the deposit already invoiced or paid with its VAT, and the net balance subject to new VAT.
  2. Does a client deduct WHT on the deposit payment, at the same line rate, and is the final invoice's expected WHT only on the remaining pre-VAT amount? **Yes.** WHT is deducted when the deposit is paid, at the applicable rate on the deposit's pre-VAT value; the final invoice's expected WHT is strictly on the remaining pre-VAT balance.
  3. A deposit refunded after the client deducted WHT on it: the same as a credit note after payment? **Yes.** Refund only the net cash received; the company keeps the WHT credit note as an asset against its Companies Income Tax.
  4. A deposit received by transfer before any invoice: a tax point the app must invoice at once? **Yes.** Receipt of a payment, an advance deposit included, is an immediate tax point requiring a tax invoice or deposit receipt showing VAT.
  5. Wording a deposit invoice must print? **Yes:** every statutory tax-invoice particular: the supplier's name, address and TIN; the customer's name and address; a sequential invoice number; the date of supply or payment; a description that says "Advance Deposit for [Service]"; the gross amount, the VAT rate (7.5%) and the VAT amount.
- **What this means for FP.5** (to plan with the owner):
  - The "Less: deposit, INV-0123" line deducts the deposit's pre-VAT amount, as planned (answers 1 and 2). The final invoice also prints the gross contract sum and the deposit's VAT as already invoiced.
  - The deposit invoice's description reads "Advance Deposit for <service>" in place of "Advance payment" (answer 5), with its date of supply or payment.
  - A statement credit that names no invoice but is a client's deposit needs a deposit invoice (or receipt) dated the day it was received (answer 4). Proposed: Collections offers "Make a deposit invoice for this payment" on an unmatched credit, posted with the bank's value date as its date of payment; nothing is made without a person.
  - A small business (not VAT registered) still prints no VAT line on either invoice (the 1 Dec answer); answer 5's VAT rate and amount apply to a registered company. To check with the accountant (docs/RULES_NIGERIA.md "To check against the 1 Dec 2026 answers").
  - Proposed reading of "deposit paid" (answer 1): the deposit invoiced and posted is deducted, whether or not it has been paid yet, because its VAT was charged at its own tax point. Owner to confirm.

## e. Consultancy WHT default

- A new service type, **consultancy or professional services** (`consultancy`), defaults to **5%**, editable per line: the owner's decision of 2 Dec 2026, the same rate the Withholding Regulations 2024 (docs/RULES_NIGERIA.md) and the accountant's 1 Dec answer give for consultancy, technical, management and professional fees. Services companies are offered it and their new rate lines start on it; workforce companies see no change.
- A client that deducts a different rate shows as a WHT variance (it never blocks the match). The default changes nothing a client actually deducts.

## f. Later: POS-platform integration

Cash and POS card takings through a POS platform's export or API, matched like bank lines. Not now. It must keep CLAUDE.md rule 6 (Metalira never holds money) and store no customer payment-provider credentials; that needs its own decision first.

## Slices (one pull request each)

### FP.1 Consultancy WHT default (decision e)
- Default 5% on services companies' consultancy and professional-services rate lines; hint in the rate-card form ("5% on consultancy and professional fees; change it if your client deducts another rate").
- **Done when:** a new services company's consultancy line starts at 5% and can be changed; workforce companies are unchanged; RULES_NIGERIA records the decision (not pending).
- money-reviewer.

### FP.2 Jobs without a site (decision b)
- Migration: `sites.is_placeholder`, the placeholder trigger and hiding rules, `record_job` filling the placeholder for services companies only. As built (migration `20261202100000_freelancer_no_site.sql`): RLS hides placeholder sites and their contract links from every signed-in reader; a services company's contracts are linked to the placeholder on insert and at activation (which then needs no visible site and asks no geofence of it); `record_job` takes a null site for services companies only; invoice lines leave the placeholder's name out. Security review fix-up (`20261203120000_freelancer_no_site_client.sql`, M1): a placeholder links only to its own client's contracts (MLCO2, every writer) and `record_job` checks the site's client is the contract's (MLJB4). Accepted lows: whoever may record a job (Finance included) can, through `record_job`, make the client's placeholder and link it to a live contract (hidden, audited, no other effect); the invoice line leaves out a site by its name, and the reserved-name check is `NOT VALID`, so a real site already named exactly "No fixed site" before FP.2 would lose its name on invoice lines (none expected).
- **Done when:** a services company records a job for a client with no sites and drafts its invoice; the placeholder appears in no site list, roster or worker screen; a workforce company's `record_job` without a site is still refused (MLJB4).
- money-reviewer (work units feed invoices), security-reviewer (definer function change).

### FP.3 Solo bank-account change (decision a)
- Migration and server code as designed above; cancel-link route; banner; emails.
- **Done when:** a single-owner company changes its account with a fresh sign-in, the old account prints for 7 days, the cancel link stops it, and the path is refused the moment a second owner or Finance user exists; the security review has no high or medium findings open; CLAUDE.md rule 10 updated to name the exception.
- **security-reviewer (required, before any code merges) and money-reviewer.**

### FP.4 Quotes (decision c)
- Tables, `quote` numbering kind, PDF, email on click, accept, convert to contract or draft invoice.
- **Done when:** a quote gets `QT-0001` only when sent, emails only on click, and an accepted quote becomes a contract with its rate card or a draft invoice with the same lines and totals to the kobo.
- money-reviewer, security-reviewer (outbound email, new tables).

### FP.5 Deposits and the final invoice (decision d)
- Deposit invoice kind, deduction line, usage tracking, refund through credit notes.
- **Done when:** a 50% deposit and the final invoice together charge exactly the quote's total, VAT and expected WHT, to the kobo, using the accountant's answers; a cancelled job's deposit is credited and refunded through 6.7.
- **money-reviewer (required)**, security-reviewer. **Unblocked (4 Dec 2026):** the accountant answered the five questions in d. Built 4 Dec 2026 (see "What FP.5 built").

### What FP.5 built (4 Dec 2026, `slice/fp-5-deposits`, PR open)

Migration `20261206030000_deposits.sql`, no new table: columns on `invoices` (`kind` regular or
deposit, `deposit_service`, `deposit_base_kobo`, `deposit_percent_bps`, `deposit_paid_on`,
`deposit_statement_line_id`) and `invoice_lines` (`deposit_invoice_id`, `deduction_vat_kobo`),
which keep their RLS, CR.4 area rows, guards and isolation entries. Refusals MLDP1 to MLDP7.
Pure maths in `src/lib/billing/deposits.ts`, twinned in SQL (`private.deposit_facts`,
`private.deposit_deduction_figures`); the database refuses a draft whose figures differ (MLIN7).

- **Deposit invoice (answers 5, 7, 8).** Invoices > New deposit invoice (services companies;
  owner, super admin, Finance, ops manager): a contract, "Advance Deposit for <service>", a
  fixed amount or a percentage of a sum, the service type and WHT rate. One line at the amount
  before VAT; VAT charged on it now (its own tax point); expected WHT on the amount before VAT.
  Posted with the next `INV-` number like any invoice, never edited, credited to cancel. The
  invoice and PDF print "Advance deposit · billed <date>" or "· date of payment <date>".
- **Final invoice (answers 4 and 5).** On a regular draft of the same contract, "Deduct a
  deposit" adds "Less: deposit, INV-0123": minus the amount before VAT (all that is left, or a
  part), minus the deposit's WHT and VAT for it. The final invoice's VAT is the VAT on its gross
  lines plus the deductions' VAT shares (the VAT on the balance) and its expected WHT is on the
  balance before VAT. The totals print "Gross contract sum", each deposit "(VAT ₦X already
  invoiced)" and "Net balance", then VAT and Total due. A deduction is removed with Remove. Use
  is tracked by the lines: a deposit can't be deducted past what is left (MLDP4), under a
  per-deposit lock taken by drafting, refreshing, posting and crediting.
- **Refunds (answer 6).** A deposit invoice is credited only up to what no final invoice deducts
  (MLDP5); then 6.7's client credit and `record_credit_refund` refund the net cash, and the WHT
  credit and VAT withheld are kept, as 6.7 already does. A deduction is given back only by a
  credit note that clears the whole final invoice, which frees the deposit for its replacement.
- **A deposit paid before any invoice (answer 7).** Collections > Not matched > "Make a deposit
  invoice" (owner, super admin, Finance; services companies) drafts a deposit invoice dated the
  bank's value date for that credit (one per credit, MLDP6). The person posts it, then records the
  payment against it as usual.
- **Small businesses.** A company that isn't VAT registered prints no VAT line on either invoice;
  the footer comes from AC.2's helpers unchanged.
- **Tests:** `tests/unit/billing/deposits.test.ts` (every split, the 1-kobo rounding edge, partial
  and refused deductions, unregistered company, money received, credit notes; golden fixtures
  unchanged), the final-invoice rows in `tests/unit/billing/invoice-pdf.test.ts`,
  `tests/rls/deposits.test.ts` against the real database, and `tests/e2e/deposits.spec.ts` at 390px.

**Claude defaults under the owner's delegation, 4 Dec 2026** (for the owner to confirm or change):
1. **The rounding kobo.** The final invoice's VAT is half_up(gross VAT-able × rate) plus the
   deductions' VAT shares, so the deposit and the final invoice together charge exactly the gross
   sum's VAT and WHT; the final invoice's own VAT can differ by 1 kobo from the rate applied to its
   balance. Claude default under the owner's delegation, 4 Dec 2026.
2. **Only what the client has paid of a deposit is deducted** (replaces "deducted once posted, paid
   or not"). The paid part before VAT is the deposit's amount × what is settled on it (cash, WHT
   and VAT withheld) ÷ its total, rounded down, or all of it once nothing is outstanding; a
   deduction past it is refused (MLDP7, "Record its payment in Collections first"), when drafting
   and again when posting, so a final invoice never prints "Less: deposit" for money still owed
   and no deposit receivable is left stranded. A payment recorded or reversed makes the draft stale.
   Claude default under the owner's delegation, 5 Dec 2026 (review M2).
3. **Same VAT only.** A deposit invoiced with another VAT treatment or rate than the final invoice
   is refused (MLDP3) until the accountant says how to show it. Claude default under the owner's
   delegation, 4 Dec 2026.
4. **A percentage is of a sum the person enters** (the contract or quote total) until FP.4's quotes
   can supply it. Claude default under the owner's delegation, 4 Dec 2026.
5. **A deposit from a statement credit** uses the bank's value date as its one-day period, date of
   payment and tax point: the VAT rate and treatment in force that day (CLAUDE.md rule 3), and its
   accrual VAT is reported in that month in the accountant pack's `vat-by-month.csv` (review L1
   and L2, Claude default under the owner's delegation, 5 Dec 2026; confirm with the accountant); its amount before VAT is the largest whose expected receipt
   (total − expected WHT − VAT withheld) is at most the money received, and the kobo left over stay
   as the client's credit when the payment is recorded. Claude default under the owner's
   delegation, 4 Dec 2026.
6. **Who:** invoice drafters draft deposits and deductions; only owner, super admin and Finance make
   one from a statement credit (it touches Collections). Claude default under the owner's
   delegation, 4 Dec 2026.
7. **Draft contracts** take a deposit (work hasn't started). Claude default under the owner's
   delegation, 4 Dec 2026.
8. **A deduction is credited only in full**, with a credit note clearing the whole final invoice;
   other lines of a final invoice are credited only up to what it charges after its deposits.
   Claude default under the owner's delegation, 4 Dec 2026.
9. **Partial deductions** take VAT and WHT at the rate on the part (capped at what is left); the
   last deduction takes the rest exactly, so a part deducted and then credited can leave the
   remaining kobo of rounding on the next deduction. Claude default under the owner's delegation,
   4 Dec 2026.
10. **A deposit invoice has no "Add a line"**; Lira has no deposit cards (screen only, `agent:
    false`). Claude default under the owner's delegation, 4 Dec 2026.

**Review fixes (5 Dec 2026, money and security reviews of PR #173, no High).** All in the same
migration (not in production yet):
- Money M1: a credit note on a deposit reads what is left of it under its lock. Crediting the rest
  takes exactly the VAT and WHT left; a part is capped at them (`post_credit_note` and
  `composeCreditNote`). A ₦10,000 deposit with ₦5,000.20 deducted and ₦4,999.80 credited gives
  back exactly ₦750.00 of VAT across the two.
- Money M2: default 2 above (MLDP7).
- Money M3: a final invoice that a 100% deposit brings to ₦0 is still reversed, by a credit note of
  ₦0 that gives its deductions back and clears it (`credit_notes.subtotal_kobo` may now be 0, and
  only then).
- Money L1 and L2: default 5 above. L3: a deduction also needs the deposit's client tax settings
  (WHT deducted, VAT withheld) to match the final invoice's (MLDP3). L4: the database checks a
  percentage deposit is its sum at that percentage, and that a deposit for a statement credit
  expects no more than the credit received. L5: posting reads the statement credit `FOR SHARE`.
  L6: deposits are locked in id order before a draft is written; "(VAT ₦0.00 already invoiced)"
  isn't printed; the credit note line that gives a deduction back reads "Deposit deduction
  reversed, INV-0123".
- Security M1: "Make a deposit invoice" needs the Collections and Invoices areas (spec and page).
  L1: refreshing or discarding a deposit made for a statement credit is owner, super admin or
  Finance only (by pack). The credit's value date stays visible to invoice readers, since it
  prints on the invoice. L2: `create_invoice_drafts` refuses any kind but regular. L3: RLS tests
  for another company's deposit and credit. L4: Lira's refresh card refuses deposit drafts and
  drafts with deductions (they stay on the screen; docs/LIRA.md).

**For the accountant:** a deposit invoice of a small business (answer 8 lists the VAT rate and
amount; the 1 Dec rule prints no VAT line: built as the 1 Dec rule); a deposit and final invoice at
different VAT rates (refused for now); the tax-point month and rate of a deposit taken from a
statement credit (built as its date of payment); deducting a deposit only once it is paid (built so).

### FP.6 Pack review and sign-off
- Whole-pack money and security review, fixtures for a freelancer company in `fixtures/lira/` (with Lira stage 2's decisions 37, 38, 40 and 42).

## Order, waves and dependencies

- **Wave 1:** FP.1, FP.2 and FP.3 in parallel. FP.3 can start now (it touches only the bank-account table), but merges only after its security review.
- **Wave 2:** FP.4, after **6.10** (Phase 6 sign-off), so quotes reuse the finished invoice PDF, email and numbering.
- **Wave 3:** FP.5, after FP.4, **6.7** (credit notes and refunds) and 6.10. The accountant's answers arrived on 4 Dec 2026.
- **Wave 4:** FP.6.

## Risks

- **Weakening the two-person rule** (FP.3) is the biggest risk: a hijacked owner account could redirect client payments. The hold, the cancel link and the banner reduce it; they don't remove it. Security review first.
- **Placeholder sites leaking** into lists or PDFs (FP.2). Tests cover each list.
- **Deposits double-counted** or deducted twice (FP.5). The database tracks use; money review.
- **WHT default of 5%** may differ from what clients deduct (FP.1). Shown as a variance only.
- **Phase 6 not yet signed off.** FP.4 and FP.5 wait for 6.10 so they don't build on parts still changing.

## Needed from the owner

1. ~~Go-ahead and merge approval for the pack.~~ Given 2 Dec 2026.
2. ~~Answers to the solo bank-change questions (a).~~ Given 2 Dec 2026 ("Owner's answers").
3. ~~Placeholder site or nullable site (b).~~ Placeholder.
4. ~~Quotes' client online accept link now or later.~~ Now.
5. ~~The accountant's answers to d's five questions.~~ Given 4 Dec 2026 (section d). The consultancy default (e) is decided at 5%.
