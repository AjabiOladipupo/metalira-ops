# Phase 12 wave 2: the staff file

**Status: approved by the owner, 22 Dec 2026 ("Yes to all, build and merge wave 2"): the recommended answer to all ten decisions below. 2.6a (two-step sign-in) was to wait until the owner had tried it; on 24 Dec 2026 the owner said "Yes, release two-step sign-in without my try-out". All six slices are merged, and the wave was signed off on 24 Dec 2026 ("Sign-off" below).** The outline is in
[docs/PHASE_12.md](PHASE_12.md) "Wave 2". This page replaces it where the two differ.

**The idea:** everything a company keeps about a person in one place: their papers, their signed contract, what still has to be done when
they join or leave, and what company property they hold. Today it is in a cabinet, a WhatsApp chat and someone's memory.

| Slice | What people get | Size |
|---|---|---|
| 2.1 Staff documents | A private file for each person, with expiry dates | Medium |
| 2.2 Letters, signing and policies | Send a letter or policy; the person reads and signs it in the app | Large, built as 2.2a and 2.2b |
| 2.3 Joiner and leaver checklists | A task list that starts by itself when someone joins or leaves | Medium |
| 2.4 Equipment register | Who holds which laptop, radio or key | Medium |
| 2.5 Your own fields and the org chart | Extra details the company chooses, and a chart of who reports to whom | Medium |
| 2.6 Two-step sign-in and change history | A code from a phone app at sign-in, and a page of who changed what | Medium, built as 2.6a and 2.6b |

## What you have already decided (22 Dec 2026)

| Question | Answer | How it is recorded |
|---|---|---|
| Are e-signatures valid for employment contracts in Nigeria? | "Yes" | The owner's answer. The owner has not said it came from a lawyer |
| How long are staff documents kept? | "kept always for historical records", then "Keep them with no end date, my lawyer confirmed" | The lawyer's answer, as the owner reported it. Former employees' documents included |
| What happens when a company stops using Metalira Ops? | "Yes" to the same rule as everything else (DR.1) | Staff documents are deleted with everything else 12 months after the company leaves. It can download a copy first |

Both gates in the outline are closed. **No slice waits for a retention answer**, and no setting or screen for a time limit is planned. The
design can still take one later (see 2.1, "If a limit is ever needed"). The answer is also in [docs/RULES_NIGERIA.md](RULES_NIGERIA.md)
"Former employees' documents".

## What the code already has (checked on `main`, 22 Dec 2026)

| Part | Today | What it means here |
|---|---|---|
| Certificates and licences (L2.16) | Private bucket, file checks, expiry reminders, "Waiting for a check" for a worker's own upload | 2.1 copies this pattern. Licences stay where they are |
| Details links (11.11) | A signed-out link for an existing employee, checked by phone number or staff ID | 2.2b reuses the link rules |
| Ending employment (L2.14, L2.18) | Several routes: one person, several people, a failed probation. All end at one status change | 2.3 starts the leaver list from that change, so no route is missed |
| A leaver's sign-in | Ends as soon as their status changes (trigger `workers_end_sessions`) | A leaver can't open the app to sign or see anything. See 2.2 and 2.4 |
| Signed agreements for deductions (LW.1) | A loan, advance or property agreement recorded by the owner or HR; only final pay can take it | 2.4 points to it and adds no other way to deduct |
| Materials store (7.2) | Items can be marked "equipment", issued to a **site**, with a cost | It never knew which **person** holds a thing. 2.4 does, and records no cost |
| "HR file" on a person's page | Already there: queries and leave | The new part is called "Documents", so there are not two files |
| Written statement of terms | The app already works out the date (3 months from the start) and reminds HR | 2.2 shows the signed contract beside that date |
| Line managers | Already refuses a loop, in the database | The org chart needs no new rule |
| Audit log | Kept since the first phase. Owner, super admin and admin may read it (admins without payroll). **No screen shows it** | 2.6b is a screen, with no new record keeping |
| Code from a phone app (TOTP) | Switched on for the whole project; only the Metalira admin portal asks for it (AP.1) | 2.6a brings the same step to managers |

### Where this differs from the outline

1. **2.4 does not need 2.3.** They can be built side by side; whichever is second adds the "equipment returned" tick.
2. **2.5's org chart does not need department levels (12.6)**, which are built anyway. It follows line managers.
3. **2.2 is really two jobs.** Staff already in the app sign after signing in. A job offer goes to someone with no login, through a public
   link, and needs its own security review. So 2.2a comes first and 2.2b after.
4. **2.6 is two unrelated jobs** with different risks. Two-step sign-in changes the check every screen depends on. The history page doesn't.
5. **The company download would leave these files out.** The export carries a fixed list of file stores and stops at 2 GB of files. The copy
   you promised companies needs both changed. That work is in 2.1.
6. **The usual change log would show salaries to admins.** It copies whole rows, and admins, who don't see pay, can read it. A letter with a
   salary in it, and any private field, must log only that something happened.
7. **Two-step sign-in would break five existing steps** where a password is typed again, such as the sole owner's bank change, because
   typing it again starts a new sign-in without the code. 2.6a must fix each one.

## Rules for every slice

- **Off until switched on.** Documents, Letters, Checklists and Equipment each get a switch in Settings > Company, off by default for every
  company. While off they are absent from the menu, Home, emails and Lira, and the database refuses new entries. Nothing is deleted; exports
  still carry it. The history page and two-step sign-in need no company switch.
- **Whose business it is.** All of it belongs to the People part of the app, so a custom role that hides People sees none of it, and none of
  it shows while People is off.
- **Nobody handles their own record.** A manager who is also an employee can't check, change or withdraw anything on their own file. They
  read and sign their own as any employee does. Only an owner reads their own restricted papers from the manager side.
- **History is added to, never rewritten.** A correction is a new record with a reason and a name.
- **Notices are email or in-app only.** Emails say that something is waiting. They never carry the document, its contents, pay or personal
  numbers, and never have an attachment.
- **Lira never signs, sends, uploads, checks, withdraws or hands over anything.** The database refuses it too. Lira never reads the text of
  a document.
- **Metalira staff never open a company's staff documents.** The admin portal gets counts and sizes only.

