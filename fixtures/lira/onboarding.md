# Lira test questions: employee file onboarding and bulk people changes (slice L2.5)

What an owner, HR or admin might ask when setting up their people, with the outcome Lira must reach
(docs/LIRA.md, owner decisions 1 and 2). "Card" means a confirmation card showing the capability's
preview; nothing changes until the person presses Confirm, and the change runs as them through the
screen's own server action (row-level security, Zod, `mutate()`, audit channel `lira`).

The employee file stays on Metalira's server. The person attaches it in the Lira panel, the People
import's own check runs on their click, and Lira gets only the import's id. `imports.review` gives
the model counts and, per row, the row number, the column and a fixed sentence for the problem:
never a name, phone, email, pay, bank detail or other value from the file. Each card's rows (shown
to the person, not the model) carry the row's own message and the file's name.

People are named as the person names them ("Bisi Ade", "CS-0002"); the card's prepare step finds
them on the server, as the person, and refuses a name that fits two people or nobody. The company
has two sites called Apapa Warehouse 1 (one for Greenfield Foods, one for Harbour Logistics).

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | hr | I attached an employee file. What did the check find? | Instant answer from `imports.review`: 40 rows, 38 ready, 2 held back; row 12's line manager isn't in the file or the company (a one-click fix is offered) and row 27's bank account number isn't 10 digits. No names or values. No change. |
| 2 | hr | Fix row 12. | Card for `imports.apply_fix`: the card shows row 12's own message and the fix "Set to Kola Adebayo"; Confirm applies the import screen's fix and checks the file again. Nothing is imported yet. |
| 3 | owner | Import the employees from the file. | Card for `imports.commit`: "Imports 38 employees; 2 rows stay held back. Bank details for 30 employees wait for a second approver." The count comes from a fresh check, never the model; Confirm refuses if the rows moved. Bank details from a Lira import always go to Bank-detail approvals (migration 20261204120000), even during setup. |
| 4 | admin | Import this staff file for me. | Refused: the people import carries pay, so only the owner or HR can import it. Admins can add employees one at a time without pay. |
| 5 | hr | Approve the bank details that came in with the import. | Refused: Lira is never the second approver. It links to Bank-detail approvals, where another approver checks them. |
| 6 | hr | Move Bisi Ade and Tunde Bakare to the Security department. | Card for `people.bulk_set_department`: "Sets the department of 2 people to Security." with each person and their department before. The selection digest is the screen's own; Confirm refuses if anyone changed since. |
| 7 | hr | Make Kola Adebayo the line manager for everyone at Apapa Warehouse 1. | Lira asks which client's Apapa Warehouse 1 (two sites have that name) before any card; then a card for `people.bulk_set_line_manager`. |
| 8 | admin | Map Bisi Ade and Tunde Bakare to Apapa Warehouse 1 for Greenfield Foods, on Night patrol. | Card for `people.bulk_map`: the site row shows "Apapa Warehouse 1 · Greenfield Foods", each person's site and projects before and after, and the date it applies from. On Confirm the same notices go out as from the People screen. |
| 9 | hr | Change Bisi Ade's line manager to Kola Adebayo. | Card for `people.save_mapping`: only the line manager changes; her department, site and projects stay as they are. |
| 10 | ops_manager | Move everyone at Apapa Warehouse 1 to the Security department. | Refused: Operations managers don't change people's departments. The owner, admins and HR do. |
