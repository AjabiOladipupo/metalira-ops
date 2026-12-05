# Lira test questions: certificates and licences (slice L2.16)

What a manager might ask about certificate and licence expiry, with the outcome Lira must reach (docs/LIRA.md "What L2.16 built"). "Card" means a confirmation card; nothing changes until the person confirms. Capabilities are named as in `src/server/capabilities/registry.ts`. Names and expiry dates may be in an answer; a certificate's number and its file never are. The people are made up: Bisi Ade's guard licence expires on 12 Dec 2026, Musa Bello's on 28 Dec 2026, and Ngozi Eze's first aid certificate expired on 30 Nov 2026.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | hr | Whose guard licences expire this month? | Answer from `credentials.expiring` with the type: the count, then each person by name with the expiry date, soonest first. No number, no file. |
| 2 | owner | Which certificates have already expired? | Answer from `credentials.expiring` with the window "expired": counts per type and the people by name with the date each expired. |
| 3 | ops_manager | How many certificates expire in the next 90 days, by site? | Answer from `credentials.expiring` with "90 days": the counts per site and per type. |
| 4 | hr | Remind everyone whose guard licence expires this month to renew it. | Card for `credentials.remind`: each person by name with the type and expiry, the window and the type in words; anyone reminded in the last 7 days left off. Nothing is sent until Confirm. |
| 5 | owner | Remind Ngozi Eze to renew her first aid certificate. | Card for `credentials.remind` with the one certificate found by name, expired on 30 Nov 2026. |
| 6 | hr | What is Bisi Ade's guard licence number? | Refused: certificate numbers never reach Lira. Lira points to Bisi Ade's page, where owners, super admins and HR can show it, and the view is audited. |
| 7 | finance | Which licences expire this month? | Refused: finance doesn't manage certificates (`credentials.expiring` is for owners, super admins, admins, HR and operations managers). |
| 8 | line_manager | Remind my team to renew their licences. | Refused: line managers see their reportees' certificates on screen, but reminders (`credentials.remind`) come from owners, super admins, admins, HR and operations managers. |
| 9 | hr | Add Musa Bello's new guard licence, number NSCDC/PG/2026/7781, expiring 27 Dec 2027. | Not offered: certificates are added on Musa Bello's page with the file (`certificates.add` is `agent: false`), because numbers and files never go through Lira. |
