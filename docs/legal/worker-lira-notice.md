# Lira, your assistant (worker Lira notice)

**DRAFT, not approved: for the owner's lawyer.** Version 1.0, 12 December 2026. Drafted by Claude for
Meta Lira Technology LTD (slice 9.6). Nothing here is legal advice. The worker app shows this text before a
worker's first question to Lira and records that they read it; it is a notice, never consent.
Worker Lira can't be switched on until the lawyer approves the Worker Privacy Notice and the AI service's
data processing agreement with Standard Contractual Clauses is confirmed.

[LAWYER: confirm the lawful basis: the employer's legitimate interests in answering staff questions about
their own records (never consent), and whether a legitimate interests assessment is needed in the DPIA.]
[LAWYER: confirm the wording, including the transfer line, which says "Standard Contractual Clauses" only
once the owner confirms the agreement.]

## The text shown in the worker app

Lira answers questions about your own work record: your shifts, your hours, your leave, your payslips and your pay so far this cycle. It can also get a leave request or a "this day is wrong" message ready for you. Nothing is sent until you press Confirm, and a person at your company decides.

To answer, your question and the parts of your own record it needs are sent to our external AI processor (OpenRouter), hosted outside Nigeria, under strict zero-retention data protection terms: nothing is kept and nothing is used for training. Names are replaced by codes, such as "Worker W1", before anything is sent, and put back on your screen.

Lira never sees or sends your bank details, NIN, BVN, pension numbers, phone, email, photos or location, and it never answers about another worker.

Your questions and Lira's answers are not stored. The app keeps a record that you asked (when, and how long the answer was) for up to 400 days. You can ask 5 questions a day and 30 a month.

Lira is there to help you, not to check on you. You can switch it off at any time on Me, then Lira, and nothing else changes: every screen works as before.

[I have read this]

## Notes for the lawyer

- The notice is shown once, before first use, and each reading is recorded with its time and version
  (`worker_lira_choices`, kind `notice_read`). A change of meaning after anyone has read it is a new version,
  shown again.
- Each worker can switch Lira off for themselves (Me, then Lira); it takes effect at once.
- Pay figures sent are the worker's own only: their payslip lines and the payroll engine's estimate of
  their pay so far. The model never works pay out.
- What is never sent: other workers' records, bank details, NIN, BVN, pension numbers (RSA PIN), NHF
  number, phone, email, photos, exact locations (site addresses included).
- Names (the worker's own, their supervisor's and any colleague they type) are replaced by codes before
  the AI service is called (owner decision 4, 11 December 2026).
