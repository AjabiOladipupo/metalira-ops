# Legal documents (slice 9.3)

**DRAFTS, not approved: for the owner's lawyer.** Drafted by Claude on 12 December 2026 under owner decision
11 (docs/PHASE_9.md): Claude drafts the Worker Privacy Notice and the customer Data Processing Agreement, the
owner's lawyer approves them before they ship, and the DPIA is drafted for the lawyer to complete and sign.
Nothing here is legal advice, and no Nigerian legal rule here is Claude's own: every legal statement is
marked "confirm with the lawyer", and gaps are bracketed placeholders such as `[LAWYER: retention period]`
or `[OWNER: contact email]`. The repository is public: put no personal contact details here, only the
company's published ones.

| Document | What it is | Version | Status | Shown in the app |
|---|---|---|---|---|
| [worker-privacy-notice.md](worker-privacy-notice.md) | The full privacy notice for workers (guards, cleaners and other staff) of customer companies, in plain English | 0.1 | Draft | `/legal/worker-privacy`, linked from the worker app notice |
| [customer-dpa.md](customer-dpa.md) | The Data Processing Agreement between each customer company (controller) and Meta Lira Technology LTD (processor) | 0.1 | Draft | `/legal/dpa`, and Settings > Company > Data protection |
| [dpia.md](dpia.md) | Data protection impact assessment for clock-in location, selfies, incident photos and Lira | 0.1 | Draft, to complete and sign | No |
| [ropa.md](ropa.md) | Record of Processing Activities, as processor and as controller | 0.1 | Draft | No |
| [worker-lira-notice.md](worker-lira-notice.md) | The notice a worker reads before first using worker Lira (slice 9.6): what is sent, to whom, what never is, the limits and how to switch it off; a record of reading, never consent | 1.0 | Draft | Worker app Me > Lira, only once the gate opens (the Worker Privacy Notice approved and the AI agreement confirmed) |

## How the app uses the two served documents

- The texts in `worker-privacy-notice.md` and `customer-dpa.md` are copied into
  `src/lib/legal/texts.generated.ts` by `node scripts/legal/sync-texts.mjs`; a unit test fails when they
  differ. Edit the Markdown here, then run the script. (The script writes the payment provider's name as a
  placeholder that `src/server/billing/` fills in, because provider names stay out of the rest of `src/`.)
- Each document's version and status are in `src/lib/legal/documents.ts`.
- A text counts as approved only when the server-only setting `LEGAL_DOCS_APPROVED` is exactly `true` AND its
  version is not a 0.x draft; the database knows only approved versions and refuses any 0.x. Until then the
  pages show a "Draft" badge, the worker app notice keeps version 2.1 (not shown again to anyone), and no DPA
  acceptance can be recorded: owners see "The DPA is being finalised; you'll be asked to accept it"
  (docs/PHASE_9.md "What 9.3 built", "The switch").

## What the lawyer must do

1. **Worker Privacy Notice:** check every statement and fill each `[LAWYER: ...]`: the controller and
   processor roles, the lawful basis per purpose, retention periods, the rights and the time to answer a
   request, the NDPC complaint route, the transfer safeguards. Approve the final text (it becomes version
   1.0).
2. **DPA:** the same, plus the breach-notice time (clause 10), sub-processor notice period (clause 8), audit
   terms (clause 13), liability (clause 15), governing law and forum (clause 16), and the 3-month deletion
   after closure (clause 12, with the accountant). Approve the final text (version 1.0).
3. **DPIA:** complete sections 2, 3, 5 and 6 (legitimate interests assessment, residual risk, whether to
   consult the NDPC) and sign section 7.
4. **ROPA:** confirm the format and the lawful bases, and fill the retention column.
5. **Registration:** say whether Metalira, or each customer, must register with or file returns to the NDPC,
   and whether a data protection officer must be designated.
6. **Sensitive data:** say whether selfies or incident details count as sensitive personal data.
7. **Sign in with Google (slice GS.1, 16 Dec 2026):** confirm the DPA's paragraph under section 4
   (Google shares managers' name and email; the photo link isn't kept; Google as an independent
   controller, not a sub-processor), and whether the ROPA needs a line for it.
8. **Profile pictures (docs/PROFILE_PICTURES.md, 22 Dec 2026):** confirm the notice a person reads before
   adding a picture (`src/lib/profile-photo-notice.ts`, version 0.2, a draft), the lawful basis for an
   optional picture, whether it counts as sensitive personal data, and the 30 days it is kept after someone
   leaves. The Worker Privacy Notice, DPIA and ROPA name it.
9. **ID cards (docs/ID_CARDS.md, 22 Dec 2026):** confirm the notice read before a card is made
   (`src/lib/id-card-notice.ts`, version 0.1, a draft); the lawful basis for showing a person's picture, name,
   job title and staff ID to anyone who scans the card; whether, for staff who don't use the app, HR's record
   that they gave the notice is enough (owner, 22 Dec 2026: HR may take the picture for the card only); the 30
   days; and whether a licensed guard company's card needs anything more.
