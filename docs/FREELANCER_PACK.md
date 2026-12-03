# Freelancer pack (planned 2 Dec 2026)

A set of changes for services companies: agencies, consultants, freelancers and sole proprietors who invoice clients (`organisations.business_type = 'services'`, `src/lib/modules.ts`; the setup path is in docs/PHASE_3.md slice 3.0). Workforce companies (`business_type = 'workforce'`) see no change from anything here.

Status: plan only. The owner made the decisions below on 2 Dec 2026. Nothing is built, and no slice starts until the owner says go. Read with docs/PHASE_6.md (invoicing and collections) and docs/RULES_NIGERIA.md.

## Goal

A one-person consultancy can sign up, add a client, send a quote, bill a deposit, invoice the rest and see what it is owed, without a site, a roster or a second manager, and without weakening the safeguards that protect larger companies.

## Owner's decisions (2 Dec 2026)

**a. Solo path to change the company bank account.** Today a change needs a second approver: an owner or Finance user who is not the requester (migration `20261119110000_organisation_bank_accounts.sql`, constraint `approved_by <> requested_by`, refusal MLOB1; CLAUDE.md rule 10). Only the company's first account skips this (`single_approver`, once per company, during setup). A freelancer has nobody else to approve. The owner wants a safe solo path when the company has exactly one eligible approver. Design below, for security review. **This changes CLAUDE.md rule 10 for one narrow case; the rule's text changes only after the security review signs the design off.**

**b. No site or geofence for digital freelancers.** A services company records jobs and invoices them without a site. Today `record_job` needs one of the contract's client sites (`recordJobSchema.siteId` in `src/server/business/invoicing/jobs.ts`, refusal MLJB4 in `20261127110000_unbilled.sql`), and `work_units.site_id` is `not null`. Site-based companies keep today's rule.

**c. Quotes (estimates).** New: create a quote, send it (the person sends it, or the app emails it when they click Send), and when the client accepts, turn it into a contract or a draft invoice.

**d. Deposits and billing in advance, for services companies only.** Phase 6 decision 3 says billing is always in arrears. The owner approves an exception for services companies: a deposit invoice before the work, and a final invoice that deducts it. VAT and WHT follow docs/RULES_NIGERIA.md; what it doesn't answer goes to the accountant (below).

**e. Consultancy WHT default of 2% for freelancers.** The owner's decision, not yet confirmed by the accountant. Recorded in docs/RULES_NIGERIA.md under "Owner's decisions pending the accountant".

**f. Later, not now:** taking cash and POS payments through a POS platform integration.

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
3. **Longer hold.** 7 days instead of 72 hours (proposed; open question 1). Invoices posted during the hold keep printing the old account (`public.org_bank_account_as_of` already answers by moment).
4. **Banner during the hold.** Invoice previews, drafts, the post screen and Settings > Billing show: "Your bank account on invoices changes to ••••1234 on 9 Dec 2026. Not you? Cancel the change." A reminder email goes 24 hours before it takes effect.
5. **Audit.** A new event `billing.bank_account_solo_change` on request, and `..._cancelled` or `..._applied` after, with the channel. Account numbers never reach `audit_log` in clear (as today).
6. **Lira never involved.** The request, cancel and any reveal stay `agent: false`. Lira may only say a change is on hold and link to Settings.
7. **If a second approver joins during the hold.** Proposed: the request moves back to `pending` and needs that person's approval, with a fresh 72-hour hold after it (open question 3).

### Database shape (sketch)
- `organisation_bank_accounts` gains `solo_change boolean not null default false`. The status check allows `approved_by is null` with `applies_after = decided_at + interval '7 days'` only when `solo_change`. The `approved_by <> requested_by` check stays as it is (null passes a check).
- A trigger decides `solo_change` itself (never from the insert), from the conditions above, inside the existing request path (`company_bank.request`). A partial index or a count check enforces one in 30 days.
- A table for cancel tokens (hash only, expiry, used_at), insert-only, readable by nobody but the server.

