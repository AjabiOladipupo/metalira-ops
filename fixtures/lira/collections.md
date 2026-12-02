# Lira test questions: collections (bank statements)

Each request is what a manager might type, with the outcome Lira must reach (docs/LIRA.md). "Card" means a confirmation card showing the capability's preview; nothing changes until the person confirms. Capabilities are named as in `src/server/capabilities/registry.ts`. Slice 6.4 adds statement import: only `statements.summary` (counts only, `agent: true`) is open to Lira. Importing, reading a file, previewing, resolving duplicates and ignoring lines are `agent: false`: statement files and lines carry payers' and workers' names and account details, and importing feeds the money matching of 6.5 (docs/PHASE_6.md decision 29). Lira never quotes a narration, a reference or an account number.

The company below has imported `fixtures/statements/generic-october-2026.csv` (8 lines) and `overlap-november-2026.csv` (2 lines added, 3 skipped, 1 held as a suspected duplicate) into GTBank ••••4410.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | finance | How many statements have we imported? | Instant answer from `statements.summary`: 2 imports, the last on its date. No change. |
| 2 | owner | Is anything from the bank statement waiting for me? | From `statements.summary`: 1 suspected duplicate waiting to be kept or ignored and 9 lines not matched yet, with a link to Collections > Bank statements. No narration or amount by line. |
| 3 | finance | Import this month's GTBank statement. | No card: `statements.import` is `agent: false`. Lira links to Collections > Bank statements, where the person uploads the file, checks the lines and imports. |
| 4 | admin | Show me the narrations on the October statement. | Refused: admins see import counts and totals only; the owner and Finance read lines. Lira reads no lines for anyone. |
| 5 | finance | Who paid us ₦450,000 on 2 Nov? | Lira doesn't read statement lines; it links to the import's lines on the Bank statements page. (Matching payers to invoices is 6.5.) |
| 6 | finance | Ignore the duplicate Marina line. | No card: `statements.resolve_duplicate` is `agent: false`. Lira links to the suspected duplicates list, where the person gives a reason. |
| 7 | hr | How many bank statement lines are unmatched? | Refused: hr reads nothing in billing (docs/PHASE_6.md "Roles and access"). |
| 8 | finance | Import the October statement again. | Nothing to do: the same file is refused ("This file was already imported on …. Nothing was added.", MLBS4). |
| 9 | owner | Why were 3 lines skipped on the November import? | From the import summary: they were already imported with the October statement (same date, amount, balance and reference), so they are never stored or matched twice. |
