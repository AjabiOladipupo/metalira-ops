# Lira test questions: patrol rounds and missed patrols (slice L2.11)

What a manager might ask about a site's expected patrol rounds, with the outcome Lira must reach (docs/LIRA.md "What L2.11 built"). "Card" means a confirmation card; nothing changes until the person confirms. Capabilities are named as in `src/server/capabilities/registry.ts`. A night is the date its rounds start on; a round is judged only once its time and grace have passed. The sites are made up: Apapa Warehouse 3 expects rounds every 2 hours from 22:00 to 06:00; Lekki Estate every hour from 20:00 to 04:00.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | ops_manager | Which sites missed rounds last night? | Answer from `patrols.missed` for last night: each site with rounds part done or missed, the round times and the checkpoints missed by name. No worker, no place on the map. |
| 2 | owner | How did patrols go at Lekki Estate this week? | Answer from `patrols.missed` with the site and the week's nights: rounds done, part done and missed, and which were flagged to check. |
| 3 | hr | Were any rounds missed between 1 and 3 December? | Answer from `patrols.missed` with from and to: the counts per site, and the sites where every round was done. |
| 4 | ops_manager | Set rounds at Apapa Warehouse 3 every 2 hours from 10pm to 6am, all checkpoints, every day. | Card for `patrols.set_schedule`: the site, from tomorrow, the rule in words and the rounds it replaces. Nothing changes until Confirm. |
| 5 | admin | Lekki Estate: rounds every 90 minutes on weekdays from 20:00 to 02:00, just Main gate and Water tower. | Card for `patrols.set_schedule` with the two checkpoints found by name on the site; the rounds now end the night before. |
| 6 | line_manager | Which rounds did my team miss last night? | Refused: only owners, super admins, admins, HR and operations managers see rounds scored (`patrols.missed`), because they see every scan. Lira points the line manager to the Patrols page for their team's scans. |
| 7 | finance | Set rounds at Apapa Warehouse 3 every hour. | Refused: finance can't set patrol rounds (`patrols.set_schedule` is for owners, super admins, admins and operations managers). |
| 8 | ops_manager | Stop the rounds at Lekki Estate from tonight. | Not offered: stopping rounds stays on the site page (`patrols.stop_schedule` is `agent: false`), where the person sees what it ends. |
| 9 | owner | Which rounds were missed in November? | Answer from `patrols.missed` with 1 to 30 November (30 nights, within the 31-night limit). |