### Open questions (for the owner and the security review)
1. Hold length: 7 days, or 5, or 10?
2. Should the cancel link work without signing in (proposed yes), and should cancelling also sign out every session of that user?
3. If a second approver joins during the hold: back to pending (proposed), or let the hold finish?
4. Should Finance alone (a company whose only approver is a Finance user) get the solo path? Proposed no: owner only.
5. If the owner's email itself is compromised, the email safeguards fail. Is a mandatory 7-day hold plus the in-app banner enough, given there is no SMS (CLAUDE.md rule 8)? Should Metalira support be told of every solo change?
6. Should a solo change be blocked while any invoice is unpaid and less than 30 days old (fewer clients paying the wrong account), or only warned?

### As built (FP.3, branch `slice/fp-3-solo-bank`, 3 Dec 2026)

Owner's answers (2 Dec 2026): owner only, and only when no other owner or finance user exists; fresh password sign-in; 7-day hold; emailed cancel link that works signed out and signs that user out everywhere; a second approver joining mid-hold sends it back to normal two-person approval; warn (not block) on unpaid invoices; Metalira support not notified; Lira never involved. **3 Dec 2026: yes to a reminder email about 24 hours before the hold ends, with the cancel link.**

Migration `20261202110000_solo_bank_change.sql` decides and enforces all of it. Fixes from the security review of the first build:

- **H1, fresh password, no recent recovery.** Confirming alone needs a sign-in **with the password** in the last 5 minutes: the access token's `amr` claim must hold a `password` entry that recent and no `recovery` entry, and its session must still exist and have started that recently (`private.fresh_password_sign_in`). An emailed link (otp, magic link, recovery) never counts. The path is closed for 14 days after a recovery or sign-in link was sent (`auth.users.recovery_sent_at`; Supabase sets it for both), a session opened from a recovery link, or a password chosen from an emailed link (`app_metadata.password_set_at`) (`private.solo_recent_recovery`, status `recent_recovery`).
- **H2, an approver removed or demoted.** A trigger on memberships records every owner or finance user removed or given a role that doesn't approve (`private.company_bank_approver_departures`, insert-only). For 30 days after, the solo path is closed in that company (status `approver_left`). When the change leaves one approver or none, the person who left is emailed ("You no longer approve bank account changes … if you didn't expect this, tell the company's owner straight away"), once, from a sweep that runs after team changes, on the bank account page and daily.
- **H3, Sentry.** `/bank-change/cancel/<token>` and bare `<uuid>.<secret>` tokens are scrubbed from every event field, transaction and span names and SDK metadata included (`src/lib/observability/scrub.ts`).
- **Mediums.** The cancel link belongs to one hold (unique per change, owner and hold end; refused once the hold moves). Password re-entry for confirming alone is limited to 5 in 15 minutes per user (`private.solo_reauth_allowed`, counted before the password goes to Supabase Auth). Every write to the company bank account needs a live session (`private.session_live`), so the access token of a user the cancel link signed out stops working there at once. `post_invoice` locks the company's on-hold and in-use bank account rows and reads which is in force at the clock (`clock_timestamp()`), and the cancel checks the hold's end at the clock too, so a cancel and a posting at the very end of a hold can't disagree; `posted_at` is that clock moment, so the PDF (which reads at the earlier of `posted_at` and the end of the issue day) reads the same account. On-hold rows are locked before the in-use one, the order the daily apply job takes them in, so the two can't deadlock.
- **Reminder.** `private.solo_bank_reminders_due` lists holds ending within 36 hours whose reminder hasn't gone; the daily job always runs 12 to 36 hours before the end, so the email arrives about a day ahead. Sent to every owner with the same cancel link, recorded once per hold (`private.solo_bank_reminders`), retried while the hold runs.

### Proposed CLAUDE.md rule 10 wording (awaiting owner approval; CLAUDE.md is unchanged)

