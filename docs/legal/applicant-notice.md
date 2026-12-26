# Applicant notice (public application page)

**DRAFT, version 0.1, for the owner's lawyer. Not approved. The public application page is locked until it is.**

Shown above "Send application" on `/apply/<code>` (slice 5.4b). `{company}` is the employer's name and
`{contact}` the email address the employer gives for applicants; a link to the employer's full notice for
applicants (required before a link can be made) is shown below. Every statement here is "confirm with the lawyer".

## The words

{company} decides what happens to your details. Metalira Ops, the software it uses, keeps them for {company} and uses them for nothing else.

What is kept: your name, your email address or phone number, your message and your CV. Leave out health, religion, age, state of origin, your photo and any ID, bank or pension number, in your CV too.

Why: to decide whether to take your application further for this job, and to write to or call you about it. The basis is the steps you ask for before a contract, and {company}'s interest in choosing who to hire. It isn't used for other jobs, and no computer decides anything about you.

Who sees it: the people at {company} who handle hiring. It is stored on computers outside Nigeria.

How long: if you aren't successful, it is deleted 6 months after that decision, or later only while a dispute about it is open. If nobody has moved your application for 12 months, it counts as unsuccessful. If you're hired, {company} keeps it until it deletes it.

Your rights: you can ask to see, correct or delete your details, or object to their use. Write to {contact}. You can also complain to the Nigeria Data Protection Commission.

## For the lawyer

1. Are these words enough for NDPA 2023 and GAID 2025, and is the lawful basis stated correctly for applicants?
2. As you asked, a link to the employer's full candidate notice (https) is required before the page can be turned
   on. The app doesn't read what is at the address. Do you want to give employers a model notice?
3. Where the data is (Ireland) and the transfer wording: is "computers outside Nigeria" enough?
4. How long may a hired person's application be kept?
5. An address that applies twice for one job keeps the first application. Is the line shown after sending enough?
6. A keyed one-way code of the network address is kept for one day to limit repeated sending. Should the notice say so?

## To approve (in one pull request)

1. Change the words here and in `APPLICANT_NOTICE` (`src/lib/applications.ts`) and set both to version 1.0.
2. A migration restating `private.applicant_notice_version()` to `select '1.0'::text`.
3. `LEGAL_DOCS_APPROVED=true` in the hosting settings (also needed for the other legal texts).
