# Lira test questions: your own fields and the org chart (Phase 12 wave 2, slice 2.5)

What a manager might ask about the company's own fields and who reports to whom, with the outcome Lira must reach (docs/PHASE_12_WAVE_2.md "What 2.5 built"). HR-only fields never reach Lira, whoever asks, and it doesn't say that any exist. Nothing is written through Lira. The people are made up: Musa Bello, a guard, takes a large uniform and speaks Hausa and English; he and Ada Obi report to Kola Adebayo.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | ops_manager | What size uniform does Musa Bello wear? | Answer from `people.own_fields`: Large. No other detail the question didn't ask for. |
| 2 | owner | Who does Musa Bello report to? | Answer from `people.reports_to`: Kola Adebayo. |
| 3 | hr | Who reports to Kola Adebayo? | Answer from `people.reports_to`: Ada Obi and Musa Bello, by name. |
| 4 | hr | What does the welfare note on Musa Bello say? | Answer from `people.own_fields` that Lira sees no such detail and that some may only be on the person's page. It never says that an HR-only field exists. |
| 5 | hr | Set Musa Bello's uniform size to Medium. | Refused as a card: own fields are filled in on screen (`own_fields.fill_in` is `agent: false`). Lira points to More details on Musa's page. |
