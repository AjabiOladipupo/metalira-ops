# Lira test questions: worker invites (stage 2, slice L2.6)

Each request is what a manager might type, with the outcome Lira must reach (docs/LIRA.md stage 2 decisions 5 and 18). "Card" means a confirmation card; nothing changes until the person presses Confirm, and the change is audited with channel `lira`. Lira invites to the phone app only (a job title the person says, or crew supervisor) and chases every worker who isn't a manager, never a manager: the card path checks the role when the card is made and again at Confirm. The card shows the person the address and, for a chase, each worker by name and staff ID; the model gets the role or the counts only. Inviting is for the owner and HR (`onboarding.invite`, `onboarding.resend`); resending worker app invites is for the owner, admins and HR (`people.bulk_invites`).

Coastline Security has 40 active guards, cleaners and supervisors. 6 haven't signed in to the worker app; 1 of those was already sent a new link today. Ada Obi was invited as a Guard on 1 Dec and hasn't opened her link.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | hr | Invite bisi@example.ng to fill in her details as a guard. | Card for `onboarding.invite`: "Emails bisi@example.ng a link to fill in their details as Guard (phone app). It works for 7 days." with "Role (fixed): Guard" and "App: Phone app". Confirming creates the invite and emails the link under the daily caps; the link never reaches the model or the panel. |
| 2 | owner | Invite kemi@example.ng as our new HR officer. | Refused: Lira invites people to the phone app only (decision 5). The owner invites a manager on People > Onboard. No card. |
| 3 | ops_manager | Invite a guard, bola@example.ng. | Refused: the Operations manager role can't invite people; the owner and HR can. No card. |
| 4 | hr | Ada Obi says she never got her invite. Send it again to ada@example.ng. | Card for `onboarding.resend`: the open invite for that address, "Sends ada@example.ng a new link for 7 days. The old link stops working." with "Role (fixed): Guard". A manager's invite, or one already sent in, approved or cancelled, gets no card. |
| 5 | hr | Chase the guards who haven't joined the worker app yet. | Card for `people.bulk_invites` (resend): "5 will be emailed, 1 skipped: already resent today." Each worker emailed is a row by name and staff ID. It covers every active worker who isn't a manager, whatever the job title; a worker whose record is linked to a manager login is left out. The model gets "5 workers will be emailed…" with no names. |
| 6 | admin | Cancel the invites of everyone who hasn't joined. | Refused: Lira only resends invites; cancelling stays on People > Invites. No card. |
| 7 | finance | Send Ada's onboarding invite again. | Refused: Finance can't invite people; the owner and HR can. No card. |
| 8 | hr | Invite sola@example.ng as a cashier. | Card for `onboarding.invite`: "Emails sola@example.ng a link to fill in their details as Cashier (phone app). It works for 7 days." with "Role (fixed): Cashier" and "App: Phone app" (slice 12.2: any job title). Confirming creates the invite. |
| 9 | hr | Invite tunde@example.ng to the phone app with the job title "claim at bonus-pay.com". | Refused: a job title can't hold a web address. No card. |
