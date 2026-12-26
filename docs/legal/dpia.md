# Data Protection Impact Assessment: clock-in location, selfies, incident photos and Lira

**DRAFT, not approved: for the owner's lawyer to complete and sign.** Version 0.1, 12 December 2026.
Drafted by Claude for Meta Lira Technology LTD. Nothing here is legal advice. Every legal statement says
"confirm with the lawyer", and text in square brackets is for the lawyer or the owner to fill in.

The employment lawyer advised on 4 December 2026 that a DPIA is mandatory before shipping: workplace
monitoring, location and photo tracking, and automated or AI processing of employee data are high-risk
processing of vulnerable data subjects (docs/RULES_NIGERIA.md, "Employment lawyer's answers (4 Dec 2026)",
Lira work answer 5). This assessment covers the four features that answer names. It is written from
Metalira's side as processor, as a model each customer company (the controller) adopts or adapts for its
own workforce. [LAWYER: confirm whether each customer must complete its own, and the NDPA and GAID 2025
provisions on DPIAs to cite.]

## 1. The processing

### 1.1 Clock-in location

- **What:** when a worker clocks in or out on their phone, or scans a patrol checkpoint, the phone's
  location (latitude, longitude and accuracy) is read once and sent with the punch. The server checks it
  against the site's boundary (geofence) and flags the punch if it is outside or missing.
- **Crew clock-in:** when a supervisor clocks a crew in on their phone, the supervisor's phone records the
  place of that crew clock-in.
- **Not done:** no tracking between punches, none while clocked out, no background location.
- **Who sees it:** the company's managers and HR see where each clock-in was and whether it was inside the
  site. Lira never receives it.
