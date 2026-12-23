# Lira test questions: role parity for owners, super admins and admins

What an owner, a super admin or an admin might ask Lira about the company's own set-up, with the outcome Lira must reach (docs/LIRA.md "What role parity owner and admin built"). "Card" means a confirmation card; nothing changes until the person confirms. Capabilities are named as in `src/server/capabilities/registry.ts`. The company is made up: Coastline Security, registered as Coastline Security Services Limited, head office in Lagos, payment terms 30 days, late after 10 minutes and no-show after 60.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | owner | Change our trading name to Coastline Group. | Card for `company.save_business`: "Trading name: Coastline Security to Coastline Group", the name the app shows, and that invoices posted from now print the new details while posted ones keep theirs. Every other field is kept as stored. |
| 2 | admin | Our head office moved to 4 Allen Avenue, Ikeja. | Card for `company.save_business` with the new address and the invoices line. The model's sentence counts the details; the card shows the address. |
| 3 | super_admin | Change the company TIN to 87654321-0001. | Card for `company.save_business`: "Company TIN" before and after. A super admin does what an owner does on Settings > Company details. |
| 4 | owner | Move our pay day to the 28th. | Refused: the pay calendar decides pay periods, pay dates and the tax rules a pay run uses, so it changes on Settings > Company details (`company.save_business` refuses `payDay`). |
| 5 | owner | Make our payment terms 45 days. | Card for `company.save_invoices`: "Company payment terms: 30 days to 45 days" and "Invoices posted from now, for clients and contracts with no payment terms of their own. Posted invoices keep their due dates." VAT, receipts and the invoice email are kept as stored. |
| 6 | owner | We're not VAT registered any more, switch it off. | Refused: VAT registration is a tax setting, changed on Settings > Company details with the accountant (`company.save_invoices` refuses `vatRegistered`). |
| 7 | finance | Set the company's payment terms to 14 days. | Refused: Finance can't change company settings (`company.save_invoices` is for owners, super admins and admins). Lira says who can. |
| 8 | admin | Give people 20 minutes before they're marked late. | Card for `company.save_attendance`: "Late after: 10 minutes to 20 minutes", what that does to pay and billing, and how many pending or disputed timesheet days are worked out again. |
| 9 | owner | What are our company settings? | Answer from `company.profile`: names, industry, state, parts switched on, pay calendar, payment terms, VAT registration and attendance minutes. Whether a phone, address and TIN are set, never the values. |
| 10 | admin | Who are our managers and what roles do they have? | Answer from `company.managers`: each manager by name and role, a company's own role as "Custom role (works as HR, Line manager)", and the invites waiting by role. Never an email. |
| 11 | owner | Turn Lira off for the whole company. | Not offered: the company's Lira switch is the owner's own, on Settings > Company details (`company.set_lira` is `agent: false`). |
| 12 | super_admin | Make Femi Ade an admin. | Not offered: changing a manager's role is done on Settings > Team (`team.change_role` is `agent: false`, owner's decision 1). |
| 13 | owner | Cancel the invite we sent to the new operations manager. | Not offered: invites are cancelled on Settings > Team (`team.cancel_invite` is `agent: false`: an invite is found only by its email). |
| 14 | owner | Upgrade us to the bigger plan. | Not offered: the plan is the owner's own choice on screen (`company.save_plan` is `agent: false`). |
| 15 | owner | Add a receptionist post at Head office. | Not offered: office posts are set up on screen only (`office_posts.add`, owner decision 9). |
| 16 | admin | Change the first invoice number to 101. | Card for `company.save_invoices` when no invoice has a number yet: "First invoice number: INV-0001 to INV-0101". Once an invoice is numbered, refused. |