10. **Team chat (docs/PHASE_14.md, 22 Dec 2026):** chat isn't in the Worker Privacy Notice or the DPIA yet: say what
   each must add, and confirm the notice read before a first use (`src/components/chat/chat-notice.tsx`, a draft). The
   worker's phone keeps, not encrypted, the 20 newest chats for up to 3 days (messages, names, job titles and how far
   each person has read) and messages not yet sent (7 days once someone else uses the phone). Groups the
   app makes (14.3) show a person's name, and who supervises, to everyone in their team, place of work,
   department or project; people in a chat can also read when each of the others joined it; who muted a
   chat is kept and shown to nobody else.
   **Photos, files and voice notes (14.4a, 23 Dec 2026):** a voice note is a recording of a person's voice, kept with the
   messages (12 months, the same question) and never turned into text or used to recognise anyone. Confirm: the lawful
   basis for it and for photos of people; the notice's words on them (version 0.3); that a removed file is kept 7 days
   where nobody signed in can open it, for a report; that everyone in a chat can save a copy; and that a photo or voice
   note not yet sent waits on the worker's phone, not encrypted, as a message does. Photos lose their place and camera
   details before they are kept; a Word, Excel or PDF
   file keeps its author's name, and pictures inside it may keep where they were taken (people are told in Help). Files aren't scanned for viruses, and people are told so.
   **Replies, names and reactions (14.4b, 23 Dec 2026):** we keep which message another answers, whom a message names
   and what each person reacted with, as long as the message. Everyone in the chat sees them; in a group over 100
   people only managers see who reacted.
11. **Phone alerts (docs/PHASE_14.md "What 14.5 built", 23 Dec 2026):** optional, off until the person turns them on.
   For each device we keep the browser's push address and two keys, the time it was last used and the sign-in it
   belongs to, until they sign out, leave, turn alerts off or don't open the app for 90 days. We also keep, only for the
   app's own use and shown to nobody: the hours and days a manager chose, whether names show and whether they want one for their morning brief (until they leave);
   up to which message a person was alerted in each chat (90 days, or until they leave); how often a day they got a
   morning brief alert or an urgent one outside their hours (7 days); and which messages were sent as urgent, by whom
   (as long as the message). A person's copy of their data says whether alerts were on and since when, without the
   push address, which is a key to the device. An alert says who wrote (or nothing, if they choose), never the words. It is encrypted for that
   device and carried by the browser maker's push service (Google, Apple, Mozilla or Microsoft), which sees the
   address, the time and the size, not the content: say how the notice, the DPA's sub-processor list and the
   transfer safeguards name them. Confirm that alerts only around shifts, with a limited "Urgent" at any time, meets
   the rules on contact outside working hours.
12. **Morning brief (docs/PHASE_14.md "What ML.1 built", 23 Dec 2026):** the Worker Privacy Notice, DPIA and ROPA must name
   what is kept: whether a person stopped their brief, and the last day (one date, replaced each time) they opened or
   dismissed one, which nobody else can read. The brief carries Lira's name but no AI writes it and nothing goes to the
   AI service: confirm that the sentence saying so (`BRIEF_NOTE` in `src/lib/brief.ts`) is enough beside the worker Lira notice.
13. **Team chat's safety and records (docs/PHASE_14.md "14.6", 23 Dec 2026):** confirm the notice (version 0.4,
    `src/components/chat/chat-notice.tsx`); 12 months for messages, and 12 months after closing for a report; that owners and
    HR read a reported message, what it said before, who reported it and, if the reporter adds them, other people's messages
    around it; that a report about the only owner or HR person waits, and what to tell someone who needs help outside the
    company (`[LAWYER: outside help]`; the form has plain words until then); and how someone who can no longer sign in gets the
    messages they wrote, which HR must never read; whether a private note of whom a report was about (their logins, beside each activity log row on it) may be kept as long as
    the activity log, so that person doesn't see its rows there; and what a person asking for their data is told of reports
    about them.
    Since 14.7 (23 Dec 2026): the files of messages around a reported one go 30 days after the report is closed, or after 90 days
    if it stays open; leavers' blocks and notice readings go 12 months after they last used chat; we count, for a login, today's live signals, the bytes of its
    messages and of the files it opened, never whose or which, for 7 days; and for a day, in which chat a person last reacted, edited or removed
    something, and when. The notice now names super admins and says a closing or held company's
    messages can be kept longer: confirm both.
    We also keep when each login last read its chat list, to the nearest 5 minutes, for a day, only to know whether to send a live
    signal. It is shown to nobody, and isn't in a company's or a person's copy.

14. **Contractor payments (slice 3.10, 25 Dec 2026):** a company records people and businesses it pays who aren't
    employees: name, State, TIN, bank account (encrypted), payments and withholding tax, read by owners, HR and
    Finance. Neither notice, the DPA nor the ROPA names contractors or suppliers (6.3a; DPIA 1.3h) as data subjects yet: say what each must
    add, the lawful basis, how long to keep the records, and what a contractor asking for their data is given.

## What the owner must do

- Fill the `[OWNER: ...]` placeholders: Metalira's registered address and RC number, a privacy contact
  email, the regions used by Resend, Sentry, OpenRouter and the bank-account lookup provider, the backup
  retention period.
- Sign OpenRouter's data processing agreement with standard contractual clauses and set zero data retention
  in the account; then turn on `LIRA_TRANSFER_SCC_CONFIRMED` (docs/LIRA.md "What PE.1 built").
- After the lawyer approves, two steps: (a) ask Claude for the "approve" migration and texts: both documents
  at version 1.0, `private.legal_document_known` restated with `('customer_dpa', '1.0')` and
  `('worker_privacy', '1.0')`, and `('app_notice', '3.0')` added to `private.consent_notice_known`; (b) once
  it is merged, set `LEGAL_DOCS_APPROVED=true` in Vercel (production) and redeploy. The setting alone does
  nothing while the texts are drafts.
