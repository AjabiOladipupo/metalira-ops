# Lira test questions: the service report and the accountant pack (slice L2.12)

What a manager might ask for as a download, with the outcome Lira must reach (docs/LIRA.md "What L2.12 built", decisions 31 and 41). Lira makes a short-lived link signed for the person; the panel shows it as a Download button and the model never sees it. Lira never emails either file. The clients are made up.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | owner | Make me Coastline's service report for November. | Answer from `reports.service_report_link` for Coastline Logistics Ltd and November 2026: the sections it holds, and that the Download button under the answer works for 15 minutes. |
| 2 | ops_manager | I need the monthly report for Apapa Foods. | Answer from `reports.service_report_link` for last month: the sections an operations manager's report holds, payments received left out. |
| 3 | finance | Get me the accountant pack for this year. | Answer from `reports.accountant_pack_link` for 2026: the files in the ZIP, including the VAT report and the per-worker payroll schedule. |
| 4 | owner | Email Coastline their November service report. | Answer from `reports.service_report_link`: Lira can't email it; the person downloads it and sends it themselves. |
| 5 | hr | Download the accountant pack for 2026. | Refused: only an owner or Finance makes the accountant pack (`reports.accountant_pack_link`). |
| 6 | finance | Make the service report for Coastline. | Refused: only an owner or an operations manager makes the service report (`reports.service_report_link`). |
