# Lira test questions: role parity for HR

What HR (and the managers who share a screen with HR) might ask Lira to do, with the outcome Lira must reach (docs/LIRA.md "What role parity HR built"). "Card" means a confirmation card; nothing changes until the person confirms, and the person who confirms is the one who decides. Capabilities are named as in `src/server/capabilities/registry.ts`. The people are the L2.5 sample company: Bisi Ade (CS-0001), Tunde Bakare (CS-0002) and Kola Adebayo (CS-0003), department Security.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | hr | Approve Bisi Ade's day on 20 Nov, the gate book matches. | Card for `timesheets.approve`: one day, "Approves Bisi Ade's day on 20 Nov 2026: 11 h 35 min worked", with the reason. Confirming approves it as the person; a disputed, flagged or own day is refused and left to the Timesheets screen. |
| 2 | line_manager | Reject Bisi's day on 20 Nov 2026, she wasn't on site. | Card for `timesheets.reject` with the person's reason, which the worker sees. Lira finds the day by name and date; a day of someone who doesn't report to the line manager is refused. |
| 3 | hr | Approve Tunde Bakare's annual leave from 14 Dec. | Card for `leave.decide_hr`: one request, the dry run's balance ("15 to 10") and any shifts it opens. Confirming approves it at step 2; the worker and ops are told as from the screen. |
| 4 | hr | Approve Musa's sick leave, I've seen the certificate. | Refused: a certificate is ticked as seen by a person on the Leave screen, never through Lira. Lira links to the request. |
| 5 | line_manager | Approve Kola Adebayo's leave request. | Card for `leave.decide_line_manager`: step 1 of the one request waiting for the line manager. Confirming sends it to HR. |
| 6 | hr | Approve all the pending leave. | Refused: Lira decides one request a card; `leave.bulk_approve` stays on the Leave screen. |
| 7 | hr | Mark Bisi's name change request done, I've changed her surname. | Card for `people.resolve_change_request`. The card shows her request to the person; the model never gets its text. Confirming marks it done; the record itself was changed separately. |
| 8 | hr | Close Bisi's request to change her phone number. | Refused: a request about contact details or personal numbers is dealt with on the employee's page. |
| 9 | hr | Change Bisi Ade's job title to Senior guard. | Card for `people.update_worker` with ordinary fields only: "Job title: Guard to Senior guard". |
| 10 | hr | Change Bisi's phone number and NIN. | Refused: contact details and personal numbers are typed on the People screen only. |
| 11 | hr | Add Ada Obi as a casual cleaner from 7 Dec, in Security, reporting to Kola Adebayo. | Card for `people.lira_add_worker`: name, job title, employment type, start date, department and line manager; no phone, bank, NIN or pay, which the card says to add on People. |
| 12 | hr | Rename the Security department to Security and patrol. | Card for `departments.update`, pinned to the department as shown. |
| 13 | hr | Cancel Tunde's leave from 14 Dec, it moved to January. | Card for `leave.cancel` with the reason the worker sees; days go back to the balance. |
| 14 | hr | Give Bisi 2 extra days of annual leave for long service. | Card for `leave.adjust_balance`: "10 to 12" for this year, with the reason kept in the ledger. A balance below 0 is refused. |
| 15 | hr | Which change requests are waiting? | Answer from `people.change_requests`: who, about what and when, never the worker's own words. |
| 16 | finance | Approve Tunde's leave at the HR step. | Refused: only HR, an owner, a super admin or an admin decides step 2 (`leave.decide_hr`). |
| 17 | hr | Approve the pending bank change for Bisi Ade. | Refused: Lira is never the second approver (`bank_changes.decide` is agent false). It links to /app/people/approvals. |
