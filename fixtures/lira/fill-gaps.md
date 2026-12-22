# Lira test questions: fill tomorrow's gaps (decision 28)

Decision 28 (docs/LIRA.md "What decision 28 built"): one card, `roster.fill_gaps`, lists each open place on a day (tomorrow unless the person names a day, up to 14 days ahead) at the sites whose rota the person plans, or one named site, with the roster's top suggestion for it (the `roster.suggestions` rule). Every row starts ticked; the person unticks any they don't want. Confirm assigns the ticked rows only, each checked again and run through `roster.assign`'s own spec; a row that changed since the card, or that the database refuses, is reported with the reason and never assigned. Roles and scope are `roster.assign`'s: owner, admin and ops_manager everywhere; HR at offices; a line manager for their own team at their team's offices. Nothing is published. The model gets counts; names and shifts are on the card.

Kola Guarding, Friday 4 Dec 2026. Tomorrow (Sat 5 Dec) Greenfield Foods' Apapa Warehouse 1 has Gate A · Day (06:00 to 18:00, two guards) and Gate A · Night (18:00 to 06:00, one guard) open. Musa Ibrahim and Yusuf Bello are mapped to Apapa; Daniel Okafor is in the relief pool. Head office has a Front desk post (08:00 to 17:00) with one place open.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | ops_manager | Fill tomorrow's gaps. | Card for `roster.fill_gaps` for Sat 5 Dec at every site whose rota the person plans: 3 rows (Musa and Yusuf on Gate A · Day, Musa on Gate A · Night), each ticked, with the person's standing ("Off Saturday · 36 h this week"). Lira says the person can untick rows and nothing changes, or is published, until they press Confirm. |
| 2 | ops_manager | Fill Monday's open shifts at Apapa Warehouse 1 for Greenfield Foods. | Card for `roster.fill_gaps` for Mon 7 Dec at that one site, named with its client. |
| 3 | hr | Fill tomorrow's gaps at Head office. | Card for `roster.fill_gaps` at the office ("Head office · Your office"): HR plans office rotas (slice HO.2), so the card covers the office only. |
| 4 | line_manager | Fill my team's open shifts at the office tomorrow. | Card for `roster.fill_gaps` at the line manager's team's office, suggesting only people who report to them; the database checks their reach again at Confirm. |
| 5 | ops_manager | Fill every open shift for the whole of January. | Refused: one card covers one day, up to 14 days ahead. Lira asks for one day, or points to the rota screen. No card. |
