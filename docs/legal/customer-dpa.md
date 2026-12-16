# Data Processing Agreement

**DRAFT, not approved: for the owner's lawyer.** Version 0.1, 12 December 2026. Drafted by Claude for
Meta Lira Technology LTD. Nothing here is legal advice. Every legal statement says "confirm with the lawyer",
and text in square brackets is for the lawyer or the owner to fill in.

## 1. Parties

- **The Customer:** the company that holds a Metalira Ops account and accepts this agreement in the app
  (the controller).
- **Metalira:** Meta Lira Technology LTD, a company registered in Nigeria [OWNER: RC number and registered
  address] (the processor).

This agreement forms part of the Customer's terms of use of Metalira Ops [OWNER: name the terms of use].
Where they conflict on personal data, this agreement prevails. [LAWYER: confirm the order of precedence.]

## 2. Definitions

Words such as "personal data", "controller", "processor", "data subject" and "personal data breach" have
the meanings in the Nigeria Data Protection Act 2023 (NDPA) and the Nigeria Data Protection Commission's
General Application and Implementation Directive 2025 (GAID). [LAWYER: confirm the definitions and cite
the sections.]

## 3. Subject matter, nature, purpose and duration

- **Subject matter:** Metalira hosts and runs Metalira Ops, the workforce and business operations app, for
  the Customer.
- **Nature of the processing:** collecting through the app, storing, organising, calculating (pay,
  timesheets, invoices, margins), displaying to the Customer's authorised users, producing documents and
  files (payslips, invoices, bank files, exports), sending emails and in-app messages, and deleting.
- **Purpose:** to provide the app's features the Customer uses: people records, rosters, clock-in,
  timesheets, leave, payroll, invoicing, collections, costs, projects and, if the Customer turns it on,
  the Lira assistant.
- **Duration:** while the Customer's account is open, and then until deletion under clause 12.

## 4. Data subjects and types of personal data

| Data subjects | Types of personal data |
|---|---|
| The Customer's workers (employees, contract and casual staff, people invited to onboard) | Identity (name, staff ID, date of birth), contact details, next of kin, job details, pay, deductions and payslips, bank details, NIN, pension RSA PIN, NHF number, TIN and tax details, clock-in times, location at clock-in, clock-out and checkpoint scans, clock-in selfies and crew group photos, timesheets, leave, certificates and licences with copies, incident reports and photos, HR queries, probation and leaving records, notice readings, sign-in records |
| The Customer's managers and users | Name, email address, role, sign-in records, actions in the audit log, Lira usage records |
| The Customer's clients' contacts | Name, role, email address and phone number |
| Other people named in incident reports or documents | Whatever the Customer's users write or photograph |

Managers and users who choose "Continue with Google" to sign in: Google shares their name and email address
with the app, and the app keeps them as it does for any user (the name on their profile, the address as their
login). Google also sends a profile photo link; the app does not store or use it. Workers never sign in with
Google. Google acts for the user's own Google account here, not for Metalira [LAWYER: confirm whether Google
is an independent controller for this sign-in, as assumed, or should be listed in section 8; confirm with the
lawyer].

The app does not collect BVNs. Special categories of personal data [LAWYER: whether any data above, such as
selfies or incident details, counts as sensitive personal data under the NDPA] are processed only as listed.

## 5. The Customer's obligations

The Customer:

- decides what personal data is entered and why, and has a lawful basis for it (for workers, performance
  of the employment contract, legitimate interests or legal obligation, not consent alone);
- gives its workers a privacy notice (Metalira provides the Worker Privacy Notice in the app as a model)
  and shows the app's notices before location and selfies are collected;
- carries out the data protection impact assessment it needs (Metalira provides a draft for the app's
  location, selfie, incident photo and Lira features);
- chooses who in its team sees what (roles), and keeps its users' passwords safe;
- turns Lira on only after deciding it is lawful for its workforce.

[LAWYER: confirm.]

## 6. Metalira's obligations

Metalira:

- processes the Customer's personal data only on the Customer's documented instructions, which are this
  agreement and the Customer's use of the app, unless the law requires otherwise (and then tells the
  Customer first, unless the law forbids it);
- tells the Customer if it thinks an instruction breaks the NDPA;
- makes sure everyone it lets process the data is bound by confidentiality;
- does not sell the data, use it for its own marketing, or use it to train AI models;
- applies the security measures in clause 7;
- uses sub-processors only under clause 8;
- helps the Customer answer data subjects (clause 9), handle breaches (clause 10) and carry out impact
  assessments and consultations with the Commission (clause 11);
- deletes or returns the data at the end (clause 12);
- makes available the information needed to show compliance, and allows audits (clause 13).

[LAWYER: confirm against the processor duties in the NDPA and the GAID 2025, and cite them.]

## 7. Security measures

Metalira keeps these measures in place (described as built on 12 December 2026):

- **Separation between customers.** Every business table holds the customer company's id and has
  row-level security in the database, so a user can read and change only their own company's rows. An
  automated isolation test runs on every change to the app.
- **Encryption.** Personal numbers (NIN, pension RSA PIN, NHF number) and bank account numbers are
  encrypted at the column level with a key held outside the database, and masked in the app except for
  the roles the Customer allows. Data is encrypted in transit (HTTPS) and at rest by the hosting provider.
- **Least access.** Roles and role packs decide what each user sees; the Customer can hide parts of the app
  from custom roles. The database's secret key is used only by server code.
- **Two people.** Payroll release and bank-detail changes need a second approver who did not prepare or
  request them. One exception, for the Customer's own bank account only: an owner who is the company's
  only owner or finance user may confirm their own change after typing their password; it then waits 7
  days, and every owner is emailed a link that cancels it without signing in.