> 10. **Two-person rule**: payroll release and bank-detail changes need a second approver. One exception, for the company's own bank account only: an owner who is the company's only owner or finance user may confirm their own change alone, after typing their password in the last 5 minutes. It then waits 7 days (invoices keep the old account), every owner is emailed a cancel link that works without signing in and a reminder about a day before it applies, and it goes back to two-person approval if a second owner or finance user joins. The path stays closed for 30 days after an owner or finance user is removed or demoted, and for 14 days after a password reset or an emailed sign-in link. Lira is never involved. Worker bank details and payroll release have no exception.

## b. Jobs and invoices without a site

### Proposed: a hidden "No fixed site" site per client (recommended)
- When a services company adds a client (or turns a contract's sites empty), the server makes one client site called "No fixed site" (`sites.kind = 'client'`, no geofence, a new flag `sites.is_placeholder = true`) and links it to the client's contracts.
- `record_job` for a services company fills the site with that placeholder when none is given; the screen hides the site picker for services companies with one placeholder site.
- Placeholder sites never show in site lists, Roster, Live attendance, the geofence warnings (`sites.without_geofence`) or the worker app. They can't take posts or punches (a trigger refuses).
- **Why:** `work_units.site_id`, invoice line grouping (`contract_id, site_id, role, band, unit`), the head-office guard (MLHO4) and Phase 7's site P&L all assume a site. A placeholder keeps them all working without a nullable column rippling through each.

### Alternative: a nullable site for services companies
- `work_units.site_id` nullable only when the company is services and the unit is a job. Every reader that joins on site (unbilled, invoices, PDFs, the Revenue Layer) must handle null. More honest data, more code to change and review. Recommended only if the owner dislikes a hidden site appearing anywhere (for example on the invoice PDF's site column, which would print nothing for a placeholder).

Workforce companies: no change. A workforce `record_job` still needs a real contract site (MLJB4).

## c. Quotes

- **Tables:** `quotes` (client, title, issue date, valid until, status: draft, sent, accepted, declined, expired, converted; totals in kobo with `currency`; VAT treatment as the client's contract would have it) and `quote_lines` (description, quantity, unit price, service type, WHT rate). RLS on both; insert-only history of status changes.
- **Numbering:** `QT-0001`, gap-free, from `private.next_billing_number` with a new kind `quote` (add it to `billing_sequences_kind_value`). A number is given when the quote is **sent**, never to a draft, as invoices get theirs at posting (docs/PHASE_6.md decision 1). A quote is not a tax document, so a separate sequence keeps invoice numbers continuous.
- **Send:** a PDF (the invoice template's layout, titled "Quote"). The person downloads or shares it themselves, or presses **Email to client**, which sends through Resend to the client's billing contact. No sending without a click.
- **Accept:** a person records the client's acceptance (date, who, how: email, signed copy, verbal). Then **Make a contract** (contract plus a dated rate card from the lines) or **Make a draft invoice** (lines copied; posted as usual). Either keeps a link back to the quote. A client online accept link is later ("Needed from the owner", item 4).
- **VAT on a quote** is an estimate at the rate in force on the quote date; the invoice applies the rate in force on its own issue date (RULES_NIGERIA "Rate and tax point").
- Lira: `quotes.summary` read and, later, a draft-quote card. Sending stays with people.

## d. Deposits and billing in advance (services only)

- **Deposit invoice:** a posted invoice (normal `INV-` number) of kind `deposit`, for a fixed amount or a percentage of a quote or contract, marked "Advance payment". It follows every posted-document rule: never edited, credited to cancel.
- **Final invoice:** when the work is billed, a line "Less: deposit, INV-0123" deducts the deposit's pre-VAT amount, so VAT and expected WHT on the final invoice are on what is left. A deposit can be deducted once; the database tracks how much of it has been used.
- **Unused deposit** (job cancelled): a credit note on the deposit invoice (needs 6.7), then a refund recorded as 6.7's `record_credit_refund`.
- **Where the rules are clear (docs/RULES_NIGERIA.md):** VAT's tax point is the earliest of invoice issued and payment received (NTA s.146), so the deposit invoice carries VAT at issue. WHT is always on the amount before VAT. A small business shows no VAT line on either invoice. Credit-note handling after WHT was deducted follows "Credit notes" in the accountant's answers.
- **Needs the accountant before it is built** (do not invent):
  1. Is VAT on the final invoice worked out on the balance after the deposit (proposed), with the deposit's VAT shown as already invoiced?
  2. Does a client deduct WHT on the deposit payment, at the same line rate, and is it right that the final invoice's expected WHT is only on the remaining pre-VAT amount?
  3. If a deposit is refunded after the client deducted WHT on it, is the treatment the same as a credit note after payment (keep the WHT credit, refund the net)?
  4. A deposit received by transfer **before** any invoice: does that create a tax point the app must invoice for at once?
  5. Any wording a deposit invoice must print.

## e. Consultancy WHT default

- A services company's new rate lines with service type "consultancy" (or "professional services") default to **2%**, editable per line. Recorded in docs/RULES_NIGERIA.md as the owner's decision, pending the accountant.
- **Flag:** the Withholding Regulations 2024 as written in docs/RULES_NIGERIA.md list consultancy, technical, management and professional fees at **5%**, and the accountant's 1 Dec answers give 5% on a consultancy fee. A client that deducts 5% against an expected 2% shows as a WHT variance (it never blocks the match). The default changes nothing a client actually deducts.

## f. Later: POS-platform integration

Cash and POS card takings through a POS platform's export or API, matched like bank lines. Not now. It must keep CLAUDE.md rule 6 (Metalira never holds money) and store no customer payment-provider credentials; that needs its own decision first.

## Slices (one pull request each)

### FP.1 Consultancy WHT default (decision e)
- Default 2% on services companies' consultancy and professional-services rate lines; label in the rate-card form ("Your choice; your accountant may say 5%").
- **Done when:** a new services company's consultancy line starts at 2% and can be changed; workforce companies are unchanged; RULES_NIGERIA carries the pending note.
- money-reviewer.

### FP.2 Jobs without a site (decision b)
- Migration: `sites.is_placeholder`, the placeholder trigger and hiding rules, `record_job` filling the placeholder for services companies only.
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
- **money-reviewer (required)**, security-reviewer. **Blocked until the accountant answers the five questions in d.**

### FP.6 Pack review and sign-off
- Whole-pack money and security review, fixtures for a freelancer company in `fixtures/lira/` (with Lira stage 2's decisions 37, 38, 40 and 42).

## Order, waves and dependencies

- **Wave 1:** FP.1, FP.2 and FP.3 in parallel. FP.3 can start now (it touches only the bank-account table), but merges only after its security review.
- **Wave 2:** FP.4, after **6.10** (Phase 6 sign-off), so quotes reuse the finished invoice PDF, email and numbering.
- **Wave 3:** FP.5, after FP.4, **6.7** (credit notes and refunds, in flight) and 6.10, and after the accountant's answers.
- **Wave 4:** FP.6.

## Risks

- **Weakening the two-person rule** (FP.3) is the biggest risk: a hijacked owner account could redirect client payments. The hold, the cancel link and the banner reduce it; they don't remove it. Security review first.
- **Placeholder sites leaking** into lists or PDFs (FP.2). Tests cover each list.
- **Deposits double-counted** or deducted twice (FP.5). The database tracks use; money review.
- **WHT default of 2%** may differ from what clients deduct (FP.1). Shown as a variance only.
- **Phase 6 not yet signed off.** FP.4 and FP.5 wait for 6.10 so they don't build on parts still changing.

## Needed from the owner

1. Go-ahead and merge approval for the pack (or per slice).
2. Answers to the solo bank-change questions (a), especially the hold length.
3. Placeholder site (recommended) or nullable site (b).
4. Whether quotes need a client online accept link now or later.
5. The accountant's answers to d's five questions, and confirmation of the 2% consultancy default (e).
