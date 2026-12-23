# Record of Processing Activities

**DRAFT, not approved: for the owner's lawyer.** Version 0.1, 12 December 2026. Drafted by Claude for
Meta Lira Technology LTD. Nothing here is legal advice; confirm with the lawyer. Text in square brackets is
for the lawyer or the owner to fill in.

Two records follow: Metalira as **processor** for its customer companies (part A), and Metalira as
**controller** of its own business data (part B). Each customer company keeps its own record as controller;
part A gives it the facts about the app. [LAWYER: confirm the record the NDPA and the GAID 2025 require
and its format.]

**Metalira:** Meta Lira Technology LTD, Lagos, Nigeria. [OWNER: registered address, contact, and the data
protection officer if one is designated.]

## A. Metalira as processor (Metalira Ops, for each customer company)

Common to every activity below: the controller is the customer company; storage is Supabase in Ireland
(EU), and the app runs on Vercel (functions in Dublin, Ireland); security measures are those in
`docs/legal/customer-dpa.md` clause 7; data is deleted 3 months after the company closes its account
(deletion switched off until the advisers confirm, slice 9.2).

| Activity | Purpose | Data subjects | Personal data | Recipients | Transfers outside Nigeria | Retention | Lawful basis (controller's; confirm with the lawyer) |
|---|---|---|---|---|---|---|---|
| People records | Employment administration | Workers, invitees | Identity, contact, next of kin, job, dates, probation, leaving | Customer's authorised users | Ireland (hosting) | [LAWYER] | Contract; legal obligation |
| Personal numbers and bank details | Pay, tax, pension, NHF | Workers | NIN, RSA PIN, NHF number, bank account (all encrypted), TIN | Owner, HR, Finance (full); others masked; bank-account name lookup provider (Monnify) | Ireland | [LAWYER] | Contract; legal obligation |
| Clock-in and patrols | Attendance, billing clients by attendance, patrol proof | Workers | Punch times, location per punch, accuracy, device time, checkpoint scans | Managers, HR; clients see attendance in service reports | Ireland | [LAWYER] | Contract; legitimate interests |
| Clock-in selfies and group photos | Confirm who clocked in | Workers | Face photo | Managers, HR | Ireland | 90 days after the punch unless under review | Legitimate interests |
| Profile pictures (optional) | Help people at work recognise each other; never clock-in checks, face matching or decisions | Workers, managers | Face photo the person chose | People in the same company who can already read that person's record | Ireland | Until replaced or removed; 30 days after leaving | Legitimate interests [LAWYER] |
| Employee ID cards (off until switched on) | Show that a person works for the customer; checked by anyone who scans the card | Workers, managers with an employee record | Name, job title, department, staff ID, a copy of their picture or one HR took for the card | Anyone the person shows the card to or who scans it, while it works | Ireland | Picture: until replaced, lost or ended, or 30 days after leaving or expiry; card record [LAWYER] | Legitimate interests [LAWYER] |
| Timesheets | Hours worked and approved, pay and billing | Workers | Hours, overtime, corrections and who made them | Managers, HR, payroll | Ireland | [LAWYER] | Contract; legal obligation |
| Leave | Leave requests and balances | Workers | Dates, type, decisions, balances | Line managers, HR | Ireland | [LAWYER] | Contract; legal obligation |
| Payroll | Pay, deductions, payslips, bank files, statutory remittances | Workers | Pay rates, payslips, deductions, set-off agreements, tax reliefs and proofs, bank file rows | Owner, HR, Finance; the customer's bank via the file the customer uploads | Ireland | [LAWYER and accountant] | Contract; legal obligation |
| Certificates and licences | Posts that require a licence; expiry reminders | Workers | Type, number (encrypted, last 4 shown), expiry, copy | Editors (owner, admin, HR, operations); line managers for reportees | Ireland | [LAWYER] | Legal obligation; legitimate interests |
| Incidents | Safety, client service, evidence | Workers, others named | Report text, photos, notes | Managers, HR; supervisors per FU.1; clients never get photos (a summary in service reports may be included [when built]) | Ireland | [LAWYER] | Legitimate interests; legal obligation |
| HR queries, probation, offboarding | Discipline, confirmation, leaving | Workers | Queries, replies, decisions, reasons (reasons hidden from most roles) | Owner, HR | Ireland | [LAWYER] | Contract; legal obligation |
| Notices and readings | Record that notices were shown | Workers | Notice kind, version, time read | Owner, HR | Ireland | While employed and [LAWYER] after | Legal obligation (accountability) |
| Emails and inbox | Invites, notices, approvals, reminders | Workers, managers, client contacts | Name, email, message content | Resend | [OWNER: Resend region] | Inbox: [LAWYER]; Resend's logs: [OWNER] | Contract; legitimate interests |
| Lira (managers and crew supervisors) | Answering questions, drafting cards | Workers, managers | Names, work details, pay figures for payroll roles; never personal numbers, contact details, photos or locations | OpenRouter and the model provider it routes to (zero retention requested) | Yes: [OWNER: countries] under [LAWYER: safeguard; SCCs pending] | Questions not stored; usage rows 400 days; cards 1 day | Legitimate interests |
| Client and invoicing records | Invoices, collections, receipts | Client contacts | Name, role, email, phone | Customer's users; Resend (invoice emails) | Ireland; Resend region | [LAWYER and accountant] | Contract |
| Data exports and requests | Answering access requests, company export | Workers, all | Everything the export covers | The person who builds it | Ireland | Export records kept; files not stored | Legal obligation |
| Team chat: open or not | Sending live signals only to open screens | Workers, managers | Login, when it last read its chat list (to 5 minutes) | Nobody | Ireland | 1 day | Legitimate interests [LAWYER] |
| Error monitoring | Finding faults | Users | Error reports with personal data scrubbed | Sentry | [OWNER: Sentry region] | [OWNER: Sentry's retention] | Legitimate interests |
| Security and audit | Security, accountability | Users | Sign-in attempts (hashed keys), audit log | Owners, admins (audit log) | Ireland | [LAWYER] | Legitimate interests; legal obligation |

## B. Metalira as controller

| Activity | Purpose | Data subjects | Personal data | Recipients | Transfers | Retention | Lawful basis |
|---|---|---|---|---|---|---|---|
| Customer accounts | Opening and running customer accounts | Customer owners and users | Name, email, company, role | Supabase, Resend | Ireland; Resend region | [LAWYER] | Contract |
| Subscription billing (slice 9.4, not built) | Billing customers | Customer owners | Name, email, company, invoices, payments | Monnify | [OWNER] | [accountant] | Contract; legal obligation |
| DPA acceptances | Proof the customer accepted the DPA | Customer owners | Owner's user id, version, time | Metalira | Ireland | While the account exists and [LAWYER] after | Legal obligation (accountability) |
| Support | Answering customers | Customer users | Name, email, the question | [OWNER: support inbox provider] | [OWNER] | [OWNER] | Contract |
| Marketing site | Public pages | Visitors | None collected by the app; hosting logs | Vercel | Vercel network | [OWNER] | Legitimate interests |

## Review

Reviewed by: [ ] on [ ]. Next review: [ ], or when a feature or sub-processor changes.