- **Audit log.** Every change records who made it, when, and the values before and after. Clock-ins,
  ledgers and the audit log are append-only.
- **Private files.** Payslips, certificates, photos, bank files and other documents are in private storage
  and opened only through short-lived signed links scoped to the company.
- **Sign-in protection.** Limits on password and PIN attempts, sessions that end at once when revoked,
  password re-entry for sensitive actions.
- **Application hardening (slice 9.0).** Security headers on every page, rate limits on public links,
  personal data removed from error reports, and a whole-app security review with a dependency review at
  each security review.
- **Backups.** Daily backups by the hosting provider, with a restore drill [OWNER: date of the last
  drill].

[LAWYER: confirm these meet the "appropriate technical and organisational measures" standard.]

## 8. Sub-processors

The Customer authorises Metalira to use these sub-processors:

| Sub-processor | Purpose | Data | Location |
|---|---|---|---|
| Supabase | Database, file storage, sign-in | All data held in the app | Ireland (EU) |
| Vercel | Hosting the app's pages and server code, scheduled jobs | All data passing through the app | Servers in Dublin, Ireland; pages delivered from its global network [LAWYER] |
| Resend | Sending the app's emails | Recipients' names and email addresses, and the email's content | [OWNER: confirm region] |
| Sentry | Error monitoring | Error reports with personal data removed first | [OWNER: confirm region] |
| OpenRouter | The AI service behind Lira, only when the Customer turns Lira on | Names, work details and, for payroll roles, pay figures; never bank details, personal numbers, contact details, photos or locations; zero retention requested on every call | Outside Nigeria [OWNER: confirm] |
| Monnify | Checking the account name on a bank account when bank details are entered or changed | Bank code and account number | [OWNER: confirm] |
| MapTiler | Map tiles when a manager draws a site boundary | The manager's browser address and the map area viewed; no worker data | [OWNER: confirm] |

Metalira gives the Customer at least [LAWYER: number] days' notice, by email to the Customer's owners and
in the app, before adding or replacing a sub-processor. The Customer may object on reasonable data
protection grounds; if the parties can't agree, the Customer may close its account (clause 12). Metalira
puts each sub-processor under data protection terms no less protective than this agreement and remains
responsible for it. [LAWYER: confirm.]

## 9. Requests from data subjects

The app lets the Customer answer requests itself:

- **Access and copy:** a worker asks for a copy of their data in the worker app; HR, an owner or a super
  admin builds the person's export (a ZIP of their records and files, with their personal numbers
  decrypted) from the person's page. The whole company's data can be exported from Settings.
- **Correction:** workers ask for changes in the worker app; authorised users correct records, and every
  correction is recorded.
- **Deletion, restriction and objection:** handled by the Customer; Metalira helps where the app can't do
  it on screen.

Metalira passes on any request it receives directly to the Customer without answering it, unless the
Customer asks it to. [LAWYER: the time limit for answering requests.]

## 10. Personal data breaches

Metalira tells the Customer without undue delay, and in any case within [LAWYER: hours] of becoming aware
of a personal data breach affecting the Customer's data, with what is known: what happened, the data and
people affected, the likely consequences and the measures taken. Metalira helps the Customer notify the
Commission and the people affected where required. [LAWYER: the NDPA's time limit for the controller's
notice to the Commission and to data subjects, and cite it.]

## 11. Impact assessments

Metalira gives the Customer the information it needs for a data protection impact assessment of the app's
features, including the draft assessment of clock-in location, selfies, incident photos and Lira, and helps
with any consultation with the Commission. [LAWYER: confirm.]

## 12. End of the agreement: return and deletion

- Before closing its account, the Customer can download a full export of its data (Settings > Data and
  export).
- When the Customer closes its account, Metalira keeps the data for **3 months** so the Customer can still
  export it, then deletes it, including backups within [OWNER: backup retention period]. Any owner can
  reopen the account before the deletion runs. [Deletion is switched on once the retention period is
  confirmed.]
- The Customer remains responsible for keeping its own records for as long as the law requires it to (for
  example payroll, tax and invoice records), using the export. [LAWYER and accountant: confirm the 3-month
  period, and whether anything must be kept longer by Metalira itself.]

## 13. Audits and information

Metalira makes available the information reasonably needed to show it meets this agreement, answers the
Customer's written questions, and allows audits by the Customer or an auditor it appoints, on reasonable
notice, at the Customer's cost, no more than once a year unless there has been a breach or the Commission
requires it. [LAWYER: confirm.]

## 14. Transfers outside Nigeria

The app is hosted in Ireland (EU). Some sub-processors process data in other countries (clause 8). Metalira
transfers personal data outside Nigeria only with a safeguard the NDPA accepts (section 41, as cited in the
employment lawyer's answer of 4 December 2026: an adequate level of protection, or safeguards such as
standard contractual clauses or binding corporate rules). [LAWYER: confirm the safeguard for each country
and sub-processor, and whether the Customer's acceptance of this agreement is enough.] The agreement with
OpenRouter, with standard contractual clauses, is being put in place; until it is signed, the app's notices
do not claim it.

## 15. Liability

[LAWYER: liability and its limits, as in the terms of use.]

## 16. Governing law

This agreement is governed by the laws of the Federal Republic of Nigeria. [LAWYER: confirm, and the forum
for disputes.]

## 17. Changes

Metalira may update this agreement to reflect changes in the law or in the app. A new version is shown to
the Customer's owners in the app, who are asked to accept it once. The version each Customer accepted, who
accepted it and when, is recorded.

## 18. Acceptance

The Customer's owner accepts this agreement on the Customer's behalf in the app (at sign-up, or in
Settings > Company > Data protection). The app records the version, the owner and the time.