**For the builder, on every new table:** `organisation_id`, row-level security with `private.user_org_ids()` or the role helpers, a row in
`private.area_tables` (People, with the person's own column), the truncate and history guards, 9.2's deletion bypass in every trigger that
fires on delete, an entry in the isolation registry, a declaration in the work-records test, and refusals in `src/lib/refusals.ts`. The four
switches are added once, in 2.1: `private.section_tables` and its helpers accept only `billing` and `projects` today, so 2.1 widens them,
Metalira support's lock list and the exports' switched-off list. "Never through Lira" uses `private.from_lira_card`. Migrations sort after
`20270101100000`; take the number just before merge.

---

## 2.1 Staff documents

**What you get:** on each person's page, a Documents list: ID copy, signed contract, guarantor form, reference letter, and any other type
you add. Each can have an expiry date. A page lists what is missing and what expires soon. Example: HR sees "6 drivers' medical forms expire
in January" and asks for new ones.

Certificates and licences stay in their own section, because rotas read them. The Documents page shows a link to them, not a second copy.

**Who can do what**

| | Ordinary type (for example, a reference letter) | Restricted type (ID, contract, medical, discipline, anything showing pay) |
|---|---|---|
| Owner, super admin, HR | Read, add, check, correct | Read, add, check, correct |
| Admin, ops manager | Read, add, check | Sees only that it is on file, and its expiry |
| Line manager | Reads their own team's, if the type allows it | Nothing |
| Finance | Nothing, unless they are somebody's line manager: then as a line manager | Nothing |
| The person | Reads their own and uploads what is asked for | Reads their own, unless the type is marked "HR only" |

New types start as restricted. An "HR only" type tells whoever adds a file that the person can still get it in a copy of their own data. A
type that has files can be made stricter at once. Making it more open asks for a confirmation that shows how many files it opens.

**A person's own upload** waits for a check, as certificates do, and nobody checks their own.

**A wrong upload.** HR, the owner or a super admin can correct a file put on the wrong person or under the wrong type. They choose "Wrong
person" or "Wrong file" and give a reason.

- The file closes at once to the person it was wrongly on, their line manager and everyone else.
- "Wrong person" puts it on the right person as a new entry. The old entry stays, saying who moved it, when and why.
- A withdrawn file is left out of the wrong person's data copy. Otherwise one worker would receive another worker's ID.
- The record is never edited or deleted, and each step writes an audit row (record numbers, never the file's name; the reason only for an ordinary type).

**If a limit is ever needed.** Files are reached only through their record, each record knows its person and type, and a person's last day
is already stored. A later slice could add a rule and one clean-up job without changing these tables. Nothing for it is built or shown now.

**Tables**

| Table | Holds |
|---|---|
| `document_types` | Name, restricted or ordinary, HR only, line manager may read, needs an expiry date, who must have it, warning days. Archived, never deleted |
| `worker_document_files` | The stored file: size, type, fingerprint (SHA-256), who uploaded it. Insert-only. The path holds the company and a file number, **not the person**, so correcting a mistake never moves a file |
| `worker_documents` | Person, type, file, dates, source, status: waiting, active, replaced, rejected, withdrawn |
| `worker_document_requests` | "Please upload your guarantor form", when, by whom, answered or cancelled |

Bucket `staff-documents`: private; no direct read or write by anyone signed in. The server gives a 60-second link after checking access and
writing the audit row, as LW.1's agreements do. PDF, PNG and JPEG only, checked by their first bytes, not their name.

**Screens:** Documents on `/app/people/[id]`; People > Documents (`/app/people/documents`: missing, expiring, waiting for a check); Settings
> Document types (`/app/settings/document-types`). Worker app: Me > Documents (`/m/me/documents`). Linked managers: Me > My documents. All
work at 390px. A phone photo is made smaller before upload.

**Limits:** 10 MB a file, 20 uploads a person a day, 100 current documents a person, 40 types a company, 60 file openings an hour for each
manager.

**Emails:** none new for managers: "3 documents need a check, 6 expire this month" joins the one morning email (11.14), and Home's "Needs
you today". The person gets an inbox item, and an email if they have an address, when asked for a document, at most 3 a day.

**Download and deletion (needed for the promise above):** add the bucket to the company copy and the person's copy, with restricted files
only for those who may open them. Let a company over 2 GB download its files in parts by year, because staff documents will take companies
past the limit. Deletion after 12 months already covers every bucket by company; a test proves it for this one.

**Reuses:** certificates' upload, file check, orphan sweep and waiting status; the signed-link pattern; the morning email; department and
category filters.

**Lira:** one read, "whose documents are missing or expiring": names, type and date only. Restricted types are counted, not named, for
anyone who can't open them. No card.

**Tests:** each role against each kind of type; another company; own record; the wrong-person correction, including both people's data
copies; a renamed program file refused; a link that has expired; the daily limits; the parts download adds up to everything; deletion of a
closed company.

**Reviews:** security. **Risks:** ID scans are the most sensitive files the app will hold, and a NIN on a scan can't be masked as a typed
NIN is. The controls are restricted by default, an audit row for each manager's opening, and short links. **Needs:** nothing.

### What 2.1 built

Migration `20270112100000_staff_documents.sql`. Everything below is off until a company turns Documents on.

**The four switches (for 2.2, 2.3 and 2.4 too).** `organisations.documents_enabled`, `letters_enabled`, `checklists_enabled` and
`equipment_enabled`, all false. One function changes them, one part at a time: `set_staff_part` (owner, super admin, admin; audited; never
through Lira). Each also counts as off while People is off. A later slice adds a `private.section_tables` row for each of its tables, calls
`private.assert_section_on`, and sets `ready: true` in `src/lib/staff-parts.ts`. The switch is in Settings > App and features > Personal
files. Metalira support can take a part away and give it back; only the company turns it on. Exports carry what a switched-off part holds.

**Who opens a file** is one rule in the database, `private.staff_document_way_in`, and the table's own policy says the same.
- An admin or an ops manager gets a restricted paper's type, that it is on file, and its expiry, from `person_documents` and
  `staff_documents`. The table gives them no row, so dates, reasons and record numbers can't be read past the screen.
- Rights add up. Finance, or anyone else, who is somebody's line manager reads what a line manager reads: My team > Documents.
- Somebody who left opens nothing, even with a session still alive: the database checks their record too.
- Only the owner, a super admin and HR change types. An admin who could make "ID copy" ordinary could then open every ID.
- Opening goes: the database checks, writes the audit row (record numbers only) and counts it (60 an hour); the server makes a link that
  works for 60 seconds, for that login only; when the link is used the database checks again, and our own server sends the file. So **a type
  made stricter, or a paper corrected, closes at once, links already given included.** No link to the store leaves the server.
- The file comes as a download called `document.pdf`, with the type the server checked at upload, `nosniff` and `no-store`. A browser
  keeps no copy, but the person's Downloads folder does.

**The change log** has its own rule on these rows. An owner reads all. A super admin or an admin reads none about their own record, a
paper moved onto it included. An admin reads only rows of a type that was ordinary then and still is. A role that hides People reads none.
For a restricted type the log says "Reason kept with the paper." and never the words. A company export follows the same rule.

**A file and its paper are recorded in one step**, after every check, and the database refuses a file on record without a paper. So a refused
one leaves only an upload, deleted at once and again by the daily sweep. Every upload started is counted. The add takes only the stored object the server looked at, unchanged and less than
90 minutes old, and a refused upload's check is forgotten.

**No file name is stored.** Scans are named after people, and a file can turn out to be somebody else's.

**A wrong upload** has three choices: wrong person, wrong type or dates, wrong file. The old entry opens for nobody, an owner included. A
paper the mistake had replaced comes back, and a request it had answered is open again unless another current paper of the type
answers it. No daily limit stops a correction. The wrong person's data copy holds neither the file, nor the record, nor the log of it.

**The files in parts.** A company with more than 2 GB of files, or more than 50,000, sees "Files in parts" on Settings > Data and export: by
the year each file was stored, and a year in parts of about 500 MB or 2,000 files, oldest first. New files go at the end. Limit: 30 parts an
hour, 100 a day, apart from the whole export's own limit. The records come in the export without files.

**What the switch screen says about backups:** our daily backup covers the app's records, not uploaded files, so a lost file can't be
brought back from it (decision 9).

**Defaults I chose** (Claude, under the owner's delegation):
1. "20 uploads a person a day" counts uploads started for one person's record, whoever starts them. One manager may start 300 a day, so HR
   can load a new team's papers; a worker 20. What managers add and what the person sends are counted apart.
2. More than one current paper of a type is allowed, such as two reference letters. Whoever adds one says which it takes the place of.
3. Four types to start with: ID copy, Signed contract and Guarantor form (restricted), Reference letter (ordinary). Nobody has to have them.
4. "Who must have it" is everyone, some staff categories, or some departments with those under them.
5. A person sends only what was asked for, or a type they must have with none in date. A request stays open until a paper is accepted.
6. Papers can be added to someone who left. Only people who still work here show as missing one, or are asked.
7. An owner's company export has every stored file. A super admin's leaves out their own papers and withdrawn files; the README says so.
8. Asking the same person for the same paper again waits 3 days.
9. The change log never says why somebody's upload was turned down: admins read the log.
10. The files in parts hold no records, and one person should download every part: a super admin's parts leave out their own papers.

**Refusals:** MLSD0 to MLSD9. **Lira:** one read, `documents.missing_or_expiring`; every other entry is `agent: false` and the database
refuses it too.

**How to check it:** turn Documents on, open a person's Documents tab, add a paper, put it on the wrong person and correct it with
"Something is wrong". Then ask someone for a paper from People > Documents and send it from the worker app.

**Not covered:** a NIN on a scan can't be masked; two papers with the same fingerprint aren't pointed out; the legal drafts in `docs/legal/`
don't mention staff documents yet ("For your lawyer" below).

---

## 2.2 Letters, signing and policies

**What you get:** write a letter once with blanks for name, job title, start date and salary. Send it to one person or many. Each reads it
on their phone and signs. You see who has signed. Example: 40 guards sign the new leave policy in two days, with no printing.

**Two kinds**

| | Sign | Read and confirm |
|---|---|---|
| For | Contracts, offers, confirmation and warning letters | Policies, handbooks |
| The person does | Reads to the end, types their full name, ticks "I agree to this letter", enters their PIN or password again | Reads, presses "I have read this" |
| Can say no? | Yes: "I don't agree", with a reason that goes to HR | No, but can leave it unread; HR sees that |

**What makes a signature hold up:** the app keeps the exact PDF the person saw and its fingerprint, the name they typed, the date and time,
how they signed in, and who signed for the company. The signed PDF gets a last page with these facts. Anyone can compare the fingerprint
later to show that nothing changed. The app says "signed electronically"; it makes no legal claim beyond that.

**Rules**

- A sent letter is never edited. To change it, withdraw it and send a new one; both stay on file. A signed one can't be withdrawn, only
  replaced by a later one.
- Letter templates are dated versions. A sent letter keeps the version it was made from.
- **A letter never changes pay.** Signing a contract that says ₦150,000 sets no pay rate. The screen says so, and warns when the letter's
  figure and the person's pay rate differ.
- Only people who can see pay on screen can write, send or open a letter that has a pay blank: owner, super admin and HR. Admins and ops
  managers may send ordinary letters and policies.
- Nobody sends a letter to themselves or signs for someone else. A supervisor's crew phone can't sign for a crew member.
- Someone with no phone sign-in signs on paper. HR uploads the scan (2.1), and it shows as "Signed on paper".
- A signed letter goes into the person's Documents by itself, as a restricted type.
- A leaver can't sign in, so an unsigned letter is cancelled on their last day. Their signed letters come in a copy of their data (9.2).
- **It doesn't replace the signed agreement for a deduction.** Your answer was about employment contracts. Loan, advance and property
  agreements keep today's route until a lawyer says a signature in the app is enough for them.

### 2.2a Staff already in the app (first)

**Tables**

| Table | Holds |
|---|---|
| `letter_templates`, `letter_template_versions` | Name, kind (sign or confirm), dated text, blanks used, contains pay |
| `letters` | Person, template version, who sent it and who signs for the company, due date, status: sent, signed, confirmed, declined, withdrawn, cancelled |
| `letter_contents` | The filled-in text and its PDF. Kept apart, because it may show pay: only the person, the owner, a super admin and HR read it, and it is never copied to the change log |
| `letter_signatures` | Insert-only: typed name, time, sign-in session, fingerprint, answer |
| `policy_sends` | One policy sent to a group (everyone, department and those under it, staff category, office), and whether new joiners get it too |

The database fixes the list of people when a policy is sent. If "new joiners too" is on, someone added later gets it on their first day.

**Screens:** People > Letters (`/app/people/letters`: waiting, signed, declined, by template), a letter's page, a send screen with a preview
of one real person's letter, Settings > Letter templates. Worker app: "1 letter to sign" on Home, and `/m/letters/[id]`. It opens and signs
online only; no offline signing. Linked managers: the same under Me.

**Limits:** 500 people a send, sent in chunks of 100; 20,000 characters a letter; 50 templates; 5 wrong PINs locks as sign-in does.

**Emails:** to the person: "You have a letter to read", with a link to sign in; one reminder after 3 days and one on the due date. HR's
morning email: signed, declined, overdue. The sender gets an email at once only when someone declines.

**Lira:** a read, "who hasn't signed" (names, letter's name, due date; no text, no pay). A card that reminds those people, as with
certificates. Lira never drafts a contract, and never sends one.

### What 2.2a built

Built 24 Dec 2026 on `slice/w2-2a-letters`, migration `20270112140000_letters.sql`. Everything is off until a company turns Letters on
(`letters_enabled`, 2.1's switch: Settings > App and features > Personal files).

**Who does what**

| | Letter to sign, or private | Letter to read, not private |
|---|---|---|
| Owner, super admin, HR | Write, send, open, withdraw, record as signed on paper | The same |
| Admin, ops manager | Nothing: not even that it exists | Send, follow, remind, withdraw. Not open |
| The person | Read, then sign or say they don't agree | Read, then "I have read this" |
| Finance, line manager, Metalira support | Nothing | Nothing |

Nobody sends, withdraws or checks their own letter. Whoever sent a letter never answers it either, by that login or by a record it speaks for,
also when linked later. Admins and ops managers send only what people read, because decision 3 has an owner, a super admin or HR sign for the company.

**What is fixed, and when**

- **At sending:** the text with its blanks filled from the record, its fingerprint, the wording's version, the company's name and address, and who
  sends it (name, role and login email). A letter to sign goes to people somebody chose. A policy can go to a group, whose people are fixed then.
- **When it is first opened:** the PDF, stored once and never made again. The database keeps its SHA-256 fingerprint and which stored object it is.
  Nobody can sign before that, or if the stored file is no longer that one. Making it then, not at sending, lets 1,500 people get a policy in 1.5 seconds.
- **At signing:** the name typed, the time, the login and session, that the PIN or password was typed again, both fingerprints, when the PIN was
  last set, and who sent the last sign-in invite. One row, never changed.
- **After signing:** a second PDF with the same text and a page of these facts. It goes on the person's file under a type called "Signed letters".

A template change is a new version and touches nothing sent. A signed letter can't be withdrawn or edited by any writer, the secret key and the database
owner included. A newer letter takes its place once that one is signed too; if the newer one falls away, the old one is in force again.

**Signing.** The server checks the PIN with the sign-in's own counter (5 wrong ones lock signing in for 15 minutes, and the screen says not to sign out), or a linked
manager's password in a session of its own that is closed at once. It then tells the database, for this letter, login and session, for 3 minutes, once.
The person's own call signs. `src/server/identity/type-again.ts` is the one place for both checks; 2.6a changes it there. **"I have read this" asks for no PIN and is never called a signature.**

**Somebody who could give a worker a new PIN could sign as them.** So the page of facts shows who sent the last invite and when the PIN was set, and a
letter can't be signed for 24 hours after a PIN reset that its sender made. A person's first PIN isn't held back: a new starter whose only HR
person invited them signs the same day.

**Pay.** A letter with a pay blank, or to sign with an amount typed in, is always private. An open letter to sign with any number in it is saved with a
warning. The change log and Change history hold that something happened, never the text, an amount or a reason, and never a private letter's name. Emails and
notices never name the letter. No letter changes a pay rate; the preview warns when an amount in it isn't the person's.

**A missing detail** stops the send and names who and what, with a link to each person, and "Send to the other 38". Policies use only blanks nobody can be missing.

**The "Signed letters" type** can't be renamed, opened to more people, archived, asked for or added to, and its papers can't be corrected onto somebody else.
Admins see neither the type nor that anybody has one. While Documents is off, signed copies wait, and People > Letters says how many.

**What a PDF can show.** What a person reads on screen is what the PDF prints. A wording with a character the PDF font lacks (an emoji, ☐, Arabic, Chinese) or one that hides or turns text is refused, by name.
A name or job title with one is never refused: that person is left out as if the detail were missing, and the character is named. The list is in `private.letter_unprintable`, and a test checks it against every font file.

**Yoruba, Igbo and Hausa letters in every PDF.** The PDF library prints an accent after its letter when the two have no character of their own ("Ọkẹkẹ́"). The five font files now hold each such letter ready-made
(`scripts/fonts/compose_accents.py`; SIL OFL allows changed copies). Payslips, invoices, receipts, ID cards and reports made from now on have it; stored PDFs are never made again.

**On paper.** The preview says who has no app sign-in. HR prints the PDF, adds the scan to Documents under a restricted type and picks it on the letter's page. If the scan is
later taken off, the letter waits again.

**The 06:00 job** (`/api/cron/query-reminders`) sends policies to people who joined, on their first day; reminds after 3 days and on the date;
finishes signed copies. A policy whose sender has left or lost the role stops going to people who join, and the Letters page, Home and the
morning email say so.

**Read-only or suspended companies** send nothing. Reading and signing go on.

**Copies and deletion.** The company's and the person's copies carry the letters, with Letters on or off. A letter withdrawn as "about somebody else" is one line in
that person's copy: when it was sent and taken back, and by whom. Its name, reason, text and PDF aren't there, and the README counts such letters. A super admin's company copy leaves out their own. A closed company's letters and files go with everything else.

**Lira** may list who hasn't answered (`letters.unanswered`) and remind them with a card (`letters.remind`). The database refuses the rest (MLLT0).

**Speed**, 1,500 people, in milliseconds, before and after fresh statistics:

| Preview | Send a policy to all | Send 500 contracts | The list | Take back 1,500 |
|---|---|---|---|---|
| 67 and 58 | 1,533 and 1,432 | 518 and 499 | 18 and 22 | 639 and 632 |

**Defaults I chose** (Claude, under the owner's delegation):
1. Only the owner, super admins and HR write the wording.
2. The app supplies four outlines (contract, confirmation, warning, policy): a layout, blanks and parts marked [Write …], and no legal wording. A letter with such a part left can't be sent. Each says to check with your lawyer.
3. A person types their name as the record has it. Capitals, accents and order don't matter.
4. "I don't agree" asks for a reason and no PIN. HR sends a new letter to go on.
5. One waiting letter of a kind for a person. Up to 500 people chosen, 5,000 in a group, 20,000 letters a day.
6. The same letter can be reminded of once in 3 days. The 3-day reminder and the one on the date are the app's own.
7. A policy keeps going to people who join in the wording that was sent. Sending the new wording to the same group takes over.
8. A withdrawn letter closes to the person in the app, who reads the reason, sees who withdrew it, and has it in a copy of their data (one about somebody else as a single line).
9. The written terms' date (Labour Act s.7, L2.18) shows on the person's page beside "Contract signed", from [docs/RULES_NIGERIA.md](RULES_NIGERIA.md).

**Refusals:** MLLT0 to MLLT9, MLLTA.

**How to check it:** turn Letters and Documents on. In Settings > Letter templates choose Employment contract, replace each [Write …] part and save. Send it to a person
with a worker sign-in, sign it on a phone, and open the letter's page: the fingerprint there is that of the PDF as sent.

**Not covered:** other languages; attachments; a signature in the app for deductions from final pay (question 4 below); whether these signatures satisfy any
particular law, which the app doesn't claim. If the file store were ever restored from a copy, letters not yet signed would have to be sent again.

### 2.2b Job offers to people not in the app yet (second)

HR enters the person's name and email. They get a link, type the email address the offer went to, read it, and accept or decline. Accepting
offers HR one button: "Invite them to fill in their details", with the name and email filled in (the existing invite). The signed offer
joins their Documents when they become an employee.

- One new table, `letter_links`; `letters` also takes a name and email instead of a person until they join. The secret part of the link is
  stored only as a fingerprint, works for 14 days, once, and locks after 5 wrong tries. The page says nothing about the person until they
  pass the check, is hidden from search engines, and shows one plain refusal for every failure.
- Limits: 20 offers a day a company, 5 links an offer. It stops while the company is read-only, suspended or paused by support, like other
  emailed links.
- This check is weaker than signing in: whoever has that mailbox can accept. The signed page says so ("accepted from a link sent to this
  address"). When they join, they confirm the same contract again in the app.
- An offer that is never accepted belongs to nobody on the staff list. It is kept as every other staff document is, readable by the owner,
  super admin and HR.

#### What 2.2b built

Built 24 Dec 2026 on `slice/w2-2b-offers`, merged the same day (PR #333), migration `20270112200000_job_offers.sql`. Part of Letters, so off until a company turns Letters on.

**Two differences from the plan above.** Offers have tables of their own (`job_offers`, `job_offer_contents`, `letter_links`, `job_offer_answers`): every rule of 2.2a reads the
letter's employee, and an offer has none. And **nobody in the company ever sees the link**. HR knows the address, so with the link they could accept as the person. The server makes the link, only the
secret key records its fingerprint, and it leaves by email alone. If email is down or the day's emails about offers are used up, the offer's page says so and HR sends a new link later.

**Who:** owner, super admin and HR. Admins, operations managers, Finance and line managers aren't told that there are offers, on any screen, in Change history, in exports or in emails. HR's or a
super admin's own offer, joined or only sent to an address of theirs, is for an owner. Lira does nothing with offers (MLJF0).

**The public page** (`/letter/<link id>.<secret>`)
- Opening it looks nothing up, so it is the same for every address, real or not. A link preview or a mail scanner learns nothing and changes nothing.
- The person types the address it was sent to. Capitals and spaces don't matter; an address with a look-alike letter in it can't be typed as an offer's.
- Every reason it doesn't open gives one sentence, after the same time: no such link, an old or replaced one, a wrong address, too many tries, Letters off, a company that is suspended, read-only or closed, or whose job offers Metalira support paused.
- Five wrong addresses end that link, and HR can send a new one, five an offer. 20 tries an hour a link. A network address is counted only when it fails (300 an hour), so whoever has the link and the right address is never refused because others share their network.
- Beside the opened letter: "Never pay anybody for a job. Metalira doesn't check this company." A company or sender name that passes for Metalira isn't used in the email.
- They accept with their full name and a tick, or say why not. Two presses are one answer. The same link gives them their copy until its 14 days end.
- No session; hidden from search engines; the link stays out of referrers, caches and error reports; the PDF comes by a form, never by an address.

**What was accepted is fixed** as in 2.2a: text, wording version, time, who sent it, the address, the link's time, and the PDF's fingerprint. **It is never called signed.** The page, the PDF and the history say "accepted from a link sent to this address", and
that it is weaker than signing in.

**Joining.** "Invite them to fill in their details" opens the existing invite with the address and job title filled in. Then HR chooses "This is them", which is offered only for a working record with
the offer's address and more than somebody having typed it there: they joined through an invite sent to it, set their PIN from an invite marked as emailed and the address hasn't changed since, or sign in with it. This isn't proof against HR itself, who can hold an
invite's token. **Follow-up for 2.2a and 2.2b together:** mark a worker invite as emailed only when the server emailed it. If the record's name isn't the offer's, HR ticks that it is the same person, and the database asks for it. The very same text goes to them as a letter to sign in the app
(the database refuses a different one). Only once they sign it does the accepted offer go on their file. If they don't agree, nothing is filed and HR may choose again.

**Withdrawn while they read it:** accepting is refused, and says it was taken back, because they have passed the check. "It went to the wrong address" ends every link at once and says nothing new to whoever has one. It can be said of an answered offer too: the answer stays on record. Closing one as "not joining" leaves the link, so the person keeps their copy until its 14 days end.

**The same person twice:** one waiting offer an address. An address of somebody who works or signs in here is refused, with "send them a letter to sign". A leaver's is allowed, and said. The same name is said and stops nothing.

**Somebody who never joined** is kept with no end date, as every staff document is. Their offer's page has "If they ask what you hold about them": after HR ticks that they checked who is asking, a ZIP of every offer to that address, the answers, the links
and the PDFs. It is logged. A copy of an employee's own data says when an offer to their record's address isn't in it. There is no delete button: who may delete, and when, is a question for the lawyer ([docs/RULES_NIGERIA.md](RULES_NIGERIA.md) "Job offers to people who never join"). A closed company's offers go with everything else.

**A new link** takes one of the day's emails first. The link they have goes on until the new email has gone, and only sent ones count towards the five.

**Metalira support** can pause job offers for a company (feature `job_offers`) and sees how many it sent in 7 and 30 days, never to whom or what they say.

**Emails** have daily counts of their own: 20 links a company (8 on trial), 20 notices that somebody answered, and 40 overall for both kinds together, 25 links and 15 notices; one that fails gives its place back (`OFFER_EMAIL_PLATFORM_CAP`, server only, raises the 40 on a paid email plan). To the person: the company, who sent it and what the page asks; never the job, the pay or their name. To the sender: that somebody
answered. The person gets no reminder. HR's morning email says once that an offer had no answer in 14 days.

**Defaults I chose** (Claude, under the owner's delegation): 20 offers a day a company, as planned, and 5 on trial; the pay is typed for the letter only and sets nobody's pay; a wording with a staff ID can't be an offer; an accepted offer is closed as "not joining" with a note, never withdrawn.

**Refusals:** MLJF0 to MLJF7, MLJF9.

**How to check it:** turn Letters on and write a letter from the outline "Job offer". In People > Letters > Job offers send it to an address you can read. Open the link, type the address, accept, and compare the offer's page with the last page of the PDF.

**Not covered:** other languages; attachments; an offer to somebody with no email address.

**Tests:** the PDF signed equals the PDF shown, by fingerprint; every edit after sending refused; an admin finds no salary in the letter,
list, change log, export or Lira; decline; a leaver; a session signed out half way; two presses make one signature; a policy to a department
with sub-departments; a link used twice, late or by another address; no pay rate changes in any case.

**Reviews:** security for both. Money review not needed: nothing here reaches pay. **Risks:** poor wording in a company's own contract; a
shared phone, which is why the PIN is asked for again. **Needs:** 2.1. **Before customers rely on it:** the lawyer's wording for any starter
letter (decision 4). The feature itself doesn't wait.

---

## 2.3 Joiner and leaver checklists

**What you get:** a list that starts by itself. Example, a guard joining: collect ID, sign contract, put bank details in, give uniform and
radio, first shift. For a leaver: collect the radio, last day set, final pay prepared, papers handed over. Each task has someone responsible
and a date.

**How it works**

- Two lists to start with, joiner and leaver, as suggestions you edit. A company can keep up to 10, chosen by department or staff category.
- **Tasks the app can see tick themselves:** contract signed, documents on file, bank account approved, pay rate set, worker app joined,
  equipment returned, final pay released. A person can't tick these by hand, so a tick is always true. A task that doesn't apply can be
  skipped with a reason.
- Everything else is ticked by the person responsible: HR, the line manager, a named manager, or the new employee.
- **It never blocks anything.** Someone can start work, be paid, leave and get final pay with tasks still open. Final pay has a legal due
  date that a missing radio doesn't move. The final-pay screen only says "2 leaver tasks open".
- A list starts when a person is added with a start date in the last 30 days or ahead, so importing 300 existing staff makes no lists. HR
  can start one by hand.
- If the last day is changed, the dates move. If someone is ended by mistake and put back, the leaver list is cancelled and kept.

**Tables:** `checklist_templates` and `checklist_template_tasks` (changes affect new lists only), `worker_checklists` (person, kind,
status), `worker_checklist_tasks` (copied from the template when the list starts, with who, due date, and either a fact the app checks or a
tick), `worker_checklist_events` (insert-only: ticked, un-ticked, skipped, by whom, why). A trigger on the employee row starts lists, so
every route counts, as probation does today. The name "setup checklist" (11.5) is taken, so the code uses `worker_checklists`.

**Access:** owner, super admin, HR and admin manage everything. Ops managers read all and tick tasks given to them. A line manager sees
their team's lists and ticks their own tasks. The employee sees only the tasks meant for them. Pay and bank tasks show "done" or "not done"
to others, never a figure. On one's own list a manager ticks only the employee's tasks.

**Screens:** People > Joining and leaving (`/app/people/checklists`), a section on the person's page, Settings > Checklists, rows in "Needs
you today". Worker app: "To do before you start" on Home, until done.

**Limits:** 30 tasks a list, 10 lists. Notes of 300 characters with no personal numbers.

**Emails:** overdue tasks join the morning email. A named manager gets one email when a list gives them tasks. The new employee gets one
inbox item.

**Lira:** a read, "what is left for people joining and leaving". A card to tick or skip ordinary tasks one person at a time. Never the tasks
the app checks itself.

**Tests:** every way of adding and ending a person starts exactly one list; an import starts none; self-ticking tasks follow the facts both
ways; final pay is released with tasks open; each role; no figure leaks. **Reviews:** security, light. **Risks:** a list nobody finishes
becomes noise, so it closes itself 60 days after the start or last day and says what was left. **Needs:** 2.1 for its document tasks. The
signature and equipment tasks are added with 2.2a and 2.4.

### What 2.3 built

Built 24 Dec 2026 on `slice/w2-3-checklists`, migration `20270112170000_checklists.sql`. Off until a company turns Checklists on
(`checklists_enabled`: Settings > App and features > Personal files). Turning it on the first time adds two lists to edit.

**A tick the app makes is worked out, never stored.** `private.checklist_view` reads the record each time: a signed contract (Letters), a paper of one
type on file and in date (Documents), approved bank details, a pay rate in force, the worker app joined, the first clock-in, equipment returned, final pay released. Nobody
can type one, the secret key and the database owner included, and it goes back by itself. The final-pay tick needs a released run that covers the last
day, not reversed, and no final-pay run for them still open. "Equipment returned" asks the register (2.4): done while nothing is
with them, open again when something is, and "Nothing to return" for somebody who never had anything. A thing marked lost or written off is with nobody there, so here too, and the task says that is why. A tick by hand is a line in `worker_checklist_events`: who, when and an optional note.
Taking it back is another line.

**Who sees what** (this differs from "Access" above, which said pay and bank tasks show done or not done to others). A task whose answer a reader
may not know is left out for them everywhere: the list, the counts, "late", the emails, Change history, Lira, and the refusals ("not found").

| Task | Seen by |
|---|---|
| Contract signed | Owner, super admin, HR |
| Final pay released | Those who read payroll, while their role shows Payroll |
| A restricted paper; bank details approved; pay rate set | Not line managers. Admins and ops managers already see these on the person's page |
| Everything else | Whoever sees the list |

Somebody who sees every list always sees its heading, with no task under it when HR follows them all. HR's note on a restricted paper's task stays with those who may open the paper. A line under every list says what the reader's role never sees, the same on every list. An admin reads: "HR follows contracts and final pay apart, so lists never show them to
you, done or not." For them an empty list reads "Nothing left that you can see". Nothing on a list, in an email or in the history says why somebody left or that a probation was decided.

**Who does it now** is worked out at each reading too. A task given to a manager who has left, changed role, can't see People or is the person
themselves is HR's at once, and an owner's when there is no HR. It says whose it was. A new line manager has the line manager's tasks at once. The person's own
tasks become HR's to chase once they are late.

**Starting and following.** One trigger on the employee's record sees every route: adding, importing, joining forms, one ending, several, a failed probation.

- Added with a start date ahead or in the last 30 days: a joiner list. Left: the joiner list closes and a leaver list starts.
- An ending undone: the leaver list is cancelled and kept, and the joiner list goes on with its ticks.
- Back later with a new start date: a new list. Contracts and clock-ins from before don't count.
- A start date or last day moved: the dates move. No task is due before the day its list started, or before the day a date moved back made it due, so nothing is
  late on the day it is first asked for. What was late already stays late, also when the date is moved ahead and back again. A department moved: only the line manager changes. A changed list touches new lists only.
- The nearest department's list is used, then the staff category's, then everyone's.

**It holds nothing up.** The trigger never raises and waits at most a second for a lock: an addition or an ending goes through whatever happens to the list. A fault is written down, the 05:40 job
tries again, and the admin portal's System health counts it. No payroll, clock-in, leave or ending function reads a checklist; a test scans the database for one.
The final-pay run shows "2 leaver tasks open" as a note.

**Many at once.** Past 200 lists, or 3 seconds, in one import or bulk ending, the rest start the next morning.

**The 05:40 job** (`/api/cron/checklists`, before the morning email) goes company by company, at most 100 people's lists a call. It repairs, catches up with what happened while Checklists was off, closes lists 60 days after their date, and
sends each named manager one email for all their new tasks. The email holds counts only.

**The person** sees "3 things to do as you join" on Home and `/m/checklist`: each task with the button that does it. What they sent reads "Sent. Somebody is checking it".
A linked manager has the same under Me while there is something to do.

**Copies and deletion.** The company's and the person's copies hold the lists, with Checklists on or off. A super admin's company copy leaves out their own. They go with a closed company.

**Lira:** `checklists.left` (what is left, by person) and the card `checklists.mark` (tick or skip one ordinary task). The database refuses the rest (MLJL0).

**Speed**, 1,500 people joining at once with 11 tasks each, in milliseconds, before and after fresh statistics, on a busy machine:

| The page | Home | Lira | A line manager's page | The morning job, nothing to do |
|---|---|---|---|---|
| Joining: 285 and 215 | 174 and 166 | 260 and 233 | 91 and 53 | 23 and 14 |
| Leaving, half with equipment out: 150 and 151 | 18 and 18 | 126 and 113 | 72 and 39 | 19 and 16 |

Adding the 1,500 took 4.7 seconds, the first 200 lists included. Ending 200 at once took 0.8.

**Defaults I chose** (Claude, under the owner's delegation):
1. A check whose part of the app is off when a list starts becomes an ordinary task, ticked by hand. It keeps what it was about for good: in a company without Letters, "Contract signed" still shows to the owner, super admins and HR only. If the part goes off later, the task says it can't be checked and isn't counted.
2. A task that can't apply is left out: first clock-in for somebody who doesn't clock in, pay tasks with Payroll off, an archived document type.
3. An import follows the same date rule, so a real new starter in a file gets a list.
4. Admins may skip a task they can see. Ops managers, line managers and named managers tick theirs and skip none.
5. Final pay is due on the last day, as L2.14 works it out. Nobody types that date.
6. Tasks for the person are on joiner lists only. HR can tick one for somebody without the app, and it says HR did.
7. A list stopped by hand stays stopped; a new one can be started.
8. Lists go on in a read-only company.
9. Several of the document types can be on one list; every other check once.

**Refusals:** MLJL0 to MLJL8.

**How to check it:** turn Checklists on, add somebody starting today, and open their page: Overview, Joining and leaving. Tick a task, take it back, approve their bank details and see that tick appear.
End their employment and see the leaving list. Open the same page as an admin: no contract and no final pay.

**Not covered:** reminders to the person after the first notice; a photo or file on a task; a list for somebody moving department.

---

## 2.4 Equipment register

**What you get:** a list of laptops, phones, radios, keys, uniforms and vehicles, with who holds each one now and who held it before.
Example: Musa leaves on Friday; his page says he holds radio R-014 and the store key.

**How it works**

- Each item has your own tag or serial number, a kind and a condition. Things handed out in numbers, such as uniforms, are recorded as a
  count.
- Hand over, take back, move to another person or a site, lost, damaged, retired. Each is a new line in the history. An item has one holder
  at a time.
- The person presses "I received this" in the worker app, or "This is wrong". Until then it says "Not confirmed". Paper is fine too: attach
  the signed form.
- **The register never touches pay.** Marking a radio lost takes nothing from anyone. If the person signed an agreement about company
  property, HR records it on the existing "Set-off agreements" screen, and only final pay can take it (LW.1). The register shows a link to
  that screen, and nothing more. Deductions for loss or damage entered by hand stay refused, as today.
- Unreturned items show on the leaver list and the final-pay screen as a note. They never hold final pay back.
- **It holds no cost.** The materials store counts stock and its cost by site. This register says who has a thing. An optional purchase
  value is for your own reference: it reaches no cost, margin or invoice. Items the store has already sent to a site can be added to the
  register without changing the store.

**Tables:** `equipment_kinds`, `equipment_items` (tag unique in the company), insert-only `equipment_movements` (given, returned, moved,
lost, found, damaged, retired; to a person or a site; condition; who recorded it), `equipment_confirmations` (the person's own answer). "Who
holds it" is worked out from the latest movement, under a lock, so two people can't hold one radio.

**Access:** owner, super admin, HR, admin and ops manager manage it. A line manager reads their team's and records hand-overs for them.
Store keepers have no extra access through that role. The person sees and confirms their own. Nobody records a return or a loss for
themselves. The purchase value shows to owner, super admin, Finance and ops manager; Finance otherwise reads only.

**Screens:** People > Equipment (`/app/people/equipment`: all, by person, by site, not returned), a section on the person's page, a CSV
import for the first load. Worker app: Me > Equipment.

**Limits:** 5,000 items a company, 500 an import, 50 items a person. Photos are left out of the first version.

**Emails:** the person gets an inbox item, and an email if they have an address, when something is handed to them. Items due back from
leavers join the morning email.

**Lira:** a read, "who holds what" and "what leavers haven't returned" (names, tags, dates; no value). No card at first: handing something
over is done with the thing in your hand.

**Tests:** one holder at a time with two hand-overs at once; a loss makes no payroll line, adjustment or final-pay item; final pay released
with items out; own record; a site that closes; counts; import; the materials store's stock and value unchanged to the kobo. **Reviews:**
security; a short money check that nothing reaches pay or costs. **Risks:** companies may expect "lost" to deduct; the screen says plainly
that it doesn't. **Needs:** nothing. Adds the "returned" tick to 2.3.

### What 2.4 built

Migration `20270112150000_equipment.sql`. Everything below is off until a company turns Equipment on, in Settings > App and features > Personal
files.

**One holder at a time, for any writer.** A trigger decides, not the function that calls it. It locks the item, reads its last line, refuses a step
that doesn't follow, numbers the new line and writes where the item is after it. Item and number together are unique as well. A screen sends the last line it
saw, so an old page is refused. Each press has a number, so pressing twice records once.

**Every line is about one person or one place.** Giving a radio straight from Musa to Chidi writes two lines in one step: back from Musa, given to
Chidi. So nobody's page or data copy shows somebody else's record.

**A mistake is undone by a new line** with a reason. It puts back what was true before, and a hand-over between two people goes back as a whole. No limit
stops it, and the right hand-over can then be recorded with its real date. Both lines stay with the wrong person too. Managers read the reason; the person sees
only that it was undone, because the reason may name somebody else. That holds for a manager on their own record too, on every screen; a direct read of the
table by a role that reads the register keeps the reason.

**Confirming**

| Case | What counts |
|---|---|
| Nobody has answered | "Not confirmed", on every list |
| "I received this" | Confirmed, while the item keeps the name and tag they confirmed. A new name, tag or kind asks them again |
| "This is wrong" | Open until they say they received it, or it is undone or taken back. A reason from a list, and a note without phone or ID numbers |
| "Signed on paper" | Recorded by a manager who didn't give it. It never closes a "wrong", and the person can still say "wrong" after it |

Whoever recorded a hand-over never confirms it, also when they are linked to that record later.

**Who**

| | |
|---|---|
| Owner, super admin, HR, admin, ops manager | Everything, except about their own record |
| Line manager | Their own team: give, take back, lost, damaged. Undoes only what they recorded themselves |
| Finance | Reads all of it, with what an item cost |
| The person | Their own, in the app, while they work here |
| Lira | One read, `equipment.who_has`: names, tags and dates |

Nobody gives to themselves, takes back their own, finds or writes off what they lost, or renames what they hold. An owner included, and also after a clock-in
link has ended.

**Pay is never touched.** No function or view outside this slice reads the tables, but for two counts in the morning email. A test searches the
database for it. "Lost" says "This takes nothing from their pay." where it is pressed. Owners and HR are pointed to Set-off agreements (LW.1).

**When somebody leaves**, what they hold stays with them in the register until a manager records it as returned, lost or written off. A note shows where
their employment is ended (one person, several people, probation) and beside the final-pay form. It stops nothing. Home and the morning email count what is still
with people who left, and what somebody says is wrong.

**The materials store is untouched.** The register has no stock and no link to it.

**Screens.** People > Equipment, an item's page, Add, Import, Settings > Equipment kinds, Equipment on a person's Overview and on My team, Me > My
equipment in the worker app, and My equipment for a linked manager.

**Defaults I chose** (Claude, under the owner's delegation):
1. Things in numbers (uniforms, ID lanyards) count what each person holds, never how many the company has. They go to people, not to sites.
2. The signed form is a paper from the person's Documents (2.1), not a second file store. With Documents off it is recorded without a file.
3. Seven kinds to start with: laptop, phone, radio, key, vehicle, uniform, ID lanyard. Sizes are a field of your own (2.5).
4. A tag may be a long number, because a phone's serial has 15 digits. So a bank account number typed as a tag isn't refused.
5. An import sends each person one notice in the app and no email. It confirms for nobody, and says before saving how many people will be asked.
6. A person holds up to 50 things. The screen says so from 45, and before it is refused.
7. What an item cost is set by an owner, a super admin or an ops manager. HR doesn't see it, as the plan says; costs in a file HR imports are left out, and the
   check says how many.
8. "Not returned" lists everyone whose employment is ended in the app, also when the last day is still ahead.

**Refusals:** MLEQ0 to MLEQ9.

**Speed**, 1,500 people and 5,000 items, in milliseconds: the slowest of three runs on a private copy of the
database.

| | Old statistics | Fresh statistics |
|---|---|---|
| The lists | 161 | 154 |
| Counts on the page, and for Home | 132 | 107 |
| One person's page | 34 | 37 |
| One item, a shirt that 1,450 people hold | 55 | 40 |
| What 200 leavers hold | 54 | 52 |

**Known limits:** a manager with a second, separate worker login that was never linked can't be told apart from another person, as elsewhere in the app.
Finance has no menu entry for the page. The checklists' "equipment returned" tick comes with 2.3.

**How to check it:** turn Equipment on, add a radio, and give it to someone from their page. Confirm it from their phone. Give it to somebody else from the
item's page, then More > "That was a mistake". End someone's employment while they hold something.

---

## 2.5 Your own fields and the org chart

**Your own fields.** Add details the app doesn't have: uniform size, grant code, languages, union branch. They show on the person's page, in
filters, in the export and in the import.

- Kinds: short text, number, date, yes or no, choose from a list. Each is either open to managers or HR only.
- They are **information only**. No pay, tax, leave, rota or access rule reads them, and Lira's rules don't either. A test runs payroll with
  and without them and compares to the kobo.
- A field can't hold a NIN, BVN, bank account or pension number: those have their own encrypted place. The database refuses the number, and
  a field with such a name. Set-up asks you not to collect health, religion or similar details unless you need them; those start as HR only.
- Changes keep their history. A field is archived, not deleted. Its kind is fixed once used.
- Employees read their own open fields in the worker app. They don't edit them.

**The org chart.** Drawn from line managers, at People > Org chart (`/app/people/org-chart`). Name, job title, department and photo initials
only. Search a name, open and close branches, print or save as PDF. On a phone it is an indented list. People with no line manager sit in
their own group, so gaps are easy to fix. Managers who aren't on the employee list still appear at the top. A line manager sees their own
team and the people above them by name.

**Tables:** `person_fields` (name, kind, choices, who sees it, order, archived), insert-only `person_field_values` (person, field, value,
who, when; the newest counts). One read for the chart, `org_chart`, which returns names and titles only. HR-only values are kept out of the
change log.

**Access:** owner, super admin, admin and HR set fields up and fill them in. HR-only fields: owner, super admin and HR. Ops managers read
open fields; line managers read them for their team. Never one's own record.

**Limits:** 30 fields, 50 choices each, 200 characters of text, 5 fields as filters. The chart loads 500 people at a time.

**Emails:** none. **Lira:** a read of open fields on a named person, and "who reports to whom". HR-only fields never reach Lira. No card.

**Tests:** payroll identical to the kobo; personal numbers refused in every kind; roles; import and export round trip; a chart of 2,000
people; another company. **Reviews:** security, light. **Risks:** a free text field becomes a place for sensitive notes; the limits and the
HR-only choice reduce that, they don't remove it. **Needs:** nothing.


### What 2.5 built (`slice/w2-5-own-fields`)

Migration `20270112110000_own_fields.sql`. No existing company sees a change until it adds a field, except the Org chart button on People.

**Database.** `person_fields` and insert-only `person_field_values` (the newest `seq` of a person and field counts, null is cleared), written only
through `save_person_field`, `set_person_field_order` and `save_person_field_values`. Every answer, typed or in a file, goes through one parser in the
database; its dry run is how a file is checked. Reads: `person_field_current` (as the caller may read), `person_open_fields` (Lira: open fields only,
whoever asks), `my_person_fields` (the person's own open ones), `org_chart` (500 a page). Two functions are patched in place with the lines marked "2.5":
`commit_import_batch` (answers come in with the new people, or nobody does) and `log_audit` (the slice's own event names). Refusals MLOF0 to MLOFA.

**Screens.** Settings > Your own fields; "More details" on a person's Overview, with the latest changes; People filters and export columns; the people
import and its template; Fill in from a file (`/app/people/own-fields`); People > Org chart; "More details" on the worker app's Me page. Help pages
"Your own fields" and "Org chart".

**How the strict points are kept**

| Point | How |
|---|---|
| Information only | A test reads every function, view and policy in the database and fails when anything outside the slice names the tables; another does the same for the code. A pay run through the real engine is the same to the kobo with every field filled in |
| No NIN, BVN, bank or pension number | Table checks on answers, choices and names, so the secret key is refused too: 10 or more digits in any script, with spaces or signs between them (a date with a time is fine). It stops a mistake, not somebody set on it: digits with letters between them, or split over two fields, get through. A number field takes 9 digits at most. A name with NIN, BVN, bank, pension, PIN or a look-alike is refused |
| HR only | Neither its name nor an answer reaches an admin, an operations or line manager, Finance or the person in the app. The change log has no answer at all; for an HR-only field it says only that one was set up or filled in, never which or for whom. It can't filter the People list; an address that names one does nothing for anyone. The person gets it in a copy of their own data, and set-up and the copy's maker are told so |
| Nobody fills in their own | Owners included, in a file too. HR staff don't see what is HR only about themselves; an owner may |
| Org chart | Names, job titles and departments. Tested with 2,000 people |

**Where it differs from the plan above**

1. **An HR-only field with answers can never be opened to managers.** Make a new field instead. (The plan left this open.)
2. **The people import only adds new people**, so filling in people already there has its own small page. It changes own fields only, matches by exact
   staff ID, names the columns it ignores, shows what changes for whom first, and an empty cell changes nothing.
3. **An answer that can't be kept doesn't hold a new person back.** They come in without it, and the row says so. What was typed isn't stored.
4. **An import confirmed through Lira leaves own fields out**, and the card says so before Confirm.
5. **The chart is drawn from about 1024px**: boxes joined by lines, top down, with the first two or three levels open (at most about 60 boxes to start with).
   More than 5 people under one manager sit in rows of 5 in a frame, so a team of 40 is as wide as the page. "Chart / List" is kept in the address
   (`?view=list`). A phone has the list. Both are the same nested lists and buttons for a keyboard and a screen reader, closed teams aren't drawn, and printing
   gives what is on screen: the chart on its side, made as wide as the page.
6. **An HR-only field can't be a filter** (review N2): the answer would be in the page's address. Set-up and the table refuse it, and turning a field HR only
   takes its filter off.

**Known limits (security review, 24 Dec 2026, accepted):** (closed by 2.6b: an admin could tell from the change log that the company has an HR-only field and when one was
filled in; those rows are now for owners, super admins and admins who hold HR.) An HR person can work out that an HR-only field has an answer about them when its kind can't
be changed and nobody else has one. The number and name checks are for mistakes. A field that was open and is made HR only
keeps its name in the change log's older lines, which admins read; set-up says so at the switch.

**Claude defaults:** a name the staff file already uses (Email, Site, Status) is refused; a choice somebody has can't be removed; up to 200 fields counting
archived ones; one change-log row a save, with counts and open fields' names; a line manager's chart has the people who report to them directly, not those
further down, as everywhere in the app; Finance sees neither fields nor chart, as it has no People page; a manager off the employee list shows only if
somebody reports to them; a linked manager sees their own open fields in the worker app only, not under Me.

**How to check it:** as an owner, add "Uniform size" (choose from a list, filter) and "Welfare note" (HR only) in Settings > Your own fields. Fill them in on
someone's page. Try 11 digits: refused. Sign in as an admin: the welfare note is nowhere. Export the People list, change a size, and put the file in
People > Import > "fill in your own fields from a file". Open People > Org chart, find someone, print.

---

## 2.6a Two-step sign-in for managers

**What you get:** after the password (or Google), the app asks for a 6-digit code from an authenticator app such as Google Authenticator. A
stolen password alone no longer opens your payroll.

**Is it free?** Yes. Supabase's own guide says codes from an authenticator app are free and on for every project, whatever the plan. Codes
by SMS are a paid add-on and break the "no SMS" rule, so they are not proposed. One limit: Supabase's own check on wrong codes needs its
Team plan. The admin portal already counts wrong codes itself (5 in 15 minutes locks for 15 minutes), and this slice uses the same counter.
Codes sent straight to Supabase, past our pages, then rely on Supabase's own limits. That is the same small risk accepted for the admin
portal. **No paid plan is proposed.**

**How it works**

- Any manager can switch it on in Settings > Your account: scan a code, type 6 digits, done. The app asks them to add a second device as a
  spare.
- An owner can require it for some or all managers (decision 7). People get 14 days, with a reminder at each sign-in, then can't pass
  sign-in until it is set up. The owner must have it on first.
- It asks at every new sign-in, not on each visit.
- Workers and supervisors on staff ID and PIN are never asked.
- **The check is in the database, not only on the page.** A login that has two-step on, with a sign-in that hasn't passed the code, reads
  and changes nothing. A login required to have it and past the 14 days is treated the same way.
- **Lost phone:** use the spare device; or an owner resets it for another manager (a super admin can for anyone but an owner), which signs
  that person out everywhere and emails them and the owners. Someone who is the only owner needs decision 8.
- Turning it off needs a current code. If the company requires it, it can't be turned off.

**What must change:** `private.session_trusted()`, which every access rule reads, gains the check, keeping every line from 9.0, AP.3 and
GS.1. Five places ask for the password again and start a fresh sign-in: the sole owner's bank change, bank verification, linking one's own
record, closing the company, and turning Google sign-in back on. Each must ask for the code too, and still count as "password typed in the
last 5 minutes". Password-reset links and invites need the code step as well. The wrong-code counter ignores ordinary managers today (AP.1),
so it is widened. A login that is also a Metalira admin shares one authenticator, so an admin-portal reset must say it affects both.

**Tables:** `two_step_rules` (dated: who must have it, from when, set by an owner), `private.two_step_resets` (insert-only). The codes
themselves stay with Supabase; the app never sees or stores them.

**Screens:** Settings > Your account; Settings > Team shows who has it on; a code page after sign-in; a set-up page for those past the date.

**Limits:** 5 wrong codes in 15 minutes; 3 resets a person a day. **Emails:** on, off, reset and locked, to that person; reset and locked to
the owners too. **Lira:** nothing.

**Tests:** with a real authenticator on a local stack: password, Google and emailed-link sign-in; every table refused before the code; the
five password steps; a revoked session; the 14-day date; reset; lock; the admin portal unchanged; speed of the check on a large list.
**Reviews:** security, before and after, and a test sign-in for every kind of login on a preview. **Risks:** the highest in this wave: a
mistake locks everyone out. So it ships with nobody required, the owner's own login is tried first, and a tested migration that takes the
check out is kept ready. **Needs:** nothing. **Merge alone, on a quiet day.**

### What 2.6a built

Built 24 Dec 2026 on `slice/w2-6a-two-step`, migration `20270112210000_two_step_sign_in.sql`. The owner waived the
try-out (24 Dec 2026: "Yes, release two-step sign-in without my try-out"); merged 24 Dec 2026 (PR #329).

**For a manager.** Settings > Your account > Two-step sign-in. We email them an 8-digit code first (it shows the address is theirs), then they add Metalira
Ops to a code app on their phone (Google Authenticator, Microsoft Authenticator, Apple Passwords and 2FAS are free) and type its 6 digits. On the
phone itself a link opens the code app. Their other sign-ins end. From then on every new sign-in, by password, Google or emailed link, goes to
`/two-step` for a code. Up to 3 phone apps, so a spare. Off needs a code.

**For an owner.** Settings > Team shows who has it on, who must (nobody; everyone who sees pay and bank details; every manager) and **Lost their
phone**. People asked to set it up see a banner with their date for 14 days; after it, `/two-step` is a set-up page and nothing else opens.

**Nobody is required on release, and nothing changes for a login that hasn't switched it on.** Being on is a row the person makes
(`private.two_step_logins`), not the mere presence of a phone app: live has one login with a phone app, a Metalira admin's.

**The check.**

| Function | What it says |
|---|---|
| `private.session_signed_in()` | What `session_trusted()` said before: a live session (9.0), no banned company (AP.3), Google's rules (GS.1), a trusted password or an emailed link. Copied from the definition in force |
| `private.two_step_passed()` | This session owes no code. PIN logins never do. With it on: only a session that passed a code. Past the date and not on: nobody, whatever phone app they bring |
| `private.session_trusted()` | Both. Every access rule still reads this one |
| `private.fresh_password_sign_in()` | "Typed the password in the last 5 minutes" now needs the code too, so all five steps do |

The one deliberate difference for an existing session: an emailed link followed by a code still counts as an emailed link (it is how a password is
reset with two-step on).

**The five steps that ask for the password again** (the sole owner's bank change and verification, linking one's own record, closing or reopening the
company, turning Google back on) go through one helper, `signInAgain`. With two-step on, the password and the code are checked on a client apart
from the browser's; the browser moves to the new sign-in only when both are right, so a wrong code never signs anybody out. Without it: the
code that was there before.

**Signing a letter** (2.2a) also asks a manager for the password again. With two-step on it asks for the code as well, beside the password
(`samePersonAgain`). The sign-in opened to check is closed whatever the answer, and the browser's own is never replaced. A PIN is never asked for a code.

**When someone is stuck.** A spare; an owner (a super admin for anyone but an owner); else Metalira support: the person confirms by email, 3 days pass, a
second link stops it. The SQL route and the way to take the whole check out, and put it back, are in docs/OPERATIONS.md "Two-step sign-in".

**Holes closed on the way**

1. Anyone could make a company, invite a victim and "reset" their two-step. Somebody who manages another company too is reset only by support.
2. A company's owner could remove a Metalira admin's phone app. Refused.
3. Supabase's own API could remove the last phone app, or add one, with a session that typed its code hours ago. A trigger on
   `auth.mfa_factors` refuses the last one while two-step is on (the secret key too); any other change is in the history, emailed to the person,
   and closes the solo paths for 14 days. If that record fails, Supabase's step still goes through.
4. The admin portal removed a manager's phone apps when it invited or removed them. It keeps them while two-step is on.
5. Somebody with only the password could switch it on with their own phone and lock the owner out for good. The email code stops that, and a code can't
   stop support's reset while two-step is younger than 14 days.
6. Somebody with only the password could add a phone app without switching two-step on, and Supabase then refused the person their own phone and a new
   password. Once the person types the emailed code, that phone app goes ("This isn't my phone"); an owner's reset, support and the SQL line accept it too.
   This is possible in live today, before 2.6a: docs/OPERATIONS.md has the SQL.

**Limits:** 5 wrong codes in 15 minutes lock the code step for 15 minutes, each try counted before the code is looked at; 5 email codes an hour, 5 tries each;
3 resets a person a day. **Emails:** the code before switching on; on, off, phone app added or removed, reset, locked, support's two links, the rule
asking fewer people. None carries a phone code or a link that skips the step. **Lira:** nothing (MLTW0).

**Claude defaults under the owner's delegation (24 Dec 2026):**

1. The 14 days run from the rule, from joining, or from beginning to see pay (a new role, or HR or Finance added to a custom role), whichever is
   latest. Somebody who stops seeing pay and starts again under the same rule keeps the days they had left, at least one. Widening a rule starts them only for people it newly asks.
2. The email code before switching on, and the owners emailed when somebody past their date sets it up.
3. Asking fewer people needs a code typed now, and every owner is emailed.
4. When every owner who could reset someone is stuck too (no code passed in 14 days), support may, with the same 3 days.
5. Adding or removing a phone app closes the solo bank paths for 14 days. Not the first spare, when it is added within the hour by the session that
   switched two-step on.
6. A code step that is locked ends that try only; sign-ins already open go on.

**Speed**, from `tests/rls/two-step-speed.test.ts` on a busy build machine, the middle of 3 to 5 runs. "Without" is the same transaction after the take-out file:

| | Without | With |
|---|---|---|
| 1,000 times the check, a login with nothing on | 459 ms | 364 ms |
| 1,000 times the check, a company's rule asks the login | 469 ms | 1,065 ms |
| A list of 500 workers | 4 ms | 3 ms |
| 500 shifts saved | 1,643 ms | 1,327 ms |
| 500 timesheet days approved | 2,105 ms | 1,794 ms |

It is quicker than before for nearly everybody because the check is now plpgsql, which keeps its plans. In a company with a rule each check costs
about 0.6 ms more; a page asks a handful of times. The rota and approval rows are for a login with nothing on. With a rule, 500 rows asked about one by one would add about 0.3 seconds.

**Accepted:** a first spare added within the hour, by the very session that switched two-step on, doesn't close the solo bank paths, and a copy of
that session looks the same to us. Whoever holds one still needs the password for the bank step, which waits 7 days with a cancel link, and the
person is emailed about the spare; codes tried straight against Supabase are held by its own limits; a code works more than once inside its window; a password thief can keep the
code step locked, and the email says to change the password (docs/OPERATIONS.md).

**How to check it.** As a manager, turn it on, sign out and in. As an owner with it on, choose "Every manager" on Settings > Team and see the banner as
somebody else. In live: one spare login on a real phone first, then the owner (docs/OPERATIONS.md "Two-step sign-in").

## 2.6b Change history

**What you get:** Settings > Change history: who changed what, when, and why, in plain words. Example: "Amina changed Musa's department from
Night to Day, 3 Jan, 10:14". Filter by person, manager, kind of change and dates. A "History" link on an employee's page opens it for that
person.

- **It reads the existing log.** Nothing new is recorded, nothing can be edited, and the past is already there.
- **Same readers as the database allows today:** owner (everything), super admin (all but reports about themselves), admin (not payroll). HR
  and others don't get it (Claude default).
- A custom role that hides a part of the app doesn't see changes from it here. The database still lets any holder of the Admin pack read
  those rows (CR.4 left this for later), so this slice closes that too.
- Values are shown only from a list of known fields. A change the list doesn't know shows as "changed", never as raw data. NIN, BVN, bank
  and pension numbers are never written to the log.
- "Lira" and "Metalira support" are named as such. Someone who has left keeps their name.
- Download the filtered list as CSV, up to 5,000 lines, 5 times an hour; the download is itself logged.

**Tables:** none. Two indexes and one paged read. **Limits:** 90 days by default, 12 months at a time, 50 lines a page. **Emails:** none.
**Lira:** no read at first (Claude default). **Tests:** each role, each hidden part, unknown changes, reports about oneself, a log of a
million lines. **Reviews:** security. **Risks:** showing a figure to an admin that their screens hide; the known-fields list and role tests
guard it. **Needs:** nothing.

### What 2.6b built

Built 23 Dec 2026 on `slice/w2-6b-change-history`, migration `20270112120000_change_history.sql`.

**The page.** Settings > Change history (`/app/settings/history`), under "Your account and data". Lines are grouped by day, newest first: who, what
they did, who or what it is about, the details, and the reason they typed. "With Lira", "in the worker app" and "from a file" say how a change came
in; "Metalira support" and "The app" are named as such. It filters by person (name or staff ID), who made the change (people who left included), kind and dates.
**History** on a person's page (More) opens it for them. **Download CSV** gives the filtered list.

**What is shown.** `src/lib/change-history/words.ts` has a line for each table and event the log holds. A value is shown only when its field is
listed there. Anything else reads "changed". A table with no words at all shows who, when, the reason and "Details: changed".

**Who reads what, in the database.** A small private list, `private.audit_rules`, says for each table (and for the events that differ) which parts of the app it
belongs to and whether admins may read it. `audit_log_select` uses it for admins and for custom roles with the Admin pack. Owners and super
admins read what they read before.

| Closed for admins | The screen rule it follows |
|---|---|
| Any part a custom role hides, agreed prices and billing included | The role's areas (CR.4). This was the known gap |
| A part the company switched off | 12.0 and AP.3: nobody but the owner's side sees it. Owners and super admins keep its history |
| The Metalira plan: plan, discount, invoices, payments, Lira packs | Settings > Your Metalira plan opens for owner, super admin and Finance |
| Copies of the company's or a person's data, and requests for them | Settings > Data and export opens for owner, super admin and HR |
| Imports, joining forms, links that ask for details | Their tables are read by owner and HR only |
| Why someone left | `offboarding_reasons` is owner, super admin and HR only (L2.14) |
| Whether a worker uses Lira | Owner, super admin and HR only (9.6) |
| Other people's email, brief and phone alert choices | Each person's own |
| Suggested payment matches and saved statement layouts | Their tables are read by owner and Finance only |

**What a manager could write by hand.** `public.log_audit` takes an event from any manager's session. Two things are always sure in such a row, because
the database sets them: who wrote it, and when. So:

- The 319 events that only database functions write are listed in `private.audit_database_events`, and `log_audit` now refuses them. Nobody can
  type "approved a payroll run".
- The app writes 48 events through `log_audit` itself (`WRITTEN_BY_APP` in `words.ts`). 26 are something the login did itself, such as opening or downloading a
  file: shown with who it was about and its counts and dates, never free text (looking at a personal
  number keeps its reason). The other 22 (ending someone's employment, publishing payslips, choosing a plan and so on)
  are shown as the sentence alone: no name, value or reason, and never on a person's own history. The changed rows tell those.
- A person's copy of their data (9.2) agrees: the app's events keep who, when and what (and which
  personal number was looked at), never a typed reason or details, and unknown ones are left out.
- Any other event reads "wrote a line the app has no words for", with nothing from it.

**Staff documents and own fields.** A paper added, corrected, turned down, asked for or opened is a line with its type and expiry, on the page and on the
person's own history. 2.1's own rule on the log stays in force beside this one, so an admin reads ordinary types only and nobody but an owner reads about their own
papers; while Documents is off, admins read none of it. For an own field the line gives the fields' names and how many people, never an answer. An
HR-only field shows to owners, super admins and an admin who holds HR as well, and even then without its name.

**For a later slice that audits a new table** (tests fail until all of it is there):

```sql
insert into private.audit_rules (scope, name, areas, admin_reads, kind, background)
values ('part', 'my_table', '{people}', true, 'people', false);
```

and in `src/lib/change-history/words.ts`: the table in `PARTS`, each new event in `EVENTS`. An event follows its table's rule; it needs its own
row (`scope` 'action') only when it differs. `with_hr` true instead of `admin_reads` lets an admin read it only if their custom
role holds HR as well. `staff_part` ('letters', 'checklists' or 'equipment') closes it to admins while that part is off. A new event a database function writes also goes into `private.audit_database_events`; one the app writes through `mutate()` goes into
`WRITTEN_BY_APP` and `private.audit_app_events`. Until the rule exists, admins don't see the rows and owners see them as "changed".

**Speed** on a log of 1,000,000 lines, one company, in milliseconds (slowest of three; the figures in brackets are before Postgres had
gathered fresh statistics on it):

| | Owner | Admin | A role hiding Clients, Invoices and People |
|---|---|---|---|
| First page | 7 (1,039) | 35 (1,494) | 30 (1,436) |
| Page 50 | 7 (1,124) | 34 (1,688) | 30 (1,408) |
| 1,000 lines of a download | 9 (945) | 40 (1,494) | 34 (1,381) |
| One person | 14 (577) | 43 (557) | 39 (527) |
| One manager | 5 (6) | 33 (34) | 29 (30) |
| A kind with few lines | 413 (658) | 444 (774) | 449 (672) |

**What the three indexes cost when much is written**, on the same million lines (the middle of 8 runs, without them and with them): approving 500
timesheet days (1,501 log lines) 1,968 and 1,873 ms; submitting a payroll of 1,500 people 89 and 89 ms; adding 1,000 people with pay and a site (3,000 log lines)
5,509 and 5,492 ms. Writing 10,000 log lines and nothing else goes from 343 to 401 ms, 0.006 ms a line. All three stay.

**Claude defaults under the owner's delegation (23 Dec 2026):**

1. Admins fail closed: no rule, no row. Owners and super admins never lose one.
2. Phone numbers, emails, addresses, tax numbers, notes, messages and descriptions are never shown, to owners either: the line says "changed".
3. Counters, copies, rows an event already tells and the lists the app adds while making a company or switching Documents on are left out until **Also show the app's own records** is ticked.
4. A change to one field of a person's record reads as a sentence; anything longer lists its fields.
5. Someone whose login was never the company's is never named.
6. No Lira read (MLHI0). No email. Nothing new in the log but the download itself, which only the download can write.

**Differs from the plan:** it said "Tables: none" and two indexes. The rules are three small private lists with no grants, and a third small index
finds people who left.

**How to check it.** As an owner, change someone's department, then open Settings > Change history: the line reads "changed Musa's department from
Night to Day". Open it as an admin: pay is missing. Give an admin role that hides Clients to someone: clients, contracts and rates are missing.
Download the list, then filter by "Files opened and downloaded".

**Not done:** search by what a value was, and a Lira read. HR doesn't get the page (as the plan says).

---

## Sign-off

Signed off 24 Dec 2026: the whole-wave review found no High or Medium, and four Lows, fixed on `slice/w2-signoff-lows` (migration
`20270112220000_wave_2_signoff_lows.sql`):
- A person's copy of their data gives a document's type by name, not its id.
- When a role hides Payroll but shows People, an export says that payslips and pay runs are left out, and that pay rates and letters that state pay are in.
- A letter taken back because it was about somebody else shows whoever got it only that one was sent by mistake and taken back, when and by whom: not its
  name, date to answer by or the reason, in the app or in the row behind it. Its notice and emails never named it.
- "The PIN was typed again" (`private.letter_checks`) goes with a closed company.

**Follow-up:** logins of workers who belonged only to a deleted company stay in `auth.users` and `profiles`.

## Build order

| Step | Slices | In parallel? |
|---|---|---|
| 1 | 2.1, 2.5, 2.6b | Yes. 2.1 merges first because it adds the switches |
| 2 | 2.6a | Alone, on a quiet day. It changes the check every screen depends on |
| 3 | 2.2a, 2.4 | Yes. Both touch the person's page and the worker app's Me page: merge one, then update the other |
| 4 | 2.3 | After 2.2a and 2.4, so every self-ticking task is there from the first day. It can start earlier from 2.1 if you want it sooner |
| 5 | 2.2b | Last. It opens a public page |
| 6 | Sign-off | A security review of the whole wave together, a real download and a test deletion |

**Alongside other work:** team chat (Phase 14) also changes sign-in-dependent rules, the data copy and the worker app. Don't build 14.0 or
14.6 at the same time as 2.1 or 2.6a. 12.7 touches payroll only, so it can run beside all of this. One merge at a time, as always.

## What it adds to the monthly cost

**About $0 at first, and a few dollars at scale.** No new service, no paid identity or signature provider, no model calls beyond Lira's
normal use.

How it was worked out, from Supabase's published prices on 22 Dec 2026: Pro includes 100 GB of files and then charges $0.0213 a GB a month;
the Free plan includes 1 GB. I assumed 12 files a person at about 0.8 MB, so 10 MB a person, and kept leavers too, because nothing is
removed. Actual sizes will differ.

| People ever on file, all customers | Files | Added a month on Pro |
|---|---|---|
| 1,000 | 10 GB | $0 |
| 10,000 | 100 GB | $0, if these were the only files stored |
| 25,000 | 250 GB | about $3 |
| 50,000 | 500 GB | about $9 |

If people store four times as much (40 MB each), 10,000 people is 400 GB, about $6 a month. Opening and downloading files fits in Pro's 250
GB of monthly transfer; more is $0.09 a GB. On the Free plan, about 100 people's files would fill the 1 GB, so live customers need Pro,
which is already planned at launch. Because documents are kept with no end date, the total only goes up while a company stays.

**Not in these figures: a second copy of the files.** Supabase's daily backups cover the database, not stored files. A deleted file can't be
brought back from them. That is already true for payslips and invoices, and matters more once signed contracts are here (decision 9).

## Decisions for you

**Answered 22 Dec 2026: "Yes to all, build and merge wave 2", the recommended answer to each.** Decision 9 is a yes to a priced plan only: nothing is
bought without the owner's own yes.

| # | Question | Recommended |
|---|---|---|
| 1 | Build wave 2, and merge each slice when its checks pass? | Yes, all six in the order above, with 2.6a held until you have tried signing in with it. Example words: "Approve wave 2, build and merge, hold 2.6a until I try it" |
| 2 | Who may open ID copies, contracts and other restricted papers? | Owner, super admin and HR only. Admins and ops managers see that a paper is on file, not what it says |
| 3 | Who signs letters for the company? | The owner, super admin or HR person who sends it, named on the letter. No second person has to approve. Example: HR sends a contract and it reads "Signed for the company by" with their name |
| 4 | Should Metalira supply ready-made contract wording? | Not until your lawyer supplies it. Companies use their own wording at first. We supply the layout and the blanks |
| 5 | Can a job offer be accepted through an emailed link, before the person has a login? | Yes, and they confirm the same contract again in the app when they join |
| 6 | Can employees see the org chart? | Not at first. Managers only |
| 7 | Who must use two-step sign-in? | Nobody is forced at first. Each owner can require it, and the app suggests it for owners, super admins, HR and Finance, who see pay and bank details |
| 8 | The only owner loses their phone and has no spare. Can Metalira support help? | Yes, with a wait: support starts a reset, the owner confirms by a link to their email, and it takes effect after 3 days with a cancel link. For 14 days after, they can't change the bank account alone. Without this, they are locked out for good |
| 9 | Do you want a second copy of stored files, kept outside Supabase? | Yes, before live customers. It needs its own short plan with a price. Nothing is bought without your yes |
| 10 | Which subscription plans include this? | Workforce, Operations and Complete, at no extra charge. Not Services, which has no staff |

Everything else in this plan is a default I chose, and you can change any of it.

## For your lawyer (nothing here stops the building)

1. **Privacy notice.** The final Worker Privacy Notice needs a line saying staff documents are kept with no end date while the employer uses
   the app, and deleted 12 months after the employer leaves. The draft still has a blank for how long employment records and certificates
   are kept, and still says 3 months after a company leaves. The drafts in `docs/legal/` are not changed by this plan.
2. **What we hold.** The same text, and the privacy assessment and record of processing, need rows for: staff documents, signed letters and
   how a signature is proven, equipment held, a company's own fields.
3. **Letter wording**, if you say yes to starter letters: an offer, an employment contract, a confirmation letter and a policy page.
4. One sentence to send: "Is a signature given in our app enough for an agreement to deduct a loan, an advance or unreturned company
   property from final pay, or must it be on paper?" Until it is answered, today's route stays.

## Done when

1. HR puts an ID on the wrong person, corrects it, and neither that person nor their data copy can show it.
2. A guard signs a contract on a small phone, and the signed PDF's fingerprint equals the one sent.
3. An admin can't find a salary from a letter anywhere: screen, history, export or Lira.
4. A leaver with a missing radio and open tasks gets final pay on time, with nothing deducted without a signed agreement.
5. Payroll is the same to the kobo with every part of this wave switched on.
6. A stolen password, without the code, opens nothing for a manager who has two-step sign-in on.
7. A company with more than 2 GB of files can download all of them before it leaves, and all are gone after 12 months.

Sources: [Supabase authenticator codes](https://supabase.com/docs/guides/auth/auth-mfa/totp), [Supabase Auth hooks by
plan](https://supabase.com/docs/guides/auth/auth-hooks), [file storage prices](https://supabase.com/docs/guides/storage/pricing), [data
transfer prices](https://supabase.com/docs/guides/platform/manage-your-usage/egress), [what backups
cover](https://supabase.com/docs/guides/platform/backups), read through Supabase's documentation search on 22 Dec 2026.

## Reporting a fake offer (owner, 24 Dec 2026)

The offer's page and email say where to report a fake offer when the server-only `OFFER_REPORT_EMAIL` is set in the
hosting settings (never in the repo). Unset, the line is left out. It does not change who may send or open an offer.