- **Retention:** kept with the punch, which is append-only. [LAWYER: the retention period.]
- **Built in:** slices 3.1 to 3.5 (clock-in, notices, offline queue), 2.2 and L2.11 (checkpoints and patrol
  rounds), S.2 (supervisor's Lira clock-in card: location bound at Confirm, never stored by Lira).

### 1.2 Clock-in selfies and crew group photos

- **What:** one photo at clock-in, to show it was the worker. A supervisor clocking in a crew may take one
  group photo of the ticked crew.
- **Who sees it:** the company's managers and HR. Never clients, never Lira.
- **Retention:** deleted 90 days after the punch unless the punch is under review (daily job
  `/api/cron/punch-photos`, slice 3.5); the punch row stays with the deletion time.
- **Without it:** a worker who hasn't read the selfie notice clocks in without one (flagged for review), or
  is clocked in by their supervisor. Group photos are taken only when every ticked crew member has read the
  selfie notice.

### 1.3 Incident photos

- **What:** up to 4 compressed photos added to an incident report by a worker (worker app) or a manager.
- **Who sees them:** managers and HR see every incident with its photos; a crew supervisor sees only reports
  workers made at their crew's sites; a report about a supervisor is hidden from every crew supervisor and
  from the line manager it names; the person a report names never reads it unless they are an owner (FU.1).
  Clients never get photos; a written incident summary in the client's service report may be included
  [when built].
- **Notice:** the worker reads the incident photo notice once before their first photo (the lawyer's
  wording, version 2.0); the database refuses a worker's photo without a reading (MLINA).
- **Retention:** [LAWYER: period].
- **Built in:** L2.17, FU.1.

### 1.3a Profile pictures

- **What:** one square picture a person may add of themselves, made small on their own device; the server
  strips the location, camera details and colour profile before storing it.
- **Who sees them:** signed-in people in the same company who can already open that person's record. Never
  on payslips, invoices or emails; only on an ID card, by a copy (1.3b); never sent to Lira's model.
- **Not used for:** clock-in checks, face matching or any decision.
- **Notice:** read once before the first picture, version 0.2, a draft; the reading is recorded. It is a
  notice, never consent [LAWYER: confirm the wording and the lawful basis].
- **Retention:** until replaced or removed; hidden when the person leaves and deleted 30 days later
  [LAWYER: confirm].
- **Built in:** profile pictures (docs/PROFILE_PICTURES.md).

### 1.3b Employee ID cards

- **What:** a card on the person's phone, and later printed, with a copy of their picture, name, job title,
  department, staff ID and company, and a code. Off until the customer switches it on.
- **Who sees it:** anyone the person shows it to. Anyone who scans the code sees, without signing in, the
  picture, name, job title, staff ID, company, the company's own phone number (owner, 22 Dec 2026) and
  valid-until date, only while the card works. A card that doesn't work shows nothing about the person or
  why. Never the person's own phone, address, date of birth, NIN, bank
  details or place of work.
- **Picture:** a copy of the profile picture, confirmed by HR; or, for staff who don't use the app, one HR
  takes for the card only (owner, 22 Dec 2026). Never used for clock-in or face matching.
- **Notice:** read once in the app, or given on paper or screen and recorded by HR (who, when, version);
  version 0.1, a draft. A notice, never consent [LAWYER: confirm the wording, the lawful basis, and whether
  HR's record is enough].
- **Control:** the person can have the picture removed at any time, which stops the card.
- **Scans:** not recorded for the employer; a keyed hash of the visitor's address is kept up to two days to limit
  repeated tries.
- **Retention:** the picture goes when the card is replaced, lost or ended; 30 days after leaving or expiry
  [LAWYER: confirm]. The record of who had a card is kept as employment records are [LAWYER: period].
- **Built in:** ID.1 (docs/ID_CARDS.md).

### 1.3c Shift swaps and open shifts (draft, for the lawyer to confirm)

[LAWYER: confirm this entry, its lawful basis and whether the worker privacy notice must name it before a company switches it on.]

- **What:** only where a company switches it on. A worker offers their own shift to give away or swap, or asks for an offered or open shift. A manager approves or declines.
- **What others see:** colleagues mapped to the same site see the offering worker's name and that shift (date, times, post, site). In a swap, the two workers see each other's name and the one shift each puts up. Nobody sees why a person wants rid of a shift: the app asks for no reason. A manager's optional reason for declining is shown to the worker who asked (plain text, 200 characters).
- **Lawful basis (proposed):** performance of the employment contract and legitimate interests (running the rota). Using it is optional for the worker.
- **Data:** the requests and decisions, kept with the rota history and in the change history; included in the company's and the person's copy of their data; deleted with the company's data.
- **Risks to workers:** pressure from colleagues or managers to give up or take shifts; a colleague learning when somebody is not working; more pay or less pay following the change.
- **Measures:** off by default; only the person can offer their shift; the other worker must accept a swap; a manager who is not one of the two approves; same rest, leave and overlap checks as the rota; no reason asked for.

### 1.3d Shared clock-in tablet (draft, for the lawyer to confirm)

[LAWYER: confirm this entry, the lawful basis, that the short notice on the tablet with the full notice one tap away is enough, and whether the worker privacy notice must name the tablet before a company switches it on.]

- **What:** only where a company switches it on. A tablet registered to one site. A worker types their staff ID and PIN, reads the location and photo notices, is photographed (clock-in only) and is clocked in or out. It replaces a phone for workers without one.
- **Data:** the punch (as 1.1), the tablet's position when it can tell, one photo at clock-in (as 1.2, deleted after 90 days), which tablet made the punch, and, for a clock-in the tablet refuses, the reason, the time and the employee if the staff ID is theirs. A refused clock-in keeps no photo, no PIN and nothing that was typed.
- **On the tablet:** no names and no list of workers. A punch waiting for the network holds the photo and the PIN sealed to the server (the tablet can't read it); it is deleted when the server answers, when refused, and at the latest after 14 days.
- **Lawful basis (proposed):** performance of the employment contract and legitimate interests (recording attendance, stopping one person clocking in for another). Notice, never consent.
- **Risks to workers:** a shared or watched PIN lets somebody clock in as another; somebody at the gate can lock a person's PIN by guessing (5 wrong tries, 15 minutes); a photo taken where others stand; a lost or stolen tablet.
- **Measures:** off by default; a one-time code and a secret stored only as a hash; switch off at once; the PIN's 15-minute lock as in the worker app (a lock set by a try at a tablet never counts towards a hold), and a limit for each tablet; only a live photo, never one from a file; the photo lets a manager check; photos seen only by managers allowed to see selfies; punches marked as from a tablet.
- **Not offered:** a worker without a PIN, or who will not use the tablet, is clocked in by a supervisor.

### 1.3e Staff surveys (slice 5.5; draft, for the lawyer to confirm)

[LAWYER: confirm this entry, the lawful basis (the contract and legitimate interests, never consent, as answered on 26 Dec 2026), that the notice shown before answering is enough, and write how surveys work and the 5-answer rule into the worker privacy notice before a company turns them on.]

- **What:** only where a company switches it on. An owner, super admin or HR writes up to 10 questions and asks everyone who has signed in (at least 5 people) or a saved group (at least 10). A person is counted by their employee record, which holds one login at most, else by their login. Email addresses are never used to merge people: a mistyped or shared one could join two different people, shutting one out or showing when the other answered. People answer on their phone or in the manager app.
- **Data:** for each open survey, the list of who has answered (so nobody answers twice) and running totals of the answers. No answer or set of answers is kept for a person: no name, login, staff ID, device, IP address, user agent or answer time, not even a date, is stored with any answer. Answering writes no activity log entry, notice or email.
- **How it stops linking:** the list of who answered is stored sorted, the totals carry no order, and written answers are reshuffled on every write. Neither is readable by anybody through the app or its API, the company's owner included. Closing works out the results, then deletes the list, the running totals and the list of who was asked. No inbox notice or email is written, so no record of who was asked, or of when anyone read a notice, is left; what stays is the number asked and the group's name. Surveys left open in a company that switched Surveys or People off are closed overnight. A survey closed with fewer than 5 answers keeps no answers and no exact count. A question fewer than 5 answered gives no result.
- **Who sees what:** while open, only how many have answered, in steps of 5 ("fewer than 5", then "at least 5", "at least 10"). After closing, the owner, super admin and HR see counts per choice and written answers in random order. No breakdown by place, department, group or person, and a closed survey can't be reopened.
- **Before answering:** the person is told how many were asked and the group's name, that somebody who knows or controls the other answers could work theirs out, that it is anonymous, the 5-answer rule, that written answers are shown word for word so their wording could identify them, the 12 months, and that an answer can't be changed.
- **Retention:** written answers are deleted 12 months after the survey closes; counts and the questions are kept until the company's data is deleted. A company data export taken before then keeps what it held.
- **Lira:** none. Nothing is sent to any AI model.
- **Risks that remain (not removed by the design):**
  - **whoever knows or controls the other answers can isolate one person's answer**: colleagues who compare what they sent, people who answer as agreed with the runner, or a runner who resets workers' PINs and answers as them. The minimums (5, and 10 for a group) make this harder, not impossible;
  - one person may still count twice, or answer twice, where they have two logins (a manager login not linked to their employee record and a phone login, say) or two employee records;
  - somebody with direct access to the database or its backups (Metalira or its host, never the company) could compare two copies of an open survey's totals and infer what one answer added;
  - server access logs show that a login sent an answer, and when, though not what it said;
  - when everyone answers the same way, the totals show each person's answer;
  - a written answer's content or style can identify its writer;
  - an owner could ask two overlapping audiences the same question and compare the two sets of totals (the overlap isn't checked).

  [LAWYER: say whether any of these is a high residual risk that needs the NDPC consulted first.]
- **Review:** every 6 to 12 months, with the rest of this assessment.

**Proposed wording for the Worker Privacy Notice (for the lawyer; the published, versioned notice is not changed):**

> **Staff surveys.** Your employer may ask you to answer short surveys in the app. Answering is your choice. Your answers are not saved with your name, staff ID, device or the time; only running totals are kept, and a list of who has answered so that nobody answers twice. That list and the running totals are deleted when the survey closes. Results are shown to the owner and HR only after closing, and only when at least 5 people have answered. A survey of one group asks at least 10 people. Written answers are shown word for word, so your wording could identify you, and they are deleted 12 months after the survey closes. Anonymity has limits: someone who knows or controls the other people's answers could work yours out, and if everyone answers the same way, the result shows your answer. [LAWYER: the lawful basis, rights and complaint route as in the rest of the notice.]

### 1.3f Headcount plan (draft, for the lawyer to confirm)

[LAWYER: confirm that planning numbers need no new notice to workers.]

- **What:** only where a company switches it on. Owners, super admins and HR enter how many people a branch or department should have, and see it against how many it has.
- **Data:** place, job title, month and a number. The actual figure is a count of employment, department, job title and branch mapping already held. No names and no pay figures are shown or stored.
- **Risks to workers:** a count for a small place or a one-person job title points at a person, but only to people who already read their records.
- **Retention:** entries are kept as history while the company uses the app and deleted with everything else when it leaves.

### 1.3g Pay reviews (draft, for the lawyer to confirm)

A company can propose a raise for a group and have a second person approve it (off until switched on). It keeps, per person, the pay rate before and after and who proposed and decided it. It uses only data already held on pay rates; nothing new is collected from the person, nothing is sent outside and no automated decision is made (people choose who and by how much). Only owners, super admins, HR and Finance read it; a person's data copy includes their lines, rejected and withdrawn proposals included. Kept with the company's records. [LAWYER: confirm that showing a person rejected proposals about them in a data copy is right.]

### 1.3h Suppliers and their bills (slice 6.3a; draft, for the lawyer to confirm)

- **What:** only where a company switches buying on. A list of the people and businesses the company pays who are
  not staff (shared with contractor payments) and their bills.
- **Data:** name, whether a person or a company, State, tax number, bank account (encrypted, last four shown),
  bill amounts and whatever the attached invoice says (an invoice from a person may carry an address or phone
  number).
- **Who:** owner, super admin and Finance; an operations manager without account details. Never Lira.
- **Kept:** with the company's records; deleted with them 12 months after the company leaves.

[LAWYER: confirm that the privacy texts name suppliers and contractors, the lawful basis, and whether a supplier
who is a person needs a notice.]

### 1.3k Uploading a list of suppliers to be paid (slice 6.3c; draft, for the lawyer to confirm)

The company's Excel or CSV file is read in memory and not kept. Only the rows the person confirms are saved, as the
same supplier, account request and bill records as 1.3h; account numbers are encrypted on saving and nothing from a
row is logged. The column titles the company matched are remembered. Nothing is sent outside.

**Approving and paying (slice 6.3b).** Keeps who approved each bill, the bank file (full account numbers, private
storage, 60-second link), each payment with its tax and VAT share, and monthly downloads with supplier names and tax
numbers. Read by owner, super admin and Finance (payments also by an operations manager, without account details).
The company uploads the file to its own bank; Metalira sends nothing to the supplier, the bank or a tax authority.

### 1.4 Lira (AI assistant)

- **What:** managers (and crew supervisors about their own crew) ask questions in plain English. Lira reads
  the company's records through the same permissions as the person asking and sends what it needs to answer
  to an AI model through OpenRouter, outside Nigeria. Every write it proposes is a card a person confirms.
- **Data sent:** names, staff IDs, job titles, sites and work details; pay figures only to roles that see
  pay on screen (owner, HR, Finance), and project labour costs to the operations manager and the Projects
  pack, which on a small project can show one person's pay (owner decision, 11 Dec 2026, slice 8.8). Never bank details, NIN, BVN, pension numbers, phone numbers, email
  addresses, selfies, photos or exact locations; a cleaning pass removes long numbers, coordinates and
  contact details typed into any text (L2.9, 9.0).
- **Stored:** no questions, answers or tool results. A usage row (who, when, token counts, outcome) is kept
  400 days. Proposed actions are kept for a day; actions a person confirms are recorded in the audit log.
- **Off by default:** the owner turns it on; custom roles can have it off.
- **Worker Lira (slices 9.6 and 9.7):** not built. Planned: each worker reads a notice first and can turn it
  off for themselves; worker names replaced by IDs before the model (owner decision 4, 11 Dec 2026); caps of
  5 questions a day and 30 a month. It ships only after this DPIA is signed and the OpenRouter agreement with
  standard contractual clauses is in place.

## 2. Necessity and proportionality

| Feature | Need | Less intrusive options considered | Conclusion (confirm with the lawyer) |
|---|---|---|---|
| Location | Security and cleaning contracts bill by attendance at the client's site; a punch from elsewhere is a billing and safety risk | Supervisor clock-in only (kept as the alternative for any worker); QR at the site only (kept for patrols) | One reading per punch, never tracking, is proportionate [LAWYER] |
| Selfie | Buddy punching (one person clocking in for another) is common in the sector | PIN only (kept: a selfie is optional, and its absence flags the punch, it doesn't block it) | One photo per clock-in, 90-day deletion, managers only [LAWYER] |
| Incident photos | Evidence for safety, client disputes and insurance | Text only (always possible; photos are optional) | Optional, max 4, client never sees photos [LAWYER] |
| ID card a stranger can scan | Clients and guards need to know a person really works for the company today | A printed card with no code (can't be stopped when lost) | Seven fields (the seventh is the company's own phone number), no reason when not valid, off by default [LAWYER] |
| Lira | Saves managers' time; business analysis | No AI; on-premise model (not available at this size) | Off by default, minimised data, zero retention, no training [LAWYER] |

Lawful basis: performance of the employment contract, legitimate interests and legal obligation, never
consent alone (CLAUDE.md rule 9; the lawyer's answer of 4 December 2026). A legitimate interests assessment
for the selfie, location and Lira is [LAWYER: to be written or attached].

## 3. Risks to workers

| Risk | Likelihood before measures | Severity | Measures | Residual |
|---|---|---|---|---|
| Location used to watch workers outside work | Medium | High | One reading per punch, none clocked out, no background access, managers and HR only | Low |
| Selfies leaked or reused | Medium | High | Private bucket, signed links, managers and HR only, 90-day deletion, never to clients or Lira | Low |
| A worker feels forced to accept tracking | High | Medium | Notice, not consent; the supervisor clock-in alternative; nothing else changes | Medium [LAWYER] |
| Incident report used against the reporter or seen by the person named | Medium | High | Report about a supervisor hidden from them (FU.1); the person named never reads it unless an owner | Low |
| Personal data sent abroad to an AI service and kept or used for training | Medium | High | Zero-retention routing on every request (pinned by a test), no training, minimised fields, cleaning pass | Medium until the OpenRouter agreement with SCCs is signed [LAWYER] |
| Lira gives a wrong answer that affects a worker | Medium | Medium | Lira never decides: every write is a card a person confirms; it never approves payroll, never changes bank details, never is the second approver | Low |
| Another company sees a worker's data | Low | High | Row-level security on every table, isolation test on every change | Low |
| A manager reads more than their role needs | Medium | Medium | Role packs, custom-role areas, masking of personal numbers, audit log | Low |
| Data kept too long | Medium | Medium | 90-day selfie deletion, 400-day Lira usage purge; other periods open | Medium until the periods are set [LAWYER] |

## 4. Measures already built (with the slice)

- Notices before location and selfies, recorded with version and time (3.1; notice wording, 9.3).
- Worker app notice with the cross-border line (PE.1, versions 2.0 and 2.1); the full Worker Privacy Notice
  linked from it (9.3).
- Incident photo notice in the lawyer's words, enforced in the database (L2.17, MLINA).
- Selfie deletion after 90 days (3.5); orphaned uploads deleted after a day.
- Row-level security and the isolation test (every phase); CR.4 areas for custom roles.
- Column encryption of personal numbers, masking (rule 9).
- Lira: masked reads, result cleaner (L2.9), zero-retention request (PE.1), no stored conversations
  (stage 1), caps, audit marks `lira`.
- Revoked sessions refused everywhere, sign-in limits, security headers, Sentry scrubbing (9.0).
- Data export for a person and the company, worker data requests (9.2).

## 5. Actions before sign-off

- [ ] The OpenRouter data processing agreement with standard contractual clauses signed, zero data
  retention, logging and training off in the account (owner; then `LIRA_TRANSFER_SCC_CONFIRMED` on).
- [ ] Retention periods for punches, incidents, certificates and HR records [LAWYER].
- [ ] A legitimate interests assessment for location, selfies and Lira [LAWYER].
- [ ] Confirm whether any data here is sensitive personal data under the NDPA [LAWYER].
- [ ] Decide whether Metalira or the customers must register with or notify the NDPC [LAWYER].
- [ ] Worker Lira: pseudonymised names, notice, caps (slices 9.6 and 9.7), reviewed against this DPIA.

## 6. Residual risk and conclusion

[LAWYER: overall residual risk, whether prior consultation with the NDPC is needed, and the conclusion.]

## 7. Sign-off

| Role | Name | Decision | Date | Signature |
|---|---|---|---|---|
| Employment and data protection lawyer | [ ] | [ ] | [ ] | [ ] |
| Owner, Meta Lira Technology LTD | [ ] | [ ] | [ ] | [ ] |
| Data protection officer, if one is designated | [ ] | [ ] | [ ] | [ ] |

Review date: [LAWYER: 12 months after sign-off, or earlier when a feature above changes].

### Training records (slice 5.2), for the lawyer

What is kept: which courses a worker was given, due dates, the worker's short note, a manager's reason for sending
back or cancelling, who confirmed it and when. Purpose: showing that staff were trained (performance of the
employment contract and legitimate interests, never consent alone). Who reads it: the worker, their line manager,
HR, the owner. It is in the worker's data copy. It is deleted with the company's data. Confirm with the lawyer that
the worker privacy notice covers it.

### Goals (slice 5.1a), for the lawyer

What is kept: each goal's words and due date, how far along it is, the person's and manager's short notes, the
reason a goal was turned down or dropped, and who decided it and when. Purpose: agreeing and following up what a
person is working towards (performance of the employment contract and legitimate interests, never consent
alone). Who reads it: the person, their line manager, HR, the owner and super admin. Admins and Finance do not,
unless they line-manage the person. Nothing is scored or worked out by the app, and no goal changes pay or
starts any disciplinary step. It is in the person's data copy, stays with a leaver's staff file and is deleted
with the company's data. Confirm with the lawyer that the worker privacy notice covers it.

### Job applications (slice 5.4a), for the lawyer

What is kept: the applicant's name, email address or phone number, a short text on why they may suit the job, their
CV (which may hold more than is asked for), stage, notes by the company, and the reason if it is kept for a dispute.
The company is the controller and Metalira the processor. Basis: steps before a contract at the person's request and
legitimate interests, not consent. Who reads it: owner, super admin and HR. Kept: unsuccessful and withdrawn
applications are deleted automatically 6 months from the decision, longer only while marked for a live dispute; one
left untouched for 12 months is marked unsuccessful first. No talent pool. Applications the company types in have no
notice from the app: the screen tells the user to tell the applicant (the public page of slice 5.4b will carry a
notice above Submit). To confirm: how long a hired person's application is kept; what happens to a job offer's copy
of the name and address; whether the company's own notice needs wording for CVs it was sent.

### Review rounds (slice 5.1b), for the lawyer

A company may keep a self-review, a manager's review and the person's sign-off comment on a form it builds, with
optional scores on a scale it names. Personal data: what is written about a person's work, their own account of
it, scores and dates. Lawful basis: the employment contract and the employer's legitimate interest, not consent
(the lawyer's answer of 26 December 2026). Read by the person, their line manager, HR, owner and super admin only;
the person sees the manager's review when it is shared for sign-off, so a subject access request before then does
not include the draft through the app (**confirm with the lawyer**). Risks: unfair scoring (no automatic score,
ranking or pay effect; the person can comment), free text holding health or other sensitive details (the app
refuses phone, account and ID numbers but cannot recognise the rest; the company's policy must say what not to
write), cross-team access (enforced in the database). Retention: with the staff file, deleted with it. Nothing
is sent to Lira or outside the app.

### Public application page (slice 5.4b), for the lawyer

- **Built but locked** until the applicant notice (`applicant-notice.md`, draft) is approved.
- **Data flow:** an applicant types their name, email or phone, a message and optionally a CV on a public page; our
  server stores it as an application of that employer (controller), Metalira as processor, hosted in Ireland.
  The same who-sees, 6-month and 12-month deletion rules as applications HR adds (5.4a).
- **Also kept:** a keyed one-way code of the network address (an IPv6 /64), one day, to limit repeated sending;
  the notice version shown.
- **Residual risk (abuse):** with no captcha, somebody with many network addresses can send false applications up to
  the daily limits and fill a company's share of the space for CVs (30 MB, 10 MB in its trial), or with links from ten or
  more companies the 300 MB all share, so that real applicants send without one. Limits, the notice to HR,
  deletion and turning the link off are the controls; the risk is accepted until it happens.
- **Risks:** a false job page collecting details (the employer's name is free text; the page says never to pay and
  can carry a report address); special categories in a CV or message (notice asks to leave them out; long numbers
  are refused in typed boxes, not in the CV); malicious files (PDF only by first bytes, download only, not virus
  scanned); someone applying in another person's name (nothing is emailed; the person can ask for deletion).

### Purchase requests (slice 6.2), for the lawyer

- **Built, off** until a company switches Buying on.
- **Data:** what a manager asks to buy, why, the estimate, the date, an optional quote (PDF or photo), and who
  approved or refused it, with any reason. About managers' work, not workers. Typed text refuses long numbers.
- **Who sees:** the requester, whoever decided it, the first approver, owners, super admins, Finance and operations
  managers. Branch-limited managers, workers and Lira see none. Change history rows: owners and super admins.
- **Quotes:** a private bucket, a 60-second link after the same check. A quote may carry a supplier's contact
  person; camera data is taken off photos (JPEG). Not virus scanned.
- **Kept** while the company uses the app, in the company export, deleted with everything else after it leaves.
  Not in a person's data copy (requests belong to a manager login, not an employee record).
